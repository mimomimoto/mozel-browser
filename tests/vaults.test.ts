// A secret's card read from a password manager (main/vaults.ts, shared/vaults.ts; decision 0009): which managers are
// offered, how each program is asked (where the value is in its arguments, a password only on its input or in its
// environment), and what is said when it cannot read. The programs are stand-ins answering as their documentation
// says; none of the real ones has been run here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vaults, type VaultsDeps } from '../src/main/vaults.ts';
import { OnePassword } from '../src/main/one-password.ts';
import { VAULTS, vaultAskProblem, vaultCall, vaultSaid, vaultValue, type VaultAsk } from '../src/shared/vaults.ts';

const env = () => Promise.resolve({ PATH: '/usr/bin' } as Record<string, string>);
const ask = (vault: VaultAsk['vault'], reference: string, extra: string | null = null, password: string | null = null): VaultAsk => ({ vault, reference, extra, password });

test('each manager is asked in its own way: where the value is in the arguments, a password never there', () => {
  assert.deepEqual(vaultCall(ask('bw', 'GitHub deploy'), '/Users/ana'), { args: ['get', 'password', 'GitHub deploy', '--nointeraction'], input: null });
  assert.deepEqual(vaultCall(ask('pass', 'pass://Work/Deploy/password'), '/Users/ana'), { args: ['item', 'view', 'pass://Work/Deploy/password'], input: null });
  assert.deepEqual(vaultCall(ask('dl', 'dl://deploy/password'), '/Users/ana'), { args: ['read', 'dl://deploy/password'], input: null });
  assert.deepEqual(vaultCall(ask('kp', 'Work/Deploy', '~/Vault.kdbx', 's3cret pass'), '/Users/ana'), { args: ['show', '-q', '-s', '-a', 'Password', '/Users/ana/Vault.kdbx', 'Work/Deploy'], input: 's3cret pass\n' });
  assert.deepEqual(vaultCall(ask('lpass', 'Deploy'), '/Users/ana'), { args: ['show', '--password', 'Deploy'], input: null });
  assert.deepEqual(vaultCall(ask('keychain', 'deploy.example.com', 'ana'), '/Users/ana'), { args: ['find-generic-password', '-s', 'deploy.example.com', '-a', 'ana', '-w'], input: null });
  assert.deepEqual(vaultCall(ask('keychain', 'deploy.example.com'), '/Users/ana').args, ['find-generic-password', '-s', 'deploy.example.com', '-w']);
  // A password is in no call's arguments.
  for (const spec of VAULTS) assert.equal(vaultCall(ask(spec.id, 'x', spec.id === 'kp' ? '/a.kdbx' : null, 'pw-NEVER-in-args'), '/h').args.join(' ').includes('pw-NEVER-in-args'), false, spec.id);
  assert.equal(vaultValue('hunter2\n'), 'hunter2');
  assert.equal(vaultValue('  two lines\nkept\n'), '  two lines\nkept');
});

test('what the card sends is held to each manager’s form before any program is run', () => {
  assert.equal(vaultAskProblem(ask('op', 'op://Work/Deploy/token')), null);
  assert.match(vaultAskProblem(ask('op', 'https://example.com'))!, /reads like “op:\/\/vault\/item\/field”/);
  assert.match(vaultAskProblem(ask('bw', '--session=x'))!, /reads like/);
  assert.match(vaultAskProblem(ask('kp', 'Work/Deploy', null, 'pw'))!, /database file is needed/);
  assert.match(vaultAskProblem(ask('kp', 'Work/Deploy', '/Users/ana/notes.txt', 'pw'))!, /reads like “The database file \(\.kdbx\)”/);
  assert.match(vaultAskProblem(ask('kp', 'Work/Deploy', '/Users/ana/Vault.kdbx'))!, /password is needed/);
  assert.match(vaultAskProblem(ask('lpass', 'Deploy', null, 'pw'))!, /is not given a password here/);
  assert.match(vaultAskProblem(ask('pass', 'pass://W/I/f', 'more'))!, /Only the reference/);
  assert.equal(vaultAskProblem(ask('keychain', 'deploy.example.com')), null);
});

test('a manager’s refusal is said in words for the card', () => {
  assert.equal(vaultSaid('bw', 'Vault is locked.'), 'Bitwarden is locked: give its master password here (used once, not kept)');
  assert.equal(vaultSaid('bw', 'You are not logged in.'), 'Bitwarden is signed out: sign in with bw login in a terminal');
  assert.equal(vaultSaid('lpass', 'Error: Could not find decryption key. Perhaps you need to login with `lpass login`.'), 'LastPass is signed out: sign in with lpass login in a terminal');
  assert.equal(vaultSaid('kp', 'Error while reading the database: Invalid credentials were provided, please try again.'), 'KeePassXC did not open the database with that password');
  assert.equal(vaultSaid('keychain', 'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.'), 'The Keychain has no such password');
  assert.equal(vaultSaid('dl', 'line one\nNo matching item'), 'No matching item');
});

