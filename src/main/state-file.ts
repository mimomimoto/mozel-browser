// The state file (state.json) as AppState reads it back: its shape, and each record checked. Invalid entries are dropped,
// never trusted. AppState places what is read and settles what depends on its spaces (`fromPersisted`), and writes the
// file itself (`serialize`).

import { randomUUID } from 'node:crypto';
import { keptColour } from '../shared/scheme.ts';
import { isRecord } from '../shared/json.ts';
import { markColour } from '../shared/mark-colour.ts';
import { ownGlyph, spaceIconId } from '../shared/space-icons.ts';
import { listOrderFrom } from '../shared/list-order.ts';
import type { PinboardEntry } from '../shared/pinboard.ts';
import { HOST_IDS, type AgentHostId } from '../shared/agent-hosts.ts';
import { sectionKey } from '../shared/project-sections.ts';
import { trayDayFoldsFrom } from '../shared/trays.ts';
import { parsePanes } from '../shared/term-panes.ts';
import { ID_PATTERN, type BoardChat, type Favorite, type Bookmark, type SavedFolder, type SavedMember, type SavedSplit, type Split, type Item, type SavedSlot, type Space, type SectionName, SECTION_NAMES, type SpaceLens, type ArchivedTab, type ArchivedProject, type TabGroup, type SentTo, PROJECT_PAGES, PROJECT_PAGE_TITLE, type ProjectPage } from '../shared/ipc.ts';
import { countLeaves, leaves, parseTree, removeLeaf, type Tree, type Rect } from '../shared/layout.ts';
import { freshWebItem, makeSpace, folderPath } from './state-records.ts';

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
  /** Space id → the bookmark folders that are folded there. */
  foldedFolders?: Record<string, string[]>;
  /** The open windows in opening order, each with its space. Never a private one. */
  windows?: PersistedWindow[];
  /** The right sidebar's pinned rows. */
  pinboard?: PinboardEntry[];
  /** Projects archived with Mozel's own mark: removed from the right sidebar's list, nothing closed. */
  archivedProjects?: ArchivedProject[];
}

/** A window as saved for the next start. */
export interface PersistedWindow {
  spaceId: string;
  bounds: Rect | null;
  /** The window created its space (New Window): the space closes with the window while it holds no tab. */
  made: boolean;
}

/** At most this many windows are restored at start. */
const WINDOWS_KEPT = 12;


/** Only Mozel's own ids (UUIDs) pass the IPC contract, so only those are accepted from a file too. */
const isId = (value: unknown): value is string => typeof value === 'string' && value.length <= 64 && ID_PATTERN.test(value);

/** A stored icon must be a data URL main fetched itself (favicon.ts), never an address the chrome page would fetch. */
const iconFrom = (value: unknown): string | null => (typeof value === 'string' && value.startsWith('data:image/') && value.length <= 400_000 ? value : null);

/** A stored state AppState reads: version 1, with spaces and items. */
type StateFileRaw = Record<string, unknown> & { spaces: unknown[]; items: Record<string, unknown> };

export function isStateFile(raw: unknown): raw is StateFileRaw {
  return isRecord(raw) && raw['version'] === 1 && Array.isArray(raw['spaces']) && isRecord(raw['items']);
}

/** The records of a stored state, read: each checked, items no space holds dropped. */
interface StateFileRead {
  items: Map<string, Item>;
  spaces: Space[];
  favorites: Favorite[];
  archived: ArchivedTab[];
  archivedProjects: Map<string, ArchivedProject>;
  bookmarks: Bookmark[];
  folded: Map<string, Set<string>>;
  lastActive: Map<string, number>;
}

