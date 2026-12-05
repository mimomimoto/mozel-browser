// A terminal tab's own panes: View › Shells splits the terminal in front right or down, each pane its own program in
// the same folder; the keyboard is in one pane at a time; a divider dragged tells each program one size, when it is let
// go; a pane with a program at work asks before it closes; a restart brings the panes back, each with its session where
// sessions persist (tmux, the default) and a fresh shell where not. And "Command finished": only for a command of twenty seconds or more (shortened here) that
// ended while its terminal was out of sight.
//
// The shells are zsh with a profile of the test's own (ZDOTDIR): a short prompt, and a trap that writes each size the
// shell is told (SIGWINCH) into a file named after its pid (inside tmux, the pane's shell). tmux runs on a server of the test's own (TMUX_TMPDIR).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
import { answer, launchMozel, menuCommand, question, type App } from './helpers.ts';
import type { PtySessionInfo, TerminalItem } from '../src/shared/ipc.ts';

let mozel: App;
let base = '';
let work = '';
let profile = '';
let winch = '';
let env: Record<string, string> = {};
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
/** The tab split in the first tests (Keep sessions on, the default: tmux), and the one made with it off. */
let tabA = '';
let tabB = '';

type Snap = { items: Record<string, TerminalItem | { kind: string; id: string }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const tabOf = async (itemId: string): Promise<TerminalItem> => ((await bridge('state:get')) as Snap).items[itemId] as TerminalItem;
const panesOf = async (itemId: string): Promise<Array<{ id: string; sessionId: string; cwd: string; tmuxName: string | null }>> => {
  const item = await tabOf(itemId);
  const own = { id: item.id, sessionId: item.sessionId, cwd: item.cwd, tmuxName: item.tmuxName };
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
const sessions = () => bridge('term:list') as Promise<PtySessionInfo[]>;
const cell = (paneId: string): Locator => mozel.chrome.locator(`.pane.active .tp-cell[data-pane="${paneId}"]`);
const rowsOf = (scope: Locator): Promise<string[]> => scope.locator('.xterm-rows > div').allInnerTexts();
/** The lines a pane shows that are exactly `line` (an echo's output, not the line typed, which follows the prompt). */
const linesIn = async (scope: Locator, line: string): Promise<number> => (await rowsOf(scope)).filter((row) => row.trim() === line).length;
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
/** Typed into the pane that has the keyboard, then Return. */
const run = async (line: string): Promise<void> => {
  await mozel.chrome.keyboard.type(line);
  await mozel.chrome.keyboard.press('Enter');
};
const box = (locator: Locator) => locator.evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
});
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-light.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await bridge('settings:set', { theme: 'dark' });
  await mozel.chrome.waitForTimeout(500);
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-dark.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await mozel.chrome.waitForTimeout(400);
};
const launch = async (): Promise<void> => {
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'], env });
};
/** The test's own tmux server, as Mozel's code reaches it (the same socket name, in the test's folder). */
const tmux = (...args: string[]): string => execFileSync('/opt/homebrew/bin/tmux', ['-L', 'mozel', ...args], { env: { ...process.env, TMUX_TMPDIR: env['TMUX_TMPDIR']! }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-tp-')));
  work = path.join(base, 'work');
  profile = path.join(base, 'profile');
  winch = path.join(base, 'winch');
  const zdot = path.join(base, 'zdot');
  for (const dir of [work, winch, zdot, path.join(base, 'tmux')]) mkdirSync(dir, { recursive: true });
  // A short prompt, no history, and every size the shell is told written down by pid.
  writeFileSync(path.join(zdot, '.zshrc'), ['PROMPT="tp> "', 'RPROMPT=""', 'unset HISTFILE', 'TRAPWINCH() { print -r -- "$COLUMNS $LINES" >> "$TP_WINCH/$$" }', ''].join('\n'));
  env = { ZDOTDIR: zdot, SHELL: '/bin/zsh', TP_WINCH: winch, TMUX_TMPDIR: path.join(base, 'tmux'), MOZEL_COMMAND_NOTICE_MS: '3000' };
  await launch();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  // The test's tmux server goes with it.
  try {
    tmux('kill-server');
  } catch {
    /* none was started */
  }
  expect(errors, errors.join('\n')).toEqual([]);
});

