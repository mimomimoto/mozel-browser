// The rail: the sidebar folded to a column of icons. The same things in the same order as the sidebar: favorites
// first, the spaces (a mark on one whose session waits), the open space's pinned items and tabs (a folder as a stack, a
// split as a grid), New Tab; at the bottom Bookmarks and the tools. Resting on the spaces or the tabs, or ⌘S, unfolds
// the sidebar.

import { BEAD_SAYS, threadCalls, type Bead } from '../../shared/agent.ts';
import { BEAD_RANK, beadLine } from '../../shared/tasks.ts';
import { hexColour, luminance, parseColour } from '../../shared/colour.ts';
import { belongsTo } from '../../shared/home.ts';
import type { Item, Space, SpaceLens } from '../../shared/ipc.ts';
import { inLens, liveLens } from '../../shared/lens.ts';
import { kindOfTab, orderMembers, type ListMember, type ListOrder } from '../../shared/list-order.ts';
import { itemTitle } from '../../shared/items.ts';
import { dashboardName } from '../../shared/dash-styles.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { folderGlyph, kindTile, splitGlyph, tileKindOf } from '../lib/kind-icon.ts';
import { projectMarkOf } from '../lib/project-mark.ts';
import { projectMarkKey } from '../../shared/project-icons.ts';
import { withMod } from '../lib/platform.ts';
import { spaceMark } from '../lib/space-mark.ts';
import { agentBall } from '../lib/pixel-ball.ts';
import { taskOfItem, taskStateIn, type Store, type UiState } from '../store.ts';

export interface RailActions {
  activateItem: (itemId: string) => void;
  openFavorite: (id: string, background: boolean) => void;
  newTab: () => void;
  newTerminal: () => void;
  newBoard: () => void;
  togglePanel: (panel: 'agents' | 'history' | 'settings' | 'bookmarks' | 'tasks' | 'dashboard') => void;
  /** The sidebar comes back with the list of downloads open. */
  showDownloads: () => void;
  /** ⌘S: the sidebar comes back and stays. */
  unfold: () => void;
  /** The pointer rests on the rail, or something is dragged over it: the sidebar shows until it leaves. */
  peek: () => void;
  report: (err: unknown) => void;
}

/**
 * How long the pointer has to lie still on the rail before the sidebar unfolds. The rail's icons are there to be
 * clicked, and a sidebar that unfolds under a pointer on its way to an icon takes the icon away. So: stillness, not
 * presence, and long enough that stopping on an icon and pressing it comes first.
 */
const REST_MS = 400;

function itemIcon(item: Item, task = false): Node {
  if (task) return kindTile('task', 16);
  if (item.kind === 'web') {
    if (item.favicon) {
      const img = h('img', { attrs: { alt: '' } });
      img.src = item.favicon;
      return img;
    }
    return icon('globe', 16);
  }
  return kindTile(tileKindOf(item), 16);
}

export class Rail {
  readonly el: HTMLElement;
  private readonly spacesEl = h('div', { class: 'rail-group rail-spaces' });
  private readonly favsEl = h('div', { class: 'rail-favs' });
  private readonly launchEl = h('div', { class: 'rail-group rail-launch', hidden: true }, this.favsEl);
  private readonly pinsEl = h('div', { class: 'rail-group' });
  private readonly tabsEl = h('div', { class: 'rail-group rail-tabs' });
  /** The list's views as signs: everything, or the lock of a focus, a press away while folded. */
  private readonly lensesEl = h('div', { class: 'rail-group rail-lenses' });
  /** The agents' home, folded: its sign, with a dot while something waits for the user. */
  private readonly homeBtn: HTMLButtonElement;
  private readonly homeDot = h('span', { class: 'dot attention', hidden: true });
  private readonly bookmarksBtn: HTMLButtonElement;
  private readonly downloadsBtn: HTMLButtonElement;
  private readonly downloadsDot = h('span', { class: 'dot running', hidden: true });
  private rest: number | null = null;
  private clicked = false;
  /** The times the list's order by time reads, held while the pointer is on the rail (a pressed icon stays where it is). */
  private times: Record<string, number> = {};
  private overRail = false;
  private drawn = '';
  private readonly store: Store;
  private readonly actions: RailActions;

