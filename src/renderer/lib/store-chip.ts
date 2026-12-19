// The control beside the address on a Chrome Web Store extension page: "Add to Mozel", or a note that it is already
// added. (The store's own button is for Chrome.)

import type { WebItem } from '../../shared/ipc.ts';
import { storeDetailId } from '../../shared/webstore.ts';
import type { UiState } from '../store.ts';
import { h, icon } from './dom.ts';

/** Redraw key for the bars: which extension's page this is, and whether it is added. */
export function storeChipKey(web: WebItem, state: UiState): string {
  const id = storeDetailId(web.url);
  return id ? `${id}:${state.extensions.some((ext) => ext.storeId === id) ? 1 : 0}` : '';
}

/** The control, or null when the page is not an extension's. `add` fetches it and asks; it settles when that is over. */
export function storeChip(web: WebItem, state: UiState, add: (id: string, itemId: string) => Promise<void>): HTMLElement | null {
  const id = storeDetailId(web.url);
  if (!id) return null;
  if (state.extensions.some((ext) => ext.storeId === id)) return h('span', { class: 'chip store-chip added', title: 'This extension is in Mozel (Settings › Extensions)' }, icon('check', 12), 'In Mozel');
  const label = h('span', {}, 'Add to Mozel');
  const button = h(
    'button',
    {
      // `.on` for its filled look only, readable on every surface.
      class: 'chip store-chip on',
      title: 'Add this extension to Mozel: you are shown what it asks for first',
      on: {
        click: (event) => {
          event.stopPropagation();
          // Disabled while the file is fetched and the question is up: no second request.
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
