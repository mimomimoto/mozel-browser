// The release pipeline's rules (scripts/release-lib.mjs) and the script around them (scripts/release.mjs) with every
// door to the outside replaced: nothing is built, no wrangler runs, nothing is tagged. docs/RELEASE.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  bundleVersion,
  buildFeed,
  compareVersions,
  emptyManifest,
  KEEP,
  keysFor,
  lastRelease,
  manifestFrom,
  oversize,
  ownCopy,
  parseVersion,
  prune,
  rollbackPlan,
  setupProblems,
  stableVersion,
  uploadPlan,
  versionsFromTags,
  withBuild,
  WRANGLER_PUT_LIMIT,
  wranglerArgs,
} from '../scripts/release-lib.mjs';
import { parseArgs, parseIdentities, release, ReleaseError } from '../scripts/release.mjs';

const BASE = 'https://downloads.mozel.dev';

// ----- versions -------------------------------------------------------------------------------------

test('versions: x.y.z only, ordered by their numbers; the release is package.json’s version, once', () => {
  assert.deepEqual(parseVersion('0.2.1'), { major: 0, minor: 2, patch: 1 });
  assert.equal(parseVersion('0.2'), null);
  assert.equal(parseVersion('v0.2.1'), null);
  assert.equal(parseVersion('0.2.1-rc.1'), null);
  const sorted = ['0.2.1', '0.2.0', '0.10.0', '0.2.10'].sort(compareVersions);
  assert.deepEqual(sorted, ['0.2.0', '0.2.1', '0.2.10', '0.10.0']);
  assert.equal(stableVersion('0.2.0', ['0.1.0']), '0.2.0');
  assert.throws(() => stableVersion('0.2.0', ['0.2.0']), /released already/);
  assert.throws(() => stableVersion('0.2.0-rc.1', []), /x\.y\.z/);
  assert.deepEqual(versionsFromTags(['v0.1.0', 'v0.1.1-rc.2', 'nightly', 'v1', '', 'v0.2.0']), ['0.1.0', '0.2.0']);
  assert.equal(lastRelease(['0.1.0', '0.2.0', '0.0.9']), '0.2.0');
  assert.equal(lastRelease([]), null);
});

test('CFBundleVersion: three integers, in release order, from the version Squirrel compares', () => {
  assert.equal(bundleVersion('0.2.1'), '0.2.199');
  assert.equal(bundleVersion('0.2.0'), '0.2.99');
  assert.equal(bundleVersion('1.0.0'), '1.0.99');
  const order = ['0.2.0', '0.2.1', '0.2.12', '0.3.0', '1.0.0'];
  const numbers = order.map((v) => bundleVersion(v).split('.').map(Number));
  for (let i = 1; i < numbers.length; i++) {
    const [a, b] = [numbers[i - 1]!, numbers[i]!];
    const cmp = a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
    assert.ok(cmp < 0, `${order[i - 1]} (${a.join('.')}) before ${order[i]} (${b.join('.')})`);
  }
  assert.throws(() => bundleVersion('abc'), /not a Mozel version/);
});

// ----- keys ------------------------------------------------------------------------------------------

test('keys: the builds and feeds under mac/stable, the fixed download and latest.json beside them', () => {
  assert.deepEqual(keysFor('0.2.0'), {
    prefix: 'mac/stable/',
    zip: 'mac/stable/Mozel-0.2.0-arm64.zip',
    dmg: 'mac/stable/Mozel-0.2.0-arm64.dmg',
    feed: 'mac/stable/feed.json',
    previousFeed: 'mac/stable/feed.previous.json',
    manifest: 'mac/stable/manifest.json',
    latestDmg: 'mac/Mozel-latest.dmg',
    latestJson: 'mac/latest.json',
  });
});

// ----- manifest, feed, pruning, rollback --------------------------------------------------------------------

const build = (version: string, extra: Record<string, unknown> = {}) => ({ version, zip: `mac/stable/Mozel-${version}-arm64.zip`, dmg: `mac/stable/Mozel-${version}-arm64.dmg`, date: '2026-11-20T00:00:00.000Z', notes: `notes ${version}`, size: 10, sha256: 'ab', ...extra });

