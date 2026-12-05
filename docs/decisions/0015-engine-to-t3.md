# 0015. Every feature on T3 Code's threads and projects: Mozel's own engine moved aside

Date: 2026-11-23 · Status: accepted the same day (see "Answers to the open points"; a paper design: T3 was read,
nothing was run; every "not tried" below is such) ·
Supersedes what decisions 0006, 0007, 0009, 0010 and 0012 say of Mozel's own engine; reverses
decision 0014's points 8 (the page's conversation stays on the engine) and 9 (the engine stays as it is).

T3 Code was read from its source (`github.com/pingdotgg/t3code`, version 0.1.11, commit 9d35540a; `…/` below means its repository root; read only).
Mozel was read on its development branches of 2026-11-23. The inventory this design answers
(45 features, 137 files, the profile's data, the tests, T3's counterpart of each) was made the same day; its ids
(A1…F21) are used below so that the two can be read side by side.

## Answers to the open points (2026-11-23)

- **Go ahead as designed**, with the items under "Not possible as asked" taken in the closest form offered there.
- **The scopes may widen** to `source-control:write` and `diagnostics:read`; never `settings:write` or
  `providers:manage`.
- **The door reaches every agent T3 runs, not only Claude Code and Codex**: T3 can run more agents than those two, and
  every one of them should be able to use the door. T3 has no setting that hands an
  extra MCP server to all its providers (`packages/contracts/src/settings.ts` names none; it injects only its own MCP
  server, `apps/server/src/mcp/`, and bridges it to ACP agents over stdio, `AcpMcpStdioBridge.ts`). So D2 below is
  widened: Mozel reads the providers T3 has enabled (`subscribeServerConfig`, `config.providers`) and, on the user's
  press in Settings, adds the door's `mozel mcp` bridge to **each enabled provider program's own MCP configuration**
  (Claude Code, Codex, OpenCode, Cursor, Gemini/Antigravity, ACP agents… each in its own file and form), with the diff
  shown and a backup kept; when T3 enables another provider, Settings says so and offers the same press. Where a
  provider program has no MCP configuration of its own, Settings says that agent cannot use the door.

## Question

On 2026-11-23, after the T3 link (decision 0014) was proven against a real T3 Code, the requirement was to remove
Mozel's own agent engine, with these answers to the questions it raised:

- **D1** The page's own conversation runs as **T3 threads without a project**, settled in T3 when the
  page's tab closes.
- **D2** The door (Mozel's MCP server, lent tabs and terminals) is **rebuilt for T3's agents**: browser tools T3's
  agents can use, asking the user in Mozel's window as before. Not removed.
- **D3** The engine's conversations and the old worktree in the profile may be deleted (handled apart; not here).
- **D4** Every feature T3 has no counterpart for **stays, works from Mozel, and is in sync with T3**: the Score, a
  project's pages, team talk, issue rules, cron schedules, workflows written by an agent, project variables, the wiki,
  the task board, evals.
- Not asked, taken as recommended: one-shot asks in the editor and the terminal (`src/main/agent/once.ts`) stay;
  Windows and Linux go through T3 too (T3 ships for all three, `…/README.md:44,59-68`).

So: what does each feature become when its unit of work is a T3 thread or a T3 project, where does its data live,
what does Mozel listen to so that both apps see one state, what of Mozel's code is kept, in what order is it built
with the build green at each step, and what cannot be done the way it was asked.

## Decision

1. **One unit of work: a T3 thread, in a T3 project.** A conversation, a task, a child of a lead, a scheduled run, a
   workflow's phase, an eval's case and a page's question are each a T3 thread (`orchestration.launchThread`,
   `…/packages/contracts/src/orchestrationV2.ts:4123-4143`), with the worktree and branch T3 gives it
   (`workspaceStrategy`: `root`, `existing_worktree`, `worktree {baseRef, branch?}`, :761-784; T3's own path and
   branch names, `…/apps/server/src/vcs/GitVcsDriverCore.ts:5834-5875`, `…/apps/server/src/orchestration-v2/ThreadLaunchService.ts:637-654`).
   Mozel makes no task, worktree, branch or thread file of its own. A project is T3's project (`projectId`,
   `workspaceRoot`; `…/packages/contracts/src/orchestrationProject.ts:8-30`).
