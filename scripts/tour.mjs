// The walk through every screen of Mozel that the dev smoke runner performs (src/main/app.ts,
// runSmoke): shared by scripts/screens.mjs (pictures) and scripts/contrast.mjs (contrast audit).
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = root;

// The reply strip needs an AI that answers. The tour never starts a real one: the stand-in from
// the end-to-end tests runs under the name `claude` (a link made by prepare()), so Mozel sees
// what it would see with Claude Code, and it says this one sentence.
// The link lives in a folder named after this checkout, so a worktree gets its own.
const standIn = path.join(os.tmpdir(), `mozel-tour-${createHash('sha1').update(root).digest('hex').slice(0, 8)}`, 'claude');
const standInAnswer = 'The diff renames the helper and updates its three callers. Should I also update the docs?';

export const tour = [
  { wait: 1200 },
  { capture: 'palette-empty', caption: 'First launch: the palette opens over an empty space' },
  { command: 'focus-content' },
  { open: 'https://developer.mozilla.org/en-US/' },
  { wait: 3500 },
  // The first favorite is kept in every space; the second is this space's own.
  { favorite: true, everywhere: true },
  { open: 'https://example.com/' },
  { wait: 2500 },
  { favorite: true },
  { capture: 'web', caption: 'Browsing: the address pill with site info; under it the strip of spaces (one so far: the pill with its name) and the favorites as tiles; the sliding active indicator' },
  // Questions: samples of each kind, asked as the app asks them.
  { question: 'request' },
  { wait: 500 },
  { capture: 'question-request', caption: 'A site’s request stands beside the address of its page, which stays in use; the address is marked while it is up' },
  { question: 'offer' },
  { wait: 500 },
  { capture: 'question-offer', caption: 'An offer (a password to save): the same place, the keyboard on the plain yes' },
  { question: 'destroy' },
  { wait: 500 },
  { capture: 'question-destroy', caption: 'Before something is lost: beside its row, the window held and lightly dimmed, the deed warm, the keyboard on Cancel' },
  { question: 'notice' },
  { wait: 500 },
  { capture: 'question-notice', caption: 'What has no place comes to the middle of the window' },
  { question: null },
  { wait: 300 },
  { command: 'find' },
  // Typed into the field, as a person does: searched past it, the field stood empty beside its count.
  { wait: 300 },
  { type: 'documentation' },
  { wait: 600 },
  { capture: 'find', caption: 'Find in page (⌘F) with match count' },
  { terminal: true },
  { wait: 1800 },
  { write: `cd ${repo} && clear && ls src\r` },
  { wait: 900 },
  { capture: 'terminal', caption: 'Terminal item (node-pty + xterm.js); paths are ⌘-clickable' },
  { layout: 'columns' },
  { wait: 1200 },
  { capture: 'columns', caption: 'Two columns: every pane carries a tile bar with its own back and forward, its address and its chips (zoom, sound, reader); a terminal’s bar says what its session does. The sidebar shows the panes as a Split group' },
  // Behind, so that the two columns stay (a page opened in front leaves the split), then dropped under the right one.
  { open: 'https://developer.mozilla.org/', background: true },
  { wait: 2500 },
  { insert: { pane: 1, zone: 'bottom', item: 'developer.mozilla.org' } },
  { wait: 1200 },
  { capture: 'layout-free', caption: 'Free split tree: any pane edge takes a drop, every divider (vertical or horizontal) drags; right-click a divider to flip or reset, drag it to the edge to close' },
  { layout: 'single' },
  { wait: 600 },
  // Pages found by their address: the places of the tabs shift with the scenes before (a bookmark of a terminal is skipped).
  { activateUrl: 'developer.mozilla.org' },
  { wait: 300 },
  { bookmark: null },
  { activate: 0 },
  { wait: 300 },
  { bookmark: 'Reading' },
  { activateUrl: 'developer.mozilla.org' },
  { wait: 300 },
  { bookmark: 'Reading/Papers' },
  { layout: 'columns' },
  { wait: 800 },
  { split: { name: 'Docs + Terminal', favorite: true, folder: 'Research' } },
  { activate: 0 },
  { wait: 300 },
  { group: [0], name: 'Later', collapsed: true },
  { wait: 900 },
  { capture: 'splits-folders-bookmarks', caption: 'Sidebar, top to bottom: the strip of spaces; the open space’s favorites; its pinned rows, folders and tabs; its Bookmarks card at the bottom, as tall as the tabs leave it (nested folders Reading › Papers; dropping a tab there moves it, ⌥ copies). A split is an entry like a tab (named, collapsible, draggable as one, inside the folder “Research”, saved as the favorite tile with the layout glyph)' },
  { click: '.bookmarks-head .manage' },
  { wait: 600 },
  { capture: 'bookmarks', caption: 'Bookmarks drawer (⇧⌘B or the card’s manage button): beside the page, which stays in use. Folders above, the folder’s pages below; drag rows between folders' },
  { click: '.bookmarks-head .manage' },
  { wait: 300 },
  { command: 'toggle-focus' },
  { wait: 600 },
  { capture: 'focus', caption: 'Focus mode (⇧⌘↩): one pane for a moment, the layout kept; the group header shows the state' },
  { command: 'toggle-focus' },
  { wait: 400 },
  { layout: 'single' },
  { capture: 'editor-find', caption: 'Editor: find and replace in the file. The bar counts the matches and says which one the cursor is at; under the text, where the cursor is and what kind of file this is' },
  { press: 'Escape' },
  { wait: 300 },
  { command: 'new-file' },
  { wait: 600 },
  { type: 'notes/idea.md' },
  { wait: 300 },
  { capture: 'editor-new-file', caption: 'Editor: a new file is named in the tree, beside the file in front; a path of names makes the folders on the way (the tour leaves it at the name)' },
  { press: 'Escape' },
  { wait: 600 },
  // A file of code: coloured and indented as its kind. Then the names in it, and a picture.
  { editor: repo, file: 'src/shared/indent.ts' },
  { wait: 1500 },
  { capture: 'editor-code', caption: 'Editor: a file is coloured and indented as its kind, told from its name. Hairlines show how deep each line stands; under the text, the indentation and the language, each a button to choose another' },
  { command: 'go-to-symbol' },
  { wait: 600 },
  { capture: 'editor-symbols', caption: 'Editor: the functions and types of the file in front, to go to by a few letters of a name' },
  { press: 'Escape' },
  { wait: 400 },
  { editor: repo, file: 'assets/icon-512.png' },
  { wait: 1200 },
  { capture: 'editor-picture', caption: 'Editor: a picture is shown in the text’s place, with its size under it; it is never written' },
  { editor: repo, file: 'src/shared/indent.ts' },
  { wait: 1200 },
  { layout: 'grid' },
  { wait: 1500 },
  { capture: 'grid', caption: '2×2 grid: a terminal and web pages' },
  { layout: 'single' },
  { wait: 400 },
  { palette: '', mode: 'new' },
  { wait: 1200 },
  { capture: 'palette', caption: 'Command palette: favorites, history, splits, commands' },
  { palette: '12*3', mode: 'new' },
  { wait: 900 },
  { capture: 'palette-calc', caption: 'Palette: arithmetic answers inline; engine prefixes (g, ddg…), suggestions, ⇥ completes a site' },
  { command: 'focus-content' },
  { agent: `FAKE_AGENT_TITLE='Claude Code' node ${standIn} ${JSON.stringify(standInAnswer)}`, title: 'Claude Code' },
  { wait: 2200 },
  { reply: 'What does the diff change?' },
  { wait: 500 },
  { activate: 0 },
  // It works for a moment, answers, and two quiet seconds later the strip rises by itself.
  { wait: 5200 },
  { capture: 'reply', caption: 'Reply strip: an AI answered out of view (here a stand-in under the name claude). What it said and a reply field rise under the page; the strip leaves after ten seconds and ⌘J brings it back' },
  // A long answer, and a click on the strip's words: the strip opens upward into a sheet with
  // the whole turn. The stage gives way; the field stays where it is.
  { click: '.replybar .reply' },
  { type: 'long' },
  { press: 'Enter' },
  { wait: 5600 },
  { click: '.replybar .line' },
  { wait: 900 },
  { capture: 'reply-sheet', caption: 'Reply strip, opened: a click on its words (or ⇧⌘J) opens it upward into a sheet with the whole turn: what was asked, what the AI did, and all that it said. The page gives way, the field stays where it is; Esc folds it' },
  // A reply typed under the sheet makes it ask with a menu: the strip is one row again, the choices take the field's place.
  { click: '.replybar .reply' },
  { type: 'ask' },
  { press: 'Enter' },
  { wait: 5200 },
  { capture: 'reply-menu', caption: 'Reply strip: the AI asks with a menu. Its choices are buttons (the highlighted one is what Enter confirms); a number or the arrow keys are pressed for you' },
  { click: '.replybar button[title="Dismiss"]' },
  { wait: 300 },
  { command: 'toggle-agents' },
  { wait: 800 },
  { capture: 'sessions', caption: 'Sessions drawer (⇧⌘A): beside the page, which gets narrower and stays in use. Start from a preset or a command in a chosen folder; sessions grouped by state, each with its last lines and a reply field' },
  { command: 'toggle-agents' },
  { command: 'toggle-wall' },
  { wait: 1400 },
  { capture: 'wall', caption: 'Wall (⌃⌘A): every live session as a tile, its own terminal in small (nothing is resized for the look). An AI is answered from its tile, a menu it shows becomes buttons; ↩ or a click opens a session where it lives' },
  { command: 'toggle-wall' },
  { wait: 300 },
  { command: 'toggle-history' },
  { wait: 800 },
  { capture: 'history', caption: 'History drawer (⌘Y): grouped by day, filter, Clear… (last hour / today / 7 days / all), Archived tab. An entry opens on the stage beside it' },
  { command: 'toggle-history' },
  { command: 'toggle-settings' },
  { wait: 800 },
  { capture: 'settings', caption: 'Settings · General: search engine, suggestions while typing (off until asked for), favorites import, downloads, startup, archive, sleep, default zoom' },
  { click: '.settings-nav .nav-item:nth-child(2)' },
  { wait: 400 },
  { capture: 'settings-appearance', caption: 'Settings · Appearance: light or dark; the colours of the space in front (a main colour from a palette of vivid and pale ones, or any colour, and the accent, notification and undo colours made from it, each Auto or set by hand); how much shows through the glass; UI scale' },
  { click: '.settings-nav .nav-item:nth-child(3)' },
  { wait: 600 },
  { capture: 'settings-privacy', caption: 'Settings · Privacy: tracker blocking with filter lists, clear browsing data, remembered site permissions' },
  { click: '.settings-nav .nav-item:nth-child(4)' },
  { wait: 600 },
  { capture: 'settings-passwords', caption: 'Settings · Passwords: Keychain-encrypted local store, copy, delete, add with a generator' },
  { click: '.settings-nav .nav-item:nth-child(5)' },
  { wait: 400 },
  { capture: 'settings-notifications', caption: 'Settings · Notifications: agent finished, terminal bell, Dock badge' },
  { click: '.settings-nav .nav-item:nth-child(6)' },
  { wait: 400 },
  { capture: 'settings-terminal', caption: 'Settings · Terminal: live preview, font, size, colours, cursor, scrollback, copy on select. The terminal is the window\'s glass, in the colours of the space' },
  { click: '.settings-nav .nav-item:nth-child(8)' },
  { wait: 400 },
  { capture: 'settings-presets', caption: 'Settings · Presets: agent preset table' },
  { click: '.settings-nav .nav-item:nth-child(9)' },
  { wait: 400 },
  { capture: 'settings-memory', caption: 'Settings · Memory: notes Mozel keeps for every agent, every project’s and each one’s; each agent is handed the summaries when it starts. You keep, change and forget' },
  { click: '.settings-nav .nav-item:nth-child(10)' },
  { wait: 400 },
  { capture: 'settings-extensions', caption: 'Settings · Extensions: unpacked extensions with permissions, enable switch, add flow' },
  { click: '.settings-nav .nav-item:nth-child(11)' },
  { wait: 400 },
  { capture: 'settings-shortcuts', caption: 'Settings · Shortcuts: every command with its keys. A click on a key waits for the new one; nothing else in the window names a key' },
  { click: '.settings-nav .nav-item:nth-child(1)' },
  { command: 'toggle-settings' },
  { open: 'https://en.wikipedia.org/wiki/Monochrome' },
  { wait: 4000 },
  { command: 'toggle-reader' },
  { wait: 1500 },
  { capture: 'reader', caption: 'Reader view: extracted article with reading typography; chip in the address pill, palette command, context menu' },
  { command: 'toggle-reader' },
  { url: 'localhost:9' },
  { wait: 2000 },
  { capture: 'error', caption: 'Load error card with retry' },
  // The spaces and what their sessions do, what a space keeps, the rail, and colours.
  { space: { name: 'Research', colour: '#3a7a52' } },
  { open: 'https://example.com/' },
  { wait: 2500 },
  { favorite: true },
  { bookmark: 'Sources' },
  { terminal: true },
  { wait: 1800 },
  { write: 'sleep 4; echo done\r' },
  { wait: 300 },
  { activateSpace: 0 },
  { activate: 0 },
  { wait: 900 },
  { capture: 'spaces', caption: 'Spaces: discs in one row under the address field. The open one is the pill with its name; a mark on a disc says what its sessions do (the pulse: at work; the amber one: waits for you). What stands under the strip is the open space’s own: its favorites (the first tile is the one kept in every space), its tabs, its bookmarks. A click on a disc, ⌥⌘← →, or two fingers sideways go to another space. Nothing in the sidebar wears a label: a disc is a space (the empty one makes the next), tiles are favorites, the card under the ribbon holds bookmarks, a plus at the end of the tabs opens one' },
  { command: 'toggle-sidebar' },
  // The session in Research finishes meanwhile and goes quiet out of view.
  { wait: 6500 },
  { capture: 'hidden', caption: 'Folded (⌘S, ⇧⌘S, ⌃⌘S, or its button): the sidebar is away whole. The page has the whole width and keeps its top; its own bar says where it is; the left edge brings the sidebar out' },
  { command: 'find' },
  { wait: 300 },
  { type: 'example' },
  { wait: 600 },
  { capture: 'hidden-find', caption: 'Folded, ⌘F: the find bar stands at the end of the page’s bar; nothing comes out' },
  { press: 'Escape' },
  { command: 'toggle-sidebar' },
  { wait: 300 },
  { activateSpace: 1 },
  { wait: 900 },
  { capture: 'space-colour', caption: 'A space with a colour of its own (Forest): the whole chrome is made from it while the space is open. Its favorites and its bookmarks are its own; the first tile is the one kept in every space' },
  { spaceColour: 1 },
  { wait: 500 },
  { capture: 'space-palette', caption: 'A space’s menu › Colour… (or a click on the open space’s disc): the palette under the strip. Vivid colours carry white text, pale ones ink; “Gives” shows the three tiers of text on the sidebar it makes' },
  { press: 'Escape' },
  { activateSpace: 0 },
  { colour: '#a8475e' },
  { command: 'toggle-settings' },
  { click: '.settings-nav .nav-item:nth-child(2)' },
  { wait: 700 },
  { capture: 'settings-colour', caption: 'Settings · Appearance with a main colour (Rose): one pick, and text, lines and states are worked out with their contrast kept' },
  { colour: '#f4d35e' },
  { wait: 600 },
  { capture: 'settings-colour-pale', caption: 'A pale main colour (Saffron) for the space in front: the glass is dyed with it, deep by night and pale by day, and the colours of meaning are worked out again (Auto)' },
  { click: '.settings-nav .nav-item:nth-child(1)' },
  { command: 'toggle-settings' },
  { wait: 400 },
  { capture: 'colour-pale', caption: 'Browsing with the pale colour' },
  { colour: null },
  { wait: 300 },
];

