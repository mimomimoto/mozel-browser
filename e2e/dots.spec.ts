// The chrome's dot language on the browser's side: a page that loads, a download, a terminal's state, an empty list,
// where a drop lands, a tab that loads in the sidebar, and a switch. Each is asked whether it is drawn in cells (how
// many, how many lit for its value), whether it moves where it should and stands still under Reduce Motion, and whether
// what carries meaning reaches 3:1 on its ground, in both appearances. The conversation's parts are in
// e2e/t3-chat.spec.ts and e2e/t3-conversation.spec.ts, the commit's orbit in e2e/t3-branch.spec.ts.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from '@playwright/test';
import { launchMozel, menuCommand, type App } from './helpers.ts';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';

let mozel: App;
let server: http.Server;
let base = '';
const held: http.ServerResponse[] = [];

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
type Session = { id: string; status: string };
const schemes = ['light', 'dark'] as const;

/** The appearance, the chrome's and the page's alike, once its colours have settled. */
async function appearance(scheme: 'light' | 'dark'): Promise<void> {
  await mozel.chrome.emulateMedia({ colorScheme: scheme });
  await bridge('settings:set', { theme: scheme });
  await expect.poll(() => mozel.chrome.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === 'running').length), { timeout: 15_000 }).toBe(0);
  await mozel.chrome.waitForTimeout(300);
}

/**
 * A graphic's contrast with what lies behind it on the glass: the page is photographed with the graphic hidden (`hide`, a
 * stylesheet), laid on each ground that may stand behind a clear window, and the middle pixel of the graphic's rectangle
 * is its ground; the graphic's own colour (`colour`, as the page computes it) is laid over that. The lowest is returned.
 */
async function graphicOnGlass(page: Page, rect: { x: number; y: number; w: number; h: number }, colour: string, hide: string, grounds: readonly string[]): Promise<number> {
  const tag = await page.addStyleTag({ content: hide });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = (await page.screenshot()).toString('base64');
  await tag.evaluate((node) => (node as Element).remove());
  return page.evaluate(
    async ([data, box, ink, onto]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      const k = img.naturalWidth / innerWidth;
      const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      probe.canvas.width = 1;
      probe.canvas.height = 1;
      probe.fillStyle = ink;
      probe.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a255 = 255] = probe.getImageData(0, 0, 1, 1).data;
      const a = a255 / 255;
      const linear = (c: number): number => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
      const lum = (x: number, y: number, z: number): number => 0.2126 * linear(x) + 0.7152 * linear(y) + 0.0722 * linear(z);
      let low = 99;
      for (const ground of onto) {
        context.fillStyle = ground;
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0);
        const px = context.getImageData(Math.round(box.x * k), Math.round(box.y * k), Math.max(1, Math.round(box.w * k)), Math.max(1, Math.round(box.h * k))).data;
        const lums: Array<[number, number, number, number]> = [];
        for (let i = 0; i < px.length; i += 4) lums.push([lum(px[i]!, px[i + 1]!, px[i + 2]!), px[i]!, px[i + 1]!, px[i + 2]!]);
        lums.sort((p, q) => p[0] - q[0]);
        const [behind, br, bg, bb] = lums[Math.floor(lums.length / 2)]!;
        const fore = lum(a * r + (1 - a) * br, a * g + (1 - a) * bg, a * b + (1 - a) * bb);
        low = Math.min(low, (Math.max(fore, behind) + 0.05) / (Math.min(fore, behind) + 0.05));
      }
      return low;
    },
    [png, rect, colour, grounds] as const,
  );
}

