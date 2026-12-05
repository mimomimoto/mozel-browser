// The send picker's page: what of a page goes to which conversation of its space, in a transparent view of its own
// above the page (main/send-picker.ts). Main says what to draw and where (`picker:show`), which key was pressed on the
// page while the page kept the keyboard (`picker:key`), and when it goes (`picker:clear`). A press on a conversation
// sends back the act chosen and the conversation (`picker:send`); main checks both against what it offered for the
// page it was opened for, and does it. Nothing else is decided here.
//
// The row of signs says what goes (a radio group: the chosen one on the accent's ground, its name at the row's end);
// the list says to whom, by project folder: each conversation by its figure as the sidebar draws it (a lead with its
// ring, a child smaller, in its lead's colour; at work it floats, at rest it is greyish, a dot when it waits for the
// user), its title and its program. The one it goes to has the pill of what is active and an arrow at its end.
//
// Several at once: each row has a box at its left; a press on it (or Space on the row, or a ⌘-press) ticks the row,
// and while any is ticked a press on a row ticks it too and the start row says Send to N: the same thing goes to each.
// Pointing goes to one alone.

import './styles/picker.css';
import type { Bead } from '../shared/agent.ts';
import type { PickerAction, PickerRow, PickerShow } from '../shared/ipc.ts';
import { api, sayReady } from './lib/api.ts';
import { h, icon, type IconName } from './lib/dom.ts';
import { agentBall, ballState } from './lib/pixel-ball.ts';
import { followGlass } from './lib/glass-page.ts';
import { projectMark } from './lib/project-mark.ts';
import { markPlatform } from './lib/platform.ts';
import { followScheme } from './lib/scheme.ts';
import { providerMark } from './lib/provider-mark.ts';
import { providerMarkOf } from '../shared/provider-marks.ts';

markPlatform();
followScheme();
followGlass();

const SIGN: Record<PickerAction, IconName> = { address: 'link', picture: 'image', point: 'inspect', selection: 'quote', element: 'code', board: 'board' };
/** A conversation's mark in words, for the pointer and a screen reader (the figure says it by its look). */
const STATE_WORDS: Record<Bead, string> = { works: 'at work', waits: 'waits for you', failed: 'stopped on an error', review: 'has changes to read', quiet: 'quiet' };

const root = document.getElementById('picker')!;

interface Shown {
  show: PickerShow;
  chosen: PickerAction;
  acts: HTMLButtonElement[];
  label: HTMLElement;
  rows: Array<{ el: HTMLElement; row: PickerRow }>;
  foot: HTMLButtonElement;
  /** Ask About This Page, the list's first row; null where the page cannot be asked about. */
  chat: HTMLElement | null;
  list: HTMLElement | null;
  /** Where the keyboard is: the row of signs, or the list (a conversation, or the start row after the last). */
  zone: 'acts' | 'list';
  /** In the list: the conversation's index, `rows.length` for the start row, -1 for Ask About This Page. */
  index: number;
  /** The conversations ticked to send to at once, by thread id. */
  checked: Set<string>;
  /** The start row's words, which say Send to N while any is ticked. */
  footWords: HTMLElement;
}
let shown: Shown | null = null;
let opening = 0;

/** Whether a conversation takes the act chosen: pointing goes to the conversation the pointer on this page is for, alone. */
function takes(s: Shown, index: number): boolean {
  // Asking about the page is a place of its own, whatever is chosen to send.
  if (index === -1) return s.chat !== null;
  const row = s.rows[index]?.row;
  if (!row) return index === s.rows.length;
  return !(s.chosen === 'point' && s.show.pointOwner !== null && row.threadId !== s.show.pointOwner);
}

/** Draws every mark from the state (the chosen act, the row it goes to, the keyboard's place): nothing is drawn anew. */
function paint(s: Shown, focus = true): void {
  const chosen = s.show.actions.find((action) => action.id === s.chosen);
  s.acts.forEach((button) => {
    const on = button.dataset['act'] === s.chosen;
    button.setAttribute('aria-checked', String(on));
    button.tabIndex = on ? 0 : -1;
  });
  s.label.textContent = chosen?.name ?? '';
  s.rows.forEach(({ el, row }, index) => {
    el.setAttribute('aria-selected', String(index === s.index));
    if (takes(s, index)) el.removeAttribute('aria-disabled');
    else el.setAttribute('aria-disabled', 'true');
    const ticked = s.checked.has(row.threadId);
    el.setAttribute('aria-checked', String(ticked));
    el.classList.toggle('pk-ticked', ticked);
  });
  // While any is ticked, the start row is Send to N.
  const many = s.checked.size;
  s.foot.classList.toggle('pk-send-many', many > 0);
  s.footWords.textContent = many > 0 ? `Send to ${many}` : `Start a conversation about this ${s.show.about === 'board' ? 'board' : 'page'}`;
  s.foot.setAttribute('aria-label', many > 0 ? `Send to ${many} ${many === 1 ? 'conversation' : 'conversations'}` : s.footWords.textContent);
  s.foot.replaceChildren(icon(many > 0 ? 'forward' : 'plus', 13), s.footWords);
  s.chat?.setAttribute('aria-selected', String(s.index === -1));
  const cursor = s.zone === 'acts' ? s.acts.find((button) => button.dataset['act'] === s.chosen) : s.index === -1 ? s.chat : (s.rows[s.index]?.el ?? s.foot);
  for (const el of root.querySelectorAll('[data-cursor]')) if (el !== cursor) el.removeAttribute('data-cursor');
  if (cursor) {
    cursor.setAttribute('data-cursor', '');
    if (focus) cursor.focus({ preventScroll: true });
    if (s.list && s.zone === 'list') bringIntoSight(s.list, cursor);
  }
}

