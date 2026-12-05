// Colour schemes made from one colour. The user picks a main colour (for the app, or for one
// space); every other colour of the chrome follows from it, with the contrast floor of
// shared/contrast-policy.ts met by construction: text tiers are moved lighter or darker until
// they clear 4.5:1 on every surface they may stand on.
//
// The hand-made palettes of styles/tokens.css (Midnight, Sunny) are the default. The lightness
// steps of their navy and sky-blue forms are kept here as the template; the hue and the amount
// of colour come from the seed.
// - Dark: deep surfaces tinted with the seed's hue, light text (Midnight's shape).
// - Light, a seed of medium or low lightness: a chrome in that colour with white text, dark
//   enough for it (Sunny's shape); content surfaces stay paper with ink in the seed's hue.
// - Light, a pale seed: a chrome in that pale colour with ink. A mid-tone chrome is never
//   made: neither white nor ink reads well on it.

import { ensureContrast, fromLch, hexColour, mix, over, parseColour, toHex, toLch, withAlpha, contrast, type Lch, type Rgba } from './colour.ts';
import { TEXT_RATIO, MARK_RATIO } from './contrast-policy.ts';
import type { AccentSetting, AttentionSetting, DestroySetting } from './ipc.ts';

export type SchemeMode = 'dark' | 'light';
export type SchemeTokens = Record<string, string>;

export interface Scheme {
  mode: SchemeMode;
  /** What the chrome's text is: light on a dark or coloured chrome, ink on a pale one. */
  ink: 'light' | 'dark';
  /** Tokens of the chrome (sidebar, rail, strips), by their CSS names (`--g0`, `--fg`, …). */
  chrome: SchemeTokens;
  /** In light mode, what changes on the content surfaces (panes, panels); null in dark mode, where they share the chrome's tokens. */
  paper: SchemeTokens | null;
  /** The window's own background, seen while the page loads. */
  window: string;
  /**
   * What a finish is dyed with (styles/material.css): the seed's hue and how much of its colour a
   * surface of the finish's own lightness takes. Null for a grey, which leaves a finish as it is.
   */
  tint: { h: number; c: number } | null;
}

/** The most colour a dyed finish takes: beyond it a dark ground leaves what a screen can show. */
const TINT_MOST = 0.06;
/** How much of a seed's colour a finish takes: all of a pale seed's on a pale ground, the larger part otherwise. */
function tintOf(seed: Lch, mode: SchemeMode): Scheme['tint'] {
  if (seed.c === 0) return null;
  const share = mode === 'light' && seed.l >= PALE_FROM ? 1 : 0.6;
  return { h: Math.round(seed.h * 10) / 10, c: Math.round(Math.min(TINT_MOST, seed.c * share) * 1000) / 1000 };
}

/** Sunny's sidebar: the chroma that the templates were tuned at. */
const REFERENCE_CHROMA = 0.09;
/** A little above the floor, so that rounding to 8-bit colours cannot fall under it. */
const TEXT = TEXT_RATIO + 0.08;
const MARK = MARK_RATIO + 0.08;
/**
 * From this lightness up a seed is pale: the light chrome takes it (no darker than 0.86) and
 * carries ink. Below, it is taken down to where white text reads (about 0.47). The line lies
 * halfway, so that a colour moves to whichever is nearer.
 */
const PALE_FROM = 0.67;

const WHITE: Rgba = [255, 255, 255, 1];
const ACCENTS: Record<Exclude<AccentSetting, 'mono'>, Lch> = {
  blue: toLch(parseColour('#8fb3ff')),
  violet: toLch(parseColour('#b48cf2')),
  green: toLch(parseColour('#7ed3a0')),
  amber: toLch(parseColour('#f0b35b')),
  rose: toLch(parseColour('#f0829e')),
};
const AMBER = toLch(parseColour('#f0b35b'));
/** The hues the mark of what waits for the user can have. Amber is the palettes' own. */
const ATTENTION_HUES: Record<Exclude<AttentionSetting, 'accent' | 'auto'>, Lch> = {
  amber: AMBER,
  red: toLch(parseColour('#f47c6c')),
  violet: ACCENTS.violet,
  blue: ACCENTS.blue,
  green: ACCENTS.green,
};
/** What the mark stands on: a dark chrome, a coloured chrome with white text, or a light surface with ink. */
type Ground = 'dark' | 'vivid' | 'ink';

