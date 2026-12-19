// The page side of the security-key sheet (shared/webauthn.ts decides, main/webauthn.ts carries): one fixed script, put
// into every document of a tab, that notes when the page asks for a security key (`navigator.credentials.create` / `get`
// with `publicKey`) and when that request ends, so Mozel can say "Touch your security key" while Chromium waits.
// Electron 45 tells the main process nothing about a pending request: no event, no permission check. Chromium still
// does all of WebAuthn itself (origin, relying party, key, answer); this script only watches the call and can end it.
//
// - It runs in the page's main world, because the request is the page's own call. Main injects it with
//   `executeJavaScript` (a page's CSP does not stop it) when a document commits and again when it is ready.
// - It wraps the two methods of `CredentialsContainer.prototype` in a pass-through Proxy. A modal request (not
//   `conditional`, not `immediate`) gets an extra abort signal of Mozel's: Cancel on the sheet aborts it and the page
//   gets `NotAllowedError`, as Chrome does when its dialog is cancelled.
// - It sends nothing on its own and adds no global: main asks for its notes through a document event whose name is made
//   at start (`nonce`), and the answer is a long-polled promise. A page that learns the name can only fake notes for its
//   own frame, which show the sheet with Mozel's words.
// - Mozel's own path (a key that needs its PIN, which Electron cannot ask for): a request's start note carries its
//   options in plain JSON (shared/webauthn-request.ts). When Chromium ends a request with NotAllowedError, the watcher
//   asks main before it passes the error on: main either lets it go at once, or takes the request over, asks for the
//   PIN on its own card, does the request with the key (main/fido/) and hands back the answer, which the watcher turns
//   into the PublicKeyCredential the page expects. Main answers within moments; if it does not, the error goes on.

import type { KeyResult } from './webauthn-request.ts';

export type WebAuthnEnd = 'ok' | 'cancelled' | 'error';

export type WebAuthnNote =
  | {
      t: 'start';
      id: number;
      kind: 'create' | 'get';
      /** What the page asked of the key's user verification (WebAuthn's default is `preferred`). */
      uv: 'required' | 'preferred' | 'discouraged';
      /** A passkey on the key: a sign-in with no allow list, or a key asked to store the account. */
      discoverable: boolean;
      /** The page's timeout in milliseconds; null when it named none. */
      timeout: number | null;
      /** The request's options as written by the watcher, for Mozel's own path; main reads them (readKeyOptions). */
      options: unknown;
    }
  | { t: 'end'; id: number; how: WebAuthnEnd; name: string | null; wait: boolean }
  /** The page aborted a request Mozel had taken over. */
  | { t: 'abort'; id: number };

const NOTE_MAX = 20;
/** How long the watcher waits for main to say whether it takes a request over before it passes the error on. */
const DECIDE_MS = 2_500;

/**
 * The watcher. `nonce`: the event name main uses; `token`: this document's id (a poll for another document ends at
 * once). Returns "set" the first time, "again" when already installed, "none" where the page has no WebAuthn.
 */
