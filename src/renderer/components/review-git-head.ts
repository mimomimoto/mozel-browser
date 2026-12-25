// The head of a task's review (components/task-review.ts), the Git panel's: under the task's name its branch, where it
// stands against its remote in git's words, Push and Pull request…; then the two tabs, Changes and History. History
// holds the lanes of the conversation's team (components/commit-threads.ts), or a task's own commits where it has no
// conversation.

import type { Task, TaskChanges } from '../../shared/tasks.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { CommitThreadsPanel } from './commit-threads.ts';
import { hosted, ofOrca } from './review-hosts.ts';
import type { TaskReview } from './task-review.ts';

/** "origin/feat: ahead 2, behind 1" as `git branch -vv` says it, where the host reports where the branch stands against its remote. */
const remoteWords = (changes: TaskChanges | null | undefined): string => {
  const remote = changes?.remote;
  if (!remote) return '';
  if (!remote.hasRemote) return 'no remote';
  if (!remote.upstream) return 'not pushed yet';
  return `${remote.upstream}: ahead ${remote.ahead}, behind ${remote.behind}`;
};

/** What the part reads and calls on the review. */
type Host = Pick<TaskReview, 'act' | 'busy' | 'changes' | 'commits' | 'committing' | 'deps' | 'diff' | 'draw' | 'drawn' | 'isQuick' | 'last' | 'open' | 'pullRequest' | 'row' | 'scope' | 'show' | 'taskId'>;

export class ReviewGitHead {
  private readonly host: Host;
  /** Where the branch stands against its remote, as the conversation's host reports it (a T3 thread). */
  private readonly remoteEl = h('p', { class: 'task-remote', hidden: true });
  /** Under the name: the branch, where it stands against its remote in git's words, and Push and Pull request. */
  readonly syncEl = h('div', { class: 'gp-sync', hidden: true });
  private readonly branchEl = h('p', { class: 'gp-branch' });
  private readonly pushBtn = h('button', { class: 'btn sm gp-push', type: 'button' }, icon('arrowup', 13), h('span', {}, 'Push'));
  private readonly proposeBtn = h('button', { class: 'btn sm ghost gp-propose', type: 'button' }, icon('branch', 13), h('span', {}, 'Pull request…'));
  readonly tabsEl = h('div', { class: 'gp-tabs', attrs: { role: 'tablist', 'aria-label': 'What the panel shows' } });
  private readonly changesTab = h('button', { class: 'gp-tab', type: 'button', id: 'gp-tab-changes', attrs: { role: 'tab', 'aria-controls': 'gp-panel-changes' } });
  private readonly historyTab = h('button', { class: 'gp-tab', type: 'button', id: 'gp-tab-history', attrs: { role: 'tab', 'aria-controls': 'gp-panel-history' } });
  readonly changesEl = h('div', { class: 'gp-changes', id: 'gp-panel-changes', attrs: { role: 'tabpanel', 'aria-labelledby': 'gp-tab-changes' } });
  readonly historyEl = h('div', { class: 'gp-history', id: 'gp-panel-history', hidden: true, attrs: { role: 'tabpanel', 'aria-labelledby': 'gp-tab-history' } });
  /** A task without a conversation has no team threads: its own commits, each opened under Changes on a press. */
  private readonly fallbackEl = h('div', { class: 'gp-fallback', hidden: true, attrs: { role: 'list' } });
  tab: 'changes' | 'history' = 'changes';
  /** The History tab's lanes (components/commit-threads.ts), for the shown task's conversation. */
  history: CommitThreadsPanel | null = null;
  private historyCount: number | null = null;
  /** A commit the score chose before the History tab was made for its task. */
  private pendingPick: string | null = null;

  constructor(host: Host) {
    this.host = host;
    this.syncEl.append(h('div', { class: 'gp-where' }, this.branchEl, this.remoteEl), h('div', { class: 'gp-sync-acts' }, this.pushBtn, this.proposeBtn));
    this.changesTab.append(h('span', {}, 'Changes'), h('span', { class: 'gp-tab-n' }));
    this.historyTab.append(h('span', {}, 'History'), h('span', { class: 'gp-tab-n' }));
    // In the order of the chip that opens them: the branch's name, then its lines.
    this.tabsEl.append(this.historyTab, this.changesTab);
    this.historyEl.append(this.fallbackEl);
    // The tabs: a press, or the arrows (Home, End); the shown one holds the tab stop (APG tabs).
    this.changesTab.addEventListener('click', () => this.setTab('changes'));
    this.historyTab.addEventListener('click', () => this.setTab('history'));
    this.tabsEl.addEventListener('keydown', (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const to = event.key === 'ArrowLeft' || event.key === 'Home' ? 'history' : event.key === 'ArrowRight' || event.key === 'End' ? 'changes' : null;
      if (!to) return;
      event.preventDefault();
      this.setTab(to);
      (to === 'changes' ? this.changesTab : this.historyTab).focus();
    });
    this.pushBtn.addEventListener('click', () => {
      const task = this.host.row?.task;
      if (task) void this.host.act('push', () => api.invoke('task:push', { taskId: task.id }));
    });
    this.proposeBtn.addEventListener('click', () => this.host.pullRequest.propose());
  }

