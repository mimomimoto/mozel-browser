// Extensions brought over from another browser that did not come from the Chrome Web Store: how the list offers them
// (src/main/browser-extensions.ts), the copy of an installed folder (src/main/extension-copy.ts), and adding, keeping and
// removing them (src/main/extensions.ts `bring`), against a browser profile of the test's own and a session that only
// notes what it was asked to load. Nothing is fetched: there is no store here at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Session } from 'electron';
import { broughtFrom, extensionQuestion } from '../src/shared/ask.ts';
import { invokeSchemas } from '../src/shared/ipc.ts';
import { findBrowserExtension, listBrowserExtensions } from '../src/main/browser-extensions.ts';
import { idOfHash } from '../src/main/crx.ts';
import { copyExtensionFolder } from '../src/main/extension-copy.ts';
import { ExtensionManager } from '../src/main/extensions.ts';
import { discPng, writeExtensions } from './helpers/browser-profiles.ts';
import { newSigner } from './helpers/pack.ts';

const root = (): string => realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-bring-')));
const COPIED = 'copied as installed there; Mozel won’t update it';
const ID = {
  store: 'aaaabbbbccccddddeeeeffffgggghhhh',
  selfHosted: 'bbbbccccddddeeeeffffgggghhhhiiii',
  policy: 'ccccddddeeeeffffgggghhhhiiiijjjj',
  unpacked: 'ddddeeeeffffgggghhhhiiiijjjjkkkk',
  unpackedGone: 'eeeeffffgggghhhhiiiijjjjkkkkllll',
  copyGone: 'ffffgggghhhhiiiijjjjkkkkllllmmmm',
  noKey: 'gggghhhhiiiijjjjkkkkllllmmmmnnnn',
  wrongKey: 'hhhhiiiijjjjkkkkllllmmmmnnnnoooo',
};

interface Fixture {
  dir: string;
  profile: string;
  /** The Edge Add-ons extension, whose manifest carries its key. */
  edge: { id: string; key: string };
  /** The unpacked folder the browser loaded. */
  unpacked: string;
}

/** A Microsoft Edge profile with one extension of each kind this file is about, and one from the Chrome Web Store. */
function edgeProfile(): Fixture {
  const dir = root();
  const profile = path.join(dir, 'Library', 'Application Support', 'Microsoft Edge', 'Default');
  mkdirSync(profile, { recursive: true });
  const signer = newSigner();
  const other = newSigner();
  const unpacked = path.join(dir, 'code', 'my-extension');
  writeExtensions(
    profile,
    [
      { id: ID.store, name: 'Reader Mode' },
      { id: signer.id, name: 'Edge Helper', updateUrl: 'https://edge.microsoft.com/extensionwebstorebase/v1/crx', fromStore: false, key: signer.key.toString('base64'), metadata: true },
      { id: ID.selfHosted, name: 'Team Tools', updateUrl: 'https://updates.example.com/crx/update.xml', fromStore: false },
      { id: ID.policy, name: 'Company Proxy', updateUrl: 'https://updates.example.com/crx/update.xml', fromStore: false, location: 7 },
      { id: ID.unpacked, name: 'My Extension', unpacked },
      { id: ID.unpackedGone, name: 'Old Experiment', unpacked: path.join(dir, 'code', 'deleted'), gone: true },
      { id: ID.copyGone, name: 'Half Removed', updateUrl: 'https://updates.example.com/crx/update.xml', fromStore: false, gone: true },
      { id: ID.noKey, name: 'Sideloaded', updateUrl: '', fromStore: false, location: 2 },
      { id: ID.wrongKey, name: 'Borrowed Key', updateUrl: '', fromStore: false, key: other.key.toString('base64') },
    ],
    discPng([90, 90, 90], 48),
  );
  return { dir, profile, edge: { id: signer.id, key: signer.key.toString('base64') }, unpacked };
}

interface World {
  manager: ExtensionManager;
  copies: string;
  file: string;
  loaded: string[];
  removed: string[];
  session: Session;
}

async function world(at = root(), loaded: string[] = []): Promise<World> {
  const removed: string[] = [];
  // The id Chromium would give each folder is not worked out here: the session names each load by its count.
  const session = {
    extensions: {
      loadExtension: (folder: string) => {
        loaded.push(folder);
        return Promise.resolve({ id: `loaded-${loaded.length}`, url: `chrome-extension://loaded-${loaded.length}/` });
      },
      removeExtension: (id: string) => removed.push(id),
    },
  } as unknown as Session;
  const copies = path.join(at, 'extensions-copied');
  const file = path.join(at, 'extensions.json');
  const manager = new ExtensionManager({ session, file, onChanged: () => undefined, copies });
  await manager.load();
  return { manager, copies, file, loaded, removed, session };
}

