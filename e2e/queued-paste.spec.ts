// A long paste sent while the agent works, so that it waits in the queue. Its queued row stands as the message will
// once sent: the words held to four lines, the paste a chip that opens on a press. Drawn whole, 200 KB would be a
// bubble 57 000 px high in a dock that never shrinks, pushing the transcript and the field out of the pane and
// freezing the screen. Through the Orca stand-in (pasted into the field, queued behind a story that is told) and
// the T3 stand-in (100 KB, its limit being 120 000 characters, sent behind a run that waits for an approval, then edited
// in the composer). Pictures in MOZEL_SHOTS.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { withPastes, type ThreadSummary } from '../src/shared/agent.ts';
import { launchMozel, pairT3, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let t3: FakeT3;
let orca: FakeOrca;
let orcaChat = '';
let t3Chat = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const LINE = 'const value = compute(alpha, beta, gamma); // a line of a log or code\n';
/** 200 KB of lines, as a log or a file is pasted. */
const BIG = LINE.repeat(Math.ceil((200 * 1024) / LINE.length));
/** 100 KB: T3 Code takes a prompt of 120 000 characters at most (its own refusal, said as it says it). */
const BIG_T3 = LINE.repeat(Math.ceil((100 * 1024) / LINE.length));
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const status = async (id: string): Promise<string | undefined> => ((await bridge('agent:list')) as ThreadSummary[]).find((one) => one.id === id)?.status;
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const queued = () => conv().locator('.cv-queued');
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((item) => item.threadId === threadId)?.id ?? null;
const open = async (threadId: string): Promise<void> => {
  await expect.poll(() => itemOf(threadId), { timeout: 20_000 }).not.toBeNull();
  await mozel.chrome.locator(`.list .item[data-id="${await itemOf(threadId)}"]`).click();
  await expect(conv()).toBeVisible();
  await expect(field()).toBeEditable();
};
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `queued-paste-${name}.png`) });
};

/**
 * How long the chrome page's main thread was held, from now on: a chain of zero timers notes every gap of 50 ms or more
 * between its turns (`longtask` entries are not reported in Mozel's chrome page). The chain is proven before
 * it is trusted: a task of 120 ms of its own must be seen, or a count of none would say nothing.
 */
const watchLongTasks = async (): Promise<void> => {
  const seen = await mozel.chrome.evaluate(async () => {
    const w = window as unknown as { __long: number[]; __longOn?: boolean; __last: number };
    w.__long = [];
    w.__last = performance.now();
    if (!w.__longOn) {
      w.__longOn = true;
      const tick = (): void => {
        const now = performance.now();
        if (now - w.__last >= 50) w.__long.push(Math.round(now - w.__last));
        w.__last = now;
        setTimeout(tick, 0);
      };
      setTimeout(tick, 0);
    }
    await new Promise((r) => setTimeout(r, 50));
    const until = performance.now() + 120;
    while (performance.now() < until) {
      /* the proof */
    }
    await new Promise((r) => setTimeout(r, 300));
    const proof = [...w.__long];
    w.__long = [];
    return proof;
  });
  expect(seen.some((ms) => ms >= 100), `the watch saw ${JSON.stringify(seen)}`).toBe(true);
};
const longTasks = (): Promise<number[]> => mozel.chrome.evaluate(() => (window as unknown as { __long: number[] }).__long);

/** Where the queued row, the field and the transcript stand in the conversation's pane. */
const places = () =>
  conv().evaluate((cv) => {
    const pane = cv.getBoundingClientRect();
    const row = cv.querySelector<HTMLElement>('.cv-queued');
    const input = cv.querySelector<HTMLElement>('.cv-input')!.getBoundingClientRect();
    const transcript = cv.querySelector<HTMLElement>('.cv-scroll')!.getBoundingClientRect();
    return { pane: Math.round(pane.height), row: row?.offsetHeight ?? 0, fieldInPane: input.top >= pane.top - 1 && input.bottom <= pane.bottom + 1, transcript: Math.round(transcript.height) };
  });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-queued-paste-')));
  orca = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 60 });
  orcaChat = `orca-${orca.sessionIds.b}`;
  t3 = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  t3Chat = `t3-${t3.threadIds.b}`;
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...t3Env(path.join(base, 't3home')), MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  await pairT3(mozel, t3, [], { keepOwn: true });
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: orca.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
});

test.afterAll(async () => {
  await mozel?.close();
  await orca?.stop();
  await t3?.stop();
});