  constructor(store: Store, actions: RailActions) {
    this.store = store;
    this.actions = actions;
    const tool = (name: Parameters<typeof icon>[0], title: string, onClick: () => void): HTMLButtonElement => h('button', { class: 'iconbtn', title, on: { click: onClick } }, icon(name));
    this.homeBtn = h('button', { class: 'iconbtn rail-home', title: `${dashboardName('')}: start an agent`, on: { click: () => actions.togglePanel('dashboard') } }, agentBall({ level: 'lead', tone: null, state: 'ready', size: 18, key: 'next-lead' }), this.homeDot);
    this.bookmarksBtn = tool('bookmark', 'Bookmarks', () => actions.togglePanel('bookmarks'));
    this.downloadsBtn = tool('download', 'Downloads', () => actions.showDownloads());
    this.downloadsBtn.appendChild(this.downloadsDot);
    this.el = h(
      'nav',
      { class: 'rail', attrs: { 'aria-label': 'Sidebar, folded' } },
      // The sidebar's order: favorites, the spaces with the open one's tabs, Bookmarks, the dock.
      this.launchEl,
      this.spacesEl,
      h('div', { class: 'rail-group' }, this.homeBtn),
      this.lensesEl,
      this.pinsEl,
      this.tabsEl,
      h('div', { class: 'rail-group rail-library' }, this.bookmarksBtn),
      h(
        'div',
        { class: 'rail-group rail-tools' },
        tool('terminal', 'New terminal', () => actions.newTerminal()),
        tool('board', 'New board', () => actions.newBoard()),
        tool('history', 'History', () => actions.togglePanel('history')),
        this.downloadsBtn,
        tool('settings', 'Settings', () => actions.togglePanel('settings')),
        tool('sidebar', 'Unfold the sidebar', () => actions.unfold()),
      ),
    );
    // Intent: the pointer has to lie still on the spaces or the tabs (what unfolding gives names
    // to). A pointer that crosses the rail, or is on its way to an icon, unfolds nothing; neither
    // does one that rests on the favorites or the tools, which are there to be pressed.
    // A rail that appears under a pointer at rest (after ⌘S) stays a rail, and after a click
    // the pointer has to leave and come back: the click was the point.
    this.el.addEventListener('pointermove', (event) => {
      this.cancelRest();
      if (this.clicked || (event.target as HTMLElement).closest('.rail-launch, .rail-library, .rail-tools')) return;
      this.rest = window.setTimeout(() => {
        this.rest = null;
        this.actions.peek();
      }, REST_MS);
    });
    this.el.addEventListener('pointerenter', () => (this.overRail = true));
    this.el.addEventListener('pointerleave', () => {
      this.clicked = false;
      this.cancelRest();
      this.overRail = false;
      const order = this.store.activeSpace()?.order;
      const live = this.store.state.snapshot?.lastActive ?? {};
      if ((order === 'newest' || order === 'oldest') && Object.entries(live).some(([id, at]) => this.times[id] !== at)) this.render(this.store.state);
    });
    this.el.addEventListener('pointerdown', () => {
      this.clicked = true;
      this.cancelRest();
    });
    // Something dragged over the rail is looking for the sidebar's targets.
    this.el.addEventListener('dragenter', () => this.actions.peek());
  }

  private cancelRest(): void {
    if (this.rest !== null) window.clearTimeout(this.rest);
    this.rest = null;
  }

  /** The dashboard's name as the user gave it (Settings): its button's tooltip says it. */
  setDashboardName(name: string): void {
    this.homeBtn.title = `${dashboardName(name)}: start an agent`;
  }

