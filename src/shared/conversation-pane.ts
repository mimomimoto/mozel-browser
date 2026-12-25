// A conversation on a window's stage is a page of its own, in a process of its own (renderer/conversation-view.ts), laid
// over its pane as a web page is: however long it is and however fast its agent writes, the window's page goes on
// drawing the tabs and the address. The window's page says where each stands and asks things of them
// (renderer/lib/conversation-panes.ts); main knows what each shows, keeps their pages and hands both on
// (main/conversation-views.ts).

import type { ContextClip } from './context-clip.ts';
import type { EventChannel, InvokeChannel } from './ipc.ts';

/** What a conversation's page draws. */
export interface ConversationPane {
  /** Its tab's id, or the id of the panel beside its page or board (`chatItemId`). */
  id: string;
  threadId: string;
  presetId: string;
  /** A page's or a board's own conversation: what it stands beside. */
  page: { title: string; board: boolean } | null;
  /** Its tab is the one in front in its space: a new request is ready to be answered by a key. */
  front: boolean;
}

/** Where the window's page has a conversation stand, in its own points. */
export interface PlacedConversation {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A pane that glides, or whose edge is dragged: its conversation is laid out once, at this width, until it stands still. */
export interface StillPane {
  id: string;
  width: number;
}

/** A mark on a page, as its chip beside the field says it. */
export interface PaneMark {
  n: number;
  name: string;
  words: string;
}

/** What is asked of a conversation's page: by name, with what it is given and what it answers. */
export interface ConversationActs {
  insert: (text: string, focus: boolean) => void;
  attach: (mediaType: string, data: string) => void;
  clip: (clip: ContextClip) => void;
  mark: (mark: PaneMark) => void;
  unmark: (n: number) => void;
  /** These three wait until the conversation is on screen and read (some 2 s), and say whether they found what they show. */
  showTurn: (turnId: string) => boolean;
  showHelper: (title: string) => boolean;
  reveal: (entryId: string) => boolean;
  find: (text: string, forward: boolean, next: boolean) => { matches: number; index: number };
  endFind: () => void;
  key: (what: 'allow' | 'deny' | 'turn-back' | 'turn-on' | 'model') => boolean;
  snooze: () => void;
  /** The first words of a new quick chat are being begun, or were refused (null). */
  starting: (words: string | null) => void;
  /** What stands in the field and was not told to main yet is told. */
  keepDraft: () => void;
}

export type ConversationAct = keyof ConversationActs;

export const CONVERSATION_ACTS = ['insert', 'attach', 'clip', 'mark', 'unmark', 'showTurn', 'showHelper', 'reveal', 'find', 'endFind', 'key', 'snooze', 'starting', 'keepDraft'] as const satisfies readonly ConversationAct[];

/** What a conversation's page asks of the window it stands in. */
export type FromConversation =
  | { what: 'review'; itemId: string; threadId: string; turnId: string }
  | { what: 'find' }
  | { what: 'simulator' }
  | { what: 'saved'; name: string; id: string }
  | { what: 'said'; words: string };

/** What is about one conversation: its own page hears of it, on screen or not, and no window's page does. */
export const OF_ONE_CONVERSATION: ReadonlySet<EventChannel> = new Set<EventChannel>(['agent:event', 'agent:drafted', 'recording:update']);

/**
 * What a conversation's page may ask of main: what its parts call, and nothing else. An agent's words are drawn there. Were
 * there a hole in how they are drawn, the passwords, the history, the settings and the terminals would not lie behind it.
 */
export const CONVERSATION_CALLS: ReadonlySet<InvokeChannel> = new Set<InvokeChannel>([
  'agent:answer', 'agent:answer-pick', 'agent:call-whole', 'agent:catalog', 'agent:compact', 'agent:configure', 'agent:draft', 'agent:drag-picture',
  'agent:export', 'agent:find-files', 'agent:followed', 'agent:fork', 'agent:frame-address', 'agent:fresh', 'agent:image', 'agent:interrupt',
  'agent:keep-sign-ins', 'agent:kept-sign-ins', 'agent:lend-menu', 'agent:limits', 'agent:list', 'agent:models', 'agent:open-file', 'agent:open-frame',
  'agent:open-in', 'agent:open-page', 'agent:paste-to-terminal', 'agent:picture', 'agent:picture-size', 'agent:providers', 'agent:pulls',
  'agent:queue-edit', 'agent:queue-send', 'agent:seen', 'agent:send', 'agent:sent', 'agent:settle', 'agent:shell', 'agent:snooze', 'agent:take-back',
  'agent:turn-files', 'agent:view', 'agent:window-shot', 'agent:windows', 'app:info', 'chat:save', 'conversation:answer', 'conversation:hand',
  'conversation:keep', 'conversation:ready', 'conversation:window', 'diagram:draw', 'hosts:catalog', 'hosts:open', 'hosts:state', 'item:activate',
  'item:create', 'marks:deepen', 'marks:design', 'marks:drop', 'marks:look', 'marks:take', 'orca-bots:view', 'quick:agent', 'quick:begin',
  'recording:counts', 'recording:save', 'recording:step', 'settings:get', 'stash:add', 'stash:drop', 'stash:list', 'stash:take', 'state:get',
  'system:refused', 't3:open', 't3:secret-answer', 't3:thread', 'task:list',
]);

const CHAT = 'pchat-';

/** The id a page's or a board's own conversation goes by: no such tab exists. */
export function chatItemId(ownerId: string): string {
  return `${CHAT}${ownerId}`;
}

/** The tab a conversation belongs to: the page or board it stands beside, else its own. */
export function ownerOfPane(id: string): string {
  return id.startsWith(CHAT) ? id.slice(CHAT.length) : id;
}

/** Pages kept besides those on screen: the conversations shown last. */
const KEPT = 2;

/**
 * The pages to let go of: those out of sight that hold nothing unsent, past the few shown last. A page let go of is made
 * again when its conversation is shown, from what it left behind.
 */
export function pagesToLetGo(pages: ReadonlyArray<{ id: string; shown: boolean; busy: boolean; hiddenAt: number }>, kept = KEPT): string[] {
  return pages
    .filter((page) => !page.shown && !page.busy)
    .sort((a, b) => b.hiddenAt - a.hiddenAt)
    .slice(kept)
    .map((page) => page.id);
}
