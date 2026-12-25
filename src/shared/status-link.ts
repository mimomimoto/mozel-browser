// The line at the foot of the sidebar shows the link under the pointer. Chromium reports one
// "target" URL per page without saying why: the link under the pointer or, with no pointer on a
// link, the focused link. A page that focuses a link when shown would have its URL in that line as
// soon as its tab comes to the front. So the page is asked which it is, in the swipe script's
// isolated world (shared/page-swipe.ts): asked, never listened to, and its answer read as data. Pure.

/** Asked of the page: the URL of the focused link, and whether the pointer is on it; null when no link has focus. */
export const FOCUSED_LINK_SCRIPT = `(() => { const a = document.activeElement; return a instanceof HTMLAnchorElement || a instanceof HTMLAreaElement ? [String(a.href), a.matches(':hover')] : null; })()`;

/** Whether the page's target is only the focused link, with the pointer elsewhere: the line does not show it. */
export function keyboardOnly(target: string, answer: unknown): boolean {
  return Array.isArray(answer) && answer.length === 2 && answer[0] === target && answer[1] === false;
}

/** How long the pointer rests on a link before it is named, and how long the name stays once it has left (Chrome's own times). */
export const LINK_COMES_MS = 80;
export const LINK_GOES_MS = 250;

/**
 * When the link under the pointer is named. A pointer on its way over a page crosses many links, and naming each would
 * make the line flicker between them and what it says without one: so a link is named once the pointer has rested on it
 * a moment, its name stays a little after the pointer has left, and from one link to the next the name changes at once.
 */
export class LinkLine {
  private shown = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly show: (url: string) => void;

  constructor(show: (url: string) => void) {
    this.show = show;
  }

  /** What the page says now: the address of the link under the pointer, or '' for none. */
  told(url: string): void {
    clearTimeout(this.timer);
    if (url !== '' && this.shown !== '') this.set(url);
    else if (url !== this.shown) this.timer = setTimeout(() => this.set(url), url === '' ? LINK_GOES_MS : LINK_COMES_MS);
  }

  /** The page is not shown any more: nothing is named, at once. */
  clear(): void {
    clearTimeout(this.timer);
    this.set('');
  }

  private set(url: string): void {
    if (url === this.shown) return;
    this.shown = url;
    this.show(url);
  }
}
