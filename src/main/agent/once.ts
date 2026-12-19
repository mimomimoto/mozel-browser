// Asks an agent once for an answer of a given shape (a review guide, a summary, a name, a command).
// The ask goes only through the host chosen for Mozel's own AI (main/mozel-ai.ts): Mozel starts no
// agent program for it, reads no sign-in and calls no model API. An ask without a host is refused.

import type { AgentDriverId } from '../../shared/agent.ts';

export interface OnceAgent {
  /** Which kind of agent answers, used as a label ("a guide by Claude"). */
  driver: AgentDriverId;
  /** The model id as the host runs it; null for the provider's default. */
  model: string | null;
  /** The route to the answer through a host (main/mozel-ai.ts `hostAgent`). Resolves in the shape or throws why not. */
  via: (options: { prompt: string; shape: object; what: string; timeoutMs: number }) => Promise<unknown>;
}

/** The error for an ask that comes without a host. */
export const NO_DIRECT_ASK = 'Mozel asks an AI only through the host you chose (Settings › Agents › Mozel’s own AI): it starts no agent’s program of its own';

/**
 * The JSON object in an agent's reply: the whole reply, a ```json fence, or its first `{` to its last `}`.
 * Undefined when there is none.
 */
export function jsonIn(text: string): unknown {
  const tries = [text.trim(), /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(text)?.[1] ?? '', text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)];
  for (const one of tries) {
    if (one.trim() === '') continue;
    try {
      const value = JSON.parse(one) as unknown;
      if (value && typeof value === 'object') return value;
    } catch {
      /* try the next form */
    }
  }
  return undefined;
}

/**
 * Asks the agent once and returns its answer in `shape`, or throws why there is none. `what` names the answer in
 * errors ("a guide"). `cwd` is the project the answer is about.
 */
export async function askOnce(agent: Partial<OnceAgent>, options: { cwd: string; prompt: string; shape: object; what: string; timeoutMs: number }): Promise<unknown> {
  if (typeof agent.via !== 'function') throw new Error(NO_DIRECT_ASK);
  return agent.via({ prompt: options.prompt, shape: options.shape, what: options.what, timeoutMs: options.timeoutMs });
}
