// Claude Code, spoken to over its own stream-json channel (docs/decisions/0007-agent-ui.md).
//
// `claude --print --input-format stream-json --output-format stream-json` reads one JSON object
// a line on its input (the user's messages, and control requests) and writes one a line on its
// output (what the model says and does, and control requests of its own: "may I use this
// tool?"). This file is that protocol without a process: the arguments, the lines Mozel writes,
// and a translator from the lines Claude Code writes to the events of shared/agent.ts.
//
// The frames and their fields were taken from sessions recorded with Claude Code 2.1.319
// (tests/fixtures/claude), and from Zeron's driver (crates/harness/src/claude, MIT), which
// speaks the same channel. The translator reads only what it needs and lets everything else
// pass: a newer Claude Code must not break a conversation by saying more.

import { behindWords, callUses, describeTool, diffFromHunks, diffOfTexts, type BehindEnd, type UsageReport, type UsageWindow, type AgentAccess, type AgentBackgroundTask, type AgentAnswer, type AgentCatalog, type AgentEvent, type AgentQuestion, type AgentRequest, type AgentTodo, type PermissionChoice, type ToolKind } from './agent.ts';
import { claudePermissionUpdates, claudeRemovals, commandRuleName, type ReachOffer } from './approval-reach.ts';

export interface ClaudeLaunch {
  model: string | null;
  effort: string | null;
  access: AgentAccess;
  plan: boolean;
  /** The session to go on with, and, when the conversation was taken back, the last message that still counts. */
  resume: string | null;
  resumeAt: string | null;
  /** Where the agent may ask Mozel for a task to be started (an MCP server on this machine), with the token that lets it; null when it may not. */
  door?: { url: string; token: string } | null;
  /** Folders it may read besides its own (the files the user attached to answers). */
  readDirs?: string[];
  /** Told besides its own instructions (Mozel's memory for every agent): appended to its system prompt. */
  instructions?: string | null;
  /** In its own sandbox. */
  sandboxed?: boolean;
}

/**
 * Claude Code's own sandbox, for one run (code.claude.com/docs/en/sandboxing): writes to its folder,
 * its temporary folder and its `--add-dir` folders only; no site but those the user allows as they are asked for; it
 * fails to start rather than run without it; and a command may not ask to run outside it.
 */
export const CLAUDE_SANDBOX = { sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, network: { allowedDomains: [] as string[] } } };

/** Claude Code's own name for what the agent may do. */
export function claudeMode(access: AgentAccess, plan: boolean): string {
  if (plan) return 'plan';
  return access === 'supervised' ? 'default' : access === 'accept-edits' ? 'acceptEdits' : access === 'auto' ? 'auto' : 'bypassPermissions';
}

/** The arguments after the program's own (the preset's): everything a session is started with. */
export function claudeArgs(launch: ClaudeLaunch): string[] {
  const args = [
    '--print',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    // Asked for by Claude Code beside --print with stream-json.
    '--verbose',
    '--include-partial-messages',
    '--replay-user-messages',
    // Newer models say nothing readable of their thinking unless a summary is asked for.
    '--thinking-display',
    'summarized',
    // Permission prompts come to this channel as control requests instead of being refused.
    '--permission-prompt-tool',
    'stdio',
    '--permission-mode',
    claudeMode(launch.access, launch.plan),
  ];
  // Full access has to be there from the start: the mode cannot be switched to it later
  // otherwise. Under a plan it is only made available, so that approving the plan can go on to it.
  if (launch.access === 'full') args.push(launch.plan ? '--allow-dangerously-skip-permissions' : '--dangerously-skip-permissions');
  if (launch.model) args.push('--model', launch.model);
  if (launch.effort) args.push('--effort', launch.effort);
  for (const dir of launch.readDirs ?? []) args.push('--add-dir', dir);
  if (launch.instructions) args.push('--append-system-prompt', launch.instructions);
  if (launch.sandboxed) args.push('--settings', JSON.stringify(CLAUDE_SANDBOX));
  if (launch.resume) {
    args.push(`--resume=${launch.resume}`);
    // Taken back: the conversation goes on from that message, as a session of its own (the
    // one it was stays as it is, so nothing is lost if this goes wrong).
    if (launch.resumeAt) args.push('--resume-session-at', launch.resumeAt, '--fork-session');
  }
  // One more server of the Model Context Protocol, beside whatever the user has set up themselves: Mozel's own, on this machine.
  if (launch.door) args.push('--mcp-config', JSON.stringify({ mcpServers: { mozel: { type: 'http', url: launch.door.url, headers: { Authorization: `Bearer ${launch.door.token}` } } } }));
  return args;
}

export interface ClaudeImage {
  mediaType: string;
  /** Base64, without a data: prefix. */
  data: string;
}

const line = (value: unknown): string => `${JSON.stringify(value)}\n`;

/** The control requests Mozel sends, by what they ask. */
export type ClaudeControl = 'initialize' | 'interrupt' | 'mode' | 'model' | 'stop' | 'usage';

/**
 * Where a command sent to the background writes what it prints, as Claude Code's result for it says ("Command running
 * in background with ID: X. Output is being written to: <file>.output."; Zeron's recordings of 2.1.312). Only an
 * absolute path to a `.output` file counts.
 */
export function backgroundOutput(text: string): { id: string | null; file: string } | null {
  const m = /Output is being written to: (\/\S*?\.output)(?=\.?(?:\s|$))/.exec(text);
  if (!m?.[1] || m[1].includes('/../')) return null;
  return { id: /running in background with ID: ([\w-]+)/.exec(text)?.[1] ?? null, file: m[1] };
}

/** A background task as the translator knows it: from the roster, the start of the task, and the call that began it. */
interface BackgroundTask {
  command: string;
  description: string;
  toolUseId: string | null;
  output: string | null;
}

