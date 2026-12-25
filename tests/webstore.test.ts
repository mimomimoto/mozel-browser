// The Chrome Web Store as Mozel deals with it (src/shared/webstore.ts): which page is an
// extension's, what is asked of the update service, and permissions in words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asksForMore, compareVersions, crxUrl, manifestText, needsRequestPath, parseUpdateCheck, permissionWords, storeDetailId, storeSearchUrl, updateCheckUrl } from '../src/shared/webstore.ts';

const ID = 'eimadpbcbfnmbkopoojfekhnkhdbieeh';
const OTHER = 'abcdefghijklmnopabcdefghijklmnop';

test('the page of an extension in the store, and nothing else, gives its id', () => {
  assert.equal(storeDetailId(`https://chromewebstore.google.com/detail/dark-reader/${ID}`), ID);
  assert.equal(storeDetailId(`https://chromewebstore.google.com/detail/dark-reader/${ID}?hl=ja`), ID);
  assert.equal(storeDetailId(`https://chromewebstore.google.com/detail/${ID}`), ID);
  assert.equal(storeDetailId(`https://chrome.google.com/webstore/detail/dark-reader/${ID}`), ID);
  // The tabs of the same page are the extension's page too (its add button shows there).
  for (const tab of ['reviews', 'support', 'privacy', 'related']) assert.equal(storeDetailId(`https://chromewebstore.google.com/detail/dark-reader/${ID}/${tab}`), ID, tab);
  for (const not of [
    `https://chromewebstore.google.com/detail/dark-reader/${ID}/elsewhere`,
    `https://chromewebstore.google.com/detail/${ID}/reviews/more`,
    'https://chromewebstore.google.com/',
    'https://chromewebstore.google.com/category/extensions',
    `https://chromewebstore.google.com/detail/dark-reader/${ID.slice(1)}`,
    `https://chromewebstore.google.com/detail/dark-reader/${ID.toUpperCase()}`,
    `http://chromewebstore.google.com/detail/dark-reader/${ID}`,
    `https://chromewebstore.google.com.evil.example/detail/x/${ID}`,
    `https://evil.example/detail/x/${ID}`,
    `https://evil.example/?u=https://chromewebstore.google.com/detail/x/${ID}`,
    'not an address',
    '',
  ]) {
    assert.equal(storeDetailId(not), null, not);
  }
  assert.equal(storeDetailId(`http://127.0.0.1:4000/detail/hello/${ID}`), null);
  assert.equal(storeSearchUrl('  dark mode '), 'https://chromewebstore.google.com/search/dark%20mode');
  assert.equal(storeSearchUrl('  '), 'https://chromewebstore.google.com/');
});

test('what is asked of the update service: one file by its id, and newer versions of all in one request', () => {
  const file = new URL(crxUrl(ID, '140.0.7339.41'));
  assert.equal(file.origin + file.pathname, 'https://clients2.google.com/service/update2/crx');
  assert.equal(file.searchParams.get('response'), 'redirect');
  assert.equal(file.searchParams.get('prodversion'), '140.0.7339.41');
  assert.equal(file.searchParams.get('acceptformat'), 'crx3');
  assert.equal(file.searchParams.get('x'), `id=${ID}&installsource=ondemand&uc`);
  assert.throws(() => crxUrl('../../etc', '140.0.0.0'), /Not the id/);
  assert.match(crxUrl(ID, 'not a version; rm'), /prodversion=0\.0\.0\.0/);
  const check = new URL(updateCheckUrl([{ id: ID, version: '4.9.1' }, { id: OTHER, version: '1.0' }, { id: 'nonsense', version: '1' }], '140.0.0.0', 'http://127.0.0.1:4000'));
  assert.equal(check.origin, 'http://127.0.0.1:4000');
  assert.deepEqual(check.searchParams.getAll('x'), [`id=${ID}&v=4.9.1&uc`, `id=${OTHER}&v=1.0&uc`]);
});

