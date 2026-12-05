// The dashboard's grid, like an iPhone's home screen with a few sizes, and free places that are never packed. The board
// is a grid of as many columns as its width holds (at least 200 pt each, one or an even number); every part takes one of
// five sizes (Small 1 × 1, Medium 2 × 1, Large 2 × 2, Wide 4 × 1, Extra Large 4 × 2) and stays on the cell it is put on:
// nothing slides into a gap. A drag by the head lands a part on the cell under it (the grid's cells show, the cell is
// outlined); a part of its size there trades places with it, anything else in its way moves straight down. Its corner
// handle snaps it between its sizes; its toolbar, its menu and its back name the sizes; ⌥ and an arrow move it a cell, ⇧
// and an arrow size it, at once. A board of an older form is placed once as the grid packed it. Another width fits the
// places (what crosses the edge moves, in reading order) without writing them. Undo, Lock Layout and a restart keep what
// they kept. A key never animates; a press glides; less motion fades. + offers New Widget…, a Note and Links of one's
// own; one of Mozel's own is added on a double-clicked cell or dragged out of the catalogue onto one (New Widget… in
// e2e/dashboard-make.spec.ts, against the T3 stand-in).
//
// Nothing here reaches the network or the user's own programs: gh is not given (MOZEL_GH none), the feed's widget asks
// before it fetches and is never allowed here.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { BUILT_IN, ON_REQUEST } from '../src/shared/widgets.ts';
import { fit, isFree, pack, place, readingOrder, spanIn, type Cells } from '../src/shared/dash-grid.ts';
import { launchMozel, type App } from './helpers.ts';

let mozel: App | null = null;
let base = '';
type Size = 'S' | 'M' | 'L' | 'W' | 'XL';
type View = { board: { spec: string; order: string[]; launcher: { size: Size }; locked: boolean; widgets: Array<{ id: string; title: string; layout: { size: Size }; sources: Array<Record<string, unknown>> }> } };
const bridge = (c: string, p?: unknown) => mozel!.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const view = () => bridge('dashboard:get') as Promise<View>;
const part = (id: string) => mozel!.chrome.locator(`.dash-board > .wg[data-widget="${id}"]`);
const sizeOf = (board: View['board'], id: string): Size => (id === 'launcher' ? board.launcher.size : board.widgets.find((one) => one.id === id)!.layout.size);
const sizesOf = async (): Promise<Record<string, Size>> => {
  const board = (await view()).board;
  return Object.fromEntries(board.order.map((id) => [id, sizeOf(board, id)]));
};

/** The board a profile begins with, in its order. */
const ORDER = ['w-prs', 'launcher', 'w-tokens-today', 'w-plan', 'w-tokens-daily', 'w-memory', 'w-network', 'w-advisories', 'w-kev'];

test.beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-dash-grid-')));
});

test.afterAll(async () => {
  await close();
});

async function close(): Promise<void> {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  mozel = null;
  expect(errors, errors.join('\n')).toEqual([]);
}

/** A fresh instance on a profile of its own (or the one named), `width` by 900, the dashboard in front, the pointer off the board. */
async function open(name: string, width = 1600): Promise<App> {
  await close();
  mozel = await launchMozel(path.join(base, name), { args: ['--use-mock-keychain'] });
  const { chrome, app } = mozel;
  await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: w, height: 900 }), width);
  await expect.poll(() => chrome.evaluate(() => innerWidth)).toBeGreaterThan(width - 40);
  await chrome.locator('.sidebar .dash-open').click();
  await expect(chrome.locator('.launcher-input')).toBeFocused();
  await expect(chrome.locator('.dash-board > .wg[data-widget]')).not.toHaveCount(0);
  await chrome.mouse.move(4, 600);
  return mozel;
}

/** The grid as drawn: its columns, a column's pitch and a row's in pt, the gutters. */
const grid = (page: Page) =>
  page.evaluate(() => {
    const board = document.querySelector<HTMLElement>('.dash-board')!;
    const cs = getComputedStyle(board);
    const columns = Number(document.querySelector<HTMLElement>('.dash')!.dataset['columns']);
    return { columns, u: board.getBoundingClientRect().width / columns, row: parseFloat(cs.getPropertyValue('--dash-uh')) * 8, gx: parseFloat(cs.getPropertyValue('--dash-gx')), gy: parseFloat(cs.getPropertyValue('--dash-gy')) };
  });

/** Every part's cell as drawn now (`data-cell`, "col row cols rows"), and the carry's outline as `slot`. */
const drawn = (page: Page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('.dash-board > .wg[data-widget], .dash-board > .dash-slot')].map((el) => [el.dataset['widget'] ?? 'slot', el.dataset['cell']!.split(' ').map(Number)])));

/** What the grid's packing gives for this order and these sizes at this many columns, as `drawn` reads it. */
const packed = (order: readonly string[], sizes: Record<string, Size>, columns: number): Record<string, number[]> =>
  Object.fromEntries(Object.entries(pack(order, (id) => spanIn(sizes[id] ?? 'M', columns), columns)).map(([id, c]) => [id, [c.col, c.row, c.cols, c.rows]]));

/** Whether no two cells share any of the grid. */
const apart = (cells: Record<string, number[]>): boolean => {
  const all = Object.entries(cells).filter(([id]) => id !== 'slot').map(([, c]) => c);
  return all.every((a, i) => all.every((b, j) => i === j || !(a[0]! < b[0]! + b[2]! && b[0]! < a[0]! + a[2]! && a[1]! < b[1]! + b[3]! && b[1]! < a[1]! + a[3]!)));
};

/** A point of a part (a fraction of its width and height, or a point of its title), scrolled into sight and read in one go. */
const pointOf = (page: Page, id: string, where: 'head' | 'corner' | { fx: number; fy: number }) =>
  page.evaluate(
    ([one, at]) => {
      const el = document.querySelector<HTMLElement>(`.dash-board > .wg[data-widget="${one}"]`)!;
      el.scrollIntoView({ block: 'center' });
      if (at === 'head') {
        const head = (el.querySelector('.wh .wt') ?? el.querySelector('.launch-grip'))!.getBoundingClientRect();
        return { x: head.left + Math.min(12, head.width / 2), y: head.top + head.height / 2 };
      }
      const r = el.getBoundingClientRect();
      if (at === 'corner') return { x: r.right - 5, y: r.bottom - 5 };
      return { x: r.left + r.width * at.fx, y: r.top + r.height * at.fy };
    },
    [id, where] as const,
  );

/** What the pointer would press at a point. */
const hit = (page: Page, at: { x: number; y: number }) =>
  page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    return el ? `${el.className}${el.dataset['edge'] ? `:${el.dataset['edge']}` : ''}` : '';
  }, [at.x, at.y] as const);

/** Presses at `from`, goes past the 4 pt threshold, then to `to` in steps and once more there; `mid` runs before the release. */
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, mid: () => Promise<void> = () => Promise.resolve(), release: 'up' | 'escape' = 'up'): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 6, from.y + 6, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.move(to.x + 1, to.y + 1);
  await mid();
  if (release === 'escape') await page.keyboard.press('Escape');
  await page.mouse.up();
}

/**
 * Where each part stands at every frame while `act` runs and for `ms` after, read in real time (nothing is held), with its
 * opacity, and how many animations of the page's own (not the stylesheet's) run in the board and its head.
 */
