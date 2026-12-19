// The windows beside the main ones and what goes out of them: a page saved as a PDF or a picture, the palette's
// overlay, the floating window and the shortcuts that summon it, a conversation's own windows and little windows, links
// for other apps, extensions' popups, and keeping the Mac awake while agents work.

import path from 'node:path';
import { app, desktopCapturer, BaseWindow, globalShortcut, powerSaveBlocker } from 'electron';
import type { PaletteMode, SchemeChoice, EventChannel, EventPayloads, WebItem } from '../../shared/ipc.ts';
import { writeFile } from 'node:fs/promises';
import { LittleWindows } from '../little.ts';
import { SideWindows } from '../conversation-window.ts';
import { decideNavigation } from '../policy.ts';
import { FloatWindow } from '../float.ts';
import { systemWindows } from '../system-windows.ts';
import { mayReadWindows, windowText } from '../window-text.ts';
import { WINDOWS_WAITING, WAIT_SIGN_MS, frontWindowId, windowsAfterAsking, SCREEN_REFUSED, textNote } from '../../shared/windows.ts';
import { screenAllowed } from '../system-access.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { WindowSet, ChromeWindow } from '../window-set.ts';
import type { WindowParts } from './types.ts';

/** What these windows need from bootstrap. */
export interface WindowsBesideDeps {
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
}

/**
 * Makes the windows beside the main ones and registers the summon shortcuts.
 */
export function createWindowsBeside(deps: WindowsBesideDeps) {
  const { settings, state, chromeSes, preloadPath, schemeChoice, windows, cur, send, saveDialog, front, openInNewTab, pageJpeg, tabs } = deps;
  const savePdf = async (itemId: string): Promise<string | null> => {
    const contents = tabs.contentsFor(itemId);
    const item = state.getItem(itemId);
    if (!contents || item?.kind !== 'web') return null;
    const name = (item.title || 'page').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80);
    const result = await saveDialog({ defaultPath: path.join(settings.get().downloadsDir ?? app.getPath('downloads'), `${name}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (result.canceled || !result.filePath) return null;
    const pdf = await contents.printToPDF({ printBackground: true });
    await writeFile(result.filePath, pdf);
    send('toast', { message: `Saved ${path.basename(result.filePath)}` });
    return result.filePath;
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
    await writeFile(result.filePath, image.toPNG());
    send('toast', { message: `Saved ${path.basename(result.filePath)}` });
    return result.filePath;
  };

  /** The palette of the window in use (each window has its own: main/overlay.ts). */
  const overlay = {
    show: (query: string, mode: PaletteMode, draft = false): void => cur()?.parts?.overlay.show(query, mode, settings.get().material, draft),
    hide: (): void => cur()?.parts?.overlay.hide(),
    isVisible: (): boolean => cur()?.parts?.overlay.isVisible() ?? false,
    showing: (mode: PaletteMode): boolean => cur()?.parts?.overlay.showing(mode) ?? false,
  };

  // A field over any app (main/float.ts): its own system-wide key; made at its first use.
  const floating = new FloatWindow({ chromeSession: chromeSes, preloadPath, trust: (id) => windows.trust(id), scheme: () => schemeChoice() });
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
    if (shotKey) {
      let ok: boolean;
      try {
        ok = globalShortcut.register(shotKey, () => void takeFrontWindow().catch((error: unknown) => floating.show({ problem: error instanceof Error ? error.message : String(error) })));
      } catch {
        ok = false;
      }
      if (!ok) send('toast', { message: `Could not register “${shotKey}” (taken or not a valid shortcut)` });
    }
    if (floatKey) {
      let ok: boolean;
      try {
        ok = globalShortcut.register(floatKey, () => floating.show());
      } catch {
        ok = false;
      }
      if (!ok) send('toast', { message: `Could not register “${floatKey}” (taken or not a valid shortcut)` });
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
    if (!ok) send('toast', { message: `Could not register “${accelerator}” (taken or not a valid shortcut)` });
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
      if (kind === 'terminal') send('terminal:out', { itemIds: sideWindows.items('terminal') });
    },
  });

  // Links from other apps: a little window first (keep it or let it go), or straight into a tab.
  const little = new LittleWindows({
    chromeSession: chromeSes,
    preloadPath,
    trust: (id) => windows.trust(id),
    scheme: () => schemeChoice(),
    attach: (itemId, win, top) => tabs.popoutInto(itemId, win, top),
    onDiscard: (itemId) => {
      if (state.getItem(itemId)) deps.closeItem(itemId);
    },
  });
  const openExternal = (url: string): void => {
    if (decideNavigation(url).action !== 'allow') return;
    if (settings.get().externalLinks === 'tab') {
      openInNewTab(url, false);
      front();
      return;
    }
    const item = state.createWebItem('', { background: true });
    tabs.navigate(item.id, url);
    little.show(item.id);
  };
  // Links from other apps are handed to `openExternal` once this start's windows have shown (further down).
  /** The extension popup of the window in use. */
  const extPopup = {
    open: (url: string, corner: { x: number; y: number }): void => cur()?.parts?.extPopup.open(url, corner),
    close: (): void => cur()?.parts?.extPopup.close(),
  };

  /** The Mac is kept from sleeping while an agent works, where the user lets it be. */
  let awake: number | null = null;
  const keepAwake = (working: boolean): void => {
    const want = working && settings.get().agentsAwake;
    if (want && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
    else if (!want && awake !== null) {
      powerSaveBlocker.stop(awake);
      awake = null;
    }
  };

  return { savePdf, capturePageToFile, overlay, floating, takeFrontWindow, applySummon, sideWindows, little, openExternal, extPopup, keepAwake };
}
