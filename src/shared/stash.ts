// The composer's stash: text set aside from any conversation's field, at most twenty across all,
// newest first; one is restored into the field and leaves the list, or is dropped. Stored in Mozel's
// profile (main/stashes.ts). T3 Code keeps its own stash in its client's browser storage, so none of
// this is shared with T3.

export const STASH_MAX = 20;
export const STASH_TEXT_MAX = 400_000;

export interface StashEntry {
  id: string;
  text: string;
  /** When it was set aside (epoch ms). */
  at: number;
  /** The conversation it was written in, and its title then (for the list). */
  threadId: string;
  title: string;
}

/** One entry read back from the profile's file, or null when invalid. */
export function stashFromRecord(raw: unknown): StashEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r['id'] !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(r['id']) || typeof r['text'] !== 'string' || r['text'].trim() === '') return null;
  return {
    id: r['id'],
    text: r['text'].slice(0, STASH_TEXT_MAX),
    at: typeof r['at'] === 'number' && Number.isFinite(r['at']) && r['at'] > 0 ? r['at'] : 0,
    threadId: typeof r['threadId'] === 'string' ? r['threadId'].slice(0, 64) : '',
    title: typeof r['title'] === 'string' ? r['title'].slice(0, 200) : '',
  };
}

/** An entry's first line, as the list shows it. */
export function stashSnippet(text: string, max = 60): string {
  const line = text.trim().split('\n')[0]?.trim() ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line || '(empty)';
}