async function frames(page: Page, act: () => Promise<void>, ms = 500): Promise<Array<{ parts: Record<string, { x: number; y: number; o: number }>; scripted: number; travel: number }>> {
  await page.evaluate(async () => {
    const w = window as unknown as { __frames: unknown[]; __on: boolean };
    w.__frames = [];
    w.__on = true;
    let first: () => void = () => undefined;
    const began = new Promise<void>((resolve) => (first = resolve));
    const tick = (): void => {
      const parts: Record<string, { x: number; y: number; o: number }> = {};
      for (const el of document.querySelectorAll<HTMLElement>('.dash-board > .wg')) {
        const r = el.getBoundingClientRect();
        parts[el.dataset['widget']!] = { x: Math.round(r.left), y: Math.round(r.top), o: Number(getComputedStyle(el).opacity) };
      }
      const own = document.getAnimations().filter((one) => !(one instanceof CSSTransition) && !(one instanceof CSSAnimation) && one.playState === 'running' && (one.effect as KeyframeEffect | null)?.target instanceof Element && ((one.effect as KeyframeEffect).target as Element).closest('.dash-board, .dash-head') !== null);
      const travel = own.filter((one) => (one.effect as KeyframeEffect).getKeyframes().some((frame) => 'transform' in frame)).length;
      w.__frames.push({ parts, scripted: own.length, travel });
      first();
      if (w.__on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    await began;
  });
  await act();
  await page.waitForTimeout(ms);
  return (await page.evaluate(() => {
    const w = window as unknown as { __frames: unknown[]; __on: boolean };
    w.__on = false;
    return w.__frames;
  })) as Array<{ parts: Record<string, { x: number; y: number; o: number }>; scripted: number; travel: number }>;
}

/** The parts that changed places in these frames, and how many frames showed each one between its two places. */
function passages(list: Awaited<ReturnType<typeof frames>>, skip: readonly string[] = []): Record<string, number> {
  const out: Record<string, number> = {};
  const first = list[0]!.parts;
  const last = list.at(-1)!.parts;
  for (const [id, end] of Object.entries(last)) {
    const start = first[id];
    if (skip.includes(id) || !start || (Math.abs(start.x - end.x) < 2 && Math.abs(start.y - end.y) < 2)) continue;
    out[id] = list.filter((one) => {
      const at = one.parts[id];
      return at !== undefined && (Math.abs(at.x - start.x) >= 2 || Math.abs(at.y - start.y) >= 2) && (Math.abs(at.x - end.x) >= 2 || Math.abs(at.y - end.y) >= 2);
    }).length;
  }
  return out;
}

/** Every part's box is whole cells: its width a whole number of columns less a gutter, its height whole rows less one. */
async function wholeCells(page: Page): Promise<void> {
  const g = await grid(page);
  const boxes = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.dash-board > .wg')].map((el) => ({ id: el.dataset['widget']!, w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height })));
  for (const box of boxes) {
    const cols = (box.w + g.gx) / g.u;
    const rows = (box.h + g.gy) / g.row;
    expect(Math.abs(cols - Math.round(cols)), `${box.id} ${cols} columns`).toBeLessThan(0.02);
    expect(Math.abs(rows - Math.round(rows)), `${box.id} ${rows} rows`).toBeLessThan(0.02);
  }
}

/** Pictures of the board while it is arranged (a folder outside the repo), when a run asks for them: the window, light and dark. */
const shots = process.env['MOZEL_SHOTS'] ?? '';
const photograph = async (name: string): Promise<void> => {
  if (!shots || !mozel) return;
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await mozel.chrome.waitForTimeout(450);
    await mozel.chrome.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
};

/** The file the board is kept in, as written now. */
const kept = (profile: string): { board: { spec: string; order: string[]; grid: { columns: number; spots: Record<string, { col: number; row: number }> } | null } } => JSON.parse(readFileSync(path.join(base, profile, 'dashboard.json'), 'utf8')) as never;

/** The cells a layout gives as `drawn` reads them ("col row cols rows" as numbers), from cells of the grid's. */
const asDrawn = (cells: Cells): Record<string, number[]> => Object.fromEntries(Object.entries(cells).map(([id, c]) => [id, [c.col, c.row, c.cols, c.rows]]));

/** `drawn` read back into cells of the grid's (the slot left out). */
const cellsOf = (seen: Record<string, number[]>): Cells => Object.fromEntries(Object.entries(seen).filter(([id]) => id !== 'slot').map(([id, [col, row, cols, rows]]) => [id, { col: col!, row: row!, cols: cols!, rows: rows! }]));

/** The board a profile begins with at four columns, as the first window places it (packed in its order). */
const START: Record<string, number[]> = { 'w-prs': [0, 0, 2, 2], launcher: [2, 0, 2, 1], 'w-tokens-today': [2, 1, 1, 1], 'w-plan': [3, 1, 1, 1], 'w-tokens-daily': [0, 2, 2, 1], 'w-memory': [2, 2, 2, 1], 'w-network': [0, 3, 2, 1], 'w-advisories': [2, 3, 2, 1], 'w-kev': [0, 4, 2, 1] };

test('a board of the first and of the second form is converted: read top left first, each at the nearest size offered, placed once as the grid packed it, and kept so', async () => {
  // The second form: free places in units of a board 48 wide.
  const profile = path.join(base, 'second');
  mkdirSync(profile, { recursive: true });
  const widgets = BUILT_IN.filter((spec) => !ON_REQUEST.has(spec.id));
  const places = { 'w-memory': { x: 0, y: 0, w: 19, h: 9 }, 'w-kev': { x: 20, y: 1, w: 28, h: 15 }, launcher: { x: 0, y: 17, w: 46, h: 6 }, 'w-prs': { x: 0, y: 24, w: 24, h: 16 }, 'w-tokens-today': { x: 26, y: 24, w: 9, h: 6 }, 'w-plan': { x: 36, y: 24, w: 12, h: 8 }, 'w-tokens-daily': { x: 24, y: 33, w: 24, h: 8 }, 'w-network': { x: 0, y: 41, w: 24, h: 8 }, 'w-advisories': { x: 24, y: 41, w: 24, h: 9 } };
  writeFileSync(path.join(profile, 'dashboard.json'), JSON.stringify({ board: { spec: 'mozel.dashboard/2', places, locked: false, widgets, blocks: [] } }));
  const { chrome } = await open('second');
  const board = (await view()).board;
  expect(board.spec).toBe('mozel.dashboard/3');
  // Read top left first (this order), each at the nearest size; then packed in that order and placed so, which makes the
  // board's order the reading order of the places.
  const converted = ['w-memory', 'w-kev', 'launcher', 'w-prs', 'w-tokens-today', 'w-plan', 'w-tokens-daily', 'w-network', 'w-advisories'];
  expect(await sizesOf()).toEqual({ 'w-memory': 'M', 'w-kev': 'L', launcher: 'W', 'w-prs': 'L', 'w-tokens-today': 'S', 'w-plan': 'S', 'w-tokens-daily': 'M', 'w-network': 'M', 'w-advisories': 'M' });
  // The stage at 1600 holds four columns; each part is drawn in whole cells, as the packing had them; none overlap.
  const g = await grid(chrome);
  expect(g.columns).toBe(4);
  const sizes = await sizesOf();
  expect(await drawn(chrome)).toEqual(packed(converted, sizes, 4));
  expect(board.order).toEqual(readingOrder(cellsOf(packed(converted, sizes, 4))));
  expect(apart(await drawn(chrome))).toBe(true);
  await wholeCells(chrome);
  // Placed once, by this window, as it is drawn: written back at once, with the places.
  await expect.poll(() => kept('second').board.grid?.columns ?? 0).toBe(4);
  expect(asDrawn(fit(kept('second').board.grid!.spots, (id) => spanIn(sizes[id]!, 4), 4))).toEqual(packed(converted, sizes, 4));
  // No arranging mode, no Tidy Up.
  await expect(chrome.locator('.dash-hint, .dash-done, .dash.editing')).toHaveCount(0);
  await chrome.locator('.dash-more').click();
  await expect(chrome.locator('.dash-menu .dash-menu-row')).toHaveText(['Undo', 'Redo', 'Lock Layout', 'Save Board…', 'Activity']);
  await chrome.keyboard.press('Escape');
  // The first form: its order in four columns, a room of its own for the exploited list (a list's L).
  const first = path.join(base, 'first');
  mkdirSync(first, { recursive: true });
  writeFileSync(path.join(first, 'dashboard.json'), JSON.stringify({ board: { spec: 'mozel.dashboard/1', launcher: { size: 'M' }, order: ['w-prs', 'launcher', 'w-tokens-today', 'w-plan', 'w-tokens-daily', 'w-memory', 'w-kev', 'w-network', 'w-advisories'], widgets: widgets.map((spec) => (spec.id === 'w-kev' ? { ...spec, layout: { size: 'M', cols: 3, rows: 2 } } : spec)), blocks: [] } }));
  await open('first');
  expect((await view()).board.order).toEqual(['w-prs', 'launcher', 'w-tokens-today', 'w-plan', 'w-tokens-daily', 'w-memory', 'w-kev', 'w-network', 'w-advisories']);
  expect((await sizesOf())['w-kev']).toBe('L');
  await expect.poll(() => kept('first').board.grid?.columns ?? 0).toBe(4);
});

test('a part dropped on an empty cell far from the others stays there, over a restart; the cells it left stay empty, and nothing else moves', async () => {
  // A wide stage (more columns than four): the board fits in two or three rows and leaves room far from it in sight.
  const { chrome } = await open('free', 2400);
  const g = await grid(chrome);
  expect(g.columns).toBeGreaterThan(4);
  const start = await drawn(chrome);
  const bottom = Math.max(...Object.values(start).map((c) => c[1]! + c[3]!));
  // The plan (Small) carried to the last column, a row under the lowest part: an empty row between.
  const want = { col: g.columns - 1, row: bottom + 1 };
  const { from, to } = await chrome.evaluate(
    ([u, row, col, r]) => {
      document.querySelector<HTMLElement>('.dash')!.scrollTop = 0;
      const el = document.querySelector<HTMLElement>('.dash-board > .wg[data-widget="w-plan"]')!.getBoundingClientRect();
      const head = document.querySelector('.dash-board > .wg[data-widget="w-plan"] .wh .wt')!.getBoundingClientRect();
      const b = document.querySelector('.dash-board')!.getBoundingClientRect();
      const grab = { x: head.left + 12 - el.left, y: head.top + head.height / 2 - el.top };
      return { from: { x: el.left + grab.x, y: el.top + grab.y }, to: { x: b.left + col * u + grab.x + 6, y: b.top + r * row + grab.y + 6 } };
    },
    [g.u, g.row, want.col, want.row] as const,
  );
  expect(to.y).toBeLessThan(840);
  // (The pointer over it shows its toolbar, which leaves the title clear: the hand presses the title.)
  await chrome.mouse.move(from.x, from.y);
  expect(await hit(chrome, from)).toBe('wt');
  let middle: Record<string, number[]> = {};
  let shade = '';
  await drag(chrome, from, to, async () => {
    // While it is carried: the grid's cells show, the cell it lands on is outlined, and nothing else has moved.
    await expect.poll(async () => (await drawn(chrome))['slot']).toEqual([want.col, want.row, 1, 1]);
    await expect(chrome.locator('.dash-board')).toHaveClass(/arranging/);
    // The empty cells show (one faint box each, none under a part); the one it would land on is the outline's.
    shade = await chrome.evaluate(() => {
      const parts = [...document.querySelectorAll('.dash-board > .wg[data-widget]:not(.dragging)')].map((el) => el.getBoundingClientRect());
      const cells = [...document.querySelectorAll('.dash-board > .dash-cell')].map((el) => el.getBoundingClientRect());
      const under = cells.filter((c) => parts.some((r) => c.left < r.right - 1 && r.left < c.right - 1 && c.top < r.bottom - 1 && r.top < c.bottom - 1)).length;
      return `${cells.length > 0} ${under}`;
    });
    middle = await drawn(chrome);
    await photograph('arranging-carry');
  });
  expect(shade).toBe('true 0');
  await expect(chrome.locator('.dash-board > .dash-cell')).toHaveCount(0);
  const others = Object.fromEntries(Object.entries(start).filter(([id]) => id !== 'w-plan'));
  expect(Object.fromEntries(Object.entries(middle).filter(([id]) => id !== 'slot' && id !== 'w-plan'))).toEqual(others);
  const after = { ...start, 'w-plan': [want.col, want.row, 1, 1] };
  await expect.poll(() => drawn(chrome)).toEqual(after);
  // Its old cell is empty: the board itself is under the pointer there.
  const old = start['w-plan']!;
  expect(await hit(chrome, await chrome.evaluate(([u, row, c, r]) => { const b = document.querySelector('.dash-board')!.getBoundingClientRect(); return { x: b.left + (c + 0.5) * u, y: b.top + (r + 0.5) * row }; }, [g.u, g.row, old[0]!, old[1]!] as const))).toBe('dash-board');
  await expect.poll(() => kept('free').board.grid?.spots['w-plan']).toEqual(want);
  // A removal leaves its cells empty too: nothing moves into them.
  await bridge('dashboard:remove', { id: 'w-memory' });
  await expect(part('w-memory')).toHaveCount(0);
  const rest = Object.fromEntries(Object.entries(after).filter(([id]) => id !== 'w-memory'));
  await expect.poll(() => drawn(chrome)).toEqual(rest);
  // Over a restart: every part on its cell, the gaps as they were.
  await open('free', 2400);
  expect(await drawn(mozel!.chrome)).toEqual(rest);
});

test('the landing rule: dropped on a part of its size the two trade places; on another size what is in the way moves straight down, and nothing else moves', async () => {
  const { chrome } = await open('land');
  /** Carries `id` by its head so that its top left lands on the top left of `onto`. */
  const carryOnto = async (id: string, onto: string): Promise<void> => {
    const { from, to } = await chrome.evaluate(
      ([one, other]) => {
        document.querySelector<HTMLElement>('.dash')!.scrollTop = 0;
        const el = document.querySelector<HTMLElement>(`.dash-board > .wg[data-widget="${one}"]`)!.getBoundingClientRect();
        const head = document.querySelector(`.dash-board > .wg[data-widget="${one}"] .wh .wt`)!.getBoundingClientRect();
        const target = document.querySelector<HTMLElement>(`.dash-board > .wg[data-widget="${other}"]`)!.getBoundingClientRect();
        const grab = { x: head.left + 12 - el.left, y: head.top + head.height / 2 - el.top };
        return { from: { x: el.left + grab.x, y: el.top + grab.y }, to: { x: target.left + grab.x + 4, y: target.top + grab.y + 4 } };
      },
      [id, onto] as const,
    );
    await drag(chrome, from, to);
  };
  // Network (Medium, 0 3) onto the advisories (Medium, 2 3): they trade, nothing else moves.
  await carryOnto('w-network', 'w-advisories');
  const traded: Record<string, number[]> = { ...START, 'w-network': [2, 3, 2, 1], 'w-advisories': [0, 3, 2, 1] };
  await expect.poll(() => drawn(chrome)).toEqual(traded);
  // The plan (Small, 3 1) onto Memory (Medium, 2 2): not its size; Memory moves down a row, and Network under it moves
  // down in turn; the plan's own cell stays empty and the left half does not move.
  await carryOnto('w-plan', 'w-memory');
  const landed = asDrawn(place(cellsOf(traded), 'w-plan', { col: 2, row: 2 }, spanIn('S', 4), 4));
  await expect.poll(() => drawn(chrome)).toEqual(landed);
  expect([landed['w-memory'], landed['w-network']]).toEqual([[2, 3, 2, 1], [2, 4, 2, 1]]);
  for (const id of ['w-prs', 'launcher', 'w-tokens-today', 'w-tokens-daily', 'w-advisories', 'w-kev']) expect(landed[id], id).toEqual(traded[id]);
  expect(apart(await drawn(chrome))).toBe(true);
});

test('a size from the part’s toolbar, its menu or its back: one of the five its form is offered; what it now covers moves down; every box stays whole cells', async () => {
  const { chrome } = await open('size');
  expect((await view()).board.order).toEqual(ORDER);
  const start = await drawn(chrome);
  expect(start).toEqual(START);
  // A right-click on Memory: its sizes as a choice, Medium checked (a ranking is offered Medium, Large and Wide).
  const memory = await pointOf(chrome, 'w-memory', { fx: 0.5, fy: 0.6 });
  await chrome.mouse.click(memory.x, memory.y, { button: 'right' });
  const menu = chrome.getByRole('menu', { name: 'Memory' });
  await expect(menu.getByRole('menuitemradio')).toHaveText([/^Medium\s*2 × 1$/, /^Large\s*2 × 2$/, /^Wide\s*4 × 1$/]);
  await expect(menu.getByRole('menuitemradio', { name: /Medium/ })).toHaveAttribute('aria-checked', 'true');
  await expect(menu.getByRole('menuitem')).toHaveText(['Edit Widget', 'Refresh Now', 'Remove']);
  await menu.getByRole('menuitemradio', { name: /Large/ }).click();
  await expect.poll(async () => (await sizesOf())['w-memory']).toBe('L');
  await expect(part('w-memory')).toHaveAttribute('data-cell', '2 2 2 2');
  await expect(part('w-memory')).toHaveAttribute('aria-label', 'Memory, Large');
  // The advisories it now covers moved down a row; nothing else moved.
  await expect.poll(() => drawn(chrome)).toEqual({ ...START, 'w-memory': [2, 2, 2, 2], 'w-advisories': [2, 4, 2, 1] });
  await wholeCells(chrome);
  // The toolbar, in the head of a part while the pointer is on it (over its time, beside ⋯): its sizes as shapes
  // (named), Edit, Remove.
  await chrome.mouse.move(4, 600);
  const tools = part('w-network').locator('.wg-tools');
  await expect(tools).toHaveCSS('opacity', '0');
  await part('w-network').hover({ position: { x: 40, y: 60 } });
  await expect(tools).toHaveCSS('opacity', '1');
  expect(await tools.locator('.wg-tool').evaluateAll((els) => els.map((el) => (el as HTMLElement).title))).toEqual(['Medium (2 × 1)', 'Large (2 × 2)', 'Wide (4 × 1)', 'Edit “Network now”', 'Remove “Network now”']);
  await expect(tools.locator('[data-part="tool-size-M"]')).toHaveAttribute('aria-pressed', 'true');
  // The title, which a hand carries the part by, stays clear of it.
  expect(await hit(chrome, await pointOf(chrome, 'w-network', 'head'))).toBe('wt');
  await photograph('arranging-toolbar');
  await part('w-network').hover({ position: { x: 40, y: 60 } });
  await tools.locator('[data-part="tool-size-L"]').click();
  await expect.poll(async () => (await sizesOf())['w-network']).toBe('L');
  // Large from its own cell (0 3): the exploited list under it moves down a row; nothing else moves.
  await expect.poll(() => drawn(chrome)).toEqual({ ...START, 'w-memory': [2, 2, 2, 2], 'w-advisories': [2, 4, 2, 1], 'w-network': [0, 3, 2, 2], 'w-kev': [0, 5, 2, 1] });
  // ⌘Z takes the size back: an undo puts the layout back whole, the list too.
  await part('w-network').focus();
  await chrome.keyboard.press('Meta+z');
  await expect.poll(async () => (await sizesOf())['w-network']).toBe('M');
  await expect.poll(() => drawn(chrome)).toEqual({ ...START, 'w-memory': [2, 2, 2, 2], 'w-advisories': [2, 4, 2, 1] });
  // A narrow part (Small) keeps its title clear: Edit and Remove only; its sizes are on its handle, menu and back.
  await part('w-tokens-today').hover({ position: { x: 20, y: 60 } });
  await expect(part('w-tokens-today').locator('.wg-tool:visible')).toHaveCount(2);
  expect(await hit(chrome, await pointOf(chrome, 'w-tokens-today', 'head'))).toBe('wt');
  // The back's sizes are the same names, the one it has pressed; Edit on the toolbar turns it over.
  await part('w-tokens-today').hover({ position: { x: 20, y: 60 } });
  await part('w-tokens-today').locator('[data-part="tool-edit"]').click();
  await expect(part('w-tokens-today').locator('.back-chip[data-part^="size-"]')).toHaveText(['Small', 'Medium']);
  await expect(part('w-tokens-today').locator('.back-chip[data-part="size-S"]')).toHaveAttribute('aria-pressed', 'true');
  await chrome.keyboard.press('Escape');
  // Remove on the toolbar: gone, its cell empty, Undo in the line under the board.
  await part('w-kev').hover({ position: { x: 30, y: 50 } });
  await part('w-kev').locator('[data-part="tool-remove"]').click();
  await expect(part('w-kev')).toHaveCount(0);
  await expect(chrome.locator('.dash-toast')).toContainText('Removed “Exploited, newest”');
});

test('the corner handle snaps a part between its sizes: the frame follows the hand and names the size, the part takes the nearest whole size at once, never one in between', async () => {
  const { chrome } = await open('handle');
  const g = await grid(chrome);
  // The days (a trend: Medium, Large, Wide, Extra Large) from its bottom right corner.
  const corner = await pointOf(chrome, 'w-tokens-daily', 'corner');
  expect(await hit(chrome, corner)).toBe('wg-edge:se');
  let mid: { frame: string | null; cells: Record<string, number[]> } = { frame: null, cells: {} };
  // A column and a half to the right: nearer to four columns than to two, one row: Wide, while the hand is still there.
  await drag(chrome, corner, { x: corner.x + 1.6 * g.u, y: corner.y + 0.2 * g.row }, async () => {
    await expect.poll(async () => (await drawn(chrome))['w-tokens-daily']).toEqual([0, 2, 4, 1]);
    mid = { frame: await chrome.locator('.dash-sizer').getAttribute('data-size'), cells: await drawn(chrome) };
  });
  expect(mid.frame).toBe('Wide');
  expect(apart(mid.cells)).toBe(true);
  await expect.poll(async () => (await sizesOf())['w-tokens-daily']).toBe('W');
  await expect(chrome.locator('.dash-sizer')).toHaveCount(0);
  await wholeCells(chrome);
  // On down a row as well: Extra Large (4 × 2).
  const again = await pointOf(chrome, 'w-tokens-daily', 'corner');
  await drag(chrome, again, { x: again.x, y: again.y + 0.8 * g.row });
  await expect.poll(async () => (await sizesOf())['w-tokens-daily']).toBe('XL');
  await expect(part('w-tokens-daily')).toHaveAttribute('data-cell', '0 2 4 2');
  // Back a little (a third of a column): still Extra Large, the nearest; a size in between is never drawn.
  const small = await pointOf(chrome, 'w-tokens-daily', 'corner');
  await drag(chrome, small, { x: small.x - 0.3 * g.u, y: small.y - 0.2 * g.row });
  await expect.poll(async () => (await sizesOf())['w-tokens-daily']).toBe('XL');
  // Escape in the middle: as it was.
  const esc = await pointOf(chrome, 'w-tokens-daily', 'corner');
  await drag(chrome, esc, { x: esc.x - 2.5 * g.u, y: esc.y - 1 * g.row }, async () => {
    await expect.poll(async () => (await drawn(chrome))['w-tokens-daily']?.[2]).toBe(2);
  }, 'escape');
  await expect.poll(async () => (await drawn(chrome))['w-tokens-daily']).toEqual([0, 2, 4, 2]);
  expect((await sizesOf())['w-tokens-daily']).toBe('XL');
  expect(apart(await drawn(chrome))).toBe(true);
  await wholeCells(chrome);
});

test('a drag by the head: an outline where it lands, what is in the way glides aside; Escape puts it back; a click moves nothing; kept over a restart', async () => {
  const { chrome } = await open('move');
  const g = await grid(chrome);
  // The exploited list (0 4) carried to the top left: the pull requests move down below it, and what is under them.
  const { from, top } = await chrome.evaluate(() => {
    document.querySelector<HTMLElement>('.dash')!.scrollTop = 0;
    const head = document.querySelector('.dash-board > .wg[data-widget="w-kev"] .wh .wt')!.getBoundingClientRect();
    const board = document.querySelector('.dash-board')!.getBoundingClientRect();
    return { from: { x: head.left + 12, y: head.top + head.height / 2 }, top: { left: board.left, top: board.top } };
  });
  expect(await hit(chrome, from)).toBe('wt');
  let middle: Record<string, number[]> = {};
  const glided = await frames(chrome, () =>
    drag(chrome, from, { x: top.left + 20, y: top.top + 40 }, async () => {
      await expect.poll(async () => (await drawn(chrome))['slot']).toEqual([0, 0, 2, 1]);
      middle = await drawn(chrome);
      await chrome.waitForTimeout(250);
    }),
  );
  expect(middle['w-prs']).toEqual([0, 1, 2, 2]);
  const moved = asDrawn(place(cellsOf(START), 'w-kev', { col: 0, row: 0 }, spanIn('M', 4), 4));
  await expect.poll(() => drawn(chrome)).toEqual(moved);
  // The right half did not move.
  for (const id of ['launcher', 'w-tokens-today', 'w-plan', 'w-memory', 'w-advisories']) expect(moved[id], id).toEqual(START[id]);
  // The others glided between their places (a press), on transforms of the page's own.
  const between = passages(glided, ['w-kev']);
  expect(Object.keys(between).length).toBeGreaterThan(0);
  for (const [id, count] of Object.entries(between)) expect(count, `${id} glided`).toBeGreaterThan(0);
  expect(Math.max(...glided.map((one) => one.travel))).toBeGreaterThan(0);
  // Escape in the middle of a drag: everything as it was, nothing saved.
  const plan = await pointOf(chrome, 'w-plan', 'head');
  await drag(chrome, plan, { x: plan.x - 2 * g.u, y: plan.y + 2 * g.row }, () => chrome.waitForTimeout(300), 'escape');
  await expect.poll(() => drawn(chrome)).toEqual(moved);
  // A plain click on the head (under 4 pt): nothing moves, nothing opens.
  await chrome.mouse.click(plan.x, plan.y);
  expect(await drawn(chrome)).toEqual(moved);
  await expect(chrome.locator('.dash-menu, .dash-gallery')).toHaveCount(0);
  // The Launcher moves by the band at its top.
  const band = await pointOf(chrome, 'launcher', 'head');
  expect(await hit(chrome, band)).toBe('launch-grip');
  await drag(chrome, band, { x: band.x, y: band.y + 6 * g.row });
  await expect.poll(async () => (await drawn(chrome))['launcher']?.[1]).toBeGreaterThan(4);
  // Kept over a restart: every cell and every size, drawn the same.
  const cells = await drawn(chrome);
  const sizes = await sizesOf();
  await open('move');
  expect(await sizesOf()).toEqual(sizes);
  expect(await drawn(mozel!.chrome)).toEqual(cells);
});

test('the keyboard: ⌥ and an arrow move a part one cell, ⇧ and an arrow make it a size larger or smaller, at once and without motion; each change is said; ⌘Z undoes a run', async () => {
  const { chrome } = await open('keys');
  await part('w-kev').focus();
  await expect(part('w-kev')).toBeFocused();
  await expect(part('w-kev')).toHaveAttribute('aria-describedby', 'dash-arrange-keys');
  // A cell to the right, at once (no frame between its two places, nothing of the page's own runs); then one more, in
  // the same run: the row beside it is empty, so it stands there and nothing else moves.
  const keyed = await frames(chrome, () => chrome.keyboard.press('Alt+ArrowRight'));
  await expect.poll(async () => (await drawn(chrome))['w-kev']).toEqual([1, 4, 2, 1]);
  await chrome.keyboard.press('Alt+ArrowRight');
  await expect.poll(async () => (await drawn(chrome))['w-kev']).toEqual([2, 4, 2, 1]);
  await expect(chrome.locator('.dash > [role="status"]')).toHaveText('Exploited, newest: column 3, row 5');
  await expect(part('w-kev')).toBeFocused();
  for (const [id, count] of Object.entries(passages(keyed))) expect(count, `${id} by a key`).toBe(0);
  expect(Math.max(...keyed.map((one) => one.scripted))).toBe(0);
  expect(await drawn(chrome)).toEqual({ ...START, 'w-kev': [2, 4, 2, 1] });
  // Up onto the advisories (its size): they trade.
  await chrome.keyboard.press('Alt+ArrowUp');
  await expect.poll(async () => (await drawn(chrome))['w-kev']).toEqual([2, 3, 2, 1]);
  expect((await drawn(chrome))['w-advisories']).toEqual([2, 4, 2, 1]);
  // The run was one step: one ⌘Z takes all three back.
  await chrome.keyboard.press('Meta+z');
  await expect.poll(() => drawn(chrome)).toEqual(START);
  // At the edge it is said, and nothing moves.
  await part('w-kev').focus();
  await chrome.keyboard.press('Alt+ArrowLeft');
  await expect(chrome.locator('.dash > [role="status"]')).toHaveText('Exploited, newest is at the left edge');
  // Larger: a list goes Medium → Large → Wide → Extra Large, and says when it is as large as it goes.
  await chrome.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => (await sizesOf())['w-kev']).toBe('L');
  await expect(chrome.locator('.dash > [role="status"]')).toHaveText('Exploited, newest: Large');
  await chrome.keyboard.press('Shift+ArrowDown');
  await chrome.keyboard.press('Shift+ArrowDown');
  await chrome.keyboard.press('Shift+ArrowDown');
  await expect.poll(async () => (await sizesOf())['w-kev']).toBe('XL');
  await expect(chrome.locator('.dash > [role="status"]')).toHaveText('Exploited, newest is as large as it goes');
  await expect.poll(async () => (await drawn(chrome))['w-kev']).toEqual([0, 4, 4, 2]);
  expect(apart(await drawn(chrome))).toBe(true);
  // Smaller, down to its least (a list's is Medium).
  for (let i = 0; i < 4; i += 1) await chrome.keyboard.press('Shift+ArrowLeft');
  await expect.poll(async () => (await sizesOf())['w-kev']).toBe('M');
  await expect(chrome.locator('.dash > [role="status"]')).toHaveText('Exploited, newest is as small as it goes');
  // Plain arrows move nothing (they are the page's).
  const before = await drawn(chrome);
  await chrome.keyboard.press('ArrowLeft');
  expect(await drawn(chrome)).toEqual(before);
});

test('Lock Layout: no handle, no grab, no toolbar; a drag and the keys move nothing; the sizes wait; kept over a restart until Unlock Layout', async () => {
  const { chrome } = await open('lock');
  await chrome.locator('.dash-more').click();
  await chrome.locator('.dash-menu-row', { hasText: /^Lock Layout$/ }).click();
  await expect(chrome.locator('.dash')).toHaveClass(/locked/);
  await expect.poll(async () => (await view()).board.locked).toBe(true);
  await expect(chrome.locator('.dash-board .wg-edge:visible')).toHaveCount(0);
  await expect(chrome.locator('.dash-board .wg-tools')).toHaveCount(0);
  const g = await grid(chrome);
  const from = await pointOf(chrome, 'w-kev', 'head');
  await drag(chrome, from, { x: from.x + 2 * g.u, y: from.y - 3 * g.row });
  await part('w-kev').focus();
  await chrome.keyboard.press('Alt+ArrowRight');
  await chrome.keyboard.press('Shift+ArrowDown');
  await expect(chrome.locator('.dash > [role="status"]')).toHaveText('The layout is locked');
  expect(await drawn(chrome)).toEqual(START);
  expect((await sizesOf())['w-kev']).toBe('M');
  await part('w-kev').hover();
  await part('w-kev').locator('.wg-more').click();
  await expect(part('w-kev').locator('.back-chip[data-part="size-L"]')).toHaveAttribute('aria-disabled', 'true');
  await chrome.keyboard.press('Escape');
  await open('lock');
  await expect(mozel!.chrome.locator('.dash')).toHaveClass(/locked/);
  await mozel!.chrome.locator('.dash-more').click();
  await mozel!.chrome.locator('.dash-menu-row', { hasText: /^Unlock Layout$/ }).click();
  await expect(mozel!.chrome.locator('.dash')).not.toHaveClass(/locked/);
  await expect(mozel!.chrome.locator('.dash-board .wg-edge:visible')).not.toHaveCount(0);
});

test('another width keeps the arrangement: the same cells wider and narrower, the columns narrowing, then the whole drawn smaller; only past 70 % the columns the width holds; back at its width every part is where it was', async () => {
  const { chrome, app } = await open('widths', 1600);
  const setWidth = (width: number) => app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: w, height: 900 }), width);
  const sizes = await sizesOf();
  await expect.poll(() => kept('widths').board.grid?.columns ?? 0).toBe(4);
  // A gap left on purpose: the plan far down.
  await bridge('dashboard:arrange', { columns: 4, parts: (await view()).board.order.map((id) => ({ id, size: sizes[id]!, col: id === 'w-plan' ? 3 : START[id]![0]!, row: id === 'w-plan' ? 7 : START[id]![1]! })) });
  const arranged = { ...START, 'w-plan': [3, 7, 1, 1] };
  await expect.poll(() => drawn(chrome)).toEqual(arranged);
  const spots = kept('widths').board.grid!.spots;
  /** How the board is drawn now: its columns, its zoom, a column as seen, its box against the page's. */
  const seenAt = () =>
    chrome.evaluate(() => {
      const board = document.querySelector<HTMLElement>('.dash-board')!;
      const b = board.getBoundingClientRect();
      const dash = document.querySelector<HTMLElement>('.dash')!;
      const page = dash.getBoundingClientRect();
      const columns = Number(dash.dataset['columns']);
      // The page's own width without its scroll bar.
      return { columns, zoom: Number(board.style.zoom || 1), seen: b.width / columns, left: b.left - page.left, right: page.left + dash.clientWidth - b.right };
    });
  const seen: Array<{ width: number; columns: number; zoom: number; seen: number }> = [];
  for (const width of [2600, 1600, 1250, 1100, 900]) {
    await setWidth(width);
    await expect.poll(() => chrome.evaluate(() => innerWidth)).toBeGreaterThan(width - 40);
    await chrome.waitForTimeout(300);
    const at = await seenAt();
    seen.push({ width, ...at });
    if (at.columns === 4) {
      // The same cells: every part on the column and row it was put on (and the gap under the plan kept).
      await expect.poll(() => drawn(chrome), `${width}`).toEqual(arranged);
      await photograph(`widths-${width}`);
    } else {
      // Too narrow even at 70 %: the columns this width holds, the places fitted to them, nothing written.
      expect((at.seen * at.columns) / 4, `${width}`).toBeLessThan(140);
      await photograph(`widths-${width}`);
      const want = asDrawn(fit(spots, (id) => spanIn(sizes[id]!, at.columns), at.columns));
      await expect.poll(() => drawn(chrome), `${width}`).toEqual(want);
    }
    expect(apart(await drawn(chrome))).toBe(true);
    // Drawn smaller only down to 70 %; a column as seen never under 140 pt.
    expect(at.zoom).toBeGreaterThanOrEqual(0.7);
    if (at.columns === 4) expect(at.seen).toBeGreaterThanOrEqual(139.5);
    // At most 420 pt a column: wider, the board stands in the middle.
    expect(at.seen).toBeLessThanOrEqual(420.5);
    if (at.seen > 419.5) expect(Math.abs(at.left - at.right)).toBeLessThan(2);
  }
  // The widest stood in the middle; 1600 drew the columns at their width; a narrower one drew the whole smaller.
  console.log('widths', JSON.stringify(seen));
  expect(seen[0]!.seen).toBeCloseTo(420, 0);
  expect(seen[1]!.zoom).toBe(1);
  expect(seen.some((one) => one.columns === 4 && one.zoom < 1)).toBe(true);
  // Nothing was written while it was only drawn at other widths; back at 1600 it is as it was arranged.
  expect(kept('widths').board.grid).toEqual({ columns: 4, spots });
  await setWidth(1600);
  await expect.poll(() => drawn(chrome)).toEqual(arranged);
  expect(await sizesOf()).toEqual(sizes);
});

