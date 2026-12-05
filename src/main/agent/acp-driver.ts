// An agent that speaks the Agent Client Protocol behind Mozel's own conversation: the user's
// own program (the preset's command with whatever switch puts it into that mode, such as
// `opencode acp`), spoken to in JSON-RPC over its input and output
// (shared/agent-acp.ts is the protocol; this is the process).
//
// Tested against Claude through @agentclientprotocol/claude-agent-acp 0.99.1 (see the head of shared/agent-acp.ts).
// What an agent says it can do beyond the protocol's first version is used where it says so, and only there: its
// settings (its models and how hard it thinks, `configOptions`), words into a running turn (`_session/steering`, named
// in the `_meta` of its handshake), a session taken up without its whole conversation said again (`session/resume`),
// and Mozel's standing words as part of its instructions (`systemPrompt`). An agent that says none of it is spoken to
// with the protocol's first version alone.

import { randomUUID } from 'node:crypto';
import { ACP_CLIENT, ACP_VERSION, AcpTranslator, acpChosen, acpLetsThrough, acpModes, acpOption, acpOptions, acpPrompt, acpSettings, type AcpSetting } from '../../shared/agent-acp.ts';
import { isPlanMode, type AgentAccess, type AgentAnswer, type AgentCapabilities, type AgentCatalog, type AgentMode, type AgentOption, type PermissionChoice } from '../../shared/agent.ts';
import { EMPTY_CATALOG, type AgentDriver, type AgentImage, type DriverSession, type DriverStart } from './driver.ts';
import { startLineProcess } from './line-process.ts';
import { methodNotFound, RpcPeer } from './rpc.ts';

// No taking the conversation back: the protocol has no word for it. Words into a running turn are there for an agent
// that says it takes them (the session says so, `can`); planning first for one that names a mode of its own for it
// (the engine reads that from what the agent offers).
const CAPABILITIES: AgentCapabilities = { steer: false, images: true, rewind: false, plan: false, access: ['supervised', 'accept-edits', 'full'], refusalWords: false, fork: false };
const CATALOG_TIMEOUT_MS = 20_000;
/** The request of the steering extension (its handshake's `_meta.steering.supported`). */
const STEER = '_session/steering';
/** Claude's ACP adapter, as its handshake names it (`agentInfo.name`): the one agent known to fork from a message. */
const CLAUDE_ADAPTER = '@agentclientprotocol/claude-agent-acp';

const obj = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const has = (value: unknown): boolean => value !== null && typeof value === 'object' && !Array.isArray(value);

