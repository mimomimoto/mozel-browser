// shared/scheme.ts: one colour gives the whole chrome its look, by day and by night. The point of the tests is the
// promise made to the user: whatever colour they pick, every text of the chrome and of the content surfaces meets the
// same contrast floor as the hand-made palettes (shared/contrast-policy.ts).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { contrast, fromLch, parseColour, toHex, toLch } from '../src/shared/colour.ts';
import { policyFindings, tokenResolver } from './helpers/contrast-policy.ts';
import { attentionHue, buildScheme, COLOUR_THEMES, glassLook, keptColour, schemeProperties, SCHEME_PROPERTIES, SHORE_GLASS, themeFace, themeFor, type Scheme } from '../src/shared/scheme.ts';

const MODES = ['dark', 'light'] as const;
const tokens = readFileSync(new URL('../src/renderer/styles/tokens.css', import.meta.url), 'utf8');

/** Every hue in steps of 15 degrees, from grey to as much colour as the screen has, from near black to near white. */
function sweep(): string[] {
  const seeds: string[] = [];
  for (let h = 0; h < 360; h += 15) for (const c of [0, 0.03, 0.09, 0.16, 0.3]) for (const l of [0.2, 0.35, 0.47, 0.6, 0.7, 0.74, 0.85, 0.95]) seeds.push(toHex(fromLch({ l, c, h })));
  return [...new Set([...seeds, '#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff'])];
}

/** How far apart two hues are on the wheel. */
const apart = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);

function failures(scheme: Scheme): string[] {
  const out = policyFindings(tokenResolver(scheme.chrome)).map((f) => `chrome: ${f.text} on ${f.surface} is ${f.ratio.toFixed(2)}:1, needs ${f.need}`);
  if (scheme.paper) out.push(...policyFindings(tokenResolver(scheme.paper)).map((f) => `paper: ${f.text} on ${f.surface} is ${f.ratio.toFixed(2)}:1, needs ${f.need}`));
  return out;
}

test('every theme meets the contrast floor, by night and by day, and with more contrast asked for', () => {
  for (const theme of COLOUR_THEMES) for (const mode of MODES) for (const more of [false, true]) assert.deepEqual(failures(buildScheme(theme.seed, mode, more)!), [], `${theme.name}, ${mode}${more ? ', more contrast' : ''}`);
});

test('so does any colour at all: every hue, grey to vivid, near black to near white', () => {
  const seeds = sweep();
  assert.ok(seeds.length > 500, `${seeds.length} seeds`);
  for (const seed of seeds) for (const mode of MODES) for (const more of [false, true]) assert.deepEqual(failures(buildScheme(seed, mode, more)!), [], `${seed}, ${mode}${more ? ', more contrast' : ''}`);
});

test('the text tiers keep their order, and the body text is far above the floor', () => {
  for (const seed of [...COLOUR_THEMES.map((theme) => theme.seed), ...sweep()]) {
    for (const mode of MODES) {
      const { chrome } = buildScheme(seed, mode)!;
      const on = (token: string): number => contrast(parseColour(chrome[token]!), parseColour(chrome['--g1']!));
      assert.ok(on('--fg') >= 7, `${seed} ${mode}: --fg ${on('--fg').toFixed(2)}`);
      assert.ok(on('--fg-strong') >= on('--fg') - 0.01, `${seed} ${mode}: strong below fg`);
      assert.ok(on('--fg') >= on('--fg-muted') && on('--fg-muted') >= on('--fg-faint'), `${seed} ${mode}: ${on('--fg').toFixed(2)} / ${on('--fg-muted').toFixed(2)} / ${on('--fg-faint').toFixed(2)}`);
    }
  }
});

