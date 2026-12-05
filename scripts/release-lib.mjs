// The release pipeline's rules, as plain functions with no I/O (tests/release.test.ts): versions, bucket keys, the
// static feed Squirrel.Mac reads, the manifest the script keeps beside it, the order of uploads, pruning, rollback
// and the messages for a missing piece of setup. scripts/release.mjs runs them.

import { createHash } from 'node:crypto';
import path from 'node:path';

/** How many builds a channel keeps in the bucket (the one the feed names and the one before it are never pruned). */
export const KEEP = { alpha: 5, stable: 3 };
export const BUCKET_DEFAULT = 'mozel-downloads';
export const PUBLIC_BASE_DEFAULT = 'https://downloads.mozel.dev';
/** wrangler's own ceiling for `r2 object put` (MAX_UPLOAD_SIZE_BYTES in its bundle, wrangler 4.158.0). */
export const WRANGLER_PUT_LIMIT = 300 * 1024 * 1024;
export const CONTENT_TYPES = { zip: 'application/zip', dmg: 'application/x-apple-diskimage', json: 'application/json' };
const ALPHA_PATH = /^[0-9a-f]{32}$/;
const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;
const ALPHA = /^(\d+)\.(\d+)\.(\d+)-alpha\.(\d+)$/;

// ----- versions ---------------------------------------------------------------------------------

/** "0.2.1" or "0.2.1-alpha.3" → its parts; null for anything else. */
export function parseVersion(text) {
  const stable = STABLE.exec(text);
  if (stable) return { major: +stable[1], minor: +stable[2], patch: +stable[3], pre: null };
  const alpha = ALPHA.exec(text);
  if (alpha) return { major: +alpha[1], minor: +alpha[2], patch: +alpha[3], pre: +alpha[4] };
  return null;
}

/** Semantic order: 0.2.0 < 0.2.1-alpha.1 < 0.2.1-alpha.2 < 0.2.1. Unknown forms sort first. */
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return pa ? 1 : pb ? -1 : a < b ? -1 : a > b ? 1 : 0;
  for (const key of ['major', 'minor', 'patch']) if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return 1;
  if (pb.pre === null) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

export function channelOf(version) {
  const parsed = parseVersion(version);
  if (!parsed) return null;
  return parsed.pre === null ? 'stable' : 'alpha';
}

/**
 * CFBundleVersion for a build: Apple wants one to three period-separated integers there, so the alpha's tag cannot
 * go in as it is. major.minor.(patch × 100 + alpha number), with 99 for the stable: 0.2.1-alpha.3 → 0.2.103,
 * 0.2.1 → 0.2.199, in the order the releases come out. Squirrel compares CFBundleShortVersionString, which carries
 * the full version; this one is for Launch Services and Squirrel's delta `from_version`.
 */
export function bundleVersion(version) {
  const parsed = parseVersion(version);
  if (!parsed) throw new Error(`not a Mozel version: ${version}`);
  if (parsed.pre !== null && parsed.pre > 98) throw new Error(`alpha number ${parsed.pre} does not fit CFBundleVersion (max 98)`);
  return `${parsed.major}.${parsed.minor}.${parsed.patch * 100 + (parsed.pre ?? 99)}`;
}

/** The next alpha: the patch after package.json's version, numbered after the alphas already known (tags, the manifest). */
export function nextAlphaVersion(packageVersion, known) {
  const base = parseVersion(packageVersion);
  if (!base || base.pre !== null) throw new Error(`package.json version must be a stable version (x.y.z), not ${packageVersion}`);
  // The line alphas continue on: the next patch after package.json's version, or a later line an alpha
  // was already released on by hand (`--version x.y.z-alpha.1`) whose stable is not out yet.
  const lines = new Set([`${base.major}.${base.minor}.${base.patch + 1}`]);
  for (const one of known) {
    const parsed = parseVersion(one);
    if (!parsed || parsed.pre === null) continue;
    const line = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
    if (compareVersions(line, `${base.major}.${base.minor}.${base.patch}`) > 0 && !known.includes(line)) lines.add(line);
  }
  const target = [...lines].sort(compareVersions).at(-1);
  let highest = 0;
  for (const one of known) {
    const parsed = parseVersion(one);
    if (parsed && parsed.pre !== null && `${parsed.major}.${parsed.minor}.${parsed.patch}` === target) highest = Math.max(highest, parsed.pre);
  }
  return `${target}-alpha.${highest + 1}`;
}

