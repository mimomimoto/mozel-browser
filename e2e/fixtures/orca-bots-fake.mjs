// The stand-in's bots, part of e2e/fixtures/orca-fake.mjs: Orca's bots as its runtime answers a paired client, built
// from Orca's contracts (src/shared/bot-types.ts, rpc-contract/bots-params.ts, bots-items-params.ts,
// automations/automation-params.ts, bots/bot-group.ts and the methods under src/main/runtime/rpc/methods/bots*.ts in its
// source) and from frames recorded against a real Orca 1.4.274 (tests/fixtures/orca/bots/calls.jsonl), never from
// memory. A bot's Home Chat is one of the stand-in's chats, in the bot's home (a folder workspace, as Orca keeps it); its
// first-run setup is a run of the chat; an owner's answer to an item that needs them moves it to In progress and mails the
// bot's chat (a turn), as Orca's item store does (`bot-items-owner.ts`). Every change says `botsChanged` on the client
// events, with the kinds Orca names (`bot-change-scope.ts`).
//
// `control` drives "the bot" and "Orca's own window": an item the bot sets to Needs you, a suggestion it makes, an answer
// given in Orca, a pause in Orca; and reads what Mozel asked for.

import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const KICKOFF = 'Orca: you were just created. Start your first-run setup.';
const SEED_INTRO = 'One line per fact, newest first. Longer notes go in memory/<topic>.md.';
const AGENTS = ['claude', 'codex', 'grok', 'opencode', 'gemini', 'cursor'];
const MODELS = [
  { id: 'claude-opus-5-5', resolvedModel: 'claude-opus-5-5', label: 'Opus 5.5', description: 'Opus 5.5 · Best for everyday, complex tasks', isDefault: true },
  { id: 'claude-sonnet-5-5', resolvedModel: 'claude-sonnet-5-5', label: 'Sonnet 5.5', description: 'Sonnet 5.5 · Efficient for routine tasks', isDefault: false },
  { id: 'claude-haiku-5-5', resolvedModel: 'claude-haiku-5-5', label: 'Haiku 5.5', description: 'Haiku 5.5 · Fastest for quick answers', isDefault: false },
];
const today = () => new Date().toISOString().slice(0, 10);
const folderOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'bot';
// A tool's name as Orca makes it from what was pasted (its `plugin-manifest.ts`, read in Orca 1.4.284's bundle): the
// address's host, or the package of the command, without the words that say nothing; a name its rule refuses is `tool`.
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SAYS_NOTHING = new Set(['mcp', 'server', 'servers', 'api', 'www', 'app', 'com', 'io', 'dev', 'ai']);
const nameWords = (parts) => parts.map((part) => part.toLowerCase().replace(/[^a-z0-9]/g, '')).filter((part) => part && !SAYS_NOTHING.has(part)).join('-').slice(0, 64);
function toolNameOf(source) {
  let name;
  try {
    name = nameWords(new URL(source).hostname.split('.'));
  } catch {
    const words = source.trim().split(/\s+/);
    const first = words.find((word, i) => i > 0 && !word.startsWith('-')) ?? words[0] ?? '';
    const [scope, pkg] = first.startsWith('@') ? first.slice(1).split('/') : [undefined, first];
    name = nameWords((pkg ?? '').replace(/@[^@]*$/, '').split(/[-_.]/)) || nameWords([scope ?? '']);
  }
  return TOOL_NAME.test(name) ? name : 'tool';
}
/** A project's skills as Orca reads them: the first of `.agents/skills` and `.claude/skills` that has any, each `SKILL.md`'s front matter. */
function skillsIn(root) {
  for (const dir of ['.agents', '.claude']) {
    const at = path.join(root, dir, 'skills');
    let names = [];
    try {
      names = readdirSync(at);
    } catch {
      continue;
    }
    const skills = [];
    for (const one of names) {
      let text = '';
      try {
        text = readFileSync(path.join(at, one, 'SKILL.md'), 'utf8');
      } catch {
        continue;
      }
      const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
      const field = (key) => new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(head)?.[1]?.trim() ?? '';
      if (field('name')) skills.push({ name: field('name'), description: field('description') });
    }
    if (skills.length > 0) return { skillsDir: at, skills: skills.sort((a, b) => a.name.localeCompare(b.name)) };
  }
  return null;
}