test('the answer of the update service is read for an id and a version, and for nothing more', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0" server="prod">
    <app appid="${ID}" cohort="" status="ok"><updatecheck codebase="https://example.invalid/x.crx" hash_sha256="00" status="ok" version="4.9.135"/></app>
    <app appid="${OTHER}" status="ok"><updatecheck status="noupdate"/></app>
    <app appid="NOTANID" status="ok"><updatecheck status="ok" version="9.9"/></app>
    <app appid="pppppppppppppppppppppppppppppppp" status="ok"><updatecheck status="ok" version="1.0; rm -rf"/></app>
  </gupdate>`;
  assert.deepEqual(parseUpdateCheck(xml), [{ id: ID, version: '4.9.135' }]);
  assert.deepEqual(parseUpdateCheck(''), []);
  assert.deepEqual(parseUpdateCheck('<html>an error page</html>'), []);
  assert.deepEqual(parseUpdateCheck('x'.repeat(2_000_001)), []);
});

test('versions are compared part by part, as numbers', () => {
  assert.ok(compareVersions('1.2.10', '1.2.9') > 0);
  assert.ok(compareVersions('1.2', '1.2.0.1') < 0);
  assert.equal(compareVersions('1.0', '1.0.0'), 0);
  assert.ok(compareVersions('2', '1.99.99') > 0);
});

test('a name written as a key is looked up in the extension’s own words', () => {
  const messages = { appName: { message: 'Dark Reader' }, AppDesc: { message: 'Dark mode for every site' }, empty: { message: '' }, odd: { message: 7 } };
  assert.equal(manifestText('__MSG_appName__', messages), 'Dark Reader');
  assert.equal(manifestText('__MSG_appdesc__', messages), 'Dark mode for every site', 'keys are compared without case');
  assert.equal(manifestText('__MSG_missing__', messages), '__MSG_missing__');
  assert.equal(manifestText('__MSG_empty__', messages), '__MSG_empty__');
  assert.equal(manifestText('__MSG_odd__', messages), '__MSG_odd__');
  assert.equal(manifestText('Plain name', null), 'Plain name');
  assert.equal(manifestText(undefined, messages), '');
});

test('permissions in words: the widest reach first, what Mozel lacks named', () => {
  const all = permissionWords(['storage', 'tabs', 'scripting', 'bookmarks'], ['*://*/*']);
  assert.deepEqual(all.can, ['Read and change everything on every site you visit', 'See the addresses and titles of your tabs', 'Run its scripts in pages', 'Read and change your bookmarks']);
  assert.deepEqual(all.missing, ['bookmarks']);
  assert.deepEqual(permissionWords([], ['<all_urls>']).can, ['Read and change everything on every site you visit']);
  assert.deepEqual(permissionWords(['cookies'], ['https://*.github.com/*', 'https://example.com/x', 'https://a.example/*', 'https://b.example/*', 'https://c.example/*']).can, ['Read and change what is on github.com, example.com, a.example and 2 more sites', 'Read and change cookies']);
  assert.deepEqual(permissionWords(['storage'], []).can, [], 'what reaches nothing of the user’s has no words');
  const blocker = permissionWords(['declarativeNetRequest', 'sidePanel', 'storage', 'nativeMessaging'], []);
  assert.deepEqual(blocker.missing, ['sidePanel']);
  assert.ok(blocker.can.includes('Talk to programs installed on this computer'));
  // A company's device check: the engine has all of it, or Mozel does.
  assert.deepEqual(permissionWords(['alarms', 'webRequest', 'declarativeNetRequestWithHostAccess', 'downloads', 'offscreen', 'idle', 'nativeMessaging'], ['<all_urls>']).missing, []);
  assert.deepEqual(permissionWords(['enterprise.deviceAttributes', 'webRequestAuthProvider'], []).missing, ['enterprise.deviceAttributes', 'webRequestAuthProvider']);
});

test('an extension that sees or changes requests needs the engine’s own path; any other leaves it to Mozel', () => {
  for (const permissions of [['webRequest'], ['storage', 'declarativeNetRequest'], ['declarativeNetRequestWithHostAccess'], ['webRequest', 'webRequestBlocking']]) assert.equal(needsRequestPath({ permissions }), true, permissions.join());
  assert.equal(needsRequestPath({ optional_permissions: ['webRequest'] }), true, 'it may be given that later');
  assert.equal(needsRequestPath({ declarative_net_request: { rule_resources: [] } }), true);
  for (const manifest of [{}, { permissions: ['storage', 'tabs', 'cookies', '<all_urls>'] }, { permissions: 'webRequest' }, { permissions: [{ webRequest: true }] }]) assert.equal(needsRequestPath(manifest), false, JSON.stringify(manifest));
});

test('an update waits when it asks for more than the version in use was given', () => {
  const before = { permissions: ['storage', 'tabs'], hosts: ['https://example.com/*'] };
  assert.deepEqual(asksForMore(before, before), []);
  assert.deepEqual(asksForMore(before, { permissions: ['storage', 'tabs', 'alarms'], hosts: ['https://example.com/*'] }), [], 'a permission that reaches nothing of the user’s does not hold an update back');
  assert.deepEqual(asksForMore(before, { permissions: ['storage', 'tabs', 'cookies'], hosts: ['https://example.com/*'] }), ['cookies']);
  assert.deepEqual(asksForMore(before, { permissions: ['storage'], hosts: ['https://example.com/*', '<all_urls>'] }), ['<all_urls>']);
  assert.deepEqual(asksForMore({ permissions: [], hosts: ['<all_urls>'] }, { permissions: [], hosts: ['<all_urls>', 'https://new.example/*'] }), [], 'every site was given already');
  assert.deepEqual(asksForMore(before, { permissions: ['storage'], hosts: [] }), [], 'asking for less is no reason to wait');
});
