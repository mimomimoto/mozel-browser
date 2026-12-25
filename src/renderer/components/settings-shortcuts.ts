// Settings › Shortcuts: the key of every menu bar command (recorded in place, a key another command holds offered to
// be taken), keys that work from any app, a script's own key, and the keys that stay as they are.

import { destroyQuestion } from '../../shared/ask.ts';
import { api } from '../lib/api.ts';
import { confirmed } from '../lib/ask.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { IS_MAC, PLATFORM, keys } from '../lib/platform.ts';
import { COMMANDS, GROUP_TITLES, MAX_KEYS, acceleratorOf, chordLabel, chordOfPress, holderOf, keyLabel, parseAccelerator, refusal, resolveKeymap, withDefaults, withKey, withoutKey, type Chord, type CommandGroup, type Overrides } from '../../shared/commands.ts';
import { SCRIPT_NAME } from '../../shared/tasks.ts';
import { headTitle, sectionHead } from './settings-rows.ts';
import type { SettingsPanel } from './settings.ts';

/** A pointer action with a key held: ⌥-drag on macOS, Alt-drag elsewhere. */
function held(key: '⌥' | '⇧' | '⌘', what: string): string {
  return `${IS_MAC ? key : { '⌥': 'Alt', '⇧': 'Shift', '⌘': 'Ctrl' }[key]}-${what}`;
}

/** Keys that are not menu bar commands (they act where focus is, or are pointer actions); they cannot be changed. */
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

/** What the pane reads and calls on the Settings page. */
type Host = Pick<SettingsPanel, 'body' | 'dev' | 'render' | 'report' | 'save' | 'settings'>;

export class ShortcutsPane {
  private readonly host: Host;
  /** Shortcuts: the filter text. */
  keyFilter = '';
  /** Shortcuts: the key being recorded (a command and its place in the list; 'summon' is the system-wide one). */
  private recording: { id: string; index: number } | null = null;
  /** Shortcuts: why the last press failed, shown under its row; with `take`, an offer to take the key from another command. */
  private keyIssue: { id: string; text: string; take?: { index: number; chord: Chord } } | null = null;
  private keyList: HTMLElement | null = null;
  private summonRow: HTMLElement | null = null;
  /** Scripts with their own key, and newly added names still waiting for one. */
  private scriptRow: HTMLElement | null = null;
  private pendingScripts: string[] = [];
  /** Set during a redraw: a chip that loses focus to its own redraw has not been left. */
  private redrawingKeys = false;

  constructor(host: Host) {
    this.host = host;
  }

  /** Whether a key is waited for: the page is not drawn anew then, or the wait would end with the button it stands on. */
  get waits(): boolean {
    return this.recording !== null;
  }

  /** The panel is closed or covered: stop recording a key. */
  leave(): void {
    this.endRecording();
  }

  private keymap(): Map<string, string[]> {
    return resolveKeymap(this.host.settings?.shortcuts ?? {}, PLATFORM);
  }

  private async saveKeys(overrides: Overrides, focus: string | null): Promise<void> {
    try {
      this.host.settings = await api.invoke('settings:set', { shortcuts: Object.entries(overrides).map(([id, list]) => ({ id, keys: list })) });
      this.renderKeys(focus);
    } catch (err) {
      this.host.report(err);
    }
  }

  private startRecording(id: string, index: number): void {
    this.recording = { id, index };
    this.keyIssue = null;
    void api.invoke('shortcuts:recording', { on: true }).catch(this.host.report);
    this.renderKeys(`[data-key="${id}:${index}"]`);
  }

  /** Stops recording a key; the menu bar responds again. */
  endRecording(): void {
    if (!this.recording) return;
    // A script added a moment ago that did not get its key is dropped.
    const waited = this.recording.id.startsWith('script:') ? this.recording.id.slice('script:'.length) : null;
    if (waited !== null) this.pendingScripts = this.pendingScripts.filter((name) => name !== waited);
    this.recording = null;
    void api.invoke('shortcuts:recording', { on: false }).catch(this.host.report);
  }

