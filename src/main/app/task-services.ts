// The services around tasks: a project's evals, schedules, workflows, guides and reviews, stashes and drafts, the
// score's notes and tasks' names; and starting a lead's child task, and the light agent a one-off question goes to.

import path from 'node:path';
import type { AgentPreset, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { uncommittedFiles, gitLogSince } from '../git.ts';
import type { TaskManager } from '../tasks.ts';
import { Evals } from '../evals.ts';
import { Schedules } from '../schedules.ts';
import { type Task, childPendingNote } from '../../shared/tasks.ts';
import type { AgentEngine } from '../agent/engine.ts';
import { agentEnvironment } from '../agent/shell-env.ts';
import { driverOf, titleFromPrompt, userNamedModel, type AgentThread } from '../../shared/agent.ts';
import { Workflows } from '../workflows.ts';
import { Guides } from '../guides.ts';
import { Reviews } from '../reviews.ts';
import { ScoreNotes } from '../score-notes.ts';
import type { OnceAgent } from '../agent/once.ts';
import { TaskNames } from '../task-names.ts';
import { Drafts } from '../drafts.ts';
import { Stashes } from '../stashes.ts';
import { DraftStarter } from '../quick-tasks.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import { T3_PRESET } from '../../shared/t3-wire.ts';
import { childPlace } from '../../shared/start-agent.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import { hostAgent, type MozelAi } from '../mozel-ai.ts';
import type { T3Start } from './types.ts';
import type { Door } from '../door.ts';

/** What the services need from bootstrap. */
export interface TaskServiceDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly mozelAi: MozelAi;
  readonly hostThread: (threadId: string) => AgentThread | undefined;
  readonly scratchDir: string;
  readonly projectOf: (threadId: string) => string | null;
  readonly t3Tasks: () => Task[];
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly launchInT3: (_input: T3Start) => Promise<string>;
  readonly t3TaskSoon: (_threadId: string) => Promise<Task>;
  readonly door: Door;
}

/**
 * Makes the services around tasks (bootstrap loads them once the IPC handlers are registered).
 */