test('Add (＋): Make offers New Widget…, Note…, Links… and Stocks…; Widgets has Mozel’s own not on the board first; a Note and Links are made at once, edited on their backs, and kept over a restart', async () => {
  const { chrome } = await open('own');
  const add = await addPanel(chrome, 'Make');
  await expect(add.locator('.dgl-card.make .dgl-name')).toHaveText(['New Widget…', 'Note…', 'Links…', 'Stocks…']);
  await add.getByRole('tab', { name: 'Widgets' }).click();
  // Mozel's own come first; the two a new board does not begin with are the ones not on it.
  expect((await add.locator('.dgl-card.widget:not(.on-board) .dgl-name > span').allTextContents()).slice(0, 2)).toEqual(['To-dos', 'Calendar']);
  // A Note: a title, its words (two paragraphs, a line kept within one), Large.
  await add.getByRole('tab', { name: 'Make' }).click();
  await add.locator('[data-part="new-note"]').click();
  const card = chrome.getByRole('dialog', { name: 'New Note' });
  await expect(card.locator('.dmk-title')).toBeFocused();
  await card.locator('.dmk-title').fill('Today');
  await card.locator('.dmk-text').fill('Ship the grid\nand its tests\n\nThen the notes');
  await expect(card.locator('.dmk-chips[data-part="dmk-sizes"] .back-chip:not([hidden])')).toHaveText(['Medium', 'Large', 'Wide', 'Extra Large']);
  await card.locator('[data-part="dmk-size-L"]').click();
  await card.getByRole('button', { name: 'Add to Board' }).click();
  await expect(card).toHaveCount(0);
  const note = (await view()).board.widgets.find((one) => one.title === 'Today')!;
  expect(note.id).toMatch(/^w-u-/);
  expect(note.layout.size).toBe('L');
  // From + (no cell named): at the left, under every part.
  await expect(part(note.id)).toHaveAttribute('data-cell', '0 5 2 2');
  expect((await view()).board.order.at(-1)).toBe(note.id);
  await expect(part(note.id).locator('.dg p')).toHaveText(['Ship the grid\nand its tests', 'Then the notes']);
  // Its line breaks are drawn; nothing says when it was read.
  expect(await part(note.id).locator('.dg p').first().evaluate((el) => (el as HTMLElement).getBoundingClientRect().height)).toBeGreaterThan(30);
  await expect(part(note.id).locator('.wa')).toHaveText('');
  // Edited on its back: the words, then Save; the face shows them.
  await part(note.id).hover();
  await part(note.id).locator('.wg-more').click();
  await expect(part(note.id).locator('.back-label')).toContainText(['Title', 'Words', 'Size']);
  await expect(part(note.id).locator('.back-label', { hasText: /^Refresh$/ })).toHaveCount(0);
  await part(note.id).locator('.back-text').fill('Only the grid');
  await part(note.id).locator('.back-save').click();
  await expect(part(note.id).locator('.back-said')).toHaveText('Saved');
  await part(note.id).locator('.back-done').click();
  await expect(part(note.id).locator('.dg p')).toHaveText(['Only the grid']);
  // Written where it stands: a press on the words opens them as a field with the keyboard in it; Escape puts them
  // back as they were, leaving the field keeps what was typed.
  await part(note.id).locator('.wg-note-words').click();
  const field = part(note.id).locator('.wg-note-edit');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Only the grid');
  await chrome.keyboard.type(' and nothing else');
  await chrome.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(part(note.id).locator('.dg p')).toHaveText(['Only the grid']);
  await expect(part(note.id).locator('.wg-note-words')).toBeFocused();
  await chrome.keyboard.press('Enter');
  await expect(field).toBeFocused();
  await chrome.keyboard.type(', then the notes');
  await chrome.keyboard.press('Meta+Enter');
  await expect(field).toHaveCount(0);
  await expect.poll(async () => ((await view()).board.widgets.find((one) => one.id === note.id)!.sources[0] as { text: string }).text).toBe('Only the grid, then the notes');
  await expect(part(note.id).locator('.dg p')).toHaveText(['Only the grid, then the notes']);
  // (Kept as the back left it for the rest of this test.)
  await part(note.id).locator('.wg-note-words').click();
  await part(note.id).locator('.wg-note-edit').fill('Only the grid');
  await chrome.locator('.dash-board').click({ position: { x: 5, y: 5 } });
  await expect.poll(async () => ((await view()).board.widgets.find((one) => one.id === note.id)!.sources[0] as { text: string }).text).toBe('Only the grid');
  // Links: a line each; one that is not an https address is said and nothing is added.
  await (await addPanel(chrome, 'Make')).locator('[data-part="new-links"]').click();
  const links = chrome.getByRole('dialog', { name: 'New Links' });
  await links.locator('.dmk-title').fill('Reading');
  await links.locator('.dmk-text').fill('MDN https://developer.mozilla.org/\nnot a link');
  await links.getByRole('button', { name: 'Add to Board' }).click();
  await expect(links.locator('.dmk-said')).toHaveText('A line is not a title and an https address');
  await links.locator('.dmk-text').fill('MDN https://developer.mozilla.org/\nhttps://nodejs.org/api/');
  await links.locator('.dmk-text').press('Meta+Enter');
  await expect(links).toHaveCount(0);
  const made = (await view()).board.widgets.find((one) => one.title === 'Reading')!;
  await expect(part(made.id)).toContainText('MDN');
  await expect(part(made.id)).toContainText('nodejs.org');
  // A title changed on any widget's back.
  await part('w-kev').hover();
  await part('w-kev').locator('.wg-more').click();
  await part('w-kev').locator('.wg-title-field').fill('KEV');
  await part('w-kev').locator('.wg-title-field').press('Enter');
  await expect(part('w-kev').locator('.back-said')).toHaveText('Saved');
  await chrome.keyboard.press('Escape');
  await expect(part('w-kev').locator('.wg-face .wt')).toHaveText('KEV');
  // Kept over a restart: both, as edited, where they were.
  const cells = await drawn(chrome);
  await open('own');
  expect(await drawn(mozel!.chrome)).toEqual(cells);
  await expect(part(note.id).locator('.dg p')).toHaveText(['Only the grid']);
  await expect(part(made.id)).toContainText('nodejs.org');
  await expect(part('w-kev').locator('.wg-face .wt')).toHaveText('KEV');
});

