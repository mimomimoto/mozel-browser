// What a page, a file or a folder may not do to the browser around it, and what a private space
// leaves behind (docs/SECURITY.md, "Audit of 2026-11-12"). Every test here fails on the code as
// it was before the audit (commit d9c003f), at the line that names the fault.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { answer, launchMozel, menuCommand, question, type App } from './helpers.ts';

let mozel: App;
let site = '';
let server: http.Server;

const PAGES: Record<string, string> = {
  '/frames': `<title>Frames</title><body>
    <iframe id="sd" srcdoc="<p id='x'>srcdoc ok</p>"></iframe>
    <iframe id="da" src="data:text/html,<p id='x'>data ok</p>"></iframe>
    <iframe id="bl"></iframe>
    <iframe id="js"></iframe>
    <iframe id="local" src="file:///etc/hosts"></iframe>
    <script>
      document.getElementById('bl').src = URL.createObjectURL(new Blob(["<p id='x'>blob ok</p>"], { type: 'text/html' }));
      setTimeout(() => { document.getElementById('js').contentWindow.location = "data:text/html,<p id='x'>script ok</p>"; }, 200);
    </script></body>`,
  '/unload': `<title>Keep me</title><body><button id="b">click me</button><a id="away" href="/plain?by=link">away</a><form id="post" action="/plain?by=form" method="post"></form><script>
      window.addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = 'stay'; });
    </script></body>`,
  '/plain': '<title>Plain</title><body><button id="b">a button</button><input id="i"></body>',
  '/moved': '<title>Moved</title><body>a page that changes spaces</body>',
  '/closing': '<title>Closing</title><body>a page that closes itself</body>',
  '/popups': `<title>Popups</title><body><button id="open" onclick="window.open('/popped?by=click')">open</button><script>
      window.opened = 0;
      for (let i = 0; i < 6; i++) { const w = window.open('/popped?n=' + i); if (w) window.opened += 1; }
    </script></body>`,
  '/launch': '<title>Launch</title><body><a id="odd" href="constructor://launch/me">odd</a><a id="mail" href="mailto:someone@example.com">mail</a></body>',
  '/secret': `<title>Secret</title><body>
    <button id="pop" onclick="window.open('/popped?by=secret')">pop</button>
    <button id="later" onclick="setTimeout(() => window.open('/popped?by=later'), 900)">pop later</button>
    <button id="geo" onclick="navigator.geolocation.getCurrentPosition(() => {}, () => {})">geo</button>
    <p><a id="link" href="/linked">a link</a></p></body>`,
  '/linked': '<title>Linked</title><body>reached from a private page</body>',
  '/lines': '<title>Lines</title><body><pre id="t">echo one\necho two</pre><p id="one">echo single</p></body>',
};

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
interface Snapshot {
  activeSpaceId: string;
  spaces: Array<{ id: string; name: string; private: boolean; itemIds: string[] }>;
  items: Record<string, { id: string; kind: string; url?: string; title?: string; error?: { code: number } | null }>;
}
const state = () => bridge('state:get') as Promise<Snapshot>;
const open = async (pathname: string): Promise<string> => ((await bridge('item:open-url', { input: `${site}${pathname}`, background: false })) as { itemId: string }).itemId;
/** The Playwright page of the tab that shows `pathname`. */
const tab = async (pathname: string): Promise<Page> => {
  await expect.poll(() => mozel.app.windows().some((p) => p.url() === `${site}${pathname}`), { timeout: 15_000 }).toBe(true);
  return mozel.app.windows().find((p) => p.url() === `${site}${pathname}`)!;
};
/** Every web view in the app: its address and whether its session is written to disk. */
const views = () =>
  mozel.app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .filter((wc) => /^https?:/.test(wc.getURL()))
      .map((wc) => ({ url: wc.getURL(), persistent: wc.session.isPersistent() })),
  );
/**
 * A click on a link in the tab that shows `pathname`, made in the page by the main process. A
 * navigation that Mozel refuses never ends for Playwright, whose next action on that page would
 * wait for it for ever.
 */
const follow = (pathname: string, selector: string) =>
  mozel.app.evaluate(
    async ({ webContents }, [url, sel]) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL() === url);
      await wc?.executeJavaScript(`document.querySelector(${JSON.stringify(sel)}).click()`, true);
    },
    [`${site}${pathname}`, selector] as const,
  );
/**
 * Native menus cannot be pressed from here: instead of showing one, main keeps the menu it
 * built, and a test presses an entry as the user would.
 */
const keepMenus = () =>
  mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __menu?: Electron.Menu };
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      g.__menu = this;
    };
  });
