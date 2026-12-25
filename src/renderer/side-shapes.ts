// The two sidebars' shapes in the window: pinned (a column of its own beside the stage), hidden, or peeking (out over
// the stage as a sheet in a window of its own, main/sheet-window.ts, the page laid out as hidden). Both sides are one
// machine: they differ in their fields of the store, in the names the stylesheet has for them, and in the window
// buttons, which stand over the left one. Main keeps the shape over a quit (this page's own storage is cleared then) and
// passes it with the page's first script, so the first frame has it.
//
// In a window too narrow for them (shared/window-size.ts) sidebars fold by themselves and come back with the room: the
// user's choice stays what it was. Asked for there, a sidebar comes out as its sheet over the page and stays until it is
// asked away, something else is pressed, or the pointer has been on it and leaves.

import type { ShellLayout } from '../shared/ipc.ts';
import { SIDEBAR_EASE, sidebarMotion, sidebarShape, type SidebarShape } from '../shared/sidebar-motion.ts';
import { sidesWithRoom, STAGE_LEAST } from '../shared/window-size.ts';
import { api } from './lib/api.ts';
import { keyboardDriven } from './lib/input.ts';
import { prefersReducedMotion } from './lib/motion.ts';
import { IS_MAC } from './lib/platform.ts';
import type { Stage } from './components/stage.ts';
import type { Store, UiState } from './store.ts';

export type Side = 'left' | 'right';
const SIDES: readonly Side[] = ['left', 'right'];

const NAMES = {
  left: { visible: 'sidebarVisible', peek: 'sidebarPeek', saved: 'sidebar', motion: 'side', time: '--side-ms', hidden: 'sidebar-hidden', moving: 'side-moving' },
  right: { visible: 'projectsVisible', peek: 'projectsPeek', saved: 'projects', motion: 'sideR', time: '--side-r-ms', hidden: 'projects-hidden', moving: 'projects-moving' },
} as const;

interface SideState {
  /** The shape the window shows now (the store may already hold the next). The first frame has the saved one. */
  shown: SidebarShape;
  /** Forces the next change to be at once (a key, a menu command) or animated (the pointer); null: by the last input. */
  instant: boolean | null;
  /** The shape as main has it: the user's choice, in a window with room. */
  saved: ShellLayout['sidebar'];
  /**
   * Wanted, and folded because the window has no room for it: the width the window needs to have it back, which is the one
   * it had it at. (The tabs folded by hand in a narrow window do not bring the projects in their place.) Null otherwise.
   */
  crowded: number | null;
  /** Its sheet comes because it was asked for, not because the pointer is at the edge: it stays (main/sheet-window.ts). */
  called: boolean;
  /**
   * Reasons a folded sidebar is out for now (a page's question, a space's colour palette). It stays whatever the pointer
   * does, and folds again when the last reason ends. A sidebar the user unfolded is not held.
   */
  readonly holds: Set<string>;
  movingTimer: number;
}

interface Host {
  store: Store;
  stage: Stage;
  /** A pinned sidebar is laid out again: its list's mark takes its place. */
  placeMark: (side: Side) => void;
  /** A sidebar's width (the user's), in the page's px. */
  width: (side: Side) => number;
  /**
   * The peeks' sheets: whether one is out or coming, and how it comes (`stays`: until it is asked away) and goes; main
   * makes one ready while its side is folded (`folded`).
   */
  sheets: { out: Record<Side, boolean>; show: (side: Side, instant: boolean, stays: boolean) => void; hide: (side: Side, instant: boolean) => void; folded: (side: Side, folded: boolean) => void };
}

export class SideShapes {
  private readonly host: Host;
  private readonly sides: Record<Side, SideState>;
  /** The page's root element, once it is made. */
  root: HTMLElement | null = null;
  /**
   * Before a glide starts, the pages on the stage become screenshots (`Stage.picture`, a few frames). Meanwhile shape
   * changes wait; when the screenshots are in, both sidebars take the shape the store holds then, with the motion each
   * asked for. If neither glides after all, the pages return at once.
   */
  private picturing = false;
  /**
   * Screenshots were just taken for this glide, so it starts with what came back. A page main leaves live (one playing a
   * video) never becomes a screenshot, and asking again would loop for ever with the sidebar never moving.
   */
  private pictured = false;
  private buttonsTimer = 0;

  constructor(host: Host, saved: Pick<ShellLayout, 'sidebar' | 'projects'>) {
    this.host = host;
    const side = (kept: ShellLayout['sidebar']): SideState => ({ shown: kept === 'full' ? 'pinned' : 'hidden', instant: null, saved: kept, crowded: null, called: false, holds: new Set(), movingTimer: 0 });
    this.sides = { left: side(saved.sidebar), right: side(saved.projects) };
    const room = this.room();
    for (const one of SIDES) {
      const state = this.sides[one];
      if (state.saved === 'full' && room[one]) continue;
      if (state.saved === 'full') state.crowded = this.needs(one);
      state.shown = 'hidden';
      this.put(one, false);
    }
  }

