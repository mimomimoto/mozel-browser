// The security-key card: what is said while a page waits for a key and after
// (src/shared/webauthn.ts), and the page's part that notes the request (src/shared/webauthn-page.ts),
// run here against a stand-in of the page's world.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { firstFocus, questionSchema } from '../src/shared/ask.ts';
import { plain } from './helpers/ask-words.ts';
import { accountQuestion, busyQuestion, chosenAccount, insertQuestion, keyAskId, keyFailureQuestion, MOST_ACCOUNTS, needsVerification, noticeQuestion, outcome, pinQuestion, secureOrigin, timedOut, touchQuestion, waitingQuestion, type KeyRequest } from '../src/shared/webauthn.ts';
import { cancelScript, decideScript, holdScript, readNotes, resultScript, waitScript, watchScript } from '../src/shared/webauthn-page.ts';
import { readKeyOptions, toBase64url } from '../src/shared/webauthn-request.ts';

const SITE = 'https://bank.example';
const signIn: KeyRequest = { kind: 'get', uv: 'preferred', discoverable: false, timeout: 60_000 };
const passkey: KeyRequest = { kind: 'get', uv: 'preferred', discoverable: true, timeout: null };
const register: KeyRequest = { kind: 'create', uv: 'discouraged', discoverable: false, timeout: 60_000 };
const savePasskey: KeyRequest = { kind: 'create', uv: 'preferred', discoverable: true, timeout: 60_000 };

test('a request needs the key to verify its user where Chromium asks that of it: a passkey on the key, or the page requires it', () => {
  assert.equal(needsVerification(signIn), false, 'a key after a password: a touch');
  assert.equal(needsVerification({ ...signIn, uv: 'required' }), true);
  assert.equal(needsVerification(passkey), true, 'a sign-in with no list of keys, whatever the page says');
  assert.equal(needsVerification(register), false);
  assert.equal(needsVerification(savePasskey), true);
});

test('time ran out when the request ended as Chromium’s clock for it did: the page’s own time, or Chromium’s bounds of it', () => {
  assert.equal(timedOut(2_000, 2_010), true, 'the testing API keeps the page’s time');
  assert.equal(timedOut(60_000, 180_040), true, 'a real key waits three minutes at least');
  assert.equal(timedOut(60_000, 70_000), false, 'a key that answered between the two');
  assert.equal(timedOut(null, 300_000), false, 'no time named: twenty hours');
  assert.equal(timedOut(60_000, 400), false);
});

test('what follows the end of a request: a word where the user should hear of it, nothing where it went through or the user ended it', () => {
  const end = (over: Partial<Parameters<typeof outcome>[0]>) => outcome({ request: signIn, how: 'error', name: 'NotAllowedError', elapsedMs: 4_000, shown: true, needsPin: false, byUser: false, ...over });
  assert.equal(end({ how: 'ok', name: null }), null);
  assert.equal(end({ byUser: true }), null, 'Cancel on the card');
  assert.equal(end({ how: 'cancelled', name: null }), null);
  assert.equal(end({ shown: false }), null, 'its card never was on screen: the page says what it says');
  assert.equal(end({ name: 'AbortError' }), null, 'the page ended it itself');
  assert.equal(end({ name: 'SecurityError' }), null);
  assert.equal(end({ needsPin: true }), 'pin', 'Electron said the key wants its PIN');
  assert.equal(end({ needsPin: true, elapsedMs: 60_000 }), 'pin', 'the PIN is said, not the time');
  assert.equal(end({ elapsedMs: 60_100 }), 'timeout');
  assert.equal(end({ request: passkey }), 'unverified', 'a key with a PIN only fails after the touch');
  assert.equal(end({}), 'unknown-key');
  assert.equal(end({ request: register }), 'not-registered');
  assert.equal(end({ request: register, name: 'InvalidStateError' }), 'registered');
  assert.equal(end({ name: 'InvalidStateError' }), null, 'a sign-in has no such end');
});

test('while the key waits: the card says what the site asks and how, takes the keyboard to Cancel, and offers the default browser where that is another app', () => {
  const there = { onKey: true, noKey: false };
  const words = (request: KeyRequest, noKey = false) => plain(waitingQuestion(request, SITE, { elsewhere: false, onKey: true, noKey }).detail ?? []);
  assert.equal(words(signIn), 'bank.example asks for your security key. Touch it when it blinks.');
  assert.equal(words(passkey), 'bank.example asks for a passkey on your security key. Touch it when it blinks.');
  assert.equal(words(register), 'bank.example wants to register your security key. Touch it when it blinks.');
  assert.equal(words(savePasskey), 'bank.example wants to save a passkey on your security key. Touch it when it blinks.');
  // None is plugged in: that comes first, and a key that wants its PIN is asked for it before any touch.
  assert.equal(words(signIn, true), 'bank.example asks for your security key. Plug it in, and touch it when it blinks.');
  assert.deepEqual(waitingQuestion(signIn, SITE, { elsewhere: false, onKey: true, noKey: true }).title, ['Insert your security key']);
  assert.equal(plain(waitingQuestion(signIn, 'http://localhost:4100', { elsewhere: false, ...there }).detail ?? []).startsWith('http://localhost:4100 asks'), true, 'http is said');
  const q = waitingQuestion(passkey, SITE, { elsewhere: true, ...there });
  assert.deepEqual(q.title, ['Touch your security key']);
  assert.equal(q.note, 'Passkeys on this Mac or a phone can’t be used in Mozel yet.', 'a key that asks for its PIN can be used: Mozel asks for the PIN itself');
  assert.equal(waitingQuestion(signIn, SITE, { elsewhere: true, ...there }).note, null, 'a touch is all it needs');
  assert.deepEqual(q.actions.map((a) => [a.label, a.role]), [['Cancel', 'out'], ['Open in Default Browser', 'other']]);
  assert.deepEqual(waitingQuestion(signIn, SITE, { elsewhere: false, ...there }).actions.map((a) => a.label), ['Cancel']);
  assert.equal(firstFocus(q, false), 'out', 'the page waits on the user: Escape cancels');
  assert.deepEqual(questionSchema.parse(q), q);
});