/** How far apart two hues are on the wheel, in degrees (0 to 180). */
const hueDistance = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};
/** Two hues nearer than this read as one colour beside each other. */
const APART = 45;
/** A colour with less than this much colour has no hue worth keeping away from. */
const HUED = 0.03;

/**
 * What Auto gives the mark of what waits for the user (docs/decisions/0008-one-glass.md): amber,
 * as the palettes always had, unless the main colour or the accent is near it; then the first of
 * red, blue, violet and green that stands apart from both. A grey, a faint colour and the
 * built-in palettes keep amber.
 */
export function autoAttention(seedColour: string | null | undefined, accent: AccentSetting): Exclude<AttentionSetting, 'auto' | 'accent'> {
  const hues: number[] = [];
  const hex = hexColour(seedColour);
  if (hex) {
    const seed = toLch(parseColour(hex));
    if (seed.c >= HUED) hues.push(seed.h);
  }
  if (accent !== 'mono') hues.push(ACCENTS[accent].h);
  for (const name of ['amber', 'red', 'blue', 'violet', 'green'] as const) if (hues.every((h) => hueDistance(ATTENTION_HUES[name].h, h) >= APART)) return name;
  return 'amber';
}

/** The setting as a hue, Auto worked out for this colour and accent. */
export function attentionOf(attention: AttentionSetting, seedColour: string | null | undefined, accent: AccentSetting): Exclude<AttentionSetting, 'auto'> {
  return attention === 'auto' ? autoAttention(seedColour, accent) : attention;
}

/**
 * What cannot be undone: the palettes' own brick by night (a pale ink on it) and their muted red
 * by day (white on it), turned to the hue chosen; Auto is that red. The ink keeps the floor on the
 * fill and on its hover, the fill giving way when it has to.
 */
const DESTROY = {
  dark: { bg: toLch(parseColour('#723221')), hover: toLch(parseColour('#853d29')), ink: toLch(parseColour('#f5c5b4')) },
  light: { bg: toLch(parseColour('#a8473a')), hover: toLch(parseColour('#b5574a')) },
};
const DESTROY_HUES: Record<Exclude<DestroySetting, 'auto' | 'red'>, number> = {
  rose: toLch(parseColour('#d6336c')).h,
  amber: AMBER.h,
};
function destroyFor(destroy: DestroySetting, mode: SchemeMode): SchemeTokens {
  // The red is the palettes' own, as the stylesheet writes it (5.8 to 1 and more): kept as it is.
  if (destroy === 'auto' || destroy === 'red') {
    return mode === 'dark' ? { '--destroy-bg': '#723221', '--destroy-hover': '#853d29', '--destroy-ink': '#f5c5b4' } : { '--destroy-bg': '#a8473a', '--destroy-hover': '#b5574a', '--destroy-ink': '#ffffff' };
  }
  const h = DESTROY_HUES[destroy];
  if (mode === 'dark') {
    const bg = fromLch({ ...DESTROY.dark.bg, h });
    const hover = fromLch({ ...DESTROY.dark.hover, h });
    const ink = fromLch(ensureContrast({ ...DESTROY.dark.ink, h }, [bg, hover], TEXT, 'light'));
    return { '--destroy-bg': toHex(bg), '--destroy-hover': toHex(hover), '--destroy-ink': toHex(ink) };
  }
  const bg = fromLch(ensureContrast({ ...DESTROY.light.bg, h }, [WHITE], TEXT + 0.6, 'dark'));
  const hover = fromLch(ensureContrast({ ...DESTROY.light.hover, h }, [WHITE], TEXT, 'dark'));
  return { '--destroy-bg': toHex(bg), '--destroy-hover': toHex(hover), '--destroy-ink': '#ffffff' };
}

/** For the stylesheet's own palettes: nothing for Auto and red (what the stylesheet says), properties for another hue. */
export function builtinDestroy(destroy: DestroySetting, mode: SchemeMode): Record<string, string> | null {
  return destroy === 'auto' || destroy === 'red' ? null : destroyFor(destroy, mode);
}

/**
 * The colour of the mark of what waits for the user, and of the text that stands on it (the
 * count on the Agents button). The mark keeps its distance from the surfaces it stands on (it
 * is never text); what is written on it reads like any text. `accent` is the accent on that
 * ground, for a mark that follows it; `deep` is the ink for a light mark.
 */
