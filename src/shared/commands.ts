// Commands that carry a key, in one table. The menu bar is built from it (src/main/menu.ts),
// the Shortcuts page of Settings lists it and changes it, and nothing else in the window names
// a key. Keys are Electron accelerators; the user's own choices are kept in
// the settings as a list of keys per command and go before the defaults.
//
// Pure: no Electron, no DOM.

import type { Platform } from './keys.ts';

export type CommandGroup = 'tabs' | 'go' | 'view' | 'panes' | 'tools' | 'sessions' | 'spaces' | 'window';

export const GROUP_TITLES: Record<CommandGroup, string> = {
  tabs: 'Tabs',
  go: 'Pages',
  view: 'View',
  panes: 'Panes',
  tools: 'Terminal and Board',
  sessions: 'Sessions',
  spaces: 'Spaces',
  window: 'Window',
};

export interface Command {
  readonly id: string;
  /** As the menu bar names it. */
  readonly label: string;
  readonly group: CommandGroup;
  /** The keys it comes with; the first is the one the menu shows. */
  readonly keys: readonly string[];
  /** The keys it comes with on Windows and Linux, where they are not the same. */
  readonly otherKeys?: readonly string[];
  /** Only in a development build. */
  readonly dev?: boolean;
  /** Acts on a web page only (Back, Forward, the favorite). */
  readonly page?: boolean;
}

