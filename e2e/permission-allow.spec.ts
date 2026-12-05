// A site's request, answered with Allow, gives the page what it asked for; Block gives it nothing. The microphone and
// the camera (made-up devices, `--use-fake-device-for-media-stream`; the app's own handler answers, nothing fakes the
// question), notifications, a position (stood in for through the DevTools protocol), the screen through Mozel's own
// card that chooses what the page may see (the screens and windows are stood in for: nothing of this Mac's screen is
// read), in a tab, a split, a tab in a window of its own and a private space. macOS's own answers for the devices and
// the screen are stood in for (`MOZEL_SYSTEM_ACCESS`), so that no test brings macOS's question up on this Mac.
import http from 'node:http';
import { expect, test } from '@playwright/test';
import { launchMozel, question, type App } from './helpers.ts';

let mozel: App;
let site = '';
let server: http.Server;

// Each call says what it got in the page's title and in its answer: the stream's state and device, or the error's name.
const PAGE = `<!doctype html><title>Probe</title><body style="margin:0"><button id="go" style="position:fixed;left:20px;top:20px;width:200px;height:80px" onclick="run(window.next)">Go</button><script>
window.run = async (what) => {
  const say = (s) => { document.title = s; return s; };
  try {
    if (what === 'mic') { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); const t = s.getAudioTracks()[0]; const said = say('mic ' + t.readyState); return said; }
    if (what === 'cam') { const s = await navigator.mediaDevices.getUserMedia({ video: true }); return say('cam ' + s.getVideoTracks()[0].readyState); }
    if (what === 'devices') { const d = await navigator.mediaDevices.enumerateDevices(); return say('devices ' + d.filter((x) => x.kind === 'audioinput' && x.label !== '').length); }
    if (what === 'query') { const m = await navigator.permissions.query({ name: 'microphone' }); const c = await navigator.permissions.query({ name: 'camera' }); return say('query ' + m.state + ' ' + c.state); }
    if (what === 'note') return say('note ' + (await Notification.requestPermission()));
    if (what === 'geo') { const p = await new Promise((ok, no) => navigator.geolocation.getCurrentPosition(ok, no, { timeout: 8000 })); return say('geo ' + p.coords.latitude); }
    if (what === 'screen') { const s = await navigator.mediaDevices.getDisplayMedia({ video: true }); return say('screen ' + s.getVideoTracks()[0].readyState); }
    if (what === 'desktop') { const s = await navigator.mediaDevices.getUserMedia({ video: { mandatory: { chromeMediaSource: 'desktop' } } }); return say('desktop ' + s.getVideoTracks()[0].readyState); }
    return say('unknown');
  } catch (e) { return say(what + ' ' + e.name); }
};
</script></body>`;

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const open = async (pathname: string): Promise<string> => {
  const { itemId } = (await bridge('item:open-url', { input: `${site}${pathname}`, background: false })) as { itemId: string };
  await expect.poll(() => mozel.app.windows().some((p) => p.url() === `${site}${pathname}`), { timeout: 15_000 }).toBe(true);
  return itemId;
};
/**
 * The page at `pathname` runs a call as a click would (with the user's gesture, as getDisplayMedia needs): its answer
 * comes once the page has it, so a question is answered while it waits.
 */
const run = (pathname: string, what: string): Promise<string> =>
  mozel.app.evaluate(({ webContents }, [url, call]) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL() === url);
    if (!page) throw new Error(`no page at ${url}`);
    return page.executeJavaScript(`run(${JSON.stringify(call)})`, true) as Promise<string>;
  }, [`${site}${pathname}`, what] as const);
/** What the page at `pathname` says in its title. */
const titleOf = (pathname: string): Promise<string> =>
  mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((one) => one.getURL() === url)?.getTitle() ?? '', `${site}${pathname}`);
/**
 * The page at `pathname` runs a call from a real press on its button (mouse down and up handed to the page as input,
 * which main hears as the user's): what getDisplayMedia needs, and what a request for the screen is held to. Its answer
 * is waited for with the function returned, so that a question is answered meanwhile.
 */