function attentionFor(attention: Exclude<AttentionSetting, 'auto'>, accent: Rgba, ground: Ground, base: Rgba[], deep: Rgba): { mark: string; ink: string } {
  const toward = ground === 'ink' ? 'dark' : 'light';
  let start: Lch;
  if (attention === 'accent') start = toLch(accent);
  else {
    const hue = ATTENTION_HUES[attention];
    // Amber keeps the tones the palettes were drawn with. On a coloured chrome it is pale (yellows
    // are light); the other hues stay a step darker there, or they would all be the same pastel.
    if (ground === 'dark') start = hue;
    else if (ground === 'vivid') start = attention === 'amber' ? { l: 0.9, c: 0.1, h: hue.h } : { l: 0.8, c: Math.min(hue.c, 0.14), h: hue.h };
    else start = attention === 'amber' ? { l: 0.503, c: 0.113, h: 65 } : { l: 0.5, c: Math.min(hue.c, 0.13), h: hue.h };
  }
  const ink: Rgba = ground === 'ink' ? WHITE : deep;
  // Away from its surfaces first, then from its own text: both move it the same way.
  const mark = fromLch(ensureContrast(ensureContrast(start, base, MARK, toward), [ink], TEXT, toward));
  return { mark: toHex(mark), ink: toHex(ink) };
}

interface Surfaces {
  g: Rgba[]; // g0..g4
  hover: Rgba; // may be transparent
  active: Rgba;
}

const composed = (tint: Rgba, surfaces: Rgba[]): Rgba[] => surfaces.map((s) => over(tint, s));

/**
 * The four text tiers, each moved until it reads wherever the policy lets it stand. Body text
 * aims higher than the floor: `body` (7:1 where the surfaces allow it; 6:1 on a coloured chrome,
 * whose sidebar is as light as white text permits).
 */
function textTiers(start: { fg: Lch; strong: Lch; muted: Lch; faint: Lch }, s: Surfaces, toward: 'light' | 'dark', moreContrast: boolean, body = 7): { fg: Lch; strong: Lch; muted: Lch; faint: Lch } {
  const base = s.g.slice(0, 3);
  const resting = [...base, ...composed(s.hover, base)];
  const raised = [...resting, s.g[3]!, s.g[4]!];
  const everywhere = [...raised, ...composed(s.active, base)];
  const fg = ensureContrast(start.fg, everywhere, body, toward);
  const strong = ensureContrast(start.strong, everywhere, body, toward);
  let faint = ensureContrast(start.faint, resting, TEXT, toward);
  let muted = ensureContrast(start.muted, raised, TEXT, toward);
  // The tiers keep their order: muted is never the fainter of the two.
  const step = toward === 'light' ? 0.03 : -0.03;
  if ((muted.l - faint.l) * Math.sign(step) < Math.abs(step)) muted = { ...muted, l: Math.max(0, Math.min(1, faint.l + step)) };
  if (moreContrast) faint = muted;
  return { fg, strong, muted, faint };
}

function accentFor(accent: AccentSetting, mono: Lch, named: (base: Lch) => Lch, surfaces: Rgba[], toward: 'light' | 'dark'): Lch {
  return ensureContrast(accent === 'mono' ? mono : named(ACCENTS[accent]), surfaces, TEXT, toward);
}

/** `accent` at 12 % mixed into the pressed tint: the selected row's pill, as tokens.css writes it. */
const pill = (accent: Rgba, active: Rgba): Rgba => mix(accent, 0.12, active);
const css = (colour: Rgba): string => (colour[3] >= 0.999 ? toHex(colour) : withAlpha(colour, colour[3]));

