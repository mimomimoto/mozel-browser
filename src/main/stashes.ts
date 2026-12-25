// The composer's stash (shared/stash.ts): text set aside from any conversation's field, twenty entries at most, in the
// profile's `stashes.json`. Read once on first use; written shortly after each change.

import { randomUUID } from 'node:crypto';
import { STASH_MAX, STASH_TEXT_MAX, stashFromRecord, type StashEntry } from '../shared/stash.ts';
import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from './store.ts';

const VERSION = 1;

export class Stashes {
  private list: StashEntry[] = [];
  private loading: Promise<void> | null = null;
  private readonly saver = new DebouncedSaver(200);
  private readonly file: string;
  private readonly now: () => number;

  constructor(file: string, now: () => number = Date.now) {
    this.file = file;
    this.now = now;
  }

  private load(): Promise<void> {
    this.loading ??= readJsonFile(this.file).then((raw) => {
      const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
      const kept = Array.isArray(record['stashes']) ? record['stashes'] : [];
      this.list = kept.map(stashFromRecord).filter((entry): entry is StashEntry => entry !== null).slice(0, STASH_MAX);
    });
    return this.loading;
  }

  /** Newest first. */
  async all(): Promise<StashEntry[]> {
    await this.load();
    return [...this.list];
  }

  /** Sets text aside at the head of the list; the oldest entry drops off when the list is full. */
  async add(input: { threadId: string; title: string; text: string }): Promise<StashEntry[]> {
    await this.load();
    const text = input.text.replace(/\r\n?/g, '\n');
    if (text.trim() === '') return [...this.list];
    this.list = [{ id: randomUUID(), text: text.slice(0, STASH_TEXT_MAX), at: this.now(), threadId: input.threadId.slice(0, 64), title: input.title.slice(0, 200) }, ...this.list].slice(0, STASH_MAX);
    this.save();
    return [...this.list];
  }

  /** Restores one entry into a field and removes it from the list. Null if it is gone (restored elsewhere meanwhile). */
  async take(id: string): Promise<StashEntry | null> {
    await this.load();
    const found = this.list.find((entry) => entry.id === id) ?? null;
    if (found) {
      this.list = this.list.filter((entry) => entry.id !== id);
      this.save();
    }
    return found;
  }

  async drop(id: string): Promise<StashEntry[]> {
    await this.load();
    if (this.list.some((entry) => entry.id === id)) {
      this.list = this.list.filter((entry) => entry.id !== id);
      this.save();
    }
    return [...this.list];
  }

  async shutdown(): Promise<void> {
    await this.saver.flush();
  }

  private save(): void {
    this.saver.schedule(() => writeJsonFileAtomic(this.file, { version: VERSION, stashes: this.list }));
  }
}
