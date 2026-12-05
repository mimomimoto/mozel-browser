// Where the search engine's suggestions go in ⌘T's list: at most three, after the new things and
// the open things (main's `suggestAt`), never above Enter's row. Pure, for the overlay and its tests.

import type { PaletteResult } from './ipc.ts';

/** At most this many suggestions are shown (Google answers up to six). */
export const MAX_SHOWN_SUGGESTIONS = 3;

/** The list with the suggestions put in at `at` (counted without any earlier suggestions), in place of those. */
export function placeSuggestions(results: PaletteResult[], at: number, suggestions: string[], max = MAX_SHOWN_SUGGESTIONS): PaletteResult[] {
  const keep = results.filter((r) => !r.id.startsWith('sg:'));
  const rows: PaletteResult[] = suggestions.slice(0, max).map((text) => ({ id: `sg:${text}`, title: text, subtitle: 'Suggestion', icon: 'suggest', action: { kind: 'search', query: text } }));
  const place = Math.max(Math.min(1, keep.length), Math.min(at, keep.length));
  return [...keep.slice(0, place), ...rows, ...keep.slice(place)];
}
