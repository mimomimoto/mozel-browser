// A past session from the desk goes to a host, never to Mozel's engine: picking one of Claude Code's sessions asks
// T3 Code to take it in its own way (its scan, a project made where T3 has none, `agentSessions.import` of that
// project), and the thread T3 made of it opens as a T3 conversation that goes on in the same session. With no host
// that can, main says what to turn on and a pick makes nothing. Against the stand-in for T3's server
// (e2e/fixtures/t3-fake.mjs), its import built from T3's own AgentSessionImporter.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { isHostConversation } from '../src/shared/agent-hosts.ts';
import { mozelThreadId } from '../src/shared/t3-wire.ts';
import { launchMozel, pairT3, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let fresh = '';
let known = '';
let knownId = '';
const FRESH_ID = '11111111-2222-4333-8444-555555555555';
const KNOWN_ID = '22222222-2222-4333-8444-555555555555';

type Snap = { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null }>; items: Record<string, { id: string; kind: string; title: string; threadId?: string }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const front = async () => {
  const now = await snap();
  const space = now.spaces.find((one) => one.id === now.activeSpaceId)!;
  return space.activeItemId ? now.items[space.activeItemId] : undefined;
};
const conv = () => mozel.chrome.locator('.pane.active .cv');
const commandsOf = (type: string) => fake.commands.filter((one) => one['type'] === type);
const openPast = async (): Promise<void> => {
  await bridge('palette:run', { action: { kind: 'command', command: 'new-agent' }, mode: 'new' });
  await expect(mozel.chrome.locator('.task-new')).toBeVisible();
  // Past sessions… stands in the list of more ways to start (the desk's "how" button).
  await mozel.chrome.locator('.task-new .desk-how').click();
  await mozel.chrome.locator('.desk-from-past').click();
};
const pastRow = (title: string) => mozel.chrome.locator('.desk-past', { has: mozel.chrome.locator('.desk-past-title', { hasText: new RegExp(`^${title}$`) }) });

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-past-t3-')));
  fresh = path.join(base, 'fresh');
  known = path.join(base, 'known');
  mkdirSync(fresh);
  mkdirSync(known);
  // Claude Code's own history (made up, in its shape: main/cli-sessions.ts reads it to list it): one session in a folder T3
  // has no project for, one in a folder it has.
  const claudeHome = path.join(base, 'claude');
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const write = (id: string, cwd: string, title: string, words: [string, string]) => {
    const dir = path.join(claudeHome, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const frame = (type: string, content: unknown) => JSON.stringify({ type, cwd, sessionId: id, message: { role: type, content }, timestamp: at });
    writeFileSync(path.join(dir, `${id}.jsonl`), `${[frame('user', words[0]), frame('assistant', [{ type: 'text', text: words[1] }]), JSON.stringify({ type: 'ai-title', sessionId: id, aiTitle: title })].join('\n')}\n`);
  };
  write(FRESH_ID, fresh, 'The parser, earlier', ['Earlier question about the parser', 'An earlier answer.']);
  write(KNOWN_ID, known, 'Known folder, earlier', ['A question in the known folder', 'Its answer.']);
  // The same sessions as T3's own scanner finds them on this Mac (it reads the files itself; Mozel sends none of it).
  fake = await startFakeT3({
    home: path.join(base, 't3home'),
    delayMs: 5,
    agentSessions: [
      { source: 'claudeAgent', sessionId: FRESH_ID, cwd: fresh, title: 'The parser, earlier', mtimeMs: Date.now() - 3_600_000, messages: [{ role: 'user', text: 'Earlier question about the parser', createdAt: at }, { role: 'assistant', text: 'An earlier answer.', createdAt: at }] },
      { source: 'claudeAgent', sessionId: KNOWN_ID, cwd: known, title: 'Known folder, earlier', mtimeMs: Date.now() - 3_600_000, messages: [{ role: 'user', text: 'A question in the known folder', createdAt: at }, { role: 'assistant', text: 'Its answer.', createdAt: at }] },
    ],
  });
  knownId = fake.addProjectElsewhere({ title: 'known', root: known });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...t3Env(path.join(base, 't3home')), MOZEL_CLAUDE_HOME: claudeHome, MOZEL_CODEX_HOME: path.join(base, 'no-codex') } });
  await pairT3(mozel, fake, [known]);
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a past session in a folder T3 has no project for: T3 makes the project and takes the session in; it opens as T3’s conversation, no engine conversation made, and the next message goes to T3’s thread', async () => {
  await openPast();
  await expect(pastRow('The parser, earlier')).toBeVisible();
  await pastRow('The parser, earlier').click();
  // T3 is asked, in its own shapes: the project for the folder, then that project's sessions.
  await expect.poll(() => commandsOf('agentSessions.import').length, { timeout: 20_000 }).toBe(1);
  const create = commandsOf('project.create')[0]!;
  expect([create['workspaceRoot'], create['title']]).toEqual([fresh, 'fresh']);
  expect(commandsOf('agentSessions.import')[0]).toMatchObject({ projectId: create['projectId'], expectedWorkspaceRoot: fresh });
  // The thread T3 made of it, in front, as a conversation of T3's.
  const threadId = mozelThreadId(`import:claudeAgent:${FRESH_ID}`);
  await expect.poll(async () => (await front())?.threadId ?? '', { timeout: 20_000 }).toBe(threadId);
  await expect(conv().locator('.cv-turn').first()).toContainText('Earlier question about the parser', { timeout: 20_000 });
  await expect(conv()).toContainText('An earlier answer.');
  await expect(conv()).not.toContainText('no longer starts an agent');
  // No conversation of Mozel's own engine: every one listed is a host's.
  const listed = (await bridge('agent:list')) as Array<{ id: string }>;
  expect(listed.filter((one) => !isHostConversation(one.id)).map((one) => one.id)).toEqual([]);
  // The next message goes to the thread T3 made, which goes on in the same session.
  await conv().locator('.cv-input').fill('go on from there');
  await conv().locator('.cv-input').press('Enter');
  await expect.poll(() => commandsOf('message.dispatch').map((one) => [one['threadId'], one['text']]), { timeout: 20_000 }).toContainEqual([`import:claudeAgent:${FRESH_ID}`, 'go on from there']);
});

