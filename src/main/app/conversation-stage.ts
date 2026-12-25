// The conversations on the windows' stages (main/conversation-views.ts) as the rest of main meets them: which
// conversation a tab shows, what main puts beside a conversation's field by its thread, the keys of the one in front, and
// the calls of the pages on both sides (shared/conversation-pane.ts).

import type { Session, WebContents } from 'electron';
import type { ContextClip } from '../../shared/context-clip.ts';
import { chatItemId, ownerOfPane, type ConversationAct, type ConversationActs, type ConversationPane, type PaneMark } from '../../shared/conversation-pane.ts';
import type { ThreadSummary } from '../../shared/agent.ts';
import type { EventChannel, EventPayloads, SchemeChoice } from '../../shared/ipc.ts';
import type { KeptThreads } from '../agent/kept-threads.ts';
import type { Autofill } from '../autofill.ts';
import { ConversationViews, type OnStage } from '../conversation-views.ts';
import { EdgeWatch } from '../edge-watch.ts';
import { HelperPage } from '../helper-page.ts';
import type { IpcRouter } from '../ipc.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import { schemeArgument } from '../window.ts';
import type { ChromeWindow, WindowSet } from '../window-set.ts';
import type { WindowParts } from './types.ts';

/** What the conversations' stage needs from bootstrap. */
interface ConversationStageDeps {
  readonly state: AppState;
  readonly chromeSes: Session;
  readonly preloadPath: string;
  readonly schemeChoice: () => SchemeChoice;
  readonly schemeOf: (key: string) => SchemeChoice;
  readonly uiScale: () => number;
  readonly scaleRect: <T extends { x: number; y: number; width: number; height: number }>(rect: T) => T;
  readonly windows: WindowSet<WindowParts>;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly front: () => ChromeWindow<WindowParts> | null;
  readonly hostSummary: (threadId: string) => ThreadSummary | undefined;
  readonly tabs: TabManager;
  readonly agents: KeptThreads;
  readonly autofill: Autofill | null;
  readonly paneFocused: (itemId: string) => void;
  readonly pressedIn: (kind: 'key' | 'pointer') => void;
}

/**
 * Makes the conversations' stage.
 */
