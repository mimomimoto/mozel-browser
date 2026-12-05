// FillView: a transparent WebContentsView from the chrome origin that draws the list under a
// page's login or card field (main/autofill.ts decides what is in it and where it stands). Native
// views paint over the chrome page, so a list over a web page lives in a view of its own, as a
// question does (main/ask-view.ts). It covers the list and the room for its shadow, nothing more.
//
// Shown, it does not take the keyboard: the page keeps it, and the arrow keys and Return reach the
// list through the tab (main/autofill.ts). A press on a row gives the view the keyboard for that
// moment; once the row is filled the page has it back.

import { WebContentsView, type BrowserWindow, type Rectangle, type Session } from 'electron';
import type { EventChannel, EventPayloads, FillShow } from '../shared/ipc.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';

export class FillView {
  readonly view: WebContentsView;
  readonly win: BrowserWindow;
  private ready = false;
  private waiting: Array<() => void> = [];
  private up = false;
  private shownId: string | null = null;

  constructor(options: { win: BrowserWindow; chromeSession: Session; preloadPath: string; bootArguments: string[] }) {
    this.win = options.win;
    this.view = new WebContentsView({
      webPreferences: secureWebPreferences({ session: options.chromeSession, preload: options.preloadPath, arguments: options.bootArguments }),
    });
    this.view.setBackgroundColor('#00000000');
    this.view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    this.view.setVisible(false);
    const contents = this.view.webContents;
    // A chrome page like the others: it never navigates and opens nothing.
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (details) => details.preventDefault());
    contents.on('will-redirect', (details) => details.preventDefault());
    contents.on('render-process-gone', (_event, details) => {
      this.ready = false;
      this.hide();
      if (details.reason !== 'clean-exit' && !contents.isDestroyed()) setTimeout(() => !contents.isDestroyed() && contents.reload(), 300);
    });
    // Put into the window only when it is first shown: a view in the window from the start is told the
    // window's focus along with the chrome page (both report `isFocused()` after the chrome takes it).
    void contents.loadURL(`${CHROME_ORIGIN}/fill.html`);
  }

  get webContentsId(): number {
    return this.view.webContents.id;
  }

  /** The page's script runs: what waited for it is sent. */
  markReady(): void {
    this.ready = true;
    for (const send of this.waiting.splice(0)) send();
  }

  send<K extends EventChannel>(channel: K, payload: EventPayloads[K]): void {
    const send = (): void => {
      if (!this.view.webContents.isDestroyed()) this.view.webContents.send(channel, payload);
    };
    if (this.ready) send();
    else this.waiting.push(send);
  }

  /** Draws the list and puts the view on `bounds` (the window's points), above every tab. */
  show(payload: FillShow, bounds: Rectangle): void {
    this.shownId = payload.id;
    this.send('fill:show', payload);
    this.view.setBounds(bounds);
    this.win.contentView.addChildView(this.view);
    if (!this.up) {
      this.up = true;
      this.view.setVisible(true);
    }
  }

  /** The row the keyboard is on. */
  active(id: string, index: number): void {
    if (this.shownId === id) this.send('fill:active', { id, index });
  }

  hide(): void {
    if (this.shownId === null && !this.up) return;
    const id = this.shownId;
    this.shownId = null;
    this.up = false;
    this.view.setVisible(false);
    // Out of the window again, for the reason the constructor gives.
    if (this.win.contentView.children.includes(this.view)) this.win.contentView.removeChildView(this.view);
    this.send('fill:clear', { id });
  }

  isUp(): boolean {
    return this.up;
  }

  shown(): string | null {
    return this.shownId;
  }

  isFocused(): boolean {
    return !this.view.webContents.isDestroyed() && this.view.webContents.isFocused();
  }

  destroy(): void {
    this.up = false;
    this.waiting = [];
    const contents = this.view.webContents as typeof this.view.webContents | undefined;
    if (contents && !contents.isDestroyed()) contents.close();
  }
}
