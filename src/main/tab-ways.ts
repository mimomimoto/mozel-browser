// What Back and Forward lead to in each tab, and how far its page is scrolled: a sleeping tab is woken with them
// (main/tabs.ts), and a quit leaves them in the profile (`tab-ways.json`) for the next start. Addresses and titles only:
// no form and nothing a page held. Never of a private space's tab, nor of one lent to an agent. Pure.

import type { PagePlace } from '../shared/page-rest.ts';
import { decideNavigation } from './policy.ts';
import { objOrNull } from '../shared/json.ts';

export interface TabWay {
  entries: Array<{ url: string; title: string }>;
  index: number;
  place: PagePlace | null;
}

/** Kept of one tab: this many pages, around the one it shows. */
export const WAY_ENTRIES_MAX = 30;
const WAYS_MAX = 1000;
const URL_MAX = 4096;
const TITLE_MAX = 300;
const PLACE_MAX = 10_000_000;

/** What is worth keeping of a tab's list; null where the page alone says it all (its address is in the state). */
export function wayOf(entries: ReadonlyArray<{ url: string; title?: string | undefined }>, index: number, place: PagePlace | null): TabWay | null {
  const kept: TabWay['entries'] = [];
  let at = -1;
  for (const [i, { url, title }] of entries.entries()) {
    const opens = url.length <= URL_MAX && /^https?:/i.test(url) && decideNavigation(url).action === 'allow';
    if (i === index) {
      if (!opens) return null;
      at = kept.length;
    }
    if (opens) kept.push({ url, title: (title ?? '').slice(0, TITLE_MAX) });
  }
  if (at === -1) return null;
  const from = Math.max(0, Math.min(at - Math.floor(WAY_ENTRIES_MAX * 0.75), kept.length - WAY_ENTRIES_MAX));
  const part = kept.slice(from, from + WAY_ENTRIES_MAX);
  const stands = place !== null && (place.x !== 0 || place.y !== 0) ? { x: place.x, y: place.y } : null;
  return part.length > 1 || stands ? { entries: part, index: at - from, place: stands } : null;
}

const coordinate = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= PLACE_MAX;

/** The file's tabs, by id: what cannot be read is left out, and every address is held to what a tab may open. */
export function readWays(raw: unknown): Map<string, TabWay> {
  const out = new Map<string, TabWay>();
  for (const [id, value] of Object.entries(objOrNull(objOrNull(raw)?.['tabs']) ?? {}).slice(0, WAYS_MAX)) {
    const way = objOrNull(value);
    const list = way?.['entries'];
    const index = way?.['index'];
    if (!Array.isArray(list) || typeof index !== 'number') continue;
    const entries = list.slice(0, WAY_ENTRIES_MAX).map((one) => objOrNull(one)).map((one) => ({ url: typeof one?.['url'] === 'string' ? one['url'] : '', title: typeof one?.['title'] === 'string' ? one['title'] : '' }));
    const place = objOrNull(way?.['place']);
    const [x, y] = [place?.['x'], place?.['y']];
    const read = wayOf(entries, index, coordinate(x) && coordinate(y) ? { x, y } : null);
    if (read) out.set(id, read);
  }
  return out;
}