  render(state: UiState): void {
    const snap = state.snapshot;
    if (!snap) return;
    const space = snap.spaces.find((s) => s.id === snap.activeSpaceId);
    if (!space) return;
    this.homeBtn.classList.toggle('on', state.panel === 'dashboard');
    this.bookmarksBtn.classList.toggle('on', state.panel === 'bookmarks');
    // What the folded sidebar would otherwise hide: a session that waits, in whatever space, and a download.
    this.homeDot.hidden = state.attention.length === 0 && !state.threads.some((thread) => threadCalls(thread));
    this.downloadsBtn.hidden = state.downloads.length === 0;
    const loading = state.downloads.filter((d) => d.state === 'progressing').length;
    this.downloadsDot.hidden = loading === 0;
    this.downloadsBtn.title = loading > 0 ? `Downloads · ${loading} in progress` : 'Downloads';
    // Drawn again only when what it shows changed: the rail is on screen through every store update.
    const waitingIn = (s: Space): number => s.itemIds.filter((id) => this.waits(snap.items[id], state)).length;
    // The times an order by time reads: those of now, unless the pointer is on the rail (a new tab takes its own).
    if (!this.overRail) this.times = { ...snap.lastActive };
    else for (const [id, at] of Object.entries(snap.lastActive)) if (!(id in this.times)) this.times[id] = at;
    const timed = space.order === 'newest' || space.order === 'oldest';
    const key = JSON.stringify([
      snap.activeSpaceId,
      snap.spaces.map((s) => [s.id, s.name, s.glyph, s.icon, s.colour, s.private, waitingIn(s)]),
      snap.favorites.map((f) => [f.id, f.favicon, f.title]),
      space.itemIds.map((id) => {
        const item = snap.items[id];
        return [id, item ? itemTitle(item) : '', item?.pinned, item?.kind === 'web' ? [item.favicon, item.audible, item.muted] : null];
      }),
      space.activeItemId,
      space.splits.map((sp) => [sp.id, sp.itemIds]),
      space.groups.map((g) => [g.id, g.name, g.root, g.root ? projectMarkKey(state.projectIcons[g.root]) : '']),
      space.groupOf,
      space.lens,
      space.order,
      timed ? space.itemIds.map((id) => this.times[id] ?? 0) : null,
      state.attention,
      state.asking,
      state.tasks.map((task) => task.sessionId),
      state.threads.map((thread) => [thread.id, threadCalls(thread)]),
    ]);
    if (key === this.drawn) return;
    this.drawn = key;

    this.spacesEl.replaceChildren(
      ...snap.spaces.map((s) => {
        const colour = hexColour(s.colour);
        const waiting = waitingIn(s);
        const el = h(
          'button',
          {
            class: `rail-space${s.id === snap.activeSpaceId ? ' active' : ''}${s.private ? ' private' : ''}`,
            title: `${s.name}${waiting > 0 ? ` · ${waiting} waiting for you` : ''}`,
            // Its content is one letter: the name is said in full.
            attrs: { 'aria-label': `Space ${s.name}${waiting > 0 ? `, ${waiting} waiting for you` : ''}`, ...(s.id === snap.activeSpaceId ? { 'aria-current': 'true' } : {}) },
            on: {
              click: () => {
                if (s.id !== snap.activeSpaceId) void api.invoke('space:activate', { spaceId: s.id }).catch(this.actions.report);
              },
              contextmenu: (event) => {
                event.preventDefault();
                void api.invoke('space:context-menu', { spaceId: s.id, x: event.clientX, y: event.clientY }).catch(this.actions.report);
              },
            },
          },
          spaceMark(s, 14),
          waiting > 0 ? h('span', { class: 'dot attention' }) : null,
        );
        if (colour) {
          el.style.setProperty('--space-colour', colour);
          el.style.setProperty('--space-ink', luminance(parseColour(colour)) > 0.3 ? '#1c2230' : '#ffffff');
        }
        return el;
      }),
    );

    this.launchEl.hidden = snap.favorites.length === 0;
    // A tab that belongs to one of the favorites shown here is shown on its tile, as in the sidebar (shared/home.ts).
    const shownFavorites = snap.favorites.slice(0, 6);
    const tabOf = (favoriteId: string): Item | undefined => space.itemIds.map((id) => snap.items[id]).find((item) => belongsTo(item, { favoriteId }));
    this.favsEl.replaceChildren(
      ...shownFavorites.map((favorite) => {
        const tab = favorite.split || favorite.folder ? undefined : tabOf(favorite.id);
        const glyph = favorite.favicon ? Object.assign(h('img', { attrs: { alt: '' } }), { src: favorite.favicon }) : favorite.split ? splitGlyph(space.splits.find((sp) => sp.favoriteId === favorite.id)?.root ?? favorite.split.root, 16) : favorite.folder ? folderGlyph(16) : h('span', { class: 'glyph' }, (favorite.title.trim()[0] ?? '?').toUpperCase());
        return h(
          'button',
          {
            class: `rail-item rail-fav${tab ? ' live' : ''}${tab && tab.id === space.activeItemId ? ' active' : ''}`,
            title: favorite.title,
            attrs: { 'aria-label': `Favorite ${favorite.title}` },
            on: {
              click: (event) => this.actions.openFavorite(favorite.id, withMod(event)),
              contextmenu: (event) => {
                event.preventDefault();
                void api.invoke('favorite:context-menu', { id: favorite.id }).catch(this.actions.report);
              },
            },
          },
          glyph,
        );
      }),
    );

    // What belongs to a favorite that has no tile here, or to a bookmark, stands among the tabs: the rail shows it nowhere else.
    const onTile = (item: Item): boolean => item.kind === 'web' && item.favoriteId !== null && shownFavorites.some((favorite) => favorite.id === item.favoriteId);
    const every = space.itemIds.map((id) => snap.items[id]).filter((item): item is Item => item !== undefined && !onTile(item));
    // The list's view: its tabs, one by one (a folder is not stacked in a view); pinned ones in every view. In the
    // list's order (shared/list-order.ts), as the sidebar shows it.
    const lens = liveLens(space);
    const items = this.ordered(every.filter((item) => inLens(item, lens, space)), lens?.kind === 'project' ? 'arranged' : space.order, space, state);
    this.drawLenses(space, lens);
    const pinned = items.filter((item) => item.pinned);
    this.pinsEl.hidden = pinned.length === 0;
    this.pinsEl.replaceChildren(...pinned.map((item) => this.itemButton(item, space, state)));

    // The open space's tabs, a split and a folder once each, in the sidebar's order.
    const tabs: HTMLElement[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      if (item.pinned) continue;
      const split = space.splits.find((sp) => sp.itemIds.includes(item.id));
      const groupId = lens ? undefined : space.groupOf[split?.id ?? item.id];
      if (groupId) {
        if (seen.has(groupId)) continue;
        seen.add(groupId);
        const group = space.groups.find((g) => g.id === groupId);
        const members = items.filter((other) => space.groupOf[space.splits.find((sp) => sp.itemIds.includes(other.id))?.id ?? other.id] === groupId);
        const first = members[0];
        // The folder wears its most urgent conversation's bead (T3 Code's folder dot), and says which in its tooltip.
        const urgent = this.mostUrgent(members, state);
        tabs.push(
          h(
            'button',
            {
              class: `rail-item stack${members.some((m) => m.id === space.activeItemId) ? ' active' : ''}`,
              title: `${group?.name ?? 'Folder'} · ${members.length} tabs${urgent ? `\n${urgent.title}: ${urgent.line}` : ''}`,
              attrs: { 'aria-label': `Folder ${group?.name ?? ''}, ${members.length} tabs${urgent ? `, ${BEAD_SAYS[urgent.bead]}` : ''}` },
              on: { click: () => (first ? this.actions.activateItem(first.id) : this.actions.peek()) },
            },
            group?.root ? projectMarkOf(state.projectIcons, group.root, 16) : folderGlyph(16),
            h('span', { class: 'count' }, String(members.length)),
            urgent ? h('span', { class: `bead ${urgent.bead}`, attrs: { 'aria-hidden': 'true' } }) : null,
          ),
        );
        continue;
      }
      if (split) {
        if (seen.has(split.id)) continue;
        seen.add(split.id);
        const target = split.itemIds.includes(space.activeItemId ?? '') ? space.activeItemId! : split.itemIds[0]!;
        tabs.push(
          h(
            'button',
            { class: `rail-item${split.itemIds.includes(space.activeItemId ?? '') ? ' active' : ''}`, title: `${split.name || 'Split'} · ${split.itemIds.length} panes`, on: { click: () => this.actions.activateItem(target) } },
            splitGlyph(split.root, 16),
            split.itemIds.some((id) => this.waits(snap.items[id], state)) ? h('span', { class: 'dot attention' }) : null,
          ),
        );
        continue;
      }
      tabs.push(this.itemButton(item, space, state));
    }
    tabs.push(h('button', { class: 'rail-item new', title: 'New Tab', on: { click: () => this.actions.newTab() } }, icon('plus', 16)));
    this.tabsEl.replaceChildren(...tabs);
  }

