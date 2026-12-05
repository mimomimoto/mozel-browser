// Send Now in a chat through Orca while a run works: Orca's steer, a send with no `delivery`, which
// the real Orca 1.4.284 answered by stopping the run and taking the message as the next turn. Return still queues
// (`queue-if-active`). Against the stand-in (e2e/fixtures/orca-fake.mjs), which journals a steer as the real Orca did.
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import type { AgentThread } from '../src/shared/agent.ts';
import { crc32 } from '../src/shared/apng.ts';
import { OrcaLink } from '../src/main/orca/link.ts';
import { OrcaCredentialStore } from '../src/main/orca/credential.ts';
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

/** A 2 × 2 PNG of one colour. */
function png(rgb: [number, number, number]): string {
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from([...rgb, ...rgb])]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat([row, row]))), chunk('IEND', Buffer.alloc(0))]).toString('base64');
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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-orca-interrupt-'));
  const fake = await startFakeOrca({ dataDir: path.join(dir, 'orca'), delayMs: 10 });
  const link = new OrcaLink({ dataDir: () => path.join(dir, 'orca'), credentials: new OrcaCredentialStore(path.join(dir, 'orca-link.json'), sealer), socket: (url) => new WebSocket(url), label: 'Mozel', version: '0.0.0', stateChanged: () => undefined, listChanged: () => undefined, event: () => undefined, retryMs: 100 });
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

test('an Orca chat says it can be steered, and what Send Now does there', async () => {
  const { fake, link } = await world();
  const id = orcaThreadId(fake.sessionIds.b);
  const capabilities = link.view(id)!.capabilities;
  assert.equal(capabilities.steer, true);
  assert.equal(capabilities.followUp, 'queue', 'Return still queues');
  assert.equal(capabilities.steerSays, 'Stop this turn and send it now: the agent answers it next');
  assert.equal(link.capabilities().steer, true);
  link.shutdown();
  await fake.stop();
});

test('Send Now while a run works: sent with no delivery, the run stopped, the message (its picture too) its own turn and answered; Return still queues', async () => {
  const { fake, link } = await world();
  const id = orcaThreadId(fake.sessionIds.b);
  link.view(id);
  await until(() => link.view(id)?.catalog.models.length, (n) => (n ?? 0) > 0, 'the chat followed');
  fake.nextRun({ kind: 'story' });
  await link.send(id, { text: 'Tell a long story', steer: false });
  await until(() => link.thread(id)?.turns.at(-1)?.status, (status) => status === 'running', 'the story at work (its turn begun, not only sent)');
  // Return: after the run.
  await link.send(id, { text: 'Later', steer: false });
  await until(() => link.thread(id)?.queue.length, (n) => n === 1, 'one waiting');
  // Send Now: into it, which in Orca stops the run.
  await link.send(id, { text: 'Stop. What is this?', steer: true, images: [{ mediaType: 'image/png', data: png([20, 200, 60]) }] });
  const sends = fake.commands.filter((one) => one.method === 'agentSession.send').map((one) => (one.params as Record<string, unknown>)['delivery'] ?? null);
  assert.deepEqual(sends, [null, 'queue-if-active', null]);
  assert.deepEqual(fake.steers().map((one) => one.text), ['Stop. What is this?']);
  const answered = (one: AgentThread | undefined): boolean => (one?.entries ?? []).some((entry) => entry.kind === 'text' && entry.text.startsWith('You said: Stop. What is this?'));
  const thread = await until(() => link.thread(id), (one) => (one?.turns.length ?? 0) >= 2 && answered(one) && one?.turns[1]?.status === 'completed', 'the message answered, its turn ended');
  assert.deepEqual(thread!.turns.slice(0, 2).map((turn) => turn.status), ['interrupted', 'completed']);
  const user = thread!.entries.find((one) => one.kind === 'user' && one.text === 'Stop. What is this?') as { turn: string; images: string[] } | undefined;
  assert.equal(user?.turn, thread!.turns[1]!.id, 'in its own turn');
  assert.equal(user?.images.length, 1);
  assert.ok(thread!.entries.some((entry) => entry.kind === 'text' && entry.turn === thread!.turns[1]!.id && entry.text === 'You said: Stop. What is this?. I see a picture: 2×2 px.'));
  // The queued message runs after it, as it waited.
  await until(() => link.thread(id), (one) => said(one) === 'You said: Later' && one?.status === 'idle', 'the queued message after');
  assert.equal(link.thread(id)?.turns.length, 3);
  // No failure was said for the stopped run.
  assert.equal(link.thread(id)?.entries.filter((one) => one.kind === 'notice' && one.level === 'error').length, 0);
  link.shutdown();
  await fake.stop();
});
