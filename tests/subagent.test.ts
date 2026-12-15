import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { loadHistory } from '../src/main/history';
import { reduce, type ConvState } from '../src/renderer/reducer';
import type { Block, UiMessage } from '../src/shared/types';
import { cleanupTmp, emptyState, setEnv, tmpDir } from './helpers';

// Lines recorded from a real run of Claude Code 2.1.347 with `--forward-subagent-text`, in the way that
// the app starts the CLI. A subagent in the background started, and it asked for a permission of its own.
// Long texts (the content of a file that the agent read) are cut, and the home folder is `/home/user`.
const FIXTURES = path.join(import.meta.dir, 'fixtures/subagent');
const live: any[] = fs
  .readFileSync(path.join(FIXTURES, 'live-background.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));

const AGENT_ID = 'a47ecddf60ab4928c';

/** The state after the first `n` lines of the recording. */
function after(n: number, start: ConvState = emptyState()): ConvState {
  return live.slice(0, n).reduce((s, m) => reduce(s, m), start);
}

type ToolBlock = Extract<Block, { type: 'tool' }>;
const toolsOf = (messages: UiMessage[]): ToolBlock[] => messages.flatMap((m) => m.blocks.filter((b): b is ToolBlock => b.type === 'tool'));
const agentCall = (s: ConvState) => toolsOf(s.conv.messages).find((t) => t.name === 'Agent')!;

describe('a subagent in a live run', () => {
  test('the start event marks the call as running and remembers the agent id', () => {
    const s = after(6); // up to task_started
    expect(agentCall(s)).toMatchObject({ name: 'Agent', running: true });
    expect(s.agents?.[AGENT_ID]).toEqual({ toolUseId: agentCall(s).id, description: 'List current directory files' });
  });

  test('the subagent keeps running after the result of the turn that started it', () => {
    const s = after(9); // up to the result of the main turn
    expect(s.turns).toBe(0);
    expect(agentCall(s)).toMatchObject({ done: true, running: true });
  });

  test('the progress events give what the subagent does now', () => {
    expect(agentCall(after(12)).activity).toBe('Reading ~/.claude/skills/example-skill/SKILL.md');
    expect(agentCall(after(16)).activity).toBe('Running List files in current directory');
  });

  test('the messages of the subagent go into its call, not into the main chat', () => {
    const s = after(live.length);
    const call = agentCall(s);
    expect(call.children!.flatMap((m) => m.blocks.map((b) => b.type))).toEqual(['tool', 'tool', 'text']);
    const inner = toolsOf(call.children!);
    expect(inner.map((t) => t.name)).toEqual(['Read', 'Bash']);
    // The main chat has no message of the subagent.
    const childIds = new Set(call.children!.map((m) => m.id));
    expect(s.conv.messages.some((m) => childIds.has(m.id))).toBe(false);
    const mainText = s.conv.messages.flatMap((m) => m.blocks).filter((b) => b.type === 'text');
    expect(mainText).toHaveLength(2);
  });

  test('the results of the tools of the subagent close them', () => {
    const inner = toolsOf(agentCall(after(live.length)).children!);
    expect(inner.every((t) => t.done)).toBe(true);
    expect(inner[1].result).toBe('a.txt\nb.txt');
    expect(inner[1].isError).toBe(false);
  });

  test('the records with the same message id are one message', () => {
    // The thinking record and the tool call of the subagent come in two records with one message id.
    const call = agentCall(after(11));
    expect(call.children).toHaveLength(1);
    expect(toolsOf(call.children!).map((t) => t.name)).toEqual(['Read']);
  });

  test('the end events stop the indicator', () => {
    const s = after(live.length);
    expect(agentCall(s)).toMatchObject({ done: true, running: false });
    expect(agentCall(s).activity).toBeUndefined();
  });

  test('a permission request of the subagent has its agent id and what it was asked to do', () => {
    const s = after(13); // up to the request of the subagent
    expect(s.permissions).toHaveLength(1);
    expect(s.permissions[0]).toMatchObject({ toolName: 'Read', agentId: AGENT_ID, agentDescription: 'List current directory files' });
  });

  test('a permission request of the main agent has no agent id', () => {
    const s = after(3); // up to the first request
    expect(s.permissions[0].toolName).toBe('Read');
    expect(s.permissions[0].agentId).toBeUndefined();
  });

  test('the end of the process stops a subagent that is still running', () => {
    const s = reduce(after(12), { type: '_exit', code: 0, expected: true });
    expect(agentCall(s)).toMatchObject({ done: true, running: false });
    expect(agentCall(s).activity).toBeUndefined();
  });

  test('a streamed partial event of a subagent is still ignored', () => {
    const s = after(6);
    const next = reduce(s, { type: 'stream_event', parent_tool_use_id: agentCall(s).id, event: { type: 'message_start', message: { id: 'x' } } });
    expect(next).toBe(s);
  });
});

describe('nested subagents', () => {
  // Not recorded: the events are written by hand, with the fields of the recording.
  test('a subagent that starts another one gets the work of that one in its own children', () => {
    const lines = [
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'outer', name: 'Agent', input: { description: 'outer' } }] } },
      { type: 'assistant', parent_tool_use_id: 'outer', message: { id: 'm2', content: [{ type: 'tool_use', id: 'inner', name: 'Agent', input: { description: 'inner' } }] } },
      { type: 'assistant', parent_tool_use_id: 'inner', message: { id: 'm3', content: [{ type: 'tool_use', id: 'leaf', name: 'Bash', input: { command: 'ls' } }] } },
      { type: 'user', parent_tool_use_id: 'inner', message: { content: [{ type: 'tool_result', tool_use_id: 'leaf', content: 'a.txt' }] } },
    ];
    const s = lines.reduce((st, m) => reduce(st, m), emptyState());
    const outer = toolsOf(s.conv.messages)[0];
    const inner = toolsOf(outer.children!)[0];
    expect(inner.id).toBe('inner');
    expect(toolsOf(inner.children!)[0]).toMatchObject({ id: 'leaf', result: 'a.txt', done: true });
  });
});