/** The lines Mozel writes. */
export const claudeLines = {
  /** A message of the user's. `steer` puts it into the running turn: at its next step, or at once. */
  user(id: string, text: string, images: readonly ClaudeImage[] = [], steer: 'now' | 'next' | null = null): string {
    const content = images.length === 0 ? text : [...images.map((image) => ({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } })), { type: 'text', text }];
    return line({ type: 'user', uuid: id, ...(steer ? { priority: steer } : {}), message: { role: 'user', content }, parent_tool_use_id: null });
  },
  /**
   * `perTaskStopAffordance`: an interrupt then ends the turn and spares what runs in the background.
   * `promptSuggestions`: after each turn the program guesses the user's next message and sends it
   * as a `prompt_suggestion` frame (a small request of its own to the model, on the user's account).
   */
  initialize: (requestId: string, suggestions = false): string =>
    line({ type: 'control_request', request_id: requestId, request: { subtype: 'initialize', perTaskStopAffordance: true, ...(suggestions ? { promptSuggestions: true } : {}) } }),
  interrupt: (requestId: string): string => line({ type: 'control_request', request_id: requestId, request: { subtype: 'interrupt', cancel_queued: true } }),
  setMode: (requestId: string, mode: string): string => line({ type: 'control_request', request_id: requestId, request: { subtype: 'set_permission_mode', mode } }),
  setModel: (requestId: string, model: string | null): string => line({ type: 'control_request', request_id: requestId, request: { subtype: 'set_model', model } }),
  /** Ends one of its background tasks (a command it runs, by the id its roster gives); the roster then says it is gone. */
  stopTask: (requestId: string, taskId: string): string => line({ type: 'control_request', request_id: requestId, request: { subtype: 'stop_task', task_id: taskId } }),
  /**
   * The plan's usage, as the program reads it with its own sign-in (`get_usage`, 2.1.319). `skip_behaviors`: without the
   * scan of the week's transcripts on this machine that the answer could also carry ("for callers that need only the
   * plan rate limits, such as a usage meter", the program's own schema). No model runs for it.
   */
  usage: (requestId: string): string => line({ type: 'control_request', request_id: requestId, request: { subtype: 'get_usage', skip_behaviors: true } }),
  respond: (requestId: string, response: unknown): string => line({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } }),
  refuse: (requestId: string, error: string): string => line({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error } }),
};

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * The code a command left with, where a failed result says it: a line `Exit code N`, first or
 * last in its text (2.1.319 builds a failed command's result from `Exit code ${code}`, then what
 * it printed). Where the line is not there, the call simply failed.
 */
export function exitOf(text: string): { code: number | null; rest: string } {
  const lines = text.split('\n');
  const at = [0, lines.length - 1].find((index) => /^Exit code \d{1,3}$/.test((lines[index] ?? '').trim()));
  if (at === undefined) return { code: null, rest: text };
  const code = Number((lines[at] ?? '').trim().slice('Exit code '.length));
  lines.splice(at, 1);
  return { code, rest: lines.join('\n').trim() };
}

/** The text of a tool's result: a string, or blocks of which the text ones count. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  return list(content)
    .map((block) => {
      const b = obj(block);
      return b['type'] === 'text' ? str(b['text']) : b['type'] === 'image' ? '[a picture]' : b['type'] === 'tool_reference' ? str(b['tool_name']) : '';
    })
    .filter((text) => text !== '')
    .join('\n');
}

/** What Claude Code offers, from its answer to `initialize`. The account in that answer is never read. */
export function claudeCatalog(response: unknown): AgentCatalog {
  const r = obj(response);
  return {
    models: list(r['models'])
      .map(obj)
      .filter((model) => str(model['value']) !== '')
      .map((model) => ({ id: str(model['value']), name: str(model['displayName']) || str(model['value']), says: str(model['description']), efforts: list(model['supportedEffortLevels']).map(str).filter(Boolean) })),
    commands: list(r['commands'])
      .map(obj)
      .filter((command) => str(command['name']) !== '' && !str(command['name']).startsWith('__'))
      .map((command) => ({ name: str(command['name']), says: str(command['description']), hint: str(command['argumentHint']) })),
    modes: [],
    version: str(r['claude_code_version']) || null,
  };
}

interface PendingAsk {
  tool: string;
  input: unknown;
  suggestions: unknown[];
  toolUseId: string;
}

export interface ClaudeStep {
  events: AgentEvent[];
  /** Lines to write back at once (an answer Claude Code waits for and Mozel cannot give). */
  write: string[];
  /** The answer to the handshake, when this frame was it. */
  catalog: AgentCatalog | null;
  /**
   * Requests in `events` that would replace a whole file: Claude Code names the file and its
   * new content, not what is there now. Whoever can read the file (the driver) makes the
   * request's diff from the two; until then the request shows all of the content as new.
   */
  rewrites: Array<{ requestId: string; path: string; content: string }>;
}

/**
 * Reads Claude Code's frames, one at a time, into events. It keeps what it needs between
 * frames: which streamed block is open, which calls were refused, what was asked.
 */
/**
 * Claude Code's windows, by the names its own schema gives them (2.1.319: `get_usage`'s `rate_limits`, the
 * `rateLimitType` and `unifiedWindows` of `rate_limit_info`). `seven_day_overage_included` is the week of one model,
 * which the program itself calls "Fable limit" (its own table of names, read from the 2.1.319 binary): the same window
 * as `get_usage`'s `model_scoped` entry of that name.
 */
const CLAUDE_WINDOWS: Record<string, Pick<UsageWindow, 'key' | 'name' | 'short' | 'minutes' | 'scoped'>> = {
  five_hour: { key: 'five_hour', name: '5 hours', short: '5h', minutes: 300, scoped: false },
  seven_day: { key: 'seven_day', name: 'the week', short: 'Week', minutes: 10_080, scoped: false },
  seven_day_opus: { key: 'seven_day_opus', name: 'the week of Opus', short: 'Opus', minutes: 10_080, scoped: true },
  seven_day_sonnet: { key: 'seven_day_sonnet', name: 'the week of Sonnet', short: 'Sonnet', minutes: 10_080, scoped: true },
  seven_day_oauth_apps: { key: 'seven_day_oauth_apps', name: 'the week of other apps', short: 'Apps', minutes: 10_080, scoped: true },
  seven_day_overage_included: { key: 'model:Fable', name: 'the week of Fable', short: 'Fable', minutes: 10_080, scoped: true },
  overage: { key: 'overage', name: 'usage credits', short: 'Credits', minutes: null, scoped: true },
};

/** A model's own week (`model_scoped`), by the name the server gives it. */
const modelWindow = (name: string): Pick<UsageWindow, 'key' | 'name' | 'short' | 'minutes' | 'scoped'> => ({ key: `model:${name}`, name: `the week of ${name}`, short: name.length > 10 ? `${name.slice(0, 9)}…` : name, minutes: 10_080, scoped: true });

/** A share of a window as a percentage, 0 to 100. `rate_limit_info` gives a share (0 to 1, past 1 beyond a cap); anything above 1.5 is taken as a percentage already. */
const percentOf = (share: unknown): number | null => (typeof share === 'number' && Number.isFinite(share) ? Math.max(0, Math.min(100, Math.round(share > 1.5 ? share : share * 100))) : null);

