// What a browser's password manager does unasked, decided here (no Electron, no DOM), so the
// rules are unit-tested: which fields of a page are a login or a card, what a form held when it
// was sent, whether Mozel offers to keep it, which frames a card may go into, and where the list
// under a field stands. The page's own part is a fixed script (shared/autofill-page.ts); what it
// says is read here as data.

/** What a field is for, as far as Mozel cares. */
export type FieldRole = 'username' | 'password' | 'card-number' | 'card-name' | 'card-exp' | 'card-exp-month' | 'card-exp-year' | 'card-csc' | 'other';

/**
 * Words in a field's name, id, placeholder, label and aria-label that say what it is for, as
 * sources of case-blind regular expressions. The page script is built from the same sources.
 * The security code is matched first: its value is never read, in the page or here.
 */
export const HINTS = {
  csc: 'cvc|cvv|csc|cvn|cid\\b|security.?code|card.?code|verification.?(code|number|value)|card.?verif|セキュリティ',
  cardNumber: 'card.?(num|no\\b|#)|cc.?num|cardnumber|ccno\\b|credit.?card|debit.?card|cc-?number|kartennummer|tarjeta|carte|カード番号',
  cardName: 'name.?on.?card|card.?holder|cardholder|holder.?name|cc.?name|nameoncard|card.?name|カード名義',
  cardExp: 'expir|exp.?date|\\bexp\\b|mm.?/.?yy|valid.?thru|valid.?until|cc.?exp|有効期限',
  cardMonth: 'exp.*mon|exp.?mm\\b|cc.?mon|exp.?mo\\b|ccmonth|card.?month',
  cardYear: 'exp.*year|exp.?yy|cc.?year|exp.?yr|ccyear|card.?year',
  username: 'user|login|e.?mail|account|identifier|sign.?in|log.?in|nick|phone|mobile|メール|ユーザー|アカウント',
  newPassword: 'new|confirm|repeat|again|retype|re-?enter|verify|create|register|sign.?up|password.?2|pass.?2|confirmation',
  currentPassword: 'current|old|existing|present',
  otp: 'otp|one.?time|2fa|totp|verification|sms|auth.?code|passcode|\\bpin\\b|token',
  /** A field that names the account a user belongs to, beside the user's own name (a cloud console's account id or alias, a tenant, a workspace). */
  account: '^account\\b|\\baccount.?(id|alias|name|number|no)\\b|\\balias\\b|tenant|workspace|organi[sz]ation|company.?(id|code)|corp.?id|org.?id',
} as const;

const R = Object.fromEntries(Object.entries(HINTS).map(([key, source]) => [key, new RegExp(source, 'i')])) as Record<keyof typeof HINTS, RegExp>;

/** A field of a page, as the page script describes it. */
export interface PageField {
  /** The page script's name for the element (to fill it later). */
  token: number;
  tag: 'input' | 'select';
  /** The input's type (`select` for a select), lower case. */
  type: string;
  /** Its autocomplete attribute, lower case. */
  auto: string;
  /** Its name, id, placeholder, aria-label and label, lower case, cut. */
  hint: string;
  /**
   * What the script read. For a password or a card number only what the user typed (trusted
   * input), else null; for a security code always null.
   */
  value: string | null;
  /** The user's own input changed it. */
  typed: boolean;
  visible: boolean;
}

const tokens = (auto: string): string[] => auto.toLowerCase().split(/\s+/).filter(Boolean);

