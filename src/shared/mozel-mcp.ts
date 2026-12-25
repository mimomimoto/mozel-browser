// Mozel's MCP server as an agent sees it: the handshake's `instructions`, the readable guide and state
// (`mozel://guide`, `mozel://state`), the window tools, which of them ask the user first, and the guards that keep a
// conversation from flooding the user with cards. Pure: main acts through `MozelOps` (main/app.ts), tests through
// their own.

import type { AskIcon, Question } from './ask.ts';
import { firstUnseen } from './unseen.ts';
import { NOT_LET_IN, McpRefusal, type McpAnnotations, type McpAnswer, type McpResource, type McpTool, type McpToolSet } from './door.ts';
import type { AppStateSnapshot, Item, ShellLayout } from './ipc.ts';
import { PROJECT_PAGES, PROJECT_PAGE_TITLE, type ProjectPage } from './ipc.ts';

/** The guide's version, stated in the guide, the state and the instructions. Raise it whenever the guide changes. */
export const GUIDE_VERSION = 2;
export const GUIDE_URI = 'mozel://guide';
export const STATE_URI = 'mozel://state';

// ----- what the server says in the handshake --------------------------------------------------------------------------

/** The handshake's `instructions` for an agent in a conversation Mozel shows (T3 Code's, Orca's). */
export const MOZEL_INSTRUCTIONS = [
  'Mozel is the user’s desktop web browser and agent workspace on this Mac (built on Chromium). Its window shows one space at a time; a space holds tabs of four kinds (web pages, terminals, boards, conversations with agents) and the pages of projects, and tabs can stand side by side in a split. The left sidebar is for browsing (favorites, bookmarks, tabs); the right sidebar holds the projects, their trays and their conversations, this one among them.',
  `Read ${GUIDE_URI} once for the whole map (guide version ${GUIDE_VERSION}), and ${STATE_URI} (or the tool state_read) for what is open now: the tabs with their ids, the splits, the sidebars, the projects, and your own conversation.`,
  'Tools that only look (state_read, tabs_list, palette_search, board_read, page_read) answer at once. Tools that change Mozel (tab_open, tab_activate, split_set, sidebar_set, board_open, board_edit, project_open) ask the user in Mozel first and the call waits for the answer; the user may allow them for the rest of this conversation. tab_close and terminal_run ask every time. Say in the conversation what you are about to change and why, change only what the user asked for, and never ask again after a no without asking the user in words.',
  'Websites: when the user names a site to work in, call browser_open with its address: Mozel asks the user once and opens it beside this conversation in a tab lent to you (a profile of its own, without the user’s sign-ins). page_read and the browser_* tools work only on lent tabs (browser_tabs). browser_snapshot reads the whole page, with refs that last while their elements do; browser_click, browser_fill (whole forms too), browser_hover, browser_press and browser_navigate act by ref and answer with what changed: no snapshot after each. For a sign-in or a payment, ask the user in words to Take Over. Mozel shows your cursor; the user may Take Over or Stop. Nothing of a private space is told or changed.',
].join('\n\n');

// The hidden line sent with the first message of a conversation Mozel starts is in shared/host-context.ts
// (`MOZEL_ABOUT`), with the other hidden context, so every bubble reader can strip it.

// ----- the guide ----------------------------------------------------------------------------------------------------

