// What Settings' find field searches: every group heading and every row of every page, with the words a person may
// type for it. Plain data, so that a test can hold it against the pages as drawn (e2e/settings-proposals.spec.ts): a
// heading or a row added to a page without a line here fails there.

export interface SettingsEntry {
  /** The page, as the nav names it. */
  section: string;
  /** The group's heading. A heading that carries a name (a space's, the version) is matched by its start. */
  heading: string;
  /** The row's label; none for the group itself. */
  label?: string;
  /** Other words a person may look for it by. */
  words?: string;
}

const E = (section: string, heading: string, label?: string, words?: string): SettingsEntry => ({ section, heading, ...(label !== undefined ? { label } : {}), ...(words !== undefined ? { words } : {}) });

export const SETTINGS_INDEX: readonly SettingsEntry[] = [
  E('General', 'Default browser', undefined, 'links other apps'),
  E('General', 'Default browser', 'Default', 'make default browser macOS'),
  E('General', 'Default browser', 'Links open in', 'little window tab external links other apps'),
  E('General', 'Tabs', undefined, 'archive'),
  E('General', 'Tabs', 'On start', 'restore startup fresh launch'),
  E('General', 'Tabs', 'Archive after', 'archive old tabs close inactive'),
  E('General', 'Tabs', 'Picture in picture', 'video pip float'),
  E('General', 'Files'),
  E('General', 'Files', 'Downloads', 'download folder location save'),
  E('General', 'Files', 'Ask where to save', 'download dialog'),
  E('General', 'Files', 'Boards', 'board notes folder whiteboard'),
  E('General', 'Import from another browser', undefined, 'chrome arc brave edge vivaldi bookmarks history extensions import'),
  E('Appearance', 'Theme', undefined, 'dark light mode system sunny midnight appearance'),
  E('Appearance', 'Colours', undefined, 'colour color space palette main'),
  E('Appearance', 'Accent', undefined, 'accent colour color highlight'),
  E('Appearance', 'Window', undefined, 'glass blur transparency'),
  E('Appearance', 'Window', 'Shows through', 'glass blur transparency translucent'),
  E('Appearance', 'Window', 'UI scale', 'zoom size bigger smaller'),
  E('Agents', 'T3 Code', undefined, 'host t3'),
  E('Agents', 'T3 Code', 'Through T3 Code', 'connect link forget try again t3'),
  E('Agents', 'T3 Code', 'What Mozel may do', 'scopes grants permissions'),
  E('Agents', 'T3 Code', 'Their settings', 'open t3 code models providers'),
  E('Agents', 'T3 Code', 'Pair', 'pairing'),
  E('Agents', 'T3 Code', 'Or paste a code', 'pairing code link'),
  E('Agents', 'T3 Code', 'Pairing code', 'pairing'),
  E('Agents', 'T3 Code', 'Pairing code or link', 'pairing'),
  E('Agents', 'T3 Code', 'Password', 'pairing'),
  E('Agents', 'Orca', undefined, 'host orca'),
  E('Agents', 'Orca', 'Through Orca', 'connect link forget try again'),
  E('Agents', 'Orca', 'What Mozel may do', 'scopes grants permissions'),
  E('Agents', 'Orca', 'Their settings', 'open orca models providers'),
  E('Agents', 'Orca', 'Pair', 'pairing'),
  E('Agents', 'Orca', 'Or paste a code', 'pairing code link'),
  E('Agents', 'Orca', 'Pairing code', 'pairing'),
  E('Agents', 'Orca', 'Pairing code or link', 'pairing access link'),
  E('Agents', 'Orca', 'Password', 'pairing'),
  E('Agents', 'Mozel’s own AI', undefined, 'model ai provider'),
  E('Agents', 'Mozel’s own AI', 'Default', 'model provider effort host'),
  E('Agents', 'Mozel’s own AI', 'Quick chats', 'model'),
  E('Agents', 'Mozel’s own AI', 'Page questions', 'model ask about page'),
  E('Agents', 'Mozel’s own AI', 'Dashboard widgets', 'model'),
  E('Agents', 'Mozel’s own AI', 'Boards', 'model board ai'),
  E('Agents', 'Mozel’s own AI', 'Helpers', 'light model summaries score task names suggestions off'),
  E('Agents', 'Mozel’s own AI', 'One-shot asks', 'model terminal wiki'),
  E('Agents', 'Conversations'),
  E('Agents', 'Conversations', 'To send', 'send key enter return'),
  E('Agents', 'Conversations', 'While they work', 'sleep awake mac'),
  E('Agents', 'Conversations', 'Dictation', 'voice microphone speech whisper'),
  E('Agents', 'Mozel’s tools for agents', undefined, 'mcp bridge browser tools door'),
  E('Agents', 'Mozel’s tools for agents', 'The door', 'door port open closed'),
  E('Agents', 'Mozel’s tools for agents', 'Mozel’s tools', 'mcp bridge browser tools'),
  E('Agents', 'Keys for other services', undefined, 'bitbucket gitcafe linear jira token api key'),
  E('Notifications', 'When Mozel tells you', undefined, 'notifications alerts'),
  E('Notifications', 'When Mozel tells you', 'When an agent', 'finishes asks fails notify'),
  E('Notifications', 'When Mozel tells you', 'Sound', 'sound notification'),
  E('Notifications', 'When Mozel tells you', 'Reply strip', 'reply answer strip'),
  E('Terminal', 'Font and colours', undefined, 'terminal'),
  E('Terminal', 'Font and colours', 'Font', 'monospace typeface'),
  E('Terminal', 'Font and colours', 'Size', 'font size'),
  E('Terminal', 'Font and colours', 'Colours', 'palette theme muted mono'),
  E('Terminal', 'Font and colours', 'Start in', 'home folder project directory'),
  E('Terminal', 'Font and colours', 'Keep sessions', 'tmux persist restart'),
  E('Privacy', 'Trackers and ads', undefined, 'blocker ads trackers'),
  E('Privacy', 'Trackers and ads', 'Block trackers', 'blocker ads'),
  E('Privacy', 'Trackers and ads', 'Allowed sites', 'blocker exceptions'),
  E('Privacy', 'Search', undefined, 'google suggestions search engine'),
  E('Privacy', 'Clear browsing data', undefined, 'cookies cache storage clear delete'),
  E('Privacy', 'Site permissions', undefined, 'camera microphone location notifications permissions'),
  E('Passwords', 'Saved passwords', undefined, 'passwords logins keychain'),
  E('Passwords', 'Add a password', undefined, 'import csv generate'),
  E('Passwords', 'Cards', undefined, 'credit card payment'),
  E('Passwords', 'Add a card', undefined, 'credit card payment'),
  E('Passwords', 'Never saved', undefined, 'never sites'),
  E('Extensions', 'Installed extensions', undefined, 'chrome web store add-ons'),
  E('Extensions', 'Installed extensions', 'Other browsers', 'bring extensions chrome arc'),
  E('Extensions', 'Installed extensions', 'Daily updates', 'update extensions google'),
  E('Shortcuts', 'Commands', undefined, 'keys keyboard shortcuts'),
  E('Shortcuts', 'From anywhere', undefined, 'summon global keys new task window in front'),
  E('Shortcuts', 'Scripts', undefined, 'script keys'),
  E('Shortcuts', 'Keys that stay as they are', undefined, 'fixed keys pointer'),
  E('About', 'Mozel ', undefined, 'version electron chromium licences'),
  E('About', 'Setup', undefined, 'setup welcome onboarding first start'),
  E('About', 'Updates', undefined, 'update upgrade'),
  E('About', 'Updates', 'Automatic', 'check for updates automatically'),
  E('About', 'Updates', 'Status', 'check now restart to update'),
  E('About', 'Back up and restore', undefined, 'backup export import restore'),
];

/** Whether a heading as drawn is the entry's (exactly, or by its start for one that carries a name). */
export function headingIs(drawn: string, heading: string): boolean {
  return drawn === heading || (heading.length > 0 && drawn.startsWith(heading) && (heading.endsWith(' ') || drawn.startsWith(`${heading} `)));
}

/** The entry of a heading or a row as a page draws it, or null when the index lacks it. */
export function entryFor(section: string, heading: string, label?: string): SettingsEntry | null {
  return SETTINGS_INDEX.find((one) => one.section === section && headingIs(heading, one.heading) && one.label === label) ?? null;
}

/** What a person reads for an entry: its row, or its group. */
export function entryTitle(entry: SettingsEntry): string {
  return entry.label ?? entry.heading.trim();
}

/**
 * The entries every word of `query` is found in (its row, its group, its page, its other words), rows named by the
 * words first, then groups, then the rest; each keeps the index's order within its rank.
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
