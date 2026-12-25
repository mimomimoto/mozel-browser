// Colour themes. One choice (Settings › Appearance) colours the whole chrome. A theme is one place seen twice, by day
// and by night, and each time it is three colours made for each other: the ground (the glass the window is made of), the
// ink written on it, and the accent that marks what is on. The ground keeps to little colour and the accent carries it.
//
// Every token of the chrome follows from the three, and meets the contrast floor of shared/contrast-policy.ts by
// construction: words move lighter or darker until they clear 4.5:1 on every surface they may stand on.
//
// Shore is the app's own: hand-made, written in styles/tokens.css, in force while no colour is chosen. A theme is kept by
// its seed ('#rrggbb'); a colour of the user's own that is no theme's seed gets a theme made by the same rules.

import { ensureContrast, fromLch, hexColour, mix, over, parseColour, toHex, toLch, withAlpha, type Lch, type Rgba } from './colour.ts';
import { TEXT_RATIO, MARK_RATIO } from './contrast-policy.ts';

type SchemeMode = 'dark' | 'light';
type SchemeTokens = Record<string, string>;

/** One look of a theme: the glass, the words on it, and what is on. */
interface Tone {
  ground: Lch;
  ink: Lch;
  accent: Lch;
}

export interface ColourTheme {
  id: string;
  name: string;
  /** The colour it is kept by, and what stands for it where one colour must (a space's disc). */
  seed: string;
  night: Tone;
  day: Tone;
  /** The hue of what waits for the user, where yellow is too near the accent. */
  waits?: AttentionHue;
}

export interface Scheme {
  mode: SchemeMode;
  /** The chrome's text: light by night, ink by day. */
  ink: 'light' | 'dark';
  /** Chrome tokens (sidebar, strips), by CSS name (`--g0`, `--fg`, …). */
  chrome: SchemeTokens;
  /** By day, the overrides for content surfaces (panes, panels); null by night, where they share the chrome's tokens. */
  paper: SchemeTokens | null;
  /** The window's own background, seen while the page loads. */
  window: string;
}

const tone = (ground: [number, number, number], ink: [number, number, number], accent: [number, number, number]): Tone => {
  const lch = ([l, c, h]: [number, number, number]): Lch => ({ l, c, h });
  return { ground: lch(ground), ink: lch(ink), accent: lch(accent) };
};

/**
 * The themes offered, in the order they are drawn: round the wheel from the sea, then the two without colour. Lightness,
 * chroma and hue in OKLCH, so grounds of one lightness look equally deep whatever their hue. Warm grounds take the least
 * colour (a dark yellow is mud), blue and violet ones the most.
 */