test('Split Terminal Right and Down make more terminals in the one tab, each its own program in the same folder', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  tabA = ((await bridge('item:create', { kind: 'terminal', cwd: work })) as { itemId: string }).itemId;
  await bridge('item:activate', { itemId: tabA });
  const own = chrome.locator('.pane.active .term');
  await expect.poll(async () => (await rowsOf(own)).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
  const tabsBefore = Object.values(((await bridge('state:get')) as Snap).items).filter((item) => item.kind === 'terminal').length;
  // What the shell was told before the split (its first fit, or none).
  await chrome.waitForTimeout(800);
  const toldBefore = (await sizesTold((await tabOf(tabA)).sessionId)).length;

  await menuCommand(mozel, 'Split Terminal Right');
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(2);
  const [a, b] = await panesOf(tabA);
  expect(a!.id).toBe(tabA);
  // A new pane, not a new tab; its own program, in the folder of the one it was split from.
  expect(Object.values(((await bridge('state:get')) as Snap).items).filter((item) => item.kind === 'terminal').length).toBe(tabsBefore);
  expect(b!.sessionId).not.toBe(a!.sessionId);
  const live = await sessions();
  for (const one of [a!, b!]) expect(live.find((session) => session.id === one.sessionId)?.cwd).toBe(work);
  // The new pane stands on the right and has the keyboard.
  const [left, right] = [await box(cell(a!.id)), await box(cell(b!.id))];
  expect(right.x).toBeGreaterThan(left.x + left.w - 1);
  expect(Math.abs(right.y - left.y)).toBeLessThan(1);
  await expect(cell(b!.id)).toHaveClass(/\bfocus\b/);
  await expect(cell(b!.id).locator('.xterm-helper-textarea')).toBeFocused();
  await expect.poll(async () => (await rowsOf(cell(b!.id))).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
  // Each program is told its size once at most: the left one its half, the new one (started at a half of the left's
  // size) its fit if that was not it already. Never a size of a pane on its way, never 2 × 1.
  await chrome.waitForTimeout(1200);
  expect((await sizesTold(a!.sessionId)).length - toldBefore).toBe(1);
  const toldNew = await sizesTold(b!.sessionId);
  expect(toldNew.length).toBeLessThanOrEqual(1);
  const bInfo = (await sessions()).find((session) => session.id === b!.sessionId)!;
  if (toldNew.length === 1) expect(toldNew[0]).toBe(`${bInfo.cols} ${bInfo.rows}`);
  expect(bInfo.cols).toBeGreaterThan(20);

  // Typing goes to the pane with the keyboard, and only there.
  await run('echo typed-in-$((40+2))-b');
  await expect.poll(() => linesIn(cell(b!.id), 'typed-in-42-b'), { timeout: 20_000 }).toBe(1);
  expect(await linesIn(cell(a!.id), 'typed-in-42-b')).toBe(0);
  // A press on the other pane gives it the keyboard; its tab says so.
  await cell(a!.id).locator('.xterm-screen').click();
  await expect(cell(a!.id).locator('.xterm-helper-textarea')).toBeFocused();
  await expect.poll(async () => (await tabOf(tabA)).panes?.focus).toBe(a!.id);
  await expect(cell(a!.id)).toHaveClass(/\bfocus\b/);
  await run('echo typed-in-$((40+2))-a');
  await expect.poll(() => linesIn(cell(a!.id), 'typed-in-42-a'), { timeout: 20_000 }).toBe(1);
  expect(await linesIn(cell(b!.id), 'typed-in-42-a')).toBe(0);

  // Down from the right pane: it is split, the left keeps its whole height.
  await cell(b!.id).locator('.xterm-screen').click();
  await expect.poll(async () => (await tabOf(tabA)).panes?.focus).toBe(b!.id);
  await menuCommand(mozel, 'Split Terminal Down');
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(3);
  const c = (await panesOf(tabA))[2]!;
  const [top, under, whole] = [await box(cell(b!.id)), await box(cell(c.id)), await box(cell(a!.id))];
  expect(under.y).toBeGreaterThan(top.y + top.h - 1);
  expect(Math.abs(under.x - top.x)).toBeLessThan(1);
  expect(whole.h).toBeGreaterThan(top.h + under.h);
  await expect(cell(c.id).locator('.xterm-helper-textarea')).toBeFocused();
  expect((await sessions()).find((session) => session.id === c.sessionId)?.cwd).toBe(work);
  // The keyboard walks the panes from the menu, round the tab.
  await menuCommand(mozel, 'Show Next Shell');
  await expect.poll(async () => (await tabOf(tabA)).panes?.focus).toBe(a!.id);
  await expect(cell(a!.id).locator('.xterm-helper-textarea')).toBeFocused();
  await menuCommand(mozel, 'Show Previous Shell');
  await expect.poll(async () => (await tabOf(tabA)).panes?.focus).toBe(c.id);
  await expect(cell(c.id).locator('.xterm-helper-textarea')).toBeFocused();
  for (const one of [a!, b!, c]) await expect.poll(async () => (await rowsOf(cell(one.id))).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
  await shoot('panes-three');
});

test('a divider dragged moves both sides at once; each program is told its new size once, when it is let go', async () => {
  test.setTimeout(90_000);
  const { chrome } = mozel;
  const [a, b, c] = await panesOf(tabA);
  // Every shell has said its size once at start or so; what counts is what the drag adds.
  await chrome.waitForTimeout(800);
  const before = await Promise.all([a!, b!, c!].map((one) => sizesTold(one.sessionId)));
  const colsBefore = await Promise.all([a!, b!, c!].map(async (one) => (await sessions()).find((session) => session.id === one.sessionId)!.cols));
  const divider = chrome.locator('.pane.active .tp-body > .tp-split > .tp-divider');
  const handle = await box(divider);
  const leftBefore = await box(cell(a!.id));
  const x0 = handle.x + handle.w / 2;
  const y0 = handle.y + handle.h / 2;
  // Nothing else lies where the drag begins.
  expect(await chrome.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.classList.contains('tp-divider') ?? false, [x0, y0])).toBe(true);
  await chrome.mouse.move(x0, y0);
  await chrome.mouse.down();
  for (let step = 1; step <= 12; step += 1) {
    await chrome.mouse.move(x0 - step * 12, y0);
    await chrome.waitForTimeout(30);
  }
  // Half way: the cells have moved, no program has been told anything yet.
  const leftDuring = await box(cell(a!.id));
  expect(leftDuring.w).toBeLessThan(leftBefore.w - 100);
  await chrome.waitForTimeout(300);
  expect(await Promise.all([a!, b!, c!].map((one) => sizesTold(one.sessionId)))).toEqual(before);
  await chrome.mouse.up();
  // Let go: each told once, and the tab keeps the ratio.
  await expect.poll(async () => (await Promise.all([a!, b!, c!].map((one) => sizesTold(one.sessionId)))).map((told, index) => told.length - before[index]!.length), { timeout: 10_000 }).toEqual([1, 1, 1]);
  await chrome.waitForTimeout(1200);
  expect((await Promise.all([a!, b!, c!].map((one) => sizesTold(one.sessionId)))).map((told, index) => told.length - before[index]!.length)).toEqual([1, 1, 1]);
  const colsAfter = await Promise.all([a!, b!, c!].map(async (one) => (await sessions()).find((session) => session.id === one.sessionId)!.cols));
  expect(colsAfter[0]).toBeLessThan(colsBefore[0]!);
  expect(colsAfter[1]).toBeGreaterThan(colsBefore[1]!);
  expect(colsAfter[2]).toBe(colsAfter[1]);
  const root = (await tabOf(tabA)).panes!.root as { kind: string; ratio: number };
  expect(root.ratio).toBeLessThan(0.45);
});

test('the terminal’s own menu splits and closes the pane it was opened on', async () => {
  test.setTimeout(90_000);
  const { chrome } = mozel;
  // Native menus cannot be pressed from here: main keeps the menu it built instead of showing it (as shell.spec.ts does).
  await mozel.app.evaluate(({ Menu }) => {
    const menus = Menu.prototype as unknown as { popup: (this: Electron.Menu) => void };
    const g = globalThis as unknown as { __popup?: unknown; __menu?: Electron.Menu };
    g.__popup ??= menus.popup;
    menus.popup = function (this: Electron.Menu) {
      g.__menu = this;
    };
  });
  const labels = () => mozel.app.evaluate(() => ((globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items ?? []).map((item) => item.label));
  const press = (label: string) =>
    mozel.app.evaluate((_, wanted) => {
      const item = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((one) => one.label === wanted);
      if (!item) throw new Error(`no menu entry ${wanted}`);
      (item as unknown as { click: () => void }).click();
    }, label);
  const [a, b, c] = await panesOf(tabA);
  // The keyboard is in another pane than the one the menu is opened on.
  expect((await tabOf(tabA)).panes?.focus).not.toBe(a!.id);
  await mozel.app.evaluate(() => void ((globalThis as unknown as { __menu?: unknown }).__menu = undefined));
  await cell(a!.id).locator('.xterm-screen').click({ button: 'right' });
  await expect.poll(labels).toEqual(expect.arrayContaining(['Split Right', 'Split Down', 'Close Pane']));
  await press('Split Down');
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(4);
  const after = await panesOf(tabA);
  expect(after.map((one) => one.id)).toEqual([a!.id, after[1]!.id, b!.id, c!.id]);
  const made = after[1]!;
  const [upper, lower] = [await box(cell(a!.id)), await box(cell(made.id))];
  expect(lower.y).toBeGreaterThan(upper.y + upper.h - 1);
  expect(Math.abs(lower.x - upper.x)).toBeLessThan(1);
  await expect.poll(async () => (await rowsOf(cell(made.id))).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
  await chrome.waitForTimeout(2500);
  // Its menu again, on the new pane: Close Pane closes it (its shell waits at its prompt: no question).
  await mozel.app.evaluate(() => void ((globalThis as unknown as { __menu?: unknown }).__menu = undefined));
  await cell(made.id).locator('.xterm-screen').click({ button: 'right' });
  await expect.poll(labels).toEqual(expect.arrayContaining(['Close Pane']));
  await press('Close Pane');
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(3);
  await expect(question(mozel)).toHaveCount(0);
  expect((await panesOf(tabA)).map((one) => one.id)).toEqual([a!.id, b!.id, c!.id]);
  await mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __popup?: unknown };
    if (g.__popup) (Menu.prototype as unknown as { popup: unknown }).popup = g.__popup;
  });
});

