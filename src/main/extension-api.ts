// More of Chrome's extension API than Electron has: tabs, windows, menus, the button's badge and click, cookies,
// notifications, navigation events. It comes from electron-chrome-extensions, which opens a channel between extensions
// and the main process that Mozel did not write. What the engine has itself is left to it (alarms, declarativeNetRequest,
// webRequest, offscreen, idle, scripting, storage); requests need more for that, main/request-path.ts.
//
// What Mozel does about that channel:
// - Every message is checked first (extension-guard.ts): it must come from a frame or service worker of the extension it
//   names; the package takes the caller's word for that. The package registers its handlers for frames once and for each
//   extension's service worker when it starts: both registrations are intercepted here and put behind the guard.
// - The package registers a preload for every frame and service worker of the web session (Electron has no narrower
//   way). Its own copy runs in every service worker, a web site's too, and exposes its channel there. Mozel registers a
//   copy instead (scripts/build.mjs) that checks whose world it is and does nothing in a web page or a site's worker. In
//   an extension's own page and worker the channel stays reachable by the extension's code, which is why the guard
//   matters.
// - Tab requests follow Mozel's own rules: an address loads only if a tab may show it, a window is a tab, and Mozel's
//   window is never closed.
// - Programs on this computer (native messaging) are Mozel's own part: native-hosts.ts, and in the preload what
//   scripts/extension-preload.mjs puts in the package's place.
// - Downloads are Mozel's own (extension-downloads.ts), and so is what Chrome does when it installs, updates or starts
//   an extension: the events that say so, and the lists of rules its manifest turns on. The extension's side of both is
//   src/preload/extension-world.ts.
// docs/SECURITY.md, "Extensions".

import path from 'node:path';
import { app, ipcMain, WebContentsView, type BaseWindow, type Extension, type ContextMenuParams, type IpcMainEvent, type IpcMainInvokeEvent, type IpcMainServiceWorkerInvokeEvent, type MenuItem, type Session, type WebContents } from 'electron';
import { ElectronChromeExtensions } from 'electron-chrome-extensions';
import type { DownloadManager } from './downloads.ts';
import { ExtensionDownloads } from './extension-downloads.ts';
import { crxRefusal } from './extension-guard.ts';
import type { ExtensionManager } from './extensions.ts';
import { NativeHosts, type Asker } from './native-hosts.ts';
import { secureWebPreferences } from './security.ts';

interface ExtensionApiDeps {
  session: Session;
  partition: string;
  /** The window extensions are told their tabs are in: the active chrome window; null when none is open. */
  window: () => BaseWindow | null;
  /** Mozel's chrome page in that window (the package is told the buttons live there). */
  chrome: () => WebContents | null;
  /** The package's preload as scripts/build.mjs writes it: limited to extensions' own worlds. */
  preload: string;
  /** A new tab for an extension; null when the address may not be shown in a tab. */
  createTab: (url: string, active: boolean) => WebContents | null;
  selectTab: (contents: WebContents) => void;
  /** Closes the tab of these contents, as its close button would. */
  closeTab: (contents: WebContents) => void;
  /** A button's state changed (badge, title, popup): the buttons are redrawn. */
  onActions: () => void;
  downloads: DownloadManager;
  /** What Mozel knows of each extension: what it was told, which lists are due (main/extensions.ts). */
  life: Pick<ExtensionManager, 'news' | 'noteTold' | 'takeStart' | 'listsDue' | 'noteLists' | 'syncInLocal' | 'noteSyncCleared'>;
}

