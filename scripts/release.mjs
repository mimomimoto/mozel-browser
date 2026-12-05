// Releases Mozel for macOS to the Cloudflare R2 bucket that downloads.mozel.dev serves.
//
//   npm run release:alpha  [-- --dry-run] [--no-notarize]     a private build, at an unlisted address (MOZEL_ALPHA_PATH)
//   npm run release:stable [-- --dry-run] [--yes]              the release the site offers; signed, notarized, asked first
//   npm run release:rollback -- --channel alpha|stable [--dry-run]   feed.json ← feed.previous.json
//
// Steps: version → scripts/package.mjs (--notarize) → uploads through wrangler (zip, DMG, the feed last) → prune
// → a local tag. `--dry-run` prints the plan and runs nothing that builds, sends or tags. The bucket is reached through
// `wrangler r2 object …` only, with the one OAuth login of `wrangler login`; the script never reads wrangler's own files.
// Settings (never printed) come from .env: MOZEL_ALPHA_PATH (32 hex), MOZEL_NOTARY_PROFILE, and optionally
// MOZEL_R2_BUCKET (mozel-downloads), MOZEL_PUBLIC_BASE (https://downloads.mozel.dev).

import { spawn } from 'node:child_process';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import {
  bundleVersion,
  buildFeed,
  feedCurrent,
  KEEP,
  keysFor,
  lastOfChannel,
  latestJson,
  manifestFrom,
  maskAlpha,
  nextAlphaVersion,
  oversize,
  parseVersion,
  prune,
  publicUrl,
  readConfig,
  releaseNotes,
  rollbackPlan,
  setupProblems,
  sha256Hex,
  stableVersion,
  uploadPlan,
  versionsFromTags,
  withBuild,
  wranglerArgs,
} from './release-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Thrown for a problem the user has to fix; printed without a stack. */
export class ReleaseError extends Error {}

/**
 * Runs a release. `opts`: { command: 'alpha' | 'stable' | 'rollback', channel, dryRun, notarize, yes, version }.
 * `deps` is every door to the outside, so a test can replace them all: env, log, run(cmd, args, { input, env }),
 * fileSize(path), readFile(path), writeFile(path, text), tmpDir(), ask(question) → boolean, now() → Date.
 */
