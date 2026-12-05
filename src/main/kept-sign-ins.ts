// Which conversations keep their lent tabs' sign-ins on this Mac, chosen per conversation. By default a lend's profile
// lives in memory (`agent-<conversation>`) and nothing of it outlasts Mozel. A conversation the user marks Keep
// Sign-ins gets a profile on disk of its own instead,
// `persist:agent-<conversation>-<8 hex>`: a new name each time it is turned on, so that a profile wiped once is never
// used again. Turned off, or its conversation deleted, the profile is wiped (cookies, storage, cache) and its folder
// removed: at once, and again at the next start (Chromium may still write to a profile it holds).
//
// With Electron 45, a `persist:` profile keeps a cookie with an expiry and a site's localStorage over a restart, not a
// session cookie; its folder is `Partitions/<name without "persist:">`, in lower case.

import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

/** The name of a kept lend's profile: only ever this shape (never the user's own `persist:web`, never another's). */
const KEPT = /^persist:agent-[a-z0-9-]{1,120}-[0-9a-f]{8}$/;

/** A new name for a conversation's kept profile. */
export function keptPartitionName(threadId: string): string {
  const base = threadId.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 120);
  return `persist:agent-${base}-${randomBytes(4).toString('hex')}`;
}

/** Whether a name is one of the kept lends' profiles (and nothing else). */
export function isKeptPartition(name: string): boolean {
  return KEPT.test(name);
}

/** The folder Chromium keeps a kept lend's profile in; throws for any other name. */
export function keptPartitionFolder(userData: string, name: string): string {
  if (!isKeptPartition(name)) throw new Error(`not a kept lend's profile: ${name}`);
  return path.join(userData, 'Partitions', name.slice('persist:'.length));
}

interface Kept {
  /** The conversation's id → its profile's name. */
  kept: { [threadId: string]: string };
  /** Profiles wiped in a run before: their folders are removed at the next start. */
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

  /** Reads the record and removes the folders of profiles wiped before (no profile of those names is open yet). */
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

  /** The conversation's kept profile, or null where its lend lives in memory. */
  partitionOf(threadId: string): string | null {
    return this.record.kept[threadId] ?? null;
  }

  /** The conversations that keep their sign-ins. */
  list(): string[] {
    return Object.keys(this.record.kept);
  }

  /** Turns it on: the conversation's new kept profile. */
  async keep(threadId: string): Promise<string> {
    const had = this.record.kept[threadId];
    if (had) return had;
    const name = keptPartitionName(threadId);
    this.record.kept[threadId] = name;
    await this.save();
    return name;
  }

  /**
   * Turns it off: the conversation's lend lives in memory from now on. Returns the profile to wipe (the caller clears it
   * once no page uses it, then `removeFolder`), or null where there was none. The folder is named for the next start too.
   */
  async forget(threadId: string): Promise<string | null> {
    const name = this.record.kept[threadId];
    if (!name) return null;
    delete this.record.kept[threadId];
    if (!this.record.wipe.includes(name)) this.record.wipe.push(name);
    await this.save();
    return name;
  }

  /** Removes a wiped profile's folder now (best effort: the next start removes it again). */
  async removeFolder(name: string): Promise<void> {
    await rm(keptPartitionFolder(this.userData, name), { recursive: true, force: true }).catch(() => undefined);
  }

  private async save(): Promise<void> {
    await writeJsonFileAtomic(this.file, this.record);
  }
}
