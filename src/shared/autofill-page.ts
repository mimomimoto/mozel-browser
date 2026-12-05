// The page's part of autofill (shared/autofill.ts decides; main/autofill.ts carries): one fixed
// script, put into every page and frame, that notes what the user typed into login and card
// forms and tells the main process at the moments that matter, and fills what the user picked.
//
// - In a page's own frame it runs in an isolated world (`AUTOFILL_WORLD`): the page's scripts
//   share its document and nothing else, so they can neither see nor change what it notes or
//   tells. From there it also follows the frames inside the page that are of the page's own
//   origin. Electron offers no isolated world in a frame of another site (a sign-in frame, a
//   payment provider's), so there it runs in that frame's own world under a name no page knows
//   (`frameKey`). A frame's own scripts can at worst make it report a login that was never
//   typed: main reads the host from the frame itself, offers only within moments of input it
//   saw in that tab, and fills a frame only with a login saved for that frame's own address.
// - What it keeps of a password or a card number is what came with the user's own input
//   (`isTrusted` input events), never what a script put there; a security code's field is
//   never read at all.
// - It sends nothing by itself: the main process asks (`waitScript`) and the answer comes when
//   there is something to tell. It has no bridge, no Node, no way to reach anything.
// Values that go into a page (a fill) travel as JSON literals, never as code.

import { HINTS } from './autofill.ts';

/** The isolated world of a page's own frame. Not the page's, not the swipe script's (7168), not the element questions' (7169). */
export const AUTOFILL_WORLD = 7170;
/** The script's name in its isolated world. */
export const WORLD_KEY = '__mozelAutofill';

const PAGE_HINTS = { csc: HINTS.csc, cardNumber: HINTS.cardNumber, username: HINTS.username, otp: HINTS.otp, cardName: HINTS.cardName, cardExp: HINTS.cardExp, cardMonth: HINTS.cardMonth, cardYear: HINTS.cardYear, account: HINTS.account };

/**
 * The watcher. `key`: its name on the global; `top`: it runs in the page's own frame and follows
 * the frames of the page's origin inside it. Answers "set" the first time, "again" after that.
 */
