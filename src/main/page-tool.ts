// What an agent's browser tools do inside a lent tab's page (docs/decisions/0019-agent-browsing.md):
// one function, run in Mozel's own isolated world of the page (or of a frame of another site, through the DevTools
// protocol), never in the page's own. It is written here as code and sent as its source text (`pageCall`), so it must
// not reach anything outside itself: no imports, no constants of this file.
//
// What it does, by `op`:
// - snapshot: the whole page (not only what is in view) as lines of what it shows and what can be pressed or filled, in
//   the order of the composed tree (open shadow roots, the site's own frames inline; a frame of another site is a line
//   the caller fills in). Every element that can be acted on gets a ref that stays its own as long as it is on the
//   page; a modal dialog that is open stands alone.
// - place: an element brought into view, its box in the page, and what lies over its middle if that is not it (a cookie
//   wall, a sheet), with refs for what can be pressed there.
// - focus, select, check: put the keyboard on a field and select what it holds; choose an option of a list; tick a box.
// - quiet: waits until the page has stopped changing (no change to its document for a while, at most a few seconds).
// - active: the box of what has the keyboard. scroll: where the page stands.

import type { PageNode } from '../shared/page-snapshot.ts';

export interface PageSnapshot {
  title: string;
  url: string;
  /** This page's own mark (a new document has another): a look at another page is no diff of this one's. */
  doc: string;
  nodes: PageNode[];
  /** The last ref number given in this world: the next snapshot of a new page starts after it. */
  next: number;
  scroll: { y: number; height: number; view: number };
  /** The page holds a password field in sight. */
  password: boolean;
}

export interface PagePlace {
  stale?: true;
  /** The element's line as a snapshot shows it. */
  line?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  disabled?: true;
  /** What lies over the element's middle: its words, and what can be pressed there. */
  covered?: { by: string; acts: string[] };
}

export type PageOp =
  | { op: 'snapshot'; base: number; prefix: string; mode: 'full' | 'interactive' }
  | { op: 'place'; ref: string }
  | { op: 'rect'; ref: string }
  | { op: 'focus'; ref: string }
  | { op: 'kind'; ref: string }
  | { op: 'select'; ref: string; value: string }
  | { op: 'check'; ref: string; on: boolean }
  | { op: 'quiet'; quietMs: number; maxMs: number }
  | { op: 'active' }
  | { op: 'scroll' };

