// What Orca's own chat shows and Mozel's conversation dropped: diffs, pictures, to-do lists, the
// provider's retries, long pastes, a message's command and skill, a call's exit code and time. The shapes are Orca
// 1.4.274's journal schemas (`agent-session-journal-schemas.js`); the items are made here, as the recording of 1.4.271
// (tests/fixtures/orca/) has none of them.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { newThread, pastesOf, reduceThread, type AgentEvent, type AgentThread, type NoticeEntry, type TextEntry, type ToolEntry, type UserEntry } from '../src/shared/agent.ts';
import { isOrcaAttachmentPath, OrcaThread } from '../src/shared/orca-thread.ts';
import { orcaThreadId } from '../src/shared/orca-wire.ts';
import { ORCA_PASTE_MAX, readOrcaPaste, readOrcaPicture } from '../src/main/orca/link.ts';

const SESSION = '8433aa1e-4e29-42bc-af37-5384bb3105e3';
const EPOCH = 'e-1';
const TURN = 'legacy:claude:p:turn-lifecycle%3At1';
const STORE = '/Users/u/Library/Application Support/orca/agent-session-attachments/0b9a3c1e-4d2f-4a6b-9c8d-1e2f3a4b5c6d';

type Rec = Record<string, unknown>;
let sequence = 0;
/** An item of the journal as Orca sends it. */
function item(itemId: string, body: Rec, extra: { revision?: number; observedAt?: number; turn?: string | null } = {}): Rec {
  sequence += 1;
  return { itemId, revision: extra.revision ?? 0, sequence, observedAt: extra.observedAt ?? 1_000 + sequence, body, turnScope: extra.turn === null ? { kind: 'thread' } : { kind: 'turn', turnItemId: extra.turn ?? TURN } };
}
const page = (items: Rec[]): Rec => ({ ok: true, page: { epoch: EPOCH, fence: 1, items, removedItemIds: [], submissions: [], window: { nextCursor: { epoch: EPOCH, sequence } } } });
const turn = (state: string): Rec => ({ itemId: TURN, revision: state === 'running' ? 0 : 1, sequence: 1, observedAt: 1_001, body: { kind: 'turn', turnId: 't1', state, startedAt: 1_001, ...(state === 'running' ? {} : { completedAt: 9_000 }) }, turnScope: { kind: 'thread' } });

function reduceAll(events: AgentEvent[], thread?: AgentThread): AgentThread {
  let out = thread ?? newThread({ id: orcaThreadId(SESSION), presetId: 'orca', driver: 'claude', cwd: '/x', title: 'gaps', access: 'supervised' }, 1);
  for (const event of events) out = reduceThread(out, event, 2);
  return out;
}
/** Pages followed one after the other (the first a tail), the thread they make. */
function follow(orca: OrcaThread, pages: Rec[]): AgentThread {
  let thread = reduceAll(orca.reset(pages[0]!));
  for (const next of pages.slice(1)) {
    const taken = orca.take(next);
    thread = taken.reset ? reduceAll(taken.events) : reduceAll(taken.events, thread);
  }
  return thread;
}
const tools = (thread: AgentThread): ToolEntry[] => thread.entries.filter((entry): entry is ToolEntry => entry.kind === 'tool');
const texts = (thread: AgentThread): TextEntry[] => thread.entries.filter((entry): entry is TextEntry => entry.kind === 'text');
const users = (thread: AgentThread): UserEntry[] => thread.entries.filter((entry): entry is UserEntry => entry.kind === 'user');
const notices = (thread: AgentThread): NoticeEntry[] => thread.entries.filter((entry): entry is NoticeEntry => entry.kind === 'notice');

const PATCH = '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n';
const bounded = (head: string): Rec => ({ head, byteLength: head.length, digest: 'd', truncated: false });

// ----- 1. diffs ---------------------------------------------------------------------------------------------------

test('a diff item goes to the edit call of its turn on its path: told when the call ends, and again when it came after', () => {
  sequence = 1;
  const call = (state: string, revision: number): Rec => item('orca:tool-1', { kind: 'tool-call', name: 'apply_patch', input: { patch: '*** Begin Patch\n*** Update File: src/a.ts\n' }, state }, { revision });
  const running = call('running', 0);
  const diff = item('orca:diff-1', { kind: 'diff', path: 'src/a.ts', patch: bounded(PATCH) });
  const ended = { ...call('completed', 1), sequence: running['sequence'] };
  const live = new OrcaThread();
  const thread = follow(live, [page([turn('running'), running]), page([diff]), page([ended])]);
  assert.equal(tools(thread).length, 1, 'no row of its own');
  assert.equal(tools(thread)[0]!.diff, PATCH);
  assert.equal(tools(thread)[0]!.status, 'done');
  // The same chat read as one tail (the call ended before its diff came): the diff is told to the call after it.
  const tail = follow(new OrcaThread(), [page([turn('completed'), ended, diff])]);
  assert.equal(tools(tail).length, 1);
  assert.equal(tools(tail)[0]!.diff, PATCH);
});