export function watchScript(key: string, top: boolean): string {
  return `(() => {
  const KEY = ${JSON.stringify(key)};
  const TOP = ${top ? 'true' : 'false'};
  if (Object.prototype.hasOwnProperty.call(globalThis, KEY)) return 'again';
  const H = ${JSON.stringify(PAGE_HINTS)};
  const R = {};
  for (const k of Object.keys(H)) R[k] = new RegExp(H[k], 'i');
  const notes = [];
  let waiter = null;
  const tell = (note) => {
    notes.push(note);
    if (notes.length > 40) notes.splice(0, notes.length - 40);
    if (waiter) { const w = waiter; waiter = null; w(notes.splice(0)); }
  };
  const tokenOf = new WeakMap();
  const byToken = new Map();
  let nextToken = 1;
  const token = (el) => {
    let t = tokenOf.get(el);
    if (!t) { t = nextToken; nextToken += 1; tokenOf.set(el, t); byToken.set(t, new WeakRef(el)); }
    return t;
  };
  /** What the user's own input left in a field (its value at the last trusted input). */
  const typed = new WeakMap();
  const TEXT = new Set(['', 'text', 'email', 'tel', 'number', 'url', 'password', 'month']);
  const isField = (el) => !!el && ((el.localName === 'input' && TEXT.has(String(el.type || '').toLowerCase())) || el.localName === 'select');
  const auto = (el) => String(el.getAttribute('autocomplete') || '').toLowerCase().slice(0, 100);
  const labelOf = (el) => { try { const l = el.labels && el.labels[0]; return l ? l.textContent : ''; } catch (e) { return ''; } };
  const hint = (el) => [el.getAttribute('name'), el.id, el.getAttribute('placeholder'), el.getAttribute('aria-label'), labelOf(el), el.getAttribute('data-elements-stable-field-name')]
    .filter(Boolean).join(' ').toLowerCase().replace(/\\s+/g, ' ').slice(0, 200);
  const isCsc = (el) => /(^|\\s)cc-csc(\\s|$)/.test(auto(el)) || R.csc.test(hint(el));
  const isPassword = (el) => el.localName === 'input' && String(el.type).toLowerCase() === 'password';
  const isCardNumber = (el) => !isCsc(el) && !isPassword(el) && (/(^|\\s)cc-number(\\s|$)/.test(auto(el)) || R.cardNumber.test(hint(el)));
  const isSecret = (el) => isPassword(el) || isCardNumber(el);
  const fieldsOf = (scope) => [...(scope.elements || scope.querySelectorAll('input, select'))].filter(isField);
  /** A hidden field the page marked as the username (a sign-in page that shows the name as text): described, never filled. */
  const isHiddenName = (el) => el.localName === 'input' && String(el.type).toLowerCase() === 'hidden' && /(^|\\s)(username|email)(\\s|$)/.test(auto(el));
  /** A field that says who signs in, on a step that may ask for nothing else (the password comes on the next page). */
  const isIdent = (el) => {
    if (el.localName !== 'input' || !['', 'text', 'email', 'tel'].includes(String(el.type).toLowerCase())) return false;
    if (/(^|\\s)(username|email|webauthn)(\\s|$)/.test(auto(el))) return true;
    return (String(el.type).toLowerCase() === 'email' || R.username.test(hint(el))) && !R.otp.test(hint(el));
  };
  const scopeOf = (el) => {
    if (el.form) return el.form;
    let node = el.parentElement;
    for (let i = 0; node && i < 8; i += 1, node = node.parentElement) if (node.querySelectorAll('input').length >= 2) return node;
    return el.ownerDocument.body || el.ownerDocument.documentElement;
  };
  const isLoginField = (el) => {
    if (isPassword(el)) return !R.otp.test(hint(el)) || /pass/.test(hint(el));
    if (el.localName !== 'input' || !['', 'text', 'email', 'tel'].includes(String(el.type).toLowerCase())) return false;
    const a = auto(el);
    if (/(^|\\s)(username|email|webauthn)(\\s|$)/.test(a)) return true;
    if (!(String(el.type).toLowerCase() === 'email' || R.username.test(hint(el))) || R.otp.test(hint(el))) return false;
    const around = fieldsOf(scopeOf(el));
    // With a password beside it, or alone in its form: the first step of a sign-in that asks for the name first.
    return around.some(isPassword) || around.filter((f) => f.localName === 'input' && visible(f)).length === 1;
  };
  const visible = (el) => {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = (el.ownerDocument.defaultView || window).getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.01;
  };
  /** A field whose value Mozel may need: a name, an email, a card's name or expiry. Every other field's value stays in the page. */
  const wanted = (el) => {
    const a = auto(el);
    const h = hint(el);
    if (/(^|\\s)(username|email|webauthn|cc-name|cc-given-name|cc-family-name|cc-exp|cc-exp-month|cc-exp-year)(\\s|$)/.test(a)) return true;
    if (el.localName === 'input' && String(el.type).toLowerCase() === 'email') return true;
    return R.username.test(h) || R.account.test(h) || R.cardName.test(h) || R.cardExp.test(h) || R.cardMonth.test(h) || R.cardYear.test(h);
  };
  const describe = (el) => {
    const type = el.localName === 'select' ? 'select' : String(el.type || 'text').toLowerCase();
    let value = null;
    if (!isCsc(el)) {
      if (isSecret(el)) value = typed.has(el) ? typed.get(el) : null;
      else if (!wanted(el)) value = null;
      else if (el.localName === 'select') { const o = el.selectedOptions && el.selectedOptions[0]; value = o ? String(o.value || o.textContent || '').trim().slice(0, 40) : ''; }
      else value = String(el.value || '').slice(0, 200);
    }
    return { token: token(el), tag: el.localName === 'select' ? 'select' : 'input', type, auto: auto(el), hint: hint(el), value, typed: typed.has(el) && !isCsc(el), visible: visible(el) };
  };
  const shot = (scope) => [...(scope.elements || scope.querySelectorAll('input, select'))].filter((el) => isField(el) || isHiddenName(el)).slice(0, 30).map(describe);
  let listed = 0;
  const hooked = new WeakSet();

  const hook = (doc, offset) => {
    if (hooked.has(doc)) return;
    hooked.add(doc);
    const view = doc.defaultView;
    let lastSecret = null;
    let lastIdent = null;
    let lastTab = 0;
    let lastFocus = { t: 0, at: 0 };
    let watching = null;
    let observer = null;
    const url = () => String(doc.location.href).slice(0, 2048);
    const note = (t, extra) => tell(Object.assign({ t, url: url() }, extra));
    const focusNote = (el, byKey) => {
      const kind = isCardNumber(el) ? 'card' : isLoginField(el) ? 'login' : null;
      if (!kind) return;
      const t = token(el);
      if (lastFocus.t === t && Date.now() - lastFocus.at < 150) return;
      lastFocus = { t, at: Date.now() };
      const r = el.getBoundingClientRect();
      const o = offset();
      note('focus', { token: t, kind, byKey, rect: { x: r.x + o.x, y: r.y + o.y, width: r.width, height: r.height }, vw: innerWidth, vh: innerHeight });
    };
    const watch = () => {
      if (observer || !watching) return;
      let queued = false;
      const check = () => {
        queued = false;
        if (!watching) return;
        if (Date.now() > watching.until) { watching = null; observer.disconnect(); observer = null; return; }
        if (!watching.el.isConnected || !visible(watching.el)) {
          watching = null;
          observer.disconnect();
          observer = null;
          note('gone', {});
        }
      };
      observer = new MutationObserver(() => { if (!queued) { queued = true; setTimeout(check, 50); } });
      observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
      setTimeout(check, 10500);
    };
    const commit = (from) => {
      let scope = from && from.localName === 'form' ? from : from && from.form ? from.form : from ? scopeOf(from) : null;
      let secret = scope ? fieldsOf(scope).find((el) => typed.has(el) && isSecret(el)) : null;
      if (!secret && lastSecret && lastSecret.isConnected) { secret = lastSecret; scope = scopeOf(lastSecret); }
      if (!secret) {
        // No password: the first step of a sign-in, perhaps. Main keeps the name for a moment, for the password that may follow.
        let ident = scope ? fieldsOf(scope).find((el) => typed.has(el) && isIdent(el) && String(el.value).trim()) : null;
        if (!ident && lastIdent && lastIdent.isConnected && typed.has(lastIdent) && String(lastIdent.value).trim()) ident = lastIdent;
        if (ident) note('ident', { fields: shot(scope && scope.contains(ident) ? scope : scopeOf(ident)) });
        return;
      }
      if (!scope) return;
      note('commit', { fields: shot(scope) });
      watching = { el: secret, until: Date.now() + 10000 };
      watch();
    };
    doc.addEventListener('input', (e) => {
      const el = e.target;
      if (!e.isTrusted || !isField(el) || isCsc(el)) return;
      typed.set(el, String(el.value).slice(0, 500));
      if (isSecret(el)) lastSecret = el;
      else if (isIdent(el)) lastIdent = el;
      if (listed && tokenOf.get(el) === listed) note('typing', { token: listed });
    }, true);
    doc.addEventListener('change', (e) => {
      const el = e.target;
      if (e.isTrusted && el && el.localName === 'select' && !isCsc(el)) typed.set(el, String(el.value).slice(0, 40));
    }, true);
    doc.addEventListener('pointerdown', (e) => {
      const el = e.target;
      if (!e.isTrusted || !isField(el) || isCsc(el)) return;
      setTimeout(() => { if (el.ownerDocument.activeElement === el) focusNote(el, false); }, 0);
    }, true);
    doc.addEventListener('keydown', (e) => {
      if (!e.isTrusted) return;
      if (e.key === 'Tab') lastTab = Date.now();
      if (e.key === 'Enter' && isField(e.target)) commit(e.target);
    }, true);
    doc.addEventListener('focusin', (e) => { if (Date.now() - lastTab < 400 && isField(e.target) && !isCsc(e.target)) focusNote(e.target, true); }, true);
    doc.addEventListener('focusout', (e) => { if (listed && tokenOf.get(e.target) === listed) note('blur', { token: listed }); }, true);
    doc.addEventListener('submit', (e) => commit(e.target), true);
    doc.addEventListener('click', (e) => {
      if (!e.isTrusted || !e.target || !e.target.closest) return;
      const button = e.target.closest('button, input[type=submit], input[type=image], [role=button]');
      if (!button) return;
      if (button.localName === 'button' && String(button.type).toLowerCase() === 'button' && !button.form) {
        // A plain button of a page without a form: a login sent by a script, if a typed password (or name) stands near it.
        const near = (el) => !!el && el.isConnected && scopeOf(el).contains(button);
        if (!near(lastSecret) && !near(lastIdent)) return;
      }
      commit(button);
    }, true);
    doc.addEventListener('scroll', () => { if (listed) note('scroll', { token: listed }); }, { capture: true, passive: true });
    if (view) view.addEventListener('pagehide', () => { if (lastSecret && typed.has(lastSecret)) note('hide', { fields: shot(scopeOf(lastSecret)) }); }, true);
  };

  const hookFrames = (doc, offset) => {
    const tryHook = (frame) => {
      let inner = null;
      try { inner = frame.contentDocument; } catch (e) { inner = null; }
      if (!inner || hooked.has(inner)) return;
      const at = () => {
        const o = offset();
        const r = frame.getBoundingClientRect();
        const s = getComputedStyle(frame);
        return { x: o.x + r.x + frame.clientLeft + (parseFloat(s.paddingLeft) || 0), y: o.y + r.y + frame.clientTop + (parseFloat(s.paddingTop) || 0) };
      };
      hook(inner, at);
      hookFrames(inner, at);
    };
    const seen = new WeakSet();
    let queued = false;
    const each = () => {
      queued = false;
      for (const frame of doc.querySelectorAll('iframe, frame')) {
        if (!seen.has(frame)) { seen.add(frame); frame.addEventListener('load', () => tryHook(frame)); }
        tryHook(frame);
      }
    };
    each();
    // At most five looks a second, however busy the page is.
    new MutationObserver(() => { if (!queued) { queued = true; setTimeout(each, 200); } }).observe(doc.documentElement, { childList: true, subtree: true });
  };

  const box = (frame) => {
    const r = frame.getBoundingClientRect();
    const s = getComputedStyle(frame);
    let index = -1;
    for (let i = 0; i < window.frames.length; i += 1) if (window.frames[i] === frame.contentWindow) { index = i; break; }
    const left = frame.clientLeft + (parseFloat(s.paddingLeft) || 0);
    const topEdge = frame.clientTop + (parseFloat(s.paddingTop) || 0);
    return { index, x: r.x + left, y: r.y + topEdge, width: frame.clientWidth - (parseFloat(s.paddingLeft) || 0) - (parseFloat(s.paddingRight) || 0), height: frame.clientHeight - (parseFloat(s.paddingTop) || 0) - (parseFloat(s.paddingBottom) || 0) };
  };

  const setValue = (el, value) => {
    const proto = el.localName === 'select' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const own = Object.getOwnPropertyDescriptor(proto, 'value');
    if (own && own.set) own.set.call(el, value); else el.value = value;
    typed.delete(el);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const pickOption = (el, wanted) => {
    for (const o of el.options) if (wanted.some((w) => String(o.value).trim().toLowerCase() === w || String(o.textContent).trim().toLowerCase() === w)) { setValue(el, o.value); return true; }
    return false;
  };
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

  /** Fills what the user picked into the form of the field named by \`t\` (or, with none, this document). */
  const fill = (t, values) => {
    const ref = t ? byToken.get(t) : null;
    const at = ref ? ref.deref() : null;
    if (t && !at) return [];
    const scope = at ? scopeOf(at) : document;
    const fields = fieldsOf(scope).filter((el) => !isCsc(el) && !el.disabled && !el.readOnly);
    const done = [];
    const empty = (el) => el === at || !el.value;
    if (typeof values.password === 'string') {
      const passwords = fields.filter(isPassword);
      const pw = passwords.find(visible) || passwords[0];
      if (pw) {
        const before = fields.filter((el) => !isPassword(el) && el.localName === 'input' && (el.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING));
        const user = before.filter((el) => isLoginField(el)).pop() || before.pop();
        if (user && typeof values.username === 'string') { setValue(user, values.username); done.push('username'); }
        const account = values.account ? before.filter((el) => el !== user && R.account.test(hint(el))).pop() : null;
        if (account) { setValue(account, values.account); done.push('account'); }
        setValue(pw, values.password);
        done.push('password');
      } else if (at && isIdent(at) && typeof values.username === 'string') {
        // A step that asks for the name alone: the name goes in, the password waits for its own page.
        setValue(at, values.username);
        done.push('username');
      }
    }
    if (typeof values.number === 'string') {
      const field = (at && isCardNumber(at) ? at : null) || fields.find((el) => isCardNumber(el) && empty(el));
      if (field) { setValue(field, values.number); done.push('number'); }
    }
    if (typeof values.name === 'string' && values.name) {
      const field = fields.find((el) => (/(^|\\s)cc-name(\\s|$)/.test(auto(el)) || R.cardName.test(hint(el))) && empty(el));
      if (field) { setValue(field, values.name); done.push('name'); }
    }
    if (values.month > 0) {
      const mm = String(values.month).padStart(2, '0');
      const yy = String(values.year % 100).padStart(2, '0');
      const yyyy = String(values.year);
      const whole = fields.find((el) => el.localName === 'input' && (/(^|\\s)cc-exp(\\s|$)/.test(auto(el)) || (R.cardExp.test(hint(el)) && !R.cardMonth.test(hint(el)) && !R.cardYear.test(hint(el)))) && empty(el));
      if (whole) {
        const long = /yyyy/i.test(String(whole.getAttribute('placeholder'))) || Number(whole.maxLength) >= 7 && Number(whole.maxLength) !== 524288 && !/yy/i.test(String(whole.getAttribute('placeholder')));
        setValue(whole, String(whole.type).toLowerCase() === 'month' ? yyyy + '-' + mm : mm + '/' + (long ? yyyy : yy));
        done.push('exp');
      } else {
        const month = fields.find((el) => /(^|\\s)cc-exp-month(\\s|$)/.test(auto(el)) || R.cardMonth.test(hint(el)));
        const year = fields.find((el) => /(^|\\s)cc-exp-year(\\s|$)/.test(auto(el)) || R.cardYear.test(hint(el)));
        if (month) {
          if (month.localName === 'select') pickOption(month, [mm, String(values.month), MONTHS[values.month - 1], MONTHS[values.month - 1].slice(0, 3)]);
          else setValue(month, mm);
          done.push('exp');
        }
        if (year) {
          if (year.localName === 'select') pickOption(year, [yyyy, yy]);
          else setValue(year, Number(year.maxLength) === 2 ? yy : yyyy);
        }
      }
    }
    if (at && at.isConnected) at.focus();
    return done;
  };

  const api = Object.freeze({
    wait: () => (notes.length ? Promise.resolve(notes.splice(0)) : new Promise((resolve) => { waiter = resolve; })),
    listed: (t) => { listed = typeof t === 'number' ? t : 0; return true; },
    frames: () => [...document.querySelectorAll('iframe, frame')].map(box),
    hasPassword: () => [...document.querySelectorAll('input[type=password]')].some(visible),
    fill,
  });
  Object.defineProperty(globalThis, KEY, { value: api, enumerable: false, configurable: false, writable: false });
  hook(document, () => ({ x: 0, y: 0 }));
  if (TOP) hookFrames(document, () => ({ x: 0, y: 0 }));
  return 'set';
})()`;
}

