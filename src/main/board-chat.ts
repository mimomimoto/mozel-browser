// A board's own conversation (shared/board-ai.ts): one a board, in a panel at the right of its
// pane, to brainstorm with while drawing. This file keeps them, as main/page-chat.ts keeps a page's: it makes one the
// first time the user asks (a T3 thread without a project, titled after the board, tagged mozel:board), opens and
// closes its panel, tells its agent the board before a message of the user's when the board changed since it was
// last told, and lets it go when the board's tab goes (settled in T3 where it said something, deleted where it did not).
//
// What leaves the board: its name and its three readings (outline, Mermaid, JSON: shared/board-ai.ts `boardDigest`),
// read from its file after the board's tab has written what saves itself, and only when a message of the user's goes to this
// conversation's agent. What the agent draws comes back in its answer and lands in the renderer (components/board-ai.ts).

import type { AgentThread } from '../shared/agent.ts';
import { boardDigest, boardHash, boardMessageBefore } from '../shared/board-ai.ts';
import { BOARD_FILE, parseBoard, type Board } from '../shared/board.ts';
import type { BoardChat, BoardItem } from '../shared/ipc.ts';

/** How long a board's conversation that was at work when its tab went is given to come to rest before it is kept. */
const REST_WAIT_MS = 5_000;

export interface BoardChatDeps {
  /** Every board tab that has a conversation, and whether it stands in a private space now. */
  chats: () => Array<{ item: BoardItem; private: boolean }>;
  item: (itemId: string) => BoardItem | undefined;
  isPrivate: (itemId: string) => boolean;
  setChat: (itemId: string, chat: BoardChat | null) => void;
  /** A new conversation for a board, titled after it. */
  make: (title: string) => Promise<{ threadId: string }>;
  thread: (threadId: string) => AgentThread | undefined;
  /** A conversation of a host's (T3's): it is there whether or not the host has named it yet (it does once it has connected). */
  hosted: (threadId: string) => boolean;
  /** The board tabs write what saves itself (a board a moment after each change), so that the file holds the board as drawn. */
  flush: () => Promise<void>;
  /** The text of the board's file, or null where it cannot be read. */
  text: (item: BoardItem, path: string) => Promise<string | null>;
  /** Stops a turn that runs and takes out what waits (the tab went: nobody is there to read it). */
  quiet: (threadId: string) => void;
  /** Lets a conversation go for good (one that said nothing, or a private space's). */
  letGo: (threadId: string) => void;
  /** Keeps it settled (T3's Settled shelf). */
  keep: (threadId: string) => Promise<void>;
  /** Its panel was opened by the user: its field takes the keyboard (`keys`: by a key, no motion). */
  focus: (itemId: string, keys: boolean) => void;
}

/** The board's name as the conversation and the hand-off say it: the file's name without its ending. */
export function boardName(path: string): string {
  return path.split('/').pop()!.replace(BOARD_FILE, '') || 'Board';
}

export class BoardChats {
  private readonly deps: BoardChatDeps;
  /** Each board conversation that was seen with its tab, by its thread: the tab, and whether it stood in a private space. */
  private known = new Map<string, { itemId: string; private: boolean }>();
  private making = new Map<string, Promise<string>>();

  constructor(deps: BoardChatDeps) {
    this.deps = deps;
  }

  /** The board tab whose conversation this is, or null. */
  ownerOf(threadId: string): string | null {
    const seen = this.known.get(threadId);
    if (seen && this.deps.item(seen.itemId)?.boardChat?.threadId === threadId) return seen.itemId;
    return this.deps.chats().find(({ item }) => item.boardChat?.threadId === threadId)?.item.id ?? null;
  }

  /**
   * Opens the panel of the board's conversation, making the conversation the first time; its field takes the keyboard.
   * Refused for a tab that is no board's. A tab that was asked about another board before (its file moved) ends that one's.
   */
  async open(itemId: string, keys: boolean): Promise<{ threadId: string }> {
    const item = this.deps.item(itemId);
    if (!item) throw new Error('That tab is gone');
    const path = item.path;
    if (!BOARD_FILE.test(path)) throw new Error('Brainstorming is done on a board: open one first');
    const had = item.boardChat;
    if (had && had.path === path && this.deps.thread(had.threadId)) {
      if (!had.open) this.deps.setChat(itemId, { ...had, open: true });
      this.deps.focus(itemId, keys);
      return { threadId: had.threadId };
    }
    if (had && had.path !== path && this.deps.thread(had.threadId)) {
      void this.end(had.threadId, this.deps.isPrivate(itemId)).catch((error: unknown) => console.warn('[board-chat] a board conversation could not be kept:', error));
      this.known.delete(had.threadId);
    }
    let made = this.making.get(itemId);
    if (!made) {
      made = this.deps
        .make(boardName(path))
        .then(({ threadId }) => threadId)
        .finally(() => this.making.delete(itemId));
      this.making.set(itemId, made);
    }
    const threadId = await made;
    if (!this.deps.item(itemId)) {
      this.deps.letGo(threadId);
      throw new Error('That tab is gone');
    }
    if (this.deps.item(itemId)?.boardChat?.threadId !== threadId) this.deps.setChat(itemId, { threadId, open: true, about: '', path });
    this.known.set(threadId, { itemId, private: this.deps.isPrivate(itemId) });
    this.deps.focus(itemId, keys);
    return { threadId };
  }

