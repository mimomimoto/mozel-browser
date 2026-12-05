// AppState: spaces and items. Pure (no Electron import) so that it can be unit-tested.
// The main process owns one instance; every mutation ends in a coalesced 'change' event
// whose payload is the snapshot sent to the chrome renderer.

import path from 'node:path';
import { BOARD_FILE } from '../shared/board.ts';
import { hexColour } from '../shared/colour.ts';
import { markColour } from '../shared/mark-colour.ts';
import { ownGlyph, spaceIconId, type SpaceMark } from '../shared/space-icons.ts';
import { atHome, belongsTo, homeOf, sameHome, type Home, type HomedItem } from '../shared/home.ts';
import { listOrderFrom, type ListOrder } from '../shared/list-order.ts';
import { isOrdinaryPage } from '../shared/ordinary-pages.ts';
import { findOnPinboard, moveOnBoard, parsePinboard, pinOnBoard, takeOffBoard, type PinboardEntry, type PinboardPlace, type PinboardThing } from '../shared/pinboard.ts';
import { HOST_IDS, hostOfConversation, type AgentHostId } from '../shared/agent-hosts.ts';
import { foldedUnder, markedIn, sectionKey, type ProjectSection } from '../shared/project-sections.ts';
import { dayKey, movesIntoTray, TRAY_DAY_KEY, trayDayFoldsFrom } from '../shared/trays.ts';
import { paneOfSession, panesOnDisk, parsePanes } from '../shared/term-panes.ts';

/** A folder as it is shown or saved: its own copy of a tray's maps. */
const copyGroup = (group: TabGroup): TabGroup => ({ ...group, ...(group.landed ? { landed: { ...group.landed } } : {}), ...(group.dayFolds ? { dayFolds: { ...group.dayFolds } } : {}) });
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  ACCENTS,
  ID_PATTERN,
  type AccentSetting,
  type AgentItem,
  type AppStateSnapshot,
  type BoardChat,
  type BoardItem,
  type Favorite,
  type Bookmark,
  type SavedFolder,
  type SavedMember,
  type SavedSplit,
  type Split,
  type Item,
  type LayoutKind,
  type PaneLayout,
  type SceneSlot,
  type Space,
  type SectionName,
  SECTION_NAMES,
  type SpaceLens,
  type TerminalItem,
  type WebItem,
  type ArchivedTab,
  type ArchivedProject,
  type TabGroup,
  type SentTo,
  PROJECT_PAGES,
  PROJECT_PAGE_TITLE,
  type ProjectItem,
  type ProjectPage,
} from '../shared/ipc.ts';
import { MAX_PANES, clampRatio, countLeaves, flipSplit, fromPreset, hasLeaf, leaves, mapLeaves, parseTree, removeLeaf, replaceLeaf, resetRatios, setRatio, splitLeaf, swapLeaves, leaf, type Tree, balancedTree, largestLeaf, splitLeafAuto, arrange, type ArrangePattern, type InsertZone, type Rect } from '../shared/layout.ts';

export interface PersistedState {
  version: 1;
  spaces: Space[];
  activeSpaceId: string;
  items: Record<string, Item>;
  favorites: Favorite[];
  archived?: ArchivedTab[];
  /** itemId → last time the item was active (ms); drives auto-archive. */
  lastActive?: Record<string, number>;
  bookmarks?: Bookmark[];
  /** Files from before a space kept its own bookmarks: read into the first space, never written. */
  collapsedFolders?: string[];
  /** Space id → the bookmark folders that are folded there. */
  foldedFolders?: Record<string, string[]>;
  /** The windows that were open, in the order they were opened, each with its space. Never a private one. */
  windows?: PersistedWindow[];
  /** The right sidebar's tiles and pinned rows; a file from before has none and its pinned conversations are carried over. */
  pinboard?: PinboardEntry[];
  /** Projects archived in Mozel's own mark: out of the right sidebar's list, nothing closed. */
  archivedProjects?: ArchivedProject[];
}

/** A window as it is kept for the next start. */
export interface PersistedWindow {
  spaceId: string;
  bounds: Rect | null;
  /** The window made its space (New Window): the space goes with the window while it holds no tab. */
  made: boolean;
}

/** The first window's key: the one the app opens at start. */
export const FIRST_WINDOW = 'w1';
/** At most this many windows come back at start. */
export const WINDOWS_KEPT = 12;

const ARCHIVE_LIMIT = 300;
/** The name of the folder of quick chats (tasks without a project) in the list. */
export const QUICK_CHATS = 'Quick chats';

const LAYOUT_KINDS: readonly LayoutKind[] = ['single', 'columns', 'rows', 'triple', 'grid'];


interface ClosedEntry {
  item: Item;
  spaceId: string;
  index: number;
  /** Closed in a private space: it comes back there or not at all, and is not listed elsewhere. */
  private: boolean;
}

/**
 * Ordinary pages the lens row's broom closed together, with what puts them back where they stood: their place in the
 * arranged order, their folder, when each was last used, and which was in front. For this run only.
 */
interface ClosedPages {
  id: string;
  spaceId: string;
  /** The space's arranged order before any of them closed. */
  order: string[];
  /** The tab in front before they closed, and the one their closing left in front. */
  front: string | null;
  after: string | null;
  pages: Map<string, { item: WebItem; groupId: string | null; lastActive: number | undefined }>;
}
/** How many of those are kept for Undo (each toast offers its own). */
const CLOSED_PAGES_KEPT = 5;

/** The ids Mozel makes (UUIDs) are the only ones the IPC contract lets through: nothing else is taken from a file either. */
const isId = (value: unknown): value is string => typeof value === 'string' && value.length <= 64 && ID_PATTERN.test(value);
/** An icon kept in the state is a picture main fetched itself (favicon.ts): never an address the chrome page would fetch. */
const iconFrom = (value: unknown): string | null => (typeof value === 'string' && value.startsWith('data:image/') && value.length <= 400_000 ? value : null);

const CLOSED_STACK_LIMIT = 20;
const CLOSED_SPLITS_LIMIT = 10;
/** Palette ids for closed splits: `split-<id>` (the id schema allows letters, digits, - and _). */
export const CLOSED_SPLIT_PREFIX = 'split-';

function freshWebItem(id: string, url: string): WebItem {
  return {
    kind: 'web',
    id,
    url,
    title: '',
    favicon: null,
    pinned: false,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    crashed: false,
    error: null,
    audible: false,
    video: false,
    pip: false,
    muted: false,
    zoom: 100,
    asleep: false,
    poppedOut: false,
    customTitle: null,
    pinnedUrl: null,
    favoriteId: null,
    bookmarkId: null,
    agent: null,
  };
}

export interface TerminalItemInit {
  sessionId: string;
  title: string;
  presetId: string;
  cwd: string;
  tmuxName?: string | null;
}

export interface InsertOptions {
  background?: boolean;
  spaceId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Gap between panes in the stage (matches the renderer's GAP), for proportion maths only. */
const STAGE_GAP = 6;

/** A favorite that stands for one page (not for a split or a folder, which have no address). */
function isPageFavorite(favorite: Favorite): boolean {
  return !favorite.split && !favorite.folder && favorite.url !== '';
}

export class AppState extends EventEmitter {
  private spaces: Space[] = [];
  /**
   * Windows and their spaces. A window shows one space, a space is shown in one window at most.
   * `here` is the window that "the active space" means: the one in front, or the one whose page asked (main/window-set.ts).
   * With no window open, the active space is the one the last window showed (`idle`).
   */
  private shownIn = new Map<string, string>();
  private here = FIRST_WINDOW;
  private idle = '';
  /** Spaces of private windows: never written to disk; they go with their window. */
  private ephemeral = new Set<string>();
  /** The space a window made for itself (New Window), by the window's key. */
  private madeBy = new Map<string, string>();
  private windowBounds = new Map<string, Rect>();
  /** The windows read from the file, until the app has opened them. */
  private restoring: PersistedWindow[] = [];

  /** The space of the window in use. Set, it shows a space there; a space another window shows brings that window forward instead ('raise'). */
  private get activeSpaceId(): string {
    return this.shownIn.get(this.here) ?? this.idle;
  }

  private set activeSpaceId(spaceId: string) {
    const other = this.windowShowing(spaceId);
    if (other !== null && other !== this.here) {
      this.here = other;
      this.emit('raise', other);
      return;
    }
    if (this.shownIn.has(this.here)) this.shownIn.set(this.here, spaceId);
    this.idle = spaceId;
  }
  private items = new Map<string, Item>();
  /** Editor tabs of an older file that could not come back (there is no editor): told to the user once. */
  droppedEditorTabs = 0;
  private favorites: Favorite[] = [];
  /** The right sidebar's tiles and pinned rows (shared/pinboard.ts): the profile's, the same in every space and window. */
  private pinboard: PinboardEntry[] = [];
  private closed: ClosedEntry[] = [];
  private closedSplits: Array<{ id: string; saved: SavedSplit; spaceId: string; private: boolean }> = [];
  private archived: ArchivedTab[] = [];
  /** Projects archived in Mozel's own mark, by root; T3's archived projects are T3's. */
  private archivedProjects = new Map<string, ArchivedProject>();
  private lastActive = new Map<string, number>();
  /** Pages the lens row's broom closed together, newest last (`beginClosingPages`). */
  private closedPages: ClosedPages[] = [];
  /** Every space's bookmarks in one list: a space's own are those that carry its id, in this order. */
  private bookmarks: Bookmark[] = [];
  /** Space id → its folded bookmark folders. */
  private folded = new Map<string, Set<string>>();
  private changePending = false;

  static createDefault(): AppState {
    const state = new AppState();
    state.createSpace('Home');
    return state;
  }

  /** Rebuilds state from a persisted file; invalid entries are dropped, never trusted. */
  static fromPersisted(raw: unknown): AppState | null {
    if (!isRecord(raw) || raw['version'] !== 1 || !Array.isArray(raw['spaces']) || !isRecord(raw['items'])) {
      return null;
    }
    const state = new AppState();
    for (const [itemId, value] of Object.entries(raw['items'])) {
      if (!isRecord(value) || value['id'] !== itemId || !isId(itemId)) continue;
      if (value['kind'] === 'web' && typeof value['url'] === 'string') {
        state.items.set(itemId, {
          ...freshWebItem(itemId, value['url']),
          title: typeof value['title'] === 'string' ? value['title'] : '',
          favicon: iconFrom(value['favicon']),
          pinned: value['pinned'] === true,
          muted: value['muted'] === true,
          customTitle: typeof value['customTitle'] === 'string' && value['customTitle'] ? value['customTitle'].slice(0, 200) : null,
          pinnedUrl: typeof value['pinnedUrl'] === 'string' && value['pinnedUrl'] ? value['pinnedUrl'] : null,
          // Where it belongs: checked against the favorites and bookmarks once all is read (`settleHomes`).
          favoriteId: typeof value['favoriteId'] === 'string' && isId(value['favoriteId']) ? value['favoriteId'] : null,
          bookmarkId: typeof value['bookmarkId'] === 'string' && isId(value['bookmarkId']) ? value['bookmarkId'] : null,
          // An agent's tab comes back in a fresh profile of its conversation's (in memory: nothing of before is in it).
          agent: isRecord(value['agent']) && typeof value['agent']['threadId'] === 'string' && isId(value['agent']['threadId']) ? { threadId: value['agent']['threadId'], lent: value['agent']['lent'] === true } : null,
          // Its own conversation: checked against the conversations kept once the app has them.
          ...(isRecord(value['pageChat']) && isId(value['pageChat']['threadId'])
            ? { pageChat: { threadId: value['pageChat']['threadId'], open: value['pageChat']['open'] === true, about: typeof value['pageChat']['about'] === 'string' ? value['pageChat']['about'].slice(0, 4096) : '' } }
            : {}),
          // The conversation it was sent to, and whether the user took it out of its tray since.
          ...sentOf(value),
        });
      } else if (value['kind'] === 'terminal') {
        // Terminal items come back without a live session; bootstrap spawns a new shell for them.
        state.items.set(itemId, {
          kind: 'terminal',
          id: itemId,
          sessionId: '',
          title: typeof value['title'] === 'string' ? value['title'] : 'Terminal',
          pinned: value['pinned'] === true,
          presetId: typeof value['presetId'] === 'string' ? value['presetId'] : 'shell',
          cwd: typeof value['cwd'] === 'string' ? value['cwd'] : '',
          tmuxName: typeof value['tmuxName'] === 'string' && value['tmuxName'] ? value['tmuxName'] : null,
          of: isId(value['of']) ? value['of'] : null,
          // Its panes: each gets a session again as the tab's own does.
          ...(value['panes'] !== undefined && value['panes'] !== null ? { panes: parsePanes(value['panes'], itemId) } : {}),
        });
      } else if (value['kind'] === 'board' && typeof value['path'] === 'string' && value['path'] !== '') {
        state.items.set(itemId, { kind: 'board', id: itemId, path: value['path'], title: typeof value['title'] === 'string' ? value['title'] : 'Board', pinned: value['pinned'] === true, ...boardChatOf(value['boardChat'], value['path']), ...sentOf(value) });
      } else if (value['kind'] === 'editor') {
        // An editor tab of an older file: one that showed a board comes back as a board tab;
        // any other is dropped, counted for a word to the user (its files are on disk as they were; Mozel has no editor
        // to show them in). A split or a folder that held it goes on without it.
        const rootPath = typeof value['rootPath'] === 'string' ? value['rootPath'] : null;
        const filePath = typeof value['filePath'] === 'string' ? value['filePath'] : null;
        if (rootPath && filePath && BOARD_FILE.test(filePath)) {
          const file = path.join(rootPath, ...filePath.split('/'));
          // Its board's conversation comes with it: its path was the file's as the editor named it, the file's whole path now.
          const chat = isRecord(value['boardChat']) && value['boardChat']['path'] === filePath ? { ...value['boardChat'], path: file } : undefined;
          state.items.set(itemId, { kind: 'board', id: itemId, path: file, title: typeof value['title'] === 'string' ? value['title'] : path.basename(file).replace(BOARD_FILE, ''), pinned: value['pinned'] === true, ...boardChatOf(chat, file) });
        } else state.droppedEditorTabs += 1;
      } else if (value['kind'] === 'project' && isId(value['groupId']) && (PROJECT_PAGES as readonly unknown[]).includes(value['page'])) {
        // A project's page; one whose folder is gone does not come back (it is dropped with the spaces below).
        state.items.set(itemId, {
          kind: 'project',
          id: itemId,
          groupId: value['groupId'],
          page: value['page'] as ProjectPage,
          title: typeof value['title'] === 'string' ? value['title'].slice(0, 120) : PROJECT_PAGE_TITLE[value['page'] as ProjectPage],
          pinned: value['pinned'] === true,
          threadId: isId(value['threadId']) ? value['threadId'] : null,
        });
      } else if (value['kind'] === 'agent' && isId(value['threadId'])) {
        // The conversation itself is kept by the engine; a tab whose thread is gone is closed when the app has both.
        state.items.set(itemId, {
          kind: 'agent',
          id: itemId,
          threadId: value['threadId'],
          title: typeof value['title'] === 'string' ? value['title'].slice(0, 200) : 'New task',
          pinned: value['pinned'] === true,
          presetId: typeof value['presetId'] === 'string' ? value['presetId'] : '',
          cwd: typeof value['cwd'] === 'string' ? value['cwd'] : '',
          of: isId(value['of']) ? value['of'] : null,
          nestOpen: value['nestOpen'] === true,
          favoriteId: isId(value['favoriteId']) ? value['favoriteId'] : null,
          ...(value['quick'] === true ? { quick: true } : {}),
        });
      }
    }
    for (const space of raw['spaces']) {
      if (!isRecord(space) || !isId(space['id']) || typeof space['name'] !== 'string') continue;
      const itemIds = Array.isArray(space['itemIds'])
        ? space['itemIds'].filter((x): x is string => typeof x === 'string' && state.items.has(x))
        : [];
      const activeItemId =
        typeof space['activeItemId'] === 'string' && itemIds.includes(space['activeItemId'])
          ? space['activeItemId']
          : (itemIds[0] ?? null);
      const isItem = (value: unknown): value is string => typeof value === 'string' && itemIds.includes(value);
      const splits: Split[] = [];
      const inSplit = new Set<string>();
      const acceptSplit = (root: Tree<string> | null, name: string, collapsed: boolean, pinned: boolean, splitId?: string, favoriteId: string | null = null): void => {
        if (!root) return;
        for (const id of leaves(root)) if (inSplit.has(id)) root = removeLeaf(root, id)!;
        if (!root) return;
        const unique = new Set(leaves(root));
        if (unique.size < 2 || unique.size !== countLeaves(root)) return;
        for (const id of unique) inSplit.add(id);
        splits.push({ id: splitId ?? randomUUID(), name: name.trim() || 'Split', root, itemIds: leaves(root), collapsed, pinned, favoriteId });
      };
      if (Array.isArray(space['splits'])) {
        for (const raw of space['splits']) {
          if (!isRecord(raw) || !isId(raw['id'])) continue;
          acceptSplit(parseTree(raw['root'], isItem), typeof raw['name'] === 'string' ? raw['name'] : 'Split', raw['collapsed'] === true, raw['pinned'] === true, raw['id'], isId(raw['favoriteId']) ? raw['favoriteId'] : null);
        }
      }
      // Older files: one layout per space becomes its first split.
      const rawLayout = space['layout'];
      if (splits.length === 0 && isRecord(rawLayout)) {
        let root: Tree<string> | null = null;
        if (isRecord(rawLayout['root'])) {
          root = parseTree(rawLayout['root'], isItem);
        } else if (typeof rawLayout['kind'] === 'string' && LAYOUT_KINDS.includes(rawLayout['kind'] as LayoutKind)) {
          const ids = Array.isArray(rawLayout['itemIds']) ? [...new Set(rawLayout['itemIds'].filter(isItem))] : [];
          root = fromPreset(rawLayout['kind'] as LayoutKind, ids, typeof rawLayout['ratio'] === 'number' ? rawLayout['ratio'] : 0.5);
        }
        acceptSplit(root, 'Split', false, false);
      }
      const splitIds = splits.map((sp) => sp.id);
      // What a tray held on a day, as a file from when a tray drew its pages and its boards in folders of their own
      // knew it: `browser` for a page, `board` for a board, `rest` for what stood in the tray itself (a terminal, a split).
      const rawGroupOf = isRecord(space['groupOf']) ? space['groupOf'] : {};
      const kindsOnDay = (group: TabGroup, day: string): Set<string> => {
        const landed = isRecord((group as { landed?: unknown }).landed) ? (group as { landed: Record<string, unknown> }).landed : {};
        const kinds = new Set<string>();
        for (const [memberId, groupId] of Object.entries(rawGroupOf)) {
          const at = landed[memberId];
          if (groupId !== group.id || typeof at !== 'number' || !Number.isFinite(at) || dayKey(at) !== day) continue;
          const kind = state.items.get(memberId)?.kind;
          kinds.add(kind === 'web' ? 'browser' : kind === 'board' ? 'board' : 'rest');
        }
        return kinds;
      };
      state.spaces.push(makeSpace({
        id: space['id'],
        name: space['name'],
        accent: typeof space['accent'] === 'string' && (ACCENTS as readonly string[]).includes(space['accent']) ? (space['accent'] as Space['accent']) : null,
        // A space's `attention` and `destroy` are not read: both are always Auto.
        colour: hexColour(space['colour']),
        itemIds,
        activeItemId,
        splits,
        projectRoot: typeof space['projectRoot'] === 'string' ? space['projectRoot'] : null,
        // A ready-made icon (an id this Mozel knows) or a glyph of its own, never both: a file that has both wears the icon.
        icon: spaceIconId(space['icon']),
        glyph: spaceIconId(space['icon']) ? null : ownGlyph(space['glyph']),
        private: space['private'] === true,
        groups: Array.isArray(space['groups'])
          ? space['groups']
              .filter((g): g is TabGroup => isRecord(g) && isId(g['id']) && typeof g['name'] === 'string')
              .map((g) => ({
                id: g.id,
                name: g.name,
                collapsed: g.collapsed === true,
                favoriteId: isId((g as { favoriteId?: unknown }).favoriteId) ? (g as { favoriteId: string }).favoriteId : null,
                root: typeof (g as { root?: unknown }).root === 'string' && (g as { root: string }).root.startsWith('/') ? (g as { root: string }).root.slice(0, 4096) : null,
                // A project's tray: a folder with no root of its own that names the project it keeps things for.
                ...(typeof (g as { tray?: unknown }).tray === 'string' && (g as { tray: string }).tray.startsWith('/') && typeof (g as { root?: unknown }).root !== 'string' ? { tray: (g as { tray: string }).tray.slice(0, 4096) } : {}),
                // A project folded in some hosts' sections and not in others: known hosts only.
                ...(isRecord((g as { hostFolds?: unknown }).hostFolds) && typeof (g as { root?: unknown }).root === 'string'
                  ? { hostFolds: Object.fromEntries(Object.entries((g as { hostFolds: Record<string, unknown> }).hostFolds).filter((entry): entry is [AgentHostId, boolean] => (HOST_IDS as readonly string[]).includes(entry[0]) && typeof entry[1] === 'boolean')) }
                  : {}),
                // The colour of its sign: a team hue or a colour of one's own, else none.
                ...(markColour((g as { colour?: unknown }).colour) ? { colour: markColour((g as { colour?: unknown }).colour)! } : {}),
                // When each of a tray's tabs landed in it, and its day folders the user folded or opened: numbers and
                // days only (a member that is not one of the tray's any more is let go when the state settles).
                ...(isRecord((g as { landed?: unknown }).landed) && typeof (g as { tray?: unknown }).tray === 'string'
                  ? { landed: Object.fromEntries(Object.entries((g as { landed: Record<string, unknown> }).landed).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] > 0).slice(0, 2000)) }
                  : {}),
                // (A file from when a tray drew its pages and its boards in folders of their own keeps a day by its
                // kind as well: each day's kinds become one day, `trayDayFoldsFrom`.)
                ...(isRecord((g as { dayFolds?: unknown }).dayFolds) && typeof (g as { tray?: unknown }).tray === 'string'
                  ? { dayFolds: trayDayFoldsFrom((g as { dayFolds: Record<string, unknown> }).dayFolds, (day) => kindsOnDay(g, day)) }
                  : {}),
              }))
          : [],
        groupOf: isRecord(space['groupOf'])
          ? Object.fromEntries(
              Object.entries(space['groupOf']).filter((entry): entry is [string, string] => (itemIds.includes(entry[0]) || splitIds.includes(entry[0])) && typeof entry[1] === 'string'),
            )
          : {},
        lens: lensFrom(space['lens'], Array.isArray(space['groups']) ? space['groups'] : []),
        order: listOrderFrom(space['order']),
        folds: foldsFrom(space['folds']),
      }));
      const last = state.spaces[state.spaces.length - 1]!;
      const groupIds = new Set(last.groups.map((g) => g.id));
      for (const [itemId, groupId] of Object.entries(last.groupOf)) if (!groupIds.has(groupId)) delete last.groupOf[itemId];
    }
    // Scenes (older files) become saved splits in a "Scenes" bookmark folder; one-pane scenes become page bookmarks.
    const legacyScenes: Bookmark[] = [];
    if (Array.isArray(raw['scenes'])) {
      for (const scene of raw['scenes']) {
        if (!isRecord(scene) || !isId(scene['id']) || typeof scene['name'] !== 'string') continue;
        let root: Tree<SceneSlot> | null = null;
        if (isRecord(scene['root'])) root = parseTree(scene['root'], isSceneSlot);
        else if (Array.isArray(scene['slots'])) {
          const slots = scene['slots'].filter(isSceneSlot);
          const kind = LAYOUT_KINDS.includes(scene['layout'] as LayoutKind) ? (scene['layout'] as LayoutKind) : 'single';
          root = fromPreset(kind, slots, typeof scene['ratio'] === 'number' ? scene['ratio'] : 0.5) ?? (slots[0] ? leaf(slots[0]) : null);
        }
        if (!root) continue;
        if (countLeaves(root) >= 2) legacyScenes.push({ id: scene['id'], url: '', title: scene['name'], favicon: null, folder: 'Scenes', split: { name: scene['name'], root }, spaceId: '' });
        else if (root.kind === 'leaf' && root.value.kind === 'web' && root.value.url) legacyScenes.push({ id: scene['id'], url: root.value.url, title: scene['name'], favicon: null, folder: 'Scenes', split: null, spaceId: '' });
      }
    }
    if (Array.isArray(raw['favorites'])) {
      for (const fav of raw['favorites']) {
        if (isRecord(fav) && isId(fav['id']) && typeof fav['url'] === 'string') {
          const split = parseSavedSplit(fav['split']);
          const folder = split ? null : parseSavedFolder(fav['folder']);
          if (!fav['url'] && !split && !folder) continue;
          state.favorites.push({
            id: fav['id'],
            url: fav['url'],
            title: typeof fav['title'] === 'string' ? fav['title'] : '',
            favicon: iconFrom(fav['favicon']),
            split,
            folder,
            spaceId: typeof fav['spaceId'] === 'string' ? fav['spaceId'] : null,
          });
        }
      }
    }
    if (Array.isArray(raw['archived'])) {
      for (const tab of raw['archived']) {
        if (isRecord(tab) && isId(tab['id']) && typeof tab['url'] === 'string') {
          state.archived.push({
            id: tab['id'],
            url: tab['url'],
            title: typeof tab['title'] === 'string' ? tab['title'] : '',
            favicon: iconFrom(tab['favicon']),
            spaceId: typeof tab['spaceId'] === 'string' ? tab['spaceId'] : '',
            archivedAt: typeof tab['archivedAt'] === 'number' ? tab['archivedAt'] : Date.now(),
          });
        }
      }
    }
    if (Array.isArray(raw['archivedProjects'])) {
      for (const one of raw['archivedProjects'].slice(0, 2000)) {
        if (!isRecord(one) || typeof one['root'] !== 'string' || one['root'] === '' || one['root'].length > 4096) continue;
        const name = typeof one['name'] === 'string' && one['name'].trim() ? one['name'].trim().slice(0, 80) : one['root'].split(/[\\/]/).filter(Boolean).pop() ?? one['root'];
        // Its section: a host's id, or null for Mozel's own; absent (a mark from before), every section.
        const hostId = one['hostId'] === null ? null : typeof one['hostId'] === 'string' && (HOST_IDS as readonly string[]).includes(one['hostId']) ? (one['hostId'] as AgentHostId) : undefined;
        if (one['hostId'] !== undefined && hostId === undefined) continue;
        const key = hostId === undefined ? `*|${one['root']}` : sectionKey(one['root'], hostId);
        state.archivedProjects.set(key, { root: one['root'], name, archivedAt: typeof one['archivedAt'] === 'number' ? one['archivedAt'] : Date.now(), ...(hostId !== undefined ? { hostId } : {}) });
      }
    }
    if (Array.isArray(raw['bookmarks'])) {
      for (const b of raw['bookmarks']) {
        if (isRecord(b) && isId(b['id']) && typeof b['url'] === 'string') {
          const split = parseSavedSplit(b['split']);
          if (!b['url'] && !split) continue;
          state.bookmarks.push({
            id: b['id'],
            url: b['url'],
            title: typeof b['title'] === 'string' ? b['title'] : '',
            favicon: iconFrom(b['favicon']),
            folder: typeof b['folder'] === 'string' ? folderPath(b['folder']) : null,
            split,
            spaceId: typeof b['spaceId'] === 'string' ? b['spaceId'] : '',
          });
        }
      }
    }
    for (const b of legacyScenes) if (!state.bookmarks.some((x) => x.id === b.id)) state.bookmarks.push(b);
    const isPath = (value: unknown): value is string => typeof value === 'string';
    if (isRecord(raw['foldedFolders'])) {
      for (const [spaceId, paths] of Object.entries(raw['foldedFolders'])) if (Array.isArray(paths)) state.folded.set(spaceId, new Set(paths.filter(isPath)));
    }
    const foldedBefore = Array.isArray(raw['collapsedFolders']) ? raw['collapsedFolders'].filter(isPath) : [];
    if (isRecord(raw['lastActive'])) {
      for (const [itemId, at] of Object.entries(raw['lastActive'])) if (typeof at === 'number' && state.items.has(itemId)) state.lastActive.set(itemId, at);
    }
    // Items not referenced by any space are orphans: drop them.
    const referenced = new Set(state.spaces.flatMap((s) => s.itemIds));
    for (const itemId of [...state.items.keys()]) if (!referenced.has(itemId)) state.items.delete(itemId);
    if (state.spaces.length === 0) state.createSpace('Home');
    // What a space keeps. A file from before the library was cut by space
    // loses nothing: its favorites are kept in every space, its bookmarks (and their folds) go
    // to the first space. The same holds for anything whose space is gone.
    const known = new Set(state.spaces.map((s) => s.id));
    const first = state.spaces[0]!.id;
    for (const favorite of state.favorites) if (favorite.spaceId !== null && !known.has(favorite.spaceId)) favorite.spaceId = null;
    // A split or a folder is bound only to a favorite of its own kind that is still there.
    for (const space of state.spaces) {
      for (const split of space.splits) if (split.favoriteId && !state.favorites.some((f) => f.id === split.favoriteId && f.split)) split.favoriteId = null;
      for (const group of space.groups) if (group.favoriteId && !state.favorites.some((f) => f.id === group.favoriteId && f.folder)) group.favoriteId = null;
    }
    for (const bookmark of state.bookmarks) if (!known.has(bookmark.spaceId)) bookmark.spaceId = first;
    for (const spaceId of [...state.folded.keys()]) if (!known.has(spaceId)) state.folded.delete(spaceId);
    if (foldedBefore.length > 0 && !isRecord(raw['foldedFolders'])) state.folded.set(first, new Set(foldedBefore));
    state.activeSpaceId =
      typeof raw['activeSpaceId'] === 'string' && state.spaces.some((s) => s.id === raw['activeSpaceId'])
        ? raw['activeSpaceId']
        : state.spaces[0]!.id;
    state.restoring = windowsFrom(raw['windows'], known);
    // The right sidebar's tiles and pins. A file from before kept a pinned conversation as a pin on its row (first in
    // its folder): each becomes a pinned row, in the order the spaces had them.
    const board = parsePinboard(raw['pinboard']);
    if (board) state.pinboard = board;
    else for (const space of state.spaces) for (const itemId of space.itemIds) {
      const item = state.items.get(itemId);
      if (item?.kind === 'agent' && item.pinned && !space.private) state.pinboard = pinOnBoard(state.pinboard, state.thingOfConversation(item, space), 'pinned', null, randomUUID).board;
    }
    state.mirrorPins();
    return state;
  }

