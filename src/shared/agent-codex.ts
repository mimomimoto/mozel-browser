// Codex, spoken to through its app server (docs/decisions/0007-agent-ui.md): `codex app-server`
// answers requests and sends notifications in lines of JSON, one a line, in the manner of
// JSON-RPC without the "jsonrpc" member. This file is that protocol without a process: what
// Mozel asks for, and a translator from what Codex tells to the events of shared/agent.ts.
//
// The methods and
// the shapes are taken from the schema Codex itself publishes for its app server, as T3 Code
// vendors it (packages/effect-codex-app-server, MIT), and from T3 Code's mock peer; the tests
// run against a stand-in written from the same schema (e2e/fixtures/fake-codex.mjs). The
// translator reads only what it needs and lets everything else pass.

import { diffOfTexts, usageWindowName, usageWindowShort, type UsageReport, type UsageWindow, type AgentAccess, type AgentAnswer, type AgentCatalog, type AgentEvent, type AgentQuestion, type AgentRequest, type AgentTodo, type PermissionChoice } from './agent.ts';
import { codexDecision, commandRuleName, unwrapShell, type ReachOffer } from './approval-reach.ts';

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const base = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path;

/** How much of what a command at work prints is kept, from its end (Zeron's 16 KB). */
const KEPT_OUTPUT = 16 * 1024;

/** A command at work: what it runs, Codex's own name for its process (`processId`), the turn it came in, the end of what it printed. */
interface OpenCommand {
  command: string;
  processId: string | null;
  turn: string | null;
  tail: string;
  cut: boolean;
  /** It came in a turn the user stopped: not said to run behind until it is seen to (it prints), since the stop ends the command that was at work. */
  held: boolean;
}

/**
 * What an agent may do without asking, in Codex's two settings: when it asks (its approval
 * policy) and what it can reach (its sandbox). By Codex's own documentation of them:
 * "untrusted" asks before anything but commands known to be safe, "on-request" lets the model
 * decide when to ask, "never" does not ask; the sandbox says whether files can be written at
 * all, in the workspace only, or anywhere.
 */
export function codexPolicy(access: AgentAccess): { approvalPolicy: 'untrusted' | 'on-request' | 'never'; sandbox: 'read-only' | 'workspace-write' | 'danger-full-access' } {
  switch (access) {
    case 'supervised':
      return { approvalPolicy: 'untrusted', sandbox: 'read-only' };
    case 'accept-edits':
      return { approvalPolicy: 'untrusted', sandbox: 'workspace-write' };
    case 'auto':
      return { approvalPolicy: 'on-request', sandbox: 'workspace-write' };
    case 'full':
      return { approvalPolicy: 'never', sandbox: 'danger-full-access' };
  }
}

/**
 * A skill of Codex's as `skills/list` answers it (Codex 0.169, seen: name, description, path, scope, enabled, pluginId).
 * A plugin's skills come with their plugin's name before a colon (`hello:greet`), and a plugin's commands come as skills
 * too (`hello:source-command-hello-probe`).
 */
export interface CodexSkill {
  name: string;
  says: string;
  path: string;
}

/** The skills Codex offers for a folder, each once, those turned off left out. */
export function codexSkills(result: unknown): CodexSkill[] {
  const found: CodexSkill[] = [];
  const seen = new Set<string>();
  for (const entry of list(obj(result)['data']))
    for (const item of list(obj(entry)['skills'])) {
      const skill = obj(item);
      const name = str(skill['name']);
      const path = str(skill['path']);
      if (!/^[\w.:-]{1,128}$/.test(name) || path === '' || skill['enabled'] === false || seen.has(name)) continue;
      seen.add(name);
      found.push({ name, says: str(skill['description']).replace(/\s+/g, ' ').trim().slice(0, 300), path });
    }
  return found;
}

/**
 * A message of the user's as a turn's input: the words, and the pictures by where they are kept. A message that begins
 * with one of Codex's skills (`/hello:greet …`, as Mozel's command menu offers them) also names that skill as Codex's
 * app server takes one (`{ type: 'skill', name, path }`, its schema's `SkillUserInput`); the words go as they were.
 */