test('a passkey of this Mac or a phone: the card says Mozel cannot use it, and asks for no touch', () => {
  const signIn = waitingQuestion({ kind: 'get', uv: 'required', discoverable: false, timeout: null }, SITE, { elsewhere: true, onKey: false, noKey: true });
  assert.deepEqual(signIn.title, ['Mozel can’t use this passkey yet']);
  assert.equal(plain(signIn.detail ?? []), 'bank.example asks for a passkey kept on this Mac or a phone. Cancel and use another way, or open the page in your default browser.');
  assert.deepEqual(signIn.actions.map((a) => a.label), ['Cancel', 'Open in Default Browser']);
  assert.equal(firstFocus(signIn, false), 'out');
  const save = waitingQuestion({ kind: 'create', uv: 'required', discoverable: true, timeout: null }, SITE, { elsewhere: false, onKey: false, noKey: false });
  assert.equal(plain(save.detail ?? []), 'bank.example wants to save a passkey on this Mac. Cancel and use another way.');
  for (const q of [signIn, save]) assert.doesNotThrow(() => questionSchema.parse(q), 'the ask card takes it');
});

test('a key with several accounts for the site: a row for each, its own name under the name it shows, twelve at most', () => {
  const q = accountQuestion(SITE, [{ name: 'mina@bank.example', displayName: 'Mina' }, { name: 'ren@bank.example', displayName: 'ren@bank.example' }, {}]);
  assert.deepEqual(q.choices, [
    { id: 'account-0', label: 'Mina', detail: 'mina@bank.example' },
    { id: 'account-1', label: 'ren@bank.example' },
    { id: 'account-2', label: 'Account 3' },
  ]);
  assert.equal(plain(q.detail ?? []), 'Your security key keeps more than one for bank.example.');
  // The key's own order is its own (random for a virtual key): the rows go by name, each keeping its place in the list as its id.
  assert.deepEqual(accountQuestion(SITE, [{}, { displayName: 'ren' }, { displayName: 'Mina' }]).choices?.map((c) => [c.id, c.label]), [['account-2', 'Mina'], ['account-1', 'ren'], ['account-0', 'Account 1']]);
  assert.deepEqual(q.actions.map((a) => a.id), ['cancel']);
  assert.deepEqual(questionSchema.parse(q), q);
  const many = accountQuestion(SITE, Array.from({ length: 20 }, (_, n) => ({ name: `u${n}` })));
  assert.equal(many.choices?.length, MOST_ACCOUNTS);
  assert.deepEqual(questionSchema.parse(many), many);
  assert.throws(() => questionSchema.parse({ ...q, choices: [...(many.choices ?? []), { id: 'account-12', label: 'x' }] }), 'no more rows than the card holds');
  assert.equal(chosenAccount('account-1', 3), 1);
  assert.equal(chosenAccount('account-3', 3), null, 'no such account');
  assert.equal(chosenAccount('cancel', 3), null);
  assert.equal(chosenAccount('account-01x', 3), null);
});

test('after the end: a PIN or a key that could not verify is said with the default browser, the rest with OK', () => {
  const q = noticeQuestion('pin', SITE, { elsewhere: true });
  assert.deepEqual(q.title, ['This security key needs its PIN']);
  assert.equal(plain(q.detail ?? []), 'Mozel couldn’t ask for its PIN here, so bank.example got no answer. Sign in another way, or open the page in your default browser.');
  assert.deepEqual(q.actions.map((a) => [a.label, a.role]), [['Not Now', 'out'], ['Open in Default Browser', 'go']]);
  assert.equal(firstFocus(q, false), 'out');
  const here = noticeQuestion('unverified', SITE, { elsewhere: false });
  assert.equal(plain(here.detail ?? []), 'It may not be registered with bank.example. Sign in another way.');
  assert.deepEqual(here.actions.map((a) => a.label), ['OK'], 'Mozel is the default browser: nowhere else to go');
  assert.deepEqual(noticeQuestion('timeout', SITE, { elsewhere: true }).actions.map((a) => a.label), ['OK']);
  assert.equal(plain(noticeQuestion('timeout', SITE, { elsewhere: true }).detail ?? []), 'bank.example stopped waiting for your security key.');
  for (const notice of ['pin', 'unverified', 'unknown-key', 'not-registered', 'timeout', 'registered'] as const) {
    const each = noticeQuestion(notice, SITE, { elsewhere: true });
    assert.deepEqual(questionSchema.parse(each), each, notice);
    assert.equal(each.kind, 'notice');
  }
  assert.equal(keyAskId(17), 'webauthn-17');
});

