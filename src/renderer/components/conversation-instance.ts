// The state of a conversation drawn by Mozel (components/conversation.ts): what the page is given to draw with, and
// `Instance`, one a tab, which every part of the conversation draws into and keeps between redraws.

import type { AgentAccess, AgentTurn, Entry, PictureType } from '../../shared/agent.ts';
import type { DesignLook } from '../../shared/page-element.ts';
import type { IconName } from '../lib/dom.ts';
import type { HostLimits } from '../../shared/agent-hosts.ts';
import type { ClipKind, ContextClip } from '../../shared/context-clip.ts';
import type { LoadedThread, Threads } from '../lib/threads.ts';
import type { KeptPlace, ScrollKeeper } from '../lib/scroll-keep.ts';
import type { PictureSize } from '../lib/picture-copy.ts';
import type { Store } from '../store.ts';

export interface ConversationDeps {
  threads: Threads;
  store: Store;
  report: (error: unknown) => void;
  openLink: (url: string) => void;
  /** The review drawer at what one turn changed. */
  reviewTurn: (itemId: string, threadId: string, turnId: string) => void;
  find: () => void;
  /** The iOS Simulator drawer; absent where there is none (another system, a window of its own). */
  simulator?: () => void;
  /** Drawn in a window of its own (renderer/conversation-window.ts), so it offers no "open in a window". */
  solo?: boolean;
  /** A part of the conversation was saved as a file: shown in a toast with Show in Finder (`id` is main's). */
  saved?: (name: string, id: string) => void;
}

export interface PendingImage {
  mediaType: PictureType;
  data: string;
  url: string;
}

/** A picture of this machine that an answer names: read when it comes near the view, and held as a copy (lib/picture-copy.ts). */
export interface AnswerPicture {
  /** Its size in the file; null where it is not one to draw. */
  size: Promise<PictureSize | null>;
  /** The same, once known. */
  drawn: PictureSize | null;
  copy: string | null;
  making: Promise<void> | null;
}

export interface TurnDom {
  el: HTMLElement;
  blocks: Map<string, { el: HTMLElement; sig: unknown[] }>;
  foot: HTMLElement;
  footSig: string;
  /** The line an ended turn's work folds into. Kept once made so it keeps the keyboard. */
  fold?: HTMLButtonElement;
  foldSig?: string;
  /** What it was last drawn from, and whether it was the last turn then (its foot says how the conversation stands). */
  from?: { turn: AgentTurn; entries: Entry[]; last: boolean };
}

export interface CompletionItem {
  value: string;
  label: string;
  says: string;
  /** What is inserted instead of `value`, made when the row is chosen (e.g. another conversation's last answer). */
  make?: () => Promise<string>;
  /** A pull request from the `#` list: its number, and what the agent is told of it when the message is sent. */
  pull?: { number: number; ref: string };
  /** The icon its row carries, where it differs from the list's own (a model among files). */
  sign?: IconName;
}
interface Completion {
  kind: 'command' | 'file' | 'pull' | 'skill';
  from: number;
  items: CompletionItem[];
  index: number;
}

/**
 * A message sent and not yet in the conversation: drawn at once where it will stand (a bubble, or a queue row while a
 * turn works) until the host's own entry or queued row arrives. `count` is how many user messages and queued rows the
 * conversation holds once it arrives.
 */
export interface Sending {
  id: number;
  words: string;
  /** The chips that went with it (what a page or a board handed the field): drawn under the words while it sends. */
  clips: ReadonlyArray<{ kind: ClipKind; label: string }>;
  pictures: number;
  queued: boolean;
  count: number;
  /** When the host said it took the message; null while main has not answered. */
  acked: number | null;
  el: HTMLElement | null;
  /**
   * A new quick chat's first message: it waits for the host's own entry while the chat is at rest (a host begins its
   * run seconds after the thread is made), up to SENDING_MAX_MS.
   */
  first?: boolean;
}

