/** One entry of the folder filter: a working folder that has at least one conversation. */
export type FolderOption = { cwd: string; label: string; count: number; latest: number };

const segments = (p: string): string[] => p.split(/[\\/]/).filter(Boolean);

/**
 * The folders of the conversations, with the most recent first. The label is the folder name.
 * When two folders have the same name, the label adds the parent folders until they differ.
 */
export function folderOptions(items: { cwd: string; updatedAt: number }[]): FolderOption[] {
  const byCwd = new Map<string, { count: number; latest: number }>();
  for (const i of items) {
    if (!i.cwd) continue;
    const f = byCwd.get(i.cwd) ?? { count: 0, latest: 0 };
    f.count++;
    f.latest = Math.max(f.latest, i.updatedAt);
    byCwd.set(i.cwd, f);
  }
  const folders = [...byCwd].map(([cwd, f]) => ({ cwd, parts: segments(cwd), ...f }));
  const label = (f: (typeof folders)[number]): string => {
    const clash = folders.filter((o) => o !== f && o.parts.at(-1) === f.parts.at(-1));
    if (clash.length === 0) return f.parts.at(-1) ?? f.cwd;
    // Add parent folders until no other folder with the same name ends the same way.
    for (let n = 2; n <= f.parts.length; n++) {
      const tail = f.parts.slice(-n).join('/');
      if (clash.every((o) => o.parts.slice(-n).join('/') !== tail)) return tail;
    }
    return f.cwd;
  };
  return folders
    .sort((a, b) => b.latest - a.latest)
    .map((f) => ({ cwd: f.cwd, label: label(f), count: f.count, latest: f.latest }));
}
