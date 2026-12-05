// A password on the clipboard is taken off it again: after a while, and when the app quits,
// unless something else has been copied meanwhile. Pure (the clipboard is handed in).

import { createHash } from 'node:crypto';

/** How long a copied password stays on the clipboard. */
export const CLIPBOARD_CLEAR_MS = 60_000;

/** The system clipboard as Electron hands it out (it answers with promises). */
export interface ClipboardLike {
  writeText: (text: string) => Promise<void>;
  readText: () => Promise<string>;
  clear: () => void | Promise<void>;
}

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

export class SecretClipboard {
  /** What was put there, as a hash: the password itself is not kept for the comparison. */
  private held: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly clipboard: ClipboardLike;
  private readonly clearAfterMs: number;

  constructor(clipboard: ClipboardLike, clearAfterMs = CLIPBOARD_CLEAR_MS) {
    this.clipboard = clipboard;
    this.clearAfterMs = clearAfterMs;
  }

  async copy(secret: string): Promise<void> {
    await this.clipboard.writeText(secret);
    this.held = digest(secret);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.clearNow().catch(() => undefined), this.clearAfterMs);
    // The app may quit before the time is up: the timer must not keep it alive (quitting clears by itself).
    this.timer.unref();
  }

  /** Takes the password off the clipboard if it is still there (called when its time is up, and at quit). */
  async clearNow(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const held = this.held;
    this.held = null;
    if (held === null) return;
    // Something else was copied since: that is the user's, and it stays.
    if (digest(await this.clipboard.readText()) === held) await this.clipboard.clear();
  }
}
