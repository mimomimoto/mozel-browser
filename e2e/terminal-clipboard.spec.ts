// Copy and paste in a terminal, by every way a person does it: a drag then ⌘C or Edit › Copy, the terminal's own menu,
// ⌘V and Edit › Paste, words from a web page into the shell and from the shell into the address field, a pane of a
// split, a shell of the strip, a terminal in a window of its own, a full-screen program, and a shell inside Mozel's tmux
// (Settings › Keep sessions), where tmux reads the mouse: at a shell a drag selects in the terminal itself and is on the
// clipboard when the button comes up, as tmux's own selection was, and Option with a drag selects in the terminal itself
// under any program that reads the mouse. A program inside tmux sets
// the clipboard through OSC 52 as outside it, never from a shell out of sight, and is told nothing when it asks.
// Keep sessions is on by default; the tests of the terminal's own selection turn it off, the tmux tests on.
//
// ⌘C, ⌘V and Edit's Copy and Paste are one thing on the Mac: the system sends `copy:` or `paste:` to the view with the
// keyboard, which runs its page's Copy or Paste. The tests give the page the keyboard as a click does and run that
// Copy or Paste from main (Playwright's keys and a press of the menu item never pass through the menu); one step also
// presses ⌘C through the page. What reaches the clipboard is read from main; what reaches the shell is read from a
// file `cat` writes.
//
// The shells are zsh with a profile of the test's own (ZDOTDIR) and tmux a server of the test's own (TMUX_TMPDIR).
// The clipboard the run found is put back at the end; it is never printed.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';
import type { TerminalItem } from '../src/shared/ipc.ts';

let mozel: App;
let base = '';
let work = '';
let tmuxDir = '';
let kept: string | null = null;
let server: { url: string; close: () => Promise<void> } | null = null;
/** The first tests' shell. */
let firstTab = '';
const TMUX = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((one) => existsSync(one));
const VIM = ['/usr/bin/vim', '/opt/homebrew/bin/vim'].find((one) => existsSync(one));

type Snap = { items: Record<string, TerminalItem | { kind: string; id: string }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const tabOf = async (itemId: string): Promise<TerminalItem> => ((await bridge('state:get')) as Snap).items[itemId] as TerminalItem;
const clip = () => mozel.app.evaluate(({ clipboard }) => clipboard.readText());
const setClip = (text: string) => mozel.app.evaluate(({ clipboard }, words) => clipboard.writeText(words), text);
/**
 * What ⌘C, ⌘V and Edit's Copy and Paste do: the page's own Copy or Paste, in the frame with its keyboard. Sent to the
 * page by its address, not to the system's first responder, which is nobody's while another app is in front (other
 * test runs start apps of their own).
 */
const edit = (name: 'copy' | 'paste', ending: string) =>
  mozel.app.evaluate(({ webContents }, [command, wanted]) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL().split('#')[0]!.endsWith(wanted));
    if (!page) throw new Error(`no page ${wanted}`);
    if (command === 'copy') page.copy();
    else page.paste();
  }, [name, ending] as const);
/** The keyboard to the page whose address ends so, as a click on it gives it (Playwright's clicks do not). */
const keyboardTo = (ending: string) =>
  mozel.app.evaluate(({ webContents }, wanted) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL().split('#')[0]!.endsWith(wanted));
    if (!page) throw new Error(`no page ${wanted}`);
    page.focus();
  }, ending);
const keyboardIn = () => mozel.app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL().split('#')[0] ?? '');
/**
 * A press on a terminal, as a person's: at the middle of its screen, if that is the terminal's to take. Whatever lies
 * over it is named at once (a click would wait for it for half a minute); then the keyboard is in the terminal.
 */
