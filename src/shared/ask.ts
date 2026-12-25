// How Mozel asks a question: one card, drawn by the ask view above everything else, beside what it is about (next to
// the address for a page, next to the pressed row or button, in the middle of the window otherwise).
//
// A question's content is data (`Question`). Its place is computed here from what the chrome page measured
// (`Geometry`) and the card's size (`placeCard`). Place-independent rules live here too: who gets the keyboard, what
// Escape answers.

import { v, type Infer } from './validate.ts';
import type { SystemKind } from './system-access.ts';
import { displayHost, originOf } from './url.ts';
import type { MergeWay } from './tasks.ts';

/**
 * What an answer does. `out`: the way out (nothing happens). `go`: the plain yes. `destroy`:
 * a yes that cannot be undone (it carries the warm tint). `other`: something beside the point.
 */
type AskRole = 'out' | 'go' | 'destroy' | 'other';

/**
 * What kind of question it is. An `offer` and a `permission` leave the page in use; a `guard`
 * and a `destroy` hold the window until they are answered; a `notice` only says something.
 */
type AskKind = 'offer' | 'permission' | 'guard' | 'destroy' | 'notice';

const ASK_ICONS = [
  'alert', 'archive', 'bell', 'camera', 'card', 'clipboard', 'copy', 'download', 'external', 'file', 'folder',
  'history', 'import', 'info', 'key', 'layout', 'location', 'monitor', 'power', 'terminal', 'trash',
] as const;
export type AskIcon = (typeof ASK_ICONS)[number];

/** Words. A `{ site }` part is a name in a stronger voice: who asks, or what it is about. */
export type AskWords = Array<string | { site: string }>;

export interface AskAction {
  id: string;
  label: string;
  role: AskRole;
}

/** One of several things to choose between (an account on a security key), a row of its own above the actions. */
export interface AskChoice {
  id: string;
  label: string;
  /** A quieter second line (the account's own name, under the name it shows). */
  detail?: string;
}

/**
 * A field to type into above the actions (a security key's PIN). What is typed goes back with the answer to the `go`
 * action only, and the field is emptied as the card is answered.
 */
interface AskField {
  label: string;
  /** Shown as dots, never kept by the ask page, never spoken back by spellcheck or autofill. */
  secret: boolean;
  /** The least and most characters the field takes; the go action waits until the least is there. */
  minLength: number;
  maxLength: number;
  /** A line under the field after a wrong try ("Wrong PIN. 5 tries left."), read out when it changes. */
  error: string | null;
}

export interface Question {
  kind: AskKind;
  /** Who raised it: the user's own command, a page, or the app by itself. */
  raised: 'you' | 'page' | 'app';
  icon: AskIcon;
  /** The question, in one line. */
  title: AskWords;
  /** What happens next, in a quieter voice; only where there is something to say. */
  detail: AskWords | null;
  /** What would run if the answer is yes, exactly as it is written: drawn in a part of its own, its lines as lines, that scrolls when it is long. */
  code?: string;
  /** A still quieter line under it. */
  note: string | null;
  /** The label of a checkbox that keeps the answer; null where it cannot be kept. */
  remember: string | null;
  /** Rows to choose between, each an answer of its own; the keyboard starts on the first. */
  choices?: AskChoice[];
  /** A field to type into; the keyboard starts in it. */
  field?: AskField;
  /** The way out first, the action last (it stands on the right). */
  actions: AskAction[];
  /**
   * Where the keyboard starts, where the rule below would have it elsewhere. A page's question that
   * leaves the page in use takes the keyboard only where it says so (the page waits on the user).
   */
  start: 'out' | 'go' | null;
}

/** What a question is about, which is where it stands. */
export type About =
  /** Nothing with a place: the middle of the window. */
  | { at: 'window' }
  /** The page of a tab: beside the address. It shows while that page is in view. */
  | { at: 'address'; itemId: string | null }
  | { at: 'item'; itemId: string }
  /** The pane of an item, as a surface the card stands over. */
  | { at: 'pane'; itemId: string }
  /** A space's disc. */
  | { at: 'space'; spaceId: string }
  /** An element the chrome page keeps under this name (the button that was pressed). */
  | { at: 'element'; token: string };

