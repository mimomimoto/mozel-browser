// How a conversation through Orca feels while a message goes: Return empties the field at once and
// the message stands in the transcript, marked as sending, before Orca has answered the send (the stand-in holds its
// answer on purpose, `holdSends`); while a turn works it stands where the queue will hold it; a send Orca refuses puts
// the words back into the field and says why; and what stands at the composer's bottom right says each state of the
// chat (at work, waiting for the user, failed, at rest), without the chips moving when Orca first says what the model
// holds. Against the Orca stand-in (e2e/fixtures/orca-fake.mjs). Pictures go into MOZEL_SHOTS when it is set.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { launchMozel, type App } from './helpers.ts';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let fake: FakeOrca;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
let b = '';
/** Where the model chip ends and the send button begins before the chat's first turn (Orca has said nothing of the context yet). */
let at = { chip: 0, send: 0 };
const chipX = (): Promise<number> => conv().locator('.cv-pick.model').evaluate((el) => Math.round(el.getBoundingClientRect().right));
const sendX = (): Promise<number> => send().evaluate((el) => Math.round(el.getBoundingClientRect().left));

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const status = async (): Promise<string | undefined> => ((await bridge('agent:list')) as ThreadSummary[]).find((one) => one.id === b)?.status;
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const send = () => conv().locator('.cv-send');
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await mozel.chrome.waitForTimeout(300);
    await conv().screenshot({ path: path.join(SHOTS, `orca-feel-${name}-${scheme}.png`) });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
};

/**
 * Return pressed in the field, and what the page shows at the next frame after the key: the field's words and the
 * messages drawn as sending. Read in the page itself, so that nothing the test does in between can wait for it.
 */
