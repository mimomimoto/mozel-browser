// An agent at work, shown in the right sidebar's rows. Each conversation wears a ball of pixels (lib/pixel-ball.ts): at
// work in its lead's mark (one of eight hues, told apart by colour alone, the ball always whole, lib/team-hue.ts), with
// a light that crosses it and, at its row's end, the twinkle in its colour (no sweep through the row); at rest, waiting
// or stopped, still, its state said by shape (a dot at its top right, a fallen cell). What runs below a lead stands
// beside its ball as cells. Nothing moves under less motion. The row's words keep 4.5 : 1 beside the twinkle. Against
// the stand-in host (main/host-stand-in.ts). Pictures go into MOZEL_SHOTS when it is set.
import { mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { gridCells } from '../src/renderer/lib/pixel-ball.ts';
import { HUES } from '../src/renderer/lib/team-hue.ts';
import type { StandInSpec } from '../src/main/host-stand-in.ts';
import { launchMozel, rightSidebarOnGlass, settled, type App } from './helpers.ts';

let mozel: App;
let base = '';
let standInFile = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

type Snap = { items: Record<string, { id: string; kind: string; threadId?: string }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as Snap).items).find((item) => item.threadId === threadId)?.id ?? null;
const rowSel = async (thread: string): Promise<string> => `.sidebar-right .item[data-id="${(await itemOf(`orca-${thread}`))!}"]`;

type Thread = NonNullable<StandInSpec['threads']>[number];
const standIn = (threads: Thread[], projects = [{ id: 'p-lantern', title: 'Lantern', root: path.join(base, 'lantern') }]): void => {
  writeFileSync(`${standInFile}.tmp`, JSON.stringify({ hostId: 'orca', version: '0.4.0', projects, threads } satisfies StandInSpec));
  renameSync(`${standInFile}.tmp`, standInFile);
};
const FIVE = (): Thread[] => [
  { id: 'a1', projectId: 'p-lantern', title: 'Tidy the settings page', providerInstanceId: 'claude', model: 'claude-haiku-5-5', status: 'idle' },
  { id: 'a2', projectId: 'p-lantern', title: 'Fix login redirect', providerInstanceId: 'claude', model: 'claude-opus-5-5', status: 'running', workingSince: Date.now() - 90_000 },
  { id: 'a3', projectId: 'p-lantern', title: 'Rename the store', providerInstanceId: 'codex', model: 'gpt-5.5-codex', status: 'waiting' },
  { id: 'a4', projectId: 'p-lantern', title: 'Docs for sync', providerInstanceId: 'claude', model: 'claude-sonnet-5', status: 'running', workingSince: Date.now() - 60_000, helpers: 2 },
  { id: 'a5', projectId: 'p-lantern', title: 'Profile cold start', providerInstanceId: 'codex', model: 'gpt-5.5-codex', status: 'failed' },
];

/** What a row's ball says, read in one evaluate (rows are drawn anew on every change). */
const look = (selector: string) =>
  mozel.chrome.evaluate((sel) => {
    const row = document.querySelector(sel);
    const ball = row?.querySelector<HTMLElement>(':scope > .ico > .pball');
    if (!row || !ball) return null;
    const names = (el: Element | null | undefined) => (el ? el.getAnimations().map((a) => (a as CSSAnimation).animationName).sort() : []);
    return {
      cls: ball.className,
      state: /\bs-(\w+)\b/.exec(ball.className)?.[1] ?? '',
      hue: ball.dataset['hue'] ?? null,
      tone: ball.dataset['tone'] ?? null,
      orbit: ball.dataset['orbit'] ?? '',
      ring: ball.querySelectorAll('.pb-asks').length,
      fell: ball.querySelectorAll('.pb-fell').length,
      sats: ball.querySelectorAll('.pb-sat').length,
      twinkle: row.querySelectorAll('.ico .pball.twinkling > .twk').length,
      light: names(ball.querySelector('.pb-cells > i')),
      twinkled: names(row.querySelector('.ico .pball.twinkling > .twk > i:not(.x)')),
      twinkleColour: row.querySelector('.ico .pball.twinkling > .twk > i:not(.x)') ? getComputedStyle(row.querySelector('.ico .pball.twinkling > .twk > i:not(.x)')!).backgroundColor : '',
      colour: getComputedStyle(ball.querySelector('.pb-cells')!).backgroundColor,
      disc: getComputedStyle(row.querySelector('.item-line-on') ?? row, '::before').content,
    };
  }, selector);

