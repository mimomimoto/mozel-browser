// The shells of a terminal tab shown one at a time under a strip of their names, as Terminal's tabs are. Every terminal
// tab has the strip: a tab of one shell has one name, raised, and the +; a second one (New Shell in Tab, the strip's +)
// is shown in the same place, the first waits out of sight; laid out side by side the strip stays, a name giving its
// pane the keyboard; a press on a name, the arrows and Return, or Show Next / Previous Shell show another, with the
// keyboard and no motion; a name whose shell printed out of sight has a dot until it is shown; × and Delete close a
// shell (asking while a program runs); the strip's menu lays the shells side by side or stacked and back; a name dragged
// along the strip moves; a restart keeps the way, the order and the shell shown, and a tab kept side by side stays so;
// the names keep 4.5 to 1.
//
// The shells are zsh with a profile of the test's own (ZDOTDIR): a short prompt, and a trap that writes each size the
// shell is told (SIGWINCH) into a file named after its pid (inside tmux, the pane's shell). They run inside tmux, as
// Keep sessions has it by default, on a server of the test's own (TMUX_TMPDIR).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL, THROUGH_MAX, THROUGH_MIN } from '../src/shared/material.ts';
import { answer, launchMozel, menuCommand, question, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import type { PtySessionInfo, TerminalItem } from '../src/shared/ipc.ts';

let mozel: App;
let base = '';
let work = '';
let profile = '';
let winch = '';
let env: Record<string, string> = {};
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
/** The tab whose shells the tests go through, and one kept side by side for the restart. */
let tabA = '';
let tabSplit = '';

type Snap = { items: Record<string, TerminalItem | { kind: string; id: string }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const tabOf = async (itemId: string): Promise<TerminalItem> => ((await bridge('state:get')) as Snap).items[itemId] as TerminalItem;
/** The tab's shells in the strip's order (the tree's leaves), each with its session. */
const shellsOf = async (itemId: string): Promise<Array<{ id: string; sessionId: string; cwd: string }>> => {
  const item = await tabOf(itemId);
  const own = { id: item.id, sessionId: item.sessionId, cwd: item.cwd };
  if (!item.panes) return [own];
  const order: string[] = [];
  const walk = (node: { kind: string; value?: string; a?: unknown; b?: unknown }): void => {
    if (node.kind === 'leaf') order.push(node.value!);
    else {
      walk(node.a as typeof node);
      walk(node.b as typeof node);
    }
  };
  walk(item.panes.root);
  return order.map((id) => (id === item.id ? own : item.panes!.list.find((pane) => pane.id === id)!));
};
const shown = async (itemId: string): Promise<string | undefined> => (await tabOf(itemId)).panes?.focus;
const sessions = () => bridge('term:list') as Promise<PtySessionInfo[]>;
/** A shell's name as the bar gives it: its session's title. */
const titleOf = async (sessionId: string): Promise<string> => (await sessions()).find((one) => one.id === sessionId)?.title ?? '';
const strip = (): Locator => mozel.chrome.locator('.pane.active .shs');
const names = (): Locator => strip().locator('.shs-seg');
const nameOf = (paneId: string): Locator => strip().locator(`.shs-seg[data-pane="${paneId}"]`);
/** The one cell under the strip, and the terminal in it: the shell shown. */
const shownCell = (): Locator => mozel.chrome.locator('.pane.active .tp-cell');
const shownTerm = (): Locator => shownCell().locator('.term');
const rowsOf = (scope: Locator): Promise<string[]> => scope.locator('.xterm-rows > div').allInnerTexts();
const linesIn = async (scope: Locator, line: string): Promise<number> => (await rowsOf(scope)).filter((row) => row.trim() === line).length;
const promptIn = (scope: Locator) => expect.poll(async () => (await rowsOf(scope)).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
/** The test's own tmux server, as Mozel's code reaches it (the same socket name, in the test's folder). */
const tmux = (...args: string[]): string => execFileSync('/opt/homebrew/bin/tmux', ['-L', 'mozel', ...args], { env: { ...process.env, TMUX_TMPDIR: env['TMUX_TMPDIR']! }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
/** The shell's pid: the session's own, or inside tmux the pane's (the session's process is tmux's client there). */
const shellPid = async (sessionId: string): Promise<number | undefined> => {
  const info = (await sessions()).find((one) => one.id === sessionId);
  if (!info?.tmux) return info?.pid;
  const pid = Number(tmux('display-message', '-p', '-t', `=${info.tmux}:`, '#{pane_pid}').trim());
  return Number.isFinite(pid) && pid > 0 ? pid : undefined;
};
/** Each size the shell of this session was told, from its own trap (`$COLUMNS $LINES`). */
const sizesTold = async (sessionId: string): Promise<string[]> => {
  const pid = await shellPid(sessionId);
  const file = path.join(winch, String(pid));
  return pid !== undefined && existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : [];
};
/** Typed into the shell that has the keyboard, then Return. */
const run = async (line: string): Promise<void> => {
  await mozel.chrome.keyboard.type(line);
  await mozel.chrome.keyboard.press('Enter');
};
const box = (locator: Locator) => locator.evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
});
/** The name in the strip the keyboard is on, or null. */
const keyboardOn = () => mozel.chrome.evaluate(() => document.activeElement?.closest('.shs-seg')?.getAttribute('data-pane') ?? null);
/** One more shell in the tab, as the strip's + and View › Shells › New Shell in Tab add it. */
const addShell = async (itemId: string): Promise<string> => ((await bridge('term:new-shell', { itemId })) as { paneId: string }).paneId;
/**
 * Motion under way in the strip, the shell's cell and the bar above: what a change set off (a transition, an animation
 * that ends), not what loops there by itself (a terminal's cursor, the bar's run while a session works).
 */
const moving = () =>
  mozel.chrome.evaluate(() =>
    document
      .getAnimations()
      .filter((one) => one.effect?.getComputedTiming().iterations !== Infinity)
      .map((one) => ((one.effect as KeyframeEffect | null)?.target as Element | null) ?? null)
      .filter((target) => target !== null && target.closest('.shs, .tp-grid, .stage-bar') !== null)
      .map((target) => `${target!.tagName.toLowerCase()}.${String(target!.getAttribute('class') ?? '')}`),
  );
const windowSize = (width: number, height: number) =>
  mozel.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: w!, height: h! }), [width, height]);
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.mouse.move(4, 600);
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await mozel.chrome.waitForTimeout(500);
    await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`) });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await mozel.chrome.waitForTimeout(300);
};
/** Native menus cannot be pressed from here: main keeps the menu it built instead of showing it (as terminal-panes.spec.ts does). */
const keepMenus = () =>
  mozel.app.evaluate(({ Menu }) => {
    const menus = Menu.prototype as unknown as { popup: (this: Electron.Menu) => void };
    const g = globalThis as unknown as { __popup?: unknown; __menu?: Electron.Menu | undefined };
    g.__popup ??= menus.popup;
    g.__menu = undefined;
    menus.popup = function (this: Electron.Menu) {
      g.__menu = this;
    };
  });
const showMenus = () =>
  mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __popup?: unknown };
    if (g.__popup) (Menu.prototype as unknown as { popup: unknown }).popup = g.__popup;
  });
const menuItems = () => mozel.app.evaluate(() => ((globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items ?? []).map((item) => ({ label: item.label, checked: item.checked, enabled: item.enabled })));
const pressMenu = (label: string) =>
  mozel.app.evaluate((_, wanted) => {
    const item = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((one) => one.label === wanted);
    if (!item) throw new Error(`no menu entry ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
