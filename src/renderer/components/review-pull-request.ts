// A reviewed task's pull request (components/task-review.ts): the two fields it is opened with and the words its agent
// writes for them, then its state on the host and what can be done there (merge, ready for review, a review through T3
// Code, failing checks or a review handed to the agent), and its review threads, read on a press and shown under their
// lines in the diff.

import type { TaskPullRequest } from '../../shared/ipc.ts';
import { pullRequestWords } from '../../shared/tasks.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { FieldsOf } from '../lib/fields-of.ts';
import { withClosingLine } from '../../shared/task-issue.ts';
import type { ReviewThread } from '../../shared/review-threads.ts';
import { hosted, ofOrca } from './review-hosts.ts';
import type { TaskReview } from './task-review.ts';

/** What the part reads and calls on the review. */
type Host = Pick<TaskReview, 'busy' | 'deps' | 'diffEl' | 'diffRows' | 'draw' | 'drawn' | 'messageEl' | 'refresh' | 'row'>;

export class ReviewPullRequest {
  private readonly host: Host;
  /** The task's pull request on its host, or the two fields it is opened with. */
  readonly pullEl = h('div', { class: 'task-pr', hidden: true });
  private readonly pullTitleEl = h('input', { class: 'task-message task-pr-title', type: 'text', placeholder: 'Title of the pull request', spellcheck: false, attrs: { 'aria-label': 'Title of the pull request', maxlength: '256' } });
  /** The task whose landing words its agent is writing now (one ask fills the commit message and the pull request). */
  wordsFor: string | null = null;
  private readonly pullBodyEl = h('textarea', { class: 'task-pr-body', spellcheck: false, placeholder: 'What changed, and why', attrs: { rows: '3', 'aria-label': 'What the pull request says' } });
  /** What the host's program said of the task's pull request (null while asking), for the task it was asked for. */
  pull: { taskId: string; value: TaskPullRequest | null } | null = null;
  /** The pull request's review threads, as last read from the host on a press. */
  threads: { taskId: string; list: ReviewThread[] | null; message: string } | null = null;
  /** Replies being written, by thread (kept over a redraw); and resolved threads unfolded to be read. */
  private readonly replies = new Map<string, string>();
  readonly unfolded = new Set<string>();
  /** A pull request is being written: its title and body, before it is opened. */
  proposing = false;
  /** A review of the pull request is being written (a T3 thread: submitted through T3 Code): its words, then the verdict. */
  private reviewing = false;
  private readonly verdictFieldEl = h('input', { class: 'field task-pr-verdict-field', type: 'text', placeholder: 'What you would say in the review (optional)', spellcheck: true, attrs: { 'aria-label': 'What the review says', maxlength: '60000' } });
  private pullDraft = true;
  /** Each task's own words in the fields above. */
  private readonly words = new FieldsOf(this.pullTitleEl, this.pullBodyEl);
  private readonly verdicts = new FieldsOf(this.verdictFieldEl);

  constructor(host: Host) {
    this.host = host;
  }

  /** Another task is shown: what was being written for the last one is put aside (its words are kept). */
  leave(): void {
    this.proposing = false;
    this.reviewing = false;
  }

  // ----- the task's pull request -----

  /** Pull request… was pressed: its two fields, the title from the task's, and words that close the issue it began from. */
  propose(): void {
    const task = this.host.row?.task;
    if (!task) return;
    this.proposing = true;
    this.words.show(task.id);
    if (this.pullTitleEl.value === '') this.pullTitleEl.value = task.title.replace(/…$/, '');
    // Started from an issue: the body closes it on merge, in words the user sees and may remove.
    if (task.issue) this.pullBodyEl.value = withClosingLine(this.pullBodyEl.value, task.issue);
    this.host.draw();
    this.pullTitleEl.focus();
    this.pullTitleEl.select();
  }

  /**
   * What is known of the task's pull request. When a task is shown, the last known state is read from the task itself
   * (opening the review asks no host); with `ask` (a press), the host's program is asked for its current state.
   */
  askPull(ask = false): void {
    const task = this.host.row?.task;
    if (!task || !task.branch || task.phase !== 'ready') return;
    const taskId = task.id;
    if (this.pull?.taskId !== taskId) this.pull = { taskId, value: null };
    void api
      .invoke('task:pr', { taskId, ask })
      .then((value) => {
        if (this.pull?.taskId !== taskId) return;
        if (ask && !value.ok && value.message) this.host.deps.report(value.message);
        this.pull = { taskId, value };
        this.host.draw();
      })
      .catch(() => undefined);
  }