/** The stable release is package.json's version, once: bumping it is a commit of its own. */
export function stableVersion(packageVersion, known) {
  const parsed = parseVersion(packageVersion);
  if (!parsed || parsed.pre !== null) throw new Error(`package.json version must be x.y.z for a stable release, not ${packageVersion}`);
  if (known.includes(packageVersion)) throw new Error(`${packageVersion} was released already (tag v${packageVersion}): bump the version in package.json and commit`);
  return packageVersion;
}

/** Tag names → versions ("v0.2.1-alpha.3" → "0.2.1-alpha.3"), only the ones that are Mozel versions. */
export function versionsFromTags(tags) {
  return tags.map((t) => t.trim()).filter((t) => /^v\d/.test(t)).map((t) => t.slice(1)).filter((v) => parseVersion(v) !== null);
}

/** The last release of a channel among known versions, or null. */
export function lastOfChannel(versions, channel) {
  const mine = versions.filter((v) => channelOf(v) === channel).sort(compareVersions);
  return mine.length ? mine[mine.length - 1] : null;
}

// ----- keys ---------------------------------------------------------------------------------------

/** Where a channel lives in the bucket. Alpha's folder is the secret segment: the address is the capability. */
export function channelPrefix(channel, alphaPath) {
  if (channel === 'stable') return 'mac/stable/';
  if (!alphaPath || !ALPHA_PATH.test(alphaPath)) throw new Error('the alpha channel needs MOZEL_ALPHA_PATH, 32 hex characters');
  return `mac/alpha/${alphaPath}/`;
}

export function keysFor(channel, alphaPath, version, arch = 'arm64') {
  const prefix = channelPrefix(channel, alphaPath);
  const keys = {
    prefix,
    zip: `${prefix}Mozel-${version}-${arch}.zip`,
    dmg: `${prefix}Mozel-${version}-${arch}.dmg`,
    feed: `${prefix}feed.json`,
    previousFeed: `${prefix}feed.previous.json`,
    manifest: `${prefix}manifest.json`,
  };
  if (channel === 'stable') {
    keys.latestDmg = 'mac/Mozel-latest.dmg';
    keys.latestJson = 'mac/latest.json';
  } else {
    // A fixed private download: one address that always gives the newest alpha, inside the secret folder.
    keys.latestDmg = `${prefix}Mozel-latest.dmg`;
  }
  return keys;
}

export function publicUrl(publicBase, key) {
  return `${publicBase.replace(/\/+$/, '')}/${key}`;
}

/** The alpha segment shown as "mac/alpha/…c3f1": the whole of it is the capability and stays out of logs. */
export function maskAlpha(text) {
  return text.replace(/mac\/alpha\/([0-9a-f]{32})/g, (_m, hex) => `mac/alpha/…${hex.slice(-4)}`);
}

// ----- manifest and feed ----------------------------------------------------------------------------

/** An empty manifest for a channel. `current` is what feed.json names; `previous` what feed.previous.json names. */
export function emptyManifest(channel) {
  return { channel, current: null, previous: null, builds: [] };
}

/** A manifest as read from the bucket, or empty when the body is not one. */
export function manifestFrom(body, channel) {
  try {
    const parsed = typeof body === 'string' ? JSON.parse(body) : body;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.builds)) return emptyManifest(channel);
    const builds = parsed.builds.filter((b) => b && typeof b.version === 'string' && parseVersion(b.version) && typeof b.zip === 'string' && typeof b.dmg === 'string');
    return {
      channel,
      current: typeof parsed.current === 'string' ? parsed.current : null,
      previous: typeof parsed.previous === 'string' ? parsed.previous : null,
      builds: builds.sort((a, b) => compareVersions(b.version, a.version)),
    };
  } catch {
    return emptyManifest(channel);
  }
}

