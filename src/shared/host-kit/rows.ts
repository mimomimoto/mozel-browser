// A host's line (a thread nobody opened in Mozel) as the sidebar draws it: its summary and the task-like facts of its row
// (docs/decisions/0016-host-kit.md, the host kit). Every host's: Orca passes its own lines and puts its
// preset over the one named here. Moved from shared/t3-shell.ts (step 0), which re-exports it until T3's own turn (T7);
// T3's preset as the default and T3's reading of a linked pull request stay as they were until then.

import type { AgentDriverId, ThreadSummary } from '../agent.ts';
import type { Task } from '../tasks.ts';
import type { HostLine, HostProject } from '../agent-hosts.ts';
import { T3_PRESET } from '../t3-wire.ts';
import { pullOfLink } from '../t3-pull.ts';
import { shortId } from './ids.ts';

/** Which of Mozel's ways of speaking to an agent a T3 provider is nearest to (for its usage meter and its words). */
export function driverOfInstance(instanceId: string): AgentDriverId {
  if (instanceId === 'claudeAgent' || instanceId.startsWith('claude')) return 'claude';
  if (instanceId === 'codex' || instanceId.startsWith('codex')) return 'codex';
  return 'acp';
}

/** At work as T3's sidebar says it (`resolveSidebarThreadStatus`): a run queued behind another is "Connecting" there. */
const WORKING = new Set(['preparing', 'starting', 'running', 'waiting', 'queued']);

/**
 * A thread's line in Mozel's sidebar from the shell alone (a thread nobody opened in Mozel): where it stands as T3's own
 * inbox says it (a request that blocks waits for the user; a run at work works; a failed run or an error failed), what
 * it said last, and whether that was read (its run ended after the last visit).
 */
export function summaryOfLine(line: HostLine, cwd: string): ThreadSummary {
  const blocking = line.pending !== null && line.pending.blocking;
  // Work the host waits on after its run ended (a sub-agent, an awaited background command) keeps it at work.
  const held = !blocking && line.status !== 'failed' && Boolean(line.held);
  const working = (line.activity !== null ? WORKING.has(line.activity) : WORKING.has(line.status)) || held;
  const failed = !working && !blocking && (line.status === 'failed' || line.lastError !== null);
  const status: ThreadSummary['status'] = blocking ? 'waiting' : working ? 'working' : failed ? 'failed' : 'idle';
  const ask: ThreadSummary['ask'] = blocking
    ? { id: shortId('q', line.pending!.id), kind: line.pending!.kind === 'user_input' ? 'question' : 'permission', title: line.pending!.kind === 'user_input' ? 'A question' : askWords(line.pending!.kind), detail: '', choices: [] }
    : line.planWaits
      ? { id: 'plan', kind: 'plan', title: 'A plan to approve', detail: '', choices: [] }
      : null;
  const unseen = !working && line.lastRunEnded !== null && (line.lastVisited === null || line.lastRunEnded > line.lastVisited);
  return {
    id: line.threadId,
    title: line.title,
    presetId: T3_PRESET,
    driver: driverOfInstance(line.providerInstanceId),
    cwd,
    status,
    statusText: failed ? (line.lastError ?? '') : held ? line.held! : '',
    ask,
    waiting: blocking || line.planWaits ? 1 : 0,
    askAt: line.pending?.at ?? null,
    failed: failed ? (line.lastError ?? 'It stopped on an error').slice(0, 160) : null,
    unseen,
    doing: working ? 'working' : '',
    lastSaid: line.lastSaid.slice(-400),
    workingSince: working ? line.workingSince : null,
    helpers: 0,
    queued: 0,
    served: [],
    snooze: line.snoozedUntil,
    settled: line.settled,
    resident: false,
    limited: line.limitedUntil,
    updatedAt: line.updatedAt,
    runsOn: { agent: line.providerInstanceId, model: line.model },
  };
}

function askWords(kind: string): string {
  if (kind === 'command') return 'Command: asks to run it';
  if (kind === 'file-change') return 'Edit: asks to change a file';
  if (kind === 'file-read') return 'Read: asks to read a file';
  return 'Asks for permission';
}

/**
 * The facts of a task that the sidebar draws a conversation's row from (its mark, its project, its branch), for a T3
 * thread: Mozel keeps no task of its own for it (T3 holds its worktree and its branch), so nothing here can be merged,
 * pushed or put away by Mozel; those stay T3's.
 */
export function taskOfLine(line: HostLine, project: HostProject | null, tabId: string | null, quick = false): Task {
  const root = project?.root ?? line.worktreePath ?? '/';
  return {
    ...(quick ? { quick: true } : {}),
    id: line.threadId,
    title: line.title,
    prompt: '',
    presetId: T3_PRESET,
    root,
    repository: false,
    isolation: line.worktreePath ? 'worktree' : 'local',
    branch: line.branch,
    base: null,
    baseCommit: null,
    folder: line.worktreePath ?? root,
    sessionId: null,
    threadId: line.threadId,
    tabId,
    createdAt: line.createdAt,
    phase: 'ready',
    error: null,
    note: null,
    copied: 0,
    outcome: null,
    // Its pull request as T3 links it to the thread (T3 watches the host for it): shown without asking anyone.
    pull: line.pullLink ? pullOfLink(line.pullLink) : null,
    // A sub-agent stands under its lead. A helper (no transcript of its own) is marked so: it has no row unless it
    // waits for the user; one with words of its own is a conversation its lead started, with a row.
    ...(line.subagentOf ? { parent: line.subagentOf, ...(line.subagentOwn ? {} : { subagent: true as const }) } : {}),
    askedBy: null,
    stackedOn: null,
    archivedAt: null,
  };
}