test('manifest: read leniently, a build added moves current and previous on', () => {
  assert.deepEqual(manifestFrom('not json'), emptyManifest());
  assert.deepEqual(manifestFrom(null), emptyManifest());
  const read = manifestFrom(JSON.stringify({ current: '0.2.0', previous: null, builds: [build('0.1.0'), build('0.2.0'), { version: 'bad' }, { version: '0.1.5' }] }));
  assert.deepEqual(
    read.builds.map((b) => b.version),
    ['0.2.0', '0.1.0'],
  );
  const next = withBuild(read, build('0.2.1'));
  assert.equal(next.current, '0.2.1');
  assert.equal(next.previous, '0.2.0');
  assert.deepEqual(
    next.builds.map((b) => b.version),
    ['0.2.1', '0.2.0', '0.1.0'],
  );
  // The same version released again replaces its entry.
  const again = withBuild(next, build('0.2.1', { notes: 'again' }));
  assert.equal(again.builds.filter((b) => b.version === '0.2.1').length, 1);
  assert.equal(again.builds[0]!.notes, 'again');
});

test('feed: Squirrel’s static format, currentRelease and every kept build newest first, with the zip’s public url', () => {
  const manifest = withBuild(withBuild(emptyManifest(), build('0.1.0')), build('0.2.0'));
  const feed = buildFeed(manifest, `${BASE}/`);
  assert.equal(feed.currentRelease, '0.2.0');
  assert.deepEqual(
    feed.releases.map((r) => r.version),
    ['0.2.0', '0.1.0'],
  );
  assert.deepEqual(feed.releases[0]!.updateTo, { version: '0.2.0', url: `${BASE}/mac/stable/Mozel-0.2.0-arm64.zip`, name: '0.2.0', notes: 'notes 0.2.0', pub_date: '2026-11-20T00:00:00.000Z', sha256: 'ab', size: 10 });
  assert.throws(() => buildFeed(emptyManifest(), BASE), /current release/);
});

test('pruning: beyond the count the oldest go, never the version the feed names or the one before it', () => {
  let manifest = emptyManifest();
  for (const v of ['0.1.0', '0.1.1', '0.1.2', '0.1.3', '0.1.4']) manifest = withBuild(manifest, build(v));
  const { manifest: kept, remove } = prune(manifest, KEEP);
  assert.deepEqual(
    kept.builds.map((b) => b.version),
    ['0.1.4', '0.1.3', '0.1.2'],
  );
  assert.deepEqual(remove, ['mac/stable/Mozel-0.1.1-arm64.zip', 'mac/stable/Mozel-0.1.1-arm64.dmg', 'mac/stable/Mozel-0.1.0-arm64.zip', 'mac/stable/Mozel-0.1.0-arm64.dmg']);
  // A rollback moved the feed back to an old build: it and the one it came from stay whatever their age.
  const rolled = { ...manifest, current: '0.1.0', previous: '0.1.4' };
  const afterRollback = prune(rolled, 2);
  assert.deepEqual(
    afterRollback.manifest.builds.map((b) => b.version),
    ['0.1.4', '0.1.3', '0.1.0'],
  );
  assert.equal(afterRollback.remove.includes('mac/stable/Mozel-0.1.0-arm64.zip'), false);
  assert.equal(KEEP, 3);
});

test('upload order: zip, DMG, the fixed download and latest.json, the feed that was there, the manifest, feed.json last', () => {
  const keys = keysFor('0.2.0');
  const files = { zip: '/r/Mozel-0.2.0-arm64.zip', dmg: '/r/Mozel-0.2.0-arm64.dmg' };
  const bodies = { feed: '{"feed":1}', manifest: '{"m":1}', latestJson: '{"l":1}' };
  const steps = uploadPlan({ keys, files, bodies, previousFeed: '{"old":1}' });
  assert.deepEqual(
    steps.map((s) => s.key),
    ['mac/stable/Mozel-0.2.0-arm64.zip', 'mac/stable/Mozel-0.2.0-arm64.dmg', 'mac/Mozel-latest.dmg', 'mac/latest.json', 'mac/stable/feed.previous.json', 'mac/stable/manifest.json', 'mac/stable/feed.json'],
  );
  assert.equal(steps.at(-1)!.body, bodies.feed);
  assert.equal(steps[2]!.file, files.dmg);
  assert.equal(steps[4]!.body, '{"old":1}');
  // The first release has no feed to keep as the previous one.
  const first = uploadPlan({ keys, files, bodies, previousFeed: null });
  assert.deepEqual(
    first.map((s) => s.key),
    ['mac/stable/Mozel-0.2.0-arm64.zip', 'mac/stable/Mozel-0.2.0-arm64.dmg', 'mac/Mozel-latest.dmg', 'mac/latest.json', 'mac/stable/manifest.json', 'mac/stable/feed.json'],
  );
  assert.deepEqual(wranglerArgs('mozel-downloads', steps[0]!), ['r2', 'object', 'put', 'mozel-downloads/mac/stable/Mozel-0.2.0-arm64.zip', '--remote', '--content-type', 'application/zip', '--cache-control', 'public, max-age=31536000, immutable', '--file', files.zip]);
  assert.deepEqual(wranglerArgs('b', steps.at(-1)!), ['r2', 'object', 'put', 'b/mac/stable/feed.json', '--remote', '--content-type', 'application/json', '--cache-control', 'no-cache', '--pipe']);
  assert.deepEqual(wranglerArgs('b', { delete: true, key: 'k' }), ['r2', 'object', 'delete', 'b/k', '--remote']);
  assert.deepEqual(wranglerArgs('b', { get: true, key: 'k', file: '/t/k' }), ['r2', 'object', 'get', 'b/k', '--remote', '--file', '/t/k']);
});

