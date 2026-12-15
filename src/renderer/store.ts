import { useSyncExternalStore } from 'react';
import type { Api } from '../preload/preload';
import type { AppInfo, CliDefaults, ConversationMeta, HistoryEntry, ImageAttachment, PermissionMode, PermissionResponse, Usage, ContextUsage } from '../shared/types';
import { clearRunning, newMessage, reduce, uid, type ConvState } from './reducer';

declare global {
  interface Window {
    api: Api;
  }
}

const api = window.api;

function loadUnread(): Record<string, true> {
  try {
    const ids: string[] = JSON.parse(localStorage.getItem('unread') ?? '[]');
    return Object.fromEntries(ids.map((id) => [id, true as const]));
  } catch {
    return {};
  }
}

type Settings = { model: string; effort: string; permissionMode: PermissionMode };

/** A new conversation takes the model, effort and permission mode of the CLI settings. */
const DEFAULTS: Settings = { model: 'default', effort: '', permissionMode: 'cli' };
const MIGRATED_KEY = 'settings.v2';

function lastSettings(): Settings {
  return { ...DEFAULTS };
}

class AppStore {
  metas: ConversationMeta[] = [];
  states: Record<string, ConvState> = {};
  activeId: string | null = null;
  history: HistoryEntry[] = [];
  /** Conversations with new messages that you did not see: a turn ended, or the terminal added messages. */
  unread: Record<string, true> = loadUnread();
  info: AppInfo | null = null;
  /** The plan limits. The last answer stays on screen while a refresh runs or fails. */
  usage: Usage | null = null;
  /** True when the last refresh failed, so `usage` is older than it should be. */
  usageStale = false;
  /** The `Agent` call that the user picked in the agent map. The card for it opens and scrolls into view. */
  focus: { toolUseId: string; n: number } | null = null;
  ready = false;

  private listeners = new Set<() => void>();
  private saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private emit(): void {
    for (const l of this.listeners) l();
  }

  private setState(id: string, next: ConvState): void {
    this.states = { ...this.states, [id]: next };
  }

  async init(): Promise<void> {
    api.onEvent((convId, msg) => this.onEvent(convId, msg));
    api.onHistoryChanged((sessionId, file) => this.onTranscriptChanged(sessionId, file));
    this.metas = await api.listConversations();
    await this.migrateSettings();
    this.ready = true;
    this.refreshHistory();
    window.addEventListener('focus', () => {
      this.refreshHistory();
      this.refreshUsage(30000);
      if (this.activeId) this.markSeen(this.activeId);
    });
    setInterval(() => this.refreshHistory(), 60000);
    setInterval(() => this.refreshUsage(), 10 * 60000);
    if (this.metas[0]) await this.select(this.metas[0].id);
    else this.newConversation();
    this.emit();

    this.info = await api.getAppInfo();
    // Drafts created before the info arrived have no folder yet.
    for (const [id, st] of Object.entries(this.states)) {
      if (st.draft && !st.conv.cwd) this.setState(id, { ...st, conv: { ...st.conv, cwd: this.info.home } });
    }
    this.emit();
    this.refreshUsage();
  }

  private usageLoading = false;
  private usageAttemptAt = 0;

  /**
   * Read the plan usage again, unless the last attempt is younger than `minAgeMs`. A failed
   * attempt counts too, and after a failure the wait is at least one minute, so that the
   * window focus and the end of turns do not start a CLI process again and again.
   * The timer calls it with no limit. The CLI answers without a model turn, so a refresh costs nothing on the plan.
   */
  async refreshUsage(minAgeMs = 0): Promise<void> {
    if (this.usageLoading || this.info?.error) return;
    const wait = minAgeMs > 0 && this.usageStale ? Math.max(minAgeMs, 60000) : minAgeMs;
    if (Date.now() - this.usageAttemptAt < wait) return;
    this.usageAttemptAt = Date.now();
    this.usageLoading = true;
    try {
      this.usage = await api.getUsage();
      this.usageStale = false;
    } catch {
      // Keep the last values. The tooltip shows their age.
      this.usageStale = true;
    } finally {
      this.usageLoading = false;
      this.emit();
    }
  }