  // ----- windows -----------------------------------------------------------------

  /** The window that shows this space, or null. */
  windowShowing(spaceId: string): string | null {
    for (const [key, shown] of this.shownIn) if (shown === spaceId) return key;
    return null;
  }

  /** The space this window shows, or null for a window that is not open. */
  spaceShownIn(key: string): string | null {
    return this.shownIn.get(key) ?? null;
  }

  /** The open windows, in the order they were opened. */
  windowKeys(): string[] {
    return [...this.shownIn.keys()];
  }

  /** The window whose space "active" means from now on. */
  useWindow(key: string): void {
    this.here = key;
  }

  windowHere(): string {
    return this.here;
  }

  /** A space of a private window: it is never written to disk, and goes with its window. */
  isEphemeral(spaceId: string): boolean {
    return this.ephemeral.has(spaceId);
  }

  /**
   * A window opens. `made`: with a new space of its own (New Window); `private`: with a new private space (New Private
   * Window); else with `spaceId` when no other window shows it, or the space the last window showed, or the first one
   * no window shows, or a new one. The window is the one in use from now on.
   */
  openWindow(key: string, how: { spaceId?: string | null; made?: boolean; private?: boolean; madeHere?: boolean } = {}): Space {
    const from = this.getSpace(this.activeSpaceId);
    this.shownIn.delete(key);
    this.madeBy.delete(key);
    let space: Space | undefined;
    if (how.private || how.made) {
      space = this.newSpace(undefined, how.private === true, from);
      if (how.private) this.ephemeral.add(space.id);
      else this.madeBy.set(key, space.id);
    } else {
      const free = (id: string | null | undefined): Space | undefined => {
        const candidate = id ? this.getSpace(id) : undefined;
        return candidate && this.windowShowing(candidate.id) === null ? candidate : undefined;
      };
      space = free(how.spaceId) ?? free(this.idle) ?? this.spaces.find((s) => this.windowShowing(s.id) === null) ?? this.newSpace(undefined, false, from);
      // A window brought back that had made its space keeps it as its own (`madeHere`).
      if (how.madeHere && space.id === how.spaceId) this.madeBy.set(key, space.id);
    }
    this.shownIn.set(key, space.id);
    this.here = key;
    this.idle = space.id;
    this.emitChange();
    return space;
  }

  /**
   * A window closed. Says which space it showed and whether that space is to go with it: a private window's always, a
   * space the window made while it holds no tab. (The caller removes it: tabs and sessions go with it, main/app.ts.)
   */
  closeWindow(key: string): { spaceId: string | null; remove: boolean } {
    const spaceId = this.shownIn.get(key) ?? null;
    const made = this.madeBy.get(key);
    this.shownIn.delete(key);
    this.madeBy.delete(key);
    this.windowBounds.delete(key);
    let remove = false;
    if (spaceId !== null) {
      const space = this.getSpace(spaceId);
      remove = this.ephemeral.has(spaceId) || (made === spaceId && space !== undefined && space.itemIds.length === 0);
      if (!remove) this.idle = spaceId;
    }
    if (this.here === key) this.here = [...this.shownIn.keys()].at(-1) ?? key;
    this.emitChange();
    return { spaceId, remove };
  }

  /** Where a window stands on the screen, kept for the next start. */
  setWindowBounds(key: string, bounds: Rect): void {
    if (this.shownIn.has(key)) this.windowBounds.set(key, { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });
  }

  /** The windows the file names (each space once, never a private one), taken once: the app opens them at start. */
  takeWindowsToRestore(): PersistedWindow[] {
    const out = this.restoring;
    this.restoring = [];
    return out;
  }

  /** The state as the page of one window sees it: its space is the active one. */
  snapshotFor(key: string): AppStateSnapshot {
    const was = this.here;
    this.here = key;
    try {
      return this.snapshot();
    } finally {
      this.here = was;
    }
  }

  // ----- read -----------------------------------------------------------------

  /** The state as the window in use sees it: its space is the active one; `elsewhere` names the spaces other windows show. */
  snapshot(): AppStateSnapshot {
    this.settleHomes();
    this.settleTrays();
    const elsewhere = [...this.shownIn].filter(([other]) => other !== this.here).map(([, spaceId]) => spaceId);
    const items: Record<string, Item> = {};
    for (const [itemId, item] of this.items) items[itemId] = { ...item };
    return {
      spaces: this.spaces.map((s) => ({
        ...s,
        itemIds: [...s.itemIds],
        layout: s.layout ? { root: s.layout.root, itemIds: [...s.layout.itemIds], splitId: s.layout.splitId } : null,
        splits: s.splits.map((sp) => ({ ...sp, itemIds: [...sp.itemIds] })),
        groups: s.groups.map(copyGroup),
        groupOf: { ...s.groupOf },
        folds: [...s.folds],
      })),
      activeSpaceId: this.activeSpaceId,
      items,
      favorites: this.listFavorites().map((f) => ({ ...f })),
      bookmarks: this.listBookmarks().map((b) => ({ ...b })),
      pinboard: this.pinboard.map((entry) => ({ ...entry, ref: { ...entry.ref } })),
      archivedProjects: this.listArchivedProjects(),
      collapsedFolders: [...(this.folded.get(this.activeSpaceId) ?? [])],
      canReopen: this.closed.length > 0 || this.closedSplits.length > 0,
      lastActive: Object.fromEntries([...this.lastActive].filter(([itemId]) => this.items.has(itemId))),
      ...(elsewhere.length > 0 ? { elsewhere } : {}),
    };
  }

  /** Items that must never reach disk: web tabs of private spaces. */
  isPrivateItem(itemId: string): boolean {
    return this.spaceOfItem(itemId)?.private === true;
  }

  /** What goes to disk. Terminal items keep their preset and cwd so a fresh shell can be spawned. */
  serialize(): PersistedState {
    this.settleHomes();
    this.settleTrays();
    const items: Record<string, Item> = {};
    const kept = this.spaces.filter((s) => !this.ephemeral.has(s.id));
    const gone = new Set(this.spaces.filter((s) => this.ephemeral.has(s.id)).flatMap((s) => s.itemIds));
    for (const [itemId, item] of this.items) {
      if (gone.has(itemId)) continue;
      if (item.kind === 'web' && this.isPrivateItem(itemId)) continue;
      if (item.kind === 'web') {
        items[itemId] = { ...item, loading: false, canGoBack: false, canGoForward: false, crashed: false, error: null, audible: false, video: false, pip: false, zoom: 100, asleep: false, poppedOut: false };
      } else if (item.kind === 'terminal') {
        items[itemId] = { ...item, sessionId: '', ...(item.panes !== undefined ? { panes: panesOnDisk(item.panes) } : {}) };
      } else {
        items[itemId] = { ...item };
      }
    }
    const active = this.ephemeral.has(this.activeSpaceId) ? (kept.find((s) => s.id === this.idle) ?? kept[0])?.id : this.activeSpaceId;
    const windows: PersistedWindow[] = [...this.shownIn]
      .filter(([, spaceId]) => !this.ephemeral.has(spaceId))
      .map(([key, spaceId]) => ({ spaceId, bounds: this.windowBounds.get(key) ?? null, made: this.madeBy.get(key) === spaceId }));
    return {
      version: 1,
      spaces: kept.map((s) => {
        const itemIds = s.itemIds.filter((itemId) => itemId in items);
        const activeItemId = s.activeItemId && itemIds.includes(s.activeItemId) ? s.activeItemId : (itemIds[0] ?? null);
        const splits: Split[] = [];
        for (const sp of s.splits) {
          let root: Tree<string> | null = sp.root;
          for (const itemId of sp.itemIds) if (!(itemId in items) && root) root = removeLeaf(root, itemId);
          if (root && countLeaves(root) >= 2) splits.push({ ...sp, root, itemIds: leaves(root) });
        }
        const splitIds = splits.map((sp) => sp.id);
        const groupOf = Object.fromEntries(Object.entries(s.groupOf).filter(([id]) => itemIds.includes(id) || splitIds.includes(id)));
        const active = splits.find((sp) => activeItemId && sp.itemIds.includes(activeItemId));
        const layout: PaneLayout | null = active ? { root: active.root, itemIds: [...active.itemIds], splitId: active.id } : null;
        const groupIds = new Set(s.groups.map((g) => g.id));
        const lens = s.lens?.kind === 'project' && !groupIds.has(s.lens.groupId) ? null : s.lens;
        return { id: s.id, name: s.name, glyph: s.glyph, icon: s.icon, colour: s.colour, accent: s.accent, private: s.private, itemIds, activeItemId, projectRoot: s.projectRoot, layout, splits, groups: s.groups.map(copyGroup), groupOf, lens: lens ? { ...lens } : null, order: s.order, folds: [...s.folds] };
      }),
      activeSpaceId: active ?? this.activeSpaceId,
      items,
      favorites: this.favorites.map((f) => ({ ...f })),
      archived: this.archived.map((t) => ({ ...t })),
      lastActive: Object.fromEntries([...this.lastActive].filter(([itemId]) => itemId in items)),
      bookmarks: this.bookmarks.map((b) => ({ ...b })),
      pinboard: this.pinboard.map((entry) => ({ ...entry, ref: { ...entry.ref } })),
      archivedProjects: this.listArchivedProjects(),
      foldedFolders: Object.fromEntries([...this.folded].filter(([spaceId, paths]) => paths.size > 0 && !this.ephemeral.has(spaceId)).map(([spaceId, paths]) => [spaceId, [...paths]])),
      windows,
    };
  }

  // ----- bookmarks: each space keeps its own -------------------------------------

  /** The bookmarks of one space (the open one unless another is named), in their order. */
  listBookmarks(spaceId = this.activeSpaceId): readonly Bookmark[] {
    return this.bookmarks.filter((b) => b.spaceId === spaceId);
  }

  getBookmark(id: string): Bookmark | undefined {
    return this.bookmarks.find((b) => b.id === id);
  }

  addBookmark(url: string, title = '', favicon: string | null = null, folder: string | null = null, beforeId?: string, spaceId = this.activeSpaceId): Bookmark {
    const cleanFolder = folderPath(folder);
    const existing = this.bookmarks.find((b) => b.spaceId === spaceId && b.url === url && b.folder === cleanFolder && !b.split);
    if (existing) return existing;
    const bookmark: Bookmark = { id: randomUUID(), url, title, favicon, folder: cleanFolder, split: null, spaceId };
    this.placeBookmark(bookmark, beforeId);
    this.emitChange();
    return bookmark;
  }

