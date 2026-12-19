// Drives an agent that speaks the Agent Client Protocol (the user's own program, such as `opencode acp`) over JSON-RPC
// on its stdin and stdout. shared/agent-acp.ts holds the protocol; this file runs the process.
//
// Tested with @agentclientprotocol/claude-agent-acp 0.99.1. Extensions beyond ACP v1 (`configOptions`,
// `_session/steering`, `session/resume`, `systemPrompt`) are used only when the agent's handshake offers them.

import { randomUUID } from 'node:crypto';
import { ACP_CLIENT, ACP_VERSION, AcpTranslator, acpChosen, acpLetsThrough, acpModes, acpOption, acpOptions, acpPrompt, acpSettings, type AcpSetting } from '../../shared/agent-acp.ts';
import { isPlanMode, type AgentAccess, type AgentAnswer, type AgentCapabilities, type AgentCatalog, type AgentMode, type AgentOption, type PermissionChoice } from '../../shared/agent.ts';
import { EMPTY_CATALOG, type AgentDriver, type AgentImage, type DriverSession, type DriverStart } from './driver.ts';
import { startLineProcess } from './line-process.ts';
import { methodNotFound, RpcPeer } from './rpc.ts';

// No rewind: ACP has no request for it. Steering and plan mode depend on what each agent offers.
const CAPABILITIES: AgentCapabilities = { steer: false, images: true, rewind: false, plan: false, access: ['supervised', 'accept-edits', 'full'], refusalWords: false, fork: false };
const CATALOG_TIMEOUT_MS = 20_000;
/** The steering extension's request, offered when the handshake sets `_meta.steering.supported`. */
const STEER = '_session/steering';
/** Claude's ACP adapter by its `agentInfo.name`: the only agent known to fork from any message. */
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
    /** While a session loads, the agent replays the whole conversation, which Mozel already has. */
    let replaying = false;
    let commands = '';
    /** The agent's modes, the current mode, and the mode before plan mode was entered. */
    let modes: AgentMode[] = [];
    let mode: string | null = null;
    let beforePlan: string | null = null;
    /** For an agent that exposes its modes as a config option instead of `modes`: that option's id. */
    let modeSetting: string | null = null;
    let settings: AcpSetting[] = [];
    /** Other config options (Fast mode, a persona), as last sent to the conversation. */
    let others: AgentOption[] = [];
    const othersAre = (raw: unknown): void => {
      const next = acpOptions(raw);
      if (JSON.stringify(next) === JSON.stringify(others)) return;
      others = next;
      options.emit({ type: 'options', options: others });
    };
    let steers = false;
    /** How the agent forks a session (`sessionCapabilities.fork`): from any message, from the latest, or not at all. */
    let forks: 'message' | 'latest' | null = null;
    /** The user cancelled the running turn. A turn the agent itself ends as "cancelled" (after a refusal) does not count. */
    let interrupted = false;

    const offer = (): void => options.catalog({ models: acpChosen(settings).models, commands: translator.commands, modes, version: null, forks });
    const planMode = (): string | null => modes.find((entry) => isPlanMode(entry.id))?.id ?? null;
    const setting = (category: string): AcpSetting | undefined => settings.find((entry) => entry.category === category);
    /** Stores new settings: emits a changed mode or model, and offers the catalog again when the choices changed. */
    const settingsAre = (next: AcpSetting[]): void => {
      const was = acpChosen(settings);
      settings = next;
      const now = acpChosen(settings);
      if (modeSetting !== null && JSON.stringify(now.modes) !== JSON.stringify(modes)) modes = now.modes;
      if (now.mode !== null && now.mode !== mode && modes.some((entry) => entry.id === now.mode)) {
        mode = now.mode;
        options.emit({ type: 'mode', mode });
      }
      // Also emits a model the agent switched to on its own (Claude's adapter switches while planning).
      if (now.model !== null && now.model !== was.model) options.emit({ type: 'session', sessionRef: null, model: now.model });
      if (JSON.stringify(now.models) !== JSON.stringify(was.models) || JSON.stringify(now.modes) !== JSON.stringify(was.modes)) offer();
    };
    /** Sets a config option to a value the agent offers and stores the settings in its answer. */
    const choose = (id: string, value: string): Promise<void> =>
      peer.request('session/set_config_option', { sessionId, configId: id, value }).then((answer) => {
        const raw = obj(answer)['configOptions'];
        const next = acpSettings(raw);
        if (next.length > 0) settingsAre(next);
        if (Array.isArray(raw)) othersAre(raw);
      });
    /** Sets one of the other config options (a boolean is sent with `type: 'boolean'`) and stores the answer. */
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
    /** The model and effort last sent, so only changed choices are sent. */
    let askedModel: string | null = null;
    let askedEffort: string | null = null;
    /**
     * Sets the model and effort where the agent offers them as config options. Clearing a choice sends the agent's own
     * "default" value where it has one. An unchanged choice is not sent again: the engine passes both on every change, and
     * a model the agent picked itself must not be undone by an effort change.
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
        // Offer the catalog again when the agent's commands change.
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
        // The conversation's access level lets some tool kinds through without asking. A switch into plan mode always asks.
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
      // ACP_VERSION is the protocol's major version: an agent that answers with another is refused with a message to the user.
      const version = hello['protocolVersion'];
      if (typeof version === 'number' && version !== ACP_VERSION) throw new Error(`This agent speaks version ${version} of the Agent Client Protocol; Mozel speaks version ${ACP_VERSION}`);
      const can = obj(hello['agentCapabilities']);
      const sessions = obj(can['sessionCapabilities']);
      takesImages = obj(can['promptCapabilities'])['image'] === true;
      steers = obj(obj(hello['_meta'])['steering'])['supported'] === true;
      // Only Claude's adapter forks from any message, through its vendor field `_meta.jetbrains.air.fork`; other agents fork from the session's end.
      forks = has(sessions['fork']) ? (str(obj(hello['agentInfo'])['name']) === CLAUDE_ADAPTER ? 'message' : 'latest') : null;
      // Mozel's MCP server (the door), for an agent that takes HTTP MCP servers.
      const door = options.launch.door;
      const mcpServers = door && obj(can['mcpCapabilities'])['http'] === true ? [{ type: 'http', name: 'mozel', url: door.url, headers: [{ name: 'Authorization', value: `Bearer ${door.token}` }] }] : [];
      // Mozel's standing instructions (its memory for every agent) are appended to the agent's own, where it takes a `systemPrompt`.
      const words = options.launch.instructions?.trim() ?? '';
      const systemPrompt = words !== '' && has(sessions['systemPrompt']) ? { systemPrompt: { mode: 'append', content: [{ type: 'text', text: words }] } } : {};
      const resume = options.launch.resume;
      const rewind = options.launch.rewind;
      // Extra folders go with every session when the agent supports `sessionCapabilities.additionalDirectories`; otherwise the user gets a notice.
      if (options.launch.sandboxed) options.emit({ type: 'notice', id: `acp-sandbox-${randomUUID().slice(0, 8)}`, level: 'warn', text: 'This agent has no sandbox Mozel can turn on: it runs as its access says.' });
      const given = options.launch.dirs ?? [];
      const extraDirs = given.length > 0 && sessions['additionalDirectories'] !== undefined && sessions['additionalDirectories'] !== null && sessions['additionalDirectories'] !== false ? { additionalDirectories: given } : {};
      if (given.length > 0 && !('additionalDirectories' in extraDirs)) options.emit({ type: 'notice', id: `acp-dirs-${randomUUID().slice(0, 8)}`, level: 'warn', text: 'This agent does not say it can work in other folders: it was told only of its own.' });
      // Rewind or branch: fork the session up to the message that still counts. An agent that forks only from the end is
      // used only when nothing after that message is dropped.
      const forkAt = resume && rewind && rewind.keep !== null && (forks === 'message' || (forks === 'latest' && rewind.drop === null)) ? rewind.keep : null;
      let opened: Record<string, unknown>;
      if (resume && forkAt !== null) {
        const at = forks === 'message' ? { _meta: { jetbrains: { air: { fork: { version: 1, messageId: forkAt } } } } } : {};
        opened = obj(await peer.request('session/fork', { sessionId: resume, cwd: options.cwd, mcpServers, ...systemPrompt, ...at, ...extraDirs }, 60_000));
        sessionId = str(opened['sessionId']);
      } else if (resume && has(sessions['resume'])) {
        // Resume without replaying the conversation.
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
      // Read settings first, so the model is reported with the session and the choices are known before the page asks.
      settings = acpSettings(opened['configOptions']);
      othersAre(opened['configOptions']);
      const chosen = acpChosen(settings);
      // Offer the agent's modes with the current one. An agent that exposes modes only as a config option is switched
      // through that option.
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
        // Restore the conversation's last mode, or enter plan mode when the conversation plans first.
        const wanted = options.launch.plan && planMode() ? planMode() : options.launch.mode;
        if (wanted && wanted !== mode) {
          if (options.launch.plan && mode && !isPlanMode(mode)) beforePlan = mode;
          setMode(wanted);
        }
      }
      // Apply the user's model and effort where they differ from what the agent picked.
      setModel(options.launch.model, options.launch.effort);
      // Restore the conversation's other options, including ones chosen while no program ran.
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

    /** Runs a turn; it ends when `session/prompt` answers. */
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
              // Steer into the running turn. If the turn has already ended, the agent starts nothing. A refusal is reported and
              // leaves the turn running.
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
        // ACP expects a cancelling client to answer its pending permission requests as cancelled.
        settle();
      },
      answer(answer: AgentAnswer): void {
        const wait = asked.get(answer.requestId);
        if (!wait) return;
        asked.delete(answer.requestId);
        wait.resolve(translator.outcome(wait.params, answer, wait.choices));
        options.emit({ type: 'request-gone', id: answer.requestId });
      },
      // Mozel answers permission requests itself, so a new access level applies from the next request. Plan mode is the
      // agent's own mode where it has one: entered, then left for the previous mode.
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
      // Applied to the running session where the agent offers models as config options; otherwise nothing changes and no
      // restart is needed.
      setModel(model: string | null, effort: string | null): boolean {
        void boot.then(() => setModel(model, effort)).catch(() => undefined);
        return true;
      },
      // Sent once the session is open; the agent's answer confirms the value.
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

  /** ACP agents report commands and settings only inside a session, so the catalog holds only the version from the handshake. */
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
      void peer.request('initialize', ACP_CLIENT).then(
        (hello) => finish({ models: [], commands: [], modes: [], version: str(obj(obj(hello)['agentInfo'])['version']) || null }),
        () => finish(EMPTY_CATALOG),
      );
    });
  },
};