test('rollback: the two feeds change places, the manifest follows, the fixed download goes back; nothing without a previous feed', () => {
  const keys = keysFor('0.2.1');
  const manifest = withBuild(withBuild(emptyManifest(), build('0.2.0')), build('0.2.1'));
  const plan = rollbackPlan({ keys, manifest, currentFeed: '{"currentRelease":"0.2.1"}', previousFeed: '{"currentRelease":"0.2.0"}', publicBase: BASE });
  assert.equal(plan.from, '0.2.1');
  assert.equal(plan.to, '0.2.0');
  assert.deepEqual(
    plan.steps.map((s) => s.key),
    ['mac/Mozel-latest.dmg', 'mac/latest.json', 'mac/stable/feed.previous.json', 'mac/stable/manifest.json', 'mac/stable/feed.json'],
  );
  assert.equal(plan.steps[0]!.fromKey, 'mac/stable/Mozel-0.2.0-arm64.dmg');
  assert.equal(plan.steps.at(-1)!.body, '{"currentRelease":"0.2.0"}');
  assert.equal(plan.steps[2]!.body, '{"currentRelease":"0.2.1"}');
  assert.equal(plan.manifest.current, '0.2.0');
  assert.equal(plan.manifest.previous, '0.2.1');
  assert.throws(() => rollbackPlan({ keys, manifest: withBuild(emptyManifest(), build('0.1.0')), currentFeed: '{}', previousFeed: null, publicBase: BASE }), /nothing to roll back/);
});

// ----- setup check and notes -------------------------------------------------------------------------------

test('setup: each missing piece is named with the way to set it; a release refuses without Developer ID or notarization', () => {
  const none = setupProblems({ notarize: true, env: {}, facts: { identities: ['Apple Development: Someone (TEAM)'], wranglerLoggedIn: false } });
  assert.deepEqual(
    none.problems.map((p) => p.item),
    ['wrangler login', 'MOZEL_NOTARY_PROFILE', 'Developer ID Application certificate'],
  );
  assert.match(none.problems[0]!.how, /npx wrangler login/);
  assert.match(none.problems[1]!.how, /notarytool store-credentials/);
  // A rollback signs nothing: only the bucket's own needs count.
  assert.deepEqual(
    setupProblems({ notarize: false, env: {}, facts: { identities: [], wranglerLoggedIn: true }, rollback: true }).problems,
    [],
  );
  const no = setupProblems({ notarize: false, env: { MOZEL_NOTARY_PROFILE: 'mozel' }, facts: { identities: ['Apple Development: Someone (TEAM)'], wranglerLoggedIn: true } });
  assert.deepEqual(
    no.problems.map((p) => p.item),
    ['Developer ID Application certificate', 'notarization'],
  );
  const ok = setupProblems({ notarize: true, env: { MOZEL_NOTARY_PROFILE: 'mozel' }, facts: { identities: ['Developer ID Application: Someone (TEAM)'], wranglerLoggedIn: true } });
  assert.deepEqual(ok, { problems: [], warnings: [] });
  const dry = setupProblems({ notarize: true, env: { MOZEL_NOTARY_PROFILE: 'mozel', MOZEL_PUBLIC_BASE: 'http://plain.example' }, facts: { identities: ['Developer ID Application: X'], wranglerLoggedIn: null } });
  assert.deepEqual(
    dry.problems.map((p) => p.item),
    ['MOZEL_PUBLIC_BASE'],
  );
});

