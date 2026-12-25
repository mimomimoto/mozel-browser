// What a review of a task's changes by a chosen agent found (components/task-review.ts): findings by weight, each
// opening its file at its line, and those put aside on request.

import { WEIGHT_WORDS, type FindingsState } from '../../shared/findings.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import type { TaskReview } from './task-review.ts';

/** What the part reads and calls on the review. */
type Host = Pick<TaskReview, 'changes' | 'deps' | 'draw' | 'drawn' | 'loadDiff' | 'row' | 'scope' | 'taskId' | 'tools' | 'turn'>;

export class ReviewFindings {
  private readonly host: Host;
  /** A review of the task's changes by a chosen agent: findings by weight. */
  readonly findingsEl = h('section', { class: 'task-findings', hidden: true, attrs: { 'aria-label': 'What a review found' } });
  findings: { taskId: string; state: FindingsState | null } | null = null;
  /** Whether findings put aside are shown too. */
  private showAside = false;

  constructor(host: Host) {
    this.host = host;
  }

  // ----- a review's findings -----

  askFindings(): void {
    const taskId = this.host.taskId;
    if (!taskId) return;
    if (this.findings?.taskId !== taskId) {
      this.findings = { taskId, state: null };
      this.showAside = false;
    }
    void api
      .invoke('review:state', { taskId })
      .then((state) => {
        if (this.host.taskId !== taskId) return;
        this.findings = { taskId, state };
        this.host.draw();
      })
      .catch(() => undefined);
  }

