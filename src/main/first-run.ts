// The first-run sheet's side in main: whether this start shows it (once per profile, written the moment it is shown:
// `setup.json`; never for a profile that ended the Welcome before it, `welcome.json`), what is found on this Mac before
// it is drawn (browsers' files and what an import of each would bring, the hosts' apps: looked for, never started), and
// the import from a browser it found, without a file dialog (the page names a browser it was told of, never a path).

import { execFile } from 'node:child_process';
import { access, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HOST_IDS, type AgentHostId } from '../shared/agent-hosts.ts';
import { bundleIdIn, firstRunShows, firstRunWanted, hostAppsFromList, HOST_APPS, parseSetupRecord, type FoundBrowser, type SetupLook } from '../shared/first-run.ts';
import { flattenChromeBookmarks, readArcSidebar } from './bookmarks.ts';
import { listBrowserExtensions } from './browser-extensions.ts';
import { chromiumProfiles, type BrowserProfile } from './browsers.ts';
import { countChromeHistory } from './importers.ts';

export interface FirstRunDeps {
  /** The profile folder. */
  dir: string;
  packaged: boolean;
  env: NodeJS.ProcessEnv;
}

export class FirstRun {
  private readonly file: string;
  private readonly deps: FirstRunDeps;
  /** Asked once a run: the first window shows it, a second window (⌘N) does not. */
  private asked = false;

  constructor(deps: FirstRunDeps) {
    this.deps = deps;
    this.file = path.join(deps.dir, 'setup.json');
  }

  private async readJson(file: string): Promise<unknown> {
    try {
      return JSON.parse(await readFile(file, 'utf8')) as unknown;
    } catch {
      return null;
    }
  }

  /**
   * Whether the window that asks shows the sheet now. The note is written before the answer goes back: a crash or a
   * quit while it is up does not bring it back at the next start (Settings › About opens it again).
   */
  async begin(): Promise<{ show: boolean }> {
    if (this.asked) return { show: false };
    this.asked = true;
    if (!firstRunWanted(this.deps.packaged, this.deps.env['MOZEL_ONBOARDING'])) return { show: false };
    const [setup, welcome] = await Promise.all([this.readJson(this.file), this.readJson(path.join(this.deps.dir, 'welcome.json'))]);
    if (!firstRunShows(setup, welcome)) return { show: false };
    await writeFile(this.file, `${JSON.stringify({ shownAt: Date.now(), endedAt: null, ended: null }, null, 2)}\n`, { mode: 0o600 });
    return { show: true };
  }

