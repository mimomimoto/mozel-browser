// What an extension finds as `chrome` where Mozel has a hand in it (src/preload/extension-world.ts), over a stand-in for
// the engine's own functions and for the package's table of definitions: the same pieces the preload script has. That the
// script takes them in is seen in the browser itself; here is what they answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extend, place } from '../src/preload/extension-world.ts';
import { valueNames } from '../src/shared/extension-names.ts';
import { OWN_RULES_ID } from '../src/shared/own-rules.ts';

(globalThis as { ServiceWorkerGlobalScope?: unknown }).ServiceWorkerGlobalScope = class {};
const ID = 'abcdefghijklmnopabcdefghijklmnop';
type Fn = (...args: unknown[]) => unknown;
type Api = Record<string, unknown>;
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

/** A storage area of the engine's: it answers callbacks, for extensions of every manifest, and only when it is called itself. */
const area = (kept: Record<string, unknown>): Api => {
  const own: Record<string, Fn> = {
    get: (keys, done) => (done as Fn)(keys === null ? { ...kept } : Object.fromEntries([keys].flat().filter((key) => (key as string) in kept).map((key) => [key, kept[key as string]]))),
    set: (values, done) => {
      Object.assign(kept, values);
      (done as Fn | undefined)?.();
    },
    remove: (keys, done) => {
      for (const key of [keys].flat()) delete kept[key as string];
      (done as Fn)();
    },
    clear: (done) => {
      for (const key of Object.keys(kept)) delete kept[key];
      (done as Fn)();
    },
    getBytesInUse: (_keys, done) => (done as Fn)(JSON.stringify(kept).length),
  };
  const made: Api = { QUOTA_BYTES: 1 };
  for (const [name, run] of Object.entries(own)) {
    made[name] = function (this: unknown, ...args: unknown[]) {
      if (this !== made) throw new TypeError('Illegal invocation: Function must be called on an object of type StorageArea');
      return run(...args);
    };
  }
  return made;
};

interface World {
  chrome: Record<string, Api>;
  asked: Array<[string, ...unknown[]]>;
  /** Main says something on an event of the package's. */
  say: (name: string, ...args: unknown[]) => void;
  registered: string[];
}

type Definitions = Record<string, { shouldInject?: () => boolean; factory: (base: Api) => unknown }>;
/** The world of an extension with this manifest. `main`: what the main process answers; `more`: other parts of the package's. */
function world(manifest: object, engine: Record<string, Api>, main: Record<string, Fn> = {}, more: Definitions = {}): World {
  const asked: World['asked'] = [];
  const heard = new Map<string, Fn>();
  const registered: string[] = [];
  let failure: string | undefined;
  const electron = {
    invokeExtension: (id: string, name: string, _options: object, ...args: unknown[]) => {
      assert.equal(id, ID);
      asked.push([name, ...args]);
      return Promise.resolve(main[name]?.(...args));
    },
    addExtensionListener: (_id: string, name: string, listener: Fn) => {
      registered.push(name);
      heard.set(name, listener);
    },
  };
  // The package's event as it comes: it cannot be asked, and nothing leaves it again.
  class Event {
    name: string;
    constructor(name: string) {
      this.name = name;
    }
    addListener(listener: Fn): void {
      electron.addExtensionListener(ID, this.name, listener);
    }
    removeListener(): void {}
    hasListener(): boolean {
      throw new Error('Method not implemented.');
    }
    hasListeners(): boolean {
      throw new Error('Method not implemented.');
    }
  }
  const chrome: Record<string, Api> = { runtime: { id: ID }, ...engine };
  const definitions: Definitions = {
    webRequest: { factory: (base) => ({ ...base, onHeadersReceived: new Event('webRequest.onHeadersReceived') }) },
    storage: { factory: (base) => ({ ...base, managed: base['local'], sync: base['local'] }) },
    downloads: { factory: () => ({}) },
    permissions: { factory: (base) => ({ ...base, request: () => Promise.resolve(false) }) },
    runtime: { factory: (base) => ({ ...base }) },
    tabs: { factory: (base) => ({ ...base, onUpdated: new Event('tabs.onUpdated') }) },
    ...more,
  };
  const failing = (why: string | undefined, run: () => void): void => {
    failure = why;
    run();
    failure = undefined;
  };
  extend({ chrome, definitions, Event, electron, extensionId: ID, manifest, failing });
  for (const [name, { shouldInject, factory }] of Object.entries(definitions)) if (!shouldInject || shouldInject()) chrome[name] = factory(chrome[name] ?? {}) as Api;
  Object.defineProperty(chrome['runtime'], 'lastError', { get: () => (failure === undefined ? undefined : { message: failure }) });
  return { chrome, asked, registered, say: (name, ...args) => void heard.get(name)?.(...args) };
}
/** Calls a function the way an extension of the older manifest does, and gives what the callback saw. */
const called = (w: World, api: Api, name: string, ...args: unknown[]): Promise<{ value: unknown; error: string | null }> =>
  new Promise((resolve) => void (api[name] as Fn)(...args, (...said: unknown[]) => resolve({ value: said[0], error: (w.chrome['runtime']!['lastError'] as { message: string } | undefined)?.message ?? null })));

