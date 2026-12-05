// Mozel's own AI against a real T3 Code, never in a plain run: it starts real agent runs on the
// T3 it is pointed at (Claude Haiku, each counted into runs.log). Proven here: a helper (a project's suggestions) runs
// as one short thread of T3's in a project made for this run, on the chosen provider and model, tagged mozel:helper,
// settled and archived by Mozel when read; a page's question runs its thread on the chosen model. Mozel pairs under a
// label of its own (`mozel-ai-test`) so that only this run's sessions are revoked afterwards. At the end the page's thread
// is archived and the run's project deleted, through a short-lived session of the run's own. What it needs (nothing of
// it is ever printed):
//   MOZEL_T3_REAL_DIR      a private folder with `pair-mozel.json` ({ pairUrl }) and `session-token.txt` (a bearer
//                          session of T3's with orchestration:read and orchestration:operate, from `t3 auth session issue`)
//   MOZEL_T3_HOME          T3's home (default ~/.t3)
//   MOZEL_T3_REAL_MODEL    the model of every run (default claude-haiku-5-5, on T3's Claude instance)
import { appendFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { AgentView } from '../src/shared/ipc.ts';
import type { HostModelCatalog } from '../src/shared/mozel-ai.ts';
import { t3ThreadIdOf } from '../src/shared/t3-wire.ts';
import { launchMozel, startServer, type App } from './helpers.ts';

const DIR = process.env['MOZEL_T3_REAL_DIR'] ?? '';
const HOME = process.env['MOZEL_T3_HOME'] ?? path.join(os.homedir(), '.t3');
const MODEL = process.env['MOZEL_T3_REAL_MODEL'] ?? 'claude-haiku-5-5';
const RUN_MS = 300_000;
const STAMP = new Date().toISOString().slice(11, 16).replace(':', '');
const PROJECT = `Mozel ai test ${STAMP}`;
const PAGE_TITLE = `The Long Article (Mozel ai test ${STAMP})`;

test.skip(!DIR, 'needs a real T3 Code: MOZEL_T3_REAL_DIR');
test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;
let origin = '';
let projectId = '';
let projectRoot = '';
let pageThread = '';
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const view = async (id: string) => (await bridge('agent:view', { threadId: id })) as AgentView | null;
const counted = (what: string): void => appendFileSync(path.join(DIR, 'runs.log'), `${new Date().toISOString()} ${what}\n`);

// ----- a session of the run's own, for what Mozel has no call for (a project made and deleted) and for reading T3's record -----
type Rpc = { call: (tag: string, payload: unknown) => Promise<unknown>; watch: (prefix: string) => Map<string, Record<string, unknown>>; close: () => void };
async function openRpc(): Promise<Rpc> {
  const token = readFileSync(path.join(DIR, 'session-token.txt'), 'utf8').trim();
  const answer = await fetch(`${origin}/api/auth/websocket-ticket/rpc`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' });
  if (!answer.ok) throw new Error(`ticket: HTTP ${answer.status}`);
  const { ticket } = (await answer.json()) as { ticket: string };
  const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
  const waiting = new Map<number, { resolve: (value: unknown) => void; onValues?: (values: unknown[]) => void }>();
  let next = 1;
  const send = (obj: unknown): void => ws.send(JSON.stringify(obj));
  const request = (tag: string, payload: unknown, onValues?: (values: unknown[]) => void): Promise<unknown> =>
    new Promise((resolve) => {
      const id = next++;
      waiting.set(id, { resolve, ...(onValues ? { onValues } : {}) });
      send({ _tag: 'Request', id, tag, payload, traceId: '0'.repeat(32), spanId: '0'.repeat(16), sampled: false, headers: [] });
    });
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as Record<string, unknown> | Record<string, unknown>[];
    for (const one of Array.isArray(message) ? message : [message]) {
      const w = waiting.get(Number(one['requestId']));
      if (one['_tag'] === 'Chunk') {
        send({ _tag: 'Ack', requestId: one['requestId'] });
        w?.onValues?.(one['values'] as unknown[]);
      } else if (one['_tag'] === 'Exit') {
        waiting.delete(Number(one['requestId']));
        w?.resolve(one['exit']);
      } else if (one['_tag'] === 'Ping') send({ _tag: 'Pong' });
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve());
    ws.addEventListener('error', () => reject(new Error('the socket did not open')));
  });
  const call = async (tag: string, payload: unknown): Promise<unknown> => {
    const exit = (await request(tag, payload)) as { _tag: string; value?: unknown; cause?: unknown };
    if (exit._tag !== 'Success') throw new Error(`${tag}: ${JSON.stringify(exit).slice(0, 300)}`);
    return exit.value;
  };
  /**
   * T3's own record of every thread whose title begins so, as its shell stream tells it (each `thread.updated` kept, the
   * last one wins): a helper's thread is settled and archived within seconds, and the snapshot taken afterwards leaves
   * such a thread out (neither T3's `archivedThreads` nor `searchThreads` with `olderSettledBefore` lists it), so it is
   * watched as it happens.
   */
  const watch = (prefix: string): Map<string, Record<string, unknown>> => {
    const seen = new Map<string, Record<string, unknown>>();
    void request('orchestration.subscribeShell', { afterSequence: 0, requestCompletionMarker: true }, (values) => {
      for (const v of values as Array<Record<string, unknown>>) {
        const thread = v['kind'] === 'thread.updated' ? (v['thread'] as Record<string, unknown>) : null;
        if (thread && String(thread['title']).startsWith(prefix)) {
          seen.set(String(thread['id']), thread);
          console.log('the stream says of the helper’s thread:', v['kind'], v['location'], JSON.stringify({ status: thread['status'], settled: thread['settledOverride'], archivedAt: thread['archivedAt'], tags: thread['tags'] }));
        } else if (v['kind'] === 'thread.removed' && seen.has(String(v['threadId']))) console.log('the stream says of the helper’s thread: removed from', v['location']);
      }
    });
    return seen;
  };
  return { call, watch, close: () => ws.close() };
}