  /** Runs an action on a pull request; the host's answer is shown from then on. */
  private async pullAct(run: (taskId: string) => Promise<TaskPullRequest>): Promise<boolean> {
    const task = this.host.row?.task;
    if (!task || this.host.busy !== null) return false;
    let ok = false;
    this.host.busy = 'pr';
    this.host.draw();
    try {
      const value = await run(task.id);
      ok = value.ok;
      if (!value.ok && value.message) this.host.deps.report(value.message);
      if (value.ok) {
        this.pull = { taskId: task.id, value };
        // (Another task may be shown by now, with its own being written.)
        if (this.host.row?.task.id === task.id) this.proposing = false;
      }
    } catch (error) {
      this.host.deps.report(error);
    }
    this.host.busy = null;
    this.host.refresh(true);
    this.host.draw();
    return ok;
  }

  /** Opens the pull request with the title and the words written for it. */
  private async open(): Promise<void> {
    const taskId = this.host.row?.task.id;
    const [title, body, draft] = [this.pullTitleEl.value, this.pullBodyEl.value, this.pullDraft];
    if (taskId && (await this.pullAct(() => api.invoke('task:pr-create', { taskId, title, body, draft })))) this.words.done(taskId);
  }

  /**
   * Asks the task's agent once for the words its changes land with: the commit message's subject goes into the commit
   * field, the title and body into the pull request's fields. Overwrites only when the answer is for the task still shown.
   */
  async writeWords(): Promise<void> {
    const task = this.host.row?.task;
    if (!task || this.wordsFor !== null) return;
    this.wordsFor = task.id;
    this.host.draw();
    const answer = await api.invoke('task:words', { taskId: task.id }).catch((error: unknown) => ({ ok: false as const, message: error instanceof Error ? error.message : String(error) }));
    this.wordsFor = null;
    if (this.host.row?.task.id === task.id) {
      if (answer.ok) {
        this.host.messageEl.value = answer.commit.split('\n')[0]!.trim();
        this.words.show(task.id);
        this.pullTitleEl.value = answer.title;
        this.pullBodyEl.value = this.host.row.task.issue ? withClosingLine(answer.body, this.host.row.task.issue) : answer.body;
      } else this.host.deps.report(answer.message);
    }
    this.host.draw();
  }

