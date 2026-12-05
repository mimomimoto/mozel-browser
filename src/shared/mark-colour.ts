// The colour a project's mark or a folder's sign is drawn in: one of the eight team hues Mozel's agents wear (`team-0`
// to `team-7`, drawn with the tokens `--team-N`, which carry a night and a day value each), or a colour of the user's
// own (`#rrggbb`). None: the row's own ink.
//
// A colour of one's own is drawn in a shade of it that stands out from the glass: at least 3 : 1 (the floor for a sign, WCAG
// 1.4.11) against the sidebar's densest ground by night and by day (face-colour.ts `FACE_GROUNDS`), made lighter by night and
// darker by day as little as it takes, its hue and chroma kept. Pure; used by main (what may be kept) and the renderer.

import { ensureContrast, fromLch, hexColour, parseColour, toHex, toLch } from './colour.ts';
import { FACE_GROUNDS } from './face-colour.ts';

/** How many team hues there are (tokens.css `--team-0` to `--team-7`, lib/team-hue.ts `HUES`). */
export const MARK_TEAMS = 8;
/** The names of the team hues, in their order (lib/team-hue.ts `HUES`): the swatches' names. */
export const MARK_TEAM_NAMES = ['Leaf', 'Cobalt', 'Iris', 'Rose', 'Ochre', 'Coral', 'Olive', 'Indigo'] as const;
/** The contrast a coloured sign keeps against the glass. */
export const MARK_CONTRAST = 3;

/** `team-0` … `team-7`, or `#rrggbb`. */
export type MarkColour = string;

/** A colour as it may be kept, or null when it is none. */
export function markColour(value: unknown): MarkColour | null {
  if (typeof value !== 'string') return null;
  const team = /^team-([0-7])$/.exec(value);
  if (team) return value;
  return hexColour(value)?.toLowerCase() ?? null;
}

/** The team hue's number, or null for a colour of one's own. */
export function teamOf(colour: MarkColour): number | null {
  const team = /^team-([0-7])$/.exec(colour);
  return team ? Number(team[1]) : null;
}

/** What a sign is drawn with: a token's value for a team hue, else the shade for each look. */
export function markTint(colour: MarkColour): { night: string; day: string } {
  const team = teamOf(colour);
  if (team !== null) return { night: `var(--team-${team})`, day: `var(--team-${team})` };
  const lch = toLch(parseColour(colour));
  // (Aimed a little above the floor: the search stops at its edge, and a hex colour rounds; measured 2.995 for #1b2a33.)
  const aim = MARK_CONTRAST + 0.05;
  const night = toHex(fromLch(ensureContrast(lch, [FACE_GROUNDS.night], aim, 'light')));
  const day = toHex(fromLch(ensureContrast(lch, [FACE_GROUNDS.day], aim, 'dark')));
  return { night, day };
}

/** The colour's name for the tooltip and a screen reader. */
export function markColourName(colour: MarkColour | null): string {
  if (colour === null) return 'No colour';
  const team = teamOf(colour);
  return team !== null ? MARK_TEAM_NAMES[team]! : `Your colour ${colour}`;
}