const pressRun = async (pathname: string, what: string): Promise<() => Promise<string>> => {
  await mozel.app.evaluate(async ({ webContents }, [url, call]) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL() === url)!;
    const box = (await page.executeJavaScript(`(() => { window.next = ${JSON.stringify(call)}; document.title = 'waiting'; const r = document.getElementById('go').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`, false)) as { x: number; y: number };
    page.sendInputEvent({ type: 'mouseDown', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    page.sendInputEvent({ type: 'mouseUp', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  }, [`${site}${pathname}`, what] as const);
  return async () => {
    await expect.poll(() => titleOf(pathname), { timeout: 15_000 }).toMatch(new RegExp(`^${what} `));
    return titleOf(pathname);
  };
};
/** Loads the page again: what it was allowed this time goes with it. */
const reload = async (pathname: string): Promise<void> => {
  await mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((one) => one.getURL() === url)?.reload(), `${site}${pathname}`);
  await expect.poll(() => mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((one) => one.getURL() === url)?.executeJavaScript('typeof window.run', false) ?? null, `${site}${pathname}`)).toBe('function');
};
const card = () => question(mozel);
const title = () => card().locator('.title');
const press = (name: string) => card().getByRole('button', { name, exact: true }).click();
/** What the app handed to the system to open (System Settings' panes), recorded instead of opened. */
const opened = () => mozel.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened);
const setAccess = (text: string) => mozel.app.evaluate((_electron, value) => void (process.env['MOZEL_SYSTEM_ACCESS'] = value), text);

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  site = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  mozel = await launchMozel(undefined, {
    args: ['--use-mock-keychain', '--use-fake-device-for-media-stream'],
    env: {
      MOZEL_SYSTEM_ACCESS: 'microphone=granted,camera=granted,screen=granted',
      MOZEL_SHARE_SOURCES: JSON.stringify([
        { id: 'screen:1:0', name: 'Screen 1' },
        { id: 'window:4242:0', name: 'Groceries' },
      ]),
    },
  });
  // The devices are made-up ones: where they were not, nothing here would be run.
  expect(await mozel.app.evaluate(({ app }) => app.commandLine.hasSwitch('use-fake-device-for-media-stream'))).toBe(true);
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
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a microphone allowed once is the page’s while it stays: the stream is live, nothing is asked again, the devices have names; the next page asks again, and Block gives nothing', async () => {
  await open('/mic');
  const got = run('/mic', 'mic');
  await expect(title()).toHaveText(`${site} wants to use your camera or microphone (microphone)`);
  await press('Allow');
  expect(await got).toBe('mic live');
  // The same page asks again (a site that opens the microphone a second time, to choose a device): no question.
  const again = run('/mic', 'mic');
  expect(await Promise.race([again, new Promise<string>((resolve) => setTimeout(() => resolve('asked again'), 3000))])).toBe('mic live');
  await expect(card()).toHaveCount(0);
  // It may say which microphones there are, and it is told that it may use one (the camera is still not allowed).
  expect(await run('/mic', 'devices')).not.toBe('devices 0');
  expect(await run('/mic', 'query')).toBe('query granted denied');
  // The page is loaded again: what it was allowed went with the page before.
  await reload('/mic');
  expect(await run('/mic', 'query')).toBe('query denied denied');
  const third = run('/mic', 'mic');
  await expect(title()).toHaveText(`${site} wants to use your camera or microphone (microphone)`);
  await press('Block');
  expect(await third).toBe('mic NotAllowedError');
  await expect(card()).toHaveCount(0);
});

test('the camera: Allow gives a live stream; a microphone remembered for the site does not let the camera in', async () => {
  await open('/cam');
  const mic = run('/cam', 'mic');
  await expect(title()).toHaveText(`${site} wants to use your camera or microphone (microphone)`);
  await card().getByRole('checkbox').check();
  await press('Allow');
  expect(await mic).toBe('mic live');
  // Remembered: the microphone is the site's from now on, also for a page loaded anew.
  await reload('/cam');
  expect(await run('/cam', 'mic')).toBe('mic live');
  await expect(card()).toHaveCount(0);
  // The camera is asked for by itself.
  const cam = run('/cam', 'cam');
  await expect(title()).toHaveText(`${site} wants to use your camera or microphone (camera)`);
  await press('Allow');
  expect(await cam).toBe('cam live');
  // Blocked, the camera gives nothing.
  await reload('/cam');
  const blocked = run('/cam', 'cam');
  await expect(title()).toHaveText(`${site} wants to use your camera or microphone (camera)`);
  await press('Block');
  expect(await blocked).toBe('cam NotAllowedError');
  expect((await bridge('privacy:permissions')) as { origins: unknown[] }).toMatchObject({ origins: [{ origin: site, permission: 'microphone', allowed: true }] });
  await bridge('site:reset', { origin: site });
});

