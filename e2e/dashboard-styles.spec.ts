// The dashboard's five styles: the dashboard's head offers them in their order with Quiet Desk chosen; a press draws
// the board at once, with no motion, and the choice is kept over a restart. Each style draws what tells it apart (Quiet
// Desk's posture, Star Chart's graticule and magnitude dots, Mission's time-first rows and As-of feet, Morning Paper's
// kickers, sentences and Source lines, Sumi Night's crests), and nowhere a sparkle. Words keep 4.5:1 and marks 3:1 in
// every style, in dark and in light, in four colours, on the panel's glass as the window draws it over the grounds a
// desktop may have.
//
// Nothing here reaches the network: the widgets read test sources (e2e/dash-board.ts) but Memory and Network, which are
// Mozel's own measures.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL, THROUGH_MAX, THROUGH_MIN } from '../src/shared/material.ts';
import { DASH_STYLES, type DashStyle } from '../src/shared/dash-styles.ts';
import { write } from './dash-board.ts';
import { launchMozel, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';

let mozel: App | null = null;
let base = '';
let profile = '';
let fixtureFile = '';
/** Whether this profile's board has been shown yet (it is placed at the columns of the first window that shows it). */
let placed = false;

const bridge = (c: string, p?: unknown) => mozel!.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const part = (id: string) => mozel!.chrome.locator(`.dash-board > .wg[data-widget="${id}"]`);
/**
 * Mozel on the suite's profile. Its first launch puts the window at the 1280 by 900 every test reads at before the board is
 * shown: the board keeps the columns of the first window that shows it, and one placed in a wider window is
 * drawn smaller at 1280 (four columns between both sidebars, a text's room one paragraph). So the board is the same
 * whichever test comes first, alone or after the others.
 */
const launch = async (): Promise<App> => {
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'], env: { MOZEL_WIDGET_FIXTURES: fixtureFile } });
  if (!placed) {
    await size(1280, 900);
    placed = true;
  }
  return mozel;
};
const close = async (): Promise<void> => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  mozel = null;
  expect(errors, errors.join('\n')).toEqual([]);
};
/** The dashboard in front, every widget read (Network's first read takes a second). */
async function openBoard(): Promise<void> {
  const { chrome } = mozel!;
  if (!(await chrome.locator('.dash-layer').isVisible())) await chrome.locator('.sidebar .dash-open').click();
  await expect(part('w-prs').locator('.li')).not.toHaveCount(0);
  await expect(part('w-network').locator('.rrow')).not.toHaveCount(0, { timeout: 20_000 });
  await expect(part('w-digest').locator('.dg p')).toHaveCount(3);
}
/** The window at a size of its own (kept over a restart, so each test says the size it reads at). */
const size = async (width: number, height: number): Promise<void> => {
  await mozel!.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ width: w, height: h }), [width, height] as const);
  await expect.poll(() => mozel!.chrome.evaluate(() => innerWidth)).toBeGreaterThan(width - 40);
  await expect.poll(() => mozel!.chrome.evaluate(() => innerWidth)).toBeLessThan(width + 1);
};
const setStyle = async (style: DashStyle): Promise<void> => {
  await bridge('settings:set', { dashboardStyle: style });
  await expect(mozel!.chrome.locator('.dash')).toHaveAttribute('data-ds', style);
};

test.beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-dash-styles-')));
  profile = path.join(base, 'profile');
  fixtureFile = write(profile, base);
  placed = false;
});

test.afterAll(async () => {
  await close();
});