test('adding on a cell: a double-click on an empty cell opens Add aimed there and a press stands the widget on that cell; a card dragged out of Add lands where it is let go; a press from ＋ adds to the first free place; Undo takes an add back', async () => {
  const { chrome } = await open('add');
  const g = await grid(chrome);
  // The empty cell right of the exploited list (row 5, column 3), the page scrolled to its end.
  const spot = await chrome.evaluate(
    ([u, row]) => {
      const dash = document.querySelector<HTMLElement>('.dash')!;
      dash.scrollTop = dash.scrollHeight;
      const b = document.querySelector('.dash-board')!.getBoundingClientRect();
      return { x: b.left + 2.5 * u, y: b.top + 4.5 * row };
    },
    [g.u, g.row] as const,
  );
  expect(await hit(chrome, spot)).toBe('dash-board');
  await chrome.mouse.dblclick(spot.x, spot.y);
  const add = chrome.getByRole('dialog', { name: 'Add' });
  await expect(add).toBeVisible();
  // Aimed at that cell: it says so, and a press on a card adds there.
  await expect(add.locator('.dgl-aim')).toHaveText('Adds on column 3, row 5');
  await add.getByRole('tab', { name: 'Widgets' }).click();
  await add.locator('[data-preset="w-todos"] .dgl-name').click();
  // On that cell (Large: two by two from it); nothing else moved.
  await expect.poll(async () => (await drawn(chrome))['w-todos']).toEqual([2, 4, 2, 2]);
  expect(await drawn(chrome)).toEqual({ ...START, 'w-todos': [2, 4, 2, 2] });
  await expect(add).toHaveCount(0);
  // Dragged out of Add: the Calendar (Large), held by its first cell, onto the advisories (Medium, 2 3): it stands there,
  // and the advisories move down out of its way (the landing rule); nothing else moves.
  await bridge('dashboard:remove', { id: 'w-todos' });
  await expect(part('w-todos')).toHaveCount(0);
  await galleryWidgets(chrome, 0);
  const onto = await cardAndCell(chrome, 'w-calendar', { col: 2, row: 3 });
  let middle: Record<string, number[]> = {};
  await drag(chrome, onto.at, onto.to, async () => {
    await expect(add).toHaveClass(/dgl-aside/);
    // The widget itself follows the pointer, drawn as it will stand.
    await expect(chrome.locator('.dash-ghost.with-face .mini-part .wt')).toHaveText('Calendar');
    await expect.poll(async () => (await drawn(chrome))['slot']).toEqual([2, 3, 2, 2]);
    middle = await drawn(chrome);
    await photograph('arranging-bring');
  });
  const dropped = asDrawn(place(cellsOf(START), 'w-calendar', { col: 2, row: 3 }, spanIn('L', 4), 4));
  expect(Object.fromEntries(Object.entries(middle).filter(([id]) => id !== 'slot'))).toEqual(Object.fromEntries(Object.entries(dropped).filter(([id]) => id !== 'w-calendar')));
  await expect.poll(async () => (await drawn(chrome))['w-calendar']).toEqual([2, 3, 2, 2]);
  await expect(chrome.locator('.dash-ghost')).toHaveCount(0);
  expect(await drawn(chrome)).toEqual(dropped);
  expect(dropped['w-advisories']).toEqual([2, 5, 2, 1]);
  // Let go off the board (over the window's top): nothing is added, and Add is back.
  await bridge('dashboard:remove', { id: 'w-calendar' });
  await expect(part('w-calendar')).toHaveCount(0);
  await galleryWidgets(chrome, 0);
  const again = await cardAndCell(chrome, 'w-calendar', { col: 2, row: 3 });
  await drag(chrome, again.at, { x: again.at.x, y: 4 });
  await expect(chrome.locator('.dash-ghost')).toHaveCount(0);
  await expect(add).not.toHaveClass(/dgl-aside/);
  expect((await view()).board.widgets.some((one) => one.id === 'w-calendar')).toBe(false);
  await chrome.keyboard.press('Escape');
  await expect(add).toHaveCount(0);
  // On a cell another part stands on, by the bridge: that part moves down (the landing rule).
  await bridge('dashboard:add', { id: 'w-calendar', at: { col: 0, row: 0, columns: 4 } });
  await expect.poll(async () => (await drawn(chrome))['w-calendar']).toEqual([0, 0, 2, 2]);
  expect((await drawn(chrome))['w-prs']).toEqual([0, 2, 2, 2]);
  expect(apart(await drawn(chrome))).toBe(true);
  // A press in Add from + puts it on the first free place, reading from the top left; ⌘Z takes it off again, ⇧⌘Z
  // puts it back.
  await bridge('dashboard:remove', { id: 'w-kev' });
  await expect(part('w-kev')).toHaveCount(0);
  const free = cellsOf(await drawn(chrome));
  let first: number[] = [];
  for (let row = 0; first.length === 0; row += 1) for (let col = 0; col + 2 <= 4 && first.length === 0; col += 1) if (isFree(free, { col, row }, spanIn('M', 4), 4)) first = [col, row, 2, 1];
  await (await addPanel(chrome, 'Widgets')).locator('[data-preset="w-kev"] .dgl-add').click();
  await expect.poll(async () => (await drawn(chrome))['w-kev']).toEqual(first);
  await expect(part('w-kev').locator('.wg-more')).toBeFocused();
  await chrome.keyboard.press('Meta+z');
  await expect(part('w-kev')).toHaveCount(0);
  await chrome.keyboard.press('Meta+Shift+z');
  await expect(part('w-kev')).toHaveCount(1);
});

