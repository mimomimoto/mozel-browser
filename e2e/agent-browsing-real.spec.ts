// A real agent drives the local test site through Mozel, never in a plain run: it starts a real model run. A T3 Code
// server made for the run alone (its own base dir and port, never the real ~/.t3) runs Claude Code with Mozel's bridge
// given by its launch arguments (`--mcp-config`, `--strict-mcp-config`: no other configured servers are read), and
// Claude Haiku as the model; the run stops where the session names another model. What it records, to
// MOZEL_BROWSE_OUT: the model, the turn's seconds, each tool the agent called (Mozel's and its own), the cards Mozel
// showed, and how many of the menu's nine pages the answer speaks of. What it needs:
//   MOZEL_BROWSE_T3_HOME   the run's T3 server's base dir; MOZEL_BROWSE_T3_PORT its port
//   MOZEL_BROWSE_PROFILE   Mozel's profile for the run (the bridge in its door/ is what the launch arguments name)
//   MOZEL_BROWSE_ROOT      a scratch folder T3 knows as a project
//   MOZEL_BROWSE_MODE      lent: a tab of the site is lent first; url: only the address, in the message, with
//                          the line Mozel adds to the first message of a conversation it starts (that build's own)
//   MOZEL_BROWSE_OUT       where the record goes; MOZEL_SHOTS where the pictures go
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { MOZEL_ABOUT } from '../src/shared/host-context.ts';
import { mozelThreadId } from '../src/shared/t3-wire.ts';
import { launchMozel, question, type App } from './helpers.ts';
import { MENU, startBrowseSite } from './fixtures/browse-site.mjs';

const HOME = process.env['MOZEL_BROWSE_T3_HOME'] ?? '';
const PORT = process.env['MOZEL_BROWSE_T3_PORT'] ?? '';
const PROFILE = process.env['MOZEL_BROWSE_PROFILE'] ?? '';
const ROOT = process.env['MOZEL_BROWSE_ROOT'] ?? '';
const MODE = process.env['MOZEL_BROWSE_MODE'] ?? 'url';
const OUT = process.env['MOZEL_BROWSE_OUT'] ?? '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const MODEL = 'claude-haiku-5-5';
const RUN_MS = 6 * 60_000;

test.skip(!HOME || !PORT || !PROFILE || !ROOT || !OUT, 'needs a T3 Code server made for the run: MOZEL_BROWSE_T3_HOME, MOZEL_BROWSE_T3_PORT, MOZEL_BROWSE_PROFILE, MOZEL_BROWSE_ROOT, MOZEL_BROWSE_OUT');
test.describe.configure({ mode: 'serial', timeout: RUN_MS + 120_000 });

let mozel: App;
let site: Awaited<ReturnType<typeof startBrowseSite>>;
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
type Item = { id: string; kind: string; url?: string; title?: string; threadId?: string };
const items = async (): Promise<Item[]> => Object.values(((await bridge('state:get')) as { items: Record<string, Item> }).items);
type Entry = { kind: string; name?: string; title?: string; status?: string; text?: string; startedAt?: number; endedAt?: number | null; turn?: string };
type View = { thread: { runningModel?: string | null; turns: Array<{ id: string; startedAt: number; endedAt: number | null; model?: string | null }>; entries: Entry[] } } | null;

test.beforeAll(async () => {
  site = await startBrowseSite();
  mozel = await launchMozel(PROFILE, { args: ['--use-mock-keychain', '--window-size=1500,940'], env: { MOZEL_T3_HOME: HOME } });
  const link = (JSON.parse(execFileSync('t3', ['auth', 'pairing', 'create', '--json', '--ttl', '5m', '--label', 'Mozel (agent browsing)', '--base-url', `http://127.0.0.1:${PORT}`, '--base-dir', HOME, '--scope', 'orchestration:read', '--scope', 'orchestration:operate', '--scope', 'source-control:write', '--scope', 'diagnostics:read'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })) as { pairUrl: string }).pairUrl;
  await bridge('t3:pair', { link });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 30_000 }).toBe('connected');
  await bridge('settings:set', { t3Browser: true });
  await expect.poll(() => existsSync(path.join(PROFILE, 'door', 'mozel-mcp')), { timeout: 15_000 }).toBe(true);
});

test.afterAll(async () => {
  await mozel?.close();
  await site?.close();
});

