import { memo, useLayoutEffect, useRef } from 'react';
import type { UiMessage } from '../../shared/types';
import { useApp } from '../store';
import { Composer } from './Composer';
import { CopyButton, Markdown } from './Markdown';
import { PermissionCard } from './Permission';
import { ToolCard } from './Tool';

function messageText(m: UiMessage): string {
  return m.blocks
    .filter((b) => b.type === 'text')
    .map((b) => (b.type === 'text' ? b.text : ''))
    .join('\n\n');
}

// Some local commands color their output with ANSI escape codes.
const ANSI_RE = /\u001b\[[0-9;?]*[ -\/]*[@-~]/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

const MessageView = memo(function MessageView({ m }: { m: UiMessage }) {
  if (m.role === 'user') {
    return (
      <div className="msg user">
        <div className="bubble">
          {m.images?.map((src, i) => <img key={i} src={src} alt="" className="msg-img" />)}
          {messageText(m) && <div className="user-text">{messageText(m)}</div>}
        </div>
      </div>
    );
  }
  if (m.role === 'notice') return <div className="msg notice">{messageText(m)}</div>;
  if (m.role === 'error') return <div className="msg error">{messageText(m)}</div>;
  if (m.role === 'assistant' && m.plain) {
    const out = stripAnsi(messageText(m));
    return (
      <div className="msg assistant">
        <pre className="plain-output">{out}</pre>
        <div className="msg-meta">
          <CopyButton getText={() => out} />
        </div>
      </div>
    );
  }

  const text = messageText(m);
  return (
    <div className="msg assistant">
      {m.blocks.map((b, i) => {
        if (b.type === 'text') return b.text ? <Markdown key={i} text={b.text} /> : null;
        if (b.type === 'thinking') {
          return b.text ? (
            <details key={i} className="thinking">
              <summary>Réflexion</summary>
              <div className="thinking-text">{b.text}</div>
            </details>
          ) : null;
        }
        return <ToolCard key={b.id} block={b} />;
      })}
      {m.meta && (
        <div className="msg-meta">
          {text && <CopyButton getText={() => text} />}
          {m.meta.durationMs != null && <span>{(m.meta.durationMs / 1000).toFixed(1)} s</span>}
          {m.meta.costUsd != null && <span>{m.meta.costUsd.toFixed(4)} $</span>}
        </div>
      )}
    </div>
  );
});

export function ChatView({ id }: { id: string }) {
  const st = useApp((s) => s.states[id]);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  useLayoutEffect(() => {
    stick.current = true;
  }, [id]);

  if (!st) return <main className="main" />;
  const { conv } = st;
  const busy = st.turns > 0;
  const last = conv.messages[conv.messages.length - 1];
  const streamingText = last?.role === 'assistant' && last.blocks[last.blocks.length - 1]?.type === 'text';

  if (conv.messages.length === 0) {
    return (
      <main className="main">
        <div className="welcome">
          <h1>
            <span className="spark">✻</span> Que fait-on aujourd'hui ?
          </h1>
          <Composer id={id} />
        </div>
      </main>
    );
  }

  return (
    <main className="main">
      <header className="chat-header">
        <div className="chat-title">{conv.title}</div>
        {st.external && (
          <span className="badge" title="Cette session continue dans le terminal. Les nouveaux messages s'affichent ici.">
            suivi du terminal
          </span>
        )}
        <div className="chat-cwd" title={conv.cwd}>
          {conv.cwd}
        </div>
      </header>
      <div
        className="messages"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        <div className="messages-inner">
          {conv.messages.map((m) => (
            <MessageView key={m.id} m={m} />
          ))}
          {busy && !streamingText && st.permissions.length === 0 && (
            <div className="working">
              <span className="spark spin">✻</span> Claude travaille…
            </div>
          )}
        </div>
      </div>
      <div className="composer-wrap">
        {st.permissions.map((p) => (
          <PermissionCard key={p.requestId} convId={id} req={p} />
        ))}
        <Composer id={id} />
      </div>
    </main>
  );
}
