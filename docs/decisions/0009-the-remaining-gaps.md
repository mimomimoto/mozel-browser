# 0009. The remaining gaps against the references

Date: 2026-11-17. Status: designed; building waits until the glass (0008) has been looked at on a
real desktop and adjusted. The goal stays that of 2026-11-15 (0007): every feature that tools such
as T3 Code have, except the phone, built after reading how their source does it; and not for
Claude Code only, but for Codex and the others too.

The gaps are the rows of 0007, section 5, that say "not built". Each was read again in the references'
source on 2026-11-17, through the GitHub API: T3 Code (`pingdotgg/t3code` @6ec1d31), Zeron
(`zeronsh/zeron` @09766b39), bb (`get-bb/bb` @1320c88e), Paseo (`getpaseo/paseo` @02124454), the
Agent Client Protocol (`agentclientprotocol/agent-client-protocol` @4aab69b, schema 1.32.0 and
2.0.0-alpha.16), Claude's ACP adapter 0.107.3, Codex's app-server (`openai/codex`, rust-v0.169.0),
and the password managers' own manuals. Left out, as before: what works only on a phone, what
needs Mozel to be reached from another machine, Cursor (left out on 2026-11-16) and a window of
another app in the field ("not now", 2026-11-16).

## 1. What the agent left running: its output, and Stop through the agent

**The references.** Zeron (`docs/background-processes.md`, `crates/harness/src/background.rs`)
takes the list from the agent itself: Claude's `background_tasks_changed` roster (its output is the
file the tool's result names), Codex's `commandExecution` items still open after their turn (their
output from `outputDelta`). The row opens on a click to the last 200 lines (8 in sight); 16 KB of the
tail are kept, from a whole line, escapes stripped, progress bars collapsed; it is read each second
only while open. Stop is the agent's own request (`control_request {subtype:"stop_task"}`,
`thread/backgroundTerminals/terminate`), and a row leaves only when the agent says it has gone
("Stopping…" until then). Other harnesses report nothing. Zeron reads that output past its own
secret redactor.

**Mozel today.** The process tree of the agent's program is read when a turn ends (`main/agent/behind.ts`):
a line each with its command, its ports and a Stop that ends the tree. Its output was never Mozel's.

**Mozel's design.**
- Where the agent reports its background work (Claude's roster and output file; Codex's open
  items and deltas), that report is the list; the process tree stays for agents that say nothing
  (ACP, a program in a terminal), as now.
- The row stays one line. A press on it unfolds the tail under it, in the conversation's own
  type and on the glass's well (no window of its own, nothing that opens by itself); it follows the
  output only while unfolded. 16 KB of tail, from a whole line, escapes stripped, `\r` lines
  collapsed. An address in it is a link that opens as a tab, as in a tool's output. (This line said
  at first that the tail "passes the same redaction as a tool's output": Mozel has no redaction of a
  tool's output, and the tail is shown as a tool's output is. Corrected on 2026-11-17.)
- Stop asks the agent first and ends the tree only if the agent cannot; the row reads "Stopping"
  until the process is gone either way.
- Windows: the tree is read through the program's job (Mozel starts every agent; no listener scan
  is needed for the list). Ports on Windows: `GetExtendedTcpTable` through a small PowerShell call,
  measured before it is claimed.

**Built (2026-11-17), Claude Code:** the roster, the unfolding tail and Stop through `stop_task`.
A process stays the row: a reported task is matched to it by its
command, so the ports and the time stay where they were.

