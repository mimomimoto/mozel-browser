// Readers for Claude Code's plugins and the skills on this Mac, as Settings › Agents lists them:
// parsed from `claude plugin list --json` (recorded from version 2.1.319 in
// tests/fixtures/claude-plugin-*) and from the skills' own files. Pure.

type PluginScope = 'user' | 'project' | 'local';

/** A plugin as listed for the chosen project (or for none). */
export interface PluginView {
  id: string;
  name: string;
  marketplace: string;
  version: string;
  scope: PluginScope;
  enabled: boolean;
  /** The project a project-scope or local install belongs to. */
  project: string | null;
}

export interface SkillView {
  name: string;
  description: string;
  /** The user's own (~/.claude/skills) or the project's (.claude/skills). */
  where: 'yours' | 'project';
  file: string;
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Plugins from `claude plugin list --json` that apply to a project (or none): every user install, and project or local installs only for that project. A plugin may appear once per scope. */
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

/** A skill's name and description from its SKILL.md frontmatter; the folder name when it has none. */
export function skillFrom(text: string, folder: string): { name: string; description: string } {
  const head = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, '\n'))?.[1] ?? '';
  const field = (key: string): string => {
    const match = new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(head);
    // A quoted value, or the first line of a multi-line quoted value, without the quotes.
    return (match?.[1] ?? '').trim().replace(/^['"]|['"]$/g, '');
  };
  return { name: field('name') || folder, description: field('description').replace(/\s+/g, ' ').slice(0, 300) };
}