test('what the engine does itself is the engine’s: webRequest and the managed storage', () => {
  const own = { addListener: () => undefined };
  const managed = area({});
  const w = world({ permissions: ['webRequest', 'storage'] }, { webRequest: { onHeadersReceived: own }, storage: { local: area({ mine: 1 }), sync: area({}), managed } });
  assert.equal(w.chrome['webRequest']!['onHeadersReceived'], own);
  assert.equal(w.chrome['storage']!['managed'], managed, 'the package gave it what the extension keeps for itself');
});

test('an event is left again, says whether it is listened to, and one listener that throws keeps nothing from the next', async () => {
  const w = world({}, { tabs: {} });
  const event = w.chrome['tabs']!['onUpdated'] as { addListener: Fn; removeListener: Fn; hasListener: Fn; hasListeners: Fn };
  const seen: string[] = [];
  const uncaught: unknown[] = [];
  const noted = (error: unknown): void => void uncaught.push(error);
  const kept = process.listeners('uncaughtException');
  process.removeAllListeners('uncaughtException').on('uncaughtException', noted);
  const first = (id: unknown): void => void seen.push(`first ${String(id)}`);
  const broken = (): void => {
    throw new Error('its own fault');
  };
  event.addListener(broken);
  event.addListener(first);
  event.addListener(first);
  assert.deepEqual([event.hasListener(first), event.hasListener(() => undefined), event.hasListeners()], [true, false, true]);
  w.say('tabs.onUpdated', 7);
  await tick();
  event.removeListener(first);
  event.removeListener(broken);
  w.say('tabs.onUpdated', 8);
  await tick();
  process.removeAllListeners('uncaughtException');
  for (const one of kept) process.on('uncaughtException', one);
  assert.deepEqual(seen, ['first 7']);
  assert.equal(event.hasListeners(), false);
  assert.deepEqual(uncaught.map((error) => (error as Error).message), ['its own fault'], 'the fault is not swallowed');
  assert.deepEqual(w.registered, ['tabs.onUpdated'], 'main is asked once');
});

test('chrome.storage.sync is the engine’s own; an extension from before still finds what it kept', async () => {
  const stores = (): { sync: Record<string, unknown>; local: Record<string, unknown> } => ({ sync: { colour: 'new' }, local: { colour: 'old', size: 3, big: 'mine alone' } });
  const now = stores();
  const w = world({ permissions: ['storage'] }, { storage: { sync: area(now.sync), local: area(now.local), managed: {} } }, { 'mozel.syncInLocal': () => false });
  const sync = w.chrome['storage']!['sync'] as Api;
  assert.deepEqual(await (sync['get'] as Fn)(null), { colour: 'new' });
  assert.deepEqual(await called(w, sync, 'get', ['size']), { value: {}, error: null });
  assert.equal(sync['QUOTA_BYTES'], 1);
  (sync as { set: Fn }).set({ shape: 'round' });
  assert.deepEqual(now.sync, { colour: 'new', shape: 'round' }, 'the functions Mozel does not touch run on the engine’s own object');

  const before = stores();
  const old = world({ permissions: ['storage'] }, { storage: { sync: area(before.sync), local: area(before.local), managed: {} } }, { 'mozel.syncInLocal': () => true });
  const oldSync = old.chrome['storage']!['sync'] as Api;
  assert.deepEqual(await (oldSync['get'] as Fn)(['colour', 'size']), { colour: 'new', size: 3 });
  assert.deepEqual(await (oldSync['get'] as Fn)({ size: 9, shape: 'round' }), { size: 3, shape: 'round' }, 'what it is where nothing is kept');
  await (oldSync['remove'] as Fn)('size');
  assert.deepEqual(await (oldSync['get'] as Fn)('size'), {});
  await (oldSync['clear'] as Fn)();
  assert.deepEqual(await (oldSync['get'] as Fn)(null), {}, 'emptied, nothing comes back from the old place');
  assert.deepEqual(before.local, { colour: 'old', big: 'mine alone' }, 'and what it keeps locally stays');
  assert.ok(old.asked.some(([name]) => name === 'mozel.syncCleared'));
});

