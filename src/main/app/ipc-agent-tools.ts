// IPC handlers for what a conversation reaches beyond its words: secrets from the user's password managers, a
// project's environment, pictures, the pages and files it opens, the project's scripts, saving and exporting a chat,
// opening its folder in another app, plugins and kits, quick chats, a plan's document, sessions of the agents' own
// command lines brought in, a `!` command in the user's shell, and the menu of apps to open the folder in.

import os from 'node:os';
import path from 'node:path';
import { app, shell, Menu, type BaseWindow } from 'electron';
import type { TerminalItem, AgentItem, EventChannel, EventPayloads, WebItem } from '../../shared/ipc.ts';
import { markFromWeb } from '../downloads.ts';
import { ChatSaver } from '../chat-save.ts';
import type { IpcRouter } from '../ipc.ts';
import { repoFacts, gitRoot } from '../git.ts';
import type { TaskManager } from '../tasks.ts';
import type { Schedules } from '../schedules.ts';
import { type ProjectScripts, scriptsFrom, scriptCommand, taskEnvironment } from '../../shared/tasks.ts';
import { realpath, stat, readFile, lstat, readdir, writeFile, mkdir } from 'node:fs/promises';
import type { AgentEngine } from '../agent/engine.ts';
import { findProgram, agentEnvironment } from '../agent/shell-env.ts';
import { folderOfThread, PICTURE_MAX, pictureType, exportFileName, conversationMarkdown, type AgentThread } from '../../shared/agent.ts';
import { stripAnsi } from '../../shared/ansi.ts';
import { listCliSessions, cliFolders } from '../cli-sessions.ts';
import { importHostFor } from '../session-import.ts';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { placeIn, type PageRoots } from '../pages.ts';
import { localPathOf, SHOWN_IN_MOZEL, RUNS_SCRIPTS } from '../../shared/local-pages.ts';
import type { Behind } from '../agent/behind.ts';
import type { SecretAsks } from '../agent/secret-asks.ts';
import type { Diagrams } from '../diagrams.ts';
import { OnePassword } from '../one-password.ts';
import { Vaults } from '../vaults.ts';
import { ProjectEnvs } from '../project-env.ts';
import { type McpPrograms, listPlugins, listSkills } from '../plugins.ts';
import { SkillsMcp } from '../skills-mcp.ts';
import { execFile } from 'node:child_process';
import { draggedPictures } from '../drag-picture.ts';
import type { PtyManager } from '../pty.ts';
import { serviceSession } from '../sessions.ts';
import { fetchBounded } from '../store-fetch.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { AgentLogs } from '../agent-logs.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import { quickChatLaunch, QUICK_CHAT_ACCESS } from '../../shared/agent-hosts.ts';
import { withMozelAbout } from '../../shared/host-context.ts';
import type { MozelAi } from '../mozel-ai.ts';
import type { T3Start } from './types.ts';

/** What these handlers need from bootstrap. */
export interface AgentToolDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly diagrams: Diagrams;
  readonly diagramVarsTaken: (vars: Partial<Record<string, string>>) => Record<string, string>;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly mozelAi: MozelAi;
  readonly hostThread: (threadId: string) => AgentThread | undefined;
  readonly hostFacts: (threadId: string) => AgentThread | undefined;
  readonly inWindow: () => { window?: BaseWindow; callback?: () => void };
  readonly saveDialog: (options: Electron.SaveDialogOptions) => Promise<Electron.SaveDialogReturnValue>;
  readonly pageRoots: PageRoots;
  readonly openInNewTab: (url: string, background: boolean, fromItemId?: string) => WebItem | null;
  readonly pasteToTerminal: (sessionId: string, text: string, run?: boolean) => void;
  readonly openPathFrom: (cwd: string, rawPath: string) => Promise<void>;
  readonly openBeside: (itemId: string, url: string) => void;
  readonly pty: PtyManager;
  readonly worktreesDir: string;
  readonly scratchDir: string;
  readonly orcaScratchDir: string;
  readonly secretAsks: SecretAsks;
  readonly behind: Behind;
  readonly agentLogs: AgentLogs;
  readonly launchInT3: (_input: T3Start) => Promise<string>;
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly schedules: Schedules;
  readonly openProjects: () => Array<{ name: string; folder: string }>;
  readonly lentTerminals: Map<string, { threadId: string; allowed: boolean; paused: boolean; writes: number[] }>;
  readonly syncT3Items: () => void;
  readonly quickBeginning: Set<string>;
  readonly showT3Thread: (threadId: string, front: boolean) => Promise<void>;
  readonly createTerminal: (presetId: string, options?: { cwd?: string | undefined; title?: string | undefined; command?: string | undefined; env?: Record<string, string>; background?: boolean }) => TerminalItem;
  readonly showBeside: (anchorId: string, newId: string) => void;
  readonly openCompanion: (itemId: string) => string;
  readonly nameOfProject: (root: string) => string;
  readonly projectRootOfThread: (threadId: string) => string | null;
  readonly intoTrayOf: (tabId: string, root: string) => void;
  readonly router: IpcRouter;
  projectVars: (_folder: string, _who: string) => Promise<Record<string, string>>;
}