test('the watcher runs where WebAuthn runs: https, or this machine', () => {
  assert.equal(secureOrigin('https://bank.example'), true);
  assert.equal(secureOrigin('http://localhost:4100'), true);
  assert.equal(secureOrigin('http://127.0.0.1'), true);
  assert.equal(secureOrigin('http://bank.example'), false);
  assert.equal(secureOrigin('null'), false);
  assert.equal(secureOrigin('file://'), false);
  assert.equal(secureOrigin('https://bank.example/path'), false);
});

test('what the page’s world sends is taken only in its shape', () => {
  const start = { t: 'start', id: 1, kind: 'get', uv: 'required', discoverable: true, timeout: 30_000, options: null, hold: true };
  assert.deepEqual(readNotes([start, { t: 'end', id: 1, how: 'error', name: 'NotAllowedError', wait: true, after: 900 }]), [start, { t: 'end', id: 1, how: 'error', name: 'NotAllowedError', wait: true, after: 900 }]);
  assert.deepEqual(readNotes([{ t: 'end', id: 1, how: 'error', name: null }, { t: 'abort', id: 3 }]), [{ t: 'end', id: 1, how: 'error', name: null, wait: false, after: 0 }, { t: 'abort', id: 3 }], 'no word to wait means no wait');
  for (const after of ['900', -1, NaN, Infinity, 1e12]) assert.equal((readNotes([{ t: 'end', id: 1, how: 'error', name: null, after }])[0] as { after: number }).after, 0, 'a time that is none counts as refused at once');
  assert.deepEqual(readNotes(null), []);
  assert.deepEqual(readNotes({ 0: start }), []);
  assert.deepEqual(readNotes([{ ...start, kind: 'delete' }, { ...start, id: 0 }, { ...start, id: 1.5 }, { ...start, uv: 'always' }, { ...start, timeout: -1 }, { ...start, discoverable: 'yes' }]), []);
  assert.deepEqual(readNotes([{ t: 'end', id: 2, how: 'error', name: '<img src=x>' }, { t: 'end', id: 2, how: 'later', name: null }]), []);
  assert.equal(readNotes(Array.from({ length: 500 }, () => start)).length, 20, 'a page cannot send main more than a handful at once');
  assert.deepEqual(readNotes([{ ...start, timeout: null, extra: 'x' }]), [{ ...start, timeout: null }], 'only what main reads is kept');
  assert.deepEqual(readNotes([{ ...start, hold: 'yes' }]), [{ ...start, hold: false }], 'a call that waits says so plainly');
});

// ----- the page's part, in a stand-in of a page's world --------------------------------------------

interface World {
  run: (code: string) => unknown;
  calls: Array<{ name: string; options: Record<string, unknown> }>;
  settle: (index: number, how: 'ok' | Error) => void;
  context: Record<string, unknown>;
}

function world(): World {
  const calls: World['calls'] = [];
  const pending: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];
  class CredentialsContainer {
    create(options: Record<string, unknown>): Promise<unknown> {
      return this.call('create', options);
    }
    get(options: Record<string, unknown>): Promise<unknown> {
      return this.call('get', options);
    }
    call(name: string, options: Record<string, unknown>): Promise<unknown> {
      calls.push({ name, options });
      return new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
        const signal = options['signal'] as AbortSignal | undefined;
        signal?.addEventListener('abort', () => reject(new DOMException('signal is aborted without reason', 'AbortError')));
      });
    }
  }
  const document = new EventTarget();
  const context: Record<string, unknown> = { document, CustomEvent, CredentialsContainer, PublicKeyCredential: function PublicKeyCredential() {}, AbortController, AbortSignal, DOMException, Reflect, Object, Proxy, Promise, Map, Math, Array, String, JSON, ArrayBuffer, Uint8Array, btoa, atob, setTimeout };
  context['globalThis'] = context;
  context['credentials'] = new CredentialsContainer();
  vm.createContext(context);
  return {
    run: (code) => vm.runInContext(code, context) as unknown,
    calls,
    settle: (index, how) => (how === 'ok' ? pending[index]!.resolve('credential') : pending[index]!.reject(how)),
    context,
  };
}

const NONCE = 'mozel-test';
/** What came out of the stand-in world, in this world's objects (its prototypes are its own). */
const here = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;
/** Notes of the watcher without how long the browser had each request, which is only seen to be a time. */
const timeless = (notes: unknown): unknown =>
  (here(notes) as Array<{ after?: number }>).map(({ after, ...note }) => {
    if (after !== undefined) assert.ok(after >= 0 && after < 1_000, 'how long the browser had it');
    return note;
  });

