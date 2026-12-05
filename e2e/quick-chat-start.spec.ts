// A quick chat begins in its own tab, at once: the first message stands in
// the chat as the user's bubble within 100 ms of Return, the field empties, and the tab the user had stays the one tab
// of the chat (the same row, the same place, in front) while a slow host makes the thread; exactly one row and no
// right-sidebar row for it at every moment until the first answer; a launch the host refuses puts the words back into
// the same tab's field. Against the stand-ins for T3 Code's server and Orca's runtime, made slow as a real host is
// (the thread made 1.5 s after the ask, the run a second later). Every sample is printed (`timeline`), and with
// MOZEL_SHOTS=<folder> frames are kept, ten a second, from Return to the first answer.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchMozel, pairT3, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

type Snap = { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null; itemIds: string[] }>; items: Record<string, { id: string; kind: string; title: string; threadId?: string; quick?: boolean }> };
type Sample = { t: number; rows: Array<{ id: string; title: string }>; right: string[]; active: string | null; bubbles: number; sending: number; field: string; draft: boolean; panes: number };
type Timeline = { t0: number; samples: Sample[]; firstBubble: number | null; fieldEmpty: number | null; answer: number | null };

const call = (page: Page, c: string, p?: unknown) => page.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const conv = (page: Page) => page.locator('.pane.active .cv');

/**
 * Watches the window from now on: every 50 ms the left list's rows that are not among `others` (the chat's own: the empty
 * tab, and any other row made for it), the right list's new rows with its words, the row in front, the user's bubbles that hold `words`
 * in the conversation in front, the field and the stage's conversations; and, at every change of the page, the first
 * moment the bubble stood and the field was empty, and the first moment `answer` stood in the conversation. Times are
 * from Return (or from the ask), in ms.
 */
const watch = (page: Page, others: string[], rightOthers: string[], words: string, answer: string) =>
  page.evaluate(
    ([others, rightOthers, words, answer]) => {
      const w = window as unknown as { qcs: Timeline & { stop: () => void } };
      const left = new Set(others);
      const right = new Set(rightOthers);
      const line: Timeline = { t0: 0, samples: [], firstBubble: null, fieldEmpty: null, answer: null };
      const now = () => (line.t0 === 0 ? -1 : Math.round(performance.now() - line.t0));
      const pane = () => document.querySelector<HTMLElement>('.pane.active .cv');
      const bubbles = () => [...(pane()?.querySelectorAll<HTMLElement>('.cv-you') ?? [])].filter((el) => (el.textContent ?? '').includes(words) && el.getClientRects().length > 0);
      const look = (): void => {
        if (line.t0 === 0) return;
        if (line.firstBubble === null && bubbles().length > 0) line.firstBubble = now();
        const field = pane()?.querySelector<HTMLTextAreaElement>('.cv-input');
        if (line.fieldEmpty === null && field && field.value === '' && field.getClientRects().length > 0) line.fieldEmpty = now();
        if (line.answer === null && (pane()?.textContent ?? '').includes(answer)) line.answer = now();
      };
      const observer = new MutationObserver(look);
      observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      const sample = (): void => {
        if (line.t0 === 0) return;
        const rows = [...document.querySelectorAll<HTMLElement>('.sidebar:not(.sidebar-right) .item[data-id]')].filter((el) => !left.has(el.dataset['id']!) && el.getClientRects().length > 0);
        // (A row on the right for it would carry its words: rows of the host's projects that come in meanwhile are not counted.)
        const rights = [...document.querySelectorAll<HTMLElement>('.sidebar-right .item[data-id]')].filter((el) => !right.has(el.dataset['id']!) && el.getClientRects().length > 0 && (el.textContent ?? '').includes(words.slice(0, 20)));
        const active = document.querySelector<HTMLElement>('.sidebar:not(.sidebar-right) .item.active[data-id]');
        const field = pane()?.querySelector<HTMLTextAreaElement>('.cv-input');
        line.samples.push({
          t: now(),
          rows: rows.map((el) => ({ id: el.dataset['id']!, title: (el.querySelector('.title')?.textContent ?? el.textContent ?? '').trim().slice(0, 40) })),
          right: rights.map((el) => el.dataset['id']!),
          active: active?.dataset['id'] ?? null,
          bubbles: bubbles().length,
          sending: pane()?.querySelectorAll('.cv-sending').length ?? 0,
          field: field?.value ?? '(none)',
          draft: pane()?.classList.contains('cv-draft') ?? false,
          panes: [...document.querySelectorAll<HTMLElement>('.pane .cv')].filter((el) => el.getClientRects().length > 0).length,
        });
      };
      const timer = window.setInterval(sample, 50);
      // Return in the field starts the clock, before the app hears of it.
      const onKey = (event: KeyboardEvent): void => {
        if (event.key === 'Enter' && line.t0 === 0) {
          line.t0 = performance.now();
          sample();
        }
      };
      window.addEventListener('keydown', onKey, true);
      w.qcs = Object.assign(line, {
        stop: () => {
          sample();
          observer.disconnect();
          window.clearInterval(timer);
          window.removeEventListener('keydown', onKey, true);
        },
      });
    },
    [others, rightOthers, words, answer] as const,
  );