export const COMMANDS: readonly Command[] = [
  { id: 'new-tab', label: 'New Tab', group: 'tabs', keys: ['CommandOrControl+T'] },
  { id: 'close-tab', label: 'Close Tab', group: 'tabs', keys: ['CommandOrControl+W'] },
  { id: 'reopen-closed', label: 'Reopen Closed Tab', group: 'tabs', keys: ['Shift+CommandOrControl+T'] },
  { id: 'next-tab', label: 'Next Tab', group: 'tabs', keys: ['Control+Tab', 'Shift+CommandOrControl+]'] },
  { id: 'previous-tab', label: 'Previous Tab', group: 'tabs', keys: ['Control+Shift+Tab', 'Shift+CommandOrControl+['] },
  // ⌥⌘F: ⌘D is New Split's; ⌥⌘D, ⌃⌘D and ⌃⌘F are macOS's own keys.
  { id: 'favorite', label: 'Add / Remove Favorite', group: 'tabs', keys: ['Alt+CommandOrControl+F'], page: true },
  { id: 'bookmark-page', label: 'Bookmark This Page', group: 'tabs', keys: ['Shift+CommandOrControl+D'] },
  { id: 'mute', label: 'Mute / Unmute Tab', group: 'tabs', keys: ['CommandOrControl+M'] },
  { id: 'picture-in-picture', label: 'Picture in Picture', group: 'tabs', keys: ['Alt+CommandOrControl+P'] },

  { id: 'open-location', label: 'Open Location', group: 'go', keys: ['CommandOrControl+L'] },
  { id: 'back', label: 'Back', group: 'go', keys: ['CommandOrControl+['], page: true },
  { id: 'forward', label: 'Forward', group: 'go', keys: ['CommandOrControl+]'], page: true },
  { id: 'reload', label: 'Reload', group: 'go', keys: ['CommandOrControl+R'] },
  { id: 'force-reload', label: 'Force Reload', group: 'go', keys: ['Shift+CommandOrControl+R'] },
  { id: 'find', label: 'Find…', group: 'go', keys: ['CommandOrControl+F'] },
  { id: 'history', label: 'Show All History', group: 'go', keys: ['CommandOrControl+Y'] },
  { id: 'bookmarks', label: 'Show All Bookmarks', group: 'go', keys: ['Shift+CommandOrControl+B'] },
  // Chrome's key (Ctrl+Shift+Delete elsewhere): it opens Settings › Privacy, where nothing is cleared without a press.
  { id: 'clear-browsing-data', label: 'Clear Browsing Data…', group: 'go', keys: ['Shift+CommandOrControl+Backspace'], otherKeys: ['Control+Shift+Delete'] },

  // Folding puts the whole sidebar away, the rail too; the left edge brings it out. ⌃⌘S is the key
  // Finder, Notes and Mail use for their sidebars; ⌘S folds it too, as in Arc.
  { id: 'toggle-sidebar', label: 'Fold or Unfold Sidebar', group: 'view', keys: ['Shift+CommandOrControl+S', 'CommandOrControl+S', 'Control+Command+S'], otherKeys: ['Shift+CommandOrControl+S', 'CommandOrControl+S', 'Control+Shift+Alt+S'] },
  // The right sidebar, where the projects are: ⌘K; the right edge brings it out too.
  { id: 'toggle-projects', label: 'Fold or Unfold Projects', group: 'view', keys: ['CommandOrControl+K'] },
  // A focus on one project: no key of its own; the user may give it one in Settings.
  { id: 'lens-project', label: 'Focus on a Project…', group: 'view', keys: [] },
  { id: 'lens-all', label: 'Show Everything', group: 'view', keys: [] },
  // A page as an article: in the View menu and the palette. No key of
  // its own (Safari's ⇧⌘R is Force Reload here); the user may give it one in Settings.
  { id: 'reader-view', label: 'Reader View', group: 'view', keys: [] },
  // A page's own conversation in a panel beside it: in the View menu and the palette; no key of its own
  // (the user may give it one in Settings).
  { id: 'page-chat', label: 'Ask About This Page', group: 'view', keys: [] },
  { id: 'zoom-in', label: 'Zoom In', group: 'view', keys: ['CommandOrControl+=', 'CommandOrControl+Plus'] },
  { id: 'zoom-out', label: 'Zoom Out', group: 'view', keys: ['CommandOrControl+-'] },
  { id: 'zoom-reset', label: 'Actual Size', group: 'view', keys: ['CommandOrControl+0'] },
  { id: 'go-to-question', label: 'Go to the Question', group: 'view', keys: ['F6'] },

  // ⌘D: the pane in front split, an empty pane on its right, and the palette for it. In an editor ⌘D stays the text's
  // (the next occurrence).
  { id: 'split-right', label: 'New Split', group: 'panes', keys: ['CommandOrControl+D'] },
  { id: 'layout-single', label: 'Single', group: 'panes', keys: ['Shift+CommandOrControl+\\'] },
  { id: 'layout-columns', label: 'Two Columns', group: 'panes', keys: ['CommandOrControl+\\'] },
  { id: 'layout-rows', label: 'Two Rows', group: 'panes', keys: ['Alt+CommandOrControl+\\'] },
  { id: 'layout-triple', label: 'Three Panes', group: 'panes', keys: ['Alt+CommandOrControl+3'] },
  { id: 'layout-grid', label: '2×2 Grid', group: 'panes', keys: ['Alt+CommandOrControl+4'] },
  { id: 'tidy-panes', label: 'Tidy Panes', group: 'panes', keys: ['Alt+CommandOrControl+0'] },
  { id: 'arrange-next', label: 'Next Arrangement', group: 'panes', keys: ['Alt+CommandOrControl+9'] },
  { id: 'focus-pane', label: 'Focus Pane', group: 'panes', keys: ['Shift+CommandOrControl+Return'] },
  { id: 'next-pane', label: 'Next Pane', group: 'panes', keys: ['Alt+CommandOrControl+]'] },
  { id: 'previous-pane', label: 'Previous Pane', group: 'panes', keys: ['Alt+CommandOrControl+['] },
  { id: 'next-split', label: 'Next Split', group: 'panes', keys: ['Control+Command+]'], otherKeys: ['Control+Shift+Alt+]'] },
  { id: 'previous-split', label: 'Previous Split', group: 'panes', keys: ['Control+Command+['], otherKeys: ['Control+Shift+Alt+['] },

  { id: 'new-terminal', label: 'New Terminal', group: 'tools', keys: ['Control+`'] },
  { id: 'new-terminal-beside', label: 'New Terminal Beside', group: 'tools', keys: ['Control+Shift+`'] },
  // No key: ⌘K folds and unfolds the projects; the menu and the palette clear.
  { id: 'clear-terminal', label: 'Clear Terminal', group: 'tools', keys: [] },
  { id: 'new-board', label: 'New Board', group: 'tools', keys: ['Control+Command+N'], otherKeys: ['Control+Shift+Alt+N'] },
  { id: 'print', label: 'Print…', group: 'tools', keys: ['CommandOrControl+P'] },
  // In a terminal: a command asked for in words (shared/term-command.ts). No key of its own until the user gives it one.
  { id: 'ask-command', label: 'Ask for a Command…', group: 'tools', keys: [] },
  // More terminals inside the one terminal tab, shown one at a time under a strip of their names. No keys of their own:
  // the user gives them one in Settings › Shortcuts, nothing in the window names one. The ids speak of panes (a key
  // given to them keeps working); their words are a shell's.
  { id: 'terminal-new-shell', label: 'New Shell in Tab', group: 'tools', keys: [] },
  { id: 'terminal-next-pane', label: 'Show Next Shell', group: 'tools', keys: [] },
  { id: 'terminal-previous-pane', label: 'Show Previous Shell', group: 'tools', keys: [] },
  { id: 'terminal-split-right', label: 'Split Terminal Right', group: 'tools', keys: [] },
  { id: 'terminal-split-down', label: 'Split Terminal Down', group: 'tools', keys: [] },
  { id: 'terminal-close-pane', label: 'Close Shell', group: 'tools', keys: [] },

  { id: 'agents', label: 'Sessions', group: 'sessions', keys: ['Shift+CommandOrControl+A'] },
  { id: 'wall', label: 'Wall of Live Sessions', group: 'sessions', keys: ['Control+Command+A'], otherKeys: ['Control+Shift+Alt+A'] },
  { id: 'score', label: 'Open or Fold the Score', group: 'sessions', keys: [] },
  { id: 'tasks', label: 'New Task', group: 'sessions', keys: ['Control+Command+T'], otherKeys: ['Control+Shift+Alt+T'] },
  { id: 'task-review', label: 'Review the Task', group: 'sessions', keys: ['Control+Command+R'], otherKeys: ['Control+Shift+Alt+R'] },
  { id: 'reply-next', label: 'Reply to Waiting AI', group: 'sessions', keys: ['CommandOrControl+J'] },
  { id: 'reply-read', label: 'Read the Whole Answer', group: 'sessions', keys: ['Shift+CommandOrControl+J'] },
  // The conversation in front: its waiting request answered, its turns walked, its model's menu.
  { id: 'agent-allow', label: 'Allow the Request', group: 'sessions', keys: ['Alt+CommandOrControl+Return'] },
  { id: 'agent-deny', label: 'Deny the Request', group: 'sessions', keys: ['Alt+CommandOrControl+Backspace'] },
  { id: 'agent-turn-back', label: 'Turn Before', group: 'sessions', keys: ['Alt+CommandOrControl+Up'] },
  { id: 'agent-turn-on', label: 'Turn After', group: 'sessions', keys: ['Alt+CommandOrControl+Down'] },
  { id: 'agent-model', label: 'Choose the Model…', group: 'sessions', keys: ['Shift+CommandOrControl+M'] },
  // Speaking into the conversation in front (shared/voice.ts). It comes with no key: one is given in Settings › Shortcuts.
  { id: 'dictate', label: 'Dictate', group: 'sessions', keys: [] },

  { id: 'new-space', label: 'New Space', group: 'spaces', keys: ['Alt+CommandOrControl+N'] },
  // A new space, and the palette open for its first tab. No key (⌘D is New Split's).
  { id: 'new-space-tab', label: 'New Space with a Tab', group: 'spaces', keys: [] },
  // ⇧⌘N is New Private Window's (Chrome's and Safari's key): the private space has ⌥⇧⌘N on the Mac; elsewhere that key
  // is New Board's, and it has none.
  { id: 'new-private-space', label: 'New Private Space', group: 'spaces', keys: ['Alt+Shift+CommandOrControl+N'], otherKeys: [] },
  { id: 'next-space', label: 'Next Space', group: 'spaces', keys: ['Alt+CommandOrControl+Right'] },
  { id: 'previous-space', label: 'Previous Space', group: 'spaces', keys: ['Alt+CommandOrControl+Left'] },

  // Windows: each shows one space. A new one shows a new space with ⌘T's palette open; a private
  // one, a private space that is erased when the window closes. ⌘W stays Close Tab.
  { id: 'new-window', label: 'New Window', group: 'window', keys: ['CommandOrControl+N'] },
  { id: 'new-private-window', label: 'New Private Window', group: 'window', keys: ['Shift+CommandOrControl+N'] },
  { id: 'close-window', label: 'Close Window', group: 'window', keys: ['Shift+CommandOrControl+W'] },
  { id: 'settings', label: 'Settings…', group: 'window', keys: ['CommandOrControl+,'] },
  { id: 'minimize', label: 'Minimize', group: 'window', keys: [] },
  { id: 'check-updates', label: 'Check for Updates…', group: 'window', keys: [] },
  // Safari's key for its downloads (Chrome's ⇧⌘J is Read the Whole Answer here).
  { id: 'downloads', label: 'Downloads', group: 'window', keys: ['Alt+CommandOrControl+L'] },
  { id: 'manage-extensions', label: 'Manage Extensions…', group: 'window', keys: [] },
  { id: 'page-devtools', label: 'Toggle Page DevTools', group: 'window', keys: ['Alt+CommandOrControl+I'] },
  { id: 'chrome-devtools', label: 'Toggle Chrome DevTools', group: 'window', keys: ['Alt+Shift+CommandOrControl+I'], dev: true },
];

