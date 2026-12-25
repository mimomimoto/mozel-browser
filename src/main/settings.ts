// User settings with defaults. Stored as JSON in userData.

import path from 'node:path';
import { projectEnvFrom, type ProjectEnv } from '../shared/project-env.ts';
import { trayKeepFrom, type TrayKeep } from '../shared/trays.ts';
import {
  DEFAULT_NOTIFICATIONS,
  DEFAULT_TERMINAL_SETTINGS,
  NOTIFICATION_SOUNDS,
  type NotificationSettings,
  AGENT_PRESETS,
  type AgentPreset,
  type Settings,
  type TerminalSettings,
  type ThemeSetting, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, REVIEW_WIDTH, SECTION_NAMES, type SectionName, type ShellLayout, type ScriptKey } from '../shared/ipc.ts';
import { DEFAULT_SEARCH_TEMPLATE } from '../shared/url.ts';
import { sanitizeOverrides } from '../shared/commands.ts';
import { DEFAULT_MATERIAL, sanitizeMaterial, type MaterialSettings } from '../shared/material.ts';
import { ownScriptsFrom, scriptKeysFrom, type OwnScript } from '../shared/tasks.ts';
import { type UpdateSettings } from '../shared/updates.ts';
import type { Platform } from '../shared/keys.ts';
import { PAGE_CHAT_WIDTH } from '../shared/page-chat.ts';
import { DEFAULT_AI_CHOICE, mozelAiFrom, type MozelAiSettings } from '../shared/mozel-ai.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';
import { TERM_PALETTES } from '../shared/term-theme.ts';

/** The settings file's format version. */
export const SETTINGS_VERSION = 9;
/** A page's zoom when its site has none of its own (not a setting). */
const DEFAULT_ZOOM = 100;
/** How long a hidden web tab keeps its renderer before it sleeps (not a setting). */
export const SLEEP_AFTER_MINUTES = 60;

/** Settings there are no more: neither read nor written back. */
const RETIRED = new Set(['agentsAwake', 'dictation', 'door', 't3Browser']);

