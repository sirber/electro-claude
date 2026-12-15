import { describe, expect, test } from 'bun:test';
import { reduce, toolResultText, type ConvState } from '../src/renderer/reducer';
import type { Block, UiMessage } from '../src/shared/types';
import { emptyState } from './helpers';

/** Apply a list of events, one after the other. */
function run(events: any[], start: ConvState = emptyState()): ConvState {
  return events.reduce((s, ev) => reduce(s, ev), start);
}

const stream = (event: any, extra: object = {}) => ({ type: 'stream_event', event, ...extra });
const tools = (m: UiMessage) => m.blocks.filter((b): b is Extract<Block, { type: 'tool' }> => b.type === 'tool');

describe('streamed text', () => {
  const events = [
    stream({ type: 'message_start', message: { id: 'msg_1' } }),
    stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } }),
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' world' } }),
    stream({ type: 'content_block_stop', index: 0 }),
  ];

  test('partial text builds one assistant message', () => {
    const s = run(events);
    expect(s.conv.messages).toHaveLength(1);
    expect(s.conv.messages[0].role).toBe('assistant');
    expect(s.conv.messages[0].streamed).toBe(true);
    expect(s.conv.messages[0].blocks).toEqual([{ type: 'text', text: 'Hello world', i: 0 }]);
    expect(s.currentMsgId).toBe('msg_1');
  });

  test('the final assistant message does not repeat streamed text', () => {
    const s = run([
      ...events,
      { type: 'assistant', message: { id: 'msg_1', content: [{ type: 'text', text: 'Hello world' }] } },
    ]);
    expect(s.conv.messages).toHaveLength(1);
    expect(s.conv.messages[0].blocks).toHaveLength(1);
  });

  test('thinking deltas build a thinking block', () => {
    const s = run([
      stream({ type: 'message_start', message: { id: 'msg_2' } }),
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me ' } }),
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'see' } }),
    ]);
    expect(s.conv.messages[0].blocks).toEqual([{ type: 'thinking', text: 'Let me see', i: 0 }]);
  });

  test('a delta before message_start is ignored', () => {
    const s = run([stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } })]);
    expect(s.conv.messages).toEqual([]);
  });
});

describe('tool calls', () => {
  const start = [
    stream({ type: 'message_start', message: { id: 'msg_1' } }),
    stream({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tool_1', name: 'Bash' } }),
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"command":' } }),
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '"ls"}' } }),
  ];

  test('the input arrives in pieces and is parsed at the end of the block', () => {
    const during = run(start);
    expect(tools(during.conv.messages[0])[0]).toMatchObject({ partial: '{"command":"ls"}', input: {}, done: false });
    const after = run([stream({ type: 'content_block_stop', index: 0 })], during);
    const tool = tools(after.conv.messages[0])[0];
    expect(tool.input).toEqual({ command: 'ls' });
    expect(tool.partial).toBeUndefined();
  });

  test('input that is not valid JSON stays as partial text', () => {
    const s = run([
      stream({ type: 'message_start', message: { id: 'm' } }),
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: 'Bash' } }),
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"a":' } }),
      stream({ type: 'content_block_stop', index: 0 }),
    ]);
    expect(tools(s.conv.messages[0])[0].partial).toBe('{"a":');
  });

  test('the assistant message gives the final input of a streamed tool', () => {
    const s = run([
      ...start,
      { type: 'assistant', message: { id: 'msg_1', content: [{ type: 'tool_use', id: 'tool_1', name: 'Bash', input: { command: 'ls' } }] } },
    ]);
    expect(s.conv.messages[0].blocks).toHaveLength(1);
    expect(tools(s.conv.messages[0])[0]).toMatchObject({ input: { command: 'ls' }, partial: undefined });
  });

  test('a tool_result closes the matching tool call', () => {
    const s = run([
      ...start,
      stream({ type: 'content_block_stop', index: 0 }),
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool_1', content: 'a.txt\nb.txt' }] } },
    ]);
    expect(tools(s.conv.messages[0])[0]).toMatchObject({ result: 'a.txt\nb.txt', isError: false, done: true });
  });

  test('a tool_result with is_error is marked as an error', () => {
    const s = run([
      ...start,
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool_1', content: 'boom', is_error: true }] } },
    ]);
    expect(tools(s.conv.messages[0])[0]).toMatchObject({ result: 'boom', isError: true, done: true });
  });

  test('a tool_result for an unknown tool changes nothing', () => {
    const before = run(start);
    const after = reduce(before, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'nope', content: 'x' }] } });
    expect(after.conv.messages).toEqual(before.conv.messages);
  });

  test('a message that is not an array of blocks is ignored', () => {
    const s = reduce(emptyState(), { type: 'user', message: { content: 'plain text' } });
    expect(s.conv.messages).toEqual([]);
  });

  test('without streaming, the assistant message adds text, thinking and tool blocks', () => {
    const s = run([
      {
        type: 'assistant',
        message: {
          id: 'msg_9',
          content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'text', text: 'Done' },
            { type: 'tool_use', id: 't9', name: 'Read', input: { file_path: '/a' } },
          ],
        },
      },
    ]);
    const m = s.conv.messages[0];
    expect(m.streamed).toBe(false);
    expect(m.blocks.map((b) => b.type)).toEqual(['thinking', 'text', 'tool']);
  });
});

