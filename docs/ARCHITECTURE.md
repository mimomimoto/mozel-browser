# Mozel — architecture

How Mozel is put together, for somebody about to change it. The reasons for its security rules are in
[SECURITY.md](SECURITY.md).

## 1. Process model

```
┌──────────────────────────────── main process (Node + Electron) ─────────────────────────────────┐
│ AppState (spaces, items)   TabManager (WebContentsViews)   PtyManager (node-pty, scrollback)      │
│ IpcRouter (validate + sender check)   policy (navigation, permissions, downloads)                 │
│ links to T3 Code and Orca   board files   store (userData JSON)   menu / shortcuts                │
└──────────┬───────────────────────────────┬──────────────────────────────────┬────────────────────┘
           │ contextBridge (typed, narrow) │ no preload, no IPC               │ child processes
┌──────────▼──────────────┐    ┌───────────▼───────────────┐      ┌───────────▼──────────────────┐
│ chrome renderer          │    │ web tab renderers          │      │ terminals: the user's shell   │
│ mozel://app (sandboxed)   │    │ one WebContentsView each   │      │ owned by PtyManager           │
│ the window: sidebars,    │    │ session persist:web        │      │ outlive their view            │
│ terminals, boards; one   │    │ or private-<id>            │      │                               │
│ more per conversation    │    │                            │      │                               │
└──────────────────────────┘    └────────────────────────────┘      └──────────────────────────────┘
```

- **Main owns the state.** Every change goes through `AppState` (`src/main/state.ts`) and ends in one snapshot sent to the
  windows' pages, which draw from it.
- **A window's page** is the chrome renderer: `mozel://app/index.html`, from the app bundle through a protocol that exists on
  the chrome session only. That session is in memory, so what the page must remember is kept by main.
- **A conversation** on the stage is a page of the chrome's own in a process of its own, laid over its pane as a web page is
  (section 7): however long it is and however fast its agent writes, the window's page goes on drawing the tabs.
- **Web tabs** are `WebContentsView`s laid over the page's content area. They have no preload of Mozel's and no IPC. A native
  view always paints over the page under it, so whatever must stand over a web page is a view or a window of its own: the
  command palette (`src/main/overlay.ts`), questions (`src/main/ask-view.ts`), a sidebar that peeks
  (`src/main/sheet-window.ts`), the list under a login field (`src/main/fill-view.ts`).
- **Terminals** are PTYs in main; the page only draws them (xterm.js) and sends keys. A session outlives its view and ends
  with the app, or lives on in tmux where the user asked for that.
- Every renderer is sandboxed (`app.enableSandbox()`).

## 2. Source layout

```
src/
  main/        the main process (entry: index.ts)
    app.ts     the start: sessions, windows, state, hosts; then app/ wires the rest
    app/       one module per area, each taking what it needs as one typed object: the IPC
               handlers (ipc-*.ts), menus, windows, tabs and pages, hosts and agents, tasks
    state*.ts  AppState in layers: core, library (bookmarks, favorites), tabs, splits, folders;
               state-file.ts reads the file back
    tabs.ts    TabManager: a view per web item, navigation events into the state
    policy.ts, permissions.ts, sessions.ts, security.ts   what may load where, answers per site,
               the sessions and their hardening
    asker.ts, ask-view.ts   every question Mozel puts ("Questions")
    pty.ts     PtyManager; foreground.ts: which program holds a terminal
    extensions.ts, extension-*.ts, request-path.ts, native-hosts.ts   extensions
    webauthn.ts, key-*.ts, fido/   security keys, with their PIN
    passwords.ts, cards.ts, autofill.ts   the sealed stores and what a page is offered
    t3/, orca/, host-kit/   the links to T3 Code and Orca, and what a host link is made of
    door.ts, mozel-bridge.ts, agent-browser.ts   Mozel's tools for the hosts' agents
    git.ts, git-write.ts, tasks.ts, hosts.ts, pull-request.ts and the other git hosts
    agent/     conversations of no host kept in the profile (read only), the one-shot asks of a host,
               and the environment of the user's login shell
  preload/     chrome.ts: invoke and on, over an allowlist; extension-world.ts: Mozel's part in an
               extension's own world
  own-rules/   Mozel's own request rules, as an extension without code
  renderer/    the interface: plain TypeScript, no framework
    app.ts, store.ts, side-shapes.ts   the page, its state, the two sidebars' shapes
    components/  the surfaces; the large ones hand each part to a module of its own
               (sidebar-*.ts, conversation-*.ts, settings-*.ts, review-*.ts, composer-*.ts)
    lib/       drawing helpers without state of the app
    styles/    tokens.css (the palettes), material.css (what the chrome is made of), one per surface
    *.html     the pages: the window's, the palette's, the questions', a sheet's, and so on
  shared/      used on both sides, without Electron or Node: ipc.ts (every channel, its types and
               schemas), the rules worth a test of their own, and the hosts' protocols as pure
               translators
scripts/       build, package, release, notices, icons
packaging/     entitlements, licence texts
tests/         unit tests (node:test) and the stand-ins they use
```

