import { watch } from 'node:fs';
import { build } from './build';

const electronBin = process.platform === 'win32' ? 'node_modules/.bin/electron.exe' : 'node_modules/.bin/electron';
let electron: ReturnType<typeof Bun.spawn> | null = null;
let restarting = false;

function startElectron(): void {
  electron = Bun.spawn([electronBin, '.', ...process.argv.slice(2)], {
    env: { ...process.env, ELECTRO_DEV: '1' },
    stdio: ['inherit', 'inherit', 'inherit'],
  });
  electron.exited.then((code) => {
    if (!restarting) process.exit(code ?? 0);
  });
}

if (!(await build('all', true))) process.exit(1);
startElectron();

// Renderer changes: rebuild, and the main process reloads the window.
// Main or preload changes: rebuild everything and restart Electron.
const changed = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;

watch('src', { recursive: true }, (_event, file) => {
  if (!file) return;
  changed.add(String(file).split(/[\\/]/)[0]);
  clearTimeout(timer);
  timer = setTimeout(rebuild, 150);
});

async function rebuild(): Promise<void> {
  const parts = [...changed];
  changed.clear();
  const rendererOnly = parts.every((p) => p === 'renderer');
  if (!(await build(rendererOnly ? 'renderer' : 'all', true))) return;
  if (rendererOnly || !electron) return;
  restarting = true;
  electron.kill();
  await electron.exited;
  restarting = false;
  startElectron();
}
