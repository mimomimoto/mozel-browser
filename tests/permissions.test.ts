// The permission broker's rules (src/main/permissions.ts): who is asked, what is kept, and
// for whom. It has no Electron import at run time; a tab is any object with an id and a URL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { WebContents } from 'electron';
import type { ExternalPrompt, PermissionPrompt } from '../src/shared/ipc.ts';
import { MAX_PENDING_PER_ITEM, PermissionBroker, SCREEN_AFTER_INPUT_MS, TYPED_ORIGIN } from '../src/main/permissions.ts';
import { savesDone } from '../src/main/store.ts';

const tab = (id: number, url: string): WebContents => ({ id, getURL: () => url }) as unknown as WebContents;
/** Lets the save that follows an answer reach the disk. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 30));
/** What was saved has landed: saves of one file go one after another, and two of them outlast a fixed wait on a loaded machine. */
const written = async (file: string) => {
  await settled();
  await savesDone(file);
};
/** An answer reaches whoever asked on the next turn (it travels through a promise). */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** When the user last pressed in each tab's page, as the tab manager hears it (tests set it). */
const presses = new Map<string, number>();

async function make(options: { file?: string; timeoutMs?: number } = {}) {
  const file = options.file ?? path.join(await mkdtemp(path.join(os.tmpdir(), 'mozel-perm-')), 'permissions.json');
  const prompts: PermissionPrompt[] = [];
  const externals: ExternalPrompt[] = [];
  const opened: string[] = [];
  const broker = new PermissionBroker({
    storeFile: file,
    itemIdFor: (contents) => `item-${contents.id}`,
    prompt: (prompt) => prompts.push(prompt),
    dismissPrompt: () => undefined,
    promptExternal: (prompt) => externals.push(prompt),
    dismissExternal: () => undefined,
    openExternal: (url) => {
      opened.push(url);
      return Promise.resolve();
    },
    // No test leaves a prompt open for a minute.
    timeoutMs: options.timeoutMs ?? 200,
    lastInput: (itemId) => presses.get(itemId) ?? 0,
  });
  await broker.load();
  return { broker, prompts, externals, opened, file };
}

test('a link for another app is asked about, and the answer is kept for the site that asked', async () => {
  const { broker, externals, opened, file } = await make();
  const first = broker.requestExternal('zoommtg://join/1', 'item-1', 'https://meet.example');
  assert.equal(externals.length, 1);
  assert.deepEqual({ ...externals[0], requestId: '' }, { requestId: '', itemId: 'item-1', url: 'zoommtg://join/1', origin: 'https://meet.example', rememberable: true });
  assert.deepEqual(opened, [], 'nothing opens before the answer');
  broker.respondExternal(externals[0]!.requestId, true, true);
  assert.equal(await first, true);
  assert.deepEqual(opened, ['zoommtg://join/1']);
  // The same site, the same scheme: no question.
  assert.equal(await broker.requestExternal('zoommtg://join/2', 'item-1', 'https://meet.example'), true);
  assert.equal(externals.length, 1);
  // Another site is asked for itself: one "always" is not a pass for everyone.
  const other = broker.requestExternal('zoommtg://join/3', 'item-2', 'https://evil.example');
  assert.equal(externals.length, 2);
  broker.respondExternal(externals[1]!.requestId, false, false);
  assert.equal(await other, false);
  assert.deepEqual(opened, ['zoommtg://join/1', 'zoommtg://join/2']);
  await written(file);
  const saved = JSON.parse(await readFile(file, 'utf8')) as { version: number; external: Record<string, Record<string, boolean>> };
  assert.equal(saved.version, 2);
  assert.deepEqual(saved.external, { 'https://meet.example': { zoommtg: true } });
  assert.deepEqual(broker.listDecisions().schemes, [{ origin: 'https://meet.example', scheme: 'zoommtg', allowed: true }]);
});

