// IPC handlers of Mozel's tools for the hosts' agents (the bridge in the user's own settings of Claude Code and Codex),
// of schedules and drafts, of a task's archive, labels, restart and name, and of a task's work handed between its
// worktree and the project's folder.

import os from 'node:os';
import path from 'node:path';
import { clipboard } from 'electron';
import type { BridgeState, TerminalItem, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import type { IpcRouter } from '../ipc.ts';
import { destroyQuestion, type Question, type About } from '../../shared/ask.ts';
import type { TaskManager } from '../tasks.ts';
import type { Schedules } from '../schedules.ts';
import { bridgePaths, tilde } from '../mozel-bridge.ts';
import { withClaudeEntry, withCodexEntry, claudeLines, codexLines, SERVER_NAME, claudeEntry } from '../../shared/t3-door.ts';
import type { Task } from '../../shared/tasks.ts';
import { readFile, mkdir, copyFile, stat, writeFile, rename, rm } from 'node:fs/promises';
import { agentEnvironment } from '../agent/shell-env.ts';
import { changesAsPatch, applyPatch, checkoutHead } from '../handoff.ts';
import { existsSync } from 'node:fs';
import type { Drafts } from '../drafts.ts';
import type { DraftStarter } from '../quick-tasks.ts';
import type { PtyManager } from '../pty.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';

/** What these handlers need from bootstrap. */
export interface BridgeDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly pty: PtyManager;
  readonly tasks: TaskManager;
  readonly schedules: Schedules;
  readonly drafts: Drafts;
  readonly pickup: DraftStarter;
  readonly putAway: (taskId: string) => Promise<{ ok: boolean; message: string }>;
  readonly router: IpcRouter;
  readonly projectVars: (_folder: string, _who: string) => Promise<Record<string, string>>;
}

/**
 * Registers the bridge's, the schedules', the drafts' and the hand-offs' handlers.
 */
