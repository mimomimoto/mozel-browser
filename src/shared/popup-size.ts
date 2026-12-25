// An extension popup's size (main/extpopup.ts): where a popup of a given size goes, within Chrome's
// limits and inside the window, and a reader that asks the page for its size when Chromium does not.
//
// Chromium reports the size (`preferred-size-changed`, with `enablePreferredSizeMode`) after every
// layout, except while the page is being captured. DevTools' focus emulation
// (`Emulation.setFocusEmulationEnabled`) counts as a capture, and after it no event comes (measured
// with Electron 45). Then the main process asks the page with the script below, in an isolated world
// the page's scripts cannot see or change. It reads layout sizes only, changes nothing, and answers
// two numbers.

/** Chrome's limits for an action popup, in window points. */
export const POPUP_MIN = { width: 25, height: 25 } as const;
export const POPUP_MAX = { width: 800, height: 600 } as const;

/** The size reader's isolated world. Others in use: the page's (0), the swipe script's (7168), element queries (7169), autofill (7170). */
export const POPUP_SIZE_WORLD = 7171;

export interface PopupSize {
  width: number;
  height: number;
}

/** Where a popup of `size` goes in a window of `content` size: top right corner at `corner`, growing left and down, clamped to Chrome's limits and moved left or up to stay inside the window. */
export function popupBounds(size: PopupSize, corner: { x: number; y: number }, content: PopupSize): { x: number; y: number; width: number; height: number } {
  const width = Math.round(Math.min(POPUP_MAX.width, content.width, Math.max(POPUP_MIN.width, size.width)));
  const height = Math.round(Math.min(POPUP_MAX.height, content.height, Math.max(POPUP_MIN.height, size.height)));
  const x = Math.max(0, Math.min(content.width - width, Math.round(corner.x - width)));
  const y = Math.max(0, Math.min(content.height - height, Math.round(corner.y)));
  return { x, y, width, height };
}

/** The reader's answer as a size (whole CSS pixels), or null. */
export function readPopupSize(raw: unknown): PopupSize | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { width, height } = raw as { width?: unknown; height?: unknown };
  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) return null;
  return { width: Math.ceil(width), height: Math.ceil(height) };
}

/** A size as the reader compares it ("272x90"). */
export const sizeKey = (size: PopupSize | null): string => (size ? `${size.width}x${size.height}` : '');

/**
 * The reader: answers the page's size in CSS pixels once it differs from `known` (a `sizeKey`), at
 * once or at the next resize of the document or body (a ResizeObserver, disconnected after answering).
 * Width is the body's box with margins, or the document's content when wider than the view; height is
 * the document's box or its content. A body without its own width fills the view, and a popup opens
 * with no size, so such a body starts as narrow as its content allows, as in Chromium's own measure.
 * The answer becomes a rejection when the document goes away.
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
