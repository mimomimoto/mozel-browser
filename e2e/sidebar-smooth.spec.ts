// Pinning and hiding either sidebar by a press of its button, measured. The motion must not wait on work in main (such
// as copying each page's whole picture to read its edges). Here, for each side, hiding and pinning again: the motion
// sets off within two frames of the button coming up (a real press holds it down for about 100 ms), no frame of the
// chrome page is late on the way, the sidebar's edge and the stage's travel together (the gutter between them is where
// the curve says it is, within a point, at every frame), the page's view is placed at most twice and the page lays
// itself out once.
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const app = () => mozel.chrome.locator('.app');

/** The chrome page's frames for `ms`: when (Date.now and the frame's own time), the sidebar's box, the stage's and the first pane's. */
const frames = (side: 'left' | 'right', ms: number) =>
  mozel.chrome.evaluate(
    async ([which, span]) => {
      const out: Array<{ t: number; raf: number; sidebar: [number, number] | null; stage: [number, number]; pane: [number, number] }> = [];
      const box = (el: Element | null): [number, number] | null => {
        if (!el || getComputedStyle(el).display === 'none') return null;
        const r = el.getBoundingClientRect();
        return [r.left, r.right];
      };
      const end = performance.now() + span;
      while (performance.now() < end) {
        const raf = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
        out.push({ t: Date.now(), raf, sidebar: box(document.querySelector(which === 'left' ? '.sidebar:not(.sidebar-right)' : '.sidebar-right')), stage: box(document.querySelector('.stage'))!, pane: box(document.querySelector('.panes > .pane'))! });
      }
      return out;
    },
    [side, ms] as const,
  );

test.beforeAll(async () => {
  const cells = Array.from({ length: 2500 }, (_, i) => `<span style="display:inline-block;padding:3px;margin:2px;border:1px solid #bbb">cell ${i}</span>`).join('');
  server = await startServer({ '/': `<title>Heavy page</title><body style="margin:0;font:13px sans-serif">${cells}</body>` });
  mozel = await launchMozel();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  await bridge('item:open-url', { input: `${server.url}/`, background: false });
  await expect(mozel.chrome.locator('.list .item', { hasText: 'Heavy page' })).toBeVisible();
  await mozel.chrome.mouse.move(700, 400);
  await mozel.chrome.waitForTimeout(1500);
  // Every place main gives the page's view, and the page's own resizes, from here on.
  await mozel.app.evaluate(({ WebContentsView }, origin) => {
    const g = globalThis as unknown as { __smooth: Array<{ t: number; width: number }> };
    g.__smooth = [];
    let proto = WebContentsView.prototype as unknown as Record<string, unknown>;
    while (!Object.prototype.hasOwnProperty.call(proto, 'setBounds')) proto = Object.getPrototypeOf(proto) as Record<string, unknown>;
    const original = proto['setBounds'] as (this: Electron.View, bounds: Electron.Rectangle) => void;
    proto['setBounds'] = function (this: Electron.View, bounds: Electron.Rectangle) {
      const contents = (this as Electron.WebContentsView).webContents;
      if (contents && !contents.isDestroyed() && contents.getURL().startsWith(origin)) g.__smooth.push({ t: Date.now(), width: bounds.width });
      return original.call(this, bounds);
    };
  }, server.url);
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

const pageResizes = () =>
  mozel.app.evaluate(async ({ webContents }, origin) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin))!;
    return (await contents.executeJavaScript('(() => { const n = window.__resizes ?? 0; window.__resizes = 0; if (!window.__counting) { window.__counting = true; addEventListener("resize", () => { window.__resizes = (window.__resizes ?? 0) + 1; }); } return n; })()')) as number;
  }, server.url);

