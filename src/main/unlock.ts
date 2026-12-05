// Before a saved password leaves the store in a form that can be read (a copy), whoever sits
// at the machine is asked to prove that they may: Touch ID, in the system's sheet. The
// question is Mozel's own, not the Keychain's: it stops a person at the keyboard, not a program
// that runs as the user. Pure (the system is handed in), so the rules are unit-tested.

/** How long one proof holds: a few copies in a row ask once. */
export const UNLOCK_MS = 60_000;

/** The plain question's words where the system cannot ask: its title and its deed ("Copy the password?", "Copy"). */
export interface UnlockWords {
  title: string;
  deed: string;
}

const COPY: UnlockWords = { title: 'Copy the password?', deed: 'Copy' };

export interface UnlockDeps {
  /** The system can ask now (macOS with Touch ID at hand). */
  canAsk: () => boolean;
  /** Asks; resolves when the user proved themselves, rejects when they did not. `reason` ends the system's sentence "Mozel is trying to …". */
  ask: (reason: string) => Promise<void>;
  /**
   * Where the system cannot ask (no sensor, the lid closed, another platform): a plain question.
   * It proves nothing about who answers; it keeps a password from leaving by a stray click.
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
   * True when the user may go on. One question at a time: a second request joins the first.
   * `words`: what the plain question says where the system cannot ask (a copy, by default).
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

  /** Forgets the proof (the window was hidden, the app is asked to lock). */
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

/** What the system says when nobody may be at the machine any more (Electron's `powerMonitor`). */
export interface SystemPresence {
  on(event: 'lock-screen', listener: () => void): unknown;
  on(event: 'suspend', listener: () => void): unknown;
}

/**
 * A proof is about the person at the keyboard: it ends when the screen locks or the machine goes to sleep, not only
 * when its minute is up. Otherwise a copy asked for in the minute after the screen was locked and opened again would go
 * through on the proof of whoever had been there before.
 */
export function lockWithSystem(unlock: Pick<Unlock, 'lock'>, system: SystemPresence): void {
  system.on('lock-screen', () => unlock.lock());
  system.on('suspend', () => unlock.lock());
}
