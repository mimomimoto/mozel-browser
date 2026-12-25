// Links to a website in a page of this Mac (main/pages.ts). The engine keeps such a page from everything outside its own
// folder, a pressed link included: that would end on an empty page. So Mozel opens what the user presses, itself. An
// address that stands in the page's file opens at once; one a script of the page put together is asked about with the
// whole of it on screen, since it may hold what the script has read. Pure: main (tabs.ts) does the opening.

/** The isolated world of the script below (its neighbours: shared/page-swipe.ts, autofill-page.ts, stage-picture.ts). */
export const LOCAL_LINK_WORLD = 7174;

/** The name of the window the script asks for: this tab goes there. A window by any other name is a tab beside it. */
export const LINK_HERE = 'mozel-link-here';

/**
 * Put into a page of this Mac once it is there. A press on a link that leads out of the page's folder, with no key held
 * and no target of its own, becomes a request for a window, which main hears of (`setWindowOpenHandler`); every other
 * way to press a link asks for one already. Only the user's own presses count, and only what the page left undone.
 */
export const LOCAL_LINK_SCRIPT = `(() => {
  if (globalThis.__mozelLinks) return;
  Object.defineProperty(globalThis, '__mozelLinks', { value: true });
  const STAYS = new Set(['mozel-page:', 'javascript:', 'data:', 'blob:', 'about:', 'file:']);
  addEventListener('click', (event) => {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.composedPath().find((node) => node instanceof Element && (node.localName === 'a' || node.localName === 'area') && node.href);
    if (!link || link.hasAttribute('download')) return;
    const target = String(link.getAttribute('target') || '').toLowerCase();
    if (target !== '' && target !== '_self' && target !== '_top' && target !== '_parent') return;
    let address;
    try {
      address = new URL(typeof link.href === 'string' ? link.href : link.href.baseVal, document.baseURI);
    } catch {
      return;
    }
    if (STAYS.has(address.protocol)) return;
    event.preventDefault();
    window.open(address.href, ${JSON.stringify(LINK_HERE)});
  });
})()`;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Text as a page's source writes it, read as the page reads it: entities, and JSON's `\/`. */
const readAs = (source: string): string =>
  source
    .replace(/\\\//g, '/')
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (whole, ten?: string, sixteen?: string, name?: string) => {
      if (name) return ENTITIES[name.toLowerCase()]!;
      const code = ten ? Number(ten) : Number.parseInt(sixteen!, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    });

const href = (text: string): string | null => {
  try {
    return new URL(text).href;
  } catch {
    return null;
  }
};

/**
 * Whether a web address stands in a file as it is, part for part: in a link, in a script, in a line of text. What a script
 * adds to one (`?d=…`) makes it another. Words that cling to its end in the source (a full stop, a bracket) are let go of.
 */
export function standsIn(source: string, address: string): boolean {
  const wanted = href(address);
  if (wanted === null || !/^https?:/.test(wanted)) return false;
  for (const [found] of readAs(source).matchAll(/https?:\/\/[^\s"'<>`\\]+/gi)) {
    for (let text = found; text.length > 8; ) {
      if (href(text) === wanted) return true;
      const shorter = text.replace(/[).,;:!?*_~\]}|]$/, '');
      if (shorter === text) break;
      text = shorter;
    }
  }
  return false;
}