/** The manifest after a release: the build added (replacing one of the same version), current and previous moved on. */
export function withBuild(manifest, build) {
  const builds = [build, ...manifest.builds.filter((b) => b.version !== build.version)].sort((a, b) => compareVersions(b.version, a.version));
  return { ...manifest, builds, current: build.version, previous: manifest.current };
}

/**
 * Which builds go: everything beyond `keep` newest, except the one the feed names and the one before it (so a
 * rollback still has its files). Returns { manifest, remove: [keys] }.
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

/** mac/latest.json, what the site's download button and its page read: the stable DMG and its version. */
export function latestJson(build, publicBase, keys) {
  return { version: build.version, dmg: publicUrl(publicBase, keys.latestDmg), dmgVersioned: publicUrl(publicBase, build.dmg), zip: publicUrl(publicBase, build.zip), pub_date: build.date, notes: build.notes ?? '' };
}

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

// ----- plans ---------------------------------------------------------------------------------------

/**
 * The uploads of a release, in order: the zip and the DMG first, stable's fixed download next, the feed that was there
 * as feed.previous.json, the manifest, and feed.json last, so the feed never names a file that is not there yet.
 * `files` are local paths; `bodies` are JSON texts written by the script. Every step is one `wrangler r2 object put`.
 */
export function uploadPlan({ channel, keys, files, bodies, previousFeed }) {
  const steps = [
    { key: keys.zip, file: files.zip, contentType: CONTENT_TYPES.zip, cacheControl: 'public, max-age=31536000, immutable' },
    { key: keys.dmg, file: files.dmg, contentType: CONTENT_TYPES.dmg, cacheControl: 'public, max-age=31536000, immutable' },
  ];
  if (keys.latestDmg) steps.push({ key: keys.latestDmg, file: files.dmg, contentType: CONTENT_TYPES.dmg, cacheControl: 'public, max-age=300' });
  if (channel === 'stable') steps.push({ key: keys.latestJson, body: bodies.latestJson, contentType: CONTENT_TYPES.json, cacheControl: 'no-cache' });
  if (previousFeed) steps.push({ key: keys.previousFeed, body: previousFeed, contentType: CONTENT_TYPES.json, cacheControl: 'no-cache' });
  steps.push({ key: keys.manifest, body: bodies.manifest, contentType: CONTENT_TYPES.json, cacheControl: 'no-cache' });
  steps.push({ key: keys.feed, body: bodies.feed, contentType: CONTENT_TYPES.json, cacheControl: 'no-cache' });
  return steps;
}

/**
 * A rollback swaps the two feeds: feed.json becomes what feed.previous.json held, and the other way round, and the
 * manifest's current and previous change places. Stable's fixed download follows the feed. Needs a previous feed.
 */
