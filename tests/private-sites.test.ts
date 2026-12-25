// What a site's menu decides in a private space (main/private-sites.ts): there only, over the choice made outside, gone
// with the space, and never in a file (main/blocker.ts writes the ones made outside).

import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Blocker } from '../src/main/blocker.ts';
import { PrivateSites } from '../src/main/private-sites.ts';

test('a choice of a private space holds there only, over the one made outside, and goes with the space', () => {
  const sites = new PrivateSites();
  assert.equal(sites.chosen('hidden', 'dark', 'news.example'), null);
  sites.choose('hidden', 'dark', 'news.example', true);
  assert.equal(sites.chosen('hidden', 'dark', 'news.example'), true);
  // A no is a choice too: it takes away, there, what was chosen outside.
  sites.choose('hidden', 'dark', 'other.example', false);
  assert.equal(sites.chosen('hidden', 'dark', 'other.example'), false);
  assert.equal(sites.chosen('hidden', 'trackers', 'news.example'), null);
  assert.equal(sites.chosen('another', 'dark', 'news.example'), null);
  assert.equal(sites.chosen(null, 'dark', 'news.example'), null);
  // Trackers let through on a site are let through under it, as outside; a site's looks are its own.
  sites.choose('hidden', 'trackers', 'news.example', true);
  assert.equal(sites.chosen('hidden', 'trackers', 'www.news.example'), true);
  assert.equal(sites.chosen('hidden', 'dark', 'www.news.example'), null);
  sites.forget('hidden');
  assert.equal(sites.chosen('hidden', 'dark', 'news.example'), null);
});

test('trackers let through on a private page are let through there alone, and the file does not name the site', async () => {
  const file = path.join(await mkdtemp(path.join(os.tmpdir(), 'mozel-private-sites-')), 'blocker.json');
  const sites = new PrivateSites();
  // Two pages of one site: 1 in an ordinary space, 2 in the private one.
  const blocker = new Blocker({ file, pageHostFor: () => 'secret.example', allowedHere: (id, host) => sites.chosen(id === 2 ? 'hidden' : null, 'trackers', host) });
  const blocks = (id: number): boolean => blocker.shouldBlock('https://www.google-analytics.com/collect', 'xhr', id);
  assert.deepEqual([blocks(1), blocks(2)], [true, true]);
  sites.choose('hidden', 'trackers', 'secret.example', true);
  assert.deepEqual([blocks(1), blocks(2)], [true, false]);
  assert.deepEqual([blocker.isAllowed('secret.example', 1), blocker.isAllowed('secret.example', 2)], [false, true]);
  await blocker.setAllowed('secret.example', true);
  sites.choose('hidden', 'trackers', 'secret.example', false);
  assert.deepEqual([blocks(1), blocks(2)], [false, true]);
  await blocker.setAllowed('secret.example', false);
  assert.equal((await readFile(file, 'utf8')).includes('secret.example'), false);
});
