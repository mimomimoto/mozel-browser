# Protocols

Where Mozel speaks an open protocol, which revision, what it keeps to, and what it does not do yet. Checked on
2026-11-19 against each specification. Update this file when a protocol or Mozel's side of it changes.

## Model Context Protocol (MCP): Mozel as a server (the door)

`src/main/door.ts` (HTTP), `src/shared/door.ts` (messages). On `127.0.0.1` only, closed unless the user opens it
(`docs/SECURITY.md`, "The door").

| Rule | Where | State |
|---|---|---|
| Handshake era (`initialize`): versions 2025-11-25, 2025-06-18, 2025-03-26; the client's when spoken, else the newest | `MCP_VERSIONS`, `mcpReply` | Kept |
| `MCP-Protocol-Version` naming an unspoken version: 400 with the versions spoken | `Door.handle` | Kept |
| JSON-RPC 2.0: `"jsonrpc": "2.0"`, a request's id never null, no batches | `mcpReply` | Kept |
| A notification or an answer of the client's: 202, no body | `Door.handle` | Kept |
| Origin checked, loopback and Host only, no page | `fromBrowser`, `loopback` | Kept |
| GET on the endpoint: 405 (no server stream offered) | `Door.handle` | Kept |
| Tools: `tools/list`, `tools/call`; an unknown tool is -32602; a tool that fails says so with `isError` | `mcpReply` | Kept |
| Tool `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) on every tool, `title` on the window tools (decision 0018) | `DOOR_ANNOTATIONS`, `WINDOW_TOOLS` | Kept (since 2026-12-02) |
| Arguments of their own JSON types (booleans, numbers, arrays) taken, beside the words older clients send | `mcpReply` | Kept (since 2026-12-02) |
| `instructions` in the handshake's result: the bridge's callers `MOZEL_INSTRUCTIONS` | `mcpReply`, `shared/mozel-mcp.ts` | Kept (since 2026-12-02) |
| Resources, declared only where offered (`capabilities.resources`): `resources/list`, `resources/read` (whole text, its `mimeType`), `resources/templates/list` (none); an unknown address -32002 with its `uri`; a caller not let read one -32000 with why | `mcpReply`, `mozelResources` | Kept (since 2026-12-02): `mozel://guide`, `mozel://state` |
| `resources/subscribe` and `notifications/resources/updated` | — | Not offered (no server stream) |
| Prompts | — | Not offered (`prompts/list` is -32601) |
| `ping` | `mcpReply` | Kept |
| Authorization: Protected Resource Metadata (RFC 9728), `WWW-Authenticate` on 401, OAuth 2.1 endpoints for agents that sign in | — | Removed with the keys for agents outside Mozel (`door-oauth.ts`): the door answers the bridge's key and a conversation's token only, and an unknown token gets a plain 401 |
| The stateless revision 2026-07-28 (`server/discover`, `resultType`, `Mcp-Method` and `Mcp-Name`, no `initialize`) | — | Not built: a client that names it is told the versions spoken |
| The message shapes of 2025-11-25, checked over HTTP for each kind of caller (a T3 thread's and an Orca chat's agent through the bridge, a caller the bridge cannot name): the handshake, a notification's 202, ping, tools (names, schemas, annotations), resources, errors, the version header | `tests/mcp-conformance.test.ts` | Kept (since 2026-12-02; fails on the code before at the annotations) |
| The official conformance suite (`@modelcontextprotocol/conformance`) and MCP Inspector | — | Not run (neither is a dependency of the project, and they would come through `npx`) |

## Agent Client Protocol (ACP): Mozel as a client

`src/main/agent/acp-driver.ts`, `src/shared/agent-acp.ts`, `src/main/agent/rpc.ts`. Version 1 (schema 1.33.0 of
2026-11-18). Held to a recording of Claude's ACP adapter (`tests/fixtures/acp/`) and to `e2e/fixtures/fake-acp.mjs`.

