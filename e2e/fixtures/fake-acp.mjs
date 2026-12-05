#!/usr/bin/env node
// A stand-in for an agent that speaks the Agent Client Protocol (version 1) over its input and
// output, for the tests of Mozel's ACP driver (tests/agent-drivers.test.ts). No model, no network.
//
// MADE FROM THE SCHEMA, NOT FROM AN AGENT. No ACP agent was installed where this was written:
// the methods and the shapes are those of the protocol's own schema, as T3 Code vendors it
// (packages/effect-acp). What a real agent does beyond the schema (when it asks leave, what it
// puts into a tool call's content) is not known here. A driver that passes against this
// stand-in has been shown to speak the schema, no more.
//
// It does what the prompt says, one instruction a line:
//
//   say <text…>              a message, in chunks
//   think <text…>            a thought, in chunks
//   read <path>              a tool call of kind "read" (never asks)
//   write <path> <text…>     a tool call of kind "edit": asks leave, with a diff as its content
//   run <command…>           a tool call of kind "execute": asks leave
//   todo <a> | <b> | <c>     its plan
//   count <n>                counts to n, slowly (something to cancel)
//   wait <ms>                does nothing for a while
//   recall                   says which prompts it remembers
//   which                    says which of its own modes it is in
//   mode <id>                changes its own mode and says so (`current_mode_update`)
//   fail <text…>             the prompt is answered with an error
//   refuse                   the turn ends with the stop reason "refusal"
//   exit <code>              the program ends at once
//
//   plan <a> | <b>           a plan put before the user as Claude's ACP adapter does (a "switch_mode" call carrying
//                            it, with the adapter's ways to go on); says which was chosen, or ends the turn as
//                            "cancelled" when it is sent back
//   shell <command…>         a command in the shape Claude's adapter gives one ("Terminal" first, then the command
//                            and its description, its output fenced as a console block); asks leave
//   system                   says the first line of the instructions it was given with its session
//   dirs                     says the folders it was given besides its own (`additionalDirectories`); it takes them
//                            only with FAKE_ACP_DIRS=1, which it then says in its handshake (the protocol's capability)
//   model <id>               takes another model by itself and says so as a setting (`config_option_update`)
//   models                   says which model and effort it runs
//   how                      says how its session began: new, loaded, or resumed
//   options                  says its other settings (like Claude's adapter only): fast=<on|off> agent=<id>
//
// Any other line is said back. With FAKE_ACP_NO_LOAD=1 it says it cannot load a session.
//
// LIKE CLAUDE'S ADAPTER (the argument --like-claude, or FAKE_ACP_LIKE_CLAUDE=1): what a real agent does as recorded
// (@agentclientprotocol/claude-agent-acp 0.99.1, tests/fixtures/acp/claude-agent-acp.jsonl), in that recording's
// shapes: its settings (`configOptions`: its modes, two models, how hard it thinks) and
// `session/set_config_option`; another model taken by itself when it is put into planning; `usage_update` after every
// step; words into a running turn (`_session/steering`, said in its handshake's `_meta`); a session taken up without
// a replay (`session/resume`) and instructions taken with a session (`systemPrompt`).
//
// It has three modes of its own (`default`, `plan`, `yolo`), told with a new or loaded session
// (the schema's `modes`), unless FAKE_ACP_NO_MODES=1. In `plan` it writes and runs nothing and
// says what it would have done; in `yolo` it asks no leave.

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const STEP_MS = Number(process.env.FAKE_ACP_STEP_MS || 12);
const LIKE_CLAUDE = process.env.FAKE_ACP_LIKE_CLAUDE === '1' || process.argv.includes('--like-claude');
// Takes other folders besides its own (made up: an adapter that says the protocol's `additionalDirectories`).
const DIRS = process.env.FAKE_ACP_DIRS === '1';
// Its modes named only as a setting of the category "mode", as OpenCode 2.3.0 names them (build, plan).
const MODES_AS_SETTING = process.env.FAKE_ACP_MODES_AS_SETTING === '1';
const STORE = process.env.FAKE_ACP_STORE || path.join(os.tmpdir(), 'mozel-fake-acp');
mkdirSync(STORE, { recursive: true });

