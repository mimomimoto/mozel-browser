import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import type { FakeT3 } from './fixtures/t3-fake.mjs';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL, THROUGH_MAX, THROUGH_MIN } from '../src/shared/material.ts';

export interface App {
  app: ElectronApplication;
  chrome: Page;
  /** The page that draws Mozel's questions in the main window (a view above everything). */
  ask: Page;
  userData: string;
  /** The agent hook log this instance follows (a file of its own, never the workspace's real one). */
  agentLog: string;
  close: () => Promise<void>;
  /** Renderer exceptions, console errors and main-process error lines seen so far (a passing suite has none). */
  errors: () => string[];
}

/** Launches Mozel with an isolated profile (fresh unless given) and returns the chrome page. */
let persistenceDisabled = false;

/**
 * AppKit shows a modal "reopen windows?" alert when an app was killed last time (as test runs do),
 * and the app never gets past it. Turn window restoration off for the dev Electron app first.
 */
function disableWindowRestoration(): void {
  if (persistenceDisabled || process.platform !== 'darwin') return;
  persistenceDisabled = true;
  try {
    execFileSync('defaults', ['write', 'com.github.Electron', 'ApplePersistenceIgnoreState', '-bool', 'YES'], { stdio: 'ignore' });
  } catch {
    /* best effort */
  }
}

/**
 * A fresh profile folder whose state.json holds `count` web tabs in one space (urls cycle; a
 * query string keeps them distinct). Only the active tab loads at startup, so this measures the
 * sidebar and the state code, not Chromium.
 */
export async function seededUserData(urls: string[], count: number): Promise<string> {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'mozel-e2e-large-'));
  const items: Record<string, unknown> = {};
  const itemIds: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = `seed-${i}`;
    items[id] = {
      kind: 'web',
      id,
      url: `${urls[i % urls.length]}?n=${i}`,
      title: `Seed ${i}`,
      favicon: null,
      pinned: false,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      crashed: false,
      error: null,
      audible: false,
      muted: false,
      zoom: 100,
      asleep: false,
      poppedOut: false,
      customTitle: null,
      pinnedUrl: null,
    };
    itemIds.push(id);
  }
  const state = {
    version: 1,
    spaces: [{ id: 'seed-space', name: 'Seeds', glyph: '◆', accent: null, private: false, itemIds, activeItemId: itemIds[0] ?? null, projectRoot: null, layout: null, splits: [], groups: [], groupOf: {} }],
    activeSpaceId: 'seed-space',
    items,
    favorites: [],
    archived: [],
    lastActive: {},
    bookmarks: [],
    collapsedFolders: [],
  };
  await writeFile(path.join(userData, 'state.json'), JSON.stringify(state));
  return userData;
}

/**
 * Keep sessions is on by default, so every instance's shells run in a tmux server. Each profile gets a socket folder of
 * its own (TMUX_TMPDIR), never the user's Mozel's: the same folder again for the same profile, so that a restart finds
 * its sessions, and every server so named is ended when the test process ends.
 */
const tmuxDirs = new Set<string>();
const TMUX_BIN = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((one) => existsSync(one));
function tmuxDirFor(userData: string, named: string | undefined): string {
  let dir = named ?? path.join(userData, 'tmux');
  // A socket's path is at most 104 bytes on macOS, counted as tmux resolves it (/var is /private/var): a long profile
  // path gets a short folder named after it.
  const resolved = (one: string): string => {
    try {
      return realpathSync(one);
    } catch {
      return path.join(resolved(path.dirname(one)), path.basename(one));
    }
  };
  if (!named && `${resolved(dir)}/tmux-${process.getuid?.() ?? 0}/mozel`.length > 100) dir = path.join(resolved(os.tmpdir()), `mzt-${createHash('sha1').update(userData).digest('hex').slice(0, 10)}`);
  if (tmuxDirs.size === 0) {
    process.on('exit', () => {
      for (const one of tmuxDirs) {
        try {
          if (TMUX_BIN) execFileSync(TMUX_BIN, ['-L', 'mozel', 'kill-server'], { env: { ...process.env, TMUX_TMPDIR: one }, stdio: 'ignore' });
        } catch {
          /* no server there */
        }
      }
    });
  }
  tmuxDirs.add(dir);
  return dir;
}

