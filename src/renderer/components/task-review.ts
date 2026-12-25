// TaskReview, the drawer beside the stage for the task in front (components/tasks.ts holds the desk): what the task
// changed since it started, read file by file or one commit or turn at a time, and what can be done with it (commit,
// merge, push, a pull request, archive). The agent stays on the stage meanwhile. Opened from a turn, it shows that
// turn's changes. In its own window (renderer/review-window.ts) it keeps the task it was opened for.
//
// It redraws only what changed: fields the user types into (the name, a commit message, a pull request's words) are made
// once and never taken out of the page.
//
// This module keeps the task shown, what it changed (its files and the diff), its head and the actions. Its other parts
// are modules of their own: the Git panel's head and tabs (review-git-head.ts), the tools above the files
// (review-tools.ts), the guide and a review's findings (review-guide.ts, review-findings.ts), comments on lines
// (review-line-comments.ts) and the pull request (review-pull-request.ts).

import type { ThreadSummary } from '../../shared/agent.ts';
import type { AgentPreset, PtySessionInfo } from '../../shared/ipc.ts';
import { numberedDiffLines, taskStatus, type Task, type TaskChanges, type TaskCommit, type TaskFile, type TaskStatus } from '../../shared/tasks.ts';
import { rowNumbers, splitRows } from '../../shared/diff-view.ts';
import { colourRows } from './diff-colours.ts';
import { api, errorWords } from '../lib/api.ts';
import { clear, h, icon, shortenPath, type IconName } from '../lib/dom.ts';
import { FieldsOf } from '../lib/fields-of.ts';
import { taskOfItem, taskStateIn, type UiState } from '../store.ts';
import { confirmed } from '../lib/ask.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import { projectNameFrom } from '../../shared/repos.ts';
import type { CommitPick } from './commit-threads.ts';
import { whenWords } from '../lib/when-words.ts';
import { hosted, ofOrca } from './review-hosts.ts';
import { ReviewFindings } from './review-findings.ts';
import { ReviewGitHead } from './review-git-head.ts';
import { ReviewGuide } from './review-guide.ts';
import { LineComments } from './review-line-comments.ts';
import { ReviewPullRequest } from './review-pull-request.ts';
import { ReviewTools } from './review-tools.ts';

interface ReviewDeps {
  report: (message: unknown) => void;
  homeDir: () => string | undefined;
  /** Brings a tab to the front. */
  activate: (itemId: string) => void;
  /** Words for a conversation's field: its tab comes forward with them in the field, to send or edit. */
  comment: (itemId: string, text: string) => void;
  newTask: () => void;
  close: () => void;
  /** In its own window (renderer/review-window.ts): only the task it was opened for, whatever tab is in front. */
  solo?: boolean;
  /** Opens the shown task's review in its own window (offered by the drawer, not by that window). */
  popOut?: (taskId: string) => void;
  /** The History tab's commits and the score: a commit chosen there, or hovered. */
  history?: { chose: (pick: CommitPick | null, animate: boolean) => void; peek: (pick: CommitPick | null) => void };
}


/** How often the task's changes are reread while the drawer is open. */
const REFRESH_MS = 4_000;

export class TaskReview {
  readonly deps: ReviewDeps;
  private readonly bodyEl = h('div', { class: 'task-review-body' });
  private readonly emptyEl = h('div', { class: 'task-empty' });
  /** The task's name as a field, so it can be renamed in place (its tab follows). */
  private readonly titleEl = h('input', { class: 'task-title', type: 'text', spellcheck: false, attrs: { 'aria-label': 'The task’s name', maxlength: '72' } });
  private readonly metaEl = h('p', { class: 'task-meta' });
  /** The issue it was started from, as a way back to it (opens as a tab). */
  private readonly issueEl = h('button', {
    class: 'btn sm ghost task-from-issue',
    type: 'button',
    hidden: true,
    on: {
      click: () => {
        const issue = this.row?.task.issue;
        if (issue) void api.invoke('item:open-url', { input: issue.url, background: false }).catch((error: unknown) => this.deps.report(error));
      },
    },
  });
  private readonly statusEl = h('span', { class: 'task-status' });
  private readonly tabBtn = h('button', { class: 'btn sm ghost task-tab', type: 'button' });
  private readonly noteEl = h('p', { class: 'task-note' });
  /** Tasks given the same words by other agents (a race): side by side, one to keep. */
  private readonly raceEl = h('section', { class: 'task-race', hidden: true, attrs: { 'aria-label': 'The same words, given to other agents too' } });
  /** A quick chat's way to its own project: a name, its folder, and the press. Made once, so a redraw never loses what was typed. */
  private readonly promoteName = h('input', { class: 'task-promote-name', type: 'text', spellcheck: false, attrs: { 'aria-label': 'The new project’s name', maxlength: '100' } });
  private readonly promoteInto = h('button', { class: 'btn sm ghost task-promote-into', type: 'button', title: 'The folder the project goes into' });
  private readonly promoteGo = h('button', { class: 'btn sm primary task-promote-go', type: 'button' }, 'Make Project');
  private readonly promoteSays = h('p', { class: 'task-promote-says', hidden: true, attrs: { role: 'status' } });
  private readonly promoteEl = h('section', { class: 'task-promote', hidden: true, attrs: { 'aria-label': 'Make it a project' } });
  private promoteFor: string | null = null;
  private promoteParent: string | null = null;
  private promoting = false;
  /** Where quick chats have their folders (a task whose project is this folder has none of its own yet). */
  private scratchDir: string | null = null;
  readonly filesEl = h('div', { class: 'task-files' });
  readonly diffEl = h('pre', { class: 'task-diff', attrs: { 'aria-label': 'What changed in the file' } });
  /** How a diff is shown (kept in Settings): side by side; whitespace-only changes left out. */
  private look = { split: false, ignoreSpace: false };
  /** Which changes are listed: everything the task changed (null sha), or one of its commits. */
  scope: { taskId: string; sha: string | null } | null = null;
  commits: { taskId: string; head: string; list: TaskCommit[] | null } | null = null;
  /** The shown file's bar: its path, Viewed, one or two columns, whitespace. */
  private readonly diffHeadEl = h('div', { class: 'task-diff-head', hidden: true });
  /** The shown diff's lines with their numbers; and those picked for a comment (from and to, in that list). */
  diffRows: ReturnType<typeof numberedDiffLines> = [];
  readonly messageEl = h('input', { class: 'task-message', type: 'text', placeholder: 'Commit message', spellcheck: false, attrs: { 'aria-label': 'Commit message' } });
  /** Each task's own commit message in that field. */
  private readonly messages = new FieldsOf(this.messageEl);
  private readonly actionsEl = h('div', { class: 'task-actions' });
  /** Trying its work in the project's own folder and back; bringing the folder's own changes into the task. */
  private readonly handEl = h('div', { class: 'task-hand', hidden: true });
  /** Files left out of the commit being made (the boxes beside the files while committing). */
  private readonly leftOut = new Set<string>();
  open = false;
  private timer: number | null = null;
  last: UiState | null = null;
  /** The task shown: the one whose tab is in front, else the last one shown. */
  taskId: string | null = null;
  row: { task: Task; session: PtySessionInfo | null; thread: ThreadSummary | null; status: TaskStatus; front: boolean } | null = null;
  /** One turn of the task's conversation is being read instead of everything the task changed. */
  turn: { threadId: string; turnId: string; files: Array<{ path: string; status: string }> | null } | null = null;
  changes: { taskId: string; value: TaskChanges | null; said: string } | null = null;
  /** The file shown; `head` while a commit is being made: its diff since the branch's last commit, what the commit would take. */
  diff: { taskId: string; path: string; untracked: boolean; text: string | null; sha?: string; head?: boolean } | null = null;
  /** While a commit is being made: the hunks of a file left out of it, by hunk header. */
  private readonly leftOutHunks = new Map<string, Set<string>>();
  busy: string | null = null;
  committing = false;
  private presets: AgentPreset[] = [];
  drawn = { head: '', files: '', diff: '', actions: '', pull: '', guide: '', tools: '', diffHead: '', findings: '', race: '', hand: '', sync: '', tabs: '', fallback: '' };

