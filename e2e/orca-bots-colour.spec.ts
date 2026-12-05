// A bot's face in a colour of the user's own, against the stand-in for Orca: New Bot's Colour row
// (the four team hues, then Custom…), the chooser driven by the keyboard (arrows show, Return chooses, Escape changes
// nothing and leaves the page) and by its hex field; Create sends the colour to Orca as the bot's `avatarColor`; the face
// in that colour on the bot's row and its chat's head, its letters at 4.5 : 1 for a very light and a very dark colour, a
// hairline where the colour meets the glass; changed later from the bot's settings; a bot made in Orca with one of Orca's
// own colours keeps its team hue; and all of it after a restart.
// Pictures go into MOZEL_SHOTS when it is set (light, then dark).
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
import { contrast, parseColour } from '../src/shared/colour.ts';
import { CHOOSER_ROWS } from '../src/shared/face-colour.ts';
import { launchMozel, type App } from './helpers.ts';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let fake: FakeOrca;
let base = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const right = () => mozel.chrome.locator('.sidebar-right .list');
const rowFace = (botId: string) => right().locator(`.item.obt-bot[data-bot="${botId}"] .obt-ico .obt-face`);
const page = () => mozel.chrome.locator('.obt');
const chooser = () => mozel.chrome.locator('.obt-cc');
const headFace = () => mozel.chrome.locator('.stage-bar .pane-header .pane-address .lead .obt-face');
const settings = () => page().locator('.obt-shelf[data-shelf="This bot"]');
const launch = () => launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
const connected = () => expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 20_000 }).toBe('connected');
const ids: Record<string, string> = {};
const BLACK = CHOOSER_ROWS[4]![11]!.hex;

/** A face as drawn: its ground, its ink, their contrast, its hairline. */
const look = (face: Locator) =>
  face.evaluate((el) => {
    const css = getComputedStyle(el);
    return { bg: css.backgroundColor, ink: css.color, shadow: css.boxShadow, custom: el.classList.contains('custom'), colour: (el as HTMLElement).dataset['colour'] ?? null };
  });
