// SettingsPanel: the Settings page inside the main window (Mozel › Settings…, ⌘,), in ten sections. A setting that
// was removed behaves as its default did; a project's scripts and variables are set in its own ⚙. Values
// round-trip through main (settings:get/set), which owns the file, applies the theme through nativeTheme, and
// broadcasts `settings:changed` so terminals update live.

import {
  DEFAULT_TERMINAL_SETTINGS,
  TERMINAL_FIXED,
  type AccentSetting,
  type Space,
  type AppInfo,
  type UpdateStatus,
  type ExtensionSummary,
  type ExternalDecision,
  type PermissionDecision,
  type BlockerStatus,
  type PasswordEntry,
  type Settings,
  type TerminalSettings,
  type ThemeSetting,
  NOTIFICATION_SOUNDS,
} from '../../shared/ipc.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import { updateStatusText } from '../../shared/updates.ts';
import { api } from '../lib/api.ts';
import { confirmed, forget, keep } from '../lib/ask.ts';
import { clear, h, icon, type IconName } from '../lib/dom.ts';
import { wordmark } from '../lib/brand.ts';
import appIconUrl from '../../../assets/brand/icon.svg';
import { providerMark } from '../lib/provider-mark.ts';
import { IS_MAC, PLATFORM, keys } from '../lib/platform.ts';
import {
  COMMANDS,
  GROUP_TITLES,
  MAX_KEYS,
  acceleratorOf,
  chordLabel,
  chordOfPress,
  holderOf,
  keyLabel,
  parseAccelerator,
  refusal,
  resolveKeymap,
  withDefaults,
  withKey,
  withoutKey,
  type Chord,
  type CommandGroup,
  type Overrides,
} from '../../shared/commands.ts';
import { terminalLook } from '../lib/term-look.ts';
import { storeSearchUrl } from '../../shared/webstore.ts';
import { THROUGH_MAX, THROUGH_MIN, THROUGH_STEP } from '../../shared/material.ts';
import { buildScheme } from '../../shared/scheme.ts';
import type { BridgeState, DoorView } from '../../shared/ipc.ts';
import { HOST_KEY_VAULTS, HOST_KEY_WORDS, KEYED_HOSTS, type HostKeysView, type KeyedHost } from '../../shared/host-keys.ts';
import { VAULTS, type VaultId } from '../../shared/vaults.ts';
import { SCRIPT_NAME } from '../../shared/tasks.ts';
import { HOST_INFO, conversationWord, type AgentHostCard, type AgentHostId } from '../../shared/agent-hosts.ts';
import { AI_USES, AI_USE_WORDS, aiChoiceFor, choiceWords, pickModel, type AiChoice, type AiUse, type HostModelCatalog, type HostProvider, type MozelAiSettings } from '../../shared/mozel-ai.ts';
import { whenWords } from './tasks.ts';
import { cardsPart } from './cards-part.ts';
import { BringExtensions, bookmarkWords } from './bring-extensions.ts';
import type { FoundBrowser } from '../../shared/first-run.ts';
import { colourPalette, paletteHasFocus, refocusPalette } from './colour-palette.ts';
import { entryTitle, findSettings, headingIs } from './settings-index.ts';

export interface SettingsPanelDeps {
  onError: (message: string) => void;
  /** Opens an address as a tab in front, with Settings out of the way. */
  openUrl: (url: string) => void;
  /** A test's own store, when there is one (AppInfo.storeBase). */
  storeBase: () => string | null;
  /** The space that is open: Appearance shows and changes its colours (docs/decisions/0008-one-glass.md). */
  openSpace: () => Pick<Space, 'id' | 'name' | 'colour' | 'accent'> | null;
  /** The first-run sheet again (About). */
  openSetup?: () => void;
}

type SettingsPatch = Partial<
  Pick<
    Settings,
    | 'theme'
    | 'summonShortcut'
    | 'floatShortcut'
    | 'windowShotShortcut'
    | 'scriptKeys'
    | 'notesDir'
    | 'externalLinks'
    | 'agentSendKey'
    | 'agentsAwake'
    | 'dictation'
    | 'door'
    | 't3Browser'
    | 'updates'
    | 'terminal'
    | 'downloadsDir'
    | 'askWhereToSave'
    | 'archiveAfterHours'
    | 'notifications'
    | 'startup'
    | 'uiScale'
    | 'material'
    | 'blockTrackers'
    | 'autoPip'
    | 'extensionUpdates'
  >
>;
/** What the page sends: of the updates record, the automatic switch alone (main keeps the rest). */
type PagePatch = Omit<SettingsPatch, 'updates'> & { updates?: { auto: boolean } };

const ACCENT_OPTIONS: Array<{ id: AccentSetting; name: string }> = [
  { id: 'mono', name: 'Auto' },
  { id: 'blue', name: 'Blue' },
  { id: 'violet', name: 'Violet' },
  { id: 'green', name: 'Green' },
  { id: 'amber', name: 'Amber' },
  { id: 'rose', name: 'Rose' },
];

const THEMES: Array<{ id: ThemeSetting; name: string; hint: string }> = [
  { id: 'system', name: 'System', hint: 'follows macOS' },
  { id: 'light', name: 'Sunny', hint: 'sand and sea' },
  { id: 'dark', name: 'Midnight', hint: 'a teal night' },
];

const FONTS: Array<{ name: string; family: string }> = [
  { name: 'SF Mono', family: '"SF Mono", Menlo, Monaco, monospace' },
  { name: 'Menlo', family: 'Menlo, Monaco, monospace' },
  { name: 'JetBrains Mono', family: '"JetBrains Mono", "SF Mono", Menlo, monospace' },
  { name: 'Fira Code', family: '"Fira Code", "SF Mono", Menlo, monospace' },
  { name: 'IBM Plex Mono', family: '"IBM Plex Mono", "SF Mono", Menlo, monospace' },
];

/** The colours of what a terminal prints and of code in a review's diff: one choice for both. */
const PALETTES: Array<{ id: TerminalSettings['palette']; name: string; hint: string }> = [
  { id: 'muted', name: 'Muted', hint: 'Greys with soft colour' },
  { id: 'standard', name: 'Colour', hint: 'Ordinary ANSI colours in a terminal, stronger colours for code' },
  { id: 'mono', name: 'Mono', hint: 'No colour: black and white, weight and tone only' },
];

/** The ten sections, in the order of the nav. */
export const SECTIONS = ['General', 'Appearance', 'Agents', 'Notifications', 'Terminal', 'Privacy', 'Passwords', 'Extensions', 'Shortcuts', 'About'] as const;

/** A thing done with the pointer while a key is held: ⌥-drag on macOS, Alt-drag elsewhere. */
function held(key: '⌥' | '⇧' | '⌘', what: string): string {
  return `${IS_MAC ? key : { '⌥': 'Alt', '⇧': 'Shift', '⌘': 'Ctrl' }[key]}-${what}`;
}

/**
 * Keys that are no commands of the menu bar: they act where the keyboard is, or they are
 * things done with the pointer. They stay as they are; the commands above them can be changed.
 */
const FIXED_KEYS: Array<[string, Array<[string, string]>]> = [
  [
    'Where the keyboard is',
    [
      [IS_MAC ? '⌘1…8, ⌘9' : 'Ctrl+9', IS_MAC ? 'Tab by position, last tab' : 'Last tab'],
      ['↑ ↓ → ← ↩', 'In the sidebar: move, unfold, fold, open'],
      [keys('↩ ⌘↩ ⇥ ↑↓ esc'), 'In the palette: open, open in a new tab, complete, choose, close'],
      [keys('↩ ⌘↩ esc'), 'In the reply strip: send, send and open the session, fold the sheet or dismiss'],
      ['↑↓ PgUp PgDn', 'In the sheet: read on'],
      ['↑↓ ↩ ⌫ F2 /', 'In Sessions: move, open, kill, rename, command'],
      ['↩ esc', 'On the Wall: open a session, close the Wall'],
      [keys('↩ ⌘↩ esc'), 'In a question: the button with the ring, the deed, the way out'],
      ['/', 'Filter the tab list'],
      ['esc', 'Close Settings, the Wall, the palette or an extension popup; a drawer when the keyboard is in it'],
    ],
  ],
  [
    'With the pointer',
    [
      ['Hold ← or →', 'Pick from the navigation history'],
      [held('⌥', 'drag'), 'Copy instead of move, between Favorites and Bookmarks'],
      [held('⇧', 'click'), 'On the + of the spaces: a new private space'],
      [held('⌥', 'click'), 'On a chevron: fold or unfold every folder or split at once'],
      [held('⌘', 'click'), 'On a path in a terminal: open the file in the app your Mac has for it'],
      ['Right-click a video', 'Picture in Picture, for that video'],
      ['Drag a row onto a pane edge', 'Add a pane beside it'],
      ['Drag a pane header onto another', 'Swap the two panes'],
      ['Double-click the divider', 'Reset the split to the middle'],
      ['Pointer at the left edge', 'Peek at a hidden sidebar; it hides again when the pointer leaves'],
    ],
  ],
];
type Section = (typeof SECTIONS)[number];

/** One thing the find field found: a row or a group of a page, or a command whose keys are set in Shortcuts. */
interface FindHit {
  section: Section;
  heading: string;
  label?: string;
  /** A command's id: Shortcuts opens narrowed to it. */
  command?: string;
  title: string;
  path: string;
}

/**
 * Each page's sign and what is set there, in one line: the nav shows the sign before the name, the page opens with
 * both, so that what can be done where is seen at a glance.
 */
export const SECTION_LOOK: Record<Section, { icon: IconName; says: string }> = {
  General: { icon: 'settings', says: 'The default browser, links from other apps, tabs, files and importing.' },
  Appearance: { icon: 'palette', says: 'The theme, each space’s colours, the accent and the window’s glass.' },
  Agents: { icon: 'bot', says: 'The hosts your agents run in, Mozel’s own AI, conversations, tools and keys.' },
  Notifications: { icon: 'bell', says: 'When Mozel tells you that an agent is done, asks or failed, and how.' },
  Terminal: { icon: 'terminal', says: 'One font, size and set of colours for every terminal.' },
  Privacy: { icon: 'shield', says: 'Trackers, search, browsing data and what sites may use.' },
  Passwords: { icon: 'key', says: 'Passwords and cards, kept encrypted on this Mac.' },
  Extensions: { icon: 'puzzle', says: 'Add, update, turn off and remove extensions.' },
  Shortcuts: { icon: 'command', says: 'The key of every command, and keys that work from any app.' },
  About: { icon: 'info', says: 'The version, updates, and a backup of everything.' },
};

/** The sign of each group of a page, by its heading (a host's group shows the host's own mark instead). */
const HEAD_ICONS: Record<string, IconName> = {
  'Default browser': 'globe',
  Tabs: 'stack',
  Files: 'folder',
  'Import from another browser': 'import',
  Theme: 'moon',
  Accent: 'drop',
  Window: 'monitor',
  'Mozel’s own AI': 'spark',
  Conversations: 'bubble',
  'Keys for other services': 'key',
  'Mozel’s tools for agents': 'globe',
  'When Mozel tells you': 'bell',
  'Font and colours': 'type',
  'Trackers and ads': 'shield',
  Search: 'search',
  'Clear browsing data': 'broom',
  'Site permissions': 'lock',
  'Saved passwords': 'key',
  'Add a password': 'plus',
  'Installed extensions': 'puzzle',
  Commands: 'command',
  'From anywhere': 'globe',
  Scripts: 'terminal',
  'Keys that stay as they are': 'lock',
  Updates: 'reload',
  'Back up and restore': 'archive',
};

/** A group's sign: by its heading, or by its kind for a heading that names something (a space's colours, the version). */
export function headIcon(title: string): IconName {
  return HEAD_ICONS[title] ?? (title.startsWith('Colours') ? 'palette' : title.startsWith('Mozel ') ? 'info' : 'settings');
}

/** A group's heading: its sign, then its words (the sign is not read out: the words name the group). */
function headTitle(title: string): HTMLElement {
  return h('h3', {}, icon(headIcon(title), 16), title);
}

export class SettingsPanel {
  private readonly body: HTMLElement;
  private readonly nav: HTMLElement;
  private readonly deps: SettingsPanelDeps;
  private settings: Settings | null = null;
  /** Whether each host's key is kept (main never sends the key itself); null until asked. */
  private hostKeys: HostKeysView | null = null;
  /** What is typed for a key not yet kept, so that a redraw does not take it away. */
  private keyDrafts: Record<KeyedHost, { key: string; email: string; site: string; from: 'key' | VaultId }> = { bitbucket: { key: '', email: '', site: '', from: 'key' }, gitcafe: { key: '', email: '', site: '', from: 'key' }, linear: { key: '', email: '', site: '', from: 'key' }, jira: { key: '', email: '', site: '', from: 'key' } };
  /** The password managers on this Mac a key may be read from (those that need no password given here). */
  private keyVaults: VaultId[] = [];
  /** What was wrong with the key last offered, said in its own row. */
  private keyProblem: { host: KeyedHost; text: string } | null = null;
  /** The door, as main last told it: open or closed, and its port. */
  private door: DoorView = { open: false, port: null };
  private section: Section = 'General';
  /** The page the last render drew: drawn again (a save, a host's news), it keeps its place and the keyboard's. */
  private renderedSection: Section | null = null;
  /** Settings › Agents › Mozel's own AI as drawn (its rows stand among the page's): a choice there redraws these alone. */
  private aiRows: HTMLElement[] = [];
  /** The newest choice saved from those rows: an older answer that comes after it is not drawn. */
  private aiSaving = 0;
  private extensions: ExtensionSummary[] = [];
  private pendingExt: ExtensionSummary | null = null;
  private extBusy = false;
  /** Shortcuts: what the list is narrowed to. */
  private keyFilter = '';
  /** Shortcuts: the key that is being waited for (a command and the place in its list; 'summon' is the system-wide one). */
  private recording: { id: string; index: number } | null = null;
  /** Shortcuts: what the last press could not do, said under its row; with `take`, an offer to take the key from another command. */
  private keyIssue: { id: string; text: string; take?: { index: number; chord: Chord } } | null = null;
  private keyList: HTMLElement | null = null;
  private summonRow: HTMLElement | null = null;
  /** Scripts with a key of their own, and names added that wait for theirs. */
  private scriptRow: HTMLElement | null = null;
  private pendingScripts: string[] = [];
  /** A development build has one command more (the chrome's own DevTools). */
  private dev = false;

  /** The nav and the page: what keeps the keyboard's place when a page is drawn again. */
  private readonly grid: HTMLElement;
  /** The find field above the nav, and what it found (shown in place of the page while it holds words). */
  private readonly find: HTMLInputElement;
  private query = '';
  private hits: FindHit[] = [];
  private hitAt = 0;

  constructor(root: HTMLElement, deps: SettingsPanelDeps) {
    this.deps = deps;
    this.nav = h('nav', { class: 'settings-nav' });
    this.body = h('div', { class: 'settings-body' });
    this.find = h('input', {
      class: 'field st-find',
      type: 'text',
      placeholder: 'Find a setting…',
      spellcheck: false,
      attrs: { role: 'combobox', 'aria-label': 'Find a setting', 'aria-autocomplete': 'list', 'aria-controls': 'st-find-list', 'aria-expanded': 'false', autocomplete: 'off', name: 'settings-find' },
    });
    this.find.addEventListener('input', () => this.findTyped());
    this.find.addEventListener('keydown', (event) => this.findKey(event));
    root.classList.add('panel', 'settings');
    this.grid = h('div', { class: 'settings-grid' }, h('div', { class: 'settings-side' }, this.find, this.nav), this.body);
    root.append(h('div', { class: 'head' }, h('h1', {}, 'Settings')), this.grid);
  }

  /** The keyboard to the find field, its words chosen (Find… while Settings is in front). */
  focusFind(): void {
    this.find.focus();
    this.find.select();
  }

  /** What the words find: rows and groups of every page, then commands whose keys are set in Shortcuts. */
  private findHits(query: string): FindHit[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const rows: FindHit[] = findSettings(query)
      .filter((entry) => (SECTIONS as readonly string[]).includes(entry.section))
      .map((entry) => ({ section: entry.section as Section, heading: entry.heading, ...(entry.label !== undefined ? { label: entry.label } : {}), title: entryTitle(entry), path: `${entry.section} › ${entry.heading.trim()}` }));
    const commands: FindHit[] = words.length === 0 ? [] : COMMANDS.filter((command) => (!command.dev || this.dev) && words.every((word) => command.label.toLowerCase().includes(word)))
      .slice(0, 8)
      .map((command) => ({ section: 'Shortcuts', heading: 'Commands', title: command.label, path: `Shortcuts › ${GROUP_TITLES[command.group]}`, command: command.id }));
    return [...rows, ...commands];
  }

  private findTyped(): void {
    this.query = this.find.value;
    this.hits = this.query.trim() === '' ? [] : this.findHits(this.query);
    this.hitAt = 0;
    this.find.setAttribute('aria-expanded', String(this.query.trim() !== ''));
    // Found rows stand where the page stood, from their top.
    this.renderedSection = null;
    if (this.settings) this.render();
  }

