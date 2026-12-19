// The Agent Client Protocol (agentclientprotocol.com, version 1) for agents that speak it over stdin and stdout:
// Gemini CLI, OpenCode and others. JSON-RPC 2.0, one message a line. This file is the protocol without a process: what
// Mozel sends, and a translator from the agent's `session/update` notifications and permission requests to the events
// of shared/agent.ts.
//
// Written from the protocol's schema as T3 Code vendors it (packages/effect-acp, MIT) and checked against Claude's ACP
// adapter (@agentclientprotocol/claude-agent-acp 0.99.1), recorded in tests/fixtures/acp/claude-agent-acp.jsonl. That
// recording shows `configOptions`, `usage_update`, a call named twice (a placeholder first, then the file or the
// command), a command's output fenced as a console block, and a plan offered as a request with five ways to go on.
// Other ACP agents are not tested.
//
// Mozel offers the agent neither its files nor a terminal (all client capabilities are off): the agent reads and
// writes by itself, and what it asks leave for comes as `session/request_permission`.

import { diffOfTexts, oneLine, sanitizeOptions, type AgentAccess, type AgentAnswer, type AgentCommand, type AgentEvent, type AgentMode, type AgentModel, type AgentOption, type AgentRequest, type AgentTodo, type PermissionChoice, type ToolKind } from './agent.ts';

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const base = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path;

export const ACP_VERSION = 1;
/** Mozel's side of the handshake: no client capabilities. It draws boolean settings as chips (`session.configOptions.boolean`). */
export const ACP_CLIENT = { protocolVersion: ACP_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, session: { configOptions: { boolean: {} } } }, clientInfo: { name: 'mozel', title: 'Mozel', version: '1' } };

/** The agent's own modes, from `modes.availableModes` in its answer to `session/new` or `session/load`. */
export function acpModes(available: unknown): AgentMode[] {
  return list(available)
    .map(obj)
    .filter((mode) => str(mode['id']) !== '')
    .slice(0, 50)
    .map((mode) => ({ id: str(mode['id']), name: str(mode['name']) || str(mode['id']), says: str(mode['description']) }));
}

/**
 * A setting the agent lets be chosen (the protocol's session config options): its `category` ("mode", "model",
 * "thought_level", or a word of the agent's own), its current value, and the values it offers.
 */
export interface AcpSetting {
  id: string;
  category: string;
  name: string;
  value: string;
  values: Array<{ value: string; name: string; says: string }>;
}

/** The agent's settings from `configOptions` (in answers to `session/new`, `session/load`, `session/set_config_option`, or a `config_option_update`). Grouped values are taken in order. */
export function acpSettings(raw: unknown): AcpSetting[] {
  const values = (options: unknown): AcpSetting['values'] =>
    list(options)
      .map(obj)
      .flatMap((entry) => (Array.isArray(entry['options']) ? list(entry['options']).map(obj) : [entry]))
      .filter((entry) => str(entry['value']) !== '')
      .slice(0, 100)
      .map((entry) => ({ value: str(entry['value']), name: str(entry['name']) || str(entry['value']), says: str(entry['description']) }));
  return list(raw)
    .map(obj)
    .filter((setting) => str(setting['id']) !== '' && (setting['type'] === undefined || setting['type'] === 'select'))
    .slice(0, 20)
    .map((setting) => ({ id: str(setting['id']), category: str(setting['category']), name: str(setting['name']) || str(setting['id']), value: str(setting['currentValue']), values: values(setting['options']) }));
}

/** The categories Mozel draws as its own pickers; every other setting is an AgentOption. */
const PICKED = new Set(['mode', 'model', 'thought_level']);

/**
 * The agent's other settings from `configOptions`, in its order: every select and boolean whose category Mozel does not
 * draw as its own picker (e.g. Fast mode and agent personas of Claude's adapter). An option of an unknown type is left
 * out, as the protocol asks; the agent keeps its own value.
 */
