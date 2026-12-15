import type { Block, Conversation, UiMessage } from '../shared/types';

export interface PermissionRequest {
  requestId: string;
  toolName: string;
  input: any;
  description?: string;
  suggestions?: any[];
  toolUseId?: string;
  /** Set when a subagent asks. The main agent has no id. */
  agentId?: string;
  /** What the subagent was asked to do, when the app knows its id. */
  agentDescription?: string;
}

/** One subagent of a conversation, from the `task_*` events of the CLI. */
export interface AgentInfo {
  toolUseId: string;
  description?: string;
  /** 1 for a subagent of the main agent, 2 for a subagent of a subagent, and so on. */
  depth: number;
  /** "running", then the final status of the CLI ("completed", "failed", "killed"). */
  status: string;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  tokens?: number;
  toolUses?: number;
}

export interface ConvState {
  conv: Conversation;
  draft: boolean;
  alive: boolean;
  turns: number; // above 0 while the CLI works on a turn
  interrupted: boolean;
  /** True while the terminal continues this session. The app then follows the transcript file. */
  external?: boolean;
  permissions: PermissionRequest[];
  currentMsgId?: string;
  init?: any;
  /** The subagents of this run, by agent id. The CLI announces each one with a `task_started` event. */
  agents?: Record<string, AgentInfo>;
}

export const uid = (): string => crypto.randomUUID();

export function newMessage(role: UiMessage['role'], text: string, extra: Partial<UiMessage> = {}): UiMessage {
  return { id: uid(), role, blocks: text ? [{ type: 'text', text }] : [], ts: Date.now(), ...extra };
}

function addMessage(conv: Conversation, msg: UiMessage): Conversation {
  return { ...conv, messages: [...conv.messages, msg] };
}

function updateMessage(conv: Conversation, id: string, fn: (m: UiMessage) => UiMessage): Conversation {
  for (let i = conv.messages.length - 1; i >= 0; i--) {
    if (conv.messages[i].id === id) {
      const messages = conv.messages.slice();
      messages[i] = fn(messages[i]);
      return { ...conv, messages };
    }
  }
  return conv;
}

function ensureAssistant(conv: Conversation, id: string, streamed: boolean): Conversation {
  if (conv.messages.some((m) => m.id === id)) return conv;
  return addMessage(conv, { id, role: 'assistant', blocks: [], ts: Date.now(), streamed });
}

type ToolBlock = Extract<Block, { type: 'tool' }>;

/** Change the tool call with this id. It can be at the top of a message or inside the work of a subagent. */
function mapTool(messages: UiMessage[], toolId: string, fn: (b: ToolBlock) => Block): UiMessage[] | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    for (let j = 0; j < m.blocks.length; j++) {
      const b = m.blocks[j];
      if (b.type !== 'tool') continue;
      let next: Block | null = null;
      if (b.id === toolId) next = fn(b);
      else if (b.children) {
        const inner = mapTool(b.children, toolId, fn);
        if (inner) next = { ...b, children: inner };
      }
      if (!next) continue;
      const blocks = m.blocks.slice();
      blocks[j] = next;
      const out = messages.slice();
      out[i] = { ...m, blocks };
      return out;
    }
  }
  return null;
}

function updateTool(conv: Conversation, toolId: string, fn: (b: ToolBlock) => Block): Conversation {
  const messages = mapTool(conv.messages, toolId, fn);
  return messages ? { ...conv, messages } : conv;
}

function hasOpenTool(messages: UiMessage[]): boolean {
  return messages.some((m) => m.blocks.some((b) => b.type === 'tool' && (!b.done || b.running || (b.children && hasOpenTool(b.children)))));
}

/**
 * Mark the open tool calls as done. A subagent in the background keeps working after the `result` of the
 * turn that started it, so it stays running unless `final` is true (the process ended).
 */
function closeTools(messages: UiMessage[], final: boolean): UiMessage[] {
  return messages.map((m) => {
    if (!hasOpenTool([m])) return m;
    return {
      ...m,
      blocks: m.blocks.map((b) => {
        if (b.type !== 'tool' || !(!b.done || b.running || b.children)) return b;
        if (b.running && !final) return b.done ? b : { ...b, done: true };
        return { ...b, done: true, running: b.running ? false : b.running, activity: undefined, children: b.children && closeTools(b.children, final) };
      }),
    };
  });
}

function finishOpenTools(conv: Conversation, final = false): Conversation {
  return hasOpenTool(conv.messages) ? { ...conv, messages: closeTools(conv.messages, final) } : conv;
}

