// A tab's video in the picture in picture window: sent there from the tab's menu, its bar or the palette, or by itself
// when a tab is left while its video plays with sound (a setting), and brought back into its page. What a page's frames
// are asked, and how a video is moved, is in main/pip.ts.

import type { WebContents, WebFrameMain } from 'electron';
import type { WebItem } from '../shared/ipc.ts';
import { bestFrame, hasPlayingVideo, PIP_LEAVE, PIP_LOOK, pipEnter, pipEnterAt, readLook, type FrameLook } from './pip.ts';
import type { AppState } from './state.ts';

/** How long after media starts or stops a page is asked whether a video plays. */
const MEDIA_LOOK_MS = 400;
/** Poll interval for whether a tab's video is still in picture in picture (the PiP window's own buttons can close it). */
const PIP_WATCH_MS = 800;
/** At most this many frames of a page are asked. */
const MAX_FRAMES = 40;

interface TabPipsDeps {
  state: AppState;
  /** Whether the tab has a page, and the page. */
  has: (itemId: string) => boolean;
  contentsFor: (itemId: string) => WebContents | null;
  pages: () => Iterable<[itemId: string, contents: WebContents]>;
  /** Whether a video that plays with sound goes out by itself when its tab is left (a setting). */
  auto: () => boolean;
  /** Brings a tab to the front ("back to tab" in the picture in picture window). */
  show: (itemId: string) => void;
}

export class TabPips {
  private readonly deps: TabPipsDeps;
  /** The tabs whose video is out: the frame it left, and whether it left by itself. */
  private readonly out = new Map<string, { frame: WebFrameMain; auto: boolean }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Pages to be asked in a moment whether a video plays. */
  private readonly asking = new Map<string, ReturnType<typeof setTimeout>>();
  /** The tabs on screen when last told. */
  private inSight: ReadonlySet<string> = new Set();

  constructor(deps: TabPipsDeps) {
    this.deps = deps;
  }

  isOut(itemId: string): boolean {
    return this.out.has(itemId);
  }

  isInSight(itemId: string): boolean {
    return this.inSight.has(itemId);
  }

  /** The page with the video went, and its window with it. */
  gone(itemId: string): void {
    this.out.delete(itemId);
  }

  /** The tab went. */
  forget(itemId: string): void {
    this.gone(itemId);
    clearTimeout(this.asking.get(itemId));
    this.asking.delete(itemId);
  }

  /** Each frame's report about its videos. A frame that cannot be queried reports nothing. */
  private async lookForVideo(contents: WebContents): Promise<Array<{ frame: WebFrameMain; look: FrameLook }>> {
    const frames = contents.mainFrame.framesInSubtree.slice(0, MAX_FRAMES);
    const looks = await Promise.all(
      frames.map(async (frame) => {
        try {
          return { frame, look: readLook(await frame.executeJavaScript(PIP_LOOK)) };
        } catch {
          return { frame, look: null };
        }
      }),
    );
    return looks.filter((entry): entry is { frame: WebFrameMain; look: FrameLook } => entry.look !== null);
  }

  /** Media started or stopped in a tab: shortly after, ask the page whether a video plays. */
  mediaChanged(itemId: string): void {
    clearTimeout(this.asking.get(itemId));
    this.asking.set(
      itemId,
      setTimeout(() => {
        this.asking.delete(itemId);
        const contents = this.deps.contentsFor(itemId);
        if (!contents) return;
        void this.lookForVideo(contents).then((looks) => {
          if (this.deps.has(itemId)) this.deps.state.updateItem<WebItem>(itemId, { video: hasPlayingVideo(looks) });
        });
      }, MEDIA_LOOK_MS),
    );
  }

  /** Moves the tab's video into picture in picture, or back. 'none' when the page has no video (or it would not go). */
  async toggle(itemId: string): Promise<'entered' | 'left' | 'none'> {
    if (this.out.has(itemId)) {
      await this.leave(itemId);
      return 'left';
    }
    // Already out through the page's own button: the same control brings it back.
    const contents = this.deps.contentsFor(itemId);
    const out = contents ? (await this.lookForVideo(contents)).find(({ look }) => look.inPip) : undefined;
    if (out) {
      this.out.set(itemId, { frame: out.frame, auto: false });
      await this.leave(itemId);
      return 'left';
    }
    return (await this.enter(itemId, false)) ? 'entered' : 'none';
  }