export function acpOptions(raw: unknown): AgentOption[] {
  return sanitizeOptions(
    list(raw)
      .map(obj)
      .filter((setting) => !PICKED.has(str(setting['category'])))
      .flatMap((setting) => {
        const kind = setting['type'] === 'boolean' ? 'boolean' : setting['type'] === undefined || setting['type'] === 'select' ? 'select' : null;
        if (kind === null) return [];
        const values = list(setting['options'])
          .map(obj)
          .flatMap((entry) => (Array.isArray(entry['options']) ? list(entry['options']).map(obj) : [entry]))
          .map((entry) => ({ value: str(entry['value']), name: str(entry['name']), says: str(entry['description']) }));
        return [{ id: str(setting['id']), name: str(setting['name']), says: str(setting['description']), category: str(setting['category']), kind, value: kind === 'boolean' ? setting['currentValue'] === true : str(setting['currentValue']), values }];
      }),
  );
}

/** The models, thought levels and modes the agent's settings name, as Mozel's catalog and thread hold them. */
export function acpChosen(settings: readonly AcpSetting[]): { models: AgentModel[]; model: string | null; efforts: string[]; effort: string | null; modes: AgentMode[]; mode: string | null } {
  const of = (category: string): AcpSetting | undefined => settings.find((setting) => setting.category === category);
  const thought = of('thought_level');
  // "default" is the agent's own choice, which Mozel says by choosing nothing.
  const efforts = (thought?.values ?? []).map((entry) => entry.value).filter((value) => value !== 'default');
  const model = of('model');
  const mode = of('mode');
  return {
    models: (model?.values ?? []).map((entry) => ({ id: entry.value, name: entry.name, says: entry.says, efforts })),
    model: model?.value || null,
    efforts,
    effort: thought && thought.value !== 'default' ? thought.value || null : null,
    modes: (mode?.values ?? []).map((entry) => ({ id: entry.value, name: entry.name, says: entry.says })),
    mode: mode?.value || null,
  };
}

/** A user message as a prompt: pictures (where the agent takes them), then the words. */
export function acpPrompt(text: string, images: ReadonlyArray<{ mediaType: string; data: string }>): unknown[] {
  return [...images.map((image) => ({ type: 'image', data: image.data, mimeType: image.mediaType })), { type: 'text', text }];
}

function kindOf(kind: unknown): ToolKind {
  switch (kind) {
    case 'read':
      return 'read';
    case 'edit':
    case 'delete':
    case 'move':
      return 'edit';
    case 'search':
      return 'search';
    case 'execute':
      return 'command';
    case 'fetch':
      return 'fetch';
    default:
      return 'other';
  }
}

/**
 * Whether a permission request passes without asking the user. The protocol has no setting for this: the agent asks,
 * and Mozel answers by the conversation's access. "Edits freely" lets reads and file changes through and asks about
 * the rest.
 */
export function acpLetsThrough(access: AgentAccess, kind: unknown): boolean {
  if (access === 'full') return true;
  if (access === 'supervised') return false;
  const tool = kindOf(kind);
  return tool === 'read' || tool === 'edit' || tool === 'search';
}

/** The option of a permission request that matches the user's choice; null when the agent offers none of that kind. */
export function acpOption(options: unknown, choice: PermissionChoice['id']): string | null {
  const offered = list(options).map(obj);
  const of = (kind: string): string | null => {
    const found = offered.find((option) => option['kind'] === kind);
    return found ? str(found['optionId']) || null : null;
  };
  if (choice === 'allow') return of('allow_once') ?? of('allow_always');
  if (choice === 'allow-session') return of('allow_always') ?? of('allow_once');
  return of('reject_once') ?? of('reject_always');
}

/** Mozel's answer that an option kind stands for; null for a kind the protocol does not name. */
function answerOf(kind: unknown): PermissionChoice['id'] | null {
  return kind === 'allow_once' ? 'allow' : kind === 'allow_always' ? 'allow-session' : kind === 'reject_once' || kind === 'reject_always' ? 'deny' : null;
}
const ORDER: ReadonlyArray<PermissionChoice['id']> = ['allow', 'allow-session', 'deny'];
/** Words of an option that would let everything through from then on without a question (Claude's "bypass permissions"). */
const LIFTS_EVERY_QUESTION = /bypass|dangerously|yolo|skip (all )?permissions|full access/i;

