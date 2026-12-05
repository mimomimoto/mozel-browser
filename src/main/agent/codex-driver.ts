// Codex as an agent behind Mozel's own conversation: the user's own `codex`, started as its app
// server (`codex app-server`) and spoken to in requests and notifications
// (shared/agent-codex.ts is the protocol; this is the process).
//
// Written from the schema its app server publishes (see the head of shared/agent-codex.ts); `skills/list` and the
// skill input follow the schema Codex 0.169 generates (`codex app-server generate-json-schema`).

import { randomUUID } from 'node:crypto';
import { CodexTranslator, codexCatalog, codexInput, codexPolicy, codexRateLimits, codexSkills, type CodexAsk, type CodexSkill } from '../../shared/agent-codex.ts';
import type { AgentAccess, AgentAnswer, AgentCapabilities, AgentCatalog, OutputTail } from '../../shared/agent.ts';
import { EMPTY_CATALOG, type AgentDriver, type AgentImage, type DriverSession, type DriverStart } from './driver.ts';
import { startLineProcess } from './line-process.ts';
import { methodNotFound, RpcPeer } from './rpc.ts';

const CAPABILITIES: AgentCapabilities = { steer: true, images: true, rewind: true, plan: true, access: ['supervised', 'accept-edits', 'auto', 'full'], refusalWords: false, fork: true };
const CLIENT = { name: 'mozel', title: 'Mozel', version: '1' };
const CATALOG_TIMEOUT_MS = 20_000;
/** How soon the plan's usage may be read again when the user opens its detail (by the pointer), or presses the meter. */
const USAGE_ON_OPEN_MS = 20_000;
const USAGE_ON_PRESS_MS = 2_000;