test('a call rewritten into its diff (the same item) keeps its row and takes the patch; a diff with no call is an edit row', () => {
  sequence = 1;
  const call = item('orca:tool-2', { kind: 'tool-call', name: 'apply_patch', input: {}, state: 'running' });
  const rewritten = { ...item('orca:tool-2', { kind: 'diff', path: '/w/src/b.ts', paths: ['/w/src/b.ts', '/w/src/c.ts'], patch: bounded(PATCH) }, { revision: 1 }), sequence: call['sequence'] };
  const thread = follow(new OrcaThread(), [page([turn('running'), call]), page([rewritten])]);
  assert.equal(tools(thread).length, 1);
  assert.equal(tools(thread)[0]!.diff, PATCH);
  const alone = follow(new OrcaThread(), [page([turn('completed'), rewritten])]);
  assert.deepEqual(
    tools(alone).map((one) => ({ name: one.name, tool: one.tool, title: one.title, path: one.path, diff: one.diff, status: one.status })),
    [{ name: 'Edit', tool: 'edit', title: 'b.ts and 1 more', path: '/w/src/b.ts', diff: PATCH, status: 'done' }],
  );
});

test('an Edit, a MultiEdit and a Write with no diff item show the diff their input says', () => {
  sequence = 1;
  const thread = follow(new OrcaThread(), [
    page([
      turn('completed'),
      item('orca:e1', { kind: 'tool-call', name: 'Edit', input: { file_path: '/w/a.ts', old_string: 'a\nb', new_string: 'a\nc' }, state: 'completed' }),
      item('orca:e2', { kind: 'tool-call', name: 'MultiEdit', input: { file_path: '/w/a.ts', edits: [{ old_string: 'x', new_string: 'y' }] }, state: 'completed' }),
      item('orca:e3', { kind: 'tool-call', name: 'Write', input: { file_path: '/w/n.ts', content: 'hi\n' }, state: 'completed' }),
      item('orca:e4', { kind: 'tool-call', name: 'Read', input: { file_path: '/w/a.ts' }, state: 'completed' }),
    ]),
  ]);
  assert.deepEqual(
    tools(thread).map((one) => one.diff),
    ['@@ -1,2 +1,2 @@\n a\n-b\n+c', '@@ -1,1 +1,1 @@\n-x\n+y', '@@ -1,0 +1,1 @@\n+hi', ''],
  );
});

// ----- 2, 3. pictures ----------------------------------------------------------------------------------------------