  /** Before `beforeId` when given, else after the last bookmark of the same folder in its space, else at the end. */
  private placeBookmark(bookmark: Bookmark, beforeId?: string): void {
    const before = beforeId ? this.bookmarks.findIndex((b) => b.id === beforeId && b.spaceId === bookmark.spaceId) : -1;
    if (before !== -1) {
      this.bookmarks.splice(before, 0, bookmark);
      return;
    }
    const last = bookmark.folder ? this.bookmarks.findLastIndex((b) => b.spaceId === bookmark.spaceId && b.folder === bookmark.folder) : -1;
    if (last === -1) this.bookmarks.push(bookmark);
    else this.bookmarks.splice(last + 1, 0, bookmark);
  }

  /** Writes one space's bookmarks back in a new order; those of the other spaces keep their places. */
  private reshelve(spaceId: string, shelf: Bookmark[]): void {
    let next = 0;
    this.bookmarks = this.bookmarks.map((b) => (b.spaceId === spaceId ? shelf[next++]! : b));
  }

  /** Puts a bookmark that left its space among another's; a page that is there already, in the same folder, is not kept twice. */
  private shelve(bookmark: Bookmark, spaceId: string): void {
    if (!bookmark.split && this.bookmarks.some((b) => b.spaceId === spaceId && b.url === bookmark.url && b.folder === bookmark.folder && !b.split)) return;
    bookmark.spaceId = spaceId;
    this.placeBookmark(bookmark);
  }

  /** A bookmark goes to another space, into the folder of the same path there. */
  moveBookmarkToSpace(id: string, spaceId: string): boolean {
    const bookmark = this.getBookmark(id);
    if (!bookmark || bookmark.spaceId === spaceId || !this.getSpace(spaceId)) return false;
    this.bookmarks.splice(this.bookmarks.indexOf(bookmark), 1);
    this.shelve(bookmark, spaceId);
    this.emitChange();
    return true;
  }

  /** A folder of one space goes to another with its subfolders and everything in them; returns how many bookmarks went. */
  moveFolderToSpace(folder: string, spaceId: string, fromSpaceId = this.activeSpaceId): number {
    if (spaceId === fromSpaceId || !this.getSpace(spaceId)) return 0;
    const within = (path: string | null): boolean => path === folder || path?.startsWith(`${folder}/`) === true;
    const moved = this.bookmarks.filter((b) => b.spaceId === fromSpaceId && within(b.folder));
    if (moved.length === 0) return 0;
    this.bookmarks = this.bookmarks.filter((b) => !moved.includes(b));
    for (const bookmark of moved) this.shelve(bookmark, spaceId);
    const from = this.foldedIn(fromSpaceId);
    for (const path of [...from]) {
      if (!within(path)) continue;
      from.delete(path);
      this.foldedIn(spaceId).add(path);
    }
    this.emitChange();
    return moved.length;
  }

  private foldedIn(spaceId: string): Set<string> {
    let folded = this.folded.get(spaceId);
    if (!folded) {
      folded = new Set();
      this.folded.set(spaceId, folded);
    }
    return folded;
  }

  removeBookmark(id: string): boolean {
    const index = this.bookmarks.findIndex((b) => b.id === id);
    if (index === -1) return false;
    this.bookmarks.splice(index, 1);
    this.emitChange();
    return true;
  }

  /** The bookmarks of a folder and of the folders inside it, in their order (one space's). */
  bookmarksUnder(folder: string, spaceId = this.activeSpaceId): Bookmark[] {
    return this.bookmarks.filter((b) => b.spaceId === spaceId && (b.folder === folder || b.folder?.startsWith(`${folder}/`) === true));
  }

  /** A bookmark folder goes with everything in it. Returns how many bookmarks went. */
  removeFolder(folder: string, spaceId = this.activeSpaceId): number {
    const gone = new Set(this.bookmarksUnder(folder, spaceId).map((b) => b.id));
    const folded = this.folded.get(spaceId);
    let changed = gone.size > 0;
    for (const path of [...(folded ?? [])]) {
      if (path === folder || path.startsWith(`${folder}/`)) {
        folded!.delete(path);
        changed = true;
      }
    }
    if (!changed) return 0;
    this.bookmarks = this.bookmarks.filter((b) => !gone.has(b.id));
    this.emitChange();
    return gone.size;
  }

  updateBookmark(id: string, patch: { title?: string | undefined; folder?: string | null | undefined; favicon?: string | null | undefined }): void {
    const bookmark = this.getBookmark(id);
    if (!bookmark) return;
    if (patch.title !== undefined && patch.title.trim()) bookmark.title = patch.title.trim();
    if (patch.favicon !== undefined) bookmark.favicon = patch.favicon;
    if (patch.folder !== undefined) {
      bookmark.folder = folderPath(patch.folder);
      // Keep folders contiguous: move next to its new siblings.
      this.bookmarks.splice(this.bookmarks.indexOf(bookmark), 1);
      this.placeBookmark(bookmark);
    }
    this.emitChange();
  }

  /**
   * A page that is not private showed its icon (main/tabs.ts): the bookmarks of that address wear it, and the bookmarks
   * and favorites of the same site that have none yet take it, so that what came from another browser without an icon
   * gets one when any page of its site is opened. Nothing is fetched for it. True when any changed.
   */
  iconSeen(url: string, icon: string): boolean {
    if (!icon.startsWith('data:image/') || icon.length > ICON_SEEN_MAX) return false;
    const site = siteOf(url);
    let changed = false;
    for (const bookmark of this.bookmarks) {
      if (bookmark.split || bookmark.favicon === icon) continue;
      if (bookmark.url === url || (!bookmark.favicon && site !== null && siteOf(bookmark.url) === site)) {
        bookmark.favicon = icon;
        changed = true;
      }
    }
    for (const favorite of this.favorites) {
      if (favorite.split || favorite.folder || favorite.favicon || !favorite.url || site === null || siteOf(favorite.url) !== site) continue;
      favorite.favicon = icon;
      changed = true;
    }
    if (changed) this.emitChange();
    return changed;
  }

  /**
   * A bookmark to the place a drop names, in one step: into `folder` (null: the top level), right before `beforeId` when
   * that is another bookmark of its space, else after the last bookmark of that folder (at the end for the top level).
   * The folder is the one named, never one read from a neighbour (`moveBookmark` takes the folder of the bookmark it
   * lands beside, which would put a top-level bookmark let go under the last top-level row into the folder after it).
   */
  placeBookmarkAt(id: string, folder: string | null, beforeId: string | null): void {
    const bookmark = this.getBookmark(id);
    if (!bookmark) return;
    const shelf = this.bookmarks.filter((b) => b.spaceId === bookmark.spaceId);
    // Before itself is where it stands: before what follows it.
    const anchor = beforeId === id ? (shelf[shelf.indexOf(bookmark) + 1]?.id ?? null) : beforeId;
    this.bookmarks.splice(this.bookmarks.indexOf(bookmark), 1);
    bookmark.folder = folderPath(folder);
    this.placeBookmark(bookmark, anchor ?? undefined);
    this.emitChange();
  }

  /**
   * A folder with everything in it to the place a drop names, in one step: nested in `into` (null: the top level), its
   * bookmarks kept together right before `beforeId` (a bookmark outside the folder), else after the last bookmark of
   * `into` (at the end for the top level). A folder never goes into itself or a folder inside it.
   */
  placeFolder(folder: string, into: string | null, beforeId: string | null, spaceId = this.activeSpaceId): void {
    if (into !== null && (into === folder || into.startsWith(`${folder}/`))) return;
    const within = (path: string | null, of: string): boolean => path === of || path?.startsWith(`${of}/`) === true;
    const shelf = this.bookmarks.filter((b) => b.spaceId === spaceId);
    const moved = shelf.filter((b) => within(b.folder, folder));
    if (moved.length === 0) return;
    const rest = shelf.filter((b) => !moved.includes(b));
    // Before one of its own: where it stands, before what follows it.
    let anchor = beforeId;
    if (anchor !== null && moved.some((b) => b.id === anchor)) anchor = shelf.slice(shelf.indexOf(moved.at(-1)!) + 1).find((b) => !moved.includes(b))?.id ?? null;
    const segment = folder.includes('/') ? folder.slice(folder.lastIndexOf('/') + 1) : folder;
    const next = into ? `${into}/${segment}` : segment;
    if (next !== folder) this.rewriteFolderPrefix(spaceId, folder, next);
    let at = anchor === null ? -1 : rest.findIndex((b) => b.id === anchor);
    if (at === -1) {
      const last = into === null ? -1 : rest.findLastIndex((b) => within(b.folder, into));
      at = last === -1 ? rest.length : last + 1;
    }
    this.reshelve(spaceId, [...rest.slice(0, at), ...moved, ...rest.slice(at)]);
    this.emitChange();
  }

  /** `toIndex` counts among the bookmarks of the bookmark's own space. */
  moveBookmark(id: string, toIndex: number): void {
    const bookmark = this.getBookmark(id);
    if (!bookmark) return;
    const shelf = this.bookmarks.filter((b) => b.spaceId === bookmark.spaceId);
    const from = shelf.indexOf(bookmark);
    const to = Math.max(0, Math.min(shelf.length - 1, toIndex));
    if (from === to) return;
    shelf.splice(from, 1);
    // Adopt the folder of the neighbour at the destination so a drop into a folder joins it.
    const neighbour = shelf[to] ?? shelf[to - 1];
    if (neighbour) bookmark.folder = neighbour.folder;
    shelf.splice(to, 0, bookmark);
    this.reshelve(bookmark.spaceId, shelf);
    this.emitChange();
  }

  toggleFolder(folder: string, spaceId = this.activeSpaceId): void {
    const folded = this.foldedIn(spaceId);
    if (folded.has(folder)) folded.delete(folder);
    else folded.add(folder);
    this.emitChange();
  }

  /** Renames the last segment of a folder path; subfolders and collapsed state follow. */
  renameFolder(folder: string, name: string, spaceId = this.activeSpaceId): void {
    const clean = folderSegment(name);
    if (!clean) return;
    const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : null;
    const next = parent ? `${parent}/${clean}` : clean;
    if (next === folder) return;
    this.rewriteFolderPrefix(spaceId, folder, next);
    this.emitChange();
  }

  /** Nests `folder` inside `into` (null = top level); a folder cannot move into itself or its children. */
  moveFolder(folder: string, into: string | null, spaceId = this.activeSpaceId): void {
    if (into !== null && (into === folder || into.startsWith(`${folder}/`))) return;
    const segment = folder.includes('/') ? folder.slice(folder.lastIndexOf('/') + 1) : folder;
    const next = into ? `${into}/${segment}` : segment;
    if (next === folder) return;
    this.rewriteFolderPrefix(spaceId, folder, next);
    // Keep the moved folder's bookmarks next to the destination folder's.
    if (into) {
      const shelf = this.bookmarks.filter((b) => b.spaceId === spaceId);
      const moved = shelf.filter((b) => b.folder === next || b.folder?.startsWith(`${next}/`));
      const rest = shelf.filter((b) => !moved.includes(b));
      const last = rest.map((b) => (b.folder === into || b.folder?.startsWith(`${into}/`) ? 1 : 0)).lastIndexOf(1);
      this.reshelve(spaceId, last === -1 ? [...rest, ...moved] : [...rest.slice(0, last + 1), ...moved, ...rest.slice(last + 1)]);
    }
    this.emitChange();
  }

  private rewriteFolderPrefix(spaceId: string, from: string, to: string): void {
    for (const b of this.bookmarks) {
      if (b.spaceId !== spaceId) continue;
      if (b.folder === from) b.folder = to;
      else if (b.folder?.startsWith(`${from}/`)) b.folder = `${to}${b.folder.slice(from.length)}`;
    }
    const folded = this.foldedIn(spaceId);
    for (const f of [...folded]) {
      if (f === from || f.startsWith(`${from}/`)) {
        folded.delete(f);
        folded.add(`${to}${f.slice(from.length)}`);
      }
    }
  }

  /** Every folder path of one space, including ancestors that hold only subfolders, in order of first appearance. */
  bookmarkFolders(spaceId = this.activeSpaceId): string[] {
    const out: string[] = [];
    for (const b of this.bookmarks) {
      if (b.spaceId !== spaceId || !b.folder) continue;
      const parts = b.folder.split('/');
      for (let i = 1; i <= parts.length; i++) {
        const path = parts.slice(0, i).join('/');
        if (!out.includes(path)) out.push(path);
      }
    }
    return out;
  }

  // ----- archive ------------------------------------------------------------------

  /**
   * Archives a project in Mozel's own mark: its folder leaves the right sidebar's list for its
   * Archived, in every space; nothing is closed, moved or deleted (its folder, tabs and conversations stay as they are).
   * False when it was archived already.
   */
  archiveProject(root: string, name: string, now = Date.now(), section?: ProjectSection): boolean {
    // In one section of the right sidebar: a host's, or Mozel's own (null). Without one, the mark of before the
    // sections, which holds in every section (only marks read back from an older profile are such).
    const key = section === undefined ? `*|${root}` : sectionKey(root, section);
    if (this.archivedProjects.has(key)) return false;
    this.archivedProjects.set(key, { root, name: name.trim().slice(0, 80) || (root.split(/[\\/]/).filter(Boolean).pop() ?? root), archivedAt: now, ...(section !== undefined ? { hostId: section } : {}) });
    this.emitChange();
    return true;
  }

  /** Takes Mozel's mark off a project in one section (none: the mark of before the sections). False when it had none. */
  unarchiveProject(root: string, section?: ProjectSection): boolean {
    if (!this.archivedProjects.delete(section === undefined ? `*|${root}` : sectionKey(root, section))) return false;
    this.emitChange();
    return true;
  }

  /** Whether Mozel's mark takes the project out of this section (none given: out of any). */
  isProjectArchived(root: string, section?: ProjectSection): boolean {
    const marks = [...this.archivedProjects.values()];
    return section === undefined ? marks.some((mark) => mark.root === root) : markedIn(marks, root, section);
  }

  /** Mozel's archived projects, the newest first. */
  listArchivedProjects(): ArchivedProject[] {
    return [...this.archivedProjects.values()].sort((a, b) => b.archivedAt - a.archivedAt).map((one) => ({ ...one }));
  }

  /** Whether any space that is not private has a folder for this project. */
  hasProjectFolder(root: string): boolean {
    return this.spaces.some((space) => !space.private && space.groups.some((group) => group.root === root));
  }

  listArchived(): ArchivedTab[] {
    return this.archived.map((t) => ({ ...t }));
  }

  /**
   * Web tabs untouched for `maxAgeMs`, except pinned, active, or shown in a layout; and never a tab the user or an agent
   * put somewhere on purpose: a tab open at a favorite or a bookmark, a tab in any folder (a project's tray, a project's
   * folder, a folder of the user's own), or a tab in a split. What is left is the loose list of pages, which is what the
   * sweep is for.
   */
  archiveStale(maxAgeMs: number, now = Date.now()): ArchivedTab[] {
    const moved: ArchivedTab[] = [];
    for (const space of this.spaces) {
      if (space.private) continue; // private tabs are never written anywhere, the archive included
      for (const itemId of [...space.itemIds]) {
        const item = this.items.get(itemId);
        if (!item || item.kind !== 'web' || item.pinned || item.url === '') continue;
        if (space.activeItemId === itemId || space.layout?.itemIds.includes(itemId)) continue;
        if ((item.favoriteId ?? null) !== null || (item.bookmarkId ?? null) !== null) continue;
        const split = space.splits.find((one) => one.itemIds.includes(itemId));
        if (split || space.groupOf[itemId] !== undefined) continue;
        const last = this.lastActive.get(itemId) ?? now; // unknown age: start the clock now
        if (!this.lastActive.has(itemId)) this.lastActive.set(itemId, now);
        if (now - last < maxAgeMs) continue;
        const tab: ArchivedTab = { id: randomUUID(), url: item.url, title: item.title, favicon: item.favicon, spaceId: space.id, archivedAt: now };
        space.itemIds.splice(space.itemIds.indexOf(itemId), 1);
        this.items.delete(itemId);
        this.lastActive.delete(itemId);
        this.archived.unshift(tab);
        moved.push(tab);
      }
    }
    if (this.archived.length > ARCHIVE_LIMIT) this.archived.length = ARCHIVE_LIMIT;
    if (moved.length > 0) this.emitChange();
    return moved;
  }

  /** Brings an archived tab back as a new web item in its old space (or the active one). */
  restoreArchived(id: string): WebItem | null {
    const index = this.archived.findIndex((t) => t.id === id);
    if (index === -1) return null;
    const [tab] = this.archived.splice(index, 1);
    if (!tab) return null;
    const spaceId = this.getSpace(tab.spaceId) ? tab.spaceId : this.activeSpaceId;
    const item = this.createWebItem(tab.url, { spaceId });
    this.updateItem<WebItem>(item.id, { title: tab.title, favicon: tab.favicon });
    return item;
  }

  /** null removes every archived tab. */
  removeArchived(id: string | null): void {
    this.archived = id === null ? [] : this.archived.filter((t) => t.id !== id);
    this.emitChange();
  }

  getSpace(spaceId: string): Space | undefined {
    return this.spaces.find((s) => s.id === spaceId);
  }

  getActiveSpace(): Space {
    return this.getSpace(this.activeSpaceId) ?? this.spaces[0]!;
  }

  listSpaces(): readonly Space[] {
    return this.spaces;
  }

  /** A web tab by its id; undefined for any other kind. */
  webItem(itemId: string): WebItem | undefined {
    const item = this.items.get(itemId);
    return item?.kind === 'web' ? item : undefined;
  }

  /** Every web tab, in no particular order. */
  webItems(): WebItem[] {
    return [...this.items.values()].filter((item): item is WebItem => item.kind === 'web');
  }

  getItem(itemId: string): Item | undefined {
    return this.items.get(itemId);
  }

  listItems(): Item[] {
    return [...this.items.values()];
  }

  getActiveItem(): Item | undefined {
    const space = this.getActiveSpace();
    return space.activeItemId ? this.items.get(space.activeItemId) : undefined;
  }

  spaceOfItem(itemId: string): Space | undefined {
    return this.spaces.find((s) => s.itemIds.includes(itemId));
  }

  // ----- spaces ---------------------------------------------------------------

  createSpace(name?: string, isPrivate = false): Space {
    const space = this.newSpace(name, isPrivate, this.spaces.find((s) => s.id === this.activeSpaceId));
    this.activeSpaceId = space.id;
    this.emitChange();
    return space;
  }

  /** A space at the end of the strip that stays out of sight: the space in use stays in front (a browser's spaces brought in). */
  addSpace(name: string): Space {
    const space = this.newSpace(name, false, this.getActiveSpace());
    this.emitChange();
    return space;
  }

  /** A space at the end of the strip, shown nowhere yet. It starts with the colours of the space it is made from (docs/decisions/0008-one-glass.md). */
  private newSpace(name: string | undefined, isPrivate: boolean, from: Space | undefined): Space {
    const space = makeSpace({
      id: randomUUID(),
      name: name?.trim() || (isPrivate ? 'Private' : `Space ${this.spaces.length + 1}`),
      glyph: null,
      icon: null,
      colour: from?.colour ?? null,
      accent: from?.accent ?? null,
      private: isPrivate,
      groups: [],
      groupOf: {},
      itemIds: [],
      activeItemId: null,
      projectRoot: null,
      splits: [],
      lens: null,
      order: 'arranged',
      folds: [],
    });
    this.spaces.push(space);
    return space;
  }

  activateSpace(spaceId: string): boolean {
    if (!this.getSpace(spaceId) || this.activeSpaceId === spaceId) return false;
    this.activeSpaceId = spaceId;
    this.emitChange();
    return true;
  }

  /** The next or the previous space, passing over those other windows show (each is in front in its own window). */
  activateSpaceByOffset(offset: number): void {
    const ring = this.spaces.filter((s) => s.id === this.activeSpaceId || this.windowShowing(s.id) === null);
    const index = ring.findIndex((s) => s.id === this.activeSpaceId);
    const next = ring[(index + offset + ring.length) % ring.length];
    if (next) this.activateSpace(next.id);
  }

  /** `glyph`, when given, is the space's mark as text: a glyph of its own (which takes the place of an icon), or null for its letter. */
  renameSpace(spaceId: string, name: string, glyph?: string | null, accent?: Space['accent']): void {
    const space = this.getSpace(spaceId);
    if (!space) return;
    space.name = name.trim() || space.name;
    if (glyph !== undefined) this.markSpace(space, glyph === null ? null : { glyph });
    if (accent !== undefined) space.accent = accent;
    this.emitChange();
  }

