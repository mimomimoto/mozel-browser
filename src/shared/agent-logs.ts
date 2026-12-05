// Tokens counted from the session logs the agents' own programs keep on this Mac: Claude Code's
// `~/.claude/projects/**/*.jsonl`, Codex's `~/.codex/sessions/**/*.jsonl`, Gemini CLI's `~/.gemini/tmp/<project>/chats/`,
// Qwen Code's `~/.qwen/projects/<project>/chats/*.jsonl` and OpenCode's database `~/.local/share/opencode/opencode*.db`
// (every agent CLI's logs on this Mac, under the same limits). One line (or one row)
// at a time is parsed and only its usage figures, its model, its time and its folder are taken; the message's words, a
// tool's input and output and everything else are dropped at once, never kept, never logged. No network, no credential,
// no login file.
//
// The shapes are the programs' own, read from their files' keys only, from T3 Code's readers of the same
// files (`apps/server/src/provider/Drivers/claudeUsage.ts`, `codexUsage.ts`) and from the programs' installed code:
// - Claude Code: an `assistant` line's `message.usage` (`input_tokens`, `cache_read_input_tokens`,
//   `cache_creation_input_tokens`, `output_tokens`), `message.model`, `message.id`, `requestId`, `timestamp`, `cwd`. A
//   message is written once per content block with the same id and figures, and a resumed or forked session copies
//   earlier messages into its own file: each key counts once.
//   `<synthetic>` is Claude Code's model for placeholders that never reached the API.
// - Codex: `session_meta.payload.cwd`; `turn_context.payload.model` and `.cwd` (a `token_count` names no model: the last
//   turn's carries on); `token_usage_record.payload.usage` with a `response_id` (one per request, Codex's request ledger),
//   else, in older files without it, `event_msg` `token_count`'s `info.last_token_usage` counted when its
//   `info.total_token_usage` moved (the same snapshot written again is not a new request). Codex's `input_tokens` holds
//   the cached ones: its `total_tokens` is input and output.
// - Gemini CLI (0.68, its bundled `ChatRecordingService`): a session file of JSON lines, its first the session's
//   metadata, then each message; a `gemini` message has `id`, `timestamp`, `model` and `tokens` (`input`, `output`,
//   `cached`, `thoughts`, `tool`, `total`: the API's usage metadata, `input` holding the cached). A message is appended
//   again whenever it changes (its tokens come after its words): each id counts once, when it has tokens. Older versions
//   wrote one JSON file per session with the same messages in `messages`. The folder is the project's: its directory's
//   `.project_root`, or the registry `projects.json` (main/agent-logs.ts).
// - Qwen Code (0.29, its bundled `ChatRecordingService`): JSON lines, an `assistant` record with `uuid`, `timestamp`,
//   `cwd`, `model` and `usageMetadata` (`totalTokenCount`, `promptTokenCount`, `candidatesTokenCount`,
//   `thoughtsTokenCount`); a record written again keeps its uuid: each counts once.
// - OpenCode (2.3, its database): `session_message` rows of type `assistant`, whose JSON holds `model.id`, `tokens`
//   (`input`, `output`, `reasoning`, `cache.read`, `cache.write`) and `time.completed`; the folder is the session's
//   `directory`. OpenCode 1.x kept the same figures in `message` (`role`, `modelID`, `tokens`, `path.cwd`). Only these
//   fields are asked of the database (`json_extract` in main/agent-logs.ts): a message's words never leave it.
// - GitHub Copilot CLI (1.0.120): `~/.copilot/session-state/<session>/events.jsonl`, totals by model at a session's
//   shutdown (`copilotUsageOf`).
// Not read, for want of anything to count: Cursor's agent keeps no tokens per request on disk (its chats' `store.db`
// holds a context meter only), and Amp's current builds keep threads and usage on its server (older ones wrote
// `~/.local/share/amp/threads/*.json`; not read).
//
// Pure: no files, no Electron.

/** The programs whose logs are read, by the ids the hosts give their providers. */
export const LOG_PROVIDERS: readonly string[] = ['claude', 'codex', 'gemini', 'qwen', 'opencode', 'copilot'];

