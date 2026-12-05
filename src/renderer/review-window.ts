// A task's review in a window of its own (main/conversation-window.ts): the same component as the main window's
// drawer (components/tasks.ts, TaskReview), fed the same events, for the one task it was opened for (whatever tab is
// in front in the main window). What it hands off goes to the main window, which comes to the front: the task's tab, a
// comment for its conversation's field, a new task. Its title follows the task's name; when the task is archived, main
// closes this window.

import './styles/app.css';
// First of all: an open composition's keys belong to the input method, before any field sees them.
import './lib/composing.ts';
import type { Settings } from '../shared/ipc.ts';
import { TaskReview } from './components/tasks.ts';
import { api } from './lib/api.ts';
import { h } from './lib/dom.ts';
import { markPlatform } from './lib/platform.ts';
import { followScheme } from './lib/scheme.ts';
import { Store } from './store.ts';

markPlatform();
followScheme();

const taskId = decodeURIComponent(window.location.hash.slice(1));
const store = new Store();
const titleEl = h('span', { class: 'cvwin-title' });
const head = h('header', { class: 'cvwin-head' }, titleEl);
const body = h('div', { class: 'cvwin-body rvwin-body' });
const toastEl = h('div', { class: 'toast cvwin-toast', hidden: true, attrs: { role: 'status' } });
const root = document.getElementById('cvwin')!;
root.classList.add('rvwin');
root.append(head, body, toastEl);

let toastTimer: number | null = null;
function report(error: unknown): void {
  const message = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  toastEl.textContent = message;
  toastEl.hidden = false;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.hidden = true), 3500);
}
const run = (promise: Promise<unknown>): void => void promise.catch(report);

let homeDir: string | undefined;
const review = new TaskReview(body, {
  report,
  homeDir: () => homeDir,
  solo: true,
  activate: (itemId) => run(api.invoke('review:in-main', { what: 'tab', itemId })),
  // The conversation's tab comes to the front in the main window, with the text in its field.
  comment: (itemId, text) => run(api.invoke('review:in-main', { what: 'comment', itemId, text })),
  newTask: () => run(api.invoke('review:in-main', { what: 'new-task' })),
  // Done (landed, archived): the window closes; the task stays where it is in the main window.
  close: () => window.close(),
});

const looks = (settings: Settings): void => review.setLook({ split: settings.reviewSplit, ignoreSpace: settings.reviewIgnoreSpace });

let drawnTitle = '';
store.subscribe((state) => {
  const task = state.tasks.find((candidate) => candidate.id === taskId);
  if (task && task.title !== drawnTitle) {
    drawnTitle = task.title;
    titleEl.textContent = task.title;
    document.title = task.title;
  }
  review.render(state);
});

api.on('state:update', (snapshot) => store.update({ snapshot }));
api.on('tasks:update', (tasks) => store.update({ tasks }));
api.on('agents:update', (threads) => store.update({ threads }));
api.on('term:sessions', (sessions) => store.update({ sessions }));
api.on('settings:changed', looks);

void Promise.all([api.invoke('state:get'), api.invoke('app:info'), api.invoke('settings:get'), api.invoke('task:list'), api.invoke('agent:list'), api.invoke('term:list')])
  .then(([snapshot, info, settings, tasks, threads, sessions]) => {
    homeDir = info.homeDir;
    looks(settings);
    store.update({ snapshot, info, tasks, threads, sessions });
    review.show(taskId);
    review.opened();
  })
  .catch(report);
