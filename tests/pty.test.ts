// PtyManager (main/pty.ts) with a real shell: what the pages that draw a session are told, and which one speaks for it;
// and with a real tmux (where there is one), on a server of the test's own: none of tmux's own keys and panes show.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { findTmux, PtyManager } from '../src/main/pty.ts';
import type { AgentPreset } from '../src/shared/ipc.ts';
import { unseen } from '../src/shared/ringbuffer.ts';

const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'pty-')));
// A plain shell with a profile of the test's own: a short prompt.
writeFileSync(path.join(home, '.profile'), "PS1='$ '\n");
Object.assign(process.env, { SHELL: '/bin/sh', HOME: home, ENV: '', MOZEL_TMUX_SOCKET: path.join(home, 's') });
// (Node has no `require` in a module: the check of node-pty's helper says so once.)
console.warn = () => undefined;
const shell: AgentPreset = { id: 'shell', name: 'Shell', kind: 'shell', command: '', args: [] };
const command: AgentPreset = { id: 'custom', name: 'Custom', kind: 'agent', command: '', args: [] };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (holds: () => boolean, ms = 20_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!holds()) {
    if (Date.now() > end) throw new Error('it did not come');
    await sleep(20);
  }
};

type Piece = { data: string; at: number };
const heard: Piece[] = [];
const quiet = { onData: () => undefined, onExit: () => undefined, onSessionsChanged: () => undefined };
const pty = new PtyManager({ ...quiet, onData: (_id, data, at) => heard.push({ data, at }) }, path.join(home, 'tmux'));
after(async () => {
  await pty.disposeAndWait(2000);
  if (TMUX !== null) tmux('kill-server');
});