describe('special messages', () => {
  test('a synthetic message (local command output) is plain text', () => {
    const s = run([{ type: 'assistant', message: { id: 'syn', model: '<synthetic>', content: [{ type: 'text', text: 'Usage:  19 %' }] } }]);
    expect(s.conv.messages[0].plain).toBe(true);
  });

  test('messages of a subagent are not shown', () => {
    const s = run([
      { type: 'assistant', parent_tool_use_id: 'task_1', message: { id: 'sub', content: [{ type: 'text', text: 'inside' }] } },
      stream({ type: 'message_start', message: { id: 'sub2' } }, { parent_tool_use_id: 'task_1' }),
      { type: 'user', parent_tool_use_id: 'task_1', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'y' }] } },
    ]);
    expect(s.conv.messages).toEqual([]);
  });

  test('unknown events and events without a type change nothing', () => {
    const s = emptyState();
    expect(reduce(s, { type: 'whatever' })).toBe(s);
    expect(reduce(s, null)).toBe(s);
    expect(reduce(s, { type: '_raw', line: 'x' })).toBe(s);
  });
});

describe('system events', () => {
  test('init stores the session id and the capabilities', () => {
    const s = run([{ type: 'system', subtype: 'init', session_id: 'sess-1', model: 'opus', tools: ['Bash'], mcp_servers: [], slash_commands: ['usage'] }]);
    expect(s.conv.sessionId).toBe('sess-1');
    expect(s.init).toMatchObject({ model: 'opus', tools: ['Bash'], slashCommands: ['usage'] });
  });

  test('compact_boundary adds a notice', () => {
    const s = run([{ type: 'system', subtype: 'compact_boundary' }]);
    expect(s.conv.messages[0]).toMatchObject({ role: 'notice' });
  });

  test('a request after a result makes the conversation busy again', () => {
    const idle = emptyState({ turns: 0 });
    expect(reduce(idle, { type: 'system', subtype: 'status', status: 'requesting' }).turns).toBe(1);
    const busy = emptyState({ turns: 2 });
    expect(reduce(busy, { type: 'system', subtype: 'status', status: 'requesting' }).turns).toBe(2);
  });

  test('_spawn marks the process alive and _init merges the answer', () => {
    const s = run([{ type: '_spawn' }, { type: '_init', response: { models: [1] } }, { type: '_init', response: { account: 'a' } }], emptyState({ alive: false }));
    expect(s.alive).toBe(true);
    expect(s.init).toEqual({ models: [1], account: 'a' });
  });
});

describe('the end of a turn', () => {
  const withOpenTool = () =>
    run([
      stream({ type: 'message_start', message: { id: 'msg_1' } }),
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'Bash' } }),
    ]);

  test('a result stops the turn, closes open tools and records the cost', () => {
    const s = reduce(withOpenTool(), { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.02, duration_ms: 1500 });
    expect(s.turns).toBe(0);
    expect(s.currentMsgId).toBeUndefined();
    expect(tools(s.conv.messages[0])[0].done).toBe(true);
    expect(s.conv.messages[0].meta).toEqual({ costUsd: 0.02, durationMs: 1500 });
    expect(s.conv.messages).toHaveLength(1);
  });

  test('a result clears the permission requests', () => {
    const s = reduce(emptyState({ permissions: [{ requestId: 'r', toolName: 'Bash', input: {} }] }), { type: 'result', subtype: 'success' });
    expect(s.permissions).toEqual([]);
  });

  test('a result after an interruption adds a notice', () => {
    const s = reduce(emptyState({ interrupted: true }), { type: 'result', subtype: 'error_during_execution', is_error: true });
    expect(s.interrupted).toBe(false);
    expect(s.conv.messages).toHaveLength(1);
    expect(s.conv.messages[0]).toMatchObject({ role: 'notice' });
  });

  test('a failed result adds an error with the text of the CLI', () => {
    const s = reduce(emptyState(), { type: 'result', subtype: 'success', is_error: true, result: 'Credit balance is too low' });
    expect(s.conv.messages[0]).toMatchObject({ role: 'error', blocks: [{ type: 'text', text: 'Credit balance is too low' }] });
  });

  test('a failed result without text uses the errors list, then the subtype', () => {
    const a = reduce(emptyState(), { type: 'result', subtype: 'error_max_turns', errors: ['one', 'two'] });
    expect(a.conv.messages[0].blocks).toEqual([{ type: 'text', text: 'one\ntwo' }]);
    const b = reduce(emptyState(), { type: 'result', subtype: 'error_max_turns' });
    expect(b.conv.messages[0].blocks).toEqual([{ type: 'text', text: 'error_max_turns' }]);
  });
});

