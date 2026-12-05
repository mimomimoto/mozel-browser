// T3 Code's list of projects and threads (its "shell", `orchestration.subscribeShell`) as Mozel shows it: a thread's
// row (a conversation's summary, its mark), the task-like facts the sidebar draws a conversation's row from, and a
// project's name and picture. Pure; the shapes are T3 Code 0.1.11's (tests/fixtures/t3/frames-shell.jsonl).

import type { HostLine, HostProject, HostSnoozeTime } from './agent-hosts.ts';
import { mozelThreadId } from './t3-wire.ts';

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const strOr = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const ms = (value: unknown): number | null => {
  if (typeof value !== 'string') return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
};

export type T3Project = HostProject;

export function projectOf(raw: unknown): T3Project | null {
  const p = rec(raw);
  const id = str(p['id']);
  const root = str(p['workspaceRoot']);
  if (!id || !root) return null;
  const icon = rec(p['projectIcon']);
  // T3's three kinds (contracts' ProjectIconOverride): an icon of its set by name, an emoji, letters; each with a colour
  // but the emoji. An older lucide icon with letters is the letters (T3's own `fromLegacyMonogram`).
  const letters = str(icon['monogramText']) || str(icon['monogram']);
  const kind = icon['kind'] === 'emoji' ? 'emoji' : icon['kind'] === 'monogram' || (icon['kind'] === 'lucide' && letters !== '') ? 'monogram' : icon['kind'] === 'lucide' ? 'lucide' : null;
  const value = kind === 'emoji' ? str(icon['emoji']) : kind === 'monogram' ? str(icon['text']) || letters : kind === 'lucide' ? str(icon['name']) : '';
  return {
    id,
    title: str(p['title']) || root.split('/').filter(Boolean).pop() || 'Project',
    root,
    icon: kind && value ? { kind, value, colour: strOr(icon['color']) } : null,
    favicon: strOr(p['faviconPath']),
    pinned: ms(p['pinnedAt']) !== null,
    archived: ms(p['archivedAt']) !== null,
    updatedAt: ms(p['updatedAt']) ?? 0,
    defaultModel: p['defaultModelSelection'] && typeof p['defaultModelSelection'] === 'object' ? rec(p['defaultModelSelection']) : null,
  };
}

/** T3's own "No project" (its `projects.ensureScratch`): the title it gives it, and the folder under its home. */
export function isScratchProject(project: Pick<T3Project, 'title' | 'root'>): boolean {
  return project.title === 'No project' && /[\\/]scratch$/.test(project.root);
}

/** One thread of the shell, as Mozel reads it: the facts every host gives a row (shared/agent-hosts.ts). */
export type T3Line = HostLine;

/** T3's icon names (its set, lucide's) that stand for one of Mozel's ready-made icons (shared/space-icons.ts). */
const LUCIDE_TO_MOZEL: Record<string, string> = { 'book-open': 'book', 'square-terminal': 'terminal', 'code-xml': 'code', 'code-2': 'code', 'graduation-cap': 'cap', 'gamepad-2': 'gamepad', 'shopping-bag': 'bag', coffee: 'cup', 'dollar-sign': 'money', 'chart-bar': 'chart', 'bar-chart': 'chart', 'chart-line': 'chart', newspaper: 'news', 'message-circle': 'chat', 'message-square': 'chat', users: 'people', lightbulb: 'bulb', 'flask-conical': 'flask', clapperboard: 'film', brush: 'palette', 'pen-line': 'pencil', 'house': 'home' };

/**
 * What a project of T3's wears in Mozel (Mozel's own kinds, shared/project-icons.ts): an emoji or letters as its own
 * glyph, an icon of T3's set as the ready-made icon of the same name where Mozel has one, else the project's first
 * letter. `ids` are Mozel's icon ids. Null where T3 gives it none (its favicon is read by main, from the file).
 */
export function markOfT3(project: Pick<T3Project, 'icon' | 'title'>, ids: ReadonlySet<string>): { icon: string } | { glyph: string } | null {
  const icon = project.icon;
  if (!icon) return null;
  if (icon.kind === 'emoji' || icon.kind === 'monogram') return { glyph: icon.value };
  const named = ids.has(icon.value) ? icon.value : LUCIDE_TO_MOZEL[icon.value];
  if (named && ids.has(named)) return { icon: named };
  const first = [...project.title.trim()][0];
  return first ? { glyph: first.toUpperCase() } : null;
}

