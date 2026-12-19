// The updates' shared rules (src/shared/updates.ts): the feed a run follows (the build's stable feed or a developer's
// override), and Squirrel.Mac's own order of version strings (NSNumericSearch), which decides what it fetches.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { currentReleaseOf, DEFAULT_PUBLIC_BASE, isHttpsUrl, planFeed, semverCompare, squirrelCompare, squirrelVersionForStable, squirrelWouldUpdate, stableFeedFromPackage, stableFeedUrl, updateStatusText } from '../src/shared/updates.ts';

test('the stable feed comes from the build; https only', () => {
  assert.equal(stableFeedUrl(), 'https://downloads.mozel.dev/mac/stable/feed.json');
  assert.equal(stableFeedUrl('https://cdn.example/'), 'https://cdn.example/mac/stable/feed.json');
  assert.equal(DEFAULT_PUBLIC_BASE, 'https://downloads.mozel.dev');
  assert.equal(stableFeedFromPackage(null), stableFeedUrl());
  assert.equal(stableFeedFromPackage('{"mozel":{"stableFeed":"https://cdn.example/mac/stable/feed.json"}}'), 'https://cdn.example/mac/stable/feed.json');
  assert.equal(stableFeedFromPackage('{"mozel":{"stableFeed":"http://plain.example/feed.json"}}'), stableFeedUrl(), 'a plain-http feed in the package is not used');
  assert.equal(stableFeedFromPackage('nonsense'), stableFeedUrl());
  assert.equal(isHttpsUrl('https://downloads.mozel.dev/mac/stable/feed.json'), true);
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

test('a run follows the stable feed', () => {
  assert.deepEqual(planFeed({ stableFeed: STABLE }), { kind: 'feed', url: STABLE, source: 'stable' });
});

test('a developer’s MOZEL_UPDATE_FEED wins over the stable feed, https only', () => {
  const dev = 'https://updates.example/mac/test/feed.json';
  assert.deepEqual(planFeed({ override: dev, stableFeed: STABLE }), { kind: 'feed', url: dev, source: 'override' });
  assert.deepEqual(planFeed({ override: ` ${dev} `, stableFeed: STABLE }), { kind: 'feed', url: dev, source: 'override' });
  assert.deepEqual(planFeed({ override: 'http://updates.example/mac/test/feed.json', stableFeed: STABLE }), { kind: 'refused', message: 'MOZEL_UPDATE_FEED must be an https address' });
  assert.deepEqual(planFeed({ override: 'feed.json', stableFeed: STABLE }).kind, 'refused');
  assert.deepEqual(planFeed({ override: '  ', stableFeed: STABLE }), { kind: 'feed', url: STABLE, source: 'stable' });
});

test('SemVer’s order: a pre-release before its release, its numbers as numbers', () => {
  assert.equal(semverCompare('0.2.0', '0.2.0-rc.2'), 1);
  assert.equal(semverCompare('0.2.0-rc.2', '0.2.0'), -1);
  assert.equal(semverCompare('0.2.0-rc.9', '0.2.0-rc.10'), -1);
  assert.equal(semverCompare('0.2.0', '0.2.0'), 0);
  assert.equal(semverCompare('0.1.9', '0.2.0-rc.1'), -1);
  assert.equal(semverCompare('0.10.0', '0.9.9'), 1);
  assert.equal(semverCompare('0.2.0-rc', '0.2.0-rc.1'), -1);
  assert.equal(semverCompare('0.2.0-1', '0.2.0-rc'), -1);
  assert.equal(semverCompare('next', '0.2.0'), null);
});

test('on the stable feed a pre-release tells Squirrel a version just below its release, so the stable of its number is taken', () => {
  assert.equal(squirrelVersionForStable('0.2.0'), '0.2.0');
  assert.equal(squirrelVersionForStable('0.2.0-rc.2'), '0.1.999999');
  assert.equal(squirrelVersionForStable('0.2.1-rc.1'), '0.2.0.999999');
  assert.equal(squirrelVersionForStable('1.0.0-rc.1'), '0.999999.999999');
  assert.equal(squirrelVersionForStable('0.0.0-rc.1'), '0');
  assert.equal(squirrelVersionForStable('stand-in'), 'stand-in');
  // Against stable releases Squirrel's order agrees with SemVer's: a user on 0.2.0-rc.2 gets 0.2.0 and later, never an
  // older stable (a rollback of the feed).
  for (const [running, latest, takes] of [
    ['0.2.0-rc.2', '0.2.0', true],
    ['0.2.0-rc.2', '0.2.1', true],
    ['0.2.0-rc.2', '0.1.9', false],
    ['0.2.0-rc.2', '0.1.10', false],
    ['0.2.1-rc.4', '0.2.1', true],
    ['0.2.1-rc.4', '0.2.0', false],
    ['0.2.1-rc.4', '0.2.0.1', false],
    ['1.0.0-rc.1', '0.9.12', false],
    ['1.0.0-rc.1', '1.0.0', true],
  ] as const) {
    assert.equal(squirrelWouldUpdate(squirrelVersionForStable(running), latest), takes, `${running} → ${latest}`);
    assert.equal(semverCompare(latest, running) === 1, takes, `SemVer ${running} → ${latest}`);
  }
});

test('Squirrel’s order: numbers as numbers, a prefix first, so a pre-release counts as newer than the stable of its number', () => {
  assert.equal(squirrelCompare('0.2.9', '0.2.10'), -1);
  assert.equal(squirrelCompare('0.2.10', '0.2.9'), 1);
  assert.equal(squirrelCompare('0.2.1', '0.2.1'), 0);
  assert.equal(squirrelCompare('0.2.1-rc.3', '0.2.1-rc.4'), -1);
  assert.equal(squirrelCompare('0.2.1-rc.9', '0.2.1-rc.10'), -1);
  assert.equal(squirrelCompare('0.2.0-rc.5', '0.2.1-rc.1'), -1);
  // The prefix rule: "0.2.1" stands before "0.2.1-rc.3", so Squirrel would not move a pre-release to that stable.
  assert.equal(squirrelCompare('0.2.1', '0.2.1-rc.3'), -1);
  assert.equal(squirrelCompare('0.2.1-rc.3', '0.2.1'), 1);
  assert.equal(squirrelWouldUpdate('0.2.0', '0.2.1'), true);
  assert.equal(squirrelWouldUpdate('0.2.1', '0.2.1'), false);
  assert.equal(squirrelWouldUpdate('0.2.1-rc.3', '0.2.1-rc.4'), true);
  assert.equal(squirrelWouldUpdate('0.2.1-rc.3', '0.2.1'), false);
  assert.equal(squirrelWouldUpdate('0.2.1-rc.3', '0.2.2'), true);
  assert.equal(squirrelWouldUpdate('0.2.1', '0.2.1-rc.3'), true, 'a stable build offered a pre-release of the next number takes it');
});

test('the status line names each phase, the version on its way, and the stable a pre-release cannot reach by itself', () => {
  assert.equal(updateStatusText({ phase: 'off' }, '0.2.1'), 'Automatic checks are off');
  assert.equal(updateStatusText({ phase: 'unavailable', reason: 'Updates work in the packaged, signed app only' }, '0.2.1'), 'Updates work in the packaged, signed app only');
  assert.equal(updateStatusText({ phase: 'idle', checkedAt: null, latest: null }, '0.2.1'), 'Waiting for the first check');
  assert.match(updateStatusText({ phase: 'idle', checkedAt: Date.now(), latest: null }, '0.2.1'), /^Up to date · checked /);
  assert.equal(updateStatusText({ phase: 'idle', checkedAt: Date.now(), latest: '0.2.1' }, '0.2.1-rc.3'), 'Mozel 0.2.1 is out, but this build (0.2.1-rc.3) cannot move to it by itself: download it from mozel.dev');
  assert.equal(updateStatusText({ phase: 'checking' }, '0.2.1'), 'Checking…');
  assert.equal(updateStatusText({ phase: 'downloading', version: '0.2.2' }, '0.2.1'), 'Downloading Mozel 0.2.2…');
  assert.equal(updateStatusText({ phase: 'downloading', version: null }, '0.2.1'), 'Downloading…');
  assert.equal(updateStatusText({ phase: 'ready', version: '0.2.2' }, '0.2.1'), 'Mozel 0.2.2 is downloaded · restart to update');
  assert.equal(updateStatusText({ phase: 'error', message: 'MOZEL_UPDATE_FEED must be an https address' }, '0.2.1'), 'Error: MOZEL_UPDATE_FEED must be an https address');
});
