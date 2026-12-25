// MainWindow: a chrome window, the BrowserWindow whose own webContents is the chrome UI. Each shows one space
// (main/window-set.ts). The chrome page never navigates and never opens windows.

import { appendFileSync, existsSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, screen, type Rectangle, type Session } from 'electron';
import { mark } from './perf.ts';
import type { EventChannel, EventPayloads, SchemeChoice, ShellLayout } from '../shared/ipc.ts';
import { clearWindowOptions } from '../shared/clear-window.ts';
import { BEHIND_WINDOW } from '../shared/material.ts';
import { buildScheme } from '../shared/scheme.ts';
import { grownToLeast, sidesWithRoom, WINDOW_LEAST, WINDOW_SIZE, withinArea } from '../shared/window-size.ts';
import { CHROME_URL } from './protocol.ts';
import { isDev, secureWebPreferences } from './security.ts';

const WINDOW_BACKGROUND_DARK = '#001b25';
const WINDOW_BACKGROUND_LIGHT = '#f5d2ab';
const TITLEBAR_HEIGHT = 40;
/** Offset of a new window below and right of the one in front. */
export const WINDOW_CASCADE = 28;

/** The window's own paint: behind the page while it loads, and the caption buttons on Windows and Linux. */
interface WindowColours {
  background: string;
  symbol: string;
}

/** The window's colours for the colour scheme in force (shared/scheme.ts). */
export function windowColours(choice: SchemeChoice, dark: boolean): WindowColours {
  const scheme = buildScheme(choice.seed, dark ? 'dark' : 'light');
  if (scheme) return { background: scheme.window, symbol: scheme.chrome['--fg']! };
  return dark ? { background: WINDOW_BACKGROUND_DARK, symbol: '#e9dcc8' } : { background: WINDOW_BACKGROUND_LIGHT, symbol: '#123541' };
}

/** The argument that tells a chrome page's preload its scheme before the first paint. */
export function schemeArgument(choice: SchemeChoice): string {
  return `--mozel-scheme=${encodeURIComponent(JSON.stringify(choice))}`;
}

/** The same for the sidebar's state and width, so the first frame has the right layout. */
function shellArgument(shell: ShellLayout): string {
  return `--mozel-shell=${encodeURIComponent(JSON.stringify(shell))}`;
}

/** Native window controls: macOS traffic lights inset on the left; Windows and Linux caption buttons overlaid on the right. */
export function titleBarOptions(colours: WindowColours): Electron.BrowserWindowConstructorOptions {
  if (process.platform === 'darwin') return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 15 } };
  return { titleBarStyle: 'hidden', titleBarOverlay: { color: colours.background, symbolColor: colours.symbol, height: TITLEBAR_HEIGHT } };
}

const IME_TRACE_MOST = 200_000;
let imeTraceSize = -1;
/** Appends one line to `ime-trace.log` in the profile; the file starts over when it grows large. */
function noteInputMethod(line: string): void {
  try {
    const file = path.join(app.getPath('userData'), 'ime-trace.log');
    if (imeTraceSize === -1) imeTraceSize = existsSync(file) ? statSync(file).size : 0;
    const text = `${new Date().toISOString().slice(11, 23)} ${line.slice(6, 86)}\n`;
    if (imeTraceSize + text.length > IME_TRACE_MOST) {
      writeFileSync(file, text);
      imeTraceSize = text.length;
    } else {
      appendFileSync(file, text);
      imeTraceSize += text.length;
    }
  } catch {
    /* tracing is best effort */
  }
}

export class MainWindow {
  readonly win: BrowserWindow;
  private readonly trusted: Set<number>;
  private title: string;