test('Orca: 200 KB pasted and sent while a story is told waits as a short row with a chip; the transcript and the field stay, and no task holds the page for 100 ms', async () => {
  await open(orcaChat);
  orca.nextRun({ kind: 'story' });
  await field().fill('Tell a long story');
  await field().press('Enter');
  await expect.poll(() => status(orcaChat)).toBe('working');
  await watchLongTasks();
  // The paste, as the clipboard hands it to the field: it stands beside the field as a chip.
  await mozel.chrome.evaluate((text) => {
    const input = document.querySelector<HTMLTextAreaElement>('.pane.active .cv .cv-input')!;
    input.focus();
    const data = new DataTransfer();
    data.setData('text/plain', text);
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, BIG);
  await expect(conv().locator('.cv-paste .cv-peek-words')).toHaveText(/^Pasted · [\d,]+ lines$/);
  await field().pressSequentially('Read this');
  await field().press('Enter');
  await expect(queued()).toHaveCount(1, { timeout: 20_000 });
  expect(await status(orcaChat)).toBe('working');
  await mozel.chrome.waitForTimeout(1_000);
  const at = await places();
  await shoot('orca');
  expect(at.row, JSON.stringify(at)).toBeLessThan(160);
  expect(at.fieldInPane, JSON.stringify(at)).toBe(true);
  expect(at.transcript, JSON.stringify(at)).toBeGreaterThan(at.pane / 2);
  // The row as the message will stand: its words, and the paste a chip.
  await expect(queued().locator('.cv-queued-text')).toHaveText('Read this');
  await expect(queued().locator('.cv-you-paste')).toHaveText(/^Pasted · [\d,]+ lines$/);
  // Pressed, the chip shows what was pasted in a box twelve lines high that scrolls by itself.
  await queued().locator('.cv-you-paste').click();
  const box = queued().locator('.cv-peek');
  await expect(box).toBeVisible();
  const peek = await box.evaluate((el) => ({ height: el.getBoundingClientRect().height, scrolls: el.scrollHeight > el.clientHeight, length: el.textContent?.length ?? 0 }));
  expect(peek.height).toBeLessThan(300);
  expect(peek.scrolls).toBe(true);
  expect(peek.length).toBe(BIG.replace(/\n+$/, '').length);
  await queued().locator('.cv-you-paste').click();
  const long = await longTasks();
  expect(long.filter((ms) => ms >= 100), `long tasks ${JSON.stringify(long)}`).toEqual([]);
  // Told to the end, the queued message is the next turn, and stands in the transcript as a chip too.
  await expect.poll(() => status(orcaChat), { timeout: 60_000 }).toBe('idle');
  await expect(conv().locator('.cv-you-paste').last()).toHaveText(/^Pasted · [\d,]+ lines$/, { timeout: 20_000 });
});

test('T3 Code: 100 KB sent behind a run that waits waits as a short row; edited in the composer, the paste stands beside the field, not in it, and goes back whole', async () => {
  await open(t3Chat);
  void t3.approvalWaits(t3.threadIds.b, 'Write once more');
  await expect.poll(() => status(t3Chat), { timeout: 20_000 }).toBe('waiting');
  await watchLongTasks();
  const text = withPastes('Read this', [BIG_T3]);
  await bridge('agent:send', { threadId: t3Chat, text });
  await expect(queued()).toHaveCount(1, { timeout: 20_000 });
  await mozel.chrome.waitForTimeout(500);
  const at = await places();
  await shoot('t3');
  expect(at.row, JSON.stringify(at)).toBeLessThan(160);
  expect(at.fieldInPane, JSON.stringify(at)).toBe(true);
  expect(at.transcript, JSON.stringify(at)).toBeGreaterThan(at.pane / 2);
  await expect(queued().locator('.cv-queued-text')).toHaveText('Read this');
  await expect(queued().locator('.cv-you-paste')).toHaveText(/^Pasted · [\d,]+ lines$/);
  // Edit in the composer: the words in the field, the paste beside it as a chip.
  await queued().locator('.cv-queued-edit').click();
  await expect(field()).toHaveValue('Read this');
  await expect(conv().locator('.cv-paste .cv-peek-words')).toHaveText(/^Pasted · [\d,]+ lines$/);
  // Kept as it was: the edit goes back with the paste whole.
  await field().press('End');
  await field().pressSequentially(', please');
  await field().press('Enter');
  await expect.poll(() => t3.commands.filter((one) => one['type'] === 'queued-run.edit').length).toBe(1);
  const edit = t3.commands.filter((one) => one['type'] === 'queued-run.edit').at(-1)!;
  expect(edit['text']).toBe(withPastes('Read this, please', [BIG_T3]));
  await expect(field()).toHaveValue('');
  await expect(conv().locator('.cv-paste')).toHaveCount(0);
  await expect(queued().locator('.cv-queued-text')).toHaveText('Read this, please');
  const long = await longTasks();
  expect(long.filter((ms) => ms >= 100), `long tasks ${JSON.stringify(long)}`).toEqual([]);
});
