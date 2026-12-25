// Command palette results: pure ranking over open items, history, commands, and the typed
// text. The overlay renderer only displays what this function returns.

import type { Bookmark, Favorite, HistoryEntry, Item, PaletteAnswer, PaletteCommand, PaletteMode, PaletteResult } from '../shared/ipc.ts';
import { itemTitle } from '../shared/items.ts';
import { displayHost, resolveAddressInput, searchUrl } from '../shared/url.ts';
import { calculate } from '../shared/calc.ts';
import { countLeaves } from '../shared/layout.ts';
import { fromHome, SHOWN_IN_MOZEL, typedPath } from '../shared/local-pages.ts';
import { canChatAbout } from '../shared/page-chat.ts';
import type { TypedPlace } from './typed-file.ts';

// Text is searched with Google, the only search engine (shared/url.ts): there are no site search keywords.

export interface PaletteSources {
  items: Item[];
  activeItemId: string | null;
  favorites?: Favorite[];
  bookmarks?: Bookmark[];
  /** Splits of the active space (name + pane titles), switchable like tabs. */
  splits?: Array<{ id: string; name: string; titles: string[] }>;
  /** Recently closed web and board items, newest first. */
  closed?: Array<{ itemId: string; title: string; url: string }>;
  history: (query: string, limit: number) => HistoryEntry[];
  /** Hosts from history that start with the prefix (inline completion). */
  hosts?: (prefix: string) => string[];
  searchTemplate: string;
  suggestions?: boolean;
  /** How many saved credentials match the active tab's host. */
  credentials?: number;
  /** Matches of the text in conversations with agents: the tab, its title, the line. */
  said?: (query: string, limit: number) => Array<{ itemId: string; title: string; entry: string; line: string; settled?: string }>;
  /** The user's scripts for the project of the front conversation (the project's settings), and that project's name. */
  scripts?: { project: string; list: Array<{ id: string; name: string; command: string }> } | undefined;
  /** Matches T3 Code's own thread search returned for the text, fetched before the answer: the thread, its title, the line. */
  t3Said?: Array<{ threadId: string; title: string; snippet: string }>;
  /** When each item was last in front (state's own clock), for recent items; absent: list order. */
  lastActive?: (itemId: string) => number | undefined;
  /** Item ids of the space's quick chats (conversations in the Quick chats folder). */
  quickChats?: string[];
  /** The project a conversation stands in, by name: two of one name are told apart by it. */
  projectOf?: (itemId: string) => string | null;
  /** The file or folder of this Mac the text names, looked up before the answer (main/typed-file.ts); null for words. */
  place?: TypedPlace | null;
  /** The user's home folder: a path in it is shown from `~`. */
  home?: string;
}

/** The palette answer: ranked results plus the inline completion and whether to ask for suggestions. */
export function paletteAnswer(rawQuery: string, mode: PaletteMode, sources: PaletteSources): PaletteAnswer {
  const { results, suggestAt } = paletteList(rawQuery, mode, sources);
  const query = rawQuery.trim();
  let completion: string | null = null;
  if (query.length >= 2 && !/[\s/:]/.test(query)) {
    const needle = query.toLowerCase();
    const favoriteHost = (sources.favorites ?? [])
      .map((f) => {
        try {
          return new URL(f.url).host.replace(/^www\./, '');
        } catch {
          return '';
        }
      })
      .find((host) => host.startsWith(needle) && host !== needle);
    completion = favoriteHost ?? sources.hosts?.(needle)[0] ?? null;
  }
  const resolved = resolveAddressInput(query, sources.searchTemplate);
  const isSearch = query !== '' && resolved === searchUrl(query, sources.searchTemplate);
  // (A path says what is on this Mac: it goes to no search engine unless the user sends it there.)
  const suggestable = Boolean(sources.suggestions) && isSearch && calculate(query) === null && typedPath(query) === null;
  return { results, completion, suggestable, suggestAt };
}