/**
 * `extra.args` follow the app's folder on the command line (Chromium switches such as
 * `--use-mock-keychain`: a suite that saves a password must never reach the real Keychain);
 * `extra.env` is added to the environment.
 */
export async function launchMozel(existingUserData?: string, extra: { args?: string[]; env?: Record<string, string> } = {}): Promise<App> {
  disableWindowRestoration();
  const userData = existingUserData ?? (await mkdtemp(path.join(os.tmpdir(), 'mozel-e2e-')));
  // Agent states come from a hook log: tests follow an empty one of their own, so that whatever
  // Claude Code does on this machine meanwhile (it may be running these very tests) stays out.
  const logDir = path.join(userData, 'agent-log');
  await mkdir(logDir, { recursive: true });
  const tmuxDir = tmuxDirFor(userData, extra.env?.['TMUX_TMPDIR']);
  // tmux makes its own folder inside this one, not this one.
  await mkdir(tmuxDir, { recursive: true });
  // On this Mac, launching Electron right after a previous instance quit sometimes never brings
  // up a window (LaunchServices settles for ~20 s). One retry covers it.
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const app = await electron.launch({
      args: ['.', ...(extra.args ?? [])],
      cwd: path.resolve(import.meta.dirname, '..'),
      // (`MOZEL_GH: 'none'`: no test asks the user's own GitHub program anything unless it names a stand-in;
      // `MOZEL_OP: 'none'`: nor the user's 1Password; `MOZEL_VAULTS: 'none'`: nor any other password manager or the
      // Keychain's program; `MOZEL_TEA`, `MOZEL_AZ`: nor Forgejo's or Azure's program; `MOZEL_QUIT_ASK: 'none'`: quitting
      // during an agent's turn does not ask, since suites end that way; `MOZEL_AGENT_LOGS: 'none'`: no test reads the
      // user's own Claude Code or Codex logs unless it names a home of its own; `MOZEL_TIDY_OLD: 'none'`:
      // the one-time tidy of the engine's old folders does not run on the seeded profiles unless a test asks for it;
      // `MOZEL_TEST_BROWSERS_HOME`: other browsers' profiles (listed in Settings › General) are looked for in an empty
      // home of the test's own unless a test names one; `MOZEL_SYSTEM_ACCESS`: macOS's own answers for the microphone and
      // the camera are stood in for, so that no test brings macOS's question up on this Mac or reads the terminal's answer.)
      env: { ...process.env, MOZEL_SYSTEM_ACCESS: 'microphone=granted,camera=granted', MOZEL_USER_DATA: userData, MOZEL_DEV: '1', ELECTRON_ENABLE_LOGGING: '0', MOZEL_AGENT_LOG_DIR: logDir, MOZEL_GH: 'none', MOZEL_OP: 'none', MOZEL_GLAB: 'none', MOZEL_TEA: 'none', MOZEL_AZ: 'none', MOZEL_VAULTS: 'none', MOZEL_QUIT_ASK: 'none', MOZEL_AGENT_LOGS: 'none', MOZEL_TIDY_OLD: 'none', MOZEL_TEST_BROWSERS_HOME: path.join(userData, 'no-browsers'), TMUX_TMPDIR: tmuxDir, ...extra.env },
    });
    try {
      const chrome = await chromePage(app);
      // Attached, not visible: a profile that was left with the sidebar folded starts that way.
      await chrome.waitForSelector('.sidebar', { state: 'attached' });
      const ask = await askPage(app);
      const errors: string[] = [];
      for (const [name, page] of [['renderer', chrome], ['ask', ask]] as const) {
        page.on('pageerror', (err) => errors.push(`${name}: ${err.message}`));
        page.on('console', (msg) => {
          // A page an agent showed, framed in the conversation, speaks for itself: its console is not Mozel's.
          if (msg.location().url.startsWith('mozel-page:')) return;
          if (msg.type() === 'error' && !/favicon|ERR_|net::|Autofill|chrome-extension|devtools|Electron Security Warning/i.test(msg.text())) errors.push(`${name === 'renderer' ? 'console' : name}: ${msg.text()}`);
        });
      }
      app.process().stderr?.on('data', (chunk: Buffer) => {
        for (const line of chunk.toString().split('\n')) {
          // Handler errors with a plain message are user-facing (they become toasts); exceptions are bugs.
          // A web page's own console (Chromium logs it as `INFO:CONSOLE … source: https://…`) belongs to that site, not to
          // Mozel: a real search page may throw errors of its own.
          if (/:CONSOLE[^"]*".*", source: https?:\/\//.test(line)) continue;
          if (/(TypeError|RangeError|ReferenceError|SyntaxError|UnhandledPromiseRejection|Unhandled)/.test(line) && !/ERR_|Electron Security Warning|Autofill/.test(line)) errors.push(`main: ${line.trim()}`);
        }
      });
      return { app, chrome, ask, userData, agentLog: path.join(logDir, 'events.jsonl'), close: () => app.close(), errors: () => [...errors] };
    } catch (err) {
      lastError = err;
      await app.close().catch(() => undefined);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** The chrome page, not the palette overlay (both are top-level targets for Playwright). */
async function chromePage(app: ElectronApplication): Promise<Page> {
  const isChrome = (page: Page) => page.url().endsWith('/index.html');
  const started = Date.now();
  for (;;) {
    for (const page of app.windows()) {
      if (page.url() === '') await page.waitForLoadState('domcontentloaded').catch(() => undefined);
      if (isChrome(page)) return page;
    }
    if (Date.now() - started > 20_000) {
      throw new Error(`chrome page did not appear; windows: ${JSON.stringify(app.windows().map((p) => p.url()))}`);
    }
    const next = await app.waitForEvent('window', { timeout: 5_000 }).catch(() => null);
    if (!next) continue;
    await next.waitForLoadState('domcontentloaded').catch(() => undefined);
    if (isChrome(next)) return next;
  }
}

/** The ask page of the main window: the first one the app makes (other windows get theirs when something is asked there). */
async function askPage(app: ElectronApplication): Promise<Page> {
  const started = Date.now();
  for (;;) {
    const page = app.windows().find((p) => p.url().endsWith('/ask.html'));
    if (page) return page;
    if (Date.now() - started > 20_000) throw new Error(`ask page did not appear; windows: ${JSON.stringify(app.windows().map((p) => p.url()))}`);
    await app.waitForEvent('window', { timeout: 1_000 }).catch(() => null);
  }
}

/**
 * The desk, with every choice for a new task: the Dashboard's row, then the Launcher's More choices. The dashboard is
 * opened only if it is not in front already (a second press of the row puts it away).
 */
export async function openDesk(page: Page): Promise<void> {
  if (!(await page.locator('.dash-layer').isVisible())) await page.locator('.sidebar .dash-open').click();
  await page.locator('.launcher-more').click();
}

/** The desk from the menu bar's New Task: the dashboard with the keyboard in its Launcher, then its More choices. */
export async function newTaskDesk(mozel: App): Promise<void> {
  await menuCommand(mozel, 'New Task');
  await mozel.chrome.locator('.launcher-more').click();
}

/** The card of the question that is up in the main window. */
export function question(mozel: App): Locator {
  return mozel.ask.locator('.card');
}

/** Answers the question that is up by pressing the button with this name. */
export async function answer(mozel: App, name: string): Promise<void> {
  await question(mozel).getByRole('button', { name, exact: true }).click();
}

/**
 * Carries `source` onto the bookmarks' rule, which stands with no bookmark too and makes the first.
 * Driven by hand: the rule may lie far up the list from what is carried (the list is scrolled to it once the drag is
 * under way). It moves once more at the rule until the rule says it would take the drop (a driven drag says "over" only
 * when it moves).
 */
export async function dragToBookmarks(page: Page, source: Locator): Promise<void> {
  await source.scrollIntoViewIfNeeded();
  const from = await source.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return { x: Math.round(box.left + Math.min(40, box.width / 2)), y: Math.round(box.top + box.height / 2) };
  });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 6, from.y + 6, { steps: 3 });
  const target = '.bookmarks-head';
  await page.locator(target).waitFor({ state: 'visible' });
  const to = await page.evaluate((sel) => {
    const el = document.querySelector(sel)!;
    el.scrollIntoView({ block: 'nearest' });
    const box = el.getBoundingClientRect();
    return { x: Math.round(box.left + Math.min(60, box.width / 2)), y: Math.round(box.top + box.height / 2) };
  }, target);
  await page.mouse.move(to.x, to.y, { steps: 8 });
  for (let nudge = 0; nudge < 40 && (await page.locator(`${target}.drop`).count()) === 0; nudge++) await page.mouse.move(to.x + (nudge % 2), to.y);
  await page.mouse.up();
}

/**
 * Waits until nothing in `selector` has changed for `ms`. Sidebar rows are rebuilt on every state change and glide to
 * their places for 200 ms; a drag begun in that moment is lost. (The agents' balls move by CSS alone, which writes
 * nothing to the document.)
 */
export async function settled(page: Page, selector: string, ms = 250): Promise<void> {
  await page.evaluate(
    ([sel, quiet]) =>
      new Promise<void>((resolve) => {
        const root = document.querySelector(sel) ?? document.body;
        let timer = window.setTimeout(done, quiet);
        const observer = new MutationObserver(() => {
          window.clearTimeout(timer);
          timer = window.setTimeout(done, quiet);
        });
        function done(): void {
          observer.disconnect();
          resolve();
        }
        observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
      }),
    [selector, ms] as const,
  );
}

/**
 * Every piece of writing in a page that names a key: text, tooltips, accessible names,
 * placeholders. Glyphs of keys (⌘ ⇧ ↩ …), "Ctrl+…" and the word esc. Left out: the two buttons
 * of the reply strip that send Enter and Escape to a session; the key is what they do.
 */
export function namedKeys(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const key = /[⌘⌥⇧⌃↩⎋⇥⌫⌦]|(?:Ctrl|Cmd|Alt|Shift|Control|Command|Option|Win)\+|\b[Ee]sc\b/u;
    const found = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim() ?? '';
      if (text && key.test(text) && !node.parentElement?.closest('script, style, .replybar .key')) found.add(`text: ${text}`);
    }
    for (const el of document.querySelectorAll<HTMLElement>('[title], [aria-label], [placeholder]')) {
      for (const name of ['title', 'aria-label', 'placeholder']) {
        const value = el.getAttribute(name);
        if (value && key.test(value)) found.add(`${name}: ${value}`);
      }
    }
    return [...found];
  });
}

