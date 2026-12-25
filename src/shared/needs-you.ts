// What needs the user: the conversations that wait on an action (an approval, a question, a plan, a failure), among
// those the right sidebar lists, and Orca's bots that wait (their Needs you items, their chats that ask). The right
// sidebar's "needs you" filter shows these; the hosts' badges, the spaces' marks and the Dock's badge are made of them.
// A finished turn not yet seen needs no action: its row's unread mark says it, and it is not counted here. A
// sub-agent, one of Mozel's own helper asks, a quick chat, a settled or archived conversation, or one of a project
// archived in its host has no row there and is never counted.

import type { ThreadSummary } from './agent.ts';
import { botChatOwners, botNow, type BotNow, type OrcaBot, type OrcaBotsView } from './orca-bots.ts';

/** What a conversation waits on; 'done': a finished turn not yet seen. */
export type WaitKind = 'approval' | 'question' | 'plan' | 'failed' | 'done';

/** What a conversation waits on, or null when it waits on nothing. */
export function waitKindOf(thread: ThreadSummary, now: number): WaitKind | null {
  if (thread.settled !== null || (thread.snooze !== null && thread.snooze > now)) return null;
  if (thread.ask?.kind === 'permission') return 'approval';
  if (thread.ask?.kind === 'question') return 'question';
  if (thread.ask?.kind === 'plan') return 'plan';
  // A card its host draws (a secret, a link, a report): a question of the user's, answered on the card in the conversation.
  if (thread.ask) return 'question';
  if (thread.failed !== null) return 'failed';
  if (thread.unseen && thread.status === 'idle' && thread.lastSaid !== '') return 'done';
  return null;
}

/** The conversations that wait on something, a finished turn not yet seen included, newest first. */
function allWaiting(threads: readonly ThreadSummary[], now: number): Array<{ thread: ThreadSummary; kind: WaitKind }> {
  return threads
    .flatMap((thread) => {
      const kind = waitKindOf(thread, now);
      return kind ? [{ thread, kind }] : [];
    })
    .sort((a, b) => (b.thread.askAt ?? b.thread.updatedAt) - (a.thread.askAt ?? a.thread.updatedAt));
}

/**
 * What needs an action among the conversations the right sidebar lists (`listed`, the ids that have a row there): not a
 * finished turn. Null before the sidebar has drawn its rows: then nothing is held back.
 */
export function waitingOn(threads: readonly ThreadSummary[], listed: ReadonlySet<string> | null, now: number): Array<{ thread: ThreadSummary; kind: WaitKind }> {
  return allWaiting(threads, now).filter(({ thread, kind }) => kind !== 'done' && (listed === null || listed.has(thread.id)));
}

/** The Dock's badge from the counts each open window told: the highest, 0 with none. */
export function dockBadge(counts: Iterable<number>): number {
  let most = 0;
  for (const count of counts) if (Number.isFinite(count) && count > most) most = Math.floor(count);
  return most;
}

/** Everything that needs the user, and how many that is. */
interface WaitList {
  /** The conversations, newest first (a bot's chat is its bot's, never one of these). */
  conversations: Array<{ thread: ThreadSummary; kind: WaitKind }>;
  /** Orca's bots that wait, each with what it waits on (`now.waits`: its Needs you items and its chats that ask). */
  bots: Array<{ bot: OrcaBot; now: BotNow }>;
  /** One for each conversation, and each bot's waits. */
  count: number;
}

/**
 * The one list of what waits: the bell in the right sidebar narrows the list to it and shows its count, as the Dock does;
 * each host's badge counts its own part of it (Orca's with its bots), and a space's mark the conversations of it that
 * stand in that space.
 */
export function waitList(threads: readonly ThreadSummary[], listed: ReadonlySet<string> | null, bots: OrcaBotsView, now: number): WaitList {
  const ofBots = bots.on ? botChatOwners(bots) : new Map<string, string>();
  const conversations = waitingOn(threads, listed, now).filter(({ thread }) => !ofBots.has(thread.id));
  const lines = [...(bots.lines ?? []), ...threads];
  const waiting = bots.on ? bots.bots.filter((bot) => !bot.guest).map((bot) => ({ bot, now: botNow(bot, lines, now) })).filter((one) => one.now.waits > 0) : [];
  return { conversations, bots: waiting, count: conversations.length + waiting.reduce((n, one) => n + one.now.waits, 0) };
}
