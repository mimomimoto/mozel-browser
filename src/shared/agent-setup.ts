// The install and update lines Mozel offers for an agent's program. Nothing runs by itself: each line is shown
// first and runs in a terminal the user sees.

/**
 * Setup for the agents in shared/agent.ts `KNOWN_AGENTS`, by id. `pkg` is the npm package folder
 * (`…/lib/node_modules/<package>/…`); `update` is the program's own update command from its help.
 */
const AGENT_SETUP: Readonly<Record<string, { pkg: string; update: readonly string[] }>> = {
  claude: { pkg: '@anthropic-ai/claude-code', update: ['update'] },
  codex: { pkg: '@openai/codex', update: ['update'] },
  opencode: { pkg: '@opencode/cli', update: ['upgrade'] },
};

const shellWord = (word: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

/** The line that installs an agent Mozel knows by name; null for one it has no package for. */
export function installLine(knownId: string): string | null {
  const setup = AGENT_SETUP[knownId];
  return setup ? `npm install -g ${shellWord(setup.pkg)}` : null;
}
