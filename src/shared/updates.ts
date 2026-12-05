// Where Mozel looks for its next version. The feed is Squirrel.Mac's static JSON ("serverType: 'json'"): one file
// on a public bucket that names the current release; the app compares that name with its own version, so a file that
// always answers 200 does not make it fetch the same build again and again.
// Every build follows the stable feed baked into it (scripts/package.mjs, `mozel.stableFeed` of the packaged
// package.json). A developer may point one run at another feed with MOZEL_UPDATE_FEED (https only, read in main).
// A profile that followed an alpha feed from an earlier build keeps it only until the stable feed names a release
// at least as new as the running build (`planFeed`), and then forgets it.

import type { UpdateStatus } from './ipc.ts';

export interface UpdateSettings {
  /** Check every six hours by itself. Check now works without it. */
  auto: boolean;
  /**
   * The alpha feed of a profile that followed one before channels went away (https). Not set by the user any more:
   * read until the stable feed catches up with the running build, then removed (`planFeed`).
   */
  alphaUntilStable: string | null;
}

/** Where builds are served from unless the build was made with another base (MOZEL_PUBLIC_BASE). */
export const DEFAULT_PUBLIC_BASE = 'https://downloads.mozel.dev';


export function stableFeedUrl(publicBase: string = DEFAULT_PUBLIC_BASE): string {
  return `${publicBase.replace(/\/+$/, '')}/mac/stable/feed.json`;
}

/** The stable feed a build was made for, from the packaged package.json; the default in a run from source. */
export function stableFeedFromPackage(packageJson: string | null): string {
  if (packageJson === null) return stableFeedUrl();
  try {
    const feed = (JSON.parse(packageJson) as { mozel?: { stableFeed?: unknown } } | null)?.mozel?.stableFeed;
    return typeof feed === 'string' && isHttpsUrl(feed) ? feed : stableFeedUrl();
  } catch {
    return stableFeedUrl();
  }
}

/** An https address and nothing else: the feed says which build to fetch next, and over plain http anyone on the way could answer for it. */
export function isHttpsUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && url.hostname.length > 0;
  } catch {
    return false;
  }
}

/** Where a run takes its updates from: the developer's feed, the build's stable feed, or a profile's alpha feed for a while. */
export type FeedPlan =
  | { kind: 'feed'; url: string; source: 'override' | 'stable' | 'alpha'; dropAlpha: boolean }
  | { kind: 'refused'; message: string };

export interface FeedInputs {
  /** MOZEL_UPDATE_FEED as main read it; empty or missing means none. */
  override?: string | null | undefined;
  stableFeed: string;
  alphaUntilStable: string | null;
  /** This build's version (app.getVersion()). */
  running: string;
  /** What the stable feed names now, as Mozel read it; null or missing while it has not been read or could not be. */
  stableLatest?: string | null | undefined;
}

/**
 * The feed to follow. A developer's override wins and must be https. Otherwise the stable feed, except for a profile
 * that kept an alpha feed while it runs a pre-release: that one stays on its alpha feed until the stable feed names a
 * release at least as new by SemVer (0.2.0 is newer than 0.2.0-alpha.2), so it never waits on a feed that does not
 * exist yet and never steps back. `dropAlpha` says the kept alpha feed is done with and may be removed from settings.
 */
export function planFeed(inputs: FeedInputs): FeedPlan {
  const override = inputs.override?.trim();
  if (override) {
    if (!isHttpsUrl(override)) return { kind: 'refused', message: 'MOZEL_UPDATE_FEED must be an https address' };
    return { kind: 'feed', url: override, source: 'override', dropAlpha: false };
  }
  const stable = { kind: 'feed', url: inputs.stableFeed, source: 'stable' } as const;
  const alpha = inputs.alphaUntilStable;
  if (alpha === null) return { ...stable, dropAlpha: false };
  if (!isHttpsUrl(alpha) || !isPreRelease(inputs.running)) return { ...stable, dropAlpha: true };
  const latest = inputs.stableLatest ?? null;
  if (latest !== null) {
    const order = semverCompare(latest, inputs.running);
    if (order !== null && order >= 0) return { ...stable, dropAlpha: true };
  }
  return { kind: 'feed', url: alpha, source: 'alpha', dropAlpha: false };
}

/** "0.2.1" or "0.2.1-alpha.3" as numbers and pre-release identifiers; null for anything else. */
function semverParts(version: string): { core: [number, number, number]; pre: string[] } | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version);
  if (!match) return null;
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ? match[4].split('.') : [] };
}