/** Two opaque colours, as the page computes them: their contrast. */
const contrastOf = (page: Page, one: string, two: string): Promise<number> =>
  page.evaluate(([x, y]) => {
    const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    probe.canvas.width = 1;
    probe.canvas.height = 1;
    const lum = (css: string): number => {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = css;
      probe.fillRect(0, 0, 1, 1);
      const d = probe.getImageData(0, 0, 1, 1).data;
      const lin = (c: number): number => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * lin(d[0]!) + 0.7152 * lin(d[1]!) + 0.0722 * lin(d[2]!);
    };
    const [p, q] = [lum(x), lum(y)];
    return (Math.max(p, q) + 0.05) / (Math.min(p, q) + 0.05);
  }, [one, two] as const);

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://local').pathname;
    if (pathname.startsWith('/slow')) {
      held.push(res);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Front page</title><p>here</p>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: true } });
  await bridge('item:open-url', { input: `${base}/`, background: false });
});

test.afterAll(async () => {
  for (const res of held) res.destroy();
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a page that loads steps five cells along a row of cells under its address, a cell at a time; its row steps a grain under its icon, none when more than three load', async () => {
  const { chrome } = mozel;
  const { itemId: front } = (await bridge('item:open-url', { input: `${base}/slow-front`, background: false })) as { itemId: string };
  const bar = chrome.locator('.stage-bar .pane-address .loading-bar');
  await expect(bar).toHaveClass(/\bon\b/);
  // Fitted once the bar is laid out (a pane made for the page has no width yet when it is told to load).
  await expect.poll(() => bar.evaluate((el) => parseFloat(el.style.getPropertyValue('--run-to') || '0') >= el.clientWidth && el.clientWidth > 0)).toBe(true);
  const run = await bar.evaluate((el) => {
    const i = el.querySelector('i')!;
    const s = getComputedStyle(i);
    return { name: s.animationName, timing: s.animationTimingFunction, track: getComputedStyle(el).backgroundImage, runImage: s.backgroundImage, width: el.clientWidth, steps: Number(el.style.getPropertyValue('--run-steps')), to: el.style.getPropertyValue('--run-to') };
  });
  expect(run.name).toBe('load-run');
  expect(run.track).toMatch(/^repeating-linear-gradient/);
  expect(run.runImage).toMatch(/^repeating-linear-gradient/);
  // Each step is one cell (4 px), and the run ends just past the row.
  expect(run.timing).toBe(`steps(${run.steps})`);
  expect((parseFloat(run.to) + 20) / run.steps).toBe(4);
  expect(parseFloat(run.to)).toBeGreaterThanOrEqual(run.width);
  // Wherever it is caught, the run stands on the row's cells.
  for (let k = 0; k < 4; k += 1) {
    const x = await bar.evaluate((el) => new DOMMatrix(getComputedStyle(el.querySelector('i')!).transform).m41);
    expect(Math.abs(x % 4), `run at ${x}`).toBeLessThan(0.01);
    await chrome.waitForTimeout(170);
  }

  // The row of the tab in front, and one behind: a grain steps under each icon.
  await bridge('item:open-url', { input: `${base}/slow-behind`, background: true });
  await expect(chrome.locator('.list .item.loading')).toHaveCount(2);
  const grain = (n: number) => chrome.locator('.list .item.loading .ico').nth(n).evaluate((el) => ({ name: getComputedStyle(el, '::after').animationName, content: getComputedStyle(el, '::after').content, timing: getComputedStyle(el, '::after').animationTimingFunction, track: getComputedStyle(el, '::before').backgroundImage }));
  expect(await grain(0)).toEqual({ name: 'ld-grain', content: '""', timing: 'steps(4, jump-none)', track: expect.stringMatching(/^repeating-linear-gradient/) });
  // The grains keep their contrast: the dimming is on the icon's own picture.
  for (const scheme of schemes) {
    await appearance(scheme);
    const at = await chrome.locator('.list .item.loading .ico').first().evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + 1, y: r.bottom + 2, colour: getComputedStyle(el, '::after').backgroundColor };
    });
    const low = await graphicOnGlass(chrome, { x: at.x, y: at.y, w: 14, h: 2 }, at.colour, '.item.loading .ico::before, .item.loading .ico::after { visibility: hidden !important; }', BEHIND_GROUNDS[scheme]);
    console.log(`D12 grain ${scheme} ${low.toFixed(2)}`);
    expect(low, `${scheme}: the grain`).toBeGreaterThanOrEqual(3);
  }

  // Under less motion the run and the grain stand still.
  await chrome.emulateMedia({ reducedMotion: 'reduce' });
  expect(await bar.evaluate((el) => getComputedStyle(el.querySelector('i')!).animationName)).toBe('none');
  expect((await grain(0)).name).toBe('none');
  await chrome.emulateMedia({ reducedMotion: 'no-preference' });

  // Four at once (a restore, Open All): only the dimmed icons, no grain anywhere.
  await bridge('item:open-url', { input: `${base}/slow-3`, background: true });
  await bridge('item:open-url', { input: `${base}/slow-4`, background: true });
  await expect(chrome.locator('.list .item.loading')).toHaveCount(4);
  await expect(chrome.locator('.sidebar:not(.sidebar-right)')).toHaveClass(/\bmany-loading\b/);
  for (let n = 0; n < 4; n += 1) expect((await grain(n)).content).toBe('none');
  for (const res of held.splice(0)) res.destroy();
  await bridge('item:activate', { itemId: front });
});

