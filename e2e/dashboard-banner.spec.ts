// The Dashboard's banner: Mozel's planet in the middle of a plate of 48 px, a third under a surface of the
// space's colour, its melted cells spread along the surface. No word on it: "Dashboard" is its name and tooltip. With the
// dashboard in front the surface falls and the whole planet stands above it; a press of the pointer lets the surface
// glide, a key, the menu bar or Reduce Motion move it at once. The planet reads on every ground the glass can give it.
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS, THROUGH_MAX, THROUGH_MIN } from '../src/shared/material.ts';
import { launchMozel, menuCommand, type App } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

let mozel: App;
const row = () => mozel.chrome.locator('.sidebar .dash-open');
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);

/** Where the surface stands, from the plate's top, and where the planet's foot is. */
const shape = () =>
  mozel.chrome.evaluate(() => {
    const plate = document.querySelector('.sidebar .dash-row')!.getBoundingClientRect();
    const surface = document.querySelector('.sidebar .dash-surface')!.getBoundingClientRect();
    const ball = document.querySelector('.sidebar .dash-orb svg')!.getBoundingClientRect();
    const wide = Number(getComputedStyle(document.querySelector('.sidebar .dash-spread.wide')!).opacity);
    return { surface: Math.round(surface.top + surface.height / 2 - plate.top), foot: Math.round(ball.bottom - plate.top), wide };
  });

/**
 * Every place the surface stood at, frame by frame, from now until `ms` after `act` began: a glide shows places between
 * the two ends, a change at once shows only the ends.
 */