export interface Answer {
  /** The `id` of the action that was chosen. */
  action: string;
  remember: boolean;
  /** What was typed into the question's field, with its go action; absent otherwise. */
  value?: string;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the chrome page measured, in the window's CSS pixels. */
export interface Geometry {
  window: { width: number; height: number };
  /** What the question is about; null when it has no place on screen. */
  anchor: Rect | null;
  /** The sidebar the anchor stands in: the card goes beside it, level with the anchor. */
  beside: Rect | null;
  /** The anchor is a surface the card stands over (a pane), not a thing it points at. */
  over: boolean;
}

export interface Size {
  width: number;
  height: number;
}

interface Notch {
  /** The edge of the card the notch sits on. */
  side: 'left' | 'up' | 'down';
  /** Its middle, measured along that edge from the card's top or left. */
  at: number;
}

type Placement =
  | { kind: 'mid' }
  | {
      kind: 'at';
      /** The card's top left, in the window's CSS pixels. */
      x: number;
      y: number;
      notch: Notch | null;
      /** Where it grows from, measured from the card's top left: the tip of its notch. */
      origin: { x: number; y: number };
    };

/** The card's two shapes: beside its cause, or in the middle of the window. */
export type Shape = 'at' | 'mid';

// ----- rules that do not depend on the place -----

/** True when the question holds the window until it is answered (the rest is dimmed). */
export function holds(question: Question, about: About): boolean {
  return question.kind === 'destroy' || question.kind === 'guard' || about.at === 'window';
}

/**
 * Which answer has the keyboard when the question arrives; null leaves the keyboard where it
 * is. A page's question does not take it from what is being typed, unless it holds the window or
 * says where it starts (a security key's card: the page itself is waiting on the user).
 * Before something is destroyed the keyboard is on the way out: a stray Enter keeps everything.
 */
export function firstFocus(question: Question, modal: boolean): AskRole | null {
  if (question.raised === 'page') return modal ? 'out' : question.start;
  if (question.start) return question.start;
  if (question.kind === 'destroy') return 'out';
  return 'go';
}

/** The answer Escape gives: the way out, or, where a notice has none, its one plain answer. */
export function wayOut(question: Question): AskAction | null {
  return question.actions.find((a) => a.role === 'out') ?? question.actions.find((a) => a.role === 'go') ?? null;
}

/** The answer ⌘⏎ gives: the deed itself, on purpose. */
export function deed(question: Question): AskAction | null {
  return question.actions.find((a) => a.role === 'destroy') ?? question.actions.find((a) => a.role === 'go') ?? null;
}

// ----- where the card stands -----

/** Between the card and what it points at. */
const GAP = 8;
/** Under or over a button it hangs from. */
const DROP = 10;
/** The least the card keeps from the window's edge. */
const EDGE = 8;
/** How far under its top the card's notch points when there is room: the middle of its first line. */
const LEVEL = 27;
/** The notch keeps this far from the card's rounded corners. */
const CORNER = 18;
/** Under the bar of a pane the card stands over. */
const UNDER_BAR = 52;
/**
 * Room around the card for its notch and its shadow, where the view covers only the card. The
 * shadow reaches further than this: the ask page fades it out towards the view's edges, so that
 * it does not end in a line and the page around the card keeps as much of the pointer as it can.
 */
export const MARGIN = { left: 24, top: 16, right: 34, bottom: 50 };

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), Math.max(low, high));

/**
 * Where a card of `size` stands. Beside the sidebar, level with its cause, when
 * the cause is in there (the sidebar stays in sight); under a button anywhere else, or above
 * it where there is no room below; in the middle when nothing fits or nothing is there.
 */
