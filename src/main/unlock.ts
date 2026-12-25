// Before a saved password leaves the store in readable form (a copy), the person at the machine must pass Touch ID
// in the system sheet. This is Mozel's own check, not the Keychain's: it stops a person at the keyboard, not a
// program running as the user. The system is injected so the rules are unit-tested.

/** How long one proof lasts (ms), so a few copies in a row ask once. */
export const UNLOCK_MS = 60_000;

/** The fallback dialog's title and button ("Copy the password?", "Copy"). */
interface UnlockWords {
  title: string;
  deed: string;
}

const COPY: UnlockWords = { title: 'Copy the password?', deed: 'Copy' };

interface UnlockDeps {
  /** The system can ask now (macOS with Touch ID available). */
  canAsk: () => boolean;
  /** Resolves when the user passes, rejects otherwise. `reason` completes the system's sentence "Mozel is trying to …". */
  ask: (reason: string) => Promise<void>;
  /**
   * The fallback where the system cannot ask (no sensor, lid closed, another platform): a plain dialog. It proves
   * nothing about who answers, it only keeps a password from leaving on a stray click.
   */
  confirm: (reason: string, words: UnlockWords) => boolean | Promise<boolean>;
  now?: () => number;
}

export class Unlock {
  private until = 0;
  private asking: Promise<boolean> | null = null;
  private readonly deps: UnlockDeps;

  constructor(deps: UnlockDeps) {
    this.deps = deps;
  }

  /**
   * True when the user may proceed. A second request while one is pending joins the first.
   * `words` is the fallback dialog's text (a copy by default).
   */
  request(reason: string, words: UnlockWords = COPY): Promise<boolean> {
    const now = this.deps.now ?? Date.now;
    if (now() < this.until) return Promise.resolve(true);
    this.asking ??= this.prove(reason, words)
      .then((ok) => {
        if (ok) this.until = now() + UNLOCK_MS;
        return ok;
      })
      .finally(() => {
        this.asking = null;
      });
    return this.asking;
  }

  /** Forgets the proof (the window was hidden or the app was asked to lock). */
  lock(): void {
    this.until = 0;
  }

  private async prove(reason: string, words: UnlockWords): Promise<boolean> {
    if (!this.deps.canAsk()) return this.deps.confirm(reason, words);
    try {
      await this.deps.ask(reason);
      return true;
    } catch {
      return false;
    }
  }
}

/** System events meaning nobody may be at the machine any more (Electron's `powerMonitor`). */
interface SystemPresence {
  on(event: 'lock-screen', listener: () => void): unknown;
  on(event: 'suspend', listener: () => void): unknown;
}

/**
 * A proof ends when the screen locks or the machine sleeps, not only when its minute is up. Otherwise a copy right
 * after the screen was unlocked would pass on the previous person's proof.
 */
export function lockWithSystem(unlock: Pick<Unlock, 'lock'>, system: SystemPresence): void {
  system.on('lock-screen', () => unlock.lock());
  system.on('suspend', () => unlock.lock());
}