const inkRatio = (one: { bg: string; ink: string }): number => contrast(parseColour(one.ink), parseColour(one.bg));
const rgbOf = (hex: string): string => `rgb(${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;

/** A picture of a part (and a margin around it), light then dark. */
const shoot = async (name: string, part: Locator, margin = 24): Promise<void> => {
  if (!SHOTS) return;
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await mozel.chrome.waitForTimeout(400);
    const box = await part.boundingBox();
    if (!box) continue;
    await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}${scheme === 'dark' ? '-dark' : ''}.png`), clip: { x: Math.max(0, box.x - margin), y: Math.max(0, box.y - margin), width: box.width + 2 * margin, height: box.height + 2 * margin } });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await mozel.chrome.waitForTimeout(300);
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-bot-colour-')));
  fake = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 20 });
  // A bot made in Orca's own window, in one of Orca's own colours (its sky blue).
  ids['harbor'] = fake.bots.make('Harbor');
  fake.bots.editedInOrca(ids['harbor'], { avatarColor: '#b3dbf4' });
  mozel = await launch();
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: fake.accessLink() });
  await connected();
  await expect(rowFace(ids['harbor'])).toBeVisible({ timeout: 15_000 });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('New Bot’s Colour row: the four hues, then Custom…; the chooser by the keyboard shows, Escape changes nothing and keeps the page; a typed hex is chosen with Return and sent to Orca', async () => {
  await right().locator('.kind-rule[data-host="orca"][data-kind="bots"] > .kind-plus').click();
  const sheet = page().locator('.obt-new-bot');
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('.obt-quiet .obt-face-label')).toHaveText('Colour');
  await expect(sheet.locator('.obt-quiet .obt-hue[data-hue]')).toHaveCount(4);
  const custom = sheet.locator('.obt-quiet .obt-hue-custom');
  await expect(custom).toHaveAttribute('aria-label', 'Custom colour…');
  await expect(custom).toHaveAttribute('aria-pressed', 'false');
  await sheet.locator('.obt-new-name').fill('Pale Scout');
  const before = await look(sheet.locator('.obt-new-face .obt-face'));
  expect(before.custom).toBe(false);

  // From the keyboard: Return on Custom… opens it at once (no motion), the keyboard on the colour in force (none yet: a blue).
  await custom.focus();
  await mozel.chrome.keyboard.press('Enter');
  await expect(chooser()).toBeVisible();
  await expect(chooser()).toHaveClass(/\binstant\b/);
  await expect(custom).toHaveAttribute('aria-expanded', 'true');
  await expect(chooser().locator('.obt-cc-cell')).toHaveCount(60);
  const start = chooser().locator('.obt-cc-cell[tabindex="0"]');
  await expect(start).toBeFocused();
  // An arrow shows the next colour on the chooser's face and in its field; New Bot's face is not changed by it.
  const first = (await start.getAttribute('data-hex'))!;
  await mozel.chrome.keyboard.press('ArrowRight');
  const moved = chooser().locator('.obt-cc-cell[tabindex="0"]');
  await expect(moved).toBeFocused();
  const next = (await moved.getAttribute('data-hex'))!;
  expect(next).not.toBe(first);
  await expect(chooser().locator('.obt-cc-face .obt-face')).toHaveAttribute('data-colour', next);
  await expect(chooser().locator('.obt-cc-hex')).toHaveValue(next);
  await expect(moved).toHaveAttribute('aria-label', /, #[0-9a-f]{6}$/);
  expect((await look(sheet.locator('.obt-new-face .obt-face'))).custom).toBe(false);
  // Escape: the chooser goes, the sheet stays (a covering page closes on any Escape that reaches the document), the
  // keyboard back on Custom…, nothing chosen.
  await mozel.chrome.keyboard.press('Escape');
  await expect(chooser()).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await expect(custom).toBeFocused();
  await expect(custom).toHaveAttribute('aria-expanded', 'false');
  expect(await look(sheet.locator('.obt-new-face .obt-face'))).toEqual(before);

  // A very light colour typed into its field: an invalid one disables Choose, a whole one is chosen by Return.
  await mozel.chrome.keyboard.press('Enter');
  await expect(chooser()).toBeVisible();
  const hex = chooser().locator('.obt-cc-hex');
  await hex.fill('#fff6');
  await expect(hex).toHaveAttribute('aria-invalid', 'true');
  await expect(chooser().locator('.obt-cc-choose')).toBeDisabled();
  await hex.fill('#FFF6D8');
  await expect(hex).not.toHaveAttribute('aria-invalid', 'true');
  await expect(chooser().locator('.obt-cc-face .obt-face')).toHaveAttribute('data-colour', '#fff6d8');
  // The field and Choose fit in the card (a field is 200 pt at least elsewhere in the chrome).
  const fits = await chooser().evaluate((card) => {
    const outer = card.getBoundingClientRect();
    return ['.obt-cc-hex', '.obt-cc-choose'].map((q) => card.querySelector(q)!.getBoundingClientRect()).every((r) => r.left >= outer.left && r.right <= outer.right - 8);
  });
  expect(fits).toBe(true);
  await shoot('colour-chooser', chooser());
  await hex.press('Enter');
  await expect(chooser()).toHaveCount(0);
  await expect(sheet.locator('.obt-quiet .obt-hue-custom')).toBeFocused();
  await expect(sheet.locator('.obt-quiet .obt-hue-custom')).toHaveAttribute('aria-pressed', 'true');
  await expect(sheet.locator('.obt-quiet .obt-hue-custom')).toHaveAttribute('aria-label', 'Custom colour, #fff6d8: change');
  await expect(sheet.locator('.obt-quiet .obt-hue.on[data-hue]')).toHaveCount(0);
  const face = await look(sheet.locator('.obt-new-face .obt-face'));
  expect([face.custom, face.bg]).toEqual([true, rgbOf('#fff6d8')]);
  expect(inkRatio(face)).toBeGreaterThanOrEqual(4.5);
  await shoot('colour-row', sheet.locator('.obt-quiet'));
  await sheet.locator('.obt-create').click();
  await expect.poll(() => fake.bots.bot('Pale Scout')?.['avatarColor']).toBe('#fff6d8');
  ids['pale'] = fake.bots.bot('Pale Scout')!.id;
  // On its row, in that colour, its letters readable in both appearances.
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await expect.poll(async () => (await look(rowFace(ids['pale']!))).bg).toBe(rgbOf('#fff6d8'));
    expect(inkRatio(await look(rowFace(ids['pale']))), scheme).toBeGreaterThanOrEqual(4.5);
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
});

