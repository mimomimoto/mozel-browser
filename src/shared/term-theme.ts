// Terminal colours: a Midnight (dark) and a Sunny paper (light) base, each with three ANSI
// palettes. Pure data, shared by the terminal, the Settings preview and tests/contrast.test.ts,
// which keeps every colour at 4.5:1 on its background (ANSI black on the dark base excepted).

import { ensureContrast, fromLch, parseColour, toHex, toLch } from './colour.ts';

export type TermPalette = 'muted' | 'standard' | 'mono';

export interface TermTheme {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  selectionInactiveBackground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

const DARK: TermTheme = {
  background: '#001b25',
  foreground: '#f5e9d5',
  cursor: '#ffffff',
  cursorAccent: '#001b25',
  selectionBackground: 'rgba(255,255,255,0.22)',
  selectionInactiveBackground: 'rgba(255,255,255,0.12)',
  black: '#1a1a1a',
  red: '#c97b7b',
  green: '#8fb98a',
  yellow: '#c9b57a',
  blue: '#7f9fc9',
  magenta: '#b58fb5',
  cyan: '#7fb5b5',
  white: '#c8c8c8',
  brightBlack: '#808b9c',
  brightRed: '#e09a9a',
  brightGreen: '#aad4a4',
  brightYellow: '#e3cf98',
  brightBlue: '#9fbce0',
  brightMagenta: '#d1aad1',
  brightCyan: '#9fd1d1',
  brightWhite: '#ffffff',
};

const LIGHT: TermTheme = {
  background: '#ffffff',
  foreground: '#123541',
  cursor: '#123541',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(0,0,0,0.16)',
  selectionInactiveBackground: 'rgba(0,0,0,0.08)',
  black: '#1a1a1a',
  red: '#a04545',
  green: '#4b7b46',
  yellow: '#836e2c',
  blue: '#3f5f94',
  magenta: '#7e4f7e',
  cyan: '#3b7b7b',
  white: '#6b6b6b',
  brightBlack: '#5c5c5c',
  brightRed: '#b05252',
  brightGreen: '#467c41',
  brightYellow: '#806d28',
  brightBlue: '#4f6fa6',
  brightMagenta: '#8f5f8f',
  brightCyan: '#2f7f86',
  brightWhite: '#000000',
};

const STANDARD_DARK: Partial<TermTheme> = {
  red: '#e06c75', green: '#98c379', yellow: '#e5c07b', blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#dcdfe4',
  brightRed: '#ff7b86', brightGreen: '#b5e890', brightYellow: '#ffd68a', brightBlue: '#7cc4ff', brightMagenta: '#dd8bff', brightCyan: '#6fd3df', brightWhite: '#ffffff',
};
/* The same hues, deep enough to read on white. */
const STANDARD_LIGHT: Partial<TermTheme> = {
  red: '#c8372d', green: '#32803a', yellow: '#8f6a00', blue: '#2e6fd9', magenta: '#a23bb5', cyan: '#0f7a8a', white: '#6b6b6b',
  brightRed: '#b3261e', brightGreen: '#2a7532', brightYellow: '#7d5c00', brightBlue: '#1f5fc4', brightMagenta: '#8f2aa3', brightCyan: '#0a6c7a', brightWhite: '#000000',
};
const MONO_DARK: Partial<TermTheme> = {
  black: '#1a1a1a', red: '#bdbdbd', green: '#d0d0d0', yellow: '#e0e0e0', blue: '#a8a8a8', magenta: '#c4c4c4', cyan: '#b8b8b8', white: '#d9d9d9',
  brightBlack: '#868686', brightRed: '#e6e6e6', brightGreen: '#f0f0f0', brightYellow: '#ffffff', brightBlue: '#cfcfcf', brightMagenta: '#e0e0e0', brightCyan: '#d8d8d8', brightWhite: '#ffffff',
};
const MONO_LIGHT: Partial<TermTheme> = {
  black: '#111111', red: '#3a3a3a', green: '#2a2a2a', yellow: '#1f1f1f', blue: '#4a4a4a', magenta: '#333333', cyan: '#3f3f3f', white: '#6a6a6a',
  brightBlack: '#5c5c5c', brightRed: '#222222', brightGreen: '#1a1a1a', brightYellow: '#000000', brightBlue: '#303030', brightMagenta: '#262626', brightCyan: '#2c2c2c', brightWhite: '#000000',
};

export const TERM_PALETTES: readonly TermPalette[] = ['muted', 'standard', 'mono'];

/**
 * The terminal's colours. `on` moves them onto another base: a generated colour scheme gives the
 * terminal its own background and text (shared/scheme.ts), and every colour of the palette is
 * then made lighter or darker, by as little as it takes, to keep 4.5:1 there.
 */
export function terminalTheme(palette: TermPalette, dark: boolean, on?: { background: string; foreground: string }): TermTheme {
  const base = dark ? DARK : LIGHT;
  const theme = palette === 'standard' ? { ...base, ...(dark ? STANDARD_DARK : STANDARD_LIGHT) } : palette === 'mono' ? { ...base, ...(dark ? MONO_DARK : MONO_LIGHT) } : base;
  if (!on) return theme;
  const background = parseColour(on.background);
  const out: TermTheme = { ...theme, background: on.background, cursorAccent: on.background, foreground: on.foreground };
  const fixed = new Set<keyof TermTheme>(['background', 'cursorAccent', 'selectionBackground', 'selectionInactiveBackground', 'foreground']);
  // ANSI black is the dark base's own colour by convention; nothing prints it on the default background.
  if (dark) fixed.add('black');
  for (const key of Object.keys(out) as Array<keyof TermTheme>) {
    if (fixed.has(key)) continue;
    out[key] = toHex(fromLch(ensureContrast(toLch(parseColour(out[key])), [background], 4.58, dark ? 'light' : 'dark')));
  }
  return out;
}
