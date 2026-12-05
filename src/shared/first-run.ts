// The first-run setup: one sheet over the first window of a new profile, every choice on it at once.
// What both sides need to agree on, pure: when it is shown, the record kept in the profile (and how a profile that met
// the Welcome before it is read), the hosts' apps and where to get them, what is found on this Mac.

import { HOST_IDS, type AgentHostId } from './agent-hosts.ts';

/**
 * Whether a first start shows the sheet by itself: a packaged app does; a run from source only when asked
 * (`MOZEL_ONBOARDING=1`, which the end-to-end suite of the sheet sets), so that every other suite, each on a fresh
 * profile, starts on the window as before. `MOZEL_ONBOARDING=0` keeps it away everywhere (a smoke run of the package).
 */
export function firstRunWanted(packaged: boolean, flag: string | undefined): boolean {
  if (flag === '0') return false;
  if (flag === '1') return true;
  return packaged;
}

/** What the profile keeps of the sheet (`setup.json`): written the moment it is shown, so that it is said once. */
export interface SetupRecord {
  /** When it was first shown (ms). */
  shownAt: number;
  /** When it was closed, and how: Start Browsing, or Later (Escape, the window closed). */
  endedAt: number | null;
  ended: 'started' | 'later' | null;
}

/** A record read back from disk; null for anything that is not one (the sheet is then shown as if never). */
export function parseSetupRecord(raw: unknown): SetupRecord | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r['shownAt'] !== 'number' || !Number.isFinite(r['shownAt'])) return null;
  const ended = r['ended'] === 'started' || r['ended'] === 'later' ? r['ended'] : null;
  return { shownAt: r['shownAt'], endedAt: typeof r['endedAt'] === 'number' ? r['endedAt'] : null, ended };
}

/**
 * Whether a profile ended the Welcome that came before the sheet (`welcome.json`, 2026-11-28 to 2026-12-04): Start on
 * its last screen, or Skip and Escape. Such a profile has made its first-run choices and never sees the sheet; one
 * that was quit half-way through it (no end written) has not, and does.
 */
export function welcomeWasEnded(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null) return false;
  const r = raw as Record<string, unknown>;
  return typeof r['shownAt'] === 'number' && (r['ended'] === 'finished' || r['ended'] === 'skipped');
}

/** Whether this start shows the sheet: never once it was shown, never after an ended Welcome, else yes. */
export function firstRunShows(setup: unknown, welcome: unknown): boolean {
  return parseSetupRecord(setup) === null && !welcomeWasEnded(welcome);
}

/** Each host's own app on a Mac (its bundle id: main/t3, main/orca open it by the same) and its site. */
export const HOST_APPS: Readonly<Record<AgentHostId, { bundleId: string; site: string }>> = {
  t3: { bundleId: 'com.t3tools.t3code', site: 'https://t3.codes/download' },
  orca: { bundleId: 'com.stablyai.orca', site: 'https://orca.dev' },
};

/** The host apps a test says are installed (`MOZEL_TEST_HOST_APPS=t3,orca`; empty: none): only in a run from source. */
export function hostAppsFromList(list: string): Record<AgentHostId, boolean> {
  const named = new Set(list.split(',').map((one) => one.trim()));
  return Object.fromEntries(HOST_IDS.map((id) => [id, named.has(id)])) as Record<AgentHostId, boolean>;
}

/** Which of the bundle ids an app's Info.plist names (read as text: a binary plist keeps its strings as bytes too). */
export function bundleIdIn(plist: string, ids: readonly string[]): string | null {
  for (const id of ids) {
    const at = plist.indexOf(id);
    if (at === -1) continue;
    // The whole id, not the start of a longer one (com.t3tools.t3code.helper).
    const after = plist.charCodeAt(at + id.length);
    if (Number.isNaN(after) || !/[A-Za-z0-9.-]/.test(String.fromCharCode(after))) return id;
  }
  return null;
}

/** A browser found on this Mac, which of its files are there, and how much each would bring. */
export interface FoundBrowser {
  browser: string;
  bookmarks: boolean;
  history: boolean;
  /** How many of its extensions came from the Chrome Web Store. */
  extensions: number;
  /** What an import of its bookmarks brings (Arc: its spaces' pinned tabs and its favorites), as the import counts them. */
  bookmarkCount: number;
  /** Arc's spaces that hold pages (0 for the others). */
  spaces: number;
  /** The pages of its history an import brings (at most the import's own limit). */
  historyCount: number;
}

/** What the sheet finds on this Mac before it is drawn. */
export interface SetupLook {
  browsers: FoundBrowser[];
  /** Whether each host's app is installed (looked for, never started). */
  hostApps: Record<AgentHostId, boolean>;
  /** A run from source: making Mozel the default browser needs the packaged app (a test may stand in for macOS). */
  packaged: boolean;
}

/** The order the hosts are shown in: connected first, then installed, then the rest (each in HOST_IDS order). */
export function hostOrder(installed: Record<AgentHostId, boolean>, connected: ReadonlySet<AgentHostId>): AgentHostId[] {
  const rank = (id: AgentHostId): number => (connected.has(id) ? 0 : installed[id] ? 1 : 2);
  return [...HOST_IDS].sort((a, b) => rank(a) - rank(b) || HOST_IDS.indexOf(a) - HOST_IDS.indexOf(b));
}

/** The colours the sheet offers beside the default (the rest are in Settings): by preset id, from shared/scheme.ts. */
export const SETUP_COLOURS = ['teal', 'seafoam', 'cerulean', 'indigo', 'rose', 'sand'] as const;

/** How a found browser's line reads: what an import brings, in counts ("412 bookmarks · 9,830 pages of history"). */
export function browserSays(found: FoundBrowser): string {
  const n = (count: number): string => count.toLocaleString('en-US');
  const parts: string[] = [];
  if (found.spaces > 0) parts.push(`${n(found.spaces)} ${found.spaces === 1 ? 'space' : 'spaces'}`);
  if (found.bookmarks) parts.push(`${n(found.bookmarkCount)} ${found.bookmarkCount === 1 ? 'bookmark' : 'bookmarks'}`);
  if (found.history) parts.push(`${n(found.historyCount)} ${found.historyCount === 1 ? 'page' : 'pages'} of history`);
  return parts.join(' · ');
}
