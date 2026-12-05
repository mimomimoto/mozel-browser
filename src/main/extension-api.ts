// More of Chrome's extension API than Electron has by itself: tabs, windows, menus, the button's
// badge and click, cookies, notifications, navigation events. It comes from the package
// electron-chrome-extensions (docs/decisions/0002-chrome-web-store.md): more extensions work, at
// the price of a channel between extensions and the main process that Mozel did not write.
//
// What Mozel does about that channel:
// - Every message on it is checked first (extension-guard.ts): it must come from a frame or a
//   service worker of the extension it names. The package takes the caller's word for that.
//   (It registers its handlers for frames once, and for each extension's service worker when
//   that starts: both registrations are taken here and put behind the guard.)
// - The package puts a script into every frame and every service worker of the web session
//   (Electron has no narrower way). Its own wakes up in every service worker, a web site's too,
//   and leaves the way to its channel there. Mozel registers a copy in its place that looks
//   first whose world it is (scripts/build.mjs): in a web page and in a site's worker it does
//   nothing and gives nothing. It is the one script of Mozel's that runs beside web pages at all.
//   In an extension's own page and worker the way to the channel stays in reach of the
//   extension's code, which is why the check above is not a formality.
// - What an extension may ask Mozel to do with tabs goes through Mozel's own rules: an address is
//   loaded only if a tab may show it, a window is a tab, and Mozel's window is never closed.
// docs/SECURITY.md, "Extensions".

import path from 'node:path';
import { ipcMain, type BaseWindow, type ContextMenuParams, type IpcMainEvent, type IpcMainInvokeEvent, type MenuItem, type Session, type WebContents } from 'electron';
import { ElectronChromeExtensions } from 'electron-chrome-extensions';
import { crxRefusal } from './extension-guard.ts';

export interface ExtensionApiDeps {
  session: Session;
  /** The partition of that session, as its name. */
  partition: string;
  /** The window extensions are told their tabs stand in: the chrome window in use; null with none open. */
  window: () => BaseWindow | null;
  /** The contents of Mozel's own page in that window (the package is told the buttons live there). */
  chrome: () => WebContents | null;
  /** The package's preload script as the build wrote it: the same, kept to extensions' own worlds. */
  preload: string;
  /** A new tab for an extension; null when the address may not be shown in a tab. */
  createTab: (url: string, active: boolean) => WebContents | null;
  /** The tab of these contents comes to the front. */
  selectTab: (contents: WebContents) => void;
  /** The tab of these contents is closed, as its close button would. */
  closeTab: (contents: WebContents) => void;
  /** The state of a button changed (a badge, a title, a popup): the buttons are drawn again. */
  onActions: () => void;
}

/** What an extension's button shows now. */
export interface ActionState {
  badge: string;
  title: string | null;
  /** The popup for the tab in front, when the extension set another than its manifest's; '' when it took it away. */
  popup: string | null;
}

type Handler = (event: IpcMainInvokeEvent | IpcMainEvent, ...args: unknown[]) => unknown;

/**
 * The package's channels that carry what an extension asks for. On a service worker's own
 * channel it also listens under other names (a native program's messages, by the name of a
 * connection it made itself): those are left as they are.
 */
const ASKING = new Set(['crx-msg', 'crx-msg-remote', 'crx-add-listener', 'crx-remove-listener']);

/** The address a message came from: the frame that sent it. */
function senderUrl(event: IpcMainInvokeEvent | IpcMainEvent): string {
  try {
    return event.senderFrame?.url ?? '';
  } catch {
    // The frame is gone.
    return '';
  }
}

export class ExtensionApi {
  private readonly api: ElectronChromeExtensions;
  private readonly deps: ExtensionApiDeps;
  /** The package's handler for its own toolbar element, kept so that Mozel's main process can ask what that element would. */
  private remote: Handler | null = null;

