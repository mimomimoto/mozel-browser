// The popup of an extension's action button (opened from the Extensions menu). Electron has no toolbar, so Mozel hosts
// the popup page in a WebContentsView on the web session, its top right corner where it is told (under the right end of
// the page's bar, where Chrome anchors one when its toolbar is hidden).
//
// It takes its page's size, within Chrome's limits (25 by 25 to 800 by 600) and inside the window, and follows it while
// the page changes. The size comes from Chromium's `preferred-size-changed`, sent after every layout. While the page is
// being captured (DevTools focus emulation counts as capture in Electron 45) Chromium sends nothing, and the page is
// asked in an isolated world instead (shared/popup-size.ts). Nothing shows before the page has loaded and its size is
// known, so no empty box of another size flashes.
//
// A click elsewhere or Escape closes it. What it opens in a window of its own (its settings, usually) and links that leave
// the extension's origin open as tabs; the popup never navigates away.

import { WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron';
import { POPUP_SIZE_WORLD, popupBounds, popupSizeScript, readPopupSize, sizeKey, type PopupSize } from '../shared/popup-size.ts';
import { decideNavigation } from './policy.ts';
import { secureWebPreferences } from './security.ts';

/** How long after load a popup waits for Chromium's size before it asks the page itself (ms). */
const SIZE_WAIT_MS = 1000;

interface Shown {
  view: WebContentsView;
  /** Its top right corner, in window points. */
  corner: { x: number; y: number };
  /** Its page's last reported size; null before the first. */
  size: PopupSize | null;
  /** Its page has loaded (the first document or a later one of the extension's). */
  loaded: boolean;
  /** The page is being asked for its size because Chromium sends none; Chromium's reports are ignored from then on. */
  reading: boolean;
  /** Counts loaded documents, so a reader of an older document stops. */
  loads: number;
  /** It was given the keyboard (once, when first shown). */
  focused: boolean;
}

export class ExtensionPopup {
  private shown: Shown | null = null;
  private readonly win: BrowserWindow;
  private readonly session: Session;
  private readonly openUrl: (url: string) => void;
  private readonly openPage: (url: string) => void;

  /** `openUrl`: a web address in a tab; `openPage`: a page of the extension in one. */
  constructor(options: { win: BrowserWindow; session: Session; openUrl: (url: string) => void; openPage: (url: string) => void }) {
    this.win = options.win;
    this.session = options.session;
    this.openUrl = options.openUrl;
    this.openPage = options.openPage;
    this.win.on('resize', () => this.close());
    this.win.on('blur', () => this.close());
  }

  open(url: string, corner: { x: number; y: number }): void {
    this.close();
    // Not `URL.origin`: outside a browser it is "null" for chrome-extension:, and no page of the extension could navigate.
    const parsed = new URL(url);
    const origin = `${parsed.protocol}//${parsed.host}`;
    const view = new WebContentsView({
      webPreferences: { ...secureWebPreferences({ session: this.session }), enablePreferredSizeMode: true },
    });
    view.setBackgroundColor('#ffffff');
    const shown: Shown = { view, corner, size: null, loaded: false, reading: false, loads: 0, focused: false };
    const contents = view.webContents;
    /** Opens an address in a tab. The popup closes then, as Chrome's does, once its page has its answer. */
    const inTab = (to: string): void => {
      if (to.startsWith(origin + '/')) this.openPage(to);
      else if (decideNavigation(to).action === 'allow') this.openUrl(to);
      else return;
      setImmediate(() => {
        if (this.shown === shown) this.close();
      });
    };
    contents.setWindowOpenHandler((details) => {
      inTab(details.url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (details) => {
      if (details.url.startsWith(origin + '/')) return;
      details.preventDefault();
      inTab(details.url);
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
        // If Chromium sends no size although nothing captures the page, the page is asked.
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
    // The page closed itself (window.close()), as many do once their work is done: some as they open, before they were seen.
    contents.once('destroyed', () => {
      if (this.shown === shown) this.close();
    });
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
    // (A page that closed itself leaves its view with no contents at all, not with destroyed ones.)
    const contents = shown.view.webContents as WebContents | undefined;
    if (contents && !contents.isDestroyed()) contents.close();
  }

  /** Applies the page's size (null: the last one) once the page has loaded, and gives it the keyboard the first time. */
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

  /** Asks the page for its size, again after every answer, while this document is shown. */
  private read(shown: Shown, load: number): void {
    shown.reading = true;
    const contents = shown.view.webContents;
    const ask = (known: string): void => {
      if (this.shown !== shown || shown.loads !== load || contents.isDestroyed()) return;
      contents.executeJavaScriptInIsolatedWorld(POPUP_SIZE_WORLD, [{ code: popupSizeScript(known) }]).then(
        (raw: unknown) => {
          if (this.shown !== shown || shown.loads !== load || contents.isDestroyed()) return;
          // In CSS pixels: window points at the popup's zoom. The next comparison uses CSS pixels.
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
