// The services around tasks: a project's evals, guides and reviews, stashes and drafts, the score's notes and
// tasks' names; and the light agent a one-off question goes to.

import path from 'node:path';
import type { EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { gitLogSince } from '../git.ts';
import type { TaskManager } from '../tasks.ts';
import { Evals } from '../evals.ts';
import { type Task } from '../../shared/tasks.ts';
import type { KeptThreads } from '../agent/kept-threads.ts';
import { agentEnvironment } from '../agent/shell-env.ts';
import { driverOf } from '../../shared/agent.ts';
import { Guides } from '../guides.ts';
import { Reviews } from '../reviews.ts';
import { ScoreNotes } from '../score-notes.ts';
import type { OnceAgent } from '../agent/once.ts';
import { Drafts } from '../drafts.ts';
import { Stashes } from '../stashes.ts';
import { DraftStarter } from '../quick-tasks.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import { hostAgent, type MozelAi } from '../mozel-ai.ts';
import type { T3Start } from './types.ts';

/** What the services need from bootstrap. */
interface TaskServiceDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly mozelAi: MozelAi;
  readonly scratchDir: string;
  readonly projectOf: (threadId: string) => string | null;
  readonly t3Tasks: () => Task[];
  readonly agents: KeptThreads;
  readonly tasks: TaskManager;
  readonly launchInT3: (_input: T3Start) => Promise<string>;
  readonly t3TaskSoon: (_threadId: string) => Promise<Task>;
}

/**
 * Makes the services around tasks (bootstrap loads them once the IPC handlers are registered).
 */
