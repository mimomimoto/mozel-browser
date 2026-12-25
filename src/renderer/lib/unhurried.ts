// Drawing that agents set off and nobody asked for (a timeline of many conversations): it may take a twentieth of this
// page's time, however much there is to draw and however fast they work. What the user does is drawn at once.

/** The least and the longest it waits for the next time. */
const LEAST_MS = 250;
const MOST_MS = 5_000;
const SHARE = 1 / 20;

export class Unhurried {
  private until = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly again: () => void;

  /** `again`: called once it may be done, where it was put off. */
  constructor(again: () => void) {
    this.again = again;
  }

  /** Whether it may be done now. `asked`: it shows what the user just did. */
  may(asked: boolean): boolean {
    const left = this.until - Date.now();
    if (asked || left <= 0) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      return true;
    }
    this.timer ??= setTimeout(() => {
      this.timer = null;
      this.again();
    }, left);
    return false;
  }

  /** It was done, and took this long. */
  took(ms: number): void {
    this.until = Date.now() + Math.min(MOST_MS, Math.max(LEAST_MS, ms / SHARE));
  }
}
