// DOM helpers for the chrome UI. No innerHTML anywhere: text goes through textContent,
// icons are built from path data with createElementNS.

type Child = Node | string | number | null | undefined | false | Child[];

interface Props {
  class?: string;
  id?: string;
  title?: string;
  type?: string;
  placeholder?: string;
  value?: string;
  disabled?: boolean;
  hidden?: boolean;
  checked?: boolean;
  spellcheck?: boolean;
  tabIndex?: number;
  role?: string;
  dataset?: Record<string, string>;
  /** Inline styles (camelCase property names). */
  style?: Partial<Record<string, string>>;
  attrs?: Record<string, string>;
  on?: Partial<{ [K in keyof HTMLElementEventMap]: (event: HTMLElementEventMap[K]) => void }>;
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.id) el.id = props.id;
  if (props.title !== undefined) el.title = props.title;
  if (props.role) el.setAttribute('role', props.role);
  if (props.tabIndex !== undefined) el.tabIndex = props.tabIndex;
  if (props.hidden) el.hidden = true;
  if (props.dataset) for (const [k, v] of Object.entries(props.dataset)) el.dataset[k] = v;
  if (props.style) for (const [k, v] of Object.entries(props.style)) if (v !== undefined) (el.style as unknown as Record<string, string>)[k] = v;
  if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) el.setAttribute(k, v);
  if (el instanceof HTMLInputElement || el instanceof HTMLButtonElement) {
    if (props.type) el.type = props.type;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLButtonElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    if (props.disabled) el.disabled = true;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    if (props.placeholder !== undefined) el.placeholder = props.placeholder;
    if (props.value !== undefined) el.value = props.value;
    if (props.spellcheck !== undefined) el.spellcheck = props.spellcheck;
  }
  if (el instanceof HTMLInputElement && props.checked !== undefined) el.checked = props.checked;
  if (props.on) {
    for (const [name, listener] of Object.entries(props.on)) {
      if (listener) el.addEventListener(name, listener as EventListener);
    }
  }
  append(el, children);
  // An icon-only button is named by its tooltip without the shortcut and the hint after " · ".
  if (el instanceof HTMLButtonElement && props.title && !el.hasAttribute('aria-label') && !el.textContent?.trim()) {
    el.setAttribute('aria-label', accessibleName(props.title));
  }
  return el;
}

/** "Back ⌘[ · hold for history" → "Back"; "Close Ctrl+W" → "Close". */
function accessibleName(title: string): string {
  return (
    title
      .replace(/\s·.*$/u, '')
      .replace(/\s*[⌃⌥⇧⌘]+\S+$/u, '')
      .replace(/\s*(?:Ctrl|Alt|Shift)(?:\+\S+)+$/u, '')
      .trim() || title
  );
}

function append(parent: Node, children: Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(parent, child);
    else if (child instanceof Node) parent.appendChild(child);
    else parent.appendChild(document.createTextNode(String(child)));
  }
}

/**
 * Makes an element say what `next`, one just made for the same thing, says: its tooltip and label, the classes in
 * `looks`, and of its children those that differ. The element itself stays, and with it a press, a drag, the pointer's
 * hover and the keyboard.
 */
