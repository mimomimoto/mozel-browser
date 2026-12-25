// Orca's bots in the right sidebar: one row per bot (face, name, a line on what it does now). The row stands for its
// Home Chat (Orca's single conversation of a bot, `chatSessionId`): a press opens that chat on the stage, and the row is
// lit while it is in front. Its ⚙ (shown on hover or focus) opens its Settings page. Its other chats opened in Mozel
// stand under it by their own names. Groups (Bot teams) and bots sit under their own kind heading. Rows are the
// list's own `.item`s so the keyboard cursor reaches them, keyed `orca-bot:<id>` and `orca-group:<id>`. Row order never
// changes with what the bots do, so a row can be followed by eye.

import { h, icon } from '../lib/dom.ts';
import { countWords } from '../lib/count.ts';
import { botChatOwners, botNow, botsSummary, openChatsOf, replyWords, type BotChatLine, type BotNow, type OrcaBotsView } from '../../shared/orca-bots.ts';
import type { Item } from '../../shared/ipc.ts';
import { botFace, facesOf, groupFace } from '../lib/bot-face.ts';
import type { BotTarget } from './orca-bots.ts';

interface BotShelfInput {
  view: OrcaBotsView;
  /** The tabs of bots' chats (and group members' turns) opened in Mozel, by bot id (or `group:<id>`). */
  chats: Map<string, Item[]>;
  /** One such tab's row, drawn as the list draws a conversation. */
  rowOf: (item: Item) => HTMLElement;
  open: (target: BotTarget) => void;
  /** Opens a bot's Home Chat on the stage. */
  chat: (botId: string) => void;
  /** The tab in front and the tabs a split shows: a bot's row stands for its Home Chat's tab. */
  activeId: string | null;
  inLayout: ReadonlySet<string>;
  /** The bot or group whose page is shown now. */
  showing: BotTarget;
  /** The conversations' own status lines; a bot's chats among them say what the bot does. */
  lines: readonly BotChatLine[];
  part: 'bots' | 'groups';
}

/** The tabs whose thread belongs to an Orca bot or group, by owner. */
export function botChatsOf(view: OrcaBotsView, items: Iterable<Item>): Map<string, Item[]> {
  const owners = botChatOwners(view);
  const out = new Map<string, Item[]>();
  for (const item of items) {
    if (item.kind !== 'agent') continue;
    const owner = owners.get(item.threadId);
    if (!owner) continue;
    const list = out.get(owner) ?? [];
    list.push(item);
    out.set(owner, list);
  }
  return out;
}

function botNows(view: OrcaBotsView, lines: readonly BotChatLine[]): Map<string, BotNow> {
  return new Map(view.bots.map((bot) => [bot.id, botNow(bot, lines)]));
}

/**
 * The summary on Orca's heading: small overlapping faces of the bots at work, then "3 at work · 2 ask"; empty when none
 * is. Drawn into `el` only when it changed.
 */
export function drawBotSummary(el: HTMLElement, view: OrcaBotsView, lines: readonly BotChatLine[]): string {
  const nows = botNows(view, lines);
  const sum = botsSummary(view.bots.filter((bot) => !bot.guest), nows);
  const faces = facesOf(view.bots);
  const sig = JSON.stringify([sum.working, sum.asking, sum.words, sum.working.map((id) => faces.get(id))]);
  if (el.dataset['sig'] !== sig) {
    el.dataset['sig'] = sig;
    const shown = sum.working.slice(0, 4).map((id) => view.bots.find((bot) => bot.id === id)).filter((bot) => bot !== undefined);
    el.replaceChildren(
      ...(shown.length > 0 ? [h('span', { class: 'obt-sum-faces' }, ...shown.map((bot) => botFace(bot, faces, 14)))] : []),
      ...(sum.words ? [h('span', { class: 'obt-sum-words' }, sum.working.length > 0 ? `${sum.working.length} at work` : '', sum.working.length > 0 && sum.asking.length > 0 ? h('span', { class: 'obt-sum-sep' }, ' · ') : null, sum.asking.length > 0 ? h('span', { class: 'obt-sum-ask' }, h('span', { class: 'obt-ask-dot', attrs: { 'aria-hidden': 'true' } }), `${sum.asking.length} ask`) : null)] : []),
    );
    el.hidden = sum.words === '';
  }
  return sum.words;
}