  /** The view as a sign: everything, or the lock of a focus, which a press opens. */
  private drawLenses(space: Space, lens: SpaceLens | null): void {
    const set = (next: SpaceLens | null): void => void api.invoke('space:lens', { spaceId: space.id, lens: next ? { kind: 'project', groupId: next.groupId } : null }).catch(this.actions.report);
    const button = (key: string, says: string, title: string, on: boolean, glyph: Node, next: SpaceLens | null): HTMLElement =>
      h('button', { class: `rail-item lens${on ? ' on' : ''}${key === 'focus' ? ' lens-focus' : ''}`, title, dataset: { lens: key }, attrs: { 'aria-pressed': String(on), 'aria-label': says }, on: { click: () => set(on ? null : next) } }, glyph);
    const focus = lens?.kind === 'project' ? space.groups.find((group) => group.id === lens.groupId) : undefined;
    this.lensesEl.replaceChildren(
      ...(focus
        ? [button('focus', `Focus on ${focus.name}`, `Only “${focus.name}” · press to show everything`, true, h('span', { class: 'lens-lock' }, icon('lock', 16), icon('unlock', 16)), null)]
        : [button('all', 'All', 'All: everything open', lens === null, icon('tiles', 16), null)]),
    );
  }

  /**
   * Tabs in the list's order, as the sidebar draws them: its top level (a tab, a split, a folder) ordered, the projects'
   * shelf first; a folder and a split keep their own order, and stand together even where the rail draws them one by one.
   */
  private ordered(items: readonly Item[], order: ListOrder, space: Space, state: UiState): Item[] {
    if (order === 'arranged') return [...items];
    const pinned = items.filter((item) => item.pinned);
    const members: Array<ListMember & { items: Item[]; project: boolean }> = [];
    const byKey = new Map<string, (typeof members)[number]>();
    for (const item of items) {
      if (item.pinned) continue;
      const split = space.splits.find((one) => one.itemIds.includes(item.id));
      const groupId = space.groupOf[split ? split.id : item.id];
      const group = groupId !== undefined ? space.groups.find((one) => one.id === groupId) : undefined;
      const key = group ? `group:${group.id}` : split ? `split:${split.id}` : item.id;
      let member = byKey.get(key);
      if (!member) {
        member = { key, ids: [], items: [], kind: group ? 'folder' : split ? 'split' : kindOfTab(item, taskOfItem(state.tasks, item) !== undefined), project: group !== undefined && group.root !== null };
        byKey.set(key, member);
        members.push(member);
      }
      member.items.push(item);
      (member.ids as string[]).push(item.id);
    }
    const upper = orderMembers(members.filter((member) => member.project), order === 'kind' ? 'arranged' : order, this.times);
    const lower = orderMembers(members.filter((member) => !member.project), order, this.times);
    return [...pinned, ...[...upper, ...lower].flatMap((member) => member.items)];
  }