  drawPull(): void {
    const task = this.host.row!.task;
    const value = this.pull?.taskId === task.id ? this.pull.value : null;
    const pr = value?.pr ?? null;
    const orca = ofOrca(task) && task.branch !== null && task.repository;
    const shown = orca || (value !== null && value.available && task.branch !== null && task.phase === 'ready' && (this.proposing || pr !== null));
    const t3 = hosted(task);
    const key = JSON.stringify([task.id, shown, this.proposing, this.pullDraft, pr, this.host.busy, this.wordsFor, this.threadsWords(task.id), t3, this.reviewing]);
    this.pullEl.hidden = !shown;
    if (key === this.host.drawn.pull) return;
    this.host.drawn.pull = key;
    clear(this.pullEl);
    if (!shown) return;
    // An Orca chat's pull requests are Orca's (its own window opens, merges and reviews them): said, with the way there.
    if (orca) {
      this.pullEl.append(
        h(
          'div',
          { class: 'task-pr-line task-pr-orca' },
          h('span', { class: 'task-pr-words' }, 'Pull requests of this chat are opened and merged in Orca.'),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn sm ghost task-open-orca', type: 'button', title: 'Opens Orca, where this chat’s pull request is opened, reviewed and merged', on: { click: () => void api.invoke('hosts:open', { hostId: 'orca' }).catch((error: unknown) => this.host.deps.report(error)) } }, 'Open Orca'),
        ),
      );
      return;
    }
    const busy = this.host.busy !== null;
    const button = (label: string, title: string, run: () => void, options: { primary?: boolean; quiet?: boolean; pressed?: boolean } = {}): HTMLButtonElement =>
      h('button', { class: `btn sm${options.primary ? ' primary' : ''}${options.quiet ? ' ghost' : ''}`, type: 'button', title, disabled: busy, attrs: options.pressed === undefined ? {} : { 'aria-pressed': String(options.pressed) }, on: { click: run } }, label);
    if (this.proposing) {
      this.pullEl.append(
        this.pullTitleEl,
        this.pullBodyEl,
        h(
          'div',
          { class: 'task-pr-line' },
          button(this.pullDraft ? 'As a draft' : 'Ready for review', this.pullDraft ? 'Opened as a draft: nobody is asked to review it yet' : 'Opened ready: its reviewers are asked at once', () => ((this.pullDraft = !this.pullDraft), this.host.draw()), { quiet: true, pressed: this.pullDraft }),
          h('span', { class: 'spacer' }),
          // The agent writes the title and body from the changes (after the repository's template); they stay editable.
          // T3 Code writes them itself where left empty, so it is not asked from here.
          ...(t3 ? [] : [button(this.wordsFor === task.id ? 'Writing…' : 'Write it', 'The task’s agent writes the title and the body from its changes', () => void this.writeWords(), { quiet: true })]),
          button('Cancel', 'No pull request', () => ((this.proposing = false), this.host.draw()), { quiet: true }),
          button('Open it', t3 ? 'Pushes the branch and opens the pull request through T3 Code; the title and the words are yours, T3 Code writes what is left empty' : 'Pushes the branch and opens the pull request on the host', () => void this.open(), { primary: true }),
        ),
        ...(t3 ? [h('p', { class: 'task-pr-note' }, 'Through T3 Code: it pushes what is not pushed, opens the pull request on the host and links it to the thread.')] : []),
      );
      return;
    }
    if (!pr) return;
    const open = pr.state === 'open';
    const mergeBtn: HTMLButtonElement | null =
      open && !pr.draft ? button('Merge on the host…', pr.mergeable === false ? 'The host says it does not merge as it stands' : t3 ? 'Merges it on the host through T3 Code, in a way the host allows; asks first, and which way' : 'Merges it on the host in a way the host allows; asks first, and which way', () => {
            // The menu of other merge methods, if the host allows them, opens under this button.
            const at = mergeBtn!.getBoundingClientRect();
            void this.pullAct((taskId) => api.invoke('task:pr-land', { taskId, x: at.left, y: at.bottom + 4 }));
          }, { primary: pr.review === 'approved' && pr.checks.failed === 0 }) : null;
    this.pullEl.append(
      h(
        'div',
        { class: 'task-pr-line' },
        h('button', { class: 'btn sm ghost task-pr-number', type: 'button', title: 'Opens the pull request as a tab', on: { click: () => void api.invoke('item:open-url', { input: pr.url, background: false }).catch((error: unknown) => this.host.deps.report(error)) } }, `#${pr.number}`),
        h('span', { class: 'task-pr-words' }, pullRequestWords(pr)),
        h('span', { class: 'spacer' }),
        h('button', { class: 'iconbtn sm', type: 'button', title: 'Ask the host where it stands now', disabled: busy, on: { click: () => this.askPull(true) } }, icon('reload', 12)),
        // Its line review threads, read from the host on this press, then shown under their lines in the diff.
        button(this.threadsWords(task.id), 'Reads the comments on its lines from the host and shows them under their lines', () => void this.readThreads(), { quiet: true }),
        // The host's feedback goes to the task's agent: failing checks to fix, a review to answer.
        open && task.threadId && pr.failing.length + pr.checks.failed > 0 ? button('Fix Checks', 'Hands the failing checks, by name and address, to the agent, to find out why and fix them', () => void this.handPull('checks')) : null,
        open && task.threadId && (pr.review === 'changes' || pr.reviews.some((review) => review.body.trim() !== '')) ? button('Answer Review', 'Hands what the reviewers said, and their comments on lines (asked of the host now), to the agent, to answer each point', () => void this.handPull('review')) : null,
        open && pr.draft ? button('Ready for review', 'Marks the draft as ready: its reviewers are asked', () => void this.pullAct((taskId) => api.invoke('task:pr-ready', { taskId }))) : null,
        // The user's own review, submitted through T3 Code (approve, or request changes), with its words.
        open && t3 && !this.reviewing ? button('Review…', 'Approve the pull request, or ask for changes, through T3 Code', () => (this.verdicts.show(task.id), (this.reviewing = true), this.host.draw(), this.verdictFieldEl.focus()), { quiet: true }) : null,
        mergeBtn,
      ),
      ...(open && t3 && this.reviewing
        ? [
            h(
              'div',
              { class: 'task-pr-line task-pr-verdict' },
              this.verdictFieldEl,
              button('Approve', 'Approves the pull request on the host, through T3 Code', () => void this.submitReview('approve'), { primary: true }),
              button('Request Changes', 'Asks for changes on the host, through T3 Code (say what in the field)', () => void this.submitReview('request-changes')),
              button('Cancel', 'No review', () => ((this.reviewing = false), this.host.draw()), { quiet: true }),
            ),
          ]
        : []),
      // What reviewers wrote, newest last: read here, answered on the host or by the agent.
      ...pr.reviews.slice(-3).map((review) => h('p', { class: 'task-pr-review' }, h('b', {}, review.author || 'A reviewer'), ` ${review.state === 'approved' ? 'approved' : review.state === 'changes' ? 'asks for changes' : 'wrote'}${review.body.trim() ? `: ${review.body.trim().slice(0, 600)}` : ''}`)),
    );
  }