/** The part of the package that sends an event to the extensions that listen, waking a worker that sleeps. */
interface EventRouter {
  sendEvent: (extensionId: string | undefined, event: string, ...args: unknown[]) => void;
}
/** Its list of windows and tabs. */
interface TabStore {
  windows: Set<BaseWindow>;
  lastFocusedWindowId?: number;
  windowDetailsCache: Map<number, unknown>;
  addWindow: (window: BaseWindow) => void;
  getLastFocusedWindow: () => BaseWindow | null | undefined;
  on: (event: 'tab-removed', listener: () => void) => unknown;
}
/** The items extensions added to the context menu, by extension and by the item's own id. */
type Menus = Map<string, Map<unknown, Record<string, unknown>>>;

interface ActionState {
  badge: string;
  title: string | null;
  /** The popup for the front tab when the extension set one other than its manifest's; '' when it removed it. */
  popup: string | null;
}

type Handler = (event: IpcMainInvokeEvent | IpcMainEvent, ...args: unknown[]) => unknown;

/**
 * The package's channels that carry extension requests. On a service worker's own channel it also listens under other
 * names (native messaging, by the name of a connection it made): those are left alone.
 */
const ASKING = new Set(['crx-msg', 'crx-msg-remote', 'crx-add-listener', 'crx-remove-listener']);
/** What an extension may change of an item it added to the context menu. */
const MENU_PROPS = new Set(['checked', 'contexts', 'documentUrlPatterns', 'enabled', 'parentId', 'targetUrlPatterns', 'title', 'type', 'visible']);
/** What an extension asks of a program on this computer: Mozel answers it itself. */
const NATIVE = new Set<unknown>(['runtime.connectNative', 'runtime.disconnectNative', 'runtime.sendNativeMessage']);

/** The address of the frame that sent a message. */
function senderUrl(event: IpcMainInvokeEvent | IpcMainEvent): string {
  try {
    return event.senderFrame?.url ?? '';
  } catch {
    // The frame is gone.
    return '';
  }
}

/** The frame or the service worker that asks, as native-hosts.ts speaks to it. */
function askerOf(event: IpcMainInvokeEvent | IpcMainServiceWorkerInvokeEvent, session: Session): Asker | null {
  const nobody = { hold: () => () => undefined };
  if ('serviceWorker' in event) {
    const worker = event.serviceWorker;
    return {
      send: (channel, ...args) => {
        if (!worker.isDestroyed()) worker.send(channel, ...args);
      },
      on: (channel, listener) => {
        const heard = (_event: unknown, message: unknown): void => listener(message);
        worker.ipc.on(channel, heard);
        return () => void worker.ipc.off(channel, heard);
      },
      onGone: (listener) => {
        const changed = (details: { versionId: number; runningStatus: string }): void => {
          if (details.versionId === event.versionId && details.runningStatus === 'stopped') listener();
        };
        session.serviceWorkers.on('running-status-changed', changed);
        return () => void session.serviceWorkers.off('running-status-changed', changed);
      },
      hold: () => {
        const task = worker.startTask();
        return () => task.end();
      },
    };
  }
  const frame = event.senderFrame;
  const contents = event.sender;
  if (!frame) return null;
  return {
    ...nobody,
    send: (channel, ...args) => {
      if (!contents.isDestroyed() && !frame.isDestroyed()) frame.send(channel, ...args);
    },
    on: (channel, listener) => {
      const heard = (_event: unknown, message: unknown): void => listener(message);
      const ipc = frame.ipc;
      ipc.on(channel, heard);
      return () => void ipc.off(channel, heard);
    },
    onGone: (listener) => {
      const looked = (): void => {
        if (contents.isDestroyed() || frame.isDestroyed()) listener();
      };
      const gone = (): void => listener();
      contents.on('did-frame-navigate', looked);
      contents.on('destroyed', gone);
      contents.on('render-process-gone', gone);
      return () => {
        if (contents.isDestroyed()) return;
        contents.off('did-frame-navigate', looked);
        contents.off('destroyed', gone);
        contents.off('render-process-gone', gone);
      };
    },
  };
}