test('motion: a size from the menu glides what moves aside; less motion fades it where it goes; nothing travels', async () => {
  test.setTimeout(90_000);
  const { chrome } = await open('motion');
  // (Where to press is read first: reading it scrolls the part into sight, which would move every part on the screen.)
  const pick = async (id: string, name: string, size: string): Promise<() => Promise<void>> => {
    const at = await pointOf(chrome, id, { fx: 0.5, fy: 0.7 });
    return async () => {
      await chrome.mouse.click(at.x, at.y, { button: 'right' });
      await chrome.getByRole('menu', { name }).getByRole('menuitemradio', { name: new RegExp(`^${size}`) }).click();
    };
  };
  const glided = await frames(chrome, await pick('w-prs', 'Open pull requests', 'Wide'));
  await expect.poll(async () => (await sizesOf())['w-prs']).toBe('W');
  expect(Math.max(...glided.map((one) => one.travel))).toBeGreaterThan(0);
  const between = passages(glided, ['w-prs']);
  expect(Object.keys(between).length).toBeGreaterThan(0);
  for (const [id, count] of Object.entries(between)) expect(count, `${id} glided`).toBeGreaterThan(0);
  await chrome.emulateMedia({ reducedMotion: 'reduce' });
  await chrome.mouse.move(4, 600);
  const less = await frames(chrome, await pick('w-tokens-daily', 'Tokens a day', 'Wide'));
  await expect.poll(async () => (await sizesOf())['w-tokens-daily']).toBe('W');
  expect(Math.max(...less.map((one) => one.travel))).toBe(0);
  const faded = passages(less, ['w-tokens-daily']);
  expect(Object.keys(faded).length).toBeGreaterThan(0);
  for (const id of Object.keys(faded)) expect(Math.min(...less.map((one) => one.parts[id]?.o ?? 1)), `${id} fades`).toBeLessThan(1);
  await chrome.emulateMedia({ reducedMotion: 'no-preference' });
});