/** The row of a file or folder the text names: its name, what Return does with it, and where it stands. */
function placeResult(place: TypedPlace, openLabel: string, home: string): PaletteResult {
  const at = place.path.replace(/\/+$/, '');
  const name = at.slice(at.lastIndexOf('/') + 1) || '/';
  const does =
    place.found === 'none' ? 'Nothing is there' : place.found === 'closed' ? 'Mozel is not allowed to read it' : place.found === 'folder' ? 'Open the folder' : SHOWN_IN_MOZEL.test(name) ? openLabel : 'Open in its own app';
  return {
    id: 'file',
    title: name,
    subtitle: `${does} · ${fromHome(at.slice(0, at.lastIndexOf('/')) || '/', home)}`,
    icon: place.found === 'folder' ? 'folder' : 'file',
    action: { kind: 'url', url: `file://${place.path.split('/').map(encodeURIComponent).join('/')}` },
  };
}

/** A favorite as a result: a page by its address; a split or folder by itself, since it has no address. */
function favoriteResult(favorite: Favorite): PaletteResult {
  if (favorite.split) {
    const panes = countLeaves(favorite.split.root);
    return { id: `f:${favorite.id}`, title: favorite.title || 'Split', subtitle: `Favorite · split of ${panes}`, icon: 'layout', action: { kind: 'favorite', favoriteId: favorite.id } };
  }
  if (favorite.folder) {
    const tabs = favorite.folder.members.length;
    return { id: `f:${favorite.id}`, title: favorite.title || 'Folder', subtitle: `Favorite · folder of ${tabs}`, icon: 'star', action: { kind: 'favorite', favoriteId: favorite.id } };
  }
  return { id: `f:${favorite.id}`, title: favorite.title || displayHost(favorite.url), subtitle: `Favorite · ${displayHost(favorite.url)}`, icon: 'star', action: { kind: 'url', url: favorite.url } };
}

function tabCommands(item: Item | null, favorites: Favorite[], credentials = 0): Array<{ command: PaletteCommand; title: string; subtitle: string; keywords: string }> {
  if (!item || item.kind !== 'web') return [];
  const favorite = item.url !== '' && favorites.some((f) => f.url === item.url);
  return [
    ...(credentials > 0 ? [{ command: 'tab-fill-password' as PaletteCommand, title: 'Fill Password', subtitle: `${credentials} saved for this site`, keywords: 'password login fill autofill credential sign in current' }] : []),
    { command: 'tab-save-password', title: 'Save Password from This Page', subtitle: 'Reads the login form you filled in', keywords: 'password save login credential keychain current' },
    { command: 'tab-popout', title: item.poppedOut ? 'Bring Tab Back to the Window' : 'Open Tab in Its Own Window', subtitle: 'Pop-out', keywords: 'window popout separate detach monitor current' },
    { command: 'tab-bookmark', title: 'Bookmark This Page', subtitle: 'Sidebar › Bookmarks', keywords: 'bookmark save page sidebar current' },
    { command: 'tab-close', title: 'Close Tab', subtitle: 'Current tab', keywords: 'tab close current' },
    { command: 'tab-pin', title: item.pinned ? 'Unpin Tab' : 'Pin Tab', subtitle: 'Current tab', keywords: 'tab pin unpin current' },
    { command: 'tab-mute', title: item.muted ? 'Unmute Tab' : 'Mute Tab', subtitle: 'Current tab', keywords: 'tab mute sound audio current' },
    { command: 'tab-favorite', title: favorite ? 'Remove from Favorites' : 'Add to Favorites', subtitle: 'Current tab', keywords: 'tab favorite bookmark star current' },
    { command: 'tab-duplicate', title: 'Duplicate Tab', subtitle: 'Current tab', keywords: 'tab duplicate copy current' },
    { command: 'tab-reload', title: 'Reload Tab', subtitle: 'Current tab', keywords: 'tab reload refresh current' },
    { command: 'tab-copy-url', title: 'Copy Address', subtitle: displayHost(item.url), keywords: 'tab copy url address link current' },
    { command: 'tab-copy-markdown', title: 'Copy as Markdown Link', subtitle: '[title](url) · for notes', keywords: 'tab copy markdown link note obsidian current' },
    { command: 'tab-open-external', title: 'Open in Default Browser', subtitle: displayHost(item.url), keywords: 'tab open external default browser safari chrome current' },
    { command: 'tab-reader', title: 'Reader View', subtitle: 'Current tab', keywords: 'tab reader reading mode article current' },
    ...(canChatAbout(item.url) ? [{ command: 'tab-chat' as PaletteCommand, title: 'Ask About This Page', subtitle: 'Current tab · an agent beside the page', keywords: 'ask question chat agent ai page summary explain beside panel current' }] : []),
    { command: 'tab-mark', title: 'Point at Parts of the Page', subtitle: 'Current tab · for a conversation, each press marks one', keywords: 'tab mark point pick element parts annotate select inspect agent conversation current' },
    { command: 'tab-pip', title: 'Picture in Picture', subtitle: 'Current tab', keywords: 'tab pip picture video float current' },
    { command: 'tab-pdf', title: 'Save as PDF…', subtitle: 'Current tab', keywords: 'tab save pdf print export page current' },
    { command: 'tab-capture', title: 'Capture Page…', subtitle: 'PNG of the visible page', keywords: 'tab screenshot capture png image page current' },
  ];
}