export function toolResultText(content: any): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (c?.type === 'text' ? c.text : c?.type === 'image' ? '[image]' : JSON.stringify(c)))
      .join('\n');
  }
  return content == null ? '' : JSON.stringify(content, null, 2);
}

/** Add the content of one assistant record of a subagent to its messages. Records with the same message id are one message. */
function addSubAssistant(children: UiMessage[], id: string, content: any[]): UiMessage[] {
  const at = children.findIndex((m) => m.id === id);
  const msg: UiMessage = at >= 0 ? children[at] : { id, role: 'assistant', blocks: [], ts: Date.now() };
  let blocks = msg.blocks;
  for (const c of content) {
    if (c.type === 'tool_use' || c.type === 'server_tool_use') {
      if (blocks.some((b) => b.type === 'tool' && b.id === c.id)) continue;
      blocks = [...blocks, { type: 'tool', id: c.id, name: c.name, input: c.input, done: false }];
    } else if (c.type === 'text' && c.text) {
      blocks = [...blocks, { type: 'text', text: c.text }];
    } else if (c.type === 'thinking' && c.thinking) {
      blocks = [...blocks, { type: 'thinking', text: c.thinking }];
    }
  }
  const next = { ...msg, blocks };
  if (at < 0) return [...children, next];
  const out = children.slice();
  out[at] = next;
  return out;
}

/**
 * A message of a subagent, from `--forward-subagent-text`. It has the id of the `Agent` call in
 * `parent_tool_use_id`. The work goes into the `children` of that call, and not into the main chat.
 */
function reduceSub(s: ConvState, m: any): ConvState {
  const parent: string = m.parent_tool_use_id;
  if (m.type === 'assistant') {
    const msg = m.message ?? {};
    const id: string = msg.id ?? uid();
    const content: any[] = Array.isArray(msg.content) ? msg.content : [];
    return { ...s, conv: updateTool(s.conv, parent, (b) => ({ ...b, children: addSubAssistant(b.children ?? [], id, content) })) };
  }
  // A user record of a subagent holds its prompt (already in the input of the call) and the results of its tools.
  const content = m.message?.content;
  if (!Array.isArray(content)) return s;
  let conv = s.conv;
  for (const c of content) {
    if (c.type !== 'tool_result') continue;
    conv = updateTool(conv, c.tool_use_id, (b) => ({ ...b, result: toolResultText(c.content), isError: !!c.is_error, done: true }));
  }
  return { ...s, conv };
}

/** The numbers of the `usage` field of a `task_progress` or `task_notification` event. */
function usageOf(u: any): Partial<AgentInfo> {
  const out: Partial<AgentInfo> = {};
  if (typeof u?.total_tokens === 'number') out.tokens = u.total_tokens;
  if (typeof u?.tool_uses === 'number') out.toolUses = u.tool_uses;
  if (typeof u?.duration_ms === 'number') out.durationMs = u.duration_ms;
  return out;
}

function patchAgent(agents: ConvState['agents'], taskId: string, patch: Partial<AgentInfo>): ConvState['agents'] {
  const cur = agents?.[taskId];
  return cur ? { ...agents, [taskId]: { ...cur, ...patch } } : agents;
}

/**
 * A conversation that is saved while a subagent works has `running` and `activity` in its file. When the
 * app opens it again, no process works on it, so these marks must go.
 */
export function clearRunning(messages: UiMessage[]): UiMessage[] {
  return closeTools(messages, true);
}