export const COLOUR_THEMES: readonly ColourTheme[] = [
  { id: 'tide', name: 'Tide', seed: '#2f74b5', night: tone([0.252, 0.05, 256], [0.945, 0.016, 245], [0.8, 0.105, 238]), day: tone([0.95, 0.022, 242], [0.27, 0.05, 256], [0.5, 0.13, 250]) },
  { id: 'dusk', name: 'Dusk', seed: '#5b55a6', night: tone([0.25, 0.052, 284], [0.945, 0.022, 55], [0.825, 0.095, 42]), day: tone([0.948, 0.028, 48], [0.275, 0.065, 284], [0.49, 0.15, 288]) },
  { id: 'iris', name: 'Iris', seed: '#8a5cc4', night: tone([0.25, 0.055, 306], [0.948, 0.016, 310], [0.81, 0.115, 312]), day: tone([0.95, 0.024, 308], [0.275, 0.065, 302], [0.5, 0.165, 304]) },
  { id: 'fig', name: 'Fig', seed: '#a2487c', night: tone([0.245, 0.042, 340], [0.948, 0.014, 10], [0.81, 0.1, 356]), day: tone([0.952, 0.021, 350], [0.28, 0.055, 342], [0.49, 0.145, 350]) },
  { id: 'coral', name: 'Coral', seed: '#cf5f53', night: tone([0.242, 0.026, 20], [0.95, 0.016, 45], [0.785, 0.12, 27]), day: tone([0.955, 0.022, 32], [0.285, 0.05, 22], [0.53, 0.155, 27]) },
  { id: 'ember', name: 'Ember', seed: '#c2703a', night: tone([0.238, 0.018, 48], [0.95, 0.02, 75], [0.795, 0.12, 52]), day: tone([0.952, 0.026, 68], [0.285, 0.04, 45], [0.53, 0.125, 50]), waits: 'yellow' },
  { id: 'honey', name: 'Honey', seed: '#b88a1e', night: tone([0.24, 0.02, 84], [0.952, 0.024, 90], [0.86, 0.125, 88]), day: tone([0.96, 0.042, 95], [0.29, 0.036, 75], [0.52, 0.105, 78]), waits: 'red' },
  { id: 'moss', name: 'Moss', seed: '#6a8a3e', night: tone([0.246, 0.026, 136], [0.948, 0.022, 108], [0.845, 0.11, 124]), day: tone([0.952, 0.026, 122], [0.28, 0.036, 140], [0.48, 0.1, 134]) },
  { id: 'pine', name: 'Pine', seed: '#2f8262', night: tone([0.245, 0.032, 168], [0.948, 0.014, 150], [0.83, 0.095, 164]), day: tone([0.95, 0.021, 168], [0.27, 0.038, 172], [0.475, 0.09, 166]) },
  { id: 'fog', name: 'Fog', seed: '#6b7c8f', night: tone([0.265, 0.016, 246], [0.945, 0.007, 240], [0.82, 0.045, 236]), day: tone([0.945, 0.008, 242], [0.275, 0.02, 250], [0.46, 0.05, 246]) },
  { id: 'ink', name: 'Ink', seed: '#5a5a5a', night: tone([0.215, 0, 0], [0.955, 0, 0], [0.92, 0, 0]), day: tone([0.962, 0, 0], [0.235, 0, 0], [0.3, 0, 0]) },
];

/** The seeds of the palette before this one, and the theme each became: a profile keeps its colour by the seed. */
const FORMER_SEEDS: Readonly<Record<string, string | null>> = {
  '#2e6e84': null,
  '#4a55a8': 'dusk',
  '#7450a8': 'iris',
  '#94487f': 'fig',
  '#a8475e': 'coral',
  '#c46a4a': 'ember',
  '#8a6a2a': 'honey',
  '#6b7a34': 'moss',
  '#3a7a52': 'pine',
  '#237a7a': null,
  '#56606e': 'fog',
  '#555555': 'ink',
  '#f6dbe1': 'fig',
  '#f3b79a': 'coral',
  '#f2c79b': null,
  '#f6e7cf': null,
  '#f4d35e': 'honey',
  '#9ed9c3': 'pine',
  '#7fc8c8': null,
  '#b9e3e6': 'tide',
  '#e3def6': 'iris',
  '#f7f1e1': null,
};

/** A kept colour as it is read: a colour of the former palette is its theme's seed now; anything that is no colour is none. */
export function keptColour(value: unknown): string | null {
  const hex = hexColour(value);
  if (hex === null || !(hex in FORMER_SEEDS)) return hex;
  const id = FORMER_SEEDS[hex];
  return COLOUR_THEMES.find((theme) => theme.id === id)?.seed ?? null;
}

const between = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** How much colour a ground of this hue takes: least around yellow, where a dark ground turns to mud, most in blue and violet. */
function groundChroma(h: number): number {
  const fromYellow = Math.abs(((h - 80 + 540) % 360) - 180);
  return 0.018 + 0.036 * between((fromYellow - 40) / 110, 0, 1);
}

/** A theme for a colour of the user's own, by the measures of the designed ones: its hue on both grounds, itself as the accent. */
function themeOf(seed: string): ColourTheme {
  const { c, h: hue } = toLch(parseColour(seed));
  // A grey has no hue worth keeping: its small residue would tint everything.
  const grey = c < 0.02;
  const h = grey ? 0 : hue;
  const ground = grey ? 0 : Math.min(groundChroma(h), c);
  const accent = grey ? 0 : between(c, 0.05, 0.125);
  return {
    id: 'own',
    name: 'Your colour',
    seed,
    night: tone([grey ? 0.215 : 0.247, ground, h], [0.948, grey ? 0 : 0.015, h], [grey ? 0.92 : 0.82, accent, h]),
    day: tone([0.953, grey ? 0 : Math.min(0.024, c), h], [0.277, grey ? 0 : Math.min(0.045, c), h], [grey ? 0.3 : 0.5, grey ? 0 : between(c, 0.05, 0.145), h]),
  };
}

