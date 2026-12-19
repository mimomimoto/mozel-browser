// Types of scripts/release-lib.mjs, for tests/release.test.ts.
export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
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
  channel: 'stable';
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
  latestDmg: string;
  latestJson: string;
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

export const KEEP: number;
export const PUBLIC_BASE_DEFAULT: string;
export const WRANGLER_PUT_LIMIT: number;

export function parseVersion(text: string): ParsedVersion | null;
export function compareVersions(a: string, b: string): number;
export function bundleVersion(version: string): string;
export function stableVersion(packageVersion: string, known: string[]): string;
export function versionsFromTags(tags: string[]): string[];
export function lastRelease(versions: string[]): string | null;
export function keysFor(version: string, arch?: string): Keys;
export function publicUrl(publicBase: string, key: string): string;
export function emptyManifest(): Manifest;
export function manifestFrom(body: string | object | null): Manifest;
export function withBuild(manifest: Manifest, build: Build): Manifest;
export function prune(manifest: Manifest, keep: number): { manifest: Manifest; remove: string[] };
export function buildFeed(manifest: Manifest, publicBase: string): Feed;
export function feedCurrent(body: string | object | null): string | null;
export function latestJson(build: Build, publicBase: string, keys: Keys): { version: string; dmg: string; dmgVersioned: string; zip: string; pub_date: string; notes: string };
export function sha256Hex(buffer: Uint8Array | string): string;
export function uploadPlan(input: { keys: Keys; files: { zip: string; dmg: string }; bodies: { feed: string; manifest: string; latestJson: string }; previousFeed: string | null }): UploadStep[];
export function rollbackPlan(input: { keys: Keys; manifest: Manifest; currentFeed: string | null; previousFeed: string | null; publicBase: string }): { steps: UploadStep[]; manifest: Manifest; from: string | null; to: string };
export function wranglerArgs(bucket: string, step: WranglerStep): string[];
export function setupProblems(input: { notarize: boolean; env: Record<string, string | undefined>; facts: { identities: string[]; wranglerLoggedIn: boolean | null }; rollback?: boolean }): { problems: Problem[]; warnings: string[] };
export function readConfig(env: Record<string, string | undefined>): { bucket: string; publicBase: string; notaryProfile: string | null };
export function oversize(sizes: Record<string, number>): string[];
/** An app bundle inside `out` that a packaging run may remove from LaunchServices; null for any other path. */
export function ownCopy(out: string, bundle: string): string | null;
