// The control beside the address on a page of the Chrome Web Store that is an extension's:
// "Add to Mozel", or the word that it is in Mozel already. (The store's own button is for Chrome.)

import type { WebItem } from '../../shared/ipc.ts';
import { storeDetailId } from '../../shared/webstore.ts';
import type { UiState } from '../store.ts';
import { h, icon } from './dom.ts';

/** What the bars are drawn anew by: which extension's page this is, and whether it is added. */
export function storeChipKey(web: WebItem, state: UiState): string {
  const id = storeDetailId(web.url, state.info?.storeBase);
  return id ? `${id}:${state.extensions.some((ext) => ext.storeId === id) ? 1 : 0}` : '';
}

/** The control, or null when the page is not an extension's. `add` fetches it and asks; it settles when that is over. */
export function storeChip(web: WebItem, state: UiState, add: (id: string, itemId: string) => Promise<void>): HTMLElement | null {
  const id = storeDetailId(web.url, state.info?.storeBase);
  if (!id) return null;
  if (state.extensions.some((ext) => ext.storeId === id)) return h('span', { class: 'chip store-chip added', title: 'This extension is in Mozel (Settings › Extensions)' }, icon('check', 12), 'In Mozel');
  const label = h('span', {}, 'Add to Mozel');
  const button = h(
    'button',
    {
      // `.on` for its look only (filled, readable on every surface): the store's own button is for Chrome, this one is the way.
      class: 'chip store-chip on',
      title: 'Add this extension to Mozel: you are shown what it asks for first',
      on: {
        click: (event) => {
          event.stopPropagation();
          // While its file is fetched and the question about it is up: no second request for the same thing.
          button.disabled = true;
          label.textContent = 'Adding…';
          void add(id, web.id).finally(() => {
            button.disabled = false;
            label.textContent = 'Add to Mozel';
          });
        },
      },
    },
    icon('download', 12),
    label,
  );
  return button;
}