export function codexInput(text: string, images: ReadonlyArray<{ path: string }>, skills: readonly CodexSkill[] = []): unknown[] {
  const called = /^\/([\w.:-]{1,128})(?=\s|$)/.exec(text.trimStart())?.[1];
  const skill = called === undefined ? undefined : skills.find((one) => one.name === called);
  return [...images.map((image) => ({ type: 'localImage', path: image.path })), ...(skill ? [{ type: 'skill', name: skill.name, path: skill.path }] : []), { type: 'text', text }];
}

/** What Codex offers, from its answer to `model/list`. */
export function codexCatalog(result: unknown): AgentCatalog {
  return {
    models: list(obj(result)['data'])
      .map(obj)
      .filter((model) => str(model['id']) !== '' && model['hidden'] !== true)
      .map((model) => ({
        id: str(model['model']) || str(model['id']),
        name: str(model['displayName']) || str(model['id']),
        says: str(model['description']),
        efforts: list(model['supportedReasoningEfforts'])
          .map((effort) => str(obj(effort)['reasoningEffort']))
          .filter(Boolean),
      })),
    commands: [],
    modes: [],
    version: null,
  };
}

/** What kind of request Codex made, so that the answer has the shape it waits for. */
export type CodexAsk = 'command' | 'file' | 'input';

/** The limit a snapshot is of where it names none: Codex's own (the plan's windows), as `limitId` calls it. */
const CODEX_LIMIT = 'codex';

/**
 * The windows of one of Codex's limits (`RateLimitSnapshot`, 0.169: `limitId`, `limitName`, `normalModelSlug`, `primary`,
 * `secondary`, `planType`…): each with how much is used, how long it is (`windowDurationMins`, which names it) and when
 * it resets (seconds). A limit other than Codex's own (a model's) is scoped, named after the limit.
 */
function codexWindows(snapshot: Record<string, unknown>, id: string): UsageWindow[] {
  const own = id === CODEX_LIMIT;
  const label = (str(snapshot['limitName']) || str(snapshot['normalModelSlug']) || id).trim().slice(0, 40);
  const windows: UsageWindow[] = [];
  for (const slot of ['primary', 'secondary']) {
    const w = obj(snapshot[slot]);
    if (typeof w['usedPercent'] !== 'number' || !Number.isFinite(w['usedPercent'])) continue;
    const used = Math.max(0, Math.min(100, Math.round(w['usedPercent'])));
    const minutes = typeof w['windowDurationMins'] === 'number' && w['windowDurationMins'] > 0 ? w['windowDurationMins'] : null;
    const at = typeof w['resetsAt'] === 'number' && w['resetsAt'] > 0 ? w['resetsAt'] * 1000 : null;
    const short = usageWindowShort(minutes);
    windows.push({
      key: own ? `codex:${slot}` : `codex:${id}:${slot}`,
      name: own ? usageWindowName(minutes) : `${usageWindowName(minutes)} of ${label}`,
      short: own ? short : `${label.length > 8 ? `${label.slice(0, 7)}…` : label} ${short}`,
      minutes,
      scoped: !own,
      used,
      resetsAt: at,
      state: used >= 100 ? 'reached' : 'ok',
    });
  }
  return windows;
}

const planOf = (snapshot: Record<string, unknown>): string | null => (str(snapshot['planType']) && str(snapshot['planType']).length <= 40 ? str(snapshot['planType']) : null);

/** One snapshot, as Codex sends it when a limit changes (`account/rateLimits/updated`): the windows of that limit only. */
export function codexUsage(snapshot: Record<string, unknown>): UsageReport {
  return { whole: false, windows: codexWindows(snapshot, str(snapshot['limitId']) || CODEX_LIMIT), plan: planOf(snapshot) };
}

/**
 * Codex's answer to `account/rateLimits/read` (0.169): its own limit (`rateLimits`) and every limit by its id
 * (`rateLimitsByLimitId`, where a model has one of its own). Null where it holds neither.
 */
export function codexRateLimits(answer: unknown): UsageReport | null {
  const a = obj(answer);
  const main = obj(a['rateLimits']);
  const mainId = str(main['limitId']) || CODEX_LIMIT;
  const others = Object.entries(obj(a['rateLimitsByLimitId']))
    .filter(([id]) => id !== mainId && id.length <= 80)
    .slice(0, 8);
  if (Object.keys(main).length === 0 && others.length === 0) return null;
  const windows = [...codexWindows(main, mainId), ...others.flatMap(([id, snapshot]) => codexWindows(obj(snapshot), str(obj(snapshot)['limitId']) || id))];
  return { whole: true, windows, plan: planOf(main) ?? others.map(([, snapshot]) => planOf(obj(snapshot))).find((plan) => plan !== null) ?? null };
}

