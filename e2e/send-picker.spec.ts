// The send picker (main/send-picker.ts, renderer/picker.ts): what of a page goes to which conversation of which
// project, drawn by Mozel over the page. The Agent button of the page's bar opens it under the button; the page's
// context menu has one entry for it and opens it at the pointer. Two projects and three conversations, threads of T3
// Code's (docs/decisions/0015-engine-to-t3.md, phase 1) on the stand-in for its server, two on its Claude instance and
// one on Codex's; the pages are served here. Native menus are kept by the test instead of shown; keys for the page go in
// as the system sends them (main hears them before the page does).
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { t3Monogram } from '../src/shared/t3-shell.ts';
import { clip, clipsOf, pageLabel, withClips, type ClipKind } from '../src/shared/context-clip.ts';
import { displayHost } from '../src/shared/url.ts';
import { launchMozel, pairT3, startServer, t3Env, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let server: Awaited<ReturnType<typeof startServer>>;
let pageId = '';
let address = '';
const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-send-picker-')));
const errors: string[] = [];
/** The conversations, by title: their tab and their thread. */
const conv: Record<string, { tabId: string; threadId: string }> = {};

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const bar = () => mozel.chrome.locator('.stage-bar .pane-header[data-kind="web"]');
const agent = () => bar().locator('.pane-tools .agent-tool');
let watched: Page | null = null;
/** The picker's page; what it says wrong is kept for the end (heard from the first time it is asked for). */
const pickerPage = (): Page => {
  const own = mozel.app.windows().find((candidate) => candidate.url().endsWith('/picker.html'))!;
  if (own && own !== watched) {
    watched = own;
    own.on('pageerror', (err) => errors.push(`picker: ${err.message}`));
    own.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`picker console: ${msg.text()}`);
    });
  }
  return own;
};
const card = () => pickerPage().locator('.pk-card');
const rows = () => pickerPage().locator('.pk-row');
const row = (title: string) => pickerPage().locator('.pk-row', { has: pickerPage().locator('.pk-t', { hasText: new RegExp(`^${title.replace('.', '\\.')}$`) }) });
const draft = async (title: string) => ((await bridge('agent:view', { threadId: conv[title]!.threadId })) as { thread: { draft: string } }).thread.draft;
/** The picker's view in the main window as main has it: on screen, its box, and whether it has the keyboard. */
const picker = () =>
  mozel.app.evaluate(({ BrowserWindow, webContents }) => {
    const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!;
    const view = win.contentView.children.find((one) => (one as Electron.WebContentsView).webContents?.getURL().endsWith('/picker.html'));
    const contents = webContents.getAllWebContents().find((one) => one.getURL().endsWith('/picker.html'));
    return { up: view?.getVisible() === true, bounds: view?.getBounds() ?? null, focused: contents?.isFocused() ?? false, top: win.contentView.children.at(-1) === view };
  });
/** Who has the keyboard, as main sees it: the chrome page, the page, the picker. */
const keyboard = () =>
  mozel.app.evaluate(({ BrowserWindow, webContents }, url) => {
    const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!;
    return {
      window: win.isFocused(),
      chrome: win.webContents.isFocused(),
      page: webContents.getAllWebContents().find((one) => one.getURL() === url)?.isFocused() ?? false,
      picker: webContents.getAllWebContents().find((one) => one.getURL().endsWith('/picker.html'))?.isFocused() ?? false,
    };
  }, address);
/**
 * Who has the keyboard, held to `want` while the window is the key window. Other apps may come to the front during a
 * run (as e2e/swipe-cue.spec.ts allows for too): then every view says it has nothing, and the check waits for the
 * window to be key again, up to its limit, before it is counted as passed by default.
 */
let unkeyed = 0;
const expectKeyboard = async (want: Partial<Record<'chrome' | 'page' | 'picker', boolean>>): Promise<void> => {
  let last: Awaited<ReturnType<typeof keyboard>> | null = null;
  await expect
    .poll(async () => {
      last = await keyboard();
      return last.window && Object.entries(want).every(([name, value]) => last![name as 'chrome' | 'page' | 'picker'] === value);
    }, { timeout: 5_000 })
    .toBe(true)
    .catch((err: unknown) => {
      if (last?.window !== false) throw err;
      unkeyed += 1;
    });
};
/** The page's view in the window (window points). */
const pageView = () =>
  mozel.app.evaluate(({ BrowserWindow }, url) => {
    const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!;
    const view = win.contentView.children.find((one) => (one as Electron.WebContentsView).webContents?.getURL() === url)!;
    return view.getBounds();
  }, address);
