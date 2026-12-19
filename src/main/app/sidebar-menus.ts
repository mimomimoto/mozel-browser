// What the sidebars' menus offer and do: a favorite, a bookmark or a folder of them given to another space, a space
// removed, a favorite's menu, the right sidebar's pinned rows (shared/pinboard.ts) and their menu, and a tab's own menu.

import path from 'node:path';
import { type MenuItemConstructorOptions, Menu, clipboard, type BaseWindow } from 'electron';
import { PROJECT_PAGE_TITLE, type AgentItem, type EventChannel, type EventPayloads, type WebItem, type Favorite, type Bookmark } from '../../shared/ipc.ts';
import type { OrderMenu } from '../../shared/right-order.ts';
import { atHome } from '../../shared/home.ts';
import type { TaskManager } from '../tasks.ts';
import type { AgentEngine } from '../agent/engine.ts';
import { conversationAddress, snoozeTimes, type ThreadSummary } from '../../shared/agent.ts';
import { markdownLink, itemTitle } from '../../shared/items.ts';
import type { PermissionBroker } from '../permissions.ts';
import type { PtyManager } from '../pty.ts';
import { privateSession } from '../sessions.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { WindowSet } from '../window-set.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import type { AgentHostId } from '../../shared/agent-hosts.ts';
import { type PinboardEntry, pinboardAway, findOnPinboard } from '../../shared/pinboard.ts';
import type { WindowParts } from './types.ts';

/** What the menus need from bootstrap. */
export interface SidebarMenuDeps {
  readonly state: AppState;
  readonly windows: WindowSet<WindowParts>;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly orderItems: (order: OrderMenu) => MenuItemConstructorOptions[];
  readonly hosts: AgentHostRegistry;
  readonly hostSummary: (threadId: string) => ThreadSummary | undefined;
  readonly inWindow: () => { window?: BaseWindow; callback?: () => void };
  readonly broker: PermissionBroker;
  readonly openInNewTab: (url: string, background: boolean, fromItemId?: string) => WebItem | null;
  readonly favoriteTab: (item: WebItem) => Favorite;
  readonly bookmarkTab: (item: WebItem, folder?: string | null, beforeId?: string) => Bookmark;
  readonly openFavorite: (favoriteId: string, background: boolean) => string | null;
  readonly privateSessions: Set<string>;
  readonly tabs: TabManager;
  readonly pty: PtyManager;
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly t3Said: (error: unknown) => void;
  readonly archiveT3: (itemId: string) => Promise<void>;
  readonly deleteT3: (itemId: string) => Promise<void>;
  readonly markUnreadT3: (threadId: string) => void;
  readonly openCompanion: (itemId: string) => string;
  readonly openExternalTab: (itemId: string) => void;
  readonly closeItem: (itemId: string) => void;
  readonly askToClose: (itemId: string) => Promise<boolean>;
  readonly settleItem: (itemId: string) => boolean;
  readonly bringBack: (threadId: string, groupId?: string) => Promise<string | null>;
  readonly askToCloseAll: (itemIds: readonly string[]) => Promise<void>;
  readonly backAmongQuick: (itemId: string | undefined) => void;
  readonly byHand: (itemIds: readonly string[], move: () => void) => void;
}

/**
 * The sidebars' menus and the moves they offer.
 */