test('a scheme named like something every object has is asked about like any other', async () => {
  // "constructor" is a property of every plain object: a lookup in one found a function there,
  // took it for a remembered yes, and opened the link without a question.
  const { broker, externals, opened } = await make();
  for (const scheme of ['constructor', 'tostring', 'valueof', 'hasownproperty', '__proto__']) {
    const before = externals.length;
    const asked = broker.requestExternal(`${scheme}://launch/me`, 'item-1', `https://${scheme.replace(/_/g, '')}.example`);
    if (scheme === '__proto__') {
      // Not a scheme at all (an underscore): nothing to hand over.
      assert.equal(await asked, false);
      continue;
    }
    assert.equal(externals.length, before + 1, `${scheme}: asked`);
    assert.deepEqual(opened, []);
    broker.respondExternal(externals.at(-1)!.requestId, false, true);
    assert.equal(await asked, false);
  }
  assert.deepEqual(opened, []);
});

test('only what needs another app is handed over; a frame inside a page hands over nothing', async () => {
  const { broker, externals, opened } = await make();
  for (const url of ['https://example.com/', 'http://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'mozel://app/index.html', 'chrome://gpu', 'about:blank', 'not a url', '']) {
    assert.equal(await broker.requestExternal(url, 'item-1', 'https://a.example'), false, url);
  }
  const answers: boolean[] = [];
  broker.handleRequest(tab(1, 'https://a.example/'), 'openExternal', (granted) => answers.push(granted), { isMainFrame: false, externalURL: 'mailto:someone@example.com', requestingUrl: 'https://ads.example/frame' });
  assert.deepEqual(answers, [false]);
  assert.equal(externals.length, 0);
  // The page itself may ask.
  broker.handleRequest(tab(1, 'https://a.example/'), 'openExternal', (granted) => answers.push(granted), { isMainFrame: true, externalURL: 'mailto:someone@example.com', requestingUrl: 'https://a.example/' });
  assert.equal(externals.length, 1);
  assert.equal(externals[0]!.origin, 'https://a.example');
  broker.respondExternal(externals[0]!.requestId, true, false);
  await settled();
  assert.deepEqual(answers, [false, true]);
  assert.deepEqual(opened, ['mailto:someone@example.com']);
});

test('one question at a time: more links of the kind are dropped, a permission shares its answer, a tab has three prompts at most', async () => {
  const { broker, prompts, externals, opened } = await make();
  const first = broker.requestExternal('tel:1', 'item-1', 'https://a.example');
  // A page that fires link after link gets one prompt, and one answer opens one link.
  assert.equal(await broker.requestExternal('tel:2', 'item-1', 'https://a.example'), false);
  assert.equal(await broker.requestExternal('tel:3', 'item-1', 'https://a.example'), false);
  assert.equal(externals.length, 1);
  broker.respondExternal(externals[0]!.requestId, true, false);
  assert.equal(await first, true);
  assert.deepEqual(opened, ['tel:1']);

  const answers: boolean[] = [];
  const page = tab(1, 'https://a.example/');
  broker.handleRequest(page, 'geolocation', (granted) => answers.push(granted), {});
  broker.handleRequest(page, 'geolocation', (granted) => answers.push(granted), {});
  assert.equal(prompts.length, 1, 'the same permission is asked once');
  broker.handleRequest(page, 'notifications', (granted) => answers.push(granted), {});
  broker.handleRequest(page, 'clipboard-read', (granted) => answers.push(granted), {});
  assert.equal(prompts.length, MAX_PENDING_PER_ITEM);
  // The fourth question of this tab is a no; another tab still gets its own.
  broker.handleRequest(page, 'midi', (granted) => answers.push(granted), {});
  await tick();
  assert.deepEqual(answers, [false]);
  assert.equal(prompts.length, MAX_PENDING_PER_ITEM);
  broker.handleRequest(tab(2, 'https://b.example/'), 'midi', (granted) => answers.push(granted), {});
  assert.equal(prompts.length, MAX_PENDING_PER_ITEM + 1);
  broker.respond(prompts[0]!.requestId, true, false);
  await tick();
  assert.deepEqual(answers, [false, true, true], 'both callers of the one geolocation prompt hear yes');
  // A tab that goes away takes its questions with it.
  broker.dismissForItem('item-1');
  broker.dismissForItem('item-2');
  await tick();
  assert.deepEqual(answers, [false, true, true, false, false, false]);
});

test('permissions: policy first, then what the origin was told, then the question', async () => {
  const { broker, prompts } = await make();
  const answers: boolean[] = [];
  const page = tab(1, 'https://a.example/');
  broker.handleRequest(page, 'fullscreen', (granted) => answers.push(granted), {});
  broker.handleRequest(page, 'hid', (granted) => answers.push(granted), {});
  broker.handleRequest(tab(3, 'file:///Users/x/page.html'), 'geolocation', (granted) => answers.push(granted), {});
  assert.deepEqual(answers, [true, false, false]);
  assert.equal(prompts.length, 0);
  // A frame of another site is asked about under its own name.
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { requestingUrl: 'https://call.example/frame', mediaTypes: ['video', 'audio'] });
  assert.deepEqual({ ...prompts[0], requestId: '' }, { requestId: '', itemId: 'item-1', origin: 'https://call.example', permission: 'media', detail: 'video, audio', rememberable: true });
  broker.respond(prompts[0]!.requestId, true, true);
  await tick();
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { requestingUrl: 'https://call.example/other', mediaTypes: ['audio'] });
  // A request for a device that names none is refused (Electron always names them).
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { requestingUrl: 'https://call.example/other' });
  assert.deepEqual(answers, [true, false, false, true, true, false]);
  assert.equal(prompts.length, 1);
  assert.equal(broker.check('media', 'https://call.example'), true);
  assert.equal(broker.check('media', 'https://a.example'), false);
  assert.equal(broker.check('constructor', 'https://call.example'), false);
  // Asked every time, whatever was answered before.
  broker.handleRequest(page, 'pointerLock', (granted) => answers.push(granted), {});
  assert.equal(prompts[1]!.rememberable, false);
  broker.respond(prompts[1]!.requestId, true, true);
  broker.handleRequest(page, 'pointerLock', (granted) => answers.push(granted), {});
  assert.equal(prompts.length, 3);
  broker.respond(prompts[2]!.requestId, false, false);
  assert.deepEqual(broker.decisionsFor('https://call.example'), [
    { permission: 'microphone', allowed: true },
    { permission: 'camera', allowed: true },
  ]);
});

