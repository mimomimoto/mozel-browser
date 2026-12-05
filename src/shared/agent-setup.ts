// Getting an agent's program onto this machine and keeping it current: what its version flag printed, where the
// program came from (read from where it really lies), and the lines Mozel offers to run in a terminal of its own.
// Mozel installs and updates nothing by itself: each line is shown before it is run, in a terminal the user sees.

/**
 * What Mozel knows about the programs of the agents it knows by name (shared/agent.ts `KNOWN_AGENTS`), by their id.
 * The package names are the folders npm puts each program in on a Mac
 * (`…/lib/node_modules/<package>/…`), each found by `npm view`; the update words are from each program's own help
 * (Claude Code 2.1.319 `update`, Codex 0.169 `update`, OpenCode 2.3.0 `upgrade`). Not tried: running an install or an
 * update to its end.
 */
export const AGENT_SETUP: Readonly<Record<string, { pkg: string; update: readonly string[] }>> = {
  claude: { pkg: '@anthropic-ai/claude-code', update: ['update'] },
  codex: { pkg: '@openai/codex', update: ['update'] },
  opencode: { pkg: '@opencode/cli', update: ['upgrade'] },
};

const shellWord = (word: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

/** A package's name as npm writes it, with or without a scope. */
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

/**
 * The version in what a program printed for `--version`: the first run of numbers with dots ("2.1.319 (Claude Code)",
 * "codex-cli 0.169.0", "opencode v2.3.0"). Null when it printed none.
 */
export function versionFrom(said: string): string | null {
  const found = /(?:^|[^\d.])v?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.]+)?)(?![\d.])/.exec(said.slice(0, 2000));
  return found ? found[1]! : null;
}

export type InstallSource = { kind: 'npm'; pkg: string } | { kind: 'brew'; name: string } | { kind: 'cask'; name: string } | { kind: 'unknown' };

/**
 * Where a program came from, read from where it really lies (its path with every link followed): a package npm
 * installed for the whole machine, a formula or a cask of Homebrew, or nothing Mozel can tell. A package inside a
 * project's own `node_modules` is not one of the machine's.
 */
export function installSource(realPath: string): InstallSource {
  const parts = realPath.split(/[\\/]/);
  const at = parts.findIndex((part, index) => part === 'node_modules' && (parts[index - 1] === 'lib' || parts[index - 1] === 'npm'));
  if (at !== -1) {
    const first = parts[at + 1] ?? '';
    const pkg = first.startsWith('@') ? `${first}/${parts[at + 2] ?? ''}` : first;
    if (NPM_NAME.test(pkg)) return { kind: 'npm', pkg };
  }
  for (const [folder, kind] of [['Cellar', 'brew'], ['Caskroom', 'cask']] as const) {
    const index = parts.indexOf(folder);
    const name = index === -1 ? '' : (parts[index + 1] ?? '');
    if (/^[a-z0-9][a-z0-9@._+-]*$/i.test(name)) return { kind, name };
  }
  return { kind: 'unknown' };
}

/**
 * The line that brings an agent's program up to date: the program's own word for it where Mozel knows one (it knows
 * how it was installed), else the word of what installed it. Null when Mozel knows neither.
 */
export function updateLine(program: string, knownId: string | null, source: InstallSource): string | null {
  const own = knownId ? AGENT_SETUP[knownId]?.update : undefined;
  if (own) return [program, ...own].map(shellWord).join(' ');
  if (source.kind === 'npm') return `npm install -g ${shellWord(`${source.pkg}@latest`)}`;
  if (source.kind === 'brew') return `brew upgrade ${shellWord(source.name)}`;
  if (source.kind === 'cask') return `brew upgrade --cask ${shellWord(source.name)}`;
  return null;
}

/** The line that installs an agent Mozel knows by name; null for one it has no package for. */
export function installLine(knownId: string): string | null {
  const setup = AGENT_SETUP[knownId];
  return setup ? `npm install -g ${shellWord(setup.pkg)}` : null;
}
