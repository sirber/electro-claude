import type { Block, Conversation, UiMessage } from '../shared/types';

export interface PermissionRequest {
  requestId: string;
  toolName: string;
  input: any;
  description?: string;
  suggestions?: any[];
  toolUseId?: string;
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
  /** The next prompt that the CLI predicts, after a turn. It is kept in memory only, and a new turn clears it. */
  suggestion?: string;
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

function updateTool(conv: Conversation, toolId: string, fn: (b: Extract<Block, { type: 'tool' }>) => Block): Conversation {
  for (let i = conv.messages.length - 1; i >= 0; i--) {
    const m = conv.messages[i];
    const j = m.blocks.findIndex((b) => b.type === 'tool' && b.id === toolId);
    if (j >= 0) {
      const blocks = m.blocks.slice();
      blocks[j] = fn(blocks[j] as Extract<Block, { type: 'tool' }>);
      const messages = conv.messages.slice();
      messages[i] = { ...m, blocks };
      return { ...conv, messages };
    }
  }
  return conv;
}

function finishOpenTools(conv: Conversation): Conversation {
  let changed = false;
  const messages = conv.messages.map((m) => {
    if (!m.blocks.some((b) => b.type === 'tool' && !b.done)) return m;
    changed = true;
    return { ...m, blocks: m.blocks.map((b) => (b.type === 'tool' && !b.done ? { ...b, done: true } : b)) };
  });
  return changed ? { ...conv, messages } : conv;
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

function reduceStream(s: ConvState, ev: any): ConvState {
  switch (ev?.type) {
    case 'message_start': {
      const id = ev.message?.id ?? uid();
      return { ...s, currentMsgId: id, suggestion: undefined, conv: ensureAssistant(s.conv, id, true) };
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
      let conv = finishOpenTools(s.conv);
      if (!m.expected && m.code !== 0) {
        const why = m.stderr ? `\n\n${m.stderr}` : '';
        conv = addMessage(conv, newMessage('error', `Le processus Claude s'est arrêté (code ${m.code ?? m.signal}).${why}`));
      }
      return { ...s, conv, alive: false, turns: 0, permissions: [], interrupted: false };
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
      if (m.parent_tool_use_id) return s;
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
      if (m.parent_tool_use_id) return s;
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
      return { ...s, conv, turns: 0, interrupted: false, currentMsgId: undefined, permissions: [] };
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
          },
        ],
      };
    }

    // With --prompt-suggestions, the CLI sends a predicted next prompt after each turn.
    case 'prompt_suggestion': {
      const text = typeof m.suggestion === 'string' ? m.suggestion.trim() : '';
      return text ? { ...s, suggestion: text } : s;
    }

    case 'control_cancel_request':
      return { ...s, permissions: s.permissions.filter((p) => p.requestId !== m.request_id) };

    default:
      return s;
  }
}
