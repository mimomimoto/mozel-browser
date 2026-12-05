// Orca's bots over the stage, as Settings and the dashboard cover it: a bot's Settings page, a group's room, and the
// sheets for a new bot or group. A bot's row in the sidebar opens its Home Chat; its ⚙ opens this page, which follows a
// project's Settings page (components/project.ts `drawSettings`) in look and order: its head, then sections of rows
// (`.pjs-*`: a label, the control, one line of what it does), with what needs attention first. Every word and state is
// Orca's, read when the page is shown and again whenever Orca reports a change (`orca-bots:changed`); every press is
// one of Orca's own verbs (main/orca/bots.ts). Its own parts are named `obt-*`; the rows and sections deliberately
// reuse the project Settings page's (`pjs-*`) and the skills panel's (`pj-row`, `skm-*`).

import { api } from '../lib/api.ts';
import { h, icon, shortenPath } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { closeColourChooser, colourChooserOpen, customTile, openColourChooser } from './bot-colour.ts';
import { botFaces, freeHue, isOpenItem, isSnoozed, ORCA_BOT_ACCESS, ORCA_BOT_ACCESS_WORDS, ORCA_ITEM_WORDS, ORCA_LOOK_AROUND_WORDS, ORCA_TIDY_WORDS, replyWords, TEAM_HEX, type BotFace, type OrcaBot, type OrcaBotAccess, type OrcaBotTool, type OrcaSkill, type OrcaBotGroup, type OrcaBotPage, type OrcaBotsView, type OrcaItem, type OrcaItemEvent, type OrcaItemStatus, type OrcaLookAroundEvery, type OrcaReplyMode, type OrcaSchedule } from '../../shared/orca-bots.ts';
import { agentWords, modelWords } from '../../shared/host-words.ts';
import { providerMark } from '../lib/provider-mark.ts';
import { seaGround } from '../lib/sea-ground.ts';
import '../styles/start-field.css';
import type { InvokeRequest, InvokeResponse } from '../../shared/ipc.ts';

/** What the page shows: a bot (optionally at a shelf: `at` is its Memory, from its chat's head), a group, or a sheet. */
export type BotTarget = { kind: 'bot'; id: string; at?: 'memory' } | { kind: 'group'; id: string } | { kind: 'new-bot' | 'new-group' } | null;

export interface OrcaBotsPageActions {
  report: (error: unknown) => void;
  /** Closes the page (a chat opened from it is on the stage). */
  close: () => void;
  open: (target: BotTarget) => void;
  /** The home folder, to shorten paths (`~/…`). */
  home?: () => string | undefined;
}

let facesMemo: { bots: readonly OrcaBot[]; faces: Map<string, BotFace> } | null = null;
/** Every bot's face (shared/orca-bots.ts `botFaces`), computed once per list of bots from main. */
export function facesOf(bots: readonly OrcaBot[]): Map<string, BotFace> {
  if (facesMemo?.bots !== bots) facesMemo = { bots, faces: botFaces(bots) };
  return facesMemo.faces;
}

/**
 * A drawn face: a rounded square in one of Mozel's four team hues with the letters that tell the bot apart. Orca's
 * mascot pictures are not bundled: the same face stands for a bot everywhere Mozel shows it (the sidebar, its chat's
 * head, its page, a room, the pickers).
 */
export function tileFace(face: Pick<BotFace, 'hue' | 'letters'> & { colour?: string | null }, size: number): HTMLElement {
  // A custom colour: drawn as it is, with letters in an ink that reads on it.
  if (face.colour) return customTile(face.colour, face.letters, size);
  const scale = face.letters.length > 1 ? 0.42 : 0.5;
  return h('span', { class: `obt-face tile obt-h${face.hue}`, style: { width: `${size}px`, height: `${size}px`, fontSize: `${Math.max(8, Math.round(size * scale))}px`, borderRadius: `${Math.max(4, Math.round(size * 0.28))}px` }, dataset: { letters: face.letters }, attrs: { 'aria-hidden': 'true' } }, face.letters);
}

