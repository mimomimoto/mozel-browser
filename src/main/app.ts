// Bootstrap: wires state, sessions, windows, tabs, PTYs, file access, permissions, downloads, IPC handlers and the menu
// together, in the order they start. Runs after app.whenReady(). The parts it wires live in main/app/: each is called
// where its code runs, with what it needs from bootstrap as one object, and returns what the rest uses.

import { oldEngineFolders } from '../shared/old-folders.ts';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, nativeTheme, net, safeStorage, shell, type MenuItemConstructorOptions, type Rectangle, type WebContents } from 'electron';
import type { AgentItem, AppStateSnapshot, ExtensionSummary, SchemeChoice, TerminalItem, UiCommand, WebItem } from '../shared/ipc.ts';
import { ProjectIconStore } from './project-icons.ts';
import { RightOrderStore } from './right-order.ts';
import type { OrderMenu } from '../shared/right-order.ts';
import { electronCodec } from './icon-codec.ts';
import { normalisePicture } from './icon-image.ts';
import { DownloadManager } from './downloads.ts';
import { HistoryStore } from './history.ts';
import { IpcRouter } from './ipc.ts';
import type { SheetWindow } from './sheet-window.ts';
import type { Autofill } from './autofill.ts';
import type { FillView } from './fill-view.ts';
import { SwipeCueView } from './swipe-cue.ts';
import { destroyQuestion, externalQuestion, permissionQuestion, type About } from '../shared/ask.ts';
import { ExtensionManager } from './extensions.ts';
import type { PageChats } from './page-chat.ts';
import type { BoardChats } from './board-chat.ts';
import { PAGE_CHAT_INSTRUCTIONS } from '../shared/page-chat.ts';
import { Notifier } from './notify.ts';
import { aiNames } from '../shared/ai-cli.ts';
import { bridgePaths, installBridge } from './mozel-bridge.ts';
import { keepRemovedSettings } from './removed-settings.ts';
import { presetEnvironment, taskEnvironment, type Task } from '../shared/tasks.ts';
import type { EventChannel, EventPayloads } from '../shared/ipc.ts';
import { AgentEngine } from './agent/engine.ts';
import { claudeDriver } from './agent/claude-driver.ts';
import { KeeperClient, keeperRequirement, verifySignature } from './agent/keeper-client.ts';
import { keptDriver } from './agent/kept-driver.ts';
import { codexDriver } from './agent/codex-driver.ts';
import { acpDriver } from './agent/acp-driver.ts';
import type { AgentDriver } from './agent/driver.ts';
import { agentEnvironment, findProgram } from './agent/shell-env.ts';
import { driverOf, GO_ON_AFTER_CLOSE, residentInstructions, mergeUsage, type AgentDriverId, type AgentUsage, summaryOf, taskReport, type AgentThread, type ThreadSummary } from '../shared/agent.ts';
import { installCrashLog } from './crashlog.ts';
import { mark } from './perf.ts';
import { Updater } from './updater.ts';
import { setExternalUrlHandler } from './external.ts';
import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { paneOfSession, withFocus, withoutPane } from '../shared/term-panes.ts';
import { COMMAND_NOTICE_MS } from '../shared/command-notice.ts';
import { Blocker } from './blocker.ts';
import { PasswordStore } from './passwords.ts';
import { SiteRules } from './site-rules.ts';
import { PermissionBroker } from './permissions.ts';
import { WebAuthnWatch } from './webauthn.ts';
import { KeyLinks } from './key-link.ts';
import { createKeyPath } from './key-path.ts';
import { decideNavigation } from './policy.ts';
import { installChromeProtocol, installPageProtocol } from './protocol.ts';
import { FRAME_PAGE_CSP, PageRoots } from './pages.ts';
import { Behind } from './agent/behind.ts';
import { SecretAsks } from './agent/secret-asks.ts';
import { Diagrams, DIAGRAM_VARS } from './diagrams.ts';
import { SiteIcons } from './site-icons.ts';
import { Approvals } from './approvals.ts';
import { parsePromptLink, repoOf } from '../shared/prompt-link.ts';
import { execFile } from 'node:child_process';
import { BESIDE_MARK, BESIDE_NOTE, profileInUse, SEALED_MARK, SEALED_NOTE } from './profile.ts';
import { PtyManager } from './pty.ts';
import { getSmokeMode } from './security.ts';
import { KeptSignIns } from './kept-sign-ins.ts';
import { chooseSharesWith, chromeSession, hardenChromeSession, hardenWebSession, serviceSession, WEB_PARTITION, watchDoor, webSession } from './sessions.ts';
import { shareChooser } from './display-share.ts';
import { mayUseDevice } from './system-access.ts';
import { devicesOf } from '../shared/system-access.ts';
import { ExtensionApi } from './extension-api.ts';
import { ENGINE_HINTS_SCRIPT, engineHints, type EngineHints } from '../shared/own-agent.ts';
import { fetchBounded } from './store-fetch.ts';
import { readFile } from 'node:fs/promises';
import { SettingsStore } from './settings.ts';
import { AppState } from './state.ts';
import { DebouncedSaver, protectFolder, readJsonFile, writeJsonFileAtomic } from './store.ts';
import type { TabManager } from './tabs.ts';
import { NowPlayingWatch } from './now-playing.ts';
import { type MainWindow, windowColours } from './window.ts';
import { type ChromeWindow, WindowSet } from './window-set.ts';
import { refusal, windowTitle } from '../shared/window-spaces.ts';
import { AgentLogs } from './agent-logs.ts';
import type { T3Branch } from './t3/branch.ts';
import type { OrcaBranch } from './orca/branch.ts';
import { AgentHostRegistry, NO_HOST_WORDS } from './agent-hosts.ts';
import type { AgentHost } from '../shared/agent-hosts.ts';
import { ENGINE_STARTS_NOTHING } from '../shared/ai-rule.ts';
import { MozelAi } from './mozel-ai.ts';
import { attentionNote } from '../shared/notify-words.ts';
import type { T3Start, WindowParts } from './app/types.ts';
import { sealsNow } from './app/sealing.ts';
import { stableFeed } from './app/stable-feed.ts';
import { createAppMenu } from './app/app-menu.ts';
import { registerPreviewHandlers } from './app/ipc-preview.ts';
import { registerAgentToolHandlers } from './app/ipc-agent-tools.ts';
import { registerAgentHandlers } from './app/ipc-agents.ts';
import { registerProjectDayHandlers } from './app/ipc-project-day.ts';
import { registerScoreHandlers } from './app/ipc-score.ts';
import { registerHostHandlers } from './app/ipc-hosts.ts';
import { registerBridgeHandlers } from './app/ipc-bridge.ts';
import { registerPageHandlers } from './app/ipc-pages.ts';
import { registerTaskHandlers } from './app/ipc-tasks.ts';
import { registerTerminalHandlers } from './app/ipc-terminals.ts';
import { registerPaletteHandlers } from './app/ipc-palette.ts';
import { registerBoardHandlers } from './app/ipc-boards.ts';
import { registerStageHandlers } from './app/ipc-stage.ts';
import { registerContextMenuHandlers } from './app/ipc-context-menus.ts';
import { registerBookmarkHandlers } from './app/ipc-bookmarks.ts';
import { startSweeps } from './app/sweeps.ts';
import { registerSidebarHandlers } from './app/ipc-sidebar.ts';
import { registerSettingsHandlers } from './app/ipc-settings.ts';
import { createSidebarMenus } from './app/sidebar-menus.ts';
import { createProjectArchive } from './app/project-archive.ts';
import { createClosing } from './app/closing.ts';
import { createPaletteActions } from './app/palette-actions.ts';
import { createStageCommands } from './app/stage-commands.ts';
import { createHostLinks } from './app/host-links.ts';
import { createLoginTools } from './app/logins.ts';
import { wireAutofill } from './app/logins.ts';
import { createDoor } from './app/door-tools.ts';
import { createAgentLending } from './app/agent-lending.ts';
import { createTaskServices } from './app/task-services.ts';
import { createWindowsBeside } from './app/windows-beside.ts';
import { createSendToAgent } from './app/send-to-agent.ts';
import { createOpening } from './app/opening.ts';
import { createAgentBrowsing } from './app/agent-browsing.ts';
import { createWindowMaking } from './app/window-making.ts';
import { createWindowLifecycle } from './app/window-lifecycle.ts';
import { wirePageChats } from './app/page-chats.ts';
import { createConversationOpening } from './app/open-conversation.ts';
import { createWebTabs } from './app/web-tabs.ts';
import { createSignInKeeping } from './app/sign-ins.ts';
import { createTaskManager } from './app/task-manager-setup.ts';
import { createProjectMarks } from './app/project-marks.ts';

/**
 * What index.ts asks of the windows once bootstrap has made them: the Dock's icon was pressed (macOS's `activate`),
 * another start of Mozel was made (it brings a window forward). Before bootstrap, nothing.
 */
export const windowHooks: { activate: () => void; secondInstance: () => void } = { activate: () => undefined, secondInstance: () => undefined };

