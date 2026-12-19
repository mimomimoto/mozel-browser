// Claude Code as the agent of a Mozel conversation: the user's own `claude` in print mode with stream-json
// on stdin and stdout. shared/agent-claude.ts holds the protocol; this file runs the process.

import { randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { ClaudeTranslator, claudeArgs, claudeLines, claudeMode, type ClaudeControl } from '../../shared/agent-claude.ts';
import { diffOfTexts, type AgentAccess, type AgentAnswer, type AgentCapabilities, type AgentCatalog, type OutputTail } from '../../shared/agent.ts';
import { readTail } from './behind.ts';
import { EMPTY_CATALOG, type AgentDriver, type AgentImage, type DriverSession, type DriverStart } from './driver.ts';
import { startLineProcess } from './line-process.ts';
import { UsageRules } from './usage-rules.ts';

/**
 * Variables a parent Claude Code session leaves in the environment (Mozel opened from a terminal inside a
 * session). A `claude` started with them takes itself for a child of that session. The user's own configuration
 * (`CLAUDE_CONFIG_DIR`, `ANTHROPIC_*`, provider switches) stays. The list is Zeron's
 * (crates/harness/src/process/owned.rs, MIT).
 */
const SESSION_MARKERS = [
  'CLAUDECODE',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'CLAUDE_AGENT_SDK_VERSION',
];

function claudeEnvironment(env: Record<string, string>): Record<string, string> {
  const out = { ...env };
  for (const key of SESSION_MARKERS) delete out[key];
  out['CLAUDE_CODE_ENTRYPOINT'] = 'mozel';
  // Without it a sub-agent's text and thinking never reach the stream, only its tool calls.
  out['CLAUDE_CODE_FORWARD_SUBAGENT_TEXT'] = '1';
  return out;
}

/** Files larger than this are not read to preview a full rewrite. */
const REWRITE_MAX_BYTES = 400_000;

/**
 * The current content of a file in the conversation's folder, to preview a full rewrite: '' for a file that does
 * not exist yet, null for one outside the folder, not a regular file, or too large. The path comes from the agent,
 * so nothing outside the folder is read.
 */
async function currentText(cwd: string, file: string): Promise<string | null> {
  try {
    const root = await realpath(cwd);
    const target = path.resolve(root, file);
    const real = await realpath(target).catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? target : null));
    // A new file's folder may not exist yet either: judge it by the path it would have.
    const inside = (candidate: string): boolean => candidate.startsWith(`${root}${path.sep}`);
    if (real === null || !(inside(real) || (real === target && inside(await realpath(path.dirname(target)).catch(() => target))))) return null;
    const info = await stat(real).catch(() => null);
    if (info === null) return '';
    if (!info.isFile() || info.size > REWRITE_MAX_BYTES) return null;
    const text = await readFile(real, 'utf8');
    return text.includes('\u0000') ? null : text;
  } catch {
    return null;
  }
}

const CAPABILITIES: AgentCapabilities = { steer: true, images: true, rewind: true, plan: true, access: ['supervised', 'accept-edits', 'auto', 'full'], refusalWords: true, fork: true };
/** How long the handshake may take before the catalog is given up. */
const CATALOG_TIMEOUT_MS = 20_000;

