// A project from elsewhere, or a folder made one (as in T3 Code, VS Code, GitHub Desktop, Conductor): a repository
// cloned from an address, a folder made a repository, and a repository published to the user's host with the user's own
// `gh`. Pure: main runs git and gh (main/git.ts, main/app.ts), the new task's card asks (components/tasks.ts).

/**
 * A new project's name as a folder can carry it: one word of letters, digits,
 * spaces, dots, dashes and underscores, not beginning with a dot or a dash, at most 100 characters. A string says why not.
 */
export function projectName(input: string): string | { name: string } {
  const name = input.trim();
  if (name === '') return 'A project needs a name';
  if (name.length > 100) return 'A name of 100 characters at most';
  if (/^[.-]/.test(name)) return 'A name does not begin with a dot or a dash';
  if (!/^[\p{L}\p{N} ._-]+$/u.test(name)) return 'Letters, digits, spaces, dots, dashes and underscores only';
  return { name };
}

/**
 * A name for the project a quick chat becomes, from its title: its first words as letters and digits, joined by dashes,
 * in lower case (a folder's name a person would type). '' when nothing of the title can be a name.
 */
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
 * What may be cloned, as git is to be given it: an address over https, ssh or git's own protocol, `user@host:path`, or
 * `owner/repo` (on GitHub); with the folder it lands in, named after it. Never a local path, `file:` or `ext::` (a
 * remote that is a program). A string says why not.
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

/** What a host takes for a repository's name. */
export const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** A name for a repository on the host: the folder's, in the letters a host takes. */
export function repoName(folder: string): string {
  const base = folder.replace(/\/+$/, '').split('/').pop() ?? '';
  return base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|-+$/g, '').slice(0, 100) || 'project';
}
