// What a page and the network are told of the browser (shared/browser-identity.ts): one plain user agent in every
// part of a page (its document, a frame of another site, a dedicated, shared and service worker, every request), the
// engine's brands on the wire as in `navigator.userAgentData`, the languages of `navigator.languages`, no webdriver
// mark, and permissions that agree with each other. A human check (Cloudflare's Turnstile) runs in a frame of another
// site and compares exactly these; one part that disagreed made it fail.
//
// Everything stays on this machine: a server on 127.0.0.1 serves the page, its frame comes from `localhost` (another
// site), and each part reports what it read.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';

let mozel: App;
let server: http.Server;
let port = 0;
/** What each request said, by who asked (the page's query) and path. */
const requests: Array<{ who: string; path: string; headers: http.IncomingHttpHeaders }> = [];
const reports = new Map<string, Record<string, unknown>>();

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);

const FACTS = '[navigator.userAgent, navigator.userAgentData ? JSON.stringify(navigator.userAgentData.brands) : null]';
const WORKER = `const facts = ${FACTS}; if (self.constructor.name === 'SharedWorkerGlobalScope') { onconnect = (e) => e.ports[0].postMessage(facts); } else { postMessage(facts); }`;
const SERVICE_WORKER = `self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('message', (e) => e.source.postMessage(${FACTS}));`;
const FRAME = `<!doctype html><script>const w = new Worker('/worker.js?' + location.search.slice(1)); w.onmessage = (e) => parent.postMessage({ kind: 'frame', page: ${FACTS}, worker: e.data }, '*');</script>`;
const PAGE = `<!doctype html><title>probing</title><script>
(async () => {
  const who = new URLSearchParams(location.search).get('who');
  const within = (ms, work) => Promise.race([work, new Promise((resolve) => setTimeout(() => resolve('no answer'), ms))]);
  const r = { page: ${FACTS} };
  r.languages = navigator.languages;
  r.platform = navigator.userAgentData ? navigator.userAgentData.platform : null;
  r.webdriver = navigator.webdriver;
  r.notification = Notification.permission;
  r.notificationQuery = (await navigator.permissions.query({ name: 'notifications' })).state;
  r.worker = await within(4000, new Promise((resolve) => { const w = new Worker('/worker.js?who=' + who); w.onmessage = (e) => resolve(e.data); }));
  r.shared = await within(4000, new Promise((resolve) => { const w = new SharedWorker('/worker.js?shared=1&who=' + who); w.port.onmessage = (e) => resolve(e.data); w.port.start(); }));
  r.service = await within(6000, (async () => { const reg = await navigator.serviceWorker.register('/sw.js?who=' + who); const sw = reg.installing || reg.waiting || reg.active; if (sw.state !== 'activated') await new Promise((resolve) => sw.addEventListener('statechange', () => sw.state === 'activated' && resolve())); return await new Promise((resolve) => { navigator.serviceWorker.onmessage = (e) => resolve(e.data); sw.postMessage('facts'); }); })());
  r.frame = await within(6000, new Promise((resolve) => { window.addEventListener('message', (e) => e.data && e.data.kind === 'frame' && resolve(e.data)); const f = document.createElement('iframe'); f.src = 'http://localhost:' + location.port + '/frame?who=' + who; document.body.append(f); }));
  await fetch('/report?who=' + who, { method: 'POST', body: JSON.stringify(r) });
  document.title = 'probed';
})();
</script>`;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const who = url.searchParams.get('who') ?? '';
    if (req.method === 'POST' && url.pathname === '/report') {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        reports.set(who, JSON.parse(body) as Record<string, unknown>);
        res.end('ok');
      });
      return;
    }
    requests.push({ who, path: url.pathname, headers: req.headers });
    const send = (type: string, body: string) => {
      res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
      res.end(body);
    };
    if (url.pathname === '/probe') send('text/html', PAGE);
    else if (url.pathname === '/frame') send('text/html', FRAME);
    else if (url.pathname === '/worker.js') send('text/javascript', WORKER);
    else if (url.pathname === '/sw.js') send('text/javascript', SERVICE_WORKER);
    else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  mozel = await launchMozel();
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))?.keyboard.press('Escape');
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