async function framesOf(act: () => Promise<unknown>, ms = 500): Promise<number[]> {
  await mozel.chrome.evaluate((span) => {
    const w = window as unknown as { __surface: number[] };
    w.__surface = [];
    const plate = document.querySelector('.sidebar .dash-row')!;
    const line = document.querySelector('.sidebar .dash-surface')!;
    const start = performance.now();
    const step = (): void => {
      w.__surface.push(Math.round((line.getBoundingClientRect().top - plate.getBoundingClientRect().top) * 10) / 10);
      if (performance.now() - start < span) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }, ms + 150);
  await act();
  await mozel.chrome.waitForTimeout(ms + 250);
  return mozel.chrome.evaluate(() => (window as unknown as { __surface: number[] }).__surface);
}
const between = (frames: number[]): number[] => frames.filter((y) => y > 27 && y < 40);

test.beforeAll(async () => {
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'] });
});
test.afterAll(async () => {
  await mozel?.close();
});

test('the row is a banner: no word, named Dashboard, the planet whole pixels in its middle, a third under the surface', async () => {
  const { chrome } = mozel;
  await expect(row()).toHaveAttribute('aria-label', 'Dashboard');
  await expect(row()).toHaveAttribute('title', /^Dashboard: /);
  expect(await row().innerText()).toBe('');
  const box = await chrome.locator('.sidebar .dash-row').boundingBox();
  expect(box!.height).toBe(48);
  const ball = await chrome.locator('.sidebar .dash-orb svg').evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
  expect([ball.width, ball.height]).toEqual([32, 32]);
  expect([ball.x % 1, ball.y % 1]).toEqual([0, 0]);
  expect(Math.abs(ball.x + 16 - (box!.x + box!.width / 2))).toBeLessThanOrEqual(0.5);
  // At rest: the surface 27 px down, the planet's foot 9 px under it, the cells spread out along it.
  expect(await shape()).toEqual({ surface: 27, foot: 36, wide: 1 });
  // Sand to the left of the planet, sea to the right, as its coast runs.
  const sides = await chrome.evaluate(() => {
    const mid = document.querySelector('.sidebar .dash-orb svg')!.getBoundingClientRect();
    const cells = [...document.querySelectorAll('.sidebar .dash-spread.wide rect')].map((c) => ({ sand: c.classList.contains('planet-sand'), x: c.getBoundingClientRect().left }));
    const left = cells.filter((c) => c.x < mid.left + 16);
    const right = cells.filter((c) => c.x >= mid.left + 16);
    return { left: left.filter((c) => c.sand).length / left.length, right: right.filter((c) => c.sand).length / right.length };
  });
  expect(sides.left).toBeGreaterThan(0.5);
  expect(sides.right).toBeLessThan(0.25);
});

test('a press of the pointer opens the dashboard and the surface glides down: the whole planet above it; a second press, back', async () => {
  const { chrome } = mozel;
  const frames = await framesOf(() => row().click());
  await expect(chrome.locator('.dash-layer')).toBeVisible();
  await expect(row()).toHaveAttribute('aria-pressed', 'true');
  expect(between(frames).length, frames.join(' ')).toBeGreaterThan(2);
  const front = await shape();
  expect(front).toEqual({ surface: 41, foot: 36, wide: 0 });
  expect(front.foot).toBeLessThan(front.surface);
  const back = await framesOf(() => row().click());
  await expect(chrome.locator('.dash-layer')).toBeHidden();
  expect(between(back).length, back.join(' ')).toBeGreaterThan(2);
  expect(await shape()).toEqual({ surface: 27, foot: 36, wide: 1 });
});

test('from the keyboard, the menu bar or under Reduce Motion the surface moves at once', async () => {
  const { chrome } = mozel;
  // Return on the focused banner.
  await row().focus();
  let frames = await framesOf(() => chrome.keyboard.press('Enter'));
  await expect(chrome.locator('.dash-layer')).toBeVisible();
  expect(between(frames), frames.join(' ')).toEqual([]);
  expect((await shape()).surface).toBe(41);
  // Escape puts it away, at once.
  await expect(chrome.locator('.launcher-input')).toBeFocused();
  frames = await framesOf(() => chrome.keyboard.press('Escape'));
  await expect(chrome.locator('.dash-layer')).toBeHidden();
  expect(between(frames), frames.join(' ')).toEqual([]);
  // New Task from the menu bar (its key): at once.
  frames = await framesOf(() => menuCommand(mozel, 'New Task'));
  await expect(chrome.locator('.dash-layer')).toBeVisible();
  expect(between(frames), frames.join(' ')).toEqual([]);
  await chrome.locator('.launcher-input').press('Escape');
  await expect(chrome.locator('.dash-layer')).toBeHidden();
  // Reduce Motion: a press of the pointer too.
  await chrome.emulateMedia({ reducedMotion: 'reduce' });
  frames = await framesOf(() => row().click());
  await expect(chrome.locator('.dash-layer')).toBeVisible();
  expect(between(frames), frames.join(' ')).toEqual([]);
  frames = await framesOf(() => row().click());
  expect(between(frames), frames.join(' ')).toEqual([]);
  await chrome.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(chrome.locator('.dash-layer')).toBeHidden();
});

test('the planet reads on every ground: both looks, two colours, the least and the most glass, over the desktops; at the narrowest width too', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  const spaceId = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
  const read: Record<string, { sand: number; sea: number }> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    for (const [name, colour] of [['own', null], ['plum', '#94487f']] as const) {
      await bridge('space:colours', { spaceId, colour });
      for (const [through, grounds] of [[60, BEHIND_GROUNDS[scheme]], [THROUGH_MAX, BEHIND_GROUNDS[scheme]], [THROUGH_MIN, ['#ffffff', '#000000']]] as const) {
        await bridge('settings:set', { material: { through } });
        for (const width of [280, 220]) {
          await chrome.evaluate((w) => document.documentElement.style.setProperty('--sidebar-w', `${w}px`), width);
          await chrome.mouse.move(700, 500);
          await chrome.waitForTimeout(450);
          const png = (await chrome.screenshot()).toString('base64');
          const low = await chrome.evaluate(
            async ([data, onto]) => {
              const img = new Image();
              img.src = `data:image/png;base64,${data}`;
              await img.decode();
              const canvas = document.createElement('canvas');
              canvas.width = img.naturalWidth;
              canvas.height = img.naturalHeight;
              const context = canvas.getContext('2d', { willReadFrequently: true })!;
              const k = img.naturalWidth / innerWidth;
              const linear = (c: number): number => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
              const lum = (p: Uint8ClampedArray): number => 0.2126 * linear(p[0]!) + 0.7152 * linear(p[1]!) + 0.0722 * linear(p[2]!);
              const plate = document.querySelector('.sidebar .dash-row')!.getBoundingClientRect();
              const surface = document.querySelector('.sidebar .dash-surface')!.getBoundingClientRect().top;
              // The cells above the surface, read at their middle; the plate beside the planet, above the surface.
              const cells = [...document.querySelectorAll('.sidebar .dash-orb .g-cell')].map((c) => ({ sand: c.classList.contains('planet-sand'), r: c.getBoundingClientRect() })).filter((c) => c.r.bottom < surface && c.r.width > 0);
              const at = (x: number, y: number) => context.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data;
              const out = { sand: 99, sea: 99 };
              for (const ground of onto) {
                context.fillStyle = ground;
                context.fillRect(0, 0, canvas.width, canvas.height);
                context.drawImage(img, 0, 0);
                const beside = lum(at(plate.left + plate.width / 2 - 34, plate.top + 12));
                for (const kind of ['sand', 'sea'] as const) {
                  const ratios = cells
                    .filter((c) => c.sand === (kind === 'sand'))
                    .map((c) => {
                      const v = lum(at(c.r.left + c.r.width / 2, c.r.top + c.r.height / 2));
                      return (Math.max(v, beside) + 0.05) / (Math.min(v, beside) + 0.05);
                    })
                    .sort((a, b) => a - b);
                  // The median cell of each colour: the planet is read as a whole, its shaded rim fades on purpose.
                  out[kind] = Math.min(out[kind], ratios[Math.floor(ratios.length / 2)] ?? 0);
                }
              }
              return out;
            },
            [png, grounds] as const,
          );
          read[`${scheme} ${name} ${through} % ${width}`] = { sand: Math.round(low.sand * 100) / 100, sea: Math.round(low.sea * 100) / 100 };
        }
      }
    }
  }
  console.log(JSON.stringify(read));
  for (const [where, low] of Object.entries(read)) {
    expect(low.sand, `sand, ${where}`).toBeGreaterThanOrEqual(3);
    expect(low.sea, `sea, ${where}`).toBeGreaterThanOrEqual(3);
  }
  // The planet stays whole and in the middle at the narrowest width.
  const narrow = await chrome.evaluate(() => {
    const plate = document.querySelector('.sidebar .dash-row')!.getBoundingClientRect();
    const ball = document.querySelector('.sidebar .dash-orb svg')!.getBoundingClientRect();
    return { width: plate.width, inside: ball.left >= plate.left && ball.right <= plate.right, off: Math.abs(ball.left + 16 - (plate.left + plate.width / 2)) };
  });
  expect(narrow.width).toBe(200);
  expect(narrow.inside).toBe(true);
  expect(narrow.off).toBeLessThanOrEqual(0.5);
  await chrome.evaluate(() => document.documentElement.style.removeProperty('--sidebar-w'));
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system', material: { through: 60 } });
  await bridge('space:colours', { spaceId, colour: null });
});
