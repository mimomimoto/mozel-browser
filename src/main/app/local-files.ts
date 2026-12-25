// A file or a folder of this Mac opened by its path (typed or pasted into the address field, Paste and Go): in a tab when
// Mozel shows its kind itself, else in the app the system has for it, or in Finder. Also the folders of the projects
// Mozel shows, whose pages run as the project's own, and the file behind a tab's address.

import os from 'node:os';
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { fromHome, RUNS_SCRIPTS, SHOWN_IN_MOZEL } from '../../shared/local-pages.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import { placeIn, type PageRoots } from '../pages.ts';
import type { AppState } from '../state.ts';
import { typedPlace } from '../typed-file.ts';

/** What opening files needs from bootstrap. */
interface LocalFileDeps {
  readonly userData: string;
  readonly state: AppState;
  readonly hosts: AgentHostRegistry;
  readonly pageRoots: PageRoots;
}

/** How a path is opened: an address for a tab, or the path itself for the system's app or Finder. */
export type FileOpening = { address: string } | { elsewhere: string };

/** How long Return waits for a disk to answer (a network volume that wakes up). */
const OPEN_MS = 15_000;

/**
 * What typed text opens on this Mac; and `state` is told which file a tab's address shows.
 */
export function createLocalFiles(deps: LocalFileDeps) {
  const { userData, state, hosts, pageRoots } = deps;
  const home = os.homedir();

  // (A page an agent showed through its host is a file of the profile, under a name nobody gave it: it stays unnamed.)
  state.fileOfPage = (url) => {
    const file = pageRoots.fileOf(url);
    return file === null || file.startsWith(userData + path.sep) ? null : file;
  };

  /** The folders of the projects Mozel shows (a space's project folder, a host's project): the user's own. */
  const knownProjectFolders = (): string[] => [
    ...new Set([
      ...state.listSpaces().filter((space) => !space.private).flatMap((space) => space.groups.map((group) => group.root)),
      ...hosts.all().flatMap((host) => host.projectList().filter((project) => !project.archived).map((project) => project.root)),
    ].filter((root): root is string => typeof root === 'string' && path.isAbsolute(root) && root !== path.parse(root).root)),
  ];

  /**
   * How the file or folder that `typed` names is opened; null when it names none and is words. Refused in words for the
   * user when nothing stands there or Mozel may not read it. A page (HTML, SVG) runs as a project's own only inside a
   * project's folder; from any other it runs alone. In a private space nothing of the folder is written to disk.
   */
  const fileOpening = async (typed: string): Promise<FileOpening | null> => {
    const kept = !state.getActiveSpace().private;
    const place = await typedPlace(typed, home, OPEN_MS);
    if (place === null) return null;
    const named = path.basename(place.path) || place.path;
    const folder = fromHome(path.dirname(place.path), home);
    if (place.found === 'none') throw new Error(`There is no ${named} in ${folder}`);
    if (place.found === 'closed') throw new Error(`Mozel is not allowed to read ${named} in ${folder}`);
    if (place.found === 'late') throw new Error(`The disk with ${named} does not answer`);
    if (place.found === 'folder') return { elsewhere: place.path };
    // Read through every link, and judged by where it leads.
    const real = await realpath(place.path);
    if (!SHOWN_IN_MOZEL.test(real)) return { elsewhere: place.path };
    const inProject = await placeIn(real, knownProjectFolders());
    if (inProject) return { address: pageRoots.address(inProject.root, inProject.relative, true, kept) };
    return { address: pageRoots.address(path.dirname(real), path.basename(real), RUNS_SCRIPTS.test(real) ? 'alone' : false, kept) };
  };

  return { fileOpening, knownProjectFolders };
}