test('the dashboard’s head offers the five styles in the set’s order, Quiet Desk checked; a press draws the board at once, with no motion, and is kept over a restart; Settings no longer has the row', async () => {
  // The style is set from the dashboard itself.
  await launch();
  const { chrome } = mozel!;
  await openBoard();
  await expect(chrome.locator('.dash')).toHaveAttribute('data-ds', 'quiet-desk');
  expect(((await bridge('settings:get')) as { dashboardStyle: string }).dashboardStyle).toBe('quiet-desk');
  const button = chrome.locator('.dash-head > .dash-style');
  const menu = chrome.locator('.dash-head > .ds-menu');
  await expect(button).toHaveAttribute('aria-label', 'Dashboard style: Quiet Desk');
  await expect(button.locator('.ds-spec')).toHaveAttribute('data-ds', 'quiet-desk');
  // A press: the menu, the five in their order, each its specimen and what it is for, the one in front checked.
  await button.click();
  await expect(menu).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  const rows = menu.locator('[role="menuitemradio"]');
  await expect(rows.locator('.ds-choice-name')).toHaveText(['Quiet Desk', 'Star Chart', 'Mission', 'Morning Paper', 'Sumi Night']);
  await expect(rows.locator('.ds-spec')).toHaveCount(5);
  await expect(rows.locator('.ds-choice-for').first()).toHaveText('Every day: soft cards, room to breathe, one sans');
  await expect(menu.locator('[aria-checked="true"] .ds-choice-name')).toHaveText('Quiet Desk');
  // Each name whole, and the menu inside the window.
  const whole = () => menu.evaluate((el) => [...el.querySelectorAll<HTMLElement>('.ds-choice-name')].filter((one) => one.scrollWidth > one.clientWidth + 1 || one.getClientRects().length > 1).map((one) => one.textContent));
  expect(await whole()).toEqual([]);
  expect(await menu.evaluate((el) => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  // Choosing: the board is drawn in the new style at once, nothing on it moves, the menu goes, the button says it.
  await rows.filter({ has: chrome.locator('.ds-choice-name', { hasText: /^Star Chart$/ }) }).click();
  await expect(chrome.locator('.dash')).toHaveAttribute('data-ds', 'star-chart');
  await expect(menu).toHaveCount(0);
  // Nothing moves: no glide of the app's own, no transition of a place or a size (a colour that eases under the pointer is not motion).
  const moving = () => chrome.evaluate(() => document.querySelector('.dash')!.getAnimations({ subtree: true }).filter((one) => !(one instanceof CSSTransition) || !/color|opacity|box-shadow|fill|stroke/.test(one.transitionProperty)).length);
  expect(await moving()).toBe(0);
  await expect(button).toHaveAttribute('aria-label', 'Dashboard style: Star Chart');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => ((await bridge('settings:get')) as { dashboardStyle: string }).dashboardStyle).toBe('star-chart');
  // A press outside puts the menu away.
  await button.click();
  await expect(menu).toBeVisible();
  await chrome.locator('.dash-board').click({ position: { x: 4, y: 4 } });
  await expect(menu).toHaveCount(0);
  // The narrow window: the stage as a 720 pt window leaves it beside both sidebars; the menu still inside the window, each name whole.
  const right = await chrome.evaluate(() => Math.round(document.querySelector('.sidebar-right')!.getBoundingClientRect().width));
  await size(720 + right, 900);
  await button.click();
  await expect(menu).toBeVisible();
  expect(await whole()).toEqual([]);
  expect(await menu.evaluate((el) => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await chrome.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  // Settings › Appearance has no row for it: one place for it.
  await chrome.locator('.dock button[title="Settings"]').click();
  await chrome.locator('.settings-nav .nav-item', { hasText: 'Appearance' }).click();
  await expect(chrome.locator('.settings .setting-row').first()).toBeVisible();
  await expect(chrome.locator('.setting-row', { has: chrome.locator('.label', { hasText: /^Dashboard style$/ }) })).toHaveCount(0);
  await chrome.keyboard.press('Escape');
  // Kept over a restart: the board comes up in it, and the head says so.
  await close();
  await launch();
  await openBoard();
  await expect(mozel!.chrome.locator('.dash')).toHaveAttribute('data-ds', 'star-chart');
  await expect(mozel!.chrome.locator('.dash-head > .dash-style')).toHaveAttribute('aria-label', 'Dashboard style: Star Chart');
  await size(1280, 900);
});

test('the style menu by the keyboard: Return opens it on the one in front with no motion, the arrows move, Return chooses and the keyboard is back on the button; Escape closes it there', async () => {
  if (!mozel) await launch();
  const { chrome } = mozel!;
  await openBoard();
  await setStyle('star-chart');
  const button = chrome.locator('.dash-head > .dash-style');
  const menu = chrome.locator('.dash-head > .ds-menu');
  await button.focus();
  await chrome.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  const focused = () => chrome.evaluate(() => document.activeElement?.querySelector('.ds-choice-name')?.textContent ?? document.activeElement?.className ?? '');
  await expect.poll(focused).toBe('Star Chart');
  // Opened by a key it is there at once: no animation on it.
  expect(await menu.evaluate((el) => el.getAnimations().length)).toBe(0);
  await chrome.keyboard.press('ArrowDown');
  await expect.poll(focused).toBe('Mission');
  await chrome.keyboard.press('End');
  await expect.poll(focused).toBe('Sumi Night');
  await chrome.keyboard.press('Home');
  await expect.poll(focused).toBe('Quiet Desk');
  await chrome.keyboard.press('ArrowUp');
  await expect.poll(focused).toBe('Sumi Night');
  // Escape: the menu goes, nothing is chosen, the keyboard is back on the button.
  await chrome.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(chrome.locator('.dash')).toHaveAttribute('data-ds', 'star-chart');
  // Space opens it again; Return on a row chooses it, and the keyboard is on the (new) button.
  await chrome.keyboard.press('Space');
  await expect(menu).toBeVisible();
  await chrome.keyboard.press('ArrowDown');
  await expect.poll(focused).toBe('Mission');
  await chrome.keyboard.press('Enter');
  await expect(chrome.locator('.dash')).toHaveAttribute('data-ds', 'mission');
  await expect(menu).toHaveCount(0);
  await expect(chrome.locator('.dash-head > .dash-style')).toBeFocused();
  await expect.poll(async () => ((await bridge('settings:get')) as { dashboardStyle: string }).dashboardStyle).toBe('mission');
  // By a press the menu fades in (opacity and a slight scale, under 200 ms).
  await chrome.locator('.dash-head > .dash-style').click();
  await expect(menu).toBeVisible();
  const timing = await menu.evaluate((el) => el.getAnimations().map((one) => Number((one.effect as KeyframeEffect).getTiming().duration)));
  expect(timing.length).toBe(1);
  expect(timing[0]!).toBeLessThanOrEqual(200);
  await chrome.keyboard.press('Escape');
  await setStyle('quiet-desk');
});

test('each style draws what tells it apart, and no style draws a sparkle', async () => {
  if (!mozel) await launch();
  const { chrome } = mozel!;
  // The width the board was placed at (launch).
  await size(1280, 900);
  await openBoard();
  const style = (selector: string, property: string) => chrome.locator(selector).first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property);
  for (const one of DASH_STYLES) {
    await setStyle(one);
    // Every style: a model's text and its byline slope, measured figures stand; who wrote it in words, no sparkle.
    expect(await style('.wg[data-widget="w-digest"] .dg p', 'font-style'), one).toBe('italic');
    expect(await style('.wg[data-widget="w-digest"] .wby', 'font-style'), one).toBe('italic');
    await expect(part('w-digest').locator('.wby')).toHaveText('Written by Haiku 4.5');
    expect(await style('.wg[data-widget="w-tokens"] .big', 'font-style'), one).toBe('normal');
    await expect(chrome.locator('.dash svg[data-icon="spark"]')).toHaveCount(0);
    // Only Star Chart draws lines from the grid; only Morning Paper a sentence and a Source line; only Mission an As-of foot.
    await expect(chrome.locator('.dash > .dash-orn')).toHaveCount(one === 'star-chart' ? 1 : 0);
    await expect(chrome.locator('.dash .ds-lead')).toHaveCount(one === 'morning-paper' ? 8 : 0);
    await expect(chrome.locator('.dash .wsrc')).toHaveCount(one === 'morning-paper' ? 9 : 0);
    await expect(chrome.locator('.dash .wasof')).toHaveCount(one === 'mission' ? 8 : 0);
  }
  // Quiet Desk: no line round a card, the source's sign on a tile, the font of the desk.
  await setStyle('quiet-desk');
  expect(await style('.wg[data-widget="w-prs"]', 'box-shadow')).toBe('none');
  expect(await style('.wg[data-widget="w-prs"] .wm', 'width')).toBe('24px');
  expect(await style('.wg[data-widget="w-prs"] .wt', 'font-family')).toContain('Avenir Next');
  // Star Chart: titles in an italic serif; the bigger dot for what calls; the lines and ticks of the chart; no scroll sideways.
  await setStyle('star-chart');
  expect(await style('.wg[data-widget="w-prs"] .wt', 'font-style')).toBe('italic');
  expect(await style('.wg[data-widget="w-prs"] .wt', 'font-family')).toContain('Iowan Old Style');
  await expect(part('w-prs').locator('.wm')).toHaveAttribute('data-level', 'needs-you');
  await expect(part('w-plan').locator('.wm')).toHaveAttribute('data-level', 'look');
  await expect(part('w-tokens').locator('.wm')).toHaveAttribute('data-level', 'none');
  await expect(part('w-prs').locator('.wm')).toHaveAttribute('aria-label', 'Needs you');
  const radius = (id: string) => part(id).locator('.wm circle').first().getAttribute('r');
  expect(Number(await radius('w-prs'))).toBeGreaterThan(Number(await radius('w-plan')));
  expect(Number(await radius('w-plan'))).toBeGreaterThan(Number(await radius('w-tokens')));
  const lines = await chrome.evaluate(() => {
    const svg = document.querySelector<SVGSVGElement>('.dash > .dash-orn')!;
    const board = document.querySelector<HTMLElement>('.dash-board')!;
    const dash = document.querySelector<HTMLElement>('.dash')!;
    return { width: Number(svg.getAttribute('width')), board: board.offsetWidth, lines: svg.querySelector('.orn-lines')!.getAttribute('d')!.split('M').length - 1, ticks: svg.querySelector('.orn-long')!.getAttribute('d')!.split('M').length - 1, scrolls: dash.scrollWidth > dash.clientWidth };
  });
  expect(Math.abs(lines.width - lines.board)).toBeLessThan(1.5);
  expect(lines.lines).toBeGreaterThan(8);
  expect(lines.ticks).toBeGreaterThan(8);
  expect(lines.scrolls).toBe(false);
  // Mission: the time leads each row; each foot says when it was read and how often; the time at the top right stands
  // only for a model's text; packed panels and a square lamp.
  await setStyle('mission');
  const order = await part('w-prs').locator('.li').first().evaluate((li) => [li.querySelector('.wg-when')!.getBoundingClientRect().left, li.querySelector('.tl')!.getBoundingClientRect().left]);
  expect(order[0]).toBeLessThan(order[1]!);
  await expect(part('w-prs').locator('.wasof')).toHaveText(/^As of \d{1,2}:\d\d · Every 15 min$/);
  await expect(part('w-memory').locator('.wasof')).toHaveText(/^As of \d{1,2}:\d\d · Live$/);
  await expect(part('w-prs').locator('.wh > .wa')).toBeHidden();
  await expect(part('w-digest').locator('.wh > .wa')).toBeVisible();
  await expect(part('w-digest').locator('.wasof')).toHaveCount(0);
  await expect(part('w-prs').locator('.wm .ds-lamp.needs-you')).toHaveCount(1);
  // A list keeps the rows its box has room for above its foot, measured: the advisories at M two of four and the line
  // that says the rest, which ends above the As-of foot (three rows would run into it).
  await expect(part('w-adv').locator('.li')).toHaveCount(2);
  await expect(part('w-adv').locator('.wg-rest')).toHaveText('and 2 more');
  expect(await part('w-adv').evaluate((el) => el.querySelector('.wasof')!.getBoundingClientRect().top - el.querySelector('.wg-rest')!.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(0);
  expect(await style('.wg[data-widget="w-prs"] .wt', 'text-transform')).toBe('uppercase');
  expect(await style('.wg[data-widget="w-prs"] .wg-when', 'font-family')).toContain('Menlo');
  // Morning Paper: the name a small capital kicker over the state in one sentence; Source at the foot; the dateline.
  await setStyle('morning-paper');
  expect(await style('.wg[data-widget="w-prs"] .wt', 'text-transform')).toBe('uppercase');
  await expect(part('w-prs').locator('.ds-lead')).toHaveText('1 needs you, 1 is failing');
  await expect(part('w-plan').locator('.ds-lead')).toHaveText('Codex is at 88 % of its limit');
  await expect(part('w-adv').locator('.ds-lead')).toHaveText('One critical: tinyzip 0.9.2 in said');
  await expect(part('w-daily').locator('.ds-lead')).toHaveText(/^4\.48M in 14 days, most on Nov 19$/);
  await expect(part('w-digest').locator('.ds-lead')).toHaveCount(0);
  await expect(part('w-memory').locator('.wsrc')).toHaveText('Source: Mozel, by process tree');
  await expect(part('w-digest').locator('.wsrc')).toHaveText('Source: Haiku 4.5 over 4 sources');
  expect(await style('.wg[data-widget="w-prs"] .ds-lead', 'font-family')).toContain('Charter');
  // What the sentence says is not said again in large.
  await expect(part('w-daily').locator('.trend-top')).toBeHidden();
  await expect(part('w-tokens').locator('.delta')).toBeHidden();
  await expect(chrome.locator('.dash-head .dash-date')).toHaveText(/^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2} · \d{1,2}:\d\d$/);
  // Sumi Night: a crest for each family of source; mincho for running text; no frame.
  await setStyle('sumi-night');
  await expect(part('w-network').locator('.wm')).toHaveAttribute('data-family', 'net');
  await expect(part('w-memory').locator('.wm')).toHaveAttribute('data-family', 'mozel');
  await expect(part('w-digest').locator('.wm')).toHaveAttribute('data-family', 'model');
  await expect(part('w-prs').locator('.wm .ds-crest')).toHaveCount(1);
  expect(await style('.wg[data-widget="w-kev"] .li', 'font-family')).toContain('Hiragino Mincho');
  expect(await style('.wg[data-widget="w-prs"]', 'background-color')).toBe('rgba(0, 0, 0, 0)');
  await setStyle('quiet-desk');
});

test('a board drawn smaller keeps only the rows each box has room for, in every style, and says the rest', async () => {
  // A profile of its own: its board placed at four columns in a wide window, then read in a narrower one, where it is drawn
  // smaller as a whole. The rows are measured as seen and the room too, so that under the zoom no list keeps rows that run
  // past its box and are cut off by it.
  await close();
  const own = path.join(base, 'zoomed');
  const fixtures = write(own, base);
  mozel = await launchMozel(own, { args: ['--use-mock-keychain'], env: { MOZEL_WIDGET_FIXTURES: fixtures } });
  const { chrome } = mozel;
  await size(1600, 900);
  await openBoard();
  await expect.poll(() => chrome.evaluate(() => document.querySelector<HTMLElement>('.dash')!.dataset['columns'])).toBe('4');
  await size(1280, 900);
  await expect.poll(() => chrome.evaluate(() => Number(document.querySelector<HTMLElement>('.dash-board')!.style.zoom || 1))).toBeLessThan(1);
  for (const one of DASH_STYLES) {
    await setStyle(one);
    // Each list's last row (or its "and 3 more", or its foot) ends inside the list's box, as seen.
    const past = () =>
      chrome.evaluate(() => {
        const out: string[] = [];
        for (const list of document.querySelectorAll<HTMLElement>('.dash-board > .wg > .wg-face > .wg-body > :is(.wg-list, .bars, .meter, .dg, .wtk)')) {
          if (list.closest('[data-fit="scroll"]')) continue;
          const bottom = list.getBoundingClientRect().bottom;
          for (const row of list.children)
            if (row.getClientRects().length > 0 && row.getBoundingClientRect().bottom > bottom + 0.5) out.push(`${list.closest('.wg')!.getAttribute('data-widget')} ${(row.getBoundingClientRect().bottom - bottom).toFixed(1)} px`);
        }
        return out;
      });
    await expect.poll(past, one).toEqual([]);
    // The digest's three paragraphs: those it keeps and those it says.
    const told = await part('w-digest').evaluate((el) => el.querySelectorAll('.dg p').length + Number(/\d+/.exec(el.querySelector('.dg .wg-rest')?.textContent ?? '')?.[0] ?? 0));
    expect(told, one).toBe(3);
  }
  await setStyle('quiet-desk');
  await close();
});

// ----- the floors: words and marks on the glass, read from the window's pixels ----------------------------------------------------

type Low = { low: number; which: string; count: number };

/**
 * The lowest contrast of the board's marks (the days' columns, a meter's fill against its well, a ranking's bar, the sign
 * before a title, a row's status mark) against what lies behind each, read as wordsOnGlass reads words: the marks are
 * hidden, the window photographed, the picture laid on each ground a desktop may have, and each mark's own colour laid
 * on every pixel of its box; the lowest but for one pixel in a hundred.
 */
async function marksOnGlass(page: Page, grounds: readonly string[]): Promise<Low> {
  const marks = await page.evaluate(() => {
    const colourOf = (el: Element): string => {
      for (const pseudo of [null, '::before', '::after'] as const) {
        const cs = getComputedStyle(el, pseudo);
        if (pseudo && cs.content === 'none') continue;
        if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') return cs.backgroundColor;
      }
      return getComputedStyle(el).color;
    };
    const found: Array<{ name: string; color: string; x: number; y: number; w: number; h: number }> = [];
    // Only what is in sight in the board's scroller: the rest is read once the board has been scrolled to it.
    const sight = document.querySelector('.dash')!.getBoundingClientRect();
    const add = (name: string, el: Element, color = colourOf(el)): void => {
      const r = el.getBoundingClientRect();
      const top = Math.max(r.top, sight.top);
      const bottom = Math.min(r.bottom, sight.bottom);
      if (r.width < 1 || bottom - top < 1 || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return;
      found.push({ name: `${name} (${el.closest('.wg')?.querySelector('.wt')?.textContent ?? ''})`, color, x: r.left, y: top, w: r.width, h: bottom - top });
    };
    for (const el of document.querySelectorAll('.dash-board .cols > i')) add(el.classList.contains('now') ? 'today’s column' : 'a column before today', el);
    for (const el of document.querySelectorAll('.dash-board .track > i')) add(el.closest('.mrow')?.classList.contains('warn') ? 'a meter near its limit' : 'a meter', el);
    for (const el of document.querySelectorAll('.dash-board .wg-bar')) add('a ranking’s bar', el);
    for (const el of document.querySelectorAll('.dash-board .wm > svg')) add('the sign before a title', el, getComputedStyle(el).color);
    for (const el of document.querySelectorAll('.dash-board .wg-mark > svg')) add('a row’s status mark', el, getComputedStyle(el).color);
    return found;
  });
  const hide = await page.addStyleTag({ content: '.dash-board :is(.cols > i, .track > i, .wg-bar, .wm > svg, .wg-mark > svg) { visibility: hidden !important; }' });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = (await page.screenshot()).toString('base64');
  await hide.evaluate((node) => (node as Element).remove());
  return page.evaluate(
    async ([data, list, onto]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      const k = img.naturalWidth / innerWidth;
      const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      probe.canvas.width = 1;
      probe.canvas.height = 1;
      const rgba = (css: string): number[] => {
        probe.clearRect(0, 0, 1, 1);
        probe.fillStyle = css;
        probe.fillRect(0, 0, 1, 1);
        const [r = 0, g = 0, b = 0, a = 0] = probe.getImageData(0, 0, 1, 1).data;
        return [r, g, b, a / 255];
      };
      const linear = (c: number): number => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
      const lum = (r: number, g: number, b: number): number => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
      const out = { low: 99, which: '', count: list.length };
      for (const ground of onto) {
        context.fillStyle = ground;
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0);
        for (const mark of list) {
          const [r = 0, g = 0, b = 0, a = 1] = rgba(mark.color);
          const x0 = Math.max(0, Math.floor(mark.x * k));
          const y0 = Math.max(0, Math.floor(mark.y * k));
          const w = Math.max(1, Math.min(canvas.width - x0, Math.round(mark.w * k)));
          const h = Math.max(1, Math.min(canvas.height - y0, Math.round(mark.h * k)));
          const pixels = context.getImageData(x0, y0, w, h).data;
          const values: number[] = [];
          for (let i = 0; i < pixels.length; i += 4) {
            const ink = lum(a * r + (1 - a) * pixels[i]!, a * g + (1 - a) * pixels[i + 1]!, a * b + (1 - a) * pixels[i + 2]!);
            const behind = lum(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!);
            values.push((Math.max(ink, behind) + 0.05) / (Math.min(ink, behind) + 0.05));
          }
          values.sort((p, q) => p - q);
          const low = values[Math.floor(values.length / 100)] ?? 99;
          if (low < out.low) {
            out.low = low;
            out.which = `${mark.name}, ${mark.color}, over ${ground}`;
          }
        }
      }
      return out;
    },
    [png, marks, grounds] as const,
  );
}

const COLOURS: Array<[string, string | null]> = [
  ['Default', null],
  ['Cerulean', '#2e6e84'],
  ['Graphite', '#555555'],
  ['Cinnamon', '#c46a4a'],
];

// The board is the chrome's own glass at the Glass setting: read at the share Mozel starts with and at the whole over
// the grounds macOS lays behind a clear window, and at the least over a desktop nothing has dimmed, white and black (as
// e2e/material.spec.ts reads the sidebar).
const SHARES: Array<[number, (look: 'dark' | 'light') => readonly string[]]> = [
  [THROUGH_MIN, () => ['#ffffff', '#000000']],
  [DEFAULT_MATERIAL.through, (look) => BEHIND_GROUNDS[look]],
  [THROUGH_MAX, (look) => BEHIND_GROUNDS[look]],
];

test('the board stands on the chrome’s glass: nothing of the page layer’s own under it, the panes out of sight, as much let through as the setting says', async () => {
  if (!mozel) await launch();
  const { chrome } = mozel!;
  await openBoard();
  for (const through of [THROUGH_MIN, DEFAULT_MATERIAL.through, THROUGH_MAX]) {
    await bridge('settings:set', { material: { through } });
    await expect.poll(() => chrome.evaluate(() => document.documentElement.style.getPropertyValue('--mat-see'))).toBe(String(through / 100));
    const look = await chrome.evaluate(() => {
      const layer = document.querySelector<HTMLElement>('.panel-layer')!;
      const panes = document.querySelector<HTMLElement>('.stage > :first-child')!;
      return { layer: getComputedStyle(layer).backgroundColor, panes: getComputedStyle(panes).visibility, card: getComputedStyle(document.querySelector('.dash-board > .wg[data-widget="w-prs"]')!).backgroundColor, well: getComputedStyle(document.documentElement).getPropertyValue('--mat-well').trim() };
    });
    expect(look.layer, String(through)).toBe('rgba(0, 0, 0, 0)');
    expect(look.panes, String(through)).toBe('hidden');
    // A card is the sidebar's well, light laid on the glass (it lets the glass through), not a solid patch.
    expect(Number(/[\d.]+\)$/.exec(look.card)?.[0].slice(0, -1) ?? '1'), `${through}: ${look.card}`).toBeLessThan(1);
  }
  await bridge('settings:set', { material: { through: DEFAULT_MATERIAL.through } });
  // The page layer is itself again for the other pages it holds (Settings, the desk), and the panes come back with the stage.
  await chrome.locator('.dock button[title="Settings"]').click();
  await expect(chrome.locator('.panel-layer')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await chrome.keyboard.press('Escape');
});

for (const look of ['dark', 'light'] as const)
  for (const [through, groundsOf] of SHARES)
  test(`every style keeps its floors ${look === 'dark' ? 'by night' : 'by day'} at ${through} % of the glass, in four colours: words 4.5 : 1, marks 3 : 1`, async () => {
    test.setTimeout(540_000);
    if (!mozel) await launch();
    const { chrome } = mozel!;
    // The width the board was placed at (launch).
    await size(1280, 900);
    await chrome.mouse.move(2, 400);
    await openBoard();
    await chrome.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const spaceId = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
    await chrome.emulateMedia({ colorScheme: look });
    await bridge('settings:set', { theme: look, material: { through } });
    await expect.poll(() => chrome.evaluate(() => document.documentElement.style.getPropertyValue('--mat-see'))).toBe(String(through / 100));
    /** Waits until the colours have stopped changing (they ease in), read from a word, a column and a meter. */
    const settled = async (): Promise<void> => {
      const read = () => chrome.evaluate(() => [document.querySelector('.wg .wt'), document.querySelector('.cols > i:not(.now)'), document.querySelector('.track > i')].map((el) => (el ? `${getComputedStyle(el).color} ${getComputedStyle(el).backgroundColor}` : '')).join('|'));
      let last = '';
      await expect.poll(async () => {
        const now = await read();
        const same = now === last;
        last = now;
        return same;
      }, { intervals: [300] }).toBe(true);
    };
    const readings: Record<string, { words: WordsOnGlass; marks: Low }> = {};
    for (const [name, colour] of COLOURS) {
      await bridge('space:colours', { spaceId, colour });
      for (const style of DASH_STYLES) {
        await setStyle(style);
        await chrome.mouse.move(2, 400);
        await settled();
        const grounds = groundsOf(look);
        // The whole board, a window's height at a time (Sumi Night and Morning Paper stand taller than the window).
        const pages = await chrome.evaluate(() => {
          const dash = document.querySelector<HTMLElement>('.dash')!;
          return Math.max(1, Math.ceil((dash.scrollHeight - dash.clientHeight) / (dash.clientHeight - 60)) + 1);
        });
        const reading: { words: WordsOnGlass; marks: Low } = { words: { low: 99, which: '', lines: 0 }, marks: { low: 99, which: '', count: 0 } };
        for (let page = 0; page < pages; page += 1) {
          await chrome.evaluate((n) => {
            const dash = document.querySelector<HTMLElement>('.dash')!;
            dash.scrollTop = n * (dash.clientHeight - 60);
          }, page);
          await chrome.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const words = await wordsOnGlass(chrome, '.dash', grounds);
          const marks = await marksOnGlass(chrome, grounds);
          reading.words = { low: Math.min(reading.words.low, words.low), which: words.low < reading.words.low ? words.which : reading.words.which, lines: reading.words.lines + words.lines };
          reading.marks = { low: Math.min(reading.marks.low, marks.low), which: marks.low < reading.marks.low ? marks.which : reading.marks.which, count: reading.marks.count + marks.count };
        }
        await chrome.evaluate(() => (document.querySelector<HTMLElement>('.dash')!.scrollTop = 0));
        readings[`${style} · ${name}`] = reading;
      }
    }
    await bridge('space:colours', { spaceId, colour: null });
    await bridge('settings:set', { material: { through: DEFAULT_MATERIAL.through } });
    await setStyle('quiet-desk');
    // The readings, one line per run, for the record.
    console.log(`floors ${look} ${through} % ${JSON.stringify(Object.fromEntries(Object.entries(readings).map(([key, r]) => [key, [Number(r.words.low.toFixed(2)), Number(r.marks.low.toFixed(2))]])))}`);
    const under: string[] = [];
    for (const [key, r] of Object.entries(readings)) {
      if (r.words.low < 4.5) under.push(`${key}: words ${r.words.low.toFixed(2)} (${r.words.which})`);
      if (r.marks.low < 3) under.push(`${key}: marks ${r.marks.low.toFixed(2)} (${r.marks.which})`);
      // Something was read: the board's lines of words, and its marks.
      expect(r.words.lines, key).toBeGreaterThan(40);
      expect(r.marks.count, key).toBeGreaterThan(20);
    }
    expect(under, JSON.stringify(readings, null, 1)).toEqual([]);
  });
