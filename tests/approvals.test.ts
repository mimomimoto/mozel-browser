// What Mozel keeps of approvals (main/approvals.ts) and how the engine uses it: a request's slider from the agent's
// offer and the settings files, a leave given beyond once written down with its receipt, Undo removing exactly what
// was written, Mozel's own rule for Codex answering a later request. Run against the stand-ins (e2e/fixtures), each
// test with a home, a profile and a project of its own; nothing touches the user's ~/.claude or ~/.codex.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { threadFromRecord, type AgentEvent, type AgentRequest, type AgentThread, type ToolEntry } from '../src/shared/agent.ts';
import { Approvals, removeClaudeRules, removeCodexRule } from '../src/main/approvals.ts';
import { claudeDriver } from '../src/main/agent/claude-driver.ts';
import { codexDriver } from '../src/main/agent/codex-driver.ts';
import { AgentEngine } from '../src/main/agent/engine.ts';

process.env['GIT_CONFIG_GLOBAL'] = os.devNull;
process.env['GIT_CONFIG_NOSYSTEM'] = '1';

const FIXTURES = path.resolve(import.meta.dirname, '..', 'e2e', 'fixtures');

interface Rig {
  engine: AgentEngine;
  approvals: Approvals;
  base: string;
  home: string;
  project: string;
  events: AgentEvent[];
  thread: (id: string) => AgentThread;
  until: (id: string, what: (thread: AgentThread) => boolean, why: string) => Promise<AgentThread>;
}

const engines: AgentEngine[] = [];
after(async () => {
  for (const engine of engines) await engine.shutdown();
});

async function rig(kind: 'claude' | 'codex'): Promise<Rig> {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), `mozel-approvals-${kind}-`)));
  const home = path.join(base, 'home');
  const project = path.join(base, 'project');
  mkdirSync(path.join(home, '.claude'), { recursive: true });
  mkdirSync(path.join(home, '.codex'), { recursive: true });
  mkdirSync(project, { recursive: true });
  writeFileSync(path.join(project, 'notes.txt'), 'first line\n');
  const approvals = new Approvals({ file: path.join(base, 'approvals.json'), home, rootOf: (thread) => thread.cwd });
  await approvals.load();
  const events: AgentEvent[] = [];
  const engine = new AgentEngine({
    dir: path.join(base, 'agents'),
    presets: () => [{ id: 'stand-in', name: 'Stand-in', command: process.execPath, args: [path.join(FIXTURES, kind === 'claude' ? 'fake-claude.mjs' : 'fake-codex.mjs')], driver: kind }],
    drivers: { claude: claudeDriver, codex: codexDriver },
    // The stand-ins keep their settings under this home, never the user's.
    environment: () => Promise.resolve({ ...(process.env as Record<string, string>), HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'), FAKE_CLAUDE_STORE: path.join(base, 'store'), FAKE_CODEX_STORE: path.join(base, 'store'), FAKE_CLAUDE_STEP_MS: '1', FAKE_CODEX_STEP_MS: '1' }),
    find: (command) => Promise.resolve(existsSync(command) ? command : null),
    ownsFolder: () => true,
    event: (_threadId, _seq, event) => events.push(event),
    changed: () => undefined,
    approvals,
  });
  engines.push(engine);
  await engine.load();
  const thread = (id: string): AgentThread => engine.thread(id)!;
  const until: Rig['until'] = async (id, what, why) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (what(thread(id))) return thread(id);
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    const now = thread(id);
    assert.fail(`${why}: still ${now.status} after 15 s; requests ${now.requests.length}; entries ${JSON.stringify(now.entries.map((e) => (e.kind === 'tool' ? [e.name, e.status, e.leave?.reach] : [e.kind, e.text.slice(0, 60)])))}`);
  };
  return { engine, approvals, base, home, project, events, thread, until };
}

const idle = (turns: number) => (thread: AgentThread): boolean => thread.status === 'idle' && thread.turns.length === turns && thread.turns.every((turn) => turn.status !== 'running');
const asks = (thread: AgentThread): boolean => thread.requests.length === 1;
const tools = (thread: AgentThread): ToolEntry[] => thread.entries.filter((entry): entry is ToolEntry => entry.kind === 'tool');
const permission = (thread: AgentThread): Extract<AgentRequest, { kind: 'permission' }> => {
  const request = thread.requests[0];
  if (request?.kind !== 'permission') assert.fail(`no permission request; ${thread.requests.length} waiting`);
  return request;
};
const start = (r: Rig): AgentThread => r.engine.create({ presetId: 'stand-in', cwd: r.project, title: 'A task' });
const localSettings = (r: Rig): { permissions?: { allow?: string[] } } => JSON.parse(readFileSync(path.join(r.project, '.claude', 'settings.local.json'), 'utf8')) as { permissions?: { allow?: string[] } };