test('a camera and a microphone are decided apart: a yes to one is never a yes to the other', async () => {
  const { broker, prompts } = await make();
  const answers: boolean[] = [];
  const page = tab(1, 'https://call.example/');
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { mediaTypes: ['audio'] });
  broker.respond(prompts[0]!.requestId, true, true);
  await tick();
  // The camera is asked for by itself, and so is a request for both while only one of them is the site's.
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { mediaTypes: ['video'] });
  assert.equal(prompts.length, 2);
  assert.equal(prompts[1]!.detail, 'video');
  broker.respond(prompts[1]!.requestId, false, true);
  await tick();
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { mediaTypes: ['audio', 'video'] });
  assert.equal(prompts.length, 2, 'a remembered no for one of them is a no for both together');
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { mediaTypes: ['audio'] });
  await tick();
  assert.deepEqual(answers, [true, false, false, true]);
  // A check names its device, or none while a stream is open (either one counts then).
  assert.equal(broker.check('media', 'https://call.example', {}, null, 'audio'), true);
  assert.equal(broker.check('media', 'https://call.example', {}, null, 'video'), false);
  assert.equal(broker.check('media', 'https://call.example'), true);
});

test('an answer kept under "media" before the two were apart: a no stands for both, a yes for neither', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-perm-'));
  const file = path.join(dir, 'permissions.json');
  await writeFile(file, JSON.stringify({ version: 2, origins: { 'https://yes.example': { media: true, geolocation: true }, 'https://no.example': { media: false } }, external: {} }));
  const { broker } = await make({ file });
  assert.deepEqual(broker.listDecisions().origins, [
    { origin: 'https://yes.example', permission: 'geolocation', allowed: true },
    { origin: 'https://no.example', permission: 'microphone', allowed: false },
    { origin: 'https://no.example', permission: 'camera', allowed: false },
  ]);
});