test('a download is a row of 3 px cells, lit as far as it has come; a progress bar to assistive tech', async () => {
  const { chrome } = mozel;
  const send = (percent: number) =>
    mozel.app.evaluate(({ BrowserWindow }, p) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('download:update', { id: 'dots-1', filename: 'mozel-0.9.3-arm64.dmg', url: 'https://example.invalid/m.dmg', savePath: '/tmp/m.dmg', totalBytes: 118_000_000, receivedBytes: 1_180_000 * p, state: 'progressing', startedAt: 1 });
    }, percent);
  await send(37);
  const bar = chrome.locator('.downloads .download .bar');
  await expect(bar).toHaveAttribute('role', 'progressbar');
  await expect(bar).toHaveAttribute('aria-valuenow', '37');
  const cells = () =>
    bar.evaluate((el) => {
      const fill = el.querySelector('i')!.getBoundingClientRect().width;
      const track = el.getBoundingClientRect().width;
      return { lit: fill / 4, all: (track + 1) / 4, track: getComputedStyle(el).backgroundImage, ink: getComputedStyle(el.querySelector('i')!).backgroundImage };
    });
  const at37 = await cells();
  expect(Number.isInteger(at37.all), `${at37.all} whole cells`).toBe(true);
  expect(Number.isInteger(at37.lit)).toBe(true);
  expect(at37.lit).toBe(Math.round(0.37 * at37.all));
  expect(at37.track).toMatch(/^repeating-linear-gradient/);
  await send(100);
  await expect.poll(async () => (await cells()).lit).toBe(at37.all);
  await send(0);
  await expect.poll(async () => (await cells()).lit).toBe(0);
  await send(52);
  for (const scheme of schemes) {
    await appearance(scheme);
    const at = await bar.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top };
    });
    const ink = await bar.evaluate((el) => { const probe = document.createElement('b'); probe.style.color = 'var(--g9)'; el.append(probe); const c = getComputedStyle(probe).color; probe.remove(); return c; });
    const low = await graphicOnGlass(chrome, { x: at.x, y: at.y, w: 20, h: 3 }, ink, '.download .bar { visibility: hidden !important; }', BEHIND_GROUNDS[scheme]);
    console.log(`D6 cells ${scheme} ${low.toFixed(2)}`);
    expect(low, `${scheme}: the lit cells`).toBeGreaterThanOrEqual(3);
  }
});