const launch = async (): Promise<void> => {
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'], env });
  await windowSize(1440, 900);
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-st-')));
  work = path.join(base, 'work');
  profile = path.join(base, 'profile');
  winch = path.join(base, 'winch');
  const zdot = path.join(base, 'zdot');
  for (const dir of [work, winch, zdot, path.join(base, 'tmux')]) mkdirSync(dir, { recursive: true });
  // A short prompt, no history, and every size the shell is told written down by pid.
  writeFileSync(path.join(zdot, '.zshrc'), ['PROMPT="tp> "', 'RPROMPT=""', 'unset HISTFILE', 'TRAPWINCH() { print -r -- "$COLUMNS $LINES" >> "$TP_WINCH/$$" }', ''].join('\n'));
  env = { ZDOTDIR: zdot, SHELL: '/bin/zsh', TP_WINCH: winch, TMUX_TMPDIR: path.join(base, 'tmux') };
  await launch();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  try {
    tmux('kill-server');
  } catch {
    /* none was started */
  }
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a tab of one shell has the strip: its name raised and the +; a second shell is shown one at a time, in the same folder, with the keyboard', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  tabA = ((await bridge('item:create', { kind: 'terminal', cwd: work })) as { itemId: string }).itemId;
  await bridge('item:activate', { itemId: tabA });
  await promptIn(chrome.locator('.pane.active .term'));
  // One shell: the strip, with its one name raised and the + beside it, so that a second is found where it goes.
  await expect(names()).toHaveCount(1);
  await expect(nameOf(tabA)).toHaveAttribute('aria-selected', 'true');
  await expect(nameOf(tabA)).toHaveClass(/\bon\b/);
  await expect(strip().locator('.shs-add')).toBeVisible();
  await shoot('one-shell');
  // The only shell closes with its tab: no × on its name, and Delete on it closes nothing.
  await nameOf(tabA).hover();
  await expect(nameOf(tabA).locator('.shs-close')).toBeHidden();
  await nameOf(tabA).focus();
  await chrome.keyboard.press('Delete');
  await chrome.waitForTimeout(500);
  await expect(question(mozel)).toHaveCount(0);
  expect((await tabOf(tabA))?.kind).toBe('terminal');
  await chrome.mouse.move(4, 600);
  await chrome.waitForTimeout(800);
  const ownSession = (await tabOf(tabA)).sessionId;
  const toldBefore = (await sizesTold(ownSession)).length;

  await strip().locator('.shs-add').click();
  // The pointer leaves the + (its hover fades out: that is no switch's motion, which the next test reads).
  await chrome.mouse.move(4, 600);
  await expect(names()).toHaveCount(2);
  const [a, b] = await shellsOf(tabA);
  expect(a!.id).toBe(tabA);
  expect((await tabOf(tabA)).panes?.view).toBe('one');
  // The new one is shown and raised; the first is flat beside it.
  await expect(nameOf(b!.id)).toHaveAttribute('aria-selected', 'true');
  await expect(nameOf(b!.id)).toHaveClass(/\bon\b/);
  await expect(nameOf(a!.id)).toHaveAttribute('aria-selected', 'false');
  await expect(nameOf(a!.id)).not.toHaveClass(/\bon\b/);
  // One shell shown, filling the pane under the strip; the other waits out of sight. The keyboard is in the new one.
  await expect(shownCell()).toHaveCount(1);
  await expect(chrome.locator('.pane.active .term')).toHaveCount(1);
  await expect(shownCell()).toHaveAttribute('data-pane', b!.id);
  await expect(shownCell().locator('.xterm-helper-textarea')).toBeFocused();
  await promptIn(shownTerm());
  // Each its own program, in the same folder.
  expect(b!.sessionId).not.toBe(a!.sessionId);
  const live = await sessions();
  for (const one of [a!, b!]) expect(live.find((session) => session.id === one.sessionId)?.cwd).toBe(work);
  // The strip stands at the top of the pane, as wide as it; the shell under it takes the rest.
  const body = await box(chrome.locator('.pane.active .pane-body'));
  const bar = await box(strip());
  const under = await box(shownCell());
  expect(bar.y - body.y).toBeLessThan(10);
  expect(Math.abs(bar.w - body.w)).toBeLessThan(1);
  expect(under.y).toBeGreaterThanOrEqual(bar.y + bar.h - 1);
  expect(Math.abs(under.y + under.h - (body.y + body.h))).toBeLessThan(1);
  // The names are as wide as each other; the + stands at the end, on their line.
  const [left, right] = [await box(nameOf(a!.id)), await box(nameOf(b!.id))];
  expect(Math.abs(left.w - right.w)).toBeLessThan(1);
  expect(right.x).toBeGreaterThan(left.x + left.w - 1);
  const plus = await box(strip().locator('.shs-add'));
  expect(plus.x).toBeGreaterThan(right.x + right.w);
  expect(Math.abs(plus.y + plus.h / 2 - (right.y + right.h / 2))).toBeLessThan(1);
  expect(Math.abs(bar.x + bar.w - (plus.x + plus.w))).toBeLessThan(12);
  // No key is named anywhere in the strip.
  expect(await strip().innerText()).not.toMatch(/[⌘⌥⌃⇧]/);
  // Each is named as the bar names it: the shell's name; a program in the new shell names its own (not the tab).
  const ownTitle = await titleOf(a!.sessionId);
  expect(ownTitle).not.toBe('');
  await expect(nameOf(a!.id).locator('.shs-title')).toHaveText(ownTitle);
  await expect(nameOf(b!.id).locator('.shs-title')).toHaveText(await titleOf(b!.sessionId));
  await run(`print -n '\\e]0;alpha\\a'`);
  await expect(nameOf(b!.id).locator('.shs-title')).toHaveText('alpha');
  await expect(nameOf(b!.id)).toHaveAttribute('title', 'alpha');
  await expect(chrome.locator('.stage-bar .pane-header .pane-title')).toHaveText('alpha');
  expect((await tabOf(tabA)).title).not.toBe('alpha');
  // The first shell was not told a size while it waited out of sight (the strip took room from the pane it had left).
  await chrome.waitForTimeout(800);
  expect((await sizesTold(ownSession)).length).toBe(toldBefore);
  await shoot('two-shells');
});

