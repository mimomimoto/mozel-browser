// The first-run sheet's pure parts (shared/first-run.ts) and its record in the profile (main/first-run.ts): when it is
// shown (once; never after a Welcome that was ended; again after one that was quit half-way), and what it finds on this
// Mac (browsers in a home of the test's own, with what an import of each would bring).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { browserSays, bundleIdIn, firstRunShows, firstRunWanted, hostAppsFromList, hostOrder, parseSetupRecord, SETUP_COLOURS, welcomeWasEnded } from '../src/shared/first-run.ts';
import { SCHEME_PRESETS } from '../src/shared/scheme.ts';
import { countBookmarks, FirstRun } from '../src/main/first-run.ts';
import { countChromeHistory, readChromeHistory } from '../src/main/importers.ts';

test('a first start shows the sheet in a packaged app, from source only when asked, and never when told not to', () => {
  assert.equal(firstRunWanted(true, undefined), true);
  assert.equal(firstRunWanted(false, undefined), false, 'every other end-to-end suite starts a fresh profile from source');
  assert.equal(firstRunWanted(false, '1'), true);
  assert.equal(firstRunWanted(true, '0'), false);
  assert.equal(firstRunWanted(false, 'yes'), false);
});

test('a record read back from disk is taken only when it is one', () => {
  assert.deepEqual(parseSetupRecord({ shownAt: 5, endedAt: 9, ended: 'started' }), { shownAt: 5, endedAt: 9, ended: 'started' });
  assert.deepEqual(parseSetupRecord({ shownAt: 5, ended: 'what' }), { shownAt: 5, endedAt: null, ended: null });
  assert.equal(parseSetupRecord({ endedAt: 9 }), null);
  assert.equal(parseSetupRecord('shown'), null);
  assert.equal(parseSetupRecord(null), null);
});

test('a profile that ended the Welcome never sees the sheet; one that was quit in the middle of it does', () => {
  assert.equal(welcomeWasEnded({ shownAt: 5, endedAt: 9, ended: 'finished', reached: 'done' }), true);
  assert.equal(welcomeWasEnded({ shownAt: 5, endedAt: 9, ended: 'skipped', reached: 'look' }), true);
  assert.equal(welcomeWasEnded({ shownAt: 5, endedAt: null, ended: null, reached: null }), false, 'quit half-way');
  assert.equal(welcomeWasEnded({ ended: 'finished' }), false, 'not a record');
  assert.equal(firstRunShows(null, null), true, 'a new profile');
  assert.equal(firstRunShows(null, { shownAt: 5, ended: 'finished' }), false);
  assert.equal(firstRunShows(null, { shownAt: 5, ended: null }), true);
  assert.equal(firstRunShows({ shownAt: 7, ended: null }, null), false, 'shown once, whatever happened after');
  assert.equal(firstRunShows({ shownAt: 7, ended: 'later' }, { shownAt: 5, ended: null }), false);
});

test('a host app is known by its whole bundle id in its Info.plist', () => {
  const ids = ['com.t3tools.t3code', 'com.stablyai.orca'];
  assert.equal(bundleIdIn('<key>CFBundleIdentifier</key><string>com.t3tools.t3code</string>', ids), 'com.t3tools.t3code');
  assert.equal(bundleIdIn('<string>com.t3tools.t3code.helper</string>', ids), null, 'a helper of it is not the app');
  assert.equal(bundleIdIn('bplist00\u0000com.stablyai.orca\u0000', ids), 'com.stablyai.orca', 'a binary plist keeps its strings as bytes');
  assert.equal(bundleIdIn('<string>com.example.other</string>', ids), null);
});

test('the hosts a test names are the installed ones, and the installed stand before the rest', () => {
  assert.deepEqual(hostAppsFromList('t3, orca'), { t3: true, orca: true });
  assert.deepEqual(hostAppsFromList(''), { t3: false, orca: false });
  assert.deepEqual(hostAppsFromList('paseo'), { t3: false, orca: false });
  assert.deepEqual(hostOrder({ t3: false, orca: true }, new Set()), ['orca', 't3']);
  assert.deepEqual(hostOrder({ t3: true, orca: false }, new Set(['orca'])), ['orca', 't3']);
});

test('the sheet offers colours Settings has', () => {
  for (const id of SETUP_COLOURS) assert.ok(SCHEME_PRESETS.some((one) => one.id === id), id);
});

test('a found browser says what an import of it would bring, in counts', () => {
  const base = { browser: 'Google Chrome', bookmarks: true, history: true, extensions: 0, spaces: 0 };
  assert.equal(browserSays({ ...base, bookmarkCount: 412, historyCount: 9830 }), '412 bookmarks · 9,830 pages of history');
  assert.equal(browserSays({ ...base, bookmarkCount: 1, historyCount: 1 }), '1 bookmark · 1 page of history');
  assert.equal(browserSays({ ...base, browser: 'Arc', history: false, spaces: 3, bookmarkCount: 70, historyCount: 0 }), '3 spaces · 70 bookmarks');
});