/** What a field is for: its autocomplete first (cc-csc before anything), then its type, then its words. */
export function fieldRole(field: Pick<PageField, 'type' | 'auto' | 'hint'>): FieldRole {
  const auto = tokens(field.auto);
  if (auto.includes('cc-csc')) return 'card-csc';
  if (auto.includes('cc-number')) return 'card-number';
  if (auto.includes('cc-exp')) return 'card-exp';
  if (auto.includes('cc-exp-month')) return 'card-exp-month';
  if (auto.includes('cc-exp-year')) return 'card-exp-year';
  if (auto.some((t) => t === 'cc-name' || t === 'cc-given-name' || t === 'cc-family-name')) return 'card-name';
  if (auto.includes('one-time-code')) return 'other';
  const hint = field.hint;
  if (R.csc.test(hint)) return 'card-csc';
  if (field.type === 'password') return R.otp.test(hint) && !/pass/i.test(hint) ? 'other' : 'password';
  if (auto.includes('current-password') || auto.includes('new-password')) return 'password';
  if (R.cardNumber.test(hint)) return 'card-number';
  if (R.cardName.test(hint)) return 'card-name';
  if (R.cardMonth.test(hint)) return 'card-exp-month';
  if (R.cardYear.test(hint)) return 'card-exp-year';
  if (R.cardExp.test(hint)) return 'card-exp';
  if (field.type === 'month' && /exp|valid/i.test(hint)) return 'card-exp';
  if (auto.includes('username') || auto.includes('email') || auto.includes('webauthn')) return 'username';
  if (['', 'text', 'email', 'tel'].includes(field.type) && (field.type === 'email' || R.username.test(hint)) && !R.otp.test(hint)) return 'username';
  return 'other';
}

/** A password field's place in a form: the one used to sign in, a new one, or not said. */
export function passwordKind(field: Pick<PageField, 'auto' | 'hint'>): 'current' | 'new' | 'unknown' {
  const auto = tokens(field.auto);
  if (auto.includes('new-password')) return 'new';
  if (auto.includes('current-password')) return 'current';
  if (R.currentPassword.test(field.hint)) return 'current';
  if (R.newPassword.test(field.hint)) return 'new';
  return 'unknown';
}

const USERNAME_MAX = 200;
const PASSWORD_MAX = 500;

export interface LoginCapture {
  username: string;
  /** The account the user belongs to, where the form asks for one beside the name (an account id or alias, a tenant); else empty. */
  account: string;
  /** The password to keep: the new one in a sign-up or a change of password. */
  password: string;
  /** In a change of password: the one it replaces (to find the saved login it updates). */
  previous: string | null;
}

/**
 * What a sent login form held, from the fields the page script described (in the document's
 * order), or null when no password in it came from the user's own input.
 * - One password: that one.
 * - Two the same: a sign-up (a new one and its confirmation): that one.
 * - Two that differ: the one marked current is the previous, the other the new; unmarked, the
 *   second is the new one.
 * - Three or more: the two that are the same are the new one, the first other one the previous.
 * The username is the nearest field before the first password that looks like one and holds
 * something, else any such field; never a value that is the password itself.
 */
export function readLogin(fields: readonly PageField[]): LoginCapture | null {
  const passwords = fields.filter((f) => fieldRole(f) === 'password' && f.typed && typeof f.value === 'string' && f.value.length > 0 && f.value.length <= PASSWORD_MAX);
  if (passwords.length === 0) return null;
  let password: string;
  let previous: string | null = null;
  const values = passwords.map((f) => f.value as string);
  if (values.length === 1) password = values[0]!;
  else {
    const twice = values.find((value, i) => values.indexOf(value) !== i);
    if (twice !== undefined) {
      password = twice;
      previous = values.find((value) => value !== twice) ?? null;
    } else {
      const current = passwords.findIndex((f) => passwordKind(f) === 'current');
      const fresh = passwords.findIndex((f) => passwordKind(f) === 'new');
      const newAt = fresh >= 0 ? fresh : current === 1 ? 0 : 1;
      password = values[newAt]!;
      previous = values[current >= 0 && current !== newAt ? current : newAt === 0 ? 1 : 0] ?? null;
    }
  }
  const firstPassword = fields.indexOf(passwords[0]!);
  const named = (f: PageField): boolean => holdsName(f) && typeof f.value === 'string' && f.value.trim() !== '' && f.value !== password && f.value !== previous;
  return { ...whoSignsIn(fields.filter(named), (f) => fields.indexOf(f) < firstPassword), password, previous };
}

