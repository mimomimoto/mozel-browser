// Mermaid diagrams in answers, drawn apart from the chrome page: a hidden window on a session of its own, in
// memory, that may load its one page and nothing else (no network, no permission, no preload, nothing it says is
// trusted). Main hands it the diagram's words and the page's colours and takes back an SVG, which the chrome page shows
// as an image (renderer/diagram.ts). One drawing at a time; the window is made at the first diagram and goes with the
// main window.

import { BrowserWindow, session as electronSession } from 'electron';
import { CHROME_ORIGIN, installChromeProtocol } from './protocol.ts';
import { secureWebPreferences } from './security.ts';
import { DIAGRAM_PNG_MAX } from '../shared/chat-save.ts';

/** The colours and the face a drawing is made with (Mermaid's theme variables), as the chrome page reads them. */
export const DIAGRAM_VARS = ['background', 'primaryColor', 'primaryTextColor', 'primaryBorderColor', 'secondaryColor', 'tertiaryColor', 'lineColor', 'textColor', 'noteBkgColor', 'noteTextColor', 'fontFamily'] as const;
const SVG_MAX = 4 * 1024 * 1024;
const DRAW_WAIT_MS = 15_000;
const PARTITION = 'mozel-diagrams';

export interface Drawn {
  svg: string | null;
  error: string | null;
}

export class Diagrams {
  private readonly rendererRoot: string;
  private win: BrowserWindow | null = null;
  private ready: Promise<BrowserWindow> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private installed = false;

  constructor(rendererRoot: string) {
    this.rendererRoot = rendererRoot;
  }

  /** One drawing; the next waits for it. */
  draw(code: string, vars: Record<string, string>, dark: boolean): Promise<Drawn> {
    const run = this.queue.then(() => this.drawOne(code, vars, dark));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * A drawing as a PNG (to be saved): drawn on a canvas by the same hidden page, at `scale` times
   * its size on `ground` (#rrggbb). The PNG's data address, or null where it could not be made.
   */
  png(svg: string, scale: number, ground: string): Promise<string | null> {
    const run = this.queue.then(async () => {
      if (!svg.startsWith('<svg') || svg.length > SVG_MAX) return null;
      const win = await this.window();
      const call = `window.diagramPng(${JSON.stringify(svg)}, ${Number(scale) || 1}, ${JSON.stringify(/^#[0-9a-f]{6}$/i.test(ground) ? ground : '')})`;
      let timer: NodeJS.Timeout | undefined;
      const answer: unknown = await Promise.race([
        win.webContents.executeJavaScript(call, false),
        new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('It took too long to draw')), DRAW_WAIT_MS))),
      ]).finally(() => clearTimeout(timer));
      const a = answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
      return typeof a['png'] === 'string' && a['png'].startsWith('data:image/png;base64,') && a['png'].length <= DIAGRAM_PNG_MAX ? a['png'] : null;
    });
    this.queue = run.catch(() => undefined);
    return run.catch(() => null);
  }

  /** The main window went (or the app goes): the hidden one goes too, so that it never keeps the app open. */
  close(): void {
    const win = this.win;
    this.win = null;
    this.ready = null;
    if (win && !win.isDestroyed()) win.destroy();
  }

  private async drawOne(code: string, vars: Record<string, string>, dark: boolean): Promise<Drawn> {
    try {
      const win = await this.window();
      const call = `window.drawDiagram(${JSON.stringify(code)}, ${JSON.stringify(vars)}, ${dark ? 'true' : 'false'})`;
      let timer: NodeJS.Timeout | undefined;
      const answer: unknown = await Promise.race([
        win.webContents.executeJavaScript(call, false),
        new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('It took too long to draw')), DRAW_WAIT_MS))),
      ]).finally(() => clearTimeout(timer));
      // Only an SVG of a sane size is taken; anything else is a failure, said in a line.
      const a = answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
      if (typeof a['svg'] === 'string' && a['svg'].startsWith('<svg') && a['svg'].length <= SVG_MAX) return { svg: a['svg'], error: null };
      return { svg: null, error: typeof a['error'] === 'string' ? a['error'].slice(0, 300) : 'It could not be drawn' };
    } catch (error) {
      if (error instanceof Error && /too long/.test(error.message)) this.close();
      return { svg: null, error: error instanceof Error ? error.message.slice(0, 300) : 'It could not be drawn' };
    }
  }

  private window(): Promise<BrowserWindow> {
    if (this.ready) return this.ready;
    const ready = (async () => {
      const ses = electronSession.fromPartition(PARTITION);
      if (!this.installed) {
        this.installed = true;
        installChromeProtocol(ses, this.rendererRoot);
        // Its one page and nothing else: no address of the web, no file, nothing the drawing might name.
        ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith(`${CHROME_ORIGIN}/diagram.`) }));
        ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
        ses.setPermissionCheckHandler(() => false);
      }
      const win = new BrowserWindow({ show: false, width: 1600, height: 1200, webPreferences: secureWebPreferences({ session: ses, ownPage: true }) });
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event) => event.preventDefault());
      win.webContents.on('render-process-gone', () => this.close());
      win.on('closed', () => {
        if (this.win === win) {
          this.win = null;
          this.ready = null;
        }
      });
      await win.loadURL(`${CHROME_ORIGIN}/diagram.html`);
      this.win = win;
      return win;
    })();
    this.ready = ready;
    ready.catch(() => this.close());
    return ready;
  }
}
