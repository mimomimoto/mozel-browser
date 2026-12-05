// A conversation with an agent, drawn by Mozel itself (docs/decisions/0007-agent-ui.md). The agent is the user's
// own program behind a driver in the main process; this is the page's half: what was said, what was done, what
// is asked, and the field to answer in.
//
// Three rules hold the layout together:
//
// - The user's words stand on the chrome's own colour (a slip), the agent's are ink on the paper. A slip marks
//   where a turn begins, so no rule or name is needed between turns.
// - What the agent does between two messages is one line, not a stack of cards: a row of marks, one per call, and
//   a sentence ("Read 3 files, ran 2 commands, edited parser.ts"). The marks match the sidebar's: a ring is at
//   work, a full dot waits for the user, a square is a change to review, a small dot is done; a bar did not
//   happen. The line opens into the calls, and a call into its output or its diff.
// - What waits for the user does not scroll away: a request stands under its call, and a strip above the field
//   brings it back when it is out of sight; typing answers it in the user's own words.
//
// Nothing an agent writes becomes markup: text goes through the Markdown renderer (which builds nodes), an image
// in it is a link, and a file it names opens on click in the system's app for it.

import { commandOf, SHELL_LANGS } from '../../shared/shell-block.ts';
import { commandWords } from '../../shared/command-words.ts';
import { BOARD_OPS_LANG } from '../../shared/board-ai.ts';
import { AGENT_ACCESS, PERMISSION_WORDS, agoWords, behindLabel, compactWay, compactWords, parseTokens, tokensUsed, tokenWords, shellPaste, blocksOf, blocksShown, countDiff, fieldMarks, fieldStyles, GOAL_TURNS_MAX, modelMention, modelMentions, pasteStandsApart, pastesOf, summarizeWork, withPastes, withQuotes, withFiles, looksLikeText, ATTACHED_FILE_MAX, usageHot, usageMeter, type AgentAccess, type AgentDriverId, type UsageWindow, type FieldStyle, type BehindProcess, type SecretAsk, type AgentUsage, type AgentQuestion, type AgentRequest, type AgentThread, type AgentTurn, type Block, type Entry, type ToolEntry, type UserEntry } from '../../shared/agent.ts';
import { readSnoozeUntil } from '../../shared/t3-shell.ts';
import { isT3Thread } from '../../shared/t3-wire.ts';
import temml from 'temml';
import type { AgentItem, ChatSaveWhat, FileMatch, ScheduleView, WebItem } from '../../shared/ipc.ts';
import { workflowResults, type Workflow, type WorkflowTaskState } from '../../shared/workflow.ts';
import { resultTable } from '../../shared/result-shape.ts';
import { VAULTS, type VaultId, type VaultSpec } from '../../shared/vaults.ts';
import { SECRET_OUTPUT_WITHHELD } from '../../shared/secret-commands.ts';
import { WAKE_HEAD } from '../../shared/door.ts';
import { snoozeTimes, diffOfTexts, HOST_CARD_KINDS, type AgentModel, type AgentProviderChoices, type FeedbackOutline, type HostProposal, type PermissionChoice } from '../../shared/agent.ts';
import { agentWords } from '../../shared/host-words.ts';
import { secretPrivacyNote } from '../../shared/t3-cards.ts';
import { botOfChat, botWriteOf, botWriteWords } from '../../shared/orca-bots.ts';
import { botFace, facesOf } from './orca-bots.ts';
import { markdownKey } from '../../shared/compose.ts';
import { diagramFigure, diagramSource } from '../lib/diagram-figure.ts';
import { FENCE_LANG, SAVE_TABLE_CELL, SAVE_TABLE_COLS, SAVE_TABLE_ROWS, SAVE_TEXT_MAX } from '../../shared/chat-save.ts';
import { promptLink } from '../../shared/prompt-link.ts';
import { EVERY_MIN, everyWords, parseEvery } from '../../shared/schedules.ts';
import { stashSnippet, type StashEntry } from '../../shared/stash.ts';
import { figureOf, numberedDiffLines, pullRequestRef, withPullRequests } from '../../shared/tasks.ts';
import { agentBall, ballState } from '../lib/pixel-ball.ts';
import { twinkleGrains } from '../lib/twinkle.ts';
import { hueOfTone, toneOf } from '../lib/team-hue.ts';
import { DESIGN_PROPS, withMarks, type DesignLook, type DesignProp } from '../../shared/page-element.ts';
import { DICTATION_MAX_MS, DICTATION_RATE, wavOf } from '../../shared/voice.ts';
import { SCREEN_REFUSED, WAIT_SIGN_MS, WINDOWS_WAITING } from '../../shared/windows.ts';
import { allowLabel, reachWords, stopAllowed, type ApprovalReach, type ReachStop, type ToolLeave } from '../../shared/approval-reach.ts';
import { api } from '../lib/api.ts';
import { CODE_PATH, localPathOf, MAY_HOLD_PATH, namesLocalFile, PLAIN_PATH, SHOWN_IN_MOZEL } from '../../shared/local-pages.ts';
import { clear, h, icon, shortenPath, type IconName } from '../lib/dom.ts';
import { seaGround } from '../lib/sea-ground.ts';
import { AgentChip, StartField, sendButton } from './start-field.ts';
import type { AiChoice } from '../../shared/mozel-ai.ts';
import { composingKey } from '../lib/composing.ts';
import { discMeter, ringMeter, rowMeter, twinkle } from '../lib/dots.ts';
import { keyboardDriven, keyboardElsewhere } from '../lib/input.ts';
import { prefersReducedMotion } from '../lib/motion.ts';
import { FRAME_ID, FRAME_SCHEME, conversationWord, hostOfConversation, type HostLimits } from '../../shared/agent-hosts.ts';
import { renderMarkdown } from '../lib/markdown.ts';
import { pastePeek, type PastePeek } from './paste-peek.ts';
import { CLIPS_MAX, clipsOf, withClips, type ClipKind, type ContextClip } from '../../shared/context-clip.ts';
import { providerMark } from '../lib/provider-mark.ts';
import type { LoadedThread, Threads } from '../lib/threads.ts';
import { ScrollKeeper } from '../lib/scroll-keep.ts';
import { taskOfItem, taskStateIn, type Store } from '../store.ts';

export interface ConversationDeps {
  parking: HTMLElement;
  threads: Threads;
  store: Store;
  report: (error: unknown) => void;
  openLink: (url: string) => void;
  /** The review drawer at what one turn changed. */
  reviewTurn: (itemId: string, threadId: string, turnId: string) => void;
  /** The harness drawer (docs/decisions/0010-the-agent-made-visible.md): what this conversation's agent is given. */
  harness: (itemId: string) => void;
  /** The review drawer at what the conversation's task changed, or (no task) at what one turn changed. */
  review: (itemId: string, threadId: string, turnId: string | null) => void;
  /** This agent's own setup: its page in the project's folder (the harness drawer where it has no project). */
  find: () => void;
  /** The iOS Simulator drawer; absent where there is none (another system, a window of its own). */
  agentSetup: (itemId: string) => void;
  /** Drawn in a window of its own (renderer/conversation-window.ts), so it offers no "open in a window". */
  simulator?: () => void;
  /** Drawn in a window of its own (renderer/conversation-window.ts): it offers no window of its own. */
  solo?: boolean;
  /** A part of the conversation was saved as a file: shown in a toast with Show in Finder (`id` is main's). */
  saved?: (name: string, id: string) => void;
}

interface PendingImage {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  data: string;
  url: string;
}

interface TurnDom {
  el: HTMLElement;
  blocks: Map<string, { el: HTMLElement; sig: unknown[] }>;
  foot: HTMLElement;
  footSig: string;
  /** The one line an ended turn's work folds into (made when first needed, then kept so it keeps the keyboard). */
  fold?: HTMLButtonElement;
  foldSig?: string;
}

interface CompletionItem {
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
  /** Where the word that is being completed begins in the field. */
  from: number;
  items: CompletionItem[];
  index: number;
}
/** The most matches Find marks: a word that occurs ten thousand times is not marked one by one. */
const FIND_MAX = 2000;

/**
 * A message sent and not yet in the conversation: drawn at once where it will stand (a bubble at the transcript's end,
 * or a queue row while a turn works), marked as sending, until the host's own entry or queued row arrives. `count` is
 * how many user messages and queued rows the conversation will hold once it arrives.
 */
interface Sending {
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
   * A new quick chat's first message: "Starting…" under it, and it waits for the host's own entry however long the
   * new chat stands at rest (a host begins its run seconds after the thread is made), up to the longest wait.
   */
  first?: boolean;
}
/**
 * After the host took a message, how long its bubble waits for the host's own entry while the conversation is at
 * rest (Orca may refuse it later, or make nothing of it).
 */
const SENDING_REST_MS = 1500;
/** The upper bound, whatever the conversation does. */
const SENDING_MAX_MS = 120_000;
let sendingIds = 0;

/** The user's own messages and queued rows a conversation holds: a sent message is in once this grows past its count. */
const sentCount = (thread: AgentThread): number => thread.entries.filter((entry) => entry.kind === 'user' && !entry.origin).length + thread.queue.filter((queued) => !queued.origin).length;

interface Instance {
  itemId: string;
  threadId: string;
  presetId: string;
  /** A page's own conversation, in the panel beside its page: drawn compact, without a task's tools. */
  page: boolean;
  el: HTMLElement;
  mountedIn: HTMLElement | null;
  /**
   * Where the reader is, written down while they scroll (the turn in sight and its height in the view) and put back
   * when it is shown again: moving the element, or hiding what holds it, resets its scroller, and a position read then
   * is already 0.
   */
  keeper: ScrollKeeper | null;
  /** Being restored after a move: scrolls until then say nothing about where the reader is. */
  settling: boolean;
  stop: () => void;
  loaded: LoadedThread | null;
  frame: number;
  // The transcript.
  scrollEl: HTMLElement;
  colEl: HTMLElement;
  emptyEl: HTMLElement;
  jumpBtn: HTMLButtonElement;
  turns: Map<string, TurnDom>;
  /** Runs of calls whose rows are folded under their heading (as T3 Code folds: open until pressed). */
  foldedWork: Set<string>;
  /** Ended turns whose work the user unfolded (an ended turn shows its work as one line by default). */
  openTurns: Set<string>;
  openTools: Set<string>;
  openThoughts: Set<string>;
  /** The opened pastes of sent messages (`<entry id>:<n>`), and each box's scroll position. */
  openPastes: Set<string>;
  pasteScrolls: Map<string, number>;
  /** The page follows the end of the conversation until the user scrolls up. */
  following: boolean;
  // Above the field.
  askEl: HTMLElement;
  /** Above the field, while the request card in the turn is out of sight: what is asked, and a button to show the card. */
  askStripEl: HTMLElement;
  /** Whether the request card in the turn is in sight (set by an observer on the conversation's scroller). */
  askInView: boolean;
  askObserver: IntersectionObserver | null;
  askSig: string;
  /** Which options are chosen in a question that takes several, by question id. */
  chosen: Map<string, Set<string>>;
  planAccess: AgentAccess | null;
  todosEl: HTMLElement;
  todosOpen: boolean;
  todosSig: string;
  queueEl: HTMLElement;
  /** Pictures of the folder that answers named, as main read them (null: not one to draw). */
  pictures: Map<string, string | null>;
  /** The addresses of the pages its agent showed in the turns, by their ids at the host. */
  frames: Map<string, Promise<string>>;
  /** The conversation's goal, above the field: what it is, its state, and the buttons that pause, resume or clear it. */
  goalEl: HTMLElement;
  goalSig: string;
  /** The tabs lent to its agent: a line each, under the goal (the tab carries the same mark in the sidebar). */
  lentEl: HTMLElement;
  lentSig: string;
  /** The workflows its agent asked for, while they wait for the user or run: a line each, under the goal. */
  flowEl: HTMLElement;
  flowSig: string;
  /** The workflows whose results are unfolded. */
  flowOpen: Set<string>;
  /** A resident agent's line, first in the dock: its standing instructions, and Edit (open while editing). */
  residentEl: HTMLElement;
  residentSig: string;
  residentEditing: boolean;
  /** Secrets its agent asks for: a card each, right above its other requests. */
  secretEl: HTMLElement;
  secretSig: string;
  /** The card for a secret, a link or a report its host asks for: kept across redraws so typed text stays in its field. */
  hostCard: { id: string; el: HTMLElement; wipe: () => void } | null;
  /** Its heartbeats: a line each, under the goal. */
  beatEl: HTMLElement;
  beatSig: string;
  /** What the agent left running (a server, a watcher): a line each, under the goal. */
  behindEl: HTMLElement;
  /** The helper agents at work in the running turn: what each does, its progress, Show, and Stop where it can stop alone. */
  helpersEl: HTMLElement;
  helpersSig: string;
  behind: BehindProcess[];
  behindSig: string;
  /** The background processes whose output is unfolded, and the last output read of each (null: the agent could not tell). */
  behindOpen: Set<number>;
  behindTails: Map<number, { text: string; cut: boolean } | null>;
  /** Reads the unfolded processes' output once a second while any is unfolded. */
  behindTimer: number;
  behindReading: boolean;
  queueSig: string;
  // The field.
  input: HTMLTextAreaElement;
  picsEl: HTMLElement;
  /** A mark's design panel: kept apart from the chips so their redraws leave its fields (and the keyboard) alone. */
  designEl: HTMLElement;
  /** Files picked to go with the answer to the agent's question (copies main made), shown as chips above the field. */
  answerFiles: Array<{ name: string; path: string }>;
  barEl: HTMLElement;
  barSig: string;
  /** The line under the field with the plan's usage (drawn with the bar, from the same signature). */
  usageEl: HTMLElement;
  /** The plan limits of the provider it runs on, as its host last reported them, and when they were asked for. */
  limits: HostLimits | null;
  limitsAt: number;
  sendBtn: HTMLButtonElement;
  steerBtn: HTMLButtonElement;
  /** While the usage limit is reached: sends the message by itself once the limit resets. */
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
  /** Pasted text too long for the field: it stands beside the field and goes with the message. */
  pastes: string[];
  /** The open paste beside the field (its index), and its box's scroll position. */
  pasteOpen: number | null;
  pasteScroll: number;
  /** What a page, a board, a terminal or a window handed this conversation: a chip each beside the field. */
  clips: ContextClip[];
  /** The open chip beside the field (its index), and its box's scroll position. */
  clipOpen: number | null;
  clipScroll: number;
  /** Words quoted from answers (a chip each beside the field); they go first in the message, as quote blocks. */
  quotes: Array<{ text: string; turn: string | null }>;
  /** The dev server's check after a turn that was sent or dismissed (its problems, as a key): not offered again. */
  checkSeen: string;
  /** The check the field last drew (as a key), so the store's other changes draw nothing. */
  checkShown: string;
  /** Text files dropped from outside the conversation's folder: sent whole with the next message (as T3 Code attaches them). */
  files: Array<{ name: string; text: string }>;
  /** Elements marked on a page for the next message (shared/page-element.ts): number, name, and what the agent is told. */
  marks: Array<{ n: number; name: string; words: string }>;
  /** The mark whose design panel is open, and what its element showed when it opened (null while it is read). */
  designing: number | null;
  designLook: DesignLook | null;
  /** The remaining properties are shown too (after a press, or because one of them was changed). */
  designMore: boolean;
  /** The turn whose recording is open under its footer, or null. */
  filmTurn: string | null;
  /** The turn whose changed files are unfolded under its footer (a tree, as in T3 Code), or null. */
  changesOpen: string | null;
  /** Pull requests chosen from the `#` list for the next message: what the agent is told of each whose number is still in the text. */
  pulls: Array<{ number: number; ref: string }>;
  /** A dictation in progress (shared/voice.ts): the microphone stream, what was recorded so far, its timers; null when none. */
  voice: { stream: MediaStream; recorder: MediaRecorder; chunks: Blob[]; since: number; tick: number; stop: number } | null;
  /** What was said is being transcribed by the user's program. */
  voiceWriting: boolean;
  /** Where the dictation button shows how long it has listened. */
  voiceTime: HTMLElement | null;
  /** The agent's guess at the next message, drawn in place of the words while the field is empty. */
  suggestEl: HTMLElement;
  /**
   * Behind the field's text: a highlight under what the field understands (a command, a file, code). The same text,
   * invisible.
   */
  marksEl: HTMLElement;
  marksSig: string;
  /** Files named by choosing them from the list: backspace deletes such a name as one unit. */
  named: Set<string>;
  draftTimer: number;
  /** Requests the typing guard holds out of sight (they came within HOLD_MS of a keystroke while the field had focus). */
  held: Set<string>;
  /** Every request the guard has judged, held or not: a released one is never held again. */
  guarded: Set<string>;
  lastKeyAt: number;
  holdTimer: number;
  /** A question request: whose questions the index belongs to, which one is shown, and the text typed for each. */
  qFor: string;
  qIndex: number;
  qWords: Map<string, string>;
  /** The user's own words typed in a question's Other row, by question (they win over the options). */
  qOther: Map<string, string>;
  /** The field's draft, kept while a question takes the field (as T3 Code hides it), restored once it is answered. */
  qDraft: string;
  /** A queued message being edited in the field (T3 Code's "Edit in the composer"): its id, and the field's text before. */
  editingQueued: { id: string; before: string; clips: ContextClip[]; pastes: string[] } | null;
  /** `/clear` armed a fresh session for the next message (for a program that starts one with the message, T3 Code's `freshContext`). */
  fresh: boolean;
  /** Messages sent and not yet in the conversation, in the order they were sent. */
  sending: Sending[];
  /** A quick chat not begun yet (`draft-`) whose first message the host is beginning: its words; else null. */
  begun: string | null;
  /** That chat's round send button (its field's, drawn by `drawDraft`). */
  draftSend: HTMLButtonElement | null;
  sendingTimer: number;
  freshEl: HTMLElement;
  /** The field's text is longer than the program accepts: said under the field, and nothing is sent. */
  limitEl: HTMLElement;
  /** Which earlier message the field shows while the user walks through them; -1 = the user's own draft. */
  recall: number;
  recallDraft: string;
  /** Messages from the other conversations, oldest first: where the arrow key goes once this one's are behind it. */
  recallOthers: string[] | null;
  /** The state before each rewind, while it is kept (its menu restores it). */
  asides: Array<{ id: string; at: number; until: number; files: boolean; turns: number }>;
  /** The plan whose document was opened (its request's id): its edited version can be built. */
  planDocFor: string | null;
  menu: { el: HTMLElement; close: () => void } | null;
  catalogAsked: boolean;
  /** The provider the list last named when the catalog was asked again (another client moved the thread). */
  providerAsked?: string;
  resize: ResizeObserver | null;
  /** A page's conversation: the title its empty state names, as last drawn. */
  pageTitle: string;
}

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGES_MAX = 8;
const PASTES_MAX = 6;
/** The icon of each kind of chip a page, a board, a terminal or a window hands the field. */
const CLIP_ICON: Record<ClipKind, IconName> = { page: 'globe', picture: 'image', selection: 'quote', element: 'inspect', board: 'board', terminal: 'terminal', window: 'monitor' };
/** A link to a page the agent showed: its id at the host, and the height T3 asked for (`#<px>`, else 480). */
const frameOf = (href: string): { id: string; height: number } => {
  const [id = '', fragment = ''] = href.slice(FRAME_SCHEME.length).split('#');
  const asked = Number(fragment);
  return { id, height: Number.isFinite(asked) && asked >= 120 && asked <= 1200 ? asked : 480 };
};


/** Wraps each whole path in an answer's text (not in code, a link or a heading) as code that can be pressed. */
function wrapPlainPaths(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest('code, pre, a, button, .cv-frame-box') ? NodeFilter.FILTER_REJECT : MAY_HOLD_PATH.test(node.nodeValue ?? '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  const found: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node as Text);
  for (const node of found) {
    const text = node.nodeValue ?? '';
    PLAIN_PATH.lastIndex = 0;
    if (!PLAIN_PATH.test(text)) continue;
    PLAIN_PATH.lastIndex = 0;
    const parts = document.createDocumentFragment();
    let at = 0;
    for (const match of text.matchAll(PLAIN_PATH)) {
      const start = match.index + match[0].indexOf(match[1]!);
      parts.append(text.slice(at, start), h('code', {}, match[1]));
      at = start + match[1]!.length;
    }
    parts.append(text.slice(at));
    node.replaceWith(parts);
  }
}

/** What the engine says of a model the user added themselves (main/agent/engine.ts `offered`): it can be removed. */
const NAMED_SAYS = 'A model you named';

/** The heading over a message written by someone other than the user here, in T3 Code's words. */
const SENDER_WORDS = { agent: 'Agent', automation: 'Automation', t3code: 'Sent by T3 Code' } as const;

/** The most of another conversation's answer quoted into a message. */
const QUOTE_MAX = 20_000;
/** Commands Mozel answers itself, offered with the agent's own after a slash. */
const OWN_COMMANDS = [
  { name: 'clear', says: 'A new session here: the agent forgets what was said, the conversation stays', hint: '' },
  { name: 'branch', says: 'A conversation on the side that knows what was said here; what follows is asked there', hint: '<a question>' },
  { name: 'goal', says: 'A goal it works towards over turns, until its answer says it is met; pause, resume or clear it too', hint: '<what “done” means>' },
  { name: 'every', says: 'These words into this conversation again and again, while Mozel is open: every 30m, 2h or 1d', hint: '<30m, 2h or 1d> <the words>' },
];
/**
 * Commands offered after a slash in a conversation whose program lists its own commands and skills (T3 Code's):
 * the two T3 Code's composer carries out itself, before the program's. Mozel's own are not offered there: the link
 * refuses them with a message.
 */
const CATALOG_COMMANDS = [
  { name: 'model', says: 'Switch response model for this thread', hint: '' },
  { name: 'clear', says: 'Start a fresh session; earlier messages stay visible', hint: '' },
];
/**
 * A request that arrives within this of a keystroke, while the field has the keyboard, is held out of sight until
 * the keys rest (T3 Code's typing guard): a Return meant for the message must not answer it.
 */
const HOLD_MS = 1500;
/** How often a conversation asks its host for the plan's limits (the host reads them from the provider). */
const LIMITS_EVERY_MS = 60_000;
/** A user message longer than this many lines is folded to its first lines. */
const SLIP_LINES = 14;
/** The most of a queued message's text drawn (also capped at four lines): the whole text is in the field when edited. */
const QUEUED_WORDS_MAX = 1200;
/** Another agent's queued text: one line, cut, so a long message is not run through the whitespace rule whole. */
const QUEUED_SAID_MAX = 400;

const fmtDuration = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
};
const fmtCount = (n: number): string => (n < 1000 ? String(n) : n < 100_000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : n < 1_000_000 ? `${Math.round(n / 1000)}k` : `${(n / 1_000_000).toFixed(1)}M`);
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** How long the pointer rests on the usage meter before its detail opens. */
const USAGE_HOVER_MS = 350;
/** Where Claude's plan usage can be seen on the web (opened as a tab; Mozel itself requests nothing from it). */
const CLAUDE_USAGE_URL = 'https://claude.ai/settings/usage';
/** Who reported a plan's usage, by name: the host's name for its provider where a host said it, else the program's. */
const usageProgram = (driver: AgentDriverId, usage?: AgentUsage): string => usage?.source?.name ?? (driver === 'claude' ? 'Claude Code' : driver === 'codex' ? 'Codex' : usage?.provider ? agentWords(usage.provider) : 'The agent');
/** A window's name at the head of its row in the detail: "5 hours", "Week", "Week of Opus". */
const usageRowName = (window: UsageWindow): string => {
  const name = window.name.replace(/^the /, '');
  return name.charAt(0).toUpperCase() + name.slice(1);
};
/** A usage window in words, for screen readers. */
const usageSaid = (window: UsageWindow): string => {
  const how = window.state === 'reached' ? `${window.name}: reached` : window.used !== null ? `${window.used}% of ${window.name} used` : `${window.name}: near its end`;
  return window.resetsAt !== null ? `${how}, resets ${clock(window.resetsAt)}` : how;
};
/** A short bar: how much of a window is used (reached is full), in the "waits for you" colour when it warns. */
function usageBar(window: UsageWindow, wide = false): HTMLElement {
  const share = window.state === 'reached' ? 1 : Math.min(1, (window.used ?? (window.state === 'warning' ? 80 : 0)) / 100);
  // Cells, like the volume meter's (seven under the field, eighteen in the 72 px card).
  const bar = h('span', { class: `cv-usage-bar${wide ? ' wide' : ''}`, attrs: { 'aria-hidden': 'true' } }, rowMeter(share, wide ? 18 : 7));
  bar.style.setProperty('--share', String(share));
  return bar;
}
/** How much of a window is used, as the meter says it: the percentage, or that it is reached and when it resets. */
const usageAmount = (window: UsageWindow): string => (window.state === 'reached' ? (window.resetsAt !== null ? `reached · ${clock(window.resetsAt)}` : 'reached') : window.used !== null ? `${window.used}%` : 'near');

/**
 * The plan's usage beside the context ring: every window that counts as a short bar with how much of it is used
 * ("5h ▬▬▭ 34%  Week ▬▭▭ 12%"), shortest first, a model's own week only while it warns; from 80 % a window is drawn
 * in the "waits for you" colour, and a reached one says so with the time it resets. A narrow pane keeps only the most
 * used one (the stylesheet, by `.most`). Pressing it (or resting the pointer on it) opens every window.
 * Null when the program reported nothing a meter can show; where it says a plan's limits do not apply to how it is
 * signed in, a link to the usage on claude.ai instead (Claude Code only).
 */
function usageMeterEl(usage: AgentUsage | undefined, now: number): HTMLButtonElement | null {
  if (!usage) return null;
  if (usage.unavailable) {
    if (usage.driver !== 'claude') return null;
    return h(
      'button',
      { class: 'cv-usage-link', type: 'button', title: 'Claude Code reports no plan usage for how it is signed in: see it on claude.ai, in a tab', dataset: { href: CLAUDE_USAGE_URL } },
      icon('external', 12),
      h('span', {}, 'See your usage'),
    );
  }
  const shown = usageMeter(usage, now, false);
  if (shown.length === 0) return null;
  const most = usageMeter(usage, now, true)[0];
  const said = `The plan’s usage, as ${usageProgram(usage.driver, usage)} reports it: ${shown.map(usageSaid).join(' · ')}`;
  const button = h('button', {
    class: `cv-usage${shown.some(usageHot) ? ' hot' : ''}`,
    type: 'button',
    dataset: { driver: usage.driver },
    attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': said },
  });
  for (const window of shown) {
    button.append(
      h(
        'span',
        { class: `cv-usage-w${usageHot(window) ? ' hot' : ''}${window.state === 'reached' ? ' reached' : ''}${window === most ? ' most' : ''}`, dataset: { key: window.key } },
        h('span', { class: 'cv-usage-name' }, window.short),
        usageBar(window),
        h('span', { class: 'cv-usage-pct' }, usageAmount(window)),
      ),
    );
  }
  return button;
}


/** The properties of a mark's design panel shown before More: the ones most often changed. */
const DESIGN_FIRST: readonly DesignProp[] = ['color', 'background-color', 'font-size', 'font-weight', 'padding', 'margin', 'border-radius'];

/** Whether a mark's text says that a property (or its text, 'Words') was changed on the page. */
function designChanged(words: string, what: string): boolean {
  const name = what === 'Words' ? 'its words' : what;
  // Only the lines after the changes' heading: the page's own markup above them may contain anything.
  const at = words.lastIndexOf('\nChanged on the page by the user, to be made so in the source');
  return at !== -1 && words.slice(at).split('\n').some((line) => line.startsWith(`- ${name}: `));
}

/** The most quotes that go with one message. */
const QUOTES_MAX = 6;

/** A turn's cost is shown beside its tokens from this amount (dollars); below it, only in their tooltip. */
const COST_SHOWN_FROM = 0.2;

/** A time as a clock shows it; with its day when not today. */
function clock(ms: number): string {
  const at = new Date(ms);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/** The mark of a call: what it is doing, or how it ended (see the head of this file). */
type Mark = 'works' | 'waits' | 'review' | 'quiet' | 'failed';
const MARK_SAYS: Record<Mark, string> = { works: 'Under way', waits: 'Waits for you', review: 'A change to read', quiet: 'Done', failed: 'Did not happen' };
/** A workflow task's mark. */
const FLOW_TASK_MARK: Record<WorkflowTaskState, Mark> = { waiting: 'works', working: 'works', done: 'quiet', failed: 'failed', stopped: 'failed' };
const FLOW_TASK_SAYS: Record<WorkflowTaskState, string> = { waiting: 'being made', working: 'at work', done: 'answered', failed: 'did not run', stopped: 'stopped' };
/** Where a secret's value goes, shown under its field, by its source. */
const SECRET_WHERE = {
  value: 'Not shown in the conversation and not told to the agent: a file only your programs can read, for 24 hours. Its commands are given the path.',
  op: 'Read once with your own 1Password, which may ask you to unlock it; then kept as a typed value is: a file only your programs can read, for 24 hours.',
} as const;
/** Where a value read from a password manager goes, worded for that manager. */
const vaultWhere = (spec: VaultSpec): string =>
  spec.id === 'op'
    ? SECRET_WHERE.op
    : `Read once with your own ${spec.name}${spec.id === 'keychain' ? ', which macOS may ask you to allow' : spec.password ? (spec.password.required ? ', opened with the password given here, which is used once and not kept' : ', with its master password given here if it is locked, used once and not kept') : ', which may ask you to unlock it'}; then kept as a typed value is: a file only your programs can read, for 24 hours.`;
/**
 * At work, the mark is Mozel's planet in pixels whose grains twinkle in turn (easier to see than a breathing ring);
 * still under Reduce Motion.
 */
const mark = (kind: Mark, title = MARK_SAYS[kind]): HTMLElement => {
  const el = h('span', { class: `cv-mark ${kind}`, title, attrs: { role: 'img', 'aria-label': title } });
  return kind === 'works' ? twinkleGrains(el) : el;
};

/**
 * Where a streaming answer ends: the last line of its last block (the last list item, the last paragraph in it),
 * or the answer itself after a block that holds no running text (code, a table, a rule).
 */
function streamMarkPlace(said: HTMLElement): HTMLElement {
  let at = said.lastElementChild as HTMLElement | null;
  while (at && (at.tagName === 'UL' || at.tagName === 'OL' || at.tagName === 'BLOCKQUOTE' || (at.tagName === 'LI' && at.lastElementChild?.tagName === 'P'))) {
    const inner = at.lastElementChild as HTMLElement | null;
    if (!inner) break;
    at = inner;
  }
  return at && /^(P|LI|H[1-6])$/.test(at.tagName) ? at : said;
}

const GLYPH: Record<ToolEntry['tool'], IconName> = { read: 'file', edit: 'pencil', command: 'terminal', search: 'search', fetch: 'globe', web: 'globe', agent: 'spark', todo: 'list', question: 'info', plan: 'list', mcp: 'command', other: 'command' };

/** The question a permission request asks, in plain words. */
function askTitle(request: Extract<AgentRequest, { kind: 'permission' }>): string {
  switch (request.tool) {
    case 'edit':
      return `Change ${request.title}?`;
    case 'command':
      return 'Run this?';
    case 'read':
      return `Read ${request.title}?`;
    case 'fetch':
      return `Fetch from ${request.title}?`;
    case 'web':
      return 'Search the web for this?';
    default:
      // Mozel's own requests: a conversation file uploaded to a page in a lent tab, or code run in such a page (its title
      // says where).
      return request.name === 'Upload' ? `Upload ${request.title}?` : request.name === 'JavaScript' ? `${request.title}?` : `Use ${request.name}?`;
  }
}

/**
 * A diff as it is read: each line with its number in its own column (a removed line by its old number), the +/- sign
 * kept at its start, and no raw hunk headers: a quiet line marks lines left out between two hunks. The numbers are
 * not copied with the lines.
 */
export function diffView(diff: string, cls = 'cv-diff'): HTMLElement {
  const pre = h('pre', { class: cls });
  let hunks = 0;
  for (const line of numberedDiffLines(diff)) {
    if (line.kind === 'meta') continue;
    if (line.kind === 'hunk') {
      hunks += 1;
      if (hunks > 1) pre.appendChild(h('span', { class: 'ln gap', title: 'Lines that did not change are left out' }, '…\n'));
      continue;
    }
    pre.appendChild(h('span', { class: `ln ${line.kind}` }, h('span', { class: 'ln-n', attrs: { 'aria-hidden': 'true' } }, line.line === null ? '' : String(line.line)), `${line.text}\n`));
  }
  return pre;
}

/** Makes `wanted` the children of `parent`, in that order, moving only what is out of place. */
function order(parent: HTMLElement, wanted: HTMLElement[]): void {
  const keep = new Set(wanted);
  for (const child of [...parent.children]) if (!keep.has(child as HTMLElement)) child.remove();
  wanted.forEach((el, index) => {
    if (parent.children[index] !== el) parent.insertBefore(el, parent.children[index] ?? null);
  });
}

/** `append` that skips nulls. */
const put = (parent: Element, ...children: Array<Node | string | null>): void => parent.append(...children.filter((child): child is Node | string => child !== null));

/** A host's card's heading: what it asks the user to do, in a few words. */
function proposalHead(p: HostProposal): string {
  return p.of === 'bot' ? `New bot: ${p.title}` : p.of === 'import' ? `Import ${p.title}?` : p.title;
}

/** A path relative to a folder: what is inside it is named from there (`src/parser.ts`), what is not, in full. */
function within(file: string, folder: string): string {
  const bare = (p: string): string => p.replace(/^\/private(?=\/(?:var|tmp)\/)/, '').replace(/\/+$/, '');
  const [f, root] = [bare(file), bare(folder)];
  return root !== '' && f.startsWith(`${root}/`) ? f.slice(root.length + 1) : file;
}

const same = (a: unknown[], b: unknown[]): boolean => a.length === b.length && a.every((value, index) => value === b[index]);

/** The quick chats' agent being written to Settings: a chat sent right after a choice waits for it. */
let quickSaving: Promise<unknown> = Promise.resolve();

export class ConversationHost {
  private readonly instances = new Map<string, Instance>();
  /** The plans' usage as the agents' programs reported it: a conversation's bar shows its program's. */
  private usage: AgentUsage[] = [];
  /** Ticks the "Working for Ns" headings while any run is at work (0 when none is). */
  private workTimer = 0;
  /** The composer's stash (shared/stash.ts, as T3 Code has it): one list for every conversation, newest first. */
  private stashes: StashEntry[] = [];
  /** Each conversation's recorded turns and how many steps each has (main/recordings.ts). */
  private readonly films = new Map<string, Record<string, number>>();
  /** A canvas to measure text in the field's font (italics widened to their upright width). */
  private measure: CanvasRenderingContext2D | null = null;
  /** Every schedule, as main reports them: a conversation's heartbeats are among them. */
  private schedules: ScheduleView[] = [];
  private workflows: Workflow[] = [];
  /** The models of every agent of the user's, as main last reported them (asked again when `@` is typed). */
  private otherModels: Array<{ presetId: string; name: string; models: AgentModel[] }> = [];
  private readonly deps: ConversationDeps;
  private focusId: string | null = null;
  /** Which key sends (Settings › Agents): Return, or ⌘Return with Return for a new line. */
  private sendKey: 'return' | 'command-return' = 'return';
  /** A program is set for dictation (Settings › Agents): its button stands under the fields. */
  private dictates = false;
  /** Pages' own conversations by item, with their page's title: drawn compact. A board's says so. */
  private pages = new Map<string, { title: string; board?: boolean }>();
  /**
   * New quick chats being begun, by their tab: the first message's words. The tab's draft shows them as the user's
   * bubble, and the conversation the same tab becomes shows them until the host's own entry stands in their place.
   */
  private starting = new Map<string, string>();
  /** What was typed into such a chat's field while it began: the conversation it becomes has it in its field. */
  private startingTyped = new Map<string, string>();

  constructor(deps: ConversationDeps) {
    void api.invoke('stash:list').then((list) => this.stashesAre(list), () => undefined);
    this.deps = deps;
    // A tab lent to an agent was taken back, renamed or closed: each conversation's line follows.
    deps.store.subscribe(() => {
      for (const inst of this.instances.values()) {
        this.drawLent(inst);
        // What the dev server's check found after a turn: drawn by the field when it changes.
        if (JSON.stringify(this.checkOf(inst)) !== inst.checkShown) this.drawPics(inst);
      }
    });
  }

  /** The dictation setting changed: the button stands under the fields where a program is set for it, nowhere else. */
  setDictation(on: boolean): void {
    if (on === this.dictates) return;
    this.dictates = on;
    for (const inst of this.instances.values()) {
      if (!on) this.letGo(inst);
      inst.barSig = '';
      if (inst.loaded) this.drawBar(inst, inst.loaded);
    }
  }

  /**
   * A menu-bar command for the conversation in front (keys set in Settings › Shortcuts): allow or deny the waiting
   * request, go to the turn before or after the one at the top of the view, or open the model menu. Returns false
   * when there was nothing to act on.
   */
  keyCommand(itemId: string, what: 'allow' | 'deny' | 'turn-back' | 'turn-on' | 'model'): boolean {
    const inst = this.instances.get(itemId);
    const thread = inst?.loaded?.thread;
    if (!inst || !thread) return false;
    if (what === 'allow' || what === 'deny') {
      const request = thread.requests.find((one) => one.kind !== 'proposal');
      if (request?.kind !== 'permission') return false;
      api.invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, choice: what }).catch((error: unknown) => this.deps.report(error));
      return true;
    }
    if (what === 'model') {
      const button = inst.el.querySelector<HTMLButtonElement>('.cv-pick.model');
      if (!button) return false;
      button.click();
      return true;
    }
    // Turns' positions come from the layout (offsetTop up to the scroller), so a glide or a loading picture does not
    // move them. A turn is brought to 12 px below the top: the current turn is the one at that line.
    const MARGIN = 12;
    const top = inst.scrollEl.scrollTop + MARGIN;
    const places = [...inst.colEl.querySelectorAll<HTMLElement>('.cv-turn')].map((turn) => {
      let y = 0;
      for (let at: HTMLElement | null = turn; at && at !== inst.scrollEl && at !== inst.el; at = at.offsetParent as HTMLElement | null) y += at.offsetTop;
      return y;
    });
    const target = what === 'turn-back' ? [...places].reverse().find((y) => y < top - 4) : places.find((y) => y > top + 4);
    if (target === undefined) return false;
    // Keyboard-driven changes never animate.
    inst.scrollEl.scrollTo({ top: Math.max(0, target - MARGIN), behavior: 'instant' });
    return true;
  }

  dictateIn(itemId: string): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    if (!this.dictates) return this.deps.report('No program is named for dictation: Settings › Agents, “Dictation”');
    void this.dictate(inst);
  }

  // ----- dictation (shared/voice.ts) ----------------------------------------------------------

  /**
   * The dictation button. Pressed once, it listens: main grants the microphone for this one dictation, and the button
   * shows how long it has listened. Pressed again, the recording is handed to the user's program and the transcript
   * is written at the caret. Escape in the field discards it.
   */
  private async dictate(inst: Instance): Promise<void> {
    if (inst.voiceWriting) return;
    if (inst.voice) return this.heard(inst);
    if (!this.dictates) return this.deps.report('No program is named for voice input: Settings › Agents, “Dictation”');
    try {
      const leave = await api.invoke('voice:begin');
      // An empty word: main said it in a card of its own (macOS keeps the microphone from Mozel).
      if (!leave.ok) return leave.message ? this.deps.report(leave.message) : undefined;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      // Cancelled, or started twice, while permission was being asked: this stream is no longer wanted.
      if (inst.voice || !this.instances.has(inst.itemId)) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      const recorder = new MediaRecorder(stream);
      const voice = { stream, recorder, chunks: [] as Blob[], since: Date.now(), tick: 0, stop: 0 };
      recorder.addEventListener('dataavailable', (event) => {
        if (event.data.size > 0) voice.chunks.push(event.data);
      });
      recorder.start();
      voice.tick = window.setInterval(() => this.voiceClock(inst), 500);
      // A dictation has a maximum length: then it is transcribed as it is.
      voice.stop = window.setTimeout(() => void this.heard(inst), DICTATION_MAX_MS);
      inst.voice = voice;
      inst.saysEl.textContent = 'Listening';
      inst.input.focus({ preventScroll: true });
    } catch (error) {
      void api.invoke('voice:end').catch(() => undefined);
      const name = error instanceof DOMException ? error.name : '';
      this.deps.report(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? 'The microphone may not be used: allow Mozel under Privacy & Security › Microphone in the system’s settings'
          : name === 'NotFoundError'
            ? 'No microphone was found'
            : error,
      );
    }
    this.redrawBar(inst);
  }

  /** Updates the button's listening time (the button itself is not redrawn: it may hold the keyboard). */
  private voiceClock(inst: Instance): void {
    if (!inst.voice || !inst.voiceTime) return;
    const seconds = Math.floor((Date.now() - inst.voice.since) / 1000);
    inst.voiceTime.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }

  /** Releases the microphone and stops recording. */
  private quiet(inst: Instance): { recorder: MediaRecorder; chunks: Blob[] } | null {
    const voice = inst.voice;
    if (!voice) return null;
    inst.voice = null;
    window.clearInterval(voice.tick);
    window.clearTimeout(voice.stop);
    return voice;
  }

  /** Discards a dictation: nothing of it is kept or transcribed (Escape is the way out). */
  private letGo(inst: Instance): void {
    const voice = this.quiet(inst);
    if (!voice) return;
    try {
      if (voice.recorder.state !== 'inactive') voice.recorder.stop();
    } catch {
      // Already at rest.
    }
    for (const track of voice.recorder.stream.getTracks()) track.stop();
    void api.invoke('voice:end').catch(() => undefined);
    inst.saysEl.textContent = 'Dictation let go';
    this.redrawBar(inst);
  }

  /** The dictation ended: the user's program transcribes the recording into the field. */
  private async heard(inst: Instance): Promise<void> {
    const voice = this.quiet(inst);
    if (!voice) return;
    inst.voiceWriting = true;
    this.redrawBar(inst);
    try {
      const recorded = await new Promise<Blob>((resolve) => {
        voice.recorder.addEventListener('stop', () => resolve(new Blob(voice.chunks, { type: voice.recorder.mimeType })), { once: true });
        if (voice.recorder.state === 'inactive') resolve(new Blob(voice.chunks, { type: voice.recorder.mimeType }));
        else voice.recorder.stop();
      });
      for (const track of voice.recorder.stream.getTracks()) track.stop();
      if (recorded.size === 0) throw new Error('Nothing was recorded');
      const { text } = await api.invoke('voice:write', { wav: await base64Of(await wavFrom(recorded)) });
      if (text === '') {
        this.deps.report('Nothing was heard');
      } else if (this.instances.has(inst.itemId)) {
        this.writeIn(inst, `${text} `);
        inst.saysEl.textContent = 'Written into the field';
      }
    } catch (error) {
      void api.invoke('voice:end').catch(() => undefined);
      this.deps.report(error);
    }
    inst.voiceWriting = false;
    this.redrawBar(inst);
    inst.input.focus({ preventScroll: true });
  }

  /** Inserts text at the caret, separated from what stands before it by a space. */
  private writeIn(inst: Instance, words: string): void {
    const input = inst.input;
    const at = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, at);
    input.setRangeText(`${before === '' || /\s$/.test(before) ? '' : ' '}${words}`, at, input.selectionEnd ?? at, 'end');
    this.typed(inst);
  }

  private redrawBar(inst: Instance): void {
    inst.barSig = '';
    if (inst.loaded) this.drawBar(inst, inst.loaded);
  }

  setSendKey(key: 'return' | 'command-return'): void {
    this.sendKey = key;
  }

  /** Where the home's field stood when a task was started from it by a press, and when (see `glideFrom`). */
  private glide: { from: DOMRect; at: number } | null = null;

  /**
   * A task was started from the home by a press: the field of its conversation, when it comes to the front, glides from
   * where the home's field stood to its own place (as in T3 Code). Not under Reduce Motion; forgotten after 6 s.
   */
  glideFrom(from: DOMRect): void {
    this.glide = prefersReducedMotion() ? null : { from, at: Date.now() };
  }

  /**
   * Which conversations belong to pages, with the pages' titles; set before `sync`. Such a conversation is drawn
   * compact (no task or project tools under its field), and its empty state asks about the page.
   */
  setPages(pages: Map<string, { title: string; board?: boolean }>): void {
    this.pages = pages;
    for (const inst of this.instances.values()) {
      const title = pages.get(inst.itemId)?.title;
      if (!inst.page || title === undefined || title === inst.pageTitle || !inst.loaded) continue;
      this.drawEmpty(inst, inst.loaded);
    }
  }

  sync(items: AgentItem[], placements: Map<string, HTMLElement>, focusId: string | null): void {
    const ids = new Set(items.map((item) => item.id));
    for (const [itemId, inst] of this.instances) if (!ids.has(itemId) || items.find((item) => item.id === itemId)?.threadId !== inst.threadId) this.dispose(inst);
    const fresh = new Set<string>();
    for (const item of items)
      if (!this.instances.has(item.id)) {
        this.create(item);
        fresh.add(item.id);
      }
    const taking = focusId !== this.focusId;
    this.focusId = focusId;
    for (const [itemId, inst] of this.instances) {
      const target = placements.get(itemId) ?? this.deps.parking;
      if (inst.mountedIn !== target) {
        // Leaving where it was read: the keeper wrote the place down as the reader scrolled. Not read here: the pane may
        // already be laid out for what comes in its place, or taken away (a position read then is 0).
        target.appendChild(inst.el);
        inst.mountedIn = target;
        // Shown again after standing behind other tabs: where it was left, or its end if it was read at its end.
        if (target !== this.deps.parking) this.putBack(inst);
        // Text put into its field while it stood behind (a quote from a terminal) was measured at no height: measure again.
        if (target !== this.deps.parking && inst.input.value !== '') requestAnimationFrame(() => this.grow(inst));
        if (target !== this.deps.parking && fresh.has(itemId) && itemId === focusId) this.glideIn(inst);
      }
    }
    // The field takes the keyboard when its tab comes to the front, and when nothing has it (the card that started the
    // task has closed): never while focus is elsewhere in the chrome, or already in the conversation.
    const nowhere = document.activeElement === null || document.activeElement === document.body;
    if (focusId && (taking || nowhere) && !keyboardElsewhere('.cv')) {
      requestAnimationFrame(() => {
        const inst = this.instances.get(focusId);
        if (inst && !inst.el.contains(document.activeElement) && !keyboardElsewhere('.cv')) inst.input.focus({ preventScroll: true });
      });
    }
  }

  /** The new conversation's field glides from the home's field once the home is gone (it covers the stage until then). */
  private glideIn(inst: Instance): void {
    const glide = this.glide;
    this.glide = null;
    if (!glide || Date.now() - glide.at > 6_000) return;
    let frames = 0;
    const go = (): void => {
      const home = document.querySelector<HTMLElement>('.task-new');
      if (home && home.offsetParent !== null && frames++ < 60) return void requestAnimationFrame(go);
      const composer = inst.el.querySelector<HTMLElement>('.cv-composer');
      if (!composer || inst.mountedIn === this.deps.parking) return;
      const to = composer.getBoundingClientRect();
      const dx = glide.from.left - to.left;
      const dy = glide.from.top - to.top;
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      composer.animate([{ transform: `translate(${Math.round(dx)}px, ${Math.round(dy)}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
    };
    requestAnimationFrame(go);
  }

  /** The conversations on screen now (in a pane, not parked). */
  shown(): string[] {
    return [...this.instances.values()].filter((inst) => inst.mountedIn !== null && inst.mountedIn !== this.deps.parking).map((inst) => inst.threadId);
  }

  /** Puts text into a conversation's field (a quote from a page, an excerpt) and focuses it. */
  insert(itemId: string, text: string, focus = true): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    const input = inst.input;
    const at = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, at);
    const lead = before !== '' && !before.endsWith('\n') ? '\n' : '';
    input.setRangeText(`${lead}${text}`, at, input.selectionEnd ?? at, 'end');
    this.typed(inst);
    // From a page's menu the keyboard stays with the page; from the conversation itself it goes to the field.
    if (focus) input.focus({ preventScroll: true });
  }

  focus(itemId: string): void {
    this.instances.get(itemId)?.input.focus({ preventScroll: true });
  }

  /** The tab of a conversation, by its thread. */
  itemOf(threadId: string): string | null {
    for (const inst of this.instances.values()) if (inst.threadId === threadId) return inst.itemId;
    return null;
  }

  /**
   * An element was marked on a page for this conversation: its chip stands beside the field, and its number is
   * written at the caret so the text can refer to it.
   */
  mark(itemId: string, mark: { n: number; name: string; words: string }): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    const had = inst.marks.find((one) => one.n === mark.n);
    if (had) {
      // Sent again (it was changed on the page): update its text in place; nothing new goes into the field.
      had.name = mark.name;
      had.words = mark.words;
      this.drawPics(inst);
      if (inst.designing === mark.n) this.markDesign(inst);
      return;
    }
    inst.marks.push(mark);
    this.writeIn(inst, `[${mark.n}] `);
    this.drawPics(inst);
    if (inst.loaded) this.drawBar(inst, inst.loaded);
  }

  /** The secrets its agent asks for, as main reports them. */
  secretAsksAre(itemId: string, asks: SecretAsk[]): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    const sig = JSON.stringify(asks.map((ask) => ask.id));
    if (sig === inst.secretSig) return;
    inst.secretSig = sig;
    // A card that stays keeps what was typed into it: only new cards are made, and gone ones removed.
    const kept = new Map([...inst.secretEl.querySelectorAll<HTMLElement>('.cv-secret')].map((card) => [card.dataset['id'] ?? '', card]));
    for (const [id, card] of kept) if (!asks.some((ask) => ask.id === id)) card.remove();
    for (const ask of asks) if (!kept.has(ask.id)) inst.secretEl.append(this.secretCard(inst, ask));
    inst.secretEl.hidden = asks.length === 0;
  }

  /**
   * A secret the agent asks for: its name, the reason (the agent's words, marked as such), a masked field, Save
   * Securely and Decline, and where the value goes. The value never enters the conversation.
   */
  private secretCard(inst: Instance, ask: SecretAsk): HTMLElement {
    const field = h('input', { class: 'field cv-secret-field', type: 'password', placeholder: 'The value', spellcheck: false, attrs: { autocomplete: 'off', 'aria-label': `The value of ${ask.name}` } });
    const save = h('button', { class: 'btn sm primary', type: 'button', disabled: true }, 'Save Securely');
    const decline = h('button', { class: 'btn sm ghost', type: 'button' }, 'Decline');
    const where = h('p', { class: 'cv-secret-where' }, SECRET_WHERE.value);
    // The password manager's error when it could not read (locked, signed out, no such item): the card stays open with it.
    const said = h('p', { class: 'cv-secret-error', hidden: true, attrs: { role: 'alert' } });
    // A manager's second field (the Keychain's account, KeePassXC's database) and a password used once.
    const extra = h('input', { class: 'field cv-secret-extra', hidden: true, spellcheck: false, attrs: { autocomplete: 'off', autocapitalize: 'off' } });
    const password = h('input', { class: 'field cv-secret-password', type: 'password', hidden: true, spellcheck: false, attrs: { autocomplete: 'off' } });
    let from: 'value' | VaultId = 'value';
    const spec = (): VaultSpec | null => (from === 'value' ? null : (VAULTS.find((one) => one.id === from) ?? null));
    const ready = (): void => {
      const manager = spec();
      save.disabled = field.value.trim() === '' || (manager?.extra?.required === true && extra.value.trim() === '') || (manager?.password?.required === true && password.value === '');
    };
    const send = (value: string | null): void => {
      save.disabled = true;
      decline.disabled = true;
      said.hidden = true;
      const manager = value !== null ? spec() : null;
      const asked = manager
        ? api.invoke('agent:secret-from', { threadId: inst.threadId, id: ask.id, vault: manager.id, reference: value!.trim(), extra: manager.extra ? extra.value.trim() : null, password: manager.password && password.value !== '' ? password.value : null })
        : api.invoke('agent:secret-answer', { threadId: inst.threadId, id: ask.id, value });
      // A password given for the manager is used for this one read: the field is cleared whatever the result.
      password.value = '';
      void asked.catch((error: unknown) => {
        ready();
        decline.disabled = false;
        if (!manager) return this.deps.report(error);
        said.textContent = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        said.hidden = false;
      });
    };
    // Where the value comes from: typed, or read from one of the user's password managers (offered where its CLI is found).
    const source = h('div', { class: 'segmented cv-secret-source', hidden: true, attrs: { role: 'radiogroup', 'aria-label': 'Where the value comes from' } });
    const choose = (next: 'value' | VaultId): void => {
      from = next;
      for (const seg of source.querySelectorAll<HTMLButtonElement>('.seg')) {
        const on = seg.dataset['from'] === next;
        seg.classList.toggle('on', on);
        seg.setAttribute('aria-checked', String(on));
      }
      const manager = spec();
      field.type = manager ? 'text' : 'password';
      field.value = '';
      field.placeholder = manager ? manager.ref.placeholder : 'The value';
      field.setAttribute('aria-label', manager ? `${manager.ref.label}, for ${ask.name}` : `The value of ${ask.name}`);
      extra.hidden = !manager?.extra;
      extra.value = '';
      extra.placeholder = manager?.extra?.placeholder ?? '';
      extra.setAttribute('aria-label', manager?.extra?.label ?? '');
      password.hidden = !manager?.password;
      password.value = '';
      password.placeholder = manager?.password?.placeholder ?? '';
      password.setAttribute('aria-label', manager?.password?.label ?? '');
      where.textContent = manager ? vaultWhere(manager) : SECRET_WHERE.value;
      said.hidden = true;
      ready();
      field.focus({ preventScroll: true });
    };
    source.append(h('button', { class: 'seg on', type: 'button', dataset: { from: 'value' }, attrs: { role: 'radio', 'aria-checked': 'true' }, on: { click: () => choose('value') } }, 'Value'));
    void api.invoke('secret:providers').then(
      ({ vaults }) => {
        for (const id of vaults) {
          const manager = VAULTS.find((one) => one.id === id);
          if (manager) source.append(h('button', { class: 'seg', type: 'button', dataset: { from: id }, attrs: { role: 'radio', 'aria-checked': 'false' }, on: { click: () => choose(id) } }, manager.name));
        }
        source.hidden = vaults.length === 0;
      },
      () => undefined,
    );
    for (const input of [field, extra, password]) {
      input.addEventListener('input', ready);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !save.disabled) send(field.value);
      });
    }
    save.addEventListener('click', () => send(field.value));
    decline.addEventListener('click', () => send(null));
    return h(
      'div',
      { class: 'cv-ask cv-secret', dataset: { id: ask.id } },
      h('div', { class: 'cv-ask-head' }, mark('waits', 'Waits for you'), h('strong', {}, 'Asks for a secret'), h('code', { class: 'cv-secret-name' }, ask.name)),
      ask.why !== '' ? h('p', { class: 'cv-secret-why', title: 'In the agent’s words' }, ask.why) : null,
      source,
      field,
      extra,
      password,
      said,
      where,
      h('div', { class: 'cv-ask-actions' }, save, decline),
    );
  }

  /**
   * The tabs lent to its agent, a line each: the page (a press brings it to the front), its address, and Take Back.
   * The agent drives only these, in a profile of the conversation's own without the user's sign-ins.
   */
  private drawLent(inst: Instance): void {
    const items = Object.values(this.deps.store.state.snapshot?.items ?? {}).filter((item): item is WebItem => item.kind === 'web' && item.agent?.threadId === inst.threadId && item.agent.lent);
    const kept = this.deps.store.state.keptSignIns.includes(inst.threadId);
    const sig = JSON.stringify([kept, items.map((item) => [item.id, item.title, item.url])]);
    if (sig === inst.lentSig) return;
    inst.lentSig = sig;
    clear(inst.lentEl);
    inst.lentEl.hidden = items.length === 0;
    for (const item of items) {
      const host = (() => {
        try {
          return new URL(item.url).host;
        } catch {
          return '';
        }
      })();
      inst.lentEl.append(
        h(
          'div',
          { class: 'cv-lent-row' },
          h('span', { class: 'cv-lent-sign', title: kept ? 'Lent to the agent: it works here, in a profile of the conversation’s own that keeps its sign-ins on this Mac' : 'Lent to the agent: it works here, in a profile without your sign-ins' }, icon('globe', 13)),
          h('button', { class: 'cv-lent-title', type: 'button', title: `Show it: ${item.url}`, on: { click: () => void api.invoke('item:activate', { itemId: item.id }).catch((error: unknown) => this.deps.report(error)) } }, item.customTitle || item.title || (item.url === 'about:blank' ? 'An empty tab' : item.url)),
          h('span', { class: 'cv-lent-host' }, host),
          kept ? h('span', { class: 'cv-lent-kept', title: 'Keeps its sign-ins on this Mac', attrs: { role: 'img', 'aria-label': 'Keeps its sign-ins on this Mac' } }, icon('save', 12)) : null,
          h('button', { class: 'btn sm ghost', type: 'button', title: 'The agent drives it no more; the tab stays', on: { click: () => void api.invoke('agent:take-back', { threadId: inst.threadId, itemId: item.id }).catch((error: unknown) => this.deps.report(error)) } }, 'Take Back'),
        ),
      );
    }
  }

  /**
   * Keep Sign-ins: the tabs lent to this conversation keep their sign-ins after Mozel quits, in a profile of the
   * conversation's own on this Mac; when turned off, main asks before signing them out. The same switch is in the
   * globe's menu.
   */
  private keepSignInsRow(inst: Instance): { label: string; says: string; checked: boolean; rule: boolean; run: () => void } {
    const on = this.deps.store.state.keptSignIns.includes(inst.threadId);
    return {
      label: 'Keep Sign-ins',
      says: 'Its tabs stay signed in after Mozel quits; the agent can use them while you are away',
      checked: on,
      rule: true,
      run: () => void api.invoke('agent:keep-sign-ins', { threadId: inst.threadId, on: !on }).catch((error: unknown) => this.deps.report(error)),
    };
  }

  /** The button that lends the agent a page to work in: a menu of the space's pages, at the button. */
  private lendButton(inst: Instance, threadId: string): HTMLButtonElement {
    const button = h('button', { class: 'iconbtn sm cv-tool cv-lend', type: 'button', title: 'Lend it a page to work in: a tab of its own, without your sign-ins', attrs: { 'aria-haspopup': 'menu' } }, icon('globe', 14));
    button.addEventListener('click', () => {
      const r = button.getBoundingClientRect();
      void api.invoke('agent:lend-menu', { threadId, x: Math.round(r.left), y: Math.round(r.bottom + 4) }).catch((error: unknown) => this.deps.report(error));
    });
    return button;
  }

  /** The plans' usage, as main reports it: every bar redraws its program's, and an open detail updates. */
  usageIs(list: AgentUsage[]): void {
    this.usage = list;
    for (const inst of this.instances.values()) {
      if (inst.loaded) this.drawBar(inst, inst.loaded);
      const card = inst.menu?.el;
      if (card?.classList.contains('cv-usage-card')) this.fillUsageCard(inst, card, card.dataset['driver'] as AgentDriverId);
    }
  }

  /** The schedules, as main reports them: each conversation draws its heartbeats from them. */
  schedulesAre(list: ScheduleView[]): void {
    this.schedules = list;
    for (const inst of this.instances.values()) this.drawBeats(inst);
  }

  /** The workflows agents asked for, as main reports them: each conversation draws its own. */
  workflowsAre(list: Workflow[]): void {
    this.workflows = list;
    for (const inst of this.instances.values()) this.drawFlows(inst);
  }

  /** A step was recorded in a turn (main/recordings.ts): the turn's footer offers its recording. */
  filmsAre(threadId: string, turnId: string, steps: number): void {
    const counts = this.films.get(threadId) ?? {};
    counts[turnId] = steps;
    this.films.set(threadId, counts);
    for (const inst of this.instances.values()) if (inst.threadId === threadId) this.draw(inst);
  }

  /**
   * A turn's recording, under its footer: each step that drove a lent tab, its picture and its text, one at a time;
   * played at a little over a second a step; saved as an animated PNG on a press.
   */
  private filmView(inst: Instance, turnId: string, steps: number): HTMLElement {
    const shot = h('img', { class: 'cv-film-shot', attrs: { alt: '' } });
    const words = h('p', { class: 'cv-film-words', attrs: { 'aria-live': 'polite' } });
    let at = 1;
    let timer = 0;
    const show = (n: number): void => {
      at = Math.max(1, Math.min(steps, n));
      const asked = at;
      void api.invoke('recording:step', { threadId: inst.threadId, turnId, n: asked }).then((step) => {
        if (!step || asked !== at) return;
        shot.src = `data:image/jpeg;base64,${step.data}`;
        shot.alt = `Step ${asked}: ${step.words}`;
        words.textContent = `${asked} / ${steps} · ${step.words}`;
      }, this.deps.report);
    };
    const stop = (): void => {
      window.clearInterval(timer);
      timer = 0;
      play.textContent = 'Play';
      play.setAttribute('aria-pressed', 'false');
    };
    const play = h('button', { class: 'btn sm ghost cv-film-play', type: 'button', attrs: { 'aria-pressed': 'false' } }, 'Play');
    play.addEventListener('click', () => {
      if (timer) return stop();
      if (at >= steps) show(1);
      play.textContent = 'Pause';
      play.setAttribute('aria-pressed', 'true');
      timer = window.setInterval(() => {
        // Gone from the page (the footer was redrawn): nothing more to play.
        if (!view.isConnected || at >= steps) return stop();
        show(at + 1);
      }, 1200);
    });
    const back = h('button', { class: 'iconbtn sm', type: 'button', title: 'The step before', attrs: { 'aria-label': 'The step before' }, on: { click: () => (stop(), show(at - 1)) } }, icon('back', 12));
    const next = h('button', { class: 'iconbtn sm', type: 'button', title: 'The next step', attrs: { 'aria-label': 'The next step' }, on: { click: () => (stop(), show(at + 1)) } }, icon('forward', 12));
    const save = h(
      'button',
      {
        class: 'btn sm ghost cv-film-save',
        type: 'button',
        title: 'Every step as one animated picture, where you choose',
        on: { click: () => void api.invoke('recording:save', { threadId: inst.threadId, turnId }).catch(this.deps.report) },
      },
      'Save…',
    );
    const view = h('div', { class: 'cv-film', attrs: { role: 'group', 'aria-label': 'What the agent did in its tabs' } }, shot, words, h('div', { class: 'cv-film-bar' }, back, play, next, h('span', { class: 'spacer' }), save));
    show(1);
    return view;
  }

  /** What the agent left running, as main reports it. */
  behindIs(itemId: string, processes: BehindProcess[]): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    inst.behind = processes;
    this.drawBehind(inst);
  }

  unmark(itemId: string, n: number): void {
    const inst = this.instances.get(itemId);
    if (!inst || !inst.marks.some((had) => had.n === n)) return;
    inst.marks = inst.marks.filter((had) => had.n !== n);
    if (inst.designing === n) {
      inst.designing = null;
      inst.designLook = null;
      this.fillDesign(inst);
    }
    const token = `[${n}]`;
    const at = inst.input.value.indexOf(token);
    if (at !== -1) {
      const caret = inst.input.selectionStart ?? inst.input.value.length;
      const end = at + token.length + (inst.input.value[at + token.length] === ' ' ? 1 : 0);
      inst.input.setRangeText('', at, end, 'preserve');
      if (caret >= end) inst.input.setSelectionRange(caret - (end - at), caret - (end - at));
      this.typed(inst);
    }
    this.drawPics(inst);
    if (inst.loaded) this.drawBar(inst, inst.loaded);
  }

  /** A picture from elsewhere (a page's menu) to go with the next message of a conversation. */
  attachTo(itemId: string, mediaType: PendingImage['mediaType'], data: string): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    if (inst.loaded && !inst.loaded.view.capabilities.images) return this.deps.report(inst.loaded.view.capabilities.noImages ?? 'This agent does not take pictures');
    if (inst.images.length >= IMAGES_MAX) return this.deps.report(`${IMAGES_MAX} pictures at most go with a message`);
    inst.images.push({ mediaType, data, url: `data:${mediaType};base64,${data}` });
    this.drawPics(inst);
    if (inst.loaded) this.drawBar(inst, inst.loaded);
  }

  /**
   * What a page, a board, a terminal or a window hands this conversation: one chip beside the field that says what and
   * from where, never its raw text in the field. A duplicate is kept once.
   */
  clipTo(itemId: string, one: ContextClip): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    if (inst.clips.some((had) => had.kind === one.kind && had.text === one.text)) return;
    if (inst.clips.length >= CLIPS_MAX) return this.deps.report(`At most ${CLIPS_MAX} pieces go beside a message`);
    inst.clips.push(one);
    this.drawPics(inst);
    this.keepDraft(inst);
    if (inst.loaded) this.drawBar(inst, inst.loaded);
  }

  /** Saves the field's text and its chips as the conversation's draft (the chips as blocks, read back by `clipsOf`). */
  private keepDraft(inst: Instance): void {
    window.clearTimeout(inst.draftTimer);
    inst.draftTimer = window.setTimeout(() => api.invoke('agent:draft', { threadId: inst.threadId, text: withClips(inst.input.value, inst.clips) }).catch(() => undefined), 400);
  }

  // ----- an instance -------------------------------------------------------------------------

  private create(item: AgentItem): void {
    const input = h('textarea', { class: 'cv-input', spellcheck: false, attrs: { rows: '1', 'aria-label': 'Message to the agent' } });
    const sendBtn = h('button', { class: 'cv-send', type: 'button' });
    const steerBtn = h('button', { class: 'cv-steer', type: 'button', title: 'Send into this turn: the agent takes it up at its next step' }, 'Send now');
    const page = this.pages.has(item.id);
    const inst: Instance = {
      itemId: item.id,
      threadId: item.threadId,
      presetId: item.presetId,
      page,
      pageTitle: '',
      el: h('div', { class: page ? 'cv cv-page-chat' : 'cv', dataset: { item: item.id } }),
      mountedIn: null,
      keeper: null,
      settling: false,
      stop: () => undefined,
      loaded: null,
      frame: 0,
      scrollEl: h('div', { class: 'cv-scroll', tabIndex: -1 }),
      colEl: h('div', { class: 'cv-col' }),
      emptyEl: h('div', { class: 'cv-empty' }),
      jumpBtn: h('button', { class: 'cv-jump', type: 'button', title: 'To the end', hidden: true }, icon('down', 14)),
      turns: new Map(),
      foldedWork: new Set(),
      openTurns: new Set(),
      openTools: new Set(),
      openThoughts: new Set(),
      openPastes: new Set(),
      pasteScrolls: new Map(),
      following: true,
      // Requests are announced to screen readers as they arrive.
      askEl: h('div', { class: 'cv-ask', hidden: true, attrs: { role: 'region', 'aria-label': 'The agent asks', 'aria-live': 'polite' } }),
      askStripEl: h('div', { class: 'cv-ask-strip', hidden: true }),
      askInView: true,
      askObserver: null,
      askSig: '',
      chosen: new Map(),
      planAccess: null,
      todosEl: h('div', { class: 'cv-todos', hidden: true }),
      todosOpen: false,
      todosSig: '',
      queueEl: h('div', { class: 'cv-queue', hidden: true }),
      pictures: new Map(),
      frames: new Map(),
      goalEl: h('div', { class: 'cv-goal', hidden: true, attrs: { role: 'status' } }),
      goalSig: '',
      lentEl: h('div', { class: 'cv-lents', hidden: true, attrs: { role: 'group', 'aria-label': 'Tabs lent to the agent' } }),
      lentSig: '',
      flowEl: h('div', { class: 'cv-flows', hidden: true, attrs: { role: 'group', 'aria-label': 'Workflows' } }),
      flowSig: '',
      flowOpen: new Set(),
      residentEl: h('div', { class: 'cv-residents', hidden: true, attrs: { role: 'group', 'aria-label': 'A resident' } }),
      residentSig: '',
      residentEditing: false,
      secretEl: h('div', { class: 'cv-secrets', hidden: true, attrs: { role: 'region', 'aria-label': 'The agent asks for a secret', 'aria-live': 'polite' } }),
      secretSig: '',
      hostCard: null,
      beatEl: h('div', { class: 'cv-beats', hidden: true, attrs: { role: 'group', 'aria-label': 'Comes again' } }),
      beatSig: '',
      behindEl: h('div', { class: 'cv-behind', hidden: true, attrs: { role: 'group', 'aria-label': 'Left running' } }),
      helpersEl: h('div', { class: 'cv-helpers', hidden: true, attrs: { role: 'group', 'aria-label': 'Helpers at work' } }),
      helpersSig: '',
      behind: [],
      behindSig: '',
      behindOpen: new Set(),
      behindTails: new Map(),
      behindTimer: 0,
      behindReading: false,
      queueSig: '',
      input,
      picsEl: h('div', { class: 'cv-pics', hidden: true }),
      designEl: h('div', { class: 'cv-design-host', hidden: true }),
      answerFiles: [],
      barEl: h('div', { class: 'cv-bar' }),
      barSig: '',
      usageEl: h('div', { class: 'cv-usage-line', hidden: true }),
      limits: null,
      limitsAt: 0,
      sendBtn,
      steerBtn,
      laterBtn: h('button', { class: 'cv-later', type: 'button', hidden: true }),
      limitTimer: 0,
      completeEl: h('div', { class: 'cv-complete', hidden: true, attrs: { role: 'listbox' } }),
      completion: null,
      find: null,
      saysEl: h('div', { class: 'cv-says', attrs: { role: 'status', 'aria-live': 'polite' } }),
      said: null,
      completionAsked: 0,
      images: [],
      pastes: [],
      pasteOpen: null,
      pasteScroll: 0,
      clips: [],
      clipOpen: null,
      clipScroll: 0,
      quotes: [],
      checkSeen: '',
      checkShown: '',
      files: [],
      marks: [],
      designing: null,
      designLook: null,
      designMore: false,
      filmTurn: null,
      changesOpen: null,
      pulls: [],
      voice: null,
      voiceWriting: false,
      voiceTime: null,
      suggestEl: h('div', { class: 'cv-suggest', hidden: true }),
      marksEl: h('div', { class: 'cv-grounds', attrs: { 'aria-hidden': 'true' } }),
      marksSig: '',
      named: new Set(),
      draftTimer: 0,
      recall: -1,
      recallDraft: '',
      recallOthers: null,
      held: new Set(),
      guarded: new Set(),
      lastKeyAt: 0,
      holdTimer: 0,
      qFor: '',
      qIndex: 0,
      qWords: new Map(),
      qOther: new Map(),
      qDraft: '',
      editingQueued: null,
      fresh: false,
      sending: [],
      sendingTimer: 0,
      begun: null,
      draftSend: null,
      freshEl: h('div', { class: 'cv-fresh', hidden: true, attrs: { role: 'status' } }),
      limitEl: h('p', { class: 'cv-limit', hidden: true, attrs: { role: 'alert' } }),
      asides: [],
      planDocFor: null,
      menu: null,
      catalogAsked: false,
      resize: null,
    };
    inst.scrollEl.append(h('div', { class: 'cv-page' }, inst.emptyEl, inst.colEl));
    // The field, and what is drawn in its place: the agent's guess while it is empty.
    const fieldBox = h('div', { class: 'cv-field' }, inst.marksEl, input, inst.suggestEl);
    const composer = h('div', { class: 'cv-composer' }, inst.picsEl, inst.designEl, fieldBox, inst.limitEl, inst.barEl);
    this.usageHover(inst);
    // A press on the field's box itself (its padding, the agent's guess drawn over the field) focuses the field with
    // the caret at the end; a press on anything inside it (a chip, a button, the bar) belongs to that thing.
    composer.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || (event.target !== composer && event.target !== fieldBox && !inst.suggestEl.contains(event.target as Node))) return;
      if (event.target instanceof Element && event.target.closest('button, a, input, select')) return;
      event.preventDefault();
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    });
    // From the top: the agent's own list, the queue, then the requests, right above the field they are answered in.
    const dock = h('div', { class: 'cv-dock' }, h('div', { class: 'cv-dock-col' }, inst.residentEl, inst.todosEl, inst.goalEl, inst.flowEl, inst.beatEl, inst.lentEl, inst.helpersEl, inst.behindEl, inst.queueEl, inst.freshEl, inst.secretEl, inst.askEl, inst.askStripEl, inst.completeEl, composer, inst.usageEl));
    // A printable key pressed anywhere in the conversation (not in a field, a button or a menu) lands in the field, as
    // in T3 Code's chat; a digit while a question waits picks its option (T3 Code's 1–9), as long as no field has focus.
    inst.el.addEventListener('keydown', (event) => this.keyAnywhere(inst, event));
    // The button back to the end stands over the last lines, above the field.
    dock.prepend(inst.jumpBtn);
    inst.el.append(inst.scrollEl, dock, inst.saysEl);
    this.instances.set(item.id, inst);
    // A quick chat not begun yet: an empty page with the field, like a new tab; its first message begins the
    // conversation, and this same tab becomes it. Nothing of a thread is requested for it.
    const draft = item.threadId.startsWith('draft-');
    if (draft) this.drawDraft(inst, composer);
    // A new chat being begun: its draft shows the words as the user's bubble; the conversation it became, once the
    // host named the thread, shows them as well, at once and before the conversation is read, until the host's own entry.
    const words = this.starting.get(item.id);
    if (draft && words !== undefined) this.showBegun(inst, words);
    if (!draft && words !== undefined) {
      this.starting.delete(item.id);
      const one: Sending = { id: ++sendingIds, words, clips: [], pictures: 0, queued: false, count: 1, acked: Date.now(), el: null, first: true };
      inst.sending.push(one);
      inst.colEl.append((one.el = this.sendingBubble(one)));
      inst.emptyEl.hidden = true;
      inst.following = true;
      const typed = this.startingTyped.get(item.id);
      this.startingTyped.delete(item.id);
      if (typed) {
        input.value = typed;
        requestAnimationFrame(() => this.grow(inst));
      }
    }
    // Its recorded turns, asked once; later steps are reported as they come.
    if (!draft) void api.invoke('recording:counts', { threadId: item.threadId }).then(
      (counts) => {
        this.films.set(item.threadId, { ...counts, ...(this.films.get(item.threadId) ?? {}) });
        if (this.instances.get(item.id) === inst && Object.keys(counts).length > 0) this.draw(inst);
      },
      () => undefined,
    );
    if (!draft) this.readAsides(inst);

    inst.keeper = new ScrollKeeper(inst.scrollEl, { items: '.cv-turn', key: 'data-turn', atEnd: () => inst.following, followEnd: true });
    inst.scrollEl.addEventListener('scroll', () => {
      const el = inst.scrollEl;
      // A scroll while it stands behind, while what holds it is hidden, or while it is restored, comes from the move,
      // not the reader.
      if (inst.settling || inst.mountedIn === null || inst.mountedIn === this.deps.parking || !inst.keeper?.laidOut()) return;
      inst.following = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      inst.jumpBtn.hidden = inst.following;
    });
    inst.jumpBtn.addEventListener('click', () => {
      inst.following = true;
      this.toEnd(inst);
    });
    // The pane got wider or narrower (a drawer, a split), or what stands above the field grew: the end stays in sight.
    inst.resize = new ResizeObserver(() => {
      if (inst.following && inst.mountedIn !== this.deps.parking) this.toEnd(inst);
      // The field's text reflows at its new width and text size (styles/conversation.css, --cv-text), so its height is
      // recomputed; a frame later, so the new height is not measured in the middle of this layout.
      if (inst.input.style.height !== '' && inst.mountedIn !== this.deps.parking) requestAnimationFrame(() => this.grow(inst));
    });
    inst.resize.observe(inst.scrollEl);
    inst.resize.observe(inst.colEl);
    input.addEventListener('input', () => this.typed(inst));
    // The highlights behind the text scroll with it.
    input.addEventListener('scroll', () => {
      inst.marksEl.scrollTop = input.scrollTop;
    });
    input.addEventListener('keydown', (event) => this.key(inst, event));
    input.addEventListener('paste', (event) => this.pasted(inst, event));
    // The caret moved, or focus came or went: Markdown syntax marks light up or dim.
    for (const name of ['keyup', 'mouseup', 'focus', 'blur', 'select'] as const) input.addEventListener(name, () => this.drawMarks(inst));
    // Focus left the field: a request held by the typing guard is shown.
    input.addEventListener('blur', () => this.release(inst));
    // An IME composition is drawn by the system (letters and underline): while it is under way the field draws its own text.
    const field = input.parentElement;
    input.addEventListener('compositionstart', () => field?.classList.add('composing'));
    input.addEventListener('compositionend', () => {
      field?.classList.remove('composing');
      this.drawMarks(inst);
    });
    sendBtn.addEventListener('click', () => this.pressSend(inst));
    // The button beside the field does what Return does not: where Return queues a message, this sends it into the
    // running turn; where Return steers (T3 Code's default), this queues it.
    steerBtn.addEventListener('click', () => void this.submit(inst, !this.steerFirst(inst)));
    inst.laterBtn.addEventListener('click', () => {
      const until = inst.loaded?.thread.limit?.until ?? null;
      if (until !== null) void this.submit(inst, false, until);
    });
    // Pictures dropped on the conversation go with the next message.
    // A drag from another app that offers nothing the page can read (a macOS file promise, e.g. a screenshot's floating
    // thumbnail) is accepted too, and its picture asked of main after the drop; a drag of text keeps the field's default.
    const fromOutside = (data: DataTransfer | null): boolean => {
      const types = [...(data?.types ?? [])];
      return types.length === 0 || types.includes('Files') || [...(data?.items ?? [])].some((entry) => entry.kind === 'file');
    };
    inst.el.addEventListener('dragover', (event) => {
      if (fromOutside(event.dataTransfer)) event.preventDefault();
    });
    inst.el.addEventListener('drop', (event) => {
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length === 0) {
        if (!fromOutside(event.dataTransfer)) return;
        event.preventDefault();
        void this.dropPromised(inst);
        return;
      }
      event.preventDefault();
      const pictures = files.filter((file) => (IMAGE_TYPES as readonly string[]).includes(file.type));
      if (pictures.length > 0) void this.attach(inst, pictures);
      // A file in the conversation's folder is named in the message (`@path`), where the agent reads it. A text file from
      // elsewhere goes with the message whole, as T3 Code attaches one (an agent that works in its folder may not read
      // outside it); any other file is named by its path.
      void this.dropFiles(inst, files.filter((file) => !pictures.includes(file)));
    });
    // A press on the paper beside the text focuses the field; a press on text leaves it, so it can be selected.
    inst.scrollEl.addEventListener('mouseup', () => this.offerQuote(inst));

    if (!draft) inst.stop = this.deps.threads.watch(item.threadId, (loaded, event) => {
      const first = inst.loaded === null;
      inst.loaded = loaded;
      if (first) {
        this.drawBeats(inst);
        this.drawLent(inst);
        this.drawFlows(inst);
        void api.invoke('agent:secret-asks', { threadId: item.threadId }).then((asks) => this.secretAsksAre(inst.itemId, asks), () => undefined);
        // What the agent left running before this page was opened; main reports every change after.
        void api.invoke('agent:behind', { threadId: item.threadId }).then((list) => this.behindIs(inst.itemId, list), () => undefined);
        // The draft left when the app was last closed.
        if (input.value === '' && loaded.thread.draft !== '') {
          // The chips that stood beside the field come back as chips, not as their text in it.
          const kept = clipsOf(loaded.thread.draft);
          input.value = kept.words;
          if (inst.clips.length === 0 && kept.clips.length > 0) {
            inst.clips = kept.clips;
            this.drawPics(inst);
          }
          this.grow(inst);
        }
        this.askCatalog(inst);
      }
      // The user's own message is the cue to follow the end again.
      if (event?.type === 'user') inst.following = true;
      // The agent reported a mode the page does not know: its offer (modes, commands) changed in the session after the
      // page last read it, so it is read again.
      if (event?.type === 'mode' && event.mode !== null && !loaded.view.catalog.modes.some((entry) => entry.id === event.mode)) this.deps.threads.refresh(inst.threadId);
      // A started session has reported what its agent offers and can do (models, steering a running turn): read again.
      if (event?.type === 'session' && event.sessionRef !== null) this.deps.threads.refresh(inst.threadId);
      this.schedule(inst);
    });
  }

  private dispose(inst: Instance): void {
    // A new chat that became its conversation: what was typed meanwhile goes into the conversation's field.
    if (inst.begun !== null && inst.input.value.trim() !== '' && this.starting.has(inst.itemId)) this.startingTyped.set(inst.itemId, inst.input.value);
    this.letGo(inst);
    inst.stop();
    inst.resize?.disconnect();
    inst.keeper?.dispose();
    inst.menu?.close();
    cancelAnimationFrame(inst.frame);
    window.clearTimeout(inst.draftTimer);
    window.clearTimeout(inst.limitTimer);
    window.clearInterval(inst.behindTimer);
    inst.el.remove();
    this.instances.delete(inst.itemId);
  }

  /** The models and commands the agent offers are asked of its program once; the conversation is reread when they arrive. */
  private askCatalog(inst: Instance): void {
    if (inst.catalogAsked) return;
    inst.catalogAsked = true;
    const had = inst.loaded?.view.catalog;
    void api
      .invoke('agent:catalog', { presetId: inst.presetId })
      .then((catalog) => {
        if (JSON.stringify(catalog) !== JSON.stringify(had)) this.deps.threads.refresh(inst.threadId);
      })
      .catch(() => undefined);
  }

  private schedule(inst: Instance): void {
    if (inst.frame !== 0) return;
    inst.frame = requestAnimationFrame(() => {
      inst.frame = 0;
      this.draw(inst);
    });
  }

  /** Back at the front: at its end if it followed its end, else on the turn it was read at; scrolls meanwhile are ignored. */
  private putBack(inst: Instance): void {
    inst.settling = true;
    requestAnimationFrame(() => {
      if (inst.following || !inst.keeper?.kept) this.toEnd(inst);
      else inst.keeper.restore();
      requestAnimationFrame(() => {
        inst.settling = false;
      });
    });
  }

  /**
   * A quick chat not begun yet: no heading and no sentence, only the field, a third down the pane over the sea, the
   * planet sunk under the horizon below it; at the field's foot the agent that answers (Settings › Agents › Mozel's own
   * AI › Quick chats: chosen here, it is written there and kept for the next quick chat) and the round send button.
   */
  private drawDraft(inst: Instance, composer: HTMLElement): void {
    inst.el.classList.add('cv-draft');
    inst.input.placeholder = 'Ask anything';
    const send = sendButton(() => void this.beginDraft(inst));
    send.disabled = true;
    inst.draftSend = send;
    inst.input.addEventListener('input', () => {
      send.disabled = inst.begun !== null || inst.input.value.trim() === '';
    });
    const chip = new AgentChip({
      choice: null,
      keptFor: 'Kept for your next quick chat',
      onChoose: (choice) => {
        quickSaving = api
          .invoke('settings:get')
          .then((settings) => api.invoke('settings:set', { mozelAi: { ...settings.mozelAi, uses: { ...settings.mozelAi.uses, quick: choice } } }))
          .catch((error: unknown) => this.deps.report(error));
      },
    });
    void api.invoke('settings:get').then(
      (settings) => {
        const quick: AiChoice | null = settings.mozelAi?.uses?.quick ?? null;
        if (chip.value === null && quick) chip.set(quick);
      },
      () => undefined,
    );
    new StartField({ surface: composer, chip, action: send });
    this.drawSea(inst, composer);
  }

  /**
   * The sea behind a new chat's field, with its horizon at 80 %, a smaller planet, and calm water around the field (its
   * box, a little wider, with more room above it than below). Stopped with the tab, and when its first message is sent.
   */
  private drawSea(inst: Instance, composer: HTMLElement): void {
    inst.stop = seaGround(
      inst.el,
      () => 0,
      () => {
        const pane = inst.el.getBoundingClientRect();
        const box = composer.getBoundingClientRect();
        if (pane.width < 40 || pane.height < 40 || box.width === 0) return { horizon: 0.8, radius: 0.07 };
        const x = (v: number): number => (v - pane.left) / pane.width;
        const y = (v: number): number => (v - pane.top) / pane.height;
        return { horizon: 0.8, radius: 0.07, calm: [[x(box.left) - 0.02, y(box.top) - 0.12, x(box.right) + 0.02, y(box.bottom) + 0.07]] };
      },
    );
  }

  /**
   * A new chat's first message: at once the field empties and the words stand as the user's bubble, "Starting…"
   * under it, in the conversation's own layout; the host begins the conversation meanwhile, and this same tab becomes it
   * (main/app.ts, `beginChat`). Refused, the words go back into the field and the new chat is as it was.
   */
  private async beginDraft(inst: Instance): Promise<void> {
    const words = inst.input.value.trim();
    if (words === '' || inst.begun !== null) return;
    this.starting.set(inst.itemId, words);
    this.showBegun(inst, words);
    try {
      // An agent chosen a moment ago is written to Settings first, so the chat begins on it.
      await quickSaving;
      await api.invoke('quick:begin', { itemId: inst.itemId, words });
    } catch (error) {
      this.quickStarting(inst.itemId, null);
      this.deps.report(error);
    }
  }

  /**
   * Main says a new chat's first message is being begun (⌘T's Ask in a new Quick Chat, or the field's own Return), or that
   * the host refused it (`words: null`).
   */
  quickStarting(itemId: string, words: string | null): void {
    const inst = this.instances.get(itemId);
    const draft = inst?.threadId.startsWith('draft-') === true;
    if (words !== null) {
      // (Main's word after the tab is drawn as its conversation already: nothing more to carry.)
      if (inst && !draft) return;
      this.starting.set(itemId, words);
      if (inst && inst.begun === null) this.showBegun(inst, words);
      return;
    }
    const had = this.starting.get(itemId) ?? inst?.begun ?? null;
    this.starting.delete(itemId);
    this.startingTyped.delete(itemId);
    if (!inst || !draft || inst.begun === null || had === null) return;
    // The draft as it was: the field a third down the pane over the sea, the words in it (before anything typed since).
    inst.begun = null;
    inst.colEl.replaceChildren();
    inst.emptyEl.hidden = false;
    inst.el.classList.add('cv-draft');
    const typed = inst.input.value.trim();
    inst.input.value = typed === '' ? had : `${had}\n${typed}`;
    inst.input.placeholder = 'Ask anything';
    if (inst.draftSend) inst.draftSend.disabled = false;
    const composer = inst.el.querySelector<HTMLElement>('.cv-composer');
    if (composer) this.drawSea(inst, composer);
    this.grow(inst);
    inst.input.setSelectionRange(inst.input.value.length, inst.input.value.length);
  }

  /** A new chat whose first message is under way: the conversation's layout, the words as the user's bubble, the field empty. */
  private showBegun(inst: Instance, words: string): void {
    inst.begun = words;
    // The sea goes with the draft's layout: what comes is the conversation's own ground.
    inst.stop();
    inst.stop = () => undefined;
    inst.el.style.removeProperty('background-image');
    inst.el.style.removeProperty('background-size');
    inst.el.style.removeProperty('background-repeat');
    delete inst.el.dataset['sea'];
    inst.el.classList.remove('cv-draft');
    const one: Sending = { id: ++sendingIds, words, clips: [], pictures: 0, queued: false, count: 1, acked: Date.now(), el: null, first: true };
    inst.colEl.replaceChildren((one.el = this.sendingBubble(one)));
    inst.emptyEl.hidden = true;
    inst.input.value = '';
    inst.input.placeholder = 'Say more';
    if (inst.draftSend) inst.draftSend.disabled = true;
    inst.following = true;
    this.grow(inst);
    this.toEnd(inst);
  }

  private toEnd(inst: Instance): void {
    inst.scrollEl.scrollTop = inst.scrollEl.scrollHeight;
    inst.jumpBtn.hidden = true;
  }

  private draw(inst: Instance): void {
    const loaded = inst.loaded;
    if (!loaded) return;
    this.pruneSending(inst, loaded.thread);
    this.drawTranscript(inst, loaded);
    this.drawAsk(inst, loaded.thread);
    this.placeAsk(inst, loaded.thread);
    this.drawTodos(inst, loaded.thread);
    this.drawHelpers(inst, loaded.thread);
    this.drawGoal(inst, loaded.thread);
    this.drawResident(inst, loaded.thread);
    this.drawQueue(inst, loaded.thread);
    this.drawBar(inst, loaded);
    this.placeholder(inst, loaded.thread);
    if (inst.following) this.toEnd(inst);
    this.say(inst, loaded.thread);
    // The redraw took Find's highlights with it: they are applied to the new content.
    if (inst.find) this.paintFind(inst, this.places(inst, inst.find.text), false);
  }

  /**
   * The conversation's state in a few words, for screen readers: the agent is at work, has answered, was stopped,
   * or the turn failed. Announced when it changes, not when a conversation is first drawn (opening a tab is no news),
   * and not for a request, which announces itself (its place above the field is a live region of its own).
   */
  private say(inst: Instance, thread: AgentThread): void {
    const last = thread.turns.at(-1);
    // Requests and a turn's state are announced; the answer's text is not.
    const now =
      thread.status === 'working' || thread.status === 'starting'
        ? 'The agent is at work'
        : thread.status === 'waiting'
          ? ''
          : last?.status === 'completed'
            ? 'The agent has answered'
            : last?.status === 'interrupted'
              ? 'Stopped'
              : last?.status === 'failed'
                ? `The turn failed${last.error ? `: ${last.error.slice(0, 200)}` : ''}`
                : '';
    if (inst.said !== null && now !== inst.said) inst.saysEl.textContent = now;
    inst.said = now;
  }

  // ----- find ----------------------------------------------------------------------------------

  /**
   * Find in a conversation (the sidebar's find bar): every match in what is shown is highlighted, one as current, and
   * that one is scrolled into view. The marks are CSS highlights, so nothing of the conversation is rebuilt for them.
   * What is folded away (a closed line of work) is not searched.
   */
  search(itemId: string, text: string, forward: boolean, next: boolean): { matches: number; index: number } {
    const inst = this.instances.get(itemId);
    const needle = text.toLowerCase();
    if (!inst || needle === '') {
      this.clearSearch(itemId);
      return { matches: 0, index: 0 };
    }
    const places = this.places(inst, needle);
    const top = inst.scrollEl.getBoundingClientRect().top;
    // The same text again: the next or previous match. New text: the first match at or below the top of the view.
    const index = inst.find && inst.find.text === needle ? (next ? inst.find.index + (forward ? 1 : -1) : inst.find.index) : Math.max(0, places.findIndex((place) => place.getBoundingClientRect().bottom >= top));
    inst.find = { text: needle, index: places.length === 0 ? 0 : (index + places.length) % places.length };
    this.paintFind(inst, places, true);
    return { matches: places.length, index: places.length === 0 ? 0 : inst.find.index + 1 };
  }

  /** Scrolls an entry of the conversation into view, a third of the way down. False when it is not drawn. */
  reveal(itemId: string, entryId: string): boolean {
    const inst = this.instances.get(itemId);
    const block = inst ? [...inst.scrollEl.querySelectorAll<HTMLElement>('[data-key]')].find((el) => el.dataset['key'] === `u:${entryId}` || el.dataset['key'] === `t:${entryId}`) : undefined;
    if (!inst || !block || inst.mountedIn === null || inst.mountedIn === this.deps.parking) return false;
    inst.scrollEl.scrollTop += block.getBoundingClientRect().top - inst.scrollEl.getBoundingClientRect().top - inst.scrollEl.clientHeight / 3;
    return true;
  }

  /**
   * Opens a helper's call where it stands in the lead's conversation (the helper line's Show): for a sub-agent row
   * pressed in the sidebar that has no transcript of its own. The helper is the lead's `agent` call of that title,
   * the one at work first, else the newest. False until the conversation is in view and has its entries.
   */
  showHelper(itemId: string, title: string): boolean {
    const inst = this.instances.get(itemId);
    const thread = inst?.loaded?.thread;
    if (!inst || !thread || inst.mountedIn === null || inst.mountedIn === this.deps.parking) return false;
    const calls = thread.entries.filter((entry): entry is ToolEntry => entry.kind === 'tool' && entry.tool === 'agent');
    const named = calls.filter((call) => call.title === title);
    const pick = [...named].reverse().find((call) => call.status === 'running') ?? named.at(-1) ?? [...calls].reverse().find((call) => call.status === 'running') ?? null;
    if (pick) this.showCall(inst, thread, pick.id);
    return true;
  }

  showTurn(itemId: string, turnId: string): boolean {
    const inst = this.instances.get(itemId);
    const turn = inst?.turns.get(turnId)?.el;
    if (!inst || !turn || inst.mountedIn === null || inst.mountedIn === this.deps.parking) return false;
    // Its position from the layout (offsetTop up to the scroller): a glide of the panes does not move it.
    let y = 0;
    for (let at: HTMLElement | null = turn; at && at !== inst.scrollEl; at = at.offsetParent as HTMLElement | null) y += at.offsetTop;
    inst.scrollEl.scrollTo({ top: Math.max(0, y - 12), behavior: 'instant' });
    for (const other of inst.colEl.querySelectorAll('.cv-turn.shown')) other.classList.remove('shown');
    turn.classList.add('shown');
    window.setTimeout(() => turn.classList.remove('shown'), 1600);
    return true;
  }

  /** A conversation's rewind history changed (it was rewound, or something was restored): its menu rereads it. */
  asidesChanged(threadId: string): void {
    for (const inst of this.instances.values()) if (inst.threadId === threadId) this.readAsides(inst);
  }

  private readAsides(inst: Instance): void {
    api.invoke('agent:asides', { threadId: inst.threadId }).then(
      (list) => {
        inst.asides = list;
      },
      () => undefined,
    );
  }

  clearSearch(itemId: string): void {
    const inst = this.instances.get(itemId);
    if (inst) inst.find = null;
    CSS.highlights.delete('cv-find');
    CSS.highlights.delete('cv-find-at');
  }

  /** Every match of the text in the conversation as shown, in reading order. */
  private places(inst: Instance, needle: string): Range[] {
    const found: Range[] = [];
    const walker = document.createTreeWalker(inst.scrollEl, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node && found.length < FIND_MAX; node = walker.nextNode()) {
      const data = (node as Text).data.toLowerCase();
      let at = data.indexOf(needle);
      if (at === -1 || node.parentElement?.closest('[hidden]')) continue;
      for (; at !== -1 && found.length < FIND_MAX; at = data.indexOf(needle, at + needle.length)) {
        const range = new Range();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        found.push(range);
      }
    }
    return found;
  }

  private paintFind(inst: Instance, places: Range[], show: boolean): void {
    if (!inst.find || places.length === 0) {
      CSS.highlights.delete('cv-find');
      CSS.highlights.delete('cv-find-at');
      return;
    }
    inst.find.index = Math.min(inst.find.index, places.length - 1);
    const at = places[inst.find.index]!;
    CSS.highlights.set('cv-find', new Highlight(...places));
    CSS.highlights.set('cv-find-at', new Highlight(at));
    if (!show) return;
    // Scrolled into view when it is not: a third of the way down, with what comes before it above.
    const rect = at.getBoundingClientRect();
    const box = inst.scrollEl.getBoundingClientRect();
    if (rect.top < box.top + 24 || rect.bottom > box.bottom - 24) inst.scrollEl.scrollTop += rect.top - box.top - box.height / 3;
  }

  // ----- the transcript ------------------------------------------------------------------------

  private drawTranscript(inst: Instance, loaded: LoadedThread): void {
    const { thread } = loaded;
    const byTurn = new Map<string, Block[]>();
    for (const block of blocksOf(thread.entries)) {
      const turn = block.kind === 'work' ? (block.tools[0]?.turn ?? '') : block.entry.turn;
      const list = byTurn.get(turn);
      if (list) list.push(block);
      else byTurn.set(turn, [block]);
    }
    for (const [turnId, dom] of inst.turns) {
      if (thread.turns.some((turn) => turn.id === turnId)) continue;
      dom.el.remove();
      inst.turns.delete(turnId);
    }
    const wanted: HTMLElement[] = [];
    // The calls a request waits on: shown whatever the setting hides.
    const asking = new Set(thread.requests.map((request) => request.entry));
    thread.turns.forEach((turn, index) => {
      let dom = inst.turns.get(turn.id);
      if (!dom) {
        dom = { el: h('section', { class: 'cv-turn', dataset: { turn: turn.id } }), blocks: new Map(), foot: h('div', { class: 'cv-foot' }), footSig: '' };
        inst.turns.set(turn.id, dom);
      }
      const all = byTurn.get(turn.id) ?? [];
      // All of the work is shown.
      const shown = blocksShown(all, 'all', asking, turn.status === 'running');
      // Where the agent is now (the last block) is not among what is shown: the footer says that it works.
      const tail = all.at(-1);
      const unseen = tail !== undefined && !shown.some((block) => block.kind === tail.kind && (block.kind === 'work' ? tail.kind === 'work' && block.id === tail.id : tail.kind !== 'work' && block.entry.id === tail.entry.id));
      this.drawTurn(inst, dom, turn, shown, thread, index === thread.turns.length - 1, unseen);
      wanted.push(dom.el);
    });
    // Messages being sent that will stand in the transcript (not in the queue), after the last turn.
    for (const one of inst.sending) if (!one.queued) wanted.push((one.el ??= this.sendingBubble(one)));
    order(inst.colEl, wanted);
    inst.emptyEl.hidden = thread.turns.length > 0 || inst.sending.some((one) => !one.queued);
    if (thread.turns.length === 0) this.drawEmpty(inst, loaded);
  }

  private drawEmpty(inst: Instance, loaded: LoadedThread): void {
    const { thread, view } = loaded;
    // A page's own conversation: what it is for, and the page it is about; nothing is sent before a question.
    if (inst.page) {
      const page = this.pages.get(inst.itemId);
      const title = page?.title ?? '';
      // A board's: what it is for, and that the agent sees the board and can draw on it.
      const board = page?.board === true;
      const pageSig = `page|${board}|${title}|${view.agent}`;
      if (inst.emptyEl.dataset['sig'] === pageSig) return;
      inst.emptyEl.dataset['sig'] = pageSig;
      inst.pageTitle = title;
      clear(inst.emptyEl);
      inst.emptyEl.classList.add('cv-empty-page');
      put(
        inst.emptyEl,
        h('p', { class: 'cv-empty-who' }, board ? 'Brainstorm on this board' : 'Ask about this page'),
        title ? h('p', { class: 'cv-empty-where', title }, title) : null,
        h('p', { class: 'cv-empty-note' }, board ? `${view.agent} sees the board when you send, and can draw on it` : `${view.agent} reads the page when you ask`),
      );
      return;
    }
    const task = this.deps.store.state.tasks.find((candidate) => candidate.threadId === thread.id);
    const home = this.deps.store.state.info?.homeDir;
    // A worktree only where the task has one: a host's chat in the project's own folder is on its branch there.
    const where = task?.branch ? (task.isolation === 'worktree' ? `on ${task.branch}, in a worktree of its own` : `on ${task.branch}, in the project’s own folder`) : `in ${shortenPath(thread.cwd, home)}`;
    const sig = `${view.agent}|${where}|${thread.status}|${thread.statusText}`;
    if (inst.emptyEl.dataset['sig'] === sig) return;
    inst.emptyEl.dataset['sig'] = sig;
    clear(inst.emptyEl);
    inst.emptyEl.append(h('p', { class: 'cv-empty-who' }, view.agent), h('p', { class: 'cv-empty-where' }, where));
  }

  /**
   * A turn shows its work as one line (a full log reads as too much, also while the turn works): how long it worked,
   * what it did and how many thoughts it had, above what it said, which stays. A press unfolds the calls and thoughts
   * in place, and the line stays at their head to fold them again. A request to the user is never folded.
   */
  private foldTurn(inst: Instance, dom: TurnDom, turn: AgentTurn, blocks: Block[], running: boolean, wanted: HTMLElement[]): void {
    // A question the user answered stays in sight with its answer: it is a decision, not work.
    // A call that waits on the user stands with the request under it: never folded either.
    const asking = new Set(wanted.filter((el, index) => wanted[index + 1] === inst.askEl));
    const folds = (el: HTMLElement): boolean => (el.classList.contains('cv-work') && !el.querySelector('.cv-call-answer') && !asking.has(el)) || el.classList.contains('cv-thought');
    const first = wanted.findIndex(folds);
    if (first < 0) return;
    const open = inst.openTurns.has(turn.id);
    const tools = blocks.flatMap((block) => (block.kind === 'work' ? block.tools : []));
    const thoughts = blocks.filter((block) => block.kind === 'thinking').length;
    let added = 0;
    let removed = 0;
    for (const tool of tools) {
      const n = countDiff(tool.diff);
      added += n.added;
      removed += n.removed;
    }
    const took = turn.endedAt !== null && turn.endedAt - turn.startedAt >= 1000 ? fmtDuration(turn.endedAt - turn.startedAt) : null;
    // While the turn runs the line is at its foot and shows the time so far (ticking, like a run's heading).
    const words = [tools.length > 0 ? summarizeWork(tools) : '', thoughts > 0 ? plural(thoughts, 'thought') : ''].filter(Boolean).join(' · ');
    const sig = JSON.stringify([open, took, words, added, removed, running]);
    if (!dom.fold) {
      dom.fold = h('button', { class: 'cv-work-line cv-turn-fold', type: 'button' });
      dom.fold.addEventListener('click', () => {
        if (inst.openTurns.has(turn.id)) inst.openTurns.delete(turn.id);
        else inst.openTurns.add(turn.id);
        inst.following = false;
        this.schedule(inst);
      });
    }
    const fold = dom.fold;
    if (dom.foldSig !== sig) {
      dom.foldSig = sig;
      fold.setAttribute('aria-expanded', String(open));
      fold.classList.toggle('open', open);
      fold.classList.toggle('live', running);
      fold.title = open ? 'Fold the work away' : 'Show the work: every call and thought';
      clear(fold);
      put(
        fold,
        running ? mark('works', 'Under way') : null,
        running
          ? h('span', { class: 'cv-work-time', dataset: { began: String(turn.startedAt) } }, `Working for ${fmtDuration(Math.max(0, Date.now() - turn.startedAt))}`)
          : h('span', { class: 'cv-work-time' }, took ? `Worked for ${took}` : 'Worked'),
        words ? h('span', { class: 'cv-work-words' }, words) : null,
        added + removed > 0 ? h('span', { class: 'cv-delta' }, h('span', { class: 'add' }, `+${added}`), h('span', { class: 'del' }, `−${removed}`)) : null,
        icon('chevron', 11),
      );
    }
    // The line stays where it stands when folded (at the foot while the turn runs, where the work began once it ended),
    // and what it unfolds comes right under it, in order: nothing the agent said moves when it opens.
    const kept = wanted.filter((el) => !folds(el));
    const at = running ? kept.length : wanted.slice(0, first).filter((el) => !folds(el)).length;
    kept.splice(at, 0, fold, ...(open ? wanted.filter(folds) : []));
    if (running) this.tickWork();
    wanted.splice(0, wanted.length, ...kept);
  }

  /**
   * What the agent said along the way stands small and quiet, two lines at most; only its last words in the turn
   * stand in full (paragraph after paragraph of progress notes reads as too much). A press on a quiet one shows it
   * whole, and another folds it; a press that selects text or follows a link does not.
   */
  private quietInterim(wanted: HTMLElement[]): void {
    const said = wanted.filter((el) => el.classList.contains('cv-said'));
    said.forEach((el, index) => {
      const interim = index < said.length - 1;
      el.classList.toggle('interim', interim);
      if (!interim) el.classList.remove('whole');
      if (el.dataset['quiet'] === '1') return;
      el.dataset['quiet'] = '1';
      el.addEventListener('click', (event) => {
        if (!el.classList.contains('interim')) return;
        if ((event.target as HTMLElement).closest('a, button, code.cv-path, input') || (window.getSelection()?.toString() ?? '') !== '') return;
        el.classList.toggle('whole');
      });
    });
  }

  /**
   * Saves a part of the conversation as a file: main finds or checks the bytes, asks where with the system's dialog,
   * and writes them there; the toast then offers Show in Finder. A cancelled dialog says nothing.
   */
  private save(inst: Instance, what: ChatSaveWhat): void {
    api.invoke('chat:save', { threadId: inst.threadId, what }).then(
      (saved) => {
        if (!saved) return;
        if (this.deps.saved) this.deps.saved(saved.name, saved.id);
        else this.deps.report(`Saved ${saved.name}`);
      },
      (error: unknown) => this.deps.report(error),
    );
  }

  /**
   * A picture with its Save button: in a holder of its own, the button at its top right, shown on hover and on
   * keyboard focus (without motion then); the picture's context menu offers it too. `what` returns null while there is
   * nothing to save (not drawn yet, or a web picture not shown yet): then neither offers it.
   */
  private keepPicture(inst: Instance, target: HTMLElement, what: () => (() => void) | null): HTMLElement {
    const press = h(
      'button',
      {
        class: 'iconbtn sm cv-pic-save',
        type: 'button',
        title: 'Save Image…',
        attrs: { 'aria-label': 'Save image…' },
        on: {
          click: (event) => {
            event.stopPropagation();
            what()?.();
          },
        },
      },
      icon('download', 12),
    );
    const holder = h('span', { class: 'cv-pic-keep' });
    if (target.parentNode) target.replaceWith(holder);
    holder.append(target, press);
    target.addEventListener('contextmenu', (event) => {
      const run = what();
      if (!run) return;
      event.preventDefault();
      this.menu(inst, target, [{ label: 'Save Image…', says: 'At its own size, in its own format', run }]);
    });
    return holder;
  }

  /** An answer's pictures, diagrams and tables, each with its Save button; a code block's is drawn with its tools. */
  private keepParts(inst: Instance, el: HTMLElement): void {
    for (const holder of el.querySelectorAll<HTMLElement>('.md-local-image')) {
      const src = holder.dataset['src'] ?? '';
      if (src === '' || holder.parentElement?.classList.contains('cv-pic-keep')) continue;
      const web = holder.classList.contains('md-web-image');
      // A web picture is offered once shown (the user pressed Show, so its address was fetched by then).
      const what: ChatSaveWhat = web ? { kind: 'web-picture', url: src } : { kind: 'picture', path: src };
      this.keepPicture(inst, holder, () => (holder.classList.contains('shown') ? () => this.save(inst, what) : null));
    }
    for (const figure of el.querySelectorAll<HTMLElement>('.md-diagram')) {
      const expand = figure.querySelector<HTMLElement>('.md-diagram-expand');
      if (!expand || figure.querySelector('.md-diagram-save')) continue;
      const offer = (anchor: HTMLElement): void => {
        const source = diagramSource(figure);
        if (!source) return;
        const vars = source.vars as Extract<ChatSaveWhat, { kind: 'diagram' }>['vars'];
        this.menu(inst, anchor, [
          { label: 'Save as SVG…', says: 'Sharp at any size', run: () => this.save(inst, { kind: 'diagram', format: 'svg', code: source.code, vars, dark: source.dark }) },
          { label: 'Save as PNG…', says: 'A picture, at twice its size', run: () => this.save(inst, { kind: 'diagram', format: 'png', code: source.code, vars, dark: source.dark }) },
        ]);
      };
      const press: HTMLButtonElement = h('button', { class: 'btn sm ghost md-diagram-save', type: 'button', title: 'Save the diagram as SVG or PNG', attrs: { 'aria-haspopup': 'menu' }, on: { click: () => offer(press) } }, 'Save…');
      expand.after(press);
      figure.querySelector<HTMLElement>('.md-diagram-picture')?.addEventListener('contextmenu', (event) => {
        if (!diagramSource(figure)) return;
        event.preventDefault();
        offer(press);
      });
    }
    for (const table of el.querySelectorAll<HTMLTableElement>('table')) {
      if (table.parentElement?.classList.contains('cv-table-keep')) continue;
      const rows = (): string[][] | null => {
        const out = [...table.rows].map((row) => [...row.cells].map((cell) => (cell.textContent ?? '').trim()));
        return out.length === 0 || out.length > SAVE_TABLE_ROWS || out.some((row) => row.length > SAVE_TABLE_COLS || row.some((cell) => cell.length > SAVE_TABLE_CELL)) ? null : out;
      };
      const keep = (): void => {
        const cells = rows();
        if (!cells) return this.deps.report('This table is too large to save');
        this.save(inst, { kind: 'table', rows: cells });
      };
      const press = h('button', { class: 'iconbtn sm cv-save-table', type: 'button', title: 'Save as CSV…', attrs: { 'aria-label': 'Save the table as CSV…' }, on: { click: keep } }, icon('download', 12));
      const holder = h('div', { class: 'cv-table-keep' });
      table.replaceWith(holder);
      holder.append(table, h('span', { class: 'cv-code-tools cv-table-tools', attrs: { role: 'group', 'aria-label': 'Table actions' } }, press));
      table.addEventListener('contextmenu', (event) => {
        if (window.getSelection()?.toString()) return;
        event.preventDefault();
        this.menu(inst, press, [{ label: 'Save as CSV…', says: 'Its rows, for a spreadsheet', run: keep }]);
      });
    }
  }

  /** A picture shown over the conversation; a press anywhere or Escape closes it, and focus returns to its thumbnail. */
  private showPicture(inst: Instance, src: string, from: HTMLElement, name = 'A picture you sent', save?: () => void): void {
    inst.el.querySelector('.cv-picview')?.remove();
    const close = (): void => {
      view.remove();
      from.focus({ preventScroll: true });
    };
    const shut = h('button', { class: 'iconbtn cv-picview-close', type: 'button', title: 'Close', attrs: { 'aria-label': 'Close the picture' } }, icon('x', 14));
    const view = h(
      'div',
      {
        class: 'cv-picview',
        attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': name },
        on: {
          click: close,
          // Escape stops here: the window would otherwise close what covers the page as well.
          keydown: (event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            close();
          },
        },
      },
      h('img', { class: 'cv-picview-img', attrs: { src, alt: name } }),
      save
        ? h(
            'button',
            {
              class: 'iconbtn cv-picview-save',
              type: 'button',
              title: 'Save Image…',
              attrs: { 'aria-label': 'Save image…' },
              on: {
                click: (event) => {
                  // A press here is not one on the backdrop (which closes the picture).
                  event.stopPropagation();
                  save();
                },
              },
            },
            icon('download', 14),
          )
        : null,
      shut,
    );
    inst.el.append(view);
    shut.focus({ preventScroll: true });
  }

  private drawTurn(inst: Instance, dom: TurnDom, turn: AgentTurn, blocks: Block[], thread: AgentThread, last: boolean, unseen: boolean): void {
    const running = turn.status === 'running';
    const wanted: HTMLElement[] = [];
    // (Orca's start of a bot it made is its own line, not the user's first message: the user's words after it are.)
    const firstUser = blocks.find((block) => block.kind === 'user' && block.entry.origin !== 'made');
    // A request stands in the turn, right under the line of the call it waits on: one place for one thing. A request
    // with no such call is asked above the field.
    const asked = this.asked(inst, thread)?.entry ?? null;
    // (A card a host's agent left stands under the line that says it.)
    const asks = (block: Block): boolean => asked !== null && ((block.kind === 'work' && block.tools.some((tool) => tool.id === asked)) || (block.kind === 'notice' && block.entry.id === asked));
    blocks.forEach((block, index) => {
      const key = block.kind === 'work' ? `w:${block.id}` : `${block.kind[0]}:${block.entry.id}`;
      // The last block of a running turn is where the agent is now (unless what it does now is not shown).
      const live = running && !unseen && index === blocks.length - 1;
      let sig: unknown[];
      if (block.kind === 'work') {
        const waiting = thread.requests.map((request) => request.entry).filter((id) => block.tools.some((tool) => tool.id === id));
        const inside = block.tools.flatMap((tool) => block.inside.get(tool.id) ?? []);
        sig = [live, inst.foldedWork.has(block.id), waiting.join(','), ...block.tools, ...block.tools.map((tool) => inst.openTools.has(tool.id)), ...inside];
      } else if (block.kind === 'thinking') sig = [block.entry, inst.openThoughts.has(block.entry.id), live];
      // A user message does not depend on whether its turn runs: it is redrawn only when it changes, so a paste opened in
      // it stays open, with focus on its button, when the turn ends.
      else if (block.kind === 'user') sig = [block.entry, block === firstUser, turn.before];
      else sig = [block.entry];
      const had = dom.blocks.get(key);
      if (had && same(had.sig, sig)) {
        wanted.push(had.el);
        if (asks(block)) wanted.push(inst.askEl);
        return;
      }
      let el: HTMLElement;
      if (block.kind === 'text' && had) {
        // Streaming text fills the same element, so its place on the page does not jump.
        el = had.el;
        this.fillSaid(inst, el, block.entry.text, block.entry.streaming);
      } else if (block.kind === 'user') el = this.slip(inst, block.entry, turn, block === firstUser, running);
      else if (block.kind === 'text') {
        el = h('div', { class: 'cv-said md-preview' });
        this.fillSaid(inst, el, block.entry.text, block.entry.streaming);
      } else if (block.kind === 'thinking') el = this.thought(inst, block.entry.id, block.entry.text, block.entry.streaming, block.entry.took);
      else if (block.kind === 'work') el = this.work(inst, block, thread, live);
      else if (block.entry.divider) el = h('p', { class: `cv-notice divider ${block.entry.level}`, attrs: { role: 'separator', 'aria-label': block.entry.text } }, h('span', { class: 'cv-divider-words' }, icon('stop', 11), h('span', {}, block.entry.text)));
      else el = h('p', { class: `cv-notice ${block.entry.level}` }, icon(block.entry.level === 'info' ? 'info' : 'alert', 13), h('span', {}, block.entry.text));
      el.dataset['key'] = key;
      dom.blocks.set(key, { el, sig });
      wanted.push(el);
      if (asks(block)) wanted.push(inst.askEl);
    });
    for (const key of [...dom.blocks.keys()]) if (!wanted.some((el) => el.dataset['key'] === key)) dom.blocks.delete(key);
    this.foldTurn(inst, dom, turn, blocks, running, wanted);
    this.quietInterim(wanted);
    // A turn that has only just begun (the agent has said nothing yet), or whose work is not shown: the footer says it works.
    const quiet = running && (unseen || !blocks.some((block) => block.kind !== 'user'));
    const filmed = this.films.get(inst.threadId)?.[turn.id] ?? 0;
    const footSig = JSON.stringify([turn.status, turn.error, turn.files, turn.endedAt, turn.usage, turn.cost, this.modelName(inst, turn.model), quiet, thread.statusText, last && thread.status, filmed, inst.filmTurn === turn.id, inst.changesOpen === turn.id]);
    if (footSig !== dom.footSig) {
      dom.footSig = footSig;
      this.fillFoot(inst, dom.foot, turn, thread, quiet);
    }
    wanted.push(dom.foot);
    order(dom.el, wanted);
  }

  /**
   * Words another agent said into this conversation: its lead's, after it started the task, or a teammate's.
   * A note under the sender's figure and name, on the agent's side, never as the user's message (Claude Code marks a
   * message from another session the same way). The line Mozel added for the agent (who said it) is the note's head.
   */
  private agentNote(entry: UserEntry): HTMLElement {
    const state = this.deps.store.state;
    const task = state.tasks.find((one) => one.threadId === entry.from);
    const name = task?.title ?? state.threads.find((one) => one.id === entry.from)?.title ?? 'Another agent';
    const { level } = task ? figureOf(task, state.tasks) : { level: 'lead' as const };
    const words = entry.origin === 'teammate' ? entry.text.replace(/^\[A message from “[^”]*”, another agent[^\]]*\]\n\n/, '') : entry.text.replace(/\n\n\(From the conversation “[^”]*”, whose agent started this task: these are its words, not the user’s\.\)$/, '');
    const long = words.split('\n').length > SLIP_LINES || words.length > 2400;
    const text = h('div', { class: `cv-note-text${long ? ' folded' : ''}` }, words);
    const note = h(
      'div',
      { class: `cv-note ${entry.origin === 'teammate' ? 'peer' : 'lead'}`, attrs: { role: 'note', 'aria-label': `${entry.origin === 'teammate' ? 'A teammate' : 'Its lead'}, “${name}”, said` } },
      h('div', { class: 'cv-note-head', dataset: { figs: 'still' } }, agentBall({ level, tone: task ? toneOf(state, task) : null, state: task ? ballState(taskStateIn(state, task).bead) : 'still', size: 16, key: task?.id ?? entry.from ?? '' }), h('b', {}, name), h('span', {}, entry.origin === 'teammate' ? 'told you' : 'said'), entry.origin === 'teammate' ? h('em', {}, 'teammate') : null),
      text,
    );
    if (long) {
      const more = h('button', { class: 'cv-more', type: 'button' }, 'Show all');
      more.addEventListener('click', () => {
        const folded = text.classList.toggle('folded');
        more.textContent = folded ? 'Show all' : 'Show less';
      });
      note.append(more);
    }
    return note;
  }

  /** A user message. The first of a turn is a point the conversation can be rewound to. */
  private slip(inst: Instance, entry: UserEntry, turn: AgentTurn, first: boolean, running: boolean): HTMLElement {
    // Sent by Mozel for the goal: a quiet line, not a user message (its text is in its title).
    if (entry.origin === 'goal') return h('div', { class: 'cv-goal-turn' }, icon('arrow', 12), h('span', {}, entry.text.startsWith('Work towards') ? 'Towards the goal' : 'On towards the goal'));
    // Resumed after Mozel closed in the middle of a turn: a quiet line, the text in its title.
    if (entry.origin === 'beat') return h('div', { class: 'cv-goal-turn' }, icon('history', 12), h('span', { class: 'cv-beat-said' }, `Came again: ${entry.text.split('\n')[0] ?? ''}`));
    if (entry.origin === 'resume') return h('div', { class: 'cv-goal-turn' }, icon('reload', 12), h('span', {}, 'Going on after Mozel closed'));
    // Orca started a bot it had just made (its first-run setup): one quiet centred line, not a user bubble.
    if (entry.origin === 'made') return h('div', { class: 'cv-goal-turn cv-made-turn', title: entry.text }, h('span', {}, h('b', {}, 'Made in Orca'), ' · its first-run setup began'));
    // A compaction requested from the meter or the menu: a quiet line; the agent's notice follows.
    if (entry.origin === 'compact') return h('div', { class: 'cv-goal-turn cv-compact-turn' }, icon('minus', 12), h('span', {}, 'Making the conversation shorter'));
    // Mozel asked this agent for a second opinion on the conversation it was handed: a quiet line, the text in its title.
    if (entry.origin === 'review') return h('div', { class: 'cv-goal-turn' }, icon('columns', 12), h('span', {}, 'Asked for a second opinion, changing nothing'));
    // Mozel reports what the tasks this agent started did: a quiet line that names them (the text is in its title).
    if (entry.origin === 'report') {
      const names = [...entry.text.matchAll(/^The task “([^”]+)”/gm)].map((match) => `“${match[1]}”`);
      return h('div', { class: 'cv-goal-turn cv-report-turn' }, icon('list', 12), h('span', {}, names.length === 1 ? `What ${names[0]} did, told` : `What ${names.length} tasks it started did, told`));
    }
    // Background work of its program ended (a helper, a background command) and the program told its agent: a quiet
    // line where that was taken in, at the head of a turn the program began by itself or inside the running one.
    if (entry.origin === 'behind') {
      const { label, kind } = behindLabel(entry.text);
      return h('div', { class: 'cv-goal-turn cv-ended-turn' }, icon(kind === 'command' ? 'terminal' : 'spark', 12), h('span', {}, label));
    }
    // Another agent's words: a note, not a user message.
    if ((entry.origin === 'parent' || entry.origin === 'teammate') && entry.from) return this.agentNote(entry);
    // Text pasted beside the field is shown as it stood there, a chip each, under the text (`pastesOf`); the text is
    // folded by its own length, never by a paste's.
    // What a page or a board handed the field stands as the same chips (`clipsOf`), after the pastes.
    const shown = clipsOf(entry.text);
    const clips = shown.clips;
    const { words, pastes } = pastesOf(shown.words);
    const lines = words.split('\n');
    const long = lines.length > SLIP_LINES || words.length > 2400;
    const text = h('div', { class: `cv-you-text${long ? ' folded' : ''}` }, ...this.skillChips(inst, words));
    const el = h('div', { class: 'cv-you' }, words === '' && (pastes.length > 0 || clips.length > 0 || entry.images.length > 0) ? null : text);
    if (pastes.length > 0) el.append(this.slipPastes(inst, entry.id, pastes));
    if (clips.length > 0) el.append(this.slipClips(inst, entry.id, clips));
    if (long) {
      const more = h('button', { class: 'cv-more', type: 'button' }, 'Show all');
      more.addEventListener('click', () => {
        const folded = text.classList.toggle('folded');
        more.textContent = folded ? 'Show all' : 'Show less';
      });
      el.append(more);
    }
    if (entry.images.length > 0) {
      const pics = h('div', { class: 'cv-you-pics' });
      for (const name of entry.images) {
        const img = h('img', { attrs: { alt: 'A picture you sent' } });
        // Pressed, it opens over the conversation at its natural size (up to the conversation's size).
        const keep = (): void => this.save(inst, { kind: 'attachment', name });
        const open: HTMLButtonElement = h('button', { class: 'cv-you-pic', type: 'button', title: 'Show the picture', on: { click: () => img.src && this.showPicture(inst, img.src, open, undefined, keep) } }, img);
        void api
          .invoke('agent:image', { threadId: inst.threadId, name })
          .then((image) => {
            if (image) img.src = `data:${image.mediaType};base64,${image.data}`;
          })
          .catch(() => undefined);
        pics.append(this.keepPicture(inst, open, () => (img.src ? keep : null)));
      }
      el.append(pics);
    }
    const tools = h('div', { class: 'cv-tools' });
    tools.append(h('button', { class: 'iconbtn sm', type: 'button', title: 'Copy', on: { click: () => void navigator.clipboard.writeText(entry.text) } }, icon('copy', 12)));
    // A link that opens this text as a draft in Mozel (with this conversation's agent and model): to share, or for a review.
    tools.append(
      h(
        'button',
        {
          class: 'iconbtn sm',
          type: 'button',
          title: 'Copy as a prompt link: it opens these words as a draft, and runs nothing',
          on: { click: () => void navigator.clipboard.writeText(promptLink({ prompt: entry.text, agent: inst.loaded?.thread.driver ?? null, model: inst.loaded?.thread.model ?? null })) },
        },
        icon('external', 12),
      ),
    );
    if (first) {
      // "Edit from here", as in T3 Code: the message comes back into the field and what followed it is removed; the
      // files too where asked; or a fork from here. A thread T3 Code holds is rewound only in T3 Code (its checkpoint list
      // is not mirrored here, and a rollback to the wrong checkpoint would lose turns).
      const held = isT3Thread(inst.threadId);
      // A chat Orca holds is rewound only in Orca, as a T3 thread is in T3 Code (Orca's own rewind is not built here).
      const orca = hostOfConversation(inst.threadId)?.hostId === 'orca';
      const back = h('button', { class: 'iconbtn sm cv-rewind', type: 'button', title: 'Edit from here', attrs: { 'aria-label': 'Edit from here' } }, icon('pencil', 12));
      back.addEventListener('click', () => {
        // Every agent can be rewound: one that cannot rewind its own memory begins a new session from here, with what is left.
        const own = inst.loaded?.view.capabilities.rewind === true;
        this.menu(inst, back, [
          ...(held
            ? [{ label: 'Edit from here', says: 'Going back to a checkpoint is T3 Code’s: open it there', run: () => void api.invoke('t3:open').catch((error: unknown) => this.deps.report(error)) }]
            : orca
              ? [{ label: 'Edit from here', says: 'Going back is Orca’s: open it there', run: () => void api.invoke('hosts:open', { hostId: 'orca' }).catch((error: unknown) => this.deps.report(error)) }]
              : [
                  { label: 'Edit from here', says: own ? 'This message comes back into the field; everything after it goes; the files stay as they are' : 'This message comes back into the field; everything after it goes; the agent begins anew with what was said before', run: () => void this.rewind(inst, turn.id, false) },
                  ...(turn.before ? [{ label: 'Edit from here, files put back', says: 'The folder goes back to how it stood before this message', run: () => void this.rewind(inst, turn.id, true) }] : []),
                ]),
          // Every agent can be forked: one that cannot fork itself is handed the earlier conversation (main/agent/engine.ts
          // `fork`); a T3 thread uses T3 Code's fork, an Orca chat Orca's own where Orca can branch its agent.
          ...(orca && inst.loaded?.view.capabilities.fork !== true
            ? []
            : [{ label: 'Fork from here', says: 'A new conversation that knows what was said before this message; this one stays as it is', run: () => void api.invoke('agent:fork', { threadId: inst.threadId, turnId: turn.id }).catch((error: unknown) => this.deps.report(error)) }]),
        ]);
      });
      tools.append(back);
    }
    void running;
    // Above the message: the sender where it was not the user here (T3 Code's heading), and that it steered a running
    // turn (T3 Code's mark; a message that is not its turn's first went into the turn). Then the bubble at the right,
    // with its actions at its left.
    const steer = entry.steer === true || !first;
    const head = entry.sender ? h('p', { class: 'cv-you-head', dataset: { sender: entry.sender } }, SENDER_WORDS[entry.sender]) : null;
    const mark = steer ? h('p', { class: 'cv-you-steer', title: entry.steer === true ? 'Steered the active turn' : 'Sent while it worked: it went into the turn' }, icon('undo', 11), h('span', {}, 'Steer')) : null;
    return h('div', { class: `cv-you-row${first ? '' : ' mid'}${entry.sender ? ` from-${entry.sender}` : ''}` }, head, mark, h('div', { class: 'cv-you-line' }, el, tools));
  }

  /** The pastes of a sent message: a chip each, whose press opens the pasted text in a box of its own under it. */
  private slipPastes(inst: Instance, entryId: string, pastes: readonly string[]): HTMLElement {
    const row = h('div', { class: 'cv-you-pastes' });
    const restores: Array<() => void> = [];
    pastes.forEach((paste, index) => {
      const key = `${entryId}:${index}`;
      const peek = pastePeek(paste, {
        open: inst.openPastes.has(key),
        scroll: inst.pasteScrolls.get(key) ?? 0,
        wordsClass: 'cv-you-paste',
        lead: icon(paste.startsWith('$ ') ? 'terminal' : 'clipboard', 12),
        keepKeyboard: false,
        toggled: (open) => void (open ? inst.openPastes.add(key) : inst.openPastes.delete(key)),
        scrolled: (top) => void inst.pasteScrolls.set(key, top),
      });
      row.append(peek.words, peek.box);
      restores.push(peek.restore);
    });
    requestAnimationFrame(() => restores.forEach((restore) => restore()));
    return row;
  }

  /**
   * The chips of a sent message (what a page, a board or a terminal handed the field): each says what and from where;
   * its press opens what it held in a box under it, scrolled into view; a second press closes it.
   */
  private slipClips(inst: Instance, entryId: string, clips: readonly ContextClip[]): HTMLElement {
    const row = h('div', { class: 'cv-you-clips' });
    const restores: Array<() => void> = [];
    clips.forEach((clip, index) => {
      const key = `${entryId}:c${index}`;
      const peek = pastePeek(clip.text, {
        open: inst.openPastes.has(key),
        scroll: inst.pasteScrolls.get(key) ?? 0,
        label: clip.label,
        region: `What it holds: ${clip.label}`,
        wordsClass: 'cv-you-paste cv-clip',
        lead: icon(CLIP_ICON[clip.kind], 12),
        keepKeyboard: false,
        toggled: (open) => void (open ? inst.openPastes.add(key) : inst.openPastes.delete(key)),
        scrolled: (top) => void inst.pasteScrolls.set(key, top),
      });
      peek.words.dataset['clip'] = clip.kind;
      row.append(peek.words, peek.box);
      restores.push(peek.restore);
    });
    requestAnimationFrame(() => restores.forEach((restore) => restore()));
    return row;
  }

  /**
   * A skill named at the start of a message of a T3 thread (`$name`, as T3 Code's composer sends it) or of an Orca
   * chat (its `skills`): a chip with the name, as T3 Code shows it; the rest as text.
   */
  private skillChips(inst: Instance, text: string): Array<Node | string> {
    const match = isT3Thread(inst.threadId) || hostOfConversation(inst.threadId)?.hostId === 'orca' ? /^\$([A-Za-z0-9][\w:-]*)(?=\s|$)/.exec(text) : null;
    if (!match) return [text];
    return [h('span', { class: 'cv-skill', title: `Skill ${match[1]}` }, icon('cube', 11), h('span', {}, match[1])), text.slice(match[0].length)];
  }

  private async rewind(inst: Instance, turnId: string, files: boolean): Promise<void> {
    try {
      const result = await api.invoke('agent:rewind', { threadId: inst.threadId, turnId, files });
      if (!result.ok) {
        if (result.message) this.deps.report(result.message);
        return;
      }
      if (result.message) this.deps.report(result.message);
      // The message comes back into the field to be rewritten; the draft that was there stays, above it.
      if (result.text !== '') {
        const draft = inst.input.value.trim() === '' ? '' : `${inst.input.value.replace(/\s+$/, '')}\n\n`;
        inst.input.value = `${draft}${result.text}`;
        this.typed(inst);
      }
      inst.input.focus({ preventScroll: true });
    } catch (error) {
      this.deps.report(error);
    }
  }

  /**
   * What the agent said, as Markdown. A file it names can be opened; a picture on this machine is drawn (read by
   * main), one on the web waits for a press on a button that names its host.
   */
  private fillSaid(inst: Instance, el: HTMLElement, text: string, streaming: boolean): void {
    clear(el);
    // A link to a file on this machine (a path, `~/…` or a `file:` address, in a link or bare) opens like a path the
    // answer names: a page the agent made in a tab without network, under its project's tray; another kind of file in
    // the Mac's app for it.
    const openLocal = (href: string): void => {
      const named = localPathOf(href) ?? href;
      if (SHOWN_IN_MOZEL.test(named)) return this.openPage(inst, named);
      api.invoke('agent:open-file', { threadId: inst.threadId, path: named }).catch((error: unknown) => this.deps.report(error));
    };
    el.append(
      renderMarkdown(text, {
        onLink: (href) => (href.startsWith(FRAME_SCHEME) ? this.openFrame(inst, frameOf(href).id) : namesLocalFile(href) ? openLocal(href) : this.deps.openLink(href)),
        images: 'ask',
        local: (href: string) => (href.startsWith(FRAME_SCHEME) ? FRAME_ID.test(frameOf(href).id) : namesLocalFile(href)),
        // A Mermaid diagram is rendered separately and shown as a picture, once the answer is whole (half a diagram fails).
        ...(streaming ? {} : { diagram: (lang: string, code: string) => (lang.toLowerCase() === 'mermaid' ? diagramFigure(code) : null) }),
        // Mathematics rendered as formulas once the answer is whole; while it streams, as text.
        ...(streaming ? {} : { math: drawMath }),
        // A picture in the answer, kept at a reading size, is shown whole when pressed.
        openImage: (src, from) => this.showPicture(inst, src, from, 'A picture in the answer', from.dataset['src'] ? () => this.save(inst, { kind: 'picture', path: from.dataset['src']! }) : undefined),
        // A picture on this machine is drawn (read by main, cached for redraws): from the folder, or named by its full path.
        localImage: (src) => {
          const had = inst.pictures.get(src);
          if (had !== undefined) return Promise.resolve(had);
          return api.invoke('agent:picture', { threadId: inst.threadId, path: src }).then(({ data }) => {
            inst.pictures.set(src, data);
            return data;
          });
        },
      }),
    );
    el.classList.toggle('streaming', streaming);
    // While text is still streaming, the working mark at its end: the "Working" twinkle, timed on the page's clock so
    // the redraw at every word continues where the last mark was.
    if (streaming) streamMarkPlace(el).append(twinkle(5, 'cv-said-mark'));
    if (!streaming) this.embedFrames(inst, el);
    if (!streaming) this.keepParts(inst, el);
    // A full path written as plain text becomes a path as if written as code, so it can be pressed: an absolute or home
    // path that ends in a file extension.
    if (!streaming) wrapPlainPaths(el);
    for (const code of el.querySelectorAll<HTMLElement>('code')) {
      if (code.parentElement?.tagName === 'PRE') continue;
      const written = (code.textContent ?? '').trim();
      // A `file:` address written as code names its path.
      const named = /^file:\/\//i.test(written) ? (localPathOf(written) ?? written) : written;
      if (!CODE_PATH.test(named)) continue;
      // A file link as in T3 Code: the file's icon and short name, the full path on hover; a right click offers the full
      // path, the relative one, and opening a page in Mozel's browser.
      code.classList.add('cv-path');
      // What Mozel shows in a tab itself: pages, Markdown, PDF, pictures, video, audio, text and data.
      const isPage = SHOWN_IN_MOZEL.test(named.replace(/:\d+(?::\d+)?$/, ''));
      const [, file = named, line] = /^(.*?)(?::(\d+)(?::\d+)?)?$/.exec(named) ?? [];
      const cwd = inst.loaded?.thread.cwd ?? '';
      const full = file.startsWith('/') || file.startsWith('~/') ? file : `${cwd.replace(/\/$/, '')}/${file.replace(/^\.\//, '')}`;
      const relative = cwd !== '' && file.startsWith(`${cwd.replace(/\/$/, '')}/`) ? file.slice(cwd.replace(/\/$/, '').length + 1) : file;
      const short = `${file.split('/').filter(Boolean).pop() ?? file}${line ? `:${line}` : ''}`;
      code.replaceChildren(icon('file', 11), h('span', { class: 'cv-path-name' }, short));
      code.title = `${named}${isPage ? ' · opens in Mozel, with no network (Option: in the app your Mac has for it)' : ' · opens in the app your Mac has for it'}`;
      code.setAttribute('role', 'link');
      code.setAttribute('aria-label', named);
      code.tabIndex = 0;
      const open = (event?: MouseEvent | KeyboardEvent): void => {
        if (isPage && !event?.altKey) return this.openPage(inst, file);
        api.invoke('agent:open-file', { threadId: inst.threadId, path: file, ...(line ? { line: Number(line) } : {}) }).catch((error: unknown) => this.deps.report(error));
      };
      code.addEventListener('click', (event) => open(event));
      code.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') open(event);
      });
      code.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        this.menu(inst, code, [
          { label: 'Full path', says: full, run: () => void navigator.clipboard.writeText(full) },
          { label: 'Relative path', says: relative, run: () => void navigator.clipboard.writeText(relative) },
          ...(isPage ? [{ label: 'Open in Mozel’s browser', says: 'As a page, with no network', run: () => this.openPage(inst, file) }] : []),
        ]);
      });
    }
    // A code block's tools, as in T3 Code: Copy code; for a shell block Run in terminal, which runs the command on that
    // press, in the conversation's folder, in a terminal of the user's beside the conversation (docs/SECURITY.md,
    // Terminal and editor); and Wrap lines.
    for (const pre of el.querySelectorAll<HTMLElement>('pre')) {
      // A drawing for the board (shared/board-ai.ts): folded into a line, with the operations under it on a press.
      if ((pre.dataset['lang'] ?? '').toLowerCase() === BOARD_OPS_LANG && this.pages.get(inst.itemId)?.board) {
        pre.replaceWith(h('details', { class: 'cv-board-ops' }, h('summary', {}, icon('board', 12), h('span', {}, 'A drawing for the board')), pre.cloneNode(true) as HTMLElement));
        continue;
      }
      const code = (): string => pre.querySelector('code')?.textContent ?? '';
      const copy = h('button', { class: 'iconbtn sm cv-copy', type: 'button', title: 'Copy code', attrs: { 'aria-label': 'Copy code' }, on: { click: () => void navigator.clipboard.writeText(code()) } }, icon('copy', 12));
      // Its buttons sit in one holder at its top right, positioned through the block (a shared button class sets its own
      // position). Save code… writes a file named with the language's extension (a shell block is never made executable).
      const lang = pre.dataset['lang'] ?? '';
      const keep = h(
        'button',
        {
          class: 'iconbtn sm cv-save-code',
          type: 'button',
          title: 'Save code…',
          attrs: { 'aria-label': 'Save code…' },
          on: {
            click: () => {
              const text = code();
              if (text === '') return this.deps.report('This block holds nothing to save');
              if (text.length > SAVE_TEXT_MAX) return this.deps.report('This block is too large to save');
              this.save(inst, { kind: 'code', lang: FENCE_LANG.test(lang) ? lang : '', text });
            },
          },
        },
        icon('download', 12),
      );
      const tools = h('span', { class: 'cv-code-tools', attrs: { role: 'group', 'aria-label': 'Code block actions' } }, copy, keep);
      pre.append(tools);
      if (SHELL_LANGS.has((pre.dataset['lang'] ?? '').toLowerCase())) {
        const typed = (): string => commandOf(code(), pre.dataset['lang'] ?? '');
        tools.append(
          h(
            'button',
            {
              class: 'iconbtn sm cv-to-terminal',
              type: 'button',
              title: 'Run in terminal',
              attrs: { 'aria-label': 'Run in terminal' },
              on: { click: () => void api.invoke('agent:paste-to-terminal', { threadId: inst.threadId, text: typed(), run: true }).catch((error: unknown) => this.deps.report(error)) },
            },
            icon('terminal', 12),
          ),
        );
      }
      const wrap: HTMLButtonElement = h('button', { class: 'iconbtn sm cv-wrap', type: 'button', title: 'Wrap lines', attrs: { 'aria-label': 'Wrap lines', 'aria-pressed': 'false' } }, icon('rows', 12));
      wrap.addEventListener('click', () => {
        const on = pre.classList.toggle('wrapped');
        wrap.setAttribute('aria-pressed', String(on));
        wrap.title = on ? 'Disable line wrap' : 'Wrap lines';
        wrap.setAttribute('aria-label', wrap.title);
      });
      tools.append(wrap);
    }
  }

  private thought(inst: Instance, id: string, text: string, streaming: boolean, took?: number): HTMLElement {
    const open = inst.openThoughts.has(id);
    const lines = text.trim().split('\n').filter(Boolean);
    // While it thinks, its current line; afterwards the first line, as a heading of what it thought about.
    const line = (streaming ? lines.at(-1) : lines[0]) ?? '';
    const head = h(
      'button',
      {
        class: 'cv-thought-line',
        type: 'button',
        attrs: { 'aria-expanded': String(open) },
        on: {
          click: () => {
            if (open) inst.openThoughts.delete(id);
            else inst.openThoughts.add(id);
            inst.following = false;
            this.schedule(inst);
          },
        },
      },
      icon('chevron', 11),
      // Once ended, it shows how long it lasted (a second or more), like the turn's footer.
      h('span', { class: 'cv-thought-word' }, streaming ? 'Thinking' : took !== undefined && took >= 1000 ? `Thought for ${fmtDuration(took)}` : 'Thought'),
      open ? null : h('span', { class: 'cv-thought-peek' }, line.replace(/[*_`#]/g, '')),
    );
    const el = h('div', { class: `cv-thought${open ? ' open' : ''}${streaming ? ' streaming' : ''}` }, head);
    if (open) el.append(h('div', { class: 'cv-thought-text' }, text.trim()));
    return el;
  }

  /**
   * A run of calls, as T3 Code shows one: a heading "Worked for Ns" ("Working for Ns" while it runs, ticking) over one
   * row per call with its kind's icon and short name, readable without opening anything; the heading folds the rows
   * away and back; a row opens into what the call did.
   */
  private work(inst: Instance, block: Extract<Block, { kind: 'work' }>, thread: AgentThread, live: boolean): HTMLElement {
    const open = !inst.foldedWork.has(block.id);
    const asked = new Set(thread.requests.map((request) => request.entry));
    const tools = block.tools;
    const waits = tools.find((tool) => asked.has(tool.id));
    let added = 0;
    let removed = 0;
    for (const tool of tools) {
      const n = countDiff(tool.diff);
      added += n.added;
      removed += n.removed;
    }
    // A waiting call is shown once, by its card under its row: the heading summarises the rest of the run, and the
    // block is not shown when there is no rest.
    const others = waits ? tools.filter((tool) => tool !== waits) : tools;
    const words = waits ? (others.length > 0 ? summarizeWork(others) : '') : summarizeWork(tools);
    const began = tools[0]?.startedAt ?? 0;
    const ended = live ? null : tools.reduce<number | null>((last, tool) => (tool.endedAt !== null && (last === null || tool.endedAt > last) ? tool.endedAt : last), null);
    const took = ended !== null && ended - began >= 1000 ? fmtDuration(ended - began) : null;
    const time = h('span', { class: 'cv-work-time', dataset: live ? { began: String(began) } : {} }, live ? `Working for ${fmtDuration(Math.max(0, Date.now() - began))}` : took ? `Worked for ${took}` : 'Worked');
    const head = h(
      'button',
      {
        class: 'cv-work-line',
        type: 'button',
        attrs: { 'aria-expanded': String(open) },
        on: {
          click: () => {
            if (open) inst.foldedWork.add(block.id);
            else inst.foldedWork.delete(block.id);
            inst.following = false;
            this.schedule(inst);
          },
        },
      },
      live ? mark('works', 'Under way') : null,
      time,
      words ? h('span', { class: 'cv-work-words' }, words) : null,
      added + removed > 0 ? h('span', { class: 'cv-delta' }, h('span', { class: 'add' }, `+${added}`), h('span', { class: 'del' }, `−${removed}`)) : null,
      icon('chevron', 11),
    );
    const el = h('div', { class: `cv-work${open ? ' open' : ''}${live ? ' live' : ''}${waits && others.length === 0 ? ' only-asks' : ''}` }, head);
    if (open) {
      const rows = h('div', { class: 'cv-work-rows' });
      // Each receipt stands under its own call.
      for (const tool of tools) {
        rows.append(this.call(inst, tool, asked.has(tool.id), block.inside.get(tool.id) ?? []));
        if (tool.leave) rows.append(this.leaveLine(inst, tool.leave));
      }
      el.append(rows);
    } else {
      // Folded: the receipts of calls allowed beyond once, under the heading, where the card that asked stood.
      for (const tool of tools) if (tool.leave) el.append(this.leaveLine(inst, tool.leave));
    }
    if (live) this.tickWork();
    return el;
  }

  /** The headings of running runs show the elapsed time, once a second, without a redraw (T3 Code's WorkingTimer). */
  private tickWork(): void {
    if (this.workTimer !== 0) return;
    this.workTimer = window.setInterval(() => {
      const live = document.querySelectorAll<HTMLElement>('.cv-work.live .cv-work-time[data-began], .cv-turn-fold.live .cv-work-time[data-began]');
      if (live.length === 0) {
        window.clearInterval(this.workTimer);
        this.workTimer = 0;
        return;
      }
      for (const time of live) time.textContent = `Working for ${fmtDuration(Math.max(0, Date.now() - Number(time.dataset['began'])))}`;
    }, 1000);
  }

  /** A command's output with its addresses as links: a server it started is one press away, as a tab. */
  private linked(text: string): Array<Node | string> {
    const out: Array<Node | string> = [];
    let last = 0;
    for (const match of text.matchAll(/https?:\/\/[^\s<>"'`)\]]+/g)) {
      const at = match.index ?? 0;
      const href = match[0].replace(/[.,;:!?]+$/, '');
      if (at > last) out.push(text.slice(last, at));
      out.push(h('a', { attrs: { href: '#' }, title: `Open ${href} in a tab`, on: { click: (event) => (event.preventDefault(), this.deps.openLink(href)) } }, href));
      last = at + href.length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }

  /** One call: what it was, and (opened) its result. */
  private call(inst: Instance, tool: ToolEntry, waiting: boolean, inside: Entry[]): HTMLElement {
    // A question's output is the user's choice: it stands on the row after the question (as in T3 Code), not in the body.
    const answer = tool.tool === 'question' ? tool.output : '';
    // A command is described by what it does ("Search for “foo” in src"); the command itself is in the opened row.
    const said = tool.tool === 'command' ? commandWords(tool.detail || tool.title) : '';
    const has = (tool.output !== '' && answer === '') || tool.diff !== '' || inside.length > 0 || (tool.detail !== '' && (tool.detail !== tool.title || said !== ''));
    const open = inst.openTools.has(tool.id);
    // How it ended: not allowed, failed (with a command's exit code), or how long it took.
    const ending = tool.status === 'denied' ? 'not allowed' : tool.status === 'failed' ? (tool.exitCode !== null && tool.exitCode !== 0 ? `exit ${tool.exitCode}` : 'failed') : tool.endedAt !== null && tool.endedAt - tool.startedAt >= 1000 ? fmtDuration(tool.endedAt - tool.startedAt) : '';
    const delta = countDiff(tool.diff);
    const head = h(
      'button',
      {
        class: 'cv-call-line',
        type: 'button',
        disabled: !has,
        attrs: { 'aria-expanded': String(open) },
        on: {
          click: () => {
            if (open) inst.openTools.delete(tool.id);
            else inst.openTools.add(tool.id);
            inst.following = false;
            this.schedule(inst);
          },
        },
      },
      tool.status === 'running' && !waiting ? mark('works', 'Under way') : icon(GLYPH[tool.tool], 12),
      h('span', { class: `cv-call-title${tool.tool === 'command' && said === '' ? ' mono' : ''}`, ...(said !== '' ? { dataset: { detail: tool.detail || tool.title } } : {}) }, said || tool.title || tool.name),
      answer !== '' ? h('span', { class: 'cv-call-answer', title: `You chose: ${answer}` }, answer) : null,
      delta.added + delta.removed > 0 ? h('span', { class: 'cv-delta' }, h('span', { class: 'add' }, `+${delta.added}`), h('span', { class: 'del' }, `−${delta.removed}`)) : null,
      // T3 Code's words for a call that waits on the user.
      waiting ? h('span', { class: 'cv-call-end waits' }, tool.tool === 'question' ? 'Input requested' : 'Waiting for approval') : null,
      ending ? h('span', { class: `cv-call-end${tool.status === 'failed' || tool.status === 'denied' ? ' bad' : ''}` }, ending) : null,
      has ? icon('chevron', 11) : null,
    );
    const el = h('div', { class: `cv-call ${tool.status}${open ? ' open' : ''}`, dataset: { call: tool.id } }, head);
    if (!open) return el;
    const body = h('div', { class: 'cv-call-body' });
    if (tool.tool === 'plan' && tool.detail !== '') {
      const plan = h('div', { class: 'cv-said md-preview cv-plan-text' });
      this.fillSaid(inst, plan, tool.detail, false);
      const entryId = tool.id;
      body.append(plan, h('button', { class: 'btn sm ghost cv-open cv-save-plan', type: 'button', on: { click: () => this.save(inst, { kind: 'entry', part: 'plan', entryId }) } }, icon('download', 12), 'Save plan…'));
    } else if (tool.detail !== '' && (tool.detail !== tool.title || said !== '')) {
      const detail = tool.path ? tool.detail.replace(tool.path, within(tool.path, inst.loaded?.thread.cwd ?? '')) : tool.detail;
      // A file's location on one line; a command or a search in full.
      if (detail !== tool.title || said !== '') body.append(tool.path ? h('p', { class: 'cv-call-where' }, h('bdi', {}, detail)) : h('pre', { class: 'cv-out detail' }, detail));
    }
    if (tool.diff !== '') body.append(diffView(tool.diff));
    const opens = tool.path
      ? h('button', { class: 'btn sm ghost cv-open', type: 'button', on: { click: () => void api.invoke('agent:open-file', { threadId: inst.threadId, path: tool.path! }).catch((error: unknown) => this.deps.report(error)) } }, icon('code', 12), 'Open the file')
      : null;
    // The change saved as a patch file, read by main from the call itself; beside it, Open the file.
    const entryId = tool.id;
    const patch = tool.diff !== '' ? h('button', { class: 'btn sm ghost cv-save-patch', type: 'button', on: { click: () => this.save(inst, { kind: 'entry', part: 'diff', entryId }) } }, icon('download', 12), 'Save patch…') : null;
    if (opens || patch) body.append(h('div', { class: 'cv-call-acts' }, opens, patch));
    // A sub-agent's own words and calls, under the call that started it.
    for (const entry of inside) {
      if (entry.kind === 'text') {
        const said = h('div', { class: 'cv-said md-preview cv-inner' });
        this.fillSaid(inst, said, entry.text, entry.streaming);
        body.append(said);
      } else if (entry.kind === 'tool') body.append(h('div', { class: 'cv-call inner' }, h('div', { class: 'cv-call-line' }, entry.status === 'running' ? mark('works', 'Under way') : icon(GLYPH[entry.tool], 12), h('span', { class: 'cv-call-title', title: entry.tool === 'command' ? entry.detail || entry.title : '' }, (entry.tool === 'command' ? commandWords(entry.detail || entry.title) : '') || entry.title || entry.name))));
    }
    // An applied edit is shown by its diff; one that was not, by the reason.
    // A command that prints secrets by nature: a line says its output was not kept, as text, not as output.
    if (tool.output === SECRET_OUTPUT_WITHHELD) body.append(h('p', { class: 'cv-out-withheld' }, icon('lock', 12), h('span', {}, SECRET_OUTPUT_WITHHELD)));
    else if (tool.output !== '' && answer === '' && (tool.tool !== 'edit' || tool.status !== 'done')) body.append(h('pre', { class: `cv-out${tool.status === 'failed' || tool.status === 'denied' ? ' bad' : ''}` }, ...this.linked(tool.output)));
    el.append(body);
    return el;
  }

  /** Under a turn: while it has said nothing yet, that it works; once ended, what it changed and what it cost. */
  private fillFoot(inst: Instance, foot: HTMLElement, turn: AgentTurn, thread: AgentThread, quiet: boolean): void {
    clear(foot);
    foot.className = `cv-foot ${turn.status}`;
    if (turn.status === 'running') {
      foot.hidden = !quiet;
      // While a request waits on the user (an approval or a question above the field, with no call of its own in the
      // turn: Orca's), the turn shows that it waits, not that it works.
      const waits = thread.status === 'waiting' && thread.turns.at(-1)?.id === turn.id;
      if (quiet && waits) foot.append(mark('waits'), h('span', { class: 'cv-foot-word' }, 'Waits for you'));
      else if (quiet) foot.append(mark('works'), h('span', { class: 'cv-foot-word' }, thread.statusText || (thread.status === 'starting' ? 'Starting' : 'Working')));
      return;
    }
    foot.hidden = false;
    // The run ended but the host still runs what it left (a sub-agent, a background command it waits on): the
    // conversation is at work, shown under its last turn in the host's words (otherwise it looks at rest).
    if (thread.turns.at(-1)?.id === turn.id && thread.status === 'working') foot.append(h('div', { class: 'cv-foot-held', attrs: { role: 'status' } }, mark('works'), h('span', { class: 'cv-foot-word' }, thread.statusText || 'Working')));
    if (turn.status === 'failed') {
      foot.append(h('p', { class: 'cv-notice error' }, icon('alert', 13), h('span', {}, turn.error || 'The turn failed.')));
      const first = thread.entries.find((entry) => entry.turn === turn.id && entry.kind === 'user');
      if (first?.kind === 'user') foot.append(h('button', { class: 'btn sm', type: 'button', on: { click: () => void api.invoke('agent:send', { threadId: inst.threadId, text: first.text }).catch((error: unknown) => this.deps.report(error)) } }, icon('reload', 12), 'Send again'));
    }
    const line = h('div', { class: 'cv-foot-line' });
    // Cut off because Mozel closed, not stopped by the user: said so, and the last such turn can be resumed.
    if (turn.status === 'interrupted' && turn.closed) {
      line.append(mark('failed', 'Cut off when Mozel closed'), h('span', { class: 'cv-foot-word' }, 'Cut off when Mozel closed'));
      const last = thread.turns.at(-1)?.id === turn.id && thread.status === 'idle' && thread.queue.length === 0;
      if (last) line.append(h('button', { class: 'btn sm', type: 'button', title: 'The agent is told that Mozel closed while it worked, checks what was done, and goes on', on: { click: () => void api.invoke('agent:go-on', { threadId: inst.threadId }).catch((error: unknown) => this.deps.report(error)) } }, 'Go On'));
    } else if (turn.status === 'interrupted' && !thread.entries.some((entry) => entry.kind === 'notice' && entry.turn === turn.id && entry.divider)) {
      foot.append(h('p', { class: 'cv-notice divider info', attrs: { role: 'separator', 'aria-label': 'Run interrupted · Stopped by user' } }, h('span', { class: 'cv-divider-words' }, icon('stop', 11), h('span', {}, 'Run interrupted · Stopped by user'))));
    }
    if (turn.files !== null && turn.files > 0) {
      // T3 Code's "Changes +N −N": a press unfolds the changed files as a tree under the turn, each with Open diff; the
      // counts are the turn's own edits.
      let added = 0;
      let removed = 0;
      for (const entry of thread.entries) {
        if (entry.kind !== 'tool' || entry.turn !== turn.id || entry.diff === '') continue;
        const n = countDiff(entry.diff);
        added += n.added;
        removed += n.removed;
      }
      const open = inst.changesOpen === turn.id;
      line.append(
        h(
          'button',
          {
            class: 'cv-files',
            type: 'button',
            title: 'What this turn changed',
            attrs: { 'aria-expanded': String(open) },
            on: {
              click: () => {
                inst.changesOpen = open ? null : turn.id;
                inst.following = false;
                this.draw(inst);
              },
            },
          },
          mark('review'),
          added + removed > 0 ? h('span', {}, 'Changes ', h('span', { class: 'cv-delta' }, h('span', { class: 'add' }, `+${added}`), h('span', { class: 'del' }, `−${removed}`))) : plural(turn.files, 'file'),
        ),
      );
    }
    // What it did in the tabs lent to it, recorded a step at a time.
    const filmed = this.films.get(inst.threadId)?.[turn.id] ?? 0;
    if (filmed > 0) {
      const open = inst.filmTurn === turn.id;
      line.append(
        h(
          'button',
          {
            class: 'cv-film-open',
            type: 'button',
            title: 'What it did in the tabs lent to it, a picture a step',
            attrs: { 'aria-expanded': String(open) },
            on: {
              click: () => {
                inst.filmTurn = open ? null : turn.id;
                this.draw(inst);
              },
            },
          },
          icon('play', 11),
          plural(filmed, 'step'),
        ),
      );
    }
    // The model it ran on, how long it took, what it used, and when it ended. A cost is the provider's own figure, in
    // the tooltip with the tokens.
    const model = turn.endedAt !== null ? this.modelName(inst, turn.model) : null;
    if (model) line.append(h('span', { class: 'cv-foot-fact cv-foot-model', title: 'The model it ran on' }, model));
    if (turn.endedAt !== null && turn.endedAt - turn.startedAt >= 1000) line.append(h('span', { class: 'cv-foot-fact' }, fmtDuration(turn.endedAt - turn.startedAt)));
    if (turn.usage) {
      const total = turn.usage.input + turn.usage.output;
      const cost = turn.cost !== null && turn.cost > 0 ? ` · the provider puts it at $${turn.cost < 0.01 ? turn.cost.toFixed(4) : turn.cost.toFixed(2)}` : '';
      line.append(h('span', { class: 'cv-foot-fact', title: `${fmtCount(turn.usage.input)} in, ${fmtCount(turn.usage.output)} out${turn.usage.cached > 0 ? `, ${fmtCount(turn.usage.cached)} read from cache` : ''}${cost}` }, `${fmtCount(total)} tokens`));
    }
    // The provider's cost figure from $0.20: an estimate at API prices, labelled so; less than that is in the tokens'
    // tooltip, and a turn with no figure shows nothing (no price is made up).
    if (turn.cost !== null && turn.cost >= COST_SHOWN_FROM) line.append(h('span', { class: 'cv-foot-fact cv-foot-cost', title: 'An estimate at the provider’s API prices, as the agent reported it: not what a subscription bills' }, `≈ $${turn.cost.toFixed(2)}`));
    if (turn.endedAt !== null) line.append(h('span', { class: 'cv-foot-fact cv-foot-when', title: new Date(turn.endedAt).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' }) }, clock(turn.endedAt)));
    const said = thread.entries.filter((entry) => entry.turn === turn.id && entry.kind === 'text' && entry.parent === null).map((entry) => (entry.kind === 'text' ? entry.text : ''));
    if (said.length > 0) {
      const opinion = h('button', { class: 'iconbtn sm cv-opinion', type: 'button', title: 'A second opinion: another agent reads this work beside it and says what it thinks, changing nothing' }, icon('columns', 12));
      opinion.addEventListener('click', () => void this.secondOpinion(inst, opinion));
      line.append(
        h(
          'span',
          { class: 'cv-tools' },
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Copy message', attrs: { 'aria-label': 'Copy message' }, on: { click: () => void navigator.clipboard.writeText(said.join('\n\n')) } }, icon('copy', 12)),
          // T3 Code's two: fork from this response (the run it ends), and reply to it: the whole answer cited into the next
          // message, without selecting it first.
          h('button', { class: 'iconbtn sm cv-fork-here', type: 'button', title: 'Fork from this response', attrs: { 'aria-label': 'Fork from this response' }, on: { click: () => void this.forkAfter(inst, thread, turn.id) } }, icon('branch', 12)),
          h('button', { class: 'iconbtn sm cv-quote-all', type: 'button', title: 'Reply to this response', attrs: { 'aria-label': 'Reply to this response' }, on: { click: () => this.quote(inst, said.join('\n\n'), turn.id) } }, icon('quote', 12)),
          opinion,
        ),
      );
    }
    if (line.childElementCount > 0) foot.append(line);
    if (inst.changesOpen === turn.id) foot.append(this.changesTree(inst, turn.id));
    if (filmed > 0 && inst.filmTurn === turn.id) foot.append(this.filmView(inst, turn.id, filmed));
  }

  /** The files a turn changed, as a tree under the turn (as in T3 Code): each folder's files under it, Open diff beside each. */
  private changesTree(inst: Instance, turnId: string): HTMLElement {
    const tree = h('div', { class: 'cv-changes', attrs: { role: 'group', 'aria-label': 'Files changed in this turn' } }, h('p', { class: 'cv-changes-wait' }, 'Reading the changes…'));
    void api
      .invoke('agent:turn-files', { threadId: inst.threadId, turnId })
      .then((files) => {
        if (!tree.isConnected) return;
        clear(tree);
        if (files.length === 0) return tree.append(h('p', { class: 'cv-changes-wait' }, 'This turn’s changes cannot be listed.'));
        const byFolder = new Map<string, Array<{ path: string; status: string }>>();
        for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
          const folder = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
          byFolder.set(folder, [...(byFolder.get(folder) ?? []), file]);
        }
        for (const [folder, list] of byFolder) {
          if (folder !== '') tree.append(h('p', { class: 'cv-changes-folder' }, icon('folder', 11), h('span', {}, folder)));
          for (const file of list) {
            tree.append(
              h(
                'div',
                { class: `cv-change ${file.status}`, dataset: { path: file.path } },
                icon('file', 11),
                h('span', { class: 'cv-change-name' }, file.path.split('/').pop() ?? file.path),
                file.status && file.status !== 'modified' ? h('span', { class: 'cv-change-status' }, file.status) : null,
                h('span', { class: 'spacer' }),
                h('button', { class: 'btn sm ghost cv-change-open', type: 'button', title: 'Open the full diff', on: { click: () => this.deps.reviewTurn(inst.itemId, inst.threadId, turnId) } }, 'Open diff'),
              ),
            );
          }
        }
      })
      .catch((error: unknown) => {
        clear(tree);
        tree.append(h('p', { class: 'cv-changes-wait' }, error instanceof Error ? error.message : 'The changes could not be read'));
      });
    return tree;
  }

  /**
   * Fork from a response: the new conversation knows everything up to and including this turn. Mozel's fork takes the
   * turn whose message is left out, so the next turn is named; from the last turn, the whole conversation.
   */
  private forkAfter(inst: Instance, thread: AgentThread, turnId: string): void {
    const at = thread.turns.findIndex((turn) => turn.id === turnId);
    const next = at >= 0 ? thread.turns[at + 1] : undefined;
    api.invoke('agent:fork', { threadId: inst.threadId, turnId: next?.id ?? null }).catch((error: unknown) => this.deps.report(error));
  }

  /** Text from an answer cited into the next message: a chip beside the field (six at most), focus in the field. */
  private quote(inst: Instance, text: string, turn: string | null): void {
    const words = text.trim();
    if (words === '') return;
    if (inst.quotes.length >= QUOTES_MAX) return this.deps.report(`At most ${QUOTES_MAX} quotes go with a message`);
    inst.quotes.push({ text: words.slice(0, 20_000), turn });
    this.drawPics(inst);
    if (inst.loaded) this.drawBar(inst, inst.loaded);
    inst.input.focus({ preventScroll: true });
  }

  /** A model's name from the conversation agent's own list, else its id. */
  private modelName(inst: Instance, id: string | undefined): string | null {
    if (!id || id === 'default') return null;
    // A turn run on another of the host's providers before the conversation moved is named from that provider's list.
    return inst.loaded?.view.catalog.models.find((one) => one.id === id)?.name ?? inst.loaded?.view.catalog.names?.[id] ?? id;
  }

  /** Text selected in an answer can be taken into the field as a quote. */
  private offerQuote(inst: Instance): void {
    inst.el.querySelector('.cv-quote')?.remove();
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    const within = range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
    if (!within?.closest('.cv-said') || !inst.scrollEl.contains(within)) return;
    const text = selection.toString().trim();
    if (text === '') return;
    const rect = range.getBoundingClientRect();
    const host = inst.el.getBoundingClientRect();
    // T3 Code's words: the selection is cited into the composer as a chip that leads back to its source.
    const button = h('button', { class: 'btn sm cv-quote', type: 'button', title: 'Cite selection in composer', style: { left: `${Math.max(8, rect.left - host.left)}px`, top: `${Math.max(8, rect.top - host.top - 30)}px` } }, icon('quote', 12), 'Cite');
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      this.quote(inst, text, within.closest<HTMLElement>('.cv-turn')?.dataset['turn'] ?? null);
      selection.removeAllRanges();
      button.remove();
    });
    inst.el.append(button);
    const away = (): void => {
      button.remove();
      document.removeEventListener('selectionchange', away);
    };
    window.setTimeout(() => document.addEventListener('selectionchange', away), 0);
  }

  // ----- requests --------------------------------------------------------------------------------

  /**
   * The request the composer answers now: the first one not held by the typing guard. A request that arrives within
   * HOLD_MS of a keystroke while the field has focus is held (T3 Code's typing guard: a Return already on its way must
   * not answer it), and shown once the keys rest, the field loses focus, or a message is sent; a released one is never
   * held again. Judging is idempotent, so every draw may call this.
   */
  private asked(inst: Instance, thread: AgentThread): AgentRequest | undefined {
    const now = Date.now();
    for (const request of thread.requests) {
      if (inst.guarded.has(request.id)) continue;
      inst.guarded.add(request.id);
      if (document.activeElement === inst.input && now - inst.lastKeyAt < HOLD_MS && inst.input.value !== '') {
        inst.held.add(request.id);
        this.holdLater(inst);
      }
    }
    if (inst.guarded.size > 64) for (const id of inst.guarded) if (!thread.requests.some((request) => request.id === id)) inst.guarded.delete(id);
    // What holds the agent first; a host's card, which holds nothing, after it.
    const open = thread.requests.filter((request) => !inst.held.has(request.id));
    return open.find((request) => request.kind !== 'proposal') ?? open[0];
  }

  /** The requests the composer answers (without the held ones): "1 of N" counts these. */
  private shownRequests(inst: Instance, thread: AgentThread): AgentRequest[] {
    return thread.requests.filter((request) => !inst.held.has(request.id));
  }

  private holdLater(inst: Instance): void {
    window.clearTimeout(inst.holdTimer);
    inst.holdTimer = window.setTimeout(() => this.release(inst), Math.max(50, HOLD_MS - (Date.now() - inst.lastKeyAt) + 20));
  }

  /** Shows what the typing guard held: the keys rested, the field lost focus, or a message was sent. */
  private release(inst: Instance): void {
    window.clearTimeout(inst.holdTimer);
    inst.holdTimer = 0;
    if (inst.held.size === 0) return;
    inst.held.clear();
    inst.askSig = '';
    inst.barSig = '';
    this.schedule(inst);
  }

  /** Where Return sends while a run works: into it (T3 Code's default) or after it (Mozel's own). */
  private steerFirst(inst: Instance): boolean {
    return inst.loaded?.view.capabilities.followUp === 'steer';
  }

  /**
   * Where a request stands: in the turn when its call is drawn there (drawTurn put it there), else above the field.
   * While the card in the turn is out of sight, a strip above the field says what is asked and scrolls the card into
   * view; it has no Allow of its own, so nothing is allowed unseen.
   */
  private placeAsk(inst: Instance, thread: AgentThread): void {
    const request = this.asked(inst, thread);
    const inTurn = inst.askEl.parentElement?.classList.contains('cv-turn') === true;
    if (!inTurn && inst.askEl.nextElementSibling !== inst.askStripEl) inst.askStripEl.before(inst.askEl);
    inst.askEl.classList.toggle('in-turn', inTurn);
    if (!inst.askObserver) {
      inst.askObserver = new IntersectionObserver(
        (seen) => {
          const last = seen.at(-1);
          if (!last) return;
          inst.askInView = last.isIntersecting;
          if (inst.loaded) this.drawAskStrip(inst, inst.loaded.thread);
        },
        { root: inst.scrollEl, threshold: 0.25 },
      );
      inst.askObserver.observe(inst.askEl);
    }
    if (!request) inst.askInView = true;
    this.drawAskStrip(inst, thread);
  }

  private drawAskStrip(inst: Instance, thread: AgentThread): void {
    const request = this.asked(inst, thread);
    const shown = this.shownRequests(inst, thread).length;
    const wanted = request !== undefined && inst.askEl.classList.contains('in-turn') && !inst.askInView;
    // A command is named by its first line: "Run this?" says nothing where the command cannot be seen.
    const command = request?.kind === 'permission' && request.tool === 'command' ? (request.detail.split('\n')[0] ?? '').trim() : '';
    const stripBot = request?.kind === 'permission' ? botOfChat(this.deps.store.state.orcaBots, inst.threadId) : null;
    const stripWrite = stripBot && request?.kind === 'permission' ? botWriteOf(request) : null;
    const title = !request ? '' : stripBot && stripWrite ? botWriteWords(stripBot.bot.name, stripWrite.file) : command !== '' ? `Run ${command.length > 80 ? `${command.slice(0, 79)}…` : command}?` : request.kind === 'permission' ? askTitle(request) : request.kind === 'question' ? (request.questions.length === 1 ? (request.questions[0]?.question ?? 'A question') : 'A few questions') : request.kind === 'secret' ? `Asks for ${request.label}` : request.kind === 'link' ? `Asks to link ${request.target}` : request.kind === 'feedback' ? 'A report for the T3 team' : request.kind === 'proposal' ? proposalHead(request.proposal) : 'A plan to approve';
    const sig = wanted ? `${request.id}|${title}|${shown}` : '';
    if (inst.askStripEl.dataset['sig'] === sig) return;
    inst.askStripEl.dataset['sig'] = sig;
    clear(inst.askStripEl);
    inst.askStripEl.hidden = !wanted;
    if (!wanted) return;
    const more = shown > 1 ? h('span', { class: 'cv-ask-more' }, `1 of ${shown}`) : null;
    put(
      inst.askStripEl,
      mark('waits'),
      h('span', { class: 'cv-ask-strip-title' }, title),
      more,
      h(
        'button',
        {
          class: 'btn sm',
          type: 'button',
          title: 'Bring the request into view, where it stands in the conversation',
          on: {
            click: () => {
              inst.following = false;
              inst.askEl.scrollIntoView({ block: 'center', behavior: keyboardDriven() || prefersReducedMotion() ? 'instant' : 'smooth' });
              inst.askEl.querySelector<HTMLButtonElement>('.cv-ask-actions .btn, .cv-option')?.focus({ preventScroll: true });
            },
          },
        },
        // T3 Code's banner words.
        request.kind === 'permission' ? 'Open approval' : request.kind === 'question' ? 'Open question' : request.kind === 'plan' ? 'Open plan' : request.kind === 'proposal' ? 'Open card' : 'Open request',
      ),
    );
  }

  /**
   * How far Allow reaches, as buttons: Allow once first, then one button for each wider scope that may be chosen
   * (Allow · this session, Allow · all projects), Deny at the right. One press answers. A scope that cannot be chosen
   * has no button; a locked request has Allow alone and says why under it.
   */
  private reachRow(_inst: Instance, _requestId: string, reach: ApprovalReach, _had: boolean, allow: (stop: ReachStop) => void, deny: () => void): HTMLElement[] {
    const locked = reach.locked !== undefined;
    const stops = reach.stops.filter((stop, i) => (i === 0 || (!locked && !stop.off)) && stopAllowed(reach, stop.id));
    const buttons = stops.map((stop, i) =>
      h(
        'button',
        {
          class: `btn sm${i === 0 ? ' primary' : ''}`,
          type: 'button',
          title: stop.says ? `${stop.label}: ${stop.says}` : stop.label,
          dataset: i === 0 ? { choice: 'allow', reach: stop.id } : { choice: 'allow-reach', reach: stop.id },
          on: { click: () => allow(stop.id) },
        },
        // The host's own word for the scope (T3 Code's "This session", "Always"), after Allow.
        i === 0 ? allowLabel(stop.id) : `Allow · ${stop.label.charAt(0).toLowerCase()}${stop.label.slice(1)}`,
      ),
    );
    if (buttons.length === 0) buttons.push(h('button', { class: 'btn sm primary', type: 'button', dataset: { choice: 'allow', reach: 'once' }, on: { click: () => allow('once') } }, allowLabel('once')));
    const denyBtn = h('button', { class: 'btn sm ghost', type: 'button', dataset: { choice: 'deny' }, on: { click: deny } }, 'Deny');
    const note = locked ? h('p', { class: 'cv-reach-locked' }, icon('lock', 11), h('span', {}, `${reach.locked} · asked every time`)) : null;
    const row = h('div', { class: 'cv-ask-actions cv-reach-acts' }, ...buttons, h('span', { class: 'spacer' }), denyBtn);
    return note ? [note, row] : [row];
  }

  /**
   * The receipt under a call allowed beyond once (or by a rule Mozel keeps): one quiet line with what, how far and
   * where, and Undo while it holds and can be revoked. Once revoked, the line stays and says so.
   */
  private leaveLine(inst: Instance, leave: ToolLeave): HTMLElement {
    const where = leave.reach === 'conversation' ? '' : ` · ${leave.where}`;
    const words = leave.undone ? `${leave.rule} · ${leave.by === 'mozel' ? 'your rule' : reachWords(leave.reach)} · taken back` : leave.by === 'mozel' ? `${leave.rule} allowed by your rule` : `${leave.rule} allowed · ${reachWords(leave.reach)}${where}`;
    return h(
      'p',
      { class: `cv-leave${leave.undone ? ' undone' : ''}`, dataset: { leave: leave.id } },
      icon(leave.undone ? 'undo' : 'check', 11),
      h('span', { class: 'cv-leave-words' }, words),
      !leave.undone && leave.undoable ? h('button', { class: 'btn sm ghost cv-leave-undo', type: 'button', title: leave.by === 'mozel' ? 'Forget this rule of Mozel’s' : 'Take this leave back', on: { click: () => void api.invoke('agent:leave-undo', { threadId: inst.threadId, leaveId: leave.id }).catch((error: unknown) => this.deps.report(error)) } }, 'Undo') : null,
    );
  }

  private drawAsk(inst: Instance, thread: AgentThread): void {
    const request = this.asked(inst, thread);
    const shown = this.shownRequests(inst, thread).length;
    // A question request takes the field for its answers: the draft is kept until it is answered.
    if (request?.kind === 'question' && inst.qFor !== request.id) {
      inst.qFor = request.id;
      inst.qIndex = 0;
      inst.qWords.clear();
      inst.qOther.clear();
      inst.chosen.clear();
      inst.qDraft = inst.input.value;
      inst.input.value = '';
      this.grow(inst);
    } else if (request?.kind !== 'question' && inst.qFor !== '') {
      inst.qFor = '';
      inst.qWords.clear();
      inst.qOther.clear();
      inst.input.disabled = false;
      if (inst.input.value === '' && inst.qDraft !== '') {
        inst.input.value = inst.qDraft;
        this.grow(inst);
      }
      inst.qDraft = '';
    }
    const words = request?.kind === 'question' ? inst.input.value.trim() !== '' : false;
    const chosen = request?.kind === 'question' ? JSON.stringify([...(inst.chosen.entries() as IterableIterator<[string, Set<string>]>)].map(([id, set]) => [id, [...set]])) : '';
    // A host card that is no longer the current request: what was typed into it is wiped, and the card dropped.
    if (inst.hostCard && inst.hostCard.id !== request?.id) {
      inst.hostCard.wipe();
      inst.hostCard = null;
    }
    const sig = JSON.stringify([request, shown, chosen, inst.planAccess, thread.access, inst.planDocFor, inst.qIndex, words, [...inst.qWords.entries()]]);
    if (sig === inst.askSig) return;
    const had = inst.askSig !== '' && !inst.askEl.hidden;
    inst.askSig = sig;
    clear(inst.askEl);
    inst.askEl.hidden = !request;
    inst.askEl.className = `cv-ask${request ? ` ${request.kind}` : ''}`;
    if (!request) {
      inst.chosen.clear();
      inst.planAccess = null;
      return;
    }
    const answer = (payload: { choice?: 'allow' | 'allow-session' | 'deny'; reach?: ReachStop; option?: string; answers?: Array<{ question: string; labels: string[] }>; access?: AgentAccess }): void => {
      api.invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, ...payload }).catch((error: unknown) => this.deps.report(error));
    };
    const more = shown > 1 ? h('span', { class: 'cv-ask-more' }, `1 of ${shown}`) : null;
    const ofBot = request.kind === 'permission' ? botOfChat(this.deps.store.state.orcaBots, inst.threadId) : null;
    const botWrite = ofBot && request.kind === 'permission' ? botWriteOf(request) : null;
    if (request.kind === 'permission' && ofBot && botWrite) {
      // One of Orca's bots writes down its purpose or its memory: shown in plain words, with what it would write as text
      // (a change as its lines), not the call's JSON. Its answers are the request's own.
      const said = botWrite.text.trim();
      const patch = botWrite.removed !== '' || botWrite.added !== '' ? diffOfTexts(botWrite.removed, botWrite.added) : '';
      put(
        inst.askEl,
        h('div', { class: 'cv-ask-head cv-bot-write', dataset: { file: botWrite.file } }, botFace(ofBot.bot, facesOf(this.deps.store.state.orcaBots.bots), 16), h('strong', {}, botWriteWords(ofBot.bot.name, botWrite.file)), more),
        said !== '' ? h('div', { class: 'cv-bot-write-text', attrs: { role: 'document', 'aria-label': botWrite.file === 'soul' ? 'What it would write in SOUL.md' : 'What it would write in MEMORY.md' } }, said) : null,
        patch !== '' ? diffView(patch, 'cv-diff cv-ask-diff') : null,
        ...(request.reach
          ? this.withMore(inst, this.reachRow(inst, request.id, request.reach, had, (reach) => answer({ choice: 'allow', reach }), () => answer({ choice: 'deny' })), request.choices.filter((choice) => choice.option === 'cancel').map((choice) => ({ label: choice.label, says: '', run: () => answer({ choice: choice.id, option: choice.option! }) })))
          : [this.choiceRow(inst, request.choices, (choice) => answer({ choice: choice.id, ...(choice.option ? { option: choice.option } : {}) }))]),
      );
    } else if (request.kind === 'permission') {
      put(
        inst.askEl,
        h(
          'div',
          { class: 'cv-ask-head' },
          mark('waits'),
          h('strong', {}, askTitle(request)),
          // What an edit would change, counted, where it is asked about (as the turn's line counts it once done).
          request.diff !== ''
            ? ((): HTMLElement => {
                const n = countDiff(request.diff);
                return h('span', { class: 'cv-delta' }, h('span', { class: 'add' }, `+${n.added}`), h('span', { class: 'del' }, `−${n.removed}`));
              })()
            : null,
          more,
        ),
        // The reason in the agent's own words (marked as such), where it gave one: T3 Code's reason under a request.
        request.reason ? h('p', { class: 'cv-ask-why', title: 'In the agent’s words' }, request.reason) : null,
        request.detail !== '' && request.tool !== 'edit' ? h('pre', { class: 'cv-ask-detail' }, request.detail) : null,
        request.tool === 'edit' && request.detail !== '' ? h('p', { class: 'cv-ask-where' }, h('bdi', {}, shortenPath(within(request.detail, thread.cwd), this.deps.store.state.info?.homeDir))) : null,
        request.diff !== '' ? diffView(request.diff, 'cv-diff cv-ask-diff') : null,
        // T3 Code's own words, where it says them: what an answer would do beyond the call, why it asks under full access,
        // and that its provider can no longer take an answer (the presses are off then).
        ...request.choices.filter((choice) => choice.warning).map((choice) => h('p', { class: 'cv-hc-note cv-ask-warning' }, icon('alert', 11), h('span', {}, `${choice.label}: ${choice.warning}`))),
        request.why ? h('details', { class: 'cv-ask-whyasked' }, h('summary', {}, 'Why am I being asked this?'), h('p', { class: 'cv-hc-note' }, request.why)) : null,
        request.stale ? h('p', { class: 'cv-hc-note cv-ask-stale', attrs: { role: 'status' } }, request.stale) : null,
        // With scopes (Claude Code, Codex): how far Allow reaches is chosen among them, and Allow is named after the scope;
        // an agent's own option words (ACP) are buttons as before.
        ...(request.reach
          ? this.withMore(
              inst,
              this.reachRow(inst, request.id, request.reach, had, (reach) => answer({ choice: 'allow', reach }), () => answer({ choice: 'deny' })),
              // T3 Code's Cancel (the call is cancelled, not refused) stays one press away, under More, as its card has it.
              request.choices.filter((choice) => choice.option === 'cancel').map((choice) => ({ label: choice.label, says: '', run: () => answer({ choice: choice.id, option: choice.option! }) })),
            )
          : [
              this.choiceRow(inst, request.choices, (choice) => {
                // A sign-in page the agent asks the user to open: opened in a tab with the press that says so.
                if (request.page && choice.id !== 'deny') this.deps.openLink(request.page);
                answer({ choice: choice.id, ...(choice.option ? { option: choice.option } : {}) });
              }),
            ]),
      );
    } else if (request.kind === 'question') {
      this.drawQuestion(inst, request, more);
    } else if (request.kind === 'secret' || request.kind === 'link' || request.kind === 'feedback' || request.kind === 'proposal') {
      // The same card across redraws (typed text stays); a new one for a new request.
      if (inst.hostCard?.id !== request.id) inst.hostCard = this.hostCard(inst, request);
      inst.askEl.append(inst.hostCard.el);
      if (more) inst.hostCard.el.querySelector('.cv-ask-head')?.append(more);
    } else if (request.choices && request.choices.length > 0) {
      // A plan whose agent names its own ways to proceed (ACP): read it, then proceed with one of them, in its words. The
      // first that builds is offered first; the one that keeps planning stands apart, like "Keep planning".
      const text = h('div', { class: 'cv-said md-preview cv-plan-text' });
      this.fillSaid(inst, text, request.plan, false);
      const first = request.choices.find((choice) => choice.id !== 'deny');
      const button = (choice: PermissionChoice): HTMLElement =>
        h('button', { class: `btn sm${choice === first ? ' primary' : choice.id === 'deny' ? ' ghost' : ''}`, type: 'button', dataset: { choice: choice.id }, on: { click: () => answer({ choice: choice.id, ...(choice.option ? { option: choice.option } : {}) }) } }, choice.label);
      inst.askEl.append(
        h('div', { class: 'cv-ask-head' }, mark('waits'), h('strong', {}, 'Build this plan?'), more),
        text,
        h('div', { class: 'cv-ask-actions cv-plan-ways' }, ...request.choices.filter((choice) => choice.id !== 'deny').map(button), h('span', { class: 'spacer' }), ...request.choices.filter((choice) => choice.id === 'deny').map(button)),
      );
    } else {
      // A plan: read it, then choose the access it is built under. Full access is offered only where the conversation
      // already has it.
      const leaves = (inst.loaded?.view.capabilities.access ?? ['supervised']).filter((access) => access !== 'full' || thread.access === 'full');
      const access = inst.planAccess ?? (leaves.includes(thread.access) ? thread.access : 'supervised');
      const text = h('div', { class: 'cv-said md-preview cv-plan-text' });
      this.fillSaid(inst, text, request.plan, false);
      inst.askEl.append(
        h('div', { class: 'cv-ask-head' }, mark('waits'), h('strong', {}, 'Build this plan?'), more),
        text,
        h(
          'div',
          { class: 'cv-ask-actions' },
          // Opened as a document and edited there, it is built as saved; else the agent's own is built.
          inst.planDocFor === request.id
            ? h('button', { class: 'btn sm primary cv-plan-edited', type: 'button', title: 'Builds the plan as its document is saved; the agent is told it supersedes its own', on: { click: () => void api.invoke('agent:plan-build', { threadId: inst.threadId, requestId: request.id, access }).catch((error: unknown) => this.deps.report(error)) } }, 'Build the Edited Plan')
            : null,
          h('button', { class: `btn sm${inst.planDocFor === request.id ? '' : ' primary'}`, type: 'button', dataset: { choice: 'allow' }, on: { click: () => answer({ choice: 'allow', access }) } }, inst.planDocFor === request.id ? 'Build the Agent’s' : 'Build it'),
          h(
            'div',
            { class: 'segmented cv-plan-access', attrs: { role: 'radiogroup', 'aria-label': 'What the agent may do while it builds' } },
            ...AGENT_ACCESS.filter((entry) => leaves.includes(entry.id)).map((entry) =>
              h(
                'button',
                {
                  class: `seg${entry.id === access ? ' on' : ''}`,
                  type: 'button',
                  title: entry.says,
                  attrs: { role: 'radio', 'aria-checked': String(entry.id === access) },
                  on: {
                    click: () => {
                      inst.planAccess = entry.id;
                      this.schedule(inst);
                    },
                  },
                },
                entry.name,
              ),
            ),
          ),
          h('span', { class: 'spacer' }),
          h(
            'button',
            {
              class: 'btn sm ghost cv-plan-doc',
              type: 'button',
              title: 'The plan as a document of the conversation’s own, opened in the app your Mac has for Markdown, to change before it is built',
              on: {
                click: () =>
                  void api
                    .invoke('agent:plan-doc', { threadId: inst.threadId, requestId: request.id })
                    .then(() => {
                      inst.planDocFor = request.id;
                      inst.askSig = '';
                      this.schedule(inst);
                    })
                    .catch((error: unknown) => this.deps.report(error)),
              },
            },
            icon('pencil', 12),
            h('span', {}, 'Edit as a Document'),
          ),
          h('button', { class: 'btn sm ghost', type: 'button', dataset: { choice: 'deny' }, on: { click: () => answer({ choice: 'deny' }) } }, 'Keep planning'),
        ),
      );
    }
    // A request that has just arrived focuses its first button, unless the user is in the middle of writing.
    // A request its host can no longer take an answer to: its presses are off (T3's card does the same).
    if (request.kind === 'permission' && request.stale) for (const button of inst.askEl.querySelectorAll<HTMLButtonElement>('.cv-ask-actions button')) button.disabled = true;
    if (!had && inst.itemId === this.focusId && inst.input.value.trim() === '' && !keyboardElsewhere('.cv')) inst.askEl.querySelector<HTMLElement>('.cv-hc-input, button.primary:not(:disabled), .cv-option')?.focus({ preventScroll: true });
  }

  /**
   * The card for what only the user can answer, asked through the host (T3 Code's secret, link and feedback cards),
   * styled like the other request cards. A secret's values go from its fields to main once, over a channel of their
   * own (`t3:secret-answer`), and nowhere else: not into the draft, the field's history, a toast or the console; the
   * fields are emptied as the answer goes, and the card then says Sent, never what was sent.
   */
  private hostCard(inst: Instance, request: Extract<AgentRequest, { kind: 'secret' | 'link' | 'feedback' | 'proposal' }>): { id: string; el: HTMLElement; wipe: () => void } {
    const titleId = `cv-hc-${request.id}`;
    const error = h('p', { class: 'cv-hc-error', hidden: true, attrs: { role: 'alert' } });
    const el = h('div', { class: `cv-hc cv-hc-${request.kind}`, dataset: { id: request.id }, attrs: { role: 'group', 'aria-labelledby': titleId } });
    const failed = (err: unknown): void => {
      error.textContent = (err instanceof Error ? err.message : 'Could not answer the request. Try again.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      error.hidden = false;
    };
    // What the card shows once answered here, until the host's own record of it removes the card.
    const answered = (words: string): void => {
      clear(el);
      el.append(h('p', { class: 'cv-hc-done', attrs: { role: 'status' } }, icon('check', 12), h('span', { id: titleId }, words)));
    };
    if (request.kind === 'secret') {
      const many = request.fields.length > 1 || request.fields[0]?.key !== '';
      const inputs = request.fields.map((field, i) => {
        const input = h('input', {
          class: 'field cv-hc-input',
          type: field.secret ? 'password' : 'text',
          placeholder: field.placeholder,
          spellcheck: false,
          // Nothing offers to save or fill it: no autocomplete, no password manager (T3 Code's own field does the same).
          attrs: { id: `${titleId}-${i}`, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', 'data-1p-ignore': '', 'data-lpignore': 'true', 'data-bwignore': '', ...(many ? {} : { 'aria-labelledby': titleId }) },
        });
        const show = field.secret
          ? h('button', { class: 'iconbtn sm cv-hc-show', type: 'button', title: `Show ${field.label}`, attrs: { 'aria-pressed': 'false', 'aria-controls': `${titleId}-${i}` } }, icon('eye', 13))
          : null;
        show?.addEventListener('mousedown', (event) => event.preventDefault());
        show?.addEventListener('click', () => {
          const shown = input.type === 'password';
          input.type = shown ? 'text' : 'password';
          show.setAttribute('aria-pressed', String(shown));
          show.title = `${shown ? 'Hide' : 'Show'} ${field.label}`;
          show.setAttribute('aria-label', show.title);
          clear(show);
          show.append(icon(shown ? 'eyeoff' : 'eye', 13));
        });
        const row = h('div', { class: 'cv-hc-field' }, input, show);
        return { field, input, show, block: many ? h('div', { class: 'cv-hc-labelled' }, h('label', { class: 'cv-hc-label', attrs: { for: `${titleId}-${i}` } }, field.label), row) : row };
      });
      const save = h('button', { class: 'btn sm primary cv-hc-save', type: 'button', disabled: true }, 'Save Securely');
      const decline = h('button', { class: 'btn sm ghost cv-hc-decline', type: 'button' }, 'Decline');
      const ready = (): void => {
        save.disabled = inputs.some((one) => one.input.value.trim() === '');
      };
      let busy = false;
      const send = async (declined: boolean): Promise<void> => {
        if (busy || (!declined && save.disabled)) return;
        busy = true;
        error.hidden = true;
        const values = declined ? null : inputs.map((one) => ({ key: one.field.key, value: one.input.value }));
        // Emptied as the answer goes (a field left with text might be offered for saving); masked again.
        for (const one of inputs) {
          one.input.value = '';
          one.input.type = one.field.secret ? 'password' : 'text';
        }
        save.disabled = true;
        decline.disabled = true;
        try {
          await api.invoke('t3:secret-answer', { threadId: inst.threadId, requestId: request.id, values });
        } catch (err) {
          // Not sent: the values go back into their fields for another try; the error text is main's, never the values.
          if (values) values.forEach((one, i) => (inputs[i]!.input.value = one.value));
          busy = false;
          decline.disabled = false;
          ready();
          failed(err);
          return;
        }
        answered(declined ? 'Declined' : 'Sent');
      };
      for (const one of inputs) {
        one.input.addEventListener('input', () => {
          error.hidden = true;
          ready();
        });
        one.input.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' || event.isComposing) return;
          event.preventDefault();
          void send(false);
        });
      }
      save.addEventListener('click', () => void send(false));
      decline.addEventListener('click', () => void send(true));
      const host = request.page ? new URL(request.page).host : '';
      put(
        el,
        h('div', { class: 'cv-ask-head' }, mark('waits'), h('strong', { id: titleId }, request.label)),
        request.reason !== '' ? h('p', { class: 'cv-ask-why', title: 'In the agent’s words' }, request.reason) : null,
        request.page
          ? h(
              'div',
              { class: 'cv-hc-page' },
              h('button', { class: 'btn sm', type: 'button', title: `Open ${request.page} in a tab`, on: { click: () => this.deps.openLink(request.page!) } }, h('span', {}, `Open ${host}`), icon('external', 12)),
              request.pageShown ? h('p', { class: 'cv-hc-url' }, request.pageShown) : null,
            )
          : null,
        ...inputs.map((one) => one.block),
        error,
        h('p', { class: 'cv-secret-where cv-hc-where' }, icon('lock', 11), h('span', {}, secretPrivacyNote(request))),
        h('div', { class: 'cv-ask-actions' }, save, h('span', { class: 'spacer' }), decline),
      );
      return {
        id: request.id,
        el,
        wipe: () => {
          for (const one of inputs) one.input.value = '';
        },
      };
    }
    if (request.kind === 'proposal') return this.proposalCard(inst, request, el, titleId, error, failed);
    if (request.kind === 'link') {
      const decline = h('button', { class: 'btn sm ghost cv-hc-decline', type: 'button' }, 'Decline');
      decline.addEventListener('click', () => {
        decline.disabled = true;
        error.hidden = true;
        api.invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, choice: 'deny' }).then(
          () => answered('Declined'),
          (err: unknown) => {
            decline.disabled = false;
            failed(err);
          },
        );
      });
      put(
        el,
        h('div', { class: 'cv-ask-head' }, mark('waits'), h('strong', { id: titleId }, request.target === 'a machine' ? 'Link a machine to this environment' : `Link ${request.target} to this environment`)),
        request.reason !== '' ? h('p', { class: 'cv-ask-why', title: 'In the agent’s words' }, request.reason) : null,
        request.access ? h('p', { class: 'cv-hc-note' }, `The agent suggests ${request.access}; the choice is yours.`) : null,
        h('p', { class: 'cv-hc-note' }, request.answerable ? 'The machine, the access and the pairing code are chosen in T3 Code.' : 'Answered in T3 Code: it lets only a session that manages access answer this.'),
        error,
        h('div', { class: 'cv-ask-actions' }, h('button', { class: 'btn sm primary cv-hc-open', type: 'button', on: { click: () => void api.invoke('t3:open').catch((err: unknown) => failed(err)) } }, 'Open T3 Code'), h('span', { class: 'spacer' }), request.answerable ? decline : null),
      );
      return { id: request.id, el, wipe: () => undefined };
    }
    // A report for the T3 Code team: exactly what Send sends, the outline or (when switched on) the conversation's text too.
    let include = false;
    const outlineEl = h('div', { class: 'cv-hc-outline' });
    const drawOutline = (): void => {
      clear(outlineEl);
      const outline: FeedbackOutline | null = include && request.conversation ? request.conversation : request.outline;
      if (!outline) return;
      outlineEl.append(
        h(
          'details',
          { class: 'cv-hc-trace' },
          h('summary', {}, outline.summary),
          h('ol', {}, ...outline.lines.map((line) => h('li', {}, h('span', { class: 'cv-hc-trace-line' }, line.line), line.text !== undefined ? h('p', { class: 'cv-hc-trace-text' }, line.text) : null))),
        ),
      );
    };
    drawOutline();
    const sw = h('button', { class: 'toggle cv-hc-include', type: 'button', attrs: { role: 'switch', 'aria-checked': 'false', 'aria-label': 'Include the conversation' } }, h('span', { class: 'knob' }));
    sw.addEventListener('click', () => {
      include = !include;
      sw.classList.toggle('on', include);
      sw.setAttribute('aria-checked', String(include));
      drawOutline();
    });
    const sendBtn = h('button', { class: 'btn sm primary cv-hc-send', type: 'button' }, 'Send');
    const keep = h('button', { class: 'btn sm ghost cv-hc-decline', type: 'button' }, 'Don’t Send');
    const reply = (send: boolean): void => {
      sendBtn.disabled = true;
      keep.disabled = true;
      error.hidden = true;
      api.invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, choice: send ? 'allow' : 'deny', ...(send && include ? { option: 'include-conversation' } : {}) }).then(
        () => answered(send ? 'Sent' : 'Not sent'),
        (err: unknown) => {
          sendBtn.disabled = false;
          keep.disabled = false;
          failed(err);
        },
      );
    };
    sendBtn.addEventListener('click', () => reply(true));
    keep.addEventListener('click', () => reply(false));
    put(
      el,
      h('div', { class: 'cv-ask-head' }, mark('waits'), h('strong', { id: titleId }, 'Send this report to the T3 team?')),
      h('p', { class: 'cv-hc-note' }, 'This is everything that leaves your machine. Nothing is sent unless you press Send.'),
      request.conversation ? h('div', { class: 'cv-hc-switch' }, h('span', { class: 'cv-hc-switch-words' }, h('span', {}, 'Include the conversation'), h('span', { class: 'cv-hc-note' }, request.hint)), sw) : null,
      h('dl', { class: 'cv-hc-report' }, ...request.fields.flatMap((field) => [h('dt', {}, field.label), h('dd', {}, field.value)])),
      outlineEl,
      error,
      h('div', { class: 'cv-ask-actions' }, sendBtn, h('span', { class: 'spacer' }), keep),
    );
    return { id: request.id, el, wipe: () => undefined };
  }

  /**
   * A card a bot of Orca's left in its chat, in the look of the other request cards, standing under the line that says
   * it: a new bot it proposes (its name may be changed here, then Create Bot), an import (each part
   * that comes over may be left out), an account to connect (Orca's alone: Open Orca). Not Now on each, as Orca's card.
   * The presses answer through Orca's own methods; what became of the card is the line above it once Orca says so.
   */
  private proposalCard(inst: Instance, request: Extract<AgentRequest, { kind: 'proposal' }>, el: HTMLElement, titleId: string, error: HTMLElement, failed: (err: unknown) => void): { id: string; el: HTMLElement; wipe: () => void } {
    const p = request.proposal;
    const nameInput = p.name !== null ? h('input', { class: 'field cv-hc-input cv-pc-name', type: 'text', value: p.name, spellcheck: false, attrs: { id: `${titleId}-name`, autocomplete: 'off', maxlength: '64' } }) : null;
    const kept = new Set(p.items.filter((item) => item.choosable).map((item) => item.index));
    const act = p.act ? h('button', { class: 'btn sm primary cv-pc-act', type: 'button' }) : null;
    const notNow = h('button', { class: 'btn sm ghost cv-pc-not-now', type: 'button' }, 'Not Now');
    const blocked = h('p', { class: 'cv-hc-note cv-pc-blocked', hidden: true, attrs: { role: 'status' } });
    let busy = false;
    const ready = (): void => {
      if (!act) return;
      const name = nameInput?.value.trim() ?? '';
      // The name Orca refused, until it is changed here (Orca's own card asks for another name the same way).
      const taken = p.blocked !== '' && nameInput !== null && name.toLowerCase() === (p.name ?? '').toLowerCase();
      blocked.textContent = taken ? p.blocked : '';
      blocked.hidden = !taken;
      act.textContent = p.of === 'import' ? (kept.size === 1 ? 'Import 1 Item' : `Import ${kept.size} Items`) : (p.act ?? '');
      act.disabled = busy || (nameInput !== null && name === '') || taken || (p.of === 'import' && kept.size === 0);
    };
    const send = (choice: 'allow' | 'deny'): void => {
      if (busy) return;
      busy = true;
      notNow.disabled = true;
      ready();
      error.hidden = true;
      const leaveOut = p.items.filter((item) => item.choosable && !kept.has(item.index)).map((item) => item.index);
      const name = nameInput?.value.trim() ?? '';
      api
        .invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, choice, ...(choice === 'allow' && nameInput && name !== '' ? { name } : {}), ...(choice === 'allow' && leaveOut.length > 0 ? { leaveOut } : {}) })
        .then(
          () => {
            // Until Orca's record of it takes the card away (the line above then says what became of it).
            clear(el);
            el.append(h('p', { class: 'cv-hc-done', attrs: { role: 'status' } }, icon('check', 12), h('span', { id: titleId }, choice === 'deny' ? 'Not now' : p.of === 'bot' ? `Creating ${name}…` : 'Sent')));
          },
          (err: unknown) => {
            busy = false;
            notNow.disabled = false;
            ready();
            failed(err);
          },
        );
    };
    act?.addEventListener('click', () => send('allow'));
    notNow.addEventListener('click', () => send('deny'));
    nameInput?.addEventListener('input', () => {
      error.hidden = true;
      ready();
    });
    nameInput?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      if (act && !act.disabled) send('allow');
    });
    // An import's parts, by group in Orca's words; a part that comes over may be left out (a check box each).
    const groups: HTMLElement[] = [];
    for (const group of [...new Set(p.items.map((item) => item.group))]) {
      const rows = p.items
        .filter((item) => item.group === group)
        .map((item) => {
          const words = h('span', { class: 'cv-pc-item-words' }, h('span', { class: 'cv-pc-item-what' }, item.to !== '' ? `${item.what} → ${item.to}` : item.what), item.why !== '' ? h('span', { class: 'cv-pc-item-why' }, item.why) : null);
          if (!item.choosable) return h('li', { class: 'cv-pc-item' }, words);
          const box = h('input', { type: 'checkbox', checked: true, attrs: { 'aria-label': `Import ${item.what}` } });
          box.addEventListener('change', () => {
            if (box.checked) kept.add(item.index);
            else kept.delete(item.index);
            ready();
          });
          return h('li', { class: 'cv-pc-item' }, h('label', { class: 'cv-pc-item-pick' }, box, words));
        });
      groups.push(h('div', { class: 'cv-pc-group' }, h('p', { class: 'cv-pc-group-head' }, group), h('ul', { class: 'cv-pc-items' }, ...rows)));
    }
    ready();
    put(
      el,
      h('div', { class: 'cv-ask-head' }, mark('waits'), h('strong', { id: titleId }, proposalHead(p))),
      p.says !== '' ? h('p', { class: 'cv-ask-why', title: p.of === 'bot' ? `What it is for, in ${p.from}’s words` : '' }, p.says) : null,
      p.lines.length > 0 ? h('ul', { class: 'cv-pc-lines' }, ...p.lines.map((line) => h('li', {}, line))) : null,
      p.takesOver.length > 0 ? h('p', { class: 'cv-hc-note' }, `Takes over ${p.takesOver.join(', ')}`) : null,
      nameInput ? h('div', { class: 'cv-hc-labelled' }, h('label', { class: 'cv-hc-label', attrs: { for: `${titleId}-name` } }, 'Name'), h('div', { class: 'cv-hc-field' }, nameInput)) : null,
      nameInput ? blocked : null,
      ...groups,
      p.hostOnly !== '' ? h('p', { class: 'cv-hc-note' }, p.hostOnly) : null,
      error,
      h(
        'div',
        { class: 'cv-ask-actions' },
        act,
        // Where the act is Orca's alone, Orca is one press away (the card stays until it is answered there or here).
        act ? null : h('button', { class: 'btn sm primary cv-hc-open', type: 'button', on: { click: () => void api.invoke('hosts:open', { hostId: 'orca' }).catch((err: unknown) => failed(err)) } }, 'Open Orca'),
        h('span', { class: 'spacer' }),
        notNow,
      ),
    );
    return { id: request.id, el, wipe: () => undefined };
  }

  /** The scope rows, with a More button at the right where there are answers beyond Allow and Deny. */
  private withMore(inst: Instance, rows: HTMLElement[], rest: Array<{ label: string; says: string; run: () => void }>): HTMLElement[] {
    const actions = rows.find((one) => one.classList.contains('cv-reach-acts'));
    if (rest.length === 0 || !actions) return rows;
    const moreBtn: HTMLButtonElement = h('button', { class: 'iconbtn sm cv-ask-more-menu', type: 'button', title: 'More answers', attrs: { 'aria-haspopup': 'menu' }, on: { click: () => this.menu(inst, moreBtn, rest) } }, icon('more', 14));
    actions.append(moreBtn);
    return rows;
  }

  /**
   * A request's answers in the agent's own words: Allow and Deny as buttons; where the program offers more (T3 Code's
   * Cancel, Always allow this session), the rest under one More, as T3 Code's card has them. An agent with answers of
   * its own kind (ACP) has every one as a button.
   */
  private choiceRow(inst: Instance, choices: PermissionChoice[], answer: (choice: PermissionChoice) => void): HTMLElement {
    const button = (choice: PermissionChoice): HTMLElement => h('button', { class: `btn sm${choice.id === 'allow' ? ' primary' : choice.id === 'deny' ? ' ghost' : ''}`, type: 'button', dataset: { choice: choice.id }, on: { click: () => answer(choice) } }, choice.label);
    const t3Style = choices.some((choice) => choice.option === 'cancel' || choice.option === 'acceptForSession');
    if (!t3Style || choices.length <= 2) return h('div', { class: 'cv-ask-actions' }, ...choices.map(button));
    const allow = choices.find((choice) => choice.id === 'allow');
    const deny = choices.find((choice) => choice.id === 'deny' && choice.option !== 'cancel') ?? choices.find((choice) => choice.id === 'deny');
    const rest = choices.filter((choice) => choice !== allow && choice !== deny);
    const moreBtn: HTMLButtonElement = h('button', { class: 'iconbtn sm cv-ask-more-menu', type: 'button', title: 'More answers', attrs: { 'aria-haspopup': 'menu' }, on: { click: () => this.menu(inst, moreBtn, rest.map((choice) => ({ label: choice.label, says: '', run: () => answer(choice) }))) } }, icon('more', 14));
    return h('div', { class: 'cv-ask-actions' }, ...(allow ? [button(allow)] : []), ...(deny ? [button(deny)] : []), h('span', { class: 'spacer' }), rest.length > 0 ? moreBtn : null);
  }

  // ----- a question, as T3 Code asks it ----------------------------------------------------------

  /** The question of a request shown now. */
  private questionShown(inst: Instance, request: Extract<AgentRequest, { kind: 'question' }>): { question: AgentQuestion; index: number } | null {
    const index = Math.min(inst.qIndex, request.questions.length - 1);
    const question = request.questions[index];
    return question ? { question, index } : null;
  }

  /** A question's answer so far: the text typed for it (it wins), else the chosen options; null when nothing. */
  private resolved(inst: Instance, question: AgentQuestion): string[] | null {
    const words = (inst.qWords.get(question.id) ?? '').trim() || (inst.qOther.get(question.id) ?? '').trim();
    if (words !== '' && question.custom !== false) return [words];
    const set = inst.chosen.get(question.id);
    if (set && set.size > 0) return [...set];
    // A question T3 lets be left unanswered (`required: false`, no options): the empty answer is one.
    if (question.optional && question.options.length === 0) return [''];
    return null;
  }

  /**
   * One question at a time, as T3 Code's panel asks them: its header with "n/N", the question, its options (a digit
   * picks one while no field has focus; a single-choice option is selected, several toggle), the field for the user's
   * own answer (it wins over the options), Previous and Next, Submit on the last; all answers are sent together at the
   * end. A request T3 Code allows to be dismissed unanswered has Dismiss.
   */
  private drawQuestion(inst: Instance, request: Extract<AgentRequest, { kind: 'question' }>, more: HTMLElement | null): void {
    const shown = this.questionShown(inst, request);
    if (!shown) return;
    const { question, index } = shown;
    const n = request.questions.length;
    // The agent's proposed answer stands in the Other row, to change or keep (T3's `initialAnswer`), once.
    // (A question without options is answered in the field: the proposal stands there.)
    if (question.initial !== undefined && question.options.length > 0 && !inst.qOther.has(question.id)) inst.qOther.set(question.id, question.initial);
    if (question.initial !== undefined && question.options.length === 0 && !inst.qWords.has(question.id) && inst.input.value === '') {
      inst.input.value = question.initial;
      inst.qWords.set(question.id, question.initial);
      this.grow(inst);
    }
    const other = inst.qOther.get(question.id) ?? '';
    const words = (inst.input.value.trim() !== '' || other.trim() !== '') && question.custom !== false;
    const set = words ? new Set<string>() : (inst.chosen.get(question.id) ?? new Set<string>());
    const otherHadKeys = document.activeElement instanceof HTMLInputElement && document.activeElement.classList.contains('cv-other-input') && inst.askEl.contains(document.activeElement);
    // This question takes no free-text answer: the field says so and is disabled.
    inst.input.disabled = question.custom === false;
    if (inst.input.disabled && document.activeElement === inst.input) inst.askEl.focus({ preventScroll: true });
    put(
      inst.askEl,
      h(
        'div',
        { class: 'cv-ask-head' },
        mark('waits'),
        h('strong', {}, question.header || question.question || 'A question'),
        n > 1 ? h('span', { class: 'cv-ask-more', attrs: { 'aria-label': `Question ${index + 1} of ${n}` } }, `${index + 1}/${n}`) : null,
        more,
      ),
      question.header && question.question && question.question !== question.header ? h('p', { class: 'cv-ask-q' }, question.question) : null,
      question.options.length > 0
        ? h(
            'div',
            { class: 'cv-ask-options', attrs: { role: 'group', 'aria-label': question.question } },
            ...question.options.map((option, at) =>
              h(
                'button',
                {
                  class: `cv-option${set.has(option.label) ? ' on' : ''}`,
                  type: 'button',
                  title: option.description,
                  dataset: { n: String(at + 1) },
                  attrs: { 'aria-pressed': String(set.has(option.label)) },
                  on: { click: () => this.chooseOption(inst, request, question, option.label) },
                },
                // T3 Code's radio circle (a checkbox where several may be chosen) before the text, and the option's number at the
                // right: a numeral, as a list numbers its items, not a shortcut key (no keys are shown in the window).
                h('span', { class: `cv-option-mark ${question.multi ? 'box' : 'radio'}`, attrs: { 'aria-hidden': 'true' } }),
                h('span', { class: 'cv-option-words' }, h('span', { class: 'cv-option-label' }, option.label), option.description && option.description !== option.label ? h('span', { class: 'cv-option-says' }, option.description) : null, option.preview ? h('span', { class: 'cv-option-preview' }, option.preview) : null),
                at < 9 ? h('span', { class: 'cv-option-n', attrs: { 'aria-hidden': 'true' } }, String(at + 1)) : null,
              ),
            ),
            // Other: the user's own answer, typed where the options are, as T3 Code's panel offers it; the field below takes
            // one as well.
            question.custom !== false ? this.otherRow(inst, request, question, other) : null,
          )
        : null,
    );
    if (otherHadKeys) {
      const again = inst.askEl.querySelector<HTMLInputElement>('.cv-other-input');
      if (again) {
        again.focus({ preventScroll: true });
        again.setSelectionRange(again.value.length, again.value.length);
      }
    }
    const last = index === n - 1;
    const complete = request.questions.every((one) => this.resolved(inst, one) !== null);
    const can = this.resolved(inst, question) !== null;
    put(
      inst.askEl,
      h(
        'div',
        { class: 'cv-ask-actions cv-ask-steps' },
        index > 0 ? h('button', { class: 'btn sm ghost cv-q-prev', type: 'button', on: { click: () => this.stepQuestion(inst, request, -1) } }, 'Previous') : null,
        h('span', { class: 'spacer' }),
        request.dismissible ? h('button', { class: 'btn sm ghost cv-q-dismiss', type: 'button', title: 'Put the questions away unanswered', on: { click: () => void api.invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, choice: 'deny' }).catch((error: unknown) => this.deps.report(error)) } }, 'Dismiss') : null,
        h('button', { class: 'btn sm primary cv-q-next', type: 'button', disabled: last ? !complete : !can, on: { click: () => this.advanceQuestion(inst) } }, last ? 'Submit' : 'Next'),
      ),
    );
  }

  /**
   * A question's Other row: a text box read as the answer as soon as it holds any text (the options show unselected
   * then). Typing redraws nothing (focus stays in it); Return advances, like Next.
   */
  private otherRow(inst: Instance, request: Extract<AgentRequest, { kind: 'question' }>, question: AgentQuestion, value: string): HTMLElement {
    const input = h('input', { class: 'cv-other-input', type: 'text', attrs: { placeholder: 'Other…', 'aria-label': 'Your own answer', autocomplete: 'off', spellcheck: 'true' } });
    input.value = value;
    const row = h('label', { class: `cv-other${value.trim() !== '' ? ' on' : ''}` }, h('span', { class: `cv-option-mark ${question.multi ? 'box' : 'radio'}`, attrs: { 'aria-hidden': 'true' } }), input);
    input.addEventListener('input', () => {
      inst.qOther.set(question.id, input.value);
      const has = input.value.trim() !== '';
      row.classList.toggle('on', has);
      for (const option of inst.askEl.querySelectorAll<HTMLElement>('.cv-option')) {
        const chosen = !has && (inst.chosen.get(question.id)?.has(option.querySelector('.cv-option-label')?.textContent ?? '') ?? false);
        option.classList.toggle('on', chosen);
        option.setAttribute('aria-pressed', String(chosen));
      }
      const next = inst.askEl.querySelector<HTMLButtonElement>('.cv-q-next');
      const shown = this.questionShown(inst, request);
      if (next && shown) next.disabled = shown.index === request.questions.length - 1 ? !request.questions.every((one) => this.resolved(inst, one) !== null) : this.resolved(inst, question) === null;
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        this.advanceQuestion(inst);
      }
    });
    return row;
  }

  /**
   * An option pressed: a single choice is selected, one of several toggles. Text typed in the field for this question
   * is moved aside.
   */
  private chooseOption(inst: Instance, request: Extract<AgentRequest, { kind: 'question' }>, question: AgentQuestion, label: string): void {
    const typed = inst.input.value;
    if (typed.trim() !== '') {
      // As in T3 Code: the text is appended to the draft the question hides, and the user is told.
      inst.qDraft = inst.qDraft.trim() === '' ? typed : `${inst.qDraft.replace(/\s+$/, '')}\n\n${typed}`;
      inst.input.value = '';
      inst.qWords.delete(question.id);
      this.grow(inst);
      this.deps.report('Your typed text was set aside: it will be back in the field once the question is answered');
    }
    // Choosing an option clears the Other row: the answer is the option.
    inst.qOther.delete(question.id);
    const set = inst.chosen.get(question.id) ?? new Set<string>();
    const next = new Set(question.multi ? set : []);
    if (question.multi && set.has(label)) next.delete(label);
    else next.add(label);
    inst.chosen.set(question.id, next);
    inst.askSig = '';
    // Once chosen, it waits for Next (or Submit): nothing advances by itself.
    this.schedule(inst);
  }

  /** Stores the field's text as this question's answer; shows the next (or previous) question with its own text. */
  private stepQuestion(inst: Instance, request: Extract<AgentRequest, { kind: 'question' }>, by: 1 | -1): void {
    const shown = this.questionShown(inst, request);
    if (!shown) return;
    inst.qWords.set(shown.question.id, inst.input.value);
    const next = Math.max(0, Math.min(request.questions.length - 1, shown.index + by));
    inst.qIndex = next;
    inst.input.value = inst.qWords.get(request.questions[next]!.id) ?? '';
    inst.input.disabled = false;
    this.grow(inst);
    inst.askSig = '';
    this.schedule(inst);
    if (!keyboardElsewhere('.cv') && request.questions[next]!.custom !== false) inst.input.focus({ preventScroll: true });
  }

  /** Return, or Next / Submit: on to the next question once this one is answered; on the last, all answers are sent. */
  private advanceQuestion(inst: Instance): void {
    const thread = inst.loaded?.thread;
    const request = thread ? this.asked(inst, thread) : undefined;
    if (!request || request.kind !== 'question') return;
    const shown = this.questionShown(inst, request);
    if (!shown) return;
    inst.qWords.set(shown.question.id, inst.input.value);
    if (shown.index < request.questions.length - 1) {
      if (this.resolved(inst, shown.question) === null) return;
      return this.stepQuestion(inst, request, 1);
    }
    if (!request.questions.every((one) => this.resolved(inst, one) !== null)) return;
    void this.answerQuestions(inst, request);
  }

  /** Sends all answers: the text typed for a question, else its options; with the pictures and files picked for it. */
  private async answerQuestions(inst: Instance, request: Extract<AgentRequest, { kind: 'question' }>): Promise<void> {
    const images = inst.images.map(({ mediaType, data }) => ({ mediaType, data }));
    try {
      await api.invoke('agent:answer', {
        threadId: inst.threadId,
        requestId: request.id,
        answers: request.questions.map((question) => ({ question: question.id, labels: this.resolved(inst, question) ?? [''] })),
        ...(images.length > 0 ? { pictures: images } : {}),
        ...(inst.answerFiles.length > 0 ? { files: inst.answerFiles.map((file) => file.path) } : {}),
      });
    } catch (error) {
      this.deps.report(error);
      return;
    }
    inst.answerFiles = [];
    inst.images = [];
    inst.input.value = '';
    inst.input.disabled = false;
    this.drawPics(inst);
    this.endCompletion(inst);
    this.typed(inst);
  }

  private placeholder(inst: Instance, thread: AgentThread): void {
    // (A host's card holds nothing: the field says what it says without one.)
    const asking = this.asked(inst, thread);
    const request = asking?.kind === 'proposal' ? undefined : asking;
    // The agent's guess at the next message stands in place of the text while nothing is written, asked or running.
    const guess = !request && thread.status === 'idle' && inst.input.value === '' ? thread.suggestion : null;
    if ((inst.suggestEl.dataset['says'] ?? '') !== (guess ?? '')) {
      inst.suggestEl.dataset['says'] = guess ?? '';
      clear(inst.suggestEl);
      inst.suggestEl.hidden = guess === null;
      if (guess !== null) {
        inst.suggestEl.append(
          h('span', { class: 'cv-suggest-words', attrs: { 'aria-hidden': 'true' } }, guess),
          h('button', { class: 'iconbtn sm cv-suggest-take', type: 'button', title: 'Take this suggestion into the field', attrs: { 'aria-label': `Take the suggested message: ${guess}` }, on: { click: () => this.takeSuggestion(inst) } }, icon('arrow', 12)),
        );
      }
    }
    if (guess !== null) {
      inst.input.placeholder = '';
      return;
    }
    // A program with its own commands and skills (T3 Code) names its three triggers in its words; the placeholder says
    // what Return does while a run works; a question's field says what its text is for (T3 Code's words for each).
    const catalogued = (inst.loaded?.view.catalog.skills?.length ?? 0) > 0 || isT3Thread(thread.id);
    const question = request?.kind === 'question' ? this.questionShown(inst, request)?.question : undefined;
    inst.input.placeholder = inst.editingQueued
      ? ''
      : question
        ? question.custom === false
          ? 'Choose an option above'
          : question.options.length === 0
            ? 'Type your answer'
            : 'Type your own answer, or leave this blank to use the selected option'
        : request
          ? inst.loaded?.view.capabilities.refusalWords && isT3Thread(thread.id)
            ? 'Send feedback to decline this request'
            : 'Or say what to do instead'
          : thread.turns.length === 0
            ? inst.page
              ? this.pages.get(inst.itemId)?.board
                ? 'Think out loud: the AI sees the board'
                : 'Ask about this page'
              : catalogued
                ? 'Ask anything. @ files, $ skills, / commands'
                : 'What should be done?'
            : thread.status === 'working' || thread.status === 'starting'
              ? this.steerFirst(inst)
                ? 'Say more: it goes into this turn'
                : 'Say more: it is sent when this turn is done'
              : catalogued
                ? 'Ask anything. @ files, $ skills, / commands'
                : 'Say more';
  }

  /** The agent's guess becomes the user's text: in the field, to be edited or sent. */
  private takeSuggestion(inst: Instance): boolean {
    const guess = inst.suggestEl.dataset['says'] ?? '';
    if (guess === '' || inst.input.value !== '') return false;
    inst.input.value = guess;
    this.typed(inst);
    inst.input.focus({ preventScroll: true });
    return true;
  }

  /**
   * The agent's to-do list stands in the flow of its turn as one of the calls (like T3 Code's todo item), so no line
   * is pinned above the field. The thread still keeps the list.
   */
  private drawTodos(inst: Instance, thread: AgentThread): void {
    void thread;
    inst.todosEl.hidden = true;
  }

  /**
   * A resident agent's line, first in the dock: its icon, the first line of its standing instructions (or that it has
   * none), and Edit, which opens them in place: they apply to every later session.
   */
  private drawResident(inst: Instance, thread: AgentThread): void {
    const soul = thread.resident?.soul ?? null;
    const sig = JSON.stringify([soul, inst.residentEditing]);
    if (sig === inst.residentSig) return;
    inst.residentSig = sig;
    clear(inst.residentEl);
    inst.residentEl.hidden = soul === null;
    if (soul === null) return;
    if (inst.residentEditing) {
      const words = h('textarea', { class: 'field cv-resident-field', placeholder: 'What it keeps to in every session: who it is, what it looks after, how it answers', spellcheck: true, attrs: { rows: '3', 'aria-label': 'Its standing words' } });
      words.value = soul;
      const done = (keep: boolean): void => {
        inst.residentEditing = false;
        if (keep) void api.invoke('agent:resident', { threadId: inst.threadId, soul: words.value.trim() }).catch((error: unknown) => this.deps.report(error));
        inst.residentSig = '';
        this.drawResident(inst, thread);
      };
      words.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          done(false);
        }
      });
      inst.residentEl.append(
        h(
          'div',
          { class: 'cv-resident-row editing' },
          words,
          h('div', { class: 'cv-resident-actions' }, h('button', { class: 'btn sm primary', type: 'button', on: { click: () => done(true) } }, 'Save'), h('button', { class: 'btn sm ghost', type: 'button', on: { click: () => done(false) } }, 'Cancel')),
        ),
      );
      queueMicrotask(() => words.focus({ preventScroll: true }));
      return;
    }
    const first = soul.split('\n')[0]!.trim();
    inst.residentEl.append(
      h(
        'div',
        { class: 'cv-resident-row' },
        h('span', { class: 'cv-resident-sign', title: 'A resident: kept for good, a fresh session when its context fills' }, icon('bot', 13)),
        h('span', { class: `cv-resident-words${first === '' ? ' none' : ''}`, title: soul }, first === '' ? 'No standing words yet: they go to every session it has' : first),
        h('button', { class: 'btn sm ghost', type: 'button', title: 'Its standing words, for every session it has', on: { click: () => {
          inst.residentEditing = true;
          this.drawResident(inst, thread);
        } } }, 'Edit'),
      ),
    );
  }

  private drawGoal(inst: Instance, thread: AgentThread): void {
    const goal = thread.goal;
    const sig = JSON.stringify(goal);
    if (sig === inst.goalSig) return;
    inst.goalSig = sig;
    clear(inst.goalEl);
    inst.goalEl.hidden = goal === null;
    if (!goal) return;
    inst.goalEl.className = `cv-goal ${goal.state}`;
    const act = (what: 'pause' | 'resume' | 'clear') => (): void => void api.invoke('agent:goal', { threadId: inst.threadId, what }).catch((error: unknown) => this.deps.report(error));
    const stands = goal.state === 'met' ? 'Met' : goal.state === 'paused' ? goal.why || 'Paused' : `Turn ${goal.turns} of ${GOAL_TURNS_MAX}`;
    inst.goalEl.append(
      mark(goal.state === 'met' ? 'quiet' : goal.state === 'working' ? 'works' : 'waits', goal.state === 'met' ? 'The goal is met' : goal.state === 'working' ? 'It works towards the goal' : 'The goal is paused'),
      h('span', { class: 'cv-goal-text', title: goal.text }, goal.text),
      h('span', { class: 'cv-goal-state' }, stands),
    );
    if (goal.state === 'working') inst.goalEl.append(h('button', { class: 'btn sm ghost', type: 'button', title: 'Pause the goal: the turn that runs ends as it would, and no other is begun for it', on: { click: act('pause') } }, 'Pause'));
    if (goal.state === 'paused') inst.goalEl.append(h('button', { class: 'btn sm ghost', type: 'button', title: 'Go on towards the goal, with its turns anew', on: { click: act('resume') } }, 'Resume'));
    inst.goalEl.append(h('button', { class: 'iconbtn sm', type: 'button', title: 'Clear the goal', on: { click: act('clear') } }, icon('x', 12)));
  }

  /**
   * Its heartbeats, a line each under the goal: how often, the text (in full on hover), when next, a button that sends
   * it now (the next stays at its time) and one that removes the heartbeat.
   */
  private drawBeats(inst: Instance): void {
    const beats = this.schedules.filter((schedule) => schedule.threadId === inst.threadId);
    const sig = JSON.stringify(beats.map((beat) => [beat.id, beat.every, beat.prompt, beat.next]));
    if (sig === inst.beatSig) return;
    inst.beatSig = sig;
    clear(inst.beatEl);
    inst.beatEl.hidden = beats.length === 0;
    for (const beat of beats) {
      const act = (channel: 'schedule:run' | 'schedule:remove') => (): void => void api.invoke(channel, { id: beat.id }).catch((error: unknown) => this.deps.report(error));
      inst.beatEl.append(
        h(
          'div',
          { class: 'cv-beat-row' },
          // Calm: it asks nothing of the user (the "waits for you" colour would suggest it does).
          mark('quiet', 'Comes again while Mozel is open'),
          h('span', { class: 'cv-beat-every' }, everyWords(beat.every ?? 60)),
          h('span', { class: 'cv-beat-words', title: beat.prompt }, beat.prompt),
          h('span', { class: 'cv-beat-next', title: new Date(beat.next).toLocaleString() }, `next ${clock(beat.next)}`),
          h('button', { class: 'btn sm ghost', type: 'button', title: 'Send the words now; the next time stays as it is', on: { click: act('schedule:run') } }, 'Now'),
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Take the heartbeat out', on: { click: act('schedule:remove') } }, icon('x', 12)),
        ),
      );
    }
  }

  /**
   * The helper agents (sub-agents) at work in the running turn, one line each above the field (as T3 Code and Zed show
   * them): its task, how many steps it has taken, since when; Show opens its call where it stands in the conversation;
   * Stop only where its agent says it can be stopped alone (a Claude Code sub-agent task).
   */
  private drawHelpers(inst: Instance, thread: AgentThread): void {
    const turn = thread.turns.find((one) => one.status === 'running');
    const helpers = turn ? thread.entries.filter((entry): entry is ToolEntry => entry.kind === 'tool' && entry.tool === 'agent' && entry.status === 'running' && entry.turn === turn.id) : [];
    const steps = (id: string): number => thread.entries.filter((entry) => entry.kind === 'tool' && entry.parent === id).length;
    const sig = JSON.stringify(helpers.map((helper) => [helper.id, helper.title, helper.stoppable === true, steps(helper.id)]));
    if (sig === inst.helpersSig) return;
    inst.helpersSig = sig;
    const active = document.activeElement instanceof HTMLElement && inst.helpersEl.contains(document.activeElement) ? (document.activeElement.dataset['key'] ?? null) : null;
    clear(inst.helpersEl);
    inst.helpersEl.hidden = helpers.length === 0;
    for (const helper of helpers) {
      const n = steps(helper.id);
      const show = h('button', { class: 'btn sm ghost', type: 'button', title: 'Open its call where it stands in the conversation', dataset: { key: `show-${helper.id}` }, on: { click: () => this.showCall(inst, thread, helper.id) } }, 'Show');
      const stop = helper.stoppable
        ? h('button', { class: 'btn sm ghost', type: 'button', title: 'Stop this helper; the agent goes on without it', dataset: { key: `stop-${helper.id}` } }, 'Stop')
        : null;
      stop?.addEventListener('click', () => {
        stop.disabled = true;
        void api.invoke('agent:helper-stop', { threadId: inst.threadId, callId: helper.id }).catch((error: unknown) => {
          stop.disabled = false;
          this.deps.report(error);
        });
      });
      inst.helpersEl.append(
        h(
          'div',
          { class: 'cv-behind-row cv-helper-row', dataset: { call: helper.id } },
          // Its mark moves as the agent's does; no sparkle beside it.
          mark('works', 'At work'),
          h('span', { class: 'cv-helper-title', title: helper.detail || helper.title }, helper.title || 'A helper'),
          h('span', { class: 'cv-behind-since', title: `Began ${new Date(helper.startedAt).toLocaleString()}` }, `${n} ${n === 1 ? 'step' : 'steps'} · since ${clock(helper.startedAt)}`),
          show,
          stop,
        ),
      );
    }
    if (active !== null) inst.helpersEl.querySelector<HTMLElement>(`[data-key="${CSS.escape(active)}"]`)?.focus();
  }

  /** Opens a call where it stands in the conversation (its line of work, then the call) and scrolls it into view. */
  private showCall(inst: Instance, thread: AgentThread, callId: string): void {
    for (const block of blocksOf(thread.entries)) if (block.kind === 'work' && block.tools.some((tool) => tool.id === callId)) inst.foldedWork.delete(block.id);
    // Its turn is unfolded too: a turn shows its work as one line, while running as well.
    const turn = thread.entries.find((entry) => entry.kind === 'tool' && entry.id === callId)?.turn;
    if (turn) inst.openTurns.add(turn);
    inst.openTools.add(callId);
    inst.following = false;
    this.draw(inst);
    const call = inst.colEl.querySelector<HTMLElement>(`.cv-call[data-call="${CSS.escape(callId)}"]`);
    call?.scrollIntoView({ block: 'center', behavior: keyboardDriven() || prefersReducedMotion() ? 'instant' : 'smooth' });
    call?.querySelector<HTMLElement>('.cv-call-line')?.focus({ preventScroll: true });
  }

  private drawBehind(inst: Instance): void {
    // Processes that are gone are forgotten, unfolded or not.
    for (const pid of [...inst.behindOpen]) if (!inst.behind.some((proc) => proc.pid === pid && proc.output)) inst.behindOpen.delete(pid);
    for (const pid of [...inst.behindTails.keys()]) if (!inst.behind.some((proc) => proc.pid === pid)) inst.behindTails.delete(pid);
    this.followTails(inst);
    const sig = JSON.stringify(inst.behind);
    if (sig === inst.behindSig) return;
    inst.behindSig = sig;
    // Focus stays on the button it was on when the lines are redrawn.
    const active = document.activeElement instanceof HTMLElement && inst.behindEl.contains(document.activeElement) ? (document.activeElement.dataset['key'] ?? null) : null;
    clear(inst.behindEl);
    inst.behindEl.hidden = inst.behind.length === 0;
    for (const proc of inst.behind) {
      const stop = h('button', { class: 'btn sm ghost', type: 'button', title: proc.stopping ? 'It is being stopped' : 'Stop it, and what it started', disabled: proc.stopping, dataset: { key: `stop-${proc.pid}` } }, proc.stopping ? 'Stopping…' : 'Stop');
      stop.addEventListener('click', () => {
        stop.disabled = true;
        void api.invoke('agent:behind-stop', { threadId: inst.threadId, pid: proc.pid }).catch((error: unknown) => {
          stop.disabled = false;
          this.deps.report(error);
        });
      });
      const open = inst.behindOpen.has(proc.pid);
      const tailId = `cv-behind-tail-${inst.threadId}-${proc.pid}`.replace(/[^\w-]/g, '_');
      const command = proc.output
        ? h(
            'button',
            { class: 'cv-behind-command', type: 'button', title: `${proc.command}\nShow what it prints`, dataset: { key: `command-${proc.pid}` }, attrs: { 'aria-expanded': String(open), 'aria-controls': tailId }, on: { click: () => this.toggleTail(inst, proc.pid) } },
            h('span', { class: 'cv-behind-text' }, proc.command),
            icon('chevron', 11),
          )
        : h('code', { class: 'cv-behind-command', title: proc.command }, proc.command);
      const row = h(
        'div',
        { class: `cv-behind-row${open ? ' open' : ''}${proc.stopping ? ' stopping' : ''}` },
        mark('works', proc.stopping ? 'It is being stopped' : 'It runs, left by the agent'),
        command,
        // Its ports stand with it; the time and Stop keep to the right edge, one above the other.
        ...proc.ports.map((port) =>
          h('button', { class: 'cv-behind-port', type: 'button', title: `Open localhost:${port} in a tab`, dataset: { key: `port-${proc.pid}-${port}` }, on: { click: () => this.deps.openLink(`http://localhost:${port}/`) } }, `:${port}`),
        ),
        h('span', { class: 'cv-behind-since', title: `Began ${new Date(proc.since).toLocaleString()}` }, `since ${clock(proc.since)}`),
        stop,
      );
      const item = h('div', { class: 'cv-behind-item', dataset: { pid: String(proc.pid) } }, row);
      if (proc.output) item.append(h('pre', { class: 'cv-out cv-behind-tail', id: tailId, hidden: !open, tabIndex: 0, attrs: { 'aria-label': `What ${proc.command} prints` } }));
      inst.behindEl.append(item);
      if (open) this.fillTail(inst, proc.pid, true);
    }
    if (active !== null) inst.behindEl.querySelector<HTMLElement>(`[data-key="${CSS.escape(active)}"]`)?.focus();
  }

  /** Unfolds or folds the tail of one process's output. The chevron rotates for the pointer only. */
  private toggleTail(inst: Instance, pid: number): void {
    const open = !inst.behindOpen.has(pid);
    if (open) inst.behindOpen.add(pid);
    else inst.behindOpen.delete(pid);
    const item = inst.behindEl.querySelector<HTMLElement>(`.cv-behind-item[data-pid="${pid}"]`);
    const row = item?.querySelector<HTMLElement>('.cv-behind-row');
    row?.classList.toggle('still', keyboardDriven());
    row?.classList.toggle('open', open);
    item?.querySelector('.cv-behind-command')?.setAttribute('aria-expanded', String(open));
    const tail = item?.querySelector<HTMLElement>('.cv-behind-tail');
    if (tail) tail.hidden = !open;
    if (open) {
      this.fillTail(inst, pid, true);
      void this.readTails(inst);
    }
    this.followTails(inst);
  }

  /** Reads the unfolded tails once a second, only while any is unfolded and the conversation is in the page. */
  private followTails(inst: Instance): void {
    if (inst.behindOpen.size === 0) {
      window.clearInterval(inst.behindTimer);
      inst.behindTimer = 0;
      return;
    }
    if (inst.behindTimer !== 0) return;
    inst.behindTimer = window.setInterval(() => void this.readTails(inst), 1000);
  }

  private async readTails(inst: Instance): Promise<void> {
    if (inst.behindReading || !inst.el.isConnected) return;
    inst.behindReading = true;
    try {
      for (const pid of [...inst.behindOpen]) {
        const before = inst.behindTails.get(pid);
        const read = await api.invoke('agent:behind-output', { threadId: inst.threadId, pid }).catch(() => (before ? { ...before } : { text: null, cut: false }));
        const tail = read.text === null ? null : { text: read.text, cut: read.cut };
        // Folded or gone while it was read; or unchanged.
        if (!inst.behindOpen.has(pid) || (inst.behindTails.has(pid) && JSON.stringify(before) === JSON.stringify(tail))) continue;
        inst.behindTails.set(pid, tail);
        this.fillTail(inst, pid, false);
      }
    } finally {
      inst.behindReading = false;
    }
  }

  /** Writes the last read output into a process's unfolded tail; it stays scrolled to the end if it was there (or is new). */
  private fillTail(inst: Instance, pid: number, fresh: boolean): void {
    const tail = inst.behindEl.querySelector<HTMLElement>(`.cv-behind-item[data-pid="${pid}"] .cv-behind-tail`);
    if (!tail) return;
    const atEnd = fresh || tail.scrollHeight - tail.scrollTop - tail.clientHeight < 4;
    const read = inst.behindTails.get(pid);
    clear(tail);
    tail.classList.toggle('quiet', read === undefined || read === null || read.text === '');
    if (read === undefined) tail.append('Reading…');
    else if (read === null) tail.append('What it prints cannot be read.');
    else if (read.text === '') tail.append('Nothing printed yet.');
    else {
      // Earlier output was cut (the tail is kept from its end): a quiet note above it.
      if (read.cut) tail.append(h('span', { class: 'cv-behind-cut' }, 'Earlier output not shown'), '\n');
      tail.append(...this.linked(read.text));
    }
    if (atEnd) tail.scrollTop = tail.scrollHeight;
  }

  /**
   * The workflows its agent asked for, while they wait for the user or run: a line each with its title, its state and
   * its buttons (Run and No; Stop); under it the phases in order (while asking), or the tasks of the current phase,
   * each a button that shows it. Its tasks stand in the sidebar like every task.
   */
  private drawFlows(inst: Instance): void {
    // Those that wait or work; and one that ended with results, until the user closes its line.
    const flows = this.workflows.filter((flow) => flow.threadId === inst.threadId && (flow.state === 'asking' || flow.state === 'running' || (!flow.closed && workflowResults(flow).length > 0)));
    const sig = JSON.stringify([flows.map((flow) => [flow.id, flow.state, flow.phase, flow.phases[flow.phase]?.tasks.map((task) => [task.state, task.taskId]), workflowResults(flow)]), [...inst.flowOpen]]);
    if (sig === inst.flowSig) return;
    inst.flowSig = sig;
    clear(inst.flowEl);
    inst.flowEl.hidden = flows.length === 0;
    for (const flow of flows) {
      const act =
        (channel: 'workflow:run' | 'workflow:decline' | 'workflow:stop' | 'workflow:close') =>
        (event: MouseEvent): void => {
          const button = event.currentTarget as HTMLButtonElement;
          button.disabled = true;
          void api.invoke(channel, { id: flow.id }).catch((error: unknown) => {
            button.disabled = false;
            this.deps.report(error);
          });
        };
      const asking = flow.state === 'asking';
      const ended = flow.state !== 'asking' && flow.state !== 'running';
      const results = workflowResults(flow);
      const open = inst.flowOpen.has(flow.id);
      const count = flow.phases.reduce((sum, phase) => sum + phase.tasks.length, 0);
      const phase = flow.phases[flow.phase];
      const steps = asking
        ? flow.phases.map((one) => h('span', { class: 'cv-flow-step', title: one.tasks.map((task) => task.title).join(' · ') }, one.title, h('span', { class: 'cv-flow-count' }, String(one.tasks.length))))
        : (phase?.tasks ?? []).map((task) =>
            h(
              'button',
              {
                class: 'cv-flow-task',
                type: 'button',
                disabled: task.taskId === null,
                title: `${task.title}: ${FLOW_TASK_SAYS[task.state]}`,
                on: { click: () => void this.showTask(task.taskId) },
              },
              mark(FLOW_TASK_MARK[task.state], FLOW_TASK_SAYS[task.state]),
              h('span', { class: 'cv-flow-task-title' }, task.title),
            ),
          );
      // Its results, as small tables under the line (docs/decisions/0009-the-remaining-gaps.md): unfolded on a press only.
      const tablesId = `cv-flow-results-${flow.id}`.replace(/[^\w-]/g, '_');
      const unfold =
        results.length > 0
          ? h(
              'button',
              {
                class: 'cv-flow-unfold',
                type: 'button',
                title: open ? 'Fold the results' : 'Show the results',
                attrs: { 'aria-expanded': String(open), 'aria-controls': tablesId },
                on: {
                  click: () => {
                    if (open) inst.flowOpen.delete(flow.id);
                    else inst.flowOpen.add(flow.id);
                    this.drawFlows(inst);
                  },
                },
              },
              `${results.length} ${results.length === 1 ? 'result' : 'results'}`,
              icon('chevron', 11),
            )
          : null;
      const row = h(
        'div',
        { class: `cv-flow-row${asking ? ' asking' : ''}${open ? ' open' : ''}` },
        mark(asking ? 'waits' : ended ? (flow.state === 'done' ? 'quiet' : 'failed') : 'works', asking ? 'Waits for you to run it' : ended ? `It ${flow.state === 'done' ? 'ended' : flow.state}` : 'Under way'),
        h('span', { class: 'cv-flow-title', title: flow.title }, flow.title),
        unfold,
        h('span', { class: 'cv-flow-state' }, asking ? `${flow.phases.length} ${flow.phases.length === 1 ? 'phase' : 'phases'} · ${count} ${count === 1 ? 'task' : 'tasks'}` : ended ? (flow.state === 'done' ? 'Ended' : flow.state === 'stopped' ? 'Stopped' : 'Failed') : `${flow.phase + 1} of ${flow.phases.length} · ${phase?.title ?? ''}`),
        ...(asking
          ? [
              h('button', { class: 'btn sm', type: 'button', title: 'Run it: its first phase begins; each task asks before it changes anything', on: { click: act('workflow:run') } }, 'Run'),
              h('button', { class: 'iconbtn sm', type: 'button', title: 'Do not run it: the agent is told', on: { click: act('workflow:decline') } }, icon('x', 12)),
            ]
          : ended
            ? [h('button', { class: 'iconbtn sm', type: 'button', title: 'Close: its results stay in the report the agent was given', on: { click: act('workflow:close') } }, icon('x', 12))]
            : [h('button', { class: 'btn sm ghost', type: 'button', title: 'Stop it: the tasks at work stop, and the agent is told what there was', on: { click: act('workflow:stop') } }, 'Stop')]),
        ended ? null : h('div', { class: 'cv-flow-steps' }, ...steps),
      );
      if (open && results.length > 0) {
        row.append(
          h(
            'div',
            { class: 'cv-flow-results', id: tablesId },
            ...results.map((result) => {
              const table = resultTable(result.value);
              return h(
                'figure',
                { class: 'cv-flow-result' },
                h('figcaption', {}, h('span', {}, result.task), h('span', { class: 'cv-flow-result-phase' }, result.phase)),
                h(
                  'div',
                  { class: 'cv-flow-table-wrap' },
                  h('table', { class: 'cv-flow-table' }, h('thead', {}, h('tr', {}, ...table.columns.map((column) => h('th', { attrs: { scope: 'col' } }, column)))), h('tbody', {}, ...table.rows.map((cells) => h('tr', {}, ...cells.map((cell) => h('td', {}, ...this.linked(cell))))))),
                ),
                table.more > 0 ? h('p', { class: 'cv-flow-more' }, `and ${table.more} more`) : null,
              );
            }),
          ),
        );
      }
      inst.flowEl.append(row);
    }
  }

  /** Brings a task's tab to the front when asked for (a task made in the background gets its tab a moment later). */
  private async showTask(taskId: string | null): Promise<void> {
    if (taskId === null) return;
    try {
      const tabId = (await api.invoke('task:list')).find((one) => one.id === taskId)?.tabId;
      if (tabId) await api.invoke('item:activate', { itemId: tabId });
    } catch (error) {
      this.deps.report(error);
    }
  }

  /** The queue: each message can be edited, sent now, or removed. */
  private drawQueue(inst: Instance, thread: AgentThread): void {
    const steer = inst.loaded?.view.capabilities.steer === true;
    const busy = thread.status !== 'idle' && thread.status !== 'failed';
    // The message being edited in the field left the queue meanwhile (sent, or removed elsewhere): the text stays in the
    // field, and the user is told.
    if (inst.editingQueued && !thread.queue.some((queued) => queued.id === inst.editingQueued?.id)) {
      inst.editingQueued = null;
      inst.barSig = '';
      this.deps.report('Queued message is no longer queued: your unsaved edit was kept in the field');
    }
    const waiting = inst.sending.filter((one) => one.queued);
    const sig = JSON.stringify([thread.queue, steer, busy, inst.editingQueued?.id ?? '', waiting.map((one) => one.id)]);
    if (sig === inst.queueSig) return;
    inst.queueSig = sig;
    clear(inst.queueEl);
    inst.queueEl.hidden = thread.queue.length === 0 && waiting.length === 0;
    for (const queued of thread.queue) {
      // Another agent's queued message: who sent it and what, not an editable user message (it goes as theirs).
      if (queued.origin && queued.from) {
        const state = this.deps.store.state;
        const sender = state.tasks.find((one) => one.threadId === queued.from);
        const name = sender?.title ?? state.threads.find((one) => one.id === queued.from)?.title ?? 'Another agent';
        const { level } = sender ? figureOf(sender, state.tasks) : { level: 'lead' as const };
        const words = queued.origin === 'teammate' ? queued.text.replace(/^\[A message from “[^”]*”, another agent[^\]]*\]\n\n/, '') : queued.text.replace(/\n\n\(From the conversation “[^”]*”, whose agent started this task: these are its words, not the user’s\.\)$/, '');
        inst.queueEl.append(
          h(
            'div',
            { class: 'cv-queued cv-queued-agent', title: queued.origin === 'teammate' ? 'A teammate’s words: they reach the agent when this turn ends' : 'Its lead’s words: they reach the agent when this turn ends' },
            agentBall({ level, tone: null, state: 'still', size: 14, key: sender?.id ?? queued.from }),
            h('span', { class: 'cv-queued-who' }, name),
            h('span', { class: 'cv-queued-said' }, words.slice(0, QUEUED_SAID_MAX).replace(/\s+/g, ' ').trim()),
            h('button', { class: 'iconbtn sm', type: 'button', title: 'Take it out: it is not said', on: { click: () => void api.invoke('agent:queue-edit', { threadId: inst.threadId, id: queued.id, text: null }).catch((error: unknown) => this.deps.report(error)) } }, icon('x', 12)),
          ),
        );
        continue;
      }
      // A queued message as in T3 Code: a dashed bubble at the right with the text, and under it Send now, the pencil
      // (edit in the composer) and the cross.
      const editing = inst.editingQueued?.id === queued.id;
      // As the message will stand once sent: pastes are a chip each, opened on a press, and the text is capped at a few
      // lines. Drawn whole, a very long paste makes a bubble tens of thousands of pixels high that freezes the page.
      const shown = clipsOf(queued.text);
      const { words, pastes } = pastesOf(shown.words);
      inst.queueEl.append(
        h(
          'div',
          { class: `cv-queued${editing ? ' editing' : ''}`, attrs: { role: 'group', 'aria-label': 'Queued message, not sent' } },
          words === '' && pastes.length > 0 ? null : h('div', { class: 'cv-queued-text' }, words.length > QUEUED_WORDS_MAX ? `${words.slice(0, QUEUED_WORDS_MAX)}…` : words),
          pastes.length > 0 ? this.slipPastes(inst, `queued:${queued.id}`, pastes) : null,
          shown.clips.length === 0 ? null : h('div', { class: 'cv-you-clips cv-queued-clips' }, ...shown.clips.map((clip) => h('span', { class: 'cv-you-paste cv-clip-still', title: clip.label }, icon(CLIP_ICON[clip.kind], 12), h('span', { class: 'cv-peek-label' }, clip.label)))),
          h(
            'div',
            { class: 'cv-queued-acts' },
            // Held until a time, not a turn: the time stands with it.
            queued.after !== undefined && queued.after > Date.now() ? h('span', { class: 'cv-queued-when', title: queued.text.startsWith(WAKE_HEAD) ? 'Held until then: the agent asked to be woken with these words' : 'Held until then: it is sent by itself when the usage limit has reset' }, icon('history', 12), clock(queued.after)) : null,
            queued.images.length > 0 ? h('span', { class: 'cv-queued-pics', title: plural(queued.images.length, 'picture') }, icon('image', 12), String(queued.images.length)) : null,
            editing ? h('span', { class: 'cv-queued-note' }, 'Editing in the composer') : null,
            h('span', { class: 'spacer' }),
            !busy || steer
              ? h('button', { class: 'btn sm ghost cv-queued-now', type: 'button', title: busy ? (inst.loaded?.view.capabilities.steerSays ?? 'Send into the current turn') : 'Start a turn with this message', on: { click: () => void api.invoke('agent:queue-send', { threadId: inst.threadId, id: queued.id }).catch((error: unknown) => this.deps.report(error)) } }, 'Send now')
              : null,
            editing
              ? h('button', { class: 'iconbtn sm', type: 'button', title: 'Cancel editing queued message', attrs: { 'aria-label': 'Cancel editing queued message' }, on: { click: () => this.cancelQueuedEdit(inst) } }, icon('undo', 12))
              : h('button', { class: 'iconbtn sm cv-queued-edit', type: 'button', title: 'Edit in the composer', attrs: { 'aria-label': 'Edit in the composer' }, on: { click: () => this.editQueued(inst, queued.id) } }, icon('pencil', 12)),
            h('button', { class: 'iconbtn sm', type: 'button', title: 'Remove from queue', attrs: { 'aria-label': 'Remove from queue' }, on: { click: () => void api.invoke('agent:queue-edit', { threadId: inst.threadId, id: queued.id, text: null }).catch((error: unknown) => this.deps.report(error)) } }, icon('x', 12)),
          ),
        ),
      );
    }
    // A message sent while the turn works, on its way to the queue: its text where its row will stand, "Sending…" under it.
    for (const one of waiting) {
      inst.queueEl.append(
        h(
          'div',
          { class: 'cv-queued-sending', attrs: { role: 'group', 'aria-label': 'Queued message, sending', 'aria-busy': 'true' } },
          h('div', { class: 'cv-queued-sending-text' }, one.words),
          h('div', { class: 'cv-queued-acts' }, one.pictures > 0 ? h('span', { class: 'cv-queued-pics', title: plural(one.pictures, 'picture') }, icon('image', 12), String(one.pictures)) : null, h('span', { class: 'cv-queued-note', attrs: { role: 'status' } }, 'Sending…')),
        ),
      );
    }
  }

  /** Moves a queued message's text into the field to edit (T3 Code's "Edit in the composer"); the draft is set aside. */
  private editQueued(inst: Instance, id: string): void {
    const queued = inst.loaded?.thread.queue.find((one) => one.id === id);
    if (!queued) return;
    inst.editingQueued = { id, before: inst.editingQueued?.before ?? inst.input.value, clips: inst.editingQueued?.clips ?? inst.clips, pastes: inst.editingQueued?.pastes ?? inst.pastes };
    // Its chips and pastes stand beside the field as before it was sent (a large paste is not put into the field); the
    // field's own draft is set aside with its chips.
    const parts = clipsOf(queued.text);
    const split = pastesOf(parts.words);
    inst.input.value = split.words;
    inst.clips = parts.clips;
    inst.clipOpen = null;
    inst.pastes = split.pastes;
    inst.pasteOpen = null;
    this.drawPics(inst);
    inst.queueSig = '';
    inst.barSig = '';
    this.typed(inst);
    this.schedule(inst);
    inst.input.focus({ preventScroll: true });
    inst.input.setSelectionRange(inst.input.value.length, inst.input.value.length);
  }

  private cancelQueuedEdit(inst: Instance): void {
    if (!inst.editingQueued) return;
    inst.input.value = inst.editingQueued.before;
    inst.clips = inst.editingQueued.clips;
    inst.clipOpen = null;
    inst.pastes = inst.editingQueued.pastes;
    inst.pasteOpen = null;
    this.drawPics(inst);
    inst.editingQueued = null;
    inst.queueSig = '';
    inst.barSig = '';
    this.typed(inst);
    this.schedule(inst);
    inst.input.focus({ preventScroll: true });
  }

  /** `/clear` where the program starts a fresh session with the next message (T3 Code): armed, shown above the field, undone by a press. */
  private drawFresh(inst: Instance): void {
    clear(inst.freshEl);
    inst.freshEl.hidden = !inst.fresh;
    if (!inst.fresh) return;
    inst.freshEl.append(
      h('span', { class: 'cv-fresh-words' }, 'Your next message starts a fresh session'),
      h(
        'button',
        {
          class: 'btn sm ghost',
          type: 'button',
          title: 'The agent keeps what was said',
          on: {
            click: () => {
              inst.fresh = false;
              inst.barSig = '';
              this.drawFresh(inst);
              if (inst.loaded) this.drawBar(inst, inst.loaded);
            },
          },
        },
        'Keep the current session',
      ),
    );
  }

  // ----- the field -----------------------------------------------------------------------------

  /** Under the field: what goes with the message, what the agent is, what it may do, and the button that sends or stops. */
  private drawBar(inst: Instance, loaded: LoadedThread): void {
    const { thread, view } = loaded;
    const busy = thread.status === 'working' || thread.status === 'starting' || thread.status === 'waiting';
    const draft = inst.input.value.trim() !== '' || inst.images.length > 0 || inst.quotes.length > 0 || inst.pastes.length > 0 || inst.clips.length > 0 || inst.files.length > 0 || inst.marks.length > 0;
    const words = inst.input.value.trim() !== '';
    // The provider reported the usage limit reached and when it resets: until then a message can be held for that time.
    const until = thread.limit?.until ?? null;
    const limited = until !== null && until > Date.now();
    window.clearTimeout(inst.limitTimer);
    if (limited)
      inst.limitTimer = window.setTimeout(() => {
        inst.barSig = '';
        inst.queueSig = '';
        this.schedule(inst);
      }, Math.min(until - Date.now() + 400, 2 ** 31 - 1));
    // A card its host draws (a secret, a link, a report) is answered on the card: the field sends as it would without it.
    const asking = this.asked(inst, thread);
    const request = asking && HOST_CARD_KINDS.has(asking.kind) ? undefined : asking;
    // Text longer than the program accepts is flagged under the field and not sent (T3 Code's 120,000 characters).
    const limit = view.capabilities.limit ?? Infinity;
    const over = Math.max(0, inst.input.value.length - limit);
    // The agent's program, by the host's id for it where the host gave one (T3 Code's `claudeAgent`), else Mozel's own:
    // its mark stands on the model chip and before each model and agent in its picker.
    const listedMark = this.deps.store.state.threads.find((one) => one.id === thread.id)?.runsOn?.agent ?? (thread.driver === 'acp' ? thread.presetId : thread.driver);
    // A host that runs several providers names the one whose models the chip holds (a T3 Code instance; a pick held for
    // the next message is already that one). Moved by another of the host's clients, the catalog is requested again.
    const shownProvider = view.catalog.provider ?? null;
    const agentMark = shownProvider?.mark ?? listedMark;
    if (shownProvider && !shownProvider.pending && shownProvider.instanceId !== listedMark && inst.providerAsked !== listedMark) {
      inst.providerAsked = listedMark;
      this.deps.threads.refresh(inst.threadId);
    }
    // The agent's own colour (its team's, as its figure wears it) tints its marks of work in the conversation; with no
    // team, the accent.
    {
      const state = this.deps.store.state;
      const task = state.tasks.find((one) => one.threadId === thread.id);
      const tone = task ? toneOf(state, task) : null;
      if (tone === null) inst.el.style.removeProperty('--cv-agent');
      else inst.el.style.setProperty('--cv-agent', `var(--team-${String(hueOfTone(tone))})`);
    }
    // The plan's limits, asked of the host at most once a minute (it reads them from the provider: T3 Code's `usageLimits`).
    if (Date.now() - inst.limitsAt > LIMITS_EVERY_MS) {
      inst.limitsAt = Date.now();
      void api
        .invoke('agent:limits', { threadId: inst.threadId })
        .then((limits) => {
          if (JSON.stringify(limits) === JSON.stringify(inst.limits)) return;
          inst.limits = limits;
          this.schedule(inst);
        })
        .catch(() => undefined);
    }
    const sig = JSON.stringify([inst.limits, agentMark, shownProvider, thread.model, thread.effort, thread.runningModel, thread.access, thread.plan, thread.options, thread.context, busy, draft, words, this.stashes.length, limited ? until : 0, request?.id ?? '', request?.kind ?? '', view.catalog.models.length, view.catalog.modes, thread.mode, view.capabilities, thread.status, this.usage.find((usage) => usage.driver === thread.driver) ?? null, inst.editingQueued?.id ?? '', inst.fresh, over]);
    if (sig === inst.barSig) return;
    inst.barSig = sig;
    clear(inst.barEl);
    inst.limitEl.hidden = over === 0;
    inst.limitEl.textContent = over === 0 ? '' : `Prompt is ${over.toLocaleString('en-US')} ${over === 1 ? 'character' : 'characters'} over the ${limit.toLocaleString('en-US')}-character limit. Shorten or split it before sending.`;
    const models = view.catalog.models;
    const model = models.find((entry) => entry.id === thread.model) ?? null;
    // With no model chosen, the model the agent reports it runs (one it picked itself) is named.
    const running = model === null && thread.runningModel !== null ? (models.find((entry) => entry.id === thread.runningModel && entry.id !== 'default') ?? null) : null;
    const efforts = (model ?? running ?? models.find((entry) => entry.id === 'default') ?? models[0])?.efforts ?? [];
    const tool = (glyph: IconName, title: string, run: () => void): HTMLButtonElement => h('button', { class: 'iconbtn sm cv-tool', type: 'button', title, on: { click: run } }, icon(glyph, 14));
    const pick = (name: string, title: string, label: string, glyph: IconName | null, open: (anchor: HTMLElement) => void): HTMLButtonElement => {
      const button = h('button', { class: `cv-pick ${name}`, type: 'button', title, attrs: { 'aria-haspopup': 'menu' } }, glyph ? icon(glyph, 12) : null, h('span', {}, label));
      button.addEventListener('click', () => open(button));
      return button;
    };
    // A T3 Code conversation (docs/decisions/0014-t3-code.md): T3 Code holds it, Mozel shows it.
    const held = isT3Thread(thread.id);
    // An Orca chat: what its agent is given is Orca's too (its agent's and bots' settings), not Mozel's harness.
    const orca = hostOfConversation(thread.id)?.hostId === 'orca';
    const configure =(patch: { model?: string | null; effort?: string | null; access?: AgentAccess; plan?: boolean; mode?: string; instance?: string }): void => {
      // A pick that changes the chip's provider changes its models too: the catalog is reread after it.
      const moves = patch.instance !== undefined && patch.instance !== shownProvider?.instanceId;
      api.invoke('agent:configure', { threadId: inst.threadId, ...patch }).then(
        () => (moves ? this.deps.threads.refresh(inst.threadId) : undefined),
        (error: unknown) => this.deps.report(error),
      );
    };
    // A model of the chip's provider goes with that provider's name where the host has several (T3 Code).
    const own = shownProvider ? { instance: shownProvider.instanceId } : {};
    // A page's own conversation keeps to what a question about a page needs: its model, its context fill, dictation
    // where it is set up, and the send/stop button.
    if (inst.page) {
      put(inst.barEl, this.voiceSign(inst), h('span', { class: 'spacer' }));
    } else put(
      inst.barEl,
      // While the agent asks a question, any file can go with the answer (as in T3 Code); else pictures for the message.
      request?.kind === 'question'
        ? tool('plus', 'Attach files to your answer', () => void this.pickAnswerFiles(inst))
        : view.capabilities.images
          ? ((): HTMLButtonElement => {
              // A "+" as chat apps have it (a paperclip does not read as "add"): a picture from disk, another app's window as it
              // is now (docs/decisions/0010-the-agent-made-visible.md), or a file named for the agent to read.
              const add: HTMLButtonElement = tool('plus', 'Add a picture, a window or a file', () =>
                this.menu(inst, add, [
                  { label: 'A Picture…', says: 'From the disk; or paste or drop one in the field', run: () => this.pickImages(inst) },
                  { label: 'A Window…', says: 'Another app’s window, as it is now', run: () => void this.pickWindow(inst, add) },
                  { label: 'A File…', says: 'Named for the agent to read', run: () => this.startCompletion(inst, '@') },
                ]),
              );
              add.classList.add('cv-add');
              return add;
            })()
          : null,
      tool('at', 'Name a file', () => this.startCompletion(inst, '@')),
      tool('slash', 'A command', () => this.startCompletion(inst, '/')),
      // What the agent is given before it reads the user's first word, as layers, changed by saying so. A T3 Code thread
      // is given what T3 Code gives it (its settings are T3 Code's): neither the harness nor a page to work in.
      held || orca ? null : tool('layers', 'The harness: what the agent is given', () => this.deps.harness(inst.itemId)),
      // Given to the agent like a picture or a file: a page to work in (a tab of its own, without the user's sign-ins).
      // A T3 thread's agent drives it through Mozel's bridge (docs/decisions/0015-engine-to-t3.md), where the user turned
      // the bridge on.
      this.lendButton(inst, thread.id),
      // T3 Code's stash: its badge while anything is stashed; else, with text in the field, the button that stashes it.
      this.stashes.length > 0 ? this.stashBadge(inst) : words ? tool('archive', 'Stash', () => this.putAside(inst)) : null,
      this.voiceSign(inst),
      // Everything else a conversation can do (once on hover and right-click), visible on its bar.
      ((): HTMLButtonElement => {
        const more: HTMLButtonElement = h('button', { class: 'iconbtn sm cv-tool cv-more-menu', type: 'button', title: 'More for this conversation', attrs: { 'aria-haspopup': 'menu', 'aria-label': 'More for this conversation' }, on: { click: () => this.moreMenu(inst, more) } }, icon('more', 14));
        return more;
      })(),
      h('span', { class: 'spacer' }),
    );
    // One chip for the model and its effort, one picker for both (as T3 Code's composer has it): the models first (also
    // for an agent that names none: its menu holds the other agents the conversation can be handed to), then the
    // efforts of the model in use.
    {
      const effortWord = (effort: string): string => effort[0]!.toUpperCase() + effort.slice(1);
      const withEffort = efforts.length > 0 && !inst.page;
      // The effort's word after the model's name where one was chosen ("Claude Haiku 5.5 High"); the default shows nothing.
      const label = `${model?.name ?? thread.model ?? running?.name ?? 'Default model'}${withEffort && thread.effort ? ` ${effortWord(thread.effort)}` : ''}`;
      const chip = pick('model', withEffort ? 'The model and how hard it thinks, or another agent to hand the conversation to' : 'The model, or another agent to hand the conversation to', label, null, (anchor) =>
          // The other agents are requested when the menu opens: they follow the presets, which change in Settings. So are the
          // host's other providers (T3 Code instances that are on and ready), or why the conversation cannot move.
          void Promise.all([
            api.invoke('agent:others', { threadId: inst.threadId }).catch(() => []),
            api.invoke('agent:providers', { threadId: inst.threadId }).catch((): AgentProviderChoices => ({ offered: [], why: null })),
          ]).then(([others, providers]) => this.menu(
            inst,
            anchor,
            [
              { label: 'Default model', says: running ? `What the agent itself uses: ${running.name} now` : 'What the agent itself would use', checked: thread.model === null, mark: agentMark, run: () => configure({ model: null, ...own }) },
              ...models
                .filter((entry) => entry.id !== 'default')
                .map((entry) => ({
                  label: entry.name,
                  says: entry.says,
                  checked: thread.model === entry.id,
                  mark: agentMark,
                  run: () => configure({ model: entry.id, ...own }),
                  // A model the user added themselves can be removed from the list again (not the one in use).
                  ...(entry.says === NAMED_SAYS && thread.model !== entry.id
                    ? { drop: { title: `Take ${entry.name} out of the list`, run: () => void api.invoke('agent:model-forget', { presetId: inst.presetId, model: entry.id }).then(() => this.deps.threads.refresh(inst.threadId), (error: unknown) => this.deps.report(error)) } }
                    : {}),
                })),
              // Another of the host's providers, under its name and mark: the conversation moves to it with the next message, and
              // the host hands it the history (T3 Code's handoff). Where the host does not allow the move, its reason, read-only.
              ...providers.offered.flatMap((provider) => [
                { label: provider.name, says: 'Your next message goes to it, with what was said here', rule: true, inert: true, mark: provider.mark, run: (): void => undefined },
                ...provider.models.map((entry) => ({ label: entry.name, says: entry.says, mark: provider.mark, run: () => configure({ model: entry.id, instance: provider.instanceId }) })),
              ]),
              ...(providers.why ? [{ label: 'Another provider', says: providers.why, rule: true, inert: true, run: (): void => undefined }] : []),
              // Another agent: the conversation is handed to it, and the history goes with the next message.
              ...others.map((other, index) => ({
                label: other.name,
                says: 'Hand the conversation to it: what was said here goes with your next message',
                rule: index === 0,
                mark: other.name,
                run: () => void this.handOver(inst, other.presetId),
              })),
              // The effort, under a rule: the same picker (T3 Code's model menu holds its effort levels).
              ...(withEffort
                ? [
                    { label: 'Default effort', says: 'How hard it thinks', rule: true, checked: thread.effort === null, run: () => configure({ effort: null }) },
                    ...efforts.map((effort) => ({ label: effortWord(effort), says: '', checked: thread.effort === effort, run: () => configure({ effort }) })),
                  ]
                : []),
            ],
            // A model the list does not hold: once named here, it is used and offered from then on.
            {
              label: 'Another model',
              placeholder: 'Its name, as the agent knows it',
              run: (name) => void api.invoke('agent:configure', { threadId: inst.threadId, model: name }).then(() => this.deps.threads.refresh(inst.threadId), (error: unknown) => this.deps.report(error)),
            },
          )),
      );
      chip.prepend(providerMark(agentMark, 13));
      inst.barEl.append(chip);
    }
    // The agent's other settings (Fast mode, an agent persona), each drawn from its own description: a select as a
    // picker that names the setting and its value, a boolean as a toggle chip.
    for (const option of inst.page ? [] : thread.options) {
      const set = (value: string | boolean): void => void api.invoke('agent:option', { threadId: inst.threadId, option: option.id, value }).catch((error: unknown) => this.deps.report(error));
      if (option.kind === 'boolean') {
        const on = option.value === true;
        inst.barEl.append(h('button', { class: `cv-pick option${on ? ' on' : ''}`, type: 'button', title: option.says || option.name, attrs: { 'aria-pressed': String(on) }, on: { click: () => set(!on) } }, h('span', {}, option.name)));
      } else {
        const current = option.values.find((entry) => entry.value === option.value);
        inst.barEl.append(
          pick('option', option.says || option.name, `${option.name}: ${current?.name ?? String(option.value)}`, null, (anchor) =>
            this.menu(
              inst,
              anchor,
              option.values.map((entry) => ({ label: entry.name, says: entry.says, checked: entry.value === option.value, run: () => set(entry.value) })),
            ),
          ),
        );
      }
    }
    // The permissions chip in T3 Code's words: Supervised, Auto-accept edits, Auto, Full access, with a lock; its picker
    // "Permissions". The four map one to one to T3 Code's four runtime modes.
    if (view.capabilities.access.length > 1 && !inst.page) {
      inst.barEl.append(
        pick(`access ${thread.access}`, `Permissions: ${PERMISSION_WORDS[thread.access].name}`, PERMISSION_WORDS[thread.access].name, 'lock', (anchor) =>
          this.menu(
            inst,
            anchor,
            AGENT_ACCESS.filter((entry) => view.capabilities.access.includes(entry.id)).map((entry) => ({ label: PERMISSION_WORDS[entry.id].name, says: PERMISSION_WORDS[entry.id].says, checked: thread.access === entry.id, run: () => configure({ access: entry.id }) })),
          ),
        ),
      );
    }
    // An agent with modes of its own (Agent Client Protocol): chosen here, plan mode among them.
    const modes = inst.page ? [] : view.catalog.modes;
    if (modes.length > 0) {
      inst.barEl.append(
        pick('mode', 'The agent’s own way of working', modes.find((entry) => entry.id === thread.mode)?.name ?? 'Mode', 'list', (anchor) =>
          this.menu(
            inst,
            anchor,
            modes.map((entry) => ({ label: entry.name, says: entry.says, checked: thread.mode === entry.id, run: () => configure({ mode: entry.id }) })),
          ),
        ),
      );
    }
    // No Plan switch here: plan mode is chosen in the host. An agent's own modes, above, stay.
    // The ring shows how much of the plan's weekly limit is used, with the number in the middle; a press shows every
    // limit and the context fill. Where the host reports no weekly limit, the ring shows the context.
    const weekly = inst.limits?.windows.find((window) => window.kind === 'weekly') ?? null;
    if (weekly) {
      const share = weekly.usedPercent / 100;
      const pct = Math.round(weekly.usedPercent);
      // 28 cells around a square, lit clockwise from the top middle, the number inside.
      const meter = h('span', { class: `cv-meter cv-meter-week${share >= 0.9 ? ' full' : ''}` }, ringMeter(share), h('span', { class: 'cv-meter-n' }, String(pct)));
      meter.style.setProperty('--share', String(share));
      const resets = weekly.resetsAt ? ` · resets ${new Date(weekly.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : '';
      const says = `${pct}% of ${weekly.label} used${resets}`;
      const meterBtn: HTMLButtonElement = h('button', { class: 'cv-meter-btn wide', type: 'button', title: says, attrs: { 'aria-haspopup': 'menu', 'aria-label': says } }, meter);
      meterBtn.addEventListener('click', () => this.limitsMenu(inst, meterBtn));
      inst.barEl.append(meterBtn);
    } else if (thread.context && thread.context.window > 0) {
      const share = Math.min(1, thread.context.used / thread.context.window);
      // The planet's disc of 21 cells, filled from below like water in a glass.
      const meter = h('span', { class: `cv-meter${share > 0.8 ? ' full' : ''}` }, discMeter(share));
      meter.style.setProperty('--share', String(share));
      // Where its fill shows, it can be compacted: one press opens the one action for it.
      const says = `${Math.round(share * 100)}% of what the model can hold is in use (${fmtCount(thread.context.used)} of ${fmtCount(thread.context.window)} tokens)`;
      const meterBtn: HTMLButtonElement = h('button', { class: 'cv-meter-btn', type: 'button', title: says, attrs: { 'aria-haspopup': 'menu', 'aria-label': `${Math.round(share * 100)}% of the context in use` } }, meter);
      meterBtn.addEventListener('click', () => this.compactMenu(inst, meterBtn));
      inst.barEl.append(meterBtn);
    } else if (thread.id.startsWith('orca-') && !inst.page) {
      // Orca reports the context when a turn ends: until then the ring's slot stays empty, so the chips and the send
      // button do not shift when it arrives.
      inst.barEl.append(h('span', { class: 'cv-meter-slot', attrs: { 'aria-hidden': 'true' } }));
    }
    // The plan's usage, as the program reports it (the account's, not the conversation's): a line of its own under the
    // field, right under the context ring and the send button (the bar has no room for it without wrapping).
    const meter = usageMeterEl(this.usage.find((usage) => usage.driver === thread.driver), Date.now());
    clear(inst.usageEl);
    inst.usageEl.hidden = meter === null;
    if (meter) {
      meter.addEventListener('click', () => (meter.classList.contains('cv-usage-link') ? this.deps.openLink(CLAUDE_USAGE_URL) : this.usageCard(inst, meter, true)));
      if (inst.menu?.el.classList.contains('cv-usage-card')) meter.setAttribute('aria-expanded', 'true');
      inst.usageEl.append(meter);
    }
    // One button: it sends; while the agent works and nothing is written, it stops (also while an approval waits, like
    // T3 Code's Stop).
    const editing = inst.editingQueued !== null;
    const stops = busy && !draft && !editing;
    const asked = request !== undefined;
    const steerFirst = this.steerFirst(inst);
    clear(inst.sendBtn);
    inst.sendBtn.append(icon(stops ? 'stop' : editing ? 'check' : 'arrowup', 14));
    // While it works the button does what Return does: the message is queued, or goes into the running turn where that
    // is the program's way (T3 Code); the button beside it does the other. While a queued message is edited: it saves it.
    inst.sendBtn.title = stops
      ? 'Stop'
      : editing
        ? 'Update queued message'
        : asked
          ? request.kind === 'question'
            ? request.questions.length > 1 && inst.qIndex < request.questions.length - 1
              ? 'Next question'
              : 'Submit answer'
            : 'Refuse, and say this instead'
          : busy
            ? steerFirst
              ? 'Send into this turn'
              : 'Send when this turn is done'
            : inst.fresh
              ? 'Send, and begin a fresh session'
              : 'Send';
    inst.sendBtn.setAttribute('aria-label', inst.sendBtn.title);
    inst.sendBtn.dataset['does'] = stops ? 'stop' : editing ? 'update' : 'send';
    inst.sendBtn.disabled = (!stops && !draft && !(asked && request.kind === 'question')) || over > 0;
    inst.steerBtn.hidden = !(busy && draft && !asked && !editing && view.capabilities.steer && thread.status === 'working' && !inst.fresh);
    inst.steerBtn.textContent = steerFirst ? 'Queue' : 'Send now';
    inst.steerBtn.title = steerFirst ? 'Send when this turn is done' : (view.capabilities.steerSays ?? 'Send into this turn: the agent takes it up at its next step');
    inst.laterBtn.hidden = !(limited && !asked && !busy);
    if (limited) {
      inst.laterBtn.textContent = `${draft ? 'Send' : 'Go on'} at ${clock(until)}`;
      inst.laterBtn.title = draft ? 'The usage limit is reached: this is sent by itself when it has reset' : 'The usage limit is reached: “Go on.” is sent by itself when it has reset';
    }
    inst.barEl.append(inst.steerBtn, inst.laterBtn, inst.sendBtn);
  }

  private typed(inst: Instance): void {
    this.grow(inst);
    inst.recall = -1;
    inst.lastKeyAt = Date.now();
    if (inst.held.size > 0) this.holdLater(inst);
    // The field's text is the shown question's own answer as it is typed: the options show unselected while there is text.
    if (inst.loaded && inst.qFor !== '') {
      const request = this.asked(inst, inst.loaded.thread);
      const shown = request?.kind === 'question' ? this.questionShown(inst, request) : null;
      if (shown) inst.qWords.set(shown.question.id, inst.input.value);
      inst.askSig = '';
      this.drawAsk(inst, inst.loaded.thread);
    }
    this.keepDraft(inst);
    this.complete(inst);
    if (inst.loaded) {
      this.drawBar(inst, inst.loaded);
      this.placeholder(inst, inst.loaded.thread);
    }
  }

  /** Sizes the field to its text, up to a share of the pane. */
  private grow(inst: Instance): void {
    const input = inst.input;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, Math.max(120, Math.round(inst.el.clientHeight * 0.4)))}px`;
    this.drawMarks(inst);
  }

  /**
   * Highlights what the field understands: a known command at the start, a file named with @, code, a fenced block.
   * The text itself is the field's own (so typing, selecting and IME composition stay native); behind it lies the same
   * text, invisible, with highlights under the meaningful parts.
   */
  private drawMarks(inst: Instance): void {
    const text = inst.input.value;
    const commands = [...OWN_COMMANDS, ...(inst.loaded?.view.catalog.commands ?? [])].map((entry) => entry.name);
    const marks = fieldMarks(
      text,
      commands,
      inst.marks.map((mark) => mark.n),
      inst.pulls.map((pull) => pull.number),
    );
    // Inline formatting (bold, italic, a link, a heading, strikethrough) is drawn here, under the field's letters (the
    // field's own text is transparent, its caret and selection are not), in ways that keep every letter where the field
    // puts it: a stroke, a line, a colour; italics widened to their upright width.
    const styles = fieldStyles(text, marks);
    // Markdown syntax is dimmed while the caret is outside what it marks (as in T3 Code), plain while it is inside.
    const focused = document.activeElement === inst.input;
    const [selFrom, selTo] = [inst.input.selectionStart, inst.input.selectionEnd];
    const awake = (style: FieldStyle): boolean => focused && style.around !== undefined && selFrom <= style.around.to && selTo >= style.around.from;
    const asleep = styles.filter((style) => style.kind === 'sign' && !awake(style));
    // The signature holds the text itself, not only its length: an IME composition turns a Latin letter into kana, a
    // conversion swaps kana for a kanji, and a letter typed over a selection or text restored after a send replaces
    // another of the same length; keyed by length, the layer would keep the old text and the field would show it.
    const sig = `${marks.map((mark) => `${mark.kind}${mark.from}-${mark.to}`).join(',')}|${styles.map((style) => `${style.kind}${style.from}-${style.to}`).join(',')}|${asleep.map((style) => style.from).join(',')}|${text}`;
    const el = inst.marksEl;
    if (sig !== inst.marksSig || marks.length > 0 || styles.length > 0) {
      inst.marksSig = sig;
      clear(el);
      /** The text between two offsets, each run wrapped in the styles that cover it. */
      const styled = (from: number, to: number): Array<Node | string> => {
        const cuts = new Set([from, to]);
        for (const style of styles) {
          if (style.from > from && style.from < to) cuts.add(style.from);
          if (style.to > from && style.to < to) cuts.add(style.to);
        }
        const points = [...cuts].sort((a, b) => a - b);
        const out: Array<Node | string> = [];
        for (let i = 0; i < points.length - 1; i += 1) {
          const a = points[i]!;
          const b = points[i + 1]!;
          const kinds = [...new Set(styles.filter((style) => style.from <= a && style.to >= b && (style.kind !== 'sign' || asleep.includes(style))).map((style) => style.kind))];
          if (kinds.length === 0) {
            out.push(text.slice(a, b));
            continue;
          }
          const span = h('span', { class: kinds.map((kind) => `cv-st-${kind}`).join(' ') }, text.slice(a, b));
          // A slanted letter is a little wider than an upright one (about 0.2 % in the field's font): the run is widened to
          // the upright width, so lines break where the field's do and the caret stays on its letter.
          if (kinds.includes('em')) span.style.letterSpacing = `${this.italicMakeUp(inst.input, text.slice(a, b))}px`;
          out.push(span);
        }
        return out;
      };
      let at = 0;
      for (const mark of marks) {
        if (mark.from > at) el.append(...styled(at, mark.from));
        el.append(h('mark', { class: mark.kind }, ...styled(mark.from, mark.to)));
        at = mark.to;
      }
      // An empty last line still has its height in the field, so it gets one here too.
      el.append(...styled(at, text.length), '\u200b');
    }
    // A scrollbar that takes room in the field takes it here too, or the lines would break elsewhere.
    el.style.paddingRight = `${inst.input.offsetWidth - inst.input.clientWidth}px`;
    el.scrollTop = inst.input.scrollTop;
  }

  /** The letter spacing that widens an italic run to its upright width (px per letter; 0 where they are equal). */
  private italicMakeUp(input: HTMLTextAreaElement, words: string): number {
    const letters = [...words].length;
    if (letters === 0) return 0;
    this.measure ??= document.createElement('canvas').getContext('2d');
    const ctx = this.measure;
    if (!ctx) return 0;
    const style = getComputedStyle(input);
    ctx.font = `${style.fontSize} ${style.fontFamily}`;
    const upright = ctx.measureText(words).width;
    ctx.font = `italic ${style.fontSize} ${style.fontFamily}`;
    const slanted = ctx.measureText(words).width;
    return (upright - slanted) / letters;
  }

  private key(inst: Instance, event: KeyboardEvent): void {
    if (composingKey(event)) return;
    const completion = inst.completion;
    if (completion && completion.items.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        completion.index = (completion.index + (event.key === 'ArrowDown' ? 1 : completion.items.length - 1)) % completion.items.length;
        this.drawCompletion(inst);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        const item = completion.items[completion.index]!;
        // A command already written out in full is sent by Return, not completed again.
        const written = inst.input.value.slice(completion.from, inst.input.selectionStart ?? inst.input.value.length);
        if (!(event.key === 'Enter' && completion.kind === 'command' && written === item.value.trim())) {
          event.preventDefault();
          this.accept(inst, item);
          return;
        }
        this.endCompletion(inst);
      }
    }
    if (event.key === 'Escape' && completion) {
      event.preventDefault();
      event.stopPropagation();
      this.endCompletion(inst);
      return;
    }
    // Escape discards a dictation in progress.
    if (event.key === 'Escape' && inst.voice) {
      event.preventDefault();
      event.stopPropagation();
      this.letGo(inst);
      return;
    }
    // A queued message being edited in the field: Escape leaves it unchanged.
    if (event.key === 'Escape' && inst.editingQueued) {
      event.preventDefault();
      event.stopPropagation();
      this.cancelQueuedEdit(inst);
      return;
    }
    // A paste open beside the field: Escape closes it, and focus stays in the field.
    const peeking = event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey ? inst.picsEl.querySelector<HTMLButtonElement>('.cv-peek-words[aria-expanded="true"]') : null;
    if (peeking) {
      event.preventDefault();
      event.stopPropagation();
      peeking.click();
      return;
    }
    if (this.composerKey(inst, event)) return;
    // A file named by choosing it is one unit: Backspace deletes the whole name.
    if (event.key === 'Backspace' && !event.metaKey && !event.ctrlKey && !event.altKey && inst.input.selectionStart === inst.input.selectionEnd) {
      const end = inst.input.selectionStart ?? 0;
      const before = inst.input.value.slice(0, end);
      const name = /(?:^|[\s(])(@[^\s@`]+) ?$/.exec(before)?.[1];
      if (name && inst.named.has(name)) {
        event.preventDefault();
        const from = before.lastIndexOf(name);
        inst.input.setRangeText('', from, end, 'end');
        this.typed(inst);
        return;
      }
    }
    // In an empty field Tab takes the agent's guess.
    if (event.key === 'Tab' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && this.takeSuggestion(inst)) {
      event.preventDefault();
      return;
    }
    // Markdown as one writes it: a list continues, an item nests, a fenced block opens and keeps its lines.
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const input = inst.input;
      const edit = markdownKey(input.value, input.selectionStart, input.selectionEnd, event.key, event.shiftKey);
      if (edit) {
        event.preventDefault();
        input.setSelectionRange(edit.from, edit.to);
        // Inserted as typing would be: the field's own undo keeps it, and input events fire.
        if (!document.execCommand('insertText', false, edit.insert)) input.setRangeText(edit.insert, edit.from, edit.to, 'end');
        input.setSelectionRange(edit.selectFrom, edit.selectTo);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey && this.sendKey === 'command-return') {
      // ⌘Return sends (after the running turn); a plain Return is a new line, as in a document.
      if (!event.metaKey && !event.ctrlKey) return;
      event.preventDefault();
      void this.submit(inst, false);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      // Return queues the message, and with ⌘ (or ⌃) it goes into the running turn; where the program does the opposite
      // (T3 Code: Return steers), ⌘ queues it.
      void this.submit(inst, (event.metaKey || event.ctrlKey) !== this.steerFirst(inst));
      return;
    }
    // At the top of an empty field, or of a recalled message: earlier messages, one by one. Not while a question has the
    // field: its text is the answer.
    const input = inst.input;
    const asking = inst.loaded ? this.asked(inst, inst.loaded.thread)?.kind === 'question' : false;
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.shiftKey && !event.metaKey && !event.altKey && !asking && (input.value === '' || inst.recall !== -1)) {
      const mine = (inst.loaded?.thread.entries ?? []).filter((entry): entry is UserEntry => entry.kind === 'user' && !entry.origin).map((entry) => entry.text);
      // Then messages from the other conversations, newest nearest (asked of main once per walk).
      const sent = [...(inst.recallOthers ?? []).filter((text) => !mine.includes(text)), ...mine];
      if (inst.recall === -1 && event.key === 'ArrowUp') {
        inst.recallOthers = null;
        void api
          .invoke('agent:sent')
          .then((all) => {
            // The walk moved on meanwhile: its position is kept by counting from the end.
            const before = sent.length;
            inst.recallOthers = [...all].reverse();
            const after = [...inst.recallOthers.filter((text) => !mine.includes(text)), ...mine].length;
            if (inst.recall !== -1) inst.recall += after - before;
          })
          .catch(() => undefined);
      }
      if (sent.length === 0) return;
      if (event.key === 'ArrowUp' && input.selectionStart === 0) {
        if (inst.recall === -1) inst.recallDraft = input.value;
        const next = inst.recall === -1 ? sent.length - 1 : Math.max(0, inst.recall - 1);
        event.preventDefault();
        input.value = sent[next] ?? '';
        this.grow(inst);
        inst.recall = next;
        input.setSelectionRange(0, 0);
      } else if (event.key === 'ArrowDown' && inst.recall !== -1 && input.selectionEnd === input.value.length) {
        event.preventDefault();
        const next = inst.recall + 1;
        input.value = next >= sent.length ? inst.recallDraft : (sent[next] ?? '');
        this.grow(inst);
        inst.recall = next >= sent.length ? -1 : next;
      }
      if (inst.loaded) this.drawBar(inst, inst.loaded);
    }
  }

  private pressSend(inst: Instance): void {
    if (inst.sendBtn.dataset['does'] === 'stop') api.invoke('agent:interrupt', { threadId: inst.threadId }).catch((error: unknown) => this.deps.report(error));
    else void this.submit(inst, this.steerFirst(inst));
  }

  /**
   * T3 Code's composer shortcuts in the field (none is shown: the window shows no keys): ⌘S stashes the text and
   * restores it, ⇧⌘D starts or ends dictation, ⇧⌘M, ⇧⌘E and ⇧⌘A open the model, effort and permission pickers,
   * ⇧⌘Return sends the first queued message now, ⌥↑ at the start of the field edits the last queued message.
   */
  private composerKey(inst: Instance, event: KeyboardEvent): boolean {
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (mod && !event.shiftKey && !event.altKey && key === 's') {
      event.preventDefault();
      this.putAside(inst);
      return true;
    }
    if (mod && event.shiftKey && !event.altKey && ['d', 'm', 'e', 'a'].includes(key)) {
      if (key === 'd') {
        if (!this.dictates) return false;
        event.preventDefault();
        if (!inst.voiceWriting) void this.dictate(inst);
        return true;
      }
      const pick = inst.barEl.querySelector<HTMLButtonElement>(key === 'm' ? '.cv-pick.model' : key === 'e' ? '.cv-pick.effort' : '.cv-pick.access');
      if (!pick) return false;
      event.preventDefault();
      pick.click();
      return true;
    }
    if (mod && event.shiftKey && !event.altKey && event.key === 'Enter') {
      const first = inst.loaded?.thread.queue.find((queued) => !queued.origin);
      if (!first) return false;
      event.preventDefault();
      api.invoke('agent:queue-send', { threadId: inst.threadId, id: first.id }).catch((error: unknown) => this.deps.report(error));
      return true;
    }
    if (event.altKey && !mod && !event.shiftKey && event.key === 'ArrowUp' && inst.input.selectionStart === 0 && inst.input.selectionEnd === 0) {
      const last = [...(inst.loaded?.thread.queue ?? [])].reverse().find((queued) => !queued.origin);
      if (!last) return false;
      event.preventDefault();
      this.editQueued(inst, last.id);
      return true;
    }
    return false;
  }

  /**
   * A key pressed in the conversation while no field has focus: a digit picks the shown question's option (T3 Code's
   * 1–9); a printable key goes into the field, which takes focus (as in T3 Code's chat).
   */
  private keyAnywhere(inst: Instance, event: KeyboardEvent): void {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || composingKey(event)) return;
    const target = event.target as HTMLElement | null;
    if (!target || target === inst.input) return;
    if (target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="menu"], [role="dialog"], [role="listbox"], .xterm')) return;
    const thread = inst.loaded?.thread;
    const request = thread ? this.asked(inst, thread) : undefined;
    if (request?.kind === 'question' && /^[1-9]$/.test(event.key)) {
      const shown = this.questionShown(inst, request);
      const option = shown?.question.options[Number(event.key) - 1];
      if (!shown || !option) return;
      event.preventDefault();
      this.chooseOption(inst, request, shown.question, option.label);
      return;
    }
    if (target.closest('button, a, [tabindex]:not(.cv-scroll)')) return;
    if (event.key.length !== 1 || inst.input.disabled) return;
    inst.input.focus({ preventScroll: true });
    // The key is inserted where the field's own typing would put it (its undo keeps it).
    event.preventDefault();
    const at = inst.input.value.length;
    inst.input.setSelectionRange(at, at);
    if (!document.execCommand('insertText', false, event.key)) inst.input.setRangeText(event.key, at, at, 'end');
    this.typed(inst);
  }

  /** Sends what is in the field. While something is asked, the text is the answer to it. */
  private async submit(inst: Instance, steer: boolean, after: number | null = null): Promise<void> {
    if (inst.threadId.startsWith('draft-')) return this.beginDraft(inst);
    const thread = inst.loaded?.thread;
    if (!thread) return;
    // The text answers the request shown; what the typing guard held is shown now, unanswered (as in T3 Code). A card its
    // host draws (a secret, a link, a report) is not answered by the field: the text goes as a message.
    const asking = this.asked(inst, thread);
    const request = asking && HOST_CARD_KINDS.has(asking.kind) ? undefined : asking;
    this.release(inst);
    // A question has the field: Return moves on to the next question, or sends all answers from the last.
    if (request?.kind === 'question') return this.advanceQuestion(inst);
    // A queued message being edited in the field: Return saves the change (T3 Code's "Update queued message").
    if (inst.editingQueued) {
      const { id, before, clips, pastes } = inst.editingQueued;
      const text = withClips(withPastes(inst.input.value, inst.pastes), inst.clips);
      try {
        await api.invoke('agent:queue-edit', { threadId: inst.threadId, id, text: text.trim() === '' ? null : text });
      } catch (error) {
        this.deps.report(error);
        return;
      }
      inst.editingQueued = null;
      inst.input.value = before;
      inst.clips = clips;
      inst.clipOpen = null;
      inst.pastes = pastes;
      inst.pasteOpen = null;
      this.drawPics(inst);
      inst.queueSig = '';
      this.typed(inst);
      this.schedule(inst);
      return;
    }
    const empty = inst.input.value.trim() === '' && inst.images.length === 0 && inst.quotes.length === 0 && inst.pastes.length === 0 && inst.clips.length === 0 && inst.files.length === 0 && inst.marks.length === 0;
    // Held until a usage limit resets, with nothing written: the agent is told to continue where it stopped.
    const typed = empty && after !== null ? 'Go on.' : inst.input.value;
    if (empty && after === null) return;
    if (inst.input.value.length > (inst.loaded?.view.capabilities.limit ?? Infinity)) return;
    const images = inst.images.map(({ mediaType, data }) => ({ mediaType, data }));
    // `!` before a command: the user's own command runs in the conversation's folder, and its output waits beside the
    // field to go with the next message (as in Claude Code; here for every agent).
    const bang = request ? null : /^!\s*([\s\S]+)$/.exec(typed.trim());
    if (bang) {
      await this.runShell(inst, bang[1]!.trim());
      return;
    }
    // What was marked on a page goes with the text: what each mark is, and one picture of the page with its marks
    // (where the agent accepts pictures and there is room for one more). The marks leave the page with it.
    let pictured = false;
    if (inst.marks.length > 0) {
      const taken = await api.invoke('marks:take', { threadId: inst.threadId }).catch(() => ({ picture: null }));
      if (taken.picture !== null && !request && inst.loaded?.view.capabilities.images === true && images.length < IMAGES_MAX) {
        images.push({ mediaType: 'image/jpeg', data: taken.picture });
        pictured = true;
      }
    }
    // Text pasted beside the field goes with the message, each paste in its own fence.
    // What a page, a board or a terminal handed the field goes last, each chip in its own block (to T3 Code as its records).
    const text = withClips(withMarks(withPullRequests(withFiles(withPastes(withQuotes(typed, inst.quotes.map((quote) => quote.text)), inst.pastes), inst.files), inst.pulls, typed), inst.marks.map((mark) => mark.words), pictured), inst.clips);
    // Mozel's own command: a side conversation. It knows what was said here, stands beside this one, and is asked what
    // follows the command; this one continues as it was (also while it works).
    const side = request ? null : /^\/branch(?:\s+([\s\S]+))?$/.exec(text.trim());
    const sent = (): void => {
      inst.quotes = [];
      inst.pastes = [];
      inst.pasteOpen = null;
      inst.clips = [];
      inst.clipOpen = null;
      inst.files = [];
      inst.marks = [];
      inst.pulls = [];
      this.drawPics(inst);
    };
    if (side) {
      try {
        await api.invoke('agent:fork', { threadId: inst.threadId, turnId: null, text: side[1] ?? '', beside: true });
      } catch (error) {
        this.deps.report(error);
        return;
      }
      sent();
      inst.input.value = '';
      this.endCompletion(inst);
      this.typed(inst);
      return;
    }
    // Mozel's own command: a goal the agent works towards over turns (shared/agent.ts `AgentGoal`). Alone it shows the goal.
    const goalCommand = request ? null : /^\/goal(?:\s+([\s\S]+))?$/.exec(typed.trim());
    if (goalCommand) {
      const words = (goalCommand[1] ?? '').trim();
      const what = words === 'pause' || words === 'resume' || words === 'clear' ? words : null;
      try {
        if (words === '') this.deps.report(thread.goal ? `The goal: ${thread.goal.text}` : 'No goal yet: /goal and what “done” means');
        else await api.invoke('agent:goal', what ? { threadId: inst.threadId, what } : { threadId: inst.threadId, text: words });
      } catch (error) {
        this.deps.report(error);
        return;
      }
      inst.input.value = '';
      this.endCompletion(inst);
      this.typed(inst);
      return;
    }
    // Mozel's own command: a heartbeat, this text sent into this conversation at an interval (a schedule of its own).
    const everyCommand = request ? null : /^\/every(?:\s+(\d{1,5})\s*(m|mins?|minutes?|h|hrs?|hours?|d|days?)?\b)?\s*([\s\S]*)$/i.exec(typed.trim());
    if (everyCommand) {
      const minutes = everyCommand[1] ? parseEvery(`${everyCommand[1]}${everyCommand[2] ?? ''}`) : null;
      const words = (everyCommand[3] ?? '').trim();
      if (minutes === null || words === '') {
        this.deps.report(`How often, then the words: /every 30m, 2h or 1d (${EVERY_MIN} minutes to 7 days) and what to say each time`);
        return;
      }
      try {
        await api.invoke('agent:every', { threadId: inst.threadId, every: minutes, prompt: words });
      } catch (error) {
        this.deps.report(error);
        return;
      }
      inst.input.value = '';
      this.endCompletion(inst);
      this.typed(inst);
      return;
    }
    // A program that starts a fresh session with the next message (T3 Code's `freshContext`): /clear arms it.
    if (!request && typed.trim() === '/clear' && inst.loaded?.view.capabilities.fresh === 'next') {
      inst.fresh = true;
      inst.input.value = '';
      inst.barSig = '';
      this.drawFresh(inst);
      this.endCompletion(inst);
      this.typed(inst);
      return;
    }
    // Orca's `/compact` (with what to keep) is its own command on the chat's context, not a message: no bubble stands for
    // it; the chat reports when it is done.
    if (!request && images.length === 0 && hostOfConversation(inst.threadId)?.hostId === 'orca' && /^\/compact(?:\s|$)/.test(typed.trim())) {
      try {
        await api.invoke('agent:send', { threadId: inst.threadId, text: typed.trim() });
      } catch (error) {
        this.deps.report(error);
        return;
      }
      inst.input.value = '';
      this.endCompletion(inst);
      this.typed(inst);
      return;
    }
    // Mozel's own command: a new session in this conversation. The agent is not told; it simply starts anew.
    if (!request && typed.trim() === '/clear') {
      try {
        await api.invoke('agent:fresh', { threadId: inst.threadId });
      } catch (error) {
        // While the agent works there is no new session to begin: reported, and the text stays in the field.
        this.deps.report(error);
        return;
      }
      inst.input.value = '';
      this.endCompletion(inst);
      this.typed(inst);
      return;
    }
    if (request) {
      try {
        await api.invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, choice: 'deny', text: text.trim() });
      } catch (error) {
        this.deps.report(error);
        return;
      }
      inst.images = [];
      sent();
      inst.input.value = '';
      inst.recall = -1;
      inst.following = true;
      this.endCompletion(inst);
      this.typed(inst);
      return;
    }
    // A message: the field is emptied and the message drawn at once where it will stand, marked as sending, as T3 Code's
    // composer does. Main answers a send when the host has taken it, which for Orca is a full round trip (seconds where
    // Orca answers late). A failed send removes its bubble, restores the text and its attachments to the field, and
    // says why.
    const fresh = inst.fresh;
    const kept = { value: inst.input.value, images: inst.images, quotes: inst.quotes, pastes: inst.pastes, clips: inst.clips, files: inst.files, pulls: inst.pulls, fresh };
    const busy = thread.status === 'working' || thread.status === 'starting' || thread.status === 'waiting';
    const intoTurn = steer && !fresh && inst.loaded?.view.capabilities.steer === true;
    const pending: Sending = { id: ++sendingIds, words: typed, clips: inst.clips.map(({ kind, label }) => ({ kind, label })), pictures: images.length, queued: after !== null || (busy && !intoTurn), count: sentCount(thread) + inst.sending.length + 1, acked: null, el: null };
    if (fresh) {
      inst.fresh = false;
      this.drawFresh(inst);
    }
    inst.images = [];
    sent();
    inst.input.value = '';
    inst.recall = -1;
    inst.following = true;
    inst.sending.push(pending);
    inst.queueSig = '';
    this.endCompletion(inst);
    this.typed(inst);
    this.draw(inst);
    try {
      // A fresh session armed (/clear): the message says so, and is queued rather than going into a run.
      await api.invoke('agent:send', { threadId: inst.threadId, text, ...(images.length > 0 ? { images } : {}), ...(steer && !fresh ? { steer: true } : {}), ...(after !== null ? { after } : {}), ...(fresh ? { fresh: true } : {}) });
    } catch (error) {
      this.unsend(inst, pending, kept);
      this.deps.report(error);
      return;
    }
    pending.acked = Date.now();
    // At rest a while after the host took it, with no entry for it: the bubble goes (pruneSending).
    window.clearTimeout(inst.sendingTimer);
    inst.sendingTimer = window.setTimeout(() => this.schedule(inst), SENDING_REST_MS + 50);
    this.schedule(inst);
  }

  /** A failed send: its bubble goes, and its text and attachments return to the field (before anything typed since). */
  private unsend(inst: Instance, pending: Sending, kept: { value: string; images: Instance['images']; quotes: Instance['quotes']; pastes: string[]; clips: ContextClip[]; files: Instance['files']; pulls: Instance['pulls']; fresh: boolean }): void {
    inst.sending = inst.sending.filter((one) => one !== pending);
    pending.el?.remove();
    const now = inst.input.value;
    inst.input.value = now.trim() === '' ? kept.value : `${kept.value}\n${now}`;
    inst.input.setSelectionRange(inst.input.value.length, inst.input.value.length);
    inst.images = [...kept.images, ...inst.images];
    inst.quotes = [...kept.quotes, ...inst.quotes];
    inst.pastes = [...kept.pastes, ...inst.pastes];
    inst.clips = [...kept.clips, ...inst.clips];
    inst.files = [...kept.files, ...inst.files];
    inst.pulls = [...kept.pulls, ...inst.pulls];
    if (kept.fresh && !inst.fresh) {
      inst.fresh = true;
      this.drawFresh(inst);
    }
    inst.queueSig = '';
    inst.barSig = '';
    this.drawPics(inst);
    this.typed(inst);
    this.draw(inst);
  }

  /**
   * Checks the messages still sending against what the conversation holds now: one whose entry or queued row arrived
   * is no longer drawn (the host's own stands in its place); one the host took while the conversation stays at rest
   * goes after a while.
   */
  private pruneSending(inst: Instance, thread: AgentThread): void {
    if (inst.sending.length === 0) return;
    const count = sentCount(thread);
    const working = thread.status === 'working' || thread.status === 'starting' || thread.status === 'waiting';
    const now = Date.now();
    const left = inst.sending.filter((one) => count < one.count && (one.acked === null || ((working || one.first === true || now - one.acked < SENDING_REST_MS) && now - one.acked < SENDING_MAX_MS)));
    if (left.length === inst.sending.length) return;
    for (const one of inst.sending) if (!left.includes(one)) one.el?.remove();
    inst.sending = left;
    inst.queueSig = '';
  }

  /** A message being sent, at the transcript's end: the user's bubble as it will stand, faded, with "Sending…" under it. */
  private sendingBubble(one: Sending): HTMLElement {
    const words = one.words.trim() === '' ? null : h('div', { class: 'cv-sending-text' }, one.words);
    const clips = one.clips.length > 0 ? h('div', { class: 'cv-you-clips' }, ...one.clips.map((clip) => h('span', { class: 'cv-you-paste cv-clip-still' }, icon(CLIP_ICON[clip.kind], 12), h('span', { class: 'cv-peek-label' }, clip.label)))) : null;
    const pictures = one.pictures > 0 ? h('p', { class: 'cv-sending-pics' }, icon('image', 12), plural(one.pictures, 'picture')) : null;
    return h(
      'section',
      { class: 'cv-sending', dataset: { sending: String(one.id) }, attrs: { 'aria-busy': 'true' } },
      h('div', { class: 'cv-you-row' }, h('div', { class: 'cv-you-line' }, h('div', { class: 'cv-you cv-you-sending' }, words, clips, pictures)), h('p', { class: 'cv-sending-note', attrs: { role: 'status' } }, one.first ? 'Starting…' : 'Sending…')),
    );
  }

  /** The dictation button under the field: at rest, listening (with the time), or waiting for the transcript. */
  private voiceSign(inst: Instance): HTMLButtonElement {
    const listening = inst.voice !== null;
    inst.voiceTime = listening ? h('span', { class: 'cv-voice-time' }, '0:00') : null;
    // While an approval waits, speech would be taken as a refusal: dictation is disabled (as in T3 Code's composer).
    const approval = inst.loaded ? this.asked(inst, inst.loaded.thread)?.kind === 'permission' : false;
    const sign = h(
      'button',
      {
        class: `iconbtn sm cv-tool cv-voice${listening ? ' on' : ''}${this.dictates ? '' : ' unset'}`,
        type: 'button',
        disabled: inst.voiceWriting || (approval && !listening),
        // T3 Code's words for the button, always shown; without a program set, a press says where to set one (Settings ›
        // Agents, Dictation) rather than listening to nothing.
        title: inst.voiceWriting ? 'Transcribing…' : listening ? 'Finish voice input' : 'Start voice input',
        attrs: { 'aria-pressed': String(listening), 'aria-label': inst.voiceWriting ? 'Transcribing' : listening ? 'Finish voice input' : 'Start voice input', ...(inst.voiceWriting ? { 'aria-busy': 'true' } : {}) },
        on: { click: () => void this.dictate(inst) },
      },
      icon('mic', 14),
      inst.voiceTime,
    );
    this.voiceClock(inst);
    return sign;
  }

  // ----- the stash -------------------------------------------------------------------------------

  /**
   * T3 Code's stash: ⌘S (or the button) puts the field's text on one list of twenty shared by every conversation; an
   * empty field with one entry restores it; with more, the list opens.
   */
  private putAside(inst: Instance): void {
    const words = inst.input.value;
    if (words.trim() !== '') {
      api.invoke('stash:add', { threadId: inst.threadId, text: words }).then((list) => this.stashesAre(list), (error: unknown) => this.deps.report(error));
      inst.input.value = '';
      this.typed(inst);
      inst.input.focus({ preventScroll: true });
      return;
    }
    if (this.stashes.length === 1) return void this.restoreStash(inst, this.stashes[0]!.id);
    if (this.stashes.length > 1) inst.el.querySelector<HTMLButtonElement>('.cv-stash-badge')?.click();
  }

  /** The list as main has it now: every conversation's badge follows. */
  private stashesAre(list: StashEntry[]): void {
    this.stashes = list;
    for (const inst of this.instances.values()) {
      inst.barSig = '';
      if (inst.loaded) this.drawBar(inst, inst.loaded);
    }
  }

  /** Restores one entry into the field (it leaves the list) and focuses the field. */
  private async restoreStash(inst: Instance, id: string): Promise<void> {
    try {
      const entry = await api.invoke('stash:take', { id });
      this.stashesAre(await api.invoke('stash:list'));
      if (!entry || !this.instances.has(inst.itemId)) return;
      const draft = inst.input.value.trim() === '' ? '' : `${inst.input.value.replace(/\s+$/, '')}\n\n`;
      inst.input.value = `${draft}${entry.text}`;
      this.typed(inst);
      inst.input.focus({ preventScroll: true });
      inst.input.setSelectionRange(inst.input.value.length, inst.input.value.length);
    } catch (error) {
      this.deps.report(error);
    }
  }

  /** T3 Code's Stash badge: how many are stashed; a press lists them (newest first) to restore or drop. */
  private stashBadge(inst: Instance): HTMLButtonElement {
    const n = this.stashes.length;
    const badge: HTMLButtonElement = h('button', { class: 'cv-pick cv-stash-badge', type: 'button', title: `Stashed prompts: ${n}. Open stash.`, attrs: { 'aria-haspopup': 'menu', 'aria-label': `Stashed prompts: ${n}. Open stash.` } }, icon('archive', 12), h('span', {}, `Stash ${n}`));
    badge.addEventListener('click', () =>
      this.menu(
        inst,
        badge,
        this.stashes.map((entry) => ({
          label: stashSnippet(entry.text),
          says: [entry.at > 0 ? agoWords(entry.at) : '', entry.title].filter(Boolean).join(' · '),
          run: () => void this.restoreStash(inst, entry.id),
          drop: { title: 'Delete stashed prompt', run: () => void api.invoke('stash:drop', { id: entry.id }).then((list) => this.stashesAre(list), (error: unknown) => this.deps.report(error)) },
        })),
      ),
    );
    return badge;
  }

  // ----- pictures ------------------------------------------------------------------------------

  /** Files to go with the answer to the agent's question: picked in the system's dialog, copied by main. */
  private async pickAnswerFiles(inst: Instance): Promise<void> {
    try {
      const picked = await api.invoke('agent:answer-pick', { threadId: inst.threadId });
      if (picked.length === 0) return;
      inst.answerFiles = [...inst.answerFiles, ...picked].slice(0, 10);
      this.drawPics(inst);
      inst.input.focus({ preventScroll: true });
    } catch (error) {
      this.deps.report(error);
    }
  }

  /**
   * The windows of other apps, front to back (the one just left first), by app and title with the app's icon: the one
   * chosen is captured as a picture and waits beside the field.
   */
  private async pickWindow(inst: Instance, anchor: HTMLElement): Promise<void> {
    try {
      const asked = api.invoke('agent:windows');
      // Longer than a moment (macOS asks for permission the first time): a row says what the list waits for.
      let sign: HTMLElement | null = null;
      const timer = window.setTimeout(() => {
        const [first, second] = WINDOWS_WAITING.split(': ');
        this.menu(inst, anchor, [{ label: `${first ?? ''}…`, says: second ?? '', inert: true, run: () => undefined }]);
        sign = inst.menu?.el ?? null;
      }, WAIT_SIGN_MS);
      const found = await asked.finally(() => window.clearTimeout(timer));
      // Closed while it waited: the list does not reopen by itself.
      if (sign !== null && !(sign as HTMLElement).isConnected) return;
      if (sign !== null && inst.menu?.el === sign) inst.menu.close();
      // macOS does not let Mozel see other windows: a card says where to allow it, with a press that opens that pane.
      if (!found.ok) return found.message === SCREEN_REFUSED ? void api.invoke('system:refused', { kind: 'screen' }).catch(() => this.deps.report(new Error(found.message))) : this.deps.report(new Error(found.message));
      if (found.list.length === 0) return this.deps.report(new Error('No window of another app to take'));
      this.menu(
        inst,
        anchor,
        found.list.map((window) => ({ label: window.app || window.name, ...(window.app ? { says: window.name } : {}), ...(window.icon ? { pic: window.icon } : {}), run: () =>
            void api
              .invoke('agent:window-shot', { threadId: inst.threadId, id: window.id })
              // Captured without its title (macOS does not let Mozel read it yet): a note on where to allow it.
              .then(({ note }) => {
                if (note) this.deps.report(new Error(note));
              })
              .catch((error: unknown) => this.deps.report(error)) })),
      );
    } catch (error) {
      this.deps.report(error);
    }
  }

  private pickImages(inst: Instance): void {
    const picker = h('input', { type: 'file', attrs: { accept: IMAGE_TYPES.join(','), multiple: '' } });
    picker.addEventListener('change', () => void this.attach(inst, [...(picker.files ?? [])]));
    picker.click();
  }

  private pasted(inst: Instance, event: ClipboardEvent): void {
    const files = [...(event.clipboardData?.files ?? [])].filter((file) => (IMAGE_TYPES as readonly string[]).includes(file.type));
    if (files.length > 0) {
      event.preventDefault();
      void this.attach(inst, files);
      return;
    }
    // A long paste would bury the text around it: it stands beside the field as one unit and goes with the message.
    const text = (event.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n');
    if (!pasteStandsApart(text) || inst.pastes.length >= PASTES_MAX) return;
    event.preventDefault();
    inst.pastes.push(text);
    this.drawPics(inst);
    if (inst.loaded) this.drawBar(inst, inst.loaded);
  }

  /** A drop that gave no file: the pictures main finds on the drag pasteboard are attached as if dropped; else it says so. */
  private async dropPromised(inst: Instance): Promise<void> {
    const pictures = await api.invoke('agent:drag-picture').catch(() => []);
    if (pictures.length === 0) {
      this.deps.report('That drop carried no picture Mozel can read: copy the picture and paste it, or drop the saved file');
      return;
    }
    const files = pictures.map((one) => {
      const bytes = Uint8Array.from(atob(one.data), (ch) => ch.charCodeAt(0));
      return new File([bytes], one.name, { type: one.mediaType });
    });
    await this.attach(inst, files);
  }

  private async dropFiles(inst: Instance, files: File[]): Promise<void> {
    const cwd = inst.loaded?.thread.cwd ?? '';
    const named: string[] = [];
    for (const file of files) {
      const where = api.pathForFile(file);
      if (where !== '' && cwd !== '' && where.startsWith(`${cwd}/`)) {
        named.push(`@${where.slice(cwd.length + 1)}`);
        continue;
      }
      const text = file.size <= ATTACHED_FILE_MAX ? await file.text().catch(() => null) : null;
      if (text !== null && looksLikeText(text) && inst.files.length < 10) {
        inst.files.push({ name: file.name || 'a file', text });
        continue;
      }
      if (where !== '') named.push(where);
      else this.deps.report(`${file.name || 'That file'} is not text of at most 200 KB: it is not attached`);
    }
    if (named.length > 0) this.insert(inst.itemId, `${named.map((one) => (/\s/.test(one) ? `"${one}"` : one)).join(' ')} `);
    this.drawPics(inst);
    if (inst.loaded) this.drawBar(inst, inst.loaded);
  }

  private async attach(inst: Instance, files: File[]): Promise<void> {
    // A conversation whose agent accepts no pictures says so: a dropped or pasted picture never silently vanishes.
    if (inst.loaded?.view.capabilities.images !== true) {
      if (inst.loaded && files.length > 0) this.deps.report(inst.loaded.view.capabilities.noImages ?? 'This conversation takes no pictures: its host does not pass them on to the agent');
      return;
    }
    for (const file of files) {
      const mediaType = IMAGE_TYPES.find((type) => type === file.type);
      if (!mediaType) continue;
      if (inst.images.length >= IMAGES_MAX) {
        this.deps.report(`${IMAGES_MAX} pictures at most go with a message`);
        break;
      }
      if (file.size > IMAGE_MAX_BYTES) {
        this.deps.report(`${file.name || 'That picture'} is larger than 5 MB`);
        continue;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      const data = btoa(binary);
      // Shown from its own bytes: the page's CSP allows images only from the app or from data: URLs.
      inst.images.push({ mediaType, data, url: `data:${mediaType};base64,${data}` });
    }
    this.drawPics(inst);
    if (inst.loaded) this.drawBar(inst, inst.loaded);
    inst.input.focus({ preventScroll: true });
  }

  /**
   * The design panel of one mark (like Cursor's Design Mode): its text and its styles as the page shows them, each a
   * field; a change is applied to the page at once (Return, or leaving the field), and the mark's text records what
   * changed, for the agent to apply in the source. An empty field resets that property.
   */
  private designPanel(inst: Instance, n: number): HTMLElement {
    const panel = h('div', { class: 'cv-design', attrs: { role: 'group', 'aria-label': `Change mark ${n} on the page` } });
    const look = inst.designLook;
    if (!look) {
      panel.append(h('p', { class: 'cv-design-note' }, 'Reading the element…'));
      return panel;
    }
    const row = (label: string, value: string, changed: boolean, apply: (value: string) => Promise<{ value: string } | null>, wide = false): HTMLElement => {
      const field = h('input', { class: 'cv-design-value', type: 'text', value, spellcheck: false, attrs: { 'aria-label': label } });
      let shown = value;
      const go = (): void => {
        if (field.value === shown) return;
        shown = field.value;
        void apply(field.value).then(
          (answer) => {
            if (!answer) return this.deps.report('The page did not take it: the element may be gone');
            field.value = answer.value;
            shown = answer.value;
            // The panel's values are what the page shows now (it is drawn from them when it opens again).
            if (inst.designLook && label === 'Words') inst.designLook.text = answer.value;
            else if (inst.designLook && (DESIGN_PROPS as readonly string[]).includes(label)) inst.designLook.props[label as DesignProp] = answer.value;
          },
          (error: unknown) => this.deps.report(error),
        );
      };
      field.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          go();
        }
      });
      field.addEventListener('change', go);
      return h('label', { class: `cv-design-row${wide ? ' wide' : ''}${changed ? ' changed' : ''}`, dataset: { what: label } }, h('span', { class: 'cv-design-label' }, label), field);
    };
    const changes = inst.marks.find((mark) => mark.n === n)?.words ?? '';
    const changedProp = (prop: string): boolean => designChanged(changes, prop);
    const design = (body: { prop: DesignProp; value: string } | { text: string | null }): Promise<{ value: string } | null> => api.invoke('marks:design', { threadId: inst.threadId, n, ...body });
    if (look.text !== null) panel.append(row('Words', look.text, designChanged(changes, 'Words'), (value) => design({ text: value === '' ? null : value }), true));
    // The most often changed properties first; the rest a press away, and shown anyway once one of them was changed.
    const rest = DESIGN_PROPS.filter((prop) => !DESIGN_FIRST.includes(prop));
    const all = inst.designMore || rest.some((prop) => changedProp(prop));
    for (const prop of all ? DESIGN_PROPS : DESIGN_FIRST) panel.append(row(prop, look.props[prop], changedProp(prop), (value) => design({ prop, value })));
    if (!all)
      panel.append(
        h(
          'button',
          {
            class: 'btn sm ghost cv-design-more',
            type: 'button',
            title: rest.join(', '),
            on: {
              click: () => {
                inst.designMore = true;
                this.fillDesign(inst);
                inst.designEl.querySelector<HTMLInputElement>(`input[aria-label="${rest[0]}"]`)?.focus({ preventScroll: true });
              },
            },
          },
          'More: line height, spacing, size, opacity',
        ),
      );
    panel.append(
      h(
        'p',
        { class: 'cv-design-note' },
        'Changed on the page only, at once; your next message asks the agent to make it so in the source. An empty field sets it back.',
      ),
    );
    return panel;
  }

  /** Opens or closes a mark's design panel: what it shows is read from the page each time it opens. */
  private toggleDesign(inst: Instance, n: number): void {
    if (inst.designing === n) {
      inst.designing = null;
      inst.designLook = null;
      this.drawPics(inst);
      this.fillDesign(inst);
      return;
    }
    inst.designing = n;
    inst.designLook = null;
    inst.designMore = false;
    this.drawPics(inst);
    this.fillDesign(inst);
    void api.invoke('marks:look', { threadId: inst.threadId, n }).then(
      (look) => {
        if (inst.designing !== n) return;
        if (!look) {
          inst.designing = null;
          this.deps.report('Its page is not marked any more: mark the element again');
        }
        inst.designLook = look;
        this.drawPics(inst);
        this.fillDesign(inst);
        inst.designEl.querySelector<HTMLInputElement>('.cv-design-value')?.focus({ preventScroll: true });
      },
      (error: unknown) => this.deps.report(error),
    );
  }

  /** Redraws the design panel in place: when it opens, when its data arrives, when it closes. */
  private fillDesign(inst: Instance): void {
    clear(inst.designEl);
    const n = inst.designing;
    inst.designEl.hidden = n === null;
    if (n !== null) inst.designEl.append(this.designPanel(inst, n));
  }

  /** Marks the open panel's changed rows, from the mark's text: set in place, so the fields stay. */
  private markDesign(inst: Instance): void {
    const words = inst.marks.find((mark) => mark.n === inst.designing)?.words ?? '';
    for (const row of inst.designEl.querySelectorAll<HTMLElement>('.cv-design-row')) row.classList.toggle('changed', designChanged(words, row.dataset['what'] ?? ''));
  }

  /** What the dev server's check after the last turn found on its page, when there is something and it was not dismissed. */
  private checkOf(inst: Instance): { url: string; problems: string[] } | null {
    const preview = this.deps.store.state.previews[inst.threadId];
    const problems = preview?.check?.problems ?? [];
    if (!preview?.url || problems.length === 0 || JSON.stringify(problems) === inst.checkSeen) return null;
    return { url: preview.url, problems };
  }

  private drawPics(inst: Instance): void {
    clear(inst.picsEl);
    const check = this.checkOf(inst);
    inst.checkShown = JSON.stringify(check);
    inst.picsEl.hidden = check === null && inst.images.length === 0 && inst.quotes.length === 0 && inst.pastes.length === 0 && inst.clips.length === 0 && inst.files.length === 0 && inst.marks.length === 0 && inst.answerFiles.length === 0;
    // The dev server's page after the last turn: what it reported wrong, as the first chip. Its label adds it to the next
    // message as a quote; its cross dismisses it. Nothing goes to the agent without the press.
    if (check) {
      const count = check.problems.length;
      const put = (): void => {
        inst.checkSeen = JSON.stringify(check.problems);
        this.drawPics(inst);
      };
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-paste cv-check-chip', title: `${check.url} after the last turn:\n${check.problems.join('\n')}` },
          icon('alert', 12),
          h(
            'button',
            {
              class: 'cv-check-words',
              type: 'button',
              title: 'Goes with your next message, as a quote',
              on: {
                click: () => {
                  if (inst.quotes.length >= QUOTES_MAX) return this.deps.report(`At most ${QUOTES_MAX} quotes go with a message`);
                  inst.quotes.push({ text: `After your last turn, ${check.url} showed ${count === 1 ? 'this problem' : 'these problems'}:\n${check.problems.map((problem) => `- ${problem}`).join('\n')}`, turn: null });
                  put();
                  if (inst.loaded) this.drawBar(inst, inst.loaded);
                  inst.input.focus({ preventScroll: true });
                },
              },
            },
            `The page: ${count} ${count === 1 ? 'problem' : 'problems'}`,
          ),
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Put it away', attrs: { 'aria-label': 'Put the page’s problems away' }, on: { click: put } }, icon('x', 11)),
        ),
      );
    }
    // What a page, a board, a terminal or a window handed this conversation: a chip each, first, that says what and from
    // where; its label opens the content in a box at the end of the row (one box at a time, pastes included), its cross
    // removes it. The press leaves focus in the field.
    const peeks: PastePeek[] = [];
    const clipPeeks: PastePeek[] = [];
    if (inst.clipOpen !== null && inst.clipOpen >= inst.clips.length) inst.clipOpen = null;
    inst.clips.forEach((clip, index) => {
      const drop = (): void => {
        inst.clips.splice(index, 1);
        if (inst.clipOpen === index) inst.clipOpen = null;
        else if (inst.clipOpen !== null && inst.clipOpen > index) inst.clipOpen -= 1;
        this.drawPics(inst);
        this.keepDraft(inst);
        if (inst.loaded) this.drawBar(inst, inst.loaded);
      };
      const peek = pastePeek(clip.text, {
        open: inst.clipOpen === index,
        scroll: inst.clipScroll,
        label: clip.label,
        region: `What it holds: ${clip.label}`,
        wordsClass: 'cv-paste-words',
        keepKeyboard: true,
        toggled: (open) => {
          if (open && inst.clipOpen !== null && inst.clipOpen !== index) clipPeeks[inst.clipOpen]?.set(false);
          if (open && inst.pasteOpen !== null) {
            peeks[inst.pasteOpen]?.set(false);
            inst.pasteOpen = null;
          }
          inst.clipOpen = open ? index : null;
          inst.clipScroll = 0;
        },
        scrolled: (top) => void (inst.clipScroll = top),
      });
      clipPeeks.push(peek);
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-paste cv-clip', dataset: { clip: clip.kind } },
          icon(CLIP_ICON[clip.kind], 12),
          peek.words,
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Take it out', attrs: { 'aria-label': `Take it out: ${clip.label}` }, on: { click: drop } }, icon('x', 11)),
        ),
      );
    });
    // Text quoted from answers: a chip each, first; its label scrolls back to the source, its cross removes it.
    inst.quotes.forEach((quote, index) => {
      const back = (): void => {
        const turn = quote.turn ? inst.scrollEl.querySelector<HTMLElement>(`.cv-turn[data-turn="${CSS.escape(quote.turn)}"]`) : null;
        turn?.scrollIntoView({ block: 'center', behavior: keyboardDriven() || prefersReducedMotion() ? 'auto' : 'smooth' });
      };
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-paste cv-quote-chip', title: quote.text.slice(0, 600) },
          icon('quote', 12),
          h('button', { class: 'cv-quote-words', type: 'button', title: 'Go to quoted response', on: { click: back } }, quote.text.replace(/\s+/g, ' ').trim().slice(0, 60)),
          h(
            'button',
            {
              class: 'iconbtn sm',
              type: 'button',
              title: 'Take it out',
              attrs: { 'aria-label': 'Take the quote out' },
              on: {
                click: () => {
                  inst.quotes.splice(index, 1);
                  this.drawPics(inst);
                  if (inst.loaded) this.drawBar(inst, inst.loaded);
                },
              },
            },
            icon('x', 11),
          ),
        ),
      );
    });
    // Text files sent whole with the message: a chip each, with its name; removed with its button.
    inst.files.forEach((file, index) => {
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-paste cv-file', title: file.text.slice(0, 600) },
          icon('file', 12),
          h('span', { class: 'cv-paste-words' }, file.name),
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Take it out', attrs: { 'aria-label': `Take ${file.name} out` }, on: { click: () => (inst.files.splice(index, 1), this.drawPics(inst), inst.loaded && this.drawBar(inst, inst.loaded)) } }, icon('x', 11)),
        ),
      );
    });
    // Files that go with the answer to the agent's question: a chip each, removed with its button.
    for (const file of inst.answerFiles) {
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-attached', title: `${file.name}: it goes with your answer` },
          icon('file', 12),
          h('span', { class: 'cv-attached-name' }, file.name),
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Take it out', attrs: { 'aria-label': `Take ${file.name} out` }, on: { click: () => ((inst.answerFiles = inst.answerFiles.filter((other) => other !== file)), this.drawPics(inst)) } }, icon('x', 11)),
        ),
      );
    }
    // What was marked on a page: each mark with its number, as on the page. On hover, its mark is emphasized there.
    for (const mark of inst.marks) {
      const deepen = (n: number | null): void => void api.invoke('marks:deepen', { threadId: inst.threadId, n }).catch(() => undefined);
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-spot', title: mark.words.slice(0, 600), on: { mouseenter: () => deepen(mark.n), mouseleave: () => deepen(null) } },
          h('span', { class: 'cv-spot-n' }, String(mark.n)),
          h('span', { class: 'cv-spot-words' }, mark.name),
          /^Changed on the page by the user/m.test(mark.words) ? h('span', { class: 'cv-spot-changed', title: 'Changed on the page' }) : null,
          h(
            'button',
            {
              class: 'iconbtn sm cv-spot-design',
              type: 'button',
              title: 'Change it on the page: its words, colours, type and spacing',
              attrs: { 'aria-label': `Change mark ${mark.n} on the page: ${mark.name}`, 'aria-pressed': String(inst.designing === mark.n) },
              on: { click: () => this.toggleDesign(inst, mark.n) },
            },
            icon('pencil', 11),
          ),
          h(
            'button',
            {
              class: 'iconbtn sm',
              type: 'button',
              title: 'Take this mark out',
              attrs: { 'aria-label': `Take mark ${mark.n} out: ${mark.name}` },
              on: {
                focus: () => deepen(mark.n),
                blur: () => deepen(null),
                click: () => {
                  void api.invoke('marks:drop', { threadId: inst.threadId, n: mark.n }).catch(() => undefined);
                  this.unmark(inst.itemId, mark.n);
                },
              },
            },
            icon('x', 11),
          ),
        ),
      );
    }
    // A paste's label opens it in a box at the end of the row, one paste at a time; the press leaves focus in the field.
    if (inst.pasteOpen !== null && inst.pasteOpen >= inst.pastes.length) inst.pasteOpen = null;
    inst.pastes.forEach((paste, index) => {
      const drop = (): void => {
        inst.pastes.splice(index, 1);
        if (inst.pasteOpen === index) inst.pasteOpen = null;
        else if (inst.pasteOpen !== null && inst.pasteOpen > index) inst.pasteOpen -= 1;
        this.drawPics(inst);
        if (inst.loaded) this.drawBar(inst, inst.loaded);
      };
      const peek = pastePeek(paste, {
        open: inst.pasteOpen === index,
        scroll: inst.pasteScroll,
        wordsClass: 'cv-paste-words',
        keepKeyboard: true,
        toggled: (open) => {
          // Another paste's box gives way to this one at once.
          if (open && inst.pasteOpen !== null && inst.pasteOpen !== index) peeks[inst.pasteOpen]?.set(false);
          if (open && inst.clipOpen !== null) {
            clipPeeks[inst.clipOpen]?.set(false);
            inst.clipOpen = null;
          }
          inst.pasteOpen = open ? index : null;
          inst.pasteScroll = 0;
        },
        scrolled: (top) => void (inst.pasteScroll = top),
      });
      peeks.push(peek);
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-paste' },
          // A command's output (`!`) is labelled by its command.
          paste.startsWith('$ ') ? icon('terminal', 12) : icon('clipboard', 12),
          peek.words,
          h(
            'button',
            {
              class: 'iconbtn sm',
              type: 'button',
              title: 'Unfold it into the field',
              on: {
                click: () => {
                  drop();
                  this.insert(inst.itemId, paste);
                },
              },
            },
            icon('expand', 11),
          ),
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Take it out', on: { click: drop } }, icon('x', 11)),
        ),
      );
    });
    inst.images.forEach((image, index) => {
      const img = h('img', { attrs: { alt: 'A picture to send' } });
      img.src = image.url;
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-pic' },
          img,
          h(
            'button',
            {
              class: 'iconbtn sm',
              type: 'button',
              title: 'Take it out',
              on: {
                click: () => {
                  inst.images.splice(index, 1);
                  this.drawPics(inst);
                  if (inst.loaded) this.drawBar(inst, inst.loaded);
                },
              },
            },
            icon('x', 11),
          ),
        ),
      );
    });
    // The pastes' boxes stand after every chip, on a row of their own (only the open one is shown).
    for (const peek of [...clipPeeks, ...peeks]) inst.picsEl.append(peek.box);
    requestAnimationFrame(() => [...clipPeeks, ...peeks].forEach((peek) => peek.restore()));
  }

  // ----- completing a command or a file name ---------------------------------------------------

  /** The button beside the field: the trigger character is inserted at the caret, and the list opens. */
  private startCompletion(inst: Instance, sign: '/' | '@'): void {
    const input = inst.input;
    if (sign === '/' && input.value.trim() !== '') {
      // A command stands at the start of a message.
      input.focus({ preventScroll: true });
      input.setSelectionRange(0, 0);
    }
    const at = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, at);
    const lead = sign === '@' && before !== '' && !/\s$/.test(before) ? ' ' : '';
    input.setRangeText(`${lead}${sign}`, at, input.selectionEnd ?? at, 'end');
    input.focus({ preventScroll: true });
    this.typed(inst);
  }

  /** Looks at the word before the caret: `/…` at the start of the message is a command, `@…` after a space a file. */
  private complete(inst: Instance): void {
    const input = inst.input;
    const at = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, at);
    const command = /^\/([\w:-]*)$/.exec(before);
    const file = /(?:^|\s)@([^\s@]*)$/.exec(before);
    // A pull request of the repository, by its number or a word of its title, at the start of a word.
    const pull = /(?:^|[\s(])#([\w-]{0,40})$/.exec(before);
    // One of the agent's skills, named with `$` (T3 Code's `$deploy`): not money (`$5`, `$10k`).
    const skills = inst.loaded?.view.catalog.skills ?? [];
    const skill = skills.length > 0 ? /(?:^|\s)\$([A-Za-z_][\w:-]*|)$/.exec(before) : null;
    // A program with its own commands and skills (T3 Code): the two T3 Code's composer carries out, then the program's
    // commands for this folder (`/compact` only as the whole message), then every skill as `/skill:<name>`. Else Mozel's
    // own commands first, then the agent's (one with the same name as Mozel's is left out: Mozel handles it): its own
    // custom commands and skills among them.
    const held = isT3Thread(inst.threadId);
    // An Orca chat: Orca's own `/clear` and `/compact` (from its catalog), and a branch where Orca can branch its agent;
    // Mozel's goal and heartbeat are for its own agents (Orca would not carry them out).
    const orca = hostOfConversation(inst.threadId)?.hostId === 'orca';
    const ours = held ? CATALOG_COMMANDS : orca ? OWN_COMMANDS.filter((one) => one.name === 'branch' && inst.loaded?.view.capabilities.fork === true) : [...OWN_COMMANDS];
    const whole = input.value.slice(at).trim() === '' && inst.images.length === 0 && inst.files.length === 0 && inst.pastes.length === 0 && inst.clips.length === 0;
    const commands: Array<{ name: string; says: string; hint: string; skill?: string }> = [...ours, ...(inst.loaded?.view.catalog.commands ?? []).filter((entry) => !ours.some((own) => own.name === entry.name) && (entry.name !== 'compact' || whole)), ...(held ? skills.map((entry) => ({ name: `skill:${entry.name}`, says: `${entry.says}${entry.scope ? ` · ${entry.scope}` : ''}`, hint: '', skill: entry.name })) : [])];
    if (command && commands.length > 0) {
      const typed = (command[1] ?? '').toLowerCase();
      const items: CompletionItem[] = commands
        .filter((entry) => entry.name.toLowerCase().includes(typed))
        .sort((a, b) => Number(b.name.toLowerCase().startsWith(typed)) - Number(a.name.toLowerCase().startsWith(typed)))
        .slice(0, 8)
        .map((entry) => (entry.skill !== undefined ? { value: `$${entry.skill} `, label: `/${entry.name}`, says: entry.says, sign: 'sparkle' as const } : { value: `/${entry.name} `, label: `/${entry.name}`, says: entry.says }));
      inst.completion = items.length > 0 ? { kind: 'command', from: 0, items, index: 0 } : null;
      this.drawCompletion(inst);
      return;
    }
    if (skill) {
      const typed = (skill[1] ?? '').toLowerCase();
      const from = at - typed.length - 1;
      const items: CompletionItem[] = skills
        .filter((entry) => entry.name.toLowerCase().includes(typed) || entry.says.toLowerCase().includes(typed))
        .sort((a, b) => Number(b.name.toLowerCase().startsWith(typed)) - Number(a.name.toLowerCase().startsWith(typed)))
        .slice(0, 8)
        .map((entry) => ({ value: `$${entry.name} `, label: entry.name, says: `${entry.says}${entry.scope ? ` · ${entry.scope} skill` : ''}` }));
      inst.completion = items.length > 0 ? { kind: 'skill', from, items, index: 0 } : null;
      this.drawCompletion(inst);
      return;
    }
    if (pull) {
      const typed = (pull[1] ?? '').toLowerCase();
      const from = at - typed.length - 1;
      const asked = (inst.completionAsked += 1);
      void api
        .invoke('agent:pulls', { threadId: inst.threadId })
        .then(({ list }) => {
          if (asked !== inst.completionAsked) return;
          const items: CompletionItem[] = list
            .filter((line) => typed === '' || (/^\d+$/.test(typed) ? String(line.number).startsWith(typed) : line.title.toLowerCase().includes(typed)))
            .slice(0, 8)
            .map((line) => ({
              value: `#${line.number} `,
              label: `#${line.number} ${line.title}`,
              says: `${line.state === 'open' ? (line.draft ? 'draft' : 'open') : line.state}${line.head !== '' ? ` · ${line.head}` : ''}`,
              pull: { number: line.number, ref: pullRequestRef(line) },
            }));
          inst.completion = items.length > 0 ? { kind: 'pull', from, items, index: 0 } : null;
          this.drawCompletion(inst);
        })
        .catch(() => undefined);
      return;
    }
    if (file) {
      const typed = file[1] ?? '';
      const from = at - typed.length - 1;
      const asked = (inst.completionAsked += 1);
      void api
        .invoke('agent:find-files', { threadId: inst.threadId, query: typed })
        .then((found: FileMatch[]) => {
          if (asked !== inst.completionAsked) return;
          const files: CompletionItem[] = found.slice(0, 8).map((match) => ({ value: `@${match.path} `, label: match.name, says: match.path }));
          // The other conversations by name: chosen, the last thing that one said is quoted here, to be read before sending.
          const wanted = typed.toLowerCase();
          const others: CompletionItem[] = this.deps.store.state.threads
            .filter((other) => other.id !== inst.threadId && other.lastSaid !== '' && (wanted === '' || other.title.toLowerCase().includes(wanted)))
            .slice(0, 3)
            .map((other) => ({ value: '', label: other.title, says: 'A conversation: what it said last, as a quote', make: () => this.quoteOf(other.id, other.title, inst.input.value.slice(0, from)) }));
          // A model of the agent's, by part of its name (two letters at least): named for the agent, as T3 Code's `@` does.
          const preset = inst.loaded?.view.thread.presetId ?? '';
          // Requested each time: if the answer changed and nothing newer was requested, the list is rebuilt with it.
          const asking = inst.completionAsked;
          void api.invoke('agent:models').then(
            (list) => {
              const changed = JSON.stringify(list) !== JSON.stringify(this.otherModels);
              this.otherModels = list;
              if (changed && asking === inst.completionAsked) this.complete(inst);
            },
            () => undefined,
          );
          // Then another agent's models (as `@opus:opencode` in T3 Code): named for delegating; the conversation's model stays.
          const [modelPart, agentPart] = typed.split(/[:/]/);
          const theirs: CompletionItem[] = preset === '' ? [] : this.otherModels.filter((known) => known.presetId !== preset && (agentPart === undefined || known.name.toLowerCase().includes(agentPart.toLowerCase()))).flatMap((known) => modelMentions(known.models, modelPart ?? typed, 2).map((model) => ({ value: `${modelMention(known.presetId, model.id)} `, label: `${model.name} · ${known.name}`, says: `A model of ${known.name}, named for the agent: start_task may give a task to it` })));
          const models: CompletionItem[] = preset === '' ? [] : modelMentions(inst.loaded?.view.catalog.models ?? [], typed).map((model) => ({ value: `${modelMention(preset, model.id)} `, label: model.name, says: `A model, named for the agent · ${model.id}`, sign: 'sparkle' as const }));
          const items = [...models, ...theirs.slice(0, 3), ...files.slice(0, 8 - others.length - models.length - Math.min(3, theirs.length)), ...others];
          inst.completion = items.length > 0 ? { kind: 'file', from, items, index: 0 } : null;
          this.drawCompletion(inst);
        })
        .catch(() => undefined);
      return;
    }
    this.endCompletion(inst);
  }

  private endCompletion(inst: Instance): void {
    inst.completionAsked += 1;
    if (!inst.completion && inst.completeEl.hidden) return;
    inst.completion = null;
    this.drawCompletion(inst);
  }

  private drawCompletion(inst: Instance): void {
    const completion = inst.completion;
    clear(inst.completeEl);
    inst.completeEl.hidden = !completion;
    if (!completion) return;
    completion.items.forEach((item, index) => {
      const row = h(
        'button',
        { class: `cv-complete-row${index === completion.index ? ' on' : ''}`, type: 'button', attrs: { role: 'option', 'aria-selected': String(index === completion.index) } },
        icon(item.sign ?? (completion.kind === 'command' ? 'slash' : completion.kind === 'pull' ? 'branch' : completion.kind === 'skill' ? 'sparkle' : 'file'), 12),
        h('span', { class: 'cv-complete-label' }, item.label),
        h('span', { class: 'cv-complete-says' }, h('bdi', {}, item.says)),
      );
      // The press must not take focus from the field.
      row.addEventListener('mousedown', (event) => event.preventDefault());
      row.addEventListener('click', () => this.accept(inst, item));
      inst.completeEl.append(row);
    });
  }

  /**
   * The last thing another conversation said, as a quote with its source. `before`: the text it will follow (a quote
   * begins a line).
   */
  private async quoteOf(threadId: string, title: string, before: string): Promise<string> {
    const view = await api.invoke('agent:view', { threadId });
    const turn = view?.thread.turns.at(-1)?.id;
    const said = (view?.thread.entries ?? []).filter((entry) => entry.kind === 'text' && entry.turn === turn && entry.parent === null).map((entry) => (entry.kind === 'text' ? entry.text.trim() : ''));
    const words = said.join('\n\n').slice(0, QUOTE_MAX);
    if (words === '') return '';
    const quote = words
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
    // Its address goes with it: the agent may read the whole conversation (read_conversation), as T3 Code's reference allows.
    return `${before !== '' && !before.endsWith('\n') ? '\n' : ''}${quote}\n\nFrom the conversation “${title}” (mozel://conversation/${threadId}).\n`;
  }

  private accept(inst: Instance, item: CompletionItem): void {
    const completion = inst.completion;
    if (!completion) return;
    const input = inst.input;
    const to = input.selectionStart ?? input.value.length;
    if (item.make) {
      // Made now (it is read from elsewhere), and written where the word stood, if the field's text is unchanged.
      const was = input.value;
      this.endCompletion(inst);
      void item
        .make()
        .then((text) => {
          if (input.value !== was) return;
          input.setRangeText(text, completion.from, to, 'end');
          this.typed(inst);
        })
        .catch((error: unknown) => this.deps.report(error));
      return;
    }
    // T3 Code's /model: the word is removed, and the model menu opens.
    if (completion.kind === 'command' && item.value === '/model ' && isT3Thread(inst.threadId)) {
      input.setRangeText('', completion.from, to, 'end');
      this.endCompletion(inst);
      this.typed(inst);
      inst.barEl.querySelector<HTMLButtonElement>('.cv-pick.model')?.click();
      return;
    }
    input.setRangeText(item.value, completion.from, to, 'end');
    if (completion.kind === 'file' && item.value.trim().startsWith('@')) inst.named.add(item.value.trim());
    if (item.pull && !inst.pulls.some((pull) => pull.number === item.pull!.number)) inst.pulls.push(item.pull);
    this.endCompletion(inst);
    this.grow(inst);
    this.keepDraft(inst);
    if (inst.loaded) this.drawBar(inst, inst.loaded);
  }

  /**
   * A page the agent showed (T3 Code's html_render) drawn where its link stands, as T3 Code draws it: a frame of
   * Mozel's own page scheme, without network, its scripts in an opaque origin (`sandbox="allow-scripts"`: no popups,
   * no access to the top page or to Mozel), at the height T3 Code asked for. Its address is kept per thread for redraws.
   */
  private embedFrames(inst: Instance, el: HTMLElement): void {
    for (const link of el.querySelectorAll<HTMLAnchorElement>('a[title^="mozel-frame:"]')) {
      const { id, height } = frameOf(link.title);
      if (!FRAME_ID.test(id)) continue;
      const frame = document.createElement('iframe');
      frame.className = 'cv-frame';
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('loading', 'lazy');
      const title = link.closest('.cv-said')?.querySelector('strong')?.textContent ?? 'A page';
      frame.title = title;
      // At most a reading height in the turn; the whole page is a press away (Open in Mozel).
      frame.style.height = `${Math.min(height, 640)}px`;
      // In the turn the page is a still preview (it takes no clicks and no scrolling, which would move it); pressed, it
      // opens large above the conversation, live (`showFrame`).
      frame.tabIndex = -1;
      const box = h('button', { class: 'cv-frame-box', type: 'button', title: 'Show the page large', attrs: { 'aria-label': `Show “${title}” large` } }, frame, h('span', { class: 'cv-frame-grow', attrs: { 'aria-hidden': 'true' } }, icon('expand', 13)));
      box.addEventListener('click', () => {
        if (frame.src) this.showFrame(inst, frame.src, title, box);
      });
      const at = link.closest('p') ?? link;
      at.before(box);
      // Its link becomes a button under it: Open in Mozel, a tab on the left in the project's folder.
      link.classList.add('cv-frame-open');
      at.classList.add('cv-frame-foot');
      const known = inst.frames.get(id);
      const address = known ?? api.invoke('agent:frame-address', { threadId: inst.threadId, id }).then((answer) => answer.address);
      inst.frames.set(id, address);
      address.then(
        (src) => (frame.src = src),
        () => {
          inst.frames.delete(id);
          frame.remove();
        },
      );
    }
  }

  /**
   * A page the agent showed, large above the conversation: the same no-network page in the same sandbox, live; the
   * close button, a press outside it, or Escape (while focus is not inside the page) closes it and returns focus to
   * the preview.
   */
  private showFrame(inst: Instance, src: string, title: string, from: HTMLElement): void {
    inst.el.querySelector('.cv-picview')?.remove();
    const close = (): void => {
      view.remove();
      from.focus({ preventScroll: true });
    };
    const page = document.createElement('iframe');
    page.className = 'cv-frameview-page';
    page.setAttribute('sandbox', 'allow-scripts');
    page.setAttribute('referrerpolicy', 'no-referrer');
    page.title = title;
    page.src = src;
    const shut = h('button', { class: 'iconbtn cv-picview-close', type: 'button', title: 'Close', attrs: { 'aria-label': 'Close the page' } }, icon('x', 14));
    shut.addEventListener('click', close);
    const view = h(
      'div',
      {
        class: 'cv-picview cv-frameview',
        attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        on: {
          click: (event) => {
            if (event.target === view) close();
          },
          keydown: (event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            close();
          },
        },
      },
      page,
      shut,
    );
    inst.el.append(view);
    shut.focus({ preventScroll: true });
  }

  /** A page the agent showed (T3 Code's html_render), opened beside the conversation as a page without network. */
  private openFrame(inst: Instance, id: string): void {
    void api.invoke('agent:open-frame', { threadId: inst.threadId, id }).catch((error: unknown) => this.deps.report(error));
  }

  private openPage(inst: Instance, file: string): void {
    void api.invoke('agent:open-page', { threadId: inst.threadId, path: file }).catch((error: unknown) => this.deps.report(error));
  }

  /** The agents that could give a second opinion, in a menu under the button; the one chosen does, in a side conversation. */
  private async secondOpinion(inst: Instance, anchor: HTMLElement): Promise<void> {
    const others = await api.invoke('agent:others', { threadId: inst.threadId }).catch(() => []);
    if (others.length === 0) return this.deps.report('No other agent is on this machine to ask: add one in Settings › Agents');
    this.menu(
      inst,
      anchor,
      others.map((other) => ({
        label: other.name,
        says: 'Reads the work in a branch beside this one and says what it thinks; it changes nothing',
        run: () => void api.invoke('agent:second-opinion', { threadId: inst.threadId, presetId: other.presetId }).catch((error: unknown) => this.deps.report(error)),
      })),
    );
  }

  /** Hands the conversation to another agent (main/agent/engine.ts `handOver`); its bar is then drawn for that agent. */
  private async handOver(inst: Instance, presetId: string): Promise<void> {
    try {
      await api.invoke('agent:hand-over', { threadId: inst.threadId, presetId });
      this.deps.threads.refresh(inst.threadId);
    } catch (error) {
      this.deps.report(error);
    }
  }

  // ----- a small menu ----------------------------------------------------------------------------

  /** Everything a conversation can do beyond its field, in one menu: review, setup, find; rewind, branch, a second opinion; snooze, settle. */
  private moreMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    if (isT3Thread(thread.id)) return this.t3Menu(inst, anchor);
    if (hostOfConversation(thread.id)?.hostId === 'orca') return this.orcaMenu(inst, anchor);
    const item = this.deps.store.state.snapshot?.items[inst.itemId];
    const task = taskOfItem(this.deps.store.state.tasks, item);
    const busy = thread.turns.some((turn) => turn.status === 'running');
    const last = busy ? null : (thread.turns.at(-1) ?? null);
    const answered = last !== null && thread.entries.some((entry) => entry.turn === last.id && entry.kind === 'text' && entry.parent === null);
    const sleeping = thread.snooze !== null && thread.snooze > Date.now();
    const fail = (error: unknown): void => this.deps.report(error);
    const items: Array<{ label: string; says?: string; rule?: boolean; checked?: boolean; run: () => void }> = [
      { label: 'Changes and review', says: task ? 'Commit, merge, a pull request' : 'What the last message changed', run: () => this.deps.review(inst.itemId, inst.threadId, thread.turns.at(-1)?.id ?? null) },
      { label: 'Agent setup', says: 'What it is given before your words', run: () => this.deps.agentSetup(inst.itemId) },
      { label: 'Find in thread', run: () => this.deps.find() },
      // Renamed by its agent, replacing a hand-given name too: this is an explicit request.
      ...(task && answered
        ? [
            {
              label: 'Write a Title',
              says: task.branch ? 'Its agent names it from the work, and its branch while that is only on this Mac' : 'Its agent names it from the work',
              run: () =>
                void api
                  .invoke('task:name', { taskId: task.id })
                  .then((result) => (result.ok ? undefined : this.deps.report(result.message)))
                  .catch(fail),
            },
          ]
        : []),
      { label: 'Open the folder in…', says: 'An editor, a terminal or a Git app of yours', run: () => void api.invoke('agent:open-in', { threadId: inst.threadId }).catch(fail) },
      // The iOS Simulator beside it: its screen, to look at and to give to the agent.
      ...(this.deps.simulator ? [{ label: 'iOS Simulator', says: 'Its screen beside the conversation, to give it as a picture', run: () => this.deps.simulator!() }] : []),
      // A quick chat promoted to a project of its own: its review, where its row stands.
      ...((): Array<{ label: string; says: string; run: () => void }> => {
        const task = this.deps.store.state.tasks.find((candidate) => candidate.threadId === inst.threadId);
        const scratch = this.deps.store.state.info?.scratch;
        return task && scratch && task.root === scratch && !task.repository ? [{ label: 'Make It a Project…', says: 'A project of its own: what it made committed, branched and reviewed', run: () => this.deps.review(inst.itemId, inst.threadId, null) }] : [];
      })(),
      // The conversation in a window of its own (another screen, beside the work); its tab stays here.
      ...(this.deps.solo ? [] : [{ label: 'Open in New Window', says: 'This conversation in a window of its own; it stays a tab here', run: () => void api.invoke('conversation:window', { itemId: inst.itemId }).catch(fail) }]),
      // Folders it may work in besides its own: add another, or remove one.
      // Its agent's own sandbox: writes only to its folders, every site asked for (Claude Code), no network (Codex).
      {
        label: 'Run in a Sandbox',
        says: thread.sandboxed ? 'Writes only to its folders; each site is asked for first' : 'Its agent’s own sandbox: writes only to its folders, each site asked for first',
        checked: thread.sandboxed === true,
        run: () => void api.invoke('agent:sandbox', { threadId: inst.threadId, on: thread.sandboxed !== true }).catch(fail),
      },
      this.keepSignInsRow(inst),
      // In the project's own checkout: it can move to a worktree of its own; main asks first.
      ...(task && task.isolation === 'local' && task.repository && !busy
        ? [{ label: 'Move to a Worktree…', says: 'A branch of its own beside your folder; the conversation goes on there', run: () => void api.invoke('task:to-worktree', { taskId: task.id }).catch(fail) }]
        : []),
      { label: 'Give It Another Folder…', says: (thread.dirs ?? []).length > 0 ? `It works in ${1 + (thread.dirs ?? []).length} folders` : 'A folder it may work in besides its own', run: () => void api.invoke('agent:add-dir', { threadId: inst.threadId }).catch(fail) },
      ...(thread.dirs ?? []).map((dir) => ({ label: `Take Back ${dir.split('/').filter(Boolean).pop() ?? dir}`, says: shortenPath(dir, this.deps.store.state.info?.homeDir), run: () => void api.invoke('agent:remove-dir', { threadId: inst.threadId, dir }).catch(fail) })),
      { label: 'Save as Markdown…', says: 'What was said and done, to read', run: () => void api.invoke('agent:export', { threadId: inst.threadId, format: 'markdown' }).catch(fail) },
      { label: 'Save as JSON…', says: 'Everything it holds, for a program', run: () => void api.invoke('agent:export', { threadId: inst.threadId, format: 'json' }).catch(fail) },
    ];
    const back: typeof items = [];
    if (last !== null) {
      back.push({ label: 'Take back your last message', says: 'Back into the field; the files stay', run: () => void this.rewind(inst, last.id, false) });
      if (last.before) back.push({ label: 'Take it back with its files', says: 'The folder too, as it was before', run: () => void this.rewind(inst, last.id, true) });
    }
    back.push({ label: 'Branch off', says: 'A new conversation that knows all of this', run: () => void api.invoke('agent:fork', { threadId: inst.threadId, turnId: null }).catch(fail) });
    // The state before each rewind (kept for a week): opened as a conversation of its own, beside this one.
    for (const aside of inst.asides) {
      const when = new Date(aside.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const until = new Date(aside.until).toLocaleDateString([], { month: 'short', day: 'numeric' });
      back.push({ label: 'Bring back what was put aside', says: `${aside.turns} ${aside.turns === 1 ? 'message' : 'messages'} from before ${when}; kept until ${until}`, run: () => void api.invoke('score:bring-back', { asideId: aside.id }).catch(fail) });
    }
    if (!busy && thread.handoff === null && thread.entries.some((entry) => entry.kind === 'user')) back.push({ label: 'Make it shorter', says: compactWords(compactWay(thread.driver, inst.loaded?.view.catalog.commands ?? [])), run: () => void api.invoke('agent:compact', { threadId: inst.threadId }).catch(fail) });
    if (answered) back.push({ label: 'A second opinion', says: 'Another agent reads it, changing nothing', run: () => void this.secondOpinion(inst, anchor) });
    const later: typeof items = sleeping
      ? [{ label: 'Wake', says: 'Its mark calls again', run: () => void api.invoke('agent:snooze', { threadId: inst.threadId, until: null }).catch(fail) }]
      : snoozeTimes(Date.now()).map((time) => ({ label: `Snooze ${time.name.toLowerCase()}`, says: '', run: () => void api.invoke('agent:snooze', { threadId: inst.threadId, until: time.until }).catch(fail) }));
    if (inst.loaded?.view.capabilities.plan) later.push({ label: 'Plan with…', says: thread.planModel ? `${thread.planModel}, then it builds with its own` : 'The same model it builds with', run: () => this.planModelMenu(inst, anchor) });
    later.push({ label: 'Token limit…', says: thread.tokenLimit ? `${tokenWords(tokensUsed(thread))} of ${tokenWords(thread.tokenLimit)} used` : 'No limit: how many tokens it may use', run: () => this.limitMenu(inst, anchor) });
    if (task && !thread.resident) later.push({ label: 'Archive', says: 'The tab goes; the work is kept under Archived', run: () => void api.invoke('agent:settle', { itemId: inst.itemId }).catch(fail) });
    const ruled = (group: typeof items): typeof items => group.map((entry, index) => (index === 0 ? { ...entry, rule: true } : entry));
    this.menu(inst, anchor, [...items, ...ruled(back), ...ruled(later)]);
  }

  /**
   * More for a conversation T3 Code holds: what Mozel can do with it as it stands (find, its contents, reading aloud,
   * a window of its own, saving it), settling it (in T3 Code too), and T3 Code itself for what only T3 Code does
   * (branching, rewinding, the agent's own settings).
   */
  private t3Menu(inst: Instance, anchor: HTMLElement): void {
    const fail = (error: unknown): void => this.deps.report(error);
    // What T3 Code's list says of it (the row's own facts): snoozed, read.
    const line = this.deps.store.state.threads.find((one) => one.id === inst.threadId);
    const sleeping = line?.snooze !== null && line?.snooze !== undefined && line.snooze > Date.now();
    const unseen = line?.unseen ?? false;
    const items: Array<{ label: string; says?: string; rule?: boolean; checked?: boolean; run: () => void }> = [
      { label: `Find in ${conversationWord('t3')}`, run: () => this.deps.find() },
      // The thread's folder is known (its worktree, or its project's): opened in one of the user's apps, or the iOS
      // Simulator beside it.
      { label: 'Open the folder in…', says: 'An editor, a terminal or a Git app of yours', run: () => void api.invoke('agent:open-in', { threadId: inst.threadId }).catch(fail) },
      ...(this.deps.simulator ? [{ label: 'iOS Simulator', says: 'Its screen beside the conversation, to give it as a picture', run: () => this.deps.simulator!() }] : []),
      ...(this.deps.solo ? [] : [{ label: 'Open in New Window', says: 'This conversation in a window of its own; it stays a tab here', run: () => void api.invoke('conversation:window', { itemId: inst.itemId }).catch(fail) }]),
      { label: 'Save as Markdown…', says: 'What was said and done, to read', run: () => void api.invoke('agent:export', { threadId: inst.threadId, format: 'markdown' }).catch(fail) },
      this.keepSignInsRow(inst),
      // A quick chat (a thread in T3 Code's "No project", docs/decisions/0015-engine-to-t3.md) promoted to a T3 Code
      // project: T3 Code's own command, in its words. (T3 Code only: Orca's quick chats stand in Mozel's own Orca
      // project, which Orca cannot move a chat out of.)
      ...(isT3Thread(inst.threadId) && this.deps.store.state.tasks.find((candidate) => candidate.threadId === inst.threadId)?.quick ? [{ label: 'Make It a Project', says: 'A project of T3 Code’s own, under its folder; the thread goes with it', rule: true, run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'make-project' }).catch(fail) }] : []),
      // T3 Code's own row actions, where Mozel's More menu offers the same ideas: branch, snooze, settle.
      { label: 'Branch off', says: 'A new thread of T3 Code’s that knows all of this', rule: true, run: () => void api.invoke('agent:fork', { threadId: inst.threadId, turnId: null }).catch(fail) },
      { label: 'Snooze…', says: sleeping ? `Asleep until ${new Date(line?.snooze ?? 0).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}: wake it, or choose another time` : 'T3 Code’s own times, or one of yours; it sleeps in both', run: () => void this.t3SnoozeMenu(inst, anchor) },
      ...(unseen ? [] : [{ label: 'Mark as Unread', says: 'Its row calls until it is opened again, here and in T3 Code', run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'mark-unread' }).catch(fail) }]),
      { label: 'Copy Path', says: 'Its folder', run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'copy-path' }).catch(fail) },
      { label: 'Copy Thread ID', says: 'T3 Code’s own id of it', run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'copy-id' }).catch(fail) },
      { label: 'Archive', says: 'Kept in T3 Code’s Archived list; its project’s folder brings it back', rule: true, run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'archive' }).catch(fail) },
      { label: 'Open T3 Code', says: 'Going back and the agent’s own settings are T3 Code’s', rule: true, run: () => void api.invoke('t3:open').catch(fail) },
    ];
    this.menu(inst, anchor, items);
  }

  /**
   * More for a chat Orca holds, like T3 Code's: what Mozel does with it as it stands (find, its folder, a window of
   * its own, saving it), what Orca does through its own verbs (compact with its `/compact`, branch where Orca can branch
   * its agent, close it), and Orca itself for the rest. Entries for Mozel's own agents (the harness, a sandbox, a token
   * limit, snoozing, a second opinion) are not offered: Orca would not carry them out.
   */
  private orcaMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    const fail = (error: unknown): void => this.deps.report(error);
    const busy = thread.turns.some((turn) => turn.status === 'running');
    const said = thread.entries.some((entry) => entry.kind === 'user');
    const compact = (inst.loaded?.view.catalog.commands ?? []).some((one) => one.name === 'compact');
    // A bot's chat belongs to the bot in Orca: it is not closed there from here.
    const bots = botOfChat(this.deps.store.state.orcaBots, thread.id) !== null;
    const items: Array<{ label: string; says?: string; rule?: boolean; checked?: boolean; run: () => void }> = [
      { label: `Find in ${conversationWord('orca')}`, run: () => this.deps.find() },
      { label: 'Open the folder in…', says: 'An editor, a terminal or a Git app of yours', run: () => void api.invoke('agent:open-in', { threadId: inst.threadId }).catch(fail) },
      ...(this.deps.simulator ? [{ label: 'iOS Simulator', says: 'Its screen beside the conversation, to give it as a picture', run: () => this.deps.simulator!() }] : []),
      ...(this.deps.solo ? [] : [{ label: 'Open in New Window', says: 'This conversation in a window of its own; it stays a tab here', run: () => void api.invoke('conversation:window', { itemId: inst.itemId }).catch(fail) }]),
      { label: 'Save as Markdown…', says: 'What was said and done, to read', run: () => void api.invoke('agent:export', { threadId: inst.threadId, format: 'markdown' }).catch(fail) },
      this.keepSignInsRow(inst),
      ...(inst.loaded?.view.capabilities.fork === true ? [{ label: 'Branch off', says: 'A new chat of Orca’s that knows all of this', rule: true, run: () => void api.invoke('agent:fork', { threadId: inst.threadId, turnId: null }).catch(fail) }] : []),
      ...(compact && said && !busy ? [{ label: 'Make it shorter', says: 'Orca’s /compact: the agent sums up what was said', run: () => void api.invoke('agent:compact', { threadId: inst.threadId }).catch(fail) }] : []),
      { label: 'Copy Path', says: 'Its folder', rule: true, run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'copy-path' }).catch(fail) },
      { label: 'Copy Chat ID', says: 'Orca’s own id of it', run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'copy-id' }).catch(fail) },
      ...(bots ? [] : [{ label: 'Close in Orca', says: 'It leaves Orca’s tabs and list; Orca keeps it', rule: true, run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'archive' }).catch(fail) }]),
      { label: 'Open Orca', says: 'Going back and the agent’s own settings are Orca’s', rule: true, run: () => void api.invoke('hosts:open', { hostId: 'orca' }).catch(fail) },
    ];
    this.menu(inst, anchor, items);
  }

  /**
   * T3 Code's Snooze for one of its threads: T3 Code's own presets as its menu shows them (from its settings), Wake
   * while snoozed, and T3 Code's Custom… as Mozel's field (like the token limit's): "in 2 hours", "tomorrow 9:00",
   * "friday 14:00", "YYYY-MM-DD HH:MM".
   */
  private async t3SnoozeMenu(inst: Instance, anchor: HTMLElement): Promise<void> {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    const fail = (error: unknown): void => this.deps.report(error);
    const times = await api.invoke('t3:snooze-times').catch((error: unknown) => {
      fail(error);
      return [];
    });
    if (!this.instances.has(inst.itemId)) return;
    const snooze = this.deps.store.state.threads.find((one) => one.id === inst.threadId)?.snooze ?? null;
    const sleeping = snooze !== null && snooze > Date.now();
    const items: Array<{ label: string; says?: string; rule?: boolean; run: () => void }> = [
      ...(sleeping ? [{ label: 'Wake', says: 'Its mark calls again, here and in T3 Code', run: () => void api.invoke('agent:snooze', { threadId: inst.threadId, until: null }).catch(fail) }] : []),
      ...times.map((time, index) => ({ label: time.label, says: time.when, rule: sleeping && index === 0, run: () => void api.invoke('agent:snooze', { threadId: inst.threadId, until: time.until }).catch(fail) })),
    ];
    this.menu(inst, anchor, items, {
      label: 'Until a time of yours',
      placeholder: 'in 2 hours, tomorrow 9:00, friday 14:00',
      run: (value) => {
        const until = readSnoozeUntil(value, Date.now());
        if (until === null) return this.deps.report('A time after now: in 2 hours, tomorrow 9:00, friday 14:00, or 2026-11-25 09:00');
        void api.invoke('agent:snooze', { threadId: inst.threadId, until }).catch(fail);
      },
    });
  }

  /** T3 Code's Custom… from a row's menu (main sends `ui:snooze-custom`): that conversation's snooze menu, with its field. */
  snoozeCustom(itemId: string): void {
    const inst = this.instances.get(itemId);
    const more = inst?.el.querySelector<HTMLElement>('.cv-more-menu');
    if (!inst || !more) return;
    void this.t3SnoozeMenu(inst, more).then(() => inst.menu?.el.querySelector<HTMLInputElement>('.cv-menu-field')?.focus({ preventScroll: true }));
  }

  /** Runs what followed `!`, and puts its output beside the field. The field waits while it runs. */
  private async runShell(inst: Instance, command: string): Promise<void> {
    if (inst.pastes.length >= PASTES_MAX) return this.deps.report(`At most ${PASTES_MAX} pieces go beside a message`);
    inst.input.disabled = true;
    inst.el.classList.add('cv-shell-runs');
    try {
      const { output, code } = await api.invoke('agent:shell', { threadId: inst.threadId, command });
      inst.pastes.push(shellPaste(command, output, code));
      inst.input.value = '';
      this.endCompletion(inst);
      this.drawPics(inst);
      this.typed(inst);
    } catch (error) {
      this.deps.report(error);
    } finally {
      inst.input.disabled = false;
      inst.el.classList.remove('cv-shell-runs');
      inst.input.focus({ preventScroll: true });
    }
  }

  /** The model a conversation plans with (like Cursor's and Codex's planning model): one of its agent's, or its build model. */
  private planModelMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    const set = (model: string | null): void => void api.invoke('agent:plan-model', { threadId: inst.threadId, model }).catch((error: unknown) => this.deps.report(error));
    const models = inst.loaded?.view.catalog.models ?? [];
    this.menu(
      inst,
      anchor,
      [
        { label: 'The model it builds with', says: 'One model plans and builds', checked: !thread.planModel, run: () => set(null) },
        ...models.map((model, index) => ({ label: model.name, says: model.id === thread.model ? 'Also the one it builds with' : '', checked: thread.planModel === model.id, rule: index === 0, run: () => set(model.id) })),
      ],
      { label: 'Another model', placeholder: 'Its name, as the agent knows it', run: (name) => set(name) },
    );
  }

  /** A conversation's token limit: what it used, removing the limit, or writing a new one (2M, 500k). */
  private limitMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    const used = tokensUsed(thread);
    const set = (tokens: number | null): void => void api.invoke('agent:token-limit', { threadId: inst.threadId, tokens }).catch((error: unknown) => this.deps.report(error));
    this.menu(
      inst,
      anchor,
      [
        { label: `${tokenWords(used)} used`, says: thread.tokenLimit ? `Its limit: ${tokenWords(thread.tokenLimit)} tokens, in and out` : 'In and out, as its agent reported them; no limit', inert: true, run: () => undefined },
        ...(thread.tokenLimit ? [{ label: 'Take the limit off', says: 'It begins turns again however many it uses', rule: true, run: () => set(null) }] : []),
      ],
      {
        label: thread.tokenLimit ? 'Another limit' : 'A limit',
        placeholder: '2M or 500k tokens',
        run: (value) => {
          const tokens = parseTokens(value);
          if (tokens === null) return this.deps.report('A limit is a number of tokens from 1k: 2M, 500k or 750000');
          set(tokens);
        },
      },
    );
  }

  /**
   * The pointer resting on the usage meter opens its detail. The meter's line is never redrawn itself (only its
   * content), so it keeps hearing the pointer; the pointer's position is tracked as a point, since a meter redrawn
   * under a resting pointer never gets an enter event.
   */
  private usageHover(inst: Instance): void {
    let timer = 0;
    let at = { x: -1, y: -1 };
    inst.usageEl.addEventListener('pointerover', (event) => {
      at = { x: event.clientX, y: event.clientY };
      if (!(event.target instanceof Element) || !event.target.closest('.cv-usage') || inst.menu) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const meter = inst.usageEl.querySelector<HTMLButtonElement>('.cv-usage');
        const r = meter?.getBoundingClientRect();
        if (meter && r && !inst.menu && at.x >= r.left && at.x <= r.right && at.y >= r.top && at.y <= r.bottom) this.usageCard(inst, meter, false);
      }, USAGE_HOVER_MS);
    });
    inst.usageEl.addEventListener('pointermove', (event) => {
      at = { x: event.clientX, y: event.clientY };
    });
    inst.usageEl.addEventListener('pointerleave', () => window.clearTimeout(timer));
  }

  /**
   * The plan's usage in full, over the bar: every window the program named (a model's own week too) with how much is
   * used and when it resets, the plan, the source, and a link to claude.ai for Claude Code. Opened by hover, it closes
   * when the pointer leaves the meter and the card; opened by a press, it stays until a press elsewhere or Escape.
   * Either way the program is asked for the usage again (its driver throttles the requests).
   */
  private usageCard(inst: Instance, anchor: HTMLButtonElement, pressed: boolean): void {
    const open = inst.menu?.el.classList.contains('cv-usage-card') ? inst.menu : null;
    const ask = (): void => void api.invoke('agent:usage-ask', { threadId: inst.threadId, press: pressed }).catch(() => undefined);
    if (open) {
      if (!pressed) return;
      if (open.el.dataset['pinned'] === 'true') {
        open.close();
        return;
      }
      // Opened by hover, then pressed: it stays, and takes focus.
      open.el.dataset['pinned'] = 'true';
      open.el.focus({ preventScroll: true });
      ask();
      return;
    }
    inst.menu?.close();
    const driver = (anchor.dataset['driver'] ?? 'claude') as AgentDriverId;
    const el = h('div', { class: `cv-menu cv-usage-card${keyboardDriven() ? ' still' : ''}`, dataset: { driver, pinned: String(pressed) }, attrs: { role: 'dialog', 'aria-label': 'The plan’s usage', tabindex: '-1' } });
    const meterNow = (): HTMLElement | null => inst.usageEl.querySelector<HTMLElement>('.cv-usage');
    const close = (): void => {
      el.remove();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('pointermove', moved, true);
      meterNow()?.setAttribute('aria-expanded', 'false');
      if (inst.menu?.el === el) inst.menu = null;
    };
    const outside = (event: PointerEvent): void => {
      const meter = meterNow();
      if (!(event.target instanceof Node) || (!el.contains(event.target) && !(meter?.contains(event.target) ?? false))) close();
    };
    // Opened by hover: it closes when the pointer is outside the meter, the card and the gap between them.
    const moved = (event: PointerEvent): void => {
      if (el.dataset['pinned'] === 'true') return;
      const a = meterNow()?.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      const box = a ? { left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) } : b;
      if (event.clientX < box.left - 6 || event.clientX > box.right + 6 || event.clientY < box.top - 6 || event.clientY > box.bottom + 6) close();
    };
    el.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
      meterNow()?.focus({ preventScroll: true });
    });
    this.fillUsageCard(inst, el, driver);
    inst.el.append(el);
    // Right above the meter, its right edge on the meter's, inside the conversation (over the field's lower part).
    const host = inst.el.getBoundingClientRect();
    const from = anchor.getBoundingClientRect();
    const top = from.top;
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    const above = top - host.top >= size.height + 12;
    el.style.top = `${Math.max(8, above ? top - host.top - size.height - 6 : from.bottom - host.top + 6)}px`;
    el.style.left = `${Math.max(8, Math.min(host.width - size.width - 8, from.right - host.left - size.width))}px`;
    inst.menu = { el, close };
    anchor.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('pointermove', moved, true);
    if (pressed) el.focus({ preventScroll: true });
    ask();
  }

  /** Fills the usage card: the program's windows as main knows them now. */
  private fillUsageCard(inst: Instance, el: HTMLElement, driver: AgentDriverId): void {
    const usage = this.usage.find((one) => one.driver === driver);
    const program = usageProgram(driver, usage);
    const now = Date.now();
    const windows = (usage?.windows ?? [])
      .filter((window) => (window.resetsAt === null || window.resetsAt > now) && (window.used !== null || window.state !== 'ok'))
      .map((window, index) => ({ window, index }))
      .sort((a, b) => Number(a.window.scoped) - Number(b.window.scoped) || (a.window.minutes ?? Infinity) - (b.window.minutes ?? Infinity) || a.index - b.index)
      .map((entry) => entry.window);
    const plan = usage?.plan ? `${usage.plan.charAt(0).toUpperCase()}${usage.plan.slice(1)} plan` : null;
    clear(el);
    el.append(h('div', { class: 'cv-usage-head' }, h('span', { class: 'cv-usage-title' }, program), plan ? h('span', { class: 'cv-usage-plan' }, plan) : null));
    if (usage?.unavailable) el.append(h('p', { class: 'cv-usage-none' }, `${program} reports no plan usage for how it is signed in.`));
    else if (windows.length === 0) el.append(h('p', { class: 'cv-usage-none' }, `${program} has not said how much is used yet.`));
    else
      el.append(
        h(
          'div',
          { class: 'cv-usage-rows' },
          ...windows.map((window) =>
            h(
              'div',
              { class: `cv-usage-row${usageHot(window) ? ' hot' : ''}${window.state === 'reached' ? ' reached' : ''}`, dataset: { key: window.key } },
              h('span', { class: 'cv-usage-rname' }, usageRowName(window)),
              usageBar(window, true),
              h('span', { class: 'cv-usage-pct' }, window.state === 'reached' ? 'Reached' : window.used !== null ? `${window.used}%` : 'Near its end'),
              h('span', { class: 'cv-usage-reset' }, window.resetsAt !== null ? `Resets ${clock(window.resetsAt)}` : ''),
            ),
          ),
        ),
      );
    el.append(h('p', { class: 'cv-usage-said' }, usage ? `As ${program} reports it · ${clock(usage.at)}` : `As ${program} reports it`));
    if (driver === 'claude')
      el.append(
        h(
          'button',
          {
            class: 'cv-usage-open',
            type: 'button',
            on: {
              click: () => {
                inst.menu?.close();
                this.deps.openLink(CLAUDE_USAGE_URL);
              },
            },
          },
          h('span', {}, 'See your usage on claude.ai'),
          icon('external', 12),
        ),
      );
  }

  /** The plan's limits (each window, how much is used, when it resets), the context fill, and compacting it. */
  private limitsMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    const when = (at: number | null): string => (at ? `resets ${new Date(at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : '');
    const rows: Array<{ label: string; says?: string; inert?: boolean; rule?: boolean; run: () => void }> = (inst.limits?.windows ?? []).map((window) => ({ label: `${Math.round(window.usedPercent)}% · ${window.label}`, says: when(window.resetsAt), inert: true, run: () => undefined }));
    if (thread.context && thread.context.window > 0) rows.push({ label: `${Math.round((Math.min(1, thread.context.used / thread.context.window)) * 100)}% · the context`, says: `${fmtCount(thread.context.used)} of ${fmtCount(thread.context.window)} tokens`, inert: true, rule: true, run: () => undefined });
    const busy = thread.status === 'working' || thread.status === 'starting' || thread.turns.some((turn) => turn.status === 'running');
    const way = compactWay(thread.driver, inst.loaded?.view.catalog.commands ?? []);
    rows.push(
      busy
        ? { label: 'Make it shorter', says: 'When the turn has ended', inert: true, run: () => undefined }
        : thread.handoff !== null
          ? { label: 'Make it shorter', says: 'Its next message begins a fresh session already', inert: true, run: () => undefined }
          : { label: 'Make it shorter', says: compactWords(way), run: () => void api.invoke('agent:compact', { threadId: inst.threadId }).catch((error: unknown) => this.deps.report(error)) },
    );
    this.menu(inst, anchor, rows);
  }

  private compactMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    const busy = thread.status === 'working' || thread.status === 'starting' || thread.turns.some((turn) => turn.status === 'running');
    const way = compactWay(thread.driver, inst.loaded?.view.catalog.commands ?? []);
    this.menu(inst, anchor, [
      busy
        ? { label: 'Make it shorter', says: 'When the turn has ended', inert: true, run: () => undefined }
        : thread.handoff !== null
          ? { label: 'Make it shorter', says: 'Its next message begins a fresh session already', inert: true, run: () => undefined }
          : { label: 'Make it shorter', says: compactWords(way), run: () => void api.invoke('agent:compact', { threadId: inst.threadId }).catch((error: unknown) => this.deps.report(error)) },
    ]);
  }

  /** A list of choices that opens from a button of the conversation, above it where there is room. */
  private menu(
    inst: Instance,
    anchor: HTMLElement,
    items: Array<{ label: string; says?: string; checked?: boolean; pic?: string; mark?: string; run: () => void; drop?: { title: string; run: () => void }; rule?: boolean; inert?: boolean }>,
    field?: { label: string; placeholder: string; run: (value: string) => void },
  ): void {
    inst.menu?.close();
    if (items.length === 0) return;
    // Keyboard-driven changes never animate: opened by a key, it simply appears.
    const el = h('div', { class: `cv-menu${keyboardDriven() ? ' still' : ''}`, attrs: { role: 'menu' } });
    const close = (): void => {
      el.remove();
      document.removeEventListener('pointerdown', outside, true);
      inst.menu = null;
    };
    const outside = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || (!el.contains(event.target) && !anchor.contains(event.target))) close();
    };
    for (const item of items) {
      el.append(
        h(
          'button',
          {
            class: `cv-menu-row${item.checked ? ' on' : ''}${item.rule ? ' rule' : ''}${item.inert ? ' inert' : ''}`,
            type: 'button',
            // A row that only informs (what the menu waits for) is announced but does nothing.
            attrs: item.inert ? { role: 'menuitem', 'aria-disabled': 'true' } : { role: 'menuitemradio', 'aria-checked': String(item.checked === true) },
            on: {
              click: () => {
                if (item.inert) return;
                close();
                item.run();
                anchor.focus({ preventScroll: true });
              },
            },
          },
          // A row with a picture of its own (an app's icon) shows it where the check would be.
          item.pic ? h('img', { class: 'cv-menu-pic', attrs: { src: item.pic, alt: '' } }) : h('span', { class: 'cv-menu-check' }, item.checked ? icon('check', 12) : null),
          // A model or an agent shows its provider's mark before its name.
          h('span', { class: 'cv-menu-words' }, h('span', { class: 'cv-menu-label' }, item.mark ? providerMark(item.mark, 13) : null, item.label), item.says ? h('span', { class: 'cv-menu-says' }, item.says) : null),
          // A row that can be removed from the list: a small button of its own inside the row.
          item.drop
            ? h(
                'span',
                {
                  class: 'iconbtn sm cv-menu-drop',
                  title: item.drop.title,
                  attrs: { role: 'button', tabindex: '-1', 'aria-label': item.drop.title },
                  on: {
                    click: (event) => {
                      event.stopPropagation();
                      close();
                      item.drop!.run();
                      anchor.focus({ preventScroll: true });
                    },
                  },
                },
                icon('x', 11),
              )
            : null,
        ),
      );
    }
    if (field) {
      // The last row is a field: what is typed there and confirmed is the choice.
      const input = h('input', { class: 'cv-menu-row cv-menu-field', type: 'text', placeholder: field.placeholder, spellcheck: false, attrs: { 'aria-label': field.label, autocomplete: 'off' } });
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        const value = input.value.trim();
        if (value === '') return;
        close();
        field.run(value);
        anchor.focus({ preventScroll: true });
      });
      el.append(input);
    }
    el.addEventListener('keydown', (event) => {
      const rows = [...el.querySelectorAll<HTMLElement>('.cv-menu-row')];
      const at = rows.indexOf(document.activeElement as HTMLElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        rows[(at + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]?.focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
        anchor.focus({ preventScroll: true });
      }
    });
    inst.el.append(el);
    // Above the button, its right edge on the button's, kept inside the conversation. A button on the field's own bar
    // opens it above the whole field: laid over the field's top, the field would be drawn over the menu's last rows.
    const host = inst.el.getBoundingClientRect();
    const from = anchor.getBoundingClientRect();
    const top = (anchor.closest('.cv-composer') ?? anchor).getBoundingClientRect().top;
    // Its laid-out size: the opening scale (0.97) would make it measure short and end over the field.
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    const above = top - host.top >= size.height + 12;
    el.style.top = `${Math.max(8, above ? top - host.top - size.height - 6 : from.bottom - host.top + 6)}px`;
    el.style.left = `${Math.max(8, Math.min(host.width - size.width - 8, from.right - host.left - size.width))}px`;
    inst.menu = { el, close };
    document.addEventListener('pointerdown', outside, true);
    (el.querySelector<HTMLElement>('.cv-menu-row.on') ?? el.querySelector<HTMLElement>('.cv-menu-row'))?.focus({ preventScroll: true });
  }
}

/**
 * The microphone recording as the sound file a speech program wants: mono, 16 kHz, no longer than a dictation may
 * be. Decoding into a context at that rate resamples it; several channels are mixed into one.
 */
async function wavFrom(recorded: Blob): Promise<Uint8Array> {
  const context = new OfflineAudioContext(1, DICTATION_RATE, DICTATION_RATE);
  const audio = await context.decodeAudioData(await recorded.arrayBuffer());
  const length = Math.min(audio.length, (DICTATION_MAX_MS / 1000 + 2) * DICTATION_RATE);
  const mono = new Float32Array(length);
  for (let channel = 0; channel < audio.numberOfChannels; channel += 1) {
    const data = audio.getChannelData(channel);
    for (let i = 0; i < length; i += 1) mono[i] = mono[i]! + data[i]! / audio.numberOfChannels;
  }
  return wavOf(mono);
}

/** Bytes as base64, for the IPC call to main. */
function base64Of(bytes: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((typeof reader.result === 'string' ? reader.result : '').replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error('The recording could not be read'));
    reader.readAsDataURL(new Blob([bytes as BlobPart]));
  });
}

/**
 * A formula in an answer (TeX), rendered as MathML by Temml, which Chromium lays out natively: nodes built one by one
 * (no markup is parsed), nothing it names fetched or opened (`trust` stays off: no \href, no styles). What it cannot
 * parse is shown as its source text, marked.
 */
function drawMath(tex: string, display: boolean): Node {
  const holder = h(display ? 'div' : 'span', { class: display ? 'cv-math cv-math-block' : 'cv-math' });
  try {
    temml.render(tex, holder, { displayMode: display, throwOnError: true, trust: false });
  } catch {
    holder.classList.add('bad');
    holder.title = 'Not a formula Mozel can draw';
    holder.textContent = display ? `$$${tex}$$` : `$${tex}$`;
  }
  return holder;
}