export function createTaskServices(deps: TaskServiceDeps) {
  const { userData, settings, state, send, hosts, mozelAi, scratchDir, projectOf, t3Tasks, agents, tasks } = deps;
  // A project's evals: each case by each chosen agent in a worktree of its own, its check after the first turn.
  const evals = new Evals({
    dir: path.join(userData, 'evals'),
    start: async ({ folder, prompt, presetId, access, race }) => {
      const threadId = await deps.launchInT3({ prompt, presetId, cwd: folder, isolation: 'worktree', tags: [`eval:${race}`], start: { access, plan: false, behind: true } });
      const task = await deps.t3TaskSoon(threadId);
      return { taskId: task.id, folder: task.folder };
    },
    folderOf: (taskId) => tasks.get(taskId)?.folder ?? t3Tasks().find((task) => task.id === taskId)?.folder ?? null,
    environment: agentEnvironment,
    changed: (folder) => send('evals:update', { folder }),
  });

  /** The projects open in Mozel, as an agent may see them: not those of a private space, not the folder of tasks without one. */
  const openProjects = (): Array<{ name: string; folder: string }> => {
    const found: Array<{ name: string; folder: string }> = [];
    for (const space of state.listSpaces()) {
      if (space.private) continue;
      for (const group of space.groups) if (group.root !== null && group.root !== scratchDir && !found.some((project) => project.folder === group.root)) found.push({ name: group.name, folder: group.root });
    }
    return found;
  };
  // Review guides: the task's agent reads its changes (read-only) and writes a tour of them.
  const guides = new Guides({
    file: path.join(userData, 'guides.json'),
    changes: async (taskId) => {
      const task = tasks.get(taskId);
      const changes = await tasks.changes(taskId, true);
      if (!task || !changes?.against) return null;
      return { dir: task.branch ? task.folder : task.root, against: changes.against, base: task.base ?? 'where the task began', title: task.title, files: changes.files };
    },
    diff: (taskId, file, untracked) => tasks.diff(taskId, file, untracked),
    log: (dir, against) => gitLogSince(dir, against),
    // The model for small jobs, through its host (never the task's program), in the task's project.
    program: (taskId) => {
      const task = tasks.get(taskId);
      return Promise.resolve(task ? hostAgent(mozelAi, 'helpers', `Mozel asks: about ${task.title}`, task.root) : null);
    },
    // No instructions of the user's for guides.
    instructions: () => '',
    changed: (taskId) => send('guide:update', { taskId }),
  });
  // A review of a task's changes by an agent the user chooses: what is wrong, by weight, each handed
  // to the task's own agent by a press. Claude Code, Codex and the ACP agents with a planning mode can review.
  const reviews = new Reviews({
    file: path.join(userData, 'reviews.json'),
    material: (taskId) => guides.material(taskId),
    reviewers: (taskId) => {
      const own = tasks.get(taskId)?.presetId;
      const able = settings.presets().filter((preset) => preset.kind === 'agent' && preset.command.trim() !== '' && driverOf(preset) !== null);
      return [...able.filter((preset) => preset.id === own), ...able.filter((preset) => preset.id !== own)].map((preset) => ({ presetId: preset.id, name: preset.name }));
    },
    // The reviewer the user picked, asked through the host of Mozel's one-shot asks on that agent's provider (Claude
    // Code's → Claude, Codex's → Codex) and its model: never its program on this Mac. Another agent cannot be asked so.
    agent: (presetId) => {
      const preset = settings.presets().find((candidate) => candidate.id === presetId);
      const driver = preset ? driverOf(preset) : null;
      if (!preset || (driver !== 'claude' && driver !== 'codex')) return Promise.resolve(null);
      return Promise.resolve(hostAgent(mozelAi, 'once', `Mozel asks: a review by ${preset.name}`, null, { instanceId: driver === 'codex' ? 'codex' : 'claudeAgent', model: preset.model ?? null }));
    },
    changed: (taskId) => send('review:update', { taskId }),
  });
  const stashes = new Stashes(path.join(userData, 'stashes.json'));
  const drafts = new Drafts({ file: path.join(userData, 'drafts.json'), changed: (list) => send('drafts:update', list) });
  // A kept task started by a press: made exactly as one started from the desk, with its preset's own leave (never
  // more), in a worktree of its own, behind what is in front.
  const pickup = new DraftStarter({
    drafts,
    start: async (draft) => {
      // In the project for a host that makes no worktree for a chat (Orca): asked for one, it refuses the start.
      const known = hosts.projectOfRoot(draft.folder)?.host ?? null;
      await deps.launchInT3({ prompt: draft.prompt, presetId: draft.presetId, cwd: draft.folder, isolation: known && !known.capabilities().worktree ? 'local' : 'worktree', start: { behind: true } });
    },
  });
  /**
   * Who writes the score's summaries of a conversation (main/score-notes.ts; only for turns the score shows): Mozel's own
   * AI for helpers (Settings › Agents), a short thread of the chosen host in the conversation's project. What stands in
   * the way is said when it is asked.
   */
  const lightAgentOf = (threadId: string): Promise<(OnceAgent & { by: string }) | null> => {
    if (hosts.isHosted(threadId)) {
      const root = hosts.of(threadId)?.line(threadId)?.projectId;
      const project = root ? hosts.of(threadId)?.projectList().find((one) => one.id === root) : undefined;
      return Promise.resolve(hostAgent(mozelAi, 'helpers', `Mozel asks: ${hosts.of(threadId)?.line(threadId)?.title ?? 'a conversation'}`, project?.root));
    }
    const thread = agents.thread(threadId);
    if (!thread) return Promise.resolve(null);
    return Promise.resolve(hostAgent(mozelAi, 'helpers', `Mozel asks: ${thread.title || 'a conversation'}`, projectOf(threadId)));
  };
  /**
   * One-shot asks of the terminal and the wiki on the model for small jobs: a short thread of the chosen host,
   * in the project of `root` where the host knows it (it may read there), on the chosen provider and model. No program
   * of this Mac is asked: what stands in the way (the host off, not paired, without the provider) is said in words.
   */
  const onceAgentFor = (title: string, root?: string | null): OnceAgent & { by: string; name: string } => hostAgent(mozelAi, 'once', title, root);
  const scoreNotes = new ScoreNotes({
    file: path.join(userData, 'score-notes.json'),
    dir: path.join(userData, 'score-notes'),
    on: () => settings.get().lightModel,
    agent: lightAgentOf,
    changed: (threadId) => send('score:update', { threadId }),
  });

  return {
    evals, openProjects, guides, reviews, stashes, drafts, pickup,
    onceAgentFor, scoreNotes,
  };
}