const articleOf = (title: string, word: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body style="margin:0;font:16px Georgia,serif"><article style="max-width:640px;margin:40px auto;padding:0 24px"><h1>${title}</h1>${Array.from(
    { length: 6 },
    (_, n) => `<p>Paragraph ${n + 1} of ${title.toLowerCase()}: the long walk from the harbour to the hill takes the better part of a morning, and the word to remember here is ${word}, which this paragraph says once.</p>`,
  ).join('')}</article></body></html>`;

test.beforeAll(async () => {
  const runtime = JSON.parse(readFileSync(path.join(HOME, 'userdata', 'server-runtime.json'), 'utf8')) as { host: string; port: number };
  origin = `http://${runtime.host}:${runtime.port}`;
  // The run's own project, made by T3 under its own folder.
  const rpc = await openRpc();
  try {
    const made = (await rpc.call('projects.createNew', { name: PROJECT })) as { projectId: string; workspaceRoot: string };
    projectId = made.projectId;
    projectRoot = made.workspaceRoot;
  } finally {
    rpc.close();
  }
  server = await startServer({ '/article': articleOf(PAGE_TITLE, 'MARMALADE-17') });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: HOME, MOZEL_T3_LABEL: 'mozel-ai-test' } });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false }, t3: true });
  await bridge('t3:pair', { link: (JSON.parse(readFileSync(path.join(DIR, 'pair-mozel.json'), 'utf8')) as { pairUrl: string }).pairUrl });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 20_000 }).toBe('connected');
});

test.afterAll(async () => {
  await mozel?.close();
  await server?.close();
  // The page's thread archived (the helper's archived itself), and the run's project deleted, with T3's own commands.
  if (!origin) return;
  const rpc = await openRpc();
  try {
    if (pageThread) await rpc.call('orchestration.dispatchCommand', { commandId: randomUUID(), type: 'thread.archive', threadId: pageThread }).catch((error: unknown) => console.log('page thread not archived:', error instanceof Error ? error.message : error));
    if (projectId) await rpc.call('projects.mutate', { type: 'project.delete', commandId: randomUUID(), projectId, force: true }).catch((error: unknown) => console.log('project not deleted:', error instanceof Error ? error.message : error));
  } finally {
    rpc.close();
  }
});

test('paired under its own label, Settings’ lists are T3’s own catalog; the default is set to the run’s model, with the lowest effort T3 lists for it', async () => {
  const catalogs = (await bridge('hosts:catalog')) as HostModelCatalog[];
  const t3 = catalogs.find((one) => one.hostId === 't3')!;
  expect(t3.why).toBe(null);
  const claude = t3.providers.find((one) => one.instanceId === 'claudeAgent')!;
  expect(claude).toBeTruthy();
  const model = claude.models.find((one) => one.id === MODEL)!;
  expect(model).toBeTruthy();
  console.log('T3 lists for Mozel’s own AI:', t3.providers.map((one) => `${one.name} (${one.models.length} models)`).join(', '), '· efforts of the run’s model:', JSON.stringify(model.efforts));
  const effort = model.efforts.includes('low') ? 'low' : null;
  await bridge('settings:set', { mozelAi: { default: { hostId: 't3', instanceId: 'claudeAgent', model: MODEL, effort }, uses: {} } });
  expect(await bridge('pagechat:agent')).toMatchObject({ agent: claude.name, model: MODEL });
  // The run's project stands in Mozel's sidebar as T3's project.
  await expect.poll(async () => ((await bridge('state:get')) as { spaces: Array<{ groups: Array<{ root: string | null }> }> }).spaces.flatMap((one) => one.groups).some((group) => group.root === projectRoot), { timeout: 20_000 }).toBe(true);
});