/** A time the program gives in seconds, or as ISO 8601: milliseconds, or null where it is none. */
const timeOf = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value < 1e11 ? value * 1000 : value;
  if (typeof value !== 'string' || value.length > 64) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) && at > 0 ? at : null;
};

const windowState = (status: unknown, used: number | null): UsageWindow['state'] => (status === 'rejected' || (used ?? 0) >= 100 ? 'reached' : status === 'allowed_warning' ? 'warning' : 'ok');

/**
 * Claude Code's word on its limits with a turn (`rate_limit_info`): the window that binds now (its kind, where it stands,
 * how much of it is used where it says, when it begins anew in seconds), and, where the program sends them
 * (`unifiedWindows`, 2.1.319, "@internal"), every window it tracks. `spends`: the account goes on at its own cost, so
 * nothing is reached.
 */
export function claudeUsage(info: Record<string, unknown>, spends: boolean): UsageReport {
  const windows: UsageWindow[] = [];
  const unified = info['unifiedWindows'];
  if (unified && typeof unified === 'object' && !Array.isArray(unified)) {
    for (const [kind, raw] of Object.entries(unified as Record<string, unknown>)) {
      const known = CLAUDE_WINDOWS[kind];
      if (!known || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const w = raw as Record<string, unknown>;
      const used = percentOf(w['utilization']);
      if (used === null) continue;
      windows.push({ ...known, used, resetsAt: timeOf(w['resetsAt']), state: windowState(w['status'], used) });
    }
  }
  const kind = typeof info['rateLimitType'] === 'string' ? info['rateLimitType'] : '';
  const known = CLAUDE_WINDOWS[kind] ?? { key: kind || 'limit', name: kind.replace(/_/g, ' ') || 'the limit', short: 'Limit', minutes: null, scoped: kind !== '' };
  const used = percentOf(info['utilization']);
  const state = info['status'] === 'rejected' && !spends ? 'reached' : info['status'] === 'allowed_warning' ? 'warning' : 'ok';
  const same = windows.find((window) => window.key === known.key);
  // The window that binds is said by its own numbers above when they came; the top level only says that it is reached.
  if (same) {
    if (state === 'reached') same.state = 'reached';
  } else windows.unshift({ ...known, used, resetsAt: timeOf(info['resetsAt']), state });
  return { whole: false, windows };
}

/**
 * Claude Code's answer to `get_usage` (2.1.319; experimental in its own words, "the response shape may change"): the plan
 * (`subscription_type`), whether a plan's limits apply (`rate_limits_available`: false for an API key, Bedrock, Vertex or
 * a sign-in without the profile's scope), and each window as `{ utilization 0 to 100, resets_at ISO }`. Only the fields
 * its schema names are read; the rest of the server's answer that it passes along is not. Null where the answer says
 * nothing that can be shown (a shape this does not know, the limits not read this time): what was known stays.
 */
export function claudePlanUsage(answer: unknown): UsageReport | null {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return null;
  const a = answer as Record<string, unknown>;
  const plan = typeof a['subscription_type'] === 'string' && a['subscription_type'].length <= 40 ? a['subscription_type'] : null;
  if (a['rate_limits_available'] === false) return { whole: true, windows: [], plan, unavailable: true };
  const limits = a['rate_limits'];
  if (a['rate_limits_available'] !== true || !limits || typeof limits !== 'object' || Array.isArray(limits)) return null;
  const l = limits as Record<string, unknown>;
  const windows: UsageWindow[] = [];
  const add = (known: Pick<UsageWindow, 'key' | 'name' | 'short' | 'minutes' | 'scoped'>, raw: unknown): void => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || windows.some((window) => window.key === known.key)) return;
    const w = raw as Record<string, unknown>;
    const used = typeof w['utilization'] === 'number' && Number.isFinite(w['utilization']) ? Math.max(0, Math.min(100, Math.round(w['utilization']))) : null;
    if (used === null) return;
    windows.push({ ...known, used, resetsAt: timeOf(w['resets_at']), state: used >= 100 ? 'reached' : 'ok' });
  };
  for (const kind of ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'seven_day_oauth_apps'] as const) add(CLAUDE_WINDOWS[kind]!, l[kind]);
  for (const raw of Array.isArray(l['model_scoped']) ? l['model_scoped'].slice(0, 8) : []) {
    const name = raw && typeof raw === 'object' && typeof (raw as Record<string, unknown>)['display_name'] === 'string' ? ((raw as Record<string, unknown>)['display_name'] as string).trim() : '';
    // Opus and Sonnet where they have their own fields already.
    if (name === '' || name.length > 40 || windows.some((window) => window.key === `seven_day_${name.toLowerCase()}`)) continue;
    add(modelWindow(name), raw);
  }
  // Nothing it could read (the shape changed, or no window is under way): no numbers, and what was known stays.
  return windows.length === 0 ? null : { whole: true, windows, plan };
}

/** How a task's end is said, by the status its notification names; undefined for one that is no end. */
const behindEnd = (status: string): BehindEnd['status'] | undefined => (status === 'completed' || status === 'failed' ? status : status === 'stopped' || status === 'killed' ? 'stopped' : undefined);

export class ClaudeTranslator {
  /** The entry a streamed block writes into, by who speaks (the agent itself, or a sub-agent's call) and its kind. */
  private readonly open = new Map<string, string>();
  /** The same by block index of the message that streams, to find where a delta belongs. */
  private readonly blocks = new Map<string, { kind: 'text' | 'thinking' | 'tool'; id: string }>();
  private readonly asks = new Map<string, PendingAsk>();
  private readonly denied = new Set<string>();
  private readonly known = new Set<string>();
  private counter = 0;
  /**
   * Its own mark in the ids it makes (for what Claude Code gives no id: a block of text, a
   * notice). A conversation outlives the program, and each start has a translator of its own:
   * without the mark the second one's first block would take the place of the first one's.
   */
  private readonly mark: string;

