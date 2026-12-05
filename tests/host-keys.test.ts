// The keys of the hosts spoken to with one (main/host-keys.ts, shared/host-keys.ts) and the rule for the redirects a
// request with a key may follow (main/host-fetch.ts; docs/decisions/0009-the-remaining-gaps.md).
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { HostKeys, type HostKeyCrypt } from '../src/main/host-keys.ts';
import { mayFollow } from '../src/shared/host-keys.ts';

/** Stands in for safeStorage: reversible, and never the plain text on disk. */
const crypt = (available = true): HostKeyCrypt & { asked: number } => {
  const own = {
    asked: 0,
    available: () => {
      own.asked += 1;
      return available;
    },
    encrypt: (text: string) => Buffer.from(`sealed:${text}`).toString('base64'),
    decrypt: (secret: string) => Buffer.from(secret, 'base64').toString('utf8').replace(/^sealed:/, ''),
  };
  return own;
};

test('a key is kept sealed, said to the page only as kept, used for its own host, and forgotten', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-host-keys-'));
  const file = path.join(dir, 'host-keys.json');
  const sealed = crypt();
  const seen: unknown[] = [];
  const keys = new HostKeys({ file, crypt: sealed, changed: (view) => seen.push(view), now: () => 1000 });
  await keys.load();
  // Nothing is asked of the Keychain until a key is used or kept.
  assert.equal(sealed.asked, 0);
  assert.equal(await keys.get('linear'), null);
  const view = await keys.save('bitbucket', '  ATATT3xFfGF0-token  ', 'ana@example.com');
  assert.deepEqual(view.bitbucket, { kept: true, email: 'ana@example.com', site: null, updatedAt: 1000, from: null, reference: null });
  assert.deepEqual(view.linear, { kept: false, email: null, site: null, updatedAt: null, from: null, reference: null });
  assert.equal(JSON.stringify(view).includes('ATATT'), false, 'the page never gets the key');
  const disk = await readFile(file, 'utf8');
  assert.equal(disk.includes('ATATT'), false, 'the file holds no key in plain text');
  assert.deepEqual(await keys.get('bitbucket'), { key: 'ATATT3xFfGF0-token', email: 'ana@example.com', site: null });
  // An email goes with Bitbucket's key only.
  await keys.save('gitcafe', 'cafe_0123456789', 'bo@example.com');
  assert.deepEqual(await keys.get('gitcafe'), { key: 'cafe_0123456789', email: null, site: null });
  // Read back by another start.
  const again = new HostKeys({ file, crypt: crypt() });
  await again.load();
  assert.deepEqual(again.view().gitcafe.kept, true);
  assert.deepEqual(await again.get('bitbucket'), { key: 'ATATT3xFfGF0-token', email: 'ana@example.com', site: null });
  const forgotten = await keys.forget('bitbucket');
  assert.equal(forgotten.bitbucket.kept, false);
  assert.equal(await keys.get('bitbucket'), null);
  assert.equal(seen.length, 3);
});

test('a key kept as its place in a password manager: only the place is kept, the key read when first needed and held in memory until refused', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-host-keys-'));
  const file = path.join(dir, 'host-keys.json');
  const asked: string[] = [];
  let value = 'lin_api_fromthevault01';
  const keys = new HostKeys({
    file,
    crypt: crypt(),
    now: () => 7,
    read: (ask) => {
      asked.push(`${ask.vault} ${ask.reference}`);
      return Promise.resolve(ask.reference === 'op://Work/Linear/key' ? { ok: true as const, value: `${value}\n` } : { ok: false as const, message: 'isn’t an item in any vault' });
    },
  });
  await keys.load();
  const view = await keys.saveReference('linear', 'op', ' op://Work/Linear/key ');
  assert.deepEqual(view.linear, { kept: true, email: null, site: null, updatedAt: 7, from: 'op', reference: 'op://Work/Linear/key' });
  // Nothing is read when it is kept, and the disk holds the place, no key.
  assert.deepEqual(asked, []);
  assert.equal((await readFile(file, 'utf8')).includes('lin_api'), false);
  assert.deepEqual(await keys.get('linear'), { key: 'lin_api_fromthevault01', email: null, site: null });
  assert.deepEqual(await keys.get('linear'), { key: 'lin_api_fromthevault01', email: null, site: null });
  assert.equal(asked.length, 1, 'read once, then held');
  // Refused by the host: read again the next time (it may have been changed in the manager).
  value = 'lin_api_changedthere02';
  keys.refused('linear');
  assert.deepEqual(await keys.get('linear'), { key: 'lin_api_changedthere02', email: null, site: null });
  assert.equal(asked.length, 2);
  // Read back by another start, as a place.
  const again = new HostKeys({ file, crypt: crypt(), read: () => Promise.resolve({ ok: false, message: '1Password is locked' }) });
  await again.load();
  assert.equal(again.view().linear.from, 'op');
  await assert.rejects(again.get('linear'), /1Password is locked/);
  // A place of the wrong form, a manager that needs a password here, and a value that is no key are each refused.
  await assert.rejects(keys.saveReference('gitcafe', 'op', 'https://example.com'), /reads like “op:\/\/vault\/item\/field”/);
  await assert.rejects(keys.saveReference('gitcafe', 'kp', 'Work/Deploy'), /needs no password/);
  await keys.saveReference('gitcafe', 'op', 'op://Work/Missing/key');
  await assert.rejects(keys.get('gitcafe'), /isn’t an item/);
});