describe('a subagent in a saved session', () => {
  let config: string;
  let restore: () => void;
  beforeEach(() => {
    config = tmpDir('ec-claude-');
    restore = setEnv('CLAUDE_CONFIG_DIR', config);
    fs.cpSync(path.join(FIXTURES, 'sessions'), path.join(config, 'projects', '-tmp-work'), { recursive: true });
  });
  afterEach(() => {
    restore();
    cleanupTmp();
  });

  const load = (id: string) => loadHistory(path.join(config, 'projects', '-tmp-work', `${id}.jsonl`))!;

  // A real session where the subagent ran in the foreground, and its transcript is in `subagents/`.
  const FOREGROUND = '8782bcd7-54b6-463f-b651-57623d918f73';
  // A real session where the subagent ran in the background and ended with a hand-back report.
  const BACKGROUND = '49789bc8-da30-467e-9da1-fbdc5dcede90';

  test('the transcript of the subagent is read, and linked to its call by the id in the meta file', () => {
    const { messages } = load(FOREGROUND);
    const call = toolsOf(messages).find((t) => t.name === 'Agent')!;
    expect(call.children).toBeDefined();
    expect(toolsOf(call.children!).map((t) => t.name)).toEqual(['Read', 'Bash']);
    expect(toolsOf(call.children!)[1]).toMatchObject({ done: true, result: 'a.txt\nb.txt' });
    expect(call.children!.at(-1)!.blocks.at(-1)).toMatchObject({ type: 'text' });
  });

  test('the prompt of the subagent is not a message: it is the input of the call', () => {
    const call = toolsOf(load(FOREGROUND).messages).find((t) => t.name === 'Agent')!;
    expect(call.children!.every((m) => m.role === 'assistant')).toBe(true);
    expect(call.input.prompt).toContain('ls');
  });

  test('the main chat has none of the messages of the subagent', () => {
    const { messages } = load(FOREGROUND);
    const call = toolsOf(messages).find((t) => t.name === 'Agent')!;
    const childIds = new Set(call.children!.map((m) => m.id));
    expect(messages.some((m) => childIds.has(m.id))).toBe(false);
  });

  test('a background subagent has its hand-back report', () => {
    const call = toolsOf(load(BACKGROUND).messages).find((t) => t.name === 'Agent')!;
    const handback = toolsOf(call.children!).find((t) => t.name === 'SubagentHandback')!;
    expect(handback.input.message).toContain('a.txt');
  });

  test('a session without a subagent folder loads as before', () => {
    fs.rmSync(path.join(config, 'projects', '-tmp-work', FOREGROUND), { recursive: true });
    const call = toolsOf(load(FOREGROUND).messages).find((t) => t.name === 'Agent')!;
    expect(call.children).toBeUndefined();
  });

  test('a meta file without its transcript, or with another name, is ignored', () => {
    const dir = path.join(config, 'projects', '-tmp-work', FOREGROUND, 'subagents');
    fs.writeFileSync(path.join(dir, 'agent-missing.meta.json'), JSON.stringify({ toolUseId: 'toolu_nope' }));
    fs.writeFileSync(path.join(dir, 'notes.meta.json'), '{}');
    const call = toolsOf(load(FOREGROUND).messages).find((t) => t.name === 'Agent')!;
    expect(call.children).toBeDefined();
  });
});
