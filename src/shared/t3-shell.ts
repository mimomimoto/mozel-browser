// T3 Code's list of projects and threads (its "shell", `orchestration.subscribeShell`) as Mozel
// shows it: a thread's row (summary, mark), the task-like facts for a conversation's sidebar row,
// and a project's name and picture. Pure; the shapes are T3 Code 0.1.11's
// (tests/fixtures/t3/frames-shell.jsonl).

import type { HostLine, HostProject } from './agent-hosts.ts';
import { mozelThreadId } from './t3-wire.ts';
import { obj, str, strOrNull, timeOf } from './json.ts';

export type T3Project = HostProject;

export function projectOf(raw: unknown): T3Project | null {
  const p = obj(raw);
  const id = str(p['id']);
  const root = str(p['workspaceRoot']);
  if (!id || !root) return null;
  const icon = obj(p['projectIcon']);
  // T3's three kinds (contracts' ProjectIconOverride): an icon from its set by name, an emoji, letters;
  // each with a colour except the emoji. An older lucide icon with letters is read as the letters
  // (T3's own `fromLegacyMonogram`).
  const letters = str(icon['monogramText']) || str(icon['monogram']);
  const kind = icon['kind'] === 'emoji' ? 'emoji' : icon['kind'] === 'monogram' || (icon['kind'] === 'lucide' && letters !== '') ? 'monogram' : icon['kind'] === 'lucide' ? 'lucide' : null;
  const value = kind === 'emoji' ? str(icon['emoji']) : kind === 'monogram' ? str(icon['text']) || letters : kind === 'lucide' ? str(icon['name']) : '';
  return {
    id,
    title: str(p['title']) || root.split('/').filter(Boolean).pop() || 'Project',
    root,
    icon: kind && value ? { kind, value, colour: strOrNull(icon['color']) } : null,
    favicon: strOrNull(p['faviconPath']),
    pinned: timeOf(p['pinnedAt']) !== null,
    archived: timeOf(p['archivedAt']) !== null,
    updatedAt: timeOf(p['updatedAt']) ?? 0,
    defaultModel: p['defaultModelSelection'] && typeof p['defaultModelSelection'] === 'object' ? obj(p['defaultModelSelection']) : null,
  };
}

/** T3's own "No project" (its `projects.ensureScratch`): its title, and its folder under T3's home. */
export function isScratchProject(project: Pick<T3Project, 'title' | 'root'>): boolean {
  return project.title === 'No project' && /[\\/]scratch$/.test(project.root);
}

/** One shell thread as Mozel reads it: the facts every host gives a row (shared/agent-hosts.ts). */
export type T3Line = HostLine;

/** T3 icon names (lucide's set) that map to one of Mozel's ready-made icons (shared/space-icons.ts). */
const LUCIDE_TO_MOZEL: Record<string, string> = { 'book-open': 'book', 'square-terminal': 'terminal', 'code-xml': 'code', 'code-2': 'code', 'graduation-cap': 'cap', 'gamepad-2': 'gamepad', 'shopping-bag': 'bag', coffee: 'cup', 'dollar-sign': 'money', 'chart-bar': 'chart', 'bar-chart': 'chart', 'chart-line': 'chart', newspaper: 'news', 'message-circle': 'chat', 'message-square': 'chat', users: 'people', lightbulb: 'bulb', 'flask-conical': 'flask', clapperboard: 'film', brush: 'palette', 'pen-line': 'pencil', 'house': 'home' };

/** A T3 project's icon in Mozel's kinds (shared/project-icons.ts): an emoji or letters as its glyph, a T3 set icon as Mozel's ready-made icon of the same name when there is one, else the project's first letter. `ids` are Mozel's icon ids. Null when T3 gives none (main reads its favicon from the file). */
export function markOfT3(project: Pick<T3Project, 'icon' | 'title'>, ids: ReadonlySet<string>): { icon: string } | { glyph: string } | null {
  const icon = project.icon;
  if (!icon) return null;
  if (icon.kind === 'emoji' || icon.kind === 'monogram') return { glyph: icon.value };
  const named = ids.has(icon.value) ? icon.value : LUCIDE_TO_MOZEL[icon.value];
  if (named && ids.has(named)) return { icon: named };
  const first = [...project.title.trim()][0];
  return first ? { glyph: first.toUpperCase() } : null;
}

/** The two letters T3's clients draw for a project with neither icon nor favicon (T3's `apps/web/src/projectIdentity.ts`, `projectMonogram`): the first letter of the first word, then a digit of that word, else the first letter of the last word, else the first word's last letter. "Mozel test" is MT, "notebook" NK. */
export function t3Monogram(title: string): string {
  const words = title.normalize('NFKC').trim().match(/[\p{L}\p{N}]+/gu) ?? [];
  const firstWord = words[0];
  if (!firstWord) return 'PR';
  const glyphs = Array.from(firstWord);
  const first = glyphs[0] ?? 'P';
  const second = glyphs.slice(1).find((glyph) => /\p{N}/u.test(glyph)) ?? (words.length > 1 ? Array.from(words.at(-1) ?? '')[0] : glyphs.at(-1)) ?? first;
  return Array.from(`${first}${second}`.toUpperCase()).slice(0, 2).join('');
}

