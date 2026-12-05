// Restarting for an update is a quit like any other: with an agent in the middle of a turn it asks first, in the
// update's words; Cancel keeps everything; Restart puts everything away, installs the update, and the interrupted
// conversation goes on by itself when Mozel opens again. The updater is a stand-in (`MOZEL_UPDATER`: an update ready at
// once; installing it writes a line and quits), the agent is Claude Code's stand-in.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, question, type App } from './helpers.ts';

let mozel: App;
const GIT_ENV = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('an update’s restart asks while an agent works, puts everything away, and the conversation goes on after it', async () => {
  test.skip(true, 'decision 0015 phase 5 (0015 A3): the ask before a restart and the conversation that goes on after it are the engine’s; a T3 thread goes on in T3’s server; the engine’s task:create is refused since phase 1');
  test.setTimeout(150_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-update-')));
  const repo = path.join(base, 'atlas');
  mkdirSync(repo);
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(path.join(repo, 'README.md'), '# Atlas\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'first');
  const installed = path.join(base, 'installed.log');
  const profile = path.join(base, 'profile');
  const env = { ...GIT_ENV, MOZEL_AGENT_ENV: 'inherit', FAKE_CLAUDE_STORE: path.join(base, 'store'), FAKE_CLAUDE_STEP_MS: '2' };
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'], env: { ...env, MOZEL_QUIT_ASK: 'ask', MOZEL_UPDATER: installed } });
  const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  await bridge('settings:set', {
    notifications: { agentDone: false, replyBar: false },
    lightModel: false,
  });
  expect(await bridge('update:status')).toEqual({ phase: 'ready', version: 'stand-in' });
  const { taskId } = (await bridge('task:create', { prompt: 'say Ready.', presetId: 'claude', cwd: repo, isolation: 'local', start: { access: 'supervised' } })) as { taskId: string };
  type Task = { id: string; tabId: string | null; threadId: string | null };
  const task = async () => ((await bridge('task:list')) as Task[]).find((one) => one.id === taskId)!;
  await expect.poll(async () => (await task()).threadId, { timeout: 30_000 }).not.toBeNull();
  const { tabId, threadId } = await task();
  const status = async () => ((await bridge('agent:list')) as Array<{ id: string; status: string }>).find((one) => one.id === threadId)?.status;
  await expect.poll(status, { timeout: 30_000 }).toBe('idle');
  await bridge('agent:send', { threadId, text: 'wait 8000\nsay Too late.' });
  await expect.poll(status, { timeout: 20_000 }).toBe('working');

  // Asked in the update's words; Cancel keeps Mozel open, the agent at work, and the update not installed.
  await bridge('update:install');
  await expect(question(mozel)).toContainText('Restart Mozel to Update?');
  await expect(question(mozel)).toContainText('An agent is in the middle of a turn: restarting cuts it off. They go on by themselves when Mozel opens again.');
  await answer(mozel, 'Cancel');
  await expect(question(mozel)).toHaveCount(0);
  expect(await status()).toBe('working');
  expect(existsSync(installed)).toBe(false);
  // Restart: everything is put away, then the update is installed (the stand-in quits as Squirrel's restart would).
  const gone = new Promise<void>((resolve) => mozel.app.once('close', () => resolve()));
  await bridge('update:install');
  await answer(mozel, 'Restart');
  await gone;
  expect(readFileSync(installed, 'utf8')).toBe('installed\n');

  // The new Mozel: the turn says it was cut off, and its conversation has gone on without a press.
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'], env });
  await bridge('item:activate', { itemId: tabId });
  const here = mozel.chrome.locator(`.pane.active .cv[data-item="${tabId}"]`);
  await expect(here.locator('.cv-turn')).toHaveCount(3, { timeout: 30_000 });
  await expect(here.locator('.cv-turn').nth(1).locator('.cv-foot-word')).toHaveText('Cut off when Mozel closed');
  await expect(here.locator('.cv-turn').nth(2).locator('.cv-goal-turn')).toHaveText('Going on after Mozel closed');
});
