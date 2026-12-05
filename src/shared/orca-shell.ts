// Orca's lists as Mozel's rows: its repositories (`repo.list`) and their worktrees
// (`worktree.list`) are Mozel's projects; its chats (`agent.list`, one row per agent session) are the lines the sidebar
// draws a conversation's row and marks from (`taskOfLine`, `summaryOfLine` of t3-shell.ts, every host's). Pure: the
// shapes were read from recorded traffic of Orca 1.4.271 (tests/fixtures/orca/calls.jsonl) and its contracts.

import type { HostLine, HostProject } from './agent-hosts.ts';
import { orcaThreadId } from './orca-wire.ts';

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const strOr = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** A worktree of a repository, as Orca lists it: where a chat runs. */
export interface OrcaWorktree {
  id: string;
  repoId: string;
  path: string;
  /** The branch without `refs/heads/`. */
  branch: string | null;
  isMain: boolean;
  displayName: string;
}

export function worktreeOf(raw: unknown): OrcaWorktree | null {
  const w = rec(raw);
  const id = str(w['id']);
  const path = str(w['path']);
  if (!id || !path) return null;
  return { id, repoId: str(w['repoId']), path, branch: strOr(str(w['branch']).replace(/^refs\/heads\//, '')), isMain: w['isMainWorktree'] === true, displayName: str(w['displayName']) };
}

/** A repository of Orca's as Mozel's project: its folder is the project's root. */
export function projectOf(raw: unknown): HostProject | null {
  const r = rec(raw);
  const id = str(r['id']);
  const root = str(r['path']);
  if (!id || !root) return null;
  const colour = /^#[0-9a-fA-F]{6}$/.test(str(r['badgeColor'])) ? str(r['badgeColor']) : null;
  const title = str(r['displayName']) || root.split('/').filter(Boolean).at(-1) || root;
  return { id, title, root, icon: colour ? { kind: 'monogram', value: title.slice(0, 1).toUpperCase(), colour } : null, favicon: null, pinned: false, archived: false, updatedAt: num(r['addedAt']) ?? 0, defaultModel: null };
}

/**
 * One chat as Orca's status feed says it (`agentSession.subscribeStatus`: a `StatusSummary` per chat, pushed as it
 * changes): richer than the list (the model, the modes, what waits), so a line read from it says more. `status` is
 * Orca's projection: `working`, `attention` (an approval or a question waits), `idle`, or null before anything was said.
 */
/**
 * What a chat of Orca's still runs after its turn ended, in words, or null: its sub-agents and background shells
 * (`children`, live unless `done` or `idle`, Orca's `childWorkLiveness`), and a roster Orca could not read whole
 * (`backgroundTasks.incomplete`). Orca's row works then (`foldAgentLeadStatus`: a sub-agent "working", a shell
 * "monitoring").
 */
export function orcaHeld(raw: unknown): string | null {
  const s = rec(raw);
  const children = Array.isArray(s['children']) ? (s['children'] as unknown[]).map(rec) : [];
  const live = children.filter((child) => !['done', 'idle'].includes(str(child['state'])));
  const agents = live.filter((child) => str(child['kind']) === 'agent').length;
  if (live.length === 0) return rec(s['backgroundTasks'])['incomplete'] === true ? 'Background work running' : null;
  if (agents === live.length) return agents === 1 ? 'Waiting on a subagent' : `Waiting on ${agents} subagents`;
  return 'Background work running';
}

export function lineOfStatus(raw: unknown, worktrees: ReadonlyMap<string, OrcaWorktree>): HostLine | null {
  const s = rec(raw);
  const id = str(s['sessionId']);
  if (!id) return null;
  const worktree = worktrees.get(str(s['workspaceId'])) ?? null;
  const status = str(s['status']);
  const working = status === 'working';
  const attention = status === 'attention' || s['awaitsAnswer'] === true;
  const asksQuestion = s['attentionAsksOnlyQuestions'] === true || (attention && !s['awaitsApproval'] && (s['awaitsBlockingQuestion'] !== undefined || s['awaitsAnswer'] === true));
  const updatedAt = num(s['updatedAt']) ?? 0;
  const agent = str(s['agent']);
  const outcome = str(s['turnOutcome']);
  const failed = !working && !attention && /fail|error/i.test(outcome);
  const approval = rec(s['awaitsApproval']);
  return {
    id,
    threadId: orcaThreadId(id),
    projectId: worktree?.repoId ?? str(s['workspaceId']).split('::')[0] ?? '',
    title: str(s['conversationName']) || str(s['latestPrompt']).split('\n')[0]!.trim().slice(0, 80) || 'New chat',
    providerInstanceId: agent,
    agentName: agent,
    model: strOr(s['model']) ?? strOr(s['reportedModel']),
    runtimeMode: str(s['permissionMode']),
    interactionMode: str(s['interactionMode']) || 'default',
    branch: worktree?.branch ?? null,
    worktreePath: worktree && !worktree.isMain ? worktree.path : null,
    status: failed ? 'failed' : working ? 'running' : 'idle',
    activity: working ? 'running' : null,
    pending: attention ? { id: `${id}-asks`, kind: asksQuestion ? 'user_input' : 'permission', blocking: !(s['awaitsAnswer'] === true && status !== 'attention'), at: num(s['statusStartedAt']) ?? updatedAt } : null,
    lastError: failed ? outcome : null,
    lastSaid: str(s['lastAssistantMessage']) || (Object.keys(approval).length > 0 ? `Asks to run ${str(approval['tool'])}` : ''),
    workingSince: working ? (num(s['statusStartedAt']) ?? updatedAt) : null,
    lastRunEnded: !working && status === 'idle' ? (num(s['statusStartedAt']) ?? updatedAt) : null,
    lastVisited: null,
    settled: null,
    snoozedUntil: null,
    archived: false,
    deleted: false,
    limitedUntil: null,
    held: working || attention ? null : orcaHeld(s),
    planWaits: false,
    pinned: false,
    pinOrder: null,
    autoSettle: false,
    tags: [],
    pullRequest: null,
    createdAt: updatedAt,
    updatedAt,
  };
}

/**
 * Orca's states of a chat in its list (`structured-agent-session-agent-status.ts`): `working` (a run), `blocked` (an
 * approval waits), `waiting` (a question waits), `done`; others read as idle.
 */
const WORKING = new Set(['working', 'running', 'thinking', 'starting']);
const BLOCKED = new Set(['blocked', 'waiting-approval', 'needs-approval', 'asking']);
const ASKING = new Set(['waiting']);

/**
 * One chat of Orca's list as a line: its project is its worktree's repository, its folder the worktree's. What the list
 * does not say (the model, the mode) is null until the chat is followed; `agentName` is Orca's agent id (its own word),
 * `activity` says whether a run is at work.
 */
export function lineOf(raw: unknown, worktrees: ReadonlyMap<string, OrcaWorktree>): HostLine | null {
  const a = rec(raw);
  const id = str(a['orcaSessionId']) || str(a['sessionId']);
  if (!id) return null;
  const worktree = worktrees.get(str(a['worktreeId'])) ?? null;
  const state = str(a['state']);
  const working = WORKING.has(state);
  const blocked = BLOCKED.has(state) || ASKING.has(state);
  const updatedAt = num(a['updatedAt']) ?? 0;
  const agent = str(a['agent']);
  return {
    id,
    threadId: orcaThreadId(id),
    projectId: worktree?.repoId ?? str(a['repoId']),
    title: str(a['title']) || str(a['lastUserMessage']) || 'New chat',
    providerInstanceId: agent,
    agentName: agent,
    model: strOr(a['model']),
    runtimeMode: str(a['permissionMode']) || '',
    interactionMode: str(a['interactionMode']) || 'default',
    branch: worktree?.branch ?? null,
    worktreePath: worktree && !worktree.isMain ? worktree.path : null,
    status: state === 'error' || state === 'failed' ? 'failed' : working ? 'running' : 'idle',
    activity: working ? 'running' : null,
    pending: blocked ? { id: `${id}-asks`, kind: ASKING.has(state) ? 'user_input' : 'permission', blocking: true, at: updatedAt } : null,
    lastError: null,
    lastSaid: str(a['lastAssistantMessage']),
    workingSince: working ? updatedAt : null,
    lastRunEnded: !working && state === 'done' ? updatedAt : null,
    lastVisited: null,
    settled: null,
    snoozedUntil: null,
    archived: a['archived'] === true || a['closed'] === true,
    deleted: false,
    limitedUntil: null,
    planWaits: false,
    pinned: false,
    pinOrder: null,
    autoSettle: false,
    tags: [],
    pullRequest: null,
    createdAt: num(a['createdAt']) ?? updatedAt,
    updatedAt,
  };
}
