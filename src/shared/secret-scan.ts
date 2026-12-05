// What looks like a key, a token or a private key: in what a task's commit or push
// would take (Conductor's and Cursor's check before either). Only shapes that such secrets have; a line that matches
// is named by its file and line, never quoted.

/** Each kind, by the words that name it to the user. */
export const SECRET_KINDS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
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

/** True when the text holds something of a secret's shape. */
export function looksSecret(text: string): boolean {
  return SECRET_KINDS.some((kind) => kind.pattern.test(text));
}

/** One line that looks like a secret: where it is, and what kind it looks like. */
export interface SecretFound {
  file: string;
  line: number;
  kind: string;
}

/**
 * The added lines of a unified diff that look like a secret, a few at most: each by its file (the new side's name) and
 * its line number in the new file. Lines taken away, and the diff's own heads, are not read.
 */
export function secretsInDiff(diff: string, max = 8): SecretFound[] {
  const found: SecretFound[] = [];
  let file = '';
  let next = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      const name = raw.slice(4).trim();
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

/** The lines a question shows for what was found: "path:line (kind)", one a line. */
export function secretLines(found: readonly SecretFound[]): string {
  return found.map((one) => `${one.file}:${one.line} (${one.kind})`).join('\n');
}