export function watchScript(nonce: string, token: string): string {
  return `(() => {
  const N = ${JSON.stringify(nonce)};
  const TOKEN = ${JSON.stringify(token)};
  const doc = document;
  const probe = { want: 'here' };
  doc.dispatchEvent(new CustomEvent(N, { detail: probe }));
  if (probe.here === true) return 'again';
  const C = globalThis.CredentialsContainer;
  if (typeof C !== 'function' || typeof globalThis.PublicKeyCredential !== 'function') return 'none';
  const apply = Reflect.apply;
  const assign = Object.assign;
  const create = Object.create;
  const define = Object.defineProperty;
  const keysOf = Object.keys;
  const Controller = AbortController;
  const anySignal = typeof AbortSignal.any === 'function' ? AbortSignal.any.bind(AbortSignal) : null;
  const Problem = DOMException;
  const PK = globalThis.PublicKeyCredential;
  const AssertionResponse = globalThis.AuthenticatorAssertionResponse;
  const AttestationResponse = globalThis.AuthenticatorAttestationResponse;
  const Bytes = globalThis.Uint8Array;
  const Buffer_ = globalThis.ArrayBuffer;
  const toB64 = globalThis.btoa;
  const fromB64 = globalThis.atob;
  const later = globalThis.setTimeout;
  const NOT_ALLOWED = 'The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.';
  const notes = [];
  let waiter = null;
  let next = 1;
  const requests = new Map();
  const tell = (note) => {
    notes.push(note);
    if (notes.length > ${NOTE_MAX}) notes.splice(0, notes.length - ${NOTE_MAX});
    if (waiter) { const w = waiter; waiter = null; w(notes.splice(0)); }
  };
  doc.addEventListener(N, (event) => {
    const d = event.detail;
    if (!d || typeof d !== 'object') return;
    if (d.want === 'here') d.here = true;
    else if (d.want === 'wait') {
      if (d.token !== TOKEN) return;
      d.answer = notes.length > 0 ? Promise.resolve(notes.splice(0)) : new Promise((resolve) => { if (waiter) waiter(null); waiter = resolve; });
    } else if (d.want === 'cancel') {
      if (d.token !== TOKEN) return;
      const r = requests.get(d.id);
      if (r && !r.cancelled) { r.cancelled = true; r.controller.abort(); d.done = true; }
    } else if (d.want === 'decide') {
      if (d.token !== TOKEN) return;
      const r = requests.get(d.id);
      if (r && r.decide) { const f = r.decide; r.decide = null; f(d.take === true); d.done = true; }
    } else if (d.want === 'result') {
      if (d.token !== TOKEN) return;
      const r = requests.get(d.id);
      if (r && r.settle) { const f = r.settle; r.settle = null; f(d); d.done = true; }
    }
  });
  const uvOf = (value) => (value === 'required' || value === 'discouraged' ? value : 'preferred');
  // The request's options as Mozel's own path reads them: every byte string in base64url (shared/webauthn-request.ts).
  const b64 = (source) => {
    let view = null;
    if (source instanceof Buffer_) view = new Bytes(source);
    else if (Buffer_.isView(source)) view = new Bytes(source.buffer, source.byteOffset, source.byteLength);
    if (view === null) return null;
    let s = '';
    for (let i = 0; i < view.length; i += 1) s += String.fromCharCode(view[i]);
    return toB64(s).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  };
  const credList = (list) => {
    if (list === undefined || list === null) return [];
    if (typeof list.length !== 'number' || list.length > 64) return null;
    const out = [];
    for (let i = 0; i < list.length; i += 1) {
      const c = list[i];
      if (!c || (c.type !== undefined && c.type !== 'public-key')) continue;
      const id = b64(c.id);
      if (id === null) return null;
      const transports = Array.isArray(c.transports) ? c.transports.filter((x) => typeof x === 'string').slice(0, 8) : [];
      out.push({ id, transports });
    }
    return out;
  };
  const optionsOf = (name, pk) => {
    try {
      const challenge = b64(pk.challenge);
      const timeout = typeof pk.timeout === 'number' && pk.timeout > 0 && pk.timeout < 1e10 ? Math.floor(pk.timeout) : null;
      if (challenge === null) return null;
      if (name === 'get') {
        const allow = credList(pk.allowCredentials);
        if (allow === null) return null;
        return { kind: 'get', challenge, rpId: typeof pk.rpId === 'string' ? pk.rpId : null, allow, uv: uvOf(pk.userVerification), timeout };
      }
      const sel = pk.authenticatorSelection && typeof pk.authenticatorSelection === 'object' ? pk.authenticatorSelection : {};
      const rp = pk.rp && typeof pk.rp === 'object' ? pk.rp : {};
      const user = pk.user && typeof pk.user === 'object' ? pk.user : {};
      const userId = b64(user.id);
      const exclude = credList(pk.excludeCredentials);
      if (userId === null || exclude === null) return null;
      const params = Array.isArray(pk.pubKeyCredParams) ? pk.pubKeyCredParams : [];
      const algs = params.filter((p) => p && p.type === 'public-key' && typeof p.alg === 'number').map((p) => p.alg).slice(0, 32);
      const residentKey = sel.residentKey === 'required' || sel.residentKey === 'preferred' || sel.residentKey === 'discouraged' ? sel.residentKey : sel.requireResidentKey === true ? 'required' : 'discouraged';
      const attestation = pk.attestation === 'indirect' || pk.attestation === 'direct' || pk.attestation === 'enterprise' ? pk.attestation : 'none';
      return {
        kind: 'create',
        challenge,
        rp: { id: typeof rp.id === 'string' ? rp.id : null, name: typeof rp.name === 'string' ? rp.name : '' },
        user: { id: userId, name: typeof user.name === 'string' ? user.name : '', displayName: typeof user.displayName === 'string' ? user.displayName : '' },
        // No parameters means ES256 and RS256, as WebAuthn says.
        algs: params.length === 0 ? [-7, -257] : algs,
        exclude,
        residentKey,
        uv: uvOf(sel.userVerification),
        attestation,
        credProps: !!(pk.extensions && typeof pk.extensions === 'object' && pk.extensions.credProps === true),
        timeout,
      };
    } catch (error) {
      return null;
    }
  };
  // Mozel's answer as the PublicKeyCredential the page expects: an object of the real prototypes, its fields its own.
  const buf = (text) => {
    const s = fromB64(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
    const out = new Bytes(s.length);
    for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
    return out.buffer;
  };
  const own = (proto, props) => {
    const o = create(proto);
    for (const k of keysOf(props)) define(o, k, { value: props[k], enumerable: true, configurable: true });
    return o;
  };
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const credentialOf = (r) => {
    let response;
    let json;
    let extensions = {};
    if (r.kind === 'get') {
      response = own(AssertionResponse ? AssertionResponse.prototype : Object.prototype, {
        clientDataJSON: buf(r.clientDataJSON),
        authenticatorData: buf(r.authenticatorData),
        signature: buf(r.signature),
        userHandle: r.userHandle === null ? null : buf(r.userHandle),
      });
      json = { clientDataJSON: r.clientDataJSON, authenticatorData: r.authenticatorData, signature: r.signature };
      if (r.userHandle !== null) json.userHandle = r.userHandle;
    } else {
      const transports = r.transports.slice();
      response = own(AttestationResponse ? AttestationResponse.prototype : Object.prototype, {
        clientDataJSON: buf(r.clientDataJSON),
        attestationObject: buf(r.attestationObject),
        getTransports: () => transports.slice(),
        getAuthenticatorData: () => buf(r.authenticatorData),
        getPublicKey: () => (r.publicKey === null ? null : buf(r.publicKey)),
        getPublicKeyAlgorithm: () => r.publicKeyAlgorithm,
      });
      json = { clientDataJSON: r.clientDataJSON, attestationObject: r.attestationObject, authenticatorData: r.authenticatorData, transports: transports.slice(), publicKeyAlgorithm: r.publicKeyAlgorithm };
      if (r.publicKey !== null) json.publicKey = r.publicKey;
      if (r.credProps) extensions = { credProps: { rk: r.credProps.rk === true } };
    }
    return own(PK.prototype, {
      id: r.id,
      rawId: buf(r.id),
      type: 'public-key',
      authenticatorAttachment: 'cross-platform',
      response,
      getClientExtensionResults: () => copy(extensions),
      toJSON: () => ({ id: r.id, rawId: r.id, type: 'public-key', authenticatorAttachment: 'cross-platform', response: copy(json), clientExtensionResults: copy(extensions) }),
    });
  };
  const watch = (name) => {
    const original = C.prototype[name];
    if (typeof original !== 'function') return;
    C.prototype[name] = new Proxy(original, {
      apply(target, self, args) {
        const options = args[0];
        let note;
        try {
          const pk = options && typeof options === 'object' ? options.publicKey : undefined;
          const mediation = options && typeof options === 'object' ? options.mediation : undefined;
          if (!pk || typeof pk !== 'object' || mediation === 'conditional' || mediation === 'immediate') return apply(target, self, args);
          const sel = name === 'create' && pk.authenticatorSelection && typeof pk.authenticatorSelection === 'object' ? pk.authenticatorSelection : null;
          const allow = name === 'get' ? pk.allowCredentials : null;
          note = {
            kind: name,
            uv: uvOf(name === 'create' ? (sel ? sel.userVerification : undefined) : pk.userVerification),
            discoverable: name === 'get' ? !(allow && typeof allow.length === 'number' && allow.length > 0) : !!sel && (sel.residentKey === 'required' || sel.requireResidentKey === true),
            timeout: typeof pk.timeout === 'number' && pk.timeout > 0 && pk.timeout < 1e10 ? Math.floor(pk.timeout) : null,
            options: optionsOf(name, pk),
          };
        } catch (error) {
          return apply(target, self, args);
        }
        const id = next;
        next += 1;
        const controller = new Controller();
        const entry = { controller, cancelled: false, decide: null, settle: null };
        let signal = controller.signal;
        if (options.signal && anySignal) signal = anySignal([options.signal, controller.signal]);
        else if (options.signal) signal = options.signal;
        requests.set(id, entry);
        tell(assign({ t: 'start', id }, note));
        let call;
        try {
          call = apply(target, self, [assign({}, options, { signal })]);
        } catch (error) {
          requests.delete(id);
          tell({ t: 'end', id, how: 'error', name: error && typeof error.name === 'string' ? error.name.slice(0, 40) : null, wait: false });
          throw error;
        }
        return call.then(
          (value) => { requests.delete(id); tell({ t: 'end', id, how: 'ok', name: null, wait: false }); return value; },
          (error) => {
            if (entry.cancelled) {
              requests.delete(id);
              tell({ t: 'end', id, how: 'cancelled', name: null, wait: false });
              throw new Problem(NOT_ALLOWED, 'NotAllowedError');
            }
            const errorName = error && typeof error.name === 'string' ? error.name.slice(0, 40) : null;
            // Chromium gave up: main may take the request over (a key that needs its PIN). It says so at once either way.
            const wait = errorName === 'NotAllowedError' && note.options !== null && !(options.signal && options.signal.aborted);
            tell({ t: 'end', id, how: 'error', name: errorName, wait });
            if (!wait) {
              requests.delete(id);
              throw error;
            }
            return new Promise((resolve) => {
              entry.decide = resolve;
              later(() => {
                if (!entry.decide) return;
                entry.decide = null;
                resolve(false);
              }, ${DECIDE_MS});
            }).then((take) => {
              if (!take) {
                requests.delete(id);
                throw error;
              }
              return new Promise((resolve, reject) => {
                entry.settle = (d) => {
                  requests.delete(id);
                  if (d.ok === true && d.value && typeof d.value === 'object') {
                    try {
                      resolve(credentialOf(d.value));
                    } catch (problem) {
                      reject(new Problem(NOT_ALLOWED, 'NotAllowedError'));
                    }
                    return;
                  }
                  const named = typeof d.name === 'string' && /^[A-Za-z]{1,40}$/.test(d.name) ? d.name : 'NotAllowedError';
                  reject(new Problem(typeof d.message === 'string' && d.message ? d.message.slice(0, 300) : NOT_ALLOWED, named));
                };
                // The page's own abort ends what Mozel does for it too.
                if (options.signal) {
                  options.signal.addEventListener('abort', () => {
                    if (!entry.settle) return;
                    entry.settle = null;
                    requests.delete(id);
                    tell({ t: 'abort', id });
                    reject(options.signal.reason !== undefined ? options.signal.reason : new Problem('signal is aborted without reason', 'AbortError'));
                  }, { once: true });
                }
              });
            });
          },
        );
      },
    });
  };
  watch('create');
  watch('get');
  return 'set';
})()`;
}