test('a press on a name shows its shell with the keyboard, with no motion; what is typed goes to it alone', async () => {
  test.setTimeout(90_000);
  const { chrome } = mozel;
  const [a, b] = await shellsOf(tabA);
  await nameOf(a!.id).click();
  await expect(shownCell()).toHaveAttribute('data-pane', a!.id);
  expect(await moving()).toEqual([]);
  await expect.poll(() => shown(tabA)).toBe(a!.id);
  await expect(nameOf(a!.id)).toHaveAttribute('aria-selected', 'true');
  await expect(shownCell().locator('.xterm-helper-textarea')).toBeFocused();
  // The bar speaks for the shell shown.
  await expect(chrome.locator('.stage-bar .pane-header .pane-title')).toHaveText(await titleOf(a!.sessionId));
  await run('echo only-$((2+3))-a');
  await expect.poll(() => linesIn(shownTerm(), 'only-5-a'), { timeout: 20_000 }).toBe(1);
  await nameOf(b!.id).click();
  await expect(shownCell()).toHaveAttribute('data-pane', b!.id);
  await expect(shownCell().locator('.xterm-helper-textarea')).toBeFocused();
  await expect(chrome.locator('.stage-bar .pane-header .pane-title')).toHaveText('alpha');
  await run('echo only-$((2+4))-b');
  await expect.poll(() => linesIn(shownTerm(), 'only-6-b'), { timeout: 20_000 }).toBe(1);
  expect(await linesIn(shownTerm(), 'only-5-a')).toBe(0);
  await nameOf(a!.id).click();
  await expect(shownCell()).toHaveAttribute('data-pane', a!.id);
  await expect.poll(() => linesIn(shownTerm(), 'only-5-a')).toBe(1);
  expect(await linesIn(shownTerm(), 'only-6-b')).toBe(0);
  // A press on the name shown keeps it, and gives it the keyboard back.
  await chrome.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(shownCell().locator('.xterm-helper-textarea')).not.toBeFocused();
  await nameOf(a!.id).click();
  await expect(shownCell().locator('.xterm-helper-textarea')).toBeFocused();
});

