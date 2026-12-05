// The marks of the agents' providers, bundled as T3 Code, Orca and Paseo bundle them: one table from
// the ids every host and Mozel itself use for an agent's program to the file in `assets/providers/` (its NOTICE says
// whose each is and where it was taken from). Pure: the renderer draws them (`renderer/lib/provider-mark.ts`). An id no
// mark is known for gets a monogram, its first letter: a new provider is never hidden, only not yet drawn.

/** One mark per provider; models share their provider's (T3 Code draws a model's row with its provider's mark). */
export type ProviderMarkId = 'claude' | 'openai' | 'gemini' | 'opencode' | 'cursor' | 'copilot' | 'amp' | 'grok' | 'kiro' | 'antigravity';

export interface ProviderMark {
  /** The file in `assets/providers/`. */
  file: string;
  /**
   * How it is drawn: `colour`, as the file is (its owner's colours); `ink`, a one-colour mark drawn in the ink of the words
   * beside it (black on a light surface, white on a dark one, as T3 Code draws the same marks), so that it reads on every
   * material.
   */
  draw: 'colour' | 'ink';
  /** Whose mark it is (assets/providers/NOTICE.md says more); never shown in place of the provider's name. */
  owner: string;
}

export const PROVIDER_MARKS: Readonly<Record<ProviderMarkId, ProviderMark>> = {
  claude: { file: 'claude.svg', draw: 'colour', owner: 'Anthropic' },
  openai: { file: 'openai.svg', draw: 'ink', owner: 'OpenAI' },
  gemini: { file: 'gemini.png', draw: 'colour', owner: 'Google' },
  opencode: { file: 'opencode.svg', draw: 'ink', owner: 'OpenCode' },
  cursor: { file: 'cursor.svg', draw: 'ink', owner: 'Anysphere (Cursor)' },
  copilot: { file: 'copilot.svg', draw: 'ink', owner: 'GitHub' },
  amp: { file: 'amp.svg', draw: 'ink', owner: 'Amp' },
  grok: { file: 'grok.svg', draw: 'ink', owner: 'xAI' },
  kiro: { file: 'kiro.svg', draw: 'colour', owner: 'Amazon Web Services (Kiro)' },
  antigravity: { file: 'antigravity.png', draw: 'colour', owner: 'Google (Antigravity)' },
};

/**
 * The prefixes each mark answers to, matched at the start of an id or a name in lower case: T3 Code's instance ids
 * (`claudeAgent`, `codex`, `opencode`, `cursor`, `grok`, `kiro`, `antigravity`), Paseo's providers (`claude`, `codex`, `gemini`, `copilot`, `amp-acp`),
 * Orca's agent ids (`claude`, `codex`, `gemini`, `opencode`, `cursor`, `copilot`, `amp`), Mozel's drivers and commands
 * (`claude`, `codex`, `cursor-agent`), the names the words give (`Claude Code`, `Codex`, `GitHub Copilot`) and a model's
 * maker where only that is known (`anthropic/…`, `openai/…`, `gpt-…`, `google/…`). Codex is OpenAI's: its mark is
 * OpenAI's, as in every host. The order matters only where one prefix begins another (none do).
 */
const PREFIXES: ReadonlyArray<readonly [string, ProviderMarkId]> = [
  ['claude', 'claude'],
  ['anthropic', 'claude'],
  ['codex', 'openai'],
  ['openai', 'openai'],
  ['gpt-', 'openai'],
  ['gemini', 'gemini'],
  ['google', 'gemini'],
  ['opencode', 'opencode'],
  ['cursor', 'cursor'],
  ['copilot', 'copilot'],
  ['github copilot', 'copilot'],
  ['github-copilot', 'copilot'],
  ['amp', 'amp'],
  ['grok', 'grok'],
  ['kiro', 'kiro'],
  ['antigravity', 'antigravity'],
  ['agy', 'antigravity'],
];

/** The mark for an agent's id or name as any host or Mozel gives it; null where none is known (see `providerMonogram`). */
export function providerMarkOf(idOrName: string | null | undefined): ProviderMarkId | null {
  const low = (idOrName ?? '').trim().toLowerCase();
  if (low === '') return null;
  for (const [prefix, mark] of PREFIXES) {
    if (!low.startsWith(prefix)) continue;
    // `amp` is a word of its own: `ampere` or `amplify` are not Amp.
    if (prefix === 'amp' && /^amp[a-z]/.test(low) && !low.startsWith('amp-')) continue;
    return mark;
  }
  return null;
}

/** The letter a provider without a known mark wears: the first letter or digit of its name or id, raised; '?' with none. */
export function providerMonogram(idOrName: string | null | undefined): string {
  const first = [...(idOrName ?? '').trim()].find((char) => /[\p{L}\p{N}]/u.test(char));
  return first ? first.toUpperCase() : '?';
}
