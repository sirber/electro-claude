import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/main/store';
import { cleanupTmp, emptyConversation, tmpDir } from './helpers';

afterEach(cleanupTmp);

const conv = (id: string, updatedAt: number, title = id) =>
  emptyConversation({ id, title, updatedAt, messages: [{ id: `m-${id}`, role: 'user', blocks: [{ type: 'text', text: 'hello' }], ts: 1 }] });

describe('Store', () => {
  test('starts empty and creates its folder', () => {
    const base = tmpDir();
    const store = new Store(base);
    expect(store.list()).toEqual([]);
    expect(fs.existsSync(path.join(base, 'conversations'))).toBe(true);
  });

  test('saves a conversation, lists its metadata without the messages, and loads it back', () => {
    const store = new Store(tmpDir());
    const c = conv('a', 10);
    store.save(c);
    const { messages: _messages, ...meta } = c;
    expect(store.list()).toEqual([meta]);
    expect(store.list()[0]).not.toHaveProperty('messages');
    expect(store.load('a')).toEqual(c);
  });

  test('lists the most recently updated conversation first', () => {
    const store = new Store(tmpDir());
    store.save(conv('old', 1));
    store.save(conv('new', 3));
    store.save(conv('mid', 2));
    expect(store.list().map((m) => m.id)).toEqual(['new', 'mid', 'old']);
  });

  test('saving again replaces the entry and does not add a second one', () => {
    const store = new Store(tmpDir());
    store.save(conv('a', 1, 'First title'));
    store.save(conv('a', 2, 'Second title'));
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0]).toMatchObject({ title: 'Second title', updatedAt: 2 });
    expect(store.load('a')?.title).toBe('Second title');
  });

  test('the index and the conversations stay after a restart', () => {
    const base = tmpDir();
    new Store(base).save(conv('a', 5));
    const again = new Store(base);
    expect(again.list().map((m) => m.id)).toEqual(['a']);
    expect(again.load('a')?.messages).toHaveLength(1);
  });

  test('deletes a conversation and its file', () => {
    const base = tmpDir();
    const store = new Store(base);
    store.save(conv('a', 1));
    store.save(conv('b', 2));
    store.delete('a');
    expect(store.list().map((m) => m.id)).toEqual(['b']);
    expect(store.load('a')).toBeNull();
    expect(fs.existsSync(path.join(base, 'conversations', 'a.json'))).toBe(false);
    expect(new Store(base).list().map((m) => m.id)).toEqual(['b']);
  });

  test('deleting an unknown conversation changes nothing', () => {
    const store = new Store(tmpDir());
    store.save(conv('a', 1));
    store.delete('nope');
    expect(store.list()).toHaveLength(1);
  });

  test('loads null for a conversation that does not exist', () => {
    expect(new Store(tmpDir()).load('missing')).toBeNull();
  });

  test('refuses an invalid id', () => {
    const base = tmpDir();
    const store = new Store(base);
    expect(() => store.save(conv('../escape', 1))).toThrow('invalid conversation id');
    expect(() => store.save(conv('a/b', 1))).toThrow('invalid conversation id');
    expect(() => store.save(conv('', 1))).toThrow('invalid conversation id');
    expect(store.load('../index')).toBeNull();
    expect(store.list()).toEqual([]);
    expect(fs.existsSync(path.join(base, 'escape.json'))).toBe(false);
  });

  test('an invalid id cannot delete a file outside the folder', () => {
    const base = tmpDir();
    const store = new Store(base);
    const victim = path.join(base, 'victim.json');
    fs.writeFileSync(victim, '{}');
    store.delete('../victim');
    expect(fs.existsSync(victim)).toBe(true);
  });

  test('starts with an empty list when the index is damaged', () => {
    const base = tmpDir();
    fs.mkdirSync(path.join(base, 'conversations'), { recursive: true });
    fs.writeFileSync(path.join(base, 'conversations', 'index.json'), '{ not json');
    const store = new Store(base);
    expect(store.list()).toEqual([]);
    store.save(conv('a', 1));
    expect(store.list()).toHaveLength(1);
  });

  test('loads null when a conversation file is damaged', () => {
    const base = tmpDir();
    const store = new Store(base);
    store.save(conv('a', 1));
    fs.writeFileSync(path.join(base, 'conversations', 'a.json'), 'garbage');
    expect(store.load('a')).toBeNull();
  });
});
