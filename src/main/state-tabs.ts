// StateTabs: AppState's tabs: making and finding them, bringing one to the front, pinning, closing and reopening (one
// at a time, or the broom's ordinary pages together), and archiving pages. Built on state-library.ts.

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { BOARD_FILE } from '../shared/board.ts';
import { atHome, homeOf, type HomedItem } from '../shared/home.ts';
import { isOrdinaryPage, pageInUse } from '../shared/ordinary-pages.ts';
import { findOnPinboard, pinOnBoard, takeOffBoard } from '../shared/pinboard.ts';
import { paneOfSession } from '../shared/term-panes.ts';
import type { AgentItem, BoardItem, Item, Space, TerminalItem, WebItem, ArchivedTab } from '../shared/ipc.ts';
import { countLeaves } from '../shared/layout.ts';
import { freshWebItem } from './state-records.ts';
import type { ClosedEntry, ClosedPages } from './state-core.ts';
import { StateLibrary } from './state-library.ts';

const ARCHIVE_LIMIT = 300;

/** How many broom closings are kept for Undo (each toast offers its own). */
const CLOSED_PAGES_KEPT = 5;

const CLOSED_STACK_LIMIT = 20;

/** Palette ids for closed splits: `split-<id>` (the id schema allows letters, digits, - and _). */
export const CLOSED_SPLIT_PREFIX = 'split-';

interface TerminalItemInit {
  sessionId: string;
  title: string;
  presetId: string;
  cwd: string;
  tmuxName?: string | null;
}

interface InsertOptions {
  background?: boolean;
  spaceId?: string;
}

/** What the archive keeps of a tab. */
function archivedFrom(item: WebItem, spaceId: string, now: number): ArchivedTab {
  return { id: randomUUID(), url: item.url, title: item.title, ...(item.customTitle ? { customTitle: item.customTitle } : {}), favicon: item.favicon, spaceId, archivedAt: now };
}

