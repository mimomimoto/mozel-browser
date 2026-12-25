// Extensions from the store, end to end without a network or a browser (src/main/extensions.ts):
// a store that is a function, files made by tests/helpers/pack.ts, a session that only notes
// what it was asked to load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Session } from 'electron';
import { ExtensionManager, parseManifest } from '../src/main/extensions.ts';
import { newSigner, packCrx, packZip, type Signer } from './helpers/pack.ts';

const store = newSigner();
const storeKeyHash = crypto.createHash('sha256').update(store.key).digest('hex');
const hello = newSigner();

function files(version: string, extra: Record<string, unknown> = {}): Buffer {
  const manifest = { manifest_version: 3, name: '__MSG_name__', description: 'Says hello', version, default_locale: 'en', permissions: ['storage'], host_permissions: ['https://example.com/*'], action: { default_popup: 'popup.html', default_title: '__MSG_name__' }, ...extra };
  return packZip([
    { name: 'manifest.json', data: `// A comment, as Chrome allows in a manifest.\n${JSON.stringify(manifest)}` },
    { name: '_locales/en/messages.json', data: JSON.stringify({ name: { message: 'Hello Extension' } }) },
    { name: 'popup.html', data: '<p>hello</p>' },
    { name: '_metadata/verified_contents.json', data: '[]' },
  ]);
}

interface World {
  manager: ExtensionManager;
  dir: string;
  loaded: string[];
  removed: string[];
  asked: string[];
  /** What the store hands out for an id, and what it says about versions. */
  shelf: Map<string, Buffer>;
  answer: { xml: string };
  changes: { count: number };
  /** What happens while a file is fetched. */
  onFile: () => Promise<void>;
  file: string;
  /** Another start of Mozel on the same profile. */
  again: (more?: Partial<ConstructorParameters<typeof ExtensionManager>[0]>) => ExtensionManager;
  /** What the browser's engine does, for a test to stand in for. */
  engine: { loadExtension: (folder: string) => Promise<{ id: string; url: string }>; removeExtension: (id: string) => unknown };
}

async function world(): Promise<World> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mozel-ext-')));
  const dir = path.join(root, 'extensions-store');
  const loaded: string[] = [];
  const removed: string[] = [];
  const asked: string[] = [];
  const shelf = new Map<string, Buffer>();
  const answer = { xml: '' };
  const changes = { count: 0 };
  const engine: World['engine'] = {
    loadExtension: (folder) => {
      loaded.push(folder);
      return Promise.resolve({ id: `loaded-${loaded.length}`, url: `chrome-extension://loaded-${loaded.length}/` });
    },
    removeExtension: (id) => removed.push(id),
  };
  const session = { extensions: engine } as unknown as Session;
  const w = { dir, loaded, removed, asked, shelf, answer, changes, engine, onFile: () => Promise.resolve() } as unknown as World;
  w.file = path.join(root, 'extensions.json');
  const options: ConstructorParameters<typeof ExtensionManager>[0] = {
    session,
    file: w.file,
    onChanged: () => (changes.count += 1),
    store: {
      dir,
      chrome: '140.0.0.0',
      base: 'http://127.0.0.1:1',
      storeKeyHash,
      fetch: async (url) => {
        asked.push(url);
        const parsed = new URL(url);
        if (parsed.searchParams.get('response') === 'updatecheck') return Promise.resolve(Buffer.from(answer.xml));
        const id = /id=([a-p]{32})/.exec(parsed.searchParams.get('x') ?? '')?.[1] ?? '';
        await w.onFile();
        const file = shelf.get(id);
        return file ? Promise.resolve(file) : Promise.reject(new Error('The store has no such extension for this version of Mozel'));
      },
    },
  };
  w.again = (more = {}) => new ExtensionManager({ ...options, ...more });
  w.manager = w.again();
  await w.manager.load();
  return w;
}

const signed = (version: string, who: Signer = hello, extra: Record<string, unknown> = {}): Buffer => packCrx(files(version, extra), who, { others: [store] });
const offer = (id: string, version: string): string => `<gupdate><app appid="${id}" status="ok"><updatecheck status="ok" version="${version}"/></app></gupdate>`;