/** Starts the clock by hand (an ask that comes from ⌘T's own window, where no Return reaches this page). */
const startClock = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { qcs: Timeline };
  w.qcs.t0 = performance.now();
});
const stopWatch = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { qcs: Timeline & { stop: () => void } };
    w.qcs.stop();
    const line: Timeline = { t0: w.qcs.t0, samples: w.qcs.samples, firstBubble: w.qcs.firstBubble, fieldEmpty: w.qcs.fieldEmpty, answer: w.qcs.answer };
    return line;
  });

/**
 * Frames of the window, ten a second, while `until` is pending (MOZEL_SHOTS only): taken in the main process
 * (`capturePage`), as a page screenshot takes longer than a tenth of a second on a loaded machine.
 */
const film = async (mozel: App, name: string, until: Promise<unknown>): Promise<void> => {
  if (!SHOTS) return;
  await mozel.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!;
    const g = globalThis as unknown as { qcFrames: Array<{ t: number; png: string }>; qcFilming: boolean };
    g.qcFrames = [];
    g.qcFilming = true;
    const start = Date.now();
    void (async () => {
      while (g.qcFilming && g.qcFrames.length < 200) {
        const at = Date.now();
        const image = await win.webContents.capturePage();
        g.qcFrames.push({ t: at - start, png: image.resize({ width: Math.round(image.getSize().width / 2) }).toPNG().toString('base64') });
        const left = 100 - (Date.now() - at);
        if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
      }
    })();
  });
  await until;
  const frames = await mozel.app.evaluate(() => {
    const g = globalThis as unknown as { qcFrames: Array<{ t: number; png: string }>; qcFilming: boolean };
    g.qcFilming = false;
    return g.qcFrames;
  });
  const dir = path.join(SHOTS, name);
  mkdirSync(dir, { recursive: true });
  frames.forEach((frame, n) => writeFileSync(path.join(dir, `${String(n).padStart(3, '0')}-${frame.t}ms.png`), Buffer.from(frame.png, 'base64')));
};

/** What the timeline says, printed, and kept beside the frames. */
const report = (name: string, line: Timeline): void => {
  const changes: string[] = [];
  let last = '';
  for (const s of line.samples) {
    const key = JSON.stringify({ rows: s.rows, right: s.right, active: s.active, bubbles: s.bubbles, sending: s.sending, field: s.field.slice(0, 20), draft: s.draft, panes: s.panes });
    if (key !== last) changes.push(`${String(s.t).padStart(6)} ms  rows=${JSON.stringify(s.rows.map((r) => `${r.id.slice(0, 6)}:${r.title}`))} right=${s.right.length} active=${s.active?.slice(0, 6) ?? '-'} bubbles=${s.bubbles} sending=${s.sending} field=${JSON.stringify(s.field.slice(0, 20))} draft=${s.draft} panes=${s.panes}`);
    last = key;
  }
  const twoRows = line.samples.filter((s) => s.rows.length > 1);
  console.log(`[${name}] bubble at ${line.firstBubble} ms, field empty at ${line.fieldEmpty} ms, answer at ${line.answer} ms; two rows in ${twoRows.length} of ${line.samples.length} samples (${twoRows.length > 0 ? `${twoRows[0]!.t}–${twoRows.at(-1)!.t} ms` : 'never'}); two bubbles in ${line.samples.filter((s) => s.bubbles > 1).length}\n${changes.join('\n')}`);
  if (SHOTS) writeFileSync(path.join(SHOTS, `${name}.json`), JSON.stringify(line, null, 1));
};

/**
 * One tab for the chat at every sample, the user's own, in front; never a row on the right (a quick chat stands on the
 * left alone); the bubble once, and from its first moment in every sample (never an empty conversation between).
 */
