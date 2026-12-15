import { describe, expect, test } from 'bun:test';
import { folderOptions } from '../src/renderer/folders';

const item = (cwd: string, updatedAt: number) => ({ cwd, updatedAt });

describe('folderOptions', () => {
  test('gives each folder once, with its count and its latest time, the most recent first', () => {
    const o = folderOptions([item('/p/a', 10), item('/p/b', 30), item('/p/a', 20), item('/p/a', 5)]);
    expect(o).toEqual([
      { cwd: '/p/b', label: 'b', count: 1, latest: 30 },
      { cwd: '/p/a', label: 'a', count: 3, latest: 20 },
    ]);
  });

  test('two folders with the same name show enough of the path to tell them apart', () => {
    const o = folderOptions([item('/work/x/app', 2), item('/perso/y/app', 1), item('/p/other', 3)]);
    expect(o.map((f) => f.label)).toEqual(['other', 'x/app', 'y/app']);
  });

  test('a folder with a unique name keeps its short name even when others clash', () => {
    const o = folderOptions([item('/a/app', 1), item('/b/app', 2), item('/a/lib', 3)]);
    expect(o.find((f) => f.cwd === '/a/lib')!.label).toBe('lib');
  });

  test('a conversation with no folder is not listed', () => {
    expect(folderOptions([item('', 1)])).toEqual([]);
  });

  test('a Windows path works too', () => {
    expect(folderOptions([item('C:\\Users\\me\\proj', 1)])[0].label).toBe('proj');
  });

  test('no conversation gives no folder', () => {
    expect(folderOptions([])).toEqual([]);
  });
});