const COMMANDS: Array<{ command: PaletteCommand; title: string; subtitle: string; keywords: string }> = [
  { command: 'new-terminal', title: 'New Terminal', subtitle: 'A shell in a tab', keywords: 'shell zsh console' },
  { command: 'new-quick-chat', title: 'New Quick Chat', subtitle: 'A conversation for no project, among the Quick chats', keywords: 'chat conversation ask ai quick no project' },
  { command: 'new-project', title: 'New Project…', subtitle: 'A folder made a project of T3 Code or Orca', keywords: 'project folder repository repo add create new t3 orca' },
  { command: 'new-board', title: 'New Board', subtitle: 'Notes, shapes and arrows on a canvas, kept in your boards folder', keywords: 'board canvas diagram draw whiteboard figma chart flow sticky memo graph note' },
  { command: 'new-agent-claude', title: 'New Claude Code session', subtitle: 'Agent', keywords: 'ai agent claude' },
  { command: 'agents', title: 'Agents', subtitle: 'A drawer beside the page', keywords: 'sessions tmux' },
  { command: 'wall', title: 'Wall of Live Sessions', subtitle: 'Every session at once, as tiles', keywords: 'sessions agents overview tiles grid all terminals wall' },
  { command: 'score', title: 'Open or Fold the Score', subtitle: 'The conversations of the project in front, as lines through time', keywords: 'score timeline project conversations agents turns history lines fold open' },
  { command: 'tasks', title: 'New Task', subtitle: 'An agent in a worktree and on a branch of its own, as a tab', keywords: 'task agent worktree branch ade parallel claude codex project session start' },
  { command: 'task-review', title: 'Review the Task', subtitle: 'What the task in front changed, and what to do with it', keywords: 'task review diff changes commit merge push pull request branch worktree ade' },
  { command: 'settle', title: 'Archive the Conversation', subtitle: 'Done with: it leaves the tabs and is kept under Archived', keywords: 'settle done finish archive shelf conversation agent task tidy put aside' },
  { command: 'reply', title: 'Reply to the AI That Waits for You', subtitle: 'A strip under the page', keywords: 'agent answer waiting session respond claude codex ai' },
  { command: 'reply-read', title: 'Read the Whole Answer', subtitle: 'The strip opens into a sheet', keywords: 'agent answer full text whole read expand sheet claude codex ai reply' },
  { command: 'history', title: 'History', subtitle: 'The pages you visited', keywords: 'visited pages' },
  { command: 'bookmarks', title: 'Bookmarks', subtitle: 'Folders, saved pages and splits', keywords: 'saved pages folders library favorites' },
  { command: 'settings', title: 'Settings', subtitle: 'Preferences', keywords: 'preferences options theme agents' },
  { command: 'toggle-sidebar', title: 'Fold or Unfold Sidebar', subtitle: 'Folded, it is away; the left edge shows it', keywords: 'hide show sidebar collapse fold full width immersive' },
  { command: 'toggle-focus-mode', title: 'Focus Mode', subtitle: 'The bar with the address goes; the top edge of the window brings it back', keywords: 'focus mode hide toolbar address bar top distraction free immersive zen' },
  { command: 'toggle-projects', title: 'Fold or Unfold Projects', subtitle: 'The right sidebar, where the projects are; folded, the right edge shows it', keywords: 'hide show projects right sidebar agents conversations collapse fold' },
  { command: 'split-right', title: 'New Split', subtitle: 'An empty pane right of the one in front, for what you choose next', keywords: 'split pane right beside new column side by side' },
  { command: 'lens-project', title: 'Focus on a Project…', subtitle: 'The list shows one project until the lock above it is pressed', keywords: 'mode project projects folder scope only focus lock filter view' },
  { command: 'lens-all', title: 'Show Everything', subtitle: 'The list shows everything open', keywords: 'mode all everything tabs list view' },
  { command: 'layout-columns', title: 'Layout: Two Columns', subtitle: 'Panes side by side', keywords: 'split view side by side pane layout' },
  { command: 'layout-rows', title: 'Layout: Two Rows', subtitle: 'Panes one above the other', keywords: 'split view stacked pane layout' },
  { command: 'layout-triple', title: 'Layout: Three Panes', subtitle: 'Three panes in the split', keywords: 'split view pane layout three' },
  { command: 'layout-grid', title: 'Layout: 2×2 Grid', subtitle: 'Four panes in the split', keywords: 'split view pane layout four grid quad' },
  { command: 'layout-single', title: 'Layout: Single', subtitle: 'Back to one pane', keywords: 'split view pane layout one close' },
  { command: 'layout-tidy', title: 'Tidy Panes', subtitle: 'Equal tiles for the panes you have', keywords: 'split view pane layout grid balance tidy arrange even' },
  { command: 'reopen-closed', title: 'Reopen Closed Tab', subtitle: 'The tab you closed last', keywords: 'undo close restore tab' },
  { command: 'new-space', title: 'New Space', subtitle: 'Tabs and a library of its own', keywords: 'workspace' },
  { command: 'new-space-tab', title: 'New Space with a Tab', subtitle: 'A space of its own, and its first tab', keywords: 'workspace tab new' },
  { command: 'new-private-space', title: 'New Private Space', subtitle: 'What is browsed there is not kept', keywords: 'private incognito workspace session' },
  { command: 'new-window', title: 'New Window', subtitle: 'A window of its own, with a new space', keywords: 'window space open' },
  { command: 'new-private-window', title: 'New Private Window', subtitle: 'Erased with everything in it when it closes', keywords: 'private incognito window' },
  { command: 'space-colour', title: 'Colour of This Space…', subtitle: 'A main colour of its own; text and lines follow', keywords: 'color colour theme tint palette space scheme' },
  { command: 'generate-password', title: 'Generate a Password', subtitle: 'Copies a strong 20-character password', keywords: 'password generate random strong copy' },
  { command: 'theme-system', title: 'Theme: Follow System', subtitle: 'Appearance', keywords: 'theme appearance auto' },
  { command: 'theme-light', title: 'Theme: Light', subtitle: 'Appearance', keywords: 'theme appearance white' },
  { command: 'theme-dark', title: 'Theme: Dark', subtitle: 'Appearance', keywords: 'theme appearance black' },
  { command: 'clear-history', title: 'Clear History', subtitle: 'Removes all visited pages', keywords: 'history delete privacy' },
];

