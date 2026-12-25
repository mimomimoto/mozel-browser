// What the windows for one thing share (a conversation, a task's review): the head with its title, the toast that says
// what went wrong, and the store, fed by main as the main window's is.

import { StateFeed } from '../shared/state-patch.ts';
import { api, errorWords } from './lib/api.ts';
import { h } from './lib/dom.ts';
import { Store } from './store.ts';

const TOAST_MS = 3500;

interface OwnWindow {
  /** What the window is for: the id its address names. */
  id: string;
  store: Store;
  body: HTMLElement;
  /** Says an error in the toast. */
  report: (error: unknown) => void;
  run: (promise: Promise<unknown>) => void;
  /** The window goes by the name of what it shows. */
  title: (text: string) => void;
  feed: StateFeed;
}

/** Builds the page into `#cvwin`. `parts`: what stands between the body and the toast. */
export function ownWindow({ rootClass, bodyClass = 'cvwin-body', parts = [] }: { rootClass?: string; bodyClass?: string; parts?: HTMLElement[] } = {}): OwnWindow {
  const store = new Store();
  const titleEl = h('span', { class: 'cvwin-title' });
  const body = h('div', { class: bodyClass });
  const toastEl = h('div', { class: 'toast cvwin-toast', hidden: true, attrs: { role: 'status' } });
  const root = document.getElementById('cvwin')!;
  if (rootClass) root.classList.add(rootClass);
  root.append(h('header', { class: 'cvwin-head' }, titleEl), body, ...parts, toastEl);

  let toastTimer: number | null = null;
  const report = (error: unknown): void => {
    toastEl.textContent = errorWords(error);
    toastEl.hidden = false;
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toastEl.hidden = true), TOAST_MS);
  };
  let named = '';
  const feed = new StateFeed(() => api.invoke('state:get'), (snapshot) => store.update({ snapshot }));
  api.on('state:update', (change) => feed.take(change));
  api.on('tasks:update', (tasks) => store.update({ tasks }));
  api.on('agents:update', (threads) => store.update({ threads }));
  return {
    id: decodeURIComponent(window.location.hash.slice(1)),
    store,
    body,
    report,
    run: (promise) => void promise.catch(report),
    title: (text) => {
      if (text === named) return;
      named = text;
      titleEl.textContent = text;
      document.title = text;
    },
    feed,
  };
}