test('sizes, identities and arguments are read as the tools print them', () => {
  assert.deepEqual(oversize({ '/r/a.zip': WRANGLER_PUT_LIMIT, '/r/b.dmg': WRANGLER_PUT_LIMIT + 1 }), ['/r/b.dmg is 300.0 MiB; wrangler r2 object put takes at most 300 MiB']);
  assert.deepEqual(parseIdentities('  1) ABCDEF0123456789ABCDEF0123456789ABCDEF01 "Developer ID Application: Someone (TEAM1)"\n  2) 0123456789ABCDEF0123456789ABCDEF01234567 "Apple Development: Someone (TEAM1)"\n     2 valid identities found\n'), ['Developer ID Application: Someone (TEAM1)', 'Apple Development: Someone (TEAM1)']);
  assert.deepEqual(parseArgs(['stable', '--dry-run', '--no-notarize']), { command: 'stable', channel: undefined, dryRun: true, notarize: false, yes: false, version: undefined });
  assert.deepEqual(parseArgs(['rollback', '--channel', 'stable']), { command: 'rollback', channel: 'stable', dryRun: false, notarize: true, yes: false, version: undefined });
});

// ----- the script with every door replaced ----------------------------------------------------------------

type Call = { cmd: string; args: string[]; input: string | undefined };
type FeedJson = { currentRelease: string; releases: Array<{ version: string; updateTo: { url: string; sha256: string; size: number } }> };
type ManifestJson = { current: string; previous: string | null; builds: unknown[] };
type LatestJson = { version: string; dmg: string; dmgVersioned: string };
const parse = <T>(text: string): T => JSON.parse(text) as T;