// ----- Cmd+T as the entry point for new items -----------------------------------------------------------------------

/**
 * The new items of the empty field's row, in order: Terminal, Board, Quick Chat, Agent. Agent opens the desk where a
 * project is chosen; Quick Chat opens an empty chat among the tabs.
 */
type NewKind = 'terminal' | 'board' | 'chat' | 'agent';
const NEW_KINDS: NewKind[] = ['terminal', 'board', 'chat', 'agent'];

const NEW_THINGS: Record<NewKind, { title: string; tile: string; subtitle: string; icon: PaletteResult['icon']; command: PaletteCommand }> = {
  terminal: { title: 'New Terminal', tile: 'Terminal', subtitle: 'A shell in a tab', icon: 'terminal', command: 'new-terminal' },
  board: { title: 'New Board', tile: 'Board', subtitle: 'Notes, shapes and arrows on a canvas, kept in your boards folder', icon: 'board', command: 'new-board' },
  chat: { title: 'New Quick Chat', tile: 'Quick Chat', subtitle: 'A conversation for no project, as a tab', icon: 'chat', command: 'new-quick-chat' },
  agent: { title: 'New Agent', tile: 'Agent', subtitle: 'An agent at work in one of your projects', icon: 'bot', command: 'new-agent' },
};

/** Words that name a kind; typed text matches when it is the start of one ("te" for terminal). */
const KIND_WORDS: Record<NewKind, string[]> = {
  terminal: ['terminal', 'shell', 'zsh', 'console', 'ターミナル'],
  board: ['board', 'canvas', 'whiteboard', 'ボード'],
  chat: ['chat', 'quick chat', 'ask', 'チャット'],
  agent: ['agent', 'task', 'conversation', 'エージェント'],
};

