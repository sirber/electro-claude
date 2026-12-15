import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Conversation } from '../src/shared/types';
import type { ConvState } from '../src/renderer/reducer';

const made: string[] = [];

/** A new temporary folder. Call `cleanupTmp()` in `afterEach` to remove all of them. */
export function tmpDir(prefix = 'ec-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}

export function cleanupTmp(): void {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

/** Set an environment variable for a test and give back the function that restores it. */
export function setEnv(name: string, value: string | undefined): () => void {
  const before = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  return () => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  };
}

export function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
}

/** Write one JSON object on each line, as the CLI does in a session file. */
export function writeJsonl(file: string, records: unknown[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

export function emptyConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'c1',
    title: 'Test',
    cwd: '/tmp/project',
    model: 'default',
    effort: '',
    permissionMode: 'cli',
    createdAt: 1,
    updatedAt: 1,
    messages: [],
    ...overrides,
  };
}

export function emptyState(overrides: Partial<ConvState> = {}): ConvState {
  return {
    conv: emptyConversation(),
    draft: false,
    alive: true,
    turns: 1,
    interrupted: false,
    permissions: [],
    ...overrides,
  };
}