const holdsOneTab = (line: Timeline, itemId: string): void => {
  const bad = line.samples.filter((s) => s.rows.length !== 1 || s.rows[0]!.id !== itemId || s.active !== itemId || s.right.length > 0 || s.bubbles > 1 || (line.firstBubble !== null && s.t > line.firstBubble && s.bubbles !== 1));
  expect(bad.slice(0, 5), `${bad.length} of ${line.samples.length} samples with another row, another tab in front, a row on the right, no bubble or a second one`).toEqual([]);
};

const front = async (page: Page) => {
  const now = (await call(page, 'state:get')) as Snap;
  const space = now.spaces.find((one) => one.id === now.activeSpaceId)!;
  return space.activeItemId ? now.items[space.activeItemId] : undefined;
};
const rowIds = (page: Page, side: 'left' | 'right') => page.evaluate((s) => [...document.querySelectorAll<HTMLElement>(`${s === 'left' ? '.sidebar:not(.sidebar-right)' : '.sidebar-right'} .item[data-id]`)].map((el) => el.dataset['id']!), side);

/** A new chat, its words typed and sent with Return, watched until `answer` stands in it. */
const begin = async (mozel: App, name: string, words: string, answer: string): Promise<{ itemId: string; line: Timeline }> => {
  const page = mozel.chrome;
  await call(page, 'palette:run', { action: { kind: 'command', command: 'new-quick-chat' }, mode: 'new' });
  await expect(conv(page)).toHaveClass(/cv-draft/);
  await expect(conv(page).locator('.cv-input')).toBeFocused();
  const draft = (await front(page))!;
  expect(draft.threadId).toMatch(/^draft-/);
  await page.keyboard.type(words);
  await expect(conv(page).locator('.cv-input')).toHaveValue(words);
  await watch(page, (await rowIds(page, 'left')).filter((id) => id !== draft.id), await rowIds(page, 'right'), words, answer);
  const answered = expect(conv(page)).toContainText(answer, { timeout: 30_000 });
  const frames = film(mozel, name, answered.catch(() => undefined));
  if (SHOTS) await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await answered.catch(() => undefined);
  await page.waitForTimeout(300);
  await frames;
  const line = await stopWatch(page);
  report(name, line);
  return { itemId: draft.id, line };
};

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.describe('through T3 Code', () => {
  let mozel: App;
  let fake: FakeT3;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-quick-start-')));
    fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
    mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
    await pairT3(mozel, fake, [], { keepOwn: true });
    // As a real host: the thread made 1.5 s after the ask, the launch answered a moment later, the run a second after.
    fake.launchesTake({ make: 1500, reply: 300, run: 1000 });
  });

  test.afterAll(async () => {
    await mozel?.close();
    await fake?.stop();
  });

  test('Return: the bubble within 100 ms, the field empty, one tab (the user’s own, in front) until the first answer', async () => {
    const page = mozel.chrome;
    fake.nextAnswer('Miso is a good name for a cat.');
    const { itemId, line } = await begin(mozel, 't3-return', 'What is a good name for a cat?', 'Miso is a good name');
    expect(line.answer, 'the answer came').not.toBeNull();
    expect(line.firstBubble, 'the bubble stood').not.toBeNull();
    expect(line.firstBubble!).toBeLessThanOrEqual(100);
    expect(line.fieldEmpty!).toBeLessThanOrEqual(100);
    holdsOneTab(line, itemId);
    // The same tab is the conversation now, on the left, in no folder.
    const now = (await front(page))!;
    expect(now.id).toBe(itemId);
    expect(now.threadId).toMatch(/^t3-/);
    expect(now.quick).toBe(true);
    // Its title is the host's (here the words, as T3 names a thread it was not asked to name).
    await expect(page.locator(`.sidebar:not(.sidebar-right) .item[data-id="${itemId}"]`)).toContainText('What is a good name for a cat?');
  });

  test('⌘T’s Ask in a new Quick Chat: the bubble at once in the new tab, one tab until the first answer', async () => {
    const page = mozel.chrome;
    const words = 'Plan a quiet weekend by the sea';
    fake.nextAnswer('Walk on the shore at dawn.');
    await watch(page, await rowIds(page, 'left'), await rowIds(page, 'right'), words, 'Walk on the shore');
    await startClock(page);
    const answered = expect(conv(page)).toContainText('Walk on the shore', { timeout: 30_000 });
    const frames = film(mozel, 't3-ask', answered.catch(() => undefined));
    if (SHOTS) await page.waitForTimeout(200);
    await call(page, 'palette:run', { action: { kind: 'ask', words }, mode: 'new' });
    await answered.catch(() => undefined);
    await page.waitForTimeout(300);
    await frames;
    const line = await stopWatch(page);
    report('t3-ask', line);
    expect(line.answer).not.toBeNull();
    // The tab made for it (none before the ask) is the one at every sample after its first.
    const made = line.samples.find((s) => s.rows.length > 0)!.rows[0]!.id;
    holdsOneTab({ ...line, samples: line.samples.filter((s) => s.rows.length > 0 || s.t > 500) }, made);
    // (From the ask in another window to the tab drawn: the bubble comes with the tab, never after it.)
    expect(line.firstBubble!).toBeLessThanOrEqual(1_000);
    expect(line.samples.filter((s) => s.rows.length > 0 && s.bubbles !== 1)).toEqual([]);
  });

  test('a launch T3 refuses: the words back in the field of the same tab, still one tab, the reason said', async () => {
    const page = mozel.chrome;
    fake.launchFails('T3 Code could not start the agent');
    await call(page, 'palette:run', { action: { kind: 'command', command: 'new-quick-chat' }, mode: 'new' });
    await expect(conv(page)).toHaveClass(/cv-draft/);
    await expect(conv(page).locator('.cv-input')).toBeFocused();
    const draft = (await front(page))!;
    const words = 'Will this one fail?';
    await page.keyboard.type(words);
    await page.keyboard.press('Enter');
    // At once the bubble; when the host has refused, the words in the field again and the draft as it was.
    await expect(conv(page).locator('.cv-you', { hasText: words })).toBeVisible({ timeout: 1_000 });
    await expect(conv(page).locator('.cv-input')).toHaveValue(words, { timeout: 10_000 });
    await expect(conv(page)).toHaveClass(/cv-draft/);
    await expect(conv(page).locator('.cv-you', { hasText: words })).toHaveCount(0);
    await expect(page.locator('.toast').filter({ hasText: /could not start the agent/ })).toBeVisible();
    expect((await front(page))!.id).toBe(draft.id);
    expect((await front(page))!.threadId).toMatch(/^draft-/);
    // Sent again, it begins.
    fake.nextAnswer('This one went through.');
    await expect(conv(page).locator('.cv-input')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(conv(page)).toContainText('This one went through', { timeout: 30_000 });
    expect((await front(page))!.id).toBe(draft.id);
  });
});

