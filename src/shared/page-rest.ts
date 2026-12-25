// What a page is asked before its tab is put to sleep (main/tabs.ts), in the swipe script's isolated world: whether words
// stand in it that were typed and not sent, and where it is scrolled to. Asked, never listened to, and its answer read as
// data. Pure.

/** A page's place, in CSS pixels. */
export interface PagePlace {
  x: number;
  y: number;
}

export interface PageRest extends PagePlace {
  /** A field that is open to typing holds words. */
  words: boolean;
}

/** The farthest place that is believed. */
const PLACE_MAX = 10_000_000;

/**
 * Asked of the page and of the frames of its own origin (a rich text editor often stands in one). Words: a text area, a
 * line of text or a rich text field that is seen, open to typing and not empty. A search field is none: it goes on
 * showing what was searched for. A password is not looked at.
 */
export const PAGE_REST_SCRIPT = `(() => {
  const SEARCH = '[type=search], [role=searchbox], [role=combobox], [name=q], [name*=search i], [role=search] *';
  const LINE = /^(text|email|url|tel|number|)$/;
  const holds = (doc) => [...doc.querySelectorAll('textarea, input, [contenteditable]')].some((el) => {
    if (el.matches(SEARCH) || el.disabled || el.readOnly || el.getClientRects().length === 0) return false;
    if (el.localName === 'input') return LINE.test(el.getAttribute('type') || '') && el.value.trim() !== '';
    if (el.localName === 'textarea') return el.value.trim() !== '';
    return el.isContentEditable && el.textContent.trim() !== '';
  });
  const frames = [...document.querySelectorAll('iframe')].flatMap((frame) => { try { return frame.contentDocument ? [frame.contentDocument] : []; } catch { return []; } });
  return [[document, ...frames].some(holds), Math.round(scrollX), Math.round(scrollY)];
})()`;

/** The page's answer, or null for anything else than that. */
export function readPageRest(value: unknown): PageRest | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [words, x, y] = value as unknown[];
  const place = (at: unknown): at is number => typeof at === 'number' && Number.isFinite(at) && Math.abs(at) <= PLACE_MAX;
  return typeof words === 'boolean' && place(x) && place(y) ? { words, x: Math.round(x), y: Math.round(y) } : null;
}

/**
 * Puts a page that was loaded again where it stood, as far as it is long enough by now: asked again as it grows. A page
 * that stands elsewhere than it was last put (the user scrolled it, or its own script did) is left there.
 */
export function placeScript(place: PagePlace): string {
  return `(() => {
  const was = globalThis.__mozelPlace || [0, 0];
  if (Math.abs(scrollX - was[0]) > 1 || Math.abs(scrollY - was[1]) > 1) return;
  scrollTo({ left: ${Math.round(place.x)}, top: ${Math.round(place.y)}, behavior: 'instant' });
  globalThis.__mozelPlace = [scrollX, scrollY];
})()`;
}

/** Whether a key pressed in a page types words into it: a character, the input method at work, or a paste. */
export function typesWords(key: { key: string; meta: boolean; control: boolean; isComposing: boolean }): boolean {
  if (key.isComposing || key.key === 'Process') return true;
  if (key.meta || key.control) return key.key.toLowerCase() === 'v';
  return [...key.key].length === 1;
}
