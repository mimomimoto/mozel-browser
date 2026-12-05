// What a conversation through Orca could not do that one through T3 Code does, against the Orca
// stand-in (e2e/fixtures/orca-fake.mjs), whose shapes were read from Orca 1.4.284's bundled code: pictures go into the
// chat's attachment store by Orca's upload methods and are named by the message (`image-ref`).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import type { AgentThread } from '../src/shared/agent.ts';
import { crc32 } from '../src/shared/apng.ts';
import { messageBody, OrcaLink, ORCA_UPLOAD_CHUNK, skillsNamed, uploadAppends } from '../src/main/orca/link.ts';
import { OrcaCredentialStore } from '../src/main/orca/credential.ts';
import { withoutPictureMarks } from '../src/shared/orca-thread.ts';
import { orcaThreadId } from '../src/shared/orca-wire.ts';
import { startFakeOrca, type FakeOrca } from '../e2e/fixtures/orca-fake.mjs';

const sealer = { available: () => true, seal: (plain: string) => Buffer.from(plain).toString('base64'), open: (sealed: string) => Buffer.from(sealed, 'base64').toString('utf8') };

async function until<T>(read: () => T | Promise<T>, ok: (value: T) => boolean, what: string, ms = 8_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() - started > ms) throw new Error(`waited in vain for ${what}: ${JSON.stringify(value)?.slice(0, 300)}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

/** A PNG of `width` × `height`: one colour, or noise (which deflate cannot make smaller). */
function png(width: number, height: number, fill: [number, number, number] | 'noise'): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = fill === 'noise' ? randomBytes(width * 3) : Buffer.from(Array.from({ length: width }, () => fill).flat());
    rows.push(Buffer.concat([Buffer.from([0]), row]));
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * Every stand-in and link a test opened, closed after it whatever its end: a test that failed before its own
 * `link.shutdown()` and `fake.stop()` left a socket and a listening server, and the file never ended (node --test waits
 * for it), which held CI's unit job until its 30 minutes ran out.
 */
const opened: Array<{ fake: FakeOrca; link: OrcaLink }> = [];
afterEach(async () => {
  for (const { fake, link } of opened.splice(0)) {
    link.shutdown();
    await fake.stop();
  }
});

async function world(): Promise<{ fake: FakeOrca; link: OrcaLink }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-orca-parity-'));
  const fake = await startFakeOrca({ dataDir: path.join(dir, 'orca'), delayMs: 10 });
  const link = new OrcaLink({
    dataDir: () => path.join(dir, 'orca'),
    credentials: new OrcaCredentialStore(path.join(dir, 'orca-link.json'), sealer),
    socket: (url) => new WebSocket(url),
    label: 'Mozel',
    version: '0.0.0',
    stateChanged: () => undefined,
    listChanged: () => undefined,
    event: () => undefined,
    retryMs: 100,
  });
  opened.push({ fake, link });
  link.setEnabled(true);
  await until(() => link.state().kind, (kind) => kind === 'needs-pairing', 'needs-pairing');
  await link.pairWith(fake.accessLink());
  await until(() => link.state().kind, (kind) => kind === 'connected', 'connected');
  return { fake, link };
}

const said = (thread: AgentThread | undefined): string => {
  const last = thread?.entries.at(-1) as { kind?: string; text?: string } | undefined;
  return last?.kind === 'text' ? (last.text ?? '') : '';
};

test('a message and its body as Orca’s composer makes them: words, then a picture block per stored path; appends in Orca’s chunks', () => {
  assert.deepEqual(messageBody('Look', ['/s/a.png', '/s/b.png']), { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Look' }, { type: 'image-ref', path: '/s/a.png' }, { type: 'image-ref', path: '/s/b.png' }] });
  assert.deepEqual(messageBody('', ['/s/a.png']).blocks, [{ type: 'image-ref', path: '/s/a.png' }]);
  const bytes = randomBytes(ORCA_UPLOAD_CHUNK * 2 + 5);
  const appends = uploadAppends(bytes);
  assert.deepEqual(appends.map((one) => one.offset), [0, ORCA_UPLOAD_CHUNK, ORCA_UPLOAD_CHUNK * 2]);
  assert.deepEqual(Buffer.concat(appends.map((one) => Buffer.from(one.contentBase64, 'base64'))), bytes);
  assert.ok(appends.every((one) => one.contentBase64.length <= 512 * 1024), 'each append within Orca’s frame');
  assert.deepEqual(uploadAppends(Buffer.alloc(0)), [{ offset: 0, contentBase64: '' }], 'an empty file is one empty append, as Orca asks');
});

test('the marks Orca’s composer leaves where pictures were put are not shown as words; one past the count or in code stays', () => {
  assert.equal(withoutPictureMarks('[Image #1]\nWhat is this?', 1), 'What is this?');
  assert.equal(withoutPictureMarks('Compare [Image #1] and [Image #2]', 2), 'Compare  and');
  assert.equal(withoutPictureMarks('Only [Image #2] here', 1), 'Only [Image #2] here');
  assert.equal(withoutPictureMarks('Type `[Image #1]` to', 1), 'Type `[Image #1]` to');
  assert.equal(withoutPictureMarks('```\n[Image #1]\n```', 1), '```\n[Image #1]\n```');
  assert.equal(withoutPictureMarks('[Image #1] stays', 0), '[Image #1] stays');
});

