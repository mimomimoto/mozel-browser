# Mozel — architecture

Status: v0.1 design (2026-11-08). Update this file when a decision changes it.

## 1. Process model

```
┌──────────────────────────────── main process (Node + Electron) ─────────────────────────────────┐
│ AppState (spaces, items)   TabManager (WebContentsViews)   PtyManager (node-pty, scrollback)      │
│ IpcRouter (validate + sender check)   SecurityPolicy (navigation, permissions, downloads)         │
│ Board files (read and written whole)   Store (userData JSON)   Menu / shortcuts                   │
└──────────┬───────────────────────────────┬──────────────────────────────────┬────────────────────┘
           │ contextBridge (typed, narrow) │ no preload, no IPC               │ child processes
┌──────────▼──────────────┐    ┌───────────▼───────────────┐      ┌───────────▼──────────────────┐
│ chrome renderer          │    │ web tab renderers          │      │ PTYs: zsh, claude, …          │
│ mozel://app (sandboxed)   │    │ one WebContentsView each   │      │ owned by PtyManager           │
│ sidebar, terminal (xterm)│    │ session persist:web        │      │ outlive their view            │
│ board (whiteboard), UI   │    │ or private-<n>             │      │                               │
└──────────────────────────┘    └────────────────────────────┘      └──────────────────────────────┘
```

- One `BrowserWindow` per profile (default, private). Its own `webContents` is the **chrome
  renderer**: the sidebar and every built-in tool. It loads `mozel://app/index.html` from the app
  bundle through a custom protocol registered **only on the chrome session**
  (`session.fromPartition('mozel-chrome')`, in memory). In memory also means that the chrome
  page's own storage is gone at quit: what the chrome must remember (how the sidebar was left)
  is kept by main (`settings.shell`, see "Theming").
- A second chrome-origin `WebContentsView`, the **overlay** (`mozel://app/overlay.html`), is
  transparent and sits above every tab view. It hosts the command palette (⌘T / ⌘L), because
  native child views always paint over the chrome page. Main shows and hides it.
- A third one, the **ask view** (`mozel://app/ask.html`), draws Mozel's questions ("Questions", under "Views and layout").
  The main window has one from the start; a window that holds a tab of its own gets one when
  something is first asked there. The chrome page, the overlay, the ask views and the strip of
  a little window are the trusted IPC senders.
- Each web tab is a `WebContentsView` added to `win.contentView`, positioned over the content area
  of the chrome page. Tabs have **no preload and no IPC**. They use `persist:web` (default profile)
  or `private-<n>` (private window, never written to disk). The web session does not know the
  `mozel:` scheme, so no web page can load or frame the chrome UI.
- Terminals are PTYs in the main process. The renderer only draws them (xterm.js) and sends
  keystrokes. A session survives closing its view (tmux-like detach) and dies with the app.
- `app.enableSandbox()` is on: every renderer is sandboxed, including the chrome one.

## 2. Source layout