const BY_ID = new Map(COMMANDS.map((command) => [command.id, command]));

export function commandById(id: string): Command | undefined {
  return BY_ID.get(id);
}

/** At most this many keys for one command. */
export const MAX_KEYS = 4;

// ----- one key combination ------------------------------------------------------------

export interface Chord {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** ⌘ on macOS; the Windows or Super key elsewhere. */
  meta: boolean;
  /** 'A', '7', '[', 'F6', 'Return', 'Up', 'Plus', … (Electron's names). */
  key: string;
}

const NAMED_KEYS = ['Plus', 'Space', 'Tab', 'Backspace', 'Delete', 'Insert', 'Return', 'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown', 'Escape'] as const;
const KEY_ALIASES: Record<string, string> = { enter: 'Return', esc: 'Escape' };
const PUNCTUATION = "-=[]\\;',./`";

function keyName(text: string): string | null {
  if (text.length === 1) {
    const upper = text.toUpperCase();
    if (/^[A-Z0-9]$/.test(upper)) return upper;
    return PUNCTUATION.includes(text) ? text : null;
  }
  const lower = text.toLowerCase();
  const fn = /^f([1-9]|1[0-9]|2[0-4])$/.exec(lower);
  if (fn) return `F${fn[1]}`;
  return NAMED_KEYS.find((name) => name.toLowerCase() === lower) ?? KEY_ALIASES[lower] ?? null;
}