function reduceStream(s: ConvState, ev: any): ConvState {
  switch (ev?.type) {
    case 'message_start': {
      const id = ev.message?.id ?? uid();
      return { ...s, currentMsgId: id, conv: ensureAssistant(s.conv, id, true) };
    }
    case 'content_block_start': {
      if (!s.currentMsgId) return s;
      const cb = ev.content_block ?? {};
      let block: Block | null = null;
      if (cb.type === 'text') block = { type: 'text', text: cb.text ?? '', i: ev.index };
      else if (cb.type === 'thinking') block = { type: 'thinking', text: cb.thinking ?? '', i: ev.index };
      else if (cb.type === 'tool_use' || cb.type === 'server_tool_use') {
        block = { type: 'tool', id: cb.id, name: cb.name, input: {}, partial: '', done: false, i: ev.index };
      }
      if (!block) return s;
      const b = block;
      return { ...s, conv: updateMessage(s.conv, s.currentMsgId, (m) => ({ ...m, blocks: [...m.blocks, b] })) };
    }
    case 'content_block_delta': {
      if (!s.currentMsgId) return s;
      const d = ev.delta ?? {};
      return {
        ...s,
        conv: updateMessage(s.conv, s.currentMsgId, (m) => ({
          ...m,
          blocks: m.blocks.map((b) => {
            if (b.i !== ev.index) return b;
            if (d.type === 'text_delta' && b.type === 'text') return { ...b, text: b.text + d.text };
            if (d.type === 'thinking_delta' && b.type === 'thinking') return { ...b, text: b.text + d.thinking };
            if (d.type === 'input_json_delta' && b.type === 'tool') return { ...b, partial: (b.partial ?? '') + d.partial_json };
            return b;
          }),
        })),
      };
    }
    case 'content_block_stop': {
      if (!s.currentMsgId) return s;
      return {
        ...s,
        conv: updateMessage(s.conv, s.currentMsgId, (m) => ({
          ...m,
          blocks: m.blocks.map((b) => {
            if (b.i !== ev.index || b.type !== 'tool' || !b.partial) return b;
            try {
              return { ...b, input: JSON.parse(b.partial), partial: undefined };
            } catch {
              return b;
            }
          }),
        })),
      };
    }
    default:
      return s;
  }
}