  constructor(mark: string = globalThis.crypto.randomUUID().slice(0, 8)) {
    this.mark = mark;
  }
  /** The user stopped the turn: its end is an interruption, not a failure. */
  private stopping = false;
  /** Control requests of ours that wait for their answer, by id. */
  private readonly sent = new Map<string, ClaudeControl>();
  /** The program refused `get_usage` (one older than 2.1.319, or one that cannot answer it): it is not asked again. */
  private usageRefused = false;
  /** The shell calls of the conversation, by their id: what they run, what the agent called them, sent to the background or not. */
  private readonly shells = new Map<string, { command: string; description: string; background: boolean }>();
  /** Background tasks, by the id Claude Code gives them; kept after they end, so that their output can still be read. */
  private readonly tasks = new Map<string, BackgroundTask>();
  /** The tasks that run now, as Claude Code last said (its roster), in its order. */
  private roster: string[] = [];
  /** What was last said of the roster, so that only a change is said again. */
  private rosterSaid = '';
  /** Helper agents (sub-agents) Claude Code named as tasks, by the call that started each: stopped alone by that task. */
  private readonly helpers = new Map<string, string>();
  /**
   * A turn is under way at Claude Code: one Mozel began with a message (`began`, or a request that names a message of
   * the user's), or one the program began by itself. Its result ends it.
   */
  private turnOpen = false;
  /**
   * What the program's agent is told of when it ends, by task: a helper it started (not one a helper started), or a
   * command it sent to the background. A long command in the foreground is a task too (2.1.319), and is not news.
   */
  private readonly behind = new Map<string, Omit<BehindEnd, 'status'>>();
  /** What of it ended while no turn was under way: what a turn the program then begins by itself is about. */
  private ended: Array<BehindEnd & { task: string }> = [];
  /** The tasks whose end the conversation has said already. */
  private readonly endSaid = new Set<string>();

  /** A turn of its own begins: whatever was being stopped before is over. */
  began(): void {
    this.stopping = false;
    this.turnOpen = true;
    // What ended before the message went is the program's to take into this turn (it says so with a line of its own).
    this.ended = [];
  }

  /** Whether the program may be asked for the plan's usage (it has not refused to answer). */
  canAskUsage(): boolean {
    return !this.usageRefused;
  }

