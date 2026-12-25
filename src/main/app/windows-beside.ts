// The windows beside the main ones and what goes out of them: a page saved as a PDF or a picture, the palette's
// overlay, the floating window and the shortcuts that summon it, a conversation's own windows and little windows, links
// for other apps, extensions' popups, and keeping the Mac awake while agents work.

import path from 'node:path';
import { app, desktopCapturer, BaseWindow, globalShortcut } from 'electron';
import type { PaletteMode, SchemeChoice, EventChannel, EventPayloads, WebItem } from '../../shared/ipc.ts';
import { writeFile } from 'node:fs/promises';
import { LittleWindows } from '../little.ts';
import { SideWindows } from '../conversation-window.ts';
import { decideNavigation } from '../policy.ts';
import { FloatWindow } from '../float.ts';
import { systemWindows } from '../system-windows.ts';
import { mayReadWindows, windowText } from '../window-text.ts';
import { keyLabel } from '../../shared/commands.ts';
import type { Platform } from '../../shared/keys.ts';
import { WINDOWS_WAITING, WAIT_SIGN_MS, frontWindowId, windowsAfterAsking, SCREEN_REFUSED, textNote } from '../../shared/windows.ts';
import { screenAllowed } from '../system-access.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { WindowSet, ChromeWindow } from '../window-set.ts';
import type { WindowParts } from './types.ts';

/** What these windows need from bootstrap. */
interface WindowsBesideDeps {
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly chromeSes: Electron.Session;
  readonly preloadPath: string;
  readonly schemeChoice: () => SchemeChoice;
  readonly windows: WindowSet<WindowParts>;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly saveDialog: (options: Electron.SaveDialogOptions) => Promise<Electron.SaveDialogReturnValue>;
  readonly front: () => ChromeWindow<WindowParts> | null;
  readonly openInNewTab: (url: string, background: boolean, fromItemId?: string) => WebItem | null;
  readonly pageJpeg: (image: Electron.NativeImage) => string;
  readonly tabs: TabManager;
  readonly showPalette: (mode: PaletteMode, query?: string) => void;
  readonly closeItem: (itemId: string) => void;
  readonly openPlainWindow: () => ChromeWindow<WindowParts> | null;
}

/**
 * Makes the windows beside the main ones and registers the summon shortcuts.
 */