test('pictures sent to an Orca chat are uploaded into its attachment store, named by the message, seen by the agent, and shown from the stored file', async () => {
  const { fake, link } = await world();
  const id = orcaThreadId(fake.sessionIds.b);
  link.view(id);
  // Orca said the chat's agent takes pictures (`acceptsImages`): the conversation offers them.
  await until(() => link.view(id)?.capabilities.images, (one) => one === true, 'pictures offered');
  const small = png(4, 3, [220, 30, 30]);
  const large = png(400, 400, 'noise');
  assert.ok(large.length > ORCA_UPLOAD_CHUNK, 'the large one takes more than one append');
  await link.send(id, { text: 'Look at these', steer: false, images: [{ mediaType: 'image/png', data: small.toString('base64') }, { mediaType: 'image/png', data: large.toString('base64') }] });
  // Orca's own methods, in its order: a start, the appends from offset 0, the commit; no upload left open.
  const methods = fake.commands.map((one) => one.method).filter((one) => one.startsWith('agentSessionAttachment.') || one === 'agentSession.send');
  assert.deepEqual(methods, ['agentSessionAttachment.uploadStart', 'agentSessionAttachment.uploadAppend', 'agentSessionAttachment.uploadCommit', 'agentSessionAttachment.uploadStart', 'agentSessionAttachment.uploadAppend', 'agentSessionAttachment.uploadAppend', 'agentSessionAttachment.uploadCommit', 'agentSession.send']);
  const start = fake.commands.find((one) => one.method === 'agentSessionAttachment.uploadStart')!.params as Record<string, unknown>;
  assert.equal(start['sessionId'], fake.sessionIds.b);
  assert.match(String(start['name']), /^orca-paste-\d{13}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/, 'named as Orca names a pasted picture');
  assert.equal(start['byteLength'], small.length);
  assert.equal(fake.uploadsOpen(), 0);
  const stored = fake.stored();
  assert.deepEqual(await Promise.all(stored.map((one) => readFile(one.path))), [small, large], 'the bytes arrived whole');
  // The message names the stored files, after its words.
  assert.deepEqual(fake.userBlocks(fake.sessionIds.b).at(-1), [{ type: 'text', text: 'Look at these' }, { type: 'image-ref', path: stored[0]!.path }, { type: 'image-ref', path: stored[1]!.path }]);
  // The agent saw them (the stand-in reads each stored file), and the message shows them, read from the store.
  const thread = await until(() => link.thread(id), (one) => said(one).startsWith('You said: Look at these.'), 'the answer');
  assert.equal(said(thread), 'You said: Look at these. I see 2 pictures: 4×3 px, 400×400 px.');
  const user = thread!.entries.filter((one) => one.kind === 'user').at(-1) as { text: string; images: string[] };
  assert.equal(user.text, 'Look at these');
  assert.equal(user.images.length, 2);
  assert.equal((await link.image(id, user.images[0]!))?.data, small.toString('base64'));
  // A picture alone is a message too.
  await link.send(id, { text: '  ', steer: false, images: [{ mediaType: 'image/png', data: small.toString('base64') }] });
  await until(() => link.thread(id), (one) => said(one) === 'I see a picture: 4×3 px.', 'the answer to a picture alone');
  assert.deepEqual(fake.userBlocks(fake.sessionIds.b).at(-1)?.map((one) => one.type), ['image-ref']);
  await assert.rejects(link.send(id, { text: ' ', steer: false }), /Nothing to send/);
  link.shutdown();
  await fake.stop();
});

