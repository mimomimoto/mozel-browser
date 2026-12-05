// The chrome's calls about Orca's bots (shared/orca-bots-ipc.ts), carried out by main/orca/bots.ts
// and the link: a bot's chat opened as a conversation tab of its own (a tab that stands under its bot in the right
// sidebar, never in a project's folder), its words put into that chat's field, Mozel's own question before a delete.

import type { IpcRouter } from '../ipc.ts';
import type { Question } from '../../shared/ask.ts';
import { orcaThreadId } from '../../shared/orca-wire.ts';
import { summaryOf } from '../../shared/agent.ts';
import { openChatsOf, type BotChatLine, type OrcaBotsView } from '../../shared/orca-bots.ts';
import type { OrcaBots } from './bots.ts';
import type { OrcaLink } from './link.ts';

export interface OrcaBotsWiring {
  router: IpcRouter;
  bots: OrcaBots;
  link: OrcaLink;
  /** The tab of a conversation, made (in the space in front) when there is none, and shown; its id. */
  showConversation: (threadId: string, title: string) => string;
  /** Words put into a conversation's field, unsent. */
  insert: (threadId: string, text: string) => void;
  /** Mozel's own question; the id of the action chosen, or null. */
  ask: (question: Question) => Promise<string | null>;
  openOrca: () => Promise<void>;
}

/**
 * The view with each bot chat's line (and each room turn's) as the link follows it: what it does now and what it asks, in
 * the conversation's own words where Mozel mirrors the chat, from Orca's status feed where it does not.
 */
export function withLines(view: OrcaBotsView, link: Pick<OrcaLink, 'facts' | 'thread'>): OrcaBotsView {
  if (!view.on) return view;
  const ids = new Set<string>();
  for (const bot of view.bots) {
    if (bot.homeSessionId) ids.add(orcaThreadId(bot.homeSessionId));
    for (const chat of openChatsOf(bot)) ids.add(chat.threadId);
  }
  for (const group of view.groups) for (const member of group.members) ids.add(orcaThreadId(member.sessionId));
  const lines: BotChatLine[] = [];
  for (const id of ids) {
    const thread = link.facts(id);
    if (!thread) continue;
    const summary = summaryOf(thread);
    // A request known only from the status feed (no mirror of the chat) has no words: the row says "Asks you".
    const mirrored = link.thread(id) === thread;
    const ask = summary.ask && mirrored ? summary.ask : summary.ask ? { kind: 'permission', title: '', detail: '' } : null;
    lines.push({ id, status: summary.status, doing: summary.doing, workingSince: summary.workingSince, ask: ask ? { kind: ask.kind, title: ask.title, detail: ask.detail, ...('tool' in ask && ask.tool ? { tool: ask.tool } : {}), ...('what' in ask && ask.what ? { what: ask.what } : {}) } : null });
  }
  return { ...view, lines };
}

/** How long a chat's words wait for its conversation to be on screen before they are put into its field. */
const INSERT_AFTER_MS = 600;