const press = async (page: Page, scope: Locator, ending: string): Promise<void> => {
  const screen = scope.locator('.xterm-screen').first();
  await expect(screen).toBeVisible();
  const hit = await screen.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const top = document.elementFromPoint(x, y);
    const own = top !== null && el.closest('.xterm')!.contains(top);
    return { x, y, own, top: top ? `${top.tagName.toLowerCase()}.${String(top.getAttribute('class') ?? '')}` : 'nothing' };
  });
  if (!hit.own) throw new Error(`the terminal is covered by ${hit.top}`);
  await page.mouse.click(hit.x, hit.y);
  await expect(scope.locator('.xterm-helper-textarea').first()).toBeFocused();
  await keyboardTo(ending);
};
const rowsOf = (scope: Locator): Promise<string[]> => scope.locator('.xterm-rows > div').allInnerTexts();
const lines = async (scope: Locator, line: string): Promise<number> => (await rowsOf(scope)).filter((row) => row.trim() === line).length;
const promptIn = (scope: Locator) => expect.poll(async () => (await rowsOf(scope)).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
/** The terminal's own selection, as it draws it. */
const selected = (scope: Locator) => scope.locator('.xterm-selection div').count();
const run = async (page: Page, line: string): Promise<void> => {
  await page.keyboard.type(line);
  await page.keyboard.press('Enter');
};
/** Where the words of the last row that holds only them stand on the screen, from the text itself. */
const wordAt = (scope: Locator, word: string) =>
  scope.evaluate((root, wanted) => {
    const rows = [...root.querySelectorAll('.xterm-rows > div')].filter((row) => (row.textContent ?? '').trim() === wanted);
    const row = rows.at(-1);
    if (!row) return null;
    const range = document.createRange();
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let first: Text | null = null;
    let last: Text | null = null;
    let start = 0;
    let end = 0;
    let seen = 0;
    const at = (row.textContent ?? '').indexOf(wanted);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const size = node.data.length;
      if (!first && at < seen + size) {
        first = node;
        start = at - seen;
      }
      if (at + wanted.length <= seen + size) {
        last = node;
        end = at + wanted.length - seen;
        break;
      }
      seen += size;
    }
    if (!first || !last) return null;
    range.setStart(first, start);
    range.setEnd(last, end);
    const box = range.getBoundingClientRect();
    return { left: box.left, right: box.right, y: box.top + box.height / 2 };
  }, word);
/** A drag over the words, as a person selects them (Option held for a program that reads the mouse). */
const drag = async (page: Page, scope: Locator, word: string, option = false): Promise<void> => {
  await expect.poll(() => wordAt(scope, word)).not.toBeNull();
  const at = (await wordAt(scope, word))!;
  if (option) await page.keyboard.down('Alt');
  await page.mouse.move(at.left + 2, at.y);
  await page.mouse.down();
  await page.mouse.move((at.left + at.right) / 2, at.y, { steps: 4 });
  await page.mouse.move(at.right - 2, at.y, { steps: 4 });
  await page.mouse.up();
  if (option) await page.keyboard.up('Alt');
};
/** Native menus cannot be pressed from here: main keeps the menu it built instead of showing it. */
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
const menuEntry = (label: string) =>
  mozel.app.evaluate((_, wanted) => {
    const item = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((one) => one.label === wanted);
    return item ? { enabled: item.enabled } : null;
  }, label);
