// SettingsPanel: the Settings page inside the main window (Mozel › Settings..., ⌘,), in ten sections. A removed
// setting behaves as its default did; a project's scripts and variables are set on its own ⚙ page. Values round-trip
// through main (settings:get/set), which owns the file, applies the theme through nativeTheme, and broadcasts
// `settings:changed` so terminals update live.
//
// This module is the page itself: the find field over the nav, the page drawn for the chosen section, and focus and
// scroll kept across a redraw. Each section is a pane of its own (components/settings-<section>.ts), built from the
// shared rows of components/settings-rows.ts.

import type { Space, UpdateStatus, ExtensionSummary, Settings, DoorView } from '../../shared/ipc.ts';
import { api, errorWords } from '../lib/api.ts';
import { clear, h, icon, type IconName } from '../lib/dom.ts';
import { COMMANDS, GROUP_TITLES } from '../../shared/commands.ts';
import type { AgentHostCard } from '../../shared/agent-hosts.ts';
import { paletteHasFocus, refocusPalette } from './colour-palette.ts';
import { entryTitle, findSettings, headingIs } from './settings-index.ts';
import { hideCardNumbers } from './cards-part.ts';
import { AboutPane } from './settings-about.ts';
import { AgentsPane } from './settings-agents.ts';
import { AppearancePane } from './settings-appearance.ts';
import { ExtensionsPane } from './settings-extensions.ts';
import { GeneralPane } from './settings-general.ts';
import { NotificationsPane } from './settings-notifications.ts';
import { PasswordsPane } from './settings-passwords.ts';
import { PrivacyPane } from './settings-privacy.ts';
import { ShortcutsPane } from './settings-shortcuts.ts';
import { TerminalPane } from './settings-terminal.ts';
import { focusKey, refocus } from './settings-focus.ts';

interface SettingsPanelDeps {
  onError: (message: string) => void;
  /** Opens an address as a front tab, with Settings out of the way. */
  openUrl: (url: string) => void;
  /** The open space: Appearance shows its colour. */
  openSpace: () => Pick<Space, 'colour'> | null;
  /** Shows the first-run sheet again (About). */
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
    | 'agentTools'
    | 'mozelAi'
    | 'lightModel'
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
/** Of the updates record, the page sends only the automatic switch (main keeps the rest). */
type PagePatch = Omit<SettingsPatch, 'updates'> & { updates?: { auto: boolean } };

/** The ten sections, in nav order. */
const SECTIONS = ['General', 'Appearance', 'Agents', 'Notifications', 'Terminal', 'Privacy', 'Passwords', 'Extensions', 'Shortcuts', 'About'] as const;

type Section = (typeof SECTIONS)[number];

/** A find result: a row or group of a page, or a command whose keys are set in Shortcuts. */
interface FindHit {
  section: Section;
  heading: string;
  label?: string;
  /** A command's id: Shortcuts opens filtered to it. */
  command?: string;
  title: string;
  path: string;
}

/** Each page's icon and a one-line summary of what is set there, shown in the nav and at the page's top. */
const SECTION_LOOK: Record<Section, { icon: IconName; says: string }> = {
  General: { icon: 'settings', says: 'The default browser, links from other apps, tabs, files and importing.' },
  Appearance: { icon: 'palette', says: 'One colour for the whole of Mozel, by day and by night.' },
  Agents: { icon: 'bot', says: 'Where your agents run, and what Mozel asks one for itself.' },
  Notifications: { icon: 'bell', says: 'When Mozel tells you that an agent is done, asks or failed, and how.' },
  Terminal: { icon: 'terminal', says: 'One font, size and set of colours for every terminal.' },
  Privacy: { icon: 'shield', says: 'Trackers, search, browsing data and what sites may use.' },
  Passwords: { icon: 'key', says: 'Passwords and cards, kept encrypted on this Mac.' },
  Extensions: { icon: 'puzzle', says: 'Add, update, turn off and remove extensions.' },
  Shortcuts: { icon: 'command', says: 'The key of every command, and keys that work from any app.' },
  About: { icon: 'info', says: 'The version, updates, and a backup of everything.' },
};

export class SettingsPanel {
  readonly body: HTMLElement;
  private readonly nav: HTMLElement;
  readonly deps: SettingsPanelDeps;
  settings: Settings | null = null;
  section: Section = 'General';
  /** The page the last render drew: redrawn (a save, a host's news), it keeps its scroll position and focus. */
  private renderedSection: Section | null = null;
  /** A development build has one more command (the chrome's own DevTools). */
  dev = false;