test('a name whose shell printed out of sight has a dot until it is shown; a first prompt and a switch bring none', async () => {
  test.setTimeout(90_000);
  const { chrome } = mozel;
  const [a, b] = await shellsOf(tabA);
  await expect.poll(() => shown(tabA)).toBe(a!.id);
  await expect(shownCell()).toHaveAttribute('data-pane', a!.id);
  await expect(shownCell().locator('.xterm-helper-textarea')).toBeFocused();
  // What it prints right after a line was typed in it is no news, even when it was left at once: the echo of that line,
  // which comes a little later inside tmux, or an answer as quick as this one.
  await run('sleep 0.1; echo quick-$((1+1))');
  await nameOf(b!.id).click();
  await expect(shownCell()).toHaveAttribute('data-pane', b!.id);
  await chrome.waitForTimeout(1000);
  await expect(nameOf(a!.id)).not.toHaveClass(/\bnews\b/);
  await nameOf(a!.id).click();
  await expect(shownCell()).toHaveAttribute('data-pane', a!.id);
  await expect.poll(() => linesIn(shownTerm(), 'quick-2')).toBe(1);
  await expect(shownCell().locator('.xterm-helper-textarea')).toBeFocused();
  // A command at work that prints nothing brings no dot either: inside tmux the cursor's state is sent again a couple of
  // seconds after it began (when Mozel asks tmux who holds the shell), which shows nothing.
  await run('sleep 4');
  await nameOf(b!.id).click();
  await expect(shownCell()).toHaveAttribute('data-pane', b!.id);
  await chrome.waitForTimeout(3200);
  await expect(nameOf(a!.id)).not.toHaveClass(/\bnews\b/);
  await nameOf(a!.id).click();
  await expect(shownCell()).toHaveAttribute('data-pane', a!.id);
  await expect.poll(async () => (await rowsOf(shownTerm())).filter((row) => row.trim() === 'tp>').length, { timeout: 10_000 }).toBeGreaterThan(0);
  await chrome.waitForTimeout(600);
  await expect(shownCell().locator('.xterm-helper-textarea')).toBeFocused();
  await run('sleep 3; echo late-$((3+4))');
  await nameOf(b!.id).click();
  await expect(shownCell()).toHaveAttribute('data-pane', b!.id);
  // Not for what was typed while it was shown, nor for being left.
  await chrome.waitForTimeout(1000);
  await expect(nameOf(a!.id)).not.toHaveClass(/\bnews\b/);
  // Its command prints while it is out of sight: a dot, and a screen reader is told.
  await expect(nameOf(a!.id)).toHaveClass(/\bnews\b/, { timeout: 15_000 });
  await expect(nameOf(a!.id).locator('.shs-dot')).toBeVisible();
  await expect(nameOf(a!.id)).toHaveAttribute('aria-label', `${await titleOf(a!.sessionId)}, new output`);
  await expect(nameOf(b!.id)).not.toHaveClass(/\bnews\b/);
  await shoot('dot-on-hidden');
  // Shown, the dot goes; what it printed is there.
  await nameOf(a!.id).click();
  await expect(nameOf(a!.id)).not.toHaveClass(/\bnews\b/);
  await expect.poll(() => linesIn(shownTerm(), 'late-7')).toBe(1);
  // The strip's +: a third shell, shown, with the keyboard; its first prompt (out of sight of nobody) and the two it left
  // bring no dot.
  await strip().locator('.shs-add').click();
  await expect(names()).toHaveCount(3);
  const c = (await shellsOf(tabA))[2]!;
  await expect(shownCell()).toHaveAttribute('data-pane', c.id);
  await expect(shownCell().locator('.xterm-helper-textarea')).toBeFocused();
  await promptIn(shownTerm());
  await chrome.waitForTimeout(2500);
  await expect(strip().locator('.shs-seg.news')).toHaveCount(0);
  // A fourth, by the + too, then each shown once: a shell shown and left again brings no dot either.
  await strip().locator('.shs-add').click();
  await expect(names()).toHaveCount(4);
  await promptIn(shownTerm());
  for (const one of await shellsOf(tabA)) {
    await nameOf(one.id).click();
    await expect(shownCell()).toHaveAttribute('data-pane', one.id);
  }
  await chrome.waitForTimeout(2000);
  await expect(strip().locator('.shs-seg.news')).toHaveCount(0);
  await shoot('four-shells');
});