const obj = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const codexDriver: AgentDriver = {
  id: 'codex',
  capabilities: CAPABILITIES,

  start(options: DriverStart): DriverSession {
    const translator = new CodexTranslator();
    let stopped = false;
    let threadId: string | null = null;
    /** Codex's skills for this folder, as `skills/list` said: a message that begins with one names it. */
    let skills: CodexSkill[] = [];
    /** Settled when Codex has said its skills (or would not): a message waits for it, as the first may name one. */
    let skillsRead: Promise<void> = Promise.resolve();
    let model = options.launch.model;
    let effort = options.launch.effort;
    /** The model the thread runs with, as Codex said when the thread was opened: a mode has to name one. */
    let threadModel = '';
    let plan = options.launch.plan;
    const access = options.launch.access;
    /**
     * Codex's plan mode is a field of `turn/start` (`collaborationMode`) that its app server takes
     * only from a client that asked for the experimental part of its interface in the handshake.
     * It is asked for only where a conversation plans, or has planned before (its thread keeps
     * the mode, so it has to be told to leave it): every other conversation speaks to Codex
     * without it.
     */
    const experimental = options.launch.plan || options.launch.mode !== null;
    /** A plan that was proposed and waits for the user's word; the turn it came in has ended. */
    const plans = new Set<string>();
    const dropPlans = (): void => {
      for (const id of plans) options.emit({ type: 'request-gone', id });
      plans.clear();
    };
    /** What Codex asked and the user has not answered yet. */
    const asked = new Map<string, { kind: CodexAsk; resolve: (result: unknown) => void }>();
    /** Nobody will answer any more (the turn is over, the program is going): Codex gets its requests back. */
    const settle = (): void => {
      for (const [id, wait] of asked) {
        wait.resolve(translator.decision(wait.kind, null));
        options.emit({ type: 'request-gone', id });
      }
      asked.clear();
    };
    const peer = new RpcPeer({
      version: false,
      write: (line) => child.write(line),
      onNotify: (method, params) => {
        for (const event of translator.notify(method, params, options.now())) {
          if (event.type === 'turn-ended') settle();
          options.emit(event);
          // A turn in plan mode that proposed a plan: the plan is put before the user, as a request that no turn waits on.
          if (event.type === 'turn-ended' && event.status === 'completed' && plan && translator.proposed) {
            const id = `codex-plan-${randomUUID().slice(0, 8)}`;
            plans.add(id);
            options.emit({ type: 'request', request: { id, kind: 'plan', entry: null, plan: translator.proposed, at: options.now() } });
          }
        }
      },
      onRequest: (method, params) => {
        const requestId = `codex-${randomUUID().slice(0, 8)}`;
        const found = translator.ask(method, params, requestId, options.now());
        if (!found) throw methodNotFound(method);
        options.emit({ type: 'request', request: found.request });
        return new Promise((resolve) => asked.set(requestId, { kind: found.kind, resolve }));
      },
    });
    const child = startLineProcess({
      program: options.program,
      args: [...options.args, 'app-server'],
      cwd: options.cwd,
      env: options.env,
      gentle: options.launch.gentle === true,
      onLine: (message) => peer.feed(message),
      onExit: (_code, tail) => {
        peer.close();
        settle();
        if (!stopped) options.exited(tail === '' ? null : tail);
      },
    });

    /**
     * The plan's usage, read from Codex (`account/rateLimits/read`), every limit by its id. Asked without what a reset
     * would credit (`excludeResetCreditDetails`, 0.169), which the meter does not show; a Codex that does not take the
     * parameter is asked without it. One that answers neither way (an API key) is not asked again.
     */
    let limitsAt = -Infinity;
    let limitsWith = true;
    let limitsOff = false;
    const readLimits = (): void => {
      limitsAt = Date.now();
      const shown = (answer: unknown): void => {
        const usage = codexRateLimits(answer);
        if (usage) options.emit({ type: 'usage', usage });
      };
      void peer.request('account/rateLimits/read', limitsWith ? { excludeResetCreditDetails: true } : undefined).then(shown, () => {
        if (!limitsWith) {
          limitsOff = true;
          return;
        }
        limitsWith = false;
        return peer.request('account/rateLimits/read', undefined).then(shown, () => {
          limitsOff = true;
        });
      });
    };

    // The handshake, then the thread: a new one, or the one to go on with (taken back first, when the conversation was).
    const boot = (async (): Promise<void> => {
      await peer.request('initialize', { clientInfo: CLIENT, ...(experimental ? { capabilities: { experimentalApi: true } } : {}) });
      peer.notify('initialized', {});
      // The plan's usage, as Codex knows it (it asks with its own sign-in): once now, then as it says (the translator).
      readLimits();
      // In a sandbox: never Codex's full access, and its workspace's sandbox without network.
      const sandboxed = options.launch.sandboxed === true;
      const asked = codexPolicy(options.launch.access);
      const policy = sandboxed && asked.sandbox === 'danger-full-access' ? { ...asked, sandbox: 'workspace-write' as const } : asked;
      // Mozel's own server of the Model Context Protocol, for a conversation that may ask for tasks: given as this thread's
      // own configuration, which Codex takes as it takes `-c key=value` from its command line (the `config` of
      // `thread/start`, `thread/resume` and `thread/fork`; codex-rs/app-server/src/config_manager.rs; untested against a
      // running Codex). The keys are those of `[mcp_servers.<name>]` in Codex's config.toml.
      const door = options.launch.door;
      // Mozel's tools may wait for the user (a secret's card waits up to 15 minutes): Codex gives up after 60 s unless told.
      const doorConfig = door ? { 'mcp_servers.mozel.url': door.url, 'mcp_servers.mozel.http_headers': { Authorization: `Bearer ${door.token}` }, 'mcp_servers.mozel.tool_timeout_sec': 960 } : null;
      // Folders it may work in besides its own: the writable roots of its sandbox (`--add-dir` on its command line;
      // `sandbox_workspace_write.writable_roots` in config.toml); untested against a running Codex.
      const dirs = options.launch.dirs ?? [];
      const config = doorConfig || dirs.length > 0 || sandboxed ? { ...(doorConfig ?? {}), ...(dirs.length > 0 ? { 'sandbox_workspace_write.writable_roots': dirs } : {}), ...(sandboxed ? { 'sandbox_workspace_write.network_access': false } : {}) } : null;
      // What Mozel tells the agent (a resident's own words) goes with Codex's own instructions (its schema's `developerInstructions`).
      const instructions = options.launch.instructions;
      const common = { cwd: options.cwd, ...(model ? { model } : {}), approvalPolicy: policy.approvalPolicy, sandbox: policy.sandbox, ...(config ? { config } : {}), ...(instructions ? { developerInstructions: instructions } : {}) };
      const resume = options.launch.resume;
      const rewind = options.launch.rewind;
      // A branch is a thread of its own, made from the first up to the last turn that still counts
      // (from nothing when none does); otherwise the thread itself is taken up, and taken back when it was.
      const branch = resume !== null && rewind?.fork === true;
      const started = branch
        ? rewind.keep
          ? await peer.request('thread/fork', { threadId: resume, lastTurnId: rewind.keep, ...common })
          : await peer.request('thread/start', common)
        : resume
          ? await peer.request('thread/resume', { threadId: resume, ...common })
          : await peer.request('thread/start', common);
      threadId = str(obj(obj(started)['thread'])['id']) || resume;
      if (resume && !branch && rewind?.drop) await peer.request('thread/revert', { threadId, beforeTurnId: rewind.drop });
      threadModel = str(obj(started)['model']);
      options.emit({ type: 'session', sessionRef: threadId, model: threadModel || null });
      // From here on the conversation is one that knows Codex's modes: its later programs ask for them too.
      if (experimental) options.emit({ type: 'mode', mode: plan ? 'plan' : 'default' });
      // The models, and the skills for this folder (a plugin's among them): the skills become the command menu.
      skillsRead = peer.request('skills/list', { cwds: [options.cwd] }).then(
        (found) => void (skills = codexSkills(found)),
        () => undefined,
      );
      void Promise.all([peer.request('model/list', {}), skillsRead])
        .then(([models]) => options.catalog({ ...codexCatalog(models), commands: skills.map((skill) => ({ name: skill.name, says: skill.says, hint: '' })) }))
        .catch(() => undefined);
    })();
    boot.catch((error: unknown) => {
      // Codex would not start the thread (it no longer has it, or it is not signed in): said as its last words.
      if (stopped) return;
      stopped = true;
      peer.close();
      child.kill();
      options.exited(said(error));
    });

    return {
      send(id: string, text: string, images: readonly AgentImage[], steer: boolean): void {
        void boot
          .then(async () => {
            await skillsRead;
            const input = codexInput(text, images, skills);
            if (steer && translator.turnId) await peer.request('turn/steer', { threadId, expectedTurnId: translator.turnId, input, clientUserMessageId: id });
            else {
              // The user has said something else: a plan that waited for their word is not asked about any more.
              dropPlans();
              // The mode holds "for this turn and subsequent turns": it is said with every turn, so that taking Plan off is said too.
              const names = model ?? threadModel;
              const mode = experimental && names ? { collaborationMode: { mode: plan ? 'plan' : 'default', settings: { model: names, reasoning_effort: effort, developer_instructions: null } } } : {};
              await peer.request('turn/start', { threadId, input, clientUserMessageId: id, ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...mode });
            }
          })
          .catch((error: unknown) => {
            if (!stopped) options.emit({ type: 'turn-ended', status: 'failed', error: said(error), usage: null, cost: null, at: options.now() });
          });
      },
      // Codex makes the thread shorter as a turn of its own: started, a compaction item, completed (shared/agent-codex.ts).
      compact(): void {
        void boot
          .then(() => peer.request('thread/compact/start', { threadId }))
          .catch((error: unknown) => {
            if (!stopped) options.emit({ type: 'turn-ended', status: 'failed', error: said(error), usage: null, cost: null, at: options.now() });
          });
      },
      interrupt(): void {
        if (threadId && translator.turnId) void peer.request('turn/interrupt', { threadId, turnId: translator.turnId }).catch(() => undefined);
      },
      answer(answer: AgentAnswer): void {
        // A plan: no turn waits on the answer. What follows from it (building, or planning on) is the conversation's next message.
        if (plans.delete(answer.requestId)) {
          options.emit({ type: 'request-gone', id: answer.requestId });
          return;
        }
        const wait = asked.get(answer.requestId);
        if (!wait) return;
        asked.delete(answer.requestId);
        wait.resolve(translator.decision(wait.kind, answer));
        options.emit({ type: 'request-gone', id: answer.requestId });
      },
      // When it asks and what it can reach are settings of the thread's start: the program is started again with them.
      // To plan first is said with each turn, by a program that asked for that part of the interface: any other is started again.
      setAccess(next: AgentAccess, plans: boolean): boolean {
        if (next !== access || !experimental) return false;
        if (plans !== plan) {
          plan = plans;
          options.emit({ type: 'mode', mode: plan ? 'plan' : 'default' });
        }
        return true;
      },
      // The next turn is started with them.
      setModel(nextModel: string | null, nextEffort: string | null): boolean {
        model = nextModel;
        effort = nextEffort;
        return true;
      },
      pid: () => child.pid,
      askUsage(press: boolean): boolean {
        // Not before the handshake has asked once (a request before it is refused).
        if (stopped || limitsOff || limitsAt === -Infinity || Date.now() - limitsAt < (press ? USAGE_ON_PRESS_MS : USAGE_ON_OPEN_MS)) return false;
        readLimits();
        return true;
      },
      // A command left running is ended by Codex itself where it can be asked: `thread/backgroundTerminals/terminate`
      // is of the experimental part of its interface, which only a conversation that plans asks for. Elsewhere Mozel
      // ends the command's processes (main/agent/behind.ts).
      stopTask(taskId: string): boolean {
        const processId = translator.processOf(taskId);
        if (stopped || !experimental || threadId === null || processId === null) return false;
        void peer.request('thread/backgroundTerminals/terminate', { threadId, processId }).catch(() => undefined);
        return true;
      },
      taskOutput(taskId: string): Promise<OutputTail | null> {
        return Promise.resolve(translator.outputOf(taskId));
      },
      stop(): void {
        stopped = true;
        peer.close();
        settle();
        dropPlans();
        child.kill();
      },
    };
  },

  catalog({ program, args, cwd, env }): Promise<AgentCatalog> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (catalog: AgentCatalog): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        peer.close();
        child.kill();
        resolve(catalog);
      };
      const peer = new RpcPeer({ version: false, write: (line) => child.write(line), onNotify: () => undefined, onRequest: (method) => Promise.reject(methodNotFound(method)) });
      const child = startLineProcess({ program, args: [...args, 'app-server'], cwd, env, onLine: (message) => peer.feed(message), onExit: () => finish(EMPTY_CATALOG) });
      const timer = setTimeout(() => finish(EMPTY_CATALOG), CATALOG_TIMEOUT_MS);
      void peer
        .request('initialize', { clientInfo: CLIENT })
        .then(() => {
          peer.notify('initialized', {});
          return Promise.all([peer.request('model/list', {}), peer.request('skills/list', { cwds: [cwd] }).catch(() => null)]);
        })
        .then(
          ([models, found]) => finish({ ...codexCatalog(models), commands: codexSkills(found).map((skill) => ({ name: skill.name, says: skill.says, hint: '' })) }),
          () => finish(EMPTY_CATALOG),
        );
    });
  },
};
