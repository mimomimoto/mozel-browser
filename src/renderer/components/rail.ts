// The rail: the sidebar folded to a column of icons, in the sidebar's order. Favorites, the spaces (marked when a
// session waits), the open space's pinned items and tabs (a folder as a stack, a split as a grid), New Tab, then
// Bookmarks and the tools. Resting on the spaces or the tabs, or ⌘S, unfolds the sidebar.

import { BEAD_SAYS, threadCalls, type Bead } from '../../shared/agent.ts';
import { BEAD_RANK, beadLine } from '../../shared/tasks.ts';
import { hexColour, luminance, parseColour } from '../../shared/colour.ts';
import { belongsTo } from '../../shared/home.ts';
import type { Item, Space, SpaceLens } from '../../shared/ipc.ts';
import { inLens, liveLens } from '../../shared/lens.ts';
import { kindOfTab, orderMembers, type ListMember, type ListOrder } from '../../shared/list-order.ts';
import { itemTitle } from '../../shared/items.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { folderGlyph, kindTile, splitGlyph, tileKindOf } from '../lib/kind-icon.ts';
import { projectMarkOf } from '../lib/project-mark.ts';
import { projectMarkKey } from '../../shared/project-icons.ts';
import { withMod } from '../lib/platform.ts';
import { spaceMark } from '../lib/space-mark.ts';
import { agentBall } from '../lib/pixel-ball.ts';
import { taskOfItem, taskStateIn, type Store, type UiState } from '../store.ts';

interface RailActions {
  activateItem: (itemId: string) => void;
  openFavorite: (id: string, background: boolean) => void;
  newTab: () => void;
  newTerminal: () => void;
  newBoard: () => void;
  togglePanel: (panel: 'agents' | 'history' | 'settings' | 'bookmarks' | 'tasks') => void;
  /** Unfolds the sidebar with the downloads list open. */
  showDownloads: () => void;
  /** ⌘S: unfolds the sidebar and keeps it. */
  unfold: () => void;
  /** The pointer rests on the rail or something is dragged over it: the sidebar shows until it leaves. */
  peek: () => void;
  report: (err: unknown) => void;
}

