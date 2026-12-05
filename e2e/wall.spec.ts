// The Wall: every live session at once, as tiles on the stage. A tile is the session's terminal in small (nothing is
// resized for it), an AI can be answered from its tile, and a tile opens its session where it lives. The AI is the
// stand-in of the reply suite (e2e/fixtures/fake-agent.mjs): no model, no network.
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

type Session = { id: string; title: string; ai: string | null; cols: number; rows: number; status: string };
interface Snapshot {
  activeSpaceId: string;
  spaces: Array<{ id: string; name: string; activeItemId: string | null; itemIds: string[] }>;
  items: Record<string, { kind: string; title: string; sessionId?: string }>;
}
const fixture = path.resolve(import.meta.dirname, 'fixtures', 'fake-agent.mjs');
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const sessions = () => bridge('term:list') as Promise<Session[]>;
const session = async (id: string) => (await sessions()).find((s) => s.id === id)!;
const state = () => bridge('state:get') as Promise<Snapshot>;
const sizes = async () => (await sessions()).map((s) => [s.title, s.cols, s.rows]);
/** Fires an application-menu item by label (menu accelerators are not deliverable through Playwright). */
const menu = (label: string) =>
  mozel.app.evaluate(({ Menu }, wanted) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
      for (const item of items) {
        if (item.label === wanted) return item;
        const inner = item.submenu ? find(item.submenu.items) : null;
        if (inner) return inner;
      }
      return null;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) throw new Error(`no menu item ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
const wall = () => mozel.chrome.locator('.wall');
const tiles = () => mozel.chrome.locator('.wall-tile');
const tile = (sessionId: string) => mozel.chrome.locator(`.wall-tile[data-id="${sessionId}"]`);
const shownViews = () => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children.filter((v) => v.getVisible()).length);

let shell = '';
let helper = '';
let lab = '';
let watcher = '';
let labSpace = '';
let homeSpace = '';

test.beforeAll(async () => {
  server = await startServer({ '/': '<title>Reading</title><h1>A page</h1>' });
  mozel = await launchMozel();
  const { chrome } = mozel;
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: true } });
  await bridge('item:open-url', { input: `${server.url}/`, background: false });
  await expect(chrome.locator('.list .item', { hasText: 'Reading' })).toBeVisible();
  homeSpace = (await state()).activeSpaceId;
  // Home: a shell and an AI.
  await menuCommand(mozel, 'New Terminal');
  await expect.poll(async () => (await sessions()).length).toBe(1);
  shell = (await sessions())[0]!.id;
  helper = ((await bridge('agent:create', { presetId: 'custom', command: `node ${fixture}`, title: 'Helper' })) as { sessionId: string }).sessionId;
  await expect.poll(async () => (await session(helper)).ai, { timeout: 20_000 }).toBe('fake-agent');
  // Another space with a shell of its own.
  await bridge('space:create', {});
  await expect.poll(async () => (await state()).spaces.length).toBe(2);
  labSpace = (await state()).activeSpaceId;
  await bridge('space:rename', { spaceId: labSpace, name: 'Lab', glyph: null });
  await menuCommand(mozel, 'New Terminal');
  await expect.poll(async () => (await sessions()).length).toBe(3);
  lab = (await sessions()).find((s) => s.id !== shell && s.id !== helper)!.id;
  // A session whose tab was closed: it lives on without one.
  watcher = ((await bridge('agent:create', { presetId: 'custom', command: 'sh -c "echo watching the build; sleep 600"', title: 'Watcher' })) as { sessionId: string }).sessionId;
  await expect.poll(async () => Object.values((await state()).items).some((i) => i.sessionId === watcher)).toBe(true);
  const snap = await state();
  const watcherItem = Object.entries(snap.items).find(([, i]) => i.sessionId === watcher)![0];
  await bridge('item:close', { itemId: watcherItem });
  // Back to the page in Home: every terminal is out of view, and quiet.
  await bridge('space:activate', { spaceId: homeSpace });
  await chrome.locator('.list .item', { hasText: 'Reading' }).click();
  for (const id of [shell, helper, lab, watcher]) await expect.poll(async () => (await session(id)).status, { timeout: 15_000 }).toBe('idle');
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the Wall shows every live session as a tile, in the sidebar\'s order, and resizes none of them', async () => {
  const { chrome } = mozel;
  const before = await sizes();
  await menu('Wall of Live Sessions');
  await expect(wall()).toBeVisible();
  await expect(chrome.locator('.panel-layer')).toBeVisible();
  // It takes the stage: no pane, no page.
  await expect(chrome.locator('.pane')).toHaveCount(0);
  await expect.poll(shownViews).toBe(0);
  await expect(tiles()).toHaveCount(4);
  expect(await tiles().evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset['id']))).toEqual([shell, helper, lab, watcher]);
  await expect(tiles().locator('.wall-bar .title')).toHaveText(['zsh', 'Helper', 'zsh', 'Watcher']);
  await expect(tile(shell).locator('.space-chip')).toContainText('Home');
  await expect(tile(lab).locator('.space-chip')).toContainText('Lab');
  await expect(tile(watcher).locator('.space-chip')).toHaveText('no tab');
  await expect(chrome.locator('.wall-count')).toContainText('4 live');
  // Two columns for four tiles.
  const first = (await tile(shell).boundingBox())!;
  const second = (await tile(helper).boundingBox())!;
  const third = (await tile(lab).boundingBox())!;
  expect(second.y).toBe(first.y);
  expect(third.x).toBe(first.x);
  expect(third.y).toBeGreaterThan(first.y);

  // A tile is the session's own terminal in small: scaled, not fitted, and a picture (it takes no keys or clicks).
  await expect(chrome.locator('.wall-tile .term.mini')).toHaveCount(3);
  for (const id of [shell, helper, lab]) {
    await expect.poll(() => tile(id).locator('.term').evaluate((el) => (el as HTMLElement).style.transform)).toMatch(/scale\(0\.\d+\)/);
    await expect(tile(id).locator('.wall-screen')).toHaveAttribute('inert', '');
    // It fills the width of its tile.
    const box = (await tile(id).locator('.wall-screen').boundingBox())!;
    const picture = (await tile(id).locator('.term').boundingBox())!;
    expect(Math.abs(picture.width - box.width)).toBeLessThan(2);
  }
  // A session without a tab has no terminal in the window: its last lines stand in.
  await expect(tile(watcher).locator('.wall-tail')).toContainText('watching the build');
  await expect(tile(watcher).locator('.wall-screen')).toBeHidden();
  // Nobody was resized for the look, and nobody looks busy because of it.
  await chrome.waitForTimeout(900);
  expect(await sizes()).toEqual(before);
  for (const id of [shell, helper, lab, watcher]) expect((await session(id)).status).toBe('idle');
  // The keyboard is on a tile.
  expect(await chrome.evaluate(() => document.activeElement?.classList.contains('wall-tile'))).toBe(true);
});

test('an AI is answered from its tile: what it said, a line to reply on, its menu as buttons; the strip stays away', async () => {
  const { chrome } = mozel;
  const foot = tile(helper).locator('.wall-foot');
  // It can take words; a shell cannot be typed into from here.
  await expect(foot).toBeVisible();
  await expect(tile(shell).locator('.wall-foot')).toBeHidden();
  await expect(tile(lab).locator('.wall-foot')).toBeHidden();
  await foot.locator('.reply').click();
  await chrome.keyboard.type('hello');
  await chrome.keyboard.press('Enter');
  // While it works the line is gone; when it has answered, its words are on the tile.
  await expect(foot.locator('.line')).toHaveText('You said: hello (pasted). Anything else?', { timeout: 12_000 });
  await expect(foot.locator('.reply')).toHaveValue('');
  await expect(tile(helper)).toHaveClass(/st-attention/);
  await expect(tile(helper).locator('.status')).toHaveText('waiting for you');
  // The wall carries the reply fields: the strip under the page does not rise as well.
  await expect(chrome.locator('.replybar')).not.toHaveClass(/open/);

  // A menu on its screen is offered as its choices.
  await foot.locator('.reply').click();
  await chrome.keyboard.type('ask');
  await chrome.keyboard.press('Enter');
  const choices = foot.locator('.choices .choice');
  await expect(choices).toHaveText(['1. Yes', '2. No, and tell me what to do differently (esc)'], { timeout: 12_000 });
  await expect(foot.locator('.line')).toHaveText('Do you want to proceed?');
  await expect(choices.nth(0)).toHaveClass(/selected/);
  await expect(foot.locator('.reply')).toBeHidden();
  await choices.nth(1).click();
  await expect(foot.locator('.line')).toHaveText('Declined. What should I do instead?', { timeout: 12_000 });
  await expect(foot.locator('.reply')).toBeVisible();
  // Answered from here: it no longer counts as waiting once the reply is sent.
  await foot.locator('.reply').click();
  await chrome.keyboard.type('never mind');
  await chrome.keyboard.press('Enter');
  await expect(tile(helper)).not.toHaveClass(/st-attention/);
  await expect(foot.locator('.line')).toHaveText('You said: never mind (pasted). Anything else?', { timeout: 12_000 });
});

test('a tile opens its session where it lives, and the wall steps aside', async () => {
  const { chrome } = mozel;
  const before = await sizes();
  // A click on a tile in another space: that space opens with the terminal on stage.
  await tile(lab).locator('.wall-bar .title').click();
  await expect(wall()).toBeHidden();
  await expect.poll(async () => (await state()).activeSpaceId).toBe(labSpace);
  await expect.poll(async () => {
    const snap = await state();
    return snap.items[snap.spaces.find((s) => s.id === labSpace)!.activeItemId ?? '']?.sessionId;
  }).toBe(lab);
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  await expect(chrome.locator('.pane .term.mini')).toHaveCount(0);
  // Back in its pane at the size it had: the look cost it nothing.
  await chrome.waitForTimeout(600);
  expect(await sizes()).toEqual(before);

  // The keyboard: arrows walk the tiles, Enter opens.
  await menu('Wall of Live Sessions');
  await expect(wall()).toBeVisible();
  await tile(shell).focus();
  await chrome.keyboard.press('ArrowRight');
  await expect(tile(helper)).toBeFocused();
  await chrome.keyboard.press('ArrowDown');
  await expect(tile(watcher)).toBeFocused();
  await chrome.keyboard.press('ArrowUp');
  await chrome.keyboard.press('Enter');
  await expect(wall()).toBeHidden();
  await expect.poll(async () => (await state()).activeSpaceId).toBe(homeSpace);
  await expect.poll(async () => {
    const snap = await state();
    return snap.items[snap.spaces.find((s) => s.id === homeSpace)!.activeItemId ?? '']?.sessionId;
  }).toBe(helper);
});

test('a session without a tab gets one from the wall; Escape closes the wall; the Sessions drawer leads to it', async () => {
  const { chrome } = mozel;
  // From the Sessions drawer.
  await menuCommand(mozel, 'Sessions');
  await expect(chrome.locator('.drawer .agents')).toBeVisible();
  await chrome.locator('.drawer .wall-open').click();
  await expect(wall()).toBeVisible();
  await expect(chrome.locator('.drawer')).toBeHidden();
  await expect(tiles()).toHaveCount(4);
  // Escape closes it from anywhere in the chrome.
  await chrome.keyboard.press('Escape');
  await expect(wall()).toBeHidden();
  await expect(chrome.locator('.pane')).toHaveCount(1);

  await menu('Wall of Live Sessions');
  await expect(tile(watcher).locator('.space-chip')).toHaveText('no tab');
  await tile(watcher).locator('.wall-bar .btn').click();
  await expect(wall()).toBeHidden();
  await expect.poll(async () => {
    const snap = await state();
    const space = snap.spaces.find((s) => s.id === snap.activeSpaceId)!;
    return snap.items[space.activeItemId ?? '']?.sessionId;
  }).toBe(watcher);
  // On the wall it now has its terminal and its space.
  await menu('Wall of Live Sessions');
  await expect(tile(watcher).locator('.space-chip')).toContainText('Home');
  await expect(tile(watcher).locator('.term.mini')).toHaveCount(1);
  await menu('Wall of Live Sessions');
  await expect(wall()).toBeHidden();
});
