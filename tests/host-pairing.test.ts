// Pairing a host: whatever the user can copy from T3 Code or Orca is read, and what is not is refused in words that say
// what was pasted and what to copy instead; T3 Code is paired on one press through its own `t3` command (a stand-in
// script here). The refusals' words are those the real program run printed.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readPairingPaste } from '../src/shared/t3-wire.ts';
import { readAccessPaste } from '../src/shared/orca-wire.ts';
import { codeFromPairingCreate, T3Link } from '../src/main/t3/link.ts';
import { CredentialStore } from '../src/main/t3/auth.ts';
import { startFakeT3 } from '../e2e/fixtures/t3-fake.mjs';
import { startFakeOrca } from '../e2e/fixtures/orca-fake.mjs';

// A made-up one-time value of a pairing code's length (not a credential).
const CODE = ['a1B2c3', 'D4e5F6'].join('');
const THIS_MAC = new Set(['127.0.0.1', 'localhost', '::1', '192.168.1.4', 'studio.local']);

// ----- T3 Code: what can be copied from Settings › Sharing & access -------------------------------------

test('T3: the bare code from Copy code or Copy code only is taken; the address is left to T3’s own record', () => {
  assert.deepEqual(readPairingPaste(CODE), { ok: true, token: CODE, origin: null, from: 'code' });
  assert.deepEqual(readPairingPaste(`  ${CODE}\n`), { ok: true, token: CODE, origin: null, from: 'code' });
  assert.deepEqual(readPairingPaste(`token=${CODE}`), { ok: true, token: CODE, origin: null, from: 'code' });
  assert.deepEqual(readPairingPaste(`“${CODE}”`), { ok: true, token: CODE, origin: null, from: 'code' });
});

