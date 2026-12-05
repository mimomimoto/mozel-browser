// Orca's bots as Mozel shows them: a bot of Orca's (its record, `bots.list`), its items
// (`bots.items.owner.list`), its activity (`bots.activity`: its schedules and triggers, its waits, its Up next), its
// chats (`bots.chatTree`), its memory (`MEMORY.md` read with `files.read`, `bots.memory.history`), its tidy up
// (`bots.tidyUp.get`) and its groups (`bots.groups.*`), each read into a shape the page and the sidebar draw. Pure: the
// shapes were read from Orca's contracts (src/shared/bot-types.ts, bots/bot-items.ts, bots/bot-activity-schema.ts,
// bots/bot-chat-tree.ts, bots/bot-tidy-up.ts, bots/bot-group-schema.ts in its source) and from frames recorded
// against Orca 1.4.274 (tests/fixtures/orca/bots/). Everything is Orca's: Mozel keeps none of it on disk.

import { PERMISSION_WORDS } from './agent.ts';
import { cardRecordOf, type OrcaCardRecord } from './orca-cards.ts';

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const list = (value: unknown): Rec[] => (Array.isArray(value) ? value.map(rec) : []);
const str = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
const num = (value: unknown, fallback = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const bool = (value: unknown): boolean => value === true;

/** Orca's permission modes of a bot's chats, in Mozel's words (the same four as a chat's). */
export const ORCA_BOT_ACCESS = ['ask', 'accept-edits', 'auto', 'full-access'] as const;
export type OrcaBotAccess = (typeof ORCA_BOT_ACCESS)[number];
/**
 * Each mode in the words the conversation's field says it (its permissions chip, T3 Code's words: "Supervised", …): one
 * vocabulary for a bot's leave on its page, its New bot sheet and its chat.
 */
export const ORCA_BOT_ACCESS_WORDS: Record<OrcaBotAccess, string> = { ask: PERMISSION_WORDS.supervised.name, 'accept-edits': PERMISSION_WORDS['accept-edits'].name, auto: PERMISSION_WORDS.auto.name, 'full-access': PERMISSION_WORDS.full.name };

/** The mascots' own sky blue, Orca's colour for a bot that has none (`DEFAULT_BOT_AVATAR_COLOR`). */
export const ORCA_BOT_SKY = '#b3dbf4';

/** A bot's picture as Orca gives it: an emoji, a picture uploaded in Orca, or one of Orca's mascots (drawn as its tile). */
export type OrcaBotAvatar = { kind: 'emoji'; text: string } | { kind: 'mascot'; id: string; letter: string; colour: string } | { kind: 'picture'; letter: string; colour: string };

export function avatarOf(raw: unknown, name: string, colour: unknown): OrcaBotAvatar {
  const value = str(raw);
  const tile = /^#[0-9a-f]{6}$/i.test(str(colour)) ? str(colour).toLowerCase() : ORCA_BOT_SKY;
  const letter = (name.trim()[0] ?? '?').toUpperCase();
  if (value.startsWith('mascot:')) return { kind: 'mascot', id: value.slice('mascot:'.length), letter, colour: tile };
  if (value.startsWith('upload:')) return { kind: 'picture', letter, colour: tile };
  if (value.trim() !== '' && value.length <= 16) return { kind: 'emoji', text: value.trim() };
  return { kind: 'mascot', id: '', letter, colour: tile };
}


export type OrcaLookAroundEvery = 'every-4h' | 'every-2h' | 'twice-daily' | 'mornings';
export const ORCA_LOOK_AROUND_WORDS: Record<OrcaLookAroundEvery, string> = { 'every-4h': 'Every 4 hours, 8 AM to 8 PM', 'every-2h': 'Every 2 hours, 8 AM to 8 PM', 'twice-daily': 'Twice a day, 8 AM and 1 PM', mornings: 'Each morning at 8 AM' };
export type OrcaTidyEvery = 'night' | 'week';
export const ORCA_TIDY_WORDS: Record<OrcaTidyEvery, string> = { night: 'Each night after 3 AM', week: 'Once a week, after 3 AM' };
export type OrcaItemsStale = 3 | 5 | 7 | 14 | 'never';

/** One of the bot's chats (its Home Chat, another chat, a thread, an automation's run), as Orca's chat tree says it. */
export interface OrcaBotChat {
  /** Orca's session id of the chat, and Mozel's id of its conversation (`orca-<id>`). */
  sessionId: string;
  threadId: string;
  title: string;
  /** Orca's word for where it comes from: `home`, `slack`, `linear`, `github`, `automation`, `side` (a newer one as it is). */
  origin: string;
  live: 'replying' | 'needs-you' | 'idle';
  preview: string;
  lastActiveAt: number;
  closed: boolean;
  workers: Array<{ key: string; title: string; state: string; agent: string; branch: string | null }>;
}

export interface OrcaBot {
  id: string;
  name: string;
  /** Its handle, in what people type to ask it: `@Orca <folder>`. */
  folder: string;
  folderWorkspaceId: string;
  avatar: OrcaBotAvatar;
  /** The colour Orca keeps for its face (`avatarColor`), as it keeps it; null for none (Orca's sky blue). */
  colour: string | null;
  /**
   * The colour chosen for its face in Mozel beyond the four team hues (Colour › Custom…), while Orca still keeps it
   * as its `avatarColor`: main notes which bots the user gave a colour of their own, so that a bot made in Orca with one of
   * Orca's own colours keeps the team hue Mozel gave it before. Absent for every other bot.
   */
  custom?: string;
  agent: string;
  model: string | null;
  access: OrcaBotAccess | null;
  paused: boolean;
  /** Its Home Chat's session (null until first opened). */
  homeSessionId: string | null;
  /** Its open Needs you items that are not stale, as Orca counted them. */
  needsYou: number;
  /** Its Up next suggestions made since the owner last looked. */
  upNextNew: number;
  lookAround: { on: boolean; every: OrcaLookAroundEvery; weekdaysOnly: boolean; focus: string };
  tidyUp: { on: boolean; every: OrcaTidyEvery };
  itemsStale: OrcaItemsStale;
  notifications: { needsPermission: boolean; taskComplete: boolean; couldNotFinish: boolean };
  /** The account links Orca holds for it, only whether each is there (they are made in Orca). */
  links: { slack: number; linear: number; github: boolean; google: boolean; askers: number };
  firstRun: boolean;
  createdAt: number;
  sidebarOrder: number | null;
  /** Its chats as the chat tree read them last (none until read); a closed one (a Home Chat begun anew) among them. */
  chats: OrcaBotChat[];
  /** The projects of Orca's whose skills it is given (`skillProjects`, Orca's repository ids, at most 20). */
  skillProjects: string[];
  /** What Orca keeps of the cards it left in its chats (`acceptedOffers`, `offerAnswers`; shared/orca-cards.ts). */
  cards?: OrcaCardRecord;
}

/**
 * A bot's chats that stand: Orca's chat tree keeps a chat that was closed (the Home Chat there was before New Home Chat,
 * `origin: 'home'` and `closed: true`, last in its order); it is no chat of the bot's any more in Mozel.
 */
export const openChatsOf = (bot: Pick<OrcaBot, 'chats'>): OrcaBotChat[] => bot.chats.filter((chat) => !chat.closed);

const EVERY = new Set(['every-4h', 'every-2h', 'twice-daily', 'mornings']);
const ACCESS = new Set<string>(ORCA_BOT_ACCESS);

/** A bot of `bots.list` (Orca's `BotSchema`), with the counts that came beside the list. */
export function botOf(raw: unknown, counts: { needsYou?: Record<string, unknown>; unseen?: Record<string, unknown> } = {}): OrcaBot | null {
  const b = rec(raw);
  const id = str(b['id']);
  if (!id) return null;
  const name = str(b['name']) || 'Bot';
  const look = rec(b['lookAround']);
  const tidy = rec(b['tidyUp']);
  const launch = rec(b['launch']);
  const notes = rec(b['notifications']);
  const stale = b['itemsStale'];
  const slack = Array.isArray(b['slackApps']) ? b['slackApps'].length : b['slack'] ? 1 : 0;
  const linear = Array.isArray(b['linearWorkspaces']) ? b['linearWorkspaces'].length : b['linear'] ? 1 : 0;
  return {
    id,
    name,
    folder: str(b['folder']),
    folderWorkspaceId: str(b['folderWorkspaceId']),
    avatar: avatarOf(b['avatar'], name, b['avatarColor']),
    colour: /^#[0-9a-f]{6}$/i.test(str(b['avatarColor'])) ? str(b['avatarColor']).toLowerCase() : null,
    agent: str(b['agent']) || 'claude',
    model: str(launch['model']) || null,
    access: ACCESS.has(str(b['permissionMode'])) ? (str(b['permissionMode']) as OrcaBotAccess) : null,
    paused: bool(b['paused']),
    homeSessionId: str(b['chatSessionId']) || null,
    needsYou: num(rec(counts.needsYou)[id]),
    upNextNew: num(rec(counts.unseen)[id]),
    // Absent is on with Orca's defaults (`LOOK_AROUND_DEFAULTS`); tidy up absent is on, each night.
    lookAround: { on: b['lookAround'] === undefined ? true : bool(look['on']), every: EVERY.has(str(look['every'])) ? (str(look['every']) as OrcaLookAroundEvery) : 'every-4h', weekdaysOnly: look['weekdaysOnly'] === undefined ? true : bool(look['weekdaysOnly']), focus: str(look['focus']) },
    tidyUp: { on: b['tidyUp'] === undefined ? true : tidy['on'] !== false, every: str(tidy['every']) === 'week' ? 'week' : 'night' },
    itemsStale: stale === 3 || stale === 5 || stale === 7 || stale === 14 || stale === 'never' ? stale : 5,
    notifications: { needsPermission: notes['needsPermission'] !== false, taskComplete: notes['taskComplete'] !== false, couldNotFinish: notes['couldNotFinish'] !== false },
    links: { slack, linear, github: b['github'] !== null && b['github'] !== undefined, google: bool(b['google']), askers: Array.isArray(b['members']) ? b['members'].length : 0 },
    firstRun: bool(b['firstRun']),
    createdAt: num(b['createdAt']),
    sidebarOrder: typeof b['sidebarOrder'] === 'number' ? b['sidebarOrder'] : null,
    chats: [],
    skillProjects: Array.isArray(b['skillProjects']) ? b['skillProjects'].filter((one): one is string => typeof one === 'string' && one !== '').slice(0, 20) : [],
    cards: cardRecordOf(b),
  };
}

/** The bots of `bots.list` in Orca's sidebar order (a placed bot first, by its place; the rest by when they were made). */
export function botsOf(result: unknown, unseen: unknown = {}): OrcaBot[] {
  const r = rec(result);
  const counts = { needsYou: rec(r['needsYou']), unseen: rec(rec(unseen)['unseen'] ?? unseen) };
  const bots = list(r['bots'])
    .map((raw) => botOf(raw, counts))
    .filter((bot): bot is OrcaBot => bot !== null);
  return bots.sort((a, b) => (a.sidebarOrder ?? Number.MAX_SAFE_INTEGER) - (b.sidebarOrder ?? Number.MAX_SAFE_INTEGER) || a.createdAt - b.createdAt);
}

/** Orca's chat tree of one bot (`bots.chatTree`): its chats, needs-you first then newest, each with its workers. */
export function chatsOf(result: unknown): OrcaBotChat[] {
  return list(rec(result)['chats'])
    .map((c): OrcaBotChat | null => {
      const sessionId = str(c['liveSessionId']) || str(c['chatId']);
      if (!sessionId) return null;
      const live = str(c['live']);
      const workers = [...list(c['running']), ...list(c['finished'])].map((w) => ({ key: str(w['key']), title: str(w['title']), state: str(w['state']), agent: str(w['agent']), branch: str(w['branch']) || null }));
      return { sessionId, threadId: `orca-${sessionId}`, title: str(c['title']) || 'Chat', origin: str(c['origin']) || 'side', live: live === 'replying' || live === 'needs-you' ? live : 'idle', preview: str(c['preview']), lastActiveAt: num(c['lastActiveAt']), closed: bool(c['closed']), workers };
    })
    .filter((chat): chat is OrcaBotChat => chat !== null);
}

// ----- items -----------------------------------------------------------------------------------------

export const ORCA_ITEM_STATUSES = ['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled'] as const;
export type OrcaItemStatus = (typeof ORCA_ITEM_STATUSES)[number];
/** Each status in Orca's own words (its Items list's headings, `bots.items.status.*`). */
export const ORCA_ITEM_WORDS: Record<OrcaItemStatus, string> = { planned: 'Planned', working: 'In progress', waiting: 'Waiting', needs_you: 'Needs you', done: 'Done', canceled: 'Canceled' };

export interface OrcaItemQuestion {
  /** The event the question is (`e41`): an answer names it, so a question asked again meanwhile refuses an old answer. */
  eventId: string;
  text: string;
  gist: string;
  decisions: Array<{ question: string; replies: Array<{ label: string; detail: string; recommended: boolean }>; multi: boolean }>;
}

export interface OrcaItem {
  uid: string;
  number: number;
  botId: string;
  title: string;
  description: string;
  doneMeans: string;
  status: OrcaItemStatus;
  chat: { sessionId: string; kind: string; title: string };
  question: OrcaItemQuestion | null;
  wait: string;
  closeNote: string;
  snoozedUntil: number | null;
  othersLastEventId: string;
  lastEventId: string;
  lastActivityAt: number;
  createdAt: number;
  closedAt: number | null;
  links: Array<{ kind: string; label: string; state: string }>;
}

function questionOf(raw: unknown): OrcaItemQuestion | null {
  const q = rec(raw);
  const eventId = str(q['eventId']);
  if (!eventId) return null;
  const decisions = list(q['decisions']).map((d) => ({
    question: str(d['question']),
    replies: list(d['replies']).map((r) => ({ label: str(r['label']), detail: str(r['detail']), recommended: bool(r['recommended']) })).filter((r) => r.label !== ''),
    multi: bool(d['multi']),
  }));
  const text = str(q['text']);
  return { eventId, text, gist: str(q['gist']) || text.split('\n')[0]!.trim(), decisions };
}

export function itemOf(raw: unknown): OrcaItem | null {
  const i = rec(raw);
  const uid = str(i['uid']);
  const status = str(i['status']) as OrcaItemStatus;
  if (!uid || !ORCA_ITEM_STATUSES.includes(status)) return null;
  const chat = rec(i['chat']);
  const wait = rec(i['wait']);
  return {
    uid,
    number: num(i['number']),
    botId: str(rec(i['owner'])['botId']),
    title: str(i['title']) || 'Item',
    description: str(i['description']),
    doneMeans: str(i['doneMeans']),
    status,
    chat: { sessionId: str(chat['id']), kind: str(chat['kind']), title: str(chat['title']) },
    question: status === 'needs_you' ? questionOf(i['question']) : null,
    wait: str(wait['text']),
    closeNote: str(i['closeNote']),
    snoozedUntil: typeof i['snoozedUntil'] === 'number' ? i['snoozedUntil'] : null,
    othersLastEventId: str(i['othersLastEventId']) || str(i['lastEventId']) || 'e0',
    lastEventId: str(i['lastEventId']) || 'e0',
    lastActivityAt: num(i['lastActivityAt']),
    createdAt: num(i['createdAt']),
    closedAt: typeof i['closedAt'] === 'number' ? i['closedAt'] : null,
    links: list(i['links']).map((l) => ({ kind: str(l['kind']), label: str(l['title']) || str(l['ref']) || str(l['url']) || str(l['path']) || str(l['kind']), state: str(l['state']) })),
  };
}

export interface OrcaItems {
  items: OrcaItem[];
  /** The newest item event the owner has seen (Orca's `itemsSeen`, `e41`). */
  seenEventId: string;
  closedMore: string | null;
}

export function itemsOf(result: unknown): OrcaItems {
  const r = rec(result);
  return { items: list(r['items']).map(itemOf).filter((item): item is OrcaItem => item !== null), seenEventId: str(r['seenEventId']) || 'e0', closedMore: str(r['nextClosedCursor']) || null };
}

export const isOpenItem = (item: Pick<OrcaItem, 'status'>): boolean => item.status !== 'done' && item.status !== 'canceled';
export const isSnoozed = (item: Pick<OrcaItem, 'status' | 'snoozedUntil'>, now: number): boolean => isOpenItem(item) && item.snoozedUntil !== null && item.snoozedUntil > now;

/** One event of an item's view (`bots.items.owner.show`), as its timeline reads it. */
export interface OrcaItemEvent {
  id: string;
  kind: string;
  by: 'bot' | 'owner' | 'orca';
  text: string;
  at: number;
}

export function itemEventsOf(result: unknown): { item: OrcaItem | null; events: OrcaItemEvent[] } {
  const r = rec(result);
  const events = list(r['events']).map((e): OrcaItemEvent => {
    const actor = str(rec(e['actor'])['kind']);
    const data = rec(e['data']);
    const kind = str(e['kind']);
    const status = str(data['to']) || str(data['status']);
    const text = str(data['text']) || str(data['comment']) || (kind === 'status' && status ? `${ORCA_ITEM_WORDS[status as OrcaItemStatus] ?? status}${str(data['reason']) ? `: ${str(data['reason'])}` : ''}` : kind === 'made' ? 'Made' : kind === 'snoozed' ? 'Snoozed' : kind === 'unsnoozed' ? 'Back from a snooze' : kind === 'linked' ? 'Linked' : kind === 'edited' ? 'Edited' : '');
    return { id: str(e['id']), kind, by: actor === 'owner' ? 'owner' : actor === 'orca' ? 'orca' : 'bot', text, at: num(e['at']) };
  });
  return { item: itemOf(r['item']), events };
}

// ----- activity: schedules, triggers, waits, Up next ---------------------------------------------------

export interface OrcaSchedule {
  id: string;
  name: string;
  enabled: boolean;
  /** Its rule in words ("Weekdays at 09:00"), or the trigger's ("When a pull request opens on GitHub"). */
  when: string;
  rrule: string;
  nextRunAt: number | null;
  /** A trigger: an event of another service starts it; a schedule: the clock does. */
  trigger: boolean;
  /** A one-shot wait (Orca's `once`) rather than something that comes again. */
  once: boolean;
  failing: boolean;
  lastRun: { status: string; at: number } | null;
}

export interface OrcaSuggestion {
  id: string;
  title: string;
  why: string;
  ask: string;
  link: string;
  createdAt: number;
  /** Made since the owner last looked at the bot's Up next (Orca's `seenAt`). */
  fresh: boolean;
}

export interface OrcaActivity {
  schedules: OrcaSchedule[];
  waits: OrcaSchedule[];
  upNext: { suggestions: OrcaSuggestion[]; lastLookedAt: number | null; nextAt: number | null; running: boolean; error: string } | null;
  workers: Array<{ key: string; title: string; state: string }>;
}

const WEEKDAYS: Record<string, string> = { MO: 'Mondays', TU: 'Tuesdays', WE: 'Wednesdays', TH: 'Thursdays', FR: 'Fridays', SA: 'Saturdays', SU: 'Sundays' };
const SOURCE_WORDS: Record<string, string> = { slack: 'Slack', github: 'GitHub', linear: 'Linear', gmail: 'Gmail', calendar: 'a calendar', webhook: 'a webhook' };
/** The day Orca's event-only automations carry as their start (`EVENT_ONLY_SCHEDULE`): never by the clock. */
export const ORCA_EVENT_ONLY = { rrule: 'FREQ=DAILY;BYHOUR=0;BYMINUTE=0', dtstart: Date.UTC(9999, 0, 1) } as const;

/** A schedule's rule in words, for the rules Mozel makes and the usual ones Orca's bots make (daily, weekdays, a weekday, hourly). */
export function ruleWords(rrule: string): string {
  const parts = new Map(rrule.split(';').map((part) => part.split('=') as [string, string]));
  const freq = parts.get('FREQ') ?? '';
  const hour = Number(parts.get('BYHOUR') ?? '0');
  const minute = Number(parts.get('BYMINUTE') ?? '0');
  const at = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const days = (parts.get('BYDAY') ?? '').split(',').filter(Boolean);
  const interval = Number(parts.get('INTERVAL') ?? '1');
  if (freq === 'HOURLY') return interval > 1 ? `Every ${interval} hours` : 'Every hour';
  if (freq === 'MINUTELY') return `Every ${interval} minutes`;
  if (freq === 'DAILY') return interval > 1 ? `Every ${interval} days at ${at}` : `Every day at ${at}`;
  if (freq === 'WEEKLY') {
    if (days.join(',') === 'MO,TU,WE,TH,FR') return `Weekdays at ${at}`;
    if (days.length === 1 && WEEKDAYS[days[0]!]) return `${WEEKDAYS[days[0]!]} at ${at}`;
    if (days.length > 0) return `${days.map((day) => (WEEKDAYS[day] ?? day).slice(0, 3)).join(', ')} at ${at}`;
    return `Every week at ${at}`;
  }
  if (freq === 'MONTHLY') return `Every month at ${at}`;
  return rrule;
}

/** A trigger in words: "When Slack says message" with the event as Orca names it, readable. */
export function triggerWords(on: unknown): string {
  const first = list(on)[0];
  if (!first) return '';
  const source = SOURCE_WORDS[str(first['source'])] ?? str(first['source']);
  const event = str(first['event']).replace(/[_.]/g, ' ').trim();
  const more = list(on).length > 1 ? ` and ${list(on).length - 1} more` : '';
  return `When ${source} ${event ? `has ${event === 'pr opened' ? 'a pull request opened' : event}` : 'says so'}${more}`;
}

/** The rule Mozel makes for a schedule chosen in its words: every day, weekdays, or one weekday, at a time. */
export function ruleOf(choice: { every: 'day' | 'weekdays' | 'weekday'; day?: string; hour: number; minute: number }): string {
  const at = `BYHOUR=${Math.max(0, Math.min(23, Math.round(choice.hour)))};BYMINUTE=${Math.max(0, Math.min(59, Math.round(choice.minute)))}`;
  if (choice.every === 'day') return `FREQ=DAILY;${at}`;
  if (choice.every === 'weekdays') return `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;${at}`;
  const day = choice.day && WEEKDAYS[choice.day] ? choice.day : 'MO';
  return `FREQ=WEEKLY;BYDAY=${day};${at}`;
}

function scheduleOf(row: Rec): OrcaSchedule | null {
  const a = rec(row['automation'] ?? row);
  const id = str(a['id']);
  if (!id) return null;
  const trigger = list(a['on']).length > 0;
  const last = rec(row['lastRun']);
  const dtstart = num(a['dtstart']);
  return {
    id,
    name: str(a['name']) || 'Automation',
    enabled: a['enabled'] !== false,
    when: trigger ? triggerWords(a['on']) : a['once'] ? 'Once' : ruleWords(str(a['rrule'])),
    rrule: str(a['rrule']),
    nextRunAt: trigger || dtstart >= ORCA_EVENT_ONLY.dtstart ? null : typeof a['nextRunAt'] === 'number' ? a['nextRunAt'] : null,
    trigger,
    once: a['once'] !== undefined && a['once'] !== null,
    failing: bool(row['failing']),
    lastRun: str(last['status']) ? { status: str(last['status']), at: num(last['at']) } : null,
  };
}

export function activityOf(result: unknown): OrcaActivity {
  const a = rec(rec(result)['activity'] ?? result);
  const up = a['upNext'] === undefined ? null : rec(a['upNext']);
  const state = rec(up?.['state']);
  const seenAt = num(state['seenAt']);
  return {
    schedules: list(a['automations']).map(scheduleOf).filter((one): one is OrcaSchedule => one !== null),
    waits: list(a['waits']).map(scheduleOf).filter((one): one is OrcaSchedule => one !== null),
    upNext: up
      ? {
          suggestions: list(up['items']).map((s) => ({ id: str(s['id']), title: str(s['title']), why: str(s['why']), ask: str(s['ask']), link: str(s['link']), createdAt: num(s['createdAt']), fresh: num(s['createdAt']) > seenAt })).filter((s) => s.id !== ''),
          lastLookedAt: typeof state['lastLookedAt'] === 'number' ? state['lastLookedAt'] : null,
          nextAt: typeof state['nextAt'] === 'number' ? state['nextAt'] : null,
          running: bool(state['running']),
          error: str(state['error']),
        }
      : null,
    workers: list(a['workers']).map((w) => ({ key: str(w['key']), title: str(w['title']), state: str(w['dot']) })),
  };
}

// ----- memory and tidy up ------------------------------------------------------------------------------

/** The how-to line a new bot's `MEMORY.md` starts with, which is no fact (Orca's `BOT_MEMORY_SEED_INTRO`). */
const MEMORY_SEED_INTRO = 'One line per fact, newest first. Longer notes go in memory/<topic>.md.';
const NOT_A_FACT = /^(?:#{1,6}(?:\s|$)|\||<!--|[\s*_=:-]+$)/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const DATED = /^(\d{4}-\d{2}-\d{2})(?:\s*[:–—-]\s*|\s+)(.*)$/;
const SOURCE = ' · from: ';

/**
 * `MEMORY.md`'s facts as Orca reads them (`parseBotMemoryFacts`): every line with words in it but headings, table rows,
 * comments, rules and what stands in a code fence; a list line's marker and its date (`2026-11-25 …`) kept apart, and
 * the chat it came from (` · from: …`) cut off. `text` is what Orca's edit and forget name the fact by.
 */
export function factsOf(text: string): Array<{ text: string; date: string; source: string }> {
  const out: Array<{ text: string; date: string; source: string }> = [];
  let open: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const fence = FENCE.exec(raw)?.[1];
    if (fence && (open === null || (fence[0] === open[0] && fence.length >= open.length && raw.trim() === fence))) {
      open = open === null ? fence : null;
      continue;
    }
    if (open !== null) continue;
    const plain = raw.trim();
    if (plain === '' || plain === MEMORY_SEED_INTRO || NOT_A_FACT.test(plain)) continue;
    const body = (/^\s*[-*]\s+(.*)$/.exec(raw)?.[1] ?? plain).trim();
    if (!body) continue;
    const dated = DATED.exec(body);
    const words = dated ? dated[2]!.trim() : body;
    const at = words.lastIndexOf(SOURCE);
    out.push({ text: at > 0 ? words.slice(0, at).trim() : words, date: dated?.[1] ?? '', source: at > 0 ? words.slice(at + SOURCE.length).trim() : '' });
  }
  return out;
}

export interface OrcaMemoryChange {
  id: string;
  at: number;
  /** Who changed it: the owner, the bot in one of its chats, a tidy up. */
  by: string;
  says: string;
  /** Undo can still take it back (Orca's `undoable`). */
  undoable: boolean;
}

export function memoryHistoryOf(result: unknown): OrcaMemoryChange[] {
  // Orca's rows (`bots.memory.history`): who (`by`: the owner, a chat, the bot, a tidy up, an undo), the lines added and
  // removed (`change`), and whether Undo can still take it back (`undoable`).
  return list(rec(result)['rows']).map((row) => {
    const by = rec(row['by']);
    const kind = str(by['kind']);
    const change = rec(row['change']);
    const line = (one: Rec): string => factsOf(str(one['line']))[0]?.text ?? str(one['line']).replace(/^\s*[-*]\s+/, '');
    const added = list(change['added']).map(line).filter(Boolean);
    const removed = list(change['removed']).map(line).filter(Boolean);
    const says = [...added.map((words) => `Added “${words}”`), ...removed.map((words) => `Took out “${words}”`)].join(' · ') || 'Changed';
    const who = kind === 'owner' ? 'You' : kind === 'tidy-up' ? 'Tidy up' : kind === 'undo' ? 'Undo' : str(row['chat']) || 'The bot';
    return { id: str(row['id']), at: num(row['at']), by: who, says, undoable: row['undoable'] === true };
  });
}

export interface OrcaTidyUp {
  on: boolean;
  every: OrcaTidyEvery;
  running: boolean;
  last: { rowId: string | null; at: number; changes: number; learned: string[]; replaced: string[]; moved: number; merged: number; undone: boolean } | null;
  error: string;
  turnedOff: string;
}

export function tidyUpOf(result: unknown): OrcaTidyUp {
  const t = rec(rec(result)['tidyUp'] ?? result);
  const setting = rec(t['setting']);
  const last = t['last'] ? rec(t['last']) : null;
  const words = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []);
  let summary: OrcaTidyUp['last'] = null;
  if (last) {
    const learned = words(last['learned']);
    const replaced = words(last['replaced']);
    const filed = list(last['filed']).reduce((sum, f) => sum + num(f['count']), 0);
    const moved = num(last['moved']);
    const merged = num(last['merged']);
    // Orca's `tidyUpChangeCount`: every fact learned, replaced or filed, every line moved, every repeat merged.
    summary = { rowId: str(last['rowId']) || null, at: num(last['at']), changes: learned.length + replaced.length + filed + moved + merged, learned, replaced, moved, merged, undone: bool(last['undone']) };
  }
  return {
    on: setting['on'] !== false,
    every: str(setting['every']) === 'week' ? 'week' : 'night',
    running: bool(t['running']),
    last: summary,
    error: str(t['error']),
    turnedOff: str(t['turnedOff']),
  };
}

