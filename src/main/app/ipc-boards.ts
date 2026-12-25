// IPC handlers of boards and the folder they are kept in (watched while a board is open), of the windows that show
// one thing (little windows, a conversation's, a review's or a terminal's own window), the iOS Simulator and step
// recordings, links for other apps, and what Settings shows about the app.

import path from 'node:path';
import { shell, app, clipboard } from 'electron';
import type { BoardItem, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { displayHost } from '../../shared/url.ts';
import type { IpcRouter } from '../ipc.ts';
import { boardName } from '../board-chat.ts';
import type { TaskManager } from '../tasks.ts';
import { Simulator } from '../simulator.ts';
import type { Recordings } from '../recordings.ts';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import type { KeptThreads } from '../agent/kept-threads.ts';
import { findProgram, agentEnvironment } from '../agent/shell-env.ts';
import type { LittleWindows } from '../little.ts';
import type { SideWindows } from '../conversation-window.ts';
import { perfReport, mark } from '../perf.ts';
import { type FSWatcher, watch } from 'node:fs';
import { itemTitle } from '../../shared/items.ts';
import { serializeBoard, emptyBoard, BOARD_FILE, parseBoard } from '../../shared/board.ts';
import { companionOf, boardCompanion } from '../../shared/board-ai.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { ChromeWindow } from '../window-set.ts';
import type { WindowParts } from './types.ts';

/** What these handlers need from bootstrap. */
interface BoardHandlerDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly saveDialog: (options: Electron.SaveDialogOptions) => Promise<Electron.SaveDialogReturnValue>;
  readonly front: () => ChromeWindow<WindowParts> | null;
  readonly recordings: Recordings;
  readonly openPathFrom: (cwd: string, rawPath: string) => Promise<void>;
  readonly sideWindows: SideWindows;
  readonly little: LittleWindows;
  readonly openExternal: (url: string) => void;
  readonly keepFromOutside: (itemId: string) => void;
  readonly agents: KeptThreads;
  readonly tasks: TaskManager;
  readonly router: IpcRouter;
}

/**
 * Registers these handlers; returns `createBoard`, which the menu and the sidebar use too.
 */
