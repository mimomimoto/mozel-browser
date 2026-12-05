// What only the user answers, asked through T3 Code, against the stand-in for T3's server (e2e/fixtures/t3-fake.mjs)
// with T3's own item shapes and answer calls: a secret request is a card with a masked field whose value goes to T3's
// `secrets.answerRequest` once and is found nowhere else (no file of the profile, no DOM, no console, no log of main, no
// other message between the page and main, no other frame to T3); Decline sends T3's decline; a card answered in T3
// leaves. A report for the T3 team shows what it sends and is sent or not; a link request, which T3 lets only a session
// with `access:write` answer, says to answer it in T3 Code.
import { readdirSync, readFileSync, realpathSync, mkdtempSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type ElementHandle } from '@playwright/test';
import { launchMozel, menuCommand, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let b = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
// The value typed in the tests: random, so that finding it anywhere cannot be chance.
const VALUE = `cf-test-${randomBytes(12).toString('hex')}`;
const MAIN_LOG: string[] = [];
const CONSOLE: string[] = [];

interface Snapshot {
  items: Record<string, { id: string; kind: string; title: string; threadId?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as Snapshot).items).find((item) => item.threadId === threadId)?.id ?? null;
const conv = () => mozel.chrome.locator('.pane.active .cv');
const card = (kind: 'secret' | 'link' | 'feedback') => conv().locator(`.cv-hc-${kind}`);
const notices = () => conv().locator('.cv-notice');
const open = async (id: string): Promise<void> => {
  await mozel.chrome.locator(`.list .item[data-id="${(await itemOf(id))!}"]`).click();
  await expect(conv()).toBeVisible();
};
const shoot = async (name: string, target = () => conv().locator('.cv-ask')): Promise<void> => {
  if (!SHOTS) return;
  for (const scheme of ['light', 'dark'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    // The scheme's colours settle (the page hears of the change a moment later; transitions end).
    await mozel.chrome.waitForTimeout(400);
    await target().screenshot({ path: path.join(SHOTS, `t3-card-${name}-${scheme}.png`) });
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
};

/** Every file under `dir`, with its bytes. */
function filesUnder(dir: string): Array<{ file: string; bytes: Buffer }> {
  const out: Array<{ file: string; bytes: Buffer }> = [];
  const walk = (at: string): void => {
    for (const name of readdirSync(at)) {
      const file = path.join(at, name);
      let stat;
      try {
        stat = statSync(file);
      } catch {
        continue;
      }
      if (stat.isDirectory()) walk(file);
      else if (stat.isFile()) out.push({ file, bytes: readFileSync(file) });
    }
  };
  walk(dir);
  return out;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-cards-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 40, cardSettleMs: 1500 });
  b = `t3-${fake.threadIds.b}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  for (const stream of [mozel.app.process().stdout, mozel.app.process().stderr]) stream?.on('data', (chunk: Buffer) => MAIN_LOG.push(chunk.toString()));
  mozel.chrome.on('console', (message) => CONSOLE.push(message.text()));
  // What goes between the chrome page and main, as main hears and says it: every invoke's channel and payload (each
  // handler wrapped), and every message main sends a page.
  await mozel.app.evaluate(({ ipcMain, webContents }) => {
    const g = globalThis as unknown as { __invokes: Array<{ channel: string; payload: string }>; __sends: string[] };
    g.__invokes = [];
    g.__sends = [];
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
    if (handlers instanceof Map) {
      for (const [channel, handler] of handlers) {
        handlers.set(channel, (event: unknown, ...args: unknown[]) => {
          g.__invokes.push({ channel, payload: JSON.stringify(args) });
          return handler(event, ...args);
        });
      }
    }
    for (const contents of webContents.getAllWebContents()) {
      const send = contents.send.bind(contents);
      contents.send = (channel: string, ...args: unknown[]) => {
        try {
          g.__sends.push(`${channel} ${JSON.stringify(args)}`);
        } catch {
          g.__sends.push(channel);
        }
        send(channel, ...args);
      };
    }
  });
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await mozel.chrome.locator('.st-t3-link').fill(fake.pairingLink());
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected/);
  await expect.poll(async () => (await itemOf(b)) !== null).toBe(true);
  await mozel.chrome.keyboard.press('Escape');
});

test.afterAll(async () => {
  // The last test quits Mozel itself, to read the profile as it was left.
  await mozel?.close().catch(() => undefined);
  await fake?.stop();
});

test('a secret the agent asks for is a card: its label, reason, page, a masked field; Save sends the value once to T3, empties the field and says Sent', async () => {
  await open(b);
  const frames = fake.watch(VALUE);
  const itemId = fake.cardWaits(fake.threadIds.b, 'secret_request', { label: 'Cloudflare API token', reason: 'To deploy the site I need a token with Pages edit rights: https://dash.cloudflare.com/profile/api-tokens', placeholder: 'Paste the token' });
  await expect(card('secret')).toBeVisible();
  await expect(card('secret').locator('.cv-ask-head strong')).toHaveText('Cloudflare API token');
  await expect(card('secret').locator('.cv-ask-why')).toContainText('Pages edit rights');
  await expect(card('secret').locator('.cv-hc-page .btn')).toHaveText('Open dash.cloudflare.com');
  await expect(card('secret').locator('.cv-hc-where')).toHaveText('Stored securely by T3 Code, never shown to the agent');
  // Not a bare "answer it there" notice.
  await expect(notices().filter({ hasText: /answer it there/ })).toHaveCount(0);
  const field = card('secret').locator('.cv-hc-input');
  await expect(field).toHaveAttribute('type', 'password');
  await expect(field).toHaveAttribute('autocomplete', 'off');
  await expect(field).toHaveAttribute('spellcheck', 'false');
  await expect(field).toHaveAttribute('aria-labelledby', /cv-hc-/);
  await expect(card('secret').locator('.cv-hc-save')).toBeDisabled();
  await field.click();
  await mozel.chrome.keyboard.type(VALUE);
  // Show shows it, and hides it again.
  await card('secret').locator('.cv-hc-show').click();
  await expect(field).toHaveAttribute('type', 'text');
  await card('secret').locator('.cv-hc-show').click();
  await expect(field).toHaveAttribute('type', 'password');
  await shoot('secret');
  const handle = (await field.elementHandle()) as ElementHandle<HTMLInputElement> | null;
  await card('secret').locator('.cv-hc-save').click();
  await expect(card('secret').locator('.cv-hc-done')).toHaveText('Sent');
  // The field was emptied as the answer went.
  expect(await handle!.evaluate((input) => input.value)).toBe('');
  const secrets = fake.cardAnswers.filter((one) => one.tag === 'secrets.answerRequest');
  expect(secrets).toEqual([{ tag: 'secrets.answerRequest', payload: { threadId: fake.threadIds.b, turnItemId: itemId, answer: { type: 'save', secret: VALUE } } }]);
  expect(frames(), 'frames to T3 that hold the value').toBe(1);
  // T3 records it saved: the card goes, and the turn says how it ended (never what).
  await expect(card('secret')).toHaveCount(0, { timeout: 10_000 });
  await expect(notices().filter({ hasText: 'Cloudflare API token · Saved securely and kept private' })).toHaveCount(1);
  await shoot('secret-line', () => notices().filter({ hasText: 'Cloudflare API token · Saved securely and kept private' }));
  expect(await conv().evaluate((el) => el.textContent ?? '')).not.toContain(VALUE);
});

test('Decline sends T3’s decline and nothing else; a card of several fields waits for each; a card answered in T3 leaves', async () => {
  await open(b);
  fake.cardWaits(fake.threadIds.b, 'secret_request', { label: 'Deploy key', reason: 'For the release', secretStatus: 'pending' });
  await expect(card('secret')).toBeVisible();
  await card('secret').locator('.cv-hc-decline').click();
  await expect(card('secret').locator('.cv-hc-done')).toHaveText('Declined');
  expect(fake.cardAnswers.at(-1)?.payload['answer']).toEqual({ type: 'decline' });
  await expect(card('secret')).toHaveCount(0, { timeout: 10_000 });
  await expect(notices().filter({ hasText: 'Deploy key · Declined' })).toHaveCount(1);
  // Two fields: the email shows what is typed, the password is masked; Save waits for both.
  fake.cardWaits(fake.threadIds.b, 'secret_request', { label: 'Registry login', reason: '', fields: [{ name: 'email', label: 'Email', secret: false }, { name: 'password', label: 'Password' }] });
  await expect(card('secret')).toBeVisible();
  const inputs = card('secret').locator('.cv-hc-input');
  await expect(inputs).toHaveCount(2);
  await expect(inputs.nth(0)).toHaveAttribute('type', 'text');
  await expect(inputs.nth(1)).toHaveAttribute('type', 'password');
  await expect(card('secret').locator('.cv-hc-label')).toHaveText(['Email', 'Password']);
  await inputs.nth(0).fill('me@example.com');
  await expect(card('secret').locator('.cv-hc-save')).toBeDisabled();
  await inputs.nth(1).fill(VALUE);
  await inputs.nth(1).press('Enter');
  await expect(card('secret').locator('.cv-hc-done')).toHaveText('Sent');
  expect(fake.cardAnswers.at(-1)?.payload['answer']).toEqual({ type: 'save', values: { email: 'me@example.com', password: VALUE } });
  await expect(card('secret')).toHaveCount(0, { timeout: 10_000 });
  // Answered in another client of T3's: the card goes without a press here.
  const asked = fake.cardWaits(fake.threadIds.b, 'secret_request', { label: 'NPM token', reason: 'To publish' });
  await expect(card('secret')).toBeVisible();
  const before = fake.cardAnswers.length;
  fake.cardAnsweredElsewhere(fake.threadIds.b, asked, 'saved');
  await expect(card('secret')).toHaveCount(0);
  await expect(notices().filter({ hasText: 'NPM token · Saved securely and kept private' })).toHaveCount(1);
  expect(fake.cardAnswers.length).toBe(before);
});

test('a report for the T3 team shows exactly what it sends; Send with the conversation sends T3’s answer; Don’t Send declines', async () => {
  await open(b);
  const preview = { kind: 'bug', subject: 'request_secret times out', expected: 'The card waits', actual: 'It ended after a minute', workaround: '', trace: { turns: 2, textTurns: 0, truncated: false, entries: [{ turn: 1, type: 'tool', tool: 'request_secret', outcome: 'error', durationMs: 61000 }] } };
  const conversationTrace = { turns: 2, textTurns: 1, truncated: false, entries: [{ turn: 2, type: 'user', length: 11, text: 'deploy it now' }] };
  fake.cardWaits(fake.threadIds.b, 'feedback_request', { preview, conversationTrace });
  await expect(card('feedback')).toBeVisible();
  await expect(card('feedback').locator('.cv-ask-head strong')).toHaveText('Send this report to the T3 team?');
  await expect(card('feedback').locator('.cv-hc-report dt')).toHaveText(['Kind', 'About', 'Expected', 'Happened']);
  await expect(card('feedback').locator('.cv-hc-report dd')).toHaveText(['Bug', 'request_secret times out', 'The card waits', 'It ended after a minute']);
  await expect(card('feedback').locator('.cv-hc-trace summary')).toHaveText('Outline of 2 recent turns, no message text');
  await card('feedback').locator('.cv-hc-include').click();
  await expect(card('feedback').locator('.cv-hc-include')).toHaveAttribute('aria-checked', 'true');
  await expect(card('feedback').locator('.cv-hc-trace summary')).toHaveText('Outline of 2 recent turns, message text of the last turn');
  await shoot('feedback');
  await card('feedback').locator('.cv-hc-send').click();
  await expect(card('feedback').locator('.cv-hc-done')).toHaveText('Sent');
  expect(fake.cardAnswers.at(-1)).toEqual({ tag: 'agentFeedback.answerRequest', payload: expect.objectContaining({ threadId: fake.threadIds.b, answer: 'send', includeConversation: true }) });
  await expect(card('feedback')).toHaveCount(0, { timeout: 10_000 });
  await expect(notices().filter({ hasText: 'Feedback for the T3 team · Sent' })).toHaveCount(1);
  fake.cardWaits(fake.threadIds.b, 'feedback_request', { preview });
  await expect(card('feedback')).toBeVisible();
  await expect(card('feedback').locator('.cv-hc-include')).toHaveCount(0);
  await card('feedback').locator('.cv-hc-decline').click();
  await expect(card('feedback').locator('.cv-hc-done')).toHaveText('Not sent');
  expect(fake.cardAnswers.at(-1)?.payload).toEqual(expect.objectContaining({ answer: 'decline' }));
  await expect(card('feedback')).toHaveCount(0, { timeout: 10_000 });
});

test('a link request says what it asks and, without access:write, that it is answered in T3 Code; linked in T3, the card leaves', async () => {
  await open(b);
  const asked = fake.cardWaits(fake.threadIds.b, 'link_request', { url: 'https://box.tailnet.ts.net/somewhere', reason: 'To run the tests on the build box', requestedAccess: 'approval-required' });
  await expect(card('link')).toBeVisible();
  await expect(card('link').locator('.cv-ask-head strong')).toHaveText('Link https://box.tailnet.ts.net to this environment');
  await expect(card('link').locator('.cv-ask-why')).toHaveText('To run the tests on the build box');
  await expect(card('link')).toContainText('The agent suggests Supervised; the choice is yours.');
  await expect(card('link')).toContainText('Answered in T3 Code');
  await expect(card('link').locator('.cv-hc-open')).toHaveText('Open T3 Code');
  // T3 refuses Mozel's answer without the scope: no Decline is offered here.
  await expect(card('link').locator('.cv-hc-decline')).toHaveCount(0);
  await shoot('link');
  fake.cardAnsweredElsewhere(fake.threadIds.b, asked, 'linked');
  await expect(card('link')).toHaveCount(0);
  await expect(notices().filter({ hasText: /^Linked https:\/\/box\.tailnet\.ts\.net/ })).toHaveCount(1);
  expect(fake.cardAnswers.filter((one) => one.tag === 'peerLinks.answerRequest')).toEqual([]);
});

test('the value is nowhere but in its one answer: not in a message between the page and main, the page, its console, main’s log or any file of the profile', async () => {
  const { invokes, sends } = await mozel.app.evaluate(() => {
    const g = globalThis as unknown as { __invokes: Array<{ channel: string; payload: string }>; __sends: string[] };
    return { invokes: g.__invokes, sends: g.__sends };
  });
  // The wrap saw the calls (or the check below would prove nothing), and only the secret channel ever carried the value:
  // once for the token, once for the two-field card.
  expect(invokes.some((one) => one.channel === 'state:get')).toBe(true);
  expect(invokes.filter((one) => one.payload.includes(VALUE)).map((one) => one.channel)).toEqual(['t3:secret-answer', 't3:secret-answer']);
  expect(sends.length).toBeGreaterThan(0);
  expect(sends.filter((one) => one.includes(VALUE))).toEqual([]);
  expect(await mozel.chrome.evaluate(() => document.documentElement.outerHTML)).not.toContain(VALUE);
  expect(await mozel.chrome.evaluate(() => [...document.querySelectorAll('input, textarea')].map((el) => (el as HTMLInputElement).value).join('\n'))).not.toContain(VALUE);
  expect(CONSOLE.filter((line) => line.includes(VALUE))).toEqual([]);
  const userData = mozel.userData;
  // Quit, so that whatever the profile keeps is written (sessions, storage, state), then read every file of it.
  await mozel.close();
  expect(MAIN_LOG.join('').length).toBeGreaterThan(0);
  expect(MAIN_LOG.join('')).not.toContain(VALUE);
  const files = filesUnder(userData);
  expect(files.length).toBeGreaterThan(5);
  const holding = files.filter(({ bytes }) => bytes.includes(Buffer.from(VALUE, 'utf8')) || bytes.includes(Buffer.from(VALUE, 'utf16le'))).map(({ file }) => path.relative(userData, file));
  expect(holding).toEqual([]);
});