  /**
   * Version 1 started every conversation in "default" mode, which asks before most commands.
   * Tests of version 1 also left Haiku as the default model and a temporary folder as the
   * default working folder. Start again from clean defaults, and move the saved conversations
   * from "default" mode to "cli" mode and from Haiku to the default model.
   */
  private async migrateSettings(): Promise<void> {
    if (localStorage.getItem(MIGRATED_KEY)) return;
    localStorage.removeItem('settings');
    localStorage.removeItem('lastCwd');
    for (const meta of this.metas) {
      if (meta.permissionMode !== 'default' && meta.model !== 'haiku') continue;
      const conv = await api.loadConversation(meta.id);
      if (!conv) continue;
      if (conv.permissionMode === 'default') conv.permissionMode = 'cli';
      if (conv.model === 'haiku') conv.model = 'default';
      await api.saveConversation(conv);
    }
    this.metas = await api.listConversations();
    localStorage.setItem(MIGRATED_KEY, 'done');
  }

  async reloadInfo(): Promise<void> {
    this.info = await api.getAppInfo();
    this.emit();
    this.refreshUsage();
  }

  private onEvent(convId: string, msg: any): void {
    const st = this.states[convId];
    if (!st) return;
    const next = reduce(st, msg);
    if (next === st) return;
    this.setState(convId, next);
    if (['result', '_exit'].includes(msg.type) || (msg.type === 'system' && msg.subtype === 'init')) {
      this.scheduleSave(convId);
    }
    if (msg.type === 'result') {
      setTimeout(() => this.refreshHistory(), 800);
      this.refreshUsage(5000);
    }
    if (msg.type === 'result' || (msg.type === '_exit' && !msg.expected)) this.markChanged(convId);
    this.emit();
  }

  private setUnread(next: Record<string, true>): void {
    this.unread = next;
    localStorage.setItem('unread', JSON.stringify(Object.keys(next)));
  }

  /** New messages arrived. They count as unread unless the conversation is on screen. */
  private markChanged(id: string): void {
    if (id === this.activeId && document.hasFocus()) return;
    if (this.unread[id]) return;
    this.setUnread({ ...this.unread, [id]: true });
  }

  private markSeen(id: string): void {
    if (!this.unread[id]) return;
    const { [id]: _seen, ...rest } = this.unread;
    this.setUnread(rest);
    this.emit();
  }

  private scheduleSave(id: string, delay = 400): void {
    clearTimeout(this.saveTimers.get(id));
    this.saveTimers.set(
      id,
      setTimeout(() => {
        const st = this.states[id];
        if (!st || st.draft) return;
        const conv = { ...st.conv, updatedAt: Date.now() };
        this.setState(id, { ...st, conv });
        const { messages: _m, ...meta } = conv;
        this.metas = [meta, ...this.metas.filter((m) => m.id !== id)];
        api.saveConversation(conv);
        this.emit();
      }, delay),
    );
  }

  private historyLoading = false;
  private historyTimer: ReturnType<typeof setTimeout> | undefined;
  private syncing = new Map<string, string | null>(); // conversation id -> transcript file to read again

  /**
   * A session file changed. If the terminal continued a conversation that is open here,
   * show the new messages. The app stops its own idle process for that session, so that
   * the next message from the app resumes the session with the terminal's messages.
   */
  private async onTranscriptChanged(sessionId: string, file: string): Promise<void> {
    clearTimeout(this.historyTimer);
    this.historyTimer = setTimeout(() => this.refreshHistory(), 500);

    const meta = this.metas.find((m) => m.sessionId === sessionId);
    if (!meta || !this.states[meta.id]) return;
    if (this.syncing.has(meta.id)) {
      this.syncing.set(meta.id, file);
      return;
    }
    this.syncing.set(meta.id, null);
    try {
      let next: string | null = file;
      while (next) {
        await this.syncFromTranscript(meta.id, next);
        next = this.syncing.get(meta.id) ?? null;
        this.syncing.set(meta.id, null);
      }
    } finally {
      this.syncing.delete(meta.id);
    }
  }