export abstract class StateTabs extends StateLibrary {
  // ----- items -------------------------------------------------------------------------------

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
   * Moves an item to another space (appended; a pinned one after the pinned ones). `quiet`: it does not come to the front
   * there (a drop into another space's folder from the right sidebar). Otherwise it becomes the front tab of its new
   * space, which becomes the front space.
   */
  moveItemToSpace(itemId: string, spaceId: string, quiet = false): boolean {
    const source = this.spaceOfItem(itemId);
    const target = this.getSpace(spaceId);
    if (!source || !target || source.id === target.id) return false;
    // A project's tab stays with its project: it joins the other space's folder for that project.
    const split = source.splits.find((sp) => sp.itemIds.includes(itemId));
    const project = this.projectOf(source, split ? split.id : itemId);
    const index = source.itemIds.indexOf(itemId);
    source.itemIds.splice(index, 1);
    if (source.activeItemId === itemId) source.activeItemId = this.neighbourAt(source, index);
    this.leaveGroup(source, itemId);
    this.leaveSplit(source, itemId);
    if (project?.root) target.groupOf[itemId] = this.projectGroupIn(target, project.root, project.name).id;
    // A pinned tab joins the pinned ones there: the list, Next Tab and the numbers agree on where it stands.
    target.itemIds.splice(this.items.get(itemId)?.pinned ? this.pinnedEnd(target) : target.itemIds.length, 0, itemId);
    if (!quiet) {
      target.activeItemId = itemId;
      this.activeSpaceId = target.id;
    }
    // (Out of a private space, where a conversation keeps a pin of its own, it follows the pinned rows again.)
    if (source.private) this.mirrorPins();
    this.emitChange();
    return true;
  }

  /**
   * Shows a project's tab pressed in the right sidebar (which lists every space's projects) in the window's space. If it
   * is already in this space it comes to the front. If another space holds it, it moves into this space's folder for its
   * project (created if missing) and comes to the front. If another window's space shows it, it stays there and that
   * window is raised (`activateItem`). A tab lives in exactly one space, so moving is the only way to show it here. Not
   * over the border of a private space, though: its page would change its session, and it would go with a private window.
   * The window goes to the tab's space instead.
   */
  showHere(itemId: string): boolean {
    const space = this.spaceOfItem(itemId);
    if (!space) return false;
    const here = this.getActiveSpace();
    if (space.id === here.id || space.private !== here.private || this.windowShowing(space.id) !== null) return this.activateItem(itemId);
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

  /** A tab for a conversation. */
  createAgentItem(init: { threadId: string; title: string; presetId: string; cwd: string; quick?: boolean }, options: InsertOptions = {}): AgentItem {
    // A conversation pinned on the right is restored pinned (for example after its host was turned off and on).
    const item: AgentItem = { kind: 'agent', id: randomUUID(), pinned: this.pinboard.some((entry) => entry.ref.kind === 'conversation' && entry.ref.threadId === init.threadId), ...init };
    this.insertItem(item, options);
    return item;
  }

  findAgentItem(threadId: string): AgentItem | undefined {
    for (const item of this.items.values()) if (item.kind === 'agent' && item.threadId === threadId) return item;
    return undefined;
  }

  findTerminalItem(sessionId: string): TerminalItem | undefined {
    for (const item of this.items.values()) if (item.kind === 'terminal' && item.sessionId === sessionId) return item;
    return undefined;
  }

  /** The terminal tab showing this session, as its own or in one of its panes. */
  findTerminalOf(sessionId: string): TerminalItem | undefined {
    for (const item of this.items.values()) if (item.kind === 'terminal' && (item.sessionId === sessionId || (item.panes && paneOfSession(item, sessionId) !== null))) return item;
    return undefined;
  }

  /**
   * The tab in front of a space a window shows gives way to another: until now it was looked at. Without this a page read
   * all day would be as old as the morning the moment it is left, and archived with the next sweep.
   */
  private giveWay(space: Space): void {
    if (space.activeItemId !== null && this.windowShowing(space.id) !== null) this.lastActive.set(space.activeItemId, Date.now() - 1);
  }

  /** The web tab of the open space whose address `shows` says yes to, the one used last when there are several. */
  webTabShowing(shows: (address: string) => boolean): WebItem | undefined {
    return this.getActiveSpace()
      .itemIds.map((itemId) => this.webItem(itemId))
      .filter((item): item is WebItem => item !== undefined && shows(item.url))
      .sort((a, b) => (this.lastActive.get(b.id) ?? 0) - (this.lastActive.get(a.id) ?? 0))[0];
  }

  /** The folder a shell is in now, for the next start. */
  setShellFolder(sessionId: string, folder: string): void {
    const item = this.findTerminalOf(sessionId);
    if (!item) return;
    if (item.sessionId === sessionId) this.updateItem<TerminalItem>(item.id, { folder });
    else this.updateItem<TerminalItem>(item.id, { panes: { ...item.panes!, list: item.panes!.list.map((pane) => (pane.sessionId === sessionId ? { ...pane, cwd: folder } : pane)) } });
  }

  /** When the item was last in front (or created), for ⌘T's recents. Undefined for unknown items. */
  lastActiveAt(itemId: string): number | undefined {
    return this.lastActive.get(itemId);
  }

  activateItem(itemId: string): boolean {
    const space = this.spaceOfItem(itemId);
    if (!space) return false;
    const changed = this.activeSpaceId !== space.id || space.activeItemId !== itemId;
    if (space.activeItemId !== null && space.activeItemId !== itemId) {
      this.cameFrom.set(itemId, space.activeItemId);
      this.giveWay(space);
    }
    this.activeSpaceId = space.id;
    space.activeItemId = itemId;
    this.lastActive.set(itemId, Date.now());
    if (changed) this.emitChange();
    return true;
  }

  /**
   * A space's tabs in sidebar order: those at favorites (tile order), the list's tabs, then those at bookmarks (row
   * order). In `itemIds` a homed tab stays wherever it was created, which nothing displays.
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

  /** Activates the next or previous open tab, in display order. */
  activateItemByOffset(offset: number): void {
    const space = this.getActiveSpace();
    const seen = this.orderSeen(space);
    const order = [...seen.atFavorites, ...seen.list, ...seen.atBookmarks];
    if (order.length === 0) return;
    const index = space.activeItemId ? order.indexOf(space.activeItemId) : -1;
    const next = order[(index + offset + order.length) % order.length];
    if (next) this.activateItem(next);
  }

  /** Activates the n-th list tab (-1 for the last). Tabs at favorites or bookmarks have no number. */
  activateItemAt(index: number): void {
    const { list } = this.orderSeen();
    const itemId = index === -1 ? list.at(-1) : list[index];
    if (itemId) this.activateItem(itemId);
  }

  /** Which tab opened which (a page's `window.open`, a new-tab link). In memory only. */
  private readonly openers = new Map<string, string>();
  /** Which tab was in front before each one came there. In memory only. */
  private readonly cameFrom = new Map<string, string>();

  /** The tab whose page opened `itemId`, while it still exists. */
  openerOf(itemId: string): string | null {
    const opener = this.openers.get(itemId);
    return opener !== undefined && this.items.has(opener) ? opener : null;
  }

  /** `itemId` was opened by the page in `openerId`. */
  setOpener(itemId: string, openerId: string): void {
    if (itemId !== openerId && this.items.has(itemId) && this.items.has(openerId)) this.openers.set(itemId, openerId);
  }

  /** Removes the item; its neighbour (next, else previous) becomes active. Web and board items can be reopened. */
  closeItem(itemId: string): Item | null {
    const item = this.items.get(itemId);
    const space = this.spaceOfItem(itemId);
    if (!item || !space) return null;
    const index = space.itemIds.indexOf(itemId);
    const groupId = this.folderOf(itemId);
    space.itemIds.splice(index, 1);
    this.items.delete(itemId);
    this.leaveGroup(space, itemId);
    this.leaveSplit(space, itemId);
    if (space.activeItemId === itemId) {
      // A window a page opened (a sign-in, a payment) returns focus to that page when it closes, as a real popup would, not
      // to whichever tab stood beside it.
      const opener = this.openers.get(itemId);
      const before = this.cameFrom.get(itemId);
      space.activeItemId =
        opener !== undefined && space.itemIds.includes(opener)
          ? opener
          : atHome(item)
            ? // A tab at a favorite or bookmark has no row: the tab that was in front before it returns.
              before !== undefined && space.itemIds.includes(before)
              ? before
              : (space.itemIds.find((other) => !atHome(this.items.get(other))) ?? space.itemIds[index] ?? space.itemIds[index - 1] ?? null)
            : this.neighbourAt(space, index);
    }
    this.openers.delete(itemId);
    this.cameFrom.delete(itemId);
    // A terminal's program dies with it, a conversation is archived with its task, and what a page made is not there to be
    // loaded again: none is reopened.
    if (item.kind !== 'terminal' && item.kind !== 'agent' && !(item.kind === 'web' && (item.url === '' || item.url.startsWith('blob:')))) {
      this.closed.push({ item: { ...item }, spaceId: space.id, index, groupId, private: space.private, order: (this.closings += 1) });
      if (this.closed.length > CLOSED_STACK_LIMIT) this.closed.shift();
    }
    this.emitChange();
    return item;
  }

  /** Recently closed web and board items and splits, the last first (for the palette and the History menu). */
  listClosed(): Array<{ itemId: string; title: string; url: string }> {
    const here = (entry: { spaceId: string; private: boolean }): boolean => this.closedHere(entry);
    const items = this.closed.filter(here).map((entry) => ({ order: entry.order, itemId: entry.item.id, title: entry.item.title, url: entry.item.kind === 'web' ? entry.item.url : '' }));
    const splits = this.closedSplits.filter(here).map((c) => ({ order: c.order, itemId: `${CLOSED_SPLIT_PREFIX}${c.id}`, title: `${c.saved.name} · ${countLeaves(c.saved.root)} panes`, url: '' }));
    return [...splits, ...items].sort((a, b) => b.order - a.order).map(({ itemId, title, url }) => ({ itemId, title, url }));
  }

  /**
   * Tabs closed in a private space are listed and reopened only while that space is open. Seen from another space they
   * do not exist, and they go for good with their space.
   */
  protected closedHere(entry: { spaceId: string; private: boolean }): boolean {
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

  /** Re-creates the most recently closed web or board item listed here (new id, same place if possible); a split's tabs one by one. */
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
    // A private tab reopens in its own space or not at all.
    if (entry.private && !this.getSpace(entry.spaceId)) return null;
    const space = this.getSpace(entry.spaceId) ?? this.spaceForOutside();
    // It returns to its favorite or bookmark while that is still available to it (`settleHomes`) and no other tab took
    // the place meanwhile. Otherwise it becomes a list row and the other tab stays.
    const was = entry.item.kind === 'web' ? homeOf(entry.item) : null;
    const home = was !== null && this.liveItemOf(was, space.id) === undefined ? was : null;
    const item: Item =
      entry.item.kind === 'web'
        ? {
            ...freshWebItem(randomUUID(), entry.item.url),
            title: entry.item.title,
            favicon: entry.item.favicon,
            pinned: entry.item.pinned,
            pinnedUrl: entry.item.pinnedUrl,
            customTitle: entry.item.customTitle,
            ...(entry.item.sent ? { sent: entry.item.sent } : {}),
            ...(entry.item.stayPut ? { stayPut: true } : {}),
            favoriteId: home !== null && 'favoriteId' in home ? home.favoriteId : null,
            bookmarkId: home !== null && 'bookmarkId' in home ? home.bookmarkId : null,
          }
        : { ...entry.item, id: randomUUID() };
    this.items.set(item.id, item);
    this.lastActive.set(item.id, Date.now());
    const at = Math.min(entry.index, space.itemIds.length);
    space.itemIds.splice(at, 0, item.id);
    if (entry.groupId !== null && space.groups.some((group) => group.id === entry.groupId)) space.groupOf[item.id] = entry.groupId;
    if (space.activeItemId !== null) this.cameFrom.set(item.id, space.activeItemId);
    this.giveWay(space);
    space.activeItemId = item.id;
    this.activeSpaceId = space.id;
    this.emitChange();
    return item;
  }

  /** Pins a tab, or its whole split where it is a pane (a pane has no pin of its own; a conversation's is a row on the right). */
  pinItem(itemId: string, pinned: boolean): void {
    const item = this.items.get(itemId);
    const space = this.spaceOfItem(itemId);
    if (!item || !space) return;
    const split = item.kind === 'agent' ? undefined : space.splits.find((one) => one.itemIds.includes(itemId));
    if (split && (pinned || !item.pinned)) return this.pinSplit(split.id, pinned);
    if (item.pinned === pinned) return;
    item.pinned = pinned;
    if (item.kind === 'web') item.pinnedUrl = pinned && item.url ? item.url : null;
    this.leavePlaces(space, [itemId]);
    space.itemIds.splice(space.itemIds.indexOf(itemId), 1);
    // Pinned: the end of the pinned tabs; unpinned: the start of the others. A project's tab: the first of its project's.
    space.itemIds.splice(this.projectOf(space, itemId) ? 0 : this.pinnedEnd(space), 0, itemId);
    if (item.kind === 'agent') this.pinConversation(item, space, pinned);
    this.emitChange();
  }

  abstract pinSplit(splitId: string, pinned: boolean): void;

  /**
   * A conversation's pin is a row in the right sidebar's pinned section, whoever pinned it (its menu, a key, a drop, or its
   * host: T3's pin is mirrored here by `syncHostItems`). Pinning adds the row, unpinning removes it. A private space keeps
   * nothing.
   */
  protected pinConversation(item: AgentItem, space: Space, pinned: boolean): void {
    item.pinned = pinned;
    if (space.private) return;
    const had = findOnPinboard(this.pinboard, { kind: 'conversation', threadId: item.threadId });
    if (pinned && !had) this.pinboard = pinOnBoard(this.pinboard, this.thingOfConversation(item, space), null, randomUUID).board;
    else if (!pinned && had) this.pinboard = takeOffBoard(this.pinboard, had.id);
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

  moveItem(itemId: string, toIndex: number): void {
    const space = this.spaceOfItem(itemId);
    if (!space) return;
    const from = space.itemIds.indexOf(itemId);
    const to = Math.max(0, Math.min(space.itemIds.length - 1, toIndex));
    if (from === to) return;
    this.leavePlaces(space, [itemId]);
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

  // ----- the broom: ordinary pages closed together, and restored (shared/ordinary-pages.ts) ----

  /**
   * Records where the ordinary pages among `itemIds` stand before they close (the caller closes each, asking the page
   * first). Ids that are not ordinary pages of this space are ignored. Null when none are.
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

  /** Records which pages of that closing actually closed (a page may keep its tab when asked) and returns how many. Zero means nothing to undo. */
  endClosingPages(id: string, closed: readonly string[]): number {
    const record = this.closedPages.find((one) => one.id === id);
    if (!record) return 0;
    for (const itemId of [...record.pages.keys()]) if (!closed.includes(itemId) || this.items.has(itemId)) record.pages.delete(itemId);
    record.after = this.getSpace(record.spaceId)?.activeItemId ?? null;
    if (record.pages.size === 0) this.closedPages = this.closedPages.filter((one) => one !== record);
    return record.pages.size;
  }

  /**
   * Undo: restores a closing's pages as one change, each where it stood among what remains (after the nearest earlier
   * tab), in its folder if still there, with its last-used time (so a time-sorted view keeps it in place). The page that
   * was in front returns to the front unless something else was brought there since. A page already restored by Reopen
   * Closed Tab is skipped. Returns how many came back.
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
    // What Reopen Closed Tab would restore is back, so it is not offered again.
    this.closed = this.closed.filter((entry) => !fresh.has(entry.item.id));
    this.emitChange();
    return fresh.size;
  }

  /** A page held by a closing was restored another way, so Undo skips it. */
  private forgetClosedPage(itemId: string): void {
    for (const record of this.closedPages) record.pages.delete(itemId);
  }

  // ----- archive -----------------------------------------------------------------------------

  /** What only a tab's view knows of something going on in it (it fell silent a moment ago, words stand typed in it): main/tabs.ts says. */
  atWork: (itemId: string) => boolean = () => false;

  /** Whether something goes on in a page although nobody looks at it: Mozel does not archive it by itself. */
  protected inUse(item: WebItem): boolean {
    return pageInUse(item) || this.atWork(item.id);
  }

  listArchived(): ArchivedTab[] {
    return this.archived.map((t) => ({ ...t }));
  }

  /**
   * Web tabs untouched for `maxAgeMs`, except pinned, active, or shown in a layout, and never a tab placed on purpose: a
   * tab at a favorite or bookmark, in any folder (a project's tray or folder, a user folder), or in a split. What remains
   * is the loose page list the sweep is for. A page something goes on in (`inUse`) counts as used now.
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
        if (this.inUse(item)) {
          this.lastActive.set(itemId, now);
          continue;
        }
        const tab = archivedFrom(item, space.id, now);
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

  /** Startup "fresh": every unpinned web tab is archived. Spaces and pins stay, a pinned split's too. */
  archiveAll(now = Date.now()): number {
    let moved = 0;
    for (const space of this.spaces) {
      if (space.private) continue;
      for (const itemId of [...space.itemIds]) {
        const item = this.items.get(itemId);
        if (!item || item.kind !== 'web' || this.isPinnedPlace(space, itemId) || item.url === '') continue;
        this.leaveSplit(space, itemId);
        this.archived.unshift(archivedFrom(item, space.id, now));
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

  /**
   * Closes pages into History › Archived, as the sweep does for what a project's trays do not keep. Each leaves its tray
   * and space; restored from History it returns as a standalone page. Private pages are never archived.
   */
  archivePages(itemIds: readonly string[], now = Date.now()): ArchivedTab[] {
    const moved: ArchivedTab[] = [];
    for (const itemId of itemIds) {
      const item = this.items.get(itemId);
      const space = this.spaceOfItem(itemId);
      if (!item || item.kind !== 'web' || !space || space.private || item.url === '') continue;
      if (space.activeItemId === itemId || space.layout?.itemIds.includes(itemId) || this.inUse(item)) continue;
      this.leaveSplit(space, itemId);
      this.leaveGroup(space, itemId);
      const tab = archivedFrom(item, space.id, now);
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

  /** Brings an archived tab back as a new web item in its old space (or the active one, but no private one). */
  restoreArchived(id: string): WebItem | null {
    const index = this.archived.findIndex((t) => t.id === id);
    if (index === -1) return null;
    const [tab] = this.archived.splice(index, 1);
    if (!tab) return null;
    const spaceId = (this.getSpace(tab.spaceId) ?? this.spaceForOutside()).id;
    const item = this.createWebItem(tab.url, { spaceId });
    this.updateItem<WebItem>(item.id, { title: tab.title, favicon: tab.favicon, customTitle: tab.customTitle ?? null });
    return item;
  }

  /** Removes one archived tab, or every one with null. */
  removeArchived(id: string | null): void {
    this.archived = id === null ? [] : this.archived.filter((t) => t.id !== id);
    this.emitChange();
  }

  // ----- internals ---------------------------------------------------------------------------

  protected insertItem(item: Item, options: InsertOptions): void {
    const space = (options.spaceId && this.getSpace(options.spaceId)) || this.getActiveSpace();
    this.items.set(item.id, item);
    this.lastActive.set(item.id, Date.now());
    // After the front tab, or at the end when the front tab is shown at a favorite or bookmark (it has no row).
    const activeIndex = space.activeItemId && !atHome(this.items.get(space.activeItemId)) ? space.itemIds.indexOf(space.activeItemId) : -1;
    const insertAt = activeIndex === -1 ? space.itemIds.length : activeIndex + 1;
    if (!options.background && space.activeItemId !== null) this.cameFrom.set(item.id, space.activeItemId);
    // Never insert inside the pinned group.
    space.itemIds.splice(Math.max(insertAt, this.pinnedEnd(space)), 0, item.id);
    if (!options.background) {
      this.giveWay(space);
      space.activeItemId = item.id;
      this.activeSpaceId = space.id;
    }
    this.emitChange();
  }
}