const edge = (fixture: Fixture) => ({ browser: 'Microsoft Edge', dir: fixture.profile });

test('listed: a copy from another store, its own address, a policy or another app, and an unpacked folder can each be added and say where they come from; what cannot come says why', async () => {
  const fixture = edgeProfile();
  const listed = await listBrowserExtensions(fixture.profile);
  assert.deepEqual(
    listed.map((one) => [one.name, one.way, one.from, one.why]),
    [
      ['Borrowed Key', null, null, 'Its manifest carries another extension’s key'],
      ['Company Proxy', 'copy', `Installed by policy · ${COPIED}`, null],
      ['Edge Helper', 'copy', `From Microsoft Edge Add-ons · ${COPIED}`, null],
      ['Half Removed', null, null, 'Its installed files were not found'],
      ['My Extension', 'folder', 'Unpacked folder · used from where it is', null],
      ['Old Experiment', null, null, 'Its unpacked folder is no longer there'],
      ['Reader Mode', 'store', null, null],
      ['Sideloaded', 'copy', `Installed by another app · ${COPIED}`, null],
      ['Team Tools', 'copy', `From updates.example.com · ${COPIED}`, null],
    ],
  );
  assert.ok(listed.filter((one) => one.way !== null && one.way !== 'store').every((one) => one.icon?.startsWith('data:image/png;base64,')), 'icons read from each folder');
});

test('a copy leaves out _metadata and keeps the manifest byte for byte, key and all: the id Chromium makes from it is the one it had', async () => {
  const fixture = edgeProfile();
  const source = await findBrowserExtension(edge(fixture), fixture.edge.id);
  assert.equal(source.way, 'copy');
  assert.equal(source.folder, path.join(fixture.profile, 'Extensions', fixture.edge.id, '1.0.0_0'));
  const target = path.join(fixture.dir, 'copy');
  const done = await copyExtensionFolder(source.folder, target, source.within);
  assert.deepEqual(readdirSync(target).sort(), ['icons', 'manifest.json'], 'no _metadata');
  assert.equal(done.files, 3);
  assert.equal(readFileSync(path.join(target, 'manifest.json'), 'utf8'), readFileSync(path.join(source.folder, 'manifest.json'), 'utf8'));
  const key = (JSON.parse(readFileSync(path.join(target, 'manifest.json'), 'utf8')) as { key: string }).key;
  assert.equal(idOfHash(crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest()), fixture.edge.id);
  // The source is untouched, _metadata and all.
  assert.ok(existsSync(path.join(source.folder, '_metadata', 'verified_contents.json')));
});

test('a symbolic link in the folder, the folder itself a link, a folder outside the profile, or a pipe refuses the whole copy, and nothing is left', async () => {
  const fixture = edgeProfile();
  const source = await findBrowserExtension(edge(fixture), fixture.edge.id);
  const secret = path.join(fixture.dir, 'secret.txt');
  writeFileSync(secret, 'not the extension’s');
  symlinkSync(secret, path.join(source.folder, 'icons', 'leak.png'));
  const target = path.join(fixture.dir, 'copy');
  await assert.rejects(copyExtensionFolder(source.folder, target, source.within), /^Error: It holds a symbolic link \(icons\/leak\.png\), which Mozel does not copy$/);
  assert.equal(existsSync(target), false);
  // A link to a folder inside it is refused as well: a copy holds plain files and folders only.
  const second = edgeProfile();
  const inner = await findBrowserExtension(edge(second), ID.selfHosted);
  symlinkSync(path.join(inner.folder, 'icons'), path.join(inner.folder, 'more'));
  await assert.rejects(copyExtensionFolder(inner.folder, path.join(second.dir, 'copy'), inner.within), /symbolic link \(more\)/);
  // The version folder itself a link (to a folder elsewhere): refused before anything is read.
  const third = edgeProfile();
  const linked = path.join(third.profile, 'Extensions', ID.noKey, '2.0.0_0');
  symlinkSync(path.join(third.dir, 'code', 'my-extension'), linked);
  await assert.rejects(copyExtensionFolder(linked, path.join(third.dir, 'copy'), third.profile), /^Error: Its folder is a symbolic link, which Mozel does not copy$/);
  // A folder outside the profile it is said to be in.
  await assert.rejects(copyExtensionFolder(path.join(third.dir, 'code', 'my-extension'), path.join(third.dir, 'copy2'), third.profile), /^Error: Its folder lies outside the browser’s profile$/);
  assert.equal(existsSync(path.join(third.dir, 'copy')) || existsSync(path.join(third.dir, 'copy2')), false);
  // A pipe is neither a file nor a folder: refused when looked at, never opened.
  const fourth = edgeProfile();
  const piped = await findBrowserExtension(edge(fourth), ID.policy);
  execFileSync('mkfifo', [path.join(piped.folder, 'pipe')]);
  await assert.rejects(copyExtensionFolder(piped.folder, path.join(fourth.dir, 'copy'), piped.within), /^Error: It holds pipe, which is not a plain file or folder$/);
  assert.equal(existsSync(path.join(fourth.dir, 'copy')), false);
});