export async function release(opts, deps) {
  const log = (line) => deps.log(`[release] ${line}`);
  const command = opts.command;
  const channel = command === 'rollback' ? opts.channel : command;
  if (!['alpha', 'stable'].includes(channel)) throw new ReleaseError(command === 'rollback' ? 'rollback needs --channel alpha or --channel stable' : `unknown command ${command}`);
  const dryRun = opts.dryRun === true;
  const notarize = opts.notarize !== false;
  const config = readConfig(deps.env);
  const pkg = JSON.parse(await deps.readFile(path.join(root, 'package.json')));
  if (dryRun) log(`${command} dry run: nothing is built, sent or tagged`);

  // --- what is in place -------------------------------------------------------------------------
  const identities = parseIdentities((await deps.run('security', ['find-identity', '-v', '-p', 'codesigning'])).stdout);
  let wranglerLoggedIn = null;
  if (!dryRun) {
    const who = await deps.run(wranglerBin(), ['whoami'], { env: wranglerEnv(deps.env) });
    wranglerLoggedIn = who.code === 0 && !/not authenticated/i.test(who.stdout + who.stderr);
  }
  const { problems, warnings } = setupProblems({ channel, notarize, env: deps.env, facts: { identities, wranglerLoggedIn }, rollback: command === 'rollback' });
  for (const w of warnings) log(`WARNING: ${w}`);
  if (problems.length) {
    for (const p of problems) log(`missing: ${p.item} — ${p.how}`);
    throw new ReleaseError(`${problems.length} thing${problems.length === 1 ? '' : 's'} to set up first (above)`);
  }
  if (dryRun) log('wrangler login: not checked in a dry run (`npx wrangler whoami` says)');
  const bin = wranglerBin();

  // --- the bucket as it is ------------------------------------------------------------------------
  const probeKeys = keysFor(channel, config.alphaPath, '0.0.0');
  const fetchText = async (key) => {
    if (dryRun) return null;
    const file = path.join(await deps.tmpDir(), path.basename(key));
    const got = await deps.run(bin, wranglerArgs(config.bucket, { get: true, key, file }), { env: wranglerEnv(deps.env) });
    if (got.code !== 0) {
      if (/does not exist/i.test(got.stdout + got.stderr)) return null;
      throw new ReleaseError(`wrangler could not read ${maskAlpha(key)}: ${tail(got.stderr || got.stdout)}`);
    }
    return deps.readFile(file);
  };
  const manifestBody = await fetchText(probeKeys.manifest);
  const manifest = manifestFrom(manifestBody, channel);
  const currentFeed = await fetchText(probeKeys.feed);
  if (!dryRun) log(`bucket ${config.bucket}: ${manifest.builds.length} ${channel} build${manifest.builds.length === 1 ? '' : 's'} known${manifest.current ? `, feed names ${manifest.current}` : ', no feed yet'}`);

  if (command === 'rollback') return rollback({ channel, config, manifest, currentFeed, dryRun, deps, log, bin, fetchText });

  // --- the version --------------------------------------------------------------------------------
  const tags = versionsFromTags((await deps.run('git', ['tag', '-l', 'v*'], { cwd: root })).stdout.split('\n'));
  const known = [...new Set([...tags, ...manifest.builds.map((b) => b.version)])];
  let version;
  if (opts.version) {
    if (!parseVersion(opts.version)) throw new ReleaseError(`not a Mozel version: ${opts.version} (x.y.z or x.y.z-alpha.n)`);
    if ((parseVersion(opts.version).pre === null) !== (channel === 'stable')) throw new ReleaseError(`${opts.version} is not a ${channel} version`);
    if (known.includes(opts.version)) throw new ReleaseError(`${opts.version} exists already`);
    version = opts.version;
  } else version = channel === 'alpha' ? nextAlphaVersion(pkg.version, known) : stableVersion(pkg.version, known);
  const since = lastOfChannel(known, channel);
  log(`version ${version} (package.json ${pkg.version}; last ${channel}: ${since ?? 'none'}) · CFBundleVersion ${bundleVersion(version)}`);
  if (channel === 'stable') {
    const dirty = (await deps.run('git', ['status', '--porcelain'], { cwd: root })).stdout.trim();
    if (dirty) {
      if (dryRun) log('WARNING: the working tree is not clean; a real stable release refuses');
      else throw new ReleaseError('the working tree is not clean: commit or move aside before a stable release');
    }
  }

  // --- the notes ------------------------------------------------------------------------------------
  // A stable release says what its own notes say (docs/release-notes/<version>.md, written for users); an alpha lists
  // the commit subjects since the last one.
  let notes;
  if (channel === 'stable') {
    const file = path.join(root, 'docs', 'release-notes', `${version}.md`);
    const text = await deps.readFile(file).catch(() => null);
    if (typeof text !== 'string' || text.trim() === '') throw new ReleaseError(`no release notes for ${version}: write docs/release-notes/${version}.md first`);
    notes = `${text.trim()}\n`;
  } else {
    const range = since ? [`v${since}..HEAD`] : ['-30'];
    const subjects = (await deps.run('git', ['log', '--no-merges', '--format=%s', ...range], { cwd: root })).stdout.split('\n');
    notes = releaseNotes(version, channel, subjects, since ? `v${since}` : null);
  }

  // --- the build ------------------------------------------------------------------------------------
  const keys = keysFor(channel, config.alphaPath, version);
  const feedBase = publicUrl(config.publicBase, keys.prefix).replace(/\/$/, '');
  const buildEnv = { MOZEL_VERSION: version, MOZEL_PUBLIC_BASE: config.publicBase, MOZEL_FEED_BASE: feedBase };
  const buildArgs = [path.join(root, 'scripts/package.mjs'), ...(notarize ? ['--notarize'] : [])];
  const files = { zip: path.join(root, 'release', `Mozel-${version}-arm64.zip`), dmg: path.join(root, 'release', `Mozel-${version}-arm64.dmg`) };
  if (dryRun) {
    log(`would build: MOZEL_VERSION=${version} MOZEL_PUBLIC_BASE=${config.publicBase} MOZEL_FEED_BASE=${maskAlpha(feedBase)} node scripts/package.mjs${notarize ? ' --notarize' : ''}${notarize ? ` (notarytool profile from MOZEL_NOTARY_PROFILE)` : ' (NOT notarized)'}`);
  } else {
    if (channel === 'stable' && !opts.yes && !(await deps.ask(`Release Mozel ${version} to the stable channel at ${config.publicBase}? [y/N] `))) throw new ReleaseError('stopped before the build; nothing was sent');
    log('building');
    const built = await deps.run(process.execPath, buildArgs, { cwd: root, env: { ...deps.env, ...buildEnv }, inherit: true });
    if (built.code !== 0) throw new ReleaseError(`package.mjs failed (exit ${built.code})`);
  }
  const sizes = dryRun ? { zip: 0, dmg: 0 } : { zip: await deps.fileSize(files.zip), dmg: await deps.fileSize(files.dmg) };
  const tooBig = oversize({ [files.zip]: sizes.zip, [files.dmg]: sizes.dmg });
  if (tooBig.length) throw new ReleaseError(tooBig.join('\n'));

  // --- the plan ------------------------------------------------------------------------------------
  const build = { version, zip: keys.zip, dmg: keys.dmg, date: deps.now().toISOString(), notes, size: sizes.zip, sha256: dryRun ? null : sha256Hex(await deps.readFile(files.zip, null)) };
  const added = withBuild(manifest, build);
  const pruned = prune(added, KEEP[channel]);
  const feed = buildFeed(pruned.manifest, config.publicBase);
  const bodies = { feed: `${JSON.stringify(feed, null, 2)}\n`, manifest: `${JSON.stringify(pruned.manifest, null, 2)}\n`, latestJson: `${JSON.stringify(latestJson(build, config.publicBase, keys), null, 2)}\n` };
  const steps = uploadPlan({ channel, keys, files, bodies, previousFeed: currentFeed });
  log(`${dryRun ? 'would upload' : 'uploading'}, in this order (wrangler r2 object put ${config.bucket}/<key> --remote):`);
  steps.forEach((s, i) => log(`  ${i + 1}. ${maskAlpha(s.key)}  ${s.file ? path.basename(s.file) : `(${Buffer.byteLength(s.body)} bytes of JSON)`}  ${s.contentType}${s.key === keys.feed ? '  ← last' : ''}`));
  if (!currentFeed) log(`  (no feed.previous.json: ${dryRun ? 'a dry run does not read the bucket' : 'this is the channel’s first release'})`);
  log(`${dryRun ? 'would prune' : 'pruning'} beyond ${KEEP[channel]} builds: ${pruned.remove.length ? pruned.remove.map(maskAlpha).join(', ') : dryRun ? 'nothing known in a dry run' : 'nothing'}`);
  log(`${dryRun ? 'would tag' : 'tagging'} v${version} (a local tag; not pushed)`);
  log(`feed would say: currentRelease ${feed.currentRelease}, ${feed.releases.length} release${feed.releases.length === 1 ? '' : 's'} listed`);
  log(`notes:\n${notes.replace(/^/gm, '    ')}`);
  if (dryRun) {
    log(`feed address: ${maskAlpha(publicUrl(config.publicBase, keys.feed))}`);
    if (channel === 'stable') log(`download button: ${publicUrl(config.publicBase, keys.latestDmg)} · ${publicUrl(config.publicBase, keys.latestJson)}`);
    return { version, steps, remove: pruned.remove, feed, dryRun: true };
  }

  // --- the uploads -------------------------------------------------------------------------------
  for (const step of steps) await put(step);
  for (const key of pruned.remove) {
    const gone = await deps.run(bin, wranglerArgs(config.bucket, { delete: true, key }), { env: wranglerEnv(deps.env) });
    if (gone.code !== 0) log(`WARNING: could not delete ${maskAlpha(key)}: ${tail(gone.stderr || gone.stdout)}`);
  }
  const tagged = await deps.run('git', ['tag', '-a', `v${version}`, '-m', `Mozel ${version} (${channel})`], { cwd: root });
  if (tagged.code !== 0) log(`WARNING: git tag v${version} failed: ${tail(tagged.stderr)}`);
  log(`done: Mozel ${version} is on the ${channel} channel`);
  if (channel === 'alpha') {
    log(`alpha download (yours only; the newest alpha is always here): ${publicUrl(config.publicBase, keys.latestDmg)}`);
    log(`alpha feed address (for MOZEL_UPDATE_FEED, docs/RELEASE.md): ${publicUrl(config.publicBase, keys.feed)}`);
  }
  else log(`download: ${publicUrl(config.publicBase, keys.latestDmg)} · feed ${publicUrl(config.publicBase, keys.feed)}`);
  return { version, steps, remove: pruned.remove, feed, dryRun: false };

  async function put(step) {
    log(`put ${maskAlpha(step.key)}`);
    const args = wranglerArgs(config.bucket, step);
    // Asked again after a pause when it fails (a network may drop a large upload with "fetch failed"); the same key is
    // written whole each time, so a retry is safe.
    let result = await deps.run(bin, args, { input: step.body, env: wranglerEnv(deps.env) });
    for (let attempt = 1; result.code !== 0 && attempt < PUT_ATTEMPTS; attempt += 1) {
      log(`put ${maskAlpha(step.key)} failed (${tail(result.stderr || result.stdout)}); trying again (${attempt + 1} of ${PUT_ATTEMPTS})`);
      await (deps.sleep ?? sleep)(PUT_PAUSE_MS * attempt);
      result = await deps.run(bin, args, { input: step.body, env: wranglerEnv(deps.env) });
    }
    if (result.code !== 0) throw new ReleaseError(`upload of ${maskAlpha(step.key)} failed: ${tail(result.stderr || result.stdout)} — the feed was not touched${step.key === keys.feed ? '' : ' yet'}`);
  }
}