test('a pane closes with its program; one at work is asked about first, and Cancel keeps it', async () => {
  test.setTimeout(90_000);
  const { chrome } = mozel;
  const [a, b, c] = await panesOf(tabA);
  await cell(c!.id).locator('.xterm-screen').click();
  await expect(cell(c!.id).locator('.xterm-helper-textarea')).toBeFocused();
  await run('sleep 300');
  // The program is at work (the shell gave it the terminal) before the pane is asked to close.
  await expect.poll(async () => (await sessions()).find((one) => one.id === c!.sessionId)?.lastSubmitAt ?? 0).toBeGreaterThan(0);
  await chrome.waitForTimeout(500);
  await menuCommand(mozel, 'Close Shell');
  await expect(question(mozel)).toContainText('Close this pane?');
  await expect(question(mozel)).toContainText('sleep 300');
  await answer(mozel, 'Cancel');
  await expect(question(mozel)).toHaveCount(0);
  expect((await panesOf(tabA)).length).toBe(3);
  await menuCommand(mozel, 'Close Shell');
  await expect(question(mozel)).toContainText('Close this pane?');
  await answer(mozel, 'Close Pane');
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(2);
  expect((await panesOf(tabA)).map((one) => one.id)).toEqual([a!.id, b!.id]);
  // Its program ended with it, and the pane that took its room has the keyboard.
  await expect.poll(async () => (await sessions()).find((one) => one.id === c!.sessionId)?.status ?? 'gone').not.toBe('running');
  await expect.poll(async () => (await tabOf(tabA)).panes?.focus).toBe(b!.id);
  await expect(cell(b!.id).locator('.xterm-helper-textarea')).toBeFocused();
  // A pane whose shell waits at its prompt closes without a word.
  await bridge('term:split', { itemId: tabA, paneId: b!.id, side: 'down' });
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(3);
  const d = (await panesOf(tabA))[2]!;
  await expect.poll(async () => (await rowsOf(cell(d.id))).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
  await chrome.waitForTimeout(2500);
  expect(((await bridge('term:pane-close', { itemId: tabA, paneId: d.id })) as { closed: boolean }).closed).toBe(true);
  await expect(question(mozel)).toHaveCount(0);
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(2);
});

test('after a restart the tabs come back split as they were: their own sessions where sessions persist, fresh shells in their folders where not', async () => {
  test.setTimeout(180_000);
  // The first tab was made under the default, Keep sessions on: each pane a tmux session of its own. Something typed in
  // its first pane now, to be found there again.
  const panesBefore = await panesOf(tabA);
  for (const one of panesBefore) expect(one.tmuxName).toMatch(/^mozel-/);
  await cell(panesBefore[0]!.id).locator('.xterm-screen').click();
  await expect(cell(panesBefore[0]!.id).locator('.xterm-helper-textarea')).toBeFocused();
  await run('echo kept-$((1+1))-first');
  await expect.poll(() => linesIn(cell(panesBefore[0]!.id), 'kept-2-first'), { timeout: 20_000 }).toBe(1);
  // A second tab made with Keep sessions off: plain shells.
  const terminal = ((await bridge('settings:get')) as { terminal: Record<string, unknown> }).terminal;
  await bridge('settings:set', { terminal: { ...terminal, persistSessions: false } });
  tabB = ((await bridge('item:create', { kind: 'terminal', cwd: work })) as { itemId: string }).itemId;
  await bridge('item:activate', { itemId: tabB });
  await expect.poll(async () => (await rowsOf(mozel.chrome.locator('.pane.active .term'))).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
  await mozel.chrome.locator('.pane.active .term .xterm-screen').click();
  await run('echo gone-$((1+1))-left');
  await menuCommand(mozel, 'Split Terminal Down');
  await expect(mozel.chrome.locator('.pane.active .tp-cell')).toHaveCount(2);
  const [x, y] = await panesOf(tabB);
  expect(x!.tmuxName).toBeNull();
  expect(y!.tmuxName).toBeNull();
  await expect.poll(async () => (await rowsOf(cell(y!.id))).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
  await run('echo gone-$((1+1))-right');
  await expect.poll(() => linesIn(cell(x!.id), 'gone-2-left'), { timeout: 20_000 }).toBe(1);
  await expect.poll(() => linesIn(cell(y!.id), 'gone-2-right'), { timeout: 20_000 }).toBe(1);
  const splitA = await tabOf(tabA);
  const idsA = panesBefore.map((one) => one.id);
  await bridge('settings:set', { terminal: { ...terminal, persistSessions: true } });

  await mozel.close();
  await launch();
  // The first tab: the same panes, ratio and keyboard, each showing its own session again with what was typed in it.
  const againA = await tabOf(tabA);
  expect(JSON.stringify(againA.panes?.root)).toBe(JSON.stringify(splitA.panes?.root));
  expect(againA.panes?.focus).toBe(splitA.panes?.focus);
  const panesA = await panesOf(tabA);
  expect(panesA.map((one) => one.id)).toEqual(idsA);
  expect(panesA.map((one) => one.tmuxName)).toEqual(panesBefore.map((one) => one.tmuxName));
  const live = await sessions();
  for (const one of panesA) {
    const session = live.find((s) => s.id === one.sessionId);
    expect(session?.status === 'running' || session?.status === 'idle').toBe(true);
  }
  await bridge('item:activate', { itemId: tabA });
  await expect(mozel.chrome.locator('.pane.active .tp-cell')).toHaveCount(panesA.length);
  await expect.poll(() => linesIn(cell(panesA[0]!.id), 'kept-2-first'), { timeout: 30_000 }).toBe(1);
  for (const one of panesA.slice(1)) expect(await linesIn(cell(one.id), 'kept-2-first')).toBe(0);
  // The second tab: the same panes, a fresh shell in each, in its folder, with nothing of before.
  await bridge('item:activate', { itemId: tabB });
  await expect(mozel.chrome.locator('.pane.active .tp-cell')).toHaveCount(2);
  const panesB = await panesOf(tabB);
  expect(panesB.map((one) => one.id)).toEqual([x!.id, y!.id]);
  const liveB = await sessions();
  for (const one of panesB) {
    expect(one.tmuxName).toBeNull();
    expect(liveB.find((s) => s.id === one.sessionId)?.cwd).toBe(work);
    await expect.poll(async () => (await rowsOf(cell(one.id))).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
    for (const line of ['gone-2-left', 'gone-2-right']) expect(await linesIn(cell(one.id), line)).toBe(0);
  }
  await shoot('panes-restored');
});

test('a split terminal tab in a pane of the stage’s own split keeps its panes, and splits there too', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  await bridge('layout:set', { kind: 'columns', itemIds: [tabA, tabB] });
  const stageA = chrome.locator(`.pane[data-kind="terminal"]:has(.tp-cell[data-pane="${tabA}"])`);
  const stageB = chrome.locator(`.pane[data-kind="terminal"]:has(.tp-cell[data-pane="${tabB}"])`);
  await expect(stageA.locator('.tp-cell')).toHaveCount(2);
  await expect(stageB.locator('.tp-cell')).toHaveCount(2);
  // The stage's panes glide to their places (240 ms): read them when they stand still.
  const still = async (): Promise<string> => JSON.stringify([await box(stageA), await box(stageB)]);
  let last = '';
  await expect.poll(async () => {
    const now = await still();
    const same = now === last;
    last = now;
    return same;
  }, { intervals: [150] }).toBe(true);
  const [left, right] = [await box(stageA), await box(stageB)];
  expect(right.x).toBeGreaterThan(left.x + left.w - 1);
  // Each tab's cells stand inside its own pane of the stage.
  for (const [stagePane, at] of [[stageA, left], [stageB, right]] as const) {
    for (const one of await stagePane.locator('.tp-cell').all()) {
      const r = await box(one);
      expect(r.x).toBeGreaterThanOrEqual(at.x - 0.5);
      expect(r.x + r.w).toBeLessThanOrEqual(at.x + at.w + 0.5);
    }
  }
  // A press on a pane of the other tab: that tab is in front, with the keyboard in that pane; the menu splits it there.
  const [, y] = await panesOf(tabB);
  await stageB.locator(`.tp-cell[data-pane="${y!.id}"] .xterm-screen`).click();
  await expect(stageB.locator(`.tp-cell[data-pane="${y!.id}"] .xterm-helper-textarea`)).toBeFocused();
  await expect.poll(async () => (await tabOf(tabB)).panes?.focus).toBe(y!.id);
  // One ring in the window: the pane with the keyboard in the tab in front, not the other tab's own choice beside it.
  await expect(chrome.locator('.tp-cell.focus')).toHaveCount(1);
  await expect(stageB.locator(`.tp-cell[data-pane="${y!.id}"]`)).toHaveClass(/\bfocus\b/);
  await run('echo in-the-$((1+1))-splits');
  await expect.poll(() => linesIn(stageB.locator(`.tp-cell[data-pane="${y!.id}"]`), 'in-the-2-splits'), { timeout: 20_000 }).toBe(1);
  for (const one of await stageA.locator('.tp-cell').all()) expect(await linesIn(one, 'in-the-2-splits')).toBe(0);
  await menuCommand(mozel, 'Split Terminal Right');
  await expect(stageB.locator('.tp-cell')).toHaveCount(3);
  await expect(stageA.locator('.tp-cell')).toHaveCount(2);
  const z = (await panesOf(tabB))[2]!;
  await expect(stageB.locator(`.tp-cell[data-pane="${z.id}"] .xterm-helper-textarea`)).toBeFocused();
  await expect.poll(async () => (await rowsOf(stageB.locator(`.tp-cell[data-pane="${z.id}"]`))).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
  await shoot('panes-in-stage-split');
  await bridge('layout:set', { kind: 'single', itemIds: [tabB] });
  await expect(chrome.locator('.pane[data-kind="terminal"]')).toHaveCount(1);
});

test('a split terminal tab moved to a window of its own shows its panes there, typed in there, and comes back split', async () => {
  test.setTimeout(90_000);
  const { chrome } = mozel;
  await bridge('item:activate', { itemId: tabB });
  const pane = chrome.locator('.pane.active');
  await expect(pane.locator('.tp-cell')).toHaveCount(3);
  const opened = mozel.app.waitForEvent('window', { predicate: (page) => page.url().includes('/terminal.html') });
  await bridge('terminal:window', { itemId: tabB });
  const own = await opened;
  await expect(own.locator('.tmwin-body .tp-cell')).toHaveCount(3, { timeout: 20_000 });
  // The main window's pane draws none of them meanwhile (their programs have one size each).
  await expect(pane.locator('.tmaw-says')).toHaveText('In its own window');
  await expect(pane.locator('.term')).toHaveCount(0);
  const [x] = await panesOf(tabB);
  const there = own.locator(`.tmwin-body .tp-cell[data-pane="${x!.id}"]`);
  await there.locator('.xterm-screen').click();
  await expect(there.locator('.xterm-helper-textarea')).toBeFocused();
  await expect.poll(async () => (await tabOf(tabB)).panes?.focus).toBe(x!.id);
  await own.keyboard.type('echo out-$((3+4))-side');
  await own.keyboard.press('Enter');
  await expect.poll(async () => (await there.locator('.xterm-rows > div').allInnerTexts()).filter((row) => row.trim() === 'out-7-side').length, { timeout: 20_000 }).toBe(1);
  const closed = own.waitForEvent('close');
  await pane.locator('.tmaw-acts .btn', { hasText: /^Move Back Here$/ }).click();
  await closed;
  await expect(pane.locator('.tp-cell')).toHaveCount(3);
  await expect.poll(() => linesIn(cell(x!.id), 'out-7-side'), { timeout: 10_000 }).toBe(1);
});

test('"Command finished": not for a short command; one notice for a long one that ended while another tab was in front, none while it is in view', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  // Mozel is the app in front for this test (the window of a test run is not, while another app is used).
  await mozel.app.evaluate(({ BrowserWindow }) => {
    const g = globalThis as unknown as { __isFocused?: () => boolean };
    // eslint-disable-next-line @typescript-eslint/unbound-method -- kept to be put back as it was, on the prototype
    g.__isFocused ??= BrowserWindow.prototype.isFocused;
    BrowserWindow.prototype.isFocused = function () {
      return true;
    };
  });
  const finished = async (): Promise<number> => ((await bridge('inbox:list')) as Array<{ body: string }>).filter((entry) => entry.body.startsWith('Command finished')).length;
  await bridge('inbox:clear');
  // A terminal of its own, one pane, its shell inside tmux as Keep sessions has it by default.
  const tabC = ((await bridge('item:create', { kind: 'terminal', cwd: work })) as { itemId: string }).itemId;
  await bridge('item:activate', { itemId: tabC });
  const term = chrome.locator('.pane.active .term');
  await expect.poll(async () => (await rowsOf(term)).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
  await term.locator('.xterm-screen').click();
  await expect(term.locator('.xterm-helper-textarea')).toBeFocused();
  const sessionId = (await tabOf(tabC)).sessionId;
  /** The command's line is out and its terminal has gone quiet (the shell's foreground is looked up as it does). */
  const quiet = async (line: string): Promise<void> => {
    await expect.poll(() => linesIn(term, line), { timeout: 30_000 }).toBe(1);
    await expect.poll(async () => (await sessions()).find((one) => one.id === sessionId)?.status, { timeout: 20_000 }).toBe('idle');
  };
  // A second in view: nothing.
  await run('sleep 1; echo short-$((2*3))');
  await quiet('short-6');
  // Longer than the length that counts (3 s here, 20 s in use), in view: nothing either.
  await run('sleep 4; echo long-in-$((2*3))');
  await quiet('long-in-6');
  await chrome.waitForTimeout(800);
  expect(await finished()).toBe(0);
  // The same while another tab is in front: one notice when it ends.
  await run('sleep 4; echo long-behind-$((2*3))');
  const page = ((await bridge('item:create', { kind: 'web', url: 'about:blank' })) as { itemId: string }).itemId;
  await bridge('item:activate', { itemId: page });
  await expect.poll(finished, { timeout: 30_000 }).toBe(1);
  await chrome.waitForTimeout(3000);
  expect(await finished()).toBe(1);
  await bridge('item:activate', { itemId: tabC });
  await expect.poll(() => linesIn(term, 'long-behind-6'), { timeout: 10_000 }).toBe(1);
  await mozel.app.evaluate(({ BrowserWindow }) => {
    const g = globalThis as unknown as { __isFocused?: () => boolean };
    if (g.__isFocused) BrowserWindow.prototype.isFocused = g.__isFocused;
  });
});
