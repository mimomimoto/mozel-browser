// The New Task card opened from a page. With nothing in front that names a project (a page; a terminal's folder that is
// no project), the desk must not take the first project of its list (the T3 stand-in's `/tmp/t3-fixture/proj`), but the
// project last at work among those it may choose by itself: no scratch folder, nothing under /tmp, nothing in T3's own
// home (`choosableByItself` in src/shared/project-sections.ts). A fresh profile, the stand-in and one ordinary project.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, pairT3, startServer, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let site: Awaited<ReturnType<typeof startServer>>;
let atlas = '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const desk = () => mozel.chrome.locator('.task-new');

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-desk-page-')));
  atlas = path.join(base, 'atlas');
  mkdirSync(atlas);
  execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: atlas, env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' }, stdio: 'ignore' });
  site = await startServer({ '/': '<title>Front</title>front' });
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  fake.addProjectElsewhere({ title: 'atlas', root: atlas });
  // The stand-in's own project stays first in the list.
  await pairT3(mozel, fake, [fake.projectRoot, atlas], { keepOwn: true });
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  await site?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('opened with a page in front, the desk chooses a project of the user’s, never the stand-in’s folder under /tmp; that folder is still there for a press', async () => {
  expect(fake.projectRoot.startsWith('/tmp/')).toBe(true);
  await bridge('item:open-url', { input: `${site.url}/`, background: false });
  await expect.poll(async () => ((await bridge('state:get')) as { spaces: Array<{ activeItemId: string | null }>; items: Record<string, { kind: string }> }).spaces.map((space) => space.activeItemId).some((id) => id !== null)).toBe(true);
  await bridge('palette:run', { action: { kind: 'command', command: 'new-agent' }, mode: 'new' });
  await expect(desk()).toBeVisible();
  await expect(desk().locator(`.dshelf-card[data-root="${fake.projectRoot}"]`)).toHaveCount(1);
  await expect(desk().locator('.dshelf-card.on')).toHaveCount(1);
  await expect(desk().locator('.dshelf-card.on')).toHaveAttribute('data-root', atlas);
  // A press still chooses it.
  await desk().locator(`.dshelf-card[data-root="${fake.projectRoot}"]`).click();
  await expect(desk().locator('.dshelf-card.on')).toHaveAttribute('data-root', fake.projectRoot);
  await mozel.chrome.keyboard.press('Escape');
});
