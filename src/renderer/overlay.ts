// Command palette (its own window's page). Receives `palette:open`, asks main for results while the user types, and
// sends the chosen action back. Main shows and hides the window, and gives it the height the page says its box has
// (`palette:size`, main/overlay.ts).

import './styles/overlay.css';
// First of all: the keys of an open composition are the input method's, before any field hears of them.
import './lib/composing.ts';
import type { PaletteMode, PaletteResult } from '../shared/ipc.ts';
import { calculate } from '../shared/calc.ts';
import { placeSuggestions } from '../shared/suggest-place.ts';
import { api } from './lib/api.ts';
import { h, icon, type IconName } from './lib/dom.ts';
import { placeIndicator } from './lib/motion.ts';
import { withMod, markPlatform } from './lib/platform.ts';
import { followGlass } from './lib/glass-page.ts';
import { MaterialSurface } from './lib/material.ts';
import { followScheme } from './lib/scheme.ts';

markPlatform();
followScheme();
followGlass();
// The palette uses the glass the window shows: the same setting, ink, clear window and grain as the chrome page, not
// the densest glass that Mozel's other standalone pages use. Main sends the setting with each opening; until the
// first, the glass is at the share Mozel starts with.
const material = new MaterialSurface();

const ICONS: Record<PaletteResult['icon'], IconName> = {
  globe: 'globe',
  search: 'search',
  terminal: 'terminal',
  code: 'code',
  bot: 'bot',
  history: 'history',
  command: 'command',
  star: 'star',
  bookmark: 'bookmark',
  layout: 'layout',
  calc: 'calc',
  suggest: 'sparkle',
  board: 'board',
  chat: 'chat',
  task: 'branch',
};


let mode: PaletteMode = 'new';
let results: PaletteResult[] = [];
let resultsFor = '';
/** The chosen row or tile; -1 for none (an empty field: Return does nothing until a key chooses). */
let selected = -1;
/** Where main said the suggestions go in `results` (without them). */
let suggestAt = 1;
let queryId = 0;
let inflight: Promise<void> | null = null;
let suggestTimer: number | null = null;
let lastInputType = '';
let completionFor = '';

const input = h('input', { type: 'text', placeholder: 'Search, or open something new', spellcheck: false, attrs: { 'aria-label': 'Search, or open something new' } });
const modeTag = h('span', { class: 'mode' });
const selection = h('div', { class: 'selection' });
const list = h('div', { class: 'results' }, selection);
// No legend of keys under the list: the keys of the palette are listed in Settings › Shortcuts.
const box = h('div', { class: 'palette' }, h('div', { class: 'inputrow' }, icon('search', 18), input, modeTag), list);
// No scrim: the palette is a window of its own over the chrome window, and a press anywhere else takes the keyboard
// from it, which puts it away (main/overlay.ts).
document.getElementById('overlay')!.append(box);
// The glass's grain lies under the palette's parts, as under the sidebar's.
material.mount(box);

/** Where the pointer was last seen over the palette; null until it is first seen after the palette opened. */
let pointerAt: { x: number; y: number } | null = null;
/** Whether this event moved the pointer from where it was last seen (the first one after opening only sets the place). */
function pointerMoved(event: MouseEvent): boolean {
  const was = pointerAt;
  pointerAt = { x: event.screenX, y: event.screenY };
  return was !== null && (was.x !== event.screenX || was.y !== event.screenY);
}

function close(): void {
  void api.invoke('palette:close').catch(() => undefined);
}

function render(): void {
  for (const row of list.querySelectorAll('.result, .lt-tiles')) row.remove();
  // The empty field's new things stand in one row of tiles, icon and word.
  let tiles: HTMLElement | null = null;
  results.forEach((result, index) => {
    const on = {
      mousemove: (event: MouseEvent) => {
        // Only a pointer that moved chooses: rows drawn under a resting pointer (⌘T opened where the mouse stands) get a
        // mousemove from Chromium too, which would select a row nobody pointed at.
        if (!pointerMoved(event)) return;
        if (selected !== index) {
          selected = index;
          highlight();
        }
      },
      click: (event: MouseEvent) => run(index, withMod(event)),
    };
    if (result.tile !== undefined) {
      if (!tiles) {
        tiles = h('div', { class: 'lt-tiles', attrs: { role: 'group', 'aria-label': 'New' } });
        list.appendChild(tiles);
      }
      tiles.appendChild(
        h('div', { class: 'lt-tile', dataset: { index: String(index) }, attrs: { role: 'option', 'aria-label': result.title, 'aria-selected': 'false' }, on }, h('span', { class: 'ico' }, icon(ICONS[result.icon], 20)), h('span', { class: 'lt-word' }, result.tile)),
      );
      return;
    }
    const row = h(
      'div',
      { class: 'result', dataset: { index: String(index) }, attrs: { role: 'option', 'aria-selected': 'false' }, on },
      // The site's own icon where one was seen, else the kind's sign.
      h('span', { class: 'ico' }, result.favicon ? h('img', { class: 'site-icon', attrs: { src: result.favicon, alt: '', width: '16', height: '16' } }) : icon(ICONS[result.icon], 16)),
      h('div', { class: 'text' }, h('span', { class: 'title' }, result.title), h('span', { class: 'subtitle' }, result.subtitle)),
    );
    list.appendChild(row);
  });
  highlight();
}

