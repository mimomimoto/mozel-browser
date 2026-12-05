// Another app's window for a conversation's field (decision 0010): which of the windows the system lists are
// offered, in which order and by which app, and which one is in front (for the system-wide key). Pure.

/** A window as the system lists it (main/system-windows.ts): front to back. */
export interface SystemWindow {
  /** The system's number for it: Electron's source id is `window:<number>:0`. */
  number: number;
  /** The app that owns it ("Safari"). */
  owner: string;
  pid: number;
  /** 0 for an app's ordinary windows; menus, the Dock, panels of the system lie above. */
  layer: number;
  width: number;
  height: number;
}

export interface WindowChoice {
  id: string;
  /** Its title. */
  name: string;
  /** The app that owns it, where the system said; '' where it did not. */
  app: string;
  /** The app's icon as a small picture (a data address), where Electron had one. */
  icon?: string;
}

/** The system's answer read with care: what is not a window with a number is dropped; at most 200. */
export function parseSystemWindows(text: string): SystemWindow[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: SystemWindow[] = [];
  for (const one of raw.slice(0, 200)) {
    if (!one || typeof one !== 'object') continue;
    const r = one as Record<string, unknown>;
    const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
    const number = num(r['n']);
    const pid = num(r['pid']);
    const layer = num(r['l']);
    if (number === null || pid === null || layer === null || !Number.isInteger(number)) continue;
    out.push({ number, owner: typeof r['o'] === 'string' ? r['o'].slice(0, 80) : '', pid, layer, width: num(r['w']) ?? 0, height: num(r['h']) ?? 0 });
  }
  return out;
}

/** An app's ordinary window of a size one could mean, not Mozel's. */
function anAppsWindow(window: SystemWindow, ownPid: number): boolean {
  return window.layer === 0 && window.pid !== ownPid && window.width >= 80 && window.height >= 60;
}

/**
 * The windows to offer: not Mozel's own, not one without a title (the system's own surfaces), at most 30; front to
 * back where the system said the order (the window one was just in comes first), each with its app.
 */
export function windowChoices(sources: ReadonlyArray<{ id: string; name: string; icon?: string }>, own: ReadonlySet<string>, system: readonly SystemWindow[] = [], ownPid = -1): WindowChoice[] {
  const place = new Map(system.map((window, index) => [`window:${window.number}:0`, { index, window }]));
  const out: Array<WindowChoice & { at: number }> = [];
  sources.forEach((source, index) => {
    const name = source.name.replace(/\s+/g, ' ').trim();
    const known = place.get(source.id);
    if (own.has(source.id) || name === '' || !/^window:\d+:\d+$/.test(source.id) || known?.window.pid === ownPid) return;
    out.push({ id: source.id, name: name.length > 80 ? `${name.slice(0, 79)}…` : name, app: known?.window.owner ?? '', ...(source.icon ? { icon: source.icon } : {}), at: known ? known.index : system.length + index });
  });
  return out
    .sort((a, b) => a.at - b.at)
    .slice(0, 30)
    .map(({ at: _at, ...choice }) => choice);
}

/** The window in front that is not Mozel's (the one the user was looking at when the key was pressed), as Electron's id. */
export function frontWindowId(system: readonly SystemWindow[], ownPid: number): string | null {
  const front = system.find((window) => anAppsWindow(window, ownPid));
  return front ? `window:${front.number}:0` : null;
}

/** How much of a window's text goes with its picture. */
/** What Mozel says when macOS does not let it see other apps' windows (a grant on macOS takes effect at the next start). */
export const SCREEN_REFUSED = 'Mozel may not see other windows: allow it in System Settings › Privacy & Security › Screen Recording, then open Mozel again';

/** How long the windows may take before Mozel says what it waits for (macOS's question is up the first time). */
export const WAIT_SIGN_MS = 300;
/** What Mozel says while the windows have not come: the first time, macOS is asking the user. */
export const WINDOWS_WAITING = 'Waiting for macOS: it may be asking you to allow Screen Recording';

/** What Mozel says when a window's picture goes without its text because macOS does not let Mozel read it yet. */
export const TEXT_REFUSED = 'Its text was not read: allow Mozel in System Settings › Privacy & Security › Accessibility, then open Mozel again';

