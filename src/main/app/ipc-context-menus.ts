// IPC handlers of the context menus elsewhere: a folder of tabs, a space, the strip's +, a pane; a project's icon and
// colour and the right sidebar's order; what plays; and the export and import of Mozel's data.

import path from 'node:path';
import { type MenuItemConstructorOptions, app, clipboard } from 'electron';
import { PROJECT_PAGES, PROJECT_PAGE_TITLE, ACCENTS, type WebItem, type EventChannel, type EventPayloads, type Favorite, type Bookmark, type PaletteMode } from '../../shared/ipc.ts';
import type { ProjectIconStore } from '../project-icons.ts';
import type { RightOrderStore } from '../right-order.ts';
import type { OrderMenu } from '../../shared/right-order.ts';
import { PICTURE_EXTENSIONS, type ProjectIcons } from '../../shared/project-icons.ts';
import type { IpcRouter } from '../ipc.ts';
import { destroyQuestion, type Question, type About } from '../../shared/ask.ts';
import { writeFile, readFile } from 'node:fs/promises';
import { fromPreset } from '../../shared/layout.ts';
import { markdownLink, itemTitle } from '../../shared/items.ts';
import type { SettingsStore } from '../settings.ts';
import { AppState } from '../state.ts';
import { writeJsonFileAtomic } from '../store.ts';
import { importableSettings } from '../settings-import.ts';
import type { TabManager } from '../tabs.ts';
import type { NowPlayingWatch } from '../now-playing.ts';
import type { ChromeWindow } from '../window-set.ts';
import type { AgentHostId } from '../../shared/agent-hosts.ts';
import type { ProjectSection } from '../../shared/project-sections.ts';
import { findOnPinboard } from '../../shared/pinboard.ts';
import type { WindowParts } from './types.ts';

/** Why a private space's projects keep the icon their folder has: such a space keeps nothing. */
const PRIVATE_ICON = 'A private space keeps nothing: change the icon from another space.';

