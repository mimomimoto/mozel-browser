// The lip of a pane in a split: at each pane's top a grip that moves the pane (dragged onto another
// pane's middle the two change places, onto its edge it moves there; the keys do the same from the grip) and the pane's
// own ×. The page begins under the lip: neither stands over a page, nor over a terminal's own content. A pane alone has
// none.
import { expect, test, type Locator } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { launchMozel, signsOnGlass, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;
let a = '';
let b = '';
let c = '';

const bridge = (ch: string, p?: unknown) => mozel.chrome.evaluate(([name, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(name, pl), [ch, p] as const);
interface Tree { kind: string; direction?: string; value?: string; a?: Tree; b?: Tree }
interface Snapshot {
  spaces: Array<{ activeItemId: string | null; layout: { itemIds: string[]; root: Tree } | null }>;
  items: Record<string, { kind: string; title: string; sessionId?: string }>;
}
const state = async () => (await bridge('state:get')) as Snapshot;
const layout = async () => (await state()).spaces[0]!.layout;
/** The native views that show, with their rectangles, by their address. */
const views = () =>
  mozel.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.contentView.children
      .filter((v) => 'webContents' in v)
      .map((v) => ({ url: (v as unknown as { webContents: Electron.WebContents }).webContents.getURL(), visible: v.getVisible(), ...v.getBounds() })),
  );
const pane = (id: string): Locator => mozel.chrome.locator(`.pane[data-item="${id}"]`);
const grip = (id: string): Locator => pane(id).locator('.pane-lip .pane-grip');
const close = (id: string): Locator => pane(id).locator('.pane-lip .pane-close');
/** What the chrome page has at a point: a press there lands on it. */
const at = (x: number, y: number) => mozel.chrome.evaluate(([px, py]) => { const el = document.elementFromPoint(px, py); return el ? `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}` : ''; }, [x, y] as const);
const centre = async (locator: Locator) => { const box = (await locator.boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }; };
/** Waits until the panes stand still (a glide follows every change of the layout). */
const settled = async () => {
  let last = '';
  await expect
    .poll(async () => {
      const now = await mozel.chrome.evaluate(() => JSON.stringify([...document.querySelectorAll('.pane')].map((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })));
      const still = now === last;
      last = now;
      return still;
    }, { intervals: [200] })
    .toBe(true);
};

test.beforeAll(async () => {
  const page = (title: string) => `<!doctype html><title>${title}</title><body style="margin:0"><button id="corner" style="position:absolute;left:0;top:0;width:40px;height:30px;margin:0">${title[0]}</button><h1 style="margin:60px 20px">${title}</h1></body>`;
  server = await startServer({ '/a': page('Alpha'), '/b': page('Beta'), '/c': page('Gamma') });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  a = ((await bridge('item:create', { kind: 'web', url: `${server.url}/a` })) as { itemId: string }).itemId;
  b = ((await bridge('item:create', { kind: 'web', url: `${server.url}/b` })) as { itemId: string }).itemId;
  c = ((await bridge('item:create', { kind: 'web', url: `${server.url}/c` })) as { itemId: string }).itemId;
  await expect(mozel.chrome.locator('.list .item', { hasText: 'Gamma' })).toBeVisible();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('in a split each pane has its lip, a grip and a ×, and the page begins under it; a pane alone has none', async () => {
  const { chrome } = mozel;
  await bridge('layout:set', { kind: 'single', itemIds: [a] });
  await bridge('item:activate', { itemId: a });
  await expect(chrome.locator('.pane')).toHaveCount(1);
  await expect(chrome.locator('.pane-lip:visible')).toHaveCount(0);
  await bridge('layout:set', { kind: 'columns', itemIds: [a, b] });
  await settled();
  await expect(chrome.locator('.pane-lip:visible')).toHaveCount(2);
  for (const [id, url] of [[a, `${server.url}/a`], [b, `${server.url}/b`]] as const) {
    await expect(grip(id)).toHaveAttribute('aria-label', /^Move (Alpha|Beta)$/);
    await expect(close(id)).toHaveAttribute('aria-label', /^Remove (Alpha|Beta) from the layout$/);
    const box = (await pane(id).boundingBox())!;
    const g = await centre(grip(id));
    const x = await centre(close(id));
    // At the pane's top left, the × beside the grip; each takes a press (nothing of the chrome over them).
    expect(g.box.x - box.x).toBeLessThan(8);
    expect(g.box.y - box.y).toBeLessThan(4);
    expect(x.box.x).toBeGreaterThan(g.box.x + g.box.width - 1);
    expect(await at(g.x, g.y)).toMatch(/^button\.pane-grip/);
    expect(await at(x.x, x.y)).toMatch(/^button\.pane-close/);
    // The page's view begins under them, so that its own top left (its corner button) is the page's, never covered.
    await expect.poll(async () => (await views()).some((v) => v.visible && v.url === url)).toBe(true);
    const view = (await views()).find((v) => v.visible && v.url === url)!;
    expect(view.y).toBeGreaterThanOrEqual(Math.max(g.box.y + g.box.height, x.box.y + x.box.height));
    expect(view.y).toBe(box.y + 18);
    expect(view.x).toBe(box.x + 1);
    const page = mozel.app.windows().find((one) => one.url() === url)!;
    expect(await page.evaluate(() => document.elementFromPoint(2, 2)?.id)).toBe('corner');
  }
  // Their signs keep 3 : 1 on the glass, by night and by day.
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await chrome.mouse.move(4, 700);
    await chrome.waitForTimeout(400);
    const read = await signsOnGlass(chrome, '.pane-lip', BEHIND_GROUNDS[scheme]);
    expect(read.lines, scheme).toBeGreaterThanOrEqual(4);
    expect(read.low, `${scheme}: ${read.which}`).toBeGreaterThanOrEqual(3);
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
});

test('a grip dragged onto another pane\'s middle swaps the two; onto its edge it moves the pane there', async () => {
  await bridge('layout:set', { kind: 'triple', itemIds: [a, b, c] });
  await settled();
  expect((await layout())!.itemIds).toEqual([a, b, c]);
  // Both ends of the drag are what they should be before the press: the grip, and the other pane.
  const from = await centre(grip(a));
  const to = await centre(pane(c));
  expect(await at(from.x, from.y)).toMatch(/^button\.pane-grip/);
  await grip(a).dragTo(pane(c), { targetPosition: { x: to.box.width / 2, y: to.box.height / 2 } });
  await expect.poll(async () => (await layout())!.itemIds).toEqual([c, b, a]);
  await settled();
  // Onto the bottom edge of the pane on the left: the grip's pane moves there, under it.
  const left = (await pane(c).boundingBox())!;
  await grip(b).dragTo(pane(c), { targetPosition: { x: left.width / 2, y: left.height - 20 } });
  await expect.poll(async () => (await layout())!.itemIds).toEqual([c, b, a]);
  const root = (await layout())!.root;
  // The left column holds the two, one above the other; the third pane stands alone on the right.
  expect(root.direction).toBe('row');
  expect([root.a?.direction, root.a?.a?.value, root.a?.b?.value, root.b?.value]).toEqual(['column', c, b, a]);
  expect((await state()).spaces[0]!.activeItemId).toBe(b);
});

test('the keys move a pane from its grip: picked up, carried to a pane or to its edge, put down, or put back', async () => {
  const { chrome } = mozel;
  await bridge('layout:set', { kind: 'columns', itemIds: [a, b] });
  await settled();
  const hint = (id: string) => pane(id).locator('.drop-hint');
  await grip(a).focus();
  await chrome.keyboard.press('Space');
  // Picked up: the other pane's middle is marked at once (no motion for a key), as a drag marks it.
  await expect(hint(b)).toBeVisible();
  await expect(hint(b)).toHaveText('Swap panes');
  await expect(hint(b)).toHaveClass(/\binstant\b/);
  await expect(chrome.locator('.stage > .pane-carry-says')).toHaveText('Swap with Beta');
  // To its bottom edge, then put back: nothing changes.
  await chrome.keyboard.press('Shift+ArrowDown');
  await expect(hint(b)).toHaveAttribute('data-zone', 'bottom');
  await expect(hint(b)).toHaveText('Move here');
  await chrome.keyboard.press('Escape');
  await expect(hint(b)).toBeHidden();
  expect((await layout())!.itemIds).toEqual([a, b]);
  await expect(grip(a)).toBeFocused();
  // Again, and put down on its middle: the two change places, and the keyboard stays on the moved pane's grip.
  await chrome.keyboard.press('Enter');
  await expect(hint(b)).toBeVisible();
  await chrome.keyboard.press('Enter');
  await expect.poll(async () => (await layout())!.itemIds).toEqual([b, a]);
  await expect(hint(b)).toBeHidden();
  await expect(grip(a)).toBeFocused();
  // And to an edge: under the other pane.
  await chrome.keyboard.press('Space');
  await chrome.keyboard.press('Shift+ArrowDown');
  await chrome.keyboard.press('Enter');
  await expect.poll(async () => (await layout())!.root.direction).toBe('column');
  expect((await layout())!.itemIds).toEqual([b, a]);
});

test('a pane\'s own × takes that pane out of the layout, by a press or by the keys; the tab stays', async () => {
  const { chrome } = mozel;
  await bridge('layout:set', { kind: 'triple', itemIds: [a, b, c] });
  await bridge('item:activate', { itemId: a });
  await settled();
  const x = await centre(close(b));
  expect(await at(x.x, x.y)).toMatch(/^button\.pane-close/);
  await close(b).click();
  await expect.poll(async () => (await layout())?.itemIds).toEqual([a, c]);
  expect((await state()).items[b]).toBeTruthy();
  await settled();
  await close(c).focus();
  await chrome.keyboard.press('Enter');
  await expect.poll(async () => (await layout())?.itemIds ?? [(await state()).spaces[0]!.activeItemId]).toEqual([a]);
  await expect(chrome.locator('.pane-lip:visible')).toHaveCount(0);
});

test('in a terminal\'s pane the lip stands above its content, never over it', async () => {
  const term = ((await bridge('item:create', { kind: 'terminal' })) as { itemId: string }).itemId;
  await expect.poll(async () => (await state()).items[term]?.sessionId ?? '').not.toBe('');
  await bridge('layout:set', { kind: 'columns', itemIds: [a, term] });
  await settled();
  const lip = (await pane(term).locator('.pane-lip').boundingBox())!;
  const body = (await pane(term).locator('.pane-body').boundingBox())!;
  expect(body.y).toBeGreaterThanOrEqual(lip.y + lip.height);
  // What the terminal draws (its strip of shells, when it has one, and its screen) begins in the body, under the lip.
  for (const part of await pane(term).locator('.pane-body > *').all()) {
    const box = await part.boundingBox();
    if (box && box.height > 0) expect(box.y).toBeGreaterThanOrEqual(lip.y + lip.height - 0.5);
  }
  // A page's grip held over the terminal: the stage's mark, never the terminal's offer to paste a path; let go on its
  // middle, the two change places.
  const { chrome } = mozel;
  const from = await centre(grip(a));
  expect(await at(from.x, from.y)).toMatch(/^button\.pane-grip/);
  await chrome.mouse.move(from.x, from.y);
  await chrome.mouse.down();
  await chrome.mouse.move(from.x + 30, from.y + 60, { steps: 4 });
  await chrome.mouse.move(body.x + body.width / 2, body.y + body.height / 2, { steps: 8 });
  await expect.poll(async () => {
    await chrome.mouse.move(body.x + body.width / 2 + 2, body.y + body.height / 2);
    return pane(term).locator('.drop-hint').isVisible();
  }).toBe(true);
  await expect(pane(term).locator('.drop-hint')).toHaveText('Swap panes');
  await expect(pane(term).locator('.term.drop')).toHaveCount(0);
  await chrome.mouse.up();
  await expect.poll(async () => (await layout())!.itemIds).toEqual([term, a]);
  await settled();
  await bridge('layout:set', { kind: 'single', itemIds: [a] });
  await bridge('item:close', { itemId: term });
});