test.describe('through Orca', () => {
  let mozel: App;
  let fake: FakeOrca;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-quick-start-orca-')));
    fake = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 25 });
    mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
    await call(mozel.chrome, 'hosts:enable', { hostId: 'orca', on: true });
    await call(mozel.chrome, 'hosts:pair', { hostId: 'orca', link: fake.accessLink() });
    await expect.poll(async () => ((await call(mozel.chrome, 'hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
    const settings = (await call(mozel.chrome, 'settings:get')) as { mozelAi: { default: unknown; uses: Record<string, unknown> } };
    await call(mozel.chrome, 'settings:set', { mozelAi: { default: settings.mozelAi.default, uses: { ...settings.mozelAi.uses, quick: { hostId: 'orca', instanceId: 'claude', model: null, effort: null } } } });
    // As a real host: the chat made 1.5 s after the ask, its turn a second after the words were taken.
    fake.launchesTake(1500);
    fake.turnsStartAfter(1000);
  });

  test.afterAll(async () => {
    await mozel?.close();
    await fake?.stop();
  });

  test('Return: the bubble within 100 ms, the field empty, one tab (the user’s own, in front) until the first answer', async () => {
    const page = mozel.chrome;
    fake.nextAnswer('Wrens, owls and herons.');
    const { itemId, line } = await begin(mozel, 'orca-return', 'Name three quiet birds', 'Wrens, owls');
    expect(line.answer, 'the answer came').not.toBeNull();
    expect(line.firstBubble!).toBeLessThanOrEqual(100);
    expect(line.fieldEmpty!).toBeLessThanOrEqual(100);
    holdsOneTab(line, itemId);
    const now = (await front(page))!;
    expect(now.id).toBe(itemId);
    expect(now.threadId).toMatch(/^orca-/);
    expect(now.quick).toBe(true);
  });
});