const pressMenu = (label: string) =>
  mozel.app.evaluate((_, wanted) => {
    const item = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((one) => one.label === wanted);
    if (!item) throw new Error(`no menu entry ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
/** The terminal's own menu, opened by a right press on the words (a press beside a selection would select a word there). */
const rightPress = async (page: Page, scope: Locator, word: string): Promise<void> => {
  const at = (await wordAt(scope, word))!;
  await keepMenus();
  await page.mouse.click((at.left + at.right) / 2, at.y, { button: 'right' });
  await expect.poll(() => menuEntry('Paste')).not.toBeNull();
};
const tmux = (...args: string[]) => (TMUX ? execFileSync(TMUX, ['-L', 'mozel', ...args], { env: { ...process.env, TMUX_TMPDIR: tmuxDir }, encoding: 'utf8' }) : '');
const newTab = async (): Promise<string> => {
  const itemId = ((await bridge('item:create', { kind: 'terminal', cwd: work })) as { itemId: string }).itemId;
  await bridge('item:activate', { itemId });
  return itemId;
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mzcl-')));
  work = path.join(base, 'work');
  tmuxDir = path.join(base, 'tmux');
  const zdot = path.join(base, 'zdot');
  for (const dir of [work, zdot, tmuxDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(zdot, '.zshrc'), ['PROMPT="tp> "', 'RPROMPT=""', 'unset HISTFILE', ''].join('\n'));
  writeFileSync(path.join(work, 'shown.txt'), 'FULLWORD4\n');
  server = await startServer({ '/words': '<!doctype html><title>Words</title><body><p id="w">PAGEWORD7</p></body>' });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ZDOTDIR: zdot, SHELL: '/bin/zsh', TMUX_TMPDIR: tmuxDir } });
  kept = await clip();
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: 1280, height: 860 }));
  // Keep sessions is on by default; these tests are about the terminal's own selection, so their shells run without
  // tmux, and the tmux test below turns it on for its own shell.
  const terminal = ((await bridge('settings:get')) as { terminal: Record<string, unknown> }).terminal;
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false }, terminal: { ...terminal, persistSessions: false } });
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  if (kept !== null) await setClip(kept).catch(() => undefined);
  await mozel?.close();
  await server?.close();
  try {
    tmux('kill-server');
  } catch {
    /* no server was started */
  }
  expect(errors, errors.join('\n')).toEqual([]);
});

test('words selected in a shell are copied by ⌘C and Edit › Copy, and by Copy in the terminal’s own menu', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  firstTab = await newTab();
  const term = chrome.locator('.pane.active .term');
  await promptIn(term);
  await press(chrome, term, '/index.html');
  await run(chrome, 'echo COPYWORD1');
  await expect.poll(() => lines(term, 'COPYWORD1')).toBe(1);

  await setClip('before');
  await drag(chrome, term, 'COPYWORD1');
  expect(await selected(term)).toBeGreaterThan(0);
  await edit('copy', '/index.html');
  await expect.poll(clip).toBe('COPYWORD1');

  // The key itself goes through the page first: nothing there may take ⌘C before the menu.
  await setClip('before');
  await drag(chrome, term, 'COPYWORD1');
  await chrome.keyboard.press('Meta+c');
  await expect.poll(clip).toBe('COPYWORD1');

  await setClip('before');
  await drag(chrome, term, 'COPYWORD1');
  await rightPress(chrome, term, 'COPYWORD1');
  expect(await menuEntry('Copy')).toEqual({ enabled: true });
  await pressMenu('Copy');
  await showMenus();
  await expect.poll(clip).toBe('COPYWORD1');
});

test('⌘V, Edit › Paste and Paste in the terminal’s own menu give the shell exactly what is on the clipboard', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  const term = chrome.locator('.pane.active .term');
  const out = path.join(work, 'pasted.txt');
  await press(chrome, term, '/index.html');
  await run(chrome, `cat > ${out}`);
  await chrome.waitForTimeout(400);
  await setClip('PASTE-ONE');
  await edit('paste', '/index.html');
  await chrome.keyboard.press('Enter');
  await setClip('PASTE-TWO');
  await chrome.keyboard.press('Meta+v');
  await chrome.keyboard.press('Enter');
  await setClip('PASTE-THREE');
  await rightPress(chrome, term, 'COPYWORD1');
  await pressMenu('Paste');
  await showMenus();
  await expect.poll(async () => (await rowsOf(term)).some((row) => row.trim() === 'PASTE-THREE')).toBe(true);
  await chrome.keyboard.press('Enter');
  await chrome.keyboard.press('Control+d');
  await expect.poll(() => (existsSync(out) ? readFileSync(out, 'utf8') : '')).toBe('PASTE-ONE\nPASTE-TWO\nPASTE-THREE\n');
});

test('words copied in a web page paste into the shell, and words copied in the shell paste into the address field', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  await bridge('item:create', { kind: 'web', url: `${server!.url}/words` });
  await expect.poll(() => mozel.app.evaluate(({ webContents }, wanted) => webContents.getAllWebContents().some((one) => one.getURL() === wanted && !one.isLoading()), `${server!.url}/words`)).toBe(true);
  await setClip('before');
  await mozel.app.evaluate(({ webContents }, wanted) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL() === wanted)!;
    page.focus();
    page.selectAll();
  }, `${server!.url}/words`);
  await edit('copy', '/words');
  await expect.poll(async () => (await clip()).trim()).toBe('PAGEWORD7');

  await bridge('item:activate', { itemId: firstTab });
  const term = chrome.locator('.pane.active .term');
  await press(chrome, term, '/index.html');
  await edit('paste', '/index.html');
  await expect.poll(async () => (await rowsOf(term)).some((row) => row.trim() === 'tp> PAGEWORD7')).toBe(true);
  await chrome.keyboard.press('Control+u');

  await run(chrome, 'echo ADDRWORD3');
  await expect.poll(() => lines(term, 'ADDRWORD3')).toBe(1);
  await drag(chrome, term, 'ADDRWORD3');
  await edit('copy', '/index.html');
  await expect.poll(clip).toBe('ADDRWORD3');
  await menuCommand(mozel, 'Open Location');
  const overlay = mozel.app.windows().find((page) => page.url().endsWith('/overlay.html'))!;
  const field = overlay.locator('.palette input');
  await expect(field).toBeFocused();
  await expect.poll(keyboardIn).toMatch(/\/overlay\.html$/);
  await field.fill('');
  await edit('paste', '/overlay.html');
  await expect(field).toHaveValue('ADDRWORD3');
  await field.press('Escape');
});

test('a pane of a split and a shell of the strip copy what is selected in them', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  const itemId = await newTab();
  await promptIn(chrome.locator('.pane.active .term'));
  await menuCommand(mozel, 'Split Terminal Right');
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(2);
  const right = (await tabOf(itemId)).panes!.list[0]!.id;
  const cell = chrome.locator(`.pane.active .tp-cell[data-pane="${right}"]`);
  await promptIn(cell);
  await press(chrome, cell, '/index.html');
  await run(chrome, 'echo SPLITWORD5');
  await expect.poll(() => lines(cell, 'SPLITWORD5')).toBe(1);
  await setClip('before');
  await drag(chrome, cell, 'SPLITWORD5');
  await edit('copy', '/index.html');
  await expect.poll(clip).toBe('SPLITWORD5');

  // One shell shown at a time: a second one in the strip.
  const second = await newTab();
  await promptIn(chrome.locator('.pane.active .term'));
  const added = ((await bridge('term:new-shell', { itemId: second })) as { paneId: string }).paneId;
  const shown = chrome.locator(`.pane.active .tp-cell[data-pane="${added}"]`);
  await promptIn(shown);
  await press(chrome, shown, '/index.html');
  await run(chrome, 'echo STRIPWORD6');
  await expect.poll(() => lines(shown, 'STRIPWORD6')).toBe(1);
  await setClip('before');
  await drag(chrome, shown, 'STRIPWORD6');
  await edit('copy', '/index.html');
  await expect.poll(clip).toBe('STRIPWORD6');
});

test('a terminal in a window of its own copies and pastes there', async () => {
  test.setTimeout(120_000);
  const itemId = await newTab();
  await promptIn(mozel.chrome.locator('.pane.active .term'));
  const opened = mozel.app.waitForEvent('window', { predicate: (page) => page.url().includes('/terminal.html') });
  await bridge('terminal:window', { itemId });
  const own = await opened;
  const body = own.locator('.tmwin-body');
  await promptIn(body);
  await press(own, body, '/terminal.html');
  await run(own, 'echo OWNWORD8');
  await expect.poll(() => lines(body, 'OWNWORD8')).toBe(1);
  await setClip('before');
  await drag(own, body, 'OWNWORD8');
  await edit('copy', '/terminal.html');
  await expect.poll(clip).toBe('OWNWORD8');
  await setClip('OWNPASTE9');
  await edit('paste', '/terminal.html');
  await expect.poll(async () => (await rowsOf(body)).some((row) => row.trim() === 'tp> OWNPASTE9')).toBe(true);
  await own.keyboard.press('Control+u');
  const closed = own.waitForEvent('close');
  await bridge('item:close', { itemId });
  await closed;
});

test('a full-screen program: a drag selects in one that leaves the mouse alone, Option and a drag in one that reads it', async () => {
  test.setTimeout(120_000);
  test.skip(!VIM, 'no vim on this machine');
  const { chrome } = mozel;
  await newTab();
  const term = chrome.locator('.pane.active .term');
  await promptIn(term);
  await press(chrome, term, '/index.html');
  await run(chrome, 'less shown.txt');
  await expect.poll(() => lines(term, 'FULLWORD4')).toBe(1);
  await setClip('before');
  await drag(chrome, term, 'FULLWORD4');
  await edit('copy', '/index.html');
  await expect.poll(clip).toBe('FULLWORD4');
  await chrome.keyboard.press('q');
  await promptIn(term);

  await run(chrome, `${VIM} -u NONE -N -c 'set mouse=a' shown.txt`);
  await expect.poll(async () => (await rowsOf(term)).at(-1) ?? '').toContain('shown.txt');
  // vim takes a plain drag: its own Visual mode, nothing selected in the terminal (it reads the mouse from now on).
  await expect(async () => {
    await drag(chrome, term, 'FULLWORD4');
    await expect.poll(async () => (await rowsOf(term)).at(-1) ?? '', { timeout: 1_000 }).toContain('VISUAL');
  }).toPass({ timeout: 20_000 });
  expect(await selected(term)).toBe(0);
  await chrome.keyboard.press('Escape');
  await expect.poll(async () => (await rowsOf(term)).at(-1) ?? '').not.toContain('VISUAL');
  // Option keeps the drag for the terminal.
  await setClip('before');
  await drag(chrome, term, 'FULLWORD4', true);
  await expect.poll(() => selected(term)).toBeGreaterThan(0);
  await edit('copy', '/index.html');
  await expect.poll(clip).toBe('FULLWORD4');
  await chrome.keyboard.press('Escape');
  await run(chrome, ':q!');
  await promptIn(term);
});

test('inside Mozel’s tmux a drag puts tmux’s selection on the clipboard, Option and a drag select for ⌘C, and ⌘V pastes', async () => {
  test.setTimeout(120_000);
  test.skip(!TMUX, 'no tmux on this machine');
  const { chrome } = mozel;
  const terminal = ((await bridge('settings:get')) as { terminal: Record<string, unknown> }).terminal;
  await bridge('settings:set', { terminal: { ...terminal, persistSessions: true } });
  const itemId = await newTab();
  expect((await tabOf(itemId)).tmuxName).toBeTruthy();
  const term = chrome.locator('.pane.active .term');
  await promptIn(term);
  await press(chrome, term, '/index.html');
  await run(chrome, 'echo TMUXWORD2');
  await expect.poll(() => lines(term, 'TMUXWORD2')).toBe(1);

  // tmux reads the mouse, but at a shell the drag is the terminal's own selection (one on the line being typed can be
  // deleted or typed over: components/terminal-editing.ts), and it is on the clipboard when the button comes up, as tmux's
  // own selection was.
  await setClip('before');
  await drag(chrome, term, 'TMUXWORD2');
  await expect.poll(() => selected(term)).toBeGreaterThan(0);
  await expect.poll(clip).toBe('TMUXWORD2');

  await setClip('before');
  await drag(chrome, term, 'TMUXWORD2', true);
  await expect.poll(() => selected(term)).toBeGreaterThan(0);
  await edit('copy', '/index.html');
  await expect.poll(clip).toBe('TMUXWORD2');

  await setClip('TMUXPASTE');
  await edit('paste', '/index.html');
  await expect.poll(async () => (await rowsOf(term)).some((row) => row.trim() === 'tp> TMUXPASTE')).toBe(true);
  await chrome.keyboard.press('Control+u');

  // A program inside tmux sets the clipboard through OSC 52 as it does outside ("OSC52WORD" in base64).
  await setClip('before');
  await run(chrome, "printf '\\033]52;c;T1NDNTJXT1JE\\a'");
  await expect.poll(clip).toBe('OSC52WORD');
  // A read is answered neither by Mozel nor by tmux from what was dragged in it before.
  await setClip('SECRETWORD');
  await run(chrome, "printf '\\033]52;c;?\\a'; sleep 1; echo READ-DONE");
  await expect.poll(() => lines(term, 'READ-DONE')).toBe(1);
  await chrome.waitForTimeout(500);
  const shown = (await rowsOf(term)).join('\n');
  for (const secret of ['U0VDUkVUV09SRA', 'VE1VWFdPUkQy']) expect(shown).not.toContain(secret);
  expect(await clip()).toBe('SECRETWORD');
  await bridge('settings:set', { terminal: { ...terminal, persistSessions: false } });
});

test('a program sets the clipboard through OSC 52 only from the terminal with the keyboard, and is never told what is on it', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  const itemId = await newTab();
  const term = chrome.locator('.pane.active .term');
  await promptIn(term);
  await press(chrome, term, '/index.html');
  // "OSC52WORD" in base64, written by the shell in front.
  await setClip('before');
  await run(chrome, "printf '\\033]52;c;T1NDNTJXT1JE\\a'");
  await expect.poll(clip).toBe('OSC52WORD');

  // A read is not answered: nothing comes back to the shell's line.
  await setClip('SECRETWORD');
  await run(chrome, "printf '\\033]52;c;?\\a'; sleep 1; echo READ-DONE");
  await expect.poll(() => lines(term, 'READ-DONE')).toBe(1);
  await chrome.waitForTimeout(500);
  expect((await rowsOf(term)).join('\n')).not.toContain('U0VDUkVUV09SRA');
  expect((await rowsOf(term)).at(-1)?.trim() ?? '').not.toContain('52');

  // A shell of the strip out of sight writes after the other one was shown: the clipboard keeps what it had.
  await run(chrome, "sleep 2; printf '\\033]52;c;SElEREVOV09SRA==\\a'");
  await bridge('term:new-shell', { itemId });
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(1);
  await chrome.waitForTimeout(3500);
  expect(await clip()).toBe('SECRETWORD');
});

test('inside Mozel’s tmux, a shell of the strip out of sight cannot set the clipboard through OSC 52', async () => {
  test.setTimeout(120_000);
  test.skip(!TMUX, 'no tmux on this machine');
  const { chrome } = mozel;
  const terminal = ((await bridge('settings:get')) as { terminal: Record<string, unknown> }).terminal;
  await bridge('settings:set', { terminal: { ...terminal, persistSessions: true } });
  const itemId = await newTab();
  expect((await tabOf(itemId)).tmuxName).toBeTruthy();
  const term = chrome.locator('.pane.active .term');
  await promptIn(term);
  await press(chrome, term, '/index.html');
  await setClip('KEPTWORD');
  // "HIDDENWORD" in base64, written two seconds later, when another shell of the strip is in front.
  await run(chrome, "sleep 2; printf '\\033]52;c;SElEREVOV09SRA==\\a'");
  await bridge('term:new-shell', { itemId });
  await expect(chrome.locator('.pane.active .tp-cell')).toHaveCount(1);
  await chrome.waitForTimeout(3500);
  expect(await clip()).toBe('KEPTWORD');
  await bridge('settings:set', { terminal: { ...terminal, persistSessions: false } });
});