test('what is not a key, or not an email, is refused; and so is everything when the Keychain says no', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-host-keys-'));
  const keys = new HostKeys({ file: path.join(dir, 'k.json'), crypt: crypt() });
  await assert.rejects(keys.save('linear', 'lin api key with spaces'), /one word/);
  await assert.rejects(keys.save('linear', 'short'), /one word/);
  await assert.rejects(keys.save('bitbucket', 'ATATT3xFfGF0', 'ana:x@example.com'), /not an email/);
  const denied = new HostKeys({ file: path.join(dir, 'd.json'), crypt: crypt(false) });
  await assert.rejects(denied.save('linear', 'lin_api_0123456789'), /Keychain/);
});

test('a request with a key follows a redirect only to the same origin, with no credentials, and a write only where it keeps its method', () => {
  const api = 'https://api.bitbucket.org/2.0/repositories/acme/web/pullrequests/7';
  assert.equal(mayFollow(api, '/2.0/repositories/acme/web-renamed/pullrequests/7', 'GET', 301), true);
  assert.equal(mayFollow(api, 'https://evil.example.com/steal', 'GET', 302), false);
  assert.equal(mayFollow(api, 'http://api.bitbucket.org/2.0/x', 'GET', 301), false);
  assert.equal(mayFollow(api, 'https://user:pw@api.bitbucket.org/2.0/x', 'GET', 301), false);
  assert.equal(mayFollow(api, 'https://api.bitbucket.org/2.0/x', 'POST', 302), false);
  assert.equal(mayFollow(api, 'https://api.bitbucket.org/2.0/x', 'POST', 307), true);
  assert.equal(mayFollow(api, '//evil.example.com/x', 'GET', 301), false, 'an address without a scheme is still another host');
});

test('Jira’s token is kept with its site and email: the site under atlassian.net only, the email required', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-host-keys-jira-'));
  const keys = new HostKeys({ file: path.join(dir, 'host-keys.json'), crypt: crypt(), now: () => 5 });
  await assert.rejects(keys.save('jira', 'ATATT3xFfGF0-jira', null, 'acme.atlassian.net'), /needs the Atlassian account’s email/);
  await assert.rejects(keys.save('jira', 'ATATT3xFfGF0-jira', 'ana@example.com', 'evil.example.com'), /its name under atlassian.net/);
  const view = await keys.save('jira', 'ATATT3xFfGF0-jira', 'ana@example.com', 'https://Acme.atlassian.net/jira/your-work');
  assert.deepEqual(view.jira, { kept: true, email: 'ana@example.com', site: 'acme.atlassian.net', updatedAt: 5, from: null, reference: null });
  assert.deepEqual(await keys.get('jira'), { key: 'ATATT3xFfGF0-jira', email: 'ana@example.com', site: 'acme.atlassian.net' });
  // Another host's key carries no site.
  await keys.save('linear', 'lin_api_0123456789', null, 'acme.atlassian.net');
  assert.equal((await keys.get('linear'))?.site, null);
});