test('a tree beyond the limits is refused with a sentence: too many files, too many bytes, folders too deep', async () => {
  const dir = root();
  const source = path.join(dir, 'ext');
  mkdirSync(path.join(source, 'a', 'b', 'c'), { recursive: true });
  writeFileSync(path.join(source, 'manifest.json'), '{}');
  writeFileSync(path.join(source, 'a', 'one.js'), 'x'.repeat(600));
  writeFileSync(path.join(source, 'a', 'b', 'c', 'deep.js'), 'x'.repeat(600));
  const limits = { files: 10, bytes: 10_000, depth: 10 };
  await assert.rejects(copyExtensionFolder(source, path.join(dir, 't1'), dir, { ...limits, files: 2 }), /^Error: It has more than 2 files, more than Mozel copies$/);
  await assert.rejects(copyExtensionFolder(source, path.join(dir, 't2'), dir, { ...limits, bytes: 1024 }), /^Error: It is larger than 1 KB, more than Mozel copies$/);
  await assert.rejects(copyExtensionFolder(source, path.join(dir, 't3'), dir, { ...limits, depth: 3 }), /^Error: Its folders are nested more than 3 deep, more than Mozel copies$/);
  for (const name of ['t1', 't2', 't3']) assert.equal(existsSync(path.join(dir, name)), false, `${name} not made`);
  // Within the limits (a/b/c/deep.js is 4 deep) it comes whole.
  assert.deepEqual(await copyExtensionFolder(source, path.join(dir, 't4'), dir, { ...limits, depth: 4 }), { files: 3, bytes: 1202 });
});

test('copied: it is asked about first, loaded from Mozel’s copy, never given a store id, and comes back after a restart', async () => {
  const fixture = edgeProfile();
  const at = root();
  const w = await world(at);
  const asked: Array<[string, boolean]> = [];
  const source = await findBrowserExtension(edge(fixture), fixture.edge.id);
  const { added, summary } = await w.manager.bring(source, (found, newId) => {
    asked.push([found.name, newId]);
    // Nothing of it is loaded while the question is up.
    assert.deepEqual(w.loaded, []);
    return Promise.resolve(true);
  });
  assert.equal(added, true);
  assert.deepEqual(asked, [['Edge Helper', false]]);
  assert.equal(summary.version, '1.0.0');
  const folder = path.join(w.copies, fixture.edge.id, '1.0.0');
  assert.deepEqual(w.loaded, [folder]);
  assert.deepEqual(readdirSync(path.join(w.copies, fixture.edge.id)), ['1.0.0'], 'the staged copy was moved into its version’s folder');
  const listed = w.manager.list();
  assert.deepEqual(
    listed.map((one) => [one.name, one.path, one.storeId, one.brought]),
    [['Edge Helper', folder, null, { browser: 'Microsoft Edge', id: fixture.edge.id, copied: true }]],
  );
  assert.deepEqual(w.manager.storeIds(), [], 'not the store’s: never in the daily question');
  assert.equal(await w.manager.update(), 0);
  // A second time: refused, nothing more is copied; nor can the store's flow add another under its id.
  await assert.rejects(w.manager.bring(source, () => Promise.resolve(true)), /^Error: That extension is already added$/);
  const withStore = new ExtensionManager({ session: w.session, file: w.file, onChanged: () => undefined, copies: w.copies, store: { dir: path.join(at, 'extensions-store'), chrome: '140.0.0.0', fetch: () => Promise.reject(new Error('nothing is fetched here')) } });
  await withStore.load();
  await assert.rejects(withStore.stage(fixture.edge.id), /^Error: That extension is already added$/);
  // A restart: loaded again from the copy, which the sweep keeps.
  const loaded: string[] = [];
  const again = await world(at, loaded);
  assert.deepEqual(loaded, [folder]);
  assert.deepEqual(again.manager.list().map((one) => one.brought), [{ browser: 'Microsoft Edge', id: fixture.edge.id, copied: true }]);
  assert.ok(existsSync(path.join(folder, 'manifest.json')));
  // Removed: Mozel's copy goes, the other browser's folder stays.
  await again.manager.remove(folder);
  assert.equal(existsSync(path.join(again.copies, fixture.edge.id)), false);
  assert.ok(existsSync(path.join(source.folder, 'manifest.json')));
  assert.deepEqual(again.manager.list(), []);
});