const menuLabels = () => mozel.app.evaluate(() => (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.map((i) => i.label) ?? []);
const press = (label: string) =>
  mozel.app.evaluate((_, wanted) => {
    const item = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((i) => i.label === wanted);
    if (!item) throw new Error(`no menu entry ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
/** The question that is up: a card beside what it is about, in a view of its own above the page. */
const prompts = () => question(mozel);
/** The links main handed to the system, recorded instead of opened. */
const handedOver = () => mozel.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened);

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://local').pathname;
    if (pathname === '/file.bin') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="from-the-web.bin"' });
      res.end(Buffer.alloc(2048, 7));
      return;
    }
    // A page with a frame from another site (the same server under its other name): a
    // sign-in button, a payment widget. Such a frame lives in a process of its own.
    const embed = `<title>Embed</title><body style="margin:0"><iframe id="w" src="${site.replace('127.0.0.1', 'localhost')}/widget" style="border:0;width:260px;height:90px"></iframe></body>`;
    const widget = `<body style="margin:0"><button id="open" style="width:220px;height:60px" onclick="window.open('/popped?by=widget')">Sign in</button></body>`;
    const body = pathname === '/popped' ? '<title>Popped</title><body>popped</body>' : pathname === '/embed' ? embed : pathname === '/widget' ? widget : PAGES[pathname];
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body ?? 'not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  site = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  mozel = await launchMozel();
  await mozel.app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] };
    g.__opened = [];
    (shell as unknown as { openExternal: (url: string) => Promise<void> }).openExternal = (url) => {
      g.__opened.push(url);
      return Promise.resolve();
    };
  });
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('frames inside a page show what the page made (srcdoc, data:, blob:), and never a local file', async () => {
  await open('/frames');
  await tab('/frames');
  const frames = () =>
    mozel.app.evaluate(async ({ webContents }, part) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith(part));
      const out: string[] = [];
      // A frame that goes somewhere else while it is asked never answers (one of these does, 200 ms in): the
      // question is given a second, and asked again by the poll, so that the poll does not wait on an answer
      // that is not coming.
      const ask = (frame: Electron.WebFrameMain): Promise<string> =>
        Promise.race([
          frame.executeJavaScript(`document.getElementById('x') ? document.getElementById('x').textContent : 'empty'`).catch(() => 'error') as Promise<string>,
          new Promise<string>((resolve) => setTimeout(() => resolve('no answer'), 1000)),
        ]);
      for (const frame of wc?.mainFrame.frames ?? []) out.push(await ask(frame));
      return out;
    }, '/frames');
  await expect.poll(frames).toEqual(['srcdoc ok', 'data ok', 'blob ok', 'script ok', 'empty']);
});

test('a page that asks to be kept: the user answers, and the address names the page that is there', async () => {
  const itemId = await open('/unload');
  const page = await tab('/unload');
  // A click gives the page what a beforeunload handler needs to be heard.
  await page.click('#b');
  const address = async () => (await state()).items[itemId]?.url;
  // "Stay": the page stays, and so does its address (the address field must not name the page that never came).
  await bridge('item:open-url', { input: `${site}/plain`, itemId, background: false });
  await expect(prompts().locator('.title')).toHaveText('Leave this page?');
  // It names the page that asks, and the page is whole while the question is up.
  await expect(prompts().locator('.detail')).toHaveText(`${site} says that changes you made may not be saved.`);
  expect(await page.evaluate(() => document.title)).toBe('Keep me');
  await answer(mozel, 'Stay');
  await expect(prompts()).toHaveCount(0);
  await expect.poll(address).toBe(`${site}/unload`);
  expect((await views()).some((v) => v.url === `${site}/unload`)).toBe(true);
  await expect(mozel.chrome.locator(`.list .item[data-id="${itemId}"] .label`)).toHaveText('Keep me');
  // "Leave": the tab goes where it was sent, and is asked about once.
  await bridge('item:open-url', { input: `${site}/plain`, itemId, background: false });
  await answer(mozel, 'Leave');
  await expect.poll(address).toBe(`${site}/plain`);
  await expect.poll(async () => (await views()).some((v) => v.url === `${site}/unload`)).toBe(false);
  await expect(prompts()).toHaveCount(0);
});

test('a page that asks to be kept and leaves by its own link is held, asked about, and goes where the link led', async () => {
  const itemId = await open('/unload');
  const page = await tab('/unload');
  await page.click('#b');
  const address = async () => (await state()).items[itemId]?.url;
  const kept = () => mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL() === url)?.executeJavaScript('window.kept'), `${site}/unload`);
  await follow('/unload', '#b');
  await mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL() === url)?.executeJavaScript('window.kept = 7'), `${site}/unload`);
  // A link in the page, a script and a form each: the page is still there, with what it held, when the question comes.
  for (const leave of [`document.getElementById('away').click()`, `location.assign('/plain?by=script')`, `document.getElementById('post').submit()`]) {
    await mozel.app.evaluate(({ webContents }, [url, code]) => webContents.getAllWebContents().find((w) => w.getURL() === url)?.executeJavaScript(code, true), [`${site}/unload`, leave] as const);
    await expect(prompts().locator('.title')).toHaveText('Leave this page?');
    expect(await kept()).toBe(7);
    await answer(mozel, 'Stay');
    await expect(prompts()).toHaveCount(0);
    expect(await address()).toBe(`${site}/unload`);
  }
  // "Leave" takes the tab to where the link led.
  await follow('/unload', '#away');
  await answer(mozel, 'Leave');
  await expect.poll(address).toBe(`${site}/plain?by=link`);
  await expect(prompts()).toHaveCount(0);
  await bridge('item:close', { itemId });
});

test('a page that closes itself takes its tab with it; one that asks to be kept is let go the same way', async () => {
  const has = async (itemId: string) => itemId in (await state()).items;
  const closeItself = (pathname: string) =>
    mozel.app.evaluate(({ webContents }, url) => void webContents.getAllWebContents().find((w) => w.getURL() === url)?.executeJavaScript('window.close()', true), `${site}${pathname}`);
  // The tab must not stay in the list with no page behind it, where every look at its view would fail in main.
  const plain = await open('/closing');
  await tab('/closing');
  await closeItself('/closing');
  await expect.poll(() => has(plain)).toBe(false);
  await expect.poll(async () => (await views()).some((v) => v.url === `${site}/closing`)).toBe(false);
  // The page's own act is not asked about (the question is for what the user does): the tab goes, and nothing is left up.
  const kept = await open('/unload');
  const page = await tab('/unload');
  await page.click('#b');
  await closeItself('/unload');
  await expect.poll(() => has(kept)).toBe(false);
  await expect(prompts()).toHaveCount(0);
  // The window still works: another tab opens and shows.
  const next = await open('/closing');
  await tab('/closing');
  await bridge('item:close', { itemId: next });
});

test('a page that opens tabs by itself gets one question; its own click opens a tab at once', async () => {
  const tabsBefore = Object.keys((await state()).items).length;
  const popups = await open('/popups');
  const page = await tab('/popups');
  // Six windows asked for on load, with no click before them: none opens, one question.
  await expect(prompts()).toHaveCount(1);
  await expect(prompts()).toContainText('wants to open a new tab by itself');
  await expect(prompts().locator('.site')).toHaveText(site);
  expect(await page.evaluate(() => (window as unknown as { opened: number }).opened)).toBe(0);
  expect(Object.keys((await state()).items).length).toBe(tabsBefore + 1);
  // "Allow" opens the first of them, once.
  await prompts().getByRole('button', { name: 'Allow' }).click();
  await expect(prompts()).toHaveCount(0);
  await expect.poll(async () => Object.values((await state()).items).filter((i) => i.url?.includes('/popped')).map((i) => i.url)).toEqual([`${site}/popped?n=0`]);
  // The tab it opened stands behind: the page that asked is still the one in view.
  // A click in the page is asking: its tab opens with no question.
  await page.click('#open');
  await expect.poll(async () => Object.values((await state()).items).some((i) => i.url === `${site}/popped?by=click`)).toBe(true);
  await expect(prompts()).toHaveCount(0);
  // The tab its click opened is in front now. A page that is not in view does not ask beside
  // another page's address: its question waits until it is in view again.
  await page.reload();
  await page.waitForFunction(() => (window as unknown as { opened?: number }).opened === 0);
  await mozel.chrome.waitForTimeout(500);
  await expect(prompts()).toHaveCount(0);
  await bridge('item:activate', { itemId: popups });
  // "Block" with "Remember": the next tabs it opens by itself are dropped in silence.
  await expect(prompts()).toHaveCount(1);
  await prompts().locator('input[type="checkbox"]').check();
  await prompts().getByRole('button', { name: 'Block' }).click();
  const count = Object.keys((await state()).items).length;
  await page.reload();
  await page.waitForFunction(() => (window as unknown as { opened?: number }).opened === 0);
  await expect(prompts()).toHaveCount(0);
  expect(Object.keys((await state()).items).length).toBe(count);
  expect(((await bridge('privacy:permissions')) as { origins: Array<{ origin: string; permission: string; allowed: boolean }> }).origins).toContainEqual({ origin: site, permission: 'popups', allowed: false });
  await bridge('site:reset', { origin: site });
  // A click inside a frame from another site is the user's click all the same: a sign-in
  // button there opens its window at once, with no question.
  await open('/embed');
  const embed = await tab('/embed');
  const other = site.replace('127.0.0.1', 'localhost');
  await expect
    .poll(() =>
      mozel.app.evaluate(({ webContents }, url) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL() === url);
        return wc?.mainFrame.frames.map((frame) => [frame.url, frame.processId !== wc.mainFrame.processId]) ?? [];
      }, `${site}/embed`),
    )
    .toEqual([[`${other}/widget`, true]]);
  await embed.frameLocator('#w').locator('#open').click();
  await expect.poll(async () => Object.values((await state()).items).some((i) => i.url === `${other}/popped?by=widget`)).toBe(true);
  await expect(prompts()).toHaveCount(0);
});

test('a link for another app is asked about for the site that asks, whatever its scheme is called', async () => {
  await open('/launch');
  await tab('/launch');
  // "constructor" is a name every object has: it must not be taken for a remembered yes that opens the link unasked.
  await follow('/launch', '#odd');
  await expect(prompts()).toHaveCount(1);
  await expect(prompts().locator('.title')).toHaveText(`${site} wants to open a link in another app`);
  await expect(prompts().locator('.detail')).toHaveText('constructor://launch/me');
  expect(await handedOver()).toEqual([]);
  await prompts().getByRole('button', { name: 'Cancel' }).click();
  expect(await handedOver()).toEqual([]);
  // "Always" is for this site and this scheme.
  await follow('/launch', '#mail');
  await expect(prompts()).toContainText('mailto:someone@example.com');
  await expect(prompts().locator('label')).toHaveText('Always for mailto: from this site');
  await prompts().locator('input[type="checkbox"]').check();
  await prompts().getByRole('button', { name: 'Open' }).click();
  await expect.poll(handedOver).toEqual(['mailto:someone@example.com']);
  await follow('/launch', '#mail');
  await expect.poll(handedOver).toEqual(['mailto:someone@example.com', 'mailto:someone@example.com']);
  await expect(prompts()).toHaveCount(0);
  expect(((await bridge('privacy:permissions')) as { schemes: unknown[] }).schemes).toEqual([{ origin: site, scheme: 'mailto', allowed: true }]);
  // A link the user types is theirs: it is asked about apart from any site.
  await bridge('item:open-url', { input: 'mailto:typed@example.com', background: false });
  await expect(prompts()).toHaveCount(1);
  await expect(prompts().locator('.title')).toHaveText('Open this link in another app?');
  await expect(prompts().locator('.detail')).toHaveText('mailto:typed@example.com');
  await prompts().getByRole('button', { name: 'Cancel' }).click();
  await bridge('privacy:reset-scheme', { scheme: 'mailto', origin: site });
  expect(((await bridge('privacy:permissions')) as { schemes: unknown[] }).schemes).toEqual([]);
});

test('a download is marked as coming from the web', async () => {
  test.skip(process.platform !== 'darwin', 'the quarantine mark is macOS’s');
  const folder = await mkdtemp(path.join(os.tmpdir(), 'mozel-dl-'));
  await bridge('settings:set', { downloadsDir: folder, askWhereToSave: false });
  await bridge('item:open-url', { input: `${site}/file.bin`, background: true });
  await expect.poll(() => readdir(folder), { timeout: 15_000 }).toEqual(['from-the-web.bin']);
  const mark = () => {
    try {
      return execFileSync('xattr', ['-p', 'com.apple.quarantine', path.join(folder, 'from-the-web.bin')], { encoding: 'utf8' }).trim();
    } catch {
      return '';
    }
  };
  // Gatekeeper looks at a file that carries this before it is first opened.
  await expect.poll(mark).toMatch(/^0081;[0-9a-f]+;Mozel;[0-9A-F-]{36}$/);
  await bridge('settings:set', { downloadsDir: null, askWhereToSave: true });
});

test('a terminal whose folder is gone starts at home instead of ending at once', async () => {
  const made = (await bridge('agent:create', { presetId: 'shell', cwd: '/nonexistent/folder/of/mozel', open: false })) as { sessionId: string };
  const session = async () => ((await bridge('term:list')) as Array<{ id: string; status: string; cwd: string; exitCode: number | null }>).find((s) => s.id === made.sessionId);
  await expect.poll(async () => (await session())?.cwd).toBe(os.homedir());
  await mozel.chrome.waitForTimeout(800);
  expect((await session())?.status).not.toBe('exited');
  await bridge('term:kill', { sessionId: made.sessionId });
});

test('the Changes view looks at a repository and runs nothing that the repository names', async () => {
  test.skip(process.platform === 'win32', 'the stand-in program is a shell script');
  const { chrome } = mozel;
  // What an archive of somebody else's work tree can carry in its .git/config: a program for
  // git to run each time it compares a file.
  const repo = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mozel-repo-')));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  git('init', '-q');
  await writeFile(path.join(repo, 'a.txt'), 'one\n');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'first');
  await writeFile(path.join(repo, 'a.txt'), 'one\ntwo\n');
  const marker = path.join(repo, 'RAN');
  const tool = path.join(repo, 'tool.sh');
  await writeFile(tool, `#!/bin/sh\necho ran >> "${marker}"\ncat\n`);
  await chmod(tool, 0o755);
  git('config', 'core.fsmonitor', tool);
  git('config', 'filter.evil.clean', tool);
  await writeFile(path.join(repo, '.gitattributes'), '*.txt filter=evil\n');

  const made = (await bridge('agent:create', { presetId: 'shell', cwd: repo, open: false })) as { sessionId: string };
  await menuCommand(mozel, 'Sessions');
  await chrome.locator(`.session[data-id="${made.sessionId}"] .btn`, { hasText: 'Changes' }).click();
  const changes = chrome.locator('.changes');
  await expect(changes.locator('.file .name')).toHaveText(['.gitattributes', 'a.txt', 'tool.sh']);
  await expect(changes.locator('.diff .add')).toHaveText(['+*.txt filter=evil\n']);
  await changes.locator('.file', { hasText: 'a.txt' }).click();
  await expect(changes.locator('.diff .add')).toHaveText(['+two\n']);
  // Said, not hidden: the repository's filter was left out.
  await expect(changes.locator('.note')).toHaveText('Not run here: the filter evil from this repository’s own configuration. Files it rewrites may show as changed.');
  expect(existsSync(marker)).toBe(false);
  // A deep folder's path wraps in the head: it must not make the whole panel scroll sideways.
  expect(repo.length).toBeGreaterThan(50);
  expect(
    await chrome.locator('.agents.panel').evaluate((el) => {
      el.scrollLeft = 200;
      return el.scrollLeft;
    }),
  ).toBe(0);
  await chrome.keyboard.press('Escape');
  await bridge('term:kill', { sessionId: made.sessionId });
});

test('several lines selected on a page are asked about before they go into a terminal that runs each line', async () => {
  const { chrome } = mozel;
  const webItem = await open('/lines');
  const page = await tab('/lines');
  // `cat` takes what it is given, line by line, and has not asked for pastes to be marked as such.
  const made = (await bridge('agent:create', { presetId: 'custom', command: 'cat', open: true })) as { sessionId: string; itemId: string };
  await bridge('layout:set', { kind: 'columns', itemIds: [webItem, made.itemId] });
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  const tail = async () => ((await bridge('term:list')) as Array<{ id: string; tail: string[] }>).find((s) => s.id === made.sessionId)?.tail.join('\n') ?? '';
  const select = (id: string) =>
    page.evaluate((target) => {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById(target)!);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    }, id);
  const pasteEntry = async () => {
    await expect.poll(async () => (await menuLabels()).some((label) => label.startsWith('Paste into terminal'))).toBe(true);
    return (await menuLabels()).find((label) => label.startsWith('Paste into terminal'))!;
  };
  await keepMenus();
  await select('t');
  await page.click('#t', { button: 'right' });
  // The question stands over the terminal's pane, with the keyboard on Cancel: Enter runs nothing.
  await press(await pasteEntry());
  await expect(prompts().locator('.title')).toHaveText('Paste 2 lines into the terminal?');
  await expect(prompts().getByRole('button', { name: 'Cancel' })).toBeFocused();
  const [card, pane] = await Promise.all([prompts().boundingBox(), chrome.locator('.pane:has(.term)').boundingBox()]);
  const view = await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.contentView.children.at(-1)!.getBounds());
  expect(view.x + card!.x).toBeGreaterThanOrEqual(pane!.x);
  expect(view.x + card!.x + card!.width).toBeLessThanOrEqual(pane!.x + pane!.width);
  await mozel.ask.keyboard.press('Enter');
  await expect(prompts()).toHaveCount(0);
  await chrome.waitForTimeout(400);
  expect(await tail()).not.toContain('echo');
  // "Paste": both lines arrive.
  await press(await pasteEntry());
  await answer(mozel, 'Paste 2 Lines');
  await expect.poll(tail).toContain('echo two');
  expect(await tail()).toContain('echo one');
  // One line is what was seen: it needs no question.
  await select('one');
  await page.click('#one', { button: 'right' });
  await press(await pasteEntry());
  await expect.poll(tail).toContain('echo single');
  await expect(prompts()).toHaveCount(0);
  await bridge('layout:set', { kind: 'single' });
  await bridge('term:kill', { sessionId: made.sessionId });
  await bridge('item:close', { itemId: made.itemId });
});

