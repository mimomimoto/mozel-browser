// A board's own conversation, shown in a panel at the right of its pane. It is made the first time the user asks (a
// T3 thread without a project, titled after the board, tagged mozel:board). Before a user message, the agent is told
// the board when it changed since it was last told. When the board's tab goes, the conversation is kept where it said
// something (settled in T3, closed in Orca) and deleted otherwise.
//
// What leaves the board: its name and its three readings (outline, Mermaid, JSON: `boardDigest`), read from its file
// after the tab has saved, and only when a user message goes to this conversation's agent.

import type { AgentThread } from '../shared/agent.ts';
import { boardDigest, boardHash, boardMessageBefore } from '../shared/board-ai.ts';
import { BOARD_FILE, parseBoard, type Board } from '../shared/board.ts';
import type { BoardChat, BoardItem } from '../shared/ipc.ts';
import { rests } from './page-chat.ts';

/** How long a conversation still at work when its tab went may take to come to rest before it is kept. */
const REST_WAIT_MS = 5_000;

interface BoardChatDeps {
  chats: () => Array<{ item: BoardItem; private: boolean }>;
  item: (itemId: string) => BoardItem | undefined;
  isPrivate: (itemId: string) => boolean;
  setChat: (itemId: string, chat: BoardChat | null) => void;
  make: (title: string) => Promise<{ threadId: string }>;
  thread: (threadId: string) => AgentThread | undefined;
  /** Whether the thread is a host's. It counts as there before the host has named it. */
  hosted: (threadId: string) => boolean;
  /** Makes the board tabs save now, so that the file holds the board as drawn. */
  flush: () => Promise<void>;
  text: (item: BoardItem, path: string) => Promise<string | null>;
  /** Stops a running turn and drops queued messages: the tab went, nobody reads them. */
  quiet: (threadId: string) => void;
  /** Lets a conversation go for good (one that said nothing, or a private space's). */
  letGo: (threadId: string) => void;
  /** Keeps it out of the host's list: settled in T3, closed in Orca, which settles nothing. */
  keep: (threadId: string) => Promise<void>;
  /** The user opened its panel: its field takes the keyboard (`keys`: opened by a key, no motion). */
  focus: (itemId: string, keys: boolean) => void;
  /** A conversation whose board went has been kept or let go: the rows are drawn again. */
  ended?: () => void;
}

/** The board's name: the file's name without its ending. */
export function boardName(path: string): string {
  return path.split('/').pop()!.replace(BOARD_FILE, '') || 'Board';
}

export class BoardChats {
  private readonly deps: BoardChatDeps;
  /** Each board conversation seen with its tab, by thread: the tab, and whether it was in a private space. */
  private known = new Map<string, { itemId: string; private: boolean }>();
  private making = new Map<string, Promise<string>>();
  /** Conversations whose board went, while they are kept or let go: never shown as a quick chat's row meanwhile. */
  private endingNow = new Set<string>();

  constructor(deps: BoardChatDeps) {
    this.deps = deps;
  }

  ending(threadId: string): boolean {
    return this.endingNow.has(threadId);
  }

  ownerOf(threadId: string): string | null {
    const seen = this.known.get(threadId);
    if (seen && this.deps.item(seen.itemId)?.boardChat?.threadId === threadId) return seen.itemId;
    return this.deps.chats().find(({ item }) => item.boardChat?.threadId === threadId)?.item.id ?? null;
  }

  /**
   * Opens the panel of the board's conversation, making the conversation the first time. Refused for a tab that is not a
   * board. A tab whose file moved to another board ends the old board's conversation.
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
      void this.finish(had.threadId, this.deps.isPrivate(itemId));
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

  /** Records that a turn's drawing landed on the board, so a restart that reads the turns again does not draw it twice. */
  drawn(itemId: string, turnId: string): void {
    const chat = this.deps.item(itemId)?.boardChat;
    if (!chat || chat.drawn?.includes(turnId)) return;
    this.deps.setChat(itemId, { ...chat, drawn: [...(chat.drawn ?? []), turnId].slice(-100) });
  }

  close(itemId: string): void {
    const chat = this.deps.item(itemId)?.boardChat;
    if (chat?.open) this.deps.setChat(itemId, { ...chat, open: false });
  }

  /** The board of a tab as its file holds it after a save, with its name; null when the tab is not a board. */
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
   * What goes before a user message to a board's conversation: the instructions the first time, and the board's three
   * readings the first time and whenever it changed. Null for any other thread, '' when the agent already saw this board.
   * `told`: the message went, so the agent has the board; one that was refused brings it again.
   */
  async forT3(threadId: string): Promise<{ before: string; label: string; notice: string | null; told?: () => void } | null> {
    const itemId = this.ownerOf(threadId);
    const item = itemId ? this.deps.item(itemId) : undefined;
    const chat = item?.boardChat;
    if (!item || !chat || chat.threadId !== threadId) return null;
    const first = chat.about === '';
    const read = await this.boardOf(item.id);
    // The tab went, or shows another file, while the board was read: nothing is sent.
    const now = this.deps.item(item.id);
    if (!now || now.boardChat?.threadId !== threadId) return null;
    const label = `Board “${boardName(chat.path)}”`;
    if (!read || read.path !== chat.path) return first ? { before: boardMessageBefore(boardName(chat.path), null, true), label, notice: null } : { before: '', label, notice: null };
    const digest = boardDigest(read.board);
    const hash = boardHash(digest);
    if (!first && hash === chat.about) return { before: '', label, notice: null };
    const told = (): void => {
      const chat = this.deps.item(item.id)?.boardChat;
      if (chat?.threadId === threadId) this.deps.setChat(item.id, { ...chat, about: hash });
    };
    return { before: boardMessageBefore(read.name, digest, first), label, notice: first ? 'With the board' : 'With the board as it is now', told };
  }

  /** Lets go of a board conversation whose tab has gone (settled where it said something, deleted otherwise). */
  reconcile(): void {
    const now = new Map<string, { itemId: string; private: boolean }>();
    for (const { item, private: inPrivate } of this.deps.chats()) if (item.boardChat) now.set(item.boardChat.threadId, { itemId: item.id, private: inPrivate });
    for (const [threadId, was] of this.known) {
      if (now.has(threadId)) continue;
      void this.finish(threadId, was.private);
    }
    this.known = now;
  }

  /** At start, drops a board's conversation that no longer exists. A host's is kept: the host names it once connected. */
  startup(): void {
    for (const { item } of this.deps.chats()) if (item.boardChat && !this.deps.hosted(item.boardChat.threadId) && !this.deps.thread(item.boardChat.threadId)) this.deps.setChat(item.id, null);
    this.reconcile();
  }

  /** Ends a conversation whose board went: marked as ending until it is kept or let go, then the rows are redrawn. */
  private async finish(threadId: string, inPrivate: boolean): Promise<void> {
    if (this.endingNow.has(threadId)) return;
    this.endingNow.add(threadId);
    try {
      await this.end(threadId, inPrivate);
    } catch (error) {
      console.warn('[board-chat] a board conversation could not be kept:', error);
    } finally {
      this.endingNow.delete(threadId);
      this.deps.ended?.();
    }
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