/**
 * The two letters T3's own clients draw for a project that has neither an icon nor a favicon (T3's
 * `apps/web/src/projectIdentity.ts`, `projectMonogram`): the first letter of the first word, then a digit of that word,
 * else the first letter of the last word, else the first word's last letter. "Mozel test" is MT, "notebook" NK.
 */
export function t3Monogram(title: string): string {
  const words = title.normalize('NFKC').trim().match(/[\p{L}\p{N}]+/gu) ?? [];
  const firstWord = words[0];
  if (!firstWord) return 'PR';
  const glyphs = Array.from(firstWord);
  const first = glyphs[0] ?? 'P';
  const second = glyphs.slice(1).find((glyph) => /\p{N}/u.test(glyph)) ?? (words.length > 1 ? Array.from(words.at(-1) ?? '')[0] : glyphs.at(-1)) ?? first;
  return Array.from(`${first}${second}`.toUpperCase()).slice(0, 2).join('');
}

/**
 * What a thread of T3's waits on after its run ended, in T3's own words (its `presentPendingBackgroundWork`), or null:
 * work holds the thread as T3's `backgroundWorkHoldsCompletion` says, a sub-agent or a background task always, a
 * command or a monitor only when the agent said it waits on it (`awaited`). A failed thread holds nothing.
 */
export function t3Held(raw: unknown, status: string): string | null {
  if (status === 'failed' || !Array.isArray(raw)) return null;
  const held = (raw as unknown[]).map(rec).filter((task) => task['awaited'] === true || task['kind'] === 'subagent' || task['kind'] === 'background_task');
  if (held.length === 0) return null;
  const subagents = held.filter((task) => task['kind'] === 'subagent').length;
  if (held.length === 1) {
    const label = str(held[0]!['description']) || str(held[0]!['command']);
    return subagents === 1 ? 'Waiting on a subagent' : label ? `Waiting · ${label.slice(0, 80)}` : 'Waiting on background work';
  }
  return subagents === held.length ? `Waiting on ${held.length} subagents` : `Waiting on ${held.length} tasks`;
}

export function lineOf(raw: unknown, location: string): T3Line | null {
  const t = rec(raw);
  const id = str(t['id']);
  if (!id) return null;
  const pending = t['pendingRuntimeRequest'] ? rec(t['pendingRuntimeRequest']) : null;
  const latest = rec(t['latestVisibleMessage']);
  const selection = rec(t['modelSelection']);
  // A sub-agent's thread names its parent (`thread:subagent:…` beside its lead).
  const lineage = rec(t['lineage']);
  const parent = str(lineage['relationshipToParent']) === 'subagent' ? str(lineage['parentThreadId']) : '';
  // A transcript of its own: T3 lets a child be sent messages unless its provider made it (contracts'
  // `isProviderNativeSubagentThread`: `creationSource: provider`, which cannot receive messages); one the user wrote in
  // has words of its own too. A provider's helper runs on its lead's run and holds only what the lead's run gave it.
  const source = str(t['creationSource']);
  const own = parent !== '' && ((source !== '' && source !== 'provider') || ms(t['latestUserAuthoredMessageAt']) !== null);
  return {
    ...(parent ? { subagentOf: mozelThreadId(parent) } : {}),
    ...(own ? { subagentOwn: true as const } : {}),
    id,
    threadId: mozelThreadId(id),
    projectId: str(t['projectId']),
    title: str(t['title']) || 'New thread',
    providerInstanceId: str(t['providerInstanceId']) || str(selection['instanceId']),
    model: strOr(selection['model']),
    runtimeMode: str(t['runtimeMode']) || 'full-access',
    interactionMode: str(t['interactionMode']) || 'default',
    branch: strOr(t['branch']),
    worktreePath: strOr(t['worktreePath']),
    status: str(t['status']) || 'idle',
    activity: strOr(t['activityRunStatus']),
    pending: pending && str(pending['id']) ? { id: str(pending['id']), kind: str(pending['kind']), blocking: pending['blocking'] !== false, at: ms(pending['createdAt']) ?? 0 } : null,
    lastError: strOr(t['lastError']),
    lastSaid: latest['role'] === 'assistant' ? str(latest['text']) : '',
    workingSince: ms(t['activityRunStartedAt']) ?? ms(t['latestRunStartedAt']),
    lastRunEnded: ms(t['latestRunCompletedAt']),
    latestRun: str(t['latestRunId']) ? { id: str(t['latestRunId']), at: ms(t['latestRunStartedAt']) ?? ms(t['latestRunRequestedAt']) ?? ms(t['updatedAt']) ?? 0 } : null,
    lastVisited: ms(t['lastVisitedAt']),
    settled: t['settledOverride'] === 'settled' ? (ms(t['settledAt']) ?? 1) : null,
    snoozedUntil: ms(t['snoozedUntil']),
    archived: location === 'archive' || ms(t['archivedAt']) !== null,
    deleted: ms(t['deletedAt']) !== null,
    limitedUntil: ms(t['usageLimitResetAt']),
    held: t3Held(t['pendingBackgroundTasks'], str(t['status'])),
    planWaits: t['hasActionableProposedPlan'] === true && str(t['interactionMode']) === 'plan',
    pinned: ms(t['pinnedAt']) !== null,
    pinOrder: strOr(t['pinOrderKey']),
    autoSettle: ms(t['autoSettleDisabledAt']) === null,
    tags: Array.isArray(t['tags']) ? (t['tags'] as unknown[]).filter((tag): tag is string => typeof tag === 'string') : [],
    pullRequest: pullRequestOf(t['linkedPullRequest'] ?? t['branchPullRequest'] ?? (Array.isArray(t['pullRequests']) ? (t['pullRequests'] as unknown[])[0] : null)),
    ...(t['linkedPullRequest'] || t['branchPullRequest'] ? { pullLink: t['linkedPullRequest'] ?? t['branchPullRequest'] } : {}),
    createdAt: ms(t['createdAt']) ?? 0,
    updatedAt: ms(t['updatedAt']) ?? 0,
  };
}