```
src/
  main/           Electron main process (entry: index.ts)
    app.ts        lifecycle, single instance, sessions, protocol registration; start-up calls the
                  modules of app/ in order, and the IPC router checks that every channel has a handler
    app/          what start-up wires, one module each, each taking what it needs as one typed deps
                  object: the IPC handlers by area (ipc-*.ts), the menus (app-menu, sidebar-menus),
                  windows (window-making, window-lifecycle, windows-beside, closing), tabs and pages
                  (web-tabs, opening, page-chats), hosts and agents (host-links, agent-lending,
                  agent-browsing, send-to-agent), tasks (task-manager-setup, task-services), the
                  door's tools (door-tools), sign-ins and logins
    protocol.ts   mozel:// handler (bundle files only, CSP headers)
    window.ts     BrowserWindow controller: trusted senders, theme background
    overlay.ts    OverlayView: transparent WebContentsView for the command palette
    ask-view.ts   AskView: transparent WebContentsView that draws a question
    asker.ts      Asker: the questions that wait, which one a window shows, and where (no Electron in it)
    palette.ts    pure ranking of palette results (open items, history, commands, URL/search)
    history.ts    HistoryStore: visited pages (JSON, capped), search for palette and panel
    first-run.ts  FirstRun: whether a start shows the first-run sheet (setup.json, once; an ended Welcome's
                  welcome.json), the browsers and host apps found on this Mac, with what an import would bring
    state.ts      AppState: spaces and items; mutations; persistence hooks. Built in layers, each
                  extending the one before: state-core (fields, shared reads, the rules restored
                  before a state is shown), state-library (bookmarks, favorites, the pinboard),
                  state-tabs, state-splits, state-folders (folders, trays, project pages); the
                  state file and the migrations of older ones are state-file.ts
    tabs.ts       TabManager: WebContentsView per web item, navigation events → state
    security.ts   secure webPreferences, safety nets, what a packaged build refuses (debug switches)
    policy.ts     which address may load where: a tab, a frame inside a page, a popup (pure)
    permissions.ts  PermissionBroker: answers per site (permissions, links for other apps, popups)
    sessions.ts   session partitions and their hardening (web, private, chrome, service)
    passwords.ts, password-match.ts   the login store; which logins a page is offered (pure)
    webauthn.ts   the security-key card while a page waits for a key; when a key needs its PIN (which
                  Electron cannot ask for) it takes the request over: key-path.ts runs it, key-link.ts
                  reaches the key through the chrome page's WebHID, fido/ speaks CTAPHID and CTAP2
                  (cbor, ctaphid, pin-protocol, ctap2, client); shared/public-suffix.ts checks the
                  relying party
    unlock.ts, secret-clipboard.ts    proof before a password is copied (Touch ID); a copied
                  password leaves the clipboard after a minute (both pure)
    profile.ts    which profile folder a build uses: one that cannot read encrypted cookies
                  keeps out of a profile that holds them (pure)
    settings-import.ts  what an imported export may change in the settings (pure)
    git.ts        read-only status and diff for "Changes", and what a task changed against the
                  commit it started from; nothing the repository names is run
    git-write.ts  the Git that changes, for tasks only and on the user's click: worktree add
                  and remove, commit, merge, push, branch delete; runs as the folder's terminal
                  would (SECURITY.md)
    tasks.ts      TaskManager: the list of tasks in the profile, making one (worktree, files,
                  agent), its changes, commit, merge, push, putting it away
    pty.ts        PtyManager: node-pty sessions, scrollback ring buffer, status heuristics
    page-mirror.ts  small pictures of the page at the sidebar's edge, for a material that
                  mirrors it; nothing is taken otherwise
    pip.ts        picture in picture: the fixed scripts that look for a page's video and send it
                  out, and which frame's video goes
    extensions.ts ExtensionManager: unpacked folders and extensions of the Chrome Web Store
                  (fetched, verified, unpacked, added on the user's yes, updated), and those
                  brought over from another browser (copied or used in place; never updated)
    crx.ts, zip.ts  the store's file format verified, its archive unpacked with nothing trusted
    browser-extensions.ts, extension-copy.ts  another browser's extensions listed from its
                  profile, and the copy of one it installed (no links, bounded)
    store-fetch.ts  one bounded request, every redirect looked at
    extension-api.ts, extension-guard.ts  more of chrome.* from electron-chrome-extensions,
                  and the check every message to it passes first
    find-files.ts the files and folders of a conversation's folder, indexed and matched by a few
                  letters, for the composer's @ names (the editor's file service held this until
                  2026-11-25)
    board-chat.ts a board's own conversation
    ipc.ts        IpcRouter: registerInvoke/registerEvent with sender check + validation
    menu.ts       application menu, built from the table of commands and the keys in force
    store.ts      JSON persistence in app.getPath('userData'): whole files, 0600, a file that is
                  not JSON is moved aside
  preload/
    chrome.ts     contextBridge: invoke(channel, payload) / on(channel, cb), channel allowlist
  renderer/       chrome UI (vanilla TypeScript, no framework; see "Build and tooling")
    index.html, app.ts, styles/*.css, components/*.ts (sidebar, terminal, board-pane, agents, history;
                  the big surfaces keep composition and hand each part to a module of its own:
                  sidebar-*.ts, conversation-*.ts, settings-*.ts (one a section), task-review.ts
                  and review-*.ts (the review drawer), composer-*.ts (the desk's rows);
                  rail: the sidebar folded to icons; island: the address above the page while it
                  is folded; colour-palette: the main colour picker), lib/scheme.ts (applies a scheme),
                  lib/picture.ts (a copy of a part of the page that only looks like it: what
                  slides out when the sidebar goes to another space)
    overlay.html, overlay.ts   the command palette page (shares lib/ and tokens.css)
    ask.html, ask.ts           the page that draws a question (one card; it decides nothing)
    lib/ask.ts                 asking from the chrome page, and saying where a question's cause stands
  shared/
    ipc.ts        channel names, request/response/event types (single source of truth)
    ask.ts        a question, what it is about, who gets the keyboard, where its card stands (pure)
    languages.ts  the kinds of file Mozel knows, told from a name or a first line (pure; the
                  grammars are renderer/components/code-grammar.ts, for the review's diff)
    syntax-theme.ts  the colours of code: the terminal's, moved until they read on the surfaces
                  code stands on (pure; written to the page by renderer/lib/code-colours.ts)
    board.ts, board-ai.ts  a board's file and what an AI may draw on it
    material.ts   what the chrome is made of: flat colour or one of seven materials, what each
                  does, when the window is blurred behind (pure; the rules are
                  renderer/styles/material.css, the page's side renderer/lib/material.ts)
    webstore.ts   the Chrome Web Store as Mozel deals with it: which address is an extension's
                  page, what is asked of the update service, permissions in words (pure)
    commands.ts   the commands that carry a key, the keys they come with, what may be a key, and
                  which command answers to it after the user's choices (pure)
    validate.ts   tiny runtime schema library used by main for every payload
    url.ts        address-bar input → URL or search; display helpers
    colour.ts     sRGB, OKLCH, WCAG contrast, and moving a colour until it reads (ensureContrast)
    contrast-policy.ts  which text may stand on which surface (the table tests and generator share)
    scheme.ts     a whole colour scheme from one main colour (buildScheme), the palette's presets
    swipe.ts      a sideways swipe read from wheel events: one step for a swipe and its tail
    tasks.ts      a task and its rules: its name and branch from a prompt, where it stands
                  (never stored), a .worktreeinclude's patterns, a host's page for a branch (pure)
tests/            node:test unit tests for shared/ and pure main logic
docs/             ARCHITECTURE, SECURITY, RELEASE, PROTOCOLS, release notes
```

