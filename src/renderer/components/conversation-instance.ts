// The state of a conversation drawn by Mozel (components/conversation.ts): what the page is given to draw with, and
// `Instance`, one a tab, which every part of the conversation draws into and keeps between redraws.

import type { AgentAccess, BehindProcess } from '../../shared/agent.ts';
import type { DesignLook } from '../../shared/page-element.ts';
import type { IconName } from '../lib/dom.ts';
import type { HostLimits } from '../../shared/agent-hosts.ts';
import type { ClipKind, ContextClip } from '../../shared/context-clip.ts';
import type { LoadedThread, Threads } from '../lib/threads.ts';
import type { ScrollKeeper } from '../lib/scroll-keep.ts';
import type { Store } from '../store.ts';

export interface ConversationDeps {
  parking: HTMLElement;
  threads: Threads;
  store: Store;
  report: (error: unknown) => void;
  openLink: (url: string) => void;
  /** The review drawer at what one turn changed. */
  reviewTurn: (itemId: string, threadId: string, turnId: string) => void;
  /** The harness drawer: what this conversation's agent is given. */
  harness: (itemId: string) => void;
  /** The review drawer at what the conversation's task changed, or (no task) at what one turn changed. */
  review: (itemId: string, threadId: string, turnId: string | null) => void;
  find: () => void;
  /** This agent's own setup: its page in the project's folder (the harness drawer where it has no project). */
  agentSetup: (itemId: string) => void;
  /** The iOS Simulator drawer; absent where there is none (another system, a window of its own). */
  simulator?: () => void;
  /** Drawn in a window of its own (renderer/conversation-window.ts), so it offers no "open in a window". */
  solo?: boolean;
  /** A part of the conversation was saved as a file: shown in a toast with Show in Finder (`id` is main's). */
  saved?: (name: string, id: string) => void;
}

export interface PendingImage {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  data: string;
  url: string;
}

export interface TurnDom {
  el: HTMLElement;
  blocks: Map<string, { el: HTMLElement; sig: unknown[] }>;
  foot: HTMLElement;
  footSig: string;
  /** The line an ended turn's work folds into. Kept once made so it keeps the keyboard. */
  fold?: HTMLButtonElement;
  foldSig?: string;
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
  mountedIn: HTMLElement | null;
  /**
   * Where the reader is (the turn in sight and its offset), saved while they scroll and restored when shown again:
   * moving the element or hiding its holder resets its scroller to 0.
   */
  keeper: ScrollKeeper | null;
  /** True while restoring after a move: scrolls until then say nothing about where the reader is. */
  settling: boolean;
  stop: () => void;
  loaded: LoadedThread | null;
  frame: number;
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
  todosEl: HTMLElement;
  queueEl: HTMLElement;
  /** Pictures of the folder that answers named, as main read them (null: not one to draw). */
  pictures: Map<string, string | null>;
  /** The addresses of the pages the agent showed, by their ids at the host. */
  frames: Map<string, Promise<string>>;
  /** The goal above the field: what it is, its state, and pause, resume and clear. */
  goalEl: HTMLElement;
  goalSig: string;
  /** The tabs lent to the agent: a line each, under the goal. */
  lentEl: HTMLElement;
  lentSig: string;
  /** The workflows the agent asked for, while they wait or run: a line each, under the goal. */
  flowEl: HTMLElement;
  flowSig: string;
  flowOpen: Set<string>;
  /** A resident agent's line, first in the dock: its standing instructions and Edit. */
  residentEl: HTMLElement;
  residentSig: string;
  residentEditing: boolean;
  /** Secrets the agent asks for: a card each, above its other requests. */
  secretEl: HTMLElement;
  secretSig: string;
  /** The card for a secret, link or report the host asks for: kept across redraws so typed text stays in its field. */
  hostCard: { id: string; el: HTMLElement; wipe: () => void } | null;
  beatEl: HTMLElement;
  beatSig: string;
  /** What the agent left running (a server, a watcher): a line each, under the goal. */
  behindEl: HTMLElement;
  /** The helper agents in the running turn: what each does, its progress, Show, and Stop where it can stop alone. */
  helpersEl: HTMLElement;
  helpersSig: string;
  behind: BehindProcess[];
  behindSig: string;
  /** Background processes whose output is unfolded, and the last output read of each (null: the agent could not tell). */
  behindOpen: Set<number>;
  behindTails: Map<number, { text: string; cut: boolean } | null>;
  /** Reads the unfolded processes' output once a second. */
  behindTimer: number;
  behindReading: boolean;
  queueSig: string;
  input: HTMLTextAreaElement;
  picsEl: HTMLElement;
  /** A mark's design panel: kept apart from the chips so their redraws leave its fields and focus alone. */
  designEl: HTMLElement;
  /** Files picked to go with the answer to the agent's question (copies main made), shown as chips. */
  answerFiles: Array<{ name: string; path: string }>;
  barEl: HTMLElement;
  barSig: string;
  /** The line under the field with the plan's usage (drawn with the bar, from the same signature). */
  usageEl: HTMLElement;
  /** The plan limits the host last reported, and when they were asked for. */
  limits: HostLimits | null;
  limitsAt: number;
  sendBtn: HTMLButtonElement;
  steerBtn: HTMLButtonElement;
  /** While the usage limit is reached: sends the message once the limit resets. */
  laterBtn: HTMLButtonElement;
  limitTimer: number;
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
  /** The dev server's check (its problems, as a key) after a turn that was sent or dismissed: not offered again. */
  checkSeen: string;
  /** The check the field last drew (as a key), so the store's other changes draw nothing. */
  checkShown: string;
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
  /** A dictation in progress (shared/voice.ts); null when none. */
  voice: { stream: MediaStream; recorder: MediaRecorder; chunks: Blob[]; since: number; tick: number; stop: number } | null;
  /** What was said is being transcribed by the user's program. */
  voiceWriting: boolean;
  voiceTime: HTMLElement | null;
  /** The agent's guess at the next message, drawn while the field is empty. */
  suggestEl: HTMLElement;
  /** Behind the field's text: the same text, invisible, with highlights under commands, files and code. */
  marksEl: HTMLElement;
  marksSig: string;
  /** Files named by choosing them from the list: backspace deletes such a name as one unit. */
  named: Set<string>;
  draftTimer: number;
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
  /** A queued message being edited in the field: its id, and the field's state before. */
  editingQueued: { id: string; before: string; clips: ContextClip[]; pastes: string[] } | null;
  /** `/clear` armed a fresh session for the next message (T3 Code's `freshContext`). */
  fresh: boolean;
  /** Messages sent and not yet in the conversation, in send order. */
  sending: Sending[];
  /** A quick chat not begun yet (`draft-`) whose first message the host is beginning: its words; else null. */
  begun: string | null;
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
  /** The state before each rewind, while it is kept (its menu restores it). */
  asides: Array<{ id: string; at: number; until: number; files: boolean; turns: number }>;
  /** The request id of the plan whose document was opened: its edited version can be built. */
  planDocFor: string | null;
  menu: { el: HTMLElement; close: () => void } | null;
  catalogAsked: boolean;
  /** The provider named when the catalog was last asked again (another client moved the thread). */
  providerAsked?: string;
  resize: ResizeObserver | null;
  /** A page's conversation: the title its empty state names, as last drawn. */
  pageTitle: string;
}

let sendingIds = 0;
/** The next id of a message being sent (`Sending.id`): one count for every conversation in the page. */
export const nextSendingId = (): number => ++sendingIds;
