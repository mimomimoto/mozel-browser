// The agent's layer: a transparent view of Mozel's own over each page an agent drives, where its cursor is drawn
// (renderer/agent-layer.ts) and which takes the user's pointer while the agent drives.
//
// Why a view of its own: the page cannot read it or draw over it. It is another process in the chrome's own session
// (mozel://app), with no preload and no bridge; main draws it by running one call in it, as the swipe cue is drawn
// (main/swipe-cue.ts). Nothing of it is in the page's DOM, and nothing the page does reaches it.
//
// Where it stands: exactly over the page's view and directly above it in the window's views (never above the palette or
// a question's card, which stand higher), followed while it is up, since a split, a sidebar's glide or a resize moves
// the page. It is loaded before it is put into a window (one that loads inside a window takes the keyboard). A press on
// it gives it the keyboard; that is given to the window's own page at once, at the bar's Stop (`pressed`): the user is
// never kept from Mozel's own keys, and the agent's own presses go to the page itself (`sendInputEvent`), not through it.

import { WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron';
import type { CursorMessage } from '../shared/agent-cursor.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';

export interface LayerTarget {
  win: BrowserWindow;
  page: WebContentsView;
}

export interface AgentLayersDeps {
  chromeSession: Session;
  /** The window and the view that show a tab's page now; null where none does. */
  target: (itemId: string) => LayerTarget | null;
  /** The user pressed on the layer of a tab: the keyboard goes to the window's page (its Stop). */
  pressed: (itemId: string, win: BrowserWindow) => void;
}

interface Layer {
  view: WebContentsView;
  ready: Promise<void>;
  loaded: boolean;
  host: BrowserWindow | null;
  /** The agents drawn in it now, by their id. */
  agents: Set<string>;
}

/** How often a layer that is up follows its page (ms). */
const FOLLOW_MS = 50;

export class AgentLayers {
  private readonly deps: AgentLayersDeps;
  private readonly layers = new Map<string, Layer>();
  /** The tabs whose layer stands up now (driven and not taken over). */
  private wanted = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: AgentLayersDeps) {
    this.deps = deps;
  }

  /** The tabs driven now (and not taken over by the user): their layers up, every other one away. */
  set(itemIds: Iterable<string>): void {
    this.wanted = new Set(itemIds);
    for (const itemId of [...this.layers.keys()]) if (!this.wanted.has(itemId)) this.drop(itemId);
    for (const itemId of this.wanted) this.ensure(itemId);
    this.follow();
    if (this.wanted.size > 0 && !this.timer) {
      this.timer = setInterval(() => this.follow(), FOLLOW_MS);
      this.timer.unref?.();
    } else if (this.wanted.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Draws one thing of an agent over the tab's page (the layer is made, and loaded, first). */
  async draw(itemId: string, message: CursorMessage): Promise<void> {
    if (!this.wanted.has(itemId)) return;
    const layer = this.ensure(itemId);
    await layer.ready;
    if (message.kind === 'gone') layer.agents.delete(message.id);
    else layer.agents.add(message.id);
    const contents = layer.view.webContents;
    if (contents.isDestroyed()) return;
    this.follow();
    await contents.executeJavaScript(`globalThis.__agentLayer && globalThis.__agentLayer.draw(${JSON.stringify(message)})`).catch(() => undefined);
  }

  /** How long a glide takes in the tab's layer now (ms): shorter under Reduce Motion. */
  async glideMs(itemId: string): Promise<number> {
    const layer = this.layers.get(itemId);
    if (!layer) return 0;
    await layer.ready;
    const ms = (await layer.view.webContents.executeJavaScript('globalThis.__agentLayer ? globalThis.__agentLayer.glideMs() : 0').catch(() => 0)) as unknown;
    return typeof ms === 'number' && Number.isFinite(ms) ? Math.max(0, Math.min(1000, ms)) : 0;
  }

  /** Whether the tab's layer is up and in sight (its cursor is seen): a glide is waited for only then. */
  shown(itemId: string): boolean {
    const layer = this.layers.get(itemId);
    return layer !== undefined && layer.loaded && layer.view.getVisible();
  }

  /** The layer's own page of a tab, while there is one (tests look at it). */
  contents(itemId: string): WebContents | null {
    const layer = this.layers.get(itemId);
    return layer && !layer.view.webContents.isDestroyed() ? layer.view.webContents : null;
  }

  destroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const itemId of [...this.layers.keys()]) this.drop(itemId);
  }

  private ensure(itemId: string): Layer {
    const had = this.layers.get(itemId);
    if (had) return had;
    const view = new WebContentsView({ webPreferences: secureWebPreferences({ session: this.deps.chromeSession }) });
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    const contents = view.webContents;
    // A page of Mozel's own like the others: it never navigates and opens nothing.
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (details) => details.preventDefault());
    contents.on('will-redirect', (details) => details.preventDefault());
    // A press gives the layer the keyboard: it goes on to the window's page at once (the bar's Stop takes it).
    contents.on('focus', () => {
      const host = this.layers.get(itemId)?.host;
      if (host && !host.isDestroyed()) this.deps.pressed(itemId, host);
    });
    const layer: Layer = {
      view,
      loaded: false,
      host: null,
      agents: new Set(),
      ready: new Promise<void>((resolve) => {
        contents.once('did-finish-load', () => resolve());
        contents.once('did-fail-load', () => resolve());
      }),
    };
    void layer.ready.then(() => {
      layer.loaded = true;
      if (!contents.isDestroyed()) contents.setZoomFactor(1);
      this.follow();
    });
    // Loaded before it is in a window: a view that loads inside one takes the keyboard from the page that has it.
    void contents.loadURL(`${CHROME_ORIGIN}/agent-layer.html`);
    this.layers.set(itemId, layer);
    return layer;
  }

  private drop(itemId: string): void {
    const layer = this.layers.get(itemId);
    if (!layer) return;
    this.layers.delete(itemId);
    if (layer.host && !layer.host.isDestroyed()) layer.host.contentView.removeChildView(layer.view);
    if (!layer.view.webContents.isDestroyed()) layer.view.webContents.close();
  }

  /** Each layer over its page, just above it, or out of sight where its page is. */
  private follow(): void {
    for (const [itemId, layer] of this.layers) {
      if (!layer.loaded) continue;
      const target = this.deps.target(itemId);
      const bounds = target && !target.win.isDestroyed() && !target.page.webContents.isDestroyed() && target.page.getVisible() ? target.page.getBounds() : null;
      // Off screen (a page set aside while a sheet glides, x far to the left) is out of sight too.
      if (!target || !bounds || bounds.width <= 0 || bounds.height <= 0 || bounds.x < -1000) {
        if (layer.view.getVisible()) layer.view.setVisible(false);
        continue;
      }
      if (layer.host !== target.win) {
        if (layer.host && !layer.host.isDestroyed()) layer.host.contentView.removeChildView(layer.view);
        layer.host = target.win;
      }
      const children = target.win.contentView.children;
      const under = children.indexOf(target.page);
      const at = children.indexOf(layer.view);
      // Directly above its page: anything higher (the palette, a question's card) stays above it.
      if (under !== -1 && at !== under + 1) {
        if (at !== -1) target.win.contentView.removeChildView(layer.view);
        const now = target.win.contentView.children.indexOf(target.page);
        target.win.contentView.addChildView(layer.view, now + 1);
      }
      const was = layer.view.getBounds();
      if (was.x !== bounds.x || was.y !== bounds.y || was.width !== bounds.width || was.height !== bounds.height) layer.view.setBounds(bounds);
      if (!layer.view.getVisible()) layer.view.setVisible(true);
    }
  }
}