const shoot = async (name: string, scheme: 'dark' | 'light'): Promise<void> => {
  if (!SHOTS) return;
  const ground = await mozel.chrome.addStyleTag({ content: `html { background: ${BEHIND_GROUNDS[scheme][0]} !important; }` });
  await mozel.chrome.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const box = await mozel.chrome.evaluate(() => {
    const r = document.querySelector('.sidebar-right')!.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: Math.min(r.height, 760) };
  });
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`), clip: box });
  await ground.evaluate((node) => (node as Element).remove());
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-working-pixels-')));
  for (const dir of ['lantern', 'atlas', 'harbor']) mkdirSync(path.join(base, dir));
  standInFile = path.join(base, 'stand-in.json');
  standIn(FIVE());
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_HOST_STAND_IN: standInFile } });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  await expect.poll(() => itemOf('orca-a5')).not.toBeNull();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a conversation at work wears its ball in its mark, with the light crossing it and the twinkle at its row’s end in its colour (no sweep); at rest, waiting or stopped it is still and in the ink, its state said by shape', async () => {
  const [a1, a2, a3, a4, a5] = await Promise.all(['a1', 'a2', 'a3', 'a4', 'a5'].map(rowSel));
  await expect.poll(async () => (await look(a2!))?.state).toBe('works');
  const working = (await look(a2!))!;
  // At work: a lead's ball, in a hue, a whole ball (every ball is), moving; its row carries the twinkle, no sweep.
  expect(working.cls).toMatch(/\bpb-lead\b/);
  expect(working.cls).toMatch(/\bmoves\b/);
  expect(working.hue).not.toBeNull();
  expect(working.cls).toMatch(/\bpbm-whole\b/);
  expect(working.twinkle).toBe(1);
  expect(working.light).toEqual(['pb-light']);
  expect(working.twinkled).toEqual(['twk-blink']);
  expect(await mozel.chrome.evaluate((sel) => document.querySelector(sel)!.querySelectorAll('.pb-sweep').length, a2!)).toBe(0);
  // In its team's colour, as its ball.
  expect(working.twinkleColour).toBe(working.colour);
  // No accent's disc before what it runs on: the ball says it works.
  expect(working.disc).toBe('none');
  // The other lead at work holds another hue; what runs below it (two helpers) stands beside its ball as two cells.
  const other = (await look(a4!))!;
  expect(other.state).toBe('works');
  expect(other.hue).not.toBeNull();
  expect(other.hue).not.toBe(working.hue);
  expect(other.sats).toBe(2);
  expect(other.orbit).toBe('ff');
  // At rest, waiting or stopped: still, no twinkle, in its own colour all the same (it only stops moving); waiting wears
  // a still dot at its top right, stopped one fallen cell.
  for (const [sel, state, ring, fell] of [[a1, 'still', 0, 0], [a3, 'asks', 1, 0], [a5, 'failed', 0, 1]] as const) {
    const one = (await look(sel!))!;
    expect(one.state, sel).toBe(state);
    expect(one.hue, sel).not.toBeNull();
    expect(one.cls, sel).toMatch(/\btoned\b/);
    expect(one.twinkle, sel).toBe(0);
    expect(one.light, sel).toEqual([]);
    expect([one.ring, one.fell], sel).toEqual([ring, fell]);
  }
  // The colour of a ball at rest is its hue, not the row's muted ink.
  expect((await look(a1!))!.colour).not.toBe(await mozel.chrome.evaluate(() => getComputedStyle(document.querySelector('.sidebar-right .item-line')!).color));
  for (const scheme of ['dark', 'light'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await settled(mozel.chrome, '.sidebar-right');
    await shoot(`rows-${scheme}`, scheme);
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
});

test('a row drawn again goes on where its twinkle was: the blink does not start over', async () => {
  const a2 = await rowSel('a2');
  const phase = () =>
    mozel.chrome.evaluate((sel) => {
      const grain = document.querySelector(sel)?.querySelector<HTMLElement>('.ico .pball.twinkling > .twk > i:not(.x)');
      const anim = grain?.getAnimations()[0];
      const local = Number(anim?.effect?.getComputedTiming().progress ?? Number.NaN) * 1600;
      const mark = grain?.parentElement;
      const old = mark?.dataset['old'] === '1';
      if (mark) mark.dataset['old'] = '1';
      return { at: Date.now(), phase: local % 1600, old };
    }, a2);
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!.focus());
  await expect.poll(() => mozel.chrome.evaluate((sel) => document.querySelector(sel)?.querySelector('.ico .pball.twinkling > .twk > i:not(.x)')?.getAnimations()[0]?.playState ?? 'none', a2)).toBe('running');
  const before = await phase();
  // A change of another row's title draws the list again.
  const threads = FIVE();
  threads[0] = { ...threads[0]!, title: 'Tidy the settings page, again' };
  standIn(threads);
  await expect(mozel.chrome.locator('.sidebar-right .item .label', { hasText: /^Tidy the settings page, again$/ })).toHaveCount(1);
  const after = await phase();
  // A new mark (the row was drawn anew), on the same clock.
  expect(after.old).toBe(false);
  const drift = (((after.phase - before.phase - (after.at - before.at)) % 1600) + 1600 + 800) % 1600 - 800;
  expect(Math.abs(drift), `drift ${drift} ms`).toBeLessThan(150);
});

test('at work, then at rest: the twinkle goes at once and the ball keeps its colour, still', async () => {
  const a2 = await rowSel('a2');
  const working = (await look(a2))!;
  expect(working.twinkle).toBe(1);
  const threads = FIVE();
  threads[1] = { ...threads[1]!, status: 'idle' };
  standIn(threads);
  await expect.poll(async () => (await look(a2))?.state).toBe('still');
  const rest = (await look(a2))!;
  expect([rest.hue, rest.twinkle, rest.light.length]).toEqual([working.hue, 0, 0]);
  standIn(FIVE());
  await expect.poll(async () => (await look(a2))?.state).toBe('works');
});

test('less motion: nothing moves; a row at work keeps its ball in its mark and a still twinkle', async () => {
  const a2 = await rowSel('a2');
  await mozel.chrome.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(async () => (await look(a2))?.twinkled.length).toBe(0);
  const still = (await look(a2))!;
  expect([still.light, still.twinkled, still.twinkle]).toEqual([[], [], 1]);
  expect(still.hue).not.toBeNull();
  // The satellites stand still too.
  const sats = await mozel.chrome.evaluate((sel) => [...document.querySelector(sel)!.querySelectorAll('.pb-sat')].flatMap((el) => el.getAnimations()).length, await rowSel('a4'));
  expect(sats).toBe(0);
  await mozel.chrome.emulateMedia({ reducedMotion: 'no-preference' });
});

test('many at work at once: eight marks, one hue each, the first eight to begin take them in turn; the ninth and on in the ink; a mark is worn by one at a time and goes to one at work when its own stops', async () => {
  const projects = ['lantern', 'atlas', 'harbor'].map((name) => ({ id: `p-${name}`, title: name, root: path.join(base, name) }));
  const now = Date.now();
  const many: Thread[] = Array.from({ length: 10 }, (_, index) => ({ id: `m${String(index)}`, projectId: projects[index % 3]!.id, title: `Task ${String(index + 1).padStart(2, '0')}`, providerInstanceId: 'claude', model: 'claude-haiku-5-5', status: 'running', workingSince: now - (100 - index) * 1000 }));
  standIn(many, projects);
  await expect.poll(() => itemOf('orca-m9')).not.toBeNull();
  const marks = async () =>
    mozel.chrome.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.sidebar-right .item')].flatMap((row) => {
        const ball = row.querySelector<HTMLElement>(':scope > .ico > .pball.s-works');
        const title = row.querySelector('.label')?.textContent ?? '';
        return ball && /^Task \d\d$/.test(title) ? [{ title, tone: ball.dataset['tone'] ?? null, hue: ball.dataset['hue'] ?? null, whole: ball.classList.contains('pbm-whole'), group: row.closest('.tab-group')?.querySelector('.tab-group-head .name')?.textContent ?? '' }] : [];
      }),
    );
  await expect.poll(async () => (await marks()).length).toBe(10);
  const all = await marks();
  const extra = all.filter((one) => one.title === 'Task 09' || one.title === 'Task 10');
  const toned = all.filter((one) => !extra.includes(one));
  // Eight marks, each worn once, each a hue of its own; every ball whole. The two that began last hold none: every hue is
  // held by a lead at work, so they wear the ink (a second ball in a held hue would say two conversations are one).
  expect(new Set(toned.map((one) => one.tone)).size).toBe(8);
  expect([...new Set(toned.map((one) => one.hue))].sort()).toEqual(['0', '1', '2', '3', '4', '5', '6', '7']);
  expect(all.every((one) => one.whole)).toBe(true);
  expect(extra.map((one) => one.hue)).toEqual([null, null]);
  for (const scheme of ['dark', 'light'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await settled(mozel.chrome, '.sidebar-right');
    await shoot(`many-${scheme}`, scheme);
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  // Task 01 stops: one at work outranks the recent turns of one that stopped, so the first in the ink (Task 09, which
  // began before Task 10) takes Task 01's hue; Task 10 stays in the ink; no hue is worn twice.
  const first = toned.find((one) => one.title === 'Task 01')!.tone;
  standIn(many.map((one) => (one.id === 'm0' ? { ...one, status: 'idle' } : one)), projects);
  await expect.poll(async () => (await marks()).length).toBe(9);
  const after = await marks();
  expect(after.find((one) => one.title === 'Task 09')!.tone).toBe(first);
  const held = after.filter((one) => one.title !== 'Task 10');
  expect(new Set(held.map((one) => one.tone)).size).toBe(8);
  // The others kept theirs; Task 10 still holds none.
  for (const one of held.filter((each) => each.title !== 'Task 09')) expect(one.tone, one.title).toBe(toned.find((each) => each.title === one.title)!.tone);
  expect(after.find((one) => one.title === 'Task 10')!.hue).toBeNull();
  standIn(FIVE());
  await expect.poll(() => itemOf('orca-a5')).not.toBeNull();
});

test('eight at work: eight different colours on the right sidebar’s marks, each its hue, every ball whole, read from the pixels on the real glass by night and by day', async () => {
  const projects = ['lantern', 'atlas'].map((name) => ({ id: `p-${name}`, title: name, root: path.join(base, name) }));
  const now = Date.now();
  const eight: Thread[] = Array.from({ length: 8 }, (_, index) => ({ id: `e${String(index)}`, projectId: projects[index % 2]!.id, title: `Lead ${String(index + 1)}`, providerInstanceId: 'claude', model: 'claude-haiku-5-5', status: 'running', workingSince: now - (100 - index) * 1000 }));
  standIn(eight, projects);
  await expect.poll(() => itemOf('orca-e7')).not.toBeNull();
  await expect.poll(() => mozel.chrome.evaluate(() => [...document.querySelectorAll('.sidebar-right .item .label')].filter((label) => /^Lead \d$/.test(label.textContent ?? '') && label.closest('.item')!.querySelector(':scope > .ico > .pball.s-works')).length)).toBe(8);
  // Still twinkles (less motion), so that a picture holds every lit cell of each.
  await mozel.chrome.emulateMedia({ reducedMotion: 'reduce' });
  // The ball's 29 cells within 12 units of its middle (of 32; the circle is 13.5): the rim's cells are cut by the circle
  // and the faintest of them, at the lower right, stand within a few steps of the ground. A hollow ball would leave nine
  // of these dark, a checker sixteen.
  const cells = gridCells().filter((cell) => Math.hypot(cell.x + 1.5 - 15.5, cell.y + 1.5 - 15.5) <= 12);
  /** Every Lead row's mark, read from a picture of the sidebar on its glass: the twinkle's colour, then (the twinkle set aside) how many of the ball's cells are lit. */
  const read = async (scheme: 'dark' | 'light') => {
    const ground = await mozel.chrome.addStyleTag({ content: `html { background: ${BEHIND_GROUNDS[scheme][0]} !important; }` });
    await mozel.chrome.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const boxes = await mozel.chrome.evaluate(() => {
      const side = document.querySelector('.sidebar-right')!.getBoundingClientRect();
      const rows = [...document.querySelectorAll<HTMLElement>('.sidebar-right .item')].filter((row) => /^Lead \d$/.test(row.querySelector('.label')?.textContent ?? ''));
      return {
        side: { x: side.x, y: side.y, width: side.width, height: side.height },
        rows: rows.map((row) => {
          const ball = row.querySelector<HTMLElement>(':scope > .ico > .pball')!;
          const r = ball.querySelector('.pb-cells')!.getBoundingClientRect();
          return { title: row.querySelector('.label')!.textContent, hue: ball.dataset['hue'] ?? null, box: { x: r.x - side.x, y: r.y - side.y, width: r.width, height: r.height } };
        }),
      };
    });
    const shot = async () => (await mozel.chrome.screenshot({ clip: boxes.side })).toString('base64');
    const twinkles = await shot();
    // The twinkle aside, the ball's own cells shown, the light that crosses them hidden.
    const bare = await mozel.chrome.addStyleTag({ content: '.sidebar-right .twk-ball { display: none !important; } .sidebar-right .pball.twinkling > .pb-cells { visibility: visible !important; } .sidebar-right .pb-cells > i { display: none !important; }' });
    await mozel.chrome.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const balls = await shot();
    if (SHOTS) writeFileSync(path.join(SHOTS, `eight-balls-${scheme}.png`), Buffer.from(balls, 'base64'));
    await bare.evaluate((node) => (node as Element).remove());
    await ground.evaluate((node) => (node as Element).remove());
    return mozel.chrome.evaluate(
      async ({ twinkles, balls, boxes, cells }) => {
        const pixels = async (b64: string) => {
          const img = new Image();
          img.src = `data:image/png;base64,${b64}`;
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext('2d')!;
          ctx.drawImage(img, 0, 0);
          return { data: ctx.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, scale: canvas.width / boxes.side.width };
        };
        const a = await pixels(twinkles);
        const b = await pixels(balls);
        const at = (p: typeof a, x: number, y: number) => {
          const i = (Math.round(y * p.scale) * p.width + Math.round(x * p.scale)) * 4;
          return [p.data[i]!, p.data[i + 1]!, p.data[i + 2]!];
        };
        const far = (c: number[], g: number[]) => Math.hypot(c[0]! - g[0]!, c[1]! - g[1]!, c[2]! - g[2]!);
        return boxes.rows.map((row) => {
          const { x, y, width, height } = row.box;
          const ground = at(b, x - 6, y + height / 2);
          // The twinkle: the colour most of its lit device pixels have.
          const count = new Map<string, number>();
          for (let py = y; py < y + height; py += 1 / a.scale)
            for (let px = x; px < x + width; px += 1 / a.scale) {
              const c = at(a, px, py);
              if (far(c, ground) < 40) continue;
              const key = `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
              count.set(key, (count.get(key) ?? 0) + 1);
            }
          const colour = [...count].sort((p, q) => q[1] - p[1])[0]?.[0] ?? null;
          // The ball: each of its cells read at its middle; lit when it stands off the ground by a quarter of the way to its
          // hue (the faintest cell is the hue at 42 % by night, 55 % by day).
          const hue = colour ? [1, 3, 5].map((i) => Number.parseInt(colour.slice(i, i + 2), 16)) : ground;
          const dark = cells.filter((cell) => far(at(b, x + ((cell.x + 1.5) / 32) * width, y + ((cell.y + 1.5) / 32) * height), ground) < 0.25 * far(hue, ground));
          const lit = cells.length - dark.length;
          const miss = dark.map((cell) => `${String(cell.x)},${String(cell.y)}:${at(b, x + ((cell.x + 1.5) / 32) * width, y + ((cell.y + 1.5) / 32) * height).join('/')}`).join(' ');
          return { title: row.title, hue: row.hue, colour, lit, miss, box: `${String(x)},${String(y)},${String(width)}`, ground: `#${ground.map((v) => v.toString(16).padStart(2, '0')).join('')}` };
        });
      },
      { twinkles, balls, boxes, cells: cells.map((cell) => ({ x: cell.x, y: cell.y })) },
    );
  };
  const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  for (const scheme of ['dark', 'light'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await bridge('settings:set', { theme: scheme });
    await settled(mozel.chrome, '.sidebar-right');
    const marks = await read(scheme);
    console.log(`${scheme}: ${marks.map((one) => `${one.title} ${one.colour ?? '-'} (${String(one.lit)} lit on ${one.ground}${one.miss ? `; dark ${one.miss} in ${one.box}` : ''})`).join(', ')}`);
    expect(marks).toHaveLength(8);
    // Eight colours, each the hue its ball names, all eight hues of the palette.
    const want = HUES.map((hue) => (scheme === 'dark' ? hue.night : hue.day));
    expect(new Set(marks.map((one) => one.colour)).size, scheme).toBe(8);
    for (const one of marks) {
      expect(one.colour, `${scheme} ${one.title}`).not.toBeNull();
      const expected = rgb(want[Number(one.hue)]!);
      const seen = rgb(one.colour!);
      expect(Math.max(...seen.map((v, i) => Math.abs(v - expected[i]!))), `${scheme} ${one.title}: ${one.colour!} for ${want[Number(one.hue)]!}`).toBeLessThanOrEqual(3);
      // Whole: every cell lit (a hollow ball leaves its middle nine dark, a checker every other cell).
      expect(one.lit, `${scheme} ${one.title}: lit cells`).toBe(cells.length);
    }
    expect(marks.map((one) => Number(one.hue)).sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    await shoot(`eight-${scheme}`, scheme);
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  await bridge('settings:set', { theme: 'system' });
  standIn(FIVE());
  await expect.poll(() => itemOf('orca-a5')).not.toBeNull();
});

test('the words of a row keep 4.5 : 1 beside the twinkle, on every material, by night and by day, at 220 and 420 pt', async () => {
  test.setTimeout(420_000);
  const a2 = await rowSel('a2');
  await expect.poll(async () => (await look(a2))?.state).toBe('works');
  await mozel.chrome.mouse.move(700, 400);
  // Read when a row's title has its colour (the rows carry no provider's mark).
  const read = await rightSidebarOnGlass(mozel.chrome, '.sidebar-right .list', '.sidebar-right .list .item .label');
  const lowest = Object.entries(read).reduce((a, b) => (b[1].low < a[1].low ? b : a));
  console.log(`lowest beside the twinkle: ${lowest[1].low.toFixed(2)} (${lowest[0]}: ${lowest[1].which})`);
  expect(Object.keys(read)).toHaveLength(64);
  for (const [name, one] of Object.entries(read)) expect(one.lines, `${name}: lines read`).toBeGreaterThan(5);
  expect(Object.entries(read).filter(([, one]) => one.low < 4.5).map(([name, one]) => `${name}: ${one.low.toFixed(2)} (${one.which})`)).toEqual([]);
});

test('the score draws a turn as a bar of cells: its lead’s mark only on the turn that runs (swept on the row’s clock) and on the recent ones, paler; older turns and a lead without a mark in the ink; a child paler', async () => {
  // The score's lines come from the hosts' threads, which the stand-in does not give; its bars are built here as
  // components/score.ts builds them (`score-lrow toned pat-…`, the `score-spot` classes of shared/score.ts turnBarClass,
  // the sweep), in the chrome page with its own stylesheet.
  const read = () =>
    mozel.chrome.evaluate(() => {
      document.querySelector('#wp-probe')?.remove();
      const holder = document.createElement('section');
      holder.id = 'wp-probe';
      holder.className = 'score';
      holder.style.cssText = 'position:fixed;left:40px;top:40px;width:420px;z-index:99';
      holder.innerHTML = `<div class="score-canvas" style="position:relative;height:160px">
        <div class="score-lrow toned" data-row="lead" style="top:0"><button class="score-spot running" data-b="run" style="left:200px;width:80px"><span class="score-sweep"></span></button><button class="score-spot completed recent" data-b="recent" style="left:100px;width:60px"></button><button class="score-spot completed" data-b="old" style="left:10px;width:60px"></button></div>
        <div class="score-lrow toned kid" data-row="kid" style="top:38px"><button class="score-spot running" data-b="kidrun" style="left:200px;width:80px"><span class="score-sweep"></span></button></div>
        <div class="score-lrow toned" data-row="lead4" style="top:76px"><button class="score-spot running" data-b="run4" style="left:200px;width:80px"><span class="score-sweep"></span></button></div>
        <div class="score-lrow" data-row="ink" style="top:114px"><button class="score-spot running" data-b="inkrun" style="left:200px;width:80px"></button><button class="score-spot completed recent" data-b="inkrecent" style="left:100px;width:60px"></button></div>
      </div>`;
      for (const row of holder.querySelectorAll<HTMLElement>('.score-lrow.toned')) row.style.setProperty('--sc-c', row.dataset['row'] === 'lead4' ? 'var(--team-7)' : 'var(--team-1)');
      document.body.append(holder);
      const out: Record<string, { bg: string; mask: string; anims: string[] }> = {};
      for (const bar of holder.querySelectorAll<HTMLElement>('[data-b]')) {
        const style = getComputedStyle(bar);
        out[bar.dataset['b']!] = { bg: style.backgroundColor, mask: style.webkitMaskImage || style.maskImage, anims: [...bar.querySelectorAll('.score-sweep')].flatMap((el) => el.getAnimations().map((a) => (a as CSSAnimation).animationName)) };
      }
      // The colours to compare with, read inside the band (its surface gives the ink its own value).
      const probe = document.createElement('i');
      probe.style.color = 'var(--team-1)';
      holder.append(probe);
      const hue = getComputedStyle(probe).color;
      probe.style.color = 'var(--team-7)';
      const hue7 = getComputedStyle(probe).color;
      probe.style.color = 'color-mix(in srgb, var(--fg-muted) 62%, transparent)';
      const ink = getComputedStyle(probe).color;
      probe.remove();
      return { out, hue, hue7, ink };
    });
  for (const scheme of ['dark', 'light'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    const { out, hue, hue7, ink } = await read();
    // The turn that runs: the lead's hue, its cells, and the sweep moving.
    expect(out['run']!.bg, scheme).toBe(hue);
    expect(out['run']!.mask, scheme).toContain('repeating-linear-gradient');
    expect(out['run']!.anims, scheme).toEqual(['pb-sweep']);
    // A recent turn: the hue made paler; an older one and every bar of a lead without a mark: the ink.
    expect(out['recent']!.bg, scheme).not.toBe(hue);
    expect(out['recent']!.bg, scheme).toMatch(/^color\(srgb|^rgba\(/);
    expect(out['old']!.bg, scheme).toBe(ink);
    expect(out['inkrun']!.bg, scheme).toBe(ink);
    expect(out['inkrecent']!.bg, scheme).toBe(ink);
    // A child's running turn is paler than its lead's. A lead in the eighth hue draws its bar in it, in the same cells as
    // the first (no pattern of its own).
    expect(out['kidrun']!.bg, scheme).not.toBe(hue);
    expect(out['run4']!.bg, scheme).toBe(hue7);
    expect(out['run4']!.mask, scheme).toBe(out['run']!.mask);
  }
  // Less motion: the sweep stands still.
  await mozel.chrome.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  expect((await read()).out['run']!.anims).toEqual([]);
  await mozel.chrome.emulateMedia({ reducedMotion: 'no-preference' });
  await mozel.chrome.evaluate(() => document.querySelector('#wp-probe')?.remove());
});

test('a child at work wears its lead’s mark made paler', async () => {
  const look = await mozel.chrome.evaluate(() => {
    const make = (cls: string) => {
      const ball = document.createElement('span');
      ball.className = `pball ${cls}`;
      ball.dataset['hue'] = '2';
      const cells = document.createElement('span');
      cells.className = 'pb-cells';
      ball.append(cells);
      document.body.append(ball);
      const colour = getComputedStyle(cells).backgroundColor;
      ball.remove();
      return colour;
    };
    return { lead: make('pb-lead s-works pb-h2'), child: make('pb-child s-works pb-h2') };
  });
  expect(look.child).not.toBe(look.lead);
  expect(look.child).toMatch(/0\.62\)$|\/ 0\.62\)$/);
});
