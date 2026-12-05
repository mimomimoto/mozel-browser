// Jira Cloud's issues for the rules that start tasks and for the home's list (shared/jira.ts): its REST API v3, asked with
// the Atlassian email and API token the user entered in Settings (kept in the Keychain or a password manager,
// main/host-keys.ts), to the user's own site under atlassian.net only; a redirect is followed only there
// (main/host-fetch.ts). The label goes into the JQL as a quoted string. Read-only: nothing is changed in
// Jira.

import type { Issue } from '../shared/issue-rules.ts';
import { JIRA_SITE, jiraIssuesFrom, jiraProblem, jiraSearch, jiraSearchUrl } from '../shared/jira.ts';
import type { HostSend } from './host-fetch.ts';

const NO_KEY = 'Jira needs your site, Atlassian email and an API token: enter them in Settings › Agents';

export interface JiraDeps {
  /** The user's token with its email and site, or null when none is kept (throws when the Keychain or a manager says no). */
  key: () => Promise<{ key: string; email: string | null; site: string | null } | null>;
  /** Jira refused the token: one read from a password manager is read again next time. */
  refused?: () => void;
  send: HostSend;
}

export class JiraIssues {
  private readonly deps: JiraDeps;

  constructor(deps: JiraDeps) {
    this.deps = deps;
  }

  /** The site's open issues with the label (any, for none; thirty at most), or why they could not be read. */
  async issues(label: string): Promise<{ ok: true; list: Issue[] } | { ok: false; message: string }> {
    let kept: Awaited<ReturnType<JiraDeps['key']>>;
    try {
      kept = await this.deps.key();
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'The token could not be read' };
    }
    if (!kept || !kept.email || !kept.site || !JIRA_SITE.test(kept.site)) return { ok: false, message: NO_KEY };
    try {
      const basic = Buffer.from(`${kept.email}:${kept.key}`, 'utf8').toString('base64');
      const answer = await this.deps.send({ method: 'POST', url: jiraSearchUrl(kept.site), headers: { Authorization: `Basic ${basic}`, Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(jiraSearch(label)) });
      const problem = jiraProblem(answer.status, answer.text);
      if (problem !== null && problem.startsWith('Jira refused')) this.deps.refused?.();
      if (problem !== null) return { ok: false, message: problem };
      return { ok: true, list: jiraIssuesFrom(JSON.parse(answer.text), kept.site) };
    } catch (error) {
      return { ok: false, message: error instanceof SyntaxError ? 'What Jira answered could not be read' : error instanceof Error ? error.message : 'Jira could not be reached' };
    }
  }
}