/** What a T3 thread waits on after its run ended, in T3's words (its `presentPendingBackgroundWork`), or null. Work holds the thread as T3's `backgroundWorkHoldsCompletion` says: a sub-agent or background task always, a command or monitor only when the agent said it waits on it (`awaited`). A failed thread holds nothing. */
export function t3Held(raw: unknown, status: string): string | null {
  if (status === 'failed' || !Array.isArray(raw)) return null;
  const held = (raw as unknown[]).map(obj).filter((task) => task['awaited'] === true || task['kind'] === 'subagent' || task['kind'] === 'background_task');
  if (held.length === 0) return null;
  const subagents = held.filter((task) => task['kind'] === 'subagent').length;
  if (held.length === 1) {
    const label = str(held[0]!['description']) || str(held[0]!['command']);
    return subagents === 1 ? 'Waiting on a subagent' : label ? `Waiting · ${label.slice(0, 80)}` : 'Waiting on background work';
  }
  return subagents === held.length ? `Waiting on ${held.length} subagents` : `Waiting on ${held.length} tasks`;
}

export function lineOf(raw: unknown, location: string): T3Line | null {
  const t = obj(raw);
  const id = str(t['id']);
  if (!id) return null;
  const pending = t['pendingRuntimeRequest'] ? obj(t['pendingRuntimeRequest']) : null;
  const latest = obj(t['latestVisibleMessage']);
  const selection = obj(t['modelSelection']);
  // A sub-agent's thread names its parent (`thread:subagent:…` beside its lead).
  const lineage = obj(t['lineage']);
  const parent = str(lineage['relationshipToParent']) === 'subagent' ? str(lineage['parentThreadId']) : '';
  // Its own transcript: T3 lets a child receive messages unless its provider created it (contracts'
  // `isProviderNativeSubagentThread`: `creationSource: provider`), and one the user wrote in has its
  // own words too. A provider's helper runs within its lead's run and holds only what that run gave it.
  const source = str(t['creationSource']);
  const own = parent !== '' && ((source !== '' && source !== 'provider') || timeOf(t['latestUserAuthoredMessageAt']) !== null);
  return {
    ...(parent ? { subagentOf: mozelThreadId(parent) } : {}),
    ...(own ? { subagentOwn: true as const } : {}),
    id,
    threadId: mozelThreadId(id),
    projectId: str(t['projectId']),
    title: str(t['title']) || 'New thread',
    providerInstanceId: str(t['providerInstanceId']) || str(selection['instanceId']),
    model: strOrNull(selection['model']),
    runtimeMode: str(t['runtimeMode']) || 'full-access',
    interactionMode: str(t['interactionMode']) || 'default',
    branch: strOrNull(t['branch']),
    worktreePath: strOrNull(t['worktreePath']),
    status: str(t['status']) || 'idle',
    activity: strOrNull(t['activityRunStatus']),
    pending: pending && str(pending['id']) ? { id: str(pending['id']), kind: str(pending['kind']), blocking: pending['blocking'] !== false, at: timeOf(pending['createdAt']) ?? 0 } : null,
    lastError: strOrNull(t['lastError']),
    lastSaid: latest['role'] === 'assistant' ? str(latest['text']) : '',
    workingSince: timeOf(t['activityRunStartedAt']) ?? timeOf(t['latestRunStartedAt']),
    lastRunEnded: timeOf(t['latestRunCompletedAt']),
    lastVisited: timeOf(t['lastVisitedAt']),
    settled: t['settledOverride'] === 'settled' ? (timeOf(t['settledAt']) ?? 1) : null,
    archived: location === 'archive' || timeOf(t['archivedAt']) !== null,
    deleted: timeOf(t['deletedAt']) !== null,
    limitedUntil: timeOf(t['usageLimitResetAt']),
    held: t3Held(t['pendingBackgroundTasks'], str(t['status'])),
    planWaits: t['hasActionableProposedPlan'] === true && str(t['interactionMode']) === 'plan',
    tags: Array.isArray(t['tags']) ? (t['tags'] as unknown[]).filter((tag): tag is string => typeof tag === 'string') : [],
    pullRequest: pullRequestOf(t['linkedPullRequest'] ?? t['branchPullRequest'] ?? (Array.isArray(t['pullRequests']) ? (t['pullRequests'] as unknown[])[0] : null)),
    ...(t['linkedPullRequest'] || t['branchPullRequest'] ? { pullLink: t['linkedPullRequest'] ?? t['branchPullRequest'] } : {}),
    createdAt: timeOf(t['createdAt']) ?? 0,
    updatedAt: timeOf(t['updatedAt']) ?? 0,
  };
}

function pullRequestOf(raw: unknown): T3Line['pullRequest'] {
  const p = obj(raw);
  if (Object.keys(p).length === 0) return null;
  const number = typeof p['number'] === 'number' ? p['number'] : null;
  const url = strOrNull(p['url']) ?? strOrNull(p['htmlUrl']);
  if (number === null && url === null) return null;
  return { number, url, state: strOrNull(p['state']) ?? strOrNull(p['status']) };
}

const WEEKDAYS: Record<string, number> = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

/** A time typed for a snooze: "in 2 hours" / "in 45 minutes" / "in 3 days", "tomorrow 14:00" / "tomorrow", "monday 9:00" (the next such day), "18:30" (today, or tomorrow when passed), or "2026-11-25 09:00" / "2026-11-25". Null when not a time, or not after now. */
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

// Shared by every host, in the host kit; re-exported here.
export { driverOfInstance, summaryOfLine, taskOfLine } from './host-kit/rows.ts';
