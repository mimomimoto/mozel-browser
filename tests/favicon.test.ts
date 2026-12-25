// Favicons are fetched by main and handed on as data: URLs (src/main/favicon.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchFaviconDataUrl, pageIcon } from '../src/main/favicon.ts';

type FakeSession = Parameters<typeof fetchFaviconDataUrl>[0];
interface Asked {
  url: string;
  credentials: string | undefined;
  signal: AbortSignal | undefined;
}
/** A stand-in for a session: answers every fetch with `make()` and notes what was asked. */
function session(make: () => Response, asked: Asked[] = []): FakeSession {
  return {
    fetch: (url: string, init?: { credentials?: string; signal?: AbortSignal }) => {
      asked.push({ url, credentials: init?.credentials, signal: init?.signal });
      return Promise.resolve(make());
    },
  } as unknown as FakeSession;
}

test('an icon comes back as a data: URL of its own type, asked for without cookies', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const asked: Asked[] = [];
  const url = await fetchFaviconDataUrl(session(() => new Response(png, { headers: { 'content-type': 'image/png; charset=binary' } }), asked), 'https://example.com/icon.png');
  assert.equal(url, `data:image/png;base64,${png.toString('base64')}`);
  assert.deepEqual(asked.map((a) => [a.url, a.credentials]), [['https://example.com/icon.png', 'omit']]);
  // An .ico that a server sends without a picture's type is still an icon.
  const ico = await fetchFaviconDataUrl(session(() => new Response(png, { headers: { 'content-type': 'application/octet-stream' } })), 'https://example.com/favicon.ico?v=2');
  assert.equal(ico, `data:image/x-icon;base64,${png.toString('base64')}`);
});

test('what is not a picture, not on the web, or empty is no icon', async () => {
  const asked: Asked[] = [];
  const html = session(() => new Response('<html>', { headers: { 'content-type': 'text/html' } }), asked);
  assert.equal(await fetchFaviconDataUrl(html, 'https://example.com/icon.png'), null);
  assert.equal(await fetchFaviconDataUrl(session(() => new Response('', { headers: { 'content-type': 'image/png' } })), 'https://example.com/icon.png'), null);
  assert.equal(await fetchFaviconDataUrl(session(() => new Response('gone', { status: 404, headers: { 'content-type': 'image/png' } })), 'https://example.com/icon.png'), null);
  // An address that is not http(s) is never asked for at all.
  const before = asked.length;
  for (const url of ['file:///etc/hosts', 'data:image/png;base64,AAAA', 'mozel://app/icon.png', 'javascript:alert(1)']) assert.equal(await fetchFaviconDataUrl(html, url), null, url);
  assert.equal(asked.length, before);
});

test('of the icons a page names the first that is there is taken, one that is given as a data: address as it stands', async () => {
  const asked: Asked[] = [];
  const png = Buffer.from([1, 2, 3]);
  const only = (there: string): FakeSession =>
    ({
      fetch: (url: string, init?: { credentials?: string; signal?: AbortSignal }) => {
        asked.push({ url, credentials: init?.credentials, signal: init?.signal });
        return Promise.resolve(url === there ? new Response(png, { headers: { 'content-type': 'image/png' } }) : new Response('', { status: 404 }));
      },
    }) as unknown as FakeSession;
  assert.equal(await pageIcon(only('https://a.example/b.png'), ['https://a.example/a.ico', 'https://a.example/b.png', 'https://a.example/c.png']), `data:image/png;base64,${png.toString('base64')}`);
  assert.deepEqual(asked.map((a) => a.url), ['https://a.example/a.ico', 'https://a.example/b.png']);
  const drawn = 'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E';
  asked.length = 0;
  assert.equal(await pageIcon(only(''), [drawn]), drawn);
  // "data:," says a page wants no icon; a page of words and a picture without end are none either.
  for (const url of ['data:,', 'data:text/html,<b>x</b>', `data:image/png;base64,${'A'.repeat(300_000)}`]) assert.equal(await pageIcon(only(''), [url]), null, url.slice(0, 20));
  assert.equal(asked.length, 0, 'nothing is asked for an icon the page holds itself');
  assert.equal(await pageIcon(only(''), []), null);
});

test('an "icon" without end is read up to the limit and no further', async () => {
  // A server that says how long it is, and is too long: nothing is read.
  let pulled = 0;
  const endless = () =>
    new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(64 * 1024));
      },
    });
  const refused: Asked[] = [];
  const declared = session(() => new Response(endless(), { headers: { 'content-type': 'image/png', 'content-length': String(10 * 1024 * 1024) } }), refused);
  assert.equal(await fetchFaviconDataUrl(declared, 'https://example.com/huge.png'), null);
  assert.equal(pulled <= 1, true, `nothing of a body that is too long by its own word is taken (pulled ${pulled})`);
  assert.equal(refused[0]?.signal?.aborted, true, 'and the request is let go of');
  // A server that does not say: the reading stops a little past the limit (128 KiB), and the request is given up.
  pulled = 0;
  const asked: Asked[] = [];
  const silent = session(() => new Response(endless(), { headers: { 'content-type': 'image/png' } }), asked);
  assert.equal(await fetchFaviconDataUrl(silent, 'https://example.com/endless.png'), null);
  assert.equal(pulled <= 5, true, `read ${pulled} chunks of 64 KiB`);
  assert.equal(asked[0]?.signal?.aborted, true);
});
