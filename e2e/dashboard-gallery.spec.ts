// The dashboard's gallery and its stock prices. The gallery: a dashboard preset put in place of the board and taken back
// by Undo; a ready-made widget added; the board kept as a dashboard of one's own and applied again; Mozel's preset
// hidden and shown again; one's own deleted and put back. Stock prices come only through the AI chosen for widgets, the
// T3 stand-in (e2e/fixtures/t3-fake.mjs): asked on the widget's face first, one short helper thread per read, no real
// agent. Mozel itself asks no quote service: every address the dashboard fetches goes to a local stand-in
// (MOZEL_FEED_BASE, a build from source only), which sees no request for a price. MOZEL_DASH_PACE makes a test's
// minutes seconds. Pictures of the gallery and the stocks in both looks go to MOZEL_SHOTS when it is set.
import http from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { launchMozel, wordsOnGlass, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

test.describe.configure({ mode: 'serial' });

let mozel: App;
let fake: FakeT3;
let profile = '';
let launchOptions: Parameters<typeof launchMozel>[1] = {};
const DAY = 86_400_000;
/** A day `n` days back, as the app dates its closes (UTC). */
const dayAgo = (n: number): string => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);
/** The month five years back, where 5Y begins. */
const fiveYearsBack = (): string => {
  const at = new Date();
  at.setUTCFullYear(at.getUTCFullYear() - 5);
  return at.toISOString().slice(0, 7);
};
/**
 * The AI's answer, as the stand-in plays it: each symbol's price now and its daily closes of three months (with `year`, of
 * a year), or its monthly closes of five years (`months`), or from 1990 (`max`). NONE is not found.
 */
