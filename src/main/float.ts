// A field over any app (renderer/float.ts): a small window that a system-wide key brings up at the top of the screen
// under the pointer, over the front app. It is a trusted chrome page; it hides when it loses the keyboard, on Escape, or
// once its task has started. Made on first use, hidden after.
// On macOS it is Electron's panel (`type: 'panel'`): floating, on every space and beside full-screen apps, and shown and
// focused without activating Mozel, so the other app stays in front and Mozel's window stays behind. A plain window would
// have to activate Mozel to take keys, which pulls the main window over the other app. If a panel comes up without the
// keyboard (some macOS versions refuse it), Mozel is activated as for a plain window, and when the field hides the
// previous app is brought to the front again.

import { app, BaseWindow, BrowserWindow, Menu, nativeTheme, screen, type Session } from 'electron';
import type { FloatPicture, SchemeChoice } from '../shared/ipc.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';
import { schemeArgument, windowColours } from './window.ts';

const WIDTH = 560;
const HEIGHT = 156;
/** The height of the row above the field that shows a window the key captured (its picture, app and title). */
const PICTURE_ROW = 64;

interface FloatDeps {
  chromeSession: Session;
  preloadPath: string;
  /** Marks its page as trusted chrome for IPC. */
  trust: (webContentsId: number) => void;
  scheme: () => SchemeChoice;
  /** The UI scale its page is drawn at, 1 for 100 %. */
  scale: () => number;
}

export class FloatWindow {
  private readonly deps: FloatDeps;
  private win: BrowserWindow | null = null;
  /** Mozel was activated because the panel did not get the keyboard: when the field hides, the previous app returns. */
  private handBack = false;
  /** What the page is told when it comes up (sent again after its first load). */
  private told: { at: number; picture?: FloatPicture; problem?: string } = { at: 0 };

  constructor(deps: FloatDeps) {
    this.deps = deps;
  }

  /**
   * Brings the field up, with a captured window (or why capture failed) when given. The key again hides a plain field; a
   * captured window is shown even when the field is already up.
   */
  show(extra: { picture?: FloatPicture; problem?: string } = {}): void {
    const visible = this.win && !this.win.isDestroyed() && this.win.isVisible();
    if (visible && !extra.picture && extra.problem === undefined) {
      this.hide();
      return;
    }
    const win = this.win && !this.win.isDestroyed() ? this.win : this.make();
    const k = this.deps.scale();
    const height = Math.round((HEIGHT + (extra.picture ? PICTURE_ROW : 0)) * k);
    if (!visible) {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const width = Math.round(WIDTH * k);
      const x = Math.round(display.workArea.x + (display.workArea.width - width) / 2);
      const y = Math.round(display.workArea.y + display.workArea.height * 0.2);
      win.setBounds({ x, y, width, height });
    } else if (extra.picture) win.setBounds({ ...win.getBounds(), height });
    this.told = { at: Date.now(), ...extra };
    // Any window of Mozel's with the keyboard, a sidebar's sheet (a BaseWindow) too.
    const wasActive = BaseWindow.getFocusedWindow() !== null;
    // On macOS a panel's show() and focus() give it the keyboard without activating Mozel; elsewhere a window's do.
    win.show();
    win.focus();
    if (!win.webContents.isLoading()) win.webContents.send('float:shown', this.told);
    // Still no keyboard a moment later: activate Mozel as for a plain window (only then is the front handed back after).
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
      // NSApplication's deactivate, sent as a menu action: the previous app comes to the front again.
      Menu.sendActionToFirstResponder('deactivate');
    }
  }

  close(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }

  /** The scheme changed: the field, kept while it is hidden, comes up in the new colours. */
  setScheme(scheme: SchemeChoice): void {
    if (!this.win || this.win.isDestroyed()) return;
    this.win.setBackgroundColor(windowColours(scheme, nativeTheme.shouldUseDarkColors).background);
    this.win.webContents.send('scheme:changed', scheme);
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
    // On every workspace elsewhere too (on macOS the panel already is; asking there would hide the Dock).
    if (process.platform !== 'darwin') win.setVisibleOnAllWorkspaces(true);
    this.deps.trust(win.webContents.id);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    // Another app was chosen: it is already in front, nothing to hand back.
    win.on('blur', () => {
      this.handBack = false;
      win.hide();
    });
    win.on('closed', () => {
      if (this.win === win) this.win = null;
    });
    // Its page died, most likely while it was hidden: the key makes a new one.
    win.webContents.on('render-process-gone', () => !win.isDestroyed() && win.destroy());
    // First showing: send what it was shown with once the page can receive it.
    win.webContents.on('did-finish-load', () => {
      if (this.told.picture || this.told.problem !== undefined) win.webContents.send('float:shown', this.told);
    });
    void win.loadURL(`${CHROME_ORIGIN}/float.html`);
    this.win = win;
    return win;
  }
}
