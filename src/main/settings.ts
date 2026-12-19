// User settings with defaults. Stored as JSON in userData.

import path from 'node:path';
import { hexColour } from '../shared/colour.ts';
import { projectEnvFrom, type ProjectEnv } from '../shared/project-env.ts';
import { trayKeepFrom, type TrayKeep } from '../shared/trays.ts';
import {
  DEFAULT_NOTIFICATIONS,
  DEFAULT_TERMINAL_SETTINGS,
  type NotificationSettings,
  AGENT_PRESETS,
  type AgentPreset,
  type Settings,
  type TerminalSettings,
  type ThemeSetting, ACCENTS, type AccentSetting, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, REVIEW_WIDTH, SECTION_NAMES, type SectionName, type ShellLayout, type ScriptKey } from '../shared/ipc.ts';
import { DEFAULT_SEARCH_TEMPLATE } from '../shared/url.ts';
import { sanitizeOverrides } from '../shared/commands.ts';
import { DEFAULT_MATERIAL, FORMER_THROUGH, sanitizeMaterial, type MaterialSettings } from '../shared/material.ts';
import { ownScriptsFrom, scriptKeysFrom, type OwnScript } from '../shared/tasks.ts';
import { type UpdateSettings } from '../shared/updates.ts';
import type { Platform } from '../shared/keys.ts';
import { ZOOM_STEPS } from '../shared/zoom.ts';
import { PAGE_CHAT_WIDTH, type PageChatSetting } from '../shared/page-chat.ts';
import { DEFAULT_AI_CHOICE, mozelAiFrom, pageChoiceFromOld, type AiChoice, type AiUse } from '../shared/mozel-ai.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

/**
 * The settings file's format version. How older versions are read:
 * - Below 3: the glass's stored 18 % (the old default, stored whether or not anyone chose it) is read as the new default.
 * - Below 6: a site zoom that is not one of Chrome's steps (110, 90, 67 %, shared/zoom.ts) is dropped, so the site is
 *   at 100 % again.
 * - Below 7: tools on (`t3Browser`) with the door's switch off reads as the door open, since the tools used to open it.
 *   From 7 the door's own switch opens it, and turning the tools on opens it with them.
 * - Below 8: Keep sessions (`terminal.persistSessions`) is read as on, the new default; the file held the whole terminal
 *   record whether or not anyone touched the switch.
 * - Below 9: automatic update checks (`updates.auto`) are read as on, the new default, for the same reason.
 * Removed settings are never read from a file, accepted by `settings:set` or imported; the app behaves as their default
 * did. The light model's three former switches (`agentSuggest`, `scoreNotes`, `nameTasks`) map to `lightModel`, off if
 * any of the three was off. Saved themes (`themes`) are written back as read but never offered. Saved prompts and agent
 * presets are not read (removed-settings.ts keeps a copy once).
 */
export const SETTINGS_VERSION = 9;
/** From this version the door's own switch alone opens it. */
const DOOR_SWITCH_FROM = 7;
/** From this version a file's Keep sessions value is the user's own choice. */
const KEEP_SESSIONS_FROM = 8;
/** From this version a file's automatic update checks value is the user's own choice. */
const AUTO_UPDATES_FROM = 9;
/** From this version every site zoom in a file is one of Chrome's steps. */
const ZOOM_STEPS_FROM = 6;
/** A page's zoom when its site has none of its own (not a setting). */
const DEFAULT_ZOOM = 100;
/** How long a hidden web tab keeps its renderer before it sleeps (not a setting). */
export const SLEEP_AFTER_MINUTES = 60;
/** Keys that are no longer settings but are written back as read (never shown, never used). */
const KEPT_AS_THEY_ARE = ['themes'] as const;