export function registerBridgeHandlers(deps: BridgeDeps) {
  const { userData, settings, state, send, confirmed, pty, tasks, schedules, drafts, pickup, putAway, router } = deps;
  // Mozel's tools for the agents of T3 Code and Orca: the bridge is registered in the
  // user's own settings of Claude Code and Codex, by the user, with the lines shown (Copy), or by Mozel on the press of
  // Write after a question that shows the change, with a copy of the file as it was beside it. No file of the user's is
  // written otherwise.
  const agentConfigFiles = async (): Promise<{ claude: string; codex: string }> => {
    const env = await agentEnvironment().catch(() => null);
    const named = (name: string): string => process.env[name] || env?.[name] || '';
    const claudeDir = named('CLAUDE_CONFIG_DIR');
    const codexHome = named('CODEX_HOME') || path.join(os.homedir(), '.codex');
    return { claude: claudeDir ? path.join(claudeDir, '.claude.json') : path.join(os.homedir(), '.claude.json'), codex: path.join(codexHome, 'config.toml') };
  };
  /** A file's text; null where there is none; undefined where it cannot be read. */
  const textOf = (file: string): Promise<string | null | undefined> => readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? null : undefined));
  const bridgeEntry = (to: 'claude' | 'codex', text: string | null | undefined, script: string): BridgeState['agents'][number]['entry'] => {
    if (text === undefined) return 'unreadable';
    try {
      return (to === 'claude' ? withClaudeEntry(text, script) : withCodexEntry(text, script)).change === 'same' ? 'ours' : 'none';
    } catch (error) {
      return error instanceof Error && error.message.includes('another program') ? 'other' : 'unreadable';
    }
  };
  const bridgeState = async (): Promise<BridgeState> => {
    const { script } = bridgePaths(userData);
    const files = await agentConfigFiles();
    return {
      on: settings.get().t3Browser,
      script: existsSync(script) ? tilde(script) : null,
      agents: [
        { id: 'claude', name: 'Claude Code', lines: claudeLines(script), file: tilde(files.claude), entry: bridgeEntry('claude', await textOf(files.claude), script) },
        { id: 'codex', name: 'Codex', lines: codexLines(script), file: tilde(files.codex), entry: bridgeEntry('codex', await textOf(files.codex), script) },
      ],
    };
  };
  router.handle('bridge:state', () => bridgeState());
  router.handle('bridge:copy', ({ to }) => {
    const { script } = bridgePaths(userData);
    void clipboard.writeText(to === 'claude' ? claudeLines(script) : codexLines(script));
    send('toast', { message: `The lines for ${to === 'claude' ? 'Claude Code' : 'Codex'} are on the clipboard` });
  });
  router.handle('bridge:write', async ({ to }) => {
    const { script } = bridgePaths(userData);
    if (!settings.get().t3Browser || !existsSync(script)) throw new Error('Turn on Mozel’s tools for agents first: Mozel writes its bridge then');
    const name = to === 'claude' ? 'Claude Code' : 'Codex';
    const file = (await agentConfigFiles())[to];
    const before = await textOf(file);
    if (before === undefined) throw new Error(`${tilde(file)} cannot be read: nothing was changed`);
    const made = to === 'claude' ? withClaudeEntry(before, script) : withCodexEntry(before, script);
    if (made.change === 'same') {
      send('toast', { message: `${name} has Mozel’s tools already` });
      return bridgeState();
    }
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
    const backup = `${file}.before-mozel-${stamp}`;
    const yes = await confirmed(
      {
        kind: 'guard',
        raised: 'you',
        icon: 'file',
        title: [`Add Mozel’s tools to ${name}?`],
        detail: [
          `Mozel ${made.change === 'replaced' ? 'puts this in place of its older entry' : 'adds this'} in ${tilde(file)}${before === null ? ', a new file' : `, and keeps the file as it is now beside it, as ${path.basename(backup)}`}:`,
          to === 'claude' ? `"mcpServers": { "${SERVER_NAME}": ${JSON.stringify(claudeEntry(script))} }` : codexLines(script).trim(),
          'Nothing else in the file changes. Start a new chat in T3 Code or Orca for its agents to see the tools.',
        ],
        note: null,
        remember: null,
        actions: [
          { id: 'cancel', label: 'Cancel', role: 'out' },
          { id: 'write', label: made.change === 'replaced' ? 'Replace' : 'Add', role: 'go' },
        ],
        start: 'out',
      },
      { at: 'window' },
    );
    if (!yes) return bridgeState();
    // Read again: what the agent wrote meanwhile is kept, and the change is made to that.
    const now = await textOf(file);
    if (now === undefined) throw new Error(`${tilde(file)} cannot be read: nothing was changed`);
    const next = to === 'claude' ? withClaudeEntry(now, script) : withCodexEntry(now, script);
    await mkdir(path.dirname(file), { recursive: true });
    if (now !== null) await copyFile(file, backup);
    const mode = now === null ? 0o600 : ((await stat(file)).mode & 0o777);
    const temporary = `${file}.${process.pid}.mozel.tmp`;
    await writeFile(temporary, next.text, { mode });
    await rename(temporary, file);
    send('toast', { message: `Written into ${tilde(file)}: start a new session in T3 Code for its agents to see Mozel’s tools` });
    return bridgeState();
  });
  router.handle('schedule:list', () => schedules.views());
  router.handle('schedule:remove', ({ id }) => schedules.remove(id));
  router.handle('schedule:run', ({ id }) => schedules.runNow(id));
  router.handle('task:archive', ({ taskId }) => putAway(taskId));
  router.handle('task:labels', ({ taskId, labels }) => tasks.setLabels(taskId, labels));
  router.handle('task:stage', ({ taskId, stage }) => tasks.setStage(taskId, stage));
  // Tasks kept for later: in their project's folder of the sidebar until started or taken out.
  router.handle('draft:list', () => drafts.all());
  router.handle('draft:add', async ({ prompt, presetId, folder, why }) => {
    if (!path.isAbsolute(folder) || !(await stat(folder).then((facts) => facts.isDirectory(), () => false))) throw new Error('That folder is not there');
    if (!settings.presets().some((preset) => preset.id === presetId)) throw new Error('That agent is not there any more');
    const made = drafts.add({ prompt, presetId, folder, why });
    return { id: made.id };
  });
  router.handle('draft:remove', ({ id }) => drafts.remove(id));
  // Quick tasks: a kept task started by the user's press (what went wrong before is forgotten; it is tried once).
  router.handle('quick:start', async ({ id }) => {
    if (!drafts.get(id)) throw new Error('That task is not kept any more');
    drafts.clearError(id);
    await pickup.startOne(id);
    const left = drafts.get(id);
    if (left?.error) throw new Error(left.error);
  });
  // Work handed between a task's worktree and the project's folder, without a merge (Codex's Hand off): the task's work
  // goes into the folder to be tried there and comes out again; what the user changed there goes into the task.
  const handoffs = path.join(userData, 'handoffs');
  const handTask = (taskId: string): Task => {
    const task = tasks.get(taskId);
    if (!task?.branch || !task.repository || task.phase !== 'ready') throw new Error('Only a task in a worktree of its own hands its work over');
    return task;
  };
  router.handle('task:hand-to-folder', async ({ taskId }) => {
    const task = handTask(taskId);
    if (task.handed) return { ok: false, message: 'Its work is in your folder already' };
    const against = (await tasks.changes(taskId, true))?.against;
    const patch = against ? await changesAsPatch(task.folder, against) : null;
    if (patch === null) return { ok: false, message: 'Git could not read what the task changed' };
    if (patch === '') return { ok: false, message: 'The task has changed nothing to hand over' };
    await mkdir(handoffs, { recursive: true, mode: 0o700 });
    const file = path.join(handoffs, `${taskId}.patch`);
    await writeFile(file, patch, { mode: 0o600 });
    if (!(await applyPatch(task.root, file))) return { ok: false, message: `It does not go into ${path.basename(task.root)} as it stands: a file there differs where the task changed it. Bring ${task.base ?? 'the base'} into the task, or commit or put aside your own changes there.` };
    tasks.setHanded(taskId, Date.now());
    return { ok: true, message: `Its work is in ${path.basename(task.root)} now, not committed: try it there` };
  });
  router.handle('task:take-from-folder', async ({ taskId }) => {
    const task = handTask(taskId);
    const file = path.join(handoffs, `${taskId}.patch`);
    if (!task.handed || !existsSync(file)) return { ok: false, message: 'Its work is not in your folder' };
    if (!(await applyPatch(task.root, file, true))) return { ok: false, message: 'The files it went into were changed since: it cannot be taken out as it went in. Take it out by hand there, or keep it.' };
    tasks.setHanded(taskId, null);
    await rm(file, { force: true });
    return { ok: true, message: `Its work is out of ${path.basename(task.root)} again` };
  });
  router.handle('task:bring-from-folder', async ({ taskId }) => {
    const task = handTask(taskId);
    if (task.handed) return { ok: false, message: 'The task’s own work is in your folder: take it out first' };
    const head = await checkoutHead(task.root);
    const patch = head ? await changesAsPatch(task.root, head) : null;
    if (patch === null) return { ok: false, message: 'Git could not read your folder' };
    if (patch === '') return { ok: false, message: `Nothing in ${path.basename(task.root)} that is not committed` };
    await mkdir(handoffs, { recursive: true, mode: 0o700 });
    const file = path.join(handoffs, `${taskId}-in.patch`);
    await writeFile(file, patch, { mode: 0o600 });
    const ok = await applyPatch(task.folder, file);
    await rm(file, { force: true });
    return ok ? { ok: true, message: `What you changed in ${path.basename(task.root)} is in the task too; your folder keeps it` } : { ok: false, message: 'It does not go into the task as it stands: the task changed the same lines' };
  });
  // A race (the same words, several agents): this task's work is kept, and the others are put away, asked first once.
  router.handle('task:keep-from-race', async ({ taskId }) => {
    const kept = tasks.get(taskId);
    if (!kept?.race) return { ok: false, message: 'That task was not given its words with others' };
    const others = tasks.list().filter((task) => task.race === kept.race && task.id !== kept.id && task.archivedAt === null);
    if (others.length === 0) return { ok: true, message: '' };
    const name = (task: { presetId: string }): string => settings.presets().find((preset) => preset.id === task.presetId)?.name ?? 'Its agent';
    const yes = await confirmed(
      destroyQuestion({
        icon: 'trash',
        title: `Keep ${name(kept)}’s work and put ${others.length === 1 ? `${name(others[0]!)}’s` : `the other ${others.length}`} away?`,
        detail: `${others.map(name).join(', ')}: their agents end, their tabs close and their worktrees are removed, with what is only on their branches.`,
        deed: 'Keep This One',
      }),
      { at: 'window' },
    );
    if (!yes) return { ok: false, message: '' };
    for (const other of others) await tasks.archive(other.id, true);
    return { ok: true, message: `Kept ${name(kept)}’s work` };
  });
  router.handle('task:restart', async ({ taskId }) => {
    const task = tasks.get(taskId);
    tasks.restart(taskId, task ? await deps.projectVars(task.root, 'the task’s agent') : {});
  });
  router.handle('task:rename', ({ taskId, title }) => {
    tasks.rename(taskId, title);
    const task = tasks.get(taskId);
    const session = task?.sessionId ? pty.get(task.sessionId) : undefined;
    if (!task || !session) return;
    pty.rename(session.id, task.title);
    const tab = state.findTerminalItem(session.id);
    if (tab) state.updateItem<TerminalItem>(tab.id, { title: task.title });
  });

}