/** Reads a stored state's records. AppState places them, then settles what depends on its spaces (`fromPersisted`). */
export function readStateFile(raw: StateFileRaw): StateFileRead {
  const items = new Map<string, Item>();
  const spaces: Space[] = [];
  const favorites: Favorite[] = [];
  const archived: ArchivedTab[] = [];
  const archivedProjects = new Map<string, ArchivedProject>();
  const bookmarks: Bookmark[] = [];
  const folded = new Map<string, Set<string>>();
  const lastActive = new Map<string, number>();
  for (const [itemId, value] of Object.entries(raw['items'])) {
    if (!isRecord(value) || value['id'] !== itemId || !isId(itemId)) continue;
    if (value['kind'] === 'web' && typeof value['url'] === 'string') {
      items.set(itemId, {
        ...freshWebItem(itemId, value['url']),
        title: typeof value['title'] === 'string' ? value['title'] : '',
        favicon: iconFrom(value['favicon']),
        pinned: value['pinned'] === true,
        muted: value['muted'] === true,
        customTitle: typeof value['customTitle'] === 'string' && value['customTitle'] ? value['customTitle'].slice(0, 200) : null,
        pinnedUrl: typeof value['pinnedUrl'] === 'string' && value['pinnedUrl'] ? value['pinnedUrl'] : null,
        // Checked against the favorites and bookmarks once everything is read (`settleHomes`).
        favoriteId: typeof value['favoriteId'] === 'string' && isId(value['favoriteId']) ? value['favoriteId'] : null,
        bookmarkId: typeof value['bookmarkId'] === 'string' && isId(value['bookmarkId']) ? value['bookmarkId'] : null,
        // An agent's tab is restored in a fresh in-memory profile of its conversation, with nothing from before.
        agent: isRecord(value['agent']) && typeof value['agent']['threadId'] === 'string' && isId(value['agent']['threadId']) ? { threadId: value['agent']['threadId'], lent: value['agent']['lent'] === true } : null,
        // Checked against the stored conversations once the app has them.
        ...(isRecord(value['pageChat']) && isId(value['pageChat']['threadId'])
          ? { pageChat: { threadId: value['pageChat']['threadId'], open: value['pageChat']['open'] === true, about: typeof value['pageChat']['about'] === 'string' ? value['pageChat']['about'].slice(0, 4096) : '' } }
          : {}),
        // The conversation it was sent to, and whether the user since took it out of its tray.
        ...sentOf(value),
      });
    } else if (value['kind'] === 'terminal') {
      // Terminal items come back without a live session; bootstrap spawns a new shell for them.
      items.set(itemId, {
        kind: 'terminal',
        id: itemId,
        sessionId: '',
        title: typeof value['title'] === 'string' ? value['title'] : 'Terminal',
        pinned: value['pinned'] === true,
        presetId: typeof value['presetId'] === 'string' ? value['presetId'] : 'shell',
        cwd: typeof value['cwd'] === 'string' ? value['cwd'] : '',
        ...(typeof value['folder'] === 'string' && value['folder'] ? { folder: value['folder'] } : {}),
        ...(value['named'] === true ? { named: true } : {}),
        tmuxName: typeof value['tmuxName'] === 'string' && value['tmuxName'] ? value['tmuxName'] : null,
        of: isId(value['of']) ? value['of'] : null,
        // Its panes each get a new session, as the tab itself does.
        ...(value['panes'] !== undefined && value['panes'] !== null ? { panes: parsePanes(value['panes'], itemId) } : {}),
      });
    } else if (value['kind'] === 'board' && typeof value['path'] === 'string' && value['path'] !== '') {
      items.set(itemId, { kind: 'board', id: itemId, path: value['path'], title: typeof value['title'] === 'string' ? value['title'] : 'Board', pinned: value['pinned'] === true, ...boardChatOf(value['boardChat'], value['path']), ...sentOf(value) });
    } else if (value['kind'] === 'project' && isId(value['groupId']) && (PROJECT_PAGES as readonly unknown[]).includes(value['page'])) {
      // A project page. One whose folder is gone is dropped with the spaces below.
      items.set(itemId, {
        kind: 'project',
        id: itemId,
        groupId: value['groupId'],
        page: value['page'] as ProjectPage,
        title: typeof value['title'] === 'string' ? value['title'].slice(0, 120) : PROJECT_PAGE_TITLE[value['page'] as ProjectPage],
        pinned: value['pinned'] === true,
        threadId: isId(value['threadId']) ? value['threadId'] : null,
      });
    } else if (value['kind'] === 'agent' && isId(value['threadId'])) {
      // The engine stores the conversation itself. A tab whose thread is gone is closed once the app has both.
      items.set(itemId, {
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
      ? space['itemIds'].filter((x): x is string => typeof x === 'string' && items.has(x))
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
    const splitIds = splits.map((sp) => sp.id);
    spaces.push(makeSpace({
      id: space['id'],
      name: space['name'],
      // (Its accent, once a choice of its own, is not read: it is the colour's.)
      colour: keptColour(space['colour']),
      itemIds,
      activeItemId,
      splits,
      projectRoot: typeof space['projectRoot'] === 'string' ? space['projectRoot'] : null,
      // A known icon id or a custom glyph, never both. A file with both keeps the icon.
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
              // A project's tray: a folder with no root of its own that names the project it collects for.
              ...(typeof (g as { tray?: unknown }).tray === 'string' && (g as { tray: string }).tray.startsWith('/') && typeof (g as { root?: unknown }).root !== 'string' ? { tray: (g as { tray: string }).tray.slice(0, 4096) } : {}),
              // Per-host-section fold state of a project, for known hosts only.
              ...(isRecord((g as { hostFolds?: unknown }).hostFolds) && typeof (g as { root?: unknown }).root === 'string'
                ? { hostFolds: Object.fromEntries(Object.entries((g as { hostFolds: Record<string, unknown> }).hostFolds).filter((entry): entry is [AgentHostId, boolean] => (HOST_IDS as readonly string[]).includes(entry[0]) && typeof entry[1] === 'boolean')) }
                : {}),
              // An empty folder's place in the list: before a tab of this space.
              ...(typeof (g as { root?: unknown }).root !== 'string' && typeof (g as { tray?: unknown }).tray !== 'string' && isId((g as { at?: unknown }).at) && itemIds.includes((g as { at: string }).at) ? { at: (g as { at: string }).at } : {}),
              // The sign colour: a team hue or a custom colour, else none.
              ...(markColour((g as { colour?: unknown }).colour) ? { colour: markColour((g as { colour?: unknown }).colour)! } : {}),
              // When each tray tab landed, and the day folders the user folded or opened. Numbers and days only; members no longer
              // in the tray are dropped when the state settles.
              ...(isRecord((g as { landed?: unknown }).landed) && typeof (g as { tray?: unknown }).tray === 'string'
                ? { landed: Object.fromEntries(Object.entries((g as { landed: Record<string, unknown> }).landed).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] > 0).slice(0, 2000)) }
                : {}),
              ...(isRecord((g as { dayFolds?: unknown }).dayFolds) && typeof (g as { tray?: unknown }).tray === 'string'
                ? { dayFolds: trayDayFoldsFrom((g as { dayFolds: Record<string, unknown> }).dayFolds) }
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
    const last = spaces[spaces.length - 1]!;
    const groupIds = new Set(last.groups.map((g) => g.id));
    for (const [itemId, groupId] of Object.entries(last.groupOf)) if (!groupIds.has(groupId)) delete last.groupOf[itemId];
  }
  if (Array.isArray(raw['favorites'])) {
    for (const fav of raw['favorites']) {
      if (isRecord(fav) && isId(fav['id']) && typeof fav['url'] === 'string') {
        const split = parseSavedSplit(fav['split']);
        const folder = split ? null : parseSavedFolder(fav['folder']);
        if (!fav['url'] && !split && !folder) continue;
        favorites.push({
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
        archived.push({
          id: tab['id'],
          url: tab['url'],
          title: typeof tab['title'] === 'string' ? tab['title'] : '',
          ...(typeof tab['customTitle'] === 'string' && tab['customTitle'] ? { customTitle: tab['customTitle'].slice(0, 200) } : {}),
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
      // Its section: a host id, or null for Mozel's own. Absent means every section.
      const hostId = one['hostId'] === null ? null : typeof one['hostId'] === 'string' && (HOST_IDS as readonly string[]).includes(one['hostId']) ? (one['hostId'] as AgentHostId) : undefined;
      if (one['hostId'] !== undefined && hostId === undefined) continue;
      const key = hostId === undefined ? `*|${one['root']}` : sectionKey(one['root'], hostId);
      archivedProjects.set(key, { root: one['root'], name, archivedAt: typeof one['archivedAt'] === 'number' ? one['archivedAt'] : Date.now(), ...(hostId !== undefined ? { hostId } : {}) });
    }
  }
  if (Array.isArray(raw['bookmarks'])) {
    for (const b of raw['bookmarks']) {
      if (isRecord(b) && isId(b['id']) && typeof b['url'] === 'string') {
        const split = parseSavedSplit(b['split']);
        if (!b['url'] && !split) continue;
        bookmarks.push({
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
  const isPath = (value: unknown): value is string => typeof value === 'string';
  if (isRecord(raw['foldedFolders'])) {
    for (const [spaceId, paths] of Object.entries(raw['foldedFolders'])) if (Array.isArray(paths)) folded.set(spaceId, new Set(paths.filter(isPath)));
  }
  if (isRecord(raw['lastActive'])) {
    for (const [itemId, at] of Object.entries(raw['lastActive'])) if (typeof at === 'number' && items.has(itemId)) lastActive.set(itemId, at);
  }
  // Items referenced by no space are orphans: drop them.
  const referenced = new Set(spaces.flatMap((s) => s.itemIds));
  for (const itemId of [...items.keys()]) if (!referenced.has(itemId)) items.delete(itemId);
  return { items, spaces, favorites, archived, archivedProjects, bookmarks, folded, lastActive };
}

/** Folded sections from the file: known names, once each, in list order. Anything else is dropped. */
function foldsFrom(raw: unknown): SectionName[] {
  return Array.isArray(raw) ? SECTION_NAMES.filter((name) => raw.includes(name)) : [];
}

/** A lens from the file: a focus on a project whose folder still exists. Anything else means everything. */
function lensFrom(raw: unknown, groups: readonly unknown[]): SpaceLens | null {
  if (!isRecord(raw)) return null;
  if (raw['kind'] === 'project' && typeof raw['groupId'] === 'string' && groups.some((g) => isRecord(g) && g['id'] === raw['groupId'])) return { kind: 'project', groupId: raw['groupId'] };
  return null;
}

function parseSavedSplit(raw: unknown): SavedSplit | null {
  if (!isRecord(raw) || typeof raw['name'] !== 'string') return null;
  const root = parseTree(raw['root'], isSavedSlot);
  return root && countLeaves(root) >= 2 ? { name: raw['name'].slice(0, 64), root } : null;
}

/** Parses a saved folder, skipping unreadable members. Null when none remain. */
function parseSavedFolder(raw: unknown): SavedFolder | null {
  if (!isRecord(raw) || typeof raw['name'] !== 'string' || !Array.isArray(raw['members'])) return null;
  const members: SavedMember[] = [];
  for (const member of raw['members'].slice(0, 200)) {
    if (!isRecord(member)) continue;
    if (member['kind'] === 'tab' && isSavedSlot(member['slot'])) members.push({ kind: 'tab', slot: member['slot'] });
    else if (member['kind'] === 'split') {
      const split = parseSavedSplit(member['split']);
      if (split) members.push({ kind: 'split', split });
    }
  }
  const root = typeof raw['root'] === 'string' && raw['root'].startsWith('/') ? raw['root'].slice(0, 4096) : null;
  return members.length > 0 ? { name: raw['name'].slice(0, 64), members, ...(root ? { root } : {}) } : null;
}

/** A tab's `sent` and `stayPut` from the file: a conversation id, its truncated title, a time. Anything else is dropped. */
function sentOf(value: Record<string, unknown>): { sent?: SentTo; stayPut?: true } {
  const raw = value['sent'];
  const sent =
    isRecord(raw) && isId(raw['threadId']) && typeof raw['at'] === 'number' && Number.isFinite(raw['at'])
      ? { threadId: raw['threadId'], title: typeof raw['title'] === 'string' ? raw['title'].slice(0, 200) : '', at: raw['at'] }
      : null;
  return { ...(sent ? { sent } : {}), ...(value['stayPut'] === true ? { stayPut: true as const } : {}) };
}

/**
 * A board's own conversation from the file, checked against the stored conversations once the app has them. Only one
 * about this board's file is accepted.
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

function isSavedSlot(value: unknown): value is SavedSlot {
  if (!isRecord(value) || typeof value['title'] !== 'string') return false;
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

/** The file's windows: each an existing space, once, with sane bounds. At most WINDOWS_KEPT. */
export function windowsFrom(raw: unknown, spaces: ReadonlySet<string>): PersistedWindow[] {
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
