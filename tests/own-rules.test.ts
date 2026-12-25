// What Mozel does with requests has two forms: JavaScript that looks at each (main/blocker.ts, shared/door.ts,
// shared/browser-identity.ts, shared/own-agent.ts), and rules the engine applies while an extension needs its request
// path (shared/own-rules.ts). Here both answer the same questions. The engine's side is a small reading of
// declarativeNetRequest for the kinds of condition the rules use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Blocker } from '../src/main/blocker.ts';
import { sendsClientHints } from '../src/shared/browser-identity.ts';
import { refusedForDoor } from '../src/shared/door.ts';
import { saysWhatItIs } from '../src/shared/own-agent.ts';
import { ownRules, OWN_RULES_ID, TRACKER_RULES_FROM, type OwnRule } from '../src/shared/own-rules.ts';

const HINTS = { 'sec-ch-ua': '"Chromium";v="156"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"macOS"' };
const PORT = 4317;
const under = (host: string, domains: readonly string[]): boolean => domains.some((domain) => host === domain || host.endsWith(`.${domain}`));

/** Whether a rule holds for a request, as the engine reads it. */
function holds({ condition }: OwnRule, url: string, type: string, top: string | null): boolean {
  const { hostname, href } = new URL(url);
  const types = condition.resourceTypes as string[] | undefined;
  const without = condition.excludedResourceTypes as string[] | undefined;
  if (types ? !types.includes(type) : without ? without.includes(type) : type === 'main_frame') return false;
  if (condition.regexFilter && !new RegExp(condition.regexFilter, 'i').test(href)) return false;
  if (condition.urlFilter) {
    const words = condition.urlFilter.replace(/^\|/, '').replace(/\^$/, '');
    if (!href.startsWith(words) || (condition.urlFilter.endsWith('^') && !/^[^\w.%-]/.test(href.slice(words.length)))) return false;
  }
  if (condition.requestDomains && !under(hostname, condition.requestDomains)) return false;
  return !(condition.excludedTopDomains && top !== null && under(top, condition.excludedTopDomains));
}

const rules = ownRules({ trackers: { hosts: ['doubleclick.net', 'pagead2.googlesyndication.com', 'googlesyndication.com', 'analytics.example.co.uk'], allowed: ['news.example'] }, door: PORT, ownAgent: 'Own/1.0', hints: HINTS });
const blocks = (url: string, type = 'xmlhttprequest', top: string | null = 'site.example'): boolean => rules.some((rule) => rule.action.type === 'block' && holds(rule, url, type, top));
const headers = (url: string, type = 'main_frame'): Record<string, string> => Object.fromEntries(rules.flatMap((rule) => (rule.action.type === 'modifyHeaders' && holds(rule, url, type, null) ? rule.action.requestHeaders.map((one) => [one.header, one.value]) : [])));

