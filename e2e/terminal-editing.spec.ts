// Editing the line at a shell's prompt as a Mac text field is edited (components/terminal-editing.ts): a click on the line
// moves the cursor there (a wrapped line, wide characters), ⌥← / ⌥→ and ⌘← / ⌘→, ⌥⌫ / ⌘⌫ / ⌥⌦, a selection on the line
// deleted by ⌫ or replaced by what is typed, and ⌘↑ / ⌘↓ to the command before or after. In a plain shell and inside
// Mozel's tmux (Settings › Keep sessions). A program on the alternate screen still gets the keys as before, and a click
// while a program reads from the terminal moves nothing.
//
// What the shell received is read from zsh itself: Control-T runs a widget that writes its buffer and cursor to a file.
// zsh with a profile of the test's own (ZDOTDIR, `tp> ` as the prompt); tmux on a server of the test's own (TMUX_TMPDIR).
// Playwright's keys reach the page, not the native menu: that no menu item takes these keys is read from the menu itself.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';

let mozel: App;
let base = '';
let tmuxDir = '';
let report = '';
let raw = '';
let catFile = '';
const TMUX = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((one) => existsSync(one));

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const tmux = (...args: string[]): string => (TMUX ? execFileSync(TMUX, ['-L', 'mozel', ...args], { env: { ...process.env, TMUX_TMPDIR: tmuxDir }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) : '');
const page = (): Page => mozel.chrome;
const term = () => mozel.chrome.locator('.pane.active .term');
const rowsOf = (): Promise<string[]> => term().locator('.xterm-rows > div').allInnerTexts();

interface Session {
  id: string;
  cols: number;
  rows: number;
  tmux: string | null;
  pane?: { alternate: boolean; mouse: boolean; mode: boolean } | null;
}
let sessionId = '';
let itemId = '';
/** Whether the terminal open now runs in tmux (null: none yet): each test opens one when it runs alone. */
let opened: boolean | null = null;
const session = async (): Promise<Session> => ((await bridge('term:list')) as Session[]).find((one) => one.id === sessionId)!;

/** A terminal tab of its own, with or without tmux, its prompt shown and the keyboard in it. */
async function open(keep: boolean): Promise<void> {
  if (itemId) await bridge('item:close', { itemId });
  opened = keep;
  const terminal = ((await bridge('settings:get')) as { terminal: Record<string, unknown> }).terminal;
  await bridge('settings:set', { terminal: { ...terminal, persistSessions: keep } });
  itemId = ((await bridge('item:create', { kind: 'terminal', cwd: base })) as { itemId: string }).itemId;
  await bridge('item:activate', { itemId });
  const snap = (await bridge('state:get')) as { items: Record<string, { sessionId?: string }> };
  sessionId = snap.items[itemId]!.sessionId!;
  await expect.poll(async () => (await rowsOf()).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
  if (keep) await expect.poll(async () => (await session()).pane ?? null, { timeout: 20_000 }).toEqual({ alternate: false, mouse: false, mode: false });
  else expect((await session()).tmux).toBeNull();
  // The keyboard in, by a press on the last row (no line of the shell's there).
  const box = (await term().locator('.xterm-screen').boundingBox())!;
  await page().mouse.click(box.x + box.width - 20, box.y + box.height - 6);
  await expect(term().locator('.xterm-helper-textarea')).toBeFocused();
}

/** What zsh holds: its buffer and the cursor's index in it, as its widget writes them at Control-T. */
async function zle(): Promise<{ buf: string; cur: number }> {
  writeFileSync(report, '');
  await page().keyboard.press('Control+t');
  await expect.poll(() => readFileSync(report, 'utf8'), { timeout: 10_000 }).not.toBe('');
  const text = readFileSync(report, 'utf8').replace(/\n$/, '');
  const cut = text.lastIndexOf('|');
  return { buf: text.slice(0, cut), cur: Number(text.slice(cut + 1)) };
}
/** Polls zsh until it holds this (a click's arrows go through main first). */
const zleIs = (want: { buf?: string; cur?: number }) =>
  expect
    .poll(
      async () => {
        const now = await zle();
        return { ...(want.buf !== undefined ? { buf: now.buf } : {}), ...(want.cur !== undefined ? { cur: now.cur } : {}) };
      },
      { timeout: 10_000 },
    )
    .toEqual(want);

/** The middle of a cell of the screen (column, row of the screen), from the terminal's own size. */
async function cell(col: number, row: number): Promise<{ x: number; y: number }> {
  const { cols, rows } = await session();
  const box = (await term().locator('.xterm-screen').boundingBox())!;
  return { x: box.x + ((col + 0.5) * box.width) / cols, y: box.y + ((row + 0.5) * box.height) / rows };
}
const click = async (col: number, row: number): Promise<void> => {
  const at = await cell(col, row);
  await page().mouse.click(at.x, at.y);
};
/** The screen row of the last prompt. */
const promptRow = async (): Promise<number> => {
  const rows = await rowsOf();
  for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i]!.startsWith('tp>')) return i;
  throw new Error('no prompt');
};
/**
 * The line typed, as zsh holds it and as the screen shows it: what reads the screen (a selection, ⌘⌫) acts on the screen
 * as drawn, a few frames after zsh has the keys, as a person sees it.
 */
