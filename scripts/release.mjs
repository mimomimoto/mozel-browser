// Releases Mozel for macOS to the Cloudflare R2 bucket that downloads.mozel.dev serves.
//
//   npm run release:stable [-- --dry-run] [--yes]     the release the site offers; signed, notarized, confirmed first
//   npm run release:rollback [-- --dry-run]           restores feed.json from feed.previous.json
//
// Steps: pick the version, run scripts/package.mjs --notarize, upload through wrangler (zip, DMG, the feed last),
// prune, then tag locally. `--dry-run` prints the plan and builds, uploads and tags nothing. The bucket is reached only
// through `wrangler r2 object …` with the OAuth login of `wrangler login`; the script never reads wrangler's files.
// Settings come from .env and are never printed: MOZEL_NOTARY_PROFILE, and optionally MOZEL_R2_BUCKET
// (mozel-downloads) and MOZEL_PUBLIC_BASE (https://downloads.mozel.dev).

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
  lastRelease,
  latestJson,
  manifestFrom,
  oversize,
  parseVersion,
  prune,
  publicUrl,
  readConfig,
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
 * Runs a release. `opts`: { command: 'stable' | 'rollback', channel, dryRun, notarize, yes, version }.
 * `deps` holds every external dependency so a test can replace them: env, log, run(cmd, args, { input, env }),
 * fileSize(path), readFile(path), writeFile(path, text), tmpDir(), ask(question) returning a boolean, now() returning
 * a Date.
 */
