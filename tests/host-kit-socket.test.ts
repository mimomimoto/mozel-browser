// The host kit's socket (docs/decisions/0016-host-kit.md, step P2) with a stand-in socket: a call answered, a call timed
// out, every waiting call rejected when the socket ends, and both liveness policies (a ping, a probe) closing a socket
// that went silent.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KitSocket, type Liveness, type SocketLike } from '../src/main/host-kit/socket.ts';

class StandIn implements SocketLike {
  readyState = 1;
  sent: string[] = [];
  closedWith: number | null = null;
  private readonly listeners = new Map<string, Array<(event: { data?: unknown; code?: number; reason?: string }) => void>>();
  send(data: string): void {
    this.sent.push(data);
  }
  close(code?: number): void {
    this.closedWith = code ?? 0;
  }
  addEventListener(type: string, listener: (event: { data?: unknown; code?: number; reason?: string }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, event: { data?: unknown; code?: number; reason?: string } = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

class Echo extends KitSocket<{ tag: string }> {
  heardTexts: string[] = [];
  get open(): boolean {
    return !this.closed;
  }
  ask(id: string, timeoutMs: number | null): Promise<string> {
    return new Promise((resolve, reject) => this.wait(id, { tag: id }, resolve, reject, timeoutMs, () => new Error('timed out')));
  }
  live(policy: Liveness): void {
    this.keepAlive(policy);
  }
  protected heardText(text: string): void {
    this.heardTexts.push(text);
    const [id, value] = text.split('=');
    const waiting = this.take(id!);
    (waiting?.resolve as ((value: string) => void) | undefined)?.(value!);
  }
  protected lostError(): Error {
    return new Error('lost');
  }
}

const made = (): { socket: Echo; standIn: StandIn; why: string[] } => {
  const standIn = new StandIn();
  const why: string[] = [];
  return { socket: new Echo('ws://127.0.0.1:1', () => standIn, (one) => why.push(one)), standIn, why };
};

test('a call is answered by its frame; one unanswered times out; the rest are rejected when the socket ends, once', async () => {
  const { socket, standIn, why } = made();
  const answered = socket.ask('a', 1_000);
  standIn.emit('message', { data: Buffer.from('a=yes') });
  assert.equal(await answered, 'yes');
  await assert.rejects(socket.ask('b', 10), /timed out/);
  const left = socket.ask('c', null);
  standIn.emit('close', { code: 1006 });
  standIn.emit('error');
  await assert.rejects(left, /lost/);
  assert.deepEqual(why, ['closed (1006)']);
  assert.equal(socket.open, false);
});

test('a ping policy writes its frame and closes a socket silent for longer than it allows', async () => {
  const { socket, standIn, why } = made();
  socket.live({ ping: () => 'ping', everyMs: 10, lostAfterMs: 60 });
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.ok(standIn.sent.includes('ping'));
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(why, ['closed by Mozel']);
  assert.equal(standIn.closedWith, 1000);
});

test('a probe policy asks after silence and closes after the misses it allows; an answer resets the count', async () => {
  const { socket, why } = made();
  let asked = 0;
  let answer = true;
  socket.live({ probe: () => ((asked += 1), answer ? Promise.resolve() : Promise.reject(new Error('no'))), afterMs: 10, misses: 2 });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(asked > 0);
  assert.deepEqual(why, []);
  answer = false;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(why, ['closed by Mozel']);
});
