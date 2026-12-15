import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Block, HistoryEntry, UiMessage } from '../shared/types';

const ID_RE = /^[0-9a-f-]{36}$/i;

function projectsDir(): string {
  const base = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return path.join(base, 'projects');
}

function textOf(content: any): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((c) => c?.type === 'text')
      .map((c) => c.text)
      .join('\n');
  }
  return '';
}

/** A typed prompt, not a tool result, a meta message or a command wrapper. */
function promptText(rec: any): string | null {
  if (rec.type !== 'user' || rec.isMeta || rec.isSidechain) return null;
  const content = rec.message?.content;
  if (Array.isArray(content) && content.some((c: any) => c?.type === 'tool_result')) return null;
  const text = textOf(content).trim();
  if (!text || text.startsWith('<')) return null;
  return text;
}

const cache = new Map<string, { mtimeMs: number; size: number; entry: HistoryEntry | null }>();

function summarize(file: string, sessionId: string, stat: fs.Stats): HistoryEntry | null {
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.entry;

  let cwd = '';
  let firstPrompt = '';
  let aiTitle = '';
  let customTitle = '';
  let prompts = 0;
  const data = fs.readFileSync(file, 'utf8');
  for (const line of data.split('\n')) {
    if (!line) continue;
    // Parse only the lines that can matter. The large tool results are skipped.
    const isUser = line.includes('"type":"user"');
    const isTitle = line.includes('"type":"ai-title"') || line.includes('"type":"custom-title"');
    if (!isUser && !isTitle && cwd) continue;
    let rec: any;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!cwd && typeof rec.cwd === 'string') cwd = rec.cwd;
    if (rec.type === 'custom-title' && rec.customTitle) customTitle = rec.customTitle;
    if (rec.type === 'ai-title' && rec.aiTitle) aiTitle = rec.aiTitle;
    const p = promptText(rec);
    if (p) {
      prompts++;
      if (!firstPrompt) firstPrompt = p;
    }
  }

  const entry: HistoryEntry | null = prompts
    ? {
        sessionId,
        file,
        cwd,
        title: (customTitle || aiTitle || firstPrompt).split('\n')[0].slice(0, 120),
        firstPrompt: firstPrompt.slice(0, 300),
        prompts,
        updatedAt: stat.mtimeMs,
      }
    : null;
  cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, entry });
  return entry;
}

/** List the Claude Code sessions saved on this computer, newest first. */
export function listHistory(): HistoryEntry[] {
  const root = projectsDir();
  const out: HistoryEntry[] = [];
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return out;
  }
  for (const dir of dirs) {
    const full = path.join(root, dir);
    let files: string[] = [];
    try {
      files = fs.readdirSync(full).filter((f) => f.endsWith('.jsonl'));
    } catch {
      continue;
    }
    for (const f of files) {
      const sessionId = f.slice(0, -'.jsonl'.length);
      if (!ID_RE.test(sessionId)) continue;
      const file = path.join(full, f);
      try {
        const entry = summarize(file, sessionId, fs.statSync(file));
        if (entry) out.push(entry);
      } catch {
        // A file that disappears or cannot be read is left out.
      }
    }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

function resultText(content: any): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c: any) => (c?.type === 'text' ? c.text : c?.type === 'image' ? '[image]' : JSON.stringify(c))).join('\n');
  }
  return content == null ? '' : JSON.stringify(content, null, 2);
}

/** The text of a local command record, without its <local-command-stdout> or <local-command-stderr> tags. */
function localCommandOutput(content: string): string {
  const parts = [...content.matchAll(/<local-command-(?:stdout|stderr)>([\s\S]*?)<\/local-command-(?:stdout|stderr)>/g)];
  return parts
    .map((p) => p[1])
    .join('\n')
    .trim();
}

interface Parsed {
  messages: UiMessage[];
  cwd: string;
  aiTitle: string;
  customTitle: string;
}

/**
 * Convert the records of a transcript into messages. The transcript of a subagent has only records with
 * `isSidechain`: `sidechain` keeps them, and leaves out its prompt, which is the input of the `Agent` call.
 */
