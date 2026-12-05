// Mozel has no editor and no notes: a file named in Mozel opens in the app the system has for it (main's
// `shell.openPath`; here a log stands in for it, `MOZEL_OPEN_PATH_LOG`), and a board is a tab of its own. A profile
// written by an older version opens without its editor tabs: one on a board file comes back as a board tab, the others
// are dropped and told once; the notes folder keeps its files.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { serializeBoard, emptyBoard } from '../src/shared/board.ts';
import { launchMozel, menuCommand, type App } from './helpers.ts';

let mozel: App;
let base = '';
let openedLog = '';
let notes = '';
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const openedPaths = (): string[] => (existsSync(openedLog) ? readFileSync(openedLog, 'utf8').split('\n').filter(Boolean) : []);
type Snap = { items: Record<string, { kind: string; id: string; title: string; path?: string }>; spaces: Array<{ itemIds: string[]; activeItemId: string | null }> };
const snap = async (): Promise<Snap> => (await bridge('state:get')) as Snap;

/** A profile from a version with the editor: a page, an editor on a file of a folder, an editor without a folder, an editor on a board, in one space. */
function oldProfile(profile: string, board: string, work: string): void {
  const items: Record<string, unknown> = {
    'p-1': { kind: 'web', id: 'p-1', url: 'about:blank', title: 'A page', favicon: null, pinned: false, loading: false, canGoBack: false, canGoForward: false, crashed: false, error: null, audible: false, muted: false, zoom: 100, asleep: false, poppedOut: false, customTitle: null, pinnedUrl: null },
    'ed-1': { kind: 'editor', id: 'ed-1', rootPath: work, filePath: 'src/app.ts', openFiles: ['src/app.ts', 'README.md'], title: 'app.ts', pinned: false },
    'ed-2': { kind: 'editor', id: 'ed-2', rootPath: null, filePath: null, openFiles: [], title: 'Editor', pinned: false },
    'ed-3': { kind: 'editor', id: 'ed-3', rootPath: path.dirname(board), filePath: path.basename(board), openFiles: [path.basename(board)], title: 'plan', pinned: true },
  };
  const state = {
    version: 1,
    spaces: [{ id: 'old-space', name: 'Old', glyph: '◆', accent: null, private: false, itemIds: ['p-1', 'ed-1', 'ed-2', 'ed-3'], activeItemId: 'ed-1', projectRoot: null, layout: null, splits: [], groups: [], groupOf: {} }],
    activeSpaceId: 'old-space',
    items,
    favorites: [],
    archived: [],
    lastActive: {},
    bookmarks: [],
    collapsedFolders: [],
  };
  mkdirSync(profile, { recursive: true });
  writeFileSync(path.join(profile, 'state.json'), JSON.stringify(state));
}

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-no-editor-')));
  openedLog = path.join(base, 'opened-paths.log');
  const work = path.join(base, 'work');
  mkdirSync(path.join(work, 'src'), { recursive: true });
  writeFileSync(path.join(work, 'src', 'app.ts'), 'export const app = 1;\n');
  writeFileSync(path.join(work, 'README.md'), '# Work\n');
  const profile = path.join(base, 'profile');
  // The notes folder an older version left: a note written by New Note, and a board.
  notes = path.join(profile, 'notes');
  mkdirSync(notes, { recursive: true });
  writeFileSync(path.join(notes, '2026-11-20 0930.md'), '# 2026-11-20 0930\n\nA note.\n');
  const board = path.join(notes, 'plan.board');
  writeFileSync(board, serializeBoard({ ...emptyBoard(), items: [{ id: 'n1', kind: 'note', x: 0, y: 0, w: 160, h: 96, text: 'Keep me', colour: 'yellow' }] }));
  oldProfile(profile, board, work);
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'], env: { MOZEL_OPEN_PATH_LOG: openedLog } });
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!.keyboard.press('Escape');
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('an old profile opens without its editor tabs: the board’s tab is a board, the others are gone and told once, the page stays, the note stays on disk', async () => {
  const { chrome } = mozel;
  const now = await snap();
  // No editor tab came back; the one on the board file is a board tab on that file, with its name and its pin.
  expect(Object.values(now.items).map((item) => item.kind).sort()).toEqual(['board', 'web']);
  expect(now.items['ed-3']).toEqual({ kind: 'board', id: 'ed-3', path: path.join(notes, 'plan.board'), title: 'plan', pinned: true });
  expect(now.spaces[0]!.itemIds).toEqual(['p-1', 'ed-3']);
  // The board is drawn in its own pane, with what the file holds, and says so in its status line.
  await chrome.locator(`.list .item[data-id="ed-3"]`).click();
  await expect(chrome.locator('.pane[data-kind="board"] .board-pane .board .board-view')).toBeVisible();
  await expect(chrome.locator('.board-shape .board-text')).toHaveText(['Keep me']);
  await expect(chrome.locator('.board-pane .statusbar')).toContainText('1 item');
  // The two tabs that could not come back are told once, in words that say where the files are.
  await expect(chrome.locator('.toast .toast-words')).toContainText('2 editor tabs were closed: Mozel has no editor any more');
  // Nothing the user wrote moved: the note and the board are where they were.
  expect(readdirSync(notes).sort()).toEqual(['2026-11-20 0930.md', 'plan.board']);
  // Written again, the file knows no editor.
  await expect.poll(() => readFileSync(path.join(mozel.userData, 'state.json'), 'utf8')).not.toContain('"editor"');
});