  /**
   * `trusted`: the app's set of trusted senders, which this window's page joins. `bounds`: where it stood (grown to the
   * minimum size if smaller), else `WINDOW_SIZE` where the system places it; both kept within the screen's work area.
   * `focus`: it takes the keyboard when shown.
   */
  constructor(options: { chromeSession: Session; preloadPath: string; colours: WindowColours; scheme: SchemeChoice; shell: ShellLayout; trusted: Set<number>; title?: string; bounds?: Rectangle | null; focus?: boolean }) {
    this.colours = options.colours;
    this.trusted = options.trusted;
    this.title = options.title ?? 'Mozel';
    const display = options.bounds ? screen.getDisplayMatching(options.bounds) : screen.getPrimaryDisplay();
    const least = withinArea(WINDOW_LEAST, display.workArea);
    const bounds = options.bounds ? grownToLeast(options.bounds, least, display.workArea) : null;
    this.win = new BrowserWindow({
      ...(bounds ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : withinArea(WINDOW_SIZE, display.workArea)),
      minWidth: least.width,
      minHeight: least.height,
      show: false,
      title: this.title,
      // Windows and Linux take a window's icon from the window; macOS takes the app's from its bundle.
      ...(process.platform === 'darwin' ? {} : { icon: path.join(app.getAppPath(), 'assets/icon-512.png') }),
      ...titleBarOptions(options.colours),
      // Keep the vibrancy active when another window is key; otherwise macOS draws a flat grey with nothing showing through.
      ...(process.platform === 'darwin' ? { visualEffectState: 'active' as const } : {}),
      backgroundColor: options.colours.background,
      // Transparent on macOS: otherwise, when a page cannot be handed to macOS layer by layer, Chromium composes the window
      // into a surface it does not clear, and the glass piles up and flickers (shared/clear-window.ts).
      ...clearWindowOptions(process.platform),
      webPreferences: secureWebPreferences({ session: options.chromeSession, preload: options.preloadPath, arguments: [schemeArgument(options.scheme), shellArgument(options.shell)] }),
    });
    const contents = this.win.webContents;
    this.trusted.add(contents.id);
    const id = contents.id;
    contents.once('destroyed', () => this.trusted.delete(id));
    // Hide the traffic lights from the first frame when the sidebar is not shown.
    if (process.platform === 'darwin' && !this.pinnedSides(options.shell).left) this.win.setWindowButtonVisibility(false);
    // The window's title is its space's name (the Window menu lists windows by it), not the page's <title>.
    this.win.on('page-title-updated', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (details) => details.preventDefault());
    contents.on('will-redirect', (details) => details.preventDefault());
    contents.on('did-fail-load', (_event, code, description, url) => {
      console.error(`[chrome] failed to load ${url}: ${code} ${description}`);
    });
    if (isDev) {
      contents.on('console-message', (details) => {
        console.log(`[chrome:${details.level}] ${details.message}`);
        // Input-method events in a terminal, as kinds and lengths only (never the text: renderer/components/terminal-ime.ts),
        // logged in the profile of a build run from source. No test can drive a real input method, so this is the trace.
        if (details.message.startsWith('[ime] ')) noteInputMethod(details.message);
      });
      this.win.on('focus', () => console.log('[window] focus'));
      this.win.on('blur', () => console.log('[window] blur'));
      this.win.on('show', () => console.log('[window] show', JSON.stringify(this.win.getContentBounds())));
      contents.on('before-input-event', (_event, input) => {
        if (input.type === 'keyDown') console.log(`[window] key ${input.key}`);
      });
    }
    const focus = options.focus !== false;
    this.win.once('ready-to-show', () => {
      mark('window-shown');
      if (!focus) {
        this.win.showInactive();
        return;
      }
      this.win.show();
      // Launched from a terminal or an agent, the app may come up inactive (grey traffic lights, clicks ignored).
      app.focus({ steal: true });
      this.win.focus();
    });
    void this.win.loadURL(CHROME_URL);
  }

  /** Which sidebars stand beside the stage in this window: wanted, and with the room for it (renderer/side-shapes.ts). */
  pinnedSides(shell: ShellLayout, scale = 1): { left: boolean; right: boolean } {
    return sidesWithRoom(this.win.getContentBounds().width / scale, { left: shell.sidebar === 'full' ? shell.sidebarWidth : null, right: shell.projects === 'full' ? shell.projectsWidth : null });
  }

  setTitle(title: string): void {
    if (title === this.title || this.win.isDestroyed()) return;
    this.title = title;
    this.win.setTitle(title);
  }

  private blur = false;
  private colours: WindowColours;

  setColours(colours: WindowColours): void {
    this.colours = colours;
    this.applyBackground();
  }

  /** macOS vibrancy: a transparent window background so the chrome's transparent areas blur the desktop. */
  setBlur(on: boolean): void {
    this.blur = on;
    if (this.win.isDestroyed()) return;
    if (process.platform === 'darwin') this.win.setVibrancy(on ? BEHIND_WINDOW : null);
    this.applyBackground();
  }

  private applyBackground(): void {
    if (this.win.isDestroyed()) return;
    this.win.setBackgroundColor(this.blur ? '#00000000' : this.colours.background);
    if (process.platform !== 'darwin') {
      try {
        this.win.setTitleBarOverlay({ color: this.colours.background, symbolColor: this.colours.symbol });
      } catch {
        /* no overlay controls on this window system */
      }
    }
  }

  /** Chrome UI zoom; the renderer reports pane geometry in CSS px, main converts with `uiScale`. */
  setUiScale(percent: number): void {
    if (!this.win.isDestroyed()) this.win.webContents.setZoomFactor(percent / 100);
  }

  /** To this window's chrome page only (routing: main/window-set.ts). */
  send<K extends EventChannel>(channel: K, payload: EventPayloads[K]): void {
    if (!this.win.isDestroyed() && !this.win.webContents.isDestroyed()) this.win.webContents.send(channel, payload);
  }

  focusChrome(): void {
    if (!this.win.isDestroyed()) this.win.webContents.focus();
  }

  toggleChromeDevTools(): void {
    if (this.win.isDestroyed()) return;
    const contents = this.win.webContents;
    if (contents.isDevToolsOpened()) contents.closeDevTools();
    else contents.openDevTools({ mode: 'detach' });
  }
}