/**
 * How long the pointer must stay still on the rail before the sidebar unfolds. Unfolding on mere presence would cover
 * an icon the pointer is heading for, so it waits for stillness long enough that a press on an icon comes first.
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
  /** The list's lens: everything, or a focus's lock, switchable while folded. */
  private readonly lensesEl = h('div', { class: 'rail-group rail-lenses' });
  /** The agents' home button, with a dot while something waits for the user. */
  private readonly homeBtn: HTMLButtonElement;
  private readonly homeDot = h('span', { class: 'dot attention', hidden: true });
  private readonly bookmarksBtn: HTMLButtonElement;
  private readonly downloadsBtn: HTMLButtonElement;
  private readonly downloadsDot = h('span', { class: 'dot running', hidden: true });
  private rest: number | null = null;
  private clicked = false;
  /** Last-active times for ordering, frozen while the pointer is on the rail so a pressed icon does not move. */
  private times: Record<string, number> = {};
  private overRail = false;
  private drawn = '';
  private readonly store: Store;
  private readonly actions: RailActions;

  constructor(store: Store, actions: RailActions) {
    this.store = store;
    this.actions = actions;
    const tool = (name: Parameters<typeof icon>[0], title: string, onClick: () => void): HTMLButtonElement => h('button', { class: 'iconbtn', title, on: { click: onClick } }, icon(name));
    this.homeBtn = h('button', { class: 'iconbtn rail-home', title: 'New Task: start an agent', on: { click: () => actions.togglePanel('tasks') } }, agentBall({ level: 'lead', tone: null, state: 'ready', size: 18, key: 'next-lead' }), this.homeDot);
    this.bookmarksBtn = tool('bookmark', 'Bookmarks', () => actions.togglePanel('bookmarks'));
    this.downloadsBtn = tool('download', 'Downloads', () => actions.showDownloads());
    this.downloadsBtn.appendChild(this.downloadsDot);
    this.el = h(
      'nav',
      { class: 'rail', attrs: { 'aria-label': 'Sidebar, folded' } },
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
    // Unfold only when the pointer rests on the spaces or the tabs. A pointer crossing the rail or heading for an icon
    // unfolds nothing, nor does one resting on the favorites or tools. A rail that appears under a resting pointer (after
    // ⌘S) stays folded, and after a click the pointer must leave and come back.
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
    // A drag over the rail is looking for the sidebar's drop targets.
    this.el.addEventListener('dragenter', () => this.actions.peek());
  }

  private cancelRest(): void {
    if (this.rest !== null) window.clearTimeout(this.rest);
    this.rest = null;
  }

  render(state: UiState): void {
    const snap = state.snapshot;
    if (!snap) return;
    const space = snap.spaces.find((s) => s.id === snap.activeSpaceId);
    if (!space) return;
    this.homeBtn.classList.toggle('on', state.panel === 'tasks');
    this.bookmarksBtn.classList.toggle('on', state.panel === 'bookmarks');
    // What the folded sidebar would otherwise hide: a waiting session in any space, and downloads.
    this.homeDot.hidden = state.attention.length === 0 && !state.threads.some((thread) => threadCalls(thread));
    this.downloadsBtn.hidden = state.downloads.length === 0;
    const loading = state.downloads.filter((d) => d.state === 'progressing').length;
    this.downloadsDot.hidden = loading === 0;
    this.downloadsBtn.title = loading > 0 ? `Downloads · ${loading} in progress` : 'Downloads';
    // Redrawn only on change: the rail is on screen through every store update.
    const waitingIn = (s: Space): number => s.itemIds.filter((id) => this.waits(snap.items[id], state)).length;
    // While the pointer is on the rail, keep the old times; only new tabs get theirs.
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
            // The button shows one letter, so the full name goes in the label.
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
    // A tab of a favorite shown here appears on its tile, as in the sidebar (shared/home.ts).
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

    // Tabs of favorites without a tile here, and of bookmarks, stand among the tabs: the rail shows them nowhere else.
    const onTile = (item: Item): boolean => item.kind === 'web' && item.favoriteId !== null && shownFavorites.some((favorite) => favorite.id === item.favoriteId);
    const every = space.itemIds.map((id) => snap.items[id]).filter((item): item is Item => item !== undefined && !onTile(item));
    // Tabs in the lens, one by one (folders are not stacked in a lens); pinned ones in every lens. In the list's order
    // (shared/list-order.ts).
    const lens = liveLens(space);
    const items = this.ordered(every.filter((item) => inLens(item, lens, space)), lens?.kind === 'project' ? 'arranged' : space.order, space, state);
    this.drawLenses(space, lens);
    const pinned = items.filter((item) => item.pinned);
    this.pinsEl.hidden = pinned.length === 0;
    this.pinsEl.replaceChildren(...pinned.map((item) => this.itemButton(item, space, state)));

    // A split and a folder appear once each.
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
        // A folder shows its most urgent conversation's bead (like T3 Code's folder dot) and names it in the tooltip.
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

  /** The lens as a button: everything, or a focus's lock. */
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
   * Tabs in the sidebar's order: the top level (tab, split, folder) ordered with the projects' shelf first. Folders and
   * splits keep their own order and stay together even where the rail draws their tabs one by one.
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

  /** The folder conversation with the most urgent bead (quiet ones are skipped), with its line. */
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

  /** Whether an item waits for the user: its session does, or its page asks something off screen. */
  private waits(item: Item | undefined, state: UiState): boolean {
    if (item?.kind === 'web') return state.asking.includes(item.id);
    if (item?.kind === 'agent') {
      const thread = state.threads.find((t) => t.id === item.threadId);
      return thread !== undefined && threadCalls(thread);
    }
    return item?.kind === 'terminal' && state.attention.includes(item.sessionId);
  }

  private itemButton(item: Item, space: Space, state: UiState): HTMLElement {
    // Only a muted page gets an icon here; one playing sound gets none.
    const sound = item.kind === 'web' && item.muted ? 'mute' : null;
    // A conversation shows its bead as in the sidebar (none when quiet); its line goes in the tooltip.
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
