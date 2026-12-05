// Asked for a Kubernetes cluster on a board, end to end against the stand-in for T3's server (e2e/fixtures/t3-fake.mjs):
// the AI's drawing (a hand-written FIXTURE answer, tests/board-k8s-fixture.ts: structure only, no places) lands laid out
// by Mozel: no shape on another, every member in its group, arrows round the shapes and their labels on nothing, as
// drawn in the window (the labels' own boxes, measured); the sent bubble shows the words typed and nothing of the board,
// while T3 was given the board as its context.
import { mkdtempSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BOARD_CHAT_INSTRUCTIONS } from '../src/shared/board-ai.ts';
import { parseBoard, type Board } from '../src/shared/board.ts';
import { faults, K8S_OPS } from '../tests/board-k8s-fixture.ts';
import { launchMozel, menuCommand, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

test.describe.configure({ mode: 'serial' });

let mozel: App;
let fake: FakeT3;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const WORDS = 'kubernetes の cluster構成図書いて';
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const pane = () => mozel.chrome.locator('.pane[data-kind="board"]');
const panel = () => pane().locator('.pchat:not([hidden])');
const field = () => panel().locator('.cv-input');
const view = () => mozel.chrome.locator('.board .board-view');
const dispatches = () => fake.commands.filter((one) => one['type'] === 'message.dispatch');

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-board-diagram-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 10 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!.keyboard.press('Escape');
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false }, t3: true });
  await bridge('t3:pair', { link: fake.pairingLink() });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('asked for a cluster, the AI’s structure lands laid out clean; the bubble shows only the words typed', async () => {
  await menuCommand(mozel, 'New Board');
  await expect(view()).toBeVisible();
  const board = Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; kind: string; path: string }> }).items).find((one) => one.kind === 'board')!;
  // The board's bar stands in the window's top row, for the pane with the keyboard.
  await mozel.chrome.locator('.stage-bar .board-talk-tool').click();
  await expect(field()).toBeFocused();
  fake.nextAnswer(['A Kubernetes cluster: the user and the load balancer, the control plane, two workers. (A hand-written test fixture.)', '', '```board-ops', JSON.stringify({ ops: K8S_OPS }), '```'].join('\n'));
  await field().fill(WORDS);
  await field().press('Enter');
  await expect.poll(() => dispatches().length).toBe(1);
  // T3 got the words, after a link to the board; the board itself as its structured context.
  const sent = dispatches()[0]!;
  const records = (sent['context'] as { records: Array<{ kind: string; payload: { text: string } }> }).records;
  expect(records.map((one) => one.kind)).toEqual(['mozel-board']);
  expect(records[0]!.payload.text.startsWith(BOARD_CHAT_INSTRUCTIONS)).toBe(true);
  expect((sent['text'] as string).endsWith(`\n\n${WORDS}`)).toBe(true);
  // The bubble: the words, nothing else.
  await expect(panel().locator('.cv-you-text')).toHaveText([WORDS], { timeout: 20_000 });
  await expect(panel().locator('.cv-you')).not.toContainText('mozel-board');
  // The drawing: fifteen shapes, thirteen arrows, in the file and on the board.
  const kept = async (): Promise<Board> => parseBoard(await readFile(board.path, 'utf8')).board;
  await expect.poll(async () => (await kept()).items.length, { timeout: 30_000 }).toBe(28);
  await expect(mozel.chrome.locator('.board-arrow')).toHaveCount(13);
  expect(faults(await kept())).toEqual([]);
  // As drawn: every label's box (measured in the window) lies on no shape that is not a group, and on no other label.
  await mozel.chrome.locator('.board-view').click({ position: { x: 20, y: 20 } });
  await pane().locator('.board-zoom [aria-label="Show everything"]').click();
  await mozel.chrome.waitForTimeout(400);
  const clashes = await mozel.chrome.evaluate(() => {
    const rect = (el: Element) => el.getBoundingClientRect();
    const hit = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const labels = [...document.querySelectorAll('.board .board-label')];
    const shapes = [...document.querySelectorAll('.board .board-shape:not(.holds)')];
    const titles = [...document.querySelectorAll('.board .board-shape.holds > .board-text')];
    const out: string[] = [];
    for (const label of labels) {
      for (const shape of shapes) if (hit(rect(label), rect(shape))) out.push(`${label.textContent} on ${shape.textContent}`);
      for (const title of titles) {
        const words = document.createRange();
        words.selectNodeContents(title);
        if (hit(rect(label), words.getBoundingClientRect())) out.push(`${label.textContent} on the title ${title.textContent}`);
      }
      for (const other of labels) if (other !== label && hit(rect(label), rect(other))) out.push(`${label.textContent} on ${other.textContent}`);
    }
    return { out, labels: labels.length, groups: document.querySelectorAll('.board .board-shape.holds').length };
  });
  expect(clashes.labels).toBe(13);
  expect(clashes.groups).toBe(3);
  expect(clashes.out).toEqual([]);
  if (SHOTS) {
    await view().screenshot({ path: path.join(SHOTS, 'board-diagram-after.png') });
    await mozel.chrome.screenshot({ path: path.join(SHOTS, 'board-diagram-after-window.png') });
    // At actual size, about the middle of the drawing: the labels' ground and the routes, readable.
    await pane().locator('.board-zoom-words').click();
    await mozel.chrome.waitForTimeout(300);
    await view().screenshot({ path: path.join(SHOTS, 'board-diagram-after-100.png') });
  }
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
});