test('the menu bar, the palette and Settings name no editor and no note; New Board took New Note’s key and keeps the boards folder', async () => {
  const { chrome } = mozel;
  const labels = await mozel.app.evaluate(({ Menu }) => {
    const out: string[] = [];
    const walk = (items: Electron.MenuItem[]): void => {
      for (const item of items) {
        if (item.label) out.push(item.label);
        if (item.submenu) walk(item.submenu.items);
      }
    };
    walk(Menu.getApplicationMenu()?.items ?? []);
    return out;
  });
  for (const gone of ['New Editor', 'New Note', 'Open File…', 'Open Folder…', 'New File', 'Save All', 'Find in Files…', 'Go to Line…', 'Go to Symbol…', 'Wrap Lines', 'Ask the Agent About the Selection', 'Edit with the Agent…']) expect(labels, gone).not.toContain(gone);
  expect(await mozel.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.flatMap((top) => top.submenu?.items ?? []).find((item) => item.label === 'New Board')?.accelerator ?? null)).toBe('Control+Command+N');
  // Settings › General › Files: the boards folder, named as the folder the notes were kept in, with the way to it; no
  // autosave.
  await menuCommand(mozel, 'Settings…');
  await chrome.locator('.settings-nav .nav-item', { hasText: /^General$/ }).click();
  await expect(chrome.locator('.setting-row', { has: chrome.locator('.label', { hasText: /^Boards$/ }) })).toBeVisible();
  await expect(chrome.locator('.setting-row .label', { hasText: /^Autosave$/ })).toHaveCount(0);
  await expect(chrome.locator('.setting-row', { has: chrome.locator('.label', { hasText: /^Boards$/ }) }).locator('.hint')).toContainText('beside the notes of older versions');
  await expect(chrome.locator('.settings-nav .nav-item', { hasText: /Editor/ })).toHaveCount(0);
  await chrome.keyboard.press('Escape');
  // A new board lands in the same folder, beside the note.
  await menuCommand(mozel, 'New Board');
  await expect(chrome.locator('.pane[data-kind="board"] .board-view')).toBeVisible();
  await expect.poll(() => readdirSync(notes).filter((name) => name.endsWith('.board')).length).toBe(2);
});

test('a path named in a terminal opens in the app the system has for it, from the shell’s folder; a line is taken off; a path that is not there is refused in words', async () => {
  const { chrome } = mozel;
  const work = path.join(base, 'work');
  const { itemId } = (await bridge('item:create', { kind: 'terminal', cwd: work })) as { itemId: string };
  await expect(chrome.locator('.pane .xterm')).toBeVisible();
  const sessionId = await (async () => {
    const items = ((await bridge('state:get')) as { items: Record<string, { kind: string; sessionId?: string }> }).items;
    return items[itemId]!.sessionId!;
  })();
  // What ⌘-click on a path in the terminal asks of main (components/terminal.ts): the file, with the line after it.
  await bridge('term:open-path', { sessionId, path: 'src/app.ts:1' });
  expect(openedPaths()).toEqual([path.join(work, 'src', 'app.ts')]);
  await bridge('term:open-path', { sessionId, path: path.join(work, 'README.md') });
  expect(openedPaths().at(-1)).toBe(path.join(work, 'README.md'));
  await expect(bridge('term:open-path', { sessionId, path: 'src/missing.ts' })).rejects.toThrow(/is not there/);
  expect(openedPaths()).toHaveLength(2);
  // What the system would run when it is opened (a script, an app, a file marked executable) is shown in its folder instead.
  writeFileSync(path.join(work, 'run-me.command'), 'echo hi\n');
  writeFileSync(path.join(work, 'build'), '#!/bin/sh\n', { mode: 0o755 });
  mkdirSync(path.join(work, 'Thing.app'));
  // A link is judged by where it leads: one named like a text file that leads to the app is the app.
  symlinkSync(path.join(work, 'Thing.app'), path.join(work, 'Read me.txt'));
  for (const name of ['run-me.command', 'build', 'Thing.app', 'Read me.txt']) await bridge('term:open-path', { sessionId, path: name });
  expect(openedPaths().slice(2)).toEqual(['run-me.command', 'build', 'Thing.app', 'Read me.txt'].map((name) => `reveal ${path.join(work, name)}`));
  await expect(chrome.locator('.toast .toast-words').last()).toContainText('is shown in its folder, not opened');
  // The editor's channels are refused by the bridge.
  await expect(bridge('fs:read', { itemId, path: 'src/app.ts' })).rejects.toThrow();
  await expect(bridge('note:new')).rejects.toThrow();
  await expect(bridge('item:create', { kind: 'editor' })).rejects.toThrow();
});

test('a board closed right after a change keeps it: Close Tab from the menu does not wait for the moment its save comes', async () => {
  const { chrome } = mozel;
  const file = path.join(notes, 'plan.board');
  await chrome.locator('.list .item[data-id="ed-3"]').click();
  await expect(chrome.locator('.board-shape .board-text')).toHaveText(['Keep me']);
  // The note taken away, and the tab closed at once (well inside the 400 ms the board waits before it writes).
  await chrome.locator('.board-shape').first().click();
  await chrome.keyboard.press('Backspace');
  await menuCommand(mozel, 'Close Tab');
  await expect.poll(async () => (await snap()).items['ed-3'] ?? null).toBeNull();
  await expect.poll(() => (JSON.parse(readFileSync(file, 'utf8')) as { items: unknown[] }).items.length, { timeout: 5_000 }).toBe(0);
});
