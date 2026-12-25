// Picture in picture: a page's video in Chromium's own always-on-top window. Mozel injects no script of its own into
// web pages, so it inspects and acts with three fixed scripts run in every frame (a player often lives in a cross-site
// frame). Only four values are read from the page, and each is type-checked.

/** What one frame reports about its videos. */
export interface FrameLook {
  /** The largest video's on-screen area in square pixels (playing ones first); 0 for none. */
  area: number;
  playing: boolean;
  /** That video is neither muted nor at zero volume. */
  sound: boolean;
  /** A video of this frame is in picture in picture now. */
  inPip: boolean;
}

/** A video smaller than this is decoration, an ad or a preview: it never pops out automatically. */
export const MIN_AUTO_AREA = 200 * 150;

const PICK = `const all = [...document.querySelectorAll('video')].filter((v) => v.videoWidth > 0 && v.readyState >= 1);
  const size = (v) => { const r = v.getBoundingClientRect(); return Math.round(Math.max(0, r.width) * Math.max(0, r.height)); };
  const playing = (v) => !v.paused && !v.ended;
  const best = all.sort((a, b) => Number(playing(b)) - Number(playing(a)) || size(b) - size(a))[0];`;

/** Returns [area, playing, sound, inPip]. */
export const PIP_LOOK = `(() => {
  ${PICK}
  return [best ? size(best) : 0, best && playing(best) ? 1 : 0, best && !best.muted && best.volume > 0 ? 1 : 0, document.pictureInPictureElement ? 1 : 0];
})()`;

/**
 * Puts the frame's video into picture in picture; true on success. `insist`: the user asked for this video, so the
 * page's `disablePictureInPicture` is overridden, as a browser's own control does. Without it the attribute is honoured.
 */
export function pipEnter(insist: boolean): string {
  return `(() => {
  ${PICK}
  if (!best) return false;
  if (best.disablePictureInPicture) {
    if (!${insist ? 'true' : 'false'}) return false;
    best.disablePictureInPicture = false;
  }
  return best.requestPictureInPicture().then(() => true, () => false);
})()`;
}

/** Puts the video at a point of the frame (where the context menu was opened) into picture in picture. */
export function pipEnterAt(x: number, y: number): string {
  return `(() => {
  const at = document.elementsFromPoint(${Math.round(x)}, ${Math.round(y)}).find((el) => el instanceof HTMLVideoElement);
  if (!at) return false;
  at.disablePictureInPicture = false;
  return at.requestPictureInPicture().then(() => true, () => false);
})()`;
}

/** Returns the video to the page; true if one was out. */
export const PIP_LEAVE = `(() => (document.pictureInPictureElement ? document.exitPictureInPicture().then(() => true, () => false) : false))()`;

/** A frame's answer to PIP_LOOK, if it has that shape (a page can make the script return anything). */
export function readLook(value: unknown): FrameLook | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const [area, playing, sound, inPip] = value as unknown[];
  if (typeof area !== 'number' || !Number.isFinite(area) || area < 0) return null;
  const flag = (x: unknown): x is 0 | 1 => x === 0 || x === 1;
  if (!flag(playing) || !flag(sound) || !flag(inPip)) return null;
  return { area, playing: playing === 1, sound: sound === 1, inPip: inPip === 1 };
}

/**
 * The frame whose video pops out. On the user's request: the largest playing video, else the largest one. Automatically
 * (`auto`, the user left the tab): only a video that plays with sound and is large enough to be the page's main content.
 */
export function bestFrame<T>(looks: ReadonlyArray<{ frame: T; look: FrameLook }>, auto: boolean): T | null {
  const fit = looks.filter(({ look }) => look.area > 0 && (!auto || (look.playing && look.sound && look.area >= MIN_AUTO_AREA)));
  fit.sort((a, b) => Number(b.look.playing) - Number(a.look.playing) || b.look.area - a.look.area);
  return fit[0]?.frame ?? null;
}

/** Whether a page shows a playing video, which decides whether the control is shown. */
export function hasPlayingVideo(looks: ReadonlyArray<{ look: FrameLook }>): boolean {
  return looks.some(({ look }) => look.playing && look.area > 0);
}