  /** The parts it is drawn from, each with what it keeps of the task shown. */
  private readonly gitHead: ReviewGitHead;
  readonly pullRequest: ReviewPullRequest;
  private readonly lineComments: LineComments;
  private readonly reviewGuide: ReviewGuide;
  private readonly reviewFindings: ReviewFindings;
  readonly tools: ReviewTools;

  constructor(root: HTMLElement, deps: ReviewDeps) {
    this.deps = deps;
    this.gitHead = new ReviewGitHead(this);
    this.pullRequest = new ReviewPullRequest(this);
    this.lineComments = new LineComments(this);
    this.reviewGuide = new ReviewGuide(this);
    this.reviewFindings = new ReviewFindings(this);
    this.tools = new ReviewTools(this);
    root.classList.add('task-review');
    root.classList.toggle('solo', deps.solo === true);
    const popOut = deps.popOut;
    const windowBtn = popOut
      ? h('button', { class: 'iconbtn sm task-window', type: 'button', title: 'Open in New Window', attrs: { 'aria-label': 'Open the review in a new window' }, on: { click: () => this.taskId && popOut(this.taskId) } }, icon('external', 12))
      : null;
    this.gitHead.changesEl.append(this.raceEl, this.promoteEl, this.tools.toolsEl, this.filesEl, this.reviewGuide.guideEl, this.reviewFindings.findingsEl, this.diffHeadEl, this.diffEl, this.lineComments.commentEl);
    this.bodyEl.append(
      h('header', { class: 'task-head' + (windowBtn ? ' has-window' : '') }, windowBtn, this.titleEl, this.metaEl, this.gitHead.syncEl, this.issueEl, h('p', { class: 'task-state' }, this.statusEl, this.tabBtn), this.noteEl),
      this.pullRequest.pullEl,
      this.gitHead.tabsEl,
      this.gitHead.changesEl,
      this.gitHead.historyEl,
      h('footer', { class: 'task-foot' }, this.messageEl, this.handEl, this.actionsEl),
    );
    this.emptyEl.append(h('p', {}, 'The tab in front is not a task.'), h('button', { class: 'btn sm', type: 'button', on: { click: () => this.deps.newTask() } }, icon('plus', 13), 'New Task'));
    root.append(this.bodyEl, this.emptyEl);

    // Lines of the diff are picked for a comment by a press, or with the keyboard (below).
    this.diffEl.addEventListener('click', (event) => this.lineComments.pickLine(event));
    this.promoteEl.append(
      h('p', { class: 'task-promote-what' }, icon('folderPlus', 14), h('span', {}, 'No project: it works in a folder of Mozel’s. As a project of its own, what it made can be committed, branched and reviewed.')),
      h('div', { class: 'task-promote-row' }, this.promoteName, this.promoteInto, this.promoteGo),
      this.promoteSays,
    );
    this.promoteName.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        void this.promote();
      }
    });
    this.promoteGo.addEventListener('click', () => void this.promote());
    this.promoteInto.addEventListener('click', () => {
      void api.invoke('agent:pick-cwd').then(({ path: chosen }) => {
        if (chosen) this.promoteParent = chosen;
        this.drawPromote();
      }, this.deps.report);
    });
    // A guide was written or failed: reread it for the front task.
    api.on('guide:update', ({ taskId }) => {
      if (taskId === this.taskId) this.reviewGuide.askGuide();
    });
    // A review began, ended or was marked: reread it for the front task.
    api.on('review:update', ({ taskId }) => {
      if (taskId === this.taskId) this.reviewFindings.askFindings();
    });
    // The conversation's host reports its branch, working tree or pull request moved (a commit, push or merge in T3 Code's
    // own client): reread now, not at the next tick.
    api.on('task:t3-vcs', ({ taskId }) => {
      if (taskId !== this.taskId || !this.open) return;
      this.refresh(true);
      this.pullRequest.askPull();
    });
    this.diffEl.addEventListener('keydown', (event) => this.lineComments.diffKey(event));
    // A new name applies on blur or Enter; Escape restores the old one.
    this.titleEl.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        this.titleEl.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.titleEl.value = this.row?.task.title ?? '';
        this.titleEl.blur();
      }
    });
    this.titleEl.addEventListener('change', () => {
      const task = this.row?.task;
      const title = this.titleEl.value.trim();
      if (!task || title === '' || title === task.title) {
        this.titleEl.value = task?.title ?? '';
        return;
      }
      api.invoke('task:rename', { taskId: task.id, title }).catch((error: unknown) => this.deps.report(error));
    });
    this.tabBtn.addEventListener('click', () => {
      const row = this.row;
      if (!row) return;
      // A gone agent is restarted in its tab; a tab not in front is brought there.
      if (!this.agentThere(row)) api.invoke('task:restart', { taskId: row.task.id }).catch((error: unknown) => this.deps.report(error));
      else if (row.task.tabId) this.deps.activate(row.task.tabId);
    });
    this.messageEl.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        void this.commit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.committing = false;
        this.draw();
      }
    });
    // Escape inside the drawer closes it, as in every drawer (a field restores its own words first).
    root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
        event.preventDefault();
        this.deps.close();
      }
    });
  }

  /** The drawer has just opened: read the task's changes, and reread them while it stays open. */
  opened(): void {
    this.open = true;
    if (this.scratchDir === null)
      void api.invoke('task:context', {}).then((context) => {
        this.scratchDir = context.scratch;
        this.draw();
      }, () => undefined);
    void api
      .invoke('agent:presets')
      .then((presets) => {
        this.presets = presets;
        this.draw();
      })
      .catch(() => undefined);
    this.refresh(true);
    if (this.timer === null) this.timer = window.setInterval(() => this.refresh(false), REFRESH_MS);
  }

  closed(): void {
    this.open = false;
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    this.gitHead.history?.setShown(false);
  }

  // ----- the two tabs: Changes and History -----

  shownTab(): 'changes' | 'history' {
    return this.gitHead.shownTab();
  }

  /** Shows one of the two tabs, from outside (the branch chip's two parts). */
  showTab(tab: 'changes' | 'history'): void {
    this.gitHead.showTab(tab);
  }

  /** A commit chosen on the score: the task's History shows it (its tab is made first when not there yet). */
  pickCommit(taskId: string, sha: string): void {
    this.gitHead.pickCommit(taskId, sha);
  }

  /** Shows this task whatever tab is in front (its tab's menu asked). */
  show(taskId: string): void {
    if (taskId !== this.taskId) this.tools.forgetReading();
    this.taskId = taskId;
    this.diff = null;
    this.turn = null;
    this.committing = false;
    this.pullRequest.leave();
    if (this.last) this.render(this.last);
    this.refresh(true);
  }

  // ----- a quick chat made a project -----

  /** A task without its own project: its folder is Mozel's quick-chat folder. */
  isQuick(task: Task): boolean {
    return this.scratchDir !== null && task.root === this.scratchDir && !task.repository;
  }

  /** The row that makes a quick chat a project: shown for such a task only, its name prefilled from the task's title. */
  private drawPromote(): void {
    const task = this.row?.task;
    const quick = task !== undefined && this.isQuick(task);
    this.promoteEl.hidden = !quick;
    if (!quick) return;
    if (this.promoteFor !== task.id) {
      this.promoteFor = task.id;
      this.promoteName.value = projectNameFrom(task.title);
      this.promoteSays.hidden = true;
    }
    this.promoteParent ??= this.deps.homeDir() ?? null;
    clear(this.promoteInto);
    this.promoteInto.append(icon('folder', 12), h('span', {}, this.promoteParent ? `into ${shortenPath(this.promoteParent, this.deps.homeDir())}` : 'Choose where…'));
    this.promoteGo.disabled = this.promoting || this.promoteParent === null;
    this.promoteGo.textContent = this.promoting ? 'Making…' : 'Make Project';
  }

  /** Moves the quick chat's folder to a project of the given name in the chosen folder; its conversation continues there. */
  private async promote(): Promise<void> {
    const task = this.row?.task;
    const parent = this.promoteParent;
    if (!task || parent === null || this.promoting) return;
    this.promoting = true;
    this.drawPromote();
    try {
      await api.invoke('task:promote', { taskId: task.id, name: this.promoteName.value, parent });
      this.promoteSays.hidden = true;
      // Read what it made as soon as the list shows it under a project.
      window.setTimeout(() => this.refresh(true), 300);
    } catch (error) {
      this.promoteSays.textContent = errorWords(error);
      this.promoteSays.hidden = false;
    } finally {
      this.promoting = false;
      this.drawPromote();
    }
  }

  /** Shows what one turn of a conversation changed (pressed from the count under that turn). */
  showTurn(taskId: string | null, threadId: string, turnId: string): void {
    if (taskId) this.taskId = taskId;
    this.gitHead.tab = 'changes';
    this.diff = null;
    this.committing = false;
    this.turn = { threadId, turnId, files: null };
    if (this.last) this.render(this.last);
    // Read the whole task too: where it stands and what can be done with it.
    this.refresh(true);
    void api
      .invoke('agent:turn-files', { threadId, turnId })
      .then((files) => {
        if (this.turn?.turnId !== turnId) return;
        this.turn = { threadId, turnId, files };
        this.draw();
        const first = files[0];
        if (first) void this.loadTurnDiff(first.path);
      })
      .catch((error: unknown) => this.deps.report(error));
  }

  private async loadTurnDiff(path: string): Promise<void> {
    const turn = this.turn;
    const taskId = this.taskId;
    if (!turn || !taskId) return;
    this.diff = { taskId, path, untracked: false, text: null };
    this.draw();
    try {
      const { diff } = await api.invoke('agent:turn-diff', { threadId: turn.threadId, turnId: turn.turnId, path });
      if (this.turn === turn && this.diff?.path === path) this.diff = { taskId, path, untracked: false, text: diff };
    } catch (error) {
      this.deps.report(error);
    }
    this.draw();
  }

  focus(): void {
    (this.filesEl.querySelector<HTMLElement>('.task-file') ?? this.actionsEl.querySelector<HTMLElement>('button:not([disabled])') ?? this.titleEl).focus({ preventScroll: true });
  }

  render(state: UiState): void {
    this.last = state;
    const snap = state.snapshot;
    const space = snap?.spaces.find((s) => s.id === snap.activeSpaceId);
    const active = space?.activeItemId ? snap?.items[space.activeItemId] : undefined;
    const front = taskOfItem(state.tasks, active);
    // The front task is the one shown; with another kind of tab in front the last one stays. A review in its own window
    // keeps the task it was opened for.
    if (front && front.id !== this.taskId && this.deps.solo !== true) {
      this.taskId = front.id;
      this.diff = null;
      this.turn = null;
      this.tools.forgetReading();
      this.committing = false;
      this.pullRequest.leave();
      if (this.open) this.refresh(true);
    }
    const task = state.tasks.find((candidate) => candidate.id === this.taskId) ?? null;
    if (!task) this.taskId = null;
    // Shown anew: what its row was drawn from stands until the review's own reading is there.
    const known = task ? state.taskChanges[task.id] : undefined;
    if (task && known && this.changes?.taskId !== task.id) this.changes = { taskId: task.id, value: known, said: JSON.stringify(known) };
    const before = this.row?.task.id === task?.id ? this.row?.status.kind : undefined;
    if (task) {
      const session = task.sessionId ? (state.sessions.find((s) => s.id === task.sessionId) ?? null) : null;
      const thread = task.threadId ? (state.threads.find((t) => t.id === task.threadId) ?? null) : null;
      // Until the review has read the changes itself, use what the sidebar's mark was made from, so both agree from the start.
      const changes = this.changes?.taskId === task.id ? this.changes.value : state.taskChanges[task.id];
      this.row = { task, session, thread, status: taskStatus(task, session, changes, session !== null && state.attention.includes(session.id), thread), front: front?.id === task.id };
      // An agent that just stopped may have changed something: read now, not at the next tick.
      if (this.open && before === 'working' && this.row.status.kind !== 'working') this.refresh(true);
    } else this.row = null;
    this.draw();
  }

  /** A conversation can always be continued; an agent in a terminal is there while its program holds the terminal. */
  private agentThere(row: { task: Task; session: PtySessionInfo | null }): boolean {
    if (row.task.threadId) return true;
    const session = row.session;
    return session !== null && session.status !== 'exited' && !(session.ai === null && session.status === 'idle');
  }

  // ----- what the task changed -----

  refresh(fresh: boolean): void {
    const taskId = this.taskId;
    const task = this.last?.tasks.find((candidate) => candidate.id === taskId);
    if (!taskId || !task || task.phase !== 'ready' || !task.repository) return;
    void api
      .invoke('task:changes', { taskId, fresh })
      .then((value) => {
        if (this.taskId !== taskId) return;
        const said = JSON.stringify(value);
        if (this.changes?.taskId === taskId && this.changes.said === said) return;
        const moved = this.changes?.taskId === taskId;
        this.changes = { taskId, value, said };
        // The changes moved on: recheck whether its guide and review are stale.
        if (moved) {
          this.reviewGuide.askGuide();
          this.reviewFindings.askFindings();
        }
        // The shown file may have changed again, or be gone. (A turn's own diff does not change.)
        if (this.diff?.taskId === taskId && !this.turn && !this.diff.sha) {
          const still = value?.files.find((file) => file.path === this.diff!.path);
          if (still) void this.loadDiff(taskId, still.path, still.untracked);
          else this.diff = null;
        }
        if (this.last) this.render(this.last);
      })
      .catch(() => undefined); // the task was removed while being asked about
  }

  async loadDiff(taskId: string, path: string, untracked: boolean): Promise<void> {
    // While committing: exactly what the commit would take (whitespace shown), so each change can be left out.
    const head = this.committing && !untracked;
    if (this.diff?.taskId !== taskId || this.diff.path !== path || (this.diff.head === true) !== head) this.diff = { taskId, path, untracked, text: null, ...(head ? { head } : {}) };
    this.draw();
    try {
      const { diff } = await api.invoke('task:diff', { taskId, path, untracked, ignoreSpace: head ? false : this.look.ignoreSpace, ...(head ? { sinceHead: true } : {}) });
      if (this.diff?.taskId === taskId && this.diff.path === path && (this.diff.head === true) === head) this.diff = { taskId, path, untracked, text: diff, ...(head ? { head } : {}) };
    } catch (error) {
      this.deps.report(error);
    }
    this.draw();
  }

  // ----- actions -----

  async act(what: string, run: () => Promise<{ ok: boolean; message: string }>): Promise<boolean> {
    if (this.busy !== null) return false;
    this.busy = what;
    this.draw();
    let ok = false;
    try {
      const result = await run();
      ok = result.ok;
      if (result.message) this.deps.report(result.message);
    } catch (error) {
      this.deps.report(error);
    }
    this.busy = null;
    this.refresh(true);
    this.draw();
    return ok;
  }

  /** Reverts the task's change to one file, asking first (what the agent wrote there is gone from the worktree). */
  private async takeBackFile(taskId: string, file: string, anchor: HTMLElement): Promise<void> {
    const yes = await confirmed(destroyQuestion({ icon: 'history', title: `Take back the task’s change to ${file}?`, detail: 'The file goes back to how it was when the task began. It is not committed until the next commit.', deed: 'Take It Back' }), () => anchor);
    if (!yes) return;
    if (await this.act('back', () => api.invoke('task:take-back-file', { taskId, path: file }))) this.refresh(true);
  }

  /** Reverts one change (hunk) of a file, asking first as for a file. */
  private async takeBackHunk(taskId: string, file: string, header: string, anchor: HTMLElement): Promise<void> {
    const at = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(header)?.[1];
    const yes = await confirmed(destroyQuestion({ icon: 'history', title: `Take back this change to ${file}${at ? ` at line ${at}` : ''}?`, detail: 'Its lines go back to how they were when the task began; the rest of the file stays. It is not committed until the next commit.', deed: 'Take It Back' }), () => anchor);
    if (!yes) return;
    if (await this.act('back', () => api.invoke('task:take-back-hunk', { taskId, path: file, hunk: header }))) {
      this.refresh(true);
      if (this.diff?.taskId === taskId && this.diff.path === file) void this.loadDiff(taskId, file, false);
    }
  }

  private async commit(): Promise<void> {
    const task = this.row?.task;
    if (!task || !this.committing) return;
    const message = this.messageEl.value;
    // Files left out stay as they are; the others are committed.
    const changed = this.changes?.taskId === task.id ? (this.changes.value?.files ?? []) : [];
    // A file with some changes left out is committed in part: all its changes but those (as shown since the branch's last commit).
    const partial = [...this.leftOutHunks].filter(([file, heads]) => heads.size > 0 && !this.leftOut.has(file) && changed.some((entry) => entry.path === file && !entry.untracked)).map(([file, heads]) => ({ path: file, leave: [...heads] }));
    const files = this.leftOut.size > 0 || partial.length > 0 ? changed.map((file) => file.path).filter((file) => !this.leftOut.has(file) && !partial.some((part) => part.path === file)) : undefined;
    if (await this.act('commit', () => api.invoke('task:commit', { taskId: task.id, message, ...(files ? { files } : {}), ...(partial.length > 0 ? { partial } : {}) }))) {
      this.messages.done(task.id);
      // Another task may have come to the front meanwhile, with a commit of its own begun.
      if (this.row?.task.id !== task.id) return;
      this.committing = false;
      this.leftOut.clear();
      this.leftOutHunks.clear();
      this.draw();
    }
  }

  // ----- drawing -----

  draw(): void {
    const row = this.row;
    this.bodyEl.hidden = row === null;
    this.emptyEl.hidden = row !== null;
    if (!row) return;
    // A commit began or ended: reread the shown file as the commit would take it, or as the review shows it.
    const shownDiff = this.diff;
    if (shownDiff && shownDiff.taskId === row.task.id && shownDiff.sha === undefined && !shownDiff.untracked && shownDiff.text !== null && (shownDiff.head === true) !== this.committing) void this.loadDiff(shownDiff.taskId, shownDiff.path, shownDiff.untracked);
    this.drawHead();
    this.gitHead.drawSync();
    this.gitHead.drawTabs();
    this.gitHead.drawHistory();
    this.drawRace();
    this.drawPromote();
    this.tools.drawTools();
    this.drawFiles();
    this.drawDiffHead();
    // Its guide is asked once per shown task (and again when its changes move on).
    if (this.open && row.task.repository && this.reviewGuide.guide?.taskId !== row.task.id) this.reviewGuide.askGuide();
    this.reviewGuide.drawGuide();
    if (this.open && row.task.repository && this.reviewFindings.findings?.taskId !== row.task.id) this.reviewFindings.askFindings();
    this.reviewFindings.drawFindings();
    // Its pull request's state is asked once per shown task.
    if (this.open && row.task.branch && this.pullRequest.pull?.taskId !== row.task.id) this.pullRequest.askPull();
    this.pullRequest.drawPull();
    this.drawHand();
    this.drawActions();
  }

  private drawHead(): void {
    const row = this.row!;
    const { task, status } = row;
    const preset = hosted(task) ? 'T3 Code' : ofOrca(task) ? 'Orca' : (this.presets.find((p) => p.id === task.presetId)?.name ?? task.presetId);
    const there = this.agentThere(row);
    const key = JSON.stringify([task.id, task.title, task.branch, task.base, task.root, task.note, status, preset, there, row.front, task.issue ?? null, this.isQuick(task)]);
    if (key === this.drawn.head) return;
    this.drawn.head = key;
    clear(this.issueEl);
    this.issueEl.hidden = !task.issue;
    if (task.issue) {
      this.issueEl.append(icon('circle', 12), h('span', { class: 'task-from-issue-name' }, task.issue.name), h('span', { class: 'task-from-issue-title' }, task.issue.title));
      this.issueEl.title = `Opens the issue it was started from as a tab: ${task.issue.url}`;
    }
    // Not while it is being typed into: a redraw for another reason must not overwrite the words.
    if (document.activeElement !== this.titleEl) this.titleEl.value = task.title;
    this.titleEl.title = task.prompt === '' ? task.title : task.prompt.length > 600 ? `${task.prompt.slice(0, 600)}…` : task.prompt;
    const project = task.root.split('/').filter(Boolean).pop() ?? task.root;
    // A quick chat's folder is Mozel's: no project to name. The branch is named in the row below (drawSync) with its remote state.
    this.metaEl.textContent = this.isQuick(task) ? [preset, 'no project'].join(' · ') : [preset, project, ...(task.branch ? [] : ['in the project’s own folder'])].join(' · ');
    this.metaEl.title = shortenPath(task.folder, this.deps.homeDir());
    this.statusEl.textContent = status.text;
    this.statusEl.className = `task-status ${status.kind}`;
    // "2 files" is said in full by the list below.
    this.statusEl.hidden = status.kind === 'review';
    this.noteEl.textContent = task.note ?? '';
    this.noteEl.hidden = this.noteEl.textContent === '';
    // Its agent is on the stage when its tab is in front: nothing to offer then. Else the way to it, or a restart.
    clear(this.tabBtn);
    // In its own window the main window may be behind: the way to the tab stays.
    this.tabBtn.hidden = there && row.front && this.deps.solo !== true;
    this.tabBtn.append(icon(!there ? 'reload' : task.threadId ? 'spark' : 'terminal', 13), there ? 'Show its tab' : 'Start again');
    this.tabBtn.title = there ? 'Brings its agent’s tab to the front' : 'Starts its agent again in its folder, in its tab';
  }

  private drawFiles(): void {
    const { task } = this.row!;
    const changes = this.changes?.taskId === task.id ? this.changes.value : undefined;
    const scope = this.scope?.taskId === task.id ? this.scope.sha : null;
    const search = this.tools.search?.taskId === task.id && this.tools.search.query !== '' ? this.tools.search : null;
    const commit = scope !== null && this.commits?.taskId === task.id ? (this.commits.list?.find((one) => one.sha === scope) ?? null) : null;
    const key = JSON.stringify([task.id, changes ?? null, this.diff?.taskId === task.id ? this.diff.path : null, task.repository, this.isQuick(task), task.phase, this.turn, this.committing ? [[...this.leftOut], [...this.leftOutHunks].map(([file, heads]) => [file, heads.size])] : null, this.busy, scope, commit?.sha ?? null, search, task.viewed ?? null]);
    const diffKey = JSON.stringify([this.diff?.taskId === task.id ? this.diff : null, this.look.split, this.pullRequest.threads?.taskId === task.id ? this.pullRequest.threads.list : null, [...this.pullRequest.unfolded]]);
    if (key !== this.drawn.files) {
      this.drawn.files = key;
      clear(this.filesEl);
      const turn = this.turn;
      if (search && !turn) this.tools.drawHits(task, search);
      else if (scope !== null && !turn) this.drawCommitFiles(task, scope, commit);
      else if (turn) {
        // One turn's changes: between the folder before and after it.
        const n = turn.files?.length ?? 0;
        this.filesEl.appendChild(
          h(
            'p',
            { class: 'task-count task-turn' },
            h('span', {}, turn.files === null ? 'Reading…' : n === 0 ? 'This turn changed nothing.' : `This turn · ${n} ${n === 1 ? 'file' : 'files'}`),
            h('button', { class: 'btn sm ghost', type: 'button', title: 'Everything the task changed against where it started', on: { click: () => this.show(task.id) } }, 'All of the task'),
          ),
        );
        for (const file of turn.files ?? []) {
          const shown = this.diff?.taskId === task.id && this.diff.path === file.path;
          this.filesEl.appendChild(
            h(
              'button',
              { class: `task-file${shown ? ' shown' : ''}`, type: 'button', title: file.path, attrs: { 'aria-pressed': String(shown) }, on: { click: () => void this.loadTurnDiff(file.path) } },
              h('span', { class: `letter ${file.status}` }, file.status),
              h('span', { class: 'path' }, h('bdi', {}, file.path)),
            ),
          );
        }
      } else if (!task.repository) {
        // A quick chat says what it can become above, where its changes would be listed.
        if (!this.isQuick(task)) this.filesEl.appendChild(h('p', { class: 'task-nothing' }, 'Not a Git repository: nothing to compare.'));
      } else if (changes === undefined) this.filesEl.appendChild(h('p', { class: 'task-nothing' }, 'Reading…'));
      else if (!changes || changes.files.length === 0) this.filesEl.appendChild(h('p', { class: 'task-nothing' }, changes && changes.behind > 0 ? `Nothing changed yet · ${task.base ?? 'the base'} is ${changes.behind} ${changes.behind === 1 ? 'commit' : 'commits'} ahead` : 'Nothing changed yet.'));
      else {
        const n = changes.files.length + (changes.more ?? 0);
        this.filesEl.appendChild(
          h('p', { class: 'task-count' }, `${n} ${n === 1 ? 'file' : 'files'} changed${changes.ahead > 0 ? ` · ${changes.ahead} ${changes.ahead === 1 ? 'commit' : 'commits'}` : ''}${changes.dirty > 0 ? ` · ${changes.dirty} not committed` : ''}${changes.behind > 0 ? ` · ${task.base ?? 'the base'} is ${changes.behind} ${changes.behind === 1 ? 'commit' : 'commits'} ahead` : ''}`),
        );
        // Where bringing the base in would conflict (asked of Git without merging): said before the press.
        const clash = changes.conflicts ?? [];
        if (clash.length > 0) {
          const names = clash.length <= 3 ? clash.join(', ') : `${clash.slice(0, 3).join(', ')} and ${clash.length - 3} more`;
          this.filesEl.appendChild(h('p', { class: 'task-conflicts', title: clash.join('\n') }, icon('alert', 12), h('span', {}, `Bringing in ${task.base ?? 'the base'} would conflict in ${names}`)));
        }
        for (const file of changes.files) {
          const shown = this.diff?.taskId === task.id && this.diff.path === file.path;
          const letter = file.status === '?' ? 'A' : file.status;
          // Viewed in the review and unchanged since: dimmer, with its mark.
          const seen = file.hash !== undefined && task.viewed?.[file.path] === file.hash;
          const row = h(
            'button',
            { class: `task-file${shown ? ' shown' : ''}${seen ? ' viewed' : ''}`, type: 'button', title: seen ? `${file.path} · viewed` : file.path, attrs: { 'aria-pressed': String(shown) }, on: { click: () => void this.loadDiff(task.id, file.path, file.untracked) } },
            h('span', { class: `letter ${letter}` }, letter),
            h('span', { class: 'path' }, h('bdi', {}, file.path)),
            seen ? h('span', { class: 'task-file-seen', attrs: { 'aria-label': 'viewed' } }, icon('check', 11)) : null,
          );
          // While committing: a box to leave the file out. On a task with a branch: revert its change to the file.
          const pick = this.committing
            ? h('input', {
                class: 'task-file-pick',
                type: 'checkbox',
                checked: !this.leftOut.has(file.path),
                attrs: { 'aria-label': `Commit ${file.path}` },
                on: {
                  change: (event) => {
                    if ((event.target as HTMLInputElement).checked) this.leftOut.delete(file.path);
                    else this.leftOut.add(file.path);
                    this.draw();
                  },
                },
              })
            : null;
          // Some of its changes left out: the box is indeterminate.
          if (pick instanceof HTMLInputElement && !this.leftOut.has(file.path) && (this.leftOutHunks.get(file.path)?.size ?? 0) > 0) pick.indeterminate = true;
          const back =
            task.branch && task.baseCommit && task.phase === 'ready'
              ? h('button', { class: 'iconbtn sm task-file-back', type: 'button', title: `Take the task’s change to ${file.path} back`, disabled: this.busy !== null, attrs: { 'aria-label': `Take back ${file.path}` }, on: { click: (event) => void this.takeBackFile(task.id, file.path, event.currentTarget as HTMLElement) } }, icon('undo', 12))
              : null;
          this.filesEl.appendChild(h('div', { class: 'task-file-line' }, ...(pick ? [pick] : []), row, ...(back ? [back] : [])));
        }
        if (changes.more) this.filesEl.appendChild(h('p', { class: 'task-nothing' }, `and ${changes.more} more`));
      }
    }
    if (diffKey !== this.drawn.diff) {
      this.drawn.diff = diffKey;
      clear(this.diffEl);
      const diff = this.diff?.taskId === task.id ? this.diff : null;
      this.diffEl.hidden = diff === null;
      if (diff?.text === null) this.diffEl.textContent = 'Reading…';
      else if (diff) {
        this.diffRows = numberedDiffLines(diff.text).filter((line) => line.kind !== 'meta');
        this.lineComments.picked = null;
        this.lineComments.cursor = null;
        if (this.diffRows.length === 0) this.diffEl.textContent = this.look.ignoreSpace && !this.turn ? 'Only whitespace changed here, and Hide Whitespace leaves it out.' : 'No difference to show (a file that is not text, or one that is empty).';
        // A task whose conversation Mozel draws, or with a pull request: lines are picked by a press (more with Shift) to comment on.
        const commentable = task.threadId !== null || Boolean(task.pull?.number);
        this.diffEl.classList.toggle('commentable', commentable);
        // By keyboard too: the diff is a listbox of its numbered lines, walked with the arrows.
        this.diffEl.tabIndex = commentable ? 0 : -1;
        if (commentable) this.diffEl.setAttribute('role', 'listbox');
        else this.diffEl.removeAttribute('role');
        if (commentable) this.diffEl.setAttribute('aria-multiselectable', 'true');
        this.drawRows(diff.path, commentable);
        this.pullRequest.placeThreads(diff.path);
        this.lineComments.drawPicked();
        this.tools.bringFound(diff.path);
      }
    }
    this.reviewGuide.markGuide();
  }

  // ----- reading the changes -----

  /** Applies the diff look from Settings: redraws, and rereads where the whitespace setting changed. */
  setLook(look: { split: boolean; ignoreSpace: boolean }): void {
    if (look.split === this.look.split && look.ignoreSpace === this.look.ignoreSpace) return;
    const reread = look.ignoreSpace !== this.look.ignoreSpace;
    this.look = { ...look };
    this.drawn.diff = '';
    this.drawn.diffHead = '';
    const diff = this.diff;
    if (reread && diff && !this.turn) {
      if (diff.sha) void this.loadCommitDiff(diff.taskId, diff.sha, diff.path);
      else void this.loadDiff(diff.taskId, diff.path, diff.untracked);
    } else if (this.row) this.draw();
  }

  /** The files of one of the task's commits; each opens its change in that commit. */
  private drawCommitFiles(task: Task, sha: string, commit: TaskCommit | null): void {
    if (!commit) {
      this.filesEl.append(h('p', { class: 'task-nothing' }, 'Reading…'));
      return;
    }
    const n = commit.files.length;
    this.filesEl.append(h('p', { class: 'task-count', title: commit.subject }, `${sha.slice(0, 7)} · ${commit.subject} · ${n} ${n === 1 ? 'file' : 'files'}`));
    for (const file of commit.files) {
      const shown = this.diff?.taskId === task.id && this.diff.sha === sha && this.diff.path === file.path;
      this.filesEl.append(
        h(
          'button',
          { class: `task-file${shown ? ' shown' : ''}`, type: 'button', title: file.path, attrs: { 'aria-pressed': String(shown) }, on: { click: () => void this.loadCommitDiff(task.id, sha, file.path) } },
          h('span', { class: `letter ${file.status}` }, file.status),
          h('span', { class: 'path' }, h('bdi', {}, file.path)),
        ),
      );
    }
  }

  private async loadCommitDiff(taskId: string, sha: string, path: string): Promise<void> {
    this.diff = { taskId, path, untracked: false, text: null, sha };
    this.draw();
    try {
      const { diff } = await api.invoke('task:commit-diff', { taskId, sha, path, ignoreSpace: this.look.ignoreSpace });
      if (this.diff?.taskId === taskId && this.diff.sha === sha && this.diff.path === path) this.diff = { taskId, path, untracked: false, text: diff, sha };
    } catch (error) {
      this.deps.report(error);
    }
    this.draw();
  }

  /** The shown file's bar: path, Viewed (all of the task's changes), one or two columns, whitespace. */
  private drawDiffHead(): void {
    const task = this.row!.task;
    const diff = this.diff?.taskId === task.id ? this.diff : null;
    const changes = this.changes?.taskId === task.id ? this.changes.value : undefined;
    const file = diff && !diff.sha && !this.turn ? changes?.files.find((one) => one.path === diff.path) : undefined;
    const seen = file?.hash !== undefined && task.viewed?.[file.path] === file.hash;
    const key = JSON.stringify([task.id, diff?.path ?? null, diff?.sha ?? null, this.turn !== null, file?.hash ?? null, seen, this.look]);
    if (key === this.drawn.diffHead) return;
    this.drawn.diffHead = key;
    clear(this.diffHeadEl);
    this.diffHeadEl.hidden = diff === null;
    if (!diff) return;
    const mode = (split: boolean, label: string, says: string): HTMLButtonElement =>
      h(
        'button',
        {
          class: `seg${this.look.split === split ? ' on' : ''}`,
          type: 'button',
          title: says,
          attrs: { role: 'radio', 'aria-checked': String(this.look.split === split) },
          on: { click: () => void api.invoke('settings:set', { reviewSplit: split }).catch((error: unknown) => this.deps.report(error)) },
        },
        label,
      );
    const viewed =
      file?.hash !== undefined
        ? h(
            'label',
            { class: 'task-viewed', title: 'Marks the file as looked at: it is dimmed in the list until it changes again' },
            h('input', {
              type: 'checkbox',
              checked: seen,
              on: { change: (event) => this.markViewed(task, file, (event.target as HTMLInputElement).checked) },
            }),
            'Viewed',
          )
        : null;
    this.diffHeadEl.append(
      h('span', { class: 'task-diff-path', title: diff.path }, h('bdi', {}, diff.path)),
      // Opens the file in its system app, to read it whole or edit it by hand.
      h('button', { class: 'btn sm ghost task-open-file', type: 'button', title: 'Open the file in the app your Mac has for it', on: { click: () => void api.invoke('task:open-file', { taskId: task.id, path: diff.path }).catch((error: unknown) => this.deps.report(error)) } }, 'Open the File'),
      ...(viewed ? [viewed] : []),
      h(
        'button',
        {
          class: `btn sm ghost task-space${this.look.ignoreSpace ? ' on' : ''}`,
          type: 'button',
          disabled: this.turn !== null,
          title: this.turn !== null ? 'A turn’s own changes are shown as they were made' : this.look.ignoreSpace ? 'Changes of whitespace alone are left out: show them' : 'Leave out changes of whitespace alone',
          attrs: { 'aria-pressed': String(this.look.ignoreSpace) },
          on: { click: () => void api.invoke('settings:set', { reviewIgnoreSpace: !this.look.ignoreSpace }).catch((error: unknown) => this.deps.report(error)) },
        },
        'Hide Whitespace',
      ),
      h('div', { class: 'segmented task-diff-mode', attrs: { role: 'radiogroup', 'aria-label': 'How the change is shown' } }, mode(false, 'Unified', 'One column: what was above what is'), mode(true, 'Split', 'Two columns: what was beside what is')),
    );
  }

  /** Marks a file viewed or not (kept with the task); marking it shows the next unviewed file. */
  private markViewed(task: Task, file: TaskFile, on: boolean): void {
    void api.invoke('task:viewed', { taskId: task.id, path: file.path, hash: on ? file.hash! : null }).catch((error: unknown) => this.deps.report(error));
    if (!on) return;
    const files = (this.changes?.taskId === task.id ? this.changes.value?.files : undefined) ?? [];
    const at = files.findIndex((one) => one.path === file.path);
    const next = [...files.slice(at + 1), ...files.slice(0, Math.max(0, at))].find((one) => one.hash === undefined || task.viewed?.[one.path] !== one.hash);
    if (next) void this.loadDiff(task.id, next.path, next.untracked);
  }

  /** The diff's rows: line numbers beside them, code in its colours, in one column or two. */
  private drawRows(path: string, commentable: boolean): void {
    const rows = this.diffRows;
    const numbers = rowNumbers(rows);
    const colours = colourRows(path, rows);
    const width = String(Math.max(1, ...numbers.map((n) => Math.max(n.old ?? 0, n.now ?? 0)))).length;
    const pad = (n: number | null): string => (n === null ? '' : String(n)).padStart(width, ' ');
    const split = this.look.split;
    this.diffEl.classList.toggle('split', split);
    this.diffEl.style.setProperty('--gutter', String(split ? width : width * 2 + 1));
    const cell = (index: number, side: 'both' | 'was' | 'now', named: boolean): HTMLElement => {
      const line = rows[index]!;
      const n = numbers[index]!;
      const numbered = commentable && line.line !== null && named;
      const el = h('span', {
        class: `line ${line.kind}`,
        ...(numbered ? { id: `task-diff-line-${index}`, attrs: { role: 'option', 'aria-selected': 'false' } } : {}),
        dataset: { i: String(index), ...(line.kind === 'hunk' ? {} : { nums: side === 'both' ? `${pad(n.old)} ${pad(n.now)}` : pad(side === 'was' ? n.old : n.now) }) },
        title: commentable && line.line !== null ? `${line.was ? 'Was line' : 'Line'} ${line.line}: press to comment on it` : '',
      });
      const coloured = colours[index];
      if (coloured) el.append(h('span', { class: 'mark' }, line.text.slice(0, 1)), coloured.cloneNode(true), '\n');
      else el.append(`${line.text}\n`);
      return el;
    };
    // A change of the task's own (not a turn's or one commit's, not a new file's, not with whitespace hidden) can be reverted by itself
    // from its hunk header: its lines go back to how they were when the task began.
    const task = this.row?.task;
    const shown = this.diff;
    const undoable = task !== undefined && !this.committing && this.turn === null && shown !== null && shown.sha === undefined && !shown.untracked && !this.look.ignoreSpace && task.branch !== null && task.phase === 'ready' && this.busy === null;
    // While committing, each change of an included file has a box instead: in the commit, or left out (dimmed).
    const choosing = task !== undefined && this.committing && shown !== null && shown.head === true && !this.leftOut.has(path);
    const dim = (el: HTMLElement, out: boolean): void => {
      el.classList.toggle('left-out', out);
      let next = (el.closest('.split-row') ?? el).nextElementSibling;
      while (next instanceof HTMLElement && !next.matches('.hunk, .split-hunk')) {
        next.classList.toggle('left-out', out);
        next = next.nextElementSibling;
      }
    };
    const withBack = (el: HTMLElement, header: string): HTMLElement => {
      if (choosing) {
        const at = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(header)?.[1];
        const box = h('input', { class: 'task-hunk-pick', type: 'checkbox', checked: !(this.leftOutHunks.get(path)?.has(header) ?? false), title: 'In the commit', attrs: { 'aria-label': `Commit this change to ${path}${at ? ` at line ${at}` : ''}` } });
        box.addEventListener('mousedown', (event) => event.stopPropagation());
        box.addEventListener('click', (event) => event.stopPropagation());
        box.addEventListener('change', () => {
          const heads = this.leftOutHunks.get(path) ?? new Set<string>();
          if (box.checked) heads.delete(header);
          else heads.add(header);
          this.leftOutHunks.set(path, heads);
          dim(el, !box.checked);
          this.draw();
        });
        el.append(box);
        // Its lines are drawn after it: dim them once they exist.
        if (!box.checked) queueMicrotask(() => dim(el, true));
        return el;
      }
      if (!undoable || !task) return el;
      const back = h('button', { class: 'btn sm ghost task-hunk-back', type: 'button', title: 'Take back this change: its lines go back to how they were when the task began (not committed)' }, 'Take Back');
      back.addEventListener('mousedown', (event) => event.stopPropagation());
      back.addEventListener('click', (event) => {
        event.stopPropagation();
        void this.takeBackHunk(task.id, path, header, back);
      });
      el.append(back);
      return el;
    };
    if (!split) {
      rows.forEach((row, index) => this.diffEl.appendChild(row.kind === 'hunk' ? withBack(cell(index, 'both', true), row.text) : cell(index, 'both', true)));
      return;
    }
    for (const row of splitRows(rows)) {
      if (row.kind === 'hunk') {
        this.diffEl.appendChild(h('div', { class: 'split-row split-hunk' }, withBack(cell(row.at, 'both', true), rows[row.at]!.text)));
        continue;
      }
      // An unchanged line is one row on both sides; the right one is where the keyboard and screen readers go.
      const left = row.left === null ? h('span', { class: 'line empty' }) : cell(row.left, 'was', row.left !== row.right);
      const right = row.right === null ? h('span', { class: 'line empty' }) : cell(row.right, 'now', true);
      this.diffEl.appendChild(h('div', { class: 'split-row' }, left, right));
    }
  }

  // ----- work handed between the worktree and the project's folder -----

  /**
   * A task in its own worktree: try its work in the project's own folder ("Try in My Folder", not committed there, and
   * taken out again), or bring the user's changes in that folder into the task. Shows where it stands.
   */
  private drawHand(): void {
    const { task } = this.row!;
    const project = task.root.split('/').filter(Boolean).pop() ?? 'the project';
    const key = JSON.stringify([task.id, task.branch, task.phase, task.repository, task.handed ?? null, this.busy, this.committing, task.isolation, task.presetId]);
    if (key === this.drawn.hand) return;
    this.drawn.hand = key;
    clear(this.handEl);
    // Only a worktree's work is tried in the project folder: a chat already working there has nothing to hand over, and
    // an Orca chat's worktree is Orca's.
    this.handEl.hidden = !task.branch || !task.repository || task.phase !== 'ready' || this.committing || task.isolation !== 'worktree' || ofOrca(task);
    if (this.handEl.hidden) return;
    const busy = this.busy !== null;
    const press = (label: string, title: string, glyph: IconName, channel: 'task:hand-to-folder' | 'task:take-from-folder' | 'task:bring-from-folder', options: { disabled?: boolean; name: string }): HTMLButtonElement =>
      h('button', { class: `btn sm ghost ${options.name}`, type: 'button', title, disabled: busy || options.disabled === true, on: { click: () => void this.act('hand', () => api.invoke(channel, { taskId: task.id })) } }, icon(glyph, 13), label);
    if (task.handed) this.handEl.append(h('span', { class: 'task-hand-said' }, icon('folder', 12), `Its work is in ${project} too, not committed, since ${whenWords(task.handed)}`));
    this.handEl.append(
      task.handed
        ? press('Take Out of My Folder', `Takes the task’s work out of ${project} again, as it went in`, 'history', 'task:take-from-folder', { name: 'task-hand-out' })
        : press('Try in My Folder', `Puts the task’s work into ${project} as changes that are not committed, to try it there; it comes out again from here`, 'folder', 'task:hand-to-folder', { name: 'task-hand-in' }),
      press('Bring My Folder’s Changes', task.handed ? 'The task’s own work is in your folder: take it out first' : `What you changed in ${project} and did not commit goes into the task too; your folder keeps it`, 'download', 'task:bring-from-folder', { disabled: task.handed !== undefined, name: 'task-hand-bring' }),
    );
  }

  // ----- a race: the same words, several agents -----

  /**
   * The shown task's race, one card per task: its agent, where it stands, how much it changed in how many files. A press
   * reads that one here; "Keep This One" keeps the shown one and archives the others (main asks first).
   */
  private drawRace(): void {
    const state = this.last;
    const task = this.row?.task;
    // In the order they were given (the list's own order follows status, so the cards would jump).
    const members = task?.race && state ? state.tasks.filter((one) => one.race === task.race && one.archivedAt === null).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)) : [];
    const agentName = (one: Task): string => this.presets.find((preset) => preset.id === one.presetId)?.name ?? one.presetId;
    const seen = members.map((one) => {
      const changes = state!.taskChanges[one.id];
      const { status } = taskStateIn(state!, one);
      return { id: one.id, tabId: one.tabId, name: agentName(one), kind: status.kind, text: status.text, files: changes?.files.length ?? null, added: changes?.added ?? 0, removed: changes?.removed ?? 0 };
    });
    const key = JSON.stringify([task?.id, seen, this.busy]);
    if (key === this.drawn.race) return;
    this.drawn.race = key;
    clear(this.raceEl);
    this.raceEl.hidden = members.length < 2 || !task;
    if (this.raceEl.hidden || !task) return;
    const cards = h('div', { class: 'task-race-cards', attrs: { role: 'list' } });
    for (const one of seen) {
      const here = one.id === task.id;
      cards.append(
        h(
          'button',
          {
            class: `task-race-card ${one.kind}${here ? ' here' : ''}`,
            type: 'button',
            title: here ? `${one.name}’s work is the one shown` : `${one.name}’s tab to the front, and its work here`,
            attrs: { role: 'listitem', ...(here ? { 'aria-current': 'true' } : {}) },
            // The review follows the front task: bring its tab forward, and read its work here.
            on: { click: () => (here ? undefined : one.tabId ? this.deps.activate(one.tabId) : this.show(one.id)) },
          },
          h('span', { class: 'task-race-name' }, h('span', { class: `task-race-dot ${one.kind}`, attrs: { 'aria-hidden': 'true' } }), one.name),
          h('span', { class: 'task-race-said' }, one.files === null ? one.text : one.files === 0 ? 'Nothing yet' : `${one.files} ${one.files === 1 ? 'file' : 'files'} · +${one.added} −${one.removed}`),
        ),
      );
    }
    this.raceEl.append(
      h('div', { class: 'task-race-head' }, icon('columns', 12), h('span', {}, `The same words, ${members.length} agents: read each, then keep one`)),
      cards,
      h(
        'div',
        { class: 'task-race-keep' },
        h(
          'button',
          {
            class: 'btn sm primary',
            type: 'button',
            disabled: this.busy !== null,
            title: `Keeps ${agentName(task)}’s work; the others’ agents end and their worktrees go (asked first)`,
            on: { click: () => void this.act('keep', () => api.invoke('task:keep-from-race', { taskId: task.id })) },
          },
          `Keep ${agentName(task)}’s`,
        ),
      ),
    );
  }

  private drawActions(): void {
    const { task } = this.row!;
    const changes = this.changes?.taskId === task.id ? this.changes.value : undefined;
    const busy = this.busy;
    const committing = this.committing;
    const pull = this.pullRequest.pull?.taskId === task.id ? this.pullRequest.pull.value : null;
    const t3 = hosted(task);
    const orca = ofOrca(task);
    const key = JSON.stringify([this.pullRequest.wordsFor, task.id, task.phase, task.branch, task.base, task.stackedOn, task.outcome, changes ? [changes.ahead, changes.dirty, changes.behind, changes.conflicts ?? []] : null, busy, committing, pull?.available, pull?.pr?.number, pull?.pr?.state, this.pullRequest.proposing, t3, task.isolation]);
    this.messageEl.hidden = !committing;
    if (key === this.drawn.actions) return;
    this.drawn.actions = key;
    clear(this.actionsEl);
    const button = (label: string, title: string, glyph: IconName, run: () => void, options: { disabled?: boolean; primary?: boolean; quiet?: boolean; name?: string } = {}): HTMLButtonElement =>
      h('button', { class: `btn sm${options.primary ? ' primary' : ''}${options.quiet ? ' ghost' : ''}${options.name ? ` ${options.name}` : ''}`, type: 'button', title, disabled: busy !== null || options.disabled === true, on: { click: run } }, icon(glyph, 13), label);
    if (task.branch && task.phase === 'ready') {
      const dirty = (changes?.dirty ?? 0) > 0;
      const ahead = (changes?.ahead ?? 0) > 0;
      if (committing) {
        this.actionsEl.append(
          button('Commit', t3 ? 'Commits the files chosen through T3 Code, with this message (T3 Code’s thread shows the commit)' : orca ? 'Commits the files chosen through Orca, with this message' : 'Commits everything the task changed, new files too', 'check', () => void this.commit(), { primary: true }),
          // T3 Code writes a message itself when none is given, so it is not asked from here. Nor for an Orca chat: Mozel's own
          // agents write nothing for a host's chat (AI only through a host).
          ...(t3 || orca ? [] : [button(this.pullRequest.wordsFor === task.id ? 'Writing…' : 'Write it', 'The task’s agent writes the message from its changes', 'spark', () => void this.pullRequest.writeWords(), { quiet: true, disabled: this.pullRequest.wordsFor !== null })]),
          button('Cancel', 'No commit', 'x', () => ((this.committing = false), this.draw()), { quiet: true }),
        );
      } else {
        this.actionsEl.append(
          button(
            'Commit…',
            dirty ? 'Commits everything the task changed that is not committed yet' : 'Nothing that is not committed',
            'check',
            () => {
              this.committing = true;
              // The files to leave out are listed under Changes.
              this.gitHead.tab = 'changes';
              this.leftOut.clear();
              this.leftOutHunks.clear();
              this.messages.show(task.id);
              if (this.messageEl.value === '') this.messageEl.value = task.title.replace(/…$/, '');
              this.draw();
              this.messageEl.focus();
              this.messageEl.select();
            },
            { disabled: !dirty, primary: dirty },
          ),
          // A host's chat in the project's own folder is on the base itself: nothing to merge into.
          ...((t3 || orca) && task.isolation === 'local'
            ? []
            : [
                button(
                  `Merge into ${task.base ?? '…'}`,
                  !task.base ? (t3 ? 'T3 Code has not said which branch this one came from' : orca ? 'No branch to merge it into was found in the repository' : 'The project was on no branch when the task was made') : dirty ? 'Commit first: what is not committed is not merged' : ahead ? (t3 ? `Merges ${task.branch} into ${task.base} in the project’s own checkout, with Mozel’s git (T3 Code merges only on the host)` : orca ? `Merges ${task.branch} into ${task.base} in the project’s own checkout, with Mozel’s git` : `Merges ${task.branch} into ${task.base}, in the project`) : 'No commit to merge',
                  'swap',
                  () => void this.act('merge', () => api.invoke('task:merge', { taskId: task.id })),
                  { disabled: !task.base || dirty || !ahead || task.outcome?.how === 'merged', primary: !dirty && ahead && task.outcome === null },
                ),
              ]),
          // On top of another task (a stack): once that one has landed, move its own commits onto the base below.
          ...(task.stackedOn
            ? [button('Restack', 'Once the task below has landed: moves this task’s own commits onto the base below, and its pull request with it', 'swap', () => void this.act('restack', () => api.invoke('task:restack', { taskId: task.id })), { quiet: true, name: 'restack' })]
            : []),
          // Push is in the head, beside the branch's remote state (drawSync).
        );
      }
    }
    // Pull request… is in the head, beside Push (drawSync).
    // Behind its base branch: bring that branch in (a conflict goes to the task's agent).
    if (!committing && task.branch && task.base && task.phase === 'ready' && (changes?.behind ?? 0) > 0) {
      const dirty = (changes?.dirty ?? 0) > 0;
      this.actionsEl.append(
        button(
          `Bring in ${task.base}`,
          dirty ? 'Commit first: what is not committed would be mixed into the merge' : `Merges what ${task.base} gained (${changes?.behind ?? 0} commits) into the task’s branch, in its worktree; ${(changes?.conflicts?.length ?? 0) > 0 ? `${changes?.conflicts?.length ?? 0} ${(changes?.conflicts?.length ?? 0) === 1 ? 'file' : 'files'} will conflict, and go to its agent` : 'a conflict goes to its agent'}`,
          'swap',
          () => void this.act('bring', () => api.invoke('task:bring-base', { taskId: task.id })),
          { disabled: dirty, name: 'bring-base' },
        ),
      );
    }
    if (orca) {
      // Orca closes its chats and removes its worktrees itself: nothing of Mozel's to archive.
    } else if (!committing && t3) {
      // A T3 thread is settled or archived from its row; the review offers removing T3's worktree (by T3, on a press, asked first).
      if (task.isolation === 'worktree')
        this.actionsEl.append(
          h('span', { class: 'spacer' }),
          button('Remove Worktree…', 'T3 Code removes the thread’s worktree; asks first, and says what is not kept anywhere else', 'folder', () => void this.act('worktree', () => api.invoke('task:worktree-remove', { taskId: task.id })), { quiet: pull?.pr?.state !== 'merged', name: 'remove-worktree' }),
        );
    } else if (!committing)
      this.actionsEl.append(
        h('span', { class: 'spacer' }),
        button('Put away', task.branch ? 'Ends its agent, closes its tab and removes its worktree; asks first when its work is nowhere else' : 'Ends its agent and closes its tab; the folder stays as it is', 'archive', () => void this.act('archive', () => api.invoke('task:archive', { taskId: task.id })), {
          quiet: task.outcome === null,
          name: 'put-away',
        }),
      );
    if (busy) this.actionsEl.append(h('span', { class: 'task-busy' }, busy === 'archive' ? 'Putting away…' : busy === 'worktree' ? 'Removing…' : busy === 'merge' ? 'Merging…' : busy === 'bring' ? 'Bringing in…' : busy === 'push' ? 'Pushing…' : busy === 'pr' ? (t3 ? 'Asking T3 Code…' : orca ? 'Asking Orca…' : 'Asking the host…') : 'Committing…'));
  }
}
