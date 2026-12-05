// HistoryStore: visited pages (default profile only), kept as JSON in userData and capped.
// Used by the command palette and the History panel.

import type { HistoryEntry } from '../shared/ipc.ts';
import { readJsonFile, writeJsonFileAtomic, DebouncedSaver } from './store.ts';

const MAX_ENTRIES = 5000;
/** A page chooses its title and, in part, its address: neither may grow the file without end. */
const MAX_URL = 8192;
const MAX_TITLE = 300;

interface Persisted {
  version: 1;
  entries: HistoryEntry[];
}

export class HistoryStore {
  private entries = new Map<string, HistoryEntry>();
  private readonly file: string;
  private readonly saver = new DebouncedSaver(2000);
  private readonly listeners: Array<() => void> = [];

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
      // Re-insert so Map order approximates recency.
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

  /** Merges visits from another browser: newer last-visit and the larger visit count win; nothing is lost. */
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

  /** The entry of exactly this address, if it was visited. */
  get(url: string): HistoryEntry | undefined {
    const entry = this.entries.get(url);
    return entry ? { ...entry } : undefined;
  }

  /** Substring match on URL and title; most recent and most visited first. */
  search(query: string, limit: number): HistoryEntry[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const scored: Array<{ entry: HistoryEntry; score: number }> = [];
    for (const entry of this.entries.values()) {
      const haystack = `${entry.title} ${entry.url}`.toLowerCase();
      if (!terms.every((t) => haystack.includes(t))) continue;
      const ageHours = (Date.now() - entry.lastVisit) / 3_600_000;
      const score = Math.log2(entry.visits + 1) * 10 - Math.log2(ageHours + 1);
      scored.push({ entry, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((x) => ({ ...x.entry }));
  }

  /** Hosts (without "www.") that start with the prefix, most visited first — for inline completion. */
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
    if (this.entries.delete(url)) this.scheduleSave();
  }

  clear(): void {
    this.entries.clear();
    this.scheduleSave();
  }

  /** Removes entries last visited at or after `since` (ms since epoch). */
  clearSince(since: number): void {
    for (const [url, entry] of this.entries) if (entry.lastVisit >= since) this.entries.delete(url);
    this.scheduleSave();
  }

  /** The pages visited last, newest first (the History menu's Recently Visited). */
  recent(limit: number): HistoryEntry[] {
    const out: HistoryEntry[] = [];
    const all = [...this.entries.values()];
    for (let index = all.length - 1; index >= 0 && out.length < limit; index -= 1) out.push({ ...all[index]! });
    return out;
  }

  /** Heard after every change of the entries (a visit, a title, a removal, an import). */
  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }

  size(): number {
    return this.entries.size;
  }

  flush(): Promise<void> {
    return this.saver.flush();
  }

  private scheduleSave(): void {
    for (const listener of this.listeners) listener();
    this.saver.schedule(() => writeJsonFileAtomic(this.file, { version: 1, entries: [...this.entries.values()] } satisfies Persisted));
  }
}