// ----- groups ------------------------------------------------------------------------------------------

/**
 * Who answers a post in a room nobody is named in (Orca's `BotGroupReplyMode`, bots/bot-group-schema.ts): every member
 * (`all`), one bot (`bot`, the others only when named), or only the bots named with `@` (`mentions`). A newer kind is
 * kept as Orca says it.
 */
export type OrcaReplyMode = 'all' | 'bot' | 'mentions';

export interface OrcaBotGroup {
  id: string;
  name: string;
  revision: number;
  botIds: string[];
  replyMode: string;
  /** The bot that answers when the mode is `bot`; null otherwise. */
  replyBot: string | null;
  threads: Array<{ id: string; title: string }>;
  /** Each member's own session in the room (`bot-group-member-…`): a chat of it opened in Mozel stands under the group. */
  sessions: string[];
  /** Which bot each of those sessions is (the room's members and each thread's). */
  members: Array<{ botId: string; sessionId: string }>;
}

export function groupsOf(result: unknown): OrcaBotGroup[] {
  return list(rec(result)['groups'])
    .map((g): OrcaBotGroup | null => {
      const id = str(g['id']);
      if (!id) return null;
      // Orca's reply mode is an object (`{kind: 'bot', botId}`: one bot answers first; `{kind: 'all'}`); its kind is kept.
      const mode = g['replyMode'];
      return { id, name: str(g['name']) || 'Group', revision: num(g['revision'], 1), botIds: list(g['members']).map((m) => str(m['botId']) || str(m['id'])).filter(Boolean), replyMode: str(rec(mode)['kind']) || str(mode) || 'all', replyBot: str(rec(mode)['kind']) === 'bot' ? str(rec(mode)['botId']) || null : null, threads: list(g['threads']).map((t) => ({ id: str(t['id']), title: str(t['title']) || str(t['name']) || 'Thread' })), sessions: [...list(g['members']), ...list(g['threads']).flatMap((t) => list(t['members']))].map((m) => str(m['sessionId'])).filter(Boolean), members: [...list(g['members']), ...list(g['threads']).flatMap((t) => list(t['members']))].map((m) => ({ botId: str(m['botId']), sessionId: str(m['sessionId']) })).filter((m) => m.botId !== '' && m.sessionId !== '') };
    })
    .filter((g): g is OrcaBotGroup => g !== null);
}

