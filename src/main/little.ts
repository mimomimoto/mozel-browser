// Little window: a link from another app opens here first, in a small window with a strip of controls (keep it as a tab,
// copy the address, close). The page is an ordinary web item whose view is moved into this window; "Keep" moves it back
// into the main window.

import { BrowserWindow, nativeTheme, screen, type Session } from 'electron';
import type { SchemeChoice } from '../shared/ipc.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';
import { schemeArgument, titleBarOptions, windowColours } from './window.ts';

const STRIP_HEIGHT = 40;

interface LittleDeps {
  chromeSession: Session;
  preloadPath: string;
  /** Moves the item's web view into `win` below the strip; false when the item has no view. */
  attach: (itemId: string, win: BrowserWindow, top: number) => boolean;
  /** The window closed without "Keep": the item is discarded. */
  onDiscard: (itemId: string) => void;
  /** Marks the strip's page as trusted chrome for IPC. */
  trust: (webContentsId: number) => void;
  /** The current colour scheme, for the strip and the window around it. */
  scheme: () => SchemeChoice;
  /** The UI scale the strip is drawn at, 1 for 100 %. */
  scale: () => number;
}

export class LittleWindows {
  private readonly open = new Map<string, BrowserWindow>();
  private readonly kept = new Set<string>();
  private readonly deps: LittleDeps;

  constructor(deps: LittleDeps) {
    this.deps = deps;
  }

  show(itemId: string): void {
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const width = 520;
    const height = 720;
    const x = Math.min(display.workArea.x + display.workArea.width - width - 16, Math.max(display.workArea.x + 16, cursor.x - width / 2));
    const y = Math.min(display.workArea.y + display.workArea.height - height - 16, Math.max(display.workArea.y + 16, cursor.y - 24));
    const scheme = this.deps.scheme();
    const colours = windowColours(scheme, nativeTheme.shouldUseDarkColors);
    const win = new BrowserWindow({
      width,
      height,
      x: Math.round(x),
      y: Math.round(y),
      minWidth: 360,
      minHeight: 280,
      title: 'Mozel',
      ...titleBarOptions(colours),
      backgroundColor: colours.background,
      webPreferences: secureWebPreferences({ session: this.deps.chromeSession, preload: this.deps.preloadPath, arguments: [schemeArgument(scheme)] }),
    });
    this.deps.trust(win.webContents.id);
    // The strip is a chrome page like the main window's: it never navigates and opens nothing.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.on('will-redirect', (event) => event.preventDefault());
    // Its page died: it starts again, in the colours of now (it was made with those of then).
    win.webContents.on('render-process-gone', (_event, details) => {
      if (details.reason !== 'clean-exit') setTimeout(() => !win.isDestroyed() && win.webContents.reload(), 300);
    });
    win.webContents.on('did-finish-load', () => win.webContents.send('scheme:changed', this.deps.scheme()));
    void win.loadURL(`${CHROME_ORIGIN}/little.html#${encodeURIComponent(itemId)}`);
    if (!this.deps.attach(itemId, win, Math.round(STRIP_HEIGHT * this.deps.scale()))) {
      win.close();
      return;
    }
    this.open.set(itemId, win);
    win.on('closed', () => {
      this.open.delete(itemId);
      if (!this.kept.has(itemId)) this.deps.onDiscard(itemId);
      this.kept.delete(itemId);
    });
    win.show();
  }

  /** "Keep": the caller moves the view back; the window closes without discarding the item. */
  keep(itemId: string): void {
    const win = this.open.get(itemId);
    if (!win) return;
    this.kept.add(itemId);
    win.close();
  }

  close(itemId: string): void {
    this.open.get(itemId)?.close();
  }

  /** The scheme or the system appearance changed: open windows follow. */
  setScheme(scheme: SchemeChoice): void {
    const colours = windowColours(scheme, nativeTheme.shouldUseDarkColors);
    for (const win of this.open.values()) {
      if (win.isDestroyed()) continue;
      win.setBackgroundColor(colours.background);
      win.webContents.send('scheme:changed', scheme);
    }
  }
}

