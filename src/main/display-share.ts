// A page's getDisplayMedia: after the user allowed `display-capture` (main/permissions.ts), Mozel's own card lists what
// the page may see (each screen, other apps' windows, the page's own tab), and the row the user presses is what the
// page gets. Cancel, a closed tab or a page that navigated away gives nothing. When macOS does not let Mozel record the
// screen, only the tab is offered, and the card says where to allow the rest.

import { BaseWindow, desktopCapturer, webContents as webContentsOf, type WebContents } from 'electron';
import { shareQuestion, type About, type Answer, type Question } from '../shared/ask.ts';
import { privacyPaneOf } from '../shared/system-access.ts';
import { shareRows, windowsAfterAsking } from '../shared/windows.ts';
import type { ShareChooser } from './sessions.ts';
import { screenAllowed } from './system-access.ts';
import { systemWindows } from './system-windows.ts';

interface ShareDeps {
  itemIdFor: (contents: WebContents) => string | null;
  ask: (question: Question, about: About, options: { id: string }) => Promise<Answer | null>;
  cancel: (id: string) => void;
  openUrl: (url: string) => void;
}

/** The screens and windows Electron lists (windows asked for before the macOS permission is read); null without it. */
async function sourcesNow(): Promise<Array<{ id: string; name: string }> | null> {
  const found = await windowsAfterAsking(() => desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } }), screenAllowed);
  return found ? found.map((source) => ({ id: source.id, name: source.name })) : null;
}

export function shareChooser(deps: ShareDeps): ShareChooser {
  return (request, callback) => {
    let done = false;
    const finish = (streams: Electron.Streams | null): void => {
      if (done) return;
      done = true;
      try {
        callback(streams);
      } catch (error) {
        // The frame went meanwhile: the page gets nothing.
        console.warn('[share] could not hand over the stream:', error);
      }
    };
    void (async () => {
      const frame = request.frame;
      let contents: WebContents | undefined;
      try {
        contents = frame && !frame.isDestroyed() ? webContentsOf.fromFrame(frame) : undefined;
      } catch {
        contents = undefined;
      }
      const itemId = contents ? deps.itemIdFor(contents) : null;
      if (!frame || !contents || itemId === null || !request.videoRequested) return finish(null);
      const page = contents;
      // The tab is offered only to the top frame: a subframe given its tab would see the page around it.
      const tab = frame.parent === null ? page.getTitle() || page.getURL() : null;
      const [found, system] = await Promise.all([sourcesNow(), systemWindows()]);
      // Every window of Mozel's, the sidebars' sheets (BaseWindows) too.
      const own = new Set(BaseWindow.getAllWindows().map((win) => win.getMediaSourceId()));
      const { rows, sources } = shareRows(found, own, system, process.pid, tab);
      if (rows.length === 0) return finish(null);
      const id = `share-${page.id}`;
      // The card closes when the page navigates or closes.
      const away = (): void => deps.cancel(id);
      page.once('did-navigate', away);
      page.once('destroyed', away);
      const answer = await deps.ask(shareQuestion(request.securityOrigin, rows, found !== null), { at: 'address', itemId }, { id });
      if (!page.isDestroyed()) {
        page.off('did-navigate', away);
        page.off('destroyed', away);
      }
      const action = answer?.action ?? '';
      if (action === 'settings') deps.openUrl(privacyPaneOf('screen'));
      if (action === 'tab' && tab !== null && !frame.isDestroyed()) return finish({ video: frame, ...(request.audioRequested ? { audio: frame } : {}) });
      const source = sources.get(action);
      return finish(source ? { video: source } : null);
    })().catch((error: unknown) => {
      console.warn('[share] could not ask:', error);
      finish(null);
    });
  };
}