/** How many times an upload is tried, and the pause before the next try (grown each time). */
const PUT_ATTEMPTS = 4;
const PUT_PAUSE_MS = 10_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function rollback({ channel, config, manifest, currentFeed, dryRun, deps, log, bin, fetchText }) {
  const keys = keysFor(channel, config.alphaPath, manifest.previous ?? '0.0.0');
  const previousFeed = await fetchText(keys.previousFeed);
  if (dryRun) {
    log(`would read ${maskAlpha(keys.feed)}, ${maskAlpha(keys.previousFeed)} and ${maskAlpha(keys.manifest)} from the bucket`);
    log(`would swap them: feed.json ← feed.previous.json (and back), the manifest's current and previous change places${channel === 'stable' ? ', mac/Mozel-latest.dmg and mac/latest.json follow' : ''}`);
    log('a dry run does not read the bucket, so the versions are not known here');
    return { dryRun: true };
  }
  const plan = rollbackPlan({ channel, keys, manifest, currentFeed, previousFeed, publicBase: config.publicBase });
  log(`rolling ${channel} back: ${plan.from} → ${plan.to} (feed says ${feedCurrent(currentFeed)} → ${feedCurrent(previousFeed)})`);
  for (const step of plan.steps) {
    let file = step.file;
    if (step.fromKey) {
      file = path.join(await deps.tmpDir(), path.basename(step.fromKey));
      const got = await deps.run(bin, wranglerArgs(config.bucket, { get: true, key: step.fromKey, file }), { env: wranglerEnv(deps.env) });
      if (got.code !== 0) throw new ReleaseError(`could not read ${maskAlpha(step.fromKey)} for the fixed download: ${tail(got.stderr || got.stdout)}`);
    }
    log(`put ${maskAlpha(step.key)}`);
    const result = await deps.run(bin, wranglerArgs(config.bucket, { ...step, file }), { input: step.body, env: wranglerEnv(deps.env) });
    if (result.code !== 0) throw new ReleaseError(`upload of ${maskAlpha(step.key)} failed: ${tail(result.stderr || result.stdout)}`);
  }
  log(`done: the ${channel} feed names ${plan.to} again`);
  return { from: plan.from, to: plan.to, dryRun: false };
}