/** One request's tokens as a log tells of it. `key`: what names it across files (counted once); null where none does. */
export interface LogUsage {
  key: string | null;
  at: number;
  tokens: number;
  /** The program's id (`LOG_PROVIDERS`). */
  provider: string;
  model: string;
  /** The folder the program ran in; '' where the log does not say. */
  cwd: string;
}

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
const time = (value: unknown): number => (typeof value === 'string' ? Date.parse(value) : NaN);

/** What a line of Claude Code's log must hold to be read at all (its JSON is written without spaces). */
export const CLAUDE_MARK = '"usage":';
export const CLAUDE_SYNTHETIC = '<synthetic>';

/**
 * A line of Claude Code's log: its usage, or nothing. The parsed line is dropped when this returns; only the fields
 * named here leave it. An advisor's call inside the message (`usage.iterations`, `advisor_message`) is its own usage under
 * its own model.
 */
export function claudeUsageOf(line: string): LogUsage[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  const record = rec(parsed);
  if (record['type'] !== 'assistant') return [];
  const message = rec(record['message']);
  const usage = rec(message['usage']);
  const at = time(record['timestamp']);
  const model = str(message['model']).slice(0, 80);
  if (!Number.isFinite(at) || model === '' || model === CLAUDE_SYNTHETIC || Object.keys(usage).length === 0) return [];
  const messageId = str(message['id']);
  const requestId = str(record['requestId']);
  const key = messageId || requestId ? `claude:${messageId}:${requestId}` : null;
  const cwd = str(record['cwd']).slice(0, 1024);
  const total = (u: Rec): number => count(u['input_tokens']) + count(u['cache_read_input_tokens']) + count(u['cache_creation_input_tokens']) + count(u['output_tokens']);
  const out: LogUsage[] = [];
  const own = total(usage);
  if (own > 0) out.push({ key, at, tokens: own, provider: 'claude', model, cwd });
  const iterations = Array.isArray(usage['iterations']) ? usage['iterations'] : [];
  iterations.forEach((raw, index) => {
    const advisor = rec(raw);
    const advisorModel = str(advisor['model']).slice(0, 80);
    if (advisor['type'] !== 'advisor_message' || advisorModel === '' || advisorModel === CLAUDE_SYNTHETIC) return;
    const tokens = total(advisor);
    if (tokens > 0) out.push({ key: key === null ? null : `${key}:advisor:${index}`, at, tokens, provider: 'claude', model: advisorModel, cwd });
  });
  return out;
}

/** What Codex's reader carries from line to line of one file (kept with the file's place, so a later read goes on). */
export interface CodexCarry {
  model: string;
  cwd: string;
  /** The file has a request ledger (`token_usage_record` with `response_id`): its snapshots are not counted. */
  ledger: boolean;
  /** The last `total_token_usage` seen, as text: a snapshot written again is not a new request. */
  lastTotal: string;
}

export const emptyCodexCarry = (): CodexCarry => ({ model: '', cwd: '', ledger: false, lastTotal: '' });


const codexTokens = (u: Rec): number => (typeof u['total_tokens'] === 'number' ? count(u['total_tokens']) : count(u['input_tokens']) + count(u['output_tokens']));

/** A line of Codex's log: its usage, or nothing; `carry` is updated (the model, the folder, the last snapshot). */
export function codexUsageOf(line: string, carry: CodexCarry): LogUsage[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  const record = rec(parsed);
  const type = str(record['type']);
  const payload = rec(record['payload']);
  if (type === 'session_meta') {
    if (!carry.cwd) carry.cwd = str(payload['cwd']).slice(0, 1024);
    return [];
  }
  if (type === 'turn_context') {
    if (str(payload['model'])) carry.model = str(payload['model']).slice(0, 80);
    if (str(payload['cwd'])) carry.cwd = str(payload['cwd']).slice(0, 1024);
    return [];
  }
  const at = time(record['timestamp']);
  if (!Number.isFinite(at) || carry.model === '') return [];
  if (type === 'token_usage_record') {
    const responseId = str(payload['response_id']);
    if (!responseId) return [];
    carry.ledger = true;
    const tokens = codexTokens(rec(payload['usage']));
    return tokens > 0 ? [{ key: `codex:${responseId}`.slice(0, 300), at, tokens, provider: 'codex', model: carry.model, cwd: carry.cwd }] : [];
  }
  if (str(payload['type']) !== 'token_count') return [];
  const info = rec(payload['info']);
  const totalRaw = info['total_token_usage'];
  const total = totalRaw && typeof totalRaw === 'object' ? JSON.stringify(totalRaw) : '';
  const last = rec(info['last_token_usage']);
  if (carry.ledger) {
    carry.lastTotal = total || carry.lastTotal;
    return [];
  }
  if (total !== '' && total === carry.lastTotal) return [];
  if (total !== '') carry.lastTotal = total;
  const tokens = codexTokens(last);
  return tokens > 0 ? [{ key: null, at, tokens, provider: 'codex', model: carry.model, cwd: carry.cwd }] : [];
}

