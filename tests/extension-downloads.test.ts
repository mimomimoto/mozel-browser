// chrome.downloads for extensions (src/shared/extension-downloads.ts): what may be fetched and where to, how the list is
// searched, and what a change says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downloadAsk, downloadDelta, downloadName, searchDownloads, type ChromeDownload } from '../src/shared/extension-downloads.ts';

const ID = 'abcdefghijklmnopabcdefghijklmnop';
const one = (id: number, over: Partial<ChromeDownload> = {}): ChromeDownload => ({
  id,
  url: `https://example.com/${id}.txt`,
  finalUrl: `https://cdn.example.com/${id}.txt`,
  referrer: '',
  filename: `/downloads/${id}.txt`,
  incognito: false,
  danger: 'safe',
  mime: 'text/plain',
  startTime: `2026-12-24T0${id}:00:00.000Z`,
  state: 'complete',
  paused: false,
  canResume: false,
  bytesReceived: id * 10,
  totalBytes: id * 10,
  fileSize: id * 10,
  exists: true,
  ...over,
});

test('a file goes below the downloads folder, under a name every system takes', () => {
  for (const good of ['log.txt', 'probe/2026/log.txt', 'a b.txt', '日報.txt', 'x.tar.gz']) assert.equal(downloadName(good), good);
  for (const bad of ['', '/etc/hosts', '../x', 'a/../b', 'a//b', 'a/', '.hidden', 'a/.ssh/x', '~/x', 'a\\b', 'a:b', 'x?', 'a\nb', 'x.', 'x ', 'a'.repeat(201)]) assert.equal(downloadName(bad), null, JSON.stringify(bad));
});

test('what an extension may fetch: the web, its own data and blobs, nothing of this computer', () => {
  assert.deepEqual(downloadAsk({ url: 'https://example.com/a' }, ID), { url: 'https://example.com/a', filename: null, saveAs: false, overwrite: false, headers: {} });
  assert.equal(downloadAsk({ url: 'data:text/plain,x', filename: 'x.txt', saveAs: true }, ID).saveAs, true);
  // Its own blob, and one its script made in a page of a site: that one is the site's.
  for (const url of [`blob:chrome-extension://${ID}/1`, 'blob:https://example.com/1', 'blob:http://site.localhost:8080/1']) assert.equal(downloadAsk({ url }, ID).url, url);
  for (const url of ['file:///etc/hosts', 'blob:file:///1', 'blob:chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba/1', 'chrome-extension://x/y', 'javascript:1', 'mozel://app/', 'not an address', undefined]) assert.throws(() => downloadAsk({ url }, ID), /Invalid URL/, String(url));
  assert.throws(() => downloadAsk({ url: 'https://example.com/', filename: '../x' }, ID), /Invalid filename/);
  assert.throws(() => downloadAsk({ url: 'https://example.com/', filename: 7 }, ID), /Invalid filename/);
  assert.throws(() => downloadAsk({ url: 'https://example.com/', method: 'POST' }, ID), /GET only/);
  assert.deepEqual(
    [undefined, 'uniquify', 'overwrite', 'prompt'].map((conflictAction) => downloadAsk({ url: 'https://example.com/', conflictAction }, ID)).map((ask) => [ask.overwrite, ask.saveAs]),
    [[false, false], [false, false], [true, false], [false, true]],
  );
});

test('headers a script may not set are refused, others go along', () => {
  assert.deepEqual(downloadAsk({ url: 'https://example.com/', headers: [{ name: 'X-Token', value: 'a' }, { name: 'Authorization', value: 'b' }] }, ID).headers, { 'X-Token': 'a', Authorization: 'b' });
  for (const name of ['Cookie', 'host', 'Origin', 'User-Agent', 'Sec-Fetch-Site', 'Proxy-Authorization', 'a b', '']) assert.throws(() => downloadAsk({ url: 'https://example.com/', headers: [{ name, value: 'x' }] }, ID), /Unsafe/, name);
  assert.throws(() => downloadAsk({ url: 'https://example.com/', headers: [{ name: 'X-A', value: 'a\r\nCookie: x' }] }, ID), /Unsafe/);
});

test('the list is searched as Chrome searches it', () => {
  const all = [one(1), one(2, { state: 'in_progress' }), one(3, { mime: 'image/png', filename: '/downloads/Picture.png' }), one(4, { endTime: '2026-12-24T04:01:00.000Z' })];
  const ids = (query: unknown): number[] => searchDownloads(all, query).map((found) => found.id);
  assert.deepEqual(ids({}), [1, 2, 3, 4]);
  assert.deepEqual(ids(undefined), [1, 2, 3, 4]);
  assert.deepEqual(ids({ id: 3 }), [3]);
  assert.deepEqual(ids({ state: 'in_progress' }), [2]);
  assert.deepEqual(ids({ query: ['picture'] }), [3]);
  assert.deepEqual(ids({ query: ['downloads', '-picture'] }), [1, 2, 4]);
  assert.deepEqual(ids({ filenameRegex: '\\.txt$' }), [1, 2, 4]);
  assert.deepEqual(ids({ startedAfter: '2026-12-24T02:30:00.000Z' }), [3, 4]);
  assert.deepEqual(ids({ endedAfter: String(Date.parse('2026-12-24T04:00:00.000Z')) }), [4]);
  assert.deepEqual(ids({ totalBytesGreater: 15, totalBytesLess: 35 }), [2, 3]);
  assert.deepEqual(ids({ orderBy: ['-startTime'], limit: 2 }), [4, 3]);
  assert.throws(() => ids({ urlRegex: '(' }), /Invalid query/);
});

test('a change says each value before and after, and nothing of how far it has come', () => {
  const before = one(1, { state: 'in_progress', bytesReceived: 1 });
  assert.equal(downloadDelta(before, { ...before, bytesReceived: 5 }), null);
  assert.deepEqual(downloadDelta(before, { ...before, state: 'complete', endTime: '2026-12-24T01:01:00.000Z' }), { id: 1, state: { previous: 'in_progress', current: 'complete' }, endTime: { current: '2026-12-24T01:01:00.000Z' } });
});
