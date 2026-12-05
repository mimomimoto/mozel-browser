// Where Mozel says what it is (shared/own-agent.ts): Google's sign-in hosts are
// told Electron's own user agent, every other page the plain one.
//
// Nothing here reaches Google. The test instance is started with a rule that sends the name
// accounts.google.com to a server on this machine, which has a certificate made for the run;
// the instance is told to take that certificate. The server writes down what each request said.
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';

let mozel: App;
let secure: https.Server;
let plain: http.Server;
let plainUrl = '';
/** What each request said it was, by server and path. */
const said: Array<{ to: 'sign-in' | 'elsewhere'; path: string; agent: string }> = [];

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
/** A page that puts what its scripts read into its title. */
const page = `<!doctype html><title>loading</title><script>window.brands = navigator.userAgentData ? navigator.userAgentData.brands.map((entry) => entry.brand) : null; document.title = (navigator.userAgent.includes('Electron/') ? 'scripts read Electron' : 'scripts read plain') + ' at ' + location.pathname</script>`;
const answer = (to: 'sign-in' | 'elsewhere') => (req: http.IncomingMessage, res: http.ServerResponse) => {
  said.push({ to, path: req.url ?? '', agent: req.headers['user-agent'] ?? '' });
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(page);
};
const titles = async (): Promise<string[]> => Object.values(((await bridge('state:get')) as { items: Record<string, { title: string }> }).items).map((item) => item.title);
const names = (to: 'sign-in' | 'elsewhere', at: string): boolean[] => said.filter((entry) => entry.to === to && entry.path === at).map((entry) => entry.agent.includes('Electron/'));

test.beforeAll(async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mozel-own-agent-')));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '2', '-subj', '/CN=accounts.google.com', '-addext', 'subjectAltName=DNS:accounts.google.com'], { stdio: 'ignore' });
  secure = https.createServer({ key: await readFile(path.join(dir, 'key.pem')), cert: await readFile(path.join(dir, 'cert.pem')) }, answer('sign-in'));
  await new Promise<void>((resolve) => secure.listen(0, '127.0.0.1', resolve));
  plain = http.createServer(answer('elsewhere'));
  await new Promise<void>((resolve) => plain.listen(0, '127.0.0.1', resolve));
  plainUrl = `http://127.0.0.1:${(plain.address() as AddressInfo).port}`;
  mozel = await launchMozel(undefined, { args: [`--host-resolver-rules=MAP accounts.google.com:443 127.0.0.1:${(secure.address() as AddressInfo).port}`, '--ignore-certificate-errors'] });
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))?.keyboard.press('Escape');
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await new Promise<void>((resolve) => secure.close(() => resolve()));
  await new Promise<void>((resolve) => plain.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('Google\'s sign-in is told Electron\'s own user agent, in its requests and in what its scripts read; every other page the plain one', async () => {
  // Elsewhere: plain, as ever.
  await bridge('item:open-url', { input: `${plainUrl}/first`, background: false });
  await expect.poll(titles).toContain('scripts read plain at /first');
  expect(names('elsewhere', '/first')).toEqual([false]);
  // The sign-in host: every request to it says Electron, and so do its scripts. The page that brings the tab there is
  // loaded once more (its scripts may have run before the name was set): two requests, both saying Electron.
  await bridge('item:open-url', { input: 'https://accounts.google.com/signin', background: false });
  await expect.poll(() => names('sign-in', '/signin')).toEqual([true, true]);
  await expect.poll(titles).toContain('scripts read Electron at /signin');
  expect(said.find((entry) => entry.to === 'sign-in')!.agent).toMatch(/ Chrome\/\d+\.\d+\.\d+\.\d+ Electron\/\d+\.\d+\.\d+ Safari\//);
  // Beside the user agent, the engine's own brand: what a plain Electron window tells a page, no more and no less
  // (set through the protocol without it, the list of brands is empty).
  const brands = (await mozel.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().startsWith('https://accounts.google.com/'))!.executeJavaScript('window.brands'))) as string[] | null;
  expect(brands).toContain('Chromium');
  expect(brands).not.toContain('Google Chrome');
  // A second page of the sign-in: the same.
  const go = (from: string, to: string): Promise<unknown> =>
    mozel.app.evaluate(({ webContents }, [was, address]) => webContents.getAllWebContents().find((c) => c.getURL().startsWith(was))!.loadURL(address), [from, to] as const);
  await go('https://accounts.google.com/', 'https://accounts.google.com/challenge');
  await expect.poll(titles).toContain('scripts read Electron at /challenge');
  // Already on the sign-in: the name is set, the page comes once.
  expect(names('sign-in', '/challenge')).toEqual([true]);
  // The tab goes on to another site: plain again from that page on, in its request and in its scripts, and the page comes once.
  await go('https://accounts.google.com/', `${plainUrl}/after`);
  await expect.poll(titles).toContain('scripts read plain at /after');
  expect(names('elsewhere', '/after')).toEqual([false]);
  // The other tab never heard of it.
  expect(await titles()).toContain('scripts read plain at /first');
});
