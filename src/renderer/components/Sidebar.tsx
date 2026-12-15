import { useMemo, useState } from 'react';
import type { ConversationMeta, HistoryEntry, UsageLimit } from '../../shared/types';
import { percentUsed, severityLevel } from '../../shared/usage';
import type { ConvState } from '../reducer';
import { folderOptions } from '../folders';
import { store, useApp } from '../store';

/** What a conversation needs from you. "input": it waits for an answer. "unread": it has new messages. */
type Status = { kind: 'input' | 'unread' | 'running'; label: string };

const ORDER = { input: 0, unread: 1, running: 2 };

export function statusOf(st: ConvState | undefined, unread: boolean): Status | null {
  if (st?.permissions.length) {
    const tools = st.permissions.map((p) => p.toolName);
    const label = tools.includes('AskUserQuestion') ? 'Question' : tools.includes('ExitPlanMode') ? 'Plan' : 'Permission';
    return { kind: 'input', label };
  }
  if (unread) return { kind: 'unread', label: 'Nouveau' };
  if (st && st.turns > 0) return { kind: 'running', label: 'En cours' };
  return null;
}

function basename(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

type Item = {
  key: string;
  title: string;
  cwd: string;
  updatedAt: number;
  meta?: ConversationMeta;
  entry?: HistoryEntry;
};

function hiddenSessions(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem('hiddenSessions') ?? '[]'));
  } catch {
    return new Set();
  }
}

function dayGroup(ms: number): string {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  const day = 86400000;
  if (ms >= today) return "Aujourd'hui";
  if (ms >= today - day) return 'Hier';
  if (ms >= today - 7 * day) return '7 derniers jours';
  if (ms >= today - 30 * day) return '30 derniers jours';
  return 'Plus ancien';
}

function formatReset(iso?: string): string {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('fr-CA', { day: 'numeric', month: 'short', hour: 'numeric' });
}

function formatAge(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  return h < 24 ? `${h} h` : `${Math.round(h / 24)} j`;
}