const typeLine = async (text: string): Promise<void> => {
  await page().keyboard.type(text);
  await zleIs({ buf: text });
  if ([...text].length < 60) await expect.poll(async () => (await rowsOf()).some((one) => one.trimEnd() === `tp> ${text}`)).toBe(true);
};
const clearLine = async (): Promise<void> => {
  await page().keyboard.press('Control+u');
  await zleIs({ buf: '' });
  await expect.poll(async () => (await rowsOf()).at(await promptRow())!.trimEnd()).toBe('tp>');
};
const runLine = async (text: string): Promise<void> => {
  await page().keyboard.type(text);
  await page().keyboard.press('Enter');
};
const drag = async (from: [number, number], to: [number, number]): Promise<void> => {
  const a = await cell(...from);
  const b = await cell(...to);
  await page().mouse.move(a.x - 3, a.y);
  await page().mouse.down();
  await page().mouse.move((a.x + b.x) / 2, a.y, { steps: 4 });
  await page().mouse.move(b.x + 3, b.y, { steps: 4 });
  await page().mouse.up();
  await expect.poll(() => term().locator('.xterm-selection div').count()).toBeGreaterThan(0);
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mzed-')));
  tmuxDir = path.join(base, 'tmux');
  const zdot = path.join(base, 'zdot');
  for (const dir of [zdot, tmuxDir]) mkdirSync(dir, { recursive: true });
  report = path.join(base, 'zle.txt');
  raw = path.join(base, 'raw.txt');
  catFile = path.join(base, 'cat.txt');
  writeFileSync(
    path.join(zdot, '.zshrc'),
    ['PROMPT="tp> "', 'RPROMPT=""', 'unset HISTFILE', `mz-report() { print -r -- "\${BUFFER}|\${CURSOR}" > ${report} }`, 'zle -N mz-report', "bindkey '^T' mz-report", ''].join('\n'),
  );
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ZDOTDIR: zdot, SHELL: '/bin/zsh', TMUX_TMPDIR: tmuxDir } });
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: 1280, height: 860 }));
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

test('no menu item takes the editing keys from a terminal', async () => {
  const taken = await mozel.app.evaluate(({ Menu }) => {
    const keys = new Set(['Alt+Left', 'Alt+Right', 'CommandOrControl+Left', 'CommandOrControl+Right', 'CommandOrControl+Up', 'CommandOrControl+Down', 'Alt+Backspace', 'CommandOrControl+Backspace', 'Alt+Delete', 'CommandOrControl+Delete', 'Shift+Left', 'Shift+Right', 'Shift+Alt+Left', 'Shift+Alt+Right', 'Shift+CommandOrControl+Left', 'Shift+CommandOrControl+Right']);
    const norm = (accel: string): string => accel.replace(/\bCmdOrCtrl\b|\bCommand\b|\bCmd\b/g, 'CommandOrControl').replace(/\bOption\b/g, 'Alt');
    const found: string[] = [];
    const walk = (menu: Electron.Menu | null): void => {
      for (const item of menu?.items ?? []) {
        if (item.accelerator && keys.has(norm(String(item.accelerator)))) found.push(`${item.label}: ${String(item.accelerator)}`);
        walk(item.submenu ?? null);
      }
    };
    walk(Menu.getApplicationMenu());
    return found;
  });
  expect(taken).toEqual([]);
});

