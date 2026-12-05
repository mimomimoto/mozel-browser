// Where a new terminal starts: home by default, a folder chosen in Settings › Terminal, or the project in front (home
// when there is none). And a fresh profile keeps sessions: its first terminal runs in Mozel's tmux where tmux is installed,
// and a shell of its own where tmux cannot start.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, type App } from './helpers.ts';

let mozel: App;
let folder = '';

type Snap = { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null }>; items: Record<string, { kind: string; cwd?: string; tmuxName?: string | null }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const frontCwd = async (): Promise<string | undefined> => {
  const now = (await bridge('state:get')) as Snap;
  const id = now.spaces.find((one) => one.id === now.activeSpaceId)?.activeItemId;
  const item = id ? now.items[id] : undefined;
  return item?.kind === 'terminal' ? item.cwd : undefined;
};
const newTerminal = async (): Promise<string | undefined> => {
  await bridge('palette:run', { action: { kind: 'command', command: 'new-terminal' }, mode: 'new' });
  await expect.poll(frontCwd).not.toBeUndefined();
  return frontCwd();
};
const frontTmux = async (): Promise<string | null | undefined> => {
  const now = (await bridge('state:get')) as Snap;
  const id = now.spaces.find((one) => one.id === now.activeSpaceId)?.activeItemId;
  return id ? now.items[id]?.tmuxName : undefined;
};
const HAS_TMUX = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].some((one) => existsSync(one));
const terminal = async () => ((await bridge('settings:get')) as { terminal: Record<string, unknown> }).terminal;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-term-start-')));
  folder = path.join(base, 'work');
  mkdirSync(folder);
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'] });
});

test.afterAll(async () => {
  await mozel?.close();
});

test('a new terminal starts at home by default, in a folder chosen in Settings, and at home for "Project" with none in front', async () => {
  expect((await terminal())['startIn']).toBe('home');
  expect((await terminal())['persistSessions']).toBe(true);
  expect(await newTerminal()).toBe(os.homedir());
  // The first terminal of the profile is kept by tmux (none where tmux is missing: a shell of its own).
  if (HAS_TMUX) expect(await frontTmux()).toMatch(/^mozel-/);
  await bridge('settings:set', { terminal: { ...(await terminal()), startIn: folder } });
  await bridge('palette:run', { action: { kind: 'url', url: 'about:blank' }, mode: 'new' });
  expect(await newTerminal()).toBe(folder);
  await bridge('settings:set', { terminal: { ...(await terminal()), startIn: 'project' } });
  await bridge('palette:run', { action: { kind: 'url', url: 'about:blank' }, mode: 'new' });
  expect(await newTerminal()).toBe(os.homedir());
});

test('Settings › Terminal offers Home, Project and Folder, the folder named beside them', async () => {
  await bridge('settings:set', { terminal: { ...(await terminal()), startIn: folder } });
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Terminal$/ }).click();
  const row = mozel.chrome.locator('.settings .setting-row', { hasText: /^Start in/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText('Home');
  await expect(row).toContainText('Project');
  await expect(row).toContainText('Folder');
  await expect(row.locator('.hint')).toHaveAttribute('title', folder);
  // Keep sessions is on, and says where the shells run.
  const keep = mozel.chrome.locator('.settings .setting-row', { hasText: /^Keep sessions/ });
  await expect(keep.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  await expect(keep.locator('.hint')).toContainText(HAS_TMUX ? 'tmux' : 'brew install tmux');
  await mozel.chrome.keyboard.press('Escape');
});

test('where tmux cannot start (its socket path too long for macOS), a new terminal is a shell of its own and works', async () => {
  test.skip(!HAS_TMUX, 'no tmux on this machine');
  test.setTimeout(90_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-term-start-')));
  const zdot = path.join(base, 'zdot');
  // A folder for tmux's socket whose path is longer than the 104 bytes a socket may have.
  const deep = path.join(base, 'x'.repeat(60), 'y'.repeat(40));
  for (const dir of [zdot, deep]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(zdot, '.zshrc'), ['PROMPT="ts> "', 'RPROMPT=""', 'unset HISTFILE', ''].join('\n'));
  const other = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ZDOTDIR: zdot, SHELL: '/bin/zsh', TMUX_TMPDIR: deep } });
  try {
    const call = (c: string, p?: unknown) => other.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
    const itemId = ((await call('item:create', { kind: 'terminal', cwd: base })) as { itemId: string }).itemId;
    await call('item:activate', { itemId });
    const rows = other.chrome.locator(`.pane[data-item="${itemId}"] .xterm-rows > div`);
    await expect.poll(async () => (await rows.allInnerTexts()).some((row) => row.startsWith('ts>')), { timeout: 30_000 }).toBe(true);
    await other.chrome.locator(`.pane[data-item="${itemId}"] .xterm-screen`).click();
    await other.chrome.keyboard.type('echo fell-$((2+3))-back');
    await other.chrome.keyboard.press('Enter');
    await expect.poll(async () => (await rows.allInnerTexts()).filter((row) => row.trim() === 'fell-5-back').length, { timeout: 20_000 }).toBe(1);
    const sessionId = ((await call('state:get')) as { items: Record<string, { sessionId: string }> }).items[itemId]!.sessionId;
    const session = ((await call('term:list')) as Array<{ id: string; tmux: string | null; status: string }>).find((one) => one.id === sessionId);
    expect(session?.tmux).toBeNull();
    expect(session?.status).not.toBe('exited');
  } finally {
    await other.close();
  }
});