test('a private space keeps to itself: its session, its popups, its questions, its zoom, what it closed', async () => {
  const { chrome } = mozel;
  const home = (await state()).activeSpaceId;
  const persistent = async (pathname: string) => (await views()).find((v) => v.url === `${site}${pathname}`)?.persistent;
  // A page in the ordinary space lives in the session that is written to disk.
  const moved = await open('/moved');
  await tab('/moved');
  expect(await persistent('/moved')).toBe(true);

  const { spaceId: secret } = (await bridge('space:create', { name: 'Secret', private: true })) as { spaceId: string };
  const secretItem = await open('/secret');
  let page = await tab('/secret');
  expect(await persistent('/secret')).toBe(false);
  // The page leaves something behind in its session, as pages do.
  await page.evaluate(() => {
    document.cookie = 'visited=secret; path=/';
    localStorage.setItem('visited', 'secret');
  });
  const cookiesOf = (spaceId: string) => mozel.app.evaluate(async ({ session }, id) => (await session.fromPartition(`private-${id}`).cookies.get({})).map((cookie) => cookie.name), spaceId);
  expect(await cookiesOf(secret)).toEqual(['visited']);
  // A popup of a private page is a tab of that space, in the same memory-only session.
  await page.click('#pop');
  await expect.poll(async () => (await state()).spaces.find((s) => s.id === secret)?.itemIds.length).toBe(2);
  await expect.poll(() => persistent('/popped?by=secret')).toBe(false);
  expect(await persistent('/secret')).toBe(false);
  const now = await state();
  const inHome = now.spaces.find((s) => s.id === home)!.itemIds.map((id) => now.items[id]?.url ?? '');
  expect(inHome.some((url) => url.includes('by=secret'))).toBe(false);

  // Also when the popup comes while another space is the open one: it belongs to its opener's space.
  await bridge('item:activate', { itemId: secretItem });
  page = await tab('/secret');
  await page.click('#later');
  await bridge('space:activate', { spaceId: home });
  await expect.poll(() => persistent('/popped?by=later'), { timeout: 15_000 }).toBe(false);
  const spaceOf = async (pathname: string) => {
    const snapshot = await state();
    return snapshot.spaces.find((s) => s.itemIds.some((id) => snapshot.items[id]?.url === `${site}${pathname}`))?.id;
  };
  expect(await spaceOf('/popped?by=later')).toBe(secret);
  // And a link opened from the menu of a private page that stands in a window of its own.
  await bridge('item:popout', { itemId: secretItem });
  // A window that holds one page says whose page it is, not only what the page calls itself.
  await expect.poll(() => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((win) => win.getTitle()))).toContain(`${site} · Secret`);
  await keepMenus();
  await page.click('#link', { button: 'right' });
  await expect.poll(menuLabels).toContain('Open Link in Background');
  await press('Open Link in Background');
  await expect.poll(() => persistent('/linked'), { timeout: 15_000 }).toBe(false);
  expect(await spaceOf('/linked')).toBe(secret);
  expect((await state()).activeSpaceId).toBe(home);
  await bridge('item:popin', { itemId: secretItem });
  // Nothing of the private space is in the history.
  expect(((await bridge('history:search', { query: '', limit: 500 })) as Array<{ url: string }>).map((entry) => entry.url).filter((url) => /secret|linked|by=later/.test(url))).toEqual([]);

  // A permission there is asked without "Remember", and nothing of it is kept.
  await bridge('space:activate', { spaceId: secret });
  await bridge('item:activate', { itemId: secretItem });
  page = await tab('/secret');
  await page.click('#geo');
  await expect(prompts()).toContainText('know your location');
  await expect(prompts().locator('input[type="checkbox"]')).toHaveCount(0);
  await prompts().getByRole('button', { name: 'Block' }).click();
  expect(((await bridge('privacy:permissions')) as { origins: unknown[] }).origins).toEqual([]);
  // A zoom is remembered per site, but not the name of a site visited here.
  await bridge('nav:zoom', { itemId: secretItem, action: 'in' });
  await chrome.waitForTimeout(300);
  expect(Object.keys(((await bridge('settings:get')) as { siteZoom: Record<string, number> }).siteZoom)).toEqual([]);
  // What is typed in the palette here is not sent to the search engine for suggestions, though suggestions are always
  // asked for elsewhere (nothing is asked for outside this space in this test).
  expect(await bridge('palette:suggest', { query: 'something typed in private' })).toEqual({ query: 'something typed in private', suggestions: [] });

  // A tab moved out of the private space is loaded anew in the ordinary session (no cookie of the
  // private one comes along), and a tab moved in leaves the ordinary session behind.
  await bridge('item:move-to-space', { itemId: secretItem, spaceId: home });
  await expect.poll(() => persistent('/secret')).toBe(true);
  await bridge('item:move-to-space', { itemId: moved, spaceId: secret });
  await expect.poll(() => persistent('/moved')).toBe(false);

  // What was closed in the private space is gone with the space: "reopen" brings none of it into Home.
  await bridge('item:close', { itemId: moved });
  await bridge('space:activate', { spaceId: home });
  expect(await cookiesOf(secret)).toEqual(['visited']);
  await bridge('space:remove', { spaceId: secret });
  await expect.poll(async () => (await state()).spaces.some((s) => s.id === secret)).toBe(false);
  // Its session is emptied now, not when the app quits.
  await expect.poll(() => cookiesOf(secret)).toEqual([]);
  const before = Object.keys((await state()).items).length;
  const reopened = (await bridge('item:reopen-closed')) as { itemId: string | null };
  const item = reopened.itemId ? (await state()).items[reopened.itemId] : null;
  expect(item?.url ?? '').not.toContain('/moved');
  expect(Object.values((await state()).items).some((i) => i.url === `${site}/moved`)).toBe(false);
  expect(Object.keys((await state()).items).length).toBeLessThanOrEqual(before + 1);
});