test('the watcher in a page: notes a modal request and its end, passes the page’s call through, and is put once', async () => {
  const w = world();
  assert.equal(w.run(watchScript(NONCE, 'doc1')), 'set');
  assert.equal(w.run(watchScript(NONCE, 'doc2')), 'again', 'a second time in the same document changes nothing');
  const asked = w.run(waitScript(NONCE, 'doc1')) as Promise<unknown>;
  const result = w.run(`credentials.get({ publicKey: { challenge: 1, userVerification: 'required', allowCredentials: [{ id: 1 }], timeout: 9000 }, extra: 'kept' })`) as Promise<unknown>;
  assert.deepEqual(here(await asked), [{ t: 'start', id: 1, hold: false, kind: 'get', uv: 'required', discoverable: false, timeout: 9000, options: null }]);
  const passed = w.calls[0]!.options;
  assert.equal(passed['extra'], 'kept', 'what the page passed goes through');
  assert.ok(passed['signal'] instanceof AbortSignal, 'with Mozel’s signal beside it');
  w.settle(0, 'ok');
  assert.equal(await result, 'credential');
  assert.deepEqual(timeless(await (w.run(waitScript(NONCE, 'doc1')))), [{ t: 'end', id: 1, how: 'ok', name: null, wait: false }]);
  assert.equal(w.run(waitScript(NONCE, 'another-document')), null, 'a poll for another document ends');
});

test('the watcher: Cancel aborts the request and the page is told it was not allowed; the page’s own errors and other requests pass by', async () => {
  const w = world();
  w.run(watchScript(NONCE, 'doc'));
  const result = w.run(`credentials.create({ publicKey: { authenticatorSelection: { residentKey: 'required' } } })`) as Promise<unknown>;
  assert.equal(w.run(cancelScript(NONCE, 'other', 1)), false, 'only with this document’s mark');
  assert.equal(w.run(cancelScript(NONCE, 'doc', 1)), true);
  await assert.rejects(result, (error: Error) => error.name === 'NotAllowedError');
  assert.deepEqual(timeless(await (w.run(waitScript(NONCE, 'doc')))), [
    { t: 'start', id: 1, hold: false, kind: 'create', uv: 'preferred', discoverable: true, timeout: null, options: null },
    { t: 'end', id: 1, how: 'cancelled', name: null, wait: false },
  ]);
  assert.equal(w.run(cancelScript(NONCE, 'doc', 1)), false, 'it is over');
  const failed = w.run(`credentials.get({ publicKey: {} })`) as Promise<unknown>;
  w.settle(1, Object.assign(new Error('x'), { name: 'NotAllowedError' }));
  await assert.rejects(failed, (error: Error) => error.name === 'NotAllowedError');
  w.run(`credentials.get({ password: true }); null`);
  assert.equal(w.calls.length, 3, 'every call reaches the browser');
  assert.equal(w.calls[2]!.options['signal'], undefined, 'one for something else is left as the page made it');
  assert.deepEqual(timeless(await (w.run(waitScript(NONCE, 'doc')))), [
    { t: 'start', id: 2, hold: false, kind: 'get', uv: 'preferred', discoverable: true, timeout: null, options: null },
    { t: 'end', id: 2, how: 'error', name: 'NotAllowedError', wait: false },
  ]);
});

test('a page’s quiet request, for a list of passkeys Mozel does not have, reaches no key: it waits until the page gives up', async () => {
  const w = world();
  w.run(watchScript(NONCE, 'doc'));
  w.run(`globalThis.own = new AbortController(); globalThis.r = credentials.get({ mediation: 'conditional', signal: own.signal, publicKey: { challenge: new Uint8Array(32) } }); globalThis.end = null; r.then(() => { end = 'answered'; }, (e) => { end = e.name; }); null`);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(w.context['end'], null, 'pending');
  // The page's button: its own request goes its way, beside the quiet one or after it.
  w.run(`credentials.get({ publicKey: {} }); null`);
  assert.equal(w.calls.length, 1, 'only that one reaches the browser');
  assert.equal(w.calls[0]!.options['mediation'], undefined);
  w.run(`own.abort()`);
  await assert.rejects(w.context['r'] as Promise<unknown>, (error: Error) => error.name === 'AbortError');
  await assert.rejects(w.run(`credentials.get({ mediation: 'conditional', signal: AbortSignal.abort(), publicKey: {} })`) as Promise<unknown>, (error: Error) => error.name === 'AbortError');
  // Nothing at hand at once, and no password manager that makes a passkey quietly.
  await assert.rejects(w.run(`credentials.get({ mediation: 'immediate', publicKey: {} })`) as Promise<unknown>, (error: Error) => error.name === 'NotAllowedError');
  await assert.rejects(w.run(`credentials.create({ mediation: 'conditional', publicKey: {} })`) as Promise<unknown>, (error: Error) => error.name === 'NotAllowedError');
  assert.equal(w.calls.length, 1);
  assert.deepEqual((here(await (w.run(waitScript(NONCE, 'doc')))) as Array<{ t: string; id: number }>).map((n) => [n.t, n.id]), [['start', 1]], 'main hears of the button’s alone');
});