  /** Sends the review's verdict and words to the host through T3 Code, then empties the field. */
  private async submitReview(verdict: 'approve' | 'request-changes'): Promise<void> {
    const body = this.verdictFieldEl.value.trim();
    if (verdict === 'request-changes' && body === '') {
      this.host.deps.report('Say what should change: the host wants words with a request for changes');
      this.verdictFieldEl.focus();
      return;
    }
    const taskId = this.host.row?.task.id;
    if (!taskId || !(await this.pullAct(() => api.invoke('task:pr-review', { taskId, verdict, body })))) return;
    this.verdicts.done(taskId);
    if (this.host.row?.task.id === taskId) this.reviewing = false;
    this.host.draw();
  }

  // ----- the pull request's review threads -----

  /** The threads button's words: read or not, how many, how many open. */
  private threadsWords(taskId: string): string {
    const read = this.threads?.taskId === taskId ? this.threads.list : null;
    if (read === null) return 'Threads';
    const open = read.filter((thread) => !thread.resolved).length;
    return read.length === 0 ? 'No Threads' : `${read.length} ${read.length === 1 ? 'Thread' : 'Threads'}${open > 0 && open < read.length ? ` · ${open} Open` : ''}`;
  }

  /** Reads the threads from the host, only on the user's press. */
  async readThreads(): Promise<void> {
    const task = this.host.row?.task;
    if (!task) return;
    try {
      const { threads, message } = await api.invoke('task:pull-threads', { taskId: task.id });
      if (message) this.host.deps.report(message);
      this.threads = { taskId: task.id, list: message ? null : threads, message };
    } catch (error) {
      this.host.deps.report(error);
    }
    this.host.draw();
  }

  /**
   * The shown file's threads, each under its line (on its side: as it is now, or as it was); those whose lines changed
   * since, or that sit on lines the diff does not show, go above the diff, marked as such.
   */
  placeThreads(path: string): void {
    const task = this.host.row?.task;
    const list = task && this.threads?.taskId === task.id ? (this.threads.list ?? []) : [];
    const mine = list.filter((thread) => thread.path === path);
    if (mine.length === 0) return;
    const away: ReviewThread[] = [];
    for (const thread of mine) {
      const index = thread.line === null ? -1 : this.host.diffRows.findIndex((row) => row.line === thread.line && row.was === (thread.side === 'LEFT'));
      const at = index < 0 ? null : this.host.diffEl.querySelector<HTMLElement>(`.line[data-i="${index}"]`);
      // In two columns the card goes under the row of both sides.
      const anchor = at?.closest<HTMLElement>('.split-row') ?? at;
      if (anchor) anchor.after(this.threadCard(thread));
      else away.push(thread);
    }
    if (away.length > 0) this.host.diffEl.prepend(h('div', { class: 'tthr-away' }, h('p', { class: 'tthr-away-says' }, `${away.length === 1 ? 'A thread' : `${away.length} threads`} on lines that changed since, or are not shown here`), ...away.map((thread) => this.threadCard(thread))));
  }