  /** The nav and the page, used to restore focus when a page is redrawn. */
  private readonly grid: HTMLElement;
  /** The find field above the nav, and its results (shown in place of the page while it has text). */
  private readonly find: HTMLInputElement;
  private query = '';
  private hits: FindHit[] = [];
  private hitAt = 0;

  /** The sections' panes: each draws its groups and keeps what it asked main for. */
  readonly generalPane: GeneralPane;
  /** The number of the last save, and how many wait for their answer. */
  private lastSave = 0;
  private saving = 0;
  /** Something changed elsewhere while a field had the keyboard: the page is drawn anew once it is left. */
  private stale = false;
  /** What a field held when the keyboard came to it, or when it was last taken: with other words it is being written in. */
  private readonly held = new WeakMap<EventTarget, string>();
  /** A button of the page is held down: the page is drawn anew after its click, which would meet a button that is gone. */
  private pressed: number | null = null;
  private drawAfterPress = false;
  private readonly appearancePane: AppearancePane;
  private readonly agentsPane: AgentsPane;
  private readonly notificationsPane: NotificationsPane;
  private readonly terminalPane: TerminalPane;
  private readonly privacyPane: PrivacyPane;
  private readonly passwordsPane: PasswordsPane;
  private readonly extensionsPane: ExtensionsPane;
  private readonly shortcutsPane: ShortcutsPane;
  readonly aboutPane: AboutPane;

  constructor(root: HTMLElement, deps: SettingsPanelDeps) {
    this.deps = deps;
    this.generalPane = new GeneralPane(this);
    this.appearancePane = new AppearancePane(this);
    this.agentsPane = new AgentsPane(this);
    this.notificationsPane = new NotificationsPane(this);
    this.terminalPane = new TerminalPane(this);
    this.privacyPane = new PrivacyPane(this);
    this.passwordsPane = new PasswordsPane(this);
    this.extensionsPane = new ExtensionsPane(this);
    this.shortcutsPane = new ShortcutsPane(this);
    this.aboutPane = new AboutPane(this);
    this.nav = h('nav', { class: 'settings-nav' });
    this.body = h('div', { class: 'settings-body' });
    this.body.addEventListener('focusin', ({ target }) => {
      if (target instanceof HTMLInputElement && !this.held.has(target)) this.held.set(target, target.value);
    });
    this.body.addEventListener('change', ({ target }) => {
      if (target instanceof HTMLInputElement) this.held.set(target, target.value);
    });
    this.body.addEventListener('focusout', () => setTimeout(() => this.stale && !this.typing() && !this.shortcutsPane.waits && this.render()));
    this.body.addEventListener('pointerdown', (event) => this.press(event));
    for (const over of ['pointerup', 'pointercancel']) window.addEventListener(over, () => this.release(), true);
    // macOS asks about the default browser in a window of its own: its answer is read when this one is in front again.
    api.on('window:focus', ({ focused }) => {
      if (focused && this.section === 'General' && this.aboutPane.about !== null && this.body.offsetParent !== null) void this.aboutPane.loadAbout();
    });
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

  /** Focuses the find field with its text selected (Find... while Settings is in front). */
  focusFind(): void {
    this.find.focus();
    this.find.select();
  }

  /** Matches: rows and groups of every page, then commands whose keys are set in Shortcuts. */
  private findHits(query: string): FindHit[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const rows: FindHit[] = findSettings(query)
      .filter((entry) => (SECTIONS as readonly string[]).includes(entry.section))
      .map((entry) => ({ section: entry.section as Section, heading: entry.heading, ...(entry.label !== undefined ? { label: entry.label } : {}), title: entryTitle(entry), path: entry.heading === entry.section ? entry.section : `${entry.section} › ${entry.heading.trim()}` }));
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
    // Results stand where the page stood, scrolled to the top.
    this.renderedSection = null;
    if (this.settings) this.render();
  }

  /** ↑ ↓ choose a result, Return goes there, Escape clears the text (and only then closes Settings). */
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

  /** Marks the active result on its row and names it to a screen reader, without redrawing the list. */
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

  /** The results in place of the page: each row's name over its location. */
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
              // A press keeps focus in the field until the page is there.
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
   * Goes to a result's page at its row: scrolled into view at once (no motion), marked, and focus on its first control
   * (on the heading for a group). A command opens Shortcuts filtered to it.
   */
  private goTo(hit: FindHit): void {
    this.shortcutsPane.endRecording();
    this.find.value = '';
    this.query = '';
    this.hits = [];
    this.find.setAttribute('aria-expanded', 'false');
    this.find.removeAttribute('aria-activedescendant');
    this.section = hit.section;
    if (hit.command) this.shortcutsPane.keyFilter = hit.title;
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
      // (A page of one group has no heading over it: its rows stand under the page's own name.)
      if (at !== -1 || hit.heading === hit.section) {
        target = parts[Math.max(0, at)] ?? this.body;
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

  /** The page Settings shows when next opened (the desk opens it at the agents' setup; the menu bar at its item's page). */
  showSection(section: Section): void {
    this.shortcutsPane.endRecording();
    this.section = section;
    if (this.settings) this.render();
  }

  /**
   * Scrolls the shown page's heading into view at once (a menu item is a key's equivalent: no motion). Without a heading,
   * to the page's top, not where another page was left.
   */
  reveal(heading: string | null, frames = 5): void {
    const head = heading === null ? this.body : [...this.body.querySelectorAll<HTMLElement>('.section-head h3')].find((h2) => h2.textContent === heading)?.closest('.section-head');
    // The page's own scroller only: `scrollIntoView` would also move every clipping ancestor, the stage among them.
    const scroller = this.body.closest<HTMLElement>('.panel');
    if (!head || !scroller) return;
    // The store shows the page on its next frame, and the page's own answers can come first: a hidden page has nothing to
    // scroll, so wait for that frame (this callback runs after the store's).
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
      this.extensionsPane.extensions = extensions;
      this.dev = info.dev;
      this.privacyPane.permissions = null; // re-read decisions each time the panel opens
      this.privacyPane.blocker = null;
      this.passwordsPane.passwords = null;
      // Look for browsers again (one may have been installed since) and close their lists.
      this.generalPane.importBrowsers = null;
      this.generalPane.bring = null;
      this.render();
      // What macOS says of the default browser may have changed since it was read.
      if (this.aboutPane.about !== null) void this.aboutPane.loadAbout();
    } catch (err) {
      this.report(err);
    }
  }

  /** Settings changed elsewhere (a menu, the palette, another window): an open page shows them. Its own saves change nothing here. */
  sync(settings: Settings): void {
    // A save under way brings everything main knows with its answer.
    if (!this.settings || this.saving > 0 || JSON.stringify(settings) === JSON.stringify(this.settings)) return;
    this.settings = settings;
    // A field being typed in keeps its text, a key waited for its place; what changed is drawn once it is left.
    if (this.typing() || this.shortcutsPane.waits) this.stale = true;
    else this.render();
  }

  /** Whether a field or a list of the page has the keyboard. */
  private typing(): boolean {
    return document.activeElement instanceof HTMLElement && this.body.contains(document.activeElement) && document.activeElement.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="color"]), textarea, select');
  }