export class ExtensionApi {
  private readonly api: ElectronChromeExtensions;
  private readonly deps: ExtensionApiDeps;
  private readonly hosts = new NativeHosts(() => app.getPath('userData'));
  private readonly downloads: ExtensionDownloads;
  private readonly router: EventRouter;
  private readonly store: TabStore;
  private readonly menus: Menus;
  /** The windows the package was told of by Mozel itself. */
  private readonly told = new WeakSet<BaseWindow>();
  private readonly listed = new Map<string, { there: Promise<void>; listed: () => void }>();
  /** The package's handler for its own toolbar element, kept so main can ask what that element would. */
  private remote: Handler | null = null;

  constructor(deps: ExtensionApiDeps) {
    this.deps = deps;
    // The package registers its channels in its constructor. Each registration is intercepted here and put behind the
    // guard; afterwards `ipcMain.handle` and `ipcMain.on` are restored.
    const handle = ipcMain.handle.bind(ipcMain);
    const on = ipcMain.on.bind(ipcMain);
    const guarded =
      <E>(channel: string, listener: (event: E, ...args: unknown[]) => unknown, answers: boolean, from: (event: E) => string) =>
      (event: E, ...args: unknown[]): unknown => {
        const refusal = crxRefusal(channel, { url: from(event) }, args);
        if (refusal === null && channel === 'crx-msg' && NATIVE.has(args[1])) return this.native(event as IpcMainInvokeEvent | IpcMainServiceWorkerInvokeEvent, args);
        if (refusal === null && channel === 'crx-msg' && /^(mozel|downloads)\./.test(args[1] as string)) return this.own(args);
        if (refusal === null) {
          if (channel === 'crx-msg') this.keepWindow();
          return listener(event, ...args);
        }
        if (answers) throw new Error(`Rejected: ${refusal}`);
        return undefined;
      };
    ipcMain.handle = ((channel: string, listener: Handler) => {
      if (channel === 'crx-msg-remote') this.remote = listener;
      handle(channel, channel.startsWith('crx-') ? (guarded(channel, listener, true, senderUrl) as never) : (listener as never));
    }) as typeof ipcMain.handle;
    ipcMain.on = ((channel: string, listener: Handler) => {
      on(channel, channel.startsWith('crx-') ? (guarded(channel, listener, false, senderUrl) as never) : (listener as never));
      return ipcMain;
    }) as typeof ipcMain.on;
    // An extension's service worker has its own IPC channel, where the package starts listening when the worker starts.
    // This listener is added before the package's, so it runs first: what the package registers next goes behind the same
    // guard, with the worker's scope as the sender address.
    const workers = new WeakSet<object>();
    deps.session.serviceWorkers.on('running-status-changed', (details) => {
      if (details.runningStatus !== 'starting') return;
      const worker = deps.session.serviceWorkers.getWorkerFromVersionID(details.versionId);
      if (!worker || !worker.scope.startsWith('chrome-extension://') || workers.has(worker.ipc)) return;
      workers.add(worker.ipc);
      const scope = worker.scope;
      const workerHandle = worker.ipc.handle.bind(worker.ipc);
      const workerOn = worker.ipc.on.bind(worker.ipc);
      worker.ipc.handle = (channel, listener) => {
        workerHandle(channel, ASKING.has(channel) ? guarded(channel, listener, true, () => scope) : listener);
      };
      worker.ipc.on = (channel, listener) => {
        workerOn(channel, ASKING.has(channel) ? guarded(channel, listener, false, () => scope) : listener);
        return worker.ipc;
      };
    });
    try {
      this.api = new ElectronChromeExtensions({
        session: deps.session,
        // An extension's arguments are read as data: an address if it is a string, and whether the tab goes in front.
        createTab: (details: unknown) => {
          const asked = (typeof details === 'object' && details !== null ? details : {}) as { url?: unknown; active?: unknown };
          const contents = deps.createTab(typeof asked.url === 'string' ? asked.url : '', asked.active !== false);
          const win = deps.window();
          if (!contents || !win) return Promise.reject(new Error('That address is not shown in a tab'));
          return Promise.resolve([contents, win]);
        },
        selectTab: (contents) => deps.selectTab(contents),
        // Also called when Mozel itself destroyed a tab's contents (closed, put to sleep): only a live tab is closed.
        removeTab: (contents) => {
          if (!contents.isDestroyed()) deps.closeTab(contents);
        },
        // An extension's window is a tab in Mozel's window.
        createWindow: (details: unknown) => {
          const asked = (typeof details === 'object' && details !== null ? details : {}) as { url?: unknown; focused?: unknown };
          const first: unknown = Array.isArray(asked.url) ? asked.url[0] : asked.url;
          const url = typeof first === 'string' ? first : '';
          if (url !== '' && !deps.createTab(url, asked.focused !== false)) return Promise.reject(new Error('That address is not shown in a tab'));
          const win = deps.window();
          return win ? Promise.resolve(win) : Promise.reject(new Error('No window is open'));
        },
        // The package would close a window it is asked to remove. Mozel's window belongs to the user.
        removeWindow: () => undefined,
        // No permissions beyond the manifest at runtime: they are asked for when the extension is added or an update adds them.
        requestPermissions: () => Promise.resolve(false),
      });
    } finally {
      ipcMain.handle = handle;
      ipcMain.on = on;
    }
    // (Kept by the package for itself; a version that names them otherwise is noticed here, not when an event is lost.)
    const { ctx, api } = this.api as unknown as { ctx?: { router?: Partial<EventRouter>; store?: Partial<TabStore> }; api?: { contextMenus?: { menus?: unknown } } };
    const menus = api?.contextMenus?.menus;
    if (typeof ctx?.router?.sendEvent !== 'function' || !(ctx.store?.windows instanceof Set) || !(ctx.store.windowDetailsCache instanceof Map) || !(menus instanceof Map)) {
      throw new Error('electron-chrome-extensions has changed: its router, its windows or its menus are not where they were');
    }
    this.router = ctx.router as EventRouter;
    this.store = ctx.store as TabStore;
    this.menus = menus as Menus;
    this.store.on('tab-removed', () => this.keepWindow());
    this.downloads = new ExtensionDownloads({
      session: deps.session,
      downloads: deps.downloads,
      folder: () => deps.downloads.folder(),
      nameOf: (id) => deps.session.extensions.getExtension(id)?.name ?? '',
      tell: (event, ...args) => this.router.sendEvent(undefined, event, ...args),
    });
    deps.session.extensions.on('extension-unloaded', (_event, ext) => void this.listed.delete(ext.id));
    // The package has registered its preload for every frame and service worker of the session. Mozel's copy replaces it:
    // it does nothing in a world that is not an extension's.
    for (const script of deps.session.getPreloadScripts()) {
      if (path.basename(script.filePath) === path.basename(deps.preload)) deps.session.unregisterPreloadScript(script.id);
    }
    deps.session.registerPreloadScript({ id: 'mozel-extension-frames', type: 'frame', filePath: deps.preload });
    deps.session.registerPreloadScript({ id: 'mozel-extension-workers', type: 'service-worker', filePath: deps.preload });
    // Notified when any button's state changes, as the package's toolbar element would be.
    const watcher = { id: -1, session: deps.session, isDestroyed: () => false, once: () => undefined, send: () => deps.onActions() };
    void this.ask('browserAction.addObserver', watcher);
  }

