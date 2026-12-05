// Picture in picture: a page's video in a small window of its own that stays above the others
// (Chromium's, which Electron carries). Mozel has no script of its own inside web pages, so it
// looks and acts with three fixed scripts, run in every frame of a page (a player often lives in
// a frame of another site). Nothing of the page's is taken but four numbers, and those are
// checked for what they are.

/** What one frame of a page says about its videos. */
export interface FrameLook {
  /** The largest video's place on screen, in square pixels (playing ones first); 0: none. */
  area: number;
  playing: boolean;
  /** That video is not muted and not turned all the way down. */
  sound: boolean;
  /** A video of this frame is in its own window now. */
  inPip: boolean;
}

/** A video smaller than this is a decoration, an advert or a preview: it does not leave by itself. */
export const MIN_AUTO_AREA = 200 * 150;

const PICK = `const all = [...document.querySelectorAll('video')].filter((v) => v.videoWidth > 0 && v.readyState >= 1);
  const size = (v) => { const r = v.getBoundingClientRect(); return Math.round(Math.max(0, r.width) * Math.max(0, r.height)); };
  const playing = (v) => !v.paused && !v.ended;
  const best = all.sort((a, b) => Number(playing(b)) - Number(playing(a)) || size(b) - size(a))[0];`;

/** Looks: [area, playing, sound, in its own window]. */
export const PIP_LOOK = `(() => {
  ${PICK}
  return [best ? size(best) : 0, best && playing(best) ? 1 : 0, best && !best.muted && best.volume > 0 ? 1 : 0, document.pictureInPictureElement ? 1 : 0];
})()`;

/**
 * Puts the frame's video into its own window; true when it went. `insist`: the user asked for
 * this video, so a page's wish that it stay where it is (`disablePictureInPicture`) is passed
 * over, as a browser's own control does. Without it the wish is kept.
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

/** The video under a place of the frame (where the menu was asked for) goes into its own window. */
export function pipEnterAt(x: number, y: number): string {
  return `(() => {
  const at = document.elementsFromPoint(${Math.round(x)}, ${Math.round(y)}).find((el) => el instanceof HTMLVideoElement);
  if (!at) return false;
  at.disablePictureInPicture = false;
  return at.requestPictureInPicture().then(() => true, () => false);
})()`;
}

/** Takes the video back into the page; true when one was out. */
export const PIP_LEAVE = `(() => (document.pictureInPictureElement ? document.exitPictureInPicture().then(() => true, () => false) : false))()`;

/** What a frame answered to PIP_LOOK, if it is what that script answers (a page can make it answer anything). */
export function readLook(value: unknown): FrameLook | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const [area, playing, sound, inPip] = value as unknown[];
  if (typeof area !== 'number' || !Number.isFinite(area) || area < 0) return null;
  const flag = (x: unknown): x is 0 | 1 => x === 0 || x === 1;
  if (!flag(playing) || !flag(sound) || !flag(inPip)) return null;
  return { area, playing: playing === 1, sound: sound === 1, inPip: inPip === 1 };
}

/**
 * The frame whose video goes out. Asked for by the user: the largest video that plays, else
 * the largest there is. By itself (`auto`, the tab was left): only one that plays with sound
 * and is large enough to be what the page is about.
 */
export function bestFrame<T>(looks: ReadonlyArray<{ frame: T; look: FrameLook }>, auto: boolean): T | null {
  const fit = looks.filter(({ look }) => look.area > 0 && (!auto || (look.playing && look.sound && look.area >= MIN_AUTO_AREA)));
  fit.sort((a, b) => Number(b.look.playing) - Number(a.look.playing) || b.look.area - a.look.area);
  return fit[0]?.frame ?? null;
}

/** Whether a page shows a video that plays: when the control for it is worth showing. */
export function hasPlayingVideo(looks: ReadonlyArray<{ look: FrameLook }>): boolean {
  return looks.some(({ look }) => look.playing && look.area > 0);
}
