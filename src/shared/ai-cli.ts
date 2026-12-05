// Which command lines put an AI at the other end of a terminal (Claude Code, Codex, …). The
// reply strip rises for those only: a shell back at its prompt has not answered anything.
// Main reads the command line of a terminal's foreground job with ps (main/foreground.ts).

/** CLIs known by the name they are started with: one of them typed into a shell makes that terminal an agent's. */
export const AI_CLIS: readonly string[] = ['claude', 'claude-code', 'codex', 'gemini', 'aider', 'opencode', 'cursor-agent', 'copilot', 'qwen', 'amp', 'goose', 'crush', 'droid', 'cline', 'auggie'];

/** Words that start another program instead of being one: `node …/bin/claude`, `npm exec @openai/codex`, `uv run aider`. */
const LAUNCHERS = new Set(['node', 'nodejs', 'bun', 'deno', 'npx', 'bunx', 'npm', 'pnpm', 'yarn', 'exec', 'dlx', 'x', 'run', 'env', 'uv', 'uvx', 'pipx', 'python', 'sh', 'bash', 'zsh', 'command', 'nohup', 'caffeinate']);

/**
 * The program a command line runs, by name: its first word that is neither a launcher, a flag,
 * a VAR=value prefix nor a number. `node /opt/bin/claude --resume` → "claude";
 * `python3.12 -m aider` → "aider"; `vim claude.md` → "vim".
 */
export function programName(commandLine: string): string | null {
  for (const word of commandLine.trim().split(/\s+/)) {
    if (word === '' || word.startsWith('-') || /^\d+$/.test(word) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
    const base = (word.split(/[\\/]/).pop() ?? '').replace(/\.(?:m?js|cjs|ts|exe|cmd|sh|py)$/i, '').toLowerCase();
    if (base === '' || LAUNCHERS.has(base) || /^python\d/.test(base)) continue;
    return base;
  }
  return null;
}

/** The names that count as an AI CLI: the built-in list, and the programs of the given commands. */
export function aiNames(presetCommands: readonly string[]): Set<string> {
  const names = new Set(AI_CLIS);
  for (const command of presetCommands) {
    const name = programName(command);
    if (name) names.add(name);
  }
  return names;
}

/**
 * Who holds a terminal, given the command line of its foreground job ('' = the shell waits at
 * its prompt, null = unknown, e.g. on Windows).
 * - A known AI CLI: its name.
 * - A session started with a command of its own (the Sessions drawer's field): whatever it runs is the agent, so
 *   that program's name.
 * - The shell prompt, or any other program in a plain shell (vim, a dev server): null.
 */
export function aiInForeground(foreground: string | null, names: ReadonlySet<string>, fromAgentPreset: boolean, presetCommand: string): string | null {
  if (foreground === '') return null;
  if (foreground === null) return fromAgentPreset ? (programName(presetCommand) ?? 'agent') : null;
  const name = programName(foreground);
  if (name !== null && names.has(name)) return name;
  return fromAgentPreset ? (name ?? 'agent') : null;
}

/**
 * A terminal title without the decorations programs animate in front of it: Claude Code's
 * spinner glyph ("✳ Fix the parser", "⠂ Fix the parser"), Codex's blinking "[ ! ] Action
 * Required | …". A row or a strip that shows the title must not flicker with them.
 */
export function stableTitle(title: string): string {
  const stable = title.replace(/^(?:\s*\[[^\]\p{L}\p{N}]{0,3}\]\s*|\s*[^\p{L}\p{N}\s([{"'`/~.$#@-]\s+)+/u, '').trim();
  return stable === '' ? title.trim() : stable;
}