const answer = (symbols: readonly string[], year: boolean, months = false, max = false) => {
  const now = new Date().toISOString();
  const rows: Record<string, { price: number; currency: string; daily: Array<[string, number]>; year: Array<[string, number]>; monthly: Array<[string, number]> }> = {
    NVDA: { price: 181.2, currency: 'USD', daily: [[dayAgo(100), 120], [dayAgo(60), 150], [dayAgo(20), 160], [dayAgo(1), 178.4]], year: [[dayAgo(370), 90], [dayAgo(200), 100]], monthly: [[fiveYearsBack(), 100], ['2024-01', 150], ['2025-06', 170]] },
    '7203.T': { price: 2841, currency: 'JPY', daily: [[dayAgo(100), 3000], [dayAgo(1), 2870]], year: [[dayAgo(370), 3100]], monthly: [[fiveYearsBack(), 2000], ['2025-06', 2600]] },
    'EURUSD=X': { price: 1.084, currency: 'USD', daily: [[dayAgo(1), 1.08]], year: [[dayAgo(370), 1.074]], monthly: [[fiveYearsBack(), 1.2], ['2025-06', 1.1]] },
    '^SPX': { price: 6120.4, currency: 'USD', daily: [[dayAgo(1), 6100]], year: [[dayAgo(370), 5000]], monthly: [[fiveYearsBack(), 4500], ['2025-06', 6000]] },
    AAPL: { price: 231.55, currency: 'USD', daily: [[dayAgo(60), 222], [dayAgo(1), 230]], year: [[dayAgo(370), 190], [dayAgo(180), 205]], monthly: [[fiveYearsBack(), 150]] },
    'BTC-USD': { price: 98765.43, currency: 'USD', daily: [[dayAgo(30), 91000], [dayAgo(1), 99000]], year: [[dayAgo(370), 60000], [dayAgo(250), 72000], [dayAgo(120), 65000]], monthly: [[fiveYearsBack(), 57000]] },
    '9984.T': { price: 9876, currency: 'JPY', daily: [[dayAgo(45), 10400], [dayAgo(1), 9900]], year: [[dayAgo(370), 7800], [dayAgo(200), 8900]], monthly: [[fiveYearsBack(), 6000]] },
    '^NKX': { price: 38512.1, currency: 'JPY', daily: [[dayAgo(10), 38900], [dayAgo(1), 38400]], year: [[dayAgo(370), 39500], [dayAgo(90), 36200]], monthly: [[fiveYearsBack(), 29000]] },
  };
  return {
    quotes: symbols.map((symbol) => {
      const row = rows[symbol];
      if (!row) return { symbol, price: null };
      if (months || max) return { symbol, price: row.price, currency: row.currency, time: now, monthly: [...(max ? [['1990-01', 50] as [string, number]] : []), ...row.monthly] };
      return { symbol, price: row.price, currency: row.currency, time: now, daily: [...(year ? row.year : []), ...row.daily] };
    }),
  };
};
let feeds: http.Server;
/** Every request the dashboard made of the web, as the stand-in saw it. */
const feedLog: string[] = [];
const shots = process.env['MOZEL_SHOTS'] ?? '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
type View = { board: { order: string[]; widgets: Array<{ id: string; title: string; sources: Array<{ kind: string; symbols?: string[] }>; refresh: { every: string } }> }; gallery: { boards: Array<{ id: string; name: string; mine: boolean; hidden: boolean }>; widgets: Array<{ id: string; name: string; mine: boolean; hidden: boolean }> } };
const view = () => bridge('dashboard:get') as Promise<View>;
const part = (id: string) => mozel.chrome.locator(`.dash-board > .wg[data-widget="${id}"]`);
const gallery = () => mozel.chrome.getByRole('dialog', { name: 'Add' });
/** A request that asks for prices: a quote service's paths and query words (Stooq's /q/l/?s=, Yahoo's /v7/finance/quote, …). */
const priceAsks = () => feedLog.filter((url) => /\/q\/|quote|finance|[?&](s|symbols?)=/i.test(url));
const launches = () => fake.commands.filter((one) => one['type'] === 'launchThread');

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-dash-gallery-')));
  feeds = http.createServer((req, res) => {
    feedLog.push(req.url ?? '');
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => feeds.listen(0, '127.0.0.1', resolve));
  const address = feeds.address();
  const feedBase = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25 });
  profile = path.join(base, 'profile');
  launchOptions = { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200', MOZEL_FEED_BASE: feedBase, MOZEL_DASH_PACE: '60', MOZEL_OWN_AGENDA: '1' } };
  mozel = await launchMozel(profile, launchOptions);
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false }, t3: true });
  await bridge('t3:pair', { link: fake.pairingLink() });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: 1600, height: 1000 }));
  await mozel.chrome.locator('.sidebar .dash-open').click();
  await expect(mozel.chrome.locator('.dash-board > .wg[data-widget]')).not.toHaveCount(0);
  if (shots) mkdirSync(shots, { recursive: true });
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  await new Promise<void>((resolve) => feeds?.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

/** Add (+), on a tab. */
const openGallery = async (tab: 'Widgets' | 'Make' | 'Boards' = 'Boards') => {
  const { chrome } = mozel;
  await chrome.locator('.dash-head .dash-add').click();
  await expect(gallery()).toBeVisible();
  await gallery().getByRole('tab', { name: tab }).click();
  return gallery();
};

const photograph = async (name: string, scope: string) => {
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

test('a dashboard preset: seven for seven uses, each its layout drawn small; Apply puts it in place of the board, and Undo puts the board back', async () => {
  const { chrome } = mozel;
  const before = (await view()).board.order;
  const card = await openGallery();
  await expect(card.getByRole('tab', { name: 'Boards' })).toHaveAttribute('aria-selected', 'true');
  await expect(card.locator('.dgl-card.board .dgl-name')).toHaveText(['Developer', 'Morning Briefing', 'Investor', 'Daily Life', 'Writer & Research', 'Agent Pilot', 'Calm']);
  // Each card is the board drawn small: a real face per part, the Launcher's band among them.
  await expect(card.locator('[data-preset="p-investor"] .mini-board > .mini-part')).toHaveCount(7);
  await expect(card.locator('[data-preset="p-investor"] .mini-board > .mini-launch')).toHaveCount(1);
  await expect(card.locator('[data-preset="p-investor"] .mini-board > .mini-part[data-form="sparkline"]')).toHaveCount(2);
  await photograph('gallery-dashboards', '.dash-gallery');
  // Its words hold the floor in both looks.
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await chrome.waitForTimeout(400);
    const read = await wordsOnGlass(chrome, '.dash-gallery', BEHIND_GROUNDS[scheme]);
    expect(read.lines, scheme).toBeGreaterThanOrEqual(20);
    expect(read.low, `${scheme}: ${read.which}`).toBeGreaterThanOrEqual(4.5);
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await card.locator('[data-preset="p-investor"]').getByRole('button', { name: 'Apply' }).click();
  await expect(gallery()).toHaveCount(0);
  await expect(chrome.locator('.dash-toast')).toContainText('“Investor” is your board now');
  // A preset has no places of its own: this window places it once as the grid packs it, and keeps that.
  await expect.poll(async () => ((await view()).board as unknown as { grid: { columns: number } | null }).grid?.columns ?? 0).toBe(4);
  await expect.poll(async () => (await view()).board.widgets.map((one) => one.title)).toEqual(['Stocks', 'Markets', 'Calendar', 'To-dos', 'Watch notes', 'Market desk']);
  // The board before is kept: Undo (the line's) puts it back as it was; ⇧⌘Z puts Investor back again.
  await chrome.locator('.dash-toast-undo').click();
  await expect.poll(async () => (await view()).board.order).toEqual(before);
  await chrome.locator('.dash-board').click({ position: { x: 5, y: 5 } });
  await chrome.keyboard.press('Meta+Shift+z');
  await expect.poll(async () => (await view()).board.widgets.map((one) => one.title)).toEqual(['Stocks', 'Markets', 'Calendar', 'To-dos', 'Watch notes', 'Market desk']);
  // And the last board is in the gallery, to put back by a press too.
  const again = await openGallery();
  await expect(again.locator('[data-preset="d-last"] .dgl-name')).toHaveText('Your last board');
  await again.locator('[data-preset="d-last"]').getByRole('button', { name: 'Put Back' }).click();
  await expect.poll(async () => (await view()).board.order).toEqual(before);
});

test('a ready-made widget from the Widgets shelf goes on the board; Mozel’s own once; the board kept under a name and applied again', async () => {
  const card = await openGallery('Widgets');
  // Every card is the widget drawn small: with what it read when it is on the board, else sample values.
  await expect(card.locator('[data-preset="t-hn"] .mini-part[data-form="list"]')).toHaveCount(1);
  await expect(card.locator('[data-preset="t-hn"] .dgl-tag')).toHaveText('Sample');
  await expect(card.locator('[data-preset="t-markets"] .mini-part[data-form="sparkline"]')).toHaveCount(1);
  await expect(card.locator('[data-preset="w-prs"] .dgl-add')).toHaveText('On the Board');
  // Mozel's own once on a board: its button shows the part there, it never adds a second.
  await expect(card.locator('[data-preset="w-prs"] .dgl-add')).toHaveAttribute('title', 'It is on the board already: show it');
  await photograph('gallery-widgets', '.dash-gallery');
  // Make: each card shows what it makes (a Note, Links, a ticker drawn small); New Widget… takes typed words.
  await card.getByRole('tab', { name: 'Make' }).click();
  await expect(card.locator('.dgl-card.make .mini-part')).toHaveCount(3);
  await photograph('add-make', '.dash-gallery');
  await card.getByRole('tab', { name: 'Widgets' }).click();
  await card.locator('[data-preset="t-agents"]').getByRole('button', { name: 'Add' }).click();
  const added = (await view()).board.widgets.find((one) => one.title === 'Agents at work')!;
  expect(added.id).toMatch(/^w-u-/);
  await expect(part(added.id)).toBeVisible();
  // The board as it is now, kept as a board of one's own: ⋯ › Save Board….
  await mozel.chrome.locator('.dash-head .dash-more').click();
  await mozel.chrome.locator('.dash-menu-row', { hasText: /^Save Board…$/ }).click();
  const save = mozel.chrome.getByRole('dialog', { name: 'Save Board' });
  await expect(save.locator('.dgl-field')).toBeFocused();
  await save.locator('.dgl-field').fill('My desk');
  await save.locator('.dgl-field').press('Enter');
  await expect(save).toHaveCount(0);
  await expect(mozel.chrome.locator('.dash-toast')).toContainText('Saved “My desk” in Add › Boards');
  const shelf = await openGallery('Boards');
  const mine = (await view()).gallery.boards.find((one) => one.name === 'My desk')!;
  // Its card draws one's own parts from their specs.
  await expect(shelf.locator(`[data-preset="${mine.id}"] .mini-board > .mini-part:not(.mini-launch)`)).not.toHaveCount(0);
  expect(mine.mine).toBe(true);
  await expect(shelf.locator(`[data-preset="${mine.id}"] .dgl-remove`)).toHaveText('Delete');
  const order = (await view()).board.order;
  await shelf.locator('[data-preset="p-calm"]').getByRole('button', { name: 'Apply' }).click();
  await expect.poll(async () => (await view()).board.widgets.length).toBe(2);
  const back = await openGallery();
  await back.locator(`[data-preset="${mine.id}"]`).getByRole('button', { name: 'Apply' }).click();
  await expect.poll(async () => (await view()).board.order).toEqual(order);
});

test('Mozel’s preset is hidden and shown again; the user’s own is deleted, and Undo puts it back', async () => {
  const { chrome } = mozel;
  const card = await openGallery();
  await card.locator('[data-preset="p-developer"]').getByRole('button', { name: 'Hide' }).click();
  await expect(card.locator('[data-preset="p-developer"]')).toHaveCount(0);
  await expect(chrome.locator('.dash-toast')).toContainText('Hid “Developer”');
  await card.getByRole('button', { name: 'Show Hidden (1)' }).click();
  await expect(card.locator('[data-preset="p-developer"]')).toHaveCount(1);
  const mine = (await view()).gallery.boards.find((one) => one.name === 'My desk')!;
  await card.locator(`[data-preset="${mine.id}"]`).getByRole('button', { name: 'Delete' }).click();
  await expect(card.locator(`[data-preset="${mine.id}"]`)).toHaveCount(0);
  await expect(chrome.locator('.dash-toast')).toContainText('Deleted “My desk”');
  await chrome.locator('.dash-toast-undo').click();
  await expect.poll(async () => (await view()).gallery.boards.some((one) => one.id === mine.id)).toBe(true);
});

test('Stocks…: one source, the user’s AI, said where the symbols are written; paces from 15 minutes to a day, or by hand', async () => {
  const { chrome } = mozel;
  await (await openGallery('Make')).locator('[data-part="new-stocks"]').click();
  const card = chrome.getByRole('dialog', { name: 'New Stocks' });
  await expect(card.locator('.dmk-symbols')).toBeFocused();
  // No choice of source: who looks the prices up is said in a line, and the paces under 15 minutes are not offered.
  await expect(card.locator('[data-part^="dmk-via"]')).toHaveCount(0);
  await expect(card.locator('.dmk-where')).toHaveText('Your AI for dashboard widgets (Settings › Agents) looks the prices up through its host: one run each refresh, every 15 minutes at most. Mozel itself asks no quote service.');
  await expect(card.locator('[data-part="dmk-paces"] .back-chip:not([hidden])')).toHaveText(['15 min', '1 h', '6 h', 'Daily', 'By hand']);
  await expect(card.locator('[data-part="dmk-every-1h"]')).toHaveAttribute('aria-pressed', 'true');
  await card.locator('.dmk-symbols').fill('aapl, <b>');
  await card.getByRole('button', { name: 'Add to Board' }).click();
  await expect(card.locator('.dmk-said')).toHaveText('Not a symbol, or past the 8 a widget shows: <b>');
  await card.getByRole('button', { name: 'Cancel' }).click();
  await expect(card).toHaveCount(0);
});

test('stocks through the AI the user chose: asked first, as a run; one helper thread with the symbols, its answer drawn; no request for a price', async () => {
  const { chrome } = mozel;
  const card = await openGallery();
  await card.getByRole('tab', { name: 'Widgets' }).click();
  await expect(card.locator('[data-preset="t-stocks-ai"]')).toHaveCount(0);
  await card.locator('[data-preset="t-stocks"]').getByRole('button', { name: 'Add…' }).click();
  const maker = chrome.getByRole('dialog', { name: 'New Stocks' });
  await expect(maker.locator('[data-part="dmk-every-1h"]')).toHaveAttribute('aria-pressed', 'true');
  await maker.locator('.dmk-symbols').fill('NVDA, 7203.T, none');
  await maker.locator('[data-part="dmk-size-L"]').click();
  await maker.getByRole('button', { name: 'Add to Board' }).click();
  await expect(maker).toHaveCount(0);
  const made = (await view()).board.widgets.find((one) => one.sources[0]?.kind === 'quotes')!;
  expect([made.sources[0], made.refresh.every]).toEqual([{ id: 'q', kind: 'quotes', symbols: ['NVDA', '7203.T', 'NONE'] }, '1h']);
  await expect(part(made.id).locator('.wg-ask')).toContainText('Ask your AI for dashboard widgets to look the prices up (one run each time)');
  const before = launches().length;
  await chrome.waitForTimeout(1_000);
  expect(launches()).toHaveLength(before);
  fake.nextAnswer(JSON.stringify(answer(['NVDA', '7203.T', 'NONE'], false)));
  await part(made.id).getByRole('button', { name: 'Allow' }).click();
  await expect(part(made.id).locator('.wtk-row')).toHaveCount(3, { timeout: 30_000 });
  expect(launches()).toHaveLength(before + 1);
  const launched = JSON.stringify(launches().at(-1)!);
  expect(launched).toContain('NVDA, 7203.T, NONE');
  expect(launches().at(-1)!['title']).toBe('Mozel asks: prices of NVDA, 7203.T, NONE');
  const first = part(made.id).locator('.wtk-row').first();
  await expect(first.locator('.wtk-sym')).toHaveText('NVDA');
  // The change over the period the widget shows (3M at first): from the first close of the period to the price.
  expect(launched).toContain(`daily closes from `);
  await expect(first.locator('.wtk-chg')).toHaveText('▲+51.00%');
  await expect(first).toHaveAttribute('aria-label', 'NVDA: 181.20 USD, +51.00% over three months');
  await expect(first.locator('.wtk-line')).toHaveCount(1);
  await expect(part(made.id).locator('.wtk-row').nth(1).locator('.wtk-chg')).toHaveText('▼−5.30%');
  await expect(part(made.id).locator('.wtk-row').nth(2).locator('.wtk-price')).toHaveText('—');
  const activity = (await bridge('dashboard:activity')) as Array<{ kind: string; what: string; ok: boolean }>;
  expect(activity.find((one) => one.kind === 'model' && one.what.endsWith('prices of 3 symbols and their 3M closes'))).toMatchObject({ ok: true });
  expect(activity.filter((one) => one.kind === 'fetch' && /quote|symbol|price/i.test(one.what))).toEqual([]);
  // Mozel itself asked no one for a price: the stand-in that every dashboard fetch goes to saw none.
  expect(priceAsks()).toEqual([]);
  // The numbers hold the floor in both looks.
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await chrome.waitForTimeout(400);
    const read = await wordsOnGlass(chrome, `.dash-board > .wg[data-widget="${made.id}"] .wtk`, BEHIND_GROUNDS[scheme]);
    expect(read.lines, scheme).toBeGreaterThanOrEqual(6);
    expect(read.low, `${scheme}: ${read.which}`).toBeGreaterThanOrEqual(4.5);
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  // Its back: the symbols, no choice of source; the paces under fifteen minutes are not offered; Save to Widgets keeps it.
  await part(made.id).locator('.wg-more').click();
  await expect(part(made.id).locator('.wg-back [data-part^="via-"]')).toHaveCount(0);
  await expect(part(made.id).locator('.wg-back [data-part="every-5m"]')).toHaveAttribute('aria-disabled', 'true');
  await part(made.id).locator('.wg-back [data-part="save-to-gallery"]').click();
  await expect(part(made.id).locator('.wg-back .back-said')).toHaveText('Saved to Widgets');
  await expect.poll(async () => (await view()).gallery.widgets.filter((one) => one.mine).map((one) => one.name)).toEqual(['Stocks']);
  await part(made.id).locator('.wg-back .back-done').click();
  await photograph('stocks-ai', `.dash-board > .wg[data-widget="${made.id}"]`);
});

test('the refresh pace is the user’s: set to an hour on its back, it waits; and still no request for a price', async () => {
  const { chrome } = mozel;
  const made = (await view()).board.widgets.find((one) => one.sources[0]?.kind === 'quotes')!;
  await part(made.id).locator('.wg-more').click();
  await expect(part(made.id).locator('.wg-back [data-part="every-live"]')).toHaveAttribute('aria-disabled', 'true');
  await part(made.id).locator('.wg-back [data-part="every-1h"]').click();
  await expect.poll(async () => (await view()).board.widgets.find((one) => one.id === made.id)!.refresh.every).toBe('1h');
  await part(made.id).locator('.wg-back .back-done').click();
  await chrome.waitForTimeout(1_200);
  const held = launches().length;
  await chrome.waitForTimeout(4_500);
  // An hour is a minute here: no run in four and a half seconds.
  expect(launches()).toHaveLength(held);
  expect(priceAsks()).toEqual([]);
});

/** A row's line: how many points it draws (none when it has no line). */
const pointsOf = async (row: ReturnType<typeof part>) => (await row.locator('.wtk-line polyline').evaluateAll((lines) => lines[0]?.getAttribute('points') ?? '')).split(' ').filter(Boolean).length;
const stockRow = (id: string, i: number) => part(id).locator('.wtk-row').nth(i);

test('the period switch: 1W to Max in the widget; a period read once is drawn with no ask, one not read asks once; kept over a restart', async () => {
  test.setTimeout(180_000);
  const { chrome } = mozel;
  const made = (await view()).board.widgets.find((one) => one.sources[0]?.kind === 'quotes')!;
  const periods = part(made.id).getByRole('radiogroup', { name: 'Period of “Stocks”' });
  await expect(periods.getByRole('radio')).toHaveText(['1W', '1M', '3M', '1Y', '5Y', 'Max']);
  await expect(periods.getByRole('radio', { name: '3M' })).toHaveAttribute('aria-checked', 'true');
  expect(await pointsOf(stockRow(made.id, 0))).toBe(5);
  // By hand only, here: no read of its own pace comes between the presses and the asks counted (an hour is a minute here).
  await bridge('dashboard:set-refresh', { id: made.id, every: 'manual' });
  const before = launches().length;
  // 1M lies inside the three months read: every row changes, nothing is asked.
  await periods.getByRole('radio', { name: '1M' }).click();
  await expect(stockRow(made.id, 0).locator('.wtk-chg')).toHaveText('▲+20.80%');
  await expect(stockRow(made.id, 0)).toHaveAttribute('aria-label', 'NVDA: 181.20 USD, +20.80% over a month');
  expect(await pointsOf(stockRow(made.id, 0))).toBe(4);
  await expect(stockRow(made.id, 1).locator('.wtk-chg')).toHaveText('▼−5.30%');
  expect(await pointsOf(stockRow(made.id, 1))).toBe(3);
  // By the keyboard: one stop, ← to 1W; the keyboard stays on the choice when the face is drawn again.
  await periods.getByRole('radio', { name: '1M' }).focus();
  await chrome.keyboard.press('ArrowLeft');
  await expect(stockRow(made.id, 0).locator('.wtk-chg')).toHaveText('▲+13.25%');
  await expect(periods.getByRole('radio', { name: '1W' })).toHaveAttribute('aria-checked', 'true');
  await expect(periods.getByRole('radio', { name: '1W' })).toBeFocused();
  await expect(periods.getByRole('radio', { name: '1W' })).toHaveAttribute('tabindex', '0');
  expect(await pointsOf(stockRow(made.id, 0))).toBe(3);
  await chrome.waitForTimeout(1_000);
  expect(launches()).toHaveLength(before);
  expect(((await view()).board.widgets.find((one) => one.id === made.id) as unknown as { view: { period?: string } }).view.period).toBe('1W');
  // 1Y was not read: one ask for the year's closes, said on the face while it is under way.
  fake.nextAnswer(JSON.stringify(answer(['NVDA', '7203.T', 'NONE'], true)));
  await periods.getByRole('radio', { name: '1Y' }).click();
  await expect(part(made.id).locator('.wtk-note')).toHaveText('Asking your AI for the 1Y closes…');
  await expect(stockRow(made.id, 0).locator('.wtk-chg')).toHaveText('▲+101.33%', { timeout: 30_000 });
  await expect(part(made.id).locator('.wtk-note')).toHaveCount(0);
  expect(launches()).toHaveLength(before + 1);
  expect(JSON.stringify(launches().at(-1)!)).toContain(`daily closes from ${dayAgo(365)}`);
  expect(await pointsOf(stockRow(made.id, 0))).toBe(7);
  // Back to 3M: drawn from what was read, no ask.
  await periods.getByRole('radio', { name: '3M' }).click();
  await expect(stockRow(made.id, 0).locator('.wtk-chg')).toHaveText('▲+51.00%');
  await periods.getByRole('radio', { name: '1Y' }).click();
  await expect(stockRow(made.id, 0).locator('.wtk-chg')).toHaveText('▲+101.33%');
  await chrome.waitForTimeout(800);
  expect(launches()).toHaveLength(before + 1);
  // 5Y: an answer without the months is not a 5Y: no line, no change, said in words; asked once, not again at once.
  fake.nextAnswer(JSON.stringify({ quotes: [{ symbol: 'NVDA', price: 181.2, currency: 'USD', time: new Date().toISOString() }] }));
  await periods.getByRole('radio', { name: '5Y' }).click();
  await expect(part(made.id).locator('.wtk-note .wtk-note-words')).toHaveText('No 5Y closes yet', { timeout: 30_000 });
  await expect(stockRow(made.id, 0).locator('.wtk-chg')).toHaveText('');
  expect(await pointsOf(stockRow(made.id, 0))).toBe(0);
  await expect(stockRow(made.id, 0).locator('.wtk-price')).toHaveText('181.20USD');
  expect(launches()).toHaveLength(before + 2);
  await periods.getByRole('radio', { name: '1Y' }).click();
  await periods.getByRole('radio', { name: '5Y' }).click();
  await chrome.waitForTimeout(800);
  expect(launches()).toHaveLength(before + 2);
  // Ask Now is a press of one's own: asked at once.
  fake.nextAnswer(JSON.stringify(answer(['NVDA', '7203.T', 'NONE'], false, true)));
  await part(made.id).locator('[data-part="period-ask"]').click();
  await expect(stockRow(made.id, 0).locator('.wtk-chg')).toHaveText('▲+81.20%', { timeout: 30_000 });
  expect(launches()).toHaveLength(before + 3);
  expect(JSON.stringify(launches().at(-1)!)).toContain('monthly closes (the last close of each month) from');
  expect(await pointsOf(stockRow(made.id, 0))).toBe(4);
  // The words hold the floor in every style and both looks, the switch's among them.
  for (const style of ['quiet-desk', 'star-chart', 'mission', 'morning-paper', 'sumi-night'] as const) {
    await bridge('settings:set', { dashboardStyle: style });
    await expect(chrome.locator('.dash')).toHaveAttribute('data-ds', style);
    for (const scheme of ['dark', 'light'] as const) {
      await chrome.emulateMedia({ colorScheme: scheme });
      await bridge('settings:set', { theme: scheme });
      await chrome.waitForTimeout(400);
      // Read where it is in sight whole (a style with taller rows reaches past the window's foot), the pointer away from it.
      await chrome.mouse.move(5, 5);
      await part(made.id).scrollIntoViewIfNeeded();
      const read = await wordsOnGlass(chrome, `.dash-board > .wg[data-widget="${made.id}"] :is(.wh > .wtk-periods, .wg-body)`, BEHIND_GROUNDS[scheme]);
      // The six chips, and the rows' words.
      expect(read.lines, `${style} ${scheme}`).toBeGreaterThanOrEqual(18);
      expect(read.low, `${style} ${scheme}: ${read.which}`).toBeGreaterThanOrEqual(4.5);
    }
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system', dashboardStyle: 'quiet-desk' });
  // Quit and open again: the period is the widget's, and what was read is kept (the next read asks for no closes).
  await periods.getByRole('radio', { name: '1Y' }).click();
  await expect(stockRow(made.id, 0).locator('.wtk-chg')).toHaveText('▲+101.33%');
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  await mozel.close();
  fake.nextAnswer(JSON.stringify({ quotes: [{ symbol: 'NVDA', price: 181.2, currency: 'USD', time: new Date().toISOString() }, { symbol: '7203.T', price: 2841, currency: 'JPY', time: new Date().toISOString() }, { symbol: 'NONE', price: null }] }));
  const asked = launches().length;
  mozel = await launchMozel(profile, launchOptions);
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: 1600, height: 1000 }));
  await mozel.chrome.locator('.sidebar .dash-open').click();
  const again = part(made.id).getByRole('radiogroup', { name: 'Period of “Stocks”' });
  await expect(again.getByRole('radio', { name: '1Y' })).toHaveAttribute('aria-checked', 'true', { timeout: 20_000 });
  await expect(stockRow(made.id, 0).locator('.wtk-chg')).toHaveText('▲+101.33%');
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');
  // Read on opening when its last read is a minute old; else asked for here, as Refresh Now does.
  await mozel.chrome.waitForTimeout(3_000);
  if (launches().length === asked) await bridge('dashboard:refresh', { id: made.id });
  await expect.poll(() => launches().length, { timeout: 30_000 }).toBe(asked + 1);
  expect(JSON.stringify(launches().at(-1)!)).toContain('No history is needed this time');
  await expect(stockRow(made.id, 0).locator('.wtk-chg')).toHaveText('▲+101.33%');
  expect(priceAsks()).toEqual([]);
});

