// Typed access to the preload bridge.

import type { MozelBridge } from '../../shared/ipc.ts';

declare global {
  interface Window {
    mozel: MozelBridge;
  }
}

export const api: MozelBridge = window.mozel;

/**
 * Tells main that a page of its own views (the questions', the fill list's, the send picker's) runs and may be sent to.
 * Main registers its handlers at the end of its start, after the first window's views began to load: a page that comes
 * up first is refused ("No handler registered"), and without a retry it would never be shown anything. Said again
 * until main hears it.
 */
export function sayReady(channel: 'ask:ready' | 'fill:ready' | 'picker:ready', tries = 0): void {
  api.invoke(channel).catch(() => {
    if (tries < 150) setTimeout(() => sayReady(channel, tries + 1), 100);
  });
}
