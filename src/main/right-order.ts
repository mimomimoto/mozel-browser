// The right sidebar's order by hand (shared/right-order.ts), kept in the profile as `right-order.json`: one list of ids
// per place (a host's projects, a project's conversations under a host, Orca's bots and bot teams). Read once at the
// start; each change is written at once (atomically) and told to every window.
//
// Nothing of Electron, so that the tests run it with a folder of their own.

import path from 'node:path';
import { cleanIds, isOrderKey, ORDER_PLACES_MAX, type RightOrder } from '../shared/right-order.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

const VERSION = 1;
const FILE = 'right-order.json';

export class RightOrderStore {
  private readonly file: string;
  private readonly changed: () => void;
  private places = new Map<string, string[]>();

  constructor(dir: string, changed: () => void) {
    this.file = path.join(dir, FILE);
    this.changed = changed;
  }

  async load(): Promise<void> {
    const raw = await readJsonFile(this.file);
    const places = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)['places'] : null;
    if (!places || typeof places !== 'object' || Array.isArray(places)) return;
    for (const [key, ids] of Object.entries(places as Record<string, unknown>).slice(0, ORDER_PLACES_MAX)) {
      const clean = cleanIds(ids);
      if (isOrderKey(key) && clean.length > 0) this.places.set(key, clean);
    }
  }

  view(): RightOrder {
    return Object.fromEntries(this.places);
  }

  /** A place's whole list (an empty one forgets the place). Refused: a key that names no place of the right sidebar. */
  async set(key: string, ids: readonly string[]): Promise<void> {
    if (!isOrderKey(key)) throw new Error('That is no place of the right sidebar');
    const clean = cleanIds(ids);
    const before = this.places.get(key);
    if (before && before.length === clean.length && before.every((one, index) => one === clean[index])) return;
    if (clean.length === 0) this.places.delete(key);
    else {
      if (!this.places.has(key) && this.places.size >= ORDER_PLACES_MAX) throw new Error('Too many lists are kept');
      this.places.set(key, clean);
    }
    this.changed();
    await writeJsonFileAtomic(this.file, { version: VERSION, places: Object.fromEntries(this.places) });
  }
}