/** Asks the watcher for its notes: answered at once when it has some, else when it has the next. */
export const waitScript = (key: string): string => `(() => { const w = globalThis[${JSON.stringify(key)}]; return w ? w.wait() : null; })()`;

/** Tells the watcher which field has the list now (0: none). */
export const listedScript = (key: string, token: number): string => `(() => { const w = globalThis[${JSON.stringify(key)}]; return w ? w.listed(${Math.max(0, Math.floor(token))}) : false; })()`;

/** The frames inside this document: where each one's content stands, by its place in `window.frames`. */
export const framesScript = (key: string): string => `(() => { const w = globalThis[${JSON.stringify(key)}]; return w ? w.frames() : []; })()`;


export interface FillValues {
  username?: string;
  account?: string;
  password?: string;
  number?: string;
  name?: string;
  month?: number;
  year?: number;
}

/** Fills the picked login or card; the values go in as one JSON literal. Answers what was filled. */
export function fillScript(key: string, token: number, values: FillValues): string {
  const clean: FillValues = {};
  if (typeof values.username === 'string') clean.username = values.username;
  if (typeof values.account === 'string' && values.account) clean.account = values.account;
  if (typeof values.password === 'string') clean.password = values.password;
  if (typeof values.number === 'string') clean.number = values.number;
  if (typeof values.name === 'string') clean.name = values.name;
  if (typeof values.month === 'number' && typeof values.year === 'number') {
    clean.month = Math.floor(values.month);
    clean.year = Math.floor(values.year);
  }
  return `(() => { const w = globalThis[${JSON.stringify(key)}]; return w ? w.fill(${Math.max(0, Math.floor(token))}, ${JSON.stringify(clean)}) : []; })()`;
}

/** The answer of a fill, read as data. */
export function readFilled(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((part): part is string => typeof part === 'string' && ['username', 'account', 'password', 'number', 'name', 'exp'].includes(part)) : [];
}
