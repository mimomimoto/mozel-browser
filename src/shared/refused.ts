// Sign-ins a provider refuses because of what Mozel is. Google does not let a browser built on an
// embedded framework sign in ("This browser or app may not be secure"), for any account (measured).
// Mozel does not pose as another browser. It says so in place and hands the page to the system's
// default browser, which is what Google asks of such apps. Pure.

/** The URL Google sends a browser to when it refuses its sign-in. */
export function signInRefused(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'accounts.google.com' && /^\/(v\d+\/)?signin\/rejected(\/|$)/.test(parsed.pathname);
  } catch {
    return false;
  }
}

const web = (value: string | null | undefined): string | null => {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
};

/**
 * The page to open in the default browser instead: the site that opened the refused page from a tab
 * (`opener`, via its "Sign in with Google"), else the sign-in's destination (`continue`, when it is
 * https), else Google's sign-in itself. Never the refused page: it holds a token of this attempt.
 */
export function handOffFor(refused: string, opener: string | null): string {
  const from = web(opener);
  if (from && new URL(from).hostname !== 'accounts.google.com') return from;
  try {
    const onward = web(new URL(refused).searchParams.get('continue'));
    if (onward && onward.startsWith('https://')) return onward;
  } catch {
    /* not a URL: use the fallback */
  }
  return 'https://accounts.google.com/';
}