  /**
   * chrome.runtime.connectNative, sendNativeMessage and a port's disconnect. The guard has seen who asks and for a name;
   * the extension's manifest must ask for native messaging, as Chrome wants it.
   */
  private async native(event: IpcMainInvokeEvent | IpcMainServiceWorkerInvokeEvent, [id, what, ...args]: readonly unknown[]): Promise<unknown> {
    const extensionId = id as string;
    if (!this.asksFor(extensionId, 'nativeMessaging')) throw new Error('Rejected: the extension does not ask for native messaging');
    if (what === 'runtime.disconnectNative') return this.hosts.disconnect(extensionId, args[0]);
    if (what === 'runtime.sendNativeMessage') {
      return this.hosts.once(extensionId, args[0] as string, args[1]).then(
        (value) => ({ value }),
        (error: Error) => ({ error: error.message }),
      );
    }
    const asker = askerOf(event, this.deps.session);
    if (asker) await this.hosts.connect(asker, extensionId, args[0], args[1] as string);
    return undefined;
  }

  /**
   * Mozel's window is there for extensions as long as it is open. The package learns of a window by its first page and
   * forgets it with the last one: with a terminal in front and no page open, "the current window" was null, and an
   * extension that reads its id stopped there. What it says of a window is worked out anew each time it is asked.
   */
  private keepWindow(): void {
    this.store.windowDetailsCache.clear();
    const win = this.deps.window();
    if (!win || win.isDestroyed()) return;
    if (!this.store.windows.has(win)) {
      // (Told of a window once, the package goes on listening to it.)
      if (this.told.has(win)) this.store.windows.add(win);
      else this.store.addWindow(win);
    }
    this.told.add(win);
    if (!this.store.getLastFocusedWindow()) this.store.lastFocusedWindowId = win.id;
  }

