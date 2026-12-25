// What a tab sends to a conversation: which conversation takes it, a page's words, address, picture or element, the
// page's marks (main/page-marks.ts), and the send picker that offers the conversations (main/send-picker.ts).

import { app } from 'electron';
import type { AgentItem, PickerAction, SchemeChoice, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { displayHost } from '../../shared/url.ts';
import { plainAddress, readElement, PAGE_ELEMENT_WORLD, elementScript, elementClip, elementWords } from '../../shared/page-element.ts';
import { type PickerTarget, type PickerOffer, sentToMany, sentWords, frontOf, pickerGroups, pickerActions, firstAction, pickerPlace, pickerHeight } from '../page-agent.ts';
import { SendPicker } from '../send-picker.ts';
import type { ProjectMark } from '../../shared/project-icons.ts';
import { PageMarks } from '../page-marks.ts';
import { boardName, type BoardChats } from '../board-chat.ts';
import { canChatAbout } from '../../shared/page-chat.ts';
import type { TaskManager } from '../tasks.ts';
import { taskStatus, figureOf, beadOfStatus, parentOf, type Task } from '../../shared/tasks.ts';
import type { KeptThreads } from '../agent/kept-threads.ts';
import { summaryOf, type AgentThread, type ThreadSummary } from '../../shared/agent.ts';
import { decideNavigation } from '../policy.ts';
import { boardHandoff } from '../../shared/board-ai.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { ToConversation } from './conversation-stage.ts';
import type { TabManager } from '../tabs.ts';
import { schemeArgument } from '../window.ts';
import type { WindowSet } from '../window-set.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import { type ContextClip, clip as newClip, pageLabel, wordCount } from '../../shared/context-clip.ts';
import type { MozelAi } from '../mozel-ai.ts';
import type { WindowParts } from './types.ts';

/** How much of a page's selection goes into a conversation's field as a quote: enough for a long passage, not a whole book. */
const QUOTE_MAX = 20_000;

/** What sending needs from bootstrap. */
interface SendToAgentDeps {
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly chromeSes: Electron.Session;
  readonly preloadPath: string;
  readonly schemeChoice: () => SchemeChoice;
  readonly windows: WindowSet<WindowParts>;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly toConversation: ToConversation;
  readonly hosts: AgentHostRegistry;
  readonly mozelAi: MozelAi;
  readonly hostThread: (threadId: string) => AgentThread | undefined;
  readonly hostSummary: (threadId: string) => ThreadSummary | undefined;
  readonly markOfRoot: (root: string) => ProjectMark;
  readonly tabs: TabManager;
  readonly boardChats: BoardChats | null;
  readonly t3Tasks: () => Task[];
  readonly agents: KeptThreads;
  readonly tasks: TaskManager;
  readonly showBeside: (anchorId: string, newId: string) => void;
  readonly nameOfProject: (root: string) => string;
  readonly projectRootOfThread: (threadId: string) => string | null;
  readonly keepTrays: (root?: string) => number;
  readonly openPageChat: (itemId: string, keys: boolean) => Promise<void>;
}

/**
 * The targets, the sending, the page's marks and the send picker.
 */
export function createSendToAgent(deps: SendToAgentDeps) {
  const { settings, state, chromeSes, preloadPath, schemeChoice, windows, send, hosts, mozelAi, hostThread, hostSummary, markOfRoot } = deps;
  /**
   * The conversation that takes what another tab sends it (a page's words, a terminal's lines): the one
   * that stands beside that tab in its split, else the one last in use in the tab's space; null when the
   * space has none.
   */
  const agentTarget = (itemId: string): { threadId: string; title: string } | null => agentTargets(itemId)[0] ?? null;
  /** Every conversation of the tab's space, the one `agentTarget` names first, then the others by when they were last in use. */
  const agentTargets = (itemId: string): Array<{ threadId: string; title: string }> => {
    const space = state.spaceOfItem(itemId) ?? state.getActiveSpace();
    const beside = space.splits.find((split) => split.itemIds.includes(itemId))?.itemIds ?? [];
    const all = space.itemIds.map((id) => state.getItem(id)).filter((item): item is AgentItem => item?.kind === 'agent' && conversationHere(item.threadId));
    const usedAt = (threadId: string): number => deps.agents.thread(threadId)?.updatedAt ?? hostThread(threadId)?.updatedAt ?? hostSummary(threadId)?.updatedAt ?? 0;
    const byUse = [...all].sort((a, b) => usedAt(b.threadId) - usedAt(a.threadId));
    const pick = all.find((item) => beside.includes(item.id)) ?? byUse[0];
    return pick ? [pick, ...byUse.filter((item) => item !== pick)].map((item) => ({ threadId: item.threadId, title: item.title })) : [];
  };

  /** An address as a page beside a tab (a link beside its page, what a conversation serves beside the conversation). */
  const openBeside = (itemId: string, url: string): void => {
    if (decideNavigation(url).action !== 'allow') return;
    // In the tab's own space. Where that is not the open one (the tab stands in a window of its own), as a tab there.
    const space = state.spaceOfItem(itemId);
    const here = !space || space.id === state.getActiveSpace().id;
    const item = state.createWebItem('', { background: here, ...(space ? { spaceId: space.id } : {}) });
    deps.tabs.navigate(item.id, url);
    if (here) deps.showBeside(itemId, item.id);
  };

  /**
   * A page in words for an agent: its name and its address, one line each and no more than a field should hold.
   * The page's own words are data it chose. The address is told without what signs someone in, unless it is
   * the address itself that is sent.
   */
  const pageFrom = (itemId: string, whole = false): string | null => {
    const page = state.getItem(itemId);
    if (page?.kind !== 'web') return null;
    const line = (value: string, max: number): string => {
      const flat = value.replace(/\s+/g, ' ').trim();
      return flat.length > max ? `${flat.slice(0, max)}…` : flat;
    };
    const address = state.addressOutside(page.url);
    return `${line(page.title, 200) || displayHost(page.url)} (${line(whole ? address : plainAddress(address), 2000)})`;
  };
  const pageJpeg = (image: Electron.NativeImage): string => (image.getSize().width > 1600 ? image.resize({ width: 1600, quality: 'good' }) : image).toJPEG(85).toString('base64');

  /**
   * What of a page goes to a conversation (the page's context menu, the Agent menu of its bar): the words that are
   * selected (`quote`), where the page is (`address`), how it looks (`picture`), or the element at a point (`element`,
   * "x,y"). Beside the conversation's field as one chip that says what and from where (never as raw text in the field),
   * and a picture beside it; the conversation is not brought to the front.
   * `toast`: what the toast says once it is there (the send picker's "Sent to …"), instead of the usual words.
   */
  const sendToAgent = (threadId: string, itemId: string, what: 'quote' | 'address' | 'picture' | 'element', text: string, toast?: string): boolean => {
    const contents = deps.tabs.contentsFor(itemId);
    const from = pageFrom(itemId, what === 'address');
    if (!contents || from === null || !conversationHere(threadId)) return false;
    const jpeg = pageJpeg;
    const web = state.getItem(itemId);
    const host = web?.kind === 'web' ? displayHost(web.url) : '';
    const title = web?.kind === 'web' ? web.title : '';
    const put = (one: ContextClip): void => deps.toConversation.clip(threadId, one, toast);
    if (what === 'element') {
      // The element the pointer was on when the menu opened: how to find it, its markup, and a picture of it.
      // The page is asked in a world of its own, and its answer is data, cut to a size (shared/page-element.ts).
      const [x = NaN, y = NaN] = text.split(',').map(Number);
      const zoom = contents.getZoomFactor() || 1;
      void (async () => {
        const element = readElement(await contents.executeJavaScriptInIsolatedWorld(PAGE_ELEMENT_WORLD, [{ code: elementScript(x / zoom, y / zoom) }]));
        if (!element) return send('toast', { message: 'There is no element to send there' });
        const clip = elementClip(element, zoom);
        if (clip) {
          const image = await contents.capturePage(clip);
          if (!image.isEmpty()) deps.toConversation.attach(threadId, 'image/jpeg', jpeg(image));
        }
        put(newClip('element', `Element · ${element.tag}${element.text ? ` “${element.text.slice(0, 40)}”` : ''} · ${host}`, elementWords(element, from)));
      })().catch((err: unknown) => send('toast', { message: `The element could not be read: ${err instanceof Error ? err.message : String(err)}` }));
      return true;
    }
    if (what === 'picture') {
      void contents
        .capturePage()
        .then((image) => {
          deps.toConversation.attach(threadId, 'image/jpeg', jpeg(image));
          put(newClip('picture', pageLabel('Picture', host, title), `A picture of ${from}.`));
        })
        .catch((err: unknown) => send('toast', { message: `The page could not be photographed: ${err instanceof Error ? err.message : String(err)}` }));
      return true;
    }
    const quote = (text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX)}…` : text)
      .split('\n')
      .map((part) => `> ${part}`)
      .join('\n');
    if (what === 'quote') {
      const count = wordCount(text);
      put(newClip('selection', `Selection · ${count.toLocaleString('en-US')} ${count === 1 ? 'word' : 'words'} · ${host}`, `${quote}\n\nFrom ${from}.`));
    } else put(newClip('page', pageLabel('Page', host, title), from));
    return true;
  };

  // Marks on a page: a pointer that stays on a page for a conversation (main/page-marks.ts). Each press marks
  // an element with a number; the marks stand beside the conversation's field and go with its next message.
  const pageMarks = new PageMarks({
    contentsFor: (itemId) => deps.tabs.contentsFor(itemId),
    from: (itemId) => pageFrom(itemId),
    picture: async (contents) => {
      const image = await contents.capturePage();
      return image.isEmpty() ? null : pageJpeg(image);
    },
    marked: ({ threadId, ...mark }) => deps.toConversation.mark(threadId, mark),
    unmarked: (threadId, n) => deps.toConversation.unmark(threadId, n),
    changed: (view) => send('marks:update', view),
    report: (message) => send('toast', { message }),
  });

  // The send picker (main/send-picker.ts, main/page-agent.ts): which conversation of which project gets what of a page,
  // drawn by Mozel above the page.
  /** The conversation the user sent to last from a picker: it comes first the next time, unless one stands beside the page. */
  let pickerLastSent: string | null = null;
  let pickerSeq = 0;
  /** The marks each chrome window's agents wear (`agent:tones`), by the window's web contents: what the picker draws. */
  const chromeTones = new Map<number, Map<string, number>>();
  /** The conversations each window's right sidebar lists as rows of their own, by its page (`picker:rows`). */
  const rightRows = new Map<number, Set<string>>();
  const onRight = (threadId: string): boolean => {
    if (rightRows.size === 0) return true;
    for (const rows of rightRows.values()) if (rows.has(threadId)) return true;
    return false;
  };
  /** The conversations of a page's space as the picker shows them: figure, title, program, mark and project folder. */
  const pickerTargets = (itemId: string): PickerTarget[] => {
    const space = state.spaceOfItem(itemId) ?? state.getActiveSpace();
    // The marks of the window that shows the page: its chrome gave them out.
    const shownIn = deps.tabs.windowOf(itemId);
    const tones = shownIn && !shownIn.isDestroyed() ? chromeTones.get(shownIn.webContents.id) : undefined;
    // Every task the sidebar colours by, the hosts' threads among them (as `tasks:update` lists them): the picker's figure of a
    // conversation is the sidebar's, in its team's colour.
    const all = [...deps.tasks.list(), ...deps.t3Tasks()];
    const presets = settings.presets();
    return space.itemIds.flatMap((id): PickerTarget[] => {
      const item = state.getItem(id);
      if (item?.kind !== 'agent' || !conversationHere(item.threadId)) return [];
      // Only the conversations the right sidebar lists as rows of their own: no quick chat (a tab on the left), no
      // sub-agent (under its lead).
      if (item.quick === true) return [];
      if (!onRight(item.threadId)) return [];
      // A thread of T3 Code's is one of them: its whole thread where it is followed, else T3's line.
      const thread = deps.agents.thread(item.threadId) ?? hostThread(item.threadId);
      const line = thread ? summaryOf(thread) : (hostSummary(item.threadId) ?? null);
      const task = deps.tasks.ofThread(item.threadId) ?? all.find((one) => one.threadId === item.threadId);
      // Its folder: its own, or its split's (a split stands in a folder as a whole).
      const split = space.splits.find((one) => one.itemIds.includes(item.id));
      const groupId = space.groupOf[item.id] ?? (split ? space.groupOf[split.id] : undefined);
      const folder = space.groups.find((group) => group.id === groupId && group.root !== null);
      const status = taskStatus(task ?? { phase: 'ready', error: null, outcome: null, repository: false }, null, null, false, line);
      return [
        {
          threadId: item.threadId,
          title: item.title,
          program: presets.find((preset) => preset.id === (thread?.presetId ?? item.presetId))?.name ?? (hosts.of(item.threadId)?.name ?? ''),
          figure: task ? figureOf(task, all) : null,
          bead: beadOfStatus(status.kind),
          tone: tones?.get(item.threadId) ?? null,
          project: folder ? { id: folder.id, name: folder.name, icon: folder.root ? markOfRoot(folder.root) : null } : null,
          parent: task ? parentOf(task) : null,
          usedAt: thread?.updatedAt ?? line?.updatedAt ?? 0,
        },
      ];
    }).filter((target) => target.parent === null);
  };
  /** A conversation the window can send to: Mozel's own, or a thread of T3 Code's while the link holds it. */
  const conversationHere = (threadId: string): boolean => deps.agents.has(threadId) || hosts.owner(threadId) !== null;
  /**
   * A board's three readings (shared/board-ai.ts) into a conversation's field, as the picker's act for a board: the
   * conversation is not brought to the front, and nothing is sent until the user does.
   */
  const sendBoardToAgent = async (threadId: string, itemId: string, toast: string): Promise<boolean> => {
    const read = await deps.boardChats?.boardOf(itemId);
    if (!read || !conversationHere(threadId)) {
      send('toast', { message: 'The board could not be read' });
      return false;
    }
    deps.toConversation.clip(threadId, newClip('board', `Board · ${read.name}`, boardHandoff(read.name, read.board)), toast);
    return true;
  };
  /**
   * What was sent goes with its conversation: the tab wears the conversation's mark and moves into its project's tray
   * on the left, under Browser or Board (`state.sendIntoTray` says when it stays).
   */
  const placeSentFirst = (itemId: string, threadId: string, title: string): void => {
    const root = deps.projectRootOfThread(threadId);
    if (state.sendIntoTray(itemId, { threadId, title, at: Date.now() }, root === null ? null : { root, name: deps.nameOfProject(root) }) && root !== null) deps.keepTrays(root);
  };
  /**
   * A press on a conversation of the picker: what was chosen goes there (or the pointer is put on the page for it).
   * Several chosen at once: the same thing to each, one toast for them all; the page goes with the first (its tray).
   */
  const pickerAct = (offer: PickerOffer, threadIds: readonly string[], action: PickerAction): void => {
    const many = threadIds.filter((one) => conversationHere(one));
    if (!state.getItem(offer.itemId) || many.length === 0) return;
    for (const [index, threadId] of many.entries()) pickerActOne(offer, threadId, action, many.length > 1 ? sentToMany(many.length) : null, index === 0);
  };
  const pickerActOne = (offer: PickerOffer, threadId: string, action: PickerAction, toast: string | null, first: boolean): void => {
    const name = offer.names[threadId] ?? { title: '', project: null };
    if (first) pickerLastSent = threadId;
    if (action === 'point') return pageMarks.toggle(offer.itemId, { threadId, title: name.title });
    const said = toast ?? sentWords(name.title, name.project);
    const placeSent = (itemId: string, to: string, title: string): void => {
      if (first) placeSentFirst(itemId, to, title);
    };
    if (action === 'board') {
      void sendBoardToAgent(threadId, offer.itemId, said).then((went) => {
        if (went) placeSent(offer.itemId, threadId, name.title);
      });
      return;
    }
    const went =
      action === 'address'
        ? sendToAgent(threadId, offer.itemId, 'address', '', said)
        : action === 'picture'
          ? sendToAgent(threadId, offer.itemId, 'picture', '', said)
          : action === 'selection'
            ? sendToAgent(threadId, offer.itemId, 'quote', offer.selection, said)
            : offer.element
              ? sendToAgent(threadId, offer.itemId, 'element', `${offer.element.x},${offer.element.y}`, said)
              : false;
    if (went) placeSent(offer.itemId, threadId, name.title);
  };
  const sendPicker = new SendPicker({
    chromeSession: chromeSes,
    preloadPath,
    bootArguments: () => [schemeArgument(schemeChoice())],
    onMade: (id) => windows.trust(id),
    onGone: (id) => windows.disclaim(id),
    act: pickerAct,
    // The New Task card, with the page's name and address in its field.
    start: (offer) => {
      // A board: the card with the board's name and its three readings; the project is chosen there.
      if (state.getItem(offer.itemId)?.kind === 'board') {
        void deps.boardChats?.boardOf(offer.itemId).then((read) => {
          if (read) send('page:converse', { text: '', clip: newClip('board', `Board · ${read.name}`, boardHandoff(read.name, read.board)) });
        });
        return;
      }
      const words = pageFrom(offer.itemId, true);
      const web = state.getItem(offer.itemId);
      if (words !== null && web?.kind === 'web') send('page:converse', { text: '', clip: newClip('page', pageLabel('Page', displayHost(web.url), web.title), words) });
    },
    // Ask About This Page: the page's own conversation, in a panel beside it.
    chat: (offer, keys) => void deps.openPageChat(offer.itemId, keys),
    barState: (itemId, back) => send('picker:state', { itemId, back }),
  });
  app.on('before-quit', () => sendPicker.destroy());
  /**
   * Opens the picker for a page: `at` in the window's points (under the bar's button, its right edge at the button's;
   * or at the pointer), from the bar or from the page's own menu, by a key or not, with the act asked for chosen.
   */
  const openPicker = (itemId: string, at: { x: number; y: number; align: 'start' | 'end' }, how: { origin: 'bar' | 'page'; keys: boolean; want: PickerAction; selection: string; element: { x: number; y: number } | null }): void => {
    const page = state.getItem(itemId);
    const contents = deps.tabs.contentsFor(itemId);
    if (page?.kind !== 'web' || page.url === '' || !contents || contents.isDestroyed()) return;
    // In the window that shows the page: a window of its own, or the chrome window of its space.
    const win = deps.tabs.windowOf(itemId);
    if (!win || win.isDestroyed()) return;
    const space = state.spaceOfItem(itemId) ?? state.getActiveSpace();
    const targets = pickerTargets(itemId);
    const besideIds = space.splits.find((split) => split.itemIds.includes(itemId))?.itemIds ?? [];
    const beside = besideIds.map((id) => state.getItem(id)).find((item): item is AgentItem => item?.kind === 'agent' && targets.some((target) => target.threadId === item.threadId))?.threadId ?? null;
    const front = frontOf(targets, beside, pickerLastSent);
    const groups = pickerGroups(targets, front);
    const view = pageMarks.view();
    const marks = view?.itemId === itemId ? view : null;
    const actions = pickerActions({ selection: how.selection !== '', element: how.element !== null, marks });
    // While the pointer is on this page, its bar's button is where it is put away (the button says so).
    const chosen = firstAction(actions, marks?.pointing && how.origin === 'bar' ? 'point' : how.want);
    const [width = 0, height = 0] = win.getContentSize();
    // Its first row asks about the page in a panel beside it, on any page of the web, with who answers (the model for small jobs
    // for page questions, Settings › Agents).
    const chatAgent = canChatAbout(page.url) ? { says: mozelAi.words('page') } : null;
    const place = pickerPlace(at, pickerHeight(groups.length, targets.length, chatAgent !== null), { width, height });
    const id = `picker-${(pickerSeq += 1)}`;
    const offer: PickerOffer = {
      id,
      itemId,
      actions: actions.map((action) => action.id),
      threads: targets.map((target) => target.threadId),
      pointOwner: marks?.threadId ?? null,
      selection: how.selection,
      element: how.element,
      names: Object.fromEntries(targets.map((target) => [target.threadId, { title: target.title, project: target.project?.name ?? null }])),
      // Asking about the page has a button of its own on the page's bar: the picker sends to conversations only.
      chat: false,
    };
    const ox = Math.round(Math.min(Math.max(at.x - (place.bounds.x + place.card.x), 16), place.card.width - 16));
    sendPicker.show({
      offer,
      origin: how.origin,
      takesKeys: how.origin === 'bar' || how.keys,
      win,
      page: contents,
      chrome: win.webContents,
      bounds: place.bounds,
      show: { id, card: place.card, above: place.above, ox, actions, chosen, groups, selected: front, pointOwner: offer.pointOwner, page: page.title.trim() || displayHost(page.url), still: how.keys, chat: null },
    });
  };
  /**
   * The send picker for a board: under the ✦ of its pane's bar, over the board. One act, the board (its outline, graph
   * and JSON), to a conversation of its space; its start row opens the New Task card with the board in it, where the
   * project is chosen. The view takes the keyboard and gives it back to the button.
   */
  const openBoardPicker = (itemId: string, at: { x: number; y: number }, keys: boolean): void => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'board') return;
    const win = deps.tabs.windowOf(itemId);
    if (!win || win.isDestroyed()) return;
    const space = state.spaceOfItem(itemId) ?? state.getActiveSpace();
    const targets = pickerTargets(itemId);
    const besideIds = space.splits.find((split) => split.itemIds.includes(itemId))?.itemIds ?? [];
    const beside = besideIds.map((id) => state.getItem(id)).find((other): other is AgentItem => other?.kind === 'agent' && targets.some((target) => target.threadId === other.threadId))?.threadId ?? null;
    const front = frontOf(targets, beside, pickerLastSent);
    const groups = pickerGroups(targets, front);
    const actions = pickerActions({ selection: false, element: false, marks: null, board: true });
    const [width = 0, height = 0] = win.getContentSize();
    const place = pickerPlace({ ...at, align: 'end' }, pickerHeight(groups.length, targets.length, false), { width, height });
    const id = `picker-${(pickerSeq += 1)}`;
    const offer: PickerOffer = {
      id,
      itemId,
      actions: ['board'],
      threads: targets.map((target) => target.threadId),
      pointOwner: null,
      selection: '',
      element: null,
      names: Object.fromEntries(targets.map((target) => [target.threadId, { title: target.title, project: target.project?.name ?? null }])),
    };
    const ox = Math.round(Math.min(Math.max(at.x - (place.bounds.x + place.card.x), 16), place.card.width - 16));
    sendPicker.show({
      offer,
      origin: 'bar',
      takesKeys: true,
      win,
      page: win.webContents,
      chrome: win.webContents,
      bounds: place.bounds,
      show: { id, card: place.card, above: place.above, ox, actions, chosen: 'board', groups, selected: front, pointOwner: null, page: boardName(item.path), still: keys, chat: null, about: 'board' },
    });
  };

  return { agentTarget, openBeside, pageJpeg, pageMarks, chromeTones, rightRows, onRight, sendPicker, openPicker, openBoardPicker };
}
