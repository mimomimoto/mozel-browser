// What plays (main/now-playing.ts): the strip at the foot of the left sidebar that names the
// tab whose sound or video plays, and its controls (back 10 s, play or pause, forward 10 s, volume, mute).
//
// The page is reached in an isolated world of its own, never in its main world and never by a preload: the scripts
// below read and set the page's own <video> and <audio> elements (they share the DOM, not the page's scripts) and read
// `navigator.mediaSession.metadata`, which an isolated world sees as the page set it (measured with Electron 45).
//
// Previous and next track are not reachable from outside the page: the handlers a page gives
// `navigator.mediaSession.setActionHandler('nexttrack' | 'previoustrack', …)` are run only by the browser's own media
// keys and system controls; `webContents.sendInputEvent` of MediaNextTrack, MediaPreviousTrack and MediaPlayPause
// arrives as an ordinary keydown (key "MediaTrackNext") and no handler runs, Electron 45 has no media-session API and
// the DevTools protocol offers none (all measured). So the strip's two outer buttons seek 10 seconds back
// and forward, and say so.

/** The isolated world of the media scripts. Not the page's (0), nor 7168–7172 (swipe, element, autofill, popup, stage). */
export const NOW_PLAYING_WORLD = 7173;

/** Seconds the outer buttons move the playing element by. */
export const SEEK_STEP = 10;

/** What the page says of its media, as the read script answers it. */
export interface MediaLook {
  /** A <video> or <audio> element is there. */
  has: boolean;
  paused: boolean;
  /** The element's own volume, 0 to 1. */
  volume: number;
  /** It can be moved in time (not a live stream without a range). */
  seekable: boolean;
  video: boolean;
  /** The page's media-session metadata, '' where it sets none. */
  title: string;
  artist: string;
}

/** What the strip shows: the tab, what plays in it and how. */
export interface NowPlaying {
  itemId: string;
  /** The media-session title, else the tab's title. */
  title: string;
  /** The media-session artist, else the site's name. */
  subtitle: string;
  favicon: string | null;
  paused: boolean;
  volume: number;
  /** The tab is muted (its own mute, the one its row shows). */
  muted: boolean;
  seekable: boolean;
  /**
   * An element of the page's own document can be played, paused and moved. False where the sound comes from elsewhere
   * (a frame of another site, Web Audio): the strip then names the tab and offers mute alone.
   */
  controllable: boolean;
}

/** What the strip asks of the playing tab. */
export type MediaCommand = { kind: 'play' } | { kind: 'pause' } | { kind: 'seek'; by: number } | { kind: 'volume'; value: number };

// The element in question: the first one that plays, else the one that played last (furthest in), else the first.
const PICK = `const all = [...document.querySelectorAll('video, audio')];
  const el = all.find((m) => !m.paused) ?? all.filter((m) => m.currentTime > 0).sort((a, b) => b.currentTime - a.currentTime)[0] ?? all[0] ?? null;`;

/** Reads the page's media (changes nothing). */
export const MEDIA_READ_SCRIPT = `(() => { ${PICK}
  const meta = navigator.mediaSession && navigator.mediaSession.metadata;
  const text = (v) => (typeof v === 'string' ? v.slice(0, 300) : '');
  if (!el) return { has: false, paused: true, volume: 1, seekable: false, video: false, title: text(meta && meta.title), artist: text(meta && meta.artist) };
  const seekable = Number.isFinite(el.duration) ? el.duration > 0 : el.seekable.length > 0;
  return { has: true, paused: el.paused, volume: el.volume, seekable, video: el instanceof HTMLVideoElement, title: text(meta && meta.title), artist: text(meta && meta.artist) };
})()`;

/** The script for one command. Only numbers from a checked command go into it. */
export function mediaCommandScript(command: MediaCommand): string {
  const act =
    command.kind === 'play'
      ? `const p = el.play(); if (p && p.catch) p.catch(() => undefined);`
      : command.kind === 'pause'
        ? `for (const m of all) if (!m.paused) m.pause();`
        : command.kind === 'seek'
          ? `const to = el.currentTime + ${clampNumber(command.by, -3600, 3600)}; el.currentTime = Number.isFinite(el.duration) ? Math.max(0, Math.min(el.duration, to)) : Math.max(0, to);`
          : `for (const m of all) m.volume = ${clampNumber(command.value, 0, 1)};`;
  return `(() => { ${PICK} if (!el) return false; ${act} return true; })()`;
}

function clampNumber(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : 0;
}

/** The read script's answer as a look, or null when it is none. */
export function readMediaLook(raw: unknown): MediaLook | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r['has'] !== 'boolean' || typeof r['paused'] !== 'boolean' || typeof r['volume'] !== 'number' || !Number.isFinite(r['volume'])) return null;
  const text = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 300) : '');
  return {
    has: r['has'],
    paused: r['paused'],
    volume: Math.max(0, Math.min(1, r['volume'])),
    seekable: r['seekable'] === true,
    video: r['video'] === true,
    title: text(r['title']),
    artist: text(r['artist']),
  };
}

/** The site's name for the strip's second line: the host without "www.". */
export function siteName(url: string): string {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, '') || url;
  } catch {
    return url;
  }
}

/** The strip's words for a tab and its media. */
export function nowPlayingOf(item: { id: string; title: string; customTitle?: string | null; url: string; favicon: string | null; muted: boolean }, look: MediaLook): NowPlaying {
  const tabTitle = item.customTitle || item.title || siteName(item.url);
  return {
    itemId: item.id,
    title: look.title || tabTitle,
    subtitle: look.artist || siteName(item.url),
    favicon: item.favicon,
    paused: look.has ? look.paused : false,
    volume: look.volume,
    muted: item.muted,
    seekable: look.has && look.seekable,
    controllable: look.has,
  };
}

/**
 * The tab the strip follows: the one it follows while that tab is there, else a tab that plays sound now, else none.
 * `current` is cleared by the caller when its tab goes to another document.
 */
export function playingTarget(current: string | null, items: ReadonlyArray<{ id: string; kind: string; audible?: boolean }>): string | null {
  if (current && items.some((i) => i.id === current && i.kind === 'web')) return current;
  return items.find((i) => i.kind === 'web' && i.audible === true)?.id ?? null;
}

/** Two answers tell the same (nothing is sent again). */
export function sameNowPlaying(a: NowPlaying | null, b: NowPlaying | null): boolean {
  if (a === null || b === null) return a === b;
  return (Object.keys(a) as Array<keyof NowPlaying>).every((k) => a[k] === b[k]);
}