Logic without Electron belongs in `src/shared/` or in a pure module of `src/main/`, where it can be tested.

## 3. Data

- A **space** holds items (tabs) in an order, with splits and folders. An **item** is a web page, a terminal, a board, a
  conversation or a project's page (`src/shared/ipc.ts`). A terminal item is a view of a session; a board item names its file;
  a conversation item names its thread at the host.
- Favorites and bookmarks belong to a space; a favorite without one stands in every space.
- Kept in the profile folder: `state.json` (windows, spaces, items), `settings.json`, `history.json`, `permissions.json`,
  `passwords.json` and `cards.json` (sealed), the hosts' links (sealed), `tab-ways.json` (Back and Forward and the place in
  each page, written at a quit), `host-drafts.json` (words written to a host and not sent),
  `agents-list.json` (what of the hosts stands in the right sidebar, and what is archived there). Files are written whole, 0600.
  Nothing of a private space is in any of them.

## 4. IPC

- `src/shared/ipc.ts` declares every channel with its types and the schema of its payload; the preload forwards only those.
- Handlers are registered through `IpcRouter` (`src/main/ipc.ts`), which checks the sender, then the payload, and only then
  calls them. The router stands before the first window: its page loads while main still reads its files, and a call whose
  handler is not there yet waits until all of them are.
- Terminal output is sent in batches of about 16 ms.

## 5. Views and layout

- The page measures its panes and sends their rectangles; main places the web views and the conversations' pages there. In a
  split each pane shows its item; Settings covers the stage, and main hides the views for it.
- **Drawers** (sessions, history, a review) narrow the stage; nothing of the page stands under them.
- **The sidebars** are pinned, hidden, or out for a moment (`src/renderer/side-shapes.ts`). A window can be as small as
  400 × 300 (`src/shared/window-size.ts`): where a pinned sidebar would leave the stage less than 360 px it folds by itself,
  the projects before the tabs, and comes back with the room.
- **A peek** is a child window over the stage that boots the sidebar's own component (`src/renderer/sheet.ts`); the pages under
  it are neither moved nor resized. Main alone decides when it goes, by the system's pointer.
- **A page's address** has a fixed place in the pane's bar: its start follows from the bar's width alone.
- **Focus mode**: the top row goes and comes back while the pointer is at the window's top edge (`src/main/top-reveal.ts`).
- Terminals fit to their pane once it has arrived at its size, never on the way.

### Questions