function pullRequestOf(raw: unknown): T3Line['pullRequest'] {
  const p = rec(raw);
  if (Object.keys(p).length === 0) return null;
  const number = typeof p['number'] === 'number' ? p['number'] : null;
  const url = strOr(p['url']) ?? strOr(p['htmlUrl']);
  if (number === null && url === null) return null;
  return { number, url, state: strOr(p['state']) ?? strOr(p['status']) };
}

// ----- snooze, as T3 offers it ---------------------------------------------------------------------------------

/** One of T3's snooze presets, worked out for now: T3's id, its words, the wake time's words, and the time (epoch ms). */
export type T3SnoozeTime = HostSnoozeTime;

/** T3's own defaults (contracts' `DEFAULT_SNOOZE_PRESETS`), where its settings name none. */
const DEFAULT_SNOOZE_PRESETS: unknown[] = [
  { kind: 'after', minutes: 60 },
  { kind: 'after', minutes: 180 },
  { kind: 'at', day: 'today', time: '18:00' },
  { kind: 'at', day: 'tomorrow', time: '09:00' },
  { kind: 'at', day: 'monday', time: '09:00' },
];
const WEEKDAYS: Record<string, number> = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
const DAY_NAMES: Record<string, string> = { sunday: 'Sunday', monday: 'Monday', tuesday: 'Tuesday', wednesday: 'Wednesday', thursday: 'Thursday', friday: 'Friday', saturday: 'Saturday' };

