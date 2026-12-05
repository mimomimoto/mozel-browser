// The measure of a conversation T3 Code holds follows its pane: the whole pane where it is narrow, a measure of about a
// hundred letters where it is wide, with words a little larger in a wide pane. An answer's code blocks and tables and a
// call's output keep to the words at every width, what is longer scrolling in its own box. Measured on one answer (long
// words, a code block, a wide table; e2e/fixtures/wide-answer.md, played as the recorded prose run's answer) and a
// command's long output (the recorded command run, its output as T3 gives it), at six widths of the pane, made by the
// window's size and by a split, and in the conversation's own window. A line's letters are counted where the page draws
// them: each letter's box, and a new line where the box goes down. The conversations are threads of the stand-in for
// T3's server (e2e/fixtures/t3-fake.mjs), begun from Mozel.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL } from '../src/shared/material.ts';
import { launchMozel, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
/** The conversation that ran a command (its window's pane, and the one opened in a window of its own). */
let ranId = '';
/** The two threads this suite began (T3's own two recorded ones stand beside them). */
const launched: string[] = [];
const FIX = path.join(import.meta.dirname, 'fixtures');

test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const mainWindow = (width: number, height = 900) =>
  mozel.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 32, width: w, height: h }), [width, height] as const);

/**
 * The window for a single pane of `pane` px: the pane and the window's frame around it, which holds the projects'
 * sidebar at the right besides the left one's 290 px; asked again until the pane is as wide as wanted.
 */
const paneWindow = async (pane: number, height = 900) => {
  let width = pane + 290 + (await mozel.chrome.evaluate(() => Math.round(document.querySelector('.sidebar-right')!.getBoundingClientRect().width)));
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await mainWindow(width, height);
    const got = (await read(mozel.chrome, '.pane.active')).pane;
    if (got === pane) return;
    width += pane - got;
  }
};

type Box = { l: number; r: number; w: number };
interface Reading {
  pane: number;
  font: number;
  col: Box;
  prose: Box;
  composer: Box;
  you: Box;
  pre: Box;
  table: Box;
  /** The table's Save as CSV, and the right edge of its cells as drawn (its first row). */
  press: Box & { t: number };
  cells: Box & { t: number };
  /** What a command printed and its line, opened under its call (in the conversation that ran one): their outer edges. */
  out: Box | null;
  /** Whether the code block's long line and the wide table scroll sideways in their own boxes. */
  scrolls: { code: boolean; table: boolean };
  /** Letters in each full line of the first paragraph (English) and of the last (Japanese). */
  en: number[];
  ja: number[];
  /** What reaches past the pane, or makes the transcript or the dock scroll sideways. */
  over: string[];
  /** Words of the table's headings and its numbers that are broken across two lines (a path may wrap at its slashes). */
  broken: string[];
}

