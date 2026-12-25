// The tabs' manager (main/tabs.ts) as bootstrap makes it: what each of a tab's events does in the rest of Mozel (the
// state, history, permissions, downloads, autofill, the agents' lent tabs, extensions, windows).

import { readFile, stat } from 'node:fs/promises';
import { shell } from 'electron';
import type { EventChannel, EventPayloads, WebItem, PickerAction } from '../../shared/ipc.ts';
import { displayHost } from '../../shared/url.ts';
import type { DownloadManager } from '../downloads.ts';
import type { HistoryStore } from '../history.ts';
import type { PrivateSites } from '../private-sites.ts';
import type { Autofill } from '../autofill.ts';
import type { SwipeCueView } from '../swipe-cue.ts';
import type { ConversationViews } from '../conversation-views.ts';
import { localLinkQuestion, resendQuestion, signInRefusedQuestion, type Question, type About } from '../../shared/ask.ts';
import { standsIn } from '../../shared/local-links.ts';
import { pageFailedQuestion } from '../../shared/page-failed.ts';
import { httpNameQuestion, httpPasswordQuestion, type HttpAsk } from '../../shared/http-sign-in.ts';
import { handOffFor } from '../../shared/refused.ts';
import type { ExtensionManager } from '../extensions.ts';
import type { installCrashLog } from '../crashlog.ts';
import type { Blocker } from '../blocker.ts';
import type { RequestPath } from '../request-path.ts';
import type { PermissionBroker } from '../permissions.ts';
import type { WebAuthnWatch } from '../webauthn.ts';
import { decideNavigation, pageKeyOf } from '../policy.ts';
import { installPageProtocol } from '../protocol.ts';
import type { PageRoots } from '../pages.ts';
import type { SiteIcons } from '../site-icons.ts';
import type { KeptSignIns } from '../kept-sign-ins.ts';
import { agentSession, hardenWebSession, privateSession } from '../sessions.ts';
import type { ExtensionApi } from '../extension-api.ts';
import type { EngineHints } from '../../shared/own-agent.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import { TabManager } from '../tabs.ts';
import type { NowPlayingWatch } from '../now-playing.ts';
import type { WindowSet, ChromeWindow } from '../window-set.ts';
import type { WindowParts } from './types.ts';
import type { AppAsker } from './window-making.ts';

/** A page's file longer than this is not searched for an address. */
const SEARCHED_MAX = 8 * 1024 * 1024;

/** What the tabs' manager is given by bootstrap. */
interface WebTabDeps {
  readonly crash: Awaited<ReturnType<typeof installCrashLog>>;
  readonly settings: SettingsStore;
  readonly history: HistoryStore;
  readonly state: AppState;
  readonly webSes: Electron.Session;
  readonly windows: WindowSet<WindowParts>;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly asker: AppAsker;
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly downloads: DownloadManager;
  readonly broker: PermissionBroker;
  readonly securityKeys: WebAuthnWatch;
  readonly pageRoots: PageRoots;
  readonly earlierKeyShowsPages: (root: string) => boolean;
  readonly siteIcons: SiteIcons;
  readonly openPromptLink: (url: string) => Promise<void>;
  readonly agentSessions: Set<string>;
  readonly keptSignIns: KeptSignIns;
  readonly openInNewTab: (url: string, background: boolean, fromItemId?: string) => WebItem | null;
  readonly pasteTargets: () => Array<{ sessionId: string; title: string }>;
  readonly pasteToTerminal: (sessionId: string, text: string, run?: boolean) => void;
  readonly extensions: ExtensionManager;
  readonly extensionApi: ExtensionApi;
  readonly privateSessions: Set<string>;
  readonly privateSites: PrivateSites;
  readonly popupAsked: Set<string>;
  readonly refusedAsked: Set<string>;
  readonly blocker: Blocker;
  readonly requestPath: RequestPath;
  readonly agentTarget: (itemId: string) => { threadId: string; title: string } | null;
  readonly openBeside: (itemId: string, url: string) => void;
  readonly openPicker: (itemId: string, at: { x: number; y: number; align: "start" | "end" }, how: { origin: "bar" | "page"; keys: boolean; want: PickerAction; selection: string; element: { x: number; y: number } | null }) => void;
  readonly swipeCue: SwipeCueView;
  readonly conversations: ConversationViews;
  readonly nowPlaying: NowPlayingWatch;
  readonly hintsOfEngine: EngineHints | null;
  readonly autofill: Autofill | null;
  readonly savePdf: (itemId: string) => Promise<string | null>;
  readonly capturePageToFile: (itemId: string) => Promise<string | null>;
  readonly closeItem: (itemId: string) => void;
  readonly quitting: boolean;
}