test('the period switch at each size, with the longest symbol: six chips from Medium, one chip that steps on at Small', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  const made = (await view()).board.widgets.find((one) => one.sources[0]?.kind === 'quotes')!;
  // A new symbol has no year of closes: asked for it, with the rest.
  fake.nextAnswer(JSON.stringify(answer(['NVDA', 'EURUSD=X', '7203.T', '^SPX'], true)));
  await bridge('dashboard:set-quotes', { id: made.id, symbols: ['NVDA', 'EURUSD=X', '7203.T', '^SPX'] });
  await expect(stockRow(made.id, 1).locator('.wtk-sym')).toHaveText('EURUSD=X', { timeout: 30_000 });
  await expect(stockRow(made.id, 1).locator('.wtk-chg')).toHaveText('▲+0.93%', { timeout: 30_000 });
  expect(JSON.stringify(launches().at(-1)!)).toContain(`daily closes from ${dayAgo(365)}`);
  const sizes = ['L', 'M', 'S'] as const;
  for (const size of sizes) {
    // Its sizes are on its back (in a head with the chips, the toolbar keeps Edit and Remove only).
    await part(made.id).locator('.wg-more').click();
    await part(made.id).locator(`.wg-back .back-chip[data-part="size-${size}"]`).click();
    await expect(part(made.id)).toHaveClass(new RegExp(`size-${size}`));
    await part(made.id).locator('.wg-back .back-done').click();
    await chrome.mouse.move(5, 5);
    // The chips stay on one line, inside the widget, and no row's words are cut but the symbol at Small.
    const box = await chrome.evaluate((id) => {
      const el = document.querySelector(`.dash-board > .wg[data-widget="${id}"]`)!;
      const bar = el.querySelector('.wtk-periods')!.getBoundingClientRect();
      const wg = el.getBoundingClientRect();
      const chips = [...el.querySelectorAll('.wtk-period')].map((one) => one.getBoundingClientRect().top);
      const cut = [...el.querySelectorAll('.wtk-price, .wtk-chg, .wtk-period')].filter((one) => (one as HTMLElement).scrollWidth > (one as HTMLElement).clientWidth + 1).length;
      return { inside: bar.left >= wg.left && bar.right <= wg.right, rows: new Set(chips).size, chips: chips.length, cut };
    }, made.id);
    expect(box, size).toEqual({ inside: true, rows: 1, chips: size === 'S' ? 1 : 6, cut: 0 });
    // From Medium the chips stand in the head, after the title; the toolbar that comes with the pointer never lies over them.
    await expect(part(made.id).locator(size === 'S' ? '.wg-body > .wtk-periods' : '.wh > .wtk-periods')).toHaveCount(1);
    await part(made.id).locator('.wt').hover();
    await expect(part(made.id).locator('.wg-tools')).toHaveCSS('opacity', '1');
    const over = await chrome.evaluate((id) => {
      const el = document.querySelector(`.dash-board > .wg[data-widget="${id}"]`)!;
      const a = el.querySelector('.wg-tools')!.getBoundingClientRect();
      return [...el.querySelectorAll('.wtk-period')].some((chip) => {
        const b = chip.getBoundingClientRect();
        return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      });
    }, made.id);
    expect(over, size).toBe(false);
    await chrome.mouse.move(5, 5);
    if (shots) {
      for (const style of ['quiet-desk', 'mission', 'sumi-night'] as const) {
        await bridge('settings:set', { dashboardStyle: style });
        await photograph(`stocks-period-${size}-${style}`, `.dash-board > .wg[data-widget="${made.id}"]`);
      }
      await bridge('settings:set', { dashboardStyle: 'quiet-desk' });
    }
  }
  // At Small one chip names the period and steps on: 1Y, then 5Y, which the three new symbols were never read for (one ask).
  const asked = launches().length;
  const cycle = part(made.id).locator('[data-part="period-cycle"]');
  await expect(cycle).toHaveText('1Y');
  await expect(cycle).toHaveAttribute('aria-label', 'Period: 1Y. Press for 5Y');
  fake.nextAnswer(JSON.stringify(answer(['NVDA', 'EURUSD=X', '7203.T', '^SPX'], false, true)));
  await cycle.click();
  await expect(cycle).toHaveText('5Y');
  await expect(stockRow(made.id, 0).locator('.wtk-chg')).toHaveText('▲+81.20%', { timeout: 30_000 });
  await expect(stockRow(made.id, 1).locator('.wtk-chg')).toHaveText('▼−9.67%');
  expect(launches()).toHaveLength(asked + 1);
  // By the keyboard, to Max, which was not read: one ask, as far back as the source goes; the keyboard stays on the chip.
  fake.nextAnswer(JSON.stringify(answer(['NVDA', 'EURUSD=X', '7203.T', '^SPX'], false, true, true)));
  await cycle.focus();
  await chrome.keyboard.press('Enter');
  await expect(part(made.id).locator('[data-part="period-cycle"]')).toHaveText('Max');
  await expect(part(made.id).locator('[data-part="period-cycle"]')).toBeFocused();
  await expect.poll(() => launches().length, { timeout: 30_000 }).toBe(asked + 2);
  expect(JSON.stringify(launches().at(-1)!)).toContain('as far back as your source goes');
  await expect(stockRow(made.id, 0).locator('.wtk-chg')).toHaveText('▲+262.40%', { timeout: 30_000 });
});

