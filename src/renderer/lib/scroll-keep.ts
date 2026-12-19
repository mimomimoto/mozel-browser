// Keeps every scrollable surface's place across being hidden and shown. A scroller taken out of the page or under
// `display: none` forgets its position (Chromium reads 0 there), and a position read as it hides is already 0. So the
// place is recorded while the reader scrolls (the first item in sight and its distance from the top) and restored once
// the scroller has a size again: at the end if it was at the end and follows it, else with that item at the same
// height, else at the same top.

interface ScrollKeepOptions {
  /** Selector of the items a place is kept by; without it the top is kept as a number. */
  items?: string;
  /** Attribute that names an item across redraws; without it the item is found by index. */
  key?: string;
  /** Whether the reader is at the end, as the surface decides (a conversation's own `following`). */
  atEnd?: () => boolean;
  /** Recorded at its end, it comes back at its end (growing output: a conversation, a log). */
  followEnd?: boolean;
}

/** A recorded place, kept per list by a surface that shows several lists in one scroller (a space's tabs). */
export interface KeptPlace {
  top: number;
  end: boolean;
  key: string | null;
  index: number;
  offset: number;
}

/** How near the end counts as at it, for a surface without `atEnd`. */
const NEAR_END = 4;

export class ScrollKeeper {
  private place: KeptPlace | null = null;
  /** Where the last restore put the scroller; a move by anyone else ends the hold. */
  private setTo = 0;
  private shown = false;
  /** Frames left in which a restore holds the place while layout settles. */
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
  /** The width it was last laid out at: at another, text rewraps and the place is restored by its item. */
  private width = 0;

  constructor(el: HTMLElement, options: ScrollKeepOptions = {}) {
    this.el = el;
    this.options = options;
    el.addEventListener('scroll', this.onScroll, { passive: true });
    this.observer = new ResizeObserver(() => {
      const now = this.laidOut();
      const width = el.clientWidth;
      // Shown again, or resized (a drawer, a sidebar, a split, the window): the same item at the same height.
      if (now && (!this.shown || (this.width !== 0 && width !== this.width))) this.restore();
      this.shown = now;
      if (now) this.width = width;
    });
    this.observer.observe(el);
  }

  /** Whether the scroller is in the page with a size (otherwise its scroll position reads 0). */
  laidOut(): boolean {
    return this.el.isConnected && this.el.clientHeight > 0 && this.el.clientWidth > 0;
  }

  /** Records where the reader is; nothing while the scroller is not laid out. */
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

  /** The recorded place, for a surface that saves it elsewhere. */
  get kept(): { top: number; end: boolean } | null {
    return this.place ? { top: this.place.top, end: this.place.end } : null;
  }

  /** A copy of the recorded place, to hand back with `use`. */
  snapshot(): KeptPlace | null {
    if (this.holding === 0) this.mark();
    return this.place ? { ...this.place } : null;
  }

  /** Takes a recorded place (null: the top) and goes there now, or when the scroller is next shown. */
  use(place: KeptPlace | null): void {
    this.place = place ? { ...place } : null;
    if (!this.laidOut()) return;
    if (place) this.restore();
    else this.el.scrollTop = 0;
  }

  /**
   * Restores the recorded place and holds it for a few frames while pictures, code and `content-visibility` parts take
   * their sizes. A scroll by the reader ends the hold.
   */
  restore(): void {
    if (!this.place || !this.laidOut()) return;
    this.apply();
    this.holding = 3;
    const hold = (): void => {
      if (this.holding === 0) return;
      // Moved by someone else (the surface brought a row into sight): that is the place now.
      if (Math.abs(this.el.scrollTop - this.setTo) > 1) {
        this.holding = 0;
        this.mark();
        return;
      }
      this.holding -= 1;
      if (this.laidOut()) this.apply();
      if (this.holding > 0) requestAnimationFrame(hold);
      // The hold ended: record where it stands now (an item may have taken its size).
      else this.mark();
    };
    requestAnimationFrame(hold);
    // A wheel, key or press during the hold ends it.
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
    // The surface's `atEnd` wins: something may have sent it to its end meanwhile.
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
    // The item by key; where a key appears twice (a task on two shelves), the one nearest its old index.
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