test('permissions: names from the manifest, sites from the engine, and a yes for what it has already', async () => {
  const engine = { contains: ({ origins }: { origins: string[] }, done: Fn) => done(origins.every((one) => one.includes('example.com'))), getAll: (done: Fn) => done({ permissions: ['storage'], origins: ['*://*.example.com/*'] }) };
  const w = world({ permissions: ['storage', 'downloads', '*://*.example.com/*'] }, { permissions: engine });
  const permissions = w.chrome['permissions']!;
  const contains = permissions['contains'] as (asked: object) => Promise<boolean>;
  assert.equal(await contains({ permissions: ['downloads'], origins: ['https://a.example.com/*'] }), true);
  assert.equal(await contains({ origins: ['https://example.org/*'] }), false);
  assert.equal(await contains({ permissions: ['history'] }), false);
  assert.equal(await contains({}), true);
  assert.deepEqual(await (permissions['getAll'] as Fn)(), { permissions: ['storage', 'downloads'], origins: ['*://*.example.com/*'] });
  assert.deepEqual(await called(w, permissions, 'request', { permissions: ['downloads'] }), { value: true, error: null });
  assert.deepEqual(await called(w, permissions, 'request', { permissions: ['history'] }), { value: false, error: null });
});

test('chrome.downloads is there for an extension that asks for it, and says what went wrong as Chrome does', async () => {
  assert.equal(world({ permissions: ['storage'] }, {}).chrome['downloads'], undefined);
  const main = { 'downloads.download': (options: unknown) => ((options as { url: string }).url === 'x' ? { error: 'Invalid URL' } : { value: 3 }), 'downloads.pause': () => ({}), 'downloads.show': () => undefined };
  const w = world({ permissions: ['downloads'] }, {}, main);
  const downloads = w.chrome['downloads']!;
  assert.equal(await (downloads['download'] as Fn)({ url: 'https://example.com/' }), 3);
  assert.deepEqual(await called(w, downloads, 'download', { url: 'https://example.com/' }), { value: 3, error: null });
  assert.deepEqual(await called(w, downloads, 'download', { url: 'x' }), { value: undefined, error: 'Invalid URL' });
  await assert.rejects((downloads['download'] as (options: object) => Promise<unknown>)({ url: 'x' }), /Invalid URL/);
  assert.equal(await (downloads['pause'] as Fn)(3), undefined);
  await assert.rejects((downloads['show'] as (id: number) => Promise<unknown>)(3), /was not answered/, 'refused by the guard');
  const seen: unknown[] = [];
  (downloads['onChanged'] as { addListener: Fn }).addListener((what: unknown) => seen.push(what));
  w.say('downloads.onChanged', { id: 3 });
  assert.deepEqual(seen, [{ id: 3 }]);
});

test('it asks once whether it was installed or the browser started, for what it listens to', async () => {
  const told = { installed: { reason: 'install' }, startup: true };
  const w = world({ background: { service_worker: 'sw.js' } }, {}, { 'mozel.news': () => told });
  const { onInstalled, onStartup } = w.chrome['runtime'] as unknown as Record<string, { addListener: Fn; hasListeners: Fn }>;
  const seen: unknown[] = [];
  onInstalled!.addListener((details: unknown) => seen.push(details));
  onInstalled!.addListener((details: unknown) => seen.push(['again', details]));
  onStartup!.addListener(() => seen.push('started'));
  assert.deepEqual(w.asked, [], 'not before its script has said all it listens to');
  await tick();
  assert.deepEqual(w.asked, [['mozel.news', { installed: true, startup: true }]]);
  assert.deepEqual(seen, ['started', { reason: 'install' }, ['again', { reason: 'install' }]]);
  const quiet = world({ background: { service_worker: 'sw.js' } }, {});
  await tick();
  assert.deepEqual(quiet.asked, [], 'an extension that does not listen is not asked for');
});

test('its lists of rules are set once as the manifest says, and it looks at them only after that', async () => {
  const lists: string[] = ['left-from-before'];
  const update = ({ enableRulesetIds = [], disableRulesetIds = [] }: { enableRulesetIds?: string[]; disableRulesetIds?: string[] }, done: Fn): void => {
    for (const id of disableRulesetIds) if (lists.includes(id)) lists.splice(lists.indexOf(id), 1);
    lists.push(...enableRulesetIds);
    setTimeout(done, 2);
  };
  const engine = { updateEnabledRulesets: update, getEnabledRulesets: (done: Fn) => done([...lists]), MAX: 5 };
  const manifest = { permissions: ['declarativeNetRequest'], declarative_net_request: { rule_resources: [{ id: 'ads', enabled: true, path: 'a.json' }] } };
  const w = world(manifest, { declarativeNetRequest: engine }, { 'mozel.lists': () => ({ on: ['ads'], off: ['left-from-before'] }) });
  assert.deepEqual(await (w.chrome['declarativeNetRequest']!['getEnabledRulesets'] as Fn)(), ['ads']);
  assert.deepEqual(w.asked.map(([name]) => name), ['mozel.lists', 'mozel.listsSet']);
  assert.equal(w.chrome['declarativeNetRequest']!['MAX'], 5);
  const later = world(manifest, { declarativeNetRequest: engine }, { 'mozel.lists': () => null });
  assert.deepEqual(await (later.chrome['declarativeNetRequest']!['getEnabledRulesets'] as Fn)(), ['ads']);
  assert.deepEqual(later.asked.map(([name]) => name), ['mozel.lists'], 'once for each version');
});