/** Apply one event from the CLI (or from the main process) to the conversation state. */
export function reduce(s: ConvState, m: any): ConvState {
  switch (m?.type) {
    case '_spawn':
      return { ...s, alive: true };

    case '_init':
      return { ...s, init: { ...s.init, ...m.response } };

    case '_exit': {
      let conv = finishOpenTools(s.conv, true);
      if (!m.expected && m.code !== 0) {
        const why = m.stderr ? `\n\n${m.stderr}` : '';
        conv = addMessage(conv, newMessage('error', `Le processus Claude s'est arrêté (code ${m.code ?? m.signal}).${why}`));
      }
      const agents = s.agents && Object.fromEntries(Object.entries(s.agents).map(([id, a]) => [id, a.status === 'running' ? { ...a, status: 'killed', endedAt: Date.now() } : a]));
      return { ...s, conv, agents, alive: false, turns: 0, permissions: [], interrupted: false };
    }

    case '_raw':
      return s;

    case 'system':
      if (m.subtype === 'init') {
        return {
          ...s,
          conv: { ...s.conv, sessionId: m.session_id },
          init: { ...s.init, model: m.model, tools: m.tools, mcpServers: m.mcp_servers, slashCommands: m.slash_commands },
        };
      }
      // The CLI announces each subagent, then reports its progress and its end. The agent id of its
      // messages and of its permission requests is the `task_id` of these events.
      if (m.subtype === 'task_started' && m.tool_use_id) {
        const info: AgentInfo = {
          toolUseId: m.tool_use_id,
          description: m.description,
          depth: typeof m.spawn_depth === 'number' ? m.spawn_depth : 1,
          status: 'running',
          startedAt: Date.parse(m.written_at) || Date.now(),
        };
        return { ...s, agents: { ...s.agents, [m.task_id]: info }, conv: updateTool(s.conv, m.tool_use_id, (b) => ({ ...b, running: true })) };
      }
      if (m.subtype === 'task_progress' && m.tool_use_id) {
        const activity = typeof m.description === 'string' ? m.description : undefined;
        const agents = patchAgent(s.agents, m.task_id, { ...usageOf(m.usage) });
        return { ...s, agents, conv: updateTool(s.conv, m.tool_use_id, (b) => ({ ...b, activity })) };
      }
      if ((m.subtype === 'task_updated' || m.subtype === 'task_notification') && m.task_id) {
        const status: string | undefined = m.subtype === 'task_updated' ? m.patch?.status : m.status;
        const toolId = m.tool_use_id ?? s.agents?.[m.task_id]?.toolUseId;
        if (!status || status === 'running') return s;
        const end = typeof m.patch?.end_time === 'number' ? m.patch.end_time : (s.agents?.[m.task_id]?.endedAt ?? Date.now());
        const agents = patchAgent(s.agents, m.task_id, { status, endedAt: end, ...usageOf(m.usage) });
        if (!toolId) return { ...s, agents };
        return { ...s, agents, conv: updateTool(s.conv, toolId, (b) => ({ ...b, running: false, activity: undefined })) };
      }
      if (m.subtype === 'compact_boundary') {
        return { ...s, conv: addMessage(s.conv, newMessage('notice', 'Conversation compactée')) };
      }
      // The CLI sends this before each model request. A turn that started after a
      // `result` (a message that the CLI did not merge into the previous turn) shows as busy again.
      if (m.subtype === 'status' && m.status === 'requesting' && s.turns === 0) {
        return { ...s, turns: 1 };
      }
      return s;

    case 'stream_event':
      if (m.parent_tool_use_id) return s;
      return reduceStream(s, m.event);

    case 'assistant': {
      if (m.parent_tool_use_id) return reduceSub(s, m);
      const msg = m.message ?? {};
      const id: string = msg.id ?? uid();
      const known = s.conv.messages.find((x) => x.id === id);
      let conv = ensureAssistant(s.conv, id, false);
      // The CLI answers local commands (/usage, /cost and others) with a synthetic message.
      if (msg.model === '<synthetic>') conv = updateMessage(conv, id, (x) => ({ ...x, plain: true }));
      const streamed = known?.streamed ?? false;
      for (const c of msg.content ?? []) {
        if (c.type === 'tool_use' || c.type === 'server_tool_use') {
          const exists = conv.messages.some((x) => x.id === id && x.blocks.some((b) => b.type === 'tool' && b.id === c.id));
          if (exists) conv = updateTool(conv, c.id, (b) => ({ ...b, input: c.input, partial: undefined }));
          else conv = updateMessage(conv, id, (x) => ({ ...x, blocks: [...x.blocks, { type: 'tool', id: c.id, name: c.name, input: c.input, done: false }] }));
        } else if (!streamed && c.type === 'text') {
          conv = updateMessage(conv, id, (x) => ({ ...x, blocks: [...x.blocks, { type: 'text', text: c.text }] }));
        } else if (!streamed && c.type === 'thinking' && c.thinking) {
          conv = updateMessage(conv, id, (x) => ({ ...x, blocks: [...x.blocks, { type: 'thinking', text: c.thinking }] }));
        }
      }
      return { ...s, conv };
    }

    case 'user': {
      if (m.parent_tool_use_id) return reduceSub(s, m);
      const content = m.message?.content;
      if (!Array.isArray(content)) return s;
      let conv = s.conv;
      for (const c of content) {
        if (c.type !== 'tool_result') continue;
        conv = updateTool(conv, c.tool_use_id, (b) => ({
          ...b,
          result: toolResultText(c.content),
          isError: !!c.is_error,
          done: true,
        }));
      }
      return { ...s, conv };
    }

    case 'result': {
      let conv = finishOpenTools(s.conv);
      const last = [...conv.messages].reverse().find((x) => x.role === 'assistant');
      if (last) {
        conv = updateMessage(conv, last.id, (x) => ({ ...x, meta: { costUsd: m.total_cost_usd, durationMs: m.duration_ms } }));
      }
      const failed = m.is_error || (m.subtype && m.subtype !== 'success');
      if (s.interrupted) {
        conv = addMessage(conv, newMessage('notice', 'Interrompu'));
      } else if (failed) {
        const text = (typeof m.result === 'string' && m.result) || (Array.isArray(m.errors) && m.errors.join('\n')) || m.subtype;
        conv = addMessage(conv, newMessage('error', String(text)));
      }
      // A message sent during a turn joins that turn, so one `result` can answer several
      // messages. The CLI is idle after a `result`, whatever the number of messages sent.
      // A subagent in the background can ask for a permission before the `result` of the turn that started
      // it. Its request stays until the user answers, the CLI cancels it, or the process ends.
      return { ...s, conv, turns: 0, interrupted: false, currentMsgId: undefined, permissions: s.permissions.filter((p) => p.agentId) };
    }

    case 'control_request': {
      const r = m.request ?? {};
      if (r.subtype !== 'can_use_tool') return s;
      return {
        ...s,
        permissions: [
          ...s.permissions,
          {
            requestId: m.request_id,
            toolName: r.tool_name,
            input: r.input,
            description: r.description,
            suggestions: r.permission_suggestions,
            toolUseId: r.tool_use_id,
            agentId: r.agent_id,
            agentDescription: r.agent_id ? s.agents?.[r.agent_id]?.description : undefined,
          },
        ],
      };
    }

    case 'control_cancel_request':
      return { ...s, permissions: s.permissions.filter((p) => p.requestId !== m.request_id) };

    default:
      return s;
  }
}