  /** A key was pressed while `id` waited for one. */
  private onRecordKey(event: KeyboardEvent, id: string, index: number): void {
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
    // Tab alone moves to the next control and stops recording.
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
        ? this.host.settings?.summonShortcut ? 1 : 0
        : id === 'float'
          ? this.host.settings?.floatShortcut ? 1 : 0
          : id === 'shot'
            ? this.host.settings?.windowShotShortcut ? 1 : 0
            : id.startsWith('script:')
            ? (this.host.settings?.scriptKeys ?? []).some((script) => `script:${script.name}` === id) ? 1 : 0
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
    // Global keys (the two system-wide ones, a script's) may not be a menu command's, nor another global key's.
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
              : { scriptKeys: [...(this.host.settings?.scriptKeys ?? []).filter((script) => script.name !== name), { name, key: accelerator }] };
      void this.host.save(patch).then(() => this.focusKey(here));
      return;
    }
    if (holder && holder.id !== id) {
      // Ask, do not take: the other command would be left without this key.
      this.endRecording();
      this.keyIssue = { id, text: `${label} is the key of “${holder.label}”`, take: { index, chord } };
      this.renderKeys('.sc-issue .take');
      return;
    }
    const summon = this.host.settings?.summonShortcut ? parseAccelerator(this.host.settings.summonShortcut, PLATFORM) : null;
    if (summon && chordLabel(summon, PLATFORM) === label) {
      this.keyIssue = { id, text: `${label} summons Mozel from anywhere. Choose another, or change that key first` };
      this.renderKeys(here);
      return;
    }
    const floatKey = this.host.settings?.floatShortcut ? parseAccelerator(this.host.settings.floatShortcut, PLATFORM) : null;
    if (floatKey && chordLabel(floatKey, PLATFORM) === label) {
      this.keyIssue = { id, text: `${label} starts a task from anywhere. Choose another, or change that key first` };
      this.renderKeys(here);
      return;
    }
    const shotKey = this.host.settings?.windowShotShortcut ? parseAccelerator(this.host.settings.windowShotShortcut, PLATFORM) : null;
    if (shotKey && chordLabel(shotKey, PLATFORM) === label) {
      this.keyIssue = { id, text: `${label} takes the window in front from anywhere. Choose another, or change that key first` };
      this.renderKeys(here);
      return;
    }
    const script = (this.host.settings?.scriptKeys ?? []).find((one) => this.sameKey(one.key, label));
    if (script) {
      this.keyIssue = { id, text: `${label} runs “${script.name}”. Choose another, or change that key first` };
      this.renderKeys(here);
      return;
    }
    this.endRecording();
    this.keyIssue = null;
    void this.saveKeys(withKey(this.host.settings?.shortcuts ?? {}, id, index, chord, PLATFORM), here);
  }

  private removeKey(id: string, index: number): void {
    if (id === 'summon') {
      void this.host.save({ summonShortcut: null }).then(() => this.focusKey('[data-key="summon:add"]'));
      return;
    }
    if (id === 'float') {
      void this.host.save({ floatShortcut: null }).then(() => this.focusKey('[data-key="float:add"]'));
      return;
    }
    if (id === 'shot') {
      void this.host.save({ windowShotShortcut: null }).then(() => this.focusKey('[data-key="shot:add"]'));
      return;
    }
    if (id.startsWith('script:')) {
      const name = id.slice('script:'.length);
      void this.host.save({ scriptKeys: (this.host.settings?.scriptKeys ?? []).filter((script) => script.name !== name) }).then(() => this.focusKey('.sc-script-name'));
      return;
    }
    const left = (this.keymap().get(id)?.length ?? 1) - 1;
    void this.saveKeys(withoutKey(this.host.settings?.shortcuts ?? {}, id, index, PLATFORM), left > 0 ? `[data-key="${id}:${Math.min(index, left - 1)}"]` : `[data-key="${id}:add"]`);
  }

  private focusKey(selector: string | null): void {
    if (selector) this.host.body.querySelector<HTMLElement>(selector)?.focus();
  }

  /** One command's keys as chips: a click (or ↩) records a new key, the cross removes it, the dashed slot adds one. */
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
              // Focus went elsewhere (a click, another window): stop recording.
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
    // The empty slot stands before the keys, so the keys keep their column at the right edge.
    if (list.length < max || waiting(list.length)) chips.appendChild(chip(list.length, null));
    list.forEach((accelerator, index) => chips.appendChild(chip(index, accelerator)));
    return chips;
  }

  /** Keys that are not menu commands': the two system-wide ones and the scripts', with what each does. */
  private ownKeys(): Array<{ id: string; key: string; does: string }> {
    const settings = this.host.settings;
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

  /** A script's name was typed in: its row waits for its key at once. */
  private addScriptKey(field: HTMLInputElement): void {
    const name = field.value.trim();
    if (!SCRIPT_NAME.test(name)) return;
    field.value = '';
    field.dispatchEvent(new Event('input'));
    if (!this.pendingScripts.includes(name) && !(this.host.settings?.scriptKeys ?? []).some((script) => script.name === name)) this.pendingScripts.push(name);
    this.startRecording(`script:${name}`, 0);
  }

  private renderKeys(focus: string | null): void {
    const list = this.keyList;
    const settings = this.host.settings;
    if (!list || !settings) return;
    this.redrawingKeys = true;
    try {
      clear(list);
      const keymap = this.keymap();
      const needle = this.keyFilter.trim().toLowerCase();
      const groups = new Map<CommandGroup, HTMLElement[]>();
      for (const command of COMMANDS) {
        if (command.dev && !this.host.dev) continue;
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
                  on: { click: () => void this.saveKeys(withDefaults(this.host.settings?.shortcuts ?? {}, command.id), `[data-command="${command.id}"] .sc-cap`) },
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
                          void this.saveKeys(withKey(this.host.settings?.shortcuts ?? {}, command.id, take.index, take.chord, PLATFORM), `[data-key="${command.id}:${take.index}"]`);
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
      // The summon key, drawn the same way (it is a system-wide key, not a menu command).
      if (this.summonRow) {
        clear(this.summonRow);
        const summonIssue = this.keyIssue?.id === 'summon' ? this.keyIssue : null;
        this.summonRow.append(
          h('div', { class: 'sc-row sc-summon', dataset: { command: 'summon' } }, h('span', { class: 'sc-name' }, 'Summon Mozel'), this.keyChips('summon', 'Summon Mozel', settings.summonShortcut ? [settings.summonShortcut] : [], 1)),
        );
        if (summonIssue) this.summonRow.append(h('div', { class: 'sc-issue', attrs: { role: 'status' } }, h('span', {}, summonIssue.text)));
        // Starts a task from anywhere: a small field over any app (main/float.ts), Mozel's window left where it is.
        const floatIssue = this.keyIssue?.id === 'float' ? this.keyIssue : null;
        this.summonRow.append(
          h('div', { class: 'sc-row sc-float', dataset: { command: 'float' } }, h('span', { class: 'sc-name' }, 'New Task from Anywhere'), this.keyChips('float', 'New Task from Anywhere', settings.floatShortcut ? [settings.floatShortcut] : [], 1)),
        );
        if (floatIssue) this.summonRow.append(h('div', { class: 'sc-issue', attrs: { role: 'status' } }, h('span', {}, floatIssue.text)));
        // Takes the front window and brings up the field with it.
        const shotIssue = this.keyIssue?.id === 'shot' ? this.keyIssue : null;
        this.summonRow.append(
          h('div', { class: 'sc-row sc-shot', dataset: { command: 'shot' } }, h('span', { class: 'sc-name' }, 'Window in Front to a Task'), this.keyChips('shot', 'Window in Front to a Task', settings.windowShotShortcut ? [settings.windowShotShortcut] : [], 1)),
        );
        if (shotIssue) this.summonRow.append(h('div', { class: 'sc-issue', attrs: { role: 'status' } }, h('span', {}, shotIssue.text)));
      }
      // Scripts with their own key, then added ones still waiting for theirs.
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
    // The message about the last press is shown where it applies, also at the foot of the page.
    this.host.body.querySelector('.sc-issue')?.scrollIntoView({ block: 'nearest' });
  }

  shortcutsSection(): HTMLElement {
    const settings = this.host.settings;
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
              if (yes) void this.saveKeys({}, null).then(() => this.host.render());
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
        sectionHead('From anywhere', 'Keys that work in any app: Mozel with its palette, a small field that starts a task, or the window in front handed to a task.'),
        this.summonRow,
      ),
      h(
        'section',
        {},
        sectionHead('Scripts', 'A key for a script, run beside the conversation in front in its project: your own script of that name first, then package.json’s.'),
        this.scriptRow,
        h('div', { class: 'sc-script-add' }, scriptName, addScript),
      ),
      h(
        'section',
        {},
        sectionHead('Keys that stay as they are', 'They act where the keyboard is, or they are done with the pointer.'),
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
}
