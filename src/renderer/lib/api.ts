// Typed access to the preload bridge.

import type { MozelBridge } from '../../shared/ipc.ts';

declare global {
  interface Window {
    mozel: MozelBridge;
  }
}

export const api: MozelBridge = window.mozel;

/** An error from main without the bridge's wrapper text ("Error invoking remote method …"). */
export const errorWords = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/**
 * Tells main that one of its own view pages (questions, fill list, send picker) is ready. Main registers its handlers
 * late in its start, so an early call is refused ("No handler registered"); this retries until main answers.
 */
export function sayReady(channel: 'ask:ready' | 'fill:ready' | 'picker:ready', tries = 0): void {
  api.invoke(channel).catch(() => {
    if (tries < 150) setTimeout(() => sayReady(channel, tries + 1), 100);
  });
}
