import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flattenChromeBookmarks } from '../src/main/bookmarks.ts';

test('flattenChromeBookmarks takes the bar first, flattens folders, keeps http(s), dedupes', () => {
  const raw = {
    roots: {
      bookmark_bar: {
        type: 'folder',
        children: [
          { type: 'url', name: 'MDN', url: 'https://developer.mozilla.org/' },
          {
            type: 'folder',
            name: 'Dev',
            children: [
              { type: 'url', name: 'GitHub', url: 'https://github.com/' },
              { type: 'url', name: 'js', url: 'javascript:alert(1)' },
              { type: 'folder', name: 'Tools', children: [{ type: 'url', name: 'npm', url: 'https://www.npmjs.com/' }] },
            ],
          },
          { type: 'url', name: 'dup', url: 'https://github.com/' },
        ],
      },
      other: { type: 'folder', children: [{ type: 'url', name: 'Example', url: 'http://example.com/' }] },
      synced: { type: 'folder', children: [] },
    },
  };
  assert.deepEqual(flattenChromeBookmarks(raw), [
    { url: 'https://developer.mozilla.org/', title: 'MDN', folder: null },
    { url: 'https://github.com/', title: 'GitHub', folder: 'Dev' },
    { url: 'https://www.npmjs.com/', title: 'npm', folder: 'Dev/Tools' },
    { url: 'http://example.com/', title: 'Example', folder: 'Other bookmarks' },
  ]);
  assert.deepEqual(flattenChromeBookmarks(raw, 1).length, 1);
  assert.deepEqual(flattenChromeBookmarks(null), []);
  assert.deepEqual(flattenChromeBookmarks({ roots: 'x' }), []);
});

test('a folder an importer made around what it brought is not kept: Arc’s "Imported from Chrome / Bookmarks bar" comes as Chrome had it', () => {
  const url = (name: string) => ({ type: 'url', name, url: `https://${name.toLowerCase()}.example/` });
  const raw = {
    roots: {
      bookmark_bar: {
        type: 'folder',
        name: 'Bookmarks bar',
        children: [
          {
            type: 'folder',
            name: 'Imported from Chrome',
            children: [
              { type: 'folder', name: 'Bookmarks bar', children: [url('A'), { type: 'folder', name: 'Work', children: [url('B')] }] },
              { type: 'folder', name: 'Other bookmarks', children: [url('C')] },
            ],
          },
          // A user folder deeper down that happens to have that name stays.
          { type: 'folder', name: 'Trips', children: [{ type: 'folder', name: 'Imported', children: [url('F')] }] },
        ],
      },
      // The root's own name does not become a folder ("Other bookmarks/Other bookmarks"); Chrome's Japanese import wrapper too.
      other: { type: 'folder', name: 'Other bookmarks', children: [url('D'), { type: 'folder', name: 'Safari からインポート', children: [{ type: 'folder', name: 'ブックマーク バー', children: [url('E')] }] }] },
      synced: { type: 'folder', name: 'Mobile bookmarks', children: [] },
    },
  };
  assert.deepEqual(
    flattenChromeBookmarks(raw).map((one) => [one.title, one.folder]),
    [
      ['A', null],
      ['B', 'Work'],
      ['C', 'Other bookmarks'],
      ['F', 'Trips/Imported'],
      ['D', 'Other bookmarks'],
      ['E', null],
    ],
  );
});
