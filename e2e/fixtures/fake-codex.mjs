#!/usr/bin/env node
// A stand-in for Codex's app server (`codex app-server`), for the tests of Mozel's Codex driver
// (tests/agent-drivers.test.ts). No model, no network.
//
// MADE FROM THE SCHEMA, NOT FROM THE PROGRAM. Codex was not installed where this was written:
// the methods and the shapes of the messages are those of the schema Codex publishes for its app
// server, as T3 Code vendors it (packages/effect-codex-app-server), and of T3 Code's own mock
// peer. What the real program does beyond that schema (the order of its notifications, what it
// asks leave for under which policy) is not known here. A driver that passes against this
// stand-in has been shown to speak the schema, no more.
//
// It does what the user's message says, one instruction a line:
//
//   say <text…>              an agent message, streamed word by word
//   think <text…>            a reasoning item
//   write <path> <text…>     a file change (asks, when the sandbox is read-only)
//   run <command…>           a command (asks, when the approval policy is "untrusted")
//   ask <question> | <a> | <b>   asks the user to choose
//   todo <a> | <b> | <c>     its plan: the first step done, the second under way
//   count <n>                counts to n, slowly (something to interrupt)
//   wait <ms>                does nothing for a while
//   recall                   says which messages of the user's it remembers
//   which                    says its model, effort, approval policy and sandbox
//   mode                     says which collaboration mode the thread is in
//   servers                  says which MCP servers the thread's configuration names (`config` of thread/start)
//   roots                    says the writable roots its configuration names (`sandbox_workspace_write.writable_roots`)
//   network                  says whether its configuration lets the workspace's sandbox reach the network
//   fail <text…>             the turn fails with this error
//   behind <command…>        a command that goes on after its turn (a server): its item stays open,
//                            what it prints comes as output deltas, and it is ended by
//                            `thread/backgroundTerminals/terminate` (experimental, as in the schema)
//   exit <code>              the program ends at once
//
// Any other line is said back.
//
// Its plan mode is the schema's `collaborationMode` on `turn/start` ("plan" or "default", with
// settings that name a model), taken only from a client whose handshake asked for the
// experimental part of the interface; the thread keeps the mode. In plan mode nothing is
// written or run: the steps come back as a `plan` item at the end of the turn. That the field
// stands on `turn/start` and needs that capability is how Codex's own documentation of its app
// server has it; the schema T3 Code vendors names the type and leaves the field out.

import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

if (process.argv[2] !== 'app-server') {
  process.stderr.write('usage: codex app-server\n');
  process.exit(2);
}