/**
 * Whether a palette is on screen: its page stands in a window of its own over the chrome window (main/overlay.ts),
 * not in a view of the chrome window.
 */
export function paletteShown(mozel: App): Promise<boolean> {
  return mozel.app.evaluate(({ BrowserWindow, webContents }) =>
    webContents.getAllWebContents().some((contents) => contents.getURL().endsWith('/overlay.html') && BrowserWindow.fromWebContents(contents)?.isVisible() === true),
  );
}

/**
 * Runs a command of the application menu by its name, as its key would. (Playwright's keys go
 * to the page and never pass through the menu bar, so a command is run from here.)
 */
export async function menuCommand(mozel: App, label: string): Promise<void> {
  await mozel.app.evaluate(({ Menu }, wanted) => {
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
}

/** The menu bar's Extensions menu: which top-level menu holds the extensions. */
export const EXTENSIONS_MENU: readonly string[] = ['Extensions'];

/**
 * The label of an extension's item in the menu bar's Extensions menu, matched by its name whatever follows it (the badge:
 * "API Probe — 3"); null when it is not listed.
 */
export function extensionLabel(mozel: App, name: string): Promise<string | null> {
  return mozel.app.evaluate(
    ({ Menu }, [path, wanted]) => {
      let items = Menu.getApplicationMenu()?.items ?? [];
      for (const label of path) items = items.find((item) => item.label === label && item.visible)?.submenu?.items ?? [];
      return items.find((item) => item.submenu && (item.label === wanted || item.label.startsWith(`${wanted} — `)))?.label ?? null;
    },
    [EXTENSIONS_MENU, name] as const,
  );
}

/** Presses an item of an extension's submenu in the menu bar's Extensions menu (Open Popup, Run, Options…, Enabled), as a click there would. */
export async function extensionCommand(mozel: App, name: string, what: string): Promise<void> {
  await mozel.app.evaluate(
    ({ Menu }, [path, wanted, label]) => {
      let items = Menu.getApplicationMenu()?.items ?? [];
      for (const top of path) items = items.find((item) => item.label === top && item.visible)?.submenu?.items ?? [];
      const ext = items.find((item) => item.submenu && (item.label === wanted || item.label.startsWith(`${wanted} — `)));
      const item = ext?.submenu?.items.find((entry) => entry.label === label && entry.visible);
      if (!item) throw new Error(`no menu item ${[...path, wanted, label].join(' › ')}`);
      (item as unknown as { click: () => void }).click();
    },
    [EXTENSIONS_MENU, name, what] as const,
  );
}

/**
 * How many bookmarks the space in front keeps, in all or in one folder (and the folders inside it): the sidebar shows no
 * count, so a test reads the state.
 */
export async function bookmarksIn(mozel: App, folder?: string): Promise<number> {
  const bookmarks = await mozel.chrome.evaluate(async () => ((await (window as unknown as { mozel: { invoke: (c: string) => Promise<unknown> } }).mozel.invoke('state:get')) as { bookmarks: Array<{ folder: string | null }> }).bookmarks);
  return bookmarks.filter((one) => folder === undefined || one.folder === folder || (one.folder ?? '').startsWith(`${folder}/`)).length;
}

/**
 * The next native menu the app pops up, kept instead of shown (a native menu would hold the main process while it is
 * open): `open` makes it come; its items are read (a separator as "-", one that cannot be chosen as "(off) …"), and
 * when `label` is given, that item is pressed from the main process. The way menus pop up is put back afterwards.
 */
export async function pressInMenu(mozel: App, open: () => Promise<unknown>, label?: string): Promise<string[]> {
  await mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __keptMenu?: Electron.Menu; __ownPopup?: unknown };
    delete g.__keptMenu;
    const proto = Menu.prototype as unknown as { popup: (this: Electron.Menu) => void };
    g.__ownPopup = proto.popup;
    proto.popup = function (this: Electron.Menu) {
      g.__keptMenu = this;
    };
  });
  await open();
  await expect.poll(() => mozel.app.evaluate(() => (globalThis as unknown as { __keptMenu?: Electron.Menu }).__keptMenu !== undefined)).toBe(true);
  return mozel.app.evaluate(({ Menu }, wanted) => {
    const g = globalThis as unknown as { __keptMenu?: Electron.Menu; __ownPopup?: unknown };
    const menu = g.__keptMenu!;
    (Menu.prototype as unknown as { popup: unknown }).popup = g.__ownPopup;
    const items = menu.items.map((item) => (item.type === 'separator' ? '-' : `${item.enabled ? '' : '(off) '}${item.label}`));
    if (wanted !== undefined) {
      const item = menu.items.find((one) => one.label === wanted);
      if (!item) throw new Error(`no item ${wanted} in ${items.join(', ')}`);
      (item as unknown as { click: () => void }).click();
    }
    return items;
  }, label);
}

