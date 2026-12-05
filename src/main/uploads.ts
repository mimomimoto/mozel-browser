// The files an agent may give a lent tab's page (browser_upload, main/agent-browser.ts). A file given to a page leaves
// the machine, so only the conversation's own: files of its folder, or of what the user attached to it (the engine's
// files folder). Followed through links, and held to those folders after that. Nothing hidden (no part of the path
// below the folder begins with a dot: no `.git`, no `.env`), nothing named like a key or a secret, regular files
// only, at most five at once and 25 MB each. Even then the user is asked first, in the conversation (main/app.ts).

import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export const UPLOAD_FILES_MAX = 5;
export const UPLOAD_BYTES_MAX = 25 * 1024 * 1024;
/** Names of keys and secrets: never given to a page, wherever they lie. */
const SECRET_LIKE = /(^|[\\/])(\.?env(\.[^\\/]*)?|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|[^\\/]*\.(pem|key|p8|p12|pfx|kdbx|keychain|asc|gpg)|credentials(\.[a-z]+)?|secrets?(\.[a-z]+)?)$/i;

export interface Uploadable {
  path: string;
  bytes: number;
}

/**
 * The files of `asked` (one a line; relative to `base`) that may be given to a page, followed through links; an error
 * that names the first that may not. `roots`: the folders they must lie in.
 */
export async function uploadable(asked: string, roots: readonly string[], base: string): Promise<Uploadable[]> {
  const names = asked
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (names.length === 0) throw new Error('Name a file to give the page (one a line).');
  if (names.length > UPLOAD_FILES_MAX) throw new Error(`At most ${UPLOAD_FILES_MAX} files at once.`);
  const folders = (await Promise.all(roots.map((root) => realpath(root).catch(() => null)))).filter((root): root is string => root !== null);
  const files: Uploadable[] = [];
  for (const name of names) {
    const real = await realpath(path.resolve(base, name)).catch(() => null);
    if (real === null) throw new Error(`There is no file ${name}.`);
    const folder = folders.find((root) => real === root || real.startsWith(`${root}${path.sep}`));
    if (!folder) throw new Error(`${name} is not in this conversation’s folder: only its own files, and what the user attached to it, can be given to a page.`);
    if (path.relative(folder, real).split(path.sep).some((part) => part.startsWith('.'))) throw new Error(`${name} is hidden, or in a hidden folder: it is not given to a page.`);
    if (SECRET_LIKE.test(real)) throw new Error(`${name} is named like a key or a secret: it is not given to a page.`);
    const info = await stat(real);
    if (!info.isFile()) throw new Error(`${name} is not a file.`);
    if (info.size > UPLOAD_BYTES_MAX) throw new Error(`${name} is larger than 25 MB.`);
    if (!files.some((file) => file.path === real)) files.push({ path: real, bytes: info.size });
  }
  return files;
}
