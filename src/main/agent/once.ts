// An agent asked once, beside a conversation, for an answer of a given shape (a review guide, a change to the
// harness, a summary, a name, a command, a wiki). It is asked only through the host the user chose for Mozel's own AI
// (main/mozel-ai.ts: a short thread of T3 Code's or Orca's; docs/SECURITY.md, "AI only through a host"): Mozel starts
// no agent's program for it, reads no sign-in, and calls no model's API. An ask without that way is refused in words.

import type { AgentDriverId } from '../../shared/agent.ts';

export interface OnceAgent {
  /** Whose kind of agent answers (a label for what was written: "a guide by Claude"). */
  driver: AgentDriverId;
  /** The model as the host runs it (its id), null for the provider's own default. */
  model: string | null;
  /**
   * The way to the answer: Mozel's own AI through a host of conversations (main/mozel-ai.ts `hostAgent`). It answers in
   * the shape or throws why not, in words.
   */
  via: (options: { prompt: string; shape: object; what: string; timeoutMs: number }) => Promise<unknown>;
}

/** What is said where an ask comes without a host to go through: Mozel asks no program and no model by itself. */
export const NO_DIRECT_ASK = 'Mozel asks an AI only through the host you chose (Settings › Agents › Mozel’s own AI): it starts no agent’s program of its own';

/**
 * One JSON object in what an agent wrote: the whole answer, a fenced block (```json), or from its first `{` to its
 * last `}`. Undefined when there is none.
 */
export function jsonIn(text: string): unknown {
  const tries = [text.trim(), /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(text)?.[1] ?? '', text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)];
  for (const one of tries) {
    if (one.trim() === '') continue;
    try {
      const value = JSON.parse(one) as unknown;
      if (value && typeof value === 'object') return value;
    } catch {
      // the next way
    }
  }
  return undefined;
}

/**
 * Asks the agent once and returns its answer in `shape`, or throws why there is none. `what` names the answer in the
 * errors ("a guide"). `cwd` is where the answer is about; the host's thread is made in that project where the host knows
 * it (the agent's own `via` was told so when it was made).
 */
export async function askOnce(agent: Partial<OnceAgent>, options: { cwd: string; prompt: string; shape: object; what: string; timeoutMs: number }): Promise<unknown> {
  if (typeof agent.via !== 'function') throw new Error(NO_DIRECT_ASK);
  return agent.via({ prompt: options.prompt, shape: options.shape, what: options.what, timeoutMs: options.timeoutMs });
}