  /** What a space's disc wears: a ready-made icon, a glyph of its own, or neither (its first letter). */
  setSpaceMark(spaceId: string, mark: SpaceMark): void {
    const space = this.getSpace(spaceId);
    if (!space) return;
    const before = `${space.icon} ${space.glyph}`;
    this.markSpace(space, mark);
    if (`${space.icon} ${space.glyph}` !== before) this.emitChange();
  }

  /** One or the other, never both; a glyph that is only spaces is none. */
  private markSpace(space: Space, mark: SpaceMark): void {
    const icon = mark && 'icon' in mark ? spaceIconId(mark.icon) : null;
    space.icon = icon;
    space.glyph = icon === null && mark && 'glyph' in mark ? ownGlyph(mark.glyph) : null;
  }

  /** The view a space's list is shown through: the focus on a project's folder, or null for everything. */
  setLens(spaceId: string, lens: SpaceLens | null): void {
    const space = this.getSpace(spaceId);
    if (!space) return;
    if (lens?.kind === 'project' && !space.groups.some((g) => g.id === lens.groupId && g.root !== null)) return;
    const next = lens ? { ...lens } : null;
    if (JSON.stringify(next) === JSON.stringify(space.lens)) return;
    space.lens = next;
    this.emitChange();
  }

  /** A folder went: a focus on it ends, and the list shows everything again. */
  private forgetLens(space: Space, groupId: string): void {
    if (space.lens?.kind === 'project' && space.lens.groupId === groupId) space.lens = null;
  }

  /** A section of a space's list folded away or back: only what is drawn changes. */
  setFold(spaceId: string, section: SectionName, folded: boolean): void {
    const space = this.getSpace(spaceId);
    if (!space || space.folds.includes(section) === folded) return;
    space.folds = folded ? SECTION_NAMES.filter((one) => one === section || space.folds.includes(one)) : space.folds.filter((one) => one !== section);
    this.emitChange();
  }

  /** The order a space's list is shown in (shared/list-order.ts); the arranged order itself is not touched. */
  setOrder(spaceId: string, order: ListOrder): void {
    const space = this.getSpace(spaceId);
    if (!space || space.order === order) return;
    space.order = order;
    this.emitChange();
  }

  /** The space's main colour; null is the built-in palettes (Midnight, Sunny). */
  setSpaceColour(spaceId: string, colour: string | null): void {
    this.setSpaceColours(spaceId, { colour });
  }

  /** A space's main colour and its accent (null: Auto). */
  setSpaceColours(spaceId: string, patch: Partial<Pick<Space, 'colour' | 'accent'>>): void {
    const space = this.getSpace(spaceId);
    if (!space) return;
    const next = { colour: patch.colour === undefined ? space.colour : hexColour(patch.colour), accent: patch.accent === undefined ? space.accent : patch.accent };
    if (next.colour === space.colour && next.accent === space.accent) return;
    Object.assign(space, next);
    this.emitChange();
  }

  /**
   * The colours an older profile kept for the whole app go to each space that has none of its
   * own: the colours are the spaces' only (docs/decisions/0008-one-glass.md). The app's default
   * colours (no colour, Auto accent) move nothing; its colour of what waits is not carried over
   * (it is always Auto). Says whether anything moved.
   */
  adoptAppColours(app: { colour: string | null; accent: AccentSetting }): boolean {
    const colour = hexColour(app.colour);
    const accent = app.accent === 'mono' ? null : app.accent;
    let moved = false;
    for (const space of this.spaces) {
      if (colour && !space.colour) {
        space.colour = colour;
        moved = true;
      }
      if (accent && !space.accent) {
        space.accent = accent;
        moved = true;
      }
    }
    if (moved) this.emitChange();
    return moved;
  }

  /** Startup "fresh": every unpinned web tab goes to the archive; spaces, pins and layouts stay. */
  archiveAll(now = Date.now()): number {
    let moved = 0;
    for (const space of this.spaces) {
      if (space.private) continue;
      for (const itemId of [...space.itemIds]) {
        const item = this.items.get(itemId);
        if (!item || item.kind !== 'web' || item.pinned || item.url === '') continue;
        this.leaveSplit(space, itemId);
        this.archived.unshift({ id: randomUUID(), url: item.url, title: item.title, favicon: item.favicon, spaceId: space.id, archivedAt: now });
        space.itemIds.splice(space.itemIds.indexOf(itemId), 1);
        this.items.delete(itemId);
        this.lastActive.delete(itemId);
        if (space.activeItemId === itemId) space.activeItemId = space.itemIds[0] ?? null;
        moved += 1;
      }
    }
    if (this.archived.length > ARCHIVE_LIMIT) this.archived.length = ARCHIVE_LIMIT;
    if (moved > 0) this.emitChange();
    return moved;
  }

  /** Removes a space and its items. Returns the removed item ids. Never removes the last space. */
  moveSpace(spaceId: string, toIndex: number): void {
    const from = this.spaces.findIndex((s) => s.id === spaceId);
    if (from === -1) return;
    const [space] = this.spaces.splice(from, 1);
    if (!space) return;
    this.spaces.splice(Math.max(0, Math.min(toIndex, this.spaces.length)), 0, space);
    this.emitChange();
  }

  /** `evenLast`: the last space goes too, and a new one takes its place (a private window's, closed while it is the only space). */
  removeSpace(spaceId: string, evenLast = false): string[] {
    if (this.spaces.length <= 1 && !(evenLast && this.spaces[0]?.id === spaceId)) return [];
    const index = this.spaces.findIndex((s) => s.id === spaceId);
    if (index === -1) return [];
    if (this.spaces.length === 1) this.newSpace('Home', false, undefined);
    const [space] = this.spaces.splice(index, 1);
    const removed = space!.itemIds;
    for (const itemId of removed) this.items.delete(itemId);
    // What was closed in a private space goes with it: "reopen" must not carry its pages into another space.
    if (space!.private) {
      this.closed = this.closed.filter((entry) => entry.spaceId !== spaceId);
      this.closedSplits = this.closedSplits.filter((entry) => entry.spaceId !== spaceId);
    }
    const heir = (this.spaces[index] ?? this.spaces[index - 1])!;
    this.bequeath(space!, heir);
    // A window that showed it shows the space beside it, or the nearest one no other window shows, or a new one.
    for (const [key, shown] of this.shownIn) {
      if (shown !== spaceId) continue;
      const near = [...this.spaces.slice(index), ...this.spaces.slice(0, index).reverse()];
      this.shownIn.set(key, (near.find((s) => this.windowShowing(s.id) === null) ?? this.newSpace(undefined, false, heir)).id);
    }
    if (this.idle === spaceId) this.idle = heir.id;
    this.ephemeral.delete(spaceId);
    for (const [key, made] of [...this.madeBy]) if (made === spaceId) this.madeBy.delete(key);
    this.emitChange();
    return removed;
  }

  /** The space that takes what a removed one kept: the one beside it (the next, else the one before). */
  heirOf(spaceId: string): Space | undefined {
    const index = this.spaces.findIndex((s) => s.id === spaceId);
    return index === -1 ? undefined : (this.spaces[index + 1] ?? this.spaces[index - 1]);
  }

  /**
   * What a removed space kept is not thrown away with its tabs: its favorites go to the space
   * beside it, its bookmarks into a folder there that bears its name.
   */
  private bequeath(gone: Space, heir: Space): void {
    for (const favorite of this.favorites.filter((f) => f.spaceId === gone.id)) {
      // Only a page can be "there already": two folders, or two splits, are two things even when neither has an address.
      const shown = isPageFavorite(favorite) && this.favorites.some((f) => f !== favorite && isPageFavorite(f) && f.url === favorite.url && (f.spaceId === null || f.spaceId === heir.id));
      if (shown) this.favorites.splice(this.favorites.indexOf(favorite), 1);
      else favorite.spaceId = heir.id;
    }
    const folder = folderSegment(gone.name) || 'Space';
    const left = this.bookmarks.filter((b) => b.spaceId === gone.id);
    this.bookmarks = this.bookmarks.filter((b) => b.spaceId !== gone.id);
    for (const bookmark of left) {
      bookmark.folder = bookmark.folder ? `${folder}/${bookmark.folder}` : folder;
      this.shelve(bookmark, heir.id);
    }
    for (const path of this.folded.get(gone.id) ?? []) this.foldedIn(heir.id).add(`${folder}/${path}`);
    this.folded.delete(gone.id);
  }

  // ----- items ----------------------------------------------------------------

  createWebItem(url: string, options: InsertOptions = {}): WebItem {
    const item = freshWebItem(randomUUID(), url);
    this.insertItem(item, options);
    return item;
  }

  /** Makes a tab an agent's (its profile, lent or not), or takes a lent one back. */
  setAgentOf(itemId: string, agent: WebItem['agent']): void {
    const item = this.items.get(itemId);
    if (item?.kind !== 'web') return;
    item.agent = agent;
    this.emitChange();
  }

  createTerminalItem(init: TerminalItemInit, options: InsertOptions = {}): TerminalItem {
    const item: TerminalItem = { kind: 'terminal', id: randomUUID(), pinned: false, ...init, tmuxName: init.tmuxName ?? null };
    this.insertItem(item, options);
    return item;
  }

  /**
   * Moves an item to another space (appended). `quiet`: the tab goes without coming to the front there (a drop into
   * another space's folder from the right sidebar); else it is the one in front of its new space, which is the space in
   * front.
   */
  moveItemToSpace(itemId: string, spaceId: string, quiet = false): boolean {
    const source = this.spaceOfItem(itemId);
    const target = this.getSpace(spaceId);
    if (!source || !target || source.id === target.id) return false;
    // A tab of a project stays the project's: it joins the other space's folder of that project.
    const split = source.splits.find((sp) => sp.itemIds.includes(itemId));
    const project = this.projectOf(source, split ? split.id : itemId);
    source.itemIds.splice(source.itemIds.indexOf(itemId), 1);
    if (source.activeItemId === itemId) source.activeItemId = source.itemIds[0] ?? null;
    this.leaveGroup(source, itemId);
    this.leaveSplit(source, itemId);
    if (project?.root) target.groupOf[itemId] = this.projectGroupIn(target, project.root, project.name).id;
    target.itemIds.push(itemId);
    if (!quiet) {
      target.activeItemId = itemId;
      this.activeSpaceId = target.id;
    }
    this.emitChange();
    return true;
  }

  /**
   * A project's tab pressed in the right sidebar, which draws every space's projects: shown in the
   * window's space. One its space already is, it comes to the front; one another space holds moves into this space's folder
   * of its project (made when missing) and comes to the front; one shown in another window's space stays there, and that
   * window comes forward (`activateItem` raises it). A space is where a tab lives: the move is the one way to show it here.
   */
  showHere(itemId: string): boolean {
    const space = this.spaceOfItem(itemId);
    if (!space) return false;
    const here = this.getActiveSpace();
    if (space.id === here.id || this.windowShowing(space.id) !== null) return this.activateItem(itemId);
    return this.moveItemToSpace(itemId, here.id);
  }

  /** A tab for a board file (shared/board.ts), named after the file unless `title` says otherwise. */
  createBoardItem(init: { path: string; title?: string }, options: InsertOptions = {}): BoardItem {
    const item: BoardItem = {
      kind: 'board',
      id: randomUUID(),
      path: init.path,
      title: init.title ?? path.basename(init.path).replace(BOARD_FILE, ''),
      pinned: false,
    };
    this.insertItem(item, options);
    return item;
  }

  /** A tab for a conversation the engine keeps (main/agent/engine.ts). */
  createAgentItem(init: { threadId: string; title: string; presetId: string; cwd: string; quick?: boolean }, options: InsertOptions = {}): AgentItem {
    // A conversation pinned on the right comes back pinned (its host turned off and on again).
    const item: AgentItem = { kind: 'agent', id: randomUUID(), pinned: this.pinboard.some((entry) => entry.place === 'pinned' && entry.ref.kind === 'conversation' && entry.ref.threadId === init.threadId), ...init };
    this.insertItem(item, options);
    return item;
  }

  /** The agent of a conversation's tab is another one now (the conversation was handed over). */
  setAgentPreset(threadId: string, presetId: string): void {
    const item = this.findAgentItem(threadId);
    if (!item || item.presetId === presetId) return;
    item.presetId = presetId;
    this.emitChange();
  }

  findAgentItem(threadId: string): AgentItem | undefined {
    for (const item of this.items.values()) if (item.kind === 'agent' && item.threadId === threadId) return item;
    return undefined;
  }

  findTerminalItem(sessionId: string): TerminalItem | undefined {
    for (const item of this.items.values()) if (item.kind === 'terminal' && item.sessionId === sessionId) return item;
    return undefined;
  }

  /** The terminal tab that shows this session: as its own, or in one of its panes. */
  findTerminalOf(sessionId: string): TerminalItem | undefined {
    for (const item of this.items.values()) if (item.kind === 'terminal' && (item.sessionId === sessionId || (item.panes && paneOfSession(item, sessionId) !== null))) return item;
    return undefined;
  }

  /** When the item was last in front (or made), for ⌘T's recent things; undefined for an item it never knew. */
  lastActiveAt(itemId: string): number | undefined {
    return this.lastActive.get(itemId);
  }

  activateItem(itemId: string): boolean {
    const space = this.spaceOfItem(itemId);
    if (!space) return false;
    const changed = this.activeSpaceId !== space.id || space.activeItemId !== itemId;
    if (space.activeItemId !== null && space.activeItemId !== itemId) this.cameFrom.set(itemId, space.activeItemId);
    this.activeSpaceId = space.id;
    space.activeItemId = itemId;
    this.lastActive.set(itemId, Date.now());
    if (changed) this.emitChange();
    return true;
  }

  /**
   * A space's tabs in the order the sidebar shows them: those that belong to a favorite, as the
   * tiles stand; the tabs of the list; those that belong to a bookmark, as its rows stand. (In
   * `itemIds` a tab that belongs somewhere stands wherever it was made: nothing shows it there.)
   */
  orderSeen(space: Space = this.getActiveSpace()): { atFavorites: string[]; list: string[]; atBookmarks: string[] } {
    this.settleHomes();
    const web = (itemId: string): HomedItem | null => {
      const item = this.items.get(itemId);
      return atHome(item) ? item : null;
    };
    const kept = space.itemIds.filter((itemId) => web(itemId) !== null);
    const placeOf = (item: HomedItem | null, key: 'favoriteId' | 'bookmarkId'): string | null => (item === null ? null : key === 'favoriteId' ? (item.favoriteId ?? null) : item.kind === 'web' ? item.bookmarkId : null);
    const at = <T extends { id: string }>(places: readonly T[], key: 'favoriteId' | 'bookmarkId'): string[] =>
      places.map((place) => kept.find((itemId) => placeOf(web(itemId), key) === place.id)).filter((itemId): itemId is string => itemId !== undefined);
    return { atFavorites: at(this.listFavorites(space.id), 'favoriteId'), list: space.itemIds.filter((itemId) => web(itemId) === null), atBookmarks: at(this.listBookmarks(space.id), 'bookmarkId') };
  }

  /** The next or the previous tab, through all that are open, in the order they are seen. */
  activateItemByOffset(offset: number): void {
    const space = this.getActiveSpace();
    const seen = this.orderSeen(space);
    const order = [...seen.atFavorites, ...seen.list, ...seen.atBookmarks];
    if (order.length === 0) return;
    const index = space.activeItemId ? order.indexOf(space.activeItemId) : -1;
    const next = order[(index + offset + order.length) % order.length];
    if (next) this.activateItem(next);
  }

  /** The n-th tab of the list (the last for -1): the rows that can be counted. A tab at a favorite or a bookmark has no number. */
  activateItemAt(index: number): void {
    const { list } = this.orderSeen();
    const itemId = index === -1 ? list.at(-1) : list[index];
    if (itemId) this.activateItem(itemId);
  }

  /** Which tab opened which (a page's `window.open`, a link for a new tab). For this run only: nothing of it is saved. */
  private readonly openers = new Map<string, string>();
  /** Which tab was in front before this one came there. For this run only. */
  private readonly cameFrom = new Map<string, string>();

  /** The tab whose page opened `itemId`, while it is still there. */
  openerOf(itemId: string): string | null {
    const opener = this.openers.get(itemId);
    return opener !== undefined && this.items.has(opener) ? opener : null;
  }

  /** `itemId` was opened by the page in `openerId`. */
  setOpener(itemId: string, openerId: string): void {
    if (itemId !== openerId && this.items.has(itemId) && this.items.has(openerId)) this.openers.set(itemId, openerId);
  }

  /** Removes the item; the neighbour (next, else previous) becomes active. Web and board items can be reopened. */
  closeItem(itemId: string): Item | null {
    const item = this.items.get(itemId);
    const space = this.spaceOfItem(itemId);
    if (!item || !space) return null;
    const index = space.itemIds.indexOf(itemId);
    space.itemIds.splice(index, 1);
    this.items.delete(itemId);
    this.leaveGroup(space, itemId);
    this.leaveSplit(space, itemId);
    if (space.activeItemId === itemId) {
      // A window that a page opened (a sign-in, a payment) hands the view back to that page when
      // it goes, as a window of its own would: not to whichever tab stood next to it.
      const opener = this.openers.get(itemId);
      const before = this.cameFrom.get(itemId);
      const ofList = (other: string | undefined): boolean => other !== undefined && !atHome(this.items.get(other));
      space.activeItemId =
        opener !== undefined && space.itemIds.includes(opener)
          ? opener
          : atHome(item)
            ? // A tab at a favorite or a bookmark stands among no rows: the tab that was in front before it comes back.
              before !== undefined && space.itemIds.includes(before)
              ? before
              : (space.itemIds.find(ofList) ?? space.itemIds[index] ?? space.itemIds[index - 1] ?? null)
            : // A tab of the list hands over to its neighbour in the list (the next, else the one before), not to a
              // tab that only stands beside it in the order of their making and is shown at a tile or a bookmark.
              (space.itemIds.slice(index).find(ofList) ?? space.itemIds.slice(0, index).reverse().find(ofList) ?? space.itemIds[index] ?? space.itemIds[index - 1] ?? null);
    }
    this.openers.delete(itemId);
    this.cameFrom.delete(itemId);
    // A terminal's program is gone with it, and a conversation is put away as its task is: neither comes back by "reopen".
    if (item.kind !== 'terminal' && item.kind !== 'agent' && !(item.kind === 'web' && item.url === '')) {
      this.closed.push({ item: { ...item }, spaceId: space.id, index, private: space.private });
      if (this.closed.length > CLOSED_STACK_LIMIT) this.closed.shift();
    }
    this.emitChange();
    return item;
  }

  /** Recently closed web and board items, newest first (for the palette). */
  listClosed(): Array<{ itemId: string; title: string; url: string }> {
    const here = (entry: { spaceId: string; private: boolean }): boolean => this.closedHere(entry);
    const items = [...this.closed].filter(here).reverse().map((entry) => ({ itemId: entry.item.id, title: entry.item.title, url: entry.item.kind === 'web' ? entry.item.url : '' }));
    const splits = [...this.closedSplits].filter(here).reverse().map((c) => ({
      itemId: `${CLOSED_SPLIT_PREFIX}${c.id}`,
      title: `${c.saved.name} · ${countLeaves(c.saved.root)} panes`,
      url: '',
    }));
    return [...splits, ...items];
  }

  /**
   * What was closed in a private space is named, and comes back, only while that space is the
   * open one: seen from another space it is not there (and it goes for good with its space).
   */
  private closedHere(entry: { spaceId: string; private: boolean }): boolean {
    return !entry.private || entry.spaceId === this.activeSpaceId;
  }

  /** Re-creates one specific closed item (palette "Recently closed"). */
  reopenClosedById(itemId: string): Item | null {
    const index = this.closed.findIndex((entry) => entry.item.id === itemId && this.closedHere(entry));
    if (index === -1) return null;
    const [entry] = this.closed.splice(index, 1);
    if (entry) this.forgetClosedPage(entry.item.id);
    return entry ? this.restoreClosed(entry) : null;
  }

  /** Re-creates the most recently closed web or board item that is named here (new id, same place if possible). */
  reopenClosed(): Item | null {
    for (let index = this.closed.length - 1; index >= 0; index -= 1) {
      const entry = this.closed[index]!;
      if (!this.closedHere(entry)) continue;
      this.closed.splice(index, 1);
      this.forgetClosedPage(entry.item.id);
      return this.restoreClosed(entry);
    }
    return null;
  }

