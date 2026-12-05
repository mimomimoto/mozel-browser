// A host of conversations that stands in for one Mozel has no adapter for yet (shared/agent-hosts.ts), in tests only:
// `MOZEL_HOST_STAND_IN` names a JSON file that says which host it is, whether it is on and connected, its projects and
// its threads (each with its provider and model, and whether a run is at work). The file is read again whenever it
// changes, so a test turns a thread to work, takes the host away or turns it off by writing the file. It lists and
// follows nothing: every verb of the conversation refuses in words. Never registered outside a test (`standInHostId`
// is null without the variable), and never a way to anything on the machine: it reads one file the test wrote.

import { readFileSync, watchFile, unwatchFile } from 'node:fs';
import { HOST_INFO, isHostId, conversationIdOf, type AgentHost, type AgentHostCapabilities, type AgentHostId, type AgentHostState, type HostLine, type HostProject } from '../shared/agent-hosts.ts';
import type { ThreadSummary } from '../shared/agent.ts';
import { summaryOfLine, taskOfLine } from '../shared/host-kit/rows.ts';
import type { Task } from '../shared/tasks.ts';

/** What the file says: the host, its link, its projects and its threads. Anything left out takes the quiet default. */
export interface StandInSpec {
  hostId: AgentHostId;
  enabled?: boolean;
  kind?: AgentHostState['kind'];
  version?: string;
  projects?: Array<{ id: string; title: string; root: string }>;
  threads?: Array<{
    id: string;
    projectId: string;
    title: string;
    providerInstanceId?: string;
    model?: string | null;
    /** `running` is a run at work; `idle` rests; `failed` stopped on an error; `waiting` asks the user a question. */
    status?: 'running' | 'idle' | 'failed' | 'waiting';
    /** Helpers its turn runs (sub-agents with no conversation of their own). */
    helpers?: number;
    workingSince?: number | null;
    lastSaid?: string;
    pinned?: boolean;
  }>;
}

const NO_CAPS: AgentHostCapabilities = { pairing: 'none', scopes: false, queue: false, steer: false, projects: true, scratch: false, worktree: false, settle: false, snooze: false, pin: false, archive: false, delete: false, fork: false, markUnread: false, rename: false, autoSettle: false, plan: false, model: false, effort: false, access: false, search: false, openApp: false };

/** The host the variable names, when a test set it; null in every ordinary run. */
export function standInHostId(env: NodeJS.ProcessEnv = process.env): AgentHostId | null {
  const file = env['MOZEL_HOST_STAND_IN'];
  if (!file) return null;
  try {
    const spec = JSON.parse(readFileSync(file, 'utf8')) as Partial<StandInSpec>;
    return typeof spec.hostId === 'string' && isHostId(spec.hostId) ? spec.hostId : null;
  } catch {
    return null;
  }
}

/** A line of the host's from the file's words, every field the sidebar reads filled. */
export function standInLine(hostId: AgentHostId, given: NonNullable<StandInSpec['threads']>[number], now: number): HostLine {
  const asked = given.status === 'waiting';
  const status = asked ? 'idle' : (given.status ?? 'idle');
  return {
    id: given.id,
    threadId: conversationIdOf(hostId, given.id),
    projectId: given.projectId,
    title: given.title,
    providerInstanceId: given.providerInstanceId ?? 'claude',
    model: given.model ?? null,
    runtimeMode: 'approval-required',
    interactionMode: 'default',
    branch: null,
    worktreePath: null,
    status,
    activity: status === 'running' ? 'running' : null,
    pending: asked ? { id: `q-${given.id}`, kind: 'user_input', blocking: true, at: now - 60_000 } : null,
    lastError: status === 'failed' ? 'It stopped on an error' : null,
    lastSaid: given.lastSaid ?? '',
    workingSince: status === 'running' ? (given.workingSince ?? now - 60_000) : null,
    lastRunEnded: status === 'idle' ? now - 3_600_000 : null,
    lastVisited: now,
    settled: null,
    snoozedUntil: null,
    archived: false,
    deleted: false,
    limitedUntil: null,
    planWaits: false,
    pinned: given.pinned ?? false,
    pinOrder: null,
    autoSettle: false,
    tags: [],
    pullRequest: null,
    createdAt: now - 7_200_000,
    updatedAt: now - (status === 'idle' ? 3_600_000 : 0),
  };
}

