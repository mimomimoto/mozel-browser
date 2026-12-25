// Asking from the chrome page (shared/ask.ts). The ask view draws the question above everything; this page reports
// what it is about and where that stands. Main asks for the place (`ask:locate`), and it is measured every frame and
// reported again when it moves (a resized sidebar, a redrawn row).

import type { About, Answer, Geometry, Question, Rect } from '../../shared/ask.ts';
import { api } from './api.ts';
import { keyboardDriven } from './input.ts';

/** Finds the element a question is about. Called each time, since rows are redrawn while the question is up. */
type Finder = () => HTMLElement | null;

interface AskPlaces {
  /** Where a tab's address is shown: the sidebar's field, or its pane's bar while the sidebar is away. */
  address: (itemId: string | null) => HTMLElement | null;
  item: (itemId: string) => HTMLElement | null;
  pane: (itemId: string) => HTMLElement | null;
  space: (spaceId: string) => HTMLElement | null;
  /** Keeps a temporarily shown sidebar out while a question stands beside something in it. */
  hold: (on: boolean) => void;
}

/** Class that marks the element a question is about (app.css). */
const ASKED = 'asked';

let places: AskPlaces | null = null;
const finders = new Map<string, Finder>();
let counter = 0;
let tracked: { id: string; about: About; said: string; held: boolean; frame: number } | null = null;

/** Registers `finder` under a token main can ask for (`{ at: 'element', token }`); `forget` it afterwards. */
export function keep(finder: Finder): string {
  const token = `e${(counter += 1)}`;
  finders.set(token, finder);
  return token;
}

export function forget(token: string): void {
  finders.delete(token);
}

/** Asks beside `where` (a named place or a finder). Resolves with the answer, or null when dismissed unanswered. */
async function ask(question: Question, where: About | Finder): Promise<Answer | null> {
  const token = typeof where === 'function' ? keep(where) : null;
  const about: About = token ? { at: 'element', token } : (where as About);
  try {
    // Keyboard-driven changes never animate.
    return await api.invoke('ask:open', { question, about, still: keyboardDriven() });
  } finally {
    if (token) forget(token);
  }
}

/** True when the user chose the action (the plain yes or the destructive yes). */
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
  // Off screen (a folded sidebar is parked beyond the edge, a hidden bar has no size): no place.
  if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0 || rect.left >= win.width || rect.top >= win.height) return nowhere;
  const sidebar = el.closest<HTMLElement>('.sidebar');
  return { geometry: { window: win, anchor: whole(rect), beside: sidebar ? whole(sidebar.getBoundingClientRect()) : null, over: about.at === 'pane' }, el };
}

function unmark(): void {
  for (const el of document.querySelectorAll(`.${ASKED}`)) el.classList.remove(ASKED);
}

/** Measures the tracked question's element and reports its place when it changed. */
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
    // Reported at once (animation frames stop while the window is hidden), then followed every frame.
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
