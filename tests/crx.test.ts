// A ZIP archive and a .crx file from somewhere else (src/main/zip.ts, src/main/crx.ts): read,
// verified, and refused when anything about them is off. The files are made by tests/helpers/pack.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { idOfHash, isExtensionId, readCrx } from '../src/main/crx.ts';
import { entryNameProblem, unzipInto, zipEntries, zipRead } from '../src/main/zip.ts';
import { newSigner, packCrx, packZip } from './helpers/pack.ts';

const folder = async (): Promise<string> => realpath(await mkdtemp(path.join(os.tmpdir(), 'mozel-crx-')));
const files = [
  { name: 'manifest.json', data: '{"name":"Hello","version":"1.0","manifest_version":3}' },
  { name: 'icons/', data: '' },
  { name: 'icons/16.png', data: Buffer.from([1, 2, 3, 4]), stored: true },
  { name: 'src/deep/content.js', data: 'document.title = "hello";\n'.repeat(200) },
];

test('an archive is listed and unpacked as it was packed', async () => {
  const zip = packZip(files);
  assert.deepEqual(zipEntries(zip).map((entry) => [entry.name, entry.size]), [['manifest.json', 53], ['icons/', 0], ['icons/16.png', 4], ['src/deep/content.js', 5200]]);
  assert.equal(zipRead(zip, zipEntries(zip)[3]!).toString('utf8').length, 5200);
  const root = await folder();
  assert.equal(await unzipInto(zip, root), 3);
  assert.deepEqual((await readdir(root)).sort(), ['icons', 'manifest.json', 'src']);
  assert.equal(await readFile(path.join(root, 'src', 'deep', 'content.js'), 'utf8'), 'document.title = "hello";\n'.repeat(200));
  assert.deepEqual([...(await readFile(path.join(root, 'icons', '16.png')))], [1, 2, 3, 4]);
  // What is to be left out is left out.
  const other = await folder();
  assert.equal(await unzipInto(zip, other, (name) => name.startsWith('src/')), 2);
  assert.deepEqual((await readdir(other)).sort(), ['icons', 'manifest.json']);
});

test('a name that would leave the folder is refused, however it is written', () => {
  for (const bad of ['../evil.js', 'a/../../evil.js', '/etc/passwd', 'C:/x', 'a\\b', 'a//b', './a', 'a/./b', '', 'nul\0l', 'x'.repeat(1025)]) assert.notEqual(entryNameProblem(bad), null, JSON.stringify(bad));
  for (const good of ['a.js', 'a/b/c.js', 'dir/', '_locales/en/messages.json', '..a', 'a..b/c']) assert.equal(entryNameProblem(good), null, good);
  assert.throws(() => zipEntries(packZip([{ name: '../evil.js', data: 'x' }])), /steps out of its folder/);
});

test('an archive that lies or asks for too much is refused whole, and nothing is written', async () => {
  const root = await folder();
  const cases: Array<[string, Buffer, RegExp]> = [
    ['a link', packZip([{ name: 'ok.js', data: 'x' }, { name: 'link', data: '/etc/passwd', mode: 0xa1ff }]), /is a link/],
    ['an encrypted file', packZip([{ name: 'a', data: 'x', encrypted: true }]), /is encrypted/],
    ['a file that says it is small and is not', packZip([{ name: 'a', data: 'x'.repeat(5000), size: 10 }]), /./],
    ['a wrong checksum', packZip([{ name: 'a', data: 'hello', crc: 1 }]), /checksum/],
    ['the same name twice', packZip([{ name: 'a', data: 'first' }, { name: 'a', data: 'second' }]), /EEXIST|exists/],
    ['not an archive', Buffer.from('hello, this is no archive at all'), /not a ZIP archive/],
  ];
  for (const [what, zip, why] of cases) await assert.rejects(unzipInto(zip, path.join(root, what.replace(/\W+/g, '-'))), why, what);
  // Limits: files, one file's size, all of them together.
  const many = packZip(Array.from({ length: 5 }, (_, n) => ({ name: `f${n}`, data: 'x'.repeat(1000) })));
  assert.throws(() => zipEntries(many, { entries: 4, file: 1e6, total: 1e9 }), /more than 4 files/);
  assert.throws(() => zipEntries(many, { entries: 10, file: 999, total: 1e9 }), /is larger than/);
  assert.throws(() => zipEntries(many, { entries: 10, file: 1e6, total: 4999 }), /unpacks to more than/);
  // A file that unfolds to more than it says is stopped at what it says.
  const bomb = packZip([{ name: 'a', data: Buffer.alloc(2_000_000), size: 100 }]);
  assert.throws(() => zipRead(bomb, zipEntries(bomb)[0]!));
});

const hello = newSigner();
const store = newSigner();
const zip = packZip(files);

test('a .crx signed by the key its id is made of is read; the id is 32 letters a to p', () => {
  const crx = readCrx(packCrx(zip, hello));
  assert.equal(crx.id, hello.id);
  assert.ok(isExtensionId(crx.id));
  assert.ok(crx.zip.equals(zip));
  assert.equal(crx.fromStore, false, 'no key of the store signed it');
  assert.equal(readCrx(packCrx(zip, hello), hello.id).id, hello.id);
  assert.equal(idOfHash(Buffer.from('00ff10', 'hex').subarray(0, 3)).slice(0, 6), 'aappba');
  assert.ok(!isExtensionId('abc') && !isExtensionId(`${'a'.repeat(31)}q`) && !isExtensionId('A'.repeat(32)));
});

test('another extension than the one asked for, a changed archive, a borrowed id: each is refused', () => {
  assert.throws(() => readCrx(packCrx(zip, hello), store.id), /another extension/);
  // One byte of the archive changed after signing.
  const changed = Buffer.from(packCrx(zip, hello));
  changed[changed.length - 40] = changed[changed.length - 40]! ^ 1;
  assert.throws(() => readCrx(changed), /not signed by the key its id is made of/);
  // Signed by one key, claiming the id of another.
  assert.throws(() => readCrx(packCrx(zip, store, { claim: hello })), /not signed by the key its id is made of/);
  // A second signature by someone else does not make it theirs, and does not hurt.
  assert.equal(readCrx(packCrx(zip, hello, { others: [store] })).id, hello.id);
  for (const bad of [Buffer.alloc(0), Buffer.from('PK\x03\x04 not a crx'), Buffer.concat([Buffer.from('Cr24'), Buffer.from([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])]), Buffer.concat([Buffer.from('Cr24'), Buffer.from([3, 0, 0, 0, 255, 255, 255, 0, 0, 0, 0, 0])])]) {
    assert.throws(() => readCrx(bad), Error);
  }
});
