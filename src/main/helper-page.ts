// A page of the chrome's own in a transparent view over a window (the list under a login field, the send picker). Each is
// a process of its own, some 25 MB, and may not be used for days: it is made when it is first needed, and let go once it
// was not used for a while.

import { WebContentsView, type Session, type WebContents } from 'electron';
import type { EventChannel, EventPayloads } from '../shared/ipc.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';

/** How long a page that is not up stays. */
const IDLE_MS = 5 * 60_000;

export interface HelperPageOptions {
  /** Its file in the bundle (`fill.html`). */
  file: string;
  chromeSession: Session;
  preloadPath: string;
  /** What the page is started with (the colour scheme as it is then). */
  bootArguments: () => string[];
  /** Its webContents may call main from now on, and no longer. */
  onMade: (webContentsId: number) => void;
  onGone: (webContentsId: number) => void;
  /** Its renderer died: what it showed is gone. It is loaded again. */
  onLost: () => void;
  onBlur?: () => void;
}

export class HelperPage {
  private readonly options: HelperPageOptions;
  private made: { view: WebContentsView; id: number } | null = null;
  private ready = false;
  private waiting: Array<() => void> = [];
  private idle: NodeJS.Timeout | null = null;

  constructor(options: HelperPageOptions) {
    this.options = options;
  }

  /** The page's view, made now if there is none, and kept until `rest`. */
  get view(): WebContentsView {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    if (this.made) return this.made.view;
    const { options } = this;
    // (Quiet: it is made and shown in one go, while the user is in a page's field; it takes the keyboard only when told.)
    const view = new WebContentsView({ webPreferences: secureWebPreferences({ session: options.chromeSession, preload: options.preloadPath, arguments: options.bootArguments(), quiet: true }) });
    view.setBackgroundColor('#00000000');
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    view.setVisible(false);
    const contents = view.webContents;
    // A chrome page like the others: it never navigates and opens nothing.
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (details) => details.preventDefault());
    contents.on('will-redirect', (details) => details.preventDefault());
    contents.on('render-process-gone', (_event, details) => {
      this.ready = false;
      options.onLost();
      if (details.reason !== 'clean-exit' && !contents.isDestroyed()) setTimeout(() => !contents.isDestroyed() && contents.reload(), 300);
    });
    if (options.onBlur) contents.on('blur', options.onBlur);
    this.made = { view, id: contents.id };
    this.ready = false;
    options.onMade(contents.id);
    void contents.loadURL(`${CHROME_ORIGIN}/${options.file}`).catch((error: unknown) => console.warn(`[${options.file}] could not be loaded:`, error instanceof Error ? error.message : error));
    return view;
  }

  /** Its view while there is one: a question about it makes none. */
  get there(): WebContentsView | null {
    return this.made?.view ?? null;
  }

  owns(sender: WebContents): boolean {
    return this.made !== null && sender.id === this.made.id;
  }

  isFocused(): boolean {
    const contents = this.made?.view.webContents;
    return contents !== undefined && !contents.isDestroyed() && contents.isFocused();
  }

  /** The page's script runs: what waited for it is sent. */
  markReady(): void {
    this.ready = true;
    for (const send of this.waiting.splice(0)) send();
  }

  /** Tells the page, once it can hear; a page that is not there has nothing to be told (it asks as it starts). */
  send<K extends EventChannel>(channel: K, payload: EventPayloads[K]): void {
    const contents = this.made?.view.webContents;
    if (!contents) return;
    const send = (): void => {
      if (!contents.isDestroyed()) contents.send(channel, payload);
    };
    if (this.ready) send();
    else this.waiting.push(send);
  }

  /** It is not up any more: let go if it is not needed again soon. */
  rest(): void {
    if (!this.made || this.idle) return;
    this.idle = setTimeout(() => this.destroy(), IDLE_MS);
    this.idle.unref();
  }

  destroy(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.waiting = [];
    this.ready = false;
    const made = this.made;
    this.made = null;
    if (!made) return;
    this.options.onGone(made.id);
    const contents = made.view.webContents as WebContents | undefined;
    if (contents && !contents.isDestroyed()) contents.close();
  }
}
