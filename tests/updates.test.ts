// The updates' shared rules (src/shared/updates.ts): the feed a run follows (the build's stable feed, a developer's
// override, a profile's kept alpha feed until stable catches up), and Squirrel.Mac's own order of version strings
// (NSNumericSearch), which decides what it fetches.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { currentReleaseOf, DEFAULT_PUBLIC_BASE, isHttpsUrl, isPreRelease, planFeed, semverCompare, squirrelCompare, squirrelVersionForStable, squirrelWouldUpdate, stableFeedFromPackage, stableFeedUrl, updateStatusText } from '../src/shared/updates.ts';

test('the stable feed comes from the build; https only', () => {
  assert.equal(stableFeedUrl(), 'https://downloads.mozel.dev/mac/stable/feed.json');
  assert.equal(stableFeedUrl('https://cdn.example/'), 'https://cdn.example/mac/stable/feed.json');
  assert.equal(DEFAULT_PUBLIC_BASE, 'https://downloads.mozel.dev');
  assert.equal(stableFeedFromPackage(null), stableFeedUrl());
  assert.equal(stableFeedFromPackage('{"mozel":{"stableFeed":"https://cdn.example/mac/stable/feed.json"}}'), 'https://cdn.example/mac/stable/feed.json');
  assert.equal(stableFeedFromPackage('{"mozel":{"stableFeed":"http://plain.example/feed.json"}}'), stableFeedUrl(), 'a plain-http feed in the package is not used');
  assert.equal(stableFeedFromPackage('nonsense'), stableFeedUrl());
  assert.equal(isHttpsUrl('https://downloads.mozel.dev/mac/alpha/0123456789abcdef0123456789abcdef/feed.json'), true);
  assert.equal(isHttpsUrl('http://downloads.mozel.dev/feed.json'), false);
  assert.equal(isHttpsUrl('ftp://x/feed.json'), false);
  assert.equal(isHttpsUrl('feed.json'), false);
  assert.equal(isHttpsUrl('https://'), false);
  assert.equal(currentReleaseOf({ currentRelease: '0.2.0', releases: [] }), '0.2.0');
  assert.equal(currentReleaseOf({ url: 'x' }), null);
  assert.equal(currentReleaseOf('0.2.0'), null);
  assert.equal(currentReleaseOf({ currentRelease: 'x'.repeat(65) }), null);
});

const STABLE = 'https://downloads.mozel.dev/mac/stable/feed.json';
const ALPHA = 'https://downloads.mozel.dev/mac/alpha/0123456789abcdef0123456789abcdef/feed.json';

test('a profile without a kept alpha feed follows the stable feed', () => {
  assert.deepEqual(planFeed({ stableFeed: STABLE, alphaUntilStable: null, running: '0.2.0' }), { kind: 'feed', url: STABLE, source: 'stable', dropAlpha: false });
  assert.deepEqual(planFeed({ stableFeed: STABLE, alphaUntilStable: null, running: '0.2.0-alpha.2', stableLatest: '0.1.0' }), { kind: 'feed', url: STABLE, source: 'stable', dropAlpha: false });
});

test('an alpha profile stays on its alpha feed until the stable feed names a release at least as new, then moves and forgets it', () => {
  const alpha = { kind: 'feed', url: ALPHA, source: 'alpha', dropAlpha: false };
  const moved = { kind: 'feed', url: STABLE, source: 'stable', dropAlpha: true };
  // The stable feed not read yet, or unreachable before the first stable release: the alpha feed goes on.
  assert.deepEqual(planFeed({ stableFeed: STABLE, alphaUntilStable: ALPHA, running: '0.2.0-alpha.2' }), alpha);
  assert.deepEqual(planFeed({ stableFeed: STABLE, alphaUntilStable: ALPHA, running: '0.2.0-alpha.2', stableLatest: null }), alpha);
  // An older stable is not yet: the alpha feed goes on.
  assert.deepEqual(planFeed({ stableFeed: STABLE, alphaUntilStable: ALPHA, running: '0.2.0-alpha.2', stableLatest: '0.1.9' }), alpha);
  assert.deepEqual(planFeed({ stableFeed: STABLE, alphaUntilStable: ALPHA, running: '0.2.1-alpha.1', stableLatest: '0.2.0' }), alpha);
  // The stable of its own number is newer by SemVer: the user on 0.2.0-alpha.2 moves to 0.2.0.
  assert.deepEqual(planFeed({ stableFeed: STABLE, alphaUntilStable: ALPHA, running: '0.2.0-alpha.2', stableLatest: '0.2.0' }), moved);
  assert.deepEqual(planFeed({ stableFeed: STABLE, alphaUntilStable: ALPHA, running: '0.2.0-alpha.2', stableLatest: '0.2.3' }), moved);
  // A release build has no use for an alpha feed (it came through the stable update); an address that is not https is dropped.
  assert.deepEqual(planFeed({ stableFeed: STABLE, alphaUntilStable: ALPHA, running: '0.2.0' }), moved);
  assert.deepEqual(planFeed({ stableFeed: STABLE, alphaUntilStable: 'http://downloads.mozel.dev/mac/alpha/x/feed.json', running: '0.2.0-alpha.2' }), moved);
  // What the stable feed names but is not a version moves nothing.
  assert.deepEqual(planFeed({ stableFeed: STABLE, alphaUntilStable: ALPHA, running: '0.2.0-alpha.2', stableLatest: 'next' }), alpha);
});