## 3. Data model

```ts
Space      { id, name, colour: '#rrggbb' | null, itemIds: string[], activeItemId: string | null,
             projectRoot: string | null, layout: PaneLayout | null }
PaneLayout { kind: 'columns'|'rows'|'triple'|'grid', itemIds: string[] (one per pane), ratio }
Scene      { id, name, layout, ratio, slots: SceneSlot[] }   // re-creatable: url / preset+cwd / root+file
Favorite   { id, url, title, favicon, spaceId: string | null }   // null: kept in every space
Bookmark   { id, url, title, favicon, folder: 'Work/Docs' | null, spaceId }
Item       = WebItem | TerminalItem | BoardItem | AgentItem | ProjectItem
WebItem    { kind:'web', id, url, title, favicon (data: URL or null), pinned,
             loading, canGoBack, canGoForward }
TerminalItem { kind:'terminal', id, sessionId, title, presetId, cwd }
BoardItem  { kind:'board', id, path, title, pinned, boardChat? }   // a .board file, drawn by board-pane.ts
PtySession { id, kind:'shell'|'agent', presetId, title, cwd, command, args, pid,
             status:'running'|'idle'|'exited', exitCode, lastOutputAt, lastLine, attached }
```

- The main process owns the state. Every mutation goes through `AppState` and emits one
  `state:update` snapshot to the chrome renderer, which re-renders lists from it. Terminal and
  board DOM instances are keyed by item id, mounted into whichever pane shows them (or parked in
  a hidden element), and never recreated by a re-render.
- Layouts: `AppState.setLayout(kind, itemIds)` fills missing panes from the active item outwards;
  the renderer's `Stage` computes pane rectangles (`paneRects`) and reports web-pane rectangles
  with `layout:panes`, which `TabManager.setPanes` applies to the native views. Scenes
  (`saveScene` / `applyScene`) capture and re-create arrangements; `applyScene` reuses matching
  items in the space before creating new ones.
- A space keeps its own favorites and bookmarks (`spaceId`). A favorite
  without a space is kept in every space and stands first in every space's row. The snapshot
  carries what the open space shows (`favorites`, `bookmarks`, `collapsedFolders`), and so do
  the palette, the rail and the drawer; main's lists, folders, folds and index-based moves all
  count within one space. `favorite:space`, `bookmark:space` and `bookmark:folder-space` give
  something to another space; a removed space leaves its favorites to the space beside it and
  its bookmarks to a folder there that bears its name. A favorite borrows the live title and
  favicon of a tab showing its URL. Closed web and board items go on a reopen stack (⇧⌘T).