/** Whether the harness started the engine to be driven from outside (its debugging port), which sets `navigator.webdriver`. */
const automated = (): Promise<boolean> => mozel.app.evaluate(({ app }) => ['enable-automation', 'remote-debugging-port', 'remote-debugging-pipe'].some((name) => app.commandLine.hasSwitch(name)));

/** Opens the probe as `who` in the open space and waits for its report. */
async function probe(who: string): Promise<Record<string, unknown>> {
  await bridge('item:open-url', { input: `http://127.0.0.1:${port}/probe?who=${who}`, background: false });
  await expect.poll(() => reports.has(who), { timeout: 30_000 }).toBe(true);
  return reports.get(who)!;
}

/** The checks every page is held to, wherever it is shown. */
function expectOneIdentity(who: string, report: Record<string, unknown>, automated: boolean): void {
  const [ua, brandsJson] = report['page'] as [string, string];
  // The plain user agent: Chromium's own form, the version reduced as Chrome reduces it, no Electron or app token.
  expect(ua).toMatch(/^Mozilla\/5\.0 \(.+\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/);
  expect(ua).not.toMatch(/electron|mozel/i);
  const brands = JSON.parse(brandsJson) as Array<{ brand: string; version: string }>;
  const major = /Chrome\/(\d+)\./.exec(ua)![1];
  expect(brands.find((entry) => entry.brand === 'Chromium')?.version).toBe(major);

  // Every part of the page reads the same: its workers, and a frame of another site with its own worker.
  const frame = report['frame'] as { page: [string, string]; worker: [string, string] };
  for (const [part, facts] of [['worker', report['worker']], ['shared worker', report['shared']], ['service worker', report['service']], ['frame', frame.page], ['frame worker', frame.worker]] as const) {
    expect(facts, `${part} answered`).toEqual([ua, brandsJson]);
  }

  // Every request says the same user agent; the ones Chromium sends hints with carry the engine's brands and platform.
  const asked = requests.filter((entry) => entry.who === who);
  expect(asked.map((entry) => entry.path).sort()).toEqual(expect.arrayContaining(['/frame', '/probe', '/sw.js', '/worker.js']));
  const header = brands.map((entry) => `"${entry.brand}";v="${entry.version}"`).join(', ');
  for (const entry of asked) {
    expect(entry.headers['user-agent'], entry.path).toBe(ua);
    expect(entry.headers['sec-ch-ua'], entry.path).toBe(header);
    expect(entry.headers['sec-ch-ua-mobile'], entry.path).toBe('?0');
    expect(entry.headers['sec-ch-ua-platform'], entry.path).toBe(`"${report['platform'] as string}"`);
  }
  // The languages asked for are the ones the page reads.
  const page = asked.find((entry) => entry.path === '/probe')!;
  const tags = String(page.headers['accept-language']).split(',').map((part) => part.split(';')[0]!.trim());
  expect(tags).toEqual(report['languages']);

  // No mark of a browser driven by a script but the one this harness gives the engine (its debugging port): Mozel adds
  // none. Started by a person, the page reads false.
  expect(report['webdriver']).toBe(automated);
  // Permissions that agree with each other.
  const asQuery: Record<string, string> = { default: 'prompt', denied: 'denied', granted: 'granted' };
  expect(report['notificationQuery']).toBe(asQuery[report['notification'] as string]);
}

test('a page in a tab, its frames of other sites and its workers are told one plain browser, on the wire and in their scripts', async () => {
  expectOneIdentity('tab', await probe('tab'), await automated());
});

test('a page in a private space is told the same', async () => {
  await bridge('space:create', { name: 'Secret', private: true });
  expectOneIdentity('private', await probe('private'), await automated());
});
