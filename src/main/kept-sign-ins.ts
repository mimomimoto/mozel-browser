// Which conversations keep their lent tabs' sign-ins on this Mac, chosen per conversation. By default a lend's profile
// is in memory (`agent-<conversation>`) and nothing outlasts Mozel. A conversation marked Keep Sign-ins gets its own
// profile on disk, `persist:agent-<conversation>-<8 hex>`: a new name each time it is turned on, so a wiped profile is
// never reused. When turned off or when its conversation is deleted, the profile is wiped (cookies, storage, cache) and
// its folder removed: at once, and again at the next start (Chromium may still write to a profile it holds).
//
// In Electron 45 a `persist:` profile keeps cookies with an expiry and localStorage across a restart, but not session
// cookies; its folder is `Partitions/<name without "persist:">`, lower case.

import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

/** A kept lend's profile name: only this shape (never the user's own `persist:web`, never another profile). */
const KEPT = /^persist:agent-[a-z0-9-]{1,120}-[0-9a-f]{8}$/;

/** A new name for a conversation's kept profile. */
export function keptPartitionName(threadId: string): string {
  const base = threadId.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 120);
  return `persist:agent-${base}-${randomBytes(4).toString('hex')}`;
}

export function isKeptPartition(name: string): boolean {
  return KEPT.test(name);
}

/** The folder Chromium keeps a kept lend's profile in; throws for any other name. */
export function keptPartitionFolder(userData: string, name: string): string {
  if (!isKeptPartition(name)) throw new Error(`not a kept lend's profile: ${name}`);
  return path.join(userData, 'Partitions', name.slice('persist:'.length));
}

interface Kept {
  /** Conversation id → its profile's name. */
  kept: { [threadId: string]: string };
  /** Profiles wiped in an earlier run: their folders are removed at the next start. */
  wipe: string[];
}

export class KeptSignIns {
  private record: Kept = { kept: {}, wipe: [] };
  private readonly file: string;
  private readonly userData: string;

  constructor(userData: string, file = path.join(userData, 'kept-sign-ins.json')) {
    this.userData = userData;
    this.file = file;
  }

  /** Reads the record and removes the folders of previously wiped profiles (none of them is open yet). */
  async load(): Promise<void> {
    const raw = await readJsonFile(this.file);
    const value = typeof raw === 'object' && raw !== null ? (raw as { [key: string]: unknown }) : {};
    const kept: Kept['kept'] = {};
    const given = value['kept'];
    if (typeof given === 'object' && given !== null) {
      for (const [threadId, name] of Object.entries(given as { [key: string]: unknown })) {
        if (threadId.length > 0 && threadId.length <= 200 && typeof name === 'string' && isKeptPartition(name)) kept[threadId] = name;
      }
    }
    const wipe = Array.isArray(value['wipe']) ? (value['wipe'] as unknown[]).filter((name): name is string => typeof name === 'string' && isKeptPartition(name)) : [];
    this.record = { kept, wipe: [] };
    for (const name of wipe) await rm(keptPartitionFolder(this.userData, name), { recursive: true, force: true }).catch(() => undefined);
    if (wipe.length > 0) await this.save();
  }

  /** The conversation's kept profile, or null when its lend is in memory. */
  partitionOf(threadId: string): string | null {
    return this.record.kept[threadId] ?? null;
  }

  list(): string[] {
    return Object.keys(this.record.kept);
  }

  /** Turns it on: returns the conversation's new kept profile. */
  async keep(threadId: string): Promise<string> {
    const had = this.record.kept[threadId];
    if (had) return had;
    const name = keptPartitionName(threadId);
    this.record.kept[threadId] = name;
    await this.save();
    return name;
  }

  /**
   * Turns it off: the conversation's lend is in memory from now on. Returns the profile to wipe (the caller clears it once
   * no page uses it, then calls `removeFolder`), or null when there was none. The folder is also recorded for the next start.
   */
  async forget(threadId: string): Promise<string | null> {
    const name = this.record.kept[threadId];
    if (!name) return null;
    delete this.record.kept[threadId];
    if (!this.record.wipe.includes(name)) this.record.wipe.push(name);
    await this.save();
    return name;
  }

  /** Removes a wiped profile's folder now (best effort: the next start tries again). */
  async removeFolder(name: string): Promise<void> {
    await rm(keptPartitionFolder(this.userData, name), { recursive: true, force: true }).catch(() => undefined);
  }

  private async save(): Promise<void> {
    await writeJsonFileAtomic(this.file, this.record);
  }
}
