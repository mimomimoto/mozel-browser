// A project's own variables, as a program started in it is given them (shared/project-env.ts): the plain values as
// written, and each value a password manager keeps read by the user's own program (main/vaults.ts) when it is needed.
// A value read is kept in memory for five minutes, so that several agents started together do not each ask; it is never
// written anywhere. What could not be read is said by name, and the program starts without it.

import { projectEnvOf, projectVariables, type ProjectEnv } from '../shared/project-env.ts';
import { vaultSpec, type VaultAsk } from '../shared/vaults.ts';
import type { VaultRead } from './vaults.ts';

const KEPT_MS = 5 * 60_000;

export interface ProjectEnvsDeps {
  kept: () => readonly ProjectEnv[];
  read: (ask: VaultAsk) => Promise<VaultRead>;
  now?: () => number;
}

export interface ProjectEnvRead {
  env: Record<string, string>;
  /** Each variable that was not given, and why, in a sentence. */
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
    // In the order written, whatever order the reads ended in.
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
      // What could not be read is asked again next time (the manager may be unlocked by then).
      if (!result.ok && this.values.get(key)?.read === read) this.values.delete(key);
      return result;
    });
    this.values.set(key, { at: now, read });
    return read;
  }
}