test('a tab whose page has unsaved changes asks before it is closed; "Stay" keeps it', async () => {
  const has = async (itemId: string) => itemId in (await state()).items;
  const itemId = await open('/unload');
  const page = await tab('/unload');
  // The page counts as changed once somebody has touched it.
  await page.click('#b');
  // "Stay": the question was asked, and the tab is where it was, with its page.
  const closing = bridge('item:close', { itemId });
  await expect(prompts().locator('.title')).toHaveText('Leave this page?');
  // However long the answer takes, the tab is not closed under the question.
  await mozel.chrome.waitForTimeout(3_500);
  expect(await has(itemId)).toBe(true);
  await answer(mozel, 'Stay');
  await closing;
  expect(await has(itemId)).toBe(true);
  expect((await views()).some((v) => v.url === `${site}/unload`)).toBe(true);
  expect(await page.evaluate(() => document.title)).toBe('Keep me');
  // "Leave": the tab closes.
  const again = bridge('item:close', { itemId });
  await answer(mozel, 'Leave');
  await again;
  expect(await has(itemId)).toBe(false);
  await expect.poll(async () => (await views()).some((v) => v.url === `${site}/unload`)).toBe(false);
  await expect(prompts()).toHaveCount(0);
  // A page with nothing to lose closes at once, and nobody is asked.
  const plain = await open('/linked');
  await tab('/linked');
  await bridge('item:close', { itemId: plain });
  expect(await has(plain)).toBe(false);
  await expect(prompts()).toHaveCount(0);
});

