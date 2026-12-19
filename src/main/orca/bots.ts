// Orca's bots through the Orca link (docs/SECURITY.md "Orca's bots"): the bots Orca lists, their counts and chats for
// the right sidebar, a bot's page read on demand, and the user's actions on it carried out with Orca's own methods over
// the link's socket (the `workspace` grant, like every other link call; never an account connection's). Orca holds every
// bot: Mozel reads them again whenever Orca says one changed (`botsChanged` among the client events the link follows),
// and keeps nothing on disk but which bots the user coloured (bot-colours.ts).
//
// It knows nothing of windows: what it reports goes out through the functions it is given.

import { randomUUID } from 'node:crypto';
import type { BotColours } from './bot-colours.ts';
import { activityOf, botsOf, chatsOf, factsOf, groupRoomOf, groupsOf, isTeamHex, itemEventsOf, itemsOf, memoryHistoryOf, NO_BOTS, openChatsOf, ruleOf, skillsOf, tidyUpOf, toolsOf, type OrcaBot, type OrcaBotSkills, type OrcaBotTools, type OrcaBotAccess, type OrcaBotGroup, type OrcaBotPage, type OrcaBotsView, type OrcaItemStatus, type OrcaLookAroundEvery, type OrcaReplyMode, type OrcaTidyEvery } from '../../shared/orca-bots.ts';
import { OrcaCallError } from './client.ts';

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

interface OrcaBotsDeps {
  /** One Orca RPC call over the link's socket; throws a sentence when Orca is not connected. */
  call: (method: string, params: unknown, timeoutMs?: number) => Promise<unknown>;
  connected: () => boolean;
  /** The sidebar's view changed (a bot made or renamed, a count, a chat). */
  changed: (view: OrcaBotsView) => void;
  /** Orca said something of a bot changed (Orca's change kinds): an open page of it reads again. */
  pageChanged: (botId: string | null, kinds: string[]) => void;
  /** Orca's worktrees the link knows (a hand-over's choices), each with its project. */
  worktrees: () => Array<{ id: string; name: string; project: string }>;
  /** Orca's projects the link knows (Link a Project's choices for a bot's skills), without Mozel's quick chats' projects. */
  projects?: () => Array<{ id: string; name: string }>;
  /** Which bots the user gave their own colour; none when absent. */
  colours?: BotColours;
}

/** Orca's refusals of a bot action, as sentences. */
function said(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof OrcaCallError ? error.code : '';
  const known: Record<string, string> = {
    bot_not_found: 'That bot is gone from Orca',
    bot_name_taken: 'Orca has a bot of that name already',
    bots_disabled: 'Bots are off in Orca: turn them on in Orca’s settings',
    item_changed: 'The bot asked again meanwhile: read its newest question first',
    tidy_up_stale: 'A newer tidy up came meanwhile: read it again first',
    look_now_running: 'It is looking around already',
    look_now_paused: 'The bot is paused: resume it first',
    tidy_now_running: 'It is tidying up already',
    tidy_now_paused: 'The bot is paused: resume it first',
    mcp_servers_off: 'MCP servers are not turned on in Orca',
  };
  const word = known[message] ?? known[code];
  return new Error(word ?? (message.replace(/^[a-z_]+:\s*/, '') || 'Orca refused it'));
}

/** How long a burst of Orca's notices is gathered before the bots are read again. */
const NOTICE_MS = 250;

export class OrcaBots {
  private readonly deps: OrcaBotsDeps;
  private viewNow: OrcaBotsView = NO_BOTS;
  private reading: Promise<void> | null = null;
  private again = false;
  private noticeTimer: NodeJS.Timeout | null = null;
  private pendingKinds = new Map<string | null, Set<string>>();
  /** When Orca counted the last Needs you counts taken (Orca's clock). */
  private countsAt = 0;
  /** The models each Orca agent offers, read once per connection (Orca's catalog takes seconds to list). */
  private readonly catalogs = new Map<string, Array<{ id: string; label: string }>>();

  constructor(deps: OrcaBotsDeps) {
    this.deps = deps;
  }

  view(): OrcaBotsView {
    return this.viewNow;
  }

