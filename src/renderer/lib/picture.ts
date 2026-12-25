// A picture of a part of the page: a copy of its elements that only looks the same, left for a moment while the part
// is redrawn (the sidebar page of a space that slides out).
//
// The copy lives in a closed shadow tree of an inert host hidden from assistive tech: no page or test selector finds a
// row in it, and it takes no click or key. The page's style sheets are given to the tree as one constructed sheet, so
// the copy is styled by its own classes (the chrome's rules use classes, and colours come from inherited custom
// properties).

let sheet: CSSStyleSheet | null = null;
let sheetOf = 0;

/** The page's own rules as one sheet, for a shadow tree. */
export function pageStyles(): CSSStyleSheet {
  // Built once; again only if the page got another sheet since.
  if (sheet && sheetOf === document.styleSheets.length) return sheet;
  let css = '';
  for (const source of Array.from(document.styleSheets)) for (const rule of Array.from(source.cssRules)) css += `${rule.cssText}\n`;
  sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  sheetOf = document.styleSheets.length;
  return sheet;
}

interface PictureOptions {
  /** The host's class; the caller styles where the picture stands. */
  className: string;
  /** Selector of elements whose scroll offsets the copy takes over. */
  scrolled?: string;
  /** A last change to the copy before it shows. */
  prepare?: (copy: HTMLElement) => void;
}

/** Leaves a picture of `el` in `into` and returns its host, which the copy fills. */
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