test('fetched, verified and unpacked, an extension waits: it says what it asks for and nothing of it is loaded', async () => {
  const w = await world();
  w.shelf.set(hello.id, signed('1.0'));
  const summary = await w.manager.stage(hello.id);
  assert.equal(summary.name, 'Hello Extension', 'its name in its own words, not the key');
  assert.equal(summary.title, 'Hello Extension');
  assert.deepEqual([summary.version, summary.storeId, summary.enabled, summary.id], ['1.0', hello.id, false, null]);
  assert.deepEqual(summary.can, ['Read and change what is on example.com']);
  assert.deepEqual(w.loaded, []);
  assert.deepEqual(w.manager.list(), []);
  // Its key is in the manifest, so its id stays the store's; the store's bookkeeping is left out.
  const manifest = parseManifest(await readFile(path.join(summary.path, 'manifest.json'), 'utf8'));
  assert.equal(manifest['key'], hello.key.toString('base64'));
  assert.deepEqual((await readdir(summary.path)).sort(), ['_locales', 'manifest.json', 'popup.html']);
  // Not wanted after all: it is gone.
  await w.manager.discard(hello.id);
  assert.deepEqual(await readdir(path.join(w.dir, hello.id)), []);
  await assert.rejects(w.manager.commit(hello.id), /Nothing waits/);
});

test('added, it lies in the folder of its version, is loaded and remembered; removed, its folder goes', async () => {
  const w = await world();
  w.shelf.set(hello.id, signed('1.0'));
  await w.manager.stage(hello.id);
  await w.manager.commit(hello.id);
  const folder = path.join(w.dir, hello.id, '1.0');
  assert.deepEqual(w.loaded, [folder]);
  assert.deepEqual(w.manager.list().map((entry) => [entry.name, entry.path, entry.enabled, entry.storeId, entry.hasPopup]), [['Hello Extension', folder, true, hello.id, true]]);
  assert.equal(w.manager.popupUrl(folder), 'chrome-extension://loaded-1/popup.html');
  await assert.rejects(w.manager.stage(hello.id), /already added/);
  await w.manager.remove(folder);
  assert.deepEqual(w.manager.list(), []);
  assert.deepEqual(await readdir(w.dir), []);
  assert.deepEqual(w.removed, ['loaded-1']);
});

test('it is told once that it was installed, once of each update, and at every start after that that the browser started', async () => {
  const w = await world();
  const list = { declarative_net_request: { rule_resources: [{ id: 'ads', enabled: true, path: 'a.json' }, { id: 'more', enabled: false, path: 'b.json' }] } };
  w.shelf.set(hello.id, signed('1.0', hello, list));
  await w.manager.stage(hello.id);
  await w.manager.commit(hello.id);
  assert.deepEqual(w.manager.news('loaded-1'), { reason: 'install' });
  assert.equal(w.manager.takeStart('loaded-1'), false, 'the browser did not start with it');
  assert.deepEqual(w.manager.listsDue('loaded-1'), { on: ['ads'], off: ['more'] });
  assert.equal(w.manager.syncInLocal('loaded-1'), false);
  await w.manager.noteTold('loaded-1');
  await w.manager.noteLists('loaded-1');
  assert.equal(w.manager.news('loaded-1'), null);
  assert.equal(w.manager.listsDue('loaded-1'), null);
  assert.equal(w.manager.news('somebody-else'), null);
  // A newer version: the same again, with the version it comes from.
  w.shelf.set(hello.id, signed('1.1', hello, list));
  w.answer.xml = offer(hello.id, '1.1');
  assert.equal(await w.manager.update(), 1);
  assert.deepEqual(w.manager.news('loaded-2'), { reason: 'update', previousVersion: '1.0' });
  assert.deepEqual(w.manager.listsDue('loaded-2'), { on: ['ads'], off: ['more'] });
  await w.manager.noteTold('loaded-2');
  // The next start of Mozel.
  const later = w.again();
  await later.load();
  assert.equal(later.news('loaded-3'), null);
  assert.equal(later.takeStart('loaded-3'), true);
  assert.equal(later.takeStart('loaded-3'), false, 'once');
  assert.deepEqual(later.listsDue('loaded-3'), { on: ['ads'], off: ['more'] }, 'they were not turned on yet');
});

test('an extension from before is told that it is installed, and its kept settings are still found', async () => {
  const w = await world();
  w.shelf.set(hello.id, signed('1.0'));
  await w.manager.stage(hello.id);
  await w.manager.commit(hello.id);
  // As Mozel wrote the file until then.
  await writeFile(w.file, JSON.stringify({ entries: [{ path: path.join(w.dir, hello.id, '1.0'), enabled: true, store: hello.id }] }));
  const later = w.again();
  await later.load();
  assert.deepEqual(later.news('loaded-2'), { reason: 'install' });
  assert.equal(later.takeStart('loaded-2'), false);
  assert.equal(later.syncInLocal('loaded-2'), true);
  await later.noteSyncCleared('loaded-2');
  assert.equal(later.syncInLocal('loaded-2'), false);
  const last = w.again();
  await last.load();
  assert.equal(last.syncInLocal('loaded-3'), false, 'and that is kept');
});