describe('the process exit', () => {
  test('an expected exit adds no message', () => {
    const s = reduce(emptyState({ turns: 2 }), { type: '_exit', code: 0, expected: true });
    expect(s).toMatchObject({ alive: false, turns: 0, interrupted: false });
    expect(s.conv.messages).toEqual([]);
  });

  test('a clean exit adds no message', () => {
    expect(reduce(emptyState(), { type: '_exit', code: 0 }).conv.messages).toEqual([]);
  });

  test('a crash adds an error with the code and the stderr', () => {
    const s = reduce(emptyState(), { type: '_exit', code: 1, stderr: 'bad flag' });
    expect(s.conv.messages[0].role).toBe('error');
    const text = (s.conv.messages[0].blocks[0] as { text: string }).text;
    expect(text).toContain('code 1');
    expect(text).toContain('bad flag');
  });

  test('a signal is named when there is no exit code', () => {
    const s = reduce(emptyState(), { type: '_exit', code: null, signal: 'SIGKILL' });
    expect((s.conv.messages[0].blocks[0] as { text: string }).text).toContain('SIGKILL');
  });

  test('an exit closes open tools and clears the permission requests', () => {
    const open = run([
      stream({ type: 'message_start', message: { id: 'm' } }),
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: 'Bash' } }),
      { type: 'control_request', request_id: 'r', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } },
    ]);
    const s = reduce(open, { type: '_exit', code: 0, expected: true });
    expect(tools(s.conv.messages[0])[0].done).toBe(true);
    expect(s.permissions).toEqual([]);
  });
});

describe('permission requests', () => {
  const ask = {
    type: 'control_request',
    request_id: 'req_1',
    request: {
      subtype: 'can_use_tool',
      tool_name: 'Bash',
      input: { command: 'rm -r x' },
      description: 'Remove a folder',
      permission_suggestions: [{ type: 'addRules' }],
      tool_use_id: 'tool_7',
    },
  };

  test('a can_use_tool request is queued with its details', () => {
    const s = run([ask], emptyState());
    expect(s.permissions).toEqual([
      {
        requestId: 'req_1',
        toolName: 'Bash',
        input: { command: 'rm -r x' },
        description: 'Remove a folder',
        suggestions: [{ type: 'addRules' }],
        toolUseId: 'tool_7',
      },
    ]);
  });

  test('requests queue in order', () => {
    const s = run([ask, { ...ask, request_id: 'req_2' }]);
    expect(s.permissions.map((p) => p.requestId)).toEqual(['req_1', 'req_2']);
  });

  test('a cancel removes only its request', () => {
    const s = run([ask, { ...ask, request_id: 'req_2' }, { type: 'control_cancel_request', request_id: 'req_1' }]);
    expect(s.permissions.map((p) => p.requestId)).toEqual(['req_2']);
  });

  test('another control request is ignored', () => {
    const s = reduce(emptyState(), { type: 'control_request', request_id: 'x', request: { subtype: 'hook_callback' } });
    expect(s.permissions).toEqual([]);
  });
});

describe('prompt suggestions', () => {
  test('a prompt_suggestion message stores the text', () => {
    const s = reduce(emptyState({ turns: 0 }), { type: 'prompt_suggestion', suggestion: '  Add a test for this  ', uuid: 'u', session_id: 's' });
    expect(s.suggestion).toBe('Add a test for this');
  });

  test('an empty or invalid suggestion changes nothing', () => {
    const s = emptyState({ suggestion: 'keep me' });
    expect(reduce(s, { type: 'prompt_suggestion', suggestion: '   ' })).toBe(s);
    expect(reduce(s, { type: 'prompt_suggestion', suggestion: 42 })).toBe(s);
    expect(reduce(s, { type: 'prompt_suggestion' })).toBe(s);
  });

  test('a newer suggestion replaces the older one', () => {
    const s = run([{ type: 'prompt_suggestion', suggestion: 'one' }, { type: 'prompt_suggestion', suggestion: 'two' }]);
    expect(s.suggestion).toBe('two');
  });

  test('the suggestion stays after the result of the turn', () => {
    const s = run([{ type: 'result', subtype: 'success' }, { type: 'prompt_suggestion', suggestion: 'next' }]);
    expect(s.suggestion).toBe('next');
    expect(reduce(s, { type: 'result', subtype: 'success' }).suggestion).toBe('next');
  });

  test('a new turn clears the suggestion', () => {
    const s = run([stream({ type: 'message_start', message: { id: 'm2' } })], emptyState({ suggestion: 'old' }));
    expect(s.suggestion).toBeUndefined();
  });
});

describe('toolResultText', () => {
  test('keeps a string', () => expect(toolResultText('ok')).toBe('ok'));
  test('joins text blocks and names images', () => {
    expect(toolResultText([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }])).toBe('a\n[image]\nb');
  });
  test('writes other blocks as JSON', () => expect(toolResultText([{ type: 'x', n: 1 }])).toBe('{"type":"x","n":1}'));
  test('gives an empty string for null', () => expect(toolResultText(null)).toBe(''));
  test('writes an object as indented JSON', () => expect(toolResultText({ a: 1 })).toBe('{\n  "a": 1\n}'));
});
