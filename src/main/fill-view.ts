// The view that draws the autofill list under a page's login or card field (main/autofill.ts decides its content and
// position), from the chrome origin. Native views paint over the chrome page, so a list over a web page needs its own
// view, like a question (main/ask-view.ts). It covers the list and its shadow, nothing more, and its page is there only
// while it is of use (main/helper-page.ts).
//
// Showing it does not take the keyboard: the page keeps it, and arrow keys and Return reach the list through the tab
// (main/autofill.ts). A press on a row gives the view the keyboard briefly; once the row is filled the page has it back.

import type { BrowserWindow, Rectangle, WebContents } from 'electron';
import type { EventChannel, EventPayloads, FillShow } from '../shared/ipc.ts';
import { HelperPage, type HelperPageOptions } from './helper-page.ts';

export class FillView {
  readonly win: BrowserWindow;
  private readonly page: HelperPage;
  private up = false;
  private shownId: string | null = null;

  constructor(options: { win: BrowserWindow } & Pick<HelperPageOptions, 'chromeSession' | 'preloadPath' | 'bootArguments' | 'onMade' | 'onGone'>) {
    const { win, ...rest } = options;
    this.win = win;
    this.page = new HelperPage({ ...rest, file: 'fill.html', onLost: () => this.hide() });
  }

  owns(sender: WebContents): boolean {
    return this.page.owns(sender);
  }

  markReady(): void {
    this.page.markReady();
  }

  send<K extends EventChannel>(channel: K, payload: EventPayloads[K]): void {
    this.page.send(channel, payload);
  }

  /** Draws the list and places the view at `bounds` (window points), above every tab. */
  show(payload: FillShow, bounds: Rectangle): void {
    this.shownId = payload.id;
    const view = this.page.view;
    this.send('fill:show', payload);
    view.setBounds(bounds);
    // In the window only while it shows: a view there from the start gets the window's focus along with the chrome page
    // (both report `isFocused()` after the chrome takes it).
    this.win.contentView.addChildView(view);
    if (!this.up) {
      this.up = true;
      view.setVisible(true);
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
    const view = this.page.there;
    if (!view) return;
    view.setVisible(false);
    if (this.win.contentView.children.includes(view)) this.win.contentView.removeChildView(view);
    this.send('fill:clear', { id });
    this.page.rest();
  }

  isFocused(): boolean {
    return this.page.isFocused();
  }

  destroy(): void {
    this.up = false;
    this.page.destroy();
  }
}
