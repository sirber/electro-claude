import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeSession, claudeVersion, probeClaude, probeUsage, resolveClaudePath } from './claude';
import { listHistory, loadHistory, watchHistory } from './history';
import { cliDefaults, resolvePermissionMode } from './settings';
import { Store } from './store';
import { parseContextUsage, parseUsage } from '../shared/usage';
import type { AppInfo, Conversation, ImageAttachment, PermissionMode, PermissionResponse, SendPayload, Usage } from '../shared/types';

const isDev = process.env.ELECTRO_DEV === '1';
let win: BrowserWindow | null = null;
let store: Store;
const sessions = new Map<string, ClaudeSession>();

app.setName('Electro Claude');

function emit(convId: string, msg: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send('claude:event', convId, msg);
}

/** The release workflow sets the package version from the release tag. A dev build shows "dev". */
function appVersion(): string {
  return app.isPackaged ? app.getVersion() : 'dev';
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 760,
    minHeight: 520,
    title: `Electro Claude ${appVersion()}`,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#262624' : '#faf9f5',
    autoHideMenuBar: true,
    icon: path.join(app.getAppPath(), 'build/icon.png'),
    webPreferences: {
      preload: path.join(app.getAppPath(), 'dist/preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.loadFile(path.join(app.getAppPath(), 'dist/renderer/index.html'));

  // The page sets its title (with the number of conversations to see). Add the version to it.
  win.on('page-title-updated', (event, title) => {
    event.preventDefault();
    win?.setTitle(`${title} ${appVersion()}`);
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('file://')) return;
    event.preventDefault();
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
  });

  if (isDev) {
    let timer: NodeJS.Timeout | undefined;
    fs.watch(path.join(app.getAppPath(), 'dist/renderer'), () => {
      clearTimeout(timer);
      timer = setTimeout(() => win?.webContents.reloadIgnoringCache(), 200);
    });
  }

  win.on('closed', () => {
    win = null;
  });
}

let infoPromise: Promise<AppInfo> | null = null;

function getAppInfo(): Promise<AppInfo> {
  if (!infoPromise) {
    infoPromise = (async (): Promise<AppInfo> => {
      const base: AppInfo = { home: os.homedir(), platform: process.platform, claudePath: null, models: [], commands: [] };
      const bin = await resolveClaudePath();
      if (!bin) {
        return { ...base, error: 'Claude CLI introuvable. Installez Claude Code ou définissez la variable CLAUDE_PATH.' };
      }
      const [version, init] = await Promise.all([claudeVersion(bin), probeClaude(bin).catch((e: Error) => e)]);
      if (init instanceof Error) {
        return { ...base, claudePath: bin, version, error: init.message };
      }
      return {
        ...base,
        claudePath: bin,
        version,
        models: init?.models ?? [],
        commands: init?.commands ?? [],
        account: init?.account,
      };
    })();
    // Retry on the next call if the CLI was missing or failed.
    infoPromise.then((i) => {
      if (i.error) infoPromise = null;
    });
  }
  return infoPromise;
}

let usageRequest: Promise<Usage> | null = null;

/**
 * The plan usage, from the `get_usage` control request of the CLI. It asks a running process if there
 * is one, else it starts a short process. Only one request runs at a time: a second call gets the same answer.
 */
function getUsage(): Promise<Usage> {
  if (!usageRequest) {
    usageRequest = (async () => {
      let response: any;
      const live = [...sessions.values()].find((s) => s.alive);
      if (live) response = await live.request({ subtype: 'get_usage' }, 8000).catch(() => undefined);
      if (!response) {
        const bin = await resolveClaudePath();
        if (!bin) throw new Error('Claude CLI introuvable.');
        response = await probeUsage(bin);
      }
      return parseUsage(response);
    })().finally(() => {
      usageRequest = null;
    });
  }
  return usageRequest;
}

function buildContent(text: string, images: ImageAttachment[]): string | any[] {
  if (!images.length) return text;
  return [
    ...images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } })),
    ...(text ? [{ type: 'text', text }] : []),
  ];
}

