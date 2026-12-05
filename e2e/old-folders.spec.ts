// The one-time tidy of what Mozel's retired engine left: on the first start after the change, a project folder that
// holds only the engine's conversations (agent tabs whose thread is no host's; the app closes such a tab when its
// conversation is gone, which leaves the folder empty with the engine's task records for it) is retired: kept in
// `retired-folders.json`, shown nowhere, nothing deleted, and back when that record is removed (a host-less folder is
// an ordinary folder on the left, with no Archive). A folder that holds anything else (here a terminal), or whose task
// of Mozel's is not the engine's (a terminal task), is left alone on the left. Host-less folders archived in Mozel's
// mark before are taken out of the Archived once: retired when they hold only what the engine left, else back on the
// left (here notes, with its page). A restart does not do it again (notes in the profile say it ran). The profile is
// seeded; no host is linked.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';

let mozel: App;
let base = '';
let userData = '';
let oldRoot = '';
let shellRoot = '';
let termRoot = '';
let notesRoot = '';
let goneRoot = '';
type Snap = { archivedProjects?: Array<{ root: string; hostId?: string | null }>; spaces: Array<{ groups: Array<{ id: string; root: string | null }> }>; items: Record<string, { kind: string }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const archivedRoots = async () => ((await snap()).archivedProjects ?? []).map((one) => one.root);
const left = () => mozel.chrome.locator('.sidebar:not(.sidebar-right) .list');
const launch = () => launchMozel(userData, { args: ['--use-mock-keychain'], env: { MOZEL_TIDY_OLD: '' } });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-old-folders-')));
  oldRoot = path.join(base, 'old-engine-work');
  shellRoot = path.join(base, 'shell-work');
  termRoot = path.join(base, 'terminal-task');
  mkdirSync(oldRoot);
  mkdirSync(shellRoot);
  mkdirSync(termRoot);
  notesRoot = path.join(base, 'notes');
  goneRoot = path.join(base, 'archived-engine-work');
  mkdirSync(notesRoot);
  mkdirSync(goneRoot);
  userData = path.join(base, 'profile');
  mkdirSync(userData);
  // Two folders: one with two of the engine's conversations (their threads are no host's), one with a terminal.
  const agent = (id: string, threadId: string, title: string) => ({ kind: 'agent', id, threadId, title, pinned: false, presetId: 'claude', cwd: oldRoot });
  writeFileSync(
    path.join(userData, 'state.json'),
    JSON.stringify({
      version: 1,
      spaces: [{ id: 'space-a', name: 'Work', glyph: null, icon: null, accent: null, private: false, itemIds: ['a0', 'a1', 's0', 'n0'], activeItemId: 's0', projectRoot: null, splits: [], groups: [{ id: 'g-old', name: 'old-engine-work', collapsed: false, favoriteId: null, root: oldRoot }, { id: 'g-shell', name: 'shell-work', collapsed: false, favoriteId: null, root: shellRoot }, { id: 'g-term', name: 'terminal-task', collapsed: false, favoriteId: null, root: termRoot }, { id: 'g-notes', name: 'notes', collapsed: false, favoriteId: null, root: notesRoot }, { id: 'g-gone', name: 'archived-engine-work', collapsed: false, favoriteId: null, root: goneRoot }], groupOf: { a0: 'g-old', a1: 'g-old', s0: 'g-shell', n0: 'g-notes' }, lens: null, order: 'arranged' }],
      activeSpaceId: 'space-a',
      items: {
        a0: agent('a0', 'th-0f3c9e2a', 'Refactor the parser'),
        a1: agent('a1', 'th-77ab01c4', 'Write the changelog'),
        s0: { kind: 'terminal', id: 's0', sessionId: 'sess-s0', title: 'zsh', pinned: false, presetId: 'shell', cwd: shellRoot, tmuxName: null },
        n0: { kind: 'web', id: 'n0', url: 'about:blank', title: 'Notes page', favicon: null, pinned: false, loading: false, canGoBack: false, canGoForward: false, crashed: false, error: null, audible: false, muted: false, zoom: 100, asleep: false, poppedOut: false, customTitle: null, pinnedUrl: null },
      },
      // Archived in Mozel's own mark before (from the left, or by the first tidy): notes with its page, and an engine's folder.
      archivedProjects: [{ root: notesRoot, name: 'notes', archivedAt: Date.UTC(2026, 10, 29), hostId: null }, { root: goneRoot, name: 'archived-engine-work', archivedAt: Date.UTC(2026, 10, 29), hostId: null }],
      favorites: [],
      archived: [],
      lastActive: {},
      bookmarks: [],
      collapsedFolders: [],
    }),
  );
  // Mozel's own task records from the retired engine: two of the engine's for the old folder, a terminal task for another.
  const task = (id: string, root: string, threadId: string | null) => ({ id, prompt: 'Do the thing', title: 'Do the thing', presetId: threadId ? 'claude' : 'shell', root, folder: root, repository: false, isolation: 'local', threadId, createdAt: Date.UTC(2026, 10, 20), phase: 'ready' });
  writeFileSync(path.join(userData, 'tasks.json'), JSON.stringify({ tasks: [task('t-a', oldRoot, 'th-0f3c9e2a'), task('t-b', oldRoot, 'th-77ab01c4'), task('t-c', termRoot, null), task('t-d', goneRoot, 'th-9a0b1c2d')] }));
  mozel = await launch();
});