/** One reading of the conversation under `scope`, after its width has stopped changing. */
async function read(page: Page, scope: string): Promise<Reading> {
  const once = () =>
    page.evaluate((within) => {
      const cv = document.querySelector<HTMLElement>(`${within} .cv`)!;
      const box = (el: Element | null) => {
        const r = el!.getBoundingClientRect();
        return { l: Math.round(r.left * 10) / 10, r: Math.round(r.right * 10) / 10, w: Math.round(r.width * 10) / 10 };
      };
      const lines = (el: Element): number[] => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        const counts: number[] = [];
        let top: number | null = null;
        let n = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node as Text;
          for (let i = 0; i < text.length; i += 1) {
            range.setStart(text, i);
            range.setEnd(text, i + 1);
            const rect = range.getClientRects()[0];
            if (!rect) continue;
            if (top === null || rect.top - top > 4) {
              if (top !== null) counts.push(n);
              n = 0;
              top = rect.top;
            }
            n += 1;
          }
        }
        // The last line is as long as the paragraph leaves it: only full lines count.
        return counts;
      };
      const said = cv.querySelector('.cv-turn .cv-said')!;
      const broken: string[] = [];
      for (const cell of said.querySelectorAll(':scope > .cv-table-keep > table :is(th, td)')) {
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (const word of (node.textContent ?? '').matchAll(/\S+/g)) {
            const range = document.createRange();
            range.setStart(node, word.index);
            range.setEnd(node, word.index + word[0].length);
            const tops = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
            if (tops.size > 1 && (cell.tagName === 'TH' || /^[\d.,]+$/.test(word[0]))) broken.push(word[0]);
          }
        }
      }
      const paragraphs = [...said.querySelectorAll(':scope > p')];
      const pane = cv.getBoundingClientRect();
      const over: string[] = [];
      // What a box of its own clips (a code block's long line, which scrolls inside it) is that box's: the box is read.
      const clipped = (el: Element): boolean => {
        for (let up = el.parentElement; up && up !== cv; up = up.parentElement) {
          if (up.matches('.cv-scroll, .cv-dock')) return false;
          if (getComputedStyle(up).overflowX !== 'visible') return true;
        }
        return false;
      };
      for (const el of cv.querySelectorAll('.cv-col *, .cv-dock-col *')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || el.closest('[hidden]') || clipped(el)) continue;
        if (r.left < pane.left - 0.5 || r.right > pane.right + 0.5) over.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')} ${Math.round(r.left)}–${Math.round(r.right)} of ${Math.round(pane.left)}–${Math.round(pane.right)}`);
      }
      const scroll = cv.querySelector<HTMLElement>('.cv-scroll')!;
      const dock = cv.querySelector<HTMLElement>('.cv-dock')!;
      if (scroll.scrollWidth > scroll.clientWidth) over.push(`the transcript scrolls sideways: ${scroll.scrollWidth} > ${scroll.clientWidth}`);
      if (dock.scrollWidth > dock.clientWidth) over.push(`the dock is wider than the pane: ${dock.scrollWidth} > ${dock.clientWidth}`);
      return {
        pane: Math.round(pane.width),
        font: Number.parseFloat(getComputedStyle(paragraphs[0]!).fontSize),
        col: box(cv.querySelector('.cv-col')),
        prose: box(paragraphs[0]!),
        composer: box(cv.querySelector('.cv-composer')),
        you: box(cv.querySelectorAll('.cv-you')[1] ?? cv.querySelector('.cv-you')),
        pre: box(said.querySelector(':scope > pre')),
        table: box(said.querySelector(':scope > .cv-table-keep > table')),
        press: { ...box(said.querySelector(':scope > .cv-table-keep > .cv-table-tools')), t: Math.round(said.querySelector(':scope > .cv-table-keep > .cv-table-tools')!.getBoundingClientRect().top * 10) / 10 },
        cells: { ...box(said.querySelector(':scope > .cv-table-keep > table tr')), t: Math.round(said.querySelector(':scope > .cv-table-keep > table')!.getBoundingClientRect().top * 10) / 10 },
        out: (() => {
          const all = [...cv.querySelectorAll('.cv-call-body > .cv-out')].map((el) => el.getBoundingClientRect());
          if (all.length === 0) return null;
          const l = Math.min(...all.map((r) => r.left));
          const r = Math.max(...all.map((one) => one.right));
          return { l: Math.round(l * 10) / 10, r: Math.round(r * 10) / 10, w: Math.round((r - l) * 10) / 10 };
        })(),
        scrolls: (() => {
          const code = said.querySelector<HTMLElement>(':scope > pre > code')!;
          const table = said.querySelector<HTMLElement>(':scope > .cv-table-keep > table')!;
          return { code: code.scrollWidth > code.clientWidth, table: table.scrollWidth > table.clientWidth };
        })(),
        en: lines(paragraphs[0]!),
        ja: lines(paragraphs[paragraphs.length - 1]!),
        over,
        broken,
      };
    }, scope);
  // Settled: two readings a quarter of a second apart agree (a split's divider and the window's frame land in turn).
  let last = await once();
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await page.waitForTimeout(250);
    const next = await once();
    if (JSON.stringify(next) === JSON.stringify(last)) return next;
    last = next;
  }
  return last;
}

/** The size of what is read at a pane this wide (styles/conversation.css, --cv-text). */
const textAt = (pane: number) => Math.min(16, Math.max(14, 14 + (pane - 720) / 400));
const near = (a: number, b: number, by = 1) => Math.abs(a - b) <= by;
/** The readings in one line, for the record. */
const summary = (readings: Record<number, Reading>) =>
  JSON.stringify(Object.fromEntries(Object.entries(readings).map(([pane, got]) => [pane, { font: got.font, col: got.col.w, prose: got.prose.w, en: [Math.round((got.en.reduce((sum, n) => sum + n, 0) / got.en.length) * 10) / 10, Math.max(...got.en)], ja: Math.max(...got.ja), you: got.you.w, code: got.pre.w, table: got.table.w }])));