/** The theme a kept colour stands for; null for Shore, which the stylesheet has. */
export function themeFor(seed: string | null | undefined): ColourTheme | null {
  const hex = hexColour(seed);
  return hex ? (COLOUR_THEMES.find((theme) => theme.seed === hex) ?? themeOf(hex)) : null;
}

// ----- what waits for the user ----------------------------------------------

/** Hues the "waiting" mark can take (a tab's mark, a space's disc, the reply strip). Yellow is the app's own. */
const ATTENTION_HUES = {
  yellow: toLch(parseColour('#f4d35e')),
  red: toLch(parseColour('#f47c6c')),
  blue: toLch(parseColour('#8fb3ff')),
  green: toLch(parseColour('#7ed3a0')),
  violet: toLch(parseColour('#b48cf2')),
};
type AttentionHue = keyof typeof ATTENTION_HUES;

/** Distance between two hues on the wheel, in degrees (0 to 180). */
const hueDistance = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);
/** Two hues closer than this read as one colour side by side. */
const APART = 45;
/** Below this chroma a colour has no hue worth avoiding. */
const HUED = 0.03;

/** The hue of what waits: the theme's own word, else the first of yellow, red, blue, green and violet that stands apart from its accents. */
export function attentionHue(theme: ColourTheme): AttentionHue {
  if (theme.waits) return theme.waits;
  const taken = [theme.night.accent, theme.day.accent].filter((one) => one.c >= HUED);
  for (const name of ['yellow', 'red', 'blue', 'green', 'violet'] as const) if (taken.every((one) => hueDistance(ATTENTION_HUES[name].h, one.h) >= APART)) return name;
  return 'yellow';
}

/** Slightly above the floor, so rounding to 8-bit colour cannot drop below it. */
const TEXT = TEXT_RATIO + 0.08;
const MARK = MARK_RATIO + 0.08;
const WHITE: Rgba = [255, 255, 255, 1];

/** The colour of the "waiting" mark and of text on it: apart from the surfaces under it by the floor for marks, its own text by the floor for words. */
function attentionFor(attention: AttentionHue, night: boolean, base: Rgba[], deep: Rgba): { mark: string; ink: string } {
  const hue = ATTENTION_HUES[attention];
  const toward = night ? 'light' : 'dark';
  const start: Lch = night ? hue : { l: 0.52, c: Math.min(hue.c, 0.12), h: attention === 'yellow' ? 58 : hue.h };
  const ink = night ? deep : WHITE;
  // Away from its surfaces first, then from its own text: both move it the same way.
  const mark = fromLch(ensureContrast(ensureContrast(start, base, MARK, toward), [ink], TEXT, toward));
  return { mark: toHex(mark), ink: toHex(ink) };
}

/**
 * The destructive colour, whatever the theme: a brick by night (pale ink on it) and a muted red by day (white on it), as
 * the stylesheet writes them (5.8:1 or more).
 */
const DESTROY: Record<SchemeMode, SchemeTokens> = {
  dark: { '--destroy-bg': '#723221', '--destroy-hover': '#853d29', '--destroy-ink': '#f5c5b4' },
  light: { '--destroy-bg': '#a8473a', '--destroy-hover': '#b5574a', '--destroy-ink': '#ffffff' },
};

// ----- the tokens ------------------------------------------------------------

interface Surfaces {
  g: Rgba[]; // g0..g4
  hover: Rgba; // transparent
  active: Rgba;
}

const composed = (tint: Rgba, surfaces: Rgba[]): Rgba[] => surfaces.map((s) => over(tint, s));