/**
 * Types an address as a person does: Open Location (⌘L; the menu's item here, since Playwright's keys do not reach the
 * menu) opens the palette on the page in front, the words go into its field, and Return opens them, in this tab (in a
 * new one when nothing is in front). Return waits for the palette's first answer to name what was typed: a Return
 * before it would act on the list for an empty field.
 */
export async function typeAddress(mozel: App, words: string): Promise<void> {
  await menuCommand(mozel, 'Open Location');
  const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
  const field = overlay.locator('.palette input');
  await expect(field).toBeFocused();
  await field.fill(words);
  await expect(overlay.locator('.result').first()).toContainText(words.replace(/\/$/, ''));
  await field.press('Enter');
}

/** A tiny local web server so tests never depend on the network. */
export async function startServer(pages: Record<string, string>): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const body = pages[req.url ?? '/'];
    if (body === undefined) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The environment a launch needs to find the stand-in for T3 Code's server at `home` (and to retry quickly). */
export function t3Env(home: string): Record<string, string> {
  return { MOZEL_T3_HOME: home, MOZEL_T3_RETRY_MS: '200' };
}

/**
 * Pairs Mozel with the stand-in for T3 Code's server, as Settings' call does (every conversation is a T3 thread,
 * docs/decisions/0015-engine-to-t3.md), and waits until Mozel lists a folder for each project root given. Unless
 * `keepOwn`, the stand-in's recorded project (`proj`, a folder of another machine) is archived first, so that only the
 * projects a test adds (`fake.addProjectElsewhere`, before or after this) stand in the list.
 */
