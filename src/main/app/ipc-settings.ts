// IPC handlers of the app and its settings: the state and Settings, the chrome's shell, shortcuts, privacy, the first
// run and what it imports from other browsers, saved passwords and cards, and the list under a field (fill view).

import path from 'node:path';
import { app, globalShortcut, nativeTheme, shell, clipboard, type WebContents } from 'electron';
import type { EventChannel, EventPayloads, SettingsPage } from '../../shared/ipc.ts';
import type { HistoryStore } from '../history.ts';
import type { IpcRouter } from '../ipc.ts';
import type { Autofill } from '../autofill.ts';
import type { CardStore } from '../cards.ts';
import type { FillView } from '../fill-view.ts';
import { broughtFrom, extensionQuestion, type About } from '../../shared/ask.ts';
import { readFile } from 'node:fs/promises';
import { readChromeHistory, parsePasswordCsv, findHistoryFiles } from '../importers.ts';
import type { installCrashLog } from '../crashlog.ts';
import type { Updater } from '../updater.ts';
import type { Blocker } from '../blocker.ts';
import type { RequestPath } from '../request-path.ts';
import { generatePassword, type PasswordStore } from '../passwords.ts';
import { isLoopback } from '../password-match.ts';
import type { SecretClipboard } from '../secret-clipboard.ts';
import type { Unlock } from '../unlock.ts';
import type { PermissionBroker } from '../permissions.ts';
import type { SiteIcons } from '../site-icons.ts';
import type { PtyManager } from '../pty.ts';
import { isDev } from '../security.ts';
import { findBookmarkFiles } from '../bookmarks.ts';
import { importBrowserBookmarks, importChromeBookmarks, type ImportPlace } from '../browser-import.ts';
import { findBrowserExtension, listBrowserExtensions } from '../browser-extensions.ts';
import type { ExtensionManager } from '../extensions.ts';
import { chromiumProfiles } from '../browsers.ts';
import { externalUrlCame } from '../external.ts';
import { FirstRun } from '../first-run.ts';
import type { SettingsStore } from '../settings.ts';
import type { ConversationViews } from '../conversation-views.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { WindowSet, ChromeWindow } from '../window-set.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import type { WindowParts } from './types.ts';
import { stableFeed } from './stable-feed.ts';
import type { AppAsker } from './window-making.ts';