test('a very dark colour walked to in the grid (arrows, End, Return): the bot’s chat head wears it, white letters, a hairline on the night glass', async () => {
  await right().locator('.kind-rule[data-host="orca"][data-kind="bots"] > .kind-plus').click();
  const sheet = page().locator('.obt-new-bot');
  await expect(sheet).toBeVisible();
  await sheet.locator('.obt-new-name').fill('Night Scribe');
  await sheet.locator('.obt-quiet .obt-hue-custom').focus();
  await mozel.chrome.keyboard.press('Enter');
  await expect(chooser().locator('.obt-cc-cell[tabindex="0"]')).toBeFocused();
  // Orca says a bot changed while the card is open: the sheet under it is drawn anew; the card stays, and what it chooses
  // lands on the sheet that is there now, not on the old one.
  await sheet.locator('.obt-new-name').evaluate((el) => ((el as HTMLElement).dataset['probe'] = 'before'));
  fake.bots.editedInOrca(ids['harbor']!, { paused: false });
  await expect(sheet.locator('.obt-new-name[data-probe="before"]')).toHaveCount(0);
  await expect(chooser()).toBeVisible();
  await expect(chooser().locator('.obt-cc-cell[tabindex="0"]')).toBeFocused();
  // Down to the greys (the last row, two under the blue it starts on), then to its end: black.
  for (let step = 0; step < 2; step += 1) await mozel.chrome.keyboard.press('ArrowDown');
  await mozel.chrome.keyboard.press('End');
  await expect(chooser().locator('.obt-cc-cell[tabindex="0"]')).toHaveAttribute('data-hex', BLACK);
  await expect(chooser().locator('.obt-cc-cell[tabindex="0"]')).toBeFocused();
  await mozel.chrome.keyboard.press('Enter');
  await expect(chooser()).toHaveCount(0);
  await expect(sheet.locator('.obt-new-face .obt-face')).toHaveAttribute('data-colour', BLACK);
  await sheet.locator('.obt-new-purpose').fill('Writes the night notes.');
  await sheet.locator('.obt-create').click();
  await expect(page()).toBeHidden();
  await expect.poll(() => fake.bots.bot('Night Scribe')?.['avatarColor']).toBe(BLACK);
  ids['night'] = fake.bots.bot('Night Scribe')!.id;
  await expect(headFace()).toHaveAttribute('data-colour', BLACK);
  const head = await look(headFace());
  expect(head.bg).toBe(rgbOf(BLACK));
  expect(head.ink).toBe('rgb(255, 255, 255)');
  expect(inkRatio(head)).toBeGreaterThanOrEqual(4.5);
  // Black comes within 1.6 : 1 of the night glass: a hairline there, none by day.
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(async () => (await look(headFace())).shadow).toMatch(/inset/);
  await shoot('colour-head', mozel.chrome.locator('.stage-bar .pane-header .pane-address'), 12);
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await expect.poll(async () => (await look(headFace())).shadow).toBe('none');
  // A bot made in Orca in one of Orca's own colours keeps the team hue it had.
  expect((await look(rowFace(ids['harbor']!))).custom).toBe(false);
  await expect(rowFace(ids['harbor']!)).toHaveClass(/\bobt-h\d\b/);
  await shoot('colour-rows', right().locator(`.item.obt-bot[data-bot="${ids['pale']}"]`), 40);
});