/** The managers' programs as stand-ins: what each was asked, and an answer by program. */
function rig(found: string[], answer: (program: string, args: string[], input: string | null, env: Record<string, string>) => { code?: number; stdout?: string; stderr?: string }) {
  const calls: Array<{ program: string; args: string[]; input: string | null; env: Record<string, string> }> = [];
  const deps: VaultsDeps = {
    program: (name) => Promise.resolve(found.includes(name) ? `/opt/${name}` : null),
    environment: env,
    onePassword: new OnePassword({ program: () => Promise.resolve(found.includes('op') ? '/opt/op' : null), environment: env }),
    platform: 'darwin',
    home: '/Users/ana',
    run: (program, args, options) => {
      calls.push({ program, args, input: options.input, env: options.env });
      const said = answer(program, args, options.input, options.env);
      return Promise.resolve({ code: said.code ?? 0, stdout: said.stdout ?? '', stderr: said.stderr ?? '' });
    },
  };
  return { vaults: new Vaults(deps), calls };
}

test('the card offers the managers found here, in its order; the Keychain only on macOS', async () => {
  const { vaults } = rig(['keepassxc-cli', 'bw', 'security'], () => ({}));
  assert.deepEqual(await vaults.available(), ['bw', 'kp', 'keychain']);
  const elsewhere = new Vaults({ program: () => Promise.resolve('/opt/x'), environment: env, onePassword: new OnePassword({ program: () => Promise.resolve(null), environment: env }), platform: 'linux' });
  assert.deepEqual(await elsewhere.available(), ['bw', 'pass', 'dl', 'kp', 'lpass']);
});

test('KeePassXC gets its database’s password on its input; Bitwarden its master password in its environment, for one session', async () => {
  const { vaults, calls } = rig(['keepassxc-cli', 'bw'], (program, args, _input, environment) => {
    if (program.endsWith('keepassxc-cli')) return { stdout: 'kp-value-7\n' };
    if (args[0] === 'unlock') return environment['MOZEL_VAULT_PASSWORD'] === 'master pw' ? { stdout: 'SESSION-KEY==' } : { code: 1, stderr: 'Invalid master password.' };
    return environment['BW_SESSION'] === 'SESSION-KEY==' ? { stdout: 'bw-value-9' } : { code: 1, stderr: 'Vault is locked.' };
  });
  assert.deepEqual(await vaults.read(ask('kp', 'Work/Deploy', '~/Vault.kdbx', 'db pass')), { ok: true, value: 'kp-value-7' });
  assert.equal(calls[0]!.input, 'db pass\n');
  assert.deepEqual(await vaults.read(ask('bw', 'GitHub deploy')), { ok: false, message: 'Bitwarden is locked: give its master password here (used once, not kept)' });
  assert.deepEqual(await vaults.read(ask('bw', 'GitHub deploy', null, 'wrong')), { ok: false, message: 'Bitwarden did not open with that master password' });
  calls.length = 0;
  assert.deepEqual(await vaults.read(ask('bw', 'GitHub deploy', null, 'master pw')), { ok: true, value: 'bw-value-9' });
  assert.deepEqual(calls.map((call) => call.args[0]), ['unlock', 'get']);
  assert.equal(calls[1]!.env['MOZEL_VAULT_PASSWORD'], undefined, 'the password goes to the unlock only');
  assert.ok(calls.every((call) => !call.args.join(' ').includes('master pw')));
});

test('a program not there, a value that is nothing or too long, and LastPass kept from its own window, are each said', async () => {
  const { vaults, calls } = rig(['lpass', 'security'], (program) => (program.endsWith('lpass') ? { stdout: 'x'.repeat(10_001) } : { stdout: '\n' }));
  assert.deepEqual(await vaults.read(ask('dl', 'dl://deploy/password')), { ok: false, message: 'Dashlane’s program (dcli) is not on this Mac.' });
  assert.deepEqual(await vaults.read(ask('lpass', 'Deploy')), { ok: false, message: 'That value is longer than a secret Mozel keeps.' });
  assert.equal(calls[0]!.env['LPASS_DISABLE_PINENTRY'], '1');
  assert.deepEqual(await vaults.read(ask('keychain', 'deploy.example.com')), { ok: false, message: 'That holds nothing.' });
});