/** The kind the typed text names, if any: at least two letters, ignoring a leading "new" ("new te" is "te"). */
export function kindOf(query: string): NewKind | null {
  const words = query.trim().toLowerCase().replace(/^new\s+/, '');
  if (words.length < 2) return null;
  return NEW_KINDS.find((kind) => KIND_WORDS[kind].some((word) => word.startsWith(words))) ?? null;
}

/** Text that reads as a sentence (has a space, a non-ASCII letter, or is long): the quick chat offer ranks higher for it. */
export function readsAsSentence(query: string): boolean {
  const words = query.trim();
  return /\s/.test(words) || [...words].some((char) => char.charCodeAt(0) > 0x7f) || words.length >= 14;
}

/** The most results of each kind the palette shows once text is typed. */
export const CAPS = { recent: 6, ofKind: 3, open: 4, splits: 2, suggestions: 3, said: 4, pages: 4, commands: 3, closed: 2 } as const;

function newThing(kind: NewKind, asTile: boolean): PaletteResult {
  const thing = NEW_THINGS[kind];
  return { id: `new:${kind}`, title: thing.title, subtitle: thing.subtitle, icon: thing.icon, action: { kind: 'command', command: thing.command }, ...(asTile ? { tile: thing.tile } : {}) };
}

/** The kind of an open item, as the new items row names kinds (a conversation in no project is a quick chat). */
function kindOfItem(item: Item, quick: ReadonlySet<string>): NewKind | null {
  if (item.kind === 'terminal') return 'terminal';
  if (item.kind === 'board') return 'board';
  if (item.kind === 'agent') return quick.has(item.id) ? 'chat' : 'agent';
  return null;
}