test('a part is there under both names; the engine cannot put its own back, the extension may set another', () => {
  const chrome: Api = {};
  const browser: Api = { tabs: 'the engine’s' };
  const made = { query: () => [] };
  place([chrome, browser], 'tabs', made);
  place([chrome, undefined], 'cookies', made);
  assert.deepEqual([chrome['tabs'], browser['tabs'], Object.keys(chrome)], [made, made, ['tabs', 'cookies']]);
  assert.equal(Reflect.defineProperty(browser, 'tabs', { value: 'the engine’s', configurable: true }), false);
  chrome['tabs'] = 'its own';
  chrome['more'] = 1;
  assert.deepEqual([chrome['tabs'], browser['tabs'], chrome['more']], ['its own', made, 1]);
});

test('the names beside the functions are there, what was there stays, and an event that never comes can be listened to', () => {
  const w = world({ permissions: ['downloads'] }, { tabs: { WindowType: 'the engine’s' } });
  const { tabs, downloads } = w.chrome as Record<string, Record<string, unknown>>;
  assert.deepEqual([tabs!['TAB_ID_NONE'], tabs!['WindowType']], [-1, 'the engine’s']);
  assert.equal((downloads!['State'] as Record<string, string>)['IN_PROGRESS'], 'in_progress');
  assert.equal((downloads!['InterruptReason'] as Record<string, string>)['USER_CANCELED'], 'USER_CANCELED');
  const own = world({}, {}, {}, { notifications: { factory: () => ({}) } }).chrome['notifications'] as { TemplateType: object; onShowSettings: { addListener: Fn } };
  own.onShowSettings.addListener(() => undefined);
  assert.deepEqual(own.TemplateType, { BASIC: 'basic', IMAGE: 'image', LIST: 'list', PROGRESS: 'progress' });
  assert.deepEqual(valueNames('locked-fullscreen', 'browser_action', 'asyncScanning'), { LOCKED_FULLSCREEN: 'locked-fullscreen', BROWSER_ACTION: 'browser_action', ASYNC_SCANNING: 'asyncScanning' });
});

test('a notification’s picture is named as the package takes it: a place in the extension’s folder, or data', async () => {
  const shown: unknown[][] = [];
  const create = (...args: unknown[]): Promise<unknown> => {
    shown.push(args);
    return Promise.resolve('its id');
  };
  const w = world({}, {}, {}, { notifications: { factory: () => ({ create }) } });
  const own = w.chrome['notifications'] as { create: Fn };
  const options = { type: 'basic', title: 'A title', message: 'Words' };
  assert.equal(await own.create('one', { ...options, iconUrl: `chrome-extension://${ID}/images/an%20icon.png` }), 'its id');
  assert.deepEqual(await called(w, own, 'create', { ...options, iconUrl: 'images/icon.png' }), { value: 'its id', error: null });
  await own.create({ ...options, iconUrl: 'data:image/png;base64,AA==' });
  assert.deepEqual(shown, [['one', { ...options, iconUrl: '/images/an icon.png' }], [{ ...options, iconUrl: 'images/icon.png' }], [{ ...options, iconUrl: 'data:image/png;base64,AA==' }]]);
});

test('Mozel’s own rules are no extension to the others', async () => {
  const engine = { getAll: (done: Fn) => done([{ id: OWN_RULES_ID }, { id: ID }]), getSelf: () => 'me', setEnabled: () => Promise.resolve('done'), uninstall: () => Promise.resolve('gone') };
  const w = world({ permissions: ['management'] }, { management: engine });
  const management = w.chrome['management']!;
  assert.deepEqual(await (management['getAll'] as Fn)(), [{ id: ID }]);
  assert.equal((management['getSelf'] as Fn)(), 'me');
  assert.equal(await (management['setEnabled'] as Fn)(ID, false), 'done');
  await assert.rejects((management['setEnabled'] as (id: string, on: boolean) => Promise<unknown>)(OWN_RULES_ID, false), /Failed to find/);
  assert.match((await called(w, management, 'uninstall', OWN_RULES_ID)).error!, /Failed to find/);
});