  /** chrome.contextMenus.update, which the package leaves undone: an item's words, its places, whether it shows. */
  private updateMenu(extensionId: string, item: unknown, changes: unknown): { value?: unknown; error?: string } {
    const props = this.menus.get(extensionId)?.get(item);
    if (!props) return { error: `Cannot find menu item with id ${String(item)}` };
    for (const [name, value] of Object.entries(typeof changes === 'object' && changes !== null ? changes : {})) if (MENU_PROPS.has(name)) props[name] = value;
    return {};
  }

  /** Whether the extension's manifest asks for a permission. */
  private asksFor(extensionId: string, permission: string): boolean {
    const manifest = this.deps.session.extensions.getExtension(extensionId)?.manifest as { permissions?: unknown } | undefined;
    return Array.isArray(manifest?.permissions) && manifest.permissions.includes(permission);
  }

  /** What Mozel answers itself: chrome.downloads, and its own side of src/preload/extension-world.ts. */
  private async own([id, what, ...args]: readonly unknown[]): Promise<unknown> {
    const extensionId = id as string;
    const { life } = this.deps;
    if ((what as string).startsWith('mozel.')) await this.known(extensionId).there;
    switch (what) {
      // Its background script listens to being told that it was installed or updated, or that the browser started. Electron
      // never says either; each is said once.
      case 'mozel.news': {
        const hears = (typeof args[0] === 'object' && args[0] !== null ? args[0] : {}) as { installed?: unknown; startup?: unknown };
        const installed = hears.installed === true ? life.news(extensionId) : null;
        const startup = hears.startup === true && life.takeStart(extensionId);
        if (installed) await life.noteTold(extensionId);
        return { installed, startup };
      }
      case 'mozel.menuUpdate':
        return this.updateMenu(extensionId, args[0], args[1]);
      case 'mozel.lists':
        return life.listsDue(extensionId);
      case 'mozel.listsSet':
        return life.noteLists(extensionId);
      case 'mozel.syncInLocal':
        return life.syncInLocal(extensionId);
      case 'mozel.syncCleared':
        return life.noteSyncCleared(extensionId);
    }
    const name = (what as string).split('.');
    if (name[0] !== 'downloads') throw new Error('Rejected: unknown');
    if (!this.asksFor(extensionId, 'downloads')) return { error: 'The extension does not ask for downloads' };
    return this.downloads.answer(extensionId, name[1] ?? '', args).then(
      (value) => ({ value }),
      (error: Error) => ({ error: error.message }),
    );
  }

