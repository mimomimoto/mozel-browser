// Commands that print secrets by nature (shared/secret-commands.ts; decision 0009): told apart as Zeron tells them
// (its own cases, crates/proto/src/redact.rs, taken over whole), with the password managers Mozel reads and Mozel's own
// secret files; and their output, which a conversation neither draws nor keeps (shared/agent.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandPrintsSecrets, SECRET_OUTPUT_WITHHELD } from '../src/shared/secret-commands.ts';
import { newThread, reduceThread, threadFromRecord, withheldEvent, type AgentEvent, type AgentThread } from '../src/shared/agent.ts';

test('the commands Zeron withholds are told apart, and so are those it lets through', () => {
  for (const command of [
    'env',
    'env | sort',
    'printenv GITHUB_TOKEN',
    'sudo env -0',
    'export -p',
    'set',
    'cat .env',
    'cat ./config/.env.production',
    'head -n 5 ~/.aws/credentials',
    'cat server.pem',
    'cat ~/.ssh/id_ed25519',
    'echo $X | base64 -d',
    'base64 --decode secret.b64',
    'gpg -d vault.gpg',
    'security find-generic-password -s x -w',
    'pass show work/github',
    'op read op://vault/item/field',
    'aws configure get aws_secret_access_key',
    'gcloud auth print-access-token',
    'gh auth token',
    'cd /w && FOO=1 printenv',
    "/usr/bin/zsh -lc 'cat .env.local'",
    'bash -c "env"',
  ])
    assert.equal(commandPrintsSecrets(command), true, command);
  for (const command of [
    'cargo test',
    'env RUST_LOG=debug cargo test',
    '/usr/bin/env python3 x.py',
    'cat README.md',
    'set -euo pipefail; make',
    'export PATH=$PATH:/x && make',
    'base64 image.png',
    'git log --oneline 2>&1 | head',
    'pass',
    'aws s3 ls',
    "/usr/bin/zsh -lc 'ls -la'",
  ])
    assert.equal(commandPrintsSecrets(command), false, command);
});

test('the password managers a secret’s card reads, and the files Mozel keeps a secret in, are withheld too', () => {
  for (const command of ['bw get password "GitHub deploy"', 'bw unlock --raw', 'pass-cli item view pass://Work/Deploy/password', 'dcli read dl://deploy/password', 'keepassxc-cli show -s -a Password Vault.kdbx Work/Deploy', 'lpass show --password Deploy', 'cat "/Users/ana/Library/Application Support/Mozel/agent-secrets/abc/DEPLOY_TOKEN"', 'tail ~/x/agent-secrets/t1/KEY'])
    assert.equal(commandPrintsSecrets(command), true, command);
  for (const command of ['bw list folders', 'pass-cli vault list', 'keepassxc-cli ls Vault.kdbx', 'lpass ls', 'npm test -- agent-secrets'])
    assert.equal(commandPrintsSecrets(command), false, command);
});

/** A thread with one command under way. */
function running(command: string): AgentThread {
  let thread = newThread({ id: 't1', presetId: 'p', driver: 'claude', cwd: '/w', title: 'T', access: 'supervised', plan: false, model: null, effort: null }, 1);
  const events: AgentEvent[] = [
    { type: 'turn-started', turn: 'u1', at: 2, before: null },
    { type: 'tool', id: 'c1', name: 'Bash', tool: 'command', title: command, detail: command, path: null, parent: null, at: 3 },
  ];
  for (const event of events) thread = reduceThread(thread, event, 3);
  return thread;
}

test('what such a command printed is neither drawn nor kept: the event that leaves the engine carries none of it, and the entry says why', () => {
  const thread = running('printenv');
  const streamed: AgentEvent = { type: 'tool-output', id: 'c1', text: 'GITHUB_TOKEN=ghp_abc\n' };
  const out = withheldEvent(thread, streamed);
  assert.equal(JSON.stringify(out).includes('ghp_abc'), false);
  let after = reduceThread(thread, out, 4);
  const done: AgentEvent = { type: 'tool-done', id: 'c1', status: 'done', output: 'GITHUB_TOKEN=ghp_abc\n', diff: null, exitCode: 0, at: 5 };
  assert.equal(JSON.stringify(withheldEvent(after, done)).includes('ghp_abc'), false);
  after = reduceThread(after, withheldEvent(after, done), 5);
  const entry = after.entries.find((one) => one.id === 'c1');
  assert.equal(entry?.kind === 'tool' && entry.output, SECRET_OUTPUT_WITHHELD);
  // The reducer withholds by itself too (an event that came another way), and an ordinary command keeps its output.
  assert.equal(JSON.stringify(reduceThread(thread, streamed, 4)).includes('ghp_abc'), false);
  const plain = reduceThread(running('npm test'), { type: 'tool-output', id: 'c1', text: 'ok 12\n' }, 4);
  assert.equal(plain.entries.find((one) => one.id === 'c1')?.kind === 'tool' && (plain.entries.find((one) => one.id === 'c1') as { output: string }).output, 'ok 12\n');
  // Kept by an older build: read back without it.
  const kept = JSON.parse(JSON.stringify({ ...after, entries: after.entries.map((one) => (one.kind === 'tool' ? { ...one, output: 'AWS_SECRET=xyz' } : one)) })) as unknown;
  const read = threadFromRecord(kept, 9);
  assert.ok(read);
  assert.equal(JSON.stringify(read).includes('AWS_SECRET=xyz'), false);
  assert.deepEqual(read.entries.filter((one) => one.kind === 'tool').map((one) => (one as { output: string }).output), [SECRET_OUTPUT_WITHHELD]);
});
