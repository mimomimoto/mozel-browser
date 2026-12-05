// New Widget…: a person says in words what a widget should show, picks a kind and a size, and the AI chosen for
// dashboard widgets (Settings › Agents › Mozel's own AI) makes its spec through its host, here the T3 stand-in
// (e2e/fixtures/t3-fake.mjs): one short thread of the host's, tagged mozel:helper, asked for the shape, settled and
// archived; nothing of Mozel's calls a model itself. The answer is checked as any widget is: one that fits is shown
// first as a preview (drawn by the board's renderer, read once when nothing must be allowed, else sample values and the
// Allow it will ask for; its plan in words), and only Add to Board puts it on the board at the size chosen; Cancel adds
// nothing, Change Words goes back to the words. One that does not fit is said in the card and adds nothing; with the
// host off, the card says so. No real agent runs: the stand-in plays its recorded run with the test's answer.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BUILT_IN } from '../src/shared/widgets.ts';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { launchMozel, wordsOnGlass, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

test.describe.configure({ mode: 'serial' });

let mozel: App;
let fake: FakeT3;
/** Where pictures of the preview go (a folder outside the repo), when a run asks for them. */
const shots = process.env['MOZEL_SHOTS'] ?? '';
const photograph = async (name: string, scope: string): Promise<void> => {
  if (!shots) return;
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await mozel.chrome.waitForTimeout(500);
    await mozel.chrome.locator(scope).screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
};
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
type View = { board: { order: string[]; widgets: Array<{ id: string; title: string; intent?: string; layout: { size: string }; model: { use: string }; sources: Array<{ kind: string }> }> } };
const view = () => bridge('dashboard:get') as Promise<View>;
const launches = () => fake.commands.filter((one) => one['type'] === 'launchThread');
const part = (id: string) => mozel.chrome.locator(`.dash-board > .wg[data-widget="${id}"]`);

/** Memory by process tree as the AI might answer it: a ranking of Mozel's own measures (nothing leaves the machine). */
const answer = (title: string, extra: Record<string, unknown> = {}): string => {
  const memory = structuredClone(BUILT_IN.find((spec) => spec.id === 'w-memory')!) as unknown as Record<string, unknown>;
  return JSON.stringify({ widget: { ...memory, id: 'w-memory', title, layout: { size: 'S' }, ...extra } });
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-dash-make-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false }, t3: true });
  await bridge('t3:pair', { link: fake.pairingLink() });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: 1600, height: 900 }));
  await mozel.chrome.locator('.sidebar .dash-open').click();
  await expect(mozel.chrome.locator('.dash-board > .wg[data-widget]')).not.toHaveCount(0);
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

const openCard = async () => {
  const { chrome } = mozel;
  await chrome.locator('.dash-head .dash-add').click();
  const add = chrome.getByRole('dialog', { name: 'Add' });
  await add.getByRole('tab', { name: 'Make' }).click();
  await add.locator('[data-part="new-make"]').click();
  const card = chrome.getByRole('dialog', { name: 'New Widget' });
  await expect(card.locator('.dmk-text')).toBeFocused();
  return card;
};