/** Where a row is comes from the layout (offsetTop up to the list), not from where it is painted. */
function bringIntoSight(list: HTMLElement, row: HTMLElement): void {
  if (!list.contains(row)) return;
  let top = 0;
  for (let el: HTMLElement | null = row; el && el !== list; el = el.offsetParent instanceof HTMLElement ? el.offsetParent : null) top += el.offsetTop;
  const bottom = top + row.offsetHeight;
  if (top < list.scrollTop) list.scrollTop = Math.max(0, top - 4);
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 4;
}

function choose(s: Shown, action: PickerAction): void {
  s.chosen = action;
  // Pointing goes to one conversation: what was ticked is let go.
  if (action === 'point') s.checked.clear();
  // Pointing has one conversation where the pointer is on this page already: the row moves to it.
  if (!takes(s, s.index)) {
    const owner = s.rows.findIndex(({ row }) => row.threadId === s.show.pointOwner);
    s.index = owner >= 0 ? owner : s.rows.length;
  }
}

/** Ticks a conversation, or lets it go; one that does not take the act, or pointing, ticks nothing. */
function tick(s: Shown, index: number): void {
  const row = s.rows[index]?.row;
  if (!row || !takes(s, index) || s.chosen === 'point') return;
  if (s.checked.has(row.threadId)) s.checked.delete(row.threadId);
  else s.checked.add(row.threadId);
}

/** Send to N: the same thing to every conversation ticked. */
function sendMany(s: Shown): void {
  const threadIds = s.rows.filter(({ row }, index) => s.checked.has(row.threadId) && takes(s, index)).map(({ row }) => row.threadId);
  if (threadIds.length === 0) return;
  void api.invoke('picker:send', { id: s.show.id, threadIds, action: s.chosen }).catch(() => undefined);
}

function send(s: Shown, index: number, byKey = false): void {
  // While any is ticked, Return and the start row send to them all.
  if (s.checked.size > 0 && (byKey || index === s.rows.length)) return sendMany(s);
  if (index === -1) {
    if (s.chat) void api.invoke('picker:chat', { id: s.show.id, keys: byKey }).catch(() => undefined);
    return;
  }
  if (index === s.rows.length) {
    void api.invoke('picker:start', { id: s.show.id }).catch(() => undefined);
    return;
  }
  const row = s.rows[index]?.row;
  if (!row || !takes(s, index)) return;
  void api.invoke('picker:send', { id: s.show.id, threadId: row.threadId, action: s.chosen }).catch(() => undefined);
}

/** The next row of the list that takes the act, `step` away; it stays where it is at either end. */
function step(s: Shown, from: number, by: number): number {
  for (let index = from + by; index >= (s.chat ? -1 : 0) && index <= s.rows.length; index += by) if (takes(s, index)) return index;
  return from;
}

