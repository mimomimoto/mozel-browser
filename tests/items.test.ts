import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFolder, itemTitle, markdownLink } from '../src/shared/items.ts';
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