/** Reads an Electron accelerator as it acts on `platform`; null when it is not one this app takes. */
export function parseAccelerator(text: string, platform: Platform): Chord | null {
  const parts = text.split('+');
  const last = parts.pop();
  if (last === undefined || last === '') return null;
  const key = keyName(last);
  if (!key) return null;
  const chord: Chord = { ctrl: false, alt: false, shift: false, meta: false, key };
  for (const part of parts) {
    switch (part.toLowerCase()) {
      case 'commandorcontrol':
      case 'cmdorctrl':
        if (platform === 'darwin') chord.meta = true;
        else chord.ctrl = true;
        break;
      case 'command':
      case 'cmd':
      case 'super':
      case 'meta':
        chord.meta = true;
        break;
      case 'control':
      case 'ctrl':
        chord.ctrl = true;
        break;
      case 'alt':
      case 'option':
        chord.alt = true;
        break;
      case 'shift':
        chord.shift = true;
        break;
      default:
        return null;
    }
  }
  return chord;
}

/** Two accelerators are the same key when this is the same. */
export function chordId(chord: Chord): string {
  return `${chord.ctrl ? 'c' : ''}${chord.alt ? 'a' : ''}${chord.shift ? 's' : ''}${chord.meta ? 'm' : ''}+${chord.key}`;
}

