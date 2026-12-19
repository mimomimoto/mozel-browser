// IPC handlers of a conversation with an agent: starting it fresh, its harness (Agent setup), stashes and drafts,
// snoozing, pictures and frames, other apps' windows as context, the catalog of agents, a project's pull requests,
// issues and evals, workflows, guides and reviews, accounts, a task's name, lent tabs and sign-ins, extra folders,
// taking over a tab, diagrams, usage, and the secrets an agent asks for.

import os from 'node:os';
import path from 'node:path';
import { BaseWindow, desktopCapturer, clipboard, type MenuItemConstructorOptions } from 'electron';
import type { AgentPreset, WebItem, TerminalItem, EventChannel, EventPayloads, TabGroup } from '../../shared/ipc.ts';
import type { IpcRouter } from '../ipc.ts';
import { hostWordsQuestion, type Question, type About } from '../../shared/ask.ts';
import { gitRoot, repoFacts } from '../git.ts';
import { fetchBranch as fetchOrigin } from '../git-write.ts';
import type { TaskManager } from '../tasks.ts';
import type { LinearIssues } from '../linear.ts';
import type { JiraIssues } from '../jira.ts';
import type { HostKeys } from '../host-keys.ts';
import type { Hosts } from '../hosts.ts';
import type { Evals } from '../evals.ts';
import type { Driving } from '../driving.ts';
import { type PullRequestLine, type InboxLine, reviewPullPrompt } from '../../shared/tasks.ts';
import { mkdir, stat, copyFile } from 'node:fs/promises';
import type { AgentEngine } from '../agent/engine.ts';
import { findProgram } from '../agent/shell-env.ts';
import { programName, driverOf, KNOWN_AGENTS, type AccountKind, accountKindOf, DIRS_MAX, mergeUsage, type AgentThread, type AgentDriverId, type AgentUsage } from '../../shared/agent.ts';
import { randomUUID } from 'node:crypto';
import type { Behind } from '../agent/behind.ts';
import type { SecretAsks } from '../agent/secret-asks.ts';
import type { Diagrams } from '../diagrams.ts';
import type { AgentBrowser } from '../agent-browser.ts';
import type { FloatWindow } from '../float.ts';
import type { Workflows } from '../workflows.ts';
import type { Guides } from '../guides.ts';
import type { Reviews } from '../reviews.ts';
import type { TaskNames } from '../task-names.ts';
import type { Stashes } from '../stashes.ts';
import { fixWords } from '../../shared/findings.ts';
import type { HarnessDesk } from '../harness.ts';
import { systemWindows } from '../system-windows.ts';
import { mayReadWindows, windowText } from '../window-text.ts';
import { windowsAfterAsking, SCREEN_REFUSED, windowChoices, textNote } from '../../shared/windows.ts';
import { useOf } from '../../shared/harness-use.ts';
import { commitsGit } from '../../shared/harness-history.ts';
import { readHistory } from '../harness-history.ts';
import type { PtyManager } from '../pty.ts';
import type { KeptSignIns } from '../kept-sign-ins.ts';
import { screenAllowed } from '../system-access.ts';
import { findFilesIn } from '../find-files.ts';
import { installLine } from '../../shared/agent-setup.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { T3Link } from '../t3/link.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import { type AgentHostId, conversationWord } from '../../shared/agent-hosts.ts';
import { ACCOUNTS_ARE_THE_HOSTS } from '../../shared/ai-rule.ts';
import type { T3Start } from './types.ts';
import type { HarnessMap } from '../../shared/harness.ts';
import type { AppAsker } from './window-making.ts';