  /** ↑ ↓ choose among what was found, Return goes there, Escape takes the words away (and only then closes Settings). */
  private findKey(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === 'Escape' && this.find.value !== '') {
      event.preventDefault();
      event.stopPropagation();
      this.find.value = '';
      this.findTyped();
      return;
    }
    if (this.hits.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.hitAt = (this.hitAt + (event.key === 'ArrowDown' ? 1 : -1) + this.hits.length) % this.hits.length;
      this.markHit();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      this.goTo(this.hits[this.hitAt]!);
    }
  }

  /** The hit the keyboard is on, shown on its row and named to a screen reader, without drawing the list again. */
  private markHit(): void {
    const options = [...this.body.querySelectorAll<HTMLElement>('.st-find-hit')];
    options.forEach((option, at) => {
      option.classList.toggle('on', at === this.hitAt);
      option.setAttribute('aria-selected', String(at === this.hitAt));
    });
    const on = options[this.hitAt];
    if (on) {
      this.find.setAttribute('aria-activedescendant', on.id);
      const scroller = this.body.closest<HTMLElement>('.panel');
      if (scroller) {
        const box = on.getBoundingClientRect();
        const view = scroller.getBoundingClientRect();
        if (box.bottom > view.bottom) scroller.scrollTop += box.bottom - view.bottom + 12;
        else if (box.top < view.top) scroller.scrollTop -= view.top - box.top + 12;
      }
    } else this.find.removeAttribute('aria-activedescendant');
  }

  /** What was found, in place of the page: each row's name over where it is. */
  private drawFind(): void {
    const list = h('div', { class: 'st-find-results', attrs: { id: 'st-find-list', role: 'listbox', 'aria-label': 'Settings found' } });
    this.hits.forEach((hit, at) => {
      list.append(
        h(
          'div',
          {
            class: `st-find-hit${at === this.hitAt ? ' on' : ''}`,
            attrs: { id: `st-find-${at}`, role: 'option', 'aria-selected': String(at === this.hitAt) },
            on: {
              // A press keeps the keyboard in the field until the page is there.
              mousedown: (event) => event.preventDefault(),
              click: () => this.goTo(hit),
            },
          },
          h('span', { class: 'st-find-title' }, hit.title),
          h('span', { class: 'st-find-path' }, hit.path),
        ),
      );
    });
    this.body.append(this.hits.length > 0 ? list : h('p', { class: 'sub st-find-none', attrs: { role: 'status' } }, `No setting is called “${this.query.trim()}”.`));
    this.markHit();
  }

  /**
   * The page of a hit, at its row: brought into view at once (no motion, whichever way it was chosen), marked, and the
   * keyboard on its first control (on the group's heading where it is a group). A command opens Shortcuts narrowed to it.
   */
  private goTo(hit: FindHit): void {
    this.endRecording();
    this.find.value = '';
    this.query = '';
    this.hits = [];
    this.find.setAttribute('aria-expanded', 'false');
    this.find.removeAttribute('aria-activedescendant');
    this.section = hit.section;
    if (hit.command) this.keyFilter = hit.title;
    this.renderedSection = null;
    this.render();
    const scroller = this.body.closest<HTMLElement>('.panel');
    let target: HTMLElement | null = null;
    let focus: HTMLElement | null = null;
    if (hit.command) {
      target = this.body.querySelector<HTMLElement>(`.sc-row[data-command="${CSS.escape(hit.command)}"]`);
      focus = target?.querySelector<HTMLElement>('.sc-cap') ?? null;
    } else {
      const parts = [...this.body.querySelectorAll<HTMLElement>('.section-head, .setting-row')];
      const at = parts.findIndex((part) => part.matches('.section-head') && headingIs((part.querySelector('h3')?.textContent ?? '').trim(), hit.heading));
      if (at !== -1) {
        target = parts[at]!;
        if (hit.label !== undefined) {
          for (const part of parts.slice(at + 1)) {
            if (part.matches('.section-head')) break;
            if (part.querySelector(':scope > .label')?.textContent === hit.label) {
              target = part;
              break;
            }
          }
        }
        focus = target.matches('.setting-row') ? target.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)') : null;
        if (!focus) {
          focus = target.querySelector<HTMLElement>('h3') ?? target;
          focus.tabIndex = -1;
        }
      }
    }
    if (!target) return;
    target.classList.add('st-found');
    if (scroller) scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 24;
    focus?.focus({ preventScroll: true });
  }

  /** The page Settings shows when it is opened next (the desk's bench opens it where the agents are set up; the menu bar at the page of its item). */
  showSection(section: Section): void {
    this.endRecording();
    this.section = section;
    if (this.settings) this.render();
  }

  /**
   * The heading of the page shown, brought into view at once (a menu bar's item, which is a key's other face: no
   * motion). Without a heading, the page's top: a menu item lands on the page's start, not where another page was left.
   */
  reveal(heading: string | null, frames = 5): void {
    const head = heading === null ? this.body : [...this.body.querySelectorAll<HTMLElement>('.section-head h3')].find((h2) => h2.textContent === heading)?.closest('.section-head');
    // The page's own scroller only (`scrollIntoView` would move every box around it that clips, the stage's among them).
    const scroller = this.body.closest<HTMLElement>('.panel');
    if (!head || !scroller) return;
    // The store shows the page on its next frame, and on a loaded machine the page's own answers can come first: a page
    // still hidden has nothing to scroll, so the heading waits for that frame (its callback runs after the store's).
    if (scroller.clientHeight === 0) {
      if (frames > 0) requestAnimationFrame(() => this.reveal(heading, frames - 1));
      return;
    }
    if (heading === null) scroller.scrollTop = 0;
    else scroller.scrollTop += head.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
  }

  async refresh(): Promise<void> {
    try {
      const [settings, extensions, info] = await Promise.all([api.invoke('settings:get'), api.invoke('ext:list'), api.invoke('app:info')]);
      this.settings = settings;
      this.extensions = extensions;
      this.dev = info.dev;
      this.permissions = null; // re-read decisions each time the panel opens
      this.blocker = null;
      this.passwords = null;
      // The browsers on this Mac are looked for again (one may have been installed since), their lists closed.
      this.importBrowsers = null;
      this.bring = null;
      this.render();
    } catch (err) {
      this.report(err);
    }
  }

  /**
   * The settings changed somewhere else (a menu, the palette, another window): an open page
   * shows them. Its own saves come back the same way and change nothing here.
   */
  sync(settings: Settings): void {
    if (!this.settings || JSON.stringify(settings) === JSON.stringify(this.settings)) return;
    this.settings = settings;
    // Not under someone's fingers: a field that is being typed in keeps its text.
    const typing = document.activeElement instanceof HTMLElement && this.body.contains(document.activeElement) && document.activeElement.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="color"]), textarea, select');
    if (!typing) this.render();
  }

  /**
   * Settings › Agents: the hosts a conversation goes through (T3 Code, Orca), the model Mozel itself asks, and how a
   * conversation is written in. Mozel's tools for agents (with the door they come through) and the hosts spoken to with a
   * key stand at its end.
   */
  private agentsSection(): HTMLElement {
    const settings = this.settings!;
    return h(
      'section',
      { class: 'st-agents' },
      ...this.hostBlocks(settings),
      ...(this.aiRows = this.mozelAiBlock(settings)),
      this.sectionHead('Conversations', 'How a message is sent, whether the Mac stays awake while an agent works, and dictation.'),
      this.row(
        'To send',
        this.segmented(
          [
            { id: 'return', label: IS_MAC ? '↩' : 'Enter', hint: `${IS_MAC ? '↩' : 'Enter'} sends; ${IS_MAC ? '⇧↩' : 'Shift+Enter'} begins a new line` },
            { id: 'command-return', label: IS_MAC ? '⌘↩' : 'Ctrl+Enter', hint: `${IS_MAC ? '⌘↩' : 'Ctrl+Enter'} sends; ${IS_MAC ? '↩' : 'Enter'} begins a new line, as in a document` },
          ],
          settings.agentSendKey,
          (id) => void this.save({ agentSendKey: id }),
        ),
      ),
      this.row(
        'While they work',
        this.segmented(
          [
            { id: 'awake', label: 'Mac stays awake', hint: 'The Mac does not go to sleep while an agent is at work; the screen may still dim and lock' },
            { id: 'sleep', label: 'Mac may sleep', hint: 'The Mac sleeps as it would; an agent at work stops with it' },
          ],
          settings.agentsAwake ? 'awake' : 'sleep',
          (id) => void this.save({ agentsAwake: id === 'awake' }),
        ),
      ),
      this.row(
        'Dictation',
        h(
          'div',
          { class: 'row-inline' },
          this.dictationField(),
          h('span', { class: 'hint' }, 'A program that turns a recording ({file}) into text. With one, a microphone stands under a conversation’s field; the sound stays on this Mac'),
        ),
      ),
      ...this.browserForT3(),
      ...this.keyedHosts(),
    );
  }

  /**
   * Mozel's tools for the agents T3 Code and Orca run (docs/decisions/0015-engine-to-t3.md, 0018-mozel-mcp.md): the door
   * they come through, closed unless the user opens it; their switch, which opens the door with it; and for Claude Code
   * and Codex the lines that register Mozel's bridge in their own settings, copied, or written there by Mozel on Write
   * (after a question that shows the change). Nothing of the user's is written except on that press.
   */
  private browserForT3(): HTMLElement[] {
    const on = this.settings?.t3Browser ?? false;
    const open = this.settings?.door ?? false;
    const box = h('div', { class: 'door-rows bridge-rows' });
    const fill = (state: BridgeState): void => {
      clear(box);
      if (!state.on) return;
      for (const agent of state.agents) {
        const words =
          agent.entry === 'ours'
            ? `${agent.file} · has Mozel’s tools`
            : agent.entry === 'other'
              ? `${agent.file} · another program’s server called mozel stands there: Mozel leaves it alone`
              : agent.entry === 'unreadable'
                ? `${agent.file} · cannot be read: copy the lines instead`
                : `Not added yet · Write adds it to ${agent.file}, keeping a copy of the file beside it`;
        const copy = h('button', { class: 'btn sm ghost bridge-copy', type: 'button', title: `Put ${agent.name}’s lines on the clipboard`, disabled: state.script === null, on: { click: () => void api.invoke('bridge:copy', { to: agent.id }).catch(this.report) } }, 'Copy');
        const write = h(
          'button',
          {
            class: `btn sm${agent.entry === 'ours' ? ' ghost' : ''} bridge-write`,
            type: 'button',
            title: `Add Mozel’s tools to ${agent.file}: you are shown the change first`,
            disabled: state.script === null || agent.entry === 'ours' || agent.entry === 'other' || agent.entry === 'unreadable',
            on: { click: () => void api.invoke('bridge:write', { to: agent.id }).then(fill).catch(this.report) },
          },
          'Write',
        );
        box.append(
          h(
            'div',
            { class: `door-row bridge-row bridge-${agent.id}` },
            h('div', { class: 'door-words' }, h('span', { class: 'door-title' }, agent.name), h('span', { class: 'hint' }, words), h('pre', { class: 'bridge-lines' }, agent.lines)),
            copy,
            write,
          ),
        );
      }
    };
    if (on) void api.invoke('bridge:state').then(fill, () => clear(box));
    return [
      this.sectionHead(
        'Mozel’s tools for agents',
        'Agents of T3 Code and Orca learn what is open (never a private space or your history) and may ask to arrange the window. Every change asks you first in a card.',
      ),
      this.row(
        'The door',
        h(
          'div',
          { class: 'row-inline' },
          this.segmented(
            [
              { id: 'closed', label: 'Closed', hint: 'Nothing listens' },
              { id: 'open', label: this.door.open && this.door.port !== null ? `Open · 127.0.0.1:${this.door.port}` : 'Open', hint: 'Listens on this Mac’s own address only' },
            ],
            open ? 'open' : 'closed',
            (id) => void this.save({ door: id === 'open' }),
          ),
          h('span', { class: 'hint' }, 'The way in for Mozel’s tools, on this Mac only: no other machine and no web page comes in'),
        ),
      ),
      this.row(
        'Mozel’s tools',
        h(
          'div',
          { class: 'row-inline' },
          // Turned on, the door opens with it (main/settings.ts): one press, not two.
          this.toggle('', on, (next) => void this.save({ t3Browser: next })),
          h('span', { class: 'hint' }, !on ? 'Off: no agent of T3 Code’s or Orca’s reaches Mozel' : !open ? 'On, but the door is closed: no agent reaches Mozel until you open it' : 'On: an agent reaches Mozel once Claude Code or Codex has the lines below. It drives only the tabs you lend it, without your sign-ins'),
        ),
      ),
      box,
    ];
  }

  private async loadHostKeys(): Promise<void> {
    try {
      const { vaults } = await api.invoke('secret:providers');
      this.keyVaults = vaults.filter((id) => HOST_KEY_VAULTS.includes(id));
      this.showHostKeys(await api.invoke('host-key:state'));
    } catch (error) {
      this.report(error);
    }
  }

  /** Main tells us a key was kept or forgotten (here, or by another window's Settings). */
  setHostKeys(view: HostKeysView): void {
    this.showHostKeys(view);
  }

  private showHostKeys(view: HostKeysView): void {
    const changed = JSON.stringify(view) !== JSON.stringify(this.hostKeys);
    this.hostKeys = view;
    if (changed && this.settings && this.section === 'Agents') this.render();
  }

  /**
   * The hosts spoken to with a key (no program of theirs does pull requests or issues): a kept key says only that it is
   * kept, and is forgotten by a press; one not kept is typed in a field that shows no letters and kept by a press (or
   * Return). Bitbucket's API token goes with the Atlassian account's email; its access token goes alone.
   */
  private hostKeysList(): HTMLElement {
    const list = h('div', { class: 'schedules' });
    for (const host of KEYED_HOSTS) {
      const words = HOST_KEY_WORDS[host];
      const kept = this.hostKeys?.[host];
      if (kept?.kept) {
        const since = kept.updatedAt ? ` · since ${whenWords(kept.updatedAt)}` : '';
        list.append(
          h(
            'div',
            { class: 'host-key' },
            ((): HTMLElement => {
              const manager = kept.from ? (VAULTS.find((one) => one.id === kept.from)?.name ?? kept.from) : null;
              const said = `${kept.site ? `${kept.site} · ` : ''}${manager ? `From ${manager} · ${kept.reference ?? ''} · read when first needed` : 'Kept in the Keychain'}${kept.email ? ` · with ${kept.email}` : ''}${since}`;
              // A long email is cut in a narrow window: the whole line is under the pointer.
              return h('div', { class: 'schedule-words' }, h('span', { class: 'schedule-title' }, words.name), h('span', { class: 'hint', title: said }, said));
            })(),
            h(
              'button',
              {
                class: 'btn sm ghost',
                type: 'button',
                title: `Forget ${words.name}’s key: Mozel no longer speaks to ${words.name}`,
                on: { click: () => void api.invoke('host-key:forget', { host }).then((view) => this.showHostKeys(view)).catch(this.report) },
              },
              'Forget',
            ),
          ),
        );
        continue;
      }
      const draft = this.keyDrafts[host];
      const problem = this.keyProblem?.host === host ? this.keyProblem.text : null;
      // Typed here, or where it is in one of the user's password managers (only the place is kept; the key is read when first needed).
      const manager = draft.from === 'key' ? null : (VAULTS.find((one) => one.id === draft.from) ?? null);
      const key = h('input', {
        class: 'field mono',
        value: draft.key,
        placeholder: manager ? `${manager.ref.placeholder}…` : `${words.key}…`,
        spellcheck: false,
        attrs: { name: `${host}-key`, 'aria-label': manager ? `${words.name}: ${manager.ref.label}` : `${words.name}: ${words.key}`, autocomplete: 'off', autocapitalize: 'off', ...(problem ? { 'aria-invalid': 'true' } : {}) },
      });
      key.type = manager ? 'text' : 'password';
      const source =
        this.keyVaults.length === 0
          ? null
          : h(
              'select',
              { class: 'task-preset host-key-from', title: 'Where the key is', attrs: { 'aria-label': `${words.name}: where the key is` } },
              h('option', { attrs: { value: 'key' } }, 'Key'),
              ...this.keyVaults.map((id) => h('option', { attrs: { value: id } }, VAULTS.find((one) => one.id === id)?.name ?? id)),
            );
      if (source) {
        source.value = draft.from;
        source.addEventListener('change', () => {
          draft.from = source.value as 'key' | VaultId;
          draft.key = '';
          this.keyProblem = null;
          this.render();
          this.body.querySelector<HTMLInputElement>(`.host-key[data-host="${host}"] input[name="${host}-key"]`)?.focus();
        });
      }
      // Kept by a press or Return; with nothing typed the press puts the keyboard in the field. What is wrong is said in the row, and the field takes the keyboard.
      const keep = (): void => {
        if (draft.key.trim() === '') {
          key.focus();
          return;
        }
        void api
          .invoke('host-key:save', { host, key: draft.key.trim(), email: (host === 'bitbucket' || host === 'jira') && draft.email.trim() !== '' ? draft.email.trim() : null, ...(host === 'jira' ? { site: draft.site.trim() } : {}), ...(draft.from === 'key' ? {} : { vault: draft.from as 'op' | 'pass' | 'dl' | 'lpass' | 'keychain' }) })
          .then((view) => {
            this.keyDrafts[host] = { key: '', email: '', site: '', from: 'key' };
            this.keyProblem = null;
            this.showHostKeys(view);
          })
          .catch((error: unknown) => {
            this.keyProblem = { host, text: (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') };
            this.render();
            this.body.querySelector<HTMLInputElement>(`.host-key[data-host="${host}"] input[name="${host}-key"]`)?.focus();
          });
      };
      key.addEventListener('input', () => (draft.key = key.value));
      key.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') keep();
      });
      const email =
        host === 'bitbucket' || host === 'jira'
          ? h('input', { class: 'field', value: draft.email, placeholder: 'Atlassian email, with an API token…', spellcheck: false, attrs: { name: `${host}-email`, 'aria-label': `${words.name}: the Atlassian account’s email, for an API token`, autocomplete: 'off', autocapitalize: 'off' } })
          : null;
      // Jira's site: the token goes to it only.
      const site = host === 'jira' ? h('input', { class: 'field', value: draft.site, placeholder: 'Site: acme.atlassian.net', spellcheck: false, attrs: { name: 'jira-site', 'aria-label': 'Jira: your site under atlassian.net', autocomplete: 'off', autocapitalize: 'off' } }) : null;
      site?.addEventListener('input', () => (draft.site = site.value));
      site?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') keep();
      });
      if (email) email.type = 'email';
      email?.addEventListener('input', () => (draft.email = email.value));
      email?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') keep();
      });
      const button = h('button', { class: 'btn sm', type: 'button', on: { click: keep } }, 'Keep');
      list.append(
        h(
          'div',
          { class: 'host-key host-key-new', attrs: { 'data-host': host } },
          h('div', { class: 'schedule-words' }, h('span', { class: 'schedule-title' }, words.name)),
          h('div', { class: 'host-key-fields' }, ...(source ? [source] : []), ...(site ? [site] : []), ...(email ? [email] : []), key, button, ...(problem ? [h('p', { class: 'hint host-key-problem', attrs: { role: 'alert' } }, problem)] : [])),
        ),
      );
    }
    return list;
  }

  /** The hosts of conversations, as main last said them (shared/agent-hosts.ts; T3 Code: docs/decisions/0014-t3-code.md): one block each. */
  private hosts: AgentHostCard[] = [];
  private readonly hostLink = new Map<AgentHostId, string>();
  private readonly hostBusy = new Set<AgentHostId>();
  /** The busy pairing is the one-press one (its button says Pairing…, the field's does not). */
  private readonly hostQuick = new Set<AgentHostId>();
  /** Why the last pairing was refused, under the field until the user types again. */
  private readonly hostProblem = new Map<AgentHostId, string>();
  /** Show was pressed: the pairing field shows what was pasted. */
  private readonly hostReveal = new Set<AgentHostId>();
  /** Pair again was pressed for a host: the pairing field shows beside a working link, to widen its grant. */
  private readonly hostRepair = new Set<AgentHostId>();
  setHosts(cards: AgentHostCard[]): void {
    if (JSON.stringify(cards) === JSON.stringify(this.hosts)) return;
    this.hosts = cards;
    // The hosts changed (connected, paired, off): what they offer Mozel's own AI is read again with the next render.
    this.aiCatalogs = null;
    if (this.settings && this.section === 'Agents') this.render();
  }

  /** What each host offers Mozel's own AI (shared/mozel-ai.ts), as last read; null until asked for. */
  private aiCatalogs: HostModelCatalog[] | null = null;
  private aiAsking = false;

  /**
   * Settings › Agents › Mozel's own AI: the model Mozel itself asks, as host → provider → model (→ effort where the
   * model has one), once as the default and once per use that differs ("Same as default" otherwise). The lists are the
   * hosts' own catalogs, read live; a host that is off or away says so in the row, and offers nothing.
   */
  private mozelAiBlock(settings: Settings): HTMLElement[] {
    const ai = settings.mozelAi;
    const catalogs = this.aiCatalogs ?? [];
    if (this.aiCatalogs === null && !this.aiAsking) {
      this.aiAsking = true;
      void api
        .invoke('hosts:catalog')
        .then((list) => {
          this.aiCatalogs = list;
          if (this.settings && this.section === 'Agents') this.drawAi();
        })
        .catch(() => undefined)
        .finally(() => {
          this.aiAsking = false;
        });
    }
    const hostsWithProviders = catalogs.filter((one) => one.providers.length > 0);
    const save = (next: MozelAiSettings): void => void this.saveAi(next);
    const providerLabel = (catalog: HostModelCatalog, provider: HostProvider): string => (hostsWithProviders.length > 1 ? `${catalog.name} · ${provider.name}` : provider.name);
    /** The model and effort selects of a choice, filled from its provider's models; a change saves the choice given back. */
    const modelSelects = (choice: AiChoice, provider: HostProvider | null, onChange: (next: AiChoice) => void, use: string): HTMLElement[] => {
      const models = provider?.models ?? [];
      const picked = pickModel(models, choice.model);
      const model = h('select', { class: `field st-ai-model st-ai-model-${use}`, disabled: provider === null, attrs: { 'aria-label': `The model for ${use === 'default' ? 'the default' : AI_USE_WORDS[use as AiUse].name.toLowerCase()}` } });
      model.append(h('option', { attrs: { value: '', ...(picked === null && choice.model === null ? { selected: '' } : {}) } }, provider ? `${provider.name}’s default` : 'Its default'));
      for (const one of models) model.append(h('option', { attrs: { value: one.id, ...(one.id === picked ? { selected: '' } : {}) } }, one.name));
      if (choice.model !== null && picked === null) model.append(h('option', { attrs: { value: choice.model, selected: '' } }, `${choice.model} (not listed)`));
      model.addEventListener('change', () => onChange({ ...choice, model: model.value || null, effort: null }));
      const efforts = models.find((one) => one.id === picked)?.efforts ?? [];
      if (efforts.length === 0 && choice.effort === null) return [model];
      const effort = h('select', { class: `field st-ai-effort st-ai-effort-${use}`, disabled: provider === null || efforts.length === 0, attrs: { 'aria-label': `Its effort` } });
      effort.append(h('option', { attrs: { value: '', ...(choice.effort === null ? { selected: '' } : {}) } }, 'Its own effort'));
      for (const one of efforts) effort.append(h('option', { attrs: { value: one, ...(one === choice.effort ? { selected: '' } : {}) } }, one));
      if (choice.effort !== null && !efforts.includes(choice.effort)) effort.append(h('option', { attrs: { value: choice.effort, selected: '' } }, `${choice.effort} (not listed)`));
      effort.addEventListener('change', () => onChange({ ...choice, effort: effort.value || null }));
      return [model, effort];
    };
    // The default: host, provider, model, effort.
    const own = ai.default;
    const ownCatalog = catalogs.find((one) => one.hostId === own.hostId) ?? null;
    const ownProvider = ownCatalog?.providers.find((one) => one.instanceId === own.instanceId) ?? null;
    const host = h('select', { class: 'field st-ai-host', disabled: catalogs.length === 0, attrs: { 'aria-label': 'The host Mozel’s own AI runs in' } });
    for (const catalog of catalogs) host.append(h('option', { attrs: { value: catalog.hostId, ...(catalog.hostId === own.hostId ? { selected: '' } : {}) } }, catalog.name));
    if (!ownCatalog) host.append(h('option', { attrs: { value: own.hostId, selected: '' } }, HOST_INFO[own.hostId].name));
    host.addEventListener('change', () => {
      const hostId = host.value as AgentHostId;
      const first = catalogs.find((one) => one.hostId === hostId)?.providers[0];
      save({ ...ai, default: { hostId, instanceId: first?.instanceId ?? own.instanceId, model: null, effort: null } });
    });
    const provider = h('select', { class: 'field st-ai-provider st-ai-provider-default', disabled: !ownCatalog || ownCatalog.providers.length === 0, attrs: { 'aria-label': 'The provider for the default' } });
    for (const one of ownCatalog?.providers ?? []) provider.append(h('option', { attrs: { value: one.instanceId, ...(one.instanceId === own.instanceId ? { selected: '' } : {}) } }, one.name));
    if (!ownProvider) provider.append(h('option', { attrs: { value: own.instanceId, selected: '' } }, `${own.instanceId} (not ready)`));
    provider.addEventListener('change', () => save({ ...ai, default: { ...own, instanceId: provider.value, model: null, effort: null } }));
    const ownSays = ownCatalog?.why ? `${ownCatalog.why}. Mozel’s own AI needs it: until then page questions and the helpers say so where they are asked` : !ownProvider ? `${ownCatalog?.name ?? HOST_INFO[own.hostId].name} has no provider “${own.instanceId}” ready: choose another` : `${choiceWords(catalogs, own)}: what every use below runs on unless it says otherwise`;
    const rows: HTMLElement[] = [
      this.sectionHead('Mozel’s own AI', 'The model Mozel itself asks for its own work, apart from your conversations. Chosen from what T3 Code and Orca offer; each use may differ from the default.'),
      // The provider's own mark before its picker: the one chosen, as its name says in the picker.
      this.row('Default', h('div', { class: 'row-inline st-ai-row st-ai-default' }, h('div', { class: 'st-ai-picks' }, host, providerMark(own.instanceId, 16), provider, ...modelSelects(own, ownProvider, (next) => save({ ...ai, default: next }), 'default')), h('span', { class: 'hint st-ai-says st-ai-says-default' }, ownSays))),
    ];
    // Each use: the same as the default, or a provider (and model, effort) of its own.
    for (const use of AI_USES) {
      // The helpers may be off as a whole (the setting `lightModel`): nothing is then asked by itself.
      const off = use === 'helpers' && !settings.lightModel;
      const chosen = ai.uses[use] ?? null;
      const effective = aiChoiceFor(ai, use);
      const useCatalog = chosen ? (catalogs.find((one) => one.hostId === chosen.hostId) ?? null) : null;
      const useProvider = chosen ? (useCatalog?.providers.find((one) => one.instanceId === chosen.instanceId) ?? null) : null;
      const pick = h('select', { class: `field st-ai-provider st-ai-provider-${use}`, attrs: { 'aria-label': `The provider for ${AI_USE_WORDS[use].name.toLowerCase()}` } });
      if (use === 'helpers') pick.append(h('option', { attrs: { value: 'off', ...(off ? { selected: '' } : {}) } }, 'Off'));
      pick.append(h('option', { attrs: { value: '', ...(chosen === null && !off ? { selected: '' } : {}) } }, use === 'quick' ? 'The host’s own default' : `Same as default (${choiceWords(catalogs, ai.default)})`));
      for (const catalog of hostsWithProviders) for (const one of catalog.providers) pick.append(h('option', { attrs: { value: `${catalog.hostId}:${one.instanceId}`, ...(!off && chosen && chosen.hostId === catalog.hostId && chosen.instanceId === one.instanceId ? { selected: '' } : {}) } }, providerLabel(catalog, one)));
      if (!off && chosen && !useProvider) pick.append(h('option', { attrs: { value: `${chosen.hostId}:${chosen.instanceId}`, selected: '' } }, `${HOST_INFO[chosen.hostId].name} · ${chosen.instanceId} (not ready)`));
      const withUse = (next: AiChoice | null): MozelAiSettings => {
        const uses = { ...ai.uses };
        if (next) uses[use] = next;
        else delete uses[use];
        return { ...ai, uses };
      };
      // Off keeps the helpers' chosen model for what the user asks for by a press; any other choice turns them on.
      const light = use === 'helpers' ? true : undefined;
      pick.addEventListener('change', () => {
        if (pick.value === 'off') return void this.saveAi(ai, false);
        if (pick.value === '') return void this.saveAi(withUse(null), light);
        const [hostId, ...rest] = pick.value.split(':');
        void this.saveAi(withUse({ hostId: hostId as AgentHostId, instanceId: rest.join(':'), model: null, effort: null }), light);
      });
      const says = off
        ? `Off: no summaries, task names or guesses are asked by themselves; what you ask for by a press runs on ${choiceWords(catalogs, effective)}`
        : chosen && useCatalog?.why ? `${useCatalog.why}: ${AI_USE_WORDS[use].name.toLowerCase()} say so until it is back` : chosen && !useProvider ? `Not ready in ${HOST_INFO[chosen.hostId].name}: ${AI_USE_WORDS[use].name.toLowerCase()} say so until it is` : `${chosen ? `${choiceWords(catalogs, effective)}. ` : ''}${AI_USE_WORDS[use].says}`;
      rows.push(this.row(AI_USE_WORDS[use].name, h('div', { class: `row-inline st-ai-row st-ai-use st-ai-use-${use}` }, h('div', { class: 'st-ai-picks' }, off ? null : providerMark(effective.instanceId, 16), pick, ...(chosen && !off ? modelSelects(chosen, useProvider, (next) => save(withUse(next)), use) : [])), h('span', { class: `hint st-ai-says st-ai-says-${use}` }, says))));
    }
    return rows;
  }

  /**
   * Mozel's own AI's rows drawn again in their place, the rest of the page as it is: the keyboard stays on the select it
   * was on (by its class: each select names its use), and nothing above or below moves.
   */
  private drawAi(): void {
    const settings = this.settings;
    const first = this.aiRows[0];
    if (!settings || !first?.isConnected) {
      if (settings && this.section === 'Agents') this.render();
      return;
    }
    const holder = first.parentElement!;
    const focused = focusKey(holder);
    // Its place kept by hand as well: with the rows at the top of the view, the browser's anchor would be among them.
    const scroller = this.body.closest<HTMLElement>('.panel');
    const top = scroller?.scrollTop ?? 0;
    const fresh = this.mozelAiBlock(settings);
    first.before(...fresh);
    for (const row of this.aiRows) row.remove();
    this.aiRows = fresh;
    if (scroller) scroller.scrollTop = top;
    if (focused) refocus(holder, focused);
  }

  /**
   * A choice in Mozel's own AI: drawn at once (its rows only), then kept by main. Only the newest choice's answer is taken
   * (two quick choices: the first answer would put the first back), and drawn again only if main kept something else.
   */
  private async saveAi(next: MozelAiSettings, light?: boolean): Promise<void> {
    if (!this.settings) return;
    const ask = ++this.aiSaving;
    const lightModel = light ?? this.settings.lightModel;
    this.settings = { ...this.settings, mozelAi: next, lightModel };
    this.drawAi();
    try {
      const saved = await api.invoke('settings:set', light === undefined ? { mozelAi: next } : { mozelAi: next, lightModel });
      if (ask !== this.aiSaving) return;
      const kept = JSON.stringify(saved.mozelAi) === JSON.stringify(next) && saved.lightModel === lightModel;
      this.settings = saved;
      if (!kept) this.drawAi();
    } catch (err) {
      this.report(err);
      if (ask === this.aiSaving) void this.refresh();
    }
  }

  private hostCards(settings: Settings): AgentHostCard[] {
    if (this.hosts.length > 0) return this.hosts;
    return [
      {
        hostId: 't3',
        name: HOST_INFO.t3.name,
        mark: null,
        enabled: settings.t3,
        kind: settings.t3 ? 'connecting' : 'off',
        origin: null,
        version: null,
        label: null,
        projects: 0,
        threads: 0,
        said: '',
        scopes: [],
        capabilities: { pairing: 'link', scopes: true, queue: true, steer: true, projects: true, scratch: true, worktree: true, settle: true, snooze: true, pin: true, archive: true, delete: true, fork: true, markUnread: true, rename: true, autoSettle: true, plan: true, model: true, effort: true, access: true, search: true, openApp: true },
        scopesAsked: [],
        pairingHint: '',
        pairingPlaceholder: '',
        pairingSteps: [],
        pairQuick: null,
        roots: [],
      },
    ];
  }

  private hostBlocks(settings: Settings): HTMLElement[] {
    return this.hostCards(settings).flatMap((card) => this.hostBlock(card));
  }

  /**
   * One place per host: whether Mozel's conversations go through it, where the link stands, the pairing link or code
   * given once, and the host itself for the agents' own settings (Mozel changes none of them). Each part also carries
   * the host's own class (`st-t3-state`).
   */
  private hostBlock(card: AgentHostCard): HTMLElement[] {
    const id = card.hostId;
    const name = card.name;
    const cls = (part: string): string => `st-host-${part} st-${id}-${part}`;
    const on = card.enabled;
    const sw = this.toggle('', on, (next) => void api.invoke('hosts:enable', { hostId: id, on: next }).catch((error: unknown) => this.report(error)));
    sw.setAttribute('aria-label', `Conversations through ${name}`);
    const pairingWords = card.capabilities.pairing === 'code' ? `Not paired yet: type the code ${name} shows below` : card.capabilities.pairing === 'password' ? `${name} asks for its password: paste it below` : card.pairQuick ? `Not paired yet: press Pair with ${name} below` : `Not paired yet: copy a code or link from ${name} and paste it below`;
    const words: Record<AgentHostCard['kind'], string> = {
      // Mozel has no engine of its own to fall back to: off means Mozel holds no conversation through it.
      off: `Off: Mozel holds no conversations through ${name}`,
      'not-running': `${name} is not running: open it, and Mozel connects by itself`,
      'needs-pairing': pairingWords,
      connecting: 'Connecting…',
      connected: `Connected to ${name}${card.version ? ` ${card.version}` : ''}${card.origin ? ` at ${card.origin.replace(/^(?:https?|wss?):\/\//, '')}` : ''} · ${card.projects} ${card.projects === 1 ? 'project' : 'projects'}, ${card.threads} ${conversationWord(id, card.threads)}`,
      protocol: `This ${name} speaks a newer protocol than Mozel knows`,
      error: `The link to ${name} stopped on an error`,
    };
    const kind = on ? card.kind : 'off';
    const said = on && card.said && kind !== 'connected' && card.said !== words[kind] ? card.said : '';
    const open = card.capabilities.openApp ? h('button', { class: `btn sm ${cls('open')}`, type: 'button', title: `The agents’ own settings (models, providers, permissions) are ${name}’s`, on: { click: () => void api.invoke('hosts:open', { hostId: id }).catch((error: unknown) => this.report(error)) } }, `Open ${name}`) : null;
    const retry = on && (kind === 'not-running' || kind === 'error' || kind === 'connecting') ? h('button', { class: `btn ghost sm ${cls('retry')}`, type: 'button', on: { click: () => void api.invoke('hosts:retry', { hostId: id }).catch((error: unknown) => this.report(error)) } }, 'Try Again') : null;
    const forget = on && card.capabilities.pairing !== 'none' && (kind === 'connected' || kind === 'error' || kind === 'protocol') ? h('button', { class: `btn ghost sm ${cls('forget')}`, type: 'button', title: `Mozel forgets its link; ${name} still lists it until you revoke it there`, on: { click: () => void api.invoke('hosts:forget', { hostId: id }).catch((error: unknown) => this.report(error)) } }, 'Forget') : null;
    // The host's own mark beside its name (assets/hosts/NOTICE.md).
    const head = h(
      'div',
      { class: `section-head ${cls('head')}` },
      h('h3', {}, card.mark ? h('img', { class: 'st-host-mark', attrs: { src: card.mark, alt: '', width: '16', height: '16' } }) : icon('bot', 16), name),
      h('p', { class: 'sub' }, `With ${name}, a conversation is ${name}’s and Mozel shows it: what is said in either app is in both, and the agents’ settings stay in ${name}.`),
    );
    // The link's own row: its switch, where it stands, and what acts on the link itself (try again, forget it).
    const rows: HTMLElement[] = [head, this.row(`Through ${name}`, h('div', { class: `row-inline ${cls('link-row')}` }, sw, h('span', { class: `hint ${cls('state')}`, dataset: { state: kind } }, words[kind]), retry, forget))];
    if (said) rows.push(this.row('', h('p', { class: `hint ${cls('said')}` }, said)));
    // What the host's door is like, said plainly whatever the state (a host whose door is open to every program on this Mac).
    if (on && card.notice) rows.push(this.row('', h('p', { class: `hint ${cls('notice')}` }, card.notice)));
    // What Mozel asked the host for, scope by scope (docs/decisions/0015-engine-to-t3.md): T3 never widens a grant, so a
    // credential paired before a scope was added lacks it until the user pairs again.
    const granted = card.scopes;
    const asked = card.capabilities.scopes ? card.scopesAsked : [];
    const lacking = on && kind !== 'needs-pairing' && kind !== 'connecting' ? asked.filter((one) => !granted.includes(one.scope)) : [];
    if (on && kind !== 'needs-pairing' && asked.length > 0) {
      const list = h(
        'div',
        { class: cls('scopes'), role: 'list' },
        ...asked.map((one) => {
          const has = granted.includes(one.scope);
          return h('div', { class: cls('scope'), role: 'listitem', dataset: { scope: one.scope, granted: String(has) } }, h('span', { class: cls('scope-name') }, one.name), h('span', { class: 'hint' }, one.says), h('span', { class: cls('grant') }, has ? 'granted' : 'not granted'));
        }),
      );
      const repair = lacking.length > 0 && !this.hostRepair.has(id) ? h('button', { class: `btn sm ${cls('repair')}`, type: 'button', title: `Paste a new pairing link from ${name}: Mozel asks for every scope again`, on: { click: () => { this.hostRepair.add(id); this.render(); } } }, 'Pair again to grant') : null;
      rows.push(this.row('What Mozel may do', h('div', { class: cls('grants') }, list, ...(repair ? [h('div', { class: 'row-inline' }, repair, h('span', { class: `hint ${cls('lacking')}` }, `${name} granted ${granted.length} of ${asked.length}: a new pairing asks for them all`))] : []))));
    }
    if (on && card.capabilities.pairing !== 'none' && (kind === 'needs-pairing' || (this.hostRepair.has(id) && lacking.length > 0))) {
      const isCode = card.capabilities.pairing === 'code';
      const isPassword = card.capabilities.pairing === 'password';
      const typed = (): string => this.hostLink.get(id) ?? '';
      const busy = (): boolean => this.hostBusy.has(id);
      // What went wrong with the last try, under the field in the host's own terms (what was pasted, what to copy instead).
      const problem = this.hostProblem.get(id) ?? '';
      const fieldName = isCode ? 'Pairing code' : isPassword ? 'Password' : 'Pairing code or link';
      // Hidden as a password by default (Orca's link keeps working until it is revoked; T3's code is a one-time secret):
      // Show lets the user check what was pasted.
      const shown = this.hostReveal.has(id);
      const field = h('input', { class: `field ${cls('link')}`, type: shown ? 'text' : 'password', placeholder: card.pairingPlaceholder, spellcheck: false, value: typed(), attrs: { 'aria-label': isPassword ? `Password for ${name}` : `${fieldName} from ${name}`, autocomplete: 'off', autocapitalize: 'off', ...(problem ? { 'aria-invalid': 'true', 'aria-describedby': `st-${id}-problem` } : {}) } });
      const reveal = h('button', { class: `btn ghost sm ${cls('reveal')}`, type: 'button', title: shown ? `Hide the ${fieldName.toLowerCase()}` : `Show the ${fieldName.toLowerCase()} you pasted`, attrs: { 'aria-pressed': String(shown) } }, shown ? 'Hide' : 'Show');
      const pair = h('button', { class: `btn sm ${card.pairQuick ? '' : 'primary '}${cls('pair')}`, type: 'button', disabled: busy() || typed().trim() === '' }, busy() && !this.hostQuick.has(id) ? (isPassword ? 'Connecting…' : 'Pairing…') : isPassword ? 'Connect' : 'Pair');
      const settle = (pairing: Promise<void>, quick: boolean): void => {
        this.hostBusy.add(id);
        if (quick) this.hostQuick.add(id);
        this.hostProblem.delete(id);
        this.render();
        let failed = false;
        void pairing
          .then(() => {
            this.hostLink.delete(id);
            this.hostRepair.delete(id);
            this.hostReveal.delete(id);
          })
          .catch((error: unknown) => {
            failed = true;
            const message = error instanceof Error ? error.message : String(error);
            this.hostProblem.set(id, message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
          })
          .finally(() => {
            this.hostBusy.delete(id);
            this.hostQuick.delete(id);
            this.render();
            // The keyboard goes back to what was pressed, so the words under it are read next.
            if (failed) document.querySelector<HTMLElement>(quick ? `.st-${id}-quick` : `.st-${id}-link`)?.focus();
          });
      };
      const go = (): void => {
        if (busy() || typed().trim() === '') return;
        settle(api.invoke('hosts:pair', { hostId: id, link: typed().trim() }), false);
      };
      field.addEventListener('input', () => {
        this.hostLink.set(id, field.value);
        pair.disabled = busy() || field.value.trim() === '';
        if (this.hostProblem.delete(id)) {
          field.removeAttribute('aria-invalid');
          field.removeAttribute('aria-describedby');
          document.getElementById(`st-${id}-problem`)?.remove();
        }
      });
      field.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') go();
      });
      pair.addEventListener('click', go);
      reveal.addEventListener('click', () => {
        if (shown) this.hostReveal.delete(id);
        else this.hostReveal.add(id);
        this.render();
        document.querySelector<HTMLElement>(`.st-${id}-reveal`)?.focus();
      });
      // One press, nothing to copy, where the host offers it on this Mac (T3 Code's own t3 command).
      if (card.pairQuick) {
        const quickBusy = busy() && this.hostQuick.has(id);
        const quick = h('button', { class: `btn sm primary ${cls('quick')}`, type: 'button', disabled: busy() }, quickBusy ? 'Pairing…' : `Pair with ${name}`);
        quick.addEventListener('click', () => {
          if (!busy()) settle(api.invoke('hosts:pair-quick', { hostId: id }), true);
        });
        rows.push(this.row('Pair', h('div', { class: `st-host-quick-row ${cls('quick-row')}` }, quick, h('p', { class: `hint ${cls('quick-says')}` }, card.pairQuick))));
      }
      // Where the code is in the host's own app, step by step; the first step opens the app.
      const openStep = card.capabilities.openApp ? h('button', { class: `btn sm ${cls('open-step')}`, type: 'button', on: { click: () => void api.invoke('hosts:open', { hostId: id }).catch((error: unknown) => this.report(error)) } }, `Open ${name}`) : null;
      const steps = card.pairingSteps.length > 0 ? h('ol', { class: `st-host-steps ${cls('steps')}`, attrs: { 'aria-label': `Where to find it in ${name}` } }, ...card.pairingSteps.map((step, index) => h('li', {}, h('span', {}, step), index === 0 ? openStep : null))) : null;
      const said = problem ? h('p', { class: `st-host-problem ${cls('problem')}`, attrs: { id: `st-${id}-problem`, role: 'alert' } }, problem) : null;
      const hint = card.pairingHint ? h('p', { class: `hint ${cls('hint')}` }, card.pairingHint) : null;
      rows.push(this.row(card.pairQuick ? 'Or paste a code' : fieldName, h('div', { class: `st-host-paste ${cls('paste')}` }, steps, h('div', { class: 'row-inline st-host-field-row' }, field, reveal, pair), said, hint)));
    }
    // The agents' own settings (models, providers, permissions) are the host's: one press away.
    if (open) rows.push(this.row('Their settings', h('div', { class: `row-inline ${cls('actions')}` }, open)));
    return rows;
  }

  /** The program that writes speech down, as a command line: kept when the field is left or Return is pressed. */
  private dictationField(): HTMLElement {
    const now = this.settings?.dictation ?? '';
    const field = h('input', { class: 'field wide', value: now, placeholder: 'whisper-cli -m ~/models/ggml-base.bin -nt -f {file}', spellcheck: false, attrs: { 'aria-label': 'The program that writes speech down, as a command line', autocapitalize: 'off', autocomplete: 'off' } });
    const keep = (): void => {
      if (field.value.trim() !== (this.settings?.dictation ?? '')) void this.save({ dictation: field.value.trim() });
    };
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') keep();
    });
    field.addEventListener('blur', keep);
    return field;
  }

  /** The door was opened or closed. */
  setDoor(door: DoorView): void {
    if (JSON.stringify(door) === JSON.stringify(this.door)) return;
    this.door = door;
    if (this.settings && this.section === 'Agents') this.render();
  }

  private shownSpace = '';
  /**
   * The open space, or the colour it wears, changed: Appearance says which colour is in force
   * (the note under the palette, the dye of the material tiles), so an open page shows it.
   */
  spaceChanged(): void {
    const space = this.deps.openSpace();
    const key = space ? [space.id, space.colour, space.accent].join(' ') : '';
    if (key === this.shownSpace) return;
    this.shownSpace = key;
    const typing = document.activeElement instanceof HTMLElement && this.body.contains(document.activeElement) && document.activeElement.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="color"]), textarea, select');
    if (!this.settings || this.section !== 'Appearance' || typing) return;
    // A colour picked here comes back as the space's new state, after the pick: the keyboard stays on the palette.
    const hadFocus = paletteHasFocus();
    this.render();
    refocusPalette(this.body, hadFocus);
  }

  /** Main broadcasts the extension list whenever it changes (add, remove, enable). */
  setExtensions(extensions: ExtensionSummary[]): void {
    this.extensions = extensions;
    if (this.section === 'Extensions' && this.settings) this.render();
  }

  private async save(patch: PagePatch): Promise<void> {
    try {
      this.settings = await api.invoke('settings:set', patch);
      this.render();
    } catch (err) {
      this.report(err);
    }
  }

  private render(): void {
    const settings = this.settings;
    if (!settings) return;
    // The same page drawn again keeps where it was scrolled to and what had the keyboard. Emptied and filled anew, the
    // page would lose both: the browser's scroll anchoring would move it at every save, and the keyboard would fall to
    // the document.
    const scroller = this.body.closest<HTMLElement>('.panel');
    const again = this.renderedSection === this.section;
    const top = scroller?.scrollTop ?? 0;
    const focused = again ? focusKey(this.grid) : null;
    // A part kept across draws (the extensions' list as it adds) keeps the very element that had the keyboard.
    const kept = again && document.activeElement instanceof HTMLElement && this.body.contains(document.activeElement) ? document.activeElement : null;
    this.drawPage(settings);
    this.renderedSection = this.section;
    if (again && scroller) scroller.scrollTop = top;
    if (kept?.isConnected) {
      if (document.activeElement !== kept) kept.focus({ preventScroll: true });
    } else if (focused) refocus(this.grid, focused);
    if (again && scroller && scroller.scrollTop !== top) scroller.scrollTop = top;
  }

  private drawPage(settings: Settings): void {
    clear(this.nav);
    for (const section of SECTIONS) {
      this.nav.appendChild(
        h(
          'button',
          {
            class: `nav-item${section === this.section ? ' on' : ''}`,
            ...(section === this.section ? { attrs: { 'aria-current': 'page' } } : {}),
            on: {
              click: () => {
                this.endRecording();
                this.section = section;
                // A page chosen in the nav takes the place of what was found.
                if (this.query !== '') {
                  this.find.value = '';
                  this.query = '';
                  this.hits = [];
                  this.find.setAttribute('aria-expanded', 'false');
                  this.renderedSection = null;
                }
                this.render();
              },
            },
          },
          icon(SECTION_LOOK[section].icon, 16),
          section,
        ),
      );
    }
    clear(this.body);
    if (this.query.trim() !== '') {
      this.drawFind();
      return;
    }
    // The page's sign, name and what is set on it.
    const look = SECTION_LOOK[this.section];
    this.body.append(h('header', { class: 'stp-head' }, h('span', { class: 'stp-icon' }, icon(look.icon, 20)), h('div', { class: 'stp-words' }, h('h2', { class: 'stp-title' }, this.section), h('p', { class: 'stp-says' }, look.says))));
    switch (this.section) {
      case 'General':
        this.body.append(this.general(settings), this.tabsSection(settings), this.downloadsSection(settings), this.favoritesSection());
        if (this.about === null) void this.loadAbout();
        break;
      case 'Appearance':
        this.body.append(this.appearance(settings));
        break;
      case 'Agents':
        // The door comes from main as it changes (app.ts); the hosts' keys are asked for when the page is first shown.
        this.body.append(this.agentsSection());
        if (this.hostKeys === null) void this.loadHostKeys();
        break;
      case 'Notifications':
        this.body.append(this.notificationsSection(settings));
        break;
      case 'Terminal':
        this.body.append(this.codeSection(settings));
        break;
      case 'Privacy':
        this.body.append(this.privacySection());
        if (this.permissions === null) void this.loadPermissions();
        if (this.blocker === null) void this.loadBlocker();
        break;
      case 'Passwords':
        this.body.append(this.passwordsSection(), this.cardsSection());
        if (this.passwords === null) void this.loadPasswords();
        break;
      case 'Extensions':
        this.body.append(this.extensionsSection());
        break;
      case 'Shortcuts':
        this.body.append(this.shortcutsSection());
        break;
      case 'About':
        this.body.append(this.aboutSection(settings), this.dataSection());
        if (this.about === null) void this.loadAbout();
        break;
    }
  }

  // ----- sections ----------------------------------------------------------------

  /** General: whether Mozel is the default browser, and what a link from another app opens in (one group: they go together). */
  private general(settings: Settings): HTMLElement {
    const a = this.about;
    const packaged = a?.info.packaged ?? false;
    const make = h(
      'button',
      {
        class: 'btn',
        disabled: !packaged || (a?.defaultBrowser.isDefault ?? false),
        on: {
          click: () =>
            void api
              .invoke('app:default-browser', { set: true })
              .then((r) => {
                if (this.about) this.about = { ...this.about, defaultBrowser: r };
                this.render();
              })
              .catch(this.report),
        },
      },
      icon('globe', 13),
      a?.defaultBrowser.isDefault ? 'Mozel is the default browser' : 'Make Mozel the default browser',
    );
    const links = this.segmented(
      [
        { id: 'little', label: 'Little window first', hint: 'The page stays out of your spaces until you press Keep in Mozel; Escape closes it' },
        { id: 'tab', label: 'Straight into a tab', hint: 'The page opens as a tab of the space in front' },
      ] as const,
      settings.externalLinks,
      (id) => void this.save({ externalLinks: id }),
    );
    return h(
      'div',
      { class: 'stack sections' },
      h(
        'section',
        {},
        this.sectionHead('Default browser', 'Links from other apps open in Mozel, in a little window first or straight in a tab.'),
        this.row('Default', h('div', { class: 'row-inline' }, make, h('span', { class: 'hint' }, a === null ? 'Asking macOS…' : packaged ? 'macOS asks you to confirm' : 'Needs the packaged app'))),
        this.row('Links open in', h('div', { class: 'row-inline' }, links, h('span', { class: 'hint' }, settings.externalLinks === 'little' ? 'The little window keeps a page out of your spaces until you keep it' : 'A link becomes a tab at once'))),
      ),
    );
  }

  /**
   * Search (Settings › Privacy): Google, and its suggestions while typing, said in words and not offered as choices.
   * What is sent is said here because it leaves the machine as it is typed.
   */
  private searchSection(): HTMLElement {
    return h(
      'section',
      {},
      this.sectionHead(
        'Search',
        'Words typed in the address bar or the palette are searched with Google, and go to Google as you type them, for its suggestions. Never from a private space, and never an address.',
      ),
    );
  }

  /** tmux path, '' when absent, null until asked. */
  private tmux: string | null = null;
  /** About: version and default-browser state; null until loaded. */
  private about: { info: AppInfo; defaultBrowser: { isDefault: boolean; packaged: boolean } } | null = null;
  private update: UpdateStatus = { phase: 'off' };

  /** About › Back up and restore: everything Mozel keeps, as one file. */
  private dataSection(): HTMLElement {
    const run = (channel: 'data:export' | 'data:import') => () =>
      void api
        .invoke(channel)
        .then(({ path }) => {
          if (channel === 'data:import' && path) this.report(new Error('Relaunching with the restored data…'));
        })
        .catch(this.report);
    return h(
      'section',
      {},
      this.sectionHead('Back up and restore', 'Spaces, tabs, folders, bookmarks, favorites and settings as one file: a backup, or a way to another Mac.'),
      h(
        'div',
        { class: 'row-inline' },
        h('button', { class: 'btn', on: { click: run('data:export') } }, icon('download', 13), 'Back Up…'),
        h('button', { class: 'btn ghost', on: { click: run('data:import') } }, icon('import', 13), 'Restore…'),
        h('span', { class: 'hint' }, 'Restoring asks first, replaces what is here and relaunches. Passwords stay out of the file'),
      ),
    );
  }

  /** General › Files: where downloads land, whether each asks first, and where boards are kept (with older notes). */
  private downloadsSection(settings: Settings): HTMLElement {
    const notesDir = settings.notesDir;
    const folderBtn = h(
      'button',
      { class: 'btn', title: settings.downloadsDir ?? 'System Downloads folder', on: { click: () => void this.pickDownloadsDir() } },
      icon('folder', 13),
      settings.downloadsDir ? settings.downloadsDir.replace(/^\/Users\/[^/]+/, '~') : 'Downloads (system folder)',
    );
    const reset = settings.downloadsDir
      ? h('button', { class: 'btn ghost sm', on: { click: () => void this.save({ downloadsDir: null }) } }, 'Use system folder')
      : null;
    return h(
      'section',
      {},
      this.sectionHead('Files', 'Where downloads land and where boards are kept. With Ask where to save on, every download opens the save dialog first.'),
      this.row('Downloads', h('div', { class: 'row-inline' }, folderBtn, reset)),
      this.row('Ask where to save', this.toggle('', settings.askWhereToSave, (v) => void this.save({ askWhereToSave: v }))),
      this.row(
        'Boards',
        h(
          'div',
          { class: 'row-inline' },
          h(
            'button',
            {
              class: 'btn',
              title: notesDir ?? 'Mozel’s own folder for boards',
              on: {
                click: () =>
                  void api
                    .invoke('notes:pick-dir')
                    .then(({ path }) => {
                      if (path) void this.save({ notesDir: path });
                    })
                    .catch(this.report),
              },
            },
            icon('folder', 13),
            notesDir ? notesDir.replace(/^\/Users\/[^/]+/, '~') : 'Application Support › Mozel › notes',
          ),
          notesDir ? h('button', { class: 'btn ghost sm', on: { click: () => void this.save({ notesDir: null }) } }, 'Use Mozel’s folder') : null,
          h('button', { class: 'btn ghost sm notes-show', title: 'Opens the folder in Finder', on: { click: () => void api.invoke('notes:show').catch(this.report) } }, IS_MAC ? 'Show in Finder' : 'Show the folder'),
          h('span', { class: 'hint' }, 'New boards are kept here, beside the notes of older versions, as files any app can open'),
        ),
      ),
    );
  }

  private permissions: { origins: PermissionDecision[]; schemes: ExternalDecision[] } | null = null;
  private blocker: BlockerStatus | null = null;
  private passwords: { available: boolean; entries: PasswordEntry[] } | null = null;
  private newPassword = { host: '', username: '', password: '' };
  /** A saved login whose site, username and account are being changed in its row: the words typed so far, kept across redraws. */
  private editingPassword: { id: string; host: string; username: string; account: string; focus: 'host' | 'username' | 'account' } | null = null;
  private clearChoice = { cookies: true, cache: true, storage: true };

  /** The browsers found on this Mac, asked when the import's section is first drawn. */
  private importBrowsers: FoundBrowser[] | null = null;
  private importLooking = false;
  /** The extensions' list of one browser, open under its row (kept across redraws). */
  private bring: BringExtensions | null = null;
  /** Where the browsers' rows stand (General) and the row of their extensions (Extensions): drawn in place when the answer comes, so that a field being typed in on the page keeps its text. */
  private importRowsEl: HTMLElement | null = null;
  private bringRowEl: HTMLElement | null = null;

  private async loadImportBrowsers(): Promise<void> {
    if (this.importLooking) return;
    this.importLooking = true;
    try {
      this.importBrowsers = await api.invoke('import:browsers');
    } catch (err) {
      this.importBrowsers = [];
      this.report(err);
    } finally {
      this.importLooking = false;
    }
    this.fillImportRows();
  }

  private fillImportRows(): void {
    if (this.importRowsEl?.isConnected) this.importRowsEl.replaceChildren(...this.importRowParts());
    if (this.bringRowEl?.isConnected) this.bringRowEl.replaceChildren(...this.bringRowParts());
  }

  /** A browser's extensions open under its row, or close; the keyboard stays on the button that was pressed. */
  private toggleBring(browser: string): void {
    this.bring = this.bring?.browser === browser ? null : new BringExtensions(browser, () => this.toggleBring(browser));
    this.fillImportRows();
    this.body.querySelector<HTMLButtonElement>(`.imp-ext[data-browser="${CSS.escape(browser)}"]`)?.focus();
  }

  /** The button that opens a browser's extensions (in the import's rows and in Settings › Extensions). */
  private bringButton(found: FoundBrowser, named = false): HTMLButtonElement {
    const open = this.bring?.browser === found.browser;
    return h(
      'button',
      { class: `btn imp-ext${open ? ' on' : ''}`, type: 'button', dataset: { browser: found.browser }, attrs: { 'aria-expanded': String(open) }, on: { click: () => this.toggleBring(found.browser) } },
      icon('puzzle', 13),
      `${named ? found.browser : 'Extensions'} (${found.extensions})`,
    );
  }

  /** Settings › Extensions: the browsers found with extensions from the store, each opening its list here. */
  private bringRow(): HTMLElement {
    if (this.importBrowsers === null) void this.loadImportBrowsers();
    this.bringRowEl = h('div', { class: 'imp-browsers' }, ...this.bringRowParts());
    return this.bringRowEl;
  }

  private bringRowParts(): HTMLElement[] {
    const withSome = (this.importBrowsers ?? []).filter((one) => one.extensions > 0);
    if (withSome.length === 0) return [];
    const open = withSome.some((one) => one.browser === this.bring?.browser);
    const row = this.row('Other browsers', h('div', { class: 'row-inline' }, ...withSome.map((one) => this.bringButton(one, true))));
    return open && this.bring ? [row, this.bring.el] : [row];
  }

  private importRowParts(): HTMLElement[] {
    if (this.importBrowsers === null) return [h('div', { class: 'hint' }, 'Looking on this Mac…')];
    if (this.importBrowsers.length === 0) return [h('div', { class: 'hint' }, 'No Chrome-family browser was found on this Mac. A browser’s “Bookmarks” or “History” file can still be chosen.')];
    const rows: HTMLElement[] = [];
    for (const found of this.importBrowsers) {
      rows.push(
        h(
          'div',
          { class: 'setting-row imp-row', dataset: { browser: found.browser } },
          h('span', { class: 'label' }, found.browser),
          h(
            'div',
            { class: 'row-inline' },
            found.bookmarks ? h('button', { class: 'btn', type: 'button', dataset: { what: 'bookmarks' }, on: { click: () => void this.importFrom(found.browser, 'bookmarks') } }, icon('bookmark', 13), 'Bookmarks') : null,
            found.history ? h('button', { class: 'btn', type: 'button', dataset: { what: 'history' }, on: { click: () => void this.importFrom(found.browser, 'history') } }, icon('history', 13), 'History') : null,
            found.extensions > 0 ? this.bringButton(found) : null,
          ),
        ),
      );
      if (this.bring?.browser === found.browser) rows.push(this.bring.el);
    }
    return rows;
  }

  private favoritesSection(): HTMLElement {
    if (this.importBrowsers === null) void this.loadImportBrowsers();
    const rows = h('div', { class: 'imp-browsers' }, ...this.importRowParts());
    this.importRowsEl = rows;
    return h(
      'section',
      {},
      this.sectionHead('Import from another browser', 'Bookmarks (Arc’s spaces and pinned tabs too), history and extensions from Chrome, Arc, Brave, Edge or Vivaldi, read on this Mac. Duplicates are skipped.'),
      rows,
      h(
        'div',
        { class: 'row-inline' },
        h('button', { class: 'btn', on: { click: () => void this.importFavorites() } }, icon('import', 13), 'Bookmarks File…'),
        h('button', { class: 'btn', on: { click: () => void this.importHistory() } }, icon('history', 13), 'History File…'),
        h('span', { class: 'hint' }, 'A history file brings its last 5000 pages'),
      ),
    );
  }

  /** A browser found on this Mac, without a file dialog (as the first-run sheet brings it). */
  private async importFrom(browser: string, what: 'bookmarks' | 'history'): Promise<void> {
    try {
      const result = await api.invoke('setup:import', { browser, what });
      if (what === 'bookmarks') this.deps.onError(`From ${browser}: ${bookmarkWords(result)}`);
      else this.deps.onError(result.imported === 0 ? `Nothing new to import from ${browser}` : `Imported ${result.imported.toLocaleString('en-US')} page${result.imported === 1 ? '' : 's'} of history from ${browser}`);
    } catch (err) {
      this.report(err);
    }
  }

  private async importHistory(): Promise<void> {
    try {
      const result = await api.invoke('history:import');
      if (result) this.deps.onError(result.imported === 0 ? `Nothing new to import from ${result.browser}` : `Imported ${result.imported} page${result.imported === 1 ? '' : 's'} from ${result.browser}`);
    } catch (err) {
      this.report(err);
    }
  }

  private async importFavorites(): Promise<void> {
    try {
      const result = await api.invoke('favorites:import');
      if (result) this.deps.onError(`From ${result.browser}: ${bookmarkWords(result)}`);
    } catch (err) {
      this.report(err);
    }
  }

  private privacySection(): HTMLElement {
    const check = (key: keyof typeof this.clearChoice, label: string) =>
      h(
        'label',
        { class: 'check-row' },
        h('input', { type: 'checkbox', checked: this.clearChoice[key], on: { change: (e) => (this.clearChoice[key] = (e.target as HTMLInputElement).checked) } }),
        h('span', {}, label),
      );
    const list = h('div', { class: 'perm-list' });
    const perms = this.permissions;
    if (!perms) list.appendChild(h('div', { class: 'hint' }, 'Loading…'));
    else if (perms.origins.length === 0 && perms.schemes.length === 0) list.appendChild(h('div', { class: 'ext-empty' }, 'No remembered decisions. Sites ask each time.'));
    else {
      const byOrigin = new Map<string, PermissionDecision[]>();
      for (const d of perms.origins) byOrigin.set(d.origin, [...(byOrigin.get(d.origin) ?? []), d]);
      for (const [origin, decisions] of byOrigin) {
        list.appendChild(
          h(
            'div',
            { class: 'perm-row' },
            h('span', { class: 'origin', title: origin }, origin),
            h('span', { class: 'decisions' }, decisions.map((d) => `${d.permission}: ${d.allowed ? 'allowed' : 'blocked'}`).join(' · ')),
            h('button', { class: 'btn sm ghost', on: { click: () => void this.resetOrigin(origin) } }, 'Forget'),
          ),
        );
      }
      for (const s of perms.schemes) {
        list.appendChild(
          h(
            'div',
            { class: 'perm-row' },
            // The site first, as in the rows above: a long address must not push its own end out of sight.
            h('span', { class: 'origin', title: s.origin === 'typed' ? '' : s.origin }, s.origin === 'typed' ? 'Links you type' : s.origin),
            h('span', { class: 'decisions' }, `${s.scheme}: links ${s.allowed ? 'always open in the other app' : 'are always blocked'}`),
            h('button', { class: 'btn sm ghost', on: { click: () => void this.resetScheme(s.scheme, s.origin) } }, 'Forget'),
          ),
        );
      }
    }
    const settings = this.settings!;
    const b = this.blocker;
    const blockerSection = h(
      'section',
      {},
      this.sectionHead(
        'Trackers and ads',
        'Requests to known tracking and ad hosts are cancelled before they leave this Mac. A site’s info popover counts them and turns blocking off for that site.',
      ),
      this.row(
        'Block trackers',
        h(
          'div',
          { class: 'row-inline' },
          this.toggle('', settings.blockTrackers, (v) => void this.save({ blockTrackers: v })),
          h('span', { class: 'hint' }, b ? `${b.builtin} hosts on the list · ${b.blockedTotal} requests blocked since start` : 'Loading…'),
        ),
      ),
      b && b.allowed.length > 0
        ? this.row(
            'Allowed sites',
            h(
              'div',
              { class: 'perm-list' },
              ...b.allowed.map((host) =>
                h('div', { class: 'perm-row' }, h('span', { class: 'origin' }, host), h('span', { class: 'decisions' }, 'blocking off'), h('button', { class: 'btn sm ghost', on: { click: () => void this.blockerAction(api.invoke('blocker:allow', { host, allowed: false })) } }, 'Block again')),
              ),
            ),
          )
        : null,
    );
    return h(
      'div',
      { class: 'stack sections' },
      blockerSection,
      this.searchSection(),
      h(
        'section',
        {},
        this.sectionHead('Clear browsing data', 'Removes what sites stored in the shared web session. Private spaces keep nothing; History has its own Clear….'),
        h('div', { class: 'row-inline' }, check('cookies', 'Cookies and sign-ins'), check('cache', 'Cache'), check('storage', 'Site storage (localStorage, IndexedDB, service workers)')),
        h(
          'div',
          { class: 'row-inline' },
          h(
            'button',
            {
              class: 'btn',
              on: {
                click: (event) => {
                  const button = event.currentTarget as HTMLElement;
                  void confirmed(destroyQuestion({ icon: 'trash', title: 'Clear the selected browsing data?', detail: 'You will be signed out of sites.', deed: 'Clear Data' }), () => button).then((yes) => {
                    if (yes) void api.invoke('privacy:clear', { ...this.clearChoice }).catch(this.report);
                  });
                },
              },
            },
            icon('trash', 13),
            'Clear now',
          ),
        ),
      ),
      h('section', {}, this.sectionHead('Site permissions', 'Decisions you asked Mozel to remember (camera, microphone, location, notifications, tabs a page opens by itself, links for other apps). Forget one and the site asks again.'), list),
    );
  }

  /** Main reports a change in the updater (checking, downloading, ready, error). */
  onUpdateStatus(status: UpdateStatus): void {
    this.update = status;
    if (this.section === 'About' && this.settings) this.render();
  }

  private async loadAbout(): Promise<void> {
    try {
      const [info, defaultBrowser, update] = await Promise.all([api.invoke('app:info'), api.invoke('app:default-browser', { set: false }), api.invoke('update:status')]);
      this.about = { info, defaultBrowser };
      this.update = update;
      // About shows the version; General whether Mozel is the default browser.
      if (this.section === 'About' || this.section === 'General') this.render();
    } catch (err) {
      this.report(err);
    }
  }

  private aboutSection(settings: Settings): HTMLElement {
    const a = this.about;
    const info = a?.info;
    const update = this.update;
    const updates = settings.updates;
    const updateText = updateStatusText(update, info?.version ?? '');
    const packaged = info?.packaged ?? false;
    return h(
      'div',
      { class: 'stack sections' },
      h(
        'section',
        {},
        // The app's own icon, as the Dock shows it.
        h('div', { class: 'about-brand' }, h('img', { class: 'about-icon', attrs: { src: appIconUrl, width: '56', height: '56', alt: '', draggable: 'false' } }), wordmark(34)),
        this.sectionHead(`Mozel ${info?.version ?? ''}`, info ? `Electron ${info.electron} · Chromium ${info.chrome} · Node ${info.node}` : 'Loading…'),
        h('div', { class: 'hint' }, packaged ? 'Packaged app.' : 'Running from source (npm run dev). Signing, default-browser registration and updates need the packaged app: npm run package.'),
        info?.uncleanExit ? h('div', { class: 'hint warn' }, 'The previous run did not quit cleanly. Your state was restored from the last save; the crash log has the details.') : null,
        h(
          'div',
          { class: 'row-inline' },
          h('span', { class: 'hint' }, 'Open source under the MIT License, with third-party software under its own licences.'),
          h('button', { class: 'btn ghost sm about-licences', type: 'button', on: { click: () => void api.invoke('app:show-licences').catch(this.report) } }, 'Licences'),
        ),
      ),
      this.deps.openSetup
        ? h(
            'section',
            { class: 'st-setup' },
            this.sectionHead('Setup', 'The sheet of the first start: the look and its colour, what to bring from another browser, the dashboard, the default browser and the hosts.'),
            h('div', { class: 'row-inline' }, h('button', { class: 'btn st-setup-open', type: 'button', on: { click: () => this.deps.openSetup?.() } }, 'Show Setup Again')),
          )
        : null,
      h(
        'section',
        {},
        this.sectionHead('Updates', 'Mozel downloads a new version in the background; you choose when to restart. A run from source contacts nothing.'),
        // Two rows: whether Mozel looks by itself, and where the updater stands now with the one thing to do about it.
        this.row(
          'Automatic',
          h('div', { class: 'row-inline' }, this.toggle('Check for updates automatically', updates.auto, (v) => void this.save({ updates: { auto: v } })), h('span', { class: 'hint' }, 'Every six hours')),
        ),
        this.row(
          'Status',
          h(
            'div',
            { class: 'row-inline' },
            h('span', { class: 'hint status update-status', attrs: { role: 'status' } }, updateText),
            update.phase === 'ready'
              ? h('button', { class: 'btn primary update-install', type: 'button', on: { click: () => void api.invoke('update:install').catch(this.report) } }, 'Restart to Update')
              : h('button', { class: 'btn ghost sm update-check', type: 'button', disabled: !(update.phase === 'off' || update.phase === 'idle' || update.phase === 'error'), on: { click: () => void api.invoke('update:check').catch(this.report) } }, 'Check Now'),
          ),
        ),
      ),
    );
  }

  /** Main tells us the store changed (saved from a page, removed here): re-read when shown. */
  refreshPasswords(): void {
    this.passwords = null;
    if (this.section === 'Passwords' && this.settings) void this.loadPasswords();
  }

  private async loadPasswords(): Promise<void> {
    try {
      const loaded = await api.invoke('pw:list');
      const changed = JSON.stringify(loaded) !== JSON.stringify(this.passwords);
      this.passwords = loaded;
      if (changed && this.section === 'Passwords') this.render();
    } catch (err) {
      this.passwords = { available: false, entries: [] };
      this.report(err);
    }
  }

  private passwordsSection(): HTMLElement {
    const pw = this.passwords;
    const list = h('div', { class: 'perm-list' });
    if (!pw) list.appendChild(h('div', { class: 'hint' }, 'Loading…'));
    else if (pw.entries.length === 0) list.appendChild(h('div', { class: 'ext-empty' }, h('div', {}, 'No saved passwords.'), h('div', { class: 'small' }, 'Fill in a login form, then run “Save Password from This Page” (palette or the key chip in the address bar).')));
    else {
      for (const e of pw.entries) {
        if (this.editingPassword?.id === e.id) {
          list.appendChild(this.passwordEditRow(this.editingPassword));
          continue;
        }
        list.appendChild(
          h(
            'div',
            { class: 'perm-row pw-row' },
            h('span', { class: 'origin' }, e.host),
            h(
              'span',
              { class: 'decisions' },
              e.username || h('span', { class: 'pw-unnamed' }, '(no username)'),
              e.account ? h('span', { class: 'pw-account' }, ` · account ${e.account}`) : null,
              h('span', { class: 'when' }, ` · ${new Date(e.updatedAt).toLocaleDateString()}`),
            ),
            h(
              'span',
              { class: 'row-inline' },
              h(
                'button',
                {
                  class: 'iconbtn',
                  title: 'Edit site and username',
                  on: {
                    click: () => {
                      this.editingPassword = { id: e.id, host: e.host, username: e.username, account: e.account ?? '', focus: 'username' };
                      this.render();
                    },
                  },
                },
                icon('pencil', 12),
              ),
              h('button', { class: 'btn sm ghost', title: 'Copy username', on: { click: () => void api.invoke('pw:copy', { id: e.id, what: 'username' }).catch(this.report) } }, icon('copy', 12), 'Username'),
              h(
                'button',
                {
                  class: 'btn sm ghost',
                  title: 'Copy password',
                  on: {
                    click: (event) => {
                      // Where Touch ID is not at hand a question stands before the copy: beside this button.
                      const button = event.currentTarget as HTMLElement;
                      const anchor = keep(() => button);
                      void api
                        .invoke('pw:copy', { id: e.id, what: 'password', anchor })
                        .catch(this.report)
                        .finally(() => forget(anchor));
                    },
                  },
                },
                icon('copy', 12),
                'Password',
              ),
              h(
                'button',
                {
                  class: 'iconbtn',
                  title: 'Delete',
                  on: {
                    click: (event) => {
                      const button = event.currentTarget as HTMLElement;
                      void confirmed(destroyQuestion({ icon: 'key', title: 'Delete this saved password?', detail: [{ site: e.username || '(no username)' }, ' at ', { site: e.host }], deed: 'Delete Password' }), () => button).then((yes) => {
                        if (yes) void api.invoke('pw:remove', { id: e.id }).then(() => this.loadPasswords()).catch(this.report);
                      });
                    },
                  },
                },
                icon('x', 12),
              ),
            ),
          ),
        );
      }
    }
    const host = h('input', { class: 'field', placeholder: 'Site, e.g. github.com', value: this.newPassword.host, spellcheck: false, on: { input: (ev) => (this.newPassword.host = (ev.target as HTMLInputElement).value) } });
    const user = h('input', { class: 'field', placeholder: 'Username or email', value: this.newPassword.username, spellcheck: false, on: { input: (ev) => (this.newPassword.username = (ev.target as HTMLInputElement).value) } });
    const pass = h('input', { class: 'field mono', placeholder: 'Password', value: this.newPassword.password, spellcheck: false, on: { input: (ev) => (this.newPassword.password = (ev.target as HTMLInputElement).value) } });
    pass.type = 'password';
    const add = async () => {
      const { host: hostValue, username, password } = this.newPassword;
      if (!hostValue.trim() || !password) return;
      try {
        await api.invoke('pw:save', { host: hostValue.trim(), username: username.trim(), password });
        this.newPassword = { host: '', username: '', password: '' };
        await this.loadPasswords();
        this.render();
      } catch (err) {
        this.report(err);
      }
    };
    return h(
      'div',
      { class: 'stack sections' },
      h(
        'section',
        {},
        this.sectionHead(
          'Saved passwords',
          pw && !pw.available
            ? IS_MAC
              ? 'Encryption is not available on this Mac, so passwords cannot be saved.'
              : 'No system keyring is running (such as GNOME Keyring or KWallet), so Mozel saves no passwords: without one they would be sealed with a key everyone has.'
            : 'Kept on this Mac, encrypted with a key in your Keychain; nothing syncs. On a site with one, the key in the address bar fills it in.',
        ),
        list,
      ),
      h(
        'section',
        {},
        this.sectionHead('Add a password', 'Or save one from a login form. A CSV exported from the Passwords app or another browser can be imported; delete the file after.'),
        h('div', { class: 'row-inline' }, h('button', { class: 'btn ghost', disabled: !(pw?.available ?? false), on: { click: () => void api.invoke('pw:import-csv').then(() => this.refreshPasswords()).catch(this.report) } }, icon('import', 13), 'Import CSV…')),
        h('div', { class: 'row-inline' }, host, user, pass),
        h(
          'div',
          { class: 'row-inline' },
          h('button', { class: 'btn primary', disabled: !(pw?.available ?? false), on: { click: () => void add() } }, icon('key', 13), 'Save'),
          h(
            'button',
            {
              class: 'btn ghost',
              on: {
                click: () => {
                  void api.invoke('pw:generate').then(({ password }) => {
                    this.newPassword.password = password;
                    pass.value = password;
                    pass.type = 'text';
                  });
                },
              },
            },
            'Generate',
          ),
          h('span', { class: 'hint' }, '20 characters, letters, digits and symbols'),
        ),
      ),
    );
  }

  /** A saved login's row while its site, username and account are changed: the password is not touched (nor opened). */
  private passwordEditRow(edit: { id: string; host: string; username: string; account: string; focus: 'host' | 'username' | 'account' }): HTMLElement {
    const done = (): void => {
      this.editingPassword = null;
      this.render();
    };
    const save = async (): Promise<void> => {
      if (!edit.host.trim()) return;
      try {
        await api.invoke('pw:edit', { id: edit.id, host: edit.host.trim(), username: edit.username.trim(), account: edit.account.trim() });
        this.editingPassword = null;
        await this.loadPasswords();
        this.render();
      } catch (err) {
        this.report(err);
      }
    };
    const field = (part: 'host' | 'username' | 'account', placeholder: string, label: string): HTMLInputElement => {
      const input = h('input', {
        class: 'field',
        placeholder,
        value: edit[part],
        spellcheck: false,
        attrs: { 'aria-label': label, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off' },
        dataset: { part },
        on: {
          input: (ev) => (edit[part] = (ev.target as HTMLInputElement).value),
          focus: () => (edit.focus = part),
          keydown: (ev) => {
            const key = ev.key;
            if (key === 'Enter') {
              ev.preventDefault();
              void save();
            } else if (key === 'Escape') {
              ev.preventDefault();
              ev.stopPropagation();
              done();
            }
          },
        },
      });
      return input;
    };
    const fields = [field('host', 'Site, e.g. github.com', 'Site'), field('username', 'Username or email', 'Username'), field('account', 'Account (optional)', 'Account')];
    const row = h(
      'div',
      { class: 'pw-edit', attrs: { role: 'group', 'aria-label': 'Edit saved password' } },
      ...fields,
      h(
        'span',
        { class: 'row-inline' },
        h('button', { class: 'btn sm ghost', type: 'button', on: { click: done } }, 'Cancel'),
        h('button', { class: 'btn sm primary', type: 'button', on: { click: () => void save() } }, 'Save'),
      ),
    );
    // The field that had the keyboard keeps it when the list is drawn again (a save elsewhere redraws it).
    requestAnimationFrame(() => {
      const target = fields.find((f) => f.dataset['part'] === edit.focus);
      if (target && target.isConnected && document.activeElement !== target) {
        target.focus();
        const end = target.value.length;
        target.setSelectionRange(end, end);
      }
    });
    return row;
  }

  /** Saved cards, and the sites marked Never, after the logins (components/cards-part.ts). */
  private cardsSection(): HTMLElement {
    return cardsPart(() => {
      if (this.section === 'Passwords') this.render();
    }, this.report);
  }

  private async loadBlocker(): Promise<void> {
    try {
      const loaded = await api.invoke('blocker:status');
      const changed = JSON.stringify(loaded) !== JSON.stringify(this.blocker);
      this.blocker = loaded;
      if (changed && this.section === 'Privacy') this.render();
    } catch (err) {
      this.blocker = { enabled: false, builtin: 0, allowed: [], blockedTotal: 0 };
      this.report(err);
    }
  }

  private async blockerAction(action: Promise<unknown>): Promise<void> {
    try {
      await action;
    } catch (err) {
      this.report(err);
    }
    await this.loadBlocker();
  }

  private async loadPermissions(): Promise<void> {
    try {
      const loaded = await api.invoke('privacy:permissions');
      const changed = JSON.stringify(loaded) !== JSON.stringify(this.permissions);
      this.permissions = loaded;
      if (changed && this.section === 'Privacy') this.render();
    } catch (err) {
      this.permissions = { origins: [], schemes: [] };
      this.report(err);
    }
  }

  private async resetOrigin(origin: string): Promise<void> {
    try {
      await api.invoke('site:reset', { origin });
      await this.loadPermissions();
    } catch (err) {
      this.report(err);
    }
  }

  private async resetScheme(scheme: string, origin: string): Promise<void> {
    try {
      await api.invoke('privacy:reset-scheme', { scheme, origin });
      await this.loadPermissions();
    } catch (err) {
      this.report(err);
    }
  }

  private notificationsSection(settings: Settings): HTMLElement {
    const n = settings.notifications;
    const set = (patch: Partial<typeof n>) => void this.save({ notifications: { ...n, ...patch } });
    // The three things an agent may tell you, one row: each a switch with its word.
    const event = (label: string, title: string, on: boolean, change: (v: boolean) => void): HTMLElement => {
      const one = this.toggle(label, on, change);
      one.title = title;
      return one;
    };
    return h(
      'section',
      {},
      this.sectionHead(
        'When Mozel tells you',
        'Only for things you are not looking at: a session shown in the focused window never notifies. Clicking a notification brings the session up.',
      ),
      this.row(
        'When an agent',
        h(
          'div',
          { class: 'row-inline notify-events' },
          event('Finishes', 'An agent session (Claude Code, …) stops producing output; long shell commands too', n.agentDone, (v) => set({ agentDone: v })),
          event('Asks', 'A conversation’s agent waits for an approval, an answer or a secret', n.agentAsks !== false, (v) => set({ agentAsks: v })),
          event('Fails', 'A conversation’s turn stopped on an error', n.agentFailed !== false, (v) => set({ agentFailed: v })),
        ),
      ),
      this.row(
        'Sound',
        h(
          'div',
          { class: 'row-inline notify-sound' },
          ((): HTMLSelectElement => {
            const select = h('select', { class: 'field notify-sound-pick', attrs: { 'aria-label': 'The sound of a notification' } }, ...NOTIFICATION_SOUNDS.map((name) => h('option', { attrs: { value: name } }, name === 'default' ? 'The system’s own' : name === 'none' ? 'None' : name)));
            select.value = n.sound ?? 'default';
            select.addEventListener('change', () => set({ sound: select.value as (typeof NOTIFICATION_SOUNDS)[number] }));
            return select;
          })(),
          h('button', { class: 'btn sm ghost', type: 'button', title: 'A notification as Mozel makes one, with this sound', on: { click: () => void api.invoke('notify:try').catch(this.report) } }, 'Try It'),
        ),
      ),
      this.row('Reply strip', h('div', { class: 'row-inline' }, this.toggle('', n.replyBar, (v) => set({ replyBar: v })), h('span', { class: 'hint' }, 'When an AI answers out of view, a strip rises under the page for ten seconds, to reply from where you are'))),
    );
  }

  /** General › Tabs: how a start begins, when a web tab goes to the Archive, and a video's own window. */
  private tabsSection(settings: Settings): HTMLElement {
    const options = [
      { id: '0', label: 'Never' },
      { id: '12', label: '12 hours' },
      { id: '24', label: '1 day' },
      { id: '168', label: '1 week' },
    ] as const;
    const startup = [
      { id: 'restore', label: 'Restore everything', hint: 'Spaces, tabs, layouts as you left them' },
      { id: 'fresh', label: 'Start fresh', hint: 'Open web tabs go to the Archive; spaces, pinned tabs and favorites stay' },
    ] as const;
    return h(
      'section',
      {},
      this.sectionHead('Tabs', 'Web tabs left alone for a while move to History › Archived, where they can be brought back. Pinned tabs and splits stay.'),
      this.row('On start', this.segmented(startup, settings.startup, (id) => void this.save({ startup: id }))),
      this.row(
        'Archive after',
        this.segmented(options, String(settings.archiveAfterHours) as (typeof options)[number]['id'], (id) => void this.save({ archiveAfterHours: Number(id) })),
      ),
      this.row(
        'Picture in picture',
        h(
          'div',
          { class: 'row-inline' },
          this.toggle('', settings.autoPip, (v) => void this.save({ autoPip: v })),
          h('span', { class: 'hint' }, 'A video that plays with sound goes into a small window of its own when its tab is left, and back when the tab is in front again'),
        ),
      ),
    );
  }

  private async pickDownloadsDir(): Promise<void> {
    try {
      const { path } = await api.invoke('downloads:pick-dir');
      if (path) await this.save({ downloadsDir: path });
    } catch (err) {
      this.report(err);
    }
  }

  private appearance(settings: Settings): HTMLElement {
    // The colours are the open space's (docs/decisions/0008-one-glass.md); the theme and the glass are the app's. What
    // waits for you and what cannot be undone are always Auto, made from these.
    const space = this.deps.openSpace();
    const colour = space?.colour ?? null;
    const accentNow: AccentSetting = space?.accent ?? 'mono';
    const setColours = (patch: Partial<Pick<Space, 'colour' | 'accent'>>): void => {
      if (space) void api.invoke('space:colours', { spaceId: space.id, ...patch }).catch((err: unknown) => this.report(err));
    };
    const themeOptions = h('div', { class: 'options' });
    for (const theme of THEMES) {
      // With a main colour the two looks are no longer the sky's: they are named for what they are.
      const own = colour !== null;
      const name = own && theme.id === 'light' ? 'Light' : own && theme.id === 'dark' ? 'Dark' : theme.name;
      const hint = own && theme.id === 'light' ? 'your colour, pale glass' : own && theme.id === 'dark' ? 'your colour, deep glass' : theme.hint;
      const option = h(
        'button',
        { class: `option swatch ${theme.id}${settings.theme === theme.id ? ' selected' : ''}`, on: { click: () => void this.save({ theme: theme.id }) } },
        h('span', { class: 'preview' }, h('i', {}), h('i', {}), h('i', {})),
        h('span', { class: 'name' }, name),
        h('span', { class: 'hint' }, hint),
      );
      const looks = (['light', 'dark'] as const).map((mode) => buildScheme(colour, mode));
      if (looks[0] && looks[1]) {
        const [light, deep] = [looks[0], looks[1]];
        option.style.setProperty('--tp-light', light.chrome['--g1']!);
        option.style.setProperty('--tp-light-text', light.chrome['--fg']!);
        option.style.setProperty('--tp-light-soft', light.chrome['--fg-muted']!);
        option.style.setProperty('--tp-dark', deep.chrome['--g0']!);
        option.style.setProperty('--tp-dark-soft', deep.chrome['--fg-muted']!);
        option.style.setProperty('--tp-dark-raised', deep.chrome['--g2']!);
      }
      themeOptions.appendChild(option);
    }
    // The accent's chips; Auto shows the colour it worked out (the one in force here).
    const accentOptions = h('div', { class: 'accents', attrs: { role: 'group' } });
    for (const option of ACCENT_OPTIONS) {
      accentOptions.appendChild(
        h(
          'button',
          {
            class: `accent-swatch${accentNow === option.id ? ' selected' : ''}`,
            title: option.id === 'mono' ? (colour ? 'Auto: a tone of the main colour that reads on it' : 'Auto: the built-in sea (seafoam at night, deep teal by day)') : option.name,
            dataset: { accent: option.id, ...(option.id === 'mono' ? { auto: 'accent' } : {}) },
            attrs: { 'aria-pressed': String(accentNow === option.id) },
            on: { click: () => setColours({ accent: option.id === 'mono' ? null : option.id }) },
          },
          h('span', { class: 'dot' }),
          h('span', { class: 'name' }, option.name),
        ),
      );
    }
    const through = settings.material.through;
    return h(
      'div',
      { class: 'stack sections' },
      h('section', {}, this.sectionHead('Theme', 'Applies to the chrome and tells web pages your preferred colour scheme.'), themeOptions),
      h(
        'section',
        { class: 'space-colours' },
        this.sectionHead(space ? `Colours of “${space.name}”` : 'Colours', 'Each space has a main colour, and an accent made from it. Text and marks are worked out from them and keep their contrast.'),
        colourPalette({
          value: colour,
          noneLabel: 'Default (Midnight and Sunny)',
          noneSeed: null,
          onPick: (picked) => {
            const hadFocus = paletteHasFocus();
            if (!space) return;
            void api
              .invoke('space:colours', { spaceId: space.id, colour: picked })
              .then(() => refocusPalette(this.body, hadFocus))
              .catch((err: unknown) => this.report(err));
          },
        }),
      ),
      h('section', {}, this.sectionHead('Accent', 'The active row, rings, selections and links. Auto is made from the main colour, to read on it.'), accentOptions),
      // The glass the window is made of (docs/decisions/0008-one-glass.md) and the chrome's own size, one section.
      h(
        'section',
        { class: 'glass-section' },
        this.sectionHead('Window', 'The window is frosted glass in the colours of the space in front. Web pages keep their own size.'),
        IS_MAC
          ? this.row(
              'Shows through',
              h(
                'div',
                { class: 'row-inline' },
                this.stepper(through, THROUGH_MIN, THROUGH_MAX, THROUGH_STEP, (v) => void this.save({ material: { through: Math.round(v) } }), '%'),
                h('span', { class: 'hint' }, 'How much of the desktop shows through, blurred. Words stay readable at every share'),
              ),
            )
          : null,
        this.row('UI scale', h('div', { class: 'row-inline' }, this.stepper(settings.uiScale, 90, 150, 10, (v) => void this.save({ uiScale: Math.round(v) }), '%'), h('span', { class: 'hint' }, 'Sidebar, panels and palette'))),
        // (The dashboard's style is chosen on the dashboard, in its head: one place for it.)
        IS_MAC ? null : h('div', { class: 'hint' }, 'The desktop shows through on macOS. Here the glass stands on its own colour.'),
      ),
    );
  }

  /**
   * Terminal: the font, the size and the colours (of what a terminal prints, and of code in a review's diff), where a
   * new terminal starts, and the sessions kept in tmux.
   */
  private codeSection(settings: Settings): HTMLElement {
    const term = settings.terminal;
    const set = (patch: Partial<TerminalSettings>) => void this.save({ terminal: { ...term, ...patch } });
    if (this.tmux === null) {
      void api
        .invoke('term:tmux')
        .then(({ path }) => {
          this.tmux = path ?? '';
          this.render();
        })
        .catch(() => (this.tmux = ''));
    }
    const preview = h(
      'div',
      { class: `term-preview palette-${term.palette}` },
      h('div', {}, h('span', { class: 'c-muted' }, '~/mozel '), h('span', { class: 'c-fg' }, 'on '), h('span', { class: 'c-green' }, 'main'), h('span', { class: 'c-muted' }, ' · '), h('span', { class: 'c-yellow' }, '2 changed')),
      h('div', {}, h('span', { class: 'c-fg' }, '$ npm run check'), h('span', { class: `cursor ${TERMINAL_FIXED.cursorStyle}${TERMINAL_FIXED.cursorBlink ? ' blink' : ''}` })),
      h('div', {}, h('span', { class: 'c-green' }, '✓ '), h('span', { class: 'c-fg' }, 'typecheck · lint · 42 tests '), h('span', { class: 'c-blue' }, '1.8s')),
      h('div', {}, h('span', { class: 'c-red' }, '✗ '), h('span', { class: 'c-fg' }, 'e2e/shell.spec.ts '), h('span', { class: 'c-magenta' }, 'timed out')),
    );
    // The preview wears the colours the terminal will: worked out in the same place (lib/term-look.ts).
    const look = terminalLook(term);
    const theme = look.theme;
    // On the pane's own ground, with what shows through it, and its words at full ink, as a terminal draws them: faded
    // as a whole, the sample read fainter than any terminal does.
    const colours = { bg: look.pane, fg: theme.foreground, muted: theme.brightBlack, red: theme.red, green: theme.green, yellow: theme.yellow, blue: theme.blue, magenta: theme.magenta };
    for (const [name, value] of Object.entries(colours)) if (value) preview.style.setProperty(`--pv-${name}`, value);
    preview.style.fontFamily = term.fontFamily;
    preview.style.fontSize = `${term.fontSize}px`;
    preview.style.lineHeight = String(TERMINAL_FIXED.lineHeight);
    const part = (kind: string, text: string): HTMLElement => h('span', { class: kind }, text);
    // A few lines in the colours code is given (the page carries them as --syn-…: renderer/lib/code-colours.ts).
    const code = h(
      'div',
      { class: 'code-preview', attrs: { 'aria-hidden': 'true' } },
      h('div', {}, part('c', '// Greets whoever comes by')),
      h('div', {}, part('k', 'export function '), part('f', 'greet'), part('o', '('), 'name', part('o', ': '), part('t', 'string'), part('o', ', '), 'times ', part('o', '= '), part('n', '2'), part('o', '): '), part('t', 'string'), part('o', ' {')),
      h('div', {}, '  ', part('k', 'const '), 'words ', part('o', '= '), part('s', '`hello, ${name}`'), part('o', ';')),
      h('div', {}, '  ', part('k', 'return '), 'words', part('o', '.'), part('f', 'repeat'), part('o', '('), 'times', part('o', ');')),
      h('div', {}, part('o', '}')),
    );
    code.style.fontFamily = term.fontFamily;
    code.style.fontSize = `${term.fontSize}px`;
    return h(
      'section',
      {},
      this.sectionHead('Font and colours', 'For every terminal, and for code in a review. Changes apply at once.'),
      preview,
      code,
      this.row('Font', this.fontPicker(term.fontFamily, (family) => set({ fontFamily: family }))),
      this.row('Size', this.stepper(term.fontSize, 8, 32, 0.5, (v) => set({ fontSize: v }), 'px')),
      this.row(
        'Colours',
        this.segmented(
          PALETTES.map((p) => ({ id: p.id, label: p.name, hint: p.hint })),
          term.palette,
          (id) => set({ palette: id }),
        ),
      ),
      // Where a new terminal starts: home, the project in front, or a folder of the user's.
      this.row(
        'Start in',
        h(
          'div',
          { class: 'row-inline' },
          this.segmented(
            [
              { id: 'home', label: 'Home', hint: 'Your home folder' },
              { id: 'project', label: 'Project', hint: 'The project in front, else your home folder' },
              { id: 'folder', label: 'Folder', hint: 'A folder you choose' },
            ],
            term.startIn === 'home' || term.startIn === 'project' ? term.startIn : 'folder',
            (id) => {
              if (id !== 'folder') return set({ startIn: id });
              void api
                .invoke('terminal:pick-dir')
                .then(({ path }) => {
                  if (path) set({ startIn: path });
                })
                .catch(this.report);
            },
          ),
          term.startIn !== 'home' && term.startIn !== 'project' ? h('span', { class: 'hint', title: term.startIn }, term.startIn.replace(/^\/Users\/[^/]+/, '~')) : null,
        ),
      ),
      this.row(
        'Keep sessions',
        h(
          'div',
          { class: 'row-inline' },
          this.toggle('', term.persistSessions, (v) => set({ persistSessions: v })),
          h('span', { class: 'hint' }, this.tmux === null ? 'Checking for tmux…' : this.tmux ? `Shells run in Mozel’s own tmux (${this.tmux}) and come back after a restart; tmux scrolls them` : 'No tmux here: shells start fresh after a restart (brew install tmux)'),
        ),
      ),
      h('div', { class: 'row-inline end' }, h('button', { class: 'btn ghost sm', on: { click: () => void this.save({ terminal: { ...DEFAULT_TERMINAL_SETTINGS } }) } }, 'Reset to defaults')),
    );
  }

  /** The hosts a task's pull requests and a conversation's issues (`#`) are read from with a key of the user's (Settings › Agents). */
  private keyedHosts(): HTMLElement[] {
    return [
      this.sectionHead(
        'Keys for other services',
        'A key you make at Bitbucket, GitCafe, Linear or Jira: kept encrypted in your Keychain, sent to that service only, never shown again. GitHub, GitLab and the rest use their own programs.',
      ),
      this.hostKeysList(),
    ];
  }

  /** The panel is closed (or covered): nothing waits for a key any more. */
  leave(): void {
    this.endRecording();
  }

  private keymap(): Map<string, string[]> {
    return resolveKeymap(this.settings?.shortcuts ?? {}, PLATFORM);
  }

  private async saveKeys(overrides: Overrides, focus: string | null): Promise<void> {
    try {
      this.settings = await api.invoke('settings:set', { shortcuts: Object.entries(overrides).map(([id, list]) => ({ id, keys: list })) });
      this.renderKeys(focus);
    } catch (err) {
      this.report(err);
    }
  }

  private startRecording(id: string, index: number): void {
    this.recording = { id, index };
    this.keyIssue = null;
    void api.invoke('shortcuts:recording', { on: true }).catch(this.report);
    this.renderKeys(`[data-key="${id}:${index}"]`);
  }

  /** Stops waiting for a key; the menu bar answers again. */
  private endRecording(): void {
    if (!this.recording) return;
    // A script added a moment ago that did not get its key goes again.
    const waited = this.recording.id.startsWith('script:') ? this.recording.id.slice('script:'.length) : null;
    if (waited !== null) this.pendingScripts = this.pendingScripts.filter((name) => name !== waited);
    this.recording = null;
    void api.invoke('shortcuts:recording', { on: false }).catch(this.report);
  }

  /** A key was pressed while `id` waited for one. */
  private onRecordKey(event: KeyboardEvent, id: string, index: number): void {
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
    // Tab alone goes on to the next control, and nothing waits any more.
    if (event.key === 'Tab' && plain) {
      this.endRecording();
      this.keyIssue = null;
      queueMicrotask(() => this.renderKeys(null));
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const here = `[data-key="${id}:${index}"]`;
    if (event.key === 'Escape' && plain && !event.shiftKey) {
      this.endRecording();
      this.keyIssue = null;
      this.renderKeys(here);
      return;
    }
    const had =
      id === 'summon'
        ? this.settings?.summonShortcut ? 1 : 0
        : id === 'float'
          ? this.settings?.floatShortcut ? 1 : 0
          : id === 'shot'
            ? this.settings?.windowShotShortcut ? 1 : 0
            : id.startsWith('script:')
            ? (this.settings?.scriptKeys ?? []).some((script) => `script:${script.name}` === id) ? 1 : 0
            : (this.keymap().get(id)?.length ?? 0);
    if ((event.key === 'Backspace' || event.key === 'Delete') && plain && !event.shiftKey) {
      this.endRecording();
      this.keyIssue = null;
      if (index >= had) this.renderKeys(`[data-key="${id}:${Math.max(0, had - 1)}"], [data-key="${id}:add"]`);
      else this.removeKey(id, index);
      return;
    }
    const chord = chordOfPress(event);
    if (!chord) return; // modifiers only, so far
    const label = chordLabel(chord, PLATFORM);
    const no = refusal(chord, PLATFORM);
    if (no) {
      this.keyIssue = { id, text: no };
      this.renderKeys(here);
      return;
    }
    const holder = holderOf(chord, this.keymap(), PLATFORM);
    // The keys of their own (the two system-wide ones, a script's): none may be a menu command's, nor another's.
    if (id === 'summon' || id === 'float' || id === 'shot' || id.startsWith('script:')) {
      const taken = this.ownKeys().find((other) => other.id !== id && this.sameKey(other.key, label));
      if (holder || taken) {
        this.keyIssue = { id, text: holder ? `${label} is the key of “${holder.label}”. Choose another, or give that command another key first` : `${label} ${taken!.does}. Choose another` };
        this.renderKeys(here);
        return;
      }
      this.endRecording();
      const accelerator = acceleratorOf(chord, PLATFORM);
      const name = id.slice('script:'.length);
      const patch =
        id === 'summon'
          ? { summonShortcut: accelerator }
          : id === 'float'
            ? { floatShortcut: accelerator }
            : id === 'shot'
              ? { windowShotShortcut: accelerator }
              : { scriptKeys: [...(this.settings?.scriptKeys ?? []).filter((script) => script.name !== name), { name, key: accelerator }] };
      void this.save(patch).then(() => this.focusKey(here));
      return;
    }
    if (holder && holder.id !== id) {
      // Asked, not taken: the other command would be left without this key.
      this.endRecording();
      this.keyIssue = { id, text: `${label} is the key of “${holder.label}”`, take: { index, chord } };
      this.renderKeys('.sc-issue .take');
      return;
    }
    const summon = this.settings?.summonShortcut ? parseAccelerator(this.settings.summonShortcut, PLATFORM) : null;
    if (summon && chordLabel(summon, PLATFORM) === label) {
      this.keyIssue = { id, text: `${label} summons Mozel from anywhere. Choose another, or change that key first` };
      this.renderKeys(here);
      return;
    }
    const floatKey = this.settings?.floatShortcut ? parseAccelerator(this.settings.floatShortcut, PLATFORM) : null;
    if (floatKey && chordLabel(floatKey, PLATFORM) === label) {
      this.keyIssue = { id, text: `${label} starts a task from anywhere. Choose another, or change that key first` };
      this.renderKeys(here);
      return;
    }
    const shotKey = this.settings?.windowShotShortcut ? parseAccelerator(this.settings.windowShotShortcut, PLATFORM) : null;
    if (shotKey && chordLabel(shotKey, PLATFORM) === label) {
      this.keyIssue = { id, text: `${label} takes the window in front from anywhere. Choose another, or change that key first` };
      this.renderKeys(here);
      return;
    }
    const script = (this.settings?.scriptKeys ?? []).find((one) => this.sameKey(one.key, label));
    if (script) {
      this.keyIssue = { id, text: `${label} runs “${script.name}”. Choose another, or change that key first` };
      this.renderKeys(here);
      return;
    }
    this.endRecording();
    this.keyIssue = null;
    void this.saveKeys(withKey(this.settings?.shortcuts ?? {}, id, index, chord, PLATFORM), here);
  }

  private removeKey(id: string, index: number): void {
    if (id === 'summon') {
      void this.save({ summonShortcut: null }).then(() => this.focusKey('[data-key="summon:add"]'));
      return;
    }
    if (id === 'float') {
      void this.save({ floatShortcut: null }).then(() => this.focusKey('[data-key="float:add"]'));
      return;
    }
    if (id === 'shot') {
      void this.save({ windowShotShortcut: null }).then(() => this.focusKey('[data-key="shot:add"]'));
      return;
    }
    if (id.startsWith('script:')) {
      const name = id.slice('script:'.length);
      void this.save({ scriptKeys: (this.settings?.scriptKeys ?? []).filter((script) => script.name !== name) }).then(() => this.focusKey('.sc-script-name'));
      return;
    }
    const left = (this.keymap().get(id)?.length ?? 1) - 1;
    void this.saveKeys(withoutKey(this.settings?.shortcuts ?? {}, id, index, PLATFORM), left > 0 ? `[data-key="${id}:${Math.min(index, left - 1)}"]` : `[data-key="${id}:add"]`);
  }

  private focusKey(selector: string | null): void {
    if (selector) this.body.querySelector<HTMLElement>(selector)?.focus();
  }

  /**
   * The keys of one command as chips: a click (or ↩) on one waits for its new key, the small
   * cross gives it up, and the dashed place before them takes one more.
   */
  private keyChips(id: string, name: string, list: readonly string[], max: number): HTMLElement {
    const chips = h('span', { class: 'sc-keys' });
    const waiting = (index: number): boolean => this.recording?.id === id && this.recording.index === index;
    const chip = (index: number, accelerator: string | null): HTMLElement => {
      const on = waiting(index);
      const cap = h(
        'button',
        {
          class: `sc-cap${on ? ' waiting' : ''}${accelerator ? '' : ' empty'}`,
          dataset: { key: `${id}:${accelerator ? index : 'add'}` },
          title: on ? 'Press the new key. Esc leaves it as it is' : accelerator ? `Change the key of ${name}` : `Add a key for ${name}`,
          attrs: { 'aria-label': on ? `${name}: press the new key` : accelerator ? `${name}: ${keyLabel(accelerator, PLATFORM)}. Change` : `${name}: add a key` },
          on: {
            click: () => {
              if (!on) this.startRecording(id, index);
            },
            keydown: (event) => {
              if (waiting(index)) this.onRecordKey(event, id, index);
            },
            blur: () => {
              // The keyboard went elsewhere (a click, another window): nothing waits any more.
              if (!waiting(index) || this.redrawingKeys) return;
              this.endRecording();
              this.keyIssue = null;
              queueMicrotask(() => this.renderKeys(null));
            },
          },
        },
        on ? 'Press a key…' : accelerator ? keyLabel(accelerator, PLATFORM) : icon('plus', 11),
      );
      if (on) cap.dataset['key'] = `${id}:${index}`;
      if (!accelerator || on) return h('span', { class: 'sc-key' }, cap);
      return h(
        'span',
        { class: 'sc-key' },
        cap,
        h('button', { class: 'sc-drop', title: `Remove ${keyLabel(accelerator, PLATFORM)} from ${name}`, on: { click: () => this.removeKey(id, index) } }, icon('x', 9)),
      );
    };
    // The empty place stands before the keys, so the keys keep their column at the right edge.
    if (list.length < max || waiting(list.length)) chips.appendChild(chip(list.length, null));
    list.forEach((accelerator, index) => chips.appendChild(chip(index, accelerator)));
    return chips;
  }

  /** The keys that are no menu command's: the two system-wide ones and the scripts', with what each does. */
  private ownKeys(): Array<{ id: string; key: string; does: string }> {
    const settings = this.settings;
    if (!settings) return [];
    return [
      ...(settings.summonShortcut ? [{ id: 'summon', key: settings.summonShortcut, does: 'summons Mozel from anywhere' }] : []),
      ...(settings.floatShortcut ? [{ id: 'float', key: settings.floatShortcut, does: 'starts a task from anywhere' }] : []),
      ...(settings.windowShotShortcut ? [{ id: 'shot', key: settings.windowShotShortcut, does: 'takes the window in front from anywhere' }] : []),
      ...settings.scriptKeys.map((script) => ({ id: `script:${script.name}`, key: script.key, does: `runs “${script.name}”` })),
    ];
  }

  private sameKey(accelerator: string, label: string): boolean {
    const chord = parseAccelerator(accelerator, PLATFORM);
    return chord !== null && chordLabel(chord, PLATFORM) === label;
  }

  /** A script's name typed in: its row waits for its key at once. */
  private addScriptKey(field: HTMLInputElement): void {
    const name = field.value.trim();
    if (!SCRIPT_NAME.test(name)) return;
    field.value = '';
    field.dispatchEvent(new Event('input'));
    if (!this.pendingScripts.includes(name) && !(this.settings?.scriptKeys ?? []).some((script) => script.name === name)) this.pendingScripts.push(name);
    this.startRecording(`script:${name}`, 0);
  }

  /** Set while the list is drawn again: a chip that loses the keyboard to its own redraw has not been left. */
  private redrawingKeys = false;

  private renderKeys(focus: string | null): void {
    const list = this.keyList;
    const settings = this.settings;
    if (!list || !settings) return;
    this.redrawingKeys = true;
    try {
      clear(list);
      const keymap = this.keymap();
      const needle = this.keyFilter.trim().toLowerCase();
      const groups = new Map<CommandGroup, HTMLElement[]>();
      for (const command of COMMANDS) {
        if (command.dev && !this.dev) continue;
        const own = keymap.get(command.id) ?? [];
        const labels = own.map((accelerator) => keyLabel(accelerator, PLATFORM));
        if (needle && ![command.label, GROUP_TITLES[command.group], ...labels].some((text) => text.toLowerCase().includes(needle))) continue;
        const changed = Object.prototype.hasOwnProperty.call(settings.shortcuts, command.id);
        const issue = this.keyIssue?.id === command.id ? this.keyIssue : null;
        const row = h(
          'div',
          { class: `sc-row${changed ? ' changed' : ''}`, dataset: { command: command.id } },
          h('span', { class: 'sc-name' }, command.label),
          changed
            ? h(
                'button',
                {
                  class: 'iconbtn sm sc-reset',
                  title: 'Back to the keys it came with',
                  on: { click: () => void this.saveKeys(withDefaults(settings.shortcuts, command.id), `[data-command="${command.id}"] .sc-cap`) },
                },
                icon('reload', 12),
              )
            : null,
          this.keyChips(command.id, command.label, own, MAX_KEYS),
        );
        const rows = groups.get(command.group) ?? [];
        rows.push(row);
        if (issue) {
          const take = issue.take;
          rows.push(
            h(
              'div',
              { class: 'sc-issue', attrs: { role: 'status' } },
              h('span', {}, issue.text),
              take
                ? h(
                    'button',
                    {
                      class: 'btn sm take',
                      on: {
                        click: () => {
                          this.keyIssue = null;
                          void this.saveKeys(withKey(settings.shortcuts, command.id, take.index, take.chord, PLATFORM), `[data-key="${command.id}:${take.index}"]`);
                        },
                      },
                    },
                    'Use It Here',
                  )
                : null,
              take
                ? h(
                    'button',
                    {
                      class: 'btn ghost sm',
                      on: {
                        click: () => {
                          this.keyIssue = null;
                          this.renderKeys(`[data-command="${command.id}"] .sc-cap`);
                        },
                      },
                    },
                    'Cancel',
                  )
                : null,
            ),
          );
        }
        groups.set(command.group, rows);
      }
      for (const [group, rows] of groups) list.appendChild(h('div', { class: 'sc-group' }, h('h4', {}, GROUP_TITLES[group]), ...rows));
      if (groups.size === 0) list.appendChild(h('p', { class: 'sub' }, `No command or key matches “${this.keyFilter.trim()}”.`));
      // The key that summons, drawn the same way (it is one of the system's, not the menu bar's).
      if (this.summonRow) {
        clear(this.summonRow);
        const summonIssue = this.keyIssue?.id === 'summon' ? this.keyIssue : null;
        this.summonRow.append(
          h('div', { class: 'sc-row sc-summon', dataset: { command: 'summon' } }, h('span', { class: 'sc-name' }, 'Summon Mozel'), this.keyChips('summon', 'Summon Mozel', settings.summonShortcut ? [settings.summonShortcut] : [], 1)),
        );
        if (summonIssue) this.summonRow.append(h('div', { class: 'sc-issue', attrs: { role: 'status' } }, h('span', {}, summonIssue.text)));
        // A task started from wherever one is: a small field over any app (main/float.ts), Mozel's window left where it is.
        const floatIssue = this.keyIssue?.id === 'float' ? this.keyIssue : null;
        this.summonRow.append(
          h('div', { class: 'sc-row sc-float', dataset: { command: 'float' } }, h('span', { class: 'sc-name' }, 'New Task from Anywhere'), this.keyChips('float', 'New Task from Anywhere', settings.floatShortcut ? [settings.floatShortcut] : [], 1)),
        );
        if (floatIssue) this.summonRow.append(h('div', { class: 'sc-issue', attrs: { role: 'status' } }, h('span', {}, floatIssue.text)));
        // The window in front taken, and that field brought up with it (T3 Code's SnapShots, Zeron's Appshots).
        const shotIssue = this.keyIssue?.id === 'shot' ? this.keyIssue : null;
        this.summonRow.append(
          h('div', { class: 'sc-row sc-shot', dataset: { command: 'shot' } }, h('span', { class: 'sc-name' }, 'Window in Front to a Task'), this.keyChips('shot', 'Window in Front to a Task', settings.windowShotShortcut ? [settings.windowShotShortcut] : [], 1)),
        );
        if (shotIssue) this.summonRow.append(h('div', { class: 'sc-issue', attrs: { role: 'status' } }, h('span', {}, shotIssue.text)));
      }
      // Scripts with a key of their own, then any added that wait for theirs.
      if (this.scriptRow) {
        clear(this.scriptRow);
        const keyed = settings.scriptKeys;
        for (const name of [...keyed.map((script) => script.name), ...this.pendingScripts.filter((one) => !keyed.some((script) => script.name === one))]) {
          const id = `script:${name}`;
          const key = keyed.find((script) => script.name === name)?.key;
          this.scriptRow.append(h('div', { class: 'sc-row sc-script', dataset: { command: id } }, h('span', { class: 'sc-name' }, `Run “${name}”`), this.keyChips(id, `Run “${name}”`, key ? [key] : [], 1)));
          if (this.keyIssue?.id === id) this.scriptRow.append(h('div', { class: 'sc-issue', attrs: { role: 'status' } }, h('span', {}, this.keyIssue.text)));
        }
      }
    } finally {
      this.redrawingKeys = false;
    }
    this.focusKey(focus);
    // What was said about the last press is read where it stands, also at the foot of the page.
    this.body.querySelector('.sc-issue')?.scrollIntoView({ block: 'nearest' });
  }

  private shortcutsSection(): HTMLElement {
    const settings = this.settings;
    const changed = Object.keys(settings?.shortcuts ?? {}).length;
    const filter = h('input', {
      class: 'field sc-filter',
      type: 'text',
      value: this.keyFilter,
      placeholder: 'Find a command or a key…',
      spellcheck: false,
      attrs: { 'aria-label': 'Find a command or a key', autocomplete: 'off', name: 'shortcut-filter' },
    });
    filter.addEventListener('input', () => {
      this.keyFilter = filter.value;
      this.renderKeys(null);
    });
    const resetAll = h(
      'button',
      {
        class: 'btn ghost sm sc-reset-all',
        hidden: changed === 0,
        on: {
          click: () => {
            void confirmed(
              destroyQuestion({ icon: 'history', title: 'Reset every shortcut?', detail: `${changed} command${changed === 1 ? ' goes' : 's go'} back to the keys ${changed === 1 ? 'it' : 'they'} came with.`, deed: 'Reset All' }),
              () => resetAll,
            ).then((yes) => {
              if (yes) void this.saveKeys({}, null).then(() => this.render());
            });
          },
        },
      },
      'Reset All',
    );
    this.keyList = h('div', { class: 'sc-list' });
    this.summonRow = h('div', {});
    this.scriptRow = h('div', { class: 'sc-scripts' });
    const scriptName = h('input', { class: 'field sc-script-name', type: 'text', placeholder: 'A script’s name: test, lint, dev…', spellcheck: false, attrs: { 'aria-label': 'The name of a script to give a key' } });
    const addScript = h('button', { class: 'btn sm', type: 'button', disabled: true }, 'Add');
    scriptName.addEventListener('input', () => (addScript.disabled = !SCRIPT_NAME.test(scriptName.value.trim())));
    scriptName.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        this.addScriptKey(scriptName);
      }
    });
    addScript.addEventListener('click', () => this.addScriptKey(scriptName));
    const section = h(
      'div',
      { class: 'stack sections' },
      h(
        'section',
        {},
        h('div', { class: 'section-head sc-head' }, headTitle('Commands'), resetAll, h('p', { class: 'sub' }, 'Click a key and press the new one. The menu bar shows the same keys; nothing else in the window names them.')),
        filter,
        this.keyList,
      ),
      h(
        'section',
        {},
        this.sectionHead('From anywhere', 'Keys that work in any app: Mozel with its palette, a small field that starts a task, or the window in front handed to a task.'),
        this.summonRow,
      ),
      h(
        'section',
        {},
        this.sectionHead('Scripts', 'A key for a script, run beside the conversation in front in its project: your own script of that name first, then package.json’s.'),
        this.scriptRow,
        h('div', { class: 'sc-script-add' }, scriptName, addScript),
      ),
      h(
        'section',
        {},
        this.sectionHead('Keys that stay as they are', 'They act where the keyboard is, or they are done with the pointer.'),
        h(
          'div',
          { class: 'keys-grid' },
          ...FIXED_KEYS.map(([title, rows]) =>
            h(
              'div',
              { class: 'keys-group' },
              h('h4', {}, title),
              h('div', { class: 'keys' }, ...rows.map(([key, what]) => h('div', { class: 'key-row' }, h('kbd', {}, key), h('span', {}, what)))),
            ),
          ),
        ),
      ),
    );
    this.renderKeys(null);
    return section;
  }

  private extensionsSection(): HTMLElement {
    const settings = this.settings;
    const list = h('div', { class: 'ext-list' });
    if (this.extensions.length === 0 && !this.pendingExt) {
      list.appendChild(
        h('div', { class: 'ext-empty' }, h('div', {}, 'No extensions yet.'), h('div', { class: 'small' }, 'Find one in the Chrome Web Store: its page there gets “Add to Mozel” beside the address.')),
      );
    }
    for (const ext of this.extensions) list.appendChild(this.extensionRow(ext));
    const fromStore = this.extensions.some((ext) => ext.storeId !== null);
    // The store is a site: it opens as a tab, and Settings step aside. A few words go straight to its search.
    const search = h('input', { class: 'field', placeholder: 'Search the Chrome Web Store…', spellcheck: false, attrs: { 'aria-label': 'Search the Chrome Web Store', autocomplete: 'off', name: 'store-search' } });
    search.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      this.deps.openUrl(storeSearchUrl(search.value, this.deps.storeBase()));
    });
    const storeBtn = h('button', { class: 'btn primary', on: { click: () => this.deps.openUrl(storeSearchUrl(search.value, this.deps.storeBase())) } }, icon('external', 13), 'Open the Store');
    const addBtn = h('button', { class: 'btn', disabled: this.extBusy, on: { click: () => void this.pickExtension() } }, icon('folder', 13), 'Add unpacked…');
    const updateBtn = h('button', { class: 'btn', disabled: this.extBusy || !fromStore, on: { click: () => void this.checkExtensionUpdates() } }, 'Check for Updates');
    return h(
      'section',
      {},
      this.sectionHead(
        'Installed extensions',
        'From the Chrome Web Store or a folder. Scripts in pages, popups, storage, tabs and menus work; rule-based blocking, side panels and Google sign-in do not. None run in private spaces.',
      ),
      h('div', { class: 'row-inline ext-store' }, search, storeBtn),
      this.bringRow(),
      this.pendingExt ? this.extensionConfirm(this.pendingExt) : null,
      list,
      h('div', { class: 'row-inline' }, addBtn, updateBtn, h('span', { class: 'hint' }, 'An extension can read and change every page its permissions cover. Add only what you trust.')),
      settings
        ? this.row(
            // Short enough for one line in the label's column.
            'Daily updates',
            h(
              'div',
              { class: 'row-inline' },
              this.toggle('', settings.extensionUpdates, (v) => void this.save({ extensionUpdates: v })),
              h('span', { class: 'hint' }, 'Once a day the Store’s extensions’ ids and versions go to Google; a newer one is put in place unless it asks for more'),
            ),
          )
        : null,
    );
  }

  private async checkExtensionUpdates(): Promise<void> {
    this.extBusy = true;
    this.render();
    try {
      const { updated } = await api.invoke('ext:update');
      const waiting = this.extensions.filter((ext) => ext.update !== null).length;
      this.deps.onError(updated > 0 ? `Updated ${updated} extension${updated === 1 ? '' : 's'}` : waiting > 0 ? 'An update waits for your yes' : 'Every extension is up to date');
    } catch (err) {
      this.report(err);
    } finally {
      this.extBusy = false;
      this.render();
    }
  }

  private extensionRow(ext: ExtensionSummary): HTMLElement {
    const glyph = ext.icon ? h('img', { attrs: { src: ext.icon, alt: '' } }) : h('span', { class: 'initial' }, ext.name.slice(0, 1).toUpperCase());
    const meta: string[] = [];
    if (ext.version) meta.push(`v${ext.version}`);
    if (ext.manifestVersion) meta.push(`MV${ext.manifestVersion}`);
    if (ext.hasPopup) meta.push('popup');
    return h(
      'div',
      { class: `ext-row${ext.enabled ? '' : ' off'}${ext.error ? ' error' : ''}` },
      h('span', { class: 'glyph' }, glyph),
      h(
        'div',
        { class: 'main' },
        h('div', { class: 'title-row' }, h('span', { class: 'name' }, ext.name), h('span', { class: 'meta' }, meta.join(' · '))),
        ext.description ? h('div', { class: 'desc' }, ext.description) : null,
        h('div', { class: 'perms' }, this.permissionText(ext)),
        ext.missing.length > 0 ? h('div', { class: 'perms' }, `Uses parts of Chrome that Mozel does not have: ${ext.missing.join(', ')}. Some of it will not work.`) : null,
        ext.error ? h('div', { class: 'err' }, icon('alert', 12), ext.error) : null,
        ext.update
          ? h(
              'div',
              { class: 'err ext-update' },
              h('span', {}, `Version ${ext.update.version} asks for more: ${ext.update.more.length > 0 ? ext.update.more.join('; ') : 'new permissions'}.`),
              h('button', { class: 'btn sm', disabled: this.extBusy, on: { click: () => void this.extAction(api.invoke('ext:accept-update', { path: ext.path })) } }, 'Update'),
            )
          : null,
        ext.storeId ? h('div', { class: 'path' }, 'From the Chrome Web Store') : h('div', { class: 'path', title: ext.path }, ext.path),
      ),
      h(
        'div',
        { class: 'actions' },
        this.toggle('', ext.enabled, (enabled) => void this.extAction(api.invoke('ext:enable', { path: ext.path, enabled }))),
        h('button', { class: 'iconbtn', title: 'Remove', on: { click: () => void this.extAction(api.invoke('ext:remove', { path: ext.path })) } }, icon('x', 12)),
      ),
    );
  }

  private extensionConfirm(ext: ExtensionSummary): HTMLElement {
    return h(
      'div',
      { class: 'ext-confirm' },
      h('div', { class: 'title-row' }, h('span', { class: 'name' }, `Add “${ext.name}”?`), h('span', { class: 'meta' }, ext.version ? `v${ext.version}` : '')),
      h('div', { class: 'perms' }, this.permissionText(ext)),
      ext.error ? h('div', { class: 'err' }, icon('alert', 12), ext.error) : null,
      h(
        'div',
        { class: 'row-inline' },
        h(
          'button',
          {
            class: 'btn primary',
            disabled: this.extBusy,
            on: {
              click: () => {
                this.pendingExt = null;
                void this.extAction(api.invoke('ext:add', { path: ext.path }));
              },
            },
          },
          'Add extension',
        ),
        h(
          'button',
          {
            class: 'btn ghost',
            on: {
              click: () => {
                this.pendingExt = null;
                this.render();
              },
            },
          },
          'Cancel',
        ),
      ),
    );
  }

  /** What an extension can do, in words (shared/webstore.ts), with what its manifest names after it. */
  private permissionText(ext: ExtensionSummary): string {
    const parts: string[] = [];
    if (ext.can.length > 0) parts.push(ext.can.join('. '));
    if (ext.permissions) parts.push(`Uses: ${ext.permissions}`);
    return parts.length ? parts.join(' · ') : 'Asks for nothing that reaches your pages or your data.';
  }

  private async pickExtension(): Promise<void> {
    this.extBusy = true;
    this.render();
    try {
      const { summary } = await api.invoke('ext:pick');
      this.pendingExt = summary;
    } catch (err) {
      this.report(err);
    } finally {
      this.extBusy = false;
      this.render();
    }
  }

  private async extAction(action: Promise<unknown>): Promise<void> {
    this.extBusy = true;
    this.render();
    try {
      await action;
    } catch (err) {
      this.report(err);
    } finally {
      this.extBusy = false;
      try {
        this.extensions = await api.invoke('ext:list');
      } catch {
        /* keep the last list */
      }
      this.render();
    }
  }

  // ----- controls ----------------------------------------------------------------

  private sectionHead(title: string, sub: string): HTMLElement {
    return h('div', { class: 'section-head' }, headTitle(title), h('p', { class: 'sub' }, sub));
  }

  private row(label: string, control: HTMLElement): HTMLElement {
    return h('div', { class: 'setting-row' }, h('span', { class: 'label' }, label), control);
  }

  private segmented<T extends string>(options: ReadonlyArray<{ id: T; label: string; hint?: string }>, value: T, onChange: (id: T) => void, disabled = false): HTMLElement {
    const el = h('div', { class: `segmented${disabled ? ' disabled' : ''}` });
    for (const option of options) {
      el.appendChild(
        h(
          'button',
          { class: `seg${option.id === value ? ' on' : ''}`, title: option.hint ?? '', disabled, on: { click: () => option.id !== value && onChange(option.id) } },
          option.label,
        ),
      );
    }
    return el;
  }

  private toggle(label: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
    const btn = h(
      'button',
      { class: `toggle${value ? ' on' : ''}`, attrs: { role: 'switch', 'aria-checked': String(value) }, on: { click: () => onChange(!value) } },
      h('span', { class: 'knob' }),
    );
    return label ? h('label', { class: 'toggle-row' }, btn, h('span', {}, label)) : btn;
  }

  private stepper(value: number, min: number, max: number, step: number, onChange: (v: number) => void, unit = ''): HTMLElement {
    const input = h('input', { class: 'field num', value: String(value), spellcheck: false, attrs: { inputmode: 'decimal' } });
    const commit = (next: number) => {
      const clamped = Math.min(max, Math.max(min, next));
      if (Number.isFinite(clamped) && clamped !== value) onChange(clamped);
      else input.value = String(value);
    };
    input.addEventListener('change', () => commit(Number(input.value)));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') commit(Number(input.value));
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        commit(value + step);
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        commit(value - step);
      }
    });
    return h(
      'div',
      { class: 'stepper' },
      h('button', { class: 'step', title: 'Decrease', disabled: value <= min, on: { click: () => commit(value - step) } }, '−'),
      input,
      h('button', { class: 'step', title: 'Increase', disabled: value >= max, on: { click: () => commit(value + step) } }, '+'),
      unit ? h('span', { class: 'unit' }, unit) : null,
    );
  }

  private fontPicker(current: string, onChange: (family: string) => void): HTMLElement {
    const known = FONTS.find((f) => f.family === current);
    const options = h('div', { class: 'options fonts' });
    for (const font of FONTS) {
      const sample = h('span', { class: 'sample' }, 'Aa 0 {}');
      sample.style.fontFamily = font.family;
      options.appendChild(
        h('button', { class: `option font${font.family === current ? ' selected' : ''}`, on: { click: () => onChange(font.family) } }, sample, h('span', { class: 'name' }, font.name)),
      );
    }
    const custom = h('input', { class: 'field mono', value: known ? '' : current, placeholder: 'Custom family, e.g. "Berkeley Mono", monospace', spellcheck: false });
    custom.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && custom.value.trim()) onChange(custom.value.trim());
    });
    return h('div', { class: 'stack' }, options, custom);
  }

  private readonly report = (err: unknown): void => {
    const message = err instanceof Error ? err.message : String(err);
    this.deps.onError(message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  };
}

/** What has the keyboard inside `root`, said so that the same control can be found again once it is drawn anew. */
interface FocusKey {
  tag: string;
  cls: string;
  label: string;
  words: string;
}
const classKey = (el: Element): string => [...el.classList].filter((one) => one !== 'on').sort().join(' ');
function focusKey(root: HTMLElement): FocusKey | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !root.contains(el) || el === root) return null;
  // A field's own words change with what it holds (a select's options): its class and name tell it apart.
  const words = el.matches('button') ? (el.textContent ?? '').trim().slice(0, 120) : '';
  return { tag: el.tagName, cls: classKey(el), label: el.getAttribute('aria-label') ?? '', words };
}
/** The control drawn anew for `key`, given the keyboard back where exactly one matches it. */
function refocus(root: HTMLElement, key: FocusKey): void {
  if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body && root.contains(document.activeElement)) return;
  const found = [...root.getElementsByTagName(key.tag)].filter(
    (el): el is HTMLElement => el instanceof HTMLElement && classKey(el) === key.cls && (el.getAttribute('aria-label') ?? '') === key.label && (key.words === '' || (el.textContent ?? '').trim().slice(0, 120) === key.words),
  );
  if (found.length === 1) found[0]!.focus({ preventScroll: true });
}