  private restoreClosed(entry: ClosedEntry): Item | null {
    // A private tab comes back in its own space or not at all.
    if (entry.private && !this.getSpace(entry.spaceId)) return null;
    const space = this.getSpace(entry.spaceId) ?? this.getActiveSpace();
    // It comes back where it was shown: at its favorite or bookmark, while that is there for it (`settleHomes`)
    // and no other tab has taken the place meanwhile (then it is a row, and the other stays where it is).
    const was = entry.item.kind === 'web' ? homeOf(entry.item) : null;
    const home = was !== null && this.liveItemOf(was, space.id) === undefined ? was : null;
    const item: Item =
      entry.item.kind === 'web'
        ? {
            ...freshWebItem(randomUUID(), entry.item.url),
            title: entry.item.title,
            favicon: entry.item.favicon,
            pinned: entry.item.pinned,
            favoriteId: home !== null && 'favoriteId' in home ? home.favoriteId : null,
            bookmarkId: home !== null && 'bookmarkId' in home ? home.bookmarkId : null,
          }
        : { ...entry.item, id: randomUUID() };
    this.items.set(item.id, item);
    const at = Math.min(entry.index, space.itemIds.length);
    space.itemIds.splice(at, 0, item.id);
    space.activeItemId = item.id;
    this.activeSpaceId = space.id;
    this.emitChange();
    return item;
  }

  // ----- the broom: ordinary pages closed together, and put back (shared/ordinary-pages.ts) ------

  /**
   * Notes where the ordinary pages among `itemIds` stand before they close (each is closed by the caller, which asks the
   * page first): the rest of the ids are not ordinary pages of this space and are left out. Null when none is.
   */
  beginClosingPages(spaceId: string, itemIds: readonly string[]): { id: string; ids: string[] } | null {
    const space = this.getSpace(spaceId);
    if (!space) return null;
    const asked = new Set(itemIds);
    const ids = space.itemIds.filter((itemId) => asked.has(itemId) && isOrdinaryPage(this.items.get(itemId), space));
    if (ids.length === 0) return null;
    const pages: ClosedPages['pages'] = new Map();
    for (const itemId of ids) pages.set(itemId, { item: { ...(this.items.get(itemId) as WebItem) }, groupId: space.groupOf[itemId] ?? null, lastActive: this.lastActive.get(itemId) });
    const record: ClosedPages = { id: randomUUID(), spaceId, order: [...space.itemIds], front: space.activeItemId, after: null, pages };
    this.closedPages.push(record);
    if (this.closedPages.length > CLOSED_PAGES_KEPT) this.closedPages.shift();
    return { id: record.id, ids };
  }

  /** The pages of that closing that did close (a page may keep its tab when asked); how many. None: nothing to undo. */
  endClosingPages(id: string, closed: readonly string[]): number {
    const record = this.closedPages.find((one) => one.id === id);
    if (!record) return 0;
    for (const itemId of [...record.pages.keys()]) if (!closed.includes(itemId) || this.items.has(itemId)) record.pages.delete(itemId);
    record.after = this.getSpace(record.spaceId)?.activeItemId ?? null;
    if (record.pages.size === 0) this.closedPages = this.closedPages.filter((one) => one !== record);
    return record.pages.size;
  }

  /**
   * Undo: the pages of a closing come back, each where it stood among what is still there (after the nearest tab that
   * stood before it), in its folder if that is still there, with the time it was last used (an order by time keeps it
   * in place), as one change. The one that was in front comes back to the front when nothing else was brought there
   * since. A page brought back meanwhile by Reopen Closed Tab is not brought back twice. How many came back.
   */
  bringPagesBack(id: string): number {
    const record = this.closedPages.find((one) => one.id === id);
    this.closedPages = this.closedPages.filter((one) => one.id !== id);
    const space = record ? this.getSpace(record.spaceId) : undefined;
    if (!record || !space || record.pages.size === 0) return 0;
    const fresh = new Map<string, string>();
    const now = [...space.itemIds];
    const present = (oldId: string): number => now.indexOf(fresh.get(oldId) ?? oldId);
    for (const [position, oldId] of record.order.entries()) {
      const page = record.pages.get(oldId);
      if (!page) continue;
      let at = -1;
      for (let before = position - 1; before >= 0 && at === -1; before -= 1) {
        const found = present(record.order[before]!);
        if (found !== -1) at = found + 1;
      }
      for (let next = position + 1; next < record.order.length && at === -1; next += 1) {
        const found = present(record.order[next]!);
        if (found !== -1) at = found;
      }
      const item: WebItem = { ...freshWebItem(randomUUID(), page.item.url), title: page.item.title, favicon: page.item.favicon, customTitle: page.item.customTitle };
      this.items.set(item.id, item);
      this.lastActive.set(item.id, page.lastActive ?? Date.now());
      if (page.groupId !== null && space.groups.some((group) => group.id === page.groupId)) space.groupOf[item.id] = page.groupId;
      now.splice(at === -1 ? now.length : at, 0, item.id);
      fresh.set(oldId, item.id);
    }
    space.itemIds = now;
    if (record.front !== null && fresh.has(record.front) && space.activeItemId === record.after) space.activeItemId = fresh.get(record.front)!;
    // What Reopen Closed Tab would bring back is here again: it is not offered a second time.
    this.closed = this.closed.filter((entry) => !fresh.has(entry.item.id));
    this.emitChange();
    return fresh.size;
  }

  /** A page that a closing holds was brought back another way: Undo leaves it out. */
  private forgetClosedPage(itemId: string): void {
    for (const record of this.closedPages) record.pages.delete(itemId);
  }

  // ----- favorites: a space's own, and the few kept in every space ------------------

  /** What one space shows (the open one unless another is named): the favorites kept in every space, then its own. */
  listFavorites(spaceId = this.activeSpaceId): readonly Favorite[] {
    return [...this.favorites.filter((f) => f.spaceId === null), ...this.favorites.filter((f) => f.spaceId === spaceId)];
  }

  /** Every favorite, whichever space shows it. */
  allFavorites(): readonly Favorite[] {
    return this.favorites;
  }

  getFavorite(id: string): Favorite | undefined {
    return this.favorites.find((f) => f.id === id);
  }

  /** Among what one space shows. */
  findFavoriteByUrl(url: string, spaceId = this.activeSpaceId): Favorite | undefined {
    return this.listFavorites(spaceId).find((f) => f.url === url);
  }

  /** A favorite of one space (the open one unless another is named); null keeps it in every space. */
  addFavorite(url: string, title = '', favicon: string | null = null, spaceId: string | null = this.activeSpaceId): Favorite {
    const existing = spaceId === null ? this.favorites.find((f) => f.spaceId === null && f.url === url) : this.findFavoriteByUrl(url, spaceId);
    if (existing) return existing;
    const favorite: Favorite = { id: randomUUID(), url, title, favicon, split: null, folder: null, spaceId };
    this.favorites.push(favorite);
    this.emitChange();
    return favorite;
  }

  /**
   * Where a favorite shows: in one space, or in every space (null). It goes to the end of that
   * part of the row. Kept everywhere, it stands for the tiles of the same page single spaces
   * had; given to a space that shows the page already, it is not kept twice.
   */
  setFavoriteSpace(id: string, spaceId: string | null): boolean {
    const favorite = this.getFavorite(id);
    if (!favorite || favorite.spaceId === spaceId || (spaceId !== null && !this.getSpace(spaceId))) return false;
    this.favorites.splice(this.favorites.indexOf(favorite), 1);
    // A tile of the same page. (A folder or a split has no address: none of them is another's twin,
    // and keeping one in every space must not take the others away.)
    const twin = (f: Favorite): boolean => isPageFavorite(favorite) && isPageFavorite(f) && f.url === favorite.url;
    if (spaceId === null) this.favorites = this.favorites.filter((f) => !twin(f));
    if (spaceId === null || !this.favorites.some((f) => twin(f) && (f.spaceId === null || f.spaceId === spaceId))) {
      favorite.spaceId = spaceId;
      this.favorites.push(favorite);
    }
    // Where its tile no longer shows, what was bound to it is let go.
    if (spaceId !== null) {
      for (const space of this.spaces) {
        if (space.id === spaceId) continue;
        for (const split of space.splits) if (split.favoriteId === id) split.favoriteId = null;
        for (const group of space.groups) if (group.favoriteId === id) group.favoriteId = null;
      }
    }
    this.emitChange();
    return true;
  }

  /**
   * The split as a favorite tile of its space. The split stays open and is
   * bound to the tile: the tile shows this split, with its sessions, instead of making another.
   * What the tile keeps is the arrangement as slots, to make the split again once it is closed.
   * A split that has a tile already brings it up to date (`updated`).
   */
  favoriteSplit(splitId: string): { favorite: Favorite; updated: boolean } | null {
    const found = this.findSplit(splitId);
    const saved = this.savedSplitOf(splitId);
    if (!found || !saved) return null;
    const bound = found.split.favoriteId ? this.favorites.find((f) => f.id === found.split.favoriteId && f.split) : undefined;
    if (bound) {
      bound.split = saved;
      bound.title = saved.name;
      this.emitChange();
      return { favorite: bound, updated: true };
    }
    const favorite: Favorite = { id: randomUUID(), url: '', title: saved.name, favicon: null, split: saved, folder: null, spaceId: found.space.id };
    this.favorites.push(favorite);
    found.split.favoriteId = favorite.id;
    this.emitChange();
    return { favorite, updated: false };
  }

  addSplitFavorite(splitId: string): Favorite | null {
    return this.favoriteSplit(splitId)?.favorite ?? null;
  }

  /** The folder as a favorite tile of its space, bound to it as a split is. A folder with nothing that can be opened again is not saved. */
  favoriteGroup(groupId: string): { favorite: Favorite; updated: boolean } | null {
    const space = this.spaces.find((s) => s.groups.some((g) => g.id === groupId));
    const group = space?.groups.find((g) => g.id === groupId);
    const saved = this.savedFolderOf(groupId);
    if (!space || !group || !saved || saved.members.length === 0) return null;
    const bound = group.favoriteId ? this.favorites.find((f) => f.id === group.favoriteId && f.folder) : undefined;
    if (bound) {
      bound.folder = saved;
      bound.title = saved.name;
      this.emitChange();
      return { favorite: bound, updated: true };
    }
    const favorite: Favorite = { id: randomUUID(), url: '', title: saved.name, favicon: null, split: null, folder: saved, spaceId: space.id };
    this.favorites.push(favorite);
    group.favoriteId = favorite.id;
    this.emitChange();
    return { favorite, updated: false };
  }

  /** A folder's members as slots and saved splits, in list order. A tab with no address yet (a new tab) is left out. */
  savedFolderOf(groupId: string): SavedFolder | null {
    const space = this.spaces.find((s) => s.groups.some((g) => g.id === groupId));
    const group = space?.groups.find((g) => g.id === groupId);
    if (!space || !group) return null;
    const members: SavedMember[] = [];
    for (const memberId of this.groupMembers(groupId)) {
      const split = this.savedSplitOf(memberId);
      if (split) {
        members.push({ kind: 'split', split });
        continue;
      }
      const item = this.items.get(memberId);
      if (!item || item.kind === 'project' || (item.kind === 'web' && !item.url)) continue;
      members.push({ kind: 'tab', slot: sceneSlotOf(item) });
    }
    return { name: group.name, members, ...(group.root ? { root: group.root } : {}) };
  }

  /**
   * Whether a split or folder that arrives in `space` may keep its favorite: the tile is shown
   * there (a favorite of every space, or of that one), and nothing in that space is bound to it
   * already. Otherwise the star would mark something whose tile is not there, and the tile in
   * the space it left would point at nothing: the binding is let go, and the tile makes its
   * split or folder again when it is asked for.
   */
  private keepsFavorite(favoriteId: string | null, space: Space): string | null {
    if (favoriteId === null) return null;
    const favorite = this.favorites.find((candidate) => candidate.id === favoriteId);
    if (!favorite || (favorite.spaceId !== null && favorite.spaceId !== space.id)) return null;
    if (space.splits.some((sp) => sp.favoriteId === favoriteId) || space.groups.some((g) => g.favoriteId === favoriteId)) return null;
    return favoriteId;
  }

  /** The open split a favorite is bound to, in one space (the open one unless another is named). */
  liveSplitOf(favoriteId: string, spaceId = this.activeSpaceId): Split | undefined {
    return this.getSpace(spaceId)?.splits.find((sp) => sp.favoriteId === favoriteId);
  }

  /** The open folder a favorite is bound to, in one space. */
  liveGroupOf(favoriteId: string, spaceId = this.activeSpaceId): TabGroup | undefined {
    return this.getSpace(spaceId)?.groups.find((g) => g.favoriteId === favoriteId);
  }

  // ----- a tab that belongs to a favorite or a bookmark (shared/home.ts) ----------------

  /** The open tab of a favorite or a bookmark, in one space. */
  liveItemOf(home: Home, spaceId = this.activeSpaceId): HomedItem | undefined {
    this.settleHomes();
    for (const itemId of this.getSpace(spaceId)?.itemIds ?? []) {
      const item = this.items.get(itemId);
      if (belongsTo(item, home)) return item;
    }
    return undefined;
  }

  /**
   * Puts a tab at a favorite or a bookmark (it was opened from there, or saved there while
   * open), or makes it a tab of the list again (null). The favorite or bookmark has one tab in a
   * space: the one that had the place before is a tab of the list again.
   */
  keepItem(itemId: string, home: Home | null): boolean {
    const item = this.items.get(itemId);
    const space = this.spaceOfItem(itemId);
    // A page goes to a favorite or a bookmark; a conversation (a quick chat, main decides) to a favorite only.
    if (!item || !space || !(item.kind === 'web' || (item.kind === 'agent' && (home === null || 'favoriteId' in home)))) return false;
    const set = (target: HomedItem, to: Home | null): void => {
      target.favoriteId = to !== null && 'favoriteId' in to ? to.favoriteId : null;
      if (target.kind === 'web') target.bookmarkId = to !== null && 'bookmarkId' in to ? to.bookmarkId : null;
    };
    if (home === null) {
      if (!atHome(item)) return true;
      set(item, null);
      this.emitChange();
      return true;
    }
    const was = homeOf(item);
    if (sameHome(was, home)) return true;
    const before = space.itemIds.map((otherId) => this.items.get(otherId)).filter((other): other is HomedItem => other !== item && belongsTo(other, home));
    for (const other of before) set(other, null);
    set(item, home);
    this.settleHomes();
    if (sameHome(homeOf(item), home)) {
      this.emitChange();
      return true;
    }
    // It cannot be there (it does not stand alone, or the place is not this space's): all is as it was.
    set(item, was);
    for (const other of before) set(other, home);
    this.settleHomes();
    return false;
  }

  /**
   * A tab is shown at its favorite or bookmark only while that is there for it (a page, of
   * this space or of every space; one tab each) and while the tab stands alone: pinned, in a
   * folder or in a split it is a tab of the list. Whatever changed, this makes it so again: it
   * runs before anything is shown or saved, so no operation has to remember the rule.
   */
  private settleHomes(): void {
    for (const space of this.spaces) {
      const taken = new Set<string>();
      for (const itemId of space.itemIds) {
        const item = this.items.get(itemId);
        if (!atHome(item)) continue;
        const alone = !item.pinned && !(itemId in space.groupOf) && !space.splits.some((sp) => sp.itemIds.includes(itemId));
        const favoriteId = item.favoriteId ?? null;
        const bookmarkId = item.kind === 'web' ? item.bookmarkId : null;
        const favorite = favoriteId !== null ? this.favorites.find((f) => f.id === favoriteId) : undefined;
        const bookmark = favoriteId === null && bookmarkId !== null ? this.bookmarks.find((b) => b.id === bookmarkId) : undefined;
        const home =
          favorite && !favorite.split && !favorite.folder && (favorite.spaceId === null || favorite.spaceId === space.id)
            ? `favorite:${favorite.id}`
            : bookmark && !bookmark.split && bookmark.spaceId === space.id
              ? `bookmark:${bookmark.id}`
              : null;
        if (alone && home !== null && !taken.has(home)) {
          taken.add(home);
          if (favoriteId !== null && item.kind === 'web') item.bookmarkId = null;
          continue;
        }
        item.favoriteId = null;
        if (item.kind === 'web') item.bookmarkId = null;
      }
    }
    this.settleShelves();
  }

  /**
   * Two shelves: in a space's list the tabs of projects' folders stand first, project by project, and
   * everything else after them, each in the order it had. A project is where work goes on for weeks, a
   * page for minutes: mixed, the long-lived would be pushed about by the short-lived, and what waits for
   * the user would stand at another height every time. Made true wherever the order is read
   * (`settleHomes`), so that the sidebar, the next tab and the n-th tab all agree.
   */
  private settleShelves(): void {
    for (const space of this.spaces) {
      const projects = new Set(space.groups.filter((group) => group.root !== null).map((group) => group.id));
      if (projects.size === 0) continue;
      const projectOf = (itemId: string): string | null => {
        const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
        const groupId = space.groupOf[split ? split.id : itemId];
        return groupId !== undefined && projects.has(groupId) ? groupId : null;
      };
      // A project's tabs together, the projects in the order their first tabs stand.
      const shelves = new Map<string, string[]>();
      const rest: string[] = [];
      for (const itemId of space.itemIds) {
        const project = projectOf(itemId);
        if (project === null) rest.push(itemId);
        else shelves.set(project, [...(shelves.get(project) ?? []), itemId]);
      }
      const next = [...[...shelves.values()].flat(), ...rest];
      if (next.some((itemId, index) => itemId !== space.itemIds[index])) space.itemIds = next;
    }
  }

  /** Binds an open split to a favorite (it was just made from it). */
  bindSplit(splitId: string, favoriteId: string | null): void {
    const found = this.findSplit(splitId);
    if (!found || found.split.favoriteId === favoriteId) return;
    found.split.favoriteId = favoriteId;
    this.emitChange();
  }

  bindGroup(groupId: string, favoriteId: string | null): void {
    for (const space of this.spaces) {
      const group = space.groups.find((g) => g.id === groupId);
      if (!group || group.favoriteId === favoriteId) continue;
      group.favoriteId = favoriteId;
      this.emitChange();
      return;
    }
  }

  /**
   * Brings a favorite's saved arrangement up to date with the open split or folder it is bound
   * to: before that one is closed as a whole, or when the user asks. A favorite kept in every
   * space takes the one of the open space.
   */
  refreshFavorite(favoriteId: string, spaceId = this.activeSpaceId): boolean {
    const favorite = this.getFavorite(favoriteId);
    if (!favorite) return false;
    const split = this.liveSplitOf(favoriteId, spaceId);
    const group = this.liveGroupOf(favoriteId, spaceId);
    const savedSplit = favorite.split && split ? this.savedSplitOf(split.id) : null;
    const savedFolder = favorite.folder && group ? this.savedFolderOf(group.id) : null;
    if (savedSplit) {
      favorite.split = savedSplit;
      favorite.title = savedSplit.name;
    } else if (savedFolder && savedFolder.members.length > 0) {
      favorite.folder = savedFolder;
      favorite.title = savedFolder.name;
    } else return false;
    this.emitChange();
    return true;
  }

  addSplitBookmark(splitId: string, folder: string | null = null, beforeId?: string): Bookmark | null {
    const saved = this.savedSplitOf(splitId);
    if (!saved) return null;
    const bookmark: Bookmark = { id: randomUUID(), url: '', title: saved.name, favicon: null, folder: folderPath(folder), split: saved, spaceId: this.findSplit(splitId)?.space.id ?? this.activeSpaceId };
    this.placeBookmark(bookmark, beforeId);
    this.emitChange();
    return bookmark;
  }

  /** A split's panes as re-creatable slots (null when an item is missing). */
  savedSplitOf(splitId: string): SavedSplit | null {
    const found = this.findSplit(splitId);
    if (!found) return null;
    let missing = false;
    const root = mapLeaves(found.split.root, (itemId) => {
      const item = this.items.get(itemId);
      if (!item) missing = true;
      return item ? sceneSlotOf(item) : { kind: 'web' as const, url: '', title: '' };
    });
    return missing ? null : { name: found.split.name, root };
  }

  removeFavorite(id: string): boolean {
    const index = this.favorites.findIndex((f) => f.id === id);
    if (index === -1) return false;
    this.favorites.splice(index, 1);
    // What was bound to it is an ordinary split or folder again.
    for (const space of this.spaces) {
      for (const split of space.splits) if (split.favoriteId === id) split.favoriteId = null;
      for (const group of space.groups) if (group.favoriteId === id) group.favoriteId = null;
    }
    this.emitChange();
    return true;
  }

