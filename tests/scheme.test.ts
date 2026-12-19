// shared/scheme.ts: a colour scheme from one main colour. The point of the tests is the promise
// made to the user: whatever colour they pick, every text of the chrome and of the content
// surfaces meets the same contrast floor as the hand-made palettes (shared/contrast-policy.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contrast, fromLch, parseColour, toHex, toLch } from '../src/shared/colour.ts';
import { policyFindings, tokenResolver } from '../src/shared/contrast-policy.ts';
import { readFileSync } from 'node:fs';
import { autoAttention, buildScheme, builtinAttention, builtinDestroy, BUILTIN_ACCENTS, BUILTIN_GROUNDS, glassLook, schemeProperties, SCHEME_PRESETS, SCHEME_PROPERTIES, type Scheme } from '../src/shared/scheme.ts';

const ACCENTS = ['mono', 'blue', 'violet', 'green', 'amber', 'rose'] as const;
const PAPER_SURFACES = { '--g0': '#ffffff', '--g1': '#f7f5f1', '--g2': '#efece6', '--g3': '#e6e2db', '--g4': '#d9d4cb' };

/** Every hue in steps of 15 degrees, from grey to as much colour as the screen has, from near black to near white. */
function sweep(): string[] {
  const seeds: string[] = [];
  for (let h = 0; h < 360; h += 15) for (const c of [0, 0.03, 0.09, 0.16, 0.3]) for (const l of [0.2, 0.35, 0.47, 0.6, 0.7, 0.74, 0.85, 0.95]) seeds.push(toHex(fromLch({ l, c, h })));
  return [...new Set([...seeds, '#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff'])];
}

function failures(scheme: Scheme): string[] {
  const out = policyFindings(tokenResolver(scheme.chrome)).map((f) => `chrome: ${f.text} on ${f.surface} is ${f.ratio.toFixed(2)}:1, needs ${f.need}`);
  if (scheme.paper) out.push(...policyFindings(tokenResolver({ ...PAPER_SURFACES, ...scheme.paper })).map((f) => `paper: ${f.text} on ${f.surface} is ${f.ratio.toFixed(2)}:1, needs ${f.need}`));
  return out;
}

test('every colour of the palette gives a scheme that meets the contrast floor, in both modes and with every accent', () => {
  for (const preset of SCHEME_PRESETS) {
    for (const mode of ['dark', 'light'] as const) {
      for (const accent of ACCENTS) {
        const scheme = buildScheme(preset.seed, mode, accent)!;
        assert.deepEqual(failures(scheme), [], `${preset.name}, ${mode}, accent ${accent}`);
      }
    }
  }
});

test('so does any colour at all: every hue, grey to vivid, near black to near white', () => {
  const seeds = sweep();
  assert.ok(seeds.length > 500, `${seeds.length} seeds`);
  let checked = 0;
  for (const seed of seeds) {
    for (const mode of ['dark', 'light'] as const) {
      for (const accent of ['mono', 'amber', 'violet'] as const) {
        for (const more of [false, true]) {
          const scheme = buildScheme(seed, mode, accent, more)!;
          assert.deepEqual(failures(scheme), [], `${seed}, ${mode}, accent ${accent}${more ? ', more contrast' : ''}`);
          checked += 1;
        }
      }
    }
  }
  assert.ok(checked > 6000);
});

test('the text tiers keep their order, and the body text is far above the floor', () => {
  for (const seed of sweep()) {
    for (const mode of ['dark', 'light'] as const) {
      const { chrome } = buildScheme(seed, mode)!;
      const on = (token: string): number => contrast(parseColour(chrome[token]!), parseColour(chrome['--g1']!));
      // 7:1 everywhere, except on a coloured chrome in light mode: its sidebar is as light as white text (7:1) allows, and the body text a shade softer.
      assert.ok(on('--fg') >= (mode === 'light' && buildScheme(seed, mode)!.ink === 'light' ? 6 : 7), `${seed} ${mode}: --fg ${on('--fg').toFixed(2)}`);
      assert.ok(on('--fg-strong') >= on('--fg') - 0.01, `${seed} ${mode}: strong below fg`);
      assert.ok(on('--fg') >= on('--fg-muted') && on('--fg-muted') >= on('--fg-faint'), `${seed} ${mode}: ${on('--fg').toFixed(2)} / ${on('--fg-muted').toFixed(2)} / ${on('--fg-faint').toFixed(2)}`);
    }
  }
});