export async function pairT3(mozel: App, fake: FakeT3, roots: readonly string[] = [], options: { keepOwn?: boolean } = {}): Promise<void> {
  if (!options.keepOwn) fake.projectElsewhere({ archivedAt: new Date().toISOString() });
  const call = (channel: string, payload?: unknown) => mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
  await call('t3:pair', { link: fake.pairingLink() });
  await expect.poll(async () => ((await call('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');
  for (const root of roots) {
    await expect
      .poll(async () => ((await call('state:get')) as { spaces: Array<{ groups: Array<{ root: string | null }> }> }).spaces.flatMap((space) => space.groups).some((group) => group.root === root), { timeout: 15_000 })
      .toBe(true);
  }
}

/** The lowest contrast of the words of a part of the page, over every ground given, and which word it was. */
export interface WordsOnGlass {
  low: number;
  which: string;
  /** How many lines of words were read. */
  lines: number;
}

/**
 * Every word inside `scope` held against what lies behind it as the page draws it on the glass
 * (docs/decisions/0008-one-glass.md). The page is photographed with the glyphs of its words hidden: their
 * shade stays (it is part of what lies behind them), and so do the signs, which are hidden apart. The
 * picture is laid on each ground that may stand behind a clear window (a clear page is clear in the
 * picture too), and each visible line of words is read at the lowest contrast but for one pixel in a
 * hundred, as e2e/material.spec.ts reads the sidebar. A line clipped out of sight, covered by something
 * else, or in a scroller's fading last band, is not read, nor is a control that is disabled. Signs (icons,
 * marks) are hidden; the grounds of words that have one of their own (a space's disc, a count's badge) are not.
 */
export async function wordsOnGlass(page: Page, scope: string, grounds: readonly string[]): Promise<WordsOnGlass> {
  const words = await page.evaluate((within) => {
    const found: Array<{ text: string; color: string; opacity: number; x: number; y: number; w: number; h: number }> = [];
    for (const root of document.querySelectorAll(within)) {
      for (const el of [root, ...root.querySelectorAll('*')]) {
        if (!(el instanceof HTMLElement)) continue;
        const texts = [...el.childNodes].filter((n) => n.nodeType === 3 && (n.textContent ?? '').trim() !== '');
        // A control that cannot be used now (the + of a stepper at its most) is not held to the floor (WCAG 1.4.3 leaves
        // out inactive components); it is drawn faint on purpose.
        // A project's monogram (.pmark-glyph) is its icon, a sign like a site's monogram: not a word.
        // So is a bot's face (.obt-face: its first letter on a tile of its colour, hidden from a screen reader); it
        // stands in the row's icon, which is hidden for the picture, so its letter would be read on the bare glass.
        if (texts.length === 0 || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.closest('.glyph, .pmark-glyph, .obt-face, :disabled, [aria-disabled="true"]')) continue;
        let clip = { l: 0, t: 0, r: innerWidth, b: innerHeight };
        // A word cut by its own element (one line with an ellipsis) is in sight only as far as that element reaches:
        // the rest of its line, which the range still measures, lies over whatever stands beside it.
        const own = getComputedStyle(el);
        if (own.overflowX !== 'visible' || own.overflowY !== 'visible') {
          const r = el.getBoundingClientRect();
          clip = { l: Math.max(clip.l, r.left), t: Math.max(clip.t, r.top), r: Math.min(clip.r, r.right), b: Math.min(clip.b, r.bottom) };
        }
        for (let n = el.parentElement; n; n = n.parentElement) {
          const s = getComputedStyle(n);
          if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
            const r = n.getBoundingClientRect();
            clip = { l: Math.max(clip.l, r.left), t: Math.max(clip.t, r.top), r: Math.min(clip.r, r.right), b: Math.min(clip.b, r.bottom) };
          }
          // A scroller whose last lines fade out (a mask): what stands in that band is on its way out of view, not read.
          if ((s.maskImage || 'none') !== 'none') clip.b = Math.min(clip.b, n.getBoundingClientRect().bottom - 24);
        }
        let opacity = 1;
        for (let n: HTMLElement | null = el; n; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
        for (const t of texts) {
          const range = document.createRange();
          range.selectNodeContents(t);
          for (const r of range.getClientRects()) {
            const l = Math.max(r.left, clip.l);
            const top = Math.max(r.top, clip.t);
            const w = Math.min(r.right, clip.r) - l;
            const h = Math.min(r.bottom, clip.b) - top;
            if (w < 4 || h < 6) continue;
            const hit = document.elementFromPoint(l + w / 2, top + h / 2);
            if (!hit || !(hit === el || el.contains(hit))) continue;
            found.push({ text: `${(t.textContent ?? '').trim().slice(0, 30)} (${el.tagName.toLowerCase()}.${[...el.classList].join('.')})`, color: getComputedStyle(el).color, opacity, x: l, y: top, w, h });
          }
        }
      }
    }
    return found;
  }, scope);
  // Only pure signs are hidden; a ground that carries words (a space's disc, a count's badge) stays: it is what they stand on.
  // A monogram in place of a site's icon (.glyph) is a sign too, as the sidebar's test always held it.
  const hide = await page.addStyleTag({ content: `${scope}, ${scope} * { -webkit-text-fill-color: transparent !important; caret-color: transparent !important; } ${scope} :is(.ic, .ico, img, svg, .glyph, .pmark-glyph, .kind, .bead, .dot, canvas) { visibility: hidden !important; }` });
  // The glyphs go at the next frame.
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
      const out = { low: 99, which: '', lines: list.length };
      for (const ground of onto) {
        context.fillStyle = ground;
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0);
        for (const word of list) {
          const [r = 0, g = 0, b = 0, a0 = 1] = rgba(word.color);
          const a = a0 * word.opacity;
          const x0 = Math.max(0, Math.round((word.x + 1) * k));
          const y0 = Math.max(0, Math.round((word.y + 1) * k));
          const w = Math.min(canvas.width - x0, Math.round((word.w - 2) * k));
          const h = Math.min(canvas.height - y0, Math.round((word.h - 2) * k));
          if (w < 1 || h < 1) continue;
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
            out.which = `${word.text}, ${word.color}, over ${ground}`;
          }
        }
      }
      return out;
    },
    [png, words, grounds] as const,
  );
}