test('copied without a key: the question says its id here is a new one; a no removes the copy and loads nothing', async () => {
  const fixture = edgeProfile();
  const w = await world();
  const source = await findBrowserExtension(edge(fixture), ID.noKey);
  let said = '';
  const { added } = await w.manager.bring(source, (found, newId) => {
    said = extensionQuestion(found, broughtFrom(source.way, source.browser, newId)).note ?? '';
    return Promise.resolve(false);
  });
  assert.equal(added, false);
  assert.match(said, /^Version 1\.0\.0, copied from Microsoft Edge; Mozel won’t update it\. Its manifest has no key, so its id here is a new one\. /);
  assert.deepEqual(w.loaded, []);
  assert.deepEqual(readdirSync(w.copies), [], 'nothing of the copy is left');
  assert.deepEqual(w.manager.list(), []);
});

test('in place: the unpacked folder the browser loaded is used where it is; removing it leaves the folder, also after a restart', async () => {
  const fixture = edgeProfile();
  const at = root();
  const w = await world(at);
  const source = await findBrowserExtension(edge(fixture), ID.unpacked);
  assert.deepEqual([source.way, source.folder], ['folder', fixture.unpacked]);
  let said = '';
  const { added } = await w.manager.bring(source, (found, newId) => {
    said = extensionQuestion(found, broughtFrom(source.way, source.browser, newId)).note ?? '';
    return Promise.resolve(true);
  });
  assert.equal(added, true);
  assert.match(said, /^Version 1\.0\.0, used from its folder, which stays where it is\. /);
  assert.deepEqual(w.loaded, [fixture.unpacked], 'loaded from the user’s folder, not a copy');
  assert.equal(existsSync(w.copies), false);
  assert.deepEqual(w.manager.list().map((one) => [one.path, one.brought]), [[fixture.unpacked, { browser: 'Microsoft Edge', id: ID.unpacked, copied: false }]]);
  const loaded: string[] = [];
  const again = await world(at, loaded);
  assert.deepEqual(loaded, [fixture.unpacked]);
  await again.manager.remove(fixture.unpacked);
  assert.deepEqual(again.manager.list(), []);
  assert.deepEqual(readdirSync(fixture.unpacked).sort(), ['icons', 'manifest.json'], 'the user’s folder stays as it was');
});

test('ext:bring names a browser and an id, never a path; main refuses an id the browser does not have, a store one, and one that cannot come', async () => {
  const schema = invokeSchemas['ext:bring'];
  assert.deepEqual(schema.parse({ browser: 'Microsoft Edge', id: ID.unpacked }), { browser: 'Microsoft Edge', id: ID.unpacked });
  for (const bad of [
    { browser: 'Microsoft Edge', id: '/opt/code/my-extension' },
    { browser: 'Microsoft Edge', id: ID.unpacked, path: '/opt/code/my-extension' },
    { browser: 'Microsoft Edge', id: ID.unpacked, folder: '../../etc' },
    { browser: 'Microsoft Edge', id: 'ABCDEFGHIJKLMNOPABCDEFGHIJKLMNOP' },
    { browser: '', id: ID.unpacked },
    { browser: 'x'.repeat(65), id: ID.unpacked },
    { id: ID.unpacked },
  ]) {
    assert.throws(() => schema.parse(bad), JSON.stringify(bad));
  }
  const fixture = edgeProfile();
  await assert.rejects(findBrowserExtension(edge(fixture), 'iiiijjjjkkkkllllmmmmnnnnoooopppp'), /^Error: Microsoft Edge has no such extension$/);
  await assert.rejects(findBrowserExtension(edge(fixture), '../../../../etc/passwd'), /^Error: Microsoft Edge has no such extension$/);
  await assert.rejects(findBrowserExtension(edge(fixture), ID.store), /^Error: It comes from the Chrome Web Store: Mozel adds it from there$/);
  await assert.rejects(findBrowserExtension(edge(fixture), ID.unpackedGone), /^Error: Its unpacked folder is no longer there$/);
  await assert.rejects(findBrowserExtension(edge(fixture), ID.copyGone), /^Error: Its installed files were not found$/);
  await assert.rejects(findBrowserExtension(edge(fixture), ID.wrongKey), /^Error: Its manifest carries another extension’s key$/);
});

test('a tampered extensions.json cannot make Mozel remove a folder that is not its copy', async () => {
  const fixture = edgeProfile();
  const at = root();
  // An entry that says it was copied, but lies in the user's folder: removed, the folder stays.
  writeFileSync(path.join(at, 'extensions.json'), JSON.stringify({ entries: [{ path: fixture.unpacked, enabled: true, brought: { browser: 'Microsoft Edge', id: ID.unpacked } }] }));
  const w = await world(at);
  assert.deepEqual(w.manager.list().map((one) => one.brought), [{ browser: 'Microsoft Edge', id: ID.unpacked, copied: false }]);
  await w.manager.remove(fixture.unpacked);
  assert.ok(existsSync(path.join(fixture.unpacked, 'manifest.json')));
});
