// A conversation's agent at work in tabs lent to it: its browser (main/agent-browser.ts), the driving of a tab and the
// user taking it over (main/driving.ts), its cursor and layer over the page (main/agent-layer.ts), the tools a lent
// tab gives, and who calls through the door (a T3 thread, an Orca chat).

import path from 'node:path';
import { nativeImage, app, nativeTheme, type WebContents } from 'electron';
import type { EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { Recordings } from '../recordings.ts';
import type { BrowserTools } from '../../shared/door.ts';
import type { MozelOps } from '../../shared/mozel-mcp.ts';
import { Driving } from '../driving.ts';
import { type T3Caller, NO_THREAD } from '../../shared/t3-door.ts';
import type { KeptThreads } from '../agent/kept-threads.ts';
import { AgentBrowser, type CursorStep } from '../agent-browser.ts';
import { distinctTones, toneIndex, cursorName, cursorColour } from '../../shared/agent-cursor.ts';
import { agentWords } from '../../shared/host-words.ts';
import { AgentLayers } from '../agent-layer.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { WindowSet } from '../window-set.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import { conversationIdOf, runUnderWay } from '../../shared/agent-hosts.ts';
import type { WindowParts } from './types.ts';

/** What the agent's browsing needs from bootstrap. */
interface AgentBrowsingDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly chromeSes: Electron.Session;
  readonly windows: WindowSet<WindowParts>;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly chromeTones: Map<number, Map<string, number>>;
  readonly tabs: TabManager;
  readonly agents: KeptThreads;
  readonly mozelOpsFor: (threadId: string, hostName: string, over: AbortSignal) => MozelOps;
}

/**
 * The agent's browser, its driving and cursor, and the tools of a lent tab.
 */