/** What these handlers need from bootstrap. */
export interface AgentHandlerDeps {
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly diagrams: Diagrams;
  readonly diagramVarsTaken: (vars: Partial<Record<string, string>>) => Record<string, string>;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly hostThread: (threadId: string) => AgentThread | undefined;
  readonly openDialog: (options: Electron.OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>;
  readonly asker: AppAsker;
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly agentBrowser: AgentBrowser;
  readonly driving: Driving;
  readonly takenOver: Set<string>;
  readonly lendChain: (itemId: string) => string[];
  readonly keptSignIns: KeptSignIns;
  readonly setKeepSignIns: (threadId: string, on: boolean) => Promise<{ keep: boolean }>;
  readonly pageJpeg: (image: Electron.NativeImage) => string;
  readonly tabs: TabManager;
  readonly floating: FloatWindow;
  readonly takeFrontWindow: () => Promise<void>;
  readonly pty: PtyManager;
  readonly secretAsks: SecretAsks;
  readonly behind: Behind;
  readonly projectOf: (threadId: string) => string | null;
  readonly usageOf: Map<AgentDriverId, AgentUsage>;
  readonly t3: T3Link | null;
  readonly launchInT3: (_input: T3Start) => Promise<string>;
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly evals: Evals;
  readonly workflows: Workflows;
  readonly guides: Guides;
  readonly reviews: Reviews;
  readonly stashes: Stashes;
  readonly taskNames: TaskNames;
  readonly lentTerminals: Map<string, { threadId: string; allowed: boolean; paused: boolean; writes: number[] }>;
  readonly lendTerminal: (sessionId: string, threadId: string | null) => void;
  readonly harnessThread: (threadId: string) => { title: string; driver: AgentDriverId; cwd: string; access: string; context: AgentThread["context"]; presetId: string } | null;
  readonly harnessOf: (threadId: string) => Promise<HarnessMap>;
  readonly harnessDesk: HarnessDesk;
  readonly router: IpcRouter;
  readonly popupAt: (template: MenuItemConstructorOptions[], x: number, y: number, closed?: () => void) => void;
  readonly hostKeys: HostKeys;
  readonly pulls: Hosts;
  readonly linear: LinearIssues;
  readonly jira: JiraIssues;
  readonly suggesterOf: (folder: string) => AgentPreset | null;
  readonly projectNamed: (folder: string) => TabGroup | undefined;
}

/**
 * Registers the handlers; returns the conversations of a project the harness counts.
 */
export function registerAgentHandlers(deps: AgentHandlerDeps) {
  const {
    settings, state, diagrams, diagramVarsTaken, send, hosts, hostThread, openDialog, asker, confirmed, agentBrowser, driving, takenOver, lendChain,
    keptSignIns, setKeepSignIns, pageJpeg, tabs, floating, takeFrontWindow, pty, secretAsks, behind, projectOf, usageOf, t3, launchInT3, agents,
    tasks, evals, workflows, guides, reviews, stashes, taskNames, lentTerminals, lendTerminal, harnessThread, harnessOf, harnessDesk, router,
    popupAt, hostKeys, pulls, linear, jira, suggesterOf, projectNamed,
  } = deps;
  router.handle('agent:fresh', ({ threadId }) => agents.fresh(threadId));
  router.handle('agent:restart', ({ threadId }) => agents.restart(threadId));
  router.handle('harness:get', ({ threadId }) => harnessOf(threadId));
  // What the agent proposes is only shown; a file is written by the user's press on Apply, and only one of the harness's.
  router.handle('harness:propose', ({ threadId, words, newFile }) => harnessDesk.propose(threadId, words, newFile));
  router.handle('harness:apply', ({ threadId, proposalId }) => harnessDesk.apply(threadId, proposalId));
  router.handle('harness:drop', ({ proposalId }) => harnessDesk.drop(proposalId));
  router.handle('harness:audit', ({ threadId }) => harnessDesk.audit(threadId));
  // Agent setup's counts and tokens: the conversations Mozel keeps for the same project with the same agent (an ACP
  // one: the same program), the newest 200, read from memory (shared/harness-use.ts). Nothing of an agent's logs.
  const programOfPreset = (presetId: string): string => programName(settings.presets().find((preset) => preset.id === presetId)?.command ?? '');
  /** The conversations Mozel keeps for the same project as this one, with the same agent (an ACP one: the same program). */
  const projectThreads = (threadId: string) => {
    const thread = agents.thread(threadId);
    // A host's conversation: Mozel keeps none of its calls (its host does), so none are counted here.
    if (!thread && harnessThread(threadId)) return [];
    if (!thread) throw new Error('That conversation is gone.');
    const root = projectOf(threadId);
    const program = thread.driver === 'acp' ? programOfPreset(thread.presetId) : '';
    return agents
      .list()
      .filter((one) => one.driver === thread.driver && (thread.driver !== 'acp' || programOfPreset(one.presetId) === program) && projectOf(one.id) === root)
      .map((one) => agents.thread(one.id))
      .filter((one): one is NonNullable<typeof one> => one !== undefined);
  };
  router.handle('harness:use', ({ threadId }) => useOf(projectThreads(threadId), Date.now()));
  // A recommended setup: asked of the conversation's own agent once, read-only, only on the user's press.
  router.handle('harness:recommend', ({ threadId }) => harnessDesk.recommend(threadId));
  // Agent setup's history: the commits that touched the harness's files, read from git (main/harness-history.ts). Who
  // made one is told from an agent's trailer, or from Mozel's record of the project's agents running git commit.
  router.handle('harness:history', async ({ threadId }) => {
    const map = await harnessOf(threadId);
    const thread = agents.thread(threadId);
    const runs = projectThreads(threadId).flatMap((one) =>
      one.entries.flatMap((entry) => (entry.kind === 'tool' && entry.tool === 'command' && entry.status !== 'denied' && commitsGit(entry.detail) ? [{ from: entry.startedAt, to: entry.endedAt ?? entry.startedAt, title: one.title }] : [])),
    );
    return readHistory(map, { program: thread?.driver === 'acp' ? programOfPreset(thread.presetId) : '', runs });
  });
  router.handle('agent:model-forget', ({ presetId, model }) => agents.forgetModel(presetId, model));
  router.handle('agent:turn-files', ({ threadId, turnId }) => agents.turnFiles(threadId, turnId));
  router.handle('agent:turn-diff', async ({ threadId, turnId, path: file }) => ({ diff: await agents.turnDiff(threadId, turnId, file) }));
  router.handle('agent:draft', ({ threadId, text }) => agents.draft(threadId, text));
  router.handle('agent:stash', ({ threadId, text }) => agents.stash(threadId, text));
  // The composer's stash: T3's list of twenty across conversations, in the profile.
  router.handle('stash:list', () => stashes.all());
  router.handle('stash:add', ({ threadId, text }) => stashes.add({ threadId, text, title: agents.thread(threadId)?.title ?? t3?.thread(threadId)?.title ?? state.findAgentItem(threadId)?.title ?? '' }));
  router.handle('stash:take', ({ id }) => stashes.take(id));
  router.handle('stash:drop', ({ id }) => stashes.drop(id));
  router.handle('agent:snooze', ({ threadId, until }) => agents.snooze(threadId, until));
  router.handle('agent:seen', ({ threadId }) => agents.seen(threadId));
  router.handle('agent:image', ({ threadId, name }) => agents.image(threadId, name));
  // Mozel's own conversations read no plan's limits (they come from a host's provider only).
  router.handle('agent:limits', () => null);
  router.handle('agent:open-frame', () => {
    throw new Error('Only a host’s conversation shows pages this way');
  });
  router.handle('agent:frame-address', () => {
    throw new Error('Only a host’s conversation shows pages this way');
  });
  // Another app's window for a conversation's field: the windows the system lets Mozel see, by their
  // titles, Mozel's own left out; the one chosen taken as it is now and handed to the field as a picture, as a page's
  // picture is. macOS asks for Screen Recording the first time; refused, it is said where to allow it.
  const ownWindows = (): Set<string> => new Set(BaseWindow.getAllWindows().map((win) => win.getMediaSourceId()));
  router.handle('agent:windows', async () => {
    // Front to back with each window's app (the system's list), and the app's icon (Electron's); asked before the leave
    // is read, so that macOS asks the first time.
    const [sources, system] = await Promise.all([windowsAfterAsking(() => desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: true }), screenAllowed), systemWindows()]);
    if (!sources) return { ok: false as const, message: SCREEN_REFUSED };
    const withIcons = sources.map((source) => ({ id: source.id, name: source.name, ...(source.appIcon && !source.appIcon.isEmpty() ? { icon: source.appIcon.resize({ width: 32, height: 32, quality: 'good' }).toDataURL() } : {}) }));
    return { ok: true as const, list: windowChoices(withIcons, ownWindows(), system, process.pid) };
  });
  router.handle('agent:window-shot', async ({ threadId, id }) => {
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1600, height: 1600 } });
    const source = sources.find((one) => one.id === id && !ownWindows().has(one.id));
    if (!source || source.thumbnail.isEmpty()) throw new Error('That window is gone, or Mozel may not see it');
    // Its text too, where Mozel may read it: the app is found in the system's list by the window's number.
    const owned = (await systemWindows()).find((window) => `window:${window.number}:0` === source.id);
    const readable = owned ? mayReadWindows() : true;
    const text = owned && readable ? await windowText(owned.pid, source.name) : null;
    send('agent:attach', { threadId, mediaType: 'image/jpeg', data: pageJpeg(source.thumbnail), ...(text ? { text, app: owned?.owner ?? '', title: source.name.replace(/\s+/g, ' ').trim().slice(0, 120) } : {}) });
    // Why the text did not come, said once beside the picture (the field's toast).
    return { note: textNote(process.platform, readable) };
  });
  router.handle('agent:catalog', ({ presetId }) => agents.catalog(presetId));
  router.handle('agent:installed', async ({ presetId }) => ({ installed: await agents.installed(presetId) }));
  // A conversation's `#`: the host is asked when it is typed, and its answer is kept for a minute a folder, so that
  // the digits typed after it do not ask again.
  const pullLists = new Map<string, { at: number; answer: { list: PullRequestLine[]; message: string } }>();
  const issueLists = new Map<string, { at: number; answer: { list: Array<{ number: number; name?: string; title: string; body: string; url: string }>; message: string } }>();
  router.handle('task:issues', async ({ folder }) => {
    if (!path.isAbsolute(folder)) return { list: [], message: 'Not a folder' };
    const kept = issueLists.get(folder);
    if (kept && Date.now() - kept.at < 60_000) return kept.answer;
    // No label: every open issue (a rule always names one). With a key for Linear, the workspace's open issues there
    // follow the host's (they are no one repository's).
    const [found, onLinear, onJira] = await Promise.all([pulls.issues(folder, '', 'issue'), hostKeys.get('linear').then((kept) => (kept ? linear.issues('') : null), () => null), hostKeys.get('jira').then((kept) => (kept ? jira.issues('') : null), () => null)]);
    const lines = (list: Array<{ number: number; name?: string; title: string; body: string; url: string }>) => list.map((one) => ({ number: one.number, ...(one.name ? { name: one.name } : {}), title: one.title, body: one.body.slice(0, 4000), url: one.url }));
    const list = [...(found.ok ? lines(found.list) : []), ...(onLinear?.ok ? lines(onLinear.list) : []), ...(onJira?.ok ? lines(onJira.list) : [])];
    const message = list.length > 0 ? '' : [found.ok ? '' : found.message, onLinear && !onLinear.ok ? onLinear.message : '', onJira && !onJira.ok ? onJira.message : ''].filter(Boolean).join(' · ');
    const answer = { list, message };
    issueLists.set(folder, { at: Date.now(), answer });
    return answer;
  });
  // A task's pull request's review threads: read on a press of the user's; every word written on the host is shown
  // first, in full, and asked; a thread is resolved or opened again at a press.
  const pullOf = (taskId: string): { folder: string; number: number } | null => {
    const task = tasks.get(taskId);
    return task?.pull?.number ? { folder: task.folder, number: task.pull.number } : null;
  };
  router.handle('task:pull-threads', async ({ taskId }) => {
    const pr = pullOf(taskId);
    if (!pr) return { threads: [], message: 'It has no pull request' };
    const read = await pulls.threads(pr.folder, pr.number);
    return read.ok ? { threads: read.threads, message: '' } : { threads: [], message: read.message };
  });
  router.handle('task:pull-comment', async ({ taskId, path: file, line, startLine, side, body }) => {
    const pr = pullOf(taskId);
    const words = body.trim();
    if (!pr || words === '') return { ok: false, message: pr ? 'Nothing to say' : 'It has no pull request' };
    const lines = startLine !== null && startLine < line ? `${startLine}–${line}` : String(line);
    const yes = await confirmed(hostWordsQuestion({ title: `Comment on #${pr.number}?`, where: `${file}:${lines}${side === 'LEFT' ? ' (as it was)' : ''}`, words, deed: 'Comment' }), { at: 'window' });
    if (!yes) return { ok: false, message: '' };
    return pulls.comment(pr.folder, pr.number, { path: file, line, startLine, side, body: words });
  });
  router.handle('task:pull-reply', async ({ taskId, commentId, body }) => {
    const pr = pullOf(taskId);
    const words = body.trim();
    if (!pr || words === '') return { ok: false, message: pr ? 'Nothing to say' : 'It has no pull request' };
    const yes = await confirmed(hostWordsQuestion({ title: `Reply on #${pr.number}?`, where: 'In its thread', words, deed: 'Reply' }), { at: 'window' });
    if (!yes) return { ok: false, message: '' };
    return pulls.reply(pr.folder, pr.number, commentId, words);
  });
  router.handle('task:pull-resolve', async ({ taskId, threadId, resolved }) => {
    const pr = pullOf(taskId);
    return pr ? pulls.resolve(pr.folder, threadId, resolved) : { ok: false, message: 'It has no pull request' };
  });
  router.handle('task:pulls', async ({ folder }) => {
    if (!path.isAbsolute(folder)) return { list: [], message: 'Not a folder' };
    const kept = pullLists.get(folder);
    if (kept && Date.now() - kept.at < 60_000) return kept.answer;
    const found = await pulls.list(folder);
    const answer = found.ok ? { list: found.list, message: '' } : { list: [], message: found.message };
    pullLists.set(folder, { at: Date.now(), answer });
    return answer;
  });
  // A project's inbox of pull requests: asked of the host's program when the page opens, kept a minute.
  const inboxes = new Map<string, { at: number; answer: { list: InboxLine[]; message: string } }>();
  // A project's evals: its cases (and the agents that can run them), its runs, a run on a press (main/evals.ts).
  // Who runs a project's evals: the project's own host, never another one in silence. Each case needs a worktree of its
  // own, which T3 Code makes for a thread; Orca makes none for a chat through Mozel's link (its capabilities), so an Orca
  // project's evals are not run, and the page says so in Orca's name.
  const evalRunner = (folder: string): { hostId: AgentHostId | null; why: string } => {
    const holding = hosts.all().filter((host) => host.on && host.projectOfRoot(folder) !== null);
    if (holding.some((host) => host.id === 't3')) return { hostId: 't3', why: '' };
    const other = holding[0];
    if (other && !other.capabilities().worktree) return { hostId: other.id, why: `${other.name} begins its ${conversationWord(other.id, 2)} in the project’s own folder and makes no worktree for one through Mozel, and each case needs a worktree of its own: evals are not run for this project.` };
    return { hostId: other?.id ?? null, why: '' };
  };
  router.handle('evals:cases', async ({ folder }) => {
    if (!projectNamed(folder)) throw new Error('That folder is not a project open in Mozel.');
    const cases = await evals.cases(folder);
    const agentsHere = settings.presets().filter((preset) => preset.kind === 'agent' && preset.command.trim() !== '' && driverOf(preset) !== null).map((preset) => ({ id: preset.id, name: preset.name }));
    return { cases: typeof cases === 'string' ? null : cases, problem: typeof cases === 'string' ? cases : '', agents: agentsHere, runner: evalRunner(folder) };
  });
  router.handle('evals:list', ({ folder }) => {
    if (!projectNamed(folder)) throw new Error('That folder is not a project open in Mozel.');
    return evals.list(folder);
  });
  router.handle('evals:run', ({ folder, presetIds, access }) => {
    if (!projectNamed(folder)) throw new Error('That folder is not a project open in Mozel.');
    const runner = evalRunner(folder);
    if (runner.why !== '') throw new Error(runner.why);
    const chosen = presetIds.map((id) => settings.presets().find((preset) => preset.id === id && preset.kind === 'agent' && driverOf(preset) !== null)).filter((preset): preset is AgentPreset => preset !== undefined);
    if (chosen.length !== presetIds.length) throw new Error('One of those agents is not there.');
    return evals.run(folder, chosen.map((preset) => ({ id: preset.id, name: preset.name })), access);
  });
  router.handle('project:pulls', async ({ folder, fresh }) => {
    if (!projectNamed(folder)) throw new Error('That folder is not a project open in Mozel.');
    const kept = inboxes.get(folder);
    if (kept && fresh !== true && Date.now() - kept.at < 60_000) return kept.answer;
    const found = await pulls.inbox(folder);
    const answer = found.ok ? { list: found.list, message: '' } : { list: [], message: found.message };
    inboxes.set(folder, { at: Date.now(), answer });
    return answer;
  });
  // Another's pull request reviewed by the project's agent: on its branch, fetched now, in a worktree of its own; it changes nothing.
  router.handle('project:review-pull', async ({ folder, number }) => {
    if (!projectNamed(folder)) throw new Error('That folder is not a project open in Mozel.');
    const pull = (inboxes.get(folder)?.answer.list ?? []).find((line) => line.number === number);
    if (!pull) throw new Error(`#${number} is not among the open pull requests: ask the host again`);
    const preset = suggesterOf(folder);
    if (!preset) throw new Error('No agent yet: add one in Settings › Agents');
    const root = await gitRoot(folder);
    if (!root || !(await fetchOrigin(root, pull.head))) throw new Error(`The branch ${pull.head} could not be fetched from origin`);
    const taskId = await launchInT3({ prompt: reviewPullPrompt(pull), presetId: preset.id, cwd: folder, isolation: 'worktree', from: `origin/${pull.head}`, start: { access: 'supervised', plan: false, behind: true }, title: `Review #${pull.number}: ${pull.title}`.slice(0, 80) });
    return { taskId };
  });
  router.handle('agent:pulls', async ({ threadId }) => {
    const cwd = agents.thread(threadId)?.cwd ?? hostThread(threadId)?.cwd;
    if (!cwd) return { list: [], message: 'Unknown conversation' };
    const kept = pullLists.get(cwd);
    if (kept && Date.now() - kept.at < 60_000) return kept.answer;
    const found = await pulls.list(cwd);
    const answer = found.ok ? { list: found.list, message: '' } : { list: [], message: found.message };
    pullLists.set(cwd, { at: Date.now(), answer });
    return answer;
  });
  /** The preset that starts a known agent: one whose program has that name and is spoken to in that agent's way. */
  const presetOfKnown = (known: (typeof KNOWN_AGENTS)[number]): AgentPreset | undefined =>
    settings.presets().find((preset) => preset.kind === 'agent' && driverOf(preset) === known.driver && programName(preset.command) === known.command);
  router.handle('agent:known', () =>
    Promise.all(
      KNOWN_AGENTS.map(async (known) => {
        const found = (await findProgram(presetOfKnown(known)?.command ?? known.command)) !== null;
        return { id: known.id, name: known.name, command: known.command, found, presetId: presetOfKnown(known)?.id ?? null, install: found ? null : installLine(known.id) };
      }),
    ),
  );
  // The agents Mozel names are built in: one that is not among them is not made a preset.
  router.handle('agent:adopt', ({ id }) => {
    const known = KNOWN_AGENTS.find((candidate) => candidate.id === id);
    return { presetId: (known && presetOfKnown(known)?.id) ?? null };
  });
  router.handle('agent:find-files', async ({ threadId, query }) => {
    const thread = agents.thread(threadId) ?? hostThread(threadId);
    return thread ? findFilesIn(thread.cwd, query, 30) : [];
  });
  router.handle('agent:behind', ({ threadId }) => behind.list(threadId));
  router.handle('float:show', () => floating.show());
  router.handle('float:shot', () => takeFrontWindow());
  router.handle('float:hide', () => floating.hide());
  // A resident's standing words (null: an ordinary conversation again).
  router.handle('agent:resident', ({ threadId, soul }) => agents.setResident(threadId, soul));
  // The models every agent of the user's is known to offer, for `@` to name one of another agent's.
  router.handle('agent:models', () => {
    const names = new Map(settings.presets().filter((preset) => preset.kind === 'agent').map((preset) => [preset.id, preset.name]));
    return agents.knownModels().flatMap((known) => (names.has(known.presetId) ? [{ presetId: known.presetId, name: names.get(known.presetId)!, models: known.models }] : []));
  });
  // Workflows: the list, and the user's run, no and stop (from the conversation's dock).
  router.handle('workflow:list', () => workflows.all());
  router.handle('workflow:run', ({ id }) => workflows.run(id));
  router.handle('workflow:decline', ({ id }) => workflows.decline(id));
  router.handle('workflow:stop', ({ id }) => workflows.stop(id));
  router.handle('workflow:close', ({ id }) => workflows.close(id));
  router.handle('guide:state', ({ taskId }) => guides.state(taskId));
  router.handle('guide:write', ({ taskId }) => guides.write(taskId));
  router.handle('review:state', ({ taskId }) => reviews.state(taskId));
  // Accounts of an agent are the host's (T3 Code's, Orca's own providers; docs/SECURITY.md, "AI only through a host").
  // An account made by an older build stays in the list as it was; its folder is not read, and nothing asks whether it
  // is signed in.
  const accountOf = (presetId: string): { preset: AgentPreset; driver: AccountKind } => {
    const preset = settings.presets().find((candidate) => candidate.id === presetId && candidate.kind === 'agent');
    const driver = preset ? accountKindOf(driverOf(preset), preset.command) : null;
    if (!preset || !driver) throw new Error('Another account is offered for Claude Code, Codex, Gemini CLI and OpenCode');
    return { preset, driver };
  };
  router.handle('agent:add-account', ({ presetId }) => {
    accountOf(presetId);
    throw new Error(ACCOUNTS_ARE_THE_HOSTS);
  });
  router.handle('agent:account-login', ({ presetId }) => {
    accountOf(presetId);
    throw new Error(ACCOUNTS_ARE_THE_HOSTS);
  });
  router.handle('agent:account-status', ({ presetId }) => {
    accountOf(presetId);
    return { signedIn: null };
  });
  router.handle('review:run', ({ taskId, presetId }) => reviews.review(taskId, presetId));
  // Handed to the task's own conversation (queued behind a turn at work), and marked as handed on. A conversation a
  // host holds (T3 Code's, Orca's: its task is the thread itself) gets them through its host, as a message after the
  // turn at work.
  router.handle('review:fix', async ({ taskId, ids }) => {
    const threadId = tasks.get(taskId)?.threadId ?? (hosts.of(taskId) ? taskId : null);
    const host = threadId ? hosts.of(threadId) : null;
    if (!threadId || (!host && !agents.thread(threadId))) throw new Error('The task’s agent runs in a terminal: copy the finding and paste it there');
    const { items, by } = reviews.open(taskId, ids);
    if (items.length === 0) return;
    const text = fixWords(items, by);
    if (host) await host.send(threadId, { text, steer: false });
    else await agents.send(threadId, { text });
    reviews.mark(taskId, items.map((item) => item.id), 'sent');
  });
  router.handle('review:copy', ({ taskId, ids }) => {
    const { items, by } = reviews.open(taskId, ids);
    if (items.length === 0) return;
    void clipboard.writeText(fixWords(items, by));
    send('toast', { message: items.length === 1 ? 'The finding is on the clipboard' : `${items.length} findings are on the clipboard` });
  });
  router.handle('review:mark', ({ taskId, ids, state: mark }) => reviews.mark(taskId, ids, mark));
  router.handle('task:name', async ({ taskId }) => {
    try {
      return { ok: true as const, ...(await taskNames.again(taskId)) };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error) };
    }
  });
  router.handle('task:words', async ({ taskId }) => {
    try {
      return { ok: true as const, ...(await guides.words(taskId)) };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error) };
    }
  });
  // Files picked to go with a question's answer: ten at most, 20 MB each, copied into the conversation's own folder.
  router.handle('agent:answer-pick', async ({ threadId }) => {
    if (!agents.thread(threadId)) return [];
    const picked = await openDialog({ title: 'Attach to your answer', properties: ['openFile', 'multiSelections'] });
    if (picked.canceled) return [];
    const dir = path.join(agents.filesDir(threadId), 'answers');
    await mkdir(dir, { recursive: true });
    const out: Array<{ name: string; path: string }> = [];
    for (const source of picked.filePaths.slice(0, 10)) {
      const info = await stat(source).catch(() => null);
      if (!info?.isFile() || info.size > 20 * 1024 * 1024) continue;
      const name = path.basename(source).replace(/[^\w.-]+/g, '_').slice(-120);
      const copy = path.join(dir, `${randomUUID().slice(0, 8)}-${name}`);
      await copyFile(source, copy);
      out.push({ name: path.basename(source), path: copy });
    }
    return out;
  });
  // A tab lent to a conversation's agent: the ordinary pages of this space, each lent as a copy in the agent's own
  // profile (the user's tab and sign-ins stay the user's), or an empty tab; it opens behind, next to the conversation.
  router.handle('agent:lend-menu', ({ threadId, x, y }) => {
    // A conversation of Mozel's own, or a host's (T3 Code's thread or Orca's chat), whose agent
    // reaches the tab through the bridge.
    const hostId = hosts.of(threadId)?.id;
    const ofT3 = hostId === 't3' || hostId === 'orca';
    if (!agents.thread(threadId) && !ofT3) return;
    const own = state.findAgentItem(threadId);
    const space = own ? state.spaceOfItem(own.id) : state.getActiveSpace();
    const pages = (space?.itemIds ?? [])
      .map((itemId) => state.webItem(itemId))
      .filter((item): item is WebItem => item !== undefined && item.agent === null && /^https?:/i.test(item.url))
      .slice(0, 20);
    const lend = (url: string): void => {
      const item = state.createWebItem('', { background: true, ...(space ? { spaceId: space.id } : {}) });
      state.setAgentOf(item.id, { threadId, lent: true });
      const folder = own ? state.folderOf(own.id) : null;
      if (folder && !state.folderOf(item.id)) state.addToGroup(item.id, folder);
      // Held before its first page loads (its dialogs, its file pickers), then sent there.
      void agentBrowser.lend(item.id).finally(() => {
        if (url !== '') tabs.navigate(item.id, url);
      });
    };
    // The space's own terminals (not a task's), lent as they are: the agent reads them, and types after the user's leave.
    const terminals = (space?.itemIds ?? [])
      .map((itemId) => state.getItem(itemId))
      .filter((item): item is TerminalItem => item?.kind === 'terminal' && pty.get(item.sessionId) !== undefined && !tasks.ofSession(item.sessionId) && !lentTerminals.has(item.sessionId))
      .slice(0, 10);
    // T3's agents reach a lent tab through the bridge, which is off unless the user turned it on; terminals are not lent to them yet.
    const bridgeOff = ofT3 && !settings.get().t3Browser;
    popupAt(
      [
        ...(bridgeOff ? [{ label: 'Mozel’s Tools for Agents Are Off', sublabel: 'Turn them on in Settings › Agents', enabled: false }, { type: 'separator' as const }] : []),
        ...(ofT3 ? [] : terminals).map((item) => ({ label: `Terminal: ${item.title}`.slice(0, 60), sublabel: 'It reads it; typing asks you first', click: () => lendTerminal(item.sessionId, threadId) })),
        ...(!ofT3 && terminals.length > 0 ? [{ type: 'separator' as const }] : []),
        ...pages.map((page) => ({ label: (page.customTitle || page.title || page.url).slice(0, 60), sublabel: (() => { try { return new URL(page.url).host; } catch { return ''; } })(), click: () => lend(page.url) })),
        ...(pages.length > 0 ? [{ type: 'separator' as const }] : []),
        { label: 'An Empty Tab', sublabel: 'The agent opens what it needs', click: () => lend('about:blank') },
        { type: 'separator' as const },
        // Its tabs' sign-ins kept on this Mac, or not: the same switch as the conversation's More menu.
        {
          label: 'Keep Sign-ins',
          sublabel: 'After Mozel quits too; the agent can use them while you are away',
          type: 'checkbox' as const,
          checked: keptSignIns.partitionOf(threadId) !== null,
          click: () => void setKeepSignIns(threadId, keptSignIns.partitionOf(threadId) === null).catch((error: unknown) => send('toast', { message: error instanceof Error ? error.message : String(error) })),
        },
      ],
      x,
      y,
    );
  });
  router.handle('agent:keep-sign-ins', ({ threadId, on }) => setKeepSignIns(threadId, on));
  router.handle('agent:kept-sign-ins', () => keptSignIns.list());
  // In its agent's own sandbox, or not: from the next message on.
  router.handle('agent:sandbox', ({ threadId, on }) => agents.setSandboxed(threadId, on));
  // A folder for a conversation to work in besides its own: chosen by the user in a dialog; not one it has already, not
  // its own, not one inside either, not the user's home or the disk's root.
  router.handle('agent:add-dir', async ({ threadId }) => {
    const thread = agents.thread(threadId);
    if (!thread) throw new Error('That conversation is gone.');
    const result = await openDialog({ title: `Another folder for “${thread.title}” to work in`, properties: ['openDirectory'] });
    const chosen = result.canceled ? undefined : result.filePaths[0];
    if (!chosen) return { dirs: thread.dirs ?? [] };
    const dir = path.resolve(chosen);
    const now = thread.dirs ?? [];
    const within = (a: string, b: string): boolean => a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
    if (dir === path.parse(dir).root || dir === os.homedir()) throw new Error('Not the whole disk, nor your home folder: choose the folder it needs.');
    if (within(dir, thread.cwd) || within(thread.cwd, dir)) throw new Error('That folder is its own, or holds it.');
    if (now.some((one) => within(dir, one) || within(one, dir))) throw new Error('It may work there already.');
    if (now.length >= DIRS_MAX) throw new Error(`${DIRS_MAX} folders besides its own are the most.`);
    // A task on a branch of its own, given another repository: that one may get a worktree of its own too, on a branch
    // of the same name, asked first; or the folder itself, as it is.
    const task = tasks.ofThread(threadId);
    const facts = task?.branch ? await repoFacts(dir) : null;
    if (task?.branch && facts?.head && path.resolve(facts.main) !== path.resolve(task.root)) {
      const tab = state.findAgentItem(threadId);
      const answer = await asker.ask(
        {
          kind: 'guard',
          raised: 'you',
          icon: 'folder',
          title: [`A worktree of ${path.basename(facts.main)} for “${thread.title}”?`],
          detail: [`It works on ${task.branch} there too, made from where ${path.basename(facts.main)} stands now and checked out beside it, and it goes when the task is put away (kept if it has work in it). Or it works in the folder itself, as it is.`],
          note: null,
          remember: null,
          actions: [
            { id: 'cancel', label: 'Cancel', role: 'out' },
            { id: 'folder', label: 'The Folder Itself', role: 'other' },
            { id: 'worktree', label: 'Its Own Worktree', role: 'go' },
          ],
          start: 'out',
        },
        tab ? { at: 'pane', itemId: tab.id } : { at: 'window' },
      );
      if (answer?.action !== 'folder' && answer?.action !== 'worktree') return { dirs: now };
      if (answer.action === 'worktree') {
        const extra = await tasks.addExtra(task.id, dir);
        agents.setDirs(threadId, [...now.filter((one) => one !== extra.folder), extra.folder]);
        return { dirs: agents.thread(threadId)?.dirs ?? [] };
      }
    }
    agents.setDirs(threadId, [...now, dir]);
    return { dirs: agents.thread(threadId)?.dirs ?? [] };
  });
  router.handle('agent:remove-dir', ({ threadId, dir }) => {
    const thread = agents.thread(threadId);
    if (!thread) throw new Error('That conversation is gone.');
    agents.setDirs(threadId, (thread.dirs ?? []).filter((one) => one !== dir));
    return { dirs: agents.thread(threadId)?.dirs ?? [] };
  });
  // The page's bar while an agent drives it: Take Over gives the page to the user (the agent's tools wait,
  // told so in words) and the keyboard with it; Hand Back gives it to the agent again.
  router.handle('agent:take-over', ({ itemId, on }) => {
    const item = state.webItem(itemId);
    if (!item?.agent?.lent) return;
    // Handed back from a sign-in's window: the tab it was opened from is handed back with it (the user had both).
    const chain = on ? [itemId] : lendChain(itemId);
    for (const one of chain) {
      if (on) takenOver.add(one);
      else takenOver.delete(one);
      // What the agent put on the page goes while the user has it, and comes back with Hand Back.
      void (on ? agentBrowser.pause(one) : agentBrowser.lend(one));
    }
    driving.check();
    if (!on) return;
    // The keyboard goes to the page now, and again once its layer has gone (a view closing may hand the window's focus
    // on to the window's own page meanwhile).
    const give = (): void => {
      const contents = tabs.contentsFor(itemId);
      if (contents && !contents.isDestroyed() && takenOver.has(itemId) && !contents.isFocused()) contents.focus();
    };
    give();
    setTimeout(give, 120);
  });
  router.handle('agent:take-back', async ({ threadId, itemId }) => {
    const item = state.webItem(itemId);
    if (item?.agent?.threadId !== threadId) return;
    takenOver.delete(itemId);
    state.setAgentOf(itemId, { threadId, lent: false });
    driving.end(itemId);
    // The tab is the user's again: its own dialogs, its own size, its own file pickers.
    await agentBrowser.release(itemId);
  });
  // Mermaid diagrams, drawn in a hidden window of their own: only colours and a face of fonts are passed on.
  router.handle('diagram:draw', ({ code, dark, vars }) => diagrams.draw(code, diagramVarsTaken(vars), dark));
  router.handle('agent:usage', () => [...usageOf.values()].map((usage) => mergeUsage(usage, usage.driver, { whole: false, windows: [] }, Date.now())));
  // Nothing of it leaves the machine: the program asks with its own sign-in, and what it says stays in memory here.
  router.handle('agent:usage-ask', ({ threadId, press }) => agents.askUsage(threadId, press));
  router.handle('agent:secret-asks', ({ threadId }) => secretAsks.pending(threadId));
  router.handle('agent:secret-answer', ({ threadId, id, value }) => secretAsks.answer(threadId, id, value));

  return { projectThreads };
}