/**
 * Registers the handlers; returns the scripts' and quick chats' helpers the menu uses too.
 */
export function registerAgentToolHandlers(deps: AgentToolDeps) {
  const {
    userData, settings, state, diagrams, diagramVarsTaken, send, hosts, mozelAi, hostThread, hostFacts, inWindow, saveDialog, pageRoots,
    openInNewTab, pasteToTerminal, openPathFrom, openBeside, pty, worktreesDir, scratchDir, orcaScratchDir, secretAsks, behind, agentLogs,
    launchInT3, agents, tasks, schedules, openProjects, lentTerminals, syncT3Items, quickBeginning, showT3Thread, createTerminal, showBeside,
    openCompanion, nameOfProject, projectRootOfThread, intoTrayOf, router,
  } = deps;
  // A secret's card answered from 1Password: the user's own op reads the reference once; only the reference came from
  // the page.
  const onePassword = new OnePassword({ program: () => findProgram('op'), environment: agentEnvironment });
  // The other managers (shared/vaults.ts), each through its own program.
  const vaults = new Vaults({ program: (name) => findProgram(name), environment: agentEnvironment, onePassword });
  router.handle('secret:providers', async () => ({ vaults: await vaults.available() }));
  // A project's own variables (shared/project-env.ts): a value a password manager keeps is read by the user's program
  // when a program starts in the project; one that could not be read is said, once a minute at most, and left out.
  const projectEnvs = new ProjectEnvs({ kept: () => settings.get().projectEnv, read: (ask) => vaults.read(ask) });
  const projectEnvSaid = new Map<string, number>();
  deps.projectVars = async (folder, who) => {
    const read = await projectEnvs.of(folder);
    if (read.problems.length > 0) {
      const words = `Not given to ${who}: ${read.problems.join('; ')}`;
      const last = projectEnvSaid.get(words) ?? 0;
      if (Date.now() - last > 60_000) {
        projectEnvSaid.set(words, Date.now());
        send('toast', { message: words.slice(0, 400) });
      }
    }
    return read.env;
  };
  router.handle('agent:secret-from', async ({ threadId, id, vault, reference, extra, password }) => {
    const read = await vaults.read({ vault: vault ?? 'op', reference: reference.trim(), extra: extra?.trim() ?? null, password: password ?? null });
    if (!read.ok) throw new Error(read.message);
    await secretAsks.answer(threadId, id, read.value);
  });
  router.handle('agent:every', ({ threadId, every, prompt }) => {
    const thread = agents.thread(threadId);
    if (!thread) throw new Error('That conversation is gone');
    const made = schedules.add({ prompt, presetId: thread.presetId, folder: thread.cwd, isolation: 'local', access: null, plan: false, model: null, repeat: 'every', every, hour: 0, minute: 0, weekday: 1, threadId });
    return { id: made.id };
  });
  router.handle('agent:behind-stop', ({ threadId, pid }) => behind.stop(threadId, pid));
  router.handle('agent:option', ({ threadId, option, value }) => agents.setOption(threadId, option, value));
  router.handle('agent:behind-output', async ({ threadId, pid }) => {
    const tail = await behind.output(threadId, pid);
    return { text: tail?.text ?? null, cut: tail?.cut ?? false };
  });
  // A picture an answer names: a file of the conversation's folder by a relative path, or a file of this machine named
  // by its whole path (`/…`, `~/…`, as T3 Code draws them), no larger than PICTURE_MAX, whose first bytes are the
  // picture its name says; else null, and the words stand. Shown to the user only: nothing is sent.
  router.handle('agent:drag-picture', () => draggedPictures());
  router.handle('agent:picture', async ({ threadId, path: file }) => ({ data: await answerPicture(threadId, file) }));
  /** A picture an answer names on this machine, as a data address (or null): of the conversation's folder, or by its whole path. */
  const answerPicture = async (threadId: string, file: string): Promise<string | null> => {
    // A thread of T3's too: the picture named in an answer is read from its folder.
    const thread = agents.thread(threadId) ?? hostThread(threadId);
    if (!thread) return null;
    try {
      const whole = file.startsWith('~/') ? path.join(app.getPath('home'), file.slice(2)) : path.isAbsolute(file) ? file : null;
      const folder = folderOfThread(thread);
      if (whole === null && folder === null) return null;
      const root = folder === null ? null : await realpath(folder);
      const real = await realpath(whole ?? path.resolve(folder!, file));
      if (whole === null && (root === null || real === root || !real.startsWith(root + path.sep))) return null;
      const info = await stat(real);
      if (!info.isFile() || info.size > PICTURE_MAX) return null;
      const bytes = await readFile(real);
      const type = pictureType(real, bytes.subarray(0, 16));
      return type ? `data:${type};base64,${bytes.toString('base64')}` : null;
    } catch {
      return null;
    }
  };
  // A page an agent made: a file of its conversation's folder, shown under that folder's key with no network.
  /**
   * The folders a conversation shows pages from: its project's folder, its own folder (a worktree, a bot's home) and
   * the project's other worktrees (as git lists them, read again after a minute at most).
   */
  const worktreesRead = new Map<string, { at: number; folders: string[] }>();
  const worktreesOf = async (root: string): Promise<string[]> => {
    const had = worktreesRead.get(root);
    if (had && Date.now() - had.at < 60_000) return had.folders;
    const listed = await new Promise<string>((resolve) => execFile('git', ['-C', root, 'worktree', 'list', '--porcelain'], { timeout: 3_000 }, (error, out) => resolve(error ? '' : String(out ?? ''))));
    const folders = listed.split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length).trim()).filter((folder) => path.isAbsolute(folder)).slice(0, 200);
    worktreesRead.set(root, { at: Date.now(), folders });
    return folders;
  };
  /** The folders of the projects Mozel shows (a space's project folder, a host's project): the user's own. */
  const knownProjectFolders = (): string[] => [
    ...new Set([
      ...state.listSpaces().filter((space) => !space.private).flatMap((space) => space.groups.map((group) => group.root)),
      ...hosts.all().flatMap((host) => host.projectList().filter((project) => !project.archived).map((project) => project.root)),
    ].filter((root): root is string => typeof root === 'string' && path.isAbsolute(root) && root !== path.parse(root).root)),
  ];
  /**
   * A conversation of no project of its own (a bot's chat works in the bot's home) shows a page of its own folder, and
   * one of a project Mozel shows (a bot writes into the repositories it looks after): that page goes into the tray of
   * the project that holds it. A project's conversation stays inside its project.
   */
  const pageFoldersOf = async (threadId: string, own: string | null): Promise<{ project: string | null; folders: string[]; others: string[] }> => {
    const project = projectRootOfThread(threadId);
    const folders = [project, own].filter((one): one is string => one !== null && path.isAbsolute(one));
    if (project !== null && path.isAbsolute(project)) folders.push(...(await worktreesOf(project)));
    const others = project === null ? knownProjectFolders() : [];
    return { project, folders: [...new Set([...folders, ...others])], others };
  };
  router.handle('agent:open-page', async ({ threadId, path: named }) => {
    // A host's conversation too (its folder is the thread's own).
    const thread = agents.thread(threadId) ?? hostThread(threadId);
    if (!thread) return;
    const own = folderOfThread(thread);
    // A page, a Markdown file, a film, a PDF and the other kinds Mozel shows itself, however the answer wrote it: a
    // path, `~/…`, a `file:` address. Served with no network (main/protocol.ts); the user pressed its name.
    const file = localPathOf(named) ?? named;
    if (!SHOWN_IN_MOZEL.test(file)) throw new Error('Mozel does not show this kind of file itself');
    const expanded = file.startsWith('~/') ? path.join(app.getPath('home'), file.slice(2)) : file;
    const { project, folders, others } = await pageFoldersOf(threadId, own);
    // A path relative to the conversation's folder, else to its project's (a conversation whose folder is not known yet).
    const from = [own, project].filter((one): one is string => one !== null && path.isAbsolute(one));
    if (from.length === 0 && !path.isAbsolute(expanded)) throw new Error('This conversation has no folder yet');
    const isFile = (candidate: string): Promise<boolean> => lstat(candidate).then((info) => info.isFile() || info.isSymbolicLink(), () => false);
    const candidates = path.isAbsolute(expanded) ? [path.normalize(expanded)] : from.map((folder) => path.resolve(folder, expanded));
    let full = candidates[0]!;
    for (const candidate of candidates) {
      if (!(await isFile(candidate))) continue;
      full = candidate;
      break;
    }
    if (!(await isFile(full))) throw new Error(`There is no ${path.basename(full)} there`);
    // Inside the project's folder, the conversation's own or a worktree of the project: served from the outermost of them
    // that holds it, read through every link (a page's own files with it: `../assets/` of a page in `reports/`).
    const place = await placeIn(full, folders);
    // Of no project: the tray of the project the page stands in (the innermost of them), if any.
    let trayRoot = project;
    if (place && project === null) {
      const real = path.join(place.root, place.relative);
      let best: string | null = null;
      for (const folder of others) {
        const realFolder = await realpath(folder).catch(() => null);
        if (realFolder !== null && real.startsWith(realFolder + path.sep) && (best === null || realFolder.length > best.length)) best = folder;
      }
      trayRoot = best;
    }
    let address: string;
    if (place) address = pageRoots.address(place.root, place.relative, true);
    else if (RUNS_SCRIPTS.test(full) || RUNS_SCRIPTS.test(await realpath(full).catch(() => full))) {
      // A page elsewhere on the Mac runs its scripts with whatever stands beside it: never served. Shown in Finder, and
      // said why.
      shell.showItemInFolder(full);
      const where = project !== null ? `${nameOfProject(project)}’s folder` : 'the folders of your projects';
      throw new Error(`${path.basename(full)} is outside ${where}: Mozel shows pages only from ${project !== null ? 'the' : 'a'} project’s own folder, where its scripts can reach nothing else. It is shown in Finder`);
    } else {
      // Markdown, a picture, a film, text named by its whole path elsewhere on this Mac: from its own folder, under a
      // key that shows no page and runs nothing.
      const real = await realpath(full).catch(() => null);
      if (real === null) throw new Error(`There is no ${path.basename(full)} there`);
      address = pageRoots.address(path.dirname(real), path.basename(real), false);
    }
    const opened = openInNewTab(address, false);
    // What the agent made stands in its project's tray on the left, not among the agents on the right.
    if (opened && trayRoot !== null) intoTrayOf(opened.id, trayRoot);
  });
  // A changed file of a task's review, in the app the system has for it: from the task's own folder (its worktree),
  // never a path that leaves it.
  router.handle('task:open-file', async ({ taskId, path: file }) => {
    const task = tasks.get(taskId);
    if (!task) return;
    const full = path.resolve(task.folder, file);
    if (!full.startsWith(task.folder + path.sep)) return;
    await openPathFrom(task.folder, file);
  });
  // A file a conversation names (a path in an answer, a tool call's file): in the app the system has for it, read from the
  // conversation's folder. The line named after the file is taken off (the system's open has no place for it).
  router.handle('agent:open-file', async ({ threadId, path: file }) => {
    const thread = agents.thread(threadId) ?? hostThread(threadId);
    if (!thread) return;
    const folder = folderOfThread(thread);
    if (folder === null && !path.isAbsolute(file.replace(/:\d+(:\d+)?$/, ''))) throw new Error('This conversation has no folder yet');
    await openPathFrom(folder ?? '', file);
  });
  /**
   * The scripts the conversation's folder names for itself (its `package.json`): read as a plain
   * file of that folder, nothing of it run. What is offered and what is typed into a terminal are
   * the rules of shared/tasks.ts (`scriptsFrom`, `scriptCommand`).
   */
  const projectScripts = async (cwd: string): Promise<ProjectScripts> => {
    const none: ProjectScripts = { runner: 'npm', scripts: [] };
    if (!cwd || !path.isAbsolute(cwd)) return none;
    try {
      const file = path.join(cwd, 'package.json');
      const info = await lstat(file);
      // A file of the folder itself, of a size such a file has: not a link that leads elsewhere.
      if (!info.isFile() || info.size > 512_000) return none;
      const [text, beside] = await Promise.all([readFile(file, 'utf8'), readdir(cwd)]);
      return scriptsFrom(text, beside);
    } catch {
      return none;
    }
  };
  /** One of the project's scripts, in a terminal beside the conversation: typed into the user's shell there, as they would type it. */
  const runScript = async (itemId: string, name: string): Promise<void> => {
    const item = state.getItem(itemId);
    if (!item || item.kind !== 'agent') return;
    // Read again: the name has to be one the project names now, and a plain name.
    const command = scriptCommand(await projectScripts(item.cwd), name);
    if (!command) return;
    const created = createTerminal('custom', { cwd: item.cwd, title: command, command }).id;
    const folder = state.folderOf(itemId);
    if (folder) state.addToGroup(created, folder);
    showBeside(itemId, created);
  };
  /** A script of the user's own for the project of a conversation, run in a terminal beside it, in the conversation's folder. */
  const runOwnScript = (itemId: string, scriptId: string): void => {
    const item = state.getItem(itemId);
    const script = settings.get().ownScripts.find((candidate) => candidate.id === scriptId);
    if (item?.kind !== 'agent' || !script) return;
    const created = createTerminal('custom', { cwd: item.cwd, title: script.name, command: script.command }).id;
    const folder = state.folderOf(itemId);
    if (folder) state.addToGroup(created, folder);
    showBeside(itemId, created);
  };
  router.handle('project:list', () => openProjects());
  router.handle('agent:open-terminal', async ({ threadId }) => {
    const tab = state.findAgentItem(threadId);
    if (!tab) return;
    // A project with scripts (the user's own for it, the ones it names itself): they are offered with the plain terminal,
    // each to be run in one.
    const root = tasks.ofThread(threadId)?.root ?? tab.cwd;
    const own = settings.get().ownScripts.filter((script) => script.root === root);
    const scripts = await projectScripts(tab.cwd);
    if (scripts.scripts.length === 0 && own.length === 0) {
      openCompanion(tab.id);
      return;
    }
    Menu.buildFromTemplate([
      { label: 'A Terminal Here', click: () => void openCompanion(tab.id) },
      ...(own.length > 0 ? [{ type: 'separator' as const }, ...own.map((script) => ({ label: script.name, sublabel: script.command.slice(0, 80), click: () => runOwnScript(tab.id, script.id) }))] : []),
      ...(scripts.scripts.length > 0 ? [{ type: 'separator' as const }] : []),
      ...scripts.scripts.map((script) => ({ label: `${scripts.runner} run ${script.name}`, sublabel: script.says.slice(0, 80), click: () => void runScript(tab.id, script.name).catch((error: unknown) => console.warn('[scripts] could not be run:', error)) })),
    ]).popup(inWindow());
  });
  // A command from an answer goes into one of the user's terminals: the conversation's own terminal beside it, else one
  // opened in its folder. It is pasted on the line; with `run` (a code block's Run in terminal, as T3 has it) Return
  // follows, on that press alone, in a terminal the user sees (docs/SECURITY.md, "Terminal and boards"). A terminal lent
  // to the agent is not used, since the user's paste would take it back from the agent.
  router.handle('agent:paste-to-terminal', ({ threadId, text, run }) => {
    const tab = state.findAgentItem(threadId);
    if (!tab) return;
    const own = state
      .getActiveSpace()
      .itemIds.map((itemId) => state.getItem(itemId))
      .find((item): item is TerminalItem => item?.kind === 'terminal' && item.of === threadId && pty.get(item.sessionId) !== undefined && !lentTerminals.has(item.sessionId));
    if (own) showBeside(tab.id, own.id);
    const item = state.getItem(own?.id ?? openCompanion(tab.id));
    if (item?.kind === 'terminal') pasteToTerminal(item.sessionId, text, run === true);
  });
  router.handle('agent:open-served', ({ threadId }) => {
    // The addresses were found in what the agent's commands printed and are this machine's by their shape
    // (shared/agent.ts `localAddresses`); each is opened through the same policy as any address.
    const tab = state.findAgentItem(threadId);
    const served = agents.thread(threadId)?.served ?? [];
    if (!tab || served.length === 0) return;
    if (served.length === 1) return openBeside(tab.id, served[0]!);
    Menu.buildFromTemplate(served.map((address) => ({ label: address.replace(/^https?:\/\//, '').replace(/\/$/, ''), click: () => openBeside(tab.id, address) }))).popup(inWindow());
  });

  // A part of a conversation saved as a file of the user's (main/chat-save.ts): a picture, a block of code, a
  // diagram, a table, a change or a plan. The dialog here chooses the path; the page only says what.
  const chatSaver = new ChatSaver({
    thread: (threadId) => agents.thread(threadId) ?? hostThread(threadId),
    attachment: async (threadId, name) => {
      const host = hosts.of(threadId);
      return host ? ((await host.image?.(threadId, name)) ?? null) : agents.image(threadId, name);
    },
    picture: (threadId, file) => answerPicture(threadId, file),
    // Fetched again, as a download is: https at every hop, no cookies, nothing from a cache, capped.
    fetchWeb: (url, max) => fetchBounded(serviceSession(), url, max, (address) => address.startsWith('https://'), { who: 'The picture’s server', nothing: 'The picture’s server sent nothing' }),
    drawSvg: (code, vars, dark) => diagrams.draw(code, diagramVarsTaken(vars), dark),
    drawPng: (svg, scale, ground) => diagrams.png(svg, scale, ground),
    saveDialog,
    defaultDir: () => app.getPath('downloads'),
    markFromWeb,
    reveal: (file) => shell.showItemInFolder(file),
  });
  router.handle('chat:save', ({ threadId, what }) => chatSaver.save(threadId, what));
  router.handle('chat:reveal', ({ id }) => chatSaver.reveal(id));

  // A conversation saved as a file the user names (its menu): Markdown to read, JSON for everything it holds.
  router.handle('agent:export', async ({ threadId, format }) => {
    const thread = agents.thread(threadId) ?? hostThread(threadId);
    if (!thread) return { path: null };
    const agent = agents.view(threadId)?.agent ?? hosts.of(threadId)?.view(threadId)?.agent ?? thread.presetId;
    const extension = format === 'json' ? 'json' : 'md';
    const chosen = await saveDialog({
      title: 'Save the conversation',
      defaultPath: path.join(app.getPath('documents'), exportFileName(thread.title, extension)),
      filters: [format === 'json' ? { name: 'JSON', extensions: ['json'] } : { name: 'Markdown', extensions: ['md'] }],
    });
    if (chosen.canceled || !chosen.filePath) return { path: null };
    const text = format === 'json' ? `${JSON.stringify({ format: 'mozel-conversation', version: 1, agent, thread }, null, 2)}\n` : conversationMarkdown(thread, agent, thread.model);
    await writeFile(chosen.filePath, text, { encoding: 'utf8', mode: 0o600 });
    return { path: chosen.filePath };
  });

  // A conversation's folder (a task's worktree) opened in another app of the user's: the editors, terminals and Git apps
  // found on this Mac, each by its own name, and Finder.
  const OPEN_IN_APPS = ['Visual Studio Code', 'Cursor', 'Zed', 'Windsurf', 'Xcode', 'IntelliJ IDEA', 'IntelliJ IDEA CE', 'IntelliJ IDEA Ultimate', 'WebStorm', 'PyCharm', 'PyCharm CE', 'GoLand', 'RustRover', 'Android Studio', 'Sublime Text', 'Nova', 'BBEdit', 'Terminal', 'iTerm', 'Ghostty', 'Warp', 'WezTerm', 'kitty', 'Alacritty', 'GitHub Desktop', 'Tower', 'Fork', 'Sourcetree'];
  const appsDirs = (): string[] => ['/Applications', path.join(os.homedir(), 'Applications'), '/System/Applications/Utilities', '/Applications/Utilities'];
  const appsToOpenIn = async (): Promise<Array<{ name: string; path: string }>> => {
    const found: Array<{ name: string; path: string }> = [];
    for (const name of OPEN_IN_APPS) {
      for (const dir of appsDirs()) {
        const candidate = path.join(dir, `${name}.app`);
        if (await stat(candidate).then((info) => info.isDirectory(), () => false)) {
          found.push({ name, path: candidate });
          break;
        }
      }
    }
    return found;
  };
  const openIn = (appPath: string | null, folder: string): void => {
    if (appPath === null) return void shell.openPath(folder);
    execFile('open', ['-a', appPath, '--', folder], (error) => {
      if (error) send('toast', { message: `${path.basename(appPath, '.app')} did not open the folder` });
    });
  };
  router.handle('agent:compact', async ({ threadId }) => ({ way: await agents.compact(threadId) }));
  router.handle('agent:token-limit', ({ threadId, tokens }) => agents.setTokenLimit(threadId, tokens));
  // Claude Code and Codex on this Mac, for Claude Code's plugins as the harness's place lists them.
  const mcpPrograms: McpPrograms = {
    find: (agent) => findProgram(agent),
    environment: agentEnvironment,
  };
  // Claude Code's plugins and the skills: what its own program lists, for the harness's place.
  const pluginsProject = (project: string | null): string | null => (project && path.isAbsolute(project) ? project : null);
  router.handle('plugins:list', async ({ project }) => {
    const plugins = await listPlugins(mcpPrograms, pluginsProject(project));
    return { installed: plugins !== null, plugins: plugins ?? [], skills: await listSkills(pluginsProject(project)) };
  });
  // A project's skills and MCP servers in each provider's own project files (main/skills-mcp.ts): only a project Mozel
  // has a folder for, written on Apply alone, undone with nothing deleted.
  const skillsMcp = new SkillsMcp({ home: os.homedir(), asideDir: path.join(userData, 'aside', 'skills-mcp') });
  const kitRoot = (groupId: string): string => {
    const root = state.listSpaces().flatMap((space) => space.groups).find((group) => group.id === groupId)?.root ?? null;
    if (root === null || !path.isAbsolute(root)) throw new Error('Not a project’s folder');
    return root;
  };
  // A quick chat as an empty tab on the left: a tab that is nobody's thread yet, in front; its first message begins the
  // conversation for no project through the host, and that tab becomes the conversation's.
  const newChat = (title = 'New Chat'): string => {
    const space = state.getActiveSpace();
    const item = state.createAgentItem({ threadId: `draft-${randomUUID()}`, title, presetId: '', cwd: scratchDir, quick: true }, { spaceId: space.id });
    state.activateItem(item.id);
    return item.id;
  };
  router.handle('quick:new', () => ({ itemId: newChat() }));
  const beginChat = async (itemId: string, words: string): Promise<void> => {
    const draft = state.getItem(itemId);
    if (draft?.kind !== 'agent' || !draft.threadId.startsWith('draft-')) throw new Error('Not a new chat');
    // Begun already (a second Return while the host makes the thread): nothing more.
    if (quickBeginning.has(itemId)) return;
    // The tab stays the chat's one tab from the first message to the end: it says the words at once, as the host names
    // a thread it was not asked to name, and shows them as the user's bubble while the host makes the thread.
    const named = draft.title;
    const title = words.trim().split('\n')[0]!.trim().slice(0, 80) || named;
    quickBeginning.add(itemId);
    if (title !== named) state.updateItem<AgentItem>(itemId, { title });
    send('quick:starting', { itemId, words });
    let threadId: string;
    try {
      // On the agent chosen for quick chats (Settings › Agents), else the host's own default. Either way a clean chat:
      // the host's own "No project" (an empty folder of its own), and Supervised, never the host's default access; tagged
      // as a quick chat, the agent told what one is beside the words (it searches the web, Mozel allows that by itself),
      // the bubble showing the words alone.
      const own = settings.get().mozelAi?.uses?.quick ?? null;
      if (own) {
        const { host: link, choice } = mozelAi.hostFor('quick');
        const quick = quickChatLaunch({ text: words, instanceId: choice.instanceId, model: choice.model, effort: choice.effort });
        const told = withMozelAbout(link.id, quick.text, quick.context);
        threadId = await link.launch({ ...quick, text: told.text, ...(told.context ? { context: told.context } : {}) });
      } else {
        const quick = quickChatLaunch({ text: words });
        threadId = await launchInT3({ prompt: quick.text, cwd: scratchDir, start: { behind: true, access: QUICK_CHAT_ACCESS }, tags: quick.tags, context: quick.context });
      }
      // The host's list names the thread (T3 Code's before it answers the launch, Orca's when it is read again): the tab is
      // bound to it only then, as a tab whose thread the host does not list is closed.
      for (let tries = 0; tries < 200 && !hosts.of(threadId)?.line(threadId); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    } catch (error) {
      quickBeginning.delete(itemId);
      const now = state.getItem(itemId);
      if (now?.kind === 'agent' && now.title === title) state.updateItem<AgentItem>(itemId, { title: named });
      send('quick:starting', { itemId, words: null });
      syncT3Items();
      throw error;
    }
    quickBeginning.delete(itemId);
    // The same tab, in its place and in front where it was, is the conversation now. (Closed meanwhile: the host's line makes
    // a tab of its own, behind.)
    const now = state.getItem(itemId);
    if (now?.kind === 'agent' && now.threadId === draft.threadId) {
      const host = hosts.of(threadId);
      const line = host?.threads().find((one) => one.threadId === threadId) ?? null;
      state.updateItem<AgentItem>(itemId, { threadId, presetId: host?.id ?? '', cwd: line?.worktreePath ?? line?.root ?? now.cwd, ...(line && line.title.trim() !== '' ? { title: line.title } : {}) });
    }
    syncT3Items();
  };
  router.handle('quick:begin', ({ itemId, words }) => beginChat(itemId, words));
  router.handle('kit:view', ({ groupId }) => skillsMcp.view(kitRoot(groupId)));
  router.handle('kit:plan', ({ groupId, change }) => skillsMcp.plan(kitRoot(groupId), change));
  router.handle('kit:apply', async ({ planId }) => ({ undoId: await skillsMcp.apply(planId) }));
  router.handle('kit:undo', ({ undoId }) => skillsMcp.undo(undoId));
  // A plan as a document (as Cursor and Codex have it): the agent's plan written into the conversation's own folder
  // (which its agent may read) and opened in the app the system has for Markdown, to be changed; built as it is saved
  // there.
  const planFile = (threadId: string, requestId: string): { dir: string; name: string } => ({ dir: agents.filesDir(threadId), name: `plan-${requestId.replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || 'plan'}.md` });
  router.handle('agent:plan-doc', async ({ threadId, requestId }) => {
    const request = agents.thread(threadId)?.requests.find((one) => one.id === requestId);
    const tab = state.findAgentItem(threadId);
    if (request?.kind !== 'plan' || !tab) throw new Error('That plan is no longer waiting');
    const { dir, name } = planFile(threadId, requestId);
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, name);
    // Written once: opened again, it is what the user made of it.
    if (!(await stat(file).then(() => true, () => false))) await writeFile(file, `${request.plan.trim()}\n`, 'utf8');
    await openPathFrom(dir, name);
    return { path: file };
  });
  router.handle('agent:plan-build', async ({ threadId, requestId, access }) => {
    const { dir, name } = planFile(threadId, requestId);
    const plan = await readFile(path.join(dir, name), 'utf8').catch(() => '');
    if (plan.trim() === '') throw new Error('The plan’s document is empty or gone: open it again from the plan');
    await agents.buildEditedPlan(threadId, requestId, plan, access);
  });
  router.handle('agent:plan-model', ({ threadId, model }) => agents.setPlanModel(threadId, model));
  // The projects the agents worked in that Mozel has not opened: offered on the desk. Claude Code's and Codex's from
  // their session lists; every other program's from its logs (main/agent-logs.ts: each session's folder and time, from a
  // look of at most a second and a half here, else the last one). A worktree's sessions count for its repository; Mozel's own
  // worktrees and folders, the home folder and what is gone are left out.
  router.handle('agent:cli-folders', async () => {
    const open = openProjects().map((project) => project.folder);
    const own = [worktreesDir, settings.get().worktreeDir, ...settings.get().worktreeDirsUsed, scratchDir, orcaScratchDir].filter((dir): dir is string => typeof dir === 'string' && dir !== '');
    const within = (folder: string, dir: string): boolean => folder === dir || folder.startsWith(dir.endsWith(path.sep) ? dir : `${dir}${path.sep}`);
    const home = os.homedir();
    const skip = (folder: string): boolean => folder === home || folder === path.parse(folder).root || own.some((dir) => within(folder, dir)) || open.some((project) => within(folder, project));
    await Promise.race([agentLogs.read().catch(() => null), new Promise((resolve) => setTimeout(resolve, 1_500))]);
    const logged = (await agentLogs.workedIn(Date.now() - 30 * 86_400_000)).filter((one) => one.provider !== 'claude' && one.provider !== 'codex' && path.isAbsolute(one.cwd));
    const worked = [...(await listCliSessions()), ...logged.map((one) => ({ program: one.provider, cwd: one.cwd, at: one.at, count: one.sessions }))].sort((a, b) => b.at - a.at);
    return cliFolders(worked, async (cwd) => (existsSync(cwd) ? ((await repoFacts(cwd))?.main ?? cwd) : null), skip);
  });
  // The sessions Claude Code and Codex kept on this Mac (main/cli-sessions.ts).
  router.handle('agent:cli-sessions', async () => (await listCliSessions()).map(({ program, id, cwd, title, at }) => ({ program, id, cwd, title, at })));
  // A past session goes to a host the user linked, never to Mozel's engine: the host chosen on the
  // desk's chip where it can take one in, else the first that can (main/session-import.ts). The host reads the session's
  // file itself; Mozel names only the session and its folders. Its conversation opens as that host's.
  router.handle('agent:cli-import-to', ({ hostId }) => {
    const to = importHostFor(hosts.all(), hostId);
    return 'host' in to ? { hostId: to.host.id, name: to.host.name, why: null } : { hostId: null, name: null, why: to.why };
  });
  router.handle('agent:cli-import', async ({ program, id, hostId }) => {
    const session = (await listCliSessions()).find((one) => one.program === program && one.id === id);
    if (!session) throw new Error('That session is no longer there');
    if (!existsSync(session.cwd)) throw new Error(`Its folder is gone: ${session.cwd}`);
    const top = await gitRoot(session.cwd).catch(() => null);
    const main = (await repoFacts(session.cwd).catch(() => null))?.main ?? null;
    const roots = [...new Set([session.cwd, top, main].filter((one): one is string => typeof one === 'string' && path.isAbsolute(one)))];
    const to = importHostFor(hosts.all(), hostId, roots);
    if ('why' in to) throw new Error(to.why);
    const made = await to.host.importSession!({ program, sessionId: session.id, cwd: session.cwd, roots, at: session.at });
    await showT3Thread(made.threadId, true);
    const tab = state.findAgentItem(made.threadId);
    if (!tab) throw new Error(`${to.host.name} took the session in, and does not list its conversation yet`);
    if (made.brought > 1) send('toast', { message: `${to.host.name} took in ${made.brought} recent sessions of this project with it: the others wait in its folder, settled` });
    return { itemId: tab.id };
  });
  router.handle('agent:helper-stop', ({ threadId, callId }) => agents.stopHelper(threadId, callId));
  // `!` before a command in a conversation's field (Claude Code's own): the user's command runs in the conversation's
  // folder, in the user's shell with the task's variables, and what it printed goes with the next message. Two minutes
  // at most; nothing is typed into it (its input is closed).
  router.handle('agent:shell', async ({ threadId, command }) => {
    const thread = agents.thread(threadId) ?? hostFacts(threadId);
    if (!thread || !path.isAbsolute(thread.cwd)) throw new Error('This conversation has no folder to run it in');
    const task = tasks.ofThread(threadId);
    const env = { ...(await agentEnvironment()), ...(await deps.projectVars(task?.root ?? thread.cwd, 'the command')), ...(task ? taskEnvironment(task) : {}) };
    const shellPath = env['SHELL'] && path.isAbsolute(env['SHELL']) ? env['SHELL'] : '/bin/zsh';
    return new Promise<{ output: string; code: number | null }>((resolve) => {
      const child = execFile(shellPath, ['-c', command], { cwd: thread.cwd, env, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
        const killed = error !== null && (error as NodeJS.ErrnoException & { killed?: boolean }).killed === true;
        const code = killed ? null : error ? (typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code) : 1) : 0;
        resolve({ output: stripAnsi(`${stdout}${stderr ? (stdout ? '\n' : '') + stderr : ''}`), code });
      });
      child.stdin?.end();
    });
  });
  // What the user said in every conversation, newest first, each once: the arrow in a field goes on into them.
  router.handle('agent:sent', () => {
    const all: Array<{ text: string; at: number }> = [];
    for (const line of agents.list()) {
      for (const entry of agents.thread(line.id)?.entries ?? []) if (entry.kind === 'user' && !entry.origin && entry.text.trim() !== '') all.push({ text: entry.text, at: entry.at });
    }
    const seen = new Set<string>();
    return all
      .sort((a, b) => b.at - a.at)
      .filter((one) => (seen.has(one.text) ? false : (seen.add(one.text), true)))
      .slice(0, 100)
      .map((one) => one.text);
  });
  router.handle('agent:open-in', async ({ threadId }) => {
    const folder = (agents.thread(threadId) ?? hostFacts(threadId))?.cwd;
    if (!folder || !path.isAbsolute(folder)) return;
    const apps = process.platform === 'darwin' ? await appsToOpenIn() : [];
    const entries: Electron.MenuItemConstructorOptions[] = apps.map((found) => ({ label: found.name, click: () => openIn(found.path, folder) }));
    if (entries.length > 0) entries.push({ type: 'separator' });
    entries.push({ label: process.platform === 'darwin' ? 'Finder' : 'File Manager', click: () => openIn(null, folder) });
    Menu.buildFromTemplate(entries).popup(inWindow());
  });

  return { vaults, projectScripts, runScript, runOwnScript, newChat, beginChat };
}
