// The send picker's view: a transparent WebContentsView from the chrome origin that draws the card for sending part of a
// page to a conversation (renderer/picker.ts), above the page, under the page bar's Agent button or at the pointer.
// page-agent.ts decides what it offers and where it goes; this file shows it, keeps the offer, validates what comes
// back against it, and closes it.
//
// Keyboard: opened from the bar (the chrome page had the keyboard because its button was pressed) or by a key, the view
// takes the keyboard and returns it to where it came from (the bar's button, the page). Opened from the page's context
// menu by the pointer, the page keeps the keyboard, as under a native menu: the navigation keys reach the card through
// the page (`before-input-event`), and a click elsewhere closes it. A click on the card gives the view the keyboard for
// that moment. As with the fill list (fill-view.ts), the view is added to a window only while shown, because a view
// present from the start receives the window's focus along with the chrome page. Its page is there only while it is of
// use (helper-page.ts).
//
// Pointer: the view covers only the card and the room for its shadow; everywhere else the pointer belongs to the page.

import type { BrowserWindow, Rectangle, WebContents } from 'electron';
import type { EventChannel, EventPayloads, PickerAction, PickerShow } from '../shared/ipc.ts';
import { HelperPage, type HelperPageOptions } from './helper-page.ts';
import { pickerRefusal, type PickerOffer } from './page-agent.ts';

/** The keys that navigate the card; they reach it through the page while the page keeps the keyboard. */
const RELAYED = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab', 'Enter', 'Escape', 'Home', 'End', ' ']);

/** How a picker closed: something was sent or started, Escape, or the user went elsewhere (then nothing takes the keyboard back). */
type PickerEnd = 'sent' | 'started' | 'escape' | 'elsewhere';

interface PickerOpen {
  offer: PickerOffer;
  show: PickerShow;
  /** The view's box in the window, in window points. */
  bounds: Rectangle;
  win: BrowserWindow;
  /** The page it was opened for, and its window's chrome page. */
  page: WebContents;
  chrome: WebContents;
  /** Where it was opened from; the keyboard returns there. */
  origin: 'bar' | 'page';
  /** The view takes the keyboard (opened from the bar, or by a key); otherwise the page keeps it. */
  takesKeys: boolean;
}

interface SendPickerOptions extends Pick<HelperPageOptions, 'chromeSession' | 'preloadPath' | 'bootArguments' | 'onMade' | 'onGone'> {
  /** A click on a conversation, or Send to N: the offer it was made for, the conversations, the action. */
  act: (offer: PickerOffer, threadIds: readonly string[], action: PickerAction) => void;
  /** "Start a conversation about this page". */
  start: (offer: PickerOffer) => void;
  /** "Ask about this page": the page's own conversation beside it; `keys`: the picker had the keyboard. */
  chat: (offer: PickerOffer, keys: boolean) => void;
  /** A page bar's picker opened (its item) or closed (null); `back`: that bar's button takes the keyboard again. */
  barState: (itemId: string | null, back: string | null) => void;
}

export class SendPicker {
  private readonly page: HelperPage;
  private readonly options: SendPickerOptions;
  private open: (PickerOpen & { off: Array<() => void> }) | null = null;
  /** The window whose content view currently holds the view. */
  private holder: BrowserWindow | null = null;

  constructor(options: SendPickerOptions) {
    this.options = options;
    const { chromeSession, preloadPath, bootArguments, onMade, onGone } = options;
    this.page = new HelperPage({
      file: 'picker.html',
      chromeSession,
      preloadPath,
      bootArguments,
      onMade,
      onGone,
      onLost: () => this.close('elsewhere'),
      // It had the keyboard and lost it (a click beside it, the palette, another window): close.
      onBlur: () => this.close('elsewhere'),
    });
  }

  /** The page's script is running: send what waited for it. */
  markReady(sender: WebContents): void {
    this.own(sender);
    this.page.markReady();
  }

  send<K extends EventChannel>(channel: K, payload: EventPayloads[K]): void {
    this.page.send(channel, payload);
  }

  isFocused(): boolean {
    return this.page.isFocused();
  }

