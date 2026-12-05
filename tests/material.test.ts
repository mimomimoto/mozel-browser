// The glass Mozel is made of (src/shared/material.ts, docs/decisions/0008-one-glass.md): what a
// settings file and a page may say of it, when the window is clear behind it, and what macOS is
// asked to draw there. The stylesheet and Settings are held to the one glass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { BEHIND_GROUNDS, BEHIND_WINDOW, CODE_SHEET, glassGround, GLASS_SHADE, DEFAULT_MATERIAL, FORMER_THROUGH, GLASS_REACH, GLASS_TOP, THROUGH_MAX, THROUGH_MIN, THROUGH_STEP, codeGrounds, openShare, sanitizeMaterial, wantsBlur } from '../src/shared/material.ts';
import { contrast, over, parseColour } from '../src/shared/colour.ts';
import { buildScheme, glassLook, SCHEME_PRESETS } from '../src/shared/scheme.ts';
import { LAYERED_FLOOR, SYNTAX_ROLES, syntaxColours } from '../src/shared/syntax-theme.ts';
import { invokeSchemas } from '../src/shared/ipc.ts';
import { IMPORTABLE_SETTINGS } from '../src/main/settings-import.ts';

const root = path.resolve(import.meta.dirname, '..');

test('one glass: a share of 10 to 100 % in steps of 5, 60 until the user says otherwise', () => {
  assert.deepEqual([THROUGH_MIN, THROUGH_MAX, THROUGH_STEP], [10, 100, 5]);
  assert.deepEqual(DEFAULT_MATERIAL, { through: 60 });
  assert.equal(FORMER_THROUGH, 18);
  assert.ok((DEFAULT_MATERIAL.through - THROUGH_MIN) % THROUGH_STEP === 0);
});

test('how much the glass lets through: the whole range of the setting opens it, as far as the words allow in each appearance', () => {
  assert.deepEqual(GLASS_REACH, { dark: 0.6, light: 0.65 });
  assert.deepEqual(GLASS_TOP, { dark: 0.85, light: 0.85 });
  // Lantern Glass up to its default; from there on to 15 % of it at the whole.
  assert.equal(openShare(30, true).toFixed(4), '0.1800');
  assert.equal(openShare(60, true).toFixed(4), '0.3600');
  assert.equal(openShare(60, false).toFixed(4), '0.3900');
  assert.equal(openShare(80, true).toFixed(4), '0.6050');
  assert.equal(openShare(THROUGH_MAX, true), 0.85);
  assert.equal(openShare(THROUGH_MAX, false), 0.85);
  // Every step of the setting opens it further.
  for (const dark of [true, false]) for (let through = THROUGH_MIN; through < THROUGH_MAX; through += THROUGH_STEP) assert.ok(openShare(through + THROUGH_STEP, dark) > openShare(through, dark), `${through} ${dark}`);
});

test('the glass is plain: no aurora, no light of any kind on it; one flat shade, with the numbers a terminal is fitted by, keeps white words where the glass alone did not', async () => {
  const css = await readFile(path.join(root, 'src/renderer/styles/material.css'), 'utf8');
  for (const piece of [
    `--mat-metal: linear-gradient(rgba(0, 0, 0, calc(${GLASS_SHADE.wash} + var(--mat-lift, 0) * ${GLASS_SHADE.washOpen})), rgba(0, 0, 0, calc(${GLASS_SHADE.wash} + var(--mat-lift, 0) * ${GLASS_SHADE.washOpen})));`,
    `--mat-metal: linear-gradient(rgba(255, 255, 255, calc(var(--halo, 0) * ${GLASS_SHADE.veil})), rgba(255, 255, 255, calc(var(--halo, 0) * ${GLASS_SHADE.veil})));`,
  ])
    assert.ok(css.includes(piece), piece);
  // No balls of light on the glass, and nothing that made them give way as the glass opened.
  for (const gone of ['radial-gradient', '--mat-aurora-k', 'var(--accent) calc(']) assert.ok(!css.includes(gone), gone);
  // The terminal's words take no shade of the glass's (it turned dark ones a white glow).
  assert.ok(css.includes(":root[data-material='glass'].blur .xterm { text-shadow: none; }"));
  // By night at the whole over a white desktop, with the stylesheet's own palette: the glass alone would leave white
  // words below 4.5 to 1 (a terminal turns its words dark to meet it); the shade keeps them above it.
  const look = glassLook(null, 'dark');
  const glass = parseColour(look.surface);
  const alpha = 1 - openShare(THROUGH_MAX, true);
  const white = parseColour(BEHIND_GROUNDS.dark[1]);
  assert.equal(contrast(parseColour(look.fg), over([glass[0], glass[1], glass[2], alpha], white)).toFixed(2), '3.31');
  assert.equal(contrast(parseColour(look.fg), glassGround(glass, alpha, white, THROUGH_MAX, true)).toFixed(2), '5.07');
  // By day the veil lifts a black desktop's ground at the whole.
  const day = glassLook(null, 'light');
  assert.equal(contrast(parseColour(day.fg), glassGround(parseColour(day.surface), 1 - openShare(THROUGH_MAX, false), parseColour(BEHIND_GROUNDS.light[1]), THROUGH_MAX, false)).toFixed(2), '5.73');
});