  /** Notes a control request Mozel is about to write, so that its answer is understood. */
  expect(requestId: string, what: ClaudeControl): void {
    this.sent.set(requestId, what);
    if (what === 'interrupt') this.stopping = true;
  }

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}-${this.mark}-${this.counter}`;
  }

  feed(frame: unknown, now: number): ClaudeStep {
    const step: ClaudeStep = { events: [], write: [], catalog: null, rewrites: [] };
    const f = obj(frame);
    const parent = str(f['parent_tool_use_id']) || null;
    const who = parent ?? '';
    switch (f['type']) {
      case 'system':
        this.system(f, step, now);
        break;
      case 'stream_event':
        this.stream(obj(f['event']), who, parent, step, now);
        break;
      case 'assistant':
        this.assistant(f, who, parent, step, now);
        break;
      case 'user':
        this.user(f, step, now);
        break;
      case 'control_request':
        this.asked(f, step, now);
        break;
      case 'control_response':
        this.answered(obj(f['response']), step);
        break;
      case 'rate_limit_event': {
        const info = obj(f['rate_limit_info']);
        const spends = info['isUsingOverage'] === true || info['overageInUse'] === true || info['overageStatus'] === 'allowed' || info['overageStatus'] === 'allowed_warning';
        step.events.push({ type: 'usage', usage: claudeUsage(info, spends) });
        if (info['status'] === 'rejected' && !spends) {
          const at = num(info['resetsAt']);
          step.events.push({ type: 'notice', id: this.nextId('limit'), level: 'warn', text: at > 0 ? `The usage limit is reached. It resets at ${new Date(at * 1000).toLocaleString()}.` : 'The usage limit is reached.' });
          // Said as a fact of its own too: a message can then be held until that time.
          step.events.push({ type: 'limit', limit: { until: at > 0 ? at * 1000 : null } });
        } else {
          // Said with every turn; a conversation that was told of a limit (by an earlier run of the program, too) learns here that it is over.
          step.events.push({ type: 'limit', limit: null });
        }
        break;
      }
      case 'result':
        this.result(f, step, now);
        break;
      case 'prompt_suggestion': {
        // The program's guess at what the user says next (its own schema: `suggestion`, a string).
        const text = str(f['suggestion']).trim();
        if (text !== '') step.events.push({ type: 'suggestion', text });
        break;
      }
      default:
        break; // command_lifecycle, and whatever a newer Claude Code adds
    }
    return step;
  }

  private system(f: Json, step: ClaudeStep, now: number): void {
    switch (f['subtype']) {
      case 'init':
        step.events.push({ type: 'session', sessionRef: str(f['session_id']) || null, model: str(f['model']) || null });
        break;
      case 'status':
        // Before each request to the model. One for a message of the user's names it; one that names none while no turn
        // is under way is a turn the program begins by itself: after a helper's end
        // (2.1.319: `init`, then this, then the answer, then a result whose `origin` is the task's notification).
        if (f['status'] !== 'requesting') break;
        if (list(f['user_message_uuids']).length > 0) this.turnOpen = true;
        else if (!this.turnOpen) this.ownTurn(step, now);
        break;
      case 'api_retry': {
        const attempt = num(f['attempt']);
        const most = num(f['max_retries']);
        step.events.push({ type: 'status', status: 'working', text: `The provider did not answer; trying again${attempt > 0 ? ` (${attempt}${most > 0 ? ` of ${most}` : ''})` : ''}` });
        break;
      }
      case 'compact_boundary':
        step.events.push({ type: 'notice', id: this.nextId('compact'), level: 'info', text: 'The conversation was made shorter to fit: earlier parts are kept as a summary.' });
        break;
      case 'background_tasks_changed':
        // The whole roster each time. Only commands are Mozel's to show: a sub-agent at work in the background is no process.
        this.roster = list(f['tasks'])
          .map(obj)
          .filter((task) => str(task['task_id']) !== '' && (task['task_type'] === undefined || task['task_type'] === 'local_bash'))
          .map((task) => {
            const id = str(task['task_id']);
            const known = this.task(id);
            if (known.description === '') known.description = str(task['description']);
            return id;
          });
        this.sayRoster(step);
        break;
      case 'task_started': {
        const id = str(f['task_id']);
        // A task that is not a command (a helper agent) and names the call that started it: that call can be stopped alone.
        if (f['task_type'] !== undefined && f['task_type'] !== 'local_bash') {
          const call = str(f['tool_use_id']);
          if (id !== '' && f['owned_by_subagent'] !== true && num(f['spawn_depth']) <= 1) this.behind.set(id, { kind: 'helper', what: str(f['description']) });
          if (id !== '' && call !== '') {
            this.helpers.set(call, id);
            step.events.push({ type: 'tool-stoppable', id: call, stoppable: true });
          }
          break;
        }
        if (id === '') break;
        const known = this.task(id);
        const toolUseId = str(f['tool_use_id']) || null;
        known.toolUseId = toolUseId ?? known.toolUseId;
        const call = toolUseId === null ? undefined : this.shells.get(toolUseId);
        if (call) known.command = call.command;
        if (known.description === '') known.description = str(f['description']) || (call?.description ?? '');
        // A Claude Code that sends no roster says by this that a task began in the background.
        if (f['is_backgrounded'] === true && !this.roster.includes(id)) this.roster = [...this.roster, id];
        if (f['is_backgrounded'] === true && f['owned_by_subagent'] !== true) this.behind.set(id, { kind: 'command', what: known.description || known.command });
        this.sayRoster(step);
        break;
      }
      case 'task_notification': {
        const id = str(f['task_id']);
        const status = str(f['status']);
        // A helper that ended can no longer be stopped.
        for (const [call, task] of this.helpers) {
          if (task === id && ['completed', 'failed', 'stopped', 'killed'].includes(status)) {
            this.helpers.delete(call);
            step.events.push({ type: 'tool-stoppable', id: call, stoppable: false });
          }
        }
        // Ended while no turn is under way: the program tells its agent in a turn of its own (`status`, above).
        const ended = behindEnd(status);
        const what = this.behind.get(id);
        if (ended && what && !this.turnOpen && !this.endSaid.has(id) && !this.ended.some((one) => one.task === id)) this.ended.push({ ...what, status: ended, task: id });
        const file = str(f['output_file']);
        const known = id === '' ? undefined : this.tasks.get(id);
        if (known && known.output === null && backgroundOutput(`Output is being written to: ${file}`)) known.output = file;
        if (['completed', 'failed', 'stopped', 'killed'].includes(status)) this.roster = this.roster.filter((task) => task !== id);
        this.sayRoster(step);
        break;
      }
      default:
        break; // status, thinking_tokens, …
    }
  }

  /** A background task by its id, made when it is first named. */
  private task(id: string): BackgroundTask {
    let known = this.tasks.get(id);
    if (!known) {
      known = { command: '', description: '', toolUseId: null, output: null };
      this.tasks.set(id, known);
    }
    return known;
  }

  /** The roster as an event, when it says something new. */
  private sayRoster(step: ClaudeStep): void {
    const tasks: AgentBackgroundTask[] = this.roster.map((id) => {
      const known = this.task(id);
      return { id, command: known.command, description: known.description, output: known.output !== null };
    });
    const said = JSON.stringify(tasks);
    if (said === this.rosterSaid) return;
    this.rosterSaid = said;
    step.events.push({ type: 'background', tasks });
  }

  /** The file a background task writes what it prints into, as Claude Code named it; null when it named none. */
  /** The task of the helper agent a call started, while it runs; null when Claude Code named none. */
  helperTaskOf(call: string): string | null {
    return this.helpers.get(call) ?? null;
  }

  outputOf(taskId: string): string | null {
    return this.tasks.get(taskId)?.output ?? null;
  }

  private stream(event: Json, who: string, parent: string | null, step: ClaudeStep, now: number): void {
    const index = `${who}#${num(event['index'])}`;
    if (event['type'] === 'message_start') {
      for (const key of [...this.blocks.keys()]) if (key.startsWith(`${who}#`)) this.blocks.delete(key);
      return;
    }
    if (event['type'] === 'content_block_start') {
      const block = obj(event['content_block']);
      if (block['type'] === 'text' || block['type'] === 'thinking') {
        const kind = block['type'];
        const id = this.nextId(kind);
        this.blocks.set(index, { kind, id });
        this.open.set(`${who}/${kind}`, id);
        step.events.push({ type: kind, id, text: '', append: false, done: false, parent });
      } else if (block['type'] === 'tool_use') {
        const id = str(block['id']);
        if (id === '') return;
        this.blocks.set(index, { kind: 'tool', id });
        this.tool(id, str(block['name']), block['input'], parent, step, now);
      }
      return;
    }
    if (event['type'] === 'content_block_delta') {
      const at = this.blocks.get(index);
      const delta = obj(event['delta']);
      if (!at || at.kind === 'tool') return;
      const text = delta['type'] === 'text_delta' ? str(delta['text']) : delta['type'] === 'thinking_delta' ? str(delta['thinking']) : '';
      if (text !== '') step.events.push({ type: at.kind, id: at.id, text, append: true, done: false, parent });
    }
  }

  private tool(id: string, name: string, input: unknown, parent: string | null, step: ClaudeStep, now: number): void {
    const said = describeTool(name, input);
    const uses = callUses(name, input);
    // Named once when its block opens (with nothing in it yet) and again when its input is whole.
    step.events.push({ type: 'tool', id, name, tool: said.tool, title: said.title === name && this.known.has(id) ? '' : said.title, detail: said.detail, path: said.path, parent, at: now, ...(uses ? { uses } : {}) });
    this.known.add(id);
    if (name === 'Bash') {
      const i = obj(input);
      if (str(i['command']) !== '') this.shells.set(id, { command: str(i['command']), description: str(i['description']), background: i['run_in_background'] === true });
    }
    if (said.tool === 'todo') {
      const todos = list(obj(input)['todos'])
        .map(obj)
        .map((todo): AgentTodo => ({ text: str(todo['content']) || str(todo['subject']), status: todo['status'] === 'completed' ? 'done' : todo['status'] === 'in_progress' ? 'active' : 'pending' }))
        .filter((todo) => todo.text !== '');
      if (todos.length > 0) step.events.push({ type: 'todos', todos });
    }
  }

  private assistant(f: Json, who: string, parent: string | null, step: ClaudeStep, now: number): void {
    const message = obj(f['message']);
    for (const raw of list(message['content'])) {
      const block = obj(raw);
      if (block['type'] === 'text' || block['type'] === 'thinking') {
        const kind = block['type'];
        const text = kind === 'text' ? str(block['text']) : str(block['thinking']);
        // The block that streamed is this one, whole now; without a stream it is new.
        const streamed = this.open.get(`${who}/${kind}`);
        this.open.delete(`${who}/${kind}`);
        step.events.push({ type: kind, id: streamed ?? this.nextId(kind), text, append: false, done: true, parent });
      } else if (block['type'] === 'tool_use') {
        const id = str(block['id']);
        if (id !== '') this.tool(id, str(block['name']), block['input'], parent, step, now);
      }
    }
    if (parent === null && str(f['uuid']) !== '') step.events.push({ type: 'anchor', anchor: str(f['uuid']) });
    if (str(f['error']) !== '') step.events.push({ type: 'notice', id: this.nextId('error'), level: 'error', text: `The provider answered with an error (${str(f['error'])}).` });
  }

  private user(f: Json, step: ClaudeStep, now: number): void {
    // The program took a task's end into the turn that runs (2.1.319): said where it was taken in.
    if (f['isReplay'] === true && obj(f['origin'])['kind'] === 'task-notification') {
      this.notified(str(obj(f['message'])['content']), step, now);
      return;
    }
    // What the user sent comes back on the output as it is taken up: Mozel has shown it already.
    if (f['isReplay'] === true) return;
    const structured = f['tool_use_result'] ?? f['toolUseResult'];
    for (const raw of list(obj(f['message'])['content'])) {
      const block = obj(raw);
      if (block['type'] !== 'tool_result') continue;
      const id = str(block['tool_use_id']);
      if (id === '') continue;
      const failed = block['is_error'] === true;
      const s = obj(structured);
      let output = resultText(block['content']);
      const shell = this.shells.get(id);
      if (shell?.background && !failed) this.backgrounded(id, shell, output, step);
      this.shells.delete(id);
      let diff: string | null = null;
      if (typeof s['stdout'] === 'string' || typeof s['stderr'] === 'string') output = [str(s['stdout']), str(s['stderr'])].filter((text) => text !== '').join('\n');
      if (Array.isArray(s['structuredPatch'])) {
        const hunks = (s['structuredPatch'] as unknown[]).map(obj).map((hunk) => ({ oldStart: num(hunk['oldStart']), oldLines: num(hunk['oldLines']), newStart: num(hunk['newStart']), newLines: num(hunk['newLines']), lines: list(hunk['lines']).map(str) }));
        // A file that was not there has no hunks: all of it is new.
        diff = hunks.length > 0 ? diffFromHunks(hunks) : s['type'] === 'create' || s['originalFile'] === null ? diffOfTexts('', str(s['content'])) : '';
      }
      // A command that failed says the code it left with; that line is the call's ending, not part of what it printed.
      const exit = failed && !this.denied.has(id) ? exitOf(output) : { code: null, rest: output };
      step.events.push({ type: 'tool-done', id, status: failed ? (this.denied.has(id) ? 'denied' : 'failed') : 'done', output: exit.rest, diff, exitCode: exit.code, at: now });
    }
  }

  private asked(f: Json, step: ClaudeStep, now: number): void {
    const requestId = str(f['request_id']);
    const request = obj(f['request']);
    if (requestId === '') return;
    if (request['subtype'] !== 'can_use_tool') {
      // Claude Code waits for an answer to every request it sends; silence would stall it.
      step.write.push(claudeLines.refuse(requestId, 'Mozel does not answer this kind of request'));
      return;
    }
    const tool = str(request['tool_name']);
    const input = request['input'];
    const toolUseId = str(request['tool_use_id']);
    this.asks.set(requestId, { tool, input, suggestions: list(request['permission_suggestions']), toolUseId });
    const entry = toolUseId || null;
    let asked: AgentRequest;
    if (tool === 'AskUserQuestion') {
      const questions = list(obj(input)['questions'])
        .map(obj)
        .map((q, index): AgentQuestion => ({
          id: String(index),
          header: str(q['header']),
          question: str(q['question']),
          options: list(q['options'])
            .map(obj)
            .map((option) => ({ label: str(option['label']), description: str(option['description']) })),
          multi: q['multiSelect'] === true,
        }));
      asked = { id: requestId, kind: 'question', entry, questions, at: now };
    } else if (tool === 'ExitPlanMode') {
      asked = { id: requestId, kind: 'plan', entry, plan: str(obj(input)['plan']), at: now };
    } else {
      const said = describeTool(tool, input);
      const args = obj(input);
      // What an edit would change, shown before it is allowed.
      const whole = typeof args['content'] === 'string' && said.tool === 'edit';
      const diff = typeof args['old_string'] === 'string' && typeof args['new_string'] === 'string' ? diffOfTexts(str(args['old_string']), str(args['new_string'])) : whole ? diffOfTexts('', str(args['content'])) : '';
      if (whole && said.path) step.rewrites.push({ requestId, path: said.path, content: str(args['content']) });
      const choices: PermissionChoice[] = [{ id: 'allow', label: 'Allow' }];
      // Claude Code says what would let the like of it through from here on (offered for this conversation only): the
      // press is named after that rule, so that it says what it lets through.
      const suggestions = list(request['permission_suggestions']);
      if (suggestions.length > 0) choices.push({ id: 'allow-session', label: claudeSessionLabel(said.tool, suggestions) });
      choices.push({ id: 'deny', label: 'Deny' });
      // Why, in the agent's own words: what it wrote of a command it wants to run.
      const reason = said.tool === 'command' ? str(args['description']).replace(/\s+/g, ' ').trim().slice(0, 300) : '';
      // What it proposes to remember, for the card's slider (shared/approval-reach.ts).
      const offer = claudeOffer(said.tool, tool, suggestions);
      asked = { id: requestId, kind: 'permission', entry, tool: said.tool, name: str(request['display_name']) || tool, title: said.title, detail: said.detail || str(request['description']), diff, choices, at: now, ...(reason !== '' ? { reason } : {}), ...(offer ? { offer } : {}) };
    }
    step.events.push({ type: 'request', request: asked });
  }

  /** The line that answers a request of Claude Code's, or null when it is not one that waits. */
  answer(answer: AgentAnswer): string | null {
    const ask = this.asks.get(answer.requestId);
    if (!ask) return null;
    this.asks.delete(answer.requestId);
    const input = ask.input ?? {};
    if (ask.tool === 'AskUserQuestion') {
      if (!answer.answers) return this.deny(answer.requestId, ask, answer.text || 'The user did not answer.');
      const answers: Record<string, string> = {};
      list(obj(input)['questions'])
        .map(obj)
        .forEach((q, index) => {
          const given = answer.answers?.[String(index)] ?? [];
          if (given.length > 0) answers[str(q['question'])] = given.join(', ');
        });
      return claudeLines.respond(answer.requestId, { behavior: 'allow', updatedInput: { ...obj(input), answers } });
    }
    if (answer.choice === 'deny' || answer.choice === undefined) return this.deny(answer.requestId, ask, answer.text || (ask.tool === 'ExitPlanMode' ? 'The user wants the plan changed before anything is built.' : 'The user did not allow this.'));
    if (ask.tool === 'ExitPlanMode') {
      // Without a mode named, Claude Code leaves the plan for its default: say where to go on.
      // Edited by the user: the plan the tool is approved with is theirs (Claude Code's own way when its plan is edited).
      const approved = answer.plan?.trim() ? { ...obj(input), plan: answer.plan.trim() } : input;
      return claudeLines.respond(answer.requestId, { behavior: 'allow', updatedInput: approved, updatedPermissions: [{ type: 'setMode', mode: claudeMode(answer.access ?? 'supervised', false), destination: 'session' }] });
    }
    // What an earlier Undo asked to be forgotten goes with the next answer (Claude Code takes permissions only with one).
    const removals = this.removals.splice(0);
    const stop = answer.reach && answer.reach !== 'once' ? answer.reach : answer.choice === 'allow-session' ? 'conversation' : 'once';
    if (stop !== 'once') {
      // Claude Code's own suggestions, aimed where the slider stood: the session, the project's own local settings
      // (never the shared ones), or the user's. A folder it suggested stays with the session whatever the stop.
      const permissions = [...claudePermissionUpdates(ask.suggestions, stop, ask.tool), ...removals];
      this.lastPermissions = permissions.filter((one) => !removals.includes(one));
      return claudeLines.respond(answer.requestId, { behavior: 'allow', updatedInput: input, updatedPermissions: permissions });
    }
    this.lastPermissions = [];
    return claudeLines.respond(answer.requestId, { behavior: 'allow', updatedInput: input, ...(removals.length > 0 ? { updatedPermissions: removals } : {}) });
  }

  /** `removeRules` to send with the next answer, for a leave of this session the user took back. */
  private readonly removals: unknown[] = [];
  /** What the last allow told Claude Code to remember (its `updatedPermissions`), for the record of that leave. */
  private lastPermissions: unknown[] = [];

  sentPermissions(): unknown[] {
    return this.lastPermissions;
  }

  /** Undo of a conversation's leave: what was added to the session is asked to be removed with the next answer. */
  forget(updates: unknown[]): void {
    this.removals.push(...claudeRemovals(updates));
  }

  private deny(requestId: string, ask: PendingAsk, message: string): string {
    if (ask.toolUseId !== '') this.denied.add(ask.toolUseId);
    return claudeLines.respond(requestId, { behavior: 'deny', message });
  }

  /** The requests that still wait: when a turn ends or the program goes, they are gone with it. */
  waiting(): string[] {
    return [...this.asks.keys()];
  }

  /** A shell call went to the background: its result names the task and the file it writes into. */
  private backgrounded(toolUseId: string, shell: { command: string; description: string }, result: string, step: ClaudeStep): void {
    const said = backgroundOutput(result);
    const id = said?.id ?? [...this.tasks].find(([, task]) => task.toolUseId === toolUseId)?.[0];
    if (!id) return;
    const known = this.task(id);
    known.toolUseId = toolUseId;
    if (known.command === '') known.command = shell.command;
    if (known.description === '') known.description = shell.description;
    if (said) known.output = said.file;
    if (this.roster.includes(id)) this.sayRoster(step);
  }

  private answered(response: Json, step: ClaudeStep): void {
    const requestId = str(response['request_id']);
    const what = this.sent.get(requestId);
    if (!what) return; // Claude Code repeats Mozel's own answers back: nothing to do with them
    this.sent.delete(requestId);
    if (what === 'usage') {
      // Asked by Mozel on its own: a refusal or an answer it cannot read shows nothing, never an error. A program that
      // does not know the request is not asked again; one that failed to read it this time may be, later.
      if (response['subtype'] === 'error') {
        const error = response['error'];
        const text = typeof error === 'string' ? error : str(obj(error)['message']);
        if (/unknown|unsupported|not supported/i.test(text)) this.usageRefused = true;
      } else {
        const usage = claudePlanUsage(response['response']);
        if (usage) step.events.push({ type: 'usage', usage });
      }
      return;
    }
    if (response['subtype'] === 'error') {
      const error = response['error'];
      const text = typeof error === 'string' ? error : str(obj(error)['message']) || 'the request failed';
      // A stop the program refuses is ended by Mozel itself (main/agent/behind.ts): nothing to say.
      if (what !== 'interrupt' && what !== 'stop') step.events.push({ type: 'notice', id: this.nextId('refused'), level: 'warn', text: what === 'model' ? `The model could not be changed: ${text}` : what === 'mode' ? `What the agent may do could not be changed: ${text}` : `Claude Code refused a request: ${text}` });
      return;
    }
    if (what === 'initialize') step.catalog = claudeCatalog(response['response']);
  }

  /** A turn the program begins by itself: opened, with a line that says what ended behind (or that nothing was named). */
  private ownTurn(step: ClaudeStep, now: number): void {
    this.turnOpen = true;
    const ended = this.ended.splice(0);
    for (const one of ended) this.endSaid.add(one.task);
    step.events.push({ type: 'turn-started', turn: globalThis.crypto.randomUUID(), at: now, before: null });
    step.events.push({ type: 'user', id: this.nextId('behind'), text: behindWords(ended), images: [], at: now, origin: 'behind' });
  }

  /**
   * The message the program gives its agent when a task ends (`<task-notification>`, with `<task-id>` and `<status>`),
   * as it comes back taken into a running turn: a line there, once for each task, for what Mozel knows of.
   */
  private notified(content: string, step: ClaudeStep, now: number): void {
    const task = /<task-id>([^<]+)<\/task-id>/.exec(content)?.[1]?.trim() ?? '';
    const status = behindEnd(/<status>([^<]+)<\/status>/.exec(content)?.[1]?.trim() ?? '');
    const what = this.behind.get(task);
    if (!status || !what || this.endSaid.has(task)) return;
    // Come back before a turn is under way (not seen): the turn the program begins next says it.
    if (!this.turnOpen) {
      if (!this.ended.some((one) => one.task === task)) this.ended.push({ ...what, status, task });
      return;
    }
    this.endSaid.add(task);
    this.ended = this.ended.filter((one) => one.task !== task);
    step.events.push({ type: 'user', id: this.nextId('behind'), text: behindWords([{ ...what, status }]), images: [], at: now, origin: 'behind' });
  }

  private result(f: Json, step: ClaudeStep, now: number): void {
    this.turnOpen = false;
    const usage = obj(f['usage']);
    const failed = f['is_error'] === true || (str(f['subtype']) !== '' && f['subtype'] !== 'success');
    const reason = str(f['terminal_reason']);
    const interrupted = this.stopping || reason.startsWith('aborted');
    this.stopping = false;
    // Whatever was asked and not answered is over with the turn.
    for (const id of this.asks.keys()) step.events.push({ type: 'request-gone', id });
    this.asks.clear();
    this.open.clear();
    this.blocks.clear();
    const errors = list(f['errors']).map((error) => (typeof error === 'string' ? error : str(obj(error)['message']))).filter((text) => text !== '' && !text.startsWith('[ede_diagnostic]'));
    const error = !failed || interrupted ? null : errors.join(' · ') || str(f['result']) || (reason ? `The turn ended: ${reason.replace(/_/g, ' ')}` : 'The turn failed');
    // The window, and how much of it the last request filled: from the model that ran.
    const models = Object.values(obj(f['modelUsage'])).map(obj);
    const window = Math.max(0, ...models.map((model) => num(model['contextWindow'])));
    const filled = num(usage['input_tokens']) + num(usage['cache_read_input_tokens']) + num(usage['cache_creation_input_tokens']);
    if (window > 0 && filled > 0) step.events.push({ type: 'context', used: filled, window });
    // What the turn cost. `total_cost_usd` is the whole run of the program's (2.1.319: a second turn's says the first's
    // too); `model_usage_since_last_result` says what each model cost since the result before (a helper at work behind
    // the conversation meanwhile included). A program that does not say the second is taken at its word.
    const since = Object.values(obj(f['model_usage_since_last_result'])).map(obj).filter((model) => typeof model['costUSD'] === 'number');
    const cost = since.length > 0 ? since.reduce((sum, model) => sum + num(model['costUSD']), 0) : typeof f['total_cost_usd'] === 'number' ? f['total_cost_usd'] : null;
    step.events.push({
      type: 'turn-ended',
      status: interrupted ? 'interrupted' : failed ? 'failed' : 'completed',
      error,
      usage: { input: num(usage['input_tokens']) + num(usage['cache_creation_input_tokens']), output: num(usage['output_tokens']), cached: num(usage['cache_read_input_tokens']) },
      cost,
      at: now,
    });
  }
}

