import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { listHistory, loadHistory } from '../src/main/history';
import { cleanupTmp, setEnv, tmpDir, writeJsonl } from './helpers';

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ID_C = '33333333-3333-4333-8333-333333333333';

let config: string;
let restoreEnv: () => void;

beforeEach(() => {
  config = tmpDir('ec-claude-');
  restoreEnv = setEnv('CLAUDE_CONFIG_DIR', config);
});

afterEach(() => {
  restoreEnv();
  cleanupTmp();
});

const sessionFile = (project: string, id: string) => path.join(config, 'projects', project, `${id}.jsonl`);

const user = (text: unknown, extra: object = {}) => ({
  type: 'user',
  uuid: `u-${Math.random()}`,
  cwd: '/work/app',
  timestamp: '2026-12-01T10:00:00Z',
  message: { role: 'user', content: text },
  ...extra,
});

const assistant = (id: string, content: unknown[], extra: object = {}) => ({
  type: 'assistant',
  uuid: `a-${Math.random()}`,
  timestamp: '2026-12-01T10:00:05Z',
  message: { id, role: 'assistant', content },
  ...extra,
});

describe('listHistory', () => {
  test('returns nothing when the projects folder does not exist', () => {
    expect(listHistory()).toEqual([]);
  });

  test('summarizes a session: folder, first prompt, count and title', () => {
    writeJsonl(sessionFile('-work-app', ID_A), [
      user('Fix the login bug'),
      assistant('m1', [{ type: 'text', text: 'Sure' }]),
      user('Now add a test'),
    ]);
    const [entry] = listHistory();
    expect(entry).toMatchObject({
      sessionId: ID_A,
      cwd: '/work/app',
      title: 'Fix the login bug',
      firstPrompt: 'Fix the login bug',
      prompts: 2,
    });
    expect(entry.file).toBe(sessionFile('-work-app', ID_A));
  });

  test('the title is the custom title, else the AI title, else the first prompt', () => {
    writeJsonl(sessionFile('-p', ID_A), [user('first'), { type: 'ai-title', aiTitle: 'AI title' }, { type: 'custom-title', customTitle: 'My title' }]);
    writeJsonl(sessionFile('-p', ID_B), [user('first'), { type: 'ai-title', aiTitle: 'AI title' }]);
    writeJsonl(sessionFile('-p', ID_C), [user('first line\nsecond line')]);
    const byId = Object.fromEntries(listHistory().map((e) => [e.sessionId, e.title]));
    expect(byId).toEqual({ [ID_A]: 'My title', [ID_B]: 'AI title', [ID_C]: 'first line' });
  });

  test('does not count tool results, meta records, subagents and command wrappers as prompts', () => {
    writeJsonl(sessionFile('-p', ID_A), [
      user([{ type: 'tool_result', tool_use_id: 't', content: 'out' }]),
      user('meta text', { isMeta: true }),
      user('subagent text', { isSidechain: true }),
      user('<command-name>/usage</command-name>'),
      user('   '),
      user([{ type: 'text', text: 'The real prompt' }]),
    ]);
    const [entry] = listHistory();
    expect(entry.prompts).toBe(1);
    expect(entry.firstPrompt).toBe('The real prompt');
  });

  test('leaves out a session without a prompt, a file without a session id, and other files', () => {
    writeJsonl(sessionFile('-p', ID_A), [{ type: 'ai-title', aiTitle: 'Only a title' }]);
    writeJsonl(sessionFile('-p', 'not-a-session'), [user('hello')]);
    fs.writeFileSync(path.join(config, 'projects', '-p', `${ID_B}.txt`), 'x');
    fs.writeFileSync(path.join(config, 'projects', 'stray-file'), 'x');
    expect(listHistory()).toEqual([]);
  });

  test('skips a line that is not JSON', () => {
    fs.mkdirSync(path.dirname(sessionFile('-p', ID_A)), { recursive: true });
    fs.writeFileSync(sessionFile('-p', ID_A), `not json\n${JSON.stringify(user('hello'))}\n`);
    expect(listHistory()[0]?.prompts).toBe(1);
  });

  test('sorts the newest session first and reads sessions of several folders', () => {
    writeJsonl(sessionFile('-one', ID_A), [user('old')]);
    writeJsonl(sessionFile('-two', ID_B), [user('new')]);
    fs.utimesSync(sessionFile('-one', ID_A), new Date('2026-01-01'), new Date('2026-01-01'));
    fs.utimesSync(sessionFile('-two', ID_B), new Date('2026-06-01'), new Date('2026-06-01'));
    expect(listHistory().map((e) => e.sessionId)).toEqual([ID_B, ID_A]);
  });

  test('reads a changed file again', () => {
    const file = sessionFile('-p', ID_A);
    writeJsonl(file, [user('one')]);
    expect(listHistory()[0].prompts).toBe(1);
    writeJsonl(file, [user('one'), user('two'), user('three')]);
    fs.utimesSync(file, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    expect(listHistory()[0].prompts).toBe(3);
  });
});

describe('loadHistory', () => {
  test('turns a transcript into messages', () => {
    const file = sessionFile('-p', ID_A);
    writeJsonl(file, [
      user('List the files'),
      assistant('m1', [{ type: 'thinking', thinking: 'I will run ls' }, { type: 'text', text: 'Running ls.' }]),
      assistant('m1', [{ type: 'tool_use', id: 'tool_1', name: 'Bash', input: { command: 'ls' } }]),
      user([{ type: 'tool_result', tool_use_id: 'tool_1', content: 'a.txt\nb.txt' }]),
      assistant('m2', [{ type: 'text', text: 'Two files.' }]),
      { type: 'ai-title', aiTitle: 'List files' },
    ]);
    const loaded = loadHistory(file)!;
    expect(loaded.cwd).toBe('/work/app');
    expect(loaded.title).toBe('List files');
    expect(loaded.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant']);
    // The two records with the same message id are one message.
    const first = loaded.messages[1];
    expect(first.blocks.map((b) => b.type)).toEqual(['thinking', 'text', 'tool']);
    expect(first.blocks[2]).toMatchObject({ type: 'tool', id: 'tool_1', result: 'a.txt\nb.txt', isError: false, done: true });
  });

  test('a custom title wins over the AI title', () => {
    const file = sessionFile('-p', ID_A);
    writeJsonl(file, [user('hi'), { type: 'ai-title', aiTitle: 'AI' }, { type: 'custom-title', customTitle: 'Mine' }]);
    expect(loadHistory(file)!.title).toBe('Mine');
  });

  test('marks a tool as failed when the result is an error, and closes tools without a result', () => {
    const file = sessionFile('-p', ID_A);
    writeJsonl(file, [
      user('go'),
      assistant('m1', [
        { type: 'tool_use', id: 't1', name: 'Bash', input: {} },
        { type: 'tool_use', id: 't2', name: 'Read', input: {} },
      ]),
      user([{ type: 'tool_result', tool_use_id: 't1', content: 'failed', is_error: true }]),
    ]);
    const blocks = loadHistory(file)!.messages[1].blocks;
    expect(blocks[0]).toMatchObject({ isError: true, done: true });
    expect(blocks[1]).toMatchObject({ done: true });
    expect(blocks[1]).not.toHaveProperty('result');
  });

  test('skips subagent records', () => {
    const file = sessionFile('-p', ID_A);
    writeJsonl(file, [user('go'), assistant('s1', [{ type: 'text', text: 'inside' }], { isSidechain: true }), user('inside too', { isSidechain: true })]);
    expect(loadHistory(file)!.messages).toHaveLength(1);
  });

  test('skips meta records and command wrappers that are not commands', () => {
    const file = sessionFile('-p', ID_A);
    writeJsonl(file, [user('meta', { isMeta: true }), user('<local-command-caveat>x</local-command-caveat>'), user('real')]);
    const { messages } = loadHistory(file)!;
    expect(messages).toHaveLength(1);
    expect(messages[0].blocks).toEqual([{ type: 'text', text: 'real' }]);
  });

  test('shows a typed slash command as text with its arguments', () => {
    const file = sessionFile('-p', ID_A);
    writeJsonl(file, [user('<command-name>/model</command-name>\n<command-args>sonnet</command-args>'), user('<command-name>usage</command-name>')]);
    const { messages } = loadHistory(file)!;
    expect(messages.map((m) => m.blocks[0])).toEqual([
      { type: 'text', text: '/model sonnet' },
      { type: 'text', text: '/usage' },
    ]);
  });

  test('shows the output of a local command (/usage) as plain text, without its tags', () => {
    const file = sessionFile('-p', ID_A);
    writeJsonl(file, [
      user('<command-name>/usage</command-name>'),
      { type: 'system', subtype: 'local_command', uuid: 'sys1', timestamp: '2026-12-01T10:00:01Z', content: '<local-command-stdout>Weekly   19 %\nOpus     35 %</local-command-stdout>' },
    ]);
    const out = loadHistory(file)!.messages[1];
    expect(out).toMatchObject({ role: 'assistant', plain: true });
    expect(out.blocks).toEqual([{ type: 'text', text: 'Weekly   19 %\nOpus     35 %' }]);
  });

  test('marks a synthetic assistant message as plain', () => {
    const file = sessionFile('-p', ID_A);
    writeJsonl(file, [user('go'), { ...assistant('syn', [{ type: 'text', text: 'No cost data' }]), message: { id: 'syn', model: '<synthetic>', content: [{ type: 'text', text: 'No cost data' }] } }]);
    expect(loadHistory(file)!.messages[1].plain).toBe(true);
  });

  test('keeps the images of a prompt', () => {
    const file = sessionFile('-p', ID_A);
    writeJsonl(file, [user([{ type: 'text', text: 'What is this?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }])]);
    expect(loadHistory(file)!.messages[0].images).toEqual(['data:image/png;base64,AAAA']);
  });

  test('drops an assistant message that has no content', () => {
    const file = sessionFile('-p', ID_A);
    writeJsonl(file, [user('go'), assistant('m1', [])]);
    expect(loadHistory(file)!.messages).toHaveLength(1);
  });

  test('refuses a file outside the projects folder and a file that is not a transcript', () => {
    const outside = path.join(tmpDir(), `${ID_A}.jsonl`);
    writeJsonl(outside, [user('secret')]);
    expect(loadHistory(outside)).toBeNull();
    expect(loadHistory(path.join(config, 'projects', '..', 'settings.json'))).toBeNull();
    const notJsonl = path.join(config, 'projects', '-p', 'notes.txt');
    fs.mkdirSync(path.dirname(notJsonl), { recursive: true });
    fs.writeFileSync(notJsonl, 'x');
    expect(loadHistory(notJsonl)).toBeNull();
  });

  test('returns null for a file that does not exist', () => {
    expect(loadHistory(sessionFile('-p', ID_A))).toBeNull();
  });
});