function itemSubtitle(item: Item, quick: ReadonlySet<string>, home = ''): string {
  // A file of this Mac has its name for a title: the folder tells it from another of that name.
  if (item.kind === 'web' && item.file) return fromHome(item.file.slice(0, item.file.lastIndexOf('/')) || '/', home);
  if (item.kind === 'web') return item.url ? displayHost(item.url) : 'Open tab';
  if (item.kind === 'terminal') return 'Terminal';
  if (item.kind === 'agent') return quick.has(item.id) ? 'Quick chat' : 'Agent';
  if (item.kind === 'project') return 'Project';
  if (item.kind === 'board') return 'Board';
  return '';
}

function itemIcon(item: Item, quick: ReadonlySet<string>): PaletteResult['icon'] {
  if (item.kind === 'web') return item.file ? 'file' : 'globe';
  if (item.kind === 'terminal') return 'terminal';
  if (item.kind === 'board') return 'board';
  if (item.kind === 'agent') return quick.has(item.id) ? 'chat' : 'bot';
  return 'code';
}

function itemResult(item: Item, quick: ReadonlySet<string>, switchTo: boolean, sources: PaletteSources): PaletteResult {
  const project = item.kind === 'agent' && !quick.has(item.id) ? sources.projectOf?.(item.id) : null;
  const subtitle = `${itemSubtitle(item, quick, sources.home)}${project ? ` · ${project}` : ''}`;
  return { id: `i:${item.id}`, title: itemTitle(item), subtitle: switchTo ? `Switch to · ${subtitle}` : subtitle, icon: itemIcon(item, quick), action: { kind: 'item', itemId: item.id } };
}

function historyResult(entry: HistoryEntry): PaletteResult {
  return { id: `h:${entry.url}`, title: entry.title || displayHost(entry.url), subtitle: displayHost(entry.url), icon: 'history', action: { kind: 'url', url: entry.url } };
}

function matches(query: string, ...fields: string[]): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = fields.join(' ').toLowerCase();
  return terms.every((t) => haystack.includes(t));
}