/** What every reading must hold, at every width. */
function holds(at: string, got: Reading): void {
  const font = textAt(got.pane);
  const pad = Math.min(20, Math.max(14, 0.03 * got.pane - 2));
  expect(got.over, at).toEqual([]);
  expect(got.broken, `${at}: words of the table broken in two`).toEqual([]);
  expect(near(got.font, font, 0.05), `${at}: the words are ${got.font} px, ${font.toFixed(2)} expected`).toBe(true);
  // The words and the column: the whole pane less its margins. The field's edges are the column's; your words end at its
  // right edge, never wider than 72 % of the words.
  const prose = got.pane - 16 - 2 * pad;
  expect(near(got.prose.w, prose, 1), `${at}: the words are ${got.prose.w} px wide, ${prose.toFixed(1)} expected`).toBe(true);
  const column = prose;
  expect(near(got.composer.w, column, 1), `${at}: the field is ${got.composer.w} px wide, ${column.toFixed(1)} expected`).toBe(true);
  expect(near(got.composer.l, got.prose.l), `${at}: the field ${JSON.stringify(got.composer)}, the words ${JSON.stringify(got.prose)}`).toBe(true);
  expect(near(got.you.r, got.composer.r), `${at}: your words end at ${got.you.r}, the column at ${got.composer.r}`).toBe(true);
  expect(got.you.w).toBeLessThanOrEqual(0.72 * got.prose.w + 1);
  // The code block and the table stand on the words' edges, as wide as they are; their long line and their ten columns
  // scroll sideways inside them. What a command printed stays inside the words too, under its call.
  for (const [name, block] of [['code', got.pre], ['table', got.table]] as const) {
    expect(near(block.l, got.prose.l) && near(block.r, got.composer.r), `${at}: the ${name} ${JSON.stringify(block)} off the column ${JSON.stringify(got.composer)}`).toBe(true);
  }
  // The table's Save as CSV belongs to it: at the top right of the table as seen, its cells' edge where they end inside
  // the column (a small table), the box's where they scroll on under it (a wide one).
  const seen = Math.min(got.cells.r, got.table.r);
  expect(got.press.r <= seen + 0.5 && got.press.r >= seen - 8 && got.press.t >= got.cells.t && got.press.t <= got.cells.t + 8, `${at}: the table's press ${JSON.stringify(got.press)}, its cells ${JSON.stringify(got.cells)}, its box ${JSON.stringify(got.table)}`).toBe(true);
  // A long line never widens the column (nothing is over, above); where the pane is narrower than the line, it scrolls
  // inside its block. With the words using the whole pane, the fixture's line fits from about 1300 px.
  if (got.pane <= 1000) expect(got.scrolls.code, at).toBe(true);
  if (got.out) expect(got.out.l >= got.prose.l - 0.5 && got.out.r <= got.composer.r + 0.5, `${at}: the output ${JSON.stringify(got.out)} off the column ${JSON.stringify(got.composer)}`).toBe(true);
}

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-width-')));
  const work = path.join(base, 'work');
  mkdirSync(work);
  const answer = readFileSync(path.join(FIX, 'wide-answer.md'), 'utf8');
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  // What the recorded command prints here: one long line (set before any thread is read: T3 is asked once per command).
  fake.setOutput('echo spike-ok', 'one-long-line-of-output '.repeat(16));
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  await bridge('t3:pair', { link: fake.pairingLink() });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind).toBe('connected');
  type Snap = { spaces: Array<{ groups: Array<{ root: string | null }> }> };
  fake.addProjectElsewhere({ title: 'work', root: work });
  await expect.poll(async () => ((await bridge('state:get')) as Snap).spaces.flatMap((space) => space.groups).some((group) => group.root === work)).toBe(true);
  const idle = () => expect.poll(async () => ((await bridge('agent:list')) as Array<{ status: string }>).every((one) => one.status === 'idle'), { timeout: 30_000 }).toBe(true);
  // Two conversations, each answered with the wide answer (the recorded prose run, its words replaced).
  for (const prompt of ['Recite the answer', 'Recite the answer again']) {
    fake.nextAnswer(answer);
    const { taskId } = (await bridge('task:create', { prompt, presetId: 'shell', cwd: work, isolation: 'local', start: { access: 'supervised' } })) as { taskId: string };
    expect(taskId).toMatch(/^t3-/);
    launched.push(taskId);
    await idle();
  }
  const conv = mozel.chrome.locator('.pane.active .cv');
  await expect(conv.locator('.cv-turn').first().locator('.cv-foot')).toHaveClass(/completed/, { timeout: 30_000 });
  // A long message of the user's, to see how wide your words stand.
  fake.nextAnswer('Noted.');
  await conv.locator('.cv-input').fill('Thanks, that is clear. Before you change it, check whether the walk still visits the children of a block in the order of the source, since the formatter relies on that order and its tests do not cover a block nested more than three deep.');
  await conv.locator('.cv-input').press('Enter');
  await expect(conv.locator('.cv-turn')).toHaveCount(2, { timeout: 20_000 });
  await expect(conv.locator('.cv-turn').nth(1).locator('.cv-foot')).toHaveClass(/completed/, { timeout: 30_000 });
  await idle();
  // A command whose output is one long line (the recorded command run), opened under its call.
  await conv.locator('.cv-input').fill('Run the echo for me');
  await conv.locator('.cv-input').press('Enter');
  const ran = conv.locator('.cv-turn').nth(2);
  await expect(ran.locator('.cv-foot')).toHaveClass(/completed/, { timeout: 30_000 });
  await idle();
  // An ended turn shows its work as one line: unfolded, the call is pressed.
  await ran.locator('.cv-turn-fold').click();
  await ran.locator('.cv-call-line').click();
  await expect(ran.locator('.cv-out:not(.detail)')).toContainText('one-long-line-of-output');
  const snap = (await bridge('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string }> };
  ranId = snap.spaces.find((space) => space.id === snap.activeSpaceId)!.activeItemId;
});