/** Add (+) opened on a tab. */
async function addPanel(page: Page, tab: 'Widgets' | 'Make' | 'Boards') {
  await page.locator('.dash-head .dash-add').click();
  const card = page.getByRole('dialog', { name: 'Add' });
  await expect(card).toBeVisible();
  await card.getByRole('tab', { name: tab }).click();
  return card;
}

/** Add opened from + on its Widgets tab, the page scrolled down two rows first (the lower cells in sight, clear of the edges that scroll). */
async function galleryWidgets(page: Page, rows = 2) {
  const { row } = await grid(page);
  await page.evaluate((by) => (document.querySelector<HTMLElement>('.dash')!.scrollTop = by), rows * row);
  return addPanel(page, 'Widgets');
}

/**
 * A point on a Gallery card's name (never a button), and a point of a cell of the board (a fifth down: the ghost is held by its
 * first cell's middle, so its top left still lands on this cell, and the point stays clear of the bottom edge that scrolls).
 */
async function cardAndCell(page: Page, entry: string, cell: { col: number; row: number }) {
  const g = await grid(page);
  const out = await page.evaluate(
    ([id, c, r, u, row]) => {
      const name = document.querySelector(`.dash-gallery [data-preset="${id}"] .dgl-name`)!;
      name.scrollIntoView({ block: 'nearest' });
      const n = name.getBoundingClientRect();
      const b = document.querySelector('.dash-board')!.getBoundingClientRect();
      const at = { x: n.left + 8, y: n.top + n.height / 2 };
      return { at, to: { x: b.left + (c + 0.5) * u, y: b.top + (r + 0.2) * row }, press: (document.elementFromPoint(at.x, at.y) as HTMLElement | null)?.closest<HTMLElement>('[data-preset]')?.dataset['preset'] ?? '', height: innerHeight };
    },
    [entry, cell.col, cell.row, g.u, g.row] as const,
  );
  expect(out.press, 'the press lands on the card').toBe(entry);
  // In sight, and away from the 48 pt at each edge where a carry scrolls the page.
  expect(out.to.y, 'the cell is in sight').toBeLessThan(out.height - 80);
  expect(out.to.y, 'the cell is in sight').toBeGreaterThan(140);
  return out;
}