const write = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const respond = (id, result) => write({ id, result });
const refuse = (id, message, code = -32000) => write({ id, error: { code, message } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waiting = new Map();
let nextRequest = 500;
function ask(method, params) {
  const id = nextRequest++;
  write({ id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}
/** Asks, and resolves with the whole answer (its error too): to see how a question taken back is answered. */
function askWhole(method, params) {
  const id = nextRequest++;
  write({ id, method, params });
  return { id, answer: new Promise((resolve) => waiting.set(id, Object.assign((value) => resolve(value), { whole: true }))) };
}

let session = null; // { id, cwd, prompts: [text] }
const MODES = process.env.FAKE_ACP_NO_MODES === '1' ? [] : [
  { id: 'default', name: 'Default', description: 'Asks before it changes anything' },
  { id: 'plan', name: 'Plan', description: 'Plans, and changes nothing' },
  { id: 'yolo', name: 'YOLO', description: 'Asks nothing' },
];
let mode = 'default';
let model = 'fast';
let effort = 'default';
/** Its other settings, as Claude's adapter has such (Fast mode, an agent persona; made up: their ids and words). */
let fastMode = false;
let persona = 'default';
/** The client said it draws boolean settings (`clientCapabilities.session.configOptions.boolean`). */
let booleans = false;
/** What a running turn still has to do: words steered into it are added here. */
let running = null;
/** How much its context holds, in the tokens of no model: a step adds a little. */
let used = 18_000;
const MODELS = [
  { value: 'fast', name: 'Fast 1', description: 'Quick answers' },
  { value: 'large', name: 'Large 2', description: 'Harder work' },
];
const settings = () => [
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode, options: MODES.map((entry) => ({ value: entry.id, name: entry.name, description: entry.description })) },
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: 'default', name: 'Default (recommended)', description: 'Large 2' }, ...MODELS] },
  { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: effort, options: ['default', 'low', 'high'].map((value) => ({ value, name: value[0].toUpperCase() + value.slice(1) })) },
  // A boolean only for a client that said it draws them, as the protocol asks.
  ...(booleans ? [{ id: 'fast', name: 'Fast mode', description: 'Faster output from the same model', category: 'model_config', type: 'boolean', currentValue: fastMode }] : []),
  { id: 'agent', name: 'Agent', description: 'Who answers in this session', type: 'select', currentValue: persona, options: [{ value: 'default', name: 'Default', description: 'The agent itself' }, { value: 'reviewer', name: 'Reviewer', description: 'Reads, and writes nothing' }] },
];
const modeState = () => ({ ...(MODES.length > 0 && !MODES_AS_SETTING ? { modes: { currentModeId: mode, availableModes: MODES } } : {}), ...(LIKE_CLAUDE || MODES_AS_SETTING ? { configOptions: settings() } : {}) });
const settingsSaid = () => update({ sessionUpdate: 'config_option_update', configOptions: settings() });
const usage = () => {
  if (!LIKE_CLAUDE) return;
  used += 120;
  update({ sessionUpdate: 'usage_update', used, size: 200_000 });
};
let cancelled = false;
/** Kinds of tool allowed "always". */
const always = new Set();
const keep = () => writeFileSync(path.join(STORE, `${session.id}.json`), JSON.stringify({ cwd: session.cwd, prompts: session.prompts, messages: session.messages ?? [] }));
/** The instructions a session was given, where the client gave some (`systemPrompt`, only to an agent that said it takes them). */
const systemOf = (params) => (LIKE_CLAUDE ? (params.systemPrompt?.content ?? []).filter((block) => block?.type === 'text').map((block) => block.text).join('\n\n') : '');
const update = (body) => write({ method: 'session/update', params: { sessionId: session.id, update: body } });

function inside(rel) {
  const target = path.resolve(session.cwd, rel);
  if (!target.startsWith(session.cwd + path.sep)) throw new Error(`outside the folder: ${rel}`);
  return target;
}

