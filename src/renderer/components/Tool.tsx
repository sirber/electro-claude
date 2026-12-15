import { useEffect, useRef, useState } from 'react';
import type { Block, UiMessage } from '../../shared/types';
import { useApp } from '../store';
import { Markdown } from './Markdown';

type ToolBlock = Extract<Block, { type: 'tool' }>;

const ICONS: Record<string, string> = {
  Bash: '›_',
  Read: '◱',
  Write: '✎',
  Edit: '✎',
  MultiEdit: '✎',
  NotebookEdit: '✎',
  Glob: '⌕',
  Grep: '⌕',
  WebFetch: '◍',
  WebSearch: '◍',
  Task: '◇',
  Agent: '◇',
  TodoWrite: '☑',
};

export function toolLabel(name: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? `${m[1]} · ${m[2]}` : name;
}

function short(p: unknown): string {
  return typeof p === 'string' ? p : '';
}

export function toolSummary(name: string, input: any): string {
  if (!input || typeof input !== 'object') return '';
  switch (name) {
    case 'Bash':
      return short(input.description) || short(input.command);
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return short(input.file_path);
    case 'NotebookEdit':
      return short(input.notebook_path);
    case 'Glob':
    case 'Grep':
      return short(input.pattern);
    case 'WebFetch':
      return short(input.url);
    case 'WebSearch':
      return short(input.query);
    case 'Task':
    case 'Agent':
      return short(input.description);
    case 'TodoWrite':
      return Array.isArray(input.todos) ? `${input.todos.length} tâches` : '';
    default: {
      const first = Object.values(input).find((v) => typeof v === 'string');
      return typeof first === 'string' ? first : '';
    }
  }
}

function Diff({ oldText, newText }: { oldText: string; newText: string }) {
  return (
    <pre className="diff">
      {oldText.split('\n').map((l, i) => (
        <div key={`o${i}`} className="del">
          - {l}
        </div>
      ))}
      {newText.split('\n').map((l, i) => (
        <div key={`n${i}`} className="add">
          + {l}
        </div>
      ))}
    </pre>
  );
}

export function ToolInput({ name, input, partial }: { name: string; input: any; partial?: string }) {
  if (partial && (!input || Object.keys(input).length === 0)) return <pre className="code">{partial}</pre>;
  if (!input) return null;
  if (name === 'Bash' && input.command) return <pre className="code">$ {input.command}</pre>;
  if (name === 'Edit' && typeof input.old_string === 'string') {
    return <Diff oldText={input.old_string} newText={input.new_string ?? ''} />;
  }
  if (name === 'MultiEdit' && Array.isArray(input.edits)) {
    return (
      <>
        {input.edits.map((e: any, i: number) => (
          <Diff key={i} oldText={e.old_string ?? ''} newText={e.new_string ?? ''} />
        ))}
      </>
    );
  }
  if (name === 'Write' && typeof input.content === 'string') return <pre className="code">{input.content}</pre>;
  if (name === 'TodoWrite' && Array.isArray(input.todos)) {
    return (
      <ul className="todos">
        {input.todos.map((t: any, i: number) => (
          <li key={i} className={t.status}>
            <span>{t.status === 'completed' ? '☑' : t.status === 'in_progress' ? '◐' : '☐'}</span> {t.content}
          </li>
        ))}
      </ul>
    );
  }
  return <pre className="code">{JSON.stringify(input, null, 2)}</pre>;
}

const MAX = 6000;

function Output({ text, isError }: { text: string; isError?: boolean }) {
  const [all, setAll] = useState(false);
  const long = text.length > MAX;
  return (
    <div className={`tool-result${isError ? ' error' : ''}`}>
      <div className="label">{isError ? 'Erreur' : 'Résultat'}</div>
      <pre className="code">{all || !long ? text : `${text.slice(0, MAX)}\n…`}</pre>
      {long && (
        <button className="link-btn" onClick={() => setAll(!all)}>
          {all ? 'Afficher moins' : `Afficher tout (${text.length.toLocaleString()} caractères)`}
        </button>
      )}
    </div>
  );
}