/** `mozel://guide`: the full map, in Markdown. */
export const MOZEL_GUIDE = `# Mozel: a guide for agents (version ${GUIDE_VERSION})

Mozel is the user's desktop web browser and agent workspace on this Mac, built on Chromium. You run in one of its
conversations: an agent that T3 Code or Orca runs, shown and answered in Mozel. This guide says what is on the user's
screen and how Mozel's tools reach it. ${STATE_URI} (or \`state_read\`) says what is open now.

## The window

- **Spaces.** A window shows one space at a time; each space has its own tabs, splits and folders. A **private** space
  keeps nothing and is never told to you or changed by you.
- **Tabs** come in four kinds, each with an id (\`state_read\` and \`tabs_list\` give them):
  - **web**: a page, in the user's own browser profile, signed in as the user. You see its title and address (the
    address without its query: it may hold a token), never its contents.
  - **terminal**: a shell in a folder (a project's, usually).
  - **board**: a whiteboard (notes, boxes, arrows), one file each, with a companion \`X.board.md\` beside it that any
    program can read.
  - **conversation**: a chat with an agent (like you). A **quick chat** is a conversation for no project, standing
    among the tabs on the left.
  - and **project pages**: a project's Overview, Changes, Agent setup, Team, Wiki, Evals, Board, Settings.
- **Splits.** Up to eight tabs side by side (columns, rows, a grid, three panes); the tab in front decides which split
  shows.
- **The left sidebar**: favorites (tiles), bookmarks, pinned tabs and the space's tabs; projects' **trays** gather what
  a project's agents made (pages, boards, terminals), under a folder per day. It can be shown or hidden.
- **The right sidebar**: the projects (each a host's: T3 Code's or Orca's) with their conversations. A bell beside its
  search narrows it to those that wait for the user. It is shown or hidden.
- **The palette** (⌘K): finds tabs, bookmarks, favorites and commands by words.

## How you work with it

1. Read ${STATE_URI} first. Name tabs by their ids; ids last as long as the tab.
2. Looking is free: \`state_read\`, \`tabs_list\`, \`palette_search\`, \`board_read\`, \`page_read\`.
3. A change asks the user in Mozel: a card in the middle of the window with what you asked for, in full. The call waits
   up to five minutes for the answer. The user may answer **Allow**, **Allow for This Conversation** (no more cards for
   arranging until Mozel quits), or **Don't Allow**. \`tab_close\` and \`terminal_run\` ask every time.
4. Change only what the user asked for, and say first, in the conversation, what you will change. After a no, ask the
   user in words before trying again: three refusals in ten minutes and Mozel refuses your changes for ten minutes.
5. Limits per conversation and hour: 300 looks, 60 changes, 20 commands; one card at a time.

## Pages you may drive

A **lent tab** is a page in a profile of your conversation's own, without the user's sign-ins, that you read and drive.
There are two ways to get one:

- **\`browser_open\`** with an address (when the user says "open example.com and …"): Mozel asks the user in its card
  (the address in full; **Allow for This Conversation** covers further pages of the same site), opens the page beside
  your conversation in a split, and answers with the tab's id and the page, read whole. \`beside: false\` opens it
  without changing what the user looks at.
- The user lends one (the globe beside the conversation's field): a copy of one of their pages, or an empty tab.

\`browser_tabs\` lists them; \`browser_close\` closes one you no longer need (never one of the user's own).

How to drive one well:

1. **Read once**: \`browser_snapshot\` gives the whole page, not only what is in view: headings, words, landmarks,
   dialogs, frames (the site's own and other sites'), shadow roots; every element you can act on has a ref (\`e12\`,
   \`f1e3\` in a frame of another site) and its state (\`[expanded=false]\`, \`[checked]\`, \`value="…"\`, a link's
   \`→ /address\`). A ref stays the same while its element is on the page. \`mode: "interactive"\` leaves the words out;
   \`within: <ref>\` reads one part (a menu, a dialog); \`find: <words>\` gives the lines that hold them; a very long page
   is cut in the middle and \`from: <ref>\` goes on.
2. **Act by ref**: \`browser_click\`, \`browser_hover\` (menus that open on hover), \`browser_fill\` (one field, or
   \`fields\` for a whole form: words, an option of a list by its words, \`true\`/\`false\` for a checkbox),
   \`browser_press\` (a key), \`browser_type\` (words where the keyboard is). Each scrolls the element into view, waits
   until the page has settled, and **answers with what changed** (\`+\` came, \`~\` changed) or with the page it led to.
   Do not take a snapshot after each action.
3. **Go elsewhere**: \`browser_navigate\` (answers with the new page, read whole), \`browser_back\`. To visit several
   sites, navigate in the tab you have; open another only to keep two pages side by side.
4. **When something is in the way**: a press on an element under a cookie wall or a dialog is refused with what covers
   it and the refs that clear it. A menu's items show in the answer of the press that opened it.
5. **What needs the user**: a sign-in, a payment, a captcha. Ask in words for **Take Over**; the user does it in the tab
   and hands it back. Type a password only where the user gave it to you for this.
6. Rarely needed: \`browser_screenshot\` (a picture of what is in view), \`browser_wait\` (words to come),
   \`browser_console\`, \`browser_network\`, \`browser_dialog\`, \`browser_resize\`, \`browser_evaluate\` (code in the
   page: the user is shown your code and asked every time).

To show the user a page in their own browser (signed in as them, not for you to drive), use \`tab_open\`.

While you drive a tab, Mozel draws your cursor over it, in your team's colour with your name: it glides to what you
press and rings where it pressed, outlines the field you type into and what you read. The user's pointer and keyboard
stay off the page meanwhile; its bar offers them **Take Over** (your tools then answer that the user took over: wait
until they press Hand Back) and **Stop** (the tab is theirs again, and your tools on it are refused).

## The tools that change Mozel

| Tool | What it does |
| --- | --- |
| \`browser_open\` | Opens an http(s) address in a new tab lent to you, beside your conversation (asked once per site with Allow for This Conversation) |
| \`tab_open\` | Opens an http(s) address in a new tab of the user's (\`background\` keeps the tab in front; \`beside\` puts it in a split beside it) |
| \`tab_activate\` | Brings a tab to the front (its space, its split) |
| \`tab_close\` | Closes a tab (a page with unsaved changes still asks the user itself) |
| \`split_set\` | Puts tabs side by side: \`tabs\` (ids, the first on the left or top) and \`layout\` (columns, rows, triple, grid; single for one) |
| \`sidebar_set\` | Shows or hides the \`left\` or the \`right\` sidebar |
| \`board_open\` | Shows a board, or makes a new one when no \`board\` is named |
| \`board_edit\` | Draws on a board with the board's operations (one change the user can undo): add, connect, set, group, layout, move, remove |
| \`project_open\` | Opens a project's page (home: its overview; changes, setup, team, wiki, evals, board, settings) |
| \`terminal_run\` | Opens a terminal in a project's folder (or yours) where the user watches, and runs one command there |

## Drawing on a board

\`board_read\` gives a board as an outline, a Mermaid graph and JSON with every id. \`board_edit\` takes \`ops\`, each one
of: \`{"op":"add","id":"new-id","kind":"note|box|ellipse|diamond|text","text":"…","colour":"plain|yellow|orange|rose|violet|blue|green","in":"group-id"}\`,
\`{"op":"connect","id":"new-id","from":"id","to":"id","text":"label"}\`, \`{"op":"set","id":"…","text":"…","colour":"…"}\`,
\`{"op":"group","id":"new-id","text":"label","of":["id"]}\`, \`{"op":"layout","direction":"right|down"}\`,
\`{"op":"move","ids":["…"],"dx":0,"dy":0}\`, \`{"op":"remove","ids":["…"]}\`. Give structure, not places: Mozel lays the
drawing out itself.

## What Mozel never gives an agent

The user's history, passwords, cookies or sign-ins; the contents of a tab not lent to you; anything of a private space;
a way to approve its own changes. Errors come back as words that say what to do next.
`;

// ----- the state ------------------------------------------------------------------------------------------------------

type TabKind = 'web' | 'terminal' | 'board' | 'conversation' | 'project-page';

interface StateTab {
  id: string;
  kind: TabKind;
  title: string;
  /** A web tab's address: whole when the tab is lent to the caller, else without query and fragment. */
  address?: string;
  /** A terminal's folder, a board's file, a conversation's id, a project page's page. */
  folder?: string;
  file?: string;
  conversation?: string;
  page?: string;
  quick?: true;
  project?: string;
  pinned?: true;
  front?: true;
  lentToYou?: true;
}

export interface MozelState {
  mozel: { version: string; guide: number };
  you: { conversation: string; title: string; host: string; project: { name: string; folder: string } | null; tab: string | null; lentTabs: string[] } | null;
  window: {
    private: boolean;
    space: { id: string; name: string } | null;
    spaces: Array<{ id: string; name: string; front: boolean; tabs: number }>;
    sidebars: { left: 'shown' | 'hidden'; right: 'shown' | 'hidden' };
  };
  front: { tab: string; kind: TabKind; title: string } | null;
  tabs: StateTab[];
  splits: Array<{ id: string; name: string; tabs: string[]; shown: boolean }>;
  projects: Array<{ name: string; folder: string; host: string | null; tabs: string[]; tray: string[] }>;
}

/** Input to the state builder: a snapshot of the window in use, plus facts only main knows. */
interface StateInput {
  version: string;
  snapshot: Pick<AppStateSnapshot, 'spaces' | 'activeSpaceId' | 'items'>;
  shell: Pick<ShellLayout, 'sidebar' | 'projects'>;
  /** The projects open in Mozel, with the name of the host that holds each, if any. */
  projects: Array<{ name: string; folder: string; host: string | null }>;
  /** The caller's conversation; null for a caller without one. */
  caller: { threadId: string; title: string; host: string; project: { name: string; folder: string } | null } | null;
}

/** An address as an agent sees it: whole for a tab lent to it, else without query and fragment (they may hold a token). */
function toldAddress(url: string, whole: boolean): string {
  if (whole) return url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return `${parsed.origin}${parsed.pathname}`;
    return `${parsed.protocol}${parsed.pathname}`;
  } catch {
    return '';
  }
}

export const tabKindOf = (item: Item): TabKind => (item.kind === 'agent' ? 'conversation' : item.kind === 'project' ? 'project-page' : item.kind);