/** The four text tiers, each moved until it reads on every surface the policy allows. Body text aims for 7:1. */
function textTiers(start: { fg: Lch; strong: Lch; muted: Lch; faint: Lch }, s: Surfaces, toward: 'light' | 'dark', moreContrast: boolean): { fg: Lch; strong: Lch; muted: Lch; faint: Lch } {
  const base = s.g.slice(0, 3);
  const resting = [...base, ...composed(s.hover, base)];
  const raised = [...resting, s.g[3]!, s.g[4]!];
  const everywhere = [...raised, ...composed(s.active, base)];
  const fg = ensureContrast(start.fg, everywhere, 7, toward);
  const strong = ensureContrast(start.strong, everywhere, 7, toward);
  let faint = ensureContrast(start.faint, resting, TEXT, toward);
  let muted = ensureContrast(start.muted, raised, TEXT, toward);
  // The tiers keep their order: muted is never fainter than faint.
  const step = toward === 'light' ? 0.03 : -0.03;
  if ((muted.l - faint.l) * Math.sign(step) < Math.abs(step)) muted = { ...muted, l: Math.max(0, Math.min(1, faint.l + step)) };
  if (moreContrast) faint = muted;
  return { fg, strong, muted, faint };
}

/** `accent` at 12 % mixed into the pressed tint: the selected row's pill, as tokens.css writes it. */
const pill = (accent: Rgba, active: Rgba): Rgba => mix(accent, 0.12, active);
const css = (colour: Rgba): string => (colour[3] >= 0.999 ? toHex(colour) : withAlpha(colour, colour[3]));
const hexOf = (colour: Lch): string => toHex(fromLch(colour));

function nightTokens(theme: ColourTheme, moreContrast: boolean): SchemeTokens {
  const { ground, ink, accent } = theme.night;
  const at = (l: number, share: number): Rgba => fromLch({ l, c: ground.c * share, h: ground.h });
  // From the horizon up to the lines; the three above them are the ink's own quieter steps.
  const g = [at(ground.l - 0.035, 0.92), at(ground.l, 1), at(ground.l + 0.036, 1.04), at(ground.l + 0.074, 1.08), at(ground.l + 0.122, 1.12), at(ground.l + 0.19, 1.16), at(ground.l + 0.27, 1.16)];
  const hover: Rgba = [255, 255, 255, 0.06];
  const active: Rgba = [255, 255, 255, 0.1];
  const quiet = (l: number, share: number): Lch => ({ l, c: Math.min(0.03, Math.max(ink.c, ink.c * share)), h: ink.h });
  const text = textTiers({ fg: ink, strong: { l: 1, c: 0, h: ink.h }, muted: quiet(0.8, 1.5), faint: quiet(0.71, 1.5) }, { g: g.slice(0, 5), hover, active }, 'light', moreContrast);
  const base = g.slice(0, 3);
  const acc = fromLch(ensureContrast(accent, base, TEXT, 'light'));
  const line = fromLch({ l: 0.78, c: ground.c * 0.9, h: ground.h });
  const waits = attentionFor(attentionHue(theme), true, base, g[0]!);
  const tokens: SchemeTokens = {};
  g.forEach((colour, i) => (tokens[`--g${i}`] = toHex(colour)));
  return {
    ...tokens,
    '--g7': hexOf(quiet(0.64, 1.6)),
    '--g8': hexOf(quiet(0.79, 1.4)),
    '--g9': hexOf(text.fg),
    '--g10': '#ffffff',
    '--glass': toHex(g[1]!),
    '--bg-hover': css(hover),
    '--bg-active': css(active),
    '--border': withAlpha(line, moreContrast ? 0.3 : 0.14),
    '--border-strong': withAlpha(line, moreContrast ? 0.5 : 0.3),
    '--fg': hexOf(text.fg),
    '--fg-strong': hexOf(text.strong),
    '--fg-muted': hexOf(text.muted),
    '--fg-faint': hexOf(text.faint),
    '--invert-bg': hexOf({ l: 0.955, c: ink.c, h: ink.h }),
    '--invert-fg': toHex(g[0]!),
    '--shadow': `0 24px 80px rgba(0, 0, 0, 0.6), 0 0 0 1px ${toHex(g[4]!)}`,
    '--shadow-soft': '0 6px 24px rgba(0, 0, 0, 0.45)',
    '--scrim': withAlpha(fromLch({ l: 0.12, c: ground.c * 0.3, h: ground.h }), 0.5),
    '--attention': waits.mark,
    '--attention-ink': waits.ink,
    '--accent': toHex(acc),
    '--active-pill': css(pill(acc, active)),
    ...DESTROY.dark,
  };
}

