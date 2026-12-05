// A quick chat is an ordinary chat assistant that uses the web. Begun in the host's "No project" and Supervised, it is
// a coding agent in an empty folder, which, asked about a name it does not know, looks through the Mac rather than the
// web. So its first message tells the agent what a quick chat is (as hidden context, never in the user's words:
// shared/host-context.ts), and Mozel answers the agent's web search and fetch itself in a quick chat, once each; a
// command, an edit or a read outside still waits for the user, as every approval does.
//
// Pure: nothing of Electron or the DOM.

import type { AgentRequest } from './agent.ts';
import { MOZEL_CONTEXT, withHiddenContext, type HostMessage } from './host-context.ts';

/**
 * The tag every quick chat carries in its host (T3's thread tags), set when Mozel begins it: what tells a quick chat apart
 * after a restart, where nothing of Mozel's memory is left (as `mozel:helper` tells Mozel's own asks, main/mozel-ai.ts).
 */
export const QUICK_CHAT_TAG = 'mozel:quick';

/** The chip's name for the context (T3 draws its context links as chips with this label; Mozel's bubble leaves it out). */
export const QUICK_CHAT_LABEL = 'Quick chat';

/** What the agent is told with a quick chat's first message, beside the user's words. */
export const QUICK_CHAT_INSTRUCTIONS =
  'This is a quick chat in Mozel: a general question, not a coding task, and no project. Answer the user directly, in their language. When you do not know something, when it may have changed recently, or when it names something you do not recognise, search the web (and read the pages you find) before answering, and say where the answer comes from. Do not search or read files on this computer and run no commands unless the user asks for it: the working folder is empty and has nothing to do with the question.';

/** A quick chat's first message: the user's words as typed, the instructions as hidden context after them. */
export function quickChatMessage(words: string): HostMessage {
  return withHiddenContext(words, MOZEL_CONTEXT.quick, QUICK_CHAT_LABEL, QUICK_CHAT_INSTRUCTIONS, 'after');
}

/** Whether a host's thread is a quick chat Mozel began: by its tag, or by Mozel's own note of it in this run. */
export function isQuickChat(line: { tags?: readonly string[] } | null | undefined, noted = false): boolean {
  return noted || (line?.tags?.includes(QUICK_CHAT_TAG) ?? false);
}

/**
 * Whether Mozel allows a request in a quick chat by itself (once): the agent's web search and web fetch, nothing else. A
 * command, an edit, a read, an MCP tool, a question or a plan waits for the user as in any conversation.
 */
export function quickChatAllows(request: AgentRequest): boolean {
  return request.kind === 'permission' && (request.tool === 'web' || request.tool === 'fetch');
}