export function placeCard(geometry: Geometry, size: Size): Placement {
  const { anchor, beside, window } = geometry;
  if (!anchor) return { kind: 'mid' };
  if (size.width + 2 * EDGE > window.width || size.height + 2 * EDGE > window.height) return { kind: 'mid' };
  const right = window.width - size.width - EDGE;
  const bottom = window.height - size.height - EDGE;
  if (geometry.over) {
    return {
      kind: 'at',
      x: Math.round(clamp(anchor.x + (anchor.width - size.width) / 2, EDGE, right)),
      y: Math.round(clamp(anchor.y + UNDER_BAR, EDGE, bottom)),
      notch: null,
      origin: { x: size.width / 2, y: 0 },
    };
  }
  if (beside) {
    const x = Math.round(beside.x + beside.width + GAP);
    if (x <= right) {
      const middle = anchor.y + anchor.height / 2;
      const y = Math.round(clamp(middle - LEVEL, EDGE, bottom));
      const at = Math.round(clamp(middle - y, CORNER, size.height - CORNER));
      return { kind: 'at', x, y, notch: { side: 'left', at }, origin: { x: -GAP, y: at } };
    }
  }
  const middle = anchor.x + anchor.width / 2;
  const x = Math.round(clamp(middle - LEVEL, EDGE, right));
  const at = Math.round(clamp(middle - x, CORNER, size.width - CORNER));
  const below = Math.round(anchor.y + anchor.height + DROP);
  if (below <= bottom) return { kind: 'at', x, y: below, notch: { side: 'up', at }, origin: { x: at, y: -GAP } };
  const above = Math.round(anchor.y - DROP - size.height);
  if (above >= EDGE) return { kind: 'at', x, y: above, notch: { side: 'down', at }, origin: { x: at, y: size.height + GAP } };
  return { kind: 'mid' };
}

/**
 * The part of the window the ask view covers: all of it while the question holds the window,
 * else the card and the room its shadow needs, so that the page around it stays in use.
 */
export function viewRect(placement: Placement, size: Size, window: { width: number; height: number }, modal: boolean): Rect {
  if (modal || placement.kind === 'mid') return { x: 0, y: 0, width: window.width, height: window.height };
  const x = Math.max(0, placement.x - MARGIN.left);
  const y = Math.max(0, placement.y - MARGIN.top);
  return {
    x,
    y,
    width: Math.min(window.width, placement.x + size.width + MARGIN.right) - x,
    height: Math.min(window.height, placement.y + size.height + MARGIN.bottom) - y,
  };
}

// ----- questions asked from more than one place -----

const CANCEL: AskAction = { id: 'cancel', label: 'Cancel', role: 'out' };

/** A question before something is destroyed: Cancel, and the deed under its own name. */
export function destroyQuestion(options: { icon: AskIcon; title: string; detail?: AskWords | string; note?: string; deed: string }): Question {
  return {
    kind: 'destroy',
    raised: 'you',
    icon: options.icon,
    title: [options.title],
    detail: options.detail === undefined ? null : typeof options.detail === 'string' ? [options.detail] : options.detail,
    note: options.note ?? null,
    remember: null,
    actions: [CANCEL, { id: 'go', label: options.deed, role: 'destroy' }],
    start: null,
  };
}

/** How each way of merging is named on a button and in a menu, and what it does, in a few words. */
export const MERGE_WORDS: Record<MergeWay, { label: string; says: string }> = {
  squash: { label: 'Squash and Merge', says: 'Squashed: its commits become one' },
  merge: { label: 'Merge Commit', says: 'With a merge commit: its commits stay as they are' },
  rebase: { label: 'Rebase and Merge', says: 'Rebased: its commits are put on top one by one' },
};

/**
 * Before a task's pull request is merged on the host, in one way (the one used last for the repository, or the way of
 * one commit). Where the host allows others, "Another Way…" stands beside it: it closes the card for a menu of them.
 */