test('from the keyboard: the names are one stop in the tab order, the arrows go from name to name, Return shows with no motion, Delete closes (asking while a program runs)', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  const four = await shellsOf(tabA);
  // The second runs a program; the first is shown.
  await nameOf(four[1]!.id).click();
  await expect(shownCell()).toHaveAttribute('data-pane', four[1]!.id);
  await expect(shownCell().locator('.xterm-helper-textarea')).toBeFocused();
  const submitted = (await sessions()).find((one) => one.id === four[1]!.sessionId)?.lastSubmitAt ?? 0;
  await run('sleep 300');
  // The program is at work (the shell gave it the terminal) before its shell is asked to close.
  await expect.poll(async () => (await sessions()).find((one) => one.id === four[1]!.sessionId)?.lastSubmitAt ?? 0).toBeGreaterThan(submitted);
  await chrome.waitForTimeout(500);
  await nameOf(four[0]!.id).click();
  await expect.poll(() => shown(tabA)).toBe(four[0]!.id);
  await expect(shownCell().locator('.xterm-helper-textarea')).toBeFocused();
  // The names are one stop in the tab order, on the name shown, before the + (inside a terminal Tab is the shell's own).
  await strip().locator('.shs-add').focus();
  await chrome.keyboard.press('Shift+Tab');
  expect(await keyboardOn()).toBe(four[0]!.id);
  await chrome.keyboard.press('Tab');
  await expect(strip().locator('.shs-add')).toBeFocused();
  await chrome.keyboard.press('Shift+Tab');
  expect(await keyboardOn()).toBe(four[0]!.id);
  // The arrows go from name to name (round at the ends); nothing is shown by them alone.
  await chrome.keyboard.press('ArrowRight');
  expect(await keyboardOn()).toBe(four[1]!.id);
  await chrome.keyboard.press('ArrowLeft');
  await chrome.keyboard.press('ArrowLeft');
  expect(await keyboardOn()).toBe(four[3]!.id);
  await chrome.keyboard.press('Home');
  expect(await keyboardOn()).toBe(four[0]!.id);
  await chrome.keyboard.press('End');
  expect(await keyboardOn()).toBe(four[3]!.id);
  expect(await shown(tabA)).toBe(four[0]!.id);
  // A redraw while the keyboard is in the strip leaves it there.
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  await chrome.waitForTimeout(400);
  expect(await keyboardOn()).toBe(four[3]!.id);
  // Return shows it, at once, and the keyboard goes into the shell.
  await chrome.keyboard.press('Enter');
  await expect(shownCell()).toHaveAttribute('data-pane', four[3]!.id);
  expect(await moving()).toEqual([]);
  await expect(shownCell().locator('.xterm-helper-textarea')).toBeFocused();
  // Delete on the name of the shell at work asks first; Cancel keeps it.
  await strip().locator('.shs-add').focus();
  await chrome.keyboard.press('Shift+Tab');
  expect(await keyboardOn()).toBe(four[3]!.id);
  await chrome.keyboard.press('Home');
  await chrome.keyboard.press('ArrowRight');
  expect(await keyboardOn()).toBe(four[1]!.id);
  await chrome.keyboard.press('Delete');
  // The question comes once main has asked the system what runs in the shell (`ps`, slow on a loaded machine).
  await expect(question(mozel)).toContainText('Close this shell?', { timeout: 30_000 });
  await expect(question(mozel)).toContainText('sleep 300');
  await answer(mozel, 'Cancel');
  await expect(question(mozel)).toHaveCount(0);
  await expect(names()).toHaveCount(4);
  // Close Shell ends it; the strip keeps the keyboard, on the name shown.
  await nameOf(four[1]!.id).focus();
  await chrome.keyboard.press('Delete');
  await expect(question(mozel)).toContainText('Close this shell?');
  await answer(mozel, 'Close Shell');
  await expect(names()).toHaveCount(3);
  await expect.poll(async () => (await sessions()).find((one) => one.id === four[1]!.sessionId)?.status ?? 'gone').not.toBe('running');
  await expect.poll(keyboardOn).toBe(four[3]!.id);
  // A shell at its prompt closes at once, by its × under the pointer (the shell shown stays shown).
  await nameOf(four[2]!.id).hover();
  await expect(nameOf(four[2]!.id).locator('.shs-close')).toBeVisible();
  await expect(nameOf(four[0]!.id).locator('.shs-close')).toBeHidden();
  await nameOf(four[2]!.id).locator('.shs-close').click();
  await expect(question(mozel)).toHaveCount(0);
  await expect(names()).toHaveCount(2);
  expect((await shellsOf(tabA)).map((one) => one.id)).toEqual([four[0]!.id, four[3]!.id]);
  expect(await shown(tabA)).toBe(four[3]!.id);
});

test('New Shell in Tab, Show Next Shell and Show Previous Shell go round the strip, the bar naming the shell shown, with no motion', async () => {
  test.setTimeout(90_000);
  const { chrome } = mozel;
  await menuCommand(mozel, 'New Shell in Tab');
  await expect(names()).toHaveCount(3);
  await promptIn(shownTerm());
  const three = await shellsOf(tabA);
  expect(await shown(tabA)).toBe(three[2]!.id);
  await menuCommand(mozel, 'Show Next Shell');
  await expect(shownCell()).toHaveAttribute('data-pane', three[0]!.id);
  expect(await moving()).toEqual([]);
  await expect(nameOf(three[0]!.id)).toHaveAttribute('aria-selected', 'true');
  await expect(shownCell().locator('.xterm-helper-textarea')).toBeFocused();
  await expect(chrome.locator('.stage-bar .pane-header .pane-title')).toHaveText(await titleOf(three[0]!.sessionId));
  await menuCommand(mozel, 'Show Next Shell');
  await expect(shownCell()).toHaveAttribute('data-pane', three[1]!.id);
  await menuCommand(mozel, 'Show Previous Shell');
  await menuCommand(mozel, 'Show Previous Shell');
  await expect(shownCell()).toHaveAttribute('data-pane', three[2]!.id);
  expect(await moving()).toEqual([]);
});