export function createTaskServices(deps: TaskServiceDeps) {
  const { userData, settings, state, send, hosts, mozelAi, hostThread, scratchDir, projectOf, t3Tasks, agents, tasks } = deps;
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

  // A conversation's heartbeats (`/every`): its words go into its conversation, unless the agent is at work or waits
  // for the user (that beat is let go; the next comes at its time) or the conversation was settled. Gone with its
  // conversation.
  const schedules: Schedules = new Schedules({
    file: path.join(userData, 'schedules.json'),
    start: async (schedule): Promise<void> => {
      const host = hosts.of(schedule.threadId);
      if (host) {
        const line = host.line(schedule.threadId);
        if (!line) {
          schedules.remove(schedule.id);
          return;
        }
        if (line.activity !== null || line.pending || line.settled !== null) return;
        await host.send(schedule.threadId, { text: schedule.prompt, steer: false });
        return;
      }
      const thread = agents.thread(schedule.threadId);
      if (!thread) {
        schedules.remove(schedule.id);
        return;
      }
      if ((thread.status !== 'idle' && thread.status !== 'failed') || thread.settled !== null) return;
      await agents.send(thread.id, { text: schedule.prompt, origin: 'beat' });
    },
    changed: (list) => send('schedules:update', list),
  });

  /** The profiles an agent may choose for a task it starts: agents with a conversation of Mozel's, whose "when to use" the user wrote. */
  const offeredProfiles = (): AgentPreset[] => settings.presets().filter((preset) => preset.kind === 'agent' && preset.command.trim() !== '' && driverOf(preset) !== null && (preset.use ?? '').trim() !== '');

  // The door: the one way in from outside, on this machine only, closed unless the user opens it (Settings › Agents).
  // An agent Mozel started may ask for a task; it always asks first.
  /** Where a task stands, in a few words for an agent. */
  const standsOf = (task: Task): string => {
    const thread = task.threadId ? agents.thread(task.threadId) : undefined;
    return !thread
      ? 'in a terminal'
      : thread.settled !== null
        ? 'settled (done with, and kept)'
        : thread.requests.length > 0
          ? 'waits for the user'
          : thread.status === 'working' || thread.status === 'starting'
            ? 'at work'
            : thread.unseen
              ? 'has answered, not read yet'
              : 'quiet';
  };
  /** The projects open in Mozel, as an agent may see them: not those of a private space, not the folder of tasks without one. */
  const openProjects = (): Array<{ name: string; folder: string }> => {
    const found: Array<{ name: string; folder: string }> = [];
    for (const space of state.listSpaces()) {
      if (space.private) continue;
      for (const group of space.groups) if (group.root !== null && group.root !== scratchDir && !found.some((project) => project.folder === group.root)) found.push({ name: group.name, folder: group.root });
    }
    return found;
  };
  /** A task, read for an agent: where it stands and the last thing its agent said (cut). */
  const readOfTask = (task: Task): string => {
    const thread = task.threadId ? agents.thread(task.threadId) : undefined;
    const said = thread ? [...thread.entries].reverse().find((entry) => entry.kind === 'text' && entry.parent === null) : undefined;
    const words = said?.kind === 'text' ? said.text.trim() : '';
    const last = !thread ? 'It runs in a terminal: what it says is not read here.' : words === '' ? 'It has said nothing yet.' : `The last thing it said:\n${words.length > 8000 ? `${words.slice(0, 8000)}…` : words}`;
    // How many turns it has had: a reader that sent something knows from it when the answer to that has come.
    return `${task.title} (${path.basename(task.root)})\nWhere it stands: ${standsOf(task)}${thread ? `\nTurns: ${thread.turns.length}` : ''}\n\n${last}`;
  };
  /**
   * A task an agent's conversation starts (start_task, a workflow's phase): in its project, with a profile the user
   * offered where it named one (its agent, model and plan), else with its own agent and the model it was given (never a
   * costlier one than the user chose for it); apart in a worktree where the project is a repository. It asks first.
   * `asked`: the conversation is told of each of its turns (a workflow tells it once, at its end).
   */
  const childTask = async (threadId: string, prompt: string, agent: string | null, asked: boolean, model: string | null = null, project: string | null = null, independent = false): Promise<Task> => {
    const parent = agents.thread(threadId) ?? hostThread(threadId);
    if (!parent) throw new Error('Unknown conversation');
    // A resident works across the projects open in Mozel: its task may name one (in a worktree of its own there).
    if (project !== null) {
      if (parent.resident === null) throw new Error('Only a resident gives tasks in other projects: this conversation’s tasks are in its own project.');
      if (!openProjects().some((open) => open.folder === project)) throw new Error('That folder is not a project open in Mozel.');
    }
    const elsewhere = project !== null ? { cwd: project, isolation: 'worktree' as const } : null;
    // A lead's child starts from the lead's branch as last committed and is merged back into it; work the lead calls
    // independent, a task in another project, or a lead without a branch of its own starts from the project's base.
    // What the lead has not committed is named to the child.
    const lead = tasks.ofThread(threadId) ?? t3Tasks().find((task) => task.threadId === threadId);
    const onTop = !independent && elsewhere === null && lead && lead.isolation === 'worktree' && lead.branch && lead.phase === 'ready' && lead.archivedAt === null && !lead.cleared ? lead : null;
    const pending = onTop ? await uncommittedFiles(onTop.folder) : [];
    if (onTop && pending.length > 0) prompt = `${prompt}\n\n${childPendingNote(onTop.branch!, pending)}`;
    const stack = onTop ? { onTop: onTop.id } : {};
    // A child of a host's conversation begins in that host, in the lead's own project (a child of an Orca chat stays in
    // Orca even where T3 Code knows the folder too); a task in another project goes to the host that knows that folder.
    // Its row comes back as a task's facts once the host's list names it.
    const leadHost = hosts.of(threadId) ?? null;
    const place = childPlace(leadHost ? { hostId: leadHost.id, worktree: leadHost.capabilities().worktree } : null, elsewhere !== null);
    const made = async (input: T3Start): Promise<Task> => deps.t3TaskSoon(await deps.launchInT3({ ...input, ...(asked ? { title: titleFromPrompt(prompt) } : {}), ...place }));
    // A model named with `@` (model:<agent>/<model>): only one the user wrote in this conversation, of an agent of theirs.
    if (model !== null) {
      const named = /^model:([A-Za-z][\w-]*)\/([^\s,"'`]+)$/.exec(model);
      if (!named) throw new Error('A model is written as the list of @ writes it: model:<agent>/<model>.');
      if (!userNamedModel(parent.entries.flatMap((entry) => (entry.kind === 'user' ? [entry.text] : [])), model)) throw new Error('Only a model the user named in this conversation with @ can be given a task.');
      const preset = settings.presets().find((candidate) => candidate.id === named[1] && candidate.kind === 'agent' && candidate.command.trim() !== '');
      if (!preset) throw new Error(`No agent of the user's is called “${named[1]}”.`);
      const own = lead;
      return made({ ...stack, prompt, presetId: preset.id, ...(elsewhere ?? { cwd: own?.root ?? parent.cwd, isolation: own?.branch ? ('worktree' as const) : ('local' as const) }), start: { access: 'supervised', behind: true, model: named[2]! } });
    }
    const profile = agent === null ? undefined : offeredProfiles().find((candidate) => candidate.name.toLowerCase() === agent.toLowerCase());
    if (agent !== null && !profile) throw new Error(`No profile called “${agent}” is offered: the start_task tool names the ones there are.`);
    const own = lead;
    const where = elsewhere ?? { cwd: own?.root ?? parent.cwd, isolation: own?.branch ? ('worktree' as const) : ('local' as const) };
    if (profile) return made({ ...stack, prompt, presetId: profile.id, ...where, start: { access: 'supervised', behind: true } });
    return made({ ...stack, prompt, presetId: parent.presetId === T3_PRESET ? null : parent.presetId, ...where, start: { access: 'supervised', behind: true, model: parent.model } });
  };
  // Workflows an agent asks for (shared/workflow.ts): the user runs them from the conversation's dock.
  const workflows = new Workflows({
    start: async (threadId, prompt, agent) => {
      const made = await childTask(threadId, prompt, agent, false);
      // One level deep, as a task an agent asked for: it asks for no task or workflow of its own.
      deps.door.adopt(made.id);
      return { taskId: made.id };
    },
    stop: (taskId) => {
      const threadId = tasks.get(taskId)?.threadId;
      if (threadId) void agents.interrupt(threadId);
    },
    report: (threadId, text) => agents.report(threadId, text),
    // A turn more for a task whose phase asks for a result it has not given (said to it as Mozel's words, when it rests).
    tell: (taskId, text) => {
      const threadId = tasks.get(taskId)?.threadId;
      if (threadId) agents.report(threadId, text);
    },
    changed: (list) => send('agent:workflows', list),
    // Kept across a restart; a task's last turn, read from its conversation when the workflow is taken up again.
    file: path.join(userData, 'workflows.json'),
    turnOf: (taskId) => {
      const task = tasks.get(taskId);
      const thread = task?.threadId ? agents.thread(task.threadId) : undefined;
      const last = thread?.turns.at(-1);
      if (!thread || !last || last.status === 'running' || thread.status === 'working' || thread.status === 'waiting' || thread.status === 'starting') return null;
      const said = [...thread.entries].reverse().find((entry) => entry.kind === 'text' && entry.parent === null && entry.turn === last.id);
      return { status: last.status, said: said?.kind === 'text' ? said.text : '', error: last.error };
    },
  });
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
    // Mozel's own AI for helpers, through its host (never the task's program), in the task's project.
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
  // The score's summaries (main/score-notes.ts): written by the lightest model the conversation's own agent lists, and
  // only for turns the score shows.
  /**
   * A conversation's own program with the lightest model it lists, and that model's name as a card says it. A host's
   * conversation (T3's) has no program of Mozel's: its helpers go to Mozel's own AI for helpers (Settings › Agents), a
   * short thread of the host's in the conversation's project; what stands in the way is said when it is asked.
   */
  const lightAgentOf = (threadId: string): Promise<(OnceAgent & { by: string }) | null> => {
    if (hosts.isHosted(threadId)) {
      const root = hosts.of(threadId)?.line(threadId)?.projectId;
      const project = root ? hosts.of(threadId)?.projectList().find((one) => one.id === root) : undefined;
      return Promise.resolve(hostAgent(mozelAi, 'helpers', `Mozel asks: ${hosts.of(threadId)?.line(threadId)?.title ?? 'a conversation'}`, project?.root));
    }
    // One of Mozel's own engine's conversations: its helpers go through the host too, never its program (which the
    // engine does not start).
    const thread = agents.thread(threadId);
    if (!thread) return Promise.resolve(null);
    return Promise.resolve(hostAgent(mozelAi, 'helpers', `Mozel asks: ${thread.title || 'a conversation'}`, projectOf(threadId)));
  };
  /**
   * One-shot asks of the terminal and the wiki on Mozel's own AI for one-shot asks: a short thread of the chosen host,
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
  // A task named by its agent after its first turn, or again from the conversation's menu.
  const taskNames = new TaskNames({
    dir: path.join(userData, 'names'),
    on: () => settings.get().lightModel,
    task: (taskId) => tasks.get(taskId),
    thread: (threadId) => agents.thread(threadId),
    agent: lightAgentOf,
    retitle: (taskId, title) => tasks.rename(taskId, title, 'agent'),
    rebranch: (taskId, to) => tasks.rebranch(taskId, to),
  });

  return {
    evals, schedules, offeredProfiles, standsOf, openProjects, readOfTask, childTask, workflows, guides, reviews, stashes, drafts, pickup,
    onceAgentFor, scoreNotes, taskNames,
  };
}