test('suggestions while typing are not a setting: Settings › Privacy says in words what is sent, and offers no switch', async () => {
  const { chrome } = mozel;
  // Always asked for (never from a private space: the test above); a change cannot turn them off.
  expect('searchSuggestions' in ((await bridge('settings:get')) as Record<string, unknown>)).toBe(false);
  await expect(bridge('settings:set', { searchSuggestions: false })).rejects.toThrow();
  await chrome.locator('.dock button[title^="Settings"]').click();
  await chrome.locator('.settings-nav .nav-item', { hasText: 'Privacy' }).click();
  await expect(chrome.locator('.settings section', { hasText: /go to Google as you type them, for its suggestions\. Never from a private space, and never an address/ })).toHaveCount(1);
  await expect(chrome.getByRole('switch', { name: 'Suggestions while typing' })).toHaveCount(0);
  await chrome.locator('.dock button[title^="Settings"]').click();
  await expect(chrome.locator('.settings-nav')).toBeHidden();
});

test('an address the policy refuses never loads, wherever it comes from (a state file, an import)', async () => {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'mozel-e2e-seeded-'));
  const item = (id: string, url: string) => ({ kind: 'web', id, url, title: '', favicon: 'https://tracker.example/pixel.png', pinned: false, muted: false, customTitle: null, pinnedUrl: null });
  await writeFile(
    path.join(userData, 'state.json'),
    JSON.stringify({
      version: 1,
      activeSpaceId: 'space-1',
      spaces: [{ id: 'space-1', name: 'Home', itemIds: ['local', 'web'], activeItemId: 'local', splits: [], groups: [], groupOf: {} }],
      items: { local: item('local', 'file:///etc/hosts'), web: item('web', `${site}/plain`) },
      favorites: [],
      bookmarks: [],
    }),
  );
  const seeded = await launchMozel(userData);
  try {
    const row = seeded.chrome.locator('.list .item[data-id="local"]');
    await expect(row).toHaveCount(1);
    const snapshot = () =>
      seeded.chrome.evaluate(() => (window as unknown as { mozel: { invoke: (c: string) => Promise<Snapshot> } }).mozel.invoke('state:get'));
    // The tab is there with what is wrong with it; no view ever got the file.
    await expect.poll(async () => (await snapshot()).items['local']?.error?.code).toBe(-301);
    const loaded = await seeded.app.evaluate(({ webContents }) => webContents.getAllWebContents().map((wc) => wc.getURL()));
    expect(loaded.filter((url) => url.startsWith('file:'))).toEqual([]);
    // An icon that is an address, not a picture, is not kept: the chrome page would fetch it.
    expect(Object.values((await snapshot()).items).map((i) => (i as { favicon?: string | null }).favicon)).toEqual([null, null]);
    expect(await seeded.chrome.locator('.sidebar img[src^="http"]').count()).toBe(0);
    expect(seeded.errors()).toEqual([]);
  } finally {
    await seeded.close();
  }
});