export class CodexTranslator {
  /** The items of the running turn, by id: a request names its item, and the item says what it is about. */
  private readonly items = new Map<string, Json>();
  /** The turn that runs, by Codex's own name: what is stopped, and what words are put into. */
  turnId: string | null = null;
  /** The plan Codex proposed in the turn that runs or has just ended (its plan mode); null when it proposed none. */
  proposed: string | null = null;
  /**
   * Commands at work, by item id, kept across turns: one still open after its turn has ended is work in the background
   * (Zeron's reading of Codex: `commandExecution` items still open after their turn).
   */
  private readonly commands = new Map<string, OpenCommand>();
  private backgroundSaid = '[]';
  private last = { input: 0, output: 0, cached: 0 };
  private total = { input: 0, output: 0, cached: 0 };
  private counter = 0;
  private readonly mark: string;

  constructor(mark: string = globalThis.crypto.randomUUID().slice(0, 8)) {
    this.mark = mark;
  }

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}-${this.mark}-${this.counter}`;
  }

  /** The commands that run behind the conversation (open, and not of the turn that runs), as an event when that changed. */
  private background(): AgentEvent[] {
    const tasks = [...this.commands]
      .filter(([, open]) => !open.held && (this.turnId === null || open.turn !== this.turnId))
      .map(([id, open]) => ({ id, command: open.command, description: '', output: true }));
    const said = JSON.stringify(tasks);
    if (said === this.backgroundSaid) return [];
    this.backgroundSaid = said;
    return [{ type: 'background', tasks }];
  }

  /** The end of what a command at work printed (by its item id); null when it is not at work. */
  outputOf(itemId: string): { text: string; cut: boolean } | null {
    const open = this.commands.get(itemId);
    return open ? { text: open.tail, cut: open.cut } : null;
  }

  /** Codex's own name for a command's process (what `thread/backgroundTerminals/terminate` takes); null when it gave none. */
  processOf(itemId: string): string | null {
    return this.commands.get(itemId)?.processId ?? null;
  }

  /** A notification of Codex's. */
  notify(method: string, params: unknown, now: number): AgentEvent[] {
    const p = obj(params);
    switch (method) {
      case 'turn/started': {
        const id = str(obj(p['turn'])['id']);
        this.turnId = id || null;
        this.proposed = null;
        this.items.clear();
        this.last = { ...this.total };
        // Codex's own name for the turn is what the conversation is taken back by.
        return id ? [{ type: 'anchor', anchor: id }] : [];
      }
      case 'item/started':
        return this.started(obj(p['item']), now);
      case 'item/completed':
        return this.completed(obj(p['item']), now);
      case 'item/agentMessage/delta':
      case 'item/plan/delta':
        return str(p['delta']) === '' ? [] : [{ type: 'text', id: str(p['itemId']), text: str(p['delta']), append: true, done: false, parent: null }];
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
        return str(p['delta']) === '' ? [] : [{ type: 'thinking', id: str(p['itemId']), text: str(p['delta']), append: true, done: false, parent: null }];
      case 'item/commandExecution/outputDelta': {
        const delta = str(p['delta']);
        if (delta === '') return [];
        const open = this.commands.get(str(p['itemId']));
        let unheld = false;
        if (open) {
          open.tail += delta;
          if (open.tail.length > KEPT_OUTPUT) {
            const rest = open.tail.slice(open.tail.length - KEPT_OUTPUT);
            open.tail = rest.slice(rest.indexOf('\n') + 1);
            open.cut = true;
          }
          unheld = open.held;
          open.held = false;
        }
        return [{ type: 'tool-output', id: str(p['itemId']), text: delta }, ...(unheld ? this.background() : [])];
      }
      case 'item/fileChange/outputDelta':
        return str(p['delta']) === '' ? [] : [{ type: 'tool-output', id: str(p['itemId']), text: str(p['delta']) }];
      case 'thread/settings/updated': {
        // Which of its two modes the thread is in (the schema's `collaborationMode.mode`: "plan" or "default").
        const mode = str(obj(obj(p['threadSettings'])['collaborationMode'])['mode']);
        return mode === 'plan' || mode === 'default' ? [{ type: 'mode', mode }] : [];
      }
      case 'turn/plan/updated': {
        const todos = list(p['plan'])
          .map(obj)
          .map((step): AgentTodo => ({ text: str(step['step']), status: step['status'] === 'completed' ? 'done' : step['status'] === 'inProgress' ? 'active' : 'pending' }))
          .filter((todo) => todo.text !== '');
        return [{ type: 'todos', todos }];
      }
      case 'thread/tokenUsage/updated': {
        const usage = obj(p['tokenUsage']);
        const total = obj(usage['total']);
        const last = obj(usage['last']);
        this.total = { input: num(total['inputTokens']), output: num(total['outputTokens']), cached: num(total['cachedInputTokens']) };
        const window = num(usage['modelContextWindow']);
        const used = num(last['inputTokens']) + num(last['outputTokens']);
        return window > 0 && used > 0 ? [{ type: 'context', used, window }] : [];
      }
      case 'account/rateLimits/updated':
        return [{ type: 'usage', usage: codexUsage(obj(p['rateLimits'])) }];
      case 'thread/compacted':
        return [{ type: 'notice', id: this.nextId('compact'), level: 'info', text: 'The conversation was made shorter to fit: earlier parts are kept as a summary.' }];
      case 'error': {
        const message = str(obj(p['error'])['message']);
        if (p['willRetry'] === true) return [{ type: 'status', status: 'working', text: 'The provider did not answer; trying again' }];
        return message ? [{ type: 'notice', id: this.nextId('error'), level: 'error', text: message }] : [];
      }
      case 'turn/completed': {
        const turn = obj(p['turn']);
        const status = turn['status'] === 'interrupted' ? 'interrupted' : turn['status'] === 'failed' ? 'failed' : 'completed';
        const error = status === 'failed' ? str(obj(turn['error'])['message']) || 'The turn failed' : null;
        const ended = this.turnId;
        this.turnId = null;
        this.items.clear();
        if (status === 'interrupted') for (const open of this.commands.values()) if (open.turn === ended) open.held = true;
        const usage = { input: Math.max(0, this.total.input - this.last.input), output: Math.max(0, this.total.output - this.last.output), cached: Math.max(0, this.total.cached - this.last.cached) };
        return [{ type: 'turn-ended', status, error, usage: usage.input + usage.output > 0 ? usage : null, cost: null, at: now }, ...this.background()];
      }
      default:
        return [];
    }
  }

  private started(item: Json, now: number): AgentEvent[] {
    const id = str(item['id']);
    if (id === '') return [];
    this.items.set(id, item);
    switch (item['type']) {
      case 'agentMessage':
      case 'plan':
        return [{ type: 'text', id, text: str(item['text']), append: false, done: false, parent: null }];
      case 'reasoning':
        return [{ type: 'thinking', id, text: '', append: false, done: false, parent: null }];
      case 'commandExecution': {
        const command = str(item['command']);
        if (!this.commands.has(id)) this.commands.set(id, { command, processId: str(item['processId']) || null, turn: this.turnId, tail: '', cut: false, held: false });
        // Codex runs each command through a login shell (`/bin/zsh -lc ls`): the row says the command itself.
        const shown = unwrapShell(command);
        return [{ type: 'tool', id, name: 'commandExecution', tool: 'command', title: shown.replace(/\s+/g, ' ').slice(0, 120), detail: shown, path: null, parent: null, at: now }];
      }
      case 'fileChange': {
        const paths = list(item['changes']).map((change) => str(obj(change)['path'])).filter(Boolean);
        return [{ type: 'tool', id, name: 'fileChange', tool: 'edit', title: paths.length === 1 ? base(paths[0]!) : paths.length > 1 ? `${base(paths[0]!)} and ${paths.length - 1} more` : 'files', detail: paths.join('\n'), path: paths[0] ?? null, parent: null, at: now }];
      }
      case 'mcpToolCall':
        return [{ type: 'tool', id, name: `mcp__${str(item['server'])}__${str(item['tool'])}`, tool: 'mcp', title: str(item['tool']), detail: str(item['server']) ? `from ${str(item['server'])}` : '', path: null, parent: null, at: now }];
      case 'dynamicToolCall':
        return [{ type: 'tool', id, name: str(item['tool']), tool: 'other', title: str(item['tool']), detail: '', path: null, parent: null, at: now }];
      case 'webSearch':
        return [{ type: 'tool', id, name: 'webSearch', tool: 'web', title: str(item['query']).slice(0, 80), detail: str(item['query']), path: null, parent: null, at: now }];
      case 'collabAgentToolCall':
        return [{ type: 'tool', id, name: 'collabAgentToolCall', tool: 'agent', title: str(item['prompt']).replace(/\s+/g, ' ').slice(0, 80) || 'Another agent', detail: str(item['prompt']), path: null, parent: null, at: now }];
      case 'contextCompaction':
        return [{ type: 'notice', id: this.nextId('compact'), level: 'info', text: 'The conversation was made shorter to fit: earlier parts are kept as a summary.' }];
      default:
        return []; // the user's own message, a hook's prompt, a picture looked at, …
    }
  }

  /** The changes of a file-change item as one diff, each file under its name. */
  private changes(item: Json): string {
    return list(item['changes'])
      .map(obj)
      .map((change) => {
        const kind = str(obj(change['kind'])['type']);
        const body = str(change['diff']);
        // Codex gives a new or a removed file as its content, a changed one as a diff.
        const diff = body.startsWith('@@') || body.includes('\n@@') ? body : kind === 'delete' ? diffOfTexts(body, '') : kind === 'add' ? diffOfTexts('', body) : body;
        return `--- ${str(change['path'])}\n${diff}`;
      })
      .join('\n');
  }

  private completed(item: Json, now: number): AgentEvent[] {
    const id = str(item['id']);
    if (id === '') return [];
    this.items.set(id, item);
    const ended = (status: unknown): 'done' | 'failed' | 'denied' => (status === 'declined' ? 'denied' : status === 'failed' ? 'failed' : 'done');
    switch (item['type']) {
      case 'plan':
        // The plan Codex proposes in its plan mode: said like anything it says, and kept, to be asked about when the turn has ended.
        this.proposed = str(item['text']).trim() || null;
        return [{ type: 'text', id, text: str(item['text']), append: false, done: true, parent: null }];
      case 'agentMessage':
        return [{ type: 'text', id, text: str(item['text']), append: false, done: true, parent: null }];
      case 'reasoning': {
        const text = [...list(item['summary']), ...(list(item['summary']).length === 0 ? list(item['content']) : [])].map(str).filter(Boolean).join('\n\n');
        return [{ type: 'thinking', id, text, append: false, done: true, parent: null }];
      }
      case 'commandExecution':
        this.commands.delete(id);
        return [{ type: 'tool-done', id, status: ended(item['status']), output: typeof item['aggregatedOutput'] === 'string' ? item['aggregatedOutput'] : null, diff: null, exitCode: typeof item['exitCode'] === 'number' ? item['exitCode'] : null, at: now }, ...this.background()];
      case 'fileChange':
        return [{ type: 'tool-done', id, status: ended(item['status']), output: null, diff: this.changes(item), exitCode: null, at: now }];
      case 'mcpToolCall':
      case 'dynamicToolCall': {
        const error = str(obj(item['error'])['message']);
        const result = item['result'] === undefined || item['result'] === null ? '' : JSON.stringify(item['result']).slice(0, 4000);
        return [{ type: 'tool-done', id, status: error ? 'failed' : ended(item['status']), output: error || result, diff: null, exitCode: null, at: now }];
      }
      case 'webSearch':
      case 'collabAgentToolCall':
        return [{ type: 'tool-done', id, status: ended(item['status']), output: null, diff: null, exitCode: null, at: now }];
      default:
        return [];
    }
  }

  /**
   * A request of Codex's, as something to ask the user. `requestId` is Mozel's own name for it.
   * Null for a kind Mozel does not answer.
   */
  ask(method: string, params: unknown, requestId: string, now: number): { request: AgentRequest; kind: CodexAsk } | null {
    const p = obj(params);
    const itemId = str(p['itemId']);
    const item = this.items.get(itemId) ?? {};
    const choices: PermissionChoice[] = [
      { id: 'allow', label: 'Allow' },
      // Codex lets the same command through for the rest of the session, no other (its `acceptForSession`).
      { id: 'allow-session', label: method === 'item/fileChange/requestApproval' ? 'Allow edits from here on' : 'Allow this command from here on' },
      { id: 'deny', label: 'Deny' },
    ];
    if (method === 'item/commandExecution/requestApproval') {
      // What is asked about is the command the shell is given (`/bin/zsh -lc ls` → `ls`).
      const command = unwrapShell(str(p['command']) || str(item['command']));
      const reason = str(p['reason']);
      // The prefix Codex would keep for the user (`proposedExecpolicyAmendment`, its schema: the command's words): what
      // Everywhere writes into its rules file, and what Mozel's own rule for the project holds. Kept by request, for the answer.
      const prefix = list(p['proposedExecpolicyAmendment']).map(str).filter(Boolean);
      this.prefixes.set(requestId, prefix);
      const offer: ReachOffer = { rule: commandRuleName(prefix.length > 0 ? prefix : null, command), text: prefix.length > 0 ? prefix.join(' ') : command.replace(/\s+/g, ' ').trim(), kind: 'command', ...(prefix.length > 0 ? { prefix } : {}) };
      return { kind: 'command', request: { id: requestId, kind: 'permission', entry: itemId || null, tool: 'command', name: 'Command', title: command.replace(/\s+/g, ' ').slice(0, 120), detail: command, diff: '', choices, at: now, ...(reason !== '' ? { reason: reason.slice(0, 300) } : {}), offer } };
    }
    if (method === 'item/fileChange/requestApproval') {
      const paths = list(item['changes']).map((change) => str(obj(change)['path'])).filter(Boolean);
      const title = paths.length === 1 ? base(paths[0]!) : paths.length > 1 ? `${base(paths[0]!)} and ${paths.length - 1} more` : 'files';
      const reason = str(p['reason']).slice(0, 300);
      const offer: ReachOffer = { rule: 'edits', text: 'edits', kind: 'edit' };
      return { kind: 'file', request: { id: requestId, kind: 'permission', entry: itemId || null, tool: 'edit', name: 'Edit', title, detail: paths.join('\n'), diff: this.changes(item), choices, at: now, ...(reason !== '' ? { reason } : {}), offer } };
    }
    if (method === 'item/tool/requestUserInput') {
      const questions = list(p['questions'])
        .map(obj)
        .map((q): AgentQuestion => ({ id: str(q['id']), header: str(q['header']), question: str(q['question']), options: list(q['options']).map(obj).map((option) => ({ label: str(option['label']), description: str(option['description']) })), multi: false }))
        .filter((q) => q.id !== '');
      return { kind: 'input', request: { id: requestId, kind: 'question', entry: itemId || null, questions, at: now } };
    }
    return null;
  }

  /** The answer Codex waits for, from the user's. */
  decision(kind: CodexAsk, answer: AgentAnswer | null): unknown {
    if (kind === 'input') {
      const answers: Record<string, { answers: string[] }> = {};
      for (const [question, labels] of Object.entries(answer?.answers ?? {})) answers[question] = { answers: labels };
      return { answers };
    }
    // Nobody answered (the turn ended, the program is going): the request is taken back.
    if (answer === null) return { decision: 'cancel' };
    const prefix = this.prefixes.get(answer.requestId);
    this.prefixes.delete(answer.requestId);
    if (answer.choice !== 'allow' && answer.choice !== 'allow-session') return { decision: 'decline' };
    const stop = answer.reach && answer.reach !== 'once' ? answer.reach : answer.choice === 'allow-session' ? 'conversation' : 'once';
    // An edit has no rule in Codex: beyond this call only the session's leave. A command: the session's leave, Codex's
    // own user-wide prefix rule (Everywhere), or a plain accept for the project, whose rule Mozel keeps itself.
    if (kind === 'file') return { decision: stop === 'once' ? 'accept' : 'acceptForSession' };
    return { decision: codexDecision(stop, prefix) };
  }

  /** The prefix Codex proposed with each command's request (`proposedExecpolicyAmendment`), until it is answered. */
  private readonly prefixes = new Map<string, string[]>();
}
