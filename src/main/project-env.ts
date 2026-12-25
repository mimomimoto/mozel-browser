// A project's own environment variables, as given to a program started in it (shared/project-env.ts): plain values as
// written, and password-manager values read through the user's own CLI (vaults.ts) when needed. A read value is cached
// in memory for five minutes so that commands run one after the other do not each ask; it is never written anywhere. A value
// that could not be read is reported by name, and the program starts without it.

import { projectEnvOf, projectVariables, type ProjectEnv } from '../shared/project-env.ts';
import { vaultSpec, type VaultAsk } from '../shared/vaults.ts';
import type { VaultRead } from './vaults.ts';

const KEPT_MS = 5 * 60_000;

interface ProjectEnvsDeps {
  kept: () => readonly ProjectEnv[];
  read: (ask: VaultAsk) => Promise<VaultRead>;
  now?: () => number;
}

interface ProjectEnvRead {
  env: Record<string, string>;
  /** Each variable that was not set, with the reason as a sentence. */
  problems: string[];
}

export class ProjectEnvs {
  private readonly deps: ProjectEnvsDeps;
  private readonly values = new Map<string, { at: number; read: Promise<VaultRead> }>();

  constructor(deps: ProjectEnvsDeps) {
    this.deps = deps;
  }

  /** The variables of the project the folder is or lies in. */
  async of(folder: string): Promise<ProjectEnvRead> {
    const variables = projectVariables(projectEnvOf(this.deps.kept(), folder));
    const env: Record<string, string> = {};
    const problems: string[] = [];
    await Promise.all(
      variables.map(async (variable) => {
        if (variable.from === null) {
          env[variable.name] = variable.value;
          return;
        }
        const read = await this.read(variable.from);
        if (read.ok) env[variable.name] = read.value;
        else problems.push(`${variable.name} (${vaultSpec(variable.from.vault).name}): ${read.message.replace(/\.$/, '')}`);
      }),
    );
    // In the order written, whatever order the reads finished in.
    const ordered: Record<string, string> = {};
    for (const variable of variables) if (variable.name in env) ordered[variable.name] = env[variable.name]!;
    return { env: ordered, problems };
  }

  private read(ask: VaultAsk): Promise<VaultRead> {
    const now = (this.deps.now ?? Date.now)();
    const key = `${ask.vault}\u0000${ask.reference}`;
    const kept = this.values.get(key);
    if (kept && now - kept.at < KEPT_MS) return kept.read;
    const read = this.deps.read(ask).then((result) => {
      // A failed read is retried next time (the manager may be unlocked by then).
      if (!result.ok && this.values.get(key)?.read === read) this.values.delete(key);
      return result;
    });
    this.values.set(key, { at: now, read });
    return read;
  }
}