/** The accelerator a recorded chord is kept as: every modifier by its own name. */
export function acceleratorOf(chord: Chord, platform: Platform): string {
  const parts: string[] = [];
  if (chord.ctrl) parts.push('Control');
  if (chord.alt) parts.push('Alt');
  if (chord.shift) parts.push('Shift');
  if (chord.meta) parts.push(platform === 'darwin' ? 'Command' : 'Super');
  return [...parts, chord.key].join('+');
}

const MAC_KEYS: Record<string, string> = { Return: '↩', Tab: '⇥', Backspace: '⌫', Delete: '⌦', Up: '↑', Down: '↓', Left: '←', Right: '→', Home: '↖', End: '↘', PageUp: '⇞', PageDown: '⇟', Escape: '⎋', Plus: '+' };
const OTHER_KEYS: Record<string, string> = { Return: 'Enter', Up: '↑', Down: '↓', Left: '←', Right: '→', Plus: '+', Delete: 'Del', Escape: 'Esc' };

/** A chord as people read it: ⇧⌘T on macOS, Ctrl+Shift+T elsewhere. */
export function chordLabel(chord: Chord, platform: Platform): string {
  if (platform === 'darwin') {
    return `${chord.ctrl ? '⌃' : ''}${chord.alt ? '⌥' : ''}${chord.shift ? '⇧' : ''}${chord.meta ? '⌘' : ''}${MAC_KEYS[chord.key] ?? chord.key}`;
  }
  const parts: string[] = [];
  if (chord.ctrl) parts.push('Ctrl');
  if (chord.alt) parts.push('Alt');
  if (chord.shift) parts.push('Shift');
  if (chord.meta) parts.push('Win');
  return [...parts, OTHER_KEYS[chord.key] ?? chord.key].join('+');
}

/** An accelerator as people read it; the text itself when it cannot be read. */
export function keyLabel(accelerator: string, platform: Platform): string {
  const chord = parseAccelerator(accelerator, platform);
  return chord ? chordLabel(chord, platform) : accelerator;
}

// ----- from a key press ---------------------------------------------------------------

export interface KeyPress {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

const CODE_KEYS: Record<string, string> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  Enter: 'Return',
  NumpadEnter: 'Return',
  Tab: 'Tab',
  Space: 'Space',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Escape: 'Escape',
};
const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Fn', 'AltGraph', 'OS', 'Hyper', 'Super']);

function keyOfCode(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1]!;
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1]!;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return CODE_KEYS[code] ?? null;
}

/**
 * The chord of a key press, or null while only modifiers are down (or the key has no name
 * here). The key is the one at that place of a US keyboard, except where the keyboard types
 * another character there without ⇧ or ⌥ (JIS, AZERTY, Dvorak): the menu bar answers to the
 * character, so that is the one kept.
 */
