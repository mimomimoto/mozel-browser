// IPC handlers of the command palette and its suggestions, the sidebars' sheets, a tab's navigation (back, forward,
// reload, print, zoom, find), history, the folders Settings picks, and where the chrome's content area is.

import os from 'node:os';
import path from 'node:path';
import type { WebContents } from 'electron';
import type { PaletteAnswer, PaletteResult, PaletteMode, PaletteAction } from '../../shared/ipc.ts';
import { typedPath } from '../../shared/local-pages.ts';
import { SEARCH_ENGINE } from '../../shared/url.ts';
import type { HistoryStore } from '../history.ts';
import type { IpcRouter } from '../ipc.ts';
import type { SheetSide } from '../sheet-window.ts';
import type { Autofill } from '../autofill.ts';
import type { TaskManager } from '../tasks.ts';
import type { KeptThreads } from '../agent/kept-threads.ts';
import { paletteAnswer } from '../palette.ts';
import { Suggester } from '../suggest.ts';
import type { PasswordStore } from '../passwords.ts';
import type { PermissionBroker } from '../permissions.ts';
import type { SiteIcons } from '../site-icons.ts';
import { serviceSession } from '../sessions.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { ChromeWindow, WindowSet } from '../window-set.ts';
import type { T3Link } from '../t3/link.ts';
import { typedPlace, type TypedPlace } from '../typed-file.ts';
import type { WindowParts } from './types.ts';
import { roundRect } from './geometry.ts';
import type { AppAsker } from './window-making.ts';

