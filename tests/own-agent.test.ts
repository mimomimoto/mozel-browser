// shared/own-agent.ts: where Mozel says what it is.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OWN_AGENT_HOSTS, OWN_AGENT_URLS, engineHints, saysWhatItIs } from '../src/shared/own-agent.ts';

test('Electron\'s own user agent is told to Google\'s sign-in hosts, exactly, and to nothing else', () => {
  assert.equal(saysWhatItIs('https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Fmail.google.com'), true);
  assert.equal(saysWhatItIs('https://accounts.youtube.com/accounts/SetSID'), true);
  // Not the rest of Google, not a look-alike, not plain http, not a host that only ends or begins so.
  for (const url of ['https://mail.google.com/', 'https://www.google.com/accounts', 'https://accounts.google.com.example.com/', 'https://xaccounts.google.com/', 'http://accounts.google.com/', 'https://accounts.google.co.jp/', 'about:blank', '', 'not an address']) {
    assert.equal(saysWhatItIs(url), false, url);
  }
});

test('the session\'s request filter names the same hosts', () => {
  assert.deepEqual([...OWN_AGENT_URLS], OWN_AGENT_HOSTS.map((host) => `https://${host}/*`));
  assert.equal(OWN_AGENT_HOSTS.length, 2);
});

test('what the engine says of itself is read as data: whole and of the expected kinds, or not at all', () => {
  const told = {
    architecture: 'arm',
    bitness: '64',
    brands: [{ brand: 'Not:A-Brand', version: '8' }, { brand: 'Chromium', version: '156' }],
    formFactors: ['Desktop'],
    fullVersionList: [{ brand: 'Not:A-Brand', version: '8.0.0.0' }, { brand: 'Chromium', version: '156.0.8078.96' }],
    mobile: false,
    model: '',
    platform: 'macOS',
    platformVersion: '26.6.2',
    wow64: false,
  };
  assert.deepEqual(engineHints(told), {
    brands: told.brands,
    fullVersionList: told.fullVersionList,
    platform: 'macOS',
    platformVersion: '26.6.2',
    architecture: 'arm',
    model: '',
    mobile: false,
    bitness: '64',
    wow64: false,
  });
  for (const odd of [null, 'text', [], {}, { ...told, brands: [] }, { ...told, brands: [{ brand: 'x' }] }, { ...told, brands: 'Chromium' }, { ...told, mobile: 'no' }, { ...told, platform: '' }, { ...told, platform: 'x'.repeat(200) }, { ...told, fullVersionList: undefined }]) {
    assert.equal(engineHints(odd), null);
  }
});