test('by night the window is deep with light words, by day pale with ink, whatever the colour: a ground says its hue quietly and the accent carries it', () => {
  for (const seed of [...COLOUR_THEMES.map((theme) => theme.seed), ...sweep()]) {
    const night = buildScheme(seed, 'dark')!;
    const day = buildScheme(seed, 'light')!;
    const of = (scheme: Scheme, token: string) => toLch(parseColour(scheme.chrome[token]!));
    assert.equal(night.ink, 'light');
    assert.equal(day.ink, 'dark');
    assert.ok(of(night, '--glass').l < 0.28, `${seed}: ${of(night, '--glass').l}`);
    assert.ok(of(day, '--glass').l > 0.93, `${seed}: ${of(day, '--glass').l}`);
    assert.ok(of(night, '--glass').c <= 0.058 && of(day, '--glass').c <= 0.045, `${seed}: ${of(night, '--glass').c} ${of(day, '--glass').c}`);
    // The accent has more colour than what it stands on, unless the theme has none at all.
    if (of(night, '--accent').c > 0.01) assert.ok(of(night, '--accent').c > of(night, '--glass').c - 0.002, `${seed}: ${of(night, '--accent').c}`);
  }
});

test('the themes stand apart from each other: no two are the same ground and the same accent', () => {
  assert.equal(new Set(COLOUR_THEMES.map((theme) => theme.id)).size, COLOUR_THEMES.length);
  assert.equal(new Set(COLOUR_THEMES.map((theme) => theme.seed)).size, COLOUR_THEMES.length);
  const far = (a: string, b: string): number => {
    const [p, q] = [toLch(parseColour(a)), toLch(parseColour(b))];
    const xy = (x: typeof p): [number, number] => [x.c * Math.cos((x.h * Math.PI) / 180), x.c * Math.sin((x.h * Math.PI) / 180)];
    return Math.hypot(p.l - q.l, xy(p)[0] - xy(q)[0], xy(p)[1] - xy(q)[1]);
  };
  const faces = [null, ...COLOUR_THEMES].map((theme) => ({ name: theme?.name ?? 'Shore', ...themeFace(theme) }));
  for (const [i, a] of faces.entries()) for (const b of faces.slice(i + 1)) assert.ok(far(a.accent, b.accent) + far(a.night, b.night) > 0.05, `${a.name} and ${b.name}: ${(far(a.accent, b.accent) + far(a.night, b.night)).toFixed(3)}`);
});

test('a colour of the user’s own gives a theme of its hue; a grey gives one without colour', () => {
  for (const seed of sweep()) {
    const of = toLch(parseColour(seed));
    const theme = themeFor(seed)!;
    assert.equal(theme.seed, seed);
    if (of.c < 0.02) {
      assert.equal(theme.night.accent.c, 0, seed);
      continue;
    }
    for (const tone of [theme.night, theme.day]) for (const colour of [tone.ground, tone.accent]) assert.ok(apart(colour.h, of.h) < 0.1, `${seed}: ${colour.h} for ${of.h}`);
  }
});