export const acpDriver: AgentDriver = {
  id: 'acp',
  capabilities: CAPABILITIES,

  start(options: DriverStart): DriverSession {
    const translator = new AcpTranslator();
    let stopped = false;
    let sessionId: string | null = null;
    let access: AgentAccess = options.launch.access;
    let takesImages = false;
    /** While a session is loaded again the agent says the whole conversation once more: Mozel has it already. */
    let replaying = false;
    let commands = '';
    /** The agent's own modes, the one it is in, and the one it was in before it was told to plan. */
    let modes: AgentMode[] = [];
    let mode: string | null = null;
    let beforePlan: string | null = null;
    /** The agent's modes are a setting of its own (it names no `modes`): changed through that setting. */
    let modeSetting: string | null = null;
    /** The agent's settings as it last said them. */
    let settings: AcpSetting[] = [];
    /** Its other settings (Fast mode, a persona), as last said to the conversation. */
    let others: AgentOption[] = [];
    const othersAre = (raw: unknown): void => {
      const next = acpOptions(raw);
      if (JSON.stringify(next) === JSON.stringify(others)) return;
      others = next;
      options.emit({ type: 'options', options: others });
    };
    /** It takes words into a running turn: its handshake said so. */
    let steers = false;
    /** How it makes a session of its own from another (its handshake's `sessionCapabilities.fork`; shared/agent.ts, AgentCatalog). */
    let forks: 'message' | 'latest' | null = null;
    /** The user stopped the turn that runs (a turn the agent ends as "cancelled" by itself, after a refusal, was not stopped). */
    let interrupted = false;

    const offer = (): void => options.catalog({ models: acpChosen(settings).models, commands: translator.commands, modes, version: null, forks });
    const planMode = (): string | null => modes.find((entry) => isPlanMode(entry.id))?.id ?? null;
    const setting = (category: string): AcpSetting | undefined => settings.find((entry) => entry.category === category);
    /** The agent's settings anew: what changed of them that Mozel shows (its mode, the model it runs) is told, and what it offers is offered again. */
    const settingsAre = (next: AcpSetting[]): void => {
      const was = acpChosen(settings);
      settings = next;
      const now = acpChosen(settings);
      if (modeSetting !== null && JSON.stringify(now.modes) !== JSON.stringify(modes)) modes = now.modes;
      if (now.mode !== null && now.mode !== mode && modes.some((entry) => entry.id === now.mode)) {
        mode = now.mode;
        options.emit({ type: 'mode', mode });
      }
      // The model it runs, also one it took by itself (Claude's adapter takes another while it plans): the field says it.
      if (now.model !== null && now.model !== was.model) options.emit({ type: 'session', sessionRef: null, model: now.model });
      if (JSON.stringify(now.models) !== JSON.stringify(was.models) || JSON.stringify(now.modes) !== JSON.stringify(was.modes)) offer();
    };
    /** One of the agent's settings set to a value it offers; its answer (its settings anew) is taken. */
    const choose = (id: string, value: string): Promise<void> =>
      peer.request('session/set_config_option', { sessionId, configId: id, value }).then((answer) => {
        const raw = obj(answer)['configOptions'];
        const next = acpSettings(raw);
        if (next.length > 0) settingsAre(next);
        if (Array.isArray(raw)) othersAre(raw);
      });
    /** One of its other settings, as the protocol has it said (a boolean with its type); its answer is taken as above. */
    const setOther = (option: AgentOption, value: string | boolean): Promise<void> =>
      peer.request('session/set_config_option', { sessionId, configId: option.id, ...(option.kind === 'boolean' ? { type: 'boolean' } : {}), value }).then((answer) => {
        const raw = obj(answer)['configOptions'];
        if (!Array.isArray(raw)) return;
        const next = acpSettings(raw);
        if (next.length > 0) settingsAre(next);
        othersAre(raw);
      });
    const warn = (prefix: string, text: string): void => {
      if (!stopped) options.emit({ type: 'notice', id: `${prefix}-${randomUUID().slice(0, 8)}`, level: 'warn', text });
    };
    const setMode = (next: string): void => {
      if (!sessionId || next === mode || !modes.some((entry) => entry.id === next)) return;
      const asked = modeSetting !== null ? choose(modeSetting, next) : peer.request('session/set_mode', { sessionId, modeId: next });
      asked.then(
        () => {
          if (mode === next) return;
          mode = next;
          options.emit({ type: 'mode', mode: next });
        },
        (error: unknown) => warn('acp-mode', `The agent did not change its mode: ${said(error)}`),
      );
    };
    /** What Mozel last asked the agent to take: only a choice that changed is said (null asks nothing until another was asked). */
    let askedModel: string | null = null;
    let askedEffort: string | null = null;
    /**
     * The model and how hard it thinks, where the agent offers them as settings: set to what the user chose. A choice
     * taken back (the agent's default again) is said as the agent's own "default" where it offers one. A choice that
     * did not change is not said again: the engine names both whenever one changes, and a model the agent took by
     * itself must not be undone by a change of effort.
     */
    const setModel = (model: string | null, effort: string | null): void => {
      const to = (entry: AcpSetting | undefined, value: string | null): string | null => {
        if (!entry) return null;
        const target = value ?? (entry.values.some((option) => option.value === 'default') ? 'default' : null);
        return target !== null && target !== entry.value && entry.values.some((option) => option.value === target) ? target : null;
      };
      if (model !== askedModel) {
        askedModel = model;
        const models = setting('model');
        const value = to(models, model);
        if (models && value !== null) choose(models.id, value).catch((error: unknown) => warn('acp-model', `The agent did not change its model: ${said(error)}`));
      }
      if (effort !== askedEffort) {
        askedEffort = effort;
        const thought = setting('thought_level');
        const value = to(thought, effort);
        if (thought && value !== null) choose(thought.id, value).catch((error: unknown) => warn('acp-effort', `The agent did not change how hard it thinks: ${said(error)}`));
      }
    };
    const asked = new Map<string, { params: unknown; choices: readonly PermissionChoice[]; resolve: (result: unknown) => void; rpcId?: number | string }>();
    const settle = (): void => {
      for (const [id, wait] of asked) {
        wait.resolve(translator.outcome(wait.params, null));
        options.emit({ type: 'request-gone', id });
      }
      asked.clear();
    };
    const peer = new RpcPeer({
      version: true,
      write: (line) => child.write(line),
      onNotify: (method, params) => {
        if (method !== 'session/update' || replaying) return;
        const before = translator.settings;
        for (const event of translator.update(obj(params)['update'], options.now())) {
          if (event.type === 'mode') mode = event.mode;
          options.emit(event);
        }
        if (translator.settings !== before && translator.settings) {
          settingsAre(translator.settings);
          othersAre(translator.configOptions);
        }
        // What the agent says it can be told to do, when it says so anew.
        const now = JSON.stringify(translator.commands);
        if (now !== commands) {
          commands = now;
          offer();
        }
      },
      onCancel: (rpcId) => {
        for (const [requestId, wait] of asked) {
          if (wait.rpcId !== rpcId) continue;
          asked.delete(requestId);
          options.emit({ type: 'request-gone', id: requestId });
        }
      },
      onRequest: (method, params, rpcId) => {
        if (method !== 'session/request_permission') throw methodNotFound(method);
        // Under the leave the conversation was given, some things are let through without a question. A plan never is.
        const call = obj(obj(params)['toolCall']);
        const plan = call['kind'] === 'switch_mode' && str(obj(call['rawInput'])['plan']) !== '';
        const through = !plan && acpLetsThrough(access, call['kind']) ? acpOption(obj(params)['options'], 'allow') : null;
        if (through) return { outcome: { outcome: 'selected', optionId: through } };
        const requestId = `acp-${randomUUID().slice(0, 8)}`;
        const request = translator.ask(params, requestId, options.now(), access);
        options.emit({ type: 'request', request });
        const choices = request.kind === 'permission' ? request.choices : request.kind === 'plan' ? (request.choices ?? []) : [];
        return new Promise((resolve) => asked.set(requestId, { params, choices, resolve, rpcId }));
      },
    });
    const child = startLineProcess({
      program: options.program,
      args: options.args,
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

    const boot = (async (): Promise<void> => {
      const hello = obj(await peer.request('initialize', ACP_CLIENT));
      // The version is the protocol's major one: an agent that answers with another is not talked to, and the user is told.
      const version = hello['protocolVersion'];
      if (typeof version === 'number' && version !== ACP_VERSION) throw new Error(`This agent speaks version ${version} of the Agent Client Protocol; Mozel speaks version ${ACP_VERSION}`);
      const can = obj(hello['agentCapabilities']);
      const sessions = obj(can['sessionCapabilities']);
      takesImages = obj(can['promptCapabilities'])['image'] === true;
      steers = obj(obj(hello['_meta'])['steering'])['supported'] === true;
      // A fork from any message is Claude's adapter's, through a vendor field of its own (`_meta.jetbrains.air.fork`);
      // another agent that forks does so from a session's end.
      forks = has(sessions['fork']) ? (str(obj(hello['agentInfo'])['name']) === CLAUDE_ADAPTER ? 'message' : 'latest') : null;
      // Mozel's own server of the Model Context Protocol, for an agent that takes one over HTTP and may ask for tasks.
      const door = options.launch.door;
      const mcpServers = door && obj(can['mcpCapabilities'])['http'] === true ? [{ type: 'http', name: 'mozel', url: door.url, headers: [{ name: 'Authorization', value: `Bearer ${door.token}` }] }] : [];
      // Mozel's standing words (its memory for every agent, a resident's own) go with the agent's own instructions, where it takes some.
      const words = options.launch.instructions?.trim() ?? '';
      const systemPrompt = words !== '' && has(sessions['systemPrompt']) ? { systemPrompt: { mode: 'append', content: [{ type: 'text', text: words }] } } : {};
      const resume = options.launch.resume;
      const rewind = options.launch.rewind;
      // Folders it may work in besides its own: sent with every session it opens, where it says it takes them
      // (`sessionCapabilities.additionalDirectories`, the protocol's own); one that does not is told nothing, and the user is.
      if (options.launch.sandboxed) options.emit({ type: 'notice', id: `acp-sandbox-${randomUUID().slice(0, 8)}`, level: 'warn', text: 'This agent has no sandbox Mozel can turn on: it runs as its access says.' });
      const given = options.launch.dirs ?? [];
      const extraDirs = given.length > 0 && sessions['additionalDirectories'] !== undefined && sessions['additionalDirectories'] !== null && sessions['additionalDirectories'] !== false ? { additionalDirectories: given } : {};
      if (given.length > 0 && !('additionalDirectories' in extraDirs)) options.emit({ type: 'notice', id: `acp-dirs-${randomUUID().slice(0, 8)}`, level: 'warn', text: 'This agent does not say it can work in other folders: it was told only of its own.' });
      // Taken back, or a branch: a session of its own made from the one to go on with, up to the message that still counts
      // (from any message, or from its end where that is where the branch is).
      const forkAt = resume && rewind && rewind.keep !== null && (forks === 'message' || (forks === 'latest' && rewind.drop === null)) ? rewind.keep : null;
      let opened: Record<string, unknown>;
      if (resume && forkAt !== null) {
        const at = forks === 'message' ? { _meta: { jetbrains: { air: { fork: { version: 1, messageId: forkAt } } } } } : {};
        opened = obj(await peer.request('session/fork', { sessionId: resume, cwd: options.cwd, mcpServers, ...systemPrompt, ...at, ...extraDirs }, 60_000));
        sessionId = str(opened['sessionId']);
      } else if (resume && has(sessions['resume'])) {
        // Taken up without the conversation being said again: Mozel has it.
        opened = obj(await peer.request('session/resume', { sessionId: resume, cwd: options.cwd, mcpServers, ...systemPrompt, ...extraDirs }, 60_000));
        sessionId = resume;
      } else if (resume && can['loadSession'] === true) {
        replaying = true;
        try {
          opened = obj(await peer.request('session/load', { sessionId: resume, cwd: options.cwd, mcpServers, ...systemPrompt, ...extraDirs }, 60_000));
        } finally {
          replaying = false;
        }
        sessionId = resume;
      } else {
        opened = obj(await peer.request('session/new', { cwd: options.cwd, mcpServers, ...systemPrompt, ...extraDirs }));
        sessionId = str(opened['sessionId']);
        if (resume) options.emit({ type: 'notice', id: `acp-new-${randomUUID().slice(0, 8)}`, level: 'warn', text: 'This agent cannot take a conversation up again: it goes on from here without what was said before.' });
      }
      if (!sessionId) throw new Error('The agent gave the session no name');
      // Its settings first: the model it runs is said with the session, and what it offers is known before the page asks.
      settings = acpSettings(opened['configOptions']);
      othersAre(opened['configOptions']);
      const chosen = acpChosen(settings);
      // Its own ways of working, where it has any: offered under the field, with the one it is in. An agent that
      // names them only as a setting is told of a change through that setting.
      const state = obj(opened['modes']);
      modes = acpModes(state['availableModes']);
      if (modes.length === 0 && chosen.modes.length > 0) {
        modes = chosen.modes;
        modeSetting = setting('mode')?.id ?? null;
      }
      mode = modes.length > 0 ? str(state['currentModeId']) || chosen.mode : null;
      offer();
      options.emit({ type: 'session', sessionRef: sessionId, model: chosen.model ?? (str(obj(hello['agentInfo'])['name']) || null) });
      if (modes.length > 0) {
        options.emit({ type: 'mode', mode });
        // The mode the conversation was in when its program last ran, or the one that plans when it is to plan first.
        const wanted = options.launch.plan && planMode() ? planMode() : options.launch.mode;
        if (wanted && wanted !== mode) {
          if (options.launch.plan && mode && !isPlanMode(mode)) beforePlan = mode;
          setMode(wanted);
        }
      }
      // The model and effort the user chose for the conversation, where they are not what the agent took by itself.
      setModel(options.launch.model, options.launch.effort);
      // Its other settings as the conversation had them (a value chosen while no program ran among them).
      for (const kept of options.launch.options ?? []) {
        const offered = others.find((entry) => entry.id === kept.id && entry.kind === kept.kind);
        if (!offered || offered.value === kept.value || (offered.kind === 'select' && !offered.values.some((entry) => entry.value === kept.value))) continue;
        setOther(offered, kept.value).catch((error: unknown) => warn('acp-option', `The agent did not take ${offered.name}: ${said(error)}`));
      }
    })();
    boot.catch((error: unknown) => {
      if (stopped) return;
      stopped = true;
      peer.close();
      child.kill();
      options.exited(said(error));
    });

    /** A turn of its own: the answer to the prompt is its end. */
    const prompt = async (text: string, images: readonly AgentImage[]): Promise<void> => {
      interrupted = false;
      const result = await peer.request('session/prompt', { sessionId, prompt: acpPrompt(text, takesImages ? images : []) }, 0);
      settle();
      for (const event of translator.ended(result, options.now(), interrupted)) options.emit(event);
    };

    return {
      send(_id: string, text: string, images: readonly AgentImage[], steer: boolean): void {
        void boot
          .then(async () => {
            if (images.length > 0 && !takesImages) warn('acp-pictures', 'This agent does not take pictures: only the words were sent.');
            if (steer && steers) {
              // Into the turn that runs. Should it have ended meanwhile, the agent says so and starts nothing by itself.
              // A refusal of the request is said, and ends nothing: the turn goes on as the agent runs it.
              const answer = await peer.request(STEER, { sessionId, prompt: acpPrompt(text, takesImages ? images : []), _meta: { steering: { idleBehavior: 'promptRequired' } } }).then(obj, (error: unknown) => ({ outcome: 'refused', error: said(error) }));
              if (answer['outcome'] !== 'injected') warn('acp-steer', answer['outcome'] === 'refused' ? `The agent did not take these words into its turn: ${str(answer['error'])}` : 'The turn had ended before these words reached it: the agent has not read them. Send them again.');
              return;
            }
            await prompt(text, images);
          })
          .catch((error: unknown) => {
            if (stopped) return;
            settle();
            for (const event of translator.failed(said(error), options.now())) options.emit(event);
          });
      },
      interrupt(): void {
        if (!sessionId) return;
        interrupted = true;
        peer.notify('session/cancel', { sessionId });
        // What it asked and nobody answered is taken back, as the protocol asks of a client that cancels.
        settle();
      },
      answer(answer: AgentAnswer): void {
        const wait = asked.get(answer.requestId);
        if (!wait) return;
        asked.delete(answer.requestId);
        wait.resolve(translator.outcome(wait.params, answer, wait.choices));
        options.emit({ type: 'request-gone', id: answer.requestId });
      },
      // Mozel answers the agent's requests itself: another leave holds from the next request on.
      // To plan first is a mode of the agent's own, where it has one: entered, and left for the mode it was in before.
      setAccess(next: AgentAccess, plan: boolean): boolean {
        access = next;
        const plans = planMode();
        if (plans && plan && mode !== plans) {
          beforePlan = mode;
          setMode(plans);
        } else if (plans && !plan && mode === plans) {
          setMode(beforePlan && beforePlan !== plans ? beforePlan : (modes.find((entry) => !isPlanMode(entry.id))?.id ?? plans));
        }
        return true;
      },
      setMode(next: string): void {
        void boot.then(() => setMode(next)).catch(() => undefined);
      },
      // Where the agent offers its models as a setting, the one chosen is set in the session that runs; elsewhere
      // there is nothing to change and nothing to start again for.
      setModel(model: string | null, effort: string | null): boolean {
        void boot.then(() => setModel(model, effort)).catch(() => undefined);
        return true;
      },
      // One of its other settings: said to the agent once its session is open; its answer says the value back.
      setOption(id: string, value: string | boolean): boolean {
        if (stopped) return false;
        void boot
          .then(() => {
            const option = others.find((entry) => entry.id === id);
            if (!option || !sessionId) return;
            return setOther(option, value).catch((error: unknown) => warn('acp-option', `The agent did not take ${option.name}: ${said(error)}`));
          })
          .catch(() => undefined);
        return true;
      },
      can: () => ({ steer: steers }),
      pid: () => child.pid,
      stop(): void {
        stopped = true;
        peer.close();
        settle();
        child.kill();
      },
    };
  },

  /** What the agent offers is told in a session (its commands, its settings), not before one: nothing to ask without a conversation. */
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
      const peer = new RpcPeer({ version: true, write: (line) => child.write(line), onNotify: () => undefined, onRequest: (method) => Promise.reject(methodNotFound(method)) });
      const child = startLineProcess({ program, args, cwd, env, onLine: (message) => peer.feed(message), onExit: () => finish(EMPTY_CATALOG) });
      const timer = setTimeout(() => finish(EMPTY_CATALOG), CATALOG_TIMEOUT_MS);
      // The handshake alone: it says which agent this is, and that it is there.
      void peer.request('initialize', ACP_CLIENT).then(
        (hello) => finish({ models: [], commands: [], modes: [], version: str(obj(obj(hello)['agentInfo'])['version']) || null }),
        () => finish(EMPTY_CATALOG),
      );
    });
  },
};