test('a ticker fills its box at every size: lines between the columns, rows that share the height, four rows at Medium, eight that fit', async () => {
  test.setTimeout(300_000);
  const { chrome } = mozel;
  const made = (await view()).board.widgets.find((one) => one.sources[0]?.kind === 'quotes')!;
  const four = ['NVDA', 'EURUSD=X', '7203.T', '^SPX'];
  const eight = [...four, 'AAPL', 'BTC-USD', '9984.T', '^NKX'];
  await bridge('dashboard:set-period', { id: made.id, period: '1Y' });
  await expect(part(made.id).locator('[data-part="period-cycle"]')).toHaveText('1Y');
  /** Every row's parts measured: nothing overlaps, nothing leaves the row; the line's share of the row; how full the box is. */
  const measure = () =>
    chrome.evaluate((id) => {
      const el = document.querySelector(`.dash-board > .wg[data-widget="${id}"]`)!;
      const list = el.querySelector<HTMLElement>('.wtk')!;
      const box = list.getBoundingClientRect();
      const rows = [...list.querySelectorAll<HTMLElement>(':scope > .wtk-row')].map((row) => {
        const r = row.getBoundingClientRect();
        const at = (sel: string) => row.querySelector(sel)?.getBoundingClientRect() ?? null;
        const parts = [at('.wtk-sym'), at('.wtk-line'), at('.wtk-price'), at('.wtk-chg')].filter((one): one is DOMRect => one !== null && one.width > 0);
        const overlap = parts.some((one, i) => i > 0 && one.left < parts[i - 1]!.right - 0.5);
        const outside = parts.some((one) => one.left < r.left - 0.5 || one.right > r.right + 0.5);
        const cut = [...row.querySelectorAll<HTMLElement>('.wtk-price, .wtk-chg')].some((one) => one.scrollWidth > one.clientWidth + 1);
        const line = at('.wtk-line');
        const svg = row.querySelector('.wtk-line svg');
        return { h: r.height, overlap, outside, cut, line: line && line.width > 0 ? line.width / r.width : 0, lineH: line?.height ?? 0, drawn: svg?.getAttribute('width') ? Number(svg.getAttribute('width')) : 0 };
      });
      const lines = rows.map((row) => row.line);
      const used = rows.reduce((sum, row) => sum + row.h, 0) + (list.querySelector(':scope > .wg-rest')?.getBoundingClientRect().height ?? 0);
      return { rows: rows.length, more: list.querySelector(':scope > .wg-rest')?.textContent ?? '', bad: rows.filter((row) => row.overlap || row.outside || row.cut).length, line: Math.min(...lines), lineH: Math.min(...rows.map((row) => row.lineH)), drawn: rows.every((row) => row.line === 0 || row.drawn > 0), full: used / box.height, tallest: Math.max(...rows.map((row) => row.h)), boxH: box.height, boxW: box.width };
    }, made.id);
  const sizeTo = async (size: 'S' | 'M' | 'L' | 'W' | 'XL') => {
    await part(made.id).locator('.wg-more').click();
    await part(made.id).locator(`.wg-back .back-chip[data-part="size-${size}"]`).click();
    await expect(part(made.id)).toHaveClass(new RegExp(`size-${size}`));
    await part(made.id).locator('.wg-back .back-done').click();
    await chrome.mouse.move(5, 5);
    await chrome.waitForTimeout(400);
  };
  const seen: Record<string, unknown> = {};
  for (const symbols of [four, eight]) {
    if (symbols === eight) {
      fake.nextAnswer(JSON.stringify(answer(eight, true)));
      await bridge('dashboard:set-quotes', { id: made.id, symbols: eight });
      await expect(part(made.id).locator('.wtk-row').first()).toBeVisible();
      await expect.poll(async () => (await bridge('dashboard:get') as { states: Record<string, { reading: boolean; data: { series: unknown[] } | null }> }).states[made.id]!.data?.series.length, { timeout: 30_000 }).toBe(8);
      await expect.poll(async () => (await bridge('dashboard:get') as { states: Record<string, { reading: boolean }> }).states[made.id]!.reading, { timeout: 30_000 }).toBe(false);
    }
    for (const size of ['S', 'M', 'L', 'W', 'XL'] as const) {
      await sizeTo(size);
      const got = await measure();
      seen[`${symbols.length} ${size}`] = got;
      expect(got.bad, `${symbols.length} ${size}: a row whose parts overlap, leave it or are cut`).toBe(0);
      // The box is used: the rows (and "and N more") take most of its height, unless every row is at its tallest.
      if (got.tallest < 119) expect(got.full, `${symbols.length} ${size} full`).toBeGreaterThan(0.85);
      if (size !== 'S') {
        expect(got.drawn, `${symbols.length} ${size} lines drawn at their size`).toBe(true);
        expect(got.lineH, `${symbols.length} ${size} line height`).toBeGreaterThanOrEqual(14);
      }
      if (size === 'W') expect(got.line, `${symbols.length} W: the line half the row`).toBeGreaterThanOrEqual(0.5);
      if (size === 'M' && symbols === four) expect([got.rows, got.more], 'M shows the four').toEqual([4, '']);
      if (size === 'L' || size === 'XL') expect(got.lineH, `${symbols.length} ${size}: tall lines`).toBeGreaterThanOrEqual(symbols === four ? 40 : 20);
      if (shots) {
        for (const style of ['quiet-desk', 'mission'] as const) {
          await bridge('settings:set', { dashboardStyle: style });
          await photograph(`fit-${symbols.length}-${size}-${style}`, `.dash-board > .wg[data-widget="${made.id}"]`);
        }
        await bridge('settings:set', { dashboardStyle: 'quiet-desk' });
      }
    }
  }
  console.log('fit', JSON.stringify(seen));
  // Eight at Extra Large hold the floor in both looks, in Quiet Desk and Mission.
  for (const style of ['quiet-desk', 'mission'] as const) {
    await bridge('settings:set', { dashboardStyle: style });
    for (const scheme of ['dark', 'light'] as const) {
      await chrome.emulateMedia({ colorScheme: scheme });
      await bridge('settings:set', { theme: scheme });
      await chrome.waitForTimeout(400);
      const read = await wordsOnGlass(chrome, `.dash-board > .wg[data-widget="${made.id}"] :is(.wh > .wtk-periods, .wg-body)`, BEHIND_GROUNDS[scheme]);
      expect(read.low, `${style} ${scheme}: ${read.which}`).toBeGreaterThanOrEqual(4.5);
    }
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system', dashboardStyle: 'quiet-desk' });
});

test('a fresh preset that waits for leaves: one button in the head lists each, in its own words, and allows them all', async () => {
  const { chrome } = mozel;
  await bridge('dashboard:apply', { id: 'p-developer' });
  const button = chrome.locator('.dash-allow-all');
  await expect(button).toBeVisible();
  const asks = (await bridge('dashboard:get')) as { states: Record<string, { ask: { key: string; says: string } | null }>; approved: string[] };
  const keys = [...new Set(Object.values(asks.states).flatMap((state) => (state.ask ? [state.ask.key] : [])))];
  expect(keys.length).toBeGreaterThanOrEqual(2);
  await expect(button).toHaveText(`Allow ${keys.length}…`);
  await button.click();
  const card = chrome.getByRole('dialog', { name: 'What the widgets ask' });
  await expect(card.locator('.dash-asks-list li')).toHaveCount(keys.length);
  await expect(card.locator('.dash-asks-allow')).toBeFocused();
  // Escape puts it away and allows nothing.
  await chrome.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  expect(((await bridge('dashboard:get')) as { approved: string[] }).approved.filter((key) => keys.includes(key))).toEqual([]);
  await button.click();
  await card.getByRole('button', { name: `Allow All ${keys.length}` }).click();
  await expect.poll(async () => ((await bridge('dashboard:get')) as { approved: string[] }).approved.filter((key) => keys.includes(key)).sort()).toEqual([...keys].sort());
  await expect(button).toHaveCount(0);
});