function highlight(): void {
  let target: HTMLElement | null = null;
  for (const el of list.querySelectorAll<HTMLElement>('[data-index]')) {
    const on = Number(el.dataset['index']) === selected;
    el.classList.toggle('selected', on);
    el.setAttribute('aria-selected', String(on));
    if (on) target = el;
  }
  // Arrow keys move the selection hundreds of times a day: it jumps, never glides.
  placeIndicator(selection, target, true);
  target?.scrollIntoView({ block: 'nearest' });
  sayHeight();
}

let saidHeight = -1;
/** The window takes the box's height (main/overlay.ts): said after every change of what the box holds, read at once. */
function sayHeight(): void {
  const height = Math.ceil(box.getBoundingClientRect().height);
  if (height === saidHeight) return;
  saidHeight = height;
  void api.invoke('palette:size', { height }).catch(() => undefined);
}

/** What the empty field showed last: drawn while the window is away, so that it opens on its own size and rows. */
let emptyResults: PaletteResult[] | null = null;

const isTile = (index: number): boolean => results[index]?.tile !== undefined;

/** ↓ ↑ ← →: one ↓ reaches the first tile; ← → move among the tiles; ↓ from a tile goes to the first row under them. */
function move(key: 'ArrowDown' | 'ArrowUp' | 'ArrowLeft' | 'ArrowRight'): boolean {
  if (results.length === 0) return false;
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    if (!isTile(selected)) return false;
    const next = selected + (key === 'ArrowRight' ? 1 : -1);
    if (isTile(next)) selected = next;
    return true;
  }
  if (key === 'ArrowDown') {
    if (selected === -1) selected = 0;
    else if (isTile(selected)) {
      const below = results.findIndex((result, index) => index > selected && result.tile === undefined);
      if (below !== -1) selected = below;
    } else selected = Math.min(results.length - 1, selected + 1);
    return true;
  }
  if (selected === -1) return true;
  if (isTile(selected)) selected = -1;
  else if (isTile(selected - 1)) selected = results.findIndex((result) => result.tile !== undefined);
  else selected = Math.max(0, selected - 1);
  return true;
}

/** The typed text, without any inline completion that is still selected. */
function typedText(): string {
  const value = input.value;
  if (completionFor && value.toLowerCase().startsWith(completionFor.toLowerCase()) && input.selectionStart !== null && input.selectionStart < value.length && input.selectionEnd === value.length) {
    return value.slice(0, input.selectionStart);
  }
  return value;
}

/** Chrome-style inline completion: the rest of the host is appended and selected; typing replaces it. */
function applyCompletion(typed: string, completion: string | null): void {
  if (!completion || !completion.toLowerCase().startsWith(typed.toLowerCase()) || completion.length <= typed.length) {
    completionFor = '';
    return;
  }
  if (lastInputType !== 'insertText' && lastInputType !== 'open') {
    completionFor = '';
    return;
  }
  completionFor = typed;
  input.value = typed + completion.slice(typed.length);
  input.setSelectionRange(typed.length, input.value.length);
}

function refresh(): Promise<void> {
  const id = ++queryId;
  const query = typedText();
  inflight = (async () => {
    try {
      const answer = await api.invoke('palette:query', { query, mode });
      if (id !== queryId) return;
      results = answer.results;
      resultsFor = query;
      if (query === '') emptyResults = answer.results;
      suggestAt = answer.suggestAt;
      // Typed words choose Enter's row (an address bar's); an empty field chooses nothing.
      selected = query.trim() === '' ? -1 : 0;
      render();
      applyCompletion(query, answer.completion);
      scheduleSuggestions(query, answer.suggestable);
    } catch {
      /* main rejected the query; keep the previous list */
    }
  })();
  return inflight;
}

/** Engine suggestions arrive a moment later and go where main said: after the new things and the open things, three at most. */
function scheduleSuggestions(query: string, suggestable: boolean): void {
  if (suggestTimer) window.clearTimeout(suggestTimer);
  suggestTimer = null;
  if (!suggestable) return;
  suggestTimer = window.setTimeout(() => {
    suggestTimer = null;
    void api
      .invoke('palette:suggest', { query })
      .then(({ query: forQuery, suggestions }) => {
        if (forQuery !== resultsFor || suggestions.length === 0) return;
        const selectedId = results[selected]?.id;
        results = placeSuggestions(results, suggestAt, suggestions);
        const nextSelected = selectedId === undefined ? -1 : results.findIndex((r) => r.id === selectedId);
        selected = nextSelected === -1 && selectedId !== undefined ? 0 : nextSelected;
        render();
      })
      .catch(() => undefined);
  }, 160);
}