function darkChrome(seed: Lch, accent: AccentSetting, moreContrast: boolean, attention: Exclude<AttentionSetting, 'auto'>): SchemeTokens {
  const h = seed.h;
  const c = Math.min(seed.c, 0.16);
  const L = [0.183, 0.218, 0.254, 0.294, 0.344, 0.411, 0.498, 0.649, 0.787, 0.938];
  const share = [0.34, 0.42, 0.54, 0.6, 0.64, 0.74, 0.72, 0.61, 0.44, 0.19];
  const g = L.map((l, i) => fromLch({ l, c: c * share[i]!, h }));
  const hover: Rgba = [255, 255, 255, 0.06];
  const active: Rgba = [255, 255, 255, 0.1];
  const surfaces: Surfaces = { g: g.slice(0, 5), hover, active };
  const text = textTiers({ fg: { l: 0.938, c: c * 0.19, h }, strong: { l: 1, c: 0, h }, muted: { l: 0.782, c: c * 0.44, h }, faint: { l: 0.686, c: c * 0.52, h } }, surfaces, 'light', moreContrast);
  const base = g.slice(0, 3);
  const acc = fromLch(accentFor(accent, { l: 0.808, c: Math.min(c * 1.08, 0.12), h }, (a) => a, base, 'light'));
  const line = fromLch({ l: 0.78, c: c * 0.72, h });
  const waits = attentionFor(attention, acc, 'dark', base, g[0]!);
  const tokens: SchemeTokens = {};
  g.forEach((colour, i) => (tokens[`--g${i}`] = toHex(colour)));
  tokens['--g10'] = '#ffffff';
  return {
    ...tokens,
    '--bg-hover': css(hover),
    '--bg-active': css(active),
    '--border': withAlpha(line, moreContrast ? 0.3 : 0.14),
    '--border-strong': withAlpha(line, moreContrast ? 0.5 : 0.3),
    '--fg': toHex(fromLch(text.fg)),
    '--fg-strong': toHex(fromLch(text.strong)),
    '--fg-muted': toHex(fromLch(text.muted)),
    '--fg-faint': toHex(fromLch(text.faint)),
    '--invert-bg': toHex(fromLch({ l: 0.953, c: c * 0.19, h })),
    '--invert-fg': toHex(g[0]!),
    '--shadow': `0 24px 80px rgba(0, 0, 0, 0.6), 0 0 0 1px ${toHex(g[4]!)}`,
    '--shadow-soft': '0 6px 24px rgba(0, 0, 0, 0.45)',
    '--scrim': withAlpha(fromLch({ l: 0.12, c: c * 0.3, h }), 0.5),
    '--attention': waits.mark,
    '--attention-ink': waits.ink,
    '--accent': toHex(acc),
    '--active-pill': css(pill(acc, active)),
  };
}

/** A chrome in the seed's colour with white text: as light as white text allows, or as dark as the seed. */
function vividChrome(seed: Lch, accent: AccentSetting, moreContrast: boolean, attention: Exclude<AttentionSetting, 'auto'>): SchemeTokens {
  const h = seed.h;
  const c = Math.min(seed.c, 0.15);
  // The lightest sidebar on which white still has 7:1 (Sunny's own figure).
  let low = 0.2;
  let high = 0.7;
  for (let i = 0; i < 20; i += 1) {
    const middle = (low + high) / 2;
    if (contrast(WHITE, fromLch({ l: middle, c, h })) >= 7.05) low = middle;
    else high = middle;
  }
  const l1 = Math.min(low, Math.max(seed.l, 0.3));
  const g = [l1 - 0.02, l1, l1 - 0.032, l1 - 0.062, l1 - 0.088].map((l) => fromLch({ l: Math.max(0.12, l), c, h }));
  const lines = [0.649, 0.733, 0.819, 0.894, 0.962].map((l, i) => fromLch({ l, c: c * [0.83, 0.67, 0.47, 0.29, 0.12][i]!, h }));
  const deep = fromLch({ l: Math.min(0.235, l1 - 0.12), c: c * 0.69, h });
  const hover: Rgba = [deep[0], deep[1], deep[2], 0.18];
  const active: Rgba = [deep[0], deep[1], deep[2], 0.3];
  const surfaces: Surfaces = { g, hover, active };
  const text = textTiers({ fg: { l: 0.972, c: c * 0.09, h }, strong: { l: 1, c: 0, h }, muted: { l: 0.916, c: c * 0.23, h }, faint: { l: 0.866, c: c * 0.37, h } }, surfaces, 'light', moreContrast, 6);
  const base = g.slice(0, 3);
  const acc = fromLch(accentFor(accent, { l: 1, c: 0, h }, (a) => ({ l: 0.88, c: a.c * 0.6, h: a.h }), base, 'light'));
  const inkOnWhite = fromLch(ensureContrast({ l: 0.37, c: c * 0.68, h }, [WHITE], TEXT, 'dark'));
  const waits = attentionFor(attention, acc, 'vivid', base, inkOnWhite);
  const tokens: SchemeTokens = {};
  [...g, ...lines].forEach((colour, i) => (tokens[`--g${i}`] = toHex(colour)));
  tokens['--g10'] = '#ffffff';
  return {
    ...tokens,
    '--bg-hover': css(hover),
    '--bg-active': css(active),
    '--border': `rgba(255, 255, 255, ${moreContrast ? 0.34 : 0.18})`,
    '--border-strong': `rgba(255, 255, 255, ${moreContrast ? 0.55 : 0.34})`,
    '--fg': toHex(fromLch(text.fg)),
    '--fg-strong': toHex(fromLch(text.strong)),
    '--fg-muted': toHex(fromLch(text.muted)),
    '--fg-faint': toHex(fromLch(text.faint)),
    '--invert-bg': '#ffffff',
    '--invert-fg': toHex(inkOnWhite),
    '--shadow': `0 24px 80px ${withAlpha(deep, 0.45)}, 0 0 0 1px ${toHex(g[4]!)}`,
    '--shadow-soft': `0 6px 24px ${withAlpha(deep, 0.3)}`,
    '--scrim': withAlpha(deep, 0.45),
    '--attention': waits.mark,
    '--attention-ink': waits.ink,
    '--accent': toHex(acc),
    '--active-pill': 'rgba(255, 255, 255, 0.14)',
  };
}