test('a picture of the user\'s message is named for the link to read; the answer\'s and a call\'s pictures are drawn under them', () => {
  sequence = 1;
  const orca = new OrcaThread();
  const thread = follow(orca, [
    page([
      turn('completed'),
      item('orca:u1', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Look' }, { type: 'image-ref', path: '/tmp/pic one.png' }, { type: 'image-ref', url: 'data:image/png;base64,iVBORw0KGgo=' }] }, { turn: null }),
      item('orca:t1', { kind: 'tool-call', name: 'Read', input: { file_path: '/w/shot.png' }, state: 'completed', outputImagePaths: ['/w/shot (1).png'] }),
      item('orca:a1', { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Here it is.' }, { type: 'image-ref', path: '/w/made.png', alt: 'The chart' }, { type: 'image-ref', url: 'https://example.com/x.png' }], state: 'completed' }),
    ]),
  ]);
  const user = users(thread)[0]!;
  assert.equal(user.images.length, 2);
  assert.deepEqual(user.images.map((name) => orca.pictureOf(name)), [
    { path: '/tmp/pic one.png', url: null },
    { path: null, url: 'data:image/png;base64,iVBORw0KGgo=' },
  ]);
  assert.equal(orca.pictureOf('p0000000000000000'), null, 'a name the chat never gave is nobody\'s');
  assert.deepEqual(
    texts(thread).map((one) => one.text),
    ['![A picture it viewed](file:///w/shot%20%281%29.png)', 'Here it is.\n\n![The chart](file:///w/made.png)\n\n![A picture](https://example.com/x.png)'],
  );
});

test('the link reads a picture the journal named only when its bytes are a picture of its name, and no larger than the cap', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-orca-pic-')));
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  writeFileSync(path.join(dir, 'a.png'), png);
  writeFileSync(path.join(dir, 'fake.png'), 'not a picture');
  writeFileSync(path.join(dir, 'a.txt'), png);
  assert.deepEqual(await readOrcaPicture(path.join(dir, 'a.png')), { mediaType: 'image/png', data: png.toString('base64') });
  assert.equal(await readOrcaPicture(path.join(dir, 'fake.png')), null);
  assert.equal(await readOrcaPicture(path.join(dir, 'a.txt')), null);
  assert.equal(await readOrcaPicture('a.png'), null, 'only a whole path');
  assert.equal(await readOrcaPicture(path.join(dir, 'none.png')), null);
});

// ----- 4. to-do lists ---------------------------------------------------------------------------------------------

test('TodoWrite and Codex\'s update_plan are the conversation\'s to-do list as well as a row', () => {
  sequence = 1;
  const claude = follow(new OrcaThread(), [
    page([turn('completed'), item('orca:todo', { kind: 'tool-call', name: 'TodoWrite', input: { todos: [{ content: 'Read', status: 'completed', activeForm: 'Reading' }, { content: 'Write', status: 'in_progress', activeForm: 'Writing' }, { content: 'Test', status: 'pending', activeForm: 'Testing' }] }, state: 'completed' })]),
  ]);
  assert.deepEqual(claude.todos, [{ text: 'Read', status: 'done' }, { text: 'Write', status: 'active' }, { text: 'Test', status: 'pending' }]);
  assert.equal(tools(claude).length, 1);
  const codex = follow(new OrcaThread(), [page([turn('completed'), item('orca:plan', { kind: 'tool-call', name: 'update_plan', input: { plan: [{ step: 'Look', status: 'completed' }, { step: 'Fix', status: 'in_progress' }] }, state: 'completed' })])]);
  assert.deepEqual(codex.todos, [{ text: 'Look', status: 'done' }, { text: 'Fix', status: 'active' }]);
});

// ----- 5. retries ---------------------------------------------------------------------------------------------------

test('a run of the provider\'s retries is one notice with its latest words; a retry after anything else begins another', () => {
  sequence = 1;
  const retry = (id: string, n: number): Rec => item(id, { kind: 'status', text: `Claude hit a temporary problem and is retrying (${n} of 10).`, failure: { kind: 'providerRetrying' } });
  const r1 = retry('orca:r1', 1);
  const r2 = retry('orca:r2', 2);
  const r3 = retry('orca:r3', 3);
  const said = item('orca:a1', { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Back.' }], state: 'completed' });
  const r4 = retry('orca:r4', 1);
  const live = follow(new OrcaThread(), [page([turn('running'), r1]), page([r2]), page([r3]), page([said]), page([r4])]);
  assert.deepEqual(
    notices(live).map((one) => [one.level, one.text]),
    [
      ['warn', 'Claude hit a temporary problem and is retrying (3 of 10).'],
      ['warn', 'Claude hit a temporary problem and is retrying (1 of 10).'],
    ],
  );
  const tail = follow(new OrcaThread(), [page([turn('running'), r1, r2, r3, said, r4])]);
  assert.deepEqual(notices(tail).map((one) => one.text), notices(live).map((one) => one.text));
  assert.deepEqual(tail.entries.map((one) => one.kind), ['notice', 'text', 'notice']);
});

// ----- 6, 7. the user's words ----------------------------------------------------------------------------------

test('a long paste Orca keeps as a file is the message\'s paste; another file of the store is named; one not read says so', () => {
  sequence = 1;
  const long = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n');
  const asked: string[] = [];
  const orca = new OrcaThread({
    readPaste: (file) => {
      asked.push(file);
      return file.endsWith('orca-paste-1.txt') ? long : null;
    },
  });
  const words = `Please look @"${STORE}/orca-paste-1.txt" and @${STORE.replace(/ /g, '')}/notes.md and @"${STORE}/orca-paste-2.txt" and @/etc/passwd`;
  const thread = follow(orca, [page([turn('completed'), item('orca:u1', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: words }] }, { turn: null })])]);
  const { words: said, pastes } = pastesOf(users(thread)[0]!.text);
  assert.equal(said, 'Please look and [notes.md] and [Pasted text] and @/etc/passwd');
  assert.deepEqual(pastes, [long]);
  assert.deepEqual(asked, [`${STORE}/orca-paste-1.txt`, `${STORE}/orca-paste-2.txt`], 'only paste files of the store are read');
  // Told again at a reset: read once.
  orca.reset(page([turn('completed')]));
  assert.equal(asked.length, 2);
});

test('the store\'s paths are Orca\'s rule; the link reads a paste file of the store, its head when long, never through a link', () => {
  assert.equal(isOrcaAttachmentPath(`${STORE}/orca-paste-1.txt`), true);
  assert.equal(isOrcaAttachmentPath('/etc/passwd'), false);
  assert.equal(isOrcaAttachmentPath('relative/agent-session-attachments/0b9a3c1e-4d2f-4a6b-9c8d-1e2f3a4b5c6d/x.txt'), false);
  assert.equal(isOrcaAttachmentPath(`${STORE}/.upload.part`), false);
  assert.equal(isOrcaAttachmentPath('/a/agent-session-attachments/0b9a3c1e-4d2f-4a6b-9c8d-1e2f3a4b5c6d/../x.txt'), false);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-orca-paste-')));
  const store = path.join(base, 'agent-session-attachments', '0b9a3c1e-4d2f-4a6b-9c8d-1e2f3a4b5c6d');
  mkdirSync(store, { recursive: true });
  writeFileSync(path.join(store, 'orca-paste-a.txt'), 'pasted words');
  writeFileSync(path.join(store, 'orca-paste-big.txt'), 'x'.repeat(ORCA_PASTE_MAX + 10));
  writeFileSync(path.join(base, 'secret.txt'), 'secret');
  symlinkSync(path.join(base, 'secret.txt'), path.join(store, 'orca-paste-link.txt'));
  assert.equal(readOrcaPaste(path.join(store, 'orca-paste-a.txt')), 'pasted words');
  const big = readOrcaPaste(path.join(store, 'orca-paste-big.txt'))!;
  assert.ok(big.endsWith(`\n… (${(ORCA_PASTE_MAX + 10).toLocaleString('en-US')} bytes in all)`));
  assert.ok(big.length < ORCA_PASTE_MAX + 40);
  assert.equal(readOrcaPaste(path.join(store, 'orca-paste-link.txt')), null);
  assert.equal(readOrcaPaste(path.join(base, 'secret.txt')), null);
});

test('a message\'s command stands as /name before its words, its skill as $name (the skill chip), a command envelope as typed', () => {
  sequence = 1;
  const user = (id: string, body: Rec): Rec => item(id, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '' }], ...body }, { turn: null });
  const thread = follow(new OrcaThread(), [
    page([
      turn('completed'),
      user('orca:u1', { blocks: [{ type: 'text', text: 'the last commit' }], command: { name: 'review', instructions: 'Review the change.' } }),
      user('orca:u2', { blocks: [{ type: 'text', text: '/review again' }], command: { name: '/review' } }),
      user('orca:u3', { blocks: [{ type: 'text', text: 'to staging' }], skills: [{ name: 'deploy', path: '/s/deploy/SKILL.md' }] }),
      user('orca:u4', { blocks: [{ type: 'text', text: '/deploy now' }], skills: [{ name: 'deploy', path: '/s/deploy/SKILL.md' }] }),
      user('orca:u5', { blocks: [{ type: 'text', text: '<command-name>/compact</command-name>\n<command-args>keep tests</command-args>' }] }),
      user('orca:u6', { blocks: [{ type: 'text', text: 'Ship it' }], sentAs: 'goal' }),
    ]),
  ]);
  assert.deepEqual(users(thread).map((one) => one.text), ['/review the last commit', '/review again', '$deploy to staging', '$deploy now', '/compact keep tests', 'Ship it']);
});

