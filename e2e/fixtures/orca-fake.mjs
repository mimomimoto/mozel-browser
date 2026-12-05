// A stand-in for Orca's runtime (Orca 1.4.271) in Mozel's tests, built from the traffic recorded against the real one over
// its local socket (tests/fixtures/orca/: one chat on Claude Haiku with nine runs, every frame both ways) and from Orca's
// contracts as read in its source (its journal schemas, its wire types, its E2EE handshake), never from memory.
//
// It speaks what Mozel uses of the real runtime: the runtime record (`orca-runtime.json` in the data folder), the
// WebSocket on 127.0.0.1 with Orca's E2EE v2 handshake (the host half of main/orca/e2ee.ts, proven against Orca's own
// vectors), the device token of an access link, `status.get`, `host.declareAccount`, `repo.list`, `worktree.list`,
// `agent.list`, the streams `agentSession.subscribeStatus`, `runtime.clientEvents.subscribe` and `agentSession.subscribe`,
// `agentSession.history`, a paired device's uploads into a chat's attachment store (`agentSessionAttachment.upload*`, Orca
// 1.4.284, read from its bundled code), and the mutations with their envelope checked as Orca checks them (the operation id's shape, the
// fingerprint recomputed, the fence compared): `send`, `cancel`, `respondToApproval`, `respondToQuestion`, `setOption`;
// `rename`, `close`, `delete`, `options`, `agent.launch`. Runs are played from the recorded items' shapes with fresh ids
// and the test's words.
//
// What happens is kept for the test (`commands`: every request received), and the test drives "Orca's own window"
// through `control` (a message typed there, an approval that waits, an answer given there, a rename, a close, a revocation).

import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import nacl from 'tweetnacl';
import { hostAccept } from '../../src/main/orca/e2ee.ts';
import { startBots } from './orca-bots-fake.mjs';

const here = path.join(import.meta.dirname, '..', '..', 'tests', 'fixtures', 'orca');
const OPERATION_ID = /^\d{13}-[0-9a-f]{32}$/;
const FINGERPRINT_METHOD = { 'agentSession.respondToApproval': 'agentSession.respondTo:approval', 'agentSession.respondToQuestion': 'agentSession.respondTo:question' };

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}
const fingerprint = (method, sessionId, fields) => createHash('sha256').update(canonical({ method, sessionId, fields })).digest('hex');
const opId = () => `${Date.now()}-${randomUUID().replace(/-/g, '')}`;
// A queued message's fingerprint as Orca 1.4.284 keeps it (`queuedMessageBodyFingerprint`): the send's, over the body
// without who sent it and how it came (its `Ni`).
const UNPRINTED = ['from', 'typedBy', 'origin', 'asker', 'connectorConversation', 'leaveEligible', 'connectorDelivery', 'connectorClaim', 'carriedCards', 'carriedAskers', 'memorySource', 'triggeredBy', 'automationRun'];
const bodyFingerprint = (sessionId, body) => fingerprint('agentSession.send', sessionId, { body: Object.fromEntries(Object.entries(body).filter(([key]) => !UNPRINTED.includes(key))) });