export function mergeQuestion(title: string, base: string | null, way: MergeWay, others: boolean): Question {
  return {
    kind: 'destroy',
    raised: 'you',
    icon: 'folder',
    title: [`Merge “${title}” into ${base ?? 'its base'} on the host?`],
    detail: [`${MERGE_WORDS[way].says}. This cannot be taken back from here.`],
    note: null,
    remember: null,
    actions: [CANCEL, ...(others ? [{ id: 'another', label: 'Another Way…', role: 'other' } satisfies AskAction] : []), { id: way, label: MERGE_WORDS[way].label, role: 'destroy' }],
    start: null,
  };
}

/**
 * Google refused the sign-in because of the browser (shared/refused.ts). Shown beside the address, with the one way
 * out that helps: open the page in the system's default browser.
 */
export function signInRefusedQuestion(host: string, options: { agents?: boolean } = {}): Question {
  // In a tab lent to a conversation (or a window its page opened) the sign-in belongs to the conversation's own profile:
  // a sign-in made in another browser never reaches it, so that way out is not offered.
  if (options.agents) {
    return {
      kind: 'notice',
      raised: 'app',
      icon: 'external',
      title: ['Google turned this sign-in away'],
      detail: ['It did not accept the browser this time. A sign-in in another browser would not reach this conversation’s tab.'],
      note: null,
      remember: null,
      actions: [{ id: 'stay', label: 'OK', role: 'go' }],
      start: null,
    };
  }
  return {
    kind: 'notice',
    raised: 'app',
    icon: 'external',
    title: ['Google turned this sign-in away'],
    detail: ['It did not accept the browser this time. ', { site: host.slice(0, 80) }, ' can be opened in your default browser instead.'],
    note: null,
    remember: null,
    actions: [
      { id: 'stay', label: 'Not Now', role: 'out' },
      { id: 'open', label: 'Open in Default Browser', role: 'go' },
    ],
    start: null,
  };
}

/**
 * Before words are written on a pull request on the host, in the user's name: where they go and
 * what they say, shown in full before they leave the machine.
 */
export function hostWordsQuestion(options: { title: string; where: string; words: string; deed: string }): Question {
  // Within what a question carries (600 a part, 300 a name): the end of a long path, the start of long words.
  const words = options.words.length > 580 ? `${options.words.slice(0, 580)}…` : options.words;
  const where = options.where.length > 300 ? `…${options.where.slice(-299)}` : options.where;
  return {
    kind: 'offer',
    raised: 'you',
    icon: 'external',
    title: [options.title],
    detail: [{ site: where }, ` · “${words}”`],
    note: 'Written with your own gh, in your name.',
    remember: null,
    actions: [CANCEL, { id: 'go', label: options.deed, role: 'go' }],
    start: null,
  };
}

/**
 * Reload on a page a form was sent for: the page comes again only with the form sent again. The keyboard starts on the
 * way out, since what the form did would be done twice.
 */
export function resendQuestion(host: string): Question {
  return {
    kind: 'guard',
    raised: 'you',
    icon: 'alert',
    title: ['Send the form again?'],
    detail: [...(host ? [{ site: host.slice(0, 80) }, ' made this page'] : ['This page was made']), ' from a form you sent. Loading it again sends the form again: an order or a payment would be made twice.'],
    note: null,
    remember: null,
    actions: [CANCEL, { id: 'send', label: 'Send Again', role: 'go' }],
    start: 'out',
  };
}

/** From this many on, tabs that are opened at one stroke are asked about first. */
export const MANY_TABS = 12;

/**
 * Before many tabs are opened at one stroke (every bookmark of a folder): each of them loads a
 * page, and a folder of a hundred is a hundred pages at once.
 */
export function manyTabsQuestion(count: number, from: string): Question {
  return {
    kind: 'offer',
    raised: 'you',
    icon: 'folder',
    title: [`Open ${count} tabs from `, { site: from.slice(0, 80) }, '?'],
    detail: null,
    note: null,
    remember: null,
    actions: [CANCEL, { id: 'open', label: `Open ${count} Tabs`, role: 'go' }],
    start: 'go',
  };
}