test('the strip’s menu shows the shells side by side or stacked and one at a time again, the strip staying, a name giving its pane the keyboard; Split Terminal Right lays them side by side', async () => {
  test.setTimeout(90_000);
  const { chrome } = mozel;
  const three = await shellsOf(tabA);
  await keepMenus();
  // On the strip's empty part: New Shell and the three ways, One at a Time checked.
  const plus = await box(strip().locator('.shs-add'));
  await chrome.mouse.click(plus.x - 3, plus.y + plus.h / 2, { button: 'right' });
  await expect.poll(async () => (await menuItems()).map((item) => item.label)).toEqual(['New Shell', '', 'Show One at a Time', 'Show Side by Side', 'Show Stacked']);
  expect((await menuItems()).find((item) => item.label === 'Show One at a Time')?.checked).toBe(true);
  // On a name: its Close Shell as well.
  await keepMenus();
  await nameOf(three[0]!.id).click({ button: 'right' });
  await expect.poll(async () => (await menuItems()).map((item) => item.label)).toContain('Close Shell');
  await pressMenu('Show Side by Side');
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(3);
  // The strip stays over the cells, a name for each; the one with the keyboard raised. A press on another gives its pane
  // the keyboard and raises it; no pane is hidden.
  await expect(names()).toHaveCount(3);
  const focusNow = (await tabOf(tabA)).panes!.focus;
  await expect(nameOf(focusNow)).toHaveClass(/\bon\b/);
  const other = three.find((one) => one.id !== focusNow)!;
  await nameOf(other.id).click();
  await expect(chrome.locator(`.pane.active .tp-cell[data-pane="${other.id}"] .xterm-helper-textarea`)).toBeFocused();
  await expect(nameOf(other.id)).toHaveClass(/\bon\b/);
  await expect(nameOf(focusNow)).not.toHaveClass(/\bon\b/);
  await expect(chrome.locator(`.pane.active .tp-cell[data-pane="${other.id}"]`)).toHaveClass(/\bfocus\b/);
  await expect.poll(async () => (await tabOf(tabA)).panes?.focus).toBe(other.id);
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(3);
  // The strip lies over the cells, not over the first one alone.
  const over = await box(strip());
  const row = await box(chrome.locator('.pane.active .tp-body'));
  expect(Math.abs(over.w - row.w)).toBeLessThan(1);
  expect(row.y).toBeGreaterThanOrEqual(over.y + over.h - 1);
  const cells = await Promise.all(three.map((one) => box(chrome.locator(`.pane.active .tp-cell[data-pane="${one.id}"]`))));
  for (let n = 1; n < cells.length; n += 1) {
    expect(cells[n]!.x).toBeGreaterThan(cells[n - 1]!.x + cells[n - 1]!.w - 1);
    expect(Math.abs(cells[n]!.y - cells[0]!.y)).toBeLessThan(1);
    // The same share each (a divider's 7 px come off one side of each split).
    expect(Math.abs(cells[n]!.w - cells[0]!.w)).toBeLessThan(5);
  }
  // The terminal's own menu has the ways too.
  await keepMenus();
  await chrome.locator(`.pane.active .tp-cell[data-pane="${three[1]!.id}"] .xterm-screen`).click({ button: 'right' });
  await expect.poll(async () => (await menuItems()).map((item) => item.label)).toEqual(expect.arrayContaining(['New Shell', 'Close Pane', 'Show One at a Time', 'Show Side by Side', 'Show Stacked']));
  expect((await menuItems()).find((item) => item.label === 'Show Side by Side')?.checked).toBe(true);
  await pressMenu('Show Stacked');
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(3);
  const stacked = await Promise.all(three.map((one) => box(chrome.locator(`.pane.active .tp-cell[data-pane="${one.id}"]`))));
  for (let n = 1; n < stacked.length; n += 1) expect(stacked[n]!.y).toBeGreaterThan(stacked[n - 1]!.y + stacked[n - 1]!.h - 1);
  await keepMenus();
  await chrome.locator(`.pane.active .tp-cell[data-pane="${three[0]!.id}"] .xterm-screen`).click({ button: 'right' });
  await expect.poll(async () => (await menuItems()).map((item) => item.label)).toContain('Show One at a Time');
  await pressMenu('Show One at a Time');
  await expect(names()).toHaveCount(3);
  await expect(shownCell()).toHaveCount(1);
  await showMenus();
  // Split Terminal Right asks for a split by name: the tab shows its shells side by side from then on.
  await menuCommand(mozel, 'Split Terminal Right');
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(4);
  expect((await tabOf(tabA)).panes?.view).toBeUndefined();
  // The strip stays, a name more, the new pane's raised.
  await expect(names()).toHaveCount(4);
  await expect(nameOf((await tabOf(tabA)).panes!.focus)).toHaveClass(/\bon\b/);
  await promptIn(chrome.locator(`.pane.active .tp-cell[data-pane="${(await tabOf(tabA)).panes!.focus}"] .term`));
  await shoot('split-right');
  // The + of a tab laid out side by side adds a pane beside the one with the keyboard, not a shell out of sight.
  await strip().locator('.shs-add').click();
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(5);
  await expect(names()).toHaveCount(5);
  expect((await tabOf(tabA)).panes?.view).toBeUndefined();
  const added = (await tabOf(tabA)).panes!.focus;
  await promptIn(chrome.locator(`.pane.active .tp-cell[data-pane="${added}"] .term`));
  await chrome.waitForTimeout(2000);
  expect(((await bridge('term:pane-close', { itemId: tabA, paneId: added })) as { closed: boolean }).closed).toBe(true);
  await expect(names()).toHaveCount(4);
  // Back to one at a time, the new one shown, from the terminal's menu; then three again.
  await bridge('term:shells-view', { itemId: tabA, view: 'one' });
  await expect(names()).toHaveCount(4);
  const extra = (await tabOf(tabA)).panes!.focus;
  await promptIn(shownTerm());
  await chrome.waitForTimeout(2000);
  expect(((await bridge('term:pane-close', { itemId: tabA, paneId: extra })) as { closed: boolean }).closed).toBe(true);
  await expect(names()).toHaveCount(3);
});