/**
 * One member's turn on a post (Orca's `BotGroupTurnSchema`): its bot, its own session, and its finished reply once the
 * turn ended (`reply`, saved by Orca when it ends: null when it ended without words; absent while it runs, and on turns
 * Orca saved before it kept replies).
 */
export interface OrcaGroupTurn {
  botId: string;
  name: string;
  sessionId: string;
  /** Its finished words; null when the turn ended without any; undefined while it runs (or Orca kept none). */
  reply: string | null | undefined;
  /** Why it could not answer, in Orca's words; '' when it could. */
  error: string;
}

export interface OrcaGroupMessage {
  id: string;
  sequence: number;
  /** The owner's own words, or a bot's (its id and name). */
  by: { kind: 'owner' } | { kind: 'bot'; id: string; name: string };
  text: string;
  at: number;
  /** The turns the post started, one per member it reached, in Orca's order. */
  turns: OrcaGroupTurn[];
}

export function groupRoomOf(result: unknown): { group: OrcaBotGroup | null; messages: OrcaGroupMessage[]; working: string[] } {
  const r = rec(result);
  const group = groupsOf({ groups: [r['group']] })[0] ?? null;
  const messages = list(r['messages'])
    .map((m) => {
      const author = rec(m['author']);
      const turns = list(m['turns']).map((t): OrcaGroupTurn => ({ botId: str(t['botId']), name: str(t['botName']), sessionId: str(t['sessionId']), reply: typeof t['reply'] === 'string' ? t['reply'] : t['reply'] === null ? null : undefined, error: str(t['error']) }));
      return { id: str(m['id']), sequence: num(m['sequence']), by: str(author['kind']) === 'bot' ? { kind: 'bot' as const, id: str(author['id']), name: str(author['name']) } : { kind: 'owner' as const }, text: str(m['text']), at: num(m['createdAt']), turns: turns.filter((t) => t.botId !== '') };
    })
    .sort((a, b) => a.sequence - b.sequence);
  const working = list(r['turns'])
    .filter((t) => /running|working|replying/.test(str(t['state']) || str(t['status'])))
    .map((t) => str(t['botId']) || str(rec(t['member'])['botId']))
    .filter(Boolean);
  return { group, messages, working };
}