  /** A turn's drawing landed on the board: remembered, so that it is never drawn a second time (a restart reads the turns anew). */
  drawn(itemId: string, turnId: string): void {
    const chat = this.deps.item(itemId)?.boardChat;
    if (!chat || chat.drawn?.includes(turnId)) return;
    this.deps.setChat(itemId, { ...chat, drawn: [...(chat.drawn ?? []), turnId].slice(-100) });
  }

  /** Puts the panel away; the conversation stays with its board, and opens again where it was. */
  close(itemId: string): void {
    const chat = this.deps.item(itemId)?.boardChat;
    if (chat?.open) this.deps.setChat(itemId, { ...chat, open: false });
  }

  /** The board of a tab as its file holds it now (written first), with its name; null where the tab is no board's. */
  async boardOf(itemId: string): Promise<{ name: string; board: Board; path: string } | null> {
    const item = this.deps.item(itemId);
    const path = item?.path;
    if (!item || !path || !BOARD_FILE.test(path)) return null;
    await this.deps.flush();
    const text = await this.deps.text(item, path);
    if (text === null) return null;
    const read = parseBoard(text);
    if (read.problem) return null;
    return { name: boardName(path), board: read.board, path };
  }

  /**
   * What goes before a message of the user's to a board's conversation: the instructions the first time, and the board
   * (its three readings) the first time and whenever it changed since it was last told. Null for any other thread, ''
   * when the board is as the agent last saw it.
   */
  async forT3(threadId: string): Promise<{ before: string; label: string; notice: string | null } | null> {
    const itemId = this.ownerOf(threadId);
    const item = itemId ? this.deps.item(itemId) : undefined;
    const chat = item?.boardChat;
    if (!item || !chat || chat.threadId !== threadId) return null;
    const first = chat.about === '';
    const read = await this.boardOf(item.id);
    // The tab went, or shows another file, while the board was read: nothing of it goes.
    const now = this.deps.item(item.id);
    if (!now || now.boardChat?.threadId !== threadId) return null;
    const label = `Board “${boardName(chat.path)}”`;
    if (!read || read.path !== chat.path) return first ? { before: boardMessageBefore(boardName(chat.path), null, true), label, notice: null } : { before: '', label, notice: null };
    const digest = boardDigest(read.board);
    const hash = boardHash(digest);
    if (!first && hash === chat.about) return { before: '', label, notice: null };
    this.deps.setChat(item.id, { ...now.boardChat, about: hash });
    return { before: boardMessageBefore(read.name, digest, first), label, notice: first ? 'With the board' : 'With the board as it is now' };
  }

  /** The tabs changed: a board conversation whose tab has gone is let go (settled where it said something; gone otherwise). */
  reconcile(): void {
    const now = new Map<string, { itemId: string; private: boolean }>();
    for (const { item, private: inPrivate } of this.deps.chats()) if (item.boardChat) now.set(item.boardChat.threadId, { itemId: item.id, private: inPrivate });
    for (const [threadId, was] of this.known) {
      if (now.has(threadId)) continue;
      void this.end(threadId, was.private).catch((error: unknown) => console.warn('[board-chat] a board conversation could not be kept:', error));
    }
    this.known = now;
  }

  /** At start: a board whose conversation is no longer kept has none (a host's is kept: the host names it once it has connected). */
  startup(): void {
    for (const { item } of this.deps.chats()) if (item.boardChat && !this.deps.hosted(item.boardChat.threadId) && !this.deps.thread(item.boardChat.threadId)) this.deps.setChat(item.id, null);
    this.reconcile();
  }

  private async end(threadId: string, inPrivate: boolean): Promise<void> {
    const thread = this.deps.thread(threadId);
    if (!thread) return;
    if (inPrivate || thread.turns.length === 0) {
      this.deps.letGo(threadId);
      return;
    }
    if (thread.settled !== null) return;
    if (!rests(thread)) {
      this.deps.quiet(threadId);
      const until = Date.now() + REST_WAIT_MS;
      while (Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const now = this.deps.thread(threadId);
        if (!now) return;
        if (rests(now)) break;
      }
    }
    await this.deps.keep(threadId);
  }
}

function rests(thread: AgentThread): boolean {
  return thread.requests.length === 0 && thread.queue.length === 0 && thread.status !== 'working' && thread.status !== 'starting' && thread.status !== 'waiting' && thread.turns.at(-1)?.status !== 'running';
}