test('a chat begun from Mozel with a picture: the chat is made, the picture uploaded into it, then the first message names it', async () => {
  const { fake, link } = await world();
  const picture = png(2, 2, [0, 0, 255]);
  const id = await link.launch({ root: fake.projectRoot, text: 'What is this?', access: 'supervised', title: 'With a picture', instanceId: 'claudeAgent', images: [{ mediaType: 'image/png', data: picture.toString('base64') }] });
  const order = fake.commands.map((one) => one.method).filter((one) => ['agent.launch', 'agentSessionAttachment.uploadStart', 'agentSessionAttachment.uploadCommit', 'agentSession.send'].includes(one));
  assert.deepEqual(order, ['agent.launch', 'agentSessionAttachment.uploadStart', 'agentSessionAttachment.uploadCommit', 'agentSession.send']);
  const session = fake.sessions().find((one) => one.title === 'With a picture')!;
  assert.deepEqual(fake.userBlocks(session.id)[0]?.map((one) => one.type), ['text', 'image-ref']);
  link.view(id);
  await until(() => link.thread(id), (one) => said(one) === 'You said: What is this?. I see a picture: 2×2 px.', 'the first answer');
  link.shutdown();
  await fake.stop();
});

test('a chat read before Orca began the turn of its first message (the real Orca takes seconds): the message stands in that turn, with its picture', async () => {
  const { fake, link } = await world();
  fake.turnsStartAfter(800);
  const id = await link.launch({ root: fake.projectRoot, text: 'What colour?', access: 'supervised', title: 'Slow start', instanceId: 'claudeAgent', images: [{ mediaType: 'image/png', data: png(2, 2, [255, 0, 0]).toString('base64') }] });
  link.view(id);
  const thread = await until(() => link.thread(id), (one) => said(one).startsWith('You said: What colour?') && one?.turns[0]?.status === 'completed', 'the first answer');
  const user = thread!.entries.find((one) => one.kind === 'user') as { turn: string; images: string[] } | undefined;
  assert.equal(user?.turn, thread!.turns[0]!.id, 'the message is its turn’s own');
  assert.equal(user?.images.length, 1);
  link.shutdown();
  await fake.stop();
});

test('a message to a followed chat whose turn Orca begins late (its send already accepted) stands in its own turn, not in the one before', async () => {
  const { fake, link } = await world();
  const id = orcaThreadId(fake.sessionIds.b);
  link.view(id);
  await until(() => link.view(id)?.catalog.models.length, (n) => (n ?? 0) > 0, 'the chat followed');
  fake.nextRun({ kind: 'answer', text: 'First answer' });
  await link.send(id, { text: 'First', steer: false });
  await until(() => link.thread(id), (one) => said(one) === 'First answer' && one?.status === 'idle', 'the first answer');
  fake.turnsStartAfter(800);
  await link.send(id, { text: 'Second', steer: false, images: [{ mediaType: 'image/png', data: png(1, 1, [0, 0, 255]).toString('base64') }] });
  const thread = await until(() => link.thread(id), (one) => said(one).startsWith('You said: Second') && one?.turns.at(-1)?.status === 'completed', 'the second answer');
  const second = thread!.entries.find((one) => one.kind === 'user' && one.text === 'Second') as { turn: string; images: string[] } | undefined;
  assert.equal(thread!.turns.length, 2);
  assert.equal(second?.turn, thread!.turns[1]!.id, 'in its own turn');
  assert.equal(second?.images.length, 1);
  link.shutdown();
  await fake.stop();
});

test('a chat whose agent takes no pictures (Orca’s acceptsImages: false) offers none, and a picture sent anyway is refused in words before anything is uploaded', async () => {
  const { fake, link } = await world();
  fake.takesNoPictures(fake.sessionIds.b);
  const id = orcaThreadId(fake.sessionIds.b);
  link.view(id);
  await until(() => link.view(id)?.capabilities.images, (one) => one === false, 'pictures not offered');
  await assert.rejects(link.send(id, { text: 'Look', steer: false, images: [{ mediaType: 'image/png', data: png(1, 1, [0, 0, 0]).toString('base64') }] }), /takes no pictures in Orca/);
  assert.equal(fake.commands.filter((one) => one.method.startsWith('agentSessionAttachment.')).length, 0);
  link.shutdown();
  await fake.stop();
});