export function bringUpTo(el: HTMLElement, next: HTMLElement, looks: readonly string[]): void {
  for (const name of looks) el.classList.toggle(name, next.classList.contains(name));
  for (const name of ['title', 'aria-label']) {
    const value = next.getAttribute(name);
    if (value === null) el.removeAttribute(name);
    else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }
  const old = [...el.childNodes];
  const fresh = [...next.childNodes];
  fresh.forEach((node, i) => {
    const was = old[i];
    if (!was) el.append(node);
    else if (!was.isEqualNode(node)) was.replaceWith(node);
  });
  for (const extra of old.slice(fresh.length)) extra.remove();
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

const ICONS = {
  globe: 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20Z M2 12h20 M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z',
  terminal: 'M4 17l6-5-6-5 M12 19h8',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z M14 2v6h6',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  filePlus: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z M14 2v6h6 M12 12v6 M9 15h6',
  folderPlus: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z M12 10.5v5 M9.5 13h5',
  foldAll: 'M7 20l5-5 5 5 M7 4l5 5 5-5',
  up: 'M18 15l-6-6-6 6',
  down: 'M6 9l6 6 6-6',
  bookmark: 'M6 3h12v18l-6-4-6 4z',
  code: 'M16 18l6-6-6-6 M8 6l-6 6 6 6',
  bot: 'M12 8V4H8 M4 8h16v12H4z M2 14h2 M20 14h2 M15 13v2 M9 13v2',
  plus: 'M12 5v14 M5 12h14',
  x: 'M18 6 6 18 M6 6l12 12',
  back: 'M19 12H5 M12 19l-7-7 7-7',
  forward: 'M5 12h14 M12 5l7 7-7 7',
  reload: 'M21 12a9 9 0 1 1-2.6-6.4 M21 3v6h-6',
  pin: 'M12 17v5 M9 10.8V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v5.8l2 2.2H7l2-2.2Z',
  download: 'M12 3v12 M7 10l5 5 5-5 M5 21h14',
  chevron: 'M9 18l6-6-6-6',
  sidebar: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z M9 3v18',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 1 0 0-14Z M21 21l-4.3-4.3',
  filter: 'M4 5h16l-6 7.5V19l-4 1.5v-8Z',
  layers: 'M12 3 3 7.5l9 4.5 9-4.5L12 3Z M3 12l9 4.5 9-4.5 M3 16.5 12 21l9-4.5',
  lock: 'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4',
  // Show and hide a masked field's value.
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6Z',
  eyeoff: 'M3 3l18 18 M10.6 5.1A9.9 9.9 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1 M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6 M9.9 9.9a3 3 0 0 0 4.2 4.2',
  alert: 'M12 9v4 M12 17h.01 M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z',
  external: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6 M15 3h6v6 M10 14 21 3',
  power: 'M18.4 6.6a9 9 0 1 1-12.8 0 M12 2v10',
  camera: 'M23 7l-7 5 7 5V7z M1 5h15v14H1z',
  location: 'M12 22s7-7.3 7-12a7 7 0 1 0-14 0c0 4.7 7 12 7 12Z M12 10h.01',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9 M13.7 21a2 2 0 0 1-3.4 0',
  clipboard: 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2 M9 2h6v4H9z',
  monitor: 'M2 3h20v14H2z M8 21h8 M12 17v4',
  stop: 'M6 6h12v12H6z',
  play: 'M8 5.5v13l10-6.5z',
  pause: 'M7 5h3v14H7z M14 5h3v14h-3z',
  rewind: 'M11 18V6l-8.5 6z M21 18V6l-8.5 6z',
  fastForward: 'M13 6v12l8.5-6z M3 6v12l8.5-6z',
  history: 'M3 12a9 9 0 1 0 3-6.7 M3 4v5h5 M12 7v5l3 2',
  command: 'M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z',
  trash: 'M3 6h18 M8 6V4h8v2 M19 6l-1 14H6L5 6 M10 11v6 M14 11v6',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
  layout: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M12 3v18 M3 12h18',
  volume: 'M11 5 6 9H2v6h4l5 4z M15.5 8.5a5 5 0 0 1 0 7 M19 5a9 9 0 0 1 0 14',
  mute: 'M11 5 6 9H2v6h4l5 4z M22 9l-6 6 M16 9l6 6',
  info: 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20z M12 16v-4 M12 8h.01',
  copy: 'M8 8h12v12H8z M16 8V4H4v12h4',
  link: 'M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71 M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  gripv: 'M9 5h.01 M9 12h.01 M9 19h.01 M15 5h.01 M15 12h.01 M15 19h.01',
  columns: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M12 3v18',
  rows: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M3 12h18',
  triple: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M12 3v18 M12 12h9',
  grid: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M12 3v18 M3 12h18',
  single: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  save: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z M17 21v-8H7v8 M7 3v5h8',
  check: 'M20 6 9 17l-5-5',
  branch: 'M6 3v12 M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M18 9a9 9 0 0 1-9 9',
  board: 'M3 4h8v6H3z M13 14h8v6h-8z M7 10v4a3 3 0 0 0 3 3h3',
  /** A speech bubble: a quick chat. */
  chat: 'M4 5h16v11H10l-5 4v-4H4z',
  pointer: 'M5 3l14 8-6.5 1.8L10.5 19z',
  note: 'M4 4h16v10l-6 6H4z M20 14h-6v6',
  square: 'M4 6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z',
  circle: 'M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16Z',
  diamond: 'M12 3l9 9-9 9-9-9z',
  type: 'M5 7V5h14v2 M12 5v14 M9 19h6',
  arrow: 'M5 19 19 5 M10 5h9v9',
  // The agent's own sign: a four-pointed spark.
  spark: 'M12 3c.7 4.9 3.1 8.2 9 9-5.9.8-8.3 4.1-9 9-.7-4.9-3.1-8.2-9-9 5.9-.8 8.3-4.1 9-9Z',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z M5.5 11.5a6.5 6.5 0 0 0 13 0 M12 18v3',
  clip: 'M20.5 11.5l-8.3 8.3a5.4 5.4 0 0 1-7.6-7.6l8.3-8.3a3.6 3.6 0 0 1 5.1 5.1l-8.2 8.2a1.8 1.8 0 0 1-2.6-2.6l7.5-7.5',
  undo: 'M9 14 4 9l5-5 M4 9h10a6 6 0 0 1 0 12h-3',
  quote: 'M10 11H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6a4 4 0 0 1-4 4 M19 11h-4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6a4 4 0 0 1-4 4',
  image: 'M4 5h16v14H4z M4 15l4.5-4.5L13 15l3-3 4 4 M15 9.5h.01',
  pencil: 'M4 20h4L19 9l-4-4L4 16z M13.5 6.5l4 4',
  list: 'M9 6h11 M9 12h11 M9 18h11 M4.5 6h.01 M4.5 12h.01 M4.5 18h.01',
  at: 'M16 12a4 4 0 1 0-1.2 2.8 M16 8v5a2.5 2.5 0 0 0 5 0v-1a9 9 0 1 0-3.5 7.1',
  slash: 'M16 4 8 20',
  minus: 'M5 12h14',
  more: 'M5.5 12h.01 M12 12h.01 M18.5 12h.01',
  // A project's tray: a page with a turned corner in an open tray. Distinct from the folder (a folder of tabs) and the
  // cube (the project itself).
  tray: 'M7.5 12.5V4h6.5l3 3v5.5 M14 4v3h3 M3 12.5h4.5l1.5 2.5h6l1.5-2.5H21V19a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
  // A project: a box holding a repository (the folder is a folder of tabs).
  cube: 'M12 3l8 4.5v9L12 21l-8-4.5v-9z M4 7.5l8 4.5 8-4.5 M12 12v9',
  // Everything open: stacked tabs.
  stack: 'M8 4.5h10.5a1.5 1.5 0 0 1 1.5 1.5v10.5 M5.5 8h10a1.5 1.5 0 0 1 1.5 1.5V19a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 4 19V9.5A1.5 1.5 0 0 1 5.5 8z',
  // Browsing: a compass, distinct from the globe that stands for a page without an icon.
  compass: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z M15.6 8.4l-2.1 5.1-5.1 2.1 2.1-5.1z',
  // Everything: four tiles, distinct from a split's single divided square.
  tiles: 'M4 4h6.5v6.5H4z M13.5 4H20v6.5h-6.5z M4 13.5h6.5V20H4z M13.5 13.5H20V20h-6.5z',
  // Close ordinary pages: a broom for what can come back (the trash is for what cannot be undone).
  broom: 'M21 3l-7.5 7.5 M11.5 8.5l4 4-5 8.4-7.4-7.4z M9.9 12.3 5.6 16 M11.7 14.1 8 18.4',
  sort: 'M7 4v16 M3.5 16.5 7 20l3.5-3.5 M17 20V4 M13.5 7.5 17 4l3.5 3.5',
  // Sort orders: newest first, oldest first, by kind.
  newest: 'M9.5 6a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13z M9.5 9v3.5l2 1.5 M19.5 19V5 M16.5 8l3-3 3 3',
  oldest: 'M9.5 6a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13z M9.5 9v3.5l2 1.5 M19.5 5v14 M16.5 16l3 3 3-3',
  kinds: 'M12 3.5l4.5 7h-9z M7 13.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 1 0 0-7z M13.5 13.5h7v7h-7z',
  // An open lock: what pressing the focus lock does.
  unlock: 'M5 11h14v10H5z M8 11V7a4 4 0 0 1 7.75-1.4',
  arrowup: 'M12 19V5 M5 12l7-7 7 7',
  swap: 'M16 3l4 4-4 4 M20 7H8 M8 21l-4-4 4-4 M4 17h12',
  pip: 'M3 5h18v14H3z M12 11h7v5h-7z',
  // Pointing at parts of a page for an agent (main/page-marks.ts): a dashed box with an arrow into it. Short dashes with
  // wide gaps stay apart at 14 px (a round cap adds 0.9 units at each end).
  inspect: 'M3 5.5V4a1 1 0 0 1 1-1h1.5 M9 3h2 M15 3h1a1 1 0 0 1 1 1v1 M17 9v2 M3 9v2 M3 15v1a1 1 0 0 0 1 1h1 M9 17h2 M11.5 11.5l9 3.4-3.9 1.7-1.7 3.9z',
  // The system's share menu, drawn as macOS draws Share.
  share: 'M8.5 9H6.5a1.5 1.5 0 0 0-1.5 1.5v9A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 17.5 9h-2 M12 3v11 M8.5 6.5 12 3l3.5 3.5',
  reader: 'M4 5h16v14H4z M8 9h8 M8 12h8 M8 15h5',
  archive: 'M3 4h18v4H3z M5 8v12h14V8 M10 12h4',
  calendar: 'M4 5h16v15H4z M4 9h16 M8 3v4 M16 3v4',
  mask: 'M3 8c0-2 2-4 9-4s9 2 9 4c0 6-3 11-9 11S3 14 3 8z M7 10c1-1 3-1 4 0 M13 10c1-1 3-1 4 0',
  moon: 'M20 14a8 8 0 1 1-10-10 6 6 0 0 0 10 10z',
  import: 'M12 3v12 M7 10l5 5 5-5 M4 17v3h16v-3',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z M9 12l2 2 4-4',
  key: 'M14 3a6 6 0 1 0 5.2 9L22 15v3h-3v3h-3v-3l-3.2-3.2A6 6 0 0 0 14 3z M15 8h.01',
  card: 'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M3 10h18 M7 15h3',
  calc: 'M5 3h14v18H5z M8 7h8 M8 11h2 M11 11h2 M14 11h2 M8 14h2 M11 14h2 M14 14h2 M8 17h2 M11 17h5',
  sparkle: 'M12 3v4 M12 17v4 M3 12h4 M17 12h4 M6 6l2 2 M16 16l2 2 M6 18l2-2 M16 8l2-2',
  expand: 'M8 3H5a2 2 0 0 0-2 2v3 M16 3h3a2 2 0 0 1 2 2v3 M8 21H5a2 2 0 0 1-2-2v-3 M16 21h3a2 2 0 0 0 2-2v-3',
  // Focus mode: a window whose top is open, the row gone up.
  topbar: 'M3 10v9a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-9 M8 7l4-4 4 4 M12 3v9',
  palette: 'M12 3a9 9 0 0 0 0 18c1.1 0 1.8-.8 1.8-1.8 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8z M7.5 11.5h.01 M10 7.5h.01 M14.5 7.5h.01',
  bolt: 'M13 2 4 14h7l-1 8 9-12h-7z',
  puzzle: 'M5 7a1 1 0 0 1 1-1h3.5V5a2.5 2.5 0 0 1 5 0v1H18a1 1 0 0 1 1 1v3.5h-1a2.5 2.5 0 0 0 0 5h1V19a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1z',
  bubble: 'M4 5h16v11H9l-5 4z',
  drop: 'M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
} as const;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName, size = 16): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.dataset['icon'] = name;
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.appendChild(path);
  return svg;
}

export function shortenPath(p: string, home?: string): string {
  if (home && p.startsWith(home)) return `~${p.slice(home.length)}`;
  return p;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[i]}`;
}

export function relativeTime(timestamp: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}