test('Undo removes exactly the rule that was written, from a settings file and from Codex’s rules file, and nothing else', async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-approvals-files-')));
  const settings = path.join(base, 'settings.local.json');
  writeFileSync(settings, JSON.stringify({ permissions: { allow: ['Bash(git status)', 'Bash(npm test:*)', 'Read(./docs)'], deny: ['Read(./.env)'] }, hooks: { Stop: [] } }, null, 2));
  assert.equal(await removeClaudeRules(settings, ['Bash(npm test:*)']), true);
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { permissions: { allow: ['Bash(git status)', 'Read(./docs)'], deny: ['Read(./.env)'] }, hooks: { Stop: [] } });
  // Already gone, absent, or not JSON: nothing is written (a broken file is said, not overwritten).
  assert.equal(await removeClaudeRules(settings, ['Bash(npm test:*)']), false);
  assert.equal(await removeClaudeRules(path.join(base, 'none.json'), ['Bash(npm test:*)']), false);
  writeFileSync(path.join(base, 'broken.json'), '{ not json');
  await assert.rejects(removeClaudeRules(path.join(base, 'broken.json'), ['Bash(npm test:*)']), /not JSON/);
  assert.equal(readFileSync(path.join(base, 'broken.json'), 'utf8'), '{ not json');
  const rules = path.join(base, 'default.rules');
  writeFileSync(rules, 'prefix_rule(pattern=["ls"], decision="allow")\nprefix_rule(pattern=["npm", "test"], decision="allow")\n# a note\n');
  assert.equal(await removeCodexRule(rules, ['npm', 'test']), true);
  assert.equal(readFileSync(rules, 'utf8'), 'prefix_rule(pattern=["ls"], decision="allow")\n# a note\n');
  assert.equal(await removeCodexRule(rules, ['npm', 'test']), false);
  assert.equal(await removeCodexRule(path.join(base, 'none.rules'), ['npm']), false);
});

test('Claude Code: the request carries its slider; slid to Project and allowed, the rule lands in the project’s settings.local.json, the receipt says where, and Undo takes it out again', async () => {
  const r = await rig('claude');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'run touch one.txt\nrun touch two.txt\nsay Both.' });
  const asked = await r.until(thread.id, asks, 'the request for the command');
  const request = permission(asked);
  // The slider: four stops, Everywhere hollow for a command, nothing locked; Allow and Deny beside the old middle press.
  assert.deepEqual(request.reach?.stops.map((stop) => [stop.id, stop.says, stop.off === true]), [
    ['once', '', false],
    ['conversation', 'this session', false],
    ['project', 'this repo, private', false],
    ['everywhere', 'not for commands', true],
  ]);
  assert.equal(request.reach?.locked, undefined);
  assert.deepEqual(request.offer, { rule: 'touch …', text: 'Bash(touch:*)', kind: 'command' });
  // A stop the slider does not offer is refused: nothing is remembered beyond what the user could choose.
  assert.throws(() => r.engine.answer(thread.id, { requestId: request.id, choice: 'allow', reach: 'everywhere' }), /not offered/);
  r.engine.answer(thread.id, { requestId: request.id, choice: 'allow', reach: 'project' });
  const done = await r.until(thread.id, idle(1), 'the turn');
  // The second command was not asked about: the stand-in read the rule from the file, as the real program would.
  assert.deepEqual(tools(done).map((tool) => tool.status), ['done', 'done']);
  assert.equal(r.events.filter((event) => event.type === 'request').length, 1);
  assert.deepEqual(localSettings(r).permissions?.allow, ['Bash(touch:*)']);
  assert.equal(existsSync(path.join(r.home, '.claude', 'settings.json')), false);
  // The receipt under the call: the rule, how far, where; it can be taken back.
  const call = tools(done)[0]!;
  assert.deepEqual(call.leave && { reach: call.leave.reach, rule: call.leave.rule, where: call.leave.where, by: call.leave.by, undoable: call.leave.undoable, undone: call.leave.undone }, { reach: 'project', rule: 'touch …', where: '.claude/settings.local.json', by: 'user', undoable: true, undone: undefined });
  assert.deepEqual(r.approvals.rows(r.project).map((row) => [row.rule, row.reach, row.where, row.driver]), [['touch …', 'project', '.claude/settings.local.json', 'claude']]);
  // Kept with the conversation: a record read back holds the receipt.
  const back = threadFromRecord(JSON.parse(JSON.stringify(done)), 99)!;
  assert.deepEqual(tools(back)[0]!.leave, call.leave);
  // Undo: the rule goes from the file (the file's other content stays), the receipt says so, the list no longer has it.
  await r.engine.undoLeave(call.leave!.id);
  assert.deepEqual(localSettings(r).permissions?.allow, []);
  assert.equal(tools(r.thread(thread.id))[0]!.leave?.undone, true);
  assert.deepEqual(r.approvals.rows(r.project), []);
  // Asked again from here on: the stand-in no longer finds a rule.
  await r.engine.send(thread.id, { text: 'run touch three.txt\nsay Again.' });
  await r.until(thread.id, asks, 'the request after Undo');
  r.engine.answer(thread.id, { requestId: r.thread(thread.id).requests[0]!.id, choice: 'deny' });
  await r.until(thread.id, idle(2), 'the second turn');
});