export interface Instance {
  itemId: string;
  threadId: string;
  presetId: string;
  /** A page's own conversation, in the panel beside its page: drawn compact, without a task's tools. */
  page: boolean;
  el: HTMLElement;
  /**
   * Where the reader is (the turn in sight and its offset), saved while they scroll and restored when shown again:
   * moving the element or hiding its holder resets its scroller to 0.
   */
  keeper: ScrollKeeper | null;
  stop: () => void;
  loaded: LoadedThread | null;
  frame: number;
  /**
   * Every turn is looked at in the next drawing: something the reader opened or the page learnt may stand in any of them.
   * Not set by the agent's own words, which change the last turn (`ConversationTranscript.drawTranscript`).
   */
  lookAtAll: boolean;
  /** Whether a request waited when it was last drawn: its card may leave any turn. */
  askedBefore: boolean;
  /** The calls whose output, answer or diff was asked of the host as they were opened, and whether it came to nothing. */
  askedWhole: Map<string, 'asked' | 'failed'>;
  scrollEl: HTMLElement;
  colEl: HTMLElement;
  emptyEl: HTMLElement;
  jumpBtn: HTMLButtonElement;
  turns: Map<string, TurnDom>;
  /** Runs of calls whose rows are folded under their heading. */
  foldedWork: Set<string>;
  /** Ended turns whose work the user unfolded (an ended turn shows its work as one line). */
  openTurns: Set<string>;
  openTools: Set<string>;
  openThoughts: Set<string>;
  /** The opened pastes of sent messages (`<entry id>:<n>`), and each box's scroll position. */
  openPastes: Set<string>;
  pasteScrolls: Map<string, number>;
  following: boolean;
  /** Where the transcript was scrolled to last, by the reader or by following: tells a step up from the answer growing. */
  scrolledTo: number;
  askEl: HTMLElement;
  /** Shown above the field while the request card is out of sight: what is asked, and a button to show the card. */
  askStripEl: HTMLElement;
  /** Whether the request card is in sight (an IntersectionObserver on the scroller). */
  askInView: boolean;
  askObserver: IntersectionObserver | null;
  askSig: string;
  /** Which options are chosen in a question that takes several, by question id. */
  chosen: Map<string, Set<string>>;
  planAccess: AgentAccess | null;
  queueEl: HTMLElement;
  /** Pictures of this machine that answers named, by their path. */
  pictures: Map<string, AnswerPicture>;
  /** Asks for a picture when it comes near the view; what to do is kept with the element. */
  pictureObserver: IntersectionObserver | null;
  picturesNear: WeakMap<Element, () => void>;
  /** The addresses of the pages the agent showed, by their ids at the host. */
  frames: Map<string, Promise<string>>;
  /** The tabs lent to the agent: a line each. */
  lentEl: HTMLElement;
  lentSig: string;
  /** The card for a secret, link or report the host asks for: kept across redraws so typed text stays in its field. */
  hostCard: { id: string; el: HTMLElement; wipe: () => void } | null;
  /** The helper agents in the running turn: what each does, its progress and Show. */
  helpersEl: HTMLElement;
  helpersSig: string;
  queueSig: string;
  input: HTMLTextAreaElement;
  picsEl: HTMLElement;
  /** A mark's design panel: kept apart from the chips so their redraws leave its fields and focus alone. */
  designEl: HTMLElement;
  /** Files picked to go with the answer to the agent's question (copies main made), shown as chips. */
  answerFiles: Array<{ name: string; path: string }>;
  barEl: HTMLElement;
  barSig: string;
  /** The plan limits the host last reported, and when they were asked for. */
  limits: HostLimits | null;
  limitsAt: number;
  sendBtn: HTMLButtonElement;
  steerBtn: HTMLButtonElement;
  completeEl: HTMLElement;
  completion: Completion | null;
  completionAsked: number;
  /** What Find looks for here (lower case) and which match is current; null when nothing is searched. */
  find: { text: string; index: number } | null;
  /** A hidden live region that announces the conversation's state, and what it said last; null before the first draw. */
  saysEl: HTMLElement;
  said: string | null;
  images: PendingImage[];
  /** Pasted text too long for the field: shown beside it and sent with the message. */
  pastes: string[];
  /** The open paste (its index), and its box's scroll position. */
  pasteOpen: number | null;
  pasteScroll: number;
  /** What a page, board, terminal or window handed this conversation: a chip each beside the field. */
  clips: ContextClip[];
  /** The open chip (its index), and its box's scroll position. */
  clipOpen: number | null;
  clipScroll: number;
  /** Words quoted from answers: a chip each; they go first in the message, as quote blocks. */
  quotes: Array<{ text: string; turn: string | null }>;
  /** Text files dropped from outside the conversation's folder: sent whole with the next message. */
  files: Array<{ name: string; text: string }>;
  /** Elements marked on a page for the next message (shared/page-element.ts): number, name, and what the agent is told. */
  marks: Array<{ n: number; name: string; words: string }>;
  /** The mark whose design panel is open, and what its element showed when it opened (null while it is read). */
  designing: number | null;
  designLook: DesignLook | null;
  /** The rest of the properties are shown (after More, or because one of them was changed). */
  designMore: boolean;
  filmTurn: string | null;
  /** The turn whose changed files are unfolded under its footer, or null. */
  changesOpen: string | null;
  /** Pull requests chosen from the `#` list: what the agent is told of each whose number is still in the text. */
  pulls: Array<{ number: number; ref: string }>;
  /** Behind the field's text: the same text, invisible, with highlights under commands, files and code. */
  marksEl: HTMLElement;
  marksSig: string;
  /** Files named by choosing them from the list: backspace deletes such a name as one unit. */
  named: Set<string>;
  draftTimer: number;
  /** The draft as main has it, by what this field told or was told. */
  draftKept: string;
  /** Requests the typing guard holds out of sight (they came within HOLD_MS of a keystroke while the field had focus). */
  held: Set<string>;
  /** Every request the guard has judged: a released one is never held again. */
  guarded: Set<string>;
  lastKeyAt: number;
  holdTimer: number;
  /** A question request: whose questions the index belongs to, which one is shown, and the text typed for each. */
  qFor: string;
  qIndex: number;
  qWords: Map<string, string>;
  /** The user's own words in a question's Other row, by question (they win over the options). */
  qOther: Map<string, string>;
  /** The field's draft, kept while a question takes the field and restored once it is answered. */
  qDraft: string;
  /** Answers the agent proposed, put into the field by Mozel: not the user's words. */
  qGiven: Set<string>;
  /** The question whose answer is on its way to the host: it is not sent twice. */
  qSent: string;
  /** A queued message being edited in the field: its id, its text as saved, and the field's state before. */
  editingQueued: { id: string; saved: string; before: string; clips: ContextClip[]; pastes: string[] } | null;
  /** `/clear` armed a fresh session for the next message (T3 Code's `freshContext`). */
  fresh: boolean;
  /** Messages sent and not yet in the conversation, in send order. */
  sending: Sending[];
  /** A quick chat not begun yet (`draft-`) whose first message the host is beginning: its words, and what stood beside them; else null. */
  begun: { words: string; beside: Beside } | null;
  /** That chat's send button (drawn by `drawDraft`). */
  draftSend: HTMLButtonElement | null;
  sendingTimer: number;
  freshEl: HTMLElement;
  /** Shown when the field's text is longer than the program accepts; nothing is sent then. */
  limitEl: HTMLElement;
  /** Which earlier message the field shows while the user walks through them; -1 is the user's own draft. */
  recall: number;
  recallDraft: string;
  /** Messages from the other conversations, oldest first: the arrow key goes there after this one's. */
  recallOthers: string[] | null;
  menu: { el: HTMLElement; close: () => void } | null;
  catalogAsked: boolean;
  /** The provider named when the catalog was last asked again (another client moved the thread). */
  providerAsked?: string;
  resize: ResizeObserver | null;
  /** Where the reader was when this conversation was last let go of: put back once its transcript is drawn again. */
  restorePlace: KeptPlace | null;
  /**
   * The first turn drawn of a long conversation (lib/turn-window.ts), or null for the newest turns only. Set while the
   * reader reads back (what is drawn stays drawn as turns arrive) and when earlier turns are drawn; null again once
   * they are back at the end.
   */
  firstTurn: string | null;
  /** The first turn drawn at the last draw. */
  shownFrom: string | null;
  /** The line above the drawn turns while earlier ones are not drawn, and what draws them as it comes near. */
  earlierEl: HTMLButtonElement | null;
  earlierObserver: IntersectionObserver | null;
  /** A page's conversation: the title its empty state names, as last drawn. */
  pageTitle: string;
}

/**
 * What a conversation keeps while it is not drawn (components/conversation.ts draws only those on screen, the few shown
 * last and the busy ones): the field's words and chips, where the reader was, and what they opened. It is drawn again
 * from main's copy of the thread, with these put back.
 */
export interface ConversationMemo {
  text: string;
  clips: ContextClip[];
  place: KeptPlace | null;
  following: boolean;
  foldedWork: Set<string>;
  openTurns: Set<string>;
  openTools: Set<string>;
  openThoughts: Set<string>;
  openPastes: Set<string>;
  pasteScrolls: Map<string, number>;
  changesOpen: string | null;
  firstTurn: string | null;
}

/** What stands beside a field and goes with its message. */
export type Beside = Pick<Instance, 'images' | 'quotes' | 'pastes' | 'clips' | 'files' | 'marks' | 'pulls'>;
export const NOTHING: Beside = { images: [], quotes: [], pastes: [], clips: [], files: [], marks: [], pulls: [] };

let sendingIds = 0;
/** The next id of a message being sent (`Sending.id`): one count for every conversation in the page. */
export const nextSendingId = (): number => ++sendingIds;