test('a terminal at work twinkles in a ring of eight, one waiting is a cross whose rim blinks, an ended one a hollow ring; still under less motion', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'New Terminal');
  await expect.poll(async () => ((await bridge('term:list')) as Session[]).length).toBe(1);
  await menuCommand(mozel, 'New Terminal');
  await expect.poll(async () => ((await bridge('term:list')) as Session[]).length).toBe(2);
  const [waits, ends] = (await bridge('term:list')) as Session[];
  // At work, in view: its pane's bar and its row.
  await bridge('term:write', { sessionId: ends!.id, data: 'sleep 4\r' });
  const lead = chrome.locator('.stage-bar .pane-header .lead .dot.running');
  await expect(lead).toHaveCount(1);
  expect(await lead.evaluate((el) => [el.querySelectorAll('.pxl-twinkle > i:not(.x)').length, getComputedStyle(el.querySelector('.pxl-twinkle > i:not(.x)')!).animationName])).toEqual([8, 'pxl-twinkle']);
  // Out of view, one goes quiet and waits; the other ends.
  const page = Object.entries(((await bridge('state:get')) as { items: Record<string, { kind: string }> }).items).find(([, item]) => item.kind === 'web')![0];
  await bridge('item:activate', { itemId: page });
  await bridge('term:write', { sessionId: waits!.id, data: 'sleep 1; echo done\r' });
  await expect(chrome.locator('.list .item .dot.attention').first()).toBeVisible({ timeout: 15_000 });
  await bridge('term:write', { sessionId: ends!.id, data: 'exit\r' });
  await expect.poll(async () => ((await bridge('term:list')) as Session[]).find((one) => one.id === ends!.id)?.status, { timeout: 15_000 }).toBe('exited');
  const exited = chrome.locator('.list .item .dot.exited');
  await expect(exited).toHaveCount(1);
  const attention = chrome.locator('.list .item .dot.attention').first();
  expect(await attention.evaluate((el) => [el.querySelectorAll('i.core').length, el.querySelectorAll('i.edge').length, getComputedStyle(el.querySelector('i.edge')!).animationName, getComputedStyle(el.querySelector('i.core')!).animationName])).toEqual([5, 4, 'pxl-ripple', 'none']);
  expect(await exited.evaluate((el) => [el.querySelectorAll('.pxl-hollow > i:not(.x)').length, el.querySelectorAll('.pxl-hollow > i.x').length])).toEqual([8, 1]);
  // On the glass, each state's cells reach 3:1 in both appearances.
  for (const scheme of schemes) {
    await appearance(scheme);
    for (const [name, dot, cell] of [['waits', attention, 'i.core'], ['ended', exited, 'i:not(.x)']] as const) {
      const at = await dot.evaluate((el, c) => {
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height, colour: getComputedStyle(el.querySelector(c)!).backgroundColor };
      }, cell);
      const low = await graphicOnGlass(chrome, at, at.colour, '.list .item .dot.pxd { visibility: hidden !important; }', BEHIND_GROUNDS[scheme]);
      console.log(`D7 ${name} ${scheme} ${low.toFixed(2)}`);
      expect(low, `${scheme}: ${name}`).toBeGreaterThanOrEqual(3);
    }
  }
  await chrome.emulateMedia({ reducedMotion: 'reduce' });
  expect(await attention.evaluate((el) => [getComputedStyle(el.querySelector('i.edge')!).animationName, getComputedStyle(el.querySelector('i.edge')!).opacity])).toEqual(['none', '0.55']);
  await chrome.emulateMedia({ reducedMotion: 'no-preference' });
});