/** The page-side tool: see the head of this file. Self-contained: it is sent to the page as its source text. */
export function pageTool(o: PageOp): unknown {
  type Rect = { x: number; y: number; w: number; h: number };
  type State = { refs: Map<string, Element>; of: WeakMap<Element, string>; n: number; prefix: string; doc: string };
  const W = globalThis as unknown as { __mozelPage?: State };
  const st: State = W.__mozelPage ?? (W.__mozelPage = { refs: new Map(), of: new WeakMap(), n: 0, prefix: '', doc: Math.random().toString(36).slice(2) });
  // Refs go on from where the tab's last page left them, so that a ref of a page before never names an element of this one.
  if (o.op === 'snapshot') {
    st.prefix = o.prefix;
    if (st.n < o.base) st.n = o.base;
  }
  const words = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
  const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const quote = (s: string): string => `"${s.replace(/"/g, "'")}"`;
  const styleOf = (el: Element): CSSStyleDeclaration => (el.ownerDocument.defaultView ?? window).getComputedStyle(el);
  const tagOf = (el: Element): string => el.tagName.toLowerCase();
  // (Not instanceof: an element of a frame of the site's own is of another window's Element.)
  const isElement = (node: Node): node is Element => node.nodeType === 1;
  /** A frame's document where it is the site's own; null for a frame of another site. */
  const docOf = (frame: Element): Document | null => {
    try {
      return (frame as HTMLIFrameElement).contentDocument;
    } catch {
      return null;
    }
  };

  /** An element's box in the top page's pixels (through the site's own frames). */
  const pageRect = (el: Element): Rect => {
    const r = el.getBoundingClientRect();
    let x = r.left;
    let y = r.top;
    let view = el.ownerDocument.defaultView;
    while (view && view.frameElement) {
      const frame = view.frameElement as HTMLElement;
      const fr = frame.getBoundingClientRect();
      x += fr.left + frame.clientLeft;
      y += fr.top + frame.clientTop;
      view = frame.ownerDocument.defaultView;
    }
    return { x, y, w: r.width, h: r.height };
  };
  const refOf = (el: Element): string => {
    let ref = st.of.get(el);
    if (!ref) {
      st.n += 1;
      ref = `${st.prefix}e${st.n}`;
      st.of.set(el, ref);
    }
    st.refs.set(ref, el);
    return ref;
  };
  const byRef = (ref: string): Element | null => {
    const el = st.refs.get(ref);
    return el && el.isConnected ? el : null;
  };

  // ----- roles and names -----
  const INPUT_ROLES: Record<string, string | null> = { button: 'button', submit: 'button', reset: 'button', image: 'button', checkbox: 'checkbox', radio: 'radio', range: 'slider', search: 'searchbox', hidden: null, file: 'button', number: 'spinbutton', color: 'button' };
  const ACT = new Set(['link', 'button', 'checkbox', 'radio', 'slider', 'searchbox', 'textbox', 'combobox', 'listbox', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch', 'spinbutton', 'treeitem', 'generic']);
  const BOX = new Set(['navigation', 'main', 'banner', 'contentinfo', 'complementary', 'form', 'region', 'dialog', 'alertdialog', 'menu', 'menubar', 'tablist', 'toolbar', 'search', 'alert', 'tabpanel', 'tree', 'grid', 'table']);
  const sectioning = (el: Element): boolean => !!el.parentElement?.closest('article, aside, main, nav, section');
  const named = (el: Element): string => words(el.getAttribute('aria-label')) || labelledBy(el);
  const labelledBy = (el: Element): string => {
    const by = el.getAttribute('aria-labelledby');
    if (!by) return '';
    const root = el.getRootNode() as Document | ShadowRoot;
    return words(by.split(/\s+/).map((id) => (root.getElementById ? root.getElementById(id) : el.ownerDocument.getElementById(id))?.textContent ?? '').join(' '));
  };
  const roleOf = (el: Element): string | null => {
    const given = (el.getAttribute('role') ?? '').trim().split(/\s+/)[0] ?? '';
    if (given === 'presentation' || given === 'none') return null;
    if (given !== '' && given !== 'generic') return given;
    const tag = tagOf(el);
    switch (tag) {
      case 'a':
      case 'area':
        return el.hasAttribute('href') ? 'link' : null;
      case 'button':
      case 'summary':
        return 'button';
      case 'input': {
        const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
        return type in INPUT_ROLES ? INPUT_ROLES[type]! : 'textbox';
      }
      case 'textarea':
        return 'textbox';
      case 'select':
        return (el as HTMLSelectElement).multiple || (el as HTMLSelectElement).size > 1 ? 'listbox' : 'combobox';
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        return 'heading';
      case 'img':
        return el.getAttribute('alt') === '' ? null : 'img';
      case 'svg':
        return named(el) || el.querySelector(':scope > title') ? 'img' : null;
      case 'nav':
        return 'navigation';
      case 'main':
        return 'main';
      case 'header':
        return sectioning(el) ? null : 'banner';
      case 'footer':
        return sectioning(el) ? null : 'contentinfo';
      case 'aside':
        return 'complementary';
      case 'form':
        return named(el) ? 'form' : null;
      case 'section':
        return named(el) ? 'region' : null;
      case 'dialog':
        return 'dialog';
      case 'iframe':
      case 'frame':
        return 'iframe';
      case 'table':
        return 'table';
    }
    if ((el as HTMLElement).isContentEditable && !el.parentElement?.isContentEditable) return 'textbox';
    return null;
  };
  /** The words of a label without those of the control inside it (a list's options, a field's own value). */
  const labelWords = (label: Element, control: Element): string => {
    const out: string[] = [];
    const visit = (node: Node): void => {
      if (node === control) return;
      if (node.nodeType === 3) out.push(node.textContent ?? '');
      else if (isElement(node) && !['select', 'textarea', 'input', 'button', 'script', 'style'].includes(tagOf(node))) node.childNodes.forEach(visit);
    };
    visit(label);
    return words(out.join(' '));
  };
  const imgWords = (el: Element): string => words([...el.querySelectorAll('img[alt], svg[aria-label], [role=img][aria-label]')].map((one) => one.getAttribute('alt') || one.getAttribute('aria-label') || '').join(' '));
  const nameOf = (el: Element, role: string): string => {
    const given = named(el);
    if (given) return given;
    const tag = tagOf(el);
    if (tag === 'img') return words(el.getAttribute('alt') ?? el.getAttribute('title'));
    if (tag === 'svg') return words(el.querySelector(':scope > title')?.textContent);
    if (tag === 'iframe' || tag === 'frame') return words(el.getAttribute('title') ?? el.getAttribute('name'));
    const control = el as HTMLInputElement;
    if (['textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'radio', 'slider', 'spinbutton', 'switch'].includes(role) || (tag === 'input' && control.type === 'file')) {
      const labels = 'labels' in control && control.labels ? [...control.labels] : [];
      const fromLabels = words(labels.map((label) => labelWords(label, el)).join(' '));
      if (fromLabels) return fromLabels;
      return words(el.getAttribute('title')) || words(el.getAttribute('placeholder')) || words(el.getAttribute('name'));
    }
    if (tag === 'input') return words(control.value) || words(el.getAttribute('title'));
    const text = words((el as HTMLElement).innerText ?? el.textContent);
    return text || words(el.getAttribute('title')) || imgWords(el);
  };

  // ----- what is shown -----
  /** Nothing of the element or below it is shown. */
  const gone = (el: Element, s: CSSStyleDeclaration): boolean => {
    if (s.display === 'none' || el.getAttribute('aria-hidden') === 'true' || (el as HTMLElement).inert) return true;
    if (s.display === 'contents') return false;
    const r = el.getBoundingClientRect();
    // A box that shows nothing of what overflows it, and has no width or no height: an accordion folded by its height.
    return (r.width === 0 || r.height === 0) && (s.overflowX !== 'visible' || s.overflowY !== 'visible') && tagOf(el) !== 'body';
  };
  const boxed = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  };
  const CANDIDATES = 'a[href],area[href],button,input,select,textarea,summary,[role],[tabindex],[onclick],[contenteditable],h1,h2,h3,h4,h5,h6,img,svg,iframe,frame,nav,main,header,footer,aside,dialog,section[aria-label],section[aria-labelledby],form,table';
  /** Holds nothing that makes a line of its own: its words read as one. */
  const plain = (el: Element): boolean => !el.matches(CANDIDATES) && !el.shadowRoot && !el.querySelector(CANDIDATES) && ![...el.querySelectorAll('*')].some((one) => one.shadowRoot);

  /** The line of an element that can be acted on, with its state. */
  const actLine = (el: Element, role: string): string => {
    const tag = tagOf(el);
    const input = el as HTMLInputElement;
    let line = role === 'generic' ? 'generic' : role;
    const name = cut(nameOf(el, role), 100);
    if (name) line += ` ${quote(name)}`;
    line += ` [ref=${refOf(el)}]`;
    if (role === 'link') {
      const href = (el as HTMLAnchorElement).href || '';
      if (href && !href.startsWith('javascript:')) {
        let shown = href;
        try {
          const url = new URL(href);
          const here = new URL(el.ownerDocument.location.href);
          shown = url.origin === here.origin ? `${url.pathname}${url.search}${url.hash}` || '/' : href;
        } catch {
          // as it is
        }
        line += ` → ${cut(shown, 160)}`;
      }
    }
    if (tag === 'select') {
      const select = el as HTMLSelectElement;
      const chosen = [...select.selectedOptions].map((option) => words(option.textContent)).join(', ');
      if (chosen) line += ` value=${quote(cut(chosen, 80))}`;
      const options = [...select.options].map((option) => words(option.textContent)).filter((text) => text !== '');
      line += ` options: ${options.slice(0, 12).map((one) => cut(one, 40)).join(' | ')}${options.length > 12 ? ` | … ${options.length - 12} more` : ''}`;
    } else if (['textbox', 'searchbox', 'combobox', 'spinbutton'].includes(role)) {
      const value = (el as HTMLElement).isContentEditable && tag !== 'input' && tag !== 'textarea' ? words((el as HTMLElement).innerText) : typeof input.value === 'string' ? input.value : '';
      if (input.type === 'password') line += value ? ' [password] value="•••"' : ' [password]';
      else if (value) line += ` value=${quote(cut(words(value), 80))}`;
      else if (el.getAttribute('placeholder') && words(el.getAttribute('placeholder')) !== name) line += ` placeholder=${quote(cut(words(el.getAttribute('placeholder')), 60))}`;
    } else if (role === 'slider' && typeof input.value === 'string') line += ` value=${quote(input.value)}`;
    if (tag === 'input' && input.type === 'file') line += ' [file]';
    if (input.checked === true || el.getAttribute('aria-checked') === 'true') line += ' [checked]';
    const expanded = tag === 'summary' ? String((el.parentElement as HTMLDetailsElement | null)?.open ?? false) : el.getAttribute('aria-expanded');
    if (expanded) line += ` [expanded=${expanded}]`;
    if (el.getAttribute('aria-selected') === 'true') line += ' [selected]';
    if (el.getAttribute('aria-pressed') === 'true') line += ' [pressed]';
    if ((el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true') line += ' [disabled]';
    if (role === 'generic') line += ' [cursor=pointer]';
    return line;
  };
  const roleLine = (el: Element, role: string): string => {
    if (ACT.has(role)) return actLine(el, role);
    // A landmark or a dialog is named by its label (or a dialog by its heading), never by all the words inside it.
    const boxName = (): string => named(el) || (role === 'dialog' || role === 'alertdialog' ? words(el.querySelector('h1, h2, h3, [role=heading]')?.textContent) : '');
    const name = cut(BOX.has(role) ? boxName() : nameOf(el, role), role === 'heading' ? 150 : 80);
    let line = role + (name ? ` ${quote(name)}` : '');
    if (role === 'heading') line += ` [level=${/^h[1-6]$/.test(tagOf(el)) ? tagOf(el).slice(1) : el.getAttribute('aria-level') || '2'}]`;
    return line;
  };

  const snapshot = (mode: 'full' | 'interactive'): PageSnapshot => {
    const nodes: PageNode[] = [];
    let password = false;
    const push = (node: PageNode): void => {
      nodes.push(node);
    };
    let pending: string[] = [];
    let pendingDepth = 0;
    const flush = (): void => {
      const text = words(pending.join(' '));
      pending = [];
      if (text && mode === 'full') push({ d: pendingDepth, t: `text: ${cut(text, 220)}`, k: 'text' });
    };
    const say = (depth: number, text: string): void => {
      if (pending.length > 0 && pendingDepth !== depth) flush();
      pendingDepth = depth;
      pending.push(text);
    };
    const children = (el: Element): Node[] => {
      if (el.shadowRoot) return [...el.shadowRoot.childNodes];
      if (tagOf(el) === 'slot') {
        const assigned = (el as HTMLSlotElement).assignedNodes({ flatten: true });
        return assigned.length > 0 ? assigned : [...el.childNodes];
      }
      return [...el.childNodes];
    };
    const walk = (el: Element, depth: number): void => {
      const tag = tagOf(el);
      if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template' || tag === 'head') return;
      const s = styleOf(el);
      if (tag !== 'body' && gone(el, s)) return;
      const shownHere = s.visibility !== 'hidden' && s.visibility !== 'collapse';
      let role = roleOf(el);
      if (!role && shownHere && tag !== 'label' && tag !== 'body' && tag !== 'option' && boxed(el)) {
        const pointer = s.cursor === 'pointer' && (!el.parentElement || styleOf(el.parentElement).cursor !== 'pointer');
        if (pointer || el.hasAttribute('onclick') || (el.hasAttribute('tabindex') && (el as HTMLElement).tabIndex >= 0)) role = 'generic';
      }
      // (A checkbox or a radio drawn by its label, with no box of its own, is still one: its label takes the press.)
      const drawnByLabel = (role === 'checkbox' || role === 'radio') && ((el as HTMLInputElement).labels?.length ?? 0) > 0;
      if (role && shownHere && (boxed(el) || s.display === 'contents' || drawnByLabel)) {
        if (role === 'iframe') {
          flush();
          const frame = el as HTMLIFrameElement;
          const name = cut(nameOf(el, role), 80);
          const doc = docOf(frame);
          const node: PageNode = { d: depth, t: `iframe${name ? ` ${quote(name)}` : ''}`, k: 'frame' };
          push(node);
          if (doc?.body) walk(doc.body, depth + 1);
          else {
            const r = pageRect(el);
            node.frame = { x: r.x + frame.clientLeft, y: r.y + frame.clientTop, w: frame.clientWidth, h: frame.clientHeight };
          }
          return;
        }
        flush();
        if (ACT.has(role)) {
          if ((el as HTMLInputElement).type === 'password') password = true;
          push({ d: depth, t: actLine(el, role), ref: st.of.get(el) ?? refOf(el), k: 'act' });
          // A press's whole words are its name: what is inside is not read again, but a link or a field inside a
          // clickable box (a card) is.
          if (role !== 'generic') return;
          children(el).forEach((child) => child.nodeType === 1 && !plain(child as Element) && walk(child as Element, depth + 1));
          return;
        }
        if (role === 'heading' || role === 'img') {
          if (role === 'img' && mode === 'interactive') return;
          push({ d: depth, t: roleLine(el, role), k: 'head' });
          // A heading's link (a card's title) is still pressed by its own ref.
          if (role === 'heading' && !plain(el)) children(el).forEach((child) => child.nodeType === 1 && !plain(child as Element) && walk(child as Element, depth + 1));
          return;
        }
        if (BOX.has(role)) {
          const ref = refOf(el);
          push({ d: depth, t: `${roleLine(el, role)} [ref=${ref}]`, ref, k: 'box' });
          depth += 1;
        }
      }
      // Words: the element's own, and those of what inside it makes no line of its own, read in order as one line.
      const isLabelOfControl = tag === 'label' && (el as HTMLLabelElement).control !== null;
      for (const child of children(el)) {
        if (child.nodeType === 3) {
          if (shownHere && !isLabelOfControl) say(depth, child.textContent ?? '');
        } else if (child.nodeType === 1 && isElement(child)) {
          const childTag = tagOf(child);
          if (childTag === 'br') continue;
          const childStyle = styleOf(child);
          if (plain(child) && !(childStyle.cursor === 'pointer' && s.cursor !== 'pointer')) {
            if (!gone(child, childStyle) && childStyle.visibility !== 'hidden' && !isLabelOfControl) {
              const block = /^(block|flex|grid|list-item|table)/.test(childStyle.display);
              if (block) flush();
              say(depth, (child as HTMLElement).innerText ?? child.textContent ?? '');
              if (block) flush();
            }
          } else {
            walk(child, depth);
          }
        }
      }
      if (/^(block|flex|grid|list-item|table)/.test(s.display)) flush();
    };
    const doc = document;
    // A modal dialog that is open stands alone: nothing behind it can be pressed until it closes.
    const modal = doc.querySelector('dialog:modal') ?? [...doc.querySelectorAll('[aria-modal="true"]')].find((one) => boxed(one) && styleOf(one).display !== 'none');
    if (modal) {
      push({ d: 0, t: 'note: a modal dialog is open; nothing behind it can be pressed until it closes', k: 'note' });
      walk(modal, 0);
    } else if (doc.body) walk(doc.body, 0);
    flush();
    const top = doc.scrollingElement ?? doc.documentElement;
    return { title: doc.title, url: location.href, doc: st.doc, nodes, next: st.n, scroll: { y: Math.round(top.scrollTop), height: Math.round(top.scrollHeight), view: Math.round(innerHeight) }, password };
  };

  /** The element at a point of the top page, through open shadow roots and the site's own frames. */
  const deepAt = (x: number, y: number): Element | null => {
    let root: Document | ShadowRoot = document;
    let ox = 0;
    let oy = 0;
    let hit: Element | null = null;
    for (let i = 0; i < 20; i += 1) {
      const found: Element | null = root.elementFromPoint(x - ox, y - oy);
      if (!found || found === hit) break;
      hit = found;
      if (found.shadowRoot) {
        root = found.shadowRoot;
        continue;
      }
      if (tagOf(found) === 'iframe' || tagOf(found) === 'frame') {
        const inner = docOf(found);
        if (!inner) break;
        const fr = found.getBoundingClientRect();
        ox += fr.left + (found as HTMLElement).clientLeft;
        oy += fr.top + (found as HTMLElement).clientTop;
        root = inner;
        continue;
      }
      break;
    }
    return hit;
  };
  /** A's ancestor in the composed tree (through shadow roots and the site's own frames). */
  const composedParent = (el: Element): Element | null => {
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode();
    if (root.nodeType === 11 && 'host' in root) return (root as ShadowRoot).host;
    return (el.ownerDocument.defaultView?.frameElement as Element | null) ?? null;
  };
  const within = (inner: Element, outer: Element): boolean => {
    for (let at: Element | null = inner; at; at = composedParent(at)) if (at === outer) return true;
    return false;
  };
  /** What covers an element: the nearest box of its own (a dialog, a banner) with the words that say it. */
  const coverOf = (hit: Element): { by: string; acts: string[] } => {
    let box: Element = hit;
    for (let at: Element | null = hit; at && tagOf(at) !== 'body'; at = composedParent(at)) {
      const role = roleOf(at);
      const s = styleOf(at);
      box = at;
      if ((role && BOX.has(role)) || s.position === 'fixed' || s.position === 'sticky') break;
    }
    const role = roleOf(box);
    const name = cut(nameOf(box, role ?? 'region'), 60) || cut(words((box as HTMLElement).innerText), 60);
    const by = `${role ?? tagOf(box)}${name ? ` ${quote(name)}` : ''}`;
    const acts = [...box.querySelectorAll('a[href],button,input,select,textarea,[role=button],[role=link],[role=checkbox],[role=switch]')]
      .filter((el) => boxed(el) && styleOf(el).visibility !== 'hidden')
      .slice(0, 8)
      .map((el) => actLine(el, roleOf(el) ?? 'button'));
    return { by, acts };
  };

  switch (o.op) {
    case 'snapshot':
      return snapshot(o.mode);
    case 'place':
    case 'rect': {
      const el = byRef(o.ref);
      if (!el) return { stale: true };
      const role = roleOf(el) ?? 'generic';
      if (o.op === 'place') el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      // A box drawn in place of a field that has none of its own (a styled checkbox): its label is what is pressed.
      const labels = 'labels' in el ? [...((el as HTMLInputElement).labels ?? [])] : [];
      const shown = !boxed(el) && labels[0] && boxed(labels[0]) ? labels[0] : el;
      const r = pageRect(shown);
      const out: PagePlace = { line: actLine(el, role), x: r.x, y: r.y, w: r.w, h: r.h };
      if ((el as HTMLButtonElement).disabled === true) out.disabled = true;
      if (o.op === 'place' && r.w > 0 && r.h > 0) {
        // Is it the element (or something of its own) that a press at its middle reaches?
        const points = [
          [r.x + r.w / 2, r.y + r.h / 2],
          [r.x + Math.min(r.w / 4, 12), r.y + r.h / 2],
          [r.x + r.w - Math.min(r.w / 4, 12), r.y + r.h / 2],
        ] as const;
        let firstHit: Element | null = null;
        for (const [px, py] of points) {
          const hit = deepAt(px, py);
          firstHit ??= hit;
          const label = hit?.closest('label') as HTMLLabelElement | null;
          if (hit && (within(hit, shown) || within(shown, hit) || label?.control === el)) {
            out.x = px - r.w / 2;
            out.y = py - r.h / 2;
            return out;
          }
        }
        if (firstHit) out.covered = coverOf(firstHit);
      }
      return out;
    }
    case 'focus': {
      const el = byRef(o.ref) as HTMLElement | null;
      if (!el) return 'stale';
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      el.focus();
      const field = el as HTMLInputElement;
      if (typeof field.select === 'function' && !['checkbox', 'radio', 'file', 'range', 'color'].includes(field.type)) field.select();
      else if (el.isContentEditable) {
        const range = el.ownerDocument.createRange();
        range.selectNodeContents(el);
        const selection = el.ownerDocument.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      const doc = el.ownerDocument;
      let active: Element | null = doc.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      return active === el || within(active ?? el, el) ? 'focused' : 'not focused';
    }
    case 'kind': {
      const el = byRef(o.ref);
      if (!el) return { stale: true };
      const input = el as HTMLInputElement;
      return { tag: tagOf(el), type: tagOf(el) === 'input' ? (input.type || 'text').toLowerCase() : '', role: roleOf(el) ?? '', checked: input.checked === true || el.getAttribute('aria-checked') === 'true', editable: (el as HTMLElement).isContentEditable, line: actLine(el, roleOf(el) ?? 'generic') };
    }
    case 'select': {
      const el = byRef(o.ref) as HTMLSelectElement | null;
      if (!el) return { stale: true };
      if (tagOf(el) !== 'select') return { notList: true };
      const wanted = o.value.split('\n').map((one) => words(one).toLowerCase()).filter((one) => one !== '');
      const options = [...el.options];
      const pick = (want: string): HTMLOptionElement | undefined =>
        options.find((option) => words(option.textContent).toLowerCase() === want) ??
        options.find((option) => option.value.toLowerCase() === want) ??
        options.find((option) => words(option.textContent).toLowerCase().startsWith(want)) ??
        options.find((option) => words(option.textContent).toLowerCase().includes(want));
      const picked = wanted.map(pick);
      if (picked.some((option) => !option)) return { missing: true, options: options.map((option) => words(option.textContent)).slice(0, 40) };
      el.focus();
      if (el.multiple) for (const option of options) option.selected = picked.includes(option);
      else el.value = picked[0]!.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { chosen: picked.map((option) => words(option!.textContent)) };
    }
    case 'check': {
      const el = byRef(o.ref) as HTMLInputElement | null;
      if (!el) return { stale: true };
      const now = el.checked === true || el.getAttribute('aria-checked') === 'true';
      return { now, wanted: o.on };
    }
    case 'quiet': {
      const { quietMs, maxMs } = o;
      return new Promise<boolean>((resolve) => {
        let last = performance.now();
        const began = last;
        const seen = new MutationObserver(() => {
          last = performance.now();
        });
        seen.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        const tick = (): void => {
          const now = performance.now();
          if (now - last >= quietMs || now - began >= maxMs) {
            seen.disconnect();
            resolve(now - last >= quietMs);
            return;
          }
          setTimeout(tick, 25);
        };
        setTimeout(tick, 25);
      });
    }
    case 'active': {
      let el: Element | null = document.activeElement;
      for (let i = 0; i < 10 && el; i += 1) {
        if (el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
        else if (tagOf(el) === 'iframe') {
          const inner = docOf(el);
          if (!inner?.activeElement || inner.activeElement === inner.body) break;
          el = inner.activeElement;
        } else break;
      }
      if (!el || el === document.body || el === document.documentElement) return null;
      return pageRect(el);
    }
    case 'scroll': {
      const top = document.scrollingElement ?? document.documentElement;
      return { x: Math.round(top.scrollLeft), y: Math.round(top.scrollTop), w: Math.round(top.scrollWidth), h: Math.round(top.scrollHeight), vw: innerWidth, vh: innerHeight };
    }
  }
  return null;
}

/** The code that runs the page-side tool with one operation (an expression whose value is the answer). */
export function pageCall(op: PageOp): string {
  return `(${pageTool.toString()})(${JSON.stringify(op)})`;
}