export function chordOfPress(press: KeyPress): Chord | null {
  if (MODIFIER_KEYS.has(press.key)) return null;
  let key = keyOfCode(press.code);
  if (!press.altKey && !press.shiftKey && press.key.length === 1) {
    const typed = press.key === '+' ? 'Plus' : press.key === ' ' ? 'Space' : keyName(press.key);
    if (typed) key = typed;
  }
  if (!key) return null;
  return { ctrl: press.ctrlKey, alt: press.altKey, shift: press.shiftKey, meta: press.metaKey, key };
}

// ----- what a shortcut may be ---------------------------------------------------------

/** Keys that belong to the system's own menu items or to rows that cannot be changed. */
function reservedKeys(platform: Platform): Array<[string, string]> {
  const mod = platform === 'darwin' ? 'Command' : 'Control';
  const rows: Array<[string, string]> = [
    [`${mod}+Q`, 'Quit Mozel'],
    [`${mod}+Z`, 'Undo'],
    [`Shift+${mod}+Z`, 'Redo'],
    [`${mod}+X`, 'Cut'],
    [`${mod}+C`, 'Copy'],
    [`${mod}+V`, 'Paste'],
    [`${mod}+A`, 'Select All'],
    [`${mod}+9`, 'Last Tab'],
  ];
  if (platform === 'darwin') {
    rows.push(['Command+H', 'Hide Mozel'], ['Alt+Command+H', 'Hide Others'], ['Alt+Shift+Command+V', 'Paste and Match Style'], ['Control+Command+F', 'Full Screen']);
    for (let n = 1; n <= 8; n++) rows.push([`Command+${n}`, `Tab ${n}`]);
  } else {
    rows.push(['F11', 'Full Screen'], ['Alt+F4', 'Close Window']);
  }
  return rows;
}

/** What already answers to this chord and will not give it up, or null. */
export function reservedFor(chord: Chord, platform: Platform): string | null {
  const id = chordId(chord);
  for (const [accelerator, what] of reservedKeys(platform)) {
    const reserved = parseAccelerator(accelerator, platform);
    if (reserved && chordId(reserved) === id) return what;
  }
  return null;
}

/** Why this chord cannot be a shortcut (a sentence for the Settings page), or null when it can. */
export function refusal(chord: Chord, platform: Platform): string | null {
  const label = chordLabel(chord, platform);
  if (chord.key === 'Escape') return 'Esc stays the way out';
  if (chord.meta && platform !== 'darwin') return 'The Windows key belongs to the system';
  const functionKey = /^F\d+$/.test(chord.key);
  if (!functionKey && !chord.ctrl && !chord.meta) return platform === 'darwin' ? `${label} would get in the way of typing: add ⌘ or ⌃` : `${label} would get in the way of typing: add Ctrl`;
  const reserved = reservedFor(chord, platform);
  if (reserved) return `${label} stays with ${reserved}`;
  return null;
}

// ----- the keys in force --------------------------------------------------------------

/** What the user chose: the whole list of keys of a command, for each command that differs from how it came. */
export type Overrides = Record<string, string[]>;

export function defaultKeys(command: Command, platform: Platform): readonly string[] {
  return platform !== 'darwin' && command.otherKeys ? command.otherKeys : command.keys;
}

function sameKeys(a: readonly string[], b: readonly string[], platform: Platform): boolean {
  const ids = (list: readonly string[]): string => list.map((accelerator) => chordId(parseAccelerator(accelerator, platform)!)).join(' ');
  return a.length === b.length && ids(a) === ids(b);
}

/**
 * Reads overrides from anywhere (the settings file, a message from the page) and keeps what
 * holds: known commands, keys that can be shortcuts, each key once in a command, at most
 * MAX_KEYS of them. A command whose keys are the ones it came with is not an override.
 */