/** A call's output without the fence an agent may put around it (```console ... ```). */
function unfenced(text: string): string {
  const fenced = /^(`{3,}|~{3,})[\w+#.-]*\n([\s\S]*?)\n?\1\s*$/.exec(text);
  return fenced ? fenced[2]! : text;
}

/** The text and the diffs in a tool call's content. `says`: what the call is for, in the agent's words, not output. */
function contentOf(content: unknown, says = ''): { output: string; diff: string } {
  const texts: string[] = [];
  const diffs: string[] = [];
  for (const raw of list(content)) {
    const part = obj(raw);
    if (part['type'] === 'content') {
      const inner = obj(part['content']);
      const text = str(inner['text']);
      if (inner['type'] === 'text' && text !== '' && text !== says) texts.push(unfenced(text));
    } else if (part['type'] === 'diff') {
      const diff = diffOfTexts(str(part['oldText']), str(part['newText']));
      if (diff !== '') diffs.push(`--- ${str(part['path'])}\n${diff}`);
    }
  }
  return { output: texts.join('\n'), diff: diffs.join('\n') };
}

export class AcpTranslator {
  /** The message and thought being said: the protocol sends them in pieces. */
  private text: string | null = null;
  /** The agent's id of the message being said, where it names its messages (`messageId`, as Claude's adapter does). */
  private saying = '';
  private thought: string | null = null;
  private readonly tools = new Map<string, { title: string; kind: ToolKind; path: string | null; detail: string; says: string; switching: boolean }>();
  private counter = 0;
  private readonly mark: string;
  /** The commands the agent last said it has. */
  commands: AgentCommand[] = [];
  /** The agent's settings as it last sent them (`config_option_update`); null until it sends any that way. */
  settings: AcpSetting[] | null = null;
  /** The same, as raw settings (for its other settings: acpOptions). */
  configOptions: unknown = null;

  constructor(mark: string = globalThis.crypto.randomUUID().slice(0, 8)) {
    this.mark = mark;
  }

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}-${this.mark}-${this.counter}`;
  }

  /** Ends the open message and thought: something else follows them. */
  private close(except: 'text' | 'thought' | null = null): AgentEvent[] {
    const events: AgentEvent[] = [];
    if (this.text !== null && except !== 'text') {
      events.push({ type: 'text', id: this.text, text: '', append: true, done: true, parent: null });
      this.text = null;
      this.saying = '';
    }
    if (this.thought !== null && except !== 'thought') {
      events.push({ type: 'thinking', id: this.thought, text: '', append: true, done: true, parent: null });
      this.thought = null;
    }
    return events;
  }

  update(update: unknown, now: number): AgentEvent[] {
    const u = obj(update);
    switch (u['sessionUpdate']) {
      case 'agent_message_chunk': {
        const piece = obj(u['content'])['type'] === 'text' ? str(obj(u['content'])['text']) : '';
        if (piece === '') return [];
        const events = this.close('text');
        // Another message (the agent names each one): the one being said is done.
        const message = str(u['messageId']);
        if (this.text !== null && message !== '' && this.saying !== '' && message !== this.saying) events.push(...this.close());
        // The agent's name for the message is the turn's handle in its memory: what a fork from a message names (Claude's adapter).
        if (message !== '' && message !== this.saying) events.push({ type: 'anchor', anchor: message });
        if (message !== '') this.saying = message;
        if (this.text === null) {
          this.text = this.nextId('text');
          events.push({ type: 'text', id: this.text, text: piece, append: false, done: false, parent: null });
        } else events.push({ type: 'text', id: this.text, text: piece, append: true, done: false, parent: null });
        return events;
      }
      case 'agent_thought_chunk': {
        const piece = obj(u['content'])['type'] === 'text' ? str(obj(u['content'])['text']) : '';
        if (piece === '') return [];
        const events = this.close('thought');
        if (this.thought === null) {
          this.thought = this.nextId('thinking');
          events.push({ type: 'thinking', id: this.thought, text: piece, append: false, done: false, parent: null });
        } else events.push({ type: 'thinking', id: this.thought, text: piece, append: true, done: false, parent: null });
        return events;
      }
      case 'tool_call':
      case 'tool_call_update': {
        const id = str(u['toolCallId']);
        if (id === '') return [];
        const events = this.close();
        const known = this.tools.get(id);
        const location = str(obj(list(u['locations'])[0])['path']);
        const raw = obj(u['rawInput']);
        // A mode change that carries a plan (Claude's adapter leaves planning so) is a plan, as Claude Code's own is.
        const switching = u['kind'] === 'switch_mode' || known?.switching === true;
        const plan = switching ? str(raw['plan']) : '';
        const kind: ToolKind = plan !== '' || known?.kind === 'plan' ? 'plan' : u['kind'] === undefined && known ? known.kind : kindOf(u['kind']);
        const path = location || str(raw['path']) || str(raw['file_path']) || known?.path || null;
        const detail = plan || str(raw['command']) || path || known?.detail || '';
        // Named as Mozel names the rows of every agent: a file by its name, a command by its line, a plan as a plan, anything
        // else by the agent's title. Some agents name a call twice (a placeholder such as "Preparing file..." first): it is
        // named again here.
        const title = kind === 'plan' ? 'A plan' : (kind === 'read' || kind === 'edit') && path ? base(path) : kind === 'command' && detail !== '' ? oneLine(detail) : str(u['title']) || known?.title || (path ? base(path) : 'A tool');
        const says = str(raw['description']) || known?.says || '';
        if (!known || title !== known.title || kind !== known.kind || detail !== known.detail) {
          events.push({ type: 'tool', id, name: str(u['kind']) || (known ? '' : 'tool'), tool: kind, title, detail, path, parent: null, at: now });
        }
        this.tools.set(id, { title, kind, path, detail, says, switching });
        const { output, diff } = contentOf(u['content'], says);
        if (u['status'] === 'completed' || u['status'] === 'failed') events.push({ type: 'tool-done', id, status: u['status'] === 'failed' ? 'failed' : 'done', output: output === '' ? null : output, diff: diff === '' ? null : diff, exitCode: null, at: now });
        else if (output !== '') events.push({ type: 'tool-output', id, text: output });
        return events;
      }
      case 'plan': {
        const todos = list(u['entries'])
          .map(obj)
          .map((entry): AgentTodo => ({ text: str(entry['content']), status: entry['status'] === 'completed' ? 'done' : entry['status'] === 'in_progress' ? 'active' : 'pending' }))
          .filter((todo) => todo.text !== '');
        return [{ type: 'todos', todos }];
      }
      case 'available_commands_update':
        this.commands = list(u['availableCommands'])
          .map(obj)
          .filter((command) => str(command['name']) !== '')
          .map((command) => ({ name: str(command['name']), says: str(command['description']), hint: str(obj(command['input'])['hint']) }));
        return [];
      case 'current_mode_update':
        // The agent changed its own mode (e.g. it left planning).
        return [{ type: 'mode', mode: str(u['currentModeId']) || null }];
      case 'usage_update': {
        // How full its context is.
        const used = num(u['used']);
        const size = num(u['size']);
        return used > 0 && size > 0 ? [{ type: 'context', used, window: size }] : [];
      }
      case 'config_option_update':
        // Its settings anew, also those it changed by itself (Claude's adapter takes another model when it plans): the driver says what changed.
        this.settings = acpSettings(u['configOptions']);
        this.configOptions = u['configOptions'];
        return [];
      default:
        return []; // the user's own words echoed back, and any kind a newer agent adds
    }
  }

  /**
   * A `session/request_permission` as something to ask the user. A plan (a change out of planning that carries one) is
   * a plan to approve. Where Mozel's three answers map one to one onto the agent's options they are offered in Mozel's
   * words; otherwise (a plan's five ways to go on, two options of one kind) the agent's own are. Each answer names the
   * option it stands for. An option that would lift every question from then on is offered only to a conversation that
   * already has full access.
   */
  ask(params: unknown, requestId: string, now: number, access: AgentAccess = 'supervised'): AgentRequest {
    const p = obj(params);
    const call = obj(p['toolCall']);
    const id = str(call['toolCallId']);
    const known = this.tools.get(id);
    const tool = call['kind'] === undefined && known ? known.kind : kindOf(call['kind']);
    const raw = obj(call['rawInput']);
    const path = str(obj(list(call['locations'])[0])['path']) || str(raw['path']) || str(raw['file_path']) || known?.path || '';
    const command = str(raw['command']);
    const title = (tool === 'read' || tool === 'edit') && path ? base(path) : tool === 'command' && command !== '' ? oneLine(command) : str(call['title']) || known?.title || (path ? base(path) : 'A tool');
    const offered = list(p['options'])
      .map(obj)
      .filter((option) => str(option['optionId']) !== '' && answerOf(option['kind']) !== null)
      .filter((option) => access === 'full' || !LIFTS_EVERY_QUESTION.test(`${str(option['optionId'])} ${str(option['name'])}`));
    const ids = offered.map((option) => answerOf(option['kind']));
    const plan = call['kind'] === 'switch_mode' ? str(raw['plan']) : '';
    const own = plan !== '' || new Set(ids).size !== ids.length;
    const choices: PermissionChoice[] = own
      ? offered.map((option) => ({ id: answerOf(option['kind'])!, label: oneLine(str(option['name']) || str(option['optionId']), 80), option: str(option['optionId']) }))
      : offered
          .map((option): PermissionChoice => {
            const answer = answerOf(option['kind'])!;
            // Allowing the like from then on: edits by that name, anything else by the agent's own name for it.
            const label = answer === 'allow' ? 'Allow' : answer === 'deny' ? 'Deny' : tool === 'edit' ? 'Allow edits from here on' : oneLine(str(option['name']), 60) || 'Allow this from here on';
            return { id: answer, label, option: str(option['optionId']) };
          })
          .sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
    if (plan !== '') return { id: requestId, kind: 'plan', entry: id || null, plan, choices, at: now };
    if (!choices.some((choice) => choice.id === 'deny')) choices.push({ id: 'deny', label: 'Deny' });
    return { id: requestId, kind: 'permission', entry: id || null, tool, name: tool === 'command' ? 'Command' : tool === 'edit' ? 'Edit' : tool === 'read' ? 'Read' : tool === 'fetch' ? 'Fetch' : 'Tool', title, detail: command || path, diff: contentOf(call['content']).diff, choices, at: now };
  }

  /**
   * The answer the agent waits for; null means nobody answered (the turn was stopped). `shown`: the choices offered.
   * Only a shown option is ever chosen; one named in the answer that was not shown is taken as a refusal. An answer that
   * names none (another tab's strip says only "Allow" or "Deny") takes the shown choice of its kind; where "from here on"
   * could mean several (a plan's ways to go on), it takes the plain allow.
   */
  outcome(params: unknown, answer: AgentAnswer | null, shown: readonly PermissionChoice[] = []): unknown {
    if (!answer) return { outcome: { outcome: 'cancelled' } };
    const named = shown.filter((choice) => choice.option !== undefined);
    if (named.length === 0) {
      const optionId = acpOption(obj(params)['options'], answer.choice ?? 'deny');
      return { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } };
    }
    const of = (id: PermissionChoice['id']): PermissionChoice[] => named.filter((entry) => entry.id === id);
    const choice = answer.choice ?? 'deny';
    let taken: PermissionChoice | undefined;
    if (answer.option !== undefined) taken = named.find((entry) => entry.option === answer.option) ?? of('deny')[0];
    else if (choice === 'allow-session') taken = of('allow-session').length === 1 ? of('allow-session')[0] : of('allow')[0];
    else if (choice === 'allow') taken = of('allow')[0] ?? (of('allow-session').length === 1 ? of('allow-session')[0] : undefined);
    else taken = of('deny')[0];
    return { outcome: taken?.option ? { outcome: 'selected', optionId: taken.option } : { outcome: 'cancelled' } };
  }

  /**
   * The end of a turn, from the answer to `session/prompt`. `stopped`: the user stopped it. A turn the agent ends as
   * "cancelled" by itself (Claude's adapter does when its plan is sent back) ended as it chose.
   */
  ended(result: unknown, now: number, stopped = true): AgentEvent[] {
    const reason = str(obj(result)['stopReason']);
    const events = this.close();
    this.tools.clear();
    if (reason === 'max_tokens' || reason === 'max_turn_requests') events.push({ type: 'notice', id: this.nextId('limit'), level: 'warn', text: reason === 'max_tokens' ? 'The agent stopped: it reached the most it can say in one answer.' : 'The agent stopped: it reached the most steps it takes in one turn.' });
    const status = reason === 'cancelled' && stopped ? 'interrupted' : reason === 'refusal' ? 'failed' : 'completed';
    events.push({ type: 'turn-ended', status, error: reason === 'refusal' ? 'The agent refused to go on.' : null, usage: null, cost: null, at: now });
    return events;
  }

  failed(message: string, now: number): AgentEvent[] {
    const events = this.close();
    this.tools.clear();
    events.push({ type: 'turn-ended', status: 'failed', error: message, usage: null, cost: null, at: now });
    return events;
  }
}