/** A field that names an account beside the user's own name: an account id or alias, a tenant. */
const isAccountField = (f: PageField): boolean => R.account.test(f.hint) && !/user|e.?mail|login|phone/.test(f.hint);
/** A field whose value may say who signs in: a username's, or an account's. */
const holdsName = (f: PageField): boolean => fieldRole(f) === 'username' || (f.tag === 'input' && ['', 'text', 'tel', 'number'].includes(f.type) && isAccountField(f));

/**
 * Who signs in, from the fields that hold a name (in the document's order): the nearest one before
 * the password that is not an account's (else one the page marked `autocomplete=username`, even a
 * hidden one, else any), and the account beside it when the form asks for one.
 */
function whoSignsIn(named: readonly PageField[], before: (f: PageField) => boolean): { username: string; account: string } {
  const people = named.filter((f) => !isAccountField(f));
  const user = people.filter(before).at(-1) ?? people.find((f) => tokens(f.auto).includes('username')) ?? people[0] ?? named.filter(before).at(-1) ?? named[0];
  const account = user ? named.find((f) => f !== user && isAccountField(f)) : undefined;
  const clean = (f: PageField | undefined): string => (f?.value ?? '').trim().slice(0, USERNAME_MAX);
  return { username: clean(user), account: clean(account) };
}

/**
 * The name typed into the first step of a sign-in that asks for it alone (the password comes on a
 * page after it), or null. Only a value from the user's own input counts.
 */
export function readIdentifier(fields: readonly PageField[]): { username: string; account: string } | null {
  if (fields.some((f) => fieldRole(f) === 'password' && f.typed)) return null;
  const named = fields.filter((f) => holdsName(f) && typeof f.value === 'string' && f.value.trim() !== '');
  if (!named.some((f) => f.typed)) return null;
  const who = whoSignsIn(named, () => true);
  return who.username || who.account ? who : null;
}

// ----- cards ----------------------------------------------------------------------------------

export interface CardCapture {
  /** Digits only. */
  number: string;
  name: string;
  /** 1 to 12, or 0 when the form had none. */
  expMonth: number;
  /** Four digits, or 0. */
  expYear: number;
}

/** The digits of a card number as typed (spaces and dashes go); null when it is not one. */
export function cardDigits(input: string): string | null {
  const digits = input.replace(/[\s.-]/g, '');
  if (!/^\d{12,19}$/.test(digits)) return null;
  return luhn(digits) ? digits : null;
}

