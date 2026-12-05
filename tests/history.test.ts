// The history store (src/main/history.ts): what it keeps, and how much of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HistoryStore } from '../src/main/history.ts';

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
  assert.equal(history.size(), 2);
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