test('a message waiting its turn in an Orca chat is changed, taken out and sent on by Orca’s own queue verbs, the change naming the body by its fingerprint', async () => {
  const { fake, link } = await world();
  const id = orcaThreadId(fake.sessionIds.b);
  link.view(id);
  await until(() => link.view(id)?.catalog.models.length, (n) => (n ?? 0) > 0, 'the chat followed');
  fake.nextRun({ kind: 'story' });
  await link.send(id, { text: 'Tell a story', steer: false });
  await until(() => link.thread(id)?.turns.at(-1)?.status, (status) => status === 'running', 'the story at work (its turn begun, not only sent)');
  await link.send(id, { text: 'Second', steer: false });
  await link.send(id, { text: 'Third', steer: false });
  const queue = await until(() => link.thread(id)?.queue ?? [], (one) => one.length === 2, 'two waiting');
  assert.deepEqual(queue.map((one) => one.text), ['Second', 'Third']);
  // Changed: the words Orca holds are the new ones, and the conversation's queue says so.
  await link.queued(id, queue[0]!.id, { text: 'Second, changed' });
  assert.deepEqual(fake.queuedOf(fake.sessionIds.b).map((one) => one.text), ['Second, changed', 'Third']);
  const update = fake.commands.find((one) => one.method === 'agentSession.queuedMessageUpdate')!.params as Record<string, unknown>;
  assert.deepEqual(Object.keys(update).sort(), ['envelope', 'expectedBodyFingerprint', 'messageId', 'text']);
  await until(() => link.thread(id)?.queue.map((one) => one.text), (texts) => texts?.[0] === 'Second, changed', 'the queue told again');
  // Taken out.
  await link.queued(id, queue[1]!.id, { text: null });
  assert.deepEqual(fake.queuedOf(fake.sessionIds.b).map((one) => one.text), ['Second, changed']);
  // A message no longer waiting is said so.
  await assert.rejects(link.queued(id, 'gone', { text: 'x' }), /no longer waiting/);
  // Sent now while the story works: Orca's own `queuedMessageSend` stops the run and the message is the next turn.
  const messageId = fake.queuedOf(fake.sessionIds.b)[0]?.messageId;
  await link.queued(id, queue[0]!.id, 'steer');
  assert.ok(fake.commands.some((one) => one.method === 'agentSession.queuedMessageSend' && (one.params as Record<string, unknown>)['messageId'] === messageId));
  const after = await until(() => link.thread(id), (one) => said(one) === 'You said: Second, changed' && one?.status === 'idle', 'the changed message answered');
  assert.deepEqual(after!.turns.map((turn) => turn.status), ['interrupted', 'completed']);
  link.shutdown();
  await fake.stop();
});

test('a branch of an Orca chat is Orca’s own fork through the last answer before the message named, in the same folder; the first chat stays', async () => {
  const { fake, link } = await world();
  const id = orcaThreadId(fake.sessionIds.a);
  link.view(id);
  const thread = await until(() => link.thread(id), (one) => one?.turns.length === 10, 'the recorded history');
  await until(() => link.view(id)?.capabilities.fork, (one) => one === true, 'Orca says it can branch it');
  // All of it: through the last answer ("orange").
  const made = await link.fork(id, null);
  const [whole] = fake.forks();
  assert.equal(whole?.from, fake.sessionIds.a);
  assert.equal(whole?.to, made.replace(/^orca-/, ''));
  const create = fake.commands.find((one) => one.method === 'agentSession.create')!.params as Record<string, unknown>;
  assert.deepEqual(Object.keys(create).sort(), ['agent', 'envelope', 'forkFrom', 'worktree']);
  assert.equal(create['worktree'], `path:${fake.projectRoot}`);
  assert.equal(create['agent'], 'claude');
  assert.equal(fake.sessions().find((one) => `orca-${one.id}` === made)?.title, 'spike chat (branch)');
  link.view(made);
  const branch = await until(() => link.thread(made), (one) => (one?.turns.length ?? 0) === 10, 'the branch holds the history');
  assert.equal(said(branch), 'orange');
  // From the last message: through the answer of the turn before it.
  const lastTurn = thread!.turns.at(-1)!.id;
  await link.fork(id, lastTurn, 'Before the last');
  assert.notEqual(fake.forks()[1]?.throughItemId, whole?.throughItemId);
  await until(() => link.view(`orca-${fake.forks()[1]!.to}`)?.thread, (one) => (one?.turns.length ?? 0) === 9, 'nine turns in the earlier branch');
  assert.equal(fake.sessions().find((one) => one.id === fake.forks()[1]?.to)?.title, 'Before the last');
  // The first chat is as it was.
  assert.equal(link.thread(id)?.turns.length, 10);
  // Nothing before the first message: said so.
  await assert.rejects(link.fork(id, thread!.turns[0]!.id), /Nothing was said before/);
  // After Orca's own /compact (a turn of its own with no answer, as the real Orca journals it), a branch goes through the
  // last answer before it.
  await link.conversationCommand(id, 'compact');
  await until(() => link.thread(id)?.turns.length, (n) => n === 11, 'the command’s turn');
  await link.fork(id, null, 'After the compact');
  assert.equal(fake.forks()[2]?.throughItemId, whole?.throughItemId);
  link.shutdown();
  await fake.stop();
});