async function chunks(kind, text) {
  // As Claude's adapter: every message of its own carries the id of that message.
  const messageId = LIKE_CLAUDE && kind === 'agent_message_chunk' ? `msg_${randomUUID().slice(0, 12)}` : undefined;
  // Which of the user's messages each of its own answered: what a fork from a message keeps (`session/fork`).
  if (messageId) (session.messages ??= []).push({ id: messageId, prompt: session.prompts.length });
  for (const piece of text.match(/\S+\s*|\s+/g) ?? []) {
    if (cancelled) break;
    update({ sessionUpdate: kind, ...(messageId ? { messageId } : {}), content: { type: 'text', text: piece } });
    await sleep(STEP_MS);
  }
}

/** Asks leave for a tool call, unless its kind was allowed "always". True when it may go on. */
async function leave(call) {
  if (mode === 'yolo' || always.has(call.kind)) return true;
  const answer = await ask('session/request_permission', {
    sessionId: session.id,
    toolCall: call,
    options: LIKE_CLAUDE
      ? [
          { optionId: 'once', name: 'Yes', kind: 'allow_once' },
          { optionId: 'always', name: 'Yes, and don’t ask again for this command', kind: 'allow_always' },
          { optionId: 'no', name: 'No', kind: 'reject_once' },
        ]
      : [
          { optionId: 'once', name: 'Allow', kind: 'allow_once' },
          { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
          { optionId: 'no', name: 'Reject', kind: 'reject_once' },
        ],
  });
  const outcome = answer?.outcome;
  if (outcome?.outcome !== 'selected') return false;
  if (outcome.optionId === 'always') always.add(call.kind);
  return outcome.optionId === 'once' || outcome.optionId === 'always';
}

async function obey(line) {
  const [verb, ...rest] = line.trim().split(/\s+/);
  const text = rest.join(' ');
  switch (verb) {
    case 'say':
      return chunks('agent_message_chunk', text);
    case 'withdraw': {
      // Asks leave, then takes the question back before anyone answers ($/cancel_request), and says how it was answered.
      const toolCallId = `withdraw-${Date.now()}`;
      const call = { toolCallId, title: text, kind: 'execute', status: 'pending', rawInput: { command: text } };
      update({ sessionUpdate: 'tool_call', ...call });
      const { id, answer } = askWhole('session/request_permission', { sessionId: session.id, toolCall: call, options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
      await sleep(150);
      write({ method: '$/cancel_request', params: { requestId: id } });
      const whole = await answer;
      update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' });
      return chunks('agent_message_chunk', `Withdrawn: ${whole.error?.code ?? 'answered'}.`);
    }
    case 'think':
      return chunks('agent_thought_chunk', text);
    case 'read': {
      const file = inside(rest[0] ?? '');
      const toolCallId = `call_${randomUUID().slice(0, 8)}`;
      update({ sessionUpdate: 'tool_call', toolCallId, title: `Read ${rest[0]}`, kind: 'read', status: 'in_progress', locations: [{ path: file }], rawInput: { path: file } });
      update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: readFileSync(file, 'utf8') } }] });
      return;
    }
    case 'which':
      return chunks('agent_message_chunk', `mode=${mode}`);
    case 'options':
      return chunks('agent_message_chunk', `fast=${fastMode ? 'on' : 'off'} agent=${persona}`);
    case 'mode':
      if (!MODES.some((entry) => entry.id === rest[0])) return chunks('agent_message_chunk', `No such mode: ${rest[0]}`);
      mode = rest[0];
      return update({ sessionUpdate: 'current_mode_update', currentModeId: mode });
    case 'write': {
      if (mode === 'plan') return chunks('agent_message_chunk', `Planned: write ${rest[0]}. `);
      const file = inside(rest[0] ?? '');
      const newText = `${rest.slice(1).join(' ')}\n`;
      const oldText = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const toolCallId = `call_${randomUUID().slice(0, 8)}`;
      const content = [{ type: 'diff', path: file, oldText, newText }];
      const call = { toolCallId, title: `Write ${rest[0]}`, kind: 'edit', status: 'pending', locations: [{ path: file }], content, rawInput: { path: file } };
      update({ sessionUpdate: 'tool_call', ...call });
      if (!(await leave(call))) return update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' });
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, newText);
      return update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content });
    }
    case 'run': {
      if (mode === 'plan') return chunks('agent_message_chunk', `Planned: run ${text}. `);
      const toolCallId = `call_${randomUUID().slice(0, 8)}`;
      const call = { toolCallId, title: text, kind: 'execute', status: 'pending', rawInput: { command: text } };
      update({ sessionUpdate: 'tool_call', ...call });
      if (!(await leave(call))) return update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' });
      let output = '';
      let failed = false;
      try {
        output = execFileSync('/bin/sh', ['-c', text], { cwd: session.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) {
        output = String(error.stderr || error.message);
        failed = true;
      }
      return update({ sessionUpdate: 'tool_call_update', toolCallId, status: failed ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text: output.replace(/\n$/, '') } }] });
    }
    case 'todo':
      return update({ sessionUpdate: 'plan', entries: text.split('|').map((part, index) => ({ content: part.trim(), priority: 'medium', status: index === 0 ? 'completed' : index === 1 ? 'in_progress' : 'pending' })) });
    case 'count':
      return chunks('agent_message_chunk', Array.from({ length: Math.min(Number(rest[0]) || 10, 2000) }, (_, i) => `${i + 1}\n`).join(''));
    case 'wait':
      for (let left = Number(rest[0]) || 100; left > 0 && !cancelled; left -= 20) await sleep(Math.min(20, left));
      return;
    case 'recall':
      return chunks('agent_message_chunk', `I remember: ${session.prompts.slice(0, -1).map((p) => p.split('\n')[0]).join(' | ') || 'nothing before this'}`);
    case 'system':
      return chunks('agent_message_chunk', `system=${(session.system ?? '').split('\n')[0] || 'none'}`);
    case 'dirs':
      return chunks('agent_message_chunk', `dirs=${(session.dirs ?? []).join(',') || 'none'}`);
    case 'models':
      return chunks('agent_message_chunk', `model=${model} effort=${effort}`);
    case 'how':
      return chunks('agent_message_chunk', `how=${session.how ?? 'new'}`);
    case 'model':
      if (!MODELS.some((entry) => entry.value === rest[0])) return chunks('agent_message_chunk', `No such model: ${rest[0]}`);
      model = rest[0];
      return settingsSaid();
    case 'plan': {
      // As Claude's adapter: the plan rides on a call that leaves planning; its ways to go on are its own.
      const toolCallId = `toolu_${randomUUID().slice(0, 8)}`;
      const plan = text.split('|').map((part) => part.trim()).join('\n');
      update({ sessionUpdate: 'tool_call', toolCallId, title: 'Approve Plan', kind: 'switch_mode', status: 'pending', rawInput: {}, content: [] });
      update({ sessionUpdate: 'tool_call_update', toolCallId, rawInput: { plan } });
      const answer = await ask('session/request_permission', {
        sessionId: session.id,
        toolCall: { toolCallId, title: 'Approve Plan', kind: 'switch_mode', status: 'pending', rawInput: { plan } },
        options: [
          { optionId: 'exit-plan-default', name: 'Yes, manually approve edits', kind: 'allow_once' },
          { optionId: 'exit-plan-clear-auto', name: 'Yes, clear context (3% used) and use auto mode', kind: 'allow_always' },
          { optionId: 'exit-plan-auto', name: 'Yes, and use auto mode', kind: 'allow_always' },
          { optionId: 'exit-plan-bypass', name: 'Yes, and bypass permissions', kind: 'allow_always' },
          { optionId: 'reject', name: 'No, keep planning', kind: 'reject_once' },
        ],
      });
      const chose = answer?.outcome?.outcome === 'selected' ? answer.outcome.optionId : 'nothing';
      if (chose === 'reject' || chose === 'nothing') {
        update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' });
        // The adapter ends the turn by itself when its plan is sent back.
        cancelled = true;
        return;
      }
      mode = chose === 'exit-plan-bypass' ? 'yolo' : 'default';
      update({ sessionUpdate: 'current_mode_update', currentModeId: mode });
      if (LIKE_CLAUDE) settingsSaid();
      update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
      return chunks('agent_message_chunk', `chose=${chose} `);
    }
    case 'shell': {
      if (mode === 'plan') return chunks('agent_message_chunk', `Planned: run ${text}. `);
      // As Claude's adapter: named "Terminal" first, then the command and what it is for; its output fenced.
      const toolCallId = `toolu_${randomUUID().slice(0, 8)}`;
      const description = 'Runs what was asked';
      update({ sessionUpdate: 'tool_call', toolCallId, title: 'Terminal', kind: 'execute', status: 'pending', rawInput: {}, content: [] });
      update({ sessionUpdate: 'tool_call_update', toolCallId, title: text, rawInput: { command: text } });
      update({ sessionUpdate: 'tool_call_update', toolCallId, rawInput: { command: text, description }, content: [{ type: 'content', content: { type: 'text', text: description } }] });
      const call = { toolCallId, title: text, kind: 'execute', status: 'pending', rawInput: { command: text, description } };
      if (!(await leave(call))) return update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' });
      let output = '';
      try {
        output = execFileSync('/bin/sh', ['-c', text], { cwd: session.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) {
        output = String(error.stderr || error.message);
      }
      return update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', rawOutput: output.replace(/\n$/, ''), content: [{ type: 'content', content: { type: 'text', text: `\`\`\`console\n${output.replace(/\n$/, '')}\n\`\`\`` } }] });
    }
    case 'exit':
      process.exit(Number(rest[0]) || 0);
      return;
    default:
      return chunks('agent_message_chunk', `You said: ${line.trim()}`);
  }
}