test.afterAll(async () => {
  await mozel?.close();
});

const retiredRoots = (): string[] => {
  const file = path.join(userData, 'retired-folders.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { folders: Array<{ root: string }> }).folders.map((one) => one.root).sort() : [];
};

test('the first start retires the engine-only folders, takes the host-less ones out of the Archived, and leaves the rest on the left', async () => {
  await expect.poll(retiredRoots, { timeout: 15_000 }).toEqual([goneRoot, oldRoot].sort());
  // Out of the Archived, none archived any more; no toast.
  await expect.poll(archivedRoots).toEqual([]);
  await expect(mozel.chrome.locator('.toast', { hasText: /old folder/ })).toHaveCount(0);
  // Nothing deleted: the folders are still in the space, the terminal and the page still open.
  const now = await snap();
  expect(now.spaces[0]!.groups.map((one) => one.id).sort()).toEqual(['g-gone', 'g-notes', 'g-old', 'g-shell', 'g-term']);
  expect(['s0', 'n0'].every((id) => id in now.items)).toBe(true);
  // The left: the terminal's, the terminal task's and notes (back from the Archived) as ordinary folders; the retired
  // ones nowhere; nothing on the right.
  for (const id of ['g-shell', 'g-term', 'g-notes']) await expect(left().locator(`.tab-group[data-group="${id}"]`)).toBeVisible();
  for (const id of ['g-old', 'g-gone']) await expect(mozel.chrome.locator(`.sidebar .tab-group[data-group="${id}"]`)).toHaveCount(0);
  await expect(left().locator('.tab-group[data-group="g-notes"] .item[data-id="n0"]')).toBeVisible();
  await expect(mozel.chrome.locator('.sidebar-right .list .tab-group')).toHaveCount(0);
  expect(readFileSync(path.join(userData, 'tidied-old-folders'), 'utf8')).toMatch(/ 1\n$/);
  expect(readFileSync(path.join(userData, 'hostless-unarchived'), 'utf8')).toMatch(/retired 1 back 1\n$/);
});

test('a restart does not do it again; removing the record brings the retired folders back', async () => {
  await mozel.close();
  mozel = await launch();
  await expect(left().locator('.tab-group[data-group="g-notes"]')).toBeVisible({ timeout: 15_000 });
  await mozel.chrome.waitForTimeout(2_500);
  expect(retiredRoots()).toEqual([goneRoot, oldRoot].sort());
  await expect(mozel.chrome.locator('.sidebar .tab-group[data-group="g-old"]')).toHaveCount(0);
  // The record moved aside (as a person would to undo it): the folders stand on the left again.
  await mozel.close();
  renameSync(path.join(userData, 'retired-folders.json'), path.join(base, 'retired-folders.json.aside'));
  mozel = await launch();
  await expect(left().locator('.tab-group[data-group="g-old"]')).toBeVisible({ timeout: 15_000 });
  await expect(left().locator('.tab-group[data-group="g-gone"]')).toBeVisible();
});