/** One key, pressed in the picker or on the page that kept the keyboard: true when the picker used it. */
function key(name: string): boolean {
  const s = shown;
  if (!s) return false;
  if (name === 'Escape') {
    void api.invoke('picker:close', { id: s.show.id }).catch(() => undefined);
    return true;
  }
  const acts = s.show.actions;
  const at = acts.findIndex((action) => action.id === s.chosen);
  const moveAct = (to: number): void => choose(s, acts[(to + acts.length) % acts.length]!.id);
  let used = true;
  // Tab goes between the row of signs and the list (there are only the two); the keyboard never leaves the card.
  if (name === 'Tab') {
    if (acts.length > 0 && s.rows.length > 0) s.zone = s.zone === 'acts' ? 'list' : 'acts';
  } else if (name === 'Enter') send(s, s.index, true);
  else if (name === ' ') {
    // Space ticks the conversation under the cursor.
    if (s.zone === 'list' && s.index >= 0 && s.index < s.rows.length) tick(s, s.index);
  }
  else if (name === 'ArrowLeft' || name === 'ArrowRight') {
    if (acts.length > 0) moveAct(at + (name === 'ArrowRight' ? 1 : -1));
  } else if (s.zone === 'acts') {
    if (name === 'ArrowDown') s.zone = 'list';
    else if (name === 'Home' && acts.length > 0) moveAct(0);
    else if (name === 'End' && acts.length > 0) moveAct(acts.length - 1);
    else used = false;
  } else if (name === 'ArrowDown') s.index = step(s, s.index, 1);
  else if (name === 'ArrowUp') {
    const up = step(s, s.index, -1);
    if (up === s.index && acts.length > 0) s.zone = 'acts';
    else s.index = up;
  } else if (name === 'Home') s.index = step(s, s.chat ? -2 : -1, 1);
  else if (name === 'End') s.index = s.rows.length;
  else used = false;
  if (used && shown === s) {
    root.setAttribute('data-kbd', '');
    paint(s);
  }
  return used;
}

function rowOf(row: PickerRow, index: number): HTMLElement {
  const level = row.figure?.level ?? 'lead';
  // Its ball as the sidebar draws it, still, in the mark the chrome gave its lead (main passes it on: `tone`).
  const figure = agentBall({ level, tone: row.tone ?? null, state: ballState(row.bead), size: level === 'lead' ? 16 : 12, key: row.threadId, mark: row.bead });
  const state = STATE_WORDS[row.bead];
  const program = row.program || 'Agent';
  return h(
    'div',
    {
      class: `pk-row${row.under ? ' pk-under' : ''}`,
      role: 'option',
      id: `pk-r-${index}`,
      title: [row.title, program, state].join(' · '),
      tabIndex: -1,
      dataset: { thread: row.threadId, bead: row.bead },
      attrs: { 'aria-selected': 'false', 'aria-label': `${row.title}, ${program}, ${state}` },
      on: {
        // As in a menu: the row under the pointer is the one it goes to (only when the pointer moves: a card that
        // opens under a resting pointer keeps the conversation that was chosen first).
        pointermove: (event) => {
          const s = shown;
          if (!s || (event.movementX === 0 && event.movementY === 0) || !takes(s, index) || (s.index === index && s.zone === 'list')) return;
          s.index = index;
          s.zone = 'list';
          root.removeAttribute('data-kbd');
          paint(s, false);
        },
        click: (event) => {
          const s = shown;
          if (!s) return;
          // A ⌘-press, or any press while some are ticked, ticks this one too.
          if (event.metaKey || s.checked.size > 0) {
            tick(s, index);
            s.index = index;
            s.zone = 'list';
            paint(s, false);
            return;
          }
          send(s, index);
        },
      },
    },
    h(
      'span',
      {
        class: 'pk-tick',
        title: 'Send to this one too',
        attrs: { 'aria-hidden': 'true' },
        on: {
          click: (event) => {
            event.stopPropagation();
            const s = shown;
            if (!s) return;
            tick(s, index);
            s.index = index;
            s.zone = 'list';
            paint(s, false);
          },
        },
      },
      icon('check', 10),
    ),
    h('span', { class: 'pk-who' }, figure),
    h('span', { class: 'pk-text' }, h('span', { class: 'pk-t' }, row.title), h('span', { class: 'pk-p' }, providerMarkOf(row.program) ? providerMark(row.program, 11) : null, program)),
    h('span', { class: 'pk-go', attrs: { 'aria-hidden': 'true' } }, icon('forward', 13)),
  );
}