const isAgent = (name: string) => name === 'Agent' || name === 'Task';

/** A subagent ends with a call to this tool. Its `message` is the final report of the subagent. */
const HANDBACK = 'SubagentHandback';

/** The number of tool calls in the work of a subagent, with the calls of the subagents that it started. */
function countTools(messages: UiMessage[]): number {
  let n = 0;
  for (const m of messages) {
    for (const b of m.blocks) {
      // The hand-back is the report of the subagent, not a tool that it used.
      if (b.type === 'tool' && b.name !== HANDBACK) n += 1 + (b.children ? countTools(b.children) : 0);
    }
  }
  return n;
}

/** What a subagent did: its text, its thinking and its tool calls. A subagent that started others shows them in the same way. */
function SubagentWork({ messages }: { messages: UiMessage[] }) {
  return (
    <div className="sub-work">
      {messages.map((m) =>
        m.blocks.map((b, i) => {
          if (b.type === 'text') return b.text ? <Markdown key={`${m.id}-${i}`} text={b.text} /> : null;
          if (b.type === 'thinking') {
            return b.text ? (
              <details key={`${m.id}-${i}`} className="thinking">
                <summary>Réflexion</summary>
                <div className="thinking-text">{b.text}</div>
              </details>
            ) : null;
          }
          if (b.name === HANDBACK && typeof b.input?.message === 'string') {
            return (
              <div key={b.id} className="sub-report">
                <div className="label">Rapport du sous-agent</div>
                <Markdown text={b.input.message} />
              </div>
            );
          }
          return <ToolCard key={b.id} block={b} />;
        }),
      )}
    </div>
  );
}

/** The panel with the work of a subagent. It is closed at first, and a closed panel renders nothing. */
function SubagentPanel({ block, messages, open, setOpen }: { block: ToolBlock; messages: UiMessage[]; open: boolean; setOpen: (open: boolean) => void }) {
  const tools = countTools(messages);
  return (
    <div className="sub-panel">
      <button className="sub-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`chev${open ? ' open' : ''}`}>›</span>
        Travail du sous-agent{tools ? ` · ${tools} ${tools > 1 ? 'outils' : 'outil'}` : ''}
        {block.running && <span className="spinner" />}
      </button>
      {open && <SubagentWork messages={messages} />}
    </div>
  );
}

export function ToolCard({ block }: { block: ToolBlock }) {
  const [open, setOpen] = useState(false);
  const [workOpen, setWorkOpen] = useState(false);
  const [flash, setFlash] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // The user picked this call in the agent map: open the card and its panel, and bring it into view.
  const focus = useApp((s) => s.focus);
  useEffect(() => {
    if (!focus || focus.toolUseId !== block.id) return;
    setOpen(true);
    setWorkOpen(true);
    setFlash(true);
    root.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const t = setTimeout(() => setFlash(false), 1600);
    return () => clearTimeout(t);
  }, [focus, block.id]);
  // A subagent in the background keeps working after its call returned.
  const working = !block.done || block.running === true;
  const status = working ? 'running' : block.isError ? 'error' : 'done';
  const work = isAgent(block.name) ? block.children : undefined;
  return (
    <div ref={root} className={`tool ${status}${flash ? ' flash' : ''}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="tool-icon">{ICONS[block.name] ?? '⚙'}</span>
        <span className="tool-name">{toolLabel(block.name)}</span>
        <span className="tool-sum">{toolSummary(block.name, block.input)}</span>
        <span className="tool-status">{status === 'running' ? <span className="spinner" /> : status === 'error' ? '✕' : '✓'}</span>
        <span className={`chev${open ? ' open' : ''}`}>›</span>
      </button>
      {isAgent(block.name) && working && block.activity && <div className="tool-activity">En cours : {block.activity}</div>}
      {open && (
        <div className="tool-body">
          <ToolInput name={block.name} input={block.input} partial={block.partial} />
          {work && work.length > 0 && <SubagentPanel block={block} messages={work} open={workOpen} setOpen={setWorkOpen} />}
          {block.result != null && <Output text={block.result} isError={block.isError} />}
        </div>
      )}
    </div>
  );
}
