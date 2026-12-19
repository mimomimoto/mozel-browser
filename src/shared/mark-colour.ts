// The colour of a project's mark or a folder's sign: one of the eight team hues (`team-0` to `team-7`, drawn with the
// tokens `--team-N`, which have a dark and a light value), or a user colour (`#rrggbb`). None: the row's own ink.
//
// A user colour is drawn in a shade that reaches 3:1 (the WCAG 1.4.11 floor for a sign) against the sidebar's densest
// ground in dark and light (face-colour.ts `FACE_GROUNDS`): lightened in dark, darkened in light, as little as needed,
// keeping hue and chroma. Pure; used by main (validation) and the renderer.

import { ensureContrast, fromLch, hexColour, parseColour, toHex, toLch } from './colour.ts';
import { FACE_GROUNDS } from './face-colour.ts';

/** How many team hues there are (tokens.css `--team-0` to `--team-7`, lib/team-hue.ts `HUES`). */
export const MARK_TEAMS = 8;
/** The team hue names in order (lib/team-hue.ts `HUES`), shown on the swatches. */
export const MARK_TEAM_NAMES = ['Leaf', 'Cobalt', 'Iris', 'Rose', 'Ochre', 'Coral', 'Olive', 'Indigo'] as const;
/** The contrast a coloured sign keeps against the glass. */
export const MARK_CONTRAST = 3;

/** `team-0` … `team-7`, or `#rrggbb`. */
export type MarkColour = string;

/** A colour as it may be stored, or null. */
export function markColour(value: unknown): MarkColour | null {
  if (typeof value !== 'string') return null;
  const team = /^team-([0-7])$/.exec(value);
  if (team) return value;
  return hexColour(value)?.toLowerCase() ?? null;
}

/** The team hue's number, or null for a user colour. */
export function teamOf(colour: MarkColour): number | null {
  const team = /^team-([0-7])$/.exec(colour);
  return team ? Number(team[1]) : null;
}

/** The colour a sign is drawn with: a token for a team hue, else the shade for each appearance. */
export function markTint(colour: MarkColour): { night: string; day: string } {
  const team = teamOf(colour);
  if (team !== null) return { night: `var(--team-${team})`, day: `var(--team-${team})` };
  const lch = toLch(parseColour(colour));
  // Aim slightly above the floor: the search stops at its edge and hex rounds (measured 2.995 for #1b2a33).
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