test('a page is told that there is no such list, so that it offers its button', async () => {
  const w = world();
  w.run(`PublicKeyCredential.isConditionalMediationAvailable = () => Promise.resolve(true); PublicKeyCredential.getClientCapabilities = () => Promise.resolve({ conditionalGet: true, conditionalCreate: true, immediateGet: true, hybridTransport: true, relatedOrigins: true }); null`);
  w.run(watchScript(NONCE, 'doc'));
  assert.equal(await w.run(`PublicKeyCredential.isConditionalMediationAvailable()`), false);
  assert.deepEqual(here(await w.run(`PublicKeyCredential.getClientCapabilities()`)), { conditionalGet: false, conditionalCreate: false, immediateGet: false, hybridTransport: true, relatedOrigins: true });
  const older = world();
  older.run(watchScript(NONCE, 'doc'));
  assert.equal(older.run(`typeof PublicKeyCredential.getClientCapabilities`), 'undefined', 'nothing is added where there was none');
});

test('the watcher stays out of a page without WebAuthn, and keeps the page’s own abort', async () => {
  const w = world();
  delete w.context['PublicKeyCredential'];
  assert.equal(w.run(watchScript(NONCE, 'doc')), 'none');
  const v = world();
  v.run(watchScript(NONCE, 'doc'));
  v.run(`globalThis.own = new AbortController(); globalThis.r = credentials.get({ publicKey: {}, signal: own.signal }); null`);
  v.run(`own.abort()`);
  await assert.rejects(v.context['r'] as Promise<unknown>, (error: Error) => error.name === 'AbortError', 'the page’s abort stays the page’s');
});

// ----- Mozel's own path: a key that needs its PIN ---------------------------------------------------

test('the watcher writes a request’s options as Mozel’s own path reads them, byte strings in base64url', async () => {
  const w = world();
  w.run(watchScript(NONCE, 'doc'));
  const asked = w.run(waitScript(NONCE, 'doc')) as Promise<unknown>;
  w.run(`credentials.get({ publicKey: { challenge: new Uint8Array(32).fill(7), rpId: 'bank.example', userVerification: 'required', allowCredentials: [{ type: 'public-key', id: new Uint8Array([1, 2, 3]).buffer, transports: ['usb', 'warp'] }], timeout: 60000 } }); null`);
  const [start] = here(await asked) as Array<{ options: unknown }>;
  const options = readKeyOptions(start!.options);
  assert.ok(options && options.kind === 'get');
  assert.deepEqual([...options.challenge], Array(32).fill(7));
  assert.equal(options.rpId, 'bank.example');
  assert.deepEqual(options.allow.map((c) => [[...c.id], c.transports]), [[[1, 2, 3], ['usb']]], 'an unknown transport is dropped');
  assert.equal(options.uv, 'required');
  assert.equal(options.appid, null);
  const old = world();
  old.run(watchScript(NONCE, 'doc'));
  const old1 = old.run(waitScript(NONCE, 'doc')) as Promise<unknown>;
  old.run(`credentials.get({ publicKey: { challenge: new Uint8Array(8), allowCredentials: [], extensions: { appid: 'https://bank.example/u2f', txAuthSimple: 'x' } } }); null`);
  const older = readKeyOptions((here(await old1) as Array<{ options: unknown }>)[0]!.options);
  assert.ok(older && older.kind === 'get');
  assert.deepEqual([older.appid, older.extensions, older.uv, older.challenge.length], ['https://bank.example/u2f', ['appid', 'txAuthSimple'], 'preferred', 8]);
  const made = world();
  made.run(watchScript(NONCE, 'doc'));
  const made1 = made.run(waitScript(NONCE, 'doc')) as Promise<unknown>;
  made.run(`credentials.create({ publicKey: { challenge: new Uint8Array(16), rp: { name: 'Bank' }, user: { id: new Uint8Array([9]), name: 'ana', displayName: 'Ana' }, pubKeyCredParams: [], authenticatorSelection: { requireResidentKey: true }, extensions: { credProps: true } } }); null`);
  const created = readKeyOptions((here(await made1) as Array<{ options: unknown }>)[0]!.options);
  assert.ok(created && created.kind === 'create');
  assert.deepEqual(created.algs, [-7, -257], 'no parameters means ES256 and RS256');
  assert.equal(created.residentKey, 'required');
  assert.equal(created.attestation, 'none');
  assert.equal(created.credProps, true);
  assert.deepEqual(created.extensions, ['credProps']);
  assert.equal(created.attachment, null);
  assert.equal(created.appidExclude, null);
  assert.equal(created.protection, null);
  assert.equal(created.rp.id, null, 'the origin’s host, which main fills in');
  const more = world();
  more.run(watchScript(NONCE, 'doc'));
  const more1 = more.run(waitScript(NONCE, 'doc')) as Promise<unknown>;
  more.run(`credentials.create({ publicKey: { challenge: new Uint8Array(16), rp: { name: 'Bank' }, user: { id: new Uint8Array([9]), name: '', displayName: '' }, pubKeyCredParams: [], authenticatorSelection: { authenticatorAttachment: 'platform' }, extensions: { credentialProtectionPolicy: 'userVerificationRequired', enforceCredentialProtectionPolicy: true, prf: {}, uvm: undefined } } }); null`);
  const wide = readKeyOptions((here(await more1) as Array<{ options: unknown }>)[0]!.options);
  assert.ok(wide && wide.kind === 'create');
  assert.equal(wide.attachment, 'platform');
  assert.deepEqual([wide.protection, wide.enforceProtection], ['userVerificationRequired', true]);
  assert.deepEqual(wide.extensions, ['credentialProtectionPolicy', 'enforceCredentialProtectionPolicy', 'prf'], 'one that is not set is not asked for');
});

