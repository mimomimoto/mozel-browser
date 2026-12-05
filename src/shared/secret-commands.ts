// Commands that print secrets by nature (docs/decisions/0009-the-remaining-gaps.md, section 6): their output is neither
// shown in a conversation nor kept in it, as Zeron withholds it from its synced transcript (crates/proto/src/redact.rs,
// `command_prints_secrets`, ported here word for word where it applies) with the password managers Mozel reads added,
// and the files Mozel writes a secret's value to. The agent was given the output by its own program; Mozel cannot take
// that back, and says so. Pure.

/** What stands where such a command's output would. */
export const SECRET_OUTPUT_WITHHELD = 'Not kept: this command prints secrets. The agent was given what it printed; Mozel neither shows nor keeps it.';

/** An environment variable's name (an uppercase `KEY`), as Zeron reads `VAR=x` before a command. */
const isEnvKey = (key: string): boolean => /^[A-Z_][A-Z0-9_]*$/.test(key);

/** A file whose contents are secrets: `.env*`, `*credentials*`, `*.pem`, `*.key`, an ssh key, `.netrc` and the like, and the files Mozel keeps a typed secret in. */
function secretFile(arg: string): boolean {
  if (arg.startsWith('-')) return false;
  if (/(?:^|\/)agent-secrets\//.test(arg)) return true;
  const base = (arg.split('/').at(-1) ?? arg).toLowerCase();
  return base.startsWith('.env') || base.includes('credentials') || base.endsWith('.pem') || base.endsWith('.key') || base.startsWith('id_') || ['.netrc', '.pgpass', '.npmrc', '.pypirc'].includes(base);
}

function segmentPrintsSecrets(all: string[]): boolean {
  let words = all;
  // What runs another command: `sudo`, `exec`, `time`, `VAR=x`, a shell's `-c` / `-lc`.
  for (;;) {
    const first = words[0];
    if (first === undefined) return false;
    const name = first.split('/').at(-1) ?? first;
    const shell = ['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh'].includes(name);
    if (['sudo', 'exec', 'command', 'nohup', 'time', 'doas', 'xargs'].includes(name) || (first.includes('=') && isEnvKey(first.split('=')[0] ?? ''))) words = words.slice(1);
    else if (shell && words[1]?.startsWith('-') && words[1].includes('c')) words = words.slice(2);
    else break;
  }
  const name = words[0]!.split('/').at(-1) ?? words[0]!;
  const args = words.slice(1);
  const has = (word: string): boolean => args.includes(word);
  const pair = (a: string, b: string): boolean => args.some((word, i) => word === a && args[i + 1] === b);
  switch (name) {
    case 'printenv':
      return true;
    // `env` alone (or with options or assignments only) lists the environment; `env FOO=1 cmd` runs `cmd`.
    case 'env':
      return args.every((arg) => arg.startsWith('-') || arg.includes('='));
    case 'export':
    case 'declare':
    case 'typeset':
      return args.length === 0 || has('-p') || has('-x');
    case 'set':
      return args.length === 0;
    case 'cat':
    case 'bat':
    case 'less':
    case 'more':
    case 'head':
    case 'tail':
    case 'strings':
    case 'xxd':
    case 'nl':
      return args.some(secretFile);
    case 'base64':
      return has('-d') || has('--decode') || has('-D');
    case 'gpg':
    case 'gpg2':
      return has('-d') || has('--decrypt');
    case 'security':
      return args[0] === 'find-generic-password' || args[0] === 'find-internet-password';
    case 'pass':
    case 'gopass':
      return args[0] === 'show' || args[0] === 'cat';
    case 'op':
      return args[0] === 'read' || args[0] === 'inject' || (args[0] === 'item' && args[1] === 'get');
    case 'aws':
      return args[0] === 'configure' && (args[1] === 'get' || args[1] === 'export-credentials');
    case 'gcloud':
      return pair('auth', 'print-access-token') || pair('auth', 'print-identity-token');
    case 'gh':
      return args[0] === 'auth' && args[1] === 'token';
    case 'az':
      return pair('account', 'get-access-token');
    // The password managers a secret's card reads (shared/vaults.ts), asked the way that prints a secret.
    case 'bw':
      return args[0] === 'get' || args[0] === 'unlock';
    case 'pass-cli':
      return args[0] === 'item' && args[1] === 'view';
    case 'dcli':
      return args[0] === 'read' || args[0] === 'password' || args[0] === 'p';
    case 'keepassxc-cli':
      return args[0] === 'show' || args[0] === 'clip';
    case 'lpass':
      return args[0] === 'show';
    default:
      return false;
  }
}

/** Whether a command line, or any command in it (pipes, `;`, `&&`, a shell's `-c`), prints secrets by nature. */
export function commandPrintsSecrets(command: string): boolean {
  // Quotes go: `zsh -lc 'env'` is `env` (a quoted file name reads the same unquoted).
  const flat = command.replace(/['"`(){}]/g, ' ');
  return flat.split(/[|;&\n]/).some((segment) => segmentPrintsSecrets(segment.split(/\s+/).filter(Boolean)));
}
