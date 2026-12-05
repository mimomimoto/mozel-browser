// The AI's drawings landing on a board (shared/board-ai.ts). A board's conversation (main/board-chat.ts) is a thread
// like a page's; its agent draws by ending an answer with a `board-ops` block. This file watches each board's
// conversation and, when a turn of its agent has ended, reads the answer for that block and applies it to the board
// through the pane that shows it (components/board-pane.ts): one change, one step of the board's own undo. A turn whose
// drawing landed is remembered with the conversation (`BoardChat.drawn`, in the state file) and never applied again,
// also after a restart: the first view of a host's thread after a restart comes in pieces, so "seen at the first look"
// is not enough. A drawing for a board whose pane is not drawn yet waits until it is.

import { drewWords, parseBoardOps, type BoardOp } from '../../shared/board-ai.ts';
import type { AgentView, BoardItem } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import type { Store } from '../store.ts';
import type { BoardPanes } from './board-pane.ts';

interface Watched {
  lastStatus: string;
  lastSaid: string;
  /** The turns read in this run (applied, or without a drawing). */
  seen: Set<string>;
  /** Drawings read and not yet applied (the board was not in front). */
  pending: Array<{ turn: string; ops: BoardOp[]; problems: string[] }>;
  reading: boolean;
}

export interface BoardAiDeps {
  store: Store;
  boards: BoardPanes;
  /** What landed, in a line (the toast). */
  report: (message: string) => void;
}

export class BoardAi {
  private readonly deps: BoardAiDeps;
  private readonly watched = new Map<string, Watched>();

  constructor(deps: BoardAiDeps) {
    this.deps = deps;
    deps.store.subscribe(() => this.tick());
  }

  /** Every board tab that has a conversation. */
  private boards(): BoardItem[] {
    const snap = this.deps.store.state.snapshot;
    if (!snap) return [];
    return Object.values(snap.items).filter((item): item is BoardItem => item.kind === 'board' && Boolean(item.boardChat));
  }

  private tick(): void {
    const live = new Set<string>();
    for (const item of this.boards()) {
      const threadId = item.boardChat!.threadId;
      live.add(threadId);
      const summary = this.deps.store.state.threads.find((one) => one.id === threadId);
      if (!summary) continue;
      let watched = this.watched.get(threadId);
      if (!watched) {
        watched = { lastStatus: summary.status, lastSaid: summary.lastSaid, seen: new Set(), pending: [], reading: false };
        this.watched.set(threadId, watched);
        void this.read(threadId, item, watched);
      } else {
        // A turn ended: the status came to rest, or the agent's last words changed (a turn that began and ended between two looks).
        const rested = watched.lastStatus !== summary.status && summary.status !== 'working' && summary.status !== 'starting';
        const spoke = watched.lastSaid !== summary.lastSaid;
        watched.lastStatus = summary.status;
        watched.lastSaid = summary.lastSaid;
        if (rested || spoke) void this.read(threadId, item, watched);
      }
      this.apply(item, watched);
    }
    for (const threadId of [...this.watched.keys()]) if (!live.has(threadId)) this.watched.delete(threadId);
  }

  private async read(threadId: string, item: BoardItem, watched: Watched): Promise<void> {
    if (watched.reading) return;
    watched.reading = true;
    try {
      const view: AgentView | null = await api.invoke('agent:view', { threadId });
      if (!view) return;
      const now = this.deps.store.state.snapshot?.items[item.id];
      const drawn = new Set(now?.kind === 'board' ? (now.boardChat?.drawn ?? []) : []);
      for (const turn of view.thread.turns) {
        if (turn.status === 'running' || watched.seen.has(turn.id) || drawn.has(turn.id)) continue;
        watched.seen.add(turn.id);
        const said = view.thread.entries
          .filter((entry) => entry.kind === 'text' && entry.turn === turn.id)
          .map((entry) => (entry.kind === 'text' ? entry.text : ''))
          .join('\n');
        const read = parseBoardOps(said);
        if (read) watched.pending.push({ turn: turn.id, ...read });
      }
    } catch {
      // The conversation could not be read now (the host is away): again at the next change.
    } finally {
      watched.reading = false;
    }
    const now = this.deps.store.state.snapshot?.items[item.id];
    if (now?.kind === 'board') this.apply(now, watched);
  }

  /** The drawings read land on the board, oldest first, once its pane draws it. */
  private apply(item: BoardItem, watched: Watched): void {
    const chat = item.boardChat;
    if (!chat || watched.pending.length === 0) return;
    while (watched.pending.length > 0) {
      const next = watched.pending[0]!;
      const result = this.deps.boards.applyBoardOps(item.id, chat.path, next.ops);
      if (!result) return;
      watched.pending.shift();
      void api.invoke('boardchat:drawn', { itemId: item.id, turnId: next.turn }).catch(() => undefined);
      const problems = [...next.problems, ...result.problems];
      this.deps.report(`${drewWords(next.ops, result.applied)}${problems.length > 0 ? ` · ${problems.length} ${problems.length === 1 ? 'operation was' : 'operations were'} left out` : ''}`);
    }
  }
}