  // ----- the two tabs: Changes and History -----

  shownTab(): 'changes' | 'history' {
    return this.tab;
  }

  /** Shows one of the two tabs, from outside (the branch chip's two parts). */
  showTab(tab: 'changes' | 'history'): void {
    if (this.tab !== tab) this.setTab(tab);
  }

  /** Shows one tab without motion; History reads its commits while shown. */
  private setTab(tab: 'changes' | 'history'): void {
    this.tab = tab;
    this.host.drawn.tabs = '';
    if (this.host.row) this.host.draw();
  }

  /** The tabs' state and counts: files changed, and the branch's commits. */
  drawTabs(): void {
    const { task } = this.host.row!;
    const changes = this.host.changes?.taskId === task.id ? this.host.changes.value : undefined;
    const files = changes?.files.length ?? 0;
    const shown = task.repository && !this.host.isQuick(task);
    const key = JSON.stringify([this.tab, files, this.historyCount, shown]);
    this.tabsEl.hidden = !shown;
    // Without a repository there is no history: only Changes.
    const tab = shown ? this.tab : 'changes';
    this.changesEl.hidden = tab !== 'changes';
    this.historyEl.hidden = tab !== 'history';
    if (key === this.host.drawn.tabs) return;
    this.host.drawn.tabs = key;
    for (const [el, on, n] of [
      [this.changesTab, tab === 'changes', files],
      [this.historyTab, tab === 'history', this.historyCount ?? 0],
    ] as const) {
      el.setAttribute('aria-selected', String(on));
      el.tabIndex = on ? 0 : -1;
      el.classList.toggle('on', on);
      el.querySelector('.gp-tab-n')!.textContent = n > 0 ? String(n) : '';
    }
  }

  /** The History tab: the lanes of the conversation's team, made once per conversation and updated on every change. */
  drawHistory(): void {
    const row = this.host.row!;
    const { task } = row;
    const threadId = task.repository && !this.host.isQuick(task) ? task.threadId : null;
    if (this.history && this.history.threadId !== threadId) {
      this.history.setShown(false);
      this.history.el.remove();
      this.history = null;
      this.historyCount = null;
    }
    if (!this.history && threadId) {
      const panel = new CommitThreadsPanel(
        threadId,
        {
          chose: (pick, animate) => this.host.deps.history?.chose(pick, animate),
          peek: (pick) => this.host.deps.history?.peek(pick),
          // A row's Changes: that conversation's task, shown under Changes (its tab comes forward).
          review: (one) => this.reviewThread(one),
          report: this.host.deps.report,
        },
      );
      panel.counted((n) => {
        if (n === this.historyCount) return;
        this.historyCount = n;
        if (this.host.row) this.drawTabs();
      });
      this.historyEl.prepend(panel.el);
      this.history = panel;
    }
    const changes = this.host.changes?.taskId === task.id ? this.host.changes.value : null;
    if (this.history && this.host.last) this.history.update(this.host.last.tasks, JSON.stringify([row.thread?.status ?? '', row.thread?.updatedAt ?? 0, changes?.ahead ?? 0, changes?.dirty ?? 0, changes?.remote ?? null]));
    this.history?.setShown(this.host.open && this.tab === 'history' && !this.historyEl.hidden);
    if (this.history && this.pendingPick) {
      this.history.choose(this.pendingPick);
      this.pendingPick = null;
    }
    this.drawFallback(task, threadId === null);
  }

  /** A task without a conversation: its own commits (git log since its base), each opening its files under Changes. */
  private drawFallback(task: Task, on: boolean): void {
    const list = on && this.host.commits?.taskId === task.id ? this.host.commits.list : null;
    const key = JSON.stringify([task.id, on, list?.map((one) => one.sha) ?? null]);
    this.fallbackEl.hidden = !on;
    if (key === this.host.drawn.fallback) return;
    this.host.drawn.fallback = key;
    clear(this.fallbackEl);
    if (!on) return;
    if (!list || list.length === 0) {
      this.fallbackEl.append(h('p', { class: 'gp-history-none' }, 'No commits on this branch yet.'));
      return;
    }
    for (const one of list)
      this.fallbackEl.append(
        h(
          'button',
          { class: 'gp-commit', type: 'button', title: `${one.subject}\n${one.sha.slice(0, 7)}`, attrs: { role: 'listitem' }, on: { click: () => ((this.host.scope = { taskId: task.id, sha: one.sha }), (this.host.diff = null), this.setTab('changes')) } },
          h('code', {}, one.sha.slice(0, 7)),
          h('span', { class: 'gp-commit-subject' }, one.subject),
        ),
      );
  }