/** Ink and what is made of ink, for light surfaces: a pale chrome, or paper. */
function inkTokens(g: Rgba[], h: number, seedChroma: number, accent: AccentSetting, moreContrast: boolean, attention: Exclude<AttentionSetting, 'auto'>): SchemeTokens {
  // A grey main colour has no hue to lend: its ink stays grey.
  const c = seedChroma === 0 ? 0 : Math.max(0.012, Math.min(seedChroma * 0.6, 0.05));
  const ink = fromLch({ l: 0.31, c, h });
  const hover: Rgba = [ink[0], ink[1], ink[2], 0.06];
  const active: Rgba = [ink[0], ink[1], ink[2], 0.1];
  const text = textTiers({ fg: { l: 0.31, c, h }, strong: { l: 0.225, c: c * 0.7, h }, muted: { l: 0.456, c: c * 0.75, h }, faint: { l: 0.499, c: c * 0.75, h } }, { g, hover, active }, 'dark', moreContrast);
  const base = g.slice(0, 3);
  const acc = fromLch(accentFor(accent, { l: 0.424, c: seedChroma === 0 ? 0 : Math.min(Math.max(seedChroma, 0.02) * 0.9, 0.1), h }, (a) => ({ l: 0.5, c: a.c, h: a.h }), base, 'dark'));
  const fg = fromLch(text.fg);
  const waits = attentionFor(attention, acc, 'ink', base, WHITE);
  return {
    '--g7': toHex(fromLch({ l: 0.597, c: c * 0.4, h })),
    '--g8': toHex(fromLch({ l: 0.466, c: c * 0.5, h })),
    '--g9': toHex(fg),
    '--g10': toHex(fromLch(text.strong)),
    '--bg-hover': css(hover),
    '--bg-active': css(active),
    '--border': withAlpha(ink, moreContrast ? 0.24 : 0.1),
    '--border-strong': withAlpha(ink, moreContrast ? 0.4 : 0.22),
    '--fg': toHex(fg),
    '--fg-strong': toHex(fromLch(text.strong)),
    '--fg-muted': toHex(fromLch(text.muted)),
    '--fg-faint': toHex(fromLch(text.faint)),
    '--invert-bg': toHex(fg),
    '--invert-fg': '#ffffff',
    '--attention': waits.mark,
    '--attention-ink': waits.ink,
    '--accent': toHex(acc),
    '--active-pill': css(pill(acc, active)),
  };
}