// ----- Gemini CLI, Qwen Code, OpenCode ------------------------------------------------------------------------------

/** What a line of Gemini CLI's or Qwen Code's log must hold to be read at all (their JSON is written without spaces). */
export const GEMINI_MARK = '"tokens":{';
export const QWEN_MARK = '"usageMetadata":{';

/** A Gemini CLI message (a line of its session, or one of an older file's `messages`): its usage, or nothing. */
function geminiMessage(record: Rec, cwd: string): LogUsage[] {
  if (record['type'] !== 'gemini') return [];
  const usage = rec(record['tokens']);
  const id = str(record['id']);
  const at = time(record['timestamp']);
  if (!id || !Number.isFinite(at)) return [];
  const tokens = count(usage['total']) || count(usage['input']) + count(usage['output']) + count(usage['thoughts']) + count(usage['tool']);
  return tokens > 0 ? [{ key: `gemini:${id}`.slice(0, 300), at, tokens, provider: 'gemini', model: str(record['model']).slice(0, 80), cwd: cwd.slice(0, 1024) }] : [];
}

/** A line of Gemini CLI's session (`cwd`: the project's folder, from where the file lies). */
export function geminiUsageOf(line: string, cwd: string): LogUsage[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  return geminiMessage(rec(parsed), cwd);
}

/** An older Gemini CLI session, one JSON file (`{ sessionId, messages: [...] }`): the usage of each of its messages. */
export function geminiFileUsage(text: string, cwd: string): LogUsage[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const record = rec(parsed);
  const messages = record['messages'];
  return Array.isArray(messages) ? messages.flatMap((one) => geminiMessage(rec(one), cwd)) : [];
}

/** A line of Qwen Code's session: an assistant record's usage, or nothing. */
export function qwenUsageOf(line: string): LogUsage[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  const record = rec(parsed);
  if (record['type'] !== 'assistant') return [];
  const usage = rec(record['usageMetadata']);
  const id = str(record['uuid']);
  const at = time(record['timestamp']);
  if (!id || !Number.isFinite(at)) return [];
  const tokens = count(usage['totalTokenCount']) || count(usage['promptTokenCount']) + count(usage['candidatesTokenCount']) + count(usage['thoughtsTokenCount']);
  return tokens > 0 ? [{ key: `qwen:${id}`.slice(0, 300), at, tokens, provider: 'qwen', model: str(record['model']).slice(0, 80), cwd: str(record['cwd']).slice(0, 1024) }] : [];
}

/**
 * A row OpenCode's database gave (main/agent-logs.ts asks for these columns only): `id`, `at` (ms), `model`, `cwd`, and
 * the figures `total`, `input`, `output`, `reasoning`, `cache_read`, `cache_write`. Its total where it has one, else the
 * parts (OpenCode's `input` leaves the cache out).
 */
export function openCodeUsageOf(row: Rec): LogUsage[] {
  const id = str(row['id']);
  const at = typeof row['at'] === 'number' ? row['at'] : NaN;
  if (!id || !Number.isFinite(at)) return [];
  const tokens = count(row['total']) || count(row['input']) + count(row['output']) + count(row['reasoning']) + count(row['cache_read']) + count(row['cache_write']);
  return tokens > 0 ? [{ key: `opencode:${id}`.slice(0, 300), at, tokens, provider: 'opencode', model: str(row['model']).slice(0, 80), cwd: str(row['cwd']).slice(0, 1024) }] : [];
}