test('the profile notes the sheet when it is shown, once; how it was closed is kept beside', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mozel-setup-unit-'));
  const first = new FirstRun({ dir, packaged: false, env: { MOZEL_ONBOARDING: '1' } });
  assert.deepEqual(await first.begin(), { show: true });
  const shown = JSON.parse(readFileSync(path.join(dir, 'setup.json'), 'utf8')) as { shownAt: number; ended: null };
  assert.ok(shown.shownAt > 0);
  assert.equal(shown.ended, null);
  assert.deepEqual(await first.begin(), { show: false }, 'a second window of the same run');
  await first.end(true);
  const ended = JSON.parse(readFileSync(path.join(dir, 'setup.json'), 'utf8')) as { shownAt: number; endedAt: number; ended: string };
  assert.equal(ended.shownAt, shown.shownAt);
  assert.ok(ended.endedAt >= ended.shownAt);
  assert.equal(ended.ended, 'started');
  assert.deepEqual(await new FirstRun({ dir, packaged: false, env: { MOZEL_ONBOARDING: '1' } }).begin(), { show: false });
  // A run from source that was not asked never writes the note.
  const quiet = mkdtempSync(path.join(os.tmpdir(), 'mozel-setup-unit-'));
  assert.deepEqual(await new FirstRun({ dir: quiet, packaged: false, env: {} }).begin(), { show: false });
  assert.throws(() => readFileSync(path.join(quiet, 'setup.json')));
  // A profile with an older Welcome record: ended, never the sheet (and nothing written); quit half-way, the sheet.
  const ended2 = mkdtempSync(path.join(os.tmpdir(), 'mozel-setup-unit-'));
  writeFileSync(path.join(ended2, 'welcome.json'), JSON.stringify({ shownAt: 1, endedAt: 2, ended: 'finished', reached: 'done' }));
  assert.deepEqual(await new FirstRun({ dir: ended2, packaged: true, env: {} }).begin(), { show: false });
  assert.throws(() => readFileSync(path.join(ended2, 'setup.json')));
  const halfway = mkdtempSync(path.join(os.tmpdir(), 'mozel-setup-unit-'));
  writeFileSync(path.join(halfway, 'welcome.json'), JSON.stringify({ shownAt: 1, endedAt: null, ended: null, reached: null }));
  assert.deepEqual(await new FirstRun({ dir: halfway, packaged: true, env: {} }).begin(), { show: true });
});

test('browsers are found in the home a test gives, with what an import of each brings; a file only by a browser it found', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'mozel-setup-home-'));
  const chrome = path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
  mkdirSync(chrome, { recursive: true });
  writeFileSync(
    path.join(chrome, 'Bookmarks'),
    JSON.stringify({ roots: { bookmark_bar: { type: 'folder', children: [{ type: 'url', name: 'A', url: 'https://a.example/' }, { type: 'url', name: 'B', url: 'https://b.example/' }, { type: 'url', name: 'Not web', url: 'chrome://settings' }] }, other: { type: 'folder', children: [] } } }),
  );
  const firstRun = new FirstRun({ dir: home, packaged: false, env: { MOZEL_TEST_BROWSERS_HOME: home, MOZEL_TEST_HOST_APPS: 'orca' } });
  if (process.platform === 'darwin') {
    assert.deepEqual(await firstRun.browsers(), [{ browser: 'Google Chrome', bookmarks: true, history: false, extensions: 0, bookmarkCount: 2, spaces: 0, historyCount: 0 }]);
    assert.equal(await firstRun.fileOf('Google Chrome', 'bookmarks'), path.join(chrome, 'Bookmarks'));
    // Arc's bookmarks are its sidebar, which lies beside its Chromium profiles: found with no "Bookmarks" file.
    const arc = path.join(home, 'Library', 'Application Support', 'Arc');
    mkdirSync(path.join(arc, 'User Data', 'Default'), { recursive: true });
    writeFileSync(path.join(arc, 'StorableSidebar.json'), '{}');
    assert.deepEqual((await firstRun.browsers()).map((one) => [one.browser, one.bookmarks]), [['Google Chrome', true], ['Arc', true]]);
    assert.equal(await firstRun.fileOf('Arc', 'bookmarks'), path.join(arc, 'StorableSidebar.json'));
  }
  assert.equal(await firstRun.fileOf('Google Chrome', 'history'), null);
  assert.equal(await firstRun.fileOf('../../etc', 'bookmarks'), null, 'a name it did not give is no browser');
  assert.deepEqual(await firstRun.hostApps(), { t3: false, orca: true });
  assert.deepEqual(await countBookmarks(path.join(home, 'nothing-here')), { bookmarks: 0, spaces: 0 });
});

test('the history count is the number of pages the import reads, with Chrome’s large times', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mozel-setup-history-'));
  const file = path.join(dir, 'History');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, last_visit_time INTEGER, hidden INTEGER DEFAULT 0)');
  const insert = db.prepare('INSERT INTO urls (url, title, visit_count, last_visit_time, hidden) VALUES (?, ?, ?, ?, ?)');
  for (let i = 0; i < 5; i += 1) insert.run(`https://example.net/${i}`, `Page ${i}`, 1, 13_440_312_190_580_000n + BigInt(i), 0);
  insert.run('HTTPS://EXAMPLE.ORG/', 'Loud', 1, 13_440_312_190_590_000n, 0);
  insert.run('chrome://settings', 'Settings', 1, 13_440_312_190_600_000n, 0);
  insert.run('https://hidden.example/', 'Hidden', 1, 13_440_312_190_610_000n, 1);
  db.close();
  assert.equal(await countChromeHistory(file), (await readChromeHistory(file)).length);
  assert.equal(await countChromeHistory(file), 6);
  // At most the import's own limit, counted among the newest rows as the import reads them.
  assert.equal(await countChromeHistory(file, 3), (await readChromeHistory(file, 3)).length);
  assert.equal(await countChromeHistory(path.join(dir, 'none')), 0);
});