/** A sign-in: its call waits for main's word. */
const SIGN_IN = `credentials.get({ publicKey: { challenge: new Uint8Array(16), userVerification: 'required' } })`;
const ANSWER = { kind: 'get' as const, id: toBase64url(new Uint8Array([5, 6])), clientDataJSON: toBase64url(new TextEncoder().encode('{"type":"webauthn.get"}')), authenticatorData: toBase64url(new Uint8Array(37)), signature: toBase64url(new Uint8Array([1, 1])), userHandle: null, appid: null };
const turn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
/** Main lets a request that waits for its word go on to Chromium. */
const letGo = async (w: World, id: number): Promise<void> => {
  assert.equal(w.run(decideScript(NONCE, 'doc', id, false)), true);
  await turn();
};
const heard = async (w: World): Promise<Array<{ t: string; hold?: boolean; how?: string; id: number }>> => {
  const notes: unknown = await w.run(waitScript(NONCE, 'doc'));
  return here(notes) as Array<{ t: string; hold?: boolean; how?: string; id: number }>;
};

test('the call waits for main’s word before Chromium hears of it, and Mozel’s answer is the page’s', async () => {
  const w = world();
  w.run(watchScript(NONCE, 'doc'));
  const result = w.run(SIGN_IN) as Promise<Record<string, unknown>>;
  assert.equal((await heard(w))[0]!.hold, true);
  await turn();
  assert.equal(w.calls.length, 0, 'Chromium has heard nothing');
  assert.equal(w.run(decideScript(NONCE, 'doc', 1, true)), true);
  assert.equal(w.run(decideScript(NONCE, 'doc', 1, true)), false, 'it waits no more');
  await turn();
  assert.equal(w.run(resultScript(NONCE, 'doc', 1, { ok: true, value: ANSWER })), true);
  assert.equal((await result)['id'], ANSWER.id);
  assert.equal(w.calls.length, 0, 'Chromium never had it');
});

test('main’s word for Chromium, or none at all: the call goes on as the page made it; one that main cannot read never waits', async () => {
  const w = world();
  w.run(watchScript(NONCE, 'doc'));
  const result = w.run(SIGN_IN) as Promise<unknown>;
  assert.equal(w.run(decideScript(NONCE, 'doc', 1, false)), true);
  await turn();
  assert.equal(w.calls.length, 1);
  w.settle(0, 'ok');
  assert.equal(await result, 'credential');
  const quiet = world();
  quiet.context['setTimeout'] = (fn: () => void) => setTimeout(fn, 0);
  quiet.run(watchScript(NONCE, 'doc'));
  quiet.run(`${SIGN_IN}; null`);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(quiet.calls.length, 1, 'main said nothing: Chromium has it');
  const odd = world();
  odd.run(watchScript(NONCE, 'doc'));
  odd.run(`credentials.get({ publicKey: {} }); null`);
  assert.equal(odd.calls.length, 1, 'a request without a challenge is Chromium’s to refuse');
  odd.run(`credentials.get({ publicKey: { challenge: new Uint8Array(16) }, signal: 'none' }).catch(() => null); null`);
  assert.equal(odd.calls[1]!.options['signal'], 'none', 'and so is a signal that is none');
});

test('while the call waits: Cancel, and the page’s own abort, end it, and Chromium never hears of it', async () => {
  const w = world();
  w.run(watchScript(NONCE, 'doc'));
  const cancelled = w.run(SIGN_IN) as Promise<unknown>;
  assert.equal(w.run(cancelScript(NONCE, 'doc', 1)), true);
  await assert.rejects(cancelled, (error: Error) => error.name === 'NotAllowedError');
  w.run(`globalThis.own = new AbortController(); globalThis.r = credentials.get({ publicKey: { challenge: new Uint8Array(16) }, signal: own.signal }); null`);
  w.run(`own.abort()`);
  await assert.rejects(w.context['r'] as Promise<unknown>, (error: Error) => error.name === 'AbortError');
  assert.deepEqual((await heard(w)).map((n) => [n.t, n.id]), [['start', 1], ['end', 1], ['start', 2], ['abort', 2]]);
  assert.equal(w.run(decideScript(NONCE, 'doc', 2, true)), false, 'main’s word comes too late');
  const before = world();
  before.run(watchScript(NONCE, 'doc'));
  const gone = before.run(`credentials.get({ publicKey: { challenge: new Uint8Array(16) }, signal: AbortSignal.abort() })`) as Promise<unknown>;
  await assert.rejects(gone, (error: Error) => error.name === 'AbortError', 'aborted before it was asked');
  assert.equal(before.calls.length + w.calls.length, 0);
});