  updateFavorite(id: string, patch: Partial<Pick<Favorite, 'title' | 'favicon'>>): void {
    const favorite = this.favorites.find((f) => f.id === id);
    if (!favorite) return;
    let changed = false;
    if (patch.title !== undefined && patch.title !== favorite.title) {
      favorite.title = patch.title;
      changed = true;
    }
    if (patch.favicon !== undefined && patch.favicon !== favorite.favicon) {
      favorite.favicon = patch.favicon;
      changed = true;
    }
    if (changed) this.emitChange();
  }

  /**
   * `toIndex` counts in the row as the favorite's space shows it. A favorite stays in its part
   * of the row: those kept in every space stand first, in every space at the same place.
   */
  moveFavorite(id: string, toIndex: number): void {
    const favorite = this.getFavorite(id);
    if (!favorite) return;
    const part = this.favorites.filter((f) => f.spaceId === favorite.spaceId);
    const lead = favorite.spaceId === null ? 0 : this.favorites.filter((f) => f.spaceId === null).length;
    const from = part.indexOf(favorite);
    const to = Math.max(0, Math.min(part.length - 1, toIndex - lead));
    if (from === to) return;
    part.splice(from, 1);
    part.splice(to, 0, favorite);
    let next = 0;
    this.favorites = this.favorites.map((f) => (f.spaceId === favorite.spaceId ? part[next++]! : f));
    this.emitChange();
  }

  // ----- splits (layouts), project root -----------------------------------------------

  /**
   * Installs a tree as the shown split (null or one leaf = no split). The split holding the
   * active item is replaced when it shares a pane with the tree (a preset over the tab in front);
   * otherwise the split that holds one of the tree's items, else a new split. Items taken from other
   * splits leave them (a split with one pane left dissolves). Keeps the active item inside.
   * A new split stands in the folder of its first tab that has one (so that a drop of a project's tab
   * onto another does not make a split outside the project), and its tabs are no longer pinned, as when a tab
   * is added to a split by its header.
   */
  private setRoot(space: Space, root: Tree<string> | null, name?: string): void {
    const current = this.activeSplitOf(space);
    if (!root || countLeaves(root) < 2) {
      const only = root ? leaves(root)[0] : undefined;
      if (current) this.dropSplit(space, current.id);
      if (only && space.itemIds.includes(only)) space.activeItemId = only;
      return;
    }
    const itemIds = leaves(root);
    // Two tabs dropped together while another split is in front leave that split whole.
    const shares = (split: Split): boolean => split.itemIds.some((id) => itemIds.includes(id));
    const target = (current && shares(current) ? current : null) ?? space.splits.find(shares) ?? null;
    // The folder the tabs stood in, read before any of them leaves its split.
    const folder = target ? null : (itemIds.map((id) => this.folderOf(id)).find((groupId) => groupId !== null) ?? null);
    for (const id of itemIds) if (this.items.get(id)?.pinned) this.pinItem(id, false);
    for (const other of [...space.splits]) {
      if (other === target) continue;
      let pruned: Tree<string> | null = other.root;
      for (const id of itemIds) if (pruned) pruned = removeLeaf(pruned, id);
      if (!pruned || countLeaves(pruned) < 2) this.dropSplit(space, other.id);
      else if (pruned !== other.root) {
        other.root = pruned;
        other.itemIds = leaves(pruned);
      }
    }
    if (target) {
      target.root = root;
      target.itemIds = itemIds;
      if (name) target.name = name;
    } else {
      const split: Split = { id: randomUUID(), name: name?.trim() || 'Split', root, itemIds, collapsed: false, pinned: false, favoriteId: null };
      space.splits.push(split);
      if (folder && space.groups.some((group) => group.id === folder)) space.groupOf[split.id] = folder;
    }
    if (!space.activeItemId || !itemIds.includes(space.activeItemId)) space.activeItemId = itemIds[0]!;
  }

  private activeSplitOf(space: Space): Split | null {
    return space.splits.find((sp) => space.activeItemId !== null && sp.itemIds.includes(space.activeItemId)) ?? null;
  }

  private findSplit(splitId: string): { space: Space; split: Split } | null {
    for (const space of this.spaces) {
      const split = space.splits.find((sp) => sp.id === splitId);
      if (split) return { space, split };
    }
    return null;
  }

  /** Removes a split object (its items stay open) and its folder membership. */
  private dropSplit(space: Space, splitId: string): void {
    space.splits = space.splits.filter((sp) => sp.id !== splitId);
    delete space.groupOf[splitId];
  }

  /** The item leaves whatever split holds it; a split left with one pane dissolves. */
  private leaveSplit(space: Space, itemId: string): void {
    const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
    if (!split) return;
    const root = removeLeaf(split.root, itemId);
    if (!root || countLeaves(root) < 2) this.dropSplit(space, split.id);
    else {
      split.root = root;
      split.itemIds = leaves(root);
    }
  }

  splitOfItem(itemId: string): Split | null {
    const space = this.spaceOfItem(itemId);
    return space?.splits.find((sp) => sp.itemIds.includes(itemId)) ?? null;
  }

  getSplit(splitId: string): Split | undefined {
    return this.findSplit(splitId)?.split;
  }

  renameSplit(splitId: string, name: string): void {
    const found = this.findSplit(splitId);
    if (!found) return;
    found.split.name = name.trim() || found.split.name;
    const favorite = found.split.favoriteId ? this.favorites.find((f) => f.id === found.split.favoriteId) : undefined;
    if (favorite?.split) {
      favorite.title = found.split.name;
      favorite.split = { ...favorite.split, name: found.split.name };
    }
    this.emitChange();
  }

  toggleSplit(splitId: string): void {
    const found = this.findSplit(splitId);
    if (!found) return;
    found.split.collapsed = !found.split.collapsed;
    this.emitChange();
  }

  /** Shows the split: its most recently used pane becomes the active item. */
  activateSplit(splitId: string): boolean {
    const found = this.findSplit(splitId);
    if (!found) return false;
    const recent = [...found.split.itemIds].sort((a, b) => (this.lastActive.get(b) ?? 0) - (this.lastActive.get(a) ?? 0))[0];
    return recent ? this.activateItem(recent) : false;
  }

  /** Appends an item as a new pane right of the split's last pane. */
  addToSplit(splitId: string, itemId: string): boolean {
    const found = this.findSplit(splitId);
    if (!found || !found.space.itemIds.includes(itemId) || found.split.itemIds.includes(itemId) || found.split.itemIds.length >= MAX_PANES) return false;
    const { space, split } = found;
    const item = this.items.get(itemId);
    if (item?.pinned) this.pinItem(itemId, false);
    this.leaveSplit(space, itemId);
    if (!space.splits.includes(split)) return false; // leaving dissolved it (should not happen)
    // The newcomer splits the largest pane along its longer side, so three panes make a T and four a 2×2.
    const target = largestLeaf(split.root, this.stageBox(), STAGE_GAP)?.value ?? split.itemIds[split.itemIds.length - 1]!;
    split.root = splitLeafAuto(split.root, target, itemId, this.stageBox(), STAGE_GAP);
    split.itemIds = leaves(split.root);
    space.activeItemId = itemId;
    this.emitChange();
    return true;
  }

  /** Takes an item out of its split; it stays open as a plain tab right after the split. */
  removeFromSplit(itemId: string): boolean {
    const space = this.spaceOfItem(itemId);
    const split = space?.splits.find((sp) => sp.itemIds.includes(itemId));
    if (!space || !split) return false;
    this.leaveSplit(space, itemId);
    this.emitChange();
    return true;
  }

  /** Moves every pane of the split so the block sits at `toIndex` in the list (reading order). */
  moveSplit(splitId: string, toIndex: number): void {
    const found = this.findSplit(splitId);
    if (!found) return;
    const { space, split } = found;
    const rest = space.itemIds.filter((id) => !split.itemIds.includes(id));
    const to = Math.max(0, Math.min(rest.length, toIndex));
    space.itemIds = [...rest.slice(0, to), ...split.itemIds, ...rest.slice(to)];
    this.emitChange();
  }

  pinSplit(splitId: string, pinned: boolean): void {
    const found = this.findSplit(splitId);
    if (!found || found.split.pinned === pinned) return;
    found.split.pinned = pinned;
    // Pinned splits sit at the front of the list, after pinned tabs; unpinned ones go to the first open position.
    const { space, split } = found;
    const rest = space.itemIds.filter((id) => !split.itemIds.includes(id));
    const firstUnpinned = rest.findIndex((id) => !this.items.get(id)?.pinned && !space.splits.some((sp) => sp.pinned && sp.itemIds.includes(id)));
    const at = firstUnpinned === -1 ? rest.length : firstUnpinned;
    space.itemIds = [...rest.slice(0, at), ...split.itemIds, ...rest.slice(at)];
    this.emitChange();
  }

  /** ⌃⌘] / ⌃⌘[: shows the next or previous split of the active space (list order, wrapping). */
  cycleSplit(delta: 1 | -1): boolean {
    const space = this.getActiveSpace();
    const ordered = [...space.splits].sort((a, b) => space.itemIds.indexOf(a.itemIds[0]!) - space.itemIds.indexOf(b.itemIds[0]!));
    if (ordered.length === 0) return false;
    const current = this.activeSplitOf(space);
    const index = current ? ordered.indexOf(current) : -1;
    const next = index === -1 ? (delta === 1 ? ordered[0] : ordered[ordered.length - 1]) : ordered[(index + delta + ordered.length) % ordered.length];
    return next ? this.activateSplit(next.id) : false;
  }

  /** Remembers the split's arrangement so "recently closed" can bring it back as one. */
  recordClosedSplit(splitId: string): void {
    const saved = this.savedSplitOf(splitId);
    const space = this.spaces.find((s) => s.splits.some((sp) => sp.id === splitId));
    if (!saved || !space) return;
    this.closedSplits.push({ id: randomUUID(), saved, spaceId: space.id, private: space.private });
    if (this.closedSplits.length > CLOSED_SPLITS_LIMIT) this.closedSplits.shift();
  }

  /** Takes a closed split off the list, to be opened again. It opens where it was: its space becomes the open one first. */
  takeClosedSplit(closedId: string): SavedSplit | null {
    const index = this.closedSplits.findIndex((c) => c.id === closedId && this.closedHere(c));
    if (index === -1) return null;
    const [entry] = this.closedSplits.splice(index, 1);
    if (entry && this.getSpace(entry.spaceId)) this.activeSpaceId = entry.spaceId;
    this.emitChange();
    return entry?.saved ?? null;
  }

  /** Dissolves the split; its items stay open as tabs. */
  dissolveSplit(splitId: string): void {
    const found = this.findSplit(splitId);
    if (!found) return;
    this.dropSplit(found.space, splitId);
    this.emitChange();
  }

  /** Creates a split from a tree of items of the active space (saved splits, migrated scenes). */
  createSplitFromTree(root: Tree<string>, name?: string): Split | null {
    const space = this.getActiveSpace();
    const ids = leaves(root);
    if (ids.length < 2 || ids.some((id) => !space.itemIds.includes(id))) return null;
    const same = space.splits.find((sp) => sp.itemIds.length === ids.length && sp.itemIds.every((id) => ids.includes(id)));
    if (same) {
      same.root = root;
      same.itemIds = ids;
      if (name) same.name = name;
      this.activateSplit(same.id);
      this.emitChange();
      return same;
    }
    for (const id of ids) {
      const item = this.items.get(id);
      if (item?.pinned) this.pinItem(id, false);
      this.leaveSplit(space, id);
    }
    const split: Split = { id: randomUUID(), name: name?.trim() || 'Split', root, itemIds: ids, collapsed: false, pinned: false, favoriteId: null };
    space.splits.push(split);
    // Keep the panes together in the list, at the first pane's position.
    const first = Math.min(...ids.map((id) => space.itemIds.indexOf(id)));
    const rest = space.itemIds.filter((id) => !ids.includes(id));
    const to = Math.min(first, rest.length);
    space.itemIds = [...rest.slice(0, to), ...ids, ...rest.slice(to)];
    space.activeItemId = ids[0]!;
    this.emitChange();
    return split;
  }

  /** One of the five presets, filled from the active item outwards. */
  setLayout(kind: LayoutKind, itemIds: string[] = [], ratio?: number): boolean {
    const space = this.getActiveSpace();
    if (kind === 'single') {
      if (!this.activeSplitOf(space)) return false;
      this.setRoot(space, null);
      this.emitChange();
      return true;
    }
    const wanted = { columns: 2, rows: 2, triple: 3, grid: 4 }[kind];
    const chosen: string[] = [];
    for (const itemId of itemIds) if (space.itemIds.includes(itemId) && !chosen.includes(itemId)) chosen.push(itemId);
    if (space.activeItemId && !chosen.includes(space.activeItemId) && chosen.length < wanted) chosen.unshift(space.activeItemId);
    const activeIndex = space.activeItemId ? space.itemIds.indexOf(space.activeItemId) : 0;
    for (let offset = 1; chosen.length < wanted && offset < space.itemIds.length; offset++) {
      for (const candidate of [space.itemIds[activeIndex + offset], space.itemIds[activeIndex - offset]]) {
        if (candidate && !chosen.includes(candidate) && chosen.length < wanted) chosen.push(candidate);
      }
    }
    if (chosen.length < wanted) return false;
    const root = fromPreset(kind, chosen.slice(0, wanted), ratio ?? 0.5);
    if (!root) return false;
    this.setRoot(space, root);
    this.emitChange();
    return true;
  }

  /** Replaces the whole tree. Leaves must be items of the active space. */
  setLayoutTree(root: Tree<string> | null): void {
    const space = this.getActiveSpace();
    if (root && leaves(root).some((id) => !space.itemIds.includes(id))) return;
    this.setRoot(space, root);
    this.emitChange();
  }

  setSplitRatio(nodeId: string, ratio: number): void {
    const split = this.activeSplitOf(this.getActiveSpace());
    if (!split) return;
    split.root = setRatio(split.root, nodeId, clampRatio(ratio));
    this.emitChange();
  }

  flipSplit(splitId: string): void {
    const space = this.getActiveSpace();
    if (!space.layout) return;
    this.setRoot(space, flipSplit(space.layout.root, splitId));
    this.emitChange();
  }

  resetLayoutRatios(): void {
    const split = this.activeSplitOf(this.getActiveSpace());
    if (!split) return;
    split.root = resetRatios(split.root);
    this.emitChange();
  }

  /** Puts `itemId` into pane `pane` (reading order) of the current layout, swapping if already shown. */
  assignPane(pane: number, itemId: string): void {
    const space = this.getActiveSpace();
    if (!space.layout || pane < 0 || pane >= space.layout.itemIds.length || !space.itemIds.includes(itemId)) return;
    const target = space.layout.itemIds[pane]!;
    if (target === itemId) return;
    const root = hasLeaf(space.layout.root, itemId) ? swapLeaves(space.layout.root, target, itemId) : replaceLeaf(space.layout.root, target, leaf(itemId));
    this.setRoot(space, root);
    space.activeItemId = itemId;
    this.emitChange();
  }

  /** Drops one pane; its sibling takes the space. */
  removePane(pane: number): boolean {
    const space = this.getActiveSpace();
    if (!space.layout || pane < 0 || pane >= space.layout.itemIds.length) return false;
    const target = space.layout.itemIds[pane]!;
    this.setRoot(space, removeLeaf(space.layout.root, target));
    this.emitChange();
    return true;
  }

  /** Splits pane `pane` and puts `itemId` on the given side (up to MAX_PANES panes). */
  insertPane(pane: number, itemId: string, zone: InsertZone): boolean {
    const space = this.getActiveSpace();
    if (!space.itemIds.includes(itemId)) return false;
    const current = space.layout?.root ?? (space.activeItemId ? leaf(space.activeItemId) : null);
    if (!current) return false;
    const ids = leaves(current);
    if (ids.includes(itemId) || ids.length >= MAX_PANES || pane < 0 || pane >= ids.length) return false;
    this.setRoot(space, zone === 'auto' ? splitLeafAuto(current, ids[pane]!, itemId, this.stageBox(), STAGE_GAP) : splitLeaf(current, ids[pane]!, itemId, zone));
    space.activeItemId = itemId;
    this.emitChange();
    return true;
  }

  /** Re-tiles a split's panes into equal tiles for their count (2 columns, 1+2, 2×2, rows of 3 or 4), order kept. */
  tidySplit(splitId: string): boolean {
    const found = this.findSplit(splitId);
    if (!found) return false;
    const root = balancedTree(found.split.itemIds);
    if (!root || root.kind === 'leaf') return false;
    found.split.root = root;
    found.split.itemIds = leaves(root);
    this.emitChange();
    return true;
  }

  /**
   * Arranges a split's panes by a pattern (shared/layout.ts). `main` patterns give the larger
   * share to the pane in front when it is one of the split's, else to the first; the others keep
   * their order.
   */
  arrangeSplit(splitId: string, pattern: ArrangePattern): boolean {
    const found = this.findSplit(splitId);
    if (!found) return false;
    const ids = found.split.itemIds;
    const front = pattern.startsWith('main') && found.space.activeItemId && ids.includes(found.space.activeItemId) ? found.space.activeItemId : ids[0];
    const root = arrange(pattern.startsWith('main') && front ? [front, ...ids.filter((id) => id !== front)] : ids, pattern);
    if (!root || root.kind === 'leaf') return false;
    found.split.root = root;
    found.split.itemIds = leaves(root);
    this.emitChange();
    return true;
  }

  /** The stage's size in each window (the proportions of a split are worked out in the window in use). */
  private stages = new Map<string, { width: number; height: number }>();

  setStageBox(width: number, height: number): void {
    if (width > 0 && height > 0) this.stages.set(this.here, { width, height });
  }

  private stageBox(): Rect {
    const stage = this.stages.get(this.here) ?? { width: 1000, height: 700 };
    return { x: 0, y: 0, width: stage.width, height: stage.height };
  }

  /**
   * Moves a pane of the split to an edge of another (its grip or its cell of the map dragged to that edge, or the
   * keys): it leaves its place, and the pane it is moved to shares its own with it, on that side. The moved pane has
   * the keyboard.
   */
  movePane(pane: number, toPane: number, zone: 'left' | 'right' | 'top' | 'bottom'): boolean {
    const space = this.getActiveSpace();
    const ids = space.layout?.itemIds;
    if (!space.layout || !ids || pane === toPane || pane < 0 || toPane < 0 || pane >= ids.length || toPane >= ids.length) return false;
    const moving = ids[pane]!;
    const rest = removeLeaf(space.layout.root, moving);
    if (!rest) return false;
    this.setRoot(space, splitLeaf(rest, ids[toPane]!, moving, zone));
    space.activeItemId = moving;
    this.emitChange();
    return true;
  }

  swapPanes(pane: number, withPane: number): boolean {
    const space = this.getActiveSpace();
    const ids = space.layout?.itemIds;
    if (!space.layout || !ids || pane === withPane || pane < 0 || withPane < 0 || pane >= ids.length || withPane >= ids.length) return false;
    this.setRoot(space, swapLeaves(space.layout.root, ids[pane]!, ids[withPane]!));
    this.emitChange();
    return true;
  }

  setProjectRoot(spaceId: string, rootPath: string | null): void {
    const space = this.getSpace(spaceId);
    if (!space || space.projectRoot === rootPath) return;
    space.projectRoot = rootPath;
    this.emitChange();
  }

  pinItem(itemId: string, pinned: boolean): void {
    const item = this.items.get(itemId);
    const space = this.spaceOfItem(itemId);
    if (!item || !space || item.pinned === pinned) return;
    item.pinned = pinned;
    if (item.kind === 'web') item.pinnedUrl = pinned && item.url ? item.url : null;
    space.itemIds.splice(space.itemIds.indexOf(itemId), 1);
    const firstUnpinned = space.itemIds.findIndex((x) => !this.items.get(x)?.pinned);
    const boundary = firstUnpinned === -1 ? space.itemIds.length : firstUnpinned;
    space.itemIds.splice(boundary, 0, itemId); // pinned: end of pinned group; unpinned: start of unpinned group
    // A conversation's pin is a row of the right sidebar's pinned section, whoever pinned it (its menu, a
    // key, its host: T3's pin follows here, `syncHostItems`): put there, or taken out of it; a favorite of it that is pinned
    // goes under the pin (one place per thing), and an unpin leaves a favorite as it is. A private space keeps nothing.
    if (item.kind === 'agent' && !space.private) {
      const had = findOnPinboard(this.pinboard, { kind: 'conversation', threadId: item.threadId });
      if (pinned && had?.place !== 'pinned') this.pinboard = pinOnBoard(this.pinboard, this.thingOfConversation(item, space), 'pinned', null, randomUUID).board;
      else if (!pinned && had?.place === 'pinned') this.pinboard = takeOffBoard(this.pinboard, had.id);
    }
    this.emitChange();
  }