test('what an extension needs is there before it is loaded, and it is said when it is on the list', async () => {
  const w = await world();
  w.shelf.set(hello.id, signed('1.0', hello, { permissions: ['webRequest'] }));
  await w.manager.stage(hello.id);
  await w.manager.commit(hello.id);
  const order: string[] = [];
  const later = w.again({
    beforeLoad: (manifest) => {
      order.push(`before ${String(manifest['permissions'])} loaded ${w.loaded.length}`);
      return Promise.resolve();
    },
    afterLoad: (ext) => order.push(`after ${ext.id} ${later.list().map((one) => one.id).join()}`),
  });
  await later.load();
  assert.deepEqual(order, ['before webRequest loaded 1', 'after loaded-2 loaded-2']);
});

test('what is not the store’s file of that extension is refused, and nothing of it stays', async () => {
  const w = await world();
  const other = newSigner();
  const cases: Array<[string, Buffer, RegExp]> = [
    ['signed by its own key only', packCrx(files('1.0'), hello), /not signed by the Chrome Web Store/],
    ['another extension', signed('1.0', other), /another extension/],
    ['changed after it was signed', (() => { const file = Buffer.from(signed('1.0')); file[file.length - 30] = file[file.length - 30]! ^ 1; return file; })(), /not signed by the key/],
    ['not a .crx', Buffer.from('<html>sign in to continue</html>'), /not a \.crx/],
    ['without a manifest', packCrx(packZip([{ name: 'popup.html', data: 'x' }]), hello, { others: [store] }), /ENOENT|manifest/],
    ['a manifest without a version', packCrx(packZip([{ name: 'manifest.json', data: '{"name":"x"}' }]), hello, { others: [store] }), /no name or no version/],
    ['a file that steps out of the folder', packCrx(packZip([{ name: 'manifest.json', data: '{"name":"x","version":"1"}' }, { name: '../../evil.js', data: 'x' }]), hello, { others: [store] }), /steps out of its folder/],
  ];
  for (const [what, file, why] of cases) {
    w.shelf.set(hello.id, file);
    await assert.rejects(w.manager.stage(hello.id), why, what);
    assert.deepEqual(await readdir(path.join(w.dir, hello.id)).catch(() => []), [], what);
  }
  await assert.rejects(w.manager.stage('not-an-id'), /not the id/);
  await assert.rejects(w.manager.stage('a'.repeat(32)), /no such extension/);
  assert.deepEqual(w.loaded, []);
});

test('a newer version takes the place of the one in use; one that asks for more waits for a yes', async () => {
  const w = await world();
  w.shelf.set(hello.id, signed('1.0'));
  await w.manager.stage(hello.id);
  await w.manager.commit(hello.id);
  // Nothing newer.
  w.answer.xml = '<gupdate><app appid="x" status="ok"><updatecheck status="noupdate"/></app></gupdate>';
  assert.equal(await w.manager.update(), 0);
  assert.match(w.asked.at(-1)!, /response=updatecheck/);
  assert.ok(decodeURIComponent(w.asked.at(-1)!).includes(`id=${hello.id}&v=1.0&uc`));
  // 1.1 asks for the same: it is put in place, the old folder goes.
  w.shelf.set(hello.id, signed('1.1'));
  w.answer.xml = offer(hello.id, '1.1');
  assert.equal(await w.manager.update(), 1);
  assert.deepEqual(await readdir(path.join(w.dir, hello.id)), ['1.1']);
  assert.deepEqual(w.manager.list().map((entry) => [entry.version, entry.path, entry.update]), [['1.1', path.join(w.dir, hello.id, '1.1'), null]]);
  assert.deepEqual(w.loaded.at(-1), path.join(w.dir, hello.id, '1.1'));
  // What the answer promises is not taken on its word: the file is still 1.1.
  w.answer.xml = offer(hello.id, '9.0');
  assert.equal(await w.manager.update(), 0);
  assert.equal(w.manager.list()[0]!.version, '1.1');
  // 2.0 wants every site and cookies: it waits, the version in use goes on.
  w.shelf.set(hello.id, signed('2.0', hello, { permissions: ['storage', 'cookies'], host_permissions: ['<all_urls>'] }));
  w.answer.xml = offer(hello.id, '2.0');
  assert.equal(await w.manager.update(), 0);
  const waiting = w.manager.list()[0]!;
  assert.equal(waiting.version, '1.1');
  assert.deepEqual(waiting.update, { version: '2.0', more: ['Read and change everything on every site you visit', 'Read and change cookies'] });
  // Asked again, it is not fetched a second time.
  const fetched = w.asked.length;
  assert.equal(await w.manager.update(), 0);
  assert.equal(w.asked.length, fetched + 1, 'only the question about versions');
  await w.manager.acceptUpdate(waiting.path);
  assert.deepEqual(w.manager.list().map((entry) => [entry.version, entry.update]), [['2.0', null]]);
  assert.deepEqual(await readdir(path.join(w.dir, hello.id)), ['2.0']);
  await assert.rejects(w.manager.acceptUpdate(waiting.path), /No update waits/);
});

