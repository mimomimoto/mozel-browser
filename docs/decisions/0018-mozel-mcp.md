# 0018. Mozel's MCP server: an agent knows what Mozel is and works its window

Date: 2026-12-02 · Status: accepted and built · Builds on decision 0015 D2 (the bridge for T3 Code's agents), the
browser tools with the driving mark, and the hidden context a conversation's first message can carry.

## Question

Requirement (2026-12-02): an agent run from Mozel should understand what Mozel is and be able to operate Mozel's window
properly; Mozel's MCP server should be designed so that an agent understands Mozel's features and can use them.

## What an agent gets today (the audit, read from the code of 2026-12-02)

| Who calls the door | How it is let in | What it is offered | What it is told about Mozel |
| --- | --- | --- | --- |
| An agent T3 Code runs (Claude Code, Codex) | The stdio bridge `mozel-mcp` (profile `door/`), registered by the user's press of Write in `~/.claude.json` (user scope) and `$CODEX_HOME/config.toml`; the bridge's key; the thread from `T3CODE_THREAD_ID` | The 16 `browser_*` tools, on tabs lent to its thread only; `browser_evaluate` and `browser_upload` refused in words | Nothing: tool descriptions speak of lent tabs only |
| An agent Orca runs | The same entries reach it where Orca's agents read the user's settings, but the bridge names no Orca chat | Listed, every call refused ("Mozel knows no T3 Code thread for this call") | Nothing. Orca's conversations cannot even lend a tab: `agent:lend-menu` is refused for them ("held by Orca") |
| A conversation of Mozel's own engine | A token per conversation (`Door.grant`) | `start_task`, `run_workflow`, tasks, secrets, terminals, team, browser | None granted any more (`door: () => null`) |
| An agent outside Mozel (the user's terminal, another program) | A key made in Settings, or a sign-in through the browser (both removed later: such an agent reaches Mozel through the bridge entry Mozel writes) | Read: `list_projects`, `list_tasks`, `read_task`; with Allow Tasks: `start_task`, `message_task` | Nothing beyond the descriptions |

The protocol itself (`shared/door.ts` `mcpReply`): `initialize` answers `capabilities: { tools: {} }` and
`serverInfo { name: 'mozel', title: 'Mozel', version: '1' }`, **no `instructions`**; no `resources/*`, no `prompts/*`; tools
have **no `title` and no `annotations`**; every parameter is a string (a width is `"1280"`). The first message of a
conversation Mozel starts carries no word of Mozel, except a quick chat's (what a quick chat is) and a page's or a
board's (the page or the board). Codex waits for an MCP tool for a short default time (T3 Code gives its own server
65 minutes, `CODEX_T3_MCP_TOOL_TIMEOUT_SEC` in T3's `CodexAdapterV2.ts`), and the bridge's `curl` waits 120 s.

What an agent can do: read and drive lent tabs. What it cannot: know what Mozel is, see what is open, open or show a
tab, arrange a split, show a sidebar, open a project's page, a board or the dashboard, run a command where the user
can watch it, or do any of it from Orca.

## Decision

### D1. Understanding: instructions, a guide, the state, and one hidden line

- **`instructions`** in `initialize` (MCP 2025-06-18 and later): what Mozel is and how its tools behave, in about 1,200
  characters (`MOZEL_INSTRUCTIONS`, `shared/mozel-mcp.ts`). An agent outside Mozel gets its own, shorter text about its
  tools (`OUTSIDE_INSTRUCTIONS`).
- **`mozel://guide`** (`text/markdown`, versioned: "Mozel guide, version 1"): the fuller map: the window, spaces, the
  four kinds of tab and the project pages, splits, the two sidebars, projects and their trays, boards, the dashboard,
  terminals, quick chats, the palette; how asking works; what is never told (private spaces, the user's history, the
  query of an address).
- **`mozel://state`** (`application/json`): what is open now in the window in use: its space, the spaces (not private
  ones), the sidebars, the tab in front, the tabs (id, kind, title, address, project, pinned, lent to you), the splits,
  the projects with their trays, the dashboard's widgets, and the caller's own conversation (id, title, host, project,
  lent tabs). The same JSON is the tool `state_read`, for clients that do not read resources.
- **One hidden line** with the first message of every conversation Mozel starts (the desk, a task, a quick chat, a
  page's and a board's first question): "This conversation runs inside Mozel …; read mozel://guide and mozel://state".
  To T3 Code it is a context record of kind `mozel-about` after the words (the mechanism and the place of a page's,
  a board's and a quick chat's hidden context); to Orca,
  which has no structured context, a fixed paragraph after the words. The bubble never shows it (`shownWords`).
  Mozel's own helper threads (`mozel:helper`) get none.

### D2. Operating: tools named by intent, each with a schema, a title and annotations

New tools (`WINDOW_TOOLS`), beside the `browser_*` tools that drive lent tabs (kept as they are: agents and the user's
own permission rules already name them):

| Tool | What | Parameters | readOnly | destructive | idempotent | openWorld | Asks |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `state_read` | What is open, as `mozel://state` | — | yes | — | yes | no | no |
| `tabs_list` | The space's tabs, one a line | — | yes | — | yes | no | no |
| `page_read` | A lent tab's page as text | `tab` | yes | — | yes | yes | no (lent tabs only) |
| `palette_search` | What the palette finds: tabs, splits, bookmarks, favorites, commands (never history) | `query` | yes | — | yes | no | no |
| `board_read` | A board as words (outline, Mermaid, JSON) | `board` | yes | — | yes | no | no |
| `tab_open` | Open an address in a new tab of the user's | `url`, `background?`, `beside?` | no | no | no | yes | yes |
| `tab_activate` | Show a tab | `tab` | no | no | yes | no | yes |
| `split_set` | Put tabs side by side | `tabs[]`, `layout?` | no | no | yes | no | yes |
| `sidebar_set` | Show or hide the left or the right sidebar | `side`, `shown` | no | no | yes | no | yes |
| `board_open` | Show a board, or make a new one | `board?` | no | no | no | no | yes |
| `board_edit` | Draw on a board (the board AI's operations) | `board`, `ops[]` | no | yes | no | no | yes |
| `dashboard_widget_add` | Add one of Mozel's widgets to the dashboard | `widget` | no | no | no | no | yes |
| `project_open` | Open a project's page | `project`, `page?` | no | no | yes | no | yes |
| `tab_close` | Close a tab | `tab` | no | yes | no | no | every time |
| `terminal_run` | Run a command in a new terminal where the user watches | `command`, `folder?` | no | yes | no | yes | every time |

Parameters have real JSON types (booleans, arrays, enums); the door also takes the strings older clients send. Every
tool of the door, old and new, now has `annotations` (MCP 2025-03-26 and later) and the new ones a `title`.

### D3. Asking: one card in Mozel's window

A tool that changes something asks with Mozel's own question card (`Asker`, `{ at: 'window' }`, kind `permission`):
"Let <conversation> open a tab?", the address or the command in full, who asks ("its agent in T3 Code"). Answers:
**Don't Allow** (the keyboard starts here), **Allow for This Conversation** (not offered for `tab_close` and
`terminal_run`), **Allow**. The call waits for the answer, at most 5 minutes. "For This Conversation" lasts until Mozel
quits or the tools are turned off, kept in memory only.

Guards against a stream of cards: one card at a time per conversation (a second change is refused while one waits);
three refusals within 10 minutes and that conversation's changes are refused, unasked, for 10 minutes; per conversation
and hour, 300 reads, 60 changes and 20 commands at most.

Pages: `page_read` and the `browser_*` tools act only on tabs the user lent (the driving mark stays). The user's
own tabs are never read: their titles and addresses are told, an address without its query and fragment (they may carry
a token). A private space is never described or changed: while the window shows one, every window tool says so.

Every change (allowed, refused, failed) is written to the Activity (the dashboard's ⋯ › Activity, kept 7 days in the
profile): "tab_open · example.com", for "Agent · <conversation>", how it ended.

### D4. Who gets the server

- **T3 Code's Claude Code and Codex**: as before, the user's press of Write puts `mozel` into the user's own settings;
  Codex's entry now says `tool_timeout_sec = 600` (a card may wait 5 minutes). T3 offers no way to give one thread a
  server (its `mcpOverrides` are its own server's), so the user scope stays the way in.
- **Orca's agents**: Orca injects `ORCA_AGENT_SESSION_ID` into each chat's agent (`agent-session-caller-env.js` in Orca's
  bundle: "Injected session identity resolves the orchestration caller"). The bridge reads it beside
  `T3CODE_THREAD_ID` (from its parent's environment where it was not handed on) and sends it as `X-Mozel-Orca-Session`;
  the door takes it as the conversation `orca-<id>` when Mozel's mirror of Orca lists that chat. A T3 thread wins where
  both are named. Orca's conversations can lend tabs now (the globe), as T3's can.
- **Agents outside Mozel**: their key or sign-in, their tools, unchanged; they get instructions about those tools.
  (Removed later: keys, sign-ins and their tools are gone, and the door answers the bridge and
  the conversations Mozel started only.)
- **Mozel's own engine's conversations**: none is given the door; unchanged.

The switch in Settings › Automation is now "Mozel’s tools for agents" (it was "Browser tools for T3 Code’s agents");
its setting is the same (`t3Browser`). It stands in Settings › Agents now, with the door's own switch first beside it:
the door listens only while that switch is open, and turning the tools on opens it with them.

### D5. The agent's cursor and a driven tab (added the same day)

Requirement: a cursor for each agent (several when several agents drive), so that what an agent is doing can be seen.
While an agent drives a lent tab, a transparent view of Mozel's own stands exactly over the page
(another process, the chrome's own page with no bridge, drawn by main): the agent's pointer in its team hue with its
name, gliding to what it presses before the press lands, a ring where it pressed, the field it types into outlined, what
it reads outlined for a moment, a scroll's way at the edge. Agents that drive at once wear hues apart. The view takes
the user's pointer over the page; the page never gets the keyboard while driven. The bar says "Claude is using this
page" with **Take Over** (the user has the page, the agent's tools wait, told so) and **Stop** (the lend ends). A new
page tool, `browser_scroll`, scrolls a page at a time. Options weighed for where to draw: in the page (a closed shadow
root in an isolated world: the page still lays it out, can cover it, and sees its size in its layout) or the chrome's
own page (native views paint over it); a view of its own is the one the page cannot reach.

## Options weighed

| | Chosen | Not chosen, and why |
| --- | --- | --- |
| Names | New `noun_verb` tools beside the kept `browser_*` | Renaming `browser_*` to `page_*`: breaks the user's allow rules (`mcp__mozel__browser_snapshot`) and agents' habits for no gain |
| Asking | Mozel's own card for every change, a per-conversation allowance for arranging | Trusting the host's approval: a host in full access asks nothing; the door's rule is that what comes through it asks |
| Where the card stands | The middle of the window (`at: 'window'`), as a sign-in's | In the conversation: T3's threads have no request of Mozel's own to draw (decision 0015 D2.5 is not built) |
| The user's tabs | Titles and addresses (no query), no page text | Reading any tab: it is the user's signed-in page |
| Stateless MCP 2026-07-28 | Not now: every client of today begins with `initialize` | Building it doubles the protocol surface without a client to use it |

## Not built (said, not decided)

- A card of Mozel's inside a T3 conversation for a change (the window's card stands in the middle instead).
- `browser_evaluate` and `browser_upload` for T3's and Orca's agents (unchanged: they ask, and the card would be the
  window's; left for a separate decision).
- Running a palette command, settings changes, spaces, bookmarks and favorites changes, closing a split, a dashboard
  widget made by an AI.
- Notifications of a changed state (`notifications/resources/updated`): the door has no stream.
- Lending a terminal to T3's or Orca's agents (`terminal_run` opens a new one instead).