/** The recorded chat's last whole page: every item of the real chat, as templates for the stand-in's runs. */
function recordedItems() {
  const pages = readFileSync(path.join(here, 'history.jsonl'), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
  const whole = [...pages].reverse().find((page) => page.result.ok === false) ?? pages[0];
  return whole.result.page.items;
}
const TEMPLATES = recordedItems();
const template = (pick) => structuredClone(TEMPLATES.find(pick) ?? null);
const T = {
  user: template((i) => i.body.kind === 'message' && i.body.role === 'user'),
  assistant: template((i) => i.body.kind === 'message' && i.body.role === 'assistant'),
  reasoning: template((i) => i.body.kind === 'message' && i.body.role === 'reasoning'),
  turnRunning: template((i) => i.body.kind === 'turn' && i.body.state === 'running') ?? template((i) => i.body.kind === 'turn'),
  turnDone: template((i) => i.body.kind === 'turn' && i.body.state === 'completed'),
  tool: template((i) => i.body.kind === 'tool-call' && i.body.name === 'Write' && i.body.state === 'completed'),
  toolDenied: template((i) => i.body.kind === 'tool-call' && i.body.state === 'failed'),
  approval: template((i) => i.body.kind === 'approval' && i.body.toolName === 'Write'),
  plan: template((i) => i.body.kind === 'approval' && /plan/i.test(i.body.title)),
  planCall: template((i) => i.body.kind === 'tool-call' && i.body.name === 'ExitPlanMode'),
  question: template((i) => i.body.kind === 'question'),
  status: template((i) => i.body.kind === 'status'),
};
for (const [name, value] of Object.entries(T)) if (!value) throw new Error(`the recording has no ${name} item`);

export async function startFakeOrca(options = {}) {
  const dataDir = options.dataDir;
  if (!dataDir) throw new Error('startFakeOrca needs a dataDir');
  mkdirSync(dataDir, { recursive: true });
  const projectRoot = options.projectRoot ?? path.join(dataDir, 'orca-project');
  mkdirSync(projectRoot, { recursive: true });
  const delayMs = options.delayMs ?? 30;
  const runtimeId = randomUUID();
  const hostKeys = nacl.box.keyPair();
  const repoId = randomUUID();
  const worktreeId = `${repoId}::${projectRoot}`;
  const worktreeInstance = randomUUID();
  // Orca's projects: the recorded one, and any a client added since (`repo.add`, as Mozel's quick chats' folder is).
  const repos = [{ id: repoId, path: projectRoot, displayName: path.basename(projectRoot), kind: 'git', worktreeId, instance: worktreeInstance, addedAt: 1795438124671 }];
  const repoOfWorktree = (id) => repos.find((one) => one.worktreeId === id) ?? null;
  const commands = [];
  const devices = new Map(); // token -> { deviceId, revoked, reach }
  const connections = new Set();
  const statusSubs = new Set(); // { conn, id }
  const eventSubs = new Set(); // { conn, id }: Orca's client events (its bots' `botsChanged`)
  const pushEvent = (event) => {
    for (const sub of eventSubs) sub.conn.reply({ id: sub.id, ok: true, result: event, streaming: true });
  };
  const sessions = new Map();
  // Orca's chat attachment store (its `agent-session-attachments/<upload id>/<name>`): uploads under way, and the files
  // committed, by path (Orca 1.4.284's store: `startUpload`, `appendChunk`, `commitUpload`, `abortUpload`).
  const storeDir = path.join(dataDir, 'agent-session-attachments');
  const uploads = new Map();
  const conversationCommands = [];
  const steers = [];
  const forks = [];
  const stored = new Map();
  let nextAnswer = null;
  let launchFails = null;
  let launchMs = 0;
  let protocolVersion = options.protocol ?? 3;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  /** A git method's worktree: a `path:` selector naming a folder of a project Orca lists (or a folder inside one). */
  const gitTarget = (params) => {
    const selector = typeof params?.worktree === 'string' ? params.worktree : '';
    if (!selector.startsWith('path:')) return { error: { code: 'invalid_argument', message: 'Missing worktree selector' } };
    const where = selector.slice('path:'.length);
    if (!repos.some((one) => where === one.path || where.startsWith(one.path + path.sep))) return { error: { code: 'invalid_argument', message: 'Unknown worktree' } };
    return { path: where };
  };
  const runGit = (cwd, args) => execFileSync('git', args, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });

  // ----- the chats ---------------------------------------------------------------------------------

  const summary = (s) => ({
    sessionId: s.id,
    workspaceId: s.worktreeId,
    agent: s.agent,
    status: s.pending ? 'attention' : s.turn ? 'working' : s.items.size > 0 ? 'idle' : null,
    latestPrompt: s.latestPrompt,
    model: s.options.model,
    effort: s.options.effort,
    interactionMode: s.options.interactionMode,
    permissionMode: s.options.permissionMode,
    ...(s.lastAssistant ? { lastAssistantMessage: s.lastAssistant } : {}),
    ...(s.pending?.kind === 'approval' ? { awaitsApproval: { tool: s.pending.tool ?? 'Write' } } : {}),
    ...(s.pending?.kind === 'question' ? { awaitsBlockingQuestion: { text: s.pending.text ?? 'A question' }, attentionAsksOnlyQuestions: true } : {}),
    ...(s.turnOutcome ? { turnOutcome: s.turnOutcome } : {}),
    conversationName: s.title,
    updatedAt: s.updatedAt,
    statusStartedAt: s.statusStartedAt,
  });
  const listRow = (s) => ({ orcaSessionId: s.id, kind: 'chat', agent: s.agent, state: s.pending ? (s.pending.kind === 'question' ? 'waiting' : 'blocked') : s.turn ? 'working' : 'done', worktreeId: s.worktreeId, workspace: 'main', repo: path.basename(repoOfWorktree(s.worktreeId)?.path ?? projectRoot), hostId: 'local', paneKey: `structured-agent-session-${s.id}:${repoOfWorktree(s.worktreeId)?.instance ?? worktreeInstance}`, title: s.title, lastAssistantMessage: s.lastAssistant, updatedAt: s.updatedAt });

  // A bot's chat (e2e/fixtures/orca-bots-fake.mjs) runs in its home, a folder workspace (`folder:<id>`), and a group
  // member's session has Orca's own prefix.
  function makeSession(title, { agent = 'claude', permissionMode = 'full-access', model = 'claude-haiku-5-5', id = randomUUID(), workspace = worktreeId } = {}) {
    const s = { id, worktreeId: workspace, title, agent, epoch: randomUUID(), sequence: 0, fence: 2, items: new Map(), submissions: [], queued: [], turn: null, pending: null, subs: new Set(), options: { model, effort: 'medium', permissionMode, interactionMode: 'default' }, latestPrompt: '', lastAssistant: '', turnOutcome: null, updatedAt: Date.now(), statusStartedAt: Date.now(), closed: false, providerSession: randomUUID() };
    sessions.set(s.id, s);
    return s;
  }

  const statusChanged = (s) => {
    s.updatedAt = Date.now();
    for (const sub of statusSubs) sub.conn.reply({ id: sub.id, ok: true, result: { type: 'status', session: summary(s) }, streaming: true });
  };

  /** One item written (a new one, or a revision): sequenced, kept, pushed to every follower of the chat. */
  function write(s, item, extra = {}) {
    const had = s.items.get(item.itemId);
    const next = { ...item, revision: had ? had.revision + 1 : (item.revision ?? 0), sequence: had ? had.sequence : ++s.sequence, observedAt: Date.now() };
    if (!had) s.sequence = Math.max(s.sequence, next.sequence);
    s.items.set(next.itemId, next);
    const liveCursor = { epoch: s.epoch, sequence: s.sequence };
    for (const sub of s.subs) sub.conn.reply({ id: sub.id, ok: true, result: { type: 'batch', sessionId: s.id, batch: { cursor: liveCursor, items: [next], removedItemIds: extra.removed ?? [], submissions: s.submissions.filter((one) => Date.now() - one.submittedAt < 60_000) }, fence: s.fence, ...(extra.queued ? { queuedMessages: s.queued.map(queuedView) } : {}), latestTurn: s.turn ? { itemId: s.turn.itemId, observedAt: Date.now(), turn: s.turn.body } : null }, streaming: true });
    statusChanged(s);
    return next;
  }
  const queuedView = (q) => ({ messageId: q.messageId, position: q.position, body: q.body, state: 'waiting' });
  const pushQueue = (s) => {
    for (const sub of s.subs) sub.conn.reply({ id: sub.id, ok: true, result: { type: 'batch', sessionId: s.id, batch: { cursor: { epoch: s.epoch, sequence: s.sequence }, items: [], removedItemIds: [], submissions: [] }, fence: s.fence, queuedMessages: s.queued.map(queuedView) }, streaming: true });
  };

  const fresh = (tpl, body) => ({ ...structuredClone(tpl), itemId: `${tpl.itemId.split(':')[0]}:${randomUUID()}`, revision: 0, body: { ...structuredClone(tpl.body), ...body } });
  const providerId = (s) => s.providerSession;
  const page = (s, limit = 200) => {
    const items = [...s.items.values()].sort((a, b) => a.sequence - b.sequence).slice(-limit);
    const cursor = { epoch: s.epoch, sequence: s.sequence };
    return { sessionId: s.id, epoch: s.epoch, fence: s.fence, direction: 'tail', items, removedItemIds: [], submissions: s.submissions.slice(-10), window: { oldest: items[0] ? { epoch: s.epoch, sequence: items[0].sequence } : null, newest: items.at(-1) ? { epoch: s.epoch, sequence: items.at(-1).sequence } : null, nextCursor: cursor }, liveCursor: cursor, hasOlder: false, hasNewer: false, queuedMessages: s.queued.map(queuedView), latestTurn: s.turn ? { itemId: s.turn.itemId, observedAt: Date.now(), turn: s.turn.body } : null };
  };

  /** The user's message as Orca journals it: its item, its submission; then the run the script says. */
  async function userSays(s, text, typedBy, script, extra = {}, steer = false) {
    const messageId = `${Date.now()}-${randomUUID().replace(/-/g, '')}`;
    // `extra`: more of the message as Orca 1.4.274 journals it (blocks with an `image-ref`, `command`, `skills`, `sentAs`).
    const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text }], ...extra, ...(typedBy ? { typedBy } : {}) };
    if (s.turn && steer) {
      // Orca's steer (a send with no `delivery` while a run works), as the real Orca 1.4.284 does it: the run is stopped (its
      // turn `interrupted`, no status row), the message is journalled at once, in the stopped turn's scope, and a turn of its
      // own answers it.
      const submission = { clientMessageId: messageId, fence: s.fence, payloadFingerprint: fingerprint('agentSession.send', s.id, { body }), dispatchState: 'accepted', providerItemId: null, reason: null, submittedAt: Date.now(), resolvedAt: Date.now(), submittedSequence: s.sequence + 1, handoverRecorded: true, acceptedSequence: s.sequence + 1, origin: 'client', source: { kind: 'user' }, options: { model: s.options.model, fastMode: 'false' } };
      s.submissions.push(submission);
      s.latestPrompt = text;
      write(s, { ...structuredClone(T.user), itemId: `orca:${messageId}`, body, turnScope: { kind: 'turn', turnItemId: s.turn.itemId } });
      const pictures = body.blocks.filter((block) => block.type === 'image-ref' && typeof block.path === 'string').map((block) => block.path);
      s.steered = { text, script: pictures.length > 0 ? { ...(script ?? { kind: 'answer' }), pictures } : script, submission };
      s.cancel = 'steer';
      steers.push({ sessionId: s.id, text });
      return { submission };
    }
    if (s.turn) {
      // A run at work: the message waits its turn (Orca's `queue-if-active`).
      s.queued.push({ messageId, position: s.queued.length + 1, body, script });
      pushQueue(s);
      return { queued: { messageId, position: s.queued.length, state: 'waiting' } };
    }
    const submission = { clientMessageId: messageId, fence: s.fence, payloadFingerprint: fingerprint('agentSession.send', s.id, { body }), dispatchState: 'pending', providerItemId: null, reason: null, submittedAt: Date.now(), resolvedAt: null, submittedSequence: s.sequence + 1, handoverRecorded: true, acceptedSequence: null, origin: 'client', source: { kind: 'user' }, options: { model: s.options.model, fastMode: 'false' } };
    // Begun late (`turnsStartAfter`), as the real Orca can: it has taken the send (`accepted`) when the message is
    // journalled, and the turn comes seconds after.
    if (turnStartMs > 0) Object.assign(submission, { dispatchState: 'accepted', acceptedSequence: s.sequence + 1, resolvedAt: Date.now() });
    s.submissions.push(submission);
    s.latestPrompt = text;
    write(s, { ...structuredClone(T.user), itemId: `orca:${messageId}`, body, turnScope: { kind: 'thread' } });
    // The pictures it names (`image-ref` blocks), for the run's answer to say what it saw.
    const pictures = body.blocks.filter((block) => block.type === 'image-ref' && typeof block.path === 'string').map((block) => block.path);
    void runTurn(s, text, pictures.length > 0 ? { ...(script ?? { kind: 'answer' }), pictures } : script, submission);
    return { submission };
  }

  async function runTurn(s, text, script, submission) {
    // Orca may take seconds to begin a turn after the send is journalled (the real one does, with a chat just launched).
    await wait(delayMs + turnStartMs);
    const turnId = randomUUID();
    const turnItemId = `legacy:${s.agent}:${providerId(s)}:turn-lifecycle%3A${turnId}`;
    const turnBody = { kind: 'turn', turnId, state: 'running', userItemId: `${s.agent}:${providerId(s)}:${turnId}`, startedAt: Date.now(), requestedAt: Date.now() - delayMs };
    s.turn = { turnId, itemId: turnItemId, body: turnBody };
    s.turnOutcome = null;
    s.statusStartedAt = Date.now();
    if (submission) {
      submission.dispatchState = 'accepted';
      submission.acceptedSequence = s.sequence;
      submission.resolvedAt = Date.now();
    }
    write(s, { ...structuredClone(T.turnRunning), itemId: turnItemId, body: turnBody, turnScope: { kind: 'thread' } });
    const scope = { kind: 'turn', turnItemId };
    const end = (outcome = 'success', state = 'completed') => {
      const done = { ...turnBody, state, outcome, completedAt: Date.now(), durationMs: Date.now() - turnBody.startedAt, contextUsage: T.turnDone.body.contextUsage };
      s.turn = null;
      s.pending = null;
      s.turnOutcome = outcome;
      write(s, { ...structuredClone(T.turnDone), itemId: turnItemId, body: done, turnScope: { kind: 'thread' } });
      // A message that stopped the run (Orca's steer) is the next turn; the queue waits after it.
      if (s.steered) {
        const steered = s.steered;
        s.steered = null;
        void runTurn(s, steered.text, steered.script, steered.submission);
        return;
      }
      // The next message that waited.
      const queued = s.queued.shift();
      if (queued) {
        s.queued.forEach((q, i) => (q.position = i + 1));
        pushQueue(s);
        void userSays(s, queued.body.blocks.find((block) => block.type === 'text')?.text ?? '', queued.body.typedBy, queued.script, { blocks: queued.body.blocks });
      }
    };
    const say = (words) => {
      const item = write(s, { ...fresh(T.assistant, { blocks: [{ type: 'text', text: words }], state: 'completed' }), turnScope: scope });
      s.lastAssistant = words;
      return item;
    };
    const kind = script?.kind ?? 'answer';
    if (s.cancel) s.cancel = null;
    if (kind === 'answer') {
      await wait(delayMs);
      say(script?.text ?? nextAnswer ?? (script?.pictures ? sawPictures(text, script.pictures) : `You said: ${text}`));
      nextAnswer = null;
      await wait(delayMs);
      end();
    } else if (kind === 'story') {
      // A long answer, a piece at a time, that a Stop may interrupt (Orca's `agentSession.cancel`).
      const item = fresh(T.assistant, { blocks: [{ type: 'text', text: '' }], state: 'running' });
      let words = '';
      for (let i = 0; i < 40; i += 1) {
        if (s.cancel) break;
        words += `Piece ${i + 1} of the story. `;
        write(s, { ...item, body: { ...item.body, blocks: [{ type: 'text', text: words }] }, turnScope: scope });
        await wait(delayMs * 3);
      }
      if (s.cancel) {
        write(s, { ...item, body: { ...item.body, blocks: [{ type: 'text', text: words }], state: 'completed' }, turnScope: scope });
        if (s.cancel !== 'steer') write(s, { ...fresh(T.status, { text: 'Cancellation requested.' }), turnScope: scope });
        s.lastAssistant = words;
        end('cancellation', 'interrupted');
      } else {
        s.lastAssistant = words;
        end();
      }
    } else if (kind === 'approval' || kind === 'plan') {
      await wait(delayMs);
      const file = script.file ?? 'hello.txt';
      let item;
      if (kind === 'plan') {
        write(s, { ...fresh(T.planCall, { input: { plan: script.plan ?? '# Plan\n\n1. Add CONTRIBUTING.md.' }, state: 'running', output: undefined }), turnScope: scope });
        item = fresh(T.plan, { resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null } });
      } else {
        item = fresh(T.approval, { description: file, detail: JSON.stringify({ file_path: path.join(projectRoot, file), content: script.content ?? 'hi' }, null, 2), resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null } });
      }
      item.revision = 1;
      const written = write(s, { ...item, turnScope: scope });
      s.pending = { itemId: written.itemId, kind: 'approval', tool: kind === 'plan' ? 'ExitPlanMode' : 'Write', resolve: async (optionId, by) => {
        const resolved = write(s, { ...written, body: { ...written.body, resolution: { state: 'resolved', selectedOptionId: optionId, resolvedBy: by, resolvedAt: Date.now(), ...(by === 'trusted-local:runtime' ? { resolvedByDevice: { kind: 'current' } } : {}) } }, turnScope: scope });
        s.pending = null;
        statusChanged(s);
        await wait(delayMs);
        if (kind === 'plan') {
          if (optionId === 'deny') {
            say('Plan not approved; I keep planning.');
          } else {
            s.options.interactionMode = 'default';
            say('Plan approved. Building it now.');
          }
        } else if (optionId === 'deny') {
          write(s, { ...fresh(T.toolDenied, { input: { file_path: path.join(projectRoot, file), content: script.content ?? 'hi' }, state: 'failed', output: { head: 'User denied this action.', byteLength: 24, digest: '', truncated: false } }), turnScope: scope });
          say(`Understood, I will not write ${file}.`);
        } else {
          writeFileSync(path.join(projectRoot, file), script.content ?? 'hi');
          write(s, { ...fresh(T.tool, { input: { file_path: path.join(projectRoot, file), content: script.content ?? 'hi' }, state: 'completed', output: { head: `File created successfully at: ${path.join(projectRoot, file)}`, byteLength: 60, digest: '', truncated: false } }), turnScope: scope });
          say(`Wrote ${file}.`);
        }
        await wait(delayMs);
        end();
        return resolved;
      } };
      statusChanged(s);
    } else if (kind === 'cards') {
      // A bot leaves cards for its owner, as Orca 1.4.284 journals them: its command (`orca bot
      // create --offer …`, a Bash call), then a status item whose `presentation` names the card and whose field of the
      // same name carries it (`structured-agent-session-status-block`: `{ kind: 'status', text, presentation, <field> }`),
      // appended to the chat (`appendAgentStart`, a `creation-fact` with the client message id `<presentation>:<uuid>`). As
      // the real Orca 1.4.284 sent it: item id `orca:<presentation>%3A<uuid>` (the uuid
      // is the offer's id), revision 1, scoped to the thread, not the turn.
      await wait(delayMs);
      const payload = (head) => ({ head, byteLength: Buffer.byteLength(head), digest: '', truncated: false });
      for (const card of script.cards) {
        write(s, { ...fresh(T.tool, { name: 'Bash', input: { command: card.command ?? 'orca bot create --offer', description: 'Propose it to the owner' }, state: 'completed', exitCode: 0, durationMs: 400, output: payload(card.result ?? 'Your owner now sees a card.') }), turnScope: scope });
        const id = card.value.offerId ?? randomUUID();
        write(s, { itemId: `orca:${card.presentation}%3A${id}`, revision: 1, body: { kind: 'status', text: card.text, presentation: card.presentation, [card.field]: card.value }, turnScope: { kind: 'thread' } });
      }
      await wait(delayMs);
      say(script.text ?? 'I left a card for you.');
      await wait(delayMs);
      end();
    } else if (kind === 'fail') {
      // The provider gave up (Orca's turn ends `failed` with its outcome): the turn fails in Mozel with those words.
      await wait(delayMs);
      end(script.outcome ?? 'providerError', 'failed');
    } else if (kind === 'gaps') {
      // What Orca's own chat shows that its recording of 1.4.271 never held, in 1.4.274's shapes
      // (`agent-session-journal-schemas.js`): the provider's retries, a to-do list, an edit and its diff item, a command
      // with its exit code and time, a picture a call viewed, and an answer with a picture of its own.
      await wait(delayMs);
      for (let n = 1; n <= 3; n += 1) write(s, { ...fresh(T.status, { text: `Claude hit a temporary problem and is retrying (${n} of 10).`, failure: { kind: 'providerRetrying' } }), turnScope: scope });
      const payload = (head) => ({ head, byteLength: Buffer.byteLength(head), digest: '', truncated: false });
      write(s, { ...fresh(T.tool, { name: 'TodoWrite', input: { todos: [{ content: 'Read the file', status: 'completed', activeForm: 'Reading the file' }, { content: 'Fix the word', status: 'in_progress', activeForm: 'Fixing the word' }] }, state: 'completed', output: payload('Todos have been modified successfully.') }), turnScope: scope });
      const file = path.join(projectRoot, 'gaps.txt');
      write(s, { ...fresh(T.tool, { name: 'Edit', input: { file_path: file, old_string: 'old', new_string: 'new' }, state: 'completed', output: payload(`The file ${file} has been updated.`) }), turnScope: scope });
      write(s, { itemId: `orca:diff-${randomUUID()}`, revision: 0, body: { kind: 'diff', path: file, patch: payload('--- a/gaps.txt\n+++ b/gaps.txt\n@@ -1,2 +1,2 @@\n-old\n+new\n keep\n') }, turnScope: scope });
      write(s, { ...fresh(T.tool, { name: 'Bash', input: { command: 'exit 3', description: 'Fail on purpose' }, state: 'failed', exitCode: 3, durationMs: 1200, output: payload('') }), turnScope: scope });
      if (script.picture) write(s, { ...fresh(T.tool, { name: 'Read', input: { file_path: script.picture }, state: 'completed', outputImagePaths: [script.picture], output: payload('[image]') }), turnScope: scope });
      const item = write(s, { ...fresh(T.assistant, { blocks: [{ type: 'text', text: 'Fixed the word.' }, ...(script.picture ? [{ type: 'image-ref', path: script.picture, alt: 'The result' }] : [])], state: 'completed' }), turnScope: scope });
      s.lastAssistant = 'Fixed the word.';
      void item;
      await wait(delayMs);
      end();
    } else if (kind === 'question') {
      await wait(delayMs);
      const item = fresh(T.question, { resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null } });
      item.revision = 1;
      const written = write(s, { ...item, turnScope: scope });
      s.pending = { itemId: written.itemId, kind: 'question', text: written.body.question, resolve: async (answers, by) => {
        const resolved = write(s, { ...written, body: { ...written.body, resolution: { state: 'resolved', selectedOptionId: `question-group:${JSON.stringify(answers)}`, answers, resolvedBy: by, resolvedAt: Date.now() } }, turnScope: scope });
        s.pending = null;
        await wait(delayMs);
        const chosen = answers[0]?.optionIds[0] ?? '';
        const label = written.body.questions[0].options.find((o) => o.id === chosen)?.label ?? answers[0]?.other ?? '?';
        say(`You chose ${label}.`);
        await wait(delayMs);
        end();
        return resolved;
      } };
      statusChanged(s);
    }
  }

  // The chats that stand when a test begins: the recorded one (its whole history), and an empty second one.
  const a = makeSession('spike chat', { permissionMode: 'ask' });
  for (const item of TEMPLATES) a.items.set(item.itemId, { ...structuredClone(item), observedAt: Date.now() });
  a.sequence = Math.max(...TEMPLATES.map((item) => item.sequence)) + 1;
  a.latestPrompt = 'Reply with the single word orange, in English.';
  a.lastAssistant = 'orange';
  const b = makeSession('second chat', { permissionMode: 'ask' });

  // ----- the RPC ------------------------------------------------------------------------------------

  const refusal = (code, reason) => ({ ok: false, refusal: { code, message: `Operation was refused: ${code}.`, details: { reason } } });
  function checkEnvelope(method, params) {
    const env = params?.envelope;
    if (!env || typeof env !== 'object') return { error: { code: 'bad_request', message: 'Missing envelope' } };
    if (!OPERATION_ID.test(String(env.clientOperationId))) return { result: refusal('agent_session_operation_invalid', 'operationIdInvalid') };
    const s = sessions.get(env.sessionId);
    if (!s) return { error: { code: 'invalid_argument', message: 'Unknown session' } };
    const { envelope: _e, ...fields } = params;
    const expected = fingerprint(FINGERPRINT_METHOD[method] ?? method, env.sessionId, fields);
    if (expected !== env.payloadFingerprint) return { result: refusal('agent_session_operation_conflict', 'fingerprintMismatch') };
    if (env.expectedRuntimeFence !== null && env.expectedRuntimeFence !== s.fence) return { result: refusal('agent_session_operation_conflict', 'fenceMismatch') };
    return { session: s };
  }
  const mutated = (s, value) => ({ ok: true, replayed: false, fence: s.fence, cursor: { epoch: s.epoch, sequence: s.sequence }, value });

  // Orca's usage: its accounts' rate limits and its usage analytics, in the shapes of Orca 1.4.274's bundled code
  // (tests/fixtures/orca/usage.json), the times filled in now. Analytics are on for the providers `options.analytics` names.
  const usageFixture = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', '..', 'tests', 'fixtures', 'orca', 'usage.json'), 'utf8'));
  const dayOf = (ms) => { const at = new Date(ms); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`; };
  const filled = (value) => JSON.parse(JSON.stringify(value), (_key, v) => (v === 'NOW' ? Date.now() : v === 'IN_2H' ? Date.now() + 2 * 3_600_000 : v === 'IN_3D' ? Date.now() + 72 * 3_600_000 : v === 'TODAY' ? dayOf(Date.now()) : v === 'YESTERDAY' ? dayOf(Date.now() - 86_400_000) : v));
  let rateLimits = filled(usageFixture.accountsList.rateLimits);
  const analytics = new Set(options.analytics ?? []);
  const USAGE_DATA = { claudeUsage: ['claudeDaily', 'claudeModels'], codexUsage: ['codexDaily', 'codexModels'] };
  const unary = {
    'accounts.list': (params) => {
      if (params?.refreshUsage !== false) throw new Error('the stand-in is asked only with refreshUsage: false');
      return { ...filled(usageFixture.accountsList), rateLimits };
    },
    'usage.call': (params) => {
      const [prefix, verb] = String(params?.method ?? '').split(':');
      const on = analytics.has(prefix);
      if (verb === 'getScanState') return { ...usageFixture.scanState, enabled: on };
      const data = USAGE_DATA[prefix];
      if (!on || !data) return verb === 'getDaily' || verb === 'getBreakdown' ? [] : { error: { code: 'invalid_argument', message: 'Unknown usage method' } };
      if (params.params?.scope !== 'all') throw new Error('the stand-in is asked only with scope: all');
      if (verb === 'getDaily') return filled(usageFixture[data[0]]);
      if (verb === 'getBreakdown') return params.params.kind === 'model' ? filled(usageFixture[data[1]]) : [];
      return { error: { code: 'invalid_argument', message: 'Unknown usage method' } };
    },
    'status.get': (params) => (params?.probe ? { runtimeId } : { runtimeId, runtimeProtocolVersion: protocolVersion, minCompatibleRuntimeClientVersion: 2, capabilities: ['agent-session.structured.v1', 'agent-session.turn-item.v1', 'pairing.device-key.v1', 'pairing.ticket-exchange.v1', 'pairing.e2ee-v2-token-capabilities.v1'], appVersion: '1.4.271', machineName: 'fake-mac', hostPlatform: 'darwin', deviceScope: 'runtime' }),
    'host.declareAccount': () => ({ ok: true }),
    'repo.list': () => ({ repos: repos.map((one) => ({ id: one.id, path: one.path, displayName: one.displayName, badgeColor: '#737373', addedAt: one.addedAt, kind: one.kind })) }),
    'worktree.list': () => ({ worktrees: repos.map((one) => ({ id: one.worktreeId, identity: { key: `wt2:local:${one.instance}`, executionHostId: 'local', instanceId: one.instance }, instanceId: one.instance, repoId: one.id, hostId: 'local', path: one.path, head: 'f2294b5c74cda4eab4d3797d02d81ad4707b6607', branch: 'refs/heads/main', isBare: false, isMainWorktree: true, displayName: 'main' })) }),
    // Orca's `repo.add` (its `repo.ts`: `{ path, kind: 'git' | 'folder', displayName }`, a `workspace` method a paired device
    // may call): a folder that exists, a git repository unless `kind: 'folder'`; the project's record comes back, and a
    // folder Orca has already comes back as it is (New Project from Mozel; the quick chats' folder).
    'repo.add': (params) => {
      const where = String(params?.path ?? '');
      if (!where || !path.isAbsolute(where) || !existsSync(where)) return { error: { code: 'invalid_argument', message: 'Path does not exist' } };
      if (params.kind !== 'folder' && !existsSync(path.join(where, '.git'))) return { error: { code: 'invalid_argument', message: 'Not a git repository' } };
      let one = repos.find((repo) => repo.path === where);
      if (!one) {
        const id = randomUUID();
        one = { id, path: where, displayName: params.displayName || path.basename(where), kind: params.kind ?? 'git', worktreeId: `${id}::${where}`, instance: randomUUID(), addedAt: Date.now() };
        repos.push(one);
      }
      return { repo: { id: one.id, path: one.path, displayName: one.displayName, badgeColor: '#737373', addedAt: one.addedAt, kind: one.kind } };
    },
    // Orca 1.4.284's git for a paired device (its `git-params` and `git` chunks, read only): `worktree` is a selector
    // (`path:<folder>` of a worktree Orca lists), `git.bulkStage` stages the files named, `git.commit` commits what is
    // staged with the message (`{ success: true }`, or `{ success: false, error }` as its provider answers), `git.push`
    // pushes with `--set-upstream origin HEAD`. Here they run git in the folder, with a test identity.
    'git.bulkStage': (params) => {
      const where = gitTarget(params);
      if (where.error) return where;
      const files = Array.isArray(params.filePaths) ? params.filePaths.filter((one) => typeof one === 'string' && one !== '') : [];
      if (files.length === 0) return { error: { code: 'invalid_argument', message: 'Missing file path' } };
      runGit(where.path, ['add', '--all', '--', ...files]);
      return { ok: true };
    },
    'git.commit': (params) => {
      const where = gitTarget(params);
      if (where.error) return where;
      if (typeof params.message !== 'string' || params.message.trim() === '') return { error: { code: 'invalid_argument', message: 'Missing commit message' } };
      try {
        runGit(where.path, ['-c', 'user.name=Orca Test', '-c', 'user.email=orca@example.invalid', 'commit', '-m', params.message]);
        return { success: true };
      } catch (error) {
        return { success: false, error: String(error.stderr ?? error.message ?? error).trim() };
      }
    },
    'git.push': (params) => {
      const where = gitTarget(params);
      if (where.error) return where;
      try {
        runGit(where.path, ['push', '--set-upstream', 'origin', 'HEAD']);
        return { ok: true };
      } catch (error) {
        return { error: { code: 'internal_error', message: `push failed: ${String(error.stderr ?? error.message ?? error).trim()}` } };
      }
    },
    'agent.list': () => ({ agents: [...sessions.values()].filter((s) => !s.closed).map(listRow), truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }),
    'agentSession.history': (params) => {
      const s = sessions.get(params?.sessionId);
      if (!s) return { error: { code: 'invalid_argument', message: 'Unknown session' } };
      return { ok: true, page: page(s, params.limit ?? 40), providerSession: { key: 'session_id', id: providerId(s) } };
    },
    'agentSession.options': (params) => {
      const s = sessions.get(params?.sessionId);
      if (!s) return { error: { code: 'invalid_argument', message: 'Unknown session' } };
      return { models: [{ id: 'claude-opus-5-5', resolvedModel: 'claude-opus-5-5', label: 'Opus 5.5', description: 'Opus 5.5 · Best for everyday, complex tasks', isDefault: true, efforts: [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }], defaultEffort: 'high' }, { id: 'claude-haiku-5-5', resolvedModel: 'claude-haiku-5-5', label: 'Haiku 5.5', description: 'Haiku 5.5 · Fastest', isDefault: false, efforts: [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }], defaultEffort: 'medium' }], current: { model: s.options.model, effort: s.options.effort, fastMode: false, interactionMode: s.options.interactionMode, permissionMode: s.options.permissionMode }, conversationCommands: ['clear', 'compact'], acceptsImages: s.acceptsImages !== false, forkSupport: 'supported', sessionNeverStarted: s.items.size === 0 };
    },
    'agentSession.rename': (params) => {
      const s = sessions.get(params?.sessionId);
      if (!s) return { error: { code: 'invalid_argument', message: 'Unknown session' } };
      s.title = params.name;
      statusChanged(s);
      return { name: params.name, applied: true };
    },
    'agentSession.close': (params) => {
      const s = sessions.get(params?.sessionId);
      if (!s) return { error: { code: 'invalid_argument', message: 'Unknown session' } };
      s.closed = true;
      for (const sub of s.subs) sub.conn.reply({ id: sub.id, ok: true, result: { type: 'end' }, streaming: true });
      s.subs.clear();
      return { ok: true };
    },
    'agentSession.delete': (params) => {
      const s = sessions.get(params?.sessionId);
      if (!s) return { error: { code: 'invalid_argument', message: 'Unknown session' } };
      for (const sub of s.subs) sub.conn.reply({ id: sub.id, ok: true, result: { type: 'end' }, streaming: true });
      sessions.delete(s.id);
      return { ok: true };
    },
    'agentSession.unsubscribe': () => ({ ok: true }),
    // The agent's own commands and skills (`agentSession.commands`), in the entry shape Orca's composer reads
    // (`{ name, description?, argumentHint?, kind?, path? }`; a skill carries its file).
    'agentSession.commands': (params) => {
      if (!sessions.has(params?.sessionId)) return { error: { code: 'invalid_argument', message: 'Unknown session' } };
      return { commands: [{ name: 'review', description: 'Review the changes', argumentHint: '[focus]' }, { name: 'deploy', description: 'Ship the site', kind: 'skill', path: path.join(projectRoot, '.claude', 'skills', 'deploy', 'SKILL.md') }] };
    },
    // Orca's uploads from a paired device (its `structured-agent-session-attachments` methods and the store behind them):
    // a chat of this host, a name and the size first; the bytes in order from offset 0, never past the size; the commit
    // only when every byte came, answered with the stored file's path; an abort forgets the part.
    'agentSessionAttachment.uploadStart': (params) => {
      const keys = Object.keys(params ?? {}).sort().join(',');
      if (keys !== 'byteLength,name,sessionId') return { error: { code: 'invalid_argument', message: `Unexpected fields ${keys}` } };
      if (!sessions.has(params.sessionId)) return { error: { code: 'internal_error', message: 'This chat is not on this host' } };
      if (!Number.isInteger(params.byteLength) || params.byteLength < 0 || params.byteLength > 50 * 1024 * 1024) return { error: { code: 'invalid_argument', message: 'Attachment is too large' } };
      const uploadId = randomUUID();
      uploads.set(uploadId, { sessionId: params.sessionId, name: String(params.name).replace(/[\\/]/g, '_'), expected: params.byteLength, parts: [], received: 0 });
      return { uploadId };
    },
    'agentSessionAttachment.uploadAppend': (params) => {
      const one = uploads.get(params?.uploadId);
      if (!one) return { error: { code: 'internal_error', message: 'Attachment upload was not found' } };
      if (Object.keys(params).sort().join(',') !== 'contentBase64,offset,uploadId') return { error: { code: 'invalid_argument', message: 'Unexpected fields' } };
      if (String(params.contentBase64).length > 512 * 1024) return { error: { code: 'invalid_argument', message: 'Attachment chunk is too large' } };
      if (params.offset !== one.received) return { error: { code: 'internal_error', message: 'Attachment chunk offset is out of order' } };
      const bytes = Buffer.from(params.contentBase64, 'base64');
      if (one.received + bytes.length > one.expected) return { error: { code: 'internal_error', message: 'Attachment upload exceeded its declared size' } };
      one.parts.push(bytes);
      one.received += bytes.length;
      return { receivedBytes: one.received };
    },
    'agentSessionAttachment.uploadCommit': (params) => {
      const one = uploads.get(params?.uploadId);
      if (!one) return { error: { code: 'internal_error', message: 'Attachment upload was not found' } };
      uploads.delete(params.uploadId);
      if (one.received !== one.expected) return { error: { code: 'internal_error', message: 'Attachment upload is incomplete' } };
      const dir = path.join(storeDir, params.uploadId);
      mkdirSync(dir, { recursive: true });
      const where = path.join(dir, one.name);
      writeFileSync(where, Buffer.concat(one.parts));
      stored.set(where, { sessionId: one.sessionId, name: one.name, byteLength: one.received });
      return { path: where, name: one.name, byteLength: one.received };
    },
    'agentSessionAttachment.uploadAbort': (params) => {
      uploads.delete(params?.uploadId);
      return { aborted: true };
    },
    'runtime.clientEvents.unsubscribe': () => ({ ok: true }),
    'agent.launch': async (params) => {
      // A slow launch (`launchesTake`): Orca makes the chat that long after it was asked.
      if (launchMs > 0) await wait(launchMs);
      if (launchFails) return { error: { code: 'invalid_argument', message: launchFails } };
      const into = repos.find((one) => params?.target?.worktree === `path:${one.path}`);
      if (!into) return { error: { code: 'invalid_argument', message: `Unknown worktree ${params?.target?.worktree}` } };
      const s = makeSession('New chat', { agent: params.agent ?? 'claude', permissionMode: params.sessionOptions?.permissionMode ?? 'full-access', model: params.sessionOptions?.model ?? 'claude-opus-5-5', workspace: into.worktreeId });
      if (params.prompt?.text) void userSays(s, params.prompt.text, { by: 'device', deviceId: 'd' }, { kind: 'answer' });
      for (const sub of statusSubs) sub.conn.reply({ id: sub.id, ok: true, result: { type: 'status', session: summary(s) }, streaming: true });
      return { outcome: { kind: 'structured', sessionId: s.id, handle: `structured-agent-session-${s.id}`, tabId: `structured-agent-session-${s.id}` }, worktreeId: into.worktreeId, receipt: { mode: 'structured', preferred: 'structured', reason: 'requested', detail: 'Started a structured chat session, as requested.' } };
    },
    'agentSession.create': (params) => {
      // Orca 1.4.274's create with `resumeFrom` (its bundled CreateIntentParams and structuredAgentSessionCreateFingerprint,
      // read only): a session id the client chose, `expectedRuntimeFence: null`, the fingerprint over worktree, agent and
      // resumeFrom; Orca finds the provider conversation by its id itself (here: the test's `providerSessions`, `{ agent,
      // providerSessionId, title, said: [{ role, text }] }`) and the chat goes on in it, with its history.
      const env = params?.envelope;
      if (!env || env.expectedRuntimeFence !== null || !OPERATION_ID.test(String(env.clientOperationId))) return refusal('agent_session_operation_invalid', 'envelopeInvalid');
      if (!/^[A-Za-z0-9_-]{8,128}$/.test(String(env.sessionId)) || sessions.has(env.sessionId)) return refusal('agent_session_operation_conflict', 'sessionExists');
      const { envelope: _e, ...fields } = params;
      if (fingerprint('agentSession.create', env.sessionId, fields) !== env.payloadFingerprint) return refusal('agent_session_operation_conflict', 'fingerprintMismatch');
      if (fields.worktree !== `path:${projectRoot}`) return { error: { code: 'invalid_argument', message: 'selector_not_found' } };
      // A fork (Orca 1.4.284's `forkFrom: { sessionId, throughItemId }`, its `prepareStructuredAgentSessionFork`): the source
      // at rest, the item one of its answers; the new chat holds what was said up to that answer, the source stays.
      if (params.forkFrom) {
        if (params.resumeFrom) return refusal('agent_session_operation_invalid', 'requestMalformed');
        const source = sessions.get(params.forkFrom.sessionId);
        if (!source) return refusal('agent_session_identity_required', 'recordMissing');
        if (source.turn) return refusal('agent_session_operation_invalid', 'turnActive');
        const through = source.items.get(params.forkFrom.throughItemId);
        if (!through || through.body.kind !== 'message' || through.body.role !== 'assistant') return refusal('agent_session_operation_invalid', 'savedConversationMissing');
        const s = makeSession(source.title, { agent: params.agent, id: env.sessionId, model: source.options.model, permissionMode: source.options.permissionMode });
        for (const item of [...source.items.values()].filter((one) => one.sequence <= through.sequence).sort((x, y) => x.sequence - y.sequence)) s.items.set(item.itemId, structuredClone(item));
        s.sequence = through.sequence;
        forks.push({ from: source.id, to: s.id, throughItemId: through.itemId });
        for (const sub of statusSubs) sub.conn.reply({ id: sub.id, ok: true, result: { type: 'status', session: summary(s) }, streaming: true });
        return { ok: true, value: { sessionId: s.id, tabId: `structured-agent-session-${s.id}` } };
      }
      const found = (options.providerSessions ?? []).find((one) => one.agent === params.agent && one.providerSessionId === params.resumeFrom?.providerSessionId);
      if (!found) return refusal('agent_session_operation_invalid', 'transcriptUnreadable');
      const s = makeSession(found.title ?? 'Resumed chat', { agent: params.agent, id: env.sessionId });
      for (const said of found.said ?? []) write(s, { ...fresh(said.role === 'user' ? T.user : T.assistant, { blocks: [{ type: 'text', text: said.text }], state: 'completed' }) });
      for (const sub of statusSubs) sub.conn.reply({ id: sub.id, ok: true, result: { type: 'status', session: summary(s) }, streaming: true });
      return { ok: true, value: { sessionId: s.id, tabId: `structured-agent-session-${s.id}` } };
    },
    'agentSession.send': (params, conn) => {
      const checked = checkEnvelope('agentSession.send', params);
      if (!checked.session) return checked;
      const s = checked.session;
      const text = params.body?.blocks?.map((block) => (block.type === 'text' ? block.text : '')).join('') ?? '';
      // A picture the message names must be a committed file of the store (Orca refuses one that is not: `attachmentExpired`).
      const named = (params.body?.blocks ?? []).filter((block) => block.type === 'image-ref');
      if (named.some((block) => !stored.has(block.path ?? ''))) return refusal('agent_session_operation_invalid', 'attachmentExpired');
      const typedBy = { by: 'device', deviceId: conn.deviceId };
      const script = nextScript ?? { kind: 'answer' };
      nextScript = null;
      // A send Orca answers late (`holdSends`): nothing is journalled and nothing answered until the test lets it go; a
      // refusal (`refuseNextSend`) comes after that wait too, as Orca's envelope refusals do.
      const hold = sendHold;
      const refused = sendRefusal;
      sendRefusal = null;
      return (hold ? hold.promise : Promise.resolve()).then(() => {
        if (refused) return refusal(refused.code, refused.reason);
        return userSays(s, text, typedBy, script, { ...(named.length > 0 ? { blocks: params.body.blocks } : {}), ...(Array.isArray(params.body?.skills) ? { skills: params.body.skills } : {}) }, params.delivery === undefined).then((value) => mutated(s, { clientMessageId: value.submission?.clientMessageId ?? value.queued?.messageId, ...value }));
      });
    },
    'agentSession.cancel': (params) => {
      const checked = checkEnvelope('agentSession.cancel', params);
      if (!checked.session) return checked;
      const s = checked.session;
      const cancelled = s.turn !== null;
      if (cancelled) s.cancel = true;
      s.fence += 1;
      return mutated(s, { cancelled });
    },
    'agentSession.setOption': (params) => {
      const checked = checkEnvelope('agentSession.setOption', params);
      if (!checked.session) return checked;
      const s = checked.session;
      s.options[params.key] = params.value;
      s.fence += 1;
      statusChanged(s);
      return mutated(s, { envelope: params.envelope, key: params.key, value: params.value, options: { ...s.options } });
    },
    // Orca's queue verbs (its `structured-agent-session-queued-edit-params` and the host's queued methods): a change names
    // the body it changes by its fingerprint and replaces the words, keeping the pictures; a delete takes it out; Send
    // starts it at rest and, while a run works, sends it as soon as it can (here: it stays first in the queue).
    'agentSession.queuedMessageUpdate': (params) => {
      const checked = checkEnvelope('agentSession.queuedMessageUpdate', params);
      if (!checked.session) return checked;
      const s = checked.session;
      const q = s.queued.find((one) => one.messageId === params.messageId);
      if (!q) return mutated(s, { status: 'gone', messageId: params.messageId, disposition: 'missing' });
      if (bodyFingerprint(s.id, q.body) !== params.expectedBodyFingerprint) return mutated(s, { status: 'changed', messageId: params.messageId });
      const pictures = q.body.blocks.filter((block) => block.type !== 'text');
      q.body = { ...q.body, blocks: [...(params.text.trim() ? [{ type: 'text', text: params.text.trimEnd() }] : []), ...pictures] };
      s.fence += 1;
      pushQueue(s);
      return mutated(s, queuedView(q));
    },
    'agentSession.queuedMessageDelete': (params) => {
      const checked = checkEnvelope('agentSession.queuedMessageDelete', params);
      if (!checked.session) return checked;
      const s = checked.session;
      const had = s.queued.length;
      s.queued = s.queued.filter((one) => one.messageId !== params.messageId);
      s.queued.forEach((one, i) => (one.position = i + 1));
      s.fence += 1;
      pushQueue(s);
      return mutated(s, { deleted: s.queued.length < had, messageId: params.messageId });
    },
    'agentSession.queuedMessageSend': async (params) => {
      const checked = checkEnvelope('agentSession.queuedMessageSend', params);
      if (!checked.session) return checked;
      const s = checked.session;
      const q = s.queued.find((one) => one.messageId === params.messageId);
      if (!q) return refusal('agent_session_operation_invalid', 'promptGone');
      // While a run works Orca hands it to the agent at once where its agent is live (the host's `xh`), as its steer:
      // modelled as the send with no `delivery` (the real Orca's path for a queued card was not seen).
      const working = s.turn !== null;
      s.queued = s.queued.filter((one) => one !== q);
      s.queued.forEach((one, i) => (one.position = i + 1));
      pushQueue(s);
      const value = await userSays(s, q.body.blocks.find((block) => block.type === 'text')?.text ?? '', q.body.typedBy, q.script, { blocks: q.body.blocks }, working);
      return mutated(s, { clientMessageId: value.submission?.clientMessageId, ...value });
    },
    // Orca's `/clear` and `/compact` (`agentSession.conversationCommand`, its params' `B`): only `compact` takes what to
    // keep; at work it waits for the run when asked to (`queue-if-active`), else Orca refuses it. Done, the chat says so in a
    // status row (the stand-in's words: what the real Orca writes there was not seen).
    'agentSession.conversationCommand': async (params) => {
      const checked = checkEnvelope('agentSession.conversationCommand', params);
      if (!checked.session) return checked;
      const s = checked.session;
      if (!['clear', 'compact'].includes(params.command)) return { error: { code: 'invalid_argument', message: 'Invalid command' } };
      if (params.instructions !== undefined && params.command !== 'compact') return { error: { code: 'invalid_argument', message: 'Only /compact takes instructions' } };
      if (s.turn && params.delivery !== 'queue-if-active') return refusal('agent_session_operation_invalid', 'turnActive');
      while (s.turn) await wait(20);
      conversationCommands.push({ sessionId: s.id, command: params.command, instructions: params.instructions ?? null });
      s.fence += 1;
      // As the real Orca 1.4.284 journals a `/compact`: the user's `/compact` with its `command`, a turn of the command's own
      // (`orca:command-turn%3A<message id>`, no answer in it), and its status row ("Context compacted"); `/clear` the same
      // way, with the status's `contextClear` (its words the stand-in's: not seen).
      const messageId = opId();
      const turnItemId = `orca:command-turn%3A${messageId}`;
      write(s, { ...structuredClone(T.user), itemId: `orca:${messageId}`, body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `/${params.command}${params.instructions ? ` ${params.instructions}` : ''}` }], command: { name: params.command, ...(params.instructions ? { instructions: params.instructions } : {}) }, typedBy: { by: 'device', deviceId: 'd' } }, turnScope: { kind: 'thread' } });
      const turnBody = { kind: 'turn', turnId: `${params.command}:${messageId}`, state: 'completed', startedAt: Date.now(), requestedAt: Date.now(), completedAt: Date.now(), durationMs: 0, outcome: 'success' };
      write(s, { ...structuredClone(T.turnDone), itemId: turnItemId, body: turnBody, turnScope: { kind: 'thread' } });
      write(s, { ...fresh(T.status, { text: params.command === 'clear' ? 'Context cleared' : 'Context compacted', ...(params.command === 'clear' ? { contextClear: { operationId: params.envelope.clientOperationId, afterFence: s.fence, clearedAt: Date.now() } } : {}) }), turnScope: { kind: 'turn', turnItemId } });
      return mutated(s, { command: params.command, state: 'completed' });
    },
    'agentSession.respondToApproval': async (params) => {
      const checked = checkEnvelope('agentSession.respondToApproval', params);
      if (!checked.session) return checked;
      const s = checked.session;
      const pending = s.pending;
      if (!pending || pending.kind !== 'approval' || pending.itemId !== params.itemId) return refusal('agent_session_prompt_closed', 'notPending');
      if (s.items.get(params.itemId).revision !== params.expectedRevision) return refusal('agent_session_operation_conflict', 'revisionMismatch');
      const resolved = await pending.resolve(params.optionId, 'trusted-local:runtime');
      return mutated(s, { itemId: params.itemId, revision: resolved.revision, resolution: resolved.body.resolution });
    },
    'agentSession.respondToQuestion': async (params) => {
      const checked = checkEnvelope('agentSession.respondToQuestion', params);
      if (!checked.session) return checked;
      const s = checked.session;
      const pending = s.pending;
      if (!pending || pending.kind !== 'question' || pending.itemId !== params.itemId) return refusal('agent_session_prompt_closed', 'notPending');
      if (s.items.get(params.itemId).revision !== params.expectedRevision) return refusal('agent_session_operation_conflict', 'revisionMismatch');
      const resolved = await pending.resolve(params.answers, 'trusted-local:runtime');
      return mutated(s, { itemId: params.itemId, revision: resolved.revision, resolution: resolved.body.resolution });
    },
  };
  let nextScript = null;
  let turnStartMs = 0;
  let sendHold = null;
  let sendRefusal = null;

  const streaming = {
    'agentSession.subscribeStatus': (conn, id) => {
      statusSubs.add({ conn, id });
      conn.reply({ id, ok: true, result: { type: 'snapshot', sessions: [...sessions.values()].filter((s) => !s.closed).map(summary), conversationNames: [...sessions.values()].map((s) => ({ sessionId: s.id, conversationName: s.title })) }, streaming: true });
    },
    'runtime.clientEvents.subscribe': (conn, id) => {
      eventSubs.add({ conn, id });
      conn.reply({ id, ok: true, result: { type: 'ready', subscriptionId: id, snapshot: { sshStates: [], nativeChatQueueFollowUps: [], nativeChatCiResultLines: [] } }, streaming: true });
    },
    'agentSession.subscribe': (conn, id, params) => {
      const s = sessions.get(params?.sessionId);
      if (!s) return conn.reply({ id, ok: false, error: { code: 'invalid_argument', message: 'Unknown session' } });
      s.subs.add({ conn, id });
      conn.subs.add(s);
      // A cursor at the head: nothing to catch up; an older one: a batch with what came after it.
      const after = params.cursor && params.cursor.epoch === s.epoch ? [...s.items.values()].filter((item) => item.sequence > params.cursor.sequence) : null;
      if (after === null) conn.reply({ id, ok: true, result: { type: 'snapshot', sessionId: s.id, page: page(s), fence: s.fence, queuedMessages: s.queued.map(queuedView) }, streaming: true });
      else if (after.length > 0) conn.reply({ id, ok: true, result: { type: 'batch', sessionId: s.id, batch: { cursor: { epoch: s.epoch, sequence: s.sequence }, items: after, removedItemIds: [], submissions: [] }, fence: s.fence }, streaming: true });
    },
  };

  // Orca's bots: e2e/fixtures/orca-bots-fake.mjs, on the same chats and client events.
  const bots = startBots({ makeSession, sessions, userSays, pushEvent, statusChanged, wait, projectRoot, worktreeId, repoId, delayMs, repos, close: (sessionId) => unary['agentSession.close']({ sessionId }), mcpServersOn: options.mcpServersOn === true });
  Object.assign(unary, bots.unary);

  // ----- the socket -------------------------------------------------------------------------------

  const server = http.createServer((req, res) => {
    res.writeHead(404);
    res.end();
  });
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const conn = { socket, channel: null, deviceId: null, token: null, subs: new Set(), reply: (frame) => conn.sendText(JSON.stringify({ ...frame, _meta: { runtimeId } })), sendText: (plain) => {
      if (!conn.channel || socket.destroyed) return;
      socket.write(wsFrame(conn.channel.sealText(plain), 1));
    }, closeWith: (code, reason) => {
      socket.write(wsFrame(Buffer.concat([Buffer.from([code >> 8, code & 255]), Buffer.from(reason)]), 8));
      socket.end();
    } };
    connections.add(conn);
    let buffer = Buffer.alloc(0);
    const gone = () => {
      connections.delete(conn);
      for (const s of conn.subs) for (const sub of [...s.subs]) if (sub.conn === conn) s.subs.delete(sub);
      for (const sub of [...statusSubs]) if (sub.conn === conn) statusSubs.delete(sub);
      for (const sub of [...eventSubs]) if (sub.conn === conn) eventSubs.delete(sub);
    };
    socket.on('close', gone);
    socket.on('error', gone);
    const handshakeTimer = setTimeout(() => conn.closeWith(4002, 'E2EE handshake timeout'), 10_000);
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data]);
      for (;;) {
        const read = readWsFrame(buffer);
        if (!read) break;
        buffer = buffer.subarray(read.used);
        if (read.opcode === 8) return socket.end();
        if (read.opcode === 9) socket.write(wsFrame(read.payload, 10));
        if (read.opcode !== 1) continue;
        const text = read.payload.toString('utf8');
        if (!conn.channel) {
          const accepted = hostAccept(text, hostKeys);
          if (!accepted) return conn.closeWith(4001, 'Invalid hello');
          conn.channel = accepted.channel;
          socket.write(wsFrame(accepted.readyText, 1));
          continue;
        }
        const plain = conn.channel.openText(text);
        if (plain === null) {
          conn.failures = (conn.failures ?? 0) + 1;
          if (conn.failures >= 5) return conn.closeWith(4003, 'Too many decrypt failures');
          continue;
        }
        let frame;
        try {
          frame = JSON.parse(plain);
        } catch {
          continue;
        }
        if (!conn.deviceId) {
          const device = devices.get(frame.deviceToken);
          const keys = Object.keys(frame).sort().join(',');
          if (frame.type !== 'e2ee_auth' || frame.v !== 2 || !['deviceToken,transcriptHashB64,type,v', 'clientCapabilities,deviceToken,transcriptHashB64,type,v'].includes(keys) || frame.transcriptHashB64 !== conn.channel.transcriptHashB64) {
            conn.sendText(JSON.stringify({ type: 'e2ee_error', error: { code: 'bad_auth' } }));
            return conn.closeWith(4001, 'Invalid e2ee_auth');
          }
          if (!device || device.revoked) {
            conn.sendText(JSON.stringify({ type: 'e2ee_error', error: { code: 'unauthorized' } }));
            return conn.closeWith(4001, 'Unauthorized');
          }
          conn.deviceId = device.deviceId;
          conn.token = frame.deviceToken;
          conn.capabilities = frame.clientCapabilities ?? [];
          device.lastSeenAt = Date.now();
          clearTimeout(handshakeTimer);
          conn.sendText(JSON.stringify({ type: 'e2ee_authenticated', v: 2, transcriptHashB64: conn.channel.transcriptHashB64 }));
          continue;
        }
        void request(conn, frame);
      }
    });
  });

  async function request(conn, frame) {
    commands.push({ method: frame.method, params: frame.params, deviceId: conn.deviceId });
    if (devices.get(conn.token)?.revoked) {
      conn.reply({ id: frame.id, ok: false, error: { code: 'unauthorized', message: 'Invalid device token' } });
      return conn.closeWith(4001, 'Unauthorized');
    }
    if (frame.method?.startsWith('agentSession.') && !conn.capabilities.includes('agent-session.structured.v1')) return conn.reply({ id: frame.id, ok: false, error: { code: 'structured_agent_session_unsupported', message: 'Client capability missing', data: { reason: 'clientCapabilityMissing' } } });
    // As the real Orca 1.4.274 (`supportsAgentLaunch`): a launch needs the client to say `agent.launch.v2`.
    if (frame.method === 'agent.launch' && !conn.capabilities.includes('agent.launch.v2')) return conn.reply({ id: frame.id, ok: false, error: { code: 'internal_error', message: 'agent_launch_unsupported' } });
    const stream = streaming[frame.method];
    if (stream) return stream(conn, frame.id, frame.params);
    const handler = unary[frame.method];
    if (!handler) return conn.reply({ id: frame.id, ok: false, error: { code: 'method_not_found', message: `Unknown method ${frame.method}` } });
    await wait(delayMs);
    try {
      const result = await handler(frame.params, conn);
      if (result && typeof result === 'object' && 'error' in result && !('ok' in result)) conn.reply({ id: frame.id, ok: false, error: result.error });
      else conn.reply({ id: frame.id, ok: true, result });
    } catch (error) {
      conn.reply({ id: frame.id, ok: false, error: { code: 'internal_error', message: error instanceof Error ? error.message : String(error) } });
    }
  }

  await new Promise((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const port = server.address().port;
  const endpoint = `ws://127.0.0.1:${port}`;
  const writeRuntime = () => writeFileSync(path.join(dataDir, 'orca-runtime.json'), JSON.stringify({ runtimeId, pid: process.pid, transports: [{ kind: 'websocket', endpoint }], authToken: null, startedAt: Date.now() }), { mode: 0o600 });
  writeRuntime();

  const publicKeyB64 = Buffer.from(hostKeys.publicKey).toString('base64');
  return {
    port,
    endpoint,
    projectRoot,
    repoId,
    worktreeId,
    sessionIds: { a: a.id, b: b.id },
    commands,
    /** Every repository Orca lists now (its first, then those added). */
    repos() {
      return repos.map(({ id, path: where, displayName, kind }) => ({ id, path: where, displayName, kind }));
    },
    /** Orca's rate limits from now on (`accounts.list`'s `rateLimits`); `null` names a provider's as gone. */
    setRateLimits(next) {
      rateLimits = { ...rateLimits, ...next };
    },
    /** An access link as Orca's "This computer" choice makes it (a fresh device each time; `reach: 'this-computer'`). */
    accessLink(reach = 'this-computer', address = '127.0.0.1') {
      const deviceToken = randomBytes(24).toString('hex');
      const deviceId = randomUUID();
      devices.set(deviceToken, { deviceId, revoked: false, reach, lastSeenAt: 0 });
      const offer = { v: 2, endpoint: `ws://${address}:${port}`, deviceToken, publicKeyB64, pairedDeviceId: deviceId, scope: 'runtime' };
      const code = Buffer.from(JSON.stringify(offer)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      return `orca://pair?code=${code}`;
    },
    devices: () => [...devices.values()].map((d) => ({ deviceId: d.deviceId, revoked: d.revoked, reach: d.reach, seen: d.lastSeenAt > 0 })),
    /** Orca's Runtime access grants: Revoke. Every socket of the device closes 4001 and its token is refused from then on. */
    revoke(deviceId) {
      for (const device of devices.values()) if (device.deviceId === deviceId) device.revoked = true;
      for (const conn of [...connections]) if (conn.deviceId === deviceId) conn.closeWith(4001, 'Unauthorized');
    },
    /** What the next run a message starts does: an answer with these words, an approval, a question, a plan, a long story. */
    nextRun(script) {
      nextScript = script;
    },
    /** Every turn begins this long after its message is journalled (its submission pending meanwhile). */
    turnsStartAfter(ms) {
      turnStartMs = ms;
    },
    nextAnswer(text) {
      nextAnswer = text;
    },
    /** Orca answers every send late from now on: nothing of it is journalled until the returned function lets them go. */
    holdSends() {
      let release = () => {};
      const promise = new Promise((resolve) => (release = resolve));
      sendHold = { promise };
      return () => {
        sendHold = null;
        release();
      };
    },
    /** The next send is refused in Orca's words (its envelope refusal), after any hold. */
    refuseNextSend(code = 'agent_session_operation_invalid', reason = 'providerUnavailable') {
      sendRefusal = { code, reason };
    },
    /** A message of Orca's own window with more than words (`extra`: its blocks, `command`, `skills`), and the run the script says. */
    async sentInOrca(sessionId, text, extra, script = { kind: 'answer' }) {
      return userSays(sessions.get(sessionId), text, { by: 'host' }, script, extra);
    },
    /** The files committed to Orca's attachment store by uploads (a paired device's pictures), in order. */
    stored: () => [...stored.entries()].map(([where, one]) => ({ path: where, ...one })),
    /** The uploads begun and neither committed nor aborted. */
    uploadsOpen: () => uploads.size,
    /** The skills each of the user's messages in a chat named (`skills`), as Orca journalled them. */
    userSkills(sessionId) {
      const s = sessions.get(sessionId);
      return [...s.items.values()].filter((item) => item.body.kind === 'message' && item.body.role === 'user').sort((x, y) => x.sequence - y.sequence).map((item) => item.body.skills ?? []);
    },
    /** The blocks of each of the user's messages in a chat, as Orca journalled them. */
    userBlocks(sessionId) {
      const s = sessions.get(sessionId);
      return [...s.items.values()].filter((item) => item.body.kind === 'message' && item.body.role === 'user').sort((x, y) => x.sequence - y.sequence).map((item) => item.body.blocks);
    },
    /** Orca's attachment store of the stand-in's data folder (`agent-session-attachments/<uuid>/`), where its long pastes go. */
    attachmentsDir: path.join(dataDir, 'agent-session-attachments', '0b9a3c1e-4d2f-4a6b-9c8d-1e2f3a4b5c6d'),
    /** Words typed in Orca's own window (its composer stamps `typedBy: host`). */
    async typedInOrca(sessionId, text, script = { kind: 'answer' }) {
      return userSays(sessions.get(sessionId), text, { by: 'host' }, script);
    },
    /** A message of Orca's own window that makes the agent ask for an approval (a Write), a question, or propose a plan. */
    async approvalWaits(sessionId, words = 'Write hello.txt', file = 'hello.txt', content) {
      await userSays(sessions.get(sessionId), words, { by: 'host' }, { kind: 'approval', file, ...(content !== undefined ? { content } : {}) });
      await untilPending(sessionId);
    },
    /** A long answer (a story) that runs for a few seconds: the chat is at work meanwhile. */
    async storyRuns(sessionId, words = 'Tell me a story') {
      await userSays(sessions.get(sessionId), words, { by: 'host' }, { kind: 'story' });
    },
    async questionWaits(sessionId, words = 'Ask me a colour') {
      await userSays(sessions.get(sessionId), words, { by: 'host' }, { kind: 'question' });
      await untilPending(sessionId);
    },
    async planWaits(sessionId, words = 'Plan CONTRIBUTING.md') {
      await userSays(sessions.get(sessionId), words, { by: 'host' }, { kind: 'plan' });
      await untilPending(sessionId);
    },
    /** The approval or question answered in Orca's own window. */
    async answeredElsewhere(sessionId, optionId = 'allow') {
      const s = sessions.get(sessionId);
      if (!s.pending) throw new Error('nothing pending');
      if (s.pending.kind === 'question') await s.pending.resolve([{ questionId: 'q1', optionIds: ['q1:choice-1'] }], 'trusted-local:desktop');
      else await s.pending.resolve(optionId, 'trusted-local:desktop');
    },
    pendingOf(sessionId) {
      const s = sessions.get(sessionId);
      return s?.pending ? { itemId: s.pending.itemId, kind: s.pending.kind } : null;
    },
    /** The chat's agent takes no pictures from now on (Orca's `acceptsImages: false`, an agent without image prompts). */
    takesNoPictures(sessionId) {
      sessions.get(sessionId).acceptsImages = false;
    },
    renameElsewhere(sessionId, title) {
      const s = sessions.get(sessionId);
      s.title = title;
      statusChanged(s);
    },
    closeElsewhere(sessionId) {
      unary['agentSession.close']({ sessionId });
    },
    /** The messages waiting their turn in a chat, as Orca holds them: each one's words and how many pictures. */
    /** The messages that stopped a run and went at once (Orca's steer), in order. */
    steers: () => [...steers],
    /** The chats Orca branched (`forkFrom`), in order: from which, into which, through which answer. */
    forks: () => [...forks],
    /** The `/clear` and `/compact` Orca carried out, in order. */
    conversationCommands: () => [...conversationCommands],
    queuedOf(sessionId) {
      return sessions.get(sessionId).queued.map((q) => ({ messageId: q.messageId, text: q.body.blocks.filter((block) => block.type === 'text').map((block) => block.text).join(''), pictures: q.body.blocks.filter((block) => block.type === 'image-ref').length }));
    },
    sessionOf(sessionId) {
      const s = sessions.get(sessionId);
      return s ? { title: s.title, closed: s.closed, options: { ...s.options }, items: s.items.size, queued: s.queued.length, turn: s.turn !== null, fence: s.fence } : null;
    },
    sessions: () => [...sessions.values()].map((s) => ({ id: s.id, title: s.title, closed: s.closed, options: { ...s.options } })),
    userTexts(sessionId) {
      const s = sessions.get(sessionId);
      return [...s.items.values()].filter((item) => item.body.kind === 'message' && item.body.role === 'user').sort((x, y) => x.sequence - y.sequence).map((item) => ({ text: item.body.blocks[0]?.text ?? '', typedBy: item.body.typedBy ?? null }));
    },
    launchFails(message) {
      launchFails = message;
    },
    /** Every chat `agent.launch` makes is made this long after it was asked (0: at once). */
    launchesTake(ms) {
      launchMs = ms;
    },
    setProtocol(next) {
      protocolVersion = next;
    },
    /** The socket dropped under Mozel (Orca restarted): every connection ends. */
    drop() {
      for (const conn of [...connections]) conn.socket.destroy();
    },
    /** Orca quit: its runtime record is gone; `start` brings it back on the same port. */
    quit() {
      this.drop();
      try {
        writeFileSync(path.join(dataDir, 'orca-runtime.json'), '');
      } catch {
        /* nothing to do */
      }
      writeFileSync(path.join(dataDir, 'orca-runtime.json'), JSON.stringify({ runtimeId, pid: 1, transports: [], authToken: null, startedAt: 0 }));
    },
    restart() {
      writeRuntime();
    },
    bots: bots.control,
    async stop() {
      for (const conn of [...connections]) conn.socket.destroy();
      // A connection not upgraded yet (its request still on the way) is not among them, and server.close() waits for it.
      server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };

  async function untilPending(sessionId) {
    for (let tries = 0; tries < 200; tries += 1) {
      if (sessions.get(sessionId)?.pending) return;
      await wait(20);
    }
    throw new Error('the run asked nothing');
  }
}

/** What the stand-in's agent says of a message with pictures: each one's size, read from the stored file (a PNG's header). */
function sawPictures(text, paths) {
  const sizes = paths.map((where) => {
    try {
      const bytes = readFileSync(where);
      return bytes.subarray(1, 4).toString('latin1') === 'PNG' ? `${bytes.readUInt32BE(16)}×${bytes.readUInt32BE(20)} px` : `${bytes.length} bytes`;
    } catch {
      return 'unreadable';
    }
  });
  return `${text ? `You said: ${text}. ` : ''}I see ${sizes.length === 1 ? 'a picture' : `${sizes.length} pictures`}: ${sizes.join(', ')}.`;
}

// ----- RFC 6455, the little Mozel's client needs ----------------------------------------------------

function wsFrame(data, opcode = 1) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  const length = payload.length;
  const head = length < 126 ? Buffer.from([0x80 | opcode, length]) : length < 65536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 255]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(length)); return b; })()]);
  return Buffer.concat([head, payload]);
}

function readWsFrame(buffer) {
  if (buffer.length < 2) return null;
  const opcode = buffer[0] & 0x0f;
  const masked = (buffer[1] & 0x80) !== 0;
  let length = buffer[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return null;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return null;
    length = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }
  const maskAt = offset;
  if (masked) offset += 4;
  if (buffer.length < offset + length) return null;
  const payload = Buffer.from(buffer.subarray(offset, offset + length));
  if (masked) for (let i = 0; i < payload.length; i += 1) payload[i] ^= buffer[maskAt + (i % 4)];
  return { opcode, payload, used: offset + length };
}

