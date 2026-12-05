// Bootstrap: wires state, sessions, window, tabs, PTYs, file access, permissions, downloads,
// IPC handlers, and the menu together. Runs after app.whenReady().

import { oldEngineFolders } from '../shared/old-folders.ts';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, Menu, nativeImage, nativeTheme, net, powerMonitor, powerSaveBlocker, safeStorage, screen, ShareMenu, shell, systemPreferences, webContents, WebContentsView, type MenuItemConstructorOptions, type Rectangle, type WebContents } from 'electron';
import type {
  AgentItem,
  AgentPreset,
  AppStateSnapshot,
  Bookmark,
  ExtensionSummary,
  BoardItem,
  Favorite,
  Item,
  LayoutKind,
  PaletteAction,
  PaletteMode,
  SavedFolder,
  SavedMember,
  SceneSlot,
  SchemeChoice,
  SettingsPage,
  SectionName,
  Split,
  TabGroup,
  TerminalItem,
  ThemeSetting,
  UiCommand,
  WebItem,
  TerminalMenuAction,
} from '../shared/ipc.ts';
import { displayHost, resolveAddressInput, SEARCH_ENGINE, searchHome, searchUrl } from '../shared/url.ts';
import { elementClip, elementScript, elementWords, PAGE_ELEMENT_WORLD, plainAddress, readElement } from '../shared/page-element.ts';
import { firstAction, frontOf, pickerActions, pickerGroups, pickerHeight, pickerPlace, sentToMany, sentWords, type PickerOffer, type PickerTarget } from './page-agent.ts';
import { SendPicker } from './send-picker.ts';
import { ProjectIconStore } from './project-icons.ts';
import { RightOrderStore } from './right-order.ts';
import type { OrderMenu } from '../shared/right-order.ts';
import { electronCodec } from './icon-codec.ts';
import { normalisePicture } from './icon-image.ts';
import { PICTURE_EXTENSIONS, PICTURE_MAX_BYTES, projectMarkKey, withColour, withColours, type ProjectIcons, type ProjectMark } from '../shared/project-icons.ts';
import { SPACE_ICONS } from '../shared/space-icons.ts';
import { markOfT3, t3Monogram } from '../shared/t3-shell.ts';
import { PageMarks } from './page-marks.ts';
import { Dictation } from './dictation.ts';
import { DownloadManager, markFromWeb } from './downloads.ts';
import { ChatSaver } from './chat-save.ts';
import { HistoryStore } from './history.ts';
import { IpcRouter } from './ipc.ts';
import { dockTemplate, MENU_LIMITS, MENU_REFRESH_MS, menuTemplate, type MenuActions, type MenuLive } from './menu.ts';
import { storeSearchUrl } from '../shared/webstore.ts';
import { resolveKeymap } from '../shared/commands.ts';
import { atHome, type Home } from '../shared/home.ts';
import type { Platform } from '../shared/keys.ts';
import { OverlayView } from './overlay.ts';
import { AskView } from './ask-view.ts';
import { Autofill } from './autofill.ts';
import { CardStore } from './cards.ts';
import { FillView } from './fill-view.ts';
import { SwipeCueView } from './swipe-cue.ts';
import { Asker } from './asker.ts';
import { cardBrand, expiryWords } from '../shared/autofill.ts';
import { MANY_TABS, MERGE_WORDS, destroyQuestion, hostWordsQuestion, extensionQuestion, externalQuestion, manyTabsQuestion, mergeQuestion, permissionQuestion, signInRefusedQuestion, systemRefusedQuestion, type About, type Answer, type Question } from '../shared/ask.ts';
import { handOffFor } from '../shared/refused.ts';
import { ExtensionManager } from './extensions.ts';
import { ExtensionPopup } from './extpopup.ts';
import { extractArticle } from './reader.ts';
import { PageChats, readText as readPageText } from './page-chat.ts';
import { BoardChats, boardName } from './board-chat.ts';
import { PAGE_CHAT_INSTRUCTIONS, canChatAbout } from '../shared/page-chat.ts';
import { Notifier } from './notify.ts';
import { AgentLog, projectKey, stateFor, type HookEvent } from './agentlog.ts';
import { aiNames } from '../shared/ai-cli.ts';
import { CONTRAST_AUDIT, type ContrastFinding } from './audit.ts';
import { aheadBehind, upstreamAheadBehind, branchLine, commitFacts, commitsAfter, commitsSince, conflictsBetween, gitClone, gitDiff, gitLogSince, gitOrigin, gitStart, gitRoot, headCommit, gitStatus, hardenedGit, listBranches, originUrl, repoFacts, uncommittedFiles } from './git.ts';
import { threadsFrom, type ThreadBranchIn } from '../shared/commit-threads.ts';
import { fetchBranch as fetchOrigin } from './git-write.ts';
import { TaskManager } from './tasks.ts';
import { PullRequests, type PullRequestResult } from './pull-request.ts';
import { PullFinder } from './pull-find.ts';
import { GitLabRequests } from './gitlab.ts';
import { ForgejoRequests } from './forgejo.ts';
import { AzureRequests } from './azure.ts';
import { BitbucketRequests } from './bitbucket.ts';
import { GitCafeRequests } from './gitcafe.ts';
import { LinearIssues } from './linear.ts';
import { JiraIssues } from './jira.ts';
import { HostKeys } from './host-keys.ts';
import { hostSender } from './host-fetch.ts';
import { Hosts } from './hosts.ts';
import { Simulator } from './simulator.ts';
import { Recordings } from './recordings.ts';
import { Evals } from './evals.ts';
import { Schedules } from './schedules.ts';
import { Door } from './door.ts';
import { parentMessage, WAKE_HEAD, type BrowserTools, type McpTools } from '../shared/door.ts';
import { bridgePaths, installBridge, tilde } from './mozel-bridge.ts';
import { keepRemovedSettings } from './removed-settings.ts';
import { Driving } from './driving.ts';
import { claudeEntry, claudeLines, codexLines, NO_THREAD, SERVER_NAME, withClaudeEntry, withCodexEntry, type T3Caller } from '../shared/t3-door.ts';
import { baseConflictWords, beadOfStatus, checksAsk, childPendingNote, childStartWords, figureOf, presetEnvironment, reviewAsk, reviewPullPrompt, type InboxLine, taskEnvironment, scriptCommand, scriptsFrom, type MergeWay, type OwnScript, type PreviewState, type ProjectScripts, type PullRequestLine, parentOf, type Task, taskStatus } from '../shared/tasks.ts';
import { lstat, readdir, rmdir, stat } from 'node:fs/promises';
import type { ArchiveArea, BridgeState, EventChannel, EventPayloads, PaletteResult, PickerAction, TaskPullRequest } from '../shared/ipc.ts';
import { AgentEngine, sharesFolder } from './agent/engine.ts';
import { claudeDriver } from './agent/claude-driver.ts';
import { KeeperClient, keeperRequirement, verifySignature } from './agent/keeper-client.ts';
import { keptDriver } from './agent/kept-driver.ts';
import { codexDriver } from './agent/codex-driver.ts';
import { acpDriver } from './agent/acp-driver.ts';
import type { AgentDriver } from './agent/driver.ts';
import { agentEnvironment, findProgram } from './agent/shell-env.ts';
import { accountKindOf, folderOfThread, type AccountKind, conversationAddress, conversationOfAddress, AGENT_ACCESS, DIRS_MAX, localAddresses, conversationMarkdown, exportFileName, agoWords, conversationTranscript, driverOf, findWord, GO_ON_AFTER_CLOSE, programName, referredConversations, userNamedModel, residentInstructions, KNOWN_AGENTS, mergeUsage, PICTURE_MAX, pictureType, type AgentDriverId, type AgentUsage, SECOND_OPINION, settlesByItself, snoozeTimes, summaryOf, taskReport, titleFromPrompt, type AgentThread, type ThreadSummary, type AgentAccess } from '../shared/agent.ts';
import { outputTail, stripAnsi } from '../shared/ansi.ts';
import { cliFolders, listCliSessions } from './cli-sessions.ts';
import { importHostFor } from './session-import.ts';
import { secretLines } from '../shared/secret-scan.ts';
import { findHistoryFiles, parsePasswordCsv, readChromeHistory } from './importers.ts';
import { LittleWindows } from './little.ts';
import { SideWindows } from './conversation-window.ts';
import { installCrashLog } from './crashlog.ts';
import { Agenda, eventkitRequirement, type AgendaBackend, type HelperProgram } from './agenda.ts';
import { Dashboard } from './dashboard.ts';
import { widgetReader } from './widget-sources.ts';
import { feedFetcher } from './feed-fetch.ts';
import { projectId, type WidgetData } from '../shared/widgets.ts';
import { mark, perfReport } from './perf.ts';
import { Updater } from './updater.ts';
import { stableFeedFromPackage } from '../shared/updates.ts';
import { setExternalUrlHandler } from './external.ts';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, copyFile, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { applyPatch, changesAsPatch, checkoutHead } from './handoff.ts';
import { existsSync, readFileSync, realpathSync, watch, type FSWatcher } from 'node:fs';
import { paletteAnswer } from './palette.ts';
import { Suggester } from './suggest.ts';
import { MAX_PANES, PAGE_BAR_END, arrangePatternsFor, arrangedAs, countLeaves, fromPreset, leaves, mapLeaves, type ArrangePattern, type Tree } from '../shared/layout.ts';
import { cycledPane, focusedPane, halfSize, laidAlong, MAX_TERMINAL_PANES, paneOfSession, sessionsOf, terminalsOf, viewOf, withFocus, withMoved, withoutPane, withRatio, withShell, withSplit, withView, type PaneSide } from '../shared/term-panes.ts';
import { COMMAND_NOTICE_MS } from '../shared/command-notice.ts';
import { itemTitle, markdownLink } from '../shared/items.ts';
import { Blocker } from './blocker.ts';
import { generatePassword, PasswordStore } from './passwords.ts';
import { holdsLogins, isLoopback } from './password-match.ts';
import { SiteRules } from './site-rules.ts';
import { CLIPBOARD_CLEAR_MS, SecretClipboard } from './secret-clipboard.ts';
import { lockWithSystem, Unlock } from './unlock.ts';
import { PermissionBroker, TYPED_ORIGIN } from './permissions.ts';
import { WebAuthnWatch } from './webauthn.ts';
import { decideNavigation } from './policy.ts';
import { installChromeProtocol, installPageProtocol } from './protocol.ts';
import { FRAME_PAGE_CSP, PageRoots, placeIn } from './pages.ts';
import { localPathOf, RUNS_SCRIPTS, SHOWN_IN_MOZEL } from '../shared/local-pages.ts';
import { sealsForReal } from './seal-rule.ts';
import { Behind } from './agent/behind.ts';
import { SecretAsks } from './agent/secret-asks.ts';
import { Diagrams, DIAGRAM_VARS } from './diagrams.ts';
import { AgentBrowser, type CursorStep } from './agent-browser.ts';
import { uploadable } from './uploads.ts';
import { FloatWindow } from './float.ts';
import { OnePassword } from './one-password.ts';
import { Vaults } from './vaults.ts';
import { ProjectEnvs } from './project-env.ts';
import { listPlugins, listSkills, type McpPrograms } from './plugins.ts';
import { SkillsMcp } from './skills-mcp.ts';
import { SiteIcons } from './site-icons.ts';
import { Workflows } from './workflows.ts';
import { Guides } from './guides.ts';
import { Reviews } from './reviews.ts';
import { ScoreNotes } from './score-notes.ts';
import { Approvals } from './approvals.ts';
import { TeamLog } from './team-log.ts';
import { TERMINAL_KEYS, TERMINAL_WAIT_MAX_S, TERMINALS_LENT_MAX, terminalAnswer, writeRefusal } from '../shared/terminal-lend.ts';
import { cloneSource, projectName, REPO_NAME } from '../shared/repos.ts';
import { WIKI_ANSWER_SHAPE, WIKI_ASK_MS, WIKI_SHAPE, WIKI_WRITE_MS, wikiAnswerFrom, wikiAskPrompt, wikiFromRecord, wikiPagesFrom, wikiPath, wikiPrompt, type Wiki } from '../shared/wiki.ts';
import { NOTE_TEXT_MAX, noteLine, peerRefusal, TEAM_PER_HOUR, TEAM_USER, teammateMessage, teamStanding, type TeamNote } from '../shared/team.ts';
import { askOnce, type OnceAgent } from './agent/once.ts';
import { TaskNames } from './task-names.ts';
import { dayStart, projectDigest, SUGGEST_SHAPE, suggestionsFrom, suggestPrompt, type Suggestion } from '../shared/digest.ts';
import { COMMAND_SHAPE, commandFrom, commandPrompt } from '../shared/term-command.ts';
import { ASIDE_KEPT_MS, commitOwner, makesCommits, scoreLine, scoreTurns, type ScoreAside, type ScoreCommit, type ScoreLine } from '../shared/score.ts';
import { Drafts } from './drafts.ts';
import { Stashes } from './stashes.ts';
import { DraftStarter } from './quick-tasks.ts';
import { fixWords } from '../shared/findings.ts';
import { HarnessDesk, readHarness } from './harness.ts';
import { systemWindows } from './system-windows.ts';
import { mayReadWindows, windowText } from './window-text.ts';
import { frontWindowId, SCREEN_REFUSED, textNote, WAIT_SIGN_MS, WINDOWS_WAITING, windowsAfterAsking } from '../shared/windows.ts';
import { useOf } from '../shared/harness-use.ts';
import { commitsGit } from '../shared/harness-history.ts';
import { readHistory } from './harness-history.ts';
import { workflowPlanFrom } from '../shared/workflow.ts';
import { windowChoices } from '../shared/windows.ts';
import { parsePromptLink, repoOf } from '../shared/prompt-link.ts';
import { execFile } from 'node:child_process';
import { draggedPictures } from './drag-picture.ts';
import { BESIDE_MARK, BESIDE_NOTE, profileInUse, SEALED_MARK, SEALED_NOTE } from './profile.ts';
import { findTmux, PtyManager } from './pty.ts';
import { getSmokeMode, isDev, secureWebPreferences } from './security.ts';
import { KeptSignIns } from './kept-sign-ins.ts';
import { agentSession, checkSession, chooseSharesWith, chromeSession, hardenChromeSession, hardenWebSession, privateSession, serviceSession, WEB_PARTITION, watchDoor, watchEngineHints, webSession } from './sessions.ts';
import { shareChooser } from './display-share.ts';
import { mayUseDevice, screenAllowed } from './system-access.ts';
import { devicesOf, privacyPaneOf, type SystemKind } from '../shared/system-access.ts';
import { checkPage, problemLine, type CheckedPage, type PageCheck } from './page-check.ts';
import { ExtensionApi } from './extension-api.ts';
import { wantsBlur } from '../shared/material.ts';
import { ENGINE_HINTS_SCRIPT, engineHints, type EngineHints } from '../shared/own-agent.ts';
import { BOARD_FILE, emptyBoard, parseBoard, serializeBoard } from '../shared/board.ts';
import { boardCompanion, boardDigest, boardHandoff, companionOf, parseBoardOps, applyBoardOps, BOARD_OPS_LANG, drewWords } from '../shared/board-ai.ts';
import { mozelState, PRIVATE_WORDS, tabKindOf, type MozelOps } from '../shared/mozel-mcp.ts';
import { cursorColour, cursorName, distinctTones, TAKEN_OVER, toneIndex } from '../shared/agent-cursor.ts';
import { agentWords } from '../shared/host-words.ts';
import { AgentLayers } from './agent-layer.ts';
import { findFilesIn } from './find-files.ts';
import { launchable } from '../shared/launchable.ts';
import { fetchBounded } from './store-fetch.ts';
import { installLine } from '../shared/agent-setup.ts';
import { findBookmarkFiles } from './bookmarks.ts';
import { importBrowserBookmarks, importChromeBookmarks, type ImportPlace } from './browser-import.ts';
import { listBrowserExtensions } from './browser-extensions.ts';
import { chromiumProfiles } from './browsers.ts';
import { FirstRun } from './first-run.ts';
import { readFile } from 'node:fs/promises';
import { SettingsStore, SLEEP_AFTER_MINUTES } from './settings.ts';
import { AppState, CLOSED_SPLIT_PREFIX, QUICK_CHATS } from './state.ts';
import { ACCENTS } from '../shared/ipc.ts';
import { DebouncedSaver, protectFolder, readJsonFile, writeJsonFileAtomic } from './store.ts';
import { importableSettings } from './settings-import.ts';
import { TabManager } from './tabs.ts';
import { NowPlayingWatch } from './now-playing.ts';
import { MainWindow, schemeArgument, WINDOW_CASCADE, windowColours } from './window.ts';
import { ChromeWindow, WindowSet } from './window-set.ts';
import { refusal, windowTitle } from '../shared/window-spaces.ts';
import { T3Link } from './t3/link.ts';
import { OrcaLink } from './orca/link.ts';
import { OrcaBots } from './orca/bots.ts';
import { BotColours } from './orca/bot-colours.ts';
import { wireOrcaBots, withLines } from './orca/bots-ipc.ts';
import type { OrcaBotsView } from '../shared/orca-bots.ts';
import { OrcaCredentialStore } from './orca/credential.ts';
import { T3Side } from './t3/side.ts';
import { RunLedger } from './run-ledger.ts';
import { combineTokens, countAgents, plansOfHosts, runRecords, unreportedOfLogs, type HostTokens, type ModelSpan, type UsageRecord } from '../shared/host-usage.ts';
import { projectOfFolder } from '../shared/agent-logs.ts';
import { AgentLogs } from './agent-logs.ts';
import { T3Branch } from './t3/branch.ts';
import { CredentialStore } from './t3/auth.ts';
import { T3_PRESET, T3_THREAD_PREFIX } from '../shared/t3-wire.ts';
import { OrcaBranch } from './orca/branch.ts';
import { childPlace } from '../shared/start-agent.ts';
import type { AiChoice } from '../shared/mozel-ai.ts';
import { MODE_OF_ACCESS } from '../shared/t3-thread.ts';
import { AgentHostRegistry, NO_HOST_WORDS } from './agent-hosts.ts';
import { standInHost, standInHostId } from './host-stand-in.ts';
import { conversationIdOf, conversationWord, HOST_IDS, HOST_INFO, QUICK_CHAT_ACCESS, quickChatLaunch, type AgentHost, type AgentHostId } from '../shared/agent-hosts.ts';
import { parseSectionKey, sectionKey, type ProjectSection } from '../shared/project-sections.ts';
import { MOZEL_CONTEXT, withHiddenContext, withMozelAbout } from '../shared/host-context.ts';
import { clip as newClip, clipsOf, clipsToT3, pageLabel, wordCount, type ContextClip } from '../shared/context-clip.ts';
import { findOnPinboard, pinboardAway, pinboardIn, type PinboardEntry, type PinboardPlace } from '../shared/pinboard.ts';
import { PROJECT_PAGE_TITLE, PROJECT_PAGES } from '../shared/ipc.ts';
import { ACCOUNTS_ARE_THE_HOSTS, ENGINE_STARTS_NOTHING } from '../shared/ai-rule.ts';
import { trayKeepOf, trayOverflow, trayRootOf } from '../shared/trays.ts';
import { HELPER_TAG, hostAgent, isHelperThread, MozelAi } from './mozel-ai.ts';
import { attentionWords } from '../shared/notify-words.ts';

/** Whether a secret can be sealed for real now (seal-rule.ts): never with Linux's fixed fallback key. */
function sealsNow(): boolean {
  return sealsForReal(process.platform, safeStorage.isEncryptionAvailable(), process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : null);
}

/** The stable channel's feed this build was made for (scripts/package.mjs writes it into the packaged package.json). */
const stableFeed = stableFeedFromPackage(
  ((): string | null => {
    try {
      return readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8');
    } catch {
      return null;
    }
  })(),
);

function roundRect(rect: Rectangle): Rectangle {
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.max(0, Math.round(rect.width)),
    height: Math.max(0, Math.round(rect.height)),
  };
}

/** How much of a page's selection goes into a conversation's field as a quote: enough for a long passage, not a whole book. */
const QUOTE_MAX = 20_000;
/** Why a private space's projects keep the icon their folder has: such a space keeps nothing. */
const PRIVATE_ICON = 'A private space keeps nothing: change the icon from another space.';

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

  // Settings Mozel no longer has (saved prompts, presets, the door's rules and keys): a profile's are kept once in a file
  // of their own before any store writes its file back without them (main/removed-settings.ts).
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
  // Colours belong to the spaces (docs/decisions/0008-one-glass.md): app-wide colours of an older profile go, once, to
  // each space that has none of its own; the app-wide ones are then cleared.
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
  interface Parts {
    overlay: OverlayView;
    askView: AskView;
    asker: Asker<BrowserWindow>;
    fillView: FillView;
    extPopup: ExtensionPopup;
    /** What the window does when the keyboard leaves it (wireWindow); also when it leaves from the palette. */
    away?: () => void;
  }
  const windows = new WindowSet<Parts>(state);
  const cur = (): ChromeWindow<Parts> | null => windows.current();
  /** The colour scheme of one window: made from the space it shows. */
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
  // verbs beyond the hosts' stay on `t3` below. A stand-in host (main/host-stand-in.ts) is on in a test alone, by its
  // file's word.
  const hosts: AgentHostRegistry = new AgentHostRegistry({ enabled: (hostId) => (hostId === 't3' ? settings.get().t3 : hostId === standInHostId() ? (hosts.get(hostId)?.on ?? false) : hostId === 'orca' ? settings.get().orca : false), marksDir: path.join(app.getAppPath(), 'assets/hosts') });
  // The AI Mozel itself asks (main/mozel-ai.ts): the user's choice of host, provider and model per use.
  const mozelAi = new MozelAi({ settings: () => settings.get().mozelAi, hosts });
  void hosts.readMarks().then(() => send('hosts:update', hosts.cards()));
  /** A host's thread where one follows it; its facts from the host's list; its line's summary where one lists it. */
  const hostThread = (threadId: string): AgentThread | undefined => hosts.of(threadId)?.thread(threadId);
  const hostFacts = (threadId: string): AgentThread | undefined => hosts.of(threadId)?.facts(threadId);
  const hostSummary = (threadId: string): ThreadSummary | undefined => hosts.of(threadId)?.summaries().find((one) => one.id === threadId);
  // A host's own picture of a project (docs/decisions/0014-t3-code.md): its icon, else its site's favicon read from the
  // project's folder, worn while the link is on; an icon the user chose in Mozel stands over it.
  const t3Marks = new Map<string, ProjectMark>();
  // (A colour the user chose is put on whatever the project wears: its own icon, T3's, or the cube.)
  const iconsView = (): ProjectIcons => withColours({ ...Object.fromEntries(t3Marks), ...projectIcons.view() }, projectIcons.colourView());
  const markOfRoot = (root: string): ProjectMark => withColour(projectIcons.markOf(root) ?? t3Marks.get(root) ?? null, projectIcons.colourOf(root));
  const faviconMarks = new Map<string, ProjectMark>();
  const t3Favicon = async (root: string, favicon: string): Promise<ProjectMark> => {
    const file = path.resolve(root, favicon);
    // A file of the project's own folder, never an SVG (it can carry scripts and remote references).
    if (!file.startsWith(root + path.sep) || /\.svg$/i.test(file)) return null;
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || info.size > PICTURE_MAX_BYTES) return null;
    const key = `${file}|${info.mtimeMs}|${info.size}`;
    const known = faviconMarks.get(key);
    if (known !== undefined) return known;
    const made = await normalisePicture(new Uint8Array(await readFile(file)), electronCodec(projectIconDir)).catch(() => null);
    const mark: ProjectMark = made?.ok ? { image: `data:image/png;base64,${Buffer.from(made.png).toString('base64')}`, id: `t3-${createHash('sha256').update(key).digest('hex').slice(0, 16)}` } : null;
    faviconMarks.set(key, mark);
    return mark;
  };
  const iconIds = new Set<string>(SPACE_ICONS.map((one) => one.id));
  let t3MarksKey = '';
  const refreshT3Marks = async (): Promise<void> => {
    const next = new Map<string, ProjectMark>();
    // (Its archived projects too: they keep their mark in the right sidebar's Archived.)
    for (const project of hosts.all().filter((host) => host.on).flatMap((host) => [...host.projectList(), ...(host.archivedProjects?.() ?? [])])) {
      // The user's own icon in Mozel first (none from T3 then); else T3's icon, its favicon of the project, and with
      // neither the two letters T3's own clients draw.
      if (projectIcons.markOf(project.root) !== null) continue;
      const mark =
        (markOfT3(project, iconIds) as ProjectMark) ??
        (project.favicon ? await t3Favicon(project.root, project.favicon) : null) ??
        (projectIcons.markOf(project.root) === null ? { glyph: t3Monogram(project.title) } : null);
      // Worn from T3, not chosen in Mozel: the picker offers it as none of the user's (Reset pressed, the field empty).
      if (mark) next.set(project.root, { ...mark, from: 't3' });
    }
    const key = JSON.stringify([...next].map(([root, mark]) => [root, projectMarkKey(mark)]));
    if (key === t3MarksKey) return;
    t3MarksKey = key;
    t3Marks.clear();
    for (const [root, mark] of next) t3Marks.set(root, mark);
    send('project-icons:update', iconsView());
  };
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
  /** What a native menu is shown in: the window in use (none while no window is open). */
  const inWindow = (): { window?: BrowserWindow } => {
    const win = cur()?.win;
    return win ? { window: win } : {};
  };
  const openDialog = (options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> => {
    const win = cur()?.win;
    return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options);
  };
  const saveDialog = (options: Electron.SaveDialogOptions): Promise<Electron.SaveDialogReturnValue> => {
    const win = cur()?.win;
    return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options);
  };
  /** Opens a window on a space no window shows (the one the last window showed, if it is free). Set further down. */
  let openPlainWindow = (): ChromeWindow<Parts> | null => null;
  /** Brings the window in use forward, opening one when none is open. After a tab was activated, that is the window of its space. */
  const front = (): ChromeWindow<Parts> | null => {
    const chrome = cur() ?? openPlainWindow();
    if (!chrome) return null;
    if (chrome.win.isMinimized()) chrome.win.restore();
    chrome.win.show();
    app.focus({ steal: true });
    chrome.win.focus();
    windows.noteFront(chrome.key);
    return chrome;
  };
  let hintsOfEngine: EngineHints | null = null;
  // The client hints the web sessions send are the ones the engine tells pages (shared/browser-identity.ts).
  watchEngineHints(() => hintsOfEngine);
  /** Does the desktop show through the window now? (For the windows that are made later, and their palettes.) */
  let clearNow = false;
  /** The window is clear, with the desktop blurred behind it, wherever macOS can do it and is not asked for less transparency (shared/material.ts). */
  const applyBlur = (): void => {
    const clear = wantsBlur(process.platform, nativeTheme.prefersReducedTransparency);
    clearNow = clear;
    for (const chrome of windows.all()) {
      chrome.main.setBlur(clear);
      chrome.parts?.overlay.setClear(clear);
    }
  };

  // Questions (shared/ask.ts): a view above everything draws them, beside what they are about; the Asker keeps those
  // that wait and decides which one a window shows. (`tabs` and `overlay` are declared below: nothing is asked before
  // bootstrap finished.)
  const contentSize = (win: BrowserWindow): { width: number; height: number } => {
    const [width = 0, height = 0] = win.getContentSize();
    return { width: width / uiScale(), height: height / uiScale() };
  };
  /** An ask view in `win`, part of the chrome window `owner` (its calls are that window's). */
  const newAskView = (win: BrowserWindow, owner: string): AskView => {
    const view = new AskView({ win, chromeSession: chromeSes, preloadPath, bootArguments: [schemeArgument(schemeOf(owner))] });
    windows.claim(owner, view.webContentsId);
    askViews.set(view.webContentsId, view);
    return view;
  };
  const askViews = new Map<number, AskView>();
  /** A chrome window's own Asker: one question on screen in it at a time. */
  const makeAsker = (chrome: ChromeWindow<Parts>, askView: AskView): Asker<BrowserWindow> => {
    const asker: Asker<BrowserWindow> = new Asker<BrowserWindow>({
      main: askView,
      locate: (id, about) => chrome.main.send('ask:locate', { id, about }),
      release: (id) => chrome.main.send('ask:release', { id }),
      mainSize: () => contentSize(chrome.win),
      scale: uiScale,
      mainFocused: () => !chrome.win.isDestroyed() && chrome.win.isFocused(),
      inView: (itemId) => {
        const space = state.getSpace(state.spaceShownIn(chrome.key) ?? '');
        return space !== undefined && state.spaceOfItem(itemId)?.id === space.id && (space.activeItemId === itemId || (space.layout?.itemIds.includes(itemId) ?? false));
      },
      // A tab in a window of its own (a little window, a pop-out) is asked about in that window.
      windowOf: (itemId) => tabs.poppedWindow(itemId),
      open: (win) => {
        const view = newAskView(win, chrome.key);
        win.on('resize', () => asker.resized(win));
        win.once('closed', () => {
          askViews.delete(view.webContentsId);
          view.destroy();
          asker.windowClosed(win);
        });
        return {
          view,
          size: () => contentSize(win),
          focused: () => win.isFocused(),
          focusBack: () => {
            const page = win.contentView.children.find((child): child is WebContentsView => child instanceof WebContentsView && child !== view.view);
            if (page && !page.webContents.isDestroyed()) page.webContents.focus();
          },
        };
      },
      focusBack: (to) => (to === 'chrome' ? chrome.main.focusChrome() : windows.within(chrome.key, () => tabs.focusActive())),
      raise: () => {
        // Above every tab view (the palette is a window of its own, above the whole window: main/overlay.ts). Nothing is
        // touched while it stands there already.
        const want = [askView.view];
        const top = chrome.win.contentView.children.slice(-want.length);
        if (want.every((view, index) => top[index] === view)) return;
        for (const view of want) chrome.win.contentView.addChildView(view);
      },
      waiting: (itemIds) => {
        chrome.waitingItems = itemIds;
        chrome.main.send('ask:waiting', { itemIds });
      },
      // A question that holds the window is alone on it: the palette gives way, and is back once it is answered.
      held: (holding) => {
        const overlay = chrome.parts?.overlay;
        if (holding) {
          if (!overlay?.isVisible()) return;
          chrome.paletteWaits = { mode: 'new' };
          overlay.hide();
        } else if (chrome.paletteWaits) {
          const { mode, query } = chrome.paletteWaits;
          chrome.paletteWaits = null;
          windows.within(chrome.key, () => showPalette(mode, query));
        }
      },
    });
    return asker;
  };
  /** The Asker of the window a question is about: the one that shows its tab, else the window in use. */
  const askerFor = (about: About): Asker<BrowserWindow> | null => (windows.ofItem('itemId' in about ? about.itemId : null) ?? cur())?.parts?.asker ?? null;
  const everyAsker = (): Array<Asker<BrowserWindow>> => windows.all().flatMap((chrome) => (chrome.parts ? [chrome.parts.asker] : []));
  /** What the rest of main asks through: each call goes to the Asker of the right window. */
  const asker = {
    ask: (question: Question, about: About, options?: { id?: string; still?: boolean; fromChrome?: boolean; onShown?: () => void }): Promise<Answer | null> => askerFor(about)?.ask(question, about, options) ?? Promise.resolve(null),
    cancel: (id: string): void => {
      for (const one of everyAsker()) one.cancel(id);
    },
    cancelForItem: (itemId: string): void => {
      for (const one of everyAsker()) one.cancelForItem(itemId);
    },
    refresh: (): void => {
      for (const one of everyAsker()) one.refresh();
    },
    holding: (): boolean => cur()?.parts?.asker.holding() ?? false,
    noteInput: (kind: 'key' | 'pointer'): void => cur()?.parts?.asker.noteInput(kind),
    noteFocus: (where: 'chrome' | 'page'): void => cur()?.parts?.asker.noteFocus(where),
    keyDriven: (): boolean => cur()?.parts?.asker.keyDriven() ?? false,
    goTo: (): boolean => cur()?.parts?.asker.goTo() ?? false,
  };
  /**
   * macOS said no to the microphone, the camera or the screen: a card says where to allow it, and opens that pane of
   * System Settings on a press. One at a time for each.
   */
  const systemRefused = (kind: SystemKind, about: About): void => {
    void asker.ask(systemRefusedQuestion(kind), about, { id: `system-${kind}` }).then((answer) => {
      if (answer?.action === 'settings') void shell.openExternal(privacyPaneOf(kind)).catch((err: unknown) => console.warn('[system] could not open System Settings:', err));
    });
  };
  /** Asks and says whether the deed was chosen (the plain yes, or the yes that destroys). */
  const confirmed = async (question: Question, about: About): Promise<boolean> => {
    const answer = await asker.ask(question, about);
    const role = question.actions.find((action) => action.id === answer?.action)?.role;
    return role === 'go' || role === 'destroy';
  };
  /**
   * ⌘T's text that was neither run nor put away with Escape, per space: the next ⌘T in that space
   * opens on it, selected. In memory only (never across a quit), and a space's text goes with the space, so a private
   * window's with its window.
   */
  const paletteDrafts = new Map<string, string>();
  /** Escape or a run: ⌘T's palette, open, was done with, and its text goes. */
  const dropPaletteDraft = (): void => {
    if (overlay.showing('new')) paletteDrafts.delete(state.getActiveSpace().id);
  };
  /**
   * Makes the chrome window of a window `state.openWindow` gave a space: its page starts loading at once, and its own
   * views (the ask view, the palette, the list under a field, an extension's popup) are made with it. What it does
   * with the rest of main is wired by `wireWindow`, further down.
   */
  const makeWindow = (key: string, how: { private?: boolean; bounds?: Rectangle | null; focus?: boolean } = {}): ChromeWindow<Parts> => {
    const scheme = schemeOf(key);
    const spaceId = state.spaceShownIn(key);
    const main = new MainWindow({
      chromeSession: chromeSes,
      preloadPath,
      colours: windowColours(scheme, nativeTheme.shouldUseDarkColors),
      scheme,
      shell: settings.get().shell,
      trusted: windows.trusted,
      title: windowTitle(spaceId ? state.getSpace(spaceId) : undefined),
      bounds: how.bounds ?? null,
      focus: how.focus !== false,
    });
    const chrome = new ChromeWindow<Parts>(key, main, how.private === true);
    chrome.announced = JSON.stringify(scheme);
    windows.add(chrome);
    main.setBlur(clearNow);
    const bootArguments = [schemeArgument(scheme)];
    const askView = newAskView(main.win, key);
    const overlay = new OverlayView({
      win: main.win,
      chromeSession: chromeSes,
      preloadPath,
      onHidden: () =>
        windows.within(key, () => {
          endSplitAsk();
          tabs.focusActive();
        }),
      // The keyboard went from the palette to another window or app: the chrome window is away, as on its own blur.
      onAway: () => chrome.parts?.away?.(),
      // As the palette goes, the keyboard to what is in front, not back to the view that had it before (main/overlay.ts):
      // the chrome page first (a pane with no page yet, the empty one New Split made, has no view to take it), then the page
      // in front where there is one.
      handBack: () =>
        windows.within(key, () => {
          main.focusChrome();
          tabs.focusActive();
        }),
      keptFor: () =>
        windows.within(key, () => {
          const spaceId = state.getActiveSpace().id;
          return paletteDrafts.has(spaceId) ? spaceId : null;
        }),
      bootArguments,
      clear: clearNow,
    });
    windows.claim(key, overlay.webContentsId);
    // The list under a page's login or card field, in a view of its own above the tabs (main/fill-view.ts).
    const fillView = new FillView({ win: main.win, chromeSession: chromeSes, preloadPath, bootArguments });
    windows.claim(key, fillView.webContentsId);
    const extPopup = new ExtensionPopup({ win: main.win, session: webSes, openUrl: (url) => void windows.within(key, () => openInNewTab(url, false)) });
    chrome.parts = { overlay, askView, asker: makeAsker(chrome, askView), fillView, extPopup };
    const contents = main.win.webContents;
    main.win.on('resize', () => chrome.parts?.asker.resized(null));
    main.win.on('focus', () => {
      windows.noteFront(key);
      chrome.parts?.asker.windowFocused();
    });
    // What asks by key does not move, and the keyboard goes back to where it was: both are kept track of here.
    contents.on('focus', () => chrome.parts?.asker.noteFocus('chrome'));
    contents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown') chrome.parts?.asker.noteInput('key');
    });
    // What is pressed in the chrome page goes to its own frame, so `input-event` reports it.
    contents.on('input-event', (_event, input) => {
      if (input.type === 'mouseDown') chrome.parts?.asker.noteInput('pointer');
    });
    overlay.webContents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown') chrome.parts?.asker.noteInput('key');
    });
    // The chrome page started anew (a reload after its renderer died): what it had asked has nobody waiting.
    contents.on('did-finish-load', () => {
      if (chrome.loaded) chrome.parts?.asker.chromeRestarted();
      chrome.loaded = true;
      if (chrome.waitingItems.length > 0) main.send('ask:waiting', { itemIds: chrome.waitingItems });
      main.setUiScale(settings.get().uiScale);
    });
    return chrome;
  };
  applyBlur();
  // The windows of the last run come back, each on its space where it stood (never a private one: none is kept). The
  // first is made at once; the others once everything they need is there (further down, `openWindowNow`).
  /** Bounds where at least a corner of the window can be grabbed on a screen that is there now; else none (the system's place). */
  const onScreen = (bounds: Rectangle | null): Rectangle | null => {
    if (!bounds) return null;
    const seen = screen.getAllDisplays().some(({ workArea: area }) => {
      const width = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
      const height = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y);
      return width >= 120 && height >= 60;
    });
    return seen ? bounds : null;
  };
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
      standIn: () => (!app.isPackaged ? process.env['MOZEL_SHARE_SOURCES'] : undefined),
    }),
  );
  // While a page waits for a security key, Mozel says so beside its address (main/webauthn.ts).
  const securityKeys = new WebAuthnWatch({
    ask: (question, about, options) => asker.ask(question, about, options),
    cancel: (id) => asker.cancel(id),
    itemIdFor: (contents) => tabs.itemIdFor(contents),
    elsewhere: () => !(app.isDefaultProtocolClient('http') && app.isDefaultProtocolClient('https')),
    openElsewhere: (url) => void shell.openExternal(url).catch((err: unknown) => console.warn('[webauthn] could not open the page elsewhere:', err)),
  });
  hardenWebSession(webSes, broker, downloads);
  securityKeys.attach(webSes);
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
    contents: (itemId) => tabs.contentsFor(itemId),
    load: (itemId, url) => tabs.loadLent(itemId, url),
    back: (itemId) => tabs.back(itemId),
    askingToLeave: (itemId) => tabs.askingToLeave(itemId),
    // The agent's cursor over the page: who it is, then the step; a move resolves once the cursor stands there (a press
    // lands after the glide), and only where the layer is in sight.
    show: (threadId, tab, step) => showStep(threadId, tab, step),
    // Taken over by the user (the bar's Take Over): the agent's tools wait, said in words.
    takenOver: (itemId) => userHas(itemId),
    // Each step that drove a lent tab, for the turn it was taken in.
    recorded: (threadId, _tab, words, jpeg) => {
      const turn = agents.thread(threadId)?.turns.at(-1);
      if (!turn) return;
      void recordings.add(threadId, turn.id, jpeg, words, Date.now()).then(
        (steps) => send('recording:update', { threadId, turnId: turn.id, steps }),
        () => undefined,
      );
    },
  });
  /** The conversation's title, as its host or Mozel's own list names it. */
  const conversationTitle = (threadId: string): string => hosts.of(threadId)?.line(threadId)?.title || agents.thread(threadId)?.title || 'a conversation';
  // Which lent tabs an agent drives now (main/driving.ts): the tab's row and its page are marked while it does.
  const driving = new Driving({
    lent: (itemId, threadId) => {
      const item = state.webItem(itemId);
      return item?.agent?.threadId === threadId && item.agent.lent;
    },
    // A turn of T3's at work holds the mark for as long as it goes on (its host says when it began).
    // (A line's `workingSince` is its latest run's start, also after that run ended: what says "at work" is the host's own
    // word, else a run's activity that has not ended, as main/t3/link.ts reads it.)
    workingSince: (threadId) => {
      const line = hosts.of(threadId)?.line(threadId);
      if (!line) return null;
      const atWork = line.working ?? (line.activity !== null && !['completed', 'interrupted', 'failed', 'cancelled'].includes(line.activity));
      return atWork ? (line.workingSince ?? 0) : null;
    },
    takenOver: (itemId) => userHas(itemId),
    changed: (list) => {
      for (const itemId of takenOver) if (!list.some((one) => one.itemId === itemId)) takenOver.delete(itemId);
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
    const shownIn = tabs.windowOf(itemId);
    return toneIndex(shownIn && !shownIn.isDestroyed() ? chromeTones.get(shownIn.webContents.id)?.get(threadId) : undefined, threadId);
  };
  const agentLayers = new AgentLayers({
    chromeSession: chromeSes,
    target: (itemId) => tabs.pageView(itemId),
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
    const contents = tabs.contentsFor(itemId);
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
      upload: on(tools.upload),
      console: on(tools.console),
      network: on(tools.network),
      scroll: on(tools.scroll),
      evaluate: on(tools.evaluate),
    };
  };
  /** The tools that need nothing but a lent tab: what a T3 agent is given (upload is refused before, evaluate asked before: t3-door.ts). */
  const plainBrowser = (threadId: string): BrowserTools => {
    const notYet = (): Promise<string> => Promise.reject(new Error('Not available yet to T3 Code’s agents.'));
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
      upload: notYet,
    };
  };
  /**
   * Who a call through the bridge comes from (decision 0015 D2.3): a thread of T3's that Mozel's mirror lists, by the id
   * the bridge read from `T3CODE_THREAD_ID`, given the tools for the tabs lent to it; else why not, in words.
   */
  const t3Caller = (raw: string | null): T3Caller => {
    if (raw === null) return { refused: NO_THREAD };
    const t3 = hosts.get('t3');
    if (!t3 || !settings.get().t3) return { refused: 'Mozel is not linked with T3 Code now (Settings › Agents): it knows no T3 thread to lend tabs to.' };
    const threadId = conversationIdOf('t3', raw);
    const line = t3.line(threadId);
    if (!line || line.deleted || line.archived) return { refused: `Mozel knows no T3 Code thread “${raw.slice(0, 64)}” (it lists the threads of T3 it shows; an archived or deleted one is not among them).` };
    return { threadId, title: line.title, browser: drivenBy(threadId, plainBrowser(threadId)), host: 'T3 Code', mozel: mozelOpsFor(threadId, 'T3 Code') };
  };
  /**
   * Who a call through the bridge comes from when it names an Orca chat (decision 0018 D4): a chat Mozel's mirror of Orca
   * lists, by the session id Orca injected into its agent; else why not, in words.
   */
  const orcaCaller = (raw: string): T3Caller => {
    const orcaLink = hosts.get('orca');
    if (!orcaLink || !settings.get().orca) return { refused: 'Mozel is not linked with Orca now (Settings › Agents): it knows no Orca chat to work for.' };
    const threadId = conversationIdOf('orca', raw);
    const line = orcaLink.line(threadId);
    if (!line || line.deleted || line.archived) return { refused: `Mozel knows no Orca chat “${raw.slice(0, 64)}” (it lists the chats of Orca it shows; an archived or deleted one is not among them).` };
    return { threadId, title: line.title, browser: drivenBy(threadId, plainBrowser(threadId)), host: 'Orca', mozel: mozelOpsFor(threadId, 'Orca') };
  };
  // Pages agents made, shown under their folder's key with no network (main/protocol.ts). Their keys are kept in the
  // profile, so that a page's tab brought back after a restart finds it.
  const keptKeys = (name: string) => ({
    load: (): Record<string, unknown> => JSON.parse(readFileSync(path.join(userData, name), 'utf8')) as Record<string, unknown>,
    save: (keys: Record<string, unknown>): void => void writeJsonFileAtomic(path.join(userData, name), keys).catch(() => undefined),
  });
  const pageRoots = new PageRoots(keptKeys('page-keys.json'));
  /**
   * Whether a key an earlier build made (which does not say) shows pages that run scripts: yes for the frames' folder
   * and for a folder of a project, a tray or a conversation Mozel knows now; a folder outside them (an older build
   * opened a file there by its whole path) shows its Markdown, pictures and films, and no page.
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
  /**
   * A conversation's kept sign-ins wiped (turned off after the question, or the conversation deleted): its tabs go to a
   * profile in memory first (they load again, signed out), then the kept profile is emptied (cookies, storage, cache)
   * and its folder removed (and again at the next start). Nothing is asked here.
   */
  const wipeSignIns = async (threadId: string): Promise<void> => {
    const name = await keptSignIns.forget(threadId);
    if (!name) return;
    tabs.onStateChanged();
    const kept = agentSession(threadId, name);
    await kept.clearStorageData().catch(() => undefined);
    await kept.clearCache().catch(() => undefined);
    await kept.clearAuthCache().catch(() => undefined);
    await keptSignIns.removeFolder(name);
    send('agent:kept-sign-ins', keptSignIns.list());
  };
  /**
   * Keep Sign-ins for a conversation, on or off. On: a profile on disk of its own, with the cookies its tabs have now
   * (what a site keeps in its own storage starts anew), its tabs moved there. Off: asked first, then wiped. Never for a
   * conversation in a private space. What it is after the call.
   */
  const setKeepSignIns = async (threadId: string, on: boolean): Promise<{ keep: boolean }> => {
    if (!agents.thread(threadId) && !hosts.of(threadId)) throw new Error('That conversation is gone.');
    const had = keptSignIns.partitionOf(threadId);
    if (on) {
      if (had) return { keep: true };
      const own = state.findAgentItem(threadId);
      if (own && state.isPrivateItem(own.id)) throw new Error('A conversation in a private space keeps nothing.');
      const name = await keptSignIns.keep(threadId);
      const to = agentSession(threadId, name);
      for (const cookie of await agentSession(threadId).cookies.get({})) {
        const host = cookie.domain?.replace(/^\./, '') ?? '';
        if (host === '') continue;
        await to.cookies
          .set({
            url: `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path ?? '/'}`,
            name: cookie.name,
            value: cookie.value,
            ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
            path: cookie.path ?? '/',
            secure: cookie.secure ?? false,
            httpOnly: cookie.httpOnly ?? false,
            ...(cookie.expirationDate !== undefined ? { expirationDate: cookie.expirationDate } : {}),
            ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
          })
          .catch(() => undefined);
      }
      await to.cookies.flushStore().catch(() => undefined);
      tabs.onStateChanged();
      send('agent:kept-sign-ins', keptSignIns.list());
      return { keep: true };
    }
    if (!had) return { keep: false };
    const title = hosts.of(threadId)?.line(threadId)?.title ?? agents.thread(threadId)?.title ?? null;
    const yes = await confirmed(
      destroyQuestion({
        icon: 'key',
        title: 'Sign out of the sites this conversation’s tabs used?',
        detail: `What ${title ? `“${title.slice(0, 80)}”’s` : 'its'} tabs kept on this Mac is deleted: sign-ins, sites’ storage, cache. From now on they keep nothing after Mozel quits.`,
        deed: 'Sign Out',
      }),
      { at: 'window' },
    );
    if (!yes) return { keep: true };
    await wipeSignIns(threadId);
    return { keep: false };
  };

  /**
   * A new tab for an address. One that a page's own menu asked for (a link, an image, a
   * selection) opens in that page's space, not in the open one: a tab that stands in a window of
   * its own may belong to a private space while the main window shows another.
   */
  const openInNewTab = (url: string, background: boolean, fromItemId?: string): WebItem | null => {
    if (decideNavigation(url).action !== 'allow') return null;
    const spaceId = fromItemId ? state.spaceOfItem(fromItemId)?.id : undefined;
    const item = state.createWebItem('', { background, ...(spaceId ? { spaceId } : {}) });
    tabs.navigate(item.id, url);
    return item;
  };

  /**
   * The tab of a favorite or a bookmark (shared/home.ts): the one that belongs to it, else a tab
   * of the list that shows the very page (it belongs there from now on), else a new one. It is
   * shown at the tile or the bookmark's row, not among the tabs. Pressed again while its tab is
   * in front and has gone elsewhere, it brings its own page back, as a pinned tab's row does.
   */
  const openAtHome = (home: Home, url: string, background: boolean): string => {
    const kept = state.liveItemOf(home);
    if (kept) {
      if (background) return kept.id;
      if (kept.kind === 'web' && state.getActiveItem()?.id === kept.id && kept.url !== url && !kept.loading) tabs.navigate(kept.id, url);
      else state.activateItem(kept.id);
      return kept.id;
    }
    // A tab of the list that shows the very page and stands alone (`keepItem` says no to one that is pinned, in a
    // folder or in a split: that one stays where it is).
    for (const itemId of state.getActiveSpace().itemIds) {
      const free = state.getItem(itemId);
      if (free?.kind !== 'web' || free.url !== url || free.favoriteId !== null || free.bookmarkId !== null) continue;
      if (!state.keepItem(free.id, home)) continue;
      if (!background) state.activateItem(free.id);
      return free.id;
    }
    const item = state.createWebItem('', { background });
    state.keepItem(item.id, home);
    tabs.navigate(item.id, url);
    return item.id;
  };

  /**
   * A page that is open is put into Favorites: its tab belongs to the tile from then on. Not a
   * tab that belongs somewhere already (a bookmark's tab that is also made a favorite stays at
   * its bookmark: saving a page a second time does not move what is open).
   */
  const favoriteTab = (item: WebItem): Favorite => {
    const favorite = state.addFavorite(item.url, item.title, item.favicon);
    const now = state.getItem(item.id);
    if (now?.kind === 'web' && now.favoriteId === null && now.bookmarkId === null) state.keepItem(item.id, { favoriteId: favorite.id });
    return favorite;
  };

  /** The same for a bookmark. */
  const bookmarkTab = (item: WebItem, folder: string | null = null, beforeId?: string): Bookmark => {
    const bookmark = state.addBookmark(item.url, item.title, item.favicon, folder, beforeId);
    const now = state.getItem(item.id);
    if (now?.kind === 'web' && now.favoriteId === null && now.bookmarkId === null) state.keepItem(item.id, { bookmarkId: bookmark.id });
    return bookmark;
  };

  /** A favorite's page is shown at its tile; a split or a folder is shown as the open one it is bound to. */
  const openFavorite = (favoriteId: string, background: boolean): string | null => {
    const favorite = state.getFavorite(favoriteId);
    if (!favorite) return null;
    if (favorite.split) {
      // The split it is bound to is shown as it is, with its sessions; only when there is none is one made.
      const live = state.liveSplitOf(favorite.id);
      if (live) {
        if (!background) state.activateSplit(live.id);
        return live.itemIds[0] ?? null;
      }
      const made = openArrangement(favorite.split.root, favorite.split.name);
      if (made) state.bindSplit(made.id, favorite.id);
      return made?.itemIds[0] ?? state.getActiveItem()?.id ?? null;
    }
    if (favorite.folder) {
      const live = state.liveGroupOf(favorite.id);
      if (live) {
        if (live.collapsed) state.toggleGroup(live.id);
        const first = state.groupItemIds(live.id)[0];
        if (first && !background) state.activateItem(first);
        return first ?? state.getActiveItem()?.id ?? null;
      }
      const group = openSavedFolder(favorite.folder);
      state.bindGroup(group.id, favorite.id);
      return state.groupItemIds(group.id)[0] ?? state.getActiveItem()?.id ?? null;
    }
    if (decideNavigation(favorite.url).action !== 'allow') return null;
    return openAtHome({ favoriteId: favorite.id }, favorite.url, background);
  };

  const toggleFavoriteForActive = (): void => {
    const active = state.getActiveItem();
    if (active?.kind !== 'web' || !active.url) return;
    const existing = state.findFavoriteByUrl(active.url);
    if (existing) state.removeFavorite(existing.id);
    else favoriteTab(active);
  };

  /** Presets re-tile the active split's own panes first; without a split they take the active tab and its neighbours. */
  const setLayout = (kind: LayoutKind): void => {
    if (!state.setLayout(kind, state.getActiveSpace().layout?.itemIds ?? []) && kind !== 'single') {
      send('ui:command', { command: 'focus-content' });
    }
  };

  /** A new tab (behind the one in front) for a saved slot: a page, a terminal in its folder, a board on its file. */
  const openSlot = (slot: SceneSlot): string => {
    if (slot.kind === 'web') {
      const item = state.createWebItem('', { background: true });
      if (slot.url) tabs.navigate(item.id, slot.url);
      return item.id;
    }
    if (slot.kind === 'terminal') return createTerminal('shell', { cwd: slot.cwd, title: slot.title }).id;
    if (slot.kind === 'agent') {
      // A conversation is not kept with a scene: a new one with the same agent in the same folder, as a task of its own.
      const preset = settings.presets().find((p) => p.id === slot.presetId);
      const native = preset ? driverOf(preset) : null;
      if (!preset || !native || !agentDrivers[native] || !slot.cwd) return createTerminal('shell', { cwd: slot.cwd || undefined, title: slot.title }).id;
      const thread = agents.create({ presetId: preset.id, cwd: slot.cwd, title: slot.title });
      const tab = state.createAgentItem({ threadId: thread.id, title: thread.title, presetId: preset.id, cwd: slot.cwd }, { background: true });
      void tasks.wrap({ presetId: preset.id, cwd: slot.cwd, title: thread.title, threadId: thread.id, tabId: tab.id }).catch((err: unknown) => console.warn('[tasks] could not keep a conversation as a task:', err));
      return tab.id;
    }
    return state.createBoardItem({ path: slot.path, title: slot.title }, { background: true }).id;
  };

  /**
   * Re-creates a saved split (or a migrated scene) as a split of the active space; items already
   * open are reused. Returns the split (null when what was saved comes to less than two panes).
   */
  const openArrangement = (saved: Tree<SceneSlot>, name: string): Split | null => {
    const space = state.getActiveSpace();
    const used = new Set<string>();
    const slots = leaves(saved);
    const itemIds = slots.map((slot) => {
      const existing = space.itemIds
        .map((itemId) => state.getItem(itemId))
        .find((item): item is NonNullable<typeof item> => {
          if (!item || used.has(item.id)) return false;
          if (slot.kind === 'web') return item.kind === 'web' && item.url === slot.url;
          if (slot.kind === 'board') return item.kind === 'board' && item.path === slot.path;
          if (slot.kind === 'agent') return item.kind === 'agent' && item.cwd === slot.cwd && item.presetId === slot.presetId;
          return item.kind === 'terminal' && item.cwd === slot.cwd && item.presetId === slot.presetId;
        });
      const itemId = existing?.id ?? openSlot(slot);
      used.add(itemId);
      return itemId;
    });
    // Rebuild the saved tree with the (re)created items in the same leaf order.
    let index = 0;
    const root = mapLeaves(saved, () => itemIds[index++] ?? itemIds[0]!);
    if (itemIds.length === 0) return null;
    if (countLeaves(root) < 2) {
      state.activateItem(itemIds[0]!);
      return null;
    }
    return state.createSplitFromTree(root, name);
  };

  /** A saved folder as a folder of tabs in the active space: its tabs are opened anew, its splits made again, in their order. */
  const openSavedFolder = (saved: SavedFolder): TabGroup => {
    // A project's folder opens as that project's folder again (the space's own, when it has one).
    const group = saved.root ? state.projectGroup(saved.root, saved.name) : state.createEmptyGroup(saved.name);
    let first: string | null = null;
    for (const member of saved.members) {
      if (member.kind === 'tab') {
        const itemId = openSlot(member.slot);
        state.addToGroup(itemId, group.id);
        first ??= itemId;
      } else {
        // A split's panes are made here too, not taken from tabs that happen to show the same pages elsewhere.
        const ids = leaves(member.split.root).map(openSlot);
        let index = 0;
        const root = mapLeaves(member.split.root, () => ids[index++]!);
        const split = countLeaves(root) >= 2 ? state.createSplitFromTree(root, member.split.name) : null;
        if (split) state.addToGroup(split.id, group.id);
        else for (const itemId of ids) state.addToGroup(itemId, group.id);
        first ??= ids[0] ?? null;
      }
    }
    if (first) state.activateItem(first);
    return group;
  };

  const pasteTargets = (): Array<{ sessionId: string; title: string }> => {
    const space = state.getActiveSpace();
    const shown = space.layout?.itemIds ?? [];
    return space.itemIds
      .map((itemId) => state.getItem(itemId))
      .filter((item): item is TerminalItem => item?.kind === 'terminal' && item.sessionId !== '')
      .sort((a, b) => Number(shown.includes(b.id)) - Number(shown.includes(a.id)))
      .map((item) => ({ sessionId: item.sessionId, title: item.title }));
  };

  /**
   * Explicit user gesture only (context menu): control characters other than tab/newline are
   * dropped. A selection can hold lines the page did not show; a program that does not take
   * pastes as pastes (bracketed paste off: an old bash, a REPL, a shell over ssh) would run each
   * of them as it arrives, so several lines are asked about first.
   */
  const pasteToTerminal = (sessionId: string, text: string, run = false): void => {
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    const clean = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u009b]/g, '');
    if (clean.length === 0 || clean.length > 100_000) return;
    const lines = clean.split('\n').length;
    if (lines === 1 || pty.takesPastes(sessionId)) {
      send('term:paste', { sessionId, text: clean, ...(run ? { run: true } : {}) });
      return;
    }
    // Asked over the terminal's pane. The keyboard starts on Cancel: a stray Enter runs nothing.
    const terminal = state.getActiveSpace().itemIds.map((itemId) => state.getItem(itemId)).find((item) => item?.kind === 'terminal' && item.sessionId === sessionId);
    void confirmed(
      {
        kind: 'guard',
        raised: 'you',
        icon: 'terminal',
        title: [run ? `Run ${lines} lines in the terminal?` : `Paste ${lines} lines into the terminal?`],
        detail: [run ? 'The lines come from an answer. The program in this terminal runs each line as it arrives, and Return follows the last.' : 'The text was selected on a web page. The program in this terminal runs each line as it arrives.'],
        note: null,
        remember: null,
        actions: [
          { id: 'cancel', label: 'Cancel', role: 'out' },
          { id: 'paste', label: run ? `Run ${lines} Lines` : `Paste ${lines} Lines`, role: 'go' },
        ],
        start: 'out',
      },
      terminal ? { at: 'pane', itemId: terminal.id } : { at: 'window' },
    ).then((yes) => {
      if (yes) send('term:paste', { sessionId, text: clean, ...(run ? { run: true } : {}) });
    });
  };

  /** A path ⌘-clicked in a terminal: the file, in the app the system has for it, read from the session's folder. */
  const openPathFromTerminal = (sessionId: string, rawPath: string): Promise<void> => {
    const session = pty.get(sessionId);
    return session ? openPathFrom(session.cwd, rawPath) : Promise.resolve();
  };
  /**
   * Opens a path named from a folder (a terminal's, a conversation's, a project's) in the app the system has for it:
   * the user's own editor for a file, Finder for a folder. A line at the end (`file.ts:42`) is taken off, the system's
   * open having no place for it; a path that is not there is refused in words, and one the system would run is shown in
   * its folder instead. `MOZEL_OPEN_PATH_LOG` names a file that is told the path instead of opening it (the tests'
   * stand-in; `reveal <path>` for one shown in its folder).
   */
  const openPathFrom = async (cwd: string, rawPath: string): Promise<void> => {
    const cleaned = rawPath.replace(/:\d+(:\d+)?$/, '');
    const absolute = path.isAbsolute(cleaned) ? path.normalize(cleaned) : path.resolve(cwd, cleaned);
    const found = await stat(absolute).catch(() => null);
    if (!found) throw new Error(`${cleaned} is not there`);
    // The path is text an agent or a program wrote: what the system would run when it is opened (an app, a script, an
    // installer, a file marked executable; shared/launchable.ts) is shown in its folder instead, and the user is told.
    // Named by where it leads (a link called notes.txt may lead to an app).
    const reveal = launchable(path.basename(realpathSync(absolute)), { directory: found.isDirectory(), executable: process.platform !== 'win32' && found.isFile() && (found.mode & 0o111) !== 0 });
    if (reveal) send('toast', { message: `${path.basename(absolute)} runs as a program: it is shown in its folder, not opened` });
    const log = process.env['MOZEL_OPEN_PATH_LOG'];
    if (log) {
      await appendFile(log, `${reveal ? 'reveal ' : ''}${absolute}\n`);
      return;
    }
    if (reveal) return shell.showItemInFolder(absolute);
    const problem = await shell.openPath(absolute);
    if (problem) throw new Error(problem);
  };

  // A test's own store (its address, and the key that counts as the store's): only in a build that is not packaged.
  const storeBase = !app.isPackaged && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env['MOZEL_STORE_URL'] ?? '') ? process.env['MOZEL_STORE_URL']! : null;
  const storeKeyHash = storeBase && /^[0-9a-f]{64}$/.test(process.env['MOZEL_STORE_KEY'] ?? '') ? process.env['MOZEL_STORE_KEY'] : undefined;
  /** A file from the store's servers: https only, at every step of the way (a test's own store may be plain http on this machine). */
  const fetchFromStore = (url: string, maxBytes: number): Promise<Buffer> =>
    fetchBounded(serviceSession(), url, maxBytes, (address) => address.startsWith('https://') || (storeBase !== null && address.startsWith(`${storeBase}/`)));
  /** The menu bar lists the extensions too: it hears of a change (set with the menu bar, at the end). */
  let menuChanged = (): void => undefined;
  const extensions = new ExtensionManager({
    session: webSes,
    file: path.join(userData, 'extensions.json'),
    onChanged: () => {
      void sendExtensions();
      menuChanged();
    },
    store: { dir: path.join(userData, 'extensions-store'), fetch: fetchFromStore, chrome: process.versions.chrome ?? '', base: storeBase ?? undefined, storeKeyHash },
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
    const usedAt = (threadId: string): number => agents.thread(threadId)?.updatedAt ?? hostThread(threadId)?.updatedAt ?? hostSummary(threadId)?.updatedAt ?? 0;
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
    tabs.navigate(item.id, url);
    if (here) showBeside(itemId, item.id);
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
    return `${line(page.title, 200) || displayHost(page.url)} (${line(whole ? page.url : plainAddress(page.url), 2000)})`;
  };
  /** A picture small enough to send: at most 1600 px wide, as a JPEG. */
  const pageJpeg = (image: Electron.NativeImage): string => (image.getSize().width > 1600 ? image.resize({ width: 1600, quality: 'good' }) : image).toJPEG(85).toString('base64');

  /**
   * What of a page goes to a conversation (the page's context menu, the Agent menu of its bar): the words that are
   * selected (`quote`), where the page is (`address`), how it looks (`picture`), or the element at a point (`element`,
   * "x,y"). Beside the conversation's field as one chip that says what and from where (never as raw text in the field),
   * and a picture beside it; the conversation is not brought to the front.
   * `toast`: what the toast says once it is there (the send picker's "Sent to …"), instead of the usual words.
   */
  const sendToAgent = (threadId: string, itemId: string, what: 'quote' | 'address' | 'picture' | 'element', text: string, toast?: string): boolean => {
    const said = toast ? { toast } : {};
    const contents = tabs.contentsFor(itemId);
    const from = pageFrom(itemId, what === 'address');
    if (!contents || from === null || !conversationHere(threadId)) return false;
    const jpeg = pageJpeg;
    const web = state.getItem(itemId);
    const host = web?.kind === 'web' ? displayHost(web.url) : '';
    const title = web?.kind === 'web' ? web.title : '';
    const put = (one: ContextClip): void => send('agent:clip', { threadId, clip: one, ...said });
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
          if (!image.isEmpty()) send('agent:attach', { threadId, mediaType: 'image/jpeg', data: jpeg(image) });
        }
        put(newClip('element', `Element · ${element.tag}${element.text ? ` “${element.text.slice(0, 40)}”` : ''} · ${host}`, elementWords(element, from)));
      })().catch((err: unknown) => send('toast', { message: `The element could not be read: ${err instanceof Error ? err.message : String(err)}` }));
      return true;
    }
    if (what === 'picture') {
      // What the page shows now, small enough to send: at most 1600 px wide, as a JPEG.
      void contents
        .capturePage()
        .then((image) => {
          send('agent:attach', { threadId, mediaType: 'image/jpeg', data: jpeg(image) });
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
    contentsFor: (itemId) => tabs.contentsFor(itemId),
    from: (itemId) => pageFrom(itemId),
    picture: async (contents) => {
      const image = await contents.capturePage();
      return image.isEmpty() ? null : pageJpeg(image);
    },
    marked: (mark) => send('agent:mark', mark),
    unmarked: (threadId, n) => send('agent:unmark', { threadId, n }),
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
    const shownIn = tabs.windowOf(itemId);
    const tones = shownIn && !shownIn.isDestroyed() ? chromeTones.get(shownIn.webContents.id) : undefined;
    // Every task the sidebar colours by, the hosts' threads among them (as `tasks:update` lists them): the picker's figure of a
    // conversation is the sidebar's, in its team's colour.
    const all = [...tasks.list(), ...t3Tasks()];
    const presets = settings.presets();
    return space.itemIds.flatMap((id): PickerTarget[] => {
      const item = state.getItem(id);
      if (item?.kind !== 'agent' || !conversationHere(item.threadId)) return [];
      // Only the conversations the right sidebar lists as rows of their own: no quick chat (a tab on the left), no
      // sub-agent (under its lead).
      if (item.quick === true) return [];
      if (!onRight(item.threadId)) return [];
      // A thread of T3 Code's is one of them (docs/decisions/0014-t3-code.md): its whole thread where it is followed, else T3's line.
      const thread = agents.thread(item.threadId) ?? hostThread(item.threadId);
      const line = thread ? summaryOf(thread) : (hostSummary(item.threadId) ?? null);
      const task = tasks.ofThread(item.threadId) ?? all.find((one) => one.threadId === item.threadId);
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
  const conversationHere = (threadId: string): boolean => agents.has(threadId) || hosts.owner(threadId) !== null;
  /**
   * A board's three readings (shared/board-ai.ts) into a conversation's field, as the picker's act for a board: the
   * conversation is not brought to the front, and nothing is sent until the user does.
   */
  const sendBoardToAgent = async (threadId: string, itemId: string, toast: string): Promise<boolean> => {
    const read = await boardChats?.boardOf(itemId);
    if (!read || !conversationHere(threadId)) {
      send('toast', { message: 'The board could not be read' });
      return false;
    }
    send('agent:clip', { threadId, clip: newClip('board', `Board · ${read.name}`, boardHandoff(read.name, read.board)), toast });
    return true;
  };
  /**
   * What was sent goes with its conversation: the tab wears the conversation's mark and moves into its project's tray
   * on the left, under Browser or Board (`state.sendIntoTray` says when it stays).
   */
  const placeSentFirst = (itemId: string, threadId: string, title: string): void => {
    const root = projectRootOfThread(threadId);
    if (state.sendIntoTray(itemId, { threadId, title, at: Date.now() }, root === null ? null : { root, name: nameOfProject(root) }) && root !== null) keepTrays(root);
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
    bootArguments: [schemeArgument(schemeChoice())],
    act: pickerAct,
    // The New Task card, with the page's name and address in its field.
    start: (offer) => {
      // A board: the card with the board's name and its three readings; the project is chosen there.
      if (state.getItem(offer.itemId)?.kind === 'board') {
        void boardChats?.boardOf(offer.itemId).then((read) => {
          if (read) send('page:converse', { text: '', clip: newClip('board', `Board · ${read.name}`, boardHandoff(read.name, read.board)) });
        });
        return;
      }
      const words = pageFrom(offer.itemId, true);
      const web = state.getItem(offer.itemId);
      if (words !== null && web?.kind === 'web') send('page:converse', { text: '', clip: newClip('page', pageLabel('Page', displayHost(web.url), web.title), words) });
    },
    // Ask About This Page: the page's own conversation, in a panel beside it.
    chat: (offer, keys) => void openPageChat(offer.itemId, keys),
    barState: (itemId, back) => send('picker:state', { itemId, back }),
  });
  windows.trust(sendPicker.webContentsId);
  app.on('before-quit', () => sendPicker.destroy());
  /**
   * Opens the picker for a page: `at` in the window's points (under the bar's button, its right edge at the button's;
   * or at the pointer), from the bar or from the page's own menu, by a key or not, with the act asked for chosen.
   */
  const openPicker = (itemId: string, at: { x: number; y: number; align: 'start' | 'end' }, how: { origin: 'bar' | 'page'; keys: boolean; want: PickerAction; selection: string; element: { x: number; y: number } | null }): void => {
    const page = state.getItem(itemId);
    const contents = tabs.contentsFor(itemId);
    if (page?.kind !== 'web' || page.url === '' || !contents || contents.isDestroyed()) return;
    // In the window that shows the page: a window of its own, or the chrome window of its space.
    const win = tabs.windowOf(itemId);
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
    // Its first row asks about the page in a panel beside it, on any page of the web, with who answers (Mozel's own AI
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
    const win = tabs.windowOf(itemId);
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
  const tabs: TabManager = new TabManager({
    engineHints: () => hintsOfEngine,
    onBlankReturn: (details) => crash.record('tab-blank-return', details),
    swipeCue,
    state,
    leaving: () => quitting,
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
        hardenWebSession(ses, broker, downloads, { private: true });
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
    onPromptLink: (url) => void openPromptLink(url),
    zoomFor: (host) => settings.zoomFor(host),
    onZoomChanged: (host, percent) => void settings.setSiteZoom(host, percent),
    searchTemplate: () => settings.get().searchTemplate,
    onStatusUrl: (itemId, url) => send('status:url', { itemId, url }),
    onEdge: (itemId, side) => send('shell:edge', { itemId, side }),
    onPictureFrame: (itemId, image) => send('layout:picture-frame', { itemId, image }),
    onFocus: (itemId) =>
      windows.forItem(itemId, () => {
        asker.noteFocus('page');
        // The keyboard coming back to a pane as the palette goes is macOS's doing, not a choice of that pane (main/overlay.ts).
        if (windows.ofItem(itemId)?.parts?.overlay.isHandingBack()) return;
        const space = state.getActiveSpace();
        if (space.layout?.itemIds.includes(itemId) && space.activeItemId !== itemId) state.activateItem(itemId);
      }),
    onInput: (kind) => asker.noteInput(kind),
    onGone: (itemId) => asker.cancelForItem(itemId),
    onSelfClosed: (itemId) => {
      if (!quitting && state.getItem(itemId)) closeItem(itemId);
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
      autofill?.watch(itemId, contents);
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
    history: { visit: (url) => history.visit(url), setTitle: (url, title) => history.setTitle(url, title) },
    siteIcon: (url, icon) => {
      siteIcons.set(url, icon);
      // Bookmarks and favorites of the site that came without an icon take it now.
      state.iconSeen(url, icon);
    },
    openInNewTab,
    isDarkSite: (host) => settings.get().darkSites.includes(host),
    openLinkBeside: (itemId, url) => openBeside(itemId, url),
    savePdf: (itemId) => void savePdf(itemId),
    capturePage: (itemId) => void capturePageToFile(itemId),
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
    onMainNavigation: (id) => blocker.resetCount(id),
    onMedia: (itemId, event) => {
      if (!state.isPrivateItem(itemId)) nowPlaying.note(itemId, event);
    },
    blocking: (id, host) => ({ blocked: blocker.blockedFor(id), off: blocker.isAllowed(host) }),
  });

  /** Print the page to a PDF the user names; the default name comes from the page title. */
  const savePdf = async (itemId: string): Promise<string | null> => {
    const contents = tabs.contentsFor(itemId);
    const item = state.getItem(itemId);
    if (!contents || item?.kind !== 'web') return null;
    const name = (item.title || 'page').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80);
    const result = await saveDialog({ defaultPath: path.join(settings.get().downloadsDir ?? app.getPath('downloads'), `${name}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (result.canceled || !result.filePath) return null;
    const pdf = await contents.printToPDF({ printBackground: true });
    await writeFile(result.filePath, pdf);
    send('toast', { message: `Saved ${path.basename(result.filePath)}` });
    return result.filePath;
  };

  /** PNG of the visible part of the page (what the user sees), saved where they choose. */
  const capturePageToFile = async (itemId: string): Promise<string | null> => {
    const contents = tabs.contentsFor(itemId);
    const item = state.getItem(itemId);
    if (!contents || item?.kind !== 'web') return null;
    const name = (item.title || 'page').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80);
    const image = await contents.capturePage();
    const result = await saveDialog({ defaultPath: path.join(settings.get().downloadsDir ?? app.getPath('downloads'), `${name}.png`), filters: [{ name: 'PNG', extensions: ['png'] }] });
    if (result.canceled || !result.filePath) return null;
    await writeFile(result.filePath, image.toPNG());
    send('toast', { message: `Saved ${path.basename(result.filePath)}` });
    return result.filePath;
  };

  /** The palette of the window in use (each window has its own: main/overlay.ts). */
  const overlay = {
    show: (query: string, mode: PaletteMode, draft = false): void => cur()?.parts?.overlay.show(query, mode, settings.get().material, draft),
    hide: (): void => cur()?.parts?.overlay.hide(),
    isVisible: (): boolean => cur()?.parts?.overlay.isVisible() ?? false,
    showing: (mode: PaletteMode): boolean => cur()?.parts?.overlay.showing(mode) ?? false,
  };

  // A field over any app (main/float.ts): its own system-wide key; made at its first use.
  const floating = new FloatWindow({ chromeSession: chromeSes, preloadPath, trust: (id) => windows.trust(id), scheme: () => schemeChoice() });
  app.on('before-quit', () => floating.close());
  /** In a build that is not packaged, `MOZEL_WINDOWS_DELAY_MS` holds the windows back (the tests' way to make Mozel wait). */
  const heldBack = async (): Promise<void> => {
    const ms = !app.isPackaged ? Number(process.env['MOZEL_WINDOWS_DELAY_MS'] ?? 0) : 0;
    if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
  };
  /**
   * The window in front taken, and the field over any app brought up with it (decision 0010): the system's list says
   * which window is in front and whose it is; Electron's takes it. macOS asks for Screen Recording the first time (the
   * windows are asked for before the leave is read: Electron says "denied" also while macOS has never asked); refused,
   * the field says where to allow it. In a build that is not packaged, `MOZEL_FRONT_WINDOW` names a picture that stands
   * in for the window (the tests'; nothing is taken then). Taking longer than a moment (macOS's question is up the
   * first time), the field comes up at once and says so.
   */
  const takeFrontWindow = async (): Promise<void> => {
    const waiting = setTimeout(() => floating.show({ problem: WINDOWS_WAITING }), WAIT_SIGN_MS);
    try {
      await takeFrontWindowNow();
    } finally {
      clearTimeout(waiting);
    }
  };
  const takeFrontWindowNow = async (): Promise<void> => {
    await heldBack();
    const stand = !app.isPackaged ? process.env['MOZEL_FRONT_WINDOW'] : undefined;
    if (stand) {
      const image = nativeImage.createFromPath(stand);
      const said = process.env['MOZEL_FRONT_WINDOW_TEXT'];
      floating.show(image.isEmpty() ? { problem: 'That window could not be taken' } : { picture: { mediaType: 'image/jpeg', data: pageJpeg(image), app: 'Test App', title: path.basename(stand), ...(said ? { text: said } : {}) } });
      return;
    }
    const system = await systemWindows();
    const id = frontWindowId(system, process.pid);
    const sources = await windowsAfterAsking(() => desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1600, height: 1600 } }), screenAllowed);
    if (!sources) {
      floating.show({ problem: SCREEN_REFUSED });
      return;
    }
    // Where the system gave no order (not macOS): the first window that is not Mozel's in Electron's own list.
    const own = new Set(BrowserWindow.getAllWindows().map((win) => win.getMediaSourceId()));
    const source = id ? sources.find((one) => one.id === id) : sources.find((one) => !own.has(one.id) && one.name.trim() !== '');
    if (!source || source.thumbnail.isEmpty()) {
      floating.show({ problem: id || sources.length > 0 ? 'Mozel may not see that window' : 'No window of another app is in front' });
      return;
    }
    const owned = system.find((window) => `window:${window.number}:0` === source.id);
    const title = source.name.replace(/\s+/g, ' ').trim().slice(0, 120);
    // Its text too, where Mozel may read it (the first time macOS asks; until then the picture goes with a word on why).
    const readable = owned ? mayReadWindows() : true;
    const text = owned && readable ? await windowText(owned.pid, source.name) : null;
    const note = textNote(process.platform, readable);
    floating.show({ picture: { mediaType: 'image/jpeg', data: pageJpeg(source.thumbnail), app: owned?.owner ?? '', title, ...(text ? { text } : {}) }, ...(note ? { problem: note } : {}) });
  };
  /** The system-wide keys: Mozel forward with the palette, the field over any app, and the window in front taken into it. All are set anew together. */
  const applySummon = (accelerator: string | null, floatKey: string | null = settings.get().floatShortcut, shotKey: string | null = settings.get().windowShotShortcut): void => {
    globalShortcut.unregisterAll();
    if (shotKey) {
      let ok: boolean;
      try {
        ok = globalShortcut.register(shotKey, () => void takeFrontWindow().catch((error: unknown) => floating.show({ problem: error instanceof Error ? error.message : String(error) })));
      } catch {
        ok = false;
      }
      if (!ok) send('toast', { message: `Could not register “${shotKey}” (taken or not a valid shortcut)` });
    }
    if (floatKey) {
      let ok: boolean;
      try {
        ok = globalShortcut.register(floatKey, () => floating.show());
      } catch {
        ok = false;
      }
      if (!ok) send('toast', { message: `Could not register “${floatKey}” (taken or not a valid shortcut)` });
    }
    if (!accelerator) return;
    const summon = () => {
      front();
      showPalette('new');
    };
    let ok: boolean;
    try {
      ok = globalShortcut.register(accelerator, summon);
    } catch {
      ok = false;
    }
    if (!ok) send('toast', { message: `Could not register “${accelerator}” (taken or not a valid shortcut)` });
  };
  applySummon(settings.get().summonShortcut);
  app.on('will-quit', () => globalShortcut.unregisterAll());

  // Parts of the main window in windows of their own: a conversation, a task's review, a terminal. Chrome pages of
  // Mozel's that hear what their kind needs; the main window's pane of a terminal says where it went.
  const sideWindows: SideWindows = new SideWindows({
    chromeSession: chromeSes,
    preloadPath,
    trust: (id) => windows.trust(id),
    mirror: (contents, kind) => windows.mirror(contents, kind),
    scheme: () => schemeChoice(),
    changed: (kind) => {
      if (kind === 'terminal') send('terminal:out', { itemIds: sideWindows.items('terminal') });
    },
  });

  // Links from other apps: a little window first (keep it or let it go), or straight into a tab.
  const little = new LittleWindows({
    chromeSession: chromeSes,
    preloadPath,
    trust: (id) => windows.trust(id),
    scheme: () => schemeChoice(),
    attach: (itemId, win, top) => tabs.popoutInto(itemId, win, top),
    onDiscard: (itemId) => {
      if (state.getItem(itemId)) closeItem(itemId);
    },
  });
  const openExternal = (url: string): void => {
    if (decideNavigation(url).action !== 'allow') return;
    if (settings.get().externalLinks === 'tab') {
      openInNewTab(url, false);
      front();
      return;
    }
    const item = state.createWebItem('', { background: true });
    tabs.navigate(item.id, url);
    little.show(item.id);
  };
  // Links from other apps are handed to `openExternal` once this start's windows have shown (further down).
  /** The extension popup of the window in use. */
  const extPopup = {
    open: (url: string, corner: { x: number; y: number }): void => cur()?.parts?.extPopup.open(url, corner),
    close: (): void => cur()?.parts?.extPopup.close(),
  };

  /** The Mac is kept from sleeping while an agent works, where the user lets it be. */
  let awake: number | null = null;
  const keepAwake = (working: boolean): void => {
    const want = working && settings.get().agentsAwake;
    if (want && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
    else if (!want && awake !== null) {
      powerSaveBlocker.stop(awake);
      awake = null;
    }
  };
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
  const worktreesDir = process.env['MOZEL_WORKTREES'] || (process.env['MOZEL_USER_DATA'] ? path.join(userData, 'worktrees') : path.join(os.homedir(), '.mozel', userData.endsWith(' Dev') ? 'worktrees-dev' : 'worktrees'));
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
  // Conversations with agents, drawn by Mozel itself (main/agent/engine.ts, docs/decisions/0007-agent-ui.md). The agent
  // is the user's own program, started in the environment of their shell.
  // Mozel's keeper (src/keeper, docs/decisions/0012-agent-keeper.md) runs Claude Code's programs in a small program of
  // Mozel's own, so that a quit, an update or a crash of Mozel does not stop a turn; Codex and ACP agents run in Mozel.
  // One connection, owned here; no window, page or agent is told the socket's path or the key.
  // The keeper is off (Settings has no switch for it); a run kept by an earlier build is still followed.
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
    // Mozel's own notifier in the bundle; from source only a stand-in a test names (MOZEL_KEEPER_NOTIFIER).
    notifier: () => {
      if (app.isPackaged) return existsSync(path.join(helpers, 'Mozel Alerts.app')) ? path.join(helpers, 'Mozel Alerts.app') : null;
      const standIn = process.env['MOZEL_KEEPER_NOTIFIER'];
      return standIn && path.isAbsolute(standIn) ? standIn : null;
    },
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
      if (newest && thread && !threadWatched(threadId)) notifier.onThread(threadId, thread.title, `Asks you for a secret · ${newest.name}`, 'asks');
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
  // Mozel keeps no memory for agents: an older profile's memory.json is left as it is, never read or given to anyone.
  // What was allowed beyond once from a conversation, and Mozel's own rules for Codex (docs/SECURITY.md, "What Mozel answers for Codex").
  const approvals = new Approvals({ file: path.join(userData, 'approvals.json'), home: os.homedir(), rootOf: (thread) => tasks.ofThread(thread.id)?.root ?? thread.cwd });
  await approvals.load();
  /** The project a conversation belongs to: its task's folder, else its own. */
  const projectOf = (threadId: string): string | null => tasks.ofThread(threadId)?.root ?? agents.thread(threadId)?.cwd ?? null;
  // The plans' usage, only as the agents' own programs report it: one per program, in memory.
  const usageOf = new Map<AgentDriverId, AgentUsage>();
  // The runs the hosts' lines named as they began, for the dashboard's turns (main/run-ledger.ts).
  const runLedger = new RunLedger(path.join(userData, 'host-runs.json'));
  app.on('will-quit', () => void runLedger.flush().catch(() => undefined));
  // The agents' own session logs on this Mac, read for their usage figures only (main/agent-logs.ts); a test names
  // a home of its own, or `none` (e2e/helpers.ts: no test reads the user's own logs).
  const agentLogs = new AgentLogs({ home: () => (process.env['MOZEL_AGENT_LOGS'] === 'none' ? null : (process.env['MOZEL_AGENT_LOGS'] ?? os.homedir())), file: path.join(userData, 'agent-logs.json') });
  app.on('will-quit', () => void agentLogs.flush().catch(() => undefined));
  /** A program said its plan's usage, a turn ended: the dashboard's widgets that read on it (set where the dashboard is made). */
  let planReported = (): void => undefined;
  let turnEndedForDashboard = (): void => undefined;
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
  // The link to T3 Code (docs/decisions/0014-t3-code.md): made below, once the window's state and the tabs are.
  let t3: T3Link | null = null;
  // An icon chosen (or reset) in Mozel: T3's marks are worked out again first, since a project of T3's wears its letters
  // only while the user chose nothing. (Bound here, after `t3` is declared: the store's tidy at start-up fires before.)
  projectIconsChanged = () => void refreshT3Marks().finally(() => send('project-icons:update', iconsView()));
  /**
   * Every start of a conversation is a thread of T3's (docs/decisions/0015-engine-to-t3.md): the card, a schedule, an
   * issue rule, a draft's pickup, an eval's case, a lead's child, the door's hooks, a pull request's review. Set once
   * the link is made (below); until then, and without T3, it says in words why nothing can begin.
   */
  interface T3Start {
    prompt: string;
    presetId?: string | null;
    /** The project's folder (one T3 knows); Mozel's scratch folder, or none, means T3's "No project". */
    cwd?: string | null;
    isolation?: 'worktree' | 'local';
    /** The ref a worktree starts from; a thread it stands on top of (its branch is the ref). */
    from?: string | null | undefined;
    onTop?: string | null | undefined;
    start?: { access?: AgentAccess | undefined; plan?: boolean | undefined; model?: string | null | undefined; behind?: boolean | undefined; after?: number | undefined } | undefined;
    images?: ReadonlyArray<{ mediaType: string; data: string }> | undefined;
    title?: string | undefined;
    tags?: string[] | undefined;
    context?: unknown;
    /** The agent chosen on the desk's chip: that host, its provider, model and effort, over the preset's. */
    agent?: AiChoice | undefined;
    /** The host whose project the task is for: it begins there alone; an agent of another host's is refused. */
    host?: AgentHostId | undefined;
  }
  let launchInT3 = (_input: T3Start): Promise<string> => Promise.reject(new Error(NO_HOST_WORDS));
  /** The row of a thread T3 just made, once its list names it (its folder and branch are T3's), as a task's facts. */
  let t3TaskSoon = (_threadId: string): Promise<Task> => Promise.reject(new Error('Conversations need T3 Code'));
  /** The branch panel of T3's threads (main/t3/branch.ts, decision 0015 B2, B3): made once the link and the review's helpers are. */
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
      planReported();
    },
    background: (threadId, list) => void behind.reported(threadId, list),
    turnEnded: (thread, status) => {
      turnEndedForDashboard();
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
      const line = summaryOf(thread);
      const body = why === 'request' ? `Asks you · ${line.ask?.title ?? ''}` : why === 'failed' ? `Stopped · ${thread.turns.at(-1)?.error ?? thread.statusText}` : `Finished · ${line.lastSaid.split('\n')[0] ?? ''}`;
      notifier.onThread(thread.id, thread.title, body.slice(0, 140), why === 'request' ? 'asks' : why === 'failed' ? 'failed' : 'done');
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

  const tasks: TaskManager = new TaskManager({
    file: path.join(userData, 'tasks.json'),
    // A thread of T3's as a task of its own checkout (main/t3/branch.ts): the review reads it with Mozel's own git.
    outside: (taskId) => t3Branch?.task(taskId) ?? orcaBranch?.task(taskId),
    promptsDir: path.join(userData, 'tasks'),
    worktreesDir,
    // The folder, as Settings › Automation has it. Branches begin with `mozel/` and submodules are set up (fixed
    // defaults, not settings).
    worktreeHome: () => settings.get().worktreeDir,
    worktreeRoots: () => settings.get().worktreeDirsUsed,
    // A lead is not merged into while its agent is in a turn; once a child is merged into it, it is told to try the result.
    busy: (task) => task.threadId !== null && agents.thread(task.threadId)?.turns.at(-1)?.status === 'running',
    mergedInto: (child, lead) => {
      if (lead.threadId) agents.report(lead.threadId, `“${child.title}” (${child.branch ?? 'its branch'}) was merged into your branch. Run the project’s checks on the merged result before you go on.`);
    },
    scratchDir,
    presets: () => settings.presets(),
    startSession: ({ preset, cwd, title, promptFile, tabId, root, behind, env }) => {
      // A task's agent is a terminal tab like any other: it is found, renamed, moved, split and
      // closed where the tabs are, and it is on the Wall. A new one comes to the front (the user
      // has just started it) in its project's folder; started again, it keeps the tab it has.
      const tmuxName = settings.get().terminal.persistSessions ? `mozel-${randomUUID().slice(0, 8)}` : undefined;
      const session = pty.create({ preset, cwd, title, promptFile: promptFile ?? undefined, tmuxName, env });
      const tab = tabId ? state.getItem(tabId) : undefined;
      if (tab?.kind === 'terminal') {
        const before = tab.sessionId;
        state.updateItem<TerminalItem>(tab.id, { sessionId: session.id, tmuxName: session.tmux, title: session.title, presetId: session.presetId });
        if (before && before !== session.id) endForGood(before);
        return { sessionId: session.id, tabId: tab.id };
      }
      // Started behind, its tab does not come to the front: the user goes on where they are.
      const item = state.createTerminalItem({ sessionId: session.id, title: session.title, presetId: session.presetId, cwd: session.cwd, tmuxName: session.tmux }, behind ? { background: true } : {});
      state.addToGroup(item.id, state.projectGroup(root, path.basename(root)).id);
      return { sessionId: session.id, tabId: item.id };
    },
    session: (sessionId) => pty.get(sessionId),
    endSession: (sessionId) => {
      const tab = state.findTerminalItem(sessionId);
      endForGood(sessionId);
      if (tab) closeItem(tab.id);
    },
    startThread: ({ preset, cwd, title, prompt, root, start, images, parent }) => {
      const native = driverOf(preset);
      if (!native || !agentDrivers[native]) return null;
      const thread = agents.create({ presetId: preset.id, cwd, title, access: start.access, plan: start.plan, model: start.model, effort: start.effort });
      // The conversation is a tab like any other, in its project's folder; in front (the user has just started it) unless it was started behind.
      const tab = state.createAgentItem({ threadId: thread.id, title: thread.title, presetId: preset.id, cwd }, start.behind ? { background: true } : {});
      state.addToGroup(tab.id, state.projectGroup(root, path.basename(root)).id);
      // Begun at once, or (a task that is to start at a time) with its first message held until then.
      // A task another conversation's agent started begins with that agent's words, drawn as its (shared/team.ts).
      if (prompt.trim() !== '') void agents.send(thread.id, { text: prompt, ...(images ? { images } : {}), ...(start.after !== undefined ? { after: start.after } : {}), ...(parent ? { origin: 'parent' as const, from: parent } : {}) }).catch((err: unknown) => console.warn('[agents] the first message could not be sent:', err));
      return { threadId: thread.id, tabId: tab.id };
    },
    setUp: (task) => setUpWorktree(task),
    projectEnv: (root) => projectVars(root, 'the task’s agent'),
    extrasKept: (title, folders) => send('toast', { message: `Kept with its work, from “${title}”: ${folders.join(', ')}` }),
    hasThread: (threadId) => agents.has(threadId),
    endThread: async (threadId) => {
      const tab = state.findAgentItem(threadId);
      // Its way in through the door goes with it, and so does a pointer that marks a page for it.
      door.revoke(threadId);
      pageMarks.gone(threadId);
      void behind.gone(threadId);
      void secretAsks.gone(threadId);
      takeBackAll(threadId);
      void wipeSignIns(threadId);
      schedules.removeFor(threadId);
      scoreNotes.forget(threadId);
      teamLog.forget(threadId);
      void recordings.forget(threadId);
      for (const [sessionId, lend] of lentTerminals) if (lend.threadId === threadId) lendTerminal(sessionId, null);
      await agents.remove(threadId);
      if (tab) closeItem(tab.id);
    },
    renameThread: (threadId, title) => {
      agents.rename(threadId, title);
      const tab = state.findAgentItem(threadId);
      if (tab) state.updateItem<AgentItem>(tab.id, { title });
    },
    changed: (list) => {
      send('tasks:update', [...list, ...t3Tasks()]);
      // A review's own window closes when its task is archived, and takes the task's name.
      sideWindows.follow('review', new Map(list.filter((task) => task.archivedAt === null).map((task) => [task.id, task.title] as const)));
    },
  });
  await tasks.load();
  // A project's evals: each case by each chosen agent in a worktree of its own, its check after the first turn.
  const evals = new Evals({
    dir: path.join(userData, 'evals'),
    start: async ({ folder, prompt, presetId, access, race }) => {
      const threadId = await launchInT3({ prompt, presetId, cwd: folder, isolation: 'worktree', tags: [`eval:${race}`], start: { access, plan: false, behind: true } });
      const task = await t3TaskSoon(threadId);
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
    const made = async (input: T3Start): Promise<Task> => t3TaskSoon(await launchInT3({ ...input, ...(asked ? { title: titleFromPrompt(prompt) } : {}), ...place }));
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
      door.adopt(made.id);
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
  // Review guides (decision 0009): the task's agent reads its changes (read-only) and writes a tour of them.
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
      await launchInT3({ prompt: draft.prompt, presetId: draft.presetId, cwd: draft.folder, isolation: known && !known.capabilities().worktree ? 'local' : 'worktree', start: { behind: true } });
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
  // ----- a terminal lent to an agent (shared/terminal-lend.ts) -----
  /** Lent terminals by session: to which conversation, whether the user allowed its typing, whether the user took it back by typing. */
  const lentTerminals = new Map<string, { threadId: string; allowed: boolean; paused: boolean; writes: number[] }>();
  const lendTerminal = (sessionId: string, threadId: string | null): void => {
    if (threadId === null) lentTerminals.delete(sessionId);
    else lentTerminals.set(sessionId, { threadId, allowed: false, paused: false, writes: [] });
    if (pty.get(sessionId)) pty.setLent(sessionId, threadId, false);
  };
  pty.on('exited', (sessionId: string) => lentTerminals.delete(sessionId));
  const terminalTools = (threadId: string): NonNullable<McpTools['terminal']> => {
    const mine = (): string[] => [...lentTerminals.entries()].filter(([id, lend]) => lend.threadId === threadId && pty.get(id) !== undefined).map(([id]) => id);
    const which = (terminal: string): string => {
      const own = mine();
      if (terminal === '') {
        if (own.length === 1) return own[0]!;
        throw new Error(own.length === 0 ? 'No terminal is lent to you: open one of your own with terminal_open, or the user lends one from the conversation’s lend menu.' : 'Several terminals are lent to you: name one (terminal_list).');
      }
      if (!own.includes(terminal)) throw new Error('That terminal is not lent to you: terminal_list names those that are.');
      return terminal;
    };
    /** Types into a lent terminal: the first time with the user's leave, never while the user has it back. */
    const write = async (terminal: string, bytes: string, shown: string, enter: boolean): Promise<string> => {
      const id = which(terminal);
      const lend = lentTerminals.get(id)!;
      if (lend.paused) throw new Error('The user typed in this terminal: it is theirs until they hand it back to you.');
      const why = writeRefusal(lend.writes, Date.now(), bytes.length);
      if (why) throw new Error(why);
      if (!lend.allowed) {
        const title = pty.get(id)?.title ?? 'a terminal';
        const allowed = await agents.askUser(threadId, { kind: 'permission', entry: null, tool: 'other', name: `the terminal “${title}”`, title: `Type into the terminal “${title}”`, detail: shown, diff: '' });
        if (!allowed) return 'The user did not allow it: nothing was typed.';
        const now = lentTerminals.get(id);
        if (!now || now.threadId !== threadId) throw new Error('The terminal was taken back meanwhile: nothing was typed.');
        if (now.paused) throw new Error('The user typed in this terminal meanwhile: nothing was typed.');
        now.allowed = true;
      }
      lend.writes = [...lend.writes.filter((at) => Date.now() - at < 10_000), Date.now()];
      pty.write(id, bytes);
      if (enter) {
        // Enter as a key of its own a moment later: a program that reads keys takes text and Enter at once for a paste.
        await new Promise((resolve) => setTimeout(resolve, 150));
        pty.write(id, '\r');
      }
      return enter ? 'Typed, and pressed Enter.' : 'Typed.';
    };
    return {
      list: () => {
        const own = mine();
        if (own.length === 0) return Promise.resolve('No terminal is lent to you: open one of your own with terminal_open, or the user lends one from the conversation’s lend menu.');
        return Promise.resolve(
          own
            .map((id) => {
              const info = pty.get(id)!;
              const lend = lentTerminals.get(id)!;
              return `- ${id} · “${info.title}” · ${info.cwd} · ${info.ai ? `${info.ai} runs in it` : info.status === 'running' ? 'a program is at work' : 'quiet'}${lend.paused ? ' · the user is typing there: not yours until handed back' : lend.allowed ? '' : ' · typing asks the user first'}`;
            })
            .join('\n'),
        );
      },
      open: (title) => {
        if (mine().length >= TERMINALS_LENT_MAX) return Promise.reject(new Error(`${TERMINALS_LENT_MAX} terminals are lent to you already: use one of them (terminal_list).`));
        const tab = state.findAgentItem(threadId);
        if (!tab) return Promise.reject(new Error('The conversation has no tab to open a terminal beside.'));
        // Beside the conversation, in its folder (the user's own button opens the same), then lent to it at once.
        const item = state.getItem(openCompanion(tab.id));
        if (item?.kind !== 'terminal') return Promise.reject(new Error('No terminal could be opened.'));
        if (title !== '') {
          pty.rename(item.sessionId, title);
          state.updateItem<TerminalItem>(item.id, { title });
        }
        lendTerminal(item.sessionId, threadId);
        const info = pty.get(item.sessionId);
        return Promise.resolve(`Opened the terminal ${item.sessionId} (“${info?.title ?? title}”) in ${info?.cwd ?? tab.cwd}, lent to you. Type into it with terminal_type; the user is asked the first time, and takes it over by typing in it.`);
      },
      read: (terminal, lines) => {
        const id = which(terminal);
        const tail = outputTail(pty.scrollback(id).slice(-400_000), lines, 1000);
        return Promise.resolve(`(The terminal “${pty.get(id)?.title ?? ''}”${tail.cut ? `, its last ${lines} lines` : ''}.)\n${tail.text}`.slice(-16_000));
      },
      type: (terminal, text, enter) => {
        const id = which(terminal);
        // Several lines go as one paste where the program takes pastes; elsewhere a line break would run each line.
        const paste = pty.takesPastes(id);
        const words = paste ? text.replace(/\r\n?/g, '\n') : text.replace(/[\r\n]+/g, ' ');
        const bytes = paste && /\n/.test(words) ? `\u001b[200~${words}\u001b[201~` : words;
        return write(id, bytes, text, enter);
      },
      key: (terminal, key) => {
        const bytes = TERMINAL_KEYS[key];
        if (bytes === undefined) return Promise.reject(new Error(`That key is not one an agent may press: ${Object.keys(TERMINAL_KEYS).join(', ')}.`));
        return write(terminal, bytes, `The key ${key}`, false);
      },
      wait: async (terminal, text, seconds) => {
        const id = which(terminal);
        const start = pty.scrollback(id).length;
        const began = Date.now();
        const deadline = began + Math.min(seconds, TERMINAL_WAIT_MAX_S) * 1000;
        let said: string;
        for (;;) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          const now = pty.scrollback(id);
          said = now.length >= start ? now.slice(start) : now.slice(-8000);
          const seen = outputTail(said, 2000, 1000).text;
          const quiet = Date.now() - (pty.get(id)?.lastOutputAt ?? 0) > 1500 && Date.now() - began > 1500;
          if ((text !== '' && seen.includes(text)) || (text === '' && quiet) || Date.now() >= deadline || !pty.get(id)) break;
        }
        const tail = outputTail(said, 40, 1000).text;
        const found = text !== '' && outputTail(said, 2000, 1000).text.includes(text);
        return `${text === '' ? 'It printed' : found ? `“${text}” came` : `“${text}” did not come within ${seconds} s; it printed`}${tail === '' ? ' nothing.' : `:\n${tail}`}`;
      },
    };
  };
  // ----- a lead's team (shared/team.ts): its record, and its children talking to each other -----
  const teamLog = new TeamLog({ file: path.join(userData, 'team-log.json'), changed: (lead) => send('team:update', { lead }) });
  /** The conversation at the top of a conversation's line of parents: its team's lead (itself for a lead). */
  const leadOf = (threadId: string): string => {
    let at = threadId;
    for (let step = 0; step < 8; step += 1) {
      const task = tasks.ofThread(at);
      const parent = task ? parentOf(task) : null;
      if (parent === null) return at;
      at = parent;
    }
    return at;
  };
  /** A lead's children that have a conversation, the oldest first. */
  const childrenOf = (lead: string): Task[] =>
    tasks
      .list()
      .filter((task) => task.threadId !== null && parentOf(task) === lead)
      .sort((a, b) => a.createdAt - b.createdAt);
  /** The files a conversation has changed (a line of them at least), from its own folder. */
  const filesOf = (threadId: string): string[] => {
    const thread = agents.thread(threadId);
    if (!thread) return [];
    const line = scoreLine(thread);
    const root = line.cwd.endsWith('/') ? line.cwd : `${line.cwd}/`;
    return [...new Set(line.turns.flatMap((turn) => turn.files.filter((file) => file.added + file.removed > 0).map((file) => (file.path.startsWith(root) ? file.path.slice(root.length) : file.path))))];
  };
  const teamTalkOn = (lead: string): boolean => tasks.ofThread(lead)?.teamTalk === true;
  /** A child's two tools (list_teammates, message_teammate); null for a conversation that is no child. */
  const teamTools = (threadId: string): { list: () => Promise<string>; tell: (to: string, text: string) => Promise<string> } | null => {
    const own = tasks.ofThread(threadId);
    if (!own || parentOf(own) === null) return null;
    const lead = leadOf(threadId);
    const mates = (): Task[] => childrenOf(lead).filter((task) => task.threadId !== threadId);
    return {
      list: () => {
        const mine = new Set(filesOf(threadId));
        const lines = mates().map((task) => {
          const files = filesOf(task.threadId!);
          const shared = files.filter((file) => mine.has(file));
          return `- ${task.id} · “${task.title}” · ${standsOf(task)} · asked: ${noteLine(task.prompt, 120)}${files.length > 0 ? ` · changed: ${files.slice(0, 12).join(', ')}` : ''}${shared.length > 0 ? ` · you changed these too: ${shared.join(', ')}` : ''}`;
        });
        const said = teamTalkOn(lead)
          ? 'Your lead lets its agents talk to each other: message_teammate reaches one of them, or all.'
          : 'Your lead has not let its agents talk to each other: message_teammate is refused, and what you found goes to your lead when you end your turn.';
        return Promise.resolve([`Your lead: “${tasks.ofThread(lead)?.title ?? agents.thread(lead)?.title ?? 'the conversation that started you'}”.`, said, lines.length > 0 ? `Your teammates:\n${lines.join('\n')}` : 'You have no teammates: your lead started no other agent.'].join('\n'));
      },
      tell: async (to, text) => {
        if (!teamTalkOn(lead)) throw new Error('Your lead has not let its agents talk to each other: what you found goes to your lead when you end your turn.');
        const all = mates();
        const targets = to === 'all' ? all : all.filter((task) => task.id === to || task.threadId === to);
        if (targets.length === 0) throw new Error(to === 'all' ? 'You have no teammates: your lead started no other agent.' : 'No teammate has that id: list_teammates names them.');
        const sender = agents.thread(threadId);
        const turnStart = sender?.turns.at(-1)?.startedAt ?? 0;
        let sent = teamLog
          .of(lead)
          .filter((note) => note.kind === 'peer' && note.from === threadId && note.at >= turnStart)
          .reduce((count, note) => count + note.to.length, 0);
        const reached: Task[] = [];
        const refused: string[] = [];
        for (const task of targets) {
          const thread = task.threadId ? agents.thread(task.threadId) : undefined;
          if (!thread) {
            refused.push(`“${task.title}” runs in a terminal`);
            continue;
          }
          if (thread.settled !== null) {
            refused.push(`“${task.title}” is settled`);
            continue;
          }
          const why = peerRefusal(teamLog.of(lead), Date.now(), threadId, thread.id, text, sent);
          if (why !== null) {
            refused.push(targets.length === 1 ? why : `“${task.title}”: ${why}`);
            continue;
          }
          await agents.send(thread.id, { text: teammateMessage(own.title, text), origin: 'teammate', from: threadId });
          teamLog.add({ lead, from: threadId, to: [thread.id], kind: 'peer', text });
          sent += 1;
          reached.push(task);
        }
        if (reached.length === 0) throw new Error(refused.join('; '));
        return `Told ${reached.map((task) => `“${task.title}”`).join(', ')}. One that is at work reads it when its turn ends.${refused.length > 0 ? ` Not told: ${refused.join('; ')}.` : ''}`;
      },
    };
  };
  // The harness as layers (decision 0010): what a conversation's agent is given, read from the disk when asked. A
  // host's conversation (T3 Code's thread, Orca's chat) is read too: its agent (Claude Code, Codex) reads the same
  // files in its folder whichever app runs it. Its leave is the host's, said as the host's.
  const harnessThread = (threadId: string): { title: string; driver: AgentDriverId; cwd: string; access: string; context: AgentThread['context']; presetId: string } | null => {
    const own = agents.thread(threadId);
    if (own) return { title: own.title, driver: own.driver, cwd: own.cwd, access: AGENT_ACCESS.find((entry) => entry.id === own.access)?.name ?? own.access, context: own.context, presetId: own.presetId };
    const host = hosts.of(threadId);
    if (!host) return null;
    const held = hostThread(threadId) ?? hostFacts(threadId);
    const line = hostSummary(threadId);
    const facts = held ?? line;
    if (!facts || facts.cwd === '') return null;
    const access = held ? (AGENT_ACCESS.find((entry) => entry.id === held.access)?.name ?? held.access) : '';
    return { title: facts.title, driver: facts.driver, cwd: facts.cwd, access: access ? `${access}, as set in ${host.name}` : `As set in ${host.name}`, context: held?.context ?? null, presetId: facts.presetId };
  };
  const harnessOf = async (threadId: string) => {
    const thread = harnessThread(threadId);
    if (!thread) throw new Error('That conversation is gone.');
    return readHarness({
      threadId,
      driver: thread.driver,
      cwd: thread.cwd,
      home: os.homedir(),
      access: thread.access,
      door: false,
      context: thread.context,
      program: programName(settings.presets().find((preset) => preset.id === thread.presetId)?.command ?? ''),
      // What was allowed beyond once from this project's conversations (Mozel's own rules for Codex among them).
      given: approvals.rows(projectOf(threadId) ?? thread.cwd).filter((row) => row.driver === thread.driver),
    });
  };
  const harnessDesk = new HarnessDesk({
    home: os.homedir(),
    map: harnessOf,
    // Mozel's own AI for one-shot asks, through its host (never the conversation's program).
    program: (threadId) => {
      const thread = harnessThread(threadId);
      return Promise.resolve(thread ? hostAgent(mozelAi, 'once', `Mozel asks: the harness of ${thread.title || 'a conversation'}`, projectOf(threadId) ?? thread.cwd) : null);
    },
    programName: (threadId) => programName(settings.presets().find((preset) => preset.id === harnessThread(threadId)?.presetId)?.command ?? ''),
    // What Mozel recorded of the project's conversations with this agent, for a recommended setup.
    use: (threadId) => (agents.thread(threadId) ? useOf(projectThreads(threadId), Date.now()) : null),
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
  // ----- Mozel's tools for agents (docs/decisions/0018-mozel-mcp.md) ----------------------------------------------------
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
          widgets: dashboard.widgetsOnBoard(),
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
          showBeside(own.id, item.id);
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
        const closed = await askToClose(tab);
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
        if (beside && anchor && anchor.id !== item.id) showBeside(anchor.id, item.id);
        return Promise.resolve(`Opened ${url} in tab ${item.id}${beside ? ', beside the tab in front' : background ? ', behind the tab in front' : ''}.`);
      },
      activate: (tab) => {
        show(tab);
        return Promise.resolve(`Tab ${tab} is in front.`);
      },
      close: async (tab) => {
        const closed = await askToClose(tab);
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
          const itemId = await createBoard();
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
      widgetAdd: (widget) => {
        dashboard.add(widget);
        return Promise.resolve(`Put it on the dashboard (${widget}).`);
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
        const item = createTerminal('shell', { cwd: folder, title: command.slice(0, 40) });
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
        // Nobody answered in five minutes: the card goes and the call ends (decision 0018 D3).
        const timer = setTimeout(() => asker.cancel(id), 5 * 60_000);
        try {
          const answer = await asker.ask(question, { at: 'window' }, { id });
          return answer?.action === 'allow' ? 'once' : answer?.action === 'conversation' ? 'conversation' : answer?.action === 'no' ? 'no' : 'late';
        } finally {
          clearTimeout(timer);
        }
      },
      log: ({ tool, what, ok, note }) => dashboard.note({ widgetId: 'agent', title: `Agent · ${conversationTitle(threadId).slice(0, 60)}`, kind: 'write', what: `${tool} · ${what}`.slice(0, 160), ms: 0, bytes: null, ok, note }),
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

  // Claude Code's hook log (only when MOZEL_AGENT_LOG_DIR names one) → exact agent states. The log names a folder, not a terminal: of the
  // sessions in that folder, only one with an AI CLI in its foreground can be the one that spoke
  // (a shell waiting at its prompt next to it is not).
  const agentLog = new AgentLog();
  agentLog.on('event', (event: HookEvent) => {
    const next = stateFor(event);
    if (!next) return;
    for (const session of pty.list()) {
      if (session.status === 'exited' || projectKey(session.cwd) !== event.project) continue;
      void pty.identify(session.id).then((ai) => {
        if (ai !== null) pty.setAgentState(session.id, next);
      });
    }
  });
  agentLog.start();
  app.on('will-quit', () => agentLog.stop());

  /**
   * The sessions each window's page says it shows (`term:in-view`): on its stage, not under a page that covers it
   * (Settings, the dashboard, the Wall), not moved to a window of its own; a split terminal tab's panes each.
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
    // How long a command must have run for its end to be told out of sight; from source a test may shorten it.
    commandMs: !app.isPackaged && Number(process.env['MOZEL_COMMAND_NOTICE_MS']) > 0 ? Number(process.env['MOZEL_COMMAND_NOTICE_MS']) : COMMAND_NOTICE_MS,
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
      // The notice was pressed to see it: a page that covers the stage (the dashboard) steps aside.
      const shown = item ?? page;
      if (shown) windows.ofItem(shown.id)?.main.send('ui:command', { command: 'show-stage' });
      front();
    },
  });

  // The registrable site of a host, by Chromium's public suffix list: logins of one site are offered on its other hosts.
  const siteRules = new SiteRules();
  const passwords = new PasswordStore({ file: path.join(userData, 'passwords.json'), onChanged: () => send('pw:changed', { hosts: passwords.hosts() }), sites: siteRules });
  await passwords.load();
  // A copied password leaves the clipboard again: after a minute, and when the app quits.
  // (From source the time can be shortened for a test: a packaged app takes no such order.)
  const clearAfter = !app.isPackaged && Number(process.env['MOZEL_CLIPBOARD_CLEAR_MS']) > 0 ? Number(process.env['MOZEL_CLIPBOARD_CLEAR_MS']) : CLIPBOARD_CLEAR_MS;
  const secrets = new SecretClipboard(clipboard, clearAfter);
  // One line in a toast as wide as the sidebar.
  const copiedNote = `Password copied for ${clearAfter === CLIPBOARD_CLEAR_MS ? 'one minute' : `${Math.round(clearAfter / 1000)} s`}`;
  // Before a password is copied the user proves themselves: Touch ID, in the system's sheet.
  // Where the Mac cannot ask (no sensor at hand), a plain question is asked.
  const unlock = new Unlock({
    canAsk: () => process.platform === 'darwin' && systemPreferences.canPromptTouchID(),
    ask: (reason) => systemPreferences.promptTouchID(reason),
    confirm: (reason, words) =>
      confirmed(
        {
          kind: 'guard',
          raised: 'you',
          icon: 'key',
          title: [words.title],
          detail: [`Mozel is about to ${reason}.`],
          note: 'Touch ID is not at hand on this machine: this question is all that stands before it.',
          remember: null,
          actions: [
            { id: 'cancel', label: 'Cancel', role: 'out' },
            { id: 'copy', label: words.deed, role: 'go' },
          ],
          start: 'out',
        },
        copyAbout,
      ),
  });
  /** Where the question above stands: beside the button that was pressed, when the chrome page named it. */
  let copyAbout: About = { at: 'window' };
  // The proof is about whoever sits there: it ends when the screen locks or the Mac sleeps.
  lockWithSystem(unlock, powerMonitor);
  /** The address of the page a tab shows now (what its view last arrived at); for a tab asleep, what the state remembers. */
  const pageUrlOf = (itemId: string): string => {
    const item = state.getItem(itemId);
    return tabs.contentsFor(itemId)?.getURL() || (item?.kind === 'web' ? item.url : '');
  };
  const fillPassword = async (itemId: string, id?: string): Promise<boolean> => {
    const contents = tabs.contentsFor(itemId);
    if (!contents) return false;
    // Never into a tab lent to an agent: it reads and drives that page (and may run scripts in it).
    if (!holdsLogins(state.webItem(itemId))) {
      send('toast', { message: 'This tab is lent to an agent: no saved password is filled here' });
      return false;
    }
    const candidates = await passwords.forPage(contents.getURL());
    // Asked without naming one (the palette, a key), only a login of this very host is filled.
    const target = id ? candidates.find((c) => c.entry.id === id) : candidates.find((c) => c.exact);
    if (!target) {
      send('toast', { message: passwords.heldBack(contents.getURL()) > 0 ? 'This page is not https: the login saved for its https page is not filled here' : 'No saved login for this page' });
      return false;
    }
    const ok = await passwords.fill(contents, target.entry.id);
    send('toast', { message: ok ? `Filled ${target.entry.username || 'password'}` : 'No login form on this page' });
    return ok;
  };
  /**
   * "Save Password from This Page" (the key's menu, the palette): the login form the user filled in is read here and
   * the password stays here, in this closure, as an offer's does (main/autofill.ts). The question beside the address
   * names the username and the host; only Save keeps it. No renderer is told the password (docs/SECURITY.md, "Passwords").
   */
  const savePasswordFromPage = async (itemId: string): Promise<void> => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'web' || !item.url) {
      send('toast', { message: 'Open the page with the login form first' });
      return;
    }
    // What an agent typed into a tab lent to it is not the user's login (an offer is never made there either).
    if (!holdsLogins(item)) {
      send('toast', { message: 'This tab is lent to an agent: no password is saved from it' });
      return;
    }
    try {
      const contents = tabs.contentsFor(itemId);
      const read = contents ? await passwords.capture(contents) : null;
      if (!read) {
        send('toast', { message: 'Fill in the login form on the page first, then save' });
        return;
      }
      // A password page that names nobody: the name typed on the step before, on the same site, a moment ago.
      const typed = read.username ? null : await autofill?.typedNameFor(itemId, read.host);
      const captured = { ...read, username: typed?.username ?? read.username, account: typed?.account ?? '' };
      // An offer, beside the address of the page it is about: the page stays in use while it is up.
      const save = await confirmed(
        {
          kind: 'offer',
          raised: 'you',
          icon: 'key',
          title: ['Save this password?'],
          detail: [{ site: captured.username || '(no username)' }, ...(captured.account ? [' · account ', { site: captured.account }] : []), ' at ', { site: captured.host }],
          note: offerNote,
          remember: null,
          actions: [
            { id: 'not-now', label: 'Not Now', role: 'out' },
            { id: 'save', label: 'Save', role: 'go' },
          ],
          start: null,
        },
        { at: 'address', itemId },
      );
      if (!save) return;
      await passwords.save(captured.host, captured.username, captured.password, captured.insecure, captured.account);
      send('toast', { message: `Saved password for ${captured.host}` });
    } catch (err) {
      send('toast', { message: err instanceof Error ? err.message : 'Not saved' });
    }
  };
  const showPasswordMenu = async (itemId: string, x: number, y: number): Promise<void> => {
    const candidates = await passwords.forPage(pageUrlOf(itemId));
    // A login kept under another host of the site says so: on hosts that give every customer a name, that is another party.
    const template: MenuItemConstructorOptions[] = candidates.map((c) => ({
      label: `Fill ${c.entry.username || '(no username)'}${c.entry.account ? ` · account ${c.entry.account}` : ''}${c.exact ? '' : ` · saved for ${c.entry.host}`}`,
      click: () => void fillPassword(itemId, c.entry.id),
    }));
    // Said, not hidden: a login saved on https is not offered on a page anyone on the network can rewrite.
    const held = passwords.heldBack(pageUrlOf(itemId));
    if (held > 0) template.push({ label: held === 1 ? 'A saved login is kept for the https page' : `${held} saved logins are kept for the https page`, enabled: false });
    if (template.length) template.push({ type: 'separator' });
    template.push({ label: 'Save Password from This Page', click: () => void savePasswordFromPage(itemId) });
    template.push({
      label: 'Generate a Password (copy)',
      click: () => void secrets.copy(generatePassword()).then(() => send('toast', { message: copiedNote })),
    });
    Menu.buildFromTemplate(template).popup({ ...inWindow(), x: Math.round(x * uiScale()), y: Math.round(y * uiScale()) });
  };

  // Payment cards (main/cards.ts): the number and the name sealed with safeStorage like a password, the
  // security code never kept. The Keychain is opened when a card is first saved or used, never at start.
  const cards = new CardStore({
    file: path.join(userData, 'cards.json'),
    sealer: { available: () => sealsNow(), seal: (plain) => safeStorage.encryptString(plain).toString('base64'), open: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')) },
    onChanged: () => send('card:changed', { count: cards.count() }),
  });
  await cards.load();
  // The list under a page's login or card field stands in the window of the page's tab (each window has its view: makeWindow).
  let fillUp: FillView | null = null;
  /** The offer that is up for a tab (one at a time per tab), and when it came on screen. */
  const autofillOffers = new Map<string, { id: string; shownAt: number; timer: NodeJS.Timeout | null }>();
  const offerNote = process.platform === 'darwin' ? 'Sealed with your Keychain, kept on this Mac.' : 'Sealed by the system, kept on this computer.';
  /** An offer goes by itself after this long; and when the user goes on in its tab this long after it came. */
  const OFFER_MS = 30_000;
  const OFFER_SETTLE_MS = 1_500;
  const offer = (itemId: string, question: Question): Promise<string | null> => {
    const id = `autofill-${itemId}`;
    const held = { id, shownAt: 0, timer: null as NodeJS.Timeout | null };
    autofillOffers.set(itemId, held);
    const asked = asker.ask(question, { at: 'address', itemId }, {
      id,
      onShown: () => {
        held.shownAt = Date.now();
        held.timer = setTimeout(() => asker.cancel(id), OFFER_MS);
      },
    });
    return asked.then((answer) => {
      if (held.timer) clearTimeout(held.timer);
      if (autofillOffers.get(itemId) === held) autofillOffers.delete(itemId);
      return answer?.action ?? null;
    });
  };
  autofill = new Autofill({
    allowed: (itemId) => holdsLogins(state.webItem(itemId)),
    siteOf: (host) => siteRules.siteOf(host),
    isPrivate: (itemId) => state.isPrivateItem(itemId),
    viewBounds: (itemId) => tabs.shown().find((shown) => shown.itemId === itemId)?.bounds ?? null,
    logins: { forPage: (url) => passwords.forPage(url), savedFor: (host) => passwords.savedFor(host), isNever: (host) => passwords.isNever(host), reveal: (id) => passwords.reveal(id) },
    cards: { list: () => cards.list(), opened: () => cards.opened(), reveal: (id) => cards.reveal(id) },
    offerLogin: (itemId, login) => {
      // The username is shown, the password never: eight dots whatever its length.
      const question: Question = {
        kind: 'offer',
        raised: 'page',
        icon: 'key',
        // Naming: the same password is kept for this host without a name, and this sign-in gave one.
        title: login.naming ? ['Save the username for ', { site: login.host }, '?'] : login.update ? ['Update password for ', { site: login.host }, '?'] : ['Save password for ', { site: login.host }, '?'],
        detail: [{ site: login.username || '(no username)' }, ...(login.account ? [' · account ', { site: login.account }] : []), ' · ••••••••'],
        note: offerNote,
        remember: null,
        actions: login.update
          ? [
              { id: 'not-now', label: 'Not Now', role: 'out' },
              { id: 'update', label: 'Update', role: 'go' },
            ]
          : [
              { id: 'never', label: 'Never for This Site', role: 'other' },
              { id: 'not-now', label: 'Not Now', role: 'out' },
              { id: 'save', label: 'Save', role: 'go' },
            ],
        start: null,
      };
      void offer(itemId, question).then(async (action) => {
        try {
          if (action === 'save') {
            await passwords.save(login.host, login.username, login.password, false, login.account);
            send('toast', { message: `Saved password for ${login.host}` });
          } else if (action === 'update' && login.update) {
            await passwords.update(login.update, login.username, login.password, login.account);
            send('toast', { message: login.naming ? `Saved the username for ${login.host}` : `Updated password for ${login.host}` });
          } else if (action === 'never') {
            await passwords.setNever(login.host, true);
            send('toast', { message: `Mozel won’t offer to save passwords for ${login.host}` });
          }
        } catch (err) {
          send('toast', { message: err instanceof Error ? err.message : 'Not saved' });
        }
      });
    },
    offerCard: (itemId, card) => {
      const brand = cardBrand(card.card.number);
      const named = `${brand} •••• ${card.card.number.slice(-4)}`;
      const expiry = expiryWords(card.card.expMonth, card.card.expYear);
      const question: Question = {
        kind: 'offer',
        raised: 'page',
        icon: 'card',
        title: [card.update ? 'Update this card?' : 'Save this card?'],
        detail: [{ site: named }, ...(expiry ? [` · expires ${expiry}`] : [])],
        note: 'The number is sealed with your Keychain. The security code is never kept.',
        remember: null,
        actions: [
          { id: 'not-now', label: 'Not Now', role: 'out' },
          { id: 'save', label: card.update ? 'Update' : 'Save', role: 'go' },
        ],
        start: null,
      };
      void offer(itemId, question).then(async (action) => {
        if (action !== 'save') return;
        try {
          await cards.save({ number: card.card.number, name: card.card.name, expMonth: card.card.expMonth, expYear: card.card.expYear }, card.update ?? undefined);
          send('toast', { message: `Saved ${named}` });
        } catch (err) {
          send('toast', { message: err instanceof Error ? err.message : 'Not saved' });
        }
      });
    },
    proveCard: (card) => {
      // The system's sheet reads "Mozel is trying to <this>."; where it cannot ask, the question stands beside the address.
      const active = state.getActiveItem();
      copyAbout = active?.kind === 'web' ? { at: 'address', itemId: active.id } : { at: 'window' };
      return unlock.request(`fill in the ${card.brand} card ending in ${card.last4}`, { title: 'Fill in the card?', deed: 'Fill In' });
    },
    wentOn: (itemId, how) => {
      const held = autofillOffers.get(itemId);
      if (!held || held.shownAt === 0) return;
      if (how === 'navigate' || Date.now() - held.shownAt > OFFER_SETTLE_MS) asker.cancel(held.id);
    },
    list: {
      show: (show, bounds, itemId) => {
        const chrome = windows.ofItem(itemId) ?? cur();
        const parts = chrome?.parts;
        if (!chrome || !parts) return;
        if (fillUp && fillUp !== parts.fillView) fillUp.hide();
        fillUp = parts.fillView;
        parts.fillView.show(show, roundRect(bounds));
        // Under the questions, above every tab (the palette is a window of its own, above them all).
        if (parts.askView.isUp()) chrome.win.contentView.addChildView(parts.askView.view);
      },
      active: (id, index) => fillUp?.active(id, index),
      hide: () => {
        fillUp?.hide();
        fillUp = null;
      },
      focused: () => fillUp?.isFocused() ?? false,
    },
  });
  for (const item of state.listItems()) {
    const contents = item.kind === 'web' ? tabs.contentsFor(item.id) : null;
    if (contents) autofill.watch(item.id, contents);
  }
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

  // ----- the link to T3 Code (docs/decisions/0014-t3-code.md) ---------------------------------------------------------
  // T3's threads stand in the sidebar as conversations do, in their projects' folders; the conversation is T3's and is
  // held in Mozel's own view. Its rows follow T3's list: a thread made, renamed, settled, archived or deleted in T3's own
  // clients shows here at once, and closing a row here settles it there.
  /** Threads Mozel settled a moment ago: not brought back by a list that has not heard of it yet. */
  const t3Settling = new Map<string, number>();
  /** T3's projects already given a folder in this profile (by T3's id), read before the link's first list is drawn. */
  const t3ProjectsFile = path.join(userData, 't3-projects.json');
  let t3Placed: Set<string> | null = null;
  let t3SyncTimer: NodeJS.Timeout | null = null;
  /** The right sidebar's Archived told again (set once it is defined below). */
  let archiveAreaSoon: () => void = () => undefined;
  const syncT3Items = (): void => {
    for (const host of hosts.all()) syncHostItems(host);
  };
  /**
   * New quick chats whose first message a host is beginning (their empty tabs' ids): meanwhile a
   * host's line of a new quick chat makes no tab of its own, since the empty tab becomes that chat's tab when the host has
   * named its thread. (A host lists the thread before it answers the launch: a second tab stood beside the empty one.)
   */
  const quickBeginning = new Set<string>();
  /** A host's key in the placed set: T3's projects are written bare (as they were), another host's with its id. */
  const placedKey = (host: AgentHost, projectId: string): string => (host.id === 't3' ? projectId : `${host.id}:${projectId}`);
  const syncHostItems = (host: AgentHost): void => {
    const connected = host.state().kind === 'connected';
    const off = !host.on;
    const lines = host.threads();
    // (A helper's thread of Mozel's own AI, tagged so, is no row: it is read and archived by itself, main/mozel-ai.ts.)
    // A page's or a board's own conversation, while its page or board is there, is that page's panel on the right and
    // no tab of its own on the left; once its page or board is gone it is a quick chat again.
    const panelThreads = new Set<string>();
    for (const item of Object.values(state.snapshot().items)) {
      const chat = item.kind === 'web' ? item.pageChat : item.kind === 'board' ? item.boardChat : null;
      if (chat?.threadId) panelThreads.add(chat.threadId.replace(/^t3-/, ''));
    }
    const ofPanel = (line: { threadId: string }): boolean => panelThreads.has(line.threadId.replace(/^t3-/, ''));
    // (By its tag, or by the title Mozel gave it where the tag is lost or the host keeps none.)
    const shown = new Map(lines.filter((line) => line.settled === null && !isHelperThread(line, line.title) && !ofPanel(line)).map((line) => [line.threadId, line]));
    // A conversation deleted in the host itself (its own clients too): its kept sign-ins go with it.
    for (const line of lines) if (line.deleted && keptSignIns.partitionOf(line.threadId) !== null) void wipeSignIns(line.threadId);
    const now = Date.now();
    // A row settled, archived or deleted here waits for T3's list to say so (then the wait ends), or for 8 s.
    for (const [threadId, at] of t3Settling) {
      const line = host.line(threadId);
      if (now - at > 8_000 || !line || line.settled !== null || line.archived || line.deleted) t3Settling.delete(threadId);
    }
    for (const item of state.listItems()) {
      if (item.kind !== 'agent' || hosts.of(item.threadId) !== host) continue;
      const line = shown.get(item.threadId);
      // Off, T3's threads are not shown; while T3 is away its rows stay as they were (they come back to life with it).
      if (off || (connected && ((!line && !host.holdsElsewhere?.(item.threadId)) || t3Settling.has(item.threadId)))) state.closeItem(item.id);
      else if (line && item.title !== line.title) state.updateItem<AgentItem>(item.id, { title: line.title });
      // Pinned in T3 (its Pin thread), pinned here; unpinned there, unpinned here: T3's list is the truth, except while a
      // pin made here waits for T3's word (`t3Pinning`): T3's list that says what was asked ends the wait; one that still
      // says the old word is left until the wait is over, then followed.
      // (A host that has no pins Mozel can set, Orca, leaves a conversation's pin to Mozel.)
      if (line && !off && connected && host.capabilities().pin) {
        const asked = t3Pinning.get(item.threadId);
        if (asked && (asked.pinned === line.pinned || now - asked.at > PIN_WAIT_MS)) t3Pinning.delete(item.threadId);
        if (!t3Pinning.has(item.threadId) && item.pinned !== line.pinned) state.pinItem(item.id, line.pinned);
      }
    }
    if (off || !connected) return;
    const scratch = host.scratchProject();
    // A project's name as T3 has it, on its folder in every space (a rename in T3 shows at once); T3's "No project" keeps
    // the Quick chats folder's name. A folder that is a project of two hosts takes the name of the first of them alone
    // (each host's section shows its own name): two hosts that name it differently do not rename it in turn.
    const namer = (root: string): AgentHost | undefined => hosts.all().find((one) => one.on && one.state().kind === 'connected' && one.projectList().some((project) => project.root === root && !project.archived && project.id !== one.scratchProject()?.id));
    for (const project of host.projectList().filter((one) => one.id !== scratch?.id && !one.archived && namer(one.root) === host))
      for (const space of state.listSpaces())
        for (const group of space.groups) if (group.root === project.root && group.name !== project.title.trim().slice(0, 80)) state.renameGroup(group.id, project.title.trim().slice(0, 80));
    // Every project of T3's has a folder, as in T3's own list, where a project stands without threads too: a new
    // conversation can be begun in it from Mozel. Given once per project: a folder taken out before stays away (until a
    // thread of it is shown, which brings its folder as any thread does; the right sidebar's Archived lists it, and its
    // Unarchive gives the folder back). An archived project is forgotten from that set: when it comes
    // back, from Mozel or from the host's own clients, it is given its folder again (the one it kept, where it has one).
    if (t3Placed) {
      let placed = false;
      for (const project of host.archivedProjects?.() ?? []) if (t3Placed.delete(placedKey(host, project.id))) placed = true;
      for (const project of host.projectList()) {
        if (project.archived || t3Placed.has(placedKey(host, project.id)) || project.id === scratch?.id) continue;
        t3Placed.add(placedKey(host, project.id));
        placed = true;
        state.sharedProjectGroup(project.root, project.title.trim().slice(0, 80));
      }
      if (placed) void writeJsonFileAtomic(t3ProjectsFile, { placed: [...t3Placed] }).catch((error: unknown) => console.warn('[t3] the projects given a folder could not be kept:', error instanceof Error ? error.message : error));
    }
    for (const line of shown.values()) {
      if (t3Settling.has(line.threadId) || !line.project) continue;
      const name = line.project.id === scratch?.id ? QUICK_CHATS : line.project.title;
      const had = state.findAgentItem(line.threadId);
      // A thread of T3's "No project" is a quick chat: a tab among the left sidebar's, in no folder, as a page is. One
      // an older build kept in a Quick chats folder leaves it.
      if (line.project.id === scratch?.id) {
        if (had) {
          if (!had.quick) state.updateItem<AgentItem>(had.id, { quick: true });
          const folder = state.folderOf(had.id);
          if (folder !== null) {
            state.removeFromGroup(had.id);
            // An older Quick chats folder, left empty, goes with its last chat.
            const group = state.listSpaces().flatMap((space) => space.groups).find((one) => one.id === folder);
            if (group?.name === QUICK_CHATS && state.groupMembers(folder).length === 0) state.ungroup(folder);
          }
          continue;
        }
        // One a new chat's empty tab is being begun as: that tab becomes it (`beginChat`), and the line is read again then.
        if (quickBeginning.size > 0) continue;
        const open = state.listSpaces().filter((space) => !space.private);
        const active = state.getActiveSpace();
        const space = active.private ? open[0] : active;
        if (!space) continue;
        const item = state.createAgentItem({ threadId: line.threadId, title: line.title, presetId: host.id, cwd: line.worktreePath ?? line.root, quick: true }, { background: true, spaceId: space.id });
        if (line.pinned) state.pinItem(item.id, true);
        continue;
      }
      // Made a project in the host: a quick chat goes into that project's folder on the right.
      if (had?.quick) {
        state.updateItem<AgentItem>(had.id, { quick: false });
        const moved = state.sharedProjectGroup(line.project.root, name);
        if (moved) state.addToGroup(had.id, moved.group.id);
        continue;
      }
      if (had) {
        // Re-homed in T3 (Make it a project): its row moves into the new project's folder.
        const folder = state.folderOf(had.id);
        const group = folder ? state.listSpaces().flatMap((space) => space.groups).find((one) => one.id === folder) : null;
        if (group && group.root !== null && group.root !== line.project.root) {
          const moved = state.sharedProjectGroup(line.project.root, name);
          if (moved) state.addToGroup(had.id, moved.group.id);
        }
        continue;
      }
      const place = state.sharedProjectGroup(line.project.root, name);
      if (!place) continue;
      const item = state.createAgentItem({ threadId: line.threadId, title: line.title, presetId: host.id, cwd: line.worktreePath ?? line.root }, { background: true, spaceId: place.spaceId });
      state.addToGroup(item.id, place.group.id);
      if (line.pinned) state.pinItem(item.id, true);
    }
  };
  /** How long a pin made in Mozel waits for T3's list to say so (the real T3 answers within a second) before T3's list is followed again. */
  const PIN_WAIT_MS = 3_000;
  /** Threads pinned or unpinned in Mozel a moment ago: what was asked of T3, and when. */
  const t3Pinning = new Map<string, { pinned: boolean; at: number }>();
  /**
   * A pin or unpin made in Mozel (the row's menu, a drop into the pinned rows, ⌘D) becomes T3's: `thread.pin` /
   * `thread.unpin`. Outside a wait the row and T3's list agree (`syncT3Items` keeps them so), so a row that differs from
   * the list was changed here. The list is read again when the wait is over, in case T3's word never came.
   */
  const t3PinsFollow = (): void => {
    const now = Date.now();
    for (const item of state.listItems()) {
      if (item.kind !== 'agent' || t3Pinning.has(item.threadId)) continue;
      const host = hosts.of(item.threadId);
      if (!host || host.state().kind !== 'connected' || !host.capabilities().pin) continue;
      const line = host.line(item.threadId);
      if (!line || line.settled !== null || line.archived || line.pinned === item.pinned) continue;
      t3Pinning.set(item.threadId, { pinned: item.pinned, at: now });
      setTimeout(t3Changed, PIN_WAIT_MS + 200).unref?.();
      void host.pin(item.threadId, item.pinned).catch((error: unknown) => {
        t3Pinning.delete(item.threadId);
        send('toast', { message: error instanceof Error ? error.message : String(error) });
        t3Changed();
      });
    }
  };
  /** The hosts' projects (roots and names) as the window was last told them on the cards. */
  let hostProjectsSaid = '';
  const t3Changed = (): void => {
    if (t3SyncTimer) return;
    t3SyncTimer = setTimeout(() => {
      t3SyncTimer = null;
      syncT3Items();
      // The cards again when a host's projects changed: which host's section a project stands in is drawn from the
      // cards' roots, so they follow the projects, not only a host's connection (else a project archived and brought
      // back in T3 would stand in Mozel's own section, with Mozel's mark instead of T3's).
      const projectsSaid = JSON.stringify(hosts.cards().map((card) => [card.hostId, card.roots, card.titles ?? {}]));
      if (projectsSaid !== hostProjectsSaid) {
        hostProjectsSaid = projectsSaid;
        send('hosts:update', hosts.cards());
      }
      archiveAreaSoon();
      void refreshT3Marks().catch((error: unknown) => console.warn('[t3] a project’s picture could not be read:', error instanceof Error ? error.message : error));
      send('agents:update', allSummaries(agents.list()));
      send('tasks:update', [...tasks.list(), ...t3Tasks()]);
      keepAwake(agents.working().length > 0 || hosts.working());
    }, 30);
  };
  void readJsonFile(t3ProjectsFile).then((data) => {
    const list = (data as { placed?: unknown } | null)?.placed;
    t3Placed = new Set(Array.isArray(list) ? list.filter((one): one is string => typeof one === 'string').slice(0, 2000) : []);
    t3Changed();
  });
  // Mozel's side store beside T3's threads (main/t3/side.ts, decision 0015): rows keyed by T3's ids, following its shell.
  const t3Side = new T3Side(path.join(userData, 't3-side'));
  t3 = new T3Link({
    heard: (line, before) => {
      t3Side.heard(line, before);
      t3Branch?.heard(line, before);
      // The dashboard's turns: a run T3 names for the first time; a run that ended, for the widgets that follow turns.
      runLedger.heard(line);
      if (before && line.lastRunEnded !== null && line.lastRunEnded !== before.lastRunEnded) turnEndedForDashboard();
    },
    providersChanged: () => planReported(),
    removed: (threadId, title) => {
      t3Side.removed(threadId, title);
      // Deleted for good in T3 (here or in its own clients): its kept sign-ins go with it.
      void wipeSignIns(`${T3_THREAD_PREFIX}${threadId}`);
    },
    projectRemoved: (projectId) => t3Side.projectRemoved(projectId),
    snapshot: (lines) => {
      t3Side.reconcile(lines);
      for (const line of lines) runLedger.heard(line);
    },
    // The user's own T3 Code (its desktop app or its server); a test names a folder of its own.
    home: () => process.env['MOZEL_T3_HOME'] ?? path.join(os.homedir(), '.t3'),
    credentials: new CredentialStore(path.join(userData, 't3-link.json'), { available: () => sealsNow(), seal: (plain) => safeStorage.encryptString(plain).toString('base64'), open: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')) }),
    // Node's own fetch, to 127.0.0.1 only (the link refuses any other address: shared/t3-wire.ts).
    fetch: (url, init) => fetch(url, init),
    socket: (url) => new WebSocket(url),
    // (A test against the user's own T3 names its pairing so that only its sessions are revoked afterwards.)
    label: process.env['MOZEL_T3_LABEL'] ?? 'Mozel',
    version: app.getVersion(),
    stateChanged: () => {
      send('hosts:update', hosts.cards());
      t3Changed();
    },
    listChanged: t3Changed,
    event: (threadId, seq, event) => send('agent:event', { threadId, seq, event }),
    attention: (threadId, title, why) => tellAttention(threadId, title, why),
    ...(process.env['MOZEL_T3_RETRY_MS'] ? { retryMs: Number(process.env['MOZEL_T3_RETRY_MS']) } : {}),
  });
  hosts.add(t3);
  // A second host of the stand-in kind, in a test only (`MOZEL_HOST_STAND_IN`): the sidebar is built for any number of hosts.
  const hostStandIn = process.env['MOZEL_HOST_STAND_IN'] ? standInHost(process.env['MOZEL_HOST_STAND_IN'], () => { send('hosts:update', hosts.cards()); t3Changed(); }) : null;
  if (hostStandIn && hostStandIn.id !== t3.id) hosts.add(hostStandIn);
  // The link to Orca (main/orca/link.ts): the same window, rows and intercept through the registry. Its bots
  // (main/orca/bots.ts) hear Orca's client events and the link's connection through it.
  let orcaBots: OrcaBots | null = null;
  const orca = new OrcaLink({
    // Orca's own data folder on this Mac (its runtime record says whether it runs and where its socket is); a test names its own.
    dataDir: () => process.env['MOZEL_ORCA_DATA'] ?? path.join(app.getPath('appData'), 'orca'),
    credentials: new OrcaCredentialStore(path.join(userData, 'orca-link.json'), { available: () => sealsNow(), seal: (plain) => safeStorage.encryptString(plain).toString('base64'), open: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')) }),
    socket: (url) => new WebSocket(url),
    label: 'Mozel',
    version: app.getVersion(),
    stateChanged: () => {
      send('hosts:update', hosts.cards());
      t3Changed();
    },
    listChanged: () => {
      t3Changed();
      // A bot's chat changed (it works, it asks): its row says so; sent when what the rows read changed.
      if (orcaBots) sendBots(orcaBots.view());
    },
    event: (threadId, seq, event) => send('agent:event', { threadId, seq, event }),
    attention: (threadId, title, why) => tellAttention(threadId, title, why),
    ...(process.env['MOZEL_ORCA_RETRY_MS'] ? { retryMs: Number(process.env['MOZEL_ORCA_RETRY_MS']) } : {}),
    clientEvent: (event) => orcaBots?.notice(event),
    connection: (on) => (on ? orcaBots?.connectedNow() : orcaBots?.lost()),
    usageChanged: (what) => (what === 'plan' ? planReported() : turnEndedForDashboard()),
    // A quick chat on Orca: its project is a folder of Mozel's profile, added to Orca once as "Mozel Quick Chats".
    scratchDir: () => orcaScratchDir,
    // A bot's card answered from Mozel: the bots are read again, and with them what became of the card.
    botsChanged: () => void orcaBots?.refresh(),
  });
  /** The bots' view with their chats' lines, to the window: always when the bots changed, else only when a line did. */
  let botLinesSaid = '';
  function sendBots(view: OrcaBotsView, always = false): void {
    const out = withLines(view, orca);
    const said = JSON.stringify(out.lines ?? []);
    if (!always && said === botLinesSaid) return;
    botLinesSaid = said;
    send('orca-bots:update', out);
  }
  // A stand-in host of a test that names itself Orca stands in for it.
  if (!(hostStandIn && hostStandIn.id === orca.id)) hosts.add(orca);
  orcaBots = new OrcaBots({
    call: (method, params, timeoutMs) => orca.call(method, params, timeoutMs),
    connected: () => orca.state().kind === 'connected',
    changed: (view) => {
      orca.setBotSessions(orcaBots?.sessions() ?? new Set());
      // The cards the bots left in their chats are told again as they stand now.
      orca.setBots(view.bots);
      sendBots(view, true);
      // Which chats the bots hold changed (a Home Chat begun anew, Orca closed the one before): the rows follow.
      t3Changed();
    },
    pageChanged: (botId, kinds) => send('orca-bots:changed', { botId, kinds }),
    worktrees: () => orca.worktreeChoices(),
    projects: () => orca.projectList().filter((project) => project.id !== orca.scratchProject()?.id).map((project) => ({ id: project.id, name: project.title })),
    colours: new BotColours(path.join(userData, 'orca-bot-colours.json')),
  });
  const bots = orcaBots;
  /** Closing a host's thread's row: settled in the host (done with, kept), which takes it out of both lists. */
  const settleT3 = async (itemId: string): Promise<boolean> => {
    const item = state.getItem(itemId);
    const host = item?.kind === 'agent' ? hosts.of(item.threadId) : null;
    if (item?.kind !== 'agent' || !host) return false;
    try {
      await host.settle(item.threadId, true);
    } catch (error) {
      send('toast', { message: error instanceof Error ? error.message : String(error) });
      return false;
    }
    t3Settling.set(item.threadId, Date.now());
    setTimeout(t3Changed, 8_200).unref?.();
    closeItem(itemId);
    send('toast', { message: `“${item.title}” is settled in ${host.name}: its project’s folder keeps it`, undo: { threadId: item.threadId } });
    return true;
  };
  /** The words of what T3 refused, where the user is. */
  const t3Said = (error: unknown): void => send('toast', { message: error instanceof Error ? error.message : String(error) });
  /** T3's Archive thread from a row: archived in T3 (its Archived list keeps it); the row goes here and in T3's list. */
  const archiveT3 = async (itemId: string): Promise<void> => {
    const item = state.getItem(itemId);
    const host = item?.kind === 'agent' ? hosts.of(item.threadId) : null;
    if (item?.kind !== 'agent' || !host) return;
    try {
      await host.archive(item.threadId);
    } catch (error) {
      return t3Said(error);
    }
    t3Settling.set(item.threadId, Date.now());
    setTimeout(t3Changed, 8_200).unref?.();
    closeItem(itemId);
    // Orca's archive is its close: Orca keeps the chat and lists it in its own window, not under Mozel's Archived.
    send('toast', { message: host.id === 'orca' ? `“${item.title}” is closed in Orca, which keeps it: open it again in Orca` : `“${item.title}” is archived in ${host.name}: its project’s folder keeps it under Archived` });
  };
  /** T3's Delete, asked first in Mozel's own question: gone for good from T3, with everything said in it. */
  const deleteT3 = async (itemId: string): Promise<void> => {
    const item = state.getItem(itemId);
    const host = item?.kind === 'agent' ? hosts.of(item.threadId) : null;
    if (item?.kind !== 'agent' || !host) return;
    const yes = await confirmed(destroyQuestion({ icon: 'trash', title: `Delete “${item.title}”?`, detail: `It is removed from ${host.name} for good, with everything said in it, here and in ${host.name}.`, deed: 'Delete' }), { at: 'window' });
    if (!yes) return;
    try {
      await host.remove(item.threadId);
    } catch (error) {
      return t3Said(error);
    }
    // Deleted for good: its kept sign-ins go with it.
    void wipeSignIns(item.threadId);
    t3Settling.set(item.threadId, Date.now());
    setTimeout(t3Changed, 8_200).unref?.();
    closeItem(itemId);
  };
  /** T3's Mark unread: unread in T3 and here; the row calls until it is opened again (as Mozel's own does). */
  const markUnreadT3 = (threadId: string): void => {
    void hosts.of(threadId)
      ?.markUnread(threadId)
      .then(() => send('agent:kept-unread', { threadId }))
      .catch(t3Said);
  };
  /** A settled T3 thread brought back from its project's shelf: unsettled in T3, its row again, in front. */
  const bringBackT3 = async (threadId: string): Promise<string | null> => {
    const host = hosts.of(threadId);
    if (!host) return null;
    t3Settling.delete(threadId);
    await host.settle(threadId, false).catch((error: unknown) => send('toast', { message: error instanceof Error ? error.message : String(error) }));
    // T3's list says so a moment later: the row is made then, and comes to the front.
    for (let tries = 0; tries < 120; tries += 1) {
      syncT3Items();
      const made = state.findAgentItem(threadId);
      if (made) {
        state.activateItem(made.id);
        return made.id;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  };
  /**
   * A host's conversation needs the user, or ended: said in plain words (shared/notify-words.ts), never for one the
   * user is looking at, and never for a helper's thread of Mozel's own AI (a title, a summary).
   */
  const tellAttention = (threadId: string, title: string, why: 'request' | 'failed' | 'done'): void => {
    if (threadWatched(threadId)) return;
    if (hosts.of(threadId)?.line(threadId)?.tags.includes(HELPER_TAG)) return;
    // Only for the right sidebar's own rows: a page's, a board's or a widget's conversation tells nothing.
    if (!onRight(threadId)) return;
    const line = hostSummary(threadId);
    notifier.onThread(threadId, title, attentionWords(why, { ask: line?.ask?.title ?? null, failed: line?.failed ?? null, said: line?.lastSaid ?? null }), why === 'request' ? 'asks' : why === 'failed' ? 'failed' : 'done');
  };
  /** A thread just started in T3 from Mozel: its row is made when T3's list names it, and comes forward if asked. */
  const showT3Thread = async (threadId: string, front: boolean): Promise<void> => {
    for (let tries = 0; tries < 100; tries += 1) {
      syncT3Items();
      const made = state.findAgentItem(threadId);
      if (made) {
        if (front) state.activateItem(made.id);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  t3TaskSoon = async (threadId: string): Promise<Task> => {
    for (let tries = 0; tries < 100; tries += 1) {
      const task = t3Tasks().find((one) => one.threadId === threadId);
      if (task) return task;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('The host has not listed the thread yet');
  };
  launchInT3 = async (input: T3Start): Promise<string> => {
    // The host that knows the folder as a project (an Orca repository, a T3 project), else the first that is on and connected.
    const known = input.cwd ? ((hosts.projectOfRoot(input.cwd) ?? hosts.projectOfRoot((await gitRoot(input.cwd)) ?? input.cwd))?.host ?? null) : null;
    // The host the user chose on the desk's chip, where one was: never another in its place.
    const chosen = input.agent ? hosts.get(input.agent.hostId) : input.host ? hosts.get(input.host) : null;
    if (input.agent && !chosen) throw new Error(`${input.agent.hostId} is not linked yet`);
    if (input.host && !chosen) throw new Error(`${input.host} is not linked yet`);
    // A project of one host's begins in that host: never on another host's agent, which would begin it elsewhere.
    if (input.host && input.agent && input.agent.hostId !== input.host) throw new Error(`This project is ${HOST_INFO[input.host].name}’s: choose one of ${HOST_INFO[input.host].name}’s agents`);
    const link = chosen ?? known ?? hosts.launcher();
    if (!link) throw new Error(NO_HOST_WORDS);
    const why = link.whyNot();
    if (why) throw new Error(why);
    const preset = input.presetId ? settings.presets().find((one) => one.id === input.presetId) : undefined;
    const driver = preset ? driverOf(preset) : null;
    const cwd = input.cwd ?? null;
    const quick = cwd === null || cwd === scratchDir || cwd.startsWith(scratchDir + path.sep);
    // The project as T3 knows it: the folder itself, or the repository it is in.
    const root = quick ? null : (link.projectOfRoot(cwd) ?? link.projectOfRoot((await gitRoot(cwd)) ?? cwd))?.root ?? null;
    if (!quick && root === null) throw new Error(`${link.name} does not know this project: add it in ${link.name} first`);
    const onTop = input.onTop ? link.line(input.onTop) : null;
    // A host that makes no worktree for a chat (Orca) is never asked for one it would quietly not make: its chat would
    // work in the project's own checkout, where another host's agent may be at work, while the user chose a worktree.
    if (!quick && (input.isolation === 'worktree' || onTop) && !link.capabilities().worktree) throw new Error(`${link.name} makes no worktree for a chat: choose “In the project”, or begin it in ${link.name} itself`);
    const workspace = onTop?.branch ? { type: 'worktree' as const, baseRef: onTop.branch } : input.isolation === 'worktree' && !quick ? { type: 'worktree' as const, baseRef: input.from ?? 'HEAD' } : undefined;
    // What a page or a board handed the card goes to T3 as its own context records, named by links after the words
    // (shared/context-clip.ts); every other host reads the blocks in the text. With no words of the user's the thread
    // is named after the first chip, not after a link.
    const clipped = link.id === 't3' ? clipsToT3(input.prompt) : { text: input.prompt, records: [] };
    const given = (input.context as { records?: unknown[] } | undefined)?.records ?? [];
    const context = clipped.records.length > 0 ? { version: 1, records: [...given, ...clipped.records] } : input.context;
    const unnamed = clipped.records.length > 0 && clipsOf(input.prompt).words.trim() === '' ? clipped.records[0]!.label.replace(/ \(\d+\/\d+\)$/, '') : null;
    // Every conversation Mozel begins is told, beside the words, that it runs in Mozel (decision 0018 D1).
    const told = withMozelAbout(link.id, clipped.text, context);
    const threadId = await link.launch({
      ...(root !== null ? { root } : {}),
      text: told.text,
      ...(input.title ? { title: input.title } : unnamed ? { title: unnamed.slice(0, 80) } : {}),
      ...(input.agent ? { instanceId: input.agent.instanceId } : driver === 'claude' ? { instanceId: 'claudeAgent' } : driver === 'codex' ? { instanceId: 'codex' } : {}),
      ...(input.agent?.model ? { model: input.agent.model } : input.start?.model ? { model: input.start.model } : {}),
      ...(input.agent?.effort ? { effort: input.agent.effort } : {}),
      ...(input.start?.access ? { access: input.start.access } : {}),
      ...(input.start?.plan ? { plan: true } : {}),
      ...(workspace ? { workspace } : {}),
      ...(input.images && input.images.length > 0 ? { images: input.images } : {}),
      ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
      ...(told.context ? { context: told.context } : {}),
    });
    void showT3Thread(threadId, input.start?.behind !== true);
    return threadId;
  };
  t3.setEnabled(settings.get().t3);
  orca.setEnabled(settings.get().orca);
  powerMonitor.on('resume', () => hosts.wake());
  app.on('will-quit', () => hosts.shutdown());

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
      // The Window menu lists the windows by their space's name.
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

  // ----- helpers shared by IPC handlers and the menu ---------------------------------

  /**
   * What a new session starts: the login shell, or a command typed into it ('custom', from the Sessions drawer or a
   * script). An agent is never started as a terminal's preset: one the user starts by hand in a shell is known by the
   * program in its foreground (pty.ts `identify`).
   */
  const presetById = (presetId: string): AgentPreset => {
    if (presetId === 'custom') return { id: 'custom', name: 'Custom', kind: 'agent', command: '', args: [] };
    return settings.presets().find((p) => p.id === 'shell')!;
  };

  /**
   * Where a new terminal starts (Settings › Terminal): home by default, the project in front when so set, or a folder
   * chosen there (home when it is gone).
   */
  const terminalCwd = (): string => {
    const startIn = settings.get().terminal.startIn;
    if (startIn === 'project') return state.landingProject()?.root ?? state.getActiveSpace().projectRoot ?? os.homedir();
    if (startIn !== 'home' && path.isAbsolute(startIn) && existsSync(startIn)) return startIn;
    return os.homedir();
  };

  /** A project's folder by its id (a folder with a root), or undefined. */
  const projectFolder = (groupId: string | undefined): TabGroup | undefined =>
    groupId ? state.listSpaces().flatMap((space) => space.groups).find((group) => group.id === groupId && group.root !== null) : undefined;
  /** A terminal or a page the user asked for: lands where the mode is (state.landingProject), at the project's root. */
  const newTerminalHere = (cwd?: string, into?: TabGroup): TerminalItem => {
    const project = into ?? state.landingProject();
    // A project asked for by name ("Terminal here") starts it there; otherwise where Settings says.
    const item = createTerminal('shell', { cwd: cwd ?? into?.root ?? terminalCwd() });
    state.landByMode(item.id, project);
    return item;
  };
  const createTerminal = (
    presetId: string,
    options: { cwd?: string | undefined; title?: string | undefined; command?: string | undefined; env?: Record<string, string>; background?: boolean } = {},
  ): TerminalItem => {
    const preset = presetById(presetId);
    const tmuxName = settings.get().terminal.persistSessions ? `mozel-${randomUUID().slice(0, 8)}` : undefined;
    const session = pty.create({ preset, cwd: options.cwd ?? terminalCwd(), title: options.title, command: options.command, tmuxName, env: options.env });
    return state.createTerminalItem({ sessionId: session.id, title: session.title, presetId: session.presetId, cwd: session.cwd, tmuxName: session.tmux }, options.background ? { background: true } : {});
  };

  /** Shows `newId` in a pane next to `anchorId`: splits a single view, grows a layout, or just activates. */
  const showBeside = (anchorId: string, newId: string): void => {
    const space = state.getActiveSpace();
    if (!space.layout) {
      // A tab that stands in a folder stays there when something is opened beside it: the split the two make
      // takes the folder's place for it (a project's conversation with its terminal is still the project's).
      const folder = state.folderOf(anchorId);
      state.setLayout('columns', [anchorId, newId]);
      const made = folder ? state.getActiveSpace().splits.find((split) => split.itemIds.includes(anchorId) && split.itemIds.includes(newId)) : undefined;
      if (folder && made && state.folderOf(anchorId) !== folder) state.addToGroup(made.id, folder);
      return;
    }
    const pane = space.layout.itemIds.indexOf(anchorId);
    if (pane === -1 || !state.insertPane(pane, newId, 'auto')) state.activateItem(newId);
  };
  const tidyActiveSplit = (): void => {
    const splitId = state.getActiveSpace().layout?.splitId;
    if (!splitId || !state.tidySplit(splitId)) send('toast', { message: 'Nothing to tidy: open a split first' });
  };

  /** The split in front takes the next of the patterns its number of panes has (the menu's key walks them). */
  const arrangeActiveSplitNext = (): void => {
    const split = state.getActiveSpace().splits.find((sp) => sp.id === state.getActiveSpace().layout?.splitId);
    const patterns = split ? arrangePatternsFor(split.itemIds.length) : [];
    if (!split || patterns.length === 0) {
      send('toast', { message: 'Nothing to arrange: open a split first' });
      return;
    }
    const now = arrangedAs(split.root);
    state.arrangeSplit(split.id, patterns[(now ? patterns.indexOf(now) + 1 : 0) % patterns.length]!);
  };

  /** Pane header action: a conversation gets a terminal in its folder. */
  const openCompanion = (itemId: string): string => {
    const item = state.getItem(itemId);
    if (!item) throw new Error('Unknown item');
    let created: string;
    if (item.kind === 'agent') {
      // A conversation gets a terminal in its folder: what the agent works on, at hand, in that agent's nest.
      created = createTerminal('shell', { cwd: item.cwd || undefined }).id;
      state.updateItem<TerminalItem>(created, { of: item.threadId });
      const folder = state.folderOf(itemId);
      if (folder) state.addToGroup(created, folder);
    } else {
      created = createTerminal('shell').id;
    }
    showBeside(itemId, created);
    return created;
  };

  /** The user asked for it explicitly, so no prompt: hand the page to the default browser. */
  const openExternalTab = (itemId: string): void => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'web' || !/^https?:/.test(item.url)) return;
    void shell.openExternal(item.url);
  };

  /**
   * The video of a tab goes into a window of its own, or comes back from it (main/pip.ts: the
   * playing video of any frame of the page, the largest first). Fixed scripts with a user
   * gesture, like a browser's own media control; nothing of the page's is taken but a few numbers.
   */
  const togglePictureInPicture = async (itemId: string): Promise<boolean> => {
    const result = await tabs.togglePip(itemId);
    if (result === 'none') send('toast', { message: 'No video on this page' });
    return result !== 'none';
  };

  /** ⌥⌘] / ⌥⌘[: the active pane moves around the layout. */
  const cyclePane = (delta: number): void => {
    const space = state.getActiveSpace();
    const ids = space.layout?.itemIds ?? [];
    if (ids.length < 2) return;
    const current = Math.max(0, ids.indexOf(space.activeItemId ?? ''));
    const next = ids[(current + delta + ids.length) % ids.length];
    if (next) state.activateItem(next);
  };

  const openSession = (sessionId: string): TerminalItem => {
    const existing = state.findTerminalOf(sessionId);
    if (existing) {
      state.activateItem(existing.id);
      // A pane of a split tab: the keyboard goes to it.
      const paneId = paneOfSession(existing, sessionId);
      const panes = paneId ? withFocus(existing, paneId) : null;
      if (panes) state.updateItem<TerminalItem>(existing.id, { panes });
      return existing;
    }
    const info = pty.get(sessionId);
    if (!info) throw new Error('Unknown terminal session');
    return state.createTerminalItem({ sessionId, title: info.title, presetId: info.presetId, cwd: info.cwd });
  };

  const setTheme = async (theme: ThemeSetting): Promise<void> => {
    await settings.update({ theme });
    nativeTheme.themeSource = theme;
  };

  const uiCommand = (command: UiCommand): void => {
    cur()?.main.focusChrome();
    send('ui:command', { command });
  };
  /** Settings opens at one of its pages, scrolled to a heading when one is named: the menu bar's way to what is set there. */
  const openSettingsAt = (section: SettingsPage, heading?: string): void => {
    cur()?.main.focusChrome();
    send('ui:settings', heading ? { section, heading } : { section });
  };
  /** A view of the space in front's list (shared/lens.ts): "project" asks which project to focus on, in a menu; "all" ends a focus. */
  const showLens = (lens: 'project' | 'all'): void => {
    const space = state.getActiveSpace();
    if (lens === 'all') return state.setLens(space.id, null);
    const projects = space.groups.filter((group) => group.root !== null);
    const focused = space.lens?.kind === 'project' ? space.lens.groupId : null;
    Menu.buildFromTemplate(
      projects.length === 0
        ? [{ label: 'No Project in This Space', enabled: false }]
        : projects.map((group): MenuItemConstructorOptions => ({ label: group.name, type: 'radio', checked: group.id === focused, click: () => state.setLens(space.id, { kind: 'project', groupId: group.id }) })),
    ).popup(inWindow());
  };

  /**
   * ⌘D: the pane in front is split, an empty tab on its right, and the palette opens for it ("this tab"): an address or
   * a search opens in that pane, an open tab or a new one chosen there takes the pane's place. Closed with nothing
   * chosen, the empty pane goes again. At the most panes a split holds, a toast says so and nothing changes.
   */
  let splitAsk: { itemId: string; chosen: boolean } | null = null;
  const splitRight = (): void => {
    const space = state.getActiveSpace();
    const active = state.getActiveItem();
    if (!active) return showPalette('new');
    const ids = space.layout?.itemIds ?? [active.id];
    if (ids.length >= MAX_PANES) {
      send('toast', { message: `A split holds ${MAX_PANES} panes at most` });
      return;
    }
    const at = ids.indexOf(active.id);
    const project = state.landingProject();
    const item = state.createWebItem('', { background: true });
    state.landByMode(item.id, project);
    if (!state.insertPane(at === -1 ? ids.length - 1 : at, item.id, 'right')) {
      closeItem(item.id);
      return;
    }
    splitAsk = { itemId: item.id, chosen: false };
    showPalette('current');
  };
  /** The palette closed: with nothing chosen, the pane ⌘D opened goes again (only while it is still empty). */
  const endSplitAsk = (): void => {
    const asked = splitAsk;
    if (!asked || asked.chosen) return;
    splitAsk = null;
    const item = state.getItem(asked.itemId);
    if (item?.kind === 'web' && item.url === '') closeItem(asked.itemId);
  };
  /**
   * A choice was made for the pane ⌘D opened. An address opened in it; anything else that came to the front (an open tab,
   * a new terminal) takes the pane's place, and the empty tab goes.
   */
  const settleSplitAsk = (asked: { itemId: string }): void => {
    if (splitAsk === asked) splitAsk = null;
    const item = state.getItem(asked.itemId);
    const front = state.getActiveItem();
    if (item?.kind !== 'web' || item.url !== '' || !front || front.id === asked.itemId) return;
    // What came to the front stands outside the split (its split is no longer shown): the split comes back with the empty
    // pane in front, and what was chosen takes that pane.
    const split = state.getActiveSpace().splits.find((one) => one.itemIds.includes(asked.itemId));
    if (split && !split.itemIds.includes(front.id)) {
      state.activateItem(asked.itemId);
      const panes = state.getActiveSpace().layout?.itemIds ?? [];
      const pane = panes.indexOf(asked.itemId);
      if (pane !== -1) state.assignPane(pane, front.id);
    }
    closeItem(asked.itemId);
    // (Closing a tab hands the front to the one it came from: what was chosen stays in front.)
    state.activateItem(front.id);
  };

  const showPalette = (mode: PaletteMode, query?: string): void => {
    if (asker.holding()) {
      paletteWaitsFor(query === undefined ? { mode } : { mode, query });
      return;
    }
    const active = state.getActiveItem();
    // ⌘T opens on the text it was left with in this space, when nothing was run from it and Escape did not put it away.
    const draft = query === undefined && mode === 'new' ? paletteDrafts.get(state.getActiveSpace().id) : undefined;
    const prefill = query ?? draft ?? (mode === 'current' && active?.kind === 'web' ? active.url : '');
    overlay.show(prefill, mode, draft !== undefined);
  };
  /** The palette waits for a question that holds the window in use (the Asker shows it again once it is answered). */
  const paletteWaitsFor = (wait: { mode: PaletteMode; query?: string }): void => {
    const chrome = cur();
    if (chrome) chrome.paletteWaits = wait;
  };

  /** One entry of Recently Closed (the palette's, the menu bar's): a split comes back as a split. */
  const reopenClosedEntry = (id: string): void => {
    if (id.startsWith(CLOSED_SPLIT_PREFIX)) {
      const saved = state.takeClosedSplit(id.slice(CLOSED_SPLIT_PREFIX.length));
      if (saved) openArrangement(saved.root, saved.name);
    } else state.reopenClosedById(id);
  };

  const runPaletteAction = (action: PaletteAction, mode: PaletteMode): void => {
    // The pane ⌘D opened waits for this choice: it is made (so the hide below does not take the pane away).
    const asked = splitAsk;
    if (asked) asked.chosen = true;
    overlay.hide();
    try {
      runChosen(action, mode);
    } finally {
      if (asked) settleSplitAsk(asked);
    }
  };
  const runChosen = (action: PaletteAction, mode: PaletteMode): void => {
    const active = state.getActiveItem();
    const openUrlByMode = (url: string) => {
      if (decideNavigation(url).action !== 'allow') return;
      if (mode === 'current' && active?.kind === 'web') {
        tabs.navigate(active.id, url);
        tabs.focusActive();
      } else {
        const project = state.landingProject();
        const item = openInNewTab(url, false);
        if (item) state.landByMode(item.id, project);
        tabs.focusActive();
      }
    };
    switch (action.kind) {
      case 'url':
        openUrlByMode(action.url);
        break;
      case 'search':
        openUrlByMode(searchUrl(action.query, settings.get().searchTemplate));
        break;
      case 'copy':
        void clipboard.writeText(action.text);
        send('toast', { message: `Copied ${action.text}` });
        break;
      case 'item':
        state.activateItem(action.itemId);
        tabs.focusActive();
        break;
      case 'said':
        // The conversation comes to the front where that was said, with Find on the longest of the words.
        state.activateItem(action.itemId);
        send('find:show', { itemId: action.itemId, text: findWord(action.query), entry: action.entry });
        break;
      case 'settled': {
        // A settled conversation comes back among the tabs first, then the same.
        void bringBack(action.threadId).then((itemId) => {
          if (itemId) send('find:show', { itemId, text: findWord(action.query), entry: action.entry });
        });
        break;
      }
      case 't3-said': {
        // A thread of T3's: its row, or back from settled, then Find on the words.
        const had = state.findAgentItem(action.threadId);
        if (had) {
          state.activateItem(had.id);
          send('find:show', { itemId: had.id, text: findWord(action.query), entry: '' });
          break;
        }
        void bringBackT3(action.threadId).then((itemId) => {
          if (itemId) send('find:show', { itemId, text: findWord(action.query), entry: '' });
        });
        break;
      }
      case 'script':
        runOwnScript(action.itemId, action.scriptId);
        break;
      case 'ask':
        // A new quick chat, begun with the words: its tab on the left, begun at once; said where it failed.
        cur()?.main.focusChrome();
        {
          const chat = newChat(action.words.slice(0, 80));
          void beginChat(chat, action.words).catch((error: unknown) => send('toast', { message: error instanceof Error ? error.message : String(error) }));
        }
        break;
      case 'reopen':
        reopenClosedEntry(action.itemId);
        break;
      case 'split':
        state.activateSplit(action.splitId);
        tabs.focusActive();
        break;
      case 'bookmark':
        openBookmark(action.bookmarkId, false);
        break;
      case 'favorite':
        openFavorite(action.favoriteId, false);
        tabs.focusActive();
        break;
      case 'command':
        switch (action.command) {
          case 'new-terminal':
            newTerminalHere();
            break;
          case 'new-quick-chat':
            uiCommand('new-quick-chat');
            break;
          case 'new-project':
            uiCommand('new-project');
            break;
          case 'new-agent':
            uiCommand('new-agent');
            break;
          case 'new-board':
            void createBoard().catch((err: unknown) => send('toast', { message: `Could not create a board: ${String(err)}` }));
            break;
          case 'new-agent-claude':
            createTerminal('claude');
            break;
          case 'agents':
            uiCommand('toggle-agents');
            break;
          case 'wall':
            uiCommand('toggle-wall');
            break;
          case 'score':
            uiCommand('toggle-score');
            break;
          case 'tasks':
            uiCommand('toggle-tasks');
            break;
          case 'task-review':
            uiCommand('toggle-review');
            break;
          case 'settle':
            if (active?.kind === 'agent') settleItem(active.id);
            else send('toast', { message: 'Only a conversation with an agent can be archived' });
            break;
          case 'reply':
            uiCommand('reply-next');
            break;
          case 'reply-read':
            uiCommand('reply-read');
            break;
          case 'history':
            uiCommand('toggle-history');
            break;
          case 'bookmarks':
            uiCommand('toggle-bookmarks');
            break;
          case 'settings':
            uiCommand('toggle-settings');
            break;
          case 'toggle-sidebar':
            uiCommand('toggle-sidebar');
            break;
          case 'split-right':
            splitRight();
            break;
          case 'lens-project':
            showLens('project');
            break;
          case 'lens-all':
            showLens('all');
            break;
          case 'layout-single':
          case 'layout-columns':
          case 'layout-rows':
          case 'layout-triple':
          case 'layout-grid':
            setLayout(action.command.slice('layout-'.length) as LayoutKind);
            break;
          case 'layout-tidy':
            tidyActiveSplit();
            break;
          case 'reopen-closed':
            state.reopenClosed();
            break;
          case 'tab-close':
            if (active) void askToClose(active.id);
            break;
          case 'tab-pin':
            if (active) state.pinItem(active.id, !active.pinned);
            break;
          case 'tab-mute':
            if (active?.kind === 'web') tabs.setMuted(active.id, !active.muted);
            break;
          case 'tab-duplicate':
            if (active?.kind === 'web') openInNewTab(active.url, true);
            break;
          case 'tab-favorite':
            if (active?.kind === 'web') {
              const favorite = state.findFavoriteByUrl(active.url);
              if (favorite) state.removeFavorite(favorite.id);
              else favoriteTab(active);
            }
            break;
          case 'tab-reload':
            if (active?.kind === 'web') tabs.reload(active.id);
            break;
          case 'tab-copy-url':
            if (active?.kind === 'web') void clipboard.writeText(active.url);
            break;
          case 'tab-copy-markdown':
            if (active?.kind === 'web' && active.url) {
              void clipboard.writeText(markdownLink(itemTitle(active), active.url));
              send('toast', { message: 'Copied as Markdown' });
            }
            break;
          case 'tab-open-external':
            if (active?.kind === 'web') openExternalTab(active.id);
            break;
          case 'tab-reader':
            if (active?.kind === 'web') uiCommand('toggle-reader');
            break;
          case 'tab-chat':
            // Chosen from the palette by a key: the panel's field takes the keyboard, with no motion.
            if (active?.kind === 'web') void openPageChat(active.id, true);
            break;
          case 'tab-mark':
            if (active?.kind === 'web') pageMarks.toggle(active.id, agentTarget(active.id));
            break;
          case 'tab-pip':
            if (active?.kind === 'web') void togglePictureInPicture(active.id);
            break;
          case 'tab-pdf':
            if (active?.kind === 'web') void savePdf(active.id);
            break;
          case 'tab-capture':
            if (active?.kind === 'web') void capturePageToFile(active.id);
            break;
          case 'tab-popout':
            if (active?.kind === 'web') {
              if (tabs.isPoppedOut(active.id)) tabs.popin(active.id);
              else tabs.popout(active.id);
            }
            break;
          case 'tab-fill-password':
            if (active?.kind === 'web') void fillPassword(active.id);
            break;
          case 'tab-bookmark':
            if (active?.kind === 'web' && active.url) {
              bookmarkTab(active);
              send('toast', { message: 'Bookmarked' });
            }
            break;
          case 'tab-save-password':
            if (active) void savePasswordFromPage(active.id);
            else send('toast', { message: 'Open the page with the login form first' });
            break;
          case 'generate-password':
            void secrets.copy(generatePassword()).then(() => send('toast', { message: copiedNote }));
            break;
          case 'new-space':
            state.createSpace();
            break;
          case 'new-space-tab':
            state.createSpace();
            showPalette('new');
            break;
          case 'new-private-space':
            state.createSpace(undefined, true);
            break;
          case 'new-window':
            newWindow();
            break;
          case 'new-private-window':
            newPrivateWindow();
            break;
          case 'space-colour':
            send('ui:space-colour', { spaceId: state.getActiveSpace().id });
            break;
          case 'theme-system':
            void setTheme('system');
            break;
          case 'theme-light':
            void setTheme('light');
            break;
          case 'theme-dark':
            void setTheme('dark');
            break;
          case 'clear-history':
            history.clear();
            break;
        }
        break;
    }
  };

  const closeItem = (itemId: string): void => {
    const item = state.closeItem(itemId);
    if (!item) return;
    if (item.kind === 'web') tabs.destroy(itemId);
    if (item.kind === 'terminal') {
      // Every pane's session: an ended one leaves the list with its tab; one at work stays a session, as the tab's
      // does.
      for (const sessionId of sessionsOf(item)) if (pty.get(sessionId)?.status === 'exited') pty.remove(sessionId);
    }
    // A conversation whose tab is closed and which is no task's (a task takes its own away) is let go with it,
    // and with it its way in through the door and a pointer that marks a page for it.
    if (item.kind === 'agent' && !tasks.ofThread(item.threadId) && !hosts.isHosted(item.threadId)) letConversationGo(item.threadId);
    // A page's own conversation goes with its tab (kept as a quick chat, or let go): main/page-chat.ts, on the change.
  };
  // ----- a terminal tab's own panes ---------------------------------------
  /**
   * A new terminal split off one of a tab's panes (the one with the keyboard when none is named), on its right or below
   * it: a shell of its own in the folder that pane is in now, started at half its size, with the keyboard. The pane's id,
   * or null when nothing was split (not a terminal, the pane is gone, the tab holds as many as it can).
   */
  const splitTerminal = (itemId: string, paneId: string | null, side: PaneSide): string | null => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal') return null;
    const from = paneId ?? focusedPane(item);
    const source = terminalsOf(item).find((pane) => pane.id === from);
    if (!source) return null;
    if (terminalsOf(item).length >= MAX_TERMINAL_PANES) {
      send('toast', { message: `A terminal tab holds ${MAX_TERMINAL_PANES} panes at most` });
      return null;
    }
    const info = source.sessionId ? pty.get(source.sessionId) : undefined;
    const tmuxName = settings.get().terminal.persistSessions ? `mozel-${randomUUID().slice(0, 8)}` : undefined;
    const session = pty.create({ preset: shellPreset, cwd: info?.cwd || source.cwd || undefined, tmuxName, ...(info ? { size: halfSize(info.cols, info.rows, side) } : {}) });
    const panes = withSplit(item, from, { id: randomUUID(), sessionId: session.id, cwd: session.cwd, tmuxName: session.tmux }, side);
    if (!panes) {
      endForGood(session.id);
      return null;
    }
    state.updateItem<TerminalItem>(itemId, { panes });
    return panes.focus;
  };
  /**
   * One more shell in a terminal tab: in the folder of the one with the keyboard (the one shown), at its size (it is
   * shown in the same place), shown and with the keyboard. A tab of one terminal shows its shells one at a time from
   * now on; one that shows them side by side gets it on the right of the one with the keyboard. The pane's id, or null
   * when none was added.
   */
  const addShell = (itemId: string): string | null => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal') return null;
    if (terminalsOf(item).length >= MAX_TERMINAL_PANES) {
      send('toast', { message: `A terminal tab holds ${MAX_TERMINAL_PANES} shells at most` });
      return null;
    }
    const source = terminalsOf(item).find((pane) => pane.id === focusedPane(item));
    const info = source?.sessionId ? pty.get(source.sessionId) : undefined;
    const sideBySide = viewOf(item) === 'split';
    const tmuxName = settings.get().terminal.persistSessions ? `mozel-${randomUUID().slice(0, 8)}` : undefined;
    const session = pty.create({ preset: shellPreset, cwd: info?.cwd || source?.cwd || undefined, tmuxName, ...(info ? { size: sideBySide ? halfSize(info.cols, info.rows, 'right') : { cols: info.cols, rows: info.rows } } : {}) });
    const panes = withShell(item, { id: randomUUID(), sessionId: session.id, cwd: session.cwd, tmuxName: session.tmux });
    if (!panes) {
      endForGood(session.id);
      return null;
    }
    state.updateItem<TerminalItem>(itemId, { panes });
    return panes.focus;
  };
  /** The tab's shells shown one at a time, side by side or stacked. */
  const showShells = (itemId: string, view: 'one' | 'row' | 'column'): void => {
    const item = state.getItem(itemId);
    const panes = item?.kind === 'terminal' ? withView(item, view) : null;
    if (panes) state.updateItem<TerminalItem>(itemId, { panes });
  };
  /**
   * Closes one pane of a split terminal tab: its program ends. One at work (anything but the shell at its prompt) is asked
   * about first. The tab's last pane is the tab: its close is the tab's. A task's own terminal is the task's to put away.
   * Where the tab shows its shells one at a time the words are a shell's.
   */
  const closeTerminalPane = async (itemId: string, paneId: string): Promise<boolean> => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal') return false;
    const pane = terminalsOf(item).find((one) => one.id === paneId);
    if (!pane) return false;
    if (!item.panes) return askToClose(itemId);
    const word = viewOf(item) === 'one' ? 'shell' : 'pane';
    if (paneId === item.id && tasks.ofSession(item.sessionId)) {
      send('toast', { message: `This ${word} is the task’s own: close the tab to put the task away` });
      return false;
    }
    const running = pane.sessionId ? await pty.runningCommand(pane.sessionId) : null;
    if (running !== null) {
      // The program as the system names it (`npm run dev`), cut to a line.
      const line = running.replace(/\s+/g, ' ').trim();
      const yes = await confirmed(destroyQuestion({ icon: 'terminal', title: `Close this ${word}?`, detail: [{ site: line.length > 60 ? `${line.slice(0, 60)}…` : line }, ` is still running in it. Closing the ${word} ends it.`], deed: word === 'shell' ? 'Close Shell' : 'Close Pane' }), { at: 'window' });
      if (!yes) return false;
    }
    // Read again: the tab may have changed while the question was up (another pane closed, the tab itself).
    const now = state.getItem(itemId);
    const patch = now?.kind === 'terminal' ? withoutPane(now, paneId) : null;
    if (!now || !patch) return false;
    state.updateItem<TerminalItem>(itemId, patch);
    if (pane.sessionId) endForGood(pane.sessionId);
    return true;
  };
  /** The terminal in front, and the pane of it a menu acts on: the one with the keyboard. */
  const frontTerminal = (): TerminalItem | null => {
    const active = state.getActiveItem();
    return active?.kind === 'terminal' ? active : null;
  };

  /** A conversation let go for good: what only it used goes with it, then the conversation itself. */
  const letConversationGo = (threadId: string): void => {
    door.revoke(threadId);
    pageMarks.gone(threadId);
    void behind.gone(threadId);
    void secretAsks.gone(threadId);
    takeBackAll(threadId);
    void wipeSignIns(threadId);
    schedules.removeFor(threadId);
    scoreNotes.forget(threadId);
    teamLog.forget(threadId);
    void recordings.forget(threadId);
    for (const [sessionId, lend] of lentTerminals) if (lend.threadId === threadId) lendTerminal(sessionId, null);
    void agents.remove(threadId);
  };

  /**
   * Closes an item because the user asked for it. A web page is asked first whether it may go:
   * one with unsaved changes brings up "Leave this page?", and "Stay" keeps its tab. What the
   * app closes by itself (a tab that moved into a bookmark folder, an archived tab) is not asked.
   */
  const askToClose = async (itemId: string): Promise<boolean> => {
    const item = state.getItem(itemId);
    if (!item) return false;
    if (item.kind === 'web' && !(await tabs.requestClose(itemId))) return false;
    if (item.kind === 'agent' && hosts.isHosted(item.threadId)) {
      // A chat of one of Orca's bots (held under its bot): Mozel's tab of it goes, and the chat stays the bot's in Orca
      // (Orca settles none, and closing its Home Chat there would end the bot's home).
      if (hosts.of(item.threadId)?.holdsElsewhere?.(item.threadId)) {
        closeItem(itemId);
        return true;
      }
      return settleT3(item.id);
    }
    // The tab of a task's agent is the task: closing it puts the task away, which takes the tab with it.
    const task = item.kind === 'terminal' ? tasks.ofSession(item.sessionId) : item.kind === 'agent' ? tasks.ofThread(item.threadId) : undefined;
    if (task) {
      const result = await putAway(task.id);
      if (!result.ok && result.message) send('toast', { message: result.message });
      return result.ok;
    }
    closeItem(itemId);
    return true;
  };
  /**
   * Puts a task away: its agent ends, its tab closes, its worktree and its branch go. Work that
   * is nowhere else (not merged, not pushed as it stands) is asked about first, in the words of
   * what is lost; "Cancel" leaves everything as it is.
   */
  const putAway = async (taskId: string): Promise<{ ok: boolean; message: string }> => {
    const task = tasks.get(taskId);
    if (!task) return { ok: false, message: 'Unknown task' };
    let result = await tasks.archive(taskId, false);
    if (!result.ok && result.reason === 'unmerged') {
      const yes = await confirmed(destroyQuestion({ icon: 'trash', title: `Throw away “${task.title}”?`, detail: `${result.message}. Its worktree and its branch are removed.`, deed: 'Throw Away' }), { at: 'window' });
      if (!yes) return { ok: false, message: '' };
      result = await tasks.archive(taskId, true);
    }
    return result.ok ? { ok: true, message: '' } : { ok: false, message: result.message };
  };
  /**
   * Settles the conversation of a tab: its work is done. The tab leaves the list and its program ends; what
   * was said, its checkpoints, its task and the task's worktree are kept, and it can be brought back from its
   * project's folder. Only a conversation that rests can be settled; one that cannot says why.
   */
  const settleItem = (itemId: string): boolean => {
    const item = state.getItem(itemId);
    // A host's conversation is archived, not settled.
    if (item?.kind === 'agent' && hosts.isHosted(item.threadId)) {
      void archiveT3(itemId);
      return true;
    }
    if (item?.kind !== 'agent' || !tasks.ofThread(item.threadId)) return false;
    try {
      agents.settle(item.threadId);
    } catch (error) {
      send('toast', { message: error instanceof Error ? error.message : String(error) });
      return false;
    }
    // What only its tab could use goes: a pointer that marks a page for it, its way in through the door.
    pageMarks.gone(item.threadId);
    door.revoke(item.threadId);
    closeItem(itemId);
    const task = tasks.ofThread(item.threadId);
    // Said, with a way back for a moment; what follows a settle waits for that moment to pass.
    send('toast', { message: `“${item.title}” is settled: its project’s folder keeps it`, undo: { threadId: item.threadId } });
    if (task) runOnSettle(task);
    return true;
  };
  /**
   * Runs a script of the user's own by itself in a task's worktree, in a terminal behind in the project's folder, and
   * says how it ended. The line ends the shell with the script's success or failure: a script that succeeded takes its
   * terminal with it, one that failed leaves it ended, with what it printed. Never in tmux (it is not the user's shell
   * to come back to). On Windows the shell is PowerShell, whose own words say the same.
   */
  const runOwnBehind = (script: OwnScript, task: Task): Promise<number | null> =>
    new Promise((resolve) => {
      try {
        const line = process.platform === 'win32' ? `${script.command}; if ($?) { exit 0 } else { exit 1 }` : `${script.command} && exit 0 || exit 1`;
        const session = pty.create({ preset: presetById('custom'), cwd: task.folder, title: `${script.name} · ${task.title}`, command: line });
        const tab = state.createTerminalItem({ sessionId: session.id, title: session.title, presetId: session.presetId, cwd: session.cwd, tmuxName: session.tmux }, { background: true });
        state.addToGroup(tab.id, state.projectGroup(task.root, path.basename(task.root)).id);
        ownRuns.set(session.id, (exitCode) => {
          if (exitCode === 0) queueMicrotask(() => state.getItem(tab.id) && closeItem(tab.id));
          resolve(exitCode);
        });
      } catch (error) {
        console.warn('[scripts] a script of the user’s own could not be started:', error);
        resolve(null);
      }
    });
  /** The scripts of the user's own for a project that also run by themselves at `when`. */
  const ownScriptsAt = (root: string, when: 'worktree' | 'settle'): OwnScript[] => settings.get().ownScripts.filter((script) => script.also === when && script.root === root);
  /** How long the toast after a settle offers to undo it (the window's own `UNDO_MS` is the same). */
  const UNDO_MS = 6000;
  /**
   * A task settled: the user's scripts for its project that run then run in its worktree, one after the other. A task
   * in the project's own folder is skipped: what such a script does (cleaning build output) is for the task's copy only.
   */
  const runOnSettle = (task: Task): void => {
    if (task.branch === null || task.folder === task.root) return;
    const scripts = ownScriptsAt(task.root, 'settle');
    if (scripts.length === 0) return;
    void (async () => {
      // The toast that said so offers a way back for UNDO_MS: a conversation brought back meanwhile runs nothing.
      await new Promise((resolve) => setTimeout(resolve, UNDO_MS));
      if (task.threadId === null || !agents.thread(task.threadId)?.settled) return;
      for (const script of scripts) {
        if ((await runOwnBehind(script, task)) !== 0) send('toast', { message: `“${script.name}” did not succeed for “${task.title}”: its terminal stays in the project` });
      }
    })();
  };
  /** How long the agent of a new worktree waits for the scripts that set it up: past that it starts, and the script runs on. */
  const SET_UP_WAIT_MS = 10 * 60_000;
  /**
   * A task's worktree was made: the user's scripts for its project that run then (installing what it needs, for one) run
   * in it one after the other, and its agent waits for them. One that fails or keeps running is said in words, the
   * scripts after it are not run, and the agent starts all the same: it can see what is missing as well as the user can.
   */
  const setUpWorktree = async (task: Task): Promise<string | null> => {
    for (const script of ownScriptsAt(task.root, 'worktree')) {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), SET_UP_WAIT_MS);
      });
      const ended = await Promise.race([runOwnBehind(script, task), late]);
      clearTimeout(timer);
      if (ended === 'late') return `“${script.name}” was still running after ten minutes; the agent was started, and the script runs on in its terminal.`;
      if (ended !== 0) {
        if (tasks.get(task.id)?.archivedAt === null) send('toast', { message: `“${script.name}” did not succeed in the worktree of “${task.title}”: its terminal stays in the project` });
        return `“${script.name}” did not succeed in the worktree; its terminal stays in the project.`;
      }
    }
    return null;
  };
  /**
   * A project's settled conversations, the one settled last first: in one host's section, that host's alone; else
   * (`undefined`) every host's and Mozel's own. Never a helper ask of Mozel's (its plumbing).
   */
  const settledOf = (root: string, section?: ProjectSection): Array<{ threadId: string; taskId: string; title: string; at: number }> =>
    [
      ...(section === undefined || section === null
        ? tasks.list().flatMap((task) => {
            const thread = task.threadId ? agents.thread(task.threadId) : undefined;
            return task.root === root && thread && thread.settled !== null ? [{ threadId: thread.id, taskId: task.id, title: thread.title, at: thread.settled }] : [];
          })
        : []),
      // T3's settled threads of the project: brought back, they are unsettled in T3 (and stand in both lists again).
      ...hosts
        .all()
        .filter((host) => section === undefined || host.id === section)
        .flatMap((host) => host.threads())
        .flatMap((line) => (line.root === root && line.settled !== null && !isHelperThread(line, line.title) ? [{ threadId: line.threadId, taskId: line.threadId, title: line.title, at: line.settled }] : [])),
    ].sort((a, b) => b.at - a.at);
  /** Brings a settled conversation back: a tab again, in front, in its project's folder (the one named, or the open space's). */
  const bringBack = async (threadId: string, groupId?: string): Promise<string | null> => {
    if (hosts.isHosted(threadId)) return bringBackT3(threadId);
    const thread = agents.thread(threadId);
    const task = tasks.ofThread(threadId);
    if (!thread || thread.settled === null || !task) return null;
    // Its worktree was let go while it was settled: made again from its branch before the conversation can work there.
    if (task.cleared) {
      const made = await tasks.restoreWorktree(task.id);
      if (!made.ok) {
        send('toast', { message: `It stays settled: its worktree could not be made again (${made.message})` });
        return null;
      }
    }
    agents.unsettle(threadId);
    const made = state.findAgentItem(threadId) ?? state.createAgentItem({ threadId, title: thread.title, presetId: thread.presetId, cwd: thread.cwd }, { background: false });
    const folder = groupId !== undefined && state.getActiveSpace().groups.some((group) => group.id === groupId) ? groupId : state.projectGroup(task.root, path.basename(task.root)).id;
    state.addToGroup(made.id, folder);
    tasks.adoptThread(task.id, made.id, threadId);
    state.activateItem(made.id);
    // A quick chat that is a favorite comes back to its tile, wherever it was brought back from.
    keepQuickAtTile(threadId);
    return made.id;
  };
  /** What stands on a project's shelf, as a menu: each comes back by a press; under "Put Away" each goes for good, as a task does. */
  const settledMenu = (root: string, groupId?: string, section?: ProjectSection): MenuItemConstructorOptions[] => {
    const settled = settledOf(root, section);
    const name = (entry: { title: string; at: number }): string => `${entry.title.length > 48 ? `${entry.title.slice(0, 48)}…` : entry.title}  ·  ${agoWords(entry.at)}`;
    return [
      ...settled.map((entry) => ({ label: name(entry), click: () => void bringBack(entry.threadId, groupId) })),
      { type: 'separator' as const },
      { label: 'Put Away', submenu: settled.map((entry) => ({ label: name(entry), click: () => (hosts.isHosted(entry.threadId) ? void hosts.of(entry.threadId)?.archive(entry.threadId).catch((error: unknown) => send('toast', { message: error instanceof Error ? error.message : String(error) })) : void putAway(entry.taskId).then((result) => (!result.ok && result.message ? send('toast', { message: result.message }) : undefined))) })) },
    ];
  };
  /**
   * T3's Archived list of the project, as a submenu of the folder (where the shelf stands): each comes back by a press
   * (T3's Unarchive), as a row again, or onto the shelf if it was settled when it was archived.
   */
  const archivedMenu = (root: string, groupId?: string, section?: ProjectSection): MenuItemConstructorOptions[] => {
    // In one host's section, that host's archive alone; never a helper ask of Mozel's.
    const archived = hosts
      .all()
      .filter((host) => section === undefined || host.id === section)
      .flatMap((host) => host.archivedOf(root).filter((entry) => !isHelperThread(host.line(entry.threadId), entry.title)).map((entry) => ({ ...entry, host })));
    if (archived.length === 0) return [];
    const name = (entry: { title: string; at: number }): string => `${entry.title.length > 48 ? `${entry.title.slice(0, 48)}…` : entry.title}  ·  ${agoWords(entry.at)}`;
    return [
      {
        label: 'Archived',
        submenu: archived.map((entry) => ({ label: name(entry), click: () => void unarchiveThread(entry.threadId, groupId) })),
      },
    ];
  };
  /**
   * A host's archived conversation brought back (T3's Unarchive): its row again, in front, or onto its project's shelf if
   * it was settled when it was archived.
   */
  const unarchiveThread = async (threadId: string, groupId?: string): Promise<void> => {
    const host = hosts.of(threadId);
    if (!host) return;
    const title = host.line(threadId)?.title ?? 'The conversation';
    try {
      await host.unarchive(threadId);
    } catch (error) {
      return t3Said(error);
    }
    t3Settling.delete(threadId);
    await showT3Thread(threadId, true);
    if (!state.findAgentItem(threadId)) {
      if (groupId) void bringBack(threadId, groupId);
      else send('toast', { message: `“${title}” is back from ${host.name}’s archive: its project’s shelf holds it` });
    }
  };
  /** A host's archived conversation removed for good, after the same question a row's Delete… asks. */
  const deleteArchivedThread = async (threadId: string): Promise<void> => {
    const host = hosts.of(threadId);
    if (!host) return;
    const title = host.line(threadId)?.title ?? 'this conversation';
    const yes = await confirmed(destroyQuestion({ icon: 'trash', title: `Delete “${title}”?`, detail: `It is removed from ${host.name} for good, with everything said in it, here and in ${host.name}.`, deed: 'Delete' }), { at: 'window' });
    if (!yes) return;
    const removed = await host.remove(threadId).then(
      () => true,
      (error: unknown) => {
        t3Said(error);
        return false;
      },
    );
    if (removed) void wipeSignIns(threadId);
    sendArchiveArea();
  };

  // ----- a project archived -----------------------------------------------------------------------------------------
  // The one action on a project's head. Archived, a project leaves the right sidebar's list for its Archived at the
  // bottom; nothing is closed, settled, moved or deleted. A project T3 knows is archived in T3 (`project.update`,
  // "Threads and files are kept"), so its own clients agree; any other is archived in Mozel's own mark.
  /**
   * The host that archives this project itself (T3), with its project there; null when Mozel keeps the mark. Only the
   * host of the section the project was archived in: a folder that is a project of T3 and of Orca, archived under Orca,
   * is never archived in T3.
   */
  const archivingHostOf = (root: string, section: ProjectSection): { host: AgentHost; projectId: string } | null => {
    const host = section !== null ? hosts.get(section) : null;
    if (!host?.archiveProject || !host.on || host.state().kind !== 'connected') return null;
    const project = host.projectOfRoot(root) ?? host.archivedProjects?.().find((one) => one.root === root) ?? null;
    return project ? { host, projectId: project.id } : null;
  };
  const nameOfProject = (root: string): string =>
    state.listSpaces().flatMap((space) => space.groups).find((group) => group.root === root)?.name ?? hosts.all().flatMap((host) => [...host.projectList(), ...(host.archivedProjects?.() ?? [])]).find((project) => project.root === root)?.title.trim().slice(0, 80) ?? path.basename(root);
  /**
   * The project a conversation belongs to (its root folder): as its host lists it, else the project's folder its row
   * stands in, else the project of its folder; null for none. A quick chat's is the quick chats' root.
   */
  const projectRootOfThread = (threadId: string): string | null => {
    const host = hosts.of(threadId);
    const tab = state.findAgentItem(threadId);
    const folder = tab ? state.folderOf(tab.id) : null;
    const cwd = (agents.thread(threadId) ?? hostThread(threadId))?.cwd ?? '';
    return trayRootOf({
      hostProject: host?.threads().find((one) => one.threadId === threadId)?.project?.root ?? null,
      rowFolder: (folder ? state.listSpaces().flatMap((space) => space.groups).find((one) => one.id === folder)?.root : null) ?? null,
      cwdProject: cwd ? (host?.projectOfRoot(cwd)?.root ?? null) : null,
    });
  };
  /**
   * What a project's agent made, opened as a tab (Open in Mozel, a page of its folder): always into that project's tray
   * on the left, in the space the tab stands in. A conversation of no project leaves it a loose tab.
   */
  const intoTray = (tabId: string, threadId: string): void => {
    const root = projectRootOfThread(threadId);
    if (root !== null) intoTrayOf(tabId, root);
  };
  /** Into a project's tray, in the space the tab stands in; what the project keeps holds there at once. */
  const intoTrayOf = (tabId: string, root: string): void => {
    const spaceId = state.spaceOfItem(tabId)?.id;
    if (!spaceId) return;
    state.addToGroup(tabId, state.trayFor(root, nameOfProject(root), spaceId).id);
    keepTrays(root);
  };
  /**
   * What a project's trays keep (its newest days or its newest pages): the pages past that go to History › Archived,
   * never deleted (a page's file stays where it is, and History brings the tab back); boards, terminals and splits
   * stay. Run when a page lands in a tray, when the keep changes, and with the sweep (a new day). `root`: one project's
   * trays only. Says how many went; returns it.
   */
  const keepTrays = (root?: string): number => {
    const kept = settings.get().trayKeep;
    if (kept.length === 0) return 0;
    const now = Date.now();
    let moved = 0;
    const names = new Set<string>();
    for (const space of state.listSpaces()) {
      if (space.private) continue;
      for (const group of [...space.groups]) {
        if (group.tray === undefined || (root !== undefined && group.tray !== root)) continue;
        const keep = trayKeepOf(kept, group.tray);
        if (!keep) continue;
        const gone = state.archivePages(trayOverflow(state.trayPages(group.id), keep, now), now).length;
        if (gone > 0) names.add(group.name);
        moved += gone;
      }
    }
    if (moved > 0) send('toast', { message: `${moved} older page${moved === 1 ? '' : 's'} of ${[...names].map((name) => `“${name}”`).join(', ')} went to History › Archived` });
    return moved;
  };
  /** Archived in one section of the right sidebar: that host's own archive (T3), else Mozel's mark for that section. */
  const archiveProject = async (root: string, section: ProjectSection): Promise<void> => {
    const name = nameOfProject(root);
    const by = archivingHostOf(root, section);
    if (by) {
      try {
        await by.host.archiveProject!(by.projectId, true);
      } catch (error) {
        return t3Said(error);
      }
    } else state.archiveProject(root, name, Date.now(), section);
    sendArchiveArea();
    send('toast', { message: `“${name}” is archived: nothing was closed or deleted. Archived, at the bottom of the projects, brings it back`, undo: { unarchive: root, hostId: section } });
  };
  /** Back in one section's list; `all`: an older mark without a section, which holds in every section. */
  const unarchiveProject = async (root: string, section: ProjectSection, all = false): Promise<void> => {
    const by = all ? null : archivingHostOf(root, section);
    if (by && by.host.archivedProjects?.().some((one) => one.root === root)) {
      try {
        await by.host.archiveProject!(by.projectId, false);
      } catch (error) {
        return t3Said(error);
      }
    }
    const name = nameOfProject(root);
    state.unarchiveProject(root, all ? undefined : section);
    if (!all) archiveUnhide(root, section);
    // A project whose folder was taken out (dissolved, closed, or never given one) gets its folder again: in the space
    // that holds it, else the one in front.
    if (!state.hasProjectFolder(root)) state.sharedProjectGroup(root, name);
    sendArchiveArea();
    t3Changed();
  };
  /**
   * The archived projects of a host the user removed from Mozel's Archived only: kept in the profile; the host keeps
   * the project and its conversations. Kept by section: `<host>|<root>` (`sectionKey`); a bare root (an older entry
   * without a section) holds in every section.
   */
  const archiveHiddenFile = path.join(userData, 'archive-hidden.json');
  let archiveHidden = new Set<string>();
  try {
    const kept = JSON.parse(readFileSync(archiveHiddenFile, 'utf8')) as unknown;
    if (Array.isArray(kept)) archiveHidden = new Set(kept.filter((one): one is string => typeof one === 'string' && (one.startsWith('/') || parseSectionKey(one, HOST_IDS) !== null)).slice(0, 2000));
  } catch {
    /* none yet */
  }
  const isArchiveHidden = (root: string, section: ProjectSection): boolean => archiveHidden.has(root) || archiveHidden.has(sectionKey(root, section));
  /** A project brought back in a section is no longer kept out of that section's Archived. */
  const archiveUnhide = (root: string, section: ProjectSection): void => {
    if (archiveHidden.delete(sectionKey(root, section))) void writeJsonFileAtomic(archiveHiddenFile, [...archiveHidden]).catch(() => undefined);
  };
  /** Whether a host other than this section's still lists the project, unarchived and not taken out of Mozel. */
  const shownElsewhere = (root: string, section: ProjectSection): boolean =>
    hosts.all().some((host) => host.id !== section && host.on && host.state().kind === 'connected' && host.projectList().some((project) => project.root === root && !project.archived) && !state.isProjectArchived(root, host.id) && !isArchiveHidden(root, host.id));
  /**
   * An archived project deleted from the right sidebar's Archived. A host's project only leaves Mozel's Archived (the
   * host keeps it with its conversations); one Mozel alone keeps is forgotten. Its folder on disk is never touched.
   * Asked first, in Mozel's own window.
   */
  const deleteArchivedProject = async (root: string, section: ProjectSection, all = false): Promise<void> => {
    const name = nameOfProject(root);
    const by = all ? null : archivingHostOf(root, section);
    // A host's project leaves Mozel's Archived only: the host keeps it with its conversations.
    const detail = by
      ? `It leaves Mozel’s Archived. ${by.host.name} keeps it with its conversations; its folder (${root}) is not touched.`
      : `Mozel forgets it. Its folder (${root}) and its files are not touched.`;
    const yes = await confirmed(destroyQuestion({ icon: 'trash', title: by ? `Remove “${name}” from Mozel?` : `Delete “${name}”?`, detail, deed: by ? 'Remove' : 'Delete' }), { at: 'window' });
    if (!yes) return;
    // Out of this section alone: another section that still lists the project keeps it, and its folders stay. Then
    // Mozel's own mark stays too (hidden from the Archived), so that the project does not come back into this section.
    const elsewhere = !all && shownElsewhere(root, section);
    if (by || elsewhere) {
      archiveHidden.add(sectionKey(root, section));
      void writeJsonFileAtomic(archiveHiddenFile, [...archiveHidden]).catch(() => undefined);
    }
    if (!elsewhere) {
      state.unarchiveProject(root, all ? undefined : section);
      for (const space of state.listSpaces()) for (const group of space.groups.filter((one) => one.root === root)) state.ungroup(group.id);
    }
    sendArchiveArea();
    t3Changed();
    send('toast', { message: by ? `“${name}” is out of Mozel’s Archived; ${by.host.name} keeps it` : `“${name}” is deleted; its folder on disk is as it was` });
  };
  /**
   * The host-less folders retired by the tidy: not shown on the left, nothing deleted. Read at every start, so that
   * removing the file brings them back.
   */
  const retiredFile = path.join(userData, 'retired-folders.json');
  const retiredFolders: Array<{ root: string; name: string; at: number; why: string }> = (() => {
    try {
      const raw = JSON.parse(readFileSync(retiredFile, 'utf8')) as { folders?: unknown };
      return Array.isArray(raw.folders) ? raw.folders.filter((one): one is { root: string; name: string; at: number; why: string } => typeof one === 'object' && one !== null && typeof (one as { root?: unknown }).root === 'string').slice(0, 2000) : [];
    } catch {
      return [];
    }
  })();
  /** What the right sidebar's Archived holds: Mozel's marks, the hosts' archived projects, the folders taken out, the hosts' archived conversations. */
  const archiveArea = (): ArchiveArea => {
    const projects: ArchiveArea['projects'] = [];
    const seen = new Set<string>();
    const live = hosts.all().filter((host) => host.on && host.state().kind === 'connected');
    // One row per project and section: the same folder archived under T3 and under Orca is two rows, each its host's.
    const roots = new Set<string>();
    for (const one of state.listArchivedProjects()) {
      const section = (one.hostId ?? null) as ProjectSection;
      const all = one.hostId === undefined;
      const key = all ? `*|${one.root}` : sectionKey(one.root, section);
      roots.add(one.root);
      if ((all ? archiveHidden.has(one.root) : isArchiveHidden(one.root, section)) || seen.has(key)) continue;
      seen.add(key);
      projects.push({ root: one.root, name: one.name, hostId: section, at: one.archivedAt, away: false, ...(all ? { all: true } : {}) });
    }
    for (const host of live)
      for (const project of host.archivedProjects?.() ?? []) {
        roots.add(project.root);
        if (seen.has(sectionKey(project.root, host.id)) || isArchiveHidden(project.root, host.id)) continue;
        seen.add(sectionKey(project.root, host.id));
        projects.push({ root: project.root, name: project.title.trim().slice(0, 80) || path.basename(project.root), hostId: host.id, at: project.updatedAt, away: false });
      }
    // A host's project that was given its folder once and has none now: it was dissolved or closed before.
    if (t3Placed)
      for (const host of live) {
        const scratch = host.scratchProject();
        for (const project of host.projectList()) {
          if (project.id === scratch?.id || seen.has(sectionKey(project.root, host.id)) || isArchiveHidden(project.root, host.id) || !t3Placed.has(placedKey(host, project.id)) || state.hasProjectFolder(project.root)) continue;
          seen.add(sectionKey(project.root, host.id));
          roots.add(project.root);
          projects.push({ root: project.root, name: project.title.trim().slice(0, 80) || path.basename(project.root), hostId: host.id, at: project.updatedAt, away: true });
        }
      }
    projects.sort((a, b) => b.at - a.at);
    for (const space of state.listSpaces()) for (const group of space.groups) if (group.root !== null) roots.add(group.root);
    for (const host of live) for (const project of host.projectList()) roots.add(project.root);
    // Mozel's own helper asks (`mozelAi.ask`: a title, a summary, a widget) are Mozel's plumbing, archived when done:
    // never listed as the user's conversations.
    const threads = live
      .flatMap((host) => [...roots].flatMap((root) => host.archivedOf(root).filter((entry) => !isHelperThread(host.line(entry.threadId), entry.title)).map((entry) => ({ threadId: entry.threadId, title: entry.title, root, at: entry.at, hostId: host.id }))))
      .sort((a, b) => b.at - a.at)
      .slice(0, 300);
    return { projects, threads, retired: retiredFolders.map((one) => one.root) };
  };
  let archiveSaid = '';
  /** The Archived area again, to every window, when it changed. */
  const sendArchiveArea = (): void => {
    const area = archiveArea();
    const said = JSON.stringify(area);
    if (said === archiveSaid) return;
    archiveSaid = said;
    send('archive:area', area);
  };
  let archiveAreaTimer: NodeJS.Timeout | null = null;
  // A folder made or taken out, a host's list changed: told at most four times a second.
  archiveAreaSoon = () => {
    if (archiveAreaTimer) return;
    archiveAreaTimer = setTimeout(() => {
      archiveAreaTimer = null;
      sendArchiveArea();
    }, 250);
  };
  state.on('change', () => archiveAreaSoon());

  /** Several at once (the others, a split, a folder): each page answers for itself, one after the other. */
  const askToCloseAll = async (itemIds: readonly string[]): Promise<void> => {
    for (const itemId of itemIds) await askToClose(itemId);
  };

  /**
   * A conversation named by its address (a bookmark, a favorite, the address field): its tab comes to the front, or it
   * is brought back from the archive or its project's shelf. Null when it is gone.
   */
  const openConversation = async (threadId: string, background: boolean): Promise<string | null> => {
    const tab = state.findAgentItem(threadId);
    if (tab) {
      if (!background) state.activateItem(tab.id);
      keepQuickAtTile(threadId);
      return tab.id;
    }
    const thread = agents.thread(threadId);
    if (!thread || thread.settled === null) return null;
    return bringBack(threadId);
  };
  /**
   * A quick chat that is a favorite is shown at its tile, as a page's tab is: out of the quick chats' folder and into
   * the tile. A project's conversation stays in its folder; its tile leads there.
   */
  const keepQuickAtTile = (threadId: string): void => {
    const tab = state.findAgentItem(threadId);
    const task = tasks.ofThread(threadId);
    const favorite = state.findFavoriteByUrl(conversationAddress(threadId));
    if (!tab || !task || !favorite || !tasks.isQuick(task) || (tab.favoriteId ?? null) === favorite.id) return;
    if (state.folderOf(tab.id) !== null) state.removeFromGroup(tab.id);
    if (!state.keepItem(tab.id, { favoriteId: favorite.id })) state.addToGroup(tab.id, state.projectGroup(task.root, path.basename(task.root)).id);
  };
  /** A quick chat's tile is gone: its tab goes back among the quick chats. */
  const backAmongQuick = (itemId: string | undefined): void => {
    const tab = itemId ? state.getItem(itemId) : undefined;
    const task = tab?.kind === 'agent' ? tasks.ofThread(tab.threadId) : undefined;
    if (!tab || !task || !tasks.isQuick(task) || state.folderOf(tab.id) !== null) return;
    state.addToGroup(tab.id, state.projectGroup(task.root, path.basename(task.root)).id);
  };
  const openUrl = (input: string, itemId: string | undefined, background: boolean): string => {
    const active = state.getActiveItem();
    // A conversation's own address opens the conversation, wherever it is kept.
    const named = conversationOfAddress(input);
    if (named) {
      void openConversation(named, background).then((opened) => {
        if (opened === null) send('toast', { message: 'That conversation is no longer here' });
      });
      return itemId ?? active?.id ?? '';
    }
    const url = resolveAddressInput(input, settings.get().searchTemplate);
    if (url === '') return itemId ?? active?.id ?? '';
    const decision = decideNavigation(url);
    if (decision.action === 'external') {
      // Typed or pasted by the user: the answer is theirs, not a site's. Nothing is kept from a private space.
      const from = itemId ?? active?.id;
      void broker.requestExternal(url, itemId ?? null, TYPED_ORIGIN, { private: from ? state.isPrivateItem(from) : state.getActiveSpace().private });
      return itemId ?? active?.id ?? '';
    }
    if (decision.action === 'deny') throw new Error(`Blocked: ${decision.reason}`);
    const target = itemId ? state.getItem(itemId) : undefined;
    const item = target?.kind === 'web' ? target : state.createWebItem('', { background });
    tabs.navigate(item.id, url);
    if (!background) tabs.focusActive();
    return item.id;
  };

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


  const permissionsFor = (origin: string) => broker.decisionsFor(origin);

  // ----- what a space keeps ------------------------------------
  const spaceName = (spaceId: string): string => state.getSpace(spaceId)?.name ?? 'the space';
  /** Menu entries for the spaces something can be sent to. */
  const spaceTargets = (except: string | null, move: (spaceId: string) => void): MenuItemConstructorOptions[] =>
    state
      .listSpaces()
      .filter((s) => s.id !== except)
      .map((s) => ({ label: s.name, click: () => move(s.id) }));
  const favoriteToSpace = (id: string, spaceId: string | null): void => {
    if (state.setFavoriteSpace(id, spaceId)) send('toast', { message: spaceId === null ? 'Favorite shows in every space' : `Favorite moved to ${spaceName(spaceId)}` });
  };
  const bookmarkToSpace = (id: string, spaceId: string): void => {
    if (state.moveBookmarkToSpace(id, spaceId)) send('toast', { message: `Bookmark moved to ${spaceName(spaceId)}` });
  };
  const folderToSpace = (folder: string, spaceId: string): void => {
    const moved = state.moveFolderToSpace(folder, spaceId);
    if (moved > 0) send('toast', { message: `Folder moved to ${spaceName(spaceId)} · ${moved} ${moved === 1 ? 'bookmark' : 'bookmarks'}` });
  };
  /** A space goes: its tabs close, and what it kept moves to the space beside it. `evenLast`: the last one too (a new one takes its place). */
  const removeSpace = (spaceId: string, evenLast = false): void => {
    const space = state.getSpace(spaceId);
    const wasPrivate = space?.private === true;
    const removedWebIds = space?.itemIds.filter((itemId) => state.getItem(itemId)?.kind === 'web') ?? [];
    const removed = state.removeSpace(spaceId, evenLast);
    for (const itemId of removed) if (removedWebIds.includes(itemId)) tabs.destroy(itemId);
    // A private space leaves nothing: what its session still holds in memory (cookies, storage,
    // cache, logins) is dropped now, not when the app quits.
    if (wasPrivate && !state.getSpace(spaceId) && privateSessions.has(spaceId)) {
      privateSessions.delete(spaceId);
      const ses = privateSession(spaceId);
      void Promise.allSettled([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache(), ses.clearHostResolverCache(), ses.closeAllConnections()]);
    }
  };

  const showFavoriteMenu = (favoriteId: string): void => {
    const favorite = state.getFavorite(favoriteId);
    if (!favorite) return;
    const everywhere = favorite.spaceId === null;
    const targets = spaceTargets(everywhere ? state.getActiveSpace().id : favorite.spaceId, (spaceId) => favoriteToSpace(favoriteId, spaceId));
    // A split or a folder: is it open here, bound to this tile?
    const live = favorite.split ? state.liveSplitOf(favoriteId) : favorite.folder ? state.liveGroupOf(favoriteId) : undefined;
    const kind = favorite.split ? 'Split' : 'Folder';
    // A page: its tab, when it is open (it is shown at the tile, so the tile is where it is closed).
    const tab = favorite.url ? state.liveItemOf({ favoriteId }) : undefined;
    Menu.buildFromTemplate([
      ...(favorite.url
        ? [
            // A quick chat kept here is archived from its tile, so that the tile can bring it back.
            ...(tab ? [tab.kind === 'agent' ? { label: 'Archive', click: () => void settleItem(tab.id) } : { label: 'Close Tab', click: () => closeItem(tab.id) }] : [{ label: 'Open in Background', click: () => openFavorite(favoriteId, true) }]),
            { label: 'Copy Address', click: () => void clipboard.writeText(favorite.url) },
            { label: 'Copy as Markdown Link', click: () => void clipboard.writeText(markdownLink(favorite.title, favorite.url)) },
          ]
        : [
            { label: live ? `Show ${kind}` : `Open ${kind}`, click: () => openFavorite(favoriteId, false) },
            // What the tile keeps is the arrangement of the day it was saved; this takes today's.
            {
              label: `Update from the Open ${kind}`,
              enabled: live !== undefined,
              click: () => {
                if (state.refreshFavorite(favoriteId)) send('toast', { message: 'Favorite updated' });
              },
            },
          ]),
      { type: 'separator' as const },
      // A favorite is its space's own, or one of the few that are kept in every space.
      { label: 'Show in Every Space', type: 'checkbox', checked: everywhere, click: () => favoriteToSpace(favoriteId, everywhere ? state.getActiveSpace().id : null) },
      { label: 'Move to Space', enabled: targets.length > 0, submenu: targets },
      { type: 'separator' },
      { label: 'Add to Bookmarks', enabled: Boolean(favorite.url), click: () => state.addBookmark(favorite.url, favorite.title, favorite.favicon) },
      { label: 'Remove from Favorites', click: () => state.removeFavorite(favoriteId) },
    ]).popup(inWindow());
  };

  // ----- the right sidebar's tiles and pinned rows (shared/pinboard.ts) ----------------------------------------------
  /** The host that knows a project's folder: the first that is on and lists it. */
  const hostOfRoot = (root: string): AgentHostId | null => hosts.all().find((host) => host.on && host.projectList().some((project) => project.root === root))?.id ?? null;
  /** A project's folder, in a space that is not private (or is the one in front). */
  const groupOfRoot = (root: string) => {
    const here = state.getActiveSpace().id;
    return state.listSpaces().filter((space) => !space.private || space.id === here).flatMap((space) => space.groups).find((group) => group.root === root);
  };
  /** Why an entry cannot be opened now, or null. */
  const pinboardAwayOf = (entry: PinboardEntry): string | null => pinboardAway(entry, hosts.cards(), entry.ref.kind === 'conversation' ? state.findAgentItem(entry.ref.threadId) !== undefined : groupOfRoot(entry.ref.root) !== undefined);
  /** What a project's folder is on the right's pinboard, as menu items: its tile and (`pins`) its pin. */
  const pinboardItems = (what: { groupId: string }, pins: boolean, section?: AgentHostId): MenuItemConstructorOptions[] => {
    const thing = state.pinboardThing(what);
    if (!thing) return [];
    // Its host: the section whose head was pressed, else the first that knows its folder.
    if (thing.ref.kind !== 'conversation' && thing.root) thing.hostId = section ?? hostOfRoot(thing.root);
    const had = findOnPinboard(state.listPinboard(), thing.ref);
    return [
      had?.place === 'favorite' ? { label: 'Remove from Favorites', click: () => void state.removePinboardEntry(had.id) } : { label: 'Add to Favorites', click: () => void state.pinThing(thing, 'favorite') },
      ...(pins ? [had?.place === 'pinned' ? { label: 'Unpin', click: () => void state.removePinboardEntry(had.id) } : { label: 'Pin', click: () => void state.pinThing(thing, 'pinned') }] : []),
    ];
  };
  /** A tab of the right sidebar's shown in the space in front, as a row's press shows it (`project:show`). */
  const showOnStage = (itemId: string): void => {
    tabs.setDragging(false);
    if (!state.showHere(itemId)) return;
    windows.ofItem(itemId)?.main.send('ui:command', { command: 'show-stage' });
    tabs.focusActive();
  };
  /**
   * A tile or a pinned row pressed: a conversation is shown in the space in front (a settled one brought back first); a
   * project shows its own screen (its Overview), a page that page, its folder made again where none stands.
   */
  const openPinboardEntry = async (id: string): Promise<void> => {
    const entry = state.pinboardEntry(id);
    if (!entry) return;
    if (entry.ref.kind === 'conversation') {
      const threadId = entry.ref.threadId;
      const tab = state.findAgentItem(threadId);
      if (tab) return showOnStage(tab.id);
      const away = pinboardAwayOf(entry);
      const settled = hosts.isHosted(threadId) ? (hosts.of(threadId)?.line(threadId)?.settled ?? null) !== null : (agents.thread(threadId)?.settled ?? null) !== null;
      if (away !== null && !settled) throw new Error(away.startsWith('Not open') ? 'That conversation is no longer here' : away);
      const made = await bringBack(threadId);
      if (made) return showOnStage(made);
      throw new Error('That conversation is no longer here');
    }
    const root = entry.ref.root;
    const group = groupOfRoot(root) ?? state.sharedProjectGroup(root, entry.title || path.basename(root))?.group;
    if (!group) return;
    const page = state.openProjectPage(group.id, entry.ref.kind === 'page' ? entry.ref.page : 'home', null, state.getActiveSpace().id);
    if (page) showOnStage(page.id);
  };
  /** A tile's or a pinned row's own menu. */
  const showPinboardMenu = (id: string): void => {
    const entry = state.pinboardEntry(id);
    if (!entry) return;
    const away = pinboardAwayOf(entry);
    const open = (): void => void openPinboardEntry(id).catch((err: unknown) => send('toast', { message: err instanceof Error ? err.message : String(err) }));
    const other: PinboardPlace = entry.place === 'favorite' ? 'pinned' : 'favorite';
    const template: MenuItemConstructorOptions[] = [];
    if (away) template.push({ label: away, enabled: false }, { type: 'separator' });
    template.push({ label: entry.ref.kind === 'conversation' ? 'Open' : `Open ${PROJECT_PAGE_TITLE[entry.ref.kind === 'page' ? entry.ref.page : 'home']}`, click: open });
    // A project's conversations, each to be opened from its tile (its folder is not in the list while it is here).
    const ref = entry.ref;
    if (ref.kind === 'project') {
      const here = state.getActiveSpace().id;
      const talks = state.listSpaces().flatMap((space) => space.groups.filter((one) => one.root === ref.root && (!space.private || space.id === here)).flatMap((one) => state.groupItemIds(one.id)));
      const conversations = talks.map((itemId) => state.getItem(itemId)).filter((item): item is AgentItem => item?.kind === 'agent');
      if (conversations.length > 0) template.push({ label: 'Conversations', submenu: conversations.map((item): MenuItemConstructorOptions => ({ label: item.title, click: () => showOnStage(item.id) })) });
    }
    template.push(
      { type: 'separator' },
      // Only a project is a tile.
      ...(entry.ref.kind === 'project' ? [{ label: other === 'pinned' ? 'Pin Instead' : 'Add to Favorites', click: () => state.movePinboardEntry(id, other, pinboardIn(state.listPinboard(), other).length) }] : []),
      { label: entry.place === 'favorite' ? 'Remove from Favorites' : 'Unpin', click: () => void state.removePinboardEntry(id) },
    );
    Menu.buildFromTemplate(template).popup(inWindow());
  };

  const showItemMenu = (itemId: string, order?: OrderMenu): void => {
    const item = state.getItem(itemId);
    if (!item) return;
    const spaces = state.listSpaces();
    const currentSpace = state.spaceOfItem(itemId);
    const template: MenuItemConstructorOptions[] = [
      // A row of the right sidebar's places that keep an order by hand: Move Up and Move Down first.
      ...(order ? [...orderItems(order), { type: 'separator' as const }] : []),
      { label: item.pinned ? 'Unpin' : 'Pin', click: () => state.pinItem(itemId, !item.pinned) },
    ];
    // A conversation is kept as a page is, by its address in Bookmarks; on the right it is pinned (Pin, above), never a
    // tile: the right's tiles are projects. A tile on the left it already has stays until it is removed.
    if (item.kind === 'agent') {
      const address = conversationAddress(item.threadId);
      const favorite = state.findFavoriteByUrl(address);
      template.push({ label: 'Bookmark This Conversation', click: () => void state.addBookmark(address, item.title, null) });
      if (favorite)
        template.push({
          label: 'Remove from Favorites',
          click: () => {
            state.removeFavorite(favorite.id);
            backAmongQuick(itemId);
          },
        });
    }
    if (item.kind === 'web' && item.url) {
      const favorite = state.findFavoriteByUrl(item.url);
      template.push({ label: 'Bookmark This Page', click: () => void bookmarkTab(item) });
      template.push({
        label: favorite ? 'Remove from Favorites' : 'Add to Favorites',
        click: () => void (favorite ? state.removeFavorite(favorite.id) : favoriteTab(item)),
      });
    }
    if (item.kind === 'web') {
      template.push(
        { label: 'Duplicate', click: () => openInNewTab(item.url, true) },
        { label: 'Copy Address', click: () => void clipboard.writeText(item.url) },
        { label: 'Copy as Markdown Link', click: () => void clipboard.writeText(markdownLink(itemTitle(item), item.url)) },
        { label: 'Open in Default Browser', click: () => openExternalTab(itemId) },
        tabs.isPoppedOut(itemId) ? { label: 'Bring Back to This Window', click: () => tabs.popin(itemId) } : { label: 'Open in Its Own Window', click: () => tabs.popout(itemId) },
      );
    }
    // Layouts and folders are made by dragging (onto a tab, a pane edge, a folder); only spaces,
    // whose pills can scroll out of reach, keep a menu entry.
    if (item.kind === 'terminal') {
      // The tab of a task's agent leads to what the task changed, and to what can be done with it.
      const ofTask = tasks.ofSession(item.sessionId);
      if (ofTask) template.push({ label: 'Show Task', click: () => send('task:show', { taskId: ofTask.id }) });
      // A task on top of this one (a stack): the card, with its branch to begin from.
      if (ofTask?.branch && ofTask.isolation === 'worktree')
        template.push({ label: 'New Task on Top', click: () => send('task:draft', { prompt: '', folder: ofTask.root, presetId: null, model: null, hidden: false, repo: null, repoFound: true, onTop: { id: ofTask.id, title: ofTask.title } }) });
      template.push({ label: 'Kill Session', click: () => pty.kill(item.sessionId) });
    }
    if (item.kind === 'agent' && hosts.isHosted(item.threadId)) {
      // A thread of a host's: what the host's own row menu offers, where Mozel's row menu puts the same idea; each is
      // the host's command, so its other clients show it at once. Pin / Unpin above is the same for every row (a host's
      // thread's becomes its pin / unpin, `t3PinsFollow`).
      const link = hosts.of(item.threadId);
      const line = link?.line(item.threadId) ?? null;
      const summary = hostSummary(item.threadId);
      const threadId = item.threadId;
      if (line && link) {
        // Only what the host offers (its capabilities): Orca has no snooze, no auto-settle and no unread mark of its
        // own, and its chat is closed, not archived.
        const can = link.capabilities();
        if (can.markUnread && summary && !summary.unseen && line.lastRunEnded !== null && summary.status !== 'working') template.push({ label: 'Mark as Unread', click: () => markUnreadT3(threadId) });
        template.push({ label: 'Open a Terminal Here, Beside', click: () => openCompanion(itemId) });
        // Put to sleep in T3, with T3's own presets (its settings') or a time of the user's; woken in T3.
        const sleeping = line.snoozedUntil !== null && line.snoozedUntil > Date.now();
        if (can.snooze && sleeping) template.push({ label: 'Wake', click: () => void link.snooze(threadId, null).catch(t3Said) });
        else if (can.snooze)
          template.push({
            label: 'Snooze',
            submenu: [
              ...link.snoozeTimes().map((time) => ({ label: `${time.label}  ·  ${time.when}`, click: () => void link.snooze(threadId, time.until).catch(t3Said) })),
              { type: 'separator' as const },
              {
                label: 'Custom…',
                click: () => {
                  state.activateItem(itemId);
                  send('ui:snooze-custom', { itemId });
                },
              },
            ],
          });
        // T3's "Auto-settle behavior": whether T3 settles it by itself as its settings say.
        if (can.autoSettle)
          template.push({
            label: 'Auto-settle',
            submenu: [
              { label: 'Follow Settings', type: 'radio', checked: line.autoSettle, click: () => void link.autoSettle(threadId, true).catch(t3Said) },
              { label: 'Never', type: 'radio', checked: !line.autoSettle, click: () => void link.autoSettle(threadId, false).catch(t3Said) },
            ],
          });
        template.push({
          label: 'Copy',
          submenu: [
            { label: 'Path', click: () => void clipboard.writeText(line.worktreePath ?? link.projectList().find((project) => project.id === line.projectId)?.root ?? '') },
            ...(line.branch ? [{ label: 'Branch', click: () => void clipboard.writeText(line.branch ?? '') }] : []),
            { label: link.id === 'orca' ? 'Chat ID' : 'Thread ID', click: () => void clipboard.writeText(line.id) },
          ],
        });
        // Kept in the host's Archived list; gone for good (asked first). Orca's archive is its close (the chat leaves
        // Orca's list and is kept), named as its own menu names it.
        template.push({ label: link.id === 'orca' ? 'Close in Orca' : 'Archive', click: () => void archiveT3(itemId) });
        template.push({ label: 'Delete…', click: () => void deleteT3(itemId) });
      }
    } else if (item.kind === 'agent') {
      const ofTask = tasks.ofThread(item.threadId);
      if (ofTask) template.push({ label: 'Show Task', click: () => send('task:show', { taskId: ofTask.id }) });
      // Read, but to come back to: its row calls again until it is opened.
      const thread = agents.thread(item.threadId);
      if (thread && !thread.unseen && thread.turns.length > 0 && thread.status !== 'working' && thread.status !== 'starting')
        template.push({
          label: 'Mark as Unread',
          click: () => {
            agents.unsee(item.threadId);
            send('agent:kept-unread', { threadId: item.threadId });
          },
        });
      // Words of the user's to sort it by: written in its row, filtered by in the sidebar.
      if (ofTask) template.push({ label: ofTask.labels?.length ? 'Labels…' : 'Add Labels…', click: () => send('ui:labels', { itemId }) });
      template.push({ label: 'Open a Terminal Here, Beside', click: () => openCompanion(itemId) });
      // Put to sleep: its mark does not call and nothing is said of it until the time has come.
      const sleeping = agents.thread(item.threadId)?.snooze ?? null;
      if (sleeping !== null && sleeping > Date.now()) template.push({ label: 'Wake', click: () => agents.snooze(item.threadId, null) });
      else template.push({ label: 'Snooze', submenu: snoozeTimes(Date.now()).map((time) => ({ label: time.name, click: () => agents.snooze(item.threadId, time.until) })) });
      // A task on top of this one (a stack): the card, with its branch to begin from.
      if (ofTask?.branch && ofTask.isolation === 'worktree')
        template.push({ label: 'New Task on Top', click: () => send('task:draft', { prompt: '', folder: ofTask.root, presetId: null, model: null, hidden: false, repo: null, repoFound: true, onTop: { id: ofTask.id, title: ofTask.title } }) });
      // Kept for good: its standing words for every session, a fresh session when its context fills.
      const resident = agents.thread(item.threadId)?.resident ?? null;
      template.push({ label: resident ? 'No Longer a Resident' : 'Keep as a Resident', click: () => agents.setResident(item.threadId, resident ? null : '') });
      // Done with: the tab leaves the list, the conversation and its task's work are kept on the project's shelf; a quick
      // chat, which has no project, goes as a page goes, to History › Archived.
      if (ofTask && !resident) template.push({ label: 'Archive', click: () => settleItem(itemId) });
    }
    if (spaces.length > 1) {
      template.push({
        label: 'Move to Space',
        submenu: spaces
          .filter((s) => s.id !== currentSpace?.id)
          .map((s) => ({
            label: s.name,
            click: () => byHand([itemId], () => state.moveItemToSpace(itemId, s.id)),
          })),
      });
    }
    // A pane of a split, pressed in its cell of the split's row: the way out of the split without a drag.
    const ofSplit = currentSpace?.splits.find((split) => split.itemIds.includes(itemId));
    if (ofSplit) template.push({ type: 'separator' }, { label: 'Remove from Split', click: () => state.removeFromSplit(itemId) });
    template.push(
      { type: 'separator' },
      { label: 'Close', click: () => void askToClose(itemId) },
      {
        label: 'Close Others',
        // The other rows of the place this tab stands in: its folder, or the tabs in no folder. What stands apart
        // stays: a pinned tab, a tab shown at a favorite or a bookmark (it is no row), and work: a conversation or a
        // task's terminal (closing one would put its task away).
        click: () => {
          const place = state.folderOf(itemId);
          const work = (other: ReturnType<typeof state.getItem>): boolean => other?.kind === 'agent' || (other?.kind === 'terminal' && tasks.ofSession(other.sessionId) !== undefined);
          void askToCloseAll(
            (currentSpace?.itemIds ?? []).filter((otherId) => {
              const other = state.getItem(otherId);
              return otherId !== itemId && !other?.pinned && !atHome(other) && !work(other) && state.folderOf(otherId) === place;
            }),
          );
        },
      },
    );
    Menu.buildFromTemplate(template).popup(inWindow());
  };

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
    return windows.within(chrome.key, run);
  });
  let applyMenu = (): void => undefined;

  router.handle('state:get', () => state.snapshot());
  router.handle('app:info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node,
    homeDir: app.getPath('home'),
    notesDir: notesDir(),
    dev: isDev,
    packaged: app.isPackaged,
    uncleanExit: crash.uncleanExit,
    storeBase,
    scratch: scratchDir,
    stableFeed,
  }));
  router.handle('settings:get', () => settings.get());
  // How the chrome was left. Saved for the next start; nobody else needs to hear of it.
  router.handle('shell:set', async (patch) => {
    await settings.setShell(patch);
  });
  // The window's own buttons stand over the sidebar's top row: while the sidebar is away they go too, and they come
  // back with it, when it is pinned or peeks, as Arc has them. Windows and Linux keep their caption buttons.
  router.handle('window:buttons', ({ visible }, { sender }) => {
    fromChromePage(sender);
    const chrome = windows.ofContents(sender);
    if (process.platform === 'darwin' && chrome && !chrome.win.isDestroyed()) chrome.win.setWindowButtonVisibility(visible);
  });
  router.handle('shell:pointer', (_request, { sender }) => {
    fromChromePage(sender);
    const chrome = windows.ofContents(sender);
    if (!chrome || chrome.win.isDestroyed()) return null;
    const content = chrome.win.getContentBounds();
    const display = screen.getDisplayMatching(content).bounds;
    const at = screen.getCursorScreenPoint();
    return { x: at.x - content.x, y: at.y - content.y, width: content.width, height: content.height, screenEdge: { left: content.x <= display.x, right: content.x + content.width >= display.x + display.width } };
  });
  router.handle('settings:set', async (patch) => {
    const before = settings.get();
    const next = await settings.update(patch);
    nativeTheme.themeSource = next.theme;
    if (next.uiScale !== before.uiScale) for (const chrome of windows.all()) chrome.main.setUiScale(next.uiScale);
    blocker.setEnabled(next.blockTrackers);
    if (next.darkSites !== before.darkSites) tabs.refreshDark();
    if (next.summonShortcut !== before.summonShortcut || next.floatShortcut !== before.floatShortcut || next.windowShotShortcut !== before.windowShotShortcut) applySummon(next.summonShortcut, next.floatShortcut, next.windowShotShortcut);
    if (JSON.stringify(next.shortcuts) !== JSON.stringify(before.shortcuts) || JSON.stringify(next.scriptKeys) !== JSON.stringify(before.scriptKeys)) applyMenu();
    if (JSON.stringify(next.updates) !== JSON.stringify(before.updates)) updater.configure(next.updates);
    if (next.door !== before.door || next.t3Browser !== before.t3Browser) await syncDoor();
    if (next.t3 !== before.t3) {
      hosts.get('t3')?.setEnabled(next.t3);
      send('hosts:update', hosts.cards());
    }
    if (next.orca !== before.orca) {
      hosts.get('orca')?.setEnabled(next.orca);
      send('hosts:update', hosts.cards());
    }
    if (JSON.stringify(next.notifications) !== JSON.stringify(before.notifications) || next.agentsAwake !== before.agentsAwake) keeperConfig();
    // The switch holds at once for the hosts' conversations too, not at their next change of state.
    if (next.agentsAwake !== before.agentsAwake) keepAwake(agents.working().length > 0 || hosts.working());
    if (JSON.stringify(next.ownScripts) !== JSON.stringify(before.ownScripts)) previewsChanged();
    // A new rule for settled tasks' worktrees holds at once, not at the next look.
    if (next.clearSettledAfterDays !== before.clearSettledAfterDays) void sweepClear();
    send('settings:changed', next);
    announceScheme();
    return next;
  });

  // The Shortcuts page waits for a key: the menu bar does not answer to it meanwhile. Off again
  // by itself when the window loses the keyboard or the page starts anew.
  const setRecording = (on: boolean, chrome = cur()): void => {
    if (chrome && !chrome.win.isDestroyed() && !chrome.win.webContents.isDestroyed()) chrome.win.webContents.setIgnoreMenuShortcuts(on);
  };
  router.handle('shortcuts:recording', ({ on }, { sender }) => {
    fromChromePage(sender);
    setRecording(on);
  });

  router.handle('space:create', ({ name, private: isPrivate }) => ({ spaceId: state.createSpace(name, isPrivate ?? false).id }));
  router.handle('privacy:clear', async ({ cookies, cache, storage }) => {
    const storages: Array<'cookies' | 'localstorage' | 'indexdb' | 'serviceworkers' | 'cachestorage' | 'filesystem'> = [];
    if (cookies) storages.push('cookies');
    if (storage) storages.push('localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'filesystem');
    if (storages.length > 0) await webSes.clearStorageData({ storages });
    if (cache) await webSes.clearCache();
    send('toast', { message: 'Browsing data cleared' });
  });
  router.handle('privacy:permissions', () => broker.listDecisions());
  router.handle('privacy:reset-scheme', ({ scheme, origin }) => broker.resetScheme(scheme, origin));
  router.handle('favorites:import', async () => {
    const found = await findBookmarkFiles();
    const result = await openDialog({
      title: 'Import favorites',
      message: found.length ? `Found: ${found.map((f) => f.browser).join(', ')}. Choose a browser's “Bookmarks” file.` : 'Choose a Chrome-family “Bookmarks” file',
      ...(found[0] ? { defaultPath: found[0].file } : {}),
      properties: ['openFile', 'showHiddenFiles'],
    });
    const file = result.filePaths[0];
    if (result.canceled || !file) return null;
    // A browser's own profile is read as its card reads it (Arc's "Bookmarks" file is not what Arc shows: its sidebar
    // is).
    const profile = chromiumProfiles().find((one) => path.join(one.dir, 'Bookmarks') === file);
    const browser = profile?.browser ?? (path.basename(file) === 'StorableSidebar.json' ? 'Arc' : path.basename(path.dirname(path.dirname(file))));
    const done = profile ? await importBrowserBookmarks(profile, importPlace) : await importChromeBookmarks(file, browser, importPlace);
    return { ...done, browser };
  });
  /**
   * What an import of another browser's bookmarks places into (main/browser-import.ts): the state's own methods; a
   * space made for Arc's spaces stays out of sight, and a page's icon Mozel saw already is taken (no request for it).
   */
  const importPlace: ImportPlace = {
    activeSpaceId: () => state.getActiveSpace().id,
    spaces: () => state.listSpaces().map((space) => ({ id: space.id, name: space.name, private: space.private })),
    addSpace: (name) => state.addSpace(name).id,
    bookmarks: (spaceId) => state.listBookmarks(spaceId),
    addBookmark: (url, title, favicon, folder, spaceId) => void state.addBookmark(url, title, favicon, folder, undefined, spaceId),
    favorites: () => state.allFavorites(),
    addFavorite: (url, title, favicon, spaceId) => void state.addFavorite(url, title, favicon, spaceId),
    knownIcon: (url) => siteIcons.of(url),
  };
  // The first-run sheet: asked by the first window once it has drawn; it reads only what it found itself.
  const firstRun = new FirstRun({ dir: userData, packaged: app.isPackaged, env: process.env });
  router.handle('setup:begin', () => firstRun.begin());
  router.handle('setup:end', ({ started }) => firstRun.end(started));
  router.handle('setup:look', () => firstRun.look());
  router.handle('setup:import', async ({ browser, what }) => {
    if (what === 'bookmarks') {
      const profile = firstRun.profileOf(browser);
      if (!profile || !(await firstRun.fileOf(browser, 'bookmarks'))) throw new Error(`${browser}’s bookmarks were not found on this Mac`);
      return importBrowserBookmarks(profile, importPlace);
    }
    const file = await firstRun.fileOf(browser, what);
    if (!file) throw new Error(`${browser}’s ${what} were not found on this Mac`);
    return { imported: history.importEntries(await readChromeHistory(file)), folders: 0, favorites: 0, spaces: [], into: null, icons: 0 };
  });
  // Settings' import: the browsers found here, as the first-run sheet finds them, and the extensions of one of them.
  // Only the chrome page asks (what other browsers hold is read for it alone).
  router.handle('import:browsers', (_payload, { sender }) => {
    fromChromePage(sender);
    return firstRun.browsers();
  });
  router.handle('import:extensions', async ({ browser }, { sender }) => {
    fromChromePage(sender);
    const profile = firstRun.profileOf(browser);
    if (!profile) throw new Error(`${browser} was not found on this Mac`);
    return { browser, extensions: await listBrowserExtensions(profile.dir) };
  });
  router.handle('term:paste-paths', ({ sessionId, paths }) => pty.write(sessionId, paths));
  router.handle('blocker:status', () => blocker.status());
  router.handle('item:popout', ({ itemId }) => tabs.popout(itemId));
  router.handle('item:popin', ({ itemId }) => tabs.popin(itemId));
  router.handle('pw:list', () => ({ available: passwords.available(), entries: passwords.list() }));
  router.handle('pw:for-tab', async ({ itemId }) => (await passwords.forPage(pageUrlOf(itemId))).map((match) => match.entry));
  router.handle('pw:fill', async ({ itemId, id }) => ({ ok: await fillPassword(itemId, id) }));
  router.handle('pw:save', ({ host, username, password, insecure }) => passwords.save(host, username, password, insecure === true));
  router.handle('pw:remove', ({ id }) => passwords.remove(id));
  router.handle('pw:edit', ({ id, host, username, account }) => passwords.edit(id, { host, username, account }));
  router.handle('pw:import-csv', async () => {
    if (!passwords.probe()) throw new Error('Encryption is not available (Keychain access was denied)');
    const result = await openDialog({ title: 'Import passwords from a CSV export', properties: ['openFile'], filters: [{ name: 'CSV', extensions: ['csv'] }] });
    const file = result.filePaths[0];
    if (result.canceled || !file) return null;
    const rows = parsePasswordCsv(await readFile(file, 'utf8'));
    let imported = 0;
    let skipped = 0;
    for (const row of rows) {
      let page: URL;
      try {
        page = new URL(row.url.includes('://') ? row.url : `https://${row.url}`);
      } catch {
        skipped += 1;
        continue;
      }
      // Logins of web pages only (an export also lists apps: android://…).
      if (!page.hostname || (page.protocol !== 'https:' && page.protocol !== 'http:')) {
        skipped += 1;
        continue;
      }
      await passwords.save(page.hostname, row.username, row.password, page.protocol === 'http:' && !isLoopback(page.hostname));
      imported += 1;
    }
    send('toast', { message: `Imported ${imported} password${imported === 1 ? '' : 's'}${skipped ? ` (${skipped} skipped)` : ''}` });
    // The export is the passwords in clear text: where it is, said, and a way to put it in the Trash. Mozel kept no copy of it.
    void asker
      .ask(
        {
          kind: 'guard',
          raised: 'you',
          icon: 'trash',
          title: ['The CSV file still holds every password in clear text'],
          detail: ['It is at ', { site: file }, '. Mozel read it and kept no copy.'],
          note: 'Move it to the Trash, then empty the Trash.',
          remember: null,
          actions: [
            { id: 'keep', label: 'Keep It', role: 'out' },
            { id: 'show', label: 'Show in Finder', role: 'other' },
            { id: 'trash', label: 'Move to Trash', role: 'go' },
          ],
          start: 'go',
        },
        { at: 'window' },
      )
      .then(async (answer) => {
        if (answer?.action === 'show') shell.showItemInFolder(file);
        else if (answer?.action === 'trash') {
          await shell.trashItem(file);
          send('toast', { message: 'Moved the CSV to the Trash: empty the Trash to be rid of it' });
        }
      })
      .catch((err: unknown) => send('toast', { message: err instanceof Error ? err.message : 'The file was not moved' }));
    return { imported, skipped };
  });
  router.handle('history:import', async () => {
    const found = await findHistoryFiles();
    const result = await openDialog({
      title: 'Import history',
      message: found.length ? `Found: ${found.map((f) => f.browser).join(', ')}. Choose a browser's “History” file.` : 'Choose a Chrome-family “History” file',
      ...(found[0] ? { defaultPath: found[0].file } : {}),
      properties: ['openFile', 'showHiddenFiles'],
    });
    const file = result.filePaths[0];
    if (result.canceled || !file) return null;
    const visits = await readChromeHistory(file);
    const imported = history.importEntries(visits);
    const browser = found.find((f) => f.file === file)?.browser ?? path.basename(path.dirname(path.dirname(file)));
    return { imported, browser };
  });
  router.handle('pw:copy', async ({ id, what, anchor }) => {
    const entry = passwords.list().find((e) => e.id === id);
    if (!entry) throw new Error('Unknown entry');
    if (what === 'username') {
      // A name is no secret: it is shown in the list, and copying it opens nothing.
      await clipboard.writeText(entry.username);
      send('toast', { message: 'Username copied' });
      return;
    }
    // The system's sheet reads "Mozel is trying to <this>."
    copyAbout = anchor ? { at: 'element', token: anchor } : { at: 'window' };
    if (!(await unlock.request(`copy the password for ${entry.username || '(no username)'} at ${entry.host}`))) {
      send('toast', { message: 'Not copied' });
      return;
    }
    const credential = passwords.reveal(id);
    if (!credential) throw new Error('Unknown entry');
    await secrets.copy(credential.password);
    send('toast', { message: copiedNote });
  });
  router.handle('pw:generate', () => ({ password: generatePassword() }));
  router.handle('pw:menu', ({ itemId, x, y }) => showPasswordMenu(itemId, x, y));
  router.handle('pw:never', () => ({ hosts: passwords.neverList() }));
  router.handle('pw:never-remove', ({ host }) => passwords.setNever(host, false));
  router.handle('card:list', () => ({ available: cards.available(), cards: cards.list() }));
  router.handle('card:save', ({ number, name, expMonth, expYear, nickname }) => cards.save({ number, name, expMonth, expYear, ...(nickname !== undefined ? { nickname } : {}) }));
  router.handle('card:remove', ({ id }) => cards.remove(id));
  router.handle('card:reveal', async ({ id, anchor }) => {
    const card = cards.list().find((c) => c.id === id);
    if (!card) throw new Error('Unknown card');
    copyAbout = anchor ? { at: 'element', token: anchor } : { at: 'window' };
    if (!(await unlock.request(`show the number of the ${card.brand} card ending in ${card.last4}`, { title: 'Show the card number?', deed: 'Show' }))) {
      send('toast', { message: 'Not shown' });
      return null;
    }
    const opened = cards.reveal(id);
    return opened ? { number: opened.number } : null;
  });
  // A fill view's own: only such a view may say these (each window has one; its calls run as that window's).
  const fromFillView = (sender: WebContents): FillView => {
    const view = windows.ofContents(sender)?.parts?.fillView;
    if (!view || sender.id !== view.webContentsId) throw new Error('Rejected: not the fill view');
    return view;
  };
  router.handle('fill:ready', (_request, { sender }) => {
    fromFillView(sender).markReady();
  });
  router.handle('fill:pick', ({ id, index }, { sender }) => {
    fromFillView(sender);
    autofill?.picked(id, index);
  });
  router.handle('fill:close', ({ id }, { sender }) => {
    fromFillView(sender);
    autofill?.closed(id);
  });
  router.handle('fill:manage', ({ id }, { sender }) => {
    fromFillView(sender);
    if (!autofill?.current(id)) return;
    autofill.hideList();
    openSettingsAt('Passwords');
  });
  router.handle('group:create', ({ itemId, name }) => {
    const group = state.createGroup(itemId, name);
    if (!group) throw new Error('Unknown item');
    return { groupId: group.id };
  });
  router.handle('group:create-empty', ({ name }) => ({ groupId: state.createEmptyGroup(name).id }));

  // ----- splits as first-class entries ----------------------------------------------
  /** The patterns as the menus name them (the sidebar draws them instead). */
  const ARRANGE_NAMES: Record<ArrangePattern, string> = { columns: 'Columns', rows: 'Rows', grid: 'Grid', 'main-left': 'Main Pane on the Left', 'main-top': 'Main Pane on Top' };
  const closeSplit = async (splitId: string): Promise<void> => {
    const split = state.getSplit(splitId);
    if (!split) return;
    state.recordClosedSplit(splitId);
    // Its tile keeps the arrangement as it was when it was closed.
    if (split.favoriteId) state.refreshFavorite(split.favoriteId, state.listSpaces().find((s) => s.splits.some((sp) => sp.id === splitId))?.id);
    await askToCloseAll([...split.itemIds]);
  };
  const splitPoppedOut = (split: Split): boolean => split.itemIds.some((id) => tabs.isPoppedOut(id));
  router.handle('split:rename', ({ splitId, name }) => state.renameSplit(splitId, name));
  router.handle('split:toggle', ({ splitId }) => state.toggleSplit(splitId));
  router.handle('split:activate', ({ splitId }) => {
    state.activateSplit(splitId);
  });
  router.handle('split:add', ({ splitId, itemId }) => {
    state.addToSplit(splitId, itemId);
  });
  router.handle('split:remove-item', ({ itemId }) => {
    state.removeFromSplit(itemId);
  });
  router.handle('split:move', ({ splitId, toIndex }) => state.moveSplit(splitId, toIndex));
  router.handle('split:dissolve', ({ splitId }) => state.dissolveSplit(splitId));
  router.handle('split:tidy', ({ splitId }) => {
    if (!state.tidySplit(splitId)) throw new Error('Nothing to tidy');
  });
  router.handle('split:arrange', ({ splitId, pattern }) => {
    if (!state.arrangeSplit(splitId, pattern)) throw new Error('Nothing to arrange');
  });
  router.handle('split:close', ({ splitId }) => closeSplit(splitId));
  router.handle('split:pin', ({ splitId, pinned }) => state.pinSplit(splitId, pinned));
  router.handle('split:cycle', ({ delta }) => {
    state.cycleSplit(delta === '1' ? 1 : -1);
  });
  router.handle('split:popout', ({ splitId }) => {
    const split = state.getSplit(splitId);
    if (!split) return;
    if (tabs.popoutSplit(split) === 0) send('toast', { message: 'Only web panes can move to a window' });
  });
  router.handle('split:popin', ({ splitId }) => {
    const split = state.getSplit(splitId);
    for (const itemId of split?.itemIds ?? []) if (tabs.isPoppedOut(itemId)) tabs.popin(itemId);
  });
  router.handle('split:favorite', ({ splitId }) => {
    const done = state.favoriteSplit(splitId);
    if (!done) throw new Error('This split cannot be saved yet');
    send('toast', { message: done.updated ? 'Favorite updated' : 'Split added to Favorites' });
  });
  router.handle('group:favorite', ({ groupId }) => {
    const done = state.favoriteGroup(groupId);
    if (!done) throw new Error('Nothing in this folder can be a favorite yet');
    send('toast', { message: done.updated ? 'Favorite updated' : 'Folder added to Favorites' });
  });
  /**
   * Moved to Bookmarks, only the pages leave the list: a bookmark brings a page back as it was, not a terminal's running
   * program or a conversation's task (closing those would end the one and put the other away). What stays is left
   * open, in its folder.
   */
  const closeBookmarked = async (itemIds: readonly string[]): Promise<number> => {
    const pages = itemIds.filter((itemId) => state.getItem(itemId)?.kind === 'web');
    await askToCloseAll(pages);
    return itemIds.length - pages.length;
  };
  router.handle('split:bookmark', async ({ splitId, folder, beforeId, move }) => {
    const panes = [...(state.getSplit(splitId)?.itemIds ?? [])];
    if (!state.addSplitBookmark(splitId, folder ?? null, beforeId)) throw new Error('This split cannot be saved yet');
    const kept = move ? await closeBookmarked(panes) : 0;
    send('toast', { message: move ? `Split moved to Bookmarks${kept > 0 ? ` · ${kept} that ${kept === 1 ? 'is not a page stays' : 'are not pages stay'} open` : ''}` : 'Split bookmarked' });
  });
  /** Moves the user made by hand: a sent tab taken out of its tray is not moved again by a send. */
  const byHand = (itemIds: readonly string[], move: () => void): void => {
    const before = state.placesOf(itemIds);
    move();
    state.keptByHand(before);
  };
  /** The tabs a member stands for: a tab, or a split's panes. */
  const tabsOf = (memberId: string): string[] => [...(state.getSplit(memberId)?.itemIds ?? [memberId])];
  router.handle('list:drop', ({ kind, id, anchor, after, groupId, pinned, spaceId }) => {
    byHand(kind === 'group' ? state.groupItemIds(id) : tabsOf(id), () => state.dropMember(kind, id, anchor, after, groupId, pinned, spaceId ?? null));
  });
  router.handle('split:move-space', ({ splitId, spaceId }) => {
    state.moveSplitToSpace(splitId, spaceId);
  });
  router.handle('group:move-space', ({ groupId, spaceId }) => {
    state.moveGroupToSpace(groupId, spaceId);
  });
  /**
   * A folder of tabs becomes a bookmark folder of the same name: pages as bookmarks, splits as
   * saved splits. Returns the members that were saved; a terminal, an editor or an empty tab
   * cannot be a bookmark and is not among them.
   */
  const bookmarkGroup = (groupId: string): string[] => {
    const space = state.listSpaces().find((s) => s.groups.some((g) => g.id === groupId));
    const group = space?.groups.find((g) => g.id === groupId);
    if (!space || !group) return [];
    const saved: string[] = [];
    for (const memberId of state.groupMembers(groupId)) {
      const split = state.getSplit(memberId);
      if (split) {
        if (state.addSplitBookmark(memberId, group.name)) saved.push(memberId);
        continue;
      }
      const item = state.getItem(memberId);
      if (item?.kind === 'web' && item.url) {
        state.addBookmark(item.url, item.title, item.favicon, group.name);
        saved.push(memberId);
      }
    }
    return saved;
  };
  /** A folder whose last tab is gone goes with it; one that still holds something stays. */
  const dropFolderIfEmpty = (groupId: string): boolean => {
    if (state.groupItemIds(groupId).length > 0) return false;
    state.ungroup(groupId);
    return true;
  };
  router.handle('group:bookmark', async ({ groupId, move }) => {
    const name = state.listSpaces().flatMap((s) => s.groups).find((g) => g.id === groupId)?.name ?? 'folder';
    const members = state.groupMembers(groupId);
    const saved = bookmarkGroup(groupId);
    const kept = members.length - saved.length;
    if (move) {
      // Only what is now a bookmark leaves the list: a terminal or an editor in the folder stays open, in its folder.
      for (const memberId of saved) {
        const split = state.getSplit(memberId);
        await closeBookmarked(split ? [...split.itemIds] : [memberId]);
      }
      dropFolderIfEmpty(groupId);
    }
    const what = saved.length === 0 ? 'Nothing to bookmark in this folder' : `${move ? 'Moved' : 'Bookmarked'} ${saved.length} into “${name}”`;
    send('toast', { message: kept > 0 && saved.length > 0 ? `${what} · ${kept} that cannot be a bookmark ${kept === 1 ? 'stays' : 'stay'}` : what });
    return { saved: saved.length, kept };
  });
  router.handle('split:context-menu', ({ splitId, x, y }) => {
    const split = state.getSplit(splitId);
    const space = state.listSpaces().find((s) => s.splits.some((sp) => sp.id === splitId));
    if (!split || !space) return;
    popupAt(
      [
        { label: 'Rename…', click: () => send('ui:rename', { kind: 'split', id: splitId }) },
        {
          label: 'Arrange Panes',
          submenu: arrangePatternsFor(split.itemIds.length).map(
            (pattern): MenuItemConstructorOptions => ({ label: ARRANGE_NAMES[pattern], type: 'radio', checked: arrangedAs(split.root) === pattern, click: () => void state.arrangeSplit(splitId, pattern) }),
          ),
        },
        { label: split.pinned ? 'Unpin Split' : 'Pin Split', click: () => state.pinSplit(splitId, !split.pinned) },
        // Its row has no head (one row of cells): what a head's button would do is here.
        { label: 'Unsplit', click: () => state.dissolveSplit(splitId) },
        splitPoppedOut(split)
          ? { label: 'Bring Split Back to This Window', click: () => split.itemIds.forEach((id) => tabs.isPoppedOut(id) && tabs.popin(id)) }
          : {
              label: 'Open Split in Its Own Window',
              enabled: split.itemIds.some((id) => state.getItem(id)?.kind === 'web'),
              click: () => {
                if (tabs.popoutSplit(split) === 0) send('toast', { message: 'Only web panes can move to a window' });
              },
            },
        { type: 'separator' },
        split.favoriteId && state.getFavorite(split.favoriteId)
          ? { label: 'Remove from Favorites', click: () => void state.removeFavorite(split.favoriteId!) }
          : { label: 'Add to Favorites', click: () => void state.favoriteSplit(splitId) },
        { label: 'Bookmark This Split', click: () => state.addSplitBookmark(splitId) },
        ...(state.listSpaces().length > 1
          ? [
              {
                label: 'Move to Space',
                submenu: state
                  .listSpaces()
                  .filter((s) => s.id !== space.id)
                  .map((s): MenuItemConstructorOptions => ({ label: s.name, click: () => state.moveSplitToSpace(splitId, s.id) })),
              },
            ]
          : []),
      ],
      x,
      y,
    );
  });
  router.handle('group:add', ({ itemId, groupId }) => {
    byHand(tabsOf(itemId), () => state.addToGroup(itemId, groupId));
    // Into a project's tray: what it keeps holds there too.
    const tray = state.listSpaces().flatMap((space) => space.groups).find((group) => group.id === groupId)?.tray;
    if (tray !== undefined) keepTrays(tray);
  });
  // A drop on a project's tray that has no folder in that space yet: the tray is made and takes the tab, in one step.
  router.handle('tray:add', ({ itemId, root, spaceId }) => {
    if (!state.getSpace(spaceId)) return;
    byHand(tabsOf(itemId), () => state.addToGroup(itemId, state.trayFor(root, nameOfProject(root), spaceId).id));
    keepTrays(root);
  });
  router.handle('tray:fold-day', ({ groupId, key, folded }) => state.foldTrayDay(groupId, key, folded));
  // What a project's trays keep, set at a tray's ⚙: kept for the project (every space's tray of it), applied at once.
  router.handle('tray:keep', async ({ root, days, items }) => {
    const next = [...settings.get().trayKeep.filter((one) => one.root !== root), { root, days, items }];
    const saved = await settings.update({ trayKeep: next });
    send('settings:changed', saved);
    return { moved: keepTrays(root) };
  });
  router.handle('group:remove-item', ({ itemId }) => byHand(tabsOf(itemId), () => state.removeFromGroup(itemId)));
  router.handle('group:rename', ({ groupId, name }) => state.renameGroup(groupId, name));
  router.handle('group:toggle', ({ groupId, hostId }) => state.toggleGroup(groupId, hostId));
  router.handle('group:ungroup', ({ groupId }) => byHand(state.groupItemIds(groupId), () => state.ungroup(groupId)));
  // Each in the section its head or its row stands in.
  router.handle('project:archive', async ({ groupId, hostId }) => {
    const root = state.listSpaces().flatMap((space) => space.groups).find((group) => group.id === groupId)?.root ?? null;
    if (root !== null) await archiveProject(root, hostId ?? null);
  });
  router.handle('project:unarchive', ({ root, hostId, all }) => unarchiveProject(root, hostId ?? null, all === true));
  router.handle('project:delete', ({ root, hostId, all }) => deleteArchivedProject(root, hostId ?? null, all === true));
  router.handle('archive:area', () => archiveArea());
  router.handle('archive:thread-unarchive', ({ threadId }) => unarchiveThread(threadId));
  router.handle('archive:thread-delete', ({ threadId }) => deleteArchivedThread(threadId));
  // Closing a folder closes its tabs and takes the folder away, as closing a split does. A page
  // that refuses to close (it asked, the user stayed) keeps its folder.
  router.handle('group:close', async ({ groupId }) => {
    const group = state.listSpaces().flatMap((s) => s.groups).find((g) => g.id === groupId);
    if (!group) return;
    if (group.favoriteId) state.refreshFavorite(group.favoriteId, state.listSpaces().find((s) => s.groups.some((g) => g.id === groupId))?.id);
    await askToCloseAll(state.groupItemIds(groupId));
    dropFolderIfEmpty(groupId);
  });
  router.handle('blocker:allow', ({ host, allowed }) => blocker.setAllowed(host.toLowerCase(), allowed));
  router.handle('space:activate', ({ spaceId }) => {
    state.activateSpace(spaceId);
  });
  router.handle('space:rename', ({ spaceId, name, glyph, accent }) => state.renameSpace(spaceId, name, glyph, accent));
  router.handle('space:colour', ({ spaceId, colour }) => state.setSpaceColour(spaceId, colour));
  router.handle('space:icon', ({ spaceId, icon, glyph }) => state.setSpaceMark(spaceId, icon !== null ? { icon } : glyph !== null ? { glyph } : null));
  router.handle('space:lens', ({ spaceId, lens }) => state.setLens(spaceId, lens === null ? null : { kind: 'project', groupId: lens.groupId }));
  router.handle('space:order', ({ spaceId, order }) => state.setOrder(spaceId, order));
  router.handle('space:fold', ({ spaceId, section, folded }) => state.setFold(spaceId, section, folded));
  /**
   * The sidebar's menu of new things: a right-click on its room, its list or a rule, and a press on the + under the
   * list. In order: a tab (the palette, as ⌘T) and the search engine's own page; a terminal; a board; a quick chat; a
   * folder for tabs. A rule's own items come first: its fold, and for the bookmarks a folder of them. New Split (⌘D),
   * New Task (the Dashboard row) and Paste and Go live elsewhere. Each item carries an SF Symbol, as macOS's own menus
   * do.
   */
  const menuSymbol = (name: string): Pick<MenuItemConstructorOptions, 'icon'> => (process.platform === 'darwin' ? { icon: nativeImage.createMenuSymbol(name) } : {});
  router.handle('sidebar:menu', ({ x, y, section }) => {
    const space = state.getActiveSpace();
    const SECTION_SAYS: Record<SectionName, string> = { 'host:t3': `${HOST_INFO.t3.name}’s Projects`, 'host:orca': `${HOST_INFO.orca.name}’s Projects`, projects: 'Projects', trays: 'Project Trays', bookmarks: 'Bookmarks', pinned: 'Pinned Tabs', browsing: 'Other Tabs', 'host:orca:teams': `${HOST_INFO.orca.name}’s Bot Teams`, 'host:orca:bots': `${HOST_INFO.orca.name}’s Bots`, 'host:orca:agents': `${HOST_INFO.orca.name}’s Agents`, 'host:t3:agents': `${HOST_INFO.t3.name}’s Agents` };
    const own: MenuItemConstructorOptions[] = [];
    if (section) {
      const folded = space.folds.includes(section);
      own.push({ label: `${folded ? 'Unfold' : 'Fold'} ${SECTION_SAYS[section]}`, ...menuSymbol(folded ? 'chevron.down' : 'chevron.up'), click: () => state.setFold(space.id, section, !folded) });
      if (section === 'bookmarks') own.push({ label: 'New Bookmark Folder', ...menuSymbol('folder.badge.plus'), click: () => uiCommand('new-bookmark-folder') });
      own.push({ type: 'separator' });
    }
    popupAt(
      [
        ...own,
        { label: 'New Tab', ...menuSymbol('plus.square.on.square'), click: () => showPalette('new') },
        { label: 'New Search Page', ...menuSymbol('magnifyingglass'), click: () => openUrl(searchHome(settings.get().searchTemplate), undefined, false) },
        { type: 'separator' },
        { label: 'New Terminal', ...menuSymbol('terminal'), click: () => void newTerminalHere() },
        { type: 'separator' },
        { label: 'New Board', ...menuSymbol('square.on.circle'), click: () => void createBoard().catch((err: unknown) => send('toast', { message: `Could not create a board: ${String(err)}` })) },
        { type: 'separator' },
        { label: 'New Quick Chat', ...menuSymbol('bubble.left'), click: () => uiCommand('new-quick-chat') },
        { type: 'separator' },
        { label: 'New Folder', ...menuSymbol('folder.badge.plus'), click: () => send('ui:rename', { kind: 'group', id: state.createEmptyGroup().id }) },
      ],
      x,
      y,
    );
  });
  // The lens row's broom: main closes only what is an ordinary page of that space, each asked first as a close by hand is
  // (a page with unsaved changes may keep its tab), and keeps where they stood for Undo.
  router.handle('pages:close-ordinary', async ({ spaceId, itemIds }) => {
    const closing = state.beginClosingPages(spaceId, itemIds);
    if (!closing) return { closeId: null, count: 0 };
    const closed: string[] = [];
    for (const itemId of closing.ids) if (await askToClose(itemId)) closed.push(itemId);
    const count = state.endClosingPages(closing.id, closed);
    return { closeId: count > 0 ? closing.id : null, count };
  });
  router.handle('pages:bring-back', ({ closeId }) => ({ count: state.bringPagesBack(closeId) }));
  router.handle('space:colours', ({ spaceId, ...patch }) => state.setSpaceColours(spaceId, patch));
  router.handle('term:bell', ({ sessionId }) => {
    const info = pty.get(sessionId);
    if (info) notifier.onBell(info);
  });
  router.handle('attention:set', ({ count }, { sender }) => {
    const id = sender.id;
    // A window that closes no longer counts.
    if (!badgeSenders.has(id)) {
      badgeSenders.add(id);
      sender.once('destroyed', () => {
        badgeSenders.delete(id);
        notifier.setBadge(id, null);
      });
    }
    notifier.setBadge(id, count);
  });
  // The inbox at the foot of the sidebar: what was told while the user looked elsewhere.
  router.handle('inbox:list', () => notifier.inbox());
  router.handle('inbox:open', ({ id }) => notifier.openEntry(id));
  router.handle('inbox:read-all', () => notifier.readAll());
  router.handle('inbox:clear', () => notifier.clear());
  router.handle('notify:try', () => notifier.tryOut());
  router.handle('term:tail-watch', ({ on }) => pty.watchTail(on));
  router.handle('nav:save-pdf', async ({ itemId }) => ({ path: await savePdf(itemId) }));
  router.handle('nav:capture', async ({ itemId }) => ({ path: await capturePageToFile(itemId) }));
  router.handle('nav:history-menu', ({ itemId, direction, x, y }) => {
    const entries = tabs.historyEntries(itemId, direction);
    if (entries.length === 0) return;
    Menu.buildFromTemplate(
      entries.map((entry): MenuItemConstructorOptions => ({
        label: (entry.title || entry.url).slice(0, 80),
        ...(entry.title ? { sublabel: entry.url.slice(0, 80) } : {}),
        click: () => tabs.goToIndex(itemId, entry.index),
      })),
    ).popup({ ...inWindow(), x: Math.round(x * uiScale()), y: Math.round(y * uiScale()) });
  });
  router.handle('space:remove', ({ spaceId }) => removeSpace(spaceId));

  router.handle('item:open-url', ({ input, itemId, background }) => ({
    itemId: openUrl(input, itemId, background ?? false),
  }));
  router.handle('item:create', (req) => {
    switch (req.kind) {
      case 'web': {
        const project = state.landingProject();
        const item = state.createWebItem('', { background: req.background ?? false });
        state.landByMode(item.id, project);
        if (req.url) {
          const url = resolveAddressInput(req.url, settings.get().searchTemplate);
          if (decideNavigation(url).action === 'allow') tabs.navigate(item.id, url);
        }
        return { itemId: item.id };
      }
      case 'terminal': {
        if (req.sessionId) return { itemId: openSession(req.sessionId).id };
        return { itemId: newTerminalHere(req.cwd, projectFolder(req.groupId)).id };
      }
    }
  });
  router.handle('item:nest', ({ itemId, open }) => {
    if (state.getItem(itemId)?.kind === 'agent') state.updateItem<AgentItem>(itemId, { nestOpen: open });
  });
  // From the right sidebar, which draws every space's projects: the page is shown in this window's space.
  router.handle('project:page', ({ groupId, page, threadId }) => ({ itemId: state.openProjectPage(groupId, page, threadId ?? null, state.getActiveSpace().id)?.id ?? null }));
  // A project's tab pressed in the right sidebar: shown here, moved into this space's folder of its project when another space
  // held it (a space another window shows keeps it: that window comes forward instead).
  router.handle('project:show', ({ itemId }) => {
    tabs.setDragging(false);
    if (!state.showHere(itemId)) return;
    windows.ofItem(itemId)?.main.send('ui:command', { command: 'show-stage' });
    tabs.focusActive();
  });
  router.handle('item:activate', ({ itemId }) => {
    tabs.setDragging(false);
    state.activateItem(itemId);
    // Asked for, it is shown: a page that covers the stage steps aside in its window, also when the item was in front
    // already behind it (the snapshot does not change then, so the page would never hear of it).
    windows.ofItem(itemId)?.main.send('ui:command', { command: 'show-stage' });
    tabs.focusActive();
  });
  router.handle('item:close', async ({ itemId }) => {
    await askToClose(itemId);
  });
  router.handle('item:pin', ({ itemId, pinned }) => state.pinItem(itemId, pinned));
  // The right sidebar's tiles and pinned rows.
  router.handle('pinboard:add', ({ place, itemId, groupId, page, toIndex, hostId }) => {
    const thing = state.pinboardThing({ ...(itemId !== undefined ? { itemId } : {}), ...(groupId !== undefined ? { groupId } : {}), ...(page !== undefined ? { page } : {}) });
    if (!thing) throw new Error(place === 'favorite' ? 'Only a project can be a favorite here' : 'Only a project, a conversation or a project’s page can be pinned here');
    // Its host: the one whose rule it was carried from, else the first that knows its project (its tile's corner mark).
    if (thing.ref.kind !== 'conversation' && thing.root) thing.hostId = hostId ?? hostOfRoot(thing.root);
    return { id: state.pinThing(thing, place, toIndex ?? null).id };
  });
  router.handle('pinboard:move', ({ id, place, toIndex }) => state.movePinboardEntry(id, place, toIndex));
  router.handle('pinboard:remove', ({ id }) => void state.removePinboardEntry(id));
  router.handle('pinboard:open', ({ id }) => openPinboardEntry(id));
  router.handle('pinboard:context-menu', ({ id }) => showPinboardMenu(id));
  router.handle('item:move', ({ itemId, toIndex }) => state.moveItem(itemId, toIndex));
  router.handle('item:rename', ({ itemId, title }) => {
    const item = state.getItem(itemId);
    if (item?.kind === 'terminal') pty.rename(item.sessionId, title);
    // The tab of a task's agent and the task have one name.
    const ofTask = item?.kind === 'terminal' ? tasks.ofSession(item.sessionId) : item?.kind === 'agent' ? tasks.ofThread(item.threadId) : undefined;
    if (ofTask) tasks.rename(ofTask.id, title);
    else if (item?.kind === 'agent' && hosts.isHosted(item.threadId)) void hosts.of(item.threadId)?.rename(item.threadId, title).catch((error: unknown) => send('toast', { message: error instanceof Error ? error.message : String(error) }));
    else if (item?.kind === 'agent') agents.rename(item.threadId, title);
    if (item?.kind === 'web') state.setCustomTitle(itemId, title);
    else if (item) state.updateItem<TerminalItem | BoardItem | AgentItem>(itemId, { title });
  });
  router.handle('item:context-menu', ({ itemId, order }) => showItemMenu(itemId, order));
  router.handle('downloads:pick-dir', async () => {
    const result = await openDialog({ properties: ['openDirectory', 'createDirectory'], title: 'Downloads folder' });
    return { path: result.canceled ? null : (result.filePaths[0] ?? null) };
  });
  router.handle('history:clear-range', ({ sinceMs }) => history.clearSince(sinceMs));
  router.handle('archive:list', () => state.listArchived());
  router.handle('archive:restore', ({ id }) => {
    const item = state.restoreArchived(id);
    if (!item) throw new Error('That tab is no longer in the archive');
    return { itemId: item.id };
  });
  router.handle('archive:remove', ({ id }) => state.removeArchived(id));
  router.handle('reader:extract', async ({ itemId }) => {
    const contents = tabs.contentsFor(itemId);
    return contents ? extractArticle(contents) : null;
  });
  router.handle('reader:set', ({ itemId, on }) => tabs.setReader(itemId, on));
  router.handle('tab:preview', ({ itemId }) => {
    const item = state.getItem(itemId);
    return { image: tabs.thumbnail(itemId), title: item?.kind === 'web' ? item.title : (item?.title ?? ''), url: item?.kind === 'web' ? item.url : '' };
  });
  // A command asked for in words in a terminal: the lightest model of the agent the project's newest task had (else the
  // first agent) proposes one line; the terminal types it at the prompt and runs nothing. The words and the terminal's
  // last lines go to that agent's program, as any message to it would.
  router.handle('term:suggest', async ({ itemId, words, lines }) => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal') throw new Error('That terminal is gone');
    const cwd = pty.get(item.sessionId)?.cwd ?? item.cwd;
    // On Mozel's own AI for one-shot asks (Settings › Agents): a short thread of its host.
    const agent = onceAgentFor(`Mozel asks: a command for ${path.basename(cwd) || 'a terminal'}`, cwd);
    // Which shell the line is for: the user's own (their environment, as their terminals have it).
    const shell = path.basename((await agentEnvironment())['SHELL'] ?? 'zsh') || 'zsh';
    const answer = await askOnce(agent, { cwd, prompt: commandPrompt(words, shell, cwd, lines), shape: COMMAND_SHAPE, what: 'a command', timeoutMs: 90_000 });
    const said = commandFrom(answer);
    if (!said) throw new Error(`${agent.name} did not give one command line`);
    return { ...said, by: agent.by };
  });
  /** How a tab of several shells shows them: one at a time, side by side, stacked; the way in use checked. */
  const shellViewItems = (item: TerminalItem): MenuItemConstructorOptions[] => {
    const view = viewOf(item);
    const flat = (direction: 'row' | 'column'): boolean => view === 'split' && !!item.panes && laidAlong(item.panes.root, direction);
    return [
      { label: 'Show One at a Time', type: 'radio', checked: view === 'one', click: () => showShells(item.id, 'one') },
      { label: 'Show Side by Side', type: 'radio', checked: flat('row'), click: () => showShells(item.id, 'row') },
      { label: 'Show Stacked', type: 'radio', checked: flat('column'), click: () => showShells(item.id, 'column') },
    ];
  };
  // The strip of a tab's shells: a shell's menu (the right button on its name), or the strip's (on its empty part).
  router.handle('term:shells-menu', ({ itemId, paneId }, { sender }) => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal') return;
    // Every terminal tab has the strip; a tab's only shell closes with the tab, and one shell is shown one way only.
    const pane = item.panes && paneId && terminalsOf(item).some((one) => one.id === paneId) ? paneId : null;
    Menu.buildFromTemplate([
      { label: 'New Shell', enabled: terminalsOf(item).length < MAX_TERMINAL_PANES, click: () => void addShell(itemId) },
      ...(pane ? [{ label: 'Close Shell', click: () => void closeTerminalPane(itemId, pane) }] : []),
      ...(item.panes ? [{ type: 'separator' as const }, ...shellViewItems(item)] : []),
    ]).popup((() => {
      const win = sideWindows.windowOf(sender);
      return win ? { window: win } : inWindow();
    })());
  });
  router.handle('term:context-menu', ({ itemId, paneId, hasSelection, selection }, { sender }) => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal') return;
    // The pane it was opened on: one of the tab's, else the one with the keyboard.
    const pane = paneId && terminalsOf(item).some((one) => one.id === paneId) ? paneId : focusedPane(item);
    const paneSession = terminalsOf(item).find((one) => one.id === pane)?.sessionId ?? item.sessionId;
    // A terminal in a window of its own is acted on there (the main window's copy of it would paste a second time).
    const outside = sideWindows.contents('terminal', itemId);
    const act = (action: TerminalMenuAction) => () => (outside ? outside.send('term:menu-action', { itemId, action, paneId: pane }) : send('term:menu-action', { itemId, action, paneId: pane }));
    // What is selected can go to the conversation beside the terminal (else the one last in use in the space), as a quote.
    const agent = hasSelection ? agentTarget(itemId) : null;
    Menu.buildFromTemplate([
      { label: 'Copy', enabled: hasSelection, click: act('copy') },
      { label: 'Paste', click: act('paste') },
      { label: 'Select All', click: act('select-all') },
      { label: 'Ask for a Command…', click: act('ask-command') },
      ...(agent ? [{ label: `Quote to “${agent.title.length > 28 ? `${agent.title.slice(0, 28)}…` : agent.title}”`, click: () => send('agent:quote-from', { itemId, threadId: agent.threadId, ...(selection !== undefined ? { text: selection } : {}) }) }] : []),
      { type: 'separator' },
      { label: 'Find…', click: act('find') },
      { label: 'Clear', click: act('clear') },
      { type: 'separator' },
      // More terminals in this tab: one more shell, beside this one, or below it; this pane closed (its program ends);
      // and how a tab of several shells shows them.
      { label: 'New Shell', enabled: terminalsOf(item).length < MAX_TERMINAL_PANES, click: () => void addShell(itemId) },
      { label: 'Split Right', enabled: terminalsOf(item).length < MAX_TERMINAL_PANES, click: () => void splitTerminal(itemId, pane, 'right') },
      { label: 'Split Down', enabled: terminalsOf(item).length < MAX_TERMINAL_PANES, click: () => void splitTerminal(itemId, pane, 'down') },
      ...(item.panes ? [{ label: viewOf(item) === 'one' ? 'Close Shell' : 'Close Pane', click: () => void closeTerminalPane(itemId, pane) }, { type: 'separator' as const }, ...shellViewItems(item)] : []),
      { type: 'separator' },
      outside
        ? { label: 'Move Back to the Main Window', click: () => sideWindows.close('terminal', itemId) }
        : { label: 'Move to New Window', click: () => sideWindows.show('terminal', itemId, item.title) },
      { label: 'Kill Session', click: () => pty.kill(paneSession) },
    ]).popup((() => {
      const win = sideWindows.windowOf(sender);
      return win ? { window: win } : inWindow();
    })());
  });

  // Auto-archive: every five minutes (and once after start) move stale web tabs to the archive.
  const sweepArchive = () => {
    // A new day: what each project's trays keep holds again.
    keepTrays();
    const hours = settings.get().archiveAfterHours;
    if (hours <= 0) return;
    const moved = state.archiveStale(hours * 3_600_000);
    // A quick chat goes as a page goes: after the same hours, by the rules a conversation settles by (at rest, looked
    // at, nothing in its field, not pinned or in front).
    const chats = settleIdle((task) => tasks.isQuick(task), hours / 24);
    const gone = moved.length + chats;
    if (gone > 0) send('toast', { message: `${gone} tab${gone === 1 ? '' : 's'} archived · History › Archived` });
  };
  /**
   * Settles the conversations of the tasks chosen that have rested `days`; says how many. Only quick chats settle by
   * themselves (with the pages, sweepArchive): a project's conversation stays a tab until the user settles it. Like a
   * web tab's archive: what is pinned, in a split or in front stays, and so does one with words waiting in its field.
   * One that works or asks cannot settle.
   */
  const settleIdle = (which: (task: Task) => boolean, days: number): number => {
    const now = Date.now();
    let settled = 0;
    for (const space of state.listSpaces()) {
      for (const itemId of [...space.itemIds]) {
        const item = state.getItem(itemId);
        const task = item?.kind === 'agent' ? tasks.ofThread(item.threadId) : undefined;
        if (item?.kind !== 'agent' || !task || !which(task)) continue;
        const thread = agents.thread(item.threadId);
        const shown = space.activeItemId === itemId || space.splits.some((split) => split.itemIds.includes(itemId));
        if (!thread || !settlesByItself(thread, { pinned: item.pinned, shown, merged: task.pull?.state === 'merged' }, days, now)) continue;
        try {
          agents.settle(item.threadId);
        } catch {
          continue;
        }
        pageMarks.gone(item.threadId);
        door.revoke(item.threadId);
        closeItem(itemId);
        runOnSettle(task);
        settled += 1;
      }
    }
    return settled;
  };
  // A task settled long enough lets its worktree go, where nothing in it would be lost (decision 0010): its branch
  // stays, and bringing it back makes the worktree again. One at a time; what refuses stays as it is.
  let clearing = false;
  /**
   * Settled tasks' worktrees let go after `clearSettledAfterDays` (Mozel's own tasks only; no longer a row in Settings,
   * but a value set earlier still holds), only where nothing in them would be lost.
   */
  const sweepClear = async (): Promise<void> => {
    const days = settings.get().clearSettledAfterDays;
    if (clearing || days <= 0) return;
    clearing = true;
    try {
      for (const task of tasks.list()) {
        const thread = task.threadId ? agents.thread(task.threadId) : null;
        if (!thread || thread.settled === null || task.cleared || !task.branch) continue;
        if (Date.now() - thread.settled < days * 86_400_000) continue;
        const kept = await tasks.clearWorktree(task.id);
        if (kept !== null) console.info(`[tasks] the worktree of “${task.title}” stays: ${kept}`);
      }
    } finally {
      clearing = false;
    }
  };
  // A hidden tab sleeps after an hour.
  const sweepSleep = () => tabs.sleepStale(SLEEP_AFTER_MINUTES * 60_000);
  const sleepTimer = setInterval(sweepSleep, 60_000);
  app.on('before-quit', () => clearInterval(sleepTimer));
  const archiveTimer = setInterval(() => {
    sweepArchive();
    void sweepClear();
  }, 5 * 60_000);
  setTimeout(sweepArchive, 20_000);
  setTimeout(() => void sweepClear(), 30_000);
  app.on('before-quit', () => clearInterval(archiveTimer));
  router.handle('space:move', ({ spaceId, toIndex }) => state.moveSpace(spaceId, toIndex));
  router.handle('nav:pip', async ({ itemId }) => ({ ok: await togglePictureInPicture(itemId) }));
  router.handle('nav:open-external', ({ itemId }) => openExternalTab(itemId));
  router.handle('item:move-to-space', ({ itemId, spaceId }) => {
    byHand([itemId], () => state.moveItemToSpace(itemId, spaceId));
  });
  router.handle('item:reopen-closed', () => ({ itemId: state.reopenClosed()?.id ?? null }));
  router.handle('item:mute', ({ itemId, muted }) => tabs.setMuted(itemId, muted));

  router.handle('favorite:add', ({ url, title, itemId }) => {
    // A conversation is a favorite by its address, as a page is.
    const named = conversationOfAddress(url);
    if (named) {
      const thread = agents.thread(named);
      if (!thread) throw new Error('That conversation is no longer here');
      const favorite = state.findFavoriteByUrl(url) ?? state.addFavorite(url, title ?? thread.title, null);
      keepQuickAtTile(named);
      return { id: favorite.id };
    }
    if (decideNavigation(url).action !== 'allow') throw new Error('Only web addresses can be favorites');
    const item = state.listItems().find((i): i is WebItem => i.kind === 'web' && i.url === url);
    const favorite = state.addFavorite(url, title ?? item?.title ?? '', item?.favicon ?? null);
    // The tab that was put there belongs to the tile from now on.
    if (itemId) state.keepItem(itemId, { favoriteId: favorite.id });
    return { id: favorite.id };
  });
  router.handle('favorite:remove', ({ id }) => {
    const kept = state.liveItemOf({ favoriteId: id });
    state.removeFavorite(id);
    if (kept?.kind === 'agent') backAmongQuick(kept.id);
  });
  /** A favorite opened from its tile or from the menu bar: one at a conversation's address brings that conversation back. */
  const openFavoriteAnywhere = async (id: string, background: boolean): Promise<string> => {
    const favorite = state.getFavorite(id);
    const named = favorite && !favorite.split && !favorite.folder ? conversationOfAddress(favorite.url) : null;
    if (named) {
      const opened = await openConversation(named, background);
      if (opened === null) throw new Error('That conversation is no longer here');
      return opened;
    }
    const itemId = openFavorite(id, background);
    if (!itemId) throw new Error('Unknown favorite');
    if (!background) tabs.focusActive();
    return itemId;
  };
  router.handle('favorite:open', async ({ id, background }) => ({ itemId: await openFavoriteAnywhere(id, background ?? false) }));
  router.handle('favorite:move', ({ id, toIndex }) => state.moveFavorite(id, toIndex));
  router.handle('favorite:space', ({ id, spaceId }) => favoriteToSpace(id, spaceId));
  router.handle('favorite:context-menu', ({ id }) => showFavoriteMenu(id));

  // ----- bookmarks ---------------------------------------------------------------
  /** Opens a bookmark in the active space (an open tab with the URL first) and returns the tab it landed in. */
  const openBookmark = (id: string, background: boolean): string | null => {
    const bookmark = state.getBookmark(id);
    if (!bookmark) return null;
    if (bookmark.split) {
      openArrangement(bookmark.split.root, bookmark.split.name);
      return state.getActiveItem()?.id ?? null;
    }
    if (decideNavigation(bookmark.url).action !== 'allow') return null;
    // A bookmark of another space than the open one (the Bookmarks panel lists them all) opens as a tab of the list.
    if (bookmark.spaceId !== state.getActiveSpace().id) return openInNewTab(bookmark.url, background)?.id ?? null;
    return openAtHome({ bookmarkId: bookmark.id }, bookmark.url, background);
  };
  router.handle('bookmark:add', ({ url, title, folder, beforeId, itemId }) => {
    const named = conversationOfAddress(url);
    if (named) {
      const thread = agents.thread(named);
      if (!thread) throw new Error('That conversation is no longer here');
      return { id: state.addBookmark(url, title ?? thread.title, null, folder ?? null, beforeId).id };
    }
    const live = state.listItems().find((item): item is WebItem => item.kind === 'web' && item.url === url);
    const bookmark = state.addBookmark(url, title ?? live?.title ?? '', live?.favicon ?? null, folder ?? null, beforeId);
    // The tab that was put there belongs to the bookmark from now on.
    if (itemId) state.keepItem(itemId, { bookmarkId: bookmark.id });
    return { id: bookmark.id };
  });
  router.handle('bookmark:remove', ({ id }) => {
    state.removeBookmark(id);
  });
  /** A bookmark opened from the sidebar, the Bookmarks drawer or the menu bar: one at a conversation's address brings that conversation back. */
  const openBookmarkAnywhere = async (id: string, background: boolean): Promise<string | null> => {
    const bookmark = state.getBookmark(id);
    const named = bookmark && !bookmark.split ? conversationOfAddress(bookmark.url) : null;
    if (named) {
      const itemId = await openConversation(named, background);
      if (itemId === null) throw new Error('That conversation is no longer here');
      return itemId;
    }
    return openBookmark(id, background);
  };
  router.handle('bookmark:open', async ({ id, background }) => ({ itemId: await openBookmarkAnywhere(id, background ?? false) }));
  router.handle('bookmark:update', ({ id, title, folder }) => state.updateBookmark(id, { title, folder }));
  router.handle('bookmark:move', ({ id, toIndex }) => state.moveBookmark(id, toIndex));
  router.handle('bookmark:place', ({ id, folder, beforeId }) => state.placeBookmarkAt(id, folder, beforeId));
  router.handle('bookmark:folder-place', ({ folder, into, beforeId }) => state.placeFolder(folder, into, beforeId));
  router.handle('bookmark:space', ({ id, spaceId }) => bookmarkToSpace(id, spaceId));
  router.handle('bookmark:folder-space', ({ folder, spaceId }) => folderToSpace(folder, spaceId));
  router.handle('bookmark:folder-toggle', ({ folder }) => state.toggleFolder(folder));
  router.handle('bookmark:folder-rename', ({ folder, name }) => state.renameFolder(folder, name));
  const popupAt = (template: MenuItemConstructorOptions[], x: number, y: number, closed?: () => void) =>
    Menu.buildFromTemplate(template).popup({ ...inWindow(), x: Math.round(x * uiScale()), y: Math.round(y * uiScale()), ...(closed ? { callback: closed } : {}) });
  router.handle('bookmark:context-menu', ({ id, x, y }) => {
    const bookmark = state.getBookmark(id);
    if (!bookmark) return;
    const folders = state.bookmarkFolders(bookmark.spaceId);
    const spaces = spaceTargets(bookmark.spaceId, (spaceId) => bookmarkToSpace(id, spaceId));
    const tab = bookmark.split ? undefined : state.liveItemOf({ bookmarkId: id });
    popupAt(
      [
        tab ? { label: 'Close Tab', click: () => closeItem(tab.id) } : { label: 'Open in Background', click: () => openBookmark(id, true) },
        { label: 'Copy Address', enabled: Boolean(bookmark.url), click: () => void clipboard.writeText(bookmark.url) },
        { label: 'Copy as Markdown Link', enabled: Boolean(bookmark.url), click: () => void clipboard.writeText(markdownLink(bookmark.title, bookmark.url)) },
        { type: 'separator' },
        { label: 'Rename…', click: () => send('ui:rename', { kind: 'bookmark', id }) },
        {
          label: 'Move to Folder',
          submenu: [
            { label: 'No folder', type: 'radio', checked: bookmark.folder === null, click: () => state.updateBookmark(id, { folder: null }) },
            ...folders.map((f): MenuItemConstructorOptions => ({ label: f.replace(/\//g, ' › '), type: 'radio', checked: bookmark.folder === f, click: () => state.updateBookmark(id, { folder: f }) })),
            { type: 'separator' },
            {
              label: 'New Folder…',
              click: () => {
                state.updateBookmark(id, { folder: 'New folder' });
                send('ui:rename', { kind: 'bookmark-folder', id: 'New folder' });
              },
            },
            ...(bookmark.folder
              ? [
                  {
                    label: `New Subfolder in “${bookmark.folder.split('/').pop()}”…`,
                    click: () => {
                      const path = `${bookmark.folder}/New folder`;
                      state.updateBookmark(id, { folder: path });
                      send('ui:rename', { kind: 'bookmark-folder', id: path });
                    },
                  },
                ]
              : []),
          ],
        },
        { label: 'Move to Space', enabled: spaces.length > 0, submenu: spaces },
        { label: 'Add to Favorites', click: () => state.addFavorite(bookmark.url, bookmark.title, bookmark.favicon) },
        { type: 'separator' },
        { label: 'Remove Bookmark', click: () => state.removeBookmark(id) },
      ],
      x,
      y,
    );
  });
  router.handle('bookmark:folder-move', ({ folder, into }) => state.moveFolder(folder, into));
  router.handle('bookmark:folder-remove', ({ folder }) => {
    const gone = state.removeFolder(folder);
    send('toast', { message: gone > 0 ? `Removed “${folder.slice(folder.lastIndexOf('/') + 1)}” · ${gone} ${gone === 1 ? 'bookmark' : 'bookmarks'}` : 'Folder removed' });
  });
  /**
   * A bookmark folder as a folder of tabs in the active space: every bookmark in it (and in the
   * folders inside it: folders of tabs do not nest) opens as a tab of its own, a saved split as
   * a split. With `move` the bookmarks leave the library.
   */
  const openBookmarkFolder = async (folder: string, move: boolean): Promise<string | null> => {
    const bookmarks = state.bookmarksUnder(folder);
    if (bookmarks.length === 0) return null;
    // Many pages at one stroke are asked about first.
    if (bookmarks.length >= MANY_TABS && !(await confirmed(manyTabsQuestion(bookmarks.length, folder.slice(folder.lastIndexOf('/') + 1)), { at: 'window' }))) return null;
    if (state.bookmarksUnder(folder).length !== bookmarks.length) return null;
    const members: SavedMember[] = bookmarks.map((b) => (b.split ? { kind: 'split', split: b.split } : { kind: 'tab', slot: { kind: 'web', url: b.url, title: b.title } }));
    const group = openSavedFolder({ name: folder.slice(folder.lastIndexOf('/') + 1), members });
    if (move) state.removeFolder(folder);
    return group.id;
  };
  router.handle('bookmark:folder-open', async ({ folder, move }) => ({ groupId: await openBookmarkFolder(folder, move ?? false) }));
  router.handle('bookmark:folder-menu', ({ folder, x, y }) => {
    const members = state.listBookmarks().filter((b) => b.folder === folder || b.folder?.startsWith(`${folder}/`));
    const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : null;
    const spaces = spaceTargets(state.getActiveSpace().id, (spaceId) => folderToSpace(folder, spaceId));
    popupAt(
      [
        {
          label: `Open All (${members.length})`,
          enabled: members.length > 0,
          click: () =>
            void (async () => {
              if (members.length >= MANY_TABS && !(await confirmed(manyTabsQuestion(members.length, folder.slice(folder.lastIndexOf('/') + 1)), { at: 'window' }))) return;
              members.forEach((b, i) => openBookmark(b.id, i > 0));
            })(),
        },
        { label: 'Open as a Folder of Tabs', enabled: members.length > 0, click: () => void openBookmarkFolder(folder, false) },
        { label: 'Rename Folder…', click: () => send('ui:rename', { kind: 'bookmark-folder', id: folder }) },
        { label: 'Move to Space', enabled: spaces.length > 0 && members.length > 0, submenu: spaces },
        { type: 'separator' },
        { label: 'Remove Folder (keep bookmarks)', click: () => members.forEach((b) => state.updateBookmark(b.id, { folder: parent })) },
        {
          // Asked first, as the folder's own × asks (an empty folder has nothing to lose).
          label: 'Delete Folder and Bookmarks',
          click: () =>
            void (async () => {
              const name = folder.slice(folder.lastIndexOf('/') + 1);
              const count = members.length;
              if (count > 0 && !(await confirmed(destroyQuestion({ icon: 'folder', title: `Remove “${name}” and its ${count} ${count === 1 ? 'bookmark' : 'bookmarks'}?`, deed: count === 1 ? 'Remove 1 Bookmark' : `Remove ${count} Bookmarks` }), { at: 'window' }))) return;
              state.removeFolder(folder);
            })(),
        },
      ],
      x,
      y,
    );
  });

  // ----- context menus elsewhere -------------------------------------------------------
  /** The folder on disk a folder of tabs stands for, for its icon; refused for a plain folder, and in a private space. */
  const iconRoot = (groupId: string): string => {
    const space = state.listSpaces().find((one) => one.groups.some((group) => group.id === groupId));
    const root = space?.groups.find((group) => group.id === groupId)?.root ?? null;
    if (!space || root === null) throw new Error('That folder is no project.');
    if (space.private) throw new Error(PRIVATE_ICON);
    return root;
  };
  router.handle('project-icon:list', () => iconsView());
  router.handle('right-order:list', () => rightOrder.view());
  router.handle('right-order:set', ({ key, ids }) => rightOrder.set(key, ids));
  // The menu of a row that has none of its own (a bot's, a team's): Move Up and Move Down alone.
  router.handle('order:menu', ({ x, y, order }) => popupAt(orderItems(order), x, y));
  router.handle('project-icon:set', ({ groupId, icon, glyph }) => projectIcons.set(iconRoot(groupId), icon ? { icon } : glyph ? { glyph } : null));
  // The colour of a project's mark, by its folder on disk (as its icon), and of a folder's sign.
  router.handle('project-icon:colour', ({ groupId, colour }) => projectIcons.setColour(iconRoot(groupId), colour));
  router.handle('group:colour', ({ groupId, colour }) => state.setGroupColour(groupId, colour));
  // A picture: main's own dialog, pictures only; the file is read in main (main/project-icons.ts), never named by the page.
  router.handle('project-icon:upload', async ({ groupId }) => {
    iconRoot(groupId);
    const picked = await openDialog({ title: 'Upload Image', buttonLabel: 'Use Picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: [...PICTURE_EXTENSIONS] }] });
    const file = picked.canceled ? undefined : picked.filePaths[0];
    if (!file) return { outcome: 'canceled' as const, says: '', svg: false };
    // Asked again: the folder may have gone, or into a private space, while the dialog was up.
    return projectIcons.give(iconRoot(groupId), file);
  });
  // A file dropped on the picker: its path comes from the preload, which asked Electron for it (never through `invoke`).
  router.handle('project-icon:drop', ({ groupId, path: file }) => projectIcons.give(iconRoot(groupId), file));
  router.handle('group:context-menu', ({ groupId, x, y, hostId, ordinary, order }) => {
    // The section whose head was pressed: its archive, its settled and archived conversations, its pin.
    const section: ProjectSection = hostId ?? null;
    const space = state.listSpaces().find((s) => s.groups.some((g) => g.id === groupId));
    const group = space?.groups.find((g) => g.id === groupId);
    if (!space || !group) return;
    // A project's folder, unless it is drawn on the left as an ordinary folder (no linked host knows it): then what any
    // folder offers, and no Archive.
    const project = group.root !== null && ordinary !== true;
    // A project's folder: the list may show it alone, until the lock above the list (or Show Everything) ends that.
    const focused = space.lens?.kind === 'project' && space.lens.groupId === groupId;
    popupAt(
      [
        // A project under a host keeps its place by hand: Move Up and Move Down first.
        ...(order ? [...orderItems(order), { type: 'separator' as const }] : []),
        ...(project
          ? [focused ? { label: 'Show Everything', click: () => state.setLens(space.id, null) } : { label: 'Focus on This Project', click: () => state.setLens(space.id, { kind: 'project', groupId }) }, { type: 'separator' as const }]
          : []),
        // A tray is named after its project: renamed with the project, not by itself.
        ...(group.tray === undefined ? [{ label: 'Rename…', click: () => send('ui:rename', { kind: 'group', id: groupId }) }] : []),
        // A project's icon: not from a private space, which keeps nothing.
        ...(project ? [{ label: 'Change Icon…', enabled: !space.private, ...(space.private ? { toolTip: PRIVATE_ICON } : {}), click: () => send('ui:project-icon', { groupId }) }] : []),
        // A folder's colour (a tray wears its project's mark, coloured with the project).
        ...(!project && group.tray === undefined ? [{ label: 'Change Colour…', click: () => send('ui:folder-colour', { groupId }) }] : []),
        {
          label: 'New Tab in Folder',
          click: () => {
            const item = state.createWebItem('');
            state.addToGroup(item.id, groupId);
            // The state change that follows hides any open palette; show it after that has run.
            setTimeout(() => showPalette('current'), 0);
          },
        },
        { type: 'separator' },
        {
          label: 'Show Folder as Split',
          enabled: state.groupItemIds(groupId).length >= 2,
          click: () => {
            const ids = state.groupItemIds(groupId).slice(0, 4);
            const root = ids.length >= 2 ? fromPreset(ids.length === 2 ? 'columns' : ids.length === 3 ? 'triple' : 'grid', ids) : null;
            const made = root ? state.createSplitFromTree(root, group.name) : null;
            if (made) state.addToGroup(made.id, groupId);
          },
        },
        // A project's shelf: the conversations that were settled, to be brought back.
        ...(project && settledOf(group.root!, hostId).length > 0 ? [{ label: 'Settled', submenu: settledMenu(group.root!, groupId, hostId) }] : []),
        // T3's archived threads of the project: always here, one place, whether or not something is settled.
        ...(project ? archivedMenu(group.root!, groupId, hostId) : []),
        { type: 'separator' },
        { label: 'Bookmark Folder', enabled: state.groupItemIds(groupId).length > 0, click: () => void bookmarkGroup(groupId) },
        // A project's folder is a tile or a pinned row of the right sidebar's, its pages tiles of their own.
        ...(project && !space.private
          ? [
              ...pinboardItems({ groupId }, true, hostId),
              {
                label: 'Pin a Page',
                submenu: PROJECT_PAGES.map((page): MenuItemConstructorOptions => {
                  const thing = state.pinboardThing({ groupId, page });
                  const had = thing ? findOnPinboard(state.listPinboard(), thing.ref) : undefined;
                  return { label: PROJECT_PAGE_TITLE[page], type: 'checkbox', checked: had !== undefined, click: () => void (had ? state.removePinboardEntry(had.id) : thing && state.pinThing({ ...thing, hostId: hostId ?? hostOfRoot(group.root!) }, 'pinned')) };
                }),
              },
            ]
          : []),
        // The one way a project leaves the list: archived, nothing closed or deleted.
        ...(project ? [{ type: 'separator' as const }, { label: 'Archive Project', click: () => void archiveProject(group.root!, section) }] : []),
        project
          ? { type: 'separator' as const }
          : group.favoriteId && state.getFavorite(group.favoriteId)
          ? { label: 'Remove from Favorites', click: () => void state.removeFavorite(group.favoriteId!) }
          : {
              label: 'Add to Favorites',
              enabled: state.groupItemIds(groupId).length > 0,
              click: () => {
                if (state.favoriteGroup(groupId)) send('toast', { message: 'Folder added to Favorites' });
              },
            },
        ...(state.listSpaces().length > 1
          ? [
              {
                label: 'Move to Space',
                submenu: state
                  .listSpaces()
                  .filter((s) => s.id !== space.id)
                  .map((s): MenuItemConstructorOptions => ({ label: s.name, click: () => state.moveGroupToSpace(groupId, s.id) })),
              },
            ]
          : []),
      ],
      x,
      y,
    );
  });
  router.handle('space:context-menu', ({ spaceId, x, y }) => {
    const spaces = state.listSpaces();
    const index = spaces.findIndex((s) => s.id === spaceId);
    const space = spaces[index];
    if (!space) return;
    // A space another window shows is that window's to change: from here it is only gone to.
    const shownBy = state.windowShowing(spaceId);
    if (shownBy !== null && shownBy !== cur()?.key) {
      popupAt([{ label: 'Show Its Window', click: () => state.activateSpace(spaceId) }], x, y);
      return;
    }
    popupAt(
      [
        { label: 'Rename…', click: () => send('ui:rename', { kind: 'space', id: spaceId }) },
        { label: 'Icon…', click: () => send('ui:space-icon', { spaceId }) },
        { label: 'Colour…', click: () => send('ui:space-colour', { spaceId }) },
        {
          label: 'Accent',
          submenu: [
            // Auto is the accent made from the space's colour (no setting of its own).
            { label: 'Auto', type: 'radio', checked: space.accent === null || space.accent === 'mono', click: () => state.setSpaceColours(spaceId, { accent: null }) },
            { type: 'separator' },
            ...ACCENTS.filter((acc) => acc !== 'mono').map((acc): MenuItemConstructorOptions => ({ label: acc[0]!.toUpperCase() + acc.slice(1), type: 'radio', checked: space.accent === acc, click: () => state.setSpaceColours(spaceId, { accent: acc }) })),
          ],
        },
        { type: 'separator' },
        { label: 'New Private Space', click: () => state.createSpace(undefined, true) },
        { type: 'separator' },
        {
          label: `Remove “${space.name}”…`,
          enabled: spaces.length > 1,
          click: () => {
            const count = space.itemIds.length;
            void confirmed(
              destroyQuestion({
                icon: 'trash',
                title: `Remove the space “${space.name}”?`,
                detail: `${count === 0 ? 'It has no tabs.' : count === 1 ? 'Its tab closes too.' : `Its ${count} tabs close too.`} Its favorites and bookmarks go to “${state.heirOf(spaceId)?.name ?? ''}”.`,
                deed: 'Remove Space',
              }),
              { at: 'space', spaceId },
            ).then((yes) => {
              if (yes) removeSpace(spaceId);
            });
          },
        },
      ],
      x,
      y,
    );
  });
  // The + of the spaces: a new space, or a private one (as ⇧ and a click make it).
  router.handle('space:add-menu', ({ x, y }) => {
    popupAt(
      [
        { label: 'New Space', click: () => state.createSpace() },
        { label: 'New Private Space', click: () => state.createSpace(undefined, true) },
      ],
      x,
      y,
    );
  });
  router.handle('pane:context-menu', ({ itemId, pane, x, y }) => {
    const space = state.getActiveSpace();
    const count = space.layout?.itemIds.length ?? 1;
    const item = state.getItem(itemId);
    popupAt(
      [
        // A page's bar is its address: the address menu comes first.
        ...(item?.kind === 'web' ? [...addressItems(item), { type: 'separator' as const }] : []),
        { label: 'Swap with Next Pane', enabled: count > 1, click: () => state.swapPanes(pane, (pane + 1) % count) },
        {
          label: 'Keep Only This Pane',
          enabled: count > 1,
          click: () => {
            state.activateItem(itemId);
            state.setLayout('single');
          },
        },
        { type: 'separator' },
        { label: 'Open in Its Own Window', enabled: state.getItem(itemId)?.kind === 'web', click: () => tabs.popout(itemId) },
        ...(state.getItem(itemId)?.kind === 'agent' ? [{ label: 'Open a Terminal Here, Beside', click: () => openCompanion(itemId) }] : []),
        { type: 'separator' },
        { label: 'Close Tab', click: () => void askToClose(itemId) },
      ],
      x,
      y,
    );
  });
  router.handle('sidebar:collapse-all', ({ collapsed }) => state.collapseAll(collapsed));
  /** Pauses <video>/<audio> in one tab (in an isolated world: a fixed script, no page data involved). */
  const pauseMedia = (itemId: string): Promise<boolean> => nowPlaying.command(itemId, { kind: 'pause' });
  router.handle('media:now', () => nowPlaying.now());
  router.handle('media:control', async ({ itemId, command }) => {
    if (state.getItem(itemId)?.kind !== 'web') return { done: false };
    return { done: await nowPlaying.command(itemId, command) };
  });
  router.handle('media:pause', async ({ itemId }) => {
    const targets = itemId ? [itemId] : state.listItems().filter((i): i is WebItem => i.kind === 'web' && i.audible && !i.muted).map((i) => i.id);
    let paused = 0;
    for (const id of targets) if (await pauseMedia(id)) paused += 1;
    return { paused };
  });
  router.handle('data:export', async () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const result = await saveDialog({ title: 'Export Mozel data', defaultPath: path.join(app.getPath('documents'), `Mozel-${stamp}.json`), filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (result.canceled || !result.filePath) return { path: null };
    const data = { app: 'mozel', version: 1, exportedAt: new Date().toISOString(), state: state.serialize(), settings: settings.get() };
    // Tabs and bookmarks are browsing data: the file is its owner's to read, like the profile it comes from.
    await writeFile(result.filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
    send('toast', { message: `Exported to ${path.basename(result.filePath)}` });
    return { path: result.filePath };
  });
  router.handle('data:import', async () => {
    const result = await openDialog({ title: 'Import Mozel data', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    const file = result.filePaths[0];
    if (result.canceled || !file) return { path: null };
    let parsed: { app?: unknown; state?: unknown; settings?: unknown };
    try {
      parsed = JSON.parse(await readFile(file, 'utf8')) as typeof parsed;
    } catch {
      throw new Error('That file is not JSON');
    }
    // Read the way a state file is read at start: what comes out is what Mozel itself would have written.
    // (A file that was exported under one of the app's former names is the same file.)
    const imported = typeof parsed.app === 'string' && ['mozel', 'muv', 'mimo'].includes(parsed.app) ? AppState.fromPersisted(parsed.state) : null;
    if (!imported) throw new Error('That file is not a Mozel export');
    const replace = await confirmed(
      destroyQuestion({
        icon: 'import',
        title: 'Replace everything with this export?',
        detail: 'Spaces, tabs, splits, folders, bookmarks, favorites and the settings for how Mozel looks and behaves are replaced. Agent presets, the update feed, your folders and the privacy switches stay as they are here.',
        note: 'Export first if you want a way back.',
        deed: 'Replace and Relaunch',
      }),
      { at: 'window' },
    );
    if (!replace) return { path: null };
    stateFrozen = true;
    await writeJsonFileAtomic(stateFile, imported.serialize());
    // How the app looks and behaves comes along, each value checked as a change from the
    // Settings page would be. Commands, the update feed and folders stay as they are on this
    // machine (settings-import.ts): a file from elsewhere does not decide those.
    const { patch } = importableSettings(parsed.settings);
    if (Object.keys(patch).length > 0) await settings.update(patch as Parameters<typeof settings.update>[0]).catch(() => undefined);
    app.relaunch();
    app.exit(0);
    return { path: file };
  });
  /** What a page's address offers on a right-click (the bar of its pane). */
  const addressItems = (web: WebItem): MenuItemConstructorOptions[] => [
        { label: 'Copy Address', enabled: Boolean(web?.url), click: () => void clipboard.writeText(web?.url ?? '') },
        {
          label: 'Copy as Markdown Link',
          enabled: Boolean(web?.url),
          click: () => {
            if (web?.url) void clipboard.writeText(markdownLink(itemTitle(web), web.url));
          },
        },
        {
          label: 'Paste and Go',
          click: () =>
            void clipboard.readText().then((raw) => {
              const text = raw.trim();
              if (text) openUrl(text, web?.id, false);
            }),
        },
        { type: 'separator' },
        {
          label: 'Bookmark This Page',
          enabled: Boolean(web?.url),
          click: () => {
            if (web?.url) bookmarkTab(web);
          },
        },
        {
          label: 'Add to Favorites',
          enabled: Boolean(web?.url),
          click: () => {
            if (web?.url) favoriteTab(web);
          },
        },
        {
          label: 'Save as PDF…',
          enabled: Boolean(web?.url),
          click: () => {
            if (web) void savePdf(web.id);
          },
        },
  ];

  router.handle('layout:set', ({ kind, itemIds, ratio }) => {
    tabs.setDragging(false);
    if (!state.setLayout(kind, itemIds ?? [], ratio) && kind !== 'single') throw new Error('Not enough items in this space for that layout');
  });
  router.handle('layout:ratio', ({ splitId, ratio }) => state.setSplitRatio(splitId, ratio));
  router.handle('layout:flip', ({ splitId }) => state.flipSplit(splitId));
  router.handle('layout:reset-ratios', () => state.resetLayoutRatios());
  router.handle('layout:divider-menu', ({ splitId, x, y }) => {
    Menu.buildFromTemplate([
      { label: 'Flip Split (columns ↔ rows)', click: () => state.flipSplit(splitId) },
      { label: 'Reset All Dividers to Half', click: () => state.resetLayoutRatios() },
    ]).popup({ ...inWindow(), x: Math.round(x * uiScale()), y: Math.round(y * uiScale()) });
  });
  router.handle('layout:assign', ({ pane, itemId }) => {
    tabs.setDragging(false);
    state.assignPane(pane, itemId);
  });
  router.handle('layout:remove-pane', ({ pane }) => {
    state.removePane(pane);
  });
  router.handle('layout:swap', ({ pane, withPane }) => {
    state.swapPanes(pane, withPane);
  });
  router.handle('layout:move-pane', ({ pane, toPane, zone }) => {
    tabs.setDragging(false);
    state.movePane(pane, toPane, zone);
  });
  router.handle('layout:drag', ({ active }) => tabs.setDragging(active));
  // A glide of the stage: its pages as pictures in the chrome page (sized in its points), hidden meanwhile, shown again
  // at their last places when it has ended.
  router.handle('layout:pictures', async ({ itemIds, peek }) => {
    const k = uiScale();
    const pictures = await tabs.pictures({ itemIds, peek });
    return { pictures: pictures.map((one) => ({ ...one, width: one.width / k, height: one.height / k })) };
  });
  router.handle('layout:picture-hide', ({ itemIds, hold }) => tabs.hidePictured(itemIds, hold === true));
  router.handle('layout:picture-show', () => tabs.showPictured());
  router.handle('layout:peek-hold', ({ rects }) => tabs.setPeekHold(rects.map((rect) => roundRect(scaleRect(rect)))));
  router.handle('layout:insert', ({ pane, itemId, zone }) => {
    tabs.setDragging(false);
    if (!state.insertPane(pane, itemId, zone)) throw new Error('Cannot add another pane here');
  });
  router.handle('ext:list', () => listExtensions());
  router.handle('ext:pick', async () => {
    const result = await openDialog({
      properties: ['openDirectory'],
      title: 'Add an unpacked extension',
      message: 'Choose the folder that contains manifest.json',
      buttonLabel: 'Inspect',
    });
    const dir = result.filePaths[0];
    if (result.canceled || !dir) return { summary: null };
    return { summary: await extensions.inspect(dir) };
  });
  router.handle('ext:add', ({ path: dir }) => extensions.add(dir));
  router.handle('ext:remove', ({ path: dir }) => extensions.remove(dir));
  router.handle('ext:enable', ({ path: dir, enabled }) => extensions.setEnabled(dir, enabled));
  /**
   * Where an extension's popup stands, in the window's own points: its top right corner 6 pt under the right end of the
   * bar, lined up with the bar's last button, as Chrome anchors a popup when its toolbar is hidden. The bar stands in
   * the window's top row right above the stage, its buttons 6 pt above the row's foot: the corner is the stage's top
   * right. Before the stage was ever measured, the window's top right.
   */
  const popupCorner = (): { x: number; y: number } => {
    const k = uiScale();
    const stage = tabs.stageBox() ?? { x: 0, y: 0, width: cur()?.win.getContentBounds().width ?? 0, height: 0 };
    return { x: stage.x + stage.width - PAGE_BAR_END * k, y: stage.y };
  };
  // An extension's button was pressed (its item in the menu bar's Extensions menu): its popup opens (the one it set for the tab in
  // front, else its manifest's) at `popupCorner`; without one the extension itself is told of the click.
  const pressExtension = async (dir: string): Promise<void> => {
    const id = extensions.idOf(dir);
    const set = id ? (await extensionApi.actions()).get(id)?.popup : undefined;
    const url = set ? extensions.pageUrl(dir, set) : set === '' ? null : extensions.popupUrl(dir);
    if (!url) {
      if (!id) throw new Error('This extension is not loaded');
      await extensionApi.click(id);
      return;
    }
    overlay.hide();
    extPopup.open(url, popupCorner());
  };
  router.handle('ext:popup-close', () => extPopup.close());
  // From the Chrome Web Store: fetched and verified first, then the user is asked with what it can do in front of them; nothing of it runs before the yes.
  router.handle('ext:store-install', async ({ id, itemId }, { sender }) => {
    fromChromePage(sender);
    const summary = await extensions.stage(id);
    const answer = await asker.ask(extensionQuestion(summary), itemId ? { at: 'address', itemId } : { at: 'window' }, { fromChrome: true });
    if (answer?.action !== 'add') {
      await extensions.discard(id);
      return { added: false };
    }
    await extensions.commit(id);
    send('toast', { message: `Added ${summary.name}` });
    return { added: true };
  });
  router.handle('ext:update', async (_payload, { sender }) => {
    fromChromePage(sender);
    return { updated: await extensions.update() };
  });
  router.handle('ext:accept-update', ({ path: dir }, { sender }) => {
    fromChromePage(sender);
    return extensions.acceptUpdate(dir);
  });
  // Newer versions of what came from the store: a while after the start, then once a day (Settings can turn it off).
  const updateExtensions = (): void => {
    if (settings.get().extensionUpdates) void extensions.update().catch((err: unknown) => console.warn('[extensions] update check failed:', err instanceof Error ? err.message : err));
  };
  const extensionUpdateStart = setTimeout(updateExtensions, 90_000);
  const extensionUpdateTimer = setInterval(updateExtensions, 24 * 60 * 60_000);
  app.on('before-quit', () => {
    clearTimeout(extensionUpdateStart);
    clearInterval(extensionUpdateTimer);
  });
  router.handle('pane:companion', ({ itemId }) => ({ itemId: openCompanion(itemId) }));
  router.handle('agent:pick-cwd', async () => {
    const result = await openDialog({ properties: ['openDirectory', 'createDirectory'], title: 'Working directory' });
    return { path: result.canceled ? null : (result.filePaths[0] ?? null) };
  });
  router.handle('term:paste-ack', () => undefined);
  router.handle('term:open-path', ({ sessionId, path: rawPath }) => openPathFromTerminal(sessionId, rawPath));
  router.handle('term:cwd', ({ sessionId, cwd }) => pty.setCwd(sessionId, cwd));
  router.handle('layout:panes', ({ panes }) =>
    tabs.setPanes(panes.map((p) => ({ itemId: p.itemId, ...roundRect(scaleRect(p)) }))),
  );

  router.handle('site:info', ({ itemId }) => tabs.siteInfo(itemId, permissionsFor));
  const darkSite = async (host: string, on: boolean): Promise<void> => {
    const bare = host.toLowerCase().replace(/^www\./, '');
    const current = settings.get().darkSites;
    const next = on ? [...new Set([...current, bare])] : current.filter((h) => h !== bare);
    await settings.update({ darkSites: next });
    tabs.refreshDark();
    send('settings:changed', settings.get());
  };
  router.handle('site:dark', ({ host, on }) => darkSite(host, on));
  // The site button of a page's bar: a menu under the button (a card would stand under the page's own view, which lies
  // above the chrome): the origin, the connection, the trackers, the remembered permissions, and three actions.
  router.handle('site:menu', ({ itemId, x, y }) => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'web' || !item.url) return;
    const info = tabs.siteInfo(itemId, permissionsFor);
    let host = '';
    try {
      host = new URL(info.origin).hostname;
    } catch {
      /* no origin */
    }
    const said = (label: string): MenuItemConstructorOptions => ({ label, enabled: false });
    popupAt(
      [
        said(info.origin || 'No origin'),
        said(info.secure ? 'Connection Encrypted (HTTPS)' : 'Connection Not Encrypted'),
        said(info.blockingOff ? 'Trackers Allowed on This Site' : `Trackers Blocked: ${info.blocked}`),
        ...(host
          ? [
              { type: 'separator' as const },
              {
                label: info.blockingOff ? 'Block Trackers on This Site Again' : 'Allow Trackers on This Site (Reloads)',
                click: () => {
                  // Reloaded once the list knows.
                  void blocker.setAllowed(host.toLowerCase(), !info.blockingOff).then(() => tabs.reload(itemId));
                },
              },
              { label: 'Force Dark on This Site', type: 'checkbox' as const, checked: info.dark, click: () => void darkSite(host, !info.dark) },
            ]
          : []),
        { type: 'separator' },
        ...(info.permissions.length === 0
          ? [said('No Remembered Permissions')]
          : [...info.permissions.map((p) => said(`${p.permission}: ${p.allowed ? 'Allowed' : 'Blocked'}`)), { label: 'Forget Decisions for This Site', click: () => broker.resetOrigin(info.origin) }]),
      ],
      x,
      y,
    );
  });
  /**
   * The folder boards are kept in (Settings › Terminal, else Mozel's own `notes` folder in the profile). Notes written
   * by older builds stay there as Markdown files, and the folder keeps its name on disk so that nothing the user wrote
   * moves.
   */
  const notesDir = (): string => settings.get().notesDir ?? path.join(userData, 'notes');
  /** A board: a file in that folder (shared/board.ts), opened as a board tab (components/board-pane.ts). */
  const createBoard = async (): Promise<string> => {
    const dir = notesDir();
    await mkdir(dir, { recursive: true });
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const base = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}`;
    let name = `${base}.board`;
    for (let i = 2; existsSync(path.join(dir, name)); i += 1) name = `${base} (${i}).board`;
    const file = path.join(dir, name);
    await writeFile(file, serializeBoard(emptyBoard()), { flag: 'wx' });
    await writeFile(path.join(dir, companionOf(name)), boardCompanion(emptyBoard(), name.replace(/\.board$/, '')));
    const project = state.landingProject();
    const item = state.createBoardItem({ path: file, title: name.replace(/\.board$/, '') });
    state.landByMode(item.id, project);
    return item.id;
  };
  router.handle('board:new', async () => ({ itemId: await createBoard() }));
  /**
   * Board tabs closed a moment ago, by their file: a tab closed inside the 400 ms its board waits before it writes (Close Tab
   * in the menu closes it here at once) sends that last write after its item is gone, and it is taken for a while.
   */
  const closedBoards = new Map<string, string>();
  // A board's file, whole: only a board tab's own file is read or written, never a path the page names.
  const boardOf = (itemId: string): BoardItem => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'board' || !BOARD_FILE.test(item.path)) throw new Error('That board is gone');
    return item;
  };
  router.handle('board:read', async ({ itemId }) => ({ text: await readFile(boardOf(itemId).path, 'utf8') }));
  router.handle('board:write', async ({ itemId, text }) => {
    const closed = closedBoards.get(itemId);
    const item = closed !== undefined && BOARD_FILE.test(closed) && state.getItem(itemId) === undefined ? { path: closed } : boardOf(itemId);
    await writeFile(item.path, text, 'utf8');
    // Its companion for people and AI agents (`X.board.md`, shared/board-ai.ts), written beside it with each save.
    const read = parseBoard(text);
    if (!read.problem) await writeFile(companionOf(item.path), boardCompanion(read.board, boardName(item.path))).catch((error: unknown) => console.warn('[board] the companion could not be written:', error instanceof Error ? error.message : error));
  });
  // A board's file is watched while its tab is open: what another program writes into it (a script, git) comes up on
  // the board, and a file that is no board any more says so there. The folder is watched, not the file: a program that
  // writes by replacing the file would leave a watcher on the old one deaf.
  const boardWatchers = new Map<string, FSWatcher>();
  /** The board tabs of the last look, by their file: one that is gone now goes to `closedBoards` for 10 s. */
  const boardFiles = new Map<string, string>();
  const watchBoards = (): void => {
    const live = new Map(state.listItems().filter((item): item is BoardItem => item.kind === 'board').map((item) => [item.id, item]));
    for (const [itemId, file] of boardFiles) {
      if (live.has(itemId)) continue;
      boardFiles.delete(itemId);
      closedBoards.set(itemId, file);
      setTimeout(() => closedBoards.delete(itemId), 10_000).unref();
    }
    for (const [itemId, item] of live) boardFiles.set(itemId, item.path);
    for (const [itemId, watcher] of boardWatchers) {
      if (live.has(itemId)) continue;
      watcher.close();
      boardWatchers.delete(itemId);
    }
    for (const [itemId, item] of live) {
      if (boardWatchers.has(itemId)) continue;
      try {
        const name = path.basename(item.path);
        const watcher = watch(path.dirname(item.path), (_event, changed) => {
          if (changed === null || changed.toString() === name) send('board:changed', { itemId });
        });
        watcher.on('error', () => undefined);
        boardWatchers.set(itemId, watcher);
      } catch {
        // A folder that is gone cannot be watched: the board says so when it is read.
      }
    }
  };
  state.on('change', watchBoards);
  watchBoards();
  // Settings › Terminal: the boards folder (and older notes) opened in Finder, so that the user knows where they are.
  router.handle('notes:show', async () => {
    const dir = notesDir();
    await mkdir(dir, { recursive: true });
    const problem = await shell.openPath(dir);
    if (problem) throw new Error(problem);
  });
  /** The page's answer to "write what changed a moment ago" (asked before the app goes, further down). */
  router.handle('boards:kept', ({ left }) => cur()?.kept?.(left));
  router.handle('little:info', ({ itemId }) => {
    const item = state.getItem(itemId);
    const url = item?.kind === 'web' ? item.url : '';
    return { title: item ? itemTitle(item) : '', url, host: url ? displayHost(url) : '' };
  });
  // The iOS Simulator beside the conversation: Xcode's own xcrun, on the Mac only. (`MOZEL_XCRUN` names another program
  // in its place: tests never reach the Mac's own simulators.)
  const simulator = new Simulator({ program: () => (process.platform !== 'darwin' ? Promise.resolve(null) : findProgram(process.env['MOZEL_XCRUN'] || 'xcrun')), environment: agentEnvironment });
  router.handle('simulator:devices', () => simulator.devices());
  // A conversation's recordings: how many steps each turn has, one step, a turn's saved as an animated PNG where the user says.
  router.handle('recording:counts', ({ threadId }) => recordings.counts(threadId));
  router.handle('recording:step', ({ threadId, turnId, n }) => recordings.step(threadId, turnId, n));
  router.handle('recording:save', async ({ threadId, turnId }) => {
    const title = (agents.thread(threadId)?.title ?? 'A conversation').replace(/[/\\:*?"<>|]+/g, ' ').slice(0, 80).trim() || 'A conversation';
    const chosen = await saveDialog({ defaultPath: path.join(app.getPath('downloads'), `Steps of ${title}.png`), filters: [{ name: 'Animated PNG', extensions: ['png'] }] });
    if (chosen.canceled || !chosen.filePath) return { path: null };
    await writeFile(chosen.filePath, await recordings.animation(threadId, turnId));
    return { path: chosen.filePath };
  });
  router.handle('simulator:frame', ({ udid }) => simulator.frame(udid));
  router.handle('simulator:boot', ({ udid }) => simulator.boot(udid));
  router.handle('conversation:window', ({ itemId }) => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'agent') throw new Error('Only a conversation opens in a window of its own');
    sideWindows.show('conversation', itemId, item.title);
  });
  router.handle('review:window', ({ taskId }) => {
    const task = tasks.get(taskId);
    if (!task || task.archivedAt !== null) throw new Error('That task is no longer there');
    sideWindows.show('review', taskId, task.title);
  });
  // What a review's own window hands to the main window: the tab comes to the front there first.
  router.handle('review:in-main', ({ what, itemId, text }) => {
    if (itemId !== undefined) {
      if (!state.getItem(itemId)) return;
      state.activateItem(itemId);
    }
    front();
    send('review:handed', { what, ...(itemId !== undefined ? { itemId } : {}), ...(text !== undefined ? { text } : {}) });
  });
  // A terminal moves to a window of its own, and back (closing that window brings it back too).
  router.handle('terminal:window', ({ itemId }) => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal') throw new Error('Only a terminal moves to a window of its own');
    sideWindows.show('terminal', itemId, item.title);
  });
  router.handle('terminal:back', ({ itemId }) => {
    sideWindows.close('terminal', itemId);
    if (state.getItem(itemId)?.kind !== 'terminal') return;
    state.activateItem(itemId);
    front();
  });
  router.handle('terminal:outside', () => sideWindows.items('terminal'));
  // What the window hands to the main window: its tab comes to the front there, and the main page opens the drawer.
  router.handle('conversation:in-main', ({ itemId, what, threadId, turnId }) => {
    if (state.getItem(itemId)?.kind !== 'agent') return;
    state.activateItem(itemId);
    front();
    send('conversation:handed', { itemId, what, ...(threadId ? { threadId } : {}), ...(turnId !== undefined ? { turnId } : {}) });
  });
  router.handle('little:keep', ({ itemId }) => {
    little.keep(itemId);
    if (state.getItem(itemId)) {
      tabs.popin(itemId, false);
      state.activateItem(itemId);
      front();
    }
  });
  router.handle('little:copy', ({ itemId }) => {
    const item = state.getItem(itemId);
    if (item?.kind === 'web') void clipboard.writeText(item.url);
  });
  router.handle('little:close', ({ itemId }) => little.close(itemId));
  router.handle('external:open', ({ url }) => openExternal(url));
  // A run from source cannot make itself the default; the first-run suite stands in for macOS's answer
  // (MOZEL_TEST_DEFAULT_BROWSER=stand-in: a press makes it so, and nothing is asked of macOS).
  let standInDefault = false;
  router.handle('app:default-browser', ({ set }) => {
    if (!app.isPackaged && process.env['MOZEL_TEST_DEFAULT_BROWSER'] === 'stand-in') {
      if (set) standInDefault = true;
      return { isDefault: standInDefault, packaged: true };
    }
    if (set && app.isPackaged) {
      app.setAsDefaultProtocolClient('http');
      app.setAsDefaultProtocolClient('https');
    }
    return { isDefault: app.isDefaultProtocolClient('http') && app.isDefaultProtocolClient('https'), packaged: app.isPackaged };
  });
  router.handle('app:show-logs', () => shell.showItemInFolder(crash.file));
  // The notices the build carries: beside the archive in a packaged app (scripts/package.mjs), in dist/ from source.
  router.handle('app:show-licences', () => {
    const notices = app.isPackaged ? path.join(process.resourcesPath, 'THIRD_PARTY_NOTICES.md') : path.join(app.getAppPath(), 'dist', 'THIRD_PARTY_NOTICES.md');
    return openPathFrom(path.dirname(notices), notices);
  });
  router.handle('app:perf', () => perfReport());
  router.handle('perf:mark', ({ name }) => mark(name));
  // The feed is read by Mozel first (what version is on its way, docs/RELEASE.md), then by Squirrel: https only, once a check.
  const fetchFeed = async (url: string): Promise<unknown> => {
    const response = await net.fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`feed answered ${response.status}`);
    return response.json();
  };
  const standIn = process.env['MOZEL_UPDATER'] ? { file: process.env['MOZEL_UPDATER'], ...(process.env['MOZEL_UPDATER_FEED'] ? { latest: process.env['MOZEL_UPDATER_FEED'] } : {}) } : undefined;
  // A developer's feed for this run (an alpha's, docs/RELEASE.md): read here only, never from a page or a setting.
  const overrideFeed = process.env['MOZEL_UPDATE_FEED'] ?? null;
  const updater = new Updater({
    notify: (message) => send('toast', { message }),
    onStatus: (status) => send('update:status', status),
    version: app.getVersion(),
    stableFeed,
    overrideFeed,
    forgetAlphaFeed: () => void settings.forgetAlphaFeed().catch(() => undefined),
    fetchFeed,
    ...(standIn ? { standIn } : {}),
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
  router.handle('terminal:pick-dir', async () => {
    const result = await openDialog({ properties: ['openDirectory', 'createDirectory'], title: 'Start new terminals in' });
    return { path: result.canceled ? null : (result.filePaths[0] ?? null) };
  });
  router.handle('notes:pick-dir', async () => {
    const result = await openDialog({ properties: ['openDirectory', 'createDirectory'], title: 'Boards folder' });
    const chosen = result.canceled ? null : (result.filePaths[0] ?? null);
    if (chosen) await settings.update({ notesDir: chosen });
    return { path: chosen };
  });
  router.handle('site:reset', ({ origin }) => broker.resetOrigin(origin));
  router.handle('nav:print', ({ itemId }) => tabs.print(itemId));
  router.handle('nav:zoom', ({ itemId, action }) => tabs.zoom(action === 'reset' ? null : action === 'in' ? 0.5 : -0.5, itemId));

  router.handle('find:start', ({ itemId, text, forward, findNext }) => tabs.find(itemId, text, forward, findNext));
  router.handle('find:stop', ({ itemId, action }) => tabs.stopFind(itemId, action));

  router.handle('history:search', ({ query, limit }) => history.search(query, limit));
  router.handle('history:remove', ({ url }) => history.remove(url));
  router.handle('history:clear', () => history.clear());
  // What stands on the stage while a page is on its way: the title the address had when it was visited or bookmarked,
  // and its site's icon. Read from this Mac's own history and icons; nothing is asked of the site.
  router.handle('history:known', ({ url }) => {
    const marked = state.listBookmarks().find((one) => one.url === url);
    return { title: marked?.title || history.get(url)?.title || '', icon: marked?.favicon ?? siteIcons.of(url) ?? null };
  });
  router.handle('input:keyed', () => asker.keyDriven());

  const suggester = new Suggester((url, init) => serviceSession().fetch(url, init));
  const withSiteIcon = (result: PaletteResult): PaletteResult => {
    if (result.favicon) return result;
    const action = result.action;
    const icon =
      action.kind === 'url'
        ? siteIcons.of(action.url)
        : action.kind === 'item'
          ? ((one) => (one?.kind === 'web' ? (one.favicon ?? (one.url ? siteIcons.of(one.url) : undefined)) : undefined))(state.getItem(action.itemId))
          : undefined;
    return icon ? { ...result, favicon: icon } : result;
  };
  router.handle('palette:suggest', async ({ query }) => {
    // Suggestions are always asked for (docs/decisions/0011-google-search.md), except in a private space: what is typed
    // there is not sent anywhere before the user presses Enter.
    if (state.getActiveSpace().private) return { query, suggestions: [] };
    return { query, suggestions: await suggester.suggest(SEARCH_ENGINE, query) };
  });
  router.handle('palette:query', async ({ query, mode }, { sender }) => {
    // What ⌘T's field holds, kept for the next ⌘T in this space until something is run from it or Escape puts it away.
    if (mode === 'new' && overlay.showing('new') && sender === windows.ofContents(sender)?.parts?.overlay.webContents) {
      const spaceId = state.getActiveSpace().id;
      if (query.trim() === '') paletteDrafts.delete(spaceId);
      else paletteDrafts.set(spaceId, query);
    }
    // What T3 found in its threads for the words (its own search, decision 0015 F17), asked while the rest is gathered.
    const t3Said = t3 && t3.whyNot() === null && mode === 'new' && query.trim().length >= 2 && !state.getActiveSpace().private ? await t3.search(query).then((hits) => hits.filter((hit) => hit.line !== null).slice(0, 4).map((hit) => ({ threadId: hit.threadId, title: hit.line!.title, snippet: hit.snippet })), () => []) : [];
    const answer = paletteAnswer(query, mode, {
      t3Said,
      items: state.getActiveSpace().itemIds.map((itemId) => state.getItem(itemId)).filter((x): x is NonNullable<typeof x> => x !== undefined),
      lastActive: (itemId) => state.lastActiveAt(itemId),
      quickChats: state.getActiveSpace().itemIds.filter((itemId) => { const one = state.getItem(itemId); return one?.kind === 'agent' && one.quick === true; }),
      activeItemId: state.getActiveItem()?.id ?? null,
      favorites: [...state.listFavorites()],
      bookmarks: [...state.listBookmarks()],
      splits: state.getActiveSpace().splits.map((sp) => ({ id: sp.id, name: sp.name, titles: sp.itemIds.map((id) => state.getItem(id)?.title || 'Tab') })),
      closed: state.listClosed(),
      credentials: (() => {
        const active = state.getActiveItem();
        return active?.kind === 'web' ? passwords.forPageKnown(pageUrlOf(active.id)).filter((match) => match.exact).length : 0;
      })(),
      history: (q, limit) => history.search(q, limit),
      hosts: (prefix) => history.hostsStartingWith(prefix),
      // What was said in the conversations of this space (a conversation is a tab; another space's are not offered here, like its tabs).
      // A settled conversation has no tab: it is offered where its project has a folder, and comes back when taken.
      said: (q, limit) => {
        const here = new Set(state.getActiveSpace().itemIds);
        const roots = new Set(state.getActiveSpace().groups.map((group) => group.root));
        return agents
          .search(q, limit * 3)
          .map((hit) => {
            const settled = agents.thread(hit.threadId)?.settled != null && roots.has(tasks.ofThread(hit.threadId)?.root ?? '');
            return { itemId: state.findAgentItem(hit.threadId)?.id ?? '', title: hit.title, entry: hit.entry, line: hit.line, ...(settled ? { settled: hit.threadId } : {}) };
          })
          .filter((hit) => here.has(hit.itemId) || hit.settled !== undefined)
          .slice(0, limit);
      },
      suggestions: !state.getActiveSpace().private,
      searchTemplate: settings.get().searchTemplate,
      // The user's own scripts for the project of the conversation in front (its task's project, or its folder).
      scripts: (() => {
        const active = state.getActiveItem();
        if (active?.kind !== 'agent') return undefined;
        const root = tasks.ofThread(active.threadId)?.root ?? active.cwd;
        const list = settings.get().ownScripts.filter((script) => script.root === root).map(({ id, name, command }) => ({ id, name, command }));
        return list.length > 0 ? { project: path.basename(root), list } : undefined;
      })(),
    });
    // Each row of a site wears the site's icon where one was seen: an open tab its own, an address its site's.
    return { ...answer, results: answer.results.map((result) => withSiteIcon(result)) };
  });
  router.handle('palette:run', ({ action, mode }) => {
    dropPaletteDraft();
    runPaletteAction(action, mode);
  });
  // Escape: put away on purpose, so its text goes (a click elsewhere, another app or ⌘T again keeps it).
  router.handle('palette:close', () => {
    dropPaletteDraft();
    overlay.hide();
  });
  router.handle('palette:size', ({ height }, { sender }) => windows.ofContents(sender)?.parts?.overlay.setHeight(height));
  router.handle('palette:show', ({ mode, query }) => showPalette(mode, query));

  router.handle('nav:back', ({ itemId }) => tabs.back(itemId));
  router.handle('nav:forward', ({ itemId }) => tabs.forward(itemId));
  router.handle('nav:reload', ({ itemId }) => tabs.reload(itemId));
  router.handle('nav:stop', ({ itemId }) => tabs.stop(itemId));

  router.handle('layout:bounds', (rect) => {
    const bounds = roundRect(scaleRect(rect));
    state.setStageBox(rect.width, rect.height);
    tabs.setBounds(bounds);
    cur()?.parts?.overlay.setBounds(bounds);
    // The tab's view moved: the list under its field would stand where the field was.
    autofill?.hideList();
  });
  router.handle('layout:panel', ({ panel }) => tabs.setPanel(panel !== null));

  // Questions. The chrome page asks its own and says where things stand; only an ask view says what was answered.
  const fromChromePage = (sender: WebContents): void => {
    if (windows.ofContents(sender)?.win.webContents.id !== sender.id) throw new Error('Rejected: not the chrome page');
  };
  router.handle('ask:open', ({ question, about, still }, { sender }) => {
    fromChromePage(sender);
    return asker.ask(question, about, { still, fromChrome: true });
  });
  // (Each runs as the window the page or ask view is part of: its own Asker answers.)
  router.handle('ask:located', ({ id, geometry }, { sender }) => {
    fromChromePage(sender);
    cur()?.parts?.asker.located(id, geometry);
  });
  router.handle('ask:ready', (_request, { sender }) => {
    if (askViews.get(sender.id)?.markReady()) cur()?.parts?.asker.ready(sender.id);
  });
  router.handle('ask:measured', ({ id, width, height }, { sender }) => cur()?.parts?.asker.measured(sender.id, id, { width, height }));
  router.handle('ask:answer', ({ id, action, remember, byKey }, { sender }) => cur()?.parts?.asker.answered(sender.id, id, action, remember, byKey));


  router.handle('download:show', ({ id }) => downloads.show(id));
  router.handle('download:cancel', ({ id }) => downloads.cancel(id));

  router.handle('term:attach', ({ sessionId }) => pty.attach(sessionId));
  router.handle('term:detach', ({ sessionId }) => pty.detach(sessionId));
  router.handle('term:history', ({ sessionId, rows }) => pty.paneHistory(sessionId, rows));
  router.handle('term:edit-state', ({ sessionId }) => pty.editState(sessionId));
  router.handle('term:prompt-jump', ({ sessionId, back, prompts }) => pty.jumpPrompt(sessionId, back, prompts));
  router.handle('term:write', ({ sessionId, data }) => {
    // The user types in a terminal lent to an agent: it is the user's again until they hand it back (what the terminal
    // answers to its program is no typing).
    const lend = lentTerminals.get(sessionId);
    if (lend && !lend.paused && !terminalAnswer(data)) {
      lend.paused = true;
      pty.setLent(sessionId, lend.threadId, true);
    }
    pty.write(sessionId, data);
  });
  router.handle('terminal:lent-menu', ({ sessionId, x, y }) => {
    const lend = lentTerminals.get(sessionId);
    if (!lend) return;
    const title = agents.thread(lend.threadId)?.title ?? 'the conversation';
    popupAt(
      [
        ...(lend.paused ? [{ label: 'Hand It Back to the Agent', sublabel: `“${title}” may type here again`, click: () => {
          const now = lentTerminals.get(sessionId);
          if (!now) return;
          now.paused = false;
          pty.setLent(sessionId, now.threadId, false);
        } }] : []),
        { label: 'Take It Back', sublabel: `“${title}” no longer reads or types here`, click: () => lendTerminal(sessionId, null) },
      ],
      x,
      y,
    );
  });
  router.handle('term:reply', async ({ sessionId, text, ai }) => {
    // The reply strip answers an AI: if the shell prompt is what waits there now, the words must not run as a command.
    if (ai && (await pty.identify(sessionId, true)) === null) throw new Error('No AI is running in that session any more');
    pty.reply(sessionId, text);
  });
  router.handle('term:resize', ({ sessionId, cols, rows }) => pty.resize(sessionId, cols, rows));
  router.handle('term:kill', ({ sessionId }) => pty.kill(sessionId));
  router.handle('term:split', ({ itemId, paneId, side }) => ({ paneId: splitTerminal(itemId, paneId ?? null, side) }));
  router.handle('term:pane-close', async ({ itemId, paneId }) => ({ closed: await closeTerminalPane(itemId, paneId) }));
  router.handle('term:pane-focus', ({ itemId, paneId }) => {
    const item = state.getItem(itemId);
    const panes = item?.kind === 'terminal' ? withFocus(item, paneId) : null;
    if (panes) state.updateItem<TerminalItem>(itemId, { panes });
  });
  router.handle('term:pane-ratio', ({ itemId, splitId, ratio }) => {
    const item = state.getItem(itemId);
    const panes = item?.kind === 'terminal' ? withRatio(item, splitId, ratio) : null;
    if (panes) state.updateItem<TerminalItem>(itemId, { panes });
  });
  // The strip of a tab's shells: one more, the way they are shown, one moved along it.
  router.handle('term:new-shell', ({ itemId }) => ({ paneId: addShell(itemId) }));
  router.handle('term:shells-view', ({ itemId, view }) => showShells(itemId, view));
  router.handle('term:shell-move', ({ itemId, paneId, index }) => {
    const item = state.getItem(itemId);
    const panes = item?.kind === 'terminal' ? withMoved(item, paneId, index) : null;
    if (panes) state.updateItem<TerminalItem>(itemId, { panes });
  });
  // A program in a pane named its terminal: its own shell takes the name (the strip and the bar read it), not the tab,
  // which follows its own terminal. Only a pane's session, never the tab's own or one of no tab.
  router.handle('term:pane-title', ({ sessionId, title }) => {
    const item = state.findTerminalOf(sessionId);
    if (!item || item.sessionId === sessionId || paneOfSession(item, sessionId) === null) return;
    pty.rename(sessionId, title);
  });
  router.handle('term:in-view', ({ sessionIds }, { sender }) => {
    const chrome = windows.ofContents(sender);
    if (chrome) sessionsInView.set(chrome.key, new Set(sessionIds));
  });
  router.handle('term:tmux', () => ({ available: findTmux() !== null, path: findTmux() }));
  router.handle('git:status', async ({ cwd }) => {
    if (!path.isAbsolute(cwd)) return { root: null, files: [], unfiltered: [] };
    const root = await gitRoot(cwd);
    return { root, ...(root ? await gitStatus(root) : { files: [], unfiltered: [] }) };
  });
  router.handle('git:diff', async ({ cwd, path: file, untracked }) => {
    if (!path.isAbsolute(cwd) || file.split('/').includes('..')) return { diff: '' };
    const root = await gitRoot(cwd);
    return { diff: root ? await gitDiff(root, file, untracked) : '' };
  });
  router.handle('term:list', () => pty.list());

  router.handle('agent:create', ({ presetId, command, cwd, title, open }) => {
    if (open === false) {
      const preset = presetById(presetId);
      const session = pty.create({ preset, cwd: cwd ?? terminalCwd(), title, command });
      return { sessionId: session.id, itemId: null };
    }
    const item = createTerminal(presetId, { cwd, title, command });
    return { sessionId: item.sessionId, itemId: item.id };
  });
  router.handle('agent:rename', ({ sessionId, title }) => {
    pty.rename(sessionId, title);
    const item = state.findTerminalItem(sessionId);
    if (item) state.updateItem<TerminalItem>(item.id, { title });
  });
  router.handle('agent:presets', () => settings.presets());

  // ----- tasks ------------------------------------------------
  router.handle('task:list', () => [...tasks.list(), ...t3Tasks()]);
  router.handle('task:context', async ({ cwd }) => {
    // The folder the user chose; else where the tab in front is; else the project of the last task.
    // The tab of a task stands for its project, not for its own worktree: the next task starts
    // from the project's branch, not from on top of this one.
    const front = state.getActiveItem();
    const frontFolder = front?.kind === 'terminal' ? (tasks.ofSession(front.sessionId)?.root ?? pty.get(front.sessionId)?.cwd) : front?.kind === 'agent' ? (tasks.ofThread(front.threadId)?.root ?? front.cwd) : undefined;
    const folder = cwd && path.isAbsolute(cwd) ? cwd : (frontFolder || terminalCwd() || tasks.list()[0]?.root || null);
    const facts = folder ? await repoFacts(folder) : null;
    return {
      folder,
      repository: facts !== null,
      branch: facts?.branch ?? null,
      canIsolate: Boolean(facts?.head),
      presets: settings.presets().filter((preset) => preset.kind === 'agent' && preset.command.trim() !== ''),
      scratch: scratchDir,
      last: tasks.lastStart(),
    };
  });
  router.handle('task:scratch', async () => ({ folder: await tasks.scratch() }));
  router.handle('task:branches', async ({ folder }) => ({ list: path.isAbsolute(folder) ? await listBranches(folder, 'mozel') : [] }));
  // The desk's shelf: each project's card says its branch, or that it is no Git repository.
  router.handle('task:shelf', async ({ roots }) =>
    Promise.all(
      roots.filter((root) => path.isAbsolute(root)).map(async (root) => {
        const facts = await repoFacts(root).catch(() => null);
        return { root, repository: facts !== null, branch: facts?.branch ?? null };
      }),
    ),
  );
  router.handle('task:fetch-branch', async ({ folder, branch }) => {
    const root = path.isAbsolute(folder) ? await gitRoot(folder) : null;
    if (!root) return { ok: false as const, message: 'Not a Git repository' };
    // `git fetch origin <branch>` brings origin/<branch> up to date; the task starts from that.
    return (await fetchOrigin(root, branch)) ? { ok: true as const, ref: `origin/${branch}` } : { ok: false as const, message: `The branch ${branch} could not be fetched from origin` };
  });
  router.handle('task:create', async ({ prompt, presetId, cwd, isolation, start, onTop, images, from, race, issue, title, agent, host }) => {
    // A new conversation is a thread of T3's (docs/decisions/0015-engine-to-t3.md), begun with these words on the agent
    // chosen (Claude's or Codex's instance in T3; T3's default otherwise), its model where T3 offers it, else T3's own
    // default; in a project T3 knows, or T3's "No project" for a quick chat. A race tags each thread with its id; a
    // stack is a worktree from the other thread's branch; one that begins at a time is T3's scheduled task, run once.
    void issue;
    if (start?.after !== undefined) {
      // The host the task was asked of (an Orca project's desk names Orca), else the one that starts conversations: a
      // host without scheduled tasks says so in its own name, never in T3 Code's.
      const link = host !== undefined ? hosts.get(host) : hosts.launcher();
      const why = link ? link.whyNot() : NO_HOST_WORDS;
      if (!link || why !== null) throw new Error(why ?? 'The host could not be reached');
      if (link !== t3) throw new Error(`${link.name} keeps no task that begins at a time: start it now, or keep it for later`);
      const project = cwd === scratchDir || cwd.startsWith(scratchDir + path.sep) ? null : t3.projectOfRoot(cwd);
      if (!project) throw new Error('T3 Code does not know this project: add it in T3 Code first');
      const preset = settings.presets().find((one) => one.id === presetId);
      const driver = preset ? driverOf(preset) : null;
      const own = agent?.hostId === 't3' ? agent : null;
      const made = await t3.upsertScheduledTask({ title: (title ?? titleFromPrompt(prompt)).slice(0, 80) || 'Task', prompt, enabled: true, schedule: { type: 'once', runAt: new Date(start.after).toISOString() }, projectId: project.id, workspaceStrategy: isolation === 'worktree' ? { type: 'worktree', baseRef: from ?? 'HEAD' } : { type: 'root' }, modelSelection: { instanceId: own?.instanceId ?? (driver === 'codex' ? 'codex' : 'claudeAgent'), model: own?.model ?? start.model ?? 'default', options: [] }, runtimeMode: start.access ? MODE_OF_ACCESS[start.access] : 'full-access', interactionMode: start.plan ? 'plan' : 'default' });
      return { taskId: made, note: `It begins at ${new Date(start.after).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })} as a scheduled task of T3 Code’s (its Scheduled tasks page lists it).` };
    }
    const threadId = await launchInT3({ prompt, presetId, cwd, isolation, from, onTop, start, images, ...(agent ? { agent } : {}), ...(host ? { host } : {}), ...(title ? { title } : {}), ...(race ? { tags: [`race:${race}`] } : {}) });
    // Where the desk begins next time: this start's agent, place, leave and plan. A task behind is not a choice to
    // keep.
    if (cwd !== scratchDir && !cwd.startsWith(scratchDir + path.sep)) tasks.rememberStart({ presetId, isolation, access: start?.access ?? null, plan: start?.plan === true, model: start?.model ?? null, agent: agent ?? null });
    return { taskId: threadId };
  });
  // A stacked task, once the one below has landed: moved onto the base below, and its pull request pointed there.
  router.handle('task:bring-base', async ({ taskId }) => {
    const result = await tasks.bringBase(taskId);
    if (result.ok || result.conflicts.length === 0) return { ok: result.ok, message: result.message };
    const task = tasks.get(taskId);
    // A conflict goes to the task's own agent, in its conversation: it has the files and knows what it meant.
    if (task?.threadId && agents.thread(task.threadId)) {
      const sent = await agents.send(task.threadId, { text: baseConflictWords(task.base ?? 'the base', result.conflicts) }).then(() => true, () => false);
      if (sent) return { ok: true, message: `${result.message}: its agent was asked to put them together` };
    }
    await tasks.giveUpBase(taskId);
    return { ok: false, message: `${result.message} (taken back): put them together by hand` };
  });
  router.handle('task:restack', async ({ taskId }) => {
    const result = await tasks.restack(taskId);
    const task = tasks.get(taskId);
    if (!result.ok || !task?.pull || !task.branch || !task.base) return result;
    const pointed = await pulls.retarget(task.folder, task.branch, task.base);
    if (!pointed.ok) return { ok: true, message: `${result.message}; its pull request still points at the task below: ${pointed.message}` };
    tasks.setPull(taskId, pointed.pr);
    return { ok: true, message: `${result.message}, and its pull request with it` };
  });
  router.handle('task:changes', ({ taskId, fresh }) => tasks.changes(taskId, fresh === true));
  router.handle('task:diff', async ({ taskId, path: file, untracked, ignoreSpace, sinceHead }) => ({ diff: file.split('/').includes('..') ? '' : await tasks.diff(taskId, file, untracked, ignoreSpace === true, sinceHead === true) }));
  // The review's reading aids: commit by commit, a search through every changed file, what was looked at.
  router.handle('task:commits', ({ taskId }) => tasks.commits(taskId));
  router.handle('task:commit-diff', async ({ taskId, sha, path: file, ignoreSpace }) => ({ diff: file.split('/').includes('..') ? '' : await tasks.commitDiff(taskId, sha, file, ignoreSpace === true) }));
  router.handle('task:search', ({ taskId, query }) => tasks.search(taskId, query));
  router.handle('task:viewed', ({ taskId, path: file, hash }) => tasks.setViewed(taskId, file, hash));
  /**
   * Before a task's commit or push: what looks like a key or a token in what it would take is named (file and line,
   * never the value), and the user says whether it goes all the same. The keyboard starts on Cancel.
   */
  const secretsAllowed = async (taskId: string, what: 'commit' | 'push', files?: readonly string[]): Promise<boolean> => {
    const found = await tasks.secretsBefore(taskId, what, files).catch(() => []);
    if (found.length === 0) return true;
    const many = found.length === 1 ? 'A line looks' : `${found.length} lines look`;
    return confirmed(
      {
        kind: 'guard',
        raised: 'you',
        icon: 'key',
        title: [what === 'commit' ? `Commit what looks like a key?` : `Push what looks like a key?`],
        detail: [`${many} like a key or a token. ${what === 'commit' ? `A commit keeps ${found.length === 1 ? 'it' : 'them'} in the history.` : `A push puts ${found.length === 1 ? 'it' : 'them'} on the remote, where others may see ${found.length === 1 ? 'it' : 'them'}, and taking ${found.length === 1 ? 'it' : 'them'} back is not enough: a key that left must be replaced.`}`],
        note: secretLines(found),
        remember: null,
        actions: [
          { id: 'cancel', label: 'Cancel', role: 'out' },
          { id: 'go', label: what === 'commit' ? 'Commit Anyway' : 'Push Anyway', role: 'go' },
        ],
        start: 'out',
      },
      { at: 'window' },
    );
  };
  router.handle('task:commit', async ({ taskId, message, files, partial }) => {
    if ((partial ?? []).some((part) => part.path.split('/').includes('..'))) return { ok: false, message: 'Not a file of the task' };
    // A file committed in part is looked at whole for keys (what is left out is looked at too).
    const looked = files || partial ? [...(files ?? []), ...(partial ?? []).map((part) => part.path)] : undefined;
    if (!(await secretsAllowed(taskId, 'commit', looked))) return { ok: false, message: 'Not committed: take the key out first, or keep it in a file the project ignores' };
    return tasks.commit(taskId, message, files, partial);
  });
  router.handle('task:take-back-file', ({ taskId, path: file }) => tasks.takeBackFile(taskId, file));
  router.handle('task:take-back-hunk', ({ taskId, path: file, hunk }) => (file.split('/').includes('..') ? { ok: false, message: 'Not a file of the task' } : tasks.takeBackHunk(taskId, file, hunk)));
  router.handle('task:merge', ({ taskId }) => tasks.merge(taskId));
  router.handle('task:push', async ({ taskId }) => {
    if (!(await secretsAllowed(taskId, 'push'))) return { ok: false, message: 'Not pushed: a commit of the task holds what looks like a key', url: null };
    const result = await tasks.push(taskId);
    // The host's own page for proposing the branch, as a tab: there the user is signed in and writes the rest.
    if (result.ok && result.url) openInNewTab(result.url, false);
    if (result.ok) void findPulls().catch(() => undefined);
    return result;
  });
  // A task's pull request, through the host's own program (the user's `gh`, signed in by the user). Each of
  // these is a press in the review; nothing is asked of the host by itself.
  // (`MOZEL_GH` names another program in its place, or "none": tests never reach the user's own program or its account.)
  const hostProgram = process.env['MOZEL_GH'] ?? '';
  // A project published on the host: only on the user's press, with the user's own `gh` (signed in by them): `gh repo
  // create <name> --private|--public --source <folder> --remote origin --push`, for a repository that has no origin
  // yet. What it would run is shown before the press.
  router.handle('project:origin', ({ folder }) => gitOrigin(folder));
  router.handle('project:publish', async ({ folder, name, visibility }) => {
    if (!openProjects().some((open) => open.folder === folder)) throw new Error('That folder is not a project open in Mozel.');
    if (!REPO_NAME.test(name)) throw new Error('A repository’s name is letters, digits, dots, hyphens and underscores.');
    const facts = await gitOrigin(folder);
    if (!facts.repository) throw new Error('That folder is not a repository: make it one first.');
    if (facts.origin) throw new Error('That repository has an origin already.');
    const program = hostProgram === 'none' ? null : await findProgram(hostProgram || 'gh');
    if (!program) throw new Error('GitHub’s gh is not on this Mac: install it and sign in (gh auth login).');
    const env = { ...(await agentEnvironment()), GH_PROMPT_DISABLED: '1' };
    return new Promise<{ url: string }>((resolve, reject) => {
      execFile(program, ['repo', 'create', name, visibility === 'public' ? '--public' : '--private', '--source', folder, '--remote', 'origin', '--push'], { cwd: folder, env, timeout: 180_000, maxBuffer: 1 << 20, encoding: 'utf8' }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`gh could not publish it: ${String(stderr || err.message).trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300)}`));
          return;
        }
        resolve({ url: /https:\/\/\S+/.exec(String(stdout))?.[0] ?? '' });
      });
    });
  });
  // The host of each project, by its origin: GitLab's through glab, any other through gh (`MOZEL_GLAB`, as `MOZEL_GH`,
  // names another program in its place, or "none": tests never reach the user's own program or account).
  const gitlabProgram = process.env['MOZEL_GLAB'] ?? '';
  // Forgejo's and Gitea's program (tests give a stand-in; "none" takes it away).
  const teaProgram = process.env['MOZEL_TEA'] ?? '';
  // Azure's program (the same).
  const azProgram = process.env['MOZEL_AZ'] ?? '';
  // The keys of the hosts that have no program of their own (Bitbucket, GitCafe, Linear): entered in Settings, kept
  // with safeStorage (the Keychain is opened when one is saved or first used, never at start), never sent to a page.
  const hostKeys = new HostKeys({
    file: path.join(userData, 'host-keys.json'),
    crypt: { available: () => sealsNow(), encrypt: (text) => safeStorage.encryptString(text).toString('base64'), decrypt: (secret) => safeStorage.decryptString(Buffer.from(secret, 'base64')) },
    // A key kept as a place in a password manager is read with the same programs as a secret's card.
    read: (ask) => vaults.read(ask),
    changed: (view) => send('host-keys:update', view),
  });
  void hostKeys.load();
  router.handle('host-key:state', () => hostKeys.view());
  router.handle('host-key:save', ({ host, key, email, site, vault }) => (vault ? hostKeys.saveReference(host, vault, key, email ?? null, site ?? null) : hostKeys.save(host, key, email ?? null, site ?? null)));
  router.handle('host-key:forget', ({ host }) => hostKeys.forget(host));
  // The tokens: first the agents' own session logs on this Mac (every agent CLI's whose logs Mozel can read: Claude
  // Code, Codex, Gemini CLI, Qwen Code, Copilot CLI, OpenCode; usage figures only: main/agent-logs.ts), which hold every conversation wherever it ran (T3, Orca, a terminal); then the hosts' counts,
  // for the providers no earlier source holds (T3's summary, Orca's analytics): one conversation is counted once
  // (`combineTokens`). Asked for 30 days at most once in 30 seconds and shared by every token widget; a read that
  // leaves older logs unread goes on by itself a moment later.
  type UsageActivity = { kind: 'read'; what: string; ms: number; bytes: number | null; ok: boolean; note: string };
  type TokensRead = { records: UsageRecord[]; models: ModelSpan[]; activity: UsageActivity[] };
  let tokensRead: { at: number; read: Promise<TokensRead> } | null = null;
  let logsAgain: ReturnType<typeof setTimeout> | null = null;
  const LOGS_WORDS = 'The agents’ logs on this Mac';
  // The programs whose logs the last read found (Plan usage names those no host reports a plan for); null before the
  // first read, which Plan usage asks for itself when no token widget did.
  let loggedProviders: string[] | null = null;
  const noteLogged = (providers: string[]): void => {
    const before = loggedProviders?.join(',') ?? null;
    loggedProviders = providers;
    if (before !== providers.join(',')) planReported();
  };
  const logRecords = async (days: number, activity: UsageActivity[]): Promise<HostTokens | null> => {
    const started = Date.now();
    try {
      const got = await agentLogs.read();
      noteLogged(got.providers);
      if (got.providers.length === 0) return null;
      activity.push({ kind: 'read', what: LOGS_WORDS, ms: Date.now() - started, bytes: got.bytes, ok: true, note: got.behind ? 'Older logs are still being read' : '' });
      if (got.behind && !logsAgain) {
        logsAgain = setTimeout(() => {
          logsAgain = null;
          tokensRead = null;
          turnEndedForDashboard();
        }, 2_000);
        logsAgain.unref?.();
      }
      const roots = [...openProjects().map((one) => ({ root: one.folder, name: one.name })), ...hosts.all().flatMap((host) => (host.on ? host.projectList().map((one) => ({ root: one.root, name: one.title })) : []))];
      const buckets = await agentLogs.since(Date.now() - days * 86_400_000);
      return { records: buckets.map((one) => ({ at: one.hour, tokens: one.tokens, project: projectOfFolder(one.cwd, roots), model: one.model || 'Its default model', provider: one.provider })), covers: got.providers };
    } catch (error) {
      activity.push({ kind: 'read', what: LOGS_WORDS, ms: Date.now() - started, bytes: null, ok: false, note: (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 160) });
      return null;
    }
  };
  const hostTokens = async (days: number): Promise<{ records: UsageRecord[]; models: ModelSpan[]; activity?: UsageActivity[] }> => {
    // Only the widget whose read asked lists it in the Activity; the others shared it.
    let asked = false;
    if (!tokensRead || Date.now() - tokensRead.at > 30_000) {
      asked = true;
      const read = (async (): Promise<TokensRead> => {
        const activity: UsageActivity[] = [];
        const failed: string[] = [];
        const sources: HostTokens[] = [];
        const logs = await logRecords(30, activity);
        if (logs) sources.push(logs);
        const covered = new Set<string>(logs?.covers ?? []);
        // The hosts that read the whole machine's records first (T3's summary, Orca's analytics), then the rest.
        const rank = (id: string): number => (id === 't3' ? 0 : id === 'orca' ? 1 : 2);
        for (const host of [...hosts.all()].sort((a, b) => rank(a.id) - rank(b.id))) {
          if (!host.on || !host.tokenUsage) continue;
          const started = Date.now();
          try {
            const got = await host.tokenUsage(30, Date.now(), covered);
            sources.push(got);
            for (const provider of got.covers) covered.add(provider);
            if (got.what) activity.push({ kind: 'read', what: `${host.name} · ${got.what}`, ms: Date.now() - started, bytes: null, ok: true, note: '' });
          } catch (error) {
            const says = (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 200);
            activity.push({ kind: 'read', what: `${host.name} · usage`, ms: Date.now() - started, bytes: null, ok: false, note: says.slice(0, 160) });
            failed.push(says);
          }
        }
        const { records, models } = combineTokens(sources);
        // A source that could not answer says so where nothing else did: nothing is shown as if it were zero.
        if (failed.length > 0 && records.length === 0 && !logs) throw Object.assign(new Error(failed[0]), { activity });
        return { records, models, activity };
      })();
      tokensRead = { at: Date.now(), read };
      read.catch(() => {
        if (tokensRead?.read === read) tokensRead = null;
      });
    }
    const { records, models, activity } = await tokensRead.read;
    return { records: records.filter((one) => one.at >= Date.now() - (days + 1) * 86_400_000), models: models.filter((one) => one.days === days), ...(asked ? { activity } : {}) };
  };
  const pulls = new Hosts({
    github: new PullRequests({ program: () => (hostProgram === 'none' ? Promise.resolve(null) : findProgram(hostProgram || 'gh')), environment: agentEnvironment }),
    gitlab: new GitLabRequests({ program: () => (gitlabProgram === 'none' ? Promise.resolve(null) : findProgram(gitlabProgram || 'glab')), environment: agentEnvironment }),
    forgejo: new ForgejoRequests({ program: () => (teaProgram === 'none' ? Promise.resolve(null) : findProgram(teaProgram || 'tea')), environment: agentEnvironment, origin: (folder) => originUrl(folder) }),
    azure: new AzureRequests({ program: () => (azProgram === 'none' ? Promise.resolve(null) : findProgram(azProgram || 'az')), environment: agentEnvironment, origin: (folder) => originUrl(folder) }),
    bitbucket: new BitbucketRequests({ key: () => hostKeys.get('bitbucket'), refused: () => hostKeys.refused('bitbucket'), send: hostSender(serviceSession, 'Bitbucket'), origin: (folder) => originUrl(folder) }),
    gitcafe: new GitCafeRequests({ key: () => hostKeys.get('gitcafe'), refused: () => hostKeys.refused('gitcafe'), send: hostSender(serviceSession, 'GitCafe'), origin: (folder) => originUrl(folder) }),
    origin: (folder) => originUrl(folder),
  });
  const linear = new LinearIssues({ key: () => hostKeys.get('linear'), refused: () => hostKeys.refused('linear'), send: hostSender(serviceSession, 'Linear') });
  // Jira Cloud's issues, with the site, email and API token entered in Settings › Agents.
  const jira = new JiraIssues({ key: () => hostKeys.get('jira'), refused: () => hostKeys.refused('jira'), send: hostSender(serviceSession, 'Jira') });

  // ----- the dashboard ---------------------------------------------------------------------------------------------
  // One board for the app, kept here and shown by any window; one timer, only while Mozel is open and the Mac awake.
  // (`MOZEL_WIDGET_FIXTURES` and `MOZEL_FEED_BASE` are for a build from source under test only: a test's widgets, and a
  // local server in place of every feed's host.)
  const widgetFixtures = !app.isPackaged ? (process.env['MOZEL_WIDGET_FIXTURES'] ?? '') : '';
  const feedBase = !app.isPackaged && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env['MOZEL_FEED_BASE'] ?? '') ? process.env['MOZEL_FEED_BASE']! : null;
  // (`MOZEL_DASH_PACE`, from source under test only: every refresh this many times sooner, so a test sees a pace kept.)
  const dashPace = !app.isPackaged && Number(process.env['MOZEL_DASH_PACE']) > 1 ? Math.min(600, Number(process.env['MOZEL_DASH_PACE'])) : 1;
  // One ask of the AI the user chose for dashboard widgets, through its host: New Widget… and stock prices by the AI.
  const askDashboardAi = async (ask: { title: string; prompt: string; shape: object; what: string; web?: boolean }): Promise<{ answer: unknown; by: string }> => {
    const by = mozelAi.words('dashboard');
    return { answer: await mozelAi.ask('dashboard', { ...ask, timeoutMs: 120_000 }), by };
  };
  const projectsByMode = (mode: 'all' | 'current' | 'chosen', chosen: readonly string[]): Array<{ name: string; folder: string }> => {
    const open = openProjects();
    if (mode === 'all') return open;
    if (mode === 'chosen') return open.filter((project) => chosen.includes(projectId(project.folder)));
    const front = state.getActiveSpace();
    const item = front.activeItemId ? state.snapshot().items[front.activeItemId] : undefined;
    const groupId = item ? front.groupOf[item.id] : undefined;
    const root = front.groups.find((group) => group.id === groupId)?.root ?? null;
    return open.filter((project) => project.folder === root);
  };
  // The to-do and calendar widgets (main/agenda.ts, docs/decisions/0013-eventkit-helper.md). On macOS the Mac's Reminders
  // and Calendar through Mozel's EventKit helper in the bundle, started from here by its absolute path after its signature
  // was checked; from source only a stand-in a test names (`MOZEL_EVENTKIT_HELPER`): a build from source never runs a real
  // one by itself, so that no test or run from source brings up macOS's question. Elsewhere, and on the Mac when a test
  // says `MOZEL_OWN_AGENDA=1` (from source only), Mozel's own list and calendar in the profile.
  const ownAgenda = process.platform !== 'darwin' || (!app.isPackaged && process.env['MOZEL_OWN_AGENDA'] === '1');
  const helperStandIn = !app.isPackaged ? (process.env['MOZEL_EVENTKIT_HELPER'] ?? '') : '';
  const eventkitFile = path.join(helpers, 'mozel-eventkit');
  // A test's script runs in Electron's own binary as Node; what a stand-in is told comes in MOZEL_FAKE_* only.
  const standInScript = /\.(mjs|cjs|js)$/.test(helperStandIn);
  const standInEnv = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[0].startsWith('MOZEL_FAKE_') && typeof entry[1] === 'string'));
  const eventkitProgram: HelperProgram | null = app.isPackaged
    ? existsSync(eventkitFile)
      ? { file: eventkitFile, args: [], env: {} }
      : null
    : helperStandIn && path.isAbsolute(helperStandIn)
      ? standInScript
        ? { file: process.execPath, args: [helperStandIn], env: { ELECTRON_RUN_AS_NODE: '1', ...standInEnv } }
        : { file: helperStandIn, args: [], env: standInEnv }
      : null;
  const agendaBackend: AgendaBackend = ownAgenda ? 'own' : eventkitProgram ? 'eventkit' : 'none';
  const agenda = new Agenda({
    backend: agendaBackend,
    noneSays: app.isPackaged ? 'This copy of Mozel has no Reminders and Calendar helper: reinstall Mozel' : 'A build from source reads the Mac’s Reminders and Calendar only through a test’s stand-in',
    helper: eventkitProgram,
    ...(app.isPackaged
      ? {
          verify: (file: string) => {
            const requirement = eventkitRequirement(path.join(app.getAppPath(), 'package.json'));
            return requirement ? verifySignature(file, requirement) : Promise.resolve(false);
          },
        }
      : {}),
    ownFile: path.join(userData, 'agenda.json'),
    // Mozel keeps no recurring tasks of its own: no run joins the agenda.
    automations: () => [],
    openUrl: (url) => shell.openExternal(url),
  });
  const dashboard = new Dashboard({
    siteIcon: (url) => siteIcons.of(url),
    file: path.join(userData, 'dashboard.json'),
    cacheFile: path.join(userData, 'dashboard-cache.json'),
    allowTest: widgetFixtures !== '',
    pace: dashPace,
    projects: (projects) => projectsByMode(projects.mode, projects.mode === 'chosen' ? projects.chosen : []),
    allProjects: () => openProjects().map((project) => ({ id: projectId(project.folder), name: project.name })),
    changed: (view) => send('dashboard:update', view),
    alive: (key) => windows.get(key) !== undefined,
    // New Widget…: one ask of the AI the user chose for dashboard widgets, through its host.
    make: askDashboardAi,
    agenda: {
      act: (spec, action) => agenda.act(spec, action),
      request: (service) => agenda.request(service),
      openEvent: (key) => agenda.openEvent(key),
      openTodo: (key) => agenda.openTodo(key),
      openPrivacy: (service) => agenda.openPrivacy(service),
      choices: () => agenda.choices(),
    },
    read: widgetReader({
      mainPid: process.pid,
      electron: () => {
        const own = new Set<number>();
        for (const contents of webContents.getAllWebContents()) if (!contents.isDestroyed() && contents.session === chromeSes) own.add(contents.getOSProcessId());
        return app.getAppMetrics().map((metric) => ({ pid: metric.pid, type: own.has(metric.pid) ? 'Mozel page' : metric.type, name: metric.name ?? metric.serviceName ?? '' }));
      },
      tabs: () =>
        tabs.allContents().flatMap((contents) => {
          const itemId = contents.isDestroyed() ? null : tabs.itemIdFor(contents);
          return itemId ? [{ pid: contents.getOSProcessId(), itemId }] : [];
        }),
      agents: () => {
        const items = Object.values(state.snapshot().items);
        return agents.list().flatMap((line) => {
          const pid = agents.pid(line.id);
          const item = items.find((one) => one.kind === 'agent' && one.threadId === line.id);
          return pid === null ? [] : [{ threadId: line.id, title: line.title, pid, itemId: item?.id ?? null }];
        });
      },
      terminals: () => {
        const items = Object.values(state.snapshot().items);
        return pty
          .list()
          .filter((session) => session.status !== 'exited')
          .map((session) => ({ title: session.title, pid: session.pid, itemId: items.find((one) => one.kind === 'terminal' && one.sessionId === session.id)?.id ?? null }));
      },
      // The conversations run in hosts (decision 0015), so Mozel's engine hears no turn and no plan: the dashboard
      // reads what the hosts say (shared/host-usage.ts).
      turns: async (of, days) => {
        if (of === 'turns') {
          const runs = await runLedger.since(Date.now() - days * 86_400_000);
          return { records: runRecords(runs, (projectId) => t3?.project(projectId)?.title.trim().slice(0, 80) ?? '') };
        }
        return hostTokens(days);
      },
      agentCount: (what) => {
        const helpers = new Set(hosts.all().flatMap((host) => host.threads()).flatMap((line) => (line.subagentOf && !line.subagentOwn ? [line.threadId] : [])));
        return countAgents(allSummaries(agents.list()), what, Date.now(), helpers);
      },
      // Each host's plans, named by host where more than one says some.
      usage: () => {
        const reported = [...usageOf.values(), ...plansOfHosts(hosts.all().flatMap((host) => (host.on && host.planUsage ? [{ host: host.name, usage: host.planUsage() }] : [])))];
        if (loggedProviders === null) void agentLogs.read().then((got) => noteLogged(got.providers), () => undefined);
        return [...reported, ...unreportedOfLogs(reported, loggedProviders ?? [], Date.now(), agentWords)];
      },
      // A project with no origin is on no host: nothing is asked of a program for it.
      hostOf: async (folder) => {
        if ((await originUrl(folder).catch(() => null)) === null) return 'other';
        const host = await pulls.which(folder).catch(() => null);
        return host === 'github' ? 'github' : host === 'gitlab' ? 'gitlab' : 'other';
      },
      program: (name) => {
        const named = name === 'gh' ? hostProgram : gitlabProgram;
        return named === 'none' ? Promise.resolve(null) : findProgram(named || name);
      },
      environment: agentEnvironment,
      agenda: { todos: (source) => agenda.todos(source), agenda: (source) => agenda.agenda(source) },
      fetch: feedFetcher(serviceSession, feedBase),
      ask: askDashboardAi,
      fixture: widgetFixtures
        ? async (name) => {
            const all = JSON.parse(await readFile(widgetFixtures, 'utf8')) as Record<string, { data?: WidgetData; error?: string; delayMs?: number }>;
            const entry = all[name];
            if (!entry) throw new Error(`No fixture called ${name}`);
            if (entry.delayMs) await new Promise((resolve) => setTimeout(resolve, entry.delayMs));
            if (entry.error) throw new Error(entry.error);
            if (!entry.data) throw new Error(`The fixture ${name} has no data`);
            return { ...entry.data, at: new Date().toISOString() };
          }
        : null,
    }),
  });
  await dashboard.load();
  dashboard.start();
  // Nothing runs while the Mac sleeps; what fell due is read once after it wakes. Nothing runs after Mozel quits.
  powerMonitor.on('suspend', () => dashboard.suspend());
  powerMonitor.on('resume', () => dashboard.resume());
  app.on('will-quit', () => dashboard.stop());
  router.handle('dashboard:get', () => dashboard.view());
  // The Dashboard row's menu: its name is the user's to give, as a folder's or a split's is.
  router.handle('dashboard:context-menu', ({ x, y }) => {
    popupAt([{ label: 'Rename…', click: () => send('ui:rename', { kind: 'dashboard', id: 'dashboard' }) }], x, y);
  });
  router.handle('dashboard:visible', ({ on }, { sender }) => {
    const key = windows.ofContents(sender)?.key;
    if (key) dashboard.setVisible(key, on);
  });
  router.handle('dashboard:arrange', ({ columns, parts }) => dashboard.arrange(columns, parts));
  router.handle('dashboard:place', ({ columns }) => dashboard.placeFirst(columns));
  router.handle('dashboard:create', ({ kind, title, size, text, links, at }) => ({ id: dashboard.create(kind === 'note' ? { kind, title, size, text: text ?? '' } : { kind, title, size, links: links ?? [] }, at) }));
  router.handle('dashboard:configure', ({ id, title, text, links }) => dashboard.configure(id, { ...(title !== undefined ? { title } : {}), ...(text !== undefined ? { text } : {}), ...(links !== undefined ? { links } : {}) }));
  router.handle('dashboard:propose', ({ words, size, template }) => dashboard.propose(words, size, template));
  router.handle('dashboard:adopt', ({ id, at }) => ({ id: dashboard.adopt(id, at) }));
  router.handle('dashboard:discard', ({ id }) => dashboard.discard(id));
  router.handle('dashboard:lock', ({ on }) => dashboard.setLocked(on));
  router.handle('dashboard:restore', ({ id }) => dashboard.restore(id));
  router.handle('dashboard:refresh', ({ id }) => dashboard.refresh(id));
  router.handle('dashboard:set-refresh', ({ id, every }) => dashboard.setRefresh(id, every));
  router.handle('dashboard:set-projects', ({ id, mode, chosen }) => dashboard.setProjects(id, mode === 'chosen' ? { mode, chosen } : { mode }));
  router.handle('dashboard:remove', ({ id }) => dashboard.remove(id));
  router.handle('dashboard:add', ({ id, at }) => dashboard.add(id, at));
  router.handle('dashboard:approve', ({ key }) => dashboard.approve(key));
  router.handle('dashboard:activity', () => dashboard.activityLog());
  // The to-do and calendar widgets: each a press of the user's; main checks that the row named is one the widget shows.
  router.handle('dashboard:todo-done', ({ id, key, done }) => dashboard.act(id, { kind: 'done', key, done }));
  router.handle('dashboard:todo-add', ({ id, title, due, list }) => dashboard.act(id, { kind: 'add-todo', title, due, list: list ?? null }));
  router.handle('dashboard:todo-rename', ({ id, key, title }) => dashboard.act(id, { kind: 'rename', key, title }));
  router.handle('dashboard:todo-due', ({ id, key, due }) => dashboard.act(id, { kind: 'due', key, due }));
  router.handle('dashboard:todo-open', ({ id, key }) => dashboard.openTodo(id, key));
  router.handle('dashboard:set-show', ({ id, show }) => dashboard.setShow(id, show));
  router.handle('dashboard:row-delete', ({ id, key }) => dashboard.act(id, { kind: 'delete', key }));
  router.handle('dashboard:event-add', ({ id, title, day, time }) => dashboard.act(id, { kind: 'add-event', title, day, time }));
  router.handle('dashboard:event-open', ({ id, key }) => dashboard.openEvent(id, key));
  router.handle('dashboard:request-access', ({ id }) => dashboard.requestAccess(id));
  router.handle('dashboard:open-privacy', ({ id }) => dashboard.openPrivacy(id));
  router.handle('dashboard:set-lists', ({ id, chosen }) => dashboard.setLists(id, chosen));
  // The gallery.
  router.handle('dashboard:apply', ({ id }) => dashboard.apply(id));
  router.handle('dashboard:save-board', ({ name }) => ({ id: dashboard.saveBoardAs(name) }));
  router.handle('dashboard:save-widget', ({ id, name }) => ({ id: dashboard.saveWidget(id, name) }));
  router.handle('dashboard:add-entry', ({ entry, at, size, title, symbols, every }) => ({ id: dashboard.addEntry(entry, { ...(at !== undefined ? { at } : {}), ...(size ? { size } : {}), ...(title ? { title } : {}), ...(symbols ? { symbols } : {}), ...(every ? { every } : {}) }) }));
  router.handle('dashboard:gallery-remove', ({ id }) => dashboard.removeEntry(id));
  router.handle('dashboard:gallery-restore', ({ id }) => dashboard.restoreEntry(id));
  router.handle('dashboard:gallery-show-hidden', () => dashboard.showHidden());
  router.handle('dashboard:set-quotes', ({ id, symbols }) => dashboard.setQuotes(id, { ...(symbols ? { symbols } : {}) }));
  router.handle('dashboard:set-period', ({ id, period }) => dashboard.setPeriod(id, period));
  planReported = () => dashboard.event('event:plan-reported');
  turnEndedForDashboard = () => dashboard.event('event:turn-ended');
  const pullRequest = async (taskId: string, run: (task: Task & { branch: string }) => Promise<PullRequestResult>): Promise<TaskPullRequest> => {
    const task = tasks.get(taskId);
    const available = task ? await pulls.available(task.folder) : await pulls.available();
    if (!task || !task.branch || task.phase !== 'ready') return { available, ok: false, message: 'This task has no branch of its own', pr: null };
    if (!available) return { available, ok: false, message: `The program ${await pulls.programOf(task.folder)} is not there`, pr: null };
    const result = await run(task as Task & { branch: string });
    // What the host said is kept with the task: the review shows it from then on without asking.
    if (result.ok) tasks.setPull(taskId, result.pr);
    return result.ok ? { available, ok: true, message: '', pr: result.pr } : { available, ok: false, message: result.message, pr: task.pull };
  };
  // A pull request made elsewhere is linked to its task by itself: the host is asked once for each value of the task
  // branch's remote-tracking ref, and what was asked is kept in the profile (main/pull-find.ts).
  const pullFinder = new PullFinder({
    file: path.join(userData, 'pull-asked.json'),
    tasks: () => tasks.list(),
    ref: async (folder, branch) => {
      const repo = await hardenedGit(folder);
      return repo ? (await repo.git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`])).stdout.trim() : '';
    },
    available: (folder) => pulls.available(folder),
    of: (folder, branch) => pulls.of(folder, branch),
    unlinked: (taskId) => !tasks.get(taskId)?.pull,
    link: (taskId, pr) => tasks.setPull(taskId, pr),
  });
  const pullsLoaded = pullFinder.load().catch(() => undefined);
  const findPulls = async (): Promise<void> => {
    await pullsLoaded;
    await pullFinder.find();
  };
  const findEvery = !app.isPackaged && Number(process.env['MOZEL_PULL_FIND_MS']) > 0 ? Number(process.env['MOZEL_PULL_FIND_MS']) : 60_000;
  const pullTimer = setInterval(() => void findPulls().catch(() => undefined), findEvery);
  app.on('before-quit', () => clearInterval(pullTimer));
  // Without `ask` nothing leaves the machine: opening the review asks no host about anything.
  router.handle('task:pr', ({ taskId, ask }) => pullRequest(taskId, (task) => (ask ? pulls.of(task.folder, task.branch) : Promise.resolve({ ok: true, pr: task.pull }))));
  router.handle('task:pr-create', ({ taskId, title, body, draft }) =>
    pullRequest(taskId, async (task) => {
      if (!task.base) return { ok: false, message: 'The project was on no branch when the task was made' };
      // The branch has to be on the remote as it stands here: pushed first, as "Push" does (asked first, as there).
      if (!(await secretsAllowed(taskId, 'push'))) return { ok: false, message: 'Not pushed: a commit of the task holds what looks like a key' };
      const pushed = await tasks.push(taskId);
      if (!pushed.ok) return { ok: false, message: pushed.message };
      return pulls.create(task.folder, { title, body, base: task.base, branch: task.branch, draft });
    }),
  );
  router.handle('task:pr-hand', async ({ taskId, what }) => {
    const task = tasks.get(taskId);
    const pr = task?.pull;
    if (!task || !pr) throw new Error('This task has no pull request yet');
    if (!task.threadId || !agents.thread(task.threadId)) throw new Error('Its agent runs in a terminal: tell it there');
    const text = what === 'checks' ? checksAsk(pr) : reviewAsk(pr, await pulls.comments(task.folder, pr.number));
    await agents.send(task.threadId, { text });
  });
  router.handle('task:pr-ready', ({ taskId }) => pullRequest(taskId, (task) => pulls.ready(task.folder, task.branch)));
  /** The way of merging used last for each repository (by its folder), while Mozel runs: the next question offers it first. */
  const mergedLast = new Map<string, MergeWay>();
  /**
   * The other ways of merging, as a menu under the button that asked; the way chosen, or null when the menu closed
   * without one. (The menu's close may come before its click: a moment is given to the click.)
   */
  const pickMergeWay = (ways: MergeWay[], x: number, y: number): Promise<MergeWay | null> =>
    new Promise((resolve) => {
      popupAt(
        ways.map((way) => ({ label: MERGE_WORDS[way].label, sublabel: MERGE_WORDS[way].says, click: () => resolve(way) })),
        x,
        y,
        () => setTimeout(() => resolve(null), 200),
      );
    });
  router.handle('task:pr-land', ({ taskId, x, y }) =>
    pullRequest(taskId, async (task) => {
      // It changes the project for everyone who has it, and cannot be taken back from here: asked first, in the way
      // used last for the repository (or as one commit), with the others the host allows a press away.
      const ways = await pulls.ways(task.folder);
      const last = mergedLast.get(task.root);
      const way = last && ways.includes(last) ? last : ways.includes('squash') ? 'squash' : ways[0]!;
      const answer = await asker.ask(mergeQuestion(task.title, task.base, way, ways.length > 1), { at: 'window' });
      const chosen = answer?.action === way ? way : answer?.action === 'another' ? await pickMergeWay(ways.filter((other) => other !== way), x, y) : null;
      if (!chosen) return pulls.of(task.folder, task.branch);
      mergedLast.set(task.root, chosen);
      return pulls.land(task.folder, task.branch, chosen);
    }),
  );
  // The same review for a thread of T3's (main/t3/branch.ts; decision 0015 B2, B3): its checkout read with Mozel's git, every
  // write T3's own command on a press, and T3's status stream telling the review of what T3's other clients did.
  t3Branch = new T3Branch({
    link: t3,
    side: t3Side,
    tasks,
    send: (channel, payload) => send(channel, payload),
    changed: t3Changed,
    secretsAllowed,
    confirmed,
    mergeWay: async (title, base, ways, at) => {
      const way = ways.includes('squash') ? 'squash' : ways[0]!;
      const answer = await asker.ask(mergeQuestion(title, base, way, ways.length > 1), { at: 'window' });
      return answer?.action === way ? way : answer?.action === 'another' ? pickMergeWay(ways.filter((other) => other !== way), at.x, at.y) : null;
    },
    tell: (threadId, text) => t3.send(threadId, { text, steer: false }),
    toast: (message) => send('toast', { message }),
  });
  app.on('before-quit', () => t3Branch?.shutdown());
  orcaBranch = new OrcaBranch({ link: orca, tasks, secretsAllowed, changed: t3Changed });
  // Both are T3's own (the intercept answers them for a T3 thread); a task of Mozel's own has neither.
  router.handle('task:pr-review', ({ taskId }) => Promise.resolve({ available: true, ok: false, message: 'A review is submitted through T3 Code for its threads; this task’s pull request is reviewed on the host', pr: tasks.get(taskId)?.pull ?? null }));
  router.handle('task:worktree-remove', () => Promise.resolve({ ok: false, message: 'A worktree of Mozel’s own goes with Put away' }));
  // Dictation: what the user says is written down by a program of theirs, on this machine (shared/voice.ts).
  const dictation = new Dictation({ command: () => settings.get().dictation, dir: path.join(userData, 'dictation'), find: findProgram, environment: agentEnvironment });
  /** The page that began the dictation (a window's own page, or a conversation in a window of its own): only it may listen. */
  let dictationPage: number | null = null;
  mayListen = (contents) => dictation.listening && contents !== null && contents.id === dictationPage;
  void dictation.tidy();
  router.handle('voice:begin', async (_request, { sender }) => {
    // Only a conversation's field begins one: the main window's page, or a conversation in a window of its own.
    const own = windows.ofContents(sender)?.win.webContents === sender || sideWindows.windowOf(sender) !== null;
    if (!own) throw new Error('Rejected: not a conversation’s page');
    const leave = await dictation.begin();
    if (!leave.ok) return leave;
    // macOS's own leave for the microphone, asked the first time and waited for: a recording begun before it would be silent.
    if (!(await mayUseDevice('microphone'))) {
      dictation.end();
      systemRefused('microphone', { at: 'window' });
      return { ok: false, message: '' };
    }
    dictationPage = sender.id;
    return leave;
  });
  router.handle('voice:end', () => dictation.end());
  // A page of Mozel's heard that macOS keeps something from it (the windows of other apps): the card that says where to allow it.
  router.handle('system:refused', ({ kind }) => systemRefused(kind, { at: 'window' }));
  router.handle('voice:write', async ({ wav }) => ({ text: await dictation.write(Buffer.from(wav, 'base64')) }));
  router.handle('agent:settle', ({ itemId }) => ({ ok: settleItem(itemId) }));
  router.handle('agent:unsettle', ({ threadId, groupId }) => void bringBack(threadId, groupId));
  // Quick chats archived as pages are (History › Archived lists them with the pages; a press brings one back).
  router.handle('archive:chats', () =>
    tasks.list().flatMap((task) => {
      const thread = task.threadId ? agents.thread(task.threadId) : undefined;
      if (!thread || thread.settled === null || !tasks.isQuick(task)) return [];
      return [{ threadId: thread.id, taskId: task.id, title: thread.title, lastSaid: summaryOf(thread).lastSaid.replace(/\s+/g, ' ').slice(0, 160), team: figureOf(task, tasks.list()).team, archivedAt: thread.settled }];
    }),
  );
  // Mozel's own engine has no host's providers to move to (its other agents are `agent:others`, a hand-over).
  router.handle('agent:providers', () => ({ offered: [], why: null }));
  router.handle('agent:others', async ({ threadId }) => {
    const own = agents.thread(threadId)?.presetId;
    // Only an agent whose program is on this machine: one handed a conversation must be able to answer it.
    const candidates = settings.presets().filter((preset) => preset.kind === 'agent' && preset.id !== own && driverOf(preset) !== null);
    const found = await Promise.all(candidates.map(async (preset) => ((await findProgram(preset.command)) ? preset : null)));
    return found.filter((preset): preset is NonNullable<typeof preset> => preset !== null).map((preset) => ({ presetId: preset.id, name: preset.name }));
  });
  router.handle('agent:hand-over', ({ threadId, presetId }) => {
    agents.handOver(threadId, presetId);
    state.setAgentPreset(threadId, presetId);
    const task = tasks.ofThread(threadId);
    if (task) tasks.setPreset(task.id, presetId);
  });
  router.handle('agent:goal', ({ threadId, text, what }) => {
    if (text !== undefined) agents.setGoal(threadId, text);
    else if (what !== undefined) agents.goal(threadId, what);
  });
  router.handle('group:settled-menu', ({ groupId, x, y }) => {
    const group = state.getActiveSpace().groups.find((candidate) => candidate.id === groupId);
    if (group?.root != null && settledOf(group.root).length > 0) popupAt(settledMenu(group.root, groupId), x, y);
  });
  router.handle('marks:state', () => pageMarks.view());
  router.handle('marks:toggle', ({ itemId }) => pageMarks.toggle(itemId, agentTarget(itemId)));
  // The marks a chrome window's agents wear, for the picker it opens: the window's own, forgotten with it.
  router.handle('agent:tones', ({ tones }, { sender }) => {
    if (!chromeTones.has(sender.id)) sender.once('destroyed', () => chromeTones.delete(sender.id));
    chromeTones.set(sender.id, new Map(tones.map((one) => [one.threadId, one.tone])));
  });
  // The Agent button of a page's bar: the send picker under the button (main/send-picker.ts), its right edge at the
  // button's. What is selected is asked of the page in a world of its own, with a limit on the wait: a page that does
  // not answer leaves the picker without the selection, not without a picker.
  router.handle('page:agent-menu', async ({ itemId, x, y, keys }) => {
    const page = state.getItem(itemId);
    const contents = tabs.contentsFor(itemId);
    if (page?.kind !== 'web' || page.url === '') return;
    const asked = contents && !contents.isDestroyed()
      ? contents.executeJavaScriptInIsolatedWorld(PAGE_ELEMENT_WORLD, [{ code: 'String(globalThis.getSelection?.() ?? "")' }]).then((value: unknown) => (typeof value === 'string' ? value.trim() : ''), () => '')
      : Promise.resolve('');
    const selection = await Promise.race([asked, new Promise<string>((resolve) => setTimeout(() => resolve(''), 400))]);
    openPicker(itemId, { x: x * uiScale(), y: y * uiScale(), align: 'end' }, { origin: 'bar', keys: keys === true, want: 'address', selection, element: null });
  });
  // The send picker's own (main/send-picker.ts): only its view may say these, and only what it was offered.
  router.handle('picker:ready', (_request, { sender }) => sendPicker.markReady(sender));
  router.handle('picker:send', (request, { sender }) => sendPicker.sendFrom(sender, request));
  router.handle('picker:start', ({ id }, { sender }) => sendPicker.startFrom(sender, id));
  router.handle('picker:chat', ({ id, keys }, { sender }) => sendPicker.chatFrom(sender, id, keys === true));
  // The rows each window's right sidebar lists: the picker names those conversations and no others.
  router.handle('picker:rows', ({ threadIds }, { sender }) => void rightRows.set(sender.id, new Set(threadIds)));
  // A page's own conversation (main/page-chat.ts, made with the menus below): its panel opened (the conversation made
  // the first time) or put away, and who answers, for Settings' row.
  router.handle('pagechat:open', async ({ itemId, keys }) => {
    if (!pageChats) throw new Error('Not ready yet');
    return pageChats.open(itemId, keys === true);
  });
  router.handle('pagechat:close', ({ itemId }) => pageChats?.close(itemId));
  // Who answers: Mozel's own AI for page questions: the provider as its host names it, the model's id and name.
  router.handle('pagechat:agent', () => {
    const choice = mozelAi.choice('page');
    const words = mozelAi.words('page').split(' · ');
    return { presetId: `${choice.hostId}:${choice.instanceId}`, agent: words[0] ?? choice.instanceId, model: mozelAi.modelIdOf('page'), modelName: words[1] ?? (choice.model ?? 'its default model') };
  });
  router.handle('picker:close', ({ id }, { sender }) => sendPicker.closeFrom(sender, id));
  // A board's own conversation (main/board-chat.ts): its panel opened or put away; its send picker.
  router.handle('boardchat:open', async ({ itemId, keys }) => {
    if (!boardChats) throw new Error('Not ready yet');
    return boardChats.open(itemId, keys === true);
  });
  router.handle('boardchat:close', ({ itemId }) => boardChats?.close(itemId));
  router.handle('boardchat:drawn', ({ itemId, turnId }) => boardChats?.drawn(itemId, turnId));
  router.handle('board:send-menu', ({ itemId, x, y, keys }) => openBoardPicker(itemId, { x: x * uiScale(), y: y * uiScale() }, keys === true));
  // The system's share menu for the page's address (macOS): the address is the item's own, read here.
  router.handle('page:share', ({ itemId, x, y }) => {
    const page = state.getItem(itemId);
    const url = page?.kind === 'web' ? page.url : '';
    if (process.platform !== 'darwin' || !/^https?:\/\//i.test(url)) return { shared: null };
    new ShareMenu({ urls: [url] }).popup({ ...inWindow(), x: Math.round(x * uiScale()), y: Math.round(y * uiScale()) });
    return { shared: url };
  });
  router.handle('marks:drop', ({ threadId, n }) => pageMarks.drop(threadId, n));
  router.handle('marks:deepen', ({ threadId, n }) => pageMarks.deepen(threadId, n));
  router.handle('marks:take', ({ threadId }) => pageMarks.take(threadId));
  router.handle('marks:look', ({ threadId, n }) => pageMarks.look(threadId, n));
  router.handle('marks:design', ({ threadId, n, prop, value, text }) => {
    if (prop !== undefined) return pageMarks.design(threadId, n, { prop, value: value ?? '' });
    if (text !== undefined) return pageMarks.design(threadId, n, { text });
    throw new Error('Nothing to change');
  });
  router.handle('door:state', () => door.view());
  // Mozel's tools for the agents of T3 Code and Orca (decision 0015 D2.2, 0018 D4): the bridge is registered in the
  // user's own settings of Claude Code and Codex, by the user, with the lines shown (Copy), or by Mozel on the press of
  // Write after a question that shows the change, with a copy of the file as it was beside it. No file of the user's is
  // written otherwise.
  const agentConfigFiles = async (): Promise<{ claude: string; codex: string }> => {
    const env = await agentEnvironment().catch(() => null);
    const named = (name: string): string => process.env[name] || env?.[name] || '';
    const claudeDir = named('CLAUDE_CONFIG_DIR');
    const codexHome = named('CODEX_HOME') || path.join(os.homedir(), '.codex');
    return { claude: claudeDir ? path.join(claudeDir, '.claude.json') : path.join(os.homedir(), '.claude.json'), codex: path.join(codexHome, 'config.toml') };
  };
  /** A file's text; null where there is none; undefined where it cannot be read. */
  const textOf = (file: string): Promise<string | null | undefined> => readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? null : undefined));
  const bridgeEntry = (to: 'claude' | 'codex', text: string | null | undefined, script: string): BridgeState['agents'][number]['entry'] => {
    if (text === undefined) return 'unreadable';
    try {
      return (to === 'claude' ? withClaudeEntry(text, script) : withCodexEntry(text, script)).change === 'same' ? 'ours' : 'none';
    } catch (error) {
      return error instanceof Error && error.message.includes('another program') ? 'other' : 'unreadable';
    }
  };
  const bridgeState = async (): Promise<BridgeState> => {
    const { script } = bridgePaths(userData);
    const files = await agentConfigFiles();
    return {
      on: settings.get().t3Browser,
      script: existsSync(script) ? tilde(script) : null,
      agents: [
        { id: 'claude', name: 'Claude Code', lines: claudeLines(script), file: tilde(files.claude), entry: bridgeEntry('claude', await textOf(files.claude), script) },
        { id: 'codex', name: 'Codex', lines: codexLines(script), file: tilde(files.codex), entry: bridgeEntry('codex', await textOf(files.codex), script) },
      ],
    };
  };
  router.handle('bridge:state', () => bridgeState());
  router.handle('bridge:copy', ({ to }) => {
    const { script } = bridgePaths(userData);
    void clipboard.writeText(to === 'claude' ? claudeLines(script) : codexLines(script));
    send('toast', { message: `The lines for ${to === 'claude' ? 'Claude Code' : 'Codex'} are on the clipboard` });
  });
  router.handle('bridge:write', async ({ to }) => {
    const { script } = bridgePaths(userData);
    if (!settings.get().t3Browser || !existsSync(script)) throw new Error('Turn on Mozel’s tools for agents first: Mozel writes its bridge then');
    const name = to === 'claude' ? 'Claude Code' : 'Codex';
    const file = (await agentConfigFiles())[to];
    const before = await textOf(file);
    if (before === undefined) throw new Error(`${tilde(file)} cannot be read: nothing was changed`);
    const made = to === 'claude' ? withClaudeEntry(before, script) : withCodexEntry(before, script);
    if (made.change === 'same') {
      send('toast', { message: `${name} has Mozel’s tools already` });
      return bridgeState();
    }
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
    const backup = `${file}.before-mozel-${stamp}`;
    const yes = await confirmed(
      {
        kind: 'guard',
        raised: 'you',
        icon: 'file',
        title: [`Add Mozel’s tools to ${name}?`],
        detail: [
          `Mozel ${made.change === 'replaced' ? 'puts this in place of its older entry' : 'adds this'} in ${tilde(file)}${before === null ? ', a new file' : `, and keeps the file as it is now beside it, as ${path.basename(backup)}`}:`,
          to === 'claude' ? `"mcpServers": { "${SERVER_NAME}": ${JSON.stringify(claudeEntry(script))} }` : codexLines(script).trim(),
          'Nothing else in the file changes. Start a new chat in T3 Code or Orca for its agents to see the tools.',
        ],
        note: null,
        remember: null,
        actions: [
          { id: 'cancel', label: 'Cancel', role: 'out' },
          { id: 'write', label: made.change === 'replaced' ? 'Replace' : 'Add', role: 'go' },
        ],
        start: 'out',
      },
      { at: 'window' },
    );
    if (!yes) return bridgeState();
    // Read again: what the agent wrote meanwhile is kept, and the change is made to that.
    const now = await textOf(file);
    if (now === undefined) throw new Error(`${tilde(file)} cannot be read: nothing was changed`);
    const next = to === 'claude' ? withClaudeEntry(now, script) : withCodexEntry(now, script);
    await mkdir(path.dirname(file), { recursive: true });
    if (now !== null) await copyFile(file, backup);
    const mode = now === null ? 0o600 : ((await stat(file)).mode & 0o777);
    const temporary = `${file}.${process.pid}.mozel.tmp`;
    await writeFile(temporary, next.text, { mode });
    await rename(temporary, file);
    send('toast', { message: `Written into ${tilde(file)}: start a new session in T3 Code for its agents to see Mozel’s tools` });
    return bridgeState();
  });
  router.handle('schedule:list', () => schedules.views());
  router.handle('schedule:remove', ({ id }) => schedules.remove(id));
  router.handle('schedule:run', ({ id }) => schedules.runNow(id));
  router.handle('task:archive', ({ taskId }) => putAway(taskId));
  router.handle('task:labels', ({ taskId, labels }) => tasks.setLabels(taskId, labels));
  router.handle('task:stage', ({ taskId, stage }) => tasks.setStage(taskId, stage));
  // Tasks kept for later: in their project's folder of the sidebar until started or taken out.
  router.handle('draft:list', () => drafts.all());
  router.handle('draft:add', async ({ prompt, presetId, folder, why }) => {
    if (!path.isAbsolute(folder) || !(await stat(folder).then((facts) => facts.isDirectory(), () => false))) throw new Error('That folder is not there');
    if (!settings.presets().some((preset) => preset.id === presetId)) throw new Error('That agent is not there any more');
    const made = drafts.add({ prompt, presetId, folder, why });
    return { id: made.id };
  });
  router.handle('draft:remove', ({ id }) => drafts.remove(id));
  // Quick tasks: a kept task started by the user's press (what went wrong before is forgotten; it is tried once).
  router.handle('quick:start', async ({ id }) => {
    if (!drafts.get(id)) throw new Error('That task is not kept any more');
    drafts.clearError(id);
    await pickup.startOne(id);
    const left = drafts.get(id);
    if (left?.error) throw new Error(left.error);
  });
  // Work handed between a task's worktree and the project's folder, without a merge (Codex's Hand off): the task's work
  // goes into the folder to be tried there and comes out again; what the user changed there goes into the task.
  const handoffs = path.join(userData, 'handoffs');
  const handTask = (taskId: string): Task => {
    const task = tasks.get(taskId);
    if (!task?.branch || !task.repository || task.phase !== 'ready') throw new Error('Only a task in a worktree of its own hands its work over');
    return task;
  };
  router.handle('task:hand-to-folder', async ({ taskId }) => {
    const task = handTask(taskId);
    if (task.handed) return { ok: false, message: 'Its work is in your folder already' };
    const against = (await tasks.changes(taskId, true))?.against;
    const patch = against ? await changesAsPatch(task.folder, against) : null;
    if (patch === null) return { ok: false, message: 'Git could not read what the task changed' };
    if (patch === '') return { ok: false, message: 'The task has changed nothing to hand over' };
    await mkdir(handoffs, { recursive: true, mode: 0o700 });
    const file = path.join(handoffs, `${taskId}.patch`);
    await writeFile(file, patch, { mode: 0o600 });
    if (!(await applyPatch(task.root, file))) return { ok: false, message: `It does not go into ${path.basename(task.root)} as it stands: a file there differs where the task changed it. Bring ${task.base ?? 'the base'} into the task, or commit or put aside your own changes there.` };
    tasks.setHanded(taskId, Date.now());
    return { ok: true, message: `Its work is in ${path.basename(task.root)} now, not committed: try it there` };
  });
  router.handle('task:take-from-folder', async ({ taskId }) => {
    const task = handTask(taskId);
    const file = path.join(handoffs, `${taskId}.patch`);
    if (!task.handed || !existsSync(file)) return { ok: false, message: 'Its work is not in your folder' };
    if (!(await applyPatch(task.root, file, true))) return { ok: false, message: 'The files it went into were changed since: it cannot be taken out as it went in. Take it out by hand there, or keep it.' };
    tasks.setHanded(taskId, null);
    await rm(file, { force: true });
    return { ok: true, message: `Its work is out of ${path.basename(task.root)} again` };
  });
  router.handle('task:bring-from-folder', async ({ taskId }) => {
    const task = handTask(taskId);
    if (task.handed) return { ok: false, message: 'The task’s own work is in your folder: take it out first' };
    const head = await checkoutHead(task.root);
    const patch = head ? await changesAsPatch(task.root, head) : null;
    if (patch === null) return { ok: false, message: 'Git could not read your folder' };
    if (patch === '') return { ok: false, message: `Nothing in ${path.basename(task.root)} that is not committed` };
    await mkdir(handoffs, { recursive: true, mode: 0o700 });
    const file = path.join(handoffs, `${taskId}-in.patch`);
    await writeFile(file, patch, { mode: 0o600 });
    const ok = await applyPatch(task.folder, file);
    await rm(file, { force: true });
    return ok ? { ok: true, message: `What you changed in ${path.basename(task.root)} is in the task too; your folder keeps it` } : { ok: false, message: 'It does not go into the task as it stands: the task changed the same lines' };
  });
  // A race (the same words, several agents): this task's work is kept, and the others are put away, asked first once.
  router.handle('task:keep-from-race', async ({ taskId }) => {
    const kept = tasks.get(taskId);
    if (!kept?.race) return { ok: false, message: 'That task was not given its words with others' };
    const others = tasks.list().filter((task) => task.race === kept.race && task.id !== kept.id && task.archivedAt === null);
    if (others.length === 0) return { ok: true, message: '' };
    const name = (task: { presetId: string }): string => settings.presets().find((preset) => preset.id === task.presetId)?.name ?? 'Its agent';
    const yes = await confirmed(
      destroyQuestion({
        icon: 'trash',
        title: `Keep ${name(kept)}’s work and put ${others.length === 1 ? `${name(others[0]!)}’s` : `the other ${others.length}`} away?`,
        detail: `${others.map(name).join(', ')}: their agents end, their tabs close and their worktrees are removed, with what is only on their branches.`,
        deed: 'Keep This One',
      }),
      { at: 'window' },
    );
    if (!yes) return { ok: false, message: '' };
    for (const other of others) await tasks.archive(other.id, true);
    return { ok: true, message: `Kept ${name(kept)}’s work` };
  });
  router.handle('task:restart', async ({ taskId }) => {
    const task = tasks.get(taskId);
    tasks.restart(taskId, task ? await projectVars(task.root, 'the task’s agent') : {});
  });
  router.handle('task:rename', ({ taskId, title }) => {
    tasks.rename(taskId, title);
    const task = tasks.get(taskId);
    const session = task?.sessionId ? pty.get(task.sessionId) : undefined;
    if (!task || !session) return;
    pty.rename(session.id, task.title);
    const tab = state.findTerminalItem(session.id);
    if (tab) state.updateItem<TerminalItem>(tab.id, { title: task.title });
  });

  // ----- conversations with agents (docs/decisions/0007-agent-ui.md) -------------------
  // A conversation held by a host (T3 Code: main/t3/link.ts) is answered by its adapter: what Mozel's conversation does
  // that the host has a command for goes to the host; what it reads and the host has nothing of (asides, secrets, the
  // programs behind) is empty; everything else says plainly that it is the host's to do. What only needs the
  // conversation's folder (a file named with @, a file opened, an export) goes through to its own handler.
  const hostCalls: Partial<Record<string, (host: AgentHost, request: Record<string, unknown>) => unknown>> = {
    'agent:view': (host, r) => host.view(r['threadId'] as string),
    'agent:send': async (host, r) => {
      const threadId = r['threadId'] as string;
      // A page's own conversation (decision 0015 D1): the page goes with the first question as T3's SnapShot, the selection with any.
      const page = pageChats ? await pageChats.forT3(threadId) : null;
      // A board's own conversation: the board goes before the words the first time and when it changed.
      const board = !page && boardChats ? await boardChats.forT3(threadId) : null;
      const images = [...((r['images'] as Array<{ mediaType: string; data: string }> | undefined) ?? []), ...(page?.images ?? [])];
      // What Mozel tells the agent beside the words is not the user's: to T3 it rides as T3's own structured context
      // (the bubble shows the words alone, T3's a chip); a host without such context gets it before the words, and its
      // bubble takes it off (shared/host-context.ts `shownWords`).
      const words = r['text'] as string;
      // What a page, a board or a window handed the field as chips: to T3 its own records too, named by links after the
      // words; to any other host the delimited blocks in the text, as the conversation wrote them.
      const clipped = host.id === 't3' ? clipsToT3(words) : { text: words, records: [] };
      const told = page ? { kind: MOZEL_CONTEXT.page, ...page } : board ? { kind: MOZEL_CONTEXT.board, ...board } : null;
      const message = !told || told.before === '' ? { text: clipped.text, context: null } : host.id === 't3' ? withHiddenContext(clipped.text, told.kind, told.label, told.before.trimEnd()) : { text: `${told.before}${words}`, context: null };
      const records = [...(message.context?.records ?? []), ...clipped.records];
      const context = records.length > 0 ? { version: 1 as const, records } : null;
      return host.send(threadId, { text: message.text, ...(context ? { context } : {}), steer: r['steer'] === true, images, ...(r['fresh'] === true ? { fresh: true } : {}) });
    },
    'agent:interrupt': (host, r) => host.interrupt(r['threadId'] as string),
    // `/clear` where the host clears the context by a command of its own (Orca's `conversationCommand`), not with the next message.
    'agent:fresh': (host, r) => (host.conversationCommand ? host.conversationCommand(r['threadId'] as string, 'clear') : Promise.reject(new Error(`This conversation is held by ${host.name}: do this in ${host.name}`))),
    // Make It Shorter where the host compacts by a command of its own (Orca's `/compact`): the agent makes it shorter.
    'agent:compact': async (host, r) => {
      if (!host.conversationCommand) throw new Error(`This conversation is held by ${host.name}: do this in ${host.name}`);
      await host.conversationCommand(r['threadId'] as string, 'compact');
      return { way: 'agent' as const };
    },
    'agent:answer': (host, r) =>
      host.answer(r['threadId'] as string, {
        requestId: r['requestId'] as string,
        ...(r['choice'] ? { choice: r['choice'] as 'allow' | 'allow-session' | 'deny' } : {}),
        ...(r['reach'] ? { reach: r['reach'] as 'once' } : {}),
        ...(r['option'] ? { option: r['option'] as string } : {}),
        ...(typeof r['text'] === 'string' ? { text: r['text'] } : {}),
        // A bot's card: the proposed bot's name as the user left it, an import's parts left out.
        ...(typeof r['name'] === 'string' ? { name: r['name'] } : {}),
        ...(Array.isArray(r['leaveOut']) ? { leaveOut: r['leaveOut'] as number[] } : {}),
        ...(Array.isArray(r['answers']) ? { answers: Object.fromEntries((r['answers'] as Array<{ question: string; labels: string[] }>).map((answer) => [answer.question, answer.labels])) } : {}),
      }),
    'agent:configure': (host, r) => host.configure(r['threadId'] as string, { ...(r['model'] !== undefined ? { model: r['model'] as string | null } : {}), ...(r['effort'] !== undefined ? { effort: r['effort'] as string | null } : {}), ...(r['access'] ? { access: r['access'] as AgentAccess } : {}), ...(r['plan'] !== undefined ? { plan: r['plan'] as boolean } : {}), ...(typeof r['instance'] === 'string' ? { instance: r['instance'] } : {}) }),
    'agent:providers': (host, r) => host.providerChoices(r['threadId'] as string),
    'agent:plan-build': (host, r) => host.answer(r['threadId'] as string, { requestId: r['requestId'] as string, choice: 'allow' }),
    'agent:draft': (host, r) => host.draft(r['threadId'] as string, r['text'] as string),
    'agent:stash': (host, r) => host.draft(r['threadId'] as string, r['text'] as string, 'stash'),
    'agent:seen': (host, r) => host.seen(r['threadId'] as string),
    'agent:snooze': (host, r) => host.snooze(r['threadId'] as string, r['until'] as number | null),
    // Mozel's Branch off is T3's fork: the new thread's row comes when T3's list names it (in front, or beside its source).
    'agent:fork': async (host, r) => {
      const threadId = r['threadId'] as string;
      const source = state.findAgentItem(threadId);
      const beside = r['beside'] === true;
      const text = typeof r['text'] === 'string' && r['text'].trim() !== '' ? r['text'].trim() : '';
      const made = await host.fork(threadId, (r['turnId'] as string | null) ?? null, text ? titleFromPrompt(text) : undefined);
      await showT3Thread(made, !beside);
      const tab = state.findAgentItem(made);
      if (tab && source) {
        const folder = state.folderOf(source.id);
        if (folder && state.folderOf(tab.id) !== folder) state.addToGroup(tab.id, folder);
        if (beside) showBeside(source.id, tab.id);
      }
      if (text) void host.send(made, { text, steer: false }).catch((err: unknown) => send('toast', { message: `The branch could not be asked: ${err instanceof Error ? err.message : String(err)}` }));
      return { itemId: tab?.id ?? '' };
    },
    'agent:queue-edit': (host, r) => host.queued(r['threadId'] as string, r['id'] as string, { text: r['text'] as string | null }),
    'agent:queue-send': (host, r) => host.queued(r['threadId'] as string, r['id'] as string, 'steer'),
    'agent:turn-files': (host, r) => host.turnFiles(r['threadId'] as string, r['turnId'] as string),
    'agent:turn-diff': async (host, r) => ({ diff: await host.turnDiff(r['threadId'] as string, r['turnId'] as string, r['path'] as string) }),
    'agent:others': () => [],
    'agent:asides': () => [],
    'agent:secret-asks': () => [],
    'agent:behind': () => [],
    'agent:usage-ask': () => false,
    'agent:image': (host, r) => (host.image ? host.image(r['threadId'] as string, r['name'] as string) : null),
    'agent:limits': (host, r) => (host.limits ? host.limits(r['threadId'] as string) : null),
    // A page the agent showed (T3's html_render): its HTML from the host, kept in a folder of this run's own and opened
    // beside the conversation as a page with no network (main/pages.ts), in the conversation's folder of the sidebar.
    'agent:open-frame': async (host, r) => {
      const threadId = r['threadId'] as string;
      const id = r['id'] as string;
      const dir = await keepFrame(host, threadId, id);
      const address = pageRoots.address(dir, `${id}.html`);
      // Open in Mozel: a tab on the left, in the project's tray (made when the space has none); a page already open in
      // the space comes to the front instead of a second one.
      const active = state.getActiveSpace();
      const open = state.listItems().find((item) => item.kind === 'web' && item.url === address && state.spaceOfItem(item.id)?.id === active.id);
      if (open) {
        state.activateItem(open.id);
        return;
      }
      const opened = openInNewTab(address, false);
      if (!opened) return;
      intoTray(opened.id, threadId);
    },
    // The same page drawn in the conversation: its address on the chrome page's session (frames' folder only).
    'agent:frame-address': async (host, r) => {
      const threadId = r['threadId'] as string;
      const id = r['id'] as string;
      return { address: frameRoots.address(await keepFrame(host, threadId, id), `${id}.html`) };
    },
  };
  // What only needs the thread's folder goes through to its own handler (the pull requests of the repository among them).
  const t3Through = new Set(['agent:find-files', 'agent:open-file', 'agent:open-page', 'agent:export', 'agent:pulls', 'agent:shell', 'agent:open-in', 'agent:picture']);
  router.setIntercept((channel, request) => {
    // The review's calls for a thread of T3's go to its branch panel first (main/t3/branch.ts).
    const branchTaken = t3Branch?.intercept(channel, request) ?? orcaBranch?.intercept(channel, request);
    if (branchTaken) return branchTaken;
    const threadId = request && typeof request === 'object' ? (request as Record<string, unknown>)['threadId'] : undefined;
    // Only a conversation's own calls: the other parts that name a conversation (the score, the commit threads, a
    // recording) answer for one they do not know as they do for any.
    if (typeof threadId !== 'string' || t3Through.has(channel) || !channel.startsWith('agent:')) return null;
    const host = hosts.of(threadId);
    if (!host) return null;
    // A tab lent to a T3 thread's or an Orca chat's agent is Mozel's to lend and take back (decision 0015 D2, 0018 D4).
    // So is whether its tabs keep their sign-ins.
    if ((host.id === 't3' || host.id === 'orca') && (channel === 'agent:lend-menu' || channel === 'agent:take-back' || channel === 'agent:keep-sign-ins')) return null;
    const call = hostCalls[channel];
    if (!call) {
      console.warn(`[hosts] ${channel} is not for a conversation of ${host.name}'s`);
      return { value: Promise.reject(new Error(`This conversation is held by ${host.name}: do this in ${host.name}`)) };
    }
    try {
      return { value: Promise.resolve(call(host, request as Record<string, unknown>)) };
    } catch (error) {
      return { value: Promise.reject(error instanceof Error ? error : new Error(String(error))) };
    }
  });
  /** A host by its id, for Settings' presses; one Mozel knows of but has no adapter for says so. */
  const hostOf = (hostId: AgentHostId): AgentHost => {
    const host = hosts.get(hostId);
    if (!host) throw new Error(`${HOST_INFO[hostId].name} is not linked yet`);
    return host;
  };
  /** The setting that holds each linked host's switch (Settings › Agents); a host without one is not linked yet. */
  const hostSetting: Partial<Record<AgentHostId, 't3' | 'orca'>> = { t3: 't3', orca: 'orca' };
  const enableHost = async (hostId: AgentHostId, on: boolean): Promise<void> => {
    const key = hostSetting[hostId];
    if (!key) throw new Error(`${HOST_INFO[hostId].name} is not linked yet`);
    if (settings.get()[key] === on) return;
    const next = await settings.update({ [key]: on });
    hosts.get(hostId)?.setEnabled(on);
    send('settings:changed', next);
    send('hosts:update', hosts.cards());
  };
  // Paired is on: the setting follows (Settings › Agents shows it on).
  const pairHost = async (host: AgentHost, link: string): Promise<void> => {
    await host.pairWith(link);
    await enableHost(host.id, true);
  };
  // The one-press pairing, on the user's press only (T3 Code's own `t3` command makes the code).
  const pairHostQuickly = async (host: AgentHost): Promise<void> => {
    if (!host.pairQuickly || !host.pairingWords().quick) throw new Error(`${host.name} cannot be paired on one press on this Mac: paste a code from it`);
    await host.pairQuickly();
    await enableHost(host.id, true);
  };
  // The host itself, for the agents' own settings: its desktop app where it is installed, else its page on this machine.
  const openHost = async (host: AgentHost): Promise<void> => {
    const opened = await host.openApp();
    const origin = host.state().origin;
    if (!opened && origin) openUrl(origin, undefined, false);
    else if (!opened) send('toast', { message: `${host.name} is not installed on this Mac` });
    host.wake();
  };
  router.handle('hosts:state', () => hosts.cards());
  router.handle('hosts:catalog', () => hosts.catalogs());
  router.handle('hosts:enable', ({ hostId, on }) => enableHost(hostId, on));
  router.handle('hosts:pair', ({ hostId, link }) => pairHost(hostOf(hostId), link));
  router.handle('hosts:pair-quick', ({ hostId }) => pairHostQuickly(hostOf(hostId)));
  router.handle('hosts:forget', ({ hostId }) => hostOf(hostId).forget());
  router.handle('hosts:retry', ({ hostId }) => hostOf(hostId).wake());
  router.handle('hosts:open', ({ hostId }) => openHost(hostOf(hostId)));
  // Orca's bots: a bot's chat is a conversation tab of its own, under its bot on the right.
  wireOrcaBots({
    router,
    bots,
    link: orca,
    showConversation: (threadId, title) => {
      const item = state.findAgentItem(threadId) ?? state.createAgentItem({ threadId, title, presetId: orca.id, cwd: '' });
      state.showHere(item.id);
      // (No `show-stage` from here: the window that asked steps its page aside itself, at the press or when the chat
      // comes. Sent when Orca's answer came, it would take away a page the user had opened meanwhile, New Bot Team
      // among them.)
      tabs.focusActive();
      return item.id;
    },
    insert: (threadId, text) => send('agent:insert', { threadId, text }),
    ask: async (question) => (await asker.ask(question, { at: 'window' }))?.action ?? null,
    openOrca: () => openHost(orca),
  });
  router.handle('t3:state', () => t3.state());
  router.handle('t3:pair', ({ link }) => pairHost(t3, link));
  router.handle('t3:forget', () => t3.forget());
  router.handle('t3:retry', () => t3.wake());
  router.handle('t3:snooze-times', () => t3.snoozeTimes());
  // T3's row actions from the conversation's More menu: each is the same as the row menu's.
  router.handle('t3:thread', async ({ itemId, action }) => {
    const item = state.getItem(itemId);
    const host = item?.kind === 'agent' ? hosts.of(item.threadId) : null;
    if (item?.kind !== 'agent' || !host) throw new Error('Not a conversation of a host’s');
    const line = host.line(item.threadId);
    if (!line) throw new Error(`${host.name} does not list this conversation`);
    if (action === 'archive') return archiveT3(itemId);
    if (action === 'delete') return deleteT3(itemId);
    if (action === 'mark-unread') return markUnreadT3(item.threadId);
    if (action === 'auto-settle-on' || action === 'auto-settle-off') return host.autoSettle(item.threadId, action === 'auto-settle-on');
    if (action === 'make-project') {
      // T3's own: the thread re-homed into a project of its own under T3's folder; its row follows T3's list.
      if (!host.isScratch(item.threadId)) throw new Error('It is a project’s thread already');
      const projectId = await host.createFromThread(item.threadId);
      const project = host.projectList().find((one) => one.id === projectId);
      send('toast', { message: project ? `“${item.title}” is a project of ${host.name}’s now: ${project.title}` : 'Project created' });
      return;
    }
    if (action === 'copy-path') return clipboard.writeText(line.worktreePath ?? host.projectList().find((project) => project.id === line.projectId)?.root ?? '');
    if (action === 'copy-branch') return clipboard.writeText(line.branch ?? '');
    return clipboard.writeText(line.id);
  });
  router.handle('t3:open', () => openHost(t3));
  // A secret an agent asked for through T3: from the chrome page (the router checked the sender) straight to T3's own
  // answer, for a card that waits in that conversation only (docs/SECURITY.md "Secrets an agent asks for"). Nothing is
  // kept or logged here: the request object is dropped when the call ends.
  router.handle('t3:secret-answer', ({ threadId, requestId, values }) => {
    if (!t3 || hosts.of(threadId)?.id !== 't3') throw new Error('That request is no longer open');
    return t3.answerSecret(threadId, requestId, values);
  });
  router.handle('agent:list', () => allSummaries(agents.list()));
  router.handle('agent:view', ({ threadId }) => agents.view(threadId));
  router.handle('agent:send', ({ threadId, text, images, steer, after }) => agents.send(threadId, { text, images: images ?? [], steer: steer === true, ...(after !== undefined ? { after } : {}) }));
  router.handle('agent:interrupt', ({ threadId }) => agents.interrupt(threadId));
  router.handle('agent:leave-undo', ({ leaveId }) => agents.undoLeave(leaveId));
  router.handle('approvals:forget', ({ leaveId }) => agents.undoLeave(leaveId));
  router.handle('agent:answer', async ({ threadId, requestId, choice, reach, option, text, answers, access, pictures, files }) => {
    // What came with a question's answer: kept where the agent may read it, and named in the answer's words.
    const attached = answers && ((pictures?.length ?? 0) > 0 || (files?.length ?? 0) > 0) ? await agents.keepAnswerFiles(threadId, pictures ?? [], files ?? []) : [];
    const told = attached.length === 0 ? '' : `\n\nWith this answer, files the user attached (saved where you can read them):\n${attached.map((file) => `- ${file}`).join('\n')}`;
    return agents.answer(threadId, {
      requestId,
      ...(choice ? { choice } : {}),
      ...(reach ? { reach } : {}),
      ...(option ? { option } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(answers ? { answers: Object.fromEntries(answers.map((answer) => [answer.question, answer.labels.map((label) => `${label}${told}`)])) } : {}),
      ...(access ? { access } : {}),
    });
  });
  router.handle('agent:configure', ({ threadId, model, effort, access, plan, mode }) =>
    agents.configure(threadId, { ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}), ...(access ? { access } : {}), ...(plan !== undefined ? { plan } : {}), ...(mode !== undefined ? { mode } : {}) }),
  );
  router.handle('agent:queue-edit', ({ threadId, id: queuedId, text }) => agents.editQueued(threadId, queuedId, text));
  router.handle('agent:queue-send', ({ threadId, id: queuedId }) => agents.sendQueued(threadId, queuedId));
  router.handle('agent:rewind', async ({ threadId, turnId, files: withFiles }) => {
    const thread = agents.thread(threadId);
    if (!thread) return { ok: false, message: 'Unknown conversation', text: '' };
    // Putting files back undoes what anyone did there since: asked first, in the words of what is lost.
    if (withFiles) {
      const where = tasks.ofThread(threadId)?.branch ? 'this task’s worktree' : path.basename(thread.cwd);
      // Whoever else works in the folder loses what they changed since as well: they are named (a branch of this
      // conversation, another task in the same checkout), and one that is at work is stopped first.
      const beside = agents.sharing(threadId);
      const busy = beside.find((other) => other.status === 'starting' || other.status === 'working' || other.status === 'waiting');
      if (busy) return { ok: false, message: `“${busy.title}” is at work in the same folder: stop it before the files go back`, text: '' };
      const others = [
        ...beside.map((other) => other.title),
        ...tasks
          .list()
          .filter((task) => task.threadId === null && task.sessionId !== null && sharesFolder(task.folder, thread.cwd))
          .map((task) => task.title),
      ].map((title) => `“${title}”`);
      const also = others.length === 0 ? '' : ` ${others.slice(0, 3).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''} ${others.length === 1 ? 'works' : 'work'} in the same folder: what ${others.length === 1 ? 'it' : 'they'} changed since is undone as well.`;
      const yes = await confirmed(destroyQuestion({ icon: 'trash', title: 'Take the files back too?', detail: `Every file in ${where} goes back to how it was before this message. What changed since, by the agent or by you, is undone.${also}`, deed: 'Take Back' }), { at: 'window' });
      if (!yes) return { ok: false, message: '', text: '' };
    }
    const had = thread.turns.length;
    const went = await agents.rewind(threadId, turnId, withFiles);
    if (!went.ok) return went;
    // What went is put aside (the engine keeps it for a week): said where nothing else is, and the score reads it anew.
    send('score:update', { threadId });
    const gone = had - (agents.thread(threadId)?.turns.length ?? had);
    const aside = gone === 1 ? 'That turn is put aside for a week: “More” brings it back' : `${gone} turns are put aside for a week: “More” brings them back`;
    return went.message === '' && gone > 0 ? { ...went, message: aside } : went;
  });
  router.handle('agent:fork', async ({ threadId, turnId, text, beside }) => {
    const source = state.findAgentItem(threadId);
    // Named after what it is asked; a branch that is asked nothing yet says whose branch it is, first (a name is cut at its end).
    const asked = text && text.trim() !== '' ? titleFromPrompt(text) : '';
    const branch = agents.fork(threadId, turnId, asked);
    // A tab of its own where the one it came from stands: in front, or (a conversation on the side) next to it,
    // so that both are read at once. A task in the same folder, on no branch of its own.
    const tab = state.createAgentItem({ threadId: branch.id, title: branch.title, presetId: branch.presetId, cwd: branch.cwd }, beside && source ? { background: true } : {});
    // It stands in the nest of the conversation it came from.
    state.updateItem<AgentItem>(tab.id, { of: threadId });
    const folder = source ? state.folderOf(source.id) : null;
    if (folder) state.addToGroup(tab.id, folder);
    if (beside && source) showBeside(source.id, tab.id);
    await tasks.wrap({ presetId: branch.presetId, cwd: branch.cwd, title: branch.title, threadId: branch.id, tabId: tab.id });
    // What it is asked first, if anything: sent at once, as the branch's own first message.
    if (text && text.trim() !== '') void agents.send(branch.id, { text }).catch((err: unknown) => send('toast', { message: `The branch could not be asked: ${err instanceof Error ? err.message : String(err)}` }));
    return { itemId: tab.id };
  });
  // ----- the score: a project's conversations as lines through time (components/score.ts) -----
  /** What a conversation was before each time it went back, as the score and its own menu show it. */
  const asidesOf = (threadId: string): ScoreAside[] =>
    agents.asidesOf(threadId).map((aside) => {
      const turns = scoreTurns(aside.thread);
      const from = turns.findIndex((turn) => turn.id === aside.first);
      // The notes were written of the same turns, in the conversation they went from.
      for (const turn of turns) turn.note = scoreNotes.of(threadId, turn.id);
      return { id: aside.id, at: aside.at, until: aside.at + ASIDE_KEPT_MS, files: aside.files, turns: from === -1 ? turns : turns.slice(from) };
    });
  router.handle('score:lines', ({ threadIds }) =>
    threadIds.flatMap((threadId): ScoreLine[] => {
      // A host's conversation is read from its mirror where it is followed, else from its facts (decision 0015 E1).
      const thread = agents.thread(threadId) ?? (hosts.isHosted(threadId) ? (hostThread(threadId) ?? hostFacts(threadId)) : undefined);
      if (!thread) return [];
      const line = scoreLine(thread);
      for (const turn of line.turns) turn.note = scoreNotes.of(threadId, turn.id);
      line.asides = asidesOf(threadId);
      // What the score shows and nobody has summarised yet is asked about (where summaries are on).
      scoreNotes.want(threadId, line.turns);
      return [line];
    }),
  );
  // A lead's team: its record (the asks read from its children's tasks, the rest kept), the chat's words, the switch.
  router.handle('team:log', ({ lead }) => {
    const kids = childrenOf(lead);
    const asks: TeamNote[] = kids.map((task) => ({ id: `ask-${task.id}`, at: task.createdAt, lead, from: lead, to: [task.threadId!], kind: 'ask', text: task.prompt.slice(0, NOTE_TEXT_MAX) }));
    const notes = [...asks, ...teamLog.of(lead)].sort((a, b) => a.at - b.at);
    const standing = teamStanding(notes, Date.now());
    return { notes, members: [lead, ...kids.map((task) => task.threadId!)], talk: teamTalkOn(lead), thisHour: standing.thisHour, budget: TEAM_PER_HOUR, paused: standing.paused };
  });
  router.handle('team:talk', ({ lead, on }) => {
    const task = tasks.ofThread(lead);
    if (!task) throw new Error('That conversation has no task, and so no team.');
    tasks.setTeamTalk(task.id, on);
    send('team:update', { lead });
  });
  // The user's words in the team's chat: to the agents named, or to every one (the lead and its children), each as the
  // user's own words in its conversation, kept once in the record.
  router.handle('team:post', async ({ lead, to, text }) => {
    if (tasks.ofThread(lead) && parentOf(tasks.ofThread(lead)!) !== null) throw new Error('Only a lead has a team’s chat.');
    const members = [lead, ...childrenOf(lead).map((task) => task.threadId!)];
    const targets = to.length === 0 ? members : to.filter((one) => members.includes(one));
    if (targets.length === 0) throw new Error('None of them is of this team.');
    const reached: string[] = [];
    for (const threadId of targets) {
      const thread = agents.thread(threadId);
      if (!thread || thread.settled !== null) continue;
      await agents.send(threadId, { text });
      reached.push(threadId);
    }
    if (reached.length === 0) throw new Error('None of them can be told: each is settled, or runs in a terminal.');
    teamLog.add({ lead, from: TEAM_USER, to: reached, kind: 'user', text });
    return { sent: reached.length };
  });
  router.handle('team:resume', ({ lead }) => {
    teamLog.add({ lead, from: TEAM_USER, to: [], kind: 'resume', text: '' });
  });
  // The commit track beside the score: each conversation's commits since its task began (its branch's, or its project's
  // where it works in the project's own folder), each given to the turn that ran in that folder at its time when only
  // one did, the newest first.
  router.handle('score:commits', async ({ threadIds }) => {
    const now = Date.now();
    const byFolder = new Map<string, { against: string; lines: ScoreLine[] }>();
    for (const threadId of threadIds) {
      const task = tasks.ofThread(threadId);
      const thread = agents.thread(threadId);
      if (!task || !thread || !task.repository || !task.baseCommit) continue;
      const folder = task.branch ? task.folder : task.root;
      const kept = byFolder.get(folder) ?? { against: task.baseCommit, lines: [] };
      kept.lines.push(scoreLine(thread));
      byFolder.set(folder, kept);
    }
    const found = new Map<string, ScoreCommit>();
    for (const [folder, { against, lines }] of byFolder) {
      for (const commit of await commitsSince(folder, against, 60)) {
        if (found.has(commit.sha)) continue;
        const owner = commitOwner(commit.at, lines, now);
        found.set(commit.sha, { ...commit, threadId: owner?.threadId ?? null, turnId: owner?.turnId ?? null });
      }
    }
    return [...found.values()].sort((a, b) => b.at - a.at).slice(0, 60);
  });
  // The team's threads beside a conversation (shared/commit-threads.ts): the lead above the conversation's own task,
  // its children and theirs, each branch's own line since it began, who made each commit, what is not committed, a
  // commit under way, and where a child would meet its parent.
  const teamOf = (threadId: string): Task[] => {
    let top = tasks.ofThread(threadId);
    for (let step = 0; top && step < 8; step += 1) {
      const up = parentOf(top);
      const above = up ? tasks.ofThread(up) : undefined;
      if (!above) break;
      top = above;
    }
    if (!top) return [];
    const all = tasks.list().filter((task) => task.archivedAt === null);
    const team: Task[] = [top];
    for (let grew = true; grew; ) {
      grew = false;
      for (const task of all) {
        const up = parentOf(task);
        if (!team.includes(task) && up !== null && team.some((member) => member.threadId === up)) {
          team.push(task);
          grew = true;
        }
      }
    }
    // A conversation in the project's own checkout counts too: its lane is the branch it began on (not only worktree
    // branches are read).
    return team.filter(
      (task) => task.repository && task.baseCommit !== null && task.phase === 'ready' && (task.isolation === 'worktree' ? task.branch !== null : task.base !== null),
    );
  };
  router.handle('threads:commits', async ({ threadId }) => {
    const team = teamOf(threadId);
    const lead = team[0];
    const now = Date.now();
    if (!lead) return threadsFrom({ branches: [], ahead: 0, behind: 0 }, now);
    const byThread = new Map(team.map((task) => [task.threadId, task]));
    const branches = await Promise.all(
      team.map(async (task): Promise<ThreadBranchIn> => {
        const thread = task.threadId ? agents.thread(task.threadId) : undefined;
        const line = thread ? [scoreLine(thread)] : [];
        const above = task.stackedOn ? tasks.get(task.stackedOn) : parentOf(task) ? byThread.get(parentOf(task)) : undefined;
        const parentTask = above && team.includes(above) ? above : task === lead ? undefined : lead;
        // A worktree's own branch, or, in the project's own checkout, the branch the conversation began on.
        const branchName = task.branch ?? task.base!;
        const [commits, local, conflicts] = await Promise.all([
          branchLine(task.root, task.baseCommit!, branchName),
          task.cleared ? Promise.resolve([]) : uncommittedFiles(task.folder),
          parentTask?.branch && task.branch && task.outcome?.how !== 'merged' ? conflictsBetween(task.root, parentTask.branch, task.branch) : Promise.resolve([]),
        ]);
        const running = thread?.entries.some((entry) => entry.kind === 'tool' && entry.status === 'running' && makesCommits(`${entry.title}\n${entry.detail}`)) ?? false;
        return {
          taskId: task.id,
          title: task.title,
          threadId: task.threadId,
          parentTaskId: task === lead ? null : (parentTask?.id ?? lead.id),
          branch: branchName,
          base: task.branch ? task.base : null,
          createdAt: task.createdAt,
          commits: commits.map((commit) => ({ ...commit, turnId: commitOwner(commit.at, line, now)?.turnId ?? null })),
          local,
          committing: running,
          conflicts,
        };
      }),
    );
    // A branch of its own stands against the branch it came from; the project's own branch against its remote copy (what is
    // not pushed yet to GitHub, GitLab or wherever origin is).
    if (lead.branch === null) {
      const up = await upstreamAheadBehind(lead.root, lead.base!);
      return threadsFrom({ branches, ahead: up?.ahead ?? 0, behind: up?.behind ?? 0, upstream: up?.upstream ?? null }, now);
    }
    const standing = lead.base ? await aheadBehind(lead.root, lead.base, lead.branch) : { ahead: 0, behind: 0 };
    return threadsFrom({ branches, ...standing }, now);
  });
  // One commit of a team's thread, opened under its row: its body and files. Only a commit of that team.
  router.handle('threads:commit', async ({ threadId, sha }) => {
    const lead = teamOf(threadId)[0];
    if (!lead) throw new Error('This conversation has no branch of its own');
    const facts = await commitFacts(lead.root, sha);
    if (!facts) throw new Error('That commit is not here');
    return facts;
  });
  // A project from elsewhere, or a folder made one (shared/repos.ts). Cloned into a folder that is not there yet,
  // inside the one the user chose; made a repository with an empty first commit.
  router.handle('project:clone', async ({ url, parent }) => {
    const source = cloneSource(url);
    if (typeof source === 'string') throw new Error(source);
    if (!path.isAbsolute(parent) || !(await stat(parent).then((facts) => facts.isDirectory(), () => false))) throw new Error('That folder is not there');
    const dest = path.join(parent, source.name);
    if (await stat(dest).then(() => true, () => false)) throw new Error(`${dest} is there already: choose another folder to clone into`);
    const done = await gitClone(source.url, dest);
    if (done.code !== 0) throw new Error(done.said !== '' ? `Git could not clone it: ${done.said}` : 'Git could not clone it');
    return { folder: dest };
  });
  router.handle('project:create', async ({ name, parent }) => {
    const named = projectName(name);
    if (typeof named === 'string') throw new Error(named);
    if (!path.isAbsolute(parent) || !(await stat(parent).then((facts) => facts.isDirectory(), () => false))) throw new Error('That folder is not there');
    const dest = path.join(parent, named.name);
    if (path.dirname(dest) !== path.resolve(parent)) throw new Error('A name does not reach outside its folder');
    if (await stat(dest).then(() => true, () => false)) throw new Error(`${dest} is there already: choose another name`);
    await mkdir(dest);
    await gitStart(dest);
    return { folder: dest };
  });
  // New Project: a folder chosen, or a new one made by name in a folder chosen for it (made a repository when asked),
  // then added to each host chosen through the host's own way (T3's `project.create`, Orca's `repo.add`). Everything is
  // checked before anything is made: each host linked and able to add one, a repository for Orca, the name, the place.
  // It gets its folder on the right at once and its overview opens; a host that refused afterwards is said in words.
  router.handle('project:pick-folder', async ({ purpose }) => {
    const result = await openDialog({ properties: ['openDirectory', 'createDirectory'], title: purpose === 'folder' ? 'The project’s folder' : 'Where the new project’s folder goes', buttonLabel: 'Choose' });
    const chosen = result.canceled ? null : (result.filePaths[0] ?? null);
    return { path: chosen, repository: chosen !== null && (await gitOrigin(chosen)).repository };
  });
  router.handle('project:new', async ({ folder, name, parent, git, hostIds }) => {
    const isDir = (where: string): Promise<boolean> => stat(where).then((facts) => facts.isDirectory(), () => false);
    const wanted = HOST_IDS.filter((one) => hostIds.includes(one));
    if (wanted.length === 0) throw new Error('Choose where its agents run: T3 Code, Orca or both');
    let root: string;
    let title: string;
    let make: string | null = null;
    if (folder !== undefined) {
      if (!path.isAbsolute(folder) || !(await isDir(folder))) throw new Error('That folder is not there');
      root = path.resolve(folder);
      title = path.basename(root) || root;
    } else {
      const named = projectName(name ?? '');
      if (typeof named === 'string') throw new Error(named);
      if (parent === undefined || !path.isAbsolute(parent) || !(await isDir(parent))) throw new Error('Choose where its folder goes');
      root = path.join(parent, named.name);
      if (path.dirname(root) !== path.resolve(parent)) throw new Error('A name does not reach outside its folder');
      if (await stat(root).then(() => true, () => false)) throw new Error(`${root} is there already: choose another name, or Existing Folder`);
      title = named.name;
      make = root;
    }
    const repository = make === null && (await gitOrigin(root)).repository;
    for (const hostId of wanted) {
      const host = hosts.get(hostId);
      if (!host?.addProject || !host.on || host.state().kind !== 'connected') throw new Error(`${HOST_INFO[hostId].name} is not connected: link it in Settings › Agents first`);
      if (hostId === 'orca' && !repository && !git) throw new Error('Orca needs a git repository: make it one, or leave Orca out');
    }
    if (make !== null) await mkdir(make);
    if (git && !(repository || (make === null && (await gitOrigin(root)).repository))) await gitStart(root);
    const added: AgentHostId[] = [];
    const failed: Array<{ hostId: AgentHostId; says: string }> = [];
    for (const hostId of wanted) {
      try {
        await hosts.get(hostId)!.addProject!(root, title);
        added.push(hostId);
      } catch (error) {
        failed.push({ hostId, says: error instanceof Error ? error.message : String(error) });
      }
    }
    // Its folder at once (a host's list gives one a moment later anyway), and its overview in front.
    const group = added.length > 0 ? (groupOfRoot(root) ?? state.sharedProjectGroup(root, title)?.group ?? null) : null;
    if (group) state.openProjectPage(group.id, 'home', null, state.getActiveSpace().id);
    return { root, groupId: group?.id ?? null, added, failed };
  });
  // The + of a host's Agents: a new conversation, or a new project, for that host.
  router.handle('host:plus-menu', ({ x, y }) =>
    new Promise<'agent' | 'project' | null>((resolve) => {
      // The choice answers at once; a menu closed with nothing chosen answers null (its item's click comes first).
      popupAt(
        [
          { label: 'New Agent', ...menuSymbol('bubble.left'), click: () => resolve('agent') },
          { label: 'New Project…', ...menuSymbol('folder.badge.plus'), click: () => resolve('project') },
        ],
        x,
        y,
        () => setTimeout(() => resolve(null), 0),
      );
    }),
  );
  // A conversation that works in the project's own checkout goes on in a worktree of its own, asked first: a branch
  // from where the project stands, the conversation moved there as a promoted quick chat's is.
  router.handle('task:to-worktree', async ({ taskId }) => {
    const task = tasks.get(taskId);
    if (!task) throw new Error('That task is no longer there');
    const thread = task.threadId ? agents.thread(task.threadId) : undefined;
    if (thread && (thread.status === 'starting' || thread.status === 'working' || thread.requests.length > 0)) throw new Error('It is at work: let the turn end, or stop it, before it moves');
    const session = task.sessionId ? pty.get(task.sessionId) : undefined;
    if (session && session.status !== 'exited') throw new Error('Its program still runs in the folder: end it first');
    const tab = task.tabId ? state.getItem(task.tabId) : undefined;
    const yes = await confirmed(
      {
        kind: 'guard',
        raised: 'you',
        icon: 'folder',
        title: [`Move “${task.title}” to a worktree of its own?`],
        detail: [`A branch is made from where ${path.basename(task.root)} stands now and checked out beside it; the conversation goes on there. What it changed so far stays in your folder: Bring My Folder’s Changes in its review takes it along.`],
        note: null,
        remember: null,
        actions: [
          { id: 'cancel', label: 'Cancel', role: 'out' },
          { id: 'move', label: 'Move It', role: 'go' },
        ],
        start: 'out',
      },
      tab ? { at: 'pane', itemId: tab.id } : { at: 'window' },
    );
    if (!yes) return { moved: false, branch: null };
    const moved = await tasks.toWorktree(taskId);
    if (moved.threadId && agents.has(moved.threadId)) agents.moveTo(moved.threadId, moved.folder);
    if (moved.tabId) {
      const item = state.getItem(moved.tabId);
      if (item?.kind === 'agent') state.updateItem<AgentItem>(item.id, { cwd: moved.folder });
    }
    return { moved: true, branch: moved.branch };
  });
  // A quick chat made a project: its folder moves to the place chosen under the name given and becomes a repository;
  // its tab goes into that project's folder, and its conversation goes on there. Nothing may run in the folder while it
  // moves.
  router.handle('task:promote', async ({ taskId, name, parent }) => {
    const task = tasks.get(taskId);
    if (!task) throw new Error('That task is no longer there');
    if (!tasks.isQuick(task)) throw new Error('It is a project’s task already');
    const named = projectName(name);
    if (typeof named === 'string') throw new Error(named);
    if (!path.isAbsolute(parent) || !(await stat(parent).then((facts) => facts.isDirectory(), () => false))) throw new Error('That folder is not there');
    const dest = path.join(parent, named.name);
    if (path.dirname(dest) !== path.resolve(parent)) throw new Error('A name does not reach outside its folder');
    const thread = task.threadId ? agents.thread(task.threadId) : undefined;
    if (thread && (thread.status === 'starting' || thread.status === 'working' || thread.requests.length > 0)) throw new Error('It is at work: let the turn end, or stop it, before it moves');
    const session = task.sessionId ? pty.get(task.sessionId) : undefined;
    if (session && session.status !== 'exited') throw new Error('Its program still runs in the folder: end it first');
    const moved = await tasks.promote(taskId, dest);
    if (moved.threadId && agents.has(moved.threadId)) agents.moveTo(moved.threadId, dest);
    if (moved.tabId && state.getItem(moved.tabId)) {
      const tab = state.getItem(moved.tabId);
      if (tab?.kind === 'agent') state.updateItem<AgentItem>(tab.id, { cwd: dest });
      state.addToGroup(moved.tabId, state.projectGroup(moved.root, path.basename(moved.root)).id);
    }
    return { folder: dest };
  });
  router.handle('project:start-repo', async ({ folder }) => {
    if (!path.isAbsolute(folder) || !(await stat(folder).then((facts) => facts.isDirectory(), () => false))) throw new Error('That folder is not there');
    await gitStart(folder);
  });
  router.handle('agent:asides', ({ threadId }) => asidesOf(threadId).map((aside) => ({ id: aside.id, at: aside.at, until: aside.until, files: aside.files, turns: aside.turns.length })));
  router.handle('score:bring-back', async ({ asideId }) => {
    const aside = agents.aside(asideId);
    const source = aside ? state.findAgentItem(aside.of) : undefined;
    const thread = agents.bringAsideBack(asideId);
    if (!aside || !thread) return { itemId: null };
    // Its turns were summarised where they came from: nothing is asked about them a second time.
    scoreNotes.adopt(aside.of, thread.id);
    // A tab of its own, in front, in the folder and the nest of the conversation that went back.
    const tab = state.createAgentItem({ threadId: thread.id, title: thread.title, presetId: thread.presetId, cwd: thread.cwd });
    state.updateItem<AgentItem>(tab.id, { of: aside.of });
    const folder = source ? state.folderOf(source.id) : null;
    if (folder) state.addToGroup(tab.id, folder);
    await tasks.wrap({ presetId: thread.presetId, cwd: thread.cwd, title: thread.title, threadId: thread.id, tabId: tab.id });
    send('score:update', { threadId: aside.of });
    return { itemId: tab.id };
  });
  // ----- a project's day across its conversations, and what to do next (shared/digest.ts) -----
  /** Every conversation of a project that is not put away, as the score reads it, with the summaries there are. */
  const projectLines = (folder: string): ScoreLine[] =>
    tasks.list().flatMap((task): ScoreLine[] => {
      const thread = task.threadId ? agents.thread(task.threadId) : undefined;
      if (task.root !== folder || task.archivedAt !== null || !thread) return [];
      const line = scoreLine(thread);
      for (const turn of line.turns) turn.note = scoreNotes.of(thread.id, turn.id);
      return [line];
    });
  /** The agent a project's suggestions are asked of: the one its newest task was given to, else the first there is. */
  const suggesterOf = (folder: string): AgentPreset | null => {
    const able = settings.presets().filter((preset) => preset.kind === 'agent' && preset.command.trim() !== '' && driverOf(preset) !== null);
    const newest = tasks
      .list()
      .filter((task) => task.root === folder && task.archivedAt === null)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    return able.find((preset) => preset.id === newest?.presetId) ?? able[0] ?? null;
  };
  router.handle('project:digest', ({ folder }) => {
    const now = Date.now();
    // (Who is asked for suggestions: Mozel's own AI for helpers.)
    return { digest: projectDigest(projectLines(folder), dayStart(now), now), asks: mozelAi.words('helpers') };
  });
  /** One question a project at a time: a second press while it is asked gets the same answer. */
  const suggesting = new Map<string, Promise<{ by: string; tasks: Suggestion[] }>>();
  router.handle('project:suggest', ({ folder }) => {
    // Only in a folder that is a project's in this window (a private space's too: its own page asks).
    const group = state
      .listSpaces()
      .flatMap((space) => space.groups)
      .find((one) => one.root === folder);
    if (!group) throw new Error('That folder is not a project open in Mozel.');
    const asked = suggesting.get(folder);
    if (asked) return asked;
    const work = (async (): Promise<{ by: string; tasks: Suggestion[] }> => {
      // Mozel's own AI for helpers (Settings › Agents): a short thread of its host in this project where the host knows
      // the folder (it may read there), else without a project; what stands in the way is said.
      const agent = hostAgent(mozelAi, 'helpers', `Mozel asks: suggestions for ${group.name}`, folder);
      const now = Date.now();
      const value = await askOnce(agent, { cwd: folder, prompt: suggestPrompt(group.name, projectDigest(projectLines(folder), dayStart(now), now)), shape: SUGGEST_SHAPE, what: 'list of tasks', timeoutMs: 5 * 60_000 });
      const found = suggestionsFrom(value);
      if (typeof found === 'string') throw new Error(found);
      return { by: agent.by, tasks: found };
    })().finally(() => suggesting.delete(folder));
    suggesting.set(folder, work);
    return work;
  });
  // A project's wiki (shared/wiki.ts): written on a press by the project's agent, which reads and changes nothing
  // (agent/once.ts); kept in the profile, one file a project; shown on the project's page.
  const wikiDir = path.join(userData, 'wikis');
  const wikiFileOf = (folder: string): string => path.join(wikiDir, `${createHash('sha256').update(folder).digest('hex').slice(0, 32)}.json`);
  const writingWiki = new Map<string, Promise<Wiki>>();
  const projectNamed = (folder: string): TabGroup | undefined =>
    state
      .listSpaces()
      .flatMap((space) => space.groups)
      .find((one) => one.root === folder);
  router.handle('project:wiki', async ({ folder }) => {
    if (!projectNamed(folder)) throw new Error('That folder is not a project open in Mozel.');
    const raw = (await readJsonFile(wikiFileOf(folder))) as Record<string, unknown> | null;
    const wiki = raw && raw['folder'] === folder ? wikiFromRecord(raw) : null;
    return { wiki, since: wiki?.head ? await commitsAfter(folder, wiki.head) : null, writing: writingWiki.has(folder) };
  });
  router.handle('project:wiki-write', ({ folder }) => {
    const group = projectNamed(folder);
    if (!group) throw new Error('That folder is not a project open in Mozel.');
    const asked = writingWiki.get(folder);
    if (asked) return asked;
    const work = (async (): Promise<Wiki> => {
      // On Mozel's own AI for one-shot asks (Settings › Agents): a thread of its host, reading in the project.
      const agent = onceAgentFor(`Mozel asks: a wiki for ${group.name}`, folder);
      const preset = { name: agent.name };
      // The project's own wish for its sections (`.mozel/wiki.json`, like Devin's `.devin/wiki.json`), read as words, a
      // few kilobytes at most.
      const steering = await readFile(path.join(folder, '.mozel', 'wiki.json'), 'utf8').then((text) => text.slice(0, 4000), () => null);
      const head = await headCommit(folder);
      const value = await askOnce(agent, { cwd: folder, prompt: wikiPrompt(group.name, steering), shape: WIKI_SHAPE, what: 'wiki', timeoutMs: WIKI_WRITE_MS });
      const pages = wikiPagesFrom(value);
      if (typeof pages === 'string') throw new Error(pages);
      const wiki: Wiki = { at: Date.now(), by: preset.name, head, pages };
      await mkdir(wikiDir, { recursive: true });
      await writeJsonFileAtomic(wikiFileOf(folder), { version: 1, folder, ...wiki });
      return wiki;
    })().finally(() => {
      // Said once it is no longer being written (kept, or failed): the page reads it again.
      writingWiki.delete(folder);
      send('project:wiki-written', { folder });
    });
    writingWiki.set(folder, work);
    send('project:wiki-written', { folder });
    return work;
  });
  // A question to the wiki: the project's agent reads (and searches) only, with the wiki as a map, and answers briefly.
  router.handle('project:wiki-ask', async ({ folder, question }) => {
    const group = projectNamed(folder);
    if (!group) throw new Error('That folder is not a project open in Mozel.');
    if (question.trim() === '') throw new Error('A question needs words');
    // On Mozel's own AI for one-shot asks (Settings › Agents): a thread of its host, reading in the project.
    const agent = onceAgentFor(`Mozel asks: the wiki of ${group.name}`, folder);
    const preset = { name: agent.name };
    const raw = (await readJsonFile(wikiFileOf(folder))) as Record<string, unknown> | null;
    const wiki = raw && raw['folder'] === folder ? wikiFromRecord(raw) : null;
    const value = await askOnce(agent, { cwd: folder, prompt: wikiAskPrompt(group.name, question.trim(), wiki), shape: WIKI_ANSWER_SHAPE, what: 'answer', timeoutMs: WIKI_ASK_MS });
    const answer = wikiAnswerFrom(value);
    if (typeof answer === 'string') throw new Error(answer);
    return { ...answer, by: preset.name, at: Date.now() };
  });
  // A file a section of the wiki names: a path inside the project, as the section gave it, in the app the system has for it.
  router.handle('project:open-file', async ({ folder, path: file }) => {
    const group = projectNamed(folder);
    if (!group) throw new Error('That folder is not a project open in Mozel.');
    const inside = wikiPath(file);
    if (inside === null) throw new Error('That is not a file of the project.');
    await openPathFrom(folder, inside);
  });
  // A second opinion: a branch of everything said so far, beside the conversation, handed to the other agent, which
  // is asked to read the work and change nothing (and asks first, whatever the conversation may do).
  router.handle('agent:second-opinion', async ({ threadId, presetId }) => {
    const source = state.findAgentItem(threadId);
    const other = settings.presets().find((preset) => preset.id === presetId);
    if (!other) throw new Error('That agent is not there any more');
    const branch = agents.fork(threadId, null, `${other.name}’s opinion · ${agents.thread(threadId)?.title ?? 'A conversation'}`);
    agents.handOver(branch.id, presetId);
    agents.configure(branch.id, { access: 'supervised', plan: false });
    const tab = state.createAgentItem({ threadId: branch.id, title: agents.thread(branch.id)?.title ?? branch.title, presetId, cwd: branch.cwd }, source ? { background: true } : {});
    const folder = source ? state.folderOf(source.id) : null;
    if (folder) state.addToGroup(tab.id, folder);
    if (source) showBeside(source.id, tab.id);
    await tasks.wrap({ presetId, cwd: branch.cwd, title: agents.thread(branch.id)?.title ?? branch.title, threadId: branch.id, tabId: tab.id });
    void agents.send(branch.id, { text: SECOND_OPINION, origin: 'review' }).catch((err: unknown) => send('toast', { message: `It could not be asked: ${err instanceof Error ? err.message : String(err)}` }));
    return { itemId: tab.id };
  });
  router.handle('agent:go-on', ({ threadId }) => agents.send(threadId, { text: GO_ON_AFTER_CLOSE, origin: 'resume' }));
  // The conversations the last quit cut off wait for their Go on (the engine starts nothing by itself); the record of
  // them is let go once the window is there.
  const goOnAfterQuit = (): void =>
    void agents.goOnAfterQuit(false, GO_ON_AFTER_CLOSE).catch((err: unknown) => console.warn('[agents] going on after the quit failed:', err instanceof Error ? err.message : err));
  if (firstWindow.win.webContents.isLoading()) firstWindow.win.webContents.once('did-finish-load', goOnAfterQuit);
  else goOnAfterQuit();
  // What Mozel's retired engine left, and host-less folders archived by older builds (a host-less folder on the left is
  // an ordinary folder, with no Archive). Each runs once in a profile's life (a note in the profile says it ran, also
  // when it found nothing). A folder that holds only what the engine left (nothing a user could open) is retired:
  // recorded in `retired-folders.json` and not shown on the left; nothing is closed or deleted, and removing that
  // record brings them back. A host-less folder archived in Mozel's own mark: retired the same way when it is the
  // engine's alone, else unarchived back to the left.
  const tidyOldFolders = (): void => {
    // (The e2e suites seed engine-era conversations as fixtures: they say `MOZEL_TIDY_OLD=none` unless they test this.)
    if (process.env['MOZEL_TIDY_OLD'] === 'none') return;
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
  // Another app's window for a conversation's field (decision 0010): the windows the system lets Mozel see, by their
  // titles, Mozel's own left out; the one chosen taken as it is now and handed to the field as a picture, as a page's
  // picture is. macOS asks for Screen Recording the first time; refused, it is said where to allow it.
  const ownWindows = (): Set<string> => new Set(BrowserWindow.getAllWindows().map((win) => win.getMediaSourceId()));
  router.handle('agent:windows', async () => {
    await heldBack();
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
    // A conversation of Mozel's own, or a host's (T3 Code's thread or Orca's chat, decision 0015 D2), whose agent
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
  // A secret's card answered from 1Password: the user's own op reads the reference once; only the reference came from
  // the page. (`MOZEL_OP` names another program in its place, or "none": tests never reach the user's own vault.)
  const opProgram = process.env['MOZEL_OP'] ?? '';
  const onePassword = new OnePassword({ program: () => (opProgram === 'none' ? Promise.resolve(null) : findProgram(opProgram || 'op')), environment: agentEnvironment });
  // The other managers (shared/vaults.ts), each through its own program. (`MOZEL_VAULTS` is "none", or a JSON map of a
  // program's name to a stand-in, the only programs then found: tests never reach the user's own vaults.)
  const vaultPrograms = ((): Record<string, string> | null => {
    const said = process.env['MOZEL_VAULTS'] ?? '';
    if (said === '') return null;
    if (said === 'none') return {};
    try {
      const map = JSON.parse(said) as unknown;
      return map && typeof map === 'object' && !Array.isArray(map) ? Object.fromEntries(Object.entries(map).filter((pair): pair is [string, string] => typeof pair[1] === 'string')) : {};
    } catch {
      return {};
    }
  })();
  const vaults = new Vaults({ program: (name) => (vaultPrograms === null ? findProgram(name) : Promise.resolve(vaultPrograms[name] ?? null)), environment: agentEnvironment, onePassword });
  router.handle('secret:providers', async () => ({ vaults: await vaults.available() }));
  // A project's own variables (shared/project-env.ts): a value a password manager keeps is read by the user's program
  // when a program starts in the project; one that could not be read is said, once a minute at most, and left out.
  const projectEnvs = new ProjectEnvs({ kept: () => settings.get().projectEnv, read: (ask) => vaults.read(ask) });
  const projectEnvSaid = new Map<string, number>();
  projectVars = async (folder, who) => {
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
      // said why. (`MOZEL_OPEN_PATH_LOG`: the tests' stand-in, told `reveal <path>` instead.)
      const log = process.env['MOZEL_OPEN_PATH_LOG'];
      if (log) await appendFile(log, `reveal ${full}\n`);
      else shell.showItemInFolder(full);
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
  // A command of an answer into a terminal of the user's: the conversation's own terminal beside it, else one opened in
  // its folder. Pasted on the line; with `run` (a code block's Run in terminal, as T3 has it) Return follows, on that
  // press alone, in the conversation's folder, in a terminal the user sees (docs/SECURITY.md, Terminal and editor). A
  // terminal lent to the agent is not taken (the user's paste would take it back from the agent).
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
  // found on this Mac, each by its own name, and Finder. (`MOZEL_APPS_DIRS` names other folders to look in, and
  // `MOZEL_OPEN_IN_LOG` a file that is told the choice instead of opening it: the tests' stand-ins.)
  const OPEN_IN_APPS = ['Visual Studio Code', 'Cursor', 'Zed', 'Windsurf', 'Xcode', 'IntelliJ IDEA', 'IntelliJ IDEA CE', 'IntelliJ IDEA Ultimate', 'WebStorm', 'PyCharm', 'PyCharm CE', 'GoLand', 'RustRover', 'Android Studio', 'Sublime Text', 'Nova', 'BBEdit', 'Terminal', 'iTerm', 'Ghostty', 'Warp', 'WezTerm', 'kitty', 'Alacritty', 'GitHub Desktop', 'Tower', 'Fork', 'Sourcetree'];
  const appsDirs = (): string[] =>
    process.env['MOZEL_APPS_DIRS'] ? process.env['MOZEL_APPS_DIRS'].split(':').filter(Boolean) : ['/Applications', path.join(os.homedir(), 'Applications'), '/System/Applications/Utilities', '/Applications/Utilities'];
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
    const log = process.env['MOZEL_OPEN_IN_LOG'];
    if (log) return void appendFile(log, `${appPath ?? 'Finder'}\t${folder}\n`).catch(() => undefined);
    if (appPath === null) return void shell.openPath(folder);
    execFile('open', ['-a', appPath, '--', folder], (error) => {
      if (error) send('toast', { message: `${path.basename(appPath, '.app')} did not open the folder` });
    });
  };
  router.handle('agent:compact', async ({ threadId }) => ({ way: await agents.compact(threadId) }));
  router.handle('agent:token-limit', ({ threadId, tokens }) => agents.setTokenLimit(threadId, tokens));
  // Claude Code and Codex on this Mac, for Claude Code's plugins as the harness's place lists them. (`MOZEL_MCP_CLAUDE`
  // and `MOZEL_MCP_CODEX` name stand-ins, or "none": the tests'.)
  const mcpPrograms: McpPrograms = {
    find: (agent) => {
      const named = process.env[agent === 'claude' ? 'MOZEL_MCP_CLAUDE' : 'MOZEL_MCP_CODEX'];
      if (named === 'none') return Promise.resolve(null);
      return named ? Promise.resolve(named) : findProgram(agent);
    },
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
  // MOZEL_KIT_HOME: the tests' own home, so that a test never reads the user's settings.
  const skillsMcp = new SkillsMcp({ home: process.env['MOZEL_KIT_HOME'] || os.homedir(), asideDir: path.join(userData, 'aside', 'skills-mcp') });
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
  // their session lists; every other program's from its logs (main/agent-logs.ts: the folders only, from a read of at
  // most a second and a half here, else the last one). A worktree's sessions count for its repository; Mozel's own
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
    const env = { ...(await agentEnvironment()), ...(await projectVars(task?.root ?? thread.cwd, 'the command')), ...(task ? taskEnvironment(task) : {}) };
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

  // ----- a project's dev server (Preview) ------------------------------------------------------------------------
  // The project's own script marked "Its dev server" (Scripts on the project's ⚙) is started from a conversation's bar
  // in the conversation's folder, in a terminal of the folder kept behind; the first address on this machine it prints
  // opens beside the conversation. A task's server is given the task's block of ports (PORT and MOZEL_PORT), so that
  // two tasks do not meet.
  const previews = new Map<string, { sessionId: string; url: string | null; carry: string }>();
  // After each turn of a conversation whose dev server serves, its page is checked in a view nobody sees
  // (main/page-check.ts): what it found stands by the conversation's field until the user sends it or puts it away.
  const pageChecks = new Map<string, PageCheck>();
  const checking = new Set<string>();
  const checkAgain = new Set<string>();
  // The views of the checks under way: held here, or the view (and its page with it) is collected while it loads.
  const checkViews = new Set<WebContentsView>();
  const openChecked = (url: string): CheckedPage => {
    const view = new WebContentsView({ webPreferences: { ...secureWebPreferences({ session: checkSession() }), backgroundThrottling: false } });
    checkViews.add(view);
    const contents = view.webContents;
    contents.setAudioMuted(true);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // It stays on the dev server: a page that moves elsewhere is not followed.
    const origin = new URL(url).origin;
    contents.on('will-navigate', (event, to) => {
      if (URL.canParse(to) && new URL(to).origin !== origin) event.preventDefault();
    });
    const heard: Record<'error' | 'failed' | 'gone', Array<(text: string) => void>> = { error: [], failed: [], gone: [] };
    contents.on('console-message', (details) => {
      if (details.level === 'error') for (const listener of heard.error) listener(problemLine(details.message, details.sourceId, details.lineNumber));
    });
    contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) for (const listener of heard.failed) listener(`${description} (${code})`);
    });
    contents.on('render-process-gone', (_event, details) => {
      for (const listener of heard.gone) listener(details.reason);
    });
    return {
      load: (address) => contents.loadURL(address),
      on: (event, listener) => void heard[event].push(listener),
      close: () => {
        checkViews.delete(view);
        if (!contents.isDestroyed()) contents.close();
      },
    };
  };
  const checkPreview = async (threadId: string): Promise<void> => {
    const url = previews.get(threadId)?.url;
    if (!url) return;
    if (checking.has(threadId)) {
      checkAgain.add(threadId);
      return;
    }
    checking.add(threadId);
    tellPreviews();
    try {
      const found = await checkPage(url, () => openChecked(url));
      if (previews.get(threadId)?.url === url) pageChecks.set(threadId, found);
    } finally {
      checking.delete(threadId);
      tellPreviews();
    }
    if (checkAgain.delete(threadId)) void checkPreview(threadId).catch(() => undefined);
  };
  // A check that could not be made (the view could not be made) leaves the last one as it was.
  previewTurnEnded = (threadId) => void checkPreview(threadId).catch(() => undefined);
  const previewScriptOf = (threadId: string): OwnScript | null => {
    const root = projectOf(threadId);
    return root ? (settings.get().ownScripts.find((script) => script.also === 'preview' && script.root === root) ?? null) : null;
  };
  const previewStates = (): Record<string, PreviewState> => {
    const out: Record<string, PreviewState> = {};
    for (const line of agents.list()) {
      const script = previewScriptOf(line.id);
      const live = previews.get(line.id);
      if (!script && !live) continue;
      const check = live?.url ? pageChecks.get(line.id) : undefined;
      out[line.id] = { name: script?.name ?? 'Dev server', status: live ? (live.url ? 'serving' : 'starting') : 'off', url: live?.url ?? null, check: check && check.url === live?.url ? { at: check.at, problems: check.problems } : null, checking: checking.has(line.id) };
    }
    return out;
  };
  let previewsSent = '';
  const tellPreviews = (): void => {
    const now = previewStates();
    const text = JSON.stringify(now);
    if (text === previewsSent) return;
    previewsSent = text;
    send('previews:update', now);
  };
  previewsChanged = tellPreviews;
  pty.on('output', (sessionId: string, data: string) => {
    for (const [threadId, live] of previews) {
      if (live.sessionId !== sessionId || live.url) continue;
      // An address may come in pieces, and in colours (Vite paints its port): read the plain text of the last lines.
      live.carry = (live.carry + stripAnsi(data)).slice(-4000);
      const found = localAddresses(live.carry)[0];
      if (!found) continue;
      live.url = found;
      live.carry = '';
      const tab = state.findAgentItem(threadId);
      if (tab) openBeside(tab.id, found);
      tellPreviews();
    }
  });
  pty.on('exited', (sessionId: string) => {
    for (const [threadId, live] of previews) {
      if (live.sessionId !== sessionId) continue;
      previews.delete(threadId);
      pageChecks.delete(threadId);
    }
    tellPreviews();
  });
  router.handle('agent:previews', () => {
    const now = previewStates();
    previewsSent = JSON.stringify(now);
    return now;
  });
  router.handle('agent:preview', async ({ threadId }) => {
    const tab = state.findAgentItem(threadId);
    if (!tab) return;
    const live = previews.get(threadId);
    // Pressed while it serves: its page again, beside the conversation.
    if (live) {
      if (live.url) openBeside(tab.id, live.url);
      return;
    }
    const script = previewScriptOf(threadId);
    if (!script) throw new Error('This project has no dev server: add one under Scripts in the project’s settings (⚙ on its row), as “Its dev server”');
    const task = tasks.ofThread(threadId);
    const project = await projectVars(task?.root ?? tab.cwd, script.name);
    // Pressed twice while its variables were read: one server.
    if (previews.has(threadId)) return;
    const env = { ...project, ...(task ? { ...taskEnvironment(task), ...(typeof task.port === 'number' ? { PORT: String(task.port) } : {}) } : {}) };
    const terminal = createTerminal('custom', { cwd: tab.cwd, title: script.name, command: script.command, env, background: true });
    const folder = state.folderOf(tab.id);
    if (folder) state.addToGroup(terminal.id, folder);
    previews.set(threadId, { sessionId: terminal.sessionId, url: null, carry: '' });
    tellPreviews();
  });
  router.handle('agent:preview-stop', async ({ threadId }) => {
    const live = previews.get(threadId);
    if (!live) return;
    previews.delete(threadId);
    tellPreviews();
    // The server is ended as at its prompt (^C), then its terminal goes with it (its words are kept nowhere else).
    await pty.interruptJob(live.sessionId);
    const terminal = Object.values(state.snapshot().items).find((item) => item.kind === 'terminal' && item.sessionId === live.sessionId);
    if (terminal) closeItem(terminal.id);
    else endForGood(live.sessionId);
    tellPreviews();
  });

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

  // ----- menu --------------------------------------------------------------------

  const activeWeb = (): WebItem | null => {
    const active = state.getActiveItem();
    return active?.kind === 'web' ? active : null;
  };

  const menuBare: MenuActions = {
    // A script's own key: the user's own script of that name for the project of the conversation in front first, then
    // the one its package.json names; beside that conversation, as from its terminal sign.
    runScriptNamed: (name) => {
      // The conversation in front, or the one shown beside what is (a script's terminal, run a moment ago, takes the front).
      const space = state.getActiveSpace();
      let item = state.getActiveItem();
      for (const itemId of space.layout?.itemIds ?? []) {
        if (item?.kind === 'agent') break;
        item = state.getItem(itemId);
      }
      if (item?.kind !== 'agent') return send('toast', { message: `“${name}” runs beside a conversation: bring one to the front first` });
      const root = tasks.ofThread(item.threadId)?.root ?? item.cwd;
      const own = settings.get().ownScripts.find((script) => script.root === root && script.name === name);
      if (own) return runOwnScript(item.id, own.id);
      void projectScripts(item.cwd).then((scripts) => {
        if (!scripts.scripts.some((script) => script.name === name)) return send('toast', { message: `${path.basename(item.cwd)} has no script called “${name}”` });
        return runScript(item.id, name);
      }).catch((error: unknown) => console.warn('[scripts] could not run:', error));
    },
    // ⌘T opens the search for a new tab, and ⌘T again puts it away. Opened another way (the address, ⌘L), ⌘T turns it
    // into a new tab's search.
    newTab: () => (overlay.showing('new') ? overlay.hide() : showPalette('new')),
    newTerminal: () => newTerminalHere(),
    newBoard: () => void createBoard().catch((err: unknown) => send('toast', { message: `Could not create a board: ${String(err)}` })),
    askCommand: () => uiCommand('ask-command'),
    closeItem: () => {
      const active = state.getActiveItem();
      if (active) void askToClose(active.id);
    },
    reload: () => {
      const web = activeWeb();
      if (web) tabs.reload(web.id);
    },
    forceReload: () => {
      const web = activeWeb();
      if (web) tabs.reload(web.id, true);
    },
    back: () => {
      const web = activeWeb();
      if (web) tabs.back(web.id);
    },
    forward: () => {
      const web = activeWeb();
      if (web) tabs.forward(web.id);
    },
    focusAddress: () => showPalette('current'),
    find: () => uiCommand('find'),
    history: () => uiCommand('toggle-history'),
    bookmarks: () => uiCommand('toggle-bookmarks'),
    settings: () => uiCommand('toggle-settings'),
    toggleFavorite: toggleFavoriteForActive,
    bookmarkPage: () => uiCommand('bookmark-page'),
    reopenClosed: () => {
      state.reopenClosed();
    },
    toggleMute: () => {
      const web = activeWeb();
      if (web) tabs.setMuted(web.id, !web.muted);
    },
    pictureInPicture: () => {
      const web = activeWeb();
      if (web) void togglePictureInPicture(web.id);
      else send('toast', { message: 'Picture in Picture works in a web tab' });
    },
    toggleReader: () => {
      if (activeWeb()) uiCommand('toggle-reader');
      else send('toast', { message: 'Reader View works in a web tab' });
    },
    // A command of the menu bar is a key the page never saw: the panel opens with no motion.
    askAboutPage: () => {
      const web = activeWeb();
      if (web) void openPageChat(web.id, true);
      else send('toast', { message: 'Ask About This Page works in a web tab' });
    },
    print: () => {
      const web = activeWeb();
      if (web) tabs.print(web.id);
      else send('toast', { message: 'Print works in a web tab' });
    },
    clearTerminal: () => uiCommand('clear-terminal'),
    // A terminal tab's own panes: the terminal in front, at its pane with the keyboard.
    splitTerminal: (side) => {
      const item = frontTerminal();
      if (!item) return send('toast', { message: 'Splitting works in a terminal' });
      cur()?.main.focusChrome();
      splitTerminal(item.id, null, side);
    },
    newShell: () => {
      const item = frontTerminal();
      if (!item) return send('toast', { message: 'Shells are a terminal’s' });
      cur()?.main.focusChrome();
      addShell(item.id);
    },
    cycleTerminalPane: (step) => {
      const item = frontTerminal();
      if (!item?.panes) return send('toast', { message: item ? 'This terminal has one shell' : 'Shells are a terminal’s' });
      const panes = withFocus(item, cycledPane(item, step));
      cur()?.main.focusChrome();
      if (panes) state.updateItem<TerminalItem>(item.id, { panes });
    },
    closeTerminalPane: () => {
      const item = frontTerminal();
      if (!item) return send('toast', { message: 'Shells are a terminal’s' });
      void closeTerminalPane(item.id, focusedPane(item));
    },
    layout: setLayout,
    tidyPanes: tidyActiveSplit,
    arrangeNext: arrangeActiveSplitNext,
    focusPane: () => uiCommand('toggle-focus'),
    nextPane: () => cyclePane(1),
    previousPane: () => cyclePane(-1),
    nextSplit: () => state.cycleSplit(1),
    previousSplit: () => state.cycleSplit(-1),
    newTerminalBeside: () => {
      const active = state.getActiveItem();
      const item = createTerminal('shell');
      if (active) showBeside(active.id, item.id);
    },
    toggleSidebar: () => uiCommand('toggle-sidebar'),
    toggleProjects: () => uiCommand('toggle-projects'),
    showLens: (lens) => showLens(lens),
    toggleAgents: () => uiCommand('toggle-agents'),
    toggleWall: () => uiCommand('toggle-wall'),
    toggleScore: () => uiCommand('toggle-score'),
    toggleTasks: () => uiCommand('toggle-tasks'),
    toggleReview: () => uiCommand('toggle-review'),
    replyNext: () => uiCommand('reply-next'),
    replyRead: () => uiCommand('reply-read'),
    dictate: () => uiCommand('dictate'),
    agentKey: (what) => uiCommand(what),
    goToQuestion: () => void asker.goTo(),
    nextItem: () => state.activateItemByOffset(1),
    previousItem: () => state.activateItemByOffset(-1),
    itemAt: (index) => state.activateItemAt(index),
    newSpace: () => state.createSpace(),
    newSpaceWithTab: () => {
      state.createSpace();
      showPalette('new');
    },
    splitRight: () => splitRight(),
    newPrivateSpace: () => state.createSpace(undefined, true),
    nextSpace: () => state.activateSpaceByOffset(1),
    previousSpace: () => state.activateSpaceByOffset(-1),
    zoomIn: () => (activeWeb() ? tabs.zoom(0.5) : uiCommand('zoom-in')),
    zoomOut: () => (activeWeb() ? tabs.zoom(-0.5) : uiCommand('zoom-out')),
    zoomReset: () => (activeWeb() ? tabs.zoom(null) : uiCommand('zoom-reset')),
    togglePageDevTools: () => tabs.toggleDevTools(),
    toggleChromeDevTools: () => cur()?.main.toggleChromeDevTools(),
    minimize: () => cur()?.win.minimize(),
    checkForUpdates: () => {
      // Where the answer is said (Settings › About › Updates), then the question: as Check now.
      openSettingsAt('About', 'Updates');
      void updater.check();
    },
    downloads: () => uiCommand('show-downloads'),
    manageExtensions: () => openSettingsAt('Extensions'),
    clearBrowsingData: () => openSettingsAt('Privacy', 'Clear browsing data'),
    importBrowser: () => openSettingsAt('General', 'Import from another browser'),
    keyboardShortcuts: () => openSettingsAt('Shortcuts'),
    showCrashLog: () => shell.showItemInFolder(crash.file),
    chromeWebStore: () => {
      const item = openInNewTab(storeSearchUrl('', storeBase), false);
      if (item) tabs.focusActive();
    },
    // Quit and Stop Agents: every agent's program ends, those the keeper holds too.
    quitAndStopAgents: () => {
      stopAgentsOnQuit = true;
      app.quit();
    },
    reopenClosedEntry,
    openVisited: (url) => {
      if (decideNavigation(url).action !== 'allow') return;
      const project = state.landingProject();
      const item = openInNewTab(url, false);
      if (item) state.landByMode(item.id, project);
      tabs.focusActive();
    },
    openFavorite: (id) => void openFavoriteAnywhere(id, false).catch((err: unknown) => send('toast', { message: err instanceof Error ? err.message : String(err) })),
    openBookmark: (id) =>
      void openBookmarkAnywhere(id, false)
        .then(() => tabs.focusActive())
        .catch((err: unknown) => send('toast', { message: err instanceof Error ? err.message : String(err) })),
    activateSpace: (id) => {
      state.activateSpace(id);
    },
    newWindow: () => void newWindow(),
    newPrivateWindow: () => void newPrivateWindow(),
    closeWindow: () => {
      const chrome = cur();
      if (chrome) void askToCloseWindow(chrome);
    },
    // The popup stands under the right end of the page's bar, inside the window (`popupCorner`).
    extensionAction: (dir) => void pressExtension(dir).catch((err: unknown) => send('toast', { message: err instanceof Error ? err.message : String(err) })),
    extensionOptions: (dir) => {
      const url = extensions.optionsUrl(dir);
      if (!url) return send('toast', { message: 'This extension has no options page' });
      if (!forExtensions.createTab(url, true)) send('toast', { message: 'Extensions do not run in a private space' });
    },
    setExtensionEnabled: (dir, enabled) => void extensions.setEnabled(dir, enabled).catch((err: unknown) => send('toast', { message: err instanceof Error ? err.message : String(err) })),
  };
  // With no window open (macOS keeps running), a command of the bar opens one first, on the space the last one showed;
  // a space chosen in the Spaces menu or the Dock opens on that space. New Window and the rest make their own.
  const NO_WINDOW_NEEDED = new Set<keyof MenuActions>(['newWindow', 'newPrivateWindow', 'closeWindow', 'minimize', 'showCrashLog', 'toggleChromeDevTools', 'quitAndStopAgents']);
  const menuActions = Object.fromEntries(
    Object.entries(menuBare).map(([name, act]) => [
      name,
      (...args: unknown[]) => {
        if (!NO_WINDOW_NEEDED.has(name as keyof MenuActions) && windows.all().length === 0) {
          if (name === 'activateSpace' && typeof args[0] === 'string') openWindowNow({ spaceId: args[0] });
          else openPlainWindow();
        }
        return (act as (...a: unknown[]) => unknown)(...args);
      },
    ]),
  ) as unknown as MenuActions;

  /** What the menus list now (main/menu.ts), each list no longer than the menu shows it. */
  const menuLive = (): MenuLive => {
    const front = state.getActiveSpace();
    const bookmarks = state.listBookmarks();
    return {
      closed: state.listClosed().slice(0, MENU_LIMITS.closed).map((entry) => ({ id: entry.itemId, title: entry.title, url: entry.url })),
      // In a private space nothing of the pages visited elsewhere is named (its own are never kept).
      visited: front.private ? [] : history.recent(MENU_LIMITS.visited).map((entry) => ({ url: entry.url, title: entry.title })),
      favorites: state
        .listFavorites()
        .slice(0, MENU_LIMITS.favorites)
        .map((favorite) => ({ id: favorite.id, title: favorite.title || favorite.split?.name || favorite.folder?.name || '', url: favorite.url })),
      bookmarks: bookmarks.slice(0, MENU_LIMITS.bookmarks).map((bookmark) => ({ id: bookmark.id, title: bookmark.title || bookmark.split?.name || '', url: bookmark.url, folder: bookmark.folder })),
      moreBookmarks: Math.max(0, bookmarks.length - MENU_LIMITS.bookmarks),
      spaces: state
        .listSpaces()
        .slice(0, MENU_LIMITS.spaces)
        .map((space) => ({ id: space.id, name: space.name, private: space.private, active: space.id === front.id })),
      extensions: extensions
        .list()
        .slice(0, MENU_LIMITS.extensions)
        .map((ext) => ({
          path: ext.path,
          name: ext.name,
          enabled: ext.enabled,
          loaded: ext.id !== null,
          hasAction: ext.hasAction,
          // What its button shows now (a popup it set or took away; its badge for the tab in front), as last read.
          hasPopup: buttonsShown.get(ext.path)?.hasPopup ?? ext.hasPopup,
          hasOptions: extensions.optionsPage(ext.path) !== null,
          badge: ext.enabled && ext.id !== null ? (buttonsShown.get(ext.path)?.badge ?? '') : '',
        })),
    };
  };
  /** What the bar was last built from; a build that would change nothing is not made. */
  let menuBuiltFrom = '';
  let menuTimer: NodeJS.Timeout | null = null;
  /**
   * Whether a menu of the bar is open (and since when, should its close never be heard): the bar is not replaced
   * under the pointer. Electron tells the bar's own Menu (its macOS controller is the whole bar's): every menu that
   * opens, the nested ones too, says "will show"; only a top-level one that closes says "will close". So a flag, not a count.
   */
  let menuOpen = false;
  let menuOpenSince = 0;
  /** The menu bar's signs, made once per name: the bar is built again often. */
  const menuSymbols = new Map<string, Electron.NativeImage>();
  const menuSymbolImage = (name: string): Electron.NativeImage => {
    let image = menuSymbols.get(name);
    if (!image) {
      image = nativeImage.createMenuSymbol(name);
      menuSymbols.set(name, image);
    }
    return image;
  };
  /**
   * The menu bar with the keys in force and the lists as they are: built at start, at once when the user changes a key,
   * and a moment after a list changes (`refreshMenuSoon`). Building it takes no focus and no key from anywhere: it is
   * the bar's items alone.
   */
  const applyMenuNow = (): void => {
    if (menuTimer) clearTimeout(menuTimer);
    menuTimer = null;
    if (menuOpen && Date.now() - menuOpenSince < 60_000) {
      // Built when the menu has closed (or a while later, should its close not be heard).
      menuTimer = setTimeout(applyMenuNow, 1000);
      return;
    }
    menuOpen = false;
    const live = menuLive();
    const keymap = resolveKeymap(settings.get().shortcuts, process.platform as Platform);
    const scriptKeys = settings.get().scriptKeys;
    const from = JSON.stringify([live, [...keymap], scriptKeys, keeperOn()]);
    if (from === menuBuiltFrom) return;
    menuBuiltFrom = from;
    const menu = Menu.buildFromTemplate(menuTemplate(menuActions, { appName: app.name, platform: process.platform, dev: isDev, keymap, scriptKeys, live, keeper: keeperOn(), ...(process.platform === 'darwin' ? { symbol: menuSymbolImage } : {}) }));
    menu.on('menu-will-show', () => {
      if (!menuOpen) menuOpenSince = Date.now();
      menuOpen = true;
    });
    menu.on('menu-will-close', () => {
      menuOpen = false;
    });
    Menu.setApplicationMenu(menu);
    // The Dock icon's menu, built with the bar from the same lists (menu.ts dockTemplate).
    if (process.platform === 'darwin') {
      app.dock?.setMenu(
        Menu.buildFromTemplate(
          dockTemplate(menuActions, live, process.platform, () => {
            front();
          }),
        ),
      );
    }
  };
  /** A list the menus show changed: the bar is built again within MENU_REFRESH_MS, once for any number of changes. */
  const refreshMenuSoon = (): void => {
    menuTimer ??= setTimeout(applyMenuNow, MENU_REFRESH_MS);
  };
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

  // ----- a page's own conversation (main/page-chat.ts) ---------------------------------------------------------------
  pageChats = new PageChats({
    chats: () => state.webItems().filter((item) => item.pageChat).map((item) => ({ item, private: state.isPrivateItem(item.id) })),
    item: (itemId) => state.webItem(itemId),
    isPrivate: (itemId) => state.isPrivateItem(itemId),
    setChat: (itemId, chat) => state.updateItem<WebItem>(itemId, { pageChat: chat }),
    // A thread of T3's in its "No project" (docs/decisions/0015-engine-to-t3.md D1), idle until the first question, on
    // the agent and model of Settings › Agents › Page questions, asking before it acts.
    make: async (title) => {
      // On Mozel's own AI for page questions (Settings › Agents): the chosen host's instance, model and effort.
      const { host: link, choice } = mozelAi.hostFor('page');
      const threadId = await link.launch({ text: '', title: title.slice(0, 80), instanceId: choice.instanceId, model: choice.model, effort: choice.effort, access: 'supervised', tags: ['mozel:page'] });
      // Until T3's list names it, the thread is nowhere to be read: waited for, so that the panel finds it at once.
      for (let tries = 0; tries < 100 && !link.line(threadId); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
      return { threadId };
    },
    thread: (threadId) => (hosts.isHosted(threadId) ? (hostFacts(threadId) ?? hostThread(threadId)) : agents.thread(threadId)),
    contents: (itemId) => tabs.contentsFor(itemId) ?? null,
    picture: async (itemId) => {
      const contents = tabs.contentsFor(itemId);
      if (!contents || contents.isDestroyed()) return null;
      const image = await contents.capturePage().catch(() => null);
      return image && !image.isEmpty() ? { mediaType: 'image/jpeg', data: pageJpeg(image) } : null;
    },
    quiet: (threadId) => {
      const host = hosts.of(threadId);
      if (host) {
        void host.interrupt(threadId).catch(() => undefined);
        return;
      }
      const thread = agents.thread(threadId);
      if (!thread) return;
      for (const queued of thread.queue) agents.editQueued(threadId, queued.id, null);
      agents.interrupt(threadId);
    },
    // Gone for good: T3's Delete for a thread that asked nothing or stood in a private space (decision 0015 D1).
    letGo: (threadId) => {
      const host = hosts.of(threadId);
      if (host) {
        void host.remove(threadId).catch((error: unknown) => console.warn(`[page-chat] a page conversation could not be deleted in ${host.name}:`, error instanceof Error ? error.message : error));
        return;
      }
      const folder = agents.thread(threadId)?.cwd;
      letConversationGo(threadId);
      if (folder && path.dirname(folder) === scratchDir) void rmdir(folder).catch(() => undefined);
    },
    // Settled in T3 (its Settled shelf keeps it; T3's own clients show it there) for one that asked something.
    keep: async (threadId) => {
      const host = hosts.of(threadId);
      if (host) {
        pageMarks.gone(threadId);
        await host.settle(threadId, true).catch((error: unknown) => console.warn(`[page-chat] a page conversation could not be settled in ${host.name}:`, error instanceof Error ? error.message : error));
        return;
      }
      const thread = agents.thread(threadId);
      if (!thread) return;
      if (!tasks.ofThread(threadId)) await tasks.wrap({ presetId: thread.presetId, cwd: thread.cwd, title: thread.title, threadId, tabId: null, quick: true });
      pageMarks.gone(threadId);
      door.revoke(threadId);
      try {
        agents.settle(threadId);
      } catch (error) {
        console.warn('[page-chat] a page conversation could not be settled:', error);
      }
    },
    focus: (itemId, keys) => send('pagechat:focus', { itemId, keys }),
    report: (message) => send('toast', { message }),
  });
  state.on('change', () => pageChats?.reconcile());
  pageChats.startup();

  // ----- a board's own conversation (main/board-chat.ts) -------------------------------------------------------------
  // A thread of T3's in its "No project", as a page's (decision 0015 D1), titled after the board (never untitled: T3
  // would name it with a run of its own), tagged mozel:board.
  boardChats = new BoardChats({
    chats: () => state.listItems().filter((item): item is BoardItem => item.kind === 'board' && Boolean(item.boardChat)).map((item) => ({ item, private: state.isPrivateItem(item.id) })),
    item: (itemId) => {
      const item = state.getItem(itemId);
      return item?.kind === 'board' ? item : undefined;
    },
    isPrivate: (itemId) => state.isPrivateItem(itemId),
    setChat: (itemId, chat) => state.updateItem<BoardItem>(itemId, { boardChat: chat }),
    make: async (title) => {
      // On Mozel's own AI for boards (Settings › Agents): the chosen host's instance, model and effort.
      const { host: link, choice } = mozelAi.hostFor('boards');
      const threadId = await link.launch({ text: '', title: title.slice(0, 80), instanceId: choice.instanceId, model: choice.model, effort: choice.effort, access: 'supervised', tags: ['mozel:board'] });
      for (let tries = 0; tries < 100 && !link.line(threadId); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
      return { threadId };
    },
    thread: (threadId) => (hosts.isHosted(threadId) ? (hostFacts(threadId) ?? hostThread(threadId)) : agents.thread(threadId)),
    hosted: (threadId) => hosts.isHosted(threadId),
    flush: () => keepBoards().then(() => undefined),
    text: (item) => readFile(item.path, 'utf8').then((text) => text, () => null),
    quiet: (threadId) => {
      const host = hosts.of(threadId);
      if (host) void host.interrupt(threadId).catch(() => undefined);
      else if (agents.thread(threadId)) agents.interrupt(threadId);
    },
    letGo: (threadId) => {
      const host = hosts.of(threadId);
      if (host) void host.remove(threadId).catch((error: unknown) => console.warn(`[board-chat] a board conversation could not be deleted in ${host.name}:`, error instanceof Error ? error.message : error));
      else if (agents.thread(threadId)) letConversationGo(threadId);
    },
    keep: async (threadId) => {
      const host = hosts.of(threadId);
      if (host) await host.settle(threadId, true).catch((error: unknown) => console.warn(`[board-chat] a board conversation could not be settled in ${host.name}:`, error instanceof Error ? error.message : error));
      else if (agents.thread(threadId)) agents.settle(threadId);
    },
    focus: (itemId, keys) => send('pagechat:focus', { itemId, keys }),
  });
  state.on('change', () => boardChats?.reconcile());
  boardChats.startup();
  /** Opens a page's conversation beside it; what stands in the way is said in a toast. */
  const openPageChat = async (itemId: string, keys: boolean): Promise<void> => {
    try {
      await pageChats?.open(itemId, keys);
    } catch (error) {
      send('toast', { message: error instanceof Error ? error.message : String(error) });
    }
  };

  // ----- lifecycle ---------------------------------------------------------------

  // Before the app goes, or a window, its page writes what saves itself (a board that was changed a moment ago) and
  // says how many boards could not be written: without this, quitting would drop the last change without a word. A page
  // that does not answer does not hold the app open.
  const keepBoards = (among: ReadonlyArray<ChromeWindow<Parts>> = windows.all()): Promise<number> =>
    Promise.all(
      among.map(
        (chrome) =>
          new Promise<number>((resolve) => {
            if (chrome.win.isDestroyed() || chrome.win.webContents.isCrashed()) return resolve(0);
            const timer = setTimeout(() => {
              chrome.kept = null;
              resolve(0);
            }, 2500);
            chrome.kept = (left) => {
              clearTimeout(timer);
              chrome.kept = null;
              resolve(left);
            };
            chrome.main.send('boards:keep', null);
          }),
      ),
    ).then((counts) => counts.reduce((sum, count) => sum + count, 0));
  let quitting = false;
  /** Quit and Stop Agents: the keeper's runs end with the rest (set by the menu's command, read by the quit). */
  let stopAgentsOnQuit = false;

  /** Windows whose close is being asked about (a second press while it is asked does nothing). */
  const closeAsked = new Set<string>();
  /**
   * A window was asked to close (its button, ⇧⌘W). What is lost with it is asked about first: files with changes (its
   * page goes with it); in a private window, a conversation or a terminal at work (they end with it). On Windows and
   * Linux the last window's close is Quit, as browsers have it there; on macOS the app stays.
   */
  const askToCloseWindow = async (chrome: ChromeWindow<Parts>): Promise<void> => {
    if (chrome.closing || chrome.win.isDestroyed() || closeAsked.has(chrome.key)) return;
    if (process.platform !== 'darwin' && windows.all().filter((other) => !other.closing).length <= 1) {
      app.quit();
      return;
    }
    closeAsked.add(chrome.key);
    try {
      await closeAfterAsking(chrome);
    } finally {
      closeAsked.delete(chrome.key);
    }
  };
  const closeAfterAsking = async (chrome: ChromeWindow<Parts>): Promise<void> => {
    const left = await keepBoards([chrome]);
    const spaceId = state.spaceShownIn(chrome.key);
    const space = spaceId ? state.getSpace(spaceId) : undefined;
    const items = (space?.itemIds ?? []).map((itemId) => state.getItem(itemId));
    const working = chrome.private
      ? items.filter((item) => (item?.kind === 'agent' && agents.working().includes(item.threadId)) || (item?.kind === 'terminal' && pty.get(item.sessionId)?.status === 'running')).length
      : 0;
    if (left > 0 || working > 0) {
      const lost = [
        ...(left > 0 ? [`${left} ${left === 1 ? 'board could' : 'boards could'} not be written: the last change may be lost.`] : []),
        ...(working > 0 ? [`${working === 1 ? 'A conversation or a terminal is' : `${working} conversations and terminals are`} at work in it: closing the window ends ${working === 1 ? 'it' : 'them'}, and erases everything in it.`] : []),
      ];
      const title = chrome.private ? 'Close Private Window?' : 'Close Window?';
      // Asked in the window that closes (its close button can be pressed while another window is in front).
      const yes = await windows.within(chrome.key, () => confirmed(destroyQuestion({ icon: working > 0 ? 'power' : 'file', title, detail: lost.join(' '), deed: left > 0 && working === 0 ? 'Close Without Saving' : 'Close Window' }), { at: 'window' }));
      if (!yes) return;
    }
    if (chrome.win.isDestroyed()) return;
    chrome.closing = true;
    // Its pages leave it first: they live on (out of sight) while their space stays.
    tabs.removeStage(chrome.key);
    chrome.win.close();
  };

  /**
   * A space goes with the window that showed it: a private window's always (everything in it ends: its conversations,
   * its terminals' programs, its pages, and the memory of its session), a space New Window made while it holds no tab.
   */
  const removeWindowSpace = (spaceId: string): void => {
    const space = state.getSpace(spaceId);
    if (!space) return;
    if (space.private) {
      for (const itemId of [...space.itemIds]) {
        const item = state.getItem(itemId);
        if (item?.kind === 'terminal' && pty.get(item.sessionId)) pty.kill(item.sessionId);
        if (item && item.kind !== 'web') closeItem(itemId);
      }
    }
    removeSpace(spaceId, true);
  };

  /** A window closed: its own views go (none of them outlives it), and its space stays or goes (`state.closeWindow`). */
  const windowClosed = (chrome: ChromeWindow<Parts>): void => {
    tabs.removeStage(chrome.key);
    const parts = chrome.parts;
    chrome.parts = null;
    if (parts) {
      if (fillUp === parts.fillView) fillUp = null;
      parts.extPopup.close();
      askViews.delete(parts.askView.webContentsId);
      parts.askView.destroy();
      parts.fillView.destroy();
      parts.overlay.destroy();
    }
    windows.remove(chrome.key);
    // Quitting closes every window: what they showed is what comes back at the next start.
    if (quitting) return;
    const { spaceId, remove } = state.closeWindow(chrome.key);
    if (spaceId && remove) removeWindowSpace(spaceId);
    saver.schedule(saveState);
    refreshMenuSoon();
  };

  /** What a chrome window does with the rest of main: its stage, its focus and keyboard, where it stands, its close. Once for each window. */
  const wireWindow = (chrome: ChromeWindow<Parts>): void => {
    const { win, key } = chrome;
    const contents = win.webContents;
    tabs.addStage(key, win);
    // The reply strip counts its seconds only while the user is here; the menu bar lists what the window in front shows.
    win.on('focus', () => {
      chrome.main.send('window:focus', { focused: true });
      refreshMenuSoon();
    });
    const away = (): void => {
      chrome.main.send('window:focus', { focused: false });
      setRecording(false, chrome);
    };
    if (chrome.parts) chrome.parts.away = away;
    // The palette taking the keyboard is not the window going away: it stands over this window, a part of it
    // (main/overlay.ts); where the keyboard goes from there, the palette says.
    win.on('blur', () => {
      if (chrome.parts?.overlay.isVisible()) return;
      away();
    });
    contents.on('did-start-loading', () => setRecording(false, chrome));
    // The keyboard went to the chrome page or the palette: the field the list was under has lost it.
    contents.on('focus', () => autofill?.hideList());
    chrome.parts?.overlay.webContents.on('focus', () => autofill?.hideList());
    // Where it stands, for the next start (a private window is never brought back).
    const keepBounds = (): void => {
      if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
      state.setWindowBounds(key, win.getNormalBounds());
      saver.schedule(saveState);
    };
    win.on('moved', keepBounds);
    win.on('resized', keepBounds);
    keepBounds();
    // The chrome page's own renderer died: log it and bring the UI back; the web views survive.
    contents.on('render-process-gone', (_event, details) => {
      crash.record('chrome-renderer-gone', `${details.reason} (exit ${details.exitCode})`);
      if (details.reason !== 'clean-exit') {
        setTimeout(() => {
          if (!contents.isDestroyed()) contents.reload();
        }, 300);
        // A reloaded page starts from the arguments it was created with: tell it what holds now.
        contents.once('did-finish-load', () => chrome.main.send('scheme:changed', schemeOf(key)));
      }
    });
    win.on('close', (event) => {
      if (quitting || chrome.closing) return;
      event.preventDefault();
      void askToCloseWindow(chrome);
    });
    win.on('closed', () => windowClosed(chrome));
  };
  wireWindow(firstWindow);

  /** Where a new window stands: a step below and right of the window in use, at its size (the system's place with none). */
  const cascade = (): Rectangle | null => {
    const from = cur()?.win;
    if (!from || from.isDestroyed() || from.isFullScreen()) return null;
    const bounds = from.getNormalBounds();
    return { ...bounds, x: bounds.x + WINDOW_CASCADE, y: bounds.y + WINDOW_CASCADE };
  };
  /**
   * Opens a chrome window: on a new space of its own (`made`, New Window), on a new private space (`private`), or on
   * `spaceId` (a space no window shows) else the one the last window showed else a free one. It is the window in use.
   */
  const openWindowNow = (how: { made?: boolean; private?: boolean; spaceId?: string | null; madeHere?: boolean; bounds?: Rectangle | null; focus?: boolean } = {}): ChromeWindow<Parts> => {
    const bounds = how.bounds !== undefined ? how.bounds : cascade();
    const key = windows.nextKey();
    state.openWindow(key, { made: how.made === true, private: how.private === true, spaceId: how.spaceId ?? null, madeHere: how.madeHere === true });
    const chrome = makeWindow(key, { private: how.private === true, bounds, focus: how.focus !== false });
    wireWindow(chrome);
    windows.noteFront(key);
    refreshMenuSoon();
    return chrome;
  };
  openPlainWindow = () => openWindowNow();
  /** New Window: a window of its own on a new space, with ⌘T's palette open (the tab is made by what is typed there). */
  const newWindow = (): ChromeWindow<Parts> => {
    const chrome = openWindowNow({ made: true });
    windows.within(chrome.key, () => showPalette('new'));
    return chrome;
  };
  /** New Private Window: a window on a new private space; closing it erases everything in it (`removeWindowSpace`). */
  const newPrivateWindow = (): ChromeWindow<Parts> => {
    const chrome = openWindowNow({ private: true });
    windows.within(chrome.key, () => showPalette('new'));
    return chrome;
  };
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
      // opens again. (The end-to-end tests quit with turns running: MOZEL_QUIT_ASK=none.) (A conversation whose program
      // runs in the keeper is not cut by a quit: it is not counted, unless all are stopped.)
      const working = process.env['MOZEL_QUIT_ASK'] === 'none' ? 0 : (stopAgentsOnQuit ? agents.working() : agents.cutByQuit()).length;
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
      replyTerminal: (text) => {
        const active = state.getActiveItem();
        if (active?.kind === 'terminal') pty.reply(active.sessionId, text);
      },
      uiCommand,
      showPalette,
      overlayContents: () => firstWindow.parts?.overlay.webContents ?? firstWindow.win.webContents,
      overlayVisible: () => overlay.isVisible(),
      sampleQuestion: (kind) => {
        asker.cancel('sample');
        if (!kind) return;
        const active = state.getActiveItem();
        const samples: Record<typeof kind, Question> = {
          request: permissionQuestion({ origin: 'https://example.com', permission: 'media', detail: null, rememberable: true }),
          offer: {
            kind: 'offer',
            raised: 'you',
            icon: 'key',
            title: ['Save this password?'],
            detail: [{ site: 'mina@example.com' }, ' at ', { site: 'example.com' }],
            note: 'Sealed with your Keychain, kept on this Mac.',
            remember: null,
            actions: [
              { id: 'not-now', label: 'Not Now', role: 'out' },
              { id: 'save', label: 'Save', role: 'go' },
            ],
            start: null,
          },
          destroy: destroyQuestion({ icon: 'file', title: 'Close this tab?', detail: 'A sample of a question before something is lost.', deed: 'Close Tab' }),
          notice: {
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
        };
        const about: About = kind === 'notice' || !active ? { at: 'window' } : kind === 'destroy' ? { at: 'item', itemId: active.id } : { at: 'address', itemId: active.id };
        void asker.ask(samples[kind], about, { id: 'sample', still: true });
      },
      askShot: () => {
        const askView = firstWindow.parts?.askView;
        return askView?.isUp() ? { contents: askView.view.webContents, bounds: askView.view.getBounds() } : null;
      },
      find: (text) => {
        const active = state.getActiveItem();
        if (active?.kind === 'web') tabs.find(active.id, text, true, false);
      },
      setTheme,
      // Colours are each space's: a tour's colour paints the space in front, as Settings does.
      setColour: (colour) => {
        state.setSpaceColours(state.getActiveSpace().id, { colour });
        announceScheme();
        return Promise.resolve();
      },
      toggleFavorite: toggleFavoriteForActive,
      setLayout,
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
  replyTerminal: (text: string) => void;
  uiCommand: (command: UiCommand) => void;
  showPalette: (mode: PaletteMode, query?: string) => void;
  overlayContents: () => WebContents;
  overlayVisible: () => boolean;
  find: (text: string) => void;
  /** Puts a sample question of this kind (null: takes it away). */
  sampleQuestion: (kind: 'request' | 'offer' | 'destroy' | 'notice' | null) => void;
  /** The view that draws questions in the main window, and where it is while one is up. */
  askShot: () => { contents: WebContents; bounds: Rectangle } | null;
  setTheme: (theme: ThemeSetting) => Promise<void>;
  /** The main colour of the app (Appearance). */
  setColour: (colour: string | null) => Promise<void>;
  toggleFavorite: () => void;
  setLayout: (kind: LayoutKind) => void;
}

type SmokeStep =
  | { open: string; background?: boolean }
  | { url: string }
  | { terminal: true }
  | { write: string }
  /** A session that runs `agent` as an agent preset would (the tour uses a stand-in for an AI CLI). */
  | { agent: string; title?: string }
  /** A reply to the active terminal: the text, then Enter as a key of its own. */
  | { reply: string }
  | { command: UiCommand }
  | { palette: string; mode?: PaletteMode }
  | { find: string }
  | { theme: ThemeSetting }
  /** The app's main colour ('#rrggbb'), or null for the built-in palettes. */
  | { colour: string | null }
  /** A new space with this name, opened; `colour` gives it a main colour of its own. */
  | { space: { name: string; colour?: string | null } }
  /** Opens the space at this index. */
  | { activateSpace: number }
  /** Opens the colour palette of the space at this index, as its menu's "Colour…" does. */
  | { spaceColour: number }
  /** The active page becomes a favorite of the open space (or stops being one); `everywhere` keeps it in every space. */
  | { favorite: true; everywhere?: boolean }
  | { layout: LayoutKind }
  | { activate: number }
  /** The first item of the open space whose address holds these words (places shift as scenes open tabs). */
  | { activateUrl: string }
  /** Split pane `pane` on `zone`, placing the item at list index `item` there. */
  | { insert: { pane: number; zone: 'left' | 'right' | 'top' | 'bottom'; item: number | string } }
  /** Group the items at these list indexes under `name` (collapsed when asked). */
  | { group: number[]; name?: string; collapsed?: boolean }
  /** Bookmark the active page, optionally into a folder. */
  | { bookmark: string | null }
  /** Rename / collapse / favorite / put into the named folder the split that is shown. */
  | { split: { name?: string; collapsed?: boolean; favorite?: boolean; folder?: string; pinned?: boolean } }
  | { click: string } // CSS selector in the chrome page (dev only)
  /** Text and a key for whatever has the keyboard in the chrome page (dev only). */
  | { type: string }
  | { press: 'Enter' | 'Escape' }
  | { wait: number }
  | { capture: string }
  /** A sample question of this kind, as the app would ask it (null takes it away again). */
  | { question: 'request' | 'offer' | 'destroy' | 'notice' | null }
  /** Contrast audit of the chrome page (and the palette or a question when one shows): writes `<name>.contrast.json`. */
  | { audit: string };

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
  const audit = async (name: string) => {
    const pages: Array<{ page: string; contents: WebContents }> = [{ page: 'window', contents: ctx.window.win.webContents }];
    if (ctx.overlayVisible()) pages.push({ page: 'palette', contents: ctx.overlayContents() });
    const question = ctx.askShot();
    if (question) pages.push({ page: 'question', contents: question.contents });
    const findings: Array<ContrastFinding & { page: string }> = [];
    for (const { page, contents } of pages) {
      const list = (await contents.executeJavaScript(CONTRAST_AUDIT)) as ContrastFinding[];
      for (const finding of list) findings.push({ page, ...finding });
    }
    await writeFile(path.join(dir, `${name}.contrast.json`), JSON.stringify(findings, null, 2));
  };
  /** The first item of the open space whose address holds `words`. */
  const byUrl = (words: string): string | undefined =>
    ctx.state.getActiveSpace().itemIds.find((id) => {
      const item = ctx.state.getItem(id);
      return item?.kind === 'web' && item.url.includes(words);
    });
  for (const step of steps) {
    console.log(`[smoke] ${JSON.stringify(step)}`);
    if ('open' in step) ctx.openInNewTab(step.open, step.background === true);
    else if ('url' in step) ctx.openUrl(step.url, ctx.state.getActiveItem()?.id, false);
    else if ('terminal' in step) ctx.createTerminal('shell');
    else if ('write' in step) ctx.writeTerminal(step.write);
    else if ('agent' in step) ctx.createTerminal('custom', step.title === undefined ? { command: step.agent } : { command: step.agent, title: step.title });
    else if ('reply' in step) ctx.replyTerminal(step.reply);
    else if ('command' in step) ctx.uiCommand(step.command);
    else if ('palette' in step) ctx.showPalette(step.mode ?? 'new', step.palette);
    else if ('find' in step) ctx.find(step.find);
    else if ('question' in step) ctx.sampleQuestion(step.question);
    else if ('theme' in step) await ctx.setTheme(step.theme);
    else if ('colour' in step) await ctx.setColour(step.colour);
    else if ('space' in step) {
      const space = ctx.state.createSpace(step.space.name);
      if (step.space.colour !== undefined) ctx.state.setSpaceColour(space.id, step.space.colour);
    } else if ('activateSpace' in step) {
      const space = ctx.state.snapshot().spaces[step.activateSpace];
      if (space) ctx.state.activateSpace(space.id);
    } else if ('spaceColour' in step) {
      const space = ctx.state.snapshot().spaces[step.spaceColour];
      if (space) ctx.window.send('ui:space-colour', { spaceId: space.id });
    }
    else if ('favorite' in step) {
      ctx.toggleFavorite();
      const active = ctx.state.getActiveItem();
      const favorite = step.everywhere && active?.kind === 'web' ? ctx.state.findFavoriteByUrl(active.url) : undefined;
      if (favorite) ctx.state.setFavoriteSpace(favorite.id, null);
    }
    else if ('layout' in step) ctx.setLayout(step.layout);
    else if ('activate' in step) ctx.state.activateItemAt(step.activate);
    else if ('activateUrl' in step) {
      const id = byUrl(step.activateUrl);
      if (id) ctx.state.activateItem(id);
    } else if ('insert' in step) {
      const id = typeof step.insert.item === 'string' ? byUrl(step.insert.item) : ctx.state.getActiveSpace().itemIds[step.insert.item];
      if (id) ctx.state.insertPane(step.insert.pane, id, step.insert.zone);
    } else if ('group' in step) {
      const ids = step.group.map((i) => ctx.state.getActiveSpace().itemIds[i]).filter((id): id is string => Boolean(id));
      const [first, ...rest] = ids;
      const group = first ? ctx.state.createGroup(first, step.name ?? 'Group') : null;
      if (group) {
        for (const id of rest) ctx.state.addToGroup(id, group.id);
        if (step.collapsed) ctx.state.toggleGroup(group.id);
      }
    } else if ('split' in step) {
      const shown = ctx.state.getActiveSpace().layout?.splitId;
      if (shown) {
        if (step.split.name) ctx.state.renameSplit(shown, step.split.name);
        if (step.split.favorite) ctx.state.addSplitFavorite(shown);
        if (step.split.folder) {
          const group = ctx.state.getActiveSpace().groups.find((g) => g.name === step.split.folder) ?? ctx.state.createEmptyGroup(step.split.folder);
          ctx.state.addToGroup(shown, group.id);
        }
        if (step.split.collapsed) ctx.state.toggleSplit(shown);
        if (step.split.pinned) ctx.state.pinSplit(shown, true);
      }
    } else if ('bookmark' in step) {
      const active = ctx.state.getActiveItem();
      if (active?.kind === 'web' && active.url) ctx.state.addBookmark(active.url, active.title, active.favicon, step.bookmark);
    } else if ('click' in step) {
      const selector = JSON.stringify(step.click);
      await ctx.window.win.webContents.executeJavaScript(`(() => { const el = document.querySelector(${selector}); if (el) { if (typeof el.focus === 'function') el.focus(); el.click(); } return Boolean(el); })()`);
    } else if ('type' in step) await ctx.window.win.webContents.insertText(step.type);
    else if ('press' in step) {
      for (const type of ['keyDown', 'keyUp'] as const) ctx.window.win.webContents.sendInputEvent({ type, keyCode: step.press });
    } else if ('wait' in step) await sleep(step.wait);
    else if ('capture' in step) await capture(step.capture);
    else if ('audit' in step) await audit(step.audit);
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