/** What these handlers need from bootstrap. */
interface SettingsHandlerDeps {
  readonly userData: string;
  readonly crash: Awaited<ReturnType<typeof installCrashLog>>;
  readonly settings: SettingsStore;
  readonly history: HistoryStore;
  readonly state: AppState;
  readonly webSes: Electron.Session;
  readonly windows: WindowSet<WindowParts>;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly conversations: ConversationViews;
  readonly hosts: AgentHostRegistry;
  readonly openDialog: (options: Electron.OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>;
  readonly asker: AppAsker;
  readonly broker: PermissionBroker;
  readonly siteIcons: SiteIcons;
  readonly blocker: Blocker;
  readonly requestPath: RequestPath;
  readonly autofill: Autofill | null;
  readonly tabs: TabManager;
  readonly applySummon: (accelerator: string | null, floatKey?: string | null, shotKey?: string | null) => void;
  readonly pty: PtyManager;
  readonly syncDoor: () => Promise<void>;
  readonly passwords: PasswordStore;
  readonly secrets: SecretClipboard;
  readonly copiedNote: string;
  readonly unlock: Unlock;
  readonly pageUrlOf: (itemId: string) => string;
  readonly fillPassword: (itemId: string, id?: string) => Promise<boolean>;
  readonly showPasswordMenu: (itemId: string, x: number, y: number) => Promise<void>;
  readonly cards: CardStore;
  readonly announceScheme: () => void;
  readonly openSettingsAt: (section: SettingsPage, heading?: string) => void;
  readonly router: IpcRouter;
  copyAbout: About;
  readonly applyMenu: () => void;
  readonly sweepClear: () => Promise<void>;
  readonly notesDir: () => string;
  readonly updater: Updater;
  readonly fromChromePage: (sender: WebContents) => void;
  readonly extensions: ExtensionManager;
}

/**
 * Registers the settings' handlers; returns how a window starts and stops recording a shortcut.
 */
export function registerSettingsHandlers(deps: SettingsHandlerDeps) {
  const {
    userData, crash, settings, history, state, webSes, windows, cur, send, conversations, hosts, openDialog, asker, broker, siteIcons, blocker, requestPath, autofill, tabs,
    applySummon, pty, syncDoor, passwords, secrets, copiedNote, unlock, pageUrlOf, fillPassword,
    showPasswordMenu, cards, announceScheme, openSettingsAt, router,
  } = deps;
  router.handle('state:get', (_request, { sender }) => windows.stateFor(sender));
  router.handle('app:info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node,
    homeDir: app.getPath('home'),
    notesDir: deps.notesDir(),
    dev: isDev,
    packaged: app.isPackaged,
    uncleanExit: crash.uncleanExit,
    stableFeed,
  }));
  router.handle('settings:get', () => settings.get());
  // How the chrome was left. Saved for the next start; nobody else needs to hear of it.
  router.handle('shell:set', async (patch, { sender }) => {
    // A sidebar folded away peeks from now on, one pinned does not: its sheet is made ready, or let go.
    const sheets = windows.ofContents(sender)?.parts?.sheets;
    // (What the window has no room for says so by itself: `sheet:folded`.)
    if (sheets && patch.sidebar !== undefined) sheets.left.expect(patch.sidebar !== 'full');
    if (sheets && patch.projects !== undefined) sheets.right.expect(patch.projects !== 'full');
    await settings.setShell(patch);
    // Focus mode is the window's own, as the shape of its sidebars is: only this page lays its top row away.
    if (patch.focusMode !== undefined) windows.ofContents(sender)?.parts?.topReveal.setOn(patch.focusMode);
  });
  router.handle('shell:top-hold', ({ reason, on }, { sender }) => {
    deps.fromChromePage(sender);
    windows.ofContents(sender)?.parts?.topReveal.hold(reason, on);
  });
  // The window's own buttons stand over the sidebar's top row: while the sidebar is away they go too, and they come
  // back with it, when it is pinned or peeks, as Arc has them. Windows and Linux keep their caption buttons.
  router.handle('window:buttons', ({ visible }, { sender }) => {
    deps.fromChromePage(sender);
    const chrome = windows.ofContents(sender);
    if (process.platform === 'darwin' && chrome && !chrome.win.isDestroyed()) chrome.win.setWindowButtonVisibility(visible);
  });
  router.handle('settings:set', async (patch) => {
    const before = settings.get();
    const next = await settings.update(patch);
    nativeTheme.themeSource = next.theme;
    if (next.uiScale !== before.uiScale) {
      for (const chrome of windows.all()) chrome.main.setUiScale(next.uiScale);
      conversations.rescale();
    }
    blocker.setEnabled(next.blockTrackers);
    if (next.blockTrackers !== before.blockTrackers) await requestPath.changed();
    if (next.darkSites !== before.darkSites) tabs.refreshDark();
    if (next.summonShortcut !== before.summonShortcut || next.floatShortcut !== before.floatShortcut || next.windowShotShortcut !== before.windowShotShortcut) applySummon(next.summonShortcut, next.floatShortcut, next.windowShotShortcut);
    if (JSON.stringify(next.shortcuts) !== JSON.stringify(before.shortcuts) || JSON.stringify(next.scriptKeys) !== JSON.stringify(before.scriptKeys)) deps.applyMenu();
    if (JSON.stringify(next.updates) !== JSON.stringify(before.updates)) deps.updater.configure(next.updates);
    if (next.agentTools !== before.agentTools) await syncDoor();
    if (next.t3 !== before.t3) {
      hosts.get('t3')?.setEnabled(next.t3);
      send('hosts:update', hosts.cards());
    }
    if (next.orca !== before.orca) {
      hosts.get('orca')?.setEnabled(next.orca);
      send('hosts:update', hosts.cards());
    }
    // The switch holds at once for the hosts' conversations too, not at their next change of state.
    // A new rule for settled tasks' worktrees holds at once, not at the next look.
    if (next.clearSettledAfterDays !== before.clearSettledAfterDays) void deps.sweepClear();
    send('settings:changed', next);
    announceScheme();
    return next;
  });

  // The Shortcuts page waits for a key: the menu bar does not answer to it meanwhile, nor do the keys that work from any
  // app (the system would take them before the page sees them). Off again by itself when the window loses the keyboard or
  // closes, or the page starts anew.
  const setRecording = (on: boolean, chrome = cur()): void => {
    globalShortcut.setSuspended(on);
    if (chrome && !chrome.win.isDestroyed() && !chrome.win.webContents.isDestroyed()) chrome.win.webContents.setIgnoreMenuShortcuts(on);
  };
  router.handle('shortcuts:recording', ({ on }, { sender }) => {
    deps.fromChromePage(sender);
    setRecording(on);
  });

  router.handle('space:create', ({ name, private: isPrivate }) => ({ spaceId: state.createSpace(name, isPrivate ?? false).id }));
  router.handle('privacy:clear', async ({ cookies, cache, storage }) => {
    const storages: Array<'cookies' | 'localstorage' | 'indexdb' | 'serviceworkers' | 'cachestorage' | 'filesystem'> = [];
    if (cookies) storages.push('cookies');
    if (storage) storages.push('localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'filesystem');
    if (storages.length > 0) await webSes.clearStorageData({ storages });
    // A name and password given to a server itself (HTTP) are kept by the engine, not as a cookie.
    if (cookies) await webSes.clearAuthCache();
    if (cache) await webSes.clearCache();
    send('toast', { message: 'Browsing data cleared' });
  });
  router.handle('privacy:permissions', () => broker.listDecisions());
  router.handle('privacy:reset-scheme', ({ scheme, origin }) => broker.resetScheme(scheme, origin));
  router.handle('favorites:import', async () => {
    const found = await findBookmarkFiles();
    const result = await openDialog({
      title: 'Import favorites',
      message: found.length ? `Found: ${found.map((f) => f.browser).join(', ')}. Choose a browser's “Bookmarks” file.` : 'Choose a Chrome-family “Bookmarks” file',
      ...(found[0] ? { defaultPath: found[0].file } : {}),
      properties: ['openFile', 'showHiddenFiles'],
    });
    const file = result.filePaths[0];
    if (result.canceled || !file) return null;
    // A browser's own profile is read as its card reads it (Arc's "Bookmarks" file is not what Arc shows: its sidebar
    // is).
    const profile = chromiumProfiles().find((one) => path.join(one.dir, 'Bookmarks') === file);
    const browser = profile?.browser ?? (path.basename(file) === 'StorableSidebar.json' ? 'Arc' : path.basename(path.dirname(path.dirname(file))));
    const done = profile ? await importBrowserBookmarks(profile, importPlace) : await importChromeBookmarks(file, browser, importPlace);
    return { ...done, browser };
  });
  /**
   * What an import of another browser's bookmarks places into (main/browser-import.ts): the state's own methods; a
   * space made for Arc's spaces stays out of sight, and a page's icon Mozel saw already is taken (no request for it).
   */
  const importPlace: ImportPlace = {
    activeSpaceId: () => state.getActiveSpace().id,
    spaces: () => state.listSpaces().map((space) => ({ id: space.id, name: space.name, private: space.private })),
    addSpace: (name) => state.addSpace(name).id,
    bookmarks: (spaceId) => state.listBookmarks(spaceId),
    addBookmark: (url, title, favicon, folder, spaceId) => void state.addBookmark(url, title, favicon, folder, undefined, spaceId),
    favorites: () => state.allFavorites(),
    addFavorite: (url, title, favicon, spaceId) => void state.addFavorite(url, title, favicon, spaceId),
    knownIcon: (url) => siteIcons.of(url),
  };
  // The first-run sheet: asked by the first window once it has drawn; it reads only what it found itself.
  const firstRun = new FirstRun({ dir: userData, packaged: app.isPackaged, env: process.env });
  router.handle('setup:begin', async () => ({ ...(await firstRun.begin()), link: externalUrlCame() }));
  router.handle('setup:end', ({ started }) => firstRun.end(started));
  router.handle('setup:look', () => firstRun.look());
  router.handle('setup:import', async ({ browser, what }) => {
    const here = importPlace.activeSpaceId();
    if (what === 'bookmarks') {
      const profile = firstRun.profileOf(browser);
      if (!profile || !(await firstRun.fileOf(browser, 'bookmarks'))) throw new Error(`${browser}’s bookmarks were not found on this Mac`);
      return importBrowserBookmarks(profile, importPlace, here);
    }
    const file = await firstRun.fileOf(browser, what);
    if (!file) throw new Error(`${browser}’s ${what} were not found on this Mac`);
    return { imported: history.importEntries(await readChromeHistory(file)), folders: 0, favorites: 0, spaces: [], into: null, icons: 0, over: 0 };
  });
  // Settings' import: the browsers found here, as the first-run sheet finds them, and the extensions of one of them.
  // Only the chrome page asks (what other browsers hold is read for it alone).
  router.handle('import:browsers', (_payload, { sender }) => {
    deps.fromChromePage(sender);
    return firstRun.browsers();
  });
  router.handle('import:extensions', async ({ browser }, { sender }) => {
    deps.fromChromePage(sender);
    const profile = firstRun.profileOf(browser);
    if (!profile) throw new Error(`${browser} was not found on this Mac`);
    return { browser, extensions: await listBrowserExtensions(profile.dir) };
  });
  // One of those that did not come from the Chrome Web Store: named by the browser and its id there, never by a path.
  // Main finds its folder in that browser's profile (or the unpacked folder the browser recorded), copies it or uses it
  // in place, and adds it once the user has seen what it can do. Nothing is sent anywhere for it.
  router.handle('ext:bring', async ({ browser, id }, { sender }) => {
    deps.fromChromePage(sender);
    const profile = firstRun.profileOf(browser);
    if (!profile) throw new Error(`${browser} was not found on this Mac`);
    const source = await findBrowserExtension(profile, id);
    const { added, summary } = await deps.extensions.bring(source, async (found, newId) => (await asker.ask(extensionQuestion(found, broughtFrom(source.way, browser, newId)), { at: 'window' }, { fromChrome: true }))?.action === 'add');
    if (added) send('toast', { message: `Added ${summary.name}` });
    return { added };
  });
  router.handle('term:paste-paths', ({ sessionId, paths }) => pty.write(sessionId, paths));
  router.handle('blocker:status', () => blocker.status());
  router.handle('item:popout', ({ itemId }) => tabs.popout(itemId));
  router.handle('item:popin', ({ itemId }) => tabs.popin(itemId));
  router.handle('pw:list', () => ({ available: passwords.available(), entries: passwords.list() }));
  router.handle('pw:for-tab', async ({ itemId }) => (await passwords.forPage(pageUrlOf(itemId))).map((match) => match.entry));
  router.handle('pw:fill', async ({ itemId, id }) => ({ ok: await fillPassword(itemId, id) }));
  router.handle('pw:save', ({ host, username, password, insecure }) => passwords.save(host, username, password, insecure === true));
  router.handle('pw:remove', ({ id }) => passwords.remove(id));
  router.handle('pw:edit', ({ id, host, username, account }) => passwords.edit(id, { host, username, account }));
  router.handle('pw:import-csv', async () => {
    if (!passwords.probe()) throw new Error('Encryption is not available (Keychain access was denied)');
    const result = await openDialog({ title: 'Import passwords from a CSV export', properties: ['openFile'], filters: [{ name: 'CSV', extensions: ['csv'] }] });
    const file = result.filePaths[0];
    if (result.canceled || !file) return null;
    const rows = parsePasswordCsv(await readFile(file, 'utf8'));
    // Another file than the one meant: nothing is said of its Trash.
    if (rows.length === 0) throw new Error(`${path.basename(file)} holds no passwords: it needs the columns url, username and password`);
    const logins: Array<Parameters<PasswordStore['saveAll']>[0][number]> = [];
    let skipped = 0;
    for (const row of rows) {
      let page: URL;
      try {
        page = new URL(row.url.includes('://') ? row.url : `https://${row.url}`);
      } catch {
        skipped += 1;
        continue;
      }
      // Logins of web pages only (an export also lists apps: android://…).
      if (!page.hostname || (page.protocol !== 'https:' && page.protocol !== 'http:')) {
        skipped += 1;
        continue;
      }
      logins.push({ host: page.hostname, username: row.username, password: row.password, insecure: page.protocol === 'http:' && !isLoopback(page.hostname) });
    }
    const imported = await passwords.saveAll(logins);
    skipped += logins.length - imported;
    send('toast', { message: `Imported ${imported} password${imported === 1 ? '' : 's'}${skipped ? ` (${skipped} skipped)` : ''}` });
    // The export is the passwords in clear text: where it is, said, and a way to put it in the Trash. Mozel kept no copy of it.
    void asker
      .ask(
        {
          kind: 'guard',
          raised: 'you',
          icon: 'trash',
          title: ['The CSV file still holds every password in clear text'],
          detail: ['It is at ', { site: file }, '. Mozel read it and kept no copy.'],
          note: 'Move it to the Trash, then empty the Trash.',
          remember: null,
          actions: [
            { id: 'keep', label: 'Keep It', role: 'out' },
            { id: 'show', label: 'Show in Finder', role: 'other' },
            { id: 'trash', label: 'Move to Trash', role: 'go' },
          ],
          start: 'go',
        },
        { at: 'window' },
      )
      .then(async (answer) => {
        if (answer?.action === 'show') shell.showItemInFolder(file);
        else if (answer?.action === 'trash') {
          await shell.trashItem(file);
          send('toast', { message: 'Moved the CSV to the Trash: empty the Trash to be rid of it' });
        }
      })
      .catch((err: unknown) => send('toast', { message: err instanceof Error ? err.message : 'The file was not moved' }));
    return { imported, skipped };
  });
  router.handle('history:import', async () => {
    const found = await findHistoryFiles();
    const result = await openDialog({
      title: 'Import history',
      message: found.length ? `Found: ${found.map((f) => f.browser).join(', ')}. Choose a browser's “History” file.` : 'Choose a Chrome-family “History” file',
      ...(found[0] ? { defaultPath: found[0].file } : {}),
      properties: ['openFile', 'showHiddenFiles'],
    });
    const file = result.filePaths[0];
    if (result.canceled || !file) return null;
    const visits = await readChromeHistory(file);
    const imported = history.importEntries(visits);
    const browser = found.find((f) => f.file === file)?.browser ?? path.basename(path.dirname(path.dirname(file)));
    return { imported, browser };
  });
  router.handle('pw:copy', async ({ id, what, anchor }) => {
    const entry = passwords.list().find((e) => e.id === id);
    if (!entry) throw new Error('Unknown entry');
    if (what === 'username') {
      // A name is no secret: it is shown in the list, and copying it opens nothing.
      await clipboard.writeText(entry.username);
      send('toast', { message: 'Username copied' });
      return;
    }
    // The system's sheet reads "Mozel is trying to <this>."
    deps.copyAbout = anchor ? { at: 'element', token: anchor } : { at: 'window' };
    if (!(await unlock.request(`copy the password for ${entry.username || '(no username)'} at ${entry.host}`))) {
      send('toast', { message: 'Not copied' });
      return;
    }
    const credential = passwords.reveal(id);
    if (!credential) throw new Error('Unknown entry');
    await secrets.copy(credential.password);
    send('toast', { message: copiedNote });
  });
  router.handle('pw:generate', () => ({ password: generatePassword() }));
  router.handle('pw:menu', ({ itemId, x, y }) => showPasswordMenu(itemId, x, y));
  router.handle('pw:never', () => ({ hosts: passwords.neverList() }));
  router.handle('pw:never-remove', ({ host }) => passwords.setNever(host, false));
  router.handle('card:list', () => ({ available: cards.available(), cards: cards.list() }));
  router.handle('card:save', ({ number, name, expMonth, expYear, nickname }) => cards.save({ number, name, expMonth, expYear, ...(nickname !== undefined ? { nickname } : {}) }));
  router.handle('card:remove', ({ id }) => cards.remove(id));
  router.handle('card:reveal', async ({ id, anchor }) => {
    const card = cards.list().find((c) => c.id === id);
    if (!card) throw new Error('Unknown card');
    deps.copyAbout = anchor ? { at: 'element', token: anchor } : { at: 'window' };
    if (!(await unlock.request(`show the number of the ${card.brand} card ending in ${card.last4}`, { title: 'Show the card number?', deed: 'Show' }))) {
      send('toast', { message: 'Not shown' });
      return null;
    }
    const opened = cards.reveal(id);
    return opened ? { number: opened.number } : null;
  });
  // A fill view's own: only such a view may say these (each window has one; its calls run as that window's).
  const fromFillView = (sender: WebContents): FillView => {
    const view = windows.ofContents(sender)?.parts?.fillView;
    if (!view?.owns(sender)) throw new Error('Rejected: not the fill view');
    return view;
  };
  router.handle('fill:ready', (_request, { sender }) => {
    fromFillView(sender).markReady();
  });
  router.handle('fill:pick', ({ id, index }, { sender }) => {
    fromFillView(sender);
    autofill?.picked(id, index);
  });
  router.handle('fill:close', ({ id }, { sender }) => {
    fromFillView(sender);
    autofill?.closed(id);
  });
  router.handle('fill:manage', ({ id }, { sender }) => {
    fromFillView(sender);
    if (!autofill?.current(id)) return;
    autofill.hideList();
    openSettingsAt('Passwords');
  });

  return { setRecording };
}
