// Local files an answer names or the user types: the path a link or typed text means however it was written (a path,
// `~/…`, a `file:` address, percent-escapes), and which kinds of file run their own scripts when a tab shows them. Pure:
// used by the conversation (what can be pressed) and by main (what is served).

/**
 * Kinds a tab shows as a document that may run its own scripts (a page, an SVG). An answer opens them only from the
 * conversation's project folder, its own folder and the project's worktrees; one the user names in the address field
 * from elsewhere on the Mac runs alone (main/pages.ts).
 */
export const RUNS_SCRIPTS = /\.(html?|xhtml|svg)$/i;

/** The kinds of file Mozel shows in a tab itself: pages, Markdown, images, video, audio, text and data. */
export const SHOWN_IN_MOZEL = /\.(html?|md|markdown|png|jpe?g|gif|webp|svg|mp4|m4v|mov|webm|mp3|m4a|wav|ogg|txt|log|csv|json|ya?ml|toml)$/i;

/** `%xx` escapes decoded, or the text unchanged when it holds a broken one. */
function undone(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * The local path a link names, or null for none (a web address, another app's scheme, an anchor in the answer). A
 * `file:` address gives its path (`file:///a/b`, `file://localhost/a/b`; another host is not this Mac). Any other link
 * without a scheme is a path as written (absolute, `~/…`, or relative to the conversation's folder), with query and
 * fragment removed and escapes decoded (Markdown links write a space as `%20`).
 */
export function localPathOf(href: string): string | null {
  const link = href.trim();
  if (/^file:/i.test(link)) {
    const named = /^file:\/\/(?:localhost)?(\/[^?#]*)/i.exec(link);
    return named ? undone(named[1]!) : null;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(link)) return null;
  const bare = link.replace(/[?#].*$/, '');
  if (bare === '' || bare.includes('\0')) return null;
  return undone(bare);
}

/** A place on this Mac as typed or pasted text names it. */
interface TypedPath {
  /** The paths it may mean, likeliest first (`~/…` as written). */
  paths: string[];
  /** Written as nothing but a place is (`file:`, `~/`): with nothing there it is a wrong path, not words to search for. */
  sure: boolean;
}

/**
 * What text typed or pasted into the address field names on this Mac: a `file:` address, or a path from the root or the
 * home folder, as Finder copies it, as a shell writes it (in quotes, `\ ` for a space) or as a link does (`%20`). Null
 * for words, a web address, a `file:` address of another computer, and a relative path, which starts from no folder here.
 */
export function typedPath(raw: string): TypedPath | null {
  const text = raw.trim().replace(/^(['"`])([\s\S]+)\1$/, '$2').trim();
  if (text.length > 4096 || /[\0\r\n]/.test(text)) return null;
  const address = /^file:(?:\/\/(?:localhost)?)?(\/(?!\/).*)$/i.exec(text);
  const named = address?.[1] ?? (/^(?:~\/|\/(?!\/))/.test(text) ? text : null);
  if (named === null) return null;
  // An address ends before `?` and `#` and writes a space as `%20`; a path is meant as it stands first of all, since a
  // file's name may hold any of those.
  const ended = undone(named.replace(/[?#].*$/, ''));
  const paths = address ? [ended, undone(named), named] : [named, named.replace(/\\(.)/g, '$1'), undone(named), ended];
  return { paths: [...new Set(paths)], sure: address !== null || named.startsWith('~/') };
}

/** A path as a person writes it: from the home folder on, `~/…`. */
export const fromHome = (file: string, home: string): string => (file === home || file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file);

/** Whether a link names a local file with an extension (a file, not a folder or a word), so it is pressable in an answer. */
export function namesLocalFile(href: string): boolean {
  const named = localPathOf(href);
  return named !== null && /[^/]\.[A-Za-z0-9]{1,8}$/.test(named);
}

/**
 * A path inside prose: an absolute or `~/` path ending in a file extension (folder and file names in any script,
 * Japanese too), or a page path relative to the conversation's folder (`reports/summary.html`). It ends where the words
 * continue (Japanese text or a full stop right after the extension).
 */
export const PLAIN_PATH = /(?<![\w@.+~/-])((?:~\/|\/)(?:[\p{L}\p{N}_@.+-]+\/)+[\p{L}\p{N}_@.+-]+\.[A-Za-z0-9]{1,8}|(?:\.{1,2}\/)?(?:[\w@.+-]+\/)*[\w@+-][\w@.+-]*\.html?)(?![\w@+/-]|\.[A-Za-z0-9])/gu;

/** Text that may hold such a path (a cheap test before scanning with PLAIN_PATH). */
export const MAY_HOLD_PATH = /[~/][^\s/]+\/|\.html?(?![A-Za-z0-9])/i;

/**
 * A path as an answer writes one in code: folders and a name (in any script), or a file with a known extension,
 * optionally with a line number. A path with spaces (`/Users/me/My Project/report.html`) counts when it ends in a kind
 * Mozel shows or a PDF, so a command with arguments (`/usr/bin/python script.py`) does not.
 */
export const CODE_PATH = /^(?:\.{1,2}\/|\/|~\/)?(?:[\p{L}\p{N}_@.+-]+\/)+[\p{L}\p{N}_@.+-]+(?::\d+(?::\d+)?)?$|^[\p{L}\p{N}_@+-][\p{L}\p{N}_@.+-]*\.(?:[cm]?[jt]sx?|json|md|css|html?|py|rs|go|java|kt|swift|[ch](?:pp)?|rb|sh|ya?ml|toml|txt|lock|sql)(?::\d+(?::\d+)?)?$|^(?:~\/|\/)(?:[^\n/]+\/)+[^\n/]*[^\s/]\.(?:html?|md|markdown|pdf|png|jpe?g|gif|webp|svg|mp4|m4v|mov|webm|mp3|m4a|wav|ogg|txt|log|csv|json|ya?ml|toml)$/u;