// ----- 8. exit code and time --------------------------------------------------------------------------------------

test('a call\'s exit code and the time Orca says it took are the row\'s, followed live and read from a tail', () => {
  sequence = 1;
  const running = item('orca:b1', { kind: 'tool-call', name: 'Bash', input: { command: 'false' }, state: 'running' }, { observedAt: 5_000 });
  const ended = { ...item('orca:b1', { kind: 'tool-call', name: 'Bash', input: { command: 'false' }, state: 'failed', exitCode: 1, durationMs: 1_500, output: bounded('') }, { revision: 1, observedAt: 7_000 }), sequence: running['sequence'] };
  const live = tools(follow(new OrcaThread(), [page([turn('running'), running]), page([ended])]))[0]!;
  assert.deepEqual({ exitCode: live.exitCode, startedAt: live.startedAt, endedAt: live.endedAt, status: live.status }, { exitCode: 1, startedAt: 5_000, endedAt: 6_500, status: 'failed' });
  const tail = tools(follow(new OrcaThread(), [page([turn('running'), ended])]))[0]!;
  assert.deepEqual({ exitCode: tail.exitCode, startedAt: tail.startedAt, endedAt: tail.endedAt }, { exitCode: 1, startedAt: 5_500, endedAt: 7_000 });
});
