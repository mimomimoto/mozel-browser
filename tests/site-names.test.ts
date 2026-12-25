// The registrable site of a host (src/main/site-names.ts): the domains a cookie could be set for,
// shortest first; the first one Chromium takes is the site. Chromium's answers stand in as a table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteBy, siteCandidates } from '../src/main/site-names.ts';

test('the candidates of a host are its domains, shortest first; an address or a bare name has none', () => {
  assert.deepEqual(siteCandidates('us-east-2.signin.console.cloud.example'), ['cloud.example', 'console.cloud.example', 'signin.console.cloud.example', 'us-east-2.signin.console.cloud.example']);
  assert.deepEqual(siteCandidates('Example.COM.'), ['example.com']);
  assert.deepEqual(siteCandidates('localhost'), []);
  assert.deepEqual(siteCandidates('127.0.0.1'), []);
  assert.deepEqual(siteCandidates('[::1]'), []);
  assert.deepEqual(siteCandidates('a..b'), []);
});

test('the site is the shortest domain Chromium lets a cookie be set for; a public suffix is its own site', async () => {
  // What Chromium answered in a probe of Electron 45.5 (public suffixes, private ones included, are refused).
  const suffixes = new Set(['com', 'co.uk', 'github.io', 'io', 'uk']);
  const accepts = (_host: string, domain: string): Promise<boolean> => Promise.resolve(!suffixes.has(domain));
  assert.equal(await siteBy('us-east-2.signin.console.cloud.example', accepts), 'cloud.example');
  assert.equal(await siteBy('a.b.co.uk', accepts), 'b.co.uk');
  assert.equal(await siteBy('alice.github.io', accepts), 'alice.github.io');
  assert.equal(await siteBy('github.io', accepts), 'github.io');
  assert.equal(await siteBy('127.0.0.1', accepts), '127.0.0.1');
});