  /** Of a folder's conversations, the one whose bead is most urgent (quiet ones count for nothing), with its line. */
  private mostUrgent(members: readonly Item[], state: UiState): { bead: Exclude<Bead, 'quiet'>; title: string; line: string } | null {
    let best: { bead: Exclude<Bead, 'quiet'>; title: string; line: string } | null = null;
    for (const member of members) {
      const task = taskOfItem(state.tasks, member);
      if (!task) continue;
      const facts = taskStateIn(state, task);
      if (facts.bead === 'quiet' || (best && BEAD_RANK[best.bead] <= BEAD_RANK[facts.bead])) continue;
      const thread = task.threadId ? (state.threads.find((one) => one.id === task.threadId) ?? null) : null;
      best = { bead: facts.bead, title: itemTitle(member), line: beadLine(facts.status, thread, { changes: state.taskChanges[task.id], pull: task.pull }) };
    }
    return best;
  }

  /** An item that waits for the user: its session does, or its page asks something that is not on screen. */
  private waits(item: Item | undefined, state: UiState): boolean {
    if (item?.kind === 'web') return state.asking.includes(item.id);
    if (item?.kind === 'agent') {
      const thread = state.threads.find((t) => t.id === item.threadId);
      return thread !== undefined && threadCalls(thread);
    }
    return item?.kind === 'terminal' && state.attention.includes(item.sessionId);
  }

  private itemButton(item: Item, space: Space, state: UiState): HTMLElement {
    // Only a muted page has a sign here; one that plays sound has none.
    const sound = item.kind === 'web' && item.muted ? 'mute' : null;
    // A conversation wears its bead here too: the same shapes as in the sidebar, nothing when it is quiet; its line, which
    // the rail has no room for, is in the tooltip.
    const task = taskOfItem(state.tasks, item);
    const facts = task ? taskStateIn(state, task) : null;
    const thread = task?.threadId ? (state.threads.find((one) => one.id === task.threadId) ?? null) : null;
    const line = task && facts ? beadLine(facts.status, thread, { changes: state.taskChanges[task.id], pull: task.pull }) : '';
    const bead = facts && facts.bead !== 'quiet' ? facts.bead : null;
    return h(
      'button',
      {
        class: `rail-item${item.id === space.activeItemId ? ' active' : ''}`,
        title: `${itemTitle(item)}${sound === 'mute' ? ' · muted' : ''}${line ? `\n${line}` : ''}`,
        dataset: { id: item.id },
        on: {
          click: () => this.actions.activateItem(item.id),
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('item:context-menu', { itemId: item.id }).catch(this.actions.report);
          },
        },
      },
      itemIcon(item, item.kind === 'terminal' && state.tasks.some((task) => task.sessionId === item.sessionId)),
      bead ? h('span', { class: `bead ${bead}`, attrs: { role: 'img', 'aria-label': BEAD_SAYS[bead] } }) : this.waits(item, state) ? h('span', { class: 'dot attention' }) : null,
      sound ? h('span', { class: 'sound' }, icon(sound, 9)) : null,
    );
  }
}
