import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ScopeError, resolveInsideRoot } from '../src/main/scope.ts';

const fs = { realpath };

async function makeRoot(): Promise<{ root: string; outside: string }> {
  const base = await mkdtemp(path.join(os.tmpdir(), 'mozel-scope-'));
  const root = path.join(base, 'root');
  const outside = path.join(base, 'outside');
  await mkdir(path.join(root, 'src'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(root, 'src', 'a.ts'), 'a');
  await writeFile(path.join(outside, 'secret.txt'), 's');
  await symlink(path.join(outside, 'secret.txt'), path.join(root, 'link-to-secret'));
  await symlink(outside, path.join(root, 'link-to-dir'));
  return { root, outside };
}

test('resolves normal relative paths under the root', async () => {
  const { root } = await makeRoot();
  assert.equal(await resolveInsideRoot(root, 'src/a.ts', fs), path.join(root, 'src', 'a.ts'));
  assert.equal(await resolveInsideRoot(root, '/src//a.ts', fs), path.join(root, 'src', 'a.ts'));
  assert.equal(await resolveInsideRoot(root, '', fs), root);
  assert.equal(await resolveInsideRoot(root, './src/./a.ts', fs), path.join(root, 'src', 'a.ts'));
});

test('rejects traversal, NUL bytes, and absolute escapes', async () => {
  const { root } = await makeRoot();
  await assert.rejects(resolveInsideRoot(root, '../outside/secret.txt', fs), ScopeError);
  await assert.rejects(resolveInsideRoot(root, 'src/../../outside/secret.txt', fs), ScopeError);
  await assert.rejects(resolveInsideRoot(root, 'src/a\0.ts', fs), ScopeError);
  await assert.rejects(resolveInsideRoot('relative/root', 'x', fs), ScopeError);
});

test('rejects symlinks that resolve outside the root (files and directories)', async () => {
  const { root } = await makeRoot();
  await assert.rejects(resolveInsideRoot(root, 'link-to-secret', fs), /outside the root/);
  await assert.rejects(resolveInsideRoot(root, 'link-to-dir/secret.txt', fs), /outside the root/);
  await assert.rejects(resolveInsideRoot(root, 'link-to-dir/new.txt', fs, { allowMissing: true }), /outside the root/);
});

test('missing files are allowed only with allowMissing and an existing parent inside the root', async () => {
  const { root } = await makeRoot();
  await assert.rejects(resolveInsideRoot(root, 'src/new.ts', fs), /does not exist/);
  assert.equal(await resolveInsideRoot(root, 'src/new.ts', fs, { allowMissing: true }), path.join(root, 'src', 'new.ts'));
  await assert.rejects(resolveInsideRoot(root, 'nope/new.ts', fs, { allowMissing: true }), /parent directory/);
});