/** What these handlers need from bootstrap. */
interface PaletteHandlerDeps {
  readonly settings: SettingsStore;
  readonly scaleRect: <T extends { x: number; y: number; width: number; height: number }>(rect: T) => T;
  readonly history: HistoryStore;
  readonly state: AppState;
  readonly windows: WindowSet<WindowParts>;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly openDialog: (options: Electron.OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>;
  readonly asker: AppAsker;
  readonly paletteDrafts: Map<string, string>;
  readonly dropPaletteDraft: () => void;
  readonly broker: PermissionBroker;
  readonly siteIcons: SiteIcons;
  readonly autofill: Autofill | null;
  readonly tabs: TabManager;
  readonly overlay: { show: (query: string, mode: PaletteMode, draft?: boolean) => void; hide: () => void; isVisible: () => boolean; showing: (mode: PaletteMode) => boolean };
  readonly t3: T3Link;
  readonly agents: KeptThreads;
  readonly tasks: TaskManager;
  readonly passwords: PasswordStore;
  readonly pageUrlOf: (itemId: string) => string;
  readonly showPalette: (mode: PaletteMode, query?: string) => void;
  readonly runPaletteAction: (action: PaletteAction, mode: PaletteMode) => void;
  readonly router: IpcRouter;
}

/** How long the words in the palette stand still before T3 is asked for them, and how long its answer is good for. */
const T3_ASK_MS = 120;
const T3_KEEP_MS = 10_000;

/**
 * Registers the palette's, the sheets' and navigation's handlers.
 */
export function registerPaletteHandlers(deps: PaletteHandlerDeps) {
  const {
    settings, scaleRect, history, state, windows, cur, openDialog, asker, paletteDrafts, dropPaletteDraft, broker, siteIcons, autofill, tabs,
    overlay, t3, agents, tasks, passwords, pageUrlOf, showPalette, runPaletteAction, router,
  } = deps;
  router.handle('terminal:pick-dir', async () => {
    const result = await openDialog({ properties: ['openDirectory', 'createDirectory'], title: 'Start new terminals in' });
    return { path: result.canceled ? null : (result.filePaths[0] ?? null) };
  });
  router.handle('notes:pick-dir', async () => {
    const result = await openDialog({ properties: ['openDirectory', 'createDirectory'], title: 'Boards folder' });
    const chosen = result.canceled ? null : (result.filePaths[0] ?? null);
    if (chosen) await settings.update({ notesDir: chosen });
    return { path: chosen };
  });
  router.handle('site:reset', ({ origin }) => broker.resetOrigin(origin));
  router.handle('nav:zoom', ({ itemId, action }) => tabs.zoom(action === 'reset' ? null : action === 'in' ? 0.5 : -0.5, itemId));

  router.handle('find:start', ({ itemId, text, forward, findNext }) => tabs.find(itemId, text, forward, findNext));
  router.handle('find:stop', ({ itemId, action }) => tabs.stopFind(itemId, action));

  // History's list goes by day: the pages visited last, not the ones visited most.
  router.handle('history:search', ({ query, limit }) => history.recent(limit, query));
  router.handle('history:remove', ({ url }) => history.remove(url));
  router.handle('history:clear', () => history.clear());
  // What stands on the stage while a page is on its way: the title the address had when it was visited or bookmarked,
  // and its site's icon. Read from this Mac's own history and icons; nothing is asked of the site.
  router.handle('history:known', ({ url }) => {
    const marked = state.listBookmarks().find((one) => one.url === url);
    return { title: marked?.title || history.get(url)?.title || '', icon: marked?.favicon ?? siteIcons.of(url) ?? null };
  });
  router.handle('input:keyed', () => asker.keyDriven());

  const suggester = new Suggester((url, init) => serviceSession().fetch(url, init));
  const withSiteIcon = (result: PaletteResult): PaletteResult => {
    if (result.favicon) return result;
    const action = result.action;
    const icon =
      action.kind === 'url'
        ? siteIcons.of(action.url)
        : action.kind === 'item'
          ? ((one) => (one?.kind === 'web' ? (one.favicon ?? (one.url ? siteIcons.of(one.url) : undefined)) : undefined))(state.getItem(action.itemId))
          : undefined;
    return icon ? { ...result, favicon: icon } : result;
  };
  router.handle('palette:suggest', async ({ query }) => {
    // Suggestions are always asked for, except in a private space: what is typed
    // there is not sent anywhere before the user presses Enter.
    if (state.getActiveSpace().private) return { query, suggestions: [] };
    return { query, suggestions: await suggester.suggest(SEARCH_ENGINE, query) };
  });
  // What T3 finds in its threads for the words (its own search) comes when it comes: the palette has its rows at once, from
  // what is known here, and Return never waits for another program. It asks once more when T3 has found something.
  let t3Found: { query: string; at: number; said: Array<{ threadId: string; title: string; snippet: string }> } = { query: '', at: 0, said: [] };
  let t3Timer: NodeJS.Timeout | null = null;
  let t3Asked = '';
  const askT3 = (query: string, palette: WebContents): void => {
    if (t3Timer) clearTimeout(t3Timer);
    t3Asked = query;
    t3Timer = setTimeout(() => {
      void t3.search(query).then(
        (hits) => {
          if (t3Asked !== query) return;
          t3Found = { query, at: Date.now(), said: hits.flatMap((hit) => (hit.line ? [{ threadId: hit.threadId, title: hit.line.title, snippet: hit.snippet }] : [])).slice(0, 4) };
          if (t3Found.said.length > 0 && !palette.isDestroyed()) palette.send('palette:more', { query });
        },
        () => undefined,
      );
    }, T3_ASK_MS);
  };
  router.handle('palette:query', ({ query, mode }, { sender }) => {
    // What ⌘T's field holds, kept for the next ⌘T in this space until something is run from it or Escape puts it away.
    if (mode === 'new' && overlay.showing('new') && sender === windows.ofContents(sender)?.parts?.overlay.webContents) {
      const spaceId = state.getActiveSpace().id;
      if (query.trim() === '') paletteDrafts.delete(spaceId);
      else paletteDrafts.set(spaceId, query);
    }
    const asksT3 = t3.whyNot() === null && mode === 'new' && query.trim().length >= 2 && !state.getActiveSpace().private;
    const found = asksT3 && t3Found.query === query && Date.now() - t3Found.at < T3_KEEP_MS;
    const t3Said = found ? t3Found.said : [];
    if (asksT3 && !found) askT3(query, sender);
    if (typedPath(query) === null) return answerFor(query, mode, t3Said, null);
    // The words may name a file of this Mac: the disk is asked before the rows are made, for the window they are typed in.
    const here = state.windowHere();
    return typedPlace(query, os.homedir()).then((place) => windows.within(here, () => answerFor(query, mode, t3Said, place)));
  });
  const answerFor = (query: string, mode: PaletteMode, t3Said: typeof t3Found.said, place: TypedPlace | null): PaletteAnswer => {
    const answer = paletteAnswer(query, mode, {
      t3Said,
      place,
      home: os.homedir(),
      // A file of this Mac is told as one. The tab in front says its split's pin where it is a pane: that is what Pin Tab sets.
      items: state
        .getActiveSpace()
        .itemIds.map((itemId) => state.getItem(itemId))
        .filter((x): x is NonNullable<typeof x> => x !== undefined)
        .map((item) => {
          if (item.kind !== 'web') return item;
          const file = state.fileOfPage(item.url);
          return { ...item, ...(file === null ? {} : { file }), ...(item.id === state.getActiveItem()?.id ? { pinned: state.isPinned(item.id) } : {}) };
        }),
      lastActive: (itemId) => state.lastActiveAt(itemId),
      quickChats: state.getActiveSpace().itemIds.filter((itemId) => { const one = state.getItem(itemId); return one?.kind === 'agent' && one.quick === true; }),
      projectOf: (itemId) => {
        const { groups, groupOf, splits } = state.getActiveSpace();
        const group = groups.find((one) => one.id === groupOf[splits.find((split) => split.itemIds.includes(itemId))?.id ?? itemId]);
        return group && group.root !== null ? group.name : null;
      },
      activeItemId: state.getActiveItem()?.id ?? null,
      favorites: [...state.listFavorites()],
      bookmarks: [...state.listBookmarks()],
      splits: state.getActiveSpace().splits.map((sp) => ({ id: sp.id, name: sp.name, titles: sp.itemIds.map((id) => state.getItem(id)?.title || 'Tab') })),
      closed: state.listClosed(),
      credentials: (() => {
        const active = state.getActiveItem();
        return active?.kind === 'web' ? passwords.forPageKnown(pageUrlOf(active.id)).filter((match) => match.exact).length : 0;
      })(),
      history: (q, limit) => history.search(q, limit),
      hosts: (prefix) => history.hostsStartingWith(prefix),
      // What was said in the conversations of this space (a conversation is a tab; another space's are not offered here, like its tabs).
      // A settled conversation has no tab: it is offered where its project has a folder, and comes back when taken.
      said: (q, limit) => {
        const here = new Set(state.getActiveSpace().itemIds);
        const roots = new Set(state.getActiveSpace().groups.map((group) => group.root));
        return agents
          .search(q, limit * 3)
          .map((hit) => {
            const settled = agents.thread(hit.threadId)?.settled != null && roots.has(tasks.ofThread(hit.threadId)?.root ?? '');
            return { itemId: state.findAgentItem(hit.threadId)?.id ?? '', title: hit.title, entry: hit.entry, line: hit.line, ...(settled ? { settled: hit.threadId } : {}) };
          })
          .filter((hit) => here.has(hit.itemId) || hit.settled !== undefined)
          .slice(0, limit);
      },
      suggestions: !state.getActiveSpace().private,
      searchTemplate: settings.get().searchTemplate,
      // The user's own scripts for the project of the conversation in front (its task's project, or its folder).
      scripts: (() => {
        const active = state.getActiveItem();
        if (active?.kind !== 'agent') return undefined;
        const root = tasks.ofThread(active.threadId)?.root ?? active.cwd;
        const list = settings.get().ownScripts.filter((script) => script.root === root).map(({ id, name, command }) => ({ id, name, command }));
        return list.length > 0 ? { project: path.basename(root), list } : undefined;
      })(),
    });
    // Each row of a site wears the site's icon where one was seen: an open tab its own, an address its site's.
    return { ...answer, results: answer.results.map((result) => withSiteIcon(result)) };
  };
  router.handle('palette:run', ({ action, mode }) => {
    dropPaletteDraft();
    runPaletteAction(action, mode);
  });
  // Escape: put away on purpose, so its text goes (a click elsewhere, another app or ⌘T again keeps it).
  router.handle('palette:close', () => {
    dropPaletteDraft();
    overlay.hide();
  });
  router.handle('palette:size', ({ height }, { sender }) => windows.ofContents(sender)?.parts?.overlay.setHeight(height));
  // The sidebars' sheets (main/sheet-window.ts). The chrome page brings them out and folds them, and sends its store to
  // them; a sheet hands its actions to the chrome page and holds itself out while something opened from it is up.
  const sheetOf = (sender: WebContents): { chrome: ChromeWindow<WindowParts>; side: SheetSide } | null => {
    const chrome = windows.ofContents(sender);
    const sheets = chrome?.parts?.sheets;
    if (!chrome || !sheets) return null;
    const side = sheets.left.isMade() && sheets.left.webContents.id === sender.id ? 'left' : sheets.right.isMade() && sheets.right.webContents.id === sender.id ? 'right' : null;
    return side ? { chrome, side } : null;
  };
  const chromeOf = (sender: WebContents): ChromeWindow<WindowParts> => {
    const chrome = windows.ofContents(sender);
    if (!chrome || chrome.main.win.webContents.id !== sender.id) throw new Error('Rejected: not the chrome page');
    return chrome;
  };
  router.handle('sheet:show', ({ side, width, instant, stays }, { sender }) => chromeOf(sender).parts?.sheets[side].show(scaleRect({ x: 0, y: 0, width, height: 0 }).width, instant, stays));
  router.handle('sheet:folded', ({ side, folded }, { sender }) => chromeOf(sender).parts?.sheets[side].expect(folded));
  router.handle('sheet:hide', ({ side, instant }, { sender }) => chromeOf(sender).parts?.sheets[side].hide(instant));
  router.handle('sheet:mirror', ({ json, full }, { sender }) => {
    const sheets = chromeOf(sender).parts?.sheets;
    for (const one of sheets ? [sheets.left, sheets.right] : []) if (one.isMade() && !one.webContents.isDestroyed()) one.webContents.send('sheet:state', { json, full });
  });
  router.handle('sheet:ready', (_request, { sender }) => {
    const from = sheetOf(sender);
    if (!from) throw new Error('Rejected: not a sheet');
    from.chrome.main.send('sheet:wanted', { side: from.side });
  });
  router.handle('sheet:act', ({ name, args }, { sender }) => {
    const from = sheetOf(sender);
    if (!from) throw new Error('Rejected: not a sheet');
    from.chrome.main.send('sheet:act', { side: from.side, name, args });
  });
  router.handle('sheet:hold', ({ reason, on }, { sender }) => {
    const from = sheetOf(sender);
    if (!from) throw new Error('Rejected: not a sheet');
    from.chrome.parts?.sheets[from.side].hold(reason, on);
  });
  router.handle('sheet:field', ({ focused }, { sender }) => {
    const from = sheetOf(sender);
    if (!from) throw new Error('Rejected: not a sheet');
    from.chrome.parts?.sheets[from.side].field(focused);
  });
  router.handle('palette:show', ({ mode, query }) => showPalette(mode, query));

  router.handle('nav:back', ({ itemId }) => tabs.back(itemId));
  router.handle('nav:forward', ({ itemId }) => tabs.forward(itemId));
  router.handle('nav:reload', ({ itemId }) => tabs.retry(itemId));
  router.handle('nav:stop', ({ itemId }) => tabs.stop(itemId));

  router.handle('layout:bounds', (rect) => {
    const bounds = roundRect(scaleRect(rect));
    state.setStageBox(rect.width, rect.height);
    tabs.setBounds(bounds);
    cur()?.parts?.overlay.setBounds(bounds);
    // The tab's view moved: the list under its field would stand where the field was.
    autofill?.hideList();
  });
  router.handle('layout:panel', ({ panel, hand }) => {
    tabs.setPanel(panel !== null);
    if (hand) tabs.focusActive();
  });

}