export function rollbackPlan({ channel, keys, manifest, currentFeed, previousFeed, publicBase }) {
  if (!previousFeed || !manifest.previous) throw new Error('nothing to roll back to: no feed.previous.json in the bucket for this channel');
  const target = manifest.builds.find((b) => b.version === manifest.previous);
  if (!target) throw new Error(`the manifest knows no build ${manifest.previous} to roll back to`);
  const next = { ...manifest, current: manifest.previous, previous: manifest.current };
  const steps = [];
  if (keys.latestDmg) steps.push({ key: keys.latestDmg, fromKey: target.dmg, contentType: CONTENT_TYPES.dmg, cacheControl: 'public, max-age=300' });
  if (channel === 'stable') steps.push({ key: keys.latestJson, body: JSON.stringify(latestJson(target, publicBase, keys), null, 2), contentType: CONTENT_TYPES.json, cacheControl: 'no-cache' });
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
 * What a release needs before it may run, with the way to set each missing piece. `facts` come from the script:
 * which identities the keychain holds, whether wrangler is logged in (null = not asked, a dry run).
 */
export function setupProblems({ channel, notarize, env, facts, rollback = false }) {
  const problems = [];
  const warnings = [];
  if (channel === 'alpha' && !ALPHA_PATH.test(env.MOZEL_ALPHA_PATH ?? '')) {
    problems.push({ item: 'MOZEL_ALPHA_PATH', how: 'the alpha channel’s secret folder: put MOZEL_ALPHA_PATH=<32 hex characters> into .env (make one with `openssl rand -hex 16`)' });
  }
  if (facts.wranglerLoggedIn === false) problems.push({ item: 'wrangler login', how: 'Cloudflare is reached through wrangler, once logged in: run `npx wrangler login` (a browser window asks you to allow it)' });
  if (env.MOZEL_PUBLIC_BASE && !/^https:\/\/[^/]+/.test(env.MOZEL_PUBLIC_BASE)) problems.push({ item: 'MOZEL_PUBLIC_BASE', how: 'the public base must be an https address (default https://downloads.mozel.dev)' });
  // A rollback builds and signs nothing: the bucket is all it touches.
  if (rollback) return { problems, warnings };
  if (notarize && !env.MOZEL_NOTARY_PROFILE) {
    problems.push({ item: 'MOZEL_NOTARY_PROFILE', how: 'the notarytool keychain profile: run `xcrun notarytool store-credentials mozel --apple-id <id> --team-id <team> --password <app-specific password>` once, then MOZEL_NOTARY_PROFILE=mozel in .env' });
  }
  const developerId = facts.identities.find((name) => name.startsWith('Developer ID Application'));
  const development = facts.identities.find((name) => name.startsWith('Apple Development'));
  if (channel === 'stable') {
    if (!developerId) problems.push({ item: 'Developer ID Application certificate', how: 'Xcode › Settings › Accounts › Manage Certificates › + › Developer ID Application (needs the Apple Developer Program); stable builds must run on other Macs' });
    if (!notarize) problems.push({ item: 'notarization', how: 'a stable release is always notarized: drop --no-notarize' });
  } else if (!developerId) {
    if (development) warnings.push(`no Developer ID Application certificate: the alpha is signed with "${development}" and runs on this Mac only`);
    else warnings.push('no signing certificate: the alpha is signed ad hoc and runs on this Mac only');
    if (notarize) problems.push({ item: 'Developer ID Application certificate', how: 'notarization needs a Developer ID Application identity; until it exists run the alpha with --no-notarize' });
  }
  return { problems, warnings };
}

/** The settings of a release from the environment (.env is read by the script, never printed). */
export function readConfig(env) {
  return {
    bucket: env.MOZEL_R2_BUCKET || BUCKET_DEFAULT,
    publicBase: (env.MOZEL_PUBLIC_BASE || PUBLIC_BASE_DEFAULT).replace(/\/+$/, ''),
    alphaPath: env.MOZEL_ALPHA_PATH || null,
    notaryProfile: env.MOZEL_NOTARY_PROFILE || null,
  };
}

/** Release notes from the commit subjects since the channel's last release. */
export function releaseNotes(version, channel, subjects, since) {
  const lines = subjects.map((s) => s.trim()).filter((s) => s && !/^(Merge |docs\(handover\)|chore\(release\))/.test(s));
  const head = `Mozel ${version} (${channel})`;
  const from = since ? `Changes since ${since}:` : 'Changes:';
  const body = lines.length ? lines.map((l) => `- ${l}`).join('\n') : '- (no commits since the last release)';
  return `${head}\n\n${from}\n${body}\n`;
}

/** Files larger than wrangler can put: refused before anything is sent. */
export function oversize(sizes) {
  return Object.entries(sizes)
    .filter(([, size]) => size > WRANGLER_PUT_LIMIT)
    .map(([file, size]) => `${file} is ${(size / 1024 / 1024).toFixed(1)} MiB; wrangler r2 object put takes at most ${WRANGLER_PUT_LIMIT / 1024 / 1024} MiB`);
}

/**
 * The copy of an app bundle that a packaging run may take out of LaunchServices' records (scripts/package.mjs): only one
 * it made itself, inside its output folder, and never anything under /Applications. Null for any other path.
 */
export function ownCopy(out, bundle) {
  const folder = path.resolve(out);
  const resolved = path.resolve(bundle);
  if (!resolved.endsWith('.app') || !resolved.startsWith(folder + path.sep)) return null;
  if (resolved === '/Applications' || resolved.startsWith('/Applications/') || folder.startsWith('/Applications/') || folder === '/Applications') return null;
  return resolved;
}
