// AskView: a transparent WebContentsView from the chrome origin that draws Mozel's questions (shared/ask.ts).
// Native child views always paint over the chrome page, so a card over a web page needs a view of its own, like the
// palette. It covers the card and the room around it while the page stays in use, and the whole window while a
// question holds it. The Asker decides what it shows and where.

import { WebContentsView, type BrowserWindow, type Rectangle, type Session, type WebContents } from 'electron';
import type { EventChannel, EventPayloads } from '../shared/ipc.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';

export class AskView {
  readonly view: WebContentsView;
  readonly win: BrowserWindow;
  private ready = false;
  private loaded = false;
  private waiting: Array<() => void> = [];
  private up = false;

  constructor(options: { win: BrowserWindow; chromeSession: Session; preloadPath: string; bootArguments: string[] }) {
    this.win = options.win;
    this.view = new WebContentsView({
      webPreferences: secureWebPreferences({ session: options.chromeSession, preload: options.preloadPath, arguments: options.bootArguments }),
    });
    this.view.setBackgroundColor('#00000000');
    this.view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    this.view.setVisible(false);
    const contents = this.view.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (details) => details.preventDefault());
    contents.on('will-redirect', (details) => details.preventDefault());
    // A page that died starts again and says so (`ask:ready`); until then nothing is sent to it.
    contents.on('render-process-gone', (_event, details) => {
      this.ready = false;
      if (details.reason !== 'clean-exit' && !contents.isDestroyed()) setTimeout(() => !contents.isDestroyed() && contents.reload(), 300);
    });
    void contents.loadURL(`${CHROME_ORIGIN}/ask.html`);
    this.win.contentView.addChildView(this.view);
  }

  get webContentsId(): number {
    return this.view.webContents.id;
  }

  /**
   * The page's script runs: what waited for it is sent. True when it runs again (the page died
   * and was loaded anew): what waited is stale then, and whoever shows things here shows them again.
   */
  markReady(): boolean {
    const again = this.loaded;
    this.loaded = true;
    this.ready = true;
    const waiting = this.waiting.splice(0);
    if (!again) for (const send of waiting) send();
    return again;
  }

  /** Sends to the page; before its script runs the message waits. */
  send<K extends EventChannel>(channel: K, payload: EventPayloads[K]): void {
    const send = (): void => this.page()?.send(channel, payload);
    if (this.ready) send();
    else this.waiting.push(send);
  }

  /** Puts the view on `bounds` (device-independent pixels of the window) and on screen. */
  place(bounds: Rectangle): void {
    this.view.setBounds(bounds);
    if (this.up) return;
    this.up = true;
    this.win.contentView.addChildView(this.view); // re-adding moves it above every tab view
    this.view.setVisible(true);
  }

  /** Above whatever was added since (a tab made while a question is up). */
  raise(): void {
    if (!this.up) return;
    const children = this.win.contentView.children;
    if (children[children.length - 1] !== this.view) this.win.contentView.addChildView(this.view);
  }

  hide(): void {
    if (!this.up) return;
    this.up = false;
    this.view.setVisible(false);
  }

  isUp(): boolean {
    return this.up;
  }

  focus(): void {
    this.page()?.focus();
  }

  isFocused(): boolean {
    return this.page()?.isFocused() ?? false;
  }

  destroy(): void {
    this.up = false;
    this.waiting = [];
    this.page()?.close();
  }

  /** The page, or null once it is gone: its window may close while a card is still leaving, and then the view has no contents at all. */
  private page(): WebContents | null {
    const contents = this.view.webContents as WebContents | undefined;
    return contents && !contents.isDestroyed() ? contents : null;
  }
}