test('a name dragged along the strip takes its new place; the shell shown stays shown', async () => {
  test.setTimeout(60_000);
  const { chrome } = mozel;
  const before = await shellsOf(tabA);
  const showing = await shown(tabA);
  const [first, last] = [await box(nameOf(before[0]!.id)), await box(nameOf(before[2]!.id))];
  // Settled: nothing in the strip is redrawn under the press.
  await chrome.waitForTimeout(500);
  await chrome.mouse.move(first.x + first.w / 2, first.y + first.h / 2);
  await chrome.mouse.down();
  await chrome.mouse.move(first.x + first.w / 2 + 20, first.y + first.h / 2, { steps: 4 });
  await chrome.mouse.move(last.x + last.w * 0.8, last.y + last.h / 2, { steps: 12 });
  await chrome.mouse.up();
  await expect.poll(async () => (await shellsOf(tabA)).map((one) => one.id)).toEqual([before[1]!.id, before[2]!.id, before[0]!.id]);
  expect(await shown(tabA)).toBe(showing);
  await expect.poll(() => strip().locator('.shs-seg').evaluateAll((els) => els.map((el) => el.getAttribute('data-pane')))).toEqual([before[1]!.id, before[2]!.id, before[0]!.id]);
});

test('the names keep 4.5 to 1 on the glass by night and by day, on every share of it, and on the flat colour', async () => {
  test.setTimeout(240_000);
  const { chrome } = mozel;
  const lowest: Record<string, WordsOnGlass> = {};
  const settle = async (): Promise<void> => {
    // Colours ease for a moment after a change: read once the names and the glass stand still.
    let last = '';
    await expect
      .poll(async () => {
        const now = await chrome.evaluate(() => [...document.querySelectorAll('.pane.active .shs-title')].map((el) => getComputedStyle(el).color).join() + getComputedStyle(document.documentElement).getPropertyValue('--mat-see') + document.documentElement.dataset['material']);
        const still = now === last;
        last = now;
        return still;
      }, { intervals: [350] })
      .toBe(true);
  };
  await chrome.mouse.move(4, 860);
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme, contrast: 'no-preference' });
    await bridge('settings:set', { theme: scheme });
    const cases: Array<[number, readonly string[]]> = [[DEFAULT_MATERIAL.through, BEHIND_GROUNDS[scheme]], [THROUGH_MAX, BEHIND_GROUNDS[scheme]], [THROUGH_MIN, ['#ffffff', '#000000']]];
    for (const [through, grounds] of cases) {
      await bridge('settings:set', { material: { through } });
      await settle();
      lowest[`${scheme} at ${through} %`] = await wordsOnGlass(chrome, '.pane.active .shs', grounds);
    }
    // The flat colour: no glass where the system asks for more contrast.
    await chrome.emulateMedia({ colorScheme: scheme, contrast: 'more' });
    await expect.poll(() => chrome.evaluate(() => document.documentElement.dataset['material'] ?? null)).toBeNull();
    await settle();
    lowest[`${scheme} flat`] = await wordsOnGlass(chrome, '.pane.active .shs', BEHIND_GROUNDS[scheme]);
    await chrome.emulateMedia({ colorScheme: scheme, contrast: 'no-preference' });
  }
  await chrome.emulateMedia({ colorScheme: 'light', contrast: null });
  await bridge('settings:set', { theme: 'system', material: { through: DEFAULT_MATERIAL.through } });
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  // Every name was read in every case (three shells).
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThanOrEqual(3);
});