export function registerBoardHandlers(deps: BoardHandlerDeps) {
  const {
    userData, settings, state, cur, send, saveDialog, front, recordings, openPathFrom, sideWindows, little, openExternal, keepFromOutside, agents, tasks,
    router,
  } = deps;
  /**
   * The folder boards are kept in (Settings › Terminal, else Mozel's own `notes` folder in the profile). Notes written
   * by older builds stay there as Markdown files, and the folder keeps its name on disk so that nothing the user wrote
   * moves.
   */
  const notesDir = (): string => settings.get().notesDir ?? path.join(userData, 'notes');
  /** A board: a file in that folder (shared/board.ts), opened as a board tab (components/board-pane.ts). */
  const createBoard = async (): Promise<string> => {
    const dir = notesDir();
    await mkdir(dir, { recursive: true });
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const base = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}`;
    // The name is taken as the file is made: two boards asked for at once would both find it free.
    let name = `${base}.board`;
    const make = (): Promise<boolean> =>
      writeFile(path.join(dir, name), serializeBoard(emptyBoard()), { flag: 'wx' }).then(
        () => true,
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'EEXIST') return false;
          throw error;
        },
      );
    for (let i = 2; !(await make()); i += 1) name = `${base} (${i}).board`;
    const file = path.join(dir, name);
    await writeFile(path.join(dir, companionOf(name)), boardCompanion(emptyBoard(), name.replace(/\.board$/, '')));
    const project = state.landingProject();
    const item = state.createBoardItem({ path: file, title: name.replace(/\.board$/, '') });
    state.landByMode(item.id, project);
    return item.id;
  };
  router.handle('board:new', async () => ({ itemId: await createBoard() }));
  /**
   * Board tabs closed a moment ago, by their file: a tab closed inside the 400 ms its board waits before it writes (Close Tab
   * in the menu closes it here at once) sends that last write after its item is gone, and it is taken for a while.
   */
  const closedBoards = new Map<string, string>();
  // A board's file, whole: only a board tab's own file is read or written, never a path the page names.
  const boardOf = (itemId: string): BoardItem => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'board' || !BOARD_FILE.test(item.path)) throw new Error('That board is gone');
    return item;
  };
  /** One reading or writing of a file at a time: read while it is being written, a board is empty, or half of one. */
  const underWay = new Map<string, Promise<unknown>>();
  const inTurn = <T>(file: string, run: () => Promise<T>): Promise<T> => {
    const mine = (underWay.get(file) ?? Promise.resolve()).then(run, run);
    underWay.set(file, mine);
    const done = (): void => {
      if (underWay.get(file) === mine) underWay.delete(file);
    };
    mine.then(done, done);
    return mine;
  };
  router.handle('board:read', async ({ itemId }) => {
    const { path: file } = boardOf(itemId);
    try {
      return { text: await inTurn(file, () => readFile(file, 'utf8')) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      throw new Error(`its file is not there (${file})`, { cause: error });
    }
  });
  router.handle('board:write', async ({ itemId, text }) => {
    const closed = closedBoards.get(itemId);
    const item = closed !== undefined && BOARD_FILE.test(closed) && state.getItem(itemId) === undefined ? { path: closed } : boardOf(itemId);
    await inTurn(item.path, () => writeFile(item.path, text, 'utf8'));
    // Its companion for people and AI agents (`X.board.md`, shared/board-ai.ts), written beside it with each save.
    const read = parseBoard(text);
    if (!read.problem) await writeFile(companionOf(item.path), boardCompanion(read.board, boardName(item.path))).catch((error: unknown) => console.warn('[board] the companion could not be written:', error instanceof Error ? error.message : error));
  });
  // A board's file is watched while its tab is open: what another program writes into it (a script, git) comes up on
  // the board, and a file that is no board any more says so there. The folder is watched, not the file: a program that
  // writes by replacing the file would leave a watcher on the old one deaf.
  const boardWatchers = new Map<string, FSWatcher>();
  /** The board tabs of the last look, by their file: one that is gone now goes to `closedBoards` for 10 s. */
  const boardFiles = new Map<string, string>();
  const watchBoards = (): void => {
    const live = new Map(state.listItems().filter((item): item is BoardItem => item.kind === 'board').map((item) => [item.id, item]));
    for (const [itemId, file] of boardFiles) {
      if (live.has(itemId)) continue;
      boardFiles.delete(itemId);
      closedBoards.set(itemId, file);
      setTimeout(() => closedBoards.delete(itemId), 10_000).unref();
    }
    for (const [itemId, item] of live) boardFiles.set(itemId, item.path);
    for (const [itemId, watcher] of boardWatchers) {
      if (live.has(itemId)) continue;
      watcher.close();
      boardWatchers.delete(itemId);
    }
    for (const [itemId, item] of live) {
      if (boardWatchers.has(itemId)) continue;
      try {
        const name = path.basename(item.path);
        const watcher = watch(path.dirname(item.path), (_event, changed) => {
          if (changed === null || changed.toString() === name) send('board:changed', { itemId });
        });
        watcher.on('error', () => undefined);
        boardWatchers.set(itemId, watcher);
      } catch {
        // A folder that is gone cannot be watched: the board says so when it is read.
      }
    }
  };
  state.on('change', watchBoards);
  watchBoards();
  // Settings › Terminal: the boards folder (and older notes) opened in Finder, so that the user knows where they are.
  router.handle('notes:show', async () => {
    const dir = notesDir();
    await mkdir(dir, { recursive: true });
    const problem = await shell.openPath(dir);
    if (problem) throw new Error(problem);
  });
  /** The page's answer to "write what changed a moment ago" (asked before the app goes, further down). */
  router.handle('boards:kept', ({ left }) => cur()?.kept?.(left));
  router.handle('little:info', ({ itemId }) => {
    const item = state.getItem(itemId);
    const url = item?.kind === 'web' ? item.url : '';
    return { title: item ? itemTitle(item) : '', url, host: url ? displayHost(url) : '' };
  });
  // The iOS Simulator beside the conversation: Xcode's own xcrun, on the Mac only.
  const simulator = new Simulator({ program: () => (process.platform !== 'darwin' ? Promise.resolve(null) : findProgram('xcrun')), environment: agentEnvironment });
  router.handle('simulator:devices', () => simulator.devices());
  // A conversation's recordings: how many steps each turn has, one step, a turn's saved as an animated PNG where the user says.
  router.handle('recording:counts', ({ threadId }) => recordings.counts(threadId));
  router.handle('recording:step', ({ threadId, turnId, n }) => recordings.step(threadId, turnId, n));
  router.handle('recording:save', async ({ threadId, turnId }) => {
    const title = (agents.thread(threadId)?.title ?? 'A conversation').replace(/[/\\:*?"<>|]+/g, ' ').slice(0, 80).trim() || 'A conversation';
    const chosen = await saveDialog({ defaultPath: path.join(app.getPath('downloads'), `Steps of ${title}.png`), filters: [{ name: 'Animated PNG', extensions: ['png'] }] });
    if (chosen.canceled || !chosen.filePath) return { path: null };
    await writeFile(chosen.filePath, await recordings.animation(threadId, turnId));
    return { path: chosen.filePath };
  });
  router.handle('simulator:frame', ({ udid }) => simulator.frame(udid));
  router.handle('simulator:boot', ({ udid }) => simulator.boot(udid));
  router.handle('conversation:window', ({ itemId }) => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'agent') throw new Error('Only a conversation opens in a window of its own');
    sideWindows.show('conversation', itemId, item.title);
  });
  router.handle('review:window', ({ taskId }) => {
    const task = tasks.get(taskId);
    if (!task || task.archivedAt !== null) throw new Error('That task is no longer there');
    sideWindows.show('review', taskId, task.title);
  });
  // What a review's own window hands to the main window: the tab comes to the front there first.
  router.handle('review:in-main', ({ what, itemId, text }) => {
    if (itemId !== undefined) {
      if (!state.getItem(itemId)) return;
      state.activateItem(itemId);
    }
    front();
    send('review:handed', { what, ...(itemId !== undefined ? { itemId } : {}), ...(text !== undefined ? { text } : {}) });
  });
  // A terminal moves to a window of its own, and back (closing that window brings it back too).
  router.handle('terminal:window', ({ itemId }) => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal') throw new Error('Only a terminal moves to a window of its own');
    sideWindows.show('terminal', itemId, item.title);
  });
  router.handle('terminal:back', ({ itemId }) => {
    sideWindows.close('terminal', itemId);
    if (state.getItem(itemId)?.kind !== 'terminal') return;
    state.activateItem(itemId);
    front();
  });
  router.handle('little:keep', ({ itemId }) => {
    little.keep(itemId);
    if (state.getItem(itemId)) keepFromOutside(itemId);
  });
  router.handle('little:copy', ({ itemId }) => {
    const item = state.getItem(itemId);
    if (item?.kind === 'web') void clipboard.writeText(state.addressOutside(item.url));
  });
  router.handle('little:close', ({ itemId }) => little.close(itemId));
  router.handle('external:open', ({ url }) => openExternal(url));
  // A run from source cannot make itself the default.
  router.handle('app:default-browser', ({ set }) => {
    if (set && app.isPackaged) {
      app.setAsDefaultProtocolClient('http');
      app.setAsDefaultProtocolClient('https');
    }
    return { isDefault: app.isDefaultProtocolClient('http') && app.isDefaultProtocolClient('https'), packaged: app.isPackaged };
  });
  // The notices the build carries: beside the archive in a packaged app (scripts/package.mjs), in dist/ from source.
  router.handle('app:show-licences', () => {
    const notices = app.isPackaged ? path.join(process.resourcesPath, 'THIRD_PARTY_NOTICES.md') : path.join(app.getAppPath(), 'dist', 'THIRD_PARTY_NOTICES.md');
    return openPathFrom(path.dirname(notices), notices);
  });
  router.handle('app:perf', () => perfReport());
  router.handle('perf:mark', ({ name }) => mark(name));

  return { notesDir, createBoard };
}
