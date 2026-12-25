// The spaces' strip at the top of the left sidebar: a disc per space with its sessions' state, the open one a pill
// with its name; renaming in place, the icon picker and the colour palette beside a disc, drops that move something
// to another space. The page under the strip slides from one space to the next when the pointer asked.

import { botChatOwners } from '../../shared/orca-bots.ts';
import type { Space } from '../../shared/ipc.ts';
import { waitList } from '../../shared/needs-you.ts';
import { sessionsOf } from '../../shared/term-panes.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { EASE_OUT, prefersReducedMotion } from '../lib/motion.ts';
import { hexColour, luminance, parseColour } from '../../shared/colour.ts';
import { colourPalette, paletteHasFocus, refocusPalette } from './colour-palette.ts';
import { iconPicker } from './icon-picker.ts';
import { spaceIconSvg, spaceMark } from '../lib/space-mark.ts';
import { ownGlyph, spaceIcon, type SpaceIconId, type SpaceMark } from '../../shared/space-icons.ts';
import type { Store, UiState } from '../store.ts';
import { leavePicture } from '../lib/picture.ts';
import { SwipeReader } from '../../shared/swipe.ts';
import type { Sidebar, SidebarActions, SidebarSide } from './sidebar.ts';

/** Slide duration between spaces when a pointer asked; a key never slides. */
const SLIDE_MS = 240;

/** How long a space disc shows that something was dropped on it. */
const LANDED_MS = 700;

/** The favorites that belong to the open space and switch with it; tiles kept in every space stay. */
const OWN_TILES = '.fav-cell:not(:has(> .fav.every)), .fav-more, .fav-empty';

