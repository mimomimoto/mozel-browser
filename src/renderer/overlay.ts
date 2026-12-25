// Command palette, the page of its own window. Receives `palette:open`, asks main for results while the user types,
// and sends the chosen action back. Main shows and hides the window and sizes it to the box's reported height
// (`palette:size`, main/overlay.ts).

import './styles/overlay.css';
// First: keys of an open composition belong to the input method, before any field sees them.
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
// The palette uses the window's glass (same setting, ink, clear window and grain as the chrome page), not the densest
// glass of Mozel's other standalone pages. Main sends the setting with each opening; until then the default applies.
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
  file: 'file',
  folder: 'folder',
};

let mode: PaletteMode = 'new';
let results: PaletteResult[] = [];
let resultsFor = '';
/** The chosen row or tile; -1 for none (in an empty field, Return does nothing until a key chooses). */
let selected = -1;
/** Where main placed the suggestions in `results` (which excludes them). */
let suggestAt = 1;
let queryId = 0;
let inflight: Promise<void> | null = null;
let suggestTimer: number | null = null;
/** The engine's suggestions for the words they were asked for: placed again when the rows for those words are read again. */
let suggested: { query: string; suggestions: string[] } | null = null;
let lastInputType = '';
let completionFor = '';

const input = h('input', { type: 'text', placeholder: 'Search, or open something new', spellcheck: false, attrs: { 'aria-label': 'Search, or open something new' } });
const modeTag = h('span', { class: 'mode' });
const selection = h('div', { class: 'selection' });
const list = h('div', { class: 'results' }, selection);
// No key legend under the list: the palette's keys are listed in Settings › Shortcuts.
const box = h('div', { class: 'palette' }, h('div', { class: 'inputrow' }, icon('search', 18), input, modeTag), list);
// No scrim: the palette is its own window over the chrome window, and a press elsewhere takes the keyboard from it,
// which closes it (main/overlay.ts).
document.getElementById('overlay')!.append(box);
// The glass's grain lies under the palette's parts, as under the sidebar's.
material.mount(box);

/** Where the pointer was last seen over the palette; null until it is first seen after the palette opened. */
let pointerAt: { x: number; y: number } | null = null;
/** Whether this event moved the pointer from where it was last seen (the first one after opening only records it). */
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
  // An empty field's new things stand in one row of tiles.
  let tiles: HTMLElement | null = null;
  results.forEach((result, index) => {
    const on = {
      mousemove: (event: MouseEvent) => {
        // Only a pointer that moved selects: Chromium also sends mousemove to rows drawn under a resting pointer (⌘T opened
        // where the mouse stands), which would select a row nobody pointed at.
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
      // The site's icon where one was seen, else the kind's sign.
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
  // Arrow keys jump the selection, never glide.
  placeIndicator(selection, target, true);
  target?.scrollIntoView({ block: 'nearest' });
  sayHeight();
}

let saidHeight = -1;
/** Reports the box's height so main sizes the window (main/overlay.ts); called after every content change. */
function sayHeight(): void {
  const height = Math.ceil(box.getBoundingClientRect().height);
  if (height === saidHeight) return;
  saidHeight = height;
  void api.invoke('palette:size', { height }).catch(() => undefined);
}

/** The empty field's last results: drawn while the window is hidden, so it opens at the right size and rows. */
let emptyResults: PaletteResult[] | null = null;

const isTile = (index: number): boolean => results[index]?.tile !== undefined;

/** ↓ ↑ ← →: one ↓ reaches the first tile; ← → move among tiles; ↓ from a tile goes to the first row under them. */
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

/** The typed text without any still-selected inline completion. */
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

/** `keep`: the rows for the same words are read again, and what was chosen stays chosen. */
function refresh(keep = false): Promise<void> {
  const id = ++queryId;
  const query = typedText();
  inflight = (async () => {
    try {
      const answer = await api.invoke('palette:query', { query, mode });
      if (id !== queryId) return;
      const chosen = keep ? results[selected]?.id : undefined;
      const again = suggested?.query === query ? suggested.suggestions : null;
      results = again && answer.suggestable ? placeSuggestions(answer.results, answer.suggestAt, again) : answer.results;
      resultsFor = query;
      if (query === '') emptyResults = answer.results;
      suggestAt = answer.suggestAt;
      // Typed words select Enter's row, as in an address bar; an empty field selects nothing.
      selected = query.trim() === '' ? -1 : 0;
      if (chosen !== undefined) selected = Math.max(0, results.findIndex((r) => r.id === chosen));
      render();
      if (keep) return;
      applyCompletion(query, answer.completion);
      scheduleSuggestions(query, answer.suggestable && again === null);
    } catch {
      /* main rejected the query; keep the previous list */
    }
  })();
  return inflight;
}

/** Engine suggestions arrive later and go where main said: after the new and open things, three at most. */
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
        suggested = { query: forQuery, suggestions };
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

/** Enter: act on the results for what was typed, not on a list from a few keystrokes ago. */
async function submit(forceNewTab: boolean): Promise<void> {
  // A still-selected inline completion means "open the completed host".
  if (completionFor && input.selectionStart !== null && input.selectionStart < input.value.length && input.selectionEnd === input.value.length) {
    const url = input.value;
    completionFor = '';
    void api.invoke('palette:run', { action: { kind: 'url', url: /^[a-z]+:\/\//i.test(url) ? url : `https://${url}` }, mode: forceNewTab ? 'new' : mode }).catch(() => undefined);
    return;
  }
  const typed = typedText();
  if (resultsFor !== typed && inflight) await inflight;
  if (resultsFor === typed && results.length > 0) {
    // Nothing chosen (an empty field): Return does nothing.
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
api.on('palette:more', ({ query }) => {
  if (query === resultsFor && query === typedText()) void refresh(true);
});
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
  // Reopened: the resting pointer is learnt anew, and only a move from there selects a row.
  pointerAt = null;
  modeTag.textContent = mode === 'new' ? 'New tab' : 'This tab';
  completionFor = '';
  // ⌘T's unfinished text comes back whole and selected: a key starts a new search, → or a click continues it. No inline
  // completion is added, since it would take the selection from the text.
  lastInputType = draft ? 'draft' : 'open';
  input.value = query;
  input.focus();
  input.select();
  // No entrance animation or row stagger: the palette opens from a shortcut many times a day.
  void refresh();
});

// The window was hidden: reset to the empty field and its rows so the next opening is right from its first frame (a
// window shows what it last drew). With `keep`, ⌘T's text was neither run nor dismissed with Escape: the field (minus
// any offered completion) and its rows stay for the next ⌘T in this space.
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
