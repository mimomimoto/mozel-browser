// Pairing a host made plain, in Settings › Agents: T3 Code and Orca unpaired show the steps to the code in each app's
// own words, a field labelled for what it takes, Show, and the refusal under the field; T3 Code pairs on one press
// through its own `t3` command (a stand-in script in the stand-in T3's home, which prints a code the stand-in server
// takes), with nothing pasted. Pictures of both blocks, light and dark, go into MOZEL_SHOTS when it is set.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let t3: FakeT3;
let orca: FakeOrca;
let argsFile = '';
let t3Home = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);

/** A picture of one host's block: from its head to the row of its own settings. */
const shootBlock = async (hostId: string, name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.evaluate((id) => document.querySelector(`.st-${id}-head`)?.scrollIntoView({ block: 'start' }), hostId);
  await mozel.chrome.waitForTimeout(300);
  const box = await mozel.chrome.evaluate((id) => {
    const head = document.querySelector(`.st-${id}-head`)!.getBoundingClientRect();
    const last = document.querySelector(`.st-${id}-actions`)!.closest('.setting-row')!.getBoundingClientRect();
    const top = Math.max(0, head.top - 12);
    return { x: Math.max(0, head.left - 16), y: top, width: head.width + 32, height: Math.min(window.innerHeight - top, last.bottom - head.top + 24) };
  }, hostId);
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`), clip: box });
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-host-pairing-')));
  t3Home = path.join(base, 't3home');
  t3 = await startFakeT3({ home: t3Home, delayMs: 25 });
  orca = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 25 });
  // T3's own command, as T3 Code writes it into its home: here it notes its arguments and prints a code the stand-in takes.
  const code = new URLSearchParams(new URL(t3.pairingLink()).hash.slice(1)).get('token') ?? '';
  mkdirSync(path.join(t3Home, 'bin'), { recursive: true });
  argsFile = path.join(base, 't3-args.txt');
  const command = path.join(t3Home, 'bin', 't3');
  writeFileSync(command, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nprintf '%s\\n' '{"id":"pl_e2e","credential":"${code}","scopes":[]}'\n`);
  chmodSync(command, 0o755);
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: t3Home, MOZEL_T3_RETRY_MS: '200', MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
});

test.afterAll(async () => {
  await mozel?.close();
  await t3?.stop();
  await orca?.stop();
});

test('unpaired, each host says where its code is in its own words; a wrong paste is refused under the field, saying what to copy', async () => {
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await mozel.chrome.locator('[aria-label="Conversations through Orca"]').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText('Not paired yet: press Pair with T3 Code below');
  await expect(mozel.chrome.locator('.st-orca-state')).toHaveText('Not paired yet: copy a code or link from Orca and paste it below');
  // T3: the one press first, with what it does; then the steps, the field and its hint.
  await expect(mozel.chrome.locator('.st-t3-quick')).toHaveText('Pair with T3 Code');
  await expect(mozel.chrome.locator('.st-t3-quick-says')).toHaveText(/^Mozel asks T3 Code’s own t3 command for a one-time code/);
  await expect(mozel.chrome.locator('.st-t3-steps li')).toHaveText([/^In T3 Code, open Settings › Sharing & access\.Open T3 Code$/, /^Under Authorized clients, press Create link/, /^Press Copy code \(behind Share, it is Copy code only\)/]);
  await expect(mozel.chrome.locator('.st-t3-link')).toHaveAttribute('aria-label', 'Pairing code or link from T3 Code');
  await expect(mozel.chrome.locator('.st-orca-steps li')).toHaveCount(3);
  // No shortcut key anywhere in these rows.
  expect(await mozel.chrome.locator('.st-t3-paste, .st-orca-paste, .st-t3-quick-row').evaluateAll((els) => els.map((el) => el.textContent ?? '').join(' '))).not.toMatch(/[⌘⌥⇧⌃]/);
  await shootBlock('t3', 't3-unpaired-light');
  await shootBlock('orca', 'orca-unpaired-light');
  // A link for T3 Code on another machine: refused in words under the field.
  await mozel.chrome.locator('.st-t3-link').fill('https://machine.tailnet.ts.net/pair#token=a1B2c3D4e5F6');
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-problem')).toHaveText(/^That link is for T3 Code at machine\.tailnet\.ts\.net, not on this Mac.*Copy code only/);
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/Not paired yet/);
  // Pasted into the wrong host's field: it says which block it belongs in.
  await mozel.chrome.locator('.st-orca-link').fill(t3.pairingLink());
  await mozel.chrome.locator('.st-orca-pair').click();
  await expect(mozel.chrome.locator('.st-orca-problem')).toHaveText('That is a pairing link of T3 Code’s: paste it into T3 Code’s block above');
  await shootBlock('t3', 't3-refused-light');
  // The dark look, said to the page and to the app alike.
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await bridge('settings:set', { theme: 'dark' });
  await mozel.chrome.locator('.st-t3-link').fill('');
  await mozel.chrome.locator('.st-orca-link').fill('');
  await expect(mozel.chrome.locator('.st-t3-problem')).toHaveCount(0);
  await shootBlock('t3', 't3-unpaired-dark');
  await shootBlock('orca', 'orca-unpaired-dark');
});

test('one press pairs T3 Code through its own t3 command, asking only Mozel’s four scopes; nothing was pasted', async () => {
  await mozel.chrome.locator('.st-t3-quick').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected to T3 Code 0\.1\.11 at 127\.0\.0\.1:\d+ · 1 project, 2 threads$/);
  expect(t3.commands.find((one) => one['type'] === 'paired')).toMatchObject({ dpop: true, scope: 'orchestration:read orchestration:operate source-control:write diagnostics:read', label: 'Mozel' });
  const args = readFileSync(argsFile, 'utf8').trim().split('\n');
  expect(args.slice(0, 4)).toEqual(['auth', 'pairing', 'create', '--json']);
  expect(args.filter((_, index) => args[index - 1] === '--scope')).toEqual(['orchestration:read', 'orchestration:operate', 'source-control:write', 'diagnostics:read']);
  expect(args[args.indexOf('--base-dir') + 1]).toBe(t3Home);
  await expect(mozel.chrome.locator('.st-t3-quick, .st-t3-link')).toHaveCount(0);
  await shootBlock('t3', 't3-paired-dark');
});