| Rule | State |
|---|---|
| `initialize` first, with version 1 and `clientInfo`; an agent that answers with another version is not talked to and the user is told | Kept |
| Capabilities left out are unsupported: Mozel offers no file system and no terminal (the agent reads and writes by itself, asking leave) | Kept |
| An MCP server over HTTP only to an agent that says `mcpCapabilities.http`; `systemPrompt` and `additionalDirectories` only where offered | Kept |
| `session/load` only with `loadSession`; `session/resume` and `session/fork` only where offered (fork is unstable in the protocol) | Kept |
| Prompt content by `promptCapabilities` (images only where taken) | Kept |
| `session/request_permission` answered with a chosen option or `cancelled`; on `session/cancel` every pending one answered `cancelled` | Kept |
| `$/cancel_request`: a request the agent takes back is answered -32800 at once and leaves the screen | Kept (since 2026-11-19) |
| `plan` replaces the list; config options before modes; unknown categories and updates ignored | Kept |
| Unknown methods -32601; unknown notifications ignored | Kept |
| `authenticate` with a method from `authMethods` (an agent that needs a sign-in) | Not built |
| Elicitation, `session/list`, `session/close`, `logout` | Not offered (optional) |

## Agent2Agent (A2A)

Not spoken. Version 1.0.1 (2026-05-28) is current. Its maintainers and ACP's both place it between independent agents
or services, not inside one app: Mozel's own lead, child and teammate messages go through its MCP tools
(`start_task`, `message_teammate`, `read_task`), which is what both recommend for agents within one application. Where
it could fit later, as an outward adapter: a client that hands a task to a remote A2A agent and shows its states, or a
server that offers a Mozel task to outside callers (then a second listener with TLS and authentication on every
request). No coding CLI Mozel runs speaks A2A natively today.

## Claude Code's stream-json channel: when a helper ends

Not an open protocol: Claude Code's own channel (`src/shared/agent-claude.ts`). Seen on 2026-11-21 in two real runs of
Claude Code 2.1.319 on `claude-haiku-5-5`, driven through Mozel and kept as
`tests/fixtures/claude/helper-rests.jsonl` and `helper-during.jsonl`. This version starts every sub-agent (a helper) in
the background: its Agent call answers "Async agent launched" at once, and the turn ends while the helper works.

**The helper ends while the conversation rests** (`helper-rests`). The helper's last words come as a whole `assistant`
frame under its call (`parent_tool_use_id`, no stream events), then `system`/`task_updated` (`patch.status`
`completed`, `end_time`), `system`/`task_notification` (`task_id`, `run_id`, `tool_use_id`, `status`, `output_file`,
`summary`: the helper's last words, `usage`: tokens, tool uses, time) and `background_tasks_changed` with no tasks. Then,
with nothing written to it, the program **begins a turn by itself**, about a second later: `system`/`init` again,
`system`/`status` `requesting` naming no message of the user's (`user_message_uuids` absent; a turn of the user's names
its message there), the answer streamed at the top level, and a `result` with `origin: {kind: "task-notification",
producer: "session-task", runId}` and no `user_message_uuid`. No `command_lifecycle` frames come for it. The frames
kept from the runs of 2026-11-20 have the same shape (they were not read that far then).

**The helper ends while a message of the user's is at work** (`helper-during`). The same `system` frames, then the end is
taken into the running turn before its next request: a `user` frame with `isReplay: true`, the same `origin`, and the
message the agent is given (`<task-notification>` with `<task-id>`, `<tool-use-id>`, `<output-file>`, `<status>`,
`<summary>Agent "…" finished</summary>`, `<result>`, `<usage>`). One `result` ends the turn, naming the user's message;
no turn of the program's own follows. Commands that run long in the foreground are named as tasks too (`task_started`,
`task_type` `local_bash`, `is_backgrounded: false`; a helper's with `owned_by_subagent: true` and `parent_task_id`) and
notified when they end.

**Cost.** `total_cost_usd` and `modelUsage` count the whole run of the program: a second turn's result says the first's
cost and its own. `model_usage_since_last_result` says what each model cost since the result before (a helper at work
behind the conversation meanwhile included).

