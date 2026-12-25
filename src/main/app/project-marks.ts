// What a project wears in the sidebars: the icon the user chose in Mozel (main/project-icons.ts) over a host's own
// picture of the project (its icon, else its site's favicon read from the project's folder, else its letters), with
// the colour the user chose on top.

import path from 'node:path';
import type { EventChannel, EventPayloads } from '../../shared/ipc.ts';
import type { ProjectIconStore } from '../project-icons.ts';
import { electronCodec } from '../icon-codec.ts';
import { normalisePicture } from '../icon-image.ts';
import { type ProjectMark, type ProjectIcons, withColours, withColour, PICTURE_MAX_BYTES, projectMarkKey } from '../../shared/project-icons.ts';
import { SPACE_ICONS } from '../../shared/space-icons.ts';
import { markOfT3, t3Monogram } from '../../shared/t3-shell.ts';
import { stat, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import type { KeptList } from '../kept-list.ts';

/** What the projects' marks need from bootstrap. */
interface ProjectMarkDeps {
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly projectIconDir: string;
  readonly projectIcons: ProjectIconStore;
  readonly hosts: AgentHostRegistry;
  /** The projects that stand in Mozel: no other's picture is read. */
  readonly kept: KeptList;
}

/**
 * The marks the hosts give projects, worked out again on `refreshT3Marks`.
 */
export function createProjectMarks(deps: ProjectMarkDeps) {
  const { send, projectIconDir, projectIcons, hosts, kept } = deps;
  // A host's own picture of a project: its icon, else its site's favicon read from the
  // project's folder, worn while the link is on; an icon the user chose in Mozel stands over it.
  const t3Marks = new Map<string, ProjectMark>();
  // A colour the user chose is put on whatever the project wears: its own icon, T3's, or the cube.
  const iconsView = (): ProjectIcons => withColours({ ...Object.fromEntries(t3Marks), ...projectIcons.view() }, projectIcons.colourView());
  const markOfRoot = (root: string): ProjectMark => withColour(projectIcons.markOf(root) ?? t3Marks.get(root) ?? null, projectIcons.colourOf(root));
  const faviconMarks = new Map<string, ProjectMark>();
  const t3Favicon = async (root: string, favicon: string): Promise<ProjectMark> => {
    const file = path.resolve(root, favicon);
    // A file of the project's own folder, never an SVG (it can carry scripts and remote references).
    if (!file.startsWith(root + path.sep) || /\.svg$/i.test(file)) return null;
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || info.size > PICTURE_MAX_BYTES) return null;
    const key = `${file}|${info.mtimeMs}|${info.size}`;
    const known = faviconMarks.get(key);
    if (known !== undefined) return known;
    const made = await normalisePicture(new Uint8Array(await readFile(file)), electronCodec(projectIconDir)).catch(() => null);
    const mark: ProjectMark = made?.ok ? { image: `data:image/png;base64,${Buffer.from(made.png).toString('base64')}`, id: `t3-${createHash('sha256').update(key).digest('hex').slice(0, 16)}` } : null;
    faviconMarks.set(key, mark);
    return mark;
  };
  const iconIds = new Set<string>(SPACE_ICONS.map((one) => one.id));
  let t3MarksKey = '';
  const refreshT3Marks = async (): Promise<void> => {
    const next = new Map<string, ProjectMark>();
    // Those that stand in Mozel, archived here or not (they keep their mark in the right sidebar's Archived).
    for (const project of hosts.all().filter((host) => host.on).flatMap((host) => [...host.projectList(), ...(host.archivedProjects?.() ?? [])].filter((one) => kept.hasProject(host.id, one.root)))) {
      // The user's own icon in Mozel first (none from T3 then); else T3's icon, its favicon of the project, and with
      // neither the two letters T3's own clients draw.
      if (projectIcons.markOf(project.root) !== null) continue;
      const mark =
        (markOfT3(project, iconIds) as ProjectMark) ??
        (project.favicon ? await t3Favicon(project.root, project.favicon) : null) ??
        (projectIcons.markOf(project.root) === null ? { glyph: t3Monogram(project.title) } : null);
      // Worn from T3, not chosen in Mozel: the picker offers it as none of the user's (Reset pressed, the field empty).
      if (mark) next.set(project.root, { ...mark, from: 't3' });
    }
    const key = JSON.stringify([...next].map(([root, mark]) => [root, projectMarkKey(mark)]));
    if (key === t3MarksKey) return;
    t3MarksKey = key;
    t3Marks.clear();
    for (const [root, mark] of next) t3Marks.set(root, mark);
    send('project-icons:update', iconsView());
  };

  return { iconsView, markOfRoot, refreshT3Marks };
}
