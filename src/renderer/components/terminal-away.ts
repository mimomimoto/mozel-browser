// The pane of a terminal moved to its own window (main/conversation-window.ts). Its program has one size, so it is drawn
// in one place, and the pane here says where it is, with buttons to bring that window forward or move the terminal back
// (closing its window does the same).

import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';

export class TerminalAway {
  private readonly cards = new Map<string, HTMLElement>();

  /** Syncs the cards to the panes (by tab id) whose terminals are elsewhere; a pane that shows its terminal again loses its card. */
  sync(places: Map<string, HTMLElement>): void {
    for (const [itemId, card] of this.cards) {
      if (places.get(itemId) === card.parentElement) continue;
      card.remove();
      this.cards.delete(itemId);
    }
    for (const [itemId, place] of places) {
      if (this.cards.has(itemId)) continue;
      const card = this.card(itemId);
      place.append(card);
      this.cards.set(itemId, card);
    }
  }

  private card(itemId: string): HTMLElement {
    const fail = (error: unknown): void => console.warn('[terminal]', error);
    return h(
      'div',
      { class: 'tmaw', attrs: { role: 'group', 'aria-label': 'This terminal is in its own window' } },
      h(
        'div',
        { class: 'tmaw-in' },
        h('span', { class: 'tmaw-mark', attrs: { 'aria-hidden': 'true' } }, icon('external', 16)),
        h('p', { class: 'tmaw-says' }, 'In its own window'),
        h(
          'div',
          { class: 'tmaw-acts' },
          h('button', { class: 'btn sm primary', type: 'button', on: { click: () => void api.invoke('terminal:window', { itemId }).catch(fail) } }, 'Show Window'),
          h('button', { class: 'btn sm ghost', type: 'button', on: { click: () => void api.invoke('terminal:back', { itemId }).catch(fail) } }, 'Move Back Here'),
        ),
      ),
    );
  }
}
