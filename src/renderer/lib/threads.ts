// The conversations the page shows, synced with main (main/agent/engine.ts). A thread is fetched whole once
// (`agent:view`), then the engine's numbered events are applied with the same reducer (shared/agent.ts). A sequence gap
// means something was missed, and the thread is fetched again.

import { reduceThread, type AgentEvent, type AgentThread } from '../../shared/agent.ts';
import type { AgentView } from '../../shared/ipc.ts';
import { api } from './api.ts';

export interface LoadedThread {
  view: AgentView;
  thread: AgentThread;
}

type Listener = (loaded: LoadedThread, event: AgentEvent | null) => void;

interface Held {
  loaded: LoadedThread | null;
  seq: number;
  /** Events that arrived while the thread was being fetched. */
  early: Array<{ seq: number; event: AgentEvent }>;
  loading: boolean;
  listeners: Set<Listener>;
}

export class Threads {
  private readonly held = new Map<string, Held>();

  constructor() {
    api.on('agent:event', ({ threadId, seq, event }) => this.took(threadId, seq, event));
  }

  /**
   * Follows a thread: `listener` is called once it is read and after every event (event null on the first call and after
   * a re-read). Returns an unsubscribe function.
   */
  watch(threadId: string, listener: Listener): () => void {
    let held = this.held.get(threadId);
    if (!held) {
      held = { loaded: null, seq: 0, early: [], loading: false, listeners: new Set() };
      this.held.set(threadId, held);
    }
    held.listeners.add(listener);
    if (held.loaded) listener(held.loaded, null);
    else void this.read(threadId);
    return () => {
      const now = this.held.get(threadId);
      if (!now) return;
      now.listeners.delete(listener);
      // No listeners left: it is read again when someone watches.
      if (now.listeners.size === 0) this.held.delete(threadId);
    };
  }

  private async read(threadId: string): Promise<void> {
    const held = this.held.get(threadId);
    if (!held || held.loading) return;
    held.loading = true;
    held.early = [];
    const view: AgentView | null = await api.invoke('agent:view', { threadId }).catch(() => null);
    if (this.held.get(threadId) !== held) return;
    held.loading = false;
    if (!view) return;
    let thread = view.thread;
    let seq = view.seq;
    // Apply only the events the answer does not include yet, in order.
    for (const early of held.early.sort((a, b) => a.seq - b.seq)) {
      if (early.seq !== seq + 1) continue;
      thread = reduceThread(thread, early.event, Date.now());
      seq = early.seq;
    }
    held.early = [];
    held.seq = seq;
    held.loaded = { view, thread };
    for (const listener of held.listeners) listener(held.loaded, null);
  }

  private took(threadId: string, seq: number, event: AgentEvent): void {
    const held = this.held.get(threadId);
    if (!held) return;
    if (held.loading || !held.loaded) {
      held.early.push({ seq, event });
      return;
    }
    if (seq <= held.seq) return;
    if (seq !== held.seq + 1) {
      // An event was missed: what is shown can no longer be trusted.
      held.loaded = null;
      void this.read(threadId);
      return;
    }
    held.seq = seq;
    const thread = reduceThread(held.loaded.thread, event, Date.now());
    if (thread === held.loaded.thread) return;
    held.loaded = { view: held.loaded.view, thread };
    for (const listener of held.listeners) listener(held.loaded, event);
  }

  /** Re-reads a thread once the agent's capabilities are known (its catalog is requested when the conversation opens). */
  refresh(threadId: string): void {
    const held = this.held.get(threadId);
    if (held?.loaded) {
      held.loaded = null;
      void this.read(threadId);
    }
  }
}