  /**
   * Every session of a bot's open chats (and its Home Chat): the link shows their rows under the bot, not in a project. A
   * chat Orca closed (the old Home Chat after New Home Chat stays in its tree, closed) is excluded, so its tab goes.
   */
  sessions(): Set<string> {
    const out = new Set<string>();
    for (const bot of this.viewNow.bots) {
      if (bot.homeSessionId) out.add(bot.homeSessionId);
      for (const chat of openChatsOf(bot)) out.add(chat.sessionId);
    }
    return out;
  }

  /** The link connected: the bots are read whole. */
  connectedNow(): void {
    this.catalogs.clear();
    void this.refresh();
  }

  /** The link is gone (Orca quit, the pairing forgotten, Orca turned off): no bots are shown. */
  lost(): void {
    this.viewNow = NO_BOTS;
    this.deps.changed(this.viewNow);
  }

  /** One of Orca's client events: a `botsChanged` says which bots changed and how; the rest are the link's. */
  notice(event: Rec): void {
    if (event['type'] !== 'botsChanged') return;
    const kinds = Array.isArray(event['kinds']) ? event['kinds'].filter((one): one is string => typeof one === 'string') : [];
    const ids = Array.isArray(event['botIds']) ? event['botIds'].filter((one): one is string => typeof one === 'string') : [];
    // An items notice carries Orca's Needs you counts for every bot (a bot left out has none), counted at `at` on Orca's
    // clock. They apply at once, before the list is read again, unless older than counts already taken.
    const needsYou = rec(event['needsYou']);
    const at = typeof needsYou['at'] === 'number' ? needsYou['at'] : null;
    if (event['needsYou'] !== undefined && (at === null || at >= this.countsAt)) {
      const counts = rec(needsYou['counts']);
      if (at !== null) this.countsAt = at;
      this.viewNow = { ...this.viewNow, bots: this.viewNow.bots.map((bot) => ({ ...bot, needsYou: typeof counts[bot.id] === 'number' ? (counts[bot.id] as number) : 0 })) };
      this.deps.changed(this.viewNow);
    }
    for (const id of ids.length > 0 ? ids : [null]) {
      const set = this.pendingKinds.get(id) ?? new Set<string>();
      for (const kind of kinds.length > 0 ? kinds : ['bot']) set.add(kind);
      this.pendingKinds.set(id, set);
    }
    if (this.noticeTimer) return;
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null;
      const pending = this.pendingKinds;
      this.pendingKinds = new Map();
      // The bots first (a page reads its bot from them), then each open page of a named bot.
      void this.refresh().then(() => {
        for (const [id, set] of pending) this.deps.pageChanged(id, [...set]);
      });
    }, NOTICE_MS);
    this.noticeTimer.unref?.();
  }

  /** Reads the bots, their Up next counts, groups and each bot's chats (one read at a time; a notice meanwhile triggers one more read). */
  refresh(): Promise<void> {
    if (this.reading) {
      this.again = true;
      return this.reading;
    }
    this.reading = (async () => {
      do {
        this.again = false;
        await this.readOnce();
      } while (this.again);
    })().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  private async readOnce(): Promise<void> {
    if (!this.deps.connected()) return;
    try {
      const [listed, unseen, groups] = await Promise.all([this.deps.call('bots.list', {}, 20_000), this.deps.call('bots.upNext.unseen', {}, 20_000).catch(() => ({})), this.deps.call('bots.groups.list', {}, 20_000).catch(() => ({ groups: [] }))]);
      const enabled = rec(listed)['botsEnabled'] !== false;
      const bots = botsOf(listed, unseen);
      // The user's own colour stays while Orca keeps the chosen one.
      if (this.deps.colours) {
        await this.deps.colours.ready();
        for (const bot of bots) {
          const chosen = this.deps.colours.of(bot.id);
          if (chosen && chosen === bot.colour) bot.custom = chosen;
        }
      }
      // Each bot's chats (its rows and line state), read beside the list; kept from before when a read fails.
      const before = new Map(this.viewNow.bots.map((bot) => [bot.id, bot]));
      await Promise.all(
        bots.map(async (bot) => {
          try {
            bot.chats = chatsOf(await this.deps.call('bots.chatTree', { botId: bot.id }, 20_000));
          } catch {
            bot.chats = before.get(bot.id)?.chats ?? [];
          }
        }),
      );
      if (!this.deps.connected()) return;
      this.viewNow = { on: true, enabled, bots, groups: groupsOf(groups) };
      this.deps.changed(this.viewNow);
    } catch (error) {
      console.warn('[orca] the bots could not be read:', error instanceof Error ? error.message : error);
    }
  }

  private bot(botId: string): OrcaBot {
    const bot = this.viewNow.bots.find((one) => one.id === botId);
    if (!bot) throw new Error('That bot is gone from Orca');
    return bot;
  }

  private async call(method: string, params: unknown, timeoutMs = 30_000): Promise<Rec> {
    try {
      return rec(await this.deps.call(method, params, timeoutMs));
    } catch (error) {
      throw said(error);
    }
  }

  /** The models an Orca agent offers (its catalog, as Orca's pickers list it), read in the bot's home. */
  private async models(bot: OrcaBot): Promise<Array<{ id: string; label: string }>> {
    const had = this.catalogs.get(bot.agent);
    if (had) return had;
    const worktree = `id:folder:${bot.folderWorkspaceId}`;
    let catalog = rec(await this.deps.call('agentSession.modelCatalog', { agent: bot.agent, worktree }, 35_000).catch(() => ({})));
    for (let wait = 0; catalog['listingInProgress'] === true && wait < 2; wait += 1) catalog = rec(await this.deps.call('agentSession.modelCatalog', { agent: bot.agent, worktree, waitForListing: true }, 35_000).catch(() => ({})));
    const models = (Array.isArray(catalog['models']) ? catalog['models'].map(rec) : []).map((m) => ({ id: str(m['id']), label: str(m['label']) || str(m['id']) })).filter((m) => m.id !== '');
    if (models.length > 0) this.catalogs.set(bot.agent, models);
    return models;
  }

  /** The agents a bot can be (Orca's `bots.agentChoices`) and one agent's models, read in Orca's first worktree. */
  async choices(agent: string): Promise<{ agents: string[]; models: Array<{ id: string; label: string }> }> {
    const list = (await this.call('bots.agentChoices', {}))['agents'];
    const agents = Array.isArray(list) ? list.filter((one): one is string => typeof one === 'string') : [];
    const had = this.catalogs.get(agent);
    if (had) return { agents, models: had };
    const where = this.viewNow.bots[0] ? `id:folder:${this.viewNow.bots[0].folderWorkspaceId}` : this.deps.worktrees()[0] ? `id:${this.deps.worktrees()[0]!.id}` : undefined;
    let catalog = rec(await this.deps.call('agentSession.modelCatalog', { agent, ...(where ? { worktree: where } : {}) }, 35_000).catch(() => ({})));
    for (let wait = 0; catalog['listingInProgress'] === true && wait < 2; wait += 1) catalog = rec(await this.deps.call('agentSession.modelCatalog', { agent, ...(where ? { worktree: where } : {}), waitForListing: true }, 35_000).catch(() => ({})));
    const models = (Array.isArray(catalog['models']) ? catalog['models'].map(rec) : []).map((m) => ({ id: str(m['id']), label: str(m['label']) || str(m['id']) })).filter((m) => m.id !== '');
    if (models.length > 0) this.catalogs.set(agent, models);
    return { agents, models };
  }

  /** A bot's whole page: each part read now; parts that could not be read are named. */
  async page(botId: string): Promise<OrcaBotPage | null> {
    if (!this.deps.connected()) return null;
    const bot = this.viewNow.bots.find((one) => one.id === botId);
    if (!bot) return null;
    const missing: string[] = [];
    const part = async <T>(name: string, read: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await read();
      } catch (error) {
        missing.push(`${name}: ${said(error).message}`);
        return fallback;
      }
    };
    const home = `id:folder:${bot.folderWorkspaceId}`;
    const file = async (relativePath: string): Promise<string> => {
      try {
        return str(rec(await this.deps.call('files.read', { worktree: home, relativePath }, 20_000))['content']);
      } catch (error) {
        // A file the bot deleted reads as empty, as in Orca's own Settings.
        if (/not.?found|ENOENT/i.test(error instanceof Error ? error.message : String(error))) return '';
        throw error;
      }
    };
    const [items, activity, chats, soul, memory, history, tidy, agents, models, tools, skills] = await Promise.all([
      part('Items', async () => itemsOf(await this.call('bots.items.owner.list', { botId, summary: false })), { items: [], seenEventId: 'e0', closedMore: null }),
      part('Activity', async () => activityOf(await this.call('bots.activity', { botId })), { schedules: [], waits: [], upNext: null, workers: [] }),
      part('Chats', async () => chatsOf(await this.call('bots.chatTree', { botId })), bot.chats),
      part('Soul', () => file('SOUL.md'), ''),
      part('Memory', () => file('MEMORY.md'), ''),
      part('History', async () => memoryHistoryOf(await this.call('bots.memory.history', { botId })), []),
      part('Tidy up', async () => tidyUpOf(await this.call('bots.tidyUp.get', { botId })), { on: bot.tidyUp.on, every: bot.tidyUp.every, running: false, last: null, error: '', turnedOff: '' }),
      part('Agents', async () => {
        const list = (await this.call('bots.agentChoices', {}))['agents'];
        return Array.isArray(list) ? list.filter((one): one is string => typeof one === 'string') : [];
      }, [bot.agent]),
      this.models(bot).catch(() => []),
      // Its tools and skills: the same reads as Orca's Settings › Bots.
      part<OrcaBotTools | null>('Tools', async () => toolsOf(await this.call('bots.tools.list', { botId })), null),
      part<OrcaBotSkills | null>('Skills', async () => skillsOf(await this.call('bots.skillProjects.scan', { repoIds: bot.skillProjects, botId })), null),
    ]);
    return { bot: { ...bot, chats }, items, activity, chats, soul, facts: factsOf(memory), history, tidyUp: tidy, agents, models, workspaces: this.deps.worktrees(), tools, skills, projects: this.deps.projects?.() ?? [], missing };
  }

  // ----- user actions -----------------------------------------------------------------------

  /**
   * A new Orca bot: name, agent and model, what its chats may do, and its face colour (one of Mozel's team hues, stored by
   * Orca as `avatarColor`); Look around off until turned on. Its purpose is not stored in Orca: it goes to the bot as its
   * first message (bots-ipc.ts).
   */
  async create(init: { name: string; agent: string; model: string | null; access: OrcaBotAccess; colour?: string | null }): Promise<OrcaBot> {
    const made = await this.call('bots.create', { name: init.name.trim().slice(0, 64), agent: init.agent, ...(init.model ? { launch: { model: init.model } } : {}), permissionMode: init.access, ...(init.colour ? { avatarColor: init.colour } : {}) }, 60_000);
    const id = str(rec(made['bot'])['id']);
    if (!id) throw new Error('Orca made no bot');
    if (init.colour && !isTeamHex(init.colour)) await this.deps.colours?.set(id, init.colour);
    // Orca's Look around is on by default and reads with the user's own GitHub, Slack and Linear tools: a bot made in Mozel
    // starts with it off, and the user turns it on on the bot's page.
    await this.call('bots.update', { botId: id, updates: { lookAround: { on: false } } }).catch(() => undefined);
    await this.refresh();
    return this.viewNow.bots.find((bot) => bot.id === id) ?? this.bot(id);
  }

  /** One change of the bot's settings, as Orca's update takes it (only what changed). */
  async edit(botId: string, updates: { name?: string; agent?: string; model?: string | null; access?: OrcaBotAccess | null; colour?: string | null; paused?: boolean; lookAround?: { on?: boolean; every?: OrcaLookAroundEvery; weekdaysOnly?: boolean; focus?: string }; tidyUp?: { on?: boolean; every?: OrcaTidyEvery }; itemsStale?: 3 | 5 | 7 | 14 | 'never'; notifications?: { needsPermission: boolean; taskComplete: boolean; couldNotFinish: boolean }; skillProjects?: string[] }): Promise<void> {
    const bot = this.bot(botId);
    const out: Rec = {};
    if (updates.name !== undefined) out['name'] = updates.name.trim().slice(0, 64);
    if (updates.agent !== undefined && updates.agent !== bot.agent) out['agent'] = updates.agent;
    if (updates.model !== undefined) out['launch'] = updates.model ? { model: updates.model } : null;
    if (updates.access !== undefined) out['permissionMode'] = updates.access;
    if (updates.colour !== undefined) out['avatarColor'] = updates.colour;
    if (updates.paused !== undefined) out['paused'] = updates.paused;
    if (updates.lookAround) out['lookAround'] = updates.lookAround;
    if (updates.tidyUp) out['tidyUp'] = updates.tidyUp;
    if (updates.itemsStale !== undefined) out['itemsStale'] = updates.itemsStale;
    if (updates.notifications) out['notifications'] = updates.notifications;
    // The projects whose skills it gets (Orca's `skillProjects`: repository ids Orca knows, at most 20).
    if (updates.skillProjects) out['skillProjects'] = [...new Set(updates.skillProjects)].slice(0, 20);
    if (Object.keys(out).length === 0) return;
    await this.call('bots.update', { botId, updates: out });
    if (updates.colour !== undefined) await this.deps.colours?.set(botId, updates.colour && !isTeamHex(updates.colour) ? updates.colour : null);
    await this.refresh();
  }

  /**
   * One of the bot's tools (its own MCP server, Orca's `bots.tools.*`): added from what the user pasted (an address, or the
   * command that starts it; Orca names it and keeps it in the bot's home), removed by name, or Orca's "Your MCP servers"
   * lent to it or not. A sign-in a tool needs happens in Orca; Mozel never sees it.
   */
  async tool(botId: string, act: { kind: 'add'; source: string; name?: string } | { kind: 'remove'; name: string } | { kind: 'host'; enabled: boolean }): Promise<void> {
    this.bot(botId);
    if (act.kind === 'add') {
      const source = act.source.trim();
      if (source === '') throw new Error('Paste the server’s address, or the command that starts it');
      await this.call('bots.tools.add', { botId, source, ...(act.name ? { name: act.name } : {}) }, 60_000);
    } else if (act.kind === 'remove') await this.call('bots.tools.remove', { botId, name: act.name }, 60_000);
    else await this.call('bots.tools.setHostMcpServers', { botId, enabled: act.enabled });
  }

  /** Orca's delete: the bot's home folder (its soul and memory) is kept unless the user asked to delete it too. */
  async remove(botId: string, keepHome: boolean): Promise<void> {
    this.bot(botId);
    await this.call('bots.delete', { botId, ...(keepHome ? {} : { deleteFolder: true }) }, 60_000);
    await this.deps.colours?.set(botId, null);
    await this.refresh();
  }

  /** The session of the bot's Home Chat (made by Orca on first use), of a new chat (`new`), or of a new Home Chat (`reset`). */
  async chat(botId: string, which: 'home' | 'new' | 'reset'): Promise<string> {
    this.bot(botId);
    const answer = which === 'new' ? await this.call('bots.session.start', { botId }, 60_000) : which === 'reset' ? await this.call('bots.chat.reset', { botId }, 60_000) : await this.call('bots.chat.open', { botId }, 60_000);
    const sessionId = str(answer['sessionId']) || str(rec(answer['chat'])['sessionId']);
    if (!sessionId) throw new Error('Orca opened no chat');
    void this.refresh();
    return sessionId;
  }

  /** An item's whole view: its events, newest page. */
  async item(uid: string): Promise<ReturnType<typeof itemEventsOf>> {
    return itemEventsOf(await this.call('bots.items.owner.show', { item: uid, newest: true }));
  }

  /** The owner's answer to a Needs you item (a quick reply or text): Orca's owner comment naming the question. */
  async answer(uid: string, text: string, questionId: string | null): Promise<void> {
    const words = text.trim();
    if (words === '') throw new Error('Write an answer first');
    await this.call('bots.items.owner.comment', { item: uid, text: words, requestId: randomUUID(), ...(questionId ? { questionId } : { plain: true }) });
  }

  /** Sets an item's status (Done, In progress, Waiting with a note, Canceled with a reason). */
  async status(uid: string, status: OrcaItemStatus, words?: string): Promise<void> {
    const extra: Rec = {};
    if (status === 'canceled') extra['reason'] = words?.trim() || 'Canceled from Mozel';
    if (status === 'waiting') extra['note'] = words?.trim() || 'Waiting';
    await this.call('bots.items.owner.status', { items: [uid], status, requestId: randomUUID(), ...extra });
  }

  /** Snoozes an item until a time (or un-snoozes with null), naming the newest event by others the user saw. */
  async snooze(uid: string, othersLastEventId: string, until: number | null): Promise<void> {
    await this.call('bots.items.owner.snooze', { items: [{ item: uid, othersLastEventId }], until, requestId: randomUUID() });
  }

  /** The user looked: the bot's items and Up next are marked seen (Orca keeps both marks for every client). */
  async seen(botId: string): Promise<void> {
    this.bot(botId);
    await Promise.all([this.call('bots.items.owner.opened', { botId }).catch(() => undefined), this.call('bots.upNext.seen', { botId }).catch(() => undefined)]);
    void this.refresh();
  }

  /** Up next: Start (returns Orca's text for the bot, to put in its chat's field unsent) or Dismiss. */
  async suggestion(botId: string, suggestionId: string, act: 'start' | 'dismiss'): Promise<string> {
    if (act === 'dismiss') {
      await this.call('bots.suggestions.dismiss', { botId, suggestionId });
      return '';
    }
    const answer = await this.call('bots.suggestions.start', { botId, suggestionId });
    return str(answer['ask']) || str(answer['text']) || str(rec(answer['suggestion'])['ask']);
  }

  async lookNow(botId: string): Promise<void> {
    await this.call('bots.lookAround.lookNow', { botId });
  }

  /** A bot schedule (Orca's automation targeting the bot) on the chosen rule, in a new chat or its Home Chat. */
  async addSchedule(botId: string, init: { name: string; prompt: string; every: 'day' | 'weekdays' | 'weekday'; day?: string; hour: number; minute: number; runsIn: 'new' | 'chat' }): Promise<void> {
    const bot = this.bot(botId);
    const name = init.name.trim() || init.prompt.trim().split('\n')[0]!.slice(0, 60);
    if (!init.prompt.trim()) throw new Error('Say what it should do');
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    await this.call('automation.create', { creationKey: randomUUID(), name, prompt: init.prompt.trim(), agentId: bot.agent, bot: { botId, runsIn: init.runsIn, resultsTo: 'chat' }, workspaceMode: 'existing', rrule: ruleOf(init), dtstart: Date.now(), timezone, timezoneExplicit: true, enabled: true });
  }

  /** Turns a schedule or trigger on or off, changes its rule, runs it now, or deletes it. */
  async schedule(id: string, act: { kind: 'enable'; on: boolean } | { kind: 'run' } | { kind: 'delete' } | { kind: 'rule'; every: 'day' | 'weekdays' | 'weekday'; day?: string; hour: number; minute: number }): Promise<void> {
    if (act.kind === 'delete') await this.call('automation.delete', { id });
    else if (act.kind === 'run') await this.call('automation.runNow', { id }, 60_000);
    else if (act.kind === 'enable') await this.call('automation.update', { id, updates: { enabled: act.on } });
    else await this.call('automation.update', { id, updates: { rrule: ruleOf(act), dtstart: Date.now() } });
  }

  /** A fact in `MEMORY.md`: added (no `fact`), reworded, or forgotten; or a history row undone. */
  async memory(botId: string, act: { kind: 'add'; text: string } | { kind: 'edit'; fact: string; text: string } | { kind: 'forget'; fact: string } | { kind: 'undo'; id: string }): Promise<void> {
    this.bot(botId);
    if (act.kind === 'add') await this.call('bots.memory.edit', { botId, text: act.text.trim() });
    else if (act.kind === 'edit') await this.call('bots.memory.edit', { botId, fact: act.fact, text: act.text.trim() });
    else if (act.kind === 'forget') await this.call('bots.memory.forget', { botId, fact: act.fact });
    else await this.call('bots.memory.undo', { botId, id: act.id });
  }

  /** Tidy up now (an agent turn of the bot in Orca), or undo the last one. */
  async tidy(botId: string, act: { kind: 'now' } | { kind: 'undo'; rowId: string }): Promise<void> {
    this.bot(botId);
    if (act.kind === 'now') await this.call('bots.tidyUp.now', { botId });
    else await this.call('bots.tidyUp.undo', { botId, rowId: act.rowId });
  }

  /**
   * Orca's Hand to bot (`handOverWorkspace`): the worktree moves under the bot's home, then the bot is told in its Home
   * Chat; when the bot cannot take it, the worktree moves back.
   */
  async handOver(botId: string, worktreeId: string, goal: string): Promise<string> {
    const bot = this.bot(botId);
    const listed = rec(await this.call('worktree.list', {}));
    const row = (Array.isArray(listed['worktrees']) ? listed['worktrees'].map(rec) : []).find((one) => str(one['id']) === worktreeId);
    if (!row) throw new Error('Orca no longer has that workspace');
    const lineage = rec(row['workspaceLineage']);
    const back: Rec = str(lineage['parentWorkspaceKey']) ? { parentWorktree: `id:${str(lineage['parentWorkspaceKey'])}` } : str(row['parentWorktreeId']) ? { parentWorktree: `id:${str(row['parentWorktreeId'])}` } : { noParent: true };
    await this.call('worktree.set', { worktree: `id:${worktreeId}`, parentWorktree: `id:folder:${bot.folderWorkspaceId}` });
    const name = str(row['displayName']) || str(row['repo']) || 'workspace';
    try {
      const agents = (Array.isArray(row['agents']) ? row['agents'].map(rec) : []).map((one) => str(one['agentType'])).filter(Boolean);
      const answer = await this.call('bots.takeOver', { botId, chat: 'home', takeOver: { workspace: { id: worktreeId, name, ...(str(row['repo']) ? { project: str(row['repo']) } : {}) }, agents, ...(goal.trim() ? { goal: goal.trim().slice(0, 2000) } : {}) } }, 60_000);
      void this.refresh();
      return str(answer['sessionId']);
    } catch (error) {
      await this.call('worktree.set', { worktree: `id:${worktreeId}`, ...back }).catch(() => undefined);
      throw error;
    }
  }

  // ----- groups --------------------------------------------------------------------------------------

  /**
   * An Orca room for these bots, answering as chosen. Orca's create takes no reply mode and makes the first bot answer;
   * another mode or bot is set by updating the room right after (`replyMode`, at the room's revision).
   */
  async createGroup(name: string, botIds: string[], reply: { mode: OrcaReplyMode; botId?: string | null } = { mode: 'bot' }): Promise<OrcaBotGroup> {
    const made = await this.call('bots.groups.create', { name: name.trim().slice(0, 64) || 'Group', botIds });
    let group = groupsOf({ groups: [made['group']] })[0];
    if (!group) throw new Error('Orca made no group');
    const answerer = reply.mode === 'bot' ? (reply.botId && botIds.includes(reply.botId) ? reply.botId : botIds[0]!) : null;
    if (reply.mode !== group.replyMode || (answerer !== null && answerer !== group.replyBot)) {
      const replyMode = reply.mode === 'bot' ? { kind: 'bot', botId: answerer } : { kind: reply.mode };
      const updated = await this.call('bots.groups.update', { groupId: group.id, revision: group.revision, replyMode });
      group = groupsOf({ groups: [updated['group']] })[0] ?? { ...group, replyMode: reply.mode, replyBot: answerer, revision: group.revision + 1 };
    }
    await this.refresh();
    return this.viewNow.groups.find((one) => one.id === group.id) ?? group;
  }

  async room(groupId: string): Promise<ReturnType<typeof groupRoomOf> & { sessions: Array<{ botId: string; sessionId: string }> }> {
    const read = await this.call('bots.groups.read', { groupId });
    const members = Array.isArray(rec(read['group'])['members']) ? (rec(read['group'])['members'] as unknown[]).map(rec) : [];
    return { ...groupRoomOf(read), sessions: members.map((m) => ({ botId: str(m['botId']), sessionId: str(m['sessionId']) })).filter((m) => m.sessionId !== '') };
  }

  async post(groupId: string, text: string): Promise<void> {
    const group = this.viewNow.groups.find((one) => one.id === groupId);
    const words = text.trim();
    if (!words) throw new Error('Write something first');
    const revision = group?.revision ?? num(rec(rec(await this.call('bots.groups.read', { groupId }))['group'])['revision']);
    await this.call('bots.groups.send', { groupId, revision, messageId: randomUUID(), text: words }, 60_000);
  }

  async stopGroup(groupId: string): Promise<void> {
    await this.call('bots.groups.stop', { groupId });
  }

  async removeGroup(groupId: string): Promise<void> {
    await this.call('bots.groups.delete', { groupId });
    await this.refresh();
  }

  /** Whether no read and no notice timer is pending (for tests). */
  idle(): boolean {
    return this.reading === null && this.noticeTimer === null;
  }

  stop(): void {
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
  }
}

const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 1);