export function sanitizeOverrides(raw: unknown, platform: Platform): Overrides {
  const out: Overrides = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  for (const command of COMMANDS) {
    if (!Object.prototype.hasOwnProperty.call(raw, command.id)) continue;
    const list = (raw as Record<string, unknown>)[command.id];
    if (!Array.isArray(list)) continue;
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const entry of list) {
      if (typeof entry !== 'string' || entry.length > 60 || keys.length >= MAX_KEYS) continue;
      const chord = parseAccelerator(entry, platform);
      if (!chord || refusal(chord, platform) || seen.has(chordId(chord))) continue;
      seen.add(chordId(chord));
      keys.push(entry);
    }
    if (!sameKeys(keys, defaultKeys(command, platform), platform)) out[command.id] = keys;
  }
  return out;
}

/**
 * The keys of every command, in the table's order. A key answers to one command only: what the
 * user chose goes first (between two choices, the earlier command), and a key a command came
 * with gives way to it. So taking ⌘D for another command leaves "Add / Remove Favorite"
 * without a key until that choice is undone.
 */
export function resolveKeymap(overrides: Overrides, platform: Platform): Map<string, string[]> {
  const taken = new Set<string>();
  const out = new Map<string, string[]>();
  const take = (accelerators: readonly string[]): string[] => {
    const keys: string[] = [];
    for (const accelerator of accelerators) {
      const chord = parseAccelerator(accelerator, platform);
      if (!chord || refusal(chord, platform) || taken.has(chordId(chord))) continue;
      taken.add(chordId(chord));
      keys.push(accelerator);
    }
    return keys;
  };
  for (const command of COMMANDS) {
    const chosen = overrides[command.id];
    if (chosen) out.set(command.id, take(chosen.slice(0, MAX_KEYS)));
  }
  for (const command of COMMANDS) {
    if (!out.has(command.id)) out.set(command.id, take(defaultKeys(command, platform)));
  }
  return new Map(COMMANDS.map((command) => [command.id, out.get(command.id) ?? []]));
}

/** The command that answers to `chord` in `keymap`, or undefined. */
export function holderOf(chord: Chord, keymap: ReadonlyMap<string, readonly string[]>, platform: Platform): Command | undefined {
  const id = chordId(chord);
  for (const command of COMMANDS) {
    for (const accelerator of keymap.get(command.id) ?? []) {
      const held = parseAccelerator(accelerator, platform);
      if (held && chordId(held) === id) return command;
    }
  }
  return undefined;
}

/**
 * The overrides after `commandId` takes `chord` (as key number `index` of its list, or as one
 * more when `index` is past the end). Whoever chose that key before loses it.
 */
export function withKey(overrides: Overrides, commandId: string, index: number, chord: Chord, platform: Platform): Overrides {
  const keymap = resolveKeymap(overrides, platform);
  const id = chordId(chord);
  const next: Overrides = { ...overrides };
  for (const command of COMMANDS) {
    const chosen = overrides[command.id];
    if (!chosen || command.id === commandId) continue;
    const kept = chosen.filter((accelerator) => {
      const held = parseAccelerator(accelerator, platform);
      return !held || chordId(held) !== id;
    });
    if (kept.length !== chosen.length) next[command.id] = kept;
  }
  const own = (keymap.get(commandId) ?? []).filter((accelerator) => {
    const held = parseAccelerator(accelerator, platform);
    return !held || chordId(held) !== id;
  });
  const accelerator = acceleratorOf(chord, platform);
  if (index < own.length) own[index] = accelerator;
  else own.push(accelerator);
  next[commandId] = own.slice(0, MAX_KEYS);
  return sanitizeOverrides(next, platform);
}

/** The overrides after `commandId` gives up key number `index`. */
export function withoutKey(overrides: Overrides, commandId: string, index: number, platform: Platform): Overrides {
  const own = [...(resolveKeymap(overrides, platform).get(commandId) ?? [])];
  own.splice(index, 1);
  return sanitizeOverrides({ ...overrides, [commandId]: own }, platform);
}

/** The overrides after `commandId` goes back to the keys it came with. */
export function withDefaults(overrides: Overrides, commandId: string): Overrides {
  const next = { ...overrides };
  delete next[commandId];
  return next;
}