export async function release(opts, deps) {
  const log = (line) => deps.log(`[release] ${line}`);
  const command = opts.command;
  if (!['stable', 'rollback'].includes(command)) throw new ReleaseError(`unknown command ${command}: stable or rollback`);
  // Stable is the only channel; a rollback may still name it (`--channel stable`).
  if (command === 'rollback' && opts.channel !== undefined && opts.channel !== 'stable') throw new ReleaseError(`there is no ${opts.channel} channel to roll back: only stable`);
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
  const { problems, warnings } = setupProblems({ notarize, env: deps.env, facts: { identities, wranglerLoggedIn }, rollback: command === 'rollback' });
  for (const w of warnings) log(`WARNING: ${w}`);
  if (problems.length) {
    for (const p of problems) log(`missing: ${p.item} — ${p.how}`);
    throw new ReleaseError(`${problems.length} thing${problems.length === 1 ? '' : 's'} to set up first (above)`);
  }
  if (dryRun) log('wrangler login: not checked in a dry run (`npx wrangler whoami` says)');
  const bin = wranglerBin();

  // --- the bucket as it is ------------------------------------------------------------------------
  const probeKeys = keysFor('0.0.0');
  const fetchText = async (key) => {
    if (dryRun) return null;
    const file = path.join(await deps.tmpDir(), path.basename(key));
    const got = await deps.run(bin, wranglerArgs(config.bucket, { get: true, key, file }), { env: wranglerEnv(deps.env) });
    if (got.code !== 0) {
      if (/does not exist/i.test(got.stdout + got.stderr)) return null;
      throw new ReleaseError(`wrangler could not read ${key}: ${tail(got.stderr || got.stdout)}`);
    }
    return deps.readFile(file);
  };
  const manifestBody = await fetchText(probeKeys.manifest);
  const manifest = manifestFrom(manifestBody);
  const currentFeed = await fetchText(probeKeys.feed);
  if (!dryRun) log(`bucket ${config.bucket}: ${manifest.builds.length} build${manifest.builds.length === 1 ? '' : 's'} known${manifest.current ? `, feed names ${manifest.current}` : ', no feed yet'}`);

  if (command === 'rollback') return rollback({ config, manifest, currentFeed, dryRun, deps, log, bin, fetchText });

  // --- the version --------------------------------------------------------------------------------
  const tags = versionsFromTags((await deps.run('git', ['tag', '-l', 'v*'], { cwd: root })).stdout.split('\n'));
  const known = [...new Set([...tags, ...manifest.builds.map((b) => b.version)])];
  let version;
  if (opts.version) {
    if (!parseVersion(opts.version)) throw new ReleaseError(`not a Mozel version: ${opts.version} (x.y.z)`);
    if (known.includes(opts.version)) throw new ReleaseError(`${opts.version} exists already`);
    version = opts.version;
  } else version = stableVersion(pkg.version, known);
  const since = lastRelease(known);
  log(`version ${version} (package.json ${pkg.version}; last release: ${since ?? 'none'}) · CFBundleVersion ${bundleVersion(version)}`);
  const dirty = (await deps.run('git', ['status', '--porcelain'], { cwd: root })).stdout.trim();
  if (dirty) {
    if (dryRun) log('WARNING: the working tree is not clean; a real release refuses');
    else throw new ReleaseError('the working tree is not clean: commit or move aside before a release');
  }

  // --- the notes ------------------------------------------------------------------------------------
  // The release notes are docs/release-notes/<version>.md, written for users.
  const notesFile = path.join(root, 'docs', 'release-notes', `${version}.md`);
  const notesText = await deps.readFile(notesFile).catch(() => null);
  if (typeof notesText !== 'string' || notesText.trim() === '') throw new ReleaseError(`no release notes for ${version}: write docs/release-notes/${version}.md first`);
  const notes = `${notesText.trim()}\n`;

  // --- the build ------------------------------------------------------------------------------------
  const keys = keysFor(version);
  const feedBase = publicUrl(config.publicBase, keys.prefix).replace(/\/$/, '');
  const buildEnv = { MOZEL_VERSION: version, MOZEL_PUBLIC_BASE: config.publicBase, MOZEL_FEED_BASE: feedBase };
  // --smoke: the app it built is started once, hidden, and has to draw its window before anything is uploaded.
  const buildFlags = [...(notarize ? ['--notarize'] : []), '--smoke'];
  const buildArgs = [path.join(root, 'scripts/package.mjs'), ...buildFlags];
  const files = { zip: path.join(root, 'release', `Mozel-${version}-arm64.zip`), dmg: path.join(root, 'release', `Mozel-${version}-arm64.dmg`) };
  if (dryRun) {
    log(`would build: MOZEL_VERSION=${version} MOZEL_PUBLIC_BASE=${config.publicBase} MOZEL_FEED_BASE=${feedBase} node scripts/package.mjs ${buildFlags.join(' ')}${notarize ? ` (notarytool profile from MOZEL_NOTARY_PROFILE)` : ' (NOT notarized)'}`);
  } else {
    if (!opts.yes && !(await deps.ask(`Release Mozel ${version} at ${config.publicBase}? [y/N] `))) throw new ReleaseError('stopped before the build; nothing was sent');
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
  const pruned = prune(added, KEEP);
  const feed = buildFeed(pruned.manifest, config.publicBase);
  const bodies = { feed: `${JSON.stringify(feed, null, 2)}\n`, manifest: `${JSON.stringify(pruned.manifest, null, 2)}\n`, latestJson: `${JSON.stringify(latestJson(build, config.publicBase, keys), null, 2)}\n` };
  const steps = uploadPlan({ keys, files, bodies, previousFeed: currentFeed });
  log(`${dryRun ? 'would upload' : 'uploading'}, in this order (wrangler r2 object put ${config.bucket}/<key> --remote):`);
  steps.forEach((s, i) => log(`  ${i + 1}. ${s.key}  ${s.file ? path.basename(s.file) : `(${Buffer.byteLength(s.body)} bytes of JSON)`}  ${s.contentType}${s.key === keys.feed ? '  ← last' : ''}`));
  if (!currentFeed) log(`  (no feed.previous.json: ${dryRun ? 'a dry run does not read the bucket' : 'this is the first release'})`);
  log(`${dryRun ? 'would prune' : 'pruning'} beyond ${KEEP} builds: ${pruned.remove.length ? pruned.remove.join(', ') : dryRun ? 'nothing known in a dry run' : 'nothing'}`);
  log(`${dryRun ? 'would tag' : 'tagging'} v${version} (a local tag; not pushed)`);
  log(`feed would say: currentRelease ${feed.currentRelease}, ${feed.releases.length} release${feed.releases.length === 1 ? '' : 's'} listed`);
  log(`notes:\n${notes.replace(/^/gm, '    ')}`);
  if (dryRun) {
    log(`feed address: ${publicUrl(config.publicBase, keys.feed)}`);
    log(`download button: ${publicUrl(config.publicBase, keys.latestDmg)} · ${publicUrl(config.publicBase, keys.latestJson)}`);
    return { version, steps, remove: pruned.remove, feed, dryRun: true };
  }

  // --- the uploads -------------------------------------------------------------------------------
  for (const step of steps) await put(step);
  for (const key of pruned.remove) {
    const gone = await deps.run(bin, wranglerArgs(config.bucket, { delete: true, key }), { env: wranglerEnv(deps.env) });
    if (gone.code !== 0) log(`WARNING: could not delete ${key}: ${tail(gone.stderr || gone.stdout)}`);
  }
  const tagged = await deps.run('git', ['tag', '-a', `v${version}`, '-m', `Mozel ${version}`], { cwd: root });
  if (tagged.code !== 0) log(`WARNING: git tag v${version} failed: ${tail(tagged.stderr)}`);
  log(`done: Mozel ${version} is released`);
  log(`download: ${publicUrl(config.publicBase, keys.latestDmg)} · feed ${publicUrl(config.publicBase, keys.feed)}`);
  return { version, steps, remove: pruned.remove, feed, dryRun: false };

  async function put(step) {
    log(`put ${step.key}`);
    const args = wranglerArgs(config.bucket, step);
    // Retried after a growing pause, since a network may drop a large upload with "fetch failed". Each try writes the
    // whole key, so a retry is safe.
    let result = await deps.run(bin, args, { input: step.body, env: wranglerEnv(deps.env) });
    for (let attempt = 1; result.code !== 0 && attempt < PUT_ATTEMPTS; attempt += 1) {
      log(`put ${step.key} failed (${tail(result.stderr || result.stdout)}); trying again (${attempt + 1} of ${PUT_ATTEMPTS})`);
      await (deps.sleep ?? sleep)(PUT_PAUSE_MS * attempt);
      result = await deps.run(bin, args, { input: step.body, env: wranglerEnv(deps.env) });
    }
    if (result.code !== 0) throw new ReleaseError(`upload of ${step.key} failed: ${tail(result.stderr || result.stdout)} — the feed was not touched${step.key === keys.feed ? '' : ' yet'}`);
  }
}

/** How many times an upload is tried, and the first pause between tries (it grows each time). */
const PUT_ATTEMPTS = 4;
const PUT_PAUSE_MS = 10_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function rollback({ config, manifest, currentFeed, dryRun, deps, log, bin, fetchText }) {
  const keys = keysFor(manifest.previous ?? '0.0.0');
  const previousFeed = await fetchText(keys.previousFeed);
  if (dryRun) {
    log(`would read ${keys.feed}, ${keys.previousFeed} and ${keys.manifest} from the bucket`);
    log('would swap them: feed.json ← feed.previous.json (and back), the manifest\'s current and previous change places, mac/Mozel-latest.dmg and mac/latest.json follow');
    log('a dry run does not read the bucket, so the versions are not known here');
    return { dryRun: true };
  }
  const plan = rollbackPlan({ keys, manifest, currentFeed, previousFeed, publicBase: config.publicBase });
  log(`rolling back: ${plan.from} → ${plan.to} (feed says ${feedCurrent(currentFeed)} → ${feedCurrent(previousFeed)})`);
  for (const step of plan.steps) {
    let file = step.file;
    if (step.fromKey) {
      file = path.join(await deps.tmpDir(), path.basename(step.fromKey));
      const got = await deps.run(bin, wranglerArgs(config.bucket, { get: true, key: step.fromKey, file }), { env: wranglerEnv(deps.env) });
      if (got.code !== 0) throw new ReleaseError(`could not read ${step.fromKey} for the fixed download: ${tail(got.stderr || got.stdout)}`);
    }
    log(`put ${step.key}`);
    const result = await deps.run(bin, wranglerArgs(config.bucket, { ...step, file }), { input: step.body, env: wranglerEnv(deps.env) });
    if (result.code !== 0) throw new ReleaseError(`upload of ${step.key} failed: ${tail(result.stderr || result.stdout)}`);
  }
  log(`done: the feed names ${plan.to} again`);
  return { from: plan.from, to: plan.to, dryRun: false };
}

// ----- helpers ---------------------------------------------------------------------------------------

export function parseIdentities(text) {
  return [...text.matchAll(/^\s*\d+\)\s+[0-9A-F]{40}\s+"([^"]+)"/gm)].map((m) => m[1]);
}

function wranglerBin() {
  return path.join(root, 'node_modules/.bin/wrangler');
}

/** wrangler's environment: no metrics, no colours. wrangler uses its own stored login. */
function wranglerEnv(env) {
  return { ...env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1', CI: '1' };
}

function tail(text) {
  const lines = (text ?? '').trim().split('\n').filter(Boolean);
  return lines.slice(-3).join(' | ') || '(no output)';
}

/** The real external dependencies (see `release`). */
function realDeps(env) {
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
    if (err instanceof ReleaseError || /^not a Mozel version|^package\.json version|was released already|nothing to roll back|knows no build/.test(err.message)) {
      console.error(`[release] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}