/** A key as the system sends it to the page (Playwright's own keys reach the page past main). */
const pageKey = (keyCode: string) =>
  mozel.app.evaluate(({ webContents }, [code, url]) => {
    const tab = webContents.getAllWebContents().find((one) => one.getURL() === url)!;
    tab.sendInputEvent({ type: 'keyDown', keyCode: code });
    tab.sendInputEvent({ type: 'keyUp', keyCode: code });
  }, [keyCode, address] as const);
const menuWords = () => mozel.app.evaluate(() => ((globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items ?? []).map((item) => (item.type === 'separator' ? '—' : item.label)));
const forgetMenu = () => mozel.app.evaluate(() => delete (globalThis as unknown as { __menu?: unknown }).__menu);
const pressMenu = (label: string) =>
  mozel.app.evaluate((_electron, wanted) => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === wanted);
    if (!entry) throw new Error(`no menu entry ${wanted}`);
    (entry as unknown as { click: () => void }).click();
  }, label);
const page = (): Page => mozel.app.windows().find((candidate) => candidate.url() === address)!;
/** The page's context menu, opened by a right press at a point of the page. */
const contextAt = async (x: number, y: number): Promise<string[]> => {
  await forgetMenu();
  // A real press gives the page the keyboard first (Playwright's own press does not reach the window's focus).
  await mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((one) => one.getURL() === url)!.focus(), address);
  await expectKeyboard({ page: true });
  await page().mouse.click(x, y, { button: 'right' });
  await expect.poll(async () => (await menuWords()).length).toBeGreaterThan(0);
  return menuWords();
};
const closed = async () => expect.poll(async () => (await picker()).up).toBe(false);
/** The card's box once it has come in (it rises 4 points and grows from 98.5 % as it opens). */
const cardBox = async () => {
  await expect(card()).toHaveCSS('transform', 'none');
  await expect(card()).toHaveCSS('opacity', '1');
  return (await card().boundingBox())!;
};
const openFromBar = async () => {
  await agent().click();
  await expect.poll(async () => (await picker()).up).toBe(true);
  await expect(card()).toBeVisible();
};
/** The drafts of every conversation now: what lands in one is told from what each had. */
/** A draft after one chip was handed to it: the chips' blocks after the words. */
const added = (before: string | undefined, kind: ClipKind, label: string, text: string): string => {
  const kept = clipsOf(before ?? '');
  const one = clip(kind, label, text);
  // The same thing sent twice to one conversation stands once: a test that did so would prove nothing.
  if (kept.clips.some((had) => had.kind === one.kind && had.text === one.text)) throw new Error(`Already beside the field: ${label}`);
  return withClips(kept.words, [...kept.clips, one]);
};
const pageClip = (prefix: string): string => pageLabel(prefix, displayHost(address), 'Front');
const drafts = async (): Promise<Record<string, string>> => Object.fromEntries(await Promise.all(Object.keys(conv).map(async (title) => [title, await draft(title)] as const)));

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startServer({
    '/': '<!doctype html><title>Front</title><body style="margin:0;font:16px sans-serif"><h1 style="margin:20px">Front</h1><p id="words" style="margin:20px">Words to ask about</p><button id="buy" style="position:absolute;left:300px;top:200px;width:160px;height:48px">Buy</button></body>',
  });
  // T3's server, with no threads and two projects: atlas and borealis.
  const atlas = path.join(base, 'atlas');
  const borealis = path.join(base, 'borealis');
  mkdirSync(atlas, { recursive: true });
  mkdirSync(borealis, { recursive: true });
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5, empty: true });
  fake.addProjectElsewhere({ title: 'atlas', root: atlas });
  fake.addProjectElsewhere({ title: 'borealis', root: borealis });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  await mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __menu?: Electron.Menu };
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      g.__menu = this;
    };
  });
  // The agent chooses T3's instance (Claude's or Codex's).
  await pairT3(mozel, fake, [atlas, borealis]);
  // Two projects: atlas with two conversations (one of each program), borealis with one; each answers its own word.
  for (const [prompt, presetId, cwd] of [['say One.', 'claude', atlas], ['say Two.', 'codex', atlas], ['say Three.', 'claude', borealis]] as const) {
    fake.nextAnswer(prompt.replace(/^say /, ''));
    const { taskId } = (await bridge('task:create', { prompt, presetId, cwd, isolation: 'local', start: { access: 'supervised' } })) as { taskId: string };
    await expect.poll(async () => ((await bridge('agent:list')) as Array<{ id: string; lastSaid: string }>).find((thread) => thread.id === taskId)?.lastSaid, { timeout: 30_000 }).toBe(prompt.replace(/^say /, ''));
  }
  await expect
    .poll(async () => {
      const threads = (await bridge('agent:list')) as Array<{ id: string; title: string; lastSaid: string }>;
      return threads.filter((thread) => /^(One|Two|Three)\.$/.test(thread.lastSaid)).length;
    }, { timeout: 60_000 })
    .toBe(3);
  const snap = (await bridge('state:get')) as { items: Record<string, { id: string; kind: string; title: string; threadId?: string }> };
  for (const item of Object.values(snap.items)) if (item.kind === 'agent') conv[item.title] = { tabId: item.id, threadId: item.threadId! };
  expect(Object.keys(conv).sort()).toEqual(['say One.', 'say Three.', 'say Two.']);
  address = `${server.url}/`;
  pageId = ((await bridge('item:open-url', { input: address, background: false })) as { itemId: string }).itemId;
  await expect.poll(() => mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().some((c) => c.getURL() === url && !c.isLoading()), address)).toBe(true);
  await expect(agent()).toBeVisible();
});