  /** Another team conversation's task (a History row's Changes): its tab to the front, its changes here. */
  private reviewThread(threadId: string): void {
    const task = this.host.last?.tasks.find((one) => one.threadId === threadId);
    const item = Object.values(this.host.last?.snapshot?.items ?? {}).find((one) => one.kind === 'agent' && one.threadId === threadId);
    if (item && task?.id !== this.host.taskId) this.host.deps.activate(item.id);
    if (task && task.id !== this.host.taskId) this.host.show(task.id);
    this.setTab('changes');
  }

  /** A commit chosen on the score: the task's History shows it (its tab is made first when not there yet). */
  pickCommit(taskId: string, sha: string): void {
    if (taskId !== this.host.taskId) this.host.show(taskId);
    this.tab = 'history';
    this.host.drawn.tabs = '';
    if (this.history) {
      if (this.host.row) this.host.draw();
      this.history.choose(sha);
    } else {
      this.pendingPick = sha;
      if (this.host.row) this.host.draw();
    }
  }

  /** The head's sync row: the branch, where it stands against its remote, Push, Pull request…. */
  drawSync(): void {
    const { task } = this.host.row!;
    const changes = this.host.changes?.taskId === task.id ? this.host.changes.value : undefined;
    const pull = this.host.pullRequest.pull?.taskId === task.id ? this.host.pullRequest.pull.value : null;
    const t3 = hosted(task);
    const remote = changes?.remote ?? null;
    const words = remoteWords(changes);
    const shown = task.branch !== null && task.repository && !this.host.isQuick(task);
    const key = JSON.stringify([task.id, task.branch, task.base, task.phase, shown, words, changes ? [changes.ahead, changes.dirty] : null, this.host.busy, this.host.committing, pull?.available ?? null, pull?.pr?.number ?? null, this.host.pullRequest.proposing, t3]);
    this.syncEl.hidden = !shown;
    if (key === this.host.drawn.sync) return;
    this.host.drawn.sync = key;
    if (!shown) return;
    clear(this.branchEl);
    this.branchEl.append(icon('branch', 12), h('bdi', { class: 'gp-branch-name' }, task.branch));
    // A space for screen readers and copying (a flex row drops it from the layout).
    if (task.base) this.branchEl.append(' ', h('span', { class: 'gp-from' }, `from ${task.base}`));
    this.branchEl.title = task.branch!;
    this.remoteEl.textContent = words;
    this.remoteEl.hidden = words === '';
    const ready = task.phase === 'ready';
    const dirty = (changes?.dirty ?? 0) > 0;
    const ahead = changes?.ahead ?? 0;
    // Something to push: commits the remote's copy lacks; with no copy there yet, the branch's own commits.
    const toPush = remote?.upstream ? remote.ahead : remote && !remote.hasRemote ? 0 : ahead;
    this.pushBtn.disabled = this.host.busy !== null || this.host.committing || !ready || dirty || toPush === 0;
    this.pushBtn.title = dirty
      ? 'Commit first'
      : remote && !remote.hasRemote
        ? 'The repository has no remote to push to'
        : toPush === 0
          ? remote?.upstream
            ? `Nothing to push: ${remote.upstream} has every commit`
            : 'No commit to push'
          : `${t3 ? 'Pushes the branch through T3 Code' : ofOrca(task) ? 'Pushes the branch through Orca' : 'Pushes the branch to origin and opens the page where it can be proposed'} (${toPush} ${toPush === 1 ? 'commit' : 'commits'})`;
    this.pushBtn.classList.toggle('primary', !this.pushBtn.disabled);
    this.pushBtn.querySelector('span')!.textContent = this.host.busy === 'push' ? 'Pushing…' : 'Push';
    // Where the host's program (GitHub's) is installed, a pull request is opened from here; without it Push opens the host's page.
    this.proposeBtn.hidden = !(ready && !this.host.committing && pull?.available === true && pull.pr === null && !this.host.pullRequest.proposing);
    this.proposeBtn.disabled = this.host.busy !== null || !task.base || dirty || ahead === 0;
    this.proposeBtn.title = !task.base ? (t3 ? 'T3 Code has not said which branch this one came from' : 'The project was on no branch when the task was made') : dirty ? 'Commit first' : ahead > 0 ? (t3 ? 'Pushes the branch and opens a pull request for it through T3 Code' : 'Pushes the branch and opens a pull request for it on the host') : 'No commit to propose';
  }
}
