// The favorites at the top of the left sidebar: tiles in rows of six (two rows when folded), what each one's tab is
// doing, drops that make a favorite, and the card that shows what a split's or a folder's tile holds.

import { atHome, belongsTo, type Home, type HomedItem } from '../../shared/home.ts';
import { KEPT_TITLE_MAX, type AppStateSnapshot, type Favorite, type SavedSlot, type Split, type TabGroup, type WebItem } from '../../shared/ipc.ts';
import { displayHost } from '../../shared/url.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { enter, flipTo, snapshotPositions } from '../lib/motion.ts';
import type { Store, UiState } from '../store.ts';
import { conversationMark } from '../lib/conversation-mark.ts';
import { conversationOfAddress } from '../../shared/agent.ts';
import { leaves, type Tree } from '../../shared/layout.ts';
import { layoutGlyph } from '../lib/layout-glyph.ts';
import { folderGlyph, itemIcon, slotIcon } from '../lib/kind-icon.ts';
import { itemTitle } from '../../shared/items.ts';
import { keyboardDriven } from '../lib/input.ts';
import { withMod } from '../lib/platform.ts';
import type { Sidebar, SidebarActions } from './sidebar.ts';

/** Favorites go in rows of six, two rows when folded: with more, the twelfth tile stands for the rest. */
const FAVORITES_FOLD = 12;

