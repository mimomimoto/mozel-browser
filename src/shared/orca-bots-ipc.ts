// The chrome's calls about Orca's bots, validated as every other call of the chrome's
// (shared/ipc.ts spreads them into its schemas): each names a bot, an item, a schedule or a group by Orca's id, and says
// one thing the user pressed. Main carries them out with Orca's own methods (main/orca/bots.ts).

import { v } from './validate.ts';
import type { OrcaBot, OrcaBotGroup, OrcaBotPage, OrcaBotsView, OrcaItem, OrcaItemEvent, OrcaGroupMessage } from './orca-bots.ts';

/** Orca's ids: UUIDs for bots, items, automations and groups; `e41` for an item's events; a suggestion's its own. */
const orcaId = v.string({ min: 1, max: 128, pattern: /^[A-Za-z0-9_.:-]+$/ });
const words = (max: number) => v.string({ max });
const access = v.enum(['ask', 'accept-edits', 'auto', 'full-access']);
const every = v.enum(['day', 'weekdays', 'weekday']);
const day = v.optional(v.enum(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']));
const hour = v.number({ int: true, min: 0, max: 23 });
const minute = v.number({ int: true, min: 0, max: 59 });

export const orcaBotsInvokeSchemas = {
  'orca-bots:view': v.void(),
  'orca-bots:page': v.object({ botId: orcaId }),
  'orca-bots:open-orca': v.void(),
  // The agents a bot can be and the models of one of them (Orca's catalog), for New bot.
  'orca-bots:choices': v.object({ agent: v.string({ min: 1, max: 64, pattern: /^[a-z0-9-]+$/ }) }),
  // A chat of the bot opened in Mozel's conversation view: its Home Chat, one of its chats by Orca's session id, a new one,
  // or the Home Chat begun anew; `draft` goes into the chat's field unsent (Up next's Start, Soul's Change in chat).
  'orca-bots:chat': v.object({ botId: orcaId, which: v.enum(['home', 'new', 'reset', 'session']), sessionId: v.optional(orcaId), draft: v.optional(words(20_000)) }),
  // Words for the bot from its page's field: sent into its Home Chat, which then opens.
  'orca-bots:ask': v.object({ botId: orcaId, text: v.string({ min: 1, max: 100_000 }) }),
  'orca-bots:item': v.object({ uid: orcaId }),
  'orca-bots:item-act': v.object({
    uid: orcaId,
    act: v.enum(['answer', 'comment', 'status', 'snooze', 'wake']),
    text: v.optional(words(100_000)),
    questionId: v.optional(v.nullable(orcaId)),
    status: v.optional(v.enum(['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled'])),
    until: v.optional(v.number({ int: true, min: 0 })),
    othersLastEventId: v.optional(orcaId),
  }),
  'orca-bots:seen': v.object({ botId: orcaId }),
  'orca-bots:suggestion': v.object({ botId: orcaId, suggestionId: orcaId, act: v.enum(['start', 'dismiss']) }),
  'orca-bots:look-now': v.object({ botId: orcaId }),
  // What it is for: its first words in its Home Chat, sent right after Orca made it; empty, it begins as Orca does.
  'orca-bots:create': v.object({ name: v.string({ min: 1, max: 64 }), agent: v.string({ min: 1, max: 64, pattern: /^[a-z0-9-]+$/ }), model: v.nullable(v.string({ min: 1, max: 200 })), access, purpose: v.optional(words(4_000)), colour: v.optional(v.nullable(v.string({ pattern: /^#[0-9a-f]{6}$/ }))) }),
  'orca-bots:edit': v.object({
    botId: orcaId,
    name: v.optional(v.string({ min: 1, max: 64 })),
    agent: v.optional(v.string({ min: 1, max: 64, pattern: /^[a-z0-9-]+$/ })),
    model: v.optional(v.nullable(v.string({ min: 1, max: 200 }))),
    access: v.optional(v.nullable(access)),
    colour: v.optional(v.nullable(v.string({ pattern: /^#[0-9a-f]{6}$/ }))),
    paused: v.optional(v.boolean()),
    lookAround: v.optional(v.object({ on: v.optional(v.boolean()), every: v.optional(v.enum(['every-4h', 'every-2h', 'twice-daily', 'mornings'])), weekdaysOnly: v.optional(v.boolean()), focus: v.optional(words(500)) })),
    tidyUp: v.optional(v.object({ on: v.optional(v.boolean()), every: v.optional(v.enum(['night', 'week'])) })),
    itemsStale: v.optional(v.union([v.literal(3), v.literal(5), v.literal(7), v.literal(14), v.literal('never')])),
    notifications: v.optional(v.object({ needsPermission: v.boolean(), taskComplete: v.boolean(), couldNotFinish: v.boolean() })),
    // The projects whose skills it is given (Orca's repository ids).
    skillProjects: v.optional(v.array(orcaId, { max: 20 })),
  }),
  // One of its tools: added from an address or a start command pasted, removed by its name (asked first), or
  // Orca's "Your MCP servers" lent to it.
  'orca-bots:tool': v.object({ botId: orcaId, act: v.enum(['add', 'remove', 'host']), source: v.optional(words(4_096)), name: v.optional(v.string({ min: 1, max: 64, pattern: /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/ })), enabled: v.optional(v.boolean()) }),
  // Asked first in Mozel's own question (keep its home folder, its soul and memory, or delete it too).
  'orca-bots:delete': v.object({ botId: orcaId }),
  'orca-bots:schedule-add': v.object({ botId: orcaId, name: words(120), prompt: v.string({ min: 1, max: 20_000 }), every, day, hour, minute, runsIn: v.enum(['new', 'chat']) }),
  'orca-bots:schedule': v.object({ id: orcaId, act: v.enum(['on', 'off', 'run', 'delete', 'rule']), every: v.optional(every), day, hour: v.optional(hour), minute: v.optional(minute) }),
  'orca-bots:memory': v.object({ botId: orcaId, act: v.enum(['add', 'edit', 'forget', 'undo']), fact: v.optional(words(4_000)), text: v.optional(words(4_000)), id: v.optional(orcaId) }),
  'orca-bots:tidy': v.object({ botId: orcaId, act: v.enum(['now', 'undo']), rowId: v.optional(orcaId) }),
  'orca-bots:hand-over': v.object({ botId: orcaId, worktreeId: v.string({ min: 1, max: 4096 }), goal: words(2_000) }),
  // How it answers: Orca's three reply modes; `replyBot` the one that answers in `bot`.
  'orca-bots:group-create': v.object({ name: v.string({ min: 1, max: 64 }), botIds: v.array(orcaId, { max: 32 }), replyMode: v.optional(v.enum(['all', 'bot', 'mentions'])), replyBot: v.optional(v.nullable(orcaId)) }),
  'orca-bots:group': v.object({ groupId: orcaId }),
  'orca-bots:group-act': v.object({ groupId: orcaId, act: v.enum(['post', 'stop', 'delete']), text: v.optional(words(100_000)) }),
} as const;

export interface OrcaBotsInvokeResponses {
  'orca-bots:view': OrcaBotsView;
  'orca-bots:page': OrcaBotPage | null;
  'orca-bots:open-orca': void;
  'orca-bots:choices': { agents: string[]; models: Array<{ id: string; label: string }> };
  'orca-bots:chat': { threadId: string };
  'orca-bots:ask': { threadId: string };
  'orca-bots:item': { item: OrcaItem | null; events: OrcaItemEvent[] };
  'orca-bots:item-act': void;
  'orca-bots:seen': void;
  'orca-bots:suggestion': { threadId: string | null };
  'orca-bots:look-now': void;
  /** The bot made, and its Home Chat's conversation when its first words were sent there. */
  'orca-bots:create': { bot: OrcaBot; threadId: string | null };
  'orca-bots:edit': void;
  /** Whether it was done (a removal the user turned down is not). */
  'orca-bots:tool': boolean;
  'orca-bots:delete': boolean;
  'orca-bots:schedule-add': void;
  'orca-bots:schedule': void;
  'orca-bots:memory': void;
  'orca-bots:tidy': void;
  'orca-bots:hand-over': { threadId: string | null };
  'orca-bots:group-create': OrcaBotGroup;
  'orca-bots:group': { group: OrcaBotGroup | null; messages: OrcaGroupMessage[]; working: string[]; sessions: Array<{ botId: string; sessionId: string; threadId: string; lastSaid: string; working: boolean; asks: boolean }> };
  'orca-bots:group-act': void;
}

export interface OrcaBotsEventPayloads {
  /** The sidebar's view of Orca's bots, whole, whenever it changed. */
  'orca-bots:update': OrcaBotsView;
  /** Orca said something of a bot changed (null: every bot): a page of it that is open reads again. */
  'orca-bots:changed': { botId: string | null; kinds: string[] };
}

export const orcaBotsEventChannels = ['orca-bots:update', 'orca-bots:changed'] as const;
