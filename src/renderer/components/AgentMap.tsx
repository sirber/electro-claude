import { useEffect, useRef, useState } from 'react';
import type { ContextUsage } from '../../shared/types';
import { formatDuration, formatTokens } from '../../shared/format';
import type { AgentInfo } from '../reducer';
import { store, useApp } from '../store';

const STATUS: Record<string, string> = { running: 'En cours', completed: 'Terminé', failed: 'Échec', killed: 'Arrêté' };

function elapsed(a: AgentInfo, now: number): number {
  if (a.status === 'running') return now - a.startedAt;
  return a.endedAt ? a.endedAt - a.startedAt : (a.durationMs ?? 0);
}

/** The button under the message box, and the popup with the main agent and its subagents. Hidden until a subagent starts. */
export function AgentMap({ id }: { id: string }) {
  const agents = useApp((s) => s.states[id]?.agents);
  const title = useApp((s) => s.states[id]?.conv.title ?? '');
  const models = useApp((s) => s.info?.models);
  const [open, setOpen] = useState(false);
  const [context, setContext] = useState<ContextUsage | null>(null);
  const [now, setNow] = useState(Date.now());
  const box = useRef<HTMLDivElement>(null);

  const list = Object.entries(agents ?? {}).sort((a, b) => a[1].startedAt - b[1].startedAt);
  const working = list.filter(([, a]) => a.status === 'running').length;

  // While the popup is open: the clock for the running agents, and the context window of the main agent.
  useEffect(() => {
    if (!open) return;
    let live = true;
    const load = () => store.contextUsage(id).then((c) => live && setContext(c));
    load();
    const timer = setInterval(() => {
      setNow(Date.now());
      load();
    }, 2000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      live = false;
      clearInterval(timer);
      clearInterval(clock);
    };
  }, [open, id]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  if (list.length === 0) return null;

  const modelName = context?.model ? (models?.find((m) => m.resolvedModel === context.model || m.value === context.model)?.displayName ?? context.model) : '';
  const pick = (a: AgentInfo) => {
    setOpen(false);
    store.focusAgent(a.toolUseId);
  };

  return (
    <div className="agent-map" ref={box}>
      <button className={`chip agent-btn${working ? ' working' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} title="Carte des agents">
        <span className="agent-dot" />
        {list.length} {list.length > 1 ? 'agents' : 'agent'}
      </button>
      {open && (
        <div className="agent-pop" role="dialog" aria-label="Carte des agents">
          <div className="agent-pop-head">
            <b>Carte des agents</b>
            <button className="agent-close" onClick={() => setOpen(false)} title="Fermer (Échap)">
              ×
            </button>
          </div>
          <div className="agent-count">
            {list.length} {list.length > 1 ? 'agents' : 'agent'}
            {working > 0 && ` · ${working} en cours`}
          </div>
          <div className="agent-row main">
            <div className="agent-name">{title}</div>
            <div className="agent-sub">
              Agent principal
              {modelName && ` · ${modelName}`}
              {context ? ` · ${formatTokens(context.totalTokens)} jetons en contexte` : ''}
            </div>
          </div>
          {list.map(([taskId, a]) => (
            <button key={taskId} className={`agent-row sub depth-${Math.min(a.depth, 3)}`} onClick={() => pick(a)} title="Voir le travail du sous-agent">
              <div className="agent-name">{a.description || 'Sous-agent'}</div>
              <div className="agent-sub">
                <span className={`agent-state ${a.status}`}>
                  {a.status === 'running' && <span className="spinner" />}
                  {STATUS[a.status] ?? a.status}
                </span>
                {` · ${formatDuration(elapsed(a, now))}`}
                {a.toolUses != null && ` · ${a.toolUses} ${a.toolUses > 1 ? 'outils' : 'outil'}`}
                {a.tokens != null && ` · ${formatTokens(a.tokens)} jetons`}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