| What Mozel does | Where | State |
|---|---|---|
| A `status` `requesting` that names no message of the user's, while no turn is under way, opens a turn of the program's own; its result ends it | `ClaudeTranslator.ownTurn` | Kept |
| The engine opens that turn as its own turns open (written at once, told when it ends); while a turn of Mozel's runs or is being begun, what the program says goes into that one | `AgentEngine.fromDriver` | Kept |
| The turn is headed by a quiet line of what ended (`origin: 'behind'`, "The helper “…” finished."), never by a message of the user's | `behindWords`, `ConversationHost.slip` | Kept |
| A notification taken into a running turn is said there by the same line, once per task; a helper's own helpers and long foreground commands are no news | `ClaudeTranslator.notified` | Kept |
| A helper counts at work (the orbit) from its `task_started` to its `task_notification` | `system()`, `summaryOf` | Kept (since 2026-11-20) |
| A turn's cost is `model_usage_since_last_result`, where the program says it; `total_cost_usd` only where it does not | `ClaudeTranslator.result` | Kept |
| A command sent to the background (`run_in_background`) that ends while the conversation rests: the same turn, "The command “…” finished." | — | Built, not seen in a real run |
| A helper that fails or is stopped; a message sent in the instant the program begins its own turn (what the program then sends, and whether Mozel ends the user's turn at the program's own result) | — | Not tried |

## Claude Code's stream-json channel: the plan's usage (`get_usage`)

Not an open protocol: Claude Code's own control request, experimental in its own words ("the response shape may
change"). Seen on 2026-11-21 in two real runs of Claude Code 2.1.319 (no ordinary prompt was sent, so no model ran), started as Mozel starts it: print mode, stream-json in and out, `--setting-sources ''`,
no MCP servers, no session file, the environment of a Claude Code session it was started from taken out. Kept as
`tests/fixtures/claude/get-usage.jsonl` and `usage-command.jsonl`, scrubbed before they were saved: the account's email
and organisation, every id, paths under the home folder, the expiry of the sign-in, and the part of `/usage`'s text that
counts the machine's sessions.

**The request**, written after `initialize` has been answered:
`{"type":"control_request","request_id":…,"request":{"subtype":"get_usage","skip_behaviors":true}}`. `skip_behaviors`
leaves out the scan of the week's transcripts on the machine ("for callers that need only the plan rate limits, such as
a usage meter", the program's schema). The answer came 0.3 to 0.4 s later, a `control_response` with `subtype: success` and in
its `response`:

- `session`: `total_cost_usd` 0, `total_api_duration_ms` 0, `model_usage` `{}` (nothing ran);
- `subscription_type`: the plan's name; `rate_limits_available`: `true`;
- `rate_limits`: the windows its schema names, `five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`,
  `seven_day_oauth_apps`, each `{ utilization: 0 to 100, resets_at: ISO 8601 with microseconds }` or `null`;
  `model_scoped: [{ display_name, utilization, resets_at }]` (the week of one model, by the server's name for it);
  `extra_usage` (`is_enabled`, `monthly_limit`, `used_credits`, `utilization`, `currency`). In the recorded runs `five_hour`
  was `null` (no five-hour window under way), `seven_day` had a number, the Opus and Sonnet weeks were `null`, and
  `model_scoped` held one row;
- beyond the schema, the server's own answer passed along: 25 more keys under `rate_limits` (code names, all
  `null` here), `limits[]` (`kind` `weekly_all` or `weekly_scoped`, `group`, `percent`, `severity`, `resets_at`, `scope`,
  `is_active`), `spend`, `seven_day_breakdown` (shares by surface), `weekly_scoped_shares`. Mozel reads none of these;
- `behaviors: null` (skipped).