  /** Which sidebars the window has room for, of those the user wants (and `also`, asked for now). */
  private room(also?: Side): { left: boolean; right: boolean } {
    const wanted = (side: Side): number | null => (this.sides[side].saved === 'full' || side === also ? this.host.width(side) : null);
    return sidesWithRoom(window.innerWidth, { left: wanted('left'), right: wanted('right') });
  }

  /** The width a window needs for a side with what stands there now: the right one stands beside the left one. */
  private needs(side: Side, beside?: Side): number {
    return STAGE_LEAST + this.host.width(side) + (side === 'right' && (this.sides.left.saved === 'full' || beside === 'left') ? this.host.width('left') : 0);
  }

  /**
   * The window has another width: what has no room folds, what has it again comes back. `beside`: a side that is being
   * pinned now, for which the other gives way where there is no room for both.
   */
  fit(instant = true, beside?: Side): void {
    const room = this.room(beside);
    for (const side of SIDES) {
      const one = this.sides[side];
      if (side === beside || one.saved !== 'full') continue;
      const back = room[side] && window.innerWidth >= (one.crowded ?? 0);
      if (back === (one.crowded === null)) continue;
      one.crowded = back ? null : this.needs(side, beside);
      this.host.sheets.folded(side, !back);
      if (one.holds.size > 0) continue;
      one.instant = instant;
      this.put(side, back);
    }
  }

  /** How wide a side's sidebar can be made in this window. */
  most(side: Side): number {
    const other = side === 'left' ? 'right' : 'left';
    return window.innerWidth - STAGE_LEAST - (this.shown(other) === 'pinned' ? this.host.width(other) : 0);
  }

  shown(side: Side): SidebarShape {
    return this.sides[side].shown;
  }

  /** The root element's classes for the first frame, which is drawn without motion. */
  classes(): string {
    return ['app', ...SIDES.filter((side) => this.shown(side) !== 'pinned').map((side) => NAMES[side].hidden)].join(' ');
  }

  private put(side: Side, visible: boolean, peek = false): void {
    const { visible: shown, peek: peeks } = NAMES[side];
    this.host.store.update({ [shown]: visible, [peeks]: peek });
  }

  private at(side: Side, state: UiState = this.host.store.state): { visible: boolean; peek: boolean } {
    return { visible: state[NAMES[side].visible], peek: state[NAMES[side].peek] };
  }

  // ----- asked for ------------------------------------------------------------------------------

  /** A sidebar's button, the View menu, the palette: a peeked one stays; a pinned one hides whole; a hidden one comes back. */
  toggle(side: Side, instant = keyboardDriven()): void {
    this.sides[side].holds.clear(); // the user decides from here on
    const { visible, peek } = this.at(side);
    // Where it cannot be pinned, it comes out as its sheet and goes again.
    if (peek && !this.room(side)[side]) this.unpeek(side, instant);
    else if (peek || !visible) this.bring(side, instant);
    else {
      this.sides[side].instant = instant;
      this.put(side, false);
    }
  }

  /** The sidebar is asked for: pinned, or over the page in a window without the room. */
  bring(side: Side, instant = keyboardDriven()): void {
    this.sides[side].instant = instant;
    if (this.room(side)[side]) {
      this.sides[side].crowded = null;
      this.put(side, true);
      this.fit(instant, side);
    } else if (this.shown(side) === 'hidden') {
      this.sides[side].called = true;
      this.put(side, true, true);
    }
  }

  /**
   * The pointer touched the window's edge, or something is dragged there: the sidebar comes out as its sheet until the
   * pointer leaves it. Main decides that, from the system's pointer (main/sheet-window.ts): this page's pointer events
   * disagree with where the pointer is once the sheet's window lies over it.
   */
  peek(side: Side): void {
    // Nor while it is still on its way out (its glide waits for the pages' pictures): the sheet would come out over it.
    if (this.at(side).visible || this.shown(side) !== 'hidden') return;
    this.sides[side].instant = false;
    this.put(side, true, true);
  }

  unpeek(side: Side, instant = false): void {
    if (!this.at(side).peek) return;
    this.sides[side].instant = instant;
    this.put(side, false);
  }

  hold(side: Side, reason: string): void {
    const { holds } = this.sides[side];
    const { visible, peek } = this.at(side);
    if (visible && !peek && holds.size === 0) return;
    holds.add(reason);
    if (!visible || peek) this.put(side, true);
  }

  release(side: Side, reason: string): void {
    const { holds } = this.sides[side];
    if (!holds.delete(reason) || holds.size > 0) return;
    // (The window may have got the room meanwhile.)
    this.put(side, this.sides[side].saved === 'full' && this.sides[side].crowded === null);
  }

  // ----- kept -----------------------------------------------------------------------------------

