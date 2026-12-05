// Path scoping for the editor: every path a renderer sends is resolved under the chosen
// root, and the real path (symlinks resolved) must still be under the real root.

import path from 'node:path';

export interface ScopeFs {
  realpath(target: string): Promise<string>;
}

export class ScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScopeError';
  }
}

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

function isEnoent(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'ENOENT';
}

/**
 * Resolves `relative` (as sent by the renderer, '/'-separated) under `root` and returns the
 * absolute path, or throws ScopeError. With `allowMissing`, the last segment may not exist yet
 * (saving a new file); its parent directory must exist and be inside the root.
 */
export async function resolveInsideRoot(
  root: string,
  relative: string,
  fs: ScopeFs,
  options: { allowMissing?: boolean } = {},
): Promise<string> {
  if (relative.includes('\0')) throw new ScopeError('path contains a NUL byte');
  if (!path.isAbsolute(root)) throw new ScopeError('root must be absolute');
  const segments = relative.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.some((s) => s === '..')) throw new ScopeError('path escapes the root');
  const candidate = path.resolve(root, ...segments);
  if (!isInside(path.resolve(root), candidate)) throw new ScopeError('path escapes the root');

  const realRoot = await fs.realpath(root);
  try {
    const realCandidate = await fs.realpath(candidate);
    if (!isInside(realRoot, realCandidate)) throw new ScopeError('path resolves outside the root');
    return candidate;
  } catch (err) {
    if (err instanceof ScopeError) throw err;
    if (!isEnoent(err) || !options.allowMissing) throw new ScopeError('path does not exist');
    const realParent = await fs.realpath(path.dirname(candidate)).catch(() => {
      throw new ScopeError('parent directory does not exist');
    });
    if (!isInside(realRoot, realParent)) throw new ScopeError('path resolves outside the root');
    return candidate;
  }
}