  /**
   * News of main's (a host, an extension, an answer): drawn at once, but never under a field being written in, whose words
   * the page would lose or save half written.
   */
  drawNews(): void {
    const el = document.activeElement;
    if (el instanceof HTMLInputElement && this.body.contains(el) && this.typing() && el.value !== (this.held.get(el) ?? el.value)) this.stale = true;
    else this.render();
  }

  /**
   * A button is held down: until it is let go, nothing is drawn. A field left by the press saves what was typed, and the
   * page drawn for that would take the button from under the pointer.
   */
  private press(event: PointerEvent): void {
    if (event.button !== 0 || event.ctrlKey || !(event.target instanceof Element) || !event.target.closest('button, label')) return;
    if (this.pressed !== null) window.clearTimeout(this.pressed);
    // Never for longer than a press lasts: the letting go may be told to someone else (a menu of the system's).
    this.pressed = window.setTimeout(() => this.release(), 2000);
  }

  private release(): void {
    if (this.pressed === null) return;
    window.clearTimeout(this.pressed);
    this.pressed = null;
    // After its click, which comes right after this.
    if (this.drawAfterPress) setTimeout(() => this.drawAfterPress && this.render());
  }

  setHosts(cards: AgentHostCard[]): void {
    this.agentsPane.setHosts(cards);
  }

  /** The door was opened or closed. */
  setDoor(door: DoorView): void {
    this.agentsPane.setDoor(door);
  }

  private shownColour: string | null = null;
  /** The open space or its colour changed: Appearance shows which colour is in force, so an open page updates. */
  spaceChanged(): void {
    const colour = this.deps.openSpace()?.colour ?? null;
    if (colour === this.shownColour) return;
    this.shownColour = colour;
    if (!this.settings || this.section !== 'Appearance') return;
    if (this.typing()) {
      this.stale = true;
      return;
    }
    // A colour picked here comes back as the space's new state: focus stays on the palette.
    const hadFocus = paletteHasFocus();
    this.render();
    refocusPalette(this.body, hadFocus);
  }