/** SemVer's order of two versions (a pre-release before its release), or null when either is not a version. */
export function semverCompare(a: string, b: string): -1 | 0 | 1 | null {
  const pa = semverParts(a);
  const pb = semverParts(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i]! < pb.core[i]! ? -1 : 1;
  }
  if (pa.pre.length === 0 || pb.pre.length === 0) {
    if (pa.pre.length === pb.pre.length) return 0;
    return pa.pre.length === 0 ? 1 : -1;
  }
  for (let i = 0; i < Math.min(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i]!;
    const y = pb.pre[i]!;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) < Number(y) ? -1 : 1;
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  if (pa.pre.length === pb.pre.length) return 0;
  return pa.pre.length < pb.pre.length ? -1 : 1;
}

/**
 * The version Squirrel is told this build has, for a feed of stable releases. Squirrel orders by NSNumericSearch, where
 * "0.2.0" comes before "0.2.0-alpha.2", so a pre-release would refuse the stable of its own number ("Not downgrading").
 * For a pre-release this returns a version just below its release and above every earlier one ("0.2.0-alpha.2" gives
 * "0.1.999999", "0.2.1-alpha.1" gives "0.2.0.999999"): against stable versions Squirrel's order then agrees with
 * SemVer's. A release, or anything that is not a version, is returned as it is.
 */
export function squirrelVersionForStable(running: string): string {
  const parts = semverParts(running);
  if (!parts || parts.pre.length === 0) return running;
  const [major, minor, patch] = parts.core;
  if (patch > 0) return `${major}.${minor}.${patch - 1}.999999`;
  if (minor > 0) return `${major}.${minor - 1}.999999`;
  if (major > 0) return `${major - 1}.999999.999999`;
  return '0';
}

/** `currentRelease` of a static feed, or null when the body is not such a feed. */
export function currentReleaseOf(feed: unknown): string | null {
  if (!feed || typeof feed !== 'object') return null;
  const current = (feed as { currentRelease?: unknown }).currentRelease;
  return typeof current === 'string' && current.length > 0 && current.length <= 64 ? current : null;
}

/**
 * Squirrel.Mac's order of two version strings: `[version compare:currentRelease options:NSNumericSearch]` (SQRLUpdater.m).
 * Runs of digits compare as numbers, everything else character by character, and a string that is a prefix of the
 * other comes first. So "0.2.9" < "0.2.10", but also "0.2.1" < "0.2.1-alpha.3": Squirrel takes an alpha for newer
 * than the stable of the same number and does not offer that stable to it ("Not downgrading").
 * Returns -1, 0 or 1 for a before b, equal, a after b.
 */
export function squirrelCompare(a: string, b: string): -1 | 0 | 1 {
  const parts = (text: string): string[] => text.match(/\d+|\D+/g) ?? [];
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const x = pa[i]!;
    const y = pb[i]!;
    const bothDigits = /^\d/.test(x) && /^\d/.test(y);
    if (bothDigits) {
      const dx = BigInt(x);
      const dy = BigInt(y);
      if (dx !== dy) return dx < dy ? -1 : 1;
    } else if (x !== y) return x < y ? -1 : 1;
  }
  if (pa.length === pb.length) return 0;
  return pa.length < pb.length ? -1 : 1;
}

/** Whether Squirrel, told `latest` is the current release, would fetch it for a client on `running`. */
export function squirrelWouldUpdate(running: string, latest: string): boolean {
  if (running === latest) return false;
  return squirrelCompare(running, latest) < 0;
}

/** A pre-release ("0.2.1-alpha.3"): an alpha build. */
export function isPreRelease(version: string): boolean {
  return version.includes('-');
}

/** The status line of Settings › About › Updates, from what main reports (main/updater.ts) and this build's version. */
export function updateStatusText(update: UpdateStatus, version: string): string {
  switch (update.phase) {
    case 'off':
      return 'Automatic checks are off';
    case 'unavailable':
      return update.reason;
    case 'idle':
      if (!update.checkedAt) return 'Waiting for the first check';
      if (update.latest) return `Mozel ${update.latest} is out, but this build (${version}) cannot move to it by itself: download it from mozel.dev`;
      return `Up to date · checked ${new Date(update.checkedAt).toLocaleTimeString()}`;
    case 'checking':
      return 'Checking…';
    case 'downloading':
      return update.version ? `Downloading Mozel ${update.version}…` : 'Downloading…';
    case 'ready':
      return `Mozel ${update.version} is downloaded · restart to update`;
    case 'error':
      return `Error: ${update.message}`;
  }
}
