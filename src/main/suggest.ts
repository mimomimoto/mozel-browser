// Search suggestions for the palette, from Google (the one search engine, shared/url.ts). Off with one
// switch (Settings › Privacy › Search suggestions) because every keystroke is sent to the
// engine. Requests carry no cookies, time out fast, and the last fifty answers are cached so
// arrow-key browsing does not refetch. They go out the way pages do (the caller hands in a
// session's fetch): Node's own fetch knows nothing of the system's proxy, so behind one it
// would have reached the engine directly, from the user's own address.

import { resolveAddressInput, searchUrl, type SearchEngine } from '../shared/url.ts';

const TIMEOUT_MS = 1500;
const CACHE_LIMIT = 50;
const MAX_SUGGESTIONS = 6;

/** Suggest endpoints that answer in the OpenSearch list format: ["query", ["a", "b", …]]. */
const ENDPOINTS: Record<string, (q: string) => string> = {
  google: (q) => `https://suggestqueries.google.com/complete/search?client=firefox&q=${q}`,
};

/** The little of `fetch` that is used here: a session's fetch and Node's both fit. */
export type SuggestFetch = (
  url: string,
  init: { signal: AbortSignal; headers: Record<string, string>; credentials: 'omit'; redirect: 'follow' },
) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

export class Suggester {
  private cache = new Map<string, string[]>();
  private inflight: AbortController | null = null;
  private readonly fetcher: SuggestFetch;

  constructor(fetcher: SuggestFetch) {
    this.fetcher = fetcher;
  }

  supports(engine: SearchEngine | undefined): boolean {
    return Boolean(engine && ENDPOINTS[engine.id]);
  }

  async suggest(engine: SearchEngine | undefined, query: string): Promise<string[]> {
    const q = query.trim();
    if (!engine || q.length < 2 || !ENDPOINTS[engine.id]) return [];
    // Words only: what would open as an address (a host, a URL, a file) is never sent, whatever the page asked.
    if (resolveAddressInput(q, engine.template) !== searchUrl(q, engine.template)) return [];
    const key = `${engine.id}\u0000${q.toLowerCase()}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    this.inflight?.abort();
    const controller = new AbortController();
    this.inflight = controller;
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await this.fetcher(ENDPOINTS[engine.id]!(encodeURIComponent(q)), {
        signal: controller.signal,
        headers: { accept: 'application/json' },
        credentials: 'omit',
        redirect: 'follow',
      });
      if (!response.ok) return [];
      const list = parseSuggestions(await response.json(), q);
      this.remember(key, list);
      return list;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
      if (this.inflight === controller) this.inflight = null;
    }
  }

  private remember(key: string, list: string[]): void {
    this.cache.set(key, list);
    if (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value as string);
  }
}

/** Accepts the OpenSearch shape and a few variants; drops the query itself and duplicates. */
export function parseSuggestions(raw: unknown, query: string): string[] {
  let candidates: unknown[] = [];
  if (Array.isArray(raw) && Array.isArray(raw[1])) candidates = raw[1] as unknown[];
  else if (Array.isArray(raw)) candidates = raw;
  else if (typeof raw === 'object' && raw !== null && Array.isArray((raw as { suggestions?: unknown }).suggestions)) {
    candidates = (raw as { suggestions: unknown[] }).suggestions;
  }
  const seen = new Set<string>([query.toLowerCase()]);
  const out: string[] = [];
  for (const c of candidates) {
    const text = typeof c === 'string' ? c : typeof c === 'object' && c !== null && typeof (c as { phrase?: unknown }).phrase === 'string' ? (c as { phrase: string }).phrase : '';
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean || clean.length > 120 || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    out.push(clean);
    if (out.length >= MAX_SUGGESTIONS) break;
  }
  return out;
}
