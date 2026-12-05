// A picture of a part of the page: a copy of its elements that looks the same and is nothing
// else. It is what stays behind for a moment when the part itself is drawn anew (the sidebar's
// page of a space that slides out).
//
// The copy lives in a closed shadow tree of an inert host that is hidden from assistive
// technology: no selector of the page, and none of a test, finds a row in it, and nothing in it
// takes a click or the keyboard. The page's style sheets are given to that tree as one sheet of
// their rules, so the copy is styled by its own classes as the original is. (The chrome's rules
// name elements by their own classes, not by where in the page they stand, and colours come
// from custom properties, which a shadow tree inherits.)

let sheet: CSSStyleSheet | null = null;
let sheetOf = 0;

function pageStyles(): CSSStyleSheet {
  // Made once; again only if the page was given another sheet since.
  if (sheet && sheetOf === document.styleSheets.length) return sheet;
  let css = '';
  for (const source of Array.from(document.styleSheets)) for (const rule of Array.from(source.cssRules)) css += `${rule.cssText}\n`;
  sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  sheetOf = document.styleSheets.length;
  return sheet;
}

export interface PictureOptions {
  /** The host's class: where the picture stands is the caller's to style. */
  className: string;
  /** Elements inside whose scroll offsets the copy takes over. */
  scrolled?: string;
  /** A last change to the copy before it shows. */
  prepare?: (copy: HTMLElement) => void;
}

/** Leaves a picture of `el` in `into` and returns its host: the copy fills the host. */
export function leavePicture(el: HTMLElement, into: HTMLElement, options: PictureOptions): HTMLElement {
  const host = document.createElement('div');
  host.className = options.className;
  host.setAttribute('aria-hidden', 'true');
  host.inert = true;
  const tree = host.attachShadow({ mode: 'closed' });
  tree.adoptedStyleSheets = [pageStyles()];
  const copy = el.cloneNode(true) as HTMLElement;
  copy.style.position = 'absolute';
  copy.style.inset = '0';
  options.prepare?.(copy);
  tree.appendChild(copy);
  const offsets = options.scrolled ? Array.from(el.querySelectorAll<HTMLElement>(options.scrolled), (part) => part.scrollTop) : [];
  into.appendChild(host);
  if (options.scrolled) copy.querySelectorAll<HTMLElement>(options.scrolled).forEach((part, index) => (part.scrollTop = offsets[index] ?? 0));
  return host;
}
