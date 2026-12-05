// The contrast floor, held at the source: every text tier against every surface it is allowed on,
// for the three palettes of styles/tokens.css, and every terminal colour against its background.
// The whole-interface check is scripts/contrast.mjs; this one runs in milliseconds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrast, parseColour } from '../src/shared/colour.ts';
import { policyFindings, tokenResolver } from '../src/shared/contrast-policy.ts';
import { buildScheme, SCHEME_PRESETS } from '../src/shared/scheme.ts';
import { TERM_PALETTES, terminalTheme, type TermTheme } from '../src/shared/term-theme.ts';

type Tokens = Record<string, string>;

const css = readFileSync(new URL('../src/renderer/styles/tokens.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The text between the braces that open after `start`. */
function body(source: string, start: string): string {
  const at = source.indexOf(start);
  assert.notEqual(at, -1, `tokens.css has no "${start}" block`);
  const open = source.indexOf('{', at);
  let depth = 1;
  let i = open + 1;
  for (; depth > 0; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') depth--;
  }
  return source.slice(open + 1, i - 1);
}

/** Custom properties declared directly in a block (nested rules ignored). */
function declarations(block: string): Tokens {
  let flat = '';
  let depth = 0;
  for (const ch of block) {
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    else if (depth === 0) flat += ch;
  }
  const out: Tokens = {};
  for (const m of flat.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

const light = body(css, '@media (prefers-color-scheme: light)');
const midnight = declarations(body(css, ':root {'));
const sunny = { ...midnight, ...declarations(body(light, ':root {')) };
// The paper block: its selectors begin with the pane's body.
const paper = { ...sunny, ...declarations(body(light, '.pane-body,')) };

const AA = 4.5;

for (const [name, tokens] of [['Midnight', midnight], ['Sunny chrome', sunny], ['Sunny paper', paper]] as const) {
  test(`${name}: every text reads wherever the policy lets it stand`, () => {
    // The table itself is shared/contrast-policy.ts: text tiers on resting, hovered, raised and
    // pressed surfaces, the attention mark (3:1), the selection and inverted pills.
    const findings = policyFindings(tokenResolver(tokens)).map((f) => `${name}: ${f.text} on ${f.surface} is ${f.ratio.toFixed(2)}:1, needs ${f.need}`);
    assert.deepEqual(findings, []);
  });
}

for (const dark of [true, false]) {
  for (const palette of TERM_PALETTES) {
    test(`terminal ${palette} palette on the ${dark ? 'dark' : 'light'} base`, () => {
      const theme = terminalTheme(palette, dark);
      const background = parseColour(theme.background);
      const skip = new Set(['background', 'cursorAccent', 'selectionBackground', 'selectionInactiveBackground']);
      // ANSI black is the dark base's own colour by convention; nothing prints it on the default background.
      if (dark) skip.add('black');
      for (const key of Object.keys(theme) as Array<keyof TermTheme>) {
        if (skip.has(key)) continue;
        const ratio = contrast(parseColour(theme[key]), background);
        assert.ok(ratio >= AA, `${key} ${theme[key]} on ${theme.background} is ${ratio.toFixed(2)}:1`);
      }
    });
  }
}

test('terminal palettes keep 4.5:1 on the base of every colour scheme of the palette', () => {
  for (const preset of SCHEME_PRESETS) {
    for (const dark of [true, false]) {
      const scheme = buildScheme(preset.seed, dark ? 'dark' : 'light')!;
      const on = scheme.paper ? { background: '#ffffff', foreground: scheme.paper['--fg']! } : { background: scheme.chrome['--g0']!, foreground: scheme.chrome['--fg']! };
      for (const palette of TERM_PALETTES) {
        const theme = terminalTheme(palette, dark, on);
        const skip = new Set(['background', 'cursorAccent', 'selectionBackground', 'selectionInactiveBackground']);
        if (dark) skip.add('black');
        for (const key of Object.keys(theme) as Array<keyof TermTheme>) {
          if (skip.has(key)) continue;
          const ratio = contrast(parseColour(theme[key]), parseColour(theme.background));
          assert.ok(ratio >= AA, `${preset.name} ${dark ? 'dark' : 'light'} ${palette}: ${key} ${theme[key]} on ${theme.background} is ${ratio.toFixed(2)}:1`);
        }
      }
    }
  }
});