export class SpaceStrip {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;
  private readonly side: SidebarSide;
  fleetEl: HTMLElement;
  spacesEl: HTMLElement;
  /** The content area under the strip: it changes with the open space, and the stage clips its slide. */
  stageEl: HTMLElement;
  private pageEl: HTMLElement;
  /** The page of the space being left, sliding out. */
  private ghost: HTMLElement | null = null;
  /** When the pointer last asked for another space (a disc, a swipe, a drop on a disc). */
  private slideAsked = 0;
  /** The slide in progress: its start time and how far (px, signed) the new page came from. */
  private sliding: { start: number; shift: number } | null = null;
  private readonly swipe = new SwipeReader();
  private landed: { spaceId: string; at: number } | null = null;
  private stripKey = '';
  /** The empty disc after the last space, which adds one. */
  private addSpaceBtn: HTMLButtonElement;
  private colourPop: HTMLElement | null = null;
  /** A space's icon picker, next to its row, and where focus returns when it closes. */
  private iconPop: HTMLElement | null = null;
  private iconFrom: { spaceId: string; field: HTMLInputElement | null; back: HTMLElement | null } | null = null;
  /** Lets the open rename field hear the icon picker's choice (it survives the strip's redraws). */
  private editorSync: ((space: Space) => void) | null = null;
  editingSpace: string | null = null;

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
    this.side = sb.side;
    // The strip: spaces are discs in one row at the top of the sidebar, each with its sessions' state as a mark; the open
    // one is a pill with its name. An empty disc after the last one adds a space.
    this.addSpaceBtn = h(
      'button',
      {
        class: 'space-add add',
        title: 'New space',
        on: {
          click: (event) => void api.invoke('space:create', event.shiftKey ? { private: true } : {}).catch(this.actions.report),
          // A private space is offered in the context menu, not only behind ⇧.
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('space:add-menu', { x: event.clientX, y: event.clientY }).catch(this.actions.report);
          },
        },
      },
      icon('plus', 11),
    );
    this.spacesEl = h('div', { class: 'spaces' });
    this.fleetEl = h('div', { class: 'fleet', attrs: { role: 'group', 'aria-label': 'Spaces' } }, this.spacesEl, this.addSpaceBtn);
    // More discs than fit: the strip scrolls sideways (a vertical-only wheel scrolls it too).
    this.spacesEl.addEventListener('scroll', () => this.settleStrip(false), { passive: true });
    this.spacesEl.addEventListener(
      'wheel',
      (event) => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) this.spacesEl.scrollLeft += event.deltaY;
      },
      { passive: true },
    );
    new ResizeObserver(() => this.settleStrip(true)).observe(this.spacesEl);
    // Everything under the strip belongs to the open space: its favorites, tabs and bookmarks.
    this.pageEl = h('div', { class: 'space-page' }, this.sb.favorites.favoritesEl, this.sb.openEl);
    this.stageEl = h('div', { class: 'space-stage' }, this.pageEl);
  }

  // ----- from one space to the next: the slide and the swipe ---------

  /**
   * How far (px, signed) the page of space `to` slides in: from the right when it comes after the previous one, from the
   * left when before. 0 when nothing moves: the pointer did not ask on the strip (a key, a menu, another window did),
   * Reduce Motion is on, or the sidebar is not on screen.
   */
  slideFor(spaces: Space[], from: string, to: string): number {
    const asked = performance.now() - this.slideAsked < 800;
    this.slideAsked = 0;
    if (!asked || prefersReducedMotion() || !this.store.state.sidebarVisible) return 0;
    const a = spaces.findIndex((s) => s.id === from);
    const b = spaces.findIndex((s) => s.id === to);
    return a === -1 || b === -1 ? 0 : (b > a ? 1 : -1) * this.stageEl.clientWidth;
  }

  /** Before the page is drawn for another space, its current content stays behind as a copy that slides out. */
  leaveGhost(): void {
    this.dropGhost();
    this.ghost = leavePicture(this.pageEl, this.stageEl, {
      className: 'space-ghost',
      scrolled: '.list',
      // The tiles kept in every space do not leave: the real ones sit where these were.
      prepare: (copy) => copy.querySelectorAll<HTMLElement>('.fav.every').forEach((tile) => (tile.style.visibility = 'hidden')),
    });
  }

  private dropGhost(): void {
    this.ghost?.remove();
    this.ghost = null;
  }

  /** Ends a slide at once: the copy goes, and what was sliding in is in place. */
  stopSlide(): void {
    this.sliding = null;
    this.dropGhost();
    for (const animation of this.sb.openEl.getAnimations()) animation.cancel();
  }

  /** The new page comes in from `shift` px while the old one leaves the other way; the tiles kept in every space do not move. */
  slideIn(shift: number): void {
    const start = performance.now();
    this.sliding = { start, shift };
    const ghost = this.ghost;
    if (ghost) {
      const leaving = ghost.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${-shift}px)` }], { duration: SLIDE_MS, easing: EASE_OUT, fill: 'forwards' });
      const done = (): void => {
        if (this.ghost === ghost) this.dropGhost();
      };
      leaving.finished.then(done, done);
    }
    for (const el of [...this.sb.favorites.favoritesEl.querySelectorAll<HTMLElement>(OWN_TILES), this.sb.openEl]) this.slidePart(el, shift, 0);
    window.setTimeout(() => {
      if (this.sliding?.start === start) this.sliding = null;
    }, SLIDE_MS);
  }

  private slidePart(el: HTMLElement, shift: number, elapsed: number): void {
    el.animate([{ transform: `translateX(${shift}px)` }, { transform: 'translateX(0)' }], { duration: SLIDE_MS, easing: EASE_OUT }).currentTime = elapsed;
  }

  /** Tiles redrawn while their space slides in join the slide where it is. */
  keepSliding(): void {
    const slide = this.sliding;
    if (!slide) return;
    const elapsed = performance.now() - slide.start;
    if (elapsed >= SLIDE_MS) this.sliding = null;
    else for (const el of this.sb.favorites.favoritesEl.querySelectorAll<HTMLElement>(OWN_TILES)) this.slidePart(el, slide.shift, elapsed);
  }

  onWheel(event: WheelEvent): void {
    // A pinch is not a swipe; a strip with more discs than fit scrolls itself; a field scrolls its text.
    if (event.ctrlKey) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, .space-colour, .sip')) return;
    if (target.closest('.spaces') && this.spacesEl.scrollWidth > this.spacesEl.clientWidth + 1) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.sb.el.clientWidth : 1;
    const step = this.swipe.feed(event.deltaX * unit, event.deltaY * unit, event.timeStamp);
    if (step === 0) return;
    const snap = this.store.state.snapshot;
    // As Next Space goes: past the spaces other windows show (going there would bring that window forward).
    const free = snap?.spaces.filter((s) => s.id === snap.activeSpaceId || !snap.elsewhere?.includes(s.id)) ?? [];
    const next = free[free.findIndex((s) => s.id === snap?.activeSpaceId) + step];
    if (next) this.goToSpace(next.id);
    // Nothing further that way: the page gives a little and springs back.
    else if (!prefersReducedMotion()) this.pageEl.animate([{ transform: `translateX(${-step * 14}px)` }, { transform: 'translateX(0)' }], { duration: SLIDE_MS, easing: EASE_OUT });
  }

  // ----- spaces: the strip -----------------------------------------

  /** What needs the user changed: redraw the spaces' marks (left sidebar). */
  waitsChanged(): void {
    if (this.side !== 'right' && !this.editingSpace) this.renderSpaces(this.store.state);
  }

  renderSpaces(state: UiState): void {
    const snap = state.snapshot;
    const strip = this.spacesEl;
    // A rename in progress keeps its fields through a redraw: redrawn, they would lose what was typed.
    let keep = this.editingSpace ? strip.querySelector<HTMLElement>(`.space.editing[data-id="${CSS.escape(this.editingSpace)}"]`) : null;
    if (keep && !snap?.spaces.some((space) => space.id === this.editingSpace)) {
      keep = null;
      this.editingSpace = null;
    }
    // So does the focused disc.
    const focused = keep === null && strip.contains(document.activeElement) ? ((document.activeElement as HTMLElement).closest<HTMLElement>('.space')?.dataset['id'] ?? null) : null;
    for (const el of [...strip.children]) if (el !== keep) el.remove();
    if (!snap) return;
    let passed = false;
    for (const space of snap.spaces) {
      if (keep && space.id === this.editingSpace) {
        passed = true;
        this.editorSync?.(space);
        continue;
      }
      const disc = this.spaceDisc(space, space.id === snap.activeSpaceId, snap.spaces, this.spaceNote(space, state));
      if (keep && !passed) strip.insertBefore(disc, keep);
      else strip.appendChild(disc);
    }
    if (focused) strip.querySelector<HTMLElement>(`.space[data-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    // The disc something was dropped on flashes briefly (colour only).
    const landed = this.landed;
    const since = landed ? performance.now() - landed.at : LANDED_MS;
    if (landed && since < LANDED_MS) {
      const glyph = strip.querySelector<HTMLElement>(`.space[data-id="${CSS.escape(landed.spaceId)}"] .space-glyph`);
      if (glyph) glyph.animate([{ boxShadow: '0 0 0 3px var(--accent-ring)' }, { boxShadow: '0 0 0 3px transparent' }], { duration: LANDED_MS, easing: 'ease-out' }).currentTime = since;
    } else this.landed = null;
    // Keep the open space's pill in view when there are more discs than fit.
    const key = `${snap.activeSpaceId} ${snap.spaces.length}`;
    this.settleStrip(key !== this.stripKey);
    this.stripKey = key;
    if (this.colourPop && !snap.spaces.some((space) => space.id === this.colourPop?.dataset['space'])) this.hideSpaceColour();
    if (this.iconFrom && !snap.spaces.some((space) => space.id === this.iconFrom?.spaceId)) this.hideSpaceIcon(false);
  }

  /** Scrolls the open space's pill into view (with a neighbour on either side) and shows on which sides the strip continues. */
  private settleStrip(reveal: boolean): void {
    const strip = this.spacesEl;
    const pill = strip.querySelector<HTMLElement>('.space.active');
    if (reveal && pill && strip.scrollWidth > strip.clientWidth + 1) {
      const left = pill.offsetLeft - 34;
      const right = pill.offsetLeft + pill.offsetWidth + 34;
      if (left < strip.scrollLeft) strip.scrollLeft = Math.max(0, left);
      else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth;
    }
    strip.classList.toggle('more-left', strip.scrollLeft > 1);
    strip.classList.toggle('more-right', strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1);
  }

  /**
   * The most urgent state in a space: something waits for the user (its conversations that need an action, Orca bots whose chat
   * is in it, a terminal marked for attention, or an off-screen page with a question), else sessions at work.
   */
  private spaceNote(space: Space, state: UiState): { waiting: number; working: number; asking: number } {
    let waiting = 0;
    let working = 0;
    let asking = 0;
    // The same list as the right sidebar's count (shared/needs-you.ts `waitList`), so both count the same things.
    const held = this.actions.waitingConversations?.() ?? new Set<string>();
    const bots = waitList([], new Set(), state.orcaBots, Date.now()).bots;
    const owners = bots.length > 0 ? botChatOwners(state.orcaBots) : new Map<string, string>();
    const botsHere = new Set<string>();
    for (const itemId of space.itemIds) {
      const item = state.snapshot?.items[itemId];
      if (item?.kind === 'web' && state.asking.includes(item.id)) asking += 1;
      if (item?.kind === 'agent') {
        // A conversation: it asks or has answered, or it works.
        const thread = state.threads.find((t) => t.id === item.threadId);
        // A snoozed conversation does not count as waiting or working until it wakes.
        if (thread && thread.snooze !== null && thread.snooze > Date.now()) continue;
        const owner = owners.get(item.threadId);
        if (owner !== undefined) botsHere.add(owner);
        if (held.has(item.threadId)) waiting += 1;
        else if (thread && (thread.status === 'working' || thread.status === 'starting')) working += 1;
      }
      if (item?.kind !== 'terminal') continue;
      // A terminal is in no such list: each of its shells that finished or waits out of view is counted here.
      for (const sessionId of sessionsOf(item)) {
        const session = state.sessions.find((s) => s.id === sessionId);
        if (!session || session.status === 'exited') continue;
        if (state.attention.includes(session.id)) waiting += 1;
        else if (session.agent ? session.agent.phase === 'thinking' || session.agent.phase === 'tool' : session.status === 'running') working += 1;
      }
    }
    // A waiting bot counts once in each space that holds one of its chats, by what it waits on.
    for (const { bot, now } of bots) if (botsHere.has(bot.id)) waiting += now.waits;
    return { waiting: waiting + asking, working, asking };
  }

  /** A space change the pointer asked for (a disc, a swipe, a drop on a disc): the sidebar may slide to it. */
  private goToSpace(spaceId: string): void {
    this.slideAsked = performance.now();
    void api.invoke('space:activate', { spaceId }).catch(this.actions.report);
  }

  /** Moves what is being dragged to `spaceId`. Tabs take the view along (the sidebar slides after them); library entries move and the view stays. */
  private dropOnSpace(spaceId: string): void {
    const { dragging: itemId, draggingSplit: splitId, draggingGroup: groupId, draggingFavorite: favoriteId, draggingBookmark: bookmarkId, draggingFolder: folder } = this.sb;
    this.sb.drops.cancelDrag();
    this.actions.dragItem(null);
    if (itemId || splitId || groupId) this.slideAsked = performance.now();
    else this.landed = { spaceId, at: performance.now() };
    if (itemId) this.actions.moveItemToSpace(itemId, spaceId);
    else if (splitId) void api.invoke('split:move-space', { splitId, spaceId }).catch(this.actions.report);
    else if (groupId) void api.invoke('group:move-space', { groupId, spaceId }).catch(this.actions.report);
    else if (favoriteId) void api.invoke('favorite:space', { id: favoriteId, spaceId }).catch(this.actions.report);
    else if (bookmarkId) void api.invoke('bookmark:space', { id: bookmarkId, spaceId }).catch(this.actions.report);
    else if (folder !== null) void api.invoke('bookmark:folder-space', { folder, spaceId }).catch(this.actions.report);
  }

  /** One space in the strip: a disc, or for the open one the pill with its name. */
  private spaceDisc(space: Space, active: boolean, spaces: Space[], note: { waiting: number; working: number; asking: number }): HTMLElement {
    if (this.editingSpace === space.id) return this.spaceEditor(space, active);
    const mark = spaceMark(space, active ? 12 : 13);
    // The open space's disc shows its colour, and a click on it opens the palette (a closed one's disc opens the space).
    const glyph = active
      ? h(
          'button',
          {
            class: 'space-glyph',
            title: `Colour of ${space.name}…`,
            attrs: { tabindex: '-1', 'aria-label': `Colour of ${space.name}…` },
            on: {
              click: (event) => {
                event.stopPropagation();
                // The second click of a double-click on a disc that just became this pill does not open the palette.
                if (event.detail > 1) return;
                if (this.colourPop?.dataset['space'] === space.id) this.hideSpaceColour();
                else this.showSpaceColour(space.id);
              },
              dblclick: (event) => event.stopPropagation(),
            },
          },
          mark,
        )
      : h('span', { class: 'space-glyph' }, mark);
    // A space with its own colour shows it; the mark on it is white or ink, whichever contrasts more.
    const colour = hexColour(space.colour);
    if (colour) {
      glyph.style.setProperty('--space-colour', colour);
      glyph.style.setProperty('--space-ink', luminance(parseColour(colour)) > 0.3 ? '#1c2230' : '#ffffff');
    }
    // Session states use the rows' marks on the disc: amber for a session that waits, the pulse for one at work. The words
    // are in the tooltip and the disc's accessible name.
    const sessions = note.waiting - note.asking;
    const waits = [
      sessions > 0 ? `${sessions} ${sessions === 1 ? 'session waits' : 'sessions wait'} for you` : '',
      note.asking > 0 ? `${note.asking} ${note.asking === 1 ? 'tab asks' : 'tabs ask'} you something` : '',
    ].filter(Boolean);
    const noteTitle = waits.length > 0 ? waits.join(', ') : note.working > 0 ? `${note.working} ${note.working === 1 ? 'session is' : 'sessions are'} running` : '';
    const holds = `${space.itemIds.length} ${space.itemIds.length === 1 ? 'tab' : 'tabs'}`;
    // Another window shows it: a press brings that window forward. Its disc has a ring.
    const elsewhere = !active && (this.store.state.snapshot?.elsewhere?.includes(space.id) ?? false);
    const says = [space.name, space.private ? 'private: nothing is saved' : '', elsewhere ? 'open in another window' : '', noteTitle, active ? (space.projectRoot ?? '') : holds, active ? 'double-click to rename' : ''].filter(Boolean).join(' · ');
    const el: HTMLElement = h(
      'div',
      {
        class: `space${active ? ' active' : ''}${space.private ? ' private' : ''}${elsewhere ? ' in-window' : ''}${note.waiting > 0 ? ' st-waiting' : note.working > 0 ? ' st-running' : ''}`,
        dataset: { id: space.id },
        title: says,
        attrs: { draggable: 'true', role: 'button', tabindex: '0', 'aria-label': `Space ${space.name}${space.private ? ', private' : ''}${elsewhere ? ', open in another window' : ''}${noteTitle ? `, ${noteTitle}` : ''}`, ...(active ? { 'aria-current': 'true' } : {}) },
        on: {
          dragstart: (event) => {
            this.sb.draggingSpace = space.id;
            event.dataTransfer?.setData('text/plain', space.name);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
            el.classList.add('dragging');
          },
          dragend: () => {
            this.sb.draggingSpace = null;
            el.classList.remove('dragging');
            for (const other of this.spacesEl.querySelectorAll('.space')) other.classList.remove('drop-target', 'drop-before', 'drop-after');
          },
          dragover: (event) => {
            if (this.sb.draggingSpace) {
              if (this.sb.draggingSpace === space.id) return;
              event.preventDefault();
              const rect = el.getBoundingClientRect();
              const after = event.clientX > rect.left + rect.width / 2;
              el.classList.toggle('drop-before', !after);
              el.classList.toggle('drop-after', after);
            } else if (!active && this.sb.drops.carries()) {
              event.preventDefault();
              el.classList.add('drop-target');
            }
          },
          dragleave: () => el.classList.remove('drop-target', 'drop-before', 'drop-after'),
          drop: (event) => {
            el.classList.remove('drop-target', 'drop-before', 'drop-after');
            if (this.sb.draggingSpace) {
              if (this.sb.draggingSpace === space.id) return;
              event.preventDefault();
              event.stopPropagation();
              const all = this.store.state.snapshot?.spaces ?? [];
              const rect = el.getBoundingClientRect();
              const after = event.clientX > rect.left + rect.width / 2;
              const from = all.findIndex((s) => s.id === this.sb.draggingSpace);
              let to = all.findIndex((s) => s.id === space.id) + (after ? 1 : 0);
              if (from !== -1 && from < to) to -= 1;
              void api.invoke('space:move', { spaceId: this.sb.draggingSpace, toIndex: to }).catch(this.actions.report);
            } else if (!active && this.sb.drops.carries()) {
              event.preventDefault();
              event.stopPropagation();
              this.dropOnSpace(space.id);
            }
          },
          click: () => {
            if (!active) this.goToSpace(space.id);
          },
          keydown: (event) => {
            if (event.target !== el) return;
            // Left and Right walk the strip.
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
              const discs = [...this.spacesEl.querySelectorAll<HTMLElement>(':scope > .space')];
              const next = discs[discs.indexOf(el) + (event.key === 'ArrowRight' ? 1 : -1)];
              if (next) {
                event.preventDefault();
                next.focus();
              }
              return;
            }
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            // By key: switches at once, without motion.
            if (!active) void api.invoke('space:activate', { spaceId: space.id }).catch(this.actions.report);
          },
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('space:context-menu', { spaceId: space.id, x: event.clientX, y: event.clientY }).catch(this.actions.report);
          },
          dblclick: () => {
            this.editingSpace = space.id;
            this.sb.render(this.store.state);
          },
        },
      },
      h('span', { class: 'disc' }, glyph, noteTitle ? h('span', { class: `dot ${note.waiting > 0 ? 'attention' : 'running'}`, title: noteTitle }) : null),
      // The pill is as wide as the longest name needs, whichever space is open, so the discs after it keep their places
      // from one space to the next.
      active
        ? h(
            'span',
            { class: 'label' },
            h('span', { class: 'name' }, space.name),
            ...spaces.filter((other) => other.id !== space.id).map((other) => h('span', { class: 'fit', attrs: { 'aria-hidden': 'true' } }, other.name)),
          )
        : null,
    );
    return el;
  }

  /**
   * A space's name and icon as two fields in its place in the strip. The icon field shows a built-in icon the space uses
   * (Backspace removes it); a press on it opens the icon picker, and what is typed into it becomes the space's own glyph.
   */
  private spaceEditor(space: Space, active: boolean): HTMLElement {
    const glyphInput = h('input', { class: 'glyph', value: space.glyph ?? '', placeholder: '☺', title: 'Icon: an emoji or up to two characters, or press for the icons', spellcheck: false, attrs: { 'aria-label': 'Icon', autocomplete: 'off', name: 'space-icon' } });
    const input = h('input', { class: 'name', value: space.name, spellcheck: false, attrs: { 'aria-label': 'Name of the space', autocomplete: 'off', name: 'space-name' } });
    const worn = h('span', { class: 'space-mark-worn', attrs: { 'aria-hidden': 'true' } });
    const field = h('span', { class: 'space-mark-field' }, worn, glyphInput);
    // The icon the field shows (null: none), and the icon as main last reported it: a change from the picker is shown here.
    let iconId: SpaceIconId | null = space.icon;
    let said = `${space.icon} ${space.glyph}`;
    const showIcon = (): void => {
      const on = iconId !== null && glyphInput.value === '';
      worn.replaceChildren(...(on && iconId ? [spaceIconSvg(iconId, 14)] : []));
      glyphInput.placeholder = on ? '' : '☺';
      // A screen reader hears the icon the field shows, as it hears typed characters.
      glyphInput.setAttribute('aria-label', on && iconId ? `Icon: ${spaceIcon(iconId)?.name ?? ''}` : 'Icon');
    };
    showIcon();
    this.editorSync = (now) => {
      if (now.id !== space.id || `${now.icon} ${now.glyph}` === said) return;
      said = `${now.icon} ${now.glyph}`;
      iconId = now.icon;
      glyphInput.value = now.glyph ?? '';
      showIcon();
    };
    let done = false;
    const finish = (commit: boolean) => {
      if (done || this.editingSpace !== space.id) return;
      done = true;
      this.editingSpace = null;
      this.editorSync = null;
      if (this.iconFrom?.field === glyphInput) this.hideSpaceIcon(false);
      const now = this.store.state.snapshot?.spaces.find((s) => s.id === space.id) ?? space;
      const name = input.value.trim() || now.name;
      const typed = ownGlyph(glyphInput.value);
      const mark: SpaceMark = typed ? { glyph: typed } : iconId ? { icon: iconId } : null;
      const markChanged = (mark && 'icon' in mark ? mark.icon : null) !== now.icon || (mark && 'glyph' in mark ? mark.glyph : null) !== now.glyph;
      const nameChanged = name !== now.name;
      if (commit && nameChanged) void api.invoke('space:rename', { spaceId: space.id, name }).catch(this.actions.report);
      if (commit && markChanged) void api.invoke('space:icon', { spaceId: space.id, icon: mark && 'icon' in mark ? mark.icon : null, glyph: mark && 'glyph' in mark ? mark.glyph : null }).catch(this.actions.report);
      if (!commit || (!nameChanged && !markChanged)) this.sb.render(this.store.state);
    };
    for (const one of [glyphInput, input]) {
      one.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        if (event.key === 'Enter') finish(true);
        if (event.key === 'Escape') {
          // The icon picker closes first; the next Escape cancels the rename.
          if (this.iconFrom?.field === glyphInput) {
            event.stopPropagation();
            this.hideSpaceIcon(true);
          } else finish(false);
        }
      });
      one.addEventListener('blur', () => {
        // Moving between the two fields, or into the picker beside them, does not end the rename.
        requestAnimationFrame(() => {
          const now = document.activeElement;
          if (now !== glyphInput && now !== input && !(now instanceof Node && this.iconPop?.contains(now))) finish(true);
        });
      });
    }
    glyphInput.addEventListener('keydown', (event) => {
      // An icon in the field is removed like a character.
      if ((event.key === 'Backspace' || event.key === 'Delete') && glyphInput.value === '' && iconId !== null) {
        event.preventDefault();
        iconId = null;
        showIcon();
      }
      // From the field into the picker beside it.
      if (event.key === 'ArrowDown' && this.iconFrom?.field === glyphInput) {
        event.preventDefault();
        this.iconFocus?.();
      }
    });
    // Typing chooses a custom glyph: the picker closes, and the icon in the field gives way to what is typed.
    glyphInput.addEventListener('input', () => {
      if (this.iconFrom?.field === glyphInput) this.hideSpaceIcon(false);
      showIcon();
    });
    // A pointer press on the field (not focus arriving by keyboard) opens the picker; another press closes it.
    glyphInput.addEventListener('click', () => {
      if (this.iconFrom?.field === glyphInput) this.hideSpaceIcon(false);
      else this.showSpaceIcon(space.id, glyphInput);
    });
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
    return h('div', { class: `space editing${active ? ' active' : ''}`, dataset: { id: space.id } }, field, input);
  }

  // ----- a space's icon -----------------------------------------------------------

  /** Focuses the icon in use (or the first) while the picker is open. */
  private iconFocus: (() => void) | null = null;

  /**
   * The icon picker for one space, next to its row (from its menu's Icon..., or a press on the rename's icon field). From
   * the menu, focus goes into the picker and returns where it was when it closes; from the field, focus stays in the
   * field, which then takes a custom glyph.
   */
  showSpaceIcon(spaceId: string, field: HTMLInputElement | null = null): void {
    const back = field ?? (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
    this.hideSpaceIcon(false);
    this.hideSpaceColour();
    const space = this.store.state.snapshot?.spaces.find((s) => s.id === spaceId);
    if (!space) return;
    // The sidebar stays shown while the picker is open, even when it was folded or only peeking.
    this.actions.hold('icon');
    const picker = iconPicker({
      space,
      own: field === null,
      onPick: (mark, done) => {
        void api.invoke('space:icon', { spaceId, icon: mark && 'icon' in mark ? mark.icon : null, glyph: mark && 'glyph' in mark ? mark.glyph : null }).catch(this.actions.report);
        if (done) this.hideSpaceIcon(true);
      },
    });
    const pop = h('div', { class: 'sip', dataset: { space: spaceId }, attrs: { role: 'dialog', 'aria-label': `Icon of ${space.name}` } }, picker.el);
    pop.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.stopPropagation();
      this.hideSpaceIcon(true);
    });
    // Focus leaving the picker for anywhere but its field closes it.
    pop.addEventListener('focusout', (event) => {
      const to = event.relatedTarget;
      if (this.iconPop !== pop || !(to instanceof Node) || pop.contains(to) || to === field) return;
      this.hideSpaceIcon(false);
    });
    // Opened from the field, a press on a tile keeps focus in the field.
    if (field) pop.addEventListener('mousedown', (event) => event.preventDefault());
    this.iconPop = pop;
    this.iconFrom = { spaceId, field, back };
    this.iconFocus = picker.focusChoice;
    this.sb.el.appendChild(pop);
    // Under the space's row when there is room, else above it.
    this.whenLaidOut(() => {
      const row = this.spacesEl.querySelector<HTMLElement>(`.space[data-id="${CSS.escape(spaceId)}"]`);
      const side = this.sb.el.getBoundingClientRect();
      const anchor = row?.getBoundingClientRect() ?? side;
      const height = pop.offsetHeight;
      const below = anchor.bottom + 6 + height <= side.bottom - 8;
      pop.style.top = `${Math.max(8, below ? anchor.bottom + 6 - side.top : anchor.top - 6 - height - side.top)}px`;
      if (!field && pop.isConnected) picker.focusChoice();
    });
    window.setTimeout(() => document.addEventListener('pointerdown', this.onIconOutside, true), 0);
  }

  /** `refocus`: focus returns to where it was before the picker opened (after a choice or Escape). */
  hideSpaceIcon(refocus: boolean): void {
    const pop = this.iconPop;
    const from = this.iconFrom;
    if (!pop || !from) return;
    this.iconPop = null;
    this.iconFrom = null;
    this.iconFocus = null;
    document.removeEventListener('pointerdown', this.onIconOutside, true);
    pop.remove();
    this.actions.release('icon');
    if (!refocus) return;
    // Strip discs are recreated at every change: focus the one drawn now.
    const disc = from.back?.closest<HTMLElement>('.space[data-id]')?.dataset['id'];
    const target = from.back?.isConnected ? from.back : disc ? this.spacesEl.querySelector<HTMLElement>(`.space[data-id="${CSS.escape(disc)}"]`) : null;
    target?.focus({ preventScroll: true });
  }

  private onIconOutside = (event: PointerEvent): void => {
    const target = event.target as Node;
    // The field that opened the picker closes it with its own press.
    if (this.iconFrom?.field?.contains(target)) return;
    if (this.iconPop && !this.iconPop.contains(target)) this.hideSpaceIcon(false);
  };

  // ----- a space's own colour ---------------------------------------------------------

  /**
   * Runs `place` once the sidebar is laid out: at once if it is, else on the first frame it is. A folded sidebar asked to
   * show a popover (a space's colour, its icons) appears a few frames later (its glide waits for the pages' pictures):
   * measured before that, the popover would sit at the sidebar's top, over the spaces.
   */
  private whenLaidOut(place: () => void, tries = 90): void {
    if (this.sb.el.getClientRects().length > 0 && this.sb.el.getBoundingClientRect().width > 0) return place();
    if (tries > 0) requestAnimationFrame(() => this.whenLaidOut(place, tries - 1));
  }

  /** The colour palette for one space, next to its row (from its menu's Colour...). */
  showSpaceColour(spaceId: string): void {
    this.hideSpaceColour();
    this.hideSpaceIcon(false);
    const space = this.store.state.snapshot?.spaces.find((s) => s.id === spaceId);
    if (!space) return;
    // The sidebar stays shown while the palette is open, even when it was folded or only peeking: the system colour
    // picker is a separate window, and the pointer leaves for it.
    this.actions.hold('colour');
    const close = h('button', { class: 'iconbtn sm', title: 'Close', on: { click: () => this.hideSpaceColour() } }, icon('x', 12));
    const pop = h(
      'div',
      { class: 'space-colour', dataset: { space: spaceId }, attrs: { role: 'dialog', 'aria-label': `Colour of ${space.name}` } },
      h('div', { class: 'head' }, h('b', {}, `Colour of ${space.name}`), close),
    );
    const draw = (value: string | null): void => {
      pop.querySelector('.colour-palette')?.remove();
      pop.appendChild(
        colourPalette({
          value,
          onPick: (colour) => {
            const hadFocus = paletteHasFocus();
            void api.invoke('space:colour', { spaceId, colour }).catch(this.actions.report);
            draw(colour);
            refocusPalette(pop, hadFocus);
          },
        }),
      );
    };
    draw(space.colour);
    pop.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      this.hideSpaceColour();
    });
    this.colourPop = pop;
    this.sb.el.appendChild(pop);
    // Under the space's row when there is room, else above it.
    this.whenLaidOut(() => {
      const row = this.spacesEl.querySelector<HTMLElement>(`.space[data-id="${spaceId}"]`);
      const side = this.sb.el.getBoundingClientRect();
      const anchor = row?.getBoundingClientRect() ?? side;
      const height = pop.getBoundingClientRect().height;
      const below = anchor.bottom + 6 + height <= side.bottom - 8;
      pop.style.top = `${Math.max(8, below ? anchor.bottom + 6 - side.top : anchor.top - 6 - height - side.top)}px`;
      // Focused once possible: an element of a sidebar not yet laid out cannot take focus, and Escape would go nowhere.
      if (pop.isConnected) close.focus();
    });
    window.setTimeout(() => document.addEventListener('pointerdown', this.onColourOutside, true), 0);
  }

  hideSpaceColour(): void {
    if (!this.colourPop) return;
    document.removeEventListener('pointerdown', this.onColourOutside, true);
    this.colourPop.remove();
    this.colourPop = null;
    this.actions.release('colour');
  }

  private onColourOutside = (event: PointerEvent): void => {
    const target = event.target as HTMLElement;
    // The disc that opened it closes it with its own click.
    if (target.closest?.(`.space[data-id="${this.colourPop?.dataset['space'] ?? ''}"] button.space-glyph`)) return;
    if (this.colourPop && !this.colourPop.contains(target)) this.hideSpaceColour();
  };
}