test('a Gallery card dragged onto the board: it lands on the cell it is let go on, over a restart; on a part, the landing rule; Escape or off the board adds nothing and the Gallery is back; Mozel’s own on the board is shown, not added twice', async () => {
  let { chrome } = await open('gallery-drag');
  expect(await drawn(chrome)).toEqual(START);
  // Hacker News (Large) onto the empty cell at column 3, row 5, beside the exploited list (+ would put it at the left under it).
  let card = await galleryWidgets(chrome);
  const far = await cardAndCell(chrome, 't-hn', { col: 2, row: 4 });
  await drag(chrome, far.at, far.to, async () => {
    await expect(card).toHaveClass(/dgl-aside/);
    expect(await hit(chrome, far.to)).toMatch(/^dash-board\b/);
    await expect(chrome.locator('.dash-ghost.with-face .mini-part[data-form="list"] .wt')).toHaveText('Hacker News');
    await expect.poll(async () => (await drawn(chrome))['slot']).toEqual([2, 4, 2, 2]);
    await expect(chrome.locator('.dash-board > .dash-cell')).not.toHaveCount(0);
    await photograph('gallery-drag');
  });
  await expect(card).toHaveCount(0);
  await expect.poll(async () => (await view()).board.widgets.find((one) => one.title === 'Hacker News')?.id ?? '').not.toBe('');
  const hn = (await view()).board.widgets.find((one) => one.title === 'Hacker News')!.id;
  await expect.poll(async () => (await drawn(chrome))[hn]).toEqual([2, 4, 2, 2]);
  await expect(chrome.locator('.dash-ghost')).toHaveCount(0);
  expect(await drawn(chrome)).toEqual({ ...START, [hn]: [2, 4, 2, 2] });
  await expect.poll(() => kept('gallery-drag').board.grid?.spots[hn]).toEqual({ col: 2, row: 4 });
  // Over a restart it stands there still.
  ({ chrome } = await open('gallery-drag'));
  await expect.poll(async () => (await drawn(chrome))[hn]).toEqual([2, 4, 2, 2]);
  expect(await drawn(chrome)).toEqual({ ...START, [hn]: [2, 4, 2, 2] });
  // Today's one thing (Medium) onto the tokens of today (Small, 2 1): not its size, so what is in the way moves straight down.
  const before = await drawn(chrome);
  card = await galleryWidgets(chrome, 0);
  const onto = await cardAndCell(chrome, 't-focus', { col: 2, row: 1 });
  await drag(chrome, onto.at, onto.to);
  await expect.poll(async () => (await view()).board.widgets.filter((one) => one.title === 'Today’s one thing').length).toBe(1);
  const focus = (await view()).board.widgets.find((one) => one.title === 'Today’s one thing')!.id;
  const landed = asDrawn(place(cellsOf(before), focus, { col: 2, row: 1 }, spanIn('M', 4), 4));
  await expect.poll(async () => (await drawn(chrome))[focus]).toEqual([2, 1, 2, 1]);
  expect(await drawn(chrome)).toEqual(landed);
  expect(landed['w-tokens-today']).not.toEqual(before['w-tokens-today']);
  expect(apart(landed)).toBe(true);
  // Escape while carrying: nothing is added, the Gallery is back on the shelf it was on.
  const count = (await view()).board.widgets.length;
  card = await galleryWidgets(chrome);
  const esc = await cardAndCell(chrome, 't-draft', { col: 0, row: 3 });
  await drag(
    chrome,
    esc.at,
    esc.to,
    async () => {
      await expect(card).toHaveClass(/dgl-aside/);
    },
    'escape',
  );
  await expect(card).toBeVisible();
  await expect(card).not.toHaveClass(/dgl-aside/);
  await expect(card.getByRole('tab', { name: 'Widgets' })).toHaveAttribute('aria-selected', 'true');
  await expect(chrome.locator('.dash-ghost')).toHaveCount(0);
  await expect(chrome.locator('.dash-board > .dash-slot')).toHaveCount(0);
  // Let go off the board (over the window's top): the same.
  await drag(chrome, esc.at, { x: esc.at.x, y: 4 });
  await expect(card).toBeVisible();
  await expect(card).not.toHaveClass(/dgl-aside/);
  expect((await view()).board.widgets.length).toBe(count);
  // Pull requests is on the board: carried, the outline stands on the part it is; let go, it is shown, never added twice.
  const prs = await cardAndCell(chrome, 'w-prs', { col: 0, row: 3 });
  await drag(chrome, prs.at, prs.to, async () => {
    await expect(chrome.locator('.dash-ghost')).toContainText('On the board already');
    await expect.poll(async () => JSON.stringify((await drawn(chrome))['slot'])).toBe(JSON.stringify((await drawn(chrome))['w-prs']));
  });
  await expect(card).toHaveCount(0);
  await expect(chrome.locator('.dash-board > .dash-here')).toHaveCount(1);
  await expect(part('w-prs')).toBeFocused();
  expect((await view()).board.widgets.length).toBe(count);
  expect((await view()).board.widgets.filter((one) => one.id === 'w-prs')).toHaveLength(1);
  // Its On the Board button does the same.
  card = await galleryWidgets(chrome);
  await card.locator('[data-preset="w-prs"] .dgl-add').click();
  await expect(card).toHaveCount(0);
  await expect(part('w-prs')).toBeFocused();
  expect((await view()).board.widgets.length).toBe(count);
});