test('a skill named with $ is found as Orca’s composer finds it: at the start or after a space, whole', () => {
  const paths = new Map([
    ['deploy', '/p/.claude/skills/deploy/SKILL.md'],
    ['review', '/p/.claude/skills/review/SKILL.md'],
  ]);
  assert.deepEqual(skillsNamed('$deploy the site', paths), [{ name: 'deploy', path: '/p/.claude/skills/deploy/SKILL.md' }]);
  assert.deepEqual(skillsNamed('then $review.', paths).map((one) => one.name), ['review']);
  assert.deepEqual(skillsNamed('costs$deploy or $deployed', paths), []);
  assert.deepEqual(skillsNamed('no skill here', paths), []);
});

test('the agent’s own commands and skills of an Orca chat are offered after / and $; a skill named goes with the message as Orca’s `skills`', async () => {
  const { fake, link } = await world();
  const id = orcaThreadId(fake.sessionIds.b);
  link.view(id);
  const catalog = await until(() => link.view(id)?.catalog, (one) => (one?.skills?.length ?? 0) > 0, 'the skills listed');
  assert.deepEqual(catalog!.commands.map((one) => [one.name, one.hint]), [
    ['clear', ''],
    ['compact', ''],
    ['review', '[focus]'],
  ]);
  assert.deepEqual(catalog!.skills?.map((one) => [one.name, one.says]), [['deploy', 'Ship the site']]);
  await link.send(id, { text: '$deploy the site', steer: false });
  assert.deepEqual(fake.userSkills(fake.sessionIds.b).at(-1), [{ name: 'deploy', path: path.join(fake.projectRoot, '.claude', 'skills', 'deploy', 'SKILL.md') }]);
  const thread = await until(() => link.thread(id), (one) => said(one) === 'You said: $deploy the site', 'the answer');
  assert.equal((thread!.entries.filter((one) => one.kind === 'user').at(-1) as { text: string }).text, '$deploy the site');
  link.shutdown();
  await fake.stop();
});

test('/compact and /clear in an Orca chat are Orca’s own commands on the context, not words for the agent', async () => {
  const { fake, link } = await world();
  const id = orcaThreadId(fake.sessionIds.b);
  link.view(id);
  await until(() => link.view(id)?.catalog.commands.map((one) => one.name).join(','), (names) => names === 'clear,compact,review', 'the commands Orca offers');
  await link.send(id, { text: '/compact keep the plan', steer: false });
  await link.conversationCommand(id, 'clear');
  assert.deepEqual(fake.conversationCommands(), [
    { sessionId: fake.sessionIds.b, command: 'compact', instructions: 'keep the plan' },
    { sessionId: fake.sessionIds.b, command: 'clear', instructions: null },
  ]);
  assert.ok(!fake.commands.some((one) => one.method === 'agentSession.send'), 'nothing was sent to the agent as words');
  const thread = await until(() => link.thread(id), (one) => (one?.entries.filter((entry) => entry.kind === 'notice').length ?? 0) === 2, 'both said in the chat');
  assert.deepEqual(thread!.entries.filter((entry) => entry.kind === 'notice').map((entry) => (entry as { text: string }).text), ['Context compacted', 'Context cleared']);
  link.shutdown();
  await fake.stop();
});