export function createAgentBrowsing(deps: AgentBrowsingDeps) {
  const { userData, settings, state, chromeSes, windows, send, hosts } = deps;
  /** A conversation is gone: its tabs are not lent any more (they stay, in its profile, the user's to close). */
  const takeBackAll = (threadId: string): void => {
    for (const item of state.webItems()) {
      if (item.agent?.threadId !== threadId || !item.agent.lent) continue;
      state.setAgentOf(item.id, { threadId, lent: false });
      driving.end(item.id);
      void agentBrowser.release(item.id);
    }
  };
  // What an agent did in the tabs lent to it, a picture a step, kept a turn at a time in the profile.
  const recordings = new Recordings({
    dir: path.join(userData, 'recordings'),
    toPng: (jpeg, size) => {
      let image = nativeImage.createFromBuffer(jpeg);
      if (size) image = image.resize({ width: size.width, height: size.height, quality: 'good' });
      const made = image.getSize();
      return { png: image.toPNG(), width: made.width, height: made.height };
    },
  });
  // Agents drive the tabs lent to them (main/agent-browser.ts): only those, by the door's tools.
  const agentBrowser = new AgentBrowser({
    lent: (threadId) => state.webItems().filter((item) => item.agent?.threadId === threadId && item.agent.lent).map((item) => ({ id: item.id, title: item.customTitle || item.title, url: item.url })),
    contents: (itemId) => deps.tabs.contentsFor(itemId),
    wake: (itemId) => deps.tabs.wake(itemId),
    load: (itemId, url) => deps.tabs.loadLent(itemId, url),
    back: (itemId) => deps.tabs.back(itemId),
    askingToLeave: (itemId) => deps.tabs.askingToLeave(itemId),
    // The agent's cursor over the page: who it is, then the step; a move resolves once the cursor stands there (a press
    // lands after the glide), and only where the layer is in sight.
    show: (threadId, tab, step) => showStep(threadId, tab, step),
    // Taken over by the user (the bar's Take Over): the agent's tools wait, said in words.
    takenOver: (itemId) => userHas(itemId),
    recorded: (threadId, _tab, words, jpeg) => {
      const turn = deps.agents.thread(threadId)?.turns.at(-1);
      if (!turn) return;
      void recordings.add(threadId, turn.id, jpeg, words, Date.now()).then(
        (steps) => send('recording:update', { threadId, turnId: turn.id, steps }),
        () => undefined,
      );
    },
  });
  const conversationTitle = (threadId: string): string => hosts.of(threadId)?.line(threadId)?.title || deps.agents.thread(threadId)?.title || 'a conversation';
  /**
   * Whether a run of a host's conversation is at work: the host's own word, else a run's activity that has not ended (as
   * main/t3/link.ts reads it). Null where the host does not list the conversation now.
   */
  const atWork = (threadId: string): boolean | null => {
    const line = hosts.of(threadId)?.line(threadId);
    return line ? (line.working ?? runUnderWay(line)) : null;
  };
  // Which lent tabs an agent drives now (main/driving.ts): the tab's row and its page are marked while it does.
  const driving = new Driving({
    lent: (itemId, threadId) => {
      const item = state.webItem(itemId);
      return item?.agent?.threadId === threadId && item.agent.lent;
    },
    // A turn of T3's at work holds the mark for as long as it runs. (A line's `workingSince` is its latest run's start,
    // also after that run ended.)
    workingSince: (threadId) => (atWork(threadId) ? (hosts.of(threadId)?.line(threadId)?.workingSince ?? 0) : null),
    takenOver: (itemId) => userHas(itemId),
    changed: (list) => {
      for (const itemId of takenOver) if (!list.some((one) => one.itemId === itemId)) takenOver.delete(itemId);
      deps.tabs.driven = new Set(list.map((one) => one.itemId));
      // Agents that drive at once wear hues apart from each other: their team's, else the first free one.
      driveTones = distinctTones(list.map((one) => ({ threadId: one.threadId, tone: toneOfThread(one.threadId, one.itemId) })));
      send('agent:driving', list.map((one) => ({ ...one, title: conversationTitle(one.threadId), agent: programOf(one.threadId), tone: driveTones.get(one.threadId) ?? toneOfThread(one.threadId, one.itemId) })));
      // The layer over each page an agent drives now (not one the user took over): its cursor, and the user's pointer kept
      // off the page; the keyboard given to the window's own page.
      const driven = list.filter((one) => !one.paused).map((one) => one.itemId);
      agentLayers.set(driven);
      for (const itemId of driven) keepKeysOut(itemId);
    },
  });
  app.on('will-quit', () => driving.stop());
  // ----- the agent's cursor and the tab it drives ------------------------------------------------------
  /** The tabs the user took over from their agent (the bar's Take Over): its tools wait until Hand Back. In memory only. */
  const takenOver = new Set<string>();
  /**
   * A lent tab and the tabs its pages opened, back to the first (a sign-in's window and the tab it was opened from), as
   * long as each is lent to the same conversation.
   */
  const lendChain = (itemId: string): string[] => {
    const threadId = state.webItem(itemId)?.agent?.threadId;
    const chain = [itemId];
    for (let at = state.openerOf(itemId); at && chain.length < 16 && !chain.includes(at) && state.webItem(at)?.agent?.threadId === threadId; at = state.openerOf(at)) chain.push(at);
    return chain;
  };
  /** Whether the user has the tab now: taken over itself, or opened from a tab they took over (its sign-in window). */
  const userHas = (itemId: string): boolean => lendChain(itemId).some((one) => takenOver.has(one));
  /** The hue each agent driving a tab now wears (told apart from the others that drive at once). */
  let driveTones = new Map<string, number>();
  /** The agent's program by its name, as its host names it ("Claude", "Codex"); '' where Mozel does not know it. */
  const programOf = (threadId: string): string => {
    const line = hosts.of(threadId)?.line(threadId);
    return line ? agentWords(line.agentName ?? line.providerInstanceId) : '';
  };
  /** The team hue a conversation wears in the window that shows the tab (its chrome gave the marks out), else one from its id. */
  const toneOfThread = (threadId: string, itemId: string): number => {
    const shownIn = deps.tabs.windowOf(itemId);
    return toneIndex(shownIn && !shownIn.isDestroyed() ? deps.chromeTones.get(shownIn.webContents.id)?.get(threadId) : undefined, threadId);
  };
  const agentLayers = new AgentLayers({
    chromeSession: chromeSes,
    target: (itemId) => deps.tabs.pageView(itemId),
    // A press on a page an agent drives: the keyboard goes to the window's own page, at the bar's Stop.
    pressed: (itemId, win) => {
      const chrome = windows.all().find((one) => one.win === win);
      if (!chrome) return;
      chrome.main.focusChrome();
      chrome.main.send('agent:drive-focus', { itemId });
    },
  });
  app.on('will-quit', () => agentLayers.destroy());
  /** One step of an agent's cursor over a page it drives: who it is, then the step; a move resolves once it stands there. */
  const showStep = async (threadId: string, tab: string, step: CursorStep): Promise<void> => {
    const tone = driveTones.get(threadId) ?? toneOfThread(threadId, tab);
    await agentLayers.draw(tab, { kind: 'agent', id: threadId, name: cursorName(programOf(threadId) || 'Agent', conversationTitle(threadId)), colour: cursorColour(tone, threadId, nativeTheme.shouldUseDarkColors) });
    if (step.kind !== 'move') return agentLayers.draw(tab, { ...step, id: threadId });
    await agentLayers.draw(tab, { kind: 'move', id: threadId, x: step.x, y: step.y, still: false });
    // Only a cursor in sight is waited for: the press lands where it stands.
    if (!agentLayers.shown(tab)) return;
    const glide = await agentLayers.glideMs(tab);
    await new Promise((resolve) => setTimeout(resolve, 30 + glide));
  };
  /**
   * The keyboard is never in a page an agent drives (not taken over): given to the window's own page whenever the page
   * would take it (a tab brought to the front gives its page the keyboard). The agent's own keys go to the page itself.
   */
  const guardedPages = new WeakSet<WebContents>();
  const keepKeysOut = (itemId: string): void => {
    const contents = deps.tabs.contentsFor(itemId);
    if (!contents || contents.isDestroyed()) return;
    const away = (): void => {
      if (!driving.list().some((one) => one.itemId === itemId && !one.paused)) return;
      windows.ofItem(itemId)?.main.focusChrome();
    };
    if (!guardedPages.has(contents)) {
      guardedPages.add(contents);
      contents.on('focus', away);
    }
    if (contents.isFocused()) away();
  };
  /** The browser tools of a conversation, each telling `driving` first which tab it acts on. */
  const drivenBy = (threadId: string, tools: BrowserTools): BrowserTools => {
    const on = <A extends unknown[], R>(act: (tab: string, ...rest: A) => R) => (tab: string, ...rest: A): R => {
      driving.note(tab, threadId);
      return act(tab, ...rest);
    };
    return {
      tabs: tools.tabs,
      snapshot: on(tools.snapshot),
      click: on(tools.click),
      hover: on(tools.hover),
      fill: on(tools.fill),
      type: on(tools.type),
      press: on(tools.press),
      navigate: on(tools.navigate),
      back: on(tools.back),
      screenshot: on(tools.screenshot),
      wait: on(tools.wait),
      dialog: on(tools.dialog),
      resize: on(tools.resize),
      console: on(tools.console),
      network: on(tools.network),
      scroll: on(tools.scroll),
      evaluate: on(tools.evaluate),
    };
  };
  /** The browser tools for the tabs lent to a conversation (evaluate is asked before: app/door-tools.ts). */
  const plainBrowser = (threadId: string): BrowserTools => {
    return {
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
      // Asked in Mozel's card first, the code in full (shared/mozel-mcp.ts `askedEvaluate`).
      evaluate: (tab, expression) => agentBrowser.evaluate(threadId, tab, expression),
    };
  };
  /**
   * Who a call through the bridge comes from: a thread of T3's that Mozel's mirror lists, by the id
   * the bridge read from `T3CODE_THREAD_ID`, given the tools for the tabs lent to it; else why not, in words.
   */
  const t3Caller = (raw: string | null, over: AbortSignal): T3Caller => {
    if (raw === null) return { refused: NO_THREAD };
    const t3 = hosts.get('t3');
    if (!t3 || !settings.get().t3) return { refused: 'Mozel is not linked with T3 Code now (Settings › Agents): it knows no T3 thread to lend tabs to.' };
    const threadId = conversationIdOf('t3', raw);
    const line = t3.line(threadId);
    if (!line || line.deleted || line.archived) return { refused: `Mozel knows no T3 Code thread “${raw.slice(0, 64)}” (it lists the threads of T3 it shows; an archived or deleted one is not among them).` };
    return { threadId, title: line.title, browser: drivenBy(threadId, plainBrowser(threadId)), host: 'T3 Code', mozel: deps.mozelOpsFor(threadId, 'T3 Code', over) };
  };
  /**
   * Who a call through the bridge comes from when it names an Orca chat: a chat Mozel's mirror of Orca
   * lists, by the session id Orca injected into its agent; else why not, in words.
   */
  const orcaCaller = (raw: string, over: AbortSignal): T3Caller => {
    const orcaLink = hosts.get('orca');
    if (!orcaLink || !settings.get().orca) return { refused: 'Mozel is not linked with Orca now (Settings › Agents): it knows no Orca chat to work for.' };
    const threadId = conversationIdOf('orca', raw);
    const line = orcaLink.line(threadId);
    if (!line || line.deleted || line.archived) return { refused: `Mozel knows no Orca chat “${raw.slice(0, 64)}” (it lists the chats of Orca it shows; an archived or deleted one is not among them).` };
    return { threadId, title: line.title, browser: drivenBy(threadId, plainBrowser(threadId)), host: 'Orca', mozel: deps.mozelOpsFor(threadId, 'Orca', over) };
  };

  return {
    takeBackAll, recordings, agentBrowser, conversationTitle, atWork, driving, takenOver, lendChain, userHas, showStep, drivenBy, t3Caller, orcaCaller,
  };
}