test('a developer’s MOZEL_UPDATE_FEED wins over every other feed, https only', () => {
  const dev = 'https://downloads.mozel.dev/mac/alpha/fedcba9876543210fedcba9876543210/feed.json';
  assert.deepEqual(planFeed({ override: dev, stableFeed: STABLE, alphaUntilStable: null, running: '0.2.0' }), { kind: 'feed', url: dev, source: 'override', dropAlpha: false });
  assert.deepEqual(planFeed({ override: ` ${dev} `, stableFeed: STABLE, alphaUntilStable: ALPHA, running: '0.2.0-alpha.2', stableLatest: '0.2.0' }), { kind: 'feed', url: dev, source: 'override', dropAlpha: false });
  assert.deepEqual(planFeed({ override: 'http://downloads.mozel.dev/mac/alpha/x/feed.json', stableFeed: STABLE, alphaUntilStable: null, running: '0.2.0' }), { kind: 'refused', message: 'MOZEL_UPDATE_FEED must be an https address' });
  assert.deepEqual(planFeed({ override: 'feed.json', stableFeed: STABLE, alphaUntilStable: null, running: '0.2.0' }).kind, 'refused');
  // Empty is none.
  assert.deepEqual(planFeed({ override: '  ', stableFeed: STABLE, alphaUntilStable: null, running: '0.2.0' }), { kind: 'feed', url: STABLE, source: 'stable', dropAlpha: false });
});

test('SemVer’s order: a pre-release before its release, alpha numbers as numbers', () => {
  assert.equal(semverCompare('0.2.0', '0.2.0-alpha.2'), 1);
  assert.equal(semverCompare('0.2.0-alpha.2', '0.2.0'), -1);
  assert.equal(semverCompare('0.2.0-alpha.9', '0.2.0-alpha.10'), -1);
  assert.equal(semverCompare('0.2.0', '0.2.0'), 0);
  assert.equal(semverCompare('0.1.9', '0.2.0-alpha.1'), -1);
  assert.equal(semverCompare('0.10.0', '0.9.9'), 1);
  assert.equal(semverCompare('0.2.0-alpha', '0.2.0-alpha.1'), -1);
  assert.equal(semverCompare('0.2.0-1', '0.2.0-alpha'), -1);
  assert.equal(semverCompare('next', '0.2.0'), null);
});

test('on the stable feed a pre-release tells Squirrel a version just below its release, so the stable of its number is taken', () => {
  assert.equal(squirrelVersionForStable('0.2.0'), '0.2.0');
  assert.equal(squirrelVersionForStable('0.2.0-alpha.2'), '0.1.999999');
  assert.equal(squirrelVersionForStable('0.2.1-alpha.1'), '0.2.0.999999');
  assert.equal(squirrelVersionForStable('1.0.0-alpha.1'), '0.999999.999999');
  assert.equal(squirrelVersionForStable('0.0.0-alpha.1'), '0');
  assert.equal(squirrelVersionForStable('stand-in'), 'stand-in');
  // Against stable releases Squirrel's order now agrees with SemVer's: the user on 0.2.0-alpha.2 gets 0.2.0 and later,
  // never an older stable (a rollback of the feed).
  for (const [running, latest, takes] of [
    ['0.2.0-alpha.2', '0.2.0', true],
    ['0.2.0-alpha.2', '0.2.1', true],
    ['0.2.0-alpha.2', '0.1.9', false],
    ['0.2.0-alpha.2', '0.1.10', false],
    ['0.2.1-alpha.4', '0.2.1', true],
    ['0.2.1-alpha.4', '0.2.0', false],
    ['0.2.1-alpha.4', '0.2.0.1', false],
    ['1.0.0-alpha.1', '0.9.12', false],
    ['1.0.0-alpha.1', '1.0.0', true],
  ] as const) {
    assert.equal(squirrelWouldUpdate(squirrelVersionForStable(running), latest), takes, `${running} → ${latest}`);
    assert.equal(semverCompare(latest, running) === 1, takes, `SemVer ${running} → ${latest}`);
  }
});