export const lightTour = [{ theme: 'light' }, { wait: 800 }, ...tour.filter((s) => !('theme' in s)), { theme: 'system' }];

export function run(steps, dir, profile) {
  return new Promise((resolve, reject) => {
    const child = spawn('npx', ['electron', '.'], {
      cwd: root,
      // An agent log of its own: what Claude Code does on this machine meanwhile stays out of the pictures.
      env: { ...process.env, MOZEL_DEV: '1', MOZEL_SMOKE_DIR: dir, MOZEL_SMOKE_STEPS: JSON.stringify(steps), MOZEL_USER_DATA: profile, MOZEL_AGENT_LOG_DIR: path.join(profile, 'agent-log') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    const debug = process.env.SCREENS_DEBUG === '1';
    child.stdout.on('data', (d) => {
      log += d;
      if (debug) process.stderr.write(d);
    });
    child.stderr.on('data', (d) => {
      log += d;
      if (debug) process.stderr.write(d);
    });
    const timer = setTimeout(() => child.kill('SIGTERM'), 240_000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(log);
      else reject(new Error(`electron exited with ${code}\n${log.slice(-2000)}`));
    });
  });
}

/** AppKit's "reopen windows?" alert after a killed run would block the launch (see e2e/helpers.ts). */
export function prepare() {
  mkdirSync(path.dirname(standIn), { recursive: true });
  if (!existsSync(standIn)) symlinkSync(path.join(root, 'e2e', 'fixtures', 'fake-agent.mjs'), standIn);
  if (process.platform !== 'darwin') return;
  try {
    execFileSync('defaults', ['write', 'com.github.Electron', 'ApplePersistenceIgnoreState', '-bool', 'YES'], { stdio: 'ignore' });
  } catch {
    /* best effort */
  }
}
