// Settings › About › Licences opens the third-party notices the build carries (dist/THIRD_PARTY_NOTICES.md from source,
// Contents/Resources in a packaged app) in the system's app for it; `MOZEL_OPEN_PATH_LOG` stands in for the system's
// open. The notices are the ones scripts/build.mjs wrote from what esbuild bundled.
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';

let mozel: App;
let opened: string;

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-licences-')));
  opened = path.join(base, 'opened.log');
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { MOZEL_OPEN_PATH_LOG: opened } });
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('About names the licence and its Licences button opens the build’s third-party notices', async () => {
  const { chrome } = mozel;
  await chrome.locator('.dock button[title^="Settings"]').click();
  await chrome.locator('.settings .nav-item', { hasText: /^About$/ }).click();
  await expect(chrome.locator('.settings .hint', { hasText: /^Open source under the MIT License/ })).toBeVisible();
  await chrome.locator('.settings button.about-licences').click();
  const notices = path.resolve(import.meta.dirname, '..', 'dist', 'THIRD_PARTY_NOTICES.md');
  const lastOpened = (): string => {
    try {
      return readFileSync(opened, 'utf8').trim().split('\n').at(-1) ?? '';
    } catch {
      return '';
    }
  };
  await expect.poll(lastOpened, { timeout: 5000 }).toBe(notices);
  const text = readFileSync(notices, 'utf8');
  // What the build bundled, with the notices that are not npm packages.
  for (const name of ['### @codemirror/view@', '### @xterm/xterm@', '### mermaid@', '### elkjs@', '### node-pty@', '### tweetnacl@', 'LICENSES.chromium.html', 'Apache License']) expect(text).toContain(name);
});
