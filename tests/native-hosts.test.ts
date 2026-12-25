// Programs on this computer that extensions speak to (src/main/native-hosts.ts), with a real program behind a pipe
// (tests/fixtures/native-program.cjs): messages as Chrome sends them, whole however they arrive; who may start what; and
// that nothing is waited for without end or left running.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { frame, LIMITS, Messages, NativeHosts, readHost, WORDS, type Asker } from '../src/main/native-hosts.ts';

const ID = 'abcdefghijklmnopabcdefghijklmnop';
const HOST = 'dev.mozel.probe';
const profile = mkdtempSync(path.join(os.tmpdir(), 'mozel-native-'));
const log = path.join(profile, 'log');
process.env['PROBE_LOG'] = log;
const program = path.join(profile, 'program.cjs');
writeFileSync(program, `#!${process.execPath}\n${readFileSync(path.join(import.meta.dirname, 'fixtures/native-program.cjs'), 'utf8')}`);
chmodSync(program, 0o755);
const folder = path.join(profile, 'NativeMessagingHosts');
mkdirSync(folder);
const register = (name: string, over: object = {}): void => writeFileSync(path.join(folder, `${name}.json`), JSON.stringify({ name, description: 'a probe', path: program, type: 'stdio', allowed_origins: [`chrome-extension://${ID}/`], ...over }));
register(HOST);
const lines = (): string[] => readFileSync(log, 'utf8').trim().split('\n');
const until = async (what: () => boolean, ms = 4_000): Promise<void> => {
  for (const end = Date.now() + ms; !what(); await new Promise((resolve) => setTimeout(resolve, 10))) if (Date.now() > end) assert.fail('it never came to that');
};
/** Programs started and not ended yet. */
const running = (): number[] => {
  const pids = lines().filter((line) => line.startsWith('start')).map((line) => Number(line.split(' ')[1]));
  return pids.filter((pid) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  });
};

/** Waits until the program of a connection is up and answering (on a busy machine it takes a while to start). */
const up = async (page: Page, connection: string): Promise<void> => {
  page.says(connection, { up: true });
  await until(() => page.answers(connection).length === 1);
};

/** An extension's page: what it is sent, what it sends, and that it goes. */
class Page implements Asker {
  readonly heard: Array<[channel: string, value: unknown]> = [];
  held = 0;
  private readonly listeners = new Map<string, Set<(message: unknown) => void>>();
  private readonly leaving = new Set<() => void>();
  send(channel: string, ...args: unknown[]): void {
    this.heard.push([channel, args[0]]);
  }
  on(channel: string, listener: (message: unknown) => void): () => void {
    const set = this.listeners.get(channel) ?? new Set();
    this.listeners.set(channel, set.add(listener));
    return () => set.delete(listener);
  }
  onGone(listener: () => void): () => void {
    this.leaving.add(listener);
    return () => this.leaving.delete(listener);
  }
  hold(): () => void {
    this.held += 1;
    return () => (this.held -= 1);
  }
  says(connection: string, message: unknown): void {
    for (const listener of this.listeners.get(`crx-native-msg-${connection}`) ?? []) listener(message);
  }
  leave(): void {
    for (const listener of [...this.leaving]) listener();
  }
  answers(connection: string): unknown[] {
    return this.heard.filter(([channel]) => channel === `crx-native-msg-${connection}`).map(([, value]) => value);
  }
  /** Why the connection ended; undefined while it is open. */
  why(connection: string): unknown {
    return this.heard.find(([channel]) => channel === `crx-native-msg-${connection}-disconnect`)?.[1];
  }
}

const hosts = new NativeHosts(() => profile);

test('a message is its length in bytes and its JSON; what arrives in pieces, or several at once, is taken whole', () => {
  const one = frame({ hi: 'こんにちは' });
  assert.equal(one.readUInt32LE(0), Buffer.byteLength('{"hi":"こんにちは"}'), 'bytes, not letters');
  const piecemeal = new Messages();
  const got: unknown[] = [];
  for (const byte of Buffer.concat([one, frame([1, 2])])) got.push(...piecemeal.push(Buffer.of(byte)));
  assert.deepEqual(got, [{ hi: 'こんにちは' }, [1, 2]]);
  assert.deepEqual(new Messages().push(Buffer.concat([frame(1), frame('two'), frame(null)])), [1, 'two', null]);
  assert.deepEqual(new Messages().push(frame(undefined)), [null], 'nothing is sent as null');
  const long = Buffer.alloc(4);
  long.writeUInt32LE(LIMITS.fromHost + 1);
  assert.throws(() => new Messages().push(long), { message: WORDS.broken });
  assert.throws(() => new Messages().push(Buffer.concat([Buffer.from([2, 0, 0, 0]), Buffer.from('{x')])), { message: WORDS.broken });
});