/**
 * Makes the tabs' manager.
 */
export function createWebTabs(deps: WebTabDeps) {
  const {
    crash, settings, history, state, webSes, windows, cur, send, asker, confirmed, downloads, broker, securityKeys, pageRoots, earlierKeyShowsPages,
    siteIcons, openPromptLink, agentSessions, keptSignIns, openInNewTab, pasteTargets, pasteToTerminal, extensions, extensionApi, privateSessions,
    privateSites, popupAsked, refusedAsked, blocker, requestPath, agentTarget, openBeside, openPicker, swipeCue, nowPlaying,
  } = deps;
  /** The sign-ins the user is being asked for (`askHttpSignIn`). */
  const signIns = new Map<string, Promise<{ name: string; password: string } | null>>();
  const httpSignIn = async (itemId: string, ask: HttpAsk): Promise<{ name: string; password: string } | null> => {
    const [about, id] = [{ at: 'address', itemId } as const, `http-sign-in-${itemId}`];
    const name = (await asker.ask(httpNameQuestion(ask), about, { id }))?.value;
    if (!name) return null;
    const answer = await asker.ask(httpPasswordQuestion(ask, name), about, { id });
    return answer?.action === 'sign-in' ? { name, password: answer.value ?? '' } : null;
  };
  /** Whether a page of this Mac names a web address in its file, as it stands there now. */
  const namedInFile = async (page: string, url: string): Promise<boolean> => {
    const file = pageRoots.fileOf(page);
    if (file === null) return false;
    try {
      return (await stat(file)).size <= SEARCHED_MAX && standsIn(await readFile(file, 'utf8'), url);
    } catch {
      return false;
    }
  };
  /** The keyboard came to a pane of a split (a page, a conversation): it is the one in front. */
  const paneFocused = (itemId: string): void =>
    windows.forItem(itemId, () => {
      asker.noteFocus('page');
      // The keyboard coming back to a pane as the palette goes is macOS's doing, not a choice of that pane (main/overlay.ts).
      if (windows.ofItem(itemId)?.parts?.overlay.isHandingBack()) return;
      const space = state.getActiveSpace();
      if (space.layout?.itemIds.includes(itemId) && space.activeItemId !== itemId) state.activateItem(itemId);
    });
  /** A key or a press in what stands on a stage. */
  const pressedIn = (kind: 'key' | 'pointer'): void => {
    asker.noteInput(kind);
    const sheets = kind === 'pointer' ? cur()?.parts?.sheets : undefined;
    sheets?.left.pressedBeside();
    sheets?.right.pressedBeside();
  };
  const tabs: TabManager = new TabManager({
    localPages: {
      leaves: async (itemId, page, url) => (await namedInFile(page, url)) || (await asker.ask(localLinkQuestion(url), { at: 'address', itemId }, { id: `local-link-${itemId}` }))?.action === 'open',
      alone: (page) => pageRoots.entry(pageKeyOf(page) ?? '')?.pages === 'alone',
    },
    engineHints: () => deps.hintsOfEngine,
    onBlankReturn: (details) => crash.record('tab-blank-return', details),
    swipeCue,
    state,
    leaving: () => deps.quitting,
    webSession: webSes,
    broker,
    allowUrl: (url) => extensions.isAllowedUrl(url),
    sessionFor: (itemId) => {
      // A tab of an agent's: its conversation's own profile, made safe as a private space's is.
      const lentTo = state.webItem(itemId)?.agent?.threadId;
      if (lentTo) {
        // Kept on disk where the conversation keeps its sign-ins; never for a tab in a private space.
        const kept = state.isPrivateItem(itemId) ? null : keptSignIns.partitionOf(lentTo);
        const ses = agentSession(lentTo, kept);
        const name = kept ?? `agent-${lentTo}`;
        if (!agentSessions.has(name)) {
          agentSessions.add(name);
          hardenWebSession(ses, broker, downloads, { private: true });
          securityKeys.attach(ses);
          blocker.attach(ses);
        }
        return ses;
      }
      const space = state.spaceOfItem(itemId);
      if (!space?.private) return webSes;
      if (!privateSessions.has(space.id)) {
        const ses = privateSession(space.id);
        hardenWebSession(ses, broker, downloads, { private: true, space: space.id });
        securityKeys.attach(ses);
        installPageProtocol(ses, pageRoots, undefined, earlierKeyShowsPages);
        blocker.attach(ses);
        privateSessions.add(space.id);
        return ses;
      }
      return privateSession(space.id);
    },
    // An agent's tab leaves no history and no remembered zoom, as a private one does.
    isPrivate: (itemId) => state.isPrivateItem(itemId) || state.webItem(itemId)?.agent != null,
    // (Not from a tab lent to an agent: the press may be the agent's, and the card is for what the user pressed.)
    onPromptLink: (url, itemId) => {
      if (!state.webItem(itemId)?.agent?.lent) void openPromptLink(url);
    },
    zoomFor: (host) => settings.zoomFor(host),
    onZoomChanged: (host, percent) => void settings.setSiteZoom(host, percent),
    searchTemplate: () => settings.get().searchTemplate,
    onStatusUrl: (itemId, url) => send('status:url', { itemId, url }),
    onEdge: (itemId, side) => send('shell:edge', { itemId, side }),
    // What is in front is no web page. A conversation has a page of its own; for a board or a terminal the chrome window takes
    // the keyboard while a sheet of its window has it, from a press on the sheet's row, as a page in front would.
    keyboardToOther: (itemId) => {
      if (itemId !== null && state.getItem(itemId)?.kind === 'agent') return deps.conversations.focus(itemId);
      const here = cur();
      const sheets = here?.parts?.sheets;
      if (here && sheets && (sheets.left.hasKeyboard() || sheets.right.hasKeyboard())) here.main.focusChrome();
    },
    onStages: () => deps.conversations.stagesChanged(),
    onFocus: paneFocused,
    onInput: pressedIn,
    onGone: (itemId) => asker.cancelForItem(itemId),
    onSelfClosed: (itemId) => {
      if (!deps.quitting && state.getItem(itemId)) deps.closeItem(itemId);
    },
    // Google will not sign the user in here, whatever they type (shared/refused.ts): said beside the
    // address, once for each time a tab arrives there, with the way that works.
    onSignInRefused: (itemId, url) => {
      if (refusedAsked.has(itemId)) return;
      refusedAsked.add(itemId);
      const openerId = state.openerOf(itemId);
      const opener = openerId ? state.getItem(openerId) : undefined;
      const target = handOffFor(url, opener?.kind === 'web' ? opener.url : null);
      // A tab of an agent's (lent, or its sign-in window): a sign-in in the default browser would never reach the
      // conversation's profile (with Mozel as the default browser it would land in the user's own): not offered.
      const ofAgent = state.webItem(itemId)?.agent != null;
      void asker
        .ask(signInRefusedQuestion(displayHost(target), { agents: ofAgent }), { at: 'address', itemId })
        .then((answer) => {
          if (answer?.action === 'open') return shell.openExternal(target);
          return undefined;
        })
        .catch((err: unknown) => console.warn('[sign-in] could not hand the page over:', err))
        .finally(() => refusedAsked.delete(itemId));
    },
    autoPip: () => settings.get().autoPip,
    onView: (itemId, contents) => {
      extensionApi.addTab(contents);
      deps.autofill?.watch(itemId, contents);
      securityKeys.watch(contents);
    },
    extensionMenu: (contents, params) => extensionApi.menuItems(contents, params),
    showItem: (itemId) => {
      if (state.getItem(itemId)) state.activateItem(itemId);
    },
    pasteTargets,
    pasteToTerminal,
    agentTarget: (itemId) => agentTarget(itemId),
    openPicker: (itemId, at, how) => openPicker(itemId, { ...at, align: 'start' }, { origin: 'page', ...how }),
    onFindResult: (itemId, result) => send('find:result', { itemId, ...result }),
    history: { visit: (url, title) => history.visit(url, title), setTitle: (url, title) => history.setTitle(url, title) },
    siteIcon: (url, icon) => {
      siteIcons.set(url, icon);
      // Bookmarks and favorites of the site that came without an icon take it now.
      state.iconSeen(url, icon);
    },
    openInNewTab,
    isDarkSite: (host, itemId) => privateSites.chosen(itemId === null ? null : state.privateSpaceOfItem(itemId), 'dark', host) ?? settings.get().darkSites.includes(host),
    openLinkBeside: (itemId, url) => openBeside(itemId, url),
    savePdf: (itemId) => void deps.savePdf(itemId),
    capturePage: (itemId) => void deps.capturePageToFile(itemId),
    askLeave: (itemId) => {
      // The page asked to be kept. Asked beside its address, in the window that shows it. It
      // names the page: the one that asks need not be the one in view.
      const host = displayHost(tabs.contentsFor(itemId)?.getURL() ?? '');
      return confirmed(
        {
          kind: 'guard',
          raised: 'you',
          icon: 'alert',
          title: ['Leave this page?'],
          detail: host ? [{ site: host }, ' says that changes you made may not be saved.'] : ['The page says that changes you made may not be saved.'],
          note: null,
          remember: null,
          actions: [
            { id: 'stay', label: 'Stay', role: 'out' },
            { id: 'leave', label: 'Leave', role: 'go' },
          ],
          start: null,
        },
        { at: 'address', itemId },
      );
    },
    askResend: (itemId) =>
      asker
        .ask(resendQuestion(displayHost(tabs.contentsFor(itemId)?.getURL() ?? '')), { at: 'address', itemId }, { id: `resend-${itemId}` })
        .then((answer) => answer?.action === 'send'),
    askHttpSignIn: (itemId, ask) => {
      // Asked once for all the requests of a page that wait for it, and once for all that wait for a proxy.
      const key = `${ask.proxy ? 'proxy' : itemId} ${ask.who}`;
      const running = signIns.get(key);
      if (running) return running;
      const asked = httpSignIn(itemId, ask).finally(() => signIns.delete(key));
      signIns.set(key, asked);
      return asked;
    },
    httpSignInOver: (itemId) => asker.cancel(`http-sign-in-${itemId}`),
    onFailedApart: (itemId, item) => {
      asker.cancel(`failed-${itemId}`);
      if (!item) return;
      void asker.ask(pageFailedQuestion(item), { at: 'address', itemId }, { id: `failed-${itemId}` }).then((answer) => {
        if (answer?.action === 'again') tabs.retry(itemId);
      });
    },
    popups: {
      allowed: (origin, isPrivate) => broker.popupsAllowed(origin, { private: isPrivate }),
      blocked: (itemId, origin, url) => {
        // One question per tab at a time, and one answer opens one tab: the first that was held back.
        if (popupAsked.has(itemId)) return;
        popupAsked.add(itemId);
        void broker.requestPopup(itemId, origin, { private: state.isPrivateItem(itemId) }).then((allow) => {
          popupAsked.delete(itemId);
          const spaceId = state.spaceOfItem(itemId)?.id;
          if (!allow || !spaceId || decideNavigation(url).action !== 'allow') return;
          const item = state.createWebItem('', { background: true, spaceId });
          tabs.navigate(item.id, url);
        });
      },
    },
    onMainNavigation: (id, itemId) => {
      blocker.resetCount(id);
      requestPath.arrived(id);
      asker.cancel(`resend-${itemId}`);
      asker.cancel(`http-sign-in-${itemId}`);
    },
    onMedia: (itemId, event) => {
      if (!state.isPrivateItem(itemId)) nowPlaying.note(itemId, event);
    },
    blocking: async (contents, host) => ({ blocked: (await requestPath.blocked(contents)) ?? blocker.blockedFor(contents.id), off: blocker.isAllowed(host, contents.id) }),
  });

  return { tabs, paneFocused, pressedIn };
}