/** A chrome in a pale colour with ink on it. */
function paleChrome(seed: Lch, accent: AccentSetting, moreContrast: boolean, attention: Exclude<AttentionSetting, 'auto'>): SchemeTokens {
  const h = seed.h;
  const c = Math.min(seed.c, 0.08);
  const l1 = Math.max(0.86, Math.min(seed.l, 0.95));
  const g = [l1 - 0.018, l1, l1 - 0.03, l1 - 0.06, l1 - 0.1].map((l) => fromLch({ l, c, h }));
  const ink = inkTokens(g, h, seed.c, accent, moreContrast, attention);
  const tokens: SchemeTokens = {};
  g.forEach((colour, i) => (tokens[`--g${i}`] = toHex(colour)));
  tokens['--g5'] = toHex(fromLch({ l: l1 - 0.16, c: c * 0.9, h }));
  tokens['--g6'] = toHex(fromLch({ l: l1 - 0.27, c: c * 0.7, h }));
  const deep = parseColour(ink['--fg']!);
  return {
    ...tokens,
    ...ink,
    '--shadow': `0 24px 80px ${withAlpha(deep, 0.18)}, 0 0 0 1px ${toHex(g[4]!)}`,
    '--shadow-soft': `0 6px 24px ${withAlpha(deep, 0.12)}`,
    '--scrim': withAlpha(deep, 0.3),
  };
}

/** Sunny's paper: the content surfaces stay neutral whatever the seed; their ink takes its hue. */
const PAPER = ['#ffffff', '#f7f5f1', '#efece6', '#e6e2db', '#d9d4cb'].map(parseColour);

/**
 * The scheme for a main colour. `seed` is '#rrggbb'; anything else gives null (the caller then
 * leaves the stylesheet's own palette in place).
 */
export function buildScheme(seedColour: string | null | undefined, mode: SchemeMode, accent: AccentSetting = 'mono', moreContrast = false, attentionSetting: AttentionSetting = 'auto', destroy: DestroySetting = 'auto'): Scheme | null {
  const hex = hexColour(seedColour);
  if (!hex) return null;
  const seed = toLch(parseColour(hex));
  // A grey has no hue worth keeping: its small leftover would tint the whole scheme.
  if (seed.c < 0.008) seed.c = 0;
  const attention = attentionOf(attentionSetting, hex, accent);
  if (mode === 'dark') {
    const chrome = { ...darkChrome(seed, accent, moreContrast, attention), ...destroyFor(destroy, mode) };
    return { mode, ink: 'light', chrome, paper: null, window: chrome['--g0']!, tint: tintOf(seed, mode) };
  }
  const pale = seed.l >= PALE_FROM;
  const chrome = { ...(pale ? paleChrome(seed, accent, moreContrast, attention) : vividChrome(seed, accent, moreContrast, attention)), ...destroyFor(destroy, mode) };
  return { mode, ink: pale ? 'dark' : 'light', chrome, paper: inkTokens(PAPER, seed.h, Math.min(seed.c, REFERENCE_CHROMA), accent, moreContrast, attention), window: chrome['--g1']!, tint: tintOf(seed, mode) };
}

/** The surfaces of the stylesheet's own palettes that a mark stands on (styles/tokens.css; tests/scheme.test.ts holds them to it). */
export const BUILTIN_GROUNDS = {
  midnight: { base: ['#001b25', '#002431', '#002e3c'], deep: '#001b25' },
  // Sunny's chrome is pale and carries ink: `deep` is that ink.
  sunny: { base: ['#f2c79b', '#f5d2ab', '#f6e7cf'], deep: '#123541' },
} as const;

/** The accents of the stylesheet's own palettes: Midnight, Sunny's chrome, Sunny's paper (styles/tokens.css; tests/scheme.test.ts holds them to it). */
export const BUILTIN_ACCENTS: Record<'midnight' | 'sunny' | 'paper', Record<AccentSetting, string>> = {
  midnight: { mono: '#7fc8c8', blue: '#8fb3ff', violet: '#b48cf2', green: '#7ed3a0', amber: '#f0b35b', rose: '#f0829e' },
  // On sand an accent is an ink: each hue as dark as its 4.5:1 there asks.
  sunny: { mono: '#0a576b', blue: '#375599', violet: '#6b42a1', green: '#00653a', amber: '#794f00', rose: '#983352' },
  paper: { mono: '#0a576b', blue: '#3b6fe0', violet: '#7c4ddb', green: '#2f9e63', amber: '#c7780c', rose: '#d6336c' },
};