test('a host’s manifest: of the name asked for, on standard input and output, with the program’s whole path', () => {
  const good = { name: HOST, type: 'stdio', path: '/opt/probe', allowed_origins: ['chrome-extension://a/', 7] };
  assert.deepEqual(readHost(good, HOST, '/x'), { program: '/opt/probe', allowed: ['chrome-extension://a/'] });
  for (const bad of [null, 'x', { ...good, name: 'another' }, { ...good, type: 'socket' }, { ...good, path: 7 }, { ...good, allowed_origins: '*' }]) assert.equal(readHost(bad, HOST, '/x'), null, JSON.stringify(bad));
  if (process.platform !== 'win32') assert.equal(readHost({ ...good, path: 'probe' }, HOST, '/x'), null);
});

test('one message, one answer, and the program is let go', async () => {
  for (const [message, answer] of [
    [{ hi: 1 }, { echo: { hi: 1 } }],
    [{ hi: 'こんにちは、世界' }, { echo: { hi: 'こんにちは、世界' } }],
    [{ inParts: true }, { inParts: 'whole' }],
    [{ long: 300_000 }, { long: 'x'.repeat(300_000) }],
    [{ twice: true }, { n: 1 }],
  ] as const)
    assert.deepEqual(await hosts.once(ID, HOST, message), answer);
  await until(() => running().length === 0);
  assert.match(lines()[0]!, new RegExp(`^start \\d+ chrome-extension://${ID}/ in `), 'it is told who asks');
});

test('what cannot be is said at once, in Chrome’s words', async () => {
  const fails = (name: string, message: unknown, words: string, id = ID): Promise<void> => assert.rejects(hosts.once(id, name, message), { message: words });
  await fails('dev.mozel.absent', {}, WORDS.notFound);
  register('dev.mozel.moved', { path: path.join(profile, 'gone') });
  await fails('dev.mozel.moved', {}, WORDS.notFound);
  await fails(HOST, {}, WORDS.forbidden, 'ponmlkjihgfedcbaponmlkjihgfedcba');
  writeFileSync(path.join(profile, 'plain.txt'), 'no program');
  register('dev.mozel.plain', { path: path.join(profile, 'plain.txt') });
  await fails('dev.mozel.plain', {}, WORDS.notStarted);
  await fails(HOST, { goes: true }, WORDS.exited);
  await fails(HOST, { garbage: true }, WORDS.broken);
});

test('a connection: every message both ways, in order, also those sent before the program was up', async () => {
  const page = new Page();
  const open = hosts.connect(page, ID, 'one', HOST);
  for (const n of [1, 2, 3]) page.says('one', { n });
  await open;
  page.says('one', { twice: true });
  page.says('one', { hi: 'あ' });
  page.says('one', { inParts: true });
  await until(() => page.answers('one').length === 7);
  assert.deepEqual(page.answers('one'), [{ echo: { n: 1 } }, { echo: { n: 2 } }, { echo: { n: 3 } }, { n: 1 }, { n: 2 }, { echo: { hi: 'あ' } }, { inParts: 'whole' }]);
  assert.equal(page.held, 1, 'the extension’s worker is kept while it is open');
  hosts.disconnect(ID, 'two');
  assert.equal(page.why('one'), undefined, 'only its own connection');
  hosts.disconnect(ID, 'one');
  assert.equal(page.why('one'), null, 'this side ended it');
  assert.equal(page.held, 0);
  page.says('one', { late: true });
  await until(() => running().length === 0);
});

test('a connection ends with the program, or with the page that opened it', async () => {
  const page = new Page();
  await hosts.connect(page, ID, 'goes', HOST);
  page.says('goes', { goes: true });
  await until(() => page.why('goes') !== undefined);
  assert.equal(page.why('goes'), WORDS.exited);
  await hosts.connect(page, ID, 'absent', 'dev.mozel.absent');
  assert.equal(page.why('absent'), WORDS.notFound);
  await hosts.connect(page, ID, 'left', HOST);
  await up(page, 'left');
  page.leave();
  await until(() => running().length === 0);
  // One that does not go when its input ends is ended, two seconds later.
  await hosts.connect(page, ID, 'stays', HOST);
  page.says('stays', { stays: true });
  page.says('stays', { n: 1 });
  await until(() => page.answers('stays').length === 1);
  hosts.disconnect(ID, 'stays');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(running().length, 1);
  await until(() => running().length === 0);
});

test('Mozel quits: the programs go with it', async () => {
  const page = new Page();
  await hosts.connect(page, ID, 'quit', HOST);
  page.says('quit', { stays: true });
  await up(page, 'quit');
  // One let go a moment before, which stays when its input ends: it is not left behind either.
  await hosts.connect(page, ID, 'let-go', HOST);
  page.says('let-go', { stays: true });
  await up(page, 'let-go');
  hosts.disconnect(ID, 'let-go');
  assert.equal(running().length, 2);
  hosts.stop();
  await until(() => page.why('quit') !== undefined && running().length === 0, 1_500);
  assert.equal(page.why('quit'), WORDS.exited);
});
