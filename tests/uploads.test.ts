// What an agent may give a lent tab's page (main/uploads.ts): only the conversation's own files, followed through
// links, nothing hidden, nothing named like a key, at most five, 25 MB each.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { UPLOAD_BYTES_MAX, uploadable } from '../src/main/uploads.ts';

function folders(): { project: string; attached: string; outside: string } {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-uploads-')));
  const project = path.join(base, 'project');
  const attached = path.join(base, 'files', 'thread');
  const outside = path.join(base, 'elsewhere');
  for (const dir of [project, path.join(project, 'docs'), path.join(project, '.git'), attached, outside]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(project, 'notes.txt'), 'notes\n');
  writeFileSync(path.join(project, 'docs', 'plan.md'), '# Plan\n');
  writeFileSync(path.join(project, '.git', 'config'), '[core]\n');
  writeFileSync(path.join(project, '.env'), 'KEY=1\n');
  writeFileSync(path.join(project, 'server.pem'), 'pem\n');
  writeFileSync(path.join(project, 'id_ed25519'), 'key\n');
  writeFileSync(path.join(attached, 'picture.png'), 'png');
  writeFileSync(path.join(outside, 'private.txt'), 'private\n');
  return { project, attached, outside };
}

test('the conversation’s own files and what the user attached are given, by a path in its folder or a whole one, each once', async () => {
  const { project, attached } = folders();
  const files = await uploadable(`notes.txt\n docs/plan.md \n${path.join(attached, 'picture.png')}\nnotes.txt`, [project, attached], project);
  assert.deepEqual(
    files.map((file) => [path.relative(path.dirname(project), file.path), file.bytes]),
    [
      ['project/notes.txt', 6],
      ['project/docs/plan.md', 7],
      ['files/thread/picture.png', 3],
    ],
  );
});

test('nothing outside its folders, also not through a link; nothing hidden; nothing named like a key; no folder', async () => {
  const { project, attached, outside } = folders();
  const refused = async (asked: string): Promise<string> => {
    try {
      await uploadable(asked, [project, attached], project);
      return 'given';
    } catch (error) {
      return (error as Error).message;
    }
  };
  assert.match(await refused(path.join(outside, 'private.txt')), /not in this conversation’s folder/);
  assert.match(await refused('../elsewhere/private.txt'), /not in this conversation’s folder/);
  symlinkSync(path.join(outside, 'private.txt'), path.join(project, 'looks-own.txt'));
  assert.match(await refused('looks-own.txt'), /not in this conversation’s folder/);
  assert.match(await refused('.git/config'), /hidden/);
  assert.match(await refused('.env'), /hidden/);
  assert.match(await refused('server.pem'), /named like a key or a secret/);
  assert.match(await refused('id_ed25519'), /named like a key or a secret/);
  assert.match(await refused('docs'), /is not a file/);
  assert.match(await refused('missing.txt'), /There is no file missing\.txt/);
  assert.match(await refused(''), /Name a file/);
  assert.match(await refused('a\nb\nc\nd\ne\nf'), /At most 5 files/);
  const big = path.join(project, 'big.bin');
  writeFileSync(big, '');
  truncateSync(big, UPLOAD_BYTES_MAX + 1);
  assert.match(await refused('big.bin'), /larger than 25 MB/);
});