export function createSidebarMenus(deps: SidebarMenuDeps) {
  const {
    state, windows, send, orderItems, hosts, hostSummary, inWindow, broker, openInNewTab, favoriteTab, bookmarkTab, openFavorite, privateSessions,
    tabs, pty, agents, tasks, t3Said, archiveT3, deleteT3, markUnreadT3, openCompanion, openExternalTab, closeItem, askToClose, settleItem,
    bringBack, askToCloseAll, backAmongQuick,
  } = deps;
  const permissionsFor = (origin: string) => broker.decisionsFor(origin);

  // ----- what a space keeps ------------------------------------
  const spaceName = (spaceId: string): string => state.getSpace(spaceId)?.name ?? 'the space';
  /** Menu entries for the spaces something can be sent to. */
  const spaceTargets = (except: string | null, move: (spaceId: string) => void): MenuItemConstructorOptions[] =>
    state
      .listSpaces()
      .filter((s) => s.id !== except)
      .map((s) => ({ label: s.name, click: () => move(s.id) }));
  const favoriteToSpace = (id: string, spaceId: string | null): void => {
    if (state.setFavoriteSpace(id, spaceId)) send('toast', { message: spaceId === null ? 'Favorite shows in every space' : `Favorite moved to ${spaceName(spaceId)}` });
  };
  const bookmarkToSpace = (id: string, spaceId: string): void => {
    if (state.moveBookmarkToSpace(id, spaceId)) send('toast', { message: `Bookmark moved to ${spaceName(spaceId)}` });
  };
  const folderToSpace = (folder: string, spaceId: string): void => {
    const moved = state.moveFolderToSpace(folder, spaceId);
    if (moved > 0) send('toast', { message: `Folder moved to ${spaceName(spaceId)} · ${moved} ${moved === 1 ? 'bookmark' : 'bookmarks'}` });
  };
  /** A space goes: its tabs close, and what it kept moves to the space beside it. `evenLast`: the last one too (a new one takes its place). */
  const removeSpace = (spaceId: string, evenLast = false): void => {
    const space = state.getSpace(spaceId);
    const wasPrivate = space?.private === true;
    const removedWebIds = space?.itemIds.filter((itemId) => state.getItem(itemId)?.kind === 'web') ?? [];
    const removed = state.removeSpace(spaceId, evenLast);
    for (const itemId of removed) if (removedWebIds.includes(itemId)) tabs.destroy(itemId);
    // A private space leaves nothing: what its session still holds in memory (cookies, storage,
    // cache, logins) is dropped now, not when the app quits.
    if (wasPrivate && !state.getSpace(spaceId) && privateSessions.has(spaceId)) {
      privateSessions.delete(spaceId);
      const ses = privateSession(spaceId);
      void Promise.allSettled([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache(), ses.clearHostResolverCache(), ses.closeAllConnections()]);
    }
  };

  const showFavoriteMenu = (favoriteId: string): void => {
    const favorite = state.getFavorite(favoriteId);
    if (!favorite) return;
    const everywhere = favorite.spaceId === null;
    const targets = spaceTargets(everywhere ? state.getActiveSpace().id : favorite.spaceId, (spaceId) => favoriteToSpace(favoriteId, spaceId));
    // A split or a folder: is it open here, bound to this tile?
    const live = favorite.split ? state.liveSplitOf(favoriteId) : favorite.folder ? state.liveGroupOf(favoriteId) : undefined;
    const kind = favorite.split ? 'Split' : 'Folder';
    // A page: its tab, when it is open (it is shown at the tile, so the tile is where it is closed).
    const tab = favorite.url ? state.liveItemOf({ favoriteId }) : undefined;
    Menu.buildFromTemplate([
      ...(favorite.url
        ? [
            // A quick chat kept here is archived from its tile, so that the tile can bring it back.
            ...(tab ? [tab.kind === 'agent' ? { label: 'Archive', click: () => void settleItem(tab.id) } : { label: 'Close Tab', click: () => closeItem(tab.id) }] : [{ label: 'Open in Background', click: () => openFavorite(favoriteId, true) }]),
            { label: 'Copy Address', click: () => void clipboard.writeText(favorite.url) },
            { label: 'Copy as Markdown Link', click: () => void clipboard.writeText(markdownLink(favorite.title, favorite.url)) },
          ]
        : [
            { label: live ? `Show ${kind}` : `Open ${kind}`, click: () => openFavorite(favoriteId, false) },
            // What the tile keeps is the arrangement of the day it was saved; this takes today's.
            {
              label: `Update from the Open ${kind}`,
              enabled: live !== undefined,
              click: () => {
                if (state.refreshFavorite(favoriteId)) send('toast', { message: 'Favorite updated' });
              },
            },
          ]),
      { type: 'separator' as const },
      // A favorite is its space's own, or one of the few that are kept in every space.
      { label: 'Show in Every Space', type: 'checkbox', checked: everywhere, click: () => favoriteToSpace(favoriteId, everywhere ? state.getActiveSpace().id : null) },
      { label: 'Move to Space', enabled: targets.length > 0, submenu: targets },
      { type: 'separator' },
      { label: 'Add to Bookmarks', enabled: Boolean(favorite.url), click: () => state.addBookmark(favorite.url, favorite.title, favorite.favicon) },
      { label: 'Remove from Favorites', click: () => state.removeFavorite(favoriteId) },
    ]).popup(inWindow());
  };

  // ----- the right sidebar's pinned rows (shared/pinboard.ts) ---------------------------------------------------------
  /** The host that knows a project's folder: the first that is on and lists it. */
  const hostOfRoot = (root: string): AgentHostId | null => hosts.all().find((host) => host.on && host.projectList().some((project) => project.root === root))?.id ?? null;
  /** A project's folder, in a space that is not private (or is the one in front). */
  const groupOfRoot = (root: string) => {
    const here = state.getActiveSpace().id;
    return state.listSpaces().filter((space) => !space.private || space.id === here).flatMap((space) => space.groups).find((group) => group.root === root);
  };
  /** Why an entry cannot be opened now, or null. */
  const pinboardAwayOf = (entry: PinboardEntry): string | null => pinboardAway(entry, hosts.cards(), entry.ref.kind === 'conversation' ? state.findAgentItem(entry.ref.threadId) !== undefined : groupOfRoot(entry.ref.root) !== undefined);
  /** A project's folder on the right's pinboard, as a menu item: Pin or Unpin. */
  const pinboardItems = (what: { groupId: string }, section?: AgentHostId): MenuItemConstructorOptions[] => {
    const thing = state.pinboardThing(what);
    if (!thing) return [];
    // Its host: the section whose head was pressed, else the first that knows its folder.
    if (thing.ref.kind !== 'conversation' && thing.root) thing.hostId = section ?? hostOfRoot(thing.root);
    const had = findOnPinboard(state.listPinboard(), thing.ref);
    return [had ? { label: 'Unpin', click: () => void state.removePinboardEntry(had.id) } : { label: 'Pin', click: () => void state.pinThing(thing) }];
  };
  /** A tab of the right sidebar's shown in the space in front, as a row's press shows it (`project:show`). */
  const showOnStage = (itemId: string): void => {
    tabs.setDragging(false);
    if (!state.showHere(itemId)) return;
    windows.ofItem(itemId)?.main.send('ui:command', { command: 'show-stage' });
    tabs.focusActive();
  };
  /**
   * A pinned row pressed: a conversation is shown in the space in front (a settled one brought back first); a
   * project shows its own screen (its Overview), a page that page, its folder made again where none stands.
   */
  const openPinboardEntry = async (id: string): Promise<void> => {
    const entry = state.pinboardEntry(id);
    if (!entry) return;
    if (entry.ref.kind === 'conversation') {
      const threadId = entry.ref.threadId;
      const tab = state.findAgentItem(threadId);
      if (tab) return showOnStage(tab.id);
      const away = pinboardAwayOf(entry);
      const settled = hosts.isHosted(threadId) ? (hosts.of(threadId)?.line(threadId)?.settled ?? null) !== null : (agents.thread(threadId)?.settled ?? null) !== null;
      if (away !== null && !settled) throw new Error(away.startsWith('Not open') ? 'That conversation is no longer here' : away);
      const made = await bringBack(threadId);
      if (made) return showOnStage(made);
      throw new Error('That conversation is no longer here');
    }
    const root = entry.ref.root;
    const group = groupOfRoot(root) ?? state.sharedProjectGroup(root, entry.title || path.basename(root))?.group;
    if (!group) return;
    const page = state.openProjectPage(group.id, entry.ref.kind === 'page' ? entry.ref.page : 'home', null, state.getActiveSpace().id);
    if (page) showOnStage(page.id);
  };
  /** A pinned row's own menu. */
  const showPinboardMenu = (id: string): void => {
    const entry = state.pinboardEntry(id);
    if (!entry) return;
    const away = pinboardAwayOf(entry);
    const open = (): void => void openPinboardEntry(id).catch((err: unknown) => send('toast', { message: err instanceof Error ? err.message : String(err) }));
    const template: MenuItemConstructorOptions[] = [];
    if (away) template.push({ label: away, enabled: false }, { type: 'separator' });
    template.push({ label: entry.ref.kind === 'conversation' ? 'Open' : `Open ${PROJECT_PAGE_TITLE[entry.ref.kind === 'page' ? entry.ref.page : 'home']}`, click: open });
    // A project's conversations, each to be opened from here (its folder is not in the list while it is pinned).
    const ref = entry.ref;
    if (ref.kind === 'project') {
      const here = state.getActiveSpace().id;
      const talks = state.listSpaces().flatMap((space) => space.groups.filter((one) => one.root === ref.root && (!space.private || space.id === here)).flatMap((one) => state.groupItemIds(one.id)));
      const conversations = talks.map((itemId) => state.getItem(itemId)).filter((item): item is AgentItem => item?.kind === 'agent');
      if (conversations.length > 0) template.push({ label: 'Conversations', submenu: conversations.map((item): MenuItemConstructorOptions => ({ label: item.title, click: () => showOnStage(item.id) })) });
    }
    template.push({ type: 'separator' }, { label: 'Unpin', click: () => void state.removePinboardEntry(id) });
    Menu.buildFromTemplate(template).popup(inWindow());
  };

  const showItemMenu = (itemId: string, order?: OrderMenu): void => {
    const item = state.getItem(itemId);
    if (!item) return;
    const spaces = state.listSpaces();
    const currentSpace = state.spaceOfItem(itemId);
    const template: MenuItemConstructorOptions[] = [
      // A row of the right sidebar's places that keep an order by hand: Move Up and Move Down first.
      ...(order ? [...orderItems(order), { type: 'separator' as const }] : []),
      { label: item.pinned ? 'Unpin' : 'Pin', click: () => state.pinItem(itemId, !item.pinned) },
    ];
    // A conversation is kept as a page is, by its address in Bookmarks; on the right it is pinned (Pin, above). A tile on
    // the left it already has stays until it is removed.
    if (item.kind === 'agent') {
      const address = conversationAddress(item.threadId);
      const favorite = state.findFavoriteByUrl(address);
      template.push({ label: 'Bookmark This Conversation', click: () => void state.addBookmark(address, item.title, null) });
      if (favorite)
        template.push({
          label: 'Remove from Favorites',
          click: () => {
            state.removeFavorite(favorite.id);
            backAmongQuick(itemId);
          },
        });
    }
    if (item.kind === 'web' && item.url) {
      const favorite = state.findFavoriteByUrl(item.url);
      template.push({ label: 'Bookmark This Page', click: () => void bookmarkTab(item) });
      template.push({
        label: favorite ? 'Remove from Favorites' : 'Add to Favorites',
        click: () => void (favorite ? state.removeFavorite(favorite.id) : favoriteTab(item)),
      });
    }
    if (item.kind === 'web') {
      template.push(
        { label: 'Duplicate', click: () => openInNewTab(item.url, true) },
        { label: 'Copy Address', click: () => void clipboard.writeText(item.url) },
        { label: 'Copy as Markdown Link', click: () => void clipboard.writeText(markdownLink(itemTitle(item), item.url)) },
        { label: 'Open in Default Browser', click: () => openExternalTab(itemId) },
        tabs.isPoppedOut(itemId) ? { label: 'Bring Back to This Window', click: () => tabs.popin(itemId) } : { label: 'Open in Its Own Window', click: () => tabs.popout(itemId) },
      );
    }
    // Layouts and folders are made by dragging (onto a tab, a pane edge, a folder); only spaces,
    // whose pills can scroll out of reach, keep a menu entry.
    if (item.kind === 'terminal') {
      // The tab of a task's agent leads to what the task changed, and to what can be done with it.
      const ofTask = tasks.ofSession(item.sessionId);
      if (ofTask) template.push({ label: 'Show Task', click: () => send('task:show', { taskId: ofTask.id }) });
      // A task on top of this one (a stack): the card, with its branch to begin from.
      if (ofTask?.branch && ofTask.isolation === 'worktree')
        template.push({ label: 'New Task on Top', click: () => send('task:draft', { prompt: '', folder: ofTask.root, presetId: null, model: null, hidden: false, repo: null, repoFound: true, onTop: { id: ofTask.id, title: ofTask.title } }) });
      template.push({ label: 'Kill Session', click: () => pty.kill(item.sessionId) });
    }
    if (item.kind === 'agent' && hosts.isHosted(item.threadId)) {
      // A thread of a host's: what the host's own row menu offers, where Mozel's row menu puts the same idea; each is
      // the host's command, so its other clients show it at once. Pin / Unpin above is the same for every row (a host's
      // thread's becomes its pin / unpin, `t3PinsFollow`).
      const link = hosts.of(item.threadId);
      const line = link?.line(item.threadId) ?? null;
      const summary = hostSummary(item.threadId);
      const threadId = item.threadId;
      if (line && link) {
        // Only what the host offers (its capabilities): Orca has no snooze, no auto-settle and no unread mark of its
        // own, and its chat is closed, not archived.
        const can = link.capabilities();
        if (can.markUnread && summary && !summary.unseen && line.lastRunEnded !== null && summary.status !== 'working') template.push({ label: 'Mark as Unread', click: () => markUnreadT3(threadId) });
        template.push({ label: 'Open a Terminal Here, Beside', click: () => openCompanion(itemId) });
        // Put to sleep in T3, with T3's own presets (its settings') or a time of the user's; woken in T3.
        const sleeping = line.snoozedUntil !== null && line.snoozedUntil > Date.now();
        if (can.snooze && sleeping) template.push({ label: 'Wake', click: () => void link.snooze(threadId, null).catch(t3Said) });
        else if (can.snooze)
          template.push({
            label: 'Snooze',
            submenu: [
              ...link.snoozeTimes().map((time) => ({ label: `${time.label}  ·  ${time.when}`, click: () => void link.snooze(threadId, time.until).catch(t3Said) })),
              { type: 'separator' as const },
              {
                label: 'Custom…',
                click: () => {
                  state.activateItem(itemId);
                  send('ui:snooze-custom', { itemId });
                },
              },
            ],
          });
        // T3's "Auto-settle behavior": whether T3 settles it by itself as its settings say.
        if (can.autoSettle)
          template.push({
            label: 'Auto-settle',
            submenu: [
              { label: 'Follow Settings', type: 'radio', checked: line.autoSettle, click: () => void link.autoSettle(threadId, true).catch(t3Said) },
              { label: 'Never', type: 'radio', checked: !line.autoSettle, click: () => void link.autoSettle(threadId, false).catch(t3Said) },
            ],
          });
        template.push({
          label: 'Copy',
          submenu: [
            { label: 'Path', click: () => void clipboard.writeText(line.worktreePath ?? link.projectList().find((project) => project.id === line.projectId)?.root ?? '') },
            ...(line.branch ? [{ label: 'Branch', click: () => void clipboard.writeText(line.branch ?? '') }] : []),
            { label: link.id === 'orca' ? 'Chat ID' : 'Thread ID', click: () => void clipboard.writeText(line.id) },
          ],
        });
        // Kept in the host's Archived list; gone for good (asked first). Orca's archive is its close (the chat leaves
        // Orca's list and is kept), named as its own menu names it.
        template.push({ label: link.id === 'orca' ? 'Close in Orca' : 'Archive', click: () => void archiveT3(itemId) });
        template.push({ label: 'Delete…', click: () => void deleteT3(itemId) });
      }
    } else if (item.kind === 'agent') {
      const ofTask = tasks.ofThread(item.threadId);
      if (ofTask) template.push({ label: 'Show Task', click: () => send('task:show', { taskId: ofTask.id }) });
      // Read, but to come back to: its row calls again until it is opened.
      const thread = agents.thread(item.threadId);
      if (thread && !thread.unseen && thread.turns.length > 0 && thread.status !== 'working' && thread.status !== 'starting')
        template.push({
          label: 'Mark as Unread',
          click: () => {
            agents.unsee(item.threadId);
            send('agent:kept-unread', { threadId: item.threadId });
          },
        });
      // Words of the user's to sort it by: written in its row, filtered by in the sidebar.
      if (ofTask) template.push({ label: ofTask.labels?.length ? 'Labels…' : 'Add Labels…', click: () => send('ui:labels', { itemId }) });
      template.push({ label: 'Open a Terminal Here, Beside', click: () => openCompanion(itemId) });
      // Put to sleep: its mark does not call and nothing is said of it until the time has come.
      const sleeping = agents.thread(item.threadId)?.snooze ?? null;
      if (sleeping !== null && sleeping > Date.now()) template.push({ label: 'Wake', click: () => agents.snooze(item.threadId, null) });
      else template.push({ label: 'Snooze', submenu: snoozeTimes(Date.now()).map((time) => ({ label: time.name, click: () => agents.snooze(item.threadId, time.until) })) });
      // A task on top of this one (a stack): the card, with its branch to begin from.
      if (ofTask?.branch && ofTask.isolation === 'worktree')
        template.push({ label: 'New Task on Top', click: () => send('task:draft', { prompt: '', folder: ofTask.root, presetId: null, model: null, hidden: false, repo: null, repoFound: true, onTop: { id: ofTask.id, title: ofTask.title } }) });
      // Kept for good: its standing words for every session, a fresh session when its context fills.
      const resident = agents.thread(item.threadId)?.resident ?? null;
      template.push({ label: resident ? 'No Longer a Resident' : 'Keep as a Resident', click: () => agents.setResident(item.threadId, resident ? null : '') });
      // Done with: the tab leaves the list, the conversation and its task's work are kept on the project's shelf; a quick
      // chat, which has no project, goes as a page goes, to History › Archived.
      if (ofTask && !resident) template.push({ label: 'Archive', click: () => settleItem(itemId) });
    }
    if (spaces.length > 1) {
      template.push({
        label: 'Move to Space',
        submenu: spaces
          .filter((s) => s.id !== currentSpace?.id)
          .map((s) => ({
            label: s.name,
            click: () => deps.byHand([itemId], () => state.moveItemToSpace(itemId, s.id)),
          })),
      });
    }
    // A pane of a split, pressed in its cell of the split's row: the way out of the split without a drag.
    const ofSplit = currentSpace?.splits.find((split) => split.itemIds.includes(itemId));
    if (ofSplit) template.push({ type: 'separator' }, { label: 'Remove from Split', click: () => state.removeFromSplit(itemId) });
    template.push(
      { type: 'separator' },
      { label: 'Close', click: () => void askToClose(itemId) },
      {
        label: 'Close Others',
        // The other rows of the place this tab stands in: its folder, or the tabs in no folder. What stands apart
        // stays: a pinned tab, a tab shown at a favorite or a bookmark (it is no row), and work: a conversation or a
        // task's terminal (closing one would put its task away).
        click: () => {
          const place = state.folderOf(itemId);
          const work = (other: ReturnType<typeof state.getItem>): boolean => other?.kind === 'agent' || (other?.kind === 'terminal' && tasks.ofSession(other.sessionId) !== undefined);
          void askToCloseAll(
            (currentSpace?.itemIds ?? []).filter((otherId) => {
              const other = state.getItem(otherId);
              return otherId !== itemId && !other?.pinned && !atHome(other) && !work(other) && state.folderOf(otherId) === place;
            }),
          );
        },
      },
    );
    Menu.buildFromTemplate(template).popup(inWindow());
  };

  return {
    permissionsFor, spaceTargets, favoriteToSpace, bookmarkToSpace, folderToSpace, removeSpace, showFavoriteMenu, hostOfRoot, groupOfRoot,
    pinboardItems, openPinboardEntry, showPinboardMenu, showItemMenu,
  };
}