async function prompt(id, params) {
  const blocks = Array.isArray(params.prompt) ? params.prompt : [];
  const text = blocks.filter((block) => block?.type === 'text').map((block) => block.text).join('\n');
  const pictures = blocks.filter((block) => block?.type === 'image').length;
  cancelled = false;
  session.prompts.push(text);
  // Mozel's questions about the harness (main/agent/once.ts askAcp): answered only in the planning mode, as JSON in a
  // fenced block. A contradiction is the first line that says "Always" and the first that says "Never"; a change adds
  // the user's words as a line to the last instruction file. Made up, as fake-claude's are.
  if (text.startsWith('Read the instruction files below') || text.startsWith('The user wants to change how you, the agent, are set up')) {
    if (mode !== 'plan') return refuse(id, `asked outside the planning mode (${mode})`);
    const blocks = [...text.matchAll(/^=== (.+?) \((.*?): .*?\) ===\n([\s\S]*?)(?=\n\n=== |\n\nAnswer with one JSON object|(?![\s\S]))/gm)].map((m) => ({ file: m[1], layer: m[2], text: m[3] }));
    let answer;
    if (text.startsWith('Read the instruction files below')) {
      const find = (word) => {
        for (const block of blocks) for (const line of block.text.split('\n')) if (line.includes(word)) return { file: block.file, quote: line.replace(/^[-*]\s*/, '').trim() };
        return null;
      };
      const always = find('Always');
      const never = find('Never');
      answer = { conflicts: always && never ? [{ fileA: always.file, quoteA: always.quote, fileB: never.file, quoteB: never.quote, why: 'One asks for what the other forbids.' }] : [] };
    } else {
      const words = /The user's words:\n([\s\S]*?)\n\nThe files:/.exec(text)?.[1]?.trim() ?? '';
      const file = blocks.filter((block) => block.layer === 'instructions').at(-1)?.file ?? '';
      answer = { file, find: '', replace: `- ${words}\n`, why: 'The stand-in adds the words as a line.' };
    }
    await chunks('agent_message_chunk', `Here it is:\n\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\`\n`);
    return respond(id, { stopReason: 'end_turn' });
  }
  const steps = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (pictures > 0) steps.unshift(`say I see ${pictures} ${pictures === 1 ? 'picture' : 'pictures'}.`);
  let failure = null;
  let refused = false;
  running = steps;
  try {
    // Read by place, not by iterator, so that steps steered in while it runs are done in this turn.
    for (let at = 0; at < steps.length; at += 1) {
      const line = steps[at];
      if (cancelled) break;
      if (line.startsWith('fail ')) {
        failure = line.slice(5);
        break;
      }
      if (line === 'refuse') {
        refused = true;
        break;
      }
      await obey(line);
      usage();
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  running = null;
  keep();
  if (failure !== null) refuse(id, failure);
  else respond(id, { stopReason: cancelled ? 'cancelled' : refused ? 'refusal' : 'end_turn' });
}

createInterface({ input: process.stdin }).on('line', (raw) => {
  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    return;
  }
  if (message.method === undefined) {
    const resolve = waiting.get(message.id);
    if (resolve) {
      waiting.delete(message.id);
      resolve(resolve.whole ? message : message.error ? null : message.result);
    }
    return;
  }
  const { id, method, params = {} } = message;
  switch (method) {
    case 'initialize':
      booleans = params.clientCapabilities?.session?.configOptions?.boolean !== undefined;
      return respond(id, {
        protocolVersion: Number(process.env.FAKE_ACP_VERSION || 1),
        agentCapabilities: {
          loadSession: process.env.FAKE_ACP_NO_LOAD !== '1',
          promptCapabilities: { image: process.env.FAKE_ACP_NO_IMAGES !== '1', audio: false, embeddedContext: false },
          ...(LIKE_CLAUDE || DIRS ? { sessionCapabilities: { ...(LIKE_CLAUDE ? { resume: {}, fork: {}, systemPrompt: { mode: { override: {} } } } : {}), ...(DIRS ? { additionalDirectories: {} } : {}) } } : {}),
        },
        // Like Claude's adapter, by its name: the one agent whose fork takes a message (its vendor field).
        agentInfo: LIKE_CLAUDE ? { name: '@agentclientprotocol/claude-agent-acp', title: 'Stand-in Claude Agent', version: '0.0.1' } : { name: 'stand-in-acp', title: 'Stand-in ACP', version: '0.0.1' },
        authMethods: [],
        ...(LIKE_CLAUDE ? { _meta: { steering: { supported: true } } } : {}),
      });
    case 'session/new':
      session = { id: randomUUID(), cwd: params.cwd || process.cwd(), prompts: [], system: systemOf(params), dirs: DIRS ? (params.additionalDirectories ?? []) : [] };
      mode = 'default';
      respond(id, { sessionId: session.id, ...modeState() });
      return update({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'plan', description: 'Make a plan', input: { hint: 'what for' } }, { name: 'test', description: 'Run the tests' }] });
    case 'session/load': {
      const file = path.join(STORE, `${params.sessionId}.json`);
      if (!existsSync(file)) return refuse(id, `Session not found: ${params.sessionId}`, -32002);
      const kept = JSON.parse(readFileSync(file, 'utf8'));
      session = { id: params.sessionId, cwd: params.cwd || kept.cwd, prompts: kept.prompts, messages: kept.messages ?? [], system: systemOf(params), dirs: DIRS ? (params.additionalDirectories ?? []) : [], how: 'loaded' };
      // The whole conversation is said again, as the protocol asks of an agent that loads one.
      for (const text of session.prompts) {
        update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } });
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `(replayed) ${text}` } });
      }
      return respond(id, MODES.length > 0 ? modeState() : null);
    }
    case 'session/resume': {
      if (!LIKE_CLAUDE) return refuse(id, `Method not found: ${method}`, -32601);
      const file = path.join(STORE, `${params.sessionId}.json`);
      if (!existsSync(file)) return refuse(id, `Session not found: ${params.sessionId}`, -32002);
      const kept = JSON.parse(readFileSync(file, 'utf8'));
      // Taken up without a word of what was said: the client has it.
      session = { id: params.sessionId, cwd: params.cwd || kept.cwd, prompts: kept.prompts, messages: kept.messages ?? [], system: systemOf(params), dirs: DIRS ? (params.additionalDirectories ?? []) : [], how: 'resumed' };
      return respond(id, modeState());
    }
    case 'session/fork': {
      // As Claude's adapter (src/fork-session.ts): a session of its own made from a kept one, up to and with the message
      // its vendor field names (`_meta.jetbrains.air.fork`, version 1), or with all of it.
      if (!LIKE_CLAUDE) return refuse(id, `Method not found: ${method}`, -32601);
      const file = path.join(STORE, `${params.sessionId}.json`);
      if (!existsSync(file)) return refuse(id, `Session not found: ${params.sessionId}`, -32002);
      const kept = JSON.parse(readFileSync(file, 'utf8'));
      const point = params._meta?.jetbrains?.air?.fork;
      let prompts = kept.prompts;
      let messages = kept.messages ?? [];
      if (point?.version === 1 && point.messageId) {
        const at = messages.findIndex((message) => message.id === point.messageId);
        if (at === -1) return refuse(id, `Message not found: ${point.messageId}`, -32602);
        prompts = prompts.slice(0, messages[at].prompt);
        messages = messages.slice(0, at + 1);
      }
      session = { id: randomUUID(), cwd: params.cwd || kept.cwd, prompts, messages, system: systemOf(params), dirs: DIRS ? (params.additionalDirectories ?? []) : [], how: point ? `forked at a message of ${prompts.length}` : 'forked' };
      mode = 'default';
      keep();
      return respond(id, { sessionId: session.id, ...modeState() });
    }
    case 'session/set_mode':
      if (!session || params.sessionId !== session.id) return refuse(id, 'no session');
      if (!MODES.some((entry) => entry.id === params.modeId)) return refuse(id, `Unknown mode: ${params.modeId}`, -32602);
      mode = params.modeId;
      // As Claude's adapter: planning takes the other model, said as a setting.
      if (LIKE_CLAUDE) {
        if (mode === 'plan') model = 'large';
        settingsSaid();
      }
      return respond(id, {});
    case 'session/set_config_option': {
      if (!(LIKE_CLAUDE || MODES_AS_SETTING) || !session || params.sessionId !== session.id) return refuse(id, 'no session');
      const setting = settings().find((entry) => entry.id === params.configId);
      if (setting?.type === 'boolean') {
        if (params.type !== 'boolean' || typeof params.value !== 'boolean') return refuse(id, `A boolean is set with type "boolean": ${params.configId}`, -32602);
        fastMode = params.value;
        return respond(id, { configOptions: settings() });
      }
      if (!setting || !setting.options.some((option) => option.value === params.value)) return refuse(id, `Unknown value: ${params.configId}=${params.value}`, -32602);
      if (params.configId === 'agent') persona = params.value;
      if (params.configId === 'mode') mode = params.value;
      if (params.configId === 'model') model = params.value === 'default' ? 'large' : params.value;
      if (params.configId === 'effort') effort = params.value;
      return respond(id, { configOptions: settings() });
    }
    case '_session/steering': {
      if (!LIKE_CLAUDE || !session || params.sessionId !== session.id) return refuse(id, 'no session');
      const words = (Array.isArray(params.prompt) ? params.prompt : []).filter((block) => block?.type === 'text').map((block) => block.text).join('\n');
      if (!running) return respond(id, { outcome: 'promptRequired', reason: 'noRunningTurn' });
      // Into the turn that runs: its lines are done after what it was doing.
      running.push(...words.split('\n').map((l) => l.trim()).filter(Boolean));
      session.prompts.push(words);
      return respond(id, { outcome: 'injected' });
    }
    case 'session/prompt':
      if (!session) return refuse(id, 'no session');
      return void prompt(id, params);
    case 'session/cancel':
      cancelled = true;
      return;
    default:
      if (id !== undefined) refuse(id, `Method not found: ${method}`, -32601);
  }
});
process.stdin.on('end', () => process.exit(0));