test.afterAll(async () => {
  if (unkeyed > 0) console.log(`keyboard checks passed while the window was not the key window: ${unkeyed}`);
  const all = [...mozel.errors(), ...errors];
  await mozel.close();
  await fake?.stop();
  await server.close();
  expect(all, all.join('\n')).toEqual([]);
});

test('the Agent button opens the picker under it: by project, each conversation by its figure, title and program; the one beside the page first and chosen', async () => {
  // The second conversation stands beside the page: it is the one in front.
  await bridge('layout:set', { kind: 'columns', itemIds: [conv['say Two.']!.tabId, pageId] });
  await bridge('item:activate', { itemId: pageId });
  await expect(mozel.chrome.locator('.pane.multi')).toHaveCount(2);
  await expect(agent()).toHaveAttribute('aria-haspopup', 'dialog');
  await expect(agent()).toHaveAttribute('aria-expanded', 'false');
  await openFromBar();
  await expect(agent()).toHaveAttribute('aria-expanded', 'true');
  // Two heads with the project's mark and name; the front one's project first, the one beside the page at its top. A
  // project of T3's without an icon wears T3's two letters.
  await expect(pickerPage().locator('.pk-head .pk-name')).toHaveText(['atlas', 'borealis']);
  await expect(pickerPage().locator('.pk-head .pk-ico [data-project-mark="glyph"]')).toHaveText([t3Monogram('atlas'), t3Monogram('borealis')]);
  await expect(rows().locator('.pk-t')).toHaveText(['say Two.', 'say One.', 'say Three.']);
  // The program of a thread T3 holds is T3 Code (main's word for every T3 thread), whichever of T3's instances runs it.
  await expect(rows().locator('.pk-p')).toHaveText(['T3 Code', 'T3 Code', 'T3 Code']);
  await expect(row('say Two.')).toHaveAttribute('aria-selected', 'true');
  await expect(pickerPage().locator('.pk-row[aria-selected="true"]')).toHaveCount(1);
  // Each figure as the sidebar draws that conversation's: a lead with its dust, in its team's colour, in its state.
  // (Each figure read from its page in one evaluate: a row drawn again on every state change is detached by the time a
  // locator's evaluate reaches it. A conversation in a split stands in the split's row as a cell, with the same figure.)
  type Look = { cls: string; hue: string; bead: string } | null;
  for (const title of ['say One.', 'say Two.', 'say Three.']) {
    const own = (await mozel.chrome.evaluate((selector): Look => {
      const el = document.querySelector(selector);
      return el ? { cls: el.className, hue: (el as HTMLElement).dataset['hue'] ?? '', bead: (el as HTMLElement).dataset['bead'] ?? '' } : null;
    }, `.list :is(.item, .pane-cell)[data-id="${conv[title]!.tabId}"] .pball`))!;
    const drawn = (await pickerPage().evaluate((selector): Look => {
      const el = document.querySelector(selector);
      return el ? { cls: el.className, hue: (el as HTMLElement).dataset['hue'] ?? '', bead: (el as HTMLElement).dataset['bead'] ?? '' } : null;
    }, `.pk-row[data-thread="${conv[title]!.threadId}"] .pball`))!;
    expect(own, title).not.toBeNull();
    expect(drawn, title).not.toBeNull();
    expect(drawn.hue, title).toBe(own.hue);
    expect(drawn.bead, title).toBe(own.bead);
    expect(drawn.cls.match(/pb-(lead|child)|s-\w+/g), title).toEqual(own.cls.match(/pb-(lead|child)|s-\w+/g));
  }
  // What goes: the address, chosen; a picture; pointing at parts. Named for a screen reader; the chosen one's name shows.
  const acts = pickerPage().locator('.pk-act');
  expect(await acts.evaluateAll((all) => all.map((el) => [el.getAttribute('aria-label'), el.getAttribute('aria-checked')]))).toEqual([
    ['Send the address', 'true'],
    ['Send a picture of the page', 'false'],
    ['Point at parts of the page: each press on the page marks one', 'false'],
  ]);
  await expect(pickerPage().locator('.pk-label')).toHaveText('Address');
  await expect(pickerPage().locator('.pk-foot')).toHaveText('Start a conversation about this page');
  // Under the button, its right edge at the button's; above every view; the picker has the keyboard (the bar had it).
  const button = (await agent().boundingBox())!;
  const shown = await picker();
  const box = await cardBox();
  expect(shown.top).toBe(true);
  expect(Math.abs(shown.bounds!.x + box.x + box.width - (button.x + button.width))).toBeLessThanOrEqual(1);
  expect(Math.abs(shown.bounds!.y + box.y - (button.y + button.height + 4))).toBeLessThanOrEqual(1);
  await expectKeyboard({ picker: true, chrome: false });
  // The view covers the card and its shadow, nothing more.
  expect(shown.bounds!.width).toBeLessThan(box.width + 40);
  expect(shown.bounds!.height).toBeLessThan(box.height + 40);
});

