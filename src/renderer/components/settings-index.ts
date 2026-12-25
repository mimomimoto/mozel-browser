// What Settings' find field searches: every group heading and row of every page, with extra search words
// (tests/settings-index.test.ts holds the words to their rows). A new heading or row needs a line here.

interface SettingsEntry {
  section: string;
  /** The group's heading. A heading that carries a name (a space's, the version) matches by prefix. */
  heading: string;
  /** The row's label; none for the group itself. */
  label?: string;
  /** Other words to find it by. */
  words?: string;
}

const E = (section: string, heading: string, label?: string, words?: string): SettingsEntry => ({ section, heading, ...(label !== undefined ? { label } : {}), ...(words !== undefined ? { words } : {}) });

const SETTINGS_INDEX: readonly SettingsEntry[] = [
  E('General', 'Default browser', undefined, 'links other apps'),
  E('General', 'Default browser', 'Default', 'make default browser macOS'),
  E('General', 'Default browser', 'Links open in', 'little window tab external links other apps'),
  E('General', 'Tabs', undefined, 'archive'),
  E('General', 'Tabs', 'On start', 'restore startup fresh launch session reopen'),
  E('General', 'Tabs', 'Archive after', 'archive old tabs close inactive auto'),
  E('General', 'Tabs', 'Picture in picture', 'video pip floating mini player'),
  E('General', 'Files'),
  E('General', 'Files', 'Downloads', 'download folder location save'),
  E('General', 'Files', 'Ask where to save', 'download dialog'),
  E('General', 'Files', 'Boards', 'board notes folder whiteboard'),
  E('General', 'Import from another browser', undefined, 'chrome arc brave edge vivaldi bookmarks history extensions import'),
  E('Appearance', 'Appearance', 'Theme', 'dark light mode night system appearance'),
  E('Appearance', 'Appearance', 'Colour', 'colour color palette theme accent background space'),
  E('Appearance', 'Appearance', 'Shows through', 'glass blur transparency translucent opacity vibrancy window'),
  E('Appearance', 'Appearance', 'UI scale', 'zoom size bigger smaller text interface'),
  E('Agents', 'Agents', 'T3 Code', 'host t3 connect link pair forget code'),
  E('Agents', 'Agents', 'Orca', 'host orca connect link pair forget code bots'),
  E('Agents', 'Agents', 'Small jobs', 'model ai provider claude codex page questions boards summaries'),
  E('Agents', 'Agents', 'Summaries', 'light model summaries score timeline automatic tokens'),
  E('Agents', 'Agents', 'Send with', 'send key enter return command newline'),
  E('Agents', 'Agents', 'Agents use Mozel', 'mcp bridge browser tools door port claude code codex'),
  E('Notifications', 'When Mozel tells you', undefined, 'notifications alerts'),
  E('Notifications', 'When Mozel tells you', 'When an agent', 'finishes asks fails notify'),
  E('Notifications', 'When Mozel tells you', 'Sound', 'sound notifications mute silent'),
  E('Notifications', 'When Mozel tells you', 'Reply strip', 'reply answer strip'),
  E('Terminal', 'Font and colours', undefined, 'terminal'),
  E('Terminal', 'Font and colours', 'Font', 'monospace typeface'),
  E('Terminal', 'Font and colours', 'Size', 'font size'),
  E('Terminal', 'Font and colours', 'Colours', 'palette theme muted mono'),
  E('Terminal', 'Font and colours', 'Start in', 'home folder project working directory shell'),
  E('Terminal', 'Font and colours', 'Keep sessions', 'tmux persist restart shell'),
  E('Privacy', 'Trackers and ads', undefined, 'blocker ads trackers'),
  E('Privacy', 'Trackers and ads', 'Block trackers', 'adblock blocker ads tracking'),
  E('Privacy', 'Trackers and ads', 'Allowed sites', 'blocker exceptions'),
  E('Privacy', 'Search', undefined, 'google suggestions search engine duckduckgo bing'),
  E('Privacy', 'Clear browsing data', undefined, 'cookies cache storage clear delete history sign out'),
  E('Privacy', 'Site permissions', undefined, 'camera microphone location notifications permissions popups pop-ups'),
  E('Passwords', 'Saved passwords', undefined, 'passwords logins keychain autofill fill'),
  E('Passwords', 'Add a password', undefined, 'import csv generator generate'),
  E('Passwords', 'Cards', undefined, 'credit card payment autofill touch id'),
  E('Passwords', 'Add a card', undefined, 'credit card payment'),
  E('Passwords', 'Never saved', undefined, 'never sites'),
  E('Extensions', 'Installed extensions', undefined, 'chrome web store add-ons addons plugins'),
  E('Extensions', 'Installed extensions', 'Other browsers', 'bring extensions chrome arc'),
  E('Extensions', 'Installed extensions', 'Daily updates', 'update extensions google'),
  E('Shortcuts', 'Commands', undefined, 'keys keyboard shortcuts hotkeys key bindings reset'),
  E('Shortcuts', 'From anywhere', undefined, 'summon global keys hotkeys shortcuts new task window in front'),
  E('Shortcuts', 'Scripts', undefined, 'script keys'),
  E('Shortcuts', 'Keys that stay as they are', undefined, 'fixed keys pointer'),
  E('About', 'Mozel ', undefined, 'version electron chromium licences license open source'),
  E('About', 'Setup', undefined, 'setup welcome onboarding first start'),
  E('About', 'Updates', undefined, 'update upgrade'),
  E('About', 'Updates', 'Automatic', 'check for updates automatically'),
  E('About', 'Updates', 'Status', 'check now for updates restart to update'),
  E('About', 'Back up and restore', undefined, 'backup export import restore'),
];

/** Whether a drawn heading is the entry's (exactly, or by prefix for one that carries a name). */
export function headingIs(drawn: string, heading: string): boolean {
  return drawn === heading || (heading.length > 0 && drawn.startsWith(heading) && (heading.endsWith(' ') || drawn.startsWith(`${heading} `)));
}

export function entryTitle(entry: SettingsEntry): string {
  return entry.label ?? entry.heading.trim();
}

/**
 * Entries that contain every word of `query` (in row, group, page or extra words). Rows whose label matches come first,
 * then groups, then the rest; index order is kept within each rank.
 */
export function findSettings(query: string, index: readonly SettingsEntry[] = SETTINGS_INDEX): SettingsEntry[] {
  const words = query.toLowerCase().replace(/[’']/g, '').split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const plain = (text: string): string => text.toLowerCase().replace(/[’']/g, '');
  const ranked: Array<{ entry: SettingsEntry; rank: number; at: number }> = [];
  index.forEach((entry, at) => {
    const title = plain(entryTitle(entry));
    const all = `${title} ${plain(entry.heading)} ${plain(entry.section)} ${plain(entry.words ?? '')}`;
    if (!words.every((word) => all.includes(word))) return;
    const rank = words.every((word) => title.includes(word)) ? (title.startsWith(words[0]!) ? 0 : 1) : words.every((word) => plain(entry.heading).includes(word)) ? 2 : 3;
    ranked.push({ entry, rank, at });
  });
  return ranked.sort((a, b) => a.rank - b.rank || a.at - b.at).map((one) => one.entry);
}