/**
 * The same choice for the stylesheet's own palettes (no main colour): the properties to write
 * on the root. Null for amber, which is what the stylesheet says. A mark that follows the
 * accent takes the accent each surface has, moved only as far as the floors ask (some paper
 * accents are too light for a mark on raised paper).
 */
export function builtinAttention(attentionSetting: AttentionSetting, mode: SchemeMode, accent: AccentSetting = 'mono'): Record<string, string> | null {
  const attention = attentionOf(attentionSetting, null, accent);
  if (attention === 'amber') return null;
  const dark = mode === 'dark';
  const ground = dark ? BUILTIN_GROUNDS.midnight : BUILTIN_GROUNDS.sunny;
  const chrome = attentionFor(attention, parseColour(BUILTIN_ACCENTS[dark ? 'midnight' : 'sunny'][accent]), dark ? 'dark' : 'ink', ground.base.map(parseColour), parseColour(ground.deep));
  const out: Record<string, string> = { '--attention': chrome.mark, '--attention-ink': chrome.ink };
  // On paper what is written on a mark is white, as the stylesheet has it.
  if (!dark) out['--paper-attention'] = attentionFor(attention, parseColour(BUILTIN_ACCENTS.paper[accent]), 'ink', PAPER.slice(0, 3), WHITE).mark;
  return out;
}

/**
 * The scheme as CSS custom properties for the root element: the chrome's tokens under their own
 * names, the paper's as `--paper-…` (styles/tokens.css reads those on the content surfaces), and
 * `--chrome-scheme` for `color-scheme`.
 */
export function schemeProperties(scheme: Scheme): Record<string, string> {
  const out: Record<string, string> = { ...scheme.chrome, '--chrome-scheme': scheme.ink === 'light' ? 'dark' : 'light' };
  if (scheme.paper) for (const [token, value] of Object.entries(scheme.paper)) out[`--paper-${token.slice(2)}`] = value;
  if (scheme.tint) {
    out['--tint-h'] = String(scheme.tint.h);
    out['--tint-c'] = String(scheme.tint.c);
  }
  // A grey dyes nothing, and says so: the stylesheet has a dye of its own for the glasses of the built-in palettes.
  else out['--tint-c'] = '0';
  return out;
}

/** What a sample of a colour shows: a ground, the three tiers of words on it, and the accent. */
export interface ColourLook {
  surface: string;
  fg: string;
  muted: string;
  faint: string;
  accent: string;
}

/**
 * The built-in palettes, as styles/tokens.css and styles/material.css give them while no colour is chosen: the
 * sidebar's colour, the chrome's inks by night, paper's by day, and the dye of the glass.
 */
const BUILT_IN_GLASS = {
  dark: { g1: '#002431', fg: '#f5e9d5', muted: '#cbbba5', faint: '#ae9d87', accent: '#7fc8c8', tint: { h: 224, c: 0.044 } },
  light: { g1: '#f5d2ab', fg: '#091f27', muted: '#3e5c68', faint: '#496874', accent: '#0a576b', tint: { h: 67, c: 0.06 } },
} as const;

/**
 * styles/material.css's --dye(): a surface near black is lifted, and takes at least the tint's chroma, in its hue. What
 * the screen cannot show is clipped, as the browser does with the stylesheet's colour.
 */
function dye(colour: Rgba, tint: { h: number; c: number } | null): Rgba {
  const lch = toLch(colour);
  if (!tint) return colour;
  return fromLch({ l: lch.l + tint.c * 7 * Math.max(0, 0.4 - lch.l), c: Math.max(lch.c, tint.c), h: tint.h }, true);
}

/** `color-mix(in oklab, a share, b)`. */
function mixOklab(a: Rgba, share: number, b: Rgba): Rgba {
  const [p, q] = [toLch(a), toLch(b)];
  const lab = (x: Lch): [number, number, number] => [x.l, x.c * Math.cos((x.h * Math.PI) / 180), x.c * Math.sin((x.h * Math.PI) / 180)];
  const [m, n] = [lab(p), lab(q)];
  const [l, A, B] = [0, 1, 2].map((i) => m[i]! * share + n[i]! * (1 - share)) as [number, number, number];
  return fromLch({ l, c: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 }, true);
}