test('a real agent looks at each item of the menu', async () => {
  const url = `${site.url}/`;
  if (MODE === 'lent') {
    await bridge('item:create', { kind: 'web', url });
    await expect.poll(async () => (await items()).find((item) => item.url === url)?.title, { timeout: 15_000 }).toBe('Tidewater — plan, then build');
    await mozel.app.evaluate(({ Menu }) => {
      (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
        (globalThis as unknown as { __menu: Electron.Menu }).__menu = this;
      };
    });
  }
  // A dry look first, without a model run (MOZEL_BROWSE_DRY=1): what Mozel lists of the server.
  if (process.env['MOZEL_BROWSE_DRY']) {
    await mozel.chrome.waitForTimeout(5_000);
    const state = (await bridge('state:get')) as { spaces: Array<{ groups: Array<{ root: string | null; name: string }> }> };
    console.log(`[dry] ${JSON.stringify({ t3: await bridge('t3:state'), groups: state.spaces.flatMap((space) => space.groups.map((group) => [group.name, group.root])), threads: ((await bridge('agent:list')) as Array<{ id: string; title: string }>).map((one) => [one.id, one.title]) })}`);
    return;
  }
  const prompt = MODE === 'lent' ? `A tab of ${url} is lent to you in Mozel (browser_tabs lists it). Look at each item of the site's menu: for each item, say in one line what its page says.` : `Open ${url} and look at each item of the menu: for each item, say in one line what its page says.\n\n${MOZEL_ABOUT}`;
  const made = JSON.parse(execFileSync('t3', ['thread', 'start', '--base-dir', HOME, '--title', `Browse ${MODE}`, '--provider', 'claudeAgent', '--model', MODEL, '--json', ROOT, prompt], { encoding: 'utf8', env: { ...process.env, T3CODE_TELEMETRY_ENABLED: 'false', T3CODE_OTEL_SDK_DISABLED: 'true' } })) as { threadId?: string; id?: string };
  const began = Date.now();
  appendFileSync(path.join(path.dirname(OUT), 'runs.log'), `${new Date().toISOString()} ${MODE} ${path.basename(OUT)} (Claude Haiku, one turn)\n`);
  const threadId = mozelThreadId(made.threadId ?? made.id ?? '');
  await expect.poll(async () => (await items()).find((item) => item.threadId === threadId)?.id ?? '', { timeout: 60_000 }).not.toBe('');
  const conversation = (await items()).find((item) => item.threadId === threadId)!.id;
  await bridge('item:activate', { itemId: conversation });
  if (MODE === 'lent') {
    await bridge('agent:lend-menu', { threadId, x: 10, y: 10 });
    await mozel.app.evaluate(() => {
      const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === 'Tidewater — plan, then build');
      if (!entry) throw new Error('no menu entry for the site');
      (entry as unknown as { click: () => void }).click();
    });
    // Beside the conversation.
    await expect.poll(async () => (await items()).filter((item) => item.kind === 'web' && item.url === url).length, { timeout: 15_000 }).toBe(2);
  }
  const view = async (): Promise<View> => (await bridge('agent:view', { threadId })) as View;
  // The model the session runs, read before the run goes on: anything but Haiku stops it.
  let model = '';
  const cards: string[] = [];
  let idleSince = 0;
  for (const end = Date.now() + RUN_MS; Date.now() < end; await mozel.chrome.waitForTimeout(1_000)) {
    const v = await view();
    model ||= v?.thread.runningModel ?? v?.thread.turns.at(-1)?.model ?? '';
    if (model && !/haiku/i.test(model)) {
      try {
        execFileSync('t3', ['thread', 'interrupt', '--base-dir', HOME, made.threadId ?? made.id ?? ''], { stdio: 'ignore' });
      } catch {
        // The server is stopped by the runner right after.
      }
      throw new Error(`The session runs ${model}, not Haiku: stopped.`);
    }
    if ((await question(mozel).count()) > 0) {
      const title = (await question(mozel).locator('.title').innerText().catch(() => '')).trim();
      cards.push(title);
      const allow = question(mozel).getByRole('button', { name: /^(Allow for This Conversation|Run|Open Page)$/ }).first();
      await allow.click().catch(() => undefined);
    }
    const turn = v?.thread.turns.at(-1);
    if (turn && turn.endedAt !== null) {
      idleSince ||= Date.now();
      if (Date.now() - idleSince > 2_000) break;
    } else idleSince = 0;
  }
  const v = (await view())!;
  const turn = v.thread.turns.at(-1)!;
  const entries = v.thread.entries.filter((entry) => entry.turn === turn.id);
  const tools = entries.filter((entry) => entry.kind === 'tool').map((entry) => ({ name: entry.name ?? '', status: entry.status ?? '', ms: (entry.endedAt ?? 0) - (entry.startedAt ?? 0) }));
  const answer = entries.filter((entry) => entry.kind === 'text').map((entry) => entry.text ?? '').join('\n');
  const pages = MENU.flatMap((group) => group.items);
  const spoken = pages.filter(([name, , says]) => answer.includes(name) && says.split(/\s+/).filter((word) => word.length > 5).some((word) => answer.toLowerCase().includes(word.toLowerCase().replace(/[.,;:]/g, '')))).map(([name]) => name);
  const record = { mode: MODE, model: model || turn.model || '', seconds: Math.round(((turn.endedAt ?? Date.now()) - turn.startedAt) / 100) / 10, wallSeconds: Math.round((Date.now() - began) / 100) / 10, tools, mozelTools: tools.filter((tool) => /browser_|page_read|tab_open|state_read|tabs_list/.test(tool.name)).length, cards, itemsSpokenOf: spoken.length, spoken, answer: answer.slice(0, 4000) };
  writeFileSync(OUT, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`[real] ${JSON.stringify({ ...record, answer: undefined })}`);
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `real-${MODE}-${path.basename(OUT, '.json')}.png`) });
});