**Built (2026-11-17), Codex:** a `commandExecution` item still open after its turn is reported;
its output is what Codex sent as `outputDelta` while it ran (the last 16 KB, from a whole line);
its command is matched to the process without the login shell Codex names it with (Zeron's rule).
Stop asks Codex (`thread/backgroundTerminals/terminate`) where the conversation speaks the
experimental part of Codex's interface (one that plans); elsewhere Mozel ends the tree, as before.
A command of a turn the user stopped is reported only once it prints (the stop ends the command
that was at work). Both: "Earlier output not shown" above a tail that was cut. **Not built yet:**
Windows; ACP agents report nothing of this kind (the process tree stands for them, as before).

## 2. An agent's settings, branches and taking a conversation back

**The references.** ACP's stable schema carries `configOptions` (`select` or `boolean`, categories
`mode`, `model`, `model_config`, `thought_level`) and `session/set_config_option`; Claude's adapter
offers `mode`, `model`, `effort`, `fast` (Fast mode), `ultracode`, and `agent` (the main thread's
agent persona, from the user's own custom agents; applied on the next turn). `session/fork` is in
the unstable schema only (`sessionCapabilities.fork`); the adapter implements it, and a fork at a
given message only through a vendor extension (`_meta.jetbrains.air.fork.messageId`). ACP has no
rewind (its cursors RFD calls it future work). Codex's app-server has `thread/fork` with `lastTurnId`
(stable) and `thread/revert {beforeTurnId}` (stable; it does not undo files); `thread/rollback` is
gone. Paseo and Zeron fork by replaying the history into a new agent (Zeron caps it near 80k
characters, from the latest answer only).

**Mozel today.** Mode, model and effort under the field for ACP; a branch carries what was said
into a new conversation (0007, section 5); taking back is Mozel's own checkpoints for Claude Code.

**Mozel's design.**
- Every option an agent offers is drawn under the field from its own description, whatever its id
  (a select as the pickers are, a boolean as a pressed chip), so Fast mode, Ultracode and the agent
  persona come without code of their own; Mozel declares the client capability for booleans.
- A branch is the agent's own where it has one: Codex `thread/fork` at the turn chosen, ACP
  `session/fork` where advertised (the adapter's vendor field for "from this message" only once
  that is decided, section 9); elsewhere the history replayed, as now.
- Taking back: Codex `thread/revert` before the chosen turn, with Mozel's checkpoint for the files
  (the agent's revert does not touch them); Claude Code as now; an ACP agent by a branch from the
  chosen message where it can, else a new session with the history up to it replayed. The button is
  the same in every case; what it could not take back is said on the turn.

**Built (2026-11-17), the settings:** every option an ACP agent describes is drawn under the field,
booleans declared in the handshake.

**Built (2026-11-17), branches and taking back:** an ACP turn keeps its last message's id; Claude's
adapter is taken back and branched through `session/fork` at a message; another ACP agent is taken
back in a new session with what is left. Codex and Claude Code as before
(Codex's `thread/revert` with Mozel's checkpoint for the files, its `thread/fork` at the turn).

## 3. Workflows whose steps return a shape

**The references.** bb (`plugins/workflows`, `src/service.ts`): a step is `agent(prompt, {schema})`
with a restricted JSON Schema (no `pattern`, `format`, references or combinators; 64 KiB, 4,096
nodes). The worker gets one tool, `bb_workflow_result {value}`, told to call it once at the end (a
JSON answer is the fallback); Ajv checks it; a wrong value is answered with what is wrong, then up
to two corrective turns, then the step fails and its worker stops. Results are cached by hash and
passed to the next step; the panel says only "Result: Available". T3 Code's review guides (section 5) use
the same idea through Codex's `--output-schema`.

**Mozel's design.**
- A phase of a plan may name the shape of what its tasks return. The agent is given one tool on
  Mozel's door, `give_result`, only while it works on such a task; the value is checked in main
  against the same restricted subset (types, properties, required, items, enum, numbers' bounds,
  string lengths). Mozel's own checker of that subset, a few hundred lines with its tests, rather
  than a package (section 9).
- Wrong: the tool answers with each fault by its path; two corrective turns; then the task stops
  with the faults said on its line. A task without a schema is unchanged.
- **Mozel's own:** the result is shown, not just said to exist: the workflow's line unfolds to the
  value as a small table (a list of records as rows), and the next phase is handed it as data.

**Built (2026-11-17):** as designed, with Mozel's own checker (`shared/result-shape.ts`) and the
line kept in the dock, once its workflow has ended, until the user closes it. Not built: bb's cache of results by hash.

## 4. Pull requests and issues on the other hosts

**The references.** T3 Code names eight hosts, seven drivers behind one interface, each declaring
what it can do (`packages/source-control-*`, `*PullRequestProvider.ts` CAPABILITIES): GitHub (REST
with a token, else `gh auth token`), GitLab (`glab`), Forgejo and Gitea (`fj`'s token or `tea api`),
Bitbucket (REST with an access token), Azure DevOps (`az repos pr`, `az devops invoke`; no comments
or review), GitCafe (REST with a token), Cursor Origin (left out with Cursor). A host is told by the
origin's name (`codeberg.org`, `bitbucket.org`, `dev.azure.com`, `*.visualstudio.com`, a label in
the name). Issues: GitHub, GitLab, Azure Boards (WIQL), Forgejo, Linear (an API key); they are
linked to threads; work starts by itself only through a webhook that needs a public address.

**Mozel today.** `HostRequests` (`main/hosts.ts`): GitHub through `gh`, GitLab through `glab`, the
user's own programs and sign-ins, no token in Mozel; issues with a label start tasks, asked of the
host's program.

**Mozel's design.**
- Each host is a driver behind `HostRequests` with a list of what it can do; the review shows only
  what the host does (Azure's review has no comments: its press is not there).
- Forgejo and Gitea through `tea` (the user's own, signed in by the user), Azure DevOps through
  `az` with its DevOps extension, as GitHub and GitLab are: no token in Mozel.
- Bitbucket and GitCafe have no program of their own that does pull requests; they need a token,
  which Mozel has never kept. Not built until how is decided (section 9); their page opens as a tab
  meanwhile, as now.
- Issues that start tasks: Forgejo, Gitea and Azure Boards through the same programs. Linear needs
  an API key: with Bitbucket's question.

**Built (2026-11-17), Forgejo and Gitea:** through `tea api`. **Azure DevOps:** through `az`.
**Bitbucket, GitCafe and Linear:** with their keys in the Keychain (decided in section 9), through
their APIs.

## 5. Review guides

**The references.** T3 Code (`docs/user/source-control.md`, `PullRequestReviewGuideService.ts`,
`buildReviewGuidePrompt`): on a press, a coding agent reads the pull request's head in a scratch
worktree, read-only, and writes a guide in a schema: stops in order, each with a title, a summary,
an "attention" kind (tradeoff, contract, product, risk, accessibility) shown as "Look closely",
excerpts inside one hunk, notes and up to two questions; every changed file somewhere, mechanical
changes last. It is stale when the head moves; "Rewrite guide". From a stop: comment on its lines,
"Ask about this stop", "Finish review".

**Mozel's design.**
- "Guide" in the review of a pull request: Claude Code or Codex (the one the conversation uses) is
  run read-only on the head in a worktree of its own, with the shape of section 3 and the user's
  own instructions for guides (a field in Settings › Presets; it went with the Settings audit of
  2026-11-20, and a guide is written without words of the user's).
- **Mozel's own:** the guide is a path through the diff, not a second page. The stops stand as
  marks in the diff's margin, in order, and the review steps through them (the arrows of the
  review); a stop to look closely at carries the attention colour. "Ask about this stop" opens the
  conversation beside the review with the stop quoted, as Mozel's quotes are. Kept per pull
  request and head in the profile; stale, it says so on its head and offers to write it again.

**Built (2026-11-17):** for a task's changes, in the task's review: Claude
Code through its own structured output with the reading tools only, Codex as T3 Code runs it; the
strip of stops between the files and the diff, the marks in the diff, "Ask about this stop", stale,
and the user's words in Settings › Agents. A pull request that is not a task's is not guided.

## 6. Secrets from other password managers

**The references.** None of T3 Code, Zeron, bb or Paseo reads a password manager. bb's secrets
plug-in writes the values the user types into a `0600` file and tells the agent only the path and
the names; Zeron withholds from its synced transcript the output of commands that print secrets by
nature. The managers' own programs: Bitwarden `bw get password` (a session key after `bw unlock`),
Proton Pass `pass-cli item view pass://vault/item/field`, Dashlane `dcli read dl://…`, KeePassXC
`keepassxc-cli show -s -a Password` (the master password on every call, from stdin), LastPass
`lpass show --password` (no Windows), the macOS Keychain `security find-generic-password -w`.

**Mozel today.** A secret's card: the value to a file of 24 hours, its path told; or a
1Password reference read with the user's `op`.

**Mozel's design.**
- The card takes a reference of any of these managers by its own form (`op://`, `pass://`, `dl://`,
  a Bitwarden item's name, a Keychain service and account), read once by the user's own program;
  the value goes from main to the file, never into a command line, the transcript or a log.
- A manager that wants unlocking says so on the card in its own words (Bitwarden: "Unlock
  Bitwarden in a terminal"; KeePassXC: the card asks for the database's password and forgets it
  when the value is read).
- **Mozel's own:** Settings' own secret fields (the webhook rules, an API key if the user allows
  one) take such a reference instead of a value, and the output of commands that print secrets
  (`security find-generic-password`, `op read`, `cat .env`, `printenv`) is withheld from the
  conversation as Zeron does, with a line that says it was.

**Built (2026-11-17), the card:** every manager above, each by its program. The Keychain is asked by its service (and account); KeePassXC by its database and entry,
with the database's password on the program's input. **The withholding**: Zeron's rule,
ported whole, with the managers above and Mozel's own secret files added. **Settings' own fields**:
a host's key may be its place in a manager; Mozel has no webhook field to take one.

## 7. Words styled as one writes, in the system's own field

**The references.** T3 Code's field is Tiptap (ProseMirror) on a contenteditable: files, skills,
models, pull requests and context are inline atoms drawn as chips, sent as Markdown spellings;
bold and the like are typed Markdown whose markers show while the caret is inside. Nothing in its
documents speaks of Japanese input; its code guards Enter while composing and holds rewrites until
composition ends. Its phone app keeps the system's field and draws chips as attachments.

**Mozel today.** The field is the system's text field (for Japanese input); marks stand on grounds
behind it (a mirror): commands, files, pull requests, code; a file chosen from the list is deleted
as one thing.

**Mozel's design.** The field stays the system's; the mirror learns to style without changing how
wide a letter is, so the caret and the composition never move: `**bold**` drawn heavier with a
stroke, a link underlined in the accent, a heading in the strongest ink, a quote with its bar, the
Markdown signs themselves quiet while the caret is outside them (T3 Code's habit). A model named
with an at sign and a conversation stand as chips as files do. Measured: the caret's place over
every styled word, in both appearances, with a Japanese composition under way.

**Built (2026-11-17):** bold and a heading's words as an outline behind each letter, a link's line in
the accent, struck words' line, a quote's bar, and where a quote of another conversation is from
as a chip. Measured as written above. **Built too (2026-11-17):** the
Markdown signs drawn quiet while the caret is outside them, and italics: the field's own letters are
clear (its caret, selection and composition stay the system's) and the layer behind draws them;
italics are made up to their upright width, measured.

## 8. The order of building

After the glass: 1 (what was left running), 2 (settings, branches, taking back), 3 (shapes), 5
(guides, which rest on 3), 4 (hosts by their programs), 6 (managers), 7 (styled words). Each is
designed in its screens before it is built (the design skills first), tested on the build before
it, and its design passes recorded as a Before / After / Why table.

## 9. Decisions (2026-11-17)

- **Tokens: allowed, in the Keychain.** Bitbucket, GitCafe and Linear take a token or key the
  user enters in Settings, kept encrypted with Electron's safe storage (the macOS Keychain) and
  used for that host only. Hosts with a program of their own (GitHub, GitLab, Forgejo and Gitea,
  Azure DevOps) still go through it, with no token in Mozel.
- **Mozel's own checker** of the restricted JSON Schema subset; no package.
- **Claude's adapter's vendor field is used** for a branch from a given message (JetBrains'
  `_meta.jetbrains.air.fork`); other ACP agents branch from the latest answer, or with the
  history replayed.