for (const side of ['left', 'right'] as const) {
  for (const step of ['hide', 'pin'] as const) {
    test(`${side}: ${step === 'hide' ? 'hiding' : 'pinning again from a peek'} by a press sets off at once, every frame in time, the edges together`, async () => {
      const { chrome } = mozel;
      const sidebar = chrome.locator(side === 'left' ? '.sidebar:not(.sidebar-right)' : '.sidebar-right');
      const hiddenClass = side === 'left' ? /\bsidebar-hidden\b/ : /\bprojects-hidden\b/;
      const width = await chrome.evaluate(() => innerWidth);
      // Each test sets its own start (a failed one restarts the app): pinned to hide, hidden to pin.
      const hidden = await app().evaluate((el, cls) => el.classList.contains(cls), side === 'left' ? 'sidebar-hidden' : 'projects-hidden');
      if (hidden !== (step === 'pin')) {
        await menuCommand(mozel, side === 'left' ? 'Fold or Unfold Sidebar' : 'Fold or Unfold Projects');
        await expect.poll(() => chrome.locator('.glide-pic').count()).toBe(0);
        await chrome.waitForTimeout(400);
      }
      if (step === 'pin') {
        // Out for a peek (over the stage), then its button pins it.
        await chrome.mouse.move(side === 'left' ? 2 : width - 2, 300);
        await expect.poll(() => sidebar.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
        await chrome.mouse.move(side === 'left' ? 120 : width - 120, 300, { steps: 3 });
        await chrome.waitForTimeout(300);
      }
      await pageResizes();
      await mozel.app.evaluate(() => {
        (globalThis as unknown as { __smooth: unknown[] }).__smooth = [];
      });
      const button = sidebar.locator('.titlebar > .iconbtn').first();
      const box = (await button.boundingBox())!;
      await chrome.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      const recording = frames(side, 1200);
      await chrome.waitForTimeout(80);
      // A press as a hand makes it: down, about a tenth of a second, up.
      await chrome.mouse.down();
      await chrome.waitForTimeout(110);
      const up = Date.now();
      await chrome.mouse.up();
      const seen = await recording;
      if (step === 'hide') await expect(app()).toHaveClass(hiddenClass);
      else await expect(app()).not.toHaveClass(hiddenClass);
      await chrome.mouse.move(width / 2, 400);

      // The motion: from the first frame the pane's edge on this side differs from the one before, to the last. (The pane,
      // not the stage: at the right the stage takes its new width at once and its panes glide to it.)
      const edge = (f: (typeof seen)[number]) => (side === 'left' ? f.pane[0] : f.pane[1]);
      const moved = seen.map((f, i) => i > 0 && Math.abs(edge(f) - edge(seen[i - 1]!)) > 0.05);
      const first = moved.indexOf(true);
      const last = moved.lastIndexOf(true);
      expect(first, 'the pane moved').toBeGreaterThan(0);
      const motion = seen.slice(first - 1, last + 1);
      // Sets off within two frames at 60 a second of the button coming up.
      const delay = seen[first]!.t - up;
      // No frame on the way later than one and a half of 60 a second.
      const late = motion.slice(1).filter((f, i) => f.raf - motion[i]!.raf > 25).length;
      // The sidebar's edge and the stage's travel together: the gutter between them (0 pinned, 8 hidden at the left; at the
      // right the stage's edge and the sidebar's meet when pinned and stand 8 apart when hidden) is the share of the way the
      // sidebar has gone, at every frame. (Pinning from a peek: the sidebar stands still and only the stage moves.)
      let gapOff = 0;
      if (step === 'hide') {
        const span = side === 'left' ? motion[0]!.sidebar![1] : width - motion[0]!.sidebar![0];
        for (const f of motion) {
          if (!f.sidebar) continue;
          const gone = side === 'left' ? (motion[0]!.sidebar![1] - f.sidebar[1]) / span : (f.sidebar[0] - motion[0]!.sidebar![0]) / span;
          const gap = side === 'left' ? f.pane[0] - f.sidebar[1] : f.sidebar[0] - f.pane[1];
          gapOff = Math.max(gapOff, Math.abs(gap - 8 * gone));
        }
      }
      const places = await mozel.app.evaluate(() => (globalThis as unknown as { __smooth: Array<{ t: number; width: number }> }).__smooth);
      await expect.poll(() => chrome.locator('.glide-pic').count()).toBe(0);
      const resizes = await pageResizes();
      const summary = `${side} ${step}: delay ${delay} ms, ${motion.length} frames, ${late} late, gutter off by ${gapOff.toFixed(2)} pt, ${places.length} places, ${resizes} resizes`;
      console.log(summary);
      expect(delay, summary).toBeLessThanOrEqual(34);
      expect(late, summary).toBeLessThanOrEqual(1);
      expect(gapOff, summary).toBeLessThanOrEqual(1);
      expect(places.length, summary).toBeLessThanOrEqual(2);
      expect(resizes, summary).toBeLessThanOrEqual(1);
    });
  }
}