test('New Widget…: the words, a kind and a size go to the host as one short helper thread; what it answers is previewed before anything is added, then stands on the board at the size chosen, with Mozel’s own id and no model', async () => {
  const card = await openCard();
  // The kinds, Any first; a kind narrows the sizes to those its form is offered (a ranking: Medium, Large, Wide).
  await expect(card.locator('[data-part="dmk-kinds"] .dmk-kind-name')).toHaveText(['Any', 'Figure', 'Meter', 'Ranking', 'Trend', 'List']);
  // Each kind is a picture of it, drawn by the board's own renderer with sample values, each with its form's own
  // marks: a figure's number, a meter's track, a ranking's bars, a trend's columns, a list's rows; Any is the AI's choice.
  await expect(card.locator('[data-part="dmk-kind-any"] .dmk-kind-any')).toHaveText('Your AI’s choice');
  for (const [kind, form, mark] of [['figure', 'number', '.big'], ['meter', 'meter', '.track'], ['ranking', 'bars', '.bars'], ['trend', 'columns', '.cols'], ['list', 'list', '.wg-list .tt']] as const) await expect(card.locator(`[data-part="dmk-kind-${kind}"] .mini-part[data-form="${form}"] ${mark}`).first()).toBeVisible();
  // Each size wears the cells it takes; with Any the room is drawn and says the AI chooses.
  await expect(card.locator('[data-part="dmk-size-L"] svg rect')).toHaveCount(8);
  await expect(card.locator('[data-part="dmk-sample"] .dmk-sample-any')).toContainText('your AI chooses the kind');
  await expect(card.locator('[data-part="dmk-sizes"] .back-chip:not([hidden])')).toHaveText(['Small', 'Medium', 'Large', 'Wide', 'Extra Large']);
  await card.locator('[data-part="dmk-kind-ranking"]').click();
  await expect(card.locator('[data-part="dmk-sizes"] .back-chip:not([hidden])')).toHaveText(['Medium', 'Large', 'Wide']);
  await card.locator('[data-part="dmk-size-L"]').click();
  await expect(card.locator('[data-part="dmk-size-L"]')).toHaveAttribute('aria-pressed', 'true');
  // The kind chosen at the size chosen, as it would stand: a ranking's bars at Large, with sample values.
  await expect(card.locator('[data-part="dmk-sample"] .mini-part.size-L[data-form="bars"] .bars')).toHaveCount(1);
  await expect(card.locator('[data-part="dmk-sample"] .dmk-sample-says')).toHaveText('Ranking, Large, with sample values');
  if (process.env['MOZEL_SHOTS'])
    for (const scheme of ['light', 'dark'] as const) {
      await mozel.chrome.emulateMedia({ colorScheme: scheme });
      await bridge('settings:set', { theme: scheme });
      await mozel.chrome.waitForTimeout(450);
      await card.screenshot({ path: path.join(process.env['MOZEL_SHOTS'], `new-widget-kinds-${scheme}.png`) });
    }
  await expect(card.locator('.dmk-hint')).toContainText('Mozel’s own AI for dashboard widgets');
  // Its words hold the floor in both looks (the card stands on the menus' ground, over the glass).
  for (const scheme of ['dark', 'light'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await mozel.chrome.waitForTimeout(400);
    const read = await wordsOnGlass(mozel.chrome, '.dash-maker', BEHIND_GROUNDS[scheme]);
    expect(read.lines, scheme).toBeGreaterThanOrEqual(8);
    expect(read.low, `${scheme}: ${read.which}`).toBeGreaterThanOrEqual(4.5);
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await card.locator('.dmk-text').focus();
  // Too few words: said, nothing asked.
  const before = launches().length;
  await card.getByRole('button', { name: 'Make Widget' }).click();
  await expect(card.locator('.dmk-said')).toHaveText('Say in a few words what it should show');
  expect(launches()).toHaveLength(before);
  await card.locator('.dmk-text').fill('Memory by app, largest first');
  fake.nextAnswer(answer('Memory by app'));
  const count = (await view()).board.widgets.length;
  await card.locator('.dmk-text').press('Enter');
  // While it waits: the button waits, the card says so.
  await expect(card.locator('.dmk-said')).toHaveText(/Asking the AI for a widget/);
  // The preview: the widget drawn as it will stand (Large: two by two), its title and its ranking read just now (Mozel's
  // own measures need no leave), its plan in words, and three buttons; nothing on the board yet.
  const review = card.locator('.dmk-review');
  await expect(review).toBeVisible({ timeout: 30_000 });
  await expect(card.locator('.dmk-form')).toBeHidden();
  await expect(review.locator('.dmk-part .wt')).toHaveText('Memory by app');
  await expect(review.locator('.dmk-part')).toHaveClass(/size-L/);
  await expect(review.locator('.dmk-part .wg-body')).toBeVisible();
  await expect(review.locator('.dmk-tag')).toHaveText('Read just now');
  await expect(review.locator('.dmk-plan dt')).toHaveText(['Shows', 'Reads', 'Refresh', 'Made by']);
  await expect(review.locator('.dmk-plan dd')).toHaveText(['Memory by app: Ranking, Large', 'This Mac · memory', 'Every 10 seconds while in sight', 'Claude · Claude Haiku 5.5']);
  await expect(card.locator('.dmk-acts .btn')).toHaveText(['Cancel', 'Change Words', 'Add to Board']);
  await expect(card.getByRole('button', { name: 'Add to Board' })).toBeFocused();
  expect((await view()).board.widgets).toHaveLength(count);
  await photograph('make-preview', '.dash-maker');
  for (const scheme of ['dark', 'light'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await mozel.chrome.waitForTimeout(400);
    const read = await wordsOnGlass(mozel.chrome, '.dash-maker .dmk-plan', BEHIND_GROUNDS[scheme]);
    expect(read.lines, scheme).toBeGreaterThanOrEqual(8);
    expect(read.low, `${scheme}: ${read.which}`).toBeGreaterThanOrEqual(4.5);
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await card.getByRole('button', { name: 'Add to Board' }).click();
  await expect(card).toHaveCount(0);
  // One launch: a helper thread of T3's, titled, never named by T3, with the typed words, the size and the kind in it.
  expect(launches()).toHaveLength(before + 1);
  const launched = launches().at(-1)!;
  expect(launched['title']).toBe('Mozel asks: a widget (Memory by app, largest first)');
  expect(launched['generateTitle']).toBe(false);
  const text = JSON.stringify(launched);
  expect(text).toContain('Memory by app, largest first');
  expect(text).toContain('It stands at the size L. It is a Ranking');
  // Tagged as a helper, then settled and archived by Mozel once the answer was read (never a person's conversation).
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'thread.tag.set' && one['tag'] === 'mozel:helper').length).toBeGreaterThan(0);
  // On the board: Mozel's id, the size chosen, no model, the typed words as its intent; greeted, the keyboard on it.
  const made = (await view()).board.widgets.find((one) => one.title === 'Memory by app')!;
  expect(made.id).toMatch(/^w-u-/);
  expect([made.layout.size, made.model.use, made.intent, made.sources[0]!.kind]).toEqual(['L', 'none', 'Memory by app, largest first', 'mozel.metrics']);
  expect((await view()).board.order.at(-1)).toBe(made.id);
  await expect(part(made.id)).toHaveAttribute('data-cell', /^\d+ \d+ 2 2$/);
  await expect(part(made.id).locator('.wg-more')).toBeFocused();
  // In the Activity: the ask, by whom.
  const activity = (await bridge('dashboard:activity')) as Array<{ kind: string; what: string; ok: boolean }>;
  expect(activity.find((one) => one.kind === 'model')).toMatchObject({ what: 'Claude · Claude Haiku 5.5 · a new widget', ok: true });
  // ⌘Z takes the add back.
  await mozel.chrome.keyboard.press('Meta+z');
  await expect(part(made.id)).toHaveCount(0);
  await mozel.chrome.keyboard.press('Meta+Shift+z');
  await expect(part(made.id)).toHaveCount(1);
});

test('Cancel after the preview adds nothing; one that must be allowed first is shown with sample values and the Allow it will ask for, fetched from nowhere; Change Words goes back to the words', async () => {
  const card = await openCard();
  const count = (await view()).board.widgets.length;
  await card.locator('.dmk-text').fill('Memory again');
  fake.nextAnswer(answer('Memory again'));
  await card.getByRole('button', { name: 'Make Widget' }).click();
  await expect(card.locator('.dmk-review')).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Cancel' }).click();
  await expect(card).toHaveCount(0);
  expect((await view()).board.widgets).toHaveLength(count);
  expect((await view()).board.widgets.some((one) => one.title === 'Memory again')).toBe(false);
  // A feed on the web (CISA's list): not read for the preview, since it waits for a leave; sample rows in its shape, and
  // the words of the Allow it will show on its face.
  const again = await openCard();
  await again.locator('.dmk-text').fill('The newest exploited vulnerabilities');
  const kev = structuredClone(BUILT_IN.find((spec) => spec.id === 'w-kev')!) as unknown as Record<string, unknown>;
  fake.nextAnswer(JSON.stringify({ widget: { ...kev, id: 'w-kev', title: 'Exploited' } }));
  const fetches = (await bridge('dashboard:activity') as Array<{ kind: string }>).filter((one) => one.kind === 'fetch').length;
  await again.getByRole('button', { name: 'Make Widget' }).click();
  const review = again.locator('.dmk-review');
  await expect(review).toBeVisible({ timeout: 30_000 });
  await expect(review.locator('.dmk-tag')).toHaveText('Sample values');
  await expect(review.locator('.dmk-part .wg-body')).toContainText('Sample row 1');
  await expect(review.locator('.dmk-ask')).toContainText('Before it reads, it asks on its face:');
  await expect(review.locator('.dmk-ask')).toContainText('www.cisa.gov');
  await expect(review.locator('.dmk-plan dd').nth(1)).toHaveText('www.cisa.gov');
  expect((await bridge('dashboard:activity') as Array<{ kind: string }>).filter((one) => one.kind === 'fetch').length).toBe(fetches);
  await photograph('make-preview-ask', '.dash-maker');
  // Change Words: the words as they were, the keyboard in them; the proposal is dropped.
  await again.getByRole('button', { name: 'Change Words' }).click();
  await expect(again.locator('.dmk-form')).toBeVisible();
  await expect(again.locator('.dmk-review')).toBeHidden();
  await expect(again.locator('.dmk-text')).toHaveValue('The newest exploited vulnerabilities');
  await expect(again.locator('.dmk-text')).toBeFocused();
  await mozel.chrome.keyboard.press('Escape');
  await expect(again).toHaveCount(0);
  expect((await view()).board.widgets).toHaveLength(count);
});

test('an answer that does not fit the spec is said in the card in the check’s words, and nothing is added; with the host off the card says where to turn it on', async () => {
  const card = await openCard();
  const count = (await view()).board.widgets.length;
  await card.locator('.dmk-text').fill('Run ls in my home folder');
  fake.nextAnswer(JSON.stringify({ widget: { title: 'Files', sources: [{ id: 'x', kind: 'shell', command: 'ls' }], shape: 'items', view: { form: 'list' }, refresh: { every: '1h' } } }));
  await card.getByRole('button', { name: 'Make Widget' }).click();
  await expect(card.locator('.dmk-said')).toHaveText(/^The widget Claude · Claude Haiku 5\.5 made does not fit: sources\[0\]\.kind: expected one of/, { timeout: 30_000 });
  await expect(card.getByRole('button', { name: 'Make Widget' })).toBeEnabled();
  expect((await view()).board.widgets).toHaveLength(count);
  await mozel.chrome.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  // T3 off: nothing is launched, the card says so in words that name the setting.
  await bridge('settings:set', { t3: false });
  if (!(await mozel.chrome.locator('.dash-head .dash-add').isVisible())) await mozel.chrome.locator('.sidebar .dash-open').click();
  const again = await openCard();
  const before = launches().length;
  await again.locator('.dmk-text').fill('Memory by app');
  await again.getByRole('button', { name: 'Make Widget' }).click();
  await expect(again.locator('.dmk-said')).toHaveText(/T3 Code is off.*Mozel’s own AI for dashboard widgets is set in Settings › Agents/, { timeout: 15_000 });
  expect(launches()).toHaveLength(before);
  expect((await view()).board.widgets).toHaveLength(count);
});
