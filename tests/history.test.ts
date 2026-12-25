// The history store (src/main/history.ts): what it keeps, and how much of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HistoryStore, visitedInPage } from '../src/main/history.ts';
import { SiteIcons } from '../src/main/site-icons.ts';

test('a page chooses its title and part of its address: neither grows the file without end', async () => {
  const file = path.join(await mkdtemp(path.join(os.tmpdir(), 'mozel-history-')), 'history.json');
  const history = new HistoryStore(file);
  history.visit('https://example.com/a', 'T'.repeat(5000));
  history.visit(`https://example.com/?q=${'x'.repeat(9000)}`, 'too long an address');
  history.visit('file:///etc/hosts', 'not a web page');
  history.visit('https://example.com/b');
  history.setTitle('https://example.com/b', 'B'.repeat(1000));
  assert.deepEqual(history.search('', 10).map((entry) => [entry.url, entry.title.length]).sort(), [['https://example.com/a', 300], ['https://example.com/b', 300]]);
  // What comes from another browser's history is held to the same.
  assert.equal(history.importEntries([
    { url: 'https://imported.example/', title: 'I'.repeat(400), lastVisit: 1, visits: 3 },
    { url: `https://imported.example/${'y'.repeat(9000)}`, title: 'long', lastVisit: 1, visits: 1 },
    { url: 'javascript:alert(1)', title: 'no', lastVisit: 1, visits: 1 },
  ]), 1);
  assert.equal(history.search('imported', 10)[0]?.title.length, 300);
  await history.flush();
  const saved = JSON.parse(await readFile(file, 'utf8')) as { entries: Array<{ url: string; title: string }> };
  assert.equal(saved.entries.length, 3);
  assert.ok(saved.entries.every((entry) => entry.title.length <= 300 && entry.url.length <= 8192));
});

test('a history file is read as data: entries of the right shape, web addresses only', async () => {
  const file = path.join(await mkdtemp(path.join(os.tmpdir(), 'mozel-history-')), 'history.json');
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      entries: [
        { url: 'https://kept.example/', title: 'Kept', lastVisit: 10, visits: 2 },
        { url: 'file:///Users/someone/secret.html', title: 'Local', lastVisit: 10, visits: 1 },
        { url: `https://kept.example/${'z'.repeat(9000)}`, title: 'Long', lastVisit: 10, visits: 1 },
        { url: 'https://kept.example/long-title', title: 'L'.repeat(900), lastVisit: 10, visits: 1 },
        { url: 'https://kept.example/odd', title: 7, lastVisit: 10, visits: 1 },
        'nonsense',
        null,
      ],
    }),
  );
  const history = new HistoryStore(file);
  await history.load();
  assert.deepEqual(history.search('', 10).map((entry) => [entry.url, entry.title.length]).sort(), [['https://kept.example/', 4], ['https://kept.example/long-title', 300]]);
});

test('an address changed without a load is a page visited when it is a new one in the tab, not when it is rewritten in place', () => {
  const at = (url: string, index: number) => ({ url: `https://site.example${url}`, index });
  const to = (url: string, index: number, under: string | null) => ({ ...at(url, index), under: under === null ? null : `https://site.example${under}` });
  // A video chosen, then another; back to the first.
  assert.equal(visitedInPage(at('/', 0), to('/watch?v=1', 1, '/')), true);
  assert.equal(visitedInPage(at('/watch?v=1', 1), to('/watch?v=2', 2, '/watch?v=1')), true);
  assert.equal(visitedInPage(at('/watch?v=2', 2), to('/watch?v=1', 1, '/')), true);
  // A map that writes where it stands into its address as it is moved.
  assert.equal(visitedInPage(at('/@35.1,139.7', 1), to('/@35.2,139.8', 1, '/')), false);
  // Chromium keeps fifty entries of a tab: a fifty-first stands at the same number, over the one before it.
  assert.equal(visitedInPage(at('/watch?v=50', 49), to('/watch?v=51', 49, '/watch?v=50')), true);
  assert.equal(visitedInPage(at('/watch?v=51', 49), to('/watch?v=51&t=9', 49, '/watch?v=50')), false);
  // A place within the page is the same page; a route kept in the fragment is a page.
  assert.equal(visitedInPage(at('/guide', 0), to('/guide#install', 1, '/guide')), false);
  assert.equal(visitedInPage(at('/app#/inbox', 0), to('/app#/sent', 1, '/app#/inbox')), true);
  assert.equal(visitedInPage(at('/a', 0), to('/a', 1, '/a')), false, 'the same address again');
});

