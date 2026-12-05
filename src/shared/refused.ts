// A sign-in that the provider refuses because of what Mozel is. Google does not let a browser
// built on an embedded framework sign in ("This browser or app may not be secure"), whatever the
// account (measured). Mozel does not pose as another browser. What it can do
// is say so where the user stands, and hand the page to the system's default browser, which is
// what Google itself asks of such apps. Pure.

/** The address Google sends a browser to when it will not let it sign in. */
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
 * The page to open in the default browser instead. A site's own "Sign in with Google" opened the
 * refused page from a tab: that site (`opener`), where the user wanted to sign in. Otherwise the
 * page the sign-in was to lead to (`continue`, when it is a secure address), else Google's
 * sign-in itself. Never the refused page: it holds a token of this attempt.
 */
export function handOffFor(refused: string, opener: string | null): string {
  const from = web(opener);
  if (from && new URL(from).hostname !== 'accounts.google.com') return from;
  try {
    const onward = web(new URL(refused).searchParams.get('continue'));
    if (onward && onward.startsWith('https://')) return onward;
  } catch {
    /* not an address: the fallback */
  }
  return 'https://accounts.google.com/';
}
