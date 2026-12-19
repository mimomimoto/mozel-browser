// A conversation's dev server, checked after each of its turns: the page is loaded in a hidden view on a session of its
// own (no cookies, permissions, downloads or windows of the user's) and watched for a few seconds after load. Problems
// (console errors, a failed load, a crashed process) are kept, ten at most. The conversation shows them as a chip by its
// field, and the agent hears of them only when the user presses it. Only addresses on this machine are loaded
// (shared/served.ts `localAddresses`).

export interface PageCheck {
  url: string;
  at: number;
  problems: string[];
}

const CHECK_PROBLEMS_MAX = 10;
const PROBLEM_MAX = 300;

/** The page events a check listens to, as a view's web contents sends them (tests pass their own). */
export interface CheckedPage {
  load: (url: string) => Promise<void>;
  on: (event: 'error' | 'failed' | 'gone', listener: (text: string) => void) => void;
  close: () => void;
}

/** One problem on one line: the message and its source file and line, cut to fit a chip. */
export function problemLine(text: string, source = '', line = 0): string {
  const said = text.replace(/\s+/g, ' ').trim();
  const file = source ? source.replace(/^https?:\/\/[^/]+/, '').split('?')[0] : '';
  const where = file ? ` (${file}${line > 0 ? `:${line}` : ''})` : '';
  const whole = `${said}${where}`;
  return whole.length > PROBLEM_MAX ? `${whole.slice(0, PROBLEM_MAX - 1)}…` : whole;
}

/**
 * Loads the page and listens for `settleMs` after load (a page that starts its app after load reports problems then),
 * `timeoutMs` at most in total. A repeated problem counts once.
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
        // Reported once: the failed load may already have arrived as a load-failure event.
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
