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

test('a site let through under a host above it says so, and can be blocked again', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-blocker-'));
  const blocker = new Blocker({ file: path.join(dir, 'blocker.json'), pageHostFor: () => 'www.news.example' });
  const blocks = () => blocker.shouldBlock('https://www.google-analytics.com/collect', 'xhr', 1);
  await blocker.setAllowed('news.example', true);
  await blocker.setAllowed('other.example', true);
  assert.equal(blocks(), false);
  assert.equal(blocker.isAllowed('www.news.example'), true, 'what the site menu says is what the requests meet');
  await blocker.setAllowed('www.news.example', false);
  assert.equal(blocks(), true);
  assert.equal(blocker.isAllowed('www.news.example'), false);
  assert.deepEqual(blocker.status().allowed, ['other.example']);
});

test('what else its file holds is written back as it was', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-blocker-'));
  const file = path.join(dir, 'blocker.json');
  await writeFile(file, JSON.stringify({ version: 1, another: ['kept'], allowed: [] }));
  const blocker = new Blocker({ file, pageHostFor: () => 'news.example' });
  await blocker.load();
  assert.equal(blocker.shouldBlock('https://www.google-analytics.com/collect', 'xhr', 1), true);
  assert.deepEqual(Object.keys(blocker.status()).sort(), ['allowed', 'blockedTotal', 'builtin', 'enabled']);
  await blocker.setAllowed('news.example', true);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { version: 1, another: ['kept'], allowed: ['news.example'] });
});