const TMUX = findTmux();
/** What a command of the test's own server prints; '' while the server is not up. */
const tmux = (...args: string[]): string => {
  try {
    return execFileSync(TMUX!, ['-S', path.join(home, 's'), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd();
  } catch {
    return '';
  }
};
const inTmux = { skip: TMUX === null ? 'no tmux here' : false };
/** A shell in tmux, its prompt up; `screen` is what it shows, `format` one of tmux's values for its pane. */
const kept = async (name: string) => {
  const { id } = pty.create({ preset: shell, cwd: home, tmuxName: name });
  pty.attach(id, 1);
  const screen = (): string[] => tmux('capture-pane', '-p', '-t', `=${name}:`).split('\n').map((row) => row.trimEnd());
  const format = (words: string): string => tmux('display-message', '-p', '-t', `=${name}:`, words);
  await until(() => screen().includes('$'));
  const run = async (line: string, row: string): Promise<void> => {
    pty.write(id, `${line}\r`);
    await until(() => screen().includes(row));
  };
  return { id, screen, format, run };
};
const ESC = String.fromCharCode(27);

test('a page that begins to draw a session at work has each character of it once, whenever it begins', async () => {
  const { id } = pty.create({ preset: command, cwd: home, command: 'i=0; while [ $i -lt 400 ]; do i=$((i+1)); echo line-$i; done; echo all-of-them' });
  pty.attach(id, 1);
  const pages: Array<{ text: string; at: number; from: number }> = [];
  // As it prints: the piece is in the snapshot already and has not been sent yet.
  const begin = (session: string): void => {
    if (session !== id || pages.length >= 30) return;
    const { scrollback, at } = pty.attach(id, pages.length + 2);
    pages.push({ text: scrollback, at, from: heard.length });
  };
  pty.on('output', begin);
  await until(() => pty.scrollback(id).includes('\nall-of-them'));
  pty.off('output', begin);
  await sleep(100);
  assert.ok(pages.length > 0);
  const whole = pty.scrollback(id);
  assert.ok(pages.some((page) => page.text + heard.slice(page.from).map((piece) => piece.data).join('') !== whole), 'the two overlap');
  for (const page of pages) {
    let { text, at } = page;
    for (const piece of heard.slice(page.from)) {
      text += unseen(piece.data, piece.at, at);
      at = Math.max(at, piece.at);
    }
    assert.equal(text, whole);
  }
});

test('Clear without tmux is heard by every page that draws the session, and by one that comes later', async () => {
  const { id } = pty.create({ preset: shell, cwd: home });
  const { at, drawn } = pty.attach(id, 1);
  assert.equal(drawn, false);
  await until(() => pty.scrollback(id).includes('$ '));
  await sleep(50);
  const said = heard.length;
  await pty.clearPane(id, 7);
  const clear = `${ESC}[7S${ESC}[7A${ESC}[3J`;
  await until(() => heard.slice(said).some((piece) => piece.data === clear));
  const later = pty.attach(id, 2);
  assert.ok(later.scrollback.endsWith(clear) && later.at > at);
  assert.ok(later.drawn, 'what it printed was drawn before: nothing of it is set off again');
  assert.equal(heard.at(-1)!.at, later.at);
  pty.kill(id);
});

test('one page speaks for a terminal that several draw: the one that shows it, else the first; a page that is gone draws nothing', () => {
  const { id } = pty.create({ preset: command, cwd: home, command: 'true' });
  const attached = (): boolean | undefined => pty.get(id)?.attached;
  assert.equal(attached(), false);
  pty.attach(id, 11);
  pty.attach(id, 12);
  // Drawn again after its page was loaded anew: still one view.
  pty.attach(id, 12);
  assert.deepEqual([11, 12].map((page) => pty.speaks(id, page, 12)), [false, true]);
  assert.deepEqual([11, 12].map((page) => pty.speaks(id, page, null)), [true, false]);
  // The page that shows it has not drawn it yet.
  assert.deepEqual([11, 12].map((page) => pty.speaks(id, page, 13)), [true, false]);
  pty.leave(11);
  assert.equal(attached(), true);
  assert.equal(pty.speaks(id, 12, null), true);
  pty.detach(id, 12);
  assert.equal(attached(), false);
});

test('scrolled up in tmux, what is typed or pasted goes to the program whole, and the last line is back', inTmux, async () => {
  const { id, screen, format, run } = await kept('mozel-scrolled');
  const up = async (): Promise<void> => {
    await run('clear; seq 1 90; echo all-ninety', 'all-ninety');
    // The wheel, as the terminal reports it.
    for (let turn = 0; turn < 4; turn += 1) pty.write(id, `${ESC}[<64;10;10M`);
    await until(() => format('#{pane_in_mode}') === '1' && pty.get(id)?.pane?.mode === true);
  };
  // Letters copy mode has uses for among them (it went to a "jump forward" at the f).
  for (const [typed, printed] of [['echo from-the-fgnqrt', 'from-the-fgnqrt'], [`${ESC}[200~echo pasted-whole${ESC}[201~`, 'pasted-whole']] as const) {
    await up();
    pty.write(id, typed);
    await sleep(300);
    pty.write(id, '\r');
    await until(() => screen().includes(printed));
    assert.ok(screen().includes(`$ echo ${printed}`), screen().join('\n'));
    assert.equal(format('#{pane_in_mode}'), '0');
  }
  // Escape only brings the last line back.
  await up();
  pty.write(id, ESC);
  await until(() => format('#{pane_in_mode}') === '0');
  await run('echo after-escape', 'after-escape');
});

test('a reply goes in as a paste from the moment its program asks for pastes', inTmux, async () => {
  const { id, screen } = await kept('mozel-reply');
  pty.write(id, "stty raw -echo; printf '\\033[?2004hrea%s' dy; head -c 18 | od -An -c; stty sane\r");
  await until(() => pty.scrollback(id).includes('ready'));
  pty.reply(id, 'early');
  await until(() => screen().join('').replace(/\s+/g, '').includes('033[200~early033[201~\\r'));
});

test('a Control-drag and a right click make nothing of tmux’s own', inTmux, async () => {
  const { id, screen, format, run } = await kept('mozel-mouse');
  await run('clear; echo quiet', 'quiet');
  // The button with Control goes down, moves and comes up; then the right button.
  for (const report of ['[<16;10;10M', '[<48;30;14M', '[<16;30;14m', '[<2;40;12M', '[<2;40;12m']) pty.write(id, `${ESC}${report}`);
  await sleep(500);
  assert.equal(format('#{window_panes}'), '1');
  assert.deepEqual(screen().filter((row) => row !== ''), ['quiet', '$']);
});

test('a session in tmux ended right after it began is gone: no shell takes its place', inTmux, async () => {
  const { id } = await kept('mozel-short');
  pty.kill(id);
  await until(() => pty.get(id)?.status === 'exited' || pty.get(id)?.tmux === null);
  assert.deepEqual([pty.get(id)?.status, pty.get(id)?.tmux], ['exited', 'mozel-short']);
  await until(() => !tmux('list-sessions', '-F', '#{session_name}').split('\n').includes('mozel-short'));
});

test('the folder a shell is in is known though the shell says nothing of it, in tmux and without', async () => {
  const work = path.join(home, 'work');
  mkdirSync(path.join(work, 'in ner'), { recursive: true });
  symlinkSync(work, path.join(home, 'by-another-name'));
  for (const name of [undefined, ...(TMUX === null ? [] : ['mozel-folder'])]) {
    const { id } = pty.create({ preset: shell, cwd: path.join(home, 'by-another-name'), tmuxName: name });
    await until(() => pty.scrollback(id).includes('$ '));
    // The folder it was started in keeps the name it was given.
    assert.equal(await pty.folder(id), path.join(home, 'by-another-name'));
    pty.write(id, 'cd "in ner"; echo gone-$((1+1))\r');
    await until(() => pty.scrollback(id).includes('gone-2'));
    assert.equal(await pty.folder(id), path.join(work, 'in ner'), name ?? 'without tmux');
    assert.equal(pty.get(id)?.cwd, path.join(work, 'in ner'));
  }
});

test('a folder whose name tmux would read as a format is the folder the shell starts in', inTmux, async () => {
  for (const [name, at] of [['C#Samples', 'mozel-hash'], ['a #(touch owned) #{pid} ##', 'mozel-format']] as const) {
    const folder = path.join(home, name);
    mkdirSync(folder, { recursive: true });
    const { id } = pty.create({ preset: shell, cwd: folder, tmuxName: at });
    await until(() => pty.scrollback(id).includes('$ '));
    assert.equal(tmux('display-message', '-p', '-t', `=${at}:`, '#{pane_current_path}'), folder);
    pty.kill(id);
  }
});

test('what ran on in tmux without a tab is found at the next start; what only waited, and a private terminal, end', inTmux, async () => {
  const one = new PtyManager(quiet, path.join(home, 'one'));
  const begin = async (name: string, line = ''): Promise<string> => {
    const { id } = one.create({ preset: shell, cwd: home, tmuxName: name });
    await until(() => one.scrollback(id).includes('$ '));
    if (line) one.write(id, `${line}\r`);
    // Under way: the program in front, or the word after the one put behind.
    if (line) await until(() => tmux('display-message', '-p', '-t', `=${name}:`, '#{pane_current_command}') === 'sleep' || one.scrollback(id).includes('put-2'));
    return id;
  };
  const fates: Record<string, 'keep' | 'if-idle' | 'end'> = {
    [await begin('mozel-tab')]: 'keep',
    [await begin('mozel-server', 'sleep 300')]: 'if-idle',
    [await begin('mozel-behind', 'sleep 301 & cd /; echo put-$((1+1))')]: 'if-idle',
    [await begin('mozel-idle')]: 'if-idle',
    [await begin('mozel-private', 'sleep 302')]: 'end',
  };
  await one.settleKept((id) => fates[id]!);
  await one.disposeAndWait(2000);
  const names = (): string[] => tmux('list-sessions', '-F', '#{session_name}').split('\n').filter((name) => /^mozel-(tab|server|behind|idle|private)$/.test(name)).sort();
  await until(() => names().length === 3);
  assert.deepEqual(names(), ['mozel-behind', 'mozel-server', 'mozel-tab']);

  const next = new PtyManager(quiet, path.join(home, 'one'));
  await next.loadTmuxSessions();
  const again = next.create({ preset: shell, cwd: home, tmuxName: 'mozel-tab' });
  const left = (await next.unclaimed()).sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(left.map((entry) => [entry.name, entry.cwd]), [['mozel-behind', '/'], ['mozel-server', home]]);
  next.kill(again.id);
  await next.disposeAndWait(2000);

  // Another profile's sessions on the same server are its own; those of a Mozel that marked none are taken up where a program runs.
  tmux('set-option', '-u', '-t', '=mozel-server:', '@mozel');
  const other = new PtyManager(quiet, path.join(home, 'other'));
  await other.loadTmuxSessions();
  assert.deepEqual((await other.unclaimed()).map((entry) => entry.name), ['mozel-server']);
  await other.disposeAndWait(2000);
});

test('a session taken up at the next start keeps its size: its program is not told of another one meanwhile', inTmux, async () => {
  const one = new PtyManager(quiet, path.join(home, 'sized'));
  const begun = one.create({ preset: shell, cwd: home, tmuxName: 'mozel-sized', size: { cols: 123, rows: 41 } });
  const screen = (): string => tmux('capture-pane', '-p', '-t', '=mozel-sized:');
  await until(() => screen().includes('$'));
  one.write(begun.id, "trap 'echo told-of-a-size' WINCH; clear; echo is-$((1+1))\r");
  await until(() => screen().includes('is-2'));
  await one.disposeAndWait(2000);

  const next = new PtyManager(quiet, path.join(home, 'sized'));
  await next.loadTmuxSessions();
  const again = next.create({ preset: shell, cwd: home, tmuxName: 'mozel-sized' });
  await until(() => tmux('display-message', '-p', '-t', '=mozel-sized:', '#{session_attached}') === '1');
  next.write(again.id, 'echo goes-on\r');
  await until(() => screen().includes('\ngoes-on'));
  const shown = screen();
  next.kill(again.id);
  await next.disposeAndWait(2000);
  assert.deepEqual([again.cols, again.rows], [123, 41]);
  assert.ok(!shown.includes('told-of-a-size'), shown);
});

test('Find looks through the history tmux keeps, and brings each match into view', inTmux, async () => {
  const { id, format, run } = await kept('mozel-find');
  await run('clear; echo a-pear; seq 1 200; echo two-pears pear; seq 1 40; echo that-is-all', 'that-is-all');
  const seen: Array<[number, number, boolean]> = [];
  for (const [forward, next] of [[true, false], [true, true], [true, true], [false, true]] as const) {
    const found = await pty.findInPane(id, 'PEAR', forward, next);
    assert.ok(found);
    // What is in view: the screen, or as many rows as it is scrolled up by.
    const [height, up] = format('#{pane_height} #{scroll_position}').split(' ').map(Number);
    const shown = tmux('capture-pane', '-p', '-S', String(-(up || 0)), '-E', String(height! - 1 - (up || 0)), '-t', '=mozel-find:').split('\n');
    seen.push([found.index, found.matches, shown[found.row]!.startsWith(found.until) && /pear$/i.test(found.until)]);
  }
  // (Two on the command line, and the printed three; the last of them are the nearest above the screen.)
  assert.deepEqual(seen, [[6, 6, true], [1, 6, true], [2, 6, true], [1, 6, true]]);
  assert.equal(await pty.findInPane(id, 'plum', true, false), null);
});

test('Clear leaves the line with the cursor, at the top, and nothing above it in the history', inTmux, async () => {
  const { id, screen, format, run } = await kept('mozel-clear');
  await run('seq 1 200; echo all-printed', 'all-printed');
  pty.write(id, 'echo half');
  await until(() => screen().includes('$ echo half'));
  await pty.clearPane(id, 0);
  await until(() => screen()[0] === '$ echo half');
  assert.deepEqual(screen().filter((row) => row !== ''), ['$ echo half']);
  assert.equal(format('#{history_size}'), '0');
  pty.write(id, '-done\r');
  await until(() => screen()[2] === '$');
  assert.deepEqual(screen().slice(0, 3), ['$ echo half-done', 'half-done', '$']);
});
