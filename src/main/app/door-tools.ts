// The door (main/door.ts) and Mozel's tools behind it: what the window tools of a host's conversation read and do
// (shared/mozel-mcp.ts), and the door with everything it answers. Bootstrap loads it and opens or closes it.

import path from 'node:path';
import { app } from 'electron';
import { type Item, type BoardItem, PROJECT_PAGE_TITLE, type EventChannel, type EventPayloads, type AgentPreset, type TerminalItem } from '../../shared/ipc.ts';
import { readText as readPageText } from '../page-chat.ts';
import { boardName } from '../board-chat.ts';
import { uncommittedFiles } from '../git.ts';
import type { TaskManager } from '../tasks.ts';
import { Door } from '../door.ts';
import { parentMessage, WAKE_HEAD, type BrowserTools, type McpTools } from '../../shared/door.ts';
import type { Driving } from '../driving.ts';
import type { T3Caller } from '../../shared/t3-door.ts';
import { childStartWords, parentOf, type Task } from '../../shared/tasks.ts';
import { readFile, writeFile } from 'node:fs/promises';
import type { AgentEngine } from '../agent/engine.ts';
import { referredConversations, conversationTranscript } from '../../shared/agent.ts';
import { randomUUID } from 'node:crypto';
import { paletteAnswer } from '../palette.ts';
import { decideNavigation } from '../policy.ts';
import type { SecretAsks } from '../agent/secret-asks.ts';
import type { AgentBrowser, CursorStep } from '../agent-browser.ts';
import { uploadable } from '../uploads.ts';
import type { Workflows } from '../workflows.ts';
import type { TeamLog } from '../team-log.ts';
import { workflowPlanFrom } from '../../shared/workflow.ts';
import type { PtyManager } from '../pty.ts';
import { BOARD_FILE, parseBoard, serializeBoard } from '../../shared/board.ts';
import { boardDigest, parseBoardOps, BOARD_OPS_LANG, applyBoardOps, companionOf, boardCompanion, drewWords } from '../../shared/board-ai.ts';
import { type MozelOps, mozelState, tabKindOf, PRIVATE_WORDS } from '../../shared/mozel-mcp.ts';
import { TAKEN_OVER } from '../../shared/agent-cursor.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { WindowSet, ChromeWindow } from '../window-set.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import type { WindowParts } from './types.ts';
import type { AppAsker } from './window-making.ts';

/** What the door needs from bootstrap. */
export interface DoorDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly windows: WindowSet<WindowParts>;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly asker: AppAsker;
  readonly agentBrowser: AgentBrowser;
  readonly conversationTitle: (threadId: string) => string;
  readonly driving: Driving;
  readonly takenOver: Set<string>;
  readonly userHas: (itemId: string) => boolean;
  readonly showStep: (threadId: string, tab: string, step: CursorStep) => Promise<void>;
  readonly drivenBy: (threadId: string, tools: BrowserTools) => BrowserTools;
  readonly t3Caller: (raw: string | null) => T3Caller;
  readonly orcaCaller: (raw: string) => T3Caller;
  readonly tabs: TabManager;
  readonly pty: PtyManager;
  readonly secretAsks: SecretAsks;
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly offeredProfiles: () => AgentPreset[];
  readonly standsOf: (task: Task) => string;
  readonly openProjects: () => Array<{ name: string; folder: string }>;
  readonly readOfTask: (task: Task) => string;
  readonly childTask: (threadId: string, prompt: string, agent: string | null, asked: boolean, model?: string | null, project?: string | null, independent?: boolean) => Promise<Task>;
  readonly workflows: Workflows;
  readonly terminalTools: (threadId: string) => NonNullable<McpTools["terminal"]>;
  readonly teamLog: TeamLog;
  readonly leadOf: (threadId: string) => string;
  readonly teamTools: (threadId: string) => { list: () => Promise<string>; tell: (to: string, text: string) => Promise<string> } | null;
  readonly createTerminal: (presetId: string, options?: { cwd?: string | undefined; title?: string | undefined; command?: string | undefined; env?: Record<string, string>; background?: boolean }) => TerminalItem;
  readonly showBeside: (anchorId: string, newId: string) => void;
  readonly askToClose: (itemId: string) => Promise<boolean>;
  readonly createBoard: () => Promise<string>;
}