// ----- what the window is told -------------------------------------------------------------------------

/** What the sidebar draws of Orca's bots: whether there are any to draw, and each bot's and group's row. */
export interface OrcaBotsView {
  /** Orca is linked and connected, and its Bots switch is on. */
  on: boolean;
  /** Orca's own Bots switch (off, Orca lists none and makes none). */
  enabled: boolean;
  bots: OrcaBot[];
  groups: OrcaBotGroup[];
  /**
   * The lines of the bots' chats and room turns as the link follows them (what each does now, what it asks): a bot's chat
   * stands in no project, so the window's list of conversations does not carry it (main/orca/bots-ipc.ts `withLines`).
   */
  lines?: BotChatLine[];
}

export const NO_BOTS: OrcaBotsView = { on: false, enabled: false, bots: [], groups: [] };

// ----- tools and skills (Orca 1.4.284's `bots.tools.*` and `bots.skillProjects.scan`, read in its bundle) ----------

/** One of a bot's own tools (an MCP server of its own), as `bots.tools.list` presents it. */
export interface OrcaBotTool {
  name: string;
  /** What starts it: its address, or its command and arguments (never its saved values). */
  detail: string;
  /** Reached over the network (an address), rather than started on this Mac. */
  remote: boolean;
  /** Its sign-in, for one that signs in (done in Orca): signed in, not, or ended. */
  signIn: 'signed-in' | 'signed-out' | 'lost' | null;
}