  async enter(itemId: string, auto: boolean, at?: { frame: WebFrameMain; x: number; y: number }): Promise<boolean> {
    const contents = this.deps.contentsFor(itemId);
    if (!contents || this.out.has(itemId)) return false;
    const frame = at?.frame ?? bestFrame(await this.lookForVideo(contents), auto);
    // Back on the tab before its video had left by itself: it stays.
    if (!frame || (auto && this.inSight.has(itemId))) return false;
    let went: boolean;
    try {
      // `true` runs it as a user gesture, as the page's own button click would be.
      went = (await frame.executeJavaScript(at ? pipEnterAt(at.x, at.y) : pipEnter(!auto), true)) === true;
    } catch {
      went = false;
    }
    if (!went || !this.deps.has(itemId)) return false;
    // There is one PiP window: the video previously in it returns to its page, and that tab stays where it is.
    for (const other of [...this.out.keys()]) {
      this.out.delete(other);
      if (this.deps.has(other)) this.deps.state.updateItem<WebItem>(other, { pip: false });
    }
    this.out.set(itemId, { frame, auto });
    this.deps.state.updateItem<WebItem>(itemId, { pip: true, video: true });
    this.timer ??= setInterval(() => void this.watch(), PIP_WATCH_MS);
    // … and back while it left: it returns to its page, as when the tab is come back to later.
    if (auto && this.inSight.has(itemId)) void this.leave(itemId);
    return true;
  }

  async leave(itemId: string): Promise<void> {
    const pip = this.out.get(itemId);
    if (!pip) return;
    this.out.delete(itemId);
    try {
      await pip.frame.executeJavaScript(PIP_LEAVE, true);
    } catch {
      // The frame is gone, and its PiP window with it.
    }
    if (this.deps.has(itemId)) this.deps.state.updateItem<WebItem>(itemId, { pip: false });
  }

  /**
   * The PiP window has its own buttons and Mozel is not told when they are pressed, so each tab with a video out is
   * polled. If it is no longer out while still playing and its tab is off screen, that was the window's "back to tab",
   * so the tab comes to the front. (Its close button stops the video.)
   */
  private async watch(): Promise<void> {
    for (const [itemId, pip] of [...this.out]) {
      let look: FrameLook | null;
      try {
        look = readLook(await pip.frame.executeJavaScript(PIP_LOOK));
      } catch {
        look = null;
      }
      if (this.out.get(itemId) !== pip || look?.inPip) continue;
      this.out.delete(itemId);
      if (this.deps.has(itemId)) this.deps.state.updateItem<WebItem>(itemId, { pip: false });
      // Unless another page's video took the window (a page's own button can): then nobody asked to go back.
      if (look?.playing && !this.inSight.has(itemId) && !(await this.anotherIsOut(itemId))) this.deps.show(itemId);
    }
    if (this.out.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Whether another tab's video is in PiP now. */
  private async anotherIsOut(itemId: string): Promise<boolean> {
    for (const [otherId, contents] of this.deps.pages()) {
      if (otherId === itemId) continue;
      if ((await this.lookForVideo(contents)).some(({ look }) => look.inPip)) return true;
    }
    return false;
  }

  /**
   * The set of on-screen tabs changed. A tab left while its video plays with sound sends the video to PiP (a setting; a
   * page that opts out is respected). A tab that returns takes back a video that left that way.
   */
  sightChanged(visible: ReadonlySet<string>): void {
    const before = this.inSight;
    this.inSight = visible;
    for (const itemId of before) {
      if (visible.has(itemId) || this.out.has(itemId) || !this.deps.auto()) continue;
      const item = this.deps.state.getItem(itemId);
      if (item?.kind === 'web' && item.video && item.audible && !item.muted) void this.enter(itemId, true);
    }
    for (const itemId of visible) {
      if (!before.has(itemId) && this.out.get(itemId)?.auto) void this.leave(itemId);
    }
  }
}