  private async syncFromTranscript(id: string, file: string): Promise<void> {
    const before = this.states[id];
    // The app writes the same file during its own turns. Those changes are already on screen.
    if (!before || before.turns > 0) return;
    const loaded = await api.loadHistory(file);
    const cur = this.states[id];
    if (!loaded || !cur || cur.turns > 0) return;
    const prompts = (list: { role: string }[]) => list.filter((m) => m.role === 'user').length;
    if (!cur.external && prompts(loaded.messages) <= prompts(cur.conv.messages)) return;
    if (cur.alive) api.stop(id);
    this.setState(id, {
      ...cur,
      external: true,
      alive: false,
      permissions: [],
      conv: { ...cur.conv, messages: loaded.messages },
    });
    this.markChanged(id);
    this.scheduleSave(id);
    this.emit();
  }

  /** Read the Claude Code sessions again, because the terminal can add or change some at any time. */
  async refreshHistory(): Promise<void> {
    if (this.historyLoading) return;
    this.historyLoading = true;
    try {
      this.history = await api.listHistory();
      this.emit();
    } finally {
      this.historyLoading = false;
    }
  }

  /** Open a Claude Code session from its transcript. The transcript is the source of truth, so it replaces the saved copy. */
  async openHistory(entry: HistoryEntry): Promise<void> {
    const loaded = await api.loadHistory(entry.file);
    if (!loaded) throw new Error('Impossible de lire cette session.');
    const existingMeta = this.metas.find((m) => m.sessionId === entry.sessionId);
    const existing = existingMeta ? (this.states[existingMeta.id] ?? null) : null;
    if (existing && (existing.turns > 0 || existing.alive)) {
      // The app is using this session now. Its live state is newer than the file.
      await this.select(existing.conv.id);
      return;
    }
    const s = lastSettings();
    const now = Date.now();
    const id = existingMeta?.id ?? uid();
    const base = existingMeta ?? { id, ...s, createdAt: now };
    const conv = {
      ...base,
      title: existingMeta?.title || loaded.title || entry.title || 'Session Claude Code',
      cwd: loaded.cwd || entry.cwd,
      sessionId: entry.sessionId,
      updatedAt: Math.max(entry.updatedAt, existingMeta?.updatedAt ?? 0),
      messages: loaded.messages,
    };
    this.setState(id, { conv, draft: false, alive: false, turns: 0, interrupted: false, permissions: [] });
    const { messages: _m, ...meta } = conv;
    this.metas = [meta, ...this.metas.filter((m) => m.id !== id)];
    await api.saveConversation(conv);
    this.activeId = id;
    this.markSeen(id);
    this.emit();
  }

  newConversation(): void {
    const existing = Object.values(this.states).find((s) => s.draft && s.conv.messages.length === 0);
    if (existing) {
      this.activeId = existing.conv.id;
        this.emit();
      return;
    }
    const s = lastSettings();
    const now = Date.now();
    const id = uid();
    const cwd = localStorage.getItem('lastCwd') || this.info?.home || '';
    this.setState(id, {
      conv: { id, title: 'Nouvelle conversation', cwd, ...s, createdAt: now, updatedAt: now, messages: [] },
      draft: true,
      alive: false,
      turns: 0,
      interrupted: false,
      permissions: [],
    });
    this.activeId = id;
    this.emit();
  }