export interface OrcaBotTools {
  /** The agent the tools are for (a tool is set up in that agent's own form). */
  agent: string;
  own: OrcaBotTool[];
  /** What its agent has already (the user's own MCP servers and plugins of that program): read only here. */
  inherited: Array<{ name: string; plugin: boolean }>;
  /** Orca's "Your MCP servers" for this bot, only where Orca offers it (its MCP servers turned on); null where it does not. */
  hostMcpServers: boolean | null;
}

export function toolsOf(result: unknown): OrcaBotTools {
  const r = rec(result);
  const signIn = (value: unknown): OrcaBotTool['signIn'] => {
    const state = str(rec(value)['state']);
    return state === 'signed-in' || state === 'signed-out' || state === 'lost' ? state : null;
  };
  return {
    agent: str(r['agent']) || 'claude',
    own: list(r['own'])
      .map((t) => ({ name: str(t['name']), detail: str(t['detail']), remote: bool(t['remote']), signIn: signIn(t['signIn']) }))
      .filter((t) => t.name !== ''),
    inherited: list(r['inherited'])
      .map((t) => ({ name: str(t['name']), plugin: bool(t['plugin']) }))
      .filter((t) => t.name !== ''),
    hostMcpServers: typeof r['hostMcpServers'] === 'boolean' ? r['hostMcpServers'] : null,
  };
}