  /** One thread: who said what, a reply field, resolve or reopen. A resolved thread is folded until opened. */
  private threadCard(thread: ReviewThread): HTMLElement {
    const task = this.host.row!.task;
    const folded = thread.resolved && !this.unfolded.has(thread.id);
    const when = (at: string): string => {
      const t = Date.parse(at);
      return Number.isFinite(t) ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    };
    const resolveBtn = h('button', { class: 'btn sm ghost tthr-resolve', type: 'button', title: thread.resolved ? 'Opens the thread again on the host' : 'Marks the thread resolved on the host' }, thread.resolved ? 'Unresolve' : 'Resolve');
    resolveBtn.addEventListener('click', () => {
      resolveBtn.disabled = true;
      void api.invoke('task:pull-resolve', { taskId: task.id, threadId: thread.id, resolved: !thread.resolved }).then(
        ({ ok, message }) => (ok ? void this.readThreads() : (this.host.deps.report(message), (resolveBtn.disabled = false))),
        (error: unknown) => (this.host.deps.report(error), (resolveBtn.disabled = false)),
      );
    });
    const head = h(
      'div',
      { class: 'tthr-head' },
      h('button', { class: 'tthr-fold', type: 'button', attrs: { 'aria-expanded': String(!folded) }, title: folded ? 'Shows the thread' : thread.resolved ? 'Folds the thread' : '', disabled: !thread.resolved, on: { click: () => (this.unfolded.has(thread.id) ? this.unfolded.delete(thread.id) : this.unfolded.add(thread.id), this.host.draw()) } },
        icon(thread.resolved ? 'check' : 'note', 12),
        h('span', {}, `${thread.resolved ? 'Resolved · ' : ''}${thread.outdated ? 'Outdated · ' : ''}${thread.comments.length} ${thread.comments.length === 1 ? 'comment' : 'comments'}${thread.line !== null ? ` · line ${thread.line}${thread.side === 'LEFT' ? ' (as it was)' : ''}` : ''}`),
      ),
      resolveBtn,
    );
    const card = h('div', { class: `tthr${thread.resolved ? ' resolved' : ''}`, dataset: { thread: thread.id } }, head);
    if (folded) return card;
    for (const comment of thread.comments)
      card.append(h('div', { class: 'tthr-c' }, h('div', { class: 'tthr-who' }, h('b', {}, comment.author), h('span', {}, when(comment.at))), h('div', { class: 'tthr-body' }, comment.body)));
    const field = h('input', { class: 'tthr-field', type: 'text', placeholder: 'Reply', spellcheck: true, attrs: { 'aria-label': 'Your reply in the thread', maxlength: '20000' } });
    field.value = this.replies.get(thread.id) ?? '';
    field.addEventListener('input', () => this.replies.set(thread.id, field.value));
    const send = (): void => {
      const words = field.value.trim();
      // GitHub answers a thread through its first comment (it has no reply to a reply).
      const first = thread.comments[0];
      if (words === '' || !first) return;
      void api.invoke('task:pull-reply', { taskId: task.id, commentId: first.id, body: words }).then(
        ({ ok, message }) => {
          if (ok) {
            this.replies.delete(thread.id);
            void this.readThreads();
          } else if (message) this.host.deps.report(message);
        },
        (error: unknown) => this.host.deps.report(error),
      );
    };
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        send();
      }
    });
    card.append(h('div', { class: 'tthr-reply' }, field, h('button', { class: 'btn sm', type: 'button', on: { click: send } }, 'Reply')));
    return card;
  }

  /** Hands the pull request's failing checks or its review to the task's agent; its conversation comes to the front. */
  private async handPull(what: 'checks' | 'review'): Promise<void> {
    const task = this.host.row?.task;
    if (!task) return;
    try {
      await api.invoke('task:pr-hand', { taskId: task.id, what });
      if (task.tabId) await api.invoke('item:activate', { itemId: task.tabId });
    } catch (error) {
      this.host.deps.report(error);
    }
  }
}
