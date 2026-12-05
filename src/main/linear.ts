// Linear issues for the rules that start tasks (decision 0009): its GraphQL API, asked with the personal API key the
// user entered in Settings (kept in the Keychain, main/host-keys.ts). A personal key goes in the Authorization header
// as is (`Bearer` is for OAuth tokens), to api.linear.app only; a redirect is followed only there (main/host-fetch.ts).
// The label is a query variable, never written into the query. Read-only: nothing is changed in Linear.

import type { Issue } from '../shared/issue-rules.ts';
import { LINEAR_API, LINEAR_ISSUES, LINEAR_OPEN_ISSUES, linearIssuesFrom, linearProblem } from '../shared/linear.ts';
import type { HostSend } from './host-fetch.ts';

const NO_KEY = 'Linear needs a personal API key: enter it in Settings › Agents';

export interface LinearDeps {
  /** The user's key, or null when none is kept (throws when the Keychain or a password manager says no). */
  key: () => Promise<{ key: string } | null> | { key: string } | null;
  /** Linear refused the key: one read from a password manager is read again next time. */
  refused?: () => void;
  send: HostSend;
}

export class LinearIssues {
  private readonly deps: LinearDeps;

  constructor(deps: LinearDeps) {
    this.deps = deps;
  }

  /** The workspace's open issues with the label (any, for none; thirty at most), or why they could not be read. */
  async issues(label: string): Promise<{ ok: true; list: Issue[] } | { ok: false; message: string }> {
    let kept: Awaited<ReturnType<LinearDeps['key']>>;
    try {
      kept = await this.deps.key();
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'The key could not be read' };
    }
    if (!kept) return { ok: false, message: NO_KEY };
    try {
      const answer = await this.deps.send({ method: 'POST', url: LINEAR_API, headers: { Authorization: kept.key, Accept: 'application/json' }, body: JSON.stringify(label ? { query: LINEAR_ISSUES, variables: { label, first: 30 } } : { query: LINEAR_OPEN_ISSUES, variables: { first: 30 } }) });
      const problem = linearProblem(answer.status, answer.text);
      if (problem !== null && problem.startsWith('Linear refused the key')) this.deps.refused?.();
      if (problem !== null) return { ok: false, message: problem };
      return { ok: true, list: linearIssuesFrom(JSON.parse(answer.text)) };
    } catch (error) {
      return { ok: false, message: error instanceof SyntaxError ? 'What Linear answered could not be read' : error instanceof Error ? error.message : 'Linear could not be reached' };
    }
  }
}
