// A project's own variables (shared/project-env.ts, main/project-env.ts): which lines count, which
// values a password manager keeps, which project a folder is in, and a value read once for a race of agents.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProjectEnvs } from '../src/main/project-env.ts';
import { projectEnvFrom, projectEnvOf, projectVariables, vaultOf } from '../src/shared/project-env.ts';
import type { VaultAsk } from '../src/shared/vaults.ts';

test('a value names a password manager by its reference or a prefix, and is its own otherwise', () => {
  assert.deepEqual(vaultOf('op://Private/GitHub/token'), { vault: 'op', reference: 'op://Private/GitHub/token', extra: null, password: null });
  assert.equal(vaultOf('pass://Work/API/key')?.vault, 'pass');
  assert.equal(vaultOf('dl://api-key/password')?.vault, 'dl');
  assert.deepEqual(vaultOf('keychain:github-token'), { vault: 'keychain', reference: 'github-token', extra: null, password: null });
  assert.equal(vaultOf('bw:Stripe test key')?.reference, 'Stripe test key');
  assert.equal(vaultOf('lpass:Database')?.vault, 'lpass');
  for (const own of ['hello', 'postgres://localhost/dev', 'keychain:', 'https://example.com', 'kp:Group/Entry']) assert.equal(vaultOf(own), null, own);
});

test('the lines give a shell variable’s names only, none of Mozel’s own, the last of a name kept', () => {
  const variables = projectVariables(['A=1', 'not a line', 'MOZEL_TASK_ID=x', 'B=keychain:b', 'A=2', ' C = 3']);
  assert.deepEqual(
    variables.map((variable) => [variable.name, variable.value, variable.from?.vault ?? null]),
    [
      ['B', null, 'keychain'],
      ['A', '2', null],
    ],
  );
});

test('a folder takes the variables of the deepest project it lies in, never a sibling’s that starts alike', () => {
  const kept = [
    { root: '/w/atlas', env: ['WHO=atlas'] },
    { root: '/w/atlas/packages/api', env: ['WHO=api'] },
  ];
  assert.deepEqual(projectEnvOf(kept, '/w/atlas'), ['WHO=atlas']);
  assert.deepEqual(projectEnvOf(kept, '/w/atlas/src'), ['WHO=atlas']);
  assert.deepEqual(projectEnvOf(kept, '/w/atlas/packages/api/src'), ['WHO=api']);
  assert.deepEqual(projectEnvOf(kept, '/w/atlas2'), []);
  assert.deepEqual(
    projectEnvFrom([{ root: 'relative', env: ['A=1'] }, { root: '/w/a', env: ['A=1', 'MOZEL_X=1'] }, { root: '/w/b', env: ['nothing'] }, { root: '/w/a', env: ['A=2'] }, 'junk']),
    [{ root: '/w/a', env: ['A=2'] }],
  );
});

test('a value is read once for agents started together, again after five minutes, and what failed is said and asked again', async () => {
  let now = 1_000;
  const asked: string[] = [];
  const envs = new ProjectEnvs({
    kept: () => [{ root: '/w/atlas', env: ['PLAIN=yes', 'TOKEN=keychain:token', 'GONE=op://Private/Gone/field'] }],
    now: () => now,
    read: (ask: VaultAsk) => {
      asked.push(ask.reference);
      return Promise.resolve(ask.vault === 'keychain' ? { ok: true as const, value: 's3cret' } : { ok: false as const, message: 'That item is not there.' });
    },
  });
  const [first, second] = await Promise.all([envs.of('/w/atlas'), envs.of('/w/atlas/src')]);
  assert.deepEqual(first.env, { PLAIN: 'yes', TOKEN: 's3cret' });
  assert.deepEqual(second.env, first.env);
  assert.deepEqual(first.problems, ['GONE (1Password): That item is not there']);
  assert.deepEqual(asked.sort(), ['op://Private/Gone/field', 'token']);
  await envs.of('/w/atlas');
  assert.equal(asked.filter((one) => one === 'token').length, 1, 'kept within five minutes');
  assert.equal(asked.filter((one) => one.startsWith('op://')).length, 2, 'a failure is asked again');
  now += 5 * 60_000 + 1;
  await envs.of('/w/atlas');
  assert.equal(asked.filter((one) => one === 'token').length, 2, 'read again after five minutes');
  assert.deepEqual((await envs.of('/elsewhere')).env, {});
});
