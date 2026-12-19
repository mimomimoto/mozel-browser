// A project's dev server (Preview): the project's own script marked "Its dev server" (Scripts on the project's ⚙) is
// started from a conversation's bar in the conversation's folder, in a terminal of the folder kept behind; the first
// address on this machine it prints opens beside the conversation. A task's server is given the task's block of ports
// (PORT and MOZEL_PORT), so that two tasks do not meet. After each turn, the page it serves is checked in a view nobody
// sees (main/page-check.ts).

import { WebContentsView } from 'electron';
import type { EventChannel, EventPayloads, TerminalItem } from '../../shared/ipc.ts';
import type { IpcRouter } from '../ipc.ts';
import type { TaskManager } from '../tasks.ts';
import { type OwnScript, type PreviewState, taskEnvironment } from '../../shared/tasks.ts';
import type { AgentEngine } from '../agent/engine.ts';
import { localAddresses } from '../../shared/agent.ts';
import { stripAnsi } from '../../shared/ansi.ts';
import type { PtyManager } from '../pty.ts';
import { secureWebPreferences } from '../security.ts';
import { checkSession } from '../sessions.ts';
import { type PageCheck, type CheckedPage, problemLine, checkPage } from '../page-check.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';

/** What the previews need from bootstrap. */
export interface PreviewDeps {
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly openBeside: (itemId: string, url: string) => void;
  readonly pty: PtyManager;
  readonly endForGood: (sessionId: string) => void;
  readonly projectOf: (threadId: string) => string | null;
  readonly projectVars: (_folder: string, _who: string) => Promise<Record<string, string>>;
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly createTerminal: (presetId: string, options?: { cwd?: string | undefined; title?: string | undefined; command?: string | undefined; env?: Record<string, string>; background?: boolean }) => TerminalItem;
  readonly closeItem: (itemId: string) => void;
  readonly router: IpcRouter;
  previewsChanged: () => void;
  previewTurnEnded: (_threadId: string) => void;
}

/**
 * The previews' state and checks, the terminal output they listen to, and their IPC handlers.
 */