function fakeDeps(options: { env: Record<string, string>; identities?: string; tags?: string; loggedIn?: boolean; bucket?: Record<string, string>; sizes?: Record<string, number>; ask?: boolean; commits?: string; failPuts?: Record<string, number>; notes?: string }) {
  const calls: Call[] = [];
  const lines: string[] = [];
  const bucket = { ...(options.bucket ?? {}) };
  const written = new Map<string, string>();
  const failing = { ...(options.failPuts ?? {}) };
  const pauses: number[] = [];
  const deps = {
    sleep: (ms: number) => (pauses.push(ms), Promise.resolve()),
    env: options.env,
    log: (line: string) => lines.push(line),
    run: (cmd: string, args: string[], run: { input?: string } = {}) => Promise.resolve(runSync(cmd, args, run)),
    fileSize: (file: string) => Promise.resolve(options.sizes?.[path.basename(file)] ?? 120 * 1024 * 1024),
    readFile: (file: string, encoding?: string | null): Promise<string | Buffer> => {
      if (file.endsWith('package.json')) return Promise.resolve(JSON.stringify({ version: '0.1.0' }));
      if (/release-notes[\\/][^\\/]+\.md$/.test(file)) return options.notes === undefined ? Promise.resolve('# Mozel 0.1.0\n\nWhat is new, for users.\n') : Promise.resolve(options.notes);
      if (written.has(file)) return Promise.resolve(written.get(file)!);
      if (encoding === null) return Promise.resolve(Buffer.from('zip bytes'));
      return Promise.resolve('file text');
    },
    writeFile: () => Promise.resolve(),
    tmpDir: () => Promise.resolve('/tmp/fake'),
    now: () => new Date('2026-11-20T12:00:00.000Z'),
    ask: () => Promise.resolve(options.ask ?? false),
  };
  return { deps, calls, lines, bucket, pauses };

  function runSync(cmd: string, args: string[], run: { input?: string }): { code: number; stdout: string; stderr: string } {
      calls.push({ cmd, args, input: run.input });
      const base = path.basename(cmd);
      if (cmd === 'security') return { code: 0, stdout: options.identities ?? '  1) 0123456789ABCDEF0123456789ABCDEF01234567 "Apple Development: Someone (TEAM1)"\n', stderr: '' };
      if (cmd === 'git' && args[0] === 'tag' && args[1] === '-l') return { code: 0, stdout: options.tags ?? '', stderr: '' };
      if (cmd === 'git' && args[0] === 'tag') return { code: 0, stdout: '', stderr: '' };
      if (cmd === 'git' && args[0] === 'status') return { code: 0, stdout: '', stderr: '' };
      if (cmd === 'git' && args[0] === 'log') return { code: 0, stdout: options.commits ?? 'feat(updates): channels\nfix(feed): static format\n', stderr: '' };
      if (base === 'wrangler') {
        if (args[0] === 'whoami') return options.loggedIn === false ? { code: 0, stdout: 'You are not authenticated. Please run `wrangler login`.', stderr: '' } : { code: 0, stdout: 'Account Name | Account ID\n', stderr: '' };
        const key = args[3]!.replace(/^[^/]+\//, '');
        if (args[2] === 'get') {
          if (!(key in bucket)) return { code: 1, stdout: '', stderr: 'X [ERROR] The specified key does not exist.' };
          written.set(args[args.indexOf('--file') + 1]!, bucket[key]!);
          return { code: 0, stdout: 'Download complete.', stderr: '' };
        }
        if (args[2] === 'put') {
          const name = path.basename(key);
          if ((failing[name] ?? 0) > 0) {
            failing[name]! -= 1;
            return { code: 1, stdout: '', stderr: 'X [ERROR] fetch failed' };
          }
          bucket[key] = run.input ?? `<file ${args[args.indexOf('--file') + 1]}>`;
          return { code: 0, stdout: 'Upload complete.', stderr: '' };
        }
        if (args[2] === 'delete') {
          delete bucket[key];
          return { code: 0, stdout: 'Delete complete.', stderr: '' };
        }
      }
      if (cmd === process.execPath) return { code: 0, stdout: '', stderr: '' }; // package.mjs
      throw new Error(`unexpected command ${cmd} ${args.join(' ')}`);
  }
}

const DEVELOPER_ID = '  1) 0123456789ABCDEF0123456789ABCDEF01234567 "Developer ID Application: Someone (TEAM1)"\n';

test('dry run: the plan is printed, and nothing runs but security and git', async () => {
  const { deps, calls, lines } = fakeDeps({ env: { MOZEL_NOTARY_PROFILE: 'mozel' }, identities: DEVELOPER_ID, tags: 'v0.0.9\n' });
  const result = await release({ command: 'stable', dryRun: true, notarize: true }, deps);
  assert.equal(result.version, '0.1.0');
  assert.deepEqual(
    result.steps!.map((s) => s.key),
    ['mac/stable/Mozel-0.1.0-arm64.zip', 'mac/stable/Mozel-0.1.0-arm64.dmg', 'mac/Mozel-latest.dmg', 'mac/latest.json', 'mac/stable/manifest.json', 'mac/stable/feed.json'],
  );
  assert.deepEqual(
    calls.map((c) => path.basename(c.cmd)),
    ['security', 'git', 'git'],
  );
  const text = lines.join('\n');
  assert.match(text, /dry run: nothing is built, sent or tagged/);
  assert.match(text, /version 0\.1\.0 \(package\.json 0\.1\.0; last release: 0\.0\.9\) · CFBundleVersion 0\.1\.99/);
  assert.match(text, /would build: MOZEL_VERSION=0\.1\.0 .*node scripts\/package\.mjs --notarize --smoke \(/);
  assert.match(text, /6\. mac\/stable\/feed\.json .*← last/);
  assert.match(text, /would tag v0\.1\.0/);
  assert.match(text, /What is new, for users\./);
  assert.equal(calls.some((c) => c.cmd === process.execPath), false, 'a dry run builds nothing');
});

test('release: builds, reads the bucket, uploads in order with the feed last, prunes, tags', async () => {
  const old = (v: string) => ({ version: v, zip: `mac/stable/Mozel-${v}-arm64.zip`, dmg: `mac/stable/Mozel-${v}-arm64.dmg`, date: '2026-11-01T00:00:00.000Z', notes: '' });
  const manifest = { channel: 'stable', current: '0.0.9', previous: '0.0.8', builds: ['0.0.9', '0.0.8', '0.0.7'].map(old) };
  const { deps, calls, bucket } = fakeDeps({
    env: { MOZEL_NOTARY_PROFILE: 'mozel' },
    identities: DEVELOPER_ID,
    ask: true,
    tags: 'v0.0.9\n',
    bucket: { 'mac/stable/manifest.json': JSON.stringify(manifest), 'mac/stable/feed.json': '{"currentRelease":"0.0.9","releases":[]}' },
  });
  const result = await release({ command: 'stable', dryRun: false, notarize: true }, deps);
  assert.equal(result.version, '0.1.0');
  const wrangler = calls.filter((c) => path.basename(c.cmd) === 'wrangler').map((c) => c.args.slice(0, 4).join(' '));
  assert.deepEqual(wrangler, [
    'whoami',
    'r2 object get mozel-downloads/mac/stable/manifest.json',
    'r2 object get mozel-downloads/mac/stable/feed.json',
    'r2 object put mozel-downloads/mac/stable/Mozel-0.1.0-arm64.zip',
    'r2 object put mozel-downloads/mac/stable/Mozel-0.1.0-arm64.dmg',
    'r2 object put mozel-downloads/mac/Mozel-latest.dmg',
    'r2 object put mozel-downloads/mac/latest.json',
    'r2 object put mozel-downloads/mac/stable/feed.previous.json',
    'r2 object put mozel-downloads/mac/stable/manifest.json',
    'r2 object put mozel-downloads/mac/stable/feed.json',
    'r2 object delete mozel-downloads/mac/stable/Mozel-0.0.7-arm64.zip',
    'r2 object delete mozel-downloads/mac/stable/Mozel-0.0.7-arm64.dmg',
  ]);
  for (const c of calls.filter((c) => path.basename(c.cmd) === 'wrangler' && c.args[0] === 'r2')) assert.ok(c.args.includes('--remote'), `remote: ${c.args.join(' ')}`);
  const build = calls.find((c) => c.cmd === process.execPath)!;
  assert.match(build.args[0]!, /scripts\/package\.mjs$/);
  // The build sets MOZEL_VERSION and the bases through the environment, not argv.
  assert.deepEqual(build.args.slice(1), ['--notarize', '--smoke'], 'notarized, and started once before anything is sent');
  const feed = parse<FeedJson>(bucket['mac/stable/feed.json']!);
  assert.equal(feed.currentRelease, '0.1.0');
  assert.deepEqual(
    feed.releases.map((r) => r.version),
    ['0.1.0', '0.0.9', '0.0.8'],
  );
  assert.equal(feed.releases[0]!.updateTo.url, `${BASE}/mac/stable/Mozel-0.1.0-arm64.zip`);
  assert.equal(feed.releases[0]!.updateTo.sha256, createHash('sha256').update('zip bytes').digest('hex'));
  assert.equal(feed.releases[0]!.updateTo.size, 120 * 1024 * 1024);
  assert.equal(bucket['mac/stable/feed.previous.json'], '{"currentRelease":"0.0.9","releases":[]}');
  const next = parse<ManifestJson>(bucket['mac/stable/manifest.json']!);
  assert.equal(next.current, '0.1.0');
  assert.equal(next.previous, '0.0.9');
  assert.equal(next.builds.length, 3);
  assert.deepEqual(calls.filter((c) => c.cmd === 'git' && c.args[0] === 'tag' && c.args[1] === '-a').map((c) => c.args[2]), ['v0.1.0']);
});

test('stable release: asks first, refuses without Developer ID, writes the fixed download and latest.json before the feed', async () => {
  const noId = fakeDeps({ env: { MOZEL_NOTARY_PROFILE: 'mozel' } });
  await assert.rejects(release({ command: 'stable', dryRun: false, notarize: true }, noId.deps), ReleaseError);
  assert.match(noId.lines.join('\n'), /missing: Developer ID Application certificate — Xcode › Settings › Accounts/);
  assert.equal(noId.calls.some((c) => path.basename(c.cmd) === 'wrangler' && c.args[2] === 'put'), false);
  const developerId = DEVELOPER_ID;
  const declined = fakeDeps({ env: { MOZEL_NOTARY_PROFILE: 'mozel' }, identities: developerId, ask: false });
  await assert.rejects(release({ command: 'stable', dryRun: false, notarize: true }, declined.deps), /stopped before the build; nothing was sent/);
  assert.equal(declined.calls.some((c) => c.cmd === process.execPath), false);
  const { deps, calls, bucket, lines } = fakeDeps({ env: { MOZEL_NOTARY_PROFILE: 'mozel' }, identities: developerId, ask: true });
  const result = await release({ command: 'stable', dryRun: false, notarize: true }, deps);
  assert.equal(result.version, '0.1.0');
  const puts = calls.filter((c) => path.basename(c.cmd) === 'wrangler' && c.args[2] === 'put').map((c) => c.args[3]!.replace('mozel-downloads/', ''));
  assert.deepEqual(puts, ['mac/stable/Mozel-0.1.0-arm64.zip', 'mac/stable/Mozel-0.1.0-arm64.dmg', 'mac/Mozel-latest.dmg', 'mac/latest.json', 'mac/stable/manifest.json', 'mac/stable/feed.json']);
  assert.ok(calls.find((c) => c.cmd === process.execPath)!.args.includes('--notarize'));
  const latest = parse<LatestJson>(bucket['mac/latest.json']!);
  assert.equal(latest.version, '0.1.0');
  assert.equal(latest.dmg, `${BASE}/mac/Mozel-latest.dmg`);
  assert.equal(latest.dmgVersioned, `${BASE}/mac/stable/Mozel-0.1.0-arm64.dmg`);
  assert.match(lines.join('\n'), /download: https:\/\/downloads\.mozel\.dev\/mac\/Mozel-latest\.dmg/);
  // A second stable of the same version is refused: the tag says it was released.
  const again = fakeDeps({ env: { MOZEL_NOTARY_PROFILE: 'mozel' }, identities: developerId, ask: true, tags: 'v0.1.0\n' });
  await assert.rejects(release({ command: 'stable', dryRun: false, notarize: true }, again.deps), /released already/);
});

test('a release carries its written notes, never the commit subjects, and is refused without them', async () => {
  const developerId = DEVELOPER_ID;
  const { deps, bucket } = fakeDeps({ env: { MOZEL_NOTARY_PROFILE: 'mozel' }, identities: developerId, ask: true, commits: 'docs(notes): words of a commit\n' });
  await release({ command: 'stable', dryRun: false, notarize: true }, deps);
  const latest = parse<{ notes: string }>(bucket['mac/latest.json']!);
  assert.equal(latest.notes, '# Mozel 0.1.0\n\nWhat is new, for users.\n');
  assert.doesNotMatch(bucket['mac/stable/feed.json']!, /words of a commit/);
  const none = fakeDeps({ env: { MOZEL_NOTARY_PROFILE: 'mozel' }, identities: developerId, ask: true, notes: '  \n' });
  await assert.rejects(release({ command: 'stable', dryRun: false, notarize: true }, none.deps), /no release notes for 0\.1\.0: write docs\/release-notes\/0\.1\.0\.md first/);
  assert.equal(none.calls.some((c) => c.cmd === process.execPath), false);
});

test('missing setup stops the run before anything is read or sent, naming each item', async () => {
  const { deps, calls, lines } = fakeDeps({ env: {}, loggedIn: false });
  await assert.rejects(release({ command: 'stable', dryRun: false, notarize: true }, deps), /3 things to set up first/);
  const text = lines.join('\n');
  assert.match(text, /missing: MOZEL_NOTARY_PROFILE — .*xcrun notarytool store-credentials/);
  assert.match(text, /missing: wrangler login — .*npx wrangler login/);
  assert.match(text, /missing: Developer ID Application certificate — Xcode › Settings › Accounts/);
  assert.deepEqual(
    calls.filter((c) => path.basename(c.cmd) === 'wrangler').map((c) => c.args[0]),
    ['whoami'],
  );
  const tooBig = fakeDeps({ env: { MOZEL_NOTARY_PROFILE: 'mozel' }, identities: DEVELOPER_ID, ask: true, sizes: { 'Mozel-0.1.0-arm64.dmg': 301 * 1024 * 1024 } });
  await assert.rejects(release({ command: 'stable', dryRun: false, notarize: true }, tooBig.deps), /301\.0 MiB; wrangler r2 object put takes at most 300 MiB/);
  assert.equal(tooBig.calls.some((c) => path.basename(c.cmd) === 'wrangler' && c.args[2] === 'put'), false);
});

test('a notarized build notarizes and staples the disk image too, after it is made and signed (else the DMG reads “Unnotarized Developer ID”)', () => {
  const build = readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'package.mjs'), 'utf8');
  const made = build.indexOf("sh('hdiutil', ['create'");
  const signed = build.indexOf("'--timestamp', dmg]", made);
  const submitted = build.indexOf('notarize(dmg,', signed);
  const stapled = build.indexOf("['stapler', 'staple', dmg]", submitted);
  assert.ok(made > 0 && signed > made && submitted > signed && stapled > submitted, 'hdiutil, codesign, notarization and stapler staple of the DMG, in that order');
});