/** What GitHub Copilot CLI's reader carries through one session's events: its folder, and what each model counted so far. */
export interface CopilotCarry {
  cwd: string;
  counted: Record<string, number>;
}

export const emptyCopilotCarry = (): CopilotCarry => ({ cwd: '', counted: {} });

/** The events of Copilot CLI's log that are read at all. */
export const COPILOT_MARKS = ['"session.start"', '"session.shutdown"'];

/**
 * A line of GitHub Copilot CLI's session log (1.0.120, `~/.copilot/session-state/<session>/events.jsonl`; its SDK's
 * `session-events.d.ts`): `session.start` names the folder (`data.context.cwd`); `session.shutdown` holds the session's
 * totals by model (`data.modelMetrics.<model>.usage`: `inputTokens`, which holds the cache's, and `outputTokens`). Its
 * per-request event (`assistant.usage`) is not written to the file, so a session's tokens land in the hour it shut down.
 * A shutdown after a resume is taken to hold the session so far: only what grew since the last one counts (`carry`).
 */
export function copilotUsageOf(line: string, carry: CopilotCarry, session: string): LogUsage[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  const record = rec(parsed);
  const payload = rec(record['data']);
  if (record['type'] === 'session.start') {
    const info = rec(payload['context']);
    if (!carry.cwd) carry.cwd = str(info['cwd']).slice(0, 1024);
    return [];
  }
  if (record['type'] !== 'session.shutdown') return [];
  const at = time(record['timestamp']);
  if (!Number.isFinite(at)) return [];
  const out: LogUsage[] = [];
  for (const [name, raw] of Object.entries(rec(payload['modelMetrics']))) {
    const usage = rec(rec(raw)['usage']);
    const total = count(usage['inputTokens']) + count(usage['outputTokens']);
    const model = name.slice(0, 80);
    const before = carry.counted[model] ?? 0;
    if (total <= before) continue;
    carry.counted[model] = total;
    out.push({ key: `copilot:${session}:${model}:${total}`.slice(0, 300), at, tokens: total - before, provider: 'copilot', model, cwd: carry.cwd });
  }
  return out;
}

// ----- the counts kept -----------------------------------------------------------------------------------------------------

/** How long the counts are kept (the longest window a widget asks for is 30 days). */
export const LOG_KEEP_MS = 31 * 24 * 60 * 60 * 1000;

/** The hour a moment falls in (its start), the bucket's key. */
export const hourOf = (at: number): number => Math.floor(at / 3_600_000) * 3_600_000;

/** One bucket of counted tokens: an hour, a provider, a model, a folder. */
export interface LogBucket {
  hour: number;
  provider: string;
  model: string;
  cwd: string;
  tokens: number;
}

/** A usage added to the buckets (by hour, provider, model and folder). */
export function addToBuckets(buckets: Map<string, LogBucket>, usage: LogUsage): void {
  const hour = hourOf(usage.at);
  const id = `${hour}\u0000${usage.provider}\u0000${usage.model}\u0000${usage.cwd}`;
  const bucket = buckets.get(id);
  if (bucket) bucket.tokens += usage.tokens;
  else buckets.set(id, { hour, provider: usage.provider, model: usage.model, cwd: usage.cwd, tokens: usage.tokens });
}

/**
 * The project of a folder: the one whose root holds it (the longest such root), else the folder's own name. A worktree
 * inside a project's folder is the project's.
 */
export function projectOfFolder(cwd: string, roots: ReadonlyArray<{ root: string; name: string }>): string {
  if (!cwd) return '';
  const clean = cwd.replace(/[\\/]+$/, '');
  let best: { root: string; name: string } | null = null;
  for (const one of roots) {
    const root = one.root.replace(/[\\/]+$/, '');
    if (root === '' || !(clean === root || clean.startsWith(`${root}/`) || clean.startsWith(`${root}\\`))) continue;
    if (!best || root.length > best.root.length) best = { root, name: one.name };
  }
  if (best) return best.name.slice(0, 80);
  // No project of Mozel's or a host's holds it: the folder's own name, a Claude Code worktree's being its repository's
  // (`<repository>/.claude/worktrees/<name>`).
  const own = clean.replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, '');
  return (own.split(/[\\/]/).filter(Boolean).pop() ?? '').slice(0, 80);
}