For an API key, Bedrock, Vertex or a sign-in without the profile's scope the schema says `rate_limits_available: false`
and `rate_limits: null` (not seen: the recorded runs signed in with a plan). A program without the request answers it with an
error (2.1.319's own text for a host that cannot: "get_usage is not supported in this context").

**`/usage` as a message** (the second run only). Sent as a `user` frame after `get_usage` was answered; `command_lifecycle`
`queued`, `started`, then 7.8 s later (the program scans the machine's transcripts for its report) `system`/`init`
(`claude_code_version` 2.1.319), one `assistant` frame with `model: "<synthetic>"` and every token count 0, its text, a
`usage_report` beside it (`session`, `rate_limits.limits[]`, `extra_usage`) and `local_command_run`; then a `result` with
`num_turns: 0`, `duration_api_ms: 0`, `total_cost_usd: 0`, input, output and cache tokens 0, `modelUsage: {}`,
`local_command: "usage"`. **No model turn, nothing spent.** Its text also carries the scan of the machine's sessions
(requests and sessions of the last day and week), and it takes seconds: Mozel asks `get_usage`, never `/usage`.

**`rate_limit_event`.** None came in either run (no request went to the model), so **`unifiedWindows` was not seen**.
Its shape is read from 2.1.319's own schema (in the program's file): at the top `status` (`allowed`, `allowed_warning`,
`rejected`), `resetsAt` (seconds), `rateLimitType` (`five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`,
`seven_day_overage_included`, `overage`), `utilization` (a share, "usually 0-1", past 1 beyond a cap); and, "@internal",
`unifiedWindows` with `five_hour`, `seven_day` and `seven_day_overage_included`, each `{ utilization (a share), resetsAt,
status?, surpassedThreshold? }`, "absent until the first response carrying these headers is observed". The program's own
table of names calls `seven_day_overage_included` "Fable limit": the week of that model.

| What Mozel does | Where | State |
|---|---|---|
| Asks `get_usage` (with `skip_behaviors`) when the handshake is answered, after a turn at most every 3 minutes, 5 s after a window it named resets, when the meter's detail is opened (at most every 20 s by the pointer, 2 s by a press) | `claudeLines.usage`, `usage-rules.ts`, `claude-driver.ts` | Kept |
| A program in Mozel's keeper (`docs/decisions/0012-agent-keeper.md`): the same rules are kept in Mozel (`KeptSession`), and each ask is the keeper's message `run.askUsage` (the run's id and nothing else; the keeper's protocol 2), on which the keeper writes the same `get_usage` line; its own driver asks nothing by itself, so nothing is asked while Mozel is closed. A run taken up after Mozel opened again is asked once it has caught up. A keeper of protocol 1 is never sent the message | `kept-driver.ts`, `keeper/runs.ts`, `keeper-wire.ts` | Kept |
| Reads only the schema's fields; a shape it does not know, or a read that failed, gives no numbers and keeps what was known, never an error or a notice | `claudePlanUsage`, `ClaudeTranslator.answered` | Kept |
| A program that does not know the request (its error says unknown or unsupported) is not asked again; one that failed to read the limits is, later | `ClaudeTranslator.canAskUsage` | Kept |
| `rate_limits_available: false`: no numbers; the meter is a way to claude.ai's page of usage | `claudePlanUsage`, `usageMeterEl` | Kept, not seen |
| `rate_limit_event` between asks: the window that binds, and every window of `unifiedWindows`, fold into what `get_usage` said (a frame without numbers keeps them until the window resets) | `claudeUsage`, `mergeUsage` | Kept; `unifiedWindows` from the schema, not seen |
| The account's email and organisation in the handshake's answer are not read into anything Mozel keeps or shows | `claudeCatalog` | Kept (a test on the recording) |
| `/usage`'s `usage_report` as a second source | — | Not used (it scans the machine's transcripts, takes seconds, and would be a turn in the user's conversation) |

## Codex's app server: the plan's usage

`src/main/agent/codex-driver.ts`, `src/shared/agent-codex.ts`. Read from the strings of an installed Codex 0.169
program and from its published schema; **not run** against the real program.

| Rule | State |
|---|---|
| `account/rateLimits/read` after `initialized`, with `{ excludeResetCreditDetails: true }` (the meter shows nothing a reset would credit); a Codex that refuses the parameter is asked without it; one that refuses both (an API key) is not asked again | Kept |
| Its answer: `rateLimits` (Codex's own limit) and `rateLimitsByLimitId` (every limit by its id: a model's own); each `RateLimitSnapshot` has `limitId`, `limitName`, `primary` and `secondary` windows (`usedPercent`, `windowDurationMins`, `resetsAt` in seconds), `planType`. Windows are named by their length; a model's limit is a scoped window of its own, named after `limitName` | Kept |
| `account/rateLimits/updated` (one snapshot): the windows of that limit replace their namesakes; the others stay | Kept |
| Asked again when the meter's detail is opened (20 s by the pointer, 2 s by a press) | Kept |
| `rateLimitResetCredits`, `rateLimitUpsell`, `credits`, `rateLimitReachedType` | Not read |