export function createConversationStage(deps: ConversationStageDeps) {
  const { state, chromeSes, preloadPath, schemeChoice, schemeOf, uiScale, scaleRect, windows, send, front, hostSummary } = deps;

  const describe = (id: string): ConversationPane | null => {
    const owner = state.getItem(ownerOfPane(id));
    if (owner?.id === id) return owner.kind === 'agent' ? { id, threadId: owner.threadId, presetId: owner.presetId, page: null, front: state.spaceOfItem(id)?.activeItemId === id } : null;
    const chat = owner?.kind === 'web' ? owner.pageChat : owner?.kind === 'board' ? owner.boardChat : null;
    if (!owner || !chat) return null;
    const presetId = hostSummary(chat.threadId)?.presetId ?? deps.agents.thread(chat.threadId)?.presetId ?? '';
    return { id, threadId: chat.threadId, presetId, page: { title: owner.kind === 'web' ? owner.title || owner.url : owner.title, board: owner.kind === 'board' }, front: false };
  };

  /** Where a thread is shown: its own tab, else the panel beside the page or board it belongs to. */
  const paneOf = (threadId: string): string | null => {
    const tab = state.findAgentItem(threadId);
    if (tab) return tab.id;
    const owner = state.listItems().find((item) => (item.kind === 'web' ? item.pageChat : item.kind === 'board' ? item.boardChat : null)?.threadId === threadId);
    return owner ? chatItemId(owner.id) : null;
  };

  /** What follows the pointer and the keyboard hears of a conversation's page as of a web page's. */
  const wire = (contents: WebContents, where: () => OnStage | null): void => {
    const there = (run: (at: OnStage) => void): void => {
      const at = where();
      if (at) windows.within(at.key, () => run(at));
    };
    const edge = new EdgeWatch({ where, reached: (side) => there(({ itemId }) => send('shell:edge', { itemId, side })) });
    contents.on('focus', () => {
      deps.autofill?.hideList();
      there(({ itemId }) => deps.paneFocused(itemId));
    });
    contents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown') there(() => deps.pressedIn('key'));
    });
    contents.on('before-mouse-event', (_event, mouse) => {
      edge.mouse(mouse);
      if (mouse.type !== 'mouseDown') return;
      there(({ itemId }) => {
        deps.pressedIn('pointer');
        deps.paneFocused(itemId);
      });
    });
    contents.once('destroyed', () => edge.dispose());
  };

  const conversations = new ConversationViews({
    newPage: (lost) =>
      new HelperPage({
        file: 'conversation-view.html',
        chromeSession: chromeSes,
        preloadPath,
        bootArguments: () => [schemeArgument(schemeChoice())],
        onMade: (id) => windows.trust(id),
        onGone: (id) => windows.disclaim(id),
        onLost: lost,
      }),
    scheme: schemeOf,
    scale: uiScale,
    windows: () => windows.all().map((chrome) => chrome.key),
    window: (key) => {
      const win = windows.get(key)?.win;
      return win && !win.isDestroyed() ? win : null;
    },
    windowFor: (id) => windows.ofItem(ownerOfPane(id))?.key ?? null,
    stage: (key) => deps.tabs.openStage(key),
    describe,
    known: (threadId) => paneOf(threadId) !== null,
    claim: (key, contents) => windows.claim(key, contents.id),
    raise: (key) => windows.get(key)?.parts?.asker.refresh(),
    wire,
  });
  windows.conversations = conversations;

  /**
   * Something is put beside a conversation's field, or into it: nothing is sent, and the conversation is not brought to
   * the front. Where it is out of sight a toast says so; `toast`: said in any case (the send picker's own words).
   */
  const give = <K extends ConversationAct>(threadId: string, act: K, args: Parameters<ConversationActs[K]>, toast?: string): void => {
    const id = paneOf(threadId);
    if (id === null) return;
    const seen = conversations.shows(id);
    void conversations.ask(id, act, args);
    if (toast !== undefined || !seen) send('toast', { message: toast ?? 'Added to the conversation’s message' });
  };
  const toConversation = {
    /** One chip that says what it is and where from, never the raw text in the field. */
    clip: (threadId: string, clip: ContextClip, toast?: string): void => give(threadId, 'clip', [clip], toast),
    insert: (threadId: string, text: string): void => give(threadId, 'insert', [text, false]),
    /** A picture that goes with such a chip: the chip's words say it. */
    attach: (threadId: string, mediaType: string, data: string): void => {
      const id = paneOf(threadId);
      if (id !== null) void conversations.ask(id, 'attach', [mediaType, data]);
    },
    mark: (threadId: string, mark: PaneMark): void => {
      const id = paneOf(threadId);
      if (id !== null) void conversations.ask(id, 'mark', [mark]);
    },
    unmark: (threadId: string, n: number): void => {
      const id = paneOf(threadId);
      if (id !== null) void conversations.ask(id, 'unmark', [n]);
    },
  };

  /** A key for the conversation in front (allow, deny, a turn, its model): the menu bar's, or the palette's. */
  const conversationKey = (what: Parameters<ConversationActs['key']>[0]): void => {
    const item = state.getActiveItem();
    if (item?.kind !== 'agent') return send('toast', { message: 'That key is for a conversation with an agent' });
    // Its menu opens with the keyboard in it.
    if (what === 'model') conversations.focus(item.id);
    void conversations.ask(item.id, 'key', [what]).then((done) => {
      if (!done && (what === 'allow' || what === 'deny')) send('toast', { message: 'Nothing waits for an answer here' });
    });
  };

  const registerConversationHandlers = (router: IpcRouter, fromChromePage: (sender: WebContents) => void): void => {
    /** The window whose own page calls. */
    const windowOf = (sender: WebContents): string => {
      fromChromePage(sender);
      return windows.ofContents(sender)!.key;
    };
    router.handle('conversation:place', ({ panes }, { sender }) => conversations.place(windowOf(sender), panes.map((one) => scaleRect(one))));
    router.handle('conversation:still', ({ panes }, { sender }) => conversations.still(windowOf(sender), panes));
    router.handle('conversation:begun-at', (from, { sender }) => conversations.begunAt(windowOf(sender), from));
    // (While another window, the palette or a sheet has the keyboard, it stays there: the page asks again when it has it.)
    router.handle('conversation:focus', ({ id }, { sender }) => conversations.focus(id, windows.get(windowOf(sender))?.win.isFocused() === true));
    router.handle('conversation:ask', async ({ id, act, args }, { sender }) => {
      windowOf(sender);
      return { value: await conversations.ask(id, act, args as Parameters<ConversationActs[typeof act]>) };
    });
    // From a conversation's page.
    router.handle('conversation:ready', (_none, { sender }) => conversations.ready(sender));
    router.handle('conversation:answer', ({ call, value }, { sender }) => conversations.answered(sender, call, value));
    router.handle('conversation:keep', ({ memo, busy }, { sender }) => conversations.keep(sender, memo, busy));
    router.handle('conversation:hand', (asked, { sender }) => {
      const chrome = windows.ofContents(sender);
      if (!chrome) {
        // From a window of its own (main/conversation-window.ts): its tab comes to the front in the main window first.
        if (asked.what !== 'review' || state.getItem(asked.itemId)?.kind !== 'agent') return;
        state.activateItem(asked.itemId);
        front();
      } else if (asked.what === 'find') chrome.main.focusChrome();
      send('conversation:handed', asked);
    });
  };

  return { conversations, toConversation, conversationKey, registerConversationHandlers };
}

/** What the rest of main puts beside a conversation's field. */
export type ToConversation = ReturnType<typeof createConversationStage>['toConversation'];