test('a key is plugged in while Chromium waits: main takes the call back, looks, and Mozel or Chromium goes on with it', async () => {
  const w = world();
  w.run(watchScript(NONCE, 'doc'));
  const result = w.run(SIGN_IN) as Promise<Record<string, unknown>>;
  assert.equal(await w.run(holdScript(NONCE, 'doc', 1)), false, 'nobody has it yet: there is nothing to take back');
  w.run(decideScript(NONCE, 'doc', 1, false));
  await turn();
  assert.equal(w.calls.length, 1);
  assert.equal(await w.run(holdScript(NONCE, 'other', 1)), false, 'only with this document’s mark');
  assert.equal(await w.run(holdScript(NONCE, 'doc', 1)), true, 'once Chromium has let go of it');
  assert.equal((w.calls[0]!.options['signal'] as AbortSignal).aborted, true);
  // A key without a PIN: Chromium's again, with a signal of its own.
  assert.equal(w.run(decideScript(NONCE, 'doc', 1, false)), true);
  await turn();
  assert.equal(w.calls.length, 2);
  assert.equal((w.calls[1]!.options['signal'] as AbortSignal).aborted, false);
  // Another, with one: Mozel's.
  assert.equal(await w.run(holdScript(NONCE, 'doc', 1)), true);
  assert.equal(w.run(decideScript(NONCE, 'doc', 1, true)), true);
  await turn();
  w.run(resultScript(NONCE, 'doc', 1, { ok: true, value: ANSWER }));
  assert.equal((await result)['id'], ANSWER.id);
  assert.deepEqual(here(((await result)['getClientExtensionResults'] as () => unknown)()), {}, 'nothing the page did not ask for');
  assert.deepEqual((await heard(w)).map((n) => n.t), ['start'], 'the page’s request never ended on the way');
  assert.equal(await w.run(holdScript(NONCE, 'doc', 1)), false, 'it is over');
});

test('taking a call back too late: Chromium’s answer, or the page’s abort, stands', async () => {
  const w = world();
  w.run(watchScript(NONCE, 'doc'));
  const result = w.run(SIGN_IN) as Promise<unknown>;
  w.run(decideScript(NONCE, 'doc', 1, false));
  await turn();
  w.settle(0, 'ok');
  assert.equal(await w.run(holdScript(NONCE, 'doc', 1)), false);
  assert.equal(await result, 'credential');
  w.run(`globalThis.own = new AbortController(); globalThis.r = credentials.get({ publicKey: { challenge: new Uint8Array(16) }, signal: own.signal }); null`);
  w.run(decideScript(NONCE, 'doc', 2, false));
  await turn();
  w.run(`own.abort()`);
  const held = w.run(holdScript(NONCE, 'doc', 2)) as Promise<boolean>;
  await assert.rejects(w.context['r'] as Promise<unknown>, (error: Error) => error.name === 'AbortError');
  assert.equal(await held, false);
});