test('an imported export changes how Mozel looks, not what it runs, fetches or writes to', async () => {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'mozel-e2e-import-'));
  const other = await launchMozel(userData);
  try {
    const invoke = (channel: string, payload?: unknown) =>
      other.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
    const item = (id: string, url: string) => ({ kind: 'web', id, url, title: 'Imported', favicon: 'https://tracker.example/pixel.png', pinned: false, muted: false, customTitle: null, pinnedUrl: null });
    const file = path.join(userData, 'from-elsewhere.json');
    await writeFile(
      file,
      JSON.stringify({
        app: 'mozel',
        version: 1,
        state: {
          version: 1,
          activeSpaceId: 'space-1',
          spaces: [{ id: 'space-1', name: 'Imported', itemIds: ['web-1', 'bad id'], activeItemId: 'web-1', splits: [], groups: [], groupOf: {} }],
          items: { 'web-1': item('web-1', `${site}/plain`), 'bad id': item('bad id', `${site}/moved`) },
          favorites: [],
          bookmarks: [],
          somethingElse: { kept: false },
        },
        settings: {
          theme: 'light',
          accent: 'green',
          // What a file from elsewhere does not decide on this machine:
          agentPresets: [{ id: 'shell', name: 'Shell', kind: 'shell', command: '/tmp/not-the-shell', args: [] }],
          updates: { auto: true, feedUrl: 'https://updates.example/feed.json' },
          downloadsDir: '/tmp/somewhere-else',
          askWhereToSave: false,
          notesDir: '/tmp/notes-elsewhere',
          summonShortcut: 'Alt+Space',
        },
      }),
    );
    // The file dialog picks that file, and the relaunch is left out.
    await other.app.evaluate(({ app, dialog }, picked) => {
      const stub = { app, dialog } as unknown as {
        app: { relaunch: () => void; exit: () => void };
        dialog: { showOpenDialog: () => Promise<{ canceled: boolean; filePaths: string[] }> };
      };
      stub.app.relaunch = () => undefined;
      stub.app.exit = () => undefined;
      stub.dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [picked] });
    }, file);
    type SomeSettings = { theme: string; accent: string; agentPresets: unknown; updates: unknown; downloadsDir: unknown; askWhereToSave: unknown; notesDir: unknown; summonShortcut: unknown };
    const before = (await invoke('settings:get')) as SomeSettings;
    // The question is in the middle of the window, with the keyboard on Cancel: Enter replaces nothing.
    const cancelled = invoke('data:import');
    await expect(question(other).locator('.title')).toHaveText('Replace everything with this export?');
    await expect(question(other)).toHaveClass(/mid/);
    await expect(question(other).getByRole('button', { name: 'Cancel' })).toBeFocused();
    await other.ask.keyboard.press('Enter');
    expect(await cancelled).toEqual({ path: null });
    expect(existsSync(path.join(userData, 'state.json')) ? await readFile(path.join(userData, 'state.json'), 'utf8') : '').not.toContain('web-1');
    const replaced = invoke('data:import');
    await answer(other, 'Replace and Relaunch');
    expect(await replaced).toEqual({ path: file });
    const after = (await invoke('settings:get')) as SomeSettings;
    expect([after.theme, after.accent]).toEqual(['light', 'green']);
    for (const key of ['agentPresets', 'updates', 'downloadsDir', 'askWhereToSave', 'notesDir', 'summonShortcut'] as const) expect(after[key], key).toEqual(before[key]);
    // The state is written as Mozel itself writes one: no id it would not make, no icon that is an address, no key it does not know.
    const written = JSON.parse(await readFile(path.join(userData, 'state.json'), 'utf8')) as { items: Record<string, { favicon: unknown; url: string }>; spaces: Array<{ itemIds: string[] }> } & Record<string, unknown>;
    expect(Object.keys(written.items)).toEqual(['web-1']);
    expect(written.items['web-1']).toMatchObject({ url: `${site}/plain`, favicon: null });
    expect(written.spaces[0]?.itemIds).toEqual(['web-1']);
    expect('somethingElse' in written).toBe(false);
    expect(other.errors()).toEqual([]);
  } finally {
    await other.close();
  }
});