test('a past session in a folder T3 knows: no project made, T3’s own project imported, the conversation opens', async () => {
  await openPast();
  await expect(mozel.chrome.locator('.desk-past-to')).toHaveText('Goes on in T3 Code, which takes the session in itself');
  await pastRow('Known folder, earlier').click();
  await expect.poll(() => commandsOf('agentSessions.import').length, { timeout: 20_000 }).toBe(2);
  expect(commandsOf('project.create')).toHaveLength(1);
  expect(commandsOf('agentSessions.import')[1]).toMatchObject({ projectId: knownId, expectedWorkspaceRoot: known });
  await expect.poll(async () => (await front())?.threadId ?? '', { timeout: 20_000 }).toBe(mozelThreadId(`import:claudeAgent:${KNOWN_ID}`));
  await expect(conv().locator('.cv-turn').first()).toContainText('A question in the known folder', { timeout: 20_000 });
});

test('with no host that can take a session in, main says what to turn on, and a pick makes nothing', async () => {
  // (With no host on at all the desk itself is not offered, so the pick is sent as the desk sends it.)
  await bridge('settings:set', { t3: false });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind).toBe('off');
  const before = Object.keys((await snap()).items).length;
  const asked = commandsOf('agentSessions.import').length;
  expect(await bridge('agent:cli-import-to', { hostId: null })).toEqual({ hostId: null, name: null, why: 'Bringing a past session back needs a host: turn on T3 Code or Orca in Settings › Agents' });
  const said = await bridge('agent:cli-import', { program: 'claude', id: FRESH_ID, hostId: null }).then(() => 'made', (error: unknown) => String(error));
  expect(said).toContain('Bringing a past session back needs a host: turn on T3 Code or Orca in Settings › Agents');
  // No tab came of it (T3's own rows leave as it goes off), and none of an engine conversation.
  expect(Object.keys((await snap()).items).length).toBeLessThanOrEqual(before);
  expect(Object.values((await snap()).items).filter((item) => item.kind === 'agent' && !isHostConversation(item.threadId ?? ''))).toEqual([]);
  expect(commandsOf('agentSessions.import').length).toBe(asked);
  const listed = (await bridge('agent:list')) as Array<{ id: string }>;
  expect(listed.filter((one) => !isHostConversation(one.id)).map((one) => one.id)).toEqual([]);
});