test('the default colour gives back what the hand-made palettes look like', () => {
  // Sunny's sidebar is the seed the templates were tuned at: Midnight and Sunny must come out close.
  const near = (a: string, b: string, tolerance: number): boolean => parseColour(a).slice(0, 3).every((v, i) => Math.abs(v - parseColour(b)[i]!) <= tolerance);
  const dark = buildScheme('#3a5a8c', 'dark')!.chrome;
  for (const [token, expected] of Object.entries({ '--g0': '#0b1220', '--g1': '#101a2c', '--g2': '#16223a', '--g4': '#273957', '--fg': '#e4ebf6', '--fg-muted': '#a9b9d2', '--fg-faint': '#8a9bb8' })) {
    assert.ok(near(dark[token]!, expected, 8), `dark ${token}: ${dark[token]} vs ${expected}`);
  }
  const light = buildScheme('#3a5a8c', 'light')!;
  for (const [token, expected] of Object.entries({ '--g1': '#3a5a8c', '--g2': '#325085', '--g4': '#27416f', '--fg': '#f2f6fb', '--fg-faint': '#c6d4e9' })) {
    assert.ok(near(light.chrome[token]!, expected, 8), `light ${token}: ${light.chrome[token]} vs ${expected}`);
  }
  for (const [token, expected] of Object.entries({ '--fg': '#22304a', '--fg-muted': '#4a586c', '--fg-faint': '#566479' })) {
    assert.ok(near(light.paper![token]!, expected, 10), `paper ${token}: ${light.paper![token]} vs ${expected}`);
  }
});

test('in light mode a pale colour stays pale and carries ink; any other becomes a chrome for white text', () => {
  const pale = buildScheme('#f6dbe1', 'light')!;
  assert.equal(pale.ink, 'dark');
  assert.ok(toLch(parseColour(pale.chrome['--g1']!)).l > 0.85);
  assert.equal(schemeProperties(pale)['--chrome-scheme'], 'light');
  const vivid = buildScheme('#a8475e', 'light')!;
  assert.equal(vivid.ink, 'light');
  assert.ok(contrast(parseColour('#ffffff'), parseColour(vivid.chrome['--g1']!)) >= 6.9);
  assert.equal(schemeProperties(vivid)['--chrome-scheme'], 'dark');
  // A mid-tone, on which neither white nor ink reads well, moves to the nearer side: down to
  // where white reads, or up to pale.
  const lower = buildScheme(toHex(fromLch({ l: 0.6, c: 0.1, h: 240 })), 'light')!;
  assert.equal(lower.ink, 'light');
  assert.ok(contrast(parseColour('#ffffff'), parseColour(lower.chrome['--g1']!)) >= 6.9);
  const upper = buildScheme(toHex(fromLch({ l: 0.74, c: 0.08, h: 240 })), 'light')!;
  assert.equal(upper.ink, 'dark');
  assert.ok(toLch(parseColour(upper.chrome['--g1']!)).l >= 0.855);
  // A seed darker than that keeps its depth.
  const deep = buildScheme('#1c2440', 'light')!;
  assert.ok(toLch(parseColour(deep.chrome['--g1']!)).l < 0.36);
  // Dark mode is dark whatever the seed.
  for (const seed of ['#f6dbe1', '#a8475e', '#ffffff']) assert.ok(toLch(parseColour(buildScheme(seed, 'dark')!.chrome['--g1']!)).l < 0.26);
});

test('the hue of the chrome is the hue that was picked', () => {
  for (const preset of SCHEME_PRESETS) {
    const seed = toLch(parseColour(preset.seed));
    if (seed.c < 0.03) continue; // greys have no hue to keep
    for (const mode of ['dark', 'light'] as const) {
      const g1 = toLch(parseColour(buildScheme(preset.seed, mode)!.chrome['--g1']!));
      const apart = Math.abs(((g1.h - seed.h + 540) % 360) - 180);
      assert.ok(apart < 12, `${preset.name} ${mode}: hue ${g1.h.toFixed(0)} for ${seed.h.toFixed(0)}`);
    }
  }
});