test('code stands on the editor\'s sheet of the glass: its colours, fitted to the grounds there, keep 4.5 : 1 for every colour of the palette, at every share, by night and by day', () => {
  assert.equal(CODE_SHEET, 0.78);
  for (const dark of [true, false]) {
    const mode = dark ? 'dark' : 'light';
    for (const seed of [null, ...SCHEME_PRESETS.map((preset) => preset.seed)]) {
      const surface = glassLook(buildScheme(seed, mode), mode).surface;
      for (let through = THROUGH_MIN; through <= THROUGH_MAX; through += 2 * THROUGH_STEP) {
        // Over a black and a white desktop: the text bare and on the line the cursor is on, the tree bare and chosen.
        const scheme = buildScheme(seed, mode);
        const selection = (dark ? scheme?.chrome['--bg-active'] : scheme?.paper?.['--bg-active']) ?? (dark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(18, 53, 65, 0.1)');
        const grounds = codeGrounds(surface, through, dark, selection);
        assert.equal(grounds.length, 8);
        for (const palette of ['muted', 'standard'] as const) {
          // With the margin a ground of layers needs (the compositor rounds each one).
          const colours = syntaxColours(palette, dark, grounds, LAYERED_FLOOR);
          for (const role of SYNTAX_ROLES) {
            for (const ground of grounds) {
              const ratio = contrast(parseColour(colours[role]), parseColour(ground));
              // A colour fitted to the floor exactly may round to 8 bits a hair under it (the plain floor's margin).
              assert.ok(ratio >= LAYERED_FLOOR - 0.08, `${mode} ${seed ?? 'built-in'} ${through} % ${palette} ${role} on ${ground}: ${ratio.toFixed(2)}`);
            }
          }
        }
      }
    }
  }
});

test('what a settings file says of it: the share, held to its range; a kind, a light or anything else is dropped', () => {
  assert.deepEqual(sanitizeMaterial({ kind: 'urushi', through: 65, light: false }), { through: 65 });
  assert.deepEqual(sanitizeMaterial({ through: 5 }), { through: THROUGH_MIN });
  assert.deepEqual(sanitizeMaterial({ through: 140 }), { through: THROUGH_MAX });
  assert.deepEqual(sanitizeMaterial({ through: 62.4 }), { through: 62 });
  for (const raw of [null, undefined, 'frost', 3, { through: 'all' }, { through: Number.NaN }]) assert.deepEqual(sanitizeMaterial(raw), DEFAULT_MATERIAL, JSON.stringify(raw) ?? 'undefined');
});

test('a page may set the share and nothing else; an import carries it', () => {
  const set = invokeSchemas['settings:set'];
  assert.deepEqual(set.parse({ material: { through: 100 } }), { material: { through: 100 } });
  for (const bad of [{ through: 9 }, { through: 101 }, { through: '40' }, { kind: 'frost', through: 40 }]) assert.throws(() => set.parse({ material: bad }), JSON.stringify(bad));
  assert.throws(() => set.parse({ windowBlur: true }));
  assert.ok((IMPORTABLE_SETTINGS as readonly string[]).includes('material'));
  assert.ok(!(IMPORTABLE_SETTINGS as readonly string[]).includes('windowBlur'));
});

test('the window is clear wherever macOS can blur behind it, unless the system asks for less transparency', () => {
  assert.equal(wantsBlur('darwin', false), true);
  assert.equal(wantsBlur('darwin', true), false);
  assert.equal(wantsBlur('win32', false), false);
  assert.equal(wantsBlur('linux', false), false);
});

test('behind the window stands a material that lets the desktop through, and the grounds measured for it', async () => {
  // The names Electron takes for a material that shows the desktop. The four that show nothing are not among them.
  assert.ok(['fullscreen-ui', 'hud', 'popover', 'menu'].includes(BEHIND_WINDOW));
  for (const mode of ['dark', 'light'] as const) {
    assert.equal(BEHIND_GROUNDS[mode].length, 2);
    for (const ground of BEHIND_GROUNDS[mode]) assert.match(ground, /^#[0-9a-f]{6}$/);
  }
  // The window asks for it by that name, and keeps it while another window has the keyboard (left to follow the
  // window it showed nothing through then).
  const source = await readFile(path.join(root, 'src/main/window.ts'), 'utf8');
  assert.ok(source.includes('setVibrancy(on ? BEHIND_WINDOW : null)'));
  assert.ok(source.includes("visualEffectState: 'active'"));
  assert.ok(!source.includes("'under-window'"));
});

test('the stylesheet draws the one glass and nothing of the materials that went; Settings offers the share and no tiles', async () => {
  const css = await readFile(path.join(root, 'src/renderer/styles/material.css'), 'utf8');
  const app = await readFile(path.join(root, 'src/renderer/styles/app.css'), 'utf8');
  const settings = await readFile(path.join(root, 'src/renderer/components/settings.ts'), 'utf8');
  assert.ok(css.includes(":root[data-material='glass']"));
  for (const gone of ['zaratsu', 'aoyaki', 'urushi', 'mizukagami', 'usurai', "'liquid'", "'frost'", 'mat-mirror', 'mat-sheen']) {
    assert.ok(!css.includes(gone), `${gone} in material.css`);
    assert.ok(!app.includes(`[data-material='${gone.replace(/'/g, '')}']`), `${gone} in app.css`);
  }
  assert.ok(!app.includes('material-tile'));
  assert.ok(settings.includes("'Shows through'"));
  assert.ok(!settings.includes('Window blur') && !settings.includes('Moving light') && !settings.includes('Like the sidebar'));
});
