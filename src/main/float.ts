// A field over any app (renderer/float.ts): a small window a system-wide key brings up at the top of the screen the
// pointer is on, over whatever app is in front. It is a chrome page (trusted, the chrome session's bridge); it goes
// when it loses the keyboard, with Escape, or once its task has started. Made at its first use, kept hidden after.
// On macOS it is Electron's panel (`type: 'panel'`): floating, on every space and beside full-screen apps, and shown
// and focused without making Mozel the active app, so the other app stays in front and Mozel's own window stays behind.
// A plain window would have to activate Mozel to take keys, which pulls its main window over the other app.
// Should a panel come up without the keyboard (some macOS versions refuse it: then Electron's panel cannot take keys
// without the app), Mozel is activated as a plain window would be, and when the field goes the front goes back to the
// app that had it.

import { app, BrowserWindow, Menu, nativeTheme, screen, type Session } from 'electron';
import type { FloatPicture, SchemeChoice } from '../shared/ipc.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';
import { schemeArgument, windowColours } from './window.ts';

const WIDTH = 560;
const HEIGHT = 156;
/** The row of a window taken by the key (its picture, its app and title) above the field. */
const PICTURE_ROW = 64;

export interface FloatDeps {
  chromeSession: Session;
  preloadPath: string;
  /** Marks its page as trusted chrome for IPC. */
  trust: (webContentsId: number) => void;
  scheme: () => SchemeChoice;
}

export class FloatWindow {
  private readonly deps: FloatDeps;
  private win: BrowserWindow | null = null;
  /** Mozel was activated for the keyboard (the panel did not get it): when the field goes, the front goes back. */
  private handBack = false;
  /** What the page is told when it comes up (sent again when it has loaded, for its first showing). */
  private told: { at: number; picture?: FloatPicture; problem?: string } = { at: 0 };

  constructor(deps: FloatDeps) {
    this.deps = deps;
  }

  /**
   * Brings the field up; with a window the key took (or why it could not), that too. The same key again sends a plain
   * field away; a taken window is shown even when the field is up already.
   */
  show(extra: { picture?: FloatPicture; problem?: string } = {}): void {
    const visible = this.win && !this.win.isDestroyed() && this.win.isVisible();
    if (visible && !extra.picture && extra.problem === undefined) {
      this.hide();
      return;
    }
    const win = this.win && !this.win.isDestroyed() ? this.win : this.make();
    if (!visible) {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const x = Math.round(display.workArea.x + (display.workArea.width - WIDTH) / 2);
      const y = Math.round(display.workArea.y + display.workArea.height * 0.2);
      win.setBounds({ x, y, width: WIDTH, height: HEIGHT + (extra.picture ? PICTURE_ROW : 0) });
    } else if (extra.picture) win.setBounds({ ...win.getBounds(), height: HEIGHT + PICTURE_ROW });
    this.told = { at: Date.now(), ...extra };
    const wasActive = BrowserWindow.getFocusedWindow() !== null;
    // A panel's show() and focus() give it the keyboard without activating Mozel (macOS); elsewhere a window's do.
    win.show();
    win.focus();
    if (!win.webContents.isLoading()) win.webContents.send('float:shown', this.told);
    // No keyboard a moment later: activated as a plain window would be (only then is the front handed back after).
    if (process.platform === 'darwin' && !wasActive) {
      setTimeout(() => {
        if (win.isDestroyed() || !win.isVisible() || win.isFocused()) return;
        this.handBack = true;
        app.focus({ steal: true });
        win.focus();
      }, 120);
    }
  }

  hide(): void {
    if (!this.win || this.win.isDestroyed() || !this.win.isVisible()) return;
    this.win.hide();
    if (this.handBack) {
      this.handBack = false;
      // NSApplication's deactivate, sent as a menu sends an action: the app that was in front is in front again.
      Menu.sendActionToFirstResponder('deactivate');
    }
  }

  close(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }

  private make(): BrowserWindow {
    const scheme = this.deps.scheme();
    const colours = windowColours(scheme, nativeTheme.shouldUseDarkColors);
    const win = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      title: 'Mozel',
      ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
      roundedCorners: true,
      backgroundColor: colours.background,
      webPreferences: secureWebPreferences({ session: this.deps.chromeSession, preload: this.deps.preloadPath, arguments: [schemeArgument(scheme)] }),
    });
    // Elsewhere on every workspace too (the panel is on every space by itself; asking on macOS would hide the Dock).
    if (process.platform !== 'darwin') win.setVisibleOnAllWorkspaces(true);
    this.deps.trust(win.webContents.id);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    // Another app was chosen: it is in front already, nothing to hand back.
    win.on('blur', () => {
      this.handBack = false;
      win.hide();
    });
    win.on('closed', () => {
      if (this.win === win) this.win = null;
    });
    // Its first showing: what it was shown with reaches the page once it can hear it.
    win.webContents.on('did-finish-load', () => {
      if (this.told.picture || this.told.problem !== undefined) win.webContents.send('float:shown', this.told);
    });
    void win.loadURL(`${CHROME_ORIGIN}/float.html`);
    this.win = win;
    return win;
  }
}