export function botShelf(input: BotShelfInput): HTMLElement[] {
  const { view, chats, rowOf, open, showing, lines, part, chat, activeId, inLayout } = input;
  if (!view.on) return [];
  const rows: HTMLElement[] = [];
  const faces = facesOf(view.bots);
  const isShowing = (kind: 'bot' | 'group', id: string): boolean => showing !== null && showing.kind === kind && 'id' in showing && showing.id === id;
  for (const bot of part === 'bots' ? view.bots : []) {
    if (bot.guest) continue;
    const now = botNow(bot, lines);
    const face = faces.get(bot.id);
    const mine = chats.get(bot.id) ?? [];
    // The Home Chat's tab, which the row stands for (a restarted Home Chat is a new chat, keyed by Orca's id).
    const homeThread = bot.homeSessionId ? `orca-${bot.homeSessionId}` : null;
    const home = homeThread ? (mine.find((item) => item.kind === 'agent' && item.threadId === homeThread) ?? null) : null;
    const classes = ['item', 'obt-bot', 'speaks'];
    if (bot.paused) classes.push('paused');
    if (isShowing('bot', bot.id)) classes.push('showing');
    if (home && home.id === activeId) classes.push('active');
    if (home && inLayout.has(home.id)) classes.push('in-layout');
    // Working (or stopped mid-turn to ask): a thin line in its colour at the row's left edge.
    if (now.state === 'working' || (now.state === 'asks' && now.line.startsWith('Asks'))) classes.push('working');
    if (now.state === 'asks') classes.push('asks');
    if (face) classes.push(`obt-h${face.hue}`);
    // A custom colour is used for the row's working line too.
    const own = face?.colour ?? null;
    const says = now.waits > 0 ? `${bot.name}: ${now.line} · ${now.waits} ${now.waits === 1 ? 'thing waits' : 'things wait'} for you` : now.line ? `${bot.name}: ${now.line}` : bot.name;
    const row = h(
      'div',
      { class: classes.join(' '), title: says, dataset: { id: `orca-bot:${bot.id}`, bot: bot.id, now: now.state, ...(home ? { tab: home.id } : {}) }, attrs: { role: 'button', 'aria-label': `${says}: open its chat` }, on: { click: () => chat(bot.id) } },
      h('span', { class: 'ico obt-ico' }, botFace(bot, faces, 18), bot.upNextNew > 0 ? h('span', { class: 'obt-new-dot', title: `${bot.upNextNew} new in Up next`, attrs: { role: 'img', 'aria-label': `${bot.upNextNew} new in Up next` } }) : null),
      h('span', { class: 'item-words' }, h('span', { class: 'label' }, bot.name), h('span', { class: 'item-line' }, now.line ? h('span', { class: 'item-line-text' }, now.line) : null)),
      // Waiting on the user: its Needs you items plus its chats awaiting an answer (Orca's own item count stays 0 while
      // chats wait on an approval).
      h(
        'span',
        { class: 'trail' },
        now.waits > 0 ? h('span', { class: 'obt-needs count-n', attrs: { 'aria-hidden': 'true' } }, countWords(now.waits)) : null,
        // Its Settings page, shown on hover and focus like a project row's ⚙.
        h('button', { class: 'iconbtn sm obt-gear', type: 'button', title: `Settings of ${bot.name}: its skills, tools, memory, items and schedules`, on: { click: (event) => { event.stopPropagation(); open({ kind: 'bot', id: bot.id }); }, dblclick: (event) => event.stopPropagation() } }, icon('settings', 12)),
      ),
    );
    if (own) row.style.setProperty('--h', own);
    rows.push(row);
    const others = mine.filter((item) => item !== home);
    if (others.length > 0) rows.push(h('div', { class: 'obt-nest', dataset: { of: bot.id } }, ...others.map((item) => chatRow(item, bot.name, openChatsOf(bot), rowOf))));
  }
  for (const group of part === 'groups' ? view.groups : []) {
    const members = group.botIds.map((id) => view.bots.find((bot) => bot.id === id)).filter((bot) => bot !== undefined);
    const classes = ['item', 'obt-bot', 'obt-group-row', 'speaks'];
    if (isShowing('group', group.id)) classes.push('showing');
    const answers = replyWords(group, (id) => view.bots.find((bot) => bot.id === id)?.name ?? null);
    rows.push(
      h(
        'div',
        { class: classes.join(' '), title: group.name, dataset: { id: `orca-group:${group.id}`, group: group.id }, attrs: { role: 'button', 'aria-label': `${group.name}, a room of ${members.length} bots${answers ? `: ${answers}` : ''}` }, on: { click: () => open({ kind: 'group', id: group.id }) } },
        h('span', { class: 'ico obt-ico' }, groupFace(members.map((bot) => faces.get(bot.id)), 18)),
        h('span', { class: 'item-words' }, h('span', { class: 'label' }, group.name), h('span', { class: 'item-line' }, h('span', { class: 'item-line-text' }, answers || members.map((bot) => bot.name).join(', ')))),
        h('span', { class: 'trail' }),
      ),
    );
    const mine = chats.get(`group:${group.id}`) ?? [];
    if (mine.length > 0) rows.push(h('div', { class: 'obt-nest', dataset: { of: `group:${group.id}` } }, ...mine.map((item) => rowOf(item))));
  }
  return [h('div', { class: 'obt-shelf-side', dataset: { host: 'orca', part } }, ...rows)];
}

/** One of a bot's chats under its row (not its Home Chat, which the row is), named by the chat alone. */
function chatRow(item: Item, botName: string, chats: ReadonlyArray<{ threadId: string; title: string; origin: string }>, rowOf: (item: Item) => HTMLElement): HTMLElement {
  const row = rowOf(item);
  const threadId = item.kind === 'agent' ? item.threadId : '';
  const chat = chats.find((one) => one.threadId === threadId);
  const own = chat ? chat.title : null;
  const label = row.querySelector<HTMLElement>('.label');
  if (label) {
    const was = label.textContent ?? '';
    const prefix = `${botName} · `;
    const name = own ?? (was.startsWith(prefix) ? was.slice(prefix.length) : was);
    if (name !== '' && name !== was) label.textContent = name;
  }
  return row;
}