test('a press on a conversation sends the address there: the toast says to whom and in which project; it is not brought forward', async () => {
  const before = await drafts();
  await row('say Three.').click();
  await closed();
  await expect.poll(() => draft('say Three.')).toBe(added(before['say Three.'], 'page', pageClip('Page'), `Front (${address})`));
  expect(await draft('say Two.')).toBe(before['say Two.']);
  expect(await draft('say One.')).toBe(before['say One.']);
  await expect(mozel.chrome.locator('.toast')).toHaveText('Sent to “say Three.” · borealis');
  // The page stays in front, and the keyboard is back on the bar's button.
  const snap = (await bridge('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null }> };
  expect(snap.spaces.find((space) => space.id === snap.activeSpaceId)!.activeItemId).toBe(pageId);
  await expectKeyboard({ chrome: true, page: false, picker: false });
  await expect.poll(() => mozel.chrome.evaluate(() => document.activeElement?.classList.contains('agent-tool') ?? false)).toBe(true);
  await expect(agent()).toHaveAttribute('aria-expanded', 'false');
});

test('the picture: chosen in the row of signs, it goes with its words to the conversation pressed', async () => {
  const before = await drafts();
  await openFromBar();
  await pickerPage().locator('.pk-act[aria-label="Send a picture of the page"]').click();
  await expect(pickerPage().locator('.pk-act[aria-checked="true"]')).toHaveAttribute('aria-label', 'Send a picture of the page');
  await expect(pickerPage().locator('.pk-label')).toHaveText('Picture');
  await row('say One.').click();
  await closed();
  await expect.poll(() => draft('say One.'), { timeout: 10_000 }).toBe(added(before['say One.'], 'picture', pageClip('Picture'), `A picture of Front (${address}).`));
  await expect(mozel.chrome.locator('.toast')).toHaveText('Sent to “say One.” · atlas');
  // The picture waits beside its field, to go with the next message.
  await bridge('item:activate', { itemId: conv['say One.']!.tabId });
  await expect(mozel.chrome.locator('.pane.active .cv .cv-pic img')).toHaveCount(1, { timeout: 10_000 });
  await bridge('item:activate', { itemId: pageId });
});

test('with nothing beside the page, the conversation sent to last comes first', async () => {
  await bridge('layout:set', { kind: 'single', itemIds: [pageId] });
  await bridge('item:activate', { itemId: pageId });
  await expect(mozel.chrome.locator('.pane.multi')).toHaveCount(0);
  await openFromBar();
  await expect(rows().locator('.pk-t')).toHaveText(['say One.', 'say Two.', 'say Three.']);
  await expect(row('say One.')).toHaveAttribute('aria-selected', 'true');
  await pickerPage().keyboard.press('Escape');
  await closed();
});

test('the page’s context menu has one entry for it, and opens it at the pointer with the element chosen', async () => {
  // The test before left the page alone in the stage: its view glides there for 240 ms. The press is made once it stands
  // still (a press at the glide's tail would open the card a few points from where the view then stands).
  let last = '';
  await expect
    .poll(async () => {
      const now = JSON.stringify(await pageView());
      const still = now === last;
      last = now;
      return still;
    }, { intervals: [150] })
    .toBe(true);
  const before = await drafts();
  const words = await contextAt(380, 224);
  // (The right press selected the button's word, as macOS does: one word leaves the element first.)
  expect(words).toContain('Send This Element to an Agent…');
  expect(words).toContain('Point at Parts of the Page…');
  expect(words.filter((word) => /to “|Quote to|Send Page Address|Send a Picture of the Page|Ask an Agent/.test(word ?? ''))).toEqual([]);
  await pressMenu('Send This Element to an Agent…');
  await expect.poll(async () => (await picker()).up).toBe(true);
  // At the pointer: the card's corner where the press was.
  const view = await pageView();
  const shown = await picker();
  const box = await cardBox();
  expect(Math.abs(shown.bounds!.x + box.x - (view.x + 380))).toBeLessThanOrEqual(1);
  expect(Math.abs(shown.bounds!.y + box.y - (view.y + 224))).toBeLessThanOrEqual(1);
  // The element is chosen, beside the others; the page keeps the keyboard, as under a native menu.
  await expect(pickerPage().locator('.pk-act[aria-checked="true"]')).toHaveAttribute('aria-label', 'Send the element under the pointer');
  await expect(pickerPage().locator('.pk-label')).toHaveText('Element');
  await expect(pickerPage().locator('.pk-act')).toHaveCount(5);
  await expectKeyboard({ page: true, picker: false });
  // The keys reach it through the page: down to the second, Return sends it there.
  await pageKey('Down');
  await expect(row('say Two.')).toHaveAttribute('aria-selected', 'true');
  await pageKey('Return');
  await closed();
  // One chip more beside its field, that names the element and the page; its markup in what it holds.
  await expect.poll(async () => clipsOf(await draft('say Two.')).clips.length, { timeout: 10_000 }).toBe(clipsOf(before['say Two.'] ?? '').clips.length + 1);
  const element = clipsOf(await draft('say Two.')).clips.at(-1)!;
  expect([element.kind, element.label]).toEqual(['element', `Element · button “Buy” · ${displayHost(address)}`]);
  expect(element.text).toMatch(/^The element `button#buy` on Front/);
  await expect(mozel.chrome.locator('.toast')).toHaveText('Sent to “say Two.” · atlas');
  await expectKeyboard({ page: true });
});

test('with words selected the one entry asks about them; Escape on the page puts the picker away and the page keeps the keyboard', async () => {
  await page().evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('#words')!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  const words = await contextAt(60, 80);
  expect(words).toContain('Ask an Agent About the Selection…');
  await pressMenu('Ask an Agent About the Selection…');
  await expect.poll(async () => (await picker()).up).toBe(true);
  await expect(pickerPage().locator('.pk-act[aria-checked="true"]')).toHaveAttribute('aria-label', 'Ask about the selection');
  await expect(pickerPage().locator('.pk-act')).toHaveCount(5);
  await pageKey('Escape');
  await closed();
  await expectKeyboard({ page: true, picker: false });
  // A press on the page beside it puts it away too, and the page has the press.
  await contextAt(60, 80);
  await pressMenu('Ask an Agent About the Selection…');
  await expect.poll(async () => (await picker()).up).toBe(true);
  await page().evaluate(() => getSelection()!.removeAllRanges());
  await mozel.app.evaluate(({ webContents }, url) => {
    const tab = webContents.getAllWebContents().find((one) => one.getURL() === url)!;
    tab.sendInputEvent({ type: 'mouseDown', x: 700, y: 400, button: 'left', clickCount: 1 });
    tab.sendInputEvent({ type: 'mouseUp', x: 700, y: 400, button: 'left', clickCount: 1 });
  }, address);
  await closed();
});

test('pointing at parts: the menu’s entry opens it with pointing chosen; the press says for whom; while it points, only that one can end it', async () => {
  await contextAt(700, 400);
  await pressMenu('Point at Parts of the Page…');
  await expect.poll(async () => (await picker()).up).toBe(true);
  await expect(pickerPage().locator('.pk-act[aria-checked="true"]')).toHaveAttribute('aria-label', 'Point at parts of the page: each press on the page marks one');
  await row('say Three.').click();
  await closed();
  await expect(agent()).toHaveClass(/\bon\b/);
  await expect(agent()).toHaveAttribute('title', /^Pointing at parts of this page for “say Three\.”/);
  // The bar's button opens it on putting the pointer away, for that conversation alone: the others step back.
  await openFromBar();
  await expect(pickerPage().locator('.pk-act[aria-checked="true"]')).toHaveAttribute('aria-label', 'Stop pointing at parts for “say Three.”');
  await expect(pickerPage().locator('.pk-label')).toHaveText('Stop pointing');
  await expect(row('say Three.')).toHaveAttribute('aria-selected', 'true');
  await expect(pickerPage().locator('.pk-row[aria-disabled="true"]')).toHaveCount(2);
  expect((await pickerPage().locator('.pk-row[aria-disabled="true"] .pk-t').allTextContents()).sort()).toEqual(['say One.', 'say Two.']);
  // A press on one that steps back does nothing.
  await row('say One.').click({ force: true });
  expect((await picker()).up).toBe(true);
  await row('say Three.').click();
  await closed();
  await expect(agent()).not.toHaveClass(/\bon\b/);
});

test('the keyboard: the button pressed by a key opens it still, arrows move, Tab goes to the signs, Return sends, the keyboard comes back', async () => {
  const before = await drafts();
  await agent().focus();
  await mozel.chrome.keyboard.press('Enter');
  await expect.poll(async () => (await picker()).up).toBe(true);
  // Opened by a key: simply there, no motion, the keyboard's ring drawn; the picker has the keyboard.
  await expect(pickerPage().locator('#picker')).toHaveAttribute('data-still', '');
  expect(await pickerPage().locator('.pk-card').evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s');
  await expectKeyboard({ picker: true });
  const keys = pickerPage().keyboard;
  // The rows as they stand (the one sent to last first): the keys go down them in that order.
  const order = await rows().locator('.pk-t').allTextContents();
  expect(order).toHaveLength(3);
  const last = order[2]!;
  await expect(row(order[0]!)).toHaveAttribute('data-cursor', '');
  await expect(pickerPage().locator('.pk-row[data-cursor]')).toHaveCount(1);
  await keys.press('ArrowDown');
  await keys.press('ArrowDown');
  await expect(row(last)).toHaveAttribute('aria-selected', 'true');
  // Down from the last conversation: the start row; up again.
  await keys.press('ArrowDown');
  await expect(pickerPage().locator('.pk-foot')).toHaveAttribute('data-cursor', '');
  await keys.press('ArrowUp');
  await expect(row(last)).toHaveAttribute('data-cursor', '');
  // Tab: to the signs; the arrows choose there; Tab back to the list, which kept its place.
  await keys.press('Tab');
  await expect(pickerPage().locator('.pk-act[data-cursor]')).toHaveAttribute('aria-label', 'Send the address');
  await keys.press('ArrowRight');
  await expect(pickerPage().locator('.pk-act[aria-checked="true"]')).toHaveAttribute('aria-label', 'Send a picture of the page');
  await expect(pickerPage().locator('.pk-act[data-cursor]')).toHaveAttribute('aria-label', 'Send a picture of the page');
  await keys.press('ArrowLeft');
  await keys.press('Tab');
  await expect(row(last)).toHaveAttribute('data-cursor', '');
  await keys.press('Enter');
  await closed();
  await expect.poll(() => draft(last)).toBe(added(before[last], 'page', pageClip('Page'), `Front (${address})`));
  await expectKeyboard({ chrome: true });
  await expect.poll(() => mozel.chrome.evaluate(() => document.activeElement?.classList.contains('agent-tool') ?? false)).toBe(true);
});

test('Escape closes it and the keyboard goes back to the bar’s button', async () => {
  await agent().focus();
  await mozel.chrome.keyboard.press('Enter');
  await expectKeyboard({ picker: true });
  await pickerPage().keyboard.press('Escape');
  await closed();
  await expectKeyboard({ chrome: true });
  await expect.poll(() => mozel.chrome.evaluate(() => document.activeElement?.classList.contains('agent-tool') ?? false)).toBe(true);
  // Opened by the pointer, a press elsewhere in the window puts it away (the picker loses the keyboard).
  await openFromBar();
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.webContents.focus());
  await closed();
});

test('the picker’s page sends only what it was offered, for the page it was opened for', async () => {
  const before = await drafts();
  const other = ((await bridge('item:create', { kind: 'web', url: `${server.url}/` })) as { itemId: string }).itemId;
  await bridge('item:activate', { itemId: pageId });
  await openFromBar();
  const invoke = (channel: string, payload: unknown) =>
    pickerPage().evaluate(
      async ([c, p]) => {
        try {
          await (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p);
          return 'done';
        } catch (err) {
          return String(err instanceof Error ? err.message : err);
        }
      },
      [channel, payload] as const,
    );
  // The offer's id, as main gave it to the page with what to draw.
  const shownId = (await card().getAttribute('data-id')) ?? '';
  expect(shownId).toMatch(/^picker-\d+$/);
  // A conversation that has no chip of the page yet (the same page twice stands once beside a field).
  const target = Object.keys(conv).find((title) => !clipsOf(before[title] ?? '').clips.some((one) => one.kind === 'page'))!;
  const threadId = conv[target]!.threadId;
  // Another page named: the message's shape does not have it.
  expect(await invoke('picker:send', { id: shownId, threadId, action: 'address', itemId: other })).toMatch(/Rejected/);
  // An act or a conversation it was not offered; another picker's id.
  expect(await invoke('picker:send', { id: shownId, threadId, action: 'selection' })).toMatch(/Refused: that was not offered/);
  expect(await invoke('picker:send', { id: shownId, threadId: 'not-a-thread', action: 'address' })).toMatch(/Refused: that conversation was not offered/);
  expect(await invoke('picker:send', { id: 'picker-0', threadId, action: 'address' })).toMatch(/Refused: not the picker that is open/);
  // The chrome page may not say it either.
  await expect(bridge('picker:send', { id: shownId, threadId, action: 'address' })).rejects.toThrow(/not the send picker/);
  expect(await drafts()).toEqual(before);
  expect((await picker()).up).toBe(true);
  // What was offered goes.
  expect(await invoke('picker:send', { id: shownId, threadId, action: 'address' })).toBe('done');
  await closed();
  await expect.poll(() => draft(target)).toBe(added(before[target], 'page', pageClip('Page'), `Front (${address})`));
  // Once it is closed, its id is spent.
  expect(await invoke('picker:send', { id: shownId, threadId, action: 'address' })).toMatch(/Refused: not the picker that is open/);
  await bridge('item:close', { itemId: other }).catch(() => undefined);
  await bridge('item:activate', { itemId: pageId });
});

test('its words keep their contrast on the glass, by night and by day', async () => {
  const lowest: Record<string, WordsOnGlass> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await bridge('settings:set', { theme: scheme });
    await pickerPage().emulateMedia({ colorScheme: scheme });
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await openFromBar();
    // A neutral spot for the pointer: nothing of the card is hovered.
    await pickerPage().mouse.move(1, 1);
    await expect(card()).toHaveCSS('opacity', '1');
    let before = '';
    await expect
      .poll(async () => {
        const now = await pickerPage().evaluate(() => getComputedStyle(document.querySelector('.pk-card')!).backgroundColor + getComputedStyle(document.querySelector('.pk-t')!).color);
        const still = now === before;
        before = now;
        return still;
      }, { intervals: [300] })
      .toBe(true);
    lowest[scheme] = await wordsOnGlass(pickerPage(), '.pk-card', BEHIND_GROUNDS[scheme]);
    await pickerPage().keyboard.press('Escape');
    await closed();
  }
  await bridge('settings:set', { theme: 'system' });
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  // Words were read: the label, two heads, three titles, three programs and the start row.
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThanOrEqual(10);
});