/** `mozel://state`: what is open now in the window in use, as far as the caller may know. */
export function mozelState(input: StateInput): MozelState {
  const { snapshot, caller } = input;
  const front = snapshot.spaces.find((space) => space.id === snapshot.activeSpaceId) ?? null;
  const lentTo = (item: Item): boolean => item.kind === 'web' && caller !== null && item.agent?.threadId === caller.threadId && item.agent.lent;
  const allLent = Object.values(snapshot.items).filter(lentTo).map((item) => item.id);
  const own = caller ? Object.values(snapshot.items).find((item) => item.kind === 'agent' && item.threadId === caller.threadId) : undefined;
  const base: MozelState = {
    mozel: { version: input.version, guide: GUIDE_VERSION },
    you: caller ? { conversation: caller.threadId, title: caller.title, host: caller.host, project: caller.project, tab: own?.id ?? null, lentTabs: allLent } : null,
    window: {
      private: front?.private === true,
      space: null,
      spaces: snapshot.spaces.filter((space) => !space.private).map((space) => ({ id: space.id, name: space.name, front: space.id === front?.id, tabs: space.itemIds.length })),
      sidebars: { left: input.shell.sidebar === 'full' ? 'shown' : 'hidden', right: input.shell.projects === 'full' ? 'shown' : 'hidden' },
    },
    front: null,
    tabs: [],
    splits: [],
    projects: [],
  };
  // Nothing of a private space is reported: not its name, its tabs or its projects' tabs.
  if (!front || front.private) return base;
  const groupOf = (itemId: string): string | null => front.groupOf[itemId] ?? null;
  const projectOfItem = (itemId: string): string | undefined => {
    const group = front.groups.find((one) => one.id === groupOf(itemId));
    return group?.root ?? group?.tray ?? undefined;
  };
  const tabs = front.itemIds
    .map((itemId) => snapshot.items[itemId])
    .filter((item): item is Item => item !== undefined)
    .map((item): StateTab => {
      const tab: StateTab = { id: item.id, kind: tabKindOf(item), title: (item.kind === 'web' ? item.customTitle || item.title || item.url : item.title).slice(0, 200) };
      if (item.kind === 'web') tab.address = toldAddress(item.url, lentTo(item));
      if (item.kind === 'terminal') tab.folder = item.cwd;
      if (item.kind === 'board') tab.file = item.path;
      if (item.kind === 'agent') {
        tab.conversation = item.threadId;
        if (item.quick) tab.quick = true;
      }
      if (item.kind === 'project') tab.page = item.page;
      const project = projectOfItem(item.id);
      if (project) tab.project = project;
      if (item.pinned) tab.pinned = true;
      if (item.id === front.activeItemId) tab.front = true;
      if (lentTo(item)) tab.lentToYou = true;
      return tab;
    });
  const active = tabs.find((tab) => tab.front);
  return {
    ...base,
    window: { ...base.window, space: { id: front.id, name: front.name } },
    front: active ? { tab: active.id, kind: active.kind, title: active.title } : null,
    tabs,
    splits: front.splits.map((split) => ({ id: split.id, name: split.name, tabs: [...split.itemIds], shown: front.activeItemId !== null && split.itemIds.includes(front.activeItemId) })),
    projects: input.projects.map((project) => {
      const folder = front.groups.find((group) => group.root === project.folder);
      const tray = front.groups.find((group) => group.tray === project.folder);
      const members = (groupId: string | undefined): string[] => (groupId ? front.itemIds.filter((itemId) => groupOf(itemId) === groupId) : []);
      return { name: project.name, folder: project.folder, host: project.host, tabs: members(folder?.id), tray: members(tray?.id) };
    }),
  };
}

/** `tabs_list`: the tabs of the front space, one per line. */
export function tabsWords(state: MozelState): string {
  if (state.window.private) return PRIVATE_WORDS;
  if (state.tabs.length === 0) return 'The space in front has no tabs.';
  const lines = state.tabs.map((tab) => {
    const where = tab.address ?? tab.folder ?? tab.file ?? (tab.page ? `${tab.page} page` : '');
    const marks = [tab.front ? 'in front' : '', tab.lentToYou ? 'lent to you' : '', tab.pinned ? 'pinned' : '', tab.quick ? 'quick chat' : '', tab.project ? `project ${tab.project}` : ''].filter(Boolean);
    return `- ${tab.id} · ${tab.kind} · ${tab.title}${where ? ` · ${where}` : ''}${marks.length > 0 ? ` (${marks.join(', ')})` : ''}`;
  });
  const shown = state.splits.find((split) => split.shown);
  return `Space “${state.window.space?.name ?? ''}”, ${state.tabs.length} ${state.tabs.length === 1 ? 'tab' : 'tabs'}:\n${lines.join('\n')}${shown ? `\nShown side by side: ${shown.tabs.join(', ')}.` : ''}`;
}

// ----- the window tools -----------------------------------------------------------------------------------------------

/**
 * How a tool may act. `read` answers at once; `ask` asks the user (an allowance may cover it); `always` asks every
 * time; `site` asks per site (an allowance covers further pages of that site only); `own` acts without asking on what
 * belongs to the conversation (a tab lent to it).
 */
type ToolPolicy = 'read' | 'ask' | 'always' | 'site' | 'own';

const looks: McpAnnotations = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
const changes = (destructiveHint: boolean, idempotentHint: boolean, openWorldHint = false): McpAnnotations => ({ readOnlyHint: false, destructiveHint, idempotentHint, openWorldHint });
const str = (description: string): { type: 'string'; description: string } => ({ type: 'string', description });
const tabArg = str('The tab’s id, as state_read or tabs_list gives it.');
const boardArg = str('The board tab’s id, as state_read or tabs_list gives it (kind board).');

const SPLIT_LAYOUTS = ['columns', 'rows', 'triple', 'grid', 'single'] as const;
type SplitLayout = (typeof SPLIT_LAYOUTS)[number];
/** How many tabs each layout shows (state.setLayout's presets). */
const SPLIT_TAKES: Readonly<Record<SplitLayout, number>> = { columns: 2, rows: 2, triple: 3, grid: 4, single: 1 };
const PAGE_WORDS: readonly ProjectPage[] = PROJECT_PAGES;

interface WindowTool extends McpTool {
  policy: ToolPolicy;
  /** The card's description of the action ("open a tab"), its icon, and the yes button's label ("Open Tab"). */
  verb?: string;
  icon?: AskIcon;
  yes?: string;
}

