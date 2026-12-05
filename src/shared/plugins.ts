// Claude Code's plugins and the skills on this Mac, as Settings › Agents lists
// them: read from what Claude Code's own program says (`claude plugin list --json`, `claude plugin details <id>`, as
// recorded from version 2.1.319 in tests/fixtures/claude-plugin-*) and from the skills' own files. Pure: the readers.

export type PluginScope = 'user' | 'project' | 'local';

/** A plugin as the list shows it, for the project chosen (or for none). */
export interface PluginView {
  id: string;
  name: string;
  marketplace: string;
  version: string;
  scope: PluginScope;
  enabled: boolean;
  /** The project a project or local install is for. */
  project: string | null;
}

/** What `claude plugin details` says of a plugin: its parts and what they cost in tokens, as it estimates them. */
export interface PluginDetails {
  description: string;
  /** "Skills", "Agents", "Hooks", "MCP servers", "LSP servers": how many, their names, and its note ("no model context cost"). */
  parts: Array<{ kind: string; count: number; names: string; note: string }>;
  /** Tokens added to every session, as it estimates them (null: it said none). */
  alwaysOn: number | null;
  /** Each part's tokens: always on, and each time it is used. */
  each: Array<{ name: string; alwaysOn: number | null; onInvoke: number | null }>;
}

/** A skill's own file, read for the list. */
export interface SkillView {
  name: string;
  description: string;
  /** Whose: the user's own (~/.claude/skills) or the project's (.claude/skills). */
  where: 'yours' | 'project';
  file: string;
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * The plugins of `claude plugin list --json` that hold for a project (or for none): every user install, and a project
 * or local install only for that project. The same plugin may stand once per scope.
 */
export function pluginsFrom(json: string, project: string | null): PluginView[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: PluginView[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const r = entry as Record<string, unknown>;
    const id = str(r['id']);
    const scope = r['scope'] === 'user' || r['scope'] === 'project' || r['scope'] === 'local' ? r['scope'] : null;
    if (!/^[\w.-]+@[\w.-]+$/.test(id) || !scope) continue;
    const at = str(r['projectPath']) || null;
    if (scope !== 'user' && at !== project) continue;
    const [name = id, marketplace = ''] = id.split('@');
    out.push({ id, name, marketplace, version: str(r['version']), scope, enabled: r['enabled'] === true, project: scope === 'user' ? null : at });
  }
  return out.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
}

/** "~848 tok", "~2.4k", "~11.8k": tokens as a number; null for anything else. */
export function tokensFrom(text: string): number | null {
  const match = /~?\s*([\d.]+)\s*(k)?/i.exec(text.trim());
  if (!match) return null;
  const value = Number(match[1]) * (match[2] ? 1000 : 1);
  return Number.isFinite(value) ? Math.round(value) : null;
}

/** What `claude plugin details <id>` printed, read into its parts. */
export function pluginDetailsFrom(text: string): PluginDetails {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const description = /^\s*Description:\s*(.*)$/m.exec(text)?.[1]?.trim() ?? '';
  const parts: PluginDetails['parts'] = [];
  const each: PluginDetails['each'] = [];
  let section = '';
  for (const line of lines) {
    if (/^\S/.test(line)) {
      section = line.trim();
      continue;
    }
    if (section === 'Component inventory') {
      const part = /^\s+([A-Za-z][A-Za-z ]*?)\s+\((\d+)\)\s*(.*)$/.exec(line);
      if (!part) continue;
      const rest = part[3]!.trim();
      const note = /\(([^)]*)\)\s*$/.exec(rest)?.[1] ?? '';
      parts.push({ kind: part[1]!.trim(), count: Number(part[2]), names: rest.replace(/\s*\([^)]*\)\s*$/, '').trim(), note });
    } else if (section.startsWith('Per-component')) {
      const row = /^\s+(\S+)\s+(~?[\d.]+k?|—|-)\s+(~?[\d.]+k?|—|-)\s*$/.exec(line);
      if (row && row[1] !== 'component') each.push({ name: row[1]!, alwaysOn: tokensFrom(row[2]!), onInvoke: tokensFrom(row[3]!) });
    }
  }
  const always = /^\s*Always-on:\s*(\S+\s*tok|~?[\d.]+k?)/m.exec(text)?.[1];
  return { description, parts, alwaysOn: always ? tokensFrom(always) : null, each };
}

/** A skill's name and description from its SKILL.md's frontmatter; the folder's name where it has none. */
export function skillFrom(text: string, folder: string): { name: string; description: string } {
  const head = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, '\n'))?.[1] ?? '';
  const field = (key: string): string => {
    const match = new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(head);
    // Quoted, or the first line of a quoted value that goes on: the quotes are not the words.
    return (match?.[1] ?? '').trim().replace(/^['"]|['"]$/g, '');
  };
  return { name: field('name') || folder, description: field('description').replace(/\s+/g, ' ').slice(0, 300) };
}