/**
 * Every sign (an `svg`: line art drawn in its element's ink) inside `scope` held against what lies behind it, as
 * wordsOnGlass holds words: the page is photographed with the signs hidden (a lens or a board under one stays, it is
 * what the sign stands on), laid on each ground, and the sign's ink is set against every pixel of its box, read at the
 * lowest contrast but for one pixel in a hundred. `lines` counts the signs read. The floor for a sign is 3 : 1 (WCAG
 * 1.4.11); a filled part of a sign is part of the sign and is hidden with it.
 */
export async function signsOnGlass(page: Page, scope: string, grounds: readonly string[]): Promise<WordsOnGlass> {
  const signs = await page.evaluate((within) => {
    const found: Array<{ text: string; color: string; opacity: number; x: number; y: number; w: number; h: number }> = [];
    for (const root of document.querySelectorAll(within)) {
      for (const svg of root.querySelectorAll('svg')) {
        const host = svg.parentElement;
        if (!host || !host.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const r = svg.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;
        let opacity = 1;
        for (let n: Element | null = svg; n; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
        const name = host.getAttribute('aria-label') ?? host.getAttribute('title') ?? host.className;
        found.push({ text: `${name} (${host.tagName.toLowerCase()}.${[...host.classList].join('.')} svg)`, color: getComputedStyle(svg).color, opacity, x: r.left, y: r.top, w: r.width, h: r.height });
      }
    }
    return found;
  }, scope);
  const hide = await page.addStyleTag({ content: `${scope} svg { visibility: hidden !important; }` });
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
      const out = { low: 99, which: '', lines: list.length };
      for (const ground of onto) {
        context.fillStyle = ground;
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0);
        for (const sign of list) {
          const [r = 0, g = 0, b = 0, a0 = 1] = rgba(sign.color);
          const a = a0 * sign.opacity;
          const x0 = Math.max(0, Math.round((sign.x + 1) * k));
          const y0 = Math.max(0, Math.round((sign.y + 1) * k));
          const w = Math.min(canvas.width - x0, Math.round((sign.w - 2) * k));
          const h = Math.min(canvas.height - y0, Math.round((sign.h - 2) * k));
          if (w < 1 || h < 1) continue;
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
            out.which = `${sign.text}, ${sign.color}, over ${ground}`;
          }
        }
      }
      return out;
    },
    [png, signs, grounds] as const,
  );
}