test('the id is the one the extension’s key gives', () => {
  const { key, permissions, background } = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../src/own-rules/manifest.json'), 'utf8')) as { key: string; permissions: string[]; background?: unknown };
  const id = [...createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');
  assert.equal(id, OWN_RULES_ID);
  assert.equal(background, undefined, 'it runs no code of its own');
  assert.deepEqual(permissions, ['declarativeNetRequest', 'declarativeNetRequestFeedback']);
});

test('the door is closed to every name this machine has, on its port alone', () => {
  const here = ['localhost', 'localhost.', 'a.localhost', 'a.b.localhost', '127.0.0.1', '127.1', '127.255.0.9', '0.0.0.0', '0', '[::1]', '[::]', '[::ffff:127.0.0.1]', '[::ffff:7f12:1]', '[::127.0.0.1]', '[::ffff:0.0.0.0]', '2130706433', '0x7f000001'];
  const elsewhere = ['example.com', 'localhost.example.com', 'notlocalhost', '128.0.0.1', '10.0.0.1', '[::2]', '[2001:db8::1]', '[::ffff:8.8.8.8]', '1.127.0.0.1.example'];
  for (const scheme of ['http', 'https', 'ws', 'wss']) {
    for (const host of [...here, ...elsewhere]) {
      for (const url of [`${scheme}://${host}:${PORT}/`, `${scheme}://${host}:${PORT}/mcp?a=1`, `${scheme}://${host}:${PORT + 1}/`, `${scheme}://${host}/x`]) {
        const type = scheme.startsWith('ws') ? 'websocket' : 'main_frame';
        assert.equal(blocks(url, type), refusedForDoor(url, PORT), url);
      }
    }
  }
  assert.equal(blocks(`http://me:pass@127.0.0.1:${PORT}/`, 'main_frame'), true);
  // Its address named in another one is no way to it.
  assert.equal(blocks(`https://example.com/x.localhost:${PORT}/`, 'main_frame'), false);
  assert.equal(blocks(`https://example.com/?to=http://localhost:${PORT}/`, 'main_frame'), false);
  assert.equal(ownRules({ trackers: null, door: null, ownAgent: 'x', hints: null }).some((rule) => rule.action.type === 'block'), false, 'closed: nothing is held');
});

test('client hints go where Chromium sends them, and Google’s sign-in hears what Mozel is', () => {
  for (const url of ['https://example.com/', 'http://example.com/', 'wss://example.com/s', 'ws://example.com/s', 'http://localhost:3000/', 'http://a.localhost/', 'ws://localhost:3000/', 'http://127.0.0.1:80/', 'http://127.9.9.9:8000/', 'http://[::1]:8000/', 'http://[::2]:8000/', 'http://example.com/http://localhost/', 'http://localhost.example.com/']) {
    const type = url.startsWith('ws') ? 'websocket' : 'main_frame';
    assert.deepEqual(Object.keys(headers(url, type)).filter((name) => name.startsWith('sec-ch-ua')).length, sendsClientHints(url) ? 3 : 0, url);
  }
  for (const url of ['https://accounts.google.com/', 'https://accounts.google.com/v3/signin', 'https://accounts.youtube.com/x', 'http://accounts.google.com/', 'https://accounts.google.com.example/', 'https://myaccounts.google.com/', 'https://x.accounts.google.com/', 'https://example.com/https://accounts.google.com/']) {
    assert.equal(headers(url)['user-agent'], saysWhatItIs(url) ? 'Own/1.0' : undefined, url);
  }
});

test('trackers are held back as the blocker holds them back', () => {
  const pages = new Map<number, string>();
  const blocker = new Blocker({ file: path.join(os.tmpdir(), 'never-written.json'), pageHostFor: (id) => pages.get(id) ?? null });
  const mine = ownRules({ trackers: blocker.rules(), door: null, ownAgent: 'x', hints: null });
  const requests = ['https://stats.g.doubleclick.net/j', 'https://doubleclick.net/', 'https://pagead2.googlesyndication.com/a.js', 'https://www.googletagmanager.com/gtm.js', 'https://cdn.example/app.js', 'https://notdoubleclick.net/x', 'https://sentry.io/api', 'https://o1.ingest.sentry.io/api', 'https://ads.linkedin.com/x', 'https://www.linkedin.com/x'];
  const tops = [null, 'news.example', 'www.hotjar.com', 'sentry.io', 'docs.sentry.io', 'www.linkedin.com', 'doubleclick.net', 'mail.google.com'];
  tops.forEach((top, id) => {
    if (top !== null) pages.set(id, top);
    for (const url of requests) {
      for (const [type, name] of [['script', 'script'], ['xmlhttprequest', 'xhr'], ['sub_frame', 'subFrame'], ['main_frame', 'mainFrame']] as const) {
        assert.equal(mine.some((rule) => rule.action.type === 'block' && holds(rule, url, type, top)), blocker.shouldBlock(url, name, id), `${url} on ${top} as ${type}`);
      }
    }
  });
  assert.ok(mine.every((rule) => rule.id < TRACKER_RULES_FROM === (rule.action.type === 'modifyHeaders')), 'their ids tell them apart');
  assert.equal(new Set(mine.map((rule) => rule.id)).size, mine.length);
  assert.equal(blocks('https://doubleclick.net/x', 'image', 'www.news.example'), false, 'a site let through, and what lies under it');
  assert.equal(blocks('https://doubleclick.net/x', 'image', 'other.example'), true);
  blocker.setEnabled(false);
  assert.equal(blocker.rules(), null);
});
