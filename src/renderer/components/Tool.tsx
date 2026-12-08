import { useState } from 'react';
import type { Block } from '../../shared/types';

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

export function ToolCard({ block }: { block: ToolBlock }) {
  const [open, setOpen] = useState(false);
  const status = !block.done ? 'running' : block.isError ? 'error' : 'done';
  return (
    <div className={`tool ${status}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="tool-icon">{ICONS[block.name] ?? '⚙'}</span>
        <span className="tool-name">{toolLabel(block.name)}</span>
        <span className="tool-sum">{toolSummary(block.name, block.input)}</span>
        <span className="tool-status">{status === 'running' ? <span className="spinner" /> : status === 'error' ? '✕' : '✓'}</span>
        <span className={`chev${open ? ' open' : ''}`}>›</span>
      </button>
      {open && (
        <div className="tool-body">
          <ToolInput name={block.name} input={block.input} partial={block.partial} />
          {block.result != null && <Output text={block.result} isError={block.isError} />}
        </div>
      )}
    </div>
  );
}