/** Main's long poll for the document's notes; null when this document has none (it was left). */
export const waitScript = (nonce: string, token: string): string =>
  `(() => { const d = { want: 'wait', token: ${JSON.stringify(token)} }; document.dispatchEvent(new CustomEvent(${JSON.stringify(nonce)}, { detail: d })); return d.answer === undefined ? null : d.answer; })()`;

/** Cancel on the sheet: aborts the request and the page gets NotAllowedError. True when there was one to end. */
export const cancelScript = (nonce: string, token: string, id: number): string =>
  `(() => { const d = { want: 'cancel', token: ${JSON.stringify(token)}, id: ${Math.max(0, Math.floor(id))} }; document.dispatchEvent(new CustomEvent(${JSON.stringify(nonce)}, { detail: d })); return d.done === true; })()`;

/** Main's word on a request Chromium gave up on: `take` means Mozel does it (the page waits for `resultScript`). */
export const decideScript = (nonce: string, token: string, id: number, take: boolean): string =>
  `(() => { const d = { want: 'decide', token: ${JSON.stringify(token)}, id: ${Math.max(0, Math.floor(id))}, take: ${take ? 'true' : 'false'} }; document.dispatchEvent(new CustomEvent(${JSON.stringify(nonce)}, { detail: d })); return d.done === true; })()`;