test('a yes that is not remembered holds for the page while it stays, and goes with it', async () => {
  const { broker, prompts } = await make();
  const answers: boolean[] = [];
  const page = tab(1, 'https://call.example/');
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { mediaTypes: ['audio'] });
  broker.respond(prompts[0]!.requestId, true, false);
  await tick();
  // The same page asks again: no question, and its checks say yes (the devices have names, the query says granted).
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { mediaTypes: ['audio'] });
  assert.equal(prompts.length, 1);
  assert.equal(broker.check('media', 'https://call.example', {}, page, 'audio'), true);
  // Not for another tab of the site, not for the camera, and nothing is written.
  assert.equal(broker.check('media', 'https://call.example', {}, tab(2, 'https://call.example/'), 'audio'), false);
  assert.equal(broker.check('media', 'https://call.example', {}, page, 'video'), false);
  assert.deepEqual(broker.listDecisions().origins, []);
  // The tab leaves the page: asked again.
  broker.dismissForItem('item-1');
  assert.equal(broker.check('media', 'https://call.example', {}, page, 'audio'), false);
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { mediaTypes: ['audio'] });
  assert.equal(prompts.length, 2);
  // Asked every time where the permission is (the screen, right after a press), and in a private space.
  presses.set('item-1', Date.now());
  broker.respond(prompts[1]!.requestId, true, false);
  broker.handleRequest(page, 'display-capture', (granted) => answers.push(granted), { mediaTypes: ['video'] });
  broker.respond(prompts[2]!.requestId, true, false);
  await tick();
  broker.handleRequest(page, 'display-capture', (granted) => answers.push(granted), { mediaTypes: ['video'] });
  assert.equal(prompts.length, 4);
  broker.respond(prompts[3]!.requestId, false, false);
  const secret = tab(9, 'https://call.example/');
  broker.handleRequest(secret, 'media', (granted) => answers.push(granted), { mediaTypes: ['audio'] }, { private: true });
  broker.respond(prompts[4]!.requestId, true, false);
  await tick();
  broker.handleRequest(secret, 'media', (granted) => answers.push(granted), { mediaTypes: ['audio'] }, { private: true });
  assert.equal(prompts.length, 6);
  assert.equal(broker.check('media', 'https://call.example', { private: true }, secret, 'audio'), false);
  broker.respond(prompts[5]!.requestId, false, false);
  await tick();
  assert.deepEqual(answers, [true, true, true, true, false, true, false]);
});

test('a camera or a microphone the user allowed waits for the system’s leave; refused there, the page gets nothing', async () => {
  const asked: Array<[string[], string | null]> = [];
  let system = false;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-perm-'));
  const prompts: PermissionPrompt[] = [];
  const broker = new PermissionBroker({
    storeFile: path.join(dir, 'permissions.json'),
    itemIdFor: (contents) => `item-${contents.id}`,
    prompt: (prompt) => prompts.push(prompt),
    dismissPrompt: () => undefined,
    promptExternal: () => undefined,
    dismissExternal: () => undefined,
    openExternal: () => Promise.resolve(),
    timeoutMs: 200,
    systemAllows: (mediaTypes, itemId) => {
      asked.push([mediaTypes, itemId]);
      return Promise.resolve(system);
    },
  });
  const answers: boolean[] = [];
  const page = tab(1, 'https://call.example/');
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { mediaTypes: ['audio'] });
  assert.deepEqual(asked, [], 'nothing is asked of the system before the user');
  broker.respond(prompts[0]!.requestId, true, false);
  await tick();
  await tick();
  assert.deepEqual(asked, [[['audio'], 'item-1']]);
  assert.deepEqual(answers, [false]);
  // Allowed there: the stream comes. A no of the user's asks the system nothing; nor does another permission.
  system = true;
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { mediaTypes: ['audio'] });
  await tick();
  await tick();
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { mediaTypes: ['video'] });
  broker.respond(prompts[1]!.requestId, false, false);
  broker.handleRequest(page, 'geolocation', (granted) => answers.push(granted), {});
  broker.respond(prompts[2]!.requestId, true, false);
  await tick();
  await tick();
  assert.deepEqual(answers, [false, true, false, true]);
  assert.equal(asked.length, 2);
});

