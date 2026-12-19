import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { Blocker, sameSite } from '../src/main/blocker.ts';

test('sameSite groups hosts by registrable domain, including two-letter country suffixes', () => {
  assert.equal(sameSite('www.facebook.com', 'connect.facebook.net'), false);
  assert.equal(sameSite('news.bbc.co.uk', 'static.bbc.co.uk'), true);
  assert.equal(sameSite('a.example.com', 'b.example.com'), true);
  assert.equal(sameSite('example.com', 'example.org'), false);
});

test('Blocker cancels third-party tracker requests, never main frames, and honours allow-listed sites', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-blocker-'));
  const pages = new Map<number, string>([[1, 'news.example'], [2, 'www.google-analytics.com']]);
  const blocker = new Blocker({ file: path.join(dir, 'blocker.json'), pageHostFor: (id) => pages.get(id) ?? null });
  await blocker.load();
  assert.equal(blocker.shouldBlock('https://www.google-analytics.com/collect', 'xhr', 1), true);
  assert.equal(blocker.shouldBlock('https://cdn.news.example/app.js', 'script', 1), false);
  assert.equal(blocker.shouldBlock('https://doubleclick.net/', 'mainFrame', 1), false);
  // A first-party request is never blocked as a tracker.
  assert.equal(blocker.shouldBlock('https://www.google-analytics.com/collect', 'xhr', 2), false);
  assert.equal(blocker.blockedFor(1), 1);
  blocker.resetCount(1);
  assert.equal(blocker.blockedFor(1), 0);
  await blocker.setAllowed('news.example', true);
  assert.equal(blocker.shouldBlock('https://www.google-analytics.com/collect', 'xhr', 1), false);
  await blocker.setAllowed('news.example', false);
  blocker.setEnabled(false);
  assert.equal(blocker.shouldBlock('https://www.google-analytics.com/collect', 'xhr', 1), false);
});

test('a filter list imported by an earlier version blocks nothing any more, and stays in the file as it was', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-blocker-'));
  const file = path.join(dir, 'blocker.json');
  const imported = ['custom-tracker.example'];
  const lists = [{ name: 'custom.txt', rules: 1, importedAt: 1 }];
  await writeFile(file, JSON.stringify({ version: 1, imported, lists, allowed: [] }));
  const blocker = new Blocker({ file, pageHostFor: () => 'news.example' });
  await blocker.load();
  assert.equal(blocker.shouldBlock('https://pixel.custom-tracker.example/p.gif', 'image', 1), false);
  assert.equal(blocker.shouldBlock('https://www.google-analytics.com/collect', 'xhr', 1), true);
  assert.deepEqual(Object.keys(blocker.status()).sort(), ['allowed', 'blockedTotal', 'builtin', 'enabled']);
  // Changing the file (allowing a site) writes the lists back untouched.
  await blocker.setAllowed('news.example', true);
  const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(saved, { version: 1, imported, lists, allowed: ['news.example'] });
});
