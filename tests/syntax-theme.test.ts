// The colours of code (src/shared/syntax-theme.ts): every role clears 4.5:1 on every surface
// code stands on, in each palette, in the stylesheet's own schemes and in every generated one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrast, parseColour } from '../src/shared/colour.ts';
import { buildScheme, SCHEME_PRESETS } from '../src/shared/scheme.ts';
import { CODE_GROUNDS, MONO_SYNTAX, SYNTAX_ROLES, syntaxColours, syntaxProperty } from '../src/shared/syntax-theme.ts';
import { TERM_PALETTES, terminalTheme } from '../src/shared/term-theme.ts';

const AA = 4.5;
const css = readFileSync(new URL('../src/renderer/styles/tokens.css', import.meta.url), 'utf8');

test('the surfaces named here are the stylesheet\'s: --g1 to --g3 of Midnight and of Sunny\'s paper', () => {
  const light = css.slice(css.indexOf('@media (prefers-color-scheme: light)'));
  // The paper block: its selectors begin with the pane's body.
  const paper = light.slice(light.indexOf('.pane-body,'));
  CODE_GROUNDS.midnight.forEach((colour, i) => assert.match(css.slice(0, css.indexOf('@media (prefers-color-scheme: light)')), new RegExp(`--g${i + 1}: ${colour};`)));
  CODE_GROUNDS.paper.forEach((colour, i) => assert.match(paper, new RegExp(`--g${i + 1}: ${colour};`)));
});

for (const palette of TERM_PALETTES) {
  for (const dark of [true, false]) {
    test(`${palette} on ${dark ? 'Midnight' : 'paper'}: every role reads on the pane, the cursor's line and a marked word`, () => {
      const colours = syntaxColours(palette, dark);
      for (const role of SYNTAX_ROLES) {
        for (const ground of dark ? CODE_GROUNDS.midnight : CODE_GROUNDS.paper) {
          const ratio = contrast(parseColour(colours[role]), parseColour(ground));
          assert.ok(ratio >= AA, `${role} ${colours[role]} on ${ground} is ${ratio.toFixed(2)}:1`);
        }
      }
    });
  }
}

test('in a scheme made from a main colour the roles still read on its own dark surfaces', () => {
  for (const preset of SCHEME_PRESETS) {
    const scheme = buildScheme(preset.seed, 'dark')!;
    const grounds = ['--g1', '--g2', '--g3'].map((token) => scheme.chrome[token]!);
    for (const palette of TERM_PALETTES) {
      const colours = syntaxColours(palette, true, grounds);
      for (const role of SYNTAX_ROLES) {
        for (const ground of grounds) {
          const ratio = contrast(parseColour(colours[role]), parseColour(ground));
          assert.ok(ratio >= AA, `${preset.name} ${palette}: ${role} ${colours[role]} on ${ground} is ${ratio.toFixed(2)}:1`);
        }
      }
    }
    // In the light, content stands on the stylesheet's paper whatever the main colour.
    assert.ok(buildScheme(preset.seed, 'light')!.paper, `${preset.name} has paper in the light`);
  }
});

test('the colours are the terminal\'s: a role is moved only as far as its surfaces ask', () => {
  const theme = terminalTheme('muted', true);
  const colours = syntaxColours('muted', true);
  // On Midnight the terminal's bright colours clear the floor already: they are taken as they are.
  assert.equal(colours.keyword, theme.brightMagenta);
  assert.equal(colours.string, theme.brightGreen);
  assert.equal(colours.function, theme.brightBlue);
  assert.equal(colours.type, theme.brightCyan);
  // The same role has the same hue family in the light: a string is green in both.
  const lightColours = syntaxColours('muted', false);
  const [r, g, b] = parseColour(lightColours.string);
  assert.ok(g > r && g > b, `a string on paper is green: ${lightColours.string}`);
});

test('mono takes the text tiers of its surface, and the stylesheet says the same on the surfaces that show code', () => {
  for (const role of SYNTAX_ROLES) assert.match(MONO_SYNTAX[role], /^var\(--fg(-strong|-muted|-faint)?\)$/);
  assert.equal(syntaxProperty('keyword'), '--syn-keyword');
  const sheet = readFileSync(new URL('../src/renderer/styles/app.css', import.meta.url), 'utf8');
  const at = sheet.indexOf(":root[data-code='mono'] :is(.code-preview, .task-diff) {");
  assert.notEqual(at, -1, 'app.css has the rule for mono code');
  const block = sheet.slice(at, sheet.indexOf('}', at));
  const said = Object.fromEntries([...block.matchAll(/(--syn-[a-z]+):\s*(var\([^)]+\));/g)].map((match): [string, string] => [match[1]!, match[2]!]));
  assert.deepEqual(said, Object.fromEntries(SYNTAX_ROLES.map((role) => [syntaxProperty(role), MONO_SYNTAX[role]])));
});