  constructor(deps: ExtensionApiDeps) {
    this.deps = deps;
    // The package registers its channels while it is made. Each registration is taken here and
    // put behind the guard; afterwards the two functions are as they were.
    const handle = ipcMain.handle.bind(ipcMain);
    const on = ipcMain.on.bind(ipcMain);
    const guarded =
      <E>(channel: string, listener: (event: E, ...args: unknown[]) => unknown, answers: boolean, from: (event: E) => string) =>
      (event: E, ...args: unknown[]): unknown => {
        const refusal = crxRefusal(channel, { url: from(event) }, args);
        if (refusal === null) return listener(event, ...args);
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
    // An extension's service worker speaks on a channel of its own, where the package begins to
    // listen when the worker starts. This listener is added before the package's and so runs
    // first: what the package registers a moment later goes behind the same guard, with the
    // worker's scope as the address the message came from.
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
        // What an extension passes is read as data: an address if it is text, and whether the tab is to be in front.
        createTab: (details: unknown) => {
          const asked = (typeof details === 'object' && details !== null ? details : {}) as { url?: unknown; active?: unknown };
          const contents = deps.createTab(typeof asked.url === 'string' ? asked.url : '', asked.active !== false);
          const win = deps.window();
          if (!contents || !win) return Promise.reject(new Error('That address is not shown in a tab'));
          return Promise.resolve([contents, win]);
        },
        selectTab: (contents) => deps.selectTab(contents),
        // Also told when a tab's contents are gone by Mozel's own doing (closed, put to sleep): only a tab that is still there was asked to go.
        removeTab: (contents) => {
          if (!contents.isDestroyed()) deps.closeTab(contents);
        },
        // A window of an extension is a tab in Mozel's window.
        createWindow: (details: unknown) => {
          const asked = (typeof details === 'object' && details !== null ? details : {}) as { url?: unknown; focused?: unknown };
          const first: unknown = Array.isArray(asked.url) ? asked.url[0] : asked.url;
          const url = typeof first === 'string' ? first : '';
          if (url !== '' && !deps.createTab(url, asked.focused !== false)) return Promise.reject(new Error('That address is not shown in a tab'));
          const win = deps.window();
          return win ? Promise.resolve(win) : Promise.reject(new Error('No window is open'));
        },
        // The package closes a window it is asked to remove. Mozel's window is the user's.
        removeWindow: () => undefined,
        // More than the manifest says is not given while the extension runs: it is asked for when it is added, or when an update brings it.
        requestPermissions: () => Promise.resolve(false),
      });
    } finally {
      ipcMain.handle = handle;
      ipcMain.on = on;
    }
    // The package has registered its script for every frame and every service worker of the
    // session. Mozel's copy takes its place: it does nothing in a world that is not an extension's.
    for (const script of deps.session.getPreloadScripts()) {
      if (path.basename(script.filePath) === path.basename(deps.preload)) deps.session.unregisterPreloadScript(script.id);
    }
    deps.session.registerPreloadScript({ id: 'mozel-extension-frames', type: 'frame', filePath: deps.preload });
    deps.session.registerPreloadScript({ id: 'mozel-extension-workers', type: 'service-worker', filePath: deps.preload });
    // Told when any button's state changes, as the package's own toolbar element would be.
    const watcher = { id: -1, session: deps.session, isDestroyed: () => false, once: () => undefined, send: () => deps.onActions() };
    void this.ask('browserAction.addObserver', watcher);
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

  /** The tab in front changed. */
  selectTab(contents: WebContents): void {
    try {
      this.api.selectTab(contents);
    } catch {
      // Not a tab extensions see.
    }
  }

  /** What extensions added to the menu of a page (chrome.contextMenus), for where it was asked. */
  menuItems(contents: WebContents, params: ContextMenuParams): MenuItem[] {
    try {
      return this.api.getContextMenuItems(contents, params);
    } catch {
      return [];
    }
  }

  /** What each extension's button shows for the tab in front, by the extension's id. */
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

  /** The button of an extension that has no popup was pressed: the extension is told (chrome.action.onClicked). */
  click(extensionId: string): Promise<unknown> {
    return this.ask('browserAction.activate', this.deps.chrome(), { eventType: 'click', extensionId, tabId: -1, anchorRect: { x: 0, y: 0, width: 0, height: 0 } });
  }
}