/** Ink and its derived tokens for light surfaces: the glass by day, or paper. */
function inkTokens(g: Rgba[], theme: ColourTheme, moreContrast: boolean): SchemeTokens {
  const { ink: start, accent } = theme.day;
  const ink = fromLch(start);
  const hover: Rgba = [ink[0], ink[1], ink[2], 0.06];
  const active: Rgba = [ink[0], ink[1], ink[2], 0.1];
  const quiet = (l: number): Lch => ({ l, c: start.c * 0.8, h: start.h });
  const text = textTiers({ fg: start, strong: { l: 0.2, c: start.c * 0.75, h: start.h }, muted: quiet(0.44), faint: quiet(0.49) }, { g, hover, active }, 'dark', moreContrast);
  const base = g.slice(0, 3);
  const acc = fromLch(ensureContrast(accent, base, TEXT, 'dark'));
  const fg = fromLch(text.fg);
  const waits = attentionFor(attentionHue(theme), false, base, WHITE);
  return {
    '--g7': hexOf(quiet(0.6)),
    '--g8': hexOf(quiet(0.47)),
    '--g9': toHex(fg),
    '--g10': hexOf(text.strong),
    '--bg-hover': css(hover),
    '--bg-active': css(active),
    '--border': withAlpha(ink, moreContrast ? 0.24 : 0.1),
    '--border-strong': withAlpha(ink, moreContrast ? 0.4 : 0.22),
    '--fg': toHex(fg),
    '--fg-strong': hexOf(text.strong),
    '--fg-muted': hexOf(text.muted),
    '--fg-faint': hexOf(text.faint),
    '--invert-bg': toHex(fg),
    '--invert-fg': '#ffffff',
    '--attention': waits.mark,
    '--attention-ink': waits.ink,
    '--accent': toHex(acc),
    '--active-pill': css(pill(acc, active)),
  };
}

/** The glass by day, and on it what is raised: lighter the higher it stands, as paper lies on sand. Lines are its own shades. */
function dayTokens(theme: ColourTheme, moreContrast: boolean): SchemeTokens {
  const { ground } = theme.day;
  const at = (l: number, share: number): Rgba => fromLch({ l, c: ground.c * share, h: ground.h });
  const g = [at(ground.l - 0.022, 1.15), at(ground.l, 1), at(ground.l + 0.014, 0.75), at(ground.l + 0.022, 0.6), at(ground.l + 0.03, 0.45)];
  const ink = inkTokens(g, theme, moreContrast);
  const tokens: SchemeTokens = {};
  g.forEach((colour, i) => (tokens[`--g${i}`] = toHex(colour)));
  const deep = parseColour(ink['--fg']!);
  return {
    ...tokens,
    '--g5': toHex(at(0.83, 1.8)),
    '--g6': toHex(at(0.68, 2)),
    '--glass': toHex(g[1]!),
    ...ink,
    '--shadow': `0 24px 80px ${withAlpha(deep, 0.18)}, 0 0 0 1px ${toHex(at(0.86, 1.6))}`,
    '--shadow-soft': `0 6px 24px ${withAlpha(deep, 0.12)}`,
    '--scrim': withAlpha(deep, 0.3),
    ...DESTROY.light,
  };
}