  /** Shows the card for an offer, on top in the window that shows its page; one at a time. */
  show(open: PickerOpen): void {
    this.close('elsewhere');
    const { win, page, chrome, offer } = open;
    if (win.isDestroyed() || page.isDestroyed()) return;
    const id = offer.id;
    const mine = (): boolean => this.open?.offer.id === id;
    const off: Array<() => void> = [];
    // The page keeps the keyboard: navigation keys reach the card through it, and nothing else is intercepted.
    const onKey = (event: Electron.Event, input: Electron.Input): void => {
      if (!mine() || input.type !== 'keyDown' || !RELAYED.has(input.key) || input.meta || input.control || input.alt) return;
      event.preventDefault();
      this.send('picker:key', { id, key: input.key, shift: input.shift });
    };
    // A click on the page beside the card: the user moved on.
    const onMouse = (_event: Electron.Event, mouse: Electron.MouseInputEvent): void => {
      if (mine() && mouse.type === 'mouseDown') this.close('elsewhere');
    };
    // The page lost the keyboard: to the card (a click on it), which keeps it open, or to something else.
    const onBlur = (): void => {
      setTimeout(() => {
        if (mine() && !this.isFocused()) this.close('elsewhere');
      }, 80);
    };
    const onNavigate = (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>): void => {
      if (mine() && details.isMainFrame && !details.isSameDocument) this.close('elsewhere');
    };
    const onGone = (): void => this.close('elsewhere');
    const onChromeFocus = (): void => {
      if (mine() && !open.takesKeys) this.close('elsewhere');
    };
    page.on('before-mouse-event', onMouse);
    page.on('did-start-navigation', onNavigate);
    page.once('destroyed', onGone);
    off.push(() => page.removeListener('before-mouse-event', onMouse), () => page.removeListener('did-start-navigation', onNavigate), () => page.removeListener('destroyed', onGone));
    if (!open.takesKeys) {
      page.on('before-input-event', onKey);
      page.on('blur', onBlur);
      off.push(() => page.removeListener('before-input-event', onKey), () => page.removeListener('blur', onBlur));
    }
    if (!chrome.isDestroyed()) {
      chrome.on('focus', onChromeFocus);
      off.push(() => !chrome.isDestroyed() && chrome.removeListener('focus', onChromeFocus));
    }
    win.on('resize', onGone);
    win.once('closed', onGone);
    off.push(() => !win.isDestroyed() && win.removeListener('resize', onGone), () => !win.isDestroyed() && win.removeListener('closed', onGone));
    this.open = { ...open, off };
    const view = this.page.view;
    this.send('picker:show', open.show);
    if (this.holder && this.holder !== win && !this.holder.isDestroyed() && this.holder.contentView.children.includes(view)) this.holder.contentView.removeChildView(view);
    this.holder = win;
    view.setBounds(open.bounds);
    // Re-adding moves it above every view of the window.
    win.contentView.addChildView(view);
    view.setVisible(true);
    if (open.takesKeys) view.webContents.focus();
    if (open.origin === 'bar') this.options.barState(offer.itemId, null);
  }

  /** Hides the card; after a send, a start or Escape the keyboard returns to where the picker was opened from. */
  close(how: PickerEnd): void {
    const open = this.open;
    if (!open) return;
    this.open = null;
    for (const off of open.off) off();
    const view = this.page.there;
    view?.setVisible(false);
    // Removed from the window again, for the reason given at the top of this file.
    if (view && this.holder && !this.holder.isDestroyed() && this.holder.contentView.children.includes(view)) this.holder.contentView.removeChildView(view);
    this.send('picker:clear', { id: open.offer.id });
    this.page.rest();
    const back = how === 'sent' || how === 'escape';
    if (back && open.origin === 'bar' && !open.chrome.isDestroyed()) open.chrome.focus();
    else if (back && !open.page.isDestroyed()) open.page.focus();
    if (open.origin === 'bar') this.options.barState(null, back ? open.offer.itemId : null);
  }

  /**
   * A click on a conversation, or Send to N with several selected: done if the open picker offered each of them, refused
   * otherwise (pointing goes to one conversation only).
   */
  sendFrom(sender: WebContents, request: { id: string; threadId?: string | undefined; threadIds?: string[] | undefined; action: PickerAction }): void {
    this.own(sender);
    const offer = this.open?.offer ?? null;
    const threadIds = [...new Set(request.threadIds ?? (request.threadId !== undefined ? [request.threadId] : []))];
    if (threadIds.length === 0) throw new Error('Refused: no conversation was chosen');
    if (threadIds.length > 1 && request.action === 'point') throw new Error('Refused: the pointer goes to one conversation');
    const refusal = threadIds.map((threadId) => pickerRefusal(offer, { id: request.id, threadId, action: request.action })).find((one) => one !== null) ?? null;
    if (refusal !== null || !offer) throw new Error(`Refused: ${refusal ?? 'nothing is open'}`);
    this.close('sent');
    this.options.act(offer, threadIds, request.action);
  }

  startFrom(sender: WebContents, id: string): void {
    this.own(sender);
    const offer = this.open?.offer;
    if (offer?.id !== id) throw new Error('Refused: not the picker that is open');
    this.close('started');
    this.options.start(offer);
  }

  /** Ask About This Page: done if the open picker offered it, refused otherwise. */
  chatFrom(sender: WebContents, id: string, keys: boolean): void {
    this.own(sender);
    const open = this.open;
    if (open?.offer.id !== id) throw new Error('Refused: not the picker that is open');
    if (open.offer.chat !== true) throw new Error('Refused: that was not offered for this page');
    this.close('started');
    this.options.chat(open.offer, keys);
  }

  closeFrom(sender: WebContents, id: string): void {
    this.own(sender);
    if (this.open?.offer.id === id) this.close('escape');
  }

  destroy(): void {
    this.open = null;
    this.page.destroy();
  }

  /** Only the picker's own page may send these. */
  private own(sender: WebContents): void {
    if (!this.page.owns(sender)) throw new Error('Rejected: not the send picker');
  }
}
