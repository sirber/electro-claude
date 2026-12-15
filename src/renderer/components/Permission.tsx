import { useState } from 'react';
import type { PermissionRequest } from '../reducer';
import { store } from '../store';
import { Markdown } from './Markdown';
import { ToolInput, toolLabel, toolSummary } from './Tool';

const DENY_MESSAGE = 'The user denied this tool use.';

function QuestionCard({ convId, req }: { convId: string; req: PermissionRequest }) {
  const questions: any[] = Array.isArray(req.input?.questions) ? req.input.questions : [];
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});

  const toggle = (q: any, label: string) => {
    setPicked((p) => {
      const cur = p[q.question] ?? [];
      if (q.multiSelect) return { ...p, [q.question]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] };
      return { ...p, [q.question]: [label] };
    });
  };

  const submit = () => {
    const answers: Record<string, string> = {};
    for (const q of questions) {
      const list = [...(picked[q.question] ?? [])];
      if (other[q.question]?.trim()) list.push(other[q.question].trim());
      answers[q.question] = list.join(', ');
    }
    store.respondPermission(convId, req.requestId, { behavior: 'allow', updatedInput: { ...req.input, answers } });
  };

  return (
    <div className="perm">
      <div className="perm-title">Claude a une question</div>
      {questions.map((q) => (
        <div key={q.question} className="question">
          <div className="q-text">{q.question}</div>
          <div className="q-options">
            {(q.options ?? []).map((o: any) => (
              <button
                key={o.label}
                className={`q-option${(picked[q.question] ?? []).includes(o.label) ? ' on' : ''}`}
                onClick={() => toggle(q, o.label)}
              >
                <span className="q-label">{o.label}</span>
                {o.description && <span className="q-desc">{o.description}</span>}
              </button>
            ))}
          </div>
          <input
            className="q-other"
            placeholder="Autre réponse…"
            value={other[q.question] ?? ''}
            onChange={(e) => setOther({ ...other, [q.question]: e.target.value })}
          />
        </div>
      ))}
      <div className="perm-actions">
        <button onClick={() => store.respondPermission(convId, req.requestId, { behavior: 'deny', message: 'The user declined to answer.' })}>
          Ignorer
        </button>
        <button className="primary" onClick={submit}>
          Répondre
        </button>
      </div>
    </div>
  );
}

function PlanCard({ convId, req }: { convId: string; req: PermissionRequest }) {
  return (
    <div className="perm">
      <div className="perm-title">Claude propose un plan</div>
      <div className="plan">
        <Markdown text={String(req.input?.plan ?? '')} />
      </div>
      <div className="perm-actions">
        <button
          onClick={() =>
            store.respondPermission(convId, req.requestId, { behavior: 'deny', message: 'The user wants to keep planning. Ask what to change.' })
          }
        >
          Continuer à planifier
        </button>
        <button
          onClick={async () => {
            store.respondPermission(convId, req.requestId, { behavior: 'allow', updatedInput: req.input });
            // Go back to the CLI mode to carry out the plan, unless that mode is plan mode itself.
            const conv = store.states[convId]?.conv;
            const cli = conv ? await store.cliDefaults(conv.cwd, conv.model).catch(() => null) : null;
            store.updateSettings(convId, { permissionMode: cli && cli.permissionMode !== 'plan' ? 'cli' : 'default' });
          }}
        >
          Approuver
        </button>
        <button
          className="primary"
          onClick={() => {
            store.respondPermission(convId, req.requestId, { behavior: 'allow', updatedInput: req.input });
            store.updateSettings(convId, { permissionMode: 'acceptEdits' });
          }}
        >
          Approuver et accepter les modifications
        </button>
      </div>
    </div>
  );
}

export function PermissionCard({ convId, req }: { convId: string; req: PermissionRequest }) {
  if (req.toolName === 'AskUserQuestion') return <QuestionCard convId={convId} req={req} />;
  if (req.toolName === 'ExitPlanMode') return <PlanCard convId={convId} req={req} />;

  const allow = (always: boolean) =>
    store.respondPermission(convId, req.requestId, {
      behavior: 'allow',
      updatedInput: req.input,
      ...(always && req.suggestions?.length ? { updatedPermissions: req.suggestions } : {}),
    });

  return (
    <div className="perm">
      <div className="perm-title">
        {req.agentId ? `Un sous-agent${req.agentDescription ? ` (${req.agentDescription})` : ''}` : 'Claude'} veut utiliser <b>{toolLabel(req.toolName)}</b>
      </div>
      <div className="perm-desc">{req.description || toolSummary(req.toolName, req.input)}</div>
      <div className="perm-input">
        <ToolInput name={req.toolName} input={req.input} />
      </div>
      <div className="perm-actions">
        <button onClick={() => store.respondPermission(convId, req.requestId, { behavior: 'deny', message: DENY_MESSAGE })}>Refuser</button>
        {!!req.suggestions?.length && <button onClick={() => allow(true)}>Toujours autoriser</button>}
        <button className="primary" autoFocus onClick={() => allow(false)}>
          Autoriser
        </button>
      </div>
    </div>
  );
}
