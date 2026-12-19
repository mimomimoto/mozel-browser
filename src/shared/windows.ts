// Another app's window for a conversation's field: which of the system's windows are offered, in which order and with
// which app, and which one is in front (for the system-wide key). Pure.

/** A window as the system lists it (main/system-windows.ts), front to back. */
export interface SystemWindow {
  /** The system's window number: Electron's source id is `window:<number>:0`. */
  number: number;
  /** The app that owns it ("Safari"). */
  owner: string;
  pid: number;
  /** 0 for an app's ordinary windows; menus, the Dock and system panels are above. */
  layer: number;
  width: number;
  height: number;
}

export interface WindowChoice {
  id: string;
  name: string;
  /** The owning app, when the system said; '' otherwise. */
  app: string;
  /** The app's icon as a data URL, when Electron had one. */
  icon?: string;
}

/** Parses the system's list defensively: entries that are not numbered windows are dropped; at most 200. */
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

/** An ordinary window of another app, large enough to mean something. */
function anAppsWindow(window: SystemWindow, ownPid: number): boolean {
  return window.layer === 0 && window.pid !== ownPid && window.width >= 80 && window.height >= 60;
}

/**
 * The windows to offer: not Mozel's, not untitled (system surfaces), at most 30; front to back where the system gave the
 * order (the window just used comes first), each with its app.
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

/** The frontmost window that is not Mozel's (what the user was looking at when the key was pressed), as Electron's id. */
export function frontWindowId(system: readonly SystemWindow[], ownPid: number): string | null {
  const front = system.find((window) => anAppsWindow(window, ownPid));
  return front ? `window:${front.number}:0` : null;
}

/** Shown when macOS does not let Mozel see other apps' windows (a grant takes effect at the next start). */
export const SCREEN_REFUSED = 'Mozel may not see other windows: allow it in System Settings › Privacy & Security › Screen Recording, then open Mozel again';

/** How long to wait for the windows before saying what Mozel waits for (macOS asks the first time). */
export const WAIT_SIGN_MS = 300;
/** Shown while the windows have not arrived: the first time, macOS is asking the user. */
export const WINDOWS_WAITING = 'Waiting for macOS: it may be asking you to allow Screen Recording';

/** Shown when a window's picture goes without its text because macOS does not let Mozel read it yet. */
export const TEXT_REFUSED = 'Its text was not read: allow Mozel in System Settings › Privacy & Security › Accessibility, then open Mozel again';

/**
 * Whether a window's picture gets a note about its missing text: only on macOS (nothing reads the text elsewhere) and
 * only while Mozel may not read other apps' windows. The first read triggers macOS's prompt, and the grant takes effect
 * only after a restart; without the note the picture would go alone with no reason given.
 */
export function textNote(platform: string, readable: boolean): string | null {
  return platform === 'darwin' && !readable ? TEXT_REFUSED : null;
}

/**
 * Requests other apps' windows before checking permission. Electron reports Screen Recording as "denied" also before
 * macOS has ever asked, and this request is what makes macOS ask the first time (and adds the app to the list in
 * Settings). Null when permission is still missing after the request.
 */
export async function windowsAfterAsking<T>(ask: () => Promise<T>, allowed: () => boolean): Promise<T | null> {
  const found = await ask();
  return allowed() ? found : null;
}

/** The most characters of another app's window text handed to a conversation. */
export const WINDOW_TEXT_MAX = 20_000;

/**
 * A window's text as the accessibility script printed it (`{"lines": [...]}`): each line once in reading order (a
 * heading and its text are often the same words), the window's own title left out, at most `WINDOW_TEXT_MAX`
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

/** The window's text as it goes into a message: a fenced block with its source. */
export function windowTextBlock(text: string, app: string, title: string): string {
  const fence = text.includes('```') ? '````' : '```';
  return `${fence}\n${text}\n${fence}\n\nThe text of the window “${[app, title].filter(Boolean).join(' — ')}”, read through the system's accessibility.\n`;
}

/** The most rows the screen-share chooser lists (the ask card's schema allows twelve). */
export const SHARE_ROWS_MAX = 12;

/**
 * What a page that asked to see the screen may be given, as rows of the chooser (shared/ask.ts `shareQuestion`): each
 * screen, other apps' windows (as `windowChoices` orders them), and the page's own tab where allowed (`tab`: its title;
 * null when a frame asked). `sources` maps each row id back to Electron's source. `found` is null while macOS does not
 * let Mozel see the screen: then only the tab is offered.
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
