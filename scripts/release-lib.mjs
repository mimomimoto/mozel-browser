// The release pipeline's rules as pure functions (tests/release.test.ts): versions, bucket keys, Squirrel.Mac's static
// feed, the manifest kept beside it, upload order, pruning, rollback and setup messages. scripts/release.mjs runs them.

import { createHash } from 'node:crypto';
import path from 'node:path';

/** How many builds the bucket keeps. The builds the feed and the previous feed name are never pruned. */
export const KEEP = 3;
const BUCKET_DEFAULT = 'mozel-downloads';
export const PUBLIC_BASE_DEFAULT = 'https://downloads.mozel.dev';
/** wrangler's limit for `r2 object put` (MAX_UPLOAD_SIZE_BYTES in wrangler 4.176.0). */
export const WRANGLER_PUT_LIMIT = 300 * 1024 * 1024;
const CONTENT_TYPES = { zip: 'application/zip', dmg: 'application/x-apple-diskimage', json: 'application/json' };
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

// ----- versions ---------------------------------------------------------------------------------

/** Parses "0.2.1" into its parts; null for anything else. */
export function parseVersion(text) {
  const match = VERSION.exec(text);
  return match ? { major: +match[1], minor: +match[2], patch: +match[3] } : null;
}

/** The order of two versions: 0.2.9 < 0.2.10 < 0.10.0. Unknown forms sort first. */
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return pa ? 1 : pb ? -1 : a < b ? -1 : a > b ? 1 : 0;
  for (const key of ['major', 'minor', 'patch']) if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  return 0;
}

/**
 * CFBundleVersion for a build. Apple allows one to three period-separated integers, so 0.2.1 becomes 0.2.199
 * (major.minor.(patch × 100 + 99)). Installed builds carry numbers of this form and a later build's must be higher, so
 * the form must not change. Squirrel compares CFBundleShortVersionString (the version itself); this number is for
 * LaunchServices and Squirrel's delta `from_version`.
 */
export function bundleVersion(version) {
  const parsed = parseVersion(version);
  if (!parsed) throw new Error(`not a Mozel version: ${version}`);
  return `${parsed.major}.${parsed.minor}.${parsed.patch * 100 + 99}`;
}

/** The stable release is package.json's version, released once: bumping it is a commit of its own. */
export function stableVersion(packageVersion, known) {
  const parsed = parseVersion(packageVersion);
  if (!parsed) throw new Error(`package.json version must be x.y.z for a stable release, not ${packageVersion}`);
  if (known.includes(packageVersion)) throw new Error(`${packageVersion} was released already (tag v${packageVersion}): bump the version in package.json and commit`);
  return packageVersion;
}

/** Versions from tag names ("v0.2.1" becomes "0.2.1"), keeping only valid Mozel versions. */
export function versionsFromTags(tags) {
  return tags.map((t) => t.trim()).filter((t) => /^v\d/.test(t)).map((t) => t.slice(1)).filter((v) => parseVersion(v) !== null);
}

/** The last release among known versions, or null. */
export function lastRelease(versions) {
  const known = versions.filter((v) => parseVersion(v) !== null).sort(compareVersions);
  return known.length ? known[known.length - 1] : null;
}

// ----- keys ---------------------------------------------------------------------------------------

const PREFIX = 'mac/stable/';

export function keysFor(version, arch = 'arm64') {
  return {
    prefix: PREFIX,
    zip: `${PREFIX}Mozel-${version}-${arch}.zip`,
    dmg: `${PREFIX}Mozel-${version}-${arch}.dmg`,
    feed: `${PREFIX}feed.json`,
    previousFeed: `${PREFIX}feed.previous.json`,
    manifest: `${PREFIX}manifest.json`,
    // The fixed download URL of the site's button, and the JSON its page reads.
    latestDmg: 'mac/Mozel-latest.dmg',
    latestJson: 'mac/latest.json',
  };
}

export function publicUrl(publicBase, key) {
  return `${publicBase.replace(/\/+$/, '')}/${key}`;
}

// ----- manifest and feed ----------------------------------------------------------------------------

/** An empty manifest. `current` is what feed.json names; `previous` what feed.previous.json names. */
export function emptyManifest() {
  return { channel: 'stable', current: null, previous: null, builds: [] };
}

/** A manifest as read from the bucket, or empty when the body is not one. */
export function manifestFrom(body) {
  try {
    const parsed = typeof body === 'string' ? JSON.parse(body) : body;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.builds)) return emptyManifest();
    const builds = parsed.builds.filter((b) => b && typeof b.version === 'string' && parseVersion(b.version) && typeof b.zip === 'string' && typeof b.dmg === 'string');
    return {
      channel: 'stable',
      current: typeof parsed.current === 'string' ? parsed.current : null,
      previous: typeof parsed.previous === 'string' ? parsed.previous : null,
      builds: builds.sort((a, b) => compareVersions(b.version, a.version)),
    };
  } catch {
    return emptyManifest();
  }
}

