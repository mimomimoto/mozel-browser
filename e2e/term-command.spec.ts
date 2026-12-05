// A command asked for in words in a terminal: Edit › Ask for a Command… opens a field over the terminal; Return asks
// Mozel's own AI for one-shot asks and shows the line it proposes; Return again types it at the prompt and runs nothing,
// until the user's own Return in the shell. An answer of two lines is refused. The ask is a short thread of the host's
// (T3 Code's stand-in, e2e/fixtures/t3-fake.mjs; docs/SECURITY.md, "AI only through a host"), never a program of this
// Mac's; without the host it says so.
//
// zsh with a profile of the test's own (ZDOTDIR, a short prompt), as the other terminal suites have: a prompt that
// shortens each folder of the path by looking at its siblings can take minutes in the system's temporary folder, past
// the 60 s wait below.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
const GIT_ENV = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a command asked for in words is asked of the host, proposed, typed at the prompt and not run until the user’s Return', async () => {
  test.setTimeout(120_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-ask-')));
  const repo = path.join(base, 'atlas');
  mkdirSync(path.join(repo, 'src'), { recursive: true });
  for (const name of ['a.ts', 'b.ts', 'c.ts']) writeFileSync(path.join(repo, 'src', name), '\n');
  git(repo, 'init', '--quiet', '-b', 'main');
  const zdot = path.join(base, 'zdot');
  mkdirSync(zdot);
  writeFileSync(path.join(zdot, '.zshrc'), ['PROMPT="tp> "', 'RPROMPT=""', 'unset HISTFILE', ''].join('\n'));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...GIT_ENV, ZDOTDIR: zdot, SHELL: '/bin/zsh', MOZEL_AGENT_ENV: 'inherit', MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  const { itemId } = (await bridge('item:create', { kind: 'terminal', cwd: repo })) as { itemId: string };
  await bridge('item:activate', { itemId });
  const term = chrome.locator('.pane.active .term');
  const rows = term.locator('.xterm-rows');
  await expect(term.locator('.xterm')).toBeVisible();
  // A line printed before: the ask carries the terminal's last lines.
  await term.locator('.xterm').click();
  await chrome.keyboard.type('echo before-the-ask');
  await chrome.keyboard.press('Enter');
  // The shell has started and run it (its output under the line): on a loaded machine a login shell takes seconds.
  await expect.poll(async () => (await rows.innerText()).split('\n').filter((line) => /^before-the-ask\s*$/.test(line)).length, { timeout: 60_000 }).toBe(1);

  // Without the host: said in the field, naming the setting; nothing else is asked.
  await menuCommand(mozel, 'Ask for a Command…');
  const field = term.locator('.term-ask-field');
  await expect(field).toBeFocused();
  await field.fill('count the files in src');
  await field.press('Enter');
  await expect(term.locator('.term-ask-failed')).toHaveText(/^T3 Code is off: turn it on above\. Mozel’s own AI for one-shot asks is set in Settings › Agents$/, { timeout: 30_000 });
  await field.press('Escape');
  await expect(term.locator('.term-ask')).toHaveCount(0);
  expect(fake.commands.filter((one) => one['type'] === 'launchThread')).toHaveLength(0);

  // With the host paired: one short thread of the host's, on the default choice, answered in the shape.
  await bridge('settings:set', { t3: true });
  await bridge('t3:pair', { link: fake.pairingLink() });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');
  await term.locator('.xterm').click();
  fake.nextAnswer(JSON.stringify({ command: 'ls src | wc -l', says: 'Counts the files there.' }));
  await menuCommand(mozel, 'Ask for a Command…');
  await expect(field).toBeFocused();
  await field.fill('count the files in src');
  await field.press('Enter');
  await expect(term.locator('.term-ask-command')).toHaveText('ls src | wc -l', { timeout: 30_000 });
  await expect(term.locator('.term-ask-note')).toHaveText('Counts the files there. · by Claude · Claude Haiku 5.5');
  const launched = fake.commands.filter((one) => one['type'] === 'launchThread');
  expect(launched).toHaveLength(1);
  expect(launched[0]!['title']).toBe('Mozel asks: a command for atlas');
  expect(launched[0]!['generateTitle']).toBe(false);
  expect(launched[0]!['runtimeMode']).toBe('approval-required');
  expect((launched[0]!['modelSelection'] as { instanceId: string }).instanceId).toBe('claudeAgent');
  const text = (launched[0]!['initialMessage'] as { text: string }).text;
  expect(text).toContain('count the files in src');
  expect(text).toContain('before-the-ask');
  expect(text).toContain('Answer with one JSON object and nothing else, of this shape:');
  // Return again: typed at the prompt, the field gone, the keyboard back in the terminal, and nothing run.
  await field.press('Enter');
  await expect(term.locator('.term-ask')).toHaveCount(0);
  await expect(rows).toContainText('ls src | wc -l');
  await expect(term.locator('.xterm-helper-textarea')).toBeFocused();
  await chrome.waitForTimeout(800);
  expect((await rows.innerText()).split('\n').filter((line) => /^\s*3\s*$/.test(line))).toHaveLength(0);
  // The user's own Return runs it.
  await chrome.keyboard.press('Enter');
  await expect.poll(async () => (await rows.innerText()).split('\n').some((line) => /^\s*3\s*$/.test(line)), { timeout: 10_000 }).toBe(true);

  // An answer of two lines is refused, said in the field; Escape leaves it and types nothing.
  fake.nextAnswer(JSON.stringify({ command: 'ls\npwd', says: 'Two lines.' }));
  await menuCommand(mozel, 'Ask for a Command…');
  await field.fill('show several lines');
  await field.press('Enter');
  await expect(term.locator('.term-ask-failed')).toHaveText('Claude · Claude Haiku 5.5 did not give one command line', { timeout: 30_000 });
  await field.press('Escape');
  await expect(term.locator('.term-ask')).toHaveCount(0);
});
