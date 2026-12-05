// A conversation's dev server checked after each of its turns: its page loaded in a view nobody sees, on a session of
// its own (nothing of the user's: no cookies, no permissions, no downloads, no
// windows), for a few seconds after it loaded. What the page said was wrong (errors in its console, a load that failed,
// its process gone) is kept, ten at most; the conversation shows it as a chip by its field, and the agent hears of it only
// when the user presses it. Only an address on this machine is loaded (shared/served.ts `localAddresses` found it).

/** What a check found. */
export interface PageCheck {
  url: string;
  at: number;
  problems: string[];
}

export const CHECK_PROBLEMS_MAX = 10;
const PROBLEM_MAX = 300;

/** The page's events a check listens to, as a view's web contents sends them (tests give their own). */
export interface CheckedPage {
  load: (url: string) => Promise<void>;
  on: (event: 'error' | 'failed' | 'gone', listener: (text: string) => void) => void;
  close: () => void;
}

/** One problem in a line: what it said, and where (a file's name and line), cut to a length a chip can hold. */
export function problemLine(text: string, source = '', line = 0): string {
  const said = text.replace(/\s+/g, ' ').trim();
  const file = source ? source.replace(/^https?:\/\/[^/]+/, '').split('?')[0] : '';
  const where = file ? ` (${file}${line > 0 ? `:${line}` : ''})` : '';
  const whole = `${said}${where}`;
  return whole.length > PROBLEM_MAX ? `${whole.slice(0, PROBLEM_MAX - 1)}…` : whole;
}

/**
 * Loads the page and listens for `settleMs` after it loaded (a page that starts its app after the load reports there),
 * `timeoutMs` at most in all. The same problem said again counts once.
 */
export async function checkPage(url: string, open: () => CheckedPage, settleMs = 2500, timeoutMs = 20_000, now: () => number = Date.now): Promise<PageCheck> {
  const page = open();
  const problems: string[] = [];
  const add = (text: string): void => {
    if (problems.length < CHECK_PROBLEMS_MAX && !problems.includes(text)) problems.push(text);
  };
  page.on('error', add);
  page.on('failed', (text) => add(`The page did not load: ${text}`));
  page.on('gone', (text) => add(`The page’s process ended: ${text}`));
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), timeoutMs);
    });
    const loaded = page.load(url).then(
      () => new Promise<'done'>((resolve) => setTimeout(() => resolve('done'), settleMs)),
      (error: unknown) => {
        // Said once: a load that failed is also told as a failed load.
        if (!problems.some((problem) => problem.startsWith('The page did not load'))) add(`The page did not load: ${error instanceof Error ? error.message : String(error)}`);
        return 'done' as const;
      },
    );
    if ((await Promise.race([loaded, late])) === 'late') add(`The page did not finish loading within ${Math.round(timeoutMs / 1000)} seconds`);
  } finally {
    clearTimeout(timer);
    page.close();
  }
  return { url, at: now(), problems };
}