function parseTranscript(data: string, sidechain: boolean): Parsed {
  const messages: UiMessage[] = [];
  const tools = new Map<string, Extract<Block, { type: 'tool' }>>();
  let cwd = '';
  let aiTitle = '';
  let customTitle = '';

  for (const line of data.split('\n')) {
    if (!line) continue;
    let rec: any;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!cwd && typeof rec.cwd === 'string') cwd = rec.cwd;
    if (rec.type === 'custom-title' && rec.customTitle) customTitle = rec.customTitle;
    if (rec.type === 'ai-title' && rec.aiTitle) aiTitle = rec.aiTitle;
    if (rec.isSidechain && !sidechain) continue;
    const ts = Date.parse(rec.timestamp) || Date.now();
    if (rec.type === 'user') {
      const content = rec.message?.content;
      if (Array.isArray(content)) {
        for (const c of content) {
          if (c?.type !== 'tool_result') continue;
          const tool = tools.get(c.tool_use_id);
          if (tool) {
            tool.result = resultText(c.content);
            tool.isError = !!c.is_error;
            tool.done = true;
          }
        }
      }
      if (rec.isMeta || sidechain) continue;
      const raw = textOf(content);
      const command = /<command-name>([^<]+)<\/command-name>/.exec(raw);
      if (command) {
        const args = /<command-args>([^<]*)<\/command-args>/.exec(raw)?.[1] ?? '';
        const name = command[1].startsWith('/') ? command[1] : `/${command[1]}`;
        messages.push({ id: rec.uuid, role: 'user', blocks: [{ type: 'text', text: `${name} ${args}`.trim() }], ts });
        continue;
      }
      const text = promptText(rec);
      const images = Array.isArray(content)
        ? content
            .filter((c: any) => c?.type === 'image' && c.source?.type === 'base64')
            .map((c: any) => `data:${c.source.media_type};base64,${c.source.data}`)
        : [];
      if (text || images.length) {
        messages.push({
          id: rec.uuid,
          role: 'user',
          blocks: text ? [{ type: 'text', text }] : [],
          images: images.length ? images : undefined,
          ts,
        });
      }
      continue;
    }

    if (rec.type === 'system' && rec.subtype === 'local_command' && typeof rec.content === 'string') {
      const out = localCommandOutput(rec.content);
      if (out) messages.push({ id: rec.uuid, role: 'assistant', blocks: [{ type: 'text', text: out }], ts, plain: true });
      continue;
    }

    if (rec.type === 'assistant') {
      const msg = rec.message ?? {};
      const id: string = msg.id ?? rec.uuid;
      let target = messages[messages.length - 1];
      if (!target || target.role !== 'assistant' || target.id !== id) {
        target = { id, role: 'assistant', blocks: [], ts, plain: msg.model === '<synthetic>' || undefined };
        messages.push(target);
      }
      for (const c of msg.content ?? []) {
        if (c.type === 'text' && c.text) target.blocks.push({ type: 'text', text: c.text });
        else if (c.type === 'thinking' && c.thinking) target.blocks.push({ type: 'thinking', text: c.thinking });
        else if (c.type === 'tool_use' || c.type === 'server_tool_use') {
          const tool: Extract<Block, { type: 'tool' }> = { type: 'tool', id: c.id, name: c.name, input: c.input, done: false };
          tools.set(c.id, tool);
          target.blocks.push(tool);
        }
      }
    }
  }

  for (const t of tools.values()) t.done = true;
  return { messages: messages.filter((m) => m.blocks.length || m.images?.length), cwd, aiTitle, customTitle };
}

const AGENT_META_RE = /^(agent-[A-Za-z0-9]+)\.meta\.json$/;

/**
 * Subagent transcripts are in `<session id>/subagents/agent-<id>.jsonl` beside the session file. The
 * file `agent-<id>.meta.json` has the `toolUseId` of the `Agent` call that started the subagent.
 */
function readSubagents(sessionFile: string): Map<string, UiMessage[]> {
  const out = new Map<string, UiMessage[]>();
  const dir = path.join(sessionFile.slice(0, -'.jsonl'.length), 'subagents');
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    const m = AGENT_META_RE.exec(name);
    if (!m) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (typeof meta?.toolUseId !== 'string') continue;
      const data = fs.readFileSync(path.join(dir, `${m[1]}.jsonl`), 'utf8');
      out.set(meta.toolUseId, parseTranscript(data, true).messages);
    } catch {
      // A subagent file that is missing or damaged is left out.
    }
  }
  return out;
}

/** Put the work of each subagent in the `children` of its `Agent` call. A subagent can start others. */
function attachSubagents(messages: UiMessage[], subagents: Map<string, UiMessage[]>, depth = 0): void {
  if (!subagents.size || depth > 5) return;
  for (const m of messages) {
    for (const b of m.blocks) {
      if (b.type !== 'tool') continue;
      const work = subagents.get(b.id);
      if (work) {
        b.children = work;
        attachSubagents(work, subagents, depth + 1);
      }
    }
  }
}

/** Convert a session transcript into the messages that the app shows. */
export function loadHistory(file: string): { messages: UiMessage[]; cwd: string; title: string } | null {
  const root = path.resolve(projectsDir());
  const resolved = path.resolve(file);
  if (!resolved.startsWith(root + path.sep) || !resolved.endsWith('.jsonl')) return null;

  let data: string;
  try {
    data = fs.readFileSync(resolved, 'utf8');
  } catch {
    return null;
  }

  const { messages, cwd, aiTitle, customTitle } = parseTranscript(data, false);
  attachSubagents(messages, readSubagents(resolved));
  return { messages, cwd, title: customTitle || aiTitle };
}

/**
 * Call `onChange` when a session file changes, for example when you continue a session in the terminal.
 * The calls for one file are grouped: at most one call each 300 ms.
 */
export function watchHistory(onChange: (sessionId: string, file: string) => void): () => void {
  const root = projectsDir();
  const timers = new Map<string, NodeJS.Timeout>();
  let watcher: fs.FSWatcher | null = null;
  try {
    fs.mkdirSync(root, { recursive: true });
    watcher = fs.watch(root, { recursive: true }, (_event, name) => {
      if (!name) return;
      const rel = String(name);
      const parts = rel.split(/[\\/]/);
      // Only <project>/<session id>.jsonl. Subagent transcripts are in deeper folders.
      if (parts.length !== 2 || !rel.endsWith('.jsonl')) return;
      const sessionId = parts[1].slice(0, -'.jsonl'.length);
      if (!ID_RE.test(sessionId)) return;
      const file = path.join(root, rel);
      clearTimeout(timers.get(file));
      timers.set(
        file,
        setTimeout(() => {
          timers.delete(file);
          onChange(sessionId, file);
        }, 300),
      );
    });
    watcher.on('error', () => {});
  } catch {
    // Without a watcher, the app still reads the sessions again on focus and each minute.
  }
  return () => {
    watcher?.close();
    for (const t of timers.values()) clearTimeout(t);
  };
}