export class SettingsStore {
  private settings: Settings = {
    shell: { sidebar: 'full', sidebarWidth: SIDEBAR_DEFAULT, bookmarksOpen: true, favoritesOpen: false, pageChatWidth: PAGE_CHAT_WIDTH.default, projects: 'full', projectsWidth: SIDEBAR_DEFAULT, projectFolds: [], reviewWidth: null, focusMode: false },
    searchTemplate: DEFAULT_SEARCH_TEMPLATE,
    theme: 'system',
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
    mozelAi: { default: { ...DEFAULT_AI_CHOICE }, quick: null },
    ownScripts: [],
    projectEnv: [],
    trayKeep: [],
    agentTools: false,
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

  /** What the file holds that is no setting, written back as it was (never shown, never used). */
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
    // The search engine is not read: it is Google, not a setting (shared/url.ts).
    if (raw.theme === 'system' || raw.theme === 'light' || raw.theme === 'dark') this.settings.theme = raw.theme;
    const old = raw as Record<string, unknown>;
    for (const key of Object.keys(old)) if (key !== 'version' && !(key in this.settings) && !RETIRED.has(key)) this.kept[key] = old[key];
    const shell = raw.shell as Partial<ShellLayout> | undefined;
    if (shell && typeof shell === 'object') {
      if (shell.sidebar === 'full' || shell.sidebar === 'hidden') this.settings.shell.sidebar = shell.sidebar;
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
    if (typeof raw.lightModel === 'boolean') this.settings.lightModel = raw.lightModel;
    if (typeof raw.orca === 'boolean') this.settings.orca = raw.orca;
    if (typeof raw.t3 === 'boolean') this.settings.t3 = raw.t3;
    this.settings.ownScripts = ownScriptsFrom(raw.ownScripts);
    this.settings.projectEnv = projectEnvFrom(raw.projectEnv);
    this.settings.trayKeep = trayKeepFrom(raw.trayKeep);
    // On only if the file says so explicitly (once in two switches, the door's and the tools').
    this.settings.agentTools = raw.agentTools === true || (raw.agentTools === undefined && old['door'] === true && old['t3Browser'] === true);
    if (raw.updates && typeof raw.updates === 'object') this.settings.updates = updateSettingsFrom(raw.updates);
    if (typeof raw.downloadsDir === 'string' && raw.downloadsDir) this.settings.downloadsDir = raw.downloadsDir;
    if (typeof raw.askWhereToSave === 'boolean') this.settings.askWhereToSave = raw.askWhereToSave;
    if (typeof raw.archiveAfterHours === 'number' && raw.archiveAfterHours >= 0) this.settings.archiveAfterHours = raw.archiveAfterHours;
    if (typeof raw.clearSettledAfterDays === 'number' && Number.isInteger(raw.clearSettledAfterDays) && raw.clearSettledAfterDays >= 0 && raw.clearSettledAfterDays <= 365) this.settings.clearSettledAfterDays = raw.clearSettledAfterDays;
    if (typeof raw.worktreeDir === 'string' && path.isAbsolute(raw.worktreeDir)) this.settings.worktreeDir = path.resolve(raw.worktreeDir);
    if (Array.isArray(raw.worktreeDirsUsed)) this.settings.worktreeDirsUsed = raw.worktreeDirsUsed.filter((dir): dir is string => typeof dir === 'string' && path.isAbsolute(dir)).slice(-20);
    if (raw.notifications && typeof raw.notifications === 'object') {
      const kept = { ...DEFAULT_NOTIFICATIONS, ...pickKnown(raw.notifications, DEFAULT_NOTIFICATIONS) };
      this.settings.notifications = NOTIFICATION_SOUNDS.includes(kept.sound) ? kept : { ...kept, sound: DEFAULT_NOTIFICATIONS.sound };
    }
    if (raw.startup === 'restore' || raw.startup === 'fresh') this.settings.startup = raw.startup;
    if (typeof raw.uiScale === 'number' && raw.uiScale >= 90 && raw.uiScale <= 150) this.settings.uiScale = raw.uiScale;
    if (raw.material !== undefined) this.settings.material = sanitizeMaterial(raw.material);
    if (typeof raw.blockTrackers === 'boolean') this.settings.blockTrackers = raw.blockTrackers;
    if (typeof raw.autoPip === 'boolean') this.settings.autoPip = raw.autoPip;
    if (typeof raw.extensionUpdates === 'boolean') this.settings.extensionUpdates = raw.extensionUpdates;
    this.settings.shortcuts = sanitizeOverrides(raw.shortcuts, this.platform);
    if (raw.siteZoom && typeof raw.siteZoom === 'object') {
      for (const [host, percent] of Object.entries(raw.siteZoom as Record<string, unknown>)) {
        if (typeof percent === 'number' && percent >= 25 && percent <= 500 && percent !== DEFAULT_ZOOM && host.length < 300) this.settings.siteZoom[host] = percent;
      }
    }
    if (raw.terminal && typeof raw.terminal === 'object') this.settings.terminal = terminalFrom(raw.terminal);
    // The model for small jobs (shared/mozel-ai.ts).
    if (raw.mozelAi !== undefined) this.settings.mozelAi = mozelAiFrom(raw.mozelAi);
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
    mozelAi?: MozelAiSettings | undefined;
    ownScripts?: OwnScript[] | undefined;
    projectEnv?: ProjectEnv[] | undefined;
    trayKeep?: TrayKeep[] | undefined;
    agentTools?: boolean | undefined;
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
    if (patch.mozelAi !== undefined) this.settings.mozelAi = mozelAiFrom(patch.mozelAi);
    if (patch.ownScripts !== undefined) this.settings.ownScripts = ownScriptsFrom(patch.ownScripts);
    if (patch.projectEnv !== undefined) this.settings.projectEnv = projectEnvFrom(patch.projectEnv);
    if (patch.trayKeep !== undefined) this.settings.trayKeep = trayKeepFrom(patch.trayKeep);
    if (patch.agentTools !== undefined) this.settings.agentTools = patch.agentTools;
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

/**
 * The terminal block of a settings file. A value `settings:set` would refuse becomes the default: the page saves the
 * block whole, so one of those would stop every row of Settings › Terminal from saving.
 */
function terminalFrom(raw: object): TerminalSettings {
  const kept = { ...DEFAULT_TERMINAL_SETTINGS, ...pickKnown(raw, DEFAULT_TERMINAL_SETTINGS) };
  const fits = (text: string, max: number): boolean => text.trim() !== '' && text.length <= max;
  return {
    ...kept,
    fontFamily: fits(kept.fontFamily, 200) ? kept.fontFamily : DEFAULT_TERMINAL_SETTINGS.fontFamily,
    fontSize: kept.fontSize >= 8 && kept.fontSize <= 32 ? kept.fontSize : DEFAULT_TERMINAL_SETTINGS.fontSize,
    palette: TERM_PALETTES.includes(kept.palette) ? kept.palette : DEFAULT_TERMINAL_SETTINGS.palette,
    startIn: fits(kept.startIn, 4096) ? kept.startIn : DEFAULT_TERMINAL_SETTINGS.startIn,
  };
}

/** The updates block of a settings file: only the switch. */
function updateSettingsFrom(raw: { auto?: unknown }): UpdateSettings {
  return { auto: typeof raw.auto === 'boolean' ? raw.auto : true };
}