/** The manifest after a release: the build added (replacing one of the same version), current and previous moved on. */
export function withBuild(manifest, build) {
  const builds = [build, ...manifest.builds.filter((b) => b.version !== build.version)].sort((a, b) => compareVersions(b.version, a.version));
  return { ...manifest, builds, current: build.version, previous: manifest.current };
}

/**
 * Prunes everything beyond the `keep` newest builds, except the builds the feed and the previous feed name (a rollback
 * needs their files). Returns { manifest, remove: [keys] }.
 */
export function prune(manifest, keep) {
  const protect = new Set([manifest.current, manifest.previous].filter(Boolean));
  const sorted = [...manifest.builds].sort((a, b) => compareVersions(b.version, a.version));
  const kept = [];
  const remove = [];
  for (const build of sorted) {
    if (kept.length < keep || protect.has(build.version)) kept.push(build);
    else remove.push(build.zip, build.dmg);
  }
  return { manifest: { ...manifest, builds: kept }, remove };
}

/**
 * Squirrel.Mac's static feed (README, "Update File JSON Format"; Electron: `setFeedURL({ url, serverType: 'json' })`):
 * `currentRelease` is compared with the app's CFBundleShortVersionString, and the matching `releases[].updateTo` is
 * what it fetches. Every kept build is listed, newest first; `notes` are what the app may show.
 */
export function buildFeed(manifest, publicBase) {
  if (!manifest.current) throw new Error('a feed needs a current release');
  const releases = manifest.builds.map((b) => ({
    version: b.version,
    updateTo: { version: b.version, url: publicUrl(publicBase, b.zip), name: b.version, notes: b.notes ?? '', pub_date: b.date, ...(b.sha256 ? { sha256: b.sha256 } : {}), ...(b.size ? { size: b.size } : {}) },
  }));
  return { currentRelease: manifest.current, releases };
}

/** `currentRelease` of a feed body, or null. */
export function feedCurrent(body) {
  try {
    const parsed = typeof body === 'string' ? JSON.parse(body) : body;
    return parsed && typeof parsed.currentRelease === 'string' ? parsed.currentRelease : null;
  } catch {
    return null;
  }
}

/** mac/latest.json, read by the site's download button and page: the DMG and its version. */
export function latestJson(build, publicBase, keys) {
  return { version: build.version, dmg: publicUrl(publicBase, keys.latestDmg), dmgVersioned: publicUrl(publicBase, build.dmg), zip: publicUrl(publicBase, build.zip), pub_date: build.date, notes: build.notes ?? '' };
}

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

// ----- plans ---------------------------------------------------------------------------------------

/**
 * The uploads of a release, in order: the zip and DMG, the fixed download and latest.json, the old feed as
 * feed.previous.json, the manifest, and feed.json last, so the feed never names a missing file. `files` are local
 * paths; `bodies` are JSON texts. Each step is one `wrangler r2 object put`.
 */
export function uploadPlan({ keys, files, bodies, previousFeed }) {
  const steps = [
    { key: keys.zip, file: files.zip, contentType: CONTENT_TYPES.zip, cacheControl: 'public, max-age=31536000, immutable' },
    { key: keys.dmg, file: files.dmg, contentType: CONTENT_TYPES.dmg, cacheControl: 'public, max-age=31536000, immutable' },
    { key: keys.latestDmg, file: files.dmg, contentType: CONTENT_TYPES.dmg, cacheControl: 'public, max-age=300' },
    { key: keys.latestJson, body: bodies.latestJson, contentType: CONTENT_TYPES.json, cacheControl: 'no-cache' },
  ];
  if (previousFeed) steps.push({ key: keys.previousFeed, body: previousFeed, contentType: CONTENT_TYPES.json, cacheControl: 'no-cache' });
  steps.push({ key: keys.manifest, body: bodies.manifest, contentType: CONTENT_TYPES.json, cacheControl: 'no-cache' });
  steps.push({ key: keys.feed, body: bodies.feed, contentType: CONTENT_TYPES.json, cacheControl: 'no-cache' });
  return steps;
}

/**
 * A rollback swaps feed.json and feed.previous.json, and the manifest's current and previous. The fixed download and
 * latest.json follow the feed. Throws without a previous feed.
 */