test('Claude Code: a conversation’s leave is the session’s; Undo asks for its removal with the next answer, and the like is asked about again', async () => {
  const r = await rig('claude');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'run touch a.txt\nrun touch b.txt\nsay Two.' });
  const asked = await r.until(thread.id, asks, 'the first request');
  r.engine.answer(thread.id, { requestId: asked.requests[0]!.id, choice: 'allow', reach: 'conversation' });
  const done = await r.until(thread.id, idle(1), 'the first turn');
  assert.deepEqual(tools(done).map((tool) => tool.status), ['done', 'done']);
  const leave = tools(done)[0]!.leave!;
  assert.deepEqual([leave.reach, leave.where, leave.undoable], ['conversation', 'this session', true]);
  assert.equal(existsSync(path.join(r.project, '.claude')), false);
  await r.engine.undoLeave(leave.id);
  assert.equal(tools(r.thread(thread.id))[0]!.leave?.undone, true);
  // The removal rides with the next answer (an edit's); after it the command asks again.
  await r.engine.send(thread.id, { text: 'write note.txt hi\nrun touch c.txt\nsay Done.' });
  const edit = await r.until(thread.id, asks, 'the edit asks');
  assert.equal(permission(edit).tool, 'edit');
  r.engine.answer(thread.id, { requestId: edit.requests[0]!.id, choice: 'allow' });
  const again = await r.until(thread.id, (t) => asks(t) && t.requests[0]!.id !== edit.requests[0]!.id, 'the command asks again');
  assert.equal(permission(again).tool, 'command');
  r.engine.answer(thread.id, { requestId: again.requests[0]!.id, choice: 'allow' });
  await r.until(thread.id, idle(2), 'the second turn');
});

test('Claude Code: a dangerous command is locked at Once with its reason, and a rule a settings file refuses is not offered', async () => {
  const r = await rig('claude');
  mkdirSync(path.join(r.project, '.claude'), { recursive: true });
  writeFileSync(path.join(r.project, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(npm:*)'] } }));
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'run git push --force origin main\nsay Pushed.' });
  const first = await r.until(thread.id, asks, 'the dangerous request');
  assert.equal(permission(first).reach?.locked, 'Rewrites history');
  assert.throws(() => r.engine.answer(thread.id, { requestId: first.requests[0]!.id, choice: 'allow', reach: 'conversation' }), /not offered/);
  assert.throws(() => r.engine.answer(thread.id, { requestId: first.requests[0]!.id, choice: 'allow-session' }), /not offered/);
  r.engine.answer(thread.id, { requestId: first.requests[0]!.id, choice: 'deny' });
  await r.until(thread.id, idle(1), 'the first turn');
  await r.engine.send(thread.id, { text: 'run npm test\nsay Tested.' });
  const second = await r.until(thread.id, asks, 'the refused request');
  assert.equal(permission(second).reach?.locked, 'Refused by .claude/settings.json');
  r.engine.answer(thread.id, { requestId: second.requests[0]!.id, choice: 'deny' });
  await r.until(thread.id, idle(2), 'the second turn');
  assert.equal(r.approvals.rows(r.project).length, 0);
});

