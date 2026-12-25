// What a page of this Mac may open on the web when a link in it is pressed (shared/local-links.ts): an address that
// stands in its file, as it stands there; anything a script made of one is another address, and asked about.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pageConnections, PageRoots } from '../src/main/pages.ts';
import { localLinkQuestion, questionSchema } from '../src/shared/ask.ts';
import { standsIn } from '../src/shared/local-links.ts';
import { heldBack, heldFromWeb, pageFailed, pageFailedQuestion } from '../src/shared/page-failed.ts';

test('an address counts as the file’s own where it stands there, however the source writes it', () => {
  const page = `<a href="https://example.com">home</a> <a href='https://example.com/a?x=1&amp;y=2#part'>two</a>
    <a href=https://example.com/bare>bare</a> <script>const at = {"docs":"https:\\/\\/docs.example.com\\/guide"}; open("https://example.com/in-a-script")</script>
    <a href="https://ja.example.org/wiki/東京">Tokyo</a> <a href="HTTPS://Example.com/Case">case</a> &#104;ttps://example.net/numbers`;
  for (const url of ['https://example.com/', 'https://example.com/a?x=1&y=2#part', 'https://example.com/bare', 'https://docs.example.com/guide', 'https://example.com/in-a-script', 'https://ja.example.org/wiki/%E6%9D%B1%E4%BA%AC', 'https://example.com/Case', 'https://example.net/numbers']) {
    assert.equal(standsIn(page, url), true, url);
  }
  const words = 'See https://example.com/one. And (https://example.com/two), [three](https://example.com/three), **https://example.com/four**; https://en.example.org/wiki/A_(b).';
  for (const url of ['https://example.com/one', 'https://example.com/two', 'https://example.com/three', 'https://example.com/four', 'https://en.example.org/wiki/A_(b)']) assert.equal(standsIn(words, url), true, url);
});

test('an address with anything added, left out or changed is not', () => {
  const page = '<a href="https://example.com/a?x=1">a</a> <a href="https://example.com/list">b</a> http://plain.example.com/';
  for (const url of ['https://example.com/a?x=1&d=SECRET', 'https://example.com/a', 'https://example.com/a?x=1#SECRET', 'https://example.com/list/SECRET', 'https://SECRET.example.com/list', 'https://user:SECRET@example.com/list', 'https://plain.example.com/', 'https://example.com/', 'mailto:a@example.com', 'not an address', '']) {
    assert.equal(standsIn(page, url), false, url);
  }
  assert.equal(standsIn('', 'https://example.com/'), false);
  // (A long file of addresses is no trouble.)
  const long = Array.from({ length: 40_000 }, (_, n) => `https://example.com/${n}))))))))`).join(' ');
  const begun = performance.now();
  assert.equal(standsIn(long, 'https://example.com/none'), false);
  assert.ok(performance.now() - begun < 4_000);
});

test('the rule a page is served under names its own key and nothing else', () => {
  assert.equal(pageConnections('0123456789abcdef0123456789abcdef'), '("mozel-page://0123456789abcdef0123456789abcdef/*")');
});

test('a page’s address names a file of its folder only: one it writes for itself leads nowhere else', () => {
  const roots = new PageRoots();
  const address = roots.address('/Users/me/proj', 'reports/a b.html');
  const key = new URL(address).host;
  assert.equal(roots.fileOf(address), '/Users/me/proj/reports/a b.html');
  assert.equal(roots.fileOf(`${address}?x#y`), '/Users/me/proj/reports/a b.html');
  for (const way of ['..%2F..%2Fother%2Fbank.pdf', 'reports/..%2F..%2F..%2Fother.html', '%2E%2E%2Fproj2/x.html']) assert.equal(roots.fileOf(`mozel-page://${key}/${way}`), null, way);
  assert.equal(roots.fileOf(`mozel-page://${key}/reports%2Fa.html`), '/Users/me/proj/reports/a.html');
});

test('the question shows the whole address, and the card of a page held back says what it is about', () => {
  const url = `https://example.com/collect?d=${'x'.repeat(900)}`;
  const question = localLinkQuestion(url);
  assert.equal(question.code, url);
  assert.deepEqual(question.title, ['Open ', { site: 'example.com' }, '?']);
  assert.deepEqual(question.actions.map((one) => one.id), ['cancel', 'open']);
  // (An address longer than a card takes is cut, and says so.)
  const endless = localLinkQuestion(`https://example.com/?d=${'y'.repeat(300_000)}`).code!;
  assert.match(endless, /y… \(300,023 characters\)$/);
  assert.ok(endless.length < 4_100);

  // The card over a page that left by itself: from a file of this Mac, and from a website whose own rule kept it.
  const here = { url: 'mozel-page://0123456789abcdef0123456789abcdef/report.html' };
  const held = { code: -33, description: 'ERR_NETWORK_ACCESS_REVOKED', url };
  assert.equal(heldBack(held) && heldFromWeb(held), true);
  assert.equal(pageFailed(here, held).title.join('example.com'), 'example.com was not opened');
  assert.match(pageFailed(here, held).words, /^The page before is a file on this Mac and went to this address by itself/);
  assert.match(pageFailed({ url: 'https://news.example.org/' }, held).words, /by a rule of its own site/);
  assert.equal(pageFailed(here, held).detail, `${url.slice(0, 200)}… (${url.length} characters)`);
  assert.equal(pageFailed(here, held).again, 'Open Website');
  assert.deepEqual(questionSchema.parse(pageFailedQuestion({ ...here, error: held })).title, [{ site: 'example.com' }, ' was not opened']);
  // Another folder's file is no place to go on to: the way is back.
  const astray = { ...held, url: 'mozel-page://fedcba9876543210fedcba9876543210/notes.md' };
  assert.equal(heldFromWeb(astray), false);
  assert.deepEqual(pageFailed(here, astray), { title: ['', ' was not opened'], words: 'The page before is a file on this Mac. It leads only to files of its own folder.', detail: '', again: 'Back to the Page' });
  assert.equal(pageFailedQuestion({ ...here, error: astray }).note, null);
  // Any other failure, as before.
  const refused = { code: -102, description: 'ERR_CONNECTION_REFUSED', url: 'https://example.com/' };
  assert.equal(heldBack(refused), false);
  assert.deepEqual({ ...pageFailed(here, refused), words: '' }, { title: ['Can’t reach ', ''], words: '', detail: 'ERR_CONNECTION_REFUSED', again: 'Retry' });
  assert.deepEqual(pageFailedQuestion({ ...here, error: refused }).title, ['Can’t reach ', { site: 'example.com' }]);
});
