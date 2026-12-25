// A quick chat is a plain chat assistant that uses the web. Started in the host's "No project" and
// Supervised, it would be a coding agent in an empty folder that searches the Mac rather than the
// web for unknown names. So its first message tells the agent what a quick chat is (as hidden
// context, never in the user's words: shared/host-context.ts), and Mozel approves the agent's web
// search and fetch itself, once each. A command, an edit or a read outside still waits for the user.
//
// Pure: no Electron, no DOM.

import type { AgentRequest } from './agent.ts';
import { MOZEL_CONTEXT, withHiddenContext, type HostMessage } from './host-context.ts';

/** The tag on every quick chat's thread in its host (T3's thread tags), set when Mozel starts it: identifies a quick chat after a restart (as `mozel:helper` does for Mozel's own asks, main/mozel-ai.ts). */
export const QUICK_CHAT_TAG = 'mozel:quick';

/** The context chip's label (T3 draws context links as chips with this label; Mozel's bubble omits it). */
export const QUICK_CHAT_LABEL = 'Quick chat';

export const QUICK_CHAT_INSTRUCTIONS =
  'This is a quick chat in Mozel: a general question, not a coding task, and no project. Answer the user directly, in their language. When you do not know something, when it may have changed recently, or when it names something you do not recognise, search the web (and read the pages you find) before answering, and say where the answer comes from. Do not search or read files on this computer and run no commands unless the user asks for it: the working folder is empty and has nothing to do with the question.';

/** A quick chat's first message: the user's words as typed, then the instructions as hidden context. */
export function quickChatMessage(words: string): HostMessage {
  return withHiddenContext(words, MOZEL_CONTEXT.quick, QUICK_CHAT_LABEL, QUICK_CHAT_INSTRUCTIONS, 'after');
}

/** Whether a host's thread is a quick chat Mozel started: by its tag, or by Mozel's own record from this run. */
export function isQuickChat(line: { tags?: readonly string[] } | null | undefined, noted = false): boolean {
  return noted || (line?.tags?.includes(QUICK_CHAT_TAG) ?? false);
}

/** Whether Mozel approves a quick chat's request by itself (once): web search and web fetch only. A command, an edit, a read, an MCP tool, a question or a plan waits for the user. */
export function quickChatAllows(request: AgentRequest): boolean {
  return request.kind === 'permission' && (request.tool === 'web' || request.tool === 'fetch');
}