  // ----- the right sidebar's tiles and pinned rows (shared/pinboard.ts) ---------------------------

  listPinboard(): readonly PinboardEntry[] {
    return this.pinboard;
  }

  pinboardEntry(id: string): PinboardEntry | undefined {
    return this.pinboard.find((entry) => entry.id === id);
  }

  /** What a conversation's tab is on the pinboard: its thread, its name, its project's root, its host. */
  private thingOfConversation(item: AgentItem, space: Space): PinboardThing {
    const groupId = space.groupOf[space.splits.find((sp) => sp.itemIds.includes(item.id))?.id ?? item.id];
    const root = space.groups.find((group) => group.id === groupId)?.root ?? null;
    return { ref: { kind: 'conversation', threadId: item.threadId }, title: item.title, root, hostId: hostOfConversation(item.threadId)?.hostId ?? null };
  }

  /**
   * What a tab or a project's folder is on the pinboard: a conversation, a project's page (its own screen, at the page it
   * shows), a project (`page` given: that page of it). Null for anything else, and for what a private space holds.
   */
  pinboardThing(what: { itemId?: string; groupId?: string; page?: ProjectPage }, hostId: AgentHostId | null = null): PinboardThing | null {
    if (what.itemId !== undefined) {
      const item = this.items.get(what.itemId);
      const space = this.spaceOfItem(what.itemId);
      if (!item || !space || space.private) return null;
      if (item.kind === 'agent') return this.thingOfConversation(item, space);
      if (item.kind === 'project' && !item.threadId) return this.pinboardThing({ groupId: item.groupId, page: item.page }, hostId);
      return null;
    }
    const space = this.spaces.find((one) => one.groups.some((group) => group.id === what.groupId));
    const group = space?.groups.find((one) => one.id === what.groupId);
    if (!space || !group || group.root === null || space.private) return null;
    if (what.page !== undefined) return { ref: { kind: 'page', root: group.root, page: what.page }, title: group.name, root: group.root, hostId };
    return { ref: { kind: 'project', root: group.root }, title: group.name, root: group.root, hostId };
  }

  /** Puts it at `index` of `place` (its end when null); what was there already moves. */
  pinThing(thing: PinboardThing, place: PinboardPlace, index: number | null = null): PinboardEntry {
    const { board, entry } = pinOnBoard(this.pinboard, thing, place, index, randomUUID);
    this.pinboard = board;
    this.mirrorPins();
    this.emitChange();
    return entry;
  }

  movePinboardEntry(id: string, place: PinboardPlace, index: number): void {
    if (!this.pinboardEntry(id)) return;
    this.pinboard = moveOnBoard(this.pinboard, id, place, index);
    this.mirrorPins();
    this.emitChange();
  }

  removePinboardEntry(id: string): boolean {
    if (!this.pinboardEntry(id)) return false;
    this.pinboard = takeOffBoard(this.pinboard, id);
    this.mirrorPins();
    this.emitChange();
    return true;
  }

  /** Brings what an entry says when its thing is away up to date (its name as it was last seen). */
  renamePinboardEntry(id: string, title: string): void {
    const entry = this.pinboardEntry(id);
    if (!entry || entry.title === title || !title) return;
    entry.title = title.slice(0, 200);
    this.emitChange();
  }

  /**
   * A conversation's tab is pinned while, and only while, it is a pinned row on the right: what its host is told (T3's pin,
   * `t3PinsFollow`) and what a tab's menu says follow the pinboard. A private space's tabs keep their own pins.
   */
  private mirrorPins(): void {
    const pinned = new Set(this.pinboard.flatMap((entry) => (entry.place === 'pinned' && entry.ref.kind === 'conversation' ? [entry.ref.threadId] : [])));
    for (const item of this.items.values()) {
      if (item.kind !== 'agent' || this.spaceOfItem(item.id)?.private) continue;
      item.pinned = pinned.has(item.threadId);
    }
  }

  // ----- tab groups -------------------------------------------------------------

  /** A new folder around one item; the item moves next to the folder's position (its own). */
  createGroup(itemId: string, name = 'New Folder'): TabGroup | null {
    const space = this.spaceOfItem(itemId);
    if (!space) return null;
    const group: TabGroup = { id: randomUUID(), name: name.trim() || 'New Folder', collapsed: false, favoriteId: null, root: null };
    space.groups.push(group);
    space.groupOf[itemId] = group.id;
    this.emitChange();
    return group;
  }

  /**
   * A project's tray in a space: the folder on the left that holds what the project's agents made and the pages kept for
   * it (the right sidebar holds the agents, the left what they made). One a project
   * a space, found by the project's root, made when the space has none; its name follows the project's. The space in
   * front unless another is named.
   */
  trayFor(root: string, name: string, spaceId: string | null = null): TabGroup {
    const space = (spaceId !== null ? this.getSpace(spaceId) : undefined) ?? this.getActiveSpace();
    const wanted = name.trim().slice(0, 80) || 'Project';
    const had = space.groups.find((group) => group.tray === root);
    if (had) {
      if (had.name !== wanted) {
        had.name = wanted;
        this.emitChange();
      }
      return had;
    }
    const group: TabGroup = { id: randomUUID(), name: wanted, collapsed: false, favoriteId: null, root: null, tray: root };
    space.groups.push(group);
    this.emitChange();
    return group;
  }

  /**
   * A page or a board was sent to a project's conversation from the Agent picker:
   * it wears that conversation's mark from now on (the last one it was sent to), and moves into the project's tray of its
   * space, where the tray draws it under Browser or Board, unless it stays where it is (`movesIntoTray`: a private space,
   * a tab the user took out of a tray by hand, a place the user gave it). `project`: the conversation's project (its root
   * and name), null for none. Sent again, nothing is made twice. Returns whether it moved.
   */
  sendIntoTray(itemId: string, sent: SentTo, project: { root: string; name: string } | null): boolean {
    const item = this.items.get(itemId);
    const space = this.spaceOfItem(itemId);
    if (!space || (item?.kind !== 'web' && item?.kind !== 'board')) return false;
    item.sent = { threadId: sent.threadId, title: sent.title.slice(0, 200), at: sent.at };
    const groupId = space.groupOf[itemId];
    const folder = groupId !== undefined ? space.groups.find((group) => group.id === groupId) : undefined;
    const moves =
      project !== null &&
      movesIntoTray(
        {
          private: space.private,
          stayPut: item.stayPut === true,
          pinned: item.pinned,
          atHome: item.kind === 'web' && (item.favoriteId !== null || item.bookmarkId !== null),
          inSplit: space.splits.some((split) => split.itemIds.includes(itemId)),
          folder: folder ? { tray: folder.tray ?? null } : null,
        },
        project.root,
      );
    if (!moves) {
      this.emitChange();
      return false;
    }
    this.addToGroup(itemId, this.trayFor(project.root, project.name, space.id).id);
    return true;
  }

  /** Where tabs stand now, for `keptByHand` after a move by hand: each one's folder and whether it is a tray. */
  placesOf(itemIds: readonly string[]): Map<string, { groupId: string; tray: boolean } | null> {
    return new Map(
      itemIds.map((itemId) => {
        const groupId = this.folderOf(itemId);
        const tray = groupId !== null && this.spaces.some((space) => space.groups.some((group) => group.id === groupId && group.tray !== undefined));
        return [itemId, groupId === null ? null : { groupId, tray }];
      }),
    );
  }

  /**
   * After the user moved tabs by hand (a drop, a folder's menu, Move to Space, a tray dissolved): a sent tab that left its
   * tray loses its mark and is not moved by a later send. `before`: `placesOf` before the move.
   */
  keptByHand(before: ReadonlyMap<string, { groupId: string; tray: boolean } | null>): void {
    let changed = false;
    for (const [itemId, was] of before) {
      const item = this.items.get(itemId);
      if ((item?.kind !== 'web' && item?.kind !== 'board') || !item.sent || !was?.tray) continue;
      if (this.items.has(itemId) && this.folderOf(itemId) === was.groupId) continue;
      item.sent = null;
      item.stayPut = true;
      changed = true;
    }
    if (changed) this.emitChange();
  }

  /** A tray's day folder folded or opened by the user, by its day (`YYYY-MM-DD`). */
  foldTrayDay(groupId: string, key: string, folded: boolean): void {
    const group = this.spaces.flatMap((space) => space.groups).find((one) => one.id === groupId && one.tray !== undefined);
    if (!group || !TRAY_DAY_KEY.test(key)) return;
    group.dayFolds = { ...(group.dayFolds ?? {}), [key]: folded };
    this.emitChange();
  }

  /**
   * A tray's pages (web tabs that stand in it themselves, not in a split) with when each landed and whether it must stay
   * whatever the project keeps: in front, shown in the space's layout, pinned, at a favorite or a bookmark.
   */
  trayPages(groupId: string): Array<{ id: string; at: number; held: boolean }> {
    this.settleTrays();
    const space = this.spaces.find((one) => one.groups.some((group) => group.id === groupId && group.tray !== undefined));
    const group = space?.groups.find((one) => one.id === groupId);
    if (!space || !group) return [];
    const out: Array<{ id: string; at: number; held: boolean }> = [];
    for (const itemId of space.itemIds) {
      if (space.groupOf[itemId] !== groupId) continue;
      const item = this.items.get(itemId);
      if (item?.kind !== 'web') continue;
      const held = space.activeItemId === itemId || (space.layout?.itemIds.includes(itemId) ?? false) || item.pinned || atHome(item);
      out.push({ id: itemId, at: group.landed?.[itemId] ?? Date.now(), held });
    }
    return out;
  }

  /**
   * Pages closed into History › Archived, as the sweep closes them (what a project's trays do not keep): each leaves
   * its tray and its space; restored from History it comes back as a page of its own. Private pages are never archived.
   */
  archivePages(itemIds: readonly string[], now = Date.now()): ArchivedTab[] {
    const moved: ArchivedTab[] = [];
    for (const itemId of itemIds) {
      const item = this.items.get(itemId);
      const space = this.spaceOfItem(itemId);
      if (!item || item.kind !== 'web' || !space || space.private || item.url === '') continue;
      if (space.activeItemId === itemId || space.layout?.itemIds.includes(itemId)) continue;
      this.leaveSplit(space, itemId);
      this.leaveGroup(space, itemId);
      const tab: ArchivedTab = { id: randomUUID(), url: item.url, title: item.title, favicon: item.favicon, spaceId: space.id, archivedAt: now };
      space.itemIds.splice(space.itemIds.indexOf(itemId), 1);
      this.items.delete(itemId);
      this.lastActive.delete(itemId);
      this.archived.unshift(tab);
      moved.push(tab);
    }
    if (this.archived.length > ARCHIVE_LIMIT) this.archived.length = ARCHIVE_LIMIT;
    if (moved.length > 0) this.emitChange();
    return moved;
  }

  /**
   * What the trays know of when their tabs landed, made true before anything is shown or saved: a member with no
   * time (put there before, or by a path that sets the folder itself: a drop, an undo) counts from when it was last in
   * front, else from now; a member that left is forgotten.
   */
  private settleTrays(): void {
    const now = Date.now();
    for (const space of this.spaces) {
      for (const group of space.groups) {
        if (group.tray === undefined) continue;
        const members = Object.keys(space.groupOf).filter((memberId) => space.groupOf[memberId] === group.id);
        const landed: Record<string, number> = {};
        for (const memberId of members) landed[memberId] = group.landed?.[memberId] ?? this.lastActive.get(memberId) ?? now;
        group.landed = landed;
      }
    }
  }

  /** An empty folder in the active space. Folders live until they are dissolved, even with no tabs. */
  createEmptyGroup(name = 'New Folder'): TabGroup {
    const space = this.getActiveSpace();
    const group: TabGroup = { id: randomUUID(), name: name.trim() || 'New Folder', collapsed: false, favoriteId: null, root: null };
    space.groups.push(group);
    this.emitChange();
    return group;
  }

  /**
   * The folder of a project in the open space: where the tabs of the tasks given for it
   * gather, among the other tabs. Made when the space has none for that project (the first
   * task, or after the user dissolved it).
   */
  projectGroup(root: string, name: string): TabGroup {
    const group = this.projectGroupIn(this.getActiveSpace(), root, name);
    this.emitChange();
    return group;
  }

  /**
   * The folder of a project for what belongs to no window of its own (a thread of T3 Code's: main/t3/link.ts): where that
   * project's folder already stands in a space that is not private, else in the space in front, never in a private one.
   */
  sharedProjectGroup(root: string, name: string): { group: TabGroup; spaceId: string } | null {
    const open = this.spaces.filter((space) => !space.private);
    const holding = open.find((space) => space.groups.some((group) => group.root === root));
    const active = this.getActiveSpace();
    const space = holding ?? (active.private ? open[0] : active);
    if (!space) return null;
    const group = this.projectGroupIn(space, root, name);
    this.emitChange();
    return { group, spaceId: space.id };
  }

  /**
   * Where something new lands, by the view of the space in front (what is opened belongs where it was opened): the focus
   * on a project → that project; everything open and Browsing → no project.
   */
  landingProject(): TabGroup | null {
    const space = this.getActiveSpace();
    const lens = space.lens;
    return lens?.kind === 'project' ? (space.groups.find((group) => group.id === lens.groupId && group.root !== null) ?? null) : null;
  }

  /** Puts a tab just made into the project new things land in (asked for before it was made: making it moves the front). */
  landByMode(itemId: string, project: TabGroup | null): void {
    const space = this.spaceOfItem(itemId);
    if (!project || !space || !space.groups.some((group) => group.id === project.id)) return;
    space.groupOf[itemId] = project.id;
    this.emitChange();
  }

  /**
   * A page of a project's folder (its overview, changes, automations), one of each: the one open comes to the front;
   * else it is made in the folder, the overview first of the folder's tabs. `inSpaceId`: the page is shown in that space
   * (the window's, asked from the right sidebar) when the folder stands in another: it moves into that space's folder of
   * the project, as `showHere` moves a tab.
   */
  openProjectPage(groupId: string, page: ProjectPage, threadId: string | null = null, inSpaceId: string | null = null): ProjectItem | null {
    const space = this.spaces.find((one) => one.groups.some((group) => group.id === groupId && group.root !== null));
    const group = space?.groups.find((one) => one.id === groupId);
    if (!space || !group) return null;
    const elsewhere = inSpaceId !== null && inSpaceId !== space.id && this.windowShowing(space.id) === null && this.getSpace(inSpaceId) !== undefined;
    for (const item of this.items.values()) {
      if (item.kind !== 'project' || item.groupId !== groupId) continue;
      // The project's own screen is one tab that goes to the page asked for; an agent's page is its own tab.
      const own = threadId === null ? !item.threadId : item.threadId === threadId && item.page === page;
      if (!own) continue;
      if (item.page !== page) this.updateItem<ProjectItem>(item.id, { page, title: PROJECT_PAGE_TITLE[page] });
      if (elsewhere) this.moveItemToSpace(item.id, inSpaceId);
      else {
        this.activeSpaceId = space.id;
        this.activateItem(item.id);
      }
      this.emitChange();
      return this.items.get(item.id) as ProjectItem;
    }
    const item: ProjectItem = { kind: 'project', id: randomUUID(), groupId, page, title: PROJECT_PAGE_TITLE[page], pinned: false, threadId };
    const members = this.groupItemIds(groupId);
    this.insertItem(item, { spaceId: space.id });
    space.groupOf[item.id] = groupId;
    // The project's screen stands first in its folder; an agent's page right after that agent's tab.
    const agentTab = threadId === null ? undefined : members.find((id) => { const one = this.items.get(id); return one?.kind === 'agent' && one.threadId === threadId; });
    const at = threadId === null ? members[0] : (agentTab ?? members.at(-1));
    if (at !== undefined) {
      space.itemIds = space.itemIds.filter((id) => id !== item.id);
      const index = space.itemIds.indexOf(at);
      space.itemIds.splice(threadId === null ? index : index + 1, 0, item.id);
    }
    if (elsewhere) this.moveItemToSpace(item.id, inSpaceId);
    this.emitChange();
    return item;
  }

  /** The folder of a project in a given space, made when the space has none. */
  private projectGroupIn(space: Space, root: string, name: string): TabGroup {
    const existing = space.groups.find((group) => group.root === root);
    if (existing) return existing;
    // The folder of quick chats is named QUICK_CHATS, not after its folder on disk.
    const named = root === this.quickRoot ? QUICK_CHATS : name;
    const group: TabGroup = { id: randomUUID(), name: named.trim().slice(0, 80) || 'Project', collapsed: false, favoriteId: null, root };
    space.groups.push(group);
    return group;
  }

  /** Where quick chats (tasks without a project) have their folders: their folder in the list is "Quick chats". */
  private quickRoot: string | null = null;

  /**
   * Says where quick chats live; a folder of them that still has the name of the folder on disk (such as "scratch")
   * takes the name QUICK_CHATS. A name the user gave stays.
   */
  setQuickRoot(root: string): void {
    this.quickRoot = root;
    let renamed = false;
    for (const space of this.spaces)
      for (const group of space.groups)
        if (group.root === root && group.name === root.split(/[\\/]/).filter(Boolean).at(-1)) {
          group.name = QUICK_CHATS;
          renamed = true;
        }
    if (renamed) this.emitChange();
  }

  /** The project folder a member stands in, if its folder is one. */
  private projectOf(space: Space, memberId: string): TabGroup | null {
    const groupId = space.groupOf[memberId];
    return space.groups.find((group) => group.id === groupId && group.root !== null) ?? null;
  }

  /** The folder a tab stands in (its split's, when it is in one), or null. */
  folderOf(itemId: string): string | null {
    const space = this.spaceOfItem(itemId);
    if (!space) return null;
    const split = space.splits.find((s) => s.itemIds.includes(itemId));
    return space.groupOf[split ? split.id : itemId] ?? null;
  }

  /** Puts an item or a whole split into a folder. An item inside a split leaves the split first. */
  addToGroup(memberId: string, groupId: string): boolean {
    const found = this.findSplit(memberId);
    let space = found?.space ?? this.spaceOfItem(memberId);
    // A folder of another space (the right sidebar draws every space's projects): a tab moves there
    // first, quietly; a split stays in its space.
    const holding = this.spaces.find((one) => one.groups.some((g) => g.id === groupId));
    if (space && holding && holding.id !== space.id && !found && this.moveItemToSpace(memberId, holding.id, true)) space = holding;
    if (!space || !space.groups.some((g) => g.id === groupId)) return false;
    const moving = found ? found.split.itemIds : [memberId];
    if (!found) {
      const item = this.items.get(memberId);
      // (A conversation's pin is a row of the right sidebar's, not a place in the list: it keeps it in a folder.)
      if (item?.pinned && item.kind !== 'agent') this.pinItem(memberId, false);
      this.leaveSplit(space, memberId);
    }
    // A tray notes when each tab landed in it: the day folder it stands under.
    const target = space.groups.find((g) => g.id === groupId);
    if (target?.tray !== undefined && space.groupOf[memberId] !== groupId) target.landed = { ...(target.landed ?? {}), [memberId]: Date.now() };
    space.groupOf[memberId] = groupId;
    // Keep members together: place the new member right after the folder's last item.
    const others = this.groupItemIds(groupId).filter((id) => !moving.includes(id));
    const anchorId = others.length ? others[others.length - 1] : null;
    if (anchorId) {
      const rest = space.itemIds.filter((id) => !moving.includes(id));
      const at = rest.indexOf(anchorId) + 1;
      space.itemIds = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
    }
    this.emitChange();
    return true;
  }

  removeFromGroup(memberId: string): void {
    const space = this.findSplit(memberId)?.space ?? this.spaceOfItem(memberId);
    if (!space || !(memberId in space.groupOf)) return;
    this.leaveGroup(space, memberId);
    this.emitChange();
  }

  renameGroup(groupId: string, name: string): void {
    for (const space of this.spaces) {
      const group = space.groups.find((g) => g.id === groupId);
      if (group) {
        group.name = name.trim() || group.name;
        const favorite = group.favoriteId ? this.favorites.find((f) => f.id === group.favoriteId) : undefined;
        if (favorite?.folder) {
          favorite.title = group.name;
          favorite.folder = { ...favorite.folder, name: group.name };
        }
        this.emitChange();
        return;
      }
    }
  }

  /** The colour a folder's sign is drawn in, or none. */
  setGroupColour(groupId: string, colour: string | null): void {
    const next = markColour(colour);
    for (const space of this.spaces) {
      const group = space.groups.find((g) => g.id === groupId);
      if (!group) continue;
      if ((group.colour ?? null) === next) return;
      if (next) group.colour = next;
      else delete group.colour;
      this.emitChange();
      return;
    }
  }