  /** Main broadcasts the extension list whenever it changes (add, remove, enable). */
  setExtensions(extensions: ExtensionSummary[]): void {
    this.extensionsPane.setExtensions(extensions);
  }

  async save(patch: PagePatch): Promise<void> {
    // What is pressed next starts from this choice, also before main has answered; only the last answer is drawn.
    if (this.settings) this.settings = { ...this.settings, ...patch };
    const mine = ++this.lastSave;
    this.saving += 1;
    try {
      const saved = await api.invoke('settings:set', patch);
      if (mine !== this.lastSave) return;
      this.settings = saved;
      this.render();
    } catch (err) {
      this.report(err);
      // Refused: the page shows what stands.
      const settings = await api.invoke('settings:get').catch(() => null);
      if (settings === null || mine !== this.lastSave) return;
      this.settings = settings;
      this.render();
    } finally {
      this.saving -= 1;
    }
  }

  render(): void {
    const settings = this.settings;
    if (!settings) return;
    this.drawAfterPress = this.pressed !== null;
    if (this.drawAfterPress) return;
    this.stale = false;
    // A redraw of the same page keeps its scroll position and focus. Emptying and refilling it would lose both: scroll
    // anchoring would move it on every save, and focus would fall to the document.
    const scroller = this.body.closest<HTMLElement>('.panel');
    const again = this.renderedSection === this.section;
    const top = scroller?.scrollTop ?? 0;
    const focused = again ? focusKey(this.grid) : null;
    // A part kept across draws (the extensions' list while it loads) keeps the very element that had focus.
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
                this.shortcutsPane.endRecording();
                // Whole: a command found with the find field leaves its name in the page's own filter.
                this.shortcutsPane.keyFilter = '';
                this.section = section;
                // A page chosen in the nav replaces the results.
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
    if (this.section !== 'Passwords') hideCardNumbers();
    if (this.query.trim() !== '') {
      this.drawFind();
      return;
    }
    // The page's icon, name and summary.
    const look = SECTION_LOOK[this.section];
    this.body.append(h('header', { class: 'stp-head' }, h('span', { class: 'stp-icon' }, icon(look.icon, 20)), h('div', { class: 'stp-words' }, h('h2', { class: 'stp-title' }, this.section), h('p', { class: 'stp-says' }, look.says))));
    switch (this.section) {
      case 'General':
        this.body.append(this.generalPane.general(settings), this.generalPane.tabsSection(settings), this.generalPane.downloadsSection(settings), this.generalPane.favoritesSection());
        if (this.aboutPane.about === null) void this.aboutPane.loadAbout();
        break;
      case 'Appearance':
        this.body.append(this.appearancePane.appearance(settings));
        break;
      case 'Agents':
        this.body.append(this.agentsPane.agentsSection());
        break;
      case 'Notifications':
        this.body.append(this.notificationsPane.notificationsSection(settings));
        break;
      case 'Terminal':
        this.body.append(this.terminalPane.codeSection(settings));
        break;
      case 'Privacy':
        this.body.append(this.privacyPane.privacySection());
        if (this.privacyPane.permissions === null) void this.privacyPane.loadPermissions();
        if (this.privacyPane.blocker === null) void this.privacyPane.loadBlocker();
        break;
      case 'Passwords':
        this.body.append(this.passwordsPane.passwordsSection(), this.passwordsPane.cardsSection());
        if (this.passwordsPane.passwords === null) void this.passwordsPane.loadPasswords();
        break;
      case 'Extensions':
        this.body.append(this.extensionsPane.extensionsSection());
        break;
      case 'Shortcuts':
        this.body.append(this.shortcutsPane.shortcutsSection());
        break;
      case 'About':
        this.body.append(this.aboutPane.aboutSection(settings), this.aboutPane.dataSection());
        if (this.aboutPane.about === null) void this.aboutPane.loadAbout();
        break;
    }
  }

  /** Main reports an updater change (checking, downloading, ready, error). */
  onUpdateStatus(status: UpdateStatus): void {
    this.aboutPane.onUpdateStatus(status);
  }

  /** Main reports the store changed (saved from a page, removed here): re-read when shown. */
  refreshPasswords(): void {
    this.passwordsPane.refreshPasswords();
  }

  /** The panel is closed or covered: stop recording a key, hide a card's number. */
  leave(): void {
    this.shortcutsPane.leave();
    hideCardNumbers();
  }

  readonly report = (err: unknown): void => {
    const message = errorWords(err);
    this.deps.onError(message);
  };
}