test('Squirrel’s order: numbers as numbers, a prefix first, so an alpha counts as newer than the stable of its number', () => {
  assert.equal(squirrelCompare('0.2.9', '0.2.10'), -1);
  assert.equal(squirrelCompare('0.2.10', '0.2.9'), 1);
  assert.equal(squirrelCompare('0.2.1', '0.2.1'), 0);
  assert.equal(squirrelCompare('0.2.1-alpha.3', '0.2.1-alpha.4'), -1);
  assert.equal(squirrelCompare('0.2.1-alpha.9', '0.2.1-alpha.10'), -1);
  assert.equal(squirrelCompare('0.2.0-alpha.5', '0.2.1-alpha.1'), -1);
  // The prefix rule: "0.2.1" stands before "0.2.1-alpha.3", so Squirrel would not move an alpha to that stable.
  assert.equal(squirrelCompare('0.2.1', '0.2.1-alpha.3'), -1);
  assert.equal(squirrelCompare('0.2.1-alpha.3', '0.2.1'), 1);
  assert.equal(squirrelWouldUpdate('0.2.0', '0.2.1'), true);
  assert.equal(squirrelWouldUpdate('0.2.1', '0.2.1'), false);
  assert.equal(squirrelWouldUpdate('0.2.1-alpha.3', '0.2.1-alpha.4'), true);
  assert.equal(squirrelWouldUpdate('0.2.1-alpha.3', '0.2.1'), false);
  assert.equal(squirrelWouldUpdate('0.2.1-alpha.3', '0.2.2'), true);
  assert.equal(squirrelWouldUpdate('0.2.1', '0.2.1-alpha.3'), true, 'a stable build offered an alpha of the next number takes it');
  assert.equal(isPreRelease('0.2.1-alpha.3'), true);
  assert.equal(isPreRelease('0.2.1'), false);
});

test('the status line names each phase, the version on its way, and the stable an alpha cannot reach by itself', () => {
  assert.equal(updateStatusText({ phase: 'off' }, '0.2.1'), 'Automatic checks are off');
  assert.equal(updateStatusText({ phase: 'unavailable', reason: 'Updates work in the packaged, signed app only' }, '0.2.1'), 'Updates work in the packaged, signed app only');
  assert.equal(updateStatusText({ phase: 'idle', checkedAt: null, latest: null }, '0.2.1'), 'Waiting for the first check');
  assert.match(updateStatusText({ phase: 'idle', checkedAt: Date.now(), latest: null }, '0.2.1'), /^Up to date · checked /);
  assert.equal(updateStatusText({ phase: 'idle', checkedAt: Date.now(), latest: '0.2.1' }, '0.2.1-alpha.3'), 'Mozel 0.2.1 is out, but this build (0.2.1-alpha.3) cannot move to it by itself: download it from mozel.dev');
  assert.equal(updateStatusText({ phase: 'checking' }, '0.2.1'), 'Checking…');
  assert.equal(updateStatusText({ phase: 'downloading', version: '0.2.2' }, '0.2.1'), 'Downloading Mozel 0.2.2…');
  assert.equal(updateStatusText({ phase: 'downloading', version: null }, '0.2.1'), 'Downloading…');
  assert.equal(updateStatusText({ phase: 'ready', version: '0.2.2' }, '0.2.1'), 'Mozel 0.2.2 is downloaded · restart to update');
  assert.equal(updateStatusText({ phase: 'error', message: 'MOZEL_UPDATE_FEED must be an https address' }, '0.2.1'), 'Error: MOZEL_UPDATE_FEED must be an https address');
});