test('a page seen once this morning stands in the list before the ones seen often months ago', async () => {
  const history = new HistoryStore(path.join(await mkdtemp(path.join(os.tmpdir(), 'mozel-history-')), 'history.json'));
  const now = Date.now();
  history.importEntries(Array.from({ length: 700 }, (_, i) => ({ url: `https://old.example/${i}`, title: `Old ${i}`, lastVisit: now - 60 * 86_400_000 + i * 1000, visits: 5 })));
  history.importEntries([{ url: 'https://today.example/once', title: 'Seen once', lastVisit: now - 3 * 3_600_000, visits: 1 }]);
  // The palette's few rows go by how often as well: there it is not among the first four hundred.
  assert.equal(history.search('', 400).some((entry) => entry.url === 'https://today.example/once'), false);
  const list = history.recent(400);
  assert.equal(list[0]?.url, 'https://today.example/once');
  assert.deepEqual([list.length, list[1]?.url], [400, 'https://old.example/699']);
  // A filter looks through all of them, and gives the newest it finds first.
  assert.deepEqual(history.recent(3, 'OLD 1').map((entry) => entry.title), ['Old 691', 'Old 681', 'Old 671']);
});

test('pages taken out of the history leave no name of their site behind among the icons', async () => {
  const history = new HistoryStore(path.join(await mkdtemp(path.join(os.tmpdir(), 'mozel-history-')), 'history.json'));
  const saved: Array<Record<string, string>> = [];
  const icons = new SiteIcons(null, (now) => saved.push(now));
  history.onForget(() => icons.keepOnly(history.addresses()));
  for (const url of ['https://www.shop.example/a', 'https://shop.example/b', 'https://clinic.example/', 'http://127.0.0.1:4000/']) {
    history.visit(url);
    icons.set(url, 'data:image/png;base64,AAAA');
  }
  history.remove('https://shop.example/b');
  assert.equal(saved.length, 0, 'another page of the shop is left');
  history.remove('https://clinic.example/');
  assert.deepEqual(Object.keys(saved.at(-1)!), ['shop.example', '127.0.0.1'], 'written at once');
  assert.equal(icons.of('https://clinic.example/'), undefined);
  history.clear();
  assert.deepEqual(saved.at(-1), {});
  await history.flush();
});

test('the pages visited last come newest first, and every change is heard (the History menu lists them)', async () => {
  const file = path.join(await mkdtemp(path.join(os.tmpdir(), 'mozel-history-')), 'history.json');
  const history = new HistoryStore(file);
  let heard = 0;
  history.onChange(() => (heard += 1));
  history.visit('https://a.example/', 'A');
  history.visit('https://b.example/', 'B');
  history.visit('https://c.example/', 'C');
  // A page seen again is the newest once more.
  history.visit('https://a.example/', 'A again');
  assert.deepEqual(history.recent(2).map((entry) => entry.title), ['A again', 'C']);
  assert.deepEqual(history.recent(10).map((entry) => entry.url), ['https://a.example/', 'https://c.example/', 'https://b.example/']);
  assert.equal(heard, 4);
  history.setTitle('https://b.example/', 'Bee');
  history.remove('https://c.example/');
  history.clearSince(0);
  assert.equal(heard, 7);
  assert.deepEqual(history.recent(10), []);
  await history.flush();
});