/**
 * Whether a window's picture goes with a word about its missing text: only on macOS (elsewhere nothing reads the text),
 * and only while Mozel may not read other apps' windows. The first read brings macOS's question up, and the grant
 * takes effect after Mozel is opened again, not in the running app; without a word the picture would go alone and
 * nothing would say why.
 */
export function textNote(platform: string, readable: boolean): string | null {
  return platform === 'darwin' && !readable ? TEXT_REFUSED : null;
}

/**
 * Other apps' windows, asked for before the leave is read. Electron says "denied" for Screen Recording also while macOS
 * has never asked, and it is this request that
 * brings macOS's question up the first time (and puts the app in the list in Settings). Null when the leave is still not
 * there after the request.
 */
export async function windowsAfterAsking<T>(ask: () => Promise<T>, allowed: () => boolean): Promise<T | null> {
  const found = await ask();
  return allowed() ? found : null;
}

export const WINDOW_TEXT_MAX = 20_000;

/**
 * A window's text as the accessibility script printed it (`{"lines": [...]}`): each line once, in reading order (a
 * heading and its text are the same words twice), the window's own title left out, at most `WINDOW_TEXT_MAX`
 * characters. '' when there is none.
 */
export function windowTextFrom(printed: string, title: string): string {
  let lines: unknown;
  try {
    lines = (JSON.parse(printed) as { lines?: unknown }).lines;
  } catch {
    return '';
  }
  if (!Array.isArray(lines)) return '';
  const seen = new Set<string>([title.trim()]);
  const out: string[] = [];
  for (const line of lines) {
    if (typeof line !== 'string') continue;
    const said = line.replace(/\s+\n/g, '\n').trim();
    if (said === '' || seen.has(said)) continue;
    seen.add(said);
    out.push(said);
  }
  const text = out.join('\n');
  return text.length > WINDOW_TEXT_MAX ? `${text.slice(0, WINDOW_TEXT_MAX - 1)}…` : text;
}

/** The window's text as it goes into a message: a fenced block and where it came from. */
export function windowTextBlock(text: string, app: string, title: string): string {
  const fence = text.includes('```') ? '````' : '```';
  return `${fence}\n${text}\n${fence}\n\nThe text of the window “${[app, title].filter(Boolean).join(' — ')}”, read through the system's accessibility.\n`;
}

/** The most rows the card that chooses what a page may see lists (the ask card's schema holds twelve). */
export const SHARE_ROWS_MAX = 12;

/**
 * What a page that asked to see the screen may be given, as rows of the card that chooses (shared/ask.ts
 * `shareQuestion`): each screen, the windows of other apps (front to back, as `windowChoices` gives them), and the
 * page's own tab where it may be offered (`tab`: its title; null where a frame in the page asked). `sources` maps each
 * row's id back to Electron's source. `found` is null while macOS does not let Mozel see the screen: then only the tab.
 */
export function shareRows(
  found: ReadonlyArray<{ id: string; name: string }> | null,
  own: ReadonlySet<string>,
  system: readonly SystemWindow[],
  ownPid: number,
  tab: string | null,
): { rows: Array<{ id: string; label: string; detail?: string }>; sources: Map<string, { id: string; name: string }> } {
  const rows: Array<{ id: string; label: string; detail?: string }> = [];
  const sources = new Map<string, { id: string; name: string }>();
  const screens = (found ?? []).filter((source) => /^screen:\d+:\d+$/.test(source.id)).slice(0, 4);
  screens.forEach((source, index) => {
    const id = `screen-${index}`;
    rows.push({ id, label: screens.length === 1 ? 'Entire Screen' : source.name.trim() || `Screen ${index + 1}` });
    sources.set(id, { id: source.id, name: source.name });
  });
  const room = SHARE_ROWS_MAX - screens.length - (tab !== null ? 1 : 0);
  const windows = windowChoices((found ?? []).filter((source) => source.id.startsWith('window:')), own, system, ownPid).slice(0, Math.max(0, room));
  windows.forEach((window, index) => {
    const id = `window-${index}`;
    rows.push({ id, label: window.app || window.name, ...(window.app ? { detail: window.name } : {}) });
    sources.set(id, { id: window.id, name: window.name });
  });
  if (tab !== null) rows.push({ id: 'tab', label: 'This Tab', ...(tab.trim() ? { detail: tab.trim().slice(0, 160) } : {}) });
  return { rows, sources };
}