/**
 * The glass a colour gives where it is densest, as styles/material.css works it out: its ground (--mat-solid: by night
 * the sidebar's colour deepened, by day a pale tone of it, both dyed) and the sidebar's three tiers of words on it with
 * nothing let through (by night the chrome's inks, by day paper's). For Settings' sample of a colour: the stylesheet is
 * the rule, and e2e/material.spec.ts holds the two together. A null scheme is the built-in palette.
 */
export function glassLook(scheme: Scheme | null, mode: SchemeMode): ColourLook {
  const night = mode === 'dark';
  const own = BUILT_IN_GLASS[mode];
  const g1 = parseColour(scheme?.chrome['--g1'] ?? own.g1);
  const tint = scheme ? scheme.tint : own.tint;
  const surface = night ? dye(mix(g1, 0.74, [0, 0, 0, 1]), tint) : dye(mixOklab(g1, 0.22, parseColour('#f1f3f6')), tint);
  const inks = night ? scheme?.chrome : (scheme?.paper ?? undefined);
  const fg = parseColour(inks?.[night ? '--fg' : '--fg-strong'] ?? own.fg);
  const muted = parseColour(inks?.['--fg-muted'] ?? own.muted);
  const faint = parseColour(inks?.['--fg-faint'] ?? own.faint);
  return {
    surface: toHex(surface),
    fg: toHex(fg),
    muted: toHex(mix(muted, night ? 0.62 : 0.7, fg)),
    faint: toHex(mix(faint, night ? 0.42 : 0.6, fg)),
    accent: inks?.['--accent'] ?? own.accent,
  };
}

/** Every property `schemeProperties` may set, to take a scheme off again. */
export const SCHEME_PROPERTIES: readonly string[] = (() => {
  const names = new Set<string>();
  for (const mode of ['dark', 'light'] as const) for (const seed of ['#3a5a8c', '#f4e3c8']) for (const name of Object.keys(schemeProperties(buildScheme(seed, mode)!))) names.add(name);
  return [...names];
})();

export interface SchemePreset {
  id: string;
  name: string;
  seed: string;
}

/**
 * The palette offered in Settings and for spaces. The first rows are colours for a chrome with
 * white text in light mode; the last row is pale: a light chrome with ink. In dark mode both
 * tint the deep surfaces, the pale ones more gently.
 *
 * Ten of them are the colours of the app's own tone: Cerulean and Cinnamon
 * among the strong ones, Shell to Powder and Linen among the pale. The others reach where that
 * tone does not (violets, greens, greys). A colour is offered only where it gives a chrome of
 * its own: the tone's fawn, apricot and terracotta would all give Sand's or Shell's, its aqua
 * Seafoam's, its teal Cerulean's.
 */
export const SCHEME_PRESETS: readonly SchemePreset[] = [
  { id: 'cerulean', name: 'Cerulean', seed: '#2e6e84' },
  { id: 'indigo', name: 'Indigo', seed: '#4a55a8' },
  { id: 'violet', name: 'Violet', seed: '#7450a8' },
  { id: 'plum', name: 'Plum', seed: '#94487f' },
  { id: 'rose', name: 'Rose', seed: '#a8475e' },
  { id: 'cinnamon', name: 'Cinnamon', seed: '#c46a4a' },
  { id: 'bronze', name: 'Bronze', seed: '#8a6a2a' },
  { id: 'olive', name: 'Olive', seed: '#6b7a34' },
  { id: 'forest', name: 'Forest', seed: '#3a7a52' },
  { id: 'teal', name: 'Teal', seed: '#237a7a' },
  { id: 'slate', name: 'Slate', seed: '#56606e' },
  { id: 'graphite', name: 'Graphite', seed: '#555555' },
  { id: 'blossom', name: 'Blossom', seed: '#f6dbe1' },
  { id: 'shell', name: 'Shell', seed: '#f3b79a' },
  { id: 'sand', name: 'Sand', seed: '#f2c79b' },
  { id: 'champagne', name: 'Champagne', seed: '#f6e7cf' },
  { id: 'saffron', name: 'Saffron', seed: '#f4d35e' },
  { id: 'mint', name: 'Mint', seed: '#9ed9c3' },
  { id: 'seafoam', name: 'Seafoam', seed: '#7fc8c8' },
  { id: 'powder', name: 'Powder', seed: '#b9e3e6' },
  { id: 'lavender', name: 'Lavender', seed: '#e3def6' },
  { id: 'linen', name: 'Linen', seed: '#f7f1e1' },
];
