// More of Chrome's extension API than Electron has: tabs, windows, menus, the button's badge and click, cookies,
// notifications, navigation events. It comes from electron-chrome-extensions, which opens a channel between extensions
// and the main process that Mozel did not write.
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
// docs/SECURITY.md, "Extensions".

import path from 'node:path';
import { ipcMain, type BaseWindow, type ContextMenuParams, type IpcMainEvent, type IpcMainInvokeEvent, type MenuItem, type Session, type WebContents } from 'electron';
import { ElectronChromeExtensions } from 'electron-chrome-extensions';
import { crxRefusal } from './extension-guard.ts';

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
}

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

/** The address of the frame that sent a message. */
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