/**
 * The stand-in, reading `file`; `changed` is told after every read (the registry's cards and the rows are drawn again).
 * `stop` ends the watch.
 */
export function standInHost(file: string, changed: () => void): (AgentHost & { stop(): void }) | null {
  let spec: StandInSpec;
  try {
    spec = JSON.parse(readFileSync(file, 'utf8')) as StandInSpec;
  } catch {
    return null;
  }
  if (!isHostId(spec.hostId)) return null;
  const hostId = spec.hostId;
  const read = (): void => {
    try {
      const next = JSON.parse(readFileSync(file, 'utf8')) as StandInSpec;
      if (next.hostId !== hostId) return;
      spec = next;
    } catch {
      return;
    }
    changed();
  };
  watchFile(file, { interval: 150 }, read);
  const refuse = (): Promise<never> => Promise.reject(new Error(`${HOST_INFO[hostId].name} (a stand-in) has no conversation to act on`));
  const projects = (): HostProject[] => (spec.projects ?? []).map((one) => ({ id: one.id, title: one.title, root: one.root, icon: null, favicon: null, pinned: false, archived: false, updatedAt: 0, defaultModel: null }));
  const lines = (): HostLine[] => {
    const now = Date.now();
    return (spec.threads ?? []).map((one) => standInLine(hostId, one, now));
  };
  const connected = (): boolean => (spec.enabled ?? true) && (spec.kind ?? 'connected') === 'connected';
  const host: AgentHost & { stop(): void } = {
    id: hostId,
    name: HOST_INFO[hostId].name,
    get on() {
      return spec.enabled ?? true;
    },
    capabilities: () => NO_CAPS,
    scopesAsked: () => [],
    pairingWords: () => ({ hint: '', placeholder: '' }),
    state: (): AgentHostState => ({
      kind: spec.enabled ?? true ? (spec.kind ?? 'connected') : 'off',
      origin: connected() ? 'stand-in' : null,
      version: spec.version ?? null,
      label: null,
      projects: connected() ? projects().length : 0,
      threads: connected() ? lines().length : 0,
      said: connected() ? '' : `${HOST_INFO[hostId].name} is not running`,
      scopes: [],
    }),
    setEnabled: (on) => {
      spec = { ...spec, enabled: on };
      changed();
    },
    wake: () => undefined,
    shutdown: () => unwatchFile(file, read),
    stop: () => unwatchFile(file, read),
    whyNot: () => (connected() ? null : `${HOST_INFO[hostId].name} is not running`),
    pairWith: refuse,
    forget: () => Promise.resolve(),
    openApp: () => Promise.resolve(false),
    projectList: projects,
    projectOfRoot: (root) => projects().find((one) => one.root === root) ?? null,
    scratchProject: () => null,
    isScratch: () => false,
    threads: () =>
      lines().flatMap((line) => {
        const project = projects().find((one) => one.id === line.projectId) ?? null;
        return project ? [{ ...line, root: project.root, project }] : [];
      }),
    line: (threadId) => lines().find((one) => one.threadId === threadId) ?? null,
    owns: (threadId) => lines().some((one) => one.threadId === threadId),
    summaries: (): ThreadSummary[] => host.threads().map((line) => ({ ...summaryOfLine(line, line.root), helpers: spec.threads?.find((one) => one.id === line.id)?.helpers ?? 0 })),
    tasks: (tabOf): Task[] => host.threads().map((line) => taskOfLine(line, line.project, tabOf(line.threadId))),
    archivedOf: () => [],
    facts: () => undefined,
    thread: () => undefined,
    view: () => null,
    working: () => lines().some((line) => line.status === 'running'),
    send: refuse,
    interrupt: refuse,
    answer: refuse,
    configure: refuse,
    providerChoices: () => ({ offered: [], why: null }),
    rename: refuse,
    settle: refuse,
    archive: refuse,
    unarchive: refuse,
    remove: refuse,
    snooze: refuse,
    snoozeTimes: () => [],
    pin: refuse,
    markUnread: refuse,
    autoSettle: refuse,
    fork: refuse,
    seen: () => Promise.resolve(),
    draft: () => undefined,
    queued: refuse,
    turnFiles: () => [],
    turnDiff: refuse,
    launch: refuse,
    ensureScratch: refuse,
    createFromThread: refuse,
    search: () => Promise.resolve([]),
  };
  return host;
}