test('macOS’s own answer comes after the yes: refused, the page gets nothing and a card says where to allow it; asked for the first time, the stream waits for it', async () => {
  await setAccess('microphone=denied,camera=granted,screen=granted');
  await open('/system');
  const refused = run('/system', 'mic');
  await expect(title()).toHaveText(`${site} wants to use your camera or microphone (microphone)`);
  await press('Allow');
  await expect(title()).toHaveText('macOS does not let Mozel use the microphone');
  await expect(card().locator('.detail')).toHaveText('Allow Mozel under Privacy & Security › Microphone in System Settings, then try again.');
  await expect(card().getByRole('button')).toHaveText(['Not Now', 'Open System Settings']);
  expect(await refused).toBe('mic NotAllowedError');
  await press('Open System Settings');
  await expect(card()).toHaveCount(0);
  expect(await opened()).toEqual(['x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone']);
  // Never asked yet: macOS is asked once the user said yes, and the stream comes with its answer.
  await setAccess('microphone=ask:granted,camera=granted,screen=granted');
  await reload('/system');
  const asked = run('/system', 'mic');
  await expect(title()).toHaveText(`${site} wants to use your camera or microphone (microphone)`);
  await press('Allow');
  expect(await asked).toBe('mic live');
  await expect(card()).toHaveCount(0);
  await setAccess('microphone=granted,camera=granted,screen=granted');
});

test('notifications: Allow lets the page show them, and Block does not', async () => {
  await open('/note');
  const allowed = run('/note', 'note');
  await expect(title()).toHaveText(`${site} wants to show notifications`);
  await press('Allow');
  expect(await allowed).toBe('note granted');
  await reload('/note');
  const blocked = run('/note', 'note');
  await expect(title()).toHaveText(`${site} wants to show notifications`);
  await press('Block');
  expect(await blocked).toBe('note denied');
});

test('a position: Allow gives it to the page, Block does not', async () => {
  await open('/geo');
  // Where this Mac is, stood in for: the position comes from the engine's own override, after the app's answer.
  await mozel.app.evaluate(async ({ webContents }, url) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL() === url)!;
    if (!page.debugger.isAttached()) page.debugger.attach('1.3');
    await page.debugger.sendCommand('Emulation.setGeolocationOverride', { latitude: 35.68, longitude: 139.76, accuracy: 10 });
  }, `${site}/geo`);
  const allowed = run('/geo', 'geo');
  await expect(title()).toHaveText(`${site} wants to know your location`);
  await press('Allow');
  expect(await allowed).toBe('geo 35.68');
  await reload('/geo');
  const blocked = run('/geo', 'geo');
  await expect(title()).toHaveText(`${site} wants to know your location`);
  await press('Block');
  expect(await blocked).toMatch(/^geo /);
  expect(await blocked).not.toBe('geo 35.68');
});

test('the screen: after Allow, Mozel’s card lists what the page may see, and the row pressed is what it gets; Cancel and Block give nothing; without macOS’s leave only the tab is offered', async () => {
  await open('/share');
  // (Each request comes from a press on the page: getDisplayMedia needs one, and Mozel asks about the screen only after one.)
  const shared = await pressRun('/share', 'screen');
  await expect(title()).toHaveText(`${site} wants to share your screen`);
  await press('Allow');
  await expect(title()).toHaveText(`Choose what ${site} may see`);
  await expect(card().locator('.choice .choice-name')).toHaveText(['Entire Screen', 'Groceries', 'This Tab']);
  await expect(card().getByRole('button', { name: 'Cancel' })).toHaveCount(1);
  await card().locator('.choice', { hasText: /^This Tab/ }).click();
  expect(await shared()).toBe('screen live');
  await expect(card()).toHaveCount(0);
  // Cancel in the card that chooses: the page gets nothing (Electron's word for a choice that gave no stream is AbortError).
  const cancelled = await pressRun('/share', 'screen');
  await expect(title()).toHaveText(`${site} wants to share your screen`);
  await press('Allow');
  await expect(title()).toHaveText(`Choose what ${site} may see`);
  await press('Cancel');
  expect(await cancelled()).toBe('screen AbortError');
  // Block in the first card: nothing is listed.
  const blocked = await pressRun('/share', 'screen');
  await expect(title()).toHaveText(`${site} wants to share your screen`);
  await press('Block');
  expect(await blocked()).toBe('screen NotAllowedError');
  await expect(card()).toHaveCount(0);
  // macOS does not let Mozel see the screen: the tab alone, and where to allow the rest.
  await setAccess('microphone=granted,camera=granted,screen=denied');
  const without = await pressRun('/share', 'screen');
  await press('Allow');
  await expect(title()).toHaveText(`Choose what ${site} may see`);
  await expect(card().locator('.choice .choice-name')).toHaveText(['This Tab']);
  await expect(card().locator('.detail')).toContainText('Privacy & Security › Screen Recording');
  await press('Open System Settings');
  expect(await without()).toBe('screen AbortError');
  expect((await opened()).at(-1)).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  await setAccess('microphone=granted,camera=granted,screen=granted');
});

