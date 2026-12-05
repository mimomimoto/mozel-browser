// ExtensionPopup: the window that opens when an extension's action button is pressed (its item in
// the menu bar's Extensions menu). Chrome draws this itself; Electron has no
// toolbar, so Mozel hosts the popup page in a WebContentsView on the web session (the extension's
// own session), its top right corner where it is told (under the right end of the page's bar, as
// Chrome anchors one when its toolbar is hidden).
//
// It takes its page's size, between Chrome's limits (25 by 25 to 800 by 600) and inside the window,
// and follows it while the page changes (a blocker's popup grows after it has loaded). The size is
// Chromium's own (`preferred-size-changed`), which comes after every layout of the page; while the
// page is being captured Chromium says nothing (DevTools' focus emulation, which Playwright turns on
// for every page, is such a capture in Electron 45), and then the page is asked
// for it in an isolated world (shared/popup-size.ts). Nothing shows before the page has loaded and
// its size is known: the view has no size until then, so no empty box of another size flashes.
//
// Clicking anywhere else closes it, so does Escape. Links that leave the extension origin open as
// tabs; the popup itself never navigates away.

import { WebContentsView, type BrowserWindow, type Session } from 'electron';
import { POPUP_SIZE_WORLD, popupBounds, popupSizeScript, readPopupSize, sizeKey, type PopupSize } from '../shared/popup-size.ts';
import { decideNavigation } from './policy.ts';
import { secureWebPreferences } from './security.ts';

/** How long after its page has loaded a popup waits for Chromium's size before it asks the page itself (ms). */
const SIZE_WAIT_MS = 1000;

/** The popup that is open. */
interface Shown {
  view: WebContentsView;
  /** Where its top right corner stands, in the window's own points. */
  corner: { x: number; y: number };
  /** Its page's size as last told, null before the first. */
  size: PopupSize | null;
  /** Its page has loaded (the first document or a later one of the extension's). */
  loaded: boolean;
  /** The page is asked for its size (Chromium says nothing): Chromium's word is no longer heard. */
  reading: boolean;
  /** Counts the documents that have loaded in it: a reader of an older one stops. */
  loads: number;
  /** It was handed the keyboard (once, when it was first shown). */
  focused: boolean;
}

export class ExtensionPopup {
  private shown: Shown | null = null;
  private readonly win: BrowserWindow;
  private readonly session: Session;
  private readonly openUrl: (url: string) => void;

  constructor(options: { win: BrowserWindow; session: Session; openUrl: (url: string) => void }) {
    this.win = options.win;
    this.session = options.session;
    this.openUrl = options.openUrl;
    this.win.on('resize', () => this.close());
    this.win.on('blur', () => this.close());
  }

  open(url: string, corner: { x: number; y: number }): void {
    this.close();
    // Not `URL.origin`: outside a browser that is the string "null" for chrome-extension:, and
    // no page of the extension would have been allowed to follow another.
    const parsed = new URL(url);
    const origin = `${parsed.protocol}//${parsed.host}`;
    const view = new WebContentsView({
      webPreferences: { ...secureWebPreferences({ session: this.session }), enablePreferredSizeMode: true },
    });
    view.setBackgroundColor('#ffffff');
    const shown: Shown = { view, corner, size: null, loaded: false, reading: false, loads: 0, focused: false };
    const contents = view.webContents;
    contents.setWindowOpenHandler((details) => {
      if (decideNavigation(details.url).action === 'allow') this.openUrl(details.url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (details) => {
      if (details.url.startsWith(origin + '/')) return;
      details.preventDefault();
      if (decideNavigation(details.url).action === 'allow') this.openUrl(details.url);
    });
    contents.on('preferred-size-changed', (_event, size) => {
      if (!shown.reading) this.fit(shown, size);
    });
    contents.on('did-finish-load', () => {
      shown.loaded = true;
      shown.loads += 1;
      const load = shown.loads;
      if (shown.reading || contents.isBeingCaptured()) this.read(shown, load);
      else {
        this.fit(shown, null);
        // Should Chromium say nothing although nothing captures the page, the page is asked.
        setTimeout(() => {
          if (this.shown === shown && shown.loads === load && !shown.size && !shown.reading) this.read(shown, load);
        }, SIZE_WAIT_MS);
      }
    });
    contents.on('blur', () => this.close());
    contents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault();
        this.close();
      }
    });
    contents.on('render-process-gone', () => this.close());
    this.shown = shown;
    // Drawn above the page, with no size until its own is known (`fit`).
    this.win.contentView.addChildView(view);
    void contents.loadURL(url);
  }

  close(): void {
    const shown = this.shown;
    if (!shown) return;
    this.shown = null;
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(shown.view);
    if (!shown.view.webContents.isDestroyed()) shown.view.webContents.close();
  }

  isOpen(): boolean {
    return this.shown !== null;
  }

  /** The page's size is `size` (null: as last told): once its page has loaded the popup takes it, and the keyboard the first time. */
  private fit(shown: Shown, size: PopupSize | null): void {
    if (this.shown !== shown) return;
    if (size) shown.size = { width: size.width, height: size.height };
    if (!shown.loaded || !shown.size) return;
    const content = this.win.getContentBounds();
    shown.view.setBounds(popupBounds(shown.size, shown.corner, content));
    if (shown.focused) return;
    shown.focused = true;
    shown.view.webContents.focus();
  }

  /** Asks the page for its size, again after every answer, for as long as this document is shown (an answer for a document that went is a rejection). */
  private read(shown: Shown, load: number): void {
    shown.reading = true;
    const contents = shown.view.webContents;
    const ask = (known: string): void => {
      if (this.shown !== shown || shown.loads !== load || contents.isDestroyed()) return;
      contents.executeJavaScriptInIsolatedWorld(POPUP_SIZE_WORLD, [{ code: popupSizeScript(known) }]).then(
        (raw: unknown) => {
          if (this.shown !== shown || shown.loads !== load || contents.isDestroyed()) return;
          // In the page's CSS pixels: the window's points at the popup's zoom. The next question compares CSS pixels.
          const css = readPopupSize(raw);
          if (!css) return;
          const zoom = contents.getZoomFactor();
          this.fit(shown, { width: Math.ceil(css.width * zoom), height: Math.ceil(css.height * zoom) });
          ask(sizeKey(css));
        },
        () => undefined,
      );
    };
    ask('');
  }
}