function registerIpc(): void {
  ipcMain.handle('app:badge', (_e, count: number) => {
    // Shown on the dock icon on macOS and in some Linux launchers. Elsewhere it does nothing.
    app.setBadgeCount(Math.max(0, Math.floor(Number(count) || 0)));
  });

  ipcMain.handle('app:info', () => getAppInfo());
  ipcMain.handle('usage:get', () => getUsage());

  // The context window of a conversation that has a running process. The CLI answers without a model turn.
  ipcMain.handle('claude:contextUsage', async (_e, convId: string) => {
    const s = sessions.get(convId);
    if (!s?.alive) return null;
    try {
      return parseContextUsage(await s.request({ subtype: 'get_context_usage' }, 8000));
    } catch {
      return null;
    }
  });

  // The settings can change while the app runs, so they are read again on each call.
  ipcMain.handle('cli:defaults', async (_e, cwd: string, model: string) =>
    cliDefaults((await getAppInfo()).models, cwd || os.homedir(), model || 'default'),
  );

  ipcMain.handle('store:list', () => store.list());
  ipcMain.handle('store:load', (_e, id: string) => store.load(id));
  ipcMain.handle('store:save', (_e, conv: Conversation) => store.save(conv));
  ipcMain.handle('store:delete', (_e, id: string) => {
    sessions.get(id)?.kill();
    sessions.delete(id);
    store.delete(id);
  });

  ipcMain.handle('history:list', () => listHistory());
  ipcMain.handle('history:load', (_e, file: string) => loadHistory(file));

  ipcMain.handle('dialog:pickDirectory', async (_e, defaultPath?: string) => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Choisir le dossier de travail',
      defaultPath: defaultPath || os.homedir(),
      properties: ['openDirectory', 'createDirectory'],
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('claude:send', async (_e, convId: string, p: SendPayload) => {
    const bin = await resolveClaudePath();
    if (!bin) throw new Error('Claude CLI introuvable. Installez Claude Code ou définissez la variable CLAUDE_PATH.');
    if (!fs.existsSync(p.cwd)) throw new Error(`Le dossier n'existe pas : ${p.cwd}`);

    const models = (await getAppInfo()).models;
    const launchMode = resolvePermissionMode(p.permissionMode, p.cwd, p.model, models);

    let session = sessions.get(convId);
    if (session && (!session.alive || session.opts.cwd !== p.cwd || (session.opts.effort ?? '') !== p.effort)) {
      sessions.delete(convId);
      session.kill();
      session = undefined;
    }

    if (!session) {
      const s: ClaudeSession = new ClaudeSession(
        bin,
        { cwd: p.cwd, model: p.model, effort: p.effort, permissionMode: p.permissionMode, launchMode, resume: p.sessionId },
        (msg) => emit(convId, msg),
        (info) => {
          // Ignore the exit of a process that a newer one replaced.
          if (sessions.get(convId) !== s) return;
          sessions.delete(convId);
          emit(convId, { type: '_exit', ...info });
        },
      );
      sessions.set(convId, s);
      s.start();
      emit(convId, { type: '_spawn' });
      s.ready.then((r) => emit(convId, { type: '_init', response: r })).catch(() => {});
      session = s;
    } else {
      if (p.model !== session.opts.model) {
        session.opts.model = p.model;
        await session.request({ subtype: 'set_model', model: p.model === 'default' ? undefined : p.model }).catch(() => {});
      }
      // With "cli", the mode name stays the same when the settings change, so compare the resolved mode too.
      if (p.permissionMode !== session.opts.permissionMode || launchMode !== session.opts.launchMode) {
        session.opts.permissionMode = p.permissionMode;
        session.opts.launchMode = launchMode;
        await session.request({ subtype: 'set_permission_mode', mode: launchMode }).catch(() => {});
      }
    }

    session.sendUser(buildContent(p.text, p.images));
  });

  ipcMain.handle('claude:interrupt', async (_e, convId: string) => {
    await sessions.get(convId)?.request({ subtype: 'interrupt' }).catch(() => {});
  });

  ipcMain.handle('claude:respond', (_e, convId: string, requestId: string, response: PermissionResponse) => {
    sessions.get(convId)?.respondPermission(requestId, response);
  });

  ipcMain.handle('claude:setModel', async (_e, convId: string, model: string) => {
    const s = sessions.get(convId);
    if (!s?.alive) return;
    s.opts.model = model;
    await s.request({ subtype: 'set_model', model: model === 'default' ? undefined : model }).catch(() => {});
  });

  ipcMain.handle('claude:setPermissionMode', async (_e, convId: string, mode: PermissionMode) => {
    const s = sessions.get(convId);
    if (!s?.alive) return;
    s.opts.permissionMode = mode;
    s.opts.launchMode = resolvePermissionMode(mode, s.opts.cwd, s.opts.model ?? 'default', (await getAppInfo()).models);
    await s.request({ subtype: 'set_permission_mode', mode: s.opts.launchMode }).catch(() => {});
  });

  ipcMain.handle('claude:stop', (_e, convId: string) => {
    const s = sessions.get(convId);
    // Forget the process now, so that the next message starts a new one with --resume.
    sessions.delete(convId);
    s?.kill();
  });
}

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'));
  registerIpc();
  createWindow();
  getAppInfo();
  watchHistory((sessionId, file) => {
    if (win && !win.isDestroyed()) win.webContents.send('history:changed', sessionId, file);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  for (const s of sessions.values()) s.kill();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