function run(index: number, forceNewTab = false): void {
  const result = results[index];
  if (!result) return;
  const runMode: PaletteMode = forceNewTab ? 'new' : mode;
  void api.invoke('palette:run', { action: result.action, mode: runMode }).catch(() => undefined);
}

/** Enter: act on the results for what was typed, not on a stale list from a few keystrokes ago. */
async function submit(forceNewTab: boolean): Promise<void> {
  // An inline completion that is still selected means "open the completed host".
  if (completionFor && input.selectionStart !== null && input.selectionStart < input.value.length && input.selectionEnd === input.value.length) {
    const url = input.value;
    completionFor = '';
    void api.invoke('palette:run', { action: { kind: 'url', url: /^[a-z]+:\/\//i.test(url) ? url : `https://${url}` }, mode: forceNewTab ? 'new' : mode }).catch(() => undefined);
    return;
  }
  const typed = typedText();
  if (resultsFor !== typed && inflight) await inflight;
  if (resultsFor === typed && results.length > 0) {
    // Nothing chosen (the empty field): Return does nothing.
    if (selected !== -1) run(selected, forceNewTab);
    return;
  }
  const query = typed.trim();
  if (query === '') return;
  const answer = calculate(query);
  if (answer !== null) {
    void api.invoke('palette:run', { action: { kind: 'copy', text: answer }, mode }).catch(() => undefined);
    return;
  }
  void api.invoke('palette:run', { action: { kind: 'search', query }, mode: forceNewTab ? 'new' : mode }).catch(() => undefined);
}

/** ⇥ or → at the end accepts the inline completion. */
function acceptCompletion(): boolean {
  if (!completionFor || input.selectionStart === null || input.selectionStart >= input.value.length) return false;
  completionFor = '';
  input.setSelectionRange(input.value.length, input.value.length);
  lastInputType = 'insertText';
  void refresh();
  return true;
}

input.addEventListener('beforeinput', (event) => {
  lastInputType = event.inputType;
});
input.addEventListener('input', () => void refresh());
input.addEventListener('keydown', (event) => {
  switch (event.key) {
    case 'ArrowDown':
    case 'ArrowUp':
      event.preventDefault();
      if (move(event.key)) highlight();
      break;
    case 'ArrowLeft':
      if (move('ArrowLeft')) {
        event.preventDefault();
        highlight();
      }
      break;
    case 'Enter':
      event.preventDefault();
      void submit(withMod(event));
      break;
    case 'Escape':
      event.preventDefault();
      close();
      break;
    case 'Tab':
      event.preventDefault();
      acceptCompletion();
      break;
    case 'ArrowRight':
      if (move('ArrowRight')) {
        event.preventDefault();
        highlight();
      } else if (acceptCompletion()) event.preventDefault();
      break;
    default:
      break;
  }
});

api.on('palette:open', ({ query, mode: nextMode, material: glass, windowHeight, draft }) => {
  mode = nextMode;
  document.documentElement.style.setProperty('--win-h', `${windowHeight}px`);
  material.set(glass);
  // Opened again: where the pointer rests is learnt anew, and only a move from there chooses a row.
  pointerAt = null;
  modeTag.textContent = mode === 'new' ? 'New tab' : 'This tab';
  completionFor = '';
  // ⌘T's unfinished text comes back whole and selected: a key starts a new search over it, → or
  // a click goes on with it. No inline completion is laid on it: it would take the selection from the text.
  lastInputType = draft ? 'draft' : 'open';
  input.value = query;
  input.focus();
  input.select();
  // No entrance animation and no row stagger: the palette opens from a shortcut hundreds of
  // times a day, and anything that moves makes it feel slower than it is.
  void refresh();
});

// The window was put away: the page goes back to the empty field and what it showed, so that the next opening shows
// the right rows at the right size from its first frame (a window shows what it last drew). With `keep`, ⌘T's text was
// neither run nor put away with Escape: the field (without a completion still on offer) and its rows stay, as the next
// ⌘T in this space opens on them.
api.on('palette:closed', ({ keep }) => {
  if (suggestTimer) window.clearTimeout(suggestTimer);
  suggestTimer = null;
  queryId++;
  if (keep) {
    input.value = typedText();
    completionFor = '';
    return;
  }
  completionFor = '';
  input.value = '';
  resultsFor = '';
  results = emptyResults ?? [];
  selected = -1;
  render();
});
