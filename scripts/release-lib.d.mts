// Types of scripts/release-lib.mjs, for tests/release.test.ts.
export type Channel = 'alpha' | 'stable';

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  pre: number | null;
}

export interface Build {
  version: string;
  zip: string;
  dmg: string;
  date: string;
  notes?: string;
  size?: number;
  sha256?: string | null;
}

export interface Manifest {
  channel: Channel;
  current: string | null;
  previous: string | null;
  builds: Build[];
}

export interface Keys {
  prefix: string;
  zip: string;
  dmg: string;
  feed: string;
  previousFeed: string;
  manifest: string;
  latestDmg?: string;
  latestJson?: string;
}

export interface UploadStep {
  key: string;
  contentType: string;
  cacheControl?: string;
  file?: string;
  body?: string;
  fromKey?: string;
}

export interface WranglerStep {
  key: string;
  delete?: true;
  get?: true;
  file?: string;
  body?: string;
  contentType?: string;
  cacheControl?: string;
}

export interface Feed {
  currentRelease: string;
  releases: Array<{ version: string; updateTo: { version: string; url: string; name: string; notes: string; pub_date: string; sha256?: string; size?: number } }>;
}

export interface Problem {
  item: string;
  how: string;
}

export const KEEP: { alpha: number; stable: number };
export const BUCKET_DEFAULT: string;
export const PUBLIC_BASE_DEFAULT: string;
export const WRANGLER_PUT_LIMIT: number;
export const CONTENT_TYPES: { zip: string; dmg: string; json: string };

export function parseVersion(text: string): ParsedVersion | null;
export function compareVersions(a: string, b: string): number;
export function channelOf(version: string): Channel | null;
export function bundleVersion(version: string): string;
export function nextAlphaVersion(packageVersion: string, known: string[]): string;
export function stableVersion(packageVersion: string, known: string[]): string;
export function versionsFromTags(tags: string[]): string[];
export function lastOfChannel(versions: string[], channel: Channel): string | null;
export function channelPrefix(channel: Channel, alphaPath: string | null): string;
export function keysFor(channel: Channel, alphaPath: string | null, version: string, arch?: string): Keys;
export function publicUrl(publicBase: string, key: string): string;
export function maskAlpha(text: string): string;
export function emptyManifest(channel: Channel): Manifest;
export function manifestFrom(body: string | object | null, channel: Channel): Manifest;
export function withBuild(manifest: Manifest, build: Build): Manifest;
export function prune(manifest: Manifest, keep: number): { manifest: Manifest; remove: string[] };
export function buildFeed(manifest: Manifest, publicBase: string): Feed;
export function feedCurrent(body: string | object | null): string | null;
export function latestJson(build: Build, publicBase: string, keys: Keys): { version: string; dmg: string; dmgVersioned: string; zip: string; pub_date: string; notes: string };
export function sha256Hex(buffer: Uint8Array | string): string;
export function uploadPlan(input: { channel: Channel; keys: Keys; files: { zip: string; dmg: string }; bodies: { feed: string; manifest: string; latestJson?: string }; previousFeed: string | null }): UploadStep[];
export function rollbackPlan(input: { channel: Channel; keys: Keys; manifest: Manifest; currentFeed: string | null; previousFeed: string | null; publicBase: string }): { steps: UploadStep[]; manifest: Manifest; from: string | null; to: string };
export function wranglerArgs(bucket: string, step: WranglerStep): string[];
export function setupProblems(input: { channel: Channel; notarize: boolean; env: Record<string, string | undefined>; facts: { identities: string[]; wranglerLoggedIn: boolean | null }; rollback?: boolean }): { problems: Problem[]; warnings: string[] };
export function readConfig(env: Record<string, string | undefined>): { bucket: string; publicBase: string; alphaPath: string | null; notaryProfile: string | null };
export function releaseNotes(version: string, channel: Channel, subjects: string[], since: string | null): string;
export function oversize(sizes: Record<string, number>): string[];
/** The copy of an app bundle a packaging run may take out of LaunchServices: one inside `out`, never under /Applications; else null. */
export function ownCopy(out: string, bundle: string): string | null;