test('what is not a colour gives no scheme; everything a scheme sets is on the list that takes it off again', () => {
  for (const bad of [null, undefined, '', 'blue', '#12', '#12345g', 'rgb(1,2,3)']) assert.equal(buildScheme(bad, 'dark'), null);
  const day = schemeProperties(buildScheme('#5b55a6', 'light')!);
  assert.ok(day['--g1'] && day['--glass'] && day['--paper-fg'] && day['--paper-accent'] && day['--paper-g2']);
  const night = schemeProperties(buildScheme('#5b55a6', 'dark')!);
  assert.equal(night['--paper-fg'], undefined);
  for (const name of [...Object.keys(day), ...Object.keys(night)]) assert.ok(SCHEME_PROPERTIES.includes(name), name);
  for (const [name, value] of Object.entries({ ...night, ...day })) assert.match(value, /^(#[0-9a-f]{6}|rgba\(|0 )/, name);
});

test('a colour kept from the palette before becomes the theme that took its place; any other stays as it is', () => {
  assert.equal(keptColour('#4a55a8'), COLOUR_THEMES.find((theme) => theme.id === 'dusk')!.seed);
  assert.equal(keptColour('#94487F'), COLOUR_THEMES.find((theme) => theme.id === 'fig')!.seed);
  // What was the app's own teal and sand under other names is Shore.
  for (const was of ['#2e6e84', '#237a7a', '#f2c79b', '#7fc8c8']) assert.equal(keptColour(was), null, was);
  assert.equal(keptColour('#123456'), '#123456');
  for (const theme of COLOUR_THEMES) assert.equal(keptColour(theme.seed), theme.seed, theme.name);
  for (const bad of [null, undefined, 3, 'teal', '#12']) assert.equal(keptColour(bad), null);
});

// ----- the colour of what waits for the user --------------------------------

test('what waits is yellow, unless the accent is near it: then a hue that stands apart from it', () => {
  const HUES = { yellow: '#f4d35e', red: '#f47c6c', blue: '#8fb3ff', green: '#7ed3a0', violet: '#b48cf2' } as const;
  assert.ok(tokens.includes(`--attention: ${HUES.yellow}`), 'the stylesheet’s own');
  for (const theme of COLOUR_THEMES) {
    const picked = attentionHue(theme);
    const hue = toLch(parseColour(HUES[picked])).h;
    // (40 degrees where a theme says its own word: seen side by side they are two colours.)
    for (const accent of [theme.night.accent, theme.day.accent]) if (accent.c >= 0.03) assert.ok(apart(hue, accent.h) >= 40, `${theme.name}: ${picked} is ${apart(hue, accent.h).toFixed(0)} degrees from the accent`);
    if (picked !== 'yellow') assert.ok(apart(toLch(parseColour(buildScheme(theme.seed, 'dark')!.chrome['--attention']!)).h, hue) < 12, `${theme.name}: the mark is ${picked}`);
  }
  assert.equal(attentionHue(themeFor('#2f74b5')!), 'yellow');
  assert.notEqual(attentionHue(themeFor('#e0b020')!), 'yellow');
});

test('what cannot be undone keeps its words readable on its button and its hover, in the stylesheet’s own red, in every theme', () => {
  for (const { name, seed } of [...COLOUR_THEMES, { name: 'grey', seed: '#808080' }]) {
    for (const mode of MODES) {
      const { chrome } = buildScheme(seed, mode)!;
      const names = ['--destroy-bg', '--destroy-hover', '--destroy-ink'].map((token) => chrome[token]!);
      const [bg, hover, ink] = names.map(parseColour);
      assert.ok(contrast(ink!, bg!) >= 4.5, `${name} ${mode}: ${contrast(ink!, bg!).toFixed(2)} on the button`);
      assert.ok(contrast(ink!, hover!) >= 4.5, `${name} ${mode}: ${contrast(ink!, hover!).toFixed(2)} on its hover`);
      for (const value of names) assert.ok(tokens.includes(value), `${value} is the stylesheet's`);
    }
  }
});

// ----- the glass ---------------------------------------------------------------

test('the glass a colour gives: every tier of words keeps 4.5 : 1 on it where it is densest, for every theme and Shore, by night and by day', () => {
  // What is written of Shore's glass and inks here is the stylesheet's.
  for (const mode of MODES) for (const value of Object.values(SHORE_GLASS[mode])) assert.ok(tokens.includes(value), `${mode}: ${value} is in tokens.css`);
  for (const mode of MODES) {
    for (const seed of [null, ...COLOUR_THEMES.map((theme) => theme.seed)]) {
      const look = glassLook(buildScheme(seed, mode), mode);
      const [fg, muted, faint] = (['fg', 'muted', 'faint'] as const).map((tier) => contrast(parseColour(look[tier]), parseColour(look.surface)));
      for (const ratio of [fg!, muted!, faint!]) assert.ok(ratio >= 4.5, `${mode} ${seed ?? 'Shore'}: ${ratio.toFixed(2)}`);
      // The tiers stay tiers: the quieter a word, the closer it comes to the ground.
      assert.ok(fg! >= muted! && muted! >= faint!, `${mode} ${seed ?? 'Shore'}: ${fg} ${muted} ${faint}`);
    }
  }
});
