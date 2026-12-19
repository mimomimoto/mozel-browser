// Local files an answer names: the path a link means however it was written (a path, `~/…`, a `file:` address,
// percent-escapes), and which kinds of file run their own scripts when a tab shows them. Pure: used by the
// conversation (what can be pressed) and by main (what is served).

/**
 * Kinds a tab shows as a document that may run its own scripts (a page, an SVG). They are served only from the
 * conversation's project folder, its own folder and the project's worktrees, never from elsewhere on the Mac.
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