/** The part of each plan limit that is used, from 0 to 100. Hidden when the account has no plan limits. */
function UsageBars() {
  const usage = useApp((s) => s.usage);
  const stale = useApp((s) => s.usageStale);
  if (!usage || usage.limits.length === 0) return null;

  const tip = (l: UsageLimit) => {
    const parts = [`${percentUsed(l)} % utilisé`];
    const reset = formatReset(l.resetsAt);
    if (reset) parts.push(`réinitialisation le ${reset}`);
    if (stale) parts.push(`mis à jour il y a ${formatAge(Date.now() - usage.fetchedAt)}`);
    return parts.join(' · ');
  };

  return (
    <div className="usage">
      {usage.limits.map((l) => {
        const used = percentUsed(l);
        return (
          <div key={l.key} className="usage-row" title={tip(l)}>
            <span className="usage-label">{l.label}</span>
            <div className="usage-bar" role="progressbar" aria-label={l.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={used}>
              <div className={`usage-fill ${severityLevel(l.severity)}${stale ? ' stale' : ''}`} style={{ width: `${used}%` }} />
            </div>
            <span className="usage-percent">{used} %</span>
          </div>
        );
      })}
    </div>
  );
}

export function Sidebar() {
  const metas = useApp((s) => s.metas);
  const history = useApp((s) => s.history);
  const states = useApp((s) => s.states);
  const activeId = useApp((s) => s.activeId);
  const info = useApp((s) => s.info);
  const unread = useApp((s) => s.unread);
  const [query, setQuery] = useState('');
  // The folder filter lives in memory only. The app keeps no data of its own (#20).
  const [folder, setFolder] = useState('');
  const [hidden, setHidden] = useState(hiddenSessions);
  const [opening, setOpening] = useState('');

  // App conversations and Claude Code sessions in one list. A session that the app already knows appears once.
  const all = useMemo(() => {
    const bySession = new Map(history.map((e) => [e.sessionId, e]));
    const list: Item[] = [];
    const known = new Set<string>();
    for (const m of metas) {
      const entry = m.sessionId ? bySession.get(m.sessionId) : undefined;
      if (m.sessionId) known.add(m.sessionId);
      list.push({ key: m.id, title: m.title, cwd: m.cwd, updatedAt: Math.max(m.updatedAt, entry?.updatedAt ?? 0), meta: m, entry });
    }
    for (const e of history) {
      if (known.has(e.sessionId) || hidden.has(e.sessionId)) continue;
      list.push({ key: e.sessionId, title: e.title, cwd: e.cwd, updatedAt: e.updatedAt, entry: e });
    }
    return list;
  }, [metas, history, hidden]);

  // The list of folders comes from all the conversations, before the filters, so that it never empties itself.
  const folders = useMemo(() => folderOptions(all), [all]);
  // A folder that has no conversation any more goes back to "Tous les dossiers".
  const selected = folders.some((f) => f.cwd === folder) ? folder : '';

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all
      .filter((i) => !selected || i.cwd === selected)
      .filter((i) => !q || i.title.toLowerCase().includes(q) || i.cwd.toLowerCase().includes(q) || i.entry?.firstPrompt.toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [all, selected, query]);

  const open = async (item: Item) => {
    const st = item.meta ? states[item.meta.id] : undefined;
    const live = st && (st.alive || st.turns > 0);
    // Open from the transcript when the session is not in the app yet, or when the terminal continued it.
    const stale = item.meta && item.entry && item.entry.updatedAt > item.meta.updatedAt + 5000;
    if (item.entry && !live && (!item.meta || stale)) {
      setOpening(item.key);
      try {
        await store.openHistory(item.entry);
      } catch (e: any) {
        alert(String(e?.message ?? e));
      } finally {
        setOpening('');
      }
      return;
    }
    if (item.meta) store.select(item.meta.id);
  };

  const remove = (item: Item) => {
    const note = item.entry ? '\n\nLe fichier de session de Claude Code reste sur le disque.' : '';
    if (!confirm(`Retirer « ${item.title} » de la liste ?${note}`)) return;
    if (item.entry) {
      const next = new Set(hidden).add(item.entry.sessionId);
      localStorage.setItem('hiddenSessions', JSON.stringify([...next]));
      setHidden(next);
    }
    if (item.meta) store.deleteConversation(item.meta.id);
  };

  // Conversations that need you go to the top, in the "À voir" section.
  const statuses = new Map(items.map((i) => [i.key, i.meta ? statusOf(states[i.meta.id], !!unread[i.meta.id]) : null]));
  const attention = items
    .filter((i) => statuses.get(i.key))
    .sort((a, b) => ORDER[statuses.get(a.key)!.kind] - ORDER[statuses.get(b.key)!.kind] || b.updatedAt - a.updatedAt);
  const others = items.filter((i) => !statuses.get(i.key));

  let lastGroup = '';

  const row = (item: Item, header: string | null) => {
    const status = statuses.get(item.key);
    return (
      <div key={item.key}>
        {header && <div className="section-label">{header}</div>}
        <div
          className={`conv${item.meta && item.meta.id === activeId ? ' active' : ''}${status ? ` ${status.kind}` : ''}`}
          onClick={() => open(item)}
          title={item.entry?.firstPrompt}
        >
          <div className="conv-title">
            {status && <span className={`dot ${status.kind}`} />}
            {opening === item.key && <span className="spinner" />}
            <span className="conv-name">{item.title}</span>
          </div>
          <div className="conv-sub">
            {status && status.kind !== 'running' && <span className={`conv-tag ${status.kind}`}>{status.label}</span>}
            {basename(item.cwd)}
          </div>
          <button
            className="conv-del"
            title="Retirer de la liste"
            onClick={(e) => {
              e.stopPropagation();
              remove(item);
            }}
          >
            ×
          </button>
        </div>
      </div>
    );
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <div className="brand">
          <span className="spark">✻</span> Claude
        </div>
        <button className="new-chat" onClick={() => store.newConversation()} title="Ctrl+N">
          <span>+</span> Nouvelle conversation
        </button>
        <input className="side-search" placeholder="Rechercher…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select className="side-folder" aria-label="Filtrer par dossier" value={selected} title={selected || 'Tous les dossiers'} onChange={(e) => setFolder(e.target.value)}>
          <option value="">Tous les dossiers</option>
          {folders.map((f) => (
            <option key={f.cwd} value={f.cwd} title={f.cwd}>
              {f.label} ({f.count})
            </option>
          ))}
        </select>
      </div>
      <nav className="conv-list">
        {items.length === 0 && <div className="side-empty">{query || selected ? 'Aucun résultat.' : 'Aucune conversation.'}</div>}
        {attention.map((item, i) => row(item, i === 0 ? 'À voir' : null))}
        {others.map((item) => {
          const group = dayGroup(item.updatedAt);
          const header = group !== lastGroup ? group : null;
          lastGroup = group;
          return row(item, header);
        })}
      </nav>
      <UsageBars />
      <div className="sidebar-foot">
        {info?.error ? (
          <button className="foot-error" onClick={() => store.reloadInfo()} title="Réessayer">
            ⚠ {info.error}
          </button>
        ) : (
          <>
            <div className="foot-account">{info?.account?.email ?? (info ? '' : 'Connexion à Claude Code…')}</div>
            <div className="foot-version">{info?.version}</div>
          </>
        )}
      </div>
    </aside>
  );
}