const STEP_MS = Number(process.env.FAKE_CODEX_STEP_MS || 12);
const STORE = process.env.FAKE_CODEX_STORE || path.join(os.tmpdir(), 'mozel-fake-codex');
mkdirSync(STORE, { recursive: true });

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const respond = (id, result) => write({ id, result });
const refuse = (id, message, code = -32600) => write({ id, error: { code, message } });
const notify = (method, params) => write({ method, params });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What Codex asked of the client and still waits for, by the id of its request. */
const waiting = new Map();
let nextRequest = 10_000;
function ask(method, params) {
  const id = nextRequest++;
  write({ id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}

// ----- the thread ------------------------------------------------------------------------------

let thread = null; // { id, cwd, model, approvalPolicy, sandbox, turns: [{ id, text }] }
let effort = 'medium';
/** What the user let through for the rest of the session. */
const allowed = { command: false, file: false };
// The user-wide prefix rules (the real program's `~/.codex/rules/default.rules`, one `prefix_rule(pattern=[…],
// decision="allow")` a line, as codex-rs/execpolicy/src/amend.rs writes it). Never the real file: under CODEX_HOME
// when a test gives one, else in the stand-in's store.
const rulesFile = path.join(process.env.CODEX_HOME || path.join(STORE, 'codex-home'), 'rules', 'default.rules');
/** The prefix the real program proposes to remember for a command (its `proposedExecpolicyAmendment`): made up as the first two words, or the one. */
const proposedPrefix = (command) => {
  const words = command.trim().split(/\s+/);
  return words.slice(0, Math.min(2, words.length));
};
const prefixRules = () => {
  try {
    return readFileSync(rulesFile, 'utf8')
      .split('\n')
      .map((line) => /^prefix_rule\(pattern=(\[.*\]), decision="allow"\)$/.exec(line.trim()))
      .filter(Boolean)
      .map((m) => JSON.parse(m[1]));
  } catch {
    return [];
  }
};
/** Whether a user-wide prefix rule lets a command through. */
const allowedByRule = (command) => {
  const words = command.trim().split(/\s+/);
  return prefixRules().some((prefix) => prefix.length > 0 && prefix.every((word, i) => words[i] === word));
};
const appendPrefixRule = (prefix) => {
  mkdirSync(path.dirname(rulesFile), { recursive: true });
  const before = existsSync(rulesFile) ? readFileSync(rulesFile, 'utf8') : '';
  writeFileSync(rulesFile, `${before}${before !== '' && !before.endsWith('\n') ? '\n' : ''}prefix_rule(pattern=[${prefix.map((word) => JSON.stringify(word)).join(', ')}], decision="allow")\n`);
};
const keep = () => writeFileSync(path.join(STORE, `${thread.id}.json`), JSON.stringify({ turns: thread.turns, mode: thread.mode }));
/** The handshake asked for the experimental part of the interface. */
let experimental = false;
const changes = (line) => /^(write|run)\s/.test(line);

let running = null; // { id, aborted, steps }
/** Commands that go on after their turn, by Codex's own name for their process (`processId`, not an OS pid). */
const behind = new Map();
const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };

function inside(rel) {
  const target = path.resolve(thread.cwd, rel);
  if (!target.startsWith(thread.cwd + path.sep)) throw new Error(`outside the folder: ${rel}`);
  return target;
}

async function said(turn, type, deltaMethod, text) {
  const id = `item_${randomUUID().slice(0, 8)}`;
  notify('item/started', { threadId: thread.id, turnId: turn.id, startedAtMs: Date.now(), item: type === 'reasoning' ? { type, id, summary: [], content: [] } : { type, id, text: '' } });
  let so = '';
  for (const piece of text.match(/\S+\s*|\s+/g) ?? []) {
    if (turn.aborted) break;
    so += piece;
    notify(deltaMethod, { threadId: thread.id, turnId: turn.id, itemId: id, delta: piece, ...(type === 'reasoning' ? { summaryIndex: 0 } : {}) });
    await sleep(STEP_MS);
  }
  notify('item/completed', { threadId: thread.id, turnId: turn.id, completedAtMs: Date.now(), item: type === 'reasoning' ? { type, id, summary: [so], content: [] } : { type, id, text: so } });
}

async function obey(turn, line) {
  const [verb, ...rest] = line.trim().split(/\s+/);
  const text = rest.join(' ');
  const at = { threadId: thread.id, turnId: turn.id };
  switch (verb) {
    case 'say':
      return said(turn, 'agentMessage', 'item/agentMessage/delta', text);
    // The thread made shorter (thread/compact/start): one item of its own in a turn of its own.
    case '(compaction)': {
      const item = { type: 'contextCompaction', id: `item_${randomUUID().slice(0, 8)}` };
      notify('item/started', { ...at, startedAtMs: Date.now(), item });
      notify('item/completed', { ...at, completedAtMs: Date.now(), item });
      return;
    }
    case 'think':
      return said(turn, 'reasoning', 'item/reasoning/summaryTextDelta', text);
    case 'run': {
      const id = `item_${randomUUID().slice(0, 8)}`;
      // As the real app server says it: the command through a login shell, `/bin/zsh -lc ls`.
      const wrapped = /^[^\s'"$`\\;&|<>()]+$/.test(text) ? `/bin/zsh -lc ${text}` : `/bin/zsh -lc '${text.replace(/'/g, `'\\''`)}'`;
      const item = { type: 'commandExecution', id, command: wrapped, cwd: thread.cwd, commandActions: [], status: 'inProgress' };
      notify('item/started', { ...at, startedAtMs: Date.now(), item });
      if (thread.approvalPolicy === 'untrusted' && !allowed.command && !allowedByRule(text)) {
        // With the prefix it would keep for the user (`proposedExecpolicyAmendment`, the schema's `Array<string>`).
        const answer = await ask('item/commandExecution/requestApproval', { ...at, itemId: id, command: wrapped, cwd: thread.cwd, reason: null, startedAtMs: Date.now(), proposedExecpolicyAmendment: proposedPrefix(text) });
        let decision = answer?.decision;
        if (decision === 'acceptForSession') allowed.command = true;
        // The user-wide rule (the schema's `{ acceptWithExecpolicyAmendment: { execpolicy_amendment } }`): appended to the rules file, as the real program does.
        if (decision && typeof decision === 'object' && Array.isArray(decision.acceptWithExecpolicyAmendment?.execpolicy_amendment)) {
          appendPrefixRule(decision.acceptWithExecpolicyAmendment.execpolicy_amendment);
          decision = 'accept';
        }
        if (decision !== 'accept' && decision !== 'acceptForSession') {
          notify('item/completed', { ...at, completedAtMs: Date.now(), item: { ...item, status: 'declined', aggregatedOutput: null, exitCode: null } });
          return;
        }
      }
      let output = '';
      let exitCode = 0;
      try {
        output = execFileSync('/bin/sh', ['-c', text], { cwd: thread.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) {
        output = String(error.stderr || error.message);
        exitCode = error.status ?? 1;
      }
      if (output !== '') notify('item/commandExecution/outputDelta', { ...at, itemId: id, delta: output });
      notify('item/completed', { ...at, completedAtMs: Date.now(), item: { ...item, status: exitCode === 0 ? 'completed' : 'failed', aggregatedOutput: output, exitCode, durationMs: 5 } });
      return;
    }
    case 'write': {
      const rel = rest[0] ?? '';
      const file = inside(rel);
      const content = `${rest.slice(1).join(' ')}\n`;
      const before = existsSync(file) ? readFileSync(file, 'utf8') : null;
      const oldLines = before === null ? [] : before.replace(/\n$/, '').split('\n');
      const newLines = content.replace(/\n$/, '').split('\n');
      // A new file is given as its content, a changed one as a diff (as the schema's `diff: string` is used by Codex).
      const change = before === null ? { path: file, kind: { type: 'add' }, diff: content } : { path: file, kind: { type: 'update', move_path: null }, diff: [`@@ -1,${oldLines.length} +1,${newLines.length} @@`, ...oldLines.map((l) => `-${l}`), ...newLines.map((l) => `+${l}`)].join('\n') };
      const id = `item_${randomUUID().slice(0, 8)}`;
      const item = { type: 'fileChange', id, changes: [change], status: 'inProgress' };
      notify('item/started', { ...at, startedAtMs: Date.now(), item });
      if (thread.sandbox === 'read-only' && !allowed.file) {
        const answer = await ask('item/fileChange/requestApproval', { ...at, itemId: id, reason: null, startedAtMs: Date.now() });
        if (answer?.decision === 'acceptForSession') allowed.file = true;
        if (answer?.decision !== 'accept' && answer?.decision !== 'acceptForSession') {
          notify('item/completed', { ...at, completedAtMs: Date.now(), item: { ...item, status: 'declined' } });
          return;
        }
      }
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
      notify('item/completed', { ...at, completedAtMs: Date.now(), item: { ...item, status: 'completed' } });
      return;
    }
    case 'ask': {
      const [question = 'Which one?', ...options] = text.split('|').map((part) => part.trim());
      const answer = await ask('item/tool/requestUserInput', { ...at, itemId: `item_${randomUUID().slice(0, 8)}`, isBlocking: true, questions: [{ id: 'q1', header: 'Choice', question, options: options.map((label) => ({ label, description: `Choose ${label}` })) }] });
      await said(turn, 'agentMessage', 'item/agentMessage/delta', `You chose ${answer?.answers?.q1?.answers?.[0] ?? 'nothing'}.`);
      return;
    }
    case 'todo':
      notify('turn/plan/updated', { ...at, explanation: null, plan: text.split('|').map((part, index) => ({ step: part.trim(), status: index === 0 ? 'completed' : index === 1 ? 'inProgress' : 'pending' })) });
      return;
    case 'count':
      return said(turn, 'agentMessage', 'item/agentMessage/delta', Array.from({ length: Math.min(Number(rest[0]) || 10, 2000) }, (_, i) => `${i + 1}\n`).join(''));
    case 'wait':
      for (let left = Number(rest[0]) || 100; left > 0 && !turn.aborted; left -= 20) await sleep(Math.min(20, left));
      return;
    case 'recall':
      return said(turn, 'agentMessage', 'item/agentMessage/delta', `I remember: ${thread.turns.slice(0, -1).map((t) => t.text.split('\n')[0]).join(' | ') || 'nothing before this'}`);
    case 'which':
      return said(turn, 'agentMessage', 'item/agentMessage/delta', `model=${thread.model} effort=${effort} approval=${thread.approvalPolicy} sandbox=${thread.sandbox}`);
    case 'mode':
      return said(turn, 'agentMessage', 'item/agentMessage/delta', `mode=${thread.mode}`);
    case 'network':
      return said(turn, 'agentMessage', 'item/agentMessage/delta', `network=${String((thread.config ?? {})['sandbox_workspace_write.network_access'] ?? 'default')} sandbox=${thread.sandbox}`);
    case 'roots':
      return said(turn, 'agentMessage', 'item/agentMessage/delta', `roots=${((thread.config ?? {})['sandbox_workspace_write.writable_roots'] ?? []).join(',') || 'none'}`);
    case 'servers': {
      // As Codex reads the overrides: `mcp_servers.<name>.url`, and its headers as a table.
      const config = thread.config ?? {};
      const names = Object.keys(config).map((key) => /^mcp_servers\.([^.]+)\.url$/.exec(key)?.[1]).filter(Boolean);
      const words = names.map((name) => `${name} at ${config[`mcp_servers.${name}.url`]} ${/^Bearer [0-9a-f]{16,}$/.test(config[`mcp_servers.${name}.http_headers`]?.Authorization ?? '') ? 'with a bearer token' : 'without a token'}`);
      return said(turn, 'agentMessage', 'item/agentMessage/delta', `servers: ${words.join(', ') || 'none'}`);
    }
    case 'behind': {
      // Made up from the schema: a commandExecution item that stays open past its turn, named as Codex names a command (a
      // login shell around it), with a processId of Codex's own. Mozel counts what starts with its program as the program's
      // own, so this begins a few seconds after the program.
      const wait = Math.max(0, 3_500 - process.uptime() * 1000);
      if (wait > 0) await sleep(wait);
      const id = `item_${randomUUID().slice(0, 8)}`;
      const processId = `pty-${behind.size + 1}-${randomUUID().slice(0, 4)}`;
      const item = { type: 'commandExecution', id, command: `/bin/zsh -lc '${text.replace(/'/g, `'\\''`)}'`, cwd: thread.cwd, processId, commandActions: [], status: 'inProgress' };
      notify('item/started', { ...at, startedAtMs: Date.now(), item });
      const child = spawn('/bin/sh', ['-lc', text], { cwd: thread.cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      behind.set(processId, child);
      const out = (chunk) => notify('item/commandExecution/outputDelta', { ...at, itemId: id, delta: String(chunk) });
      child.stdout.on('data', out);
      child.stderr.on('data', out);
      child.on('exit', (code, signal) => {
        behind.delete(processId);
        notify('item/completed', { ...at, completedAtMs: Date.now(), item: { ...item, status: code === 0 && !signal ? 'completed' : 'failed', aggregatedOutput: null, exitCode: code } });
      });
      return;
    }
    case 'exit':
      process.exit(Number(rest[0]) || 0);
      return;
    default:
      return said(turn, 'agentMessage', 'item/agentMessage/delta', `You said: ${line.trim()}`);
  }
}

const linesOf = (input) => (Array.isArray(input) ? input : []).filter((part) => part?.type === 'text').map((part) => part.text).join('\n');

async function turnOf(text, pictures) {
  const turn = { id: `turn_${randomUUID().slice(0, 8)}`, aborted: false, steps: text.split('\n').map((l) => l.trim()).filter(Boolean) };
  if (pictures > 0) turn.steps.unshift(`say I see ${pictures} ${pictures === 1 ? 'picture' : 'pictures'}.`);
  running = turn;
  thread.turns.push({ id: turn.id, text });
  return turn;
}

async function run(turn) {
  notify('turn/started', { threadId: thread.id, turn: { id: turn.id, status: 'inProgress', items: [] } });
  let failure = null;
  try {
    for (let index = 0; index < turn.steps.length && !turn.aborted; index += 1) {
      const line = turn.steps[index];
      if (line.startsWith('fail ')) {
        failure = line.slice(5);
        break;
      }
      // In plan mode nothing is changed: what would be done is kept for the plan.
      if (thread.mode === 'plan' && changes(line)) continue;
      await obey(turn, line);
    }
    const planned = thread.mode === 'plan' ? turn.steps.filter(changes) : [];
    if (planned.length > 0 && !turn.aborted && failure === null) {
      const id = `item_${randomUUID().slice(0, 8)}`;
      const text = `# Plan\n\n${planned.map((line) => `- ${line}`).join('\n')}`;
      notify('item/started', { threadId: thread.id, turnId: turn.id, startedAtMs: Date.now(), item: { type: 'plan', id, text: '' } });
      notify('item/plan/delta', { threadId: thread.id, turnId: turn.id, itemId: id, delta: text });
      notify('item/completed', { threadId: thread.id, turnId: turn.id, completedAtMs: Date.now(), item: { type: 'plan', id, text } });
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  keep();
  usage.inputTokens += 900;
  usage.outputTokens += 60;
  usage.cachedInputTokens += 400;
  usage.totalTokens = usage.inputTokens + usage.outputTokens;
  notify('thread/tokenUsage/updated', { threadId: thread.id, turnId: turn.id, tokenUsage: { total: { ...usage }, last: { inputTokens: 900, outputTokens: 60, cachedInputTokens: 400, reasoningOutputTokens: 0, totalTokens: 960 }, modelContextWindow: 272000 } });
  running = null;
  notify('turn/completed', { threadId: thread.id, turn: { id: turn.id, items: [], status: turn.aborted ? 'interrupted' : failure !== null ? 'failed' : 'completed', error: failure !== null ? { message: failure } : null, durationMs: 10 } });
}

// ----- the input line by line -------------------------------------------------------------------

createInterface({ input: process.stdin }).on('line', (raw) => {
  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    return;
  }
  // An answer to something this side asked.
  if (message.method === undefined) {
    const resolve = waiting.get(message.id);
    if (resolve) {
      waiting.delete(message.id);
      resolve(message.error ? null : message.result);
    }
    return;
  }
  const { id, method, params = {} } = message;
  switch (method) {
    case 'initialize':
      experimental = params.capabilities?.experimentalApi === true;
      return respond(id, { userAgent: 'stand-in-codex', codexHome: STORE, platformFamily: 'unix', platformOs: 'macos' });
    case 'initialized':
      return;
    case 'model/list':
      return respond(id, {
        data: [
          { id: 'gpt-stand-in', model: 'gpt-stand-in', displayName: 'Stand-in GPT', description: 'The stand-in’s own', hidden: false, isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Quick' }, { reasoningEffort: 'medium', description: 'Even' }, { reasoningEffort: 'high', description: 'Thorough' }] },
          { id: 'gpt-stand-in-mini', model: 'gpt-stand-in-mini', displayName: 'Stand-in GPT Mini', description: 'Small', hidden: false, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [] },
          { id: 'gpt-hidden', model: 'gpt-hidden', displayName: 'Hidden', description: '', hidden: true, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [] },
        ],
      });
    // The skills for a folder, as Codex 0.169 answers: a plugin's with its name before a colon.
    case 'skills/list':
      return respond(id, {
        data: (params.cwds ?? [process.cwd()]).map((cwd) => ({
          cwd,
          skills: [
            { name: 'hello:greet', description: 'Greets in the probe plugin', path: path.join(STORE, 'skills', 'greet', 'SKILL.md'), scope: 'user', enabled: true, pluginId: 'hello@probe-market' },
            { name: 'quiet', description: 'Turned off', path: path.join(STORE, 'skills', 'quiet', 'SKILL.md'), scope: 'user', enabled: false, pluginId: null },
          ],
          errors: [],
        })),
      });
    case 'account/rateLimits/read': {
      // The plan's usage (0.169's schema: `rateLimits`, `rateLimitsByLimitId`): what STORE/rate-limits.json holds; without
      // it, refused as for an account without a ChatGPT sign-in. Each ask is noted with its parameters.
      appendFileSync(path.join(STORE, 'rate-limit-asks.log'), `${JSON.stringify(params ?? null)}\n`);
      // As a Codex might that takes no parameters there (made up: FAKE_CODEX_OLD_LIMITS).
      if (process.env.FAKE_CODEX_OLD_LIMITS === '1' && Object.keys(params ?? {}).length > 0) return refuse(id, 'Invalid request: unknown field `excludeResetCreditDetails`', -32602);
      const file = path.join(STORE, 'rate-limits.json');
      if (!existsSync(file)) return refuse(id, 'codex account authentication required to read rate limits');
      return respond(id, JSON.parse(readFileSync(file, 'utf8')));
    }
    case 'account/read':
      // As the real answer holds it: nothing of it may be kept or shown by Mozel (which never asks for it).
      return respond(id, { account: { type: 'chatgpt', email: 'someone@example.invalid', planType: 'plus' }, requiresOpenaiAuth: false });
    case 'thread/start':
    case 'thread/resume': {
      let turns = [];
      let mode = 'default';
      if (method === 'thread/resume') {
        const file = path.join(STORE, `${params.threadId}.json`);
        if (!existsSync(file)) return refuse(id, `thread not found: ${params.threadId}`);
        const kept = JSON.parse(readFileSync(file, 'utf8'));
        turns = kept.turns;
        // The thread keeps the mode it was last told ("for this turn and subsequent turns").
        mode = kept.mode === 'plan' ? 'plan' : 'default';
      }
      thread = { id: method === 'thread/resume' ? params.threadId : randomUUID(), cwd: params.cwd || process.cwd(), model: params.model || 'gpt-stand-in', approvalPolicy: params.approvalPolicy || 'on-request', sandbox: params.sandbox || 'workspace-write', turns, mode };
      // What the thread was configured with is not kept with it: Codex is given it again when the thread is taken up.
      thread.config = params.config ?? null;
      respond(id, { thread: { id: thread.id }, model: thread.model, modelProvider: 'stand-in', approvalPolicy: thread.approvalPolicy, sandbox: thread.sandbox, cwd: thread.cwd });
      if (method === 'thread/start') notify('thread/started', { thread: { id: thread.id } });
      return;
    }
    case 'thread/fork': {
      // A thread of its own, made from another up to and with one of its turns.
      const file = path.join(STORE, `${params.threadId}.json`);
      if (!existsSync(file)) return refuse(id, `thread not found: ${params.threadId}`);
      const all = JSON.parse(readFileSync(file, 'utf8')).turns;
      const last = params.lastTurnId ? all.findIndex((turn) => turn.id === params.lastTurnId) : all.length - 1;
      if (params.lastTurnId && last === -1) return refuse(id, `turn not found: ${params.lastTurnId}`);
      thread = { id: randomUUID(), cwd: params.cwd || process.cwd(), model: params.model || 'gpt-stand-in', approvalPolicy: params.approvalPolicy || 'on-request', sandbox: params.sandbox || 'workspace-write', turns: all.slice(0, last + 1) };
      thread.config = params.config ?? null;
      keep();
      respond(id, { thread: { id: thread.id }, model: thread.model, modelProvider: 'stand-in', approvalPolicy: thread.approvalPolicy, sandbox: thread.sandbox, cwd: thread.cwd });
      return notify('thread/started', { thread: { id: thread.id } });
    }
    case 'thread/revert': {
      const index = thread?.turns.findIndex((turn) => turn.id === params.beforeTurnId) ?? -1;
      if (!thread || index === -1) return refuse(id, `turn not found: ${params.beforeTurnId}`);
      thread.turns = thread.turns.slice(0, index);
      keep();
      respond(id, { thread: { id: thread.id } });
      return notify('thread/reverted', { threadId: thread.id });
    }
    case 'turn/start': {
      if (!thread) return refuse(id, 'no thread');
      if (running) return refuse(id, 'a turn is already running');
      if (params.model) thread.model = params.model;
      if (params.effort) effort = params.effort;
      if (params.collaborationMode !== undefined) {
        const wanted = params.collaborationMode;
        if (!experimental) return refuse(id, 'turn/start.collaborationMode requires experimentalApi capability');
        if (!['plan', 'default'].includes(wanted?.mode) || typeof wanted?.settings?.model !== 'string' || wanted.settings.model === '') return refuse(id, 'Invalid request: collaborationMode', -32602);
        if (wanted.mode !== thread.mode) {
          thread.mode = wanted.mode;
          notify('thread/settings/updated', { threadId: thread.id, threadSettings: { collaborationMode: wanted, model: thread.model, modelProvider: 'stand-in', approvalPolicy: thread.approvalPolicy, cwd: thread.cwd } });
        }
      }
      const pictures = (params.input ?? []).filter((part) => part?.type === 'localImage' || part?.type === 'image').length;
      // A skill named in the input is said back (made up, for the tests), before what the words ask.
      const named = (params.input ?? []).filter((part) => part?.type === 'skill').map((part) => `say skill ${part.name} at ${path.basename(path.dirname(part.path))}`);
      return void turnOf([...named, linesOf(params.input)].join('\n'), pictures).then((turn) => {
        respond(id, { turn: { id: turn.id, status: 'inProgress', items: [] } });
        void run(turn);
      });
    }
    // Made shorter as a turn of its own, started by the request (the turn's events follow its answer). Made up.
    case 'thread/compact/start': {
      if (!thread) return refuse(id, 'no thread');
      if (running) return refuse(id, 'a turn is already running');
      return void turnOf('(compaction)', 0).then((turn) => {
        respond(id, {});
        void run(turn);
      });
    }
    case 'turn/steer': {
      if (!running || running.id !== params.expectedTurnId) return refuse(id, 'no such turn is running');
      running.steps.push(...linesOf(params.input).split('\n').map((l) => l.trim()).filter(Boolean));
      return respond(id, { turnId: running.id });
    }
    case 'thread/backgroundTerminals/terminate': {
      if (!experimental) return refuse(id, 'thread/backgroundTerminals/terminate requires experimentalApi capability');
      const child = behind.get(params.processId);
      if (!child) return respond(id, { terminated: false });
      // Made up, for the tests: which were ended by request (Mozel may also end a command itself).
      appendFileSync(path.join(STORE, 'terminated.log'), `${params.processId}\n`);
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        // Gone already.
      }
      return respond(id, { terminated: true });
    }
    case 'turn/interrupt': {
      if (running) running.aborted = true;
      // What it asked and nobody answered is over with the turn.
      for (const [requestId, resolve] of waiting) {
        waiting.delete(requestId);
        resolve(null);
      }
      return respond(id, {});
    }
    default:
      if (id !== undefined) refuse(id, `Method not found: ${method}`, -32601);
  }
});
process.stdin.on('end', () => process.exit(0));