export interface OrcaSkill {
  name: string;
  description: string;
}

export interface OrcaBotSkills {
  /** Its own skills, in its home (where Orca reads them, `skillsDir`). */
  own: { skillsDir: string; skills: OrcaSkill[] } | null;
  /** Each project linked to it, with the skills Orca read in that project's own folder. */
  projects: Array<{ repoId: string; name: string; status: 'local' | 'remote' | 'missing'; skills: OrcaSkill[] }>;
}

export function skillsOf(result: unknown): OrcaBotSkills {
  const r = rec(result);
  const skills = (value: unknown): OrcaSkill[] => list(value).map((s) => ({ name: str(s['name']), description: str(s['description']) })).filter((s) => s.name !== '');
  const own = r['own'] === undefined ? null : { skillsDir: str(rec(r['own'])['skillsDir']), skills: skills(rec(r['own'])['skills']) };
  const statusOf = (value: string): OrcaBotSkills['projects'][number]['status'] => (value === 'remote' || value === 'missing' ? value : 'local');
  return {
    own,
    projects: list(r['projects'])
      .map((p) => ({ repoId: str(p['repoId']), name: str(p['name']) || str(p['repoId']), status: statusOf(str(p['status'])), skills: skills(p['skills']) }))
      .filter((p) => p.repoId !== ''),
  };
}

/** A bot's whole page: what the page shows below its head, each part read from Orca when the page asks. */
export interface OrcaBotPage {
  bot: OrcaBot;
  items: OrcaItems;
  activity: OrcaActivity;
  chats: OrcaBotChat[];
  soul: string;
  facts: Array<{ text: string; date: string; source: string }>;
  history: OrcaMemoryChange[];
  tidyUp: OrcaTidyUp;
  /** Orca's agents a bot can be (`bots.agentChoices`), and the models of the bot's own agent (its catalog). */
  agents: string[];
  models: Array<{ id: string; label: string }>;
  /** Orca's worktrees a bot could take over, by name (not its own). */
  workspaces: Array<{ id: string; name: string; project: string }>;
  /** Its own tools and its agent's (null: not read). */
  tools: OrcaBotTools | null;
  /** Its own skills and its linked projects' (null: not read). */
  skills: OrcaBotSkills | null;
  /** Orca's projects whose skills it may be given (Link a Project), by Orca's id and name. */
  projects: Array<{ id: string; name: string }>;
  /** What of the page could not be read, in Orca's words. */
  missing: string[];
}

/** Whose a chat is, by Mozel's id of it: a bot's id, or `group:<id>` for a group member's session; none for the rest. */
export function botChatOwners(view: OrcaBotsView): Map<string, string> {
  const out = new Map<string, string>();
  for (const bot of view.bots) {
    if (bot.homeSessionId) out.set(`orca-${bot.homeSessionId}`, bot.id);
    // (A chat Orca closed, the Home Chat before New Home Chat among them, is nobody's: its tab goes.)
    for (const chat of openChatsOf(bot)) out.set(chat.threadId, bot.id);
  }
  for (const group of view.groups) for (const session of group.sessions) out.set(`orca-${session}`, `group:${group.id}`);
  return out;
}

// ----- faces --------------------------------------------------------------------------------------------

/**
 * Mozel's first four team hues as Orca can keep them for a bot's face (`avatarColor`, any `#rrggbb`): by night and by
 * day. The tokens `--team-0` to `--team-3` (tokens.css) and renderer/lib/team-hue.ts carry the same values. Agents' marks
 * go on to eight; a bot's face keeps the four, the ones that stay apart (colour-blind eyes too) on the right sidebar's
 * ground in both looks.
 */
export const TEAM_HEX: ReadonlyArray<{ night: string; day: string }> = [
  { night: '#5aac47', day: '#297d0f' },
  { night: '#3d73b6', day: '#3280dd' },
  { night: '#ac78e3', day: '#733ea4' },
  { night: '#bf4a7f', day: '#c65085' },
];

/** Whether a colour is one of the four team hues (by night or by day), as New Bot and a bot's settings keep them. */
export function isTeamHex(colour: string | null | undefined): boolean {
  return typeof colour === 'string' && TEAM_HEX.some((one) => one.night === colour || one.day === colour);
}

/**
 * A bot's face as Mozel draws it: one of the four team hues, or the colour the user chose for it (`colour`; its
 * `hue` is then the team hue nearest to it, for what has only the four), and the letters that tell it from the other bots.
 */