export function rollbackPlan({ keys, manifest, currentFeed, previousFeed, publicBase }) {
  if (!previousFeed || !manifest.previous) throw new Error('nothing to roll back to: no feed.previous.json in the bucket');
  const target = manifest.builds.find((b) => b.version === manifest.previous);
  if (!target) throw new Error(`the manifest knows no build ${manifest.previous} to roll back to`);
  const next = { ...manifest, current: manifest.previous, previous: manifest.current };
  const steps = [
    { key: keys.latestDmg, fromKey: target.dmg, contentType: CONTENT_TYPES.dmg, cacheControl: 'public, max-age=300' },
    { key: keys.latestJson, body: JSON.stringify(latestJson(target, publicBase, keys), null, 2), contentType: CONTENT_TYPES.json, cacheControl: 'no-cache' },
  ];
  steps.push({ key: keys.previousFeed, body: currentFeed, contentType: CONTENT_TYPES.json, cacheControl: 'no-cache' });
  steps.push({ key: keys.manifest, body: JSON.stringify(next, null, 2), contentType: CONTENT_TYPES.json, cacheControl: 'no-cache' });
  steps.push({ key: keys.feed, body: previousFeed, contentType: CONTENT_TYPES.json, cacheControl: 'no-cache' });
  return { steps, manifest: next, from: manifest.current, to: manifest.previous };
}

/** The wrangler command of a step (argv, no shell). The body of a JSON step is piped on stdin. */
export function wranglerArgs(bucket, step) {
  if (step.delete) return ['r2', 'object', 'delete', `${bucket}/${step.key}`, '--remote'];
  if (step.get) return ['r2', 'object', 'get', `${bucket}/${step.key}`, '--remote', '--file', step.file];
  const args = ['r2', 'object', 'put', `${bucket}/${step.key}`, '--remote', '--content-type', step.contentType];
  if (step.cacheControl) args.push('--cache-control', step.cacheControl);
  if (step.file) args.push('--file', step.file);
  else args.push('--pipe');
  return args;
}

// ----- setup check ----------------------------------------------------------------------------------

/**
 * What a release still needs, with how to set each piece. `facts` come from the script: the keychain's identities and
 * whether wrangler is logged in (null in a dry run).
 */
export function setupProblems({ notarize, env, facts, rollback = false }) {
  const problems = [];
  const warnings = [];
  if (facts.wranglerLoggedIn === false) problems.push({ item: 'wrangler login', how: 'Cloudflare is reached through wrangler, once logged in: run `npx wrangler login` (a browser window asks you to allow it)' });
  if (env.MOZEL_PUBLIC_BASE && !/^https:\/\/[^/]+/.test(env.MOZEL_PUBLIC_BASE)) problems.push({ item: 'MOZEL_PUBLIC_BASE', how: 'the public base must be an https address (default https://downloads.mozel.dev)' });
  // A rollback builds and signs nothing: the bucket is all it touches.
  if (rollback) return { problems, warnings };
  if (notarize && !env.MOZEL_NOTARY_PROFILE) {
    problems.push({ item: 'MOZEL_NOTARY_PROFILE', how: 'the notarytool keychain profile: run `xcrun notarytool store-credentials mozel --apple-id <id> --team-id <team> --password <app-specific password>` once, then MOZEL_NOTARY_PROFILE=mozel in .env' });
  }
  const developerId = facts.identities.find((name) => name.startsWith('Developer ID Application'));
  if (!developerId) problems.push({ item: 'Developer ID Application certificate', how: 'Xcode › Settings › Accounts › Manage Certificates › + › Developer ID Application (needs the Apple Developer Program); release builds must run on other Macs' });
  if (!notarize) problems.push({ item: 'notarization', how: 'a release is always notarized: drop --no-notarize' });
  return { problems, warnings };
}

/** The release settings from the environment. */
export function readConfig(env) {
  return {
    bucket: env.MOZEL_R2_BUCKET || BUCKET_DEFAULT,
    publicBase: (env.MOZEL_PUBLIC_BASE || PUBLIC_BASE_DEFAULT).replace(/\/+$/, ''),
    notaryProfile: env.MOZEL_NOTARY_PROFILE || null,
  };
}

/** Files larger than wrangler can put, refused before anything is uploaded. */
export function oversize(sizes) {
  return Object.entries(sizes)
    .filter(([, size]) => size > WRANGLER_PUT_LIMIT)
    .map(([file, size]) => `${file} is ${(size / 1024 / 1024).toFixed(1)} MiB; wrangler r2 object put takes at most ${WRANGLER_PUT_LIMIT / 1024 / 1024} MiB`);
}

/**
 * The app bundle that a packaging run may remove from LaunchServices (scripts/package.mjs): only a copy inside its output
 * folder, never anything under /Applications. Null for any other path.
 */
export function ownCopy(out, bundle) {
  const folder = path.resolve(out);
  const resolved = path.resolve(bundle);
  if (!resolved.endsWith('.app') || !resolved.startsWith(folder + path.sep)) return null;
  if (resolved === '/Applications' || resolved.startsWith('/Applications/') || folder.startsWith('/Applications/') || folder === '/Applications') return null;
  return resolved;
}
