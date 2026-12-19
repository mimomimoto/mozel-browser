// A password copied to the clipboard is cleared again after a while and when the app quits, unless something else was
// copied meanwhile. Pure (the clipboard is passed in).

import { createHash } from 'node:crypto';

/** How long a copied password stays on the clipboard. */
export const CLIPBOARD_CLEAR_MS = 60_000;

/** The system clipboard as Electron provides it (promise-based). */
interface ClipboardLike {
  writeText: (text: string) => Promise<void>;
  readText: () => Promise<string>;
  clear: () => void | Promise<void>;
}

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

export class SecretClipboard {
  /** A hash of what was copied, so the password itself is not kept for the comparison. */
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
    // The app may quit before the time is up: the timer must not keep it alive (quitting clears anyway).
    this.timer.unref();
  }

  /** Clears the password from the clipboard if it is still there (when the time is up, and at quit). */
  async clearNow(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const held = this.held;
    this.held = null;
    if (held === null) return;
    // If something else was copied since, it is the user's and stays.
    if (digest(await this.clipboard.readText()) === held) await this.clipboard.clear();
  }
}