/** The list, and the index where search suggestions are inserted when they arrive (`suggestAt`). */
export function paletteList(rawQuery: string, mode: PaletteMode, sources: PaletteSources): { results: PaletteResult[]; suggestAt: number } {
  const query = rawQuery.trim();
  const results: PaletteResult[] = [];
  const active = sources.items.find((i) => i.id === sources.activeItemId) ?? null;
  const forTab = tabCommands(active, sources.favorites ?? [], sources.credentials ?? 0);
  const quick = new Set(sources.quickChats ?? []);
  const lastActive = (itemId: string): number => sources.lastActive?.(itemId) ?? 0;
  // Every open item except the current tab in 'current' mode (Cmd+L), most recent first; list order breaks ties.
  const open = sources.items.filter((item) => !(item.id === sources.activeItemId && mode === 'current'));
  const byRecent = [...open].sort((a, b) => lastActive(b.id) - lastActive(a.id));

  // Empty field: the row of four new items, then the most recent items of every kind (history pages, terminals,
  // conversations, boards). Nothing is selected, so Return does nothing until a key selects a row.
  if (query === '') {
    for (const kind of NEW_KINDS) results.push(newThing(kind, true));
    const recent: Array<{ at: number; result: PaletteResult }> = [];
    for (const item of sources.items) {
      if (item.id === sources.activeItemId || kindOfItem(item, quick) === null) continue;
      recent.push({ at: lastActive(item.id), result: itemResult(item, quick, false, sources) });
    }
    for (const entry of sources.history('', CAPS.recent)) recent.push({ at: entry.lastVisit, result: historyResult(entry) });
    recent.sort((a, b) => b.at - a.at);
    for (const { result } of recent.slice(0, CAPS.recent)) results.push(result);
    return { results, suggestAt: results.length };
  }

  // The primary action is always first so Enter does what an address bar does: open the typed URL or search for the text.
  const resolved = resolveAddressInput(query, sources.searchTemplate);
  const isSearch = resolved === searchUrl(query, sources.searchTemplate);
  const isUrl = !isSearch && Boolean(resolved);
  const openLabel = mode === 'new' ? 'Open in new tab' : 'Open in this tab';
  const answer = calculate(query);
  if (answer !== null) {
    results.push({ id: 'calc', title: `= ${answer}`, subtitle: 'Calculator · copies the result', icon: 'calc', action: { kind: 'copy', text: answer } });
  }
  const place = sources.place ?? null;
  if (place) {
    results.push(placeResult(place, openLabel, sources.home ?? ''));
  } else if (isUrl) {
    results.push({ id: 'url', title: resolved, subtitle: openLabel, icon: 'globe', action: { kind: 'url', url: resolved } });
  } else {
    results.push({
      id: 'search',
      title: `Search for “${query}”`,
      subtitle: `${displayHost(sources.searchTemplate.replace('%s', ''))} · ${openLabel}`,
      icon: 'search',
      action: { kind: 'search', query },
    });
  }

  // Text that reads as a sentence is offered to a new quick chat right under the Enter row; short text further down.
  const kind = kindOf(query);
  const asking = !isUrl && place === null && answer === null && kind !== 'chat';
  const ask: PaletteResult = { id: 'ask', title: 'Ask in a new Quick Chat', subtitle: `“${query}”`, icon: 'chat', action: { kind: 'ask', words: query } };
  // A kind's word keeps its new item on row 2: "new te" has a space but is not a sentence.
  const askFirst = asking && kind === null && readsAsSentence(query);
  if (askFirst) results.push(ask);

  // Text that names a kind lifts that new item to the next row, with the most recent open items of the kind under it.
  const seen = new Set<string>();
  const lifted = new Set<PaletteCommand>();
  if (kind) {
    results.push(newThing(kind, false));
    lifted.add(NEW_THINGS[kind].command);
    for (const item of byRecent.filter((one) => kindOfItem(one, quick) === kind).slice(0, CAPS.ofKind)) {
      seen.add(item.id);
      results.push(itemResult(item, quick, true, sources));
    }
  }

  let found = 0;
  for (const item of open) {
    if (found >= CAPS.open) break;
    if (seen.has(item.id)) continue;
    const subtitle = itemSubtitle(item, quick, sources.home);
    const shows = place !== null && item.kind === 'web' && item.file === place.path;
    if (!shows && !matches(query, itemTitle(item), item.kind === 'web' ? item.url : '', subtitle)) continue;
    results.push(itemResult(item, quick, true, sources));
    found += 1;
  }
  for (const split of (sources.splits ?? []).filter((one) => matches(query, one.name, `split layout ${one.titles.join(' ')}`)).slice(0, CAPS.splits)) {
    results.push({ id: `sp:${split.id}`, title: split.name, subtitle: `Switch to split · ${split.titles.join(', ')}`, icon: 'layout', action: { kind: 'split', splitId: split.id } });
  }
  // Search suggestions arrive a moment later and are inserted here, after the new items and the open items.
  const suggestAt = results.length;

  // A user script for the front conversation's project: runs beside it, as from the terminal's menu.
  if (active?.kind === 'agent') {
    for (const script of sources.scripts?.list ?? []) {
      if (!matches(query, `run ${script.name}`, script.command)) continue;
      results.push({ id: `run:${script.id}`, title: `Run “${script.name}”`, subtitle: `A script of ${sources.scripts!.project} · ${script.command}`, icon: 'terminal', action: { kind: 'script', itemId: active.id, scriptId: script.id } });
    }
  }

  // Matches in conversations with agents: choosing one opens the conversation with Find on the text.
  const said: PaletteResult[] = [];
  (sources.said?.(query, CAPS.said) ?? []).forEach((hit, index) => {
    // In a settled conversation: choosing it restores the conversation to the tabs.
    if (hit.settled) said.push({ id: `settled:${hit.settled}:${index}`, title: hit.line, subtitle: `Said in “${hit.title}” · settled`, icon: 'bot', action: { kind: 'settled', threadId: hit.settled, entry: hit.entry, query } });
    else said.push({ id: `said:${hit.itemId}:${index}`, title: hit.line, subtitle: `Said in “${hit.title}”`, icon: 'bot', action: { kind: 'said', itemId: hit.itemId, entry: hit.entry, query } });
  });
  // Matches from T3 Code's search over thread titles and messages: the thread opens with Find on the text.
  (sources.t3Said ?? []).forEach((hit, index) => {
    said.push({ id: `t3said:${hit.threadId}:${index}`, title: hit.snippet, subtitle: `Said in “${hit.title}” · T3 Code`, icon: 'bot', action: { kind: 't3-said', threadId: hit.threadId, query } });
  });
  results.push(...said.slice(0, CAPS.said));

  // Saved or visited pages: favorites, bookmarks, then history, four at most in total.
  const pages: PaletteResult[] = [];
  const hasUrl = (url: string): boolean => [...results, ...pages].some((r) => r.action.kind === 'url' && r.action.url === url);
  for (const favorite of sources.favorites ?? []) {
    if (!matches(query, favorite.title, favorite.url)) continue;
    if (favorite.url && hasUrl(favorite.url)) continue;
    pages.push(favoriteResult(favorite));
  }
  for (const bookmark of sources.bookmarks ?? []) {
    const label = bookmark.title || (bookmark.split ? 'Split' : displayHost(bookmark.url));
    if (!matches(query, label, bookmark.url, bookmark.folder ?? '', 'bookmark')) continue;
    if (bookmark.url && hasUrl(bookmark.url)) continue;
    const openTab = bookmark.url ? sources.items.find((i) => i.kind === 'web' && i.url === bookmark.url) : undefined;
    pages.push({
      id: `bm:${bookmark.id}`,
      title: label,
      subtitle: bookmark.split ? `Bookmark · split · ${bookmark.folder ?? 'Bookmarks'}` : `${openTab ? 'Switch to · ' : ''}Bookmark · ${bookmark.folder ? `${bookmark.folder} · ` : ''}${displayHost(bookmark.url)}`,
      icon: 'bookmark',
      action: openTab ? { kind: 'item', itemId: openTab.id } : { kind: 'bookmark', bookmarkId: bookmark.id },
    });
  }
  for (const entry of sources.history(query, CAPS.pages + 2)) {
    if (hasUrl(entry.url)) continue;
    pages.push(historyResult(entry));
  }
  results.push(...pages.slice(0, CAPS.pages));

  if (asking && !askFirst) results.push(ask);

  // Commands by name, three at most; a new item lifted above is not offered again.
  let commands = 0;
  for (const c of [...forTab, ...COMMANDS]) {
    if (commands >= CAPS.commands) break;
    if (lifted.has(c.command) || !matches(query, c.title, c.keywords)) continue;
    results.push({ id: `c:${c.command}`, title: c.title, subtitle: c.subtitle, icon: 'command', action: { kind: 'command', command: c.command } });
    commands += 1;
  }

  let reopened = 0;
  for (const closed of (sources.closed ?? []).slice(0, 20)) {
    if (reopened >= CAPS.closed) break;
    if (!matches(query, closed.title, closed.url, 'recently closed reopen')) continue;
    results.push({
      id: `r:${closed.itemId}`,
      title: closed.title || displayHost(closed.url),
      subtitle: `Recently closed · ${closed.url ? displayHost(closed.url) : closed.itemId.startsWith('split-') ? 'Split' : 'Board'}`,
      icon: 'history',
      action: { kind: 'reopen', itemId: closed.itemId },
    });
    reopened += 1;
  }

  if (!isSearch || place) {
    results.push({
      id: 'search',
      title: `Search for “${query}”`,
      subtitle: displayHost(sources.searchTemplate.replace('%s', '')),
      icon: 'search',
      action: { kind: 'search', query },
    });
  }
  return { results, suggestAt };
}