export function registerPreviewHandlers(deps: PreviewDeps) {
  const { settings, state, send, openBeside, pty, endForGood, projectOf, projectVars, agents, tasks, createTerminal, closeItem, router } = deps;
  const previews = new Map<string, { sessionId: string; url: string | null; carry: string }>();
  // After each turn of a conversation whose dev server serves, its page is checked in a view nobody sees
  // (main/page-check.ts): what it found stands by the conversation's field until the user sends it or puts it away.
  const pageChecks = new Map<string, PageCheck>();
  const checking = new Set<string>();
  const checkAgain = new Set<string>();
  // The views of the checks under way: held here, or the view (and its page with it) is collected while it loads.
  const checkViews = new Set<WebContentsView>();
  const openChecked = (url: string): CheckedPage => {
    const view = new WebContentsView({ webPreferences: { ...secureWebPreferences({ session: checkSession() }), backgroundThrottling: false } });
    checkViews.add(view);
    const contents = view.webContents;
    contents.setAudioMuted(true);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // It stays on the dev server: a page that moves elsewhere is not followed.
    const origin = new URL(url).origin;
    contents.on('will-navigate', (event, to) => {
      if (URL.canParse(to) && new URL(to).origin !== origin) event.preventDefault();
    });
    const heard: Record<'error' | 'failed' | 'gone', Array<(text: string) => void>> = { error: [], failed: [], gone: [] };
    contents.on('console-message', (details) => {
      if (details.level === 'error') for (const listener of heard.error) listener(problemLine(details.message, details.sourceId, details.lineNumber));
    });
    contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) for (const listener of heard.failed) listener(`${description} (${code})`);
    });
    contents.on('render-process-gone', (_event, details) => {
      for (const listener of heard.gone) listener(details.reason);
    });
    return {
      load: (address) => contents.loadURL(address),
      on: (event, listener) => void heard[event].push(listener),
      close: () => {
        checkViews.delete(view);
        if (!contents.isDestroyed()) contents.close();
      },
    };
  };
  const checkPreview = async (threadId: string): Promise<void> => {
    const url = previews.get(threadId)?.url;
    if (!url) return;
    if (checking.has(threadId)) {
      checkAgain.add(threadId);
      return;
    }
    checking.add(threadId);
    tellPreviews();
    try {
      const found = await checkPage(url, () => openChecked(url));
      if (previews.get(threadId)?.url === url) pageChecks.set(threadId, found);
    } finally {
      checking.delete(threadId);
      tellPreviews();
    }
    if (checkAgain.delete(threadId)) void checkPreview(threadId).catch(() => undefined);
  };
  // A check that could not be made (the view could not be made) leaves the last one as it was.
  deps.previewTurnEnded = (threadId) => void checkPreview(threadId).catch(() => undefined);
  const previewScriptOf = (threadId: string): OwnScript | null => {
    const root = projectOf(threadId);
    return root ? (settings.get().ownScripts.find((script) => script.also === 'preview' && script.root === root) ?? null) : null;
  };
  const previewStates = (): Record<string, PreviewState> => {
    const out: Record<string, PreviewState> = {};
    for (const line of agents.list()) {
      const script = previewScriptOf(line.id);
      const live = previews.get(line.id);
      if (!script && !live) continue;
      const check = live?.url ? pageChecks.get(line.id) : undefined;
      out[line.id] = { name: script?.name ?? 'Dev server', status: live ? (live.url ? 'serving' : 'starting') : 'off', url: live?.url ?? null, check: check && check.url === live?.url ? { at: check.at, problems: check.problems } : null, checking: checking.has(line.id) };
    }
    return out;
  };
  let previewsSent = '';
  const tellPreviews = (): void => {
    const now = previewStates();
    const text = JSON.stringify(now);
    if (text === previewsSent) return;
    previewsSent = text;
    send('previews:update', now);
  };
  deps.previewsChanged = tellPreviews;
  pty.on('output', (sessionId: string, data: string) => {
    for (const [threadId, live] of previews) {
      if (live.sessionId !== sessionId || live.url) continue;
      // An address may come in pieces, and in colours (Vite paints its port): read the plain text of the last lines.
      live.carry = (live.carry + stripAnsi(data)).slice(-4000);
      const found = localAddresses(live.carry)[0];
      if (!found) continue;
      live.url = found;
      live.carry = '';
      const tab = state.findAgentItem(threadId);
      if (tab) openBeside(tab.id, found);
      tellPreviews();
    }
  });
  pty.on('exited', (sessionId: string) => {
    for (const [threadId, live] of previews) {
      if (live.sessionId !== sessionId) continue;
      previews.delete(threadId);
      pageChecks.delete(threadId);
    }
    tellPreviews();
  });
  router.handle('agent:previews', () => {
    const now = previewStates();
    previewsSent = JSON.stringify(now);
    return now;
  });
  router.handle('agent:preview', async ({ threadId }) => {
    const tab = state.findAgentItem(threadId);
    if (!tab) return;
    const live = previews.get(threadId);
    // Pressed while it serves: its page again, beside the conversation.
    if (live) {
      if (live.url) openBeside(tab.id, live.url);
      return;
    }
    const script = previewScriptOf(threadId);
    if (!script) throw new Error('This project has no dev server: add one under Scripts in the project’s settings (⚙ on its row), as “Its dev server”');
    const task = tasks.ofThread(threadId);
    const project = await projectVars(task?.root ?? tab.cwd, script.name);
    // Pressed twice while its variables were read: one server.
    if (previews.has(threadId)) return;
    const env = { ...project, ...(task ? { ...taskEnvironment(task), ...(typeof task.port === 'number' ? { PORT: String(task.port) } : {}) } : {}) };
    const terminal = createTerminal('custom', { cwd: tab.cwd, title: script.name, command: script.command, env, background: true });
    const folder = state.folderOf(tab.id);
    if (folder) state.addToGroup(terminal.id, folder);
    previews.set(threadId, { sessionId: terminal.sessionId, url: null, carry: '' });
    tellPreviews();
  });
  router.handle('agent:preview-stop', async ({ threadId }) => {
    const live = previews.get(threadId);
    if (!live) return;
    previews.delete(threadId);
    tellPreviews();
    // The server is ended as at its prompt (^C), then its terminal goes with it (its words are kept nowhere else).
    await pty.interruptJob(live.sessionId);
    const terminal = Object.values(state.snapshot().items).find((item) => item.kind === 'terminal' && item.sessionId === live.sessionId);
    if (terminal) closeItem(terminal.id);
    else endForGood(live.sessionId);
    tellPreviews();
  });

}
