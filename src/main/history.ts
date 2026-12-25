// Visited pages (default profile only), kept as JSON in userData and capped. Used by the command palette and the
// History panel.

import type { HistoryEntry } from '../shared/ipc.ts';
import { readJsonFile, writeJsonFileAtomic, DebouncedSaver } from './store.ts';

const MAX_ENTRIES = 5000;
/** A page chooses its title and, in part, its address: neither may grow the file without limit. */
const MAX_URL = 8192;
const MAX_TITLE = 300;

interface Persisted {
  version: 1;
  entries: HistoryEntry[];
}

const termsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);
/** Whether a page's title and address hold every word asked for. */
const holds = (entry: HistoryEntry, terms: readonly string[]): boolean => {
  const words = `${entry.title} ${entry.url}`.toLowerCase();
  return terms.every((term) => words.includes(term));
};

/** Where a tab stands in its own back and forward: an address and the number of its entry. */
interface TabPlace {
  url: string;
  index: number;
}

/**
 * Whether an address a page changed without loading (a video site, a code host) is a page visited: one put on top of the
 * page before, or gone back or forward to. Not an address rewritten in place (a map being moved), nor a place within the
 * same page (a fragment, unless it is the page's route: `#/…`, `#!…`). `under`: the address of the entry below it now,
 * which tells a new entry from a rewritten one where the number stays: Chromium keeps fifty, and drops the oldest.
 */