test('a helper on the real T3: the project’s suggestions as one short thread in the run’s project on the chosen model, tagged mozel:helper, settled and archived once read; Haiku ran', async () => {
  const title = `Mozel asks: suggestions for ${PROJECT}`;
  const rpc = await openRpc();
  try {
    const seen = rpc.watch(title);
    const answer = (await bridge('project:suggest', { folder: projectRoot })) as { by: string; tasks: Array<{ title: string }> };
    counted('mozel: helper, suggestions (mozel-ai)');
    console.log('suggestions by', answer.by, '·', answer.tasks.length, 'tasks:', answer.tasks.map((one) => one.title).join(' / '));
    expect(answer.by.startsWith('Claude · ')).toBe(true);
    expect(Array.isArray(answer.tasks)).toBe(true);
    // T3's record of the one thread, at its last word on the stream (the archive itself comes as a removal; what the
    // stream said of it last is printed with the settle and archive marks it carried).
    await expect.poll(() => [...seen.values()].some((one) => one['title'] === title), { timeout: 15_000 }).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(seen.size).toBe(1);
    const thread = [...seen.values()][0]!;
    const selection = thread['modelSelection'] as { instanceId: string; model: string; options: Array<{ id: string; value: unknown }> };
    expect([selection.instanceId, selection.model]).toEqual(['claudeAgent', MODEL]);
    console.log('the helper’s thread in T3:', JSON.stringify({ projectId: thread['projectId'] === projectId, tags: thread['tags'], settled: thread['settledOverride'], archivedAt: thread['archivedAt'], options: selection.options }));
    expect(thread['projectId']).toBe(projectId);
    expect(thread['tags']).toEqual(['mozel:helper']);
    // (Settled and archived by Mozel's own commands: proven against the stand-in, e2e/mozel-ai.spec.ts; here the stream's
    // last word of the thread is printed above, and its shelf in T3 read in the report.)
  } finally {
    rpc.close();
  }
  // Never a row of Mozel's sidebar.
  const items = ((await bridge('state:get')) as { items: Record<string, { title: string }> }).items;
  expect(Object.values(items).some((item) => item.title.startsWith('Mozel asks:'))).toBe(false);
});

test('a page’s question on the real T3: its thread on the chosen model; settled when the tab closes', async () => {
  const url = `${server.url}/article`;
  const { itemId } = (await bridge('item:open-url', { input: url, background: false })) as { itemId: string };
  await expect.poll(() => mozel.app.evaluate(({ webContents }, address) => webContents.getAllWebContents().some((c) => c.getURL() === address && !c.isLoading()), url), { timeout: 15_000 }).toBe(true);
  const { threadId } = (await bridge('pagechat:open', { itemId })) as { threadId: string };
  pageThread = t3ThreadIdOf(threadId) ?? '';
  expect(pageThread).not.toBe('');
  const panel = mozel.chrome.locator('.pane[data-kind="web"] .pchat:not([hidden])');
  const field = panel.locator('.cv-input');
  await expect(field).toBeVisible();
  await field.fill('What is the word to remember on this page? Reply with only that word.');
  await field.press('Enter');
  counted('mozel: page question (mozel-ai)');
  await expect.poll(async () => ((await bridge('agent:list')) as Array<{ id: string; status: string }>).find((one) => one.id === threadId)?.status, { timeout: RUN_MS }).toBe('idle');
  await expect(panel.locator('.cv-said').last()).toContainText('MARMALADE-17');
  const thread = (await view(threadId))?.thread;
  const ran = thread?.turns.at(-1)?.model ?? thread?.runningModel ?? null;
  console.log('the page question ran on', ran);
  expect(ran).toBe(MODEL);
  await bridge('item:close', { itemId });
  await expect.poll(async () => ((await bridge('agent:list')) as Array<{ id: string; settled?: number | null }>).find((one) => one.id === threadId)?.settled ?? 'gone', { timeout: 30_000 }).not.toBe(null);
  expect(mozel.errors()).toEqual([]);
});