async function returnAndLook(): Promise<{ field: string; sending: string[] }> {
  await mozel.chrome.evaluate(() => {
    const input = document.querySelector<HTMLTextAreaElement>('.pane.active .cv .cv-input')!;
    const w = window as unknown as { afterReturn?: Promise<{ field: string; sending: string[] }> };
    w.afterReturn = new Promise((resolve) => {
      input.addEventListener(
        'keydown',
        () =>
          requestAnimationFrame(() => {
            const cv = document.querySelector('.pane.active .cv')!;
            resolve({ field: input.value, sending: [...cv.querySelectorAll('.cv-sending .cv-sending-text, .cv-queued-sending-text')].map((el) => el.textContent ?? '') });
          }),
        { once: true },
      );
    });
  });
  await field().press('Enter');
  return mozel.chrome.evaluate(() => (window as unknown as { afterReturn: Promise<{ field: string; sending: string[] }> }).afterReturn);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-orca-feel-')));
  fake = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 25 });
  b = `orca-${fake.sessionIds.b}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: fake.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((card) => card.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
  const itemOf = async (): Promise<string | null> => Object.values(((await bridge('state:get')) as { items: Record<string, { id: string; threadId?: string }> }).items).find((item) => item.threadId === b)?.id ?? null;
  await expect.poll(itemOf).not.toBeNull();
  await mozel.chrome.locator(`.list .item[data-id="${await itemOf()}"]`).click();
  await expect(conv()).toBeVisible();
  await expect(field()).toBeEditable();
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('Return empties the field within a frame and the message stands as sending before Orca answers; Orca’s own entry takes its place', async () => {
  // A chat that never ran: no ring yet, its place kept.
  await expect(conv().locator('.cv-meter-slot')).toHaveCount(1);
  await expect(conv().locator('.cv-pick.model')).toHaveText(/Haiku 5\.5/);
  at = { chip: await chipX(), send: await sendX() };
  const release = fake.holdSends();
  fake.nextRun({ kind: 'story' });
  await field().fill('Tell a long story');
  const seen = await returnAndLook();
  expect(seen).toEqual({ field: '', sending: ['Tell a long story'] });
  // Orca has journalled nothing yet: the bubble is Mozel's own, said to be sending.
  expect(fake.userTexts(fake.sessionIds.b)).toEqual([]);
  await expect(conv().locator('.cv-sending .cv-sending-note')).toHaveText('Sending…');
  await expect(conv().locator('.cv-sending')).toHaveAttribute('aria-busy', 'true');
  await expect(conv().locator('.cv-empty')).toBeHidden();
  await shoot('sending');
  release();
  // Orca's entry comes and the bubble goes: one message, in Orca's words, the turn at work.
  await expect(conv().locator('.cv-you-text')).toHaveText(['Tell a long story']);
  await expect(conv().locator('.cv-sending')).toHaveCount(0);
  await expect.poll(status).toBe('working');
  await expect(send()).toHaveAttribute('data-does', 'stop');
});

test('sent while the turn works: the words stand where the queue holds them, sending, then as Orca’s queued row', async () => {
  const release = fake.holdSends();
  await field().fill('After the story');
  const seen = await returnAndLook();
  expect(seen).toEqual({ field: '', sending: ['After the story'] });
  await expect(conv().locator('.cv-queued-sending .cv-queued-note')).toHaveText('Sending…');
  // Nothing in the transcript for it: it is not said until its turn.
  await expect(conv().locator('.cv-sending')).toHaveCount(0);
  await shoot('queued-sending');
  release();
  await expect(conv().locator('.cv-queued .cv-queued-text')).toHaveText(['After the story']);
  await expect(conv().locator('.cv-queued-sending')).toHaveCount(0);
  // Stopped: the run ends, the queued message is Orca's next turn, and its answer comes.
  await send().click();
  await expect(conv().locator('.cv-said').last()).toHaveText('You said: After the story');
  await expect.poll(status).toBe('idle');
});

test('a send Orca refuses: the bubble goes, the words come back into the field, and Orca’s reason is said', async () => {
  const release = fake.holdSends();
  fake.refuseNextSend('agent_session_operation_invalid', 'providerUnavailable');
  await field().fill('Refused by Orca');
  const seen = await returnAndLook();
  expect(seen).toEqual({ field: '', sending: ['Refused by Orca'] });
  release();
  await expect(field()).toHaveValue('Refused by Orca');
  await expect(conv().locator('.cv-sending')).toHaveCount(0);
  await expect(mozel.chrome.locator('.toast')).toContainText('providerUnavailable');
  await expect(send()).toHaveAttribute('data-does', 'send');
  await expect(send()).toBeEnabled();
  expect(fake.userTexts(fake.sessionIds.b).map((one) => one.text)).not.toContain('Refused by Orca');
  await shoot('refused');
  await field().fill('');
});

test('the bottom right through each state: at work Stop, waiting “Waits for you” with Stop, failed and at rest Send; the chips never move', async () => {
  const foot = () => conv().locator('.cv-turn').last().locator('.cv-foot:not([hidden]) .cv-foot-word');
  // Run alone (`-g`), the chat has not run yet here: the places are read now.
  if (at.chip === 0) at = { chip: await chipX(), send: await sendX() };
  // Waiting for the user: Orca's approval stands above the field; the turn says it waits, not that it works.
  fake.nextRun({ kind: 'approval', file: 'feel.txt' });
  await field().fill('Write feel.txt');
  await field().press('Enter');
  await expect(conv().locator('.cv-ask')).toBeVisible();
  await expect.poll(status).toBe('waiting');
  await expect(foot()).toHaveText('Waits for you');
  await expect(conv().locator('.cv-turn').last().locator('.cv-foot .cv-mark.waits')).toHaveCount(1);
  await expect(send()).toHaveAttribute('data-does', 'stop');
  expect({ chip: await chipX(), send: await sendX() }).toEqual(at);
  await shoot('waiting');
  await conv().locator('.cv-ask button[data-choice="allow"]').click();
  await expect.poll(status).toBe('idle');
  await expect(send()).toHaveAttribute('data-does', 'send');
  await expect(conv().locator('.cv-foot.running:not([hidden])')).toHaveCount(0);
  // Orca has said what the model holds now: the ring stands where its place was kept.
  await expect(conv().locator('.cv-meter-btn')).toHaveCount(1);
  await expect(conv().locator('.cv-meter-slot')).toHaveCount(0);
  expect({ chip: await chipX(), send: await sendX() }).toEqual(at);
  // A turn Orca ends as failed: its words under the turn, Send again, and the button sends.
  fake.nextRun({ kind: 'fail', outcome: 'providerError' });
  await field().fill('This one fails');
  await field().press('Enter');
  await expect.poll(status).toBe('failed');
  await expect(conv().locator('.cv-turn').last().locator('.cv-foot.failed .cv-notice.error')).toContainText('providerError');
  await expect(send()).toHaveAttribute('data-does', 'send');
  await expect(conv().locator('.cv-foot.running:not([hidden])')).toHaveCount(0);
  expect({ chip: await chipX(), send: await sendX() }).toEqual(at);
  await shoot('failed');
  expect(mozel.errors()).toEqual([]);
});

test('what a terminal hands the chat is a chip beside the field: Orca is given it in a delimited block after the words, and the bubble shows the chip, which opens and closes', async () => {
  // As main hands it on (a terminal's menu, `agent:quote-from`): the lines and the conversation they go to.
  await mozel.app.evaluate(({ BrowserWindow }, threadId) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.webContents.send('agent:quote-from', { itemId: 'no-such-tab', threadId, text: 'npm test\n1 failing' }), b);
  const chip = conv().locator('.cv-pics .cv-clip');
  await expect(chip.locator('.cv-peek-words')).toHaveText(['Terminal · a terminal · 2 lines']);
  await expect(field()).toHaveValue('');
  // (The test before ends on a failed turn: a message goes from there.)
  fake.nextRun({ kind: 'story' });
  await field().fill('What failed?');
  await field().press('Enter');
  const held = '```\nnpm test\n1 failing\n```\n\nFrom the terminal “a terminal”.';
  // Orca reads the words, then the chip's block: its label, and a fence one backtick longer than any run in what it holds.
  await expect.poll(() => fake.userTexts(fake.sessionIds.b).at(-1)?.text).toBe(`What failed?\n\nContext from Mozel: Terminal · a terminal · 2 lines\n\`\`\`\`mozel-context terminal\n${held}\n\`\`\`\``);
  await expect(chip).toHaveCount(0);
  const bubble = conv().locator('.cv-you').last();
  await expect(bubble.locator('.cv-you-text')).toHaveText('What failed?');
  await expect(bubble).not.toContainText('Context from Mozel');
  const sent = bubble.locator('.cv-you-clips .cv-clip');
  await expect(sent).toHaveText(['Terminal · a terminal · 2 lines']);
  await shoot('terminal-chip');
  await sent.click();
  await expect(bubble.locator('.cv-you-clips > .cv-peek:not([hidden])')).toHaveText(held);
  await sent.click();
  await expect(bubble.locator('.cv-you-clips > .cv-peek:not([hidden])')).toHaveCount(0);
  await expect.poll(status).toBe('idle');
});
