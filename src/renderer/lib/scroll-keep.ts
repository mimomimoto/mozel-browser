// Every scrollable surface keeps its place across being hidden and shown. A scroller that is taken out of the page, or
// stands under `display: none`, forgets its scroll position (Chromium reads 0 there and shows it again at its top), and
// a position read at the moment it is hidden is that 0 already. So the place is written down while the reader scrolls,
// as the first item in sight and how far it stands from the top of the view, and put back when the scroller has a size
// again: at the end if it was read at its end and follows it, else with that item at the same height (whatever was
// added or changed above it meanwhile), else at the same top.

export interface ScrollKeepOptions {
  /** The items a place is kept by (a selector inside the scroller); without it the top is kept as a number. */
  items?: string;
  /** What names an item across redraws (an attribute); without it the item is found again by its index. */
  key?: string;
  /** Whether the reader is at the end, as the surface itself decides (a conversation's own `following`). */
  atEnd?: () => boolean;
  /** Read at its end, it comes back at its end (output that grows: a conversation, a log). */
  followEnd?: boolean;
}

/** A place written down: what a surface that shows several lists in one scroller keeps for each (a space's tabs). */
export interface KeptPlace {
  top: number;
  end: boolean;
  key: string | null;
  index: number;
  offset: number;
}

/** How near the end counts as at it, for a surface that does not decide that itself. */
const NEAR_END = 4;

export class ScrollKeeper {
  private place: KeptPlace | null = null;
  /** Where the last restore put the scroller: moved from there by anyone else (the surface itself), the hold ends. */
  private setTo = 0;
  private shown = false;
  /** Frames left in which a restore holds the place against layout that is still settling. */
  private holding = 0;
  private frame = 0;
  private readonly observer: ResizeObserver;
  private readonly onScroll = (): void => {
    if (this.holding > 0 || !this.laidOut()) return;
    // Read once per frame: a wheel sends many scrolls in one.
    if (this.frame !== 0) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.holding === 0 && this.laidOut()) this.mark();
    });
  };

  readonly el: HTMLElement;
  private readonly options: ScrollKeepOptions;
  /** The width it was last laid out at: text wraps anew at another, and the place is put back on its item. */
  private width = 0;

  constructor(el: HTMLElement, options: ScrollKeepOptions = {}) {
    this.el = el;
    this.options = options;
    el.addEventListener('scroll', this.onScroll, { passive: true });
    this.observer = new ResizeObserver(() => {
      const now = this.laidOut();
      const width = el.clientWidth;
      // Shown again, or wider or narrower (a drawer, a sidebar, a split, the window): the same item at the same height.
      if (now && (!this.shown || (this.width !== 0 && width !== this.width))) this.restore();
      this.shown = now;
      if (now) this.width = width;
    });
    this.observer.observe(el);
  }

  /** Whether the scroller is in the page with a size (else its scroll position reads 0 and means nothing). */
  laidOut(): boolean {
    return this.el.isConnected && this.el.clientHeight > 0 && this.el.clientWidth > 0;
  }

  /** Writes down where the reader is now; nothing while the scroller is not laid out. */
  mark(): void {
    if (!this.laidOut()) return;
    const el = this.el;
    const end = this.options.atEnd ? this.options.atEnd() : el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_END && el.scrollTop > 0;
    const place: KeptPlace = { top: el.scrollTop, end, key: null, index: -1, offset: 0 };
    if (this.options.items) {
      const top = el.getBoundingClientRect().top;
      const list = el.querySelectorAll<HTMLElement>(this.options.items);
      for (let index = 0; index < list.length; index += 1) {
        const item = list[index]!;
        const rect = item.getBoundingClientRect();
        if (rect.height === 0 || rect.bottom <= top + 1) continue;
        place.key = this.options.key ? item.getAttribute(this.options.key) : null;
        place.index = index;
        place.offset = rect.top - top;
        break;
      }
    }
    this.place = place;
  }

  /** The place as written down, for a surface that saves it elsewhere. */
  get kept(): { top: number; end: boolean } | null {
    return this.place ? { top: this.place.top, end: this.place.end } : null;
  }

  /** Forgets the place: the next time it is shown, the surface decides where it begins. */
  forget(): void {
    this.place = null;
  }

  /** The place as written down, to be handed back with `use` (a copy: later scrolls do not change it). */
  snapshot(): KeptPlace | null {
    if (this.holding === 0) this.mark();
    return this.place ? { ...this.place } : null;
  }

  /** Takes a place written down before (none: the top) and goes there now, or when the scroller is shown next. */
  use(place: KeptPlace | null): void {
    this.place = place ? { ...place } : null;
    if (!this.laidOut()) return;
    if (place) this.restore();
    else this.el.scrollTop = 0;
  }

  /**
   * Puts the reader back where the place was written down, and holds it there for a few frames while pictures, code and
   * the parts drawn only near the view (`content-visibility`) take their sizes. A scroll by the reader ends the hold.
   */
  restore(): void {
    if (!this.place || !this.laidOut()) return;
    this.apply();
    this.holding = 3;
    const hold = (): void => {
      if (this.holding === 0) return;
      // Moved by someone else since (the surface brought a row into sight): theirs is the place now.
      if (Math.abs(this.el.scrollTop - this.setTo) > 1) {
        this.holding = 0;
        this.mark();
        return;
      }
      this.holding -= 1;
      if (this.laidOut()) this.apply();
      if (this.holding > 0) requestAnimationFrame(hold);
      // Held to the end: where it now stands is the place (an item may have taken its size meanwhile).
      else this.mark();
    };
    requestAnimationFrame(hold);
    // A wheel, a key or a press during the hold is the reader's: the hold ends there.
    for (const name of ['wheel', 'keydown', 'pointerdown'] as const) this.el.addEventListener(name, this.release, { passive: true });
  }

  private readonly release = (): void => {
    this.holding = 0;
    for (const name of ['wheel', 'keydown', 'pointerdown'] as const) this.el.removeEventListener(name, this.release);
  };

  private apply(): void {
    const place = this.place;
    if (!place) return;
    const el = this.el;
    // The surface's own word wins: something may have sent it to its end meanwhile (the user's message from elsewhere).
    const end = this.options.atEnd ? this.options.atEnd() : place.end;
    if (end && this.options.followEnd) el.scrollTop = el.scrollHeight;
    else {
      const item = this.find(place);
      if (item) el.scrollTop += item.getBoundingClientRect().top - el.getBoundingClientRect().top - place.offset;
      else el.scrollTop = place.top;
    }
    this.setTo = el.scrollTop;
  }

  private find(place: KeptPlace): HTMLElement | null {
    if (!this.options.items || place.index < 0) return null;
    const list = [...this.el.querySelectorAll<HTMLElement>(this.options.items)];
    const key = this.options.key;
    if (!key || place.key === null) return list[place.index] ?? null;
    // The item by its name; where the name stands twice (a task on two shelves), the one nearest where it stood.
    let best: HTMLElement | null = null;
    let distance = Infinity;
    list.forEach((item, index) => {
      if (item.getAttribute(key) !== place.key || Math.abs(index - place.index) >= distance) return;
      best = item;
      distance = Math.abs(index - place.index);
    });
    return best;
  }

  dispose(): void {
    this.observer.disconnect();
    this.el.removeEventListener('scroll', this.onScroll);
    this.release();
    cancelAnimationFrame(this.frame);
    this.holding = 0;
  }
}