/** What these handlers need from bootstrap. */
export interface ContextMenuDeps {
  readonly stateFile: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly orderItems: (order: OrderMenu) => MenuItemConstructorOptions[];
  readonly projectIcons: ProjectIconStore;
  readonly iconsView: () => ProjectIcons;
  readonly rightOrder: RightOrderStore;
  readonly openDialog: (options: Electron.OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>;
  readonly saveDialog: (options: Electron.SaveDialogOptions) => Promise<Electron.SaveDialogReturnValue>;
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly favoriteTab: (item: WebItem) => Favorite;
  readonly bookmarkTab: (item: WebItem, folder?: string | null, beforeId?: string) => Bookmark;
  readonly nowPlaying: NowPlayingWatch;
  readonly tabs: TabManager;
  readonly savePdf: (itemId: string) => Promise<string | null>;
  readonly openCompanion: (itemId: string) => string;
  readonly showPalette: (mode: PaletteMode, query?: string) => void;
  readonly askToClose: (itemId: string) => Promise<boolean>;
  readonly settledOf: (root: string, section?: ProjectSection) => Array<{ threadId: string; taskId: string; title: string; at: number }>;
  readonly settledMenu: (root: string, groupId?: string, section?: ProjectSection) => MenuItemConstructorOptions[];
  readonly archivedMenu: (root: string, groupId?: string, section?: ProjectSection) => MenuItemConstructorOptions[];
  readonly archiveProject: (root: string, section: ProjectSection) => Promise<void>;
  readonly openUrl: (input: string, itemId: string | undefined, background: boolean) => string;
  readonly removeSpace: (spaceId: string, evenLast?: boolean) => void;
  readonly hostOfRoot: (root: string) => AgentHostId | null;
  readonly pinboardItems: (what: { groupId: string }, section?: AgentHostId) => MenuItemConstructorOptions[];
  readonly router: IpcRouter;
  readonly bookmarkGroup: (groupId: string) => string[];
  readonly popupAt: (template: MenuItemConstructorOptions[], x: number, y: number, closed?: () => void) => void;
  stateFrozen: boolean;
}

/**
 * Registers the context menus' handlers.
 */
export function registerContextMenuHandlers(deps: ContextMenuDeps) {
  const {
    stateFile, settings, state, cur, send, orderItems, projectIcons, iconsView, rightOrder, openDialog, saveDialog, confirmed, favoriteTab,
    bookmarkTab, nowPlaying, tabs, savePdf, openCompanion, showPalette, askToClose, settledOf, settledMenu, archivedMenu, archiveProject, openUrl,
    removeSpace, hostOfRoot, pinboardItems, router, bookmarkGroup, popupAt,
  } = deps;
  /** The folder on disk a folder of tabs stands for, for its icon; refused for a plain folder, and in a private space. */
  const iconRoot = (groupId: string): string => {
    const space = state.listSpaces().find((one) => one.groups.some((group) => group.id === groupId));
    const root = space?.groups.find((group) => group.id === groupId)?.root ?? null;
    if (!space || root === null) throw new Error('That folder is no project.');
    if (space.private) throw new Error(PRIVATE_ICON);
    return root;
  };
  router.handle('project-icon:list', () => iconsView());
  router.handle('right-order:list', () => rightOrder.view());
  router.handle('right-order:set', ({ key, ids }) => rightOrder.set(key, ids));
  // The menu of a row that has none of its own (a bot's, a team's): Move Up and Move Down alone.
  router.handle('order:menu', ({ x, y, order }) => popupAt(orderItems(order), x, y));
  router.handle('project-icon:set', ({ groupId, icon, glyph }) => projectIcons.set(iconRoot(groupId), icon ? { icon } : glyph ? { glyph } : null));
  // The colour of a project's mark, by its folder on disk (as its icon), and of a folder's sign.
  router.handle('project-icon:colour', ({ groupId, colour }) => projectIcons.setColour(iconRoot(groupId), colour));
  router.handle('group:colour', ({ groupId, colour }) => state.setGroupColour(groupId, colour));
  // A picture: main's own dialog, pictures only; the file is read in main (main/project-icons.ts), never named by the page.
  router.handle('project-icon:upload', async ({ groupId }) => {
    iconRoot(groupId);
    const picked = await openDialog({ title: 'Upload Image', buttonLabel: 'Use Picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: [...PICTURE_EXTENSIONS] }] });
    const file = picked.canceled ? undefined : picked.filePaths[0];
    if (!file) return { outcome: 'canceled' as const, says: '', svg: false };
    // Asked again: the folder may have gone, or into a private space, while the dialog was up.
    return projectIcons.give(iconRoot(groupId), file);
  });
  // A file dropped on the picker: its path comes from the preload, which asked Electron for it (never through `invoke`).
  router.handle('project-icon:drop', ({ groupId, path: file }) => projectIcons.give(iconRoot(groupId), file));
  router.handle('group:context-menu', ({ groupId, x, y, hostId, ordinary, order }) => {
    // The section whose head was pressed: its archive, its settled and archived conversations, its pin.
    const section: ProjectSection = hostId ?? null;
    const space = state.listSpaces().find((s) => s.groups.some((g) => g.id === groupId));
    const group = space?.groups.find((g) => g.id === groupId);
    if (!space || !group) return;
    // A project's folder, unless it is drawn on the left as an ordinary folder (no linked host knows it): then what any
    // folder offers, and no Archive.
    const project = group.root !== null && ordinary !== true;
    // A project's folder: the list may show it alone, until the lock above the list (or Show Everything) ends that.
    const focused = space.lens?.kind === 'project' && space.lens.groupId === groupId;
    popupAt(
      [
        // A project under a host keeps its place by hand: Move Up and Move Down first.
        ...(order ? [...orderItems(order), { type: 'separator' as const }] : []),
        ...(project
          ? [focused ? { label: 'Show Everything', click: () => state.setLens(space.id, null) } : { label: 'Focus on This Project', click: () => state.setLens(space.id, { kind: 'project', groupId }) }, { type: 'separator' as const }]
          : []),
        // A tray is named after its project: renamed with the project, not by itself.
        ...(group.tray === undefined ? [{ label: 'Rename…', click: () => send('ui:rename', { kind: 'group', id: groupId }) }] : []),
        // A project's icon: not from a private space, which keeps nothing.
        ...(project ? [{ label: 'Change Icon…', enabled: !space.private, ...(space.private ? { toolTip: PRIVATE_ICON } : {}), click: () => send('ui:project-icon', { groupId }) }] : []),
        // A folder's colour (a tray wears its project's mark, coloured with the project).
        ...(!project && group.tray === undefined ? [{ label: 'Change Colour…', click: () => send('ui:folder-colour', { groupId }) }] : []),
        {
          label: 'New Tab in Folder',
          click: () => {
            const item = state.createWebItem('');
            state.addToGroup(item.id, groupId);
            // The state change that follows hides any open palette; show it after that has run.
            setTimeout(() => showPalette('current'), 0);
          },
        },
        { type: 'separator' },
        {
          label: 'Show Folder as Split',
          enabled: state.groupItemIds(groupId).length >= 2,
          click: () => {
            const ids = state.groupItemIds(groupId).slice(0, 4);
            const root = ids.length >= 2 ? fromPreset(ids.length === 2 ? 'columns' : ids.length === 3 ? 'triple' : 'grid', ids) : null;
            const made = root ? state.createSplitFromTree(root, group.name) : null;
            if (made) state.addToGroup(made.id, groupId);
          },
        },
        // A project's shelf: the conversations that were settled, to be brought back.
        ...(project && settledOf(group.root!, hostId).length > 0 ? [{ label: 'Settled', submenu: settledMenu(group.root!, groupId, hostId) }] : []),
        // T3's archived threads of the project: always here, one place, whether or not something is settled.
        ...(project ? archivedMenu(group.root!, groupId, hostId) : []),
        { type: 'separator' },
        { label: 'Bookmark Folder', enabled: state.groupItemIds(groupId).length > 0, click: () => void bookmarkGroup(groupId) },
        // A project's folder is a pinned row of the right sidebar's, its pages pinned rows of their own.
        ...(project && !space.private
          ? [
              ...pinboardItems({ groupId }, hostId),
              {
                label: 'Pin a Page',
                submenu: PROJECT_PAGES.map((page): MenuItemConstructorOptions => {
                  const thing = state.pinboardThing({ groupId, page });
                  const had = thing ? findOnPinboard(state.listPinboard(), thing.ref) : undefined;
                  return { label: PROJECT_PAGE_TITLE[page], type: 'checkbox', checked: had !== undefined, click: () => void (had ? state.removePinboardEntry(had.id) : thing && state.pinThing({ ...thing, hostId: hostId ?? hostOfRoot(group.root!) })) };
                }),
              },
            ]
          : []),
        // The one way a project leaves the list: archived, nothing closed or deleted.
        ...(project ? [{ type: 'separator' as const }, { label: 'Archive Project', click: () => void archiveProject(group.root!, section) }] : []),
        project
          ? { type: 'separator' as const }
          : group.favoriteId && state.getFavorite(group.favoriteId)
          ? { label: 'Remove from Favorites', click: () => void state.removeFavorite(group.favoriteId!) }
          : {
              label: 'Add to Favorites',
              enabled: state.groupItemIds(groupId).length > 0,
              click: () => {
                if (state.favoriteGroup(groupId)) send('toast', { message: 'Folder added to Favorites' });
              },
            },
        ...(state.listSpaces().length > 1
          ? [
              {
                label: 'Move to Space',
                submenu: state
                  .listSpaces()
                  .filter((s) => s.id !== space.id)
                  .map((s): MenuItemConstructorOptions => ({ label: s.name, click: () => state.moveGroupToSpace(groupId, s.id) })),
              },
            ]
          : []),
      ],
      x,
      y,
    );
  });
  router.handle('space:context-menu', ({ spaceId, x, y }) => {
    const spaces = state.listSpaces();
    const index = spaces.findIndex((s) => s.id === spaceId);
    const space = spaces[index];
    if (!space) return;
    // A space another window shows is that window's to change: from here it is only gone to.
    const shownBy = state.windowShowing(spaceId);
    if (shownBy !== null && shownBy !== cur()?.key) {
      popupAt([{ label: 'Show Its Window', click: () => state.activateSpace(spaceId) }], x, y);
      return;
    }
    popupAt(
      [
        { label: 'Rename…', click: () => send('ui:rename', { kind: 'space', id: spaceId }) },
        { label: 'Icon…', click: () => send('ui:space-icon', { spaceId }) },
        { label: 'Colour…', click: () => send('ui:space-colour', { spaceId }) },
        {
          label: 'Accent',
          submenu: [
            // Auto is the accent made from the space's colour (no setting of its own).
            { label: 'Auto', type: 'radio', checked: space.accent === null || space.accent === 'mono', click: () => state.setSpaceColours(spaceId, { accent: null }) },
            { type: 'separator' },
            ...ACCENTS.filter((acc) => acc !== 'mono').map((acc): MenuItemConstructorOptions => ({ label: acc[0]!.toUpperCase() + acc.slice(1), type: 'radio', checked: space.accent === acc, click: () => state.setSpaceColours(spaceId, { accent: acc }) })),
          ],
        },
        { type: 'separator' },
        { label: 'New Private Space', click: () => state.createSpace(undefined, true) },
        { type: 'separator' },
        {
          label: `Remove “${space.name}”…`,
          enabled: spaces.length > 1,
          click: () => {
            const count = space.itemIds.length;
            void confirmed(
              destroyQuestion({
                icon: 'trash',
                title: `Remove the space “${space.name}”?`,
                detail: `${count === 0 ? 'It has no tabs.' : count === 1 ? 'Its tab closes too.' : `Its ${count} tabs close too.`} Its favorites and bookmarks go to “${state.heirOf(spaceId)?.name ?? ''}”.`,
                deed: 'Remove Space',
              }),
              { at: 'space', spaceId },
            ).then((yes) => {
              if (yes) removeSpace(spaceId);
            });
          },
        },
      ],
      x,
      y,
    );
  });
  // The + of the spaces: a new space, or a private one (as ⇧ and a click make it).
  router.handle('space:add-menu', ({ x, y }) => {
    popupAt(
      [
        { label: 'New Space', click: () => state.createSpace() },
        { label: 'New Private Space', click: () => state.createSpace(undefined, true) },
      ],
      x,
      y,
    );
  });
  router.handle('pane:context-menu', ({ itemId, pane, x, y }) => {
    const space = state.getActiveSpace();
    const count = space.layout?.itemIds.length ?? 1;
    const item = state.getItem(itemId);
    popupAt(
      [
        // A page's bar is its address: the address menu comes first.
        ...(item?.kind === 'web' ? [...addressItems(item), { type: 'separator' as const }] : []),
        { label: 'Swap with Next Pane', enabled: count > 1, click: () => state.swapPanes(pane, (pane + 1) % count) },
        {
          label: 'Keep Only This Pane',
          enabled: count > 1,
          click: () => {
            state.activateItem(itemId);
            state.setLayout('single');
          },
        },
        { type: 'separator' },
        { label: 'Open in Its Own Window', enabled: state.getItem(itemId)?.kind === 'web', click: () => tabs.popout(itemId) },
        ...(state.getItem(itemId)?.kind === 'agent' ? [{ label: 'Open a Terminal Here, Beside', click: () => openCompanion(itemId) }] : []),
        { type: 'separator' },
        { label: 'Close Tab', click: () => void askToClose(itemId) },
      ],
      x,
      y,
    );
  });
  router.handle('sidebar:collapse-all', ({ collapsed }) => state.collapseAll(collapsed));
  router.handle('media:now', () => nowPlaying.now());
  router.handle('media:control', async ({ itemId, command }) => {
    if (state.getItem(itemId)?.kind !== 'web') return { done: false };
    return { done: await nowPlaying.command(itemId, command) };
  });
  router.handle('data:export', async () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const result = await saveDialog({ title: 'Export Mozel data', defaultPath: path.join(app.getPath('documents'), `Mozel-${stamp}.json`), filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (result.canceled || !result.filePath) return { path: null };
    const data = { app: 'mozel', version: 1, exportedAt: new Date().toISOString(), state: state.serialize(), settings: settings.get() };
    // Tabs and bookmarks are browsing data: the file is its owner's to read, like the profile it comes from.
    await writeFile(result.filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
    send('toast', { message: `Exported to ${path.basename(result.filePath)}` });
    return { path: result.filePath };
  });
  router.handle('data:import', async () => {
    const result = await openDialog({ title: 'Import Mozel data', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    const file = result.filePaths[0];
    if (result.canceled || !file) return { path: null };
    let parsed: { app?: unknown; state?: unknown; settings?: unknown };
    try {
      parsed = JSON.parse(await readFile(file, 'utf8')) as typeof parsed;
    } catch {
      throw new Error('That file is not JSON');
    }
    // Read the way a state file is read at start: what comes out is what Mozel itself would have written.
    // (A file that was exported under one of the app's former names is the same file.)
    const imported = typeof parsed.app === 'string' && ['mozel', 'muv', 'mimo'].includes(parsed.app) ? AppState.fromPersisted(parsed.state) : null;
    if (!imported) throw new Error('That file is not a Mozel export');
    const replace = await confirmed(
      destroyQuestion({
        icon: 'import',
        title: 'Replace everything with this export?',
        detail: 'Spaces, tabs, splits, folders, bookmarks, favorites and the settings for how Mozel looks and behaves are replaced. Agent presets, the update feed, your folders and the privacy switches stay as they are here.',
        note: 'Export first if you want a way back.',
        deed: 'Replace and Relaunch',
      }),
      { at: 'window' },
    );
    if (!replace) return { path: null };
    deps.stateFrozen = true;
    await writeJsonFileAtomic(stateFile, imported.serialize());
    // How the app looks and behaves comes along, each value checked as a change from the
    // Settings page would be. Commands, the update feed and folders stay as they are on this
    // machine (settings-import.ts): a file from elsewhere does not decide those.
    const { patch } = importableSettings(parsed.settings);
    if (Object.keys(patch).length > 0) await settings.update(patch as Parameters<typeof settings.update>[0]).catch(() => undefined);
    app.relaunch();
    app.exit(0);
    return { path: file };
  });
  /** What a page's address offers on a right-click (the bar of its pane). */
  const addressItems = (web: WebItem): MenuItemConstructorOptions[] => [
        { label: 'Copy Address', enabled: Boolean(web?.url), click: () => void clipboard.writeText(web?.url ?? '') },
        {
          label: 'Copy as Markdown Link',
          enabled: Boolean(web?.url),
          click: () => {
            if (web?.url) void clipboard.writeText(markdownLink(itemTitle(web), web.url));
          },
        },
        {
          label: 'Paste and Go',
          click: () =>
            void clipboard.readText().then((raw) => {
              const text = raw.trim();
              if (text) openUrl(text, web?.id, false);
            }),
        },
        { type: 'separator' },
        {
          label: 'Bookmark This Page',
          enabled: Boolean(web?.url),
          click: () => {
            if (web?.url) bookmarkTab(web);
          },
        },
        {
          label: 'Add to Favorites',
          enabled: Boolean(web?.url),
          click: () => {
            if (web?.url) favoriteTab(web);
          },
        },
        {
          label: 'Save as PDF…',
          enabled: Boolean(web?.url),
          click: () => {
            if (web) void savePdf(web.id);
          },
        },
  ];

}