  /** Tells main of a shape the user chose. A peek, a sidebar out only to ask or show something, and what the window's width does are not. */
  remember(state: UiState): void {
    for (const side of SIDES) {
      const one = this.sides[side];
      const { visible, peek } = this.at(side, state);
      if (peek || one.holds.size > 0 || one.crowded !== null) continue;
      const value = visible ? 'full' : 'hidden';
      if (value === one.saved) continue;
      one.saved = value;
      void api.invoke('shell:set', { [NAMES[side].saved]: value }).catch(() => undefined);
    }
  }

  /** What main has kept, where it is not what this page began with (a reload: its first script's words are stale). */
  restore(kept: Pick<ShellLayout, 'sidebar' | 'projects'>): void {
    for (const side of SIDES) {
      const value = kept[NAMES[side].saved];
      if (value === this.sides[side].saved) continue;
      this.sides[side].saved = value;
      this.sides[side].crowded = null;
      this.sides[side].instant = true;
      this.put(side, value === 'full');
    }
    this.fit();
  }

  // ----- on screen ------------------------------------------------------------------------------

  /** Puts the window into the shapes the store holds. */
  follow(state: UiState): void {
    for (const side of SIDES) this.shape(side, state);
  }

  /**
   * One side: pinning and hiding glide the stage from its old box to the new one while its panes resize, the sidebar
   * sliding at its edge of the window; a peek moves nothing of the page.
   */
  private shape(side: Side, state: UiState): void {
    if (this.picturing || !this.root) return;
    const { root } = this;
    const { stage, sheets } = this.host;
    const names = NAMES[side];
    const one = this.sides[side];
    const { visible, peek } = this.at(side, state);
    const to = sidebarShape(visible, peek);
    const instant = one.instant ?? keyboardDriven();
    one.instant = null;
    if (to === one.shown) return;
    // A peek is its sheet's window. The page stays laid out as hidden (as pinned, the stage would shrink and lay every page
    // out again at each peek), and the window buttons stay away: the sheet lies over them.
    if (to === 'peeking' || (one.shown === 'peeking' && to === 'hidden')) {
      one.shown = to;
      if (to === 'peeking') sheets.show(side, instant, one.called);
      else sheets.hide(side, instant);
      one.called = false;
      return;
    }
    // Pinned from a peek: the sidebar comes in under the sheet as from hidden, and the sheet goes when it is in place.
    const fromPeek = one.shown === 'peeking';
    const motion = sidebarMotion(one.shown === 'pinned' ? 'pinned' : 'hidden', to, { instant, reduced: prefersReducedMotion() });
    if (motion.glide && !this.pictured && stage.wantsPictures()) {
      one.instant = instant;
      this.glideWhenPictured();
      return;
    }
    one.shown = to;
    if (fromPeek) {
      sheets.out[side] = false;
      window.setTimeout(() => {
        if (!sheets.out[side]) sheets.hide(side, true);
      }, motion.ms);
    }
    // The stage's drawn position, before the layout changes under it.
    const before = motion.glide ? stage.el.getBoundingClientRect() : null;
    root.dataset[names.motion] = motion.side;
    root.style.setProperty(names.time, `${motion.ms}ms`);
    root.classList.toggle(names.hidden, to === 'hidden');
    if (to === 'pinned') this.host.placeMark(side);
    // While the stage's edge glides, its panes extend past the content's new edge, under the sidebar sliding on the same
    // curve. Clipped there, the gap between them would show the window's background.
    window.clearTimeout(one.movingTimer);
    root.classList.toggle(names.moving, motion.glide);
    if (motion.glide) one.movingTimer = window.setTimeout(() => root.classList.remove(names.moving), motion.ms + 40);
    if (before) stage.glideFrom(before, { duration: motion.ms, easing: SIDEBAR_EASE });
    if (side === 'left') this.windowButtons(to === 'pinned', motion.ms);
  }

  private glideWhenPictured(): void {
    const asked = { left: this.sides.left.instant, right: this.sides.right.instant };
    this.picturing = true;
    void this.host.stage.picture().finally(() => {
      this.picturing = false;
      for (const side of SIDES) this.sides[side].instant = asked[side];
      this.pictured = true;
      try {
        this.follow(this.host.store.state);
      } finally {
        this.pictured = false;
      }
      this.host.stage.settleIfStill();
    });
  }

  /**
   * macOS: the traffic lights sit over the left sidebar's top row. They hide as soon as it leaves and return once it is a
   * third of the way in (before that they would sit over the page's bar).
   */
  private windowButtons(visible: boolean, ms: number): void {
    if (!IS_MAC) return;
    window.clearTimeout(this.buttonsTimer);
    const send = (): void => void api.invoke('window:buttons', { visible }).catch(() => undefined);
    if (visible && ms > 0) this.buttonsTimer = window.setTimeout(send, Math.round(ms / 3));
    else send();
  }
}
