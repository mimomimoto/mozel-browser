// The password managers a secret's card may read from (decision 0009), each through its own program on this machine,
// the user's and signed in by the user: 1Password (`op`), Bitwarden (`bw`), Proton Pass (`pass-cli`), Dashlane
// (`dcli`), KeePassXC (`keepassxc-cli`), LastPass (`lpass`) and the macOS Keychain (`security`). The card offers the
// ones whose program is found; what the user writes in it is where the value is, never the value. The value is read
// once by main, goes to the file of a typed value, and never into a command line, the conversation or a log. Each
// program's way of being asked is taken from its own documentation; only 1Password's is exercised, by a stand-in in
// the tests. Pure.

export type VaultId = 'op' | 'bw' | 'pass' | 'dl' | 'kp' | 'lpass' | 'keychain';

export interface VaultSpec {
  id: VaultId;
  name: string;
  /** The program, as found on the user's PATH. */
  program: string;
  /** Where the value is: what the field says before anything is typed, and what it is called. */
  ref: { placeholder: string; label: string; pattern: RegExp };
  /** A second field: the Keychain's account (if the service has several), KeePassXC's database file. */
  extra?: { placeholder: string; label: string; required: boolean; pattern: RegExp };
  /** A password the program is given on its input or in its environment, used once and not kept. */
  password?: { placeholder: string; label: string; required: boolean };
  /** Only where it exists (the Keychain is macOS's). */
  platforms?: readonly string[];
}

/** One line, not beginning with a dash (no program takes it for a switch), not too long. */
const PLAIN = /^(?!-)[^\n\r\0]{1,500}$/;
const URI = (scheme: string): RegExp => new RegExp(`^${scheme}:\\/\\/[^\\s/][^\\s]{0,498}$`);

export const VAULTS: readonly VaultSpec[] = [
  { id: 'op', name: '1Password', program: 'op', ref: { placeholder: 'op://vault/item/field', label: 'A 1Password secret reference', pattern: /^op:\/\/[^/\s]+\/[^/\s]+(?:\/[^/\s]+){1,2}$/ } },
  { id: 'bw', name: 'Bitwarden', program: 'bw', ref: { placeholder: 'Item name or id', label: 'A Bitwarden item, whose password is read', pattern: PLAIN }, password: { placeholder: 'Master password, if it is locked', label: 'Bitwarden’s master password, used once to unlock it', required: false } },
  { id: 'pass', name: 'Proton Pass', program: 'pass-cli', ref: { placeholder: 'pass://vault/item/field', label: 'A Proton Pass secret reference', pattern: URI('pass') } },
  { id: 'dl', name: 'Dashlane', program: 'dcli', ref: { placeholder: 'dl://item/password', label: 'A Dashlane secret reference', pattern: URI('dl') } },
  { id: 'kp', name: 'KeePassXC', program: 'keepassxc-cli', ref: { placeholder: 'Group/Entry', label: 'The entry in the database, whose password is read', pattern: PLAIN }, extra: { placeholder: 'The database file (.kdbx)', label: 'The KeePassXC database file', required: true, pattern: /^(?:~|\/)[^\n\r\0]{1,1000}\.kdbx$/i }, password: { placeholder: 'The database’s password', label: 'The database’s password, used once to open it', required: true } },
  { id: 'lpass', name: 'LastPass', program: 'lpass', ref: { placeholder: 'Item name or id', label: 'A LastPass item, whose password is read', pattern: PLAIN } },
  { id: 'keychain', name: 'Keychain', program: 'security', ref: { placeholder: 'Service', label: 'The service of a password in your login Keychain', pattern: PLAIN }, extra: { placeholder: 'Account (if there are several)', label: 'The account of that password', required: false, pattern: PLAIN }, platforms: ['darwin'] },
];

export function vaultSpec(id: VaultId): VaultSpec {
  return VAULTS.find((spec) => spec.id === id)!;
}

export interface VaultAsk {
  vault: VaultId;
  reference: string;
  extra: string | null;
  password: string | null;
}

/** What is wrong with what the card would ask, or null. */
export function vaultAskProblem(ask: VaultAsk): string | null {
  const spec = VAULTS.find((one) => one.id === ask.vault);
  if (!spec) return 'Mozel does not read that password manager';
  if (!spec.ref.pattern.test(ask.reference)) return `${spec.ref.label} reads like “${spec.ref.placeholder}”`;
  if (spec.extra) {
    if (ask.extra === null || ask.extra === '') {
      if (spec.extra.required) return `${spec.extra.label} is needed`;
    } else if (!spec.extra.pattern.test(ask.extra)) return `${spec.extra.label} reads like “${spec.extra.placeholder}”`;
  } else if (ask.extra !== null && ask.extra !== '') return 'Only the reference is needed';
  if (spec.password?.required && (ask.password === null || ask.password === '')) return `${spec.password.label.split(',')[0]} is needed`;
  if (!spec.password && ask.password !== null && ask.password !== '') return `${spec.name} is not given a password here`;
  return null;
}

/**
 * How the program is asked: its arguments (where the value is, never the value), what goes on its input, and whether a
 * session must be opened first (Bitwarden with a master password). A file named with `~` is the home folder's.
 */
export function vaultCall(ask: VaultAsk, home: string): { args: string[]; input: string | null } {
  const extra = ask.extra && ask.extra !== '' ? ask.extra : null;
  switch (ask.vault) {
    case 'op':
      return { args: ['read', '--no-newline', ask.reference], input: null };
    case 'bw':
      return { args: ['get', 'password', ask.reference, '--nointeraction'], input: null };
    case 'pass':
      return { args: ['item', 'view', ask.reference], input: null };
    case 'dl':
      return { args: ['read', ask.reference], input: null };
    case 'kp':
      return { args: ['show', '-q', '-s', '-a', 'Password', (extra ?? '').replace(/^~(?=\/)/, home), ask.reference], input: `${ask.password ?? ''}\n` };
    case 'lpass':
      return { args: ['show', '--password', ask.reference], input: null };
    case 'keychain':
      return { args: ['find-generic-password', '-s', ask.reference, ...(extra ? ['-a', extra] : []), '-w'], input: null };
  }
}

/** The value a program printed: one line's ending taken off (the value itself is kept as it is). */
export function vaultValue(stdout: string): string {
  return stdout.replace(/\r?\n$/, '');
}

/** What a program said when it could not read, in its own words where they say enough, else in Mozel's. */
export function vaultSaid(vault: VaultId, stderr: string): string {
  const text = stderr.trim();
  const last = (text.split('\n').at(-1) ?? '').replace(/^\[ERROR\]\s+\S+\s+\S+\s+/, '').trim().slice(0, 300);
  if (vault === 'bw' && /vault is locked|not logged in|session/i.test(text)) return /not logged in/i.test(text) ? 'Bitwarden is signed out: sign in with bw login in a terminal' : 'Bitwarden is locked: give its master password here (used once, not kept)';
  if (vault === 'lpass' && /decryption key|lpass login|not logged/i.test(text)) return 'LastPass is signed out: sign in with lpass login in a terminal';
  if (vault === 'kp' && /invalid credentials|wrong key|hmac|unable to open/i.test(text)) return 'KeePassXC did not open the database with that password';
  if (vault === 'kp' && /could not find entry/i.test(text)) return 'The database has no such entry';
  if (vault === 'keychain' && /could not be found/i.test(text)) return 'The Keychain has no such password';
  if (vault === 'keychain' && /user interaction is not allowed|canceled|cancelled/i.test(text)) return 'The Keychain was not opened: its question was declined';
  return last;
}