export function wireOrcaBots(w: OrcaBotsWiring): void {
  const { router, bots, link } = w;
  const botOf = (botId: string) => bots.view().bots.find((one) => one.id === botId) ?? null;
  const openChat = async (sessionId: string, title: string, draft?: string): Promise<string> => {
    await link.botChatOpened(sessionId);
    const threadId = orcaThreadId(sessionId);
    w.showConversation(threadId, title);
    if (draft) setTimeout(() => w.insert(threadId, draft), INSERT_AFTER_MS).unref?.();
    return threadId;
  };
  /** A bot's Home Chat's tab, named for the bot (several bots' Home Chats may be open). */
  const homeTitle = (botId: string): string => `${botOf(botId)?.name ?? 'Bot'} · Home Chat`;

  router.handle('orca-bots:view', () => withLines(bots.view(), link));
  router.handle('orca-bots:page', ({ botId }) => bots.page(botId));
  router.handle('orca-bots:open-orca', () => w.openOrca());
  router.handle('orca-bots:choices', ({ agent }) => bots.choices(agent));
  router.handle('orca-bots:chat', async ({ botId, which, sessionId, draft }) => {
    if (which === 'session') {
      if (!sessionId) throw new Error('Name the chat');
      const chat = botOf(botId)?.chats.find((one) => one.sessionId === sessionId);
      return { threadId: await openChat(sessionId, chat?.origin === 'home' || !chat ? homeTitle(botId) : `${botOf(botId)?.name ?? 'Bot'} · ${chat.title}`, draft) };
    }
    const id = await bots.chat(botId, which);
    return { threadId: await openChat(id, which === 'new' ? `${botOf(botId)?.name ?? 'Bot'} · New chat` : homeTitle(botId), draft) };
  });
  // Words for the bot from its page: into its Home Chat, through the link's own send (Orca's envelope), the chat shown.
  router.handle('orca-bots:ask', async ({ botId, text }) => {
    const id = await bots.chat(botId, 'home');
    const threadId = await openChat(id, homeTitle(botId));
    link.view(threadId);
    await link.send(threadId, { text, steer: false });
    return { threadId };
  });
  router.handle('orca-bots:item', ({ uid }) => bots.item(uid));
  router.handle('orca-bots:item-act', async ({ uid, act, text, questionId, status, until, othersLastEventId }) => {
    if (act === 'answer' || act === 'comment') return bots.answer(uid, text ?? '', act === 'answer' ? (questionId ?? null) : null);
    if (act === 'status') {
      if (!status) throw new Error('Choose a state');
      return bots.status(uid, status, text);
    }
    if (!othersLastEventId) throw new Error('Read the item again first');
    return bots.snooze(uid, othersLastEventId, act === 'wake' ? null : (until ?? Date.now() + 3 * 3_600_000));
  });
  router.handle('orca-bots:seen', ({ botId }) => bots.seen(botId));
  router.handle('orca-bots:suggestion', async ({ botId, suggestionId, act }) => {
    const ask = await bots.suggestion(botId, suggestionId, act);
    if (act === 'dismiss') return { threadId: null };
    // Orca's Start: its words go into the bot's message box, unsent; here, its Home Chat's field.
    const id = await bots.chat(botId, 'home');
    return { threadId: await openChat(id, homeTitle(botId), ask) };
  });
  router.handle('orca-bots:look-now', ({ botId }) => bots.lookNow(botId));
  // Made, then what it is for goes to it as its first words, in its Home Chat (which opens), as a word from its page does.
  router.handle('orca-bots:create', async ({ purpose, ...init }) => {
    const bot = await bots.create(init);
    const words = purpose?.trim() ?? '';
    if (words === '') return { bot, threadId: null };
    const id = await bots.chat(bot.id, 'home');
    const threadId = await openChat(id, homeTitle(bot.id));
    link.view(threadId);
    await link.send(threadId, { text: words, steer: false });
    return { bot, threadId };
  });
  router.handle('orca-bots:edit', ({ botId, ...updates }) => bots.edit(botId, updates));
  router.handle('orca-bots:tool', async ({ botId, act, source, name, enabled }) => {
    if (act === 'add') {
      await bots.tool(botId, { kind: 'add', source: source ?? '', ...(name ? { name } : {}) });
      return true;
    }
    if (act === 'host') {
      if (enabled === undefined) throw new Error('Say whether it gets your MCP servers');
      await bots.tool(botId, { kind: 'host', enabled });
      return true;
    }
    if (!name) throw new Error('Name the tool');
    const bot = botOf(botId);
    // Orca signs a tool out when it is removed (and forgets its saved values): asked first, in Mozel's own question.
    const answer = await w.ask({
      kind: 'destroy',
      raised: 'you',
      icon: 'trash',
      title: [`Remove “${name}” from ${bot?.name ?? 'the bot'}?`],
      detail: ['Orca takes it out of the bot’s tools, with what Orca keeps for it (a sign-in, saved values). It can be added again from its address or command.'],
      note: null,
      remember: null,
      actions: [
        { id: 'cancel', label: 'Cancel', role: 'out' },
        { id: 'remove', label: 'Remove', role: 'destroy' },
      ],
      start: null,
    });
    if (answer !== 'remove') return false;
    await bots.tool(botId, { kind: 'remove', name });
    return true;
  });
  router.handle('orca-bots:delete', async ({ botId }) => {
    const bot = botOf(botId);
    if (!bot) throw new Error('That bot is gone from Orca');
    const answer = await w.ask({
      kind: 'destroy',
      raised: 'you',
      icon: 'trash',
      title: [`Delete “${bot.name}” in Orca?`],
      detail: ['Its chats, items, schedules and triggers go with it. Its home folder holds its soul and its memory: keep it, and a bot made later can be given it again.'],
      note: null,
      remember: null,
      actions: [
        { id: 'cancel', label: 'Cancel', role: 'out' },
        { id: 'keep', label: 'Delete, Keep Its Folder', role: 'other' },
        { id: 'all', label: 'Delete Everything', role: 'destroy' },
      ],
      start: null,
    });
    if (answer !== 'keep' && answer !== 'all') return false;
    await bots.remove(botId, answer === 'keep');
    return true;
  });
  router.handle('orca-bots:schedule-add', ({ botId, ...init }) => bots.addSchedule(botId, init));
  router.handle('orca-bots:schedule', ({ id, act, every, day, hour, minute }) => {
    if (act === 'rule') {
      if (!every || hour === undefined || minute === undefined) throw new Error('Choose when');
      return bots.schedule(id, { kind: 'rule', every, ...(day ? { day } : {}), hour, minute });
    }
    return bots.schedule(id, act === 'on' || act === 'off' ? { kind: 'enable', on: act === 'on' } : { kind: act });
  });
  router.handle('orca-bots:memory', ({ botId, act, fact, text, id }) => {
    if (act === 'add') return bots.memory(botId, { kind: 'add', text: text ?? '' });
    if (act === 'edit') return bots.memory(botId, { kind: 'edit', fact: fact ?? '', text: text ?? '' });
    if (act === 'forget') return bots.memory(botId, { kind: 'forget', fact: fact ?? '' });
    if (!id) throw new Error('Name the change');
    return bots.memory(botId, { kind: 'undo', id });
  });
  router.handle('orca-bots:tidy', ({ botId, act, rowId }) => {
    if (act === 'now') return bots.tidy(botId, { kind: 'now' });
    if (!rowId) throw new Error('Read the tidy up again first');
    return bots.tidy(botId, { kind: 'undo', rowId });
  });
  router.handle('orca-bots:hand-over', async ({ botId, worktreeId, goal }) => {
    const sessionId = await bots.handOver(botId, worktreeId, goal);
    return { threadId: sessionId ? await openChat(sessionId, homeTitle(botId)) : null };
  });
  router.handle('orca-bots:group-create', ({ name, botIds, replyMode, replyBot }) => bots.createGroup(name, botIds, { mode: replyMode ?? 'bot', botId: replyBot ?? null }));
  router.handle('orca-bots:group', async ({ groupId }) => {
    const room = await bots.room(groupId);
    // Each member's own session: its newest words as Orca's status feed and list say them (its whole turn opens as a chat).
    const sessions = room.sessions.map((one) => {
      const threadId = orcaThreadId(one.sessionId);
      const line = link.line(threadId);
      return { ...one, threadId, lastSaid: line?.lastSaid ?? '', working: line?.activity !== null && line?.activity !== undefined, asks: line?.pending !== null && line?.pending !== undefined };
    });
    return { ...room, sessions };
  });
  router.handle('orca-bots:group-act', ({ groupId, act, text }) => {
    if (act === 'post') return bots.post(groupId, text ?? '');
    if (act === 'stop') return bots.stopGroup(groupId);
    return bots.removeGroup(groupId);
  });
}