/**
 * The press that lets the like of a call through for the rest of the conversation, named after what Claude Code
 * suggests: a command's prefix (`npm test:*`) or the command itself, edits, a folder, or the rule as it is written.
 */
export function claudeSessionLabel(tool: string, suggestions: unknown[]): string {
  const said = suggestions.filter((one): one is Record<string, unknown> => !!one && typeof one === 'object' && !Array.isArray(one));
  const cut = (text: string): string => (text.length > 40 ? `${text.slice(0, 39)}…` : text);
  for (const suggestion of said) {
    if (suggestion['type'] === 'setMode' && suggestion['mode'] === 'acceptEdits') return 'Allow edits from here on';
    if (suggestion['type'] !== 'addRules' || !Array.isArray(suggestion['rules'])) continue;
    const rule = suggestion['rules'].find((one): one is Record<string, unknown> => !!one && typeof one === 'object');
    const content = typeof rule?.['ruleContent'] === 'string' ? rule['ruleContent'].replace(/\s+/g, ' ').trim() : '';
    const name = typeof rule?.['toolName'] === 'string' ? rule['toolName'] : '';
    if (name === 'Bash' && content.endsWith(':*')) return `Allow “${cut(content.slice(0, -2))} …” from here on`;
    if (name === 'Bash' && content !== '') return 'Allow this command from here on';
    const domain = /^domain:(.+)$/.exec(content)?.[1];
    if (domain) return `Allow ${cut(domain)} from here on`;
    if (content !== '') return `Allow ${cut(`${name}(${content})`)} from here on`;
    if (name !== '') return `Allow ${cut(name)} from here on`;
  }
  const folder = said.find((one) => one['type'] === 'addDirectories' && Array.isArray(one['directories']));
  const first = folder && Array.isArray(folder['directories']) && typeof folder['directories'][0] === 'string' ? folder['directories'][0] : '';
  if (first !== '') return `Allow ${cut(first.split('/').filter(Boolean).at(-1) ?? first)} from here on`;
  return tool === 'edit' ? 'Allow edits from here on' : 'Allow this from here on';
}