/**
 * Every word in `scope` of the right sidebar read on the glass in every ground the user can choose for it: both
 * appearances; no colour of the user's (the stylesheet's palettes), the two strongest of the palette's (teal,
 * plum: the dye at its most) and a pale one (blossom); the share Mozel starts with, more, the whole over what macOS lays
 * behind the window, and the least over a bare white and black desktop; the right sidebar at its narrowest and widest
 * (220 and 420 pt). The aurora's brighter pool lies under it (82 % 12 % of the window). Each reading waits until the
 * sidebar's ground and the words of `still` stand still. The page is left in the light appearance with its own colour,
 * share and width. `read` is what is read in each case (words by default; `signsOnGlass` for line art).
 */
export async function rightSidebarOnGlass(page: Page, scope: string, still: string, read: (page: Page, scope: string, grounds: readonly string[]) => Promise<WordsOnGlass> = wordsOnGlass): Promise<Record<string, WordsOnGlass>> {
  const bridge = (channel: string, payload?: unknown) => page.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
  const spaceId = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
  const colours: Array<[string, string | null]> = [['own', null], ['teal', '#237a7a'], ['plum', '#94487f'], ['blossom', '#f6dbe1']];
  const readings: Record<string, WordsOnGlass> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    for (const [colourName, colour] of colours) {
      await bridge('space:colours', { spaceId, colour });
      const cases: Array<[number, readonly string[]]> = [[DEFAULT_MATERIAL.through, BEHIND_GROUNDS[scheme]], [80, BEHIND_GROUNDS[scheme]], [THROUGH_MAX, BEHIND_GROUNDS[scheme]], [THROUGH_MIN, ['#ffffff', '#000000']]];
      for (const [through, grounds] of cases) {
        await bridge('settings:set', { material: { through } });
        await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--mat-see'))).toBe(String(through / 100));
        for (const width of [220, 420]) {
          await page.evaluate((w) => document.documentElement.style.setProperty('--sidebar-r-w', `${w}px`), width);
          let before = '';
          await expect
            .poll(
              async () => {
                const now = await page.evaluate((sel) => {
                  const side = document.querySelector('.sidebar-right')!;
                  const ground = getComputedStyle(side, '::before');
                  return `${ground.backgroundImage} ${ground.backgroundColor} ${getComputedStyle(document.querySelector(sel)!).color} ${side.getBoundingClientRect().width}`;
                }, still);
                const same = now === before;
                before = now;
                return same;
              },
              { intervals: [350] },
            )
            .toBe(true);
          readings[`${scheme} ${colourName} at ${through} % ${width} pt`] = await read(page, scope, grounds);
        }
      }
    }
  }
  await page.evaluate(() => document.documentElement.style.removeProperty('--sidebar-r-w'));
  await page.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system', material: { through: DEFAULT_MATERIAL.through } });
  await bridge('space:colours', { spaceId, colour: null });
  return readings;
}
