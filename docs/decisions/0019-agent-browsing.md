# 0019. Agent browsing: an address is enough, and a page is read whole and driven by lasting refs

Date: 2026-12-02 · Status: accepted and built · Builds on decision 0018 (Mozel's MCP server, its browser tools and the
agent's cursor) and signing in inside a lent tab.

## Question

Reported 2026-12-02, with a picture of a T3 conversation driving kiro.dev in a lent tab, where the agent said "the menu
items are outside the snapshot's range, so I'll read the links directly", "`browser_evaluate` is not available on this
connection", and took 1 m 25 s and 8 tools to open a hamburger menu and look at its items. The requirement: an agent
given a site's address and an instruction should simply do it; driving pages was far too clumsy. Existing tools and
skills for this were to be researched so that agents can operate pages smoothly, and the design was to be worked out
from the likely scenarios, judged by whether each gives the person using Mozel the best experience.

## Why it was slow (measured)

- **The snapshot stopped at 400 lines from the top of the page**, not at the viewport: `SNAPSHOT_LINES = 400`,
  `SNAPSHOT_CHARS = 24,000`. kiro.dev at the width of a tab beside a conversation (640 px) has 3,780 elements; the old
  script, run in Chrome on the live page, gave 400 lines (16 KB) and "more", before and after pressing "Main Navigation"
  ([expanded=true]): the opened menu never came into it. Its last line said "scroll, or wait for less", and scrolling
  changes nothing, since the walk always starts at the top.
- **`browser_evaluate` was refused** to T3's and Orca's agents in words ("not available yet"): Mozel had no card to ask in
  a T3 conversation (decision 0015 D2.5). Decision 0018 made a card in the middle of the window, which can ask.
- **Every action answered "Take a snapshot to see what changed"**: a press cost two calls, and each snapshot was the
  whole (cut) page again.
- **Refs were renumbered at every snapshot** and lost at every page, so after visiting one menu item the agent had to
  find the menu again (7 calls an item on a short page, 63 for nine).
- Also measured on the local test site (e2e/fixtures/browse-site.mjs): a list (`select`) could not be chosen (a fill
  typed into it), frames were not read at all, a press under a cookie wall landed on the wall and said nothing, and
  `page_read` (the reader view) dropped two of five prices (a `dl`, a labelled `div`).

## What the best tools do (read from their sources, 2026-12-02)

| Tool | Snapshot | Refs | After an action | Waiting | Notes |
| --- | --- | --- | --- | --- | --- |
| Playwright MCP (microsoft/playwright-mcp; code in playwright-core `tools/backend`) | `ariaSnapshot({mode:'ai'})`: the whole document, YAML `- button "Menu" [ref=e12]`, open shadow roots, iframes inline with `f1e3` refs; `target`, `depth`; `browser_find` | kept on the element (`_ariaRef`) while role and name stay | the full snapshot, with Page, Modal state (dialog, file chooser), tabs; an incremental mode added 2025-12 and removed 2026-03 | the requests the action began, `load` on navigation (10 s), then settle | `browser_fill_form`, `browser_select_option`, `browser_hover`; refs must come from the latest snapshot |
| Chrome DevTools MCP | `take_snapshot` (Puppeteer's accessibility tree, iframes included) | `loaderId_backendNodeId`: the same while the document lives | opt-in snapshot; outcome (navigated, dialog) | 100 ms for a navigation to start, 3 s for it; then DOM quiet 100 ms, 3 s at most | "ALWAYS prefer fill_form" |
| Vercel agent-browser | `getFullAXTree` plus cursor-interactive elements (`cursor:pointer`, `onclick`, `tabindex`); `-i` interactive only, `-c`, `-d`, `-s` scope | survive same-document changes; a ref of an unloaded document is refused | `--delta`: changed lines, full on navigation or a large change | wait for the specific thing; never `networkidle` as a general wait | a click "fails instead of reporting false success when hidden, disabled, off-screen, or covered" |
| browser-use (0.x; 1.0) | 0.x: indexed DOM within the viewport ± 1000 px and "N pages below"; 1.0: the whole AX tree in page order, `*` marks new ids, 3,000 characters, 80 % head + 20 % tail | `backendNodeId` (1.0) | one line (`navigated` / `page changed` / `no change`) and the state | no DOM change for 80 ms, requests younger than 1.5 s, 800 ms cap | hit test; "Target covered by [id] role name; nothing was clicked" |
| Stagehand | AX tree with XPath maps (`frame-backendNodeId`) | per frame | `observe` returns actions to replay | — | act/extract/observe; cached actions |
| Claude in Chrome / computer use | `read_page` (interactive or all, a ref scope), `find`, `get_page_text`; screenshots only when needed | — | — | — | sign-ins and captchas go to the user; confirm consequential actions |
| OpenAI Operator / ChatGPT agent | screenshots | — | — | — | takeover for logins and payments (nothing captured while the user types), confirmations, watch mode |
| Skills (anthropics/skills `webapp-testing`, lackeyjb/playwright-skill, Playwright's CLI skill) | reconnaissance, then action; snapshot then act by ref; `find` instead of reading all | | | auto-waiting, not fixed sleeps | |

What makes them fast and reliable: one snapshot of the whole page with refs for what can be acted on; refs that last;
actions that answer with the new state (or what changed) and wait for the page by events, not sleeps; scroll into view
and a hit test before a press, with a clear refusal when covered; frames and shadow roots inline; a cheap way to read
one part or find words; screenshots only when asked.

## Decision

### D1. An address is enough: `browser_open`

A window tool of decision 0018's set, policy **site**: asks in Mozel's card ("Let <conversation> open a page to work
in?", the address in full, "(a new tab beside the conversation, in a profile of its own, without your sign-ins)"; Don't
Allow first; **Allow for This Conversation** covers further pages of the same host only, never arranging the window;
**Open Page**). On a yes: a tab made empty, lent to the conversation and held (dialogs, file pickers), then sent to the
address in the conversation's own profile; beside the conversation in a split where the user is looking at it or just
said yes, else behind. It answers with the tab's id and the page, read whole. Six lent tabs at most; `browser_close` takes
one of the conversation's own away without asking. The instructions, `mozel://guide` (version 2) and the hidden first
line say so. Weighed: the whole site (its registrable domain: a subdomain would not ask again, but that needs a list of public
suffixes Mozel does not carry, and a shared host suffix would cover every user's pages under it) against the host (with
its port; a subdomain asks again): the host, the safer;
no allowance at all (a card for each of five shops: the guide says to navigate in one tab instead, which needs none).

### D2. A page read whole, with lasting refs (`main/page-tool.ts`, `shared/page-snapshot.ts`)

One page-side function sent as its source into Mozel's isolated world (and, for a frame of another site, into a world
made for it through the protocol). The composed tree in order: landmarks, dialogs (a modal one alone), headings, words
(read as sentences), every element that can be acted on, `cursor:pointer` boxes, a link's address, a list's options, a
field's value (a password as •••), states. Refs live on the element (a WeakMap) and are numbered on across the tab's
pages, so a ref of a page before is refused, never taken for another element. Options: `mode: interactive`, `within`,
`find`, `from`. Fitting: whole where it fits (24,000 characters), else without the words, else the first four fifths and
the last fifth (a drawer at the end of the body stays in sight) with the ref to go on from. Weighed: the protocol's
`Accessibility.getFullAXTree` (what Chrome DevTools MCP and agent-browser read: exact roles and names, but no
cursor-pointer boxes, a second pass for refs to DOM nodes, and the agent's protocol would have to be on for every read,
also while a sign-in is under way); a page-side walk is what the old tool did, needs no protocol for the page's own
frame, and was enough on kiro.dev (253 lines, 16 KB, 26 ms for the whole page).

### D3. Actions that wait and say what changed

Every action takes a look before it, acts, waits for the page to settle (a load it began, up to 10 s; the requests it
began, up to 3 s; no change to the document for 120 ms, 1.2 s at most), and answers with what changed: `+` lines that
came, `~` lines whose state changed, each under the lines it stands in, and how many went; the whole page where it led
to another or where most of it is new. A press first scrolls the element into view and hit-tests its middle (through
shadow roots and the site's own frames): under something else, nothing is pressed and the answer names what covers it
and the refs that clear it. `browser_fill` takes `fields` (a whole form: words, an option by its words, true or false);
`browser_hover` is new. Weighed: Playwright's full snapshot after every action (it dropped its diffs; but on a long page
that is 30 KB a press) against diffs (agent-browser, browser-use): diffs, with the whole page where they would not help.

### D4. Code in a page, asked every time

`browser_evaluate` for T3's and Orca's agents asks in the window's card, the code in full (4,000 characters at most),
every time, no allowance. It stays the rare tool: the guide says most of what it would read is in the snapshot.
`browser_upload` stays off for them (its checks of the conversation's files are Mozel's own conversations').

### D5. What stays

Take Over and Stop (decision 0018, D5; and the pause while a sign-in is under way); the cursor layer shows every press,
field, read and scroll; nothing of a private space; a lent tab's profile is the conversation's (in memory, or kept where
the user turned Keep Sign-ins on); no new port, no new package.

## Not done

- A diff of a frame of another site is read with the page, not alone; a frame inside such a frame is not read.
- Closed shadow roots, canvas apps and pages drawn as pictures are not read (`browser_screenshot` shows them).
- A real site was probed only with the snapshot script in Chrome (kiro.dev's home and its menu); no real site was driven
  by an agent. Real runs used the local test site (`e2e/fixtures/browse-site.mjs`).
- Windows and Linux: not run.