test('after a restart the tab shows its shells one at a time again, in their order, the same one shown; a tab kept side by side stays so', async () => {
  test.setTimeout(180_000);
  const { chrome } = mozel;
  // A second tab, split side by side: kept as it was.
  tabSplit = ((await bridge('item:create', { kind: 'terminal', cwd: work })) as { itemId: string }).itemId;
  await bridge('item:activate', { itemId: tabSplit });
  await promptIn(chrome.locator('.pane.active .term'));
  await menuCommand(mozel, 'Split Terminal Right');
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(2);
  const splitBefore = await tabOf(tabSplit);
  await bridge('item:activate', { itemId: tabA });
  const order = (await shellsOf(tabA)).map((one) => one.id);
  await nameOf(order[1]!).click();
  await expect.poll(() => shown(tabA)).toBe(order[1]);

  await mozel.close();
  await launch();
  const again = await tabOf(tabA);
  expect(again.panes?.view).toBe('one');
  expect((await shellsOf(tabA)).map((one) => one.id)).toEqual(order);
  expect(again.panes?.focus).toBe(order[1]);
  // A live shell in each, in its folder.
  const live = await sessions();
  for (const one of await shellsOf(tabA)) expect(live.find((session) => session.id === one.sessionId)?.cwd).toBe(work);
  await bridge('item:activate', { itemId: tabA });
  await expect(names()).toHaveCount(3);
  await expect(nameOf(order[1]!)).toHaveAttribute('aria-selected', 'true');
  await expect(shownCell()).toHaveAttribute('data-pane', order[1]!);
  await promptIn(shownTerm());
  // The hidden shells' first prompts after the start bring no dot.
  await mozel.chrome.waitForTimeout(3000);
  await expect(strip().locator('.shs-seg.news')).toHaveCount(0);
  // The tab kept side by side (as an older profile keeps a tab of two shells, with no way of showing on disk) comes back
  // side by side, under the strip: a name for each, the one with the keyboard raised.
  const splitAgain = await tabOf(tabSplit);
  expect(splitAgain.panes?.view).toBeUndefined();
  expect(JSON.stringify(splitAgain.panes?.root)).toBe(JSON.stringify(splitBefore.panes?.root));
  await bridge('item:activate', { itemId: tabSplit });
  await expect(mozel.chrome.locator('.pane.active .tp-cell')).toHaveCount(2);
  await expect(names()).toHaveCount(2);
  await expect(nameOf(splitAgain.panes!.focus)).toHaveClass(/\bon\b/);
  for (const one of await shellsOf(tabSplit)) await promptIn(mozel.chrome.locator(`.pane.active .tp-cell[data-pane="${one.id}"] .term`));
  await shoot('restored-side-by-side');
});

test('in a short pane the strip costs the terminal a row at most', async () => {
  test.setTimeout(90_000);
  const { chrome } = mozel;
  // A grid of four in a low window: the tab of one shell in a quarter of the stage.
  const fill = await Promise.all([0, 1, 2].map(async () => ((await bridge('item:create', { kind: 'terminal', cwd: work })) as { itemId: string }).itemId));
  const single = fill[0]!;
  await windowSize(1200, 560);
  await bridge('layout:set', { kind: 'grid', itemIds: [single, tabA, fill[1]!, fill[2]!] });
  await bridge('item:activate', { itemId: single });
  await expect(names()).toHaveCount(1);
  await promptIn(chrome.locator('.pane.active .term'));
  await chrome.waitForTimeout(1500);
  const read = () =>
    chrome.evaluate(() => {
      const pane = document.querySelector<HTMLElement>('.pane.active .pane-body')!;
      const term = pane.querySelector<HTMLElement>('.term')!;
      const rows = pane.querySelectorAll('.xterm-rows > div').length;
      const row = pane.querySelector<HTMLElement>('.xterm-rows > div')!.getBoundingClientRect().height;
      const strip = pane.querySelector<HTMLElement>('.shs')!.getBoundingClientRect().height;
      const style = getComputedStyle(term);
      return { body: pane.clientHeight, rows, row, strip, padding: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) };
    });
  const now = await read();
  // The rows the same pane would hold with no strip and the terminal's older margins (10 px above and below).
  const before = Math.floor((now.body - 20) / now.row);
  console.log(`short pane ${JSON.stringify({ ...now, before })}`);
  expect(now.strip).toBeLessThanOrEqual(28);
  expect(now.rows).toBeGreaterThanOrEqual(before - 1);
  await shoot('short-pane');
  await bridge('layout:set', { kind: 'single', itemIds: [tabA] });
  for (const id of fill) await bridge('item:close', { itemId: id });
  await windowSize(1440, 900);
});

test('pictures: four shells after a restart, and the narrowest pane of three columns (four shells, and one)', async () => {
  test.skip(!SHOTS, 'pictures only when MOZEL_SHOTS names a folder');
  test.setTimeout(180_000);
  const { chrome } = mozel;
  await bridge('item:activate', { itemId: tabA });
  await addShell(tabA);
  await expect(names()).toHaveCount(4);
  await promptIn(shownTerm());
  await shoot('four-shells-restored');
  // The narrowest pane of three columns: the tab with four shells in it, at a quarter of the stage.
  const other = ((await bridge('item:create', { kind: 'terminal', cwd: work })) as { itemId: string }).itemId;
  await bridge('layout:set', { kind: 'columns', itemIds: [tabA, tabSplit] });
  await bridge('layout:insert', { pane: 0, itemId: other, zone: 'right' });
  await bridge('item:activate', { itemId: tabA });
  await chrome.waitForTimeout(1200);
  const narrow = await box(chrome.locator('.pane.active'));
  console.log(`narrowest pane ${Math.round(narrow.w)} px, names ${JSON.stringify(await strip().locator('.shs-seg').evaluateAll((els) => els.map((el) => [Math.round(el.getBoundingClientRect().width), (el.querySelector('.shs-title') as HTMLElement).scrollWidth > (el.querySelector('.shs-title') as HTMLElement).clientWidth])))}`);
  await shoot('narrow-three-columns');
  // The tab of one shell beside it, in front.
  await bridge('item:activate', { itemId: other });
  await chrome.waitForTimeout(800);
  await shoot('narrow-one-shell');
  await bridge('layout:set', { kind: 'single', itemIds: [tabA] });
  await bridge('item:close', { itemId: other });
});
