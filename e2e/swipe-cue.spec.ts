// The cue of a page swipe (main/swipe-cue.ts): a thin grey chevron at the edge of the page the fingers move over. Wheel
// events are sent to the page from the main process as the system sends them (`sendInputEvent`, as e2e/swipe.spec.ts
// does); no trackpad is driven. What the cue shows is read from its own page (a record of its states, and of its mark
// at every frame); where it stands and who has the keyboard from the main process.
import { expect, test, type Page } from '@playwright/test';
import { launchMozel, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const page = (title: string, more = ''): string => `<!doctype html><title>${title}</title><body style="margin:0"><h1>${title}</h1>${more}<p style="height:1500px">tall</p>`;
const SCROLLER = '<div id="row" style="overflow-x:auto;width:600px;height:120px;margin-top:40px"><div style="width:3000px;height:100px;background:linear-gradient(90deg,#fc0,#06c)"></div></div>';

/** The tab's page (the first web contents on the test server; `which` picks another pane's). */
const at = (which = 0): Promise<string> =>
  mozel.app.evaluate(({ webContents }, [origin, n]) => {
    const all = webContents.getAllWebContents().filter((c) => c.getURL().startsWith(origin)).sort((a, b) => a.id - b.id);
    return all[n] ? new URL(all[n].getURL()).pathname : '';
  }, [server.url, which] as const);
const load = (path: string): Promise<unknown> =>
  mozel.app.evaluate(({ webContents }, [origin, to]) => webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin))!.loadURL(to), [server.url, `${server.url}${path}`] as const);
/**
 * A run of wheel events over a page: `count` events of `dx` sideways, `gap` ms apart. Chromium counts a wheel's way
 * to the left as positive: fingers that go right (back) give positive steps.
 */
const wheel = (dx: number, count: number, more: { dy?: number; y?: number; gap?: number; path?: string } = {}): Promise<unknown> =>
  mozel.app.evaluate(
    async ({ webContents }, [origin, path, stepX, stepY, py, n, gap]) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin) && (path === '' || new URL(c.getURL()).pathname === path))!;
      for (let i = 0; i < n; i += 1) {
        contents.sendInputEvent({ type: 'mouseWheel', x: 300, y: py, deltaX: stepX, deltaY: stepY, hasPreciseScrollingDeltas: true, canScroll: true });
        await new Promise((resolve) => setTimeout(resolve, gap));
      }
    },
    [server.url, more.path ?? '', dx, more.dy ?? 0, more.y ?? 200, count, more.gap ?? 16] as const,
  );
/** A new run begins after a pause, and the cue has had the time to leave. */
const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 900));

/** The cue's view as main has it, and the box of the page it stands over. */
const view = () =>
  mozel.app.evaluate(({ BrowserWindow, WebContentsView }, origin) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
    const views = win.contentView.children.filter((child): child is Electron.WebContentsView => child instanceof WebContentsView);
    const cue = views.find((child) => child.webContents.getURL().endsWith('/swipe-cue.html'));
    const pages = views.filter((child) => child.webContents.getURL().startsWith(origin) && child.getVisible()).map((child) => ({ ...child.getBounds(), path: new URL(child.webContents.getURL()).pathname }));
    const index = cue ? views.indexOf(cue) : -1;
    return {
      made: Boolean(cue),
      visible: cue?.getVisible() ?? false,
      bounds: cue?.getBounds() ?? null,
      focused: cue?.webContents.isFocused() ?? false,
      /** The view right under it is a page of the test's. */
      overPage: index > 0 && views[index - 1]!.webContents.getURL().startsWith(origin),
      pages,
    };
  }, server.url);
const pageFocused = (): Promise<boolean> =>
  mozel.app.evaluate(({ webContents }, origin) => webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin))!.isFocused(), server.url);