/**
 * Makes the door with Mozel's tools for agents.
 */
export function createDoor(deps: DoorDeps) {
  const {
    userData, settings, state, windows, cur, send, hosts, asker, agentBrowser, conversationTitle, driving, takenOver, userHas, showStep, drivenBy,
    t3Caller, orcaCaller, tabs, pty, secretAsks, agents, tasks, offeredProfiles, standsOf, openProjects, readOfTask, childTask, workflows,
    terminalTools, teamLog, leadOf, teamTools,
  } = deps;
  // What the window tools of one conversation of a host's read and do. Every change was asked of the user first
  // (shared/mozel-mcp.ts `windowSet`); here it is done as the user's own press would do it, in the window in use.
  const mozelOpsFor = (threadId: string, hostName: string): MozelOps => {
    const lineNow = () => hosts.of(threadId)?.threads().find((one) => one.threadId === threadId) ?? null;
    /** An item of the space in front, never one of a private space. */
    const inFront = (id: string): Item | undefined => {
      const space = state.getActiveSpace();
      return !space.private && space.itemIds.includes(id) ? state.getItem(id) : undefined;
    };
    const titleOf = (item: Item): string => (item.kind === 'web' ? item.customTitle || item.title || item.url : item.title);
    const projectNamed = (words: string): { name: string; folder: string } | null => {
      if (words === '') return null;
      const lower = words.toLowerCase();
      const open = openProjects();
      return open.find((one) => one.folder === words || one.folder === path.resolve(words)) ?? open.find((one) => one.name.toLowerCase() === lower || path.basename(one.folder).toLowerCase() === lower) ?? null;
    };
    const boardItem = (id: string): BoardItem => {
      const item = inFront(id);
      if (item?.kind !== 'board' || !BOARD_FILE.test(item.path)) throw new Error('No board by that id in the space in front: tabs_list names them (kind board).');
      return item;
    };
    const show = (itemId: string): void => {
      tabs.setDragging(false);
      state.activateItem(itemId);
      // A page that covers the stage steps aside, as for the user's own press; the keyboard stays where the user has it.
      windows.ofItem(itemId)?.main.send('ui:command', { command: 'show-stage' });
    };
    return {
      state: () => {
        const line = lineNow();
        return mozelState({
          version: app.getVersion(),
          snapshot: state.snapshot(),
          shell: settings.get().shell,
          projects: openProjects().map((project) => ({ ...project, host: hosts.projectOfRoot(project.folder)?.host.name ?? null })),
          caller: { threadId, title: conversationTitle(threadId), host: hostName, project: line?.project ? { name: line.project.title, folder: line.project.root } : line?.root ? { name: path.basename(line.root), folder: line.root } : null },
        });
      },
      tab: (id) => {
        const item = inFront(id);
        return item ? { title: titleOf(item), kind: tabKindOf(item) } : null;
      },
      project: projectNamed,
      ownFolder: () => {
        const line = lineNow();
        return line?.worktreePath ?? line?.root ?? null;
      },
      pageText: async (tab) => {
        const item = state.webItem(tab);
        if (!item?.agent || item.agent.threadId !== threadId || !item.agent.lent) throw new Error('That tab is not lent to you: browser_tabs names the ones that are. The user’s own tabs are never read; ask the user to lend one (the globe beside the conversation’s field).');
        if (userHas(tab)) throw new Error(TAKEN_OVER);
        driving.note(tab, threadId);
        await showStep(threadId, tab, { kind: 'read', rect: null }).catch(() => undefined);
        const contents = tabs.contentsFor(tab);
        if (!contents) throw new Error('That tab’s page is not loaded: open an address in it with browser_navigate first.');
        const text = await readPageText(contents);
        if (text === null) throw new Error('The page did not answer in time: try again, or read it with browser_snapshot.');
        return `${item.title || item.url}\n${item.url}\n\n${text.slice(0, 60_000)}`;
      },
      lent: (tab) => {
        const item = state.webItem(tab);
        return item?.agent?.threadId === threadId && item.agent.lent ? { title: item.customTitle || item.title || item.url, url: item.url } : null;
      },
      lentCount: () => state.webItems().filter((item) => item.agent?.threadId === threadId && item.agent.lent).length,
      // A page the agent asked to work in: lent to it from its first moment, in the conversation's own profile (never
      // the user's), in the conversation's space and folder; beside the conversation in a split where the user is
      // looking at the conversation or said yes to it a moment ago, else behind, the user's view left as it is.
      lentOpen: async (url, beside, asked) => {
        const own = state.findAgentItem(threadId);
        const space = own ? state.spaceOfItem(own.id) : state.getActiveSpace();
        if (!space || space.private) throw new Error(PRIVATE_WORDS);
        const item = state.createWebItem('', { background: true, spaceId: space.id });
        state.setAgentOf(item.id, { threadId, lent: true });
        const folder = own ? state.folderOf(own.id) : null;
        if (folder && !state.folderOf(item.id)) state.addToGroup(item.id, folder);
        // Its page made empty first (a tab made behind has none yet), held, and only then sent to the address: the page's
        // dialogs and file pickers are the agent's from its first moment.
        tabs.navigate(item.id, 'about:blank');
        await agentBrowser.lend(item.id);
        const active = state.getActiveSpace();
        const looking = own !== undefined && active.id === space.id && (active.activeItemId === own.id || (active.layout?.itemIds.includes(own.id) ?? false));
        let where = 'behind, in your conversation’s space (the user’s view was left as it is)';
        if (beside && own && active.id === space.id && (looking || asked)) {
          tabs.setDragging(false);
          if (!looking) state.activateItem(own.id);
          deps.showBeside(own.id, item.id);
          where = 'beside your conversation';
        }
        driving.note(item.id, threadId);
        const read = await agentBrowser.navigate(threadId, item.id, url);
        const words = (typeof read === 'string' ? read : read.text).replace(/^Went to [^\n]*\n/, '');
        return `Opened ${url} in tab ${item.id}, lent to you, ${where}.\n${words}`;
      },
      lentClose: async (tab) => {
        const item = state.webItem(tab);
        if (!item || item.agent?.threadId !== threadId || !item.agent.lent) throw new Error('That tab is not lent to you: browser_tabs names the ones that are.');
        takenOver.delete(tab);
        driving.end(tab);
        await agentBrowser.release(tab);
        const closed = await deps.askToClose(tab);
        return closed && !state.getItem(tab) ? `Closed the lent tab ${tab}.` : `The lent tab ${tab} is still open: its page asked to be kept and the user kept it.`;
      },
      palette: (query) => {
        const space = state.getActiveSpace();
        const answer = paletteAnswer(query, 'new', {
          items: space.itemIds.map((itemId) => state.getItem(itemId)).filter((x): x is NonNullable<typeof x> => x !== undefined),
          activeItemId: state.getActiveItem()?.id ?? null,
          favorites: [...state.listFavorites()],
          bookmarks: [...state.listBookmarks()],
          splits: space.splits.map((split) => ({ id: split.id, name: split.name, titles: split.itemIds.map((id) => state.getItem(id)?.title || 'Tab') })),
          // Never the user's history, its hosts or what was said in conversations: only what the window holds.
          history: () => [],
          searchTemplate: settings.get().searchTemplate,
          suggestions: false,
        });
        const lines = answer.results.flatMap((result): string[] => {
          const action = result.action;
          if (action.kind === 'item') return [`- tab ${action.itemId} · ${result.title}${result.subtitle ? ` · ${result.subtitle}` : ''} (tab_activate)`];
          if (action.kind === 'split') return [`- split ${action.splitId} · ${result.title} (tab_activate one of its tabs)`];
          if (action.kind === 'bookmark') {
            const mark = state.getBookmark(action.bookmarkId);
            return mark ? [`- bookmark · ${result.title} · ${mark.url} (tab_open)`] : [];
          }
          if (action.kind === 'favorite') {
            const favorite = state.getFavorite(action.favoriteId);
            return favorite?.url ? [`- favorite · ${result.title} · ${favorite.url} (tab_open)`] : [];
          }
          if (action.kind === 'command') return [`- command · ${result.title}${result.subtitle ? ` · ${result.subtitle}` : ''} (the user runs it from the palette)`];
          return [];
        });
        return lines.length === 0 ? `Nothing in the window matches “${query}”.` : `What the palette finds for “${query}”:\n${lines.slice(0, 30).join('\n')}`;
      },
      boardRead: async (board) => {
        const item = boardItem(board);
        const read = parseBoard(await readFile(item.path, 'utf8'));
        if (read.problem) throw new Error(`That board’s file cannot be read: ${read.problem}`);
        return `The board “${boardName(item.path)}” (${item.path}):\n\n${boardDigest(read.board)}`;
      },
      openTab: (url, background, beside) => {
        const decision = decideNavigation(url);
        if (decision.action !== 'allow') return Promise.reject(new Error('Mozel does not open that address in a tab.'));
        const anchor = state.getActiveItem();
        const project = state.landingProject();
        const item = state.createWebItem('', { background: background && !beside });
        state.landByMode(item.id, project);
        tabs.navigate(item.id, url);
        if (beside && anchor && anchor.id !== item.id) deps.showBeside(anchor.id, item.id);
        return Promise.resolve(`Opened ${url} in tab ${item.id}${beside ? ', beside the tab in front' : background ? ', behind the tab in front' : ''}.`);
      },
      activate: (tab) => {
        show(tab);
        return Promise.resolve(`Tab ${tab} is in front.`);
      },
      close: async (tab) => {
        const closed = await deps.askToClose(tab);
        return closed && !state.getItem(tab) ? `Closed tab ${tab}.` : `Tab ${tab} is still open: the user kept it.`;
      },
      split: (ids, layout) => {
        tabs.setDragging(false);
        if (layout === 'single') {
          show(ids[0]!);
          state.setLayout('single');
          return Promise.resolve(`Tab ${ids[0]} is shown alone.`);
        }
        if (!state.setLayout(layout, ids)) return Promise.reject(new Error('Those tabs cannot stand side by side in the space in front.'));
        show(ids[0]!);
        return Promise.resolve(`Side by side (${layout}): ${ids.join(', ')}.`);
      },
      sidebar: (side, shown) => {
        const chrome = cur();
        if (!chrome) return Promise.reject(new Error('Mozel has no window open.'));
        // The chrome page knows where its sidebars stand (a peek, a glide under way): it moves one only when it is not so.
        chrome.main.send('ui:command', { command: side === 'left' ? (shown ? 'show-sidebar' : 'hide-sidebar') : shown ? 'show-projects' : 'hide-projects' });
        return Promise.resolve(`The ${side} sidebar is ${shown ? 'shown' : 'hidden'}.`);
      },
      boardOpen: async (board) => {
        if (board === null) {
          const itemId = await deps.createBoard();
          show(itemId);
          return `Made a new board: tab ${itemId}.`;
        }
        show(boardItem(board).id);
        return `The board ${board} is in front.`;
      },
      boardEdit: async (board, opsJson) => {
        const item = boardItem(board);
        const read = parseBoard(await readFile(item.path, 'utf8'));
        if (read.problem) throw new Error(`That board’s file cannot be read: ${read.problem}`);
        // The board's own reader of operations (shared/board-ai.ts): what does not hold is left out and said.
        const parsed = parseBoardOps(`\`\`\`${BOARD_OPS_LANG}\n${opsJson}\n\`\`\``);
        if (!parsed || parsed.ops.length === 0) throw new Error(`None of the operations could be read${parsed && parsed.problems.length > 0 ? `: ${parsed.problems.slice(0, 3).join('; ')}` : ''}.`);
        let next = 0;
        const taken = new Set(read.board.items.map((one) => one.id));
        const newId = (): string => {
          let id = `a${(next += 1)}`;
          while (taken.has(id)) id = `a${(next += 1)}`;
          taken.add(id);
          return id;
        };
        const applied = applyBoardOps(read.board, parsed.ops, newId);
        if (applied.applied === 0) throw new Error(`Nothing could be drawn${applied.problems.length > 0 ? `: ${applied.problems.slice(0, 3).join('; ')}` : ''}.`);
        // Written as another program writes the file: the open board takes it as one step of its history (Undo brings it back).
        await writeFile(item.path, serializeBoard(applied.board), 'utf8');
        await writeFile(companionOf(item.path), boardCompanion(applied.board, boardName(item.path))).catch(() => undefined);
        send('board:changed', { itemId: item.id });
        const problems = [...parsed.problems, ...applied.problems];
        return `${drewWords(parsed.ops, applied.applied)}.${problems.length > 0 ? ` Left out: ${problems.slice(0, 5).join('; ')}.` : ''}`;
      },
      projectOpen: (folder, page) => {
        const group = state.getActiveSpace().groups.find((one) => one.root === folder) ?? state.listSpaces().filter((space) => !space.private).flatMap((space) => space.groups).find((one) => one.root === folder);
        if (!group) return Promise.reject(new Error('That project has no folder in Mozel’s spaces now.'));
        const opened = state.openProjectPage(group.id, page, null, state.getActiveSpace().id);
        if (!opened) return Promise.reject(new Error('That page could not be opened.'));
        show(opened.id);
        return Promise.resolve(`Opened ${PROJECT_PAGE_TITLE[page]} of ${group.name}: tab ${opened.id}.`);
      },
      terminalRun: async (command, folder) => {
        const into = state.getActiveSpace().groups.find((one) => one.root === folder);
        const item = deps.createTerminal('shell', { cwd: folder, title: command.slice(0, 40) });
        state.landByMode(item.id, into ?? state.landingProject());
        show(item.id);
        // Typed once the shell waits at its prompt: zsh and bash 5 turn bracketed paste on when their line editor is ready;
        // any other shell, once it has printed something and been quiet for half a second; 20 s at most. As a reply is:
        // the words, then Enter.
        const atPrompt = (): boolean => {
          if (pty.takesPastes(item.sessionId)) return true;
          const info = pty.get(item.sessionId);
          return info !== undefined && pty.scrollback(item.sessionId) !== '' && Date.now() - info.lastOutputAt > 500;
        };
        for (let waited = 0; waited < 20_000 && !atPrompt(); waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
        pty.reply(item.sessionId, command);
        return `Opened terminal ${item.id} in ${folder} and ran: ${command}\nThe terminal is the user’s; its output is there for them to see.`;
      },
      ask: async (question) => {
        const id = `mozel-change-${randomUUID()}`;
        // Nobody answered in five minutes: the card goes and the call ends.
        const timer = setTimeout(() => asker.cancel(id), 5 * 60_000);
        try {
          const answer = await asker.ask(question, { at: 'window' }, { id });
          return answer?.action === 'allow' ? 'once' : answer?.action === 'conversation' ? 'conversation' : answer?.action === 'no' ? 'no' : 'late';
        } finally {
          clearTimeout(timer);
        }
      },
      // Mozel keeps no log of an agent's changes.
      log: () => undefined,
    };
  };
  const door: Door = new Door({
    file: path.join(userData, 'door.json'),
    askedTask: async (threadId, prompt, agent, model, project, independent) => {
      const made = await childTask(threadId, prompt, agent, true, model ?? null, project ?? null, independent === true);
      const lead = made.stackedOn ? tasks.get(made.stackedOn) : undefined;
      const pending = lead ? await uncommittedFiles(lead.folder) : [];
      return { title: made.title, taskId: made.id, start: made.branch ? childStartWords({ leadBranch: lead?.branch ?? null, base: made.base }, pending) : '' };
    },
    runWorkflow: (threadId, title, phases) => {
      const plan = workflowPlanFrom(title, phases);
      if (typeof plan === 'string') return Promise.reject(new Error(plan));
      // Every profile it names is one the user offered, or it is refused now, before the user is asked.
      const unknown = plan.phases.flatMap((phase) => phase.tasks).find((task) => task.agent !== null && !offeredProfiles().some((candidate) => candidate.name.toLowerCase() === task.agent!.toLowerCase()));
      if (unknown) return Promise.reject(new Error(`No profile called “${unknown.agent}” is offered: the start_task tool names the ones there are.`));
      const run = workflows.ask(threadId, plan);
      const count = plan.phases.reduce((sum, phase) => sum + phase.tasks.length, 0);
      return Promise.resolve(
        `Mozel asks the user to run “${run.title}” (${plan.phases.length} ${plan.phases.length === 1 ? 'phase' : 'phases'}, ${count} ${count === 1 ? 'task' : 'tasks'}). Each task asks the user before it changes anything. When it ends, or the user says no or stops it, Mozel tells you here what each task said.`,
      );
    },
    taskOf: (threadId) => tasks.ofThread(threadId)?.id ?? null,
    // Read from the task itself, so that it holds after a restart (the door's own list is kept in memory only).
    isChild: (threadId) => {
      const own = tasks.ofThread(threadId);
      return own !== undefined && parentOf(own) !== null;
    },
    team: teamTools,
    terminal: terminalTools,
    // A workflow's task whose phase asks for a result of a shape is given the tool that takes it, while it is at work.
    result: (threadId) => {
      const taskId = tasks.ofThread(threadId)?.id ?? null;
      const shape = taskId ? workflows.shapeOf(taskId) : null;
      if (!taskId || !shape) return undefined;
      return {
        shape,
        give: (value) => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(value);
          } catch {
            return Promise.resolve('The result is not JSON: give its "value" again.');
          }
          return Promise.resolve(workflows.give(taskId, parsed));
        },
      };
    },
    askSecret: (threadId, name, why) => secretAsks.ask(threadId, name, why),
    t3Caller,
    orcaCaller,
    browser: (threadId) => drivenBy(threadId, {
      tabs: () => agentBrowser.tabs(threadId),
      snapshot: (tab, options) => agentBrowser.snapshot(threadId, tab, options),
      click: (tab, ref) => agentBrowser.click(threadId, tab, ref),
      fill: (tab, fields) => agentBrowser.fill(threadId, tab, fields),
      hover: (tab, ref) => agentBrowser.hover(threadId, tab, ref),
      type: (tab, text) => agentBrowser.type(threadId, tab, text),
      press: (tab, key) => agentBrowser.press(threadId, tab, key),
      navigate: (tab, url) => agentBrowser.navigate(threadId, tab, url),
      back: (tab) => agentBrowser.back(threadId, tab),
      screenshot: (tab) => agentBrowser.screenshot(threadId, tab),
      wait: (tab, text) => agentBrowser.wait(threadId, tab, text),
      dialog: (tab, answer) => agentBrowser.dialog(threadId, tab, answer),
      resize: (tab, width, height) => agentBrowser.resize(threadId, tab, width, height),
      console: (tab, level) => agentBrowser.console(threadId, tab, level),
      network: (tab, filter) => agentBrowser.network(threadId, tab, filter),
      scroll: (tab, direction, pages) => agentBrowser.scroll(threadId, tab, direction, pages),
      // Code run in a page can change it, as the user's own would: asked first, with the code, each time.
      evaluate: async (tab, expression) => {
        const page = state.webItem(tab)?.url ?? '';
        const host = (() => {
          try {
            return new URL(page).host || page;
          } catch {
            return page;
          }
        })();
        const allowed = await agents.askUser(threadId, { kind: 'permission', entry: null, tool: 'other', name: 'JavaScript', title: `Run JavaScript on ${host}`, detail: expression, diff: '' });
        if (!allowed) return 'The user did not allow it: nothing was run.';
        return agentBrowser.evaluate(threadId, tab, expression);
      },
      // A file given to a page leaves the machine: only the conversation's own (main/uploads.ts), and the user is asked.
      upload: async (tab, asked, ref) => {
        const thread = agents.thread(threadId);
        if (!thread) throw new Error('Unknown conversation');
        const files = await uploadable(asked, [thread.cwd, agents.filesDir(threadId)], thread.cwd);
        const page = state.webItem(tab)?.url ?? '';
        const host = (() => {
          try {
            return new URL(page).host || page;
          } catch {
            return page;
          }
        })();
        const size = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
        const names = files.map((file) => path.basename(file.path));
        const allowed = await agents.askUser(threadId, {
          kind: 'permission',
          entry: null,
          tool: 'other',
          name: 'Upload',
          title: `${names.length === 1 ? names[0] : `${names.length} files`} to ${host}`,
          detail: [...files.map((file) => `${file.path} (${size(file.bytes)})`), `to ${page}`].join('\n'),
          diff: '',
        });
        if (!allowed) return 'The user did not allow the upload: nothing was given to the page.';
        return agentBrowser.upload(threadId, tab, files.map((file) => file.path), ref);
      },
    }),
    closing: () => secretAsks.closeAll('Mozel’s door was closed before the user answered. Ask again once it is open.'),
    profiles: () => offeredProfiles().map((preset) => ({ name: preset.name, use: preset.use ?? '' })),
    listTasks: (threadId) => {
      const own = tasks.ofThread(threadId);
      const root = own?.root ?? agents.thread(threadId)?.cwd ?? '';
      const lines = tasks
        .list()
        .filter((task) => task.root === root)
        .map((task) => `- ${task.id} · ${task.title}${task.id === own?.id ? ' (this one)' : task.askedBy === threadId ? ' (you started it)' : ''}: ${standsOf(task)}`);
      return Promise.resolve(lines.length > 0 ? lines.join('\n') : 'This project has no tasks in Mozel.');
    },
    // Another conversation, read on demand (T3 Code's thread reference): only one the user referred to in this one.
    readConversation: (threadId, conversationId) => {
      const asker = agents.thread(threadId);
      if (!asker || !referredConversations(asker).has(conversationId)) return Promise.reject(new Error('The user has not referred to that conversation here: only one whose address (mozel://conversation/<id>) stands in a message of theirs can be read.'));
      const other = agents.thread(conversationId);
      if (!other) return Promise.reject(new Error('That conversation is gone.'));
      return Promise.resolve(conversationTranscript(other));
    },
    readTask: (threadId, taskId) => {
      const own = tasks.ofThread(threadId);
      const root = own?.root ?? agents.thread(threadId)?.cwd ?? '';
      const task = tasks.get(taskId);
      if (!task || task.root !== root || task.archivedAt !== null) return Promise.reject(new Error('No such task in this project: list_tasks names them.'));
      return Promise.resolve(readOfTask(task));
    },
    messageTask: async (threadId, taskId, text) => {
      const task = tasks.get(taskId);
      // Only a task this conversation's agent started: what it says to others is the user's to say.
      if (!task || task.askedBy !== threadId || task.archivedAt !== null) throw new Error('Only a task you started can be spoken to: start_task names its id.');
      const thread = task.threadId ? agents.thread(task.threadId) : undefined;
      if (!thread) throw new Error('That task runs in a terminal: nothing can be said to it from here.');
      if (thread.settled !== null) throw new Error('That task is settled: the user brings it back before anything more is said in it.');
      await agents.send(thread.id, { text: parentMessage(agents.thread(threadId)?.title ?? 'another conversation', text), origin: 'parent', from: threadId });
      teamLog.add({ lead: leadOf(threadId), from: threadId, to: [thread.id], kind: 'tell', text });
      return `Said in “${task.title}”. It reports to you here when it ends its turn.`;
    },
    stopTask: (threadId, taskId) => {
      const task = tasks.get(taskId);
      // Only a task this conversation's agent started, as for speaking to one; the task stays, its turn ends.
      if (!task || task.askedBy !== threadId || task.archivedAt !== null) return Promise.reject(new Error('Only a task you started can be stopped: start_task names its id.'));
      const thread = task.threadId ? agents.thread(task.threadId) : undefined;
      if (!thread) return Promise.reject(new Error('That task runs in a terminal: it is not stopped from here.'));
      if (thread.status !== 'working' && thread.status !== 'waiting') return Promise.resolve(`“${task.title}” was not at work: nothing to stop.`);
      agents.interrupt(thread.id);
      return Promise.resolve(`Stopped “${task.title}” where it was. The task stays with what it did; the user may go on with it.`);
    },
    // A wake-up the agent sets for itself: its words held above the field until that time, then sent as its own (the
    // user sees it waiting and may take it away). Three at most in one conversation.
    wakeMe: async (threadId, minutes, words) => {
      const thread = agents.thread(threadId);
      if (!thread) throw new Error('Unknown conversation');
      const held = thread.queue.filter((queued) => queued.after !== undefined && queued.text.startsWith(WAKE_HEAD)).length;
      if (held >= 3) throw new Error('Three wake-ups wait already: let one come first.');
      const at = Date.now() + minutes * 60_000;
      await agents.send(threadId, { text: `${WAKE_HEAD} ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}): ${words}`, after: at });
      return `You will be woken at ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}), while Mozel is open, with your words. The user sees it waiting and may take it away.`;
    },
    changed: (view) => send('door:update', view),
  });

  return { mozelOpsFor, door };
}