function draw(show: PickerShow): void {
  cancelAnimationFrame(opening);
  const rows: Shown['rows'] = [];
  const acts = show.actions.map((action) =>
    h(
      'button',
      {
        class: 'pk-act',
        type: 'button',
        role: 'radio',
        title: action.says,
        tabIndex: -1,
        dataset: { act: action.id },
        attrs: { 'aria-label': action.says, 'aria-checked': 'false' },
        on: {
          click: () => {
            const s = shown;
            if (!s) return;
            choose(s, action.id);
            s.zone = 'acts';
            paint(s);
          },
        },
      },
      icon(SIGN[action.id], 16),
    ),
  );
  const label = h('span', { class: 'pk-label', attrs: { 'aria-hidden': 'true' } });
  const groups = show.groups.map((group, g) => {
    const head = h(
      'div',
      { class: 'pk-head', id: `pk-h-${g}` },
      h('span', { class: 'pk-ico', attrs: { 'aria-hidden': 'true' } }, group.project ? projectMark(group.icon, 13) : null),
      h('span', { class: 'pk-name', title: group.name }, group.name),
    );
    const items = group.rows.map((row) => {
      const el = rowOf(row, rows.length);
      rows.push({ el, row });
      return el;
    });
    return h('div', { role: 'group', attrs: { 'aria-labelledby': `pk-h-${g}` } }, head, ...items);
  });
  const footWords = h('span', {}, `Start a conversation about this ${show.about === 'board' ? 'board' : 'page'}`);
  const foot = h(
    'button',
    {
      class: 'pk-foot',
      type: 'button',
      tabIndex: -1,
      on: {
        pointermove: (event) => {
          const s = shown;
          if (!s || (event.movementX === 0 && event.movementY === 0) || (s.index === s.rows.length && s.zone === 'list')) return;
          s.index = s.rows.length;
          s.zone = 'list';
          root.removeAttribute('data-kbd');
          paint(s, false);
        },
        click: () => {
          if (shown) send(shown, shown.rows.length);
        },
      },
    },
    icon('plus', 13),
    footWords,
  );
  // Ask About This Page: the page's own conversation, in a panel beside it; who answers, under it.
  const chat = show.chat
    ? h(
        'div',
        {
          class: 'pk-chat',
          role: 'option',
          id: 'pk-chat',
          tabIndex: -1,
          title: `Ask about this page in a panel beside it · ${show.chat.says}`,
          attrs: { 'aria-selected': 'false', 'aria-label': `Ask about this page, beside it: ${show.chat.says}` },
          on: {
            pointermove: (event) => {
              const s = shown;
              if (!s || (event.movementX === 0 && event.movementY === 0) || (s.index === -1 && s.zone === 'list')) return;
              s.index = -1;
              s.zone = 'list';
              root.removeAttribute('data-kbd');
              paint(s, false);
            },
            click: () => {
              if (shown) send(shown, -1);
            },
          },
        },
        h('span', { class: 'pk-text' }, h('span', { class: 'pk-t' }, 'Ask about this page'), h('span', { class: 'pk-p' }, show.chat.says)),
        h('span', { class: 'pk-go', attrs: { 'aria-hidden': 'true' } }, icon('forward', 13)),
      )
    : null;
  const alone = rows.length === 0;
  const list = alone ? null : h('div', { class: 'pk-list', role: 'listbox', attrs: { 'aria-label': 'Conversations', 'aria-multiselectable': 'true' } }, chat, ...groups);
  const card = h(
    'div',
    {
      class: `pk-card${show.above ? ' pk-above' : ''}${alone ? ' pk-alone' : ''}${alone && chat ? ' pk-with-chat' : ''}`,
      role: 'dialog',
      dataset: { id: show.id },
      attrs: { 'aria-label': `Send “${show.page}” to an agent` },
      style: { left: `${show.card.x}px`, top: `${show.card.y}px`, width: `${show.card.width}px`, height: `${show.card.height}px` },
    },
    alone ? null : h('div', { class: 'pk-acts', role: 'radiogroup', attrs: { 'aria-label': 'What to send' } }, ...acts, label),
    list,
    // Alone (no conversation in the space), the row stands in a list of its own above the start row.
    alone && chat ? h('div', { class: 'pk-list pk-chat-alone', role: 'listbox', attrs: { 'aria-label': 'Ask' } }, chat) : null,
    foot,
  );
  card.style.setProperty('--ox', `${show.ox}px`);
  const selected = rows.findIndex(({ row }) => row.threadId === show.selected);
  const s: Shown = { show, chosen: show.chosen, acts, label, rows, foot, chat, list, zone: 'list', index: Math.max(0, selected), checked: new Set(), footWords };
  shown = s;
  choose(s, show.chosen);
  root.removeAttribute('data-open');
  root.toggleAttribute('data-still', show.still);
  root.toggleAttribute('data-kbd', show.still);
  root.replaceChildren(card);
  paint(s);
  if (show.still) {
    root.setAttribute('data-open', '');
    return;
  }
  // The first frame paints it where it starts; the second lets it come in.
  opening = requestAnimationFrame(() => {
    opening = requestAnimationFrame(() => {
      if (shown?.show.id === show.id) root.setAttribute('data-open', '');
    });
  });
}

document.addEventListener('keydown', (event) => {
  if (!shown || event.metaKey || event.ctrlKey || event.altKey) return;
  if (key(event.key) || event.key === 'Tab') event.preventDefault();
});

api.on('picker:show', (show) => draw(show));
api.on('picker:key', ({ id, key: name }) => {
  if (shown?.show.id === id) key(name);
});
api.on('picker:clear', () => {
  cancelAnimationFrame(opening);
  shown = null;
  root.removeAttribute('data-open');
  root.removeAttribute('data-kbd');
  root.replaceChildren();
});
sayReady('picker:ready');
