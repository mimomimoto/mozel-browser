// What Mozel has been told of each entry of a host's thread, so that only what changed is told again (docs/decisions/
// 0016-host-kit.md, the host kit): a user's message once; an answer streamed in pieces or given whole; a thought; a tool
// call, its output as it grows and its end once; a notice (one that is done, or a running one done later); a to-do list
// when it changes. Which item of a host's wire is which entry is the host's (its thread reader calls these). Pure.

import type { AgentEvent, AgentTodo } from '../agent.ts';

/** What was told of one entry: its signature, the output told so far, and whether it was told done. */
export interface Told {
  sig: string;
  output: string;
  done: boolean;
}

/** A tool call as the conversation shows it: what it is, and what it gave so far. */
export interface TellCall {
  name: string;
  tool: Extract<AgentEvent, { type: 'tool' }>['tool'];
  title: string;
  detail: string;
  path: string | null;
}

/** How a tool call ended. */
export interface TellEnd {
  status: Extract<AgentEvent, { type: 'tool-done' }>['status'];
  output: string | null;
  diff: Extract<AgentEvent, { type: 'tool-done' }>['diff'];
  exitCode: number | null;
}

export class EventTeller {
  private readonly told = new Map<string, Told>();

  has(id: string): boolean {
    return this.told.has(id);
  }

  get(id: string): Told | undefined {
    return this.told.get(id);
  }

  /** Everything told is forgotten: the thread is told again whole (a tail, a reset). */
  forget(): void {
    this.told.clear();
  }

  /** A user's message, told once. */
  user(id: string, text: string, at: number, images: string[] = []): AgentEvent[] {
    if (this.told.has(id)) return [];
    this.told.set(id, { sig: '', output: '', done: true });
    return [{ type: 'user', id, text, images, at }];
  }

  /** An answer's words: a piece of a stream appended (`live`), or the whole message, done (a page). */
  text(id: string, text: string, live: boolean): AgentEvent[] {
    const told = this.told.get(id);
    if (live) {
      this.told.set(id, { sig: (told?.sig ?? '') + text, output: '', done: false });
      return [{ type: 'text', id, text, append: told !== undefined, done: false, parent: null }];
    }
    if (told?.sig === text && told.done) return [];
    this.told.set(id, { sig: text, output: '', done: true });
    return [{ type: 'text', id, text, append: false, done: true, parent: null }];
  }

  /** A thought: its first words (kept), or more of it (appended). */
  thinking(id: string, text: string, append: boolean, done: boolean): AgentEvent[] {
    if (!append) this.told.set(id, { sig: text, output: '', done });
    return [{ type: 'thinking', id, text, append, done, parent: null }];
  }

  /** A thought that was not told done is closed. */
  thoughtEnd(id: string): AgentEvent[] {
    const told = this.told.get(id);
    if (told?.done) return [];
    this.told.set(id, { sig: told?.sig ?? '', output: '', done: true });
    return [{ type: 'thinking', id, text: '', append: true, done: true, parent: null }];
  }

  /**
   * A notice: told once when `done`; a running one (`done: false`) stands until the same id is told done, which says it
   * again in place (the reducer changes a notice it has). Empty words are not told.
   */
  notice(id: string, level: 'info' | 'warn' | 'error', text: string, done = true): AgentEvent[] {
    if (text.trim() === '') return [];
    const told = this.told.get(id);
    if (told && (told.done || !done)) return [];
    this.told.set(id, { sig: text, output: '', done });
    return [{ type: 'notice', id, level, text }];
  }

  /** The agent's to-do list, when it changed. */
  todos(todos: AgentTodo[]): AgentEvent[] {
    const sig = JSON.stringify(todos);
    if (this.told.get('todos')?.sig === sig) return [];
    this.told.set('todos', { sig, output: '', done: true });
    return [{ type: 'todos', todos }];
  }

  /**
   * A tool call: told again when what it is changed (`sig`); its output as it grows while it runs; its end once
   * (`end`, null while it runs).
   */
  tool(id: string, call: TellCall, sig: string, output: string, end: TellEnd | null, at: number): AgentEvent[] {
    const told = this.told.get(id);
    const out: AgentEvent[] = [];
    if (!told || told.sig !== sig) out.push({ type: 'tool', id, name: call.name, tool: call.tool, title: call.title, detail: call.detail, path: call.path, parent: null, at });
    const was = told?.output ?? '';
    if (!end && output !== was && output.startsWith(was)) out.push({ type: 'tool-output', id, text: output.slice(was.length) });
    const done = told?.done ?? false;
    if (end && !done) out.push({ type: 'tool-done', id, status: end.status, output: end.output, diff: end.diff, exitCode: end.exitCode, at });
    this.told.set(id, { sig, output, done: done || end !== null });
    return out;
  }
}