export function visitedInPage(from: TabPlace, to: TabPlace & { under: string | null }): boolean {
  if (to.url === from.url) return false;
  const [page, place = ''] = to.url.split(/#(.*)/s);
  if (page === from.url.split('#')[0] && !/^[/!]/.test(place)) return false;
  return to.index !== from.index || to.under === from.url;
}

export class HistoryStore {
  private entries = new Map<string, HistoryEntry>();
  private readonly file: string;
  private readonly saver = new DebouncedSaver(2000);
  private readonly listeners: Array<() => void> = [];
  private readonly forgetters: Array<(url?: string) => void> = [];

  constructor(file: string) {
    this.file = file;
  }

  async load(): Promise<void> {
    const raw = (await readJsonFile(this.file)) as Partial<Persisted> | null;
    if (!raw || raw.version !== 1 || !Array.isArray(raw.entries)) return;
    for (const entry of raw.entries) {
      if (
        typeof entry === 'object' &&
        entry !== null &&
        typeof entry.url === 'string' &&
        typeof entry.title === 'string' &&
        typeof entry.lastVisit === 'number' &&
        typeof entry.visits === 'number' &&
        /^https?:\/\//i.test(entry.url) &&
        entry.url.length <= MAX_URL
      ) {
        this.entries.set(entry.url, { url: entry.url, title: entry.title.slice(0, MAX_TITLE), lastVisit: entry.lastVisit, visits: entry.visits });
      }
    }
  }

  /** Records a committed main-frame navigation. Only http(s) URLs are kept. */
  visit(url: string, title = ''): void {
    if (!/^https?:\/\//i.test(url) || url.length > MAX_URL) return;
    title = title.slice(0, MAX_TITLE);
    const existing = this.entries.get(url);
    if (existing) {
      existing.visits += 1;
      existing.lastVisit = Date.now();
      if (title) existing.title = title;
      // Re-insert so Map order follows recency.
      this.entries.delete(url);
      this.entries.set(url, existing);
    } else {
      this.entries.set(url, { url, title, lastVisit: Date.now(), visits: 1 });
      if (this.entries.size > MAX_ENTRIES) {
        const oldest = this.entries.keys().next().value;
        if (oldest !== undefined) this.entries.delete(oldest);
      }
    }
    this.scheduleSave();
  }

  /** Merges visits from another browser: the newer last visit and the larger visit count win. */
  importEntries(entries: HistoryEntry[]): number {
    let added = 0;
    for (const entry of entries) {
      if (!/^https?:\/\//i.test(entry.url) || entry.url.length > MAX_URL) continue;
      const title = entry.title.slice(0, MAX_TITLE);
      const existing = this.entries.get(entry.url);
      if (existing) {
        existing.visits = Math.max(existing.visits, entry.visits);
        if (entry.lastVisit > existing.lastVisit) existing.lastVisit = entry.lastVisit;
        if (!existing.title && title) existing.title = title;
      } else {
        this.entries.set(entry.url, { url: entry.url, title, lastVisit: entry.lastVisit, visits: entry.visits });
        added += 1;
      }
    }
    // Keep recency order and the size limit after a bulk insert.
    const sorted = [...this.entries.values()].sort((a, b) => a.lastVisit - b.lastVisit).slice(-MAX_ENTRIES);
    this.entries = new Map(sorted.map((e) => [e.url, e]));
    this.scheduleSave();
    return added;
  }

  /** Titles arrive after the navigation; attach them to the entry. */
  setTitle(url: string, title: string): void {
    const entry = this.entries.get(url);
    title = title.slice(0, MAX_TITLE);
    if (!entry || !title || entry.title === title) return;
    entry.title = title;
    this.scheduleSave();
  }

  /** The entry of exactly this address, if visited. */
  get(url: string): HistoryEntry | undefined {
    const entry = this.entries.get(url);
    return entry ? { ...entry } : undefined;
  }

  /** Substring match on URL and title; most recent and most visited first (the palette's few rows). */
  search(query: string, limit: number): HistoryEntry[] {
    const terms = termsOf(query);
    const scored: Array<{ entry: HistoryEntry; score: number }> = [];
    for (const entry of this.entries.values()) {
      if (!holds(entry, terms)) continue;
      const ageHours = (Date.now() - entry.lastVisit) / 3_600_000;
      const score = Math.log2(entry.visits + 1) * 10 - Math.log2(ageHours + 1);
      scored.push({ entry, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((x) => ({ ...x.entry }));
  }

  /** Hosts (without "www.") that start with the prefix, most visited first, for inline completion. */
  hostsStartingWith(prefix: string, limit = 3): string[] {
    const p = prefix.toLowerCase();
    if (p.length < 2) return [];
    const scores = new Map<string, number>();
    for (const entry of this.entries.values()) {
      let host: string;
      try {
        host = new URL(entry.url).host.replace(/^www\./, '');
      } catch {
        continue;
      }
      if (!host.startsWith(p) || host === p) continue;
      const ageHours = (Date.now() - entry.lastVisit) / 3_600_000;
      scores.set(host, (scores.get(host) ?? 0) + Math.log2(entry.visits + 1) * 10 - Math.log2(ageHours + 1));
    }
    return [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([host]) => host);
  }

  remove(url: string): void {
    if (this.entries.delete(url)) this.forgotten(url);
  }

  clear(): void {
    this.entries.clear();
    this.forgotten();
  }

  /** Removes entries last visited at or after `since` (ms since epoch). */
  clearSince(since: number): void {
    for (const [url, entry] of this.entries) if (entry.lastVisit >= since) this.entries.delete(url);
    this.forgotten();
  }

  /** The most recently visited pages, newest first, of those the query finds (History's list; the History menu, all of them). */
  recent(limit: number, query = ''): HistoryEntry[] {
    const terms = termsOf(query);
    const out: HistoryEntry[] = [];
    const all = [...this.entries.values()];
    for (let index = all.length - 1; index >= 0 && out.length < limit; index -= 1) if (holds(all[index]!, terms)) out.push({ ...all[index]! });
    return out;
  }

  /** Called after every change of the entries (a visit, a title, a removal, an import). */
  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }

  /** Called when the user took pages out of the history: what else was noted of them goes too. */
  onForget(listener: (url?: string) => void): void {
    this.forgetters.push(listener);
  }

  addresses(): Iterable<string> {
    return this.entries.keys();
  }

  flush(): Promise<void> {
    return this.saver.flush();
  }

  private forgotten(url?: string): void {
    this.scheduleSave();
    for (const listener of this.forgetters) listener(url);
  }

  private scheduleSave(): void {
    for (const listener of this.listeners) listener();
    this.saver.schedule(() => writeJsonFileAtomic(this.file, { version: 1, entries: [...this.entries.values()] } satisfies Persisted));
  }
}