/** The check every card number carries (ISO/IEC 7812). */
export function luhn(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

export type CardBrand = 'Visa' | 'Mastercard' | 'American Express' | 'Discover' | 'JCB' | 'Diners Club' | 'UnionPay' | 'Card';

/** The network a number belongs to, by its first digits. */
export function cardBrand(digits: string): CardBrand {
  const n = (count: number): number => Number(digits.slice(0, count));
  if (/^4/.test(digits)) return 'Visa';
  if ((n(2) >= 51 && n(2) <= 55) || (n(4) >= 2221 && n(4) <= 2720)) return 'Mastercard';
  if (/^3[47]/.test(digits)) return 'American Express';
  if (/^(6011|65|64[4-9])/.test(digits) || (n(6) >= 622126 && n(6) <= 622925)) return 'Discover';
  if (n(4) >= 3528 && n(4) <= 3589) return 'JCB';
  if (/^(36|38|39|30[0-5])/.test(digits)) return 'Diners Club';
  if (/^62/.test(digits)) return 'UnionPay';
  return 'Card';
}

const fullYear = (year: number): number => (year < 100 ? 2000 + year : year);

/** An expiry as forms write it ("12/28", "12 / 2028", "1228", "2028-12"); null when it is not one. */
export function readExpiry(input: string): { month: number; year: number } | null {
  const text = input.trim();
  let month: number;
  let year: number;
  let m = /^(\d{4})-(\d{1,2})$/.exec(text);
  if (m) {
    year = Number(m[1]);
    month = Number(m[2]);
  } else if ((m = /^(\d{1,2})\s*[/\-.\s]\s*(\d{2}|\d{4})$/.exec(text))) {
    month = Number(m[1]);
    year = fullYear(Number(m[2]));
  } else if ((m = /^(\d{2})(\d{2}|\d{4})$/.exec(text))) {
    month = Number(m[1]);
    year = fullYear(Number(m[2]));
  } else return null;
  if (month < 1 || month > 12 || year < 2000 || year > 2099) return null;
  return { month, year };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** A month as a select or a field holds it: "12", "08", "December", "Dec". 0 when it is none. */
export function readMonth(input: string): number {
  const text = input.trim().toLowerCase();
  const number = /^\d{1,2}/.exec(text);
  if (number) {
    const month = Number(number[0]);
    return month >= 1 && month <= 12 ? month : 0;
  }
  const named = MONTHS.findIndex((name) => text.startsWith(name));
  return named >= 0 ? named + 1 : 0;
}

/** A year as a select or a field holds it: "2028" or "28". 0 when it is none. */
export function readYear(input: string): number {
  const m = /^\s*(\d{4}|\d{2})\s*$/.exec(input);
  if (!m) return 0;
  const year = fullYear(Number(m[1]));
  return year >= 2000 && year <= 2099 ? year : 0;
}

/**
 * What a sent card form held, or null when its number did not come from the user's own input
 * or is not a card number. The security code is never part of it: the script does not read it,
 * and a field said to be one is passed over here too.
 */
export function readCard(fields: readonly PageField[]): CardCapture | null {
  const roles = fields.map((f) => ({ f, role: fieldRole(f) }));
  const numberField = roles.find(({ f, role }) => role === 'card-number' && f.typed && typeof f.value === 'string');
  const number = numberField ? cardDigits(numberField.f.value as string) : null;
  if (!number) return null;
  const valueOf = (role: FieldRole): string => {
    const found = roles.find((r) => r.role === role && typeof r.f.value === 'string' && r.f.value.trim() !== '');
    return found ? (found.f.value as string).trim() : '';
  };
  const name = valueOf('card-name').replace(/\s+/g, ' ').slice(0, 80);
  const whole = readExpiry(valueOf('card-exp'));
  const month = whole?.month ?? readMonth(valueOf('card-exp-month'));
  const year = whole?.year ?? readYear(valueOf('card-exp-year'));
  return { number, name, expMonth: month, expYear: month > 0 ? year : 0 };
}

/** "12/28", or "" when the card has no expiry. */
export function expiryWords(month: number, year: number): string {
  if (month < 1 || month > 12 || year < 2000) return '';
  return `${String(month).padStart(2, '0')}/${String(year % 100).padStart(2, '0')}`;
}

// ----- whether to offer ----------------------------------------------------------------------

const isLoopbackHost = (host: string): boolean => {
  const h = host.toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '[::1]';
};

/**
 * A frame is a safe place for a login or a card when its own address and every one above it
 * are https, or http on this machine (loopback, as browsers count it). An http page anyone on
 * the network can rewrite, and so can any frame inside one.
 */
export function secureChain(urls: readonly string[]): boolean {
  if (urls.length === 0) return false;
  return urls.every((address) => {
    try {
      const url = new URL(address);
      return url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(url.hostname));
    } catch {
      return false;
    }
  });
}

export interface OfferPlace {
  /** The tab is in a private space. */
  private: boolean;
  /** The tab is an agent's (a profile of its conversation's own). */
  agent: boolean;
  /** `secureChain` of the frame the form was in. */
  secure: boolean;
  /** The user said Never for this host. */
  never: boolean;
}

/** Whether a sent form is offered at all, before what is saved is looked at. */
export function mayOffer(place: OfferPlace): boolean {
  return !place.private && !place.agent && place.secure && !place.never;
}

export type LoginOffer = { kind: 'save' } | { kind: 'update'; id: string } | { kind: 'name'; id: string } | null;

/**
 * Save, update, name or nothing, against the logins saved for the host (with their passwords).
 * The same username (and account) with another password: update it. A login kept without a name
 * whose password this is: give it the name. A change of password whose previous one is a saved
 * login's: update that one. The same password again: nothing.
 */
export function loginOffer(capture: LoginCapture, saved: ReadonlyArray<{ id: string; username: string; account?: string; password: string }>): LoginOffer {
  const same = saved.find((entry) => entry.username === capture.username && (entry.account ?? '') === capture.account);
  if (same) return same.password === capture.password ? null : { kind: 'update', id: same.id };
  if (capture.username !== '') {
    const unnamed = saved.find((entry) => entry.username === '' && entry.password === capture.password);
    if (unnamed) return { kind: 'name', id: unnamed.id };
  }
  if (capture.previous !== null) {
    const changed = saved.find((entry) => entry.password === capture.previous && (capture.username === '' || entry.username === ''));
    if (changed) return { kind: 'update', id: changed.id };
  }
  if (capture.username === '' && saved.some((entry) => entry.password === capture.password)) return null;
  return { kind: 'save' };
}

export type CardOffer = { kind: 'save' } | { kind: 'update'; id: string } | null;

/** Save, update (the same number with another expiry or a name where it had none) or nothing. */
export function cardOffer(capture: CardCapture, saved: ReadonlyArray<{ id: string; number: string; name: string; expMonth: number; expYear: number }>): CardOffer {
  const same = saved.find((card) => card.number === capture.number);
  if (!same) return { kind: 'save' };
  const newer = capture.expMonth > 0 && (capture.expMonth !== same.expMonth || capture.expYear !== same.expYear);
  const named = capture.name !== '' && same.name === '';
  return newer || named ? { kind: 'update', id: same.id } : null;
}

// ----- which frames a card goes into ---------------------------------------------------------

export interface CardTarget {
  /** The frame's origin. */
  origin: string;
  /** `secureChain` of the frame. */
  secure: boolean;
  /** It is the frame whose card number field the user focused. */
  focused: boolean;
}

/**
 * Which parts of a card may go into a frame, when the user picked a card under a field.
 * Nothing unless the page the user sees is https (or this machine's) and so is the frame.
 * - The number: into the frame whose field the user focused, or a frame of the page's own
 *   origin. A payment provider's frame (its own origin, as Stripe's fields are) gets it only
 *   when it is that frame.
 * - The name and the expiry: also into frames of the focused frame's origin (a provider that
 *   puts each field in a frame of its own).
 * - Never into a frame of a third origin. The security code is never kept, so never filled.
 */
export function cardParts(target: CardTarget, page: { origin: string; secure: boolean }, focusedOrigin: string): Array<'number' | 'name' | 'exp'> {
  if (!page.secure || !target.secure) return [];
  const own = target.origin === page.origin;
  if (target.focused || own) return ['number', 'name', 'exp'];
  if (target.origin === focusedOrigin) return ['name', 'exp'];
  return [];
}

// ----- the list under a field ----------------------------------------------------------------

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The list's sizes, as fill.css has them. */
export const LIST = { row: 40, pad: 5, foot: 33, gap: 4, minWidth: 248, maxWidth: 340, rows: 5 } as const;
/** Room around the list for its shadow (the view covers it; the page fades it out at the edges). */
export const LIST_MARGIN = { left: 12, top: 8, right: 12, bottom: 18 } as const;

/**
 * Where the list under a field stands, in the window's points: under the field, as wide as the
 * field within bounds, over it when there is no room below inside the tab's view; null when it
 * fits neither way or the field is out of the view.
 * `field` is in the view's points; `view` is the tab's view in the window.
 */
export function listPlace(field: Box, view: Box, rows: number): { bounds: Box; card: Box; above: boolean } | null {
  const shown = Math.min(Math.max(rows, 1), LIST.rows);
  const height = LIST.pad * 2 + shown * LIST.row + LIST.foot;
  const width = Math.round(Math.min(Math.max(field.width, LIST.minWidth), LIST.maxWidth, view.width - 16));
  if (width < 160) return null;
  const top = field.y;
  const bottom = field.y + field.height;
  if (bottom < 0 || top > view.height || field.x + field.width < 0 || field.x > view.width) return null;
  const below = bottom + LIST.gap + height <= view.height;
  const above = !below && top - LIST.gap - height >= 0;
  if (!below && !above) return null;
  const x = Math.round(Math.min(Math.max(field.x, 8), view.width - width - 8));
  const y = Math.round(below ? bottom + LIST.gap : top - LIST.gap - height);
  const card = { x: view.x + x, y: view.y + y, width, height };
  return {
    bounds: { x: card.x - LIST_MARGIN.left, y: card.y - LIST_MARGIN.top, width: width + LIST_MARGIN.left + LIST_MARGIN.right, height: height + LIST_MARGIN.top + LIST_MARGIN.bottom },
    card: { x: LIST_MARGIN.left, y: LIST_MARGIN.top, width, height },
    above,
  };
}

// ----- what the page says --------------------------------------------------------------------

/** What the page script tells, read as data (`readNotes`). */
export type PageNote =
  /** A login or a card form was sent (submit, Enter, a press on its button): what it held. */
  | { t: 'commit'; url: string; fields: PageField[] }
  /** A form was sent with a name the user typed and no password: the first step of a sign-in, perhaps. */
  | { t: 'ident'; url: string; fields: PageField[] }
  /** The page is being left while a typed password or card number was in it. */
  | { t: 'hide'; url: string; fields: PageField[] }
  /** The field of the last commit left the page or was hidden (a login sent by a script). */
  | { t: 'gone'; url: string }
  /** The user put the keyboard in a login field or a card number field (a click or a tab). */
  | { t: 'focus'; url: string; token: number; kind: 'login' | 'card'; byKey: boolean; rect: Box; vw: number; vh: number }
  /** The field with the list left the keyboard, the user typed on in it, or the page scrolled. */
  | { t: 'blur' | 'typing' | 'scroll'; url: string; token: number };

const str = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');
const num = (value: unknown, low = -1e6, high = 1e6): number => (typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(value, low), high) : 0);
const obj = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

