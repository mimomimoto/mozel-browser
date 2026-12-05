// Asking from the chrome page (shared/ask.ts). A question is drawn by the ask view above everything; this page says
// what it is about, and where that stands for as long as the question is up: main asks (`ask:locate`), and every frame
// the place is measured again and reported when it has moved (a resized sidebar, a redrawn row).

import type { About, Answer, Geometry, Question, Rect } from '../../shared/ask.ts';
import { api } from './api.ts';
import { keyboardDriven } from './input.ts';

/** Finds what a question is about, each time it is looked for: rows are drawn again while it is up. */
export type Finder = () => HTMLElement | null;

export interface AskPlaces {
  /** Where the address of a tab's page is shown: the sidebar's field, or the bar of its pane (also while the sidebar is away). */
  address: (itemId: string | null) => HTMLElement | null;
  item: (itemId: string) => HTMLElement | null;
  pane: (itemId: string) => HTMLElement | null;
  space: (spaceId: string) => HTMLElement | null;
  /** The question stands beside something in the sidebar: a sidebar that is only out for now stays out. */
  hold: (on: boolean) => void;
}

/** What marks the thing a question is about while it is up (app.css). */
const ASKED = 'asked';

let places: AskPlaces | null = null;
const finders = new Map<string, Finder>();
let counter = 0;
let tracked: { id: string; about: About; said: string; held: boolean; frame: number } | null = null;

/** Keeps `finder` under a name main can ask for (`{ at: 'element', token }`); `forget` it afterwards. */
export function keep(finder: Finder): string {
  const token = `e${(counter += 1)}`;
  finders.set(token, finder);
  return token;
}

export function forget(token: string): void {
  finders.delete(token);
}

/** Asks, beside `where` (a place by name, or whatever the finder returns). Resolves with the answer; null when it went away unanswered. */
export async function ask(question: Question, where: About | Finder): Promise<Answer | null> {
  const token = typeof where === 'function' ? keep(where) : null;
  const about: About = token ? { at: 'element', token } : (where as About);
  try {
    // What the keyboard asked for is simply there (keyboard-driven changes never animate).
    return await api.invoke('ask:open', { question, about, still: keyboardDriven() });
  } finally {
    if (token) forget(token);
  }
}

/** Asks and says whether the deed was chosen (its plain yes, or the yes that destroys). */
export async function confirmed(question: Question, where: About | Finder): Promise<boolean> {
  const answer = await ask(question, where);
  const role = question.actions.find((action) => action.id === answer?.action)?.role;
  return role === 'go' || role === 'destroy';
}

function find(about: About): HTMLElement | null {
  if (!places) return null;
  switch (about.at) {
    case 'window':
      return null;
    case 'address':
      return places.address(about.itemId);
    case 'item':
      return places.item(about.itemId);
    case 'pane':
      return places.pane(about.itemId);
    case 'space':
      return places.space(about.spaceId);
    case 'element':
      return finders.get(about.token)?.() ?? null;
  }
}

const whole = (rect: DOMRect): Rect => ({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });

function measure(about: About): { geometry: Geometry; el: HTMLElement | null } {
  const win = { width: window.innerWidth, height: window.innerHeight };
  const nowhere = { geometry: { window: win, anchor: null, beside: null, over: false }, el: null };
  const el = find(about);
  if (!el?.isConnected) return nowhere;
  const rect = el.getBoundingClientRect();
  // Not on screen (a folded sidebar is parked beyond the edge, a hidden bar has no size): no place.
  if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0 || rect.left >= win.width || rect.top >= win.height) return nowhere;
  const rail = el.closest<HTMLElement>('.sidebar, .rail');
  return { geometry: { window: win, anchor: whole(rect), beside: rail ? whole(rail.getBoundingClientRect()) : null, over: about.at === 'pane' }, el };
}

function unmark(): void {
  for (const el of document.querySelectorAll(`.${ASKED}`)) el.classList.remove(ASKED);
}

/** Measures where the tracked question's cause stands and says so when that changed. */
function follow(): void {
  const current = tracked;
  if (!current) return;
  const { geometry, el } = measure(current.about);
  const said = JSON.stringify(geometry);
  if (said !== current.said) {
    current.said = said;
    void api.invoke('ask:located', { id: current.id, geometry }).catch(() => undefined);
  }
  if (el && !el.classList.contains(ASKED)) {
    unmark();
    el.classList.add(ASKED);
  } else if (!el) unmark();
  const held = el?.closest('.sidebar') != null;
  if (held !== current.held) {
    current.held = held;
    places?.hold(held);
  }
}

function release(): void {
  if (!tracked) return;
  cancelAnimationFrame(tracked.frame);
  if (tracked.held) places?.hold(false);
  tracked = null;
  unmark();
}

/** Call once, with where things are. */
export function initAsk(where: AskPlaces): void {
  places = where;
  api.on('ask:locate', ({ id, about }) => {
    release();
    tracked = { id, about, said: '', held: false, frame: 0 };
    // Said at once (frames stop while the window is out of sight), then followed frame by frame.
    follow();
    const loop = (): void => {
      if (!tracked || tracked.id !== id) return;
      follow();
      tracked.frame = requestAnimationFrame(loop);
    };
    tracked.frame = requestAnimationFrame(loop);
  });
  api.on('ask:release', ({ id }) => {
    if (tracked?.id === id) release();
  });
}
