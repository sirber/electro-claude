import { useMemo, useState } from 'react';
import type { ConversationMeta, HistoryEntry } from '../../shared/types';
import { store, useApp } from '../store';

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

export function Sidebar() {
  const metas = useApp((s) => s.metas);
  const history = useApp((s) => s.history);
  const states = useApp((s) => s.states);
  const activeId = useApp((s) => s.activeId);
  const info = useApp((s) => s.info);
  const [query, setQuery] = useState('');
  const [hidden, setHidden] = useState(hiddenSessions);
  const [opening, setOpening] = useState('');

  // App conversations and Claude Code sessions in one list. A session that the app already knows appears once.
  const items = useMemo(() => {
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
    const q = query.trim().toLowerCase();
    return list
      .filter((i) => !q || i.title.toLowerCase().includes(q) || i.cwd.toLowerCase().includes(q) || i.entry?.firstPrompt.toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [metas, history, hidden, query]);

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

  let lastGroup = '';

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
      </div>
      <nav className="conv-list">
        {items.length === 0 && <div className="side-empty">{query ? 'Aucun résultat.' : 'Aucune conversation.'}</div>}
        {items.map((item) => {
          const st = item.meta ? states[item.meta.id] : undefined;
          const busy = (st?.turns ?? 0) > 0;
          const waiting = (st?.permissions.length ?? 0) > 0;
          const group = dayGroup(item.updatedAt);
          const header = group !== lastGroup ? <div className="section-label">{group}</div> : null;
          lastGroup = group;
          return (
            <div key={item.key}>
              {header}
              <div className={`conv${item.meta && item.meta.id === activeId ? ' active' : ''}`} onClick={() => open(item)} title={item.entry?.firstPrompt}>
                <div className="conv-title">
                  {(busy || waiting) && <span className={`dot${waiting ? ' waiting' : ''}`} />}
                  {opening === item.key && <span className="spinner" />}
                  {item.title}
                </div>
                <div className="conv-sub">{basename(item.cwd)}</div>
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
        })}
      </nav>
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
