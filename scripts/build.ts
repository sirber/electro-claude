import { cp, mkdir, rm } from 'node:fs/promises';

export type Target = 'all' | 'renderer';

async function run(config: Parameters<typeof Bun.build>[0]): Promise<boolean> {
  const result = await Bun.build(config);
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    return false;
  }
  return true;
}

export async function build(target: Target = 'all', dev = false): Promise<boolean> {
  const started = performance.now();
  const steps: Promise<boolean>[] = [];

  if (target === 'all') {
    await rm('dist', { recursive: true, force: true });
    for (const [entry, outdir] of [
      ['src/main/main.ts', 'dist/main'],
      ['src/preload/preload.ts', 'dist/preload'],
    ]) {
      steps.push(
        run({
          entrypoints: [entry],
          outdir,
          target: 'node',
          format: 'cjs',
          external: ['electron'],
          sourcemap: dev ? 'linked' : 'none',
          minify: !dev,
        }),
      );
    }
  }

  steps.push(
    run({
      entrypoints: ['src/renderer/main.tsx'],
      outdir: 'dist/renderer',
      target: 'browser',
      format: 'esm',
      sourcemap: dev ? 'linked' : 'none',
      minify: !dev,
      define: { 'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production') },
    }),
  );

  const ok = (await Promise.all(steps)).every(Boolean);
  if (ok) {
    await mkdir('dist/renderer', { recursive: true });
    await cp('src/renderer/index.html', 'dist/renderer/index.html');
    console.log(`built ${target} in ${Math.round(performance.now() - started)} ms`);
  }
  return ok;
}

if (import.meta.main) {
  const ok = await build('all', process.argv.includes('--dev'));
  process.exit(ok ? 0 : 1);
}