function readField(raw: unknown): PageField | null {
  const f = obj(raw);
  const token = num(f['token'], 0, 1e9);
  if (!Number.isInteger(token) || token <= 0) return null;
  const tag = f['tag'] === 'select' ? 'select' : 'input';
  const type = str(f['type'], 20).toLowerCase();
  const auto = str(f['auto'], 100).toLowerCase();
  const hint = str(f['hint'], 200).toLowerCase();
  const csc = fieldRole({ type, auto, hint }) === 'card-csc';
  // A value said to be a security code's is dropped here as well as in the page.
  const given = f['value'];
  const value = csc || typeof given !== 'string' ? null : given.slice(0, PASSWORD_MAX);
  return { token, tag, type, auto, hint, value, typed: f['typed'] === true && value !== null, visible: f['visible'] === true };
}

const readBox = (raw: unknown): Box => {
  const b = obj(raw);
  return { x: num(b['x']), y: num(b['y']), width: num(b['width'], 0), height: num(b['height'], 0) };
};

/** The page script's answer: a list of notes, each checked and cut; whatever is not one is left out. */
export function readNotes(raw: unknown): PageNote[] {
  if (!Array.isArray(raw)) return [];
  const out: PageNote[] = [];
  for (const item of raw.slice(0, 60)) {
    const n = obj(item);
    const url = str(n['url'], 2048);
    const t = n['t'];
    if (t === 'commit' || t === 'hide' || t === 'ident') {
      const fields = Array.isArray(n['fields']) ? n['fields'].slice(0, 40).map(readField).filter((f): f is PageField => f !== null) : [];
      out.push({ t, url, fields });
    } else if (t === 'gone') out.push({ t, url });
    else if (t === 'focus') {
      const token = num(n['token'], 0, 1e9);
      const kind = n['kind'] === 'card' ? 'card' : n['kind'] === 'login' ? 'login' : null;
      if (!kind || !Number.isInteger(token) || token <= 0) continue;
      out.push({ t, url, token, kind, byKey: n['byKey'] === true, rect: readBox(n['rect']), vw: num(n['vw'], 0), vh: num(n['vh'], 0) });
    } else if (t === 'blur' || t === 'typing' || t === 'scroll') out.push({ t, url, token: num(n['token'], 0, 1e9) });
  }
  return out;
}
