// Prompt links (T3 Code's docs/user/prompt-links.md) in the browser: `mozel-prompt:new?prompt=…`
// clicked in a page opens the New Task card with the prompt, ready to be read and started. A link
// never runs anything and cannot choose permissions, branch or worktree: the card's own choices stay.
// Invisible characters are removed (they can hide instructions), and the card says so.

const PROMPT_SCHEME = 'mozel-prompt:';
const PROMPT_LINK_MAX = 8_000;

interface PromptLink {
  prompt: string;
  /** A GitHub repository as owner/name: selects the project when one open project matches. */
  repo: string | null;
  /** An agent by name or driver (claude, codex): selects the matching preset, if any. */
  agent: string | null;
  model: string | null;
  /** Invisible characters were removed from the prompt. */
  hidden: boolean;
}

/** Zero-width characters, joiners, direction marks, the BOM, and the invisible tag characters. */
const HIDDEN = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]|\u{E0000}|[\u{E0001}-\u{E007F}]/gu;

export function stripHidden(text: string): { text: string; hidden: boolean } {
  const clean = text.replace(HIDDEN, '');
  return { text: clean, hidden: clean !== text };
}

/** `owner/name` from owner/name, a github.com URL, or git@github.com:owner/name.git. */
export function repoOf(value: string): string | null {
  const m = /^(?:(?:https?:\/\/|ssh:\/\/git@|git@)github\.com[/:])?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(value.trim());
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

/** A parsed prompt link; null when it is not one or has no prompt. */
export function parsePromptLink(url: string): PromptLink | null {
  if (!url.toLowerCase().startsWith(PROMPT_SCHEME)) return null;
  const rest = url.slice(PROMPT_SCHEME.length).replace(/^\/\//, '');
  const at = rest.indexOf('?');
  if (rest.slice(0, at === -1 ? undefined : at).replace(/\/$/, '') !== 'new' || at === -1) return null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(rest.slice(at + 1));
  } catch {
    return null;
  }
  const { text, hidden } = stripHidden((params.get('prompt') ?? '').slice(0, PROMPT_LINK_MAX));
  if (text.trim() === '') return null;
  const word = (key: string, max: number): string | null => {
    const value = stripHidden(params.get(key) ?? '').text.trim();
    return value !== '' && value.length <= max ? value : null;
  };
  const repo = word('repo', 300);
  return { prompt: text.replace(/\r\n?/g, '\n'), repo: repo ? repoOf(repo) : null, agent: word('agent', 60) ?? word('provider', 60), model: word('model', 120), hidden };
}

/** The link that opens these words as a draft (and, when given, for this repository, agent and model). */
export function promptLink(link: { prompt: string; repo?: string | null; agent?: string | null; model?: string | null }): string {
  const params = new URLSearchParams({ prompt: link.prompt.slice(0, PROMPT_LINK_MAX) });
  if (link.repo) params.set('repo', link.repo);
  if (link.agent) params.set('agent', link.agent);
  if (link.model) params.set('model', link.model);
  return `${PROMPT_SCHEME}new?${params.toString()}`;
}