/**
 * The end of a request Mozel took over: the answer (shared/webauthn-request.ts, KeyResult), or the error the page gets.
 * True when the request was still waiting for it.
 */
export function resultScript(nonce: string, token: string, id: number, outcome: { ok: true; value: KeyResult } | { ok: false; name: string; message: string }): string {
  const detail = outcome.ok ? { want: 'result', token, id: Math.max(0, Math.floor(id)), ok: true, value: outcome.value } : { want: 'result', token, id: Math.max(0, Math.floor(id)), ok: false, name: outcome.name, message: outcome.message };
  return `(() => { const d = ${JSON.stringify(detail)}; document.dispatchEvent(new CustomEvent(${JSON.stringify(nonce)}, { detail: d })); return d.done === true; })()`;
}

/** The notes as main accepts them; any other shape is dropped, since the page's world can write here. */
export function readNotes(raw: unknown): WebAuthnNote[] {
  if (!Array.isArray(raw)) return [];
  const out: WebAuthnNote[] = [];
  for (const item of raw.slice(0, NOTE_MAX)) {
    if (typeof item !== 'object' || item === null) continue;
    const note = item as Record<string, unknown>;
    const id = note['id'];
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > 1e9) continue;
    if (note['t'] === 'start') {
      const kind = note['kind'];
      const uv = note['uv'];
      const timeout = note['timeout'];
      if (kind !== 'create' && kind !== 'get') continue;
      if (uv !== 'required' && uv !== 'preferred' && uv !== 'discouraged') continue;
      if (typeof note['discoverable'] !== 'boolean') continue;
      if (timeout !== null && (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0)) continue;
      out.push({ t: 'start', id, kind, uv, discoverable: note['discoverable'], timeout: timeout === null ? null : Math.min(Math.floor(timeout), 1e10), options: note['options'] ?? null });
    } else if (note['t'] === 'end') {
      const how = note['how'];
      const name = note['name'];
      if (how !== 'ok' && how !== 'cancelled' && how !== 'error') continue;
      if (name !== null && (typeof name !== 'string' || !/^[A-Za-z]{1,40}$/.test(name))) continue;
      out.push({ t: 'end', id, how, name, wait: note['wait'] === true });
    } else if (note['t'] === 'abort') {
      out.push({ t: 'abort', id });
    }
  }
  return out;
}