2. **One truth where T3 has the idea.** Scheduled tasks, workflows T3 itself knows (Claude's), issues and their
   links, pull requests and their links, worktrees, tags, pins, settle, snooze, archive, delete, fork, model, mode,
   title, visits: Mozel reads them from T3's shell and thread streams and writes them with T3's commands, never a copy
   of its own. So a schedule made in Mozel is in T3's Scheduled tasks page, and one made in T3 is in Mozel's.
3. **Mozel's side store, keyed by T3's ids, where T3 has nothing.** Score notes, wiki pages, board columns, evals,
   project variables, team talk, issue rules, cron lines, Mozel's workflows: one file per kind under
   `<userData>/t3-side/` (`src/main/t3/side.ts`, new), every row keyed by T3's `threadId` (T3's own uuid, never
   Mozel's `t3-` prefix) or `projectId`, and followed through T3's shell stream: a row's thread archived, settled,
   deleted or re-homed in T3 moves or marks the row the same way (section "How the side store follows T3"). A thread has no
   free-form field an outside app could write to (`OrchestrationV2AppThread`, `orchestrationV2.ts:480-567`; the only
   free strings are the title and tags, `thread.tag.set`, :3399-3405), so these cannot live in T3; they live in Mozel
   and **follow** T3's threads. T3's own clients will not show them (said plainly in "Not possible as asked").
4. **The T3 link is the one agent path.** `src/main/t3/link.ts`, `shared/t3-thread.ts`, `shared/t3-shell.ts`, the
   reducer and view (`shared/agent.ts`, `renderer/components/conversation.ts`) stay as decision 0014 built them and as
   feat/t3-input (the composer) and feat/t3-main (settle, snooze, pin, archive, delete, fork, mark unread, auto-settle)
   extend them. The IPC intercept (`src/main/app.ts` 6862–6913) becomes the router of every `agent:*` call
   (no fall-through to an engine). What was `tasks.create` in main (schedules, issue rules, evals, the door's hook and
   `start_task`, `childTask`, `project:review-pull`, the pickup: `app.ts` 1969, 6245, 1945, 2451, 2644, 2069–2077,
   7594, 2173) becomes one call, `t3.launch` (`link.ts:830`), widened with `projectId`, `context`, `title`, the
   branch to base on and `creationSource`.
5. **The door is rebuilt as a tool server for T3's agents (D2).** T3's agents reach it the way T3 reaches its own
   agents' MCP servers: through the user's own agent configuration (Claude Code's user, project and local MCP settings,
   `…/apps/server/src/provider/Drivers/ClaudeAdapterV2.ts:5812-5836`; Codex's `config.toml`, whose other servers T3
   leaves in place, `…/apps/server/src/provider/Drivers/CodexAdapterV2.ts:1671`; T3 itself writes none of these). Mozel
   never edits those files by itself: a step in Settings › Agents (Automation’s until 2026-11-28) shows the exact lines and writes them on the
   user's press (or copies them). The thread a call belongs to is read from `T3CODE_THREAD_ID`, which T3 sets in the
   environment of the Claude CLI (`ClaudeAdapterV2.ts:1590-1602`), of Codex's shells and stdio MCP servers
   (`CodexAdapterV2.ts:1655-1667`) and of ACP agents (`…/packages/provider-acp/src/server/adapter.ts:1094-1105`): so the
   door is reached through a **stdio bridge** (planned as `mozel mcp`, a command of the mozel command; built as `main/mozel-bridge.ts`) that carries the
   thread id to the door, and the door checks it against T3's shell before it acts. The question card for a tool that
   asks (typing in a terminal, uploading, running JavaScript) is drawn in that T3 thread's conversation, as Mozel's own
   request, never sent to T3. See "D2" below.
6. **A page's own conversation is a T3 thread in T3's "No project" (D1).** `projects.ensureScratch` once
   (`…/packages/contracts/src/rpc.ts:478,1642-1646`), then `launchThread` in that project with the page as T3's own
   **SnapShot** attachment (a picture of the page whose `source` carries the app's name, the window's title and the
   page's accessible text, `…/packages/contracts/src/chatAttachment.ts:129-151`): T3's clients show it as a SnapShot
   chip, the agent reads the text. Settled (`thread.settle`) when the tab goes; deleted when the tab asked nothing or
   was private. See "D1" below.
7. **Mozel's own git stays for what T3 does only through a host.** T3 has no local merge of a branch into its base
   (its git button commits, pushes and opens a PR, `git.runStackedAction`; the merge is the host's); Mozel keeps its
   merge, take-back and commit-of-part on the thread's checkout (`worktreePath ?? workspaceRoot`, both on this Mac),
   in the review surface it has (`renderer/components/tasks.ts` TaskReview), keyed by the thread. It never removes a
   worktree T3 made (T3's `vcs.removeWorktree`, on the user's press, with `source-control:write`).
8. **The link asks T3 for the scopes the features need, once, as a step the user takes.** Today
   `orchestration:read orchestration:operate` (decision 0014, point 2). D4 needs `source-control:write` (issues and PR
   actions, worktrees) and `diagnostics:read` (usage); T3 never widens a grant (`…/packages/contracts/src/auth.ts:102`),
   so Settings › Agents › T3 Code shows what each scope is for and asks the user to pair again. Nothing is asked for
   that no feature uses; `settings:write` and `providers:manage` are never asked for.
9. **Nothing of T3's is changed behind the user.** Every write to T3 is a command sent on the user's press, a schedule
   the user made, a rule the user wrote, or an agent's tool call the user allowed; T3's settings and the agents' own
   configuration are the user's to change, in T3 or by a step in Mozel's window the user approves (decision 0014,
   point 10, holds).
10. **The engine, its drivers, the keeper, approvals' reach, tasks, hosts and the old door are moved aside**
    (removed from the source tree), last, after every feature above runs on T3 and its tests pass on the T3
    stand-in and once against a real T3.

## What Mozel keeps, and what is written

Kept as it is (decision 0014): the socket and pairing (`main/t3/client.ts`, `auth.ts`), the link
(`link.ts`: the shell subscription at 340–420, `keepLine`, `threads()`, `summaries()`, `tasks()`, `view()`, `send`,
`interrupt`, `answer`, `configure`, `rename`, `settle`, `archive`, `seen`, `draft`, `queued`, `turnFiles`,
`turnDiff`, `launch`, `working()`), the translation (`shared/t3-thread.ts`: a T3 run is a Mozel turn, `turnOf(runId)`
at 135, checkpoints at 203), the row facts (`shared/t3-shell.ts`: `T3Line` 58–87, `T3Project` 19–31, `taskOfLine`
224–252, `summaryOfLine`), the sidebar's rows (`app.ts` `syncT3Items` 3056–3096, `t3Tasks` 1764), the intercept
(6862–6913), the stand-in (`e2e/fixtures/t3-fake.mjs`, built from `tests/fixtures/t3/frames-*.jsonl`) and the two
specs (`e2e/t3-link.spec.ts`, `e2e/t3-real.spec.ts`), the figures (E3; since replaced by the ball of `renderer/lib/pixel-ball.ts`), the conversation
view and everything of group F in the inventory marked keep.

Written anew (the whole of what this decision adds; sizes are estimates from the files named):

| Module | What | Size |
| --- | --- | --- |
| `main/t3/link.ts` widened | `launch` takes `{ projectId?, root?, text, context?, attachments?, title?, generateTitle?, instanceId?, model?, access?, plan?, workspace: { type: 'root' \| 'worktree', baseRef?, branch? } \| { type: 'existing_worktree', worktreePath } , creationSource }`; new calls `fork`, `rollback`, `mergeBack`, `tag`, `snooze`, `pin`, `delete`, `unarchive`, `visit` (feat/t3-main has most), `linkIssue`, `linkPullRequest`, `modelSelection`, `dispatchFrom(senderThreadId)`, `family(threadId)`, `search`, `scheduledTasks.*`, `issues.*`, `pullRequests.*`, `ensureScratch`, `createFromThread`, `usage`; a second subscription `scheduledTasks.subscribe`; `transcript(threadId)` over HTTP | about 600 lines |
| `main/t3/side.ts` (new) | The side store: one JSON file per kind under `<userData>/t3-side/`, rows keyed by T3 ids, the follow rules of "How the side store follows T3" applied on every `thread.updated` / `thread.removed` / `project.updated` / `project.removed` the link hears (`link.ts` 340–420 calls `side.heard(line, before)`) | about 400 lines |
| `t3/door.ts` in `main/` (planned; as built, the door stayed in `main/door.ts`) | The tool server of D2: `/mcp` on 127.0.0.1, the key check, the thread check against the shell, the tools of "D2", the question card | about 500 lines, taking `agent-browser.ts`, `terminal-lend.ts`, `recordings.ts`, `uploads.ts` as they are |
| `shared/t3-door.ts` (new) | The tool list and schemas (from `shared/door.ts` 253–284, 369–416, 289–304, 163–189, 469–478), the bridge's wire | about 300 lines |
| `mozel mcp` (planned in the mozel command, `mozel-command.ts`, since removed; built as `main/mozel-bridge.ts`) | The stdio bridge: JSON-RPC on stdin/stdout → the door over HTTP, with `T3CODE_THREAD_ID` as a header | about 120 lines |
| `t3/page-chat.ts` in `main/` (planned to replace `main/page-chat.ts`, which stayed) | "D1" | about 200 lines |
| `t3/schedules.ts` in `main/` (planned; `main/schedules.ts` stayed), `issue-rules.ts`, `workflows.ts`, `evals.ts`, `team.ts`, `score.ts`, `wiki.ts`, `board.ts`, `variables.ts` | Each feature of D4 re-based: what it reads of T3, what it writes to T3, what it keeps beside | each 150–400 lines, mostly moved from the files of the same name |
| `renderer` | New words only where the engine's left a hole (the card's agent list from T3's providers; "Open in T3 Code" where T3 holds a surface); the project pages redrawn from T3's rows | about 800 lines changed, no new surface |
| `e2e/fixtures/t3-fake.mjs` | `scheduledTasks.*`, `issues.*`, `pullRequests.*`, `projects.*`, `getThreadFamily`, `searchThreads`, `thread.fork` and `thread.tag.set` in `dispatchCommand`, a second project, the scratch project, `/api/orchestration/threads/:id/transcript`, a stand-in `claude` that calls the door through `mozel mcp` | about 500 lines |

## How the side store follows T3

The one clock is T3's shell stream (`orchestration.subscribeShell`, items `snapshot`, `thread.updated {location}`,
`thread.removed {location}`, `project.updated`, `project.removed`, `synchronized`; `orchestrationV2.ts:2547-2585`), which
the link already reads (`link.ts` 340–420). What arrives per action (read from T3's reducer and shell stream,
`…/apps/server/src/orchestration-v2/Orchestrator.ts:5538-5586`, `ShellStream.ts:799-820`):

| In T3 | Shell item | Side rows keyed by that thread | Side rows keyed by its project |
| --- | --- | --- | --- |
| Created or launched (also a fork: `thread.fork` makes a new thread with `lineage.parentThreadId`, `relationshipToParent: fork`, `orchestrationV2.ts:175-180`; also a subagent) | `thread.updated` active | None yet; the Score draws the line from the shell row; a fork's line branches from `lineage.parentThreadId` | — |
| Settled / unsettled (`settledOverride`, `settledAt`) | `thread.updated` | Kept; the board moves it to Done unless a column was set by hand; the Score keeps the line, greyed | — |
| Snoozed / woken | `thread.updated` | Kept | — |
| Archived (`thread.archive`) | `thread.removed {location: active}` then `thread.updated {location: archive}` | Kept, hidden where T3 hides the thread (the board, the team's chat, the evals' cell say "archived"); come back with `thread.unarchive` | — |
| Deleted (`thread.delete`) | `thread.removed` in its list, no update follows | Marked `gone` with the thread's last title and the time; shown nowhere but in the Score (a line that ends with "deleted in T3 Code") and kept 30 days in the file, then dropped at the next load (data of a thread that no longer exists; not a file, so the repo's rule on deleting files is not touched) | — |
| Re-homed (`projects.createFromThread` on a "No project" thread: the server's `thread.project.adopt-folder`, `orchestrationV2.ts:3829-3835`, then `thread.metadata-updated` with the new `projectId`, `Orchestrator.ts:5890-5937`; there is no other move) | `thread.updated` with another `projectId` | Follow by themselves (keyed by the thread) | Rows that counted the thread in the old project (a board column) are re-counted from the shell |
| Renamed, tagged, pinned, model or mode changed | `thread.updated` | Kept; nothing to do | — |
| A project archived or removed (`projects.mutate` `project.update {archived}` / `project.delete`, `…/packages/contracts/src/project.ts:233-263`) | `project.updated` / `project.removed` | Kept | Kept under the id, shown in Settings › Automation under "Projects T3 Code no longer has", each row with Remove (the user's press) |
| A thread Mozel never heard of (made in T3 while Mozel was off) | In the next `snapshot` | Rows are made on first need (a board column is derived; a Score line needs no row) | — |

Writes the other way: every side row that *means* something in T3 is written to T3 first and kept in Mozel only as a
pointer. A board column set by hand is Mozel's; the thread's settled state it reflects is T3's (`thread.settle`). A
team note that is a message to a sibling is sent as T3's message (`message.dispatch` with `senderThreadId`, which T3
shows to the agent as "the agent in T3 thread … sent this message, not the user", `orchestrationV2.ts:634-644`) and
kept in Mozel's team log only as the record of who said what to whom.

A resumed subscription replays what was missed (`afterSequence`, `link.ts:348`); a fresh snapshot after a long absence
is compared row by row with the side store (threads gone → `gone`; threads re-homed → nothing).

## Feature by feature

Columns: the inventory's id and feature · what it becomes · T3's commands and RPCs it reads (r) and writes (w), with
the scope each needs (`…/apps/server/src/auth/RpcAuthorization.ts:44-245`, `…/packages/contracts/src/clientRpcPermissions.ts:19-97`)
· where its data lives · Mozel's code kept and written.

### A. The thread's own actions

| # | Becomes | T3 | Data | Code |
| --- | --- | --- | --- | --- |
| A1 Conversations | T3 threads (decision 0014). | `launchThread` (w, operate), `message.dispatch`, `run.interrupt`, `thread.stop` (w), `subscribeThread` (r). | T3's. | Kept: the link, the view. Moved aside: `main/agent/*` except `once.ts` and its helpers, `shared/agent-claude.ts`, `agent-codex.ts`, `cut-turn.ts`. |
| A2 More menu | Branch off = `thread.fork {sourcePoint: latest_stable \| run}` (feat/t3-main built). Take back / with its files = `checkpoint.rollback {scopeId, checkpointId, restoreFiles}` (`orchestrationV2.ts:3710-3717`; Mozel knows the checkpoint of a turn, `t3-thread.ts:203`). Second opinion = a side chat: `thread.fork {sideChat: true}` opened beside (a split), its words sent back with the next message as T3's `thread` context record (`composerContext.ts:212-217`). Make it shorter = T3's `/compact` (`IDLE_COMPACTION_TEXT`, :602). Snooze / Wake = feat/t3-main. Hand over to another agent = `thread.model-selection.set` / `provider.switch` (:3545, :3785). Goal = `/goal` as a message (:661-667). Make it a project = `projects.createFromThread`. Every… = a scheduled task bound to the thread (`scheduledTasks.upsert {threadId, threadMode: 'continue'}`, `…/packages/contracts/src/scheduledTask.ts:231,279-303`). Move to a worktree / Give it another folder: not after creation (T3's `thread.metadata.update {worktreePath}` names a path T3 made; a thread's folders are its project's tracked folders, `project.ts:50-74`): offered at creation only (the card's worktree choice). Token limit, Run in a sandbox, a resident: none in T3; removed. | `thread.fork`, `checkpoint.rollback`, `thread.model-selection.set`, `message.dispatch`, `projects.createFromThread`, `scheduledTasks.upsert` (all w, operate). | T3's. | `t3Calls` entries (`app.ts` 6867–6896), `t3Menu` (`conversation.ts` 4712–4730). |
| A3 Keeper | T3's server is the keeper (`t3 service install`, `…/docs/user/background-service.md:1-20`). Removed with its bundle parts (`scripts/package.mjs` 173–191, `packaging/notifier`). | — | `keeper/` left in the profile (release note). | Moved aside: `src/keeper/*`, `keeper-client.ts`, `kept-driver.ts`, `shared/keeper-wire.ts`. |
| A4 Approval reach | The card keeps Allow / Allow for This Conversation / Deny (= `runtime-request.respond` accept / acceptForSession / decline, decision 0014, point 6) and gains **Always** = `acceptAlways` (`…/packages/contracts/src/providerPolicy.ts:25,45,58`). The slider and Mozel's rules go. | `runtime-request.respond` (w). | T3's. `approvals.json` left. | `main/approvals.ts`, `shared/approval-reach.ts` aside after `shared/agent.ts` drops the import. |
| A5 Secrets | T3's `request_secret` tool and its 1Password provider (`…/apps/server/src/mcp/toolkits/orchestrator/tools.ts:209-222`; `…/docs/user/secrets.md:51-64`); the request shows in Mozel as T3's runtime request (already a card). | — | T3's. | `main/agent/secret-asks.ts` aside; `main/vaults.ts`, `one-password.ts` stay for project variables (D-2) and the host keys the dashboard uses. |
| A6 Behind | T3's own terminals per thread (`terminal.*`; shown in T3's drawer). A Mozel terminal opened beside the thread (F14) is Mozel's. Removed. | — | — | `behind.ts` aside. |
| A7 Usage | The usage line and history: `server.getUsageSummary` (r, **diagnostics:read**, `RpcAuthorization.ts:127-128`), read for the two dashboard sources (`mozel.plan`, `mozel.usage`) and for a line under the field when T3 answers. | `server.getUsageSummary`, `refreshUsageRates`. | T3's. | `widget-sources.ts` 114–127 rewritten; `usage-rules.ts` aside. |

### B. Tasks, git, hosts, teams, automation

| # | Becomes | T3 | Data | Code |
| --- | --- | --- | --- | --- |
| B1 Tasks and worktrees | A thread launched with `workspaceStrategy {type: 'worktree', baseRef, branch?}` is a task; T3 names the path and the branch (temporary `t3/<8 hex>`, renamed after the first message, `ThreadLaunchService.ts:637-654,889-917`) and runs the project's `runOnWorktreeCreate` and `runOnSettle` scripts (`project.ts:36-47`); Mozel's setup and settle scripts become those (the user moves them in T3's project settings, or Mozel offers `projects.mutate` with `scripts` — needs `settings:write`, so: offered as words and a copy, not written). Sparse checkouts: T3's `worktreeSparsePatternsPath` in `t3.json` (`t3ProjectFile.ts:79-155`). Clear settled worktrees after N days: T3's auto-settle does not remove worktrees (`ThreadSettlementService.ts:756-802`); Mozel offers "Remove the worktree" on a settled row = `vcs.removeWorktree {cwd, path}` (w, source-control:write) on the user's press, and a setting that asks once a day for the settled ones older than N days (asked, never silent). Put Away = `thread.archive`. Hand work to and from the project's folder: Mozel's git (a patch of the checkout applied to the other folder; `git-write.ts` kept for this). Labels: T3's **tags** (`thread.tag.set`, :3399; free strings ≤64, no colour: Mozel keeps the colour of a tag name in the side store, `tags.json`). | `launchThread`, `thread.archive`, `thread.tag.set` (w, operate); `vcs.removeWorktree` (w, source-control:write); `subscribeWorktreeSetup {threadId}` (r) for the "setting up" state (`…/packages/contracts/src/worktreeSetup.ts:43-70`). | T3's. `tasks.json`, `~/.mozel/worktrees/` left (D3). | `taskOfLine` already gives the row its branch and folder. `main/tasks.ts`, `handoff.ts`, `task-names.ts`, `worktree-spec.ts` aside; `git-write.ts` kept and trimmed. |
| B2 Review: changes, commit, take back, merge, push | The turn's diff from T3 (`getTurnDiff`, built); the whole thread's: `getFullThreadDiff {threadId, toTurnCount}` (r; `…/packages/contracts/src/checkpointDiff.ts:59-63`); uncommitted and per commit: Mozel's git on `worktreePath ?? workspaceRoot` (this Mac). Commit all or part, take back a file or a hunk, **merge into the base**, push: Mozel's git (`git-write.ts`), the key scan before (`shared/secret-scan.ts`), as today, keyed by the thread; Create PR / Commit & push may also go through T3 (`git.runStackedAction`, w, source-control:write) so that T3's thread shows its PR. Viewed marks: side store `review.json` by thread and file. | `getFullThreadDiff` (r); `git.runStackedAction` (w). | Side: viewed marks. | TaskReview (`tasks.ts` 1638–3525) kept, its task replaced by the T3 line; `shared/diff-view.ts` kept. |
| B3 Pull requests and hosts | T3's: a thread's PR comes from the shell row (`pullRequests`, `linkedPullRequest`, `branchPullRequest`, `orchestrationV2.ts:491-493`) and is drawn as a chip (decision 0014 "Not built yet"); the list, checks, detail, threads: `pullRequests.list` / `checks` / `detail` / `threadComments` (r); ready, land, close, reply, resolve: `pullRequests.runAction` / `replyToThread` / `setThreadResolution` (w, source-control:write); link a PR made elsewhere: `thread.pull-request.link` (w, operate). Mozel's own host code (`gh`, `glab`, `tea`, `az`, Bitbucket, GitCafe) goes, except what the dashboard's `program` source runs. The unasked host call after a push (Mozel's privacy rules, `docs/SECURITY.md`) goes: T3 links and watches PRs itself (`thread.pull-request.watch`). | As named. | T3's. `host-keys.json` left. | `main/pull-request.ts`, `gitlab.ts`, `forgejo.ts`, `azure.ts`, `bitbucket.ts`, `gitcafe.ts`, `hosts.ts`, `host-keys.ts`, `host-fetch.ts`, `review-threads.ts` aside; the PR panel of TaskReview redrawn from `pullRequests.*`. |
| B4 Issue rules | **Stays Mozel's** (T3 has no rule that starts a thread from an issue). A rule is kept in the side store (`issue-rules.json`, keyed by T3 `projectId`; `IssueRule` as `shared/issue-rules.ts:16-34` minus `presetId`, plus `instanceId`); Mozel polls as it did then (every 5 min, in a main-process module since removed) through **T3's issue list where T3 has the tracker** (`issues.list` (r); trackers GitHub, GitLab, Azure DevOps, Forgejo, TanStack Source, Linear, `…/packages/contracts/src/rpc.ts:672-685`) and through its own Jira client where not (`main/jira.ts` kept). Each match launches a thread (`t3.launch`, supervised) and links the issue to it (`thread.issue.link {tracker, host, scope, key, projectId, url, displayKey, title, source}`, :3474-3484) so T3's clients show the badge; a Jira issue (not a T3 tracker) is kept beside (`issues.json`: thread → issue) and named in the message. Closing the issue when the thread settles: `issues.setState` (w, source-control:write) for T3's trackers, Jira's API for Jira. Calls in comments (`mention`): T3's `issues.comments` (r) polled by the rule. | `issues.list`, `issues.comments` (r); `launchThread`, `thread.issue.link` (w, operate); `issues.setState`, `issues.comment` (w, source-control:write). | Side: rules, Jira links. | the main-process `issue-rules.ts` (since removed), `shared/issue-rules.ts`, `linear.ts` (list via T3 now), `jira.ts`, `task-issue.ts` kept, re-keyed. |
| B5 Stacks and races | A race = T3's "Multiple models" (one thread per model, `…/apps/web/src/components/chat/ChatComposer.tsx:2713`): the card launches N threads with the same words and tags them `race:<id>`; "keep one" settles the others. A stack = a thread launched with `workspaceStrategy {type: 'worktree', baseRef: <the other thread's branch>}`; restack and bring-base are Mozel's git on the two checkouts (B2). | `launchThread` (w). | T3's; the race id as a tag. | `drawRace` kept over tags; `task:restack`, `task:bring-base` re-keyed. |
| B6 Kept tasks (drafts) and the pickup | **Stays Mozel's** (T3's queue is per thread; no project backlog). Drafts in the side store (`drafts.json`, by `projectId`); the pickup launches a thread (`t3.launch`) within the budget, counting T3's working rows of the project (`T3Line.activity`). The Launcher starts a thread. | `launchThread` (w). | Side. | `main/drafts.ts`, `quick-tasks.ts` kept, re-keyed; the pickup's `tasks.create` → `t3.launch`. |
| B7 Quick chats | A thread in T3's "No project" (`projects.ensureScratch`; its folder `<~/.t3>/scratch/<date>-<words>-<id8>`, `…/apps/server/src/project/ManagedProjectFolders.ts:366-391`), shown in Mozel's list as a tab without a folder (today "No project" threads are not shown; this decision shows them: they are Mozel's quick chats). Make It a Project = `projects.createFromThread` (the thread is re-homed; the row moves into the new project's folder). Archive / restore = `thread.archive` / `unarchive`. | `projects.ensureScratch`, `createFromThread`, `launchThread`, `thread.archive`, `thread.unarchive` (w, operate). | T3's. `~/.mozel/scratch/` left. | `task:scratch`, `task:promote` rerouted. |
| B8 A lead's team, team talk, commit threads | Children = T3's **delegated tasks** (the agent's `delegate_task` tool, `…/apps/server/src/mcp/toolkits/orchestrator/tools.ts:75-386`; `delegated_task.request`, :3738-3754; a child is a thread with `lineage.relationshipToParent: subagent`, never listed in T3's sidebar, :183-185): Mozel reads the family (`getThreadFamily {threadId}` (r): root, forks, subagent trees, :4192-4205) and draws the lead with its children in its colour (E3; the colour in the side store, `teams.json`). **Team talk stays Mozel's** (T3 has no sibling-to-sibling message): the door's `list_teammates` and `message_teammate` (D2) list the family and deliver a message as T3's `message.dispatch {senderThreadId}` to the sibling (w, operate), within `shared/team.ts`'s limits (:33-45); the lead's report to the parent is T3's own (`delegatedCompletion`). The team's chat and record (`team-log.json`) keyed by T3 thread ids; the user's words to the team = `message.dispatch` to each. Commit threads beside the chat: the family's checkouts from the shell (`worktreePath`, `branch`), Mozel's git on each; merge into the lead = `thread.merge_back {sourceThreadId, targetThreadId, sourcePoint}` (w; :3729-3737) for T3's own merge-back, else Mozel's git merge (B2). | `getThreadFamily` (r); `message.dispatch`, `thread.merge_back` (w, operate). | Side: team log, colours. | `team-log.ts`, `shared/team.ts`, `commit-threads.ts` kept, re-keyed; `start_task` goes (T3's `delegate_task`). |
| B9 Schedules (not built; Mozel’s own tasks that came again went on 2026-11-28 with Settings › Automation) | **T3's scheduled tasks** are the record: Settings › Automation lists `scheduledTasks.subscribe` (r), adds and edits with `scheduledTasks.upsert {title, prompt, enabled, schedule, projectId, threadId?, threadMode?, workspaceStrategy, modelSelection, runtimeMode, interactionMode}` (w, operate; `scheduledTask.ts:279-303`), `setEnabled`, `runNow`, `delete`. Mozel's daily / weekdays / weekly at a time = `fixed_time {timeOfDay, weekdays?}` (:34-46, in the server's time zone, :275); "every N minutes" = `interval {everyMs}` (≥ 60 000, :202-210); a heartbeat (`agent:every`) = a task bound to the thread (`threadId`, `threadMode: 'continue'`). The calendar widget's `automations` reads the same stream (`nextRunAt`). **A cron line**: T3 has none (the union has four kinds, :194-199): see "Not possible as asked". The door's hooks (a POST that starts a task) = T3's `webhook` kind (:158-166): Mozel offers the URL T3 gives (`webhook.url`, stripped without operate, `…/apps/server/src/ws.ts:1618-1625`). | As named. | T3's. `schedules.json` left (the user is told to look at T3's Scheduled tasks page: Mozel offers "Copy to T3 Code" once for each of its old rows, each an `upsert` on the user's press). | `main/schedules.ts` aside; `shared/schedules.ts` kept for the words (next run) over T3's rows; `conversation.ts` 35, `settings.ts` 59 read the new source. |
| B10 Workflows written by an agent | **Stays Mozel's** (T3 shows and stops Claude Code's own workflows, `getWorkflowScript`, `stopWorkflow`, :4066-4068; it has no authoring and no phases of threads). The door's `run_workflow` (D2) hands the plan to Mozel; the user runs it from the conversation's dock (`conversation.ts` 3120–3190); each phase's tasks are threads (`t3.launch`, `workspaceStrategy worktree` based on the lead's branch, tagged `workflow:<id>`); a phase ends when its threads' runs end (shell `status`, `lastRunEnded`); the result of a declared shape comes through the door's `give_result`, else Mozel asks again as T3's message (at most `RESULT_TRIES`, `shared/workflow.ts:40`); the report to the lead = `message.dispatch` to it. | `launchThread`, `message.dispatch`, `thread.tag.set` (w, operate). | Side: `workflows.json` keyed by lead `threadId`, tasks by `threadId`. | `main/workflows.ts`, `shared/workflow.ts`, `result-shape.ts` kept, re-keyed. |
| B11 Reviews by an agent, guides | A PR's review guide: T3's (`pullRequests.generateReviewGuide`, w, operate; `reviewGuide`). Findings on a thread's local changes and a guided tour of them: **stay Mozel's**, one-shot asks (`askOnce`, `once.ts:145-185`) over the checkout's diff, keyed by thread and commit range in the side store (`reviews.json`); each finding handed to the thread = `message.dispatch` (its review-comment as T3's `review-comment` context record, `composerContext.ts:182-194`). | `pullRequests.generateReviewGuide`, `message.dispatch` (w). | Side. | `main/reviews.ts`, `guides.ts`, `shared/findings.ts`, `guide.ts` kept, re-keyed. |
| B12 Evals | **Stays Mozel's**. A run = one thread per case per agent (`t3.launch` with `workspaceStrategy worktree`, the agent's T3 instance, tagged `eval:<runId>`); the first run's end from the shell (`latestRunId`, `status`); the check (`/bin/sh -c`) in `worktreePath`; results in the side store (`evals/<projectId>.json`, cells by `threadId`), the cases in `.mozel/evals.json` as today. Threads then settled by Mozel (`thread.settle`) so T3's active list is not flooded; the user may hide the tag in T3 (`hiddenThreadTags`, `…/packages/contracts/src/settings.ts:1485-1496`, T3's setting). | `launchThread`, `thread.settle`, `thread.tag.set` (w, operate). | Side. | `main/evals.ts`, `shared/evals.ts` kept, re-keyed. |

### C. The door (D2) — see its own section

### D. Agent configuration

| # | Becomes | T3 | Data | Code |
| --- | --- | --- | --- | --- |
| D-1 Settings › Agents | T3's (Providers, accounts, installs, the ACP registry, plugins and MCP from each provider's own config: `…/apps/server/src/provider/builtInDrivers.ts:33-44`). Kept in Mozel: the T3 block (its Off words changed: "Off: conversations need T3 Code"), presets of kind shell/agent (terminal sessions; `driver`, `model`, `access`, `plan`, `use`, `account` dropped), the send key, Your prompts, Dictation, While they work, and one new row **Light agent** for one-shot asks (D5): the program (`findProgram`) and its model. The card's agent list = T3's enabled provider instances and their models (`link.ts` `providers`, `settings` from `server.getConfig`). | `server.getConfig` (r). | T3's. | `agentsSection` 646–856 trimmed; `agent-install.ts`, `agent-plugins.ts`, `agent-registry.ts`, `plugins.ts`, `cli-sessions.ts` aside. |
| D-2 Project variables | **Stay Mozel's** for what Mozel runs (its terminals, `agent:shell`, the dev-server script in that folder: `app.ts` 8475, 8635). For T3's agents: see "Not possible as asked" (T3 has env per provider instance only, `…/packages/contracts/src/providerInstance.ts:25-67`, none per project, `settings.ts:1187-1256`); the closest offered there. Project scripts: T3's `scripts` of the project (shell row), run in a Mozel terminal from the folder's menu (proposed). | — | Side: `variables.json` by `projectId` (moved from `settings.projectEnv`, `shared/project-env.ts:14-19`). | `main/project-env.ts`, `shared/project-env.ts` kept. |
| D-3 Harness, Agent setup | Removed (the agents' detailed settings live in T3, decision 0014). | — | — | 11 files aside. |
| D-4 CLI sessions imported | T3's (`agentSessions.scan` / `import`, `rpc.ts:490-491`). Removed. | — | — | `cli-sessions.ts` aside. |

### E. Project surfaces

| # | Becomes | T3 | Data | Code |
| --- | --- | --- | --- | --- |
| E1 The Score | **Stays Mozel's**. Lines = the project's threads from the shell (`T3Line`: `createdAt`, `status`, `activity`, `pending`, `lastRunEnded`, `settled`, `lineage` for forks and children); turns = each thread's runs, read **without opening the thread**: the Score subscribes to the threads in view with `subscribeThread` (bounded snapshot, `link.ts:530`) while it is open and lets them go when it closes (at most 60 at once, as `score:lines` caps today, `ipc.ts:2238`), or reads `/api/orchestration/threads/:id/transcript` once for a settled one (`…/packages/contracts/src/environmentHttp.ts:791-795`, orchestration:read). `scoreLine` (`shared/score.ts:215-229`) reads the Mozel turns the translation makes from T3's runs (`t3-thread.ts:135`), unchanged. Notes by a light model: the side store (`score-notes.json`: `threadId` → `runId` → `ScoreNote`), asked with `askOnce` as today (`score-notes.ts:108-142`). Commits beside: `review.getBranchCommits {cwd, baseRef}` needs `filesystem:read`, so Mozel's own `commitsSince` on `worktreePath` stays. Asides (bring back) go (T3 has no aside; a fork is a thread). | `subscribeShell`, `subscribeThread`, the transcript (r). | Side: notes. | `shared/score.ts`, `score-notes.ts`, `renderer/components/score.ts` kept; `score:lines` reads the link, not `agents.thread()`. |
| E2 Project pages | Overview: agents by state from the shell rows, the start field = `t3.launch`, the day's digest from the Score's lines, suggestions by `askOnce` (`app.ts` 7299–7324, kept). Changes: Mozel's git on the project's checkouts (B2); PRs and issues from T3 (B3, B4). Automations: T3's scheduled tasks of the project (B9). Agent setup: removed (D-3). Team: B8. Wiki: **stays Mozel's** (side store `wikis/<projectId>.json`, moved from `wikis/<sha256(root)>.json`, `app.ts` 7327–7328; `.mozel/wiki.json` stays the steering text), written and asked by `askOnce` as today (7341–7389), and writable by an agent through the door's `write_wiki` (D2, new; asked first). Evals: B12. Board: columns = T3's state (`boardStage`, `shared/tasks.ts:134-140`, from the shell row and the thread's pending request) with a hand-set column in the side store (`board.json`: `threadId` → stage); drafts under To do (B6). | As the rows above. | Side: wiki, board columns. | `renderer/components/project.ts`, `shared/digest.ts`, `shared/wiki.ts` kept, fed from the link. |
| E3 Figures | Kept; children from `getThreadFamily`. | `getThreadFamily` (r). | — | — |
| E4 Tuning room | Stopped. | — | — | — |

### F. Around the conversation

F1–F3, F5, F7–F9, F11–F13 keep as the inventory says. F4 and F6 (the field over any app, the new-task card) always
launch in T3; the card's lists come from T3: branches (`vcs.listRefs` (r)), issues (`issues.candidates` (r)), PRs
(`pullRequests.list` (r)), the agents (D-1); drafts and races stay (B5, B6); past sessions go (D-4). F10 Voice Mode
into `t3Menu`. F14 a terminal beside: the thread's folder is known (`worktreePath ?? root`): rerouted. F15 the
Simulator: into `t3Menu`. F16 the dev server per conversation and the page check after each turn: **stays Mozel's**
(the user's browser is the point): the script is the project's T3 script with `previewUrl` (`project.ts:36-47`) or
Mozel's own row in the side store; "after each turn" is the shell row's `lastRunEnded`. F17 the palette's search in
what was said: `orchestration.searchThreads {query, projectIds?}` (r, `threadSearch.ts:20-27`). F18 menus: Quit and
Stop Agents goes; Score and Review the Task stay (E1, B2). F19 the dashboard: `mozel.agents` from the shell;
`mozel.plan`, `mozel.usage` from `server.getUsageSummary` (A7); `mozel.metrics` shows Mozel's own processes only.
F20 one-shot asks: kept (D5) with the Light agent row. F21 page questions: D1.

### G. Terminal AI sessions

Unchanged (not the engine).

## D2. The door, rebuilt for T3's agents

**What T3 offers, read from its source.** T3 gives each thread's agent its own MCP server `t3-code` with a per-thread
bearer token: for Claude through the Agent SDK's `mcpServers` option sent over stdin after init, never argv or env
(`ClaudeAdapterV2.ts:1568-1569,1708-1742,2638-2666`); for Codex in the per-thread `thread/start` config
(`CodexAdapterV2.ts:1608-1681`); for ACP agents through a stdio bridge of T3's own with the endpoint and token in its
environment (`…/packages/provider-acp/src/server/adapter.ts:1051-1107`, `…/apps/server/src/mcp/AcpMcpStdioBridge.ts`).
T3 has **no setting for other MCP servers** (`providerInstance.ts:75-82`; `t3ProjectFile.ts:79-155`); it respects the
user's own: Claude Code's user, project and local settings (`ClaudeAdapterV2.ts:5812-5836`; `…/docs/user/providers-claude.md:121-128`),
Codex's `$CODEX_HOME/config.toml` whose other `mcp_servers` T3 keeps (`CodexAdapterV2.ts:1671`; `…/docs/user/providers-codex.md:131-139`),
and a provider instance's **Launch arguments** (Claude: `--mcp-config <file>` passes through, `settings.ts:796-864`,
`ClaudeAdapterV2.ts:2343-2357`; inferred from the code, not documented). Only `mcp__t3-code__*` is pre-approved for
Claude (`ClaudeAdapterV2.ts:2650-2654`): another server's tools go through the thread's permission mode. T3 tells no
other MCP server which thread is calling: no header, no token. It does set **`T3CODE_THREAD_ID`** in the environment
of the Claude CLI process (`ClaudeAdapterV2.ts:1590-1602`), of every Codex shell and of each stdio MCP server named in
the user's Codex config (`CodexAdapterV2.ts:1655-1667`; only servers with a `command` and no dot in the name,
:1615-1628), of ACP agents (`adapter.ts:1094-1105`) and of its terminals (`…/apps/server/src/terminal/Manager.ts:1665`),
and reads it back itself from process environments to attribute dev servers (`…/apps/server/src/preview/PortScanner.ts:74-78,373-384`).

**The design.**

1. **A stdio bridge, `mozel mcp`.** The door is registered in the user's agent configuration as a stdio server
   (`{"command": "<Mozel.app>/Contents/MacOS/mozel", "args": ["mcp"]}`; for Codex `[mcp_servers.mozel] command = …`).
   The bridge reads `T3CODE_THREAD_ID` from its environment (set by T3 for Codex's stdio servers; for Claude Code it
   is the CLI's environment, which Claude Code hands to the stdio servers it starts: **not tried**; if it does not, the
   Claude entry adds `"env": {"T3CODE_THREAD_ID": "${T3CODE_THREAD_ID}"}` where Claude Code expands it, else the bridge
   reads its parent's environment with `ps -E -ww` as T3 does, `PortScanner.ts:589`), relays JSON-RPC to the door
   over HTTP on 127.0.0.1 with `Authorization: Bearer <key>` and `X-Mozel-Thread: <T3CODE_THREAD_ID>`, and reads the
   key from the profile's `door.json` (0600; the bridge runs as the user, as T3's own bridge does with its environment).
   No secret goes into the agent's configuration. (Alternative weighed: a Unix socket in the profile instead of the port,
   as the keeper had, which would drop the security rules' port exception for the door; not chosen because the door's HTTP side exists and
   is tested; it can follow.)
2. **The step the user takes.** Settings › Agents › "Browser tools for T3 Code's agents": a switch, the key minted
   on the first turn-on, and for each of Claude Code and Codex the exact lines, with **Write** (Mozel edits
   `~/.claude.json`'s user-scope `mcpServers` or runs `claude mcp add --scope user mozel -- <command> mcp`, and appends
   `[mcp_servers.mozel]` to `$CODEX_HOME/config.toml`, after showing the diff; a backup copy beside) and **Copy**.
   A project-scoped entry (`.mcp.json` in the project) is offered too, for one project. Nothing is written without
   the press; "Restart agent session" in T3 is named afterwards (`…/docs/user/composer.md:308-310`).
3. **Who is calling.** The door accepts a call when the key matches and `X-Mozel-Thread` names a thread T3's shell
   lists with a run at work (`T3Line.activity` not ended; T3 itself requires a live run of a thread caller,
   `…/apps/server/src/mcp/threadAccess.ts:191-216`) and, for a tab or a terminal, one the user lent **to that thread**.
   The id is self-reported by the caller's environment (any process of the user's could claim it): what guards the
   user is not the id but the lend (a tool acts only on what the user lent to that thread) and the asks (below). A call
   without a listed thread is refused in words ("Mozel knows no T3 thread …").
4. **The tools.** `browser_*` as today (`shared/door.ts:369-416`, on tabs lent to the thread by "Lend a tab…" in the
   T3 conversation's More menu, which the intercept refuses today, `app.ts` 7885); `terminal_*` (:253-284, lent
   terminals); `list_teammates`, `message_teammate` (B8); `run_workflow`, `give_result` (B10); new `write_wiki`
   (E2) and `project_variables` (D-2, asked first, see "Not possible as asked"). Gone, because T3 has them:
   `start_task` (T3's `delegate_task`, `t3_thread_launch`), `list_tasks`, `read_task`, `read_conversation`
   (`t3_thread_list`, `t3_thread_read`), `message_task` (`t3_thread_send`), `stop_task` (`t3_thread_interrupt`),
   `ask_secret` (`request_secret`), `wake_me` (`schedule_task` once). The outside keys for agents outside Mozel
   (`list_projects`, …) and the OAuth sign-in through the browser go: T3 has its own MCP for outside apps with OAuth
   (`…/docs/user/outside-agents.md:28-81`). The hooks go (B9: T3's webhook tasks). Done: the keys, the sign-in, the
   mozel command and the hooks were removed, with the saved prompts and the terminal presets.
5. **The question in the right conversation.** A tool that asks (typing into a lent terminal, `browser_upload`,
   `browser_evaluate`: `app.ts` 2237, 2513–2552) raises Mozel's own request card in the thread's conversation: a
   Mozel-only event applied to the mirror (`link.ts` `applyQuiet`, 574) with an `AgentRequest` of kind `permission`
   whose id begins `own-` (`shared/agent.ts:208-226`, as the engine's `askUser` did), answered by `agent:answer`, which
   the intercept routes to the door when the id is `own-` and to T3 otherwise. It is never sent to T3 and shows in
   T3's clients not at all (T3 shows its own permission request for `mcp__mozel__*` under the thread's mode: so in
   Supervised mode the user may see T3's ask for the tool and then Mozel's ask for what the tool does; Mozel's words say
   which is which). The card ends with the run (`OWN_ASK_MS`, 10 min; the run's end from the shell).
6. **Recordings** of what the agent did in a lent tab (`recordings.ts`) stay, keyed by T3 thread id in the side store.

Security defaults (`docs/SECURITY.md`, "The app's own doors"): the door keeps its one port on 127.0.0.1, closed unless the switch is
on; a request that says it comes from a web page (`Origin`, `Sec-Fetch-Site`) is refused (`shared/door.ts:114-116`);
everything that changes anything asks or acts only on what was lent. The page's own sessions never see the door.

**Built, the browser part (2026-11-28).** `mozel-mcp` is not a subcommand of the `mozel` command but a
script of its own that Mozel writes into the profile (`door/mozel-mcp`, its key in `door/bridge.json` beside it): the
agent's settings name its path, which needs no `~/.local/bin` and no installed command. The door opens for it with the
switch alone and then answers it alone (the door's own switch keeps the rest). A call is accepted when its key is the
bridge's; it is given the browser tools whatever its thread, and each tool refuses in words where the thread is none
Mozel's mirror lists (not archived or deleted; a run at work is **not** required, since the mirror can lag a turn's
start) and acts only on tabs lent to that thread. `browser_evaluate` and `browser_upload` are refused in words (5, the
`own-` card, is not built). Lending a tab works for a T3 thread through Mozel's own handlers (the intercept lets
`agent:lend-menu` and `agent:take-back` through for T3). Settings › Agents (Automation until 2026-11-28) has the switch, the lines, Copy and Write
(Claude Code: `~/.claude.json`, or `$CLAUDE_CONFIG_DIR/.claude.json`, user-scope `mcpServers.mozel`, edited as JSON, not
by `claude mcp add`; Codex: `$CODEX_HOME/config.toml`), each with a copy beside. The project-scoped `.mcp.json`, the
terminals, team talk, workflows, the wiki and the recordings are not built. **Answered** (the "not tried" below): Claude
Code 2.1.332 hands its environment to the stdio servers it starts.

## D1. A page's own conversation as a T3 thread without a project

Today (`main/page-chat.ts`, `shared/page-chat.ts`, `app.ts` 8993–9046): one engine conversation a tab,
on Claude Code's lightest model, in a scratch folder; the first question carries the page's title, address, readable
text (≤ 40 000 characters) and selection (≤ 4 000) as an unseen attachment before the user's words (`turnContext`);
closing the tab keeps it as an archived quick chat or lets it go.

**The flow.**

1. The first question of a tab: `projects.ensureScratch` (w, operate) once per link (the id kept in memory; T3 makes
   the "No project" project under `~/.t3/scratch`, `ManagedProjectFolders.ts:308-346`; it is **unavailable when T3's
   home sits inside a git repository**, :30-43,255-274: Mozel then says so in the panel and offers the send picker).
   Then `launchThread {projectId: scratch, title: <page title>, generateTitle: false, modelSelection: <Light agent's
   T3 instance and model, from Settings › Agents "Page questions">, runtimeMode: 'approval-required', interactionMode:
   'default', workspaceStrategy: {type: 'root'}, initialMessage: {text, attachments, context}}` (T3 gives each scratch
   thread its own folder and turns `worktree` into `root`, `ThreadLaunchService.ts:1336-1342,1405-1420`).
2. **The page goes as T3's SnapShot**: a picture of the page (`webContents.capturePage`, as the send picker takes it)
   persisted with `assets.persistChatAttachments` (which `link.ts` 687–699 does for pictures) as an image attachment
   with `source: {kind: 'snap-shot', capturedAt, appName: 'Mozel', windowTitle: <title>, accessibleText: <the page's
   readable text, ≤ 32 000 characters, T3's cap>, appIdentifier: 'com.mozel.app'}` (`chatAttachment.ts:129-146`,
   `UploadChatImageAttachment.source`, :188-199). T3's clients show it as a SnapShot chip with the app's name; the
   agent gets the text as T3 gives SnapShot text (`…/docs/user/snap-shot.md`, "Include app text"). The selection (≤ 4 000)
   goes as a `file` attachment with `source: pasted-text` (:158-173), the address in the message's first line
   ("About: <title> — <address>", as Mozel's line says today). Every later question on the same document sends the
   selection only; a new document sends a new SnapShot (the `needsPage` rule, `shared/page-chat.ts:41-49`).
3. **The agent is told** what it is for in the message, not in a system prompt (T3 owns the agent's instructions):
   the `PAGE_CHAT_INSTRUCTIONS` (`shared/page-chat.ts:155-156`) as the first line of the first message.
4. **Settled on close.** Any way the tab goes (closed, archived as stale, the broom, its space removed, `app.ts`
   9036): a thread that asked something is settled (`thread.settle`; T3's Settled shelf, collapsed by default,
   `…/apps/web/src/components/Sidebar.tsx:469-473`) and kept as a quick chat in Mozel's History › Archived (a row that
   opens the T3 thread again, page gone); one that asked nothing, or any thread of a private space, is deleted
   (`thread.delete`). A thread at work when the tab closes is stopped first (`thread.stop`), then settled.
5. **What the user sees in T3.** A "No project" group in T3's sidebar (`…/packages/client-runtime/src/state/projectGrouping.ts:16,155,425-427`)
   with the page's title while the tab is open; after the tab closes, the thread sits on the Settled shelf and leaves
   the active list. Tagged `mozel:page` (`thread.tag.set`) so the user can hide them all in T3 with its
   `hiddenThreadTags` setting (T3's setting, the user's).
6. **Kept in Mozel.** `WebItem.pageChat {threadId, open, about}` (`ipc.ts:108-123`) now holds the `t3-` id; the
   panel (`components/stage.ts` `renderChat`, the compact conversation) is unchanged; `canChatAbout`
   (`shared/page-chat.ts:30-38`) and the private-space rule hold.

Why a SnapShot and not T3's `context` records: the context kinds are image, file, terminal, element,
preview-annotation, review-comment, mention, skill, thread, environment, response (`composerContext.ts:21-33`), none a
web page's text; an unknown kind is passed to the agent as JSON (`…/packages/shared/src/composerContextReferences.ts:380-428`)
but shown by T3's clients as nothing. A SnapShot is T3's own idiom for "a window and its text".

## The scopes the link asks for

| Scope | Used by | Without it |
| --- | --- | --- |
| `orchestration:read` | Everything that reads (the streams, diffs, search, the family, scheduled tasks, issues and PR lists, the transcript) | Nothing works (decision 0014) |
| `orchestration:operate` | Every command and launch; `projects.*`; `scheduledTasks.upsert/setEnabled/runNow/delete`; `pullRequests.generateReviewGuide` | Read-only Mozel |
| `source-control:write` | `issues.setState/comment` (B4), `pullRequests.runAction/replyToThread/setThreadResolution` (B3), `vcs.removeWorktree` (B1), `git.runStackedAction` (B2) | Those rows say "Open T3 Code" |
| `diagnostics:read` | `server.getUsageSummary` (A7) | The usage widgets say "not granted" |

Not asked: `settings:write` (project scripts, hidden tags: the user's, in T3), `providers:manage`, `filesystem:*`
(Mozel reads the checkout itself), `terminal:*`, `preview:*`, `access:*`. The pairing exchange narrows T3's default
grant to the list asked (decision 0014, point 2): Settings › Agents › T3 Code shows the four with one line each and "Pair
again to grant"; the old token keeps working for what it covers until then.

## Order of work

Start after `feat/t3-input` and `feat/t3-main` land (both change `conversation.ts` and the link). Each phase
removes whole files from `src/`, `tests/` and `e2e/` as their features move to T3. Each phase ends green: `npm run typecheck`,
`npm run lint`, the unit tests of the touched parts, the e2e specs of the touched parts,
one start of the app by hand (the router's `assertComplete` runs at start-up), and for anything that writes to T3 one
run of `e2e/t3-real.spec.ts`'s new tests against a real T3.

**Shared files and how to split them.** `app.ts` (9,696 lines) and `shared/ipc.ts` (3,236) are touched by almost
every phase. Rule: a phase that re-bases a feature touches only that feature's section of `app.ts` (the sections the
inventory names per row) and its own channels in `ipc.ts`; the new modules under `main/t3/` take the logic, so the
`app.ts` edits are wiring lines. Two branches in parallel take features whose `app.ts` sections do not overlap and
whose `ipc.ts` channels differ, each on a worktree, and the second rebases on the first before its PR. The link
(`link.ts`) is widened in phase 1 **once** with every call later phases need (the table above), so later phases do
not edit it.

| Phase | What | Size | Parallel | Proof |
| --- | --- | --- | --- | --- |
| 0 | **Port the view's specs onto the T3 stand-in**: `conversation`, `conversation-bits`, `conversation-typing`, `conversation-width`, `answer-foot`, `math`, `contents`, `window-shot`, `windows-wait`, `conversation-window`, `voice`, `voice-mode` (12 specs, 6,698 lines) rewritten onto `e2e/fixtures/t3-fake.mjs` (engine-only cases removed); the engine cases of `dashboard`, `design`, `filter`, `lenses`, `page-bar`, `project-icons`, `send-picker`, `settings-page`, `side-windows`, `told`, `update-channel` edited the same way; `t3-fake.mjs` gains what they need (answers of many shapes from more recordings). Tag the last version with the engine (`v…-engine`). | about 7,000 lines of specs touched; 2–3 days | Two branches by spec (no shared source) | Each ported spec passes on HEAD; every spec that keeps a behaviour is run once on the `git archive` copy of HEAD with the stand-in's assertion broken on purpose (the fixture's answer changed) to show it fails at the line that names the fault |
| 1 | **Widen the link and the stand-in** (the table in "What Mozel keeps"), the scopes row in Settings, `side.ts` with its follow rules, `t3.launch`'s new shape and every caller of `tasks.create` rerouted to it; the "not paired" answers (named in the inventory); New Quick Chat and Make It a Project (B7); page questions (D1); Voice Mode, terminal beside, Simulator into `t3Menu` (F10, F14, F15); palette search (F17). | about 2,500 lines; 3–4 days | One branch (the link is one file); D1 may go to a second branch once `launch` has landed | `tests/t3-link.test.ts` grows (every new call against the stand-in; the follow rules on recorded shell items: archive, delete, settle, re-home); `e2e/t3-link.spec.ts` and a new `e2e/page-chat-t3.spec.ts`; **real T3**: a quick chat, a page question settled on close, a tag set |
| 2 | **D4 features re-based, in four parallel tracks**: (a) Score + project pages + wiki + board (E1, E2; `app.ts` 7005–7027, 7274–7417, 7576–7586); (b) schedules + issue rules + drafts (B9, B4, B6; 1954–2079, 6239–6263, 2147–2190, 6727–6760); (c) team + workflows + evals (B8, B10, B12; 2043–2109, 2320–2421, 7028–7170, 7784–7791, 1943–1948); (d) review + PRs + stacks (B2, B3, B5; 6153–6287, 7501–7548, TaskReview). Each track moves what it replaces aside at its end (harness D-3, reviews-by-agent's engine half, the dev-server check's engine half). | about 9,000 lines moved or changed; 6–8 days across four branches | Four worktrees; (a) and (c) share `renderer/components/project.ts`: (a) owns it, (c) sends its Team page as a patch into (a)'s branch | Unit tests of each track re-keyed; stand-in e2e per track (`score`, `wiki`, `task-board`, `schedules` (new), `task-issue`, `quick-tasks`, `team`, `commit-threads`, `workflow` (new), `evals`, `tasks`, `pr-threads`, `hunk-take-back`), each first run on the pre-phase copy with the stand-in's T3 rows to show it fails where the engine's data was read; **real T3**: one scheduled task made from Mozel and seen in T3's page, one issue linked, one PR action, one workflow of two phases, one eval of one case |
| 3 | **The door for T3's agents (D2)**: the door (planned as `t3/door.ts`; built in `main/door.ts`), `shared/t3-door.ts`, `mozel mcp`, the Settings step, lend-a-tab for T3 threads, the `own-` request card; the old door, hooks, outside keys, OAuth and `secret-asks.ts` aside; the security rules and SECURITY.md rewritten for it. | about 1,800 lines; 3–4 days | One branch; may run beside phase 2's tracks (`app.ts` 660–686, 2208–2319, 2449–2676, 6633–6722 only) | `tests/t3-door.test.ts` (the key, the thread check against a shell, every tool's schema, the bridge's relay); `e2e/door-t3.spec.ts` with a stand-in `claude` started by the T3 stand-in that carries `T3CODE_THREAD_ID` and calls `mozel mcp`; **real T3** with a real Claude Code, after its entry is written: one `browser_snapshot` of a lent tab, one `browser_evaluate` asked and allowed; the "not tried" of the environment answered there |
| 4 | **Tasks, hosts, agent settings aside** (B1 engine half, B3's host code, D-1, D-4): `main/tasks.ts`, `git-write.ts` trimmed, the host files, `agent-install.ts`…; Settings › Agents trimmed; the privacy rule on the host call after a push. | about 6,000 lines moved; 2 days | After phase 2 (d) | `settings-page` counts the sections; `cli-folders`, `repos` edited; the app started by hand |
| 5 | **The engine aside**: `main/agent/*` but `once.ts`, `line-process.ts`, `rpc.ts`, `shell-env.ts`; drivers; keeper; approvals; `shared/agent-claude.ts`, `agent-codex.ts`, `cut-turn.ts`; the intercept becomes the router; `shared/agent.ts` trimmed of engine-only fields; `--no-keeper` the only packaging; the Light agent row. | about 9,300 lines moved, 1,300 of `app.ts`; 3 days | After 1–4 | Every remaining unit and e2e suite; `t3-real.spec.ts` whole (13 + new tests, run once); the packaged build started once (`npm run package:smoke`) |
| 6 | **Documents**: this decision to "built"; the design record (what left the window, Before / After / Why); SECURITY.md ("The app's own doors", "Agents with a conversation", "How far an approval reaches", "A page's own conversation"); ARCHITECTURE, PROTOCOLS (the door is an MCP server for T3's agents; no ACP client), RELEASE; the release note (the profile's old files, the worktree's path). | docs only; 1 day | — | A read of each document against the code (`grep` for every file name it cites) |

Why this order: phase 0 first so that the view's tests no longer need the engine before anything of it moves;
phase 1 gives every later phase the one `launch` and the side store; phase 2's tracks are leaves in the import graph
(only `app.ts`, `ipc.ts` and the renderer import them) and can run beside each other; the door (3) is called by team
talk and workflows, so it follows their re-basing; tasks (4) wrap engine threads, so they go before the engine (5); the
engine goes last because `shared/agent.ts`, the view and the link share its model.

## Built so far

- Phase 1 (2026-11-23). Phase 2 track (d), review and pull requests (2026-11-25,
  `main/t3/branch.ts`): B2 and B3 as the table says, with one reading of decision point 7 made exact: a commit of whole files goes
  through T3 (`git.runStackedAction` with `filePaths`), a commit of some hunks stays Mozel's git; B3's `pullRequests.*`
  replace `gh` for a T3 thread's pull request (list, checks, detail, activity, actions, a review, replies, resolving);
  B1's worktree removal asks first. The stand-in and a real T3 run prove it. Stacks (B5) are not in it.
- Phase 4, Settings' half of D-1 (2026-11-25; every row of the old mechanism removed): Settings ›
  Agents without the agents' cards (versions, update, install, variables, the Agent Client Protocol's list), Presets'
  driver and profile, After a quit, If Mozel closes, Their MCP servers, Plugins and skills; Automation without the
  worktrees' rows and "Agents may ask for tasks". `agent-install.ts`, `agent-plugins.ts`, `agent-registry.ts`,
  `mcp-servers.ts`, and the shared `acp-registry.ts` and `agent-plugins.ts` removed. Kept, as D-1 says: the hosts'
  blocks, presets (name, command, kind), the send key, Your prompts, Dictation, While they work, and the light model
  (the score's summaries); Mozel's own AI is the Light agent row. `plugins.ts` and `cli-sessions.ts` stay until
  the harness's place and the import go (phase 5); `main/tasks.ts` and the host files are not moved yet.

## Not possible as asked

Said plainly, with the closest offered.

1. **A cron line.** T3's scheduled tasks have four kinds (interval, fixed time with weekdays, once, webhook;
   `scheduledTask.ts:194-199`) and no cron expression. Daily, weekdays and weekly at a time map onto `fixed_time` and
   are T3's. A cron line that does not map (e.g. "every 2nd Tuesday", "at :15 past each hour") cannot live in T3.
   Closest: Mozel keeps such a line in the side store (`cron.json`, by `projectId`) and fires it itself — a
   `scheduledTasks.runNow` of a T3 task Mozel made for it with `enabled: false` (so the prompt, project, model and
   workspace are T3's and the run shows in T3's thread list; whether `runNow` runs a disabled task: **not tried**), else
   a plain `launchThread` — while Mozel runs (as today's schedules do). T3's other clients see the runs, not the rule.
2. **Project variables for T3's agents.** T3 gives its agents the environment of the provider instance
   (`providerInstance.ts:25-67`) and the host's; it has no per-project variables (`settings.ts:1187-1256`), and Mozel
   cannot set the environment of a process T3 starts. Closest: (a) Mozel's variables keep going to what Mozel runs in
   that folder (its terminals, the `!` command, the dev-server script, `app.ts` 8475, 8635); (b) a door tool
   `project_variables` (D2) hands them to the agent **on request and asked first** in the conversation, named one by
   one ("Give `API_TOKEN` to this agent?"), never as a whole set and never a vault reference unresolved; (c) the user
   may put a variable on a T3 provider instance in T3 (per agent, not per project). Not the same as asked: an agent
   of T3's does not inherit them silently.
3. **"In sync" for what only Mozel has.** Score notes, wiki pages, board columns, evals, team talk's record, issue
   rules, workflows, project variables follow T3's threads (archive, settle, delete, re-home) and are written from
   T3's ids, but T3's own clients will never show them: T3 has no field for them (decision 3). What is in sync is the
   thread's state and every message; the side rows are Mozel's reading of it.
4. **Team talk between siblings as T3's own idea.** T3 has delegated tasks (parent ↔ child) and no sibling message.
   Mozel's `message_teammate` delivers a sibling's words as T3's `message.dispatch` with `senderThreadId`, which T3
   marks for the agent as sent by another thread's agent (`orchestrationV2.ts:634-644`); the message is in T3 and
   T3's clients show it, but T3 does not know it as "team talk" (no limits of its own; Mozel's hold). `senderThreadId`
   from a client, not from the server: **not tried**.
5. **Jira.** T3 names Jira in a comment only (`…/packages/contracts/src/issue.ts:23`); its trackers are GitHub, GitLab,
   Azure DevOps, Forgejo, TanStack Source and Linear (`rpc.ts:672-685`). A thread started from a Jira issue cannot carry
   T3's issue link; Mozel keeps the link beside (B4) and names the issue in the message. T3's issue badge stays empty
   for it.
6. **Moving a thread to a worktree or another folder after it began**, and a task's own sparse checkout chosen per
   task: T3 decides the workspace at launch (`workspaceStrategy`) and per project (`t3.json`); Mozel offers them at
   the card, not afterwards.
7. **Token limit, sandbox, resident, compact-by-Mozel, second opinion by another program:** none in T3 (compact is
   T3's `/compact`; a second opinion is a side chat on the same provider, or a fork with `thread.model-selection.set`).
   Removed; the first two are the user's own Claude Code settings now.
8. **The approval slider (Once … Everywhere) and Mozel's per-folder rules:** T3 has four decisions
   (`providerPolicy.ts:25,45,58`) and its runtime modes; "everywhere" does not exist. The card gets Always.
9. **Stacks (a task on top of another) as T3 knows them:** T3 stacks pull requests, not threads. A stack is a worktree
   based on another thread's branch (B5); T3 shows two unrelated threads.
10. **A thread's notes, colours and columns surviving a thread's deletion in T3:** kept 30 days as `gone`, then
    dropped (decision 3's table): the data of a thread the user deleted for good in T3.

## What breaks when T3 changes

As decision 0014: another protocol version stops the link; inside protocol 2, a renamed field breaks what reads it
and the recordings show it. New here: a scope renamed or split (`auth.ts:31-50`) asks the user to pair again; a
command added to the server-only list (`orchestrationV2.ts:3794`) refuses what Mozel sent, which Settings shows as
"T3 Code refused …"; `T3CODE_THREAD_ID` renamed or dropped (`PortScanner.ts:74-78`) leaves the door deaf, shown in
Settings › Agents as "no thread named the call"; the SnapShot shape (`chatAttachment.ts:129-146`) changed drops
the page's text to a plain picture (the agent then sees the picture only).

## Facts for the user

- Every thread Mozel makes shows in T3's list under its project (or under "No project" for a page's question or a
  quick chat), with Mozel as its `creationSource: 'web'` (T3's kinds are web, mobile, mcp, provider, server,
  `orchestrationV2.ts:101-107`; no kind of Mozel's own).
- A page's question sends the page's picture and text to the agent T3 runs, as T3's SnapShot; it stays in T3's data
  as every attachment does. Nothing goes anywhere but to the user's own T3 and the agent it runs.
- The door's key lives in the profile's `door.json`; the agent configuration names only Mozel's command.
- Settled worktrees are never removed by themselves: Mozel asks, T3 removes.
- The old profile files (`agents/`, `tasks.json`, `schedules.json`, `workflows.json`, `drafts.json`,
  `approvals.json`, `score-notes.json`, the old worktree under `~/.mozel/worktrees/`) are not read by the new version; D3
  says what happens to them. Score notes of old threads are not carried: their threads are not T3's.

## Not tried (to be measured in the phases named)

- ~~Whether Claude Code hands its own environment (`T3CODE_THREAD_ID`) to the stdio MCP servers it starts (phase 3).~~
  Answered 2026-11-28: it does (Claude Code 2.1.332, started directly, not through T3).
- Whether `scheduledTasks.runNow` runs a task with `enabled: false` (phase 2 b).
- Whether `message.dispatch {senderThreadId}` is accepted from a client with `orchestration:operate` (phase 2 c).
- Whether the token exchange grants `source-control:write` and `diagnostics:read` to a paired client when asked
  (phase 1; T3's device path narrows a pairing's default grant, decision 0014, point 2, which includes them: to be read in
  the exchange's answer).
- Whether `projects.ensureScratch` is available on the user's T3 (its home outside a git repository) (phase 1).
- Whether T3's `hiddenThreadTags` hides a tag another client set (`thread.tag.set`) (phase 1).
- Whether a `file` attachment with `source: pasted-text` is shown by T3's client as pasted text (phase 1).