test('a pane as wide as a window: the words use its whole width, a little larger; code and the table keep to them', async () => {
  test.setTimeout(120_000);
  const readings: Record<number, Reading> = {};
  for (const pane of [1000, 1400, 1900, 2400]) {
    // The window's frame is the pane and the sidebar's 290 px; asked again until the pane is as wide as wanted.
    let width = pane + 290;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await mainWindow(width);
      const got = (await read(mozel.chrome, '.pane.active')).pane;
      if (got === pane) break;
      width += pane - got;
    }
    const got = await read(mozel.chrome, '.pane.active');
    expect(got.pane).toBe(pane);
    expect(got.out, `pane ${pane}: the command's output`).not.toBeNull();
    holds(`pane ${pane}`, got);
    readings[pane] = got;
  }
  expect(readings[1900]!.font).toBe(16);
  // The lines of words are long, not short: more than 85 letters on average where the measure holds.
  for (const pane of [1000, 1400, 1900, 2400]) {
    const en = readings[pane]!.en;
    expect(en.reduce((sum, n) => sum + n, 0) / en.length, `pane ${pane}: ${en.join(' ')}`).toBeGreaterThan(85);
  }
  console.log(`widths ${summary(readings)}`);
  // Drawn as a box that scrolls, the table is still a table to assistive technology: Chromium's own tree says so.
  const cdp = await mozel.app.context().newCDPSession(mozel.chrome);
  const { nodes } = (await cdp.send('Accessibility.getFullAXTree')) as { nodes: Array<{ role?: { value: string } }> };
  const roles = (role: string) => nodes.filter((node) => node.role?.value === role).length;
  expect(await mozel.chrome.evaluate(() => getComputedStyle(document.querySelector('.pane.active .cv-turn > .cv-said > .cv-table-keep > table')!).display)).toBe('block');
  expect([roles('table'), roles('columnheader'), roles('row')]).toEqual([1, 10, 4]);
  await cdp.detach();
});

