// Which saved logins are offered on a page (src/main/password-match.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLoopback, loginHost, loginsForPage, loginsHeldBack, type LoginRecord } from '../src/main/password-match.ts';

const login = (id: string, host: string, username = 'me', insecure = false): LoginRecord => ({ id, host, username, ...(insecure ? { insecure: true } : {}) });
const offered = (entries: LoginRecord[], url: string): string[] => loginsForPage(entries, url).map((m) => `${m.entry.id}${m.exact ? '' : '~'}`);

test('a page is offered its own host’s logins first, then those of a host of the same site by name, marked', () => {
  const entries = [login('parent', 'example.com'), login('own', 'login.example.com'), login('child', 'a.login.example.com'), login('other', 'example.org'), login('lookalike', 'notexample.com')];
  assert.deepEqual(offered(entries, 'https://login.example.com/signin?next=/'), ['own', 'child~', 'parent~']);
  // "www." is the same host either way: both are the page's own (in the order of their hosts).
  assert.deepEqual(offered([login('a', 'www.example.com'), login('b', 'example.com', 'you')], 'https://www.example.com/'), ['b', 'a']);
  assert.deepEqual(offered([login('a', 'www.example.com')], 'https://example.com/'), ['a']);
  assert.deepEqual(offered(entries, 'https://EXAMPLE.org:8443/x'), ['other']);
  // A name that merely ends the same is another site.
  assert.deepEqual(offered(entries, 'https://evil-example.com/'), []);
  assert.deepEqual(offered(entries, 'https://myexample.com/'), []);
});

test('a host that gives every customer a name: the login is offered, but never as that page’s own', () => {
  // tumblr.com's login on somebody's blog there. The caller shows whose login it is, and a fill
  // that names no login takes exact matches only.
  const matches = loginsForPage([login('t', 'tumblr.com')], 'https://attacker.tumblr.com/login');
  assert.deepEqual(matches.map((m) => [m.entry.host, m.exact]), [['tumblr.com', false]]);
  assert.equal(matches.find((m) => m.exact), undefined);
});

test('what was saved on https is not offered on http; loopback is exempt; an http login is offered on both', () => {
  const entries = [login('secure', 'example.com'), login('plain', 'example.com', 'old', true), login('dev', 'localhost')];
  assert.deepEqual(offered(entries, 'https://example.com/'), ['secure', 'plain']);
  assert.deepEqual(offered(entries, 'http://example.com/'), ['plain']);
  assert.deepEqual(offered(entries, 'http://localhost:3000/login'), ['dev']);
  assert.deepEqual(offered([login('ip', '127.0.0.1')], 'http://127.0.0.1:8080/'), ['ip']);
  assert.equal(isLoopback('app.localhost'), true);
  assert.equal(isLoopback('localhost.example.com'), false);
  // What is held back is counted, so that the menu can say why it offers nothing.
  assert.equal(loginsHeldBack(entries, 'http://example.com/login'), 1);
  assert.equal(loginsHeldBack(entries, 'http://www.example.com/'), 1);
  assert.equal(loginsHeldBack(entries, 'https://example.com/'), 0);
  assert.equal(loginsHeldBack(entries, 'http://localhost:3000/'), 0);
  assert.equal(loginsHeldBack(entries, 'http://other.example/'), 0);
  assert.equal(loginsHeldBack(entries, 'not a url'), 0);
});

test('addresses and bare names match exactly; pages that are not web pages have no logins', () => {
  assert.deepEqual(offered([login('a', '1.10'), login('b', '10.0.1.10')], 'https://10.0.1.10/'), ['b']);
  assert.deepEqual(offered([login('tld', 'com'), login('c', 'example.com')], 'https://example.com/'), ['c']);
  assert.deepEqual(offered([login('c', 'example.com')], 'https://com/'), []);
  for (const url of ['', 'about:blank', 'file:///Users/x/login.html', 'chrome-extension://abc/popup.html', 'data:text/html,x', 'not a url']) assert.deepEqual(offered([login('c', 'example.com')], url), [], url);
});

test('the host a login is kept under: no scheme, user, path, port or www', () => {
  assert.equal(loginHost('https://www.Example.com:8443/login?x=1#top'), 'example.com');
  assert.equal(loginHost('localhost:3000'), 'localhost');
  assert.equal(loginHost('  user:pw@intranet.example.com/path '), 'intranet.example.com');
  assert.equal(loginHost('[::1]:8080'), '[::1]');
  assert.equal(loginHost('example.com'), 'example.com');
  assert.equal(loginHost('http://'), '');
});

test('with the public suffix list at hand, every host of one registrable site is offered, marked; nothing across a suffix', () => {
  // The sites as Chromium's list has them (main/site-rules.ts asks Chromium; here a table stands in).
  const sites: Record<string, string> = {
    'us-east-2.signin.console.cloud.example': 'cloud.example',
    'us-west-2.signin.console.cloud.example': 'cloud.example',
    'signin.console.cloud.example': 'cloud.example',
    'alice.github.io': 'alice.github.io',
    'bob.github.io': 'bob.github.io',
    'github.io': 'github.io',
    'mail.google.com': 'google.com',
    'accounts.google.com': 'google.com',
    'google.com': 'google.com',
  };
  const siteOf = (host: string): string | undefined => sites[host];
  const regional = [login('east', 'us-east-2.signin.console.cloud.example'), login('root', 'signin.console.cloud.example', 'root@example.com')];
  const near = (url: string): string[] => loginsForPage(regional, url, siteOf).map((m) => `${m.entry.id}${m.exact ? '' : '~'}`);
  assert.deepEqual(near('https://us-west-2.signin.console.cloud.example/oauth'), ['root~', 'east~']);
  assert.deepEqual(near('https://us-east-2.signin.console.cloud.example/oauth'), ['east', 'root~']);
  // Without the list, a sibling host is not related (only one under the other by name is).
  assert.deepEqual(offered(regional, 'https://us-west-2.signin.console.cloud.example/oauth'), ['root~']);
  // Across a public suffix: neither a sibling nor the suffix itself.
  const pages = [login('alice', 'alice.github.io'), login('suffix', 'github.io')];
  assert.deepEqual(loginsForPage(pages, 'https://bob.github.io/', siteOf).map((m) => m.entry.id), []);
  // google.com, as Chrome has it: hosts under each other only, no siblings.
  const google = [login('mail', 'mail.google.com'), login('root', 'google.com')];
  assert.deepEqual(loginsForPage(google, 'https://accounts.google.com/', siteOf).map((m) => m.entry.id), ['root']);
});