/**
 * What Claude Code proposes to remember, in Mozel's words, for the card's slider: a command's prefix (`npm test:*`)
 * or the command itself, edits (its `acceptEdits` mode), a fetch's domain, an MCP server, or the rule as written. A
 * folder it suggests adding is the session's alone: offered for the conversation, with no rule to keep. Null when it
 * suggested nothing.
 */
export function claudeOffer(tool: ToolKind, toolName: string, suggestions: unknown[]): ReachOffer | null {
  const said = suggestions.filter((one): one is Record<string, unknown> => !!one && typeof one === 'object' && !Array.isArray(one));
  const cut = (text: string): string => (text.length > 40 ? `${text.slice(0, 39)}…` : text);
  for (const suggestion of said) {
    if (suggestion['type'] === 'setMode' && suggestion['mode'] === 'acceptEdits') return { rule: 'edits', text: toolName || 'Edit', kind: 'edit' };
    if (suggestion['type'] !== 'addRules' || !Array.isArray(suggestion['rules'])) continue;
    const rule = suggestion['rules'].find((one): one is Record<string, unknown> => !!one && typeof one === 'object');
    const content = typeof rule?.['ruleContent'] === 'string' ? rule['ruleContent'].replace(/\s+/g, ' ').trim() : '';
    const name = typeof rule?.['toolName'] === 'string' ? rule['toolName'] : '';
    if (name === '') continue;
    const text = content === '' ? name : `${name}(${content})`;
    if (name === 'Bash') {
      const prefix = content.endsWith(':*') ? content.slice(0, -2) : null;
      return { rule: commandRuleName(prefix === null ? null : prefix.split(/\s+/).filter(Boolean), content), text, kind: 'command' };
    }
    const domain = /^domain:(.+)$/.exec(content)?.[1];
    if (domain) return { rule: cut(domain), text, kind: 'fetch' };
    if (name.startsWith('mcp__')) return { rule: `${cut(name.split('__')[1] || name)} tools`, text, kind: 'mcp' };
    return { rule: cut(text), text, kind: tool === 'edit' ? 'edit' : 'other' };
  }
  const folder = said.find((one) => one['type'] === 'addDirectories' && Array.isArray(one['directories']));
  const first = folder && Array.isArray(folder['directories']) && typeof folder['directories'][0] === 'string' ? folder['directories'][0] : '';
  if (first !== '') return { rule: cut(first.split('/').filter(Boolean).at(-1) ?? first), text: '', kind: 'other' };
  return null;
}