test('a private space: asked every time, nothing kept, and what was allowed elsewhere does not count', async () => {
  const { broker, prompts, externals, file } = await make();
  const answers: boolean[] = [];
  const page = tab(1, 'https://a.example/');
  broker.handleRequest(page, 'geolocation', (granted) => answers.push(granted), {});
  broker.respond(prompts[0]!.requestId, true, true);
  await tick();
  const kept = broker.requestExternal('tel:1', 'item-1', 'https://a.example');
  broker.respondExternal(externals[0]!.requestId, true, true);
  await kept;
  await written(file);
  const before = await readFile(file, 'utf8');

  const secret = tab(9, 'https://a.example/');
  broker.handleRequest(secret, 'geolocation', (granted) => answers.push(granted), {}, { private: true });
  assert.equal(prompts.length, 2, 'the remembered yes is not used');
  assert.equal(prompts[1]!.rememberable, false);
  assert.equal(broker.check('geolocation', 'https://a.example', { private: true }), false);
  // "Remember" from a private space is not honoured even when asked for.
  broker.respond(prompts[1]!.requestId, false, true);
  await tick();
  const again = broker.requestExternal('tel:2', 'item-9', 'https://a.example', { private: true });
  assert.equal(externals.length, 2);
  assert.equal(externals[1]!.rememberable, false);
  broker.respondExternal(externals[1]!.requestId, false, true);
  assert.equal(await again, false);
  await written(file);
  assert.equal(await readFile(file, 'utf8'), before, 'the file is untouched');
  assert.equal(broker.check('geolocation', 'https://a.example'), true, 'and the answer outside is as it was');
  assert.deepEqual(answers, [true, false]);
});

test('the file: version 1 keeps its permissions and asks again about schemes; damage is left out', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-perm-'));
  const file = path.join(dir, 'permissions.json');
  await writeFile(file, JSON.stringify({ version: 1, origins: { 'https://a.example': { geolocation: true, media: 'yes' }, 'https://b.example': 'all', 'https://c.example': { notifications: false } }, externalSchemes: { zoommtg: true, tel: false } }));
  const one = await make({ file });
  assert.deepEqual(one.broker.listDecisions(), {
    origins: [
      { origin: 'https://a.example', permission: 'geolocation', allowed: true },
      { origin: 'https://c.example', permission: 'notifications', allowed: false },
    ],
    schemes: [],
  });
  const asked = one.broker.requestExternal('zoommtg://x', 'item-1', 'https://a.example');
  assert.equal(one.externals.length, 1, 'the old "always, for every site" is gone');
  one.broker.respondExternal(one.externals[0]!.requestId, true, true);
  await asked;
  await written(file);
  // What was written reads back.
  const two = await make({ file });
  assert.deepEqual(two.broker.listDecisions().schemes, [{ origin: 'https://a.example', scheme: 'zoommtg', allowed: true }]);
  assert.equal(two.broker.listDecisions().origins.length, 2);
  // Not a decisions file at all.
  for (const junk of ['[]', '{"version":3,"origins":{}}', '{"version":2,"origins":[1,2],"external":"x"}', 'not json']) {
    await writeFile(file, junk);
    assert.deepEqual((await make({ file })).broker.listDecisions(), { origins: [], schemes: [] }, junk);
  }
});