  /**
   * The review section: the agents that can review (the task's own first), or the one at work; then the findings,
   * heaviest first, each with where it is (a press shows the line), why, the reviewer's fix, Fix and Put Aside; Fix All
   * Open for the rest. A task whose agent runs in a terminal copies instead of handing over.
   */
  drawFindings(): void {
    const task = this.host.row?.task;
    const state = task && this.findings?.taskId === task.id ? this.findings.state : null;
    // A finding's place can be pressed only where its file is among the task's changed files.
    const listedFiles = task && this.host.changes?.taskId === task.id ? (this.host.changes.value?.files.map((file) => file.path) ?? []) : null;
    const key = JSON.stringify([task?.id, state, this.host.turn !== null, this.showAside, task?.threadId ?? null, listedFiles]);
    if (key === this.host.drawn.findings) return;
    this.host.drawn.findings = key;
    clear(this.findingsEl);
    this.findingsEl.hidden = !task || !state || this.host.turn !== null || (!state.findings && (!state.can || state.reviewers.length === 0));
    if (this.findingsEl.hidden || !task || !state) return;
    const conversation = task.threadId !== null;
    const run = (presetId: string): void => void api.invoke('review:run', { taskId: task.id, presetId }).catch((error: unknown) => this.host.deps.report(error));
    const handOn = (ids: string[] | null): void => void api.invoke(conversation ? 'review:fix' : 'review:copy', { taskId: task.id, ids }).catch((error: unknown) => this.host.deps.report(error));
    const found = state.findings;
    // The bar: who reviews (or is reviewing), and whether the findings still match the current changes.
    const bar = h('div', { class: 'task-findings-bar' });
    if (state.running) bar.append(h('p', { class: 'task-findings-said', attrs: { role: 'status' } }, `${state.running.name} is reading the changes…`));
    else {
      bar.append(h('span', { class: 'task-findings-label' }, icon('check', 12), found ? 'Review again with' : 'Review with'));
      for (const reviewer of state.reviewers)
        bar.append(
          h(
            'button',
            { class: 'btn sm ghost task-findings-by', type: 'button', disabled: !state.can, title: `${reviewer.name} reads the changes, changing nothing, and lists what is wrong by weight`, on: { click: () => run(reviewer.presetId) } },
            reviewer.name,
          ),
        );
    }
    this.findingsEl.append(bar);
    if (state.error) this.findingsEl.append(h('p', { class: 'task-findings-error', attrs: { role: 'alert' } }, `The review could not be written: ${state.error}`));
    if (!found) return;
    if (state.stale) this.findingsEl.append(h('p', { class: 'task-findings-said' }, `The changes moved on since ${found.by.name} reviewed them.`));
    const open = found.items.filter((item) => item.state === 'open');
    const aside = found.items.filter((item) => item.state === 'dismissed');
    const sent = found.items.filter((item) => item.state === 'sent');
    if (found.items.length === 0) {
      this.findingsEl.append(h('p', { class: 'task-findings-said' }, `${found.by.name} found nothing wrong.`));
      return;
    }
    this.findingsEl.append(
      h(
        'div',
        { class: 'task-findings-head' },
        h('span', { class: 'task-findings-count' }, [`${found.by.name}: ${open.length} open`, sent.length > 0 ? `${sent.length} handed on` : '', aside.length > 0 ? `${aside.length} put aside` : ''].filter(Boolean).join(' · ')),
        open.length > 1
          ? h('button', { class: 'btn sm task-findings-all', type: 'button', title: conversation ? 'Hands every open finding to the task’s agent, the heaviest first' : 'Copies every open finding, to paste into the agent’s terminal', on: { click: () => handOn(null) } }, conversation ? `Fix All ${open.length}` : `Copy All ${open.length}`)
          : null,
      ),
    );
    const changes = this.host.changes?.taskId === task.id ? this.host.changes.value : undefined;
    for (const item of found.items) {
      if (item.state === 'dismissed' && !this.showAside) continue;
      const listed = item.file ? changes?.files.find((file) => file.path === item.file) : undefined;
      const where = item.file
        ? h(
            'button',
            {
              class: 'task-finding-where',
              type: 'button',
              disabled: !listed,
              title: listed ? 'Shows the line in the file’s change' : 'Not among the files the task changed',
              on: {
                click: () => {
                  if (!listed) return;
                  this.host.scope = { taskId: task.id, sha: null };
                  if (item.line !== null) this.host.tools.found = { path: listed.path, line: item.line, was: false };
                  void this.host.loadDiff(task.id, listed.path, listed.untracked);
                },
              },
            },
            h('bdi', {}, item.file),
            item.line !== null ? `:${item.line}` : '',
          )
        : null;
      const actions =
        item.state === 'open'
          ? [
              h('button', { class: 'btn sm primary task-finding-fix', type: 'button', title: conversation ? 'Hands it to the task’s agent, to check and fix' : 'Copies it, to paste into the agent’s terminal', on: { click: () => handOn([item.id]) } }, conversation ? 'Fix' : 'Copy'),
              h('button', { class: 'btn sm ghost task-finding-aside', type: 'button', title: 'Not a problem, or not now: put it aside', on: { click: () => void api.invoke('review:mark', { taskId: task.id, ids: [item.id], state: 'dismissed' }).catch((error: unknown) => this.host.deps.report(error)) } }, 'Put Aside'),
            ]
          : item.state === 'sent'
            ? [h('span', { class: 'task-finding-state' }, icon('check', 11), 'Handed on')]
            : [h('button', { class: 'btn sm ghost task-finding-back', type: 'button', title: 'Open again', on: { click: () => void api.invoke('review:mark', { taskId: task.id, ids: [item.id], state: 'open' }).catch((error: unknown) => this.host.deps.report(error)) } }, 'Bring Back')];
      this.findingsEl.append(
        h(
          'article',
          { class: `task-finding ${item.weight} ${item.state}`, dataset: { id: item.id } },
          h('div', { class: 'task-finding-head' }, h('span', { class: `task-finding-weight ${item.weight}` }, WEIGHT_WORDS[item.weight].name), h('strong', { class: 'task-finding-title' }, item.title)),
          where,
          h('p', { class: 'task-finding-detail' }, item.detail),
          item.fix ? h('p', { class: 'task-finding-way' }, h('span', {}, 'Fix: '), item.fix) : null,
          h('div', { class: 'task-finding-actions' }, ...actions),
        ),
      );
    }
    if (aside.length > 0)
      this.findingsEl.append(
        h(
          'button',
          {
            class: 'btn sm ghost task-findings-aside',
            type: 'button',
            on: {
              click: () => {
                this.showAside = !this.showAside;
                this.host.drawn.findings = '';
                this.drawFindings();
              },
            },
          },
          this.showAside ? 'Hide What Was Put Aside' : `Show ${aside.length} Put Aside`,
        ),
      );
  }
}
