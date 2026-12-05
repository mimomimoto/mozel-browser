// An extension popup's size (main/extpopup.ts): where a popup of a given size stands, within
// Chrome's limits and inside the window, and the reader that asks its page for that size when Chromium does not say it.
//
// Chromium tells the size (`preferred-size-changed`, with `enablePreferredSizeMode`) after every layout of the page,
// except while the page is being captured: DevTools' focus emulation (`Emulation.setFocusEmulationEnabled`, which
// Playwright turns on for every page it drives) is such a capture, and from then on no event comes (measured
// with Electron 45). Then the main process asks the page itself, with the script below, in an isolated world
// of its own: the page's scripts cannot see or change it. It reads layout sizes and nothing else, changes nothing, and
// answers two numbers.

/** Chrome's limits for an action popup, in the window's points. */
export const POPUP_MIN = { width: 25, height: 25 } as const;
export const POPUP_MAX = { width: 800, height: 600 } as const;

/** The isolated world of the size reader. Not the page's (0), the swipe script's (7168), the element questions' (7169), autofill's (7170). */
export const POPUP_SIZE_WORLD = 7171;

export interface PopupSize {
  width: number;
  height: number;
}

/**
 * Where a popup of `size` stands in a window whose content is `content` big: its top right corner at `corner`, growing
 * left and down, between Chrome's limits and always whole inside the window (moved left or up when it would not fit).
 */
export function popupBounds(size: PopupSize, corner: { x: number; y: number }, content: PopupSize): { x: number; y: number; width: number; height: number } {
  const width = Math.round(Math.min(POPUP_MAX.width, content.width, Math.max(POPUP_MIN.width, size.width)));
  const height = Math.round(Math.min(POPUP_MAX.height, content.height, Math.max(POPUP_MIN.height, size.height)));
  const x = Math.max(0, Math.min(content.width - width, Math.round(corner.x - width)));
  const y = Math.max(0, Math.min(content.height - height, Math.round(corner.y)));
  return { x, y, width, height };
}

/** The reader's answer as a size (CSS pixels, whole), or null when it is none. */
export function readPopupSize(raw: unknown): PopupSize | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { width, height } = raw as { width?: unknown; height?: unknown };
  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) return null;
  return { width: Math.ceil(width), height: Math.ceil(height) };
}

/** A size as the reader compares it ("272x90"). */
export const sizeKey = (size: PopupSize | null): string => (size ? `${size.width}x${size.height}` : '');

/**
 * The reader: answers the page's size in CSS pixels as soon as it is not `known` (a `sizeKey`): at once, or at the
 * next change of the document's or the body's box (a ResizeObserver, let go after it has answered). The size is
 * what the document needs: as wide as the body's box with its margins, or as the document's content where that is
 * wider than the view, and as tall as the document's box or its content. A body without a width of its own fills the
 * view, so it keeps the width it is shown at; a popup opens with no size at all, so such a body starts as narrow as
 * its content allows, as with Chromium's own measure (measured: a sentence in a plain body, 61 wide here, 69 there).
 * An answer becomes a rejection when the document goes (closed, or another page).
 */
export function popupSizeScript(known: string): string {
  return `new Promise((resolve) => {
  const root = document.documentElement;
  if (!root) return resolve(null);
  const px = (value) => parseFloat(value) || 0;
  const measure = () => {
    const body = document.body;
    const rs = getComputedStyle(root);
    let width = root.scrollWidth > root.clientWidth ? root.scrollWidth : 0;
    if (body) {
      const bs = getComputedStyle(body);
      width = Math.max(width, body.getBoundingClientRect().right + scrollX + px(bs.marginRight) + px(rs.paddingRight) + px(rs.borderRightWidth) + px(rs.marginRight));
    }
    const box = root.getBoundingClientRect().height + px(rs.marginTop) + px(rs.marginBottom);
    const height = Math.max(root.scrollHeight > root.clientHeight ? root.scrollHeight : 0, box);
    return { width: Math.ceil(width), height: Math.ceil(height) };
  };
  const known = ${JSON.stringify(known)};
  const differs = (size) => size.width + 'x' + size.height !== known;
  const now = measure();
  if (differs(now)) return resolve(now);
  const observer = new ResizeObserver(() => {
    const size = measure();
    if (!differs(size)) return;
    observer.disconnect();
    resolve(size);
  });
  observer.observe(root);
  if (document.body) observer.observe(document.body);
})`;
}