export class FavoriteGrid {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;
  favoritesEl: HTMLElement;
  /** The card that shows what a favorite holds (a split, a folder), and its favorite. */
  private favCard: HTMLElement | null = null;
  private favCardFor: string | null = null;
  /**
   * The favorite whose tile was pressed, and the bookmark whose tab was closed from its row, while the pointer has not
   * left that place. Both end when a pointer move is seen outside the place (the listener on the sidebar): tiles and
   * rows are recreated under a resting pointer, and an element that was never entered never fires `mouseleave`.
   */
  favPressed: { id: string; place: DOMRect } | null = null;
  private favCardTimer: number | null = null;
  /** The favorite under the pointer. Kept here, not read from the tile: tiles are redrawn under a resting pointer. */
  private favHover: string | null = null;
  /** A favorite removed by the keyboard from its tile's ×, and its index: focus goes to the tile that takes that place. */
  private favRemovedByKey: { id: string; index: number } | null = null;
  /** Every favorite is shown (persisted); folded: two rows and a tile for the rest. */
  private favoritesOpen = false;
  /** The number of favorites at the last render: one more means the user just added one. */
  private favoriteCount: number | null = null;

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
    this.favoritesEl = h('div', { class: 'favorites', attrs: { role: 'group', 'aria-label': 'Favorites' } });
    this.installFavoritesDrop();
    this.installFavoriteCard();
    this.favoritesOpen = api.boot?.shell?.favoritesOpen ?? false;
  }

  private installFavoritesDrop(): void {
    this.favoritesEl.addEventListener('dragover', (event) => {
      if (this.sb.dragging || this.sb.draggingSplit || this.sb.draggingGroup || this.sb.draggingBookmark) {
        event.preventDefault();
        this.favoritesEl.classList.add('drop');
      } else if (this.sb.draggingFavorite && !(event.target as HTMLElement).closest('.fav')) {
        event.preventDefault();
      }
    });
    this.favoritesEl.addEventListener('dragleave', (event) => {
      if (!this.favoritesEl.contains(event.relatedTarget as Node)) this.favoritesEl.classList.remove('drop');
    });
    this.favoritesEl.addEventListener('drop', (event) => {
      this.favoritesEl.classList.remove('drop');
      // Dropping a page here moves it: it becomes a favorite and leaves the tab list. ⌥ copies.
      // A split or a folder stays open (its terminals and pages keep running) and is bound to its tile.
      const copy = event.altKey;
      const done = (what: string) => this.actions.report(copy ? `${what} copied to Favorites` : `${what} moved to Favorites`);
      if (this.sb.draggingBookmark) {
        event.preventDefault();
        this.sb.bookmarks.bookmarkToFavorite(this.sb.draggingBookmark, copy);
      } else if (this.sb.draggingSplit) {
        event.preventDefault();
        const splitId = this.sb.draggingSplit;
        this.sb.drops.cancelDrag();
        void api.invoke('split:favorite', { splitId }).catch(this.actions.report);
      } else if (this.sb.draggingGroup) {
        event.preventDefault();
        const groupId = this.sb.draggingGroup;
        this.sb.drops.cancelDrag();
        void api.invoke('group:favorite', { groupId }).catch(this.actions.report);
      } else if (this.sb.dragging) {
        event.preventDefault();
        const itemId = this.sb.dragging;
        const item = this.store.state.snapshot?.items[itemId];
        if (item?.kind === 'web' && item.url) {
          // The tab stays open and belongs to the tile from now on (⌥: a tile is made, the tab stays in the list).
          void api
            .invoke('favorite:add', { url: item.url, title: item.title.slice(0, KEPT_TITLE_MAX), ...(copy ? {} : { itemId, moved: true }) })
            .then(() => done('Page'))
            .catch(this.actions.report);
        } else this.actions.report('Only web pages, splits and folders can be favorites');
        this.actions.dragItem(null);
      } else if (this.sb.draggingFavorite && !(event.target as HTMLElement).closest('.fav')) {
        event.preventDefault();
        this.actions.moveFavorite(this.sb.draggingFavorite, (this.store.state.snapshot?.favorites.length ?? 1) - 1);
      }
    });
  }

  renderFavorites(state: UiState): void {
    const favorites = state.snapshot?.favorites ?? [];
    // One more than the last render, in the same space: the user just added it.
    const added = state.snapshot !== null && !this.sb.switched && this.favoriteCount !== null && favorites.length === this.favoriteCount + 1;
    if (state.snapshot) this.favoriteCount = favorites.length;
    // Another space's tiles are different tiles: nothing animates from the old ones.
    const previous = this.sb.switched ? new Map<string, number>() : snapshotPositions(this.favoritesEl, '.fav-cell', (el) => el.dataset['id'] ?? null);
    clear(this.favoritesEl);
    if (favorites.length === 0) {
      // No favorite yet: one empty tile with a star shows where the first goes.
      this.favoritesEl.appendChild(h('div', { class: 'fav-empty', title: 'Favorites: drop a tab here' }, icon('star', 13)));
      this.favRemovedByKey = null;
      this.sb.spaces.keepSliding();
      return;
    }
    // Two rows of six. With more, the twelfth tile stands for the rest and unfolds them.
    const folds = favorites.length > FAVORITES_FOLD;
    const shown = folds && !this.favoritesOpen ? FAVORITES_FOLD - 1 : favorites.length;
    favorites.slice(0, shown).forEach((favorite, index) => {
      // A page's own tab, when open, is shown on the tile and closed from it.
      const tab = favorite.split || favorite.folder ? undefined : this.tabOf({ favoriteId: favorite.id });
      // The tile shows its page tab's state (loading, asleep, sound); a quick chat shows it by its figure.
      const page = tab?.kind === 'web' ? tab : undefined;
      // Open is shown by the tile's look: an open one is a key with a dot under it, a closed one an outline.
      const live = this.favoriteLive(favorite);
      const name = favorite.title || (favorite.split ? 'Split' : favorite.folder ? 'Folder' : displayHost(favorite.url));
      const tile: HTMLElement = h(
        'button',
        {
          // A favorite kept in every space comes first, at the same place in every space.
          class: `fav${this.favoriteInFront(favorite) ? ' active' : ''}${favorite.spaceId === null ? ' every' : ''}${live ? ' live' : ''}${page?.loading ? ' loading' : ''}${page?.asleep ? ' asleep' : ''}${this.favPressed?.id === favorite.id ? ' pressed' : ''}`,
          // A page has a tooltip with its name; a split or a folder has a card instead.
          ...(favorite.split || favorite.folder ? {} : { title: `${name}${favorite.spaceId === null ? ' · in every space' : ''}${page?.asleep ? ' · sleeping: reloads when shown' : ''}` }),
          dataset: { id: favorite.id },
          attrs: {
            draggable: 'true',
            // Screen readers hear what the look shows: whether it is open.
            'aria-label': favorite.split || favorite.folder ? `${name}, ${favorite.split ? `split of ${leaves(favorite.split.root).length}` : `folder of ${favorite.folder!.members.length}`}${live ? ', open' : ''}` : `${name}${live ? ', open' : ''}`,
          },
          on: {
            click: (event) => {
              this.hideFavoriteCard();
              // The × that closes its tab stays hidden while the pointer rests where it pressed (styles: `.fav.pressed`).
              this.favPressed = { id: favorite.id, place: tile.getBoundingClientRect() };
              this.actions.openFavorite(favorite.id, withMod(event));
            },
            auxclick: (event) => {
              if (event.button === 1) this.actions.openFavorite(favorite.id, true);
            },
            contextmenu: (event) => {
              event.preventDefault();
              void api.invoke('favorite:context-menu', { id: favorite.id }).catch(this.actions.report);
            },
            dragstart: (event) => {
              this.sb.draggingFavorite = favorite.id;
              tile.classList.add('dragging');
              event.dataTransfer?.setData('text/plain', favorite.url);
              // Its tab is open: the tile is that tab, and can be dragged onto a page like a row (it then joins that page in a split).
              if (tab) this.actions.dragItem(tab.id);
            },
            dragend: () => {
              this.sb.draggingFavorite = null;
              this.actions.dragItem(null);
              tile.classList.remove('dragging');
              for (const el of this.favoritesEl.querySelectorAll('.drop-before, .drop-after')) el.classList.remove('drop-before', 'drop-after');
            },
            dragover: (event) => {
              if (!this.sb.draggingFavorite || this.sb.draggingFavorite === favorite.id) return;
              event.preventDefault();
              const rect = tile.getBoundingClientRect();
              const after = event.clientX > rect.left + rect.width / 2;
              tile.classList.toggle('drop-after', after);
              tile.classList.toggle('drop-before', !after);
            },
            dragleave: () => tile.classList.remove('drop-before', 'drop-after'),
            drop: (event) => {
              if (!this.sb.draggingFavorite || this.sb.draggingFavorite === favorite.id) return;
              event.preventDefault();
              event.stopPropagation();
              const rect = tile.getBoundingClientRect();
              const after = event.clientX > rect.left + rect.width / 2;
              const from = favorites.findIndex((f) => f.id === this.sb.draggingFavorite);
              let to = index + (after ? 1 : 0);
              if (from !== -1 && from < to) to -= 1;
              this.actions.moveFavorite(this.sb.draggingFavorite, to);
            },
          },
        },
        favorite.split
          ? h('span', { class: 'glyph split' }, layoutGlyph(this.liveSplitOf(favorite)?.root ?? favorite.split.root, 18, 14))
          : favorite.folder
            ? h('span', { class: 'glyph folder' }, folderGlyph(16))
            : ((named) => (named ? h('span', { class: 'glyph conv' }, conversationMark(named, state, 20)) : this.favoriteGlyph(favorite.favicon, favorite.title, favorite.url)))(conversationOfAddress(favorite.url)),
        // The tile shows what its row among the tabs would: sound, and that it asks something.
        page && page.muted ? h('span', { class: 'fav-sound', attrs: { 'aria-hidden': 'true' } }, icon('mute', 9)) : null,
        tab && state.asking.includes(tab.id) ? h('span', { class: 'dot attention', title: 'Asks you something: open the tab to answer', attrs: { role: 'img', 'aria-label': 'Asks you something' } }) : null,
        // Not a separate button: the tile is one. With the keyboard the tab closes like any tab, and the tile's menu has "Close Tab".
        tab
          ? h(
              'span',
              {
                class: 'fav-close',
                // A quick chat kept here is archived, so its tile brings it back; a page's tab is closed.
                title: tab.kind === 'agent' ? 'Archive' : 'Close tab',
                attrs: { 'aria-hidden': 'true' },
                on: {
                  click: (event) => {
                    event.stopPropagation();
                    // The tile turns closed under the pointer: its own ×, at this one's place, waits until the pointer has left.
                    this.favPressed = { id: favorite.id, place: tile.getBoundingClientRect() };
                    if (tab.kind === 'agent') void api.invoke('agent:settle', { itemId: tab.id }).catch(this.actions.report);
                    else this.actions.closeItem(tab.id);
                  },
                },
              },
              icon('x', 9),
            )
          : null,
      );
      // A closed favorite is removed from its tile by a × at the same place as an open one's close button, a sibling of
      // the tile (a button cannot contain one). It waits while the pointer rests where a tab was closed from the tile
      // (`favPressed`), so a second press does not remove the favorite. The cell holds both and is what the grid places and animates.
      const cell = h(
        'div',
        { class: 'fav-cell', dataset: { id: favorite.id } },
        tile,
        live
          ? null
          : h(
              'button',
              {
                class: 'fav-remove',
                type: 'button',
                title: 'Remove from Favorites',
                attrs: { 'aria-label': `Remove ${name} from Favorites` },
                on: {
                  click: (event) => {
                    // From the keyboard (Enter or Space: a click with detail 0) focus stays in the row.
                    if (event.detail === 0) this.favRemovedByKey = { id: favorite.id, index };
                    this.hideFavoriteCard();
                    void api.invoke('favorite:remove', { id: favorite.id }).catch((err: unknown) => {
                      this.favRemovedByKey = null;
                      this.actions.report(err);
                    });
                  },
                },
              },
              icon('x', 9),
            ),
      );
      this.favoritesEl.appendChild(cell);
    });
    if (folds) {
      const fold = this.favoritesFoldTile();
      // The fold tile shows when one of the hidden favorites is open, and when it is in front.
      const hidden = favorites.slice(shown);
      fold.classList.toggle('live', hidden.some((favorite) => this.favoriteLive(favorite)));
      fold.classList.toggle('active', hidden.some((favorite) => this.favoriteInFront(favorite)));
      this.favoritesEl.appendChild(fold);
      // A favorite added behind the fold is acknowledged by a brief colour flash on the fold tile (none after a key).
      if (added && !this.favoritesOpen && !keyboardDriven()) fold.animate([{ backgroundColor: 'var(--active-pill)', color: 'var(--fg-strong)' }, {}], { duration: 700, easing: 'ease-out' });
    }
    flipTo(this.favoritesEl, '.fav-cell', (el) => el.dataset['id'] ?? null, previous);
    // The tile removed by the keyboard is gone: focus goes to the tile in its place (or the last one).
    const removed = this.favRemovedByKey;
    if (removed && !favorites.some((favorite) => favorite.id === removed.id)) {
      this.favRemovedByKey = null;
      const tiles = this.favoritesEl.querySelectorAll<HTMLElement>('.fav, .fav-more');
      tiles[Math.min(removed.index, tiles.length - 1)]?.focus();
    }
    this.sb.spaces.keepSliding();
    // Refresh the card of the tile under the pointer (a pane was added, the split rearranged).
    if (this.favCardFor) this.showFavoriteCard(this.favCardFor, true);
  }

  /** The last tile when there are more favorites than two rows hold: it unfolds the rest, or folds them again. */
  private favoritesFoldTile(): HTMLElement {
    const open = this.favoritesOpen;
    const says = open ? 'Show two rows of favorites' : 'Show every favorite';
    return h(
      'button',
      { class: `fav-more${open ? ' open' : ''}`, title: says, attrs: { 'aria-expanded': String(open), 'aria-label': says }, on: { click: () => this.setFavoritesOpen(!open) } },
      icon('chevron', 12),
    );
  }

  private setFavoritesOpen(open: boolean): void {
    this.favoritesOpen = open;
    void api.invoke('shell:set', { favoritesOpen: open }).catch(() => undefined);
    this.sb.render(this.store.state);
  }

  private favoriteGlyph(favicon: string | null, title: string, url: string): Node {
    if (favicon) {
      const img = h('img', { attrs: { alt: '' } });
      img.src = favicon;
      return img;
    }
    const host = displayHost(url).replace(/^www\./, '');
    const letter = (title.trim()[0] ?? host[0] ?? '?').toUpperCase();
    return h('span', { class: 'glyph' }, letter);
  }

  // ----- favorites that are a split or a folder ------------------------

  /** The open split a favorite is bound to, in the open space. */
  private liveSplitOf(favorite: Favorite): Split | undefined {
    return favorite.split ? this.store.activeSpace()?.splits.find((sp) => sp.favoriteId === favorite.id) : undefined;
  }

  private liveGroupOf(favorite: Favorite): TabGroup | undefined {
    return favorite.folder ? this.store.activeSpace()?.groups.find((g) => g.favoriteId === favorite.id) : undefined;
  }

  /** A page's tab at a bookmark or favorite (a bookmark holds pages only). */
  pageOf(home: Home): WebItem | undefined {
    const tab = this.tabOf(home);
    return tab?.kind === 'web' ? tab : undefined;
  }

  /** The open tab that belongs to a favorite or a bookmark, in the open space (shared/home.ts). */
  tabOf(home: Home): HomedItem | undefined {
    const snap = this.store.state.snapshot;
    if (this.homed?.snap !== snap) {
      // Every tile and every bookmark asks: the space's tabs are looked through once for a state.
      const tabs = new Map<string, HomedItem>();
      const space = this.store.activeSpace();
      for (const item of space ? this.store.itemsOf(space) : []) {
        if (!atHome(item)) continue;
        const id = item.favoriteId ?? (item.kind === 'web' ? item.bookmarkId : null);
        if (id && !tabs.has(id)) tabs.set(id, item);
      }
      this.homed = { snap, tabs };
    }
    return this.homed.tabs.get('favoriteId' in home ? home.favoriteId : home.bookmarkId);
  }
  private homed: { snap: AppStateSnapshot | null; tabs: ReadonlyMap<string, HomedItem> } | null = null;

  /** Whether the card of a split's or a folder's tile is up: it names their pages. */
  get cardUp(): boolean {
    return this.favCardFor !== null;
  }

  /** Whether what a favorite stands for is open now (a page: the tab that belongs to it). */
  private favoriteLive(favorite: Favorite): boolean {
    return Boolean(this.liveSplitOf(favorite) ?? this.liveGroupOf(favorite) ?? (favorite.split || favorite.folder ? undefined : this.tabOf({ favoriteId: favorite.id })));
  }

  /** Whether what a favorite stands for is in front. */
  private favoriteInFront(favorite: Favorite): boolean {
    const space = this.store.activeSpace();
    const split = this.liveSplitOf(favorite);
    if (split) return space?.layout?.splitId === split.id;
    const group = this.liveGroupOf(favorite);
    if (group) return space?.activeItemId != null && this.sb.drops.folderOf(space.activeItemId) === group.id;
    return !favorite.split && !favorite.folder && belongsTo(this.store.activeItem(), { favoriteId: favorite.id });
  }

  /** Tiles are redrawn at every change, so the card is driven from the grid, which stays. */
  private installFavoriteCard(): void {
    const tileAt = (event: Event): HTMLElement | null => (event.target as HTMLElement).closest<HTMLElement>('.fav[data-id]');
    this.favoritesEl.addEventListener('mouseover', (event) => {
      const id = tileAt(event)?.dataset['id'] ?? null;
      const favorite = id ? this.store.state.snapshot?.favorites.find((f) => f.id === id) : undefined;
      this.favHover = favorite?.id ?? null;
      if (!favorite || (!favorite.split && !favorite.folder) || this.sb.draggingFavorite) return this.hideFavoriteCard();
      if (this.favCardFor === favorite.id) return;
      if (this.favCardTimer) window.clearTimeout(this.favCardTimer);
      // The first card waits a moment, like a tooltip; moving between tiles it follows at once.
      this.favCardTimer = window.setTimeout(() => this.showFavoriteCard(favorite.id), this.favCard ? 0 : 350);
    });
    const away = (): void => {
      this.favHover = null;
      this.hideFavoriteCard();
    };
    this.favoritesEl.addEventListener('mouseleave', away);
    this.favoritesEl.addEventListener('dragstart', away);
  }

  /** What a favorite holds: a split as its panes in place, a folder as its tabs. The open one when open, else the saved one. */
  private showFavoriteCard(favoriteId: string, again = false): void {
    const favorite = this.store.state.snapshot?.favorites.find((f) => f.id === favoriteId);
    this.hideFavoriteCard();
    if (!favorite || (!favorite.split && !favorite.folder) || this.favHover !== favoriteId) return;
    const items = this.store.state.snapshot?.items ?? {};
    type Shown = { icon: Node; title: string };
    const ofItem = (itemId: string): Shown | null => {
      const item = items[itemId];
      return item ? { icon: itemIcon(item), title: itemTitle(item) } : null;
    };
    const ofSlot = (slot: SavedSlot): Shown => ({
      icon: slotIcon(slot, 13),
      title: slot.title || (slot.kind === 'web' ? displayHost(slot.url) : slot.kind === 'terminal' ? 'Terminal' : 'Board'),
    });
    const paneBox = (shown: Shown | null): HTMLElement => h('div', { class: 'fc-pane' }, h('span', { class: 'fc-ico' }, shown?.icon ?? icon('globe', 12)), h('span', { class: 'fc-label' }, shown?.title ?? ''));
    /** A split as tiles in their places, each pane labelled. */
    const diagram = <L>(root: Tree<L>, show: (leaf: L) => Shown | null): HTMLElement => {
      const box = h('div', { class: 'fav-card-split' });
      const build = (node: Tree<L>): HTMLElement => {
        if (node.kind === 'leaf') return paneBox(show(node.value));
        const part = h('div', { class: `fc-part ${node.direction}` }, build(node.a), build(node.b));
        (part.firstElementChild as HTMLElement).style.flex = `${node.ratio} 1 0`;
        (part.lastElementChild as HTMLElement).style.flex = `${1 - node.ratio} 1 0`;
        return part;
      };
      box.appendChild(build(root));
      return box;
    };
    const liveSplit = this.liveSplitOf(favorite);
    const liveGroup = this.liveGroupOf(favorite);
    const live = Boolean(liveSplit ?? liveGroup);
    let body: HTMLElement;
    let count: string;
    if (favorite.split) {
      body = liveSplit ? diagram(liveSplit.root, ofItem) : diagram(favorite.split.root, ofSlot);
      const n = liveSplit ? liveSplit.itemIds.length : leaves(favorite.split.root).length;
      count = `Split of ${n}`;
    } else {
      const space = this.store.activeSpace();
      const rows: Shown[] = [];
      if (liveGroup && space) {
        const seen = new Set<string>();
        for (const itemId of space.itemIds) {
          const split = space.splits.find((sp) => sp.itemIds.includes(itemId));
          if ((split ? space.groupOf[split.id] : space.groupOf[itemId]) !== liveGroup.id) continue;
          if (split) {
            if (seen.has(split.id)) continue;
            seen.add(split.id);
            rows.push({ icon: layoutGlyph(split.root, 14, 11), title: `${split.name} · ${split.itemIds.length} panes` });
          } else {
            const shown = ofItem(itemId);
            if (shown) rows.push(shown);
          }
        }
      } else {
        for (const member of favorite.folder!.members) rows.push(member.kind === 'tab' ? ofSlot(member.slot) : { icon: layoutGlyph(member.split.root, 14, 11), title: `${member.split.name} · ${leaves(member.split.root).length} panes` });
      }
      const MOST = 7;
      body = h('div', { class: 'fav-card-list' }, ...rows.slice(0, MOST).map((row) => h('div', { class: 'fc-row' }, h('span', { class: 'fc-ico' }, row.icon), h('span', { class: 'fc-label' }, row.title))));
      if (rows.length > MOST) body.appendChild(h('div', { class: 'fc-row more' }, `and ${rows.length - MOST} more`));
      count = `Folder of ${rows.length}`;
    }
    const card = h(
      'div',
      { class: 'fav-card', attrs: { role: 'tooltip' } },
      h('div', { class: 'fc-head' }, h('b', {}, favorite.title || (favorite.split ? 'Split' : 'Folder')), h('span', { class: 'fc-sub' }, `${count}${live ? ' · open' : ''}${favorite.spaceId === null ? ' · in every space' : ''}`)),
      body,
    );
    this.sb.el.appendChild(card);
    const side = this.sb.el.getBoundingClientRect();
    const grid = this.favoritesEl.getBoundingClientRect();
    card.style.top = `${Math.min(grid.bottom - side.top + 4, Math.max(8, side.height - card.offsetHeight - 8))}px`;
    if (!again && !keyboardDriven()) enter(card, 0, 4);
    this.favCard = card;
    this.favCardFor = favoriteId;
  }

  private hideFavoriteCard(): void {
    if (this.favCardTimer) window.clearTimeout(this.favCardTimer);
    this.favCardTimer = null;
    this.favCard?.remove();
    this.favCard = null;
    this.favCardFor = null;
  }
}