export interface BotFace {
  hue: number;
  letters: string;
  colour: string | null;
}

/** The team hue nearest to a colour (by night), for a custom face where only the four can be drawn. */
function nearestHue(colour: string): number {
  const rgb = (hex: string): number[] => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const at = rgb(colour);
  const far = TEAM_HEX.map((one) => rgb(one.night).reduce((sum, v, i) => sum + (v - at[i]!) ** 2, 0));
  return far.indexOf(Math.min(...far));
}

const wordsOfName = (name: string): string[] => name.split(/[\s_\-·.]+/).filter((word) => /\p{L}|\p{N}/u.test(word));

/**
 * Every bot's face: its hue is the team colour Orca keeps for it when it is one of the four
 * (chosen on New bot, or pressed on its page), else the next hue no bot holds yet, in the sidebar's order (round again
 * past four); its letters come from the word of its name that no other bot has ("Study Scout" beside "Study Scribe" is
 * Scout), one letter, or two where another bot's word starts with the same one (Scout is Sc, Scribe is Sr).
 */
export function botFaces(bots: ReadonlyArray<Pick<OrcaBot, 'id' | 'name' | 'colour' | 'custom'>>): Map<string, BotFace> {
  const hueOf = (colour: string | null): number => (colour === null ? -1 : TEAM_HEX.findIndex((one) => one.night === colour || one.day === colour));
  const held = new Set(bots.map((bot) => hueOf(bot.colour)).filter((hue) => hue >= 0));
  const free = [0, 1, 2, 3].filter((hue) => !held.has(hue));
  let next = 0;
  const hues = new Map<string, number>();
  const customOf = (bot: Pick<OrcaBot, 'custom'>): string | null => (bot.custom && /^#[0-9a-f]{6}$/.test(bot.custom) && !isTeamHex(bot.custom) ? bot.custom : null);
  for (const bot of bots) {
    const own = hueOf(bot.colour);
    const custom = customOf(bot);
    if (own >= 0) hues.set(bot.id, own);
    else if (custom) hues.set(bot.id, nearestHue(custom));
    else {
      const pool = free.length > 0 && next < free.length ? free : [0, 1, 2, 3];
      hues.set(bot.id, pool[(next < free.length ? next : next - free.length) % pool.length]!);
      next += 1;
    }
  }
  // The word that tells each bot apart: the first word of its name no other bot's name has.
  const words = bots.map((bot) => {
    const own = wordsOfName(bot.name);
    const others = new Set(bots.filter((one) => one.id !== bot.id).flatMap((one) => wordsOfName(one.name).map((word) => word.toLowerCase())));
    return own.find((word) => !others.has(word.toLowerCase())) ?? own[0] ?? (bot.name.trim() || '?');
  });
  const firsts = words.map((word) => [...word][0]?.toUpperCase() ?? '?');
  const out = new Map<string, BotFace>();
  const taken = new Set<string>();
  bots.forEach((bot, index) => {
    const word = words[index]!;
    const first = firsts[index]!;
    let letters = first;
    if (firsts.filter((one) => one === first).length > 1) {
      // Two letters: the first, and the next of its word that makes a pair no bot before it has.
      const rest = [...word.slice(first.length)].filter((ch) => /\p{L}|\p{N}/u.test(ch)).map((ch) => ch.toLowerCase());
      letters = rest.map((ch) => `${first}${ch}`).find((pair) => !taken.has(pair)) ?? `${first}${rest[0] ?? ''}`;
    }
    taken.add(letters);
    out.set(bot.id, { hue: hues.get(bot.id)!, letters, colour: customOf(bot) });
  });
  return out;
}

/** The hue the next new bot is given: the first no bot holds, else the one fewest bots hold. */
export function freeHue(bots: ReadonlyArray<Pick<OrcaBot, 'id' | 'name' | 'colour' | 'custom'>>): number {
  const faces = botFaces(bots);
  const counts = [0, 0, 0, 0];
  // A bot in a colour of its own holds none of the four.
  for (const face of faces.values()) if (face.colour === null) counts[face.hue] = (counts[face.hue] ?? 0) + 1;
  return counts.indexOf(Math.min(...counts));
}

// ----- a room's words ----------------------------------------------------------------------------------

/** How a room answers, in a few words for its head ("Everyone answers", "Scout answers first", "Answers when named"). */
export function replyWords(group: Pick<OrcaBotGroup, 'replyMode' | 'replyBot'>, nameOf: (botId: string) => string | null): string {
  if (group.replyMode === 'all') return 'Everyone answers';
  if (group.replyMode === 'mentions') return 'Answers when named';
  if (group.replyMode === 'bot') {
    const name = group.replyBot ? nameOf(group.replyBot) : null;
    return name ? `${name} answers first` : 'One answers';
  }
  return '';
}

// ----- what a bot does now ------------------------------------------------------------------------------

/** What the window knows of one of a bot's chats beyond Orca's chat tree: the conversation's own line (ThreadSummary). */
export interface BotChatLine {
  id: string;
  status: string;
  doing: string;
  workingSince: number | null;
  ask: { kind: string; title: string; detail: string; tool?: string; what?: string } | null;
}

export interface BotNow {
  /** `asks`: a chat of it waits on the user; `working`: one is at work; else at rest (`paused`, `setup`, `idle`). */
  state: 'asks' | 'working' | 'paused' | 'setup' | 'idle';
  /** Its row's second line, in Orca's and the conversation's own words. */
  line: string;
  /** What waits on the user: its Needs you items and its chats that wait on an answer. */
  waits: number;
}

/** A bot's own file it writes to know itself (Orca's `SOUL.md`, `MEMORY.md` in its home), by a path or a file's name. */
export function botFileOf(text: string): 'soul' | 'memory' | null {
  const name = /(?:^|[\\/\s"'`])((?:SOUL|MEMORY)\.md)\b/i.exec(text)?.[1]?.toUpperCase() ?? (/^(?:SOUL|MEMORY)\.md$/i.test(text.trim()) ? text.trim().toUpperCase() : null);
  return name === 'SOUL.MD' ? 'soul' : name === 'MEMORY.MD' ? 'memory' : null;
}

/**
 * A write a bot asks leave for to its own soul or memory (Orca's `SOUL.md`, `MEMORY.md`), read from the request Orca
 * passes on (a Write's `{ file_path, content }`, an Edit's `old_string` and `new_string`, as JSON in its detail): which
 * file, and the words it would write, or the lines it would change. Null for any other request.
 */
export function botWriteOf(request: { title: string; detail: string; what?: string }): { file: 'soul' | 'memory'; text: string; removed: string; added: string } | null {
  let input: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(request.detail);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed as Record<string, unknown>;
  } catch {
    /* the detail is words, not a call's input */
  }
  const path = typeof input['file_path'] === 'string' ? input['file_path'] : typeof input['path'] === 'string' ? input['path'] : '';
  const file = botFileOf(path) ?? botFileOf(request.what ?? '') ?? botFileOf(request.title);
  if (file === null) return null;
  const text = typeof input['content'] === 'string' ? input['content'] : '';
  const removed = typeof input['old_string'] === 'string' ? input['old_string'] : '';
  const added = typeof input['new_string'] === 'string' ? input['new_string'] : '';
  return { file, text: text || (removed === '' ? added : ''), removed: text ? '' : removed, added: text ? '' : added };
}

/** The head of such a request in the bot's words: "Critic wants to write down what it is for". */
export function botWriteWords(name: string, file: 'soul' | 'memory'): string {
  return file === 'soul' ? `${name} wants to write down what it is for` : `${name} wants to write down what it remembers`;
}

/** What a bot asks of the user, as its row and its chat say it: in its own words for its soul and its memory. */
export function botAskWords(ask: NonNullable<BotChatLine['ask']>): string {
  if (ask.kind === 'permission') {
    const file = botFileOf(ask.what ?? '') ?? botFileOf(ask.title) ?? botFileOf(ask.detail);
    if (file === 'soul') return 'write down what it is for?';
    if (file === 'memory') return 'write down what it remembers?';
    if (ask.title === '' && ask.detail === '' && !ask.what) return '';
    if (ask.tool === 'command') return `run ${ask.detail || 'a command'}?`;
    if (ask.tool === 'edit') return `change ${ask.what || ask.title}?`;
    return `${ask.title || 'a permission'}?`;
  }
  return ask.title || 'a question';
}

/**
 * What a bot does now, from Orca's chat tree (each chat's `live`) and the conversation's own line of each chat Mozel
 * follows: what waits on the user first ("Asks: write down what it is for?"), then its Needs you items, then what it
 * does ("Writing hello.txt · 31s"), then why it rests. The row's order never moves by it.
 */
export function botNow(bot: Pick<OrcaBot, 'homeSessionId' | 'chats' | 'needsYou' | 'paused' | 'firstRun'>, lines: ReadonlyArray<BotChatLine>, now = Date.now()): BotNow {
  const chats = openChatsOf(bot);
  const ids = new Set([bot.homeSessionId ? `orca-${bot.homeSessionId}` : '', ...chats.map((chat) => chat.threadId)].filter(Boolean));
  const mine = lines.filter((line) => ids.has(line.id));
  const asking = mine.filter((line) => line.ask !== null);
  // A chat Orca says waits, that Mozel follows no line of: it waits all the same.
  // One Mozel follows is told by its line alone: Orca's chat tree is read when Orca says a bot changed, which an answered
  // approval need not be, so the tree's "needs-you" (or "replying") can outlive the answer and would keep "Asks you" on
  // the row (its row opens the Home Chat at once, so the tree is read while it asks).
  const followed = new Set(mine.map((line) => line.id));
  const unfollowed = chats.filter((chat) => !followed.has(chat.threadId));
  const waitingChats = unfollowed.filter((chat) => chat.live === 'needs-you').length;
  const waits = bot.needsYou + asking.length + waitingChats;
  const words = asking.length > 0 ? botAskWords(asking[0]!.ask!) : '';
  if (asking.length > 0) return { state: 'asks', line: words ? `Asks: ${words}` : 'Asks you', waits };
  if (waitingChats > 0) return { state: 'asks', line: 'Asks you', waits };
  if (bot.needsYou > 0) return { state: 'asks', line: `Needs you · ${bot.needsYou}`, waits };
  if (bot.paused) return { state: 'paused', line: 'Paused', waits };
  const working = mine.find((line) => line.status === 'working' || line.status === 'running');
  if (working || unfollowed.some((chat) => chat.live === 'replying')) {
    const since = working?.workingSince ?? null;
    const secs = since !== null ? Math.max(0, Math.round((now - since) / 1000)) : null;
    const doing = working?.doing.trim() || 'Replying';
    return { state: 'working', line: secs !== null && secs >= 1 ? `${doing} · ${secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m`}` : doing, waits };
  }
  const home = chats.find((chat) => chat.origin === 'home') ?? chats[0];
  if (bot.firstRun && !home?.preview) return { state: 'setup', line: 'Getting set up', waits };
  return { state: 'idle', line: home?.preview.split('\n')[0]?.trim() ?? '', waits };
}

/** Orca's rule's summary of its bots: which are at work and which ask, and in words ("3 at work · 2 ask"). */
export function botsSummary(bots: ReadonlyArray<Pick<OrcaBot, 'id'>>, nows: ReadonlyMap<string, BotNow>): { working: string[]; asking: string[]; words: string } {
  // At work: a chat of it runs, or stopped in a turn to ask (Needs you items alone are not work under way).
  const atWork = (now: BotNow | undefined): boolean => now?.state === 'working' || (now?.state === 'asks' && now.line.startsWith('Asks'));
  const working = bots.filter((bot) => atWork(nows.get(bot.id))).map((bot) => bot.id);
  const asking = bots.filter((bot) => nows.get(bot.id)?.state === 'asks').map((bot) => bot.id);
  const words = working.length === 0 && asking.length === 0 ? '' : [working.length > 0 ? `${working.length} at work` : '', asking.length > 0 ? `${asking.length} ask` : ''].filter(Boolean).join(' · ');
  return { working, asking, words };
}

/** The bot a chat is of (its Home Chat, another chat of it, its turn in a room) and the chat's own name; null for any other. */
export function botOfChat(view: OrcaBotsView, threadId: string): { bot: OrcaBot; chat: string } | null {
  for (const bot of view.bots) {
    if (bot.homeSessionId !== null && threadId === `orca-${bot.homeSessionId}`) return { bot, chat: 'Home Chat' };
    const chat = openChatsOf(bot).find((one) => one.threadId === threadId);
    if (chat) return { bot, chat: chat.origin === 'home' ? 'Home Chat' : chat.title };
  }
  for (const group of view.groups) {
    const member = group.members.find((one) => threadId === `orca-${one.sessionId}`);
    const bot = member ? view.bots.find((one) => one.id === member.botId) : undefined;
    if (bot) return { bot, chat: group.name };
  }
  return null;
}

/** A bot's line under its name in the sidebar, in Orca's words: what waits on the user first, then what it does. */
export function botLine(bot: Pick<OrcaBot, 'paused' | 'needsYou' | 'chats' | 'firstRun'>): string {
  if (bot.needsYou > 0) return `Needs you · ${bot.needsYou}`;
  if (bot.paused) return 'Paused';
  const chats = openChatsOf(bot);
  const home = chats.find((chat) => chat.origin === 'home') ?? chats[0];
  if (chats.some((chat) => chat.live === 'replying')) return 'Replying';
  if (chats.some((chat) => chat.live === 'needs-you')) return 'Asks you';
  if (bot.firstRun && !home?.preview) return 'Getting set up';
  return home?.preview.split('\n')[0]?.trim() ?? '';
}
