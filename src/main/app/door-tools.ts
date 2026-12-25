// The door (main/door.ts) and Mozel's tools behind it: what the window tools of a host's conversation read and do
// (shared/mozel-mcp.ts), and the door with everything it answers. Bootstrap loads it and opens or closes it.

import path from 'node:path';
import { app } from 'electron';
import { type Item, type BoardItem, PROJECT_PAGE_TITLE, type EventChannel, type EventPayloads, type TerminalItem } from '../../shared/ipc.ts';
import { readText as readPageText } from '../page-chat.ts';
import { boardName } from '../board-chat.ts';
import { Door } from '../door.ts';
import type { Driving } from '../driving.ts';
import type { T3Caller } from '../../shared/t3-door.ts';
import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { paletteAnswer } from '../palette.ts';
import { decideNavigation } from '../policy.ts';
import type { AgentBrowser, CursorStep } from '../agent-browser.ts';
import type { PtyManager } from '../pty.ts';
import { BOARD_FILE, parseBoard, serializeBoard } from '../../shared/board.ts';
import { boardDigest, parseBoardOps, BOARD_OPS_LANG, applyBoardOps, companionOf, boardCompanion, drewWords } from '../../shared/board-ai.ts';
import { type MozelOps, mozelState, tabKindOf, PRIVATE_WORDS, watchTurn } from '../../shared/mozel-mcp.ts';
import { TAKEN_MEANWHILE, TAKEN_OVER } from '../../shared/agent-cursor.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { WindowSet, ChromeWindow } from '../window-set.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import type { WindowParts } from './types.ts';
import type { AppAsker } from './window-making.ts';

/** What the door needs from bootstrap. */
interface DoorDeps {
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
  readonly atWork: (threadId: string) => boolean | null;
  readonly driving: Driving;
  readonly takenOver: Set<string>;
  readonly userHas: (itemId: string) => boolean;
  readonly showStep: (threadId: string, tab: string, step: CursorStep) => Promise<void>;
  readonly t3Caller: (raw: string | null, over: AbortSignal) => T3Caller;
  readonly orcaCaller: (raw: string, over: AbortSignal) => T3Caller;
  readonly tabs: TabManager;
  readonly pty: PtyManager;
  readonly openProjects: () => Array<{ name: string; folder: string }>;
  readonly createTerminal: (presetId: string, options?: { cwd?: string | undefined; title?: string | undefined; command?: string | undefined; env?: Record<string, string>; background?: boolean }) => TerminalItem;
  readonly showBeside: (anchorId: string, newId: string) => void;
  readonly askToClose: (itemId: string) => Promise<boolean>;
  readonly createBoard: () => Promise<string>;
  readonly keepBoards: () => Promise<number>;
}

/**
 * Makes the door with Mozel's tools for agents.
 */
export function createDoor(deps: DoorDeps) {
  const {
    userData, settings, state, windows, cur, send, hosts, asker, agentBrowser, conversationTitle, atWork, driving, takenOver, userHas, showStep,     t3Caller, orcaCaller, tabs, pty, openProjects,
  } = deps;
  // What the window tools of one conversation of a host's read and do. Every change was asked of the user first
  // (shared/mozel-mcp.ts `windowSet`); here it is done as the user's own press would do it, in the window in use.
  const mozelOpsFor = (threadId: string, hostName: string, over: AbortSignal): MozelOps => {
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
        const text = await readPageText(await agentBrowser.driven(threadId, tab));
        if (userHas(tab)) throw new Error(TAKEN_MEANWHILE);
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
        // Taken over while its first page loads (a site that opens with its sign-in): the agent still hears which tab it is.
        const read = await agentBrowser.navigate(threadId, item.id, url).catch((error: unknown) => {
          if (!userHas(item.id)) throw error;
          return TAKEN_MEANWHILE;
        });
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
        // What the user did on it a moment ago, or is still writing, first: the page would let it go for the drawing.
        await deps.keepBoards();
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
        if (over.aborted) return 'late';
        const id = `mozel-change-${randomUUID()}`;
        const withdraw = (): void => asker.cancel(id);
        // Nobody answered in five minutes: the card goes and the call ends. It goes with whoever asked, too: a yes would do
        // it for nobody, and the conversation's next change would not be asked while the card stands.
        const timer = setTimeout(withdraw, 5 * 60_000);
        over.addEventListener('abort', withdraw, { once: true });
        const unwatch = watchTurn(() => atWork(threadId), withdraw);
        try {
          const answer = await asker.ask(question, { at: 'window' }, { id });
          return answer?.action === 'allow' ? 'once' : answer?.action === 'conversation' ? 'conversation' : answer?.action === 'no' ? 'no' : 'late';
        } finally {
          clearTimeout(timer);
          unwatch();
          over.removeEventListener('abort', withdraw);
        }
      },
      // Mozel keeps no log of an agent's changes.
      log: () => undefined,
    };
  };
  const door: Door = new Door({
    file: path.join(userData, 'door.json'),
    t3Caller,
    orcaCaller,
    changed: (view) => send('door:update', view),
  });

  return { mozelOpsFor, door };
}