export function startBots(ctx) {
  const { makeSession, sessions, userSays, pushEvent, wait } = ctx;
  const tools = new Map(); // bot id -> { own: [{ name, url } | { name, command, args }], inherited: [{ name, plugin }], host: boolean }
  const toolsOf = (botId) => {
    if (!tools.has(botId)) tools.set(botId, { own: [], inherited: [], host: false });
    return tools.get(botId);
  };
  // A tool as `bots.tools.list` presents it (`bot-tools-file.ts`): its name, what starts it, whether it is reached over the network.
  const presentTool = (tool) => ({ name: tool.name, detail: 'url' in tool ? tool.url : [tool.command, ...tool.args].join(' '), remote: 'url' in tool, ...(tool.signIn ? { signIn: tool.signIn } : {}) });
  const bots = new Map(); // id -> Orca's bot record
  const homes = new Map(); // id -> { soul, memory, history: [], tidy, suggestions: [], seenAt, itemsSeen }
  const items = new Map(); // uid -> { item, events: [] }
  const automations = new Map(); // id -> automation
  const groups = new Map(); // id -> { group, messages: [] }
  const parents = new Map(); // worktree id -> parent key (a hand-over)
  const groupScripts = new Map(); // bot id -> the script of its next turn in a room (an approval it asks, …)
  const asked = []; // { method, params }: what Mozel asked of the bots
  let nextNumber = 1;
  let chatOpenHeld = null; // a promise `bots.chat.open` waits on while a test holds it
  let nextEvent = 1;
  const notice = (botIds, kinds, extra = {}) => pushEvent({ type: 'botsChanged', ...(botIds ? { botIds } : {}), kinds, ...extra });
  const needsYouCounts = () => {
    const counts = {};
    for (const { item } of items.values()) if (item.status === 'needs_you' && !(item.snoozedUntil && item.snoozedUntil > Date.now())) counts[item.owner.botId] = (counts[item.owner.botId] ?? 0) + 1;
    return { counts, at: Date.now() };
  };
  const itemsChanged = (item) => notice([item.owner.botId], ['items'], { itemUids: { [item.owner.botId]: [item.uid] }, needsYou: needsYouCounts() });
  const need = (botId) => {
    const bot = bots.get(botId);
    if (!bot) throw new Error('bot_not_found');
    return bot;
  };
  const home = (botId) => homes.get(botId);
  const chatOf = (bot) => (bot.chatSessionId ? sessions.get(bot.chatSessionId) : null);
  const event = (record, kind, actor, data) => {
    const one = { id: `e${nextEvent++}`, kind, actor, data, at: Date.now() };
    record.events.push(one);
    record.item.lastEventId = one.id;
    if (actor.kind !== 'owner') record.item.othersLastEventId = one.id;
    record.item.lastActivityAt = one.at;
    record.item.updatedAt = one.at;
    record.item.version += 1;
    return one;
  };
  const openChat = (bot) => {
    let s = chatOf(bot);
    if (!s) {
      s = makeSession(bot.name, { permissionMode: bot.permissionMode ?? 'ask', model: bot.launch?.model ?? 'claude-opus-5-5', workspace: `folder:${bot.folderWorkspaceId}` });
      bot.chatSessionId = s.id;
    }
    return s;
  };
  const memoryLine = (text) => `- ${today()} ${text}`;
  const facts = (botId) => home(botId).memory.split('\n').filter((line) => /^- /.test(line));
  const changeMemory = (botId, by, change) => {
    const row = { id: randomUUID(), at: Date.now(), by, change, undoable: true, chat: null };
    home(botId).history.unshift(row);
    notice([botId], ['settings']);
    return row;
  };
  // A Home Chat begun anew stays in the tree, closed, as Orca's own (`bot-chat-tree-host.ts`: `origin: 'home'`, `closed: true`).
  const wasHome = (bot, s) => s.id === bot.chatSessionId || (home(bot.id)?.formerHomes ?? []).includes(s.id);
  const chatRow = (bot, s) => ({ chatId: s.id, title: wasHome(bot, s) ? 'Home Chat' : s.title, origin: wasHome(bot, s) ? 'home' : 'side', live: s.pending ? 'needs-you' : s.turn ? 'replying' : 'idle', lastActiveAt: s.updatedAt, unread: false, closed: s.closed, preview: s.lastAssistant, tab: true, running: [], runningTotal: 0, finished: [], finishedTotal: 0, failedTotal: 0 });
  const activityOf = (botId) => {
    const own = [...automations.values()].filter((a) => a.bot?.botId === botId);
    const view = (a) => ({ key: a.id, automation: { id: a.id, name: a.name, enabled: a.enabled, nextRunAt: a.nextRunAt, updatedAt: a.updatedAt, dtstart: a.dtstart, rrule: a.rrule, workspaceId: a.workspaceId, bot: { botId }, ...(a.on ? { on: a.on } : {}), ...(a.once ? { once: a.once } : {}) }, failing: false, createdAt: a.createdAt, ...(a.lastRun ? { lastRun: a.lastRun } : {}) });
    const h = home(botId);
    const bot = bots.get(botId);
    return {
      workers: [],
      inProgress: [],
      completed: [],
      automations: own.filter((a) => !a.once).map(view),
      waits: own.filter((a) => a.once).map(view),
      readAt: Date.now(),
      ...(bot?.lookAround?.on !== false || h.suggestions.length > 0 ? { upNext: { state: { running: false, seenAt: h.seenAt, ...(h.lastLookedAt ? { lastLookedAt: h.lastLookedAt } : {}) }, items: h.suggestions } } : {}),
    };
  };
  /** The next whole hour of the rule's (enough for "next …" in the stand-in). */
  const nextRun = (rrule) => {
    const hour = Number(/BYHOUR=(\d+)/.exec(rrule)?.[1] ?? 9);
    const minute = Number(/BYMINUTE=(\d+)/.exec(rrule)?.[1] ?? 0);
    const at = new Date();
    at.setHours(hour, minute, 0, 0);
    if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1);
    return at.getTime();
  };

  const unary = {
    'bots.list': () => ({ bots: [...bots.values()], botsEnabled: true, hideBotCreatedWorkspaces: true, botSidebarView: { sortBy: 'manual', hidePausedBots: false, hideSleepingWorkers: false }, needsYou: needsYouCounts().counts, needsYouAt: Date.now(), waits: {}, webhooks: true, threadReplies: false, connectorStatus: 'signed-out', signInServer: null }),
    'bots.upNext.unseen': () => {
      const unseen = {};
      for (const [id, h] of homes) {
        const count = h.suggestions.filter((one) => one.createdAt > h.seenAt).length;
        if (count > 0) unseen[id] = count;
      }
      return { unseen };
    },
    'bots.agentChoices': () => ({ agents: AGENTS }),
    'agentSession.modelCatalog': () => ({ origin: 'probe', models: MODELS }),
    'bots.create': (params) => {
      asked.push({ method: 'bots.create', params });
      // Made from a bot's card (`fromOffer`, Orca's `createFromOffer`): the proposing bot keeps it among its
      // `acceptedOffers`; a second press finds the bot already made (`existing`).
      const from = params.fromOffer ? bots.get(params.fromOffer.botId) : null;
      if (params.fromOffer && !from) return { error: { code: 'invalid_argument', message: 'The bot that proposed this bot is gone.' } };
      const taken = from?.acceptedOffers?.find((one) => one.offerId === params.fromOffer.offerId);
      if (taken) return bots.has(taken.botId) ? { bot: bots.get(taken.botId), existing: true } : { error: { code: 'invalid_argument', message: 'A bot was already created from that card, then deleted.' } };
      if ([...bots.values()].some((one) => one.name.toLowerCase() === String(params.name).toLowerCase())) return { error: { code: 'invalid_argument', message: 'bot_name_taken' } };
      const id = randomUUID();
      if (from) {
        from.acceptedOffers = [...(from.acceptedOffers ?? []), { offerId: params.fromOffer.offerId, botId: id }];
        notice([from.id], ['bot']);
      }
      const bot = { id, name: params.name, hostId: 'local', agent: params.agent ?? 'claude', ...(params.launch ? { launch: params.launch } : {}), ...(params.permissionMode ? { permissionMode: params.permissionMode } : {}), ...(params.avatarColor ? { avatarColor: params.avatarColor } : {}), avatar: 'mascot:O1', paused: false, notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true }, members: [], slack: null, chatSessionId: null, firstRun: true, linear: null, github: null, createdAt: Date.now(), updatedAt: Date.now(), folder: folderOf(params.name), folderWorkspaceId: randomUUID() };
      bots.set(id, bot);
      homes.set(id, { soul: `# ${bot.name}\n\nDescribe ${bot.name} here: what it is for, how it talks, and what it must never do.\n`, memory: `# Memory\n\n${SEED_INTRO}\n`, history: [], tidy: { last: null, running: false }, suggestions: [], seenAt: 0, lastLookedAt: 0 });
      // Its first-run setup, in its Home Chat (Orca's kickoff).
      const s = openChat(bot);
      void userSays(s, KICKOFF, { by: 'orca' }, { kind: 'answer', text: 'Hello! What should I start with?' }).then(async () => {
        await wait(ctx.delayMs * 4);
        bot.firstRun = undefined;
        notice([id], ['status', 'chats']);
      });
      notice([id], ['bot']);
      return { bot };
    },
    'bots.update': (params) => {
      asked.push({ method: 'bots.update', params });
      const bot = need(params.botId);
      const { lookAround, tidyUp, launch, offerAnswer, ...rest } = params.updates;
      if (offerAnswer) {
        // A card's answer, claimed once (Orca's `withBotOfferAnswer`): a taken action answers it for good.
        const { claim, release, ...answer } = offerAnswer;
        const answers = bot.offerAnswers ?? [];
        const previous = answers.find((one) => one.cardId === answer.cardId);
        if (claim && (previous?.sent || (answer.dismissed && previous?.dismissed))) return { error: { code: 'invalid_argument', message: 'bot_offer_already_answered' } };
        const next = { ...previous, ...answer };
        if (release) delete next[release];
        bot.offerAnswers = [...answers.filter((one) => one.cardId !== answer.cardId), next];
      }
      Object.assign(bot, rest);
      if (lookAround) bot.lookAround = { on: true, every: 'every-4h', weekdaysOnly: true, focus: '', ...(bot.lookAround ?? {}), ...lookAround };
      if (tidyUp) bot.tidyUp = { ...(bot.tidyUp ?? { on: true }), ...tidyUp };
      if (launch !== undefined) {
        if (launch === null) delete bot.launch;
        else bot.launch = launch;
      }
      if (params.updates.permissionMode === null) delete bot.permissionMode;
      bot.updatedAt = Date.now();
      notice([bot.id], ['bot']);
      return { bot };
    },
    // A press on a bot's card, heard by the bot as its owner's answer (`bots.offer.answer`): a message in the chat, a turn.
    'bots.offer.answer': (params) => {
      asked.push({ method: 'bots.offer.answer', params });
      const bot = need(params.botId);
      const s = sessions.get(params.sessionId ?? bot.chatSessionId);
      if (!s) return { sent: false };
      void userSays(s, params.text, { by: 'host' }, { kind: 'answer', text: params.text === 'Dismiss' ? 'Understood, not now.' : 'Importing what you chose.' });
      return { sent: true };
    },
    'bots.delete': (params) => {
      asked.push({ method: 'bots.delete', params });
      const bot = need(params.botId);
      bots.delete(bot.id);
      homes.delete(bot.id);
      for (const [uid, record] of items) if (record.item.owner.botId === bot.id) items.delete(uid);
      for (const [aid, a] of automations) if (a.bot?.botId === bot.id) automations.delete(aid);
      notice([bot.id], ['bot']);
      return { deleted: true };
    },
    'bots.chat.open': async (params) => {
      // (A test may hold Orca's answer, as a Home Chat made on first use takes a moment.)
      if (chatOpenHeld) await chatOpenHeld;
      return { sessionId: openChat(need(params.botId)).id };
    },
    'bots.session.start': (params) => {
      const bot = need(params.botId);
      const s = makeSession('New chat', { permissionMode: bot.permissionMode ?? 'ask', model: bot.launch?.model, workspace: `folder:${bot.folderWorkspaceId}` });
      home(bot.id).chats = [...(home(bot.id).chats ?? []), s.id];
      notice([bot.id], ['chats']);
      return { sessionId: s.id };
    },
    // Orca's New Home Chat (`bot-chat-session.ts`, its `reset`): the Home Chat there was is closed (`closeChat`: it leaves
    // Orca's list of chats) and stays in the chat tree as a closed chat of origin `home`; a new one is the bot's `chatSessionId`.
    'bots.chat.reset': (params) => {
      asked.push({ method: 'bots.chat.reset', params });
      const bot = need(params.botId);
      const old = bot.chatSessionId;
      if (old && sessions.has(old)) {
        ctx.close(old);
        home(bot.id).formerHomes = [...(home(bot.id).formerHomes ?? []), old];
      }
      bot.chatSessionId = null;
      const s = openChat(bot);
      notice([bot.id], ['chats']);
      return { sessionId: s.id };
    },
    // Orca's order (`bot-chat-tree-host.ts`): the open Home Chat, then what needs the owner, what replies, the rest; closed last.
    'bots.chatTree': (params) => {
      const bot = need(params.botId);
      const own = [bot.chatSessionId, ...(home(bot.id).chats ?? []), ...(home(bot.id).formerHomes ?? [])].filter(Boolean).map((id) => sessions.get(id)).filter(Boolean);
      const rank = (row) => (row.origin === 'home' && !row.closed ? 0 : row.closed ? 4 : row.live === 'needs-you' ? 1 : row.live === 'replying' ? 2 : 3);
      return { chats: own.map((s) => chatRow(bot, s)).sort((a, b) => rank(a) - rank(b) || b.lastActiveAt - a.lastActiveAt), workspaceChats: {} };
    },
    // A bot's tools (Orca's `bots-tools.ts`, each a `workspace` method): MCP servers of its own, pasted as an address or a
    // start command; the ones its agent has already (`inherited`); `hostMcpServers` only while Orca's MCP servers are on.
    'bots.tools.list': (params) => {
      const bot = need(params.botId);
      const t = toolsOf(bot.id);
      return { agent: bot.agent, own: t.own.map(presentTool), inherited: structuredClone(t.inherited), ...(ctx.mcpServersOn ? { hostMcpServers: t.host } : {}) };
    },
    'bots.tools.add': (params) => {
      asked.push({ method: 'bots.tools.add', params });
      const bot = need(params.botId);
      const source = String(params.source ?? '').trim();
      if (!source) return { error: { code: 'invalid_argument', message: 'Paste a URL or the command that starts the server' } };
      if (/^[{[]/.test(source)) return { error: { code: 'runtime_error', message: 'Paste a server URL or start command, or enter the configuration in Edit details.' } };
      if (/[\r\n]/.test(source) || /\$[A-Za-z_]/.test(source)) return { error: { code: 'runtime_error', message: 'Use a single start command with balanced quotes, or enter the details manually. Shell expressions are not supported.' } };
      let tool;
      if (/^https?:/i.test(source)) {
        const url = new URL(source);
        if (url.username || url.password) return { error: { code: 'runtime_error', message: 'Use an HTTP or HTTPS URL without embedded credentials.' } };
        tool = { name: params.name ?? toolNameOf(source), url: source };
      } else {
        const [command, ...args] = source.split(/\s+/);
        tool = { name: params.name ?? toolNameOf(source), command, args };
      }
      if (!TOOL_NAME.test(tool.name)) return { error: { code: 'invalid_argument', message: 'A tool name is letters, digits, - and _' } };
      const t = toolsOf(bot.id);
      if (t.own.some((one) => one.name === tool.name)) return { error: { code: 'runtime_error', message: `This bot already has a tool named ${tool.name}.` } };
      t.own.push(tool);
      return { tool: presentTool(tool) };
    },
    'bots.tools.remove': (params) => {
      asked.push({ method: 'bots.tools.remove', params });
      const bot = need(params.botId);
      const t = toolsOf(bot.id);
      if (!t.own.some((one) => one.name === params.name)) return { error: { code: 'runtime_error', message: `This bot has no tool named ${params.name}.` } };
      t.own = t.own.filter((one) => one.name !== params.name);
      return { removed: params.name };
    },
    'bots.tools.setHostMcpServers': (params) => {
      asked.push({ method: 'bots.tools.setHostMcpServers', params });
      const bot = need(params.botId);
      if (!ctx.mcpServersOn) return { error: { code: 'mcp_servers_off', message: 'MCP servers aren’t turned on for this host.' } };
      toolsOf(bot.id).host = params.enabled === true;
      return { hostMcpServers: params.enabled === true };
    },
    // The skills a bot is given (Orca's `bots.skillProjects.scan`): each linked project's, read from its own folder, and the
    // bot's own in its home; which projects are linked is the bot's `skillProjects` (`bots.update`, at most 20).
    'bots.skillProjects.scan': (params) => {
      const projects = (params.repoIds ?? []).map((repoId) => {
        const repo = (ctx.repos ?? []).find((one) => one.id === repoId);
        if (!repo) return { repoId, name: repoId, status: 'missing', skillsDir: null, skills: [] };
        const found = skillsIn(repo.path);
        return { repoId, name: repo.displayName, status: 'local', skillsDir: found?.skillsDir ?? null, skills: found?.skills ?? [] };
      });
      const bot = params.botId ? bots.get(params.botId) : null;
      if (!bot) return { projects };
      const skillsDir = path.join('/tmp/orca-bots-home', bot.folder, '.agents', 'skills');
      return { projects, own: { skillsDir, skills: (home(bot.id).ownSkills ?? []).map((one) => ({ ...one, folder: path.join(skillsDir, one.name), loadedBy: ['claude', 'agents'] })), agentOnly: [] } };
    },
    'bots.activity': (params) => {
      need(params.botId);
      return { activity: activityOf(params.botId) };
    },
    'bots.items.owner.list': (params) => {
      need(params.botId);
      const own = [...items.values()].filter((r) => r.item.owner.botId === params.botId).map((r) => r.item);
      const counts = {};
      for (const item of own) counts[item.status] = (counts[item.status] ?? 0) + 1;
      return { items: structuredClone(own), counts, seenEventId: `e${home(params.botId).itemsSeen ?? 0}` };
    },
    'bots.items.owner.show': (params) => {
      const record = items.get(params.item);
      if (!record) return { error: { code: 'invalid_argument', message: 'item_not_found' } };
      return { item: structuredClone({ ...record.item, ...(record.item.question ? { waitingAsk: record.item.question.eventId } : {}) }), events: structuredClone(record.events) };
    },
    'bots.items.owner.comment': (params) => {
      asked.push({ method: 'bots.items.owner.comment', params });
      const record = items.get(params.item);
      if (!record) return { error: { code: 'invalid_argument', message: 'item_not_found' } };
      const item = record.item;
      if (params.questionId && item.question && params.questionId !== item.question.eventId) return { error: { code: 'invalid_argument', message: 'item_changed' } };
      const said = event(record, 'commented', { kind: 'owner', device: 'mozel' }, { text: params.text });
      if (item.status === 'needs_you' && params.questionId) {
        event(record, 'status', { kind: 'owner', device: 'mozel' }, { from: 'needs_you', to: 'working', cause: 'answer' });
        item.status = 'working';
        item.question = null;
        // The answer is mailed to the item's chat: the bot's turn.
        const bot = bots.get(item.owner.botId);
        const s = bot ? chatOf(bot) : null;
        if (s) void userSays(s, `Your owner answered on #${item.number}: ${params.text}`, { by: 'orca' }, { kind: 'answer', text: `Thanks: ${params.text} it is.` });
      }
      itemsChanged(item);
      return { eventId: said.id };
    },
    'bots.items.owner.status': (params) => {
      asked.push({ method: 'bots.items.owner.status', params });
      const out = [];
      for (const uid of params.items) {
        const record = items.get(uid);
        if (!record) continue;
        const from = record.item.status;
        const one = event(record, 'status', { kind: 'owner', device: 'mozel' }, { from, to: params.status, ...(params.note ? { note: params.note } : {}) });
        record.item.status = params.status;
        if (params.status === 'waiting') record.item.wait = { text: params.note ?? '', at: Date.now() };
        if (params.status === 'done' || params.status === 'canceled') {
          record.item.closedAt = Date.now();
          record.item.closeNote = params.reason ?? null;
          record.item.question = null;
        }
        out.push({ uid, eventId: one.id, woke: true });
        itemsChanged(record.item);
      }
      return { items: out };
    },
    'bots.items.owner.snooze': (params) => {
      asked.push({ method: 'bots.items.owner.snooze', params });
      const out = [];
      for (const { item: uid } of params.items) {
        const record = items.get(uid);
        if (!record) continue;
        record.item.snoozedUntil = params.until;
        const one = event(record, params.until === null ? 'unsnoozed' : 'snoozed', { kind: 'owner', device: 'mozel' }, { until: params.until });
        out.push({ uid, eventId: one.id });
        itemsChanged(record.item);
      }
      return { items: out };
    },
    'bots.items.owner.opened': (params) => {
      const h = home(params.botId);
      h.itemsSeen = nextEvent - 1;
      return { seenEventId: `e${h.itemsSeen}` };
    },
    'bots.upNext.seen': (params) => {
      asked.push({ method: 'bots.upNext.seen', params });
      home(params.botId).seenAt = Date.now();
      notice([params.botId], ['lookAround']);
      return { seen: true };
    },
    'bots.suggestions.start': (params) => {
      const h = home(params.botId);
      const one = h.suggestions.find((s) => s.id === params.suggestionId);
      if (!one) return { error: { code: 'invalid_argument', message: 'suggestion_gone' } };
      h.suggestions = h.suggestions.filter((s) => s !== one);
      notice([params.botId], ['lookAround']);
      return { ask: one.ask };
    },
    'bots.suggestions.dismiss': (params) => {
      const h = home(params.botId);
      h.suggestions = h.suggestions.filter((s) => s.id !== params.suggestionId);
      notice([params.botId], ['lookAround']);
      return { dismissed: true };
    },
    'bots.lookAround.lookNow': (params) => {
      asked.push({ method: 'bots.lookAround.lookNow', params });
      const h = home(params.botId);
      h.lastLookedAt = Date.now();
      h.suggestions.push({ id: randomUUID(), title: 'Read the README again', why: 'It changed today', ask: 'Read README.md and tell me what changed', createdAt: Date.now(), source: 'look' });
      notice([params.botId], ['lookAround']);
      return { started: true };
    },
    'files.read': (params) => {
      const bot = [...bots.values()].find((one) => params.worktree === `id:folder:${one.folderWorkspaceId}`);
      if (!bot) return { error: { code: 'not_found', message: 'File not found' } };
      const h = home(bot.id);
      const content = params.relativePath === 'SOUL.md' ? h.soul : params.relativePath === 'MEMORY.md' ? h.memory : null;
      if (content === null) return { error: { code: 'not_found', message: 'File not found' } };
      return { worktree: `folder:${bot.folderWorkspaceId}`, relativePath: params.relativePath, content, truncated: false, byteLength: Buffer.byteLength(content) };
    },
    'bots.memory.edit': (params) => {
      asked.push({ method: 'bots.memory.edit', params });
      const h = home(need(params.botId).id);
      const line = memoryLine(params.text);
      if (params.fact === undefined) {
        h.memory = h.memory.replace(`${SEED_INTRO}\n`, `${SEED_INTRO}\n${line}\n`);
        changeMemory(params.botId, { kind: 'owner' }, { added: [{ line, after: SEED_INTRO }], removed: [] });
      } else {
        const old = facts(params.botId).find((one) => one.replace(/^- \d{4}-\d{2}-\d{2} /, '') === params.fact);
        if (!old) return { error: { code: 'invalid_argument', message: 'That memory changed meanwhile. Open it again to edit it.' } };
        h.memory = h.memory.replace(old, line);
        changeMemory(params.botId, { kind: 'owner' }, { added: [{ line }], removed: [{ line: old }] });
      }
      return {};
    },
    'bots.memory.forget': (params) => {
      asked.push({ method: 'bots.memory.forget', params });
      const h = home(need(params.botId).id);
      const old = facts(params.botId).find((one) => one.replace(/^- \d{4}-\d{2}-\d{2} /, '') === params.fact);
      if (!old) return { forgot: false };
      h.memory = h.memory.replace(`${old}\n`, '');
      changeMemory(params.botId, { kind: 'owner' }, { added: [], removed: [{ line: old }] });
      return { forgot: true };
    },
    'bots.memory.history': (params) => ({ rows: structuredClone(home(need(params.botId).id).history) }),
    'bots.memory.undo': (params) => {
      asked.push({ method: 'bots.memory.undo', params });
      const h = home(need(params.botId).id);
      const row = h.history.find((one) => one.id === params.id);
      if (!row || !row.undoable) return { undone: false };
      for (const added of row.change.added) h.memory = h.memory.replace(`${added.line}\n`, '');
      for (const removed of row.change.removed) h.memory = h.memory.replace(`${SEED_INTRO}\n`, `${SEED_INTRO}\n${removed.line}\n`);
      row.undoable = false;
      changeMemory(params.botId, { kind: 'undo', of: row.id }, { added: row.change.removed, removed: row.change.added });
      h.history[0].undoable = false;
      return { undone: true };
    },
    'bots.tidyUp.get': (params) => {
      const bot = need(params.botId);
      const h = home(bot.id);
      return { tidyUp: { setting: { on: bot.tidyUp?.on ?? true, every: bot.tidyUp?.every ?? 'night' }, last: h.tidy.last, running: h.tidy.running, turnedOff: null, error: null } };
    },
    'bots.tidyUp.now': async (params) => {
      asked.push({ method: 'bots.tidyUp.now', params });
      const bot = need(params.botId);
      const h = home(bot.id);
      h.tidy.running = true;
      notice([bot.id], ['lookAround']);
      setTimeout(() => {
        // Two repeats merged into one line: the tidy up's one history row.
        const row = changeMemory(bot.id, { kind: 'tidy-up' }, { added: [], removed: [] });
        h.tidy = { running: false, last: { at: Date.now(), rowId: row.id, learned: ['The owner reads Mozel'], replaced: [], filed: [], moved: 0, merged: 1, undone: false } };
        notice([bot.id], ['lookAround']);
      }, ctx.delayMs * 4);
      return { started: true };
    },
    'bots.tidyUp.undo': (params) => {
      asked.push({ method: 'bots.tidyUp.undo', params });
      const h = home(need(params.botId).id);
      if (h.tidy.last?.rowId !== params.rowId) return { error: { code: 'invalid_argument', message: 'tidy_up_stale' } };
      h.tidy.last = { ...h.tidy.last, undone: true };
      notice([params.botId], ['lookAround']);
      return { undone: true };
    },
    'automation.create': (params) => {
      asked.push({ method: 'automation.create', params });
      need(params.bot?.botId);
      const bot = bots.get(params.bot.botId);
      const a = { id: randomUUID(), name: params.name, prompt: params.prompt, agentId: params.agentId, bot: params.bot, workspaceMode: params.workspaceMode, workspaceId: `folder:${bot.folderWorkspaceId}`, timezone: params.timezone ?? 'UTC', rrule: params.rrule, dtstart: params.dtstart, enabled: params.enabled !== false, nextRunAt: nextRun(params.rrule), ...(params.on ? { on: params.on } : {}), createdAt: Date.now(), updatedAt: Date.now() };
      automations.set(a.id, a);
      notice([bot.id], ['automations']);
      return { automation: a };
    },
    'automation.update': (params) => {
      asked.push({ method: 'automation.update', params });
      const a = automations.get(params.id);
      if (!a) return { error: { code: 'invalid_argument', message: 'automation_not_found' } };
      Object.assign(a, params.updates, { updatedAt: Date.now() });
      if (params.updates.rrule) a.nextRunAt = nextRun(a.rrule);
      notice([a.bot.botId], ['automations']);
      return { automation: a };
    },
    'automation.delete': (params) => {
      asked.push({ method: 'automation.delete', params });
      const a = automations.get(params.id);
      if (!a) return { removed: false, id: params.id };
      automations.delete(a.id);
      notice([a.bot.botId], ['automations']);
      return { removed: true, id: a.id };
    },
    'automation.runNow': (params) => {
      asked.push({ method: 'automation.runNow', params });
      const a = automations.get(params.id);
      if (!a) return { error: { code: 'invalid_argument', message: 'automation_not_found' } };
      const bot = bots.get(a.bot.botId);
      const s = a.bot.runsIn === 'chat' ? openChat(bot) : makeSession(a.name, { permissionMode: bot.permissionMode ?? 'ask', workspace: `folder:${bot.folderWorkspaceId}` });
      if (a.bot.runsIn !== 'chat') home(bot.id).chats = [...(home(bot.id).chats ?? []), s.id];
      void userSays(s, a.prompt, { by: 'orca' }, { kind: 'answer', text: `Ran ${a.name}.` });
      a.lastRun = { status: 'dispatched', at: Date.now() };
      notice([bot.id], ['automations', 'chats']);
      return { run: { id: randomUUID(), status: 'dispatched' } };
    },
    'worktree.set': (params) => {
      asked.push({ method: 'worktree.set', params });
      const id = String(params.worktree).replace(/^id:/, '');
      if (params.parentWorktree) parents.set(id, String(params.parentWorktree).replace(/^id:/, ''));
      else parents.delete(id);
      return { worktree: { id } };
    },
    'bots.takeOver': async (params) => {
      asked.push({ method: 'bots.takeOver', params });
      const bot = need(params.botId);
      const s = openChat(bot);
      void userSays(s, `Orca: your owner handed you ${params.takeOver.workspace.name}.`, { by: 'orca' }, { kind: 'answer', text: `I've taken over ${params.takeOver.workspace.name}. ${params.takeOver.goal ? `I will ${params.takeOver.goal}.` : 'What should I do with it?'}` });
      notice([bot.id], ['workers', 'chats']);
      return { sessionId: s.id };
    },
    'bots.groups.list': () => ({ groups: [...groups.values()].map((g) => g.group) }),
    'bots.groups.create': (params) => {
      asked.push({ method: 'bots.groups.create', params });
      const id = randomUUID();
      const members = params.botIds.map((botId) => {
        const bot = need(botId);
        const s = makeSession(bot.name, { id: `bot-group-member-${randomUUID()}`, permissionMode: bot.permissionMode ?? 'ask', workspace: `folder:${id}` });
        return { botId, sessionId: s.id };
      });
      const group = { id, name: params.name, hostId: 'local', revision: 1, folder: `group-${folderOf(params.name)}`, folderWorkspaceId: randomUUID(), members, replyMode: { kind: 'bot', botId: params.botIds[0] }, createdAt: Date.now() };
      groups.set(id, { group, messages: [] });
      notice(null, ['groups'], { groupIds: [id] });
      return { group };
    },
    'bots.groups.read': (params) => {
      const g = groups.get(params.groupId);
      if (!g) return { error: { code: 'invalid_argument', message: 'group_not_found' } };
      return { group: g.group, messages: g.messages, hasEarlier: false };
    },
    'bots.groups.send': (params) => {
      asked.push({ method: 'bots.groups.send', params });
      const g = groups.get(params.groupId);
      if (!g) return { error: { code: 'invalid_argument', message: 'group_not_found' } };
      if (params.revision !== g.group.revision) return { error: { code: 'invalid_argument', message: 'group_changed' } };
      // Who it reaches (Orca's `botGroupAudience`): the members named with @, else the room's reply mode.
      const named = g.group.members.filter((m) => {
        const name = bots.get(m.botId)?.name ?? '';
        return name !== '' && params.text.toLowerCase().includes(`@${name.toLowerCase()}`);
      });
      const mode = g.group.replyMode ?? { kind: 'all' };
      const reached = named.length > 0 ? named : mode.kind === 'all' ? g.group.members : mode.kind === 'bot' ? g.group.members.filter((m) => m.botId === mode.botId) : [];
      const turns = reached.map((m) => ({ operationId: `${Date.now()}-${randomUUID().replace(/-/g, '')}`, botId: m.botId, botName: bots.get(m.botId)?.name ?? '', avatar: 'mascot:O1', agent: 'claude', sessionId: m.sessionId }));
      const message = { id: randomUUID(), groupId: g.group.id, author: { kind: 'owner' }, text: params.text, createdAt: Date.now(), turns, sequence: g.messages.length + 1 };
      g.messages.push(message);
      for (const turn of turns) {
        const s = sessions.get(turn.sessionId);
        if (!s) continue;
        const name = bots.get(turn.botId)?.name ?? 'A bot';
        const script = groupScripts.get(turn.botId) ?? { kind: 'answer', text: `${name} answered “${params.text}”` };
        groupScripts.delete(turn.botId);
        void userSays(s, params.text, { by: 'orca' }, script).then(async () => {
          // Its reply is saved on the post once its turn began and ended (and nothing waits behind it).
          for (let tries = 0; tries < 500 && !s.turn; tries += 1) await wait(10);
          for (let tries = 0; tries < 4000; tries += 1) {
            await wait(20);
            if (!s.turn && !s.pending && s.queued.length === 0) break;
          }
          turn.reply = s.lastAssistant || null;
          notice([turn.botId], ['groups'], { groupIds: [g.group.id] });
        });
      }
      notice(g.group.members.map((m) => m.botId), ['groups'], { groupIds: [g.group.id] });
      return { message };
    },
    'bots.groups.update': (params) => {
      asked.push({ method: 'bots.groups.update', params });
      const g = groups.get(params.groupId);
      if (!g) return { error: { code: 'invalid_argument', message: 'group_not_found' } };
      if (params.revision !== g.group.revision) return { error: { code: 'invalid_argument', message: 'group_changed' } };
      if (params.name) g.group.name = params.name;
      if (params.replyMode) g.group.replyMode = params.replyMode;
      g.group.revision += 1;
      notice(null, ['groups'], { groupIds: [g.group.id] });
      return { group: g.group };
    },
    'bots.groups.stop': (params) => ({ stopped: groups.has(params.groupId) }),
    'bots.groups.delete': (params) => {
      asked.push({ method: 'bots.groups.delete', params });
      groups.delete(params.groupId);
      notice(null, ['groups'], { groupIds: [params.groupId] });
      return { deleted: true };
    },
  };

  const control = {
    asked: () => asked.slice(),
    list: () => [...bots.values()].map((bot) => structuredClone(bot)),
    bot: (name) => structuredClone([...bots.values()].find((one) => one.name === name) ?? null),
    /** A bot made in Orca's own window (its New bot, Ask first; Look around as Orca leaves it, on): its id. */
    make(name, { model } = {}) {
      const made = unary['bots.create']({ name, agent: 'claude', ...(model ? { launch: { model } } : {}), permissionMode: 'ask' });
      asked.pop();
      return made.bot.id;
    },
    /** The bot sets an item to Needs you, asking with quick replies (its `orca bot item add`, then `item set --status needs-you --ask … --option …`). */
    asks(botId, { title, question, replies, context = '' }) {
      const bot = need(botId);
      const uid = randomUUID();
      const record = { item: { uid, number: nextNumber++, owner: { botId, name: bot.name }, title, description: null, doneMeans: null, status: 'planned', chat: { id: bot.chatSessionId, kind: 'home', title: 'Home' }, madeBy: null, question: null, closeNote: null, wait: null, links: [], version: 0, lastEventId: 'e0', othersLastEventId: 'e0', snoozedUntil: null, lastActivityAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now(), closedAt: null }, events: [] };
      items.set(uid, record);
      const actor = { kind: 'bot', botId, chatId: bot.chatSessionId };
      event(record, 'made', actor, { title, status: 'planned' });
      const text = [context, question, ...replies.map((label) => `   - ${label}`)].filter(Boolean).join('\n');
      const asked = event(record, 'commented', actor, { text, ask: { ...(context ? { context } : {}), questions: [{ prompt: question, options: replies.map((label) => ({ label })) }] } });
      event(record, 'status', actor, { from: 'planned', to: 'needs_you' });
      record.item.status = 'needs_you';
      record.item.question = { eventId: asked.id, text, gist: context || question, decisions: [{ question, replies: replies.map((label) => ({ label, recommended: false })) }] };
      itemsChanged(record.item);
      return uid;
    },
    /** The bot offers a next step for Up next (a look's `orca bot suggest`). */
    suggests(botId, { title, why = '', ask }) {
      const h = home(need(botId).id);
      h.suggestions.push({ id: randomUUID(), title, why, ask, createdAt: Date.now(), source: 'look' });
      notice([botId], ['lookAround']);
    },
    /** Pressed in Orca's own window: Pause (or Resume), a rename. */
    editedInOrca(botId, updates) {
      Object.assign(need(botId), updates, { updatedAt: Date.now() });
      notice([botId], ['bot']);
    },
    item: (uid) => structuredClone(items.get(uid)?.item ?? null),
    /** An item closed in Orca's own window (Done): it does not need the user now. */
    doneInOrca(uid) {
      const record = items.get(uid);
      if (!record) return;
      const from = record.item.status;
      event(record, 'status', { kind: 'owner' }, { from, to: 'done' });
      record.item.status = 'done';
      record.item.question = null;
      record.item.closedAt = Date.now();
      itemsChanged(record.item);
    },
    itemsOf: (botId) => [...items.values()].filter((r) => r.item.owner.botId === botId).map((r) => structuredClone(r.item)),
    memory: (botId) => home(botId)?.memory ?? null,
    automations: () => [...automations.values()].map((a) => structuredClone(a)),
    upNext: (botId) => structuredClone({ suggestions: home(botId)?.suggestions ?? [], seenAt: home(botId)?.seenAt ?? 0 }),
    parentOf: (worktreeId) => parents.get(worktreeId) ?? null,
    groups: () => [...groups.values()].map((g) => structuredClone(g)),
    /** The bot's next turn in a room runs this script (an approval it asks: `{ kind: 'approval', file }`). */
    nextInRoom(botId, script) {
      groupScripts.set(botId, script);
    },
    homeOf: (botId) => bots.get(botId)?.chatSessionId ?? null,
    /** Create bot pressed on a bot's card in Orca's own window (`bots.create` with `fromOffer`): the made bot's id. */
    createdInOrca(name, fromOffer) {
      const made = unary['bots.create']({ name, agent: 'claude', fromOffer });
      asked.pop();
      return made.bot?.id ?? null;
    },
    /** Orca answers `bots.chat.open` late from now on; the function returned lets it answer. */
    holdChatOpen() {
      let release = () => undefined;
      chatOpenHeld = new Promise((resolve) => (release = () => {
        chatOpenHeld = null;
        resolve();
      }));
      return release;
    },
    /** The Home Chats a bot had before New Home Chat (closed in Orca, still in its chat tree). */
    formerHomes: (botId) => [...(home(botId)?.formerHomes ?? [])],
    /** A bot's own tools as Orca keeps them. */
    tools: (botId) => structuredClone(toolsOf(botId)),
    /** The tools its agent has already (its own MCP servers and plugins), as Orca lists them for it. */
    agentHasTools(botId, inherited) {
      toolsOf(botId).inherited = inherited;
    },
    /** Skills the bot wrote into its own home (Orca reads them as its own). */
    ownSkills(botId, skills) {
      home(botId).ownSkills = skills;
    },
    homeFolder: (botId) => path.join('/tmp/orca-bots-home', bots.get(botId)?.folder ?? ''),
  };
  return { unary, control };
}
