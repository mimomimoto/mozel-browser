// Orca's bots as Mozel shows them: a bot's record (`bots.list`), items (`bots.items.owner.list`), activity
// (`bots.activity`: schedules, triggers, waits, Up next), chats (`bots.chatTree`), memory (`MEMORY.md` via
// `files.read`, `bots.memory.history`), tidy up (`bots.tidyUp.get`) and groups (`bots.groups.*`), each read into a
// shape the page and the sidebar draw. Pure. The shapes come from Orca's contracts (src/shared/bot-types.ts,
// bots/bot-items.ts, bots/bot-activity-schema.ts, bots/bot-chat-tree.ts, bots/bot-tidy-up.ts, bots/bot-group-schema.ts)
// and from frames recorded against Orca 1.4.274 (tests/fixtures/orca/bots/). All of it is Orca's: Mozel stores none of
// it on disk.

import { PERMISSION_WORDS } from './agent.ts';
import { cardRecordOf, type OrcaCardRecord } from './orca-cards.ts';
import { type Json, obj, objects } from './json.ts';

const str = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
const num = (value: unknown, fallback = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const bool = (value: unknown): boolean => value === true;

/** Orca's permission modes for a bot's chats (the same four as a chat's). */
export const ORCA_BOT_ACCESS = ['ask', 'accept-edits', 'auto', 'full-access'] as const;
export type OrcaBotAccess = (typeof ORCA_BOT_ACCESS)[number];
/**
 * Each mode in the words of the conversation's permissions chip ("Supervised", …), so a bot's page, its New bot sheet
 * and its chat use one vocabulary.
 */
export const ORCA_BOT_ACCESS_WORDS: Record<OrcaBotAccess, string> = { ask: PERMISSION_WORDS.supervised.name, 'accept-edits': PERMISSION_WORDS['accept-edits'].name, auto: PERMISSION_WORDS.auto.name, 'full-access': PERMISSION_WORDS.full.name };

/** Orca's colour for a bot without one (`DEFAULT_BOT_AVATAR_COLOR`), the mascots' sky blue. */
const ORCA_BOT_SKY = '#b3dbf4';

/** A bot's picture as Orca gives it: an emoji, an image uploaded in Orca, or one of Orca's mascots (drawn as its tile). */
type OrcaBotAvatar = { kind: 'emoji'; text: string } | { kind: 'mascot'; id: string; letter: string; colour: string } | { kind: 'picture'; letter: string; colour: string };

export function avatarOf(raw: unknown, name: string, colour: unknown): OrcaBotAvatar {
  const value = str(raw);
  const tile = /^#[0-9a-f]{6}$/i.test(str(colour)) ? str(colour).toLowerCase() : ORCA_BOT_SKY;
  const letter = (name.trim()[0] ?? '?').toUpperCase();
  if (value.startsWith('mascot:')) return { kind: 'mascot', id: value.slice('mascot:'.length), letter, colour: tile };
  if (value.startsWith('upload:')) return { kind: 'picture', letter, colour: tile };
  if (value.trim() !== '' && value.length <= 16) return { kind: 'emoji', text: value.trim() };
  return { kind: 'mascot', id: '', letter, colour: tile };
}

export const ORCA_LOOK_AROUND_EVERY = ['every-4h', 'every-2h', 'twice-daily', 'mornings'] as const;
export type OrcaLookAroundEvery = (typeof ORCA_LOOK_AROUND_EVERY)[number];
export const ORCA_LOOK_AROUND_WORDS: Record<OrcaLookAroundEvery, string> = { 'every-4h': 'Every 4 hours, 8 AM to 8 PM', 'every-2h': 'Every 2 hours, 8 AM to 8 PM', 'twice-daily': 'Twice a day, 8 AM and 1 PM', mornings: 'Each morning at 8 AM' };
export type OrcaTidyEvery = 'night' | 'week';
export const ORCA_TIDY_WORDS: Record<OrcaTidyEvery, string> = { night: 'Each night after 3 AM', week: 'Once a week, after 3 AM' };
type OrcaItemsStale = 3 | 5 | 7 | 14 | 'never';

/** One of the bot's chats (its Home Chat, another chat, a thread, an automation's run), from Orca's chat tree. */
export interface OrcaBotChat {
  /** Orca's session id of the chat, and Mozel's id of its conversation (`orca-<id>`). */
  sessionId: string;
  threadId: string;
  title: string;
  /** Orca's word for its origin: `home`, `slack`, `linear`, `github`, `automation`, `side` (newer values pass through). */
  origin: string;
  live: 'replying' | 'needs-you' | 'idle';
  preview: string;
  lastActiveAt: number;
  closed: boolean;
  workers: Array<{ key: string; title: string; state: string; agent: string; branch: string | null }>;
}

export interface OrcaBot {
  id: string;
  /** Not in Mozel's list itself, only a member of a team that is: it has no row and is not counted. */
  guest?: true;
  name: string;
  /** Its handle, as people type it to ask it: `@Orca <folder>`. */
  folder: string;
  folderWorkspaceId: string;
  avatar: OrcaBotAvatar;
  /** Orca's stored face colour (`avatarColor`); null for none (Orca's sky blue). */
  colour: string | null;
  /**
   * A custom face colour chosen in Mozel (Colour › Custom…) that Orca stores as `avatarColor`. Main records which bots
   * got a custom colour, so a bot made in Orca with one of Orca's colours keeps the team hue Mozel gave it. Absent for
   * every other bot.
   */
  custom?: string;
  agent: string;
  model: string | null;
  access: OrcaBotAccess | null;
  paused: boolean;
  /** Its Home Chat's session (null until first opened). */
  homeSessionId: string | null;
  /** Its open, non-stale Needs you items, as Orca counted them. */
  needsYou: number;
  /** Its Up next suggestions made since the owner last looked. */
  upNextNew: number;
  lookAround: { on: boolean; every: OrcaLookAroundEvery; weekdaysOnly: boolean; focus: string };
  tidyUp: { on: boolean; every: OrcaTidyEvery };
  itemsStale: OrcaItemsStale;
  notifications: { needsPermission: boolean; taskComplete: boolean; couldNotFinish: boolean };
  /** Which account links Orca holds for it, presence only (they are made in Orca). */
  links: { slack: number; linear: number; github: boolean; google: boolean; askers: number };
  firstRun: boolean;
  createdAt: number;
  sidebarOrder: number | null;
  /** Its chats from the last chat tree read (empty until read), including closed ones (a Home Chat that was reset). */
  chats: OrcaBotChat[];
  /** Orca projects whose skills it gets (`skillProjects`, Orca's repository ids, at most 20). */
  skillProjects: string[];
  /** What Orca records about the cards it left in its chats (`acceptedOffers`, `offerAnswers`; shared/orca-cards.ts). */
  cards?: OrcaCardRecord;
}

/**
 * A bot's open chats. Orca's chat tree keeps a closed chat (the previous Home Chat after New Home Chat: `origin: 'home'`,
 * `closed: true`, last in order); Mozel no longer treats it as the bot's.
 */
export const openChatsOf = (bot: Pick<OrcaBot, 'chats'>): OrcaBotChat[] => bot.chats.filter((chat) => !chat.closed);

const EVERY = new Set<string>(ORCA_LOOK_AROUND_EVERY);
const ACCESS = new Set<string>(ORCA_BOT_ACCESS);

/** A bot from `bots.list` (Orca's `BotSchema`), with the counts that came with the list. */
export function botOf(raw: unknown, counts: { needsYou?: Record<string, unknown>; unseen?: Record<string, unknown> } = {}): OrcaBot | null {
  const b = obj(raw);
  const id = str(b['id']);
  if (!id) return null;
  const name = str(b['name']) || 'Bot';
  const look = obj(b['lookAround']);
  const tidy = obj(b['tidyUp']);
  const launch = obj(b['launch']);
  const notes = obj(b['notifications']);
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
    needsYou: num(obj(counts.needsYou)[id]),
    upNextNew: num(obj(counts.unseen)[id]),
    // Absent means on with Orca's defaults (`LOOK_AROUND_DEFAULTS`); an absent tidy up is on, nightly.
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

/** The bots of `bots.list` in Orca's sidebar order (placed bots first by place, the rest by creation time). */
export function botsOf(result: unknown, unseen: unknown = {}): OrcaBot[] {
  const r = obj(result);
  const counts = { needsYou: obj(r['needsYou']), unseen: obj(obj(unseen)['unseen'] ?? unseen) };
  const bots = objects(r['bots'])
    .map((raw) => botOf(raw, counts))
    .filter((bot): bot is OrcaBot => bot !== null);
  return bots.sort((a, b) => (a.sidebarOrder ?? Number.MAX_SAFE_INTEGER) - (b.sidebarOrder ?? Number.MAX_SAFE_INTEGER) || a.createdAt - b.createdAt);
}

/** One bot's chat tree (`bots.chatTree`): its chats, needs-you first then newest, each with its workers. */
export function chatsOf(result: unknown): OrcaBotChat[] {
  return objects(obj(result)['chats'])
    .map((c): OrcaBotChat | null => {
      const sessionId = str(c['liveSessionId']) || str(c['chatId']);
      if (!sessionId) return null;
      const live = str(c['live']);
      const workers = [...objects(c['running']), ...objects(c['finished'])].map((w) => ({ key: str(w['key']), title: str(w['title']), state: str(w['state']), agent: str(w['agent']), branch: str(w['branch']) || null }));
      return { sessionId, threadId: `orca-${sessionId}`, title: str(c['title']) || 'Chat', origin: str(c['origin']) || 'side', live: live === 'replying' || live === 'needs-you' ? live : 'idle', preview: str(c['preview']), lastActiveAt: num(c['lastActiveAt']), closed: bool(c['closed']), workers };
    })
    .filter((chat): chat is OrcaBotChat => chat !== null);
}

// ----- items -----------------------------------------------------------------------------------------

export const ORCA_ITEM_STATUSES = ['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled'] as const;
export type OrcaItemStatus = (typeof ORCA_ITEM_STATUSES)[number];
/** Each status in Orca's own words (its Items list headings, `bots.items.status.*`). */
export const ORCA_ITEM_WORDS: Record<OrcaItemStatus, string> = { planned: 'Planned', working: 'In progress', waiting: 'Waiting', needs_you: 'Needs you', done: 'Done', canceled: 'Canceled' };

interface OrcaItemQuestion {
  /** The question's event id (`e41`). An answer names it, so a question asked again meanwhile refuses an old answer. */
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
  const q = obj(raw);
  const eventId = str(q['eventId']);
  if (!eventId) return null;
  const decisions = objects(q['decisions']).map((d) => ({
    question: str(d['question']),
    replies: objects(d['replies']).map((r) => ({ label: str(r['label']), detail: str(r['detail']), recommended: bool(r['recommended']) })).filter((r) => r.label !== ''),
    multi: bool(d['multi']),
  }));
  const text = str(q['text']);
  return { eventId, text, gist: str(q['gist']) || text.split('\n')[0]!.trim(), decisions };
}

function itemOf(raw: unknown): OrcaItem | null {
  const i = obj(raw);
  const uid = str(i['uid']);
  const status = str(i['status']) as OrcaItemStatus;
  if (!uid || !ORCA_ITEM_STATUSES.includes(status)) return null;
  const chat = obj(i['chat']);
  const wait = obj(i['wait']);
  return {
    uid,
    number: num(i['number']),
    botId: str(obj(i['owner'])['botId']),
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
    links: objects(i['links']).map((l) => ({ kind: str(l['kind']), label: str(l['title']) || str(l['ref']) || str(l['url']) || str(l['path']) || str(l['kind']), state: str(l['state']) })),
  };
}

interface OrcaItems {
  items: OrcaItem[];
  /** The newest item event the owner has seen (Orca's `itemsSeen`, `e41`). */
  seenEventId: string;
}

export function itemsOf(result: unknown): OrcaItems {
  const r = obj(result);
  return { items: objects(r['items']).map(itemOf).filter((item): item is OrcaItem => item !== null), seenEventId: str(r['seenEventId']) || 'e0' };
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
  const r = obj(result);
  const events = objects(r['events']).map((e): OrcaItemEvent => {
    const actor = str(obj(e['actor'])['kind']);
    const data = obj(e['data']);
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
  /** Its rule as text ("Weekdays at 09:00"), or the trigger's ("When a pull request opens on GitHub"). */
  when: string;
  rrule: string;
  nextRunAt: number | null;
  /** True for a trigger (an event of another service starts it), false for a schedule (the clock does). */
  trigger: boolean;
  /** A one-shot wait (Orca's `once`) rather than a repeating one. */
  once: boolean;
  failing: boolean;
  lastRun: { status: string; at: number } | null;
}

interface OrcaSuggestion {
  id: string;
  title: string;
  why: string;
  ask: string;
  link: string;
  createdAt: number;
  /** Made since the owner last looked at the bot's Up next (Orca's `seenAt`). */
  fresh: boolean;
}

interface OrcaActivity {
  schedules: OrcaSchedule[];
  waits: OrcaSchedule[];
  upNext: { suggestions: OrcaSuggestion[]; lastLookedAt: number | null; nextAt: number | null; running: boolean; error: string } | null;
  workers: Array<{ key: string; title: string; state: string }>;
}

const WEEKDAYS: Record<string, string> = { MO: 'Mondays', TU: 'Tuesdays', WE: 'Wednesdays', TH: 'Thursdays', FR: 'Fridays', SA: 'Saturdays', SU: 'Sundays' };
const SOURCE_WORDS: Record<string, string> = { slack: 'Slack', github: 'GitHub', linear: 'Linear', gmail: 'Gmail', calendar: 'a calendar', webhook: 'a webhook' };
/** The start date Orca's event-only automations carry (`EVENT_ONLY_SCHEDULE`), so the clock never runs them. */
const ORCA_EVENT_ONLY = { rrule: 'FREQ=DAILY;BYHOUR=0;BYMINUTE=0', dtstart: Date.UTC(9999, 0, 1) } as const;

/** A schedule's rule as text, for the rules Mozel makes and the usual ones Orca's bots make (daily, weekdays, a weekday, hourly). */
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

/** A trigger as text: "When Slack says message", with the event as Orca names it, made readable. */
export function triggerWords(on: unknown): string {
  const first = objects(on)[0];
  if (!first) return '';
  const source = SOURCE_WORDS[str(first['source'])] ?? str(first['source']);
  const event = str(first['event']).replace(/[_.]/g, ' ').trim();
  const more = objects(on).length > 1 ? ` and ${objects(on).length - 1} more` : '';
  return `When ${source} ${event ? `has ${event === 'pr opened' ? 'a pull request opened' : event}` : 'says so'}${more}`;
}

export const ORCA_SCHEDULE_EVERY = ['day', 'weekdays', 'weekday'] as const;
export type OrcaScheduleEvery = (typeof ORCA_SCHEDULE_EVERY)[number];

/** The rule Mozel makes for a chosen schedule: every day, weekdays, or one weekday, at a time. */
export function ruleOf(choice: { every: OrcaScheduleEvery; day?: string; hour: number; minute: number }): string {
  const at = `BYHOUR=${Math.max(0, Math.min(23, Math.round(choice.hour)))};BYMINUTE=${Math.max(0, Math.min(59, Math.round(choice.minute)))}`;
  if (choice.every === 'day') return `FREQ=DAILY;${at}`;
  if (choice.every === 'weekdays') return `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;${at}`;
  const day = choice.day && WEEKDAYS[choice.day] ? choice.day : 'MO';
  return `FREQ=WEEKLY;BYDAY=${day};${at}`;
}

function scheduleOf(row: Json): OrcaSchedule | null {
  const a = obj(row['automation'] ?? row);
  const id = str(a['id']);
  if (!id) return null;
  const trigger = objects(a['on']).length > 0;
  const last = obj(row['lastRun']);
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
  const a = obj(obj(result)['activity'] ?? result);
  const up = a['upNext'] === undefined ? null : obj(a['upNext']);
  const state = obj(up?.['state']);
  const seenAt = num(state['seenAt']);
  return {
    schedules: objects(a['automations']).map(scheduleOf).filter((one): one is OrcaSchedule => one !== null),
    waits: objects(a['waits']).map(scheduleOf).filter((one): one is OrcaSchedule => one !== null),
    upNext: up
      ? {
          suggestions: objects(up['items']).map((s) => ({ id: str(s['id']), title: str(s['title']), why: str(s['why']), ask: str(s['ask']), link: str(s['link']), createdAt: num(s['createdAt']), fresh: num(s['createdAt']) > seenAt })).filter((s) => s.id !== ''),
          lastLookedAt: typeof state['lastLookedAt'] === 'number' ? state['lastLookedAt'] : null,
          nextAt: typeof state['nextAt'] === 'number' ? state['nextAt'] : null,
          running: bool(state['running']),
          error: str(state['error']),
        }
      : null,
    workers: objects(a['workers']).map((w) => ({ key: str(w['key']), title: str(w['title']), state: str(w['dot']) })),
  };
}

// ----- memory and tidy up ------------------------------------------------------------------------------

/** The instruction line a new bot's `MEMORY.md` starts with, which is not a fact (Orca's `BOT_MEMORY_SEED_INTRO`). */
const MEMORY_SEED_INTRO = 'One line per fact, newest first. Longer notes go in memory/<topic>.md.';
const NOT_A_FACT = /^(?:#{1,6}(?:\s|$)|\||<!--|[\s*_=:-]+$)/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const DATED = /^(\d{4}-\d{2}-\d{2})(?:\s*[:–—-]\s*|\s+)(.*)$/;
const SOURCE = ' · from: ';

/**
 * `MEMORY.md`'s facts as Orca reads them (`parseBotMemoryFacts`): every line with words except headings, table rows,
 * comments, rules and fenced code. A list marker and a leading date (`2026-11-25 …`) are split off, and the source chat
 * (` · from: …`) is cut. `text` is what Orca's edit and forget identify the fact by.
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

interface OrcaMemoryChange {
  id: string;
  at: number;
  /** Who changed it: the owner, the bot in one of its chats, or a tidy up. */
  by: string;
  says: string;
  /** Undo can still revert it (Orca's `undoable`). */
  undoable: boolean;
}

export function memoryHistoryOf(result: unknown): OrcaMemoryChange[] {
  // Orca's rows (`bots.memory.history`): who (`by`: the owner, a chat, the bot, a tidy up, an undo), the lines added and
  // removed (`change`), and whether Undo can still revert it (`undoable`).
  return objects(obj(result)['rows']).map((row) => {
    const by = obj(row['by']);
    const kind = str(by['kind']);
    const change = obj(row['change']);
    const line = (one: Json): string => factsOf(str(one['line']))[0]?.text ?? str(one['line']).replace(/^\s*[-*]\s+/, '');
    const added = objects(change['added']).map(line).filter(Boolean);
    const removed = objects(change['removed']).map(line).filter(Boolean);
    const says = [...added.map((words) => `Added “${words}”`), ...removed.map((words) => `Took out “${words}”`)].join(' · ') || 'Changed';
    const who = kind === 'owner' ? 'You' : kind === 'tidy-up' ? 'Tidy up' : kind === 'undo' ? 'Undo' : str(row['chat']) || 'The bot';
    return { id: str(row['id']), at: num(row['at']), by: who, says, undoable: row['undoable'] === true };
  });
}

interface OrcaTidyUp {
  on: boolean;
  every: OrcaTidyEvery;
  running: boolean;
  last: { rowId: string | null; at: number; changes: number; learned: string[]; replaced: string[]; moved: number; merged: number; undone: boolean } | null;
  error: string;
  turnedOff: string;
}

export function tidyUpOf(result: unknown): OrcaTidyUp {
  const t = obj(obj(result)['tidyUp'] ?? result);
  const setting = obj(t['setting']);
  const last = t['last'] ? obj(t['last']) : null;
  const words = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []);
  let summary: OrcaTidyUp['last'] = null;
  if (last) {
    const learned = words(last['learned']);
    const replaced = words(last['replaced']);
    const filed = objects(last['filed']).reduce((sum, f) => sum + num(f['count']), 0);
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
 * Who answers a post in a room that names nobody (Orca's `BotGroupReplyMode`, bots/bot-group-schema.ts): every member
 * (`all`), one bot (`bot`; the others only when named), or only bots named with `@` (`mentions`). Newer kinds pass
 * through as Orca sends them.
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
  /** Each member's own session in the room (`bot-group-member-…`); a chat of it opened in Mozel appears under the group. */
  sessions: string[];
  /** Which bot each of those sessions belongs to (the room's members and each thread's). */
  members: Array<{ botId: string; sessionId: string }>;
}

export function groupsOf(result: unknown): OrcaBotGroup[] {
  return objects(obj(result)['groups'])
    .map((g): OrcaBotGroup | null => {
      const id = str(g['id']);
      if (!id) return null;
      // Orca's reply mode is an object (`{kind: 'bot', botId}`: one bot answers first; `{kind: 'all'}`); only its kind is kept.
      const mode = g['replyMode'];
      return { id, name: str(g['name']) || 'Group', revision: num(g['revision'], 1), botIds: objects(g['members']).map((m) => str(m['botId']) || str(m['id'])).filter(Boolean), replyMode: str(obj(mode)['kind']) || str(mode) || 'all', replyBot: str(obj(mode)['kind']) === 'bot' ? str(obj(mode)['botId']) || null : null, threads: objects(g['threads']).map((t) => ({ id: str(t['id']), title: str(t['title']) || str(t['name']) || 'Thread' })), sessions: [...objects(g['members']), ...objects(g['threads']).flatMap((t) => objects(t['members']))].map((m) => str(m['sessionId'])).filter(Boolean), members: [...objects(g['members']), ...objects(g['threads']).flatMap((t) => objects(t['members']))].map((m) => ({ botId: str(m['botId']), sessionId: str(m['sessionId']) })).filter((m) => m.botId !== '' && m.sessionId !== '') };
    })
    .filter((g): g is OrcaBotGroup => g !== null);
}

/**
 * One member's turn on a post (Orca's `BotGroupTurnSchema`): its bot, its session, and its finished reply. `reply` is
 * saved by Orca when the turn ends: null when it ended without text, absent while it runs and on turns saved by Orca
 * versions that did not store replies.
 */
interface OrcaGroupTurn {
  botId: string;
  name: string;
  sessionId: string;
  /** Its finished text; null when the turn ended without any; undefined while it runs or when Orca stored none. */
  reply: string | null | undefined;
  /** Why it could not answer, in Orca's words; '' when it could. */
  error: string;
}

export interface OrcaGroupMessage {
  id: string;
  sequence: number;
  /** The owner, or a bot (its id and name). */
  by: { kind: 'owner' } | { kind: 'bot'; id: string; name: string };
  text: string;
  at: number;
  /** The turns the post started, one per member it reached, in Orca's order. */
  turns: OrcaGroupTurn[];
}

export function groupRoomOf(result: unknown): { group: OrcaBotGroup | null; messages: OrcaGroupMessage[]; working: string[] } {
  const r = obj(result);
  const group = groupsOf({ groups: [r['group']] })[0] ?? null;
  const messages = objects(r['messages'])
    .map((m) => {
      const author = obj(m['author']);
      const turns = objects(m['turns']).map((t): OrcaGroupTurn => ({ botId: str(t['botId']), name: str(t['botName']), sessionId: str(t['sessionId']), reply: typeof t['reply'] === 'string' ? t['reply'] : t['reply'] === null ? null : undefined, error: str(t['error']) }));
      return { id: str(m['id']), sequence: num(m['sequence']), by: str(author['kind']) === 'bot' ? { kind: 'bot' as const, id: str(author['id']), name: str(author['name']) } : { kind: 'owner' as const }, text: str(m['text']), at: num(m['createdAt']), turns: turns.filter((t) => t.botId !== '') };
    })
    .sort((a, b) => a.sequence - b.sequence);
  const working = objects(r['turns'])
    .filter((t) => /running|working|replying/.test(str(t['state']) || str(t['status'])))
    .map((t) => str(t['botId']) || str(obj(t['member'])['botId']))
    .filter(Boolean);
  return { group, messages, working };
}

// ----- the view sent to the window ----------------------------------------------------------------------

/** What the sidebar draws of Orca's bots: whether to draw them at all, and each bot's and group's row. */
export interface OrcaBotsView {
  /** Orca is linked and connected, and its Bots switch is on. */
  on: boolean;
  /** Orca's own Bots switch (when off, Orca lists and creates no bots). */
  enabled: boolean;
  bots: OrcaBot[];
  groups: OrcaBotGroup[];
  /**
   * The lines of the bots' chats and room turns as the link follows them (current activity, pending asks). A bot's chat
   * belongs to no project, so the window's conversation list does not carry it (main/orca/bots-ipc.ts `withLines`).
   */
  lines?: BotChatLine[];
}

export const NO_BOTS: OrcaBotsView = { on: false, enabled: false, bots: [], groups: [] };

// ----- tools and skills (Orca 1.4.284's `bots.tools.*` and `bots.skillProjects.scan`) ----------------------

/** One of a bot's own tools (its own MCP server), as `bots.tools.list` presents it. */
export interface OrcaBotTool {
  name: string;
  /** What starts it: its address, or its command and arguments (never its saved values). */
  detail: string;
  /** Reached over the network (an address) rather than started on this Mac. */
  remote: boolean;
  /** Its sign-in state, for a tool that signs in (done in Orca): signed in, signed out, or lost. */
  signIn: 'signed-in' | 'signed-out' | 'lost' | null;
}

export interface OrcaBotTools {
  /** The agent the tools are for (a tool is set up in that agent's own format). */
  agent: string;
  own: OrcaBotTool[];
  /** What the agent already has (the user's own MCP servers and plugins of that program); read-only here. */
  inherited: Array<{ name: string; plugin: boolean }>;
  /** Orca's "Your MCP servers" switch for this bot, when Orca offers it (its MCP servers turned on); otherwise null. */
  hostMcpServers: boolean | null;
}

export function toolsOf(result: unknown): OrcaBotTools {
  const r = obj(result);
  const signIn = (value: unknown): OrcaBotTool['signIn'] => {
    const state = str(obj(value)['state']);
    return state === 'signed-in' || state === 'signed-out' || state === 'lost' ? state : null;
  };
  return {
    agent: str(r['agent']) || 'claude',
    own: objects(r['own'])
      .map((t) => ({ name: str(t['name']), detail: str(t['detail']), remote: bool(t['remote']), signIn: signIn(t['signIn']) }))
      .filter((t) => t.name !== ''),
    inherited: objects(r['inherited'])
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
  const r = obj(result);
  const skills = (value: unknown): OrcaSkill[] => objects(value).map((s) => ({ name: str(s['name']), description: str(s['description']) })).filter((s) => s.name !== '');
  const own = r['own'] === undefined ? null : { skillsDir: str(obj(r['own'])['skillsDir']), skills: skills(obj(r['own'])['skills']) };
  const statusOf = (value: string): OrcaBotSkills['projects'][number]['status'] => (value === 'remote' || value === 'missing' ? value : 'local');
  return {
    own,
    projects: objects(r['projects'])
      .map((p) => ({ repoId: str(p['repoId']), name: str(p['name']) || str(p['repoId']), status: statusOf(str(p['status'])), skills: skills(p['skills']) }))
      .filter((p) => p.repoId !== ''),
  };
}

/** A bot's whole page below its head, each part read from Orca when the page asks. */
export interface OrcaBotPage {
  bot: OrcaBot;
  items: OrcaItems;
  activity: OrcaActivity;
  chats: OrcaBotChat[];
  soul: string;
  facts: Array<{ text: string; date: string; source: string }>;
  history: OrcaMemoryChange[];
  tidyUp: OrcaTidyUp;
  /** Orca's agents a bot can use (`bots.agentChoices`), and the models of the bot's own agent (its catalog). */
  agents: string[];
  models: Array<{ id: string; label: string }>;
  /** Orca worktrees a bot could take over, by name (not its own). */
  workspaces: Array<{ id: string; name: string; project: string }>;
  /** Its own tools and its agent's (null: not read). */
  tools: OrcaBotTools | null;
  /** Its own skills and its linked projects' (null: not read). */
  skills: OrcaBotSkills | null;
  /** Orca projects whose skills it may get (Link a Project), by Orca's id and name. */
  projects: Array<{ id: string; name: string }>;
  /** The parts of the page that could not be read, in Orca's words. */
  missing: string[];
}

/** Owners of chats by Mozel's id: a bot's id, or `group:<id>` for a group member's session; none for the rest. */
export function botChatOwners(view: OrcaBotsView): Map<string, string> {
  const out = new Map<string, string>();
  for (const bot of view.bots) {
    if (bot.homeSessionId) out.set(`orca-${bot.homeSessionId}`, bot.id);
    // A chat Orca closed (such as the Home Chat before New Home Chat) has no owner, so its tab closes.
    for (const chat of openChatsOf(bot)) out.set(chat.threadId, bot.id);
  }
  for (const group of view.groups) for (const session of group.sessions) out.set(`orca-${session}`, `group:${group.id}`);
  return out;
}

// ----- faces ------------------------------------------------------------------------------------------

/**
 * Mozel's first four team hues in the form Orca can store for a bot's face (`avatarColor`, any `#rrggbb`), dark and
 * light. The tokens `--team-0` to `--team-3` (tokens.css) and renderer/lib/team-hue.ts hold the same values. Agent
 * marks use eight hues; bot faces keep these four because they stay distinct (also for colour-blind eyes) on the right
 * sidebar's ground in both appearances.
 */
export const TEAM_HEX: ReadonlyArray<{ night: string; day: string }> = [
  { night: '#5aac47', day: '#297d0f' },
  { night: '#3d73b6', day: '#3280dd' },
  { night: '#ac78e3', day: '#733ea4' },
  { night: '#bf4a7f', day: '#c65085' },
];

/** Whether a colour is one of the four team hues (dark or light), as New Bot and a bot's settings store them. */
export function isTeamHex(colour: string | null | undefined): boolean {
  return typeof colour === 'string' && TEAM_HEX.some((one) => one.night === colour || one.day === colour);
}

/**
 * A bot's face as Mozel draws it: one of the four team hues, or the user's chosen colour (`colour`; `hue` is then the
 * nearest team hue, for places that draw only the four), and the letters that tell it from the other bots.
 */
export interface BotFace {
  hue: number;
  letters: string;
  colour: string | null;
}

/** The team hue nearest to a colour (dark values), for a custom face where only the four can be drawn. */
function nearestHue(colour: string): number {
  const rgb = (hex: string): number[] => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const at = rgb(colour);
  const far = TEAM_HEX.map((one) => rgb(one.night).reduce((sum, v, i) => sum + (v - at[i]!) ** 2, 0));
  return far.indexOf(Math.min(...far));
}

const wordsOfName = (name: string): string[] => name.split(/[\s_\-·.]+/).filter((word) => /\p{L}|\p{N}/u.test(word));

/**
 * Every bot's face. The hue is the team colour Orca stores for it when it is one of the four (chosen in New bot or on
 * its page), else the next hue no bot holds, in sidebar order (cycling past four). The letters come from the first word
 * of its name no other bot has ("Study Scout" beside "Study Scribe" gives Scout): one letter, or two when another bot's
 * word starts with the same letter (Scout is Sc, Scribe is Sr).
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
  // The distinguishing word: the first word of its name that no other bot's name has.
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
      // Two letters: the first, and the next letter of its word that forms a pair no earlier bot has.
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
  // A bot with a custom colour holds none of the four.
  for (const face of faces.values()) if (face.colour === null) counts[face.hue] = (counts[face.hue] ?? 0) + 1;
  return counts.indexOf(Math.min(...counts));
}

// ----- room wording -----------------------------------------------------------------------------------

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

// ----- a bot's current activity -----------------------------------------------------------------------

/** What the window knows of one of a bot's chats beyond Orca's chat tree: the conversation's own line (ThreadSummary). */
export interface BotChatLine {
  id: string;
  status: string;
  doing: string;
  workingSince: number | null;
  ask: { kind: string; title: string; detail: string; tool?: string; what?: string } | null;
}

export interface BotNow {
  /** `asks`: one of its chats waits on the user; `working`: one is running; otherwise at rest (`paused`, `setup`, `idle`). */
  state: 'asks' | 'working' | 'paused' | 'setup' | 'idle';
  /** Its row's second line. */
  line: string;
  /** How many things wait on the user: Needs you items and chats waiting for an answer. */
  waits: number;
}

/** Which of a bot's own self-description files (Orca's `SOUL.md`, `MEMORY.md` in its home) a path or file name names. */
function botFileOf(text: string): 'soul' | 'memory' | null {
  const name = /(?:^|[\\/\s"'`])((?:SOUL|MEMORY)\.md)\b/i.exec(text)?.[1]?.toUpperCase() ?? (/^(?:SOUL|MEMORY)\.md$/i.test(text.trim()) ? text.trim().toUpperCase() : null);
  return name === 'SOUL.MD' ? 'soul' : name === 'MEMORY.MD' ? 'memory' : null;
}

/**
 * A permission request from a bot to write its own soul or memory (Orca's `SOUL.md`, `MEMORY.md`), read from the
 * request Orca passes on (a Write's `{ file_path, content }` or an Edit's `old_string` and `new_string`, as JSON in its
 * detail): which file, and the text it would write or the lines it would change. Null for any other request.
 */
export function botWriteOf(request: { title: string; detail: string; what?: string }): { file: 'soul' | 'memory'; text: string; removed: string; added: string } | null {
  let input: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(request.detail);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed as Record<string, unknown>;
  } catch {
    /* the detail is plain text, not a call's input */
  }
  const path = typeof input['file_path'] === 'string' ? input['file_path'] : typeof input['path'] === 'string' ? input['path'] : '';
  const file = botFileOf(path) ?? botFileOf(request.what ?? '') ?? botFileOf(request.title);
  if (file === null) return null;
  const text = typeof input['content'] === 'string' ? input['content'] : '';
  const removed = typeof input['old_string'] === 'string' ? input['old_string'] : '';
  const added = typeof input['new_string'] === 'string' ? input['new_string'] : '';
  return { file, text: text || (removed === '' ? added : ''), removed: text ? '' : removed, added: text ? '' : added };
}

/** The head of such a request, in the bot's terms: "Critic wants to write down what it is for". */
export function botWriteWords(name: string, file: 'soul' | 'memory'): string {
  return file === 'soul' ? `${name} wants to write down what it is for` : `${name} wants to write down what it remembers`;
}

/** What a bot asks of the user, as its row and chat show it, with its own wording for soul and memory writes. */
function botAskWords(ask: NonNullable<BotChatLine['ask']>): string {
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
 * What a bot does now, from Orca's chat tree (each chat's `live`) and the conversation line of each chat Mozel follows:
 * first what waits on the user ("Asks: write down what it is for?"), then its Needs you items, then current work
 * ("Writing hello.txt · 31s"), then why it rests. The row's position never changes because of it.
 */
export function botNow(bot: Pick<OrcaBot, 'homeSessionId' | 'chats' | 'needsYou' | 'paused' | 'firstRun'>, lines: ReadonlyArray<BotChatLine>, now = Date.now()): BotNow {
  const chats = openChatsOf(bot);
  const ids = new Set([bot.homeSessionId ? `orca-${bot.homeSessionId}` : '', ...chats.map((chat) => chat.threadId)].filter(Boolean));
  const mine = lines.filter((line) => ids.has(line.id));
  const asking = mine.filter((line) => line.ask !== null);
  // A chat Orca reports as waiting, without a line Mozel follows, counts as waiting.
  // A followed chat is judged by its line alone: Orca's chat tree is reread only when Orca reports a bot change, which an
  // answered approval need not trigger, so the tree's "needs-you" (or "replying") can outlive the answer and keep
  // "Asks you" on the row.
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

/** A summary of Orca's bots: which are working and which ask, and as text ("3 at work · 2 ask"). */
export function botsSummary(bots: ReadonlyArray<Pick<OrcaBot, 'id'>>, nows: ReadonlyMap<string, BotNow>): { working: string[]; asking: string[]; words: string } {
  // Working: one of its chats runs, or stopped mid-turn to ask (Needs you items alone are not work under way).
  const atWork = (now: BotNow | undefined): boolean => now?.state === 'working' || (now?.state === 'asks' && now.line.startsWith('Asks'));
  const working = bots.filter((bot) => atWork(nows.get(bot.id))).map((bot) => bot.id);
  const asking = bots.filter((bot) => nows.get(bot.id)?.state === 'asks').map((bot) => bot.id);
  const words = working.length === 0 && asking.length === 0 ? '' : [working.length > 0 ? `${working.length} at work` : '', asking.length > 0 ? `${asking.length} ask` : ''].filter(Boolean).join(' · ');
  return { working, asking, words };
}

/** The bot a chat belongs to (its Home Chat, another chat, its turn in a room) and the chat's name; null otherwise. */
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