test('an empty list has the small planet over its words; where a drop lands is a line of 3 px cells, as strong as the old line', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'Show All Bookmarks');
  const planet = chrome.locator('.panel.bookmarks .empty-list .empty-planet');
  await expect(planet).toBeVisible();
  expect(await planet.evaluate((el) => [el.querySelectorAll('rect').length, el.getAttribute('aria-hidden'), Math.round(el.getBoundingClientRect().width)])).toEqual([52, 'true', 32]);
  // The planet stands above the words.
  const [mark, words] = await Promise.all([planet.boundingBox(), chrome.locator('.panel.bookmarks .empty-list > div').first().boundingBox()]);
  expect(mark!.y + mark!.height).toBeLessThanOrEqual(words!.y);
  await chrome.keyboard.press('Escape');

  // A drop line on a row (the class the drag sets, set here: only its look is asked).
  // (Escape closed the panel and the list is drawn again: the class is set and read in one call on the row there now,
  // never on a row found a moment before.)
  await expect(chrome.locator('.panel.bookmarks')).toBeHidden();
  await chrome.waitForTimeout(400);
  const line = await chrome.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.list .item')!;
    el.classList.add('drop-after');
    const s = getComputedStyle(el, '::after');
    const probe = document.createElement('b');
    probe.style.color = 'var(--accent)';
    el.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    return { height: s.height, image: s.backgroundImage, accent };
  });
  expect(line.height).toBe('3px');
  expect(line.image).toBe(`repeating-linear-gradient(90deg, ${line.accent} 0px, ${line.accent} 3px, rgba(0, 0, 0, 0) 3px, rgba(0, 0, 0, 0) 4px)`);
  // Three quarters lit over 3 px: more ink than the 2 px line it replaced, and unlike the dashed 1 px frame of an empty place.
  expect((3 / 4) * 3).toBeGreaterThanOrEqual(2);
  for (const scheme of schemes) {
    await appearance(scheme);
    const at = await chrome.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.list .item')!;
      el.classList.add('drop-after');
      const r = el.getBoundingClientRect();
      const probe = document.createElement('b');
      probe.style.color = 'var(--accent)';
      el.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return { x: r.left + 8, y: r.bottom - 3, w: 3, h: 3, colour };
    });
    const low = await graphicOnGlass(chrome, at, at.colour, '.list .item.drop-after::after { visibility: hidden !important; }', BEHIND_GROUNDS[scheme]);
    console.log(`D11 line ${scheme} ${low.toFixed(2)}`);
    expect(low, `${scheme}: the drop line`).toBeGreaterThanOrEqual(3);
  }
  await chrome.evaluate(() => document.querySelectorAll('.list .item.drop-after').forEach((el) => el.classList.remove('drop-after')));
});

test('a switch is plain: a round thumb left or right on a rounded track, readable on and off', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'Settings…');
  const row = chrome.locator('.settings .setting-row', { hasText: 'Picture in picture' });
  const sw = row.getByRole('switch');
  await expect(sw).toBeVisible();
  const look = () =>
    sw.evaluate((el) => {
      const k = getComputedStyle(el.querySelector('.knob')!);
      const t = getComputedStyle(el);
      return { checked: el.getAttribute('aria-checked'), at: new DOMMatrix(k.transform).m41, round: k.borderRadius, cells: k.boxShadow, size: [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight], ink: k.backgroundColor, track: t.backgroundColor };
    });
  await expect.poll(async () => (await look()).at).toBe(14);
  expect(await look()).toMatchObject({ checked: 'true', round: '50%', cells: 'none', size: [34, 20] });
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  await expect.poll(async () => (await look()).at).toBe(0);
  // The thumb on its track, in both appearances, on and off.
  for (const scheme of schemes) {
    await appearance(scheme);
    const now = await look();
    const low = await contrastOf(chrome, now.ink, now.track);
    console.log(`switch off ${scheme} ${low.toFixed(2)}`);
    expect(low, `${scheme}: off`).toBeGreaterThanOrEqual(3);
  }
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  for (const scheme of schemes) {
    await appearance(scheme);
    await expect.poll(async () => (await look()).at).toBe(14);
    const now = await look();
    const low = await contrastOf(chrome, now.ink, now.track);
    console.log(`switch on ${scheme} ${low.toFixed(2)}`);
    expect(low, `${scheme}: on`).toBeGreaterThanOrEqual(3);
  }
  // A key press moves nothing (keyboard-driven changes never animate): the switch is drawn anew in its place.
  await sw.focus();
  await chrome.keyboard.press('Space');
  await expect(chrome.locator('.settings .setting-row', { hasText: 'Picture in picture' }).getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  expect(await chrome.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.transitionProperty === 'transform' && (a.effect as KeyframeEffect | null)?.target?.matches('.knob') === true).length)).toBe(0);
  await chrome.locator('.settings .setting-row', { hasText: 'Picture in picture' }).getByRole('switch').click();
  await chrome.keyboard.press('Escape');
});