test('a notarization that does not finish is ended and sent again, a few times; a refusal is not sent again', () => {
  const build = readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'package.mjs'), 'utf8');
  const helper = build.slice(build.indexOf('function notarize('), build.indexOf('function notarize(') + 900);
  assert.match(helper, /\['notarytool', 'submit', file, '--keychain-profile', profile, '--wait'\]/);
  assert.match(helper, /timeout: NOTARY_TRY_MS/);
  assert.match(helper, /ETIMEDOUT/);
  assert.match(helper, /attempt >= NOTARY_TRIES\) throw error/);
  assert.match(build, /const NOTARY_TRIES = 3;/);
  // Both submissions go through it: the app's and the disk image's.
  assert.equal(build.match(/\bnotarize\((zip|dmg), /g)?.length, 2);
  assert.equal(build.match(/'notarytool', 'submit'/g)?.length, 1);
});

test('rollback: feed.json and feed.previous.json change places through wrangler; refused when there is no previous feed', async () => {
  const manifest = { channel: 'stable', current: '0.2.1', previous: '0.2.0', builds: [build('0.2.1'), build('0.2.0')] };
  const { deps, calls, bucket, lines } = fakeDeps({
    env: {},
    identities: '  1) 0123456789ABCDEF0123456789ABCDEF01234567 "Developer ID Application: Someone (TEAM1)"\n',
    bucket: { 'mac/stable/manifest.json': JSON.stringify(manifest), 'mac/stable/feed.json': '{"currentRelease":"0.2.1"}', 'mac/stable/feed.previous.json': '{"currentRelease":"0.2.0"}', 'mac/stable/Mozel-0.2.0-arm64.dmg': 'dmg bytes' },
  });
  const result = await release({ command: 'rollback', channel: 'stable', dryRun: false }, deps);
  assert.deepEqual(result, { from: '0.2.1', to: '0.2.0', dryRun: false });
  assert.equal(bucket['mac/stable/feed.json'], '{"currentRelease":"0.2.0"}');
  assert.equal(bucket['mac/stable/feed.previous.json'], '{"currentRelease":"0.2.1"}');
  assert.equal(parse<ManifestJson>(bucket['mac/stable/manifest.json']!).current, '0.2.0');
  assert.equal(parse<LatestJson>(bucket['mac/latest.json']!).version, '0.2.0');
  const ops = calls.filter((c) => path.basename(c.cmd) === 'wrangler').map((c) => `${c.args[2]} ${c.args[3]}`.replace('mozel-downloads/', ''));
  assert.deepEqual(ops, ['undefined undefined', 'get mac/stable/manifest.json', 'get mac/stable/feed.json', 'get mac/stable/feed.previous.json', 'get mac/stable/Mozel-0.2.0-arm64.dmg', 'put mac/Mozel-latest.dmg', 'put mac/latest.json', 'put mac/stable/feed.previous.json', 'put mac/stable/manifest.json', 'put mac/stable/feed.json']);
  assert.match(lines.join('\n'), /rolling back: 0\.2\.1 → 0\.2\.0/);
  assert.equal(calls.some((c) => c.cmd === process.execPath), false, 'a rollback builds nothing');
  const none = fakeDeps({ env: {}, bucket: { 'mac/stable/feed.json': '{"currentRelease":"0.1.0"}' } });
  await assert.rejects(release({ command: 'rollback', dryRun: false }, none.deps), /nothing to roll back to/);
  await assert.rejects(release({ command: 'rollback', channel: 'beta', dryRun: false }, fakeDeps({ env: {} }).deps), /there is no beta channel to roll back: only stable/);
  await assert.rejects(release({ command: 'nightly', dryRun: false }, fakeDeps({ env: {} }).deps), /unknown command nightly: stable or rollback/);
});

