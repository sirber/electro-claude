import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PermissionMode, PermissionResponse } from '../shared/types';

function isExecutable(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Ask the user's login shell, because a desktop launcher often gives a short PATH. */
function lookupInLoginShell(): Promise<string | null> {
  const shell = process.env.SHELL || '/bin/bash';
  return new Promise((resolve) => {
    execFile(shell, ['-l', '-c', 'command -v claude'], { timeout: 8000 }, (err, stdout) => {
      const found = stdout?.toString().trim().split('\n').pop();
      resolve(!err && found && isExecutable(found) ? found : null);
    });
  });
}

let resolved: Promise<string | null> | null = null;

export function resolveClaudePath(): Promise<string | null> {
  if (!resolved) {
    resolved = (async () => {
      const fromEnv = process.env.CLAUDE_PATH;
      if (fromEnv && isExecutable(fromEnv)) return fromEnv;
      const home = os.homedir();
      const dirs = [
        ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean),
        path.join(home, '.local/bin'),
        path.join(home, '.claude/local'),
        path.join(home, '.bun/bin'),
        path.join(home, '.npm-global/bin'),
        '/usr/local/bin',
        '/opt/homebrew/bin',
      ];
      const names = process.platform === 'win32' ? ['claude.exe'] : ['claude'];
      for (const dir of dirs) {
        for (const name of names) {
          const candidate = path.join(dir, name);
          if (isExecutable(candidate)) return candidate;
        }
      }
      return lookupInLoginShell();
    })();
  }
  return resolved;
}

export function claudeVersion(bin: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 10000 }, (err, stdout) => {
      resolve(err ? undefined : stdout.toString().trim());
    });
  });
}

export interface SessionOptions {
  cwd: string;
  model?: string;
  effort?: string;
  permissionMode: PermissionMode;
  /** The mode given to the CLI. It replaces "cli" with a real mode. */
  launchMode?: string;
  resume?: string;
  ephemeral?: boolean;
  /** Ask the CLI for a predicted next prompt after each turn (`--prompt-suggestions`). */
  promptSuggestions?: boolean;
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

/**
 * One running `claude -p` process in stream-json mode.
 * The process stays alive between turns: each user message goes to stdin as one JSON line.
 * Control requests (initialize, interrupt, set_model, permission answers) use the same channel.
 */
export class ClaudeSession {
  alive = false;
  ready: Promise<any> = Promise.resolve(null);
  private proc: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<string, Pending>();
  private seq = 0;
  private stderrTail = '';
  private expectedExit = false;

  constructor(
    private bin: string,
    public opts: SessionOptions,
    private onMessage: (msg: any) => void,
    private onExit: (info: { code: number | null; signal: string | null; stderr: string; expected: boolean }) => void,
  ) {}

  start(): void {
    const o = this.opts;
    const args = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-prompt-tool', 'stdio',
      '--allow-dangerously-skip-permissions',
      '--permission-mode', o.launchMode ?? (o.permissionMode === 'cli' ? 'default' : o.permissionMode),
    ];
    if (o.model && o.model !== 'default') args.push('--model', o.model);
    if (o.effort) args.push('--effort', o.effort);
    if (o.resume) args.push('--resume', o.resume);
    if (o.ephemeral) args.push('--no-session-persistence');
    if (o.promptSuggestions) args.push('--prompt-suggestions');

    const binDir = path.dirname(this.bin);
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: [binDir, process.env.PATH].filter(Boolean).join(path.delimiter) };
    // Electron sets this for its own Node. The CLI must not inherit it.
    delete env.ELECTRON_RUN_AS_NODE;

    const proc = spawn(this.bin, args, { cwd: o.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;
    this.alive = true;

    readline.createInterface({ input: proc.stdout }).on('line', (line) => {
      if (!line.trim()) return;
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        this.onMessage({ type: '_raw', text: line });
        return;
      }
      if (msg.type === 'control_response') {
        const r = msg.response ?? {};
        const p = this.pending.get(r.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(r.request_id);
          if (r.subtype === 'error') p.reject(new Error(r.error || 'control request failed'));
          else p.resolve(r.response);
        }
        return;
      }
      if (msg.type === 'control_request' && msg.request?.subtype !== 'can_use_tool') {
        // This app does not register hooks or SDK MCP servers, so it answers other requests with an error.
        this.write({
          type: 'control_response',
          response: { subtype: 'error', request_id: msg.request_id, error: `unsupported: ${msg.request?.subtype}` },
        });
        return;
      }
      this.onMessage(msg);
    });

    proc.stderr.on('data', (d: Buffer) => {
      this.stderrTail = (this.stderrTail + d.toString()).slice(-8000);
    });

    let exited = false;
    const finish = (code: number | null, signal: string | null) => {
      if (exited) return;
      exited = true;
      this.alive = false;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('process exited'));
      }
      this.pending.clear();
      this.onExit({ code, signal, stderr: this.stderrTail.trim(), expected: this.expectedExit });
    };
    proc.on('error', (err) => {
      this.stderrTail += `\n${err.message}`;
      finish(-1, null);
    });
    proc.on('exit', (code, signal) => finish(code, signal));
    proc.stdin.on('error', () => {});

    this.ready = this.request({ subtype: 'initialize' }, 60000);
    this.ready.catch(() => {});
  }

  private write(obj: unknown): void {
    if (this.alive && this.proc && !this.proc.stdin.destroyed) {
      this.proc.stdin.write(JSON.stringify(obj) + '\n');
    }
  }

  sendUser(content: string | any[]): void {
    this.write({ type: 'user', message: { role: 'user', content } });
  }

  request(request: Record<string, unknown>, timeoutMs = 30000): Promise<any> {
    if (!this.alive) return Promise.reject(new Error('process not running'));
    const id = `req_${++this.seq}_${Date.now()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`control request timed out: ${String(request.subtype)}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ type: 'control_request', request_id: id, request });
    });
  }

  respondPermission(requestId: string, response: PermissionResponse): void {
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
  }

  kill(): void {
    if (!this.proc || !this.alive) return;
    this.expectedExit = true;
    const proc = this.proc;
    proc.stdin.end();
    setTimeout(() => {
      if (this.alive) proc.kill('SIGTERM');
    }, 1500);
  }
}

/**
 * Start a short session without a prompt and ask it for the plan usage.
 * `get_usage` is a control request: it costs no model turn.
 */
export function probeUsage(bin: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const session = new ClaudeSession(
      bin,
      { cwd: os.homedir(), permissionMode: 'default', ephemeral: true },
      () => {},
      ({ code, stderr, expected }) => {
        if (!expected) reject(new Error(stderr || `claude exited with code ${code}`));
      },
    );
    session.start();
    session.ready
      .then(() => session.request({ subtype: 'get_usage' }, 20000))
      .then(resolve, reject)
      .finally(() => session.kill());
  });
}

/** Start a short session without a prompt, to read the models, commands and account. */
export function probeClaude(bin: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const session = new ClaudeSession(
      bin,
      { cwd: os.homedir(), permissionMode: 'default', ephemeral: true },
      () => {},
      ({ code, stderr, expected }) => {
        if (!expected) reject(new Error(stderr || `claude exited with code ${code}`));
      },
    );
    session.start();
    session.ready.then(
      (r) => {
        resolve(r);
        session.kill();
      },
      (e) => {
        reject(e);
        session.kill();
      },
    );
  });
}