Every question goes through one place (`src/main/asker.ts`; the card's place: `src/shared/ask.ts`). Nothing calls
`window.confirm` or `dialog.showMessageBox`.

- A question says what it is about (a page's address, a tab's row, a pane, the window). The page answers where that stands and
  goes on answering while it moves; main puts the card beside it. The view covers the window while the question holds it (when
  something would be lost), and only the card otherwise.
- One per window. A site's question shows only while its page is in view; the tab's row carries a mark until then.
- An answer is taken from the view the question is up in, and only if it is one of its answers.
- Chromium wants a page's `beforeunload` answered at once, and a card is answered later: the page is kept for now, and the
  leaving is done again on "Leave" (`TabManager`, at `intents`).

## 6. Terminals

- A terminal is the user's login shell. A session keeps 1 MiB of output, so that a view attached later can replay it.
- It is busy while output reaches the screen, and quiet two seconds after. Before it is told as quiet, main looks which
  program holds it (`src/main/foreground.ts`): a known agent's command line is named, a shell at its prompt is nobody.
- When an agent in a terminal has answered out of view, a strip offers its last words and a reply. What it said is read from
  the screen (`src/shared/excerpt.ts`), by rules made from real screens (`tests/fixtures/real-screens.json`).

## 7. Conversations

- `src/shared/agent.ts` is the model: a thread of turns and entries, and `reduceThread`, the one reducer both sides apply.
- A host link (`src/main/t3/link.ts`, `src/main/orca/link.ts`) turns its host's protocol into events of that model through a
  pure translator (`src/shared/t3-thread.ts`, `src/shared/orca-thread.ts`), and the page's acts into the host's commands.
  `AgentHost` in `src/shared/agent-hosts.ts` is what a host can do; the page offers only that.
- **The right sidebar is the user's own list** (`src/main/app/host-list.ts`, `src/main/kept-list.ts`): the projects,
  conversations and bots taken in from the hosts or begun in Mozel. What is made in a host's own window does not appear by
  itself. A row put away here goes to Mozel's Archived and stays at its host as it was: none of the list's steps sends a
  host a command.
- **Each conversation on a stage is a page and a process of its own** (`src/renderer/conversation-view.ts`), which
  `src/main/conversation-views.ts` lays over its pane. The window's page says where it stands and asks things of it by name
  (`src/shared/conversation-pane.ts`); what is said in it goes from main to that page alone, never to the window's.
- Main keeps the pages of the conversations on screen, of the two shown last, and of those with unsent work. One it lets go of
  leaves its words, its place and what was unfolded, and is drawn from them again.
- A long conversation draws its newest 40 turns and more as the reader goes up. Pictures are read near the view and held as
  copies made for their room.
- What agents do is drawn in the window's page as far as it shows there: a row's mark when its state changes, not for each
  word; the timeline above the stage in a twentieth of the page's time at most (`src/renderer/lib/unhurried.ts`).

## 8. Boards

A board tab draws the one `.board` file its item names (`src/renderer/components/board-pane.ts`): read whole, written whole
400 ms after a change and before the tab, the window or the app goes, and read again when something else changed it. A
Markdown companion is written beside it. An agent's drawing arrives as operations (`src/shared/board-ai.ts`) and is laid out by
Mozel.

## 9. Build and tooling

- `scripts/build.mjs` bundles main, the preloads and the pages with esbuild into `dist/`.
- `tsc --noEmit` checks everything with one strict config. Imports name their `.ts` files, so that Node runs the tests as they
  are.
- No interface framework, state library or schema library: few dependencies, full control of the CSP, a fast start.
- `MOZEL_USER_DATA=<folder>` gives a run a profile of its own. From source, `MOZEL_SMOKE_DIR` with `MOZEL_SMOKE_STEPS` runs
  scripted steps, takes pictures and quits; `npm run package:smoke` starts a packaged build once that way.
- `npm test` runs every test in a temp folder of its own and removes it (`scripts/test-tmp.mjs`);
  `npm test -- tests/<name>.test.ts` runs one.

## 10. Theming

- Colours are custom properties on the root (`src/renderer/styles/tokens.css`), light and dark. A main colour replaces them:
  `buildScheme` (`src/shared/scheme.ts`) makes a whole palette from it, moving text colours until they read.
- Every palette, made by hand or generated, is held to one contrast table (`tests/helpers/contrast-policy.ts`).
- How the window was left and its colours reach a page as process arguments, so that its first frame is right.
- What the chrome is made of (flat colour or glass) is `src/shared/material.ts` and `src/renderer/styles/material.css`.
- Changes driven by the keyboard do not animate, and motion respects Reduce Motion (`src/renderer/lib/motion.ts`).
- When a folder in a sidebar folds or a tab closes, what stands under it moves as one sheet: `src/shared/list-glide.ts`
  works the way out from places alone, `src/renderer/lib/list-glide.ts` draws it, also what has already left the list.