/** Who has the keyboard: the window, and each of its pages by what it shows. */
const keyboard = () =>
  mozel.app.evaluate(({ BrowserWindow, webContents }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
    return { window: win.isFocused(), focused: webContents.getAllWebContents().filter((c) => c.isFocused()).map((c) => c.getURL().replace(/^.*\//, '')) };
  });
const cuePage = (): Page | undefined => mozel.app.windows().find((p) => p.url().endsWith('/swipe-cue.html'));

interface Note { state: string; side: string; progress: number | null; blocked: boolean }
interface Frame { state: string; transform: string; opacity: number }
/** Keeps what the cue's page shows: each change of its state, and its mark at every frame it draws. */
async function record(): Promise<void> {
  await cuePage()!.evaluate(() => {
    const w = window as unknown as { __notes: unknown[]; __frames: unknown[]; __recording?: boolean };
    w.__notes = [];
    w.__frames = [];
    if (w.__recording) return;
    w.__recording = true;
    const cue = document.querySelector<HTMLElement>('.cue')!;
    const mark = cue.querySelector<HTMLElement>('.mark')!;
    new MutationObserver(() => {
      w.__notes.push({ state: cue.dataset['state'], side: cue.dataset['side'], progress: cue.dataset['progress'] === undefined ? null : Number(cue.dataset['progress']), blocked: cue.hasAttribute('data-blocked') });
    }).observe(cue, { attributes: true });
    const frame = (): void => {
      const style = getComputedStyle(mark);
      w.__frames.push({ state: cue.dataset['state'], transform: style.transform, opacity: Number(style.opacity) });
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}
const notes = (): Promise<Note[]> => cuePage()!.evaluate(() => (window as unknown as { __notes: Note[] }).__notes);
const frames = (): Promise<Frame[]> => cuePage()!.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);
/** The states one after another, each once. */
const states = (list: Note[]): string[] => list.map((n) => n.state).filter((s, i, all) => s !== all[i - 1]);

test.beforeAll(async () => {
  server = await startServer({ '/one': page('One'), '/two': page('Two'), '/three': page('Three'), '/row': page('Row', SCROLLER), '/left': page('Left'), '/right': page('Right') });
  mozel = await launchMozel();
  await bridge('item:open-url', { input: `${server.url}/one`, background: false });
  await expect.poll(() => at()).toBe('/one');
  await load('/two');
  await load('/three');
  await expect.poll(() => at()).toBe('/three');
  // Every web contents made from now on counts the times it gets the keyboard.
  await mozel.app.evaluate(({ app }) => {
    const counts = new Map<number, number>();
    (globalThis as unknown as { __focusCounts: Map<number, number> }).__focusCounts = counts;
    app.on('web-contents-created', (_event, contents) => contents.on('focus', () => counts.set(contents.id, (counts.get(contents.id) ?? 0) + 1)));
  });
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

/** How many times the cue's page had the keyboard. */
const cueFocusCount = () =>
  mozel.app.evaluate(({ webContents }) => {
    const cue = webContents.getAllWebContents().find((c) => c.getURL().endsWith('/swipe-cue.html'));
    return cue ? ((globalThis as unknown as { __focusCounts: Map<number, number> }).__focusCounts.get(cue.id) ?? 0) : -1;
  });

test('the first swipe makes the cue\'s view; it never takes the keyboard from the page, and the swipe goes back once', async () => {
  await mozel.app.evaluate(({ webContents }, origin) => webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin))!.focus(), server.url);
  await expect.poll(pageFocused).toBe(true);
  expect((await view()).made).toBe(false);
  // Who has the keyboard, every 10 ms, from the main process.
  await mozel.app.evaluate(({ BrowserWindow, webContents }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
    const line: string[] = [];
    (globalThis as unknown as { __keyLine: string[] }).__keyLine = line;
    const started = Date.now();
    const timer = setInterval(() => {
      const now = `${win.isFocused() ? 'W' : '-'}:${webContents.getAllWebContents().filter((c) => c.isFocused()).map((c) => c.getURL().replace(/^.*\//, '')).join(',')}`;
      if (line.at(-1)?.split(' ')[1] !== now) line.push(`${Date.now() - started} ${now}`);
      if (Date.now() - started > 4000) clearInterval(timer);
    }, 10);
  });
  // Fingers to the right, slowly: 30 steps of 5 px.
  await wheel(5, 30);
  await expect.poll(() => at()).toBe('/two');
  await expect.poll(async () => (await view()).made).toBe(true);
  await expect.poll(async () => (await view()).visible).toBe(false);
  await pause();
  expect(await at()).toBe('/two');
  expect(await cueFocusCount()).toBe(0);
  const line = await mozel.app.evaluate(() => (globalThis as unknown as { __keyLine: string[] }).__keyLine);
  // Read every 10 ms from the swipe's start to two seconds after: the cue's page never had the keyboard.
  expect(line.length).toBeGreaterThan(0);
  expect(line.filter((entry) => entry.includes('swipe-cue.html')), line.join('\n')).toEqual([]);
  // The page keeps it, while the window is the key window. (Other apps on the machine may come to the front during a
  // run and take the window's focus.)
  const now = await keyboard();
  if (now.window) expect(now.focused, line.join('\n')).toContain('two');
  expect((await view()).focused).toBe(false);
});

test('back: the cue comes out of the left edge as the fingers go, arms at the distance, goes back once, and leaves', async () => {
  await record();
  const pane = (await view()).pages[0]!;
  // While it is up: where it stands, read every 20 ms.
  const places: Array<{ x: number; y: number; width: number; height: number; overPage: boolean }> = [];
  let watching = true;
  const watch = (async () => {
    while (watching) {
      const now = await view();
      if (now.visible && now.bounds) places.push({ ...now.bounds, overPage: now.overPage });
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  })();
  await wheel(5, 30);
  await expect.poll(() => at()).toBe('/one');
  await expect.poll(async () => states(await notes()).at(-1)).toBe('idle');
  watching = false;
  await watch;
  const list = await notes();
  expect(states(list)).toEqual(['track', 'armed', 'went', 'idle']);
  const tracks = list.filter((n) => n.state === 'track');
  expect(tracks.every((n) => n.side === 'back' && !n.blocked)).toBe(true);
  const progress = tracks.map((n) => n.progress!);
  // Rising, in several steps, from under a third to near the whole.
  expect(new Set(progress).size, progress.join(' ')).toBeGreaterThanOrEqual(4);
  expect(progress.every((p, i) => i === 0 || p >= progress[i - 1]!), progress.join(' ')).toBe(true);
  expect(progress[0]!).toBeLessThan(0.35);
  expect(progress.at(-1)!).toBeGreaterThan(0.75);
  expect(list.find((n) => n.state === 'armed')!.progress).toBe(1);
  // At the left edge of the page, inside it, right above it.
  expect(places.length).toBeGreaterThan(0);
  for (const place of places) {
    expect(place.x).toBe(pane.x);
    expect(place.y).toBeGreaterThanOrEqual(pane.y);
    expect(place.y + place.height).toBeLessThanOrEqual(pane.y + pane.height);
    expect(place.overPage).toBe(true);
  }
  await expect.poll(async () => (await view()).visible).toBe(false);
  await pause();
  expect(await at()).toBe('/one');
  expect(await cueFocusCount()).toBe(0);
});

test('nowhere to go: at the first page the cue is blocked, never arms, goes back, and the tab stays', async () => {
  await record();
  await wheel(5, 30);
  await expect.poll(async () => states(await notes()).at(-1)).toBe('idle');
  const list = await notes();
  expect(states(list)).toEqual(['track', 'fall', 'idle']);
  expect(list.filter((n) => n.state === 'track').every((n) => n.side === 'back' && n.blocked)).toBe(true);
  await pause();
  expect(await at()).toBe('/one');
  expect(await cueFocusCount()).toBe(0);
});

test('forward: the cue comes out of the right edge, and the tab goes forward once', async () => {
  await record();
  const pane = (await view()).pages[0]!;
  let right: number | null = null;
  const seen = (async () => {
    for (let i = 0; i < 100 && right === null; i += 1) {
      const now = await view();
      if (now.visible && now.bounds) right = now.bounds.x + now.bounds.width;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  })();
  await wheel(-5, 30);
  await expect.poll(() => at()).toBe('/two');
  await seen;
  expect(right).toBe(pane.x + pane.width);
  await expect.poll(async () => states(await notes()).at(-1)).toBe('idle');
  const list = await notes();
  expect(states(list)).toEqual(['track', 'armed', 'went', 'idle']);
  expect(list.filter((n) => n.state === 'track').every((n) => n.side === 'forward')).toBe(true);
  await pause();
  expect(await at()).toBe('/two');
});

test('a swipe that stops short shows the cue and takes it back, and the tab stays', async () => {
  await record();
  // 60 px: a little more than half the distance.
  await wheel(5, 12);
  await expect.poll(async () => states(await notes()).at(-1)).toBe('idle');
  const list = await notes();
  expect(states(list)).toEqual(['track', 'fall', 'idle']);
  const most = Math.max(...list.filter((n) => n.state === 'track').map((n) => n.progress!));
  expect(most).toBeGreaterThan(0.3);
  expect(most).toBeLessThan(0.7);
  await expect.poll(async () => (await view()).visible).toBe(false);
  await pause();
  expect(await at()).toBe('/two');
});

test('no cue over something that scrolls sideways, nor for a scroll up or down', async () => {
  await load('/row');
  await expect.poll(() => at()).toBe('/row');
  await pause();
  await record();
  // The row in its middle: it can scroll both ways, and every swipe over it is the row's.
  const scroll = (code: string) => mozel.app.evaluate(({ webContents }, [origin, js]) => webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin))!.executeJavaScript(js) as Promise<number>, [server.url, code] as const);
  await scroll('document.getElementById("row").scrollLeft = 1200');
  await wheel(5, 30, { y: 140 });
  await pause();
  await wheel(-5, 30, { y: 140 });
  await pause();
  expect(await scroll('Math.round(document.getElementById("row").scrollLeft)')).toBe(1200);
  // Up and down with a little drift sideways, over the page.
  await wheel(2, 30, { dy: -12, y: 400 });
  await pause();
  expect(await notes()).toEqual([]);
  expect((await view()).visible).toBe(false);
  expect(await at()).toBe('/row');
});

test('with Reduce Motion the chevron stands at its place and never slides; without, it slips in from the edge', async () => {
  const cue = cuePage()!;
  await load('/one');
  await expect.poll(() => at()).toBe('/one');
  await load('/two');
  await expect.poll(() => at()).toBe('/two');
  await pause();
  // Without: the mark moves (its translation changes from frame to frame while it follows the fingers).
  await record();
  await wheel(5, 12);
  await expect.poll(async () => states(await notes()).at(-1)).toBe('idle');
  const moving = (await frames()).filter((f) => f.state === 'track').map((f) => f.transform);
  expect(new Set(moving).size).toBeGreaterThan(3);
  expect(moving.every((t) => t.startsWith('matrix('))).toBe(true);
  await pause();
  // With: only its opacity changes.
  await cue.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => cue.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  await record();
  await wheel(5, 30);
  await expect.poll(() => at()).toBe('/one');
  await expect.poll(async () => states(await notes()).at(-1)).toBe('idle');
  const still = await frames();
  expect(states(await notes())).toEqual(['track', 'armed', 'went', 'idle']);
  // What is seen (a hidden page hears of the change when it draws again: its first frame, at opacity 0, may still hold
  // the last transform).
  const seen = still.filter((f) => f.opacity > 0);
  expect(seen.length).toBeGreaterThan(3);
  expect([...new Set(seen.map((f) => f.transform))]).toEqual(['none']);
  expect(new Set(still.filter((f) => f.state === 'track').map((f) => f.opacity)).size).toBeGreaterThan(1);
  await cue.emulateMedia({ reducedMotion: 'no-preference' });
  await pause();
});

test('in a split the cue stands in the pane the swipe is in, and nowhere else', async () => {
  await bridge('item:open-url', { input: `${server.url}/left`, background: false });
  await bridge('item:open-url', { input: `${server.url}/right`, background: false });
  const space = async () => ((await bridge('state:get')) as { spaces: Array<{ id: string; activeItemId: string; itemIds: string[] }>; activeSpaceId: string });
  const snapshot = await space();
  const active = snapshot.spaces.find((s) => s.id === snapshot.activeSpaceId)!;
  const ids = active.itemIds.slice(-2);
  await bridge('layout:set', { kind: 'columns', itemIds: ids });
  await expect(mozel.chrome.locator('.pane')).toHaveCount(2);
  await expect.poll(async () => (await view()).pages.map((p) => p.path).sort().join(' ')).toBe('/left /right');
  // Each page gets a page before it, so that a swipe back has somewhere to go.
  const goTo = (from: string, to: string) =>
    mozel.app.evaluate(({ webContents }, [origin, a, b]) => webContents.getAllWebContents().find((c) => c.getURL() === `${origin}${a}`)!.loadURL(`${origin}${b}`), [server.url, from, to] as const);
  await goTo('/right', '/right?2');
  await goTo('/left', '/left?2');
  await pause();
  const panes = (await view()).pages;
  const rightPane = panes.find((p) => p.path === '/right')!;
  const leftPane = panes.find((p) => p.path === '/left')!;
  expect(rightPane.x).toBeGreaterThan(leftPane.x);
  await record();
  const places: Array<{ x: number; y: number; width: number; height: number }> = [];
  let watching = true;
  const watch = (async () => {
    while (watching) {
      const now = await view();
      if (now.visible && now.bounds) places.push(now.bounds);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  })();
  await wheel(5, 30, { path: '/right' });
  await expect.poll(async () => states(await notes()).at(-1)).toBe('idle');
  watching = false;
  await watch;
  expect(states(await notes())).toEqual(['track', 'armed', 'went', 'idle']);
  expect(places.length).toBeGreaterThan(0);
  for (const place of places) {
    expect(place.x).toBe(rightPane.x);
    expect(place.x + place.width).toBeLessThanOrEqual(rightPane.x + rightPane.width);
    expect(place.x).toBeGreaterThanOrEqual(leftPane.x + leftPane.width);
  }
  expect(await cueFocusCount()).toBe(0);
});