/** Content surfaces by day: white, then the ground's own hue in steps too faint to be a colour. */
function paperTokens(theme: ColourTheme, moreContrast: boolean): SchemeTokens {
  const { ground } = theme.day;
  const at = (l: number, share: number): Rgba => fromLch({ l, c: ground.c * share, h: ground.h });
  const g = [WHITE, at(0.975, 0.35), at(0.95, 0.55), at(0.918, 0.7), at(0.875, 0.85)];
  const tokens: SchemeTokens = {};
  g.forEach((colour, i) => (tokens[`--g${i}`] = toHex(colour)));
  return { ...tokens, '--g5': toHex(at(0.81, 1)), '--g6': toHex(at(0.7, 1)), ...inkTokens(g, theme, moreContrast) };
}

/** The scheme of a kept colour; null for Shore (and for anything that is no colour), whose palettes the stylesheet has. */
export function buildScheme(seed: string | null | undefined, mode: SchemeMode, moreContrast = false): Scheme | null {
  const theme = themeFor(seed);
  if (!theme) return null;
  const chrome = mode === 'dark' ? nightTokens(theme, moreContrast) : dayTokens(theme, moreContrast);
  return { mode, ink: mode === 'dark' ? 'light' : 'dark', chrome, paper: mode === 'dark' ? null : paperTokens(theme, moreContrast), window: chrome['--g1']! };
}

/** The scheme as CSS custom properties for the root: chrome tokens by their own names, paper's as `--paper-…` (styles/tokens.css reads those on content surfaces). */
export function schemeProperties(scheme: Scheme): Record<string, string> {
  const out: Record<string, string> = { ...scheme.chrome };
  if (scheme.paper) for (const [token, value] of Object.entries(scheme.paper)) out[`--paper-${token.slice(2)}`] = value;
  return out;
}

/** Every property `schemeProperties` may set, for removing a scheme. */
export const SCHEME_PROPERTIES: readonly string[] = [...new Set((['dark', 'light'] as const).flatMap((mode) => Object.keys(schemeProperties(buildScheme(COLOUR_THEMES[0]!.seed, mode)!))))];

/** What stands on the glass: its colour at its densest, and the three tiers of words on it. */
interface GlassLook {
  surface: string;
  fg: string;
  muted: string;
  faint: string;
}

/** Shore's glass and inks as styles/tokens.css gives them: the chrome's inks at night, paper's by day. */
export const SHORE_GLASS = {
  dark: { glass: '#072a35', fg: '#f5e9d5', muted: '#cbbba5', faint: '#ae9d87' },
  light: { glass: '#ffe6c3', fg: '#091f27', muted: '#3e5c68', faint: '#496874' },
} as const;

/**
 * The glass a colour gives and the sidebar's three text tiers on it with nothing showing through, as styles/material.css
 * works them out: what code and a terminal are fitted to. A null scheme is Shore.
 */
export function glassLook(scheme: Scheme | null, mode: SchemeMode): GlassLook {
  const night = mode === 'dark';
  const own = SHORE_GLASS[mode];
  const inks = night ? scheme?.chrome : (scheme?.paper ?? undefined);
  const fg = parseColour(inks?.[night ? '--fg' : '--fg-strong'] ?? own.fg);
  const muted = parseColour(inks?.['--fg-muted'] ?? own.muted);
  const faint = parseColour(inks?.['--fg-faint'] ?? own.faint);
  return { surface: scheme?.chrome['--glass'] ?? own.glass, fg: toHex(fg), muted: toHex(mix(muted, night ? 0.62 : 0.7, fg)), faint: toHex(mix(faint, night ? 0.42 : 0.6, fg)) };
}

/** What a theme's disc is drawn with: its two grounds and its accent by night. Shore's for null. */
export function themeFace(theme: ColourTheme | null): { day: string; night: string; accent: string } {
  if (!theme) return { day: '#f6cf9f', night: '#0f3a48', accent: '#7fc8c8' };
  // (A step more colour than the glass has: a disc of 34 pt must say its hue where a window need not.)
  return {
    day: hexOf({ l: theme.day.ground.l - 0.07, c: theme.day.ground.c * 2.6, h: theme.day.ground.h }),
    night: hexOf({ l: theme.night.ground.l + 0.075, c: theme.night.ground.c * 1.7, h: theme.night.ground.h }),
    accent: hexOf(theme.night.accent),
  };
}