export const claudeDriver: AgentDriver = {
  id: 'claude',
  capabilities: CAPABILITIES,

  start(options: DriverStart): DriverSession {
    const translator = new ClaudeTranslator();
    let stopped = false;
    const launchedFull = options.launch.access === 'full';
    let model = options.launch.model;
    let effort = options.launch.effort;
    /** The access and plan mode last set, which an undone mode change returns to. */
    let leave = { access: options.launch.access, plan: options.launch.plan };
    const child = startLineProcess({
      program: options.program,
      // Rewound to before its first answer: there is no session to resume, so start a new one.
      args: [...options.args, ...claudeArgs({ ...options.launch, resume: options.launch.rewind && options.launch.rewind.keep === null ? null : options.launch.resume, resumeAt: options.launch.rewind?.keep ?? null })],
      cwd: options.cwd,
      env: claudeEnvironment(options.env),
      gentle: options.launch.gentle === true,
      // Handle lines in order: a request may wait for a file read, and nothing may overtake it.
      onLine: (frame) => {
        chain = chain.then(() => handle(frame)).catch((error: unknown) => console.warn('[agent] a line of Claude Code’s could not be handled:', error));
      },
      onExit: (_code, said) => {
        usage?.stop();
        chain = chain.then(() => {
          // Requests still waiting for an answer died with the program.
          for (const id of translator.waiting()) options.emit({ type: 'request-gone', id });
          if (!stopped) options.exited(said === '' ? null : said);
        });
      },
    });
    let chain: Promise<void> = Promise.resolve();
    const handle = async (frame: unknown): Promise<void> => {
      const step = translator.feed(frame, options.now());
      for (const line of step.write) child.write(line);
      if (step.catalog) {
        options.catalog(step.catalog);
        // Handshake done: ask for the plan's usage at once (no model runs for it).
        usage?.handshake();
      }
      for (const event of step.events) {
        if (event.type === 'usage') usage?.report(event.usage);
        else if (event.type === 'turn-ended') usage?.turnEnded();
        // A request to replace a whole file is shown as a diff against the current content.
        const rewrite = event.type === 'request' ? step.rewrites.find((entry) => entry.requestId === event.request.id) : undefined;
        if (rewrite && event.type === 'request' && event.request.kind === 'permission') {
          const before = await currentText(options.cwd, rewrite.path);
          options.emit({ type: 'request', request: { ...event.request, diff: before === null ? '' : diffOfTexts(before, rewrite.content) } });
        } else options.emit(event);
      }
    };
    const control = (what: ClaudeControl, line: (id: string) => string): void => {
      const id = `mozel_${what}_${randomUUID().slice(0, 8)}`;
      translator.expect(id, what);
      child.write(line(id));
    };
    // The plan's usage, asked of the program itself, which reads it with its own sign-in. Mozel reads no
    // credentials and calls no server for it. Timing follows main/agent/usage-rules.ts; in the keeper only
    // when Mozel says so (`usageByCaller`).
    const askUsageNow = (): boolean => {
      if (stopped || !translator.canAskUsage()) return false;
      control('usage', claudeLines.usage);
      return true;
    };
    const usage = options.usageByCaller === true ? null : new UsageRules(askUsageNow);
    control('initialize', (id) => claudeLines.initialize(id, options.launch.suggest));

    return {
      send(id: string, text: string, images: readonly AgentImage[], steer: boolean): void {
        if (!steer) translator.began();
        // Steering enters a running turn at its next step: "now" would break off a tool call in progress.
        child.write(claudeLines.user(id, text, images.map((image) => ({ mediaType: image.mediaType, data: image.data })), steer ? 'next' : null));
      },
      interrupt(): void {
        control('interrupt', claudeLines.interrupt);
      },
      answer(answer: AgentAnswer): void {
        const line = translator.answer(answer);
        if (line === null) return;
        child.write(line);
        options.emit({ type: 'request-gone', id: answer.requestId });
      },
      lastSentPermissions: () => translator.sentPermissions(),
      // Undoing a granted permission: removed rules go out as `removeRules` with the next permission answer (Claude
      // Code takes permission updates only there); a mode change is set back at once.
      forgetLeave(updates: unknown[]): boolean {
        translator.forget(updates);
        const mode = updates.map((one) => (one && typeof one === 'object' ? (one as Record<string, unknown>) : {})).find((one) => one['type'] === 'setMode' && one['destination'] === 'session');
        if (mode) control('mode', (id) => claudeLines.setMode(id, claudeMode(leave.access, leave.plan)));
        return true;
      },
      setAccess(access: AgentAccess, plan: boolean): boolean {
        // Full access works only in a program started with it.
        if (access === 'full' && !plan && !launchedFull) return false;
        control('mode', (id) => claudeLines.setMode(id, claudeMode(access, plan)));
        leave = { access, plan };
        return true;
      },
      setModel(nextModel: string | null, nextEffort: string | null): boolean {
        // Effort is fixed at start; the model can be switched in a running program.
        if (nextEffort !== effort) return false;
        if (nextModel !== model) control('model', (id) => claudeLines.setModel(id, nextModel));
        model = nextModel;
        effort = nextEffort;
        return true;
      },
      stop(): void {
        stopped = true;
        usage?.stop();
        child.kill();
      },
      askUsage: (press: boolean): boolean => usage?.opened(press) ?? false,
      askUsageNow,
      pid: () => child.pid,
      stopHelper(callId: string): boolean {
        const taskId = translator.helperTaskOf(callId);
        if (stopped || child.pid === null || taskId === null) return false;
        control('stop', (id) => claudeLines.stopTask(id, taskId));
        return true;
      },
      stopTask(taskId: string): boolean {
        if (stopped || child.pid === null) return false;
        control('stop', (id) => claudeLines.stopTask(id, taskId));
        return true;
      },
      taskOutput(taskId: string): Promise<OutputTail | null> {
        const file = translator.outputOf(taskId);
        return file === null ? Promise.resolve(null) : readTail(file);
      },
    };
  },

  catalog({ program, args, cwd, env }): Promise<AgentCatalog> {
    return new Promise((resolve) => {
      const translator = new ClaudeTranslator();
      let settled = false;
      const settle = (catalog: AgentCatalog): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill();
        resolve(catalog);
      };
      // No message is sent, so no model runs. The user's settings and MCP servers are left out so that listing
      // the catalog starts nothing of theirs.
      const child = startLineProcess({
        program,
        args: [...args, '--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--setting-sources', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence'],
        cwd,
        env: claudeEnvironment(env),
        onLine: (frame) => {
          const step = translator.feed(frame, Date.now());
          if (step.catalog) settle(step.catalog);
        },
        onExit: () => settle(EMPTY_CATALOG),
      });
      const timer = setTimeout(() => settle(EMPTY_CATALOG), CATALOG_TIMEOUT_MS);
      const id = `mozel_initialize_${randomUUID().slice(0, 8)}`;
      translator.expect(id, 'initialize');
      child.write(claudeLines.initialize(id));
    });
  },
};