test('forgetting: one scheme of one origin, or an origin with all it had; no answer is a no', async () => {
  const { broker, prompts, externals } = await make({ timeoutMs: 40 });
  const answers: boolean[] = [];
  const page = tab(1, 'https://a.example/');
  broker.handleRequest(page, 'geolocation', (granted) => answers.push(granted), {});
  broker.respond(prompts[0]!.requestId, true, true);
  for (const [url, origin] of [['tel:1', 'https://a.example'], ['mailto:x@example.com', 'https://a.example'], ['tel:1', TYPED_ORIGIN]] as const) {
    const asked = broker.requestExternal(url, 'item-1', origin);
    broker.respondExternal(externals.at(-1)!.requestId, true, true);
    await asked;
  }
  assert.equal(broker.listDecisions().schemes.length, 3);
  broker.resetScheme('tel', 'https://a.example');
  assert.deepEqual(broker.listDecisions().schemes.map((s) => `${s.scheme} ${s.origin}`), ['mailto https://a.example', 'tel typed']);
  broker.resetOrigin('https://a.example');
  assert.deepEqual(broker.listDecisions(), { origins: [], schemes: [{ origin: TYPED_ORIGIN, scheme: 'tel', allowed: true }] });
  // A question that nobody has seen yet (its tab is behind another) is not counted down.
  broker.handleRequest(page, 'geolocation', (granted) => answers.push(granted), {});
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.deepEqual(answers, [true]);
  // On screen and nobody answers: it goes away as a no, and nothing is kept.
  broker.seen(prompts.at(-1)!.requestId);
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.deepEqual(answers, [true, false]);
  assert.equal(broker.check('geolocation', 'https://a.example'), false);
});

test('the screen, asked for with no press in the page a moment before, is refused without a question', async () => {
  let now = 1_000_000;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-perm-'));
  const prompts: PermissionPrompt[] = [];
  const pressed = new Map<string, number>();
  const broker = new PermissionBroker({
    storeFile: path.join(dir, 'permissions.json'),
    itemIdFor: (contents) => `item-${contents.id}`,
    prompt: (prompt) => prompts.push(prompt),
    dismissPrompt: () => undefined,
    promptExternal: () => undefined,
    dismissExternal: () => undefined,
    openExternal: () => Promise.resolve(),
    timeoutMs: 200,
    lastInput: (itemId) => pressed.get(itemId) ?? 0,
    now: () => now,
  });
  const answers: boolean[] = [];
  const page = tab(1, 'https://meet.example/');
  // Never pressed: no question, a no (getUserMedia with chromeMediaSource asks this way, by itself).
  broker.handleRequest(page, 'display-capture', (granted) => answers.push(granted), { mediaTypes: ['video'] });
  assert.equal(prompts.length, 0);
  // Pressed a moment ago (getDisplayMedia always is): asked.
  pressed.set('item-1', now - 1_000);
  broker.handleRequest(page, 'display-capture', (granted) => answers.push(granted), { mediaTypes: ['video'] });
  assert.equal(prompts.length, 1);
  broker.respond(prompts[0]!.requestId, true, false);
  await tick();
  // Five seconds on, the press no longer counts; a request with no tab never does.
  now += SCREEN_AFTER_INPUT_MS;
  broker.handleRequest(page, 'display-capture', (granted) => answers.push(granted), { mediaTypes: ['video'] });
  broker.handleRequest(tab(2, 'https://meet.example/'), 'display-capture', (granted) => answers.push(granted), { mediaTypes: ['video'] });
  assert.equal(prompts.length, 1);
  // The camera and the microphone are asked with no press, as before.
  broker.handleRequest(page, 'media', (granted) => answers.push(granted), { mediaTypes: ['audio'] });
  assert.equal(prompts.length, 2);
  broker.respond(prompts[1]!.requestId, true, false);
  await tick();
  assert.deepEqual(answers, [false, true, false, false, true]);
});
