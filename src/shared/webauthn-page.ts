// The page's part of the security-key sheet (shared/webauthn.ts decides; main/webauthn.ts carries):
// one fixed script, put into every document of a tab, that notes when the page asks for a security
// key (`navigator.credentials.create` / `get` with `publicKey`) and when that request ends, so that
// Mozel can say "Touch your security key" while Chromium waits for the touch. Electron 45 tells
// the main process nothing about a request in between: no event,
// no permission check. Chromium still does every part of WebAuthn itself (the origin and the
// relying party, the key, the answer); this script only watches the call and can end it.
//
// - It runs in the page's own world: the request is the page's call, and no other world sees it.
//   It is put there by the main process (`executeJavaScript`, which a page's CSP does not stop),
//   at the moment a document commits and again when it is ready.
// - It wraps the two methods of `CredentialsContainer.prototype` with a Proxy that passes every
//   call through. A modal request (not `conditional`, not `immediate`) gets one more abort signal,
//   Mozel's own, beside the page's: Cancel on the sheet aborts it, and the page is told
//   `NotAllowedError`, as Chrome tells it when its dialog is cancelled.
// - It sends nothing by itself and has no name on the global: main asks for its notes through an
//   event of a name made at start (`nonce`), dispatched on the document, and the answer comes when
//   there is something to tell (a long-polled promise). A page that learns the name can send notes
//   of its own; they can only show the sheet for its own frame, with Mozel's words.

/** How a note says the request ended. */
export type WebAuthnEnd = 'ok' | 'cancelled' | 'error';

export type WebAuthnNote =
  | {
      t: 'start';
      id: number;
      kind: 'create' | 'get';
      /** What the page asked of the key's user verification (WebAuthn's default is `preferred`). */
      uv: 'required' | 'preferred' | 'discouraged';
      /** A passkey on the key: a sign-in with no list of keys, or a key asked to keep the account. */
      discoverable: boolean;
      /** The page's timeout in milliseconds; null when it named none. */
      timeout: number | null;
    }
  | { t: 'end'; id: number; how: WebAuthnEnd; name: string | null };

const NOTE_MAX = 20;

/**
 * The watcher. `nonce`: the name of the event main speaks through; `token`: this document's mark
 * (a poll for another document ends at once). Answers "set" the first time, "again" when it is
 * there already, "none" where the page has no WebAuthn.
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
  const Controller = AbortController;
  const anySignal = typeof AbortSignal.any === 'function' ? AbortSignal.any.bind(AbortSignal) : null;
  const Problem = DOMException;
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
    }
  });
  const uvOf = (value) => (value === 'required' || value === 'discouraged' ? value : 'preferred');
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
          };
        } catch (error) {
          return apply(target, self, args);
        }
        const id = next;
        next += 1;
        const controller = new Controller();
        const entry = { controller, cancelled: false };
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
          tell({ t: 'end', id, how: 'error', name: error && typeof error.name === 'string' ? error.name.slice(0, 40) : null });
          throw error;
        }
        return call.then(
          (value) => { requests.delete(id); tell({ t: 'end', id, how: 'ok', name: null }); return value; },
          (error) => {
            requests.delete(id);
            if (entry.cancelled) {
              tell({ t: 'end', id, how: 'cancelled', name: null });
              throw new Problem(NOT_ALLOWED, 'NotAllowedError');
            }
            tell({ t: 'end', id, how: 'error', name: error && typeof error.name === 'string' ? error.name.slice(0, 40) : null });
            throw error;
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

/** Main asks the document's watcher for its notes; null where this document has none (it was left). */
export const waitScript = (nonce: string, token: string): string =>
  `(() => { const d = { want: 'wait', token: ${JSON.stringify(token)} }; document.dispatchEvent(new CustomEvent(${JSON.stringify(nonce)}, { detail: d })); return d.answer === undefined ? null : d.answer; })()`;

/** Cancel on the sheet: the request ends, and the page is told it was not allowed. True when there was one to end. */
export const cancelScript = (nonce: string, token: string, id: number): string =>
  `(() => { const d = { want: 'cancel', token: ${JSON.stringify(token)}, id: ${Math.max(0, Math.floor(id))} }; document.dispatchEvent(new CustomEvent(${JSON.stringify(nonce)}, { detail: d })); return d.done === true; })()`;

/** The notes, as main takes them: anything of another shape is left out (the page's world can write here). */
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
      out.push({ t: 'start', id, kind, uv, discoverable: note['discoverable'], timeout: timeout === null ? null : Math.min(Math.floor(timeout), 1e10) });
    } else if (note['t'] === 'end') {
      const how = note['how'];
      const name = note['name'];
      if (how !== 'ok' && how !== 'cancelled' && how !== 'error') continue;
      if (name !== null && (typeof name !== 'string' || !/^[A-Za-z]{1,40}$/.test(name))) continue;
      out.push({ t: 'end', id, how, name });
    }
  }
  return out;
}
