import fs from 'node:fs';
import path from 'node:path';
import type { Conversation, ConversationMeta } from '../shared/types';

const ID_RE = /^[A-Za-z0-9_-]+$/;

function writeAtomic(file: string, data: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

/** Saves each conversation in its own JSON file, plus an index of the metadata. */
export class Store {
  private dir: string;
  private indexPath: string;
  private index: ConversationMeta[] = [];

  constructor(baseDir: string) {
    this.dir = path.join(baseDir, 'conversations');
    this.indexPath = path.join(this.dir, 'index.json');
    fs.mkdirSync(this.dir, { recursive: true });
    try {
      this.index = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
    } catch {
      this.index = [];
    }
  }

  list(): ConversationMeta[] {
    return [...this.index].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  load(id: string): Conversation | null {
    if (!ID_RE.test(id)) return null;
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, `${id}.json`), 'utf8'));
    } catch {
      return null;
    }
  }

  save(conv: Conversation): void {
    if (!ID_RE.test(conv.id)) throw new Error('invalid conversation id');
    writeAtomic(path.join(this.dir, `${conv.id}.json`), JSON.stringify(conv));
    const { messages: _messages, ...meta } = conv;
    const i = this.index.findIndex((m) => m.id === conv.id);
    if (i >= 0) this.index[i] = meta;
    else this.index.push(meta);
    writeAtomic(this.indexPath, JSON.stringify(this.index));
  }

  delete(id: string): void {
    if (!ID_RE.test(id)) return;
    fs.rmSync(path.join(this.dir, `${id}.json`), { force: true });
    this.index = this.index.filter((m) => m.id !== id);
    writeAtomic(this.indexPath, JSON.stringify(this.index));
  }
}