const WINDOW_TOOLS: readonly WindowTool[] = [
  {
    name: 'state_read',
    title: 'What is open in Mozel',
    description: `What is open now in Mozel’s window, as JSON (the same as the resource ${STATE_URI}): the space in front and the other spaces, the sidebars, the tab in front, every tab with its id, kind, title and address, the splits, the projects with their trays, and your own conversation with the tabs lent to it. Read it before changing anything.`,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: looks,
    policy: 'read',
  },
  {
    name: 'tabs_list',
    title: 'List the tabs',
    description: 'The tabs of the space in front, one a line: id, kind (web, terminal, board, conversation, project-page), title, address or folder, and whether it is in front, lent to you, pinned, or a project’s.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: looks,
    policy: 'read',
  },
  {
    name: 'page_read',
    title: 'Read a lent page',
    description: 'The page of a tab lent to you, as text: its title, its address and its readable words (60,000 characters at most). Only tabs the user lent to this conversation (browser_tabs lists them); the user’s own tabs are never read.',
    inputSchema: { type: 'object', properties: { tab: str('The lent tab’s id, as browser_tabs or tabs_list gives it.') }, required: ['tab'], additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    missing: 'page_read needs the tab’s id: browser_tabs names the tabs lent to you.',
    policy: 'read',
  },
  {
    name: 'palette_search',
    title: 'Search like the palette',
    description: 'What Mozel’s palette finds for some words: open tabs, splits, bookmarks, favorites and Mozel’s commands, each with what opens it. The user’s history is never searched.',
    inputSchema: { type: 'object', properties: { query: str('The words to look for.') }, required: ['query'], additionalProperties: false },
    annotations: looks,
    missing: 'palette_search needs words to look for.',
    policy: 'read',
  },
  {
    name: 'board_read',
    title: 'Read a board',
    description: 'A board as words: an outline, a Mermaid graph and JSON with every shape’s and connection’s id (what board_edit names).',
    inputSchema: { type: 'object', properties: { board: boardArg }, required: ['board'], additionalProperties: false },
    annotations: looks,
    missing: 'board_read needs the board tab’s id.',
    policy: 'read',
  },
  {
    name: 'browser_open',
    title: 'Open a page to work in',
    description:
      'Open an http or https address in a new tab lent to you, to read and drive with the browser_* tools: in a profile of this conversation’s own, without the user’s sign-ins, shown beside this conversation in a split (beside false: opened without changing what the user looks at). The user is asked first in Mozel; Allow for This Conversation lets you open further pages of the same site without asking. Answers with the tab’s id and the page, read whole as browser_snapshot gives it. To go elsewhere in a tab you have, use browser_navigate.',
    inputSchema: {
      type: 'object',
      properties: {
        url: str('The address, http or https, whole.'),
        beside: { type: 'boolean', description: 'true (the default): beside this conversation, in a split. false: in the conversation’s space, behind.' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    annotations: changes(false, false, true),
    missing: 'browser_open needs the address to open.',
    policy: 'site',
    verb: 'open a page to work in',
    yes: 'Open Page',
    icon: 'external',
  },
  {
    name: 'browser_close',
    title: 'Close a lent tab',
    description: 'Close a tab lent to you that you no longer need (one you opened with browser_open, or one the user lent you): it goes from the window. The user’s own tabs are never touched. Does not ask.',
    inputSchema: { type: 'object', properties: { tab: str('The lent tab’s id, as browser_tabs gives it.') }, required: ['tab'], additionalProperties: false },
    annotations: changes(false, true, false),
    missing: 'browser_close needs the lent tab’s id.',
    policy: 'own',
  },
  {
    name: 'tab_open',
    title: 'Open a tab',
    description: 'Open an http or https address in a new tab of the user’s own browser (signed in as the user), in the space in front: in front of the rest, or behind with background, or in a split beside the tab in front with beside. Asks the user first.',
    inputSchema: {
      type: 'object',
      properties: {
        url: str('The address, http or https, whole.'),
        background: { type: 'boolean', description: 'true: open it behind, the tab in front stays in front.' },
        beside: { type: 'boolean', description: 'true: show it in a split beside the tab in front.' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    annotations: changes(false, false, true),
    missing: 'tab_open needs the address to open.',
    policy: 'ask',
    verb: 'open a tab',
    yes: 'Open Tab',
    icon: 'external',
  },
  {
    name: 'tab_activate',
    title: 'Show a tab',
    description: 'Bring a tab of the space in front to the front (and the split it stands in). Asks the user first.',
    inputSchema: { type: 'object', properties: { tab: tabArg }, required: ['tab'], additionalProperties: false },
    annotations: changes(false, true),
    missing: 'tab_activate needs the tab’s id.',
    policy: 'ask',
    verb: 'show a tab',
    yes: 'Show Tab',
    icon: 'layout',
  },
  {
    name: 'split_set',
    title: 'Put tabs side by side',
    description: 'Show tabs of the space in front side by side: their ids in order (the first on the left or at the top) and the layout: columns or rows take two tabs, triple three (one large and two), grid four, single one (it alone, the split put away). Without a layout: columns for two, triple for three, grid for four. Asks the user first.',
    inputSchema: {
      type: 'object',
      properties: {
        tabs: { type: 'array', description: 'The tabs’ ids, in order.', items: { type: 'string' }, minItems: 1, maxItems: 4 },
        layout: { type: 'string', description: 'columns, rows, triple, grid or single.', enum: [...SPLIT_LAYOUTS] },
      },
      required: ['tabs'],
      additionalProperties: false,
    },
    annotations: changes(false, true),
    missing: 'split_set needs the tabs’ ids, in order.',
    policy: 'ask',
    verb: 'arrange the window',
    yes: 'Arrange',
    icon: 'layout',
  },
  {
    name: 'sidebar_set',
    title: 'Show or hide a sidebar',
    description: 'Show or hide the left sidebar (browsing: favorites, bookmarks, tabs) or the right sidebar (projects and their conversations). Asks the user first.',
    inputSchema: {
      type: 'object',
      properties: { side: { type: 'string', description: 'left or right.', enum: ['left', 'right'] }, shown: { type: 'boolean', description: 'true to show it, false to hide it.' } },
      required: ['side', 'shown'],
      additionalProperties: false,
    },
    annotations: changes(false, true),
    missing: 'sidebar_set needs the side (left or right) and shown (true or false).',
    policy: 'ask',
    verb: 'change a sidebar',
    yes: 'Allow',
    icon: 'layout',
  },
  {
    name: 'board_open',
    title: 'Open a board',
    description: 'Bring a board to the front, or make a new, empty board when no board is named. Says the board’s tab id. Asks the user first.',
    inputSchema: { type: 'object', properties: { board: str('The board tab’s id; leave it out for a new board.') }, additionalProperties: false },
    annotations: changes(false, false),
    policy: 'ask',
    verb: 'open a board',
    yes: 'Open Board',
    icon: 'file',
  },
  {
    name: 'board_edit',
    title: 'Draw on a board',
    description: `Draw on a board with the board’s own operations, applied as one change the user can undo: add, connect, set, group, layout, move, remove (${GUIDE_URI} gives each one’s fields; board_read gives the ids). Give structure, not places: Mozel lays the drawing out. 200 operations at most. Asks the user first.`,
    inputSchema: {
      type: 'object',
      properties: {
        board: boardArg,
        ops: { type: 'array', description: 'The operations, each an object such as {"op":"add","id":"api","kind":"box","text":"API"} or {"op":"connect","id":"e1","from":"api","to":"db"}.', items: { type: 'object' }, minItems: 1, maxItems: 200 },
      },
      required: ['board', 'ops'],
      additionalProperties: false,
    },
    annotations: changes(true, false),
    missing: 'board_edit needs the board tab’s id and its operations.',
    policy: 'ask',
    verb: 'draw on a board',
    yes: 'Draw',
    icon: 'file',
  },
  {
    name: 'project_open',
    title: 'Open a project’s page',
    description: `Open a page of a project open in Mozel: ${PAGE_WORDS.map((page) => `${page} (${PROJECT_PAGE_TITLE[page]})`).join(', ')}; overview if no page is named. Asks the user first.`,
    inputSchema: {
      type: 'object',
      properties: { project: str('The project’s folder or name, as state_read gives it.'), page: { type: 'string', description: 'Which page; home (the overview) if left out.', enum: [...PAGE_WORDS] } },
      required: ['project'],
      additionalProperties: false,
    },
    annotations: changes(false, true),
    missing: 'project_open needs the project’s folder or name.',
    policy: 'ask',
    verb: 'open a project’s page',
    yes: 'Open Page',
    icon: 'folder',
  },
  {
    name: 'tab_close',
    title: 'Close a tab',
    description: 'Close a tab of the space in front (a page with unsaved changes still asks the user itself). Asks the user every time.',
    inputSchema: { type: 'object', properties: { tab: tabArg }, required: ['tab'], additionalProperties: false },
    annotations: changes(true, false),
    missing: 'tab_close needs the tab’s id.',
    policy: 'always',
    verb: 'close a tab',
    yes: 'Close Tab',
    icon: 'trash',
  },
  {
    name: 'terminal_run',
    title: 'Run a command in a terminal',
    description: 'Open a new terminal in a project’s folder (folder: one of the projects state_read names; else your conversation’s own folder), where the user watches, and run one command there. The user is shown the command in full and asked every time. Says the terminal’s tab id; read its output yourself where you can, the terminal is the user’s.',
    inputSchema: { type: 'object', properties: { command: str('The command, one line (4,000 characters at most).'), folder: str('A project’s folder, as state_read gives it. Optional.') }, required: ['command'], additionalProperties: false },
    annotations: changes(true, false, true),
    missing: 'terminal_run needs the command to run.',
    policy: 'always',
    verb: 'run a command',
    yes: 'Run',
    icon: 'terminal',
  },
];

export const TOOL_POLICY: Readonly<Record<string, ToolPolicy>> = Object.fromEntries(WINDOW_TOOLS.map((tool) => [tool.name, tool.policy]));

/** The tools as the protocol lists them, without the door's own fields. */
export const WINDOW_TOOL_LIST: readonly McpTool[] = WINDOW_TOOLS.map(({ policy: _policy, verb: _verb, icon: _icon, yes: _yes, ...tool }) => tool);

// ----- what main does for them ----------------------------------------------------------------------------------------

/** Lookups of a change's target return null when there is none, and the tool refuses with a message. */
export interface MozelOps {
  /** The state for this caller, of the window in use. */
  state: () => MozelState;
  /** A tab of the front space by id (never one of a private space). */
  tab: (id: string) => { title: string; kind: TabKind } | null;
  /** A project open in Mozel, by folder or name. */
  project: (words: string) => { name: string; folder: string } | null;
  /** The caller's own conversation folder, used by terminal_run when no folder is given. */
  ownFolder: () => string | null;
  pageText: (tab: string) => Promise<string>;
  /** A tab lent to this conversation, by id: its title and address; null when it is not lent. */
  lent: (tab: string) => { title: string; url: string } | null;
  /** How many tabs are lent to this conversation now. */
  lentCount: () => number;
  /**
   * Opens an address in a new tab lent to this conversation, in its own profile. With `beside` it opens next to the
   * conversation (when the user is looking at it, or `asked`: the user just said yes). Resolves to the read page as text.
   */
  lentOpen: (url: string, beside: boolean, asked: boolean) => Promise<string>;
  lentClose: (tab: string) => Promise<string>;
  palette: (query: string) => string;
  boardRead: (board: string) => Promise<string>;
  openTab: (url: string, background: boolean, beside: boolean) => Promise<string>;
  activate: (tab: string) => Promise<string>;
  close: (tab: string) => Promise<string>;
  split: (tabs: string[], layout: SplitLayout) => Promise<string>;
  sidebar: (side: 'left' | 'right', shown: boolean) => Promise<string>;
  boardOpen: (board: string | null) => Promise<string>;
  /** The board's operations as JSON text (validated by the board's own reader). */
  boardEdit: (board: string, ops: string) => Promise<string>;
  projectOpen: (folder: string, page: ProjectPage) => Promise<string>;
  terminalRun: (command: string, folder: string) => Promise<string>;
  /** Asks the user with Mozel's card. 'late': no answer in time, or the card was withdrawn. */
  ask: (question: Question) => Promise<'once' | 'conversation' | 'no' | 'late'>;
  /** One line on a change's outcome (the tool, what it named, allowed or not); Mozel's window keeps no log of it. */
  log: (entry: { tool: string; what: string; ok: boolean; note: string }) => void;
}

export const PRIVATE_WORDS = 'The window shows a private space: Mozel tells agents nothing of it and changes nothing in it. Ask the user to go to another space.';

/** Per conversation and hour: how many reads, changes and commands; how many refusals quiet it, and for how long. */
export const LIMITS = { reads: 300, changes: 60, commands: 20, refusals: 3, refusalWindowMs: 10 * 60_000, quietMs: 10 * 60_000 } as const;
/** How many tabs may be lent to one conversation at once through browser_open. */
const LENT_MAX = 6;
/** The longest code a card shows in full (browser_evaluate through a host). */
export const CODE_MAX = 4_000;
/** The longest address a card shows in full. */
const ADDRESS_MAX = 2_000;
const tooLong = (tool: string): string => `${tool} takes an address of ${ADDRESS_MAX.toLocaleString('en-US')} characters at most, so that the user can be shown it whole.`;
const HOUR_MS = 60 * 60_000;

/**
 * The window tools' guards, kept in memory per conversation: the hour's counts, the "for this conversation" allowance,
 * the one card that may wait, and the refusals that quiet a conversation for a while.
 */
export class MozelGate {
  private readonly now: () => number;
  private readonly used = new Map<string, { reads: number[]; changes: number[]; commands: number[] }>();
  private readonly allowed = new Set<string>();
  /** Per conversation, the sites it may open pages of without asking (browser_open). */
  private readonly sites = new Map<string, Set<string>>();
  private readonly waiting = new Set<string>();
  private readonly refused = new Map<string, number[]>();
  private readonly quietUntil = new Map<string, number>();

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Drops every allowance (the tools were turned off). */
  clear(): void {
    this.allowed.clear();
    this.sites.clear();
  }

  /** Whether the conversation may open pages of this host without asking. */
  allowsSite(threadId: string, host: string): boolean {
    return this.sites.get(threadId)?.has(host) === true;
  }

  allowSite(threadId: string, host: string): void {
    this.sites.set(threadId, new Set([...(this.sites.get(threadId) ?? []), host]));
  }

  allows(threadId: string): boolean {
    return this.allowed.has(threadId);
  }

  /** Counts one use, or returns why it is refused. */
  take(threadId: string, kind: 'reads' | 'changes' | 'commands'): string | null {
    const now = this.now();
    const used = this.used.get(threadId) ?? { reads: [], changes: [], commands: [] };
    const recent = used[kind].filter((at) => now - at < HOUR_MS);
    if (recent.length >= LIMITS[kind]) return `${LIMITS[kind]} ${kind === 'reads' ? 'looks' : kind} an hour is the most one conversation may make in Mozel: wait a while.`;
    used[kind] = [...recent, now];
    this.used.set(threadId, used);
    return null;
  }

  /** Why a change may not even be asked now: a card is already waiting, or the user refused too often. Null when it may. */
  blocked(threadId: string): string | null {
    if (this.waiting.has(threadId)) return 'Mozel is still asking the user about your last change: wait for that answer before asking for another.';
    const until = this.quietUntil.get(threadId) ?? 0;
    if (until > this.now()) return `The user said no ${LIMITS.refusals} times in a few minutes: Mozel asks nothing more for you until ${new Date(until).toISOString().slice(11, 16)} UTC. Ask the user in words what they want.`;
    return null;
  }

  begin(threadId: string): void {
    this.waiting.add(threadId);
  }

  /** Records the user's answer: an allowance kept, or a refusal counted (the third within the window quiets the conversation). */
  end(threadId: string, answer: 'once' | 'conversation' | 'no' | 'late'): void {
    this.waiting.delete(threadId);
    if (answer === 'conversation') this.allowed.add(threadId);
    if (answer !== 'no') return;
    const now = this.now();
    const recent = [...(this.refused.get(threadId) ?? []).filter((at) => now - at < LIMITS.refusalWindowMs), now];
    this.refused.set(threadId, recent);
    if (recent.length >= LIMITS.refusals) {
      this.quietUntil.set(threadId, now + LIMITS.quietMs);
      this.refused.delete(threadId);
    }
  }
}

/**
 * Looks every second whether the turn that asked still runs, and calls `over` once it has ended: the user stopped it, and
 * the agent's program does not say so (its call waits on). Two looks in a row, since a run may pause between two steps.
 * `atWork`: null where that is not known now (the host is away). Returns what ends the watch.
 */
export function watchTurn(atWork: () => boolean | null, over: () => void): () => void {
  let worked = atWork() === true;
  let still = 0;
  const timer = setInterval(() => {
    const now = atWork();
    if (now === null) return;
    worked ||= now;
    still = now ? 0 : still + 1;
    if (worked && still >= 2) over();
  }, 1_000);
  return () => clearInterval(timer);
}

/** A tab's name in a card: its title in quotes. */
const named = (title: string): string => `“${title.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled'}”`;

/**
 * Why code or a command cannot be asked about, or null: the user must read it as it runs. (Among what is not seen are the
 * two separators at which JavaScript begins a line: what follows a comment would read as the comment's.)
 */
function unseenIn(text: string): string | null {
  const found = firstUnseen(text);
  if (found === null) return null;
  return `It holds a character the user could not see in Mozel’s card, or that would show it in another order than it runs (U+${found.toString(16).toUpperCase().padStart(4, '0')}). Write it without, or as an escape.`;
}

/** What a card says of code longer than it shows at once. */
const lengthNote = (code: string): string => {
  const lines = code.split('\n').length;
  return code.length > 500 || lines > 10 ? `${lines > 1 ? `${lines} lines` : `${code.length.toLocaleString('en-US')} characters`}: scroll to read all of it. ` : '';
};

/** The card for a change: who asks, what for, the full target; "Allow for This Conversation" only where an allowance may cover it. */
export function changeQuestion(caller: { title: string; host: string }, tool: string, target: string, site = '', code?: string): Question {
  const spec = WINDOW_TOOLS.find((one) => one.name === tool);
  const always = spec?.policy === 'always';
  const allow = spec?.yes ?? 'Allow';
  const note = always
    ? `Asked by its agent in ${caller.host}. Mozel asks every time for this.`
    : spec?.policy === 'site'
      ? `Asked by its agent in ${caller.host}, which can read and use the page. Allow for This Conversation lets it open more pages of ${site} without asking until Mozel quits.`
      : `Asked by its agent in ${caller.host}. Allow for This Conversation lets it arrange Mozel without asking until Mozel quits.`;
  return {
    kind: 'permission',
    raised: 'app',
    icon: spec?.icon ?? 'info',
    title: ['Let ', { site: caller.title.replace(/\s+/g, ' ').trim().slice(0, 80) || 'a conversation' }, ` ${spec?.verb ?? 'change Mozel'}?`],
    detail: [target],
    ...(code === undefined ? {} : { code }),
    note: code === undefined ? note : `${lengthNote(code)}${note}`,
    remember: null,
    actions: [{ id: 'no', label: 'Don’t Allow', role: 'out' }, ...(always ? [] : [{ id: 'conversation', label: 'Allow for This Conversation', role: 'other' as const }]), { id: 'allow', label: allow, role: tool === 'tab_close' ? 'destroy' : 'go' }],
    start: 'out',
  };
}

const yes = (value: string | undefined): boolean => /^(true|yes|1)$/i.test((value ?? '').trim());

/** The list a tool sent (as JSON text) as strings; null when it is not a list of strings. */
function wordsList(raw: string | undefined): string[] | null {
  if (raw === undefined) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) && value.every((one) => typeof one === 'string') ? (value).map((one) => one.trim()) : null;
  } catch {
    // A single id sent as plain text.
    return raw.trim() === '' ? null : [raw.trim()];
  }
}

/** What a change would do, for its card and its Activity line; or why it cannot be asked at all. */
function targetOf(ops: MozelOps, name: string, args: Record<string, string>): { target: string; what: string; site?: string; code?: string; act: (asked: boolean) => Promise<string> } | { refused: string } {
  const tab = (id: string | undefined): { id: string; title: string; kind: TabKind } | null => {
    const key = (id ?? '').trim();
    const found = key === '' ? null : ops.tab(key);
    return found ? { id: key, ...found } : null;
  };
  const noTab = 'No such tab in the space in front: tabs_list names them.';
  switch (name) {
    case 'browser_open': {
      const url = (args['url'] ?? '').trim();
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return { refused: 'browser_open needs a whole address, http or https (https://example.com/).' };
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { refused: 'browser_open opens http and https addresses only.' };
      if (parsed.username || parsed.password) return { refused: 'browser_open does not open an address with a name or a password in it.' };
      if (parsed.href.length > ADDRESS_MAX) return { refused: tooLong('browser_open') };
      if (ops.lentCount() >= LENT_MAX) return { refused: `${LENT_MAX} tabs are lent to this conversation already: close one you no longer need with browser_close, or go elsewhere in one with browser_navigate.` };
      const beside = (args['beside'] ?? '').trim() === '' ? true : yes(args['beside']);
      return {
        target: `${parsed.href}\n(a new tab ${beside ? 'beside the conversation' : 'behind'}, in a profile of its own, without your sign-ins)`,
        what: parsed.host,
        site: parsed.host,
        act: (asked) => ops.lentOpen(parsed.href, beside, asked),
      };
    }
    case 'browser_close': {
      const id = (args['tab'] ?? '').trim();
      const found = id === '' ? null : ops.lent(id);
      if (!found) return { refused: 'That tab is not lent to you: browser_tabs names the ones that are. The user’s own tabs are theirs to close.' };
      return { target: `Close the lent tab ${named(found.title)}.`, what: found.title.slice(0, 60), act: () => ops.lentClose(id) };
    }
    case 'tab_open': {
      const url = (args['url'] ?? '').trim();
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return { refused: 'tab_open needs a whole address, http or https (https://example.com/).' };
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { refused: 'tab_open opens http and https addresses only.' };
      if (parsed.username || parsed.password) return { refused: 'tab_open does not open an address with a name or a password in it.' };
      if (parsed.href.length > ADDRESS_MAX) return { refused: tooLong('tab_open') };
      const background = yes(args['background']);
      const beside = yes(args['beside']);
      const how = beside ? 'in a split beside the tab in front' : background ? 'behind the tab in front' : 'in front';
      return { target: `${parsed.href}\n(a new tab ${how}, signed in as you)`, what: parsed.host, act: () => ops.openTab(parsed.href, background, beside) };
    }
    case 'tab_activate': {
      const found = tab(args['tab']);
      if (!found) return { refused: noTab };
      return { target: `Show ${named(found.title)} (${found.kind}).`, what: found.title.slice(0, 60), act: () => ops.activate(found.id) };
    }
    case 'tab_close': {
      const found = tab(args['tab']);
      if (!found) return { refused: noTab };
      if (found.kind === 'conversation' || found.kind === 'project-page') return { refused: 'tab_close closes web pages, terminals and boards: a conversation and a project’s page are the user’s to close.' };
      return { target: `Close ${named(found.title)} (${found.kind}).`, what: found.title.slice(0, 60), act: () => ops.close(found.id) };
    }
    case 'split_set': {
      const ids = wordsList(args['tabs']);
      if (!ids || ids.length === 0) return { refused: 'split_set needs the tabs’ ids as a list, in order.' };
      const layout = ((args['layout'] ?? '').trim().toLowerCase() || (ids.length === 1 ? 'single' : ids.length === 3 ? 'triple' : ids.length === 4 ? 'grid' : 'columns')) as SplitLayout;
      if (!(SPLIT_LAYOUTS as readonly string[]).includes(layout)) return { refused: `split_set’s layout is one of ${SPLIT_LAYOUTS.join(', ')}.` };
      const takes = SPLIT_TAKES[layout];
      if (ids.length !== takes) return { refused: `A ${layout} layout takes ${takes} ${takes === 1 ? 'tab' : 'tabs'}; ${ids.length} were named.` };
      if (new Set(ids).size !== ids.length) return { refused: 'Each tab once.' };
      const found = ids.map((id) => tab(id));
      if (found.some((one) => one === null)) return { refused: noTab };
      return { target: `${layout === 'single' ? 'Show alone' : `Side by side (${layout})`}: ${found.map((one) => named(one!.title)).join(', ')}.`, what: `${layout} · ${ids.length}`, act: () => ops.split(ids, layout) };
    }
    case 'sidebar_set': {
      const side = (args['side'] ?? '').trim().toLowerCase();
      if (side !== 'left' && side !== 'right') return { refused: 'sidebar_set’s side is left or right.' };
      const shownWord = (args['shown'] ?? '').trim().toLowerCase();
      if (!/^(true|false|yes|no|1|0)$/.test(shownWord)) return { refused: 'sidebar_set’s shown is true or false.' };
      const shown = yes(shownWord);
      return { target: `${shown ? 'Show' : 'Hide'} the ${side} sidebar (${side === 'left' ? 'browsing: favorites, bookmarks, tabs' : 'projects and their conversations'}).`, what: `${side} · ${shown ? 'shown' : 'hidden'}`, act: () => ops.sidebar(side, shown) };
    }
    case 'board_open': {
      const id = (args['board'] ?? '').trim();
      if (id === '') return { target: 'Make a new, empty board.', what: 'a new board', act: () => ops.boardOpen(null) };
      const found = tab(id);
      if (!found || found.kind !== 'board') return { refused: 'No board by that id in the space in front: tabs_list names them (kind board).' };
      return { target: `Show the board ${named(found.title)}.`, what: found.title.slice(0, 60), act: () => ops.boardOpen(found.id) };
    }
    case 'board_edit': {
      const found = tab(args['board']);
      if (!found || found.kind !== 'board') return { refused: 'No board by that id in the space in front: tabs_list names them (kind board).' };
      let list: unknown;
      try {
        list = JSON.parse(args['ops'] ?? '');
      } catch {
        return { refused: 'board_edit’s ops is a list of operations.' };
      }
      if (!Array.isArray(list) || list.length === 0) return { refused: 'board_edit’s ops is a list of operations.' };
      const counts = new Map<string, number>();
      for (const op of list) {
        const kind = op && typeof op === 'object' && typeof (op as Record<string, unknown>)['op'] === 'string' ? ((op as Record<string, unknown>)['op'] as string) : '?';
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
      }
      const summary = [...counts].map(([kind, n]) => `${n} ${kind}`).join(', ');
      return { target: `Draw on the board ${named(found.title)}: ${summary} (one change you can undo).`, what: `${found.title.slice(0, 40)} · ${summary}`, act: () => ops.boardEdit(found.id, JSON.stringify(list)) };
    }
    case 'project_open': {
      const project = ops.project((args['project'] ?? '').trim());
      if (!project) return { refused: 'No project by that folder or name is open in Mozel: state_read names them.' };
      const page = ((args['page'] ?? '').trim().toLowerCase() || 'home') as ProjectPage;
      if (!PAGE_WORDS.includes(page)) return { refused: `A project’s page is one of ${PAGE_WORDS.join(', ')}.` };
      return { target: `Open ${PROJECT_PAGE_TITLE[page]} of ${project.name} (${project.folder}).`, what: `${project.name} · ${PROJECT_PAGE_TITLE[page]}`, act: () => ops.projectOpen(project.folder, page) };
    }
    case 'terminal_run': {
      const command = (args['command'] ?? '').replace(/\r\n?/g, '\n').trim();
      if (command === '' || command.includes('\n')) return { refused: 'terminal_run runs one command of one line.' };
      if (command.length > 4000) return { refused: 'terminal_run takes 4,000 characters at most.' };
      const unseen = unseenIn(command);
      if (unseen) return { refused: `terminal_run was not asked: ${unseen}` };
      const asked = (args['folder'] ?? '').trim();
      const project = asked === '' ? null : ops.project(asked);
      if (asked !== '' && !project) return { refused: 'That folder is not a project open in Mozel: state_read names them; leave folder out for your own.' };
      const folder = project?.folder ?? ops.ownFolder();
      if (!folder) return { refused: 'Name the project’s folder to run it in: your conversation has no folder of its own here.' };
      return { target: `(in a new terminal, in ${folder})`, code: command, what: command.slice(0, 80), act: () => ops.terminalRun(command, folder) };
    }
  }
  return { refused: `Unknown tool: ${name.slice(0, 80)}` };
}

/**
 * The window tools of one caller. They are always listed, so an agent knows them, and each refuses with a reason when
 * the caller may not act. With `ops` null the caller is not let in, and `refused` says why.
 */
export function windowSet(caller: { threadId: string; title: string; host: string } | null, ops: MozelOps | null, gate: MozelGate, refused: string): McpToolSet {
  return {
    tools: WINDOW_TOOL_LIST,
    call: async (name, args): Promise<McpAnswer> => {
      const tool = WINDOW_TOOLS.find((one) => one.name === name);
      if (!tool) throw new Error(`Unknown tool: ${name.slice(0, 80)}`);
      if (!caller || !ops) throw new Error(refused);
      const threadId = caller.threadId;
      // A lent tab may be in any space; everything else belongs to the front window, never to a private space.
      if (name !== 'page_read' && name !== 'browser_close' && ops.state().window.private) throw new Error(PRIVATE_WORDS);
      if (tool.policy === 'read') {
        const over = gate.take(threadId, 'reads');
        if (over) throw new Error(over);
        switch (name) {
          case 'state_read':
            return JSON.stringify(ops.state(), null, 2);
          case 'tabs_list':
            return tabsWords(ops.state());
          case 'page_read':
            return ops.pageText((args['tab'] ?? '').trim());
          case 'palette_search':
            return ops.palette((args['query'] ?? '').trim().slice(0, 200));
          case 'board_read': {
            const found = ops.tab((args['board'] ?? '').trim());
            if (!found || found.kind !== 'board') throw new Error('No board by that id in the space in front: tabs_list names them (kind board).');
            return ops.boardRead((args['board'] ?? '').trim());
          }
        }
        throw new Error(`Unknown tool: ${name}`);
      }
      const change = targetOf(ops, name, args);
      if ('refused' in change) throw new Error(change.refused);
      const blocked = gate.blocked(threadId);
      if (blocked) throw new Error(blocked);
      const over = gate.take(threadId, name === 'terminal_run' ? 'commands' : 'changes');
      if (over) throw new Error(over);
      let answer: 'once' | 'conversation' | 'no' | 'late' = 'once';
      let note = tool.policy === 'own' ? 'Its own lent tab' : 'Allowed for this conversation';
      const site = change.site ?? '';
      const covered = tool.policy === 'own' || (tool.policy === 'site' ? gate.allowsSite(threadId, site) : tool.policy === 'ask' && gate.allows(threadId));
      let asked = false;
      if (!covered) {
        gate.begin(threadId);
        asked = true;
        try {
          answer = await ops.ask(changeQuestion(caller, name, change.target, site, change.code));
        } catch {
          answer = 'late';
        } finally {
          // A site allowance covers that site only: it does not let the conversation arrange the window unasked.
          gate.end(threadId, tool.policy === 'site' && answer === 'conversation' ? 'once' : answer);
        }
        if (tool.policy === 'site' && answer === 'conversation') gate.allowSite(threadId, site);
        note = answer === 'conversation' ? 'Allowed for this conversation' : answer === 'once' ? 'Allowed' : answer === 'no' ? 'Not allowed' : 'No answer in time';
      }
      if (answer === 'no' || answer === 'late') {
        ops.log({ tool: name, what: change.what, ok: false, note });
        throw new Error(answer === 'no' ? 'The user said no in Mozel: nothing was changed. Ask them in words before trying again.' : 'The user did not answer Mozel’s card in time: nothing was changed.');
      }
      // The window may have gone to a private space while the card waited: a new tab, board or terminal would land there.
      if (asked && ops.state().window.private) throw new Error(PRIVATE_WORDS);
      try {
        const done = await change.act(asked);
        ops.log({ tool: name, what: change.what, ok: true, note });
        return done;
      } catch (error) {
        const words = error instanceof Error ? error.message : String(error);
        ops.log({ tool: name, what: change.what, ok: false, note: words.slice(0, 120) });
        throw new Error(words, { cause: error });
      }
    },
  };
}

/** An address's host as a card names it; the address itself where it has none. */
function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/**
 * browser_evaluate for a host's agent (T3 Code, Orca): Mozel's card shows the user the full code and the lent tab it
 * would run in, and asks every time (no allowance covers it). Refused without asking when the guards say so.
 */
export async function askedEvaluate(caller: { threadId: string; title: string; host: string }, ops: MozelOps, gate: MozelGate, tab: string, expression: string, run: () => Promise<McpAnswer>): Promise<McpAnswer> {
  const page = ops.lent(tab);
  if (!page) throw new Error('That tab is not lent to you: browser_tabs names the ones that are.');
  const code = expression.trim();
  if (code === '') throw new Error('browser_evaluate needs an expression.');
  if (code.length > CODE_MAX) throw new Error(`browser_evaluate takes ${CODE_MAX.toLocaleString('en-US')} characters at most here, so that the user can be shown the code whole. Most of what it would read is in browser_snapshot (with find or within).`);
  const unseen = unseenIn(code);
  if (unseen) throw new Error(`browser_evaluate was not asked: ${unseen}`);
  const blocked = gate.blocked(caller.threadId);
  if (blocked) throw new Error(blocked);
  const over = gate.take(caller.threadId, 'commands');
  if (over) throw new Error(over);
  const host = hostOf(page.url);
  const question: Question = {
    kind: 'permission',
    raised: 'app',
    icon: 'terminal',
    title: ['Let ', { site: caller.title.replace(/\s+/g, ' ').trim().slice(0, 80) || 'a conversation' }, ' run code in a page?'],
    code,
    detail: [`(in the lent tab ${named(page.title)}, ${host}: a profile of the conversation’s own, without your sign-ins)`],
    note: `${lengthNote(code)}Asked by its agent in ${caller.host}. The code can read and change that page as its own scripts can. Mozel asks every time for this.`,
    remember: null,
    actions: [
      { id: 'no', label: 'Don’t Allow', role: 'out' },
      { id: 'allow', label: 'Run', role: 'go' },
    ],
    start: 'out',
  };
  gate.begin(caller.threadId);
  let answer: 'once' | 'conversation' | 'no' | 'late' = 'late';
  try {
    answer = await ops.ask(question);
  } catch {
    answer = 'late';
  } finally {
    gate.end(caller.threadId, answer === 'conversation' ? 'once' : answer);
  }
  if (answer === 'no' || answer === 'late') {
    ops.log({ tool: 'browser_evaluate', what: host, ok: false, note: answer === 'no' ? 'Not allowed' : 'No answer in time' });
    throw new Error(answer === 'no' ? 'The user said no in Mozel: the code was not run. Read the page with browser_snapshot (find, within) instead, or ask them in words.' : 'The user did not answer Mozel’s card in time: the code was not run.');
  }
  // The yes is for the page the card named: the tab may have gone to another site meanwhile, by itself or by another call.
  const now = ops.lent(tab);
  if (!now) throw new Error('That tab is not lent to you any more: the code was not run.');
  if (hostOf(now.url) !== host) throw new Error(`The tab went to ${hostOf(now.url)} while the user was asked about ${host}: the code was not run. Look at the page again before you ask once more.`);
  try {
    const done = await run();
    ops.log({ tool: 'browser_evaluate', what: host, ok: true, note: 'Allowed' });
    return done;
  } catch (error) {
    const words = error instanceof Error ? error.message : String(error);
    ops.log({ tool: 'browser_evaluate', what: host, ok: false, note: words.slice(0, 120) });
    throw new Error(words, { cause: error });
  }
}

/** A caller's resources: always the guide; the state when the caller is a conversation Mozel knows. */
export function mozelResources(state: (() => MozelState) | null, refused: string): NonNullable<McpToolSet['resources']> {
  const list: McpResource[] = [
    { uri: GUIDE_URI, name: 'guide', title: 'Mozel: a guide for agents', description: `What Mozel is, its window and its tools, and how changes are asked (version ${GUIDE_VERSION}).`, mimeType: 'text/markdown' },
    { uri: STATE_URI, name: 'state', title: 'What is open in Mozel', description: 'The space in front, its tabs with their ids, the splits, the sidebars, the projects and their trays, and your own conversation, as JSON.', mimeType: 'application/json' },
  ];
  return {
    list,
    read: (uri) => {
      if (uri === GUIDE_URI) return Promise.resolve(MOZEL_GUIDE);
      if (!state) return Promise.reject(new McpRefusal(NOT_LET_IN, refused));
      return Promise.resolve(JSON.stringify(state(), null, 2));
    },
  };
}