/**
 * Before an extension of the Chrome Web Store is added: what it can do, in words, and what of
 * it Mozel lacks. Asked after its file was fetched and verified, and before anything of it runs.
 * `from` follows its version in the note: where it comes from, for one brought over from another
 * browser (`broughtFrom`).
 */
export function extensionQuestion(ext: { name: string; version: string; can: readonly string[]; missing: readonly string[] }, from = 'from the Chrome Web Store'): Question {
  const can = ext.can.slice(0, 6);
  return {
    kind: 'offer',
    raised: 'you',
    icon: 'download',
    title: ['Add ', { site: ext.name.slice(0, 80) }, ' to Mozel?'],
    detail: [can.length > 0 ? `It can: ${can.map((line, n) => (n === 0 ? line : line.charAt(0).toLowerCase() + line.slice(1))).join('; ')}.` : 'It asks for nothing that reaches your pages or your data.'],
    note:
      ext.missing.length > 0
        ? `It uses parts of Chrome that Mozel does not have (${ext.missing.slice(0, 4).join(', ')}): some of it will not work. Version ${ext.version}, ${from}.`
        : `Version ${ext.version}, ${from}. Mozel has a part of what Chrome offers extensions: some of it may not work.`,
    remember: null,
    actions: [CANCEL, { id: 'add', label: 'Add', role: 'go' }],
    start: null,
  };
}

/**
 * Where an extension brought over from another browser comes from, for its question's note. A copy without a key in
 * its manifest gets its id from the folder Mozel copied it to, so not the one it had there.
 */
export function broughtFrom(way: 'copy' | 'folder', browser: string, newId: boolean): string {
  if (way === 'folder') return 'used from its folder, which stays where it is';
  return `copied from ${browser}; Mozel won’t update it${newId ? '. Its manifest has no key, so its id here is a new one' : ''}`;
}

/** What a site may ask for, in the words that follow "wants to". */
const PERMISSION_TEXT: Record<string, [AskIcon, string]> = {
  media: ['camera', 'use your camera or microphone'],
  geolocation: ['location', 'know your location'],
  'geolocation-approximate': ['location', 'know your approximate location'],
  notifications: ['bell', 'show notifications'],
  'clipboard-read': ['clipboard', 'read your clipboard'],
  'display-capture': ['monitor', 'share your screen'],
  midi: ['alert', 'use MIDI devices'],
  midiSysex: ['alert', 'control MIDI devices'],
  pointerLock: ['alert', 'hide the mouse pointer'],
  'idle-detection': ['alert', 'know when you are away'],
  'local-fonts': ['alert', 'read your installed fonts'],
  'local-network': ['alert', 'reach devices on your local network'],
  'local-network-access': ['alert', 'reach devices on your local network'],
  'window-management': ['monitor', 'manage windows on your screens'],
  keyboardLock: ['alert', 'capture keyboard shortcuts'],
  // Not a web permission: a new tab the page opened by itself was held back (main/tabs.ts).
  popups: ['external', 'open a new tab by itself'],
};