  toggleGroup(groupId: string, hostId?: AgentHostId): void {
    for (const space of this.spaces) {
      const group = space.groups.find((g) => g.id === groupId);
      if (group) {
        // A project folded in one host's section: that section only; the folder and the other sections stay as they are.
        if (hostId !== undefined && group.root !== null) {
          group.hostFolds = { ...(group.hostFolds ?? {}), [hostId]: !foldedUnder(group, hostId) };
          this.emitChange();
          return;
        }
        group.collapsed = !group.collapsed;
        // A collapsed group hides its rows: the active item moves out of it so something is shown.
        if (group.collapsed && space.activeItemId && space.groupOf[space.activeItemId] === groupId) {
          const outside = space.itemIds.find((id) => space.groupOf[id] !== groupId);
          if (outside) space.activeItemId = outside;
        }
        this.emitChange();
        return;
      }
    }
  }

  /** Dissolves the group; its items stay open. */
  ungroup(groupId: string): void {
    for (const space of this.spaces) {
      if (!space.groups.some((g) => g.id === groupId)) continue;
      space.groups = space.groups.filter((g) => g.id !== groupId);
      this.forgetLens(space, groupId);
      for (const [itemId, gid] of Object.entries(space.groupOf)) if (gid === groupId) delete space.groupOf[itemId];
      // A project's pages go with its folder.
      for (const item of [...this.items.values()]) if (item.kind === 'project' && item.groupId === groupId) this.closeItem(item.id);
      this.emitChange();
      return;
    }
  }

  /** Direct members: item ids and split ids, in list order. */
  groupMembers(groupId: string): string[] {
    for (const space of this.spaces) {
      if (!space.groups.some((g) => g.id === groupId)) continue;
      const out: string[] = [];
      for (const id of space.itemIds) {
        const split = space.splits.find((sp) => sp.itemIds.includes(id));
        if (split) {
          if (space.groupOf[split.id] === groupId && !out.includes(split.id)) out.push(split.id);
        } else if (space.groupOf[id] === groupId) out.push(id);
      }
      return out;
    }
    return [];
  }

  /** Every item in the folder, including the panes of its splits, in list order. */
  groupItemIds(groupId: string): string[] {
    for (const space of this.spaces) {
      if (!space.groups.some((g) => g.id === groupId)) continue;
      return space.itemIds.filter((id) => {
        const split = space.splits.find((sp) => sp.itemIds.includes(id));
        return split ? space.groupOf[split.id] === groupId : space.groupOf[id] === groupId;
      });
    }
    return [];
  }

  /** Leaving keeps the folder, even when it is now empty: folders are containers the user made. */
  private leaveGroup(space: Space, itemId: string): void {
    delete space.groupOf[itemId];
  }

  /**
   * One sidebar drop. `anchor` is the item the member landed next to (null = end). The member
   * takes the folder and pinned state of that place; a tab leaves its split; a folder's own
   * tabs (and its splits' panes) move as one block and never nest inside another folder.
   * A member placed by hand on the list's top level is the arranged order: a sorted view gives
   * way to it in the same change (inside a folder, or among the pinned, the order is the
   * arranged one in every view, and the view stays).
   * `spaceId`: the space of the list the drop landed in (the right sidebar draws every space's projects); a tab from
   * another space moves there first, quietly. A split or a folder lands in its own space only.
   */
  dropMember(kind: 'item' | 'split' | 'group', id: string, anchor: string | null, after: boolean, groupId: string | null, pinned: boolean, spaceId: string | null = null): boolean {
    let space = kind === 'item' ? this.spaceOfItem(id) : kind === 'split' ? this.findSplit(id)?.space : this.spaces.find((s) => s.groups.some((g) => g.id === id));
    if (!space) return false;
    if (kind === 'item' && spaceId !== null && spaceId !== space.id) {
      const target = this.getSpace(spaceId);
      if (!target || !this.moveItemToSpace(id, target.id, true)) return false;
      space = target;
    }
    const byHand = kind === 'group' || (groupId === null && !pinned);
    if (anchor !== null && !space.itemIds.includes(anchor)) return false;
    if (groupId !== null && !space.groups.some((g) => g.id === groupId)) return false;
    let moving: string[];
    if (kind === 'item') {
      if (groupId !== null && anchor === null) return false;
      this.leaveSplit(space, id);
      const item = this.items.get(id);
      if (!item) return false;
      // What lands among the tabs is a tab of the list, wherever it belonged before.
      if (item.kind === 'web') {
        item.favoriteId = null;
        item.bookmarkId = null;
      }
      item.pinned = pinned;
      if (groupId) space.groupOf[id] = groupId;
      else delete space.groupOf[id];
      moving = [id];
    } else if (kind === 'split') {
      const split = space.splits.find((sp) => sp.id === id);
      if (!split) return false;
      split.pinned = pinned;
      if (groupId) space.groupOf[id] = groupId;
      else delete space.groupOf[id];
      moving = [...split.itemIds];
    } else {
      if (groupId === id) return false;
      moving = this.groupItemIds(id);
      // A folder dropped among another folder's rows lands next to that whole folder.
      if (anchor !== null) {
        const anchorGroup = this.folderOfItem(space, anchor);
        if (anchorGroup && anchorGroup !== id) {
          const block = this.groupItemIds(anchorGroup);
          anchor = after ? (block[block.length - 1] ?? anchor) : (block[0] ?? anchor);
        }
      }
      if (moving.length === 0) {
        // An empty folder has no rows to move; reorder it among the folders instead.
        const groups = space.groups;
        const from = groups.findIndex((g) => g.id === id);
        const [group] = groups.splice(from, 1);
        if (group) groups.push(group);
        if (byHand) space.order = 'arranged';
        this.emitChange();
        return true;
      }
    }
    // Splits and folders dropped among another split's rows land beside that split.
    if (kind !== 'item' && anchor !== null) {
      const anchorSplit = space.splits.find((sp) => sp.itemIds.includes(anchor!));
      if (anchorSplit && !moving.includes(anchor)) anchor = after ? anchorSplit.itemIds[anchorSplit.itemIds.length - 1]! : anchorSplit.itemIds[0]!;
    }
    const rest = space.itemIds.filter((itemId) => !moving.includes(itemId));
    let at: number;
    if (anchor === null || moving.includes(anchor)) {
      // End of the pinned region when pinning, end of the list otherwise.
      at = pinned ? rest.filter((itemId) => this.isPinnedPlace(space, itemId)).length : rest.length;
    } else {
      at = rest.indexOf(anchor) + (after ? 1 : 0);
    }
    space.itemIds = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
    if (byHand) space.order = 'arranged';
    this.emitChange();
    return true;
  }

  /** The folder an item belongs to, directly or through its split. */
  private folderOfItem(space: Space, itemId: string): string | null {
    const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
    return (split ? space.groupOf[split.id] : space.groupOf[itemId]) ?? null;
  }

  private isPinnedPlace(space: Space, itemId: string): boolean {
    const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
    return split ? split.pinned : this.items.get(itemId)?.pinned === true;
  }

  /** Moves a whole split (object and panes) to another space, appended; the panes leave any folder. */
  moveSplitToSpace(splitId: string, spaceId: string): boolean {
    const found = this.findSplit(splitId);
    const target = this.getSpace(spaceId);
    if (!found || !target || found.space.id === target.id) return false;
    const { space, split } = found;
    const ids = [...split.itemIds];
    const project = this.projectOf(space, splitId);
    if (project?.root) target.groupOf[splitId] = this.projectGroupIn(target, project.root, project.name).id;
    space.itemIds = space.itemIds.filter((id) => !ids.includes(id));
    space.splits = space.splits.filter((sp) => sp.id !== splitId);
    delete space.groupOf[splitId];
    if (space.activeItemId && ids.includes(space.activeItemId)) space.activeItemId = space.itemIds[0] ?? null;
    target.itemIds.push(...ids);
    target.splits.push({ ...split, pinned: false, favoriteId: this.keepsFavorite(split.favoriteId, target) });
    target.activeItemId = ids[0]!;
    this.activeSpaceId = target.id;
    this.emitChange();
    return true;
  }

  /** Moves a folder with everything in it (tabs and splits) to another space, appended. */
  moveGroupToSpace(groupId: string, spaceId: string): boolean {
    const space = this.spaces.find((s) => s.groups.some((g) => g.id === groupId));
    const target = this.getSpace(spaceId);
    if (!space || !target || space.id === target.id) return false;
    const group = space.groups.find((g) => g.id === groupId)!;
    const members = this.groupMembers(groupId);
    const ids = this.groupItemIds(groupId);
    space.groups = space.groups.filter((g) => g.id !== groupId);
    this.forgetLens(space, groupId);
    space.itemIds = space.itemIds.filter((id) => !ids.includes(id));
    if (space.activeItemId && ids.includes(space.activeItemId)) space.activeItemId = space.itemIds[0] ?? null;
    // A project the other space has a folder of already: everything joins that folder (one folder a project).
    const joins = group.root ? (target.groups.find((g) => g.root === group.root) ?? null) : null;
    for (const memberId of members) {
      delete space.groupOf[memberId];
      const split = space.splits.find((sp) => sp.id === memberId);
      if (split) {
        space.splits = space.splits.filter((sp) => sp.id !== memberId);
        target.splits.push({ ...split, pinned: false, favoriteId: this.keepsFavorite(split.favoriteId, target) });
      }
      target.groupOf[memberId] = joins ? joins.id : groupId;
    }
    for (const id of ids) {
      const item = this.items.get(id);
      if (item) item.pinned = false;
    }
    group.favoriteId = this.keepsFavorite(group.favoriteId, target);
    if (!joins) target.groups.push(group);
    target.itemIds.push(...ids);
    if (ids[0]) target.activeItemId = ids[0];
    this.activeSpaceId = target.id;
    this.emitChange();
    return true;
  }

  /** The user's own name for a web tab (empty clears it). */
  setCustomTitle(itemId: string, title: string): void {
    const item = this.items.get(itemId);
    if (item?.kind !== 'web') return;
    const next = title.trim().slice(0, 200) || null;
    if (item.customTitle === next) return;
    item.customTitle = next;
    this.emitChange();
  }

  /** Opens or closes every folder and split of the active space. */
  collapseAll(collapsed: boolean): void {
    const space = this.getActiveSpace();
    for (const g of space.groups) {
      g.collapsed = collapsed;
      // Every section with it.
      delete g.hostFolds;
    }
    for (const sp of space.splits) sp.collapsed = collapsed;
    if (collapsed && space.activeItemId && this.folderOfItem(space, space.activeItemId)) {
      const outside = space.itemIds.find((id) => !this.folderOfItem(space, id));
      if (outside) space.activeItemId = outside;
    }
    this.emitChange();
  }

  moveItem(itemId: string, toIndex: number): void {
    const space = this.spaceOfItem(itemId);
    if (!space) return;
    const from = space.itemIds.indexOf(itemId);
    const to = Math.max(0, Math.min(space.itemIds.length - 1, toIndex));
    if (from === to) return;
    space.itemIds.splice(from, 1);
    space.itemIds.splice(to, 0, itemId);
    this.emitChange();
  }

  updateItem<T extends Item>(itemId: string, patch: Partial<Omit<T, 'id' | 'kind'>>): void {
    const item = this.items.get(itemId);
    if (!item) return;
    let changed = false;
    for (const [key, value] of Object.entries(patch)) {
      if ((item as unknown as Record<string, unknown>)[key] !== value) {
        (item as unknown as Record<string, unknown>)[key] = value;
        changed = true;
      }
    }
    if (changed) this.emitChange();
  }

  // ----- internals ------------------------------------------------------------

  private insertItem(item: Item, options: InsertOptions): void {
    const space = (options.spaceId && this.getSpace(options.spaceId)) || this.getActiveSpace();
    this.items.set(item.id, item);
    this.lastActive.set(item.id, Date.now());
    // After the tab in front; at the end when that one is shown at a favorite or a bookmark (it has no row to stand after).
    const activeIndex = space.activeItemId && !atHome(this.items.get(space.activeItemId)) ? space.itemIds.indexOf(space.activeItemId) : -1;
    const insertAt = activeIndex === -1 ? space.itemIds.length : activeIndex + 1;
    if (!options.background && space.activeItemId !== null) this.cameFrom.set(item.id, space.activeItemId);
    // Never insert inside the pinned group.
    const firstUnpinned = space.itemIds.findIndex((x) => !this.items.get(x)?.pinned);
    const boundary = firstUnpinned === -1 ? space.itemIds.length : firstUnpinned;
    space.itemIds.splice(Math.max(insertAt, boundary), 0, item.id);
    if (!options.background) {
      space.activeItemId = item.id;
      this.activeSpaceId = space.id;
    }
    this.emitChange();
  }

  private emitChange(): void {
    if (this.changePending) return;
    this.changePending = true;
    queueMicrotask(() => {
      this.changePending = false;
      this.settleHomes();
      this.emit('change', this.snapshot());
    });
  }
}

/** The folded sections read back from the file: the known names, once each, in the list's order; anything else is dropped. */
function foldsFrom(raw: unknown): SectionName[] {
  return Array.isArray(raw) ? SECTION_NAMES.filter((name) => raw.includes(name)) : [];
}

/** A view read back from the file: the focus on a project whose folder is still there; anything else is everything. */
function lensFrom(raw: unknown, groups: readonly unknown[]): SpaceLens | null {
  if (!isRecord(raw)) return null;
  // Browsing and Projects (and the kinds before them) are no longer views: a file that kept one opens on everything.
  if (raw['kind'] === 'project' && typeof raw['groupId'] === 'string' && groups.some((g) => isRecord(g) && g['id'] === raw['groupId'])) return { kind: 'project', groupId: raw['groupId'] };
  return null;
}

/**
 * Spaces carry `layout` as a live view of the split that holds the active item, so the many
 * readers of "which panes are shown" need no knowledge of splits.
 */
function makeSpace(init: Omit<Space, 'layout'>): Space {
  const space = init as Space;
  Object.defineProperty(space, 'layout', {
    enumerable: true,
    get(this: Space): PaneLayout | null {
      const active = this.splits.find((sp) => this.activeItemId !== null && sp.itemIds.includes(this.activeItemId));
      return active ? { root: active.root, itemIds: [...active.itemIds], splitId: active.id } : null;
    },
  });
  return space;
}

/** One folder name: trimmed, no path separators, at most 64 characters. */
function folderSegment(name: string): string {
  return name.replace(/\//g, '∕').trim().slice(0, 64);
}

/** A page's icon kept for its site's bookmarks is no larger than one the site icons keep (main/site-icons.ts). */
const ICON_SEEN_MAX = 24 * 1024;

/** A page's site for its icon: the host without "www.", for http(s) only. */
function siteOf(url: string): string | null {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? hostname.replace(/^www\./, '') : null;
  } catch {
    return null;
  }
}

/** A folder path: segments cleaned, empty ones dropped, at most 5 levels; null when empty. */
function folderPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parts = raw.split('/').map((p) => p.trim().slice(0, 64)).filter(Boolean).slice(0, 5);
  return parts.length ? parts.join('/') : null;
}

function parseSavedSplit(raw: unknown): SavedSplit | null {
  if (!isRecord(raw) || typeof raw['name'] !== 'string') return null;
  const root = parseTree(raw['root'], isSceneSlot);
  return root && countLeaves(root) >= 2 ? { name: raw['name'].slice(0, 64), root } : null;
}

/** A saved folder as it was written: members that cannot be read are left out; none left, no folder. */
function parseSavedFolder(raw: unknown): SavedFolder | null {
  if (!isRecord(raw) || typeof raw['name'] !== 'string' || !Array.isArray(raw['members'])) return null;
  const members: SavedMember[] = [];
  for (const member of raw['members'].slice(0, 200)) {
    if (!isRecord(member)) continue;
    if (member['kind'] === 'tab' && isSceneSlot(member['slot'])) members.push({ kind: 'tab', slot: member['slot'] });
    else if (member['kind'] === 'split') {
      const split = parseSavedSplit(member['split']);
      if (split) members.push({ kind: 'split', split });
    }
  }
  const root = typeof raw['root'] === 'string' && raw['root'].startsWith('/') ? raw['root'].slice(0, 4096) : null;
  return members.length > 0 ? { name: raw['name'].slice(0, 64), members, ...(root ? { root } : {}) } : null;
}

/** A tab's `sent` and `stayPut` as a file keeps them: a conversation's id, its title cut, a time; anything else is dropped. */
function sentOf(value: Record<string, unknown>): { sent?: SentTo; stayPut?: true } {
  const raw = value['sent'];
  const sent =
    isRecord(raw) && isId(raw['threadId']) && typeof raw['at'] === 'number' && Number.isFinite(raw['at'])
      ? { threadId: raw['threadId'], title: typeof raw['title'] === 'string' ? raw['title'].slice(0, 200) : '', at: raw['at'] }
      : null;
  return { ...(sent ? { sent } : {}), ...(value['stayPut'] === true ? { stayPut: true as const } : {}) };
}

/**
 * A board's own conversation as the file kept it: checked against the conversations kept once the app has them. Only one
 * about this board's file.
 */
function boardChatOf(value: unknown, file: string): { boardChat: BoardChat } | Record<string, never> {
  if (!isRecord(value) || !isId(value['threadId']) || value['path'] !== file) return {};
  return {
    boardChat: {
      threadId: value['threadId'],
      open: value['open'] === true,
      about: typeof value['about'] === 'string' ? value['about'].slice(0, 64) : '',
      path: file,
      drawn: Array.isArray(value['drawn']) ? value['drawn'].filter((one): one is string => typeof one === 'string').slice(-100) : [],
    },
  };
}

function isSceneSlot(value: unknown): value is SceneSlot {
  if (!isRecord(value) || typeof value['title'] !== 'string') return false;
  // A slot of an older file: an editor on a board file is that board's slot from here on (made so
  // in place, in the record just read from the file); any other editor slot is no slot, and its split or folder goes on without it.
  if (value['kind'] === 'editor') {
    const { rootPath, filePath } = value;
    if (typeof rootPath !== 'string' || typeof filePath !== 'string' || !BOARD_FILE.test(filePath)) return false;
    delete value['rootPath'];
    delete value['filePath'];
    Object.assign(value, { kind: 'board', path: path.join(rootPath, ...filePath.split('/')) });
  }
  switch (value['kind']) {
    case 'web':
      return typeof value['url'] === 'string';
    case 'terminal':
      return typeof value['presetId'] === 'string' && typeof value['cwd'] === 'string';
    case 'board':
      return typeof value['path'] === 'string' && value['path'] !== '';
    case 'agent':
      return typeof value['presetId'] === 'string' && typeof value['cwd'] === 'string';
    default:
      return false;
  }
}

function sceneSlotOf(item: Item): SceneSlot {
  switch (item.kind) {
    case 'web':
      return { kind: 'web', url: item.url, title: item.title };
    case 'terminal':
      return { kind: 'terminal', presetId: item.presetId, cwd: item.cwd, title: item.title };
    case 'board':
      return { kind: 'board', path: item.path, title: item.title };
    case 'agent':
      return { kind: 'agent', presetId: item.presetId, cwd: item.cwd, title: item.title };
    case 'project':
      // A project's page is no slot of its own (savedFolderOf leaves it out); as a page it would be an empty tab.
      return { kind: 'web', url: '', title: item.title };
  }
}

/** The windows of a file: each a space that is there, once, with bounds of sensible numbers; never more than WINDOWS_KEPT. */
function windowsFrom(raw: unknown, spaces: ReadonlySet<string>): PersistedWindow[] {
  if (!Array.isArray(raw)) return [];
  const out: PersistedWindow[] = [];
  const seen = new Set<string>();
  for (const entry of raw.slice(0, WINDOWS_KEPT * 2)) {
    if (!isRecord(entry) || typeof entry['spaceId'] !== 'string' || !spaces.has(entry['spaceId']) || seen.has(entry['spaceId'])) continue;
    seen.add(entry['spaceId']);
    const b = entry['bounds'];
    const sane = (n: unknown, min: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= 100_000;
    const bounds = isRecord(b) && sane(b['x'], -100_000) && sane(b['y'], -100_000) && sane(b['width'], 200) && sane(b['height'], 200) ? { x: Math.round(b['x']), y: Math.round(b['y']), width: Math.round(b['width']), height: Math.round(b['height']) } : null;
    out.push({ spaceId: entry['spaceId'], bounds, made: entry['made'] === true });
    if (out.length === WINDOWS_KEPT) break;
  }
  return out;
}