test('T3: every link T3 lets the user copy gives its code: loopback, this Mac’s network address, the hosted app’s, the app link', () => {
  assert.deepEqual(readPairingPaste(`http://127.0.0.1:3773/pair#token=${CODE}`), { ok: true, token: CODE, origin: 'http://127.0.0.1:3773', from: 'link' });
  // Shared on the network, T3 puts this Mac's LAN address in the link it copies (selectPairingEndpoint prefers it).
  assert.deepEqual(readPairingPaste(`http://192.168.1.4:3773/pair#token=${CODE}`, THIS_MAC), { ok: true, token: CODE, origin: null, from: 'link' });
  assert.deepEqual(readPairingPaste(`https://app.t3.codes/pair?host=${encodeURIComponent('http://127.0.0.1:3773')}#token=${CODE}`), { ok: true, token: CODE, origin: 'http://127.0.0.1:3773', from: 'link' });
  assert.deepEqual(readPairingPaste(`https://app.t3.codes/pair?host=${encodeURIComponent('http://studio.local:3773')}#token=${CODE}`, THIS_MAC), { ok: true, token: CODE, origin: null, from: 'link' });
  assert.deepEqual(readPairingPaste(`t3code://pair?pairingUrl=${encodeURIComponent(`http://localhost:3774/pair#token=${CODE}`)}`), { ok: true, token: CODE, origin: 'http://localhost:3774', from: 'link' });
  assert.deepEqual(readPairingPaste(`http://127.0.0.1:3773/pair?token=${CODE}`), { ok: true, token: CODE, origin: 'http://127.0.0.1:3773', from: 'link' });
});

test('T3: what is not a code of T3 Code on this Mac is refused, saying what was pasted and what to copy', () => {
  const why = (text: string, thisMac?: ReadonlySet<string>): string => {
    const paste = readPairingPaste(text, thisMac);
    assert.equal(paste.ok, false, text);
    return paste.ok ? '' : paste.why;
  };
  const copy = /In T3 Code, press Copy code \(behind Share, it is Copy code only\) and paste that/;
  assert.match(why(''), /^Paste the pairing code or link from T3 Code/);
  assert.match(why('a1B2'), /not a pairing code of T3 Code \(it is too short\)/);
  assert.match(why('a1B2 c3D4 e5F6'), /neither a pairing code nor a link/);
  assert.match(why(`http://192.168.1.9:3773/pair#token=${CODE}`, THIS_MAC), /for T3 Code at 192\.168\.1\.9:3773, not on this Mac/);
  assert.match(why(`https://machine.tailnet.ts.net/pair#token=${CODE}`), /not on this Mac/);
  assert.match(why('http://127.0.0.1:3773/settings/access'), /an address, not a pairing link/);
  assert.match(why('http://127.0.0.1:3773/pair'), /holds no pairing code/);
  assert.match(why('http://127.0.0.1:3773/pair#token=short'), /not one of T3 Code’s \(it is too short\)/);
  assert.match(why('orca://pair?code=abc'), /access link of Orca’s: paste it into Orca’s block/);
  assert.match(why('t3code://pair'), /holds no pairing code/);
  for (const text of ['', 'a1B2', `http://192.168.1.9:3773/pair#token=${CODE}`]) assert.match(why(text, THIS_MAC), copy);
});

test('T3: what `t3 auth pairing create --json` prints gives its code, log lines before it or not', () => {
  const printed = JSON.stringify({ id: 'pl_1', credential: CODE, label: 'Mozel', scopes: ['orchestration:read'], expiresAt: '2026-11-26T03:00:00.000Z' }, null, 2);
  assert.equal(codeFromPairingCreate(`${printed}\n`), CODE);
  assert.equal(codeFromPairingCreate(`[warn] something\n${printed}\n`), CODE);
  assert.equal(codeFromPairingCreate('{"credential":"x"}'), null);
  assert.equal(codeFromPairingCreate('no json at all'), null);
});

// ----- T3 Code: the link itself, against the stand-in server -----------------------------------------------

async function t3World(): Promise<{ link: T3Link; fake: Awaited<ReturnType<typeof startFakeT3>>; home: string; close: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-pairing-'));
  const home = path.join(dir, 'home');
  const fake = await startFakeT3({ home, delayMs: 2 });
  const link = new T3Link({
    home: () => home,
    credentials: new CredentialStore(path.join(dir, 't3-link.json'), { available: () => true, seal: (plain) => Buffer.from(plain).toString('base64'), open: (sealed) => Buffer.from(sealed, 'base64').toString('utf8') }),
    fetch: (url, init) => fetch(url, init),
    socket: (url) => new WebSocket(url),
    label: 'Mozel test',
    version: '0.0.0',
    stateChanged: () => undefined,
    listChanged: () => undefined,
    event: () => undefined,
    retryMs: 50,
    thisMac: () => THIS_MAC,
  });
  link.setEnabled(true);
  await until(() => link.state().kind === 'needs-pairing');
  return {
    link,
    fake,
    home,
    close: async () => {
      link.shutdown();
      await fake.stop();
    },
  };
}

async function until(what: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const codeOf = (link: string): string => new URLSearchParams(new URL(link).hash.slice(1)).get('token') ?? '';

test('T3: the bare code alone pairs, with the server at the address of T3’s own record', async () => {
  const w = await t3World();
  try {
    await w.link.pairWith(codeOf(w.fake.pairingLink()));
    await until(() => w.link.state().kind === 'connected');
    assert.equal(w.link.state().origin, w.fake.origin);
  } finally {
    await w.close();
  }
});

test('T3: a link naming this Mac’s network address pairs through loopback; a used code is refused in words', async () => {
  const w = await t3World();
  try {
    const code = codeOf(w.fake.pairingLink());
    await w.link.pairWith(`http://192.168.1.4:${w.fake.port}/pair#token=${code}`);
    await until(() => w.link.state().kind === 'connected');
    assert.equal(w.link.state().origin, w.fake.origin, 'the address in T3’s record, not the one in the link');
    await w.link.forget();
    await assert.rejects(w.link.pairWith(code), /T3 Code did not take that code: each one works once, and it expires/);
  } finally {
    await w.close();
  }
});

test('T3: no record of a server, a bare code says T3 Code is not running', async () => {
  const w = await t3World();
  try {
    await w.fake.stop();
    writeFileSync(path.join(w.home, 'userdata', 'server-runtime.json'), '{}');
    await assert.rejects(w.link.pairWith(CODE), /T3 Code is not running on this Mac: open it, then press Pair again/);
  } finally {
    w.link.shutdown();
  }
});

/** A stand-in of T3's own `<home>/bin/t3`: it writes down its arguments and prints what `pairing create --json` would. */
function standInCommand(home: string, body: string): string {
  const bin = path.join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  const file = path.join(bin, 't3');
  const argsFile = path.join(home, 'args.txt');
  writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nprintf '%s\\n' "T3CODE_HOME=$T3CODE_HOME" >> '${argsFile}'\n${body}\n`);
  chmodSync(file, 0o755);
  return argsFile;
}

test('T3: one press pairs through T3’s own t3 command, asking it only for Mozel’s four scopes; nothing offered without the command', async () => {
  const w = await t3World();
  try {
    assert.equal(w.link.pairingWords().quick, null, 'no t3 command in T3’s home: no one-press pairing');
    const code = codeOf(w.fake.pairingLink());
    const argsFile = standInCommand(w.home, `printf '%s\\n' '[info] issuing' '{"id":"pl_1","credential":"${code}","scopes":[]}'`);
    assert.match(w.link.pairingWords().quick ?? '', /^Mozel asks T3 Code’s own t3 command for a one-time code/);
    await w.link.pairQuickly();
    await until(() => w.link.state().kind === 'connected');
    const args = readFileSync(argsFile, 'utf8').trim().split('\n');
    assert.deepEqual(args, ['auth', 'pairing', 'create', '--json', '--ttl', '5m', '--label', 'Mozel test', '--base-dir', w.home, '--scope', 'orchestration:read', '--scope', 'orchestration:operate', '--scope', 'source-control:write', '--scope', 'diagnostics:read', `T3CODE_HOME=${w.home}`]);
    assert.deepEqual(w.link.state().scopes, ['orchestration:read', 'orchestration:operate', 'source-control:write', 'diagnostics:read']);
  } finally {
    await w.close();
  }
});

test('T3: a t3 command that makes no code is said in T3’s own words, and nothing of its output', async () => {
  const w = await t3World();
  try {
    standInCommand(w.home, `printf '%s\\n' 'secret-looking-output-${CODE}'\nprintf '%s\\n' 'Error: the database is locked' >&2\nexit 1`);
    await assert.rejects(w.link.pairQuickly(), (error: Error) => {
      assert.equal(error.message, 'T3 Code’s t3 command made no code (Error: the database is locked): paste one from T3 Code below instead');
      assert.ok(!error.message.includes(CODE), 'the command’s output is never in the words');
      return true;
    });
    assert.equal(w.link.state().kind, 'needs-pairing');
  } finally {
    await w.close();
  }
});

// ----- Orca: what can be copied from Settings › Remote Orca Servers › Share this computer -----------------

test('Orca: the Access link and its bare code are taken; what is not is refused, saying what to copy instead', async () => {
  const fake = await startFakeOrca({ dataDir: await mkdtemp(path.join(os.tmpdir(), 'mozel-pairing-orca-')) });
  try {
    const link = fake.accessLink();
    const code = /[?&]code=([^&#]+)/.exec(link)?.[1] ?? '';
    assert.equal(readAccessPaste(link).ok, true);
    assert.equal(readAccessPaste(code).ok, true, 'the code alone');
    assert.equal(readAccessPaste(`orca://pair#${code}`).ok, true);
    const why = (text: string): string => {
      const paste = readAccessPaste(text);
      assert.equal(paste.ok, false, text);
      return paste.ok ? '' : paste.why;
    };
    const copy = /In Orca, under Share this computer, choose This computer, press Create link, then press the copy button beside Access link/;
    assert.match(why(''), /^Paste the access link from Orca/);
    assert.match(why('http://127.0.0.1:6768/web#k=1'), /a web address \(Orca’s Browser link, perhaps\), not the Access link/);
    assert.match(why(`http://127.0.0.1:3773/pair#token=${CODE}`), /pairing link of T3 Code’s: paste it into T3 Code’s block/);
    assert.match(why(CODE), /not an access link of Orca’s/);
    assert.match(why('orca://pair?code='), /holds no code/);
    assert.match(why(fake.accessLink('network', '192.168.1.20')), /made for another device \(it names 192\.168\.1\.20:\d+\).*for this computer/);
    for (const text of ['', CODE]) assert.match(why(text), copy);
  } finally {
    await fake.stop();
  }
});