  async select(id: string): Promise<void> {
    if (!this.states[id]) {
      const conv = await api.loadConversation(id);
      if (!conv) return;
      // No process works on a saved conversation, so a subagent cannot be running in it.
      conv.messages = clearRunning(conv.messages);
      this.setState(id, { conv, draft: false, alive: false, turns: 0, interrupted: false, permissions: [] });
    }
    this.activeId = id;
    this.markSeen(id);
    this.emit();
  }

  async send(id: string, text: string, images: ImageAttachment[]): Promise<void> {
    const st = this.states[id];
    if (!st || (!text.trim() && !images.length)) return;
    const c = st.conv;
    const title = st.draft ? text.trim().split('\n')[0].slice(0, 70) || 'Image' : c.title;
    const user = newMessage('user', text, {
      images: images.length ? images.map((i) => `data:${i.mediaType};base64,${i.data}`) : undefined,
    });
    this.setState(id, { ...st, draft: false, external: false, turns: st.turns + 1, conv: { ...c, title, messages: [...c.messages, user] } });
    this.scheduleSave(id, 0);
    this.emit();
    try {
      await api.send(id, {
        text,
        images,
        cwd: c.cwd,
        sessionId: c.sessionId,
        model: c.model,
        effort: c.effort,
        permissionMode: c.permissionMode,
      });
    } catch (e: any) {
      const cur = this.states[id];
      const message = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      this.setState(id, {
        ...cur,
        turns: Math.max(0, cur.turns - 1),
        conv: { ...cur.conv, messages: [...cur.conv.messages, newMessage('error', message)] },
      });
      this.emit();
    }
  }

  interrupt(id: string): void {
    const st = this.states[id];
    if (!st || st.turns === 0) return;
    this.setState(id, { ...st, interrupted: true, permissions: [] });
    this.emit();
    api.interrupt(id);
  }

  respondPermission(id: string, requestId: string, response: PermissionResponse): void {
    const st = this.states[id];
    if (!st) return;
    this.setState(id, { ...st, permissions: st.permissions.filter((p) => p.requestId !== requestId) });
    this.emit();
    api.respondPermission(id, requestId, response);
  }

  updateSettings(id: string, patch: Partial<Settings & { cwd: string }>): void {
    const st = this.states[id];
    if (!st) return;
    this.setState(id, { ...st, conv: { ...st.conv, ...patch } });
    const { cwd } = patch;
    if (cwd) localStorage.setItem('lastCwd', cwd);
    if (st.alive && patch.model) api.setModel(id, patch.model);
    if (st.alive && patch.permissionMode) api.setPermissionMode(id, patch.permissionMode);
    if (!st.draft) this.scheduleSave(id);
    this.emit();
  }

  async deleteConversation(id: string): Promise<void> {
    await api.deleteConversation(id);
    const { [id]: _gone, ...rest } = this.states;
    this.states = rest;
    this.metas = this.metas.filter((m) => m.id !== id);
    if (this.unread[id]) {
      const { [id]: _gone2, ...others } = this.unread;
      this.setUnread(others);
    }
    if (this.activeId === id) {
      this.activeId = null;
      if (this.metas[0]) await this.select(this.metas[0].id);
      else this.newConversation();
    }
    this.emit();
  }

  focusAgent(toolUseId: string): void {
    this.focus = { toolUseId, n: (this.focus?.n ?? 0) + 1 };
    this.emit();
  }

  /** The context window of the conversation, when the CLI process runs. */
  contextUsage(id: string): Promise<ContextUsage | null> {
    return api.getContextUsage(id).catch(() => null);
  }

  /** The model, effort and permission mode that the CLI uses for this folder and model. */
  cliDefaults(cwd: string, model: string): Promise<CliDefaults> {
    return api.cliDefaults(cwd, model);
  }

  pickDirectory(defaultPath?: string): Promise<string | null> {
    return api.pickDirectory(defaultPath);
  }
}

export const store = new AppStore();

export function useApp<T>(selector: (s: AppStore) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(store));
}
