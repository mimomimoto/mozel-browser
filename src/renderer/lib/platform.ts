// Which OS the chrome page runs on, decided synchronously from the user agent so layout never
// jumps. Everything platform-specific in the renderer goes through here.

import { formatKeys, type Platform } from '../../shared/keys.ts';

export const PLATFORM: Platform = navigator.platform.startsWith('Mac') ? 'darwin' : navigator.platform.startsWith('Win') ? 'win32' : 'linux';
export const IS_MAC = PLATFORM === 'darwin';

/** A shortcut label for this platform (⌘T on macOS, Ctrl+T elsewhere). */
export function keys(text: string): string {
  return formatKeys(text, PLATFORM);
}

/** The primary modifier of a mouse or key event: ⌘ on macOS, Ctrl elsewhere. */
export function withMod(event: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return IS_MAC ? event.metaKey : event.ctrlKey;
}

/** Marks the document so CSS can place the title bar controls (left on macOS, right elsewhere). */
export function markPlatform(): void {
  document.documentElement.dataset['platform'] = PLATFORM;
}
