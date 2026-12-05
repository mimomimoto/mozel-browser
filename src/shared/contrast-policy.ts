// The contrast floor of the interface, as one table: which text may stand on which surface, and
// with what ratio (WCAG 2). tests/contrast.test.ts holds the hand-made palettes of tokens.css to
// it, tests/scheme.test.ts every generated colour scheme, and shared/scheme.ts builds schemes to
// meet it.

import { contrast, mix, over, parseColour, type Rgba } from './colour.ts';

export const TEXT_RATIO = 4.5;
/** Marks that are never text (the attention dot). */
export const MARK_RATIO = 3;

export interface PolicyFinding {
  text: string;
  surface: string;
  ratio: number;
  need: number;
}

/**
 * Every pairing of the policy that falls short. `get` resolves a token (`--fg`) to its colour;
 * tints (`--bg-hover`, `--bg-active`, `--active-pill`) may be transparent and are composited
 * over the surfaces they lie on.
 */
export function policyFindings(get: (token: string) => Rgba): PolicyFinding[] {
  const findings: PolicyFinding[] = [];
  const base = ['--g0', '--g1', '--g2'];
  const check = (text: string, surface: string, colour: Rgba, need = TEXT_RATIO): void => {
    const ratio = contrast(get(text), colour);
    if (ratio < need) findings.push({ text, surface, ratio, need });
  };
  const tinted = (tint: string, surfaces: string[]): Array<[string, Rgba]> => surfaces.map((s) => [`${tint} over ${s}`, over(get(tint), get(s))]);

  // Every text tier reads on the resting surfaces and on their hover.
  for (const text of ['--fg-faint', '--fg-muted', '--fg', '--fg-strong', '--accent']) for (const s of base) check(text, s, get(s));
  for (const text of ['--fg-faint', '--fg-muted', '--fg', '--fg-strong']) for (const [name, colour] of tinted('--bg-hover', base)) check(text, name, colour);
  // Pressed and raised steps carry muted text and stronger.
  for (const text of ['--fg-muted', '--fg', '--fg-strong']) for (const s of ['--g3', '--g4']) check(text, s, get(s));
  for (const text of ['--fg', '--fg-strong']) for (const [name, colour] of tinted('--bg-active', base)) check(text, name, colour);
  // The attention mark stands out; it is never text. What is written on it (a count) is.
  for (const s of base) check('--attention', s, get(s), MARK_RATIO);
  check('--attention-ink', '--attention', get('--attention'));
  // Selection and inverted pills.
  for (const text of ['--fg', '--fg-strong']) for (const [name, colour] of tinted('--active-pill', ['--g1', '--g2'])) check(text, name, colour);
  const inverted = contrast(get('--invert-fg'), get('--invert-bg'));
  if (inverted < TEXT_RATIO) findings.push({ text: '--invert-fg', surface: '--invert-bg', ratio: inverted, need: TEXT_RATIO });
  return findings;
}

/**
 * Resolves the values of a token table as written in CSS: `#hex`, `rgb()`, `rgba()`,
 * `var(--other)`, `var(--other, fallback)` and `color-mix(in srgb, a p%, b)`.
 */
export function tokenResolver(tokens: Readonly<Record<string, string>>): (token: string) => Rgba {
  const resolve = (value: string): Rgba => {
    const v = value.trim();
    const ref = /^var\((--[\w-]+)(?:\s*,\s*(.+))?\)$/.exec(v);
    if (ref) {
      const next = tokens[ref[1]!] ?? ref[2];
      if (next === undefined) throw new Error(`${ref[1]} is not defined`);
      return resolve(next);
    }
    const mixed = /^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%\s*,\s*(.+)\)$/.exec(v);
    if (mixed) return mix(resolve(mixed[1]!), Number(mixed[2]) / 100, resolve(mixed[3]!));
    return parseColour(v);
  };
  return (token) => {
    const value = tokens[token];
    if (value === undefined) throw new Error(`${token} is not defined`);
    return resolve(value);
  };
}