export class SettingsStore {
  private settings: Settings = {
    shell: { sidebar: 'full', sidebarWidth: SIDEBAR_DEFAULT, bookmarksOpen: true, favoritesOpen: false, pageChatWidth: PAGE_CHAT_WIDTH.default, projects: 'full', projectsWidth: SIDEBAR_DEFAULT, projectFolds: [], reviewWidth: null, focusMode: false },
    searchTemplate: DEFAULT_SEARCH_TEMPLATE,
    theme: 'system',
    accent: 'mono',
    colour: null,
    darkSites: [],
    summonShortcut: null,
    floatShortcut: null,
    windowShotShortcut: null,
    scriptKeys: [],
    notesDir: null,
    externalLinks: 'little',
    agentSendKey: 'return',
    reviewSplit: false,
    reviewIgnoreSpace: false,
    lightModel: true,
    t3: false,
    orca: false,
    pageChat: { presetId: null, model: null },
    mozelAi: { default: { ...DEFAULT_AI_CHOICE }, uses: {} },
    agentsAwake: true,
    dictation: '',
    ownScripts: [],
    projectEnv: [],
    trayKeep: [],
    door: false,
    t3Browser: false,
    updates: { auto: true },
    terminal: { ...DEFAULT_TERMINAL_SETTINGS },
    downloadsDir: null,
    askWhereToSave: true,
    archiveAfterHours: 0,
    clearSettledAfterDays: 0,
    worktreeDir: null,
    worktreeDirsUsed: [],
    notifications: { ...DEFAULT_NOTIFICATIONS },
    startup: 'restore',
    siteZoom: {},
    uiScale: 100,
    material: { ...DEFAULT_MATERIAL },
    blockTrackers: true,
    autoPip: true,
    extensionUpdates: true,
    shortcuts: {},
  };

  /** The file's values for KEPT_AS_THEY_ARE, written back untouched. */
  private kept: Record<string, unknown> = {};
  private readonly file: string;
  private readonly platform: Platform;

  constructor(file: string, platform: Platform = process.platform as Platform) {
    this.file = file;
    this.platform = platform;
  }