const timeWords = (date: Date): string => date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * T3's snooze presets as its own menu shows them (client-runtime's `resolveSnoozePresets`, read from its source):
 * `after` presets ("In 1 hour", "In 3 hours", "In 2 days"); `at` presets on a day at a time ("This evening", "Tomorrow",
 * "Next week" for Monday, a weekday's name, "Next Friday" a week out), a today preset whose time has passed left out,
 * two that wake in the same minute shown once. `presets` is T3's `snoozePresets` setting, as its server config sends it.
 */
export function t3SnoozeTimes(presets: unknown, now: number): T3SnoozeTime[] {
  const list = Array.isArray(presets) && presets.length > 0 ? presets : DEFAULT_SNOOZE_PRESETS;
  const at = new Date(now);
  const seen = new Set<number>();
  const out: T3SnoozeTime[] = [];
  for (const raw of list) {
    const preset = rec(raw);
    let wake: Date;
    let label: string;
    let namesDay = false;
    if (preset['kind'] === 'after' && typeof preset['minutes'] === 'number' && preset['minutes'] > 0) {
      const minutes = Math.floor(preset['minutes']);
      wake = new Date(now + minutes * 60_000);
      label = minutes % 1440 === 0 ? `In ${minutes / 1440} ${minutes / 1440 === 1 ? 'day' : 'days'}` : minutes % 60 === 0 ? `In ${minutes / 60} ${minutes / 60 === 1 ? 'hour' : 'hours'}` : `In ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
    } else if (preset['kind'] === 'at' && typeof preset['day'] === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(str(preset['time']))) {
      const day = preset['day'];
      const time = str(preset['time']);
      const daysAhead = day === 'today' ? 0 : day === 'tomorrow' ? 1 : day in WEEKDAYS ? (WEEKDAYS[day]! - at.getDay() + 7) % 7 || 7 : -1;
      if (daysAhead < 0) continue;
      // A calendar day on, not 24 hours: across a clock change 24 hours land on the wrong day.
      wake = new Date(at.getFullYear(), at.getMonth(), at.getDate() + daysAhead, Number(time.slice(0, 2)), Number(time.slice(3)), 0, 0);
      if (wake.getTime() <= now) continue;
      const hour = Number(time.slice(0, 2));
      label = daysAhead === 0 ? (hour < 12 ? 'This morning' : hour < 17 ? 'This afternoon' : 'This evening') : daysAhead === 1 ? 'Tomorrow' : day === 'monday' ? 'Next week' : day === 'today' || day === 'tomorrow' ? '' : daysAhead === 7 ? `Next ${DAY_NAMES[day]}` : (DAY_NAMES[day] ?? '');
      namesDay = !(daysAhead > 1 && day === 'monday');
    } else continue;
    const minute = Math.floor(wake.getTime() / 60_000);
    if (seen.has(minute)) continue;
    seen.add(minute);
    const id = preset['kind'] === 'after' ? `after:${Math.floor(preset['minutes'] as number)}` : `at:${str(preset['day'])}:${str(preset['time'])}`;
    out.push({ id, label, when: namesDay || wake.toDateString() === at.toDateString() ? timeWords(wake) : `${wake.toLocaleDateString([], { weekday: 'short' })} ${timeWords(wake)}`, until: wake.getTime() });
  }
  return out;
}

/**
 * A time the user typed for T3's "Custom…" snooze, as Mozel reads it: "in 2 hours" / "in 45 minutes" / "in 3 days",
 * "tomorrow 14:00" / "tomorrow", "monday 9:00" (the next such day), "18:30" (today, or tomorrow when passed), or a date
 * "2026-11-25 09:00" / "2026-11-25". Null when it is not a time, or not after now.
 */
export function readSnoozeUntil(text: string, now: number): number | null {
  const words = text.trim().toLowerCase().replace(/\s+/g, ' ');
  if (words === '') return null;
  const at = new Date(now);
  const clock = (value: string | undefined, fallback: [number, number]): [number, number] | null => {
    if (!value) return fallback;
    const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(value);
    if (!m) return null;
    let hours = Number(m[1]);
    const minutes = Number(m[2] ?? '0');
    if (m[3] === 'pm' && hours < 12) hours += 12;
    if (m[3] === 'am' && hours === 12) hours = 0;
    return hours > 23 || minutes > 59 ? null : [hours, minutes];
  };
  const after = /^in (\d+) ?(m|min|minute|minutes|h|hr|hour|hours|d|day|days|w|week|weeks)$/.exec(words);
  if (after) {
    const n = Number(after[1]);
    const unit = after[2]!;
    const ms = unit.startsWith('m') ? 60_000 : unit.startsWith('h') ? 3_600_000 : unit.startsWith('d') ? 86_400_000 : 7 * 86_400_000;
    return n > 0 ? now + n * ms : null;
  }
  const dated = /^(\d{4})-(\d{2})-(\d{2})(?: (.+))?$/.exec(words);
  if (dated) {
    const time = clock(dated[4], [9, 0]);
    if (!time) return null;
    const when = new Date(Number(dated[1]), Number(dated[2]) - 1, Number(dated[3]), time[0], time[1], 0, 0).getTime();
    return Number.isFinite(when) && when > now ? when : null;
  }
  const named = /^(today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?: (?:at )?(.+))?$/.exec(words);
  if (named) {
    const time = clock(named[2], [9, 0]);
    if (!time) return null;
    const day = named[1]!;
    const daysAhead = day === 'today' ? 0 : day === 'tomorrow' ? 1 : (WEEKDAYS[day]! - at.getDay() + 7) % 7 || 7;
    const when = new Date(at.getFullYear(), at.getMonth(), at.getDate() + daysAhead, time[0], time[1], 0, 0).getTime();
    return when > now ? when : null;
  }
  const time = clock(words.replace(/^at /, ''), [9, 0]);
  if (time && /\d/.test(words)) {
    let when = new Date(at.getFullYear(), at.getMonth(), at.getDate(), time[0], time[1], 0, 0).getTime();
    if (when <= now) when += 86_400_000;
    return when;
  }
  return null;
}

// Every host's, in the host kit (docs/decisions/0016-host-kit.md); re-exported here.
export { driverOfInstance, summaryOfLine, taskOfLine } from './host-kit/rows.ts';