- The sidebar shows one space: the strip of discs chooses it, and the page under the strip
  (favorites, tabs, bookmarks) is drawn for it. When the pointer asked for another space on
  the strip, the page that was there stays for 240 ms as a picture of itself (`lib/picture.ts`:
  a copy in a closed shadow tree, styled by the page's rules as one constructed sheet, inert)
  and slides out while the new one slides in; a key, a menu or reduced motion switch at once.
  `shared/swipe.ts` turns the wheel events of two fingers moving sideways into steps.
- A `TerminalItem` is a *view* of a `PtySession`. Closing the item detaches; the session stays in
  the Sessions drawer until killed or exited. Several items may not attach to one session (v0.1).
- Persistence: `state.json` (spaces and all items), `permissions.json` (per-site decisions:
  permissions, tabs a page opens by itself, links for other apps),
  `settings.json` (theme, the main colour, the door's and Mozel's tools' switches, and `shell`: the
  sidebar's shape and width, the bookmarks card, whether every favorite shows), `history.json` (visited pages, capped at
  5000). Terminal items are restored as fresh login shells in their old `cwd` (agent commands are
  not re-launched); private-window state is never written.

## 4. IPC contract

- Single source of truth: `src/shared/ipc.ts` declares every channel with its request, response, and
  event payload types. The preload only forwards channels that appear there.
- Renderer → main: `window.mozel.invoke(channel, payload)` (`ipcRenderer.invoke`). Main → renderer:
  `window.mozel.on(channel, cb)` (`ipcRenderer.on`, event object stripped).
- Every handler is registered through `IpcRouter.handle(channel, schema, fn)`, which
  1. checks that `event.sender` is a registered chrome `webContents` and that
     `event.senderFrame.url` starts with `mozel://app/`;
  2. validates the payload against the schema from `validate.ts`;
  3. only then calls `fn`. Failures are logged and rejected; nothing is retried.
- Terminal output is batched (≈16 ms) per session before `term:data` is sent.

## 5. Views and layout

- The chrome page measures its content area with a `ResizeObserver` and sends `layout:bounds`.
  Main applies it to the active web view (`setBounds`, `setBorderRadius` when available).
- Exactly one web view is visible at a time: the active item if it is a web item; otherwise all
  web views are hidden and the chrome page shows the terminal, the board, or the empty state in
  the same area. (In a split, each pane that holds a web item shows its view: `layout:panes`.)
- Native child views always paint above the chrome page, so **nothing in the content area may be
  an HTML overlay in the chrome page**: downloads, status URL, and the find bar live in the
  sidebar. The command palette and the questions are the exceptions: each lives in a transparent
  view of its own (`overlay.ts`, `ask-view.ts`), re-added on top of the tab views when it is shown.

### Questions

Every question Mozel puts goes through one place (`main/asker.ts`; the card's placement:
`shared/ask.ts`). Nothing in the app calls `window.confirm` or `dialog.showMessageBox`.

- **Who asks.** The chrome page asks its own (`lib/ask.ts`: `ask`, `confirmed` → `ask:open`,
  which resolves with the answer). Main asks the rest: a site's request and a link for another
  app (the broker's `prompt` and `promptExternal`), "Leave this page?", several lines pasted
  into a terminal, a password copied without Touch ID, a space removed, an export imported, the
  two notices of a start.
- **Where.** A question says what it is about (`About`: the address of a tab's page, a tab's
  row, a pane, a space's disc, an element the chrome page keeps under a name, or the window).
  Main asks the chrome page where that stands (`ask:locate`); the chrome page answers
  (`ask:located`) and goes on answering every frame in which it moved, until `ask:release`.
  The ask page draws the card and says how large it came out (`ask:measured`); `placeCard`
  (shared, pure) puts it beside the sidebar or the rail level with its cause, under a button
  (above it where there is no room), over a pane, or in the middle; main sets the view's bounds
  and tells the page where the card is in them (`ask:place`).
- **How much the view covers.** The whole window while the question holds it (something would
  be lost, a guard, anything in the middle). The card and the room for its notch and shadow
  otherwise, so the page around it keeps the pointer and the keyboard; the shadow fades out at
  the view's edge.
- **Which one shows.** One per window. One that holds the window before a site's; a site's
  only while its page is in view (the active item or a pane of the shown split). A tab in a
  window of its own is asked about in that window, in the middle. The palette stands above a
  site's request and gives way to a question that holds the window. The tabs whose question
  is not on screen are named to the chrome page (`ask:waiting`): their rows, their space's
  disc and their icons on the rail carry the mark of what waits.
- **The answer** comes from the ask page (`ask:answer`) and is taken only from the view the
  question is up in, and only if it is one of the question's own answers.
- **"Leave this page?"** Chromium wants the answer to a page's `beforeunload` at once
  (`will-prevent-unload` cannot wait), and the card is answered later. So the page is kept for
  now and the leaving is done again on "Leave" (`TabManager`, the comment at `intents`): what
  the app started (a load, a reload, a step in the history, a close) is remembered and
  repeated; what the page started (a link, a script, a form) is let past the page's question
  and held where the navigation shows itself (`will-frame-navigate`, which names where it
  goes), then loaded from there. Measured on Electron 45.3.1 for a link, `location.assign`,
  `location.href`, `location.reload()`, a form (get and post), `history.back()` and `go()`,
  `window.open(…, '_self')`, a timer, a frame that navigates the top and a frame that is
  navigated. Two things differ from a browser: a form that posts is loaded again as a plain
  visit, and a page that closes itself (`window.close()`) while it asks to be kept is let go
  (its tab closes with it, and "Reopen Closed Tab" brings the address back).
- What opens beside or over the stage is `store.panel` (`renderer/store.ts`). Sessions, History
  and Bookmarks are **drawers**: a column at the right of the stage (`.stage-row`), which gets
  narrower; panes and native views stay (`isDrawer`). Settings and the Wall **cover** the stage
  (`covers`): the stage draws no panes and main hides the web views (`layout:panel`). A covering
  page closes when an item is asked for.
- In a split every pane carries a tile bar (`Stage.renderBar`): its own back and forward, its
  address (a click activates the pane and opens the palette on it), its chips; a terminal's bar
  shows its session's status. Native views begin 32 pt (plus the 1-pt ring) under the pane's
  top.
- The Wall (`components/wall.ts`) shows every live session as a tile. `TerminalHost.sync(…,
  miniature)` mounts each session's terminal into its tile and scales it with a CSS transform
  instead of fitting it: no PTY is resized. Replies go through `term:reply` as from the strip.
- Terminals follow their pane's size with three rules (`TerminalHost.fitVisible`): never fit
  into a box that has no size yet; while a pane glides to a new size, keep the size and fit
  once on arrival (`Stage.onSettled`); while the reply strip is up, hold (see "Terminal and
  agents").
- The sidebar has three shapes (`store.sidebarVisible`, `sidebarFold`): whole, folded to a 48-pt
  rail (`components/rail.ts`), or away. Folded or away, the strip above the stage carries an
  island (`components/island.ts`): back and forward, the active item's host and title, toasts
  and the address of the link under the pointer; the find bar is moved into the same strip
  (`Sidebar.placeFind`). A prompt unfolds the sidebar for as long as it is open. A peek (the
  pointer at the left or right edge) shows that sidebar until the pointer leaves, as a sheet in a
  frameless child window of its own over the stage (`main/sheet-window.ts`, a `BaseWindow`): the
  pinned sidebar brought over the page, against the window's edge and the whole height of the
  window, on the chrome window's glass with the sidebar's own layers. The pages under it are not
  touched: they go on drawing and playing, and show through the glass. Its window takes the first
  press (`acceptFirstMouse`). The sheet's page (`renderer/sheet.ts`, in a `WebContentsView` of
  the sidebar's full width) boots the sidebar's own component; the chrome page sends it its store
  (the parts that changed, while a sheet is out: `shared/sheet-mirror.ts`) and takes the actions
  it hands back as its own sidebar's. Its window widens from the window's edge in 160 ms and
  fades out where it stands in 120 ms, both on `--ease-out` and stepped from main
  (`PEEK_IN_MS`, `PEEK_OUT_MS`); the page is never resized by it, so it reads as a slide, never
  shows a stale picture, and never stands outside the window. (macOS's own frame animation took
  about 310 ms and held the main process for all of it.) Menus opened from a sheet stand on its
  window and hold it out until they close.
  Main reads the system's pointer while a sheet is out and folds it when the pointer leaves
  (`shared/sheet-geometry.ts`); something opened from it holds it out (`sheet:hold`). Only main
  decides: the chrome page's pointer events disagree with where the pointer is once a sheet's
  window lies over it (filmed, a move it reported at x 300 folded a sheet the pointer rested on,
  and the edge brought it again). The window
  buttons stay away during a peek: the sheet lies over them.
- Focus mode (the bar's button, View › Focus Mode, the palette): the window's top row goes and the
  stage rises to 8 pt from the window's top. Main reads the pointer while it is on
  (`main/top-reveal.ts`): at the window's top edge for about 80 ms the row comes back, the stage
  moving down under it as a whole (nothing is resized, the pages only move), and it goes when the
  pointer leaves it. A menu of the row, the palette, or the find bar open in it holds it out.
- `titleBarStyle: 'hiddenInset'`; the sidebar top is a drag region.

## 6. Terminal and agents

- `PtyManager.create({presetId, cwd})` spawns through node-pty (N-API prebuilt; no rebuild).
  Each session keeps a scrollback ring buffer (1 MiB of raw output) so a view can attach later and
  replay it (tmux-like).
- Status heuristic: `running` if output arrived within the last 2 s, otherwise `idle`; `exited` on
  exit. Only output that reaches the screen counts: OSC sequences (a window title that a waiting
  program keeps changing) do not. `lastLine` is the last non-empty output line with ANSI
  sequences stripped.
- Who holds the terminal (`PtySessionInfo.ai`): before a session is announced as idle, main asks
  `ps` for the terminal's foreground job
  (`main/foreground.ts`; through the tmux pane for persistent sessions). The shell at its prompt
  is nobody; a known AI CLI (`shared/ai-cli.ts`) is named, also one typed by hand into a plain
  shell; in a session started with a command of its own (the Sessions drawer's field) any program
  is the agent.
- Attention (renderer): a session that goes running → idle while its item is not in a visible pane
  is marked; the row's dot and the Agents dock badge show it until the item is viewed.
- Reply strip (renderer, `components/replybar.ts`): when an AI has answered out of view
  (`answered()` in `shared/session-status.ts`),
  or shows a menu when its terminal goes quiet (`wentQuiet()`), a strip under the stage quotes
  what it said and offers a reply. `shared/excerpt.ts` reads the session's xterm buffer: the last
  paragraph above the program's input area, or a menu with its choices and the highlighted one
  (rules made from screens of the real Claude Code and Codex, `tests/fixtures/real-screens.json`).
  `term:reply` types words as a paste (bracketed when the program asked for it; main follows
  DECSET 2004) and Enter 150 ms later as a key of its own; with `ai: true` main refuses when the
  shell prompt is what waits there. A choice is pressed with `term:write`: its number, or arrow
  keys and Enter.
- The sheet (renderer, `components/replybar.ts`): a click on the strip's words, or ⇧⌘J (`reply-read`),
  opens the strip upward into a card with the whole turn. `readTurn` in `shared/excerpt.ts`
  reads it from the user's own line down, out of the session's last 600 rows
  (`TerminalHost.transcript`: what has scrolled away, and which rows the terminal itself
  broke); the strip's own quote is read from 240 rows the same way. The strip tells the stage
  how much room it takes (`--reply-h` on `.content`) and with which timing its panes travel
  (`Stage.glide(timing)`; `Stage.layoutNow` lays out in the same frame), so the page's edge
  and the card's stay together.
- Terminal titles are passed on without the marks programs animate in front of them
  (`stableTitle` in `shared/ai-cli.ts`), and only when the words change.
- Bridges: the renderer registers an xterm link provider for file paths (`term:open-path` → main
  resolves against the session's cwd, reported through OSC 7 as `term:cwd`, and opens the file in
  the app the system has for it, `shell.openPath`); the web context menu offers "Paste into terminal" for a selection, which
  main sanitises and sends as `term:paste` for xterm's bracketed-paste-aware `paste()`.
- A terminal is always the user's login shell. The agents a task names are three, built in and not
  a setting (`AGENT_PRESETS` in `shared/ipc.ts`: `shell`, `claude`, `codex`). Commands come only
  from the user's typing in the chrome UI, never from web content.
- The Sessions drawer (the Agents button, ⇧⌘A) lists all sessions with status, cwd, and their
  last lines; actions: attach (opens or focuses a terminal item), a new login shell or a command
  typed into one, rename, kill.
  The Wall (⌃⌘A) shows the live ones at once (see "Views and layout").
- Tasks: work given to an agent in a
  project. `TaskManager` (main) makes a branch `mozel/<words>-<id>` and a worktree under
  `~/.mozel/worktrees/<project>/` (a profile named by `MOZEL_USER_DATA` keeps them inside
  itself, so tests never touch the user's), copies what `.worktreeinclude` names, writes the
  prompt to a file and starts the preset in a session whose environment names that file
  (`MOZEL_TASK_PROMPT`). The session gets a terminal tab at once, in the folder of its project
  (`TabGroup.root`, `State.projectGroup`): **the tab is the task**. There is no list of tasks
  in the window; the renderer keeps `UiState.tasks` only to know which tabs are tasks (their
  tile, the chip on their pane, their name, which is not replaced by the program's title).
  `components/tasks.ts` holds the two surfaces of their own: `TaskComposer` (panel `tasks`, a
  card on the stage) and `TaskReview` (panel `review`, a drawer that follows the task in
  front). Closing a task's tab goes through `putAway` in main: `TaskManager.archive`, with the
  question first when its work is nowhere else. At start a task adopts the session its tab
  was given (a shell in its folder), and a task without a tab gets one.
- Conversations: a task whose preset has a
  driver (`AgentPreset.driver`: `claude`, `codex`, `acp`) is not a terminal but an
  `AgentItem`, a tab whose pane shows a conversation drawn by Mozel.
  - `shared/agent.ts` is the model: `AgentThread` (turns, entries, requests, queue, the
    agent's list), `AgentEvent`, and `reduceThread`, the one pure reducer both the main
    process and the page apply. `blocksOf`, `blocksShown` and `summarizeWork` say what a page
    shows of a turn.
  - `shared/agent-claude.ts`, `agent-codex.ts`, `agent-acp.ts` are the three protocols as
    pure translators (frames in, events out); `main/agent/*-driver.ts` are the processes
    (`line-process.ts`, `rpc.ts`). A driver says what its agent cannot do
    (`AgentCapabilities`), and the page offers only what it can.
  - `main/agent/engine.ts` (`AgentEngine`) owns the threads: a file each in
    `<userData>/agents/`, events numbered and sent in bursts (`agent:event`), summaries for
    the sidebar (`agents:update`, only when what the window shows changed), queue and steer,
    stop, `rewind`, `fork`, `fresh`, and two checkpoints a turn
    (`main/agent/checkpoints.ts`, refs under `refs/mozel/checkpoints/`).
  - `renderer/lib/threads.ts` watches a thread (a gap in the numbers re-reads it);
    `components/conversation.ts` (`ConversationHost`, its parts in `conversation-*.ts`) draws it
    and keeps one instance a tab,
    parked when its tab is not on the stage; `components/threadstrip.ts` is the strip under
    the stage for a conversation that waits out of view.
  - A task's standing (`shared/tasks.ts` `taskStatus`) reads its thread when it has one, and
    `beadOfStatus` turns it into one of four marks, drawn on the row, on the project's head,
    in the review and in the conversation.

## 7. Boards (the editor until 2026-11-25)

- The editor (CodeMirror 6, a file tree, find, quick open, `FsService`) was removed on
  2026-11-25. A file Mozel names (a path in a
  terminal, a file link in a conversation, a review's or a wiki's file) opens in the app the
  system has for it (`shell.openPath`, resolved from the folder it was named from).
- A board is a tab of its own: `BoardItem { path }`, drawn by
  `components/board-pane.ts` (the board over a status line). The pane reads the file whole
  (`board:read`), hands the text to `components/board.ts`, writes the whole text 400 ms after each
  change and before the tab, the window or the app goes (`board:write`, `boards:keep`), keeps
  the file's own history for Undo and Redo, and reads the file again when main's watch of its
  folder says it changed (`board:changed`). Only the tab's own `.board` path is ever read or
  written; a companion `X.board.md` is written beside it with each save.
- A board's own conversation (`main/board-chat.ts`, `components/board-ai.ts`) hangs on the
  board tab (`BoardItem.boardChat`); its agent's drawing lands through the pane (`applyBoardOps`).

## 8. Build and tooling

- `esbuild` bundles three targets: `dist/main/index.cjs` (platform node, `electron` and `node-pty`
  external), `dist/preload/chrome.cjs` (single file, required by the sandbox), and
  `dist/renderer/app.js` + `app.css` (ESM, platform browser; CSS imported from TS). Static
  `index.html` is copied.
- `tsc --noEmit` typechecks everything with one strict config; source imports use explicit `.ts`
  extensions so that Node 26 can run the tests directly (`node --test`, native type stripping).
- No UI framework, no state library, no schema library: fewer dependencies, full CSP control, and
  fast startup. Revisit if the chrome UI outgrows plain DOM code.
- Scripts: `build`, `watch`, `dev` (build + launch with `MOZEL_DEV=1`), `typecheck`, `test`, `check`.
- Smoke runner (development only): `MOZEL_SMOKE_DIR=<dir> MOZEL_SMOKE_STEPS='[...]' MOZEL_USER_DATA=<profile>
  npx electron .` runs scripted steps (`open`, `url`, `terminal`, `write`, `command`,
  `activate`, `wait`, `capture`) and writes screenshots of the chrome page and the active tab, then quits.
  `npm run package:smoke` uses it to start a packaged build once.
- Lint (`eslint`) is a development dependency;
  packaging and flipping Electron's fuses are done by `scripts/package.mjs` (`docs/RELEASE.md`).

## 9. Theming

- CSS custom properties on `:root` (`styles/tokens.css`, shared by the chrome page, the overlay
  and little windows); a ramp (`--g0` … `--g10`) and semantic tokens (`--bg`, `--bg-elevated`,
  `--bg-hover`, `--fg`, `--fg-muted`, `--border`). Two hand-made palettes: Midnight (dark, the
  default) and Sunny under `prefers-color-scheme: light`, whose content surfaces are paper. The
  Theme setting (`system` / `light` / `dark`) is applied through `nativeTheme.themeSource`, which
  drives the chrome page, the overlay, and web pages alike. xterm and CodeMirror switch their
  palettes on the same media query.
- A main colour replaces the hand-made palettes. Main owns the choice
  (`schemeChoice()` in `app.ts`: the open space's `colour`, else `settings.colour`, with the
  accent the same way), passes it to every chrome page at creation as a process argument
  (`mozel.boot.scheme`) and announces changes with `scheme:changed`; it also sets the native
  window's background (`MainWindow.setColours`). Each page runs the same pure function,
  `buildScheme` in `shared/scheme.ts`, with its own light or dark and contrast preference, and
  writes the result on the root element (`lib/scheme.ts`): the chrome's tokens under their
  names, the paper's as `--paper-…`, and `--chrome-scheme` for `color-scheme`. Text tiers are
  moved until they meet `shared/contrast-policy.ts`; the same table is what the tests hold both
  the hand-made palettes and every generated scheme to.
- The colour of what waits for the user (`settings.attention`) travels with that
  choice. `buildScheme` makes `--attention` (the mark) and `--attention-ink` (the count written
  on it) from it; while the stylesheet's own palettes show, `builtinAttention` writes those
  properties alone, and nothing for amber.
- How the chrome was left travels the same way: `settings.shell` (the sidebar whole, folded or
  away; its width; the bookmarks card; the favorites folded to two rows or not) reaches the page
  as `mozel.boot.shell`, and the page reports changes with `shell:set`, which saves and announces
  nothing.
- Fonts: the system UI font; `SF Mono`/`Menlo` for the terminal and for code in a review.

## 10. Milestones

1. **Shell** (done): window, sidebar, spaces, web tabs, address bar, navigation, pinning,
   persistence, context menu, zoom, security policy (navigation, popups, permissions with a prompt,
   downloads with a list), menu and shortcuts.
2. **Terminal + Agents** (done): PTY sessions, xterm view, Agents panel with presets and status,
   restore after restart.
3. **Editor** (done 2026-11-08; removed 2026-11-25): folder root, tree, open/edit/save.
4. **Palette, find, history, theme** (done): overlay command palette, find in page, history store
   and panel, light theme, drag-reorder and move-to-space, eslint.
5. Next: split view, downloads folder setting, settings page, Claude Code hook integration,
   private windows, packaging with fuses and notarization.

## 11. Testing

- Unit: `npm test` (node:test over `shared/` and the pure parts of `main/`).
- Lint: `npm run lint` (eslint, type-aware).
- Temp folders: every run of `npm test` gets a folder of its own, `$TMPDIR/mzXX`, set as TMPDIR for the run and every
  process it starts (test files, shells and programs they launch), and removed when the run ends: passed, failed, or
  stopped with Ctrl-C (`scripts/test-tmp.mjs`). What the run left running that names the folder (a keeper a
  stopped test left behind) is stopped first. A run killed outright leaves its folder, and the next run removes it.
  `npm test -- tests/<name>.test.ts` runs only the files named, in a run folder too; a bare `node --test tests/<name>.test.ts`
  writes into the real $TMPDIR and leaves its folders there (196,313 entries had piled up by 2026-12-02). The
  folder's name stays four characters long: a test's tmux socket under it is 101 bytes of the 103 macOS allows.
