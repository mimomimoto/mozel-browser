import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFolder, elidePath, itemTitle, markdownLink } from '../src/shared/items.ts';
import type { BoardItem, WebItem } from '../src/shared/ipc.ts';

const web = (over: Partial<WebItem>): WebItem => ({
  kind: 'web', id: 'w', url: 'https://example.com/x', title: 'Example', favicon: null, pinned: false, loading: false, canGoBack: false, canGoForward: false,
  crashed: false, error: null, audible: false, muted: false, video: false, pip: false, zoom: 100, asleep: false, poppedOut: false, customTitle: null, pinnedUrl: null, favoriteId: null, bookmarkId: null, agent: null, ...over,
});

const board = (over: Partial<BoardItem>): BoardItem => ({ kind: 'board', id: 'b', path: '/Users/mina/Library/Application Support/Mozel/notes/2026-11-25 0930.board', title: '2026-11-25 0930', pinned: false, ...over });

test('a board says the folder its file is in, as the system writes it; nothing for other tabs', () => {
  assert.equal(boardFolder(board({})), '/Users/mina/Library/Application Support/Mozel/notes');
  assert.equal(boardFolder(board({ path: 'C:\\work\\plan.board' })), 'C:\\work');
  // A file at the root of a disk has no folder to name.
  assert.equal(boardFolder(board({ path: '/plan.board' })), null);
  assert.equal(boardFolder(web({})), null);
});

test('a path too long for its place loses folders from its middle, those nearest the file last', () => {
  const upTo = (n: number) => (candidate: string) => candidate.length <= n;
  const path = 'atlas-web/src/components/navigation/Header.tsx';
  assert.equal(elidePath(path, upTo(60)), path);
  assert.equal(elidePath(path, upTo(44)), 'atlas-web/…/components/navigation/Header.tsx');
  assert.equal(elidePath(path, upTo(43)), 'atlas-web/…/navigation/Header.tsx');
  assert.equal(elidePath(path, upTo(33)), 'atlas-web/…/navigation/Header.tsx');
  assert.equal(elidePath(path, upTo(32)), 'atlas-web/…/Header.tsx');
  assert.equal(elidePath(path, upTo(21)), '…/Header.tsx');
  assert.equal(elidePath(path, upTo(11)), 'Header.tsx');
  // Not even the name fits: it is given whole, and the place cuts it.
  assert.equal(elidePath(path, upTo(4)), 'Header.tsx');
  // Nothing between the folder and the file, and a folder alone.
  assert.equal(elidePath('atlas-web/README.md', upTo(12)), '…/README.md');
  assert.equal(elidePath('atlas-web', upTo(3)), 'atlas-web');
  // What is asked is asked longest first, and no more than needed.
  const asked: string[] = [];
  elidePath('a/b/c/d.ts', (candidate) => (asked.push(candidate), candidate.length <= 8));
  assert.deepEqual(asked, ['a/b/c/d.ts', 'a/…/c/d.ts', 'a/…/d.ts']);
});

test('itemTitle prefers the custom name, then the page title, then the host', () => {
  assert.equal(itemTitle(web({})), 'Example');
  assert.equal(itemTitle(web({ customTitle: 'Mine' })), 'Mine');
  assert.equal(itemTitle(web({ title: '' })), 'example.com');
  assert.equal(itemTitle(web({ title: '', url: '' })), 'New Tab');
});

test('markdownLink escapes brackets and falls back to the host', () => {
  assert.equal(markdownLink('Docs [v2]', 'https://d.example/'), '[Docs \\[v2\\]](https://d.example/)');
  assert.equal(markdownLink('', 'https://d.example/path'), '[d.example](https://d.example/path)');
});
