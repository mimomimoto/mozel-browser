// A site's robots.txt, read before Mozel fetches anything of that site by itself (the dashboard's feeds). The rules of
// RFC 9309: the group that names the agent, else the `*` group; the longest matching rule wins, Allow over Disallow on a
// tie; `*` matches any run of characters and `$` ends the path. A file that cannot be read allows everything (a 4xx), as
// the RFC says; one that fails (5xx, no answer) is the caller's to treat as "not now". Pure.

interface Rule {
  allow: boolean;
  pattern: string;
}

function groupsOf(text: string): Array<{ agents: string[]; rules: Rule[] }> {
  const groups: Array<{ agents: string[]; rules: Rule[] }> = [];
  let current: { agents: string[]; rules: Rule[] } | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/).slice(0, 5_000)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const field = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (field === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (field === 'allow' || field === 'disallow') {
      // An empty Disallow allows everything: it is no rule.
      if (value === '') continue;
      current.rules.push({ allow: field === 'allow', pattern: value });
    }
  }
  return groups;
}

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  // Plain characters only, the stars made "anything": no expression of the site's is ever run as one.
  const parts = body.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${parts.join('.*')}${anchored ? '$' : ''}`).test(path);
}

/** Whether `agent` (a product token, "Mozel") may fetch `path` (with its query) under these rules. */
export function robotsAllows(text: string, agent: string, path: string): boolean {
  const groups = groupsOf(text);
  const name = agent.toLowerCase();
  const own = groups.filter((group) => group.agents.some((one) => one !== '*' && name.includes(one)));
  const chosen = own.length > 0 ? own : groups.filter((group) => group.agents.includes('*'));
  const rules = chosen.flatMap((group) => group.rules);
  let best: Rule | null = null;
  for (const rule of rules) {
    if (!matches(rule.pattern, path)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow && !best.allow)) best = rule;
  }
  return best === null || best.allow;
}