test('changed later from the bot’s settings: a colour of the grid by a press, then a team hue, then a hex again', async () => {
  // Its Settings page, by its row's ⚙.
  await right().locator(`.item.obt-bot[data-bot="${ids['pale']}"]`).hover();
  await right().locator(`.item.obt-bot[data-bot="${ids['pale']}"] .obt-gear`).click();
  await expect(settings()).toBeVisible({ timeout: 15_000 });
  const custom = settings().locator('.obt-hue-custom');
  await expect(settings().locator('.pjs-label', { hasText: /^Colour$/ })).toHaveCount(1);
  await expect(custom).toHaveAttribute('data-colour', '#fff6d8');
  await custom.scrollIntoViewIfNeeded();
  await custom.click();
  await expect(chooser()).toBeVisible();
  // Opened by a press: it comes in (not instant), the colour in force marked when it is one of the grid (it is not).
  await expect(chooser()).not.toHaveClass(/\binstant\b/);
  const teal = CHOOSER_ROWS[2]![6]!;
  await chooser().locator(`.obt-cc-cell[data-hex="${teal.hex}"]`).click();
  await expect(chooser()).toHaveCount(0);
  await expect.poll(() => fake.bots.bot('Pale Scout')?.['avatarColor']).toBe(teal.hex);
  await expect.poll(async () => (await look(rowFace(ids['pale']!))).colour).toBe(teal.hex);
  await expect(page().locator('.obt-head .obt-face')).toHaveAttribute('data-colour', teal.hex);
  // A team hue: Orca keeps it, the face is the team's again.
  await settings().locator('.obt-hue[data-hue="2"]').click();
  await expect.poll(() => fake.bots.bot('Pale Scout')?.['avatarColor']).toBe('#ac78e3');
  await expect(rowFace(ids['pale']!)).toHaveClass(/\bobt-h2\b/);
  expect((await look(rowFace(ids['pale']!))).custom).toBe(false);
  await expect(settings().locator('.obt-hue-custom')).toHaveAttribute('aria-pressed', 'false');
  // And a hex once more, for the restart.
  await settings().locator('.obt-hue-custom').click();
  await chooser().locator('.obt-cc-hex').fill('2e8b57');
  await chooser().locator('.obt-cc-choose').click();
  await expect.poll(() => fake.bots.bot('Pale Scout')?.['avatarColor']).toBe('#2e8b57');
  await expect.poll(async () => (await look(rowFace(ids['pale']!))).colour).toBe('#2e8b57');
  await expect(settings().locator('.obt-hue-custom')).toHaveAttribute('aria-pressed', 'true');
  await shoot('colour-settings', settings().locator('.obt-colours'), 40);
  await mozel.chrome.keyboard.press('Escape');
});

test('after a restart every face is as it was: two colours of the user’s own, Orca’s own colour still a team hue', async () => {
  await mozel.close();
  mozel = await launch();
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  await connected();
  await expect(rowFace(ids['pale']!)).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await look(rowFace(ids['pale']!))).colour).toBe('#2e8b57');
  // Read again until it settles: the rows are drawn anew once the bots are in after a restart (a read in between can
  // miss the face).
  await expect.poll(async () => (await look(rowFace(ids['pale']!))).bg).toBe(rgbOf('#2e8b57'));
  expect((await look(rowFace(ids['night']!))).colour).toBe(BLACK);
  expect((await look(rowFace(ids['harbor']!))).custom).toBe(false);
  for (const id of [ids['pale']!, ids['night']!]) expect(inkRatio(await look(rowFace(id)))).toBeGreaterThanOrEqual(4.5);
});