// ----- helpers ---------------------------------------------------------------------------------------

export function parseIdentities(text) {
  return [...text.matchAll(/^\s*\d+\)\s+[0-9A-F]{40}\s+"([^"]+)"/gm)].map((m) => m[1]);
}

function wranglerBin() {
  return path.join(root, 'node_modules/.bin/wrangler');
}

/** wrangler's environment: no metrics, no colours; the login it made itself is what it uses. */
function wranglerEnv(env) {
  return { ...env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1', CI: '1' };
}

function tail(text) {
  const lines = (text ?? '').trim().split('\n').filter(Boolean);
  return lines.slice(-3).join(' | ') || '(no output)';
}

/** The real doors to the outside (see `release`). */
export function realDeps(env) {
  const run = (cmd, args, options = {}) =>
    new Promise((resolve) => {
      const child = spawn(cmd, args, { cwd: options.cwd ?? root, env: options.env ?? env, stdio: [options.input !== undefined ? 'pipe' : 'ignore', options.inherit ? 'inherit' : 'pipe', options.inherit ? 'inherit' : 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (d) => (stdout += d));
      child.stderr?.on('data', (d) => (stderr += d));
      child.on('error', (err) => resolve({ code: 127, stdout, stderr: `${stderr}${err.message}` }));
      child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
      if (options.input !== undefined) child.stdin.end(options.input);
    });
  return {
    env,
    log: (line) => console.log(line),
    run,
    fileSize: async (file) => (await stat(file)).size,
    readFile: (file, encoding = 'utf8') => readFile(file, encoding),
    writeFile: (file, text) => writeFile(file, text),
    tmpDir: () => mkdtemp(path.join(os.tmpdir(), 'mozel-release-')),
    now: () => new Date(),
    ask: (question) =>
      new Promise((resolve) => {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        rl.question(question, (answer) => {
          rl.close();
          resolve(/^y(es)?$/i.test(answer.trim()));
        });
      }),
  };
}

export async function loadDotEnv(file, env) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return env;
  }
  const out = { ...env };
  for (const line of text.split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    const value = match[2].replace(/^(['"])(.*)\1$/, '$2');
    if (!(match[1] in out)) out[match[1]] = value;
  }
  return out;
}

export function parseArgs(argv) {
  const command = argv.find((a) => !a.startsWith('--')) ?? '';
  const option = (name) => {
    const at = argv.indexOf(name);
    return at !== -1 && argv[at + 1] && !argv[at + 1].startsWith('--') ? argv[at + 1] : undefined;
  };
  return {
    command,
    channel: option('--channel'),
    dryRun: argv.includes('--dry-run'),
    notarize: !argv.includes('--no-notarize'),
    yes: argv.includes('--yes'),
    version: option('--version'),
  };
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const env = await loadDotEnv(path.join(root, '.env'), process.env);
  try {
    await release(parseArgs(process.argv.slice(2)), realDeps(env));
  } catch (err) {
    if (err instanceof ReleaseError || /^not a Mozel version|^package\.json version|was released already|nothing to roll back|knows no build|the alpha channel needs/.test(err.message)) {
      console.error(`[release] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}