  /** An extension is there, and on Mozel's list. */
  async loaded(ext: Extension): Promise<void> {
    this.known(ext.id).listed();
    await this.turnOnLists(ext);
  }

  /** Resolved once an extension is on Mozel's list: its background script starts, and asks, a moment before that. */
  private known(extensionId: string): { there: Promise<void>; listed: () => void } {
    let one = this.listed.get(extensionId);
    if (!one) {
      let listed = (): void => undefined;
      const there = new Promise<void>((resolve) => (listed = resolve));
      this.listed.set(extensionId, (one = { there, listed }));
    }
    return one;
  }

  /**
   * The lists of rules an extension's manifest turns on are set from the extension's own world, where it starts its
   * background script. One that is nothing but a list has none: its manifest is opened for that, out of sight, as a page
   * of its own.
   */
  private async turnOnLists(ext: Extension): Promise<void> {
    const { life, session } = this.deps;
    if ((ext.manifest as { background?: unknown }).background !== undefined || !life.listsDue(ext.id)) return;
    const view = new WebContentsView({ webPreferences: secureWebPreferences({ session }) });
    try {
      await view.webContents.loadURL(new URL('manifest.json', ext.url).href);
      for (let looks = 0; looks < 50 && life.listsDue(ext.id); looks += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    } finally {
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
  }

  /** Mozel quits: the programs extensions started end with it. */
  stop(): void {
    this.hosts.stop();
  }

  /** Asks the package what its toolbar element would, from the main process. */
  private ask(name: string, sender: unknown = this.deps.chrome(), ...args: unknown[]): Promise<unknown> {
    if (!this.remote || sender === null) return Promise.resolve(undefined);
    return Promise.resolve(this.remote({ type: 'frame', sender } as never, this.deps.partition, name, ...args)).catch(() => undefined);
  }

  /** A web tab's contents: extensions see it as a tab from now on. */
  addTab(contents: WebContents): void {
    try {
      const win = this.deps.window();
      if (win) this.api.addTab(contents, win);
    } catch {
      // Not of this session (a private space): extensions do not see it.
    }
  }

  selectTab(contents: WebContents): void {
    try {
      this.api.selectTab(contents);
    } catch {
      // Not a tab extensions see.
    }
  }

  /** The items extensions added to a page's context menu (chrome.contextMenus). */
  menuItems(contents: WebContents, params: ContextMenuParams): MenuItem[] {
    try {
      return this.api.getContextMenuItems(contents, params);
    } catch {
      return [];
    }
  }

  /** What each extension's button shows for the front tab, by extension id. */
  async actions(): Promise<Map<string, ActionState>> {
    const out = new Map<string, ActionState>();
    const state = (await this.ask('browserAction.getState')) as { activeTabId?: number; actions?: Array<Record<string, unknown>> } | undefined;
    const text = (value: unknown): string | null => (typeof value === 'string' ? value.slice(0, 300) : null);
    for (const action of state?.actions ?? []) {
      const id = text(action['id']);
      if (!id) continue;
      const tabs = (typeof action['tabs'] === 'object' && action['tabs'] !== null ? action['tabs'] : {}) as Record<string, Record<string, unknown> | undefined>;
      const forTab = state?.activeTabId === undefined ? undefined : tabs[String(state.activeTabId)];
      const pick = (key: string): string | null => text(forTab?.[key]) ?? text(action[key]);
      out.set(id, { badge: (pick('text') ?? '').slice(0, 4), title: pick('title'), popup: pick('popup') });
    }
    return out;
  }

  /** The button of an extension without a popup was pressed: the extension is told (chrome.action.onClicked). */
  click(extensionId: string): Promise<unknown> {
    return this.ask('browserAction.activate', this.deps.chrome(), { eventType: 'click', extensionId, tabId: -1, anchorRect: { x: 0, y: 0, width: 0, height: 0 } });
  }
}
