// The colours of code, taken from the terminal's (shared/term-theme.ts): the same three palettes
// and the same hues for the same kinds of things, so a file and the shell beside it match. Each colour
// is then moved as little as needed to clear 4.5:1 on every surface code stands on: the pane, the
// cursor line, and a highlighted occurrence of the selection. Pure.

import { ensureContrast, fromLch, parseColour, toHex, toLch } from './colour.ts';
import { TEXT_RATIO } from './contrast-policy.ts';
import { terminalTheme, type TermPalette, type TermTheme } from './term-theme.ts';

/** A colour's role. Comments, punctuation and plain names take the chrome's text tiers. */
type SyntaxRole = 'keyword' | 'string' | 'number' | 'type' | 'function' | 'property' | 'attribute' | 'escape' | 'deleted';

export const SYNTAX_ROLES: readonly SyntaxRole[] = ['keyword', 'string', 'number', 'type', 'function', 'property', 'attribute', 'escape', 'deleted'];

/** Which terminal colour a role takes. On a dark pane the main roles take the bright colours (they stand beside text at 14:1) and the secondary ones the plain; on paper the plain colours are the deep ones. */
const DARK_ROLES: Record<SyntaxRole, keyof TermTheme> = {
  keyword: 'brightMagenta',
  string: 'brightGreen',
  number: 'brightYellow',
  type: 'brightCyan',
  function: 'brightBlue',
  property: 'blue',
  attribute: 'yellow',
  escape: 'cyan',
  deleted: 'brightRed',
};
const LIGHT_ROLES: Record<SyntaxRole, keyof TermTheme> = {
  keyword: 'magenta',
  string: 'green',
  number: 'yellow',
  type: 'cyan',
  function: 'blue',
  property: 'brightBlue',
  attribute: 'brightYellow',
  escape: 'brightCyan',
  deleted: 'red',
};

/** Code surfaces in Shore, the app's own colours: --g1 (the pane), --g2 (the cursor line), --g3 (another occurrence of the selection). tests/syntax-theme.test.ts checks them against styles/tokens.css. */
export const CODE_GROUNDS = {
  midnight: ['#002431', '#002e3c', '#073948'],
  paper: ['#fef5e9', '#faecd9', '#f3e1c9'],
} as const;

/** Slightly above the floor, so rounding to 8-bit colour cannot drop below it. */
const FLOOR = TEXT_RATIO + 0.08;
/** The floor over grounds made of translucent layers (the glass, shared/material.ts codeGrounds): the compositor rounds each layer to 8 bits, and over four layers that can drop a colour fitted just above 4.5:1 below it. */
export const LAYERED_FLOOR = TEXT_RATIO + 0.25;

/** Every role's colour. `grounds` are a generated scheme's surfaces (shared/scheme.ts); without them, Shore's by night or its paper. `floor` is the contrast each keeps. */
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