for (const keep of [false, true]) {
  const where = keep ? 'inside tmux' : 'in a plain shell';

  test(`${where}: a click on the line moves the cursor there, on a wrapped row and across wide characters`, async () => {
    test.setTimeout(120_000);
    test.skip(keep && !TMUX, 'no tmux on this machine');
    if (opened !== keep) await open(keep);
    await typeLine('echo hello world');
    let row = await promptRow();
    // "tp> " takes four cells: the h of hello stands in column 9.
    await click(9, row);
    await zleIs({ cur: 5 });
    await click(60, row);
    await zleIs({ cur: 16 });
    await click(1, row);
    await zleIs({ cur: 0 });
    await clearLine();

    // 日本語 take two cells each.
    await typeLine('echo 日本語abc');
    row = await promptRow();
    await click(16, row);
    await zleIs({ cur: 9 });
    await click(12, row);
    await zleIs({ cur: 6 });
    await clearLine();

    // A line longer than the screen is wide.
    const { cols } = await session();
    const long = `echo ${'x'.repeat(cols)}END`;
    await typeLine(long);
    // Drawn: the prompt's row and the row it wraps onto, which ends the line.
    await expect
      .poll(async () => {
        const rows = await rowsOf();
        const at = rows.findLastIndex((one) => one.startsWith('tp> echo xxx'));
        return at >= 0 && (rows[at + 1] ?? '').trimEnd().endsWith('xEND');
      })
      .toBe(true);
    const first = (await rowsOf()).findLastIndex((one) => one.startsWith('tp> echo xxx'));
    await click(10, first);
    await zleIs({ cur: 6 });
    await click(2, first + 1);
    await zleIs({ cur: cols - 4 + 2 });
    await clearLine();
  });

  test(`${where}: Option and Command arrows go by words and to the ends; ⌥⌫, ⌘⌫ and ⌥⌦ delete`, async () => {
    test.setTimeout(90_000);
    test.skip(keep && !TMUX, 'no tmux on this machine');
    if (opened !== keep) await open(keep);
    await typeLine('echo hello world');
    await page().keyboard.press('Alt+ArrowLeft');
    await zleIs({ cur: 11 });
    await page().keyboard.press('Alt+ArrowLeft');
    await zleIs({ cur: 5 });
    // zsh's own forward-word: to the start of the next word.
    await page().keyboard.press('Alt+ArrowRight');
    await zleIs({ cur: 11 });
    await page().keyboard.press('Meta+ArrowLeft');
    await zleIs({ cur: 0 });
    await page().keyboard.press('Meta+ArrowRight');
    await zleIs({ cur: 16 });
    await page().keyboard.press('Alt+Backspace');
    await zleIs({ buf: 'echo hello ', cur: 11 });
    await page().keyboard.press('Meta+ArrowLeft');
    await page().keyboard.press('Alt+Delete');
    await zleIs({ buf: ' hello ', cur: 0 });
    await clearLine();
    // ⌘⌫ takes what stands before the cursor, not the rest of the line.
    await typeLine('echo hello world');
    await page().keyboard.press('Alt+ArrowLeft');
    await zleIs({ cur: 11 });
    await page().keyboard.press('Meta+Backspace');
    await zleIs({ buf: 'world', cur: 0 });
    await clearLine();
  });

  test(`${where}: a selection on the line is deleted by ⌫ and replaced by what is typed; one in the output is not`, async () => {
    test.setTimeout(90_000);
    test.skip(keep && !TMUX, 'no tmux on this machine');
    if (opened !== keep) await open(keep);
    await typeLine('echo hello world');
    let row = await promptRow();
    // A drag over "hello" (columns 9 to 13).
    await drag([9, row], [13, row]);
    await page().keyboard.press('Backspace');
    await zleIs({ buf: 'echo  world', cur: 5 });
    await clearLine();

    await typeLine('echo hello world');
    for (let i = 0; i < 5; i += 1) await page().keyboard.press('Shift+ArrowLeft');
    await expect.poll(() => term().locator('.xterm-selection div').count()).toBeGreaterThan(0);
    await page().keyboard.type('Z');
    await zleIs({ buf: 'echo hello Z', cur: 12 });
    await clearLine();

    await typeLine('echo one two');
    await page().keyboard.press('Shift+Meta+ArrowLeft');
    await page().keyboard.type('X');
    await zleIs({ buf: 'X', cur: 1 });
    await clearLine();

    await typeLine('echo one two');
    await page().keyboard.press('Shift+Alt+ArrowLeft');
    await page().keyboard.press('Backspace');
    await zleIs({ buf: 'echo one ', cur: 9 });
    await clearLine();

    // Words of the output stay a copy's: ⌫ deletes one character of the line as ever.
    await runLine('echo OUTWORD');
    await expect.poll(async () => (await rowsOf()).filter((one) => one.trim() === 'OUTWORD').length).toBe(1);
    await typeLine('abc');
    row = (await rowsOf()).findLastIndex((one) => one.trim() === 'OUTWORD');
    await drag([0, row], [6, row]);
    await page().keyboard.press('Backspace');
    await zleIs({ buf: 'ab', cur: 2 });
    await clearLine();
  });

  test(`${where}: ⌘↑ and ⌘↓ go to the command before and after`, async () => {
    test.setTimeout(90_000);
    test.skip(keep && !TMUX, 'no tmux on this machine');
    if (opened !== keep) await open(keep);
    await runLine('echo first-cmd');
    await runLine('seq 1 60');
    await runLine('echo second-cmd');
    await runLine('seq 101 160');
    await expect.poll(async () => (await rowsOf()).some((one) => one.trim() === '160')).toBe(true);
    await zleIs({ buf: '' });
    if (!keep) {
      const top = async (): Promise<string> => (await rowsOf())[0]!.trim();
      await page().keyboard.press('Meta+ArrowUp');
      await expect.poll(top).toBe('tp> seq 101 160');
      await page().keyboard.press('Meta+ArrowUp');
      await expect.poll(top).toBe('tp> echo second-cmd');
      await page().keyboard.press('Meta+ArrowUp');
      await expect.poll(top).toBe('tp> seq 1 60');
      await page().keyboard.press('Meta+ArrowDown');
      await expect.poll(top).toBe('tp> echo second-cmd');
      await page().keyboard.press('Meta+ArrowDown');
      await expect.poll(top).toBe('tp> seq 101 160');
      await page().keyboard.press('Meta+ArrowDown');
      await expect.poll(async () => (await rowsOf()).some((one) => one.trim() === 'tp>')).toBe(true);
    } else {
      // tmux's copy mode goes to the prompt; the line it stands on is asked of tmux.
      const name = (await session()).tmux!;
      const at = (): string => tmux('display-message', '-p', '-t', `=${name}:`, '#{pane_in_mode}|#{copy_cursor_line}').trim();
      await page().keyboard.press('Meta+ArrowUp');
      await expect.poll(at).toBe('1|tp> seq 101 160');
      await page().keyboard.press('Meta+ArrowUp');
      await expect.poll(at).toBe('1|tp> echo second-cmd');
      await page().keyboard.press('Meta+ArrowDown');
      await expect.poll(at).toBe('1|tp> seq 101 160');
      await page().keyboard.press('Meta+ArrowDown');
      await expect.poll(at).toBe('0|');
      // Typing reaches the shell again.
      await typeLine('echo back');
      await clearLine();
    }
  });

  test(`${where}: a program on the alternate screen gets the keys as before; a click while a program reads moves nothing`, async () => {
    test.setTimeout(90_000);
    test.skip(keep && !TMUX, 'no tmux on this machine');
    if (opened !== keep) await open(keep);
    writeFileSync(raw, '');
    // Six bytes read raw on the alternate screen, written as hex.
    await runLine(`printf '\\033[?1049h'; stty raw -echo; dd bs=1 count=6 2>/dev/null | od -An -tx1 > ${raw}; stty sane; printf '\\033[?1049l'`);
    if (keep) await expect.poll(async () => (await session()).pane?.alternate ?? false, { timeout: 10_000 }).toBe(true);
    await page().waitForTimeout(1000);
    await page().keyboard.press('Alt+ArrowLeft');
    await expect.poll(() => readFileSync(raw, 'utf8').trim(), { timeout: 10_000 }).not.toBe('');
    // xterm.js's own Option-Left (CSI 1;3 D), not the shell's ESC b; tmux passes it on as it is.
    expect(readFileSync(raw, 'utf8').trim().split(/\s+/)).toEqual(['1b', '5b', '31', '3b', '33', '44']);
    await expect.poll(async () => (await rowsOf()).some((one) => one.startsWith('tp>'))).toBe(true);
    await zleIs({ buf: '' });

    // cat reads the line: a click on it sends no arrows.
    writeFileSync(catFile, '');
    await runLine(`cat > ${catFile}`);
    await page().waitForTimeout(800);
    await page().keyboard.type('abc');
    const row = (await rowsOf()).findLastIndex((one) => one.startsWith('abc'));
    await click(0, row);
    await page().waitForTimeout(1500);
    await page().keyboard.type('Z');
    await page().keyboard.press('Enter');
    await page().keyboard.press('Control+d');
    await expect.poll(() => readFileSync(catFile, 'utf8')).toBe('abcZ\n');
    await zleIs({ buf: '' });
  });
}
