// A terminal drawn anew for a running session (a window of its own): the screen kept in main is written into it, and
// whatever the new terminal answers to that replay goes nowhere. tmux asks a terminal for its attributes and modes; if
// the replayed questions were answered again, the answers would stand at the prompt as typed text.
//
// zsh with a profile of the test's own (ZDOTDIR, a short prompt); tmux on a server of the test's own (TMUX_TMPDIR).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';

let mozel: App;
let base = '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-replay-')));
  const zdot = path.join(base, 'zdot');
  for (const dir of [zdot, path.join(base, 'tmux')]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(zdot, '.zshrc'), ['PROMPT="tp> "', 'RPROMPT=""', 'unset HISTFILE', ''].join('\n'));
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ZDOTDIR: zdot, SHELL: '/bin/zsh', TMUX_TMPDIR: path.join(base, 'tmux') } });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  try {
    execFileSync('/opt/homebrew/bin/tmux', ['-L', 'mozel', 'kill-server'], { env: { ...process.env, TMUX_TMPDIR: path.join(base, 'tmux') }, stdio: 'ignore' });
  } catch {
    /* none was started */
  }
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a tmux terminal moved to a window of its own types nothing by itself: its answers to the screen replayed there go nowhere', async () => {
  test.setTimeout(90_000);
  const { chrome } = mozel;
  const terminal = ((await bridge('settings:get')) as { terminal: Record<string, unknown> }).terminal;
  await bridge('settings:set', { terminal: { ...terminal, persistSessions: true } });
  const { itemId } = (await bridge('item:create', { kind: 'terminal', cwd: base })) as { itemId: string };
  await bridge('item:activate', { itemId });
  await expect.poll(async () => (await chrome.locator('.pane.active .term .xterm-rows > div').allInnerTexts()).some((row) => row.startsWith('tp>')), { timeout: 60_000 }).toBe(true);
  await chrome.waitForTimeout(1500);
  const opened = mozel.app.waitForEvent('window', { predicate: (page) => page.url().includes('/terminal.html') });
  await bridge('terminal:window', { itemId });
  const own = await opened;
  const rows = own.locator('.tmwin-body .xterm-rows > div');
  await expect.poll(async () => (await rows.allInnerTexts()).some((row) => row.startsWith('tp>')), { timeout: 20_000 }).toBe(true);
  await own.waitForTimeout(1500);
  // Nothing stands at the prompt but the prompt.
  expect((await rows.allInnerTexts()).filter((row) => row.startsWith('tp>')).map((row) => row.trim())).toEqual(['tp>']);
  await own.locator('.tmwin-body .xterm-screen').click();
  await own.keyboard.type('echo own-$((4+5))-window');
  await own.keyboard.press('Enter');
  await expect.poll(async () => (await rows.allInnerTexts()).filter((row) => row.trim() === 'own-9-window').length, { timeout: 20_000 }).toBe(1);
  expect((await rows.allInnerTexts()).filter((row) => row.includes('command not found'))).toEqual([]);
  const closed = own.waitForEvent('close');
  await bridge('item:close', { itemId });
  await closed;
});