test('the screen asked for with no press in the page (getUserMedia with chromeMediaSource) is refused with no question; the camera and the microphone are still asked', async () => {
  await open('/desktop');
  // A script of the page's own, with no click or key before it.
  const refused = mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((one) => one.getURL() === url)!.executeJavaScript(`run('desktop')`, false) as Promise<string>, `${site}/desktop`);
  expect(await Promise.race([refused, new Promise<string>((resolve) => setTimeout(() => resolve('still waiting: a question is up'), 3000))])).toBe('desktop NotAllowedError');
  await expect(card()).toHaveCount(0);
  // getDisplayMedia from a press still reaches Mozel's card that chooses.
  const shared = await pressRun('/desktop', 'screen');
  await expect(title()).toHaveText(`${site} wants to share your screen`);
  await press('Allow');
  await expect(title()).toHaveText(`Choose what ${site} may see`);
  await card().locator('.choice', { hasText: /^This Tab/ }).click();
  expect(await shared()).toBe('screen live');
  // The microphone and the camera, asked for by the page's script with no press, are asked about as before.
  const mic = mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((one) => one.getURL() === url)!.executeJavaScript(`run('mic')`, false) as Promise<string>, `${site}/desktop`);
  await expect(title()).toHaveText(`${site} wants to use your camera or microphone (microphone)`);
  await press('Allow');
  expect(await mic).toBe('mic live');
  const cam = mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((one) => one.getURL() === url)!.executeJavaScript(`run('cam')`, false) as Promise<string>, `${site}/desktop`);
  await expect(title()).toHaveText(`${site} wants to use your camera or microphone (camera)`);
  await press('Allow');
  expect(await cam).toBe('cam live');
});

test('a page in a split asks beside its own address, and Allow gives it the microphone', async () => {
  const left = await open('/left');
  const right = await open('/right');
  await bridge('layout:set', { kind: 'columns', itemIds: [left, right] });
  await bridge('item:activate', { itemId: right });
  const got = run('/left', 'mic');
  await expect(title()).toHaveText(`${site} wants to use your camera or microphone (microphone)`);
  await press('Allow');
  expect(await got).toBe('mic live');
  await bridge('layout:set', { kind: 'single' });
});

test('a tab in a window of its own is asked there, and Allow gives it the camera', async () => {
  const itemId = await open('/alone');
  await bridge('item:popout', { itemId });
  const got = run('/alone', 'cam');
  await expect.poll(() => mozel.app.windows().filter((p) => p.url().endsWith('/ask.html')).length).toBe(2);
  const there = mozel.app.windows().filter((p) => p.url().endsWith('/ask.html'))[1]!;
  await expect(there.locator('.card .title')).toHaveText(`${site} wants to use your camera or microphone (camera)`);
  await there.locator('.card').getByRole('button', { name: 'Allow', exact: true }).click();
  expect(await got).toBe('cam live');
  await bridge('item:popin', { itemId });
});

test('in a private space Allow works and nothing is kept: the next request asks again', async () => {
  const home = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
  await bridge('space:create', { private: true });
  await open('/private');
  const first = run('/private', 'mic');
  await expect(title()).toHaveText(`${site} wants to use your camera or microphone (microphone)`);
  await expect(card().getByRole('checkbox')).toHaveCount(0);
  await press('Allow');
  expect(await first).toBe('mic live');
  const second = run('/private', 'mic');
  await expect(title()).toHaveText(`${site} wants to use your camera or microphone (microphone)`);
  await press('Allow');
  expect(await second).toBe('mic live');
  await bridge('space:activate', { spaceId: home });
});