test('Chromium gave up: the watcher waits for main, which takes the request over and hands back a PublicKeyCredential', async () => {
  const w = world();
  w.run(`globalThis.AuthenticatorAssertionResponse = function AuthenticatorAssertionResponse() {}; null`);
  w.run(watchScript(NONCE, 'doc'));
  const result = w.run(`credentials.get({ publicKey: { challenge: new Uint8Array(16), userVerification: 'required' } })`) as Promise<Record<string, unknown>>;
  await (w.run(waitScript(NONCE, 'doc')) as Promise<unknown>);
  await letGo(w, 1);
  w.settle(0, Object.assign(new Error('x'), { name: 'NotAllowedError' }));
  const ended = timeless(await w.run(waitScript(NONCE, 'doc')));
  assert.deepEqual(ended, [{ t: 'end', id: 1, how: 'error', name: 'NotAllowedError', wait: true }], 'the end says the page waits for main');
  assert.equal(w.run(decideScript(NONCE, 'other', 1, true)), false, 'only with this document’s mark');
  assert.equal(w.run(decideScript(NONCE, 'doc', 1, true)), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const value = { kind: 'get' as const, id: toBase64url(new Uint8Array([5, 6])), clientDataJSON: toBase64url(new TextEncoder().encode('{"type":"webauthn.get"}')), authenticatorData: toBase64url(new Uint8Array(37)), signature: toBase64url(new Uint8Array([1, 1])), userHandle: null, appid: false };
  assert.equal(w.run(resultScript(NONCE, 'doc', 1, { ok: true, value })), true);
  const credential = await result;
  assert.ok(credential instanceof (w.context['PublicKeyCredential'] as new () => object), 'of the page’s own PublicKeyCredential');
  assert.equal(credential['id'], value.id);
  assert.deepEqual([...new Uint8Array(credential['rawId'] as ArrayBuffer)], [5, 6]);
  const response = credential['response'] as Record<string, unknown>;
  assert.ok(response instanceof (w.context['AuthenticatorAssertionResponse'] as new () => object));
  assert.equal(response['userHandle'], null);
  assert.equal((response['authenticatorData'] as ArrayBuffer).byteLength, 37);
  assert.deepEqual(here((credential['getClientExtensionResults'] as () => unknown)()), { appid: false }, 'the page asked for it, and the account is not of the older way');
  assert.deepEqual(here((credential['toJSON'] as () => unknown)()), { id: value.id, rawId: value.id, type: 'public-key', authenticatorAttachment: 'cross-platform', response: { clientDataJSON: value.clientDataJSON, authenticatorData: value.authenticatorData, signature: value.signature }, clientExtensionResults: { appid: false } });
});

test('taken over and failed, not taken, no word from main, or the page’s own abort: the page gets an error, and main hears of the abort', async () => {
  const w = world();
  w.run(watchScript(NONCE, 'doc'));
  const failing = w.run(`credentials.get({ publicKey: { challenge: new Uint8Array(16) } })`) as Promise<unknown>;
  await letGo(w, 1);
  w.settle(0, Object.assign(new Error('x'), { name: 'NotAllowedError' }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  w.run(decideScript(NONCE, 'doc', 1, true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  w.run(resultScript(NONCE, 'doc', 1, { ok: false, name: 'InvalidStateError', message: 'registered' }));
  await assert.rejects(failing, (error: Error) => error.name === 'InvalidStateError');
  const left = w.run(`credentials.get({ publicKey: { challenge: new Uint8Array(16) } })`) as Promise<unknown>;
  await letGo(w, 2);
  w.settle(1, Object.assign(new Error('chromium'), { name: 'NotAllowedError' }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  w.run(decideScript(NONCE, 'doc', 2, false));
  await assert.rejects(left, (error: Error) => error.message === 'chromium', 'not taken: Chromium’s own error');
  // Main never answers: the error goes on after a while (the stand-in's timers run at once).
  const quiet = world();
  quiet.context['setTimeout'] = (fn: () => void) => setTimeout(fn, 0);
  quiet.run(watchScript(NONCE, 'doc'));
  const unanswered = quiet.run(`credentials.get({ publicKey: { challenge: new Uint8Array(16) } })`) as Promise<unknown>;
  await new Promise((resolve) => setTimeout(resolve, 10));
  quiet.settle(0, Object.assign(new Error('late'), { name: 'NotAllowedError' }));
  await assert.rejects(unanswered, (error: Error) => error.message === 'late');
  // The page aborts while Mozel works for it.
  const a = world();
  a.run(watchScript(NONCE, 'doc'));
  a.run(`globalThis.own = new AbortController(); globalThis.r = credentials.get({ publicKey: { challenge: new Uint8Array(16) }, signal: own.signal }); null`);
  await (a.run(waitScript(NONCE, 'doc')) as Promise<unknown>);
  await letGo(a, 1);
  a.settle(0, Object.assign(new Error('x'), { name: 'NotAllowedError' }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  a.run(decideScript(NONCE, 'doc', 1, true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  a.run(`own.abort()`);
  await assert.rejects(a.context['r'] as Promise<unknown>, (error: Error) => error.name === 'AbortError');
  const notes = here(await a.run(waitScript(NONCE, 'doc'))) as Array<{ t: string }>;
  assert.deepEqual(notes.at(-1), { t: 'abort', id: 1 });
  assert.equal(a.run(resultScript(NONCE, 'doc', 1, { ok: false, name: 'NotAllowedError', message: 'x' })), false, 'nothing waits for it any more');
});

test('the PIN card: a field for the PIN that takes the keyboard, and after a wrong one the tries left; the failures in words', () => {
  const first = pinQuestion(SITE, { retries: null, wrong: false });
  assert.deepEqual(first.title, ['Enter your security key’s PIN']);
  assert.deepEqual(first.field, { label: 'PIN', secret: true, minLength: 4, maxLength: 63, error: null });
  assert.deepEqual(first.actions.map((a) => [a.label, a.role]), [['Cancel', 'out'], ['Continue', 'go']]);
  assert.equal(firstFocus(first, false), 'go');
  assert.doesNotThrow(() => questionSchema.parse(first), 'the ask card takes it');
  assert.equal(pinQuestion(SITE, { retries: 5, wrong: true }).field?.error, 'Wrong PIN. 5 tries left.');
  assert.equal(pinQuestion(SITE, { retries: 1, wrong: true }).field?.error, 'Wrong PIN. 1 try left before the key locks.');
  assert.equal(pinQuestion(SITE, { retries: null, wrong: true }).field?.error, 'Wrong PIN.');
  assert.deepEqual(insertQuestion(SITE).title, ['Insert your security key']);
  assert.equal(plain(touchQuestion(SITE, 'get').detail ?? []), 'bank.example gets your sign-in when you touch it.');
  assert.equal(plain(busyQuestion(SITE).detail ?? []), 'Another app or tab is waiting for it. Finish there, and bank.example is next.');
  assert.doesNotThrow(() => questionSchema.parse(busyQuestion(SITE)));
  for (const failure of ['pin-blocked', 'pin-auth-blocked', 'pin-not-set', 'pin-change', 'no-credentials', 'excluded', 'timeout', 'no-algorithm', 'in-use', 'failed'] as const) {
    const q = keyFailureQuestion(failure, SITE, 'get');
    assert.doesNotThrow(() => questionSchema.parse(q), failure);
    assert.deepEqual(q.actions.map((a) => a.label), ['OK']);
  }
  assert.deepEqual(keyFailureQuestion('pin-blocked', SITE, 'get').title, ['Your security key’s PIN is locked']);
});