test('a packaging run takes out of LaunchServices only the copies it made in its own output folder', () => {
  const out = '/Users/someone/mozel/release';
  assert.equal(ownCopy(out, `${out}/stage-darwin-arm64/Mozel.app`), `${out}/stage-darwin-arm64/Mozel.app`);
  assert.equal(ownCopy(out, `${out}/dmg/Mozel.app`), `${out}/dmg/Mozel.app`);
  // Never the installed app, nor anything outside the folder, nor a folder that only begins like it.
  assert.equal(ownCopy(out, '/Applications/Mozel.app'), null);
  assert.equal(ownCopy(out, `${out}/../../Applications/Mozel.app`), null);
  assert.equal(ownCopy(out, '/Users/someone/mozel/release-old/dmg/Mozel.app'), null);
  assert.equal(ownCopy(out, '/Volumes/Mozel/Mozel.app'), null);
  assert.equal(ownCopy(out, out), null);
  // Only a bundle, and never with an output folder in /Applications.
  assert.equal(ownCopy(out, `${out}/Mozel-0.1.0-arm64.dmg`), null);
  assert.equal(ownCopy('/Applications', '/Applications/stage-darwin-arm64/Mozel.app'), null);
  assert.equal(ownCopy('/Applications/out', '/Applications/out/dmg/Mozel.app'), null);
});

test('an upload that fails is tried again after a growing pause, up to four times; one that keeps failing stops before the feed', async () => {
  const setup = () => ({ env: { MOZEL_NOTARY_PROFILE: 'mozel' }, identities: DEVELOPER_ID, ask: true });
  const once = fakeDeps({ ...setup(), failPuts: { 'Mozel-0.1.0-arm64.dmg': 2 } });
  const done = await release({ command: 'stable', dryRun: false, notarize: true }, once.deps);
  assert.equal(done.version, '0.1.0');
  assert.deepEqual(once.pauses, [10_000, 20_000]);
  assert.equal(once.calls.filter((c) => c.args[2] === 'put' && c.args[3]!.endsWith('Mozel-0.1.0-arm64.dmg')).length, 3);
  assert.ok(once.bucket['mac/stable/feed.json']);
  const never = fakeDeps({ ...setup(), failPuts: { 'Mozel-0.1.0-arm64.zip': 9 } });
  await assert.rejects(release({ command: 'stable', dryRun: false, notarize: true }, never.deps), /upload of .*zip failed.*the feed was not touched/);
  assert.deepEqual(never.pauses, [10_000, 20_000, 30_000]);
  assert.equal(never.bucket['mac/stable/feed.json'], undefined);
});