  async load(): Promise<void> {
    const raw = (await readJsonFile(this.file)) as (Partial<Settings> & { version?: unknown }) | null;
    if (!raw) return;
    const version = typeof raw.version === 'number' ? raw.version : 0;
    // raw.searchTemplate is not read: the search engine is Google, not a setting (shared/url.ts).
    if (raw.theme === 'system' || raw.theme === 'light' || raw.theme === 'dark') this.settings.theme = raw.theme;
    if (typeof raw.accent === 'string' && (ACCENTS as readonly string[]).includes(raw.accent)) this.settings.accent = raw.accent;
    // Removed settings are not read below; saved themes are kept as they are.
    const old = raw as Record<string, unknown>;
    for (const key of KEPT_AS_THEY_ARE) if (old[key] !== undefined) this.kept[key] = old[key];
    this.settings.colour = hexColour(raw.colour);
    const shell = raw.shell as Partial<ShellLayout> | undefined;
    if (shell && typeof shell === 'object') {
      if (shell.sidebar === 'full' || shell.sidebar === 'rail' || shell.sidebar === 'hidden') this.settings.shell.sidebar = shell.sidebar;
      if (typeof shell.sidebarWidth === 'number' && Number.isFinite(shell.sidebarWidth)) this.settings.shell.sidebarWidth = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(shell.sidebarWidth)));
      if (typeof shell.bookmarksOpen === 'boolean') this.settings.shell.bookmarksOpen = shell.bookmarksOpen;
      if (typeof shell.favoritesOpen === 'boolean') this.settings.shell.favoritesOpen = shell.favoritesOpen;
      if (typeof shell.focusMode === 'boolean') this.settings.shell.focusMode = shell.focusMode;
      if (typeof shell.pageChatWidth === 'number' && Number.isFinite(shell.pageChatWidth)) this.settings.shell.pageChatWidth = Math.min(PAGE_CHAT_WIDTH.max, Math.max(PAGE_CHAT_WIDTH.min, Math.round(shell.pageChatWidth)));
      if (shell.projects === 'full' || shell.projects === 'hidden') this.settings.shell.projects = shell.projects;
      if (typeof shell.projectsWidth === 'number' && Number.isFinite(shell.projectsWidth)) this.settings.shell.projectsWidth = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(shell.projectsWidth)));
      if (typeof shell.reviewWidth === 'number' && Number.isFinite(shell.reviewWidth)) this.settings.shell.reviewWidth = Math.min(REVIEW_WIDTH.max, Math.max(REVIEW_WIDTH.min, Math.round(shell.reviewWidth)));
      if (Array.isArray(shell.projectFolds)) this.settings.shell.projectFolds = SECTION_NAMES.filter((one) => (shell.projectFolds as unknown[]).includes(one));
    }
    // raw.searchEngines is not read: there are no site search keywords.
    if (Array.isArray(raw.darkSites)) this.settings.darkSites = raw.darkSites.filter((h): h is string => typeof h === 'string' && h.length > 0).map((h) => h.toLowerCase());
    if (typeof raw.summonShortcut === 'string' && raw.summonShortcut) this.settings.summonShortcut = raw.summonShortcut.slice(0, 60);
    if (typeof raw.floatShortcut === 'string' && raw.floatShortcut) this.settings.floatShortcut = raw.floatShortcut.slice(0, 60);
    if (typeof raw.windowShotShortcut === 'string' && raw.windowShotShortcut) this.settings.windowShotShortcut = raw.windowShotShortcut.slice(0, 60);
    this.settings.scriptKeys = scriptKeysFrom(raw.scriptKeys);
    if (typeof raw.notesDir === 'string' && raw.notesDir) this.settings.notesDir = raw.notesDir;
    if (raw.externalLinks === 'little' || raw.externalLinks === 'tab') this.settings.externalLinks = raw.externalLinks;
    if (raw.agentSendKey === 'return' || raw.agentSendKey === 'command-return') this.settings.agentSendKey = raw.agentSendKey;
    if (typeof raw.reviewSplit === 'boolean') this.settings.reviewSplit = raw.reviewSplit;
    if (typeof raw.reviewIgnoreSpace === 'boolean') this.settings.reviewIgnoreSpace = raw.reviewIgnoreSpace;
    // One switch for the light model's helpers; an older file holds three, and any of them off turns it off.
    if (typeof raw.lightModel === 'boolean') this.settings.lightModel = raw.lightModel;
    else this.settings.lightModel = !(old['agentSuggest'] === false || old['scoreNotes'] === false || old['nameTasks'] === false);
    if (typeof raw.orca === 'boolean') this.settings.orca = raw.orca;
    if (typeof raw.t3 === 'boolean') this.settings.t3 = raw.t3;
    this.settings.pageChat = pageChatFrom(raw.pageChat);
    if (typeof raw.agentsAwake === 'boolean') this.settings.agentsAwake = raw.agentsAwake;
    if (typeof raw.dictation === 'string' && raw.dictation.length <= 2000) this.settings.dictation = raw.dictation;
    this.settings.ownScripts = ownScriptsFrom(raw.ownScripts);
    this.settings.projectEnv = projectEnvFrom(raw.projectEnv);
    this.settings.trayKeep = trayKeepFrom(raw.trayKeep);
    // Open only if the file says so explicitly, or if an older file had the tools on (they opened it then).
    this.settings.t3Browser = raw.t3Browser === true;
    this.settings.door = raw.door === true || (version < DOOR_SWITCH_FROM && this.settings.t3Browser);
    if (raw.updates && typeof raw.updates === 'object') this.settings.updates = updateSettingsFrom(raw.updates);
    if (version < AUTO_UPDATES_FROM) this.settings.updates = { ...this.settings.updates, auto: true };
    if (typeof raw.downloadsDir === 'string' && raw.downloadsDir) this.settings.downloadsDir = raw.downloadsDir;
    if (typeof raw.askWhereToSave === 'boolean') this.settings.askWhereToSave = raw.askWhereToSave;
    if (typeof raw.archiveAfterHours === 'number' && raw.archiveAfterHours >= 0) this.settings.archiveAfterHours = raw.archiveAfterHours;
    if (typeof raw.clearSettledAfterDays === 'number' && Number.isInteger(raw.clearSettledAfterDays) && raw.clearSettledAfterDays >= 0 && raw.clearSettledAfterDays <= 365) this.settings.clearSettledAfterDays = raw.clearSettledAfterDays;
    if (typeof raw.worktreeDir === 'string' && path.isAbsolute(raw.worktreeDir)) this.settings.worktreeDir = path.resolve(raw.worktreeDir);
    if (Array.isArray(raw.worktreeDirsUsed)) this.settings.worktreeDirsUsed = raw.worktreeDirsUsed.filter((dir): dir is string => typeof dir === 'string' && path.isAbsolute(dir)).slice(-20);
    if (raw.notifications && typeof raw.notifications === 'object') this.settings.notifications = { ...DEFAULT_NOTIFICATIONS, ...pickKnown(raw.notifications, DEFAULT_NOTIFICATIONS) };
    if (raw.startup === 'restore' || raw.startup === 'fresh') this.settings.startup = raw.startup;
    // raw.defaultZoom is not read: a page without its own zoom is at 100 %.
    if (typeof raw.uiScale === 'number' && raw.uiScale >= 90 && raw.uiScale <= 150) this.settings.uiScale = raw.uiScale;
    // The glass is the only material: a kind, a light or Window blur in an older file is dropped. Its transparency was on
    // another scale there (shared/material.ts, openShare), so a file that still names a kind starts at the default.
    if (raw.material !== undefined) {
      this.settings.material = sanitizeMaterial(raw.material);
      const before = typeof raw.material === 'object' && raw.material !== null && 'kind' in raw.material;
      if (before || (version < 3 && this.settings.material.through === FORMER_THROUGH)) this.settings.material.through = DEFAULT_MATERIAL.through;
    }
    if (typeof raw.blockTrackers === 'boolean') this.settings.blockTrackers = raw.blockTrackers;
    if (typeof raw.autoPip === 'boolean') this.settings.autoPip = raw.autoPip;
    if (typeof raw.extensionUpdates === 'boolean') this.settings.extensionUpdates = raw.extensionUpdates;
    // raw.securityKeys and raw.browserSignIn are not read (shared/web-features.ts): browser sign-in is never offered, WebAuthn always.
    this.settings.shortcuts = sanitizeOverrides(raw.shortcuts, this.platform);
    if (raw.siteZoom && typeof raw.siteZoom === 'object') {
      for (const [host, percent] of Object.entries(raw.siteZoom as Record<string, unknown>)) {
        // Older format: only a zoom that is one of the steps is kept.
        if (version < ZOOM_STEPS_FROM && !(typeof percent === 'number' && ZOOM_STEPS.includes(percent))) continue;
        if (typeof percent === 'number' && percent >= 25 && percent <= 500 && percent !== DEFAULT_ZOOM && host.length < 300) this.settings.siteZoom[host] = percent;
      }
    }
    if (raw.terminal && typeof raw.terminal === 'object') this.settings.terminal = { ...DEFAULT_TERMINAL_SETTINGS, ...pickKnown(raw.terminal, DEFAULT_TERMINAL_SETTINGS) };
    if (version < KEEP_SESSIONS_FROM) this.settings.terminal.persistSessions = true;
    // Presets are not a setting (shared/ipc.ts `AGENT_PRESETS`); a file's presets are read only for the migration below.
    // Mozel's own AI (shared/mozel-ai.ts) is read as stored; a file without it carries its Page questions row (one of that
    // file's presets and a model) into the page's own choice once, if the row was changed.
    if (raw.mozelAi !== undefined) this.settings.mozelAi = mozelAiFrom(raw.mozelAi);
    else {
      const named = Array.isArray(old['agentPresets']) ? (old['agentPresets'] as unknown[]).filter((p): p is { id: string; command: string; args?: string[] } => typeof p === 'object' && p !== null && typeof (p as Record<string, unknown>)['id'] === 'string' && typeof (p as Record<string, unknown>)['command'] === 'string') : [];
      const page = pageChoiceFromOld(this.settings.pageChat, [...named, ...AGENT_PRESETS]);
      this.settings.mozelAi = { default: { ...DEFAULT_AI_CHOICE }, uses: page ? { page } : {} };
    }
  }

  /** Remembers a page zoom per host; 100 % removes the entry. */
  async setSiteZoom(host: string, percent: number): Promise<void> {
    if (!host) return;
    if (percent === DEFAULT_ZOOM) delete this.settings.siteZoom[host];
    else this.settings.siteZoom[host] = percent;
    await this.save();
  }

  private save(): Promise<void> {
    return writeJsonFileAtomic(this.file, { version: SETTINGS_VERSION, ...this.kept, ...this.settings });
  }

  zoomFor(host: string): number {
    return this.settings.siteZoom[host] ?? DEFAULT_ZOOM;
  }

  get(): Settings {
    return {
      ...this.settings,
      shell: { ...this.settings.shell },
      notifications: { ...this.settings.notifications },
      siteZoom: { ...this.settings.siteZoom },
      terminal: { ...this.settings.terminal },
      shortcuts: Object.fromEntries(Object.entries(this.settings.shortcuts).map(([id, keys]) => [id, [...keys]])),
    };
  }

  /** The built-in agent presets, the same for every profile. */
  presets(): AgentPreset[] {
    return AGENT_PRESETS.map((p) => ({ ...p, args: [...p.args] }));
  }

  /** Stores the chrome's layout (sidebar shape and width, bookmarks card, favorites). Not broadcast: only the chrome page uses it, and it already knows. */
  async setShell(patch: { sidebar?: ShellLayout['sidebar'] | undefined; sidebarWidth?: number | undefined; bookmarksOpen?: boolean | undefined; favoritesOpen?: boolean | undefined; pageChatWidth?: number | undefined; projects?: ShellLayout['projects'] | undefined; projectsWidth?: number | undefined; projectFolds?: SectionName[] | undefined; reviewWidth?: number | null | undefined; focusMode?: boolean | undefined }): Promise<void> {
    const shell = this.settings.shell;
    if (patch.sidebar !== undefined) shell.sidebar = patch.sidebar;
    if (patch.sidebarWidth !== undefined) shell.sidebarWidth = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(patch.sidebarWidth)));
    if (patch.bookmarksOpen !== undefined) shell.bookmarksOpen = patch.bookmarksOpen;
    if (patch.favoritesOpen !== undefined) shell.favoritesOpen = patch.favoritesOpen;
    if (patch.focusMode !== undefined) shell.focusMode = patch.focusMode;
    if (patch.pageChatWidth !== undefined) shell.pageChatWidth = Math.min(PAGE_CHAT_WIDTH.max, Math.max(PAGE_CHAT_WIDTH.min, Math.round(patch.pageChatWidth)));
    if (patch.projects !== undefined) shell.projects = patch.projects;
    if (patch.projectsWidth !== undefined) shell.projectsWidth = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(patch.projectsWidth)));
    if (patch.projectFolds !== undefined) shell.projectFolds = SECTION_NAMES.filter((one) => patch.projectFolds!.includes(one));
    if (patch.reviewWidth !== undefined) shell.reviewWidth = patch.reviewWidth === null ? null : Math.min(REVIEW_WIDTH.max, Math.max(REVIEW_WIDTH.min, Math.round(patch.reviewWidth)));
    await this.save();
  }

  async update(patch: {
    theme?: ThemeSetting | undefined;
    accent?: AccentSetting | undefined;
    colour?: string | null | undefined;
    darkSites?: string[] | undefined;
    summonShortcut?: string | null | undefined;
    floatShortcut?: string | null | undefined;
    windowShotShortcut?: string | null | undefined;
    scriptKeys?: ScriptKey[] | undefined;
    notesDir?: string | null | undefined;
    externalLinks?: 'little' | 'tab' | undefined;
    agentSendKey?: Settings['agentSendKey'] | undefined;
    reviewSplit?: boolean | undefined;
    reviewIgnoreSpace?: boolean | undefined;
    lightModel?: boolean | undefined;
    t3?: boolean | undefined;
    orca?: boolean | undefined;
    pageChat?: PageChatSetting | undefined;
    /** A use set to null means "same as the default" (its own choice is dropped). */
    mozelAi?: { default: AiChoice; uses: Partial<Record<AiUse, AiChoice | null>> } | undefined;
    agentsAwake?: boolean | undefined;
    dictation?: string | undefined;
    ownScripts?: OwnScript[] | undefined;
    projectEnv?: ProjectEnv[] | undefined;
    trayKeep?: TrayKeep[] | undefined;
    door?: boolean | undefined;
    t3Browser?: boolean | undefined;
    updates?: { auto: boolean } | undefined;
    terminal?: TerminalSettings | undefined;
    downloadsDir?: string | null | undefined;
    askWhereToSave?: boolean | undefined;
    archiveAfterHours?: number | undefined;
    clearSettledAfterDays?: number | undefined;
    worktreeDir?: string | null | undefined;
    notifications?: Partial<NotificationSettings> | undefined;
    startup?: 'restore' | 'fresh' | undefined;
    uiScale?: number | undefined;
    material?: MaterialSettings | undefined;
    blockTrackers?: boolean | undefined;
    autoPip?: boolean | undefined;
    extensionUpdates?: boolean | undefined;
    shortcuts?: Array<{ id: string; keys: string[] }> | undefined;
  }): Promise<Settings> {
    if (patch.shortcuts !== undefined) this.settings.shortcuts = sanitizeOverrides(Object.fromEntries(patch.shortcuts.map((entry) => [entry.id, entry.keys])), this.platform);
    if (patch.blockTrackers !== undefined) this.settings.blockTrackers = patch.blockTrackers;
    if (patch.autoPip !== undefined) this.settings.autoPip = patch.autoPip;
    if (patch.extensionUpdates !== undefined) this.settings.extensionUpdates = patch.extensionUpdates;
    if (patch.uiScale !== undefined) this.settings.uiScale = patch.uiScale;
    if (patch.material !== undefined) this.settings.material = sanitizeMaterial(patch.material);
    // Fields a patch omits stay unchanged (a page that knows fewer settings, a test).
    if (patch.notifications) this.settings.notifications = { ...this.settings.notifications, ...patch.notifications };
    if (patch.startup) this.settings.startup = patch.startup;
    if (patch.downloadsDir !== undefined) this.settings.downloadsDir = patch.downloadsDir;
    if (patch.askWhereToSave !== undefined) this.settings.askWhereToSave = patch.askWhereToSave;
    if (patch.archiveAfterHours !== undefined) this.settings.archiveAfterHours = patch.archiveAfterHours;
    if (patch.clearSettledAfterDays !== undefined) this.settings.clearSettledAfterDays = patch.clearSettledAfterDays;
    // A chosen worktree folder is remembered among those used, so a worktree made there can still be removed later.
    if (patch.worktreeDir !== undefined) {
      const dir = patch.worktreeDir !== null && path.isAbsolute(patch.worktreeDir) ? path.resolve(patch.worktreeDir) : null;
      this.settings.worktreeDir = dir;
      if (dir !== null && !this.settings.worktreeDirsUsed.includes(dir)) this.settings.worktreeDirsUsed = [...this.settings.worktreeDirsUsed, dir].slice(-20);
    }
    if (patch.theme) this.settings.theme = patch.theme;
    if (patch.accent) this.settings.accent = patch.accent;
    if (patch.colour !== undefined) this.settings.colour = hexColour(patch.colour);
    if (patch.darkSites) this.settings.darkSites = [...new Set(patch.darkSites.map((h) => h.toLowerCase()))];
    if (patch.summonShortcut !== undefined) this.settings.summonShortcut = patch.summonShortcut?.trim() || null;
    if (patch.floatShortcut !== undefined) this.settings.floatShortcut = patch.floatShortcut?.trim() || null;
    if (patch.windowShotShortcut !== undefined) this.settings.windowShotShortcut = patch.windowShotShortcut?.trim() || null;
    if (patch.scriptKeys !== undefined) this.settings.scriptKeys = scriptKeysFrom(patch.scriptKeys);
    if (patch.notesDir !== undefined) this.settings.notesDir = patch.notesDir;
    if (patch.externalLinks) this.settings.externalLinks = patch.externalLinks;
    if (patch.agentSendKey) this.settings.agentSendKey = patch.agentSendKey;
    if (patch.reviewSplit !== undefined) this.settings.reviewSplit = patch.reviewSplit;
    if (patch.reviewIgnoreSpace !== undefined) this.settings.reviewIgnoreSpace = patch.reviewIgnoreSpace;
    if (patch.lightModel !== undefined) this.settings.lightModel = patch.lightModel;
    if (patch.t3 !== undefined) this.settings.t3 = patch.t3;
    if (patch.orca !== undefined) this.settings.orca = patch.orca;
    if (patch.pageChat !== undefined) this.settings.pageChat = pageChatFrom(patch.pageChat);
    if (patch.mozelAi !== undefined) this.settings.mozelAi = mozelAiFrom(patch.mozelAi);
    if (patch.agentsAwake !== undefined) this.settings.agentsAwake = patch.agentsAwake;
    if (patch.dictation !== undefined) this.settings.dictation = patch.dictation.trim();
    if (patch.ownScripts !== undefined) this.settings.ownScripts = ownScriptsFrom(patch.ownScripts);
    if (patch.projectEnv !== undefined) this.settings.projectEnv = projectEnvFrom(patch.projectEnv);
    if (patch.trayKeep !== undefined) this.settings.trayKeep = trayKeepFrom(patch.trayKeep);
    if (patch.door !== undefined) this.settings.door = patch.door;
    // Mozel's tools work through the door: turning them on opens it.
    if (patch.t3Browser !== undefined) this.settings.t3Browser = patch.t3Browser;
    if (patch.t3Browser === true) this.settings.door = true;
    if (patch.updates) this.settings.updates = { auto: patch.updates.auto };
    if (patch.terminal) this.settings.terminal = { ...patch.terminal };
    await this.save();
    return this.get();
  }
}

/** Keeps only keys that exist in the defaults with the same primitive type. */
function pickKnown<T extends object>(raw: object, defaults: T): Partial<T> {
  const out: Partial<T> = {};
  for (const key of Object.keys(defaults) as Array<keyof T>) {
    const value = (raw as Record<string, unknown>)[key as string];
    if (value !== undefined && typeof value === typeof defaults[key]) out[key] = value as T[keyof T];
  }
  return out;
}

/** The updates block of a settings file: only the switch (an older file's feed addresses are not read). */
function updateSettingsFrom(raw: { auto?: unknown }): UpdateSettings {
  return { auto: typeof raw.auto === 'boolean' ? raw.auto : true };
}

/** Who answers page questions, as stored: an agent preset id and a model size name, or null for the default. */
function pageChatFrom(raw: unknown): PageChatSetting {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.trim() !== '' && value.length <= max ? value.trim() : null);
  return { presetId: text(record['presetId'], 64), model: text(record['model'], 120) };
}
