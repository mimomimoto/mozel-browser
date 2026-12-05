// What a host's conversation runs on, in words for a row of the sidebar: the agent's program by its name and the
// model by its own short name, from the ids a host gives (T3's `claudeAgent` and `claude-haiku-5-5`; Orca's agent ids).
// Pure. An id nobody here knows is shown
// as it is, its first letter raised: a new provider is never hidden, only not yet shortened.

/** The agent's program for a host's provider instance id. */
export function agentWords(instanceId: string): string {
  const id = instanceId.trim();
  if (id === '') return '';
  const low = id.toLowerCase();
  if (low.startsWith('claude')) return 'Claude';
  if (low.startsWith('codex') || low.startsWith('openai')) return 'Codex';
  if (low.startsWith('gemini') || low.startsWith('google')) return 'Gemini';
  if (low.startsWith('opencode')) return 'OpenCode';
  if (low.startsWith('cursor')) return 'Cursor';
  if (low.startsWith('copilot') || low.startsWith('github')) return 'Copilot';
  if (low.startsWith('amp')) return 'Amp';
  // An id written as words already (Orca's `Claude Code`), or one of a kind not seen: as it is, with a capital.
  return id.charAt(0).toUpperCase() + id.slice(1);
}

/** The maker's name a model's id begins with, which the agent's own name says already. */
const MAKERS = /^(claude|anthropic|openai|google|gemini)[-_/ ]/i;

/**
 * A model by its short name: `claude-haiku-5-5` is "Haiku 5.5", `claude-opus-5-5-20261101` "Opus 5.5" (a date is not a
 * name), `gpt-5.5-codex` "GPT-5.5 Codex", `gemini-3-pro` "3 Pro" after the agent Gemini, `o4-mini` "o4 Mini"; null and
 * '' are '' (the host did not say).
 */
export function modelWords(modelId: string | null | undefined, agent = ''): string {
  if (!modelId) return '';
  let id = modelId.trim();
  if (id === '') return '';
  // Only the model's own name is the user's: a provider's path (`anthropic/claude-…`) and the maker's prefix go.
  id = id.slice(id.lastIndexOf('/') + 1);
  id = id.replace(MAKERS, '');
  if (agent !== '' && id.toLowerCase().startsWith(`${agent.toLowerCase()}-`)) id = id.slice(agent.length + 1);
  // A release date at the end (`-20261101`), or a `-latest`: not part of the name.
  id = id.replace(/[-_](\d{8}|latest)$/i, '');
  // Two numbers in a row are one version (`5-5` is 5.5); a number alone stays (`gemini-3-pro`: 3 Pro).
  const parts: string[] = [];
  for (const part of id.split(/[-_]/).filter((part) => part !== '')) {
    const last = parts.at(-1);
    if (last !== undefined && /^\d+$/.test(last) && /^\d+$/.test(part)) parts[parts.length - 1] = `${last}.${part}`;
    else parts.push(part);
  }
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const next = parts[i + 1];
    if (/^gpt/i.test(part)) {
      // `gpt-5.5` is written GPT-5.5 as its maker writes it; the version joins the letters.
      const version = next !== undefined && /^\d+(\.\d+)?$/.test(next) ? next : null;
      out.push(version ? `GPT-${version}` : part.toUpperCase());
      if (version) i++;
      continue;
    }
    if (/^o\d+$/i.test(part)) {
      out.push(part.toLowerCase());
      continue;
    }
    if (/^\d+(\.\d+)?$/.test(part)) {
      out.push(part);
      continue;
    }
    out.push(part.charAt(0).toUpperCase() + part.slice(1));
  }
  return out.join(' ');
}

/** The one line a row says: "Claude · Haiku 5.5"; the agent alone where the model is unknown; '' with neither. */
export function runsOnWords(on: { agent: string; model: string | null } | null | undefined): string {
  if (!on) return '';
  const agent = agentWords(on.agent);
  const model = modelWords(on.model, agent);
  return [agent, model].filter((part) => part !== '').join(' · ');
}
