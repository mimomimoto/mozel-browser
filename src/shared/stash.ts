// The composer's stash, as T3 Code keeps one (its `promptStashStore`): words put aside from the field of any
// conversation, twenty at most across them all, newest first; one is restored into the field and leaves the list, or is
// dropped. Kept in Mozel's profile (main/stashes.ts): T3 keeps its own in its client's browser storage, so nothing of it
// is shared with T3.

export const STASH_MAX = 20;
export const STASH_TEXT_MAX = 400_000;

export interface StashEntry {
  id: string;
  text: string;
  /** When it was put aside (epoch ms). */
  at: number;
  /** The conversation it was written in, and its title then (for the list). */
  threadId: string;
  title: string;
}

/** One entry read back from the profile's file, or null for anything else. */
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

/** The first line of an entry, as the list names it (T3's snippet). */
export function stashSnippet(text: string, max = 60): string {
  const line = text.trim().split('\n')[0]?.trim() ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line || '(empty)';
}
