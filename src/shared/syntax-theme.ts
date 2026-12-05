// The colours of code in an editor. They are the terminal's colours (shared/term-theme.ts): the
// same three palettes, the same hues for the same kinds of thing, so a file and the shell
// beside it read as one. Each colour is then moved, by as little as it takes, until it clears
// 4.5:1 on every surface code stands on: the pane, the line the cursor is on, and a word marked
// as another occurrence of the selection. Pure.

import { ensureContrast, fromLch, parseColour, toHex, toLch } from './colour.ts';
import { TEXT_RATIO } from './contrast-policy.ts';
import { terminalTheme, type TermPalette, type TermTheme } from './term-theme.ts';

/** What a colour is for. Comments, punctuation and plain names take the text tiers of the chrome. */
export type SyntaxRole = 'keyword' | 'string' | 'number' | 'type' | 'function' | 'property' | 'tag' | 'attribute' | 'escape' | 'inserted' | 'deleted';

export const SYNTAX_ROLES: readonly SyntaxRole[] = ['keyword', 'string', 'number', 'type', 'function', 'property', 'tag', 'attribute', 'escape', 'inserted', 'deleted'];

/**
 * Which colour of the terminal a role takes. On a dark pane the main roles take the bright
 * colours (they stand beside text at 14:1) and the secondary ones the plain; on paper the plain
 * colours are the deep ones.
 */
const DARK_ROLES: Record<SyntaxRole, keyof TermTheme> = {
  keyword: 'brightMagenta',
  string: 'brightGreen',
  number: 'brightYellow',
  type: 'brightCyan',
  function: 'brightBlue',
  property: 'blue',
  tag: 'brightRed',
  attribute: 'yellow',
  escape: 'cyan',
  inserted: 'brightGreen',
  deleted: 'brightRed',
};
const LIGHT_ROLES: Record<SyntaxRole, keyof TermTheme> = {
  keyword: 'magenta',
  string: 'green',
  number: 'yellow',
  type: 'cyan',
  function: 'blue',
  property: 'brightBlue',
  tag: 'red',
  attribute: 'brightYellow',
  escape: 'brightCyan',
  inserted: 'green',
  deleted: 'red',
};

/**
 * The surfaces code stands on in the stylesheet's own palettes: --g1 (the pane), --g2 (the
 * line with the cursor), --g3 (another occurrence of what is selected). tests/syntax-theme.test.ts
 * holds them to styles/tokens.css.
 */
export const CODE_GROUNDS = {
  midnight: ['#002431', '#002e3c', '#073948'],
  paper: ['#f7f5f1', '#efece6', '#e6e2db'],
} as const;

/** A little above the floor, so that rounding to 8-bit colours cannot fall under it. */
const FLOOR = TEXT_RATIO + 0.08;
/**
 * The floor over grounds made of translucent layers (the glass, shared/material.ts codeGrounds):
 * the compositor rounds each layer to 8 bits, and over four layers the rounding can take a colour
 * fitted just above 4.5:1 below it.
 */
export const LAYERED_FLOOR = TEXT_RATIO + 0.25;

/**
 * The colour of every role. `grounds` are the surfaces of a generated scheme (shared/scheme.ts);
 * without them, those of Midnight (dark) or of Sunny's paper. `floor` is the contrast each keeps.
 */
export function syntaxColours(palette: TermPalette, dark: boolean, grounds?: readonly string[], floor = FLOOR): Record<SyntaxRole, string> {
  const theme = terminalTheme(palette, dark);
  const roles = dark ? DARK_ROLES : LIGHT_ROLES;
  const surfaces = (grounds ?? (dark ? CODE_GROUNDS.midnight : CODE_GROUNDS.paper)).map(parseColour);
  const out = {} as Record<SyntaxRole, string>;
  for (const role of SYNTAX_ROLES) {
    out[role] = toHex(fromLch(ensureContrast(toLch(parseColour(theme[roles[role]])), surfaces, floor, dark ? 'light' : 'dark')));
  }
  return out;
}

/** The custom property a role's colour is written to. */
export function syntaxProperty(role: SyntaxRole): string {
  return `--syn-${role}`;
}

/**
 * The "mono" palette in an editor: no hue at all. Each role takes a text tier of the surface
 * the code stands on (the tiers hold their contrast there by the policy), and weight carries
 * what colour would. The stylesheet says the
 * same on the editor itself (styles/app.css, `[data-code='mono']`), where a tier is the
 * surface's own; tests/syntax-theme.test.ts keeps the two alike.
 */
export const MONO_SYNTAX: Record<SyntaxRole, string> = {
  keyword: 'var(--fg-strong)',
  string: 'var(--fg-muted)',
  number: 'var(--fg)',
  type: 'var(--fg)',
  function: 'var(--fg-strong)',
  property: 'var(--fg-muted)',
  tag: 'var(--fg-strong)',
  attribute: 'var(--fg-muted)',
  escape: 'var(--fg-muted)',
  inserted: 'var(--fg-strong)',
  deleted: 'var(--fg-faint)',
};