/** A bot's face: the emoji Orca keeps for it, else its tile (its hue and letters from `faces`). */
export function botFace(bot: Pick<OrcaBot, 'id' | 'name' | 'avatar'>, faces: ReadonlyMap<string, BotFace>, size: number): HTMLElement {
  if (bot.avatar.kind === 'emoji') return h('span', { class: 'obt-face emoji', style: { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.72)}px` }, attrs: { 'aria-hidden': 'true' } }, bot.avatar.text);
  return tileFace(faces.get(bot.id) ?? { hue: 0, letters: (bot.name.trim()[0] ?? '?').toUpperCase(), colour: null }, size);
}

/**
 * A group's face: a round table with its first three members' colours as dots (round, where a bot is square): each
 * member's team hue, or its custom colour.
 */
export function groupFace(faces: ReadonlyArray<Pick<BotFace, 'hue' | 'colour'> | undefined>, size: number): HTMLElement {
  return h(
    'span',
    { class: 'obt-table', style: { width: `${size}px`, height: `${size}px` }, attrs: { 'aria-hidden': 'true' } },
    ...faces.slice(0, 3).map((face) => {
      const dot = h('i', { class: `obt-h${face?.hue ?? 0}` });
      if (face?.colour) dot.style.setProperty('--h', face.colour);
      return dot;
    }),
  );
}

/** What a bot runs on, as the sidebar writes it: "Claude · Haiku 5.5". */
export function botRunsOn(bot: Pick<OrcaBot, 'agent' | 'model'>): string {
  const agent = agentWords(bot.agent === 'claude' ? 'claudeAgent' : bot.agent);
  return bot.model ? `${agent} · ${modelWords(bot.model)}` : agent;
}

const DAY = 86_400_000;
function ago(at: number, now = Date.now()): string {
  if (!at) return '';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86_400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}
function when(at: number | null): string {
  if (!at) return '';
  const date = new Date(at);
  const today = new Date();
  const same = date.toDateString() === today.toDateString();
  const tomorrow = new Date(today.getTime() + DAY).toDateString() === date.toDateString();
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return same ? `today ${time}` : tomorrow ? `tomorrow ${time}` : `${date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ${time}`;
}
/** Later today (three hours), tomorrow at 9, next Monday at 9: Orca's snooze choices. */
function snoozeTimes(now = new Date()): Array<{ label: string; until: number }> {
  const at9 = (days: number): number => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 9, 0, 0, 0);
    return d.getTime();
  };
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  return [
    { label: 'Later Today', until: now.getTime() + 3 * 3_600_000 },
    { label: 'Tomorrow', until: at9(1) },
    { label: 'Next Week', until: at9(toMonday) },
  ];
}

/** Whether a bot's page shows something new since it was last viewed in Orca: a suggestion, or a newer item event. */
function unseenOn(page: OrcaBotPage): boolean {
  const seen = Number(page.items.seenEventId.replace(/^e/, '')) || 0;
  const newest = Math.max(0, ...page.items.items.map((item) => Number(item.othersLastEventId.replace(/^e/, '')) || 0));
  return (page.activity.upNext?.suggestions.some((one) => one.fresh) ?? false) || newest > seen;
}

const SHELF_ORDER = ['working', 'waiting', 'planned'] as const satisfies readonly OrcaItemStatus[];
const STATUS_ACTS: Array<{ status: OrcaItemStatus; label: string }> = [
  { status: 'done', label: 'Done' },
  { status: 'working', label: 'In Progress' },
  { status: 'waiting', label: 'Waiting…' },
  { status: 'planned', label: 'Planned' },
  { status: 'canceled', label: 'Cancel…' },
];

export class OrcaBotsPage {
  private readonly el: HTMLElement;
  private readonly actions: OrcaBotsPageActions;
  private target: BotTarget = null;
  private view: OrcaBotsView | null = null;
  private page: OrcaBotPage | null = null;
  /** The item expanded in place, and its events as last read. */
  private openItem: string | null = null;
  private events = new Map<string, OrcaItemEvent[]>();
  private closedOpen = false;
  private addingSchedule = false;
  private reading = 0;
  /**
   * The fact being reworded in place, and the draft so far. Kept by the page so that a redraw from an Orca notice (any
   * change to the bot) rebuilds the field with the draft and focus in it; otherwise Return would have nothing to commit.
   */
  private editingFact: { botId: string; fact: string; draft: string } | null = null;
  private room: InvokeResponse<'orca-bots:group'> | null = null;
  private choices: { agents: string[]; models: Array<{ id: string; label: string }> } | null = null;
  private roomTimer: ReturnType<typeof setTimeout> | null = null;
  private runTimer: ReturnType<typeof setTimeout> | null = null;
  /** The shelf to scroll to once the page is read (Memory, pressed in a bot's chat head). */
  private toShelf: string | null = null;
  /** The New bot and New group choices while the sheet is open (kept across redraws from Orca's notices). */
  private sheet: { hue: number | null; colour: string | null; agent: string | null; model: string | null; access: OrcaBotAccess | null; picked: Set<string>; mode: OrcaReplyMode; replyBot: string | null } = { hue: null, colour: null, agent: null, model: null, access: null, picked: new Set(), mode: 'all', replyBot: null };

  constructor(el: HTMLElement, actions: OrcaBotsPageActions) {
    this.el = el;
    this.el.classList.add('obt');
    this.actions = actions;
    // The desk's sea (lib/sea-ground.ts): every bot screen uses the Agent desk's ground and column. The horizon stays below
    // the words that stand on the water (`.obt-on-sea`: the head, the field, the quiet row and its hint); what follows (a
    // bot's shelves, a room's thread) lies on the field's paper, over the water.
    const onSea = (): HTMLElement[] => [...this.el.querySelectorAll<HTMLElement>('.obt-on-sea')].filter((one) => one.getClientRects().length > 0);
    seaGround(
      this.el,
      () => {
        const top = this.el.getBoundingClientRect().top - this.el.scrollTop;
        let bottom = 0;
        for (const one of onSea()) bottom = Math.max(bottom, one.getBoundingClientRect().bottom - top);
        return bottom;
      },
      () => {
        // The same numbers as the desk (components/tasks.ts) and the new chat: horizon at 80 %, planet at 7 % of the pane.
        const pane = this.el.getBoundingClientRect();
        const horizon = 0.8;
        const radius = 0.07;
        const shown = onSea();
        if (pane.width < 40 || pane.height < 40 || shown.length === 0) return { horizon, radius };
        const box = shown.map((one) => one.getBoundingClientRect());
        const x = (v: number): number => (v - pane.left) / pane.width;
        const y = (v: number): number => (v - pane.top + this.el.scrollTop) / pane.height;
        return { horizon, radius, calm: [[x(Math.min(...box.map((one) => one.left))) - 0.03, y(Math.min(...box.map((one) => one.top))) - 0.07, x(Math.max(...box.map((one) => one.right))) + 0.03, y(Math.max(...box.map((one) => one.bottom))) + 0.12]] };
      },
    );
  }

  /** The bots as main last reported them (a head's name, the sheets' lists). */
  setView(view: OrcaBotsView): void {
    const was = this.view;
    this.view = view;
    if (this.target?.kind === 'bot' && this.page) {
      const bot = view.bots.find((one) => one.id === (this.target as { id: string }).id);
      if (!bot && was?.bots.some((one) => one.id === (this.target as { id: string }).id)) {
        this.page = null;
        this.render();
      }
    }
    if (this.target?.kind === 'new-group') this.render();
  }

  /** Shows this bot, group or sheet (read again when it changes). */
  show(target: BotTarget): void {
    const same = JSON.stringify(target) === JSON.stringify(this.target);
    this.target = target;
    this.toShelf = target?.kind === 'bot' && target.at === 'memory' ? 'Memory' : null;
    if (!same) {
      this.page = null;
      this.room = null;
      if (target?.kind === 'new-bot' || target?.kind === 'new-group') this.sheet = { hue: null, colour: null, agent: null, model: null, access: null, picked: new Set(), mode: 'all', replyBot: null };
      closeColourChooser();
      this.editingFact = null;
      this.openItem = null;
      this.addingSchedule = false;
      this.closedOpen = false;
      this.render();
    }
    void this.read();
  }

  /** Orca reported a bot change: the page reads again when it shows that bot. */
  changed(botId: string | null): void {
    if (!this.target) return;
    if (this.target.kind === 'bot' && botId !== null && botId !== this.target.id) return;
    void this.read();
  }

  focus(): void {
    requestAnimationFrame(() => this.el.querySelector<HTMLElement>('.obt-field, .obt-input')?.focus({ preventScroll: true }));
  }

  private async read(): Promise<void> {
    const target = this.target;
    const mine = ++this.reading;
    try {
      if (target?.kind === 'bot') {
        const page = await api.invoke('orca-bots:page', { botId: target.id });
        if (mine !== this.reading) return;
        this.page = page;
        if (this.openItem) await this.readItem(this.openItem, false);
        if (mine !== this.reading) return;
        this.render();
        if (this.toShelf && page) {
          const shelf = this.el.querySelector<HTMLElement>(`.obt-shelf[data-shelf="${this.toShelf}"]`);
          this.toShelf = null;
          if (shelf) this.el.scrollTop = Math.max(0, shelf.offsetTop - 24);
        }
        // Shown with something new (a suggestion, an item event since the last look): mark it seen, in Orca too (Orca keeps
        // the marks for every client). Only then, so that Orca's notice of the mark does not trigger another read and mark.
        if (page && !this.el.hidden && unseenOn(page)) void api.invoke('orca-bots:seen', { botId: target.id }).catch(() => undefined);
        // While a tidy-up or a look runs in Orca, the page reads again every 2 s (its end is not left to a notice alone).
        if (page && (page.tidyUp.running || page.activity.upNext?.running)) {
          if (this.runTimer) clearTimeout(this.runTimer);
          this.runTimer = setTimeout(() => {
            this.runTimer = null;
            if (this.target?.kind === 'bot' && !this.el.hidden) void this.read();
          }, 2_000);
        }
      } else if (target?.kind === 'group') {
        const room = await api.invoke('orca-bots:group', { groupId: target.id });
        if (mine !== this.reading) return;
        this.room = room;
        this.render();
        // Each member answers in its own chat, which Orca's room does not carry: while one of them works on the newest
        // message (or has not answered it yet), the room is read again shortly, for five minutes at most.
        const newest = room.messages.at(-1);
        if (newest && Date.now() - newest.at < 300_000 && (newest.turns.some((turn) => turn.reply === undefined && !turn.error) || room.sessions.some((one) => one.working))) {
          if (this.roomTimer) clearTimeout(this.roomTimer);
          this.roomTimer = setTimeout(() => {
            this.roomTimer = null;
            if (this.target?.kind === 'group' && !this.el.hidden) void this.read();
          }, 1_200);
        }
      } else if (target?.kind === 'new-bot') {
        if (!this.choices) this.choices = await api.invoke('orca-bots:choices', { agent: this.sheet.agent ?? this.lastBot()?.agent ?? 'claude' });
        if (mine !== this.reading) return;
        this.render();
      }
    } catch (error) {
      if (mine === this.reading) this.actions.report(error);
    }
  }

  private async readItem(uid: string, draw = true): Promise<void> {
    const got = await api.invoke('orca-bots:item', { uid });
    this.events.set(uid, got.events);
    if (draw) this.render();
  }

  /** A press: Orca's verb, then the page reads again (Orca's notice also brings it); a refusal shows Orca's words. */
  private act(run: () => Promise<unknown>): void {
    void run()
      .then(() => this.read())
      .catch(this.actions.report);
  }

  // ----- drawing ---------------------------------------------------------------------------------------

  private render(): void {
    const keep = this.el.scrollTop;
    const focused = document.activeElement instanceof HTMLElement && this.el.contains(document.activeElement) ? document.activeElement.dataset['keep'] : undefined;
    // Typed text survives a redraw (Orca's notices redraw the page during typing).
    const typed = new Map<string, string>();
    for (const field of this.el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[data-keep], textarea[data-keep]')) if (field.value !== '') typed.set(field.dataset['keep']!, field.value);
    const body = this.target?.kind === 'bot' ? this.botBody() : this.target?.kind === 'group' ? this.groupBody() : this.target?.kind === 'new-bot' ? this.newBotBody() : this.target?.kind === 'new-group' ? this.newGroupBody() : h('div', { class: 'obt-body' });
    // The page's kind (a bot's Settings stands on the stage's glass like a project's; the sheets and rooms on the sea).
    this.el.dataset['view'] = this.target?.kind ?? '';
    this.el.replaceChildren(body);
    for (const [key, value] of typed) {
      const field = this.el.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-keep="${CSS.escape(key)}"]`);
      if (field && field.value === '') field.value = value;
    }
    this.el.scrollTop = keep;
    if (focused) this.el.querySelector<HTMLElement>(`[data-keep="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  /** A section as a project's Settings page draws one: its head, one line of what it holds, then its rows. */
  private shelf(name: string, count: number | null, sub: string, ...rows: Array<Node | null>): HTMLElement {
    return h('section', { class: 'pjs-section obt-shelf', dataset: { shelf: name } }, h('div', { class: 'pjs-section-head' }, h('h2', { class: 'obt-shelf-head' }, name, count !== null ? h('span', { class: 'n' }, String(count)) : null), sub ? h('p', { class: 'pjs-sub' }, sub) : null), ...rows);
  }

  /**
   * A bot's Settings page: its head, then what needs attention, its setup (this bot, its skills, its tools, its memory,
   * what it looks for), its work (items, chats, schedules), how it notifies, and the rest; every section in a project
   * Settings page's rows. Its chat is its row in the sidebar, and the back link here.
   */
  private botBody(): HTMLElement {
    const page = this.page;
    const bot = page?.bot ?? this.view?.bots.find((one) => this.target?.kind === 'bot' && one.id === this.target.id) ?? null;
    if (!bot) return h('div', { class: 'obt-body' }, h('p', { class: 'obt-gone' }, this.view?.on === false ? 'Orca is not connected: open Orca, and Mozel connects by itself' : 'Reading the bot from Orca…'));
    const out = h('div', { class: 'obt-body obt-settings' }, this.head(bot));
    if (!page) {
      out.append(h('p', { class: 'obt-note' }, 'Reading the rest from Orca…'));
      return out;
    }
    const needs = page.items.items.filter((item) => item.status === 'needs_you' && !isSnoozed(item, Date.now()));
    out.append(
      h(
        'div',
        { class: 'pjs obt-sections', attrs: { 'aria-label': `Settings of ${bot.name}` } },
        page.missing.length > 0 ? h('p', { class: 'obt-note' }, `Not read: ${page.missing.join(' · ')}`) : null,
        needs.length > 0 ? this.shelf('Needs you', needs.length, 'What it asked you and waits on: answer here, or in its chat.', this.itemRows(needs)) : null,
        this.settingsShelf(bot, page),
        this.skillsShelf(bot, page),
        this.toolsShelf(bot, page),
        this.memoryShelf(bot, page),
        this.upNext(bot, page),
        this.itemsShelf(page),
        this.chatsShelf(bot, page),
        this.schedulesShelf(bot, page),
        this.notifyShelf(bot),
        this.handOverShelf(bot, page),
        this.connections(bot),
        h('div', { class: 'obt-foot' }, h('button', { class: 'btn ghost obt-delete', type: 'button', on: { click: () => this.act(async () => { if (await api.invoke('orca-bots:delete', { botId: bot.id })) this.actions.close(); }) } }, icon('trash', 13), 'Delete Bot…')),
      ),
    );
    return out;
  }

  /**
   * The head, as on a project's Settings page: the way back (here to the bot's Home Chat, with its face and name), the
   * page's name, and where it runs (its handle, its agent and model with the provider's mark, and its permissions).
   */
  private head(bot: OrcaBot): HTMLElement {
    const runs = botRunsOn(bot);
    const rest = [runs, bot.access ? ORCA_BOT_ACCESS_WORDS[bot.access] : null].filter(Boolean).join(' · ');
    return h(
      'header',
      { class: 'pj-head obt-head obt-settings-head' },
      h('button', { class: 'pj-back obt-open-chat', type: 'button', title: `${bot.name}’s Home Chat`, on: { click: () => this.openChat(bot.id, 'home') } }, icon('back', 13), botFace(bot, facesOf(this.view?.bots ?? []), 16), h('span', { class: 'obt-back-name' }, bot.name)),
      h(
        'div',
        { class: 'obt-title-row' },
        h('h1', { class: 'pj-title obt-title' }, 'Settings', bot.paused ? h('span', { class: 'obt-tag' }, 'Paused') : null),
        h('button', { class: 'btn sm obt-in-orca', type: 'button', title: `Open ${bot.name} in Orca’s own window`, on: { click: () => this.act(() => api.invoke('orca-bots:open-orca')) } }, icon('external', 12), 'Open in Orca'),
      ),
      h('p', { class: 'pj-where obt-where' }, `@Orca ${bot.folder}`, rest !== '' ? ' · ' : '', runs !== '' ? providerMark(bot.agent, 13) : null, rest),
    );
  }

  private openChat(botId: string, which: 'home' | 'new' | 'reset' | 'session', sessionId?: string, draft?: string): void {
    void api
      .invoke('orca-bots:chat', { botId, which, ...(sessionId ? { sessionId } : {}), ...(draft ? { draft } : {}) })
      .then(() => this.actions.close())
      .catch(this.actions.report);
  }

  // ----- items -----

  private itemRows(items: OrcaItem[]): HTMLElement {
    const list = h('ul', { class: 'obt-rows' });
    for (const item of items) {
      const open = this.openItem === item.uid;
      const line = item.status === 'needs_you' ? (item.question?.gist ?? '') : item.status === 'waiting' ? item.wait : item.status === 'done' || item.status === 'canceled' ? item.closeNote : item.chat.title;
      const snoozed = isSnoozed(item, Date.now());
      const row = h(
        'button',
        { class: `obt-row obt-item-row${open ? ' open' : ''}`, type: 'button', dataset: { uid: item.uid, status: item.status }, attrs: { 'aria-expanded': String(open) }, on: { click: () => this.toggleItem(item.uid) } },
        h('span', { class: `obt-state s-${item.status}`, title: ORCA_ITEM_WORDS[item.status], attrs: { role: 'img', 'aria-label': ORCA_ITEM_WORDS[item.status] } }),
        h('span', { class: 'obt-row-words' }, h('span', { class: 'obt-row-title' }, h('span', { class: 'obt-num' }, `#${item.number}`), item.title), line ? h('span', { class: 'obt-row-line' }, line) : null),
        h('span', { class: 'obt-row-time' }, snoozed ? `Snoozed until ${when(item.snoozedUntil)}` : ago(item.lastActivityAt)),
      );
      list.append(h('li', {}, row, open ? this.itemOpen(item) : null));
    }
    return list;
  }

  private toggleItem(uid: string): void {
    this.openItem = this.openItem === uid ? null : uid;
    this.render();
    if (this.openItem) void this.readItem(uid).catch(this.actions.report);
  }

  /** An item open in place: its words, the bot's question with its quick replies, an answer, and the item's verbs. */
  private itemOpen(item: OrcaItem): HTMLElement {
    const out = h('div', { class: 'obt-item' });
    if (item.description) out.append(h('p', { class: 'obt-item-says' }, item.description));
    if (item.doneMeans) out.append(h('p', { class: 'obt-item-done' }, h('span', { class: 'obt-k' }, 'Done means'), ' ', item.doneMeans));
    const events = this.events.get(item.uid) ?? [];
    const said = events.filter((event) => event.kind === 'commented' && event.text && event.id !== item.question?.eventId);
    if (said.length > 0) out.append(h('ol', { class: 'obt-events' }, ...said.slice(-6).map((event) => h('li', { class: `obt-event by-${event.by}` }, h('span', { class: 'obt-event-by' }, event.by === 'owner' ? 'You' : event.by === 'orca' ? 'Orca' : 'Bot'), h('span', { class: 'obt-event-text' }, event.text), h('span', { class: 'obt-row-time' }, ago(event.at))))));
    const field = h('textarea', { class: 'obt-input', placeholder: item.question ? 'Answer in your words…' : 'Comment…', dataset: { keep: `item-${item.uid}` }, attrs: { rows: '2', 'aria-label': item.question ? 'Answer' : 'Comment' } });
    const send = (text: string): void => {
      field.value = '';
      this.act(() => api.invoke('orca-bots:item-act', { uid: item.uid, act: item.question ? 'answer' : 'comment', text, questionId: item.question?.eventId ?? null }));
    };
    if (item.question) {
      const q = item.question;
      // The bot's own words around its questions (its `--comment`): the text up to the first question line, since the
      // decisions below show that with their quick replies.
      const first = q.decisions[0]?.question ?? '';
      const context = (first && q.text.includes(first) ? q.text.slice(0, q.text.indexOf(first)) : q.text).trim();
      if (context) out.append(h('div', { class: 'obt-ask' }, h('p', { class: 'obt-ask-text' }, context)));
      for (const decision of q.decisions) {
        out.append(
          h(
            'div',
            { class: 'obt-decision' },
            h('p', { class: 'obt-decision-q' }, decision.question),
            h('div', { class: 'obt-replies', attrs: { role: 'group', 'aria-label': decision.question } }, ...decision.replies.map((reply) => h('button', { class: `btn sm obt-reply${reply.recommended ? ' primary' : ''}`, type: 'button', title: reply.detail || reply.label, on: { click: () => send(q.decisions.length > 1 ? `${decision.question} → ${reply.label}` : reply.label) } }, reply.label))),
          ),
        );
      }
    }
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && field.value.trim()) {
        event.preventDefault();
        send(field.value.trim());
      }
    });
    out.append(h('div', { class: 'obt-answer' }, field, h('button', { class: 'btn sm obt-answer-send', type: 'button', on: { click: () => field.value.trim() && send(field.value.trim()) } }, item.question ? 'Answer' : 'Comment')));
    const verbs = h('div', { class: 'obt-verbs' });
    for (const one of STATUS_ACTS) {
      if (one.status === item.status) continue;
      verbs.append(
        h('button', {
          class: 'btn sm ghost obt-status',
          type: 'button',
          dataset: { status: one.status },
          on: {
            click: () => {
              const needsWords = one.status === 'canceled' || one.status === 'waiting';
              const words = needsWords ? field.value.trim() : '';
              if (needsWords && !words) {
                field.placeholder = one.status === 'canceled' ? 'Why it is canceled, then Cancel again' : 'What it waits on, then Waiting again';
                field.focus();
                return;
              }
              this.act(() => api.invoke('orca-bots:item-act', { uid: item.uid, act: 'status', status: one.status, ...(words ? { text: words } : {}) }));
            },
          },
        }, one.label),
      );
    }
    if (isOpenItem(item)) {
      if (isSnoozed(item, Date.now())) verbs.append(h('button', { class: 'btn sm ghost obt-wake', type: 'button', on: { click: () => this.act(() => api.invoke('orca-bots:item-act', { uid: item.uid, act: 'wake', othersLastEventId: item.othersLastEventId })) } }, 'Back Now'));
      else for (const time of snoozeTimes()) verbs.append(h('button', { class: 'btn sm ghost obt-snooze', type: 'button', title: `Snooze until ${when(time.until)}`, on: { click: () => this.act(() => api.invoke('orca-bots:item-act', { uid: item.uid, act: 'snooze', until: time.until, othersLastEventId: item.othersLastEventId })) } }, time.label));
    }
    out.append(verbs);
    if (item.chat.sessionId && this.target?.kind === 'bot') {
      const botId = this.target.id;
      out.append(h('button', { class: 'obt-link', type: 'button', on: { click: () => this.openChat(botId, 'session', item.chat.sessionId) } }, item.chat.kind === 'home' ? 'In its Home Chat' : `In ${item.chat.title || 'its chat'}`, icon('forward', 11)));
    }
    return out;
  }

  private itemsShelf(page: OrcaBotPage): HTMLElement {
    const now = Date.now();
    const open = page.items.items.filter((item) => isOpenItem(item) && item.status !== 'needs_you');
    const snoozed = page.items.items.filter((item) => item.status === 'needs_you' && isSnoozed(item, now));
    const closed = page.items.items.filter((item) => !isOpenItem(item));
    const parts: HTMLElement[] = [];
    for (const status of SHELF_ORDER) {
      const rows = open.filter((item) => item.status === status);
      if (rows.length > 0) parts.push(h('div', { class: 'obt-group' }, h('h3', { class: 'obt-group-head' }, ORCA_ITEM_WORDS[status], h('span', { class: 'n' }, String(rows.length))), this.itemRows(rows)));
    }
    if (snoozed.length > 0) parts.push(h('div', { class: 'obt-group' }, h('h3', { class: 'obt-group-head' }, 'Snoozed', h('span', { class: 'n' }, String(snoozed.length))), this.itemRows(snoozed)));
    if (closed.length > 0) {
      parts.push(h('button', { class: 'obt-fold', type: 'button', attrs: { 'aria-expanded': String(this.closedOpen) }, on: { click: () => { this.closedOpen = !this.closedOpen; this.render(); } } }, icon('chevron', 11), 'Closed', h('span', { class: 'n' }, String(closed.length))));
      if (this.closedOpen) parts.push(this.itemRows(closed));
    }
    if (parts.length === 0) parts.push(h('p', { class: 'obt-empty' }, 'Nothing it is doing for you, nothing planned'));
    return this.shelf('Items', null, 'What it does for you, as Orca keeps it: in progress, waiting, planned, then closed.', ...parts);
  }

  // ----- Up next -----

  private upNext(bot: OrcaBot, page: OrcaBotPage): HTMLElement {
    const up = page.activity.upNext;
    const rows = h('ul', { class: 'obt-rows' });
    for (const s of up?.suggestions ?? []) {
      rows.append(
        h(
          'li',
          { class: `obt-sug${s.fresh ? ' fresh' : ''}`, dataset: { suggestion: s.id } },
          h('span', { class: 'obt-sug-dot', title: s.fresh ? 'New' : '', attrs: { 'aria-label': s.fresh ? 'New' : '' } }),
          h('span', { class: 'obt-row-words' }, h('span', { class: 'obt-row-title' }, s.title), s.why ? h('span', { class: 'obt-row-line' }, s.why) : null),
          h('button', { class: 'btn sm obt-sug-start', type: 'button', title: s.ask, on: { click: () => void api.invoke('orca-bots:suggestion', { botId: bot.id, suggestionId: s.id, act: 'start' }).then(() => this.actions.close()).catch(this.actions.report) } }, 'Start'),
          h('button', { class: 'btn sm ghost obt-sug-dismiss', type: 'button', on: { click: () => this.act(() => api.invoke('orca-bots:suggestion', { botId: bot.id, suggestionId: s.id, act: 'dismiss' })) } }, 'Dismiss'),
        ),
      );
    }
    const look = bot.lookAround;
    const says = !look.on ? 'Look around is off: it suggests nothing by itself' : up?.running ? 'Looking around now…' : up?.lastLookedAt ? `Looked ${ago(up.lastLookedAt)}${up.nextAt ? ` · next ${when(up.nextAt)}` : ''}` : ORCA_LOOK_AROUND_WORDS[look.every];
    const count = up?.suggestions.length ?? 0;
    const edit = (updates: Omit<InvokeRequest<'orca-bots:edit'>, 'botId'>): void => this.act(() => api.invoke('orca-bots:edit', { botId: bot.id, ...updates }));
    const focus = h('input', { class: 'field obt-look-focus', value: look.focus, placeholder: 'What to look for (anything waiting on you)', attrs: { 'aria-label': 'What to look for', maxlength: '500' } });
    focus.addEventListener('change', () => edit({ lookAround: { focus: focus.value.trim() } }));
    return this.shelf(
      'Up next',
      count > 0 ? count : null,
      'What it suggests doing next, from a look around: Start puts its words into its chat.',
      count > 0 ? rows : null,
      h('p', { class: 'obt-line' }, says, look.on && !up?.running ? h('button', { class: 'obt-link obt-look-now', type: 'button', on: { click: () => this.act(() => api.invoke('orca-bots:look-now', { botId: bot.id })) } }, 'Look Now') : null),
      this.hintRow(
        'Look around',
        look.on ? 'A look reads with your own GitHub, Slack and Linear tools on this Mac, in Orca: Mozel reads nothing of it.' : 'Off: it suggests nothing by itself',
        h('div', { class: 'obt-inline' }, this.toggle('obt-look', look.on, 'Look around', (on) => edit({ lookAround: { on } })), look.on ? this.select('obt-look-every', 'How often', Object.entries<string>(ORCA_LOOK_AROUND_WORDS), look.every, (value) => edit({ lookAround: { every: value as OrcaLookAroundEvery } })) : null),
        look.on ? h('div', { class: 'obt-inline' }, h('label', { class: 'obt-check' }, this.toggle('obt-weekdays', look.weekdaysOnly, 'Weekdays only', (on) => edit({ lookAround: { weekdaysOnly: on } })), 'Weekdays only'), focus) : null,
      ),
    );
  }

  // ----- chats -----

  private chatsShelf(bot: OrcaBot, page: OrcaBotPage): HTMLElement {
    const rows = h('ul', { class: 'obt-rows obt-chats' });
    for (const chat of page.chats.filter((one) => !one.closed)) {
      const state = chat.live === 'replying' ? 'Replying' : chat.live === 'needs-you' ? 'Asks you' : '';
      rows.append(
        h(
          'li',
          {},
          h(
            'button',
            { class: 'obt-row obt-chat-row', type: 'button', dataset: { session: chat.sessionId }, on: { click: () => this.openChat(bot.id, 'session', chat.sessionId) } },
            h('span', { class: `obt-state c-${chat.live}` }),
            h('span', { class: 'obt-row-words' }, h('span', { class: 'obt-row-title' }, chat.origin === 'home' ? 'Home Chat' : chat.title), h('span', { class: 'obt-row-line' }, [state, chat.preview.split('\n')[0]].filter(Boolean).join(' · '))),
            h('span', { class: 'obt-row-time' }, ago(chat.lastActiveAt)),
          ),
          chat.workers.length > 0 ? h('ul', { class: 'obt-workers' }, ...chat.workers.map((worker) => h('li', { class: 'obt-worker' }, h('span', { class: `obt-state w-${worker.state}` }), worker.title, worker.branch ? h('span', { class: 'obt-k' }, ` · ${worker.branch}`) : null, h('span', { class: 'obt-k' }, ` · ${worker.state.replace(/-/g, ' ')}`)))) : null,
        ),
      );
    }
    return this.shelf(
      'Chats',
      null,
      'Its Home Chat (its row in the sidebar), and the other chats Orca keeps for it: a new one, a schedule’s run, a thread of Slack, Linear or GitHub.',
      rows,
      h('div', { class: 'obt-line' }, h('button', { class: 'obt-link obt-new-chat', type: 'button', on: { click: () => this.openChat(bot.id, 'new') } }, icon('plus', 11), 'New Chat'), h('button', { class: 'obt-link obt-new-home', type: 'button', title: 'Orca closes the Home Chat there is (it keeps it) and begins a new one', on: { click: () => this.openChat(bot.id, 'reset') } }, 'New Home Chat')),
    );
  }

  // ----- schedules and triggers -----

  private schedulesShelf(bot: OrcaBot, page: OrcaBotPage): HTMLElement {
    const all = [...page.activity.schedules, ...page.activity.waits];
    const rows = h('ul', { class: 'obt-rows' });
    for (const s of all) rows.append(this.scheduleRow(s));
    const parts: Array<Node | null> = [all.length > 0 ? rows : h('p', { class: 'obt-empty' }, 'Nothing comes again yet')];
    if (this.addingSchedule) parts.push(this.scheduleForm(bot));
    else parts.push(h('div', { class: 'obt-line' }, h('button', { class: 'obt-link obt-add-schedule', type: 'button', on: { click: () => { this.addingSchedule = true; this.render(); } } }, icon('plus', 11), 'Add Schedule')));
    const linked = bot.links.slack + bot.links.linear > 0 || bot.links.github || bot.links.google;
    parts.push(h('p', { class: 'obt-note' }, linked ? 'Triggers (an event of Slack, Linear, GitHub, Gmail or a calendar) are set up in Orca, with the accounts it holds for this bot.' : 'A trigger starts it on an event of Slack, Linear, GitHub, Gmail or a calendar: each needs the account connected in Orca first.', ' ', h('button', { class: 'obt-link', type: 'button', on: { click: () => this.act(() => api.invoke('orca-bots:open-orca')) } }, 'Open in Orca')));
    return this.shelf('Schedules', all.length > 0 ? all.length : null, 'What starts it again by itself: a time of day, or an event of another service.', ...parts);
  }

  private scheduleRow(s: OrcaSchedule): HTMLElement {
    const line = [s.when, s.nextRunAt && s.enabled ? `next ${when(s.nextRunAt)}` : null, s.lastRun ? `last ${s.lastRun.status.replace(/_/g, ' ')} ${ago(s.lastRun.at)}` : null, s.failing ? 'failing' : null].filter(Boolean).join(' · ');
    const sw = h('button', { class: `toggle${s.enabled ? ' on' : ''}`, type: 'button', attrs: { role: 'switch', 'aria-checked': String(s.enabled), 'aria-label': `${s.name} on` }, on: { click: () => this.act(() => api.invoke('orca-bots:schedule', { id: s.id, act: s.enabled ? 'off' : 'on' })) } }, h('span', { class: 'knob' }));
    return h(
      'li',
      { class: 'obt-schedule', dataset: { schedule: s.id, trigger: String(s.trigger) } },
      h('span', { class: 'obt-sched-sign' }, icon(s.trigger ? 'spark' : 'calendar', 13)),
      h('span', { class: 'obt-row-words' }, h('span', { class: 'obt-row-title' }, s.name), h('span', { class: 'obt-row-line' }, line)),
      s.trigger ? null : h('button', { class: 'btn sm ghost obt-run-now', type: 'button', on: { click: () => this.act(() => api.invoke('orca-bots:schedule', { id: s.id, act: 'run' })) } }, 'Run Now'),
      sw,
      h('button', { class: 'iconbtn sm obt-sched-delete', type: 'button', title: `Delete ${s.name}`, on: { click: () => this.act(() => api.invoke('orca-bots:schedule', { id: s.id, act: 'delete' })) } }, icon('trash', 12)),
    );
  }

  private scheduleForm(bot: OrcaBot): HTMLElement {
    const name = h('input', { class: 'field obt-s-name', placeholder: 'Name', dataset: { keep: 's-name' }, attrs: { 'aria-label': 'Name', maxlength: '120' } });
    const prompt = h('textarea', { class: 'field obt-s-prompt', placeholder: 'What it should do each time', dataset: { keep: 's-prompt' }, attrs: { rows: '2', 'aria-label': 'What it should do' } });
    const every = h('select', { class: 'field obt-s-every', attrs: { 'aria-label': 'When' } }, h('option', { attrs: { value: 'weekdays' } }, 'Weekdays'), h('option', { attrs: { value: 'day' } }, 'Every day'), h('option', { attrs: { value: 'weekday' } }, 'One day a week'));
    const day = h('select', { class: 'field obt-s-day', hidden: true, attrs: { 'aria-label': 'Which day' } }, ...[['MO', 'Monday'], ['TU', 'Tuesday'], ['WE', 'Wednesday'], ['TH', 'Thursday'], ['FR', 'Friday'], ['SA', 'Saturday'], ['SU', 'Sunday']].map(([value, label]) => h('option', { attrs: { value: value! } }, label)));
    const time = h('input', { class: 'field obt-s-time', type: 'time', value: '09:00', attrs: { 'aria-label': 'At' } });
    const runsIn = h('select', { class: 'field obt-s-runs', attrs: { 'aria-label': 'Where it runs' } }, h('option', { attrs: { value: 'new' } }, 'In a new chat'), h('option', { attrs: { value: 'chat' } }, 'In its Home Chat'));
    every.addEventListener('change', () => (day.hidden = every.value !== 'weekday'));
    const save = (): void => {
      const [hh, mm] = time.value.split(':').map(Number);
      this.act(async () => {
        await api.invoke('orca-bots:schedule-add', { botId: bot.id, name: name.value.trim(), prompt: prompt.value.trim(), every: every.value as 'day' | 'weekdays' | 'weekday', ...(every.value === 'weekday' ? { day: day.value as 'MO' } : {}), hour: hh ?? 9, minute: mm ?? 0, runsIn: runsIn.value as 'new' | 'chat' });
        this.addingSchedule = false;
      });
    };
    return h(
      'div',
      { class: 'obt-form' },
      name,
      prompt,
      h('div', { class: 'obt-form-row' }, every, day, h('span', { class: 'obt-k' }, 'at'), time, runsIn),
      h('div', { class: 'obt-form-row' }, h('button', { class: 'btn sm primary obt-s-save', type: 'button', on: { click: save } }, 'Add Schedule'), h('button', { class: 'btn sm ghost', type: 'button', on: { click: () => { this.addingSchedule = false; this.render(); } } }, 'Cancel')),
    );
  }

  // ----- memory -----

  private memoryShelf(bot: OrcaBot, page: OrcaBotPage): HTMLElement {
    const soul = page.soul.trim();
    const facts = h('ul', { class: 'obt-rows obt-facts' });
    for (const fact of page.facts) {
      const editing = this.editingFact?.botId === bot.id && this.editingFact.fact === fact.text ? this.editingFact : null;
      let words: HTMLElement = h('span', { class: 'obt-fact-text' }, fact.text);
      if (editing) {
        const input = h('input', { class: 'field obt-fact-input', value: editing.draft, dataset: { keep: 'fact-edit' }, attrs: { 'aria-label': 'The fact' } });
        const stop = (): void => {
          this.editingFact = null;
          this.render();
        };
        input.addEventListener('input', () => (editing.draft = input.value));
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' && !event.isComposing) {
            const next = input.value.trim();
            if (!next || next === fact.text) return stop();
            this.editingFact = null;
            this.act(() => api.invoke('orca-bots:memory', { botId: bot.id, act: 'edit', fact: fact.text, text: next }));
          }
          if (event.key === 'Escape') {
            event.stopPropagation();
            stop();
          }
        });
        words = input;
      }
      const row = h(
        'li',
        { class: 'obt-fact', dataset: { fact: fact.text } },
        h('span', { class: 'obt-row-words' }, words, fact.date || fact.source ? h('span', { class: 'obt-row-line' }, [fact.date, fact.source ? `from ${fact.source}` : ''].filter(Boolean).join(' · ')) : null),
        h('button', {
          class: 'iconbtn sm obt-fact-edit',
          type: 'button',
          title: 'Edit',
          on: {
            click: () => {
              this.editingFact = { botId: bot.id, fact: fact.text, draft: fact.text };
              this.render();
              this.el.querySelector<HTMLInputElement>('.obt-fact-input')?.focus();
            },
          },
        }, icon('pencil', 12)),
        h('button', { class: 'iconbtn sm obt-fact-forget', type: 'button', title: 'Forget', on: { click: () => this.act(() => api.invoke('orca-bots:memory', { botId: bot.id, act: 'forget', fact: fact.text })) } }, icon('x', 12)),
      );
      facts.append(row);
    }
    const add = h('input', { class: 'field obt-fact-add', placeholder: 'Something it should remember', dataset: { keep: 'fact-add' }, attrs: { 'aria-label': 'A new fact' } });
    add.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing && add.value.trim()) {
        const text = add.value.trim();
        add.value = '';
        this.act(() => api.invoke('orca-bots:memory', { botId: bot.id, act: 'add', text }));
      }
    });
    const history = h('ul', { class: 'obt-rows obt-history' });
    for (const change of page.history.slice(0, 8)) {
      history.append(h('li', { class: 'obt-change', dataset: { change: change.id } }, h('span', { class: 'obt-row-words' }, h('span', { class: 'obt-row-title' }, change.says), h('span', { class: 'obt-row-line' }, `${change.by} · ${ago(change.at)}`)), change.undoable ? h('button', { class: 'btn sm ghost obt-undo', type: 'button', on: { click: () => this.act(() => api.invoke('orca-bots:memory', { botId: bot.id, act: 'undo', id: change.id })) } }, 'Undo') : null));
    }
    const tidy = page.tidyUp;
    const last = tidy.last;
    const tidyLine = tidy.running ? 'Tidying up now…' : last ? `Tidied memory · ${last.changes} ${last.changes === 1 ? 'change' : 'changes'} · ${ago(last.at)}${last.undone ? ' · undone' : ''}` : tidy.on ? `${ORCA_TIDY_WORDS[tidy.every]}: nothing tidied yet` : 'Tidy up is off';
    const tidyParts = h(
      'div',
      { class: 'obt-tidy' },
      h('p', { class: 'obt-line' }, tidyLine),
      last && (last.learned.length > 0 || last.replaced.length > 0) ? h('p', { class: 'obt-note' }, [...last.learned.map((one) => `Learned “${one}”`), ...last.replaced.map((one) => `Replaced “${one}”`)].join(' · ')) : null,
      tidy.error ? h('p', { class: 'obt-note' }, tidy.error) : null,
      h(
        'div',
        { class: 'obt-form-row' },
        h('button', { class: 'btn sm obt-tidy-now', type: 'button', disabled: tidy.running || bot.paused, on: { click: () => this.act(() => api.invoke('orca-bots:tidy', { botId: bot.id, act: 'now' })) } }, 'Tidy Now'),
        last?.rowId && !last.undone ? h('button', { class: 'btn sm ghost obt-tidy-undo', type: 'button', on: { click: () => this.act(() => api.invoke('orca-bots:tidy', { botId: bot.id, act: 'undo', rowId: last.rowId! })) } }, 'Undo Tidy Up') : null,
        this.select('obt-tidy-every', 'Tidy up', [['off', 'Off'], ['night', ORCA_TIDY_WORDS.night], ['week', ORCA_TIDY_WORDS.week]], bot.tidyUp.on ? bot.tidyUp.every : 'off', (value) => this.act(() => api.invoke('orca-bots:edit', { botId: bot.id, tidyUp: value === 'off' ? { on: false } : { on: true, every: value as 'night' | 'week' } }))),
      ),
    );
    return this.shelf(
      'Memory',
      null,
      'What it is and what it knows: its SOUL.md and MEMORY.md, in its home in Orca.',
      this.hintRow('Soul', 'Its instructions: it changes them itself, as you ask it in its chat', soul ? h('div', { class: 'obt-soul' }, soul) : h('p', { class: 'obt-empty' }, 'No instructions yet'), h('button', { class: 'obt-link obt-soul-change', type: 'button', on: { click: () => this.openChat(bot.id, 'home', undefined, 'Change your SOUL.md so that ') } }, 'Change in Chat')),
      this.hintRow(page.facts.length > 0 ? `Facts · ${page.facts.length}` : 'Facts', 'One line a fact, newest first: edit one, forget one, or add one', page.facts.length > 0 ? facts : null, add),
      page.history.length > 0 ? this.hintRow('History', 'What changed its memory, and by whom', history) : null,
      this.hintRow('Tidy up', 'Orca folds its memory together while you are away', tidyParts),
    );
  }

  // ----- settings, workspaces, connections -----

  private select(cls: string, label: string, options: Array<[string, string]>, value: string, onChange: (value: string) => void): HTMLSelectElement {
    const el = h('select', { class: `field ${cls}`, attrs: { 'aria-label': label } }, ...options.map(([id, words]) => h('option', { attrs: { value: id } }, words)));
    el.value = value;
    el.addEventListener('change', () => onChange(el.value));
    return el;
  }

  /** A row as a project's Settings page draws one (`.pjs-row`): its label, its control, and a line of what it does. */
  private settingRow(label: string, ...control: Array<Node | null>): HTMLElement {
    return h('div', { class: 'pjs-row', dataset: { setting: label } }, h('span', { class: 'pjs-label' }, label), h('div', { class: 'pjs-control' }, ...control));
  }

  private hintRow(label: string, hint: string, ...control: Array<Node | null>): HTMLElement {
    return h('div', { class: 'pjs-row', dataset: { setting: label } }, h('span', { class: 'pjs-label' }, label), h('div', { class: 'pjs-control' }, ...control, hint ? h('span', { class: 'pjs-hint' }, hint) : null));
  }

  private toggle(cls: string, on: boolean, label: string, change: (on: boolean) => void): HTMLElement {
    return h('button', { class: `toggle ${cls}${on ? ' on' : ''}`, type: 'button', attrs: { role: 'switch', 'aria-checked': String(on), 'aria-label': label }, on: { click: () => change(!on) } }, h('span', { class: 'knob' }));
  }

  /** This bot: its name, look, what it runs on with which permissions, and whether it is paused. */
  private settingsShelf(bot: OrcaBot, page: OrcaBotPage): HTMLElement {
    const edit = (updates: Omit<InvokeRequest<'orca-bots:edit'>, 'botId'>): void => this.act(() => api.invoke('orca-bots:edit', { botId: bot.id, ...updates }));
    const name = h('input', { class: 'field obt-name', value: bot.name, attrs: { 'aria-label': 'Name', maxlength: '64' } });
    name.addEventListener('change', () => name.value.trim() && name.value.trim() !== bot.name && edit({ name: name.value.trim() }));
    const models: Array<[string, string]> = [['', 'Its agent’s default'], ...page.models.map((m): [string, string] => [m.id, m.label])];
    if (bot.model && !page.models.some((m) => m.id === bot.model)) models.push([bot.model, modelWords(bot.model)]);
    return this.shelf(
      'This bot',
      null,
      'What it is called, how it looks, and what answers for it in Orca.',
      this.hintRow('Name', 'Its handle stays @Orca ' + bot.folder, name),
      this.hintRow('Colour', 'Its face, here and in Orca', this.colourRow(facesOf(this.view?.bots ?? []).get(bot.id) ?? { hue: 0, letters: (bot.name.trim()[0] ?? '?').toUpperCase(), colour: null }, (hue) => edit({ colour: TEAM_HEX[hue]!.night }), (hex) => edit({ colour: hex }))),
      this.hintRow('Agent', 'The program that answers for it, in Orca', h('div', { class: 'obt-inline' }, providerMark(bot.agent, 16), this.select('obt-agent', 'Agent', (page.agents.length > 0 ? page.agents : [bot.agent]).map((one): [string, string] => [one, agentWords(one === 'claude' ? 'claudeAgent' : one)]), bot.agent, (value) => edit({ agent: value })))),
      this.hintRow('Model', 'A new model applies to its new chats', this.select('obt-model', 'Model', models, bot.model ?? '', (value) => edit({ model: value || null }))),
      this.hintRow('Permissions', 'What it may do without asking you first', this.select('obt-access', 'Permissions', [['', 'As Orca’s chats do'], ...ORCA_BOT_ACCESS.map((one): [string, string] => [one, ORCA_BOT_ACCESS_WORDS[one]])], bot.access ?? '', (value) => edit({ access: (value || null) as OrcaBotAccess | null }))),
      this.hintRow('Paused', 'Paused, it answers nothing and runs no schedule', this.toggle('obt-paused', bot.paused, 'Paused', (on) => edit({ paused: on }))),
    );
  }

  /**
   * Its skills, following Orca's model: the skills in its home (it writes them itself), and the Orca projects linked to
   * it, whose skills (their `.claude/skills` or `.agents/skills`) it gets as its own from its next chat (`skillProjects`,
   * at most 20). Linking and unlinking is Orca's `bots.update`; nothing else is written.
   */
  private skillsShelf(bot: OrcaBot, page: OrcaBotPage): HTMLElement {
    const sub = 'What it knows how to do: its own skills, and the skills of the projects linked to it, read again at its next chat.';
    const skills = page.skills;
    if (!skills) return this.shelf('Skills', null, sub, h('p', { class: 'obt-empty' }, 'Orca did not say its skills'));
    const linkedIds = bot.skillProjects;
    const own = skills.own;
    const where = own?.skillsDir ? shortenPath(own.skillsDir, this.actions.home?.()) : '';
    const linked = h(
      'ul',
      { class: 'pj-rows skm-rows obt-linked' },
      ...skills.projects.map((project) =>
        h(
          'li',
          { class: 'pj-row skm-row obt-linked-project', dataset: { repo: project.repoId } },
          h('span', { class: 'pj-row-words' }, h('span', { class: 'pj-row-title' }, project.name), h('span', { class: 'skm-sub' }, project.status === 'missing' ? 'This project is no longer in Orca' : project.status === 'remote' ? 'On another computer: it cannot load these yet' : project.skills.length === 0 ? 'No skills in this project yet' : `${project.skills.length} ${project.skills.length === 1 ? 'skill' : 'skills'}: ${project.skills.map((one) => one.name).join(', ')}`)),
          h('button', { class: 'skm-link obt-unlink', type: 'button', title: `Stop giving ${bot.name} the skills of ${project.name}`, on: { click: () => this.act(() => api.invoke('orca-bots:edit', { botId: bot.id, skillProjects: linkedIds.filter((id) => id !== project.repoId) })) } }, 'Remove'),
        ),
      ),
    );
    const choices = page.projects.filter((project) => !linkedIds.includes(project.id));
    const link = choices.length > 0 && linkedIds.length < 20 ? this.select('obt-link-project', 'Link a project', [['', 'Link a Project…'], ...choices.map((project): [string, string] => [project.id, project.name])], '', (value) => value && this.act(() => api.invoke('orca-bots:edit', { botId: bot.id, skillProjects: [...linkedIds, value] }))) : null;
    const count = (own?.skills.length ?? 0) + skills.projects.reduce((n, project) => n + project.skills.length, 0);
    return this.shelf(
      'Skills',
      count > 0 ? count : null,
      sub,
      this.hintRow('Its own', where ? `In its home, ${where}: it writes them itself when you ask it to in its chat` : 'In its home in Orca: it writes them itself when you ask it to in its chat', own && own.skills.length > 0 ? this.skillRows(own.skills) : h('p', { class: 'obt-empty' }, 'None of its own yet')),
      this.hintRow('From projects', choices.length === 0 && skills.projects.length === 0 ? 'Orca has no project to link yet' : 'A linked project’s skills are its own from its next chat; the project itself stays where it is', skills.projects.length > 0 ? linked : h('p', { class: 'obt-empty' }, 'No project linked'), link),
    );
  }

  private skillRows(skills: OrcaSkill[]): HTMLElement {
    return h('ul', { class: 'pj-rows skm-rows obt-skills' }, ...skills.map((skill) => h('li', { class: 'pj-row skm-row obt-skill', dataset: { skill: skill.name } }, h('span', { class: 'pj-row-words' }, h('span', { class: 'pj-row-title' }, skill.name), skill.description ? h('span', { class: 'skm-sub' }, skill.description) : null))));
  }

  /**
   * Its tools: its own MCP servers (Orca's `bots.tools.*`), added from an address or a start command, removed after a
   * confirmation (Orca forgets what it kept for it); its agent's built-in tools, read-only; and Orca's "Your MCP
   * servers" where Orca offers it. A tool's sign-in happens in Orca: the row says when one is needed.
   */
  private toolsShelf(bot: OrcaBot, page: OrcaBotPage): HTMLElement {
    const sub = 'MCP servers it can use, beside its agent’s own tools. A server that signs in is signed in from Orca.';
    const tools = page.tools;
    if (!tools) return this.shelf('Tools', null, sub, h('p', { class: 'obt-empty' }, 'Orca did not say its tools'));
    const agent = agentWords(tools.agent === 'claude' ? 'claudeAgent' : tools.agent);
    const signIn = (tool: OrcaBotTool): string => (tool.signIn === 'signed-in' ? 'Signed in' : tool.signIn === 'signed-out' ? 'Not signed in: sign in from Orca' : tool.signIn === 'lost' ? 'Its sign-in ended: sign in again from Orca' : '');
    const own = h(
      'ul',
      { class: 'pj-rows skm-rows obt-tools' },
      ...tools.own.map((tool) =>
        h(
          'li',
          { class: 'pj-row skm-row obt-tool', dataset: { tool: tool.name } },
          h('span', { class: 'pj-row-words' }, h('span', { class: 'pj-row-title' }, tool.name), h('span', { class: 'skm-sub', title: tool.detail }, [tool.detail, tool.remote ? 'over the network' : 'starts on this Mac', signIn(tool)].filter(Boolean).join(' · '))),
          h('button', { class: 'skm-link obt-tool-remove', type: 'button', title: `Remove ${tool.name} from ${bot.name}`, on: { click: () => this.act(() => api.invoke('orca-bots:tool', { botId: bot.id, act: 'remove', name: tool.name })) } }, 'Remove'),
        ),
      ),
    );
    const field = h('input', { class: 'field obt-tool-source', placeholder: 'https://… or npx -y @scope/server', dataset: { keep: 'tool-source' }, attrs: { 'aria-label': 'The server’s address, or the command that starts it', maxlength: '4096', spellcheck: 'false', autocomplete: 'off' } });
    const add = (): void => {
      const source = field.value.trim();
      if (!source) return field.focus();
      this.act(async () => {
        await api.invoke('orca-bots:tool', { botId: bot.id, act: 'add', source });
        field.value = '';
      });
    };
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        add();
      }
    });
    return this.shelf(
      'Tools',
      tools.own.length > 0 ? tools.own.length : null,
      sub,
      this.hintRow('Its own', 'Kept in its home in Orca, for it alone', tools.own.length > 0 ? own : h('p', { class: 'obt-empty' }, 'None of its own yet')),
      this.hintRow('Add a tool', 'Paste the server’s address, or the one command that starts it: Orca names it from what you paste', h('div', { class: 'obt-inline obt-add-tool' }, field, h('button', { class: 'btn sm obt-tool-add', type: 'button', on: { click: add } }, 'Add Tool'))),
      tools.inherited.length > 0 ? this.hintRow(`From ${agent}`, `What your ${agent} has set up already: it gets these too. Changed in ${agent} itself`, h('p', { class: 'obt-line obt-inherited' }, tools.inherited.map((one) => (one.plugin ? `${one.name} (plugin)` : one.name)).join(', '))) : null,
      tools.hostMcpServers !== null ? this.hintRow('Your MCP servers', 'The MCP servers you set up in Orca, lent to it as well', this.toggle('obt-host-mcp', tools.hostMcpServers, 'Your MCP servers', (on) => this.act(() => api.invoke('orca-bots:tool', { botId: bot.id, act: 'host', enabled: on })))) : null,
    );
  }

  /** How it notifies you (Orca's notifications for the bot), and when an item stops waiting on you. */
  private notifyShelf(bot: OrcaBot): HTMLElement {
    const edit = (updates: Omit<InvokeRequest<'orca-bots:edit'>, 'botId'>): void => this.act(() => api.invoke('orca-bots:edit', { botId: bot.id, ...updates }));
    const notes = bot.notifications;
    return this.shelf(
      'Notifications',
      null,
      'When Orca tells you of it, and how long an item waits on you.',
      this.settingRow(
        'Notify me',
        h('label', { class: 'obt-check' }, this.toggle('obt-n-perm', notes.needsPermission, 'When it needs a permission', (on) => edit({ notifications: { ...notes, needsPermission: on } })), 'When it needs a permission'),
        h('label', { class: 'obt-check' }, this.toggle('obt-n-done', notes.taskComplete, 'When a task is done', (on) => edit({ notifications: { ...notes, taskComplete: on } })), 'When a task is done'),
        h('label', { class: 'obt-check' }, this.toggle('obt-n-fail', notes.couldNotFinish, 'When it could not finish', (on) => edit({ notifications: { ...notes, couldNotFinish: on } })), 'When it could not finish'),
      ),
      this.hintRow('Items go stale', 'An item untouched this long leaves Needs you', this.select('obt-stale', 'Items go stale after', [['3', 'After 3 days'], ['5', 'After 5 days'], ['7', 'After a week'], ['14', 'After two weeks'], ['never', 'Never']], String(bot.itemsStale), (value) => edit({ itemsStale: value === 'never' ? 'never' : (Number(value) as 3 | 5 | 7 | 14) }))),
    );
  }

  private handOverShelf(bot: OrcaBot, page: OrcaBotPage): HTMLElement {
    const choices = page.workspaces;
    const sub = 'A workspace of Orca’s handed to it: it moves under the bot’s home, and its agents work for the bot.';
    if (choices.length === 0) return this.shelf('Take over', null, sub, h('p', { class: 'obt-empty' }, 'Orca has no workspace to hand over'));
    const pick = this.select('obt-hand-pick', 'Which workspace', choices.map((one): [string, string] => [one.id, one.project && one.project !== one.name ? `${one.project} · ${one.name}` : one.name]), choices[0]!.id, () => undefined);
    const goal = h('input', { class: 'field obt-hand-goal', dataset: { keep: 'hand-goal' }, placeholder: 'What it should do with it (it asks, if you leave this empty)', attrs: { 'aria-label': 'What it should do', maxlength: '2000' } });
    return this.shelf(
      'Take over',
      null,
      sub,
      h('p', { class: 'obt-note' }, 'The bot says in its Home Chat what it will do with it. Its agents keep running.'),
      h('div', { class: 'obt-form-row' }, pick, goal, h('button', { class: 'btn sm obt-hand-go', type: 'button', on: { click: () => void api.invoke('orca-bots:hand-over', { botId: bot.id, worktreeId: pick.value, goal: goal.value.trim() }).then((r) => r.threadId && this.actions.close()).catch(this.actions.report) } }, 'Hand Over')),
    );
  }

  private connections(bot: OrcaBot): HTMLElement {
    const l = bot.links;
    const said = (name: string, count: number | boolean, words = 'connected'): string => `${name}: ${count === false || count === 0 ? 'not connected' : typeof count === 'number' && count > 1 ? `${count} workspaces` : words}`;
    return this.shelf(
      'Connections',
      null,
      'The accounts Orca holds for it: made in Orca, never seen by Mozel.',
      h('p', { class: 'obt-line obt-links' }, [said('Slack', l.slack), said('Linear', l.linear), said('GitHub', l.github), `Google accounts: ${l.google ? 'on' : 'off'}`, l.askers > 0 ? `${l.askers} ${l.askers === 1 ? 'person' : 'people'} may ask it` : null].filter(Boolean).join(' · ')),
      h('p', { class: 'obt-note' }, 'Signing its tools in to Slack, Linear or GitHub is done in Orca: Mozel never holds those accounts. ', h('button', { class: 'obt-link', type: 'button', on: { click: () => this.act(() => api.invoke('orca-bots:open-orca')) } }, 'Open in Orca')),
    );
  }

  // ----- a group (one thread, by post) -----

  /** The bot with this id, from main's last list. */
  private botOf(id: string): OrcaBot | null {
    return this.view?.bots.find((one) => one.id === id) ?? null;
  }

  /** The newest bot: New bot starts from its agent, model and permissions (the last ones used, nothing forced). */
  private lastBot(): OrcaBot | null {
    return [...(this.view?.bots ?? [])].sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
  }

  private groupBody(): HTMLElement {
    const target = this.target as { id: string };
    const room = this.room;
    const group = room?.group ?? this.view?.groups.find((one) => one.id === target.id) ?? null;
    if (!group) return h('div', { class: 'obt-body' }, h('p', { class: 'obt-gone' }, 'Reading the group from Orca…'));
    const faces = facesOf(this.view?.bots ?? []);
    const members = group.botIds.map((id) => this.botOf(id)).filter((bot): bot is OrcaBot => bot !== null);
    const answers = replyWords(group, (id) => this.botOf(id)?.name ?? null);
    const sessions = room?.sessions ?? [];
    const messages = room?.messages ?? [];
    const last = messages.at(-1);
    const words = h('ol', { class: 'obt-room' });
    /** A member's line under a post: its face and name, then its words, a writing indicator, or its question. */
    const said = (botId: string, name: string, body: Node, extra: Record<string, string> = {}): HTMLElement => {
      const bot = this.botOf(botId);
      return h('li', { class: 'obt-said bot', dataset: { member: botId, ...extra } }, h('span', { class: 'obt-said-by' }, bot ? botFace(bot, faces, 16) : null, bot?.name ?? name ?? 'Bot'), body);
    };
    for (const message of messages) {
      if (message.by.kind === 'owner') words.append(h('li', { class: 'obt-said you', dataset: { post: message.id } }, h('span', { class: 'obt-said-text' }, message.text)));
      else {
        words.append(said(message.by.id, message.by.name, h('span', { class: 'obt-said-text' }, message.text)));
        continue;
      }
      // Each member the post reached, in Orca's order, under it (earlier answers stay with their post). A turn with no
      // reply kept by Orca (older Orca versions) is shown for the newest post from the member's own session.
      for (const turn of message.turns) {
        const session = sessions.find((one) => one.botId === turn.botId && one.sessionId === turn.sessionId) ?? sessions.find((one) => one.botId === turn.botId);
        const name = this.botOf(turn.botId)?.name ?? turn.name;
        if (typeof turn.reply === 'string') {
          words.append(said(turn.botId, turn.name, h('span', { class: 'obt-said-text' }, turn.reply)));
          continue;
        }
        if (turn.error) {
          words.append(said(turn.botId, turn.name, h('span', { class: 'obt-said-text obt-said-quiet' }, turn.error)));
          continue;
        }
        if (turn.reply === null) continue;
        if (message !== last) continue;
        if (session?.asks) {
          // Waiting on the user: the question (an approval) is one press away in its own turn; no Allow button here.
          words.append(
            h(
              'li',
              { class: 'obt-said bot asks', dataset: { member: turn.botId, state: 'asks' } },
              h('span', { class: 'obt-said-by' }, this.botOf(turn.botId) ? botFace(this.botOf(turn.botId)!, faces, 16) : null, h('span', { class: 'obt-ask-dot', attrs: { 'aria-hidden': 'true' } }), `${name} asks you`, h('button', { class: 'btn sm ghost obt-said-show', type: 'button', on: { click: () => this.openChat(turn.botId, 'session', session.sessionId) } }, 'Show')),
            ),
          );
        } else if (session?.working || !session?.lastSaid) {
          // Still writing: its face and three dots, no placeholder words.
          words.append(h('li', { class: 'obt-said bot writing', dataset: { member: turn.botId, state: 'writing' }, title: `${name} is writing`, attrs: { 'aria-label': `${name} is writing` } }, h('span', { class: 'obt-said-by' }, this.botOf(turn.botId) ? botFace(this.botOf(turn.botId)!, faces, 16) : null, h('span', { class: 'obt-dots' }, h('i'), h('i'), h('i')))));
        } else words.append(said(turn.botId, turn.name, h('span', { class: 'obt-said-text' }, session.lastSaid)));
      }
    }
    const field = h('textarea', { class: 'obt-field', placeholder: `Write to ${group.name}… @ to name one`, dataset: { keep: 'group' }, attrs: { rows: '2', 'aria-label': `Write to ${group.name}` } });
    const post = (): void => {
      const text = field.value.trim();
      if (!text) return;
      field.value = '';
      this.act(() => api.invoke('orca-bots:group-act', { groupId: group.id, act: 'post', text }));
    };
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        post();
      }
    });
    return h(
      'div',
      { class: 'obt-body obt-room-body' },
      h(
        'header',
        { class: 'obt-head obt-top obt-room-head obt-on-sea' },
        h(
          'div',
          { class: 'obt-titled' },
          groupFace(members.map((bot) => faces.get(bot.id)), 40),
          h('div', { class: 'obt-names' }, h('h1', { class: 'obt-title' }, group.name), h('p', { class: 'obt-where' }, [members.map((bot) => bot.name).join(', ') || 'No bots', answers].filter(Boolean).join(' · '))),
          h('div', { class: 'obt-head-acts' }, h('button', { class: 'obt-quiet-btn obt-group-stop', type: 'button', title: 'Stop every member’s turn in this room', on: { click: () => this.act(() => api.invoke('orca-bots:group-act', { groupId: group.id, act: 'stop' })) } }, 'Stop'), h('button', { class: 'obt-quiet-btn obt-group-delete', type: 'button', on: { click: () => this.act(async () => { await api.invoke('orca-bots:group-act', { groupId: group.id, act: 'delete' }); this.actions.close(); }) } }, icon('trash', 13), 'Delete Group')),
        ),
      ),
      messages.length > 0 ? h('div', { class: 'obt-paper obt-thread' }, words) : null,
      h('div', { class: 'stf obt-compose obt-on-sea' }, field, h('div', { class: 'stf-foot obt-compose-foot' }, h('span', { class: 'obt-hint' }, answers), h('span', { class: 'stf-spacer' }), h('button', { class: 'stf-send obt-group-post', type: 'button', title: 'Send', attrs: { 'aria-label': 'Send' }, on: { click: post } }, icon('arrowup', 15)))),
      messages.length > 0 ? null : h('p', { class: 'obt-note obt-desk-hint obt-on-sea' }, 'Nothing said in this room yet'),
    );
  }

  // ----- the sheets (New bot, New group) -----

  /**
   * The Colour row: the four team hues as faces with the bot's letters (a radio group: arrows move, Return or a press
   * picks), then Custom…, which opens the chooser under it (components/bot-colour.ts). With a custom colour, Custom…
   * shows the face in that colour, pressed, and none of the four is chosen.
   */
  private colourRow(face: Pick<BotFace, 'hue' | 'letters' | 'colour'>, pickHue: (hue: number) => void, pickCustom: (hex: string) => void, size = 26): HTMLElement {
    const letters = face.letters;
    const custom = face.colour;
    const chosen = custom ? null : face.hue;
    const group = h('div', { class: 'obt-hues', attrs: { role: 'radiogroup', 'aria-label': 'Team colours' } });
    const names = ['Leaf', 'Cobalt', 'Iris', 'Rose'];
    for (const hue of [0, 1, 2, 3]) {
      const on = hue === chosen;
      group.append(
        h(
          'button',
          {
            class: `obt-hue${on ? ' on' : ''}`,
            type: 'button',
            title: names[hue]!,
            dataset: { hue: String(hue), keep: `colour-hue-${hue}` },
            attrs: { role: 'radio', 'aria-checked': String(on), 'aria-label': names[hue]!, tabindex: on || (chosen === null && hue === 0) ? '0' : '-1' },
            on: {
              click: () => pickHue(hue),
              keydown: (event) => {
                const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
                if (step === 0) return;
                event.preventDefault();
                const next = (hue + step + 4) % 4;
                pickHue(next);
                // Focus the hue moved to (a redraw after Orca's answer keeps it: `data-keep`), not whatever is marked chosen now.
                requestAnimationFrame(() => this.el.querySelector<HTMLElement>(`.obt-hue[data-hue="${next}"]`)?.focus());
              },
            },
          },
          tileFace({ hue, letters, colour: null }, size),
        ),
      );
    }
    const more = h(
      'button',
      {
        class: `obt-hue obt-hue-custom${custom ? ' on' : ''}`,
        type: 'button',
        title: custom ? `Custom colour ${custom}` : 'Custom colour…',
        dataset: { keep: 'colour-custom', ...(custom ? { colour: custom } : {}) },
        attrs: { 'aria-label': custom ? `Custom colour, ${custom}: change` : 'Custom colour…', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-pressed': String(custom !== null) },
        on: {
          click: () => {
            // A second press closes it (the swatch is its toggle).
            if (colourChooserOpen()) return closeColourChooser();
            openColourChooser({ anchor: more, again: () => this.el.querySelector<HTMLElement>('.obt-hue-custom'), host: this.el, value: custom, letters, choose: pickCustom });
          },
        },
      },
      custom ? tileFace({ hue: face.hue, letters, colour: custom }, size) : h('span', { class: 'obt-cc-wheel', style: { width: `${size}px`, height: `${size}px`, borderRadius: `${Math.max(4, Math.round(size * 0.28))}px` }, attrs: { 'aria-hidden': 'true' } }),
    );
    return h('div', { class: 'obt-colours' }, group, more);
  }

  /** A choice chip in the field's foot (as in the conversation's field): a select styled as a chip. */
  private chipSelect(cls: string, label: string, options: Array<[string, string]>, value: string, onChange: (value: string) => void, lead: Node | null = null): HTMLElement {
    const select = this.select(`obt-chip-select ${cls}`, label, options, value, onChange);
    select.classList.remove('field');
    return h('label', { class: 'obt-chip', title: label }, lead, select);
  }

  private newBotBody(): HTMLElement {
    const choices = this.choices;
    const last = this.lastBot();
    const s = this.sheet;
    const agentNow = s.agent ?? last?.agent ?? 'claude';
    const modelNow = s.model ?? (last && last.agent === agentNow ? (last.model ?? '') : '');
    const accessNow: OrcaBotAccess = s.access ?? last?.access ?? 'ask';
    const hueNow = s.hue ?? freeHue(this.view?.bots ?? []);
    // The colour it is made in: a custom one (Colour › Custom…), else the team hue's night value, as Orca keeps it.
    const colourNow = (): string => this.sheet.colour ?? TEAM_HEX[this.sheet.hue ?? hueNow]!.night;
    const name = h('input', { class: 'obt-new-name obt-title-input', placeholder: 'Its name', dataset: { keep: 'new-name' }, attrs: { 'aria-label': 'Name', maxlength: '64', autocomplete: 'off', spellcheck: 'false' } });
    const purpose = h('textarea', { class: 'obt-field obt-new-purpose', placeholder: 'What it is for, in a sentence', dataset: { keep: 'new-purpose' }, attrs: { rows: '2', 'aria-label': 'What it is for', maxlength: '4000' } });
    const faceSlot = h('span', { class: 'obt-new-face' }, tileFace({ hue: hueNow, letters: botFaces([{ id: 'x', name: '?', colour: null }]).get('x')!.letters, colour: s.colour }, 40));
    const pickerSlot = h('div', { class: 'obt-face-row' });
    const drawFace = (): void => {
      const custom = this.sheet.colour;
      const letters = botFaces([...(this.view?.bots ?? []), { id: 'new-face', name: name.value.trim() || '?', colour: colourNow(), ...(custom ? { custom } : {}) }]).get('new-face')!.letters;
      const face = { hue: this.sheet.hue ?? hueNow, letters, colour: custom };
      faceSlot.replaceChildren(tileFace(face, 40));
      pickerSlot.replaceChildren(
        h('span', { class: 'obt-face-label' }, 'Colour'),
        this.colourRow(
          face,
          (hue) => {
            this.sheet.hue = hue;
            this.sheet.colour = null;
            drawFace();
          },
          (hex) => {
            // Chosen in a card that outlives this body (Orca's notices redraw the sheet while it is open): redraw the sheet
            // now in the page, not this closure's.
            this.sheet.colour = hex;
            if (this.target?.kind === 'new-bot') this.render();
            requestAnimationFrame(() => this.el.querySelector<HTMLElement>('.obt-hue-custom')?.focus({ preventScroll: true }));
          },
          20,
        ),
      );
    };
    name.addEventListener('input', drawFace);
    const agents = (choices?.agents ?? [agentNow]).map((one): [string, string] => [one, agentWords(one === 'claude' ? 'claudeAgent' : one)]);
    const agent = this.chipSelect('obt-new-agent', 'Agent', agents, agentNow, (value) => {
      this.sheet.agent = value;
      this.sheet.model = '';
      void api.invoke('orca-bots:choices', { agent: value }).then((got) => { this.choices = got; this.render(); }).catch(this.actions.report);
    }, providerMark(agentNow, 13));
    const models: Array<[string, string]> = [['', 'Its agent’s default'], ...(choices?.models ?? []).map((m): [string, string] => [m.id, m.label])];
    if (modelNow && !models.some(([id]) => id === modelNow)) models.push([modelNow, modelWords(modelNow)]);
    const model = this.chipSelect('obt-new-model', 'Model', models, modelNow, (value) => (this.sheet.model = value));
    const access = this.chipSelect('obt-new-access', 'Permissions', ORCA_BOT_ACCESS.map((one): [string, string] => [one, ORCA_BOT_ACCESS_WORDS[one]]), accessNow, (value) => (this.sheet.access = value as OrcaBotAccess), icon('lock', 12));
    let busy = false;
    const create = (): void => {
      if (busy) return;
      if (!name.value.trim()) return name.focus();
      busy = true;
      const words = purpose.value.trim();
      void api
        .invoke('orca-bots:create', { name: name.value.trim(), agent: this.el.querySelector<HTMLSelectElement>('.obt-new-agent')?.value ?? agentNow, model: this.el.querySelector<HTMLSelectElement>('.obt-new-model')?.value || null, access: (this.el.querySelector<HTMLSelectElement>('.obt-new-access')?.value ?? accessNow) as OrcaBotAccess, colour: colourNow(), ...(words ? { purpose: words } : {}) })
        // With a first message it starts in its Home Chat, now on the stage; without one, on its page.
        .then((made) => (made.threadId ? this.actions.close() : this.actions.open({ kind: 'bot', id: made.bot.id })))
        .catch((error: unknown) => {
          busy = false;
          this.actions.report(error);
        });
    };
    name.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        purpose.focus();
      }
    });
    purpose.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        create();
      }
    });
    // The desk's shape: the head in the space of the desk's shelf, then its field with the chips and the button at its
    // foot, then one quiet row (the face, the way to a team) and one line of what happens.
    const out = h(
      'div',
      { class: 'obt-body obt-sheet obt-new-bot' },
      h('header', { class: 'obt-head obt-top obt-on-sea' }, h('div', { class: 'obt-titled' }, faceSlot, h('div', { class: 'obt-names' }, name, h('p', { class: 'obt-where' }, 'A new bot in Orca, with a home of its own')))),
      h('div', { class: 'stf obt-compose obt-on-sea' }, purpose, h('div', { class: 'stf-foot obt-chips' }, agent, model, access, h('span', { class: 'stf-spacer' }), h('button', { class: 'btn obt-start obt-create', type: 'button', on: { click: create } }, 'Create Bot'))),
      h('div', { class: 'obt-quiet obt-on-sea' }, pickerSlot, (this.view?.bots.length ?? 0) > 0 ? h('button', { class: 'obt-quiet-btn obt-to-group', type: 'button', on: { click: () => this.actions.open({ kind: 'new-group' }) } }, icon('stack', 13), 'New Bot Team instead') : null),
      h('p', { class: 'obt-note obt-desk-hint obt-on-sea' }, 'It starts in its Home Chat with this as its first words. Look around stays off.'),
    );
    drawFace();
    // The sheet is redrawn when Orca's choices arrive (and when its agent changes), and `render` restores the typed name
    // into the new field only after this body is built: draw the face once more after that, or it shows "?" beside the
    // name.
    queueMicrotask(drawFace);
    return out;
  }

  private newGroupBody(): HTMLElement {
    const s = this.sheet;
    const bots = this.view?.bots ?? [];
    const faces = facesOf(bots);
    for (const id of [...s.picked]) if (!bots.some((bot) => bot.id === id)) s.picked.delete(id);
    const name = h('input', { class: 'obt-new-name obt-title-input', placeholder: 'The room’s name', dataset: { keep: 'new-group' }, attrs: { 'aria-label': 'Name', maxlength: '64', autocomplete: 'off', spellcheck: 'false' } });
    const picked = bots.filter((bot) => s.picked.has(bot.id));
    const redraw = (): void => this.render();
    // Who is in it: the faces, pressed (a ring on the chosen; no checkboxes).
    const who = h(
      'div',
      { class: 'obt-pick-faces', attrs: { role: 'group', 'aria-label': 'Who is in it' } },
      ...bots.map((bot) =>
        h(
          'button',
          { class: `obt-pick-face${s.picked.has(bot.id) ? ' on' : ''}`, type: 'button', dataset: { bot: bot.id }, attrs: { 'aria-pressed': String(s.picked.has(bot.id)) }, on: { click: () => { if (s.picked.has(bot.id)) s.picked.delete(bot.id); else s.picked.add(bot.id); if (s.replyBot && !s.picked.has(s.replyBot)) s.replyBot = null; redraw(); } } },
          botFace(bot, faces, 20),
          h('span', { class: 'obt-pick-name' }, bot.name),
        ),
      ),
    );
    // Who answers: Orca's three reply modes, in Mozel's words (Everyone, One answers, When named).
    const modes: Array<[OrcaReplyMode, string, string]> = [
      ['all', 'Everyone', 'Every bot of the room answers each post'],
      ['bot', 'One answers', 'One bot answers; the others when named with @'],
      ['mentions', 'When named', 'Only the bots named with @ answer'],
    ];
    const answers = h(
      'div',
      { class: 'obt-modes', attrs: { role: 'radiogroup', 'aria-label': 'Who answers' } },
      ...modes.map(([mode, label, says]) => h('button', { class: `seg${s.mode === mode ? ' on' : ''}`, type: 'button', title: says, dataset: { mode }, attrs: { role: 'radio', 'aria-checked': String(s.mode === mode) }, on: { click: () => { s.mode = mode; redraw(); } } }, label)),
    );
    const one = s.mode === 'bot' && picked.length > 1 ? this.chipSelect('obt-reply-bot', 'Which bot answers', picked.map((bot): [string, string] => [bot.id, bot.name]), s.replyBot ?? picked[0]!.id, (value) => (s.replyBot = value)) : null;
    let busy = false;
    const create = (): void => {
      if (busy) return;
      if (!name.value.trim()) return name.focus();
      if (s.picked.size === 0) return this.el.querySelector<HTMLElement>('.obt-pick-face')?.focus();
      busy = true;
      const ids = bots.filter((bot) => s.picked.has(bot.id)).map((bot) => bot.id);
      void api
        .invoke('orca-bots:group-create', { name: name.value.trim(), botIds: ids, replyMode: s.mode, replyBot: s.mode === 'bot' ? (s.replyBot ?? ids[0]!) : null })
        .then((group: OrcaBotGroup) => this.actions.open({ kind: 'group', id: group.id }))
        .catch((error: unknown) => {
          busy = false;
          this.actions.report(error);
        });
    };
    // The words match the sidebar (its kind is Bot teams); a team is made of bots, so with none yet the sheet offers
    // New Bot (the reverse of New Bot's own "New Bot Team").
    // Like New Bot: the field holds the members as face chips; at its foot, how it answers and Create.
    const says = modes.find(([mode]) => mode === s.mode)?.[2] ?? '';
    return h(
      'div',
      { class: 'obt-body obt-sheet obt-new-group' },
      h('header', { class: 'obt-head obt-top obt-on-sea' }, h('div', { class: 'obt-titled' }, groupFace((picked.length > 0 ? picked : bots).map((bot) => faces.get(bot.id)), 40), h('div', { class: 'obt-names' }, name, h('p', { class: 'obt-where' }, 'New Bot Team · a room in Orca for several bots')))),
      h(
        'div',
        { class: 'stf obt-compose obt-team-card obt-on-sea' },
        h('p', { class: 'obt-card-label' }, bots.length > 0 ? 'Who is in it' : 'A team is made of bots, and there is none yet.'),
        bots.length > 0 ? who : h('div', { class: 'obt-none' }, h('button', { class: 'btn obt-start obt-to-bot', type: 'button', on: { click: () => this.actions.open({ kind: 'new-bot' }) } }, 'New Bot')),
        h('div', { class: 'stf-foot obt-chips' }, answers, one, h('span', { class: 'stf-spacer' }), h('button', { class: 'btn obt-start obt-create-group', type: 'button', disabled: bots.length === 0, on: { click: create } }, 'Create Bot Team')),
      ),
      h('p', { class: 'obt-note obt-desk-hint obt-on-sea' }, says),
    );
  }

  /** Whether a key, not the pointer, opened the page (it then appears without motion). */
  static instant(): boolean {
    return keyboardDriven();
  }
}