test('removed while its newer version is on the way, an extension does not come back with it', async () => {
  const w = await world();
  w.shelf.set(hello.id, signed('1.0'));
  await w.manager.stage(hello.id);
  await w.manager.commit(hello.id);
  w.shelf.set(hello.id, signed('1.1'));
  w.answer.xml = offer(hello.id, '1.1');
  // The question about versions is answered; the user removes it while the file itself is fetched.
  w.onFile = () => w.manager.remove(path.join(w.dir, hello.id, '1.0'));
  await w.manager.update();
  assert.deepEqual(w.manager.list(), []);
  assert.deepEqual(w.loaded, [path.join(w.dir, hello.id, '1.0')], 'the newer version is not loaded');
  assert.deepEqual(await readdir(w.dir), [], 'nothing of it stays on the disk');
});

test('turned off, or removed, while it is still being loaded, an extension does not run on', async () => {
  for (const how of ['off', 'removed'] as const) {
    const w = await world();
    w.shelf.set(hello.id, signed('1.0'));
    await w.manager.stage(hello.id);
    await w.manager.commit(hello.id);
    const folder = path.join(w.dir, hello.id, '1.0');
    await w.manager.setEnabled(folder, false);
    const running = new Set<string>();
    w.engine.loadExtension = async (dir: string) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      running.add(dir);
      return { id: `at ${dir}`, url: 'chrome-extension://x/' };
    };
    w.engine.removeExtension = (id: string) => running.delete(id.slice(3));
    const on = w.manager.setEnabled(folder, true);
    if (how === 'off') await w.manager.setEnabled(folder, false);
    else await w.manager.remove(folder);
    await on.catch(() => undefined);
    assert.deepEqual([...running], [], how);
    assert.equal(w.manager.idOf(folder), null, how);
    assert.deepEqual(w.manager.list().map((entry) => entry.enabled), how === 'off' ? [false] : [], how);
  }
});

test('at the next start what was added is loaded again, and what never was added is swept away', async () => {
  const w = await world();
  w.shelf.set(hello.id, signed('1.0'));
  await w.manager.stage(hello.id);
  await w.manager.commit(hello.id);
  const other = newSigner();
  w.shelf.set(other.id, signed('3.0', other));
  await w.manager.stage(other.id);
  // The app quits here. A list that names a folder outside the store's as "from the store" is not believed.
  const file = path.join(path.dirname(w.dir), 'extensions.json');
  const saved = JSON.parse(await readFile(file, 'utf8')) as { entries: Array<Record<string, unknown>> };
  saved.entries.push({ path: os.tmpdir(), enabled: false, store: other.id });
  await writeFile(file, JSON.stringify(saved));
  const loaded: string[] = [];
  const again = new ExtensionManager({
    session: { extensions: { loadExtension: (folder: string) => { loaded.push(folder); return Promise.resolve({ id: 'again', url: 'chrome-extension://again/' }); }, removeExtension: () => undefined } } as unknown as Session,
    file,
    onChanged: () => undefined,
    store: { dir: w.dir, chrome: '140.0.0.0', fetch: () => Promise.reject(new Error('no network in this test')), storeKeyHash },
  });
  await again.load();
  assert.deepEqual(loaded, [path.join(w.dir, hello.id, '1.0')]);
  assert.deepEqual(again.list().map((entry) => entry.storeId), [hello.id, null]);
  assert.deepEqual(await readdir(w.dir), [hello.id], 'the one that only waited is gone');
});
