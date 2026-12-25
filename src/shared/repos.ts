// Projects from elsewhere: a repository cloned from a URL, a folder turned into a repository, and a
// repository published to the user's host with the user's own `gh`. Pure: main runs git and gh
// (main/git.ts, main/app.ts), the new task's card asks (components/tasks.ts).

/** A new project's name, valid as a folder name: letters, digits, spaces, dots, dashes and underscores, not starting with a dot or dash, at most 100 characters. A string says why not. */
export function projectName(input: string): string | { name: string } {
  const name = input.trim();
  if (name === '') return 'A project needs a name';
  if (name.length > 100) return 'A name of 100 characters at most';
  if (/^[.-]/.test(name)) return 'A name does not begin with a dot or a dash';
  if (!/^[\p{L}\p{N} ._-]+$/u.test(name)) return 'Letters, digits, spaces, dots, dashes and underscores only';
  return { name };
}

/** A project name for a quick chat from its title: its first words as lower-case letters and digits joined by dashes. '' when nothing of the title can be a name. */
export function projectNameFrom(title: string): string {
  const words = title.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [];
  let name = '';
  for (const word of words) {
    const next = name === '' ? word : `${name}-${word}`;
    if (next.length > 40) break;
    name = next;
  }
  return name === '' && words[0] ? words[0].slice(0, 40) : name;
}

/**
 * What may be cloned, normalised for git: a URL over https, ssh or git's own protocol,
 * `user@host:path`, or `owner/repo` (GitHub), with the target folder named after it. Never a local
 * path, `file:` or `ext::` (a remote that runs a program). A string says why not.
 */
export function cloneSource(input: string): { url: string; name: string } | string {
  const given = input.trim();
  if (given === '') return 'An address of a repository: https://…, git@host:owner/repo, or owner/repo';
  if (/\s/.test(given)) return 'An address has no spaces';
  let url: string;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(given) && !given.startsWith('.')) url = `https://github.com/${given.replace(/\.git$/, '')}.git`;
  else if (/^(https|ssh|git):\/\/[^/\s]+\/\S+$/i.test(given)) url = given;
  else if (/^[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+:[^/\s]\S*$/.test(given)) url = given;
  else return 'Only an address over https, ssh or git (or owner/repo on GitHub) is cloned';
  if (/^-/.test(url) || url.includes('::')) return 'That address cannot be cloned';
  const last = url.replace(/[?#].*$/, '').replace(/\/+$/, '').split(/[/:]/).pop() ?? '';
  const name = last.replace(/\.git$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '');
  if (name === '' || name === '.' || name === '..') return 'That address names no repository';
  return { url, name: name.slice(0, 100) };
}

/** Characters a host accepts in a repository name. */
export const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** A repository name for the host: the folder's name, reduced to the characters a host accepts. */
export function repoName(folder: string): string {
  const base = folder.replace(/\/+$/, '').split('/').pop() ?? '';
  return base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|-+$/g, '').slice(0, 100) || 'project';
}

/** A remote's host, from an address of either kind (https://host/…, git@host:…, ssh://git@host:port/…). */
export function remoteHost(url: string): string {
  const scp = /^[\w.+-]+@([^:/]+):/.exec(url)?.[1];
  if (scp) return scp.toLowerCase();
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}