export function createWindowsBeside(deps: WindowsBesideDeps) {
  const { settings, state, chromeSes, preloadPath, schemeChoice, windows, cur, send, saveDialog, front, openInNewTab, pageJpeg, tabs } = deps;
  /** Writes what was made to the file the user chose, and says how it went. */
  const keepAs = async (file: string, made: Promise<Buffer>): Promise<string | null> => {
    const name = path.basename(file);
    try {
      await writeFile(file, await made);
    } catch (error) {
      const why = /^[A-Z]+: ([^,]+)/.exec(error instanceof Error ? error.message : '')?.[1];
      send('toast', { message: `Could not save ${name}${why ? ` (${why})` : ''}` });
      return null;
    }
    send('toast', { message: `Saved ${name}` });
    return file;
  };
  const savePdf = async (itemId: string): Promise<string | null> => {
    const contents = tabs.contentsFor(itemId);
    const item = state.getItem(itemId);
    if (!contents || item?.kind !== 'web') return null;
    const name = (item.title || 'page').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80);
    // Printed as it is asked for: while the panel is up the tab may be closed, or go on to another page.
    const pdf = contents.printToPDF({ printBackground: true });
    pdf.catch(() => undefined);
    const result = await saveDialog({ defaultPath: path.join(settings.get().downloadsDir ?? app.getPath('downloads'), `${name}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (result.canceled || !result.filePath) return null;
    return keepAs(result.filePath, pdf);
  };

  /** PNG of the visible part of the page (what the user sees), saved where they choose. */
  const capturePageToFile = async (itemId: string): Promise<string | null> => {
    const contents = tabs.contentsFor(itemId);
    const item = state.getItem(itemId);
    if (!contents || item?.kind !== 'web') return null;
    const name = (item.title || 'page').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80);
    const image = await contents.capturePage();
    const result = await saveDialog({ defaultPath: path.join(settings.get().downloadsDir ?? app.getPath('downloads'), `${name}.png`), filters: [{ name: 'PNG', extensions: ['png'] }] });
    if (result.canceled || !result.filePath) return null;
    return keepAs(result.filePath, Promise.resolve(image.toPNG()));
  };

  /** The palette of the window in use (each window has its own: main/overlay.ts). */
  const overlay = {
    show: (query: string, mode: PaletteMode, draft = false): void => cur()?.parts?.overlay.show(query, mode, settings.get().material, draft),
    hide: (): void => cur()?.parts?.overlay.hide(),
    isVisible: (): boolean => cur()?.parts?.overlay.isVisible() ?? false,
    showing: (mode: PaletteMode): boolean => cur()?.parts?.overlay.showing(mode) ?? false,
  };

  // A field over any app (main/float.ts): its own system-wide key; made at its first use.
  const scale = (): number => settings.get().uiScale / 100;
  const floating = new FloatWindow({ chromeSession: chromeSes, preloadPath, trust: (id) => windows.trust(id), scheme: () => schemeChoice(), scale });
  app.on('before-quit', () => floating.close());
  /**
   * Takes the window in front into the field over any app: the system's list says which window is in front and whose it
   * is, and Electron captures it. macOS asks for Screen Recording the first time. The windows are listed before the
   * permission is read, because Electron reports "denied" also while macOS has never asked. If it is refused, the field
   * says where to allow it. If the capture takes longer than a moment (macOS's question is up), the field comes up at once
   * and says so.
   */
  const takeFrontWindow = async (): Promise<void> => {
    const waiting = setTimeout(() => floating.show({ problem: WINDOWS_WAITING }), WAIT_SIGN_MS);
    try {
      await takeFrontWindowNow();
    } finally {
      clearTimeout(waiting);
    }
  };
  const takeFrontWindowNow = async (): Promise<void> => {
    const system = await systemWindows();
    const id = frontWindowId(system, process.pid);
    const sources = await windowsAfterAsking(() => desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1600, height: 1600 } }), screenAllowed);
    if (!sources) {
      floating.show({ problem: SCREEN_REFUSED });
      return;
    }
    // Where the system gave no order (not macOS): the first window that is not Mozel's in Electron's own list.
    const own = new Set(BaseWindow.getAllWindows().map((win) => win.getMediaSourceId()));
    const source = id ? sources.find((one) => one.id === id) : sources.find((one) => !own.has(one.id) && one.name.trim() !== '');
    if (!source || source.thumbnail.isEmpty()) {
      floating.show({ problem: id || sources.length > 0 ? 'Mozel may not see that window' : 'No window of another app is in front' });
      return;
    }
    const owned = system.find((window) => `window:${window.number}:0` === source.id);
    const title = source.name.replace(/\s+/g, ' ').trim().slice(0, 120);
    // Its text too, where Mozel may read it (the first time macOS asks; until then the picture goes with a word on why).
    const readable = owned ? mayReadWindows() : true;
    const text = owned && readable ? await windowText(owned.pid, source.name) : null;
    const note = textNote(process.platform, readable);
    floating.show({ picture: { mediaType: 'image/jpeg', data: pageJpeg(source.thumbnail), app: owned?.owner ?? '', title, ...(text ? { text } : {}) }, ...(note ? { problem: note } : {}) });
  };
  /** The system-wide keys: Mozel forward with the palette, the field over any app, and the window in front taken into it. All are set anew together. */
  const applySummon = (accelerator: string | null, floatKey: string | null = settings.get().floatShortcut, shotKey: string | null = settings.get().windowShotShortcut): void => {
    globalShortcut.unregisterAll();
    const refused = (key: string): string => `Could not register “${keyLabel(key, process.platform as Platform)}” (taken or not a valid shortcut)`;
    if (shotKey) {
      let ok: boolean;
      try {
        ok = globalShortcut.register(shotKey, () => void takeFrontWindow().catch((error: unknown) => floating.show({ problem: error instanceof Error ? error.message : String(error) })));
      } catch {
        ok = false;
      }
      if (!ok) send('toast', { message: refused(shotKey) });
    }
    if (floatKey) {
      let ok: boolean;
      try {
        ok = globalShortcut.register(floatKey, () => floating.show());
      } catch {
        ok = false;
      }
      if (!ok) send('toast', { message: refused(floatKey) });
    }
    if (!accelerator) return;
    const summon = () => {
      front();
      deps.showPalette('new');
    };
    let ok: boolean;
    try {
      ok = globalShortcut.register(accelerator, summon);
    } catch {
      ok = false;
    }
    if (!ok) send('toast', { message: refused(accelerator) });
  };
  applySummon(settings.get().summonShortcut);
  app.on('will-quit', () => globalShortcut.unregisterAll());

  // WindowParts of the main window in windows of their own: a conversation, a task's review, a terminal. Chrome pages of
  // Mozel's that hear what their kind needs; the main window's pane of a terminal says where it went.
  const sideWindows: SideWindows = new SideWindows({
    chromeSession: chromeSes,
    preloadPath,
    trust: (id) => windows.trust(id),
    mirror: (contents, kind) => windows.mirror(contents, kind),
    scheme: () => schemeChoice(),
    changed: (kind) => {
      if (kind === 'terminal') send('terminal:out', sideWindows.terminalsOut());
    },
  });

  // Links from other apps: a little window first (keep it or let it go), or straight into a tab.
  const little = new LittleWindows({
    chromeSession: chromeSes,
    preloadPath,
    trust: (id) => windows.trust(id),
    scheme: () => schemeChoice(),
    scale,
    attach: (itemId, win, top) => tabs.popoutInto(itemId, win, top),
    onDiscard: (itemId) => {
      if (state.getItem(itemId)) deps.closeItem(itemId);
    },
  });
  /** A page from outside becomes the tab in front: in the window in use or, where that is a private one, in an ordinary one. */
  const keepFromOutside = (itemId: string): void => {
    if (cur()?.private && !state.isPrivateItem(itemId)) {
      const other = windows.all().findLast((one) => !one.private);
      if (other) windows.noteFront(other.key);
      else deps.openPlainWindow();
    }
    tabs.popin(itemId, false);
    state.activateItem(itemId);
    front();
  };
  const openExternal = (url: string): void => {
    if (decideNavigation(url).action !== 'allow') return;
    const asTab = settings.get().externalLinks === 'tab';
    if (asTab && !state.getActiveSpace().private) {
      openInNewTab(url, false);
      front();
      return;
    }
    // Never into a private space: the page would go out with what that session holds, and be erased with it.
    const item = state.createWebItem('', { background: true, spaceId: state.spaceForOutside().id });
    tabs.navigate(item.id, url);
    if (asTab) keepFromOutside(item.id);
    else little.show(item.id);
  };
  // Links from other apps are handed to `openExternal` once this start's windows have shown (further down).
  /** The extension popup of the window in use. */
  const extPopup = {
    open: (url: string, corner: { x: number; y: number }): void => cur()?.parts?.extPopup.open(url, corner),
    close: (): void => cur()?.parts?.extPopup.close(),
  };

  return { savePdf, capturePageToFile, overlay, floating, applySummon, sideWindows, little, openExternal, keepFromOutside, extPopup };
}