  /** It was closed (Start Browsing, or Later): kept beside when it was first shown. */
  async end(started: boolean): Promise<void> {
    const before = parseSetupRecord(await this.readJson(this.file));
    const record = { shownAt: before?.shownAt ?? Date.now(), endedAt: Date.now(), ended: started ? 'started' : 'later' };
    await writeFile(this.file, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  }

  /** The home the browsers' profiles are looked for in (a test's own, in a run from source). */
  private home(): string {
    const test = this.deps.packaged ? undefined : this.deps.env['MOZEL_TEST_BROWSERS_HOME'];
    return test && path.isAbsolute(test) ? test : os.homedir();
  }

  /**
   * The Chrome-family browsers with a profile here, which of their files are there (Arc's sidebar counts as its
   * bookmarks), how much an import of each would bring, and how many extensions from the store they have.
   */
  async browsers(): Promise<FoundBrowser[]> {
    const found: FoundBrowser[] = [];
    for (const profile of chromiumProfiles(process.platform, this.home())) {
      const [bookmarksFile, historyFile] = await Promise.all([this.fileOfProfile(profile, 'bookmarks'), this.fileOfProfile(profile, 'history')]);
      if (!bookmarksFile && !historyFile) continue;
      const [marks, historyCount, extensions] = await Promise.all([
        bookmarksFile ? countBookmarks(bookmarksFile) : { bookmarks: 0, spaces: 0 },
        historyFile ? countChromeHistory(historyFile) : 0,
        listBrowserExtensions(profile.dir).then(
          (all) => all.filter((one) => one.store).length,
          () => 0,
        ),
      ]);
      found.push({ browser: profile.browser, bookmarks: bookmarksFile !== null, history: historyFile !== null, extensions, bookmarkCount: marks.bookmarks, spaces: marks.spaces, historyCount });
    }
    return found;
  }

  /** A browser's profile, by the browser's name as `browsers()` gave it. */
  profileOf(browser: string): BrowserProfile | null {
    return chromiumProfiles(process.platform, this.home()).find((one) => one.browser === browser) ?? null;
  }

  /** A browser's file, by the browser's name as `browsers()` gave it; null when it is not there. */
  async fileOf(browser: string, what: 'bookmarks' | 'history'): Promise<string | null> {
    const profile = this.profileOf(browser);
    return profile ? this.fileOfProfile(profile, what) : null;
  }

  private async fileOfProfile(profile: BrowserProfile, what: 'bookmarks' | 'history'): Promise<string | null> {
    // Arc's bookmarks are its sidebar; its "Bookmarks" file only when it has none.
    if (what === 'bookmarks' && profile.sidebar && (await exists(profile.sidebar))) return profile.sidebar;
    const file = path.join(profile.dir, what === 'bookmarks' ? 'Bookmarks' : 'History');
    return (await exists(file)) ? file : null;
  }

  /** Whether each host's app is installed: by its bundle id, in the Applications folders, then through Spotlight. */
  async hostApps(): Promise<Record<AgentHostId, boolean>> {
    const test = this.deps.packaged ? undefined : this.deps.env['MOZEL_TEST_HOST_APPS'];
    if (test !== undefined) return hostAppsFromList(test);
    const none = Object.fromEntries(HOST_IDS.map((id) => [id, false])) as Record<AgentHostId, boolean>;
    if (process.platform !== 'darwin') return none;
    const ids = HOST_IDS.map((id) => HOST_APPS[id].bundleId);
    const found = new Set<string>();
    for (const folder of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      const names = await readdir(folder).then(
        (all) => all.filter((name) => name.endsWith('.app')),
        () => [] as string[],
      );
      for (const name of names) {
        try {
          const plist = await readFile(path.join(folder, name, 'Contents', 'Info.plist'), 'latin1');
          const id = bundleIdIn(plist, ids);
          if (id) found.add(id);
        } catch {
          /* not an app bundle we can read */
        }
      }
    }
    // An app kept elsewhere (a folder of the user's own): Spotlight knows it by its bundle id.
    for (const id of ids) if (!found.has(id) && (await spotlightHas(id))) found.add(id);
    return Object.fromEntries(HOST_IDS.map((id) => [id, found.has(HOST_APPS[id].bundleId)])) as Record<AgentHostId, boolean>;
  }

  async look(): Promise<SetupLook> {
    const [browsers, hostApps] = await Promise.all([this.browsers(), this.hostApps()]);
    return { browsers, hostApps, packaged: this.deps.packaged };
  }
}

/**
 * What an import of a bookmarks file reads (the same readers browser-import.ts places from): Arc's spaces that hold
 * pages, their pinned tabs and its favorites; a Chrome-family "Bookmarks" file's addresses (at most the import's 500).
 */
export async function countBookmarks(file: string): Promise<{ bookmarks: number; spaces: number }> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return { bookmarks: 0, spaces: 0 };
  }
  const arc = readArcSidebar(raw);
  if (arc) {
    const spaces = arc.spaces.filter((space) => space.bookmarks.length > 0);
    return { bookmarks: spaces.reduce((sum, space) => sum + space.bookmarks.length, 0) + arc.favorites.length, spaces: spaces.length };
  }
  return { bookmarks: flattenChromeBookmarks(raw).length, spaces: 0 };
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/** Spotlight's answer for an app with this bundle id (two seconds at most; nothing when it cannot say). */
function spotlightHas(bundleId: string): Promise<boolean> {
  if (!/^[A-Za-z0-9.-]+$/.test(bundleId)) return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile('mdfind', [`kMDItemCFBundleIdentifier == '${bundleId}'`], { timeout: 2000 }, (error, stdout) => resolve(!error && stdout.split('\n').some((line) => line.endsWith('.app'))));
  });
}
