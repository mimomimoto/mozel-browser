// The bundled marks of the agents' providers: one table from the ids that hosts and Mozel use for
// an agent's program to a file in `assets/providers/` (its NOTICE names each owner and source). Pure:
// `renderer/lib/provider-mark.ts` draws them. An unknown id gets a monogram (its first letter), so a
// new provider is never hidden.

/** One mark per provider; models use their provider's mark. */
export type ProviderMarkId = 'claude' | 'openai' | 'gemini' | 'opencode' | 'cursor' | 'copilot' | 'amp' | 'grok' | 'kiro' | 'antigravity';

interface ProviderMark {
  /** The file in `assets/providers/`. */
  file: string;
  /** `colour`: drawn as the file is (its owner's colours); `ink`: a one-colour mark drawn in the colour of the text beside it (black on light, white on dark), so it reads on every material. */
  draw: 'colour' | 'ink';
  /** The mark's owner (see assets/providers/NOTICE.md); never shown in place of the provider's name. */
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
 * Prefixes each mark matches at the start of a lower-cased id or name: T3 Code's instance ids
 * (`claudeAgent`, `codex`, `opencode`, `cursor`, `grok`, `kiro`, `antigravity`), Orca's agent ids
 * (`claude`, `codex`, `gemini`, `opencode`, `cursor`, `copilot`, `amp`), other provider ids
 * (`amp-acp`), Mozel's drivers and commands (`claude`, `codex`, `cursor-agent`), display names
 * (`Claude Code`, `Codex`, `GitHub Copilot`) and a model's maker when only that is known
 * (`anthropic/…`, `openai/…`, `gpt-…`, `google/…`). Codex uses OpenAI's mark. Order matters only
 * when one prefix starts another (none do).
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

/** The mark for an agent id or name from any host or Mozel; null when unknown (see `providerMonogram`). */
export function providerMarkOf(idOrName: string | null | undefined): ProviderMarkId | null {
  const low = (idOrName ?? '').trim().toLowerCase();
  if (low === '') return null;
  for (const [prefix, mark] of PREFIXES) {
    if (!low.startsWith(prefix)) continue;
    // `amp` must be a whole word: `ampere` or `amplify` are not Amp.
    if (prefix === 'amp' && /^amp[a-z]/.test(low) && !low.startsWith('amp-')) continue;
    return mark;
  }
  return null;
}

/** The monogram for a provider without a mark: the first letter or digit of its name or id, upper-cased; '?' when none. */
export function providerMonogram(idOrName: string | null | undefined): string {
  const first = [...(idOrName ?? '').trim()].find((char) => /[\p{L}\p{N}]/u.test(char));
  return first ? first.toUpperCase() : '?';
}
