// What plays (shared/now-playing.ts): follows the tab whose media plays, reads what it plays in an isolated world, and
// carries out the strip's commands there. The page's own scripts never see these scripts.
import type { WebContents } from 'electron';
import type { WebItem } from '../shared/ipc.ts';
import { MEDIA_READ_SCRIPT, NOW_PLAYING_WORLD, mediaCommandScript, nowPlayingOf, playingTarget, readMediaLook, sameNowPlaying, type MediaCommand, type MediaLook, type NowPlaying } from '../shared/now-playing.ts';

/** What a tab's page told about its media. */
export type MediaEvent = 'started' | 'paused' | 'audible' | 'navigated' | 'title';

export interface NowPlayingDeps {
  contentsFor: (itemId: string) => WebContents | null | undefined;
  webItem: (itemId: string) => WebItem | undefined;
  items: () => ReadonlyArray<{ id: string; kind: string; audible?: boolean }>;
  publish: (now: NowPlaying | null) => void;
}

/** How long a read of the page may take before the strip goes on without it. */
const READ_MS = 1000;
/** Events come in bursts (a track that starts brings three): one read after them. */
const SETTLE_MS = 120;

export class NowPlayingWatch {
  private current: string | null = null;
  private shown: NowPlaying | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private round = 0;

  private readonly deps: NowPlayingDeps;

  constructor(deps: NowPlayingDeps) {
    this.deps = deps;
  }

  /** What the strip shows now (a page that opens late asks). */
  now(): NowPlaying | null {
    return this.shown;
  }

  note(itemId: string, event: MediaEvent): void {
    // Followed from its first sound: a video without sound (a site's moving backdrop) is not what plays.
    if (event === 'audible' && this.deps.webItem(itemId)?.audible) this.current = itemId;
    // Another document: what played there has gone with it (a page that changes its own address keeps playing and says nothing).
    if (event === 'navigated' && this.current === itemId) this.current = null;
    if (event === 'title' && this.current !== itemId) return;
    this.soon();
  }

  /** The tabs changed: the followed one may have closed, been muted or renamed. Only what the strip shows is compared. */
  stateChanged(): void {
    if (!this.shown && !this.current) {
      if (this.deps.items().some((i) => i.kind === 'web' && i.audible === true)) this.soon();
      return;
    }
    const item = this.current ? this.deps.webItem(this.current) : undefined;
    if (!item || !this.shown || item.id !== this.shown.itemId || item.muted !== this.shown.muted || item.favicon !== this.shown.favicon) this.soon();
  }

  async command(itemId: string, command: MediaCommand): Promise<boolean> {
    const contents = this.deps.contentsFor(itemId);
    if (!contents || contents.isDestroyed()) return false;
    let done: boolean;
    try {
      done = (await contents.executeJavaScriptInIsolatedWorld(NOW_PLAYING_WORLD, [{ code: mediaCommandScript(command) }], true)) === true;
    } catch {
      done = false;
    }
    if (command.kind === 'play' && done) this.current = itemId;
    await this.refresh();
    return done;
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private soon(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, SETTLE_MS);
  }

  private async refresh(): Promise<void> {
    const round = ++this.round;
    const target = playingTarget(this.current, this.deps.items());
    this.current = target;
    if (!target) return this.show(null);
    const look = await this.read(target);
    // A newer round began while this one waited for the page: that one says what is true.
    if (round !== this.round) return;
    const item = this.deps.webItem(target);
    if (!item) {
      this.current = null;
      return this.show(null);
    }
    const seen: MediaLook = look ?? { has: false, paused: false, volume: 1, seekable: false, video: false, title: '', artist: '' };
    // Nothing of the page's plays or can play any more, and the tab is silent: the strip leaves. (A muted tab stays: it was muted from here.)
    if (!seen.has && !item.audible && !item.muted) {
      this.current = null;
      return this.show(null);
    }
    this.show(nowPlayingOf(item, seen));
  }

  private async read(itemId: string): Promise<MediaLook | null> {
    const contents = this.deps.contentsFor(itemId);
    if (!contents || contents.isDestroyed()) return null;
    try {
      const raw: unknown = await Promise.race([
        contents.executeJavaScriptInIsolatedWorld(NOW_PLAYING_WORLD, [{ code: MEDIA_READ_SCRIPT }]) as Promise<unknown>,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), READ_MS)),
      ]);
      return readMediaLook(raw);
    } catch {
      return null;
    }
  }

  private show(now: NowPlaying | null): void {
    if (sameNowPlaying(this.shown, now)) return;
    this.shown = now;
    this.deps.publish(now);
  }
}