export async function bootstrap(): Promise<void> {
  const userData = app.getPath('userData');
  const crash = await installCrashLog(userData);
  await protectFolder(userData);
  // A build that seals its cookies says so in the profile, so that one that cannot read them stays out (profile.ts).
  if (profileInUse().sealsCookies) await writeFile(path.join(userData, SEALED_MARK), SEALED_NOTE, { flag: 'wx', mode: 0o600 }).catch(() => undefined);
  app.on('child-process-gone', (_event, details) => crash.record('child-process-gone', `${details.type} ${details.name ?? ''}: ${details.reason} (exit ${details.exitCode})`));
  const stateFile = path.join(userData, 'state.json');

  // Settings Mozel removed (saved prompts, presets, the door's rules and keys) are copied once into a file of their own
  // before any store rewrites its file without them (main/removed-settings.ts).
  await keepRemovedSettings(userData).catch((error: unknown) => console.warn('[settings] the removed settings could not be kept:', error));
  const settings = new SettingsStore(path.join(userData, 'settings.json'));
  await settings.load();
  nativeTheme.themeSource = settings.get().theme;
  /** The renderer reports geometry in CSS px; with UI scale ≠ 100 % convert to window points. */
  const uiScale = () => settings.get().uiScale / 100;
  const scaleRect = <T extends { x: number; y: number; width: number; height: number }>(rect: T): T => {
    const k = uiScale();
    return k === 1 ? rect : { ...rect, x: rect.x * k, y: rect.y * k, width: rect.width * k, height: rect.height * k };
  };

  const history = new HistoryStore(path.join(userData, 'history.json'));
  await history.load();

  const persisted = await readJsonFile(stateFile);
  const state = (persisted ? AppState.fromPersisted(persisted) : null) ?? AppState.createDefault();
  mark('state-restored');
  // Colours belong to the spaces: an older profile's app-wide colours go once to each space that has none of its own,
  // then the app-wide ones are cleared.
  {
    const app = settings.get();
    state.adoptAppColours({ colour: app.colour, accent: app.accent });
    if (app.colour !== null || app.accent !== 'mono') await settings.update({ colour: null, accent: 'mono' });
  }
  if (settings.get().startup === 'fresh') state.archiveAll();
  const saver = new DebouncedSaver(500);
  // Frozen after a data import: the imported file must survive until the relaunch.
  let stateFrozen = false;
  const saveState = () => (stateFrozen ? Promise.resolve() : writeJsonFileAtomic(stateFile, state.serialize()));

  const chromeSes = chromeSession();
  const webSes = webSession();
  // The app's own page may use the microphone only while a dictation the user began is under way (main/dictation.ts).
  let mayListen: (contents: Electron.WebContents | null) => boolean = () => false;
  hardenChromeSession(chromeSes, (contents) => mayListen(contents));
  installChromeProtocol(chromeSes, path.join(__dirname, '../renderer'));
  // Mermaid diagrams in answers: drawn apart, in a hidden window made at the first one (main/diagrams.ts).
  const diagrams = new Diagrams(path.join(__dirname, '../renderer'));
  /** A diagram's colours and face as the page sent them: only #rrggbb colours and a plain list of fonts are passed on. */
  const diagramVarsTaken = (vars: Partial<Record<string, string>>): Record<string, string> => {
    const taken: Record<string, string> = {};
    for (const key of DIAGRAM_VARS) {
      const value = vars[key];
      if (typeof value !== 'string') continue;
      if (key === 'fontFamily' ? /^[\w\s,"'.-]{1,200}$/.test(value) : /^#[0-9a-f]{6}$/i.test(value)) taken[key] = value;
    }
    return taken;
  };

  const preloadPath = path.join(__dirname, '../preload/chrome.cjs');
  /**
   * What the chrome's colours are made from: the active space's (null: the built-in palettes, and Auto). What waits for
   * the user and what cannot be undone are always Auto, made from the main colour and the accent.
   */
  const schemeChoice = (): SchemeChoice => {
    const space = state.getActiveSpace();
    return { seed: space.colour, accent: space.accent ?? 'mono', attention: 'auto', destroy: 'auto' };
  };
  // ----- windows ---------------------------------------------
  // Mozel's chrome windows: each shows one space and has its own page, palette, ask view, list under a field and
  // extension popup (main/window-set.ts). "The window in use" is the one whose page asked, else the one in front;
  // `state.getActiveSpace()` is its space.
  const windows = new WindowSet<WindowParts>(state);
  const cur = (): ChromeWindow<WindowParts> | null => windows.current();
  const schemeOf = (key: string): SchemeChoice => windows.within(key, schemeChoice);
  const send = <K extends EventChannel>(channel: K, payload: EventPayloads[K]): void => windows.send(channel, payload);
  /**
   * Move Up and Move Down for a row of a place the right sidebar keeps in an order by hand: the page said which it
   * allows and gave a token; the choice goes back with it, and the page moves the row (it knows the list).
   */
  const orderItems = (order: OrderMenu): MenuItemConstructorOptions[] => [
    { label: 'Move Up', enabled: order.up, click: () => send('ui:order-move', { token: order.token, by: -1, keys: order.keys === true }) },
    { label: 'Move Down', enabled: order.down, click: () => send('ui:order-move', { token: order.token, by: 1, keys: order.keys === true }) },
  ];
  // ----- a project's icon -------------------------------------
  // By the project's folder: the same in every space and window. Read before the first window, and tidied: what no
  // folder of tabs and no folder kept as a favorite stands for any more is forgotten, with its picture.
  const projectIconDir = path.join(userData, 'project-icons');
  // What a change of the store tells the pages; once the link to T3 is made (below), T3's marks are worked out again first.
  let projectIconsChanged = (): void => send('project-icons:update', iconsView());
  const projectIcons = new ProjectIconStore({
    dir: projectIconDir,
    normalise: (bytes) => normalisePicture(bytes, electronCodec(projectIconDir)),
    changed: () => projectIconsChanged(),
  });
  // The hosts of conversations (shared/agent-hosts.ts): T3 Code (registered below, once the window's state and the tabs
  // are) and Orca. Everything that names a host's conversation (its id's prefix) goes through this registry; T3's own
  // verbs beyond the hosts' stay on `t3` below.
  const hosts: AgentHostRegistry = new AgentHostRegistry({ enabled: (hostId) => (hostId === 't3' ? settings.get().t3 : hostId === 'orca' ? settings.get().orca : false), marksDir: path.join(app.getAppPath(), 'assets/hosts') });
  // The AI Mozel itself asks (main/mozel-ai.ts): the user's choice of host, provider and model per use.
  const mozelAi = new MozelAi({ settings: () => settings.get().mozelAi, hosts });
  void hosts.readMarks().then(() => send('hosts:update', hosts.cards()));
  /** A host's thread where one follows it; its facts from the host's list; its line's summary where one lists it. */
  const hostThread = (threadId: string): AgentThread | undefined => hosts.of(threadId)?.thread(threadId);
  const hostFacts = (threadId: string): AgentThread | undefined => hosts.of(threadId)?.facts(threadId);
  const hostSummary = (threadId: string): ThreadSummary | undefined => hosts.of(threadId)?.summaries().find((one) => one.id === threadId);
  const { iconsView, markOfRoot, refreshT3Marks } = createProjectMarks({
    send, projectIconDir, projectIcons, hosts,
  });
  {
    const roots = new Set([
      ...state.listSpaces().flatMap((space) => space.groups.flatMap((group) => (group.root ? [group.root] : []))),
      ...state.allFavorites().flatMap((favorite) => (favorite.folder?.root ? [favorite.folder.root] : [])),
    ]);
    await projectIcons
      .load()
      .then(() => projectIcons.tidy(roots))
      .catch((error: unknown) => console.warn('[project icons] could not be read:', error));
  }
  // The right sidebar's order by hand (main/right-order.ts): read before the first window.
  const rightOrder = new RightOrderStore(userData, () => send('right-order:update', rightOrder.view()));
  await rightOrder.load().catch((error: unknown) => console.warn('[right order] could not be read:', error));
  /** The sheet whose page made the call being handled (`router.setAround`): its menus stand on it. */
  let callFromSheet: SheetWindow | null = null;
  /** Opens a window on a space no window shows (the one the last window showed, if it is free). Set further down. */
  let openPlainWindow = (): ChromeWindow<WindowParts> | null => null;
  let hintsOfEngine: EngineHints | null = null;
  const {
    inWindow, openDialog, saveDialog, front, applyBlur, askViews, asker, systemRefused, confirmed, paletteDrafts, dropPaletteDraft, makeWindow,
    onScreen,
  } = createWindowMaking({
    settings, uiScale, state, chromeSes, webSes, preloadPath, windows, cur, schemeOf, get callFromSheet() { return callFromSheet; },
    get openPlainWindow() { return openPlainWindow; }, get hintsOfEngine() { return hintsOfEngine; }, get openInNewTab() { return openInNewTab; },
    get tabs() { return tabs; }, get overlay() { return overlay; }, get endSplitAsk() { return endSplitAsk; },
    get showPalette() { return showPalette; },
  });
  const restoring = state.takeWindowsToRestore();
  const firstKey = windows.nextKey();
  const firstSaved = restoring[0];
  state.openWindow(firstKey, firstSaved ? { spaceId: firstSaved.spaceId, madeHere: firstSaved.made } : { spaceId: state.getActiveSpace().id });
  const firstWindow = makeWindow(firstKey, { bounds: onScreen(firstSaved?.bounds ?? null) });
  windows.noteFront(firstKey);
  firstWindow.win.webContents.once('did-finish-load', () => {
    mark('chrome-loaded');
    // Editor tabs of an older profile: Mozel has no editor to show them in; their files stay where they are. Said once,
    // when the page can show a toast.
    if (state.droppedEditorTabs > 0) {
      const count = state.droppedEditorTabs;
      state.droppedEditorTabs = 0;
      setTimeout(() => send('toast', { message: `${count === 1 ? 'An editor tab was' : `${count} editor tabs were`} closed: Mozel has no editor any more. The files are where they were; open them in the app your Mac has for them.` }), 1500);
    }
    // What the engine says of itself, for the pages that are told Electron's own user agent (shared/own-agent.ts).
    void firstWindow.win.webContents
      .executeJavaScript(ENGINE_HINTS_SCRIPT)
      .then((raw: unknown) => (hintsOfEngine = engineHints(raw)))
      .catch(() => undefined);
  });
  nativeTheme.on('updated', () => {
    // The system may have been asked for less transparency.
    applyBlur();
    for (const chrome of windows.all()) chrome.main.setColours(windowColours(schemeOf(chrome.key), nativeTheme.shouldUseDarkColors));
    send('theme:changed', { dark: nativeTheme.shouldUseDarkColors });
  });

  const downloads = new DownloadManager(
    (info) => send('download:update', info),
    () => ({ dir: settings.get().downloadsDir, ask: settings.get().askWhereToSave }),
  );
  // `tabs` is declared below; the broker only calls itemIdFor after bootstrap finished.
  const broker: PermissionBroker = new PermissionBroker({
    storeFile: path.join(userData, 'permissions.json'),
    itemIdFor: (contents) => tabs.itemIdFor(contents),
    // A site's request stands beside the address of its page, and shows while that page is in view.
    prompt: (prompt) =>
      void asker.ask(permissionQuestion(prompt), { at: 'address', itemId: prompt.itemId }, { id: prompt.requestId, onShown: () => broker.seen(prompt.requestId) }).then((answer) => {
        if (answer) broker.respond(prompt.requestId, answer.action === 'allow', answer.remember);
      }),
    dismissPrompt: (requestId) => asker.cancel(requestId),
    promptExternal: (prompt) =>
      void asker.ask(externalQuestion(prompt), { at: 'address', itemId: prompt.itemId }, { id: prompt.requestId, onShown: () => broker.seen(prompt.requestId) }).then((answer) => {
        if (answer) broker.respondExternal(prompt.requestId, answer.action === 'open', answer.remember);
      }),
    dismissExternal: (requestId) => asker.cancel(requestId),
    openExternal: (url) => shell.openExternal(url),
    // A request to see the screen counts only after a press in the tab's page (the screen's question, main/permissions.ts).
    lastInput: (itemId) => tabs.lastInput(itemId),
    // The user allowed a camera or a microphone: macOS is asked too (once, the first time), and where it says no, the
    // card beside the page says where to allow it.
    systemAllows: async (mediaTypes, itemId) => {
      for (const device of devicesOf(mediaTypes)) {
        if (await mayUseDevice(device)) continue;
        systemRefused(device, itemId !== null ? { at: 'address', itemId } : { at: 'window' });
        return false;
      }
      return true;
    },
  });
  await broker.load();
  // A page's getDisplayMedia: what it may see is chosen in a card of Mozel's (main/display-share.ts).
  chooseSharesWith(
    shareChooser({
      itemIdFor: (contents) => tabs.itemIdFor(contents),
      ask: (question, about, options) => asker.ask(question, about, options),
      cancel: (id) => asker.cancel(id),
      openUrl: (url) => void shell.openExternal(url).catch((err: unknown) => console.warn('[share] could not open System Settings:', err)),
    }),
  );
  // While a page waits for a security key, Mozel says so beside its address (main/webauthn.ts).
  // Mozel's own path to a security key that needs its PIN goes through the chrome page of the tab's window (key-link.ts).
  const keyLinks = new KeyLinks();
  const securityKeys = new WebAuthnWatch({
    ask: (question, about, options) => asker.ask(question, about, options),
    cancel: (id) => asker.cancel(id),
    itemIdFor: (contents) => tabs.itemIdFor(contents),
    elsewhere: () => !(app.isDefaultProtocolClient('http') && app.isDefaultProtocolClient('https')),
    openElsewhere: (url) => void shell.openExternal(url).catch((err: unknown) => console.warn('[webauthn] could not open the page elsewhere:', err)),
    chromeFor: (contents) => (windows.ofItem(tabs.itemIdFor(contents)) ?? windows.current())?.win.webContents ?? null,
    keyPath: createKeyPath(keyLinks),
  });
  hardenWebSession(webSes, broker, downloads);
  securityKeys.attach(webSes);
  const {
    takeBackAll, recordings, agentBrowser, conversationTitle, driving, takenOver, lendChain, userHas, showStep, drivenBy, t3Caller, orcaCaller,
  } = createAgentBrowsing({
    userData, settings, state, chromeSes, windows, send, hosts, get chromeTones() { return chromeTones; }, get tabs() { return tabs; },
    get agents() { return agents; }, get mozelOpsFor() { return mozelOpsFor; },
  });
  // Pages agents made, shown under their folder's key with no network (main/protocol.ts). Their keys are kept in the
  // profile, so that a page's tab brought back after a restart finds it.
  const keptKeys = (name: string) => ({
    load: (): Record<string, unknown> => JSON.parse(readFileSync(path.join(userData, name), 'utf8')) as Record<string, unknown>,
    save: (keys: Record<string, unknown>): void => void writeJsonFileAtomic(path.join(userData, name), keys).catch(() => undefined),
  });
  const pageRoots = new PageRoots(keptKeys('page-keys.json'));
  /**
   * Whether a key from an older build (keys did not say then) may show pages that run scripts: yes for the frames' folder
   * and for a folder of a project, a tray or a conversation Mozel knows now. Any other folder (an older build opened a file
   * there by its whole path) shows its Markdown, pictures and films, and no page.
   */
  const earlierKeyShowsPages = (root: string): boolean => {
    const holds = (folder: string | null | undefined): boolean => typeof folder === 'string' && path.isAbsolute(folder) && (root === folder || root.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep));
    if (holds(path.join(userData, 'frames'))) return true;
    const known = [
      ...state.listSpaces().flatMap((space) => space.groups.flatMap((group) => [group.root, group.tray])),
      ...hosts.all().flatMap((host) => host.projectList().map((project) => project.root)),
      ...allSummaries(agents.list()).map((one) => one.cwd),
    ];
    return known.some(holds);
  };
  installPageProtocol(webSes, pageRoots, undefined, earlierKeyShowsPages);
  // Pages an agent showed through its host, drawn in the conversation: the chrome page's session serves the frames'
  // folder alone, under keys of its own.
  const frameRoots = new PageRoots(keptKeys('frame-keys.json'));
  // The icon each site last showed, for ⌘T's rows; kept in the profile.
  const siteIcons = new SiteIcons(path.join(userData, 'site-icons.json'), (icons) => void writeJsonFileAtomic(path.join(userData, 'site-icons.json'), icons).catch(() => undefined));
  installPageProtocol(chromeSes, frameRoots, FRAME_PAGE_CSP);
  /** A page an agent showed, read from its host and kept in the app's temp folder per thread; that folder. */
  const keepFrame = async (host: AgentHost, threadId: string, id: string): Promise<string> => {
    const html = host.frame ? await host.frame(threadId, id) : null;
    if (html === null) throw new Error('The page could not be read from the host');
    // In the profile, not the system's temporary folder: a tab of it outlives a restart of the Mac too.
    const dir = path.join(userData, 'frames', createHash('sha256').update(threadId).digest('hex').slice(0, 16));
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${id}.html`), html, 'utf8');
    return dir;
  };

  /**
   * A prompt link that was followed (shared/prompt-link.ts): its project (the open one whose GitHub remote it names) and
   * its agent (a preset by its name or its driver) are found, and the New Task card opens with the draft in it.
   */
  const openPromptLink = async (url: string): Promise<void> => {
    const link = parsePromptLink(url);
    if (!link) return;
    let folder: string | null = null;
    if (link.repo) {
      for (const project of openProjects()) {
        const remote = await new Promise<string>((resolve) => execFile('git', ['-C', project.folder, 'remote', 'get-url', 'origin'], { timeout: 3_000 }, (_error, out) => resolve(String(out ?? '').trim())));
        if (repoOf(remote) === link.repo) {
          folder = project.folder;
          break;
        }
      }
    }
    const wanted = link.agent?.toLowerCase() ?? null;
    const preset = wanted ? settings.presets().find((candidate) => candidate.kind === 'agent' && (candidate.name.toLowerCase() === wanted || driverOf(candidate) === wanted)) : undefined;
    front();
    send('task:draft', { prompt: link.prompt, folder, presetId: preset?.id ?? null, model: link.model, hidden: link.hidden, repo: link.repo, repoFound: folder !== null, onTop: null });
  };

  /** The profiles of agents' tabs made safe so far (by the profile's name: in memory, or kept on disk). */
  const agentSessions = new Set<string>();
  /** The conversations that keep their lent tabs' sign-ins on this Mac: read before any tab is made. */
  const keptSignIns = new KeptSignIns(userData);
  await keptSignIns.load();
  const { wipeSignIns, setKeepSignIns } = createSignInKeeping({
    state, send, hosts, confirmed, keptSignIns, get tabs() { return tabs; }, get agents() { return agents; },
  });

  const {
    openInNewTab, openAtHome, favoriteTab, bookmarkTab, openFavorite, toggleFavoriteForActive, setLayout, openArrangement, openSavedFolder,
    pasteTargets, pasteToTerminal, openPathFromTerminal, openPathFrom,
  } = createOpening({
    settings, state, send, confirmed, get tabs() { return tabs; }, get pty() { return pty; }, get agentDrivers() { return agentDrivers; },
    get agents() { return agents; }, get tasks() { return tasks; }, get createTerminal() { return createTerminal; },
  });

  /** A file from the store's servers: https only, at every step of the way. */
  const fetchFromStore = (url: string, maxBytes: number): Promise<Buffer> => fetchBounded(serviceSession(), url, maxBytes, (address) => address.startsWith('https://'));
  /** The menu bar lists the extensions too: it hears of a change (set with the menu bar, at the end). */
  let menuChanged = (): void => undefined;
  const extensions = new ExtensionManager({
    session: webSes,
    file: path.join(userData, 'extensions.json'),
    onChanged: () => {
      void sendExtensions();
      menuChanged();
    },
    store: { dir: path.join(userData, 'extensions-store'), fetch: fetchFromStore, chrome: process.versions.chrome ?? '' },
    copies: path.join(userData, 'extensions-copied'),
  });
  /**
   * More of Chrome's extension API (main/extension-api.ts), made before any extension is loaded
   * so that it sees each of them come. What it asks of Mozel is filled in below, once the tabs exist.
   */
  const forExtensions: { createTab: (url: string, active: boolean) => WebContents | null; selectTab: (contents: WebContents) => void; closeTab: (contents: WebContents) => void } = {
    createTab: () => null,
    selectTab: () => undefined,
    closeTab: () => undefined,
  };
  const extensionApi = new ExtensionApi({
    session: webSes,
    partition: WEB_PARTITION,
    window: () => cur()?.win ?? null,
    chrome: () => cur()?.win.webContents ?? null,
    preload: path.join(__dirname, 'chrome-extension-api.preload.js'),
    createTab: (url, active) => forExtensions.createTab(url, active),
    selectTab: (contents) => forExtensions.selectTab(contents),
    closeTab: (contents) => forExtensions.closeTab(contents),
    onActions: () => void sendExtensions(),
  });
  /** The extensions as the chrome page shows them: what the manager knows, with what each button shows now. */
  const listExtensions = async (): Promise<ExtensionSummary[]> => {
    const actions = await extensionApi.actions();
    return extensions.list().map((summary) => {
      const action = summary.id ? actions.get(summary.id) : undefined;
      return action ? { ...summary, badge: action.badge, title: action.title ?? summary.title, hasPopup: action.popup === null ? summary.hasPopup : action.popup !== '' } : summary;
    });
  };
  /**
   * What each extension's button shows now, by its folder: the menu bar's Extensions menu writes the badge after the
   * name and names the button's press (Open Popup or Run) by it. A change builds the bar again, a moment later and once
   * for many (`refreshMenuSoon`): a blocker's count may change many times a second while a page loads.
   */
  let buttonsShown = new Map<string, { badge: string; hasPopup: boolean }>();
  const sendExtensions = async (): Promise<void> => {
    const list = await listExtensions();
    send('ext:changed', list);
    const shown = new Map(list.map((ext) => [ext.path, { badge: ext.badge, hasPopup: ext.hasPopup }] as const));
    const same = shown.size === buttonsShown.size && [...shown].every(([dir, now]) => buttonsShown.get(dir)?.badge === now.badge && buttonsShown.get(dir)?.hasPopup === now.hasPopup);
    buttonsShown = shown;
    if (!same) menuChanged();
  };
  await extensions.load();

  const privateSessions = new Set<string>(); // space ids whose memory session is already hardened
  const popupAsked = new Set<string>(); // tabs with a "may this page open a tab by itself?" question on screen
  const refusedAsked = new Set<string>(); // tabs with "Google turned this sign-in away" on screen

  // Tracker blocking: `tabs` is declared below; the blocker only asks it per request.
  const blocker = new Blocker({ file: path.join(userData, 'blocker.json'), pageHostFor: (id) => tabs.pageHost(id) });
  await blocker.load();
  blocker.setEnabled(settings.get().blockTrackers);
  blocker.attach(webSes);

  const {
    agentTarget, openBeside, pageJpeg, pageMarks, chromeTones, rightRows, onRight, sendPicker, openPicker, openBoardPicker,
  } = createSendToAgent({
    settings, state, chromeSes, preloadPath, schemeChoice, windows, send, hosts, mozelAi, hostThread, hostSummary, markOfRoot,
    get tabs() { return tabs; }, get boardChats() { return boardChats; }, get t3Tasks() { return t3Tasks; }, get agents() { return agents; },
    get tasks() { return tasks; }, get showBeside() { return showBeside; }, get nameOfProject() { return nameOfProject; },
    get projectRootOfThread() { return projectRootOfThread; }, get keepTrays() { return keepTrays; }, get openPageChat() { return openPageChat; },
  });

  /** Offers to keep a login or a card that was sent, and the list under a field (main/autofill.ts); made once the stores are. */
  let autofill: Autofill | null = null;
  // The cue of a page swipe (main/swipe-cue.ts): a small view of its own, made at the first swipe.
  const swipeCue = new SwipeCueView({ chromeSession: chromeSes });
  app.on('before-quit', () => swipeCue.destroy());

  // What plays, for the strip at the foot of the left sidebar. Reads and commands go to the page in an isolated world
  // (shared/now-playing.ts); `tabs` is made just below and asked only once tabs exist.
  const nowPlaying = new NowPlayingWatch({
    contentsFor: (itemId) => tabs.contentsFor(itemId),
    webItem: (itemId) => state.webItem(itemId),
    // A private window's tabs never reach the strip: it is shown in every window (`media:update` goes to all of them).
    items: () => state.listItems().filter((i) => !state.isPrivateItem(i.id)),
    publish: (now) => send('media:update', now),
  });
  const { tabs } = createWebTabs({
    crash, settings, history, state, webSes, windows, cur, send, asker, confirmed, downloads, broker, securityKeys, pageRoots, earlierKeyShowsPages,
    siteIcons, openPromptLink, agentSessions, keptSignIns, openInNewTab, pasteTargets, pasteToTerminal, extensions, extensionApi, privateSessions,
    popupAsked, refusedAsked, blocker, agentTarget, openBeside, openPicker, swipeCue, nowPlaying, get hintsOfEngine() { return hintsOfEngine; },
    get autofill() { return autofill; }, get savePdf() { return savePdf; }, get capturePageToFile() { return capturePageToFile; },
    get closeItem() { return closeItem; }, get quitting() { return quitting; },
  });

  const {
    savePdf, capturePageToFile, overlay, floating, takeFrontWindow, applySummon, sideWindows, little, openExternal, extPopup, keepAwake,
  } = createWindowsBeside({
    settings, state, chromeSes, preloadPath, schemeChoice, windows, cur, send, saveDialog, front, openInNewTab, pageJpeg, tabs,
    get showPalette() { return showPalette; }, get closeItem() { return closeItem; },
  });
  /** Sessions Mozel ended itself (a task put away, an agent started again): forgotten when they have exited, not listed as "ended". */
  const forgotten = new Set<string>();
  /** Terminals that run a script of the user's own by themselves (a worktree made, a task settled), each with what waits for its end. */
  const ownRuns = new Map<string, (exitCode: number | null) => void>();
  const pty = new PtyManager(
    {
      onData: (sessionId, data) => send('term:data', { sessionId, data }),
      onExit: (sessionId, exitCode) => {
        send('term:exit', { sessionId, exitCode });
        if (forgotten.delete(sessionId)) queueMicrotask(() => pty.remove(sessionId));
        const waits = ownRuns.get(sessionId);
        if (waits) {
          ownRuns.delete(sessionId);
          waits(exitCode);
        }
      },
      onSessionsChanged: (sessions) => {
        send('term:sessions', sessions);
        notifier.onSessions(sessions);
      },
      onTail: (sessionId, tail, lastOutputAt) => send('term:tail', { sessionId, tail, lastOutputAt }),
      // Who holds a terminal is told by the program in its foreground (claude or codex typed by hand among them).
      aiNames: () => aiNames([]),
    },
    path.join(userData, 'tmux'),
  );
  await pty.loadTmuxSessions();

  // Tasks: work given to an agent, each in a worktree of its own (main/tasks.ts). Their worktrees stand in the home
  // folder under a name without spaces (build tools break on "Application Support"); beside a profile that was named
  // (tests, trials), so that one never sees the other's.
  const worktreesDir = process.env['MOZEL_USER_DATA'] ? path.join(userData, 'worktrees') : path.join(os.homedir(), '.mozel', userData.endsWith(' Dev') ? 'worktrees-dev' : 'worktrees');
  // Tasks without a project get a folder each under one folder beside the worktrees.
  const scratchDir = process.env['MOZEL_USER_DATA'] ? path.join(userData, 'scratch') : path.join(os.homedir(), '.mozel', userData.endsWith(' Dev') ? 'scratch-dev' : 'scratch');
  /** The folder of quick chats begun on Orca (main/orca/link.ts `ensureScratch`): a repository in Mozel's profile. */
  const orcaScratchDir = path.join(userData, 'orca-quick-chats');
  // Its folder in the list is "Quick chats" (an older one named after the folder on disk takes that name).
  state.setQuickRoot(scratchDir);
  const endForGood = (sessionId: string): void => {
    const info = pty.get(sessionId);
    if (!info) return;
    if (info.status === 'exited') pty.remove(sessionId);
    else {
      forgotten.add(sessionId);
      pty.kill(sessionId);
    }
  };
  // Conversations with agents, drawn by Mozel (main/agent/engine.ts). The agent is the user's own program, started in the
  // environment of their shell. Mozel's keeper (src/keeper) can run Claude Code's programs in a small program of its own,
  // so that a quit, an update or a crash of Mozel does not stop a turn; Codex and ACP agents run in Mozel. One connection,
  // owned here; no window, page or agent is told the socket's path or the key. The keeper is off (Settings has no switch
  // for it), but a run an earlier build kept is still followed.
  const keeperOn = (): boolean => false;
  const keeperDir = path.join(userData, 'keeper');
  const helpers = path.join(path.dirname(process.execPath), '..', 'Helpers');
  /** The keeper is started only when its signature names Mozel's team and its own identifier (the build wrote the requirement). */
  const verifyKeeper = (file: string): Promise<boolean> => {
    const requirement = keeperRequirement(path.join(app.getAppPath(), 'package.json'));
    return requirement ? verifySignature(file, requirement) : Promise.resolve(false);
  };
  const keeper = new KeeperClient({
    dir: keeperDir,
    agentsDir: path.join(userData, 'agents'),
    version: app.getVersion(),
    // Packaged: the single executable in the bundle, by its absolute path, after its signature was checked. From source:
    // the bundled script, run by Electron's own binary as Node.
    program: () => (app.isPackaged ? { file: path.join(helpers, 'mozel-keeper'), args: [], env: {} } : { file: process.execPath, args: [path.join(app.getAppPath(), 'dist', 'keeper', 'index.cjs')], env: { ELECTRON_RUN_AS_NODE: '1' } }),
    ...(app.isPackaged ? { verify: (file: string) => verifyKeeper(file) } : {}),
    seal: { available: () => sealsNow(), encrypt: (text) => safeStorage.encryptString(text), decrypt: (data) => safeStorage.decryptString(data) },
    // Mozel's own notifier in the bundle; none from source.
    notifier: () => (app.isPackaged && existsSync(path.join(helpers, 'Mozel Alerts.app')) ? path.join(helpers, 'Mozel Alerts.app') : null),
    said: (_what, words) => send('toast', { message: words }),
  });
  const keeperConfig = (): void => {
    const told = settings.get().notifications;
    keeper.configure({ notify: { asks: told.agentAsks, done: told.agentDone, failed: told.agentFailed }, awake: settings.get().agentsAwake });
  };
  keeperConfig();
  const keptClaude = keptDriver(keeper, claudeDriver);
  /** Claude Code's driver: in Mozel while the keeper is off (`keeperOn`); a kept run is taken up either way. */
  const claudeHere: AgentDriver = {
    id: 'claude',
    capabilities: claudeDriver.capabilities,
    catalog: (options) => claudeDriver.catalog(options),
    start: (options) => (keeperOn() ? keptClaude : claudeDriver).start(options),
    ...(process.platform === 'darwin' ? { adopt: (options: Parameters<NonNullable<AgentDriver['adopt']>>[0]) => keptClaude.adopt!(options) } : {}),
  };
  const agentDrivers: Partial<Record<AgentThread['driver'], AgentDriver>> = { claude: claudeHere, codex: codexDriver, acp: acpDriver };
  /** The web tab whose own conversation this is; `open`: only while its panel stands beside the page. */
  const pageChatTab = (threadId: string, open = false): WebItem | undefined => state.webItems().find((item) => item.pageChat?.threadId === threadId && (!open || item.pageChat.open));
  /** The conversation is on screen in a focused window: nothing needs to be said about it elsewhere. */
  const threadWatched = (threadId: string): boolean => {
    const tab = state.findAgentItem(threadId) ?? pageChatTab(threadId, true);
    const chrome = windows.ofItem(tab?.id);
    if (!tab || !chrome || !(chrome.win.isFocused() || chrome.parts?.overlay.isFocused())) return false;
    const space = state.getSpace(state.spaceShownIn(chrome.key) ?? '');
    return space !== undefined && (space.layout?.itemIds ?? (space.activeItemId ? [space.activeItemId] : [])).includes(tab.id);
  };
  // Secrets agents ask for: a card in the conversation; the value goes to a file of the user's only, for 24 hours.
  const secretAsks = new SecretAsks({
    dir: path.join(userData, 'agent-secrets'),
    told: (threadId, asks) => {
      send('agent:secret-asks', { threadId, asks });
      const newest = asks.at(-1);
      const thread = agents.thread(threadId);
      if (newest && thread && !threadWatched(threadId)) {
        const line = summaryOf(thread);
        const note = attentionNote('request', { cwd: line.cwd, presetId: line.presetId, driver: line.driver, ask: 'secret', title: line.title });
        notifier.onThread(threadId, note.title, note.body, 'asks');
      }
    },
  });
  void secretAsks.sweep();
  const secretSweep = setInterval(() => void secretAsks.sweep(), 60 * 60 * 1000);
  secretSweep.unref();
  app.on('before-quit', () => clearInterval(secretSweep));
  // What agents left running (servers, watchers): found when a turn ends (or as the agent reports it), shown in the
  // conversation with what it prints where the agent says, stopped there (through the agent first, where it can).
  const behind = new Behind({
    pidOf: (threadId) => agents.pid(threadId),
    changed: (threadId, processes) => send('agent:behind', { threadId, processes }),
    stopTask: (threadId, taskId) => agents.stopTask(threadId, taskId),
    taskOutput: (threadId, taskId) => agents.taskOutput(threadId, taskId),
  });
  // Leaves given beyond once in a conversation, and Mozel's own rules for Codex (docs/SECURITY.md, "What Mozel answers for
  // Codex"). Mozel keeps no memory for agents: an older profile's memory.json is never read.
  const approvals = new Approvals({ file: path.join(userData, 'approvals.json'), home: os.homedir(), rootOf: (thread) => tasks.ofThread(thread.id)?.root ?? thread.cwd });
  await approvals.load();
  /** The project a conversation belongs to: its task's folder, else its own. */
  const projectOf = (threadId: string): string | null => tasks.ofThread(threadId)?.root ?? agents.thread(threadId)?.cwd ?? null;
  // The plans' usage, only as the agents' own programs report it: one per program, in memory.
  const usageOf = new Map<AgentDriverId, AgentUsage>();
  // The agents' own session logs on this Mac, read for the folder and time of each session (main/agent-logs.ts).
  const agentLogs = new AgentLogs({ home: () => os.homedir() });
  /** Tells the page what each conversation's dev server is doing (set where the dev servers are kept, below). */
  let previewsChanged = (): void => undefined;
  /** A project's own variables for a program started in the folder (set below, where the password managers are). */
  let projectVars = (_folder: string, _who: string): Promise<Record<string, string>> => Promise.resolve({});
  /** A conversation's turn ended: its dev server's page is checked, if it serves (set where the dev servers are kept). */
  let previewTurnEnded = (_threadId: string): void => undefined;
  // Pages' own conversations (main/page-chat.ts): made once the tabs and the agents are.
  let pageChats: PageChats | null = null;
  /** Boards' own conversations (main/board-chat.ts), made once the hosts are. */
  let boardChats: BoardChats | null = null;
  // An icon chosen or reset in Mozel: T3's marks are worked out again first, since a T3 project wears its letters only
  // while the user chose nothing. Bound here, because the store's tidy at start-up fires earlier.
  projectIconsChanged = () => void refreshT3Marks().finally(() => send('project-icons:update', iconsView()));
  /**
   * Every start of a conversation is a thread of T3's: the card, a schedule, an
   * issue rule, a draft's pickup, an eval's case, a lead's child, the door's hooks, a pull request's review. Set once
   * the link is made (below); until then, and without T3, it says in words why nothing can begin.
   */
  let launchInT3 = (_input: T3Start): Promise<string> => Promise.reject(new Error(NO_HOST_WORDS));
  /** The row of a thread T3 just made, once its list names it (its folder and branch are T3's), as a task's facts. */
  let t3TaskSoon = (_threadId: string): Promise<Task> => Promise.reject(new Error('Conversations need T3 Code'));
  /** The branch panel of T3's threads (main/t3/branch.ts): made once the link and the review's helpers are. */
  let t3Branch: T3Branch | null = null;
  /** The same panel for Orca's chats (main/orca/branch.ts): Orca's commit and push, never T3 Code's. */
  let orcaBranch: OrcaBranch | null = null;
  /** The facts the sidebar draws T3's threads from, as tasks' (no task of Mozel's is made for them). */
  const t3Tasks = (): Task[] => hosts.tasks((threadId) => state.findAgentItem(threadId)?.id ?? null).map((task) => {
    const read = t3Branch?.decorate(task) ?? task;
    return orcaBranch?.decorate(read) ?? read;
  });
  const allSummaries = (list: ThreadSummary[]): ThreadSummary[] => [...list, ...hosts.summaries()];
  const agents: AgentEngine = new AgentEngine({
    dir: path.join(userData, 'agents'),
    presets: () => settings.presets(),
    drivers: agentDrivers,
    // Mozel's AI goes only through the host the user chose (docs/SECURITY.md, "AI only through a host"): the engine
    // starts no agent's program, and asks none for its models. What is left of its conversations is read, and said in
    // these words when it is sent to.
    refuse: () => ENGINE_STARTS_NOTHING,
    approvals,
    environment: agentEnvironment,
    // Its preset's own variables (Settings › Agents), its project's (the project's ⚙, read from a password manager
    // where they say so), then its task's: which task, where, its branch and its ports.
    extraEnv: async (threadId, presetId) => {
      const task = tasks.ofThread(threadId);
      const preset = settings.presets().find((one) => one.id === presetId);
      const folder = projectOf(threadId);
      const project = folder && path.isAbsolute(folder) ? await projectVars(folder, preset?.name ?? 'the agent') : {};
      return { ...presetEnvironment(preset?.env), ...project, ...(task ? taskEnvironment(task) : {}) };
    },
    find: findProgram,
    // Only in a worktree made for the task is the branch the task's own to be moved back.
    ownsFolder: (thread) => {
      const task = tasks.ofThread(thread.id);
      return Boolean(task?.branch) && task?.folder === thread.cwd;
    },
    event: (threadId, seq, event) => send('agent:event', { threadId, seq, event }),
    changed: (list) => {
      send('agents:update', allSummaries(list));
      previewsChanged();
      keepAwake(list.some((line) => line.status === 'working' || line.status === 'starting'));
    },
    // The light model's helpers are one switch: the guess at the next message is one of them.
    suggest: () => settings.get().lightModel,
    // None of Mozel's own agents may ask for tasks.
    door: () => null,
    // Below the browser, always.
    gentle: () => true,
    // A task an agent started ended a turn: the conversation that asked for it is told what it did (said when it rests).
    holds: (threadId) => behind.holds(threadId),
    // A resident's own words (who it is, the user's standing words, the projects).
    instructions: (thread) => (thread.resident ? residentInstructions(thread.title, thread.resident.soul, openProjects().map((project) => project.folder)) : pageChats?.ownerOf(thread.id) ? PAGE_CHAT_INSTRUCTIONS : ''),
    // A page's conversation is told the page with a question of the user's (main/page-chat.ts); no other conversation is.
    turnContext: (thread) => pageChats?.context(thread) ?? Promise.resolve(null),
    usage: (driver, report) => {
      usageOf.set(driver, mergeUsage(usageOf.get(driver), driver, report, Date.now()));
      send('agent:usage', [...usageOf.values()]);
    },
    background: (threadId, list) => void behind.reported(threadId, list),
    turnEnded: (thread, status) => {
      void behind.turnEnded(thread.id);
      const task = tasks.ofThread(thread.id);
      // A workflow's task: its answer goes to the workflow, which tells the conversation that asked once, at its end.
      // An eval's task: its case's check runs in its worktree now (main/evals.ts).
      if (task && evals.turnEnded(task.id, status)) return;
      if (task) {
        const ended = [...thread.entries].reverse().find((entry) => entry.kind === 'text' && entry.parent === null && entry.turn === thread.turns.at(-1)?.id);
        if (workflows.turnEnded(task.id, status, ended?.kind === 'text' ? ended.text : '', thread.turns.at(-1)?.error ?? null)) return;
      }
      if (status === 'interrupted') return;
      if (status === 'completed') previewTurnEnded(thread.id);
      // Its first turn ended: its agent names it, where nobody has (main/task-names.ts).
      if (task && status === 'completed') taskNames.turnEnded(task.id);
      if (!task?.askedBy || !agents.thread(task.askedBy)) return;
      const said = [...thread.entries].reverse().find((entry) => entry.kind === 'text' && entry.parent === null && entry.turn === thread.turns.at(-1)?.id);
      agents.report(task.askedBy, taskReport(task, status, said?.kind === 'text' ? said.text : '', thread.turns.at(-1)?.error ?? null));
      // The route back: what the child said at the end of its turn, in its team's record.
      const error = thread.turns.at(-1)?.error ?? null;
      teamLog.add({ lead: leadOf(task.askedBy), from: thread.id, to: [task.askedBy], kind: 'report', text: said?.kind === 'text' && said.text.trim() !== '' ? said.text : status === 'failed' ? `Stopped: ${error ?? 'its turn failed'}` : '(said nothing)' });
    },
    attention: (thread, why) => {
      if (threadWatched(thread.id)) return;
      // Who needs the user and what it waits on (shared/notify-words.ts); never a line of its output.
      const line = summaryOf(thread);
      const note = attentionNote(why, { cwd: line.cwd, presetId: line.presetId, driver: line.driver, ask: line.ask?.kind ?? null, title: line.title });
      notifier.onThread(thread.id, note.title, note.body, why === 'request' ? 'asks' : why === 'failed' ? 'failed' : 'done');
    },
  });
  await agents.load();
  // A live run of the keeper that no conversation's file names (Mozel went between starting it and writing its mark):
  // nobody knows where it stands, so it is stopped, and its turn waits as a cut one does.
  if (process.platform === 'darwin' && keeper.hasLiveRuns()) {
    void keeper
      .runs()
      .then(async ({ runs }) => {
        for (const run of runs) if (run.state === 'live' && agents.keptRun(run.thread) !== run.run) await keeper.call({ t: 'run.stop', run: run.run }).catch(() => undefined);
      })
      .catch((err: unknown) => console.warn('[keeper] its runs could not be looked at:', err instanceof Error ? err.message : err));
  }

  const { tasks } = createTaskManager({
    userData, settings, state, send, takeBackAll, recordings, wipeSignIns, pageMarks, sideWindows, pty, worktreesDir, scratchDir, endForGood,
    agentDrivers, secretAsks, behind, t3Tasks, agents, get projectVars() { return projectVars; }, get t3Branch() { return t3Branch; },
    get orcaBranch() { return orcaBranch; }, get schedules() { return schedules; }, get scoreNotes() { return scoreNotes; },
    get lentTerminals() { return lentTerminals; }, get lendTerminal() { return lendTerminal; }, get teamLog() { return teamLog; },
    get door() { return door; }, get closeItem() { return closeItem; }, get setUpWorktree() { return setUpWorktree; },
  });
  await tasks.load();
  const {
    evals, schedules, offeredProfiles, standsOf, openProjects, readOfTask, childTask, workflows, guides, reviews, stashes, drafts, pickup,
    onceAgentFor, scoreNotes, taskNames,
  } = createTaskServices({
    userData, settings, state, send, hosts, mozelAi, hostThread, scratchDir, projectOf, t3Tasks, agents, tasks,
    get launchInT3() { return launchInT3; }, get t3TaskSoon() { return t3TaskSoon; }, get door() { return door; },
  });
  const {
    lentTerminals, lendTerminal, terminalTools, teamLog, leadOf, childrenOf, teamTalkOn, teamTools, harnessThread, harnessOf, harnessDesk,
  } = createAgentLending({
    userData, settings, state, send, hosts, mozelAi, hostThread, hostFacts, hostSummary, pty, approvals, projectOf, agents, tasks, standsOf,
    get openCompanion() { return openCompanion; }, get projectThreads() { return projectThreads; },
  });
  /** The conversation a notification of the keeper's was pressed for (Mozel Alerts writes it, then opens Mozel). */
  const openAskedConversation = async (): Promise<void> => {
    const file = path.join(keeperDir, 'open.json');
    const raw = await readFile(file, 'utf8').catch(() => null);
    if (raw === null) return;
    await rm(file, { force: true }).catch(() => undefined);
    let asked: { thread?: unknown; at?: unknown } = {};
    try {
      asked = JSON.parse(raw) as typeof asked;
    } catch {
      return;
    }
    // Only a conversation Mozel has, and only a press of the last ten minutes.
    if (typeof asked.thread !== 'string' || typeof asked.at !== 'number' || Date.now() - asked.at > 10 * 60_000 || !agents.has(asked.thread)) return;
    const tab = state.findAgentItem(asked.thread);
    if (tab) state.activateItem(tab.id);
    front();
  };
  if (process.platform === 'darwin') app.on('did-become-active', () => void openAskedConversation());
  const { mozelOpsFor, door } = createDoor({
    userData, settings, state, windows, cur, send, hosts, asker, agentBrowser, conversationTitle, driving, takenOver, userHas, showStep, drivenBy,
    t3Caller, orcaCaller, tabs, pty, secretAsks, agents, tasks, offeredProfiles, standsOf, openProjects, readOfTask, childTask, workflows,
    terminalTools, teamLog, leadOf, teamTools, get createTerminal() { return createTerminal; }, get showBeside() { return showBeside; },
    get askToClose() { return askToClose; }, get createBoard() { return createBoard; },
  });
  await door.load();
  // Its second guard: no page of a web session reaches its port while it is open (main/sessions.ts).
  watchDoor(() => door.listening);
  /** The door is as its switch says: open or closed. The bridge's calls are answered while Mozel's tools are on. */
  const syncDoor = async (): Promise<void> => {
    const { door: open, t3Browser: bridge } = settings.get();
    door.setReach({ bridge });
    if (open) {
      await door.open().catch((error: unknown) => console.warn('[door] could not be opened:', error));
      // The door may open at another port than before: the bridge is written into the profile with the door's port of now.
      const reach = door.bridgeAccess();
      if (reach) await installBridge(reach, bridgePaths(userData)).catch((error: unknown) => console.warn('[door] the bridge for T3 Code’s agents could not be written:', error));
    } else await door.close();
  };
  void syncDoor();

  /**
   * The sessions each window's page says it shows (`term:in-view`): on its stage, not under a page that covers it
   * (Settings, the Wall), not moved to a window of its own; a split terminal tab's panes each.
   */
  const sessionsInView = new Map<string, Set<string>>();
  /** A window the user sees: Mozel's in front with it (or its palette) as the key window, not minimised. */
  const seenWindow = (win: BrowserWindow, alsoFocused?: () => boolean): boolean => !win.isDestroyed() && win.isVisible() && !win.isMinimized() && (win.isFocused() || alsoFocused?.() === true);
  /** The chrome pages that told an Inbox count for the Dock's badge (each told once when it goes). */
  const badgeSenders = new Set<number>();
  const notifier = new Notifier({
    settings: () => settings.get().notifications,
    inbox: (entries) => send('inbox:update', entries),
    isWatched: (sessionId) => {
      const terminal = state.findTerminalOf(sessionId);
      const item = terminal ?? state.findAgentItem(sessionId) ?? pageChatTab(sessionId, true);
      if (!item) return false;
      // A terminal moved to a window of its own is seen there, while that window is in front.
      const outside = terminal ? sideWindows.contents('terminal', terminal.id) : null;
      if (outside) {
        const win = BrowserWindow.fromWebContents(outside);
        return win !== null && seenWindow(win);
      }
      const chrome = windows.ofItem(item.id);
      if (!chrome || !seenWindow(chrome.win, () => chrome.parts?.overlay.isFocused() === true)) return false;
      // What the page says it shows; before it has said anything, the space's own: the tabs of its split, or the one in front.
      const told = sessionsInView.get(chrome.key);
      if (terminal && told) return told.has(sessionId);
      const space = state.getSpace(state.spaceShownIn(chrome.key) ?? '');
      const shown = space?.layout?.itemIds ?? (space?.activeItemId ? [space.activeItemId] : []);
      return shown.includes(item.id);
    },
    // How long a command must have run for its end to be told out of sight.
    commandMs: COMMAND_NOTICE_MS,
    reveal: (sessionId) => {
      const item = state.findTerminalOf(sessionId) ?? state.findAgentItem(sessionId);
      if (item) state.activateItem(item.id);
      // A pane of a split terminal tab: the keyboard goes to that pane.
      if (item?.kind === 'terminal' && item.panes) {
        const paneId = paneOfSession(item, sessionId);
        const panes = paneId ? withFocus(item, paneId) : null;
        if (panes) state.updateItem<TerminalItem>(item.id, { panes });
      }
      // A page's conversation: its page in front, with its panel beside it.
      const page = item ? undefined : pageChatTab(sessionId);
      if (page) {
        state.activateItem(page.id);
        void openPageChat(page.id, false);
      }
      // The notice was pressed to see it: a page that covers the stage (Settings, the Wall) steps aside.
      const shown = item ?? page;
      if (shown) windows.ofItem(shown.id)?.main.send('ui:command', { command: 'show-stage' });
      front();
    },
  });

  // The registrable site of a host, by Chromium's public suffix list: logins of one site are offered on its other hosts.
  const siteRules = new SiteRules();
  const passwords = new PasswordStore({ file: path.join(userData, 'passwords.json'), onChanged: () => send('pw:changed', { hosts: passwords.hosts() }), sites: siteRules });
  await passwords.load();
  /** Where the question above stands: beside the button that was pressed, when the chrome page named it. */
  let copyAbout: About = { at: 'window' };
  const { secrets, copiedNote, unlock, pageUrlOf, fillPassword, savePasswordFromPage, showPasswordMenu, cards } = createLoginTools({
    userData, uiScale, state, send, inWindow, confirmed, tabs, passwords, get autofill() { return autofill; }, get copyAbout() { return copyAbout; },
  });
  await cards.load();
  // The list under a page's login or card field stands in the window of the page's tab (each window has its view: makeWindow).
  let fillUp: FillView | null = null;
  const { autofillOffers } = wireAutofill({
    state, windows, cur, send, asker, tabs, siteRules, passwords, unlock, cards,
    get autofill() { return autofill; }, set autofill(value) { autofill = value; },
    get copyAbout() { return copyAbout; }, set copyAbout(value) { copyAbout = value; },
    get fillUp() { return fillUp; }, set fillUp(value) { fillUp = value; },
  });
  // (The keyboard going to a chrome page or a palette hides the list: wireWindow.)

  // Terminal items restored from disk get a fresh login shell in their old directory. Agent
  // commands are not re-launched automatically; the title tells the user what ran there.
  const shellPreset = settings.presets().find((p) => p.id === 'shell') ?? { id: 'shell', name: 'Shell', kind: 'shell' as const, command: '', args: [] };
  for (const item of state.listItems()) {
    if (item.kind !== 'terminal' || item.sessionId !== '') continue;
    try {
      const tmuxName = item.tmuxName && settings.get().terminal.persistSessions ? item.tmuxName : undefined;
      const session = pty.create({ preset: shellPreset, cwd: item.cwd || undefined, title: item.title, tmuxName });
      state.updateItem<TerminalItem>(item.id, { sessionId: session.id, tmuxName: session.tmux });
    } catch (err) {
      console.warn('[pty] could not restore terminal item:', err);
      state.closeItem(item.id);
      continue;
    }
    // Its other panes: each a shell in its own folder again, or its tmux session where sessions persist.
    const panes = state.getItem(item.id);
    if (panes?.kind !== 'terminal' || !panes.panes) continue;
    let restored: TerminalItem = panes;
    for (const pane of panes.panes.list) {
      if (pane.sessionId !== '') continue;
      try {
        const tmuxName = pane.tmuxName && settings.get().terminal.persistSessions ? pane.tmuxName : undefined;
        const session = pty.create({ preset: shellPreset, cwd: pane.cwd || undefined, title: item.title, tmuxName });
        restored = { ...restored, panes: { ...restored.panes!, list: restored.panes!.list.map((one) => (one.id === pane.id ? { ...one, sessionId: session.id, tmuxName: session.tmux } : one)) } };
      } catch (err) {
        console.warn('[pty] could not restore a terminal pane:', err);
        const patch = withoutPane(restored, pane.id);
        if (patch) restored = { ...restored, ...patch };
      }
    }
    state.updateItem<TerminalItem>(item.id, { sessionId: restored.sessionId, cwd: restored.cwd, tmuxName: restored.tmuxName, panes: restored.panes ?? null });
  }
  // A task's tab has a session again (a shell in its folder; its agent itself where sessions persist): the task is told.
  // The tab is where a task is found: one that was never made is let go, one whose tab is gone gets a tab again.
  for (const task of tasks.kept()) {
    if (task.phase !== 'ready') {
      void tasks.archive(task.id, true);
      continue;
    }
    // A settled conversation has no tab on purpose: it stands on its project's shelf.
    if (task.threadId && agents.thread(task.threadId)?.settled != null) continue;
    const tab = task.tabId ? state.getItem(task.tabId) : undefined;
    if (task.threadId) {
      // Its agent is a conversation: the tab shows it again. One whose file is gone begins anew in the task's folder.
      try {
        const threadId = agents.has(task.threadId) ? task.threadId : agents.create({ presetId: task.presetId, cwd: task.folder, title: task.title }).id;
        const shown = tab?.kind === 'agent' ? tab : state.findAgentItem(task.threadId);
        if (shown) {
          if (shown.threadId !== threadId) state.updateItem<AgentItem>(shown.id, { threadId });
          tasks.adoptThread(task.id, shown.id, threadId);
        } else {
          const made = state.createAgentItem({ threadId, title: task.title, presetId: task.presetId, cwd: task.folder }, { background: true });
          state.addToGroup(made.id, state.projectGroup(task.root, path.basename(task.root)).id);
          tasks.adoptThread(task.id, made.id, threadId);
        }
        continue;
      } catch (err) {
        // The preset is gone, or runs in a terminal now: the task gets a shell in its folder, as below.
        console.warn('[tasks] could not give a task its conversation again:', err);
      }
    }
    if (tab?.kind === 'terminal') {
      if (tab.sessionId !== '') tasks.adopt(task.id, tab.id, tab.sessionId);
      continue;
    }
    try {
      const session = pty.create({ preset: shellPreset, cwd: task.folder, title: task.title });
      const item = state.createTerminalItem({ sessionId: session.id, title: task.title, presetId: session.presetId, cwd: session.cwd, tmuxName: session.tmux }, { background: true });
      state.addToGroup(item.id, state.projectGroup(task.root, path.basename(task.root)).id);
      tasks.adopt(task.id, item.id, session.id);
    } catch (err) {
      console.warn('[tasks] could not give a task its tab again:', err);
    }
  }

  // A conversation's tab without its conversation shows nothing: it goes. A conversation no task and no tab names is let go.
  for (const item of state.listItems()) if (item.kind === 'agent' && !agents.has(item.threadId) && !hosts.isHosted(item.threadId)) state.closeItem(item.id);
  for (const line of agents.list()) if (!tasks.ofThread(line.id) && !state.findAgentItem(line.id)) void agents.remove(line.id);

  let t3Placed: Set<string> | null = null;
  /** The right sidebar's Archived told again (set once it is defined below). */
  let archiveAreaSoon: () => void = () => undefined;
  const {
    t3Settling, syncT3Items, quickBeginning, placedKey, t3PinsFollow, t3Changed, t3Side, t3, orca, bots, settleT3, t3Said, archiveT3, deleteT3,
    markUnreadT3, bringBackT3, showT3Thread,
  } = createHostLinks({
    userData, settings, state, send, hosts, hostSummary, refreshT3Marks, confirmed, keptSignIns, wipeSignIns, onRight, keepAwake, scratchDir,
    orcaScratchDir, threadWatched, t3Tasks, allSummaries, agents, tasks, notifier, get pageChats() { return pageChats; },
    get boardChats() { return boardChats; }, get launchInT3() { return launchInT3; }, set launchInT3(value) { launchInT3 = value; },
    get t3TaskSoon() { return t3TaskSoon; }, set t3TaskSoon(value) { t3TaskSoon = value; }, get t3Branch() { return t3Branch; },
    get t3Placed() { return t3Placed; }, set t3Placed(value) { t3Placed = value; }, get archiveAreaSoon() { return archiveAreaSoon; },
    get closeItem() { return closeItem; },
  });

  // The colour scheme follows each window's space and the Appearance settings: every chrome page of a window (its page,
  // its palette, its ask views, its list under a field) is told when what it is made from changes; little windows and
  // side windows follow the window in use.
  let announcedScheme = JSON.stringify(schemeChoice());
  const announceScheme = (): void => {
    for (const chrome of windows.all()) {
      const choice = schemeOf(chrome.key);
      const key = JSON.stringify(choice);
      if (key === chrome.announced) continue;
      chrome.announced = key;
      chrome.main.setColours(windowColours(choice, nativeTheme.shouldUseDarkColors));
      chrome.main.send('scheme:changed', choice);
      chrome.parts?.overlay.webContents.send('scheme:changed', choice);
      for (const [id, view] of askViews) if (windows.ofContents({ id }) === chrome) view.send('scheme:changed', choice);
      chrome.parts?.fillView.send('scheme:changed', choice);
    }
    const choice = schemeChoice();
    const key = JSON.stringify(choice);
    if (key === announcedScheme) return;
    announcedScheme = key;
    // The send picker is one view that goes to the window of the page it is opened for: it follows the window in use.
    sendPicker.send('scheme:changed', choice);
    little.setScheme(choice);
    sideWindows.setScheme(choice);
  };

  /** Is this tab's page in view in the window that shows its space? */
  const inViewAnywhere = (itemId: string): boolean => {
    const space = state.spaceOfItem(itemId);
    if (!space || state.windowShowing(space.id) === null) return false;
    return space.activeItemId === itemId || (space.layout?.itemIds.includes(itemId) ?? false);
  };
  // A space or a tab another window shows was asked for in this one: that window comes forward instead (main/state.ts).
  state.on('raise', (key: string) => {
    const chrome = windows.get(key);
    if (!chrome || chrome.win.isDestroyed()) return;
    windows.noteFront(key);
    if (chrome.win.isMinimized()) chrome.win.restore();
    chrome.win.show();
    chrome.win.focus();
  });
  let lastSelected: number | null = null;
  state.on('change', (snapshot: AppStateSnapshot) => {
    announceScheme();
    // A page's question shows while its page is in view: another tab came forward, or a pane closed.
    asker.refresh();
    // A space that went (a private window closed) takes ⌘T's kept text with it.
    for (const spaceId of paletteDrafts.keys()) if (!state.getSpace(spaceId)) paletteDrafts.delete(spaceId);
    let moved = false;
    for (const chrome of windows.all()) {
      const spaceId = state.spaceShownIn(chrome.key);
      const space = spaceId ? state.getSpace(spaceId) : undefined;
      chrome.main.setTitle(windowTitle(space));
      // Another space in this window: ⌘T's kept text of the one before is no longer drawn in its palette.
      chrome.parts?.overlay.showsSpace(spaceId ?? null);
      // The palette is a prompt for "what next": once something else becomes active in its window, it is done.
      const activeId = space?.activeItemId ?? null;
      if (activeId === chrome.lastActiveId) continue;
      chrome.lastActiveId = activeId;
      moved = true;
      // Another tab in front: the list under a field in that window goes, and so does the send picker.
      if (fillUp !== null && fillUp === chrome.parts?.fillView) autofill?.hideList();
      // (Not for the empty pane ⌘D made and opened the palette for: that change is the palette's own.)
      if (chrome.parts?.overlay.isVisible() && activeId !== splitAsk?.itemId) chrome.parts.overlay.hide();
    }
    if (moved) sendPicker.close('elsewhere');
    // An offer whose page is out of sight goes with it.
    if (moved) for (const [itemId, held] of autofillOffers) if (!inViewAnywhere(itemId)) asker.cancel(held.id);
    // Extensions hear which tab is in front (chrome.tabs.onActivated; a button's state can differ by tab): the window in use's.
    const frontTab = tabs.activeContents();
    if (frontTab && frontTab.id !== lastSelected) {
      lastSelected = frontTab.id;
      extensionApi.selectTab(frontTab);
    }
    // Favorites borrow the live title and favicon of a tab showing the same URL.
    for (const favorite of state.allFavorites()) {
      // A page's tile only: a split or a folder has no address, and an empty tab has none either.
      if (favorite.split || favorite.folder || favorite.url === '') continue;
      const live = Object.values(snapshot.items).find((i): i is WebItem => i.kind === 'web' && i.url === favorite.url);
      if (live && ((live.title && live.title !== favorite.title) || (live.favicon && live.favicon !== favorite.favicon))) {
        state.updateFavorite(favorite.id, { title: live.title || favorite.title, favicon: live.favicon ?? favorite.favicon });
      }
    }
    send('state:update', snapshot);
    // A conversation's or a terminal's own window closes with its tab, and takes its title.
    sideWindows.follow('conversation', new Map(Object.values(snapshot.items).flatMap((item) => (item.kind === 'agent' ? [[item.id, item.title] as const] : []))));
    sideWindows.follow('terminal', new Map(Object.values(snapshot.items).flatMap((item) => (item.kind === 'terminal' ? [[item.id, item.title] as const] : []))));
    tabs.onStateChanged();
    saver.schedule(saveState);
  });

  /**
   * ⌘D: the pane in front is split, an empty tab on its right, and the palette opens for it ("this tab"): an address or
   * a search opens in that pane, an open tab or a new one chosen there takes the pane's place. Closed with nothing
   * chosen, the empty pane goes again. At the most panes a split holds, a toast says so and nothing changes.
   */
  let splitAsk: { itemId: string; chosen: boolean } | null = null;
  const {
    presetById, terminalCwd, projectFolder, newTerminalHere, createTerminal, showBeside, tidyActiveSplit, arrangeActiveSplitNext, openCompanion,
    openExternalTab, togglePictureInPicture, cyclePane, openSession, setTheme, uiCommand, openSettingsAt, showLens, splitRight, endSplitAsk,
    settleSplitAsk,
  } = createStageCommands({
    settings, state, cur, send, inWindow, tabs, pty, get splitAsk() { return splitAsk; }, set splitAsk(value) { splitAsk = value; },
    get showPalette() { return showPalette; }, get closeItem() { return closeItem; },
  });

  const { showPalette, reopenClosedEntry, runPaletteAction } = createPaletteActions({
    settings, history, state, cur, send, asker, paletteDrafts, openInNewTab, favoriteTab, bookmarkTab, openFavorite, setLayout, openArrangement,
    agentTarget, pageMarks, tabs, savePdf, capturePageToFile, overlay, secrets, copiedNote, fillPassword, savePasswordFromPage, bringBackT3,
    newTerminalHere, createTerminal, tidyActiveSplit, openExternalTab, togglePictureInPicture, setTheme, uiCommand, showLens, splitRight,
    settleSplitAsk, get splitAsk() { return splitAsk; }, get askToClose() { return askToClose; }, get settleItem() { return settleItem; },
    get bringBack() { return bringBack; }, get openBookmark() { return openBookmark; }, get createBoard() { return createBoard; },
    get runOwnScript() { return runOwnScript; }, get newChat() { return newChat; }, get beginChat() { return beginChat; },
    get openPageChat() { return openPageChat; }, get newWindow() { return newWindow; }, get newPrivateWindow() { return newPrivateWindow; },
  });

  const {
    closeItem, splitTerminal, addShell, showShells, closeTerminalPane, frontTerminal, letConversationGo, askToClose, putAway, settleItem,
    runOnSettle, setUpWorktree, settledOf, bringBack, settledMenu, archivedMenu, unarchiveThread, deleteArchivedThread,
  } = createClosing({
    settings, state, send, hosts, confirmed, takeBackAll, recordings, wipeSignIns, pageMarks, tabs, ownRuns, pty, endForGood, secretAsks, behind,
    agents, tasks, schedules, scoreNotes, lentTerminals, lendTerminal, teamLog, door, shellPreset, t3Settling, settleT3, t3Said, archiveT3,
    bringBackT3, showT3Thread, presetById, get sendArchiveArea() { return sendArchiveArea; }, get keepQuickAtTile() { return keepQuickAtTile; },
  });

  const {
    nameOfProject, projectRootOfThread, intoTray, intoTrayOf, keepTrays, archiveProject, unarchiveProject, deleteArchivedProject, retiredFile,
    retiredFolders, archiveArea, sendArchiveArea,
  } = createProjectArchive({
    userData, settings, state, send, hosts, hostThread, confirmed, agents, placedKey, t3Changed, t3Said, get t3Placed() { return t3Placed; },
    get archiveAreaSoon() { return archiveAreaSoon; }, set archiveAreaSoon(value) { archiveAreaSoon = value; },
  });

  const { askToCloseAll, openConversation, keepQuickAtTile, backAmongQuick, openUrl } = createConversationOpening({
    settings, state, send, broker, tabs, agents, tasks, askToClose, bringBack,
  });

  // What an extension may do with tabs (chrome.tabs, chrome.windows): open an address a tab may
  // show (the web, or a page of a loaded extension; never in a private space, where extensions
  // do not run), bring a tab to the front, close one.
  forExtensions.createTab = (url, active) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    const web = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    if (state.getActiveSpace().private || (web ? decideNavigation(parsed.href).action !== 'allow' : !extensions.isAllowedUrl(parsed.href))) return null;
    const item = state.createWebItem('', { background: !active });
    tabs.navigate(item.id, parsed.href);
    return tabs.contentsFor(item.id);
  };
  forExtensions.selectTab = (contents) => {
    const itemId = tabs.itemIdFor(contents);
    if (itemId && state.getItem(itemId)) state.activateItem(itemId);
  };
  forExtensions.closeTab = (contents) => {
    const itemId = tabs.itemIdFor(contents);
    if (itemId && state.getItem(itemId)) closeItem(itemId);
  };
  // Tabs that were there before (none at a start; a reload of the chrome leaves them).
  for (const contents of tabs.allContents()) extensionApi.addTab(contents);

  const {
    permissionsFor, spaceTargets, favoriteToSpace, bookmarkToSpace, folderToSpace, removeSpace, showFavoriteMenu, hostOfRoot, groupOfRoot,
    pinboardItems, openPinboardEntry, showPinboardMenu, showItemMenu,
  } = createSidebarMenus({
    state, windows, send, orderItems, hosts, hostSummary, inWindow, broker, openInNewTab, favoriteTab, bookmarkTab, openFavorite, privateSessions,
    tabs, pty, agents, tasks, t3Said, archiveT3, deleteT3, markUnreadT3, openCompanion, openExternalTab, closeItem, askToClose, settleItem,
    bringBack, askToCloseAll, backAmongQuick, get byHand() { return byHand; },
  });

  // A tab's renderer that went is counted in the crash log too (the chrome page's is, above; nothing of the page is written).
  app.on('render-process-gone', (_event, contents, details) => {
    if (details.reason === 'clean-exit' || contents.session === chromeSes) return;
    crash.record('tab-renderer-gone', `${details.reason} (exit ${details.exitCode})`);
  });

  // ----- IPC ---------------------------------------------------------------------

  const router = new IpcRouter((contents) => windows.isTrusted(contents));
  // A window's page acts on its own window's space (docs/SECURITY.md, "Windows"): a call that names a tab, a split, a
  // folder or a space another window shows is refused; the rest runs as that window's.
  router.setAround((channel, request, sender, run) => {
    const chrome = windows.ofContents(sender);
    if (!chrome) return run();
    const why = refusal(channel, request, {
      own: state.spaceShownIn(chrome.key),
      spaceOfItem: (itemId) => state.spaceOfItem(itemId)?.id ?? null,
      spaceOfSplit: (splitId) => state.listSpaces().find((space) => space.splits.some((split) => split.id === splitId))?.id ?? null,
      spaceOfGroup: (groupId) => state.listSpaces().find((space) => space.groups.some((group) => group.id === groupId))?.id ?? null,
      shownElsewhere: (spaceId) => {
        const key = state.windowShowing(spaceId);
        return key !== null && key !== chrome.key;
      },
    });
    if (why) {
      console.warn(`[ipc] refused ${channel} from window ${chrome.key}: it names what another window shows`);
      throw new Error(why);
    }
    // While a sheet's call runs (its synchronous part, where menus are popped), its menus stand on the sheet.
    const sheets = chrome.parts?.sheets;
    const before = callFromSheet;
    callFromSheet = sheets ? ([sheets.left, sheets.right].find((one) => one.isMade() && one.webContents.id === sender.id) ?? null) : null;
    try {
      return windows.within(chrome.key, run);
    } finally {
      callFromSheet = before;
    }
  });
  let applyMenu = (): void => undefined;

  const { setRecording } = registerSettingsHandlers({
    userData, crash, settings, history, state, webSes, windows, cur, send, hosts, openDialog, asker, broker, siteIcons, blocker, autofill, tabs,
    applySummon, keepAwake, pty, scratchDir, keeperConfig, agents, syncDoor, passwords, secrets, copiedNote, unlock, pageUrlOf, fillPassword,
    showPasswordMenu, cards, announceScheme, openSettingsAt, router, get previewsChanged() { return previewsChanged; },
    get copyAbout() { return copyAbout; }, set copyAbout(value) { copyAbout = value; }, get applyMenu() { return applyMenu; },
    get sweepClear() { return sweepClear; }, get notesDir() { return notesDir; }, get updater() { return updater; },
    get fromChromePage() { return fromChromePage; }, extensions,
  });
  const { byHand, bookmarkGroup, menuSymbol } = registerSidebarHandlers({
    settings, uiScale, history, state, windows, send, hosts, inWindow, openDialog, blocker, agentTarget, tabs, savePdf, capturePageToFile,
    sideWindows, pty, agents, tasks, onceAgentFor, badgeSenders, notifier, projectFolder, newTerminalHere, openSession, uiCommand, showPalette,
    splitTerminal, addShell, showShells, closeTerminalPane, askToClose, unarchiveThread, deleteArchivedThread, nameOfProject, keepTrays,
    archiveProject, unarchiveProject, deleteArchivedProject, archiveArea, askToCloseAll, openUrl, removeSpace, hostOfRoot, openPinboardEntry,
    showPinboardMenu, showItemMenu, router, get popupAt() { return popupAt; }, get createBoard() { return createBoard; },
  });

  const { sweepClear } = startSweeps({
    settings, state, send, pageMarks, tabs, agents, tasks, door, closeItem, runOnSettle, keepTrays,
  });
  const { openFavoriteAnywhere, openBookmark, openBookmarkAnywhere, popupAt } = registerBookmarkHandlers({
    uiScale, state, send, inWindow, confirmed, openInNewTab, openAtHome, openFavorite, openArrangement, openSavedFolder, tabs, agents,
    openExternalTab, togglePictureInPicture, closeItem, openConversation, keepQuickAtTile, backAmongQuick, spaceTargets, favoriteToSpace,
    bookmarkToSpace, folderToSpace, showFavoriteMenu, router, byHand,
  });

  registerContextMenuHandlers({
    stateFile, settings, state, cur, send, orderItems, projectIcons, iconsView, rightOrder, openDialog, saveDialog, confirmed, favoriteTab,
    bookmarkTab, nowPlaying, tabs, savePdf, openCompanion, showPalette, askToClose, settledOf, settledMenu, archivedMenu, archiveProject, openUrl,
    removeSpace, hostOfRoot, pinboardItems, router, bookmarkGroup, popupAt,
    get stateFrozen() { return stateFrozen; }, set stateFrozen(value) { stateFrozen = value; },
  });

  const { pressExtension } = registerStageHandlers({
    settings, uiScale, scaleRect, state, cur, send, inWindow, openDialog, asker, broker, openPathFromTerminal, extensions, extensionApi,
    listExtensions, blocker, tabs, overlay, extPopup, pty, permissionsFor, router, popupAt,
    get fromChromePage() { return fromChromePage; },
  });
  const { notesDir, createBoard } = registerBoardHandlers({
    userData, settings, state, cur, send, saveDialog, front, recordings, openPathFrom, tabs, sideWindows, little, openExternal, agents, tasks,
    router,
  });
  // The feed is read by Mozel first (what version is on its way, docs/RELEASE.md), then by Squirrel: https only, once a check.
  const fetchFeed = async (url: string): Promise<unknown> => {
    const response = await net.fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`feed answered ${response.status}`);
    return response.json();
  };
  // A developer's feed for this run (docs/RELEASE.md): read here only, never from a page or a setting.
  const overrideFeed = process.env['MOZEL_UPDATE_FEED'] ?? null;
  const updater = new Updater({
    notify: (message) => send('toast', { message }),
    onStatus: (status) => send('update:status', status),
    version: app.getVersion(),
    stableFeed,
    overrideFeed,
    fetchFeed,
  });
  updater.configure(settings.get().updates);
  router.handle('update:status', () => updater.current());
  router.handle('update:check', () => updater.check());
  // Restarting for an update is a quit like any other: asked while agents work or files are unsaved, everything put
  // away, the conversations cut off marked to go on; only then is the update installed. Squirrel's own restart closes
  // the windows first, and a window's close is a quit of Mozel's, so that path would never reach the install.
  let updateOnQuit = false;
  router.handle('update:install', () => {
    if (updater.current().phase !== 'ready') return;
    updateOnQuit = true;
    app.quit();
  });
  registerPaletteHandlers({
    settings, scaleRect, history, state, windows, cur, openDialog, asker, paletteDrafts, dropPaletteDraft, broker, siteIcons, autofill, tabs,
    overlay, t3, agents, tasks, passwords, pageUrlOf, showPalette, runPaletteAction, router,
  });

  const { fromChromePage } = registerTerminalHandlers({
    settings, state, windows, cur, askViews, asker, downloads, pty, agents, lentTerminals, lendTerminal, sessionsInView, presetById, terminalCwd,
    createTerminal, splitTerminal, addShell, showShells, closeTerminalPane, router, popupAt,
  });

  const { hostKeys, pulls, linear, jira } = registerTaskHandlers({
    userData, settings, state, send, hosts, asker, confirmed, openInNewTab, pty, scratchDir, t3, launchInT3, t3Tasks, agents, tasks, openProjects,
    t3Changed, t3Side, orca, terminalCwd, router, popupAt, get t3Branch() { return t3Branch; }, set t3Branch(value) { t3Branch = value; },
    get orcaBranch() { return orcaBranch; }, set orcaBranch(value) { orcaBranch = value; }, get vaults() { return vaults; },
  });
  registerPageHandlers({
    userData, settings, uiScale, state, windows, mozelAi, inWindow, systemRefused, agentTarget, pageMarks, chromeTones, rightRows, sendPicker,
    openPicker, openBoardPicker, tabs, sideWindows, agents, tasks, door, settleItem, settledOf, bringBack, settledMenu, router, popupAt,
    get mayListen() { return mayListen; }, set mayListen(value) { mayListen = value; }, get pageChats() { return pageChats; },
    get boardChats() { return boardChats; },
  });
  registerBridgeHandlers({
    userData, settings, state, send, confirmed, pty, tasks, schedules, drafts, pickup, putAway, router, get projectVars() { return projectVars; },
  });

  registerHostHandlers({
    settings, state, send, hosts, asker, confirmed, pageRoots, frameRoots, keepFrame, openInNewTab, tabs, t3, t3Branch, orcaBranch, allSummaries,
    agents, tasks, orca, bots, archiveT3, deleteT3, markUnreadT3, showT3Thread, showBeside, intoTray, openUrl, router,
    get pageChats() { return pageChats; }, get boardChats() { return boardChats; },
  });
  registerScoreHandlers({
    state, send, hosts, hostThread, hostFacts, openDialog, confirmed, pty, agents, tasks, scoreNotes, teamLog, childrenOf, teamTalkOn, groupOfRoot,
    router, menuSymbol, popupAt,
  });
  const { suggesterOf, projectNamed } = registerProjectDayHandlers({
    userData, settings, state, send, mozelAi, openPathFrom, agents, tasks, onceAgentFor, scoreNotes, showBeside, router,
  });
  // The conversations the last quit cut off wait for their Go on (the engine starts nothing by itself); the record of
  // them is let go once the window is there.
  const goOnAfterQuit = (): void =>
    void agents.goOnAfterQuit(false, GO_ON_AFTER_CLOSE).catch((err: unknown) => console.warn('[agents] going on after the quit failed:', err instanceof Error ? err.message : err));
  if (firstWindow.win.webContents.isLoading()) firstWindow.win.webContents.once('did-finish-load', goOnAfterQuit);
  else goOnAfterQuit();
  // Migrations of older profiles: what Mozel's retired engine left, and host-less folders older builds archived (a
  // host-less folder on the left is an ordinary folder, with no Archive). Each runs once per profile; a note in the profile
  // says it ran, also when it found nothing. A folder that holds only what the engine left (nothing a user could open) is
  // retired: recorded in `retired-folders.json` and not shown on the left. Nothing is closed or deleted, and removing that
  // record brings the folders back. A host-less folder archived under Mozel's own mark is retired the same way when it
  // holds only the engine's leftovers, else unarchived back to the left.
  const tidyOldFolders = (): void => {
    const engineOnly = new Map(oldEngineFolders(state.listSpaces(), (id) => state.getItem(id) ?? undefined, tasks.list()).map((one) => [one.root, one.name]));
    let changed = false;
    const tidied = path.join(userData, 'tidied-old-folders');
    if (!existsSync(tidied)) {
      const found = [...engineOnly].filter(([root]) => !state.isProjectArchived(root, null) && !retiredFolders.some((one) => one.root === root));
      for (const [root, name] of found) retiredFolders.push({ root, name, at: Date.now(), why: 'engine' });
      if (found.length > 0) changed = true;
      void writeFile(tidied, `${new Date().toISOString()} ${found.length}\n`).catch(() => undefined);
    }
    const migrated = path.join(userData, 'hostless-unarchived');
    if (!existsSync(migrated)) {
      let retired = 0;
      let back = 0;
      for (const mark of state.listArchivedProjects().filter((one) => one.hostId === null)) {
        state.unarchiveProject(mark.root, null);
        changed = true;
        if (engineOnly.has(mark.root) && !retiredFolders.some((one) => one.root === mark.root)) {
          retiredFolders.push({ root: mark.root, name: mark.name, at: mark.archivedAt, why: 'archived' });
          retired += 1;
        } else back += 1;
      }
      void writeFile(migrated, `${new Date().toISOString()} retired ${retired} back ${back}\n`).catch(() => undefined);
    }
    if (!changed) return;
    void writeJsonFileAtomic(retiredFile, { folders: retiredFolders }).catch((error: unknown) => console.warn('[tidy] the retired folders could not be kept:', error instanceof Error ? error.message : error));
    sendArchiveArea();
  };
  if (firstWindow.win.webContents.isLoading()) firstWindow.win.webContents.once('did-finish-load', () => setTimeout(tidyOldFolders, 1500));
  else setTimeout(tidyOldFolders, 1500);
  // Opened by a press on one of the keeper's notifications: at that conversation.
  if (process.platform === 'darwin') void openAskedConversation();
  const { projectThreads } = registerAgentHandlers({
    settings, state, diagrams, diagramVarsTaken, send, hosts, hostThread, openDialog, asker, confirmed, agentBrowser, driving, takenOver, lendChain,
    keptSignIns, setKeepSignIns, pageJpeg, tabs, floating, takeFrontWindow, pty, secretAsks, behind, projectOf, usageOf, t3, launchInT3, agents,
    tasks, evals, workflows, guides, reviews, stashes, taskNames, lentTerminals, lendTerminal, harnessThread, harnessOf, harnessDesk, router,
    popupAt, hostKeys, pulls, linear, jira, suggesterOf, projectNamed,
  });
  const { vaults, projectScripts, runScript, runOwnScript, newChat, beginChat } = registerAgentToolHandlers({
    userData, settings, state, diagrams, diagramVarsTaken, send, hosts, mozelAi, hostThread, hostFacts, inWindow, saveDialog, pageRoots,
    openInNewTab, pasteToTerminal, openPathFrom, openBeside, pty, worktreesDir, scratchDir, orcaScratchDir, secretAsks, behind, agentLogs,
    launchInT3, agents, tasks, schedules, openProjects, lentTerminals, syncT3Items, quickBeginning, showT3Thread, createTerminal, showBeside,
    openCompanion, nameOfProject, projectRootOfThread, intoTrayOf, router,
    get projectVars() { return projectVars; }, set projectVars(value) { projectVars = value; },
  });

  registerPreviewHandlers({
    settings, state, send, openBeside, pty, endForGood, projectOf, projectVars, agents, tasks, createTerminal, closeItem, router,
    get previewsChanged() { return previewsChanged; }, set previewsChanged(value) { previewsChanged = value; },
    get previewTurnEnded() { return previewTurnEnded; }, set previewTurnEnded(value) { previewTurnEnded = value; },
  });

  router.handle('fido:opened', ({ link, ok, reason }, { sender }) => keyLinks.opened(sender, link, ok, reason));
  router.handle('fido:input', ({ link, data }, { sender }) => keyLinks.input(sender, link, data));
  router.assertComplete();
  // The rules of tasks that come again are read last: one that is due makes its task at once, with everything there for it.
  void schedules.load().catch((error: unknown) => console.warn('[schedules] could not be read:', error));
  // Workflows kept from before: one that was running goes on where it was (its conversations are there by now).
  void workflows.load().catch((error: unknown) => console.warn('[workflows] could not be read:', error));
  void guides.load().catch((error: unknown) => console.warn('[guides] could not be read:', error));
  void reviews.load().catch((error: unknown) => console.warn('[reviews] could not be read:', error));
  void scoreNotes.load().catch((error: unknown) => console.warn('[score notes] could not be read:', error));
  void teamLog.load().catch((error: unknown) => console.warn('[team log] could not be read:', error));
  void drafts
    .load()
    .then(() => {
      send('drafts:update', drafts.all());
    })
    .catch((error: unknown) => console.warn('[drafts] could not be read:', error));

  const { applyMenuNow, refreshMenuSoon } = createAppMenu({
    crash, settings, history, state, windows, cur, send, front, asker, openInNewTab, toggleFavoriteForActive, setLayout, extensions, forExtensions,
    tabs, overlay, keeperOn, tasks, newTerminalHere, createTerminal, showBeside, tidyActiveSplit, arrangeActiveSplitNext,
    togglePictureInPicture, cyclePane, uiCommand, openSettingsAt, showLens, splitRight, showPalette, reopenClosedEntry, splitTerminal, addShell,
    closeTerminalPane, frontTerminal, askToClose, openFavoriteAnywhere, openBookmarkAnywhere, pressExtension, createBoard, updater, projectScripts,
    runScript, runOwnScript, get buttonsShown() { return buttonsShown; }, get openPlainWindow() { return openPlainWindow; }, get openPageChat() { return openPageChat; },
    get stopAgentsOnQuit() { return stopAgentsOnQuit; }, set stopAgentsOnQuit(value) { stopAgentsOnQuit = value; },
    get askToCloseWindow() { return askToCloseWindow; }, get openWindowNow() { return openWindowNow; }, get newWindow() { return newWindow; },
    get newPrivateWindow() { return newPrivateWindow; },
  });
  applyMenu = applyMenuNow;
  applyMenu();
  menuChanged = refreshMenuSoon;
  state.on('change', refreshMenuSoon);
  state.on('change', () => nowPlaying.stateChanged());
  state.on('change', t3PinsFollow);
  // What a tile or a pinned row says while its thing is away is its name as it was last seen.
  state.on('change', () => {
    for (const entry of state.listPinboard()) {
      const now = entry.ref.kind === 'conversation' ? state.findAgentItem(entry.ref.threadId)?.title : groupOfRoot(entry.ref.root)?.name;
      if (now) state.renamePinboardEntry(entry.id, now);
    }
  });
  history.onChange(refreshMenuSoon);

  const { openPageChat } = wirePageChats({
    state, send, hosts, mozelAi, hostThread, hostFacts, pageJpeg, pageMarks, tabs, scratchDir, agents, tasks, door, t3Changed, letConversationGo,
    get pageChats() { return pageChats; }, set pageChats(value) { pageChats = value; },
    get boardChats() { return boardChats; }, set boardChats(value) { boardChats = value; }, get keepBoards() { return keepBoards; },
  });

  // ----- lifecycle ---------------------------------------------------------------

  let quitting = false;
  /** Quit and Stop Agents: the keeper's runs end with the rest (set by the menu's command, read by the quit). */
  let stopAgentsOnQuit = false;
  const { keepBoards, askToCloseWindow, openWindowNow, newWindow, newPrivateWindow } = createWindowLifecycle({
    crash, state, saver, saveState, windows, cur, schemeOf, askViews, confirmed, makeWindow, firstWindow, tabs, pty, agents, showPalette, closeItem,
    removeSpace, setRecording, refreshMenuSoon,
    get openPlainWindow() { return openPlainWindow; }, set openPlainWindow(value) { openPlainWindow = value; }, get autofill() { return autofill; },
    get fillUp() { return fillUp; }, set fillUp(value) { fillUp = value; }, get quitting() { return quitting; },
  });
  // The Dock's icon, with no window open: a window comes back on the space the last one showed, as browsers do.
  windowHooks.activate = () => {
    if (windows.all().length === 0) openPlainWindow();
    else front();
  };
  windowHooks.secondInstance = () => void front();
  // The other windows of the last run, in the order they were opened (the last one ends in front).
  for (const saved of restoring.slice(1)) openWindowNow({ spaceId: saved.spaceId, madeHere: saved.made, bounds: onScreen(saved.bounds) });
  // Links from other apps open once every window of this start has shown (until then they wait in main/external.ts): a
  // window shown after a link's little window stands in front of it, and takes the keyboard (at a cold start with a
  // link the first window would cover it). A window that never shows holds them 10 s.
  const shownOnce = (win: BrowserWindow): Promise<void> =>
    win.isDestroyed() || win.isVisible()
      ? Promise.resolve()
      : new Promise((resolve) => {
          // After the window's own `ready-to-show` (main/window.ts), which shows it and gives it the keyboard.
          win.once('ready-to-show', () => resolve());
          win.once('closed', () => resolve());
          setTimeout(resolve, 10_000);
        });
  void Promise.all(windows.all().map((chrome) => shownOnce(chrome.win))).then(() => setExternalUrlHandler(openExternal));
  app.on('before-quit', (event) => {
    if (quitting) return;
    quitting = true;
    event.preventDefault();
    void (async () => {
      const left = await keepBoards();
      const quitWord = updateOnQuit ? 'Restart Mozel to Update?' : 'Quit Mozel?';
      if (left > 0 && !(await confirmed(destroyQuestion({ icon: 'file', title: quitWord, detail: `${left} ${left === 1 ? 'board could' : 'boards could'} not be written: the last change may be lost.`, deed: updateOnQuit ? 'Restart Without Saving' : 'Quit Without Saving' }), { at: 'window' }))) {
        quitting = false;
        updateOnQuit = false;
        return;
      }
      // An agent in the middle of a turn is cut off by quitting: asked first, and told whether it goes on when Mozel
      // opens again. A conversation whose program runs in the keeper is not cut by a quit: it is not counted, unless all
      // are stopped.
      const working = (stopAgentsOnQuit ? agents.working() : agents.cutByQuit()).length;
      if (working > 0) {
        const after = 'Each one waits for Go on when Mozel opens again.';
        const question = destroyQuestion({ icon: 'power', title: quitWord, detail: `${working === 1 ? 'An agent is' : `${working} agents are`} in the middle of a turn: ${updateOnQuit ? 'restarting' : 'quitting'} cuts ${working === 1 ? 'it' : 'them'} off. ${after}`, deed: updateOnQuit ? 'Restart' : 'Quit' });
        if (!(await confirmed(question, { at: 'window' }))) {
          quitting = false;
          updateOnQuit = false;
          stopAgentsOnQuit = false;
          return;
        }
      }
      // Where every window stands now, for the next start (a move a moment ago may not have been heard yet).
      for (const chrome of windows.all()) if (!chrome.win.isMinimized() && !chrome.win.isFullScreen()) state.setWindowBounds(chrome.key, chrome.win.getNormalBounds());
      saver.schedule(saveState);
      await saver.flush();
      await history.flush();
      await tasks.flush();
      await schedules.shutdown();
      await workflows.shutdown();
      await guides.shutdown();
      await reviews.shutdown();
      await scoreNotes.shutdown();
      await teamLog.shutdown();
      await drafts.shutdown();
      await stashes.shutdown();
      await door.shutdown();
      // What agents left running goes with the app (asked to end), then every agent's program is ended, and what a
      // conversation said last is on disk before the app goes
      // (a thread is saved a moment after it changes: a turn that ended just now must not be lost to that moment).
      await behind.shutdown();
      // A private space's page conversations go with it: the space is never written, nor are they.
      await Promise.all(state.webItems().flatMap((web) => (web.pageChat && state.isPrivateItem(web.id) ? [hosts.isHosted(web.pageChat.threadId) ? (hosts.of(web.pageChat.threadId)?.remove(web.pageChat.threadId).catch(() => undefined) ?? Promise.resolve()) : agents.remove(web.pageChat.threadId)] : [])));
      // A program in Mozel's keeper goes on (its conversation's file says where it stands), unless all are stopped.
      await agents.shutdown({ stopKept: stopAgentsOnQuit });
      keeper.close();
      // A password that is still on the clipboard does not outlive the app.
      await secrets.clearNow().catch(() => undefined);
      await pty.disposeAndWait(1500);
      await crash.markCleanExit();
      // An update waits for this: Squirrel installs it and starts the new Mozel, which goes on with what was cut off.
      if (updateOnQuit) updater.install();
      else app.quit();
    })();
  });
  if (crash.uncleanExit) {
    firstWindow.win.once('show', () => {
      setTimeout(() => {
        void asker
          .ask(
            {
              kind: 'notice',
              raised: 'app',
              icon: 'info',
              title: ['Mozel did not quit cleanly last time'],
              detail: ['Your spaces, tabs and splits were restored from the last save. The crash log says what happened.'],
              note: null,
              remember: null,
              actions: [
                { id: 'log', label: 'Show Log', role: 'other' },
                { id: 'continue', label: 'Continue', role: 'go' },
              ],
              start: null,
            },
            { at: 'window' },
          )
          .then((answer) => {
            if (answer?.action === 'log') shell.showItemInFolder(crash.file);
          });
      }, 1200);
    });
  }

  // This build was kept out of the profile whose cookies are sealed (profile.ts): the first time, say why the
  // window is empty. A note left in the folder says that it was said (a state file is written only once something changes).
  const firstTimeBeside = profileInUse().choice?.beside === true && (await writeFile(path.join(userData, BESIDE_MARK), BESIDE_NOTE, { flag: 'wx', mode: 0o600 }).then(() => true, () => false));
  if (firstTimeBeside) {
    void asker.ask(
      {
        kind: 'notice',
        raised: 'app',
        icon: 'info',
        title: ['This build keeps a profile of its own'],
        detail: ['The packaged Mozel seals the cookies of your profile with a key from the system keychain, and a build run from source cannot read them. This one uses the folder beside it (“Mozel Dev”), which starts empty.'],
        note: 'To bring your spaces, tabs and bookmarks over, back them up in the packaged Mozel (Settings › About) and restore the file here.',
        remember: null,
        actions: [{ id: 'continue', label: 'Continue', role: 'go' }],
        start: null,
      },
      { at: 'window' },
    );
  }

  if (process.env['MOZEL_SMOKE_DIR'] && getSmokeMode() !== 'off') {
    await runSmoke(process.env['MOZEL_SMOKE_DIR'], getSmokeMode() === 'look', {
      window: firstWindow.main,
      tabs,
      state,
      openInNewTab,
      openUrl,
      createTerminal,
      writeTerminal: (data) => {
        const active = state.getActiveItem();
        if (active?.kind === 'terminal') pty.write(active.sessionId, data);
      },
      uiCommand,
      askShot: () => {
        const askView = firstWindow.parts?.askView;
        return askView?.isUp() ? { contents: askView.view.webContents, bounds: askView.view.getBounds() } : null;
      },
    });
  }
}

interface SmokeContext {
  window: MainWindow;
  tabs: TabManager;
  state: AppState;
  openInNewTab: (url: string, background: boolean) => void;
  openUrl: (input: string, itemId: string | undefined, background: boolean) => string;
  createTerminal: (presetId: string, options?: { title?: string; command?: string }) => TerminalItem;
  writeTerminal: (data: string) => void;
  uiCommand: (command: UiCommand) => void;
  /** The view that draws questions in the main window, and where it is while one is up. */
  askShot: () => { contents: WebContents; bounds: Rectangle } | null;
}

type SmokeStep = { open: string; background?: boolean } | { url: string } | { terminal: true } | { write: string } | { command: UiCommand } | { activate: number } | { wait: number } | { capture: string };

/**
 * Development self-check (MOZEL_SMOKE_DIR): runs the steps in MOZEL_SMOKE_STEPS (JSON array), writing
 * screenshots of the chrome page and the active tab for each `capture`, then quits.
 */
async function runSmoke(dir: string, lookOnly: boolean, ctx: SmokeContext): Promise<void> {
  const { writeFile, mkdir } = await import('node:fs/promises');
  await mkdir(dir, { recursive: true });
  await new Promise<void>((resolve) => {
    if (ctx.window.win.isVisible()) resolve();
    else ctx.window.win.once('show', () => resolve());
  });
  const defaultSteps: SmokeStep[] = [{ open: 'https://example.com/' }, { wait: 4000 }, { capture: 'default' }];
  const asked = JSON.parse(process.env['MOZEL_SMOKE_STEPS'] ?? JSON.stringify(defaultSteps)) as SmokeStep[];
  // A packaged build only looks at itself (security.ts): it waits and takes pictures.
  const steps = lookOnly ? asked.filter((step) => 'wait' in step || 'capture' in step) : asked;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const capture = async (name: string) => {
    // Composite: capture every shown web view and the overlay, let the chrome page paint them
    // into the pane rectangles, then capture the chrome page once as the full picture.
    const space = ctx.state.getActiveSpace();
    const shown = space.layout?.itemIds ?? (space.activeItemId ? [space.activeItemId] : []);
    const panes: Array<{ itemId: string; image: string }> = [];
    for (const itemId of shown) {
      const contents = ctx.tabs.contentsFor(itemId);
      if (!contents || ctx.tabs.isReader(itemId)) continue; // reader view is chrome DOM, not a web view
      try {
        const image = await Promise.race([contents.capturePage(), new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500))]);
        if (image && !image.isEmpty()) panes.push({ itemId, image: image.toDataURL() });
      } catch {
        /* hidden or not painted yet */
      }
    }
    // The palette is a window of its own over the chrome window (main/overlay.ts), with macOS's glass behind it: a picture
    // of its page alone has none of that, and the stage's snapshot would stretch it over the window. It is left out here;
    // a picture of the screen shows it.
    const overlay: string | null = null;
    // A question, where one is up: its view may cover only its card.
    let ask: { image: string; x: number; y: number; width: number; height: number } | null = null;
    const shot = ctx.askShot();
    if (shot) {
      try {
        const image = await shot.contents.capturePage();
        const k = ctx.window.win.webContents.getZoomFactor();
        if (!image.isEmpty()) ask = { image: image.toDataURL(), x: shot.bounds.x / k, y: shot.bounds.y / k, width: shot.bounds.width / k, height: shot.bounds.height / k };
      } catch {
        /* not painted yet */
      }
    }
    ctx.window.send('dev:snapshot', { panes, overlay, ask });
    await sleep(250);
    const chrome = await ctx.window.win.webContents.capturePage();
    await writeFile(path.join(dir, `${name}.png`), chrome.toPNG());
    ctx.window.send('dev:snapshot', { panes: [], overlay: null, ask: null });
    await sleep(50);
  };
  for (const step of steps) {
    console.log(`[smoke] ${JSON.stringify(step)}`);
    if ('open' in step) ctx.openInNewTab(step.open, step.background === true);
    else if ('url' in step) ctx.openUrl(step.url, ctx.state.getActiveItem()?.id, false);
    else if ('terminal' in step) ctx.createTerminal('shell');
    else if ('write' in step) ctx.writeTerminal(step.write);
    else if ('command' in step) ctx.uiCommand(step.command);
    else if ('activate' in step) ctx.state.activateItemAt(step.activate);
    else if ('wait' in step) await sleep(step.wait);
    else await capture(step.capture);
  }
  const { screen } = await import('electron');
  const debug = {
    window: ctx.window.win.getBounds(),
    content: ctx.window.win.getContentBounds(),
    scaleFactor: screen.getPrimaryDisplay().scaleFactor,
    workArea: screen.getPrimaryDisplay().workAreaSize,
    state: ctx.state.snapshot(),
  };
  await writeFile(path.join(dir, 'state.json'), JSON.stringify(debug, null, 2));
  console.log(`[smoke] wrote screenshots to ${dir}`);
  app.quit();
}
