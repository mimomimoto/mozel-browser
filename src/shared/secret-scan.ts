// Finds what looks like a key, a token or a private key in what a task's commit or push would
// include. Only the known shapes of such secrets; a match is reported by file and line, never quoted.

import { plainName } from './diff-view.ts';

/** Each kind, by its user-facing name. */
const SECRET_KINDS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: 'an API key (sk-…)', pattern: /sk-[A-Za-z0-9_-]{20,}/ },
  { name: 'a Stripe key', pattern: /[rs]k_live_[A-Za-z0-9]{20,}/ },
  { name: 'a GitHub token', pattern: /gh[pousr]_[A-Za-z0-9]{20,}/ },
  { name: 'a GitHub token', pattern: /github_pat_[A-Za-z0-9_]{20,}/ },
  { name: 'a GitLab token', pattern: /glpat-[A-Za-z0-9_-]{20,}/ },
  { name: 'an npm token', pattern: /npm_[A-Za-z0-9]{36}/ },
  { name: 'an AWS access key', pattern: /AKIA[0-9A-Z]{16}/ },
  { name: 'a Google API key', pattern: /AIza[0-9A-Za-z_-]{30,}/ },
  { name: 'a Slack token', pattern: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'a private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

/** One line that looks like a secret: where it is, and what kind. */
export interface SecretFound {
  file: string;
  line: number;
  kind: string;
}

/** Added lines of a unified diff that look like a secret, a few at most: each by file (new side's name) and line number in the new file. Removed lines and diff headers are not read. */
export function secretsInDiff(diff: string, max = 8): SecretFound[] {
  const found: SecretFound[] = [];
  let file = '';
  let next = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      const name = plainName(raw.slice(4));
      file = name === '/dev/null' ? '' : name.replace(/^b\//, '');
      continue;
    }
    if (raw.startsWith('@@')) {
      const head = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw);
      next = head ? Number(head[1]) : 0;
      continue;
    }
    if (raw.startsWith('+')) {
      const kind = SECRET_KINDS.find((candidate) => candidate.pattern.test(raw.slice(1)));
      if (kind && file !== '') {
        found.push({ file, line: next, kind: kind.name });
        if (found.length >= max) break;
      }
      next += 1;
    } else if (raw.startsWith(' ')) next += 1;
  }
  return found;
}

/** The confirmation's lines for the findings: "path:line (kind)", one per line. */
export function secretLines(found: readonly SecretFound[]): string {
  return found.map((one) => `${one.file}:${one.line} (${one.kind})`).join('\n');
}