/** Who asks, as it is shown: the origin, without the scheme where that is https. */
export function siteName(origin: string): string {
  return origin.replace(/^https:\/\//, '');
}

/** "<site> wants to use your camera": a site's request, beside the address of its page. */
export function permissionQuestion(prompt: { origin: string; permission: string; detail: string | null; rememberable: boolean }): Question {
  const [icon, verb] = PERMISSION_TEXT[prompt.permission] ?? ['alert', `use “${prompt.permission}”`];
  const which = prompt.permission === 'media' && prompt.detail ? ` (${prompt.detail.replace('video', 'camera').replace('audio', 'microphone')})` : '';
  return {
    kind: 'permission',
    raised: 'page',
    icon,
    title: [{ site: siteName(prompt.origin) }, ` wants to ${verb}${which}`],
    detail: null,
    note: null,
    // A private space keeps no answers, and some permissions are asked every time.
    remember: prompt.rememberable ? 'Remember' : null,
    actions: [
      { id: 'block', label: 'Block', role: 'out' },
      { id: 'allow', label: 'Allow', role: 'go' },
    ],
    start: null,
  };
}

/** Where macOS's own leave is given, as System Settings names it. */
const SYSTEM_PANES: Record<SystemKind, [string, string]> = {
  microphone: ['the microphone', 'Microphone'],
  camera: ['the camera', 'Camera'],
  screen: ['your screen', 'Screen Recording'],
};

/**
 * macOS said no to the microphone, the camera or the screen: nothing can be heard or seen until it is allowed there.
 * A grant for the screen takes effect when Mozel is opened again; the others at once.
 */
export function systemRefusedQuestion(kind: SystemKind): Question {
  const [what, pane] = SYSTEM_PANES[kind];
  return {
    kind: 'notice',
    raised: 'app',
    icon: kind === 'screen' ? 'monitor' : 'camera',
    title: [`macOS does not let Mozel use ${what}`],
    detail: [`Allow Mozel under Privacy & Security › ${pane} in System Settings, then ${kind === 'screen' ? 'open Mozel again' : 'try again'}.`],
    note: null,
    remember: null,
    actions: [
      { id: 'close', label: 'Not Now', role: 'out' },
      { id: 'settings', label: 'Open System Settings', role: 'go' },
    ],
    start: null,
  };
}

/** A screen, a window or the page's own tab, as the card that chooses what a page may see lists it. */
interface ShareRow {
  /** `tab`, `screen-<n>` or `window-<n>`: the place in the list main keeps. */
  id: string;
  label: string;
  detail?: string;
}

/**
 * A page asked to see a screen, a window or its tab (`getDisplayMedia`), and the user allowed it: what it may see is
 * chosen here, a row at a time. Where macOS does not let Mozel see the screen, only the tab is offered, and the card
 * says where to allow the rest.
 */
export function shareQuestion(origin: string, rows: readonly ShareRow[], screenAllowed: boolean): Question {
  return {
    kind: 'permission',
    raised: 'page',
    icon: 'monitor',
    title: ['Choose what ', { site: siteName(originOf(origin)) }, ' may see'],
    detail: screenAllowed ? null : ['macOS does not let Mozel share your screen or other windows yet: allow Mozel under Privacy & Security › Screen Recording in System Settings, then open Mozel again.'],
    note: null,
    remember: null,
    choices: rows.slice(0, 12).map((row) => ({ id: row.id, label: row.label.slice(0, 120), ...(row.detail ? { detail: row.detail.slice(0, 160) } : {}) })),
    actions: screenAllowed ? [CANCEL] : [CANCEL, { id: 'settings', label: 'Open System Settings', role: 'other' }],
    start: 'out',
  };
}

/** A link for another app: asked for the site that wants it opened, or for the user who typed it. */
export function externalQuestion(prompt: { url: string; origin: string; rememberable: boolean }): Question {
  const scheme = prompt.url.split(':')[0] ?? '';
  const shown = prompt.url.length > 80 ? `${prompt.url.slice(0, 80)}…` : prompt.url;
  // Who asks: a site (its answer is kept for that site only), or the user who typed the link.
  const typed = prompt.origin === 'typed';
  return {
    kind: typed ? 'offer' : 'permission',
    raised: typed ? 'you' : 'page',
    icon: 'external',
    title: typed ? ['Open this link in another app?'] : [{ site: siteName(prompt.origin) }, ' wants to open a link in another app'],
    detail: [{ site: shown }],
    note: null,
    remember: prompt.rememberable ? (typed ? `Always for ${scheme}:` : `Always for ${scheme}: from this site`) : null,
    actions: [CANCEL, { id: 'open', label: 'Open', role: 'go' }],
    start: null,
  };
}

/** The most of an address that a card shows; past it, its length is said. */
const ADDRESS_SHOWN = 4_000;

/** A page of this Mac wants to open a website at an address its script put together (shared/local-links.ts): shown whole. */
export function localLinkQuestion(url: string): Question {
  return {
    kind: 'permission',
    raised: 'page',
    icon: 'external',
    title: ['Open ', { site: displayHost(url).slice(0, 80) }, '?'],
    detail: ['A script in this page put the address together. What it holds goes to the website.'],
    code: url.length > ADDRESS_SHOWN ? `${url.slice(0, ADDRESS_SHOWN)}… (${url.length.toLocaleString('en-US')} characters)` : url,
    note: 'The page is a file on this Mac. It cannot reach the network by itself.',
    remember: null,
    actions: [CANCEL, { id: 'open', label: 'Open', role: 'go' }],
    start: null,
  };
}

// ----- what crosses between the processes -----

const token = v.string({ min: 1, max: 64, pattern: /^[A-Za-z0-9_-]+$/ });
const words = v.array(v.union([v.string({ max: 600 }), v.object({ site: v.string({ max: 300 }) })]), { max: 8 });
const length = v.number({ min: -32768, max: 32768 });
const rect = v.object({ x: length, y: length, width: length, height: length });

export const questionSchema = v.object({
  kind: v.enum(['offer', 'permission', 'guard', 'destroy', 'notice']),
  raised: v.enum(['you', 'page', 'app']),
  icon: v.enum(ASK_ICONS),
  title: words,
  detail: v.nullable(words),
  note: v.nullable(v.string({ max: 300 })),
  remember: v.nullable(v.string({ max: 80 })),
  choices: v.optional(v.array(v.object({ id: token, label: v.string({ min: 1, max: 120 }), detail: v.optional(v.string({ min: 1, max: 160 })) }), { max: 12 })),
  field: v.optional(v.object({ label: v.string({ min: 1, max: 80 }), secret: v.boolean(), minLength: v.number({ int: true, min: 0, max: 128 }), maxLength: v.number({ int: true, min: 1, max: 128 }), error: v.nullable(v.string({ max: 160 })) })),
  actions: v.array(v.object({ id: token, label: v.string({ min: 1, max: 40 }), role: v.enum(['out', 'go', 'destroy', 'other']) }), { max: 3 }),
  start: v.nullable(v.enum(['out', 'go'])),
});

export const aboutSchema = v.union([
  v.object({ at: v.literal('window') }),
  v.object({ at: v.literal('address'), itemId: v.nullable(token) }),
  v.object({ at: v.literal('item'), itemId: token }),
  v.object({ at: v.literal('pane'), itemId: token }),
  v.object({ at: v.literal('space'), spaceId: token }),
  v.object({ at: v.literal('element'), token }),
]);

export const geometrySchema = v.object({
  window: v.object({ width: v.number({ min: 0, max: 32768 }), height: v.number({ min: 0, max: 32768 }) }),
  anchor: v.nullable(rect),
  beside: v.nullable(rect),
  over: v.boolean(),
});

export const askToken = token;

// The schemas match the types above (a mismatch fails the type check here).
const _question: Question = null as unknown as Infer<typeof questionSchema>;
const _about: About = null as unknown as Infer<typeof aboutSchema>;
const _geometry: Geometry = null as unknown as Infer<typeof geometrySchema>;
void _question;
void _about;
void _geometry;

/** What the ask page is told to draw. */
export interface AskShow {
  id: string;
  question: Question;
  shape: Shape;
  /** The window is held: a scrim lies under the card. */
  modal: boolean;
  /** The scrim is the light one (the card stands beside its cause, which stays readable). */
  light: boolean;
  /** No motion: the keyboard asked, or the card was up before. */
  still: boolean;
  /** The answer that gets the keyboard; null leaves it where it is. */
  focus: AskRole | null;
}

/** Where the ask page puts the card, in its own view's CSS pixels. */
export interface AskPlace {
  id: string;
  mid: boolean;
  x: number;
  y: number;
  notch: Notch | null;
  origin: { x: number; y: number };
  /** The size of the view itself (said here: the page's own size follows a moment later). */
  width: number;
  height: number;
  /** The card arrives now (the first placing); later ones only move it. */
  arrive: boolean;
}
