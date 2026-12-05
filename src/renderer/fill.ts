// The fill page: the list under a page's login or card field, in a transparent view of its own
// (main/fill-view.ts). Main says what to draw and where its card stands (`fill:show`), which row
// the keyboard is on (`fill:active`), and when it goes (`fill:clear`); a press on a row is sent
// back (`fill:pick`). The page decides nothing: what a row fills is main's business, and it never
// holds a password or a card number (the rows carry a username, or a network and four digits).

import './styles/fill.css';
import type { FillShow } from '../shared/ipc.ts';
import { api, sayReady } from './lib/api.ts';
import { h, icon } from './lib/dom.ts';
import { followGlass } from './lib/glass-page.ts';
import { markPlatform } from './lib/platform.ts';
import { followScheme } from './lib/scheme.ts';

markPlatform();
followScheme();
followGlass();

const root = document.getElementById('fill')!;
let shown: { show: FillShow; rows: HTMLElement[] } | null = null;
let opening = 0;

function setActive(index: number): void {
  if (!shown) return;
  shown.rows.forEach((row, i) => row.setAttribute('aria-selected', String(i === index)));
}

function draw(show: FillShow): void {
  cancelAnimationFrame(opening);
  const rows = show.rows.map((row, index) =>
    h(
      'div',
      {
        class: `row${row.other ? ' other' : ''}`,
        role: 'option',
        attrs: { 'aria-selected': String(index === show.active) },
        // A press, not a click: the field the list belongs to loses the keyboard on the way down.
        on: {
          mousedown: (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            void api.invoke('fill:pick', { id: show.id, index }).catch(() => undefined);
          },
        },
      },
      h('span', { class: 'ico' }, icon(row.kind === 'card' ? 'card' : 'key', 14)),
      h('span', { class: 'text' }, h('span', { class: 'title' }, row.title), row.detail ? h('span', { class: 'detail' }, row.detail) : null),
    ),
  );
  const foot = h(
    'button',
    {
      type: 'button',
      class: 'foot',
      on: {
        mousedown: (event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          void api.invoke('fill:manage', { id: show.id }).catch(() => undefined);
        },
      },
    },
    show.kind === 'card' ? 'Manage Cards…' : 'Manage Passwords…',
  );
  const card = h(
    'div',
    {
      class: `card${show.above ? ' above' : ''}`,
      role: 'listbox',
      attrs: { 'aria-label': show.kind === 'card' ? 'Saved cards' : 'Saved passwords' },
      style: { left: `${show.card.x}px`, top: `${show.card.y}px`, width: `${show.card.width}px`, height: `${show.card.height}px` },
    },
    h('div', { class: 'rows' }, ...rows),
    foot,
  );
  shown = { show, rows };
  root.removeAttribute('data-open');
  root.toggleAttribute('data-still', show.still);
  root.replaceChildren(card);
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
  // The keyboard is here only after a press on the list; the keys still work as in the field.
  const current = shown;
  if (!current) return;
  const index = current.rows.findIndex((row) => row.getAttribute('aria-selected') === 'true');
  if (event.key === 'Escape') {
    event.preventDefault();
    void api.invoke('fill:close', { id: current.show.id }).catch(() => undefined);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    setActive(index < 0 ? (step > 0 ? 0 : current.rows.length - 1) : (index + step + current.rows.length) % current.rows.length);
  } else if (event.key === 'Enter' && index >= 0) {
    event.preventDefault();
    void api.invoke('fill:pick', { id: current.show.id, index }).catch(() => undefined);
  }
});
// The view had the keyboard (a press on it) and lost it to something else: the list goes.
window.addEventListener('blur', () => {
  if (shown) void api.invoke('fill:close', { id: shown.show.id }).catch(() => undefined);
});

api.on('fill:show', (show) => draw(show));
api.on('fill:active', ({ id, index }) => {
  if (shown?.show.id === id) setActive(index);
});
api.on('fill:clear', () => {
  cancelAnimationFrame(opening);
  shown = null;
  root.removeAttribute('data-open');
  root.replaceChildren();
});
sayReady('fill:ready');