test('what is not a colour gives no scheme; properties carry the paper under their own names', () => {
  for (const bad of [null, undefined, '', 'blue', '#12', '#12345g', 'rgb(1,2,3)']) assert.equal(buildScheme(bad, 'dark'), null);
  const light = schemeProperties(buildScheme('#3a7a52', 'light')!);
  assert.ok(light['--g1'] && light['--paper-fg'] && light['--paper-accent'] && light['--paper-bg-hover']);
  const dark = schemeProperties(buildScheme('#3a7a52', 'dark')!);
  assert.equal(dark['--paper-fg'], undefined);
  // Everything a scheme may set is on the list that takes a scheme off again.
  for (const name of [...Object.keys(light), ...Object.keys(dark)]) assert.ok(SCHEME_PROPERTIES.includes(name), name);
  for (const [name, value] of Object.entries(light)) assert.ok(name.startsWith('--tint-') ? /^\d+(\.\d+)?$/.test(value) : /^(#[0-9a-f]{6}|rgba\(|0 |dark|light)/.test(value), `${name}: ${value}`);
});

test('a scheme says what a finish is dyed with: the hue that was picked, and no more colour than a deep ground can show', () => {
  for (const preset of SCHEME_PRESETS) {
    const seed = toLch(parseColour(preset.seed));
    for (const mode of ['dark', 'light'] as const) {
      const scheme = buildScheme(preset.seed, mode)!;
      if (seed.c < 0.008) {
        // A grey dyes nothing: the finish keeps the colours of what it is made of, and nothing is written.
        assert.equal(scheme.tint, null, preset.id);
        assert.equal(schemeProperties(scheme)['--tint-h'], undefined);
        continue;
      }
      const tint = scheme.tint!;
      assert.ok(Math.abs(tint.h - seed.h) < 0.06, `${preset.id}: the hue is the seed's`);
      assert.ok(tint.c > 0 && tint.c <= 0.06, `${preset.id} ${mode}: ${tint.c}`);
      assert.ok(tint.c <= seed.c + 0.0006, `${preset.id}: never more colour than the seed has`);
      assert.deepEqual([schemeProperties(scheme)['--tint-h'], schemeProperties(scheme)['--tint-c']], [String(tint.h), String(tint.c)]);
    }
  }
  // A pale colour on a pale ground gives all it has; in the dark appearance, like any other, the larger part.
  const blossom = toLch(parseColour('#f6dbe1'));
  assert.equal(buildScheme('#f6dbe1', 'light')!.tint!.c, Math.round(blossom.c * 1000) / 1000);
  assert.equal(buildScheme('#f6dbe1', 'dark')!.tint!.c, Math.round(blossom.c * 0.6 * 1000) / 1000);
  // The strongest colours stop at the most a dyed ground takes.
  assert.equal(buildScheme('#94487f', 'dark')!.tint!.c, 0.06);
  assert.equal(buildScheme('#555555', 'dark')!.tint, null);
});

// ----- the colour of what waits for the user --------------------------------

const ATTENTIONS = ['amber', 'red', 'violet', 'blue', 'green', 'accent'] as const;

test('whatever colour the mark of what waits is given, it stands out, and what is written on it reads', () => {
  // The policy holds the mark to 3:1 on the surfaces it stands on and its text to 4.5:1 on the mark.
  let checked = 0;
  for (const preset of SCHEME_PRESETS) {
    for (const mode of ['dark', 'light'] as const) {
      for (const attention of ATTENTIONS) {
        for (const accent of attention === 'accent' ? ACCENTS : (['mono'] as const)) {
          const scheme = buildScheme(preset.seed, mode, accent, false, attention)!;
          assert.deepEqual(failures(scheme), [], `${preset.name}, ${mode}, attention ${attention}, accent ${accent}`);
          checked += 1;
        }
      }
    }
  }
  for (const seed of sweep()) {
    for (const mode of ['dark', 'light'] as const) {
      for (const attention of ['red', 'blue', 'accent'] as const) {
        assert.deepEqual(failures(buildScheme(seed, mode, 'mono', false, attention)!), [], `${seed}, ${mode}, attention ${attention}`);
        checked += 1;
      }
    }
  }
  assert.ok(checked > 3000, `${checked} schemes`);
});

test('amber is what the palettes always had; another hue is that hue, and "accent" is the accent', () => {
  for (const mode of ['dark', 'light'] as const) {
    const plain = buildScheme('#3a7a52', mode)!;
    // Nothing changes for who never picks one.
    assert.deepEqual(buildScheme('#3a7a52', mode, 'mono', false, 'amber'), plain);
    const hueOf = (hex: string): number => toLch(parseColour(hex)).h;
    const apart = (a: number, b: number): number => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
    for (const [attention, hex] of [['red', '#f47c6c'], ['violet', '#b48cf2'], ['blue', '#8fb3ff'], ['green', '#7ed3a0']] as const) {
      const scheme = buildScheme('#3a7a52', mode, 'mono', false, attention)!;
      assert.ok(apart(hueOf(scheme.chrome['--attention']!), hueOf(hex)) < 12, `${mode} ${attention}: ${scheme.chrome['--attention']}`);
      if (scheme.paper) assert.ok(apart(hueOf(scheme.paper['--attention']!), hueOf(hex)) < 14, `${mode} ${attention} on paper: ${scheme.paper['--attention']}`);
      // Only the mark and its text differ from the scheme without the choice.
      const changed = Object.keys(scheme.chrome).filter((token) => scheme.chrome[token] !== plain.chrome[token]);
      assert.deepEqual(changed, ['--attention'], `${mode} ${attention}`);
    }
    const followed = buildScheme('#3a7a52', mode, 'rose', false, 'accent')!;
    assert.equal(followed.chrome['--attention'], followed.chrome['--accent']);
    if (followed.paper) assert.equal(followed.paper['--attention'], followed.paper['--accent']);
  }
});

test('the stylesheet’s own palettes get the same choice: nothing for amber, properties for the rest', () => {
  const css = readFileSync(new URL('../src/renderer/styles/tokens.css', import.meta.url), 'utf8');
  // The surfaces the marks are computed against are the stylesheet's.
  for (const hex of [...BUILTIN_GROUNDS.midnight.base, ...BUILTIN_GROUNDS.sunny.base, BUILTIN_GROUNDS.sunny.deep]) assert.ok(css.includes(hex), `${hex} is in tokens.css`);
  assert.equal(builtinAttention('amber', 'dark'), null);
  assert.equal(builtinAttention('amber', 'light'), null);
  const on = (mark: string, surfaces: readonly string[]): number => Math.min(...surfaces.map((s) => contrast(parseColour(mark), parseColour(s))));
  for (const attention of ['red', 'violet', 'blue', 'green'] as const) {
    const dark = builtinAttention(attention, 'dark')!;
    assert.deepEqual(Object.keys(dark), ['--attention', '--attention-ink']);
    assert.ok(on(dark['--attention']!, BUILTIN_GROUNDS.midnight.base) >= 3, `Midnight ${attention}: ${dark['--attention']}`);
    assert.ok(contrast(parseColour(dark['--attention-ink']!), parseColour(dark['--attention']!)) >= 4.5, `Midnight ${attention}: its text`);
    const light = builtinAttention(attention, 'light')!;
    assert.deepEqual(Object.keys(light), ['--attention', '--attention-ink', '--paper-attention']);
    assert.ok(on(light['--attention']!, BUILTIN_GROUNDS.sunny.base) >= 3, `Sunny ${attention}: ${light['--attention']}`);
    assert.ok(contrast(parseColour(light['--attention-ink']!), parseColour(light['--attention']!)) >= 4.5, `Sunny ${attention}: its text`);
    assert.ok(on(light['--paper-attention']!, ['#ffffff', '#f7f5f1', '#efece6']) >= 3, `paper ${attention}: ${light['--paper-attention']}`);
    // Everything it writes is taken off again with the scheme.
    for (const name of Object.keys(light)) assert.ok(SCHEME_PROPERTIES.includes(name), name);
  }
  // Following the accent, the mark is the accent each surface has. The table of them is the stylesheet's.
  assert.ok(css.includes(`--accent: ${BUILTIN_ACCENTS.midnight.mono};`) && css.includes(`--accent: ${BUILTIN_ACCENTS.sunny.mono};`) && css.includes(`--paper-accent: ${BUILTIN_ACCENTS.paper.mono};`), 'the accents of the two palettes themselves');
  for (const accent of ACCENTS) {
    if (accent !== 'mono') {
      assert.ok(css.includes(`:root[data-accent='${accent}'] { --accent: ${BUILTIN_ACCENTS.midnight[accent]}; }`), `Midnight ${accent}`);
      assert.ok(css.includes(`:root[data-accent='${accent}'] { --accent: ${BUILTIN_ACCENTS.sunny[accent]}; --paper-accent: ${BUILTIN_ACCENTS.paper[accent]}; }`), `Sunny ${accent}`);
    }
    // On the chrome every accent is far enough from its surfaces and carries ink as it is.
    const dark = builtinAttention('accent', 'dark', accent)!;
    assert.deepEqual(dark, { '--attention': BUILTIN_ACCENTS.midnight[accent], '--attention-ink': BUILTIN_GROUNDS.midnight.deep }, `Midnight, accent ${accent}`);
    const light = builtinAttention('accent', 'light', accent)!;
    assert.equal(light['--attention'], BUILTIN_ACCENTS.sunny[accent], `Sunny, accent ${accent}`);
    // Sunny's chrome is sand with ink: a mark there is dark, and what is written on it is white.
    assert.equal(light['--attention-ink'], '#ffffff');
    // On paper a light accent (green, amber) is taken a little darker: a mark on a raised card, with white on it.
    const paper = light['--paper-attention']!;
    assert.ok(on(paper, ['#ffffff', '#f7f5f1', '#efece6']) >= 3, `paper, accent ${accent}: ${paper}`);
    assert.ok(contrast(parseColour('#ffffff'), parseColour(paper)) >= 4.5, `paper, accent ${accent}: white on ${paper}`);
    const hue = (hex: string): number => toLch(parseColour(hex)).h;
    assert.ok(Math.min(Math.abs(hue(paper) - hue(BUILTIN_ACCENTS.paper[accent])), 360 - Math.abs(hue(paper) - hue(BUILTIN_ACCENTS.paper[accent]))) < 8, `paper, accent ${accent}: ${paper} keeps the hue of ${BUILTIN_ACCENTS.paper[accent]}`);
  }
  // With the accent as it comes, the count on the Agents button in the light appearance is the chrome's teal, with white on it.
  assert.deepEqual([builtinAttention('accent', 'light')!['--attention'], builtinAttention('accent', 'light')!['--attention-ink']], [BUILTIN_ACCENTS.sunny.mono, '#ffffff']);
});

/** How far apart two hues are on the wheel. */
const apart = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};
const ATTENTION_HEX = { amber: '#f0b35b', red: '#f47c6c', violet: '#b48cf2', blue: '#8fb3ff', green: '#7ed3a0' } as const;
const ACCENT_HEX = { blue: '#8fb3ff', violet: '#b48cf2', green: '#7ed3a0', amber: '#f0b35b', rose: '#f0829e' } as const;

test('Auto gives what waits amber, unless the main colour or the accent is near it: then a hue that stands apart from both', () => {
  // The palettes' own amber where nothing is near it: no colour, a grey, a cool colour.
  assert.equal(autoAttention(null, 'mono'), 'amber');
  assert.equal(autoAttention('#555555', 'mono'), 'amber');
  assert.equal(autoAttention('#237a7a', 'mono'), 'amber');
  // A warm colour takes it elsewhere; so does an amber accent.
  assert.notEqual(autoAttention('#c46a4a', 'mono'), 'amber');
  assert.notEqual(autoAttention('#f4d35e', 'mono'), 'amber');
  assert.equal(autoAttention('#237a7a', 'amber'), 'red');
  // Whatever the colour and the accent, the hue it gives stands apart from both (where they have a hue).
  for (const preset of SCHEME_PRESETS) {
    for (const accent of ACCENTS) {
      const picked = autoAttention(preset.seed, accent);
      const hue = toLch(parseColour(ATTENTION_HEX[picked])).h;
      const seed = toLch(parseColour(preset.seed));
      if (seed.c >= 0.03) assert.ok(apart(hue, seed.h) >= 45, `${preset.name}, ${accent}: ${picked} is ${apart(hue, seed.h).toFixed(0)} degrees from the main colour`);
      if (accent !== 'mono') assert.ok(apart(hue, toLch(parseColour(ACCENT_HEX[accent])).h) >= 45, `${preset.name}, ${accent}: ${picked} is near the accent`);
    }
  }
  // A scheme built with Auto has the mark of the hue Auto names, and amber's is what the palettes always had.
  const teal = buildScheme('#237a7a', 'dark', 'mono', false, 'auto')!;
  assert.equal(teal.chrome['--attention'], buildScheme('#237a7a', 'dark', 'mono', false, 'amber')!.chrome['--attention']);
  assert.equal(builtinAttention('auto', 'dark'), null);
});

test('what cannot be undone keeps its words readable on its button and its hover, in every colour, both modes and every choice', () => {
  for (const preset of [...SCHEME_PRESETS, { name: 'grey', seed: '#808080' }]) {
    for (const mode of ['dark', 'light'] as const) {
      for (const destroy of ['auto', 'red', 'rose', 'amber'] as const) {
        const chrome = buildScheme(preset.seed, mode, 'mono', false, 'auto', destroy)!.chrome;
        const [bg, hover, ink] = ['--destroy-bg', '--destroy-hover', '--destroy-ink'].map((name) => parseColour(chrome[name]!));
        assert.ok(contrast(ink!, bg!) >= 4.5, `${preset.name} ${mode} ${destroy}: ${contrast(ink!, bg!).toFixed(2)} on the button`);
        assert.ok(contrast(ink!, hover!) >= 4.5, `${preset.name} ${mode} ${destroy}: ${contrast(ink!, hover!).toFixed(2)} on its hover`);
      }
    }
  }
  // Auto is the red of the palettes: by night their brick, by day their muted red, as the stylesheet writes them.
  assert.deepEqual(['--destroy-bg', '--destroy-hover', '--destroy-ink'].map((n) => buildScheme('#237a7a', 'dark')!.chrome[n]), ['#723221', '#853d29', '#f5c5b4']);
  assert.equal(buildScheme('#237a7a', 'light')!.chrome['--destroy-ink'], '#ffffff');
  const tokens = readFileSync(new URL('../src/renderer/styles/tokens.css', import.meta.url), 'utf8');
  for (const value of ['#723221', '#853d29', '#f5c5b4', '#a8473a', '#b5574a']) assert.ok(tokens.includes(value), `${value} is the stylesheet's`);
  // The built-in palettes are left to the stylesheet for Auto and red; another hue is written.
  assert.equal(builtinDestroy('auto', 'dark'), null);
  assert.equal(builtinDestroy('red', 'light'), null);
  assert.ok(builtinDestroy('rose', 'dark')?.['--destroy-bg']);
});

test('the glass a colour gives (the sample in Settings): every tier of words keeps 4.5 : 1 on it where it is densest, for every colour of the palette and the built-in one, by night and by day', () => {
  for (const mode of ['dark', 'light'] as const) {
    for (const seed of [null, ...SCHEME_PRESETS.map((preset) => preset.seed)]) {
      const look = glassLook(buildScheme(seed, mode), mode);
      for (const tier of ['fg', 'muted', 'faint'] as const) {
        const ratio = contrast(parseColour(look[tier]), parseColour(look.surface));
        assert.ok(ratio >= 4.5, `${mode} ${seed ?? 'built-in'} ${tier}: ${ratio.toFixed(2)}`);
      }
      // The tiers stay tiers: the quieter a word, the closer it comes to the ground.
      const [fg, muted, faint] = (['fg', 'muted', 'faint'] as const).map((tier) => contrast(parseColour(look[tier]), parseColour(look.surface)));
      assert.ok(fg! >= muted! && muted! >= faint!, `${mode} ${seed ?? 'built-in'}: ${fg} ${muted} ${faint}`);
      // By night the glass is deep whatever the colour (the dye lifts what is nearly black, so not always deeper than
      // the sidebar's colour: 0.277 at most, measured), by day pale (0.85 at least).
      const lightness = toLch(parseColour(look.surface)).l;
      assert.ok(mode === 'dark' ? lightness <= 0.3 : lightness >= 0.85, `${mode} ${seed ?? 'built-in'}: ${lightness.toFixed(3)}`);
    }
  }
});