test('narrow panes of a split: the whole pane less a margin that narrows with it, and the same rule', async () => {
  test.setTimeout(120_000);
  const snap = (await bridge('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; itemIds: string[] }>; items: Record<string, { kind: string; threadId?: string }> };
  const agents = snap.spaces.find((space) => space.id === snap.activeSpaceId)!.itemIds.filter((id) => snap.items[id]!.kind === 'agent' && launched.includes(snap.items[id]!.threadId ?? ''));
  expect(agents).toHaveLength(2);
  await bridge('item:activate', { itemId: agents[0] });
  await bridge('layout:set', { kind: 'columns', itemIds: agents });
  await expect(mozel.chrome.locator('.pane')).toHaveCount(2);
  const readings: Record<number, Reading> = {};
  for (const pane of [420, 720]) {
    let width = 2 * pane + 300;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await mainWindow(width);
      const got = (await read(mozel.chrome, '.pane.active')).pane;
      if (got === pane) break;
      width += 2 * (pane - got);
    }
    const got = await read(mozel.chrome, '.pane.active');
    expect(got.pane).toBe(pane);
    holds(`split pane ${pane}`, got);
    // The whole pane: the column fills the scroller (less its 8 px gutters) at 420; at 720 it has just met its measure.
    if (pane === 420) expect(got.col.w).toBe(pane - 16);
    expect(got.font).toBe(14);
    readings[pane] = got;
  }
  console.log(`split widths ${summary(readings)}`);
  // The wide table scrolls under its Save as CSV: scrolled to its end, the press stays at the box's top right and shows
  // on hover.
  expect(readings[720]!.scrolls.table).toBe(true);
  const holder = mozel.chrome.locator('.pane.active .cv-turn > .cv-said > .cv-table-keep').first();
  const at = () => holder.evaluate((el) => {
    const r = el.querySelector('.cv-table-tools')!.getBoundingClientRect();
    return { r: Math.round(r.right), t: Math.round(r.top - el.querySelector('table')!.getBoundingClientRect().top) };
  });
  const before = await at();
  await holder.evaluate((el) => (el.querySelector('table')!.scrollLeft = 1e6));
  expect(await holder.evaluate((el) => el.querySelector('table')!.scrollLeft)).toBeGreaterThan(0);
  expect(await at()).toEqual(before);
  await holder.locator('table').hover();
  await expect(holder.locator('.cv-save-table')).toHaveCSS('opacity', '1');
  await holder.evaluate((el) => (el.querySelector('table')!.scrollLeft = 0));
  // The other pane of the split, drawn by the same rule.
  const other = await mozel.chrome.evaluate(() => {
    const cvs = [...document.querySelectorAll('.pane .cv')].map((cv) => cv.querySelector('.cv-col')!.getBoundingClientRect().width);
    return cvs;
  });
  expect(new Set(other.map((w) => Math.round(w))).size).toBe(1);
  const split = ((await bridge('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; splits: Array<{ id: string }> }> }).spaces.find((space) => space.id === snap.activeSpaceId)!.splits[0]!;
  await bridge('split:dissolve', { splitId: split.id });
  await expect(mozel.chrome.locator('.pane')).toHaveCount(1);
});

test('in its own window the conversation keeps the rule, and a width follows the window at once, with nothing animated', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  await bridge('item:activate', { itemId: ranId });
  await expect(chrome.locator('.pane.active .cv .cv-turn')).toHaveCount(3);
  const opened = mozel.app.waitForEvent('window', { predicate: (page) => page.url().includes('/conversation.html') });
  await chrome.locator('.pane.active .cv .cv-more-menu').first().click();
  await chrome.locator('.cv-menu .cv-menu-row', { has: chrome.locator('.cv-menu-label', { hasText: /^Open in New Window$/ }) }).click();
  const own = await opened;
  await expect(own.locator('.cvwin-body .cv .cv-said table')).toHaveCount(1, { timeout: 20_000 });
  // The command's output, opened here too.
  const ran = own.locator('.cvwin-body .cv .cv-turn').nth(2);
  // An ended turn shows its work as one line: unfolded, the call is pressed.
  await ran.locator('.cv-turn-fold').click();
  await ran.locator('.cv-call-line').click();
  await expect(ran.locator('.cv-out:not(.detail)')).toContainText('one-long-line-of-output');
  for (const width of [600, 1500]) {
    await mozel.app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().includes('/conversation.html'))!.setBounds({ x: 40, y: 60, width: w, height: 900 }), width);
    const got = await read(own, '.cvwin-body');
    expect(got.pane).toBe(width);
    expect(got.out, `its window at ${width}: the command's output`).not.toBeNull();
    holds(`its window at ${width}`, got);
  }
  // No width moves by a transition or an animation: what a drag asks for is there in the next frame.
  const moving = await own.evaluate(() => {
    const parts = ['.cv-col', '.cv-dock-col', '.cv-said', '.cv-you', '.cv-composer'].map((sel) => document.querySelector(sel)!);
    return parts.flatMap((el) => [...getComputedStyle(el).transitionProperty.split(', ').filter((name) => /width|padding|margin|font|all/.test(name) && getComputedStyle(el).transitionDuration !== '0s'), ...el.getAnimations().map((a) => (a as CSSAnimation).animationName ?? 'animation')]);
  });
  expect(moving).toEqual([]);
  await own.close();
});

test('words typed in the field stay whole when a wider pane makes them larger', async () => {
  const { chrome } = mozel;
  const field = chrome.locator('.pane.active .cv-input');
  await paneWindow(1000);
  await expect.poll(async () => (await read(chrome, '.pane.active')).pane).toBe(1000);
  await field.fill('First line of a draft\nand its second line');
  const fits = () => field.evaluate((el: HTMLTextAreaElement) => ({ size: getComputedStyle(el).fontSize, cut: el.scrollHeight - el.clientHeight }));
  expect((await fits()).cut).toBe(0);
  // Larger words in the same field: it is as tall as they are, a frame after the window has its new width.
  await paneWindow(1900);
  await expect.poll(fits).toEqual({ size: '16px', cut: 0 });
  await field.fill('');
});

test('a zoomed column (--cv-zoom) stays inside its pane and still fills it', async () => {
  const { chrome } = mozel;
  await paneWindow(1900);
  const plain = await read(chrome, '.pane.active');
  await chrome.evaluate(() => document.documentElement.style.setProperty('--cv-zoom', '1.25'));
  const zoomed = await read(chrome, '.pane.active');
  await chrome.evaluate(() => document.documentElement.style.removeProperty('--cv-zoom'));
  expect(zoomed.over).toEqual([]);
  // The words fill the pane at either size (the whole width): zoomed, they are as wide on the screen.
  expect(Math.abs(zoomed.prose.w - plain.prose.w)).toBeLessThanOrEqual(plain.prose.w * 0.02);
  expect(Math.max(...zoomed.en)).toBeLessThan(Math.max(...plain.en));
});

test('the wide conversation stands on the glass: every word keeps its contrast, by night and by day', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  await paneWindow(2400, 1100);
  await chrome.mouse.move(5, 1080);
  // The answer's top in sight: its words and its code block (and its table, where the page has room), not only the turn
  // after it.
  await chrome.evaluate(() => {
    document.querySelector('.pane.active .cv-scroll')!.scrollTop = 0;
  });
  await expect.poll(() => chrome.evaluate(() => document.querySelector('.pane.active .cv-said > pre')!.getBoundingClientRect().bottom < innerHeight - 140)).toBe(true);
  // The way back to the end floats over whatever line lies above the field (here a row of the table): its own disc is
  // that line's ground there, not the glass. Read with it put away, as at the end of a conversation.
  await chrome.addStyleTag({ content: '.pane.active .cv-jump { display: none !important; }' });
  const lowest: Record<string, WordsOnGlass> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme, material: { through: DEFAULT_MATERIAL.through } });
    await expect.poll(() => chrome.evaluate(() => getComputedStyle(document.body).textShadow)).toBeTruthy();
    // Read once the colours have changed: no transition of the new appearance under way (a reading taken mid-transition
    // would mix the two appearances).
    await expect.poll(() => chrome.evaluate(() => document.getAnimations().filter((animation) => animation instanceof CSSTransition && animation.playState === 'running').length), { timeout: 15_000 }).toBe(0);
    await chrome.waitForTimeout(300);
    lowest[scheme] = await wordsOnGlass(chrome, '.pane.active .cv', BEHIND_GROUNDS[scheme]);
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThan(20);
});