test('Codex: Project is Mozel’s rule; a later request with the same prefix is answered by Mozel with a line under the call; Undo forgets it; a dangerous command is never answered', async () => {
  const r = await rig('codex');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'run echo hi there\nrun echo hi again\nrun echo hi --no-verify\nsay Three.' });
  const asked = await r.until(thread.id, asks, 'the first request');
  const request = permission(asked);
  assert.deepEqual(request.offer, { rule: 'echo hi …', text: 'echo hi', kind: 'command', prefix: ['echo', 'hi'] });
  assert.deepEqual(request.reach?.stops.map((stop) => [stop.id, stop.says, stop.off === true]), [
    ['once', '', false],
    ['conversation', 'Codex, this session', false],
    ['project', 'Mozel’s rule', false],
    ['everywhere', 'all projects (Codex)', false],
  ]);
  r.engine.answer(thread.id, { requestId: request.id, choice: 'allow', reach: 'project' });
  // The second command asks Codex's way, and Mozel answers it: no request is shown, the call carries Mozel's line.
  const third = await r.until(thread.id, (t) => asks(t) && t.requests[0]!.id !== request.id, 'the dangerous request');
  assert.equal(permission(third).detail, 'echo hi --no-verify');
  assert.equal(permission(third).reach?.locked, 'Skips the hooks');
  r.engine.answer(thread.id, { requestId: third.requests[0]!.id, choice: 'deny' });
  const done = await r.until(thread.id, idle(1), 'the turn');
  assert.equal(r.events.filter((event) => event.type === 'request').length, 2);
  const [first, second, locked] = tools(done);
  assert.deepEqual([first!.status, second!.status, locked!.status], ['done', 'done', 'denied']);
  assert.deepEqual([first!.leave?.reach, first!.leave?.where, first!.leave?.by], ['project', 'Mozel’s rule', 'user']);
  assert.deepEqual([second!.leave?.rule, second!.leave?.where, second!.leave?.by, second!.leave?.id], ['echo hi …', 'Mozel’s rule', 'mozel', first!.leave?.id]);
  assert.equal(locked!.leave, undefined);
  assert.deepEqual(r.approvals.rows(r.project).map((row) => [row.rule, row.where, row.driver]), [['echo hi …', 'Mozel’s rule', 'codex']]);
  // Forgotten: both receipts say so, and the next request with the prefix is asked again.
  await r.engine.undoLeave(first!.leave!.id);
  assert.deepEqual(tools(r.thread(thread.id)).map((tool) => tool.leave?.undone), [true, true, undefined]);
  await r.engine.send(thread.id, { text: 'run echo hi once more\nsay Four.' });
  const again = await r.until(thread.id, asks, 'asked again after Forget');
  assert.equal(permission(again).detail, 'echo hi once more');
  r.engine.answer(thread.id, { requestId: again.requests[0]!.id, choice: 'allow' });
  await r.until(thread.id, idle(2), 'the second turn');
  assert.equal(tools(r.thread(thread.id)).at(-1)!.leave, undefined);
});

test('Codex: Everywhere is Codex’s own prefix rule, written into its rules file; Undo takes the line out and the like asks again', async () => {
  const r = await rig('codex');
  const thread = start(r);
  await r.engine.send(thread.id, { text: 'run echo hi there\nrun echo hi again\nsay Two.' });
  const asked = await r.until(thread.id, asks, 'the first request');
  r.engine.answer(thread.id, { requestId: asked.requests[0]!.id, choice: 'allow', reach: 'everywhere' });
  const done = await r.until(thread.id, idle(1), 'the turn');
  const rules = path.join(r.home, '.codex', 'rules', 'default.rules');
  assert.equal(readFileSync(rules, 'utf8'), 'prefix_rule(pattern=["echo", "hi"], decision="allow")\n');
  assert.deepEqual(tools(done).map((tool) => tool.status), ['done', 'done']);
  assert.equal(r.events.filter((event) => event.type === 'request').length, 1);
  const leave = tools(done)[0]!.leave!;
  assert.deepEqual([leave.reach, leave.where, leave.undoable], ['everywhere', '~/.codex/rules/default.rules', true]);
  await r.engine.undoLeave(leave.id);
  assert.equal(readFileSync(rules, 'utf8'), '');
  await r.engine.send(thread.id, { text: 'run echo hi more\nsay Three.' });
  await r.until(thread.id, asks, 'asked again after Undo');
  r.engine.answer(thread.id, { requestId: r.thread(thread.id).requests[0]!.id, choice: 'deny' });
  await r.until(thread.id, idle(2), 'the second turn');
  // A session's leave of Codex's cannot be taken back: the receipt says so, and Undo refuses.
  await r.engine.send(thread.id, { text: 'run echo bye now\nsay Bye.' });
  const session = await r.until(thread.id, asks, 'the session request');
  r.engine.answer(thread.id, { requestId: session.requests[0]!.id, choice: 'allow', reach: 'conversation' });
  const after = await r.until(thread.id, idle(3), 'the third turn');
  const kept = tools(after).at(-1)!.leave!;
  assert.deepEqual([kept.reach, kept.where, kept.undoable], ['conversation', 'Codex, this session', false]);
  await assert.rejects(r.engine.undoLeave(kept.id), /Codex keeps/);
});
