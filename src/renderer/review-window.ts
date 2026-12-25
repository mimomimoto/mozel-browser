// A task's review in its own window (main/conversation-window.ts): the main window's drawer component (components/task-review.ts,
// TaskReview), fed the same events, for one task. What it hands off (the task's tab, a comment for its conversation's
// field, a new task) goes to the main window, which comes to the front. Its title follows the task's name; main closes
// it when the task is archived.

import './styles/app.css';
// First: keys of an open composition belong to the input method, before any field sees them.
import './lib/composing.ts';
import type { Settings } from '../shared/ipc.ts';
import { TaskReview } from './components/tasks.ts';
import { api } from './lib/api.ts';
import { setCodePalette } from './lib/code-colours.ts';
import { markPlatform } from './lib/platform.ts';
import { followScheme } from './lib/scheme.ts';
import { ownWindow } from './own-window.ts';

markPlatform();
followScheme();

const { id: taskId, store, body, report, run, title, feed } = ownWindow({ rootClass: 'rvwin', bodyClass: 'cvwin-body rvwin-body' });

let homeDir: string | undefined;
const review = new TaskReview(body, {
  report,
  homeDir: () => homeDir,
  solo: true,
  activate: (itemId) => run(api.invoke('review:in-main', { what: 'tab', itemId })),
  // The conversation's tab comes to the front in the main window, with the text in its field.
  comment: (itemId, text) => run(api.invoke('review:in-main', { what: 'comment', itemId, text })),
  newTask: () => run(api.invoke('review:in-main', { what: 'new-task' })),
  // Done (landed, archived): the window closes; the task stays in the main window.
  close: () => window.close(),
});

const looks = (settings: Settings): void => {
  review.setLook({ split: settings.reviewSplit, ignoreSpace: settings.reviewIgnoreSpace });
  setCodePalette(settings.terminal.palette);
};

store.subscribe((state) => {
  const task = state.tasks.find((candidate) => candidate.id === taskId);
  if (task) title(task.title);
  review.render(state);
});

api.on('term:sessions', (sessions) => store.update({ sessions }));
api.on('settings:changed', looks);

void Promise.all([feed.start(), api.invoke('app:info'), api.invoke('settings:get'), api.invoke('task:list'), api.invoke('agent:list'), api.invoke('term:list')])
  .then(([snapshot, info, settings, tasks, threads, sessions]) => {
    homeDir = info.homeDir;
    looks(settings);
    store.update({ snapshot, info, tasks, threads, sessions });
    review.show(taskId);
    review.opened();
  })
  .catch(report);
