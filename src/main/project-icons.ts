// Each project's icon, by its folder: a ready-made icon, a glyph of the user's own, or a picture
// the user gave. Kept in a folder of Mozel's own in the profile (`project-icons/`): a list (`icons.json`) and the
// pictures, each a PNG named by an id of its own (`<uuid>.png`), never by the file it came from, whose path is not
// kept. A picture is read here from a file the user chose in Mozel's own dialog or dropped on the picker (never from
// bytes or a path the page made up: main/app.ts), and made into a 128-pixel square (main/icon-image.ts).
//
// A picture that is replaced or taken off is removed at once; what no project's folder of tabs names any more (a
// project removed, or one whose folders all went) is tidied away when Mozel starts, so that taking a project out and
// putting it back in the same run keeps its icon, and nothing is kept for ever.
//
// Nothing of Electron: the decoding is given (`normalise`), so that the tests run it with a stand-in.

import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PICTURE_MAX_BYTES, type PictureOutcome, type ProjectIcons, type ProjectMark } from '../shared/project-icons.ts';
import { ownGlyph, spaceIconId, type SpaceIconId } from '../shared/space-icons.ts';
import { markColour, type MarkColour } from '../shared/mark-colour.ts';
import { refusalWords, type Normalised, type Refusal } from './icon-image.ts';
import { protectFolder, readJsonFile, writeJsonFileAtomic } from './store.ts';

/** What is kept of a project: its ready-made icon, its own glyph, or its picture's id. */
export type KeptMark = { icon: SpaceIconId } | { glyph: string } | { image: string };

export interface ProjectIconsDeps {
  /** Mozel's own folder for them (the profile's `project-icons`). */
  dir: string;
  /** A file's bytes made into the picture that is kept (main/icon-image.ts with Electron's codec). */
  normalise: (bytes: Uint8Array) => Promise<Normalised>;
  /** What some project wears changed: main tells the windows. */
  changed: () => void;
}

const VERSION = 1;
const LIST = 'icons.json';
const PICTURE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The files of Mozel's that may be in the folder: a picture, a picture being written, what the reader is given. */
const OURS = /^(?:[0-9a-f-]{36}\.png(?:\.tmp)?|(?:incoming|decoy)-[0-9a-f-]{36}\.[a-z]{3,4})$/;

/** A folder of a project as kept: absolute (as the state file keeps a project's root) and not absurdly long. */
const isRoot = (value: unknown): value is string => typeof value === 'string' && value.startsWith('/') && value.length <= 4096;

export class ProjectIconStore {
  private readonly deps: ProjectIconsDeps;
  private readonly kept = new Map<string, KeptMark>();
  /** The colour each project's mark is drawn in, kept with its icon; one without an icon of its own too. */
  private readonly colours = new Map<string, MarkColour>();
  /** Each picture's data: address, by its id (read once, at load or when it is made). */
  private readonly pictures = new Map<string, string>();
  /** Each folder's last change: what an upload finds when it is done tells it whether a newer change came meanwhile. */
  private readonly turns = new Map<string, number>();
  private turn = 0;

  constructor(deps: ProjectIconsDeps) {
    this.deps = deps;
  }

  private get list(): string {
    return path.join(this.deps.dir, LIST);
  }

  private pictureFile(id: string): string {
    return path.join(this.deps.dir, `${id}.png`);
  }

  /** Reads the list and its pictures; an entry whose picture cannot be read is dropped. */
  async load(): Promise<void> {
    const raw = await readJsonFile(this.list);
    const projects = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)['projects'] : null;
    if (!Array.isArray(projects)) return;
    let dropped = false;
    for (const entry of projects.slice(0, 2000)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const record = entry as Record<string, unknown>;
      if (!isRoot(record['root'])) continue;
      const colour = markColour(record['colour']);
      if (colour) this.colours.set(record['root'], colour);
      const icon = spaceIconId(record['icon']);
      const glyph = ownGlyph(record['glyph']);
      const image = typeof record['image'] === 'string' && PICTURE_ID.test(record['image']) ? record['image'] : null;
      if (image) {
        const bytes = await readFile(this.pictureFile(image)).catch(() => null);
        if (!bytes || bytes.length === 0) {
          dropped = true;
          continue;
        }
        this.pictures.set(image, dataUrl(bytes));
        this.kept.set(record['root'], { image });
      } else if (icon) this.kept.set(record['root'], { icon });
      else if (glyph) this.kept.set(record['root'], { glyph });
    }
    if (dropped) await this.save();
  }

  /** What a project wears (null: the cube). */
  markOf(root: string): ProjectMark {
    const kept = this.kept.get(root);
    if (!kept) return null;
    if ('image' in kept) {
      const image = this.pictures.get(kept.image);
      return image ? { image, id: kept.image } : null;
    }
    return { ...kept };
  }

  /** Every project's icon, by its folder (those that wear the cube are not in it). */
  view(): ProjectIcons {
    const out: ProjectIcons = {};
    for (const root of this.kept.keys()) {
      const mark = this.markOf(root);
      if (mark) out[root] = mark;
    }
    return out;
  }

  /** The colour a project's mark is drawn in, or null (the row's ink). */
  colourOf(root: string): MarkColour | null {
    return this.colours.get(root) ?? null;
  }

  /** Every project's colour, by its folder. */
  colourView(): Record<string, MarkColour> {
    return Object.fromEntries(this.colours);
  }

  /** A colour for a project's mark (one of the team hues or one's own), or none. */
  async setColour(root: string, colour: MarkColour | null): Promise<void> {
    const next = markColour(colour);
    if ((this.colours.get(root) ?? null) === next) return;
    if (next) this.colours.set(root, next);
    else this.colours.delete(root);
    await this.save();
    this.deps.changed();
  }

  /** What is kept, for a test: the list as it is on disk, by folder. */
  keptMarks(): Record<string, KeptMark> {
    return Object.fromEntries([...this.kept].map(([root, mark]) => [root, { ...mark }]));
  }

  /** A ready-made icon or a glyph of one's own, or neither (back to the cube). A picture it wore is removed. */
  async set(root: string, mark: { icon: SpaceIconId } | { glyph: string } | null): Promise<void> {
    this.turns.set(root, (this.turn += 1));
    const before = this.kept.get(root);
    const glyph = mark && 'glyph' in mark ? ownGlyph(mark.glyph) : null;
    const next: KeptMark | null = mark && 'icon' in mark ? { icon: mark.icon } : glyph ? { glyph } : null;
    if (JSON.stringify(before ?? null) === JSON.stringify(next)) return;
    if (next) this.kept.set(root, next);
    else this.kept.delete(root);
    if (before && 'image' in before) await this.forgetPicture(before.image);
    await this.save();
    this.deps.changed();
  }

  /**
   * A picture from a file the user chose: read here (at most PICTURE_MAX_BYTES), made into the square that is kept,
   * written under an id of its own; the picture the project wore before is removed. A change made while it was being
   * read (another picture, an icon) wins: this one is then not kept.
   */
  async give(root: string, file: string): Promise<PictureOutcome> {
    const mine = (this.turn += 1);
    this.turns.set(root, mine);
    const read = await readPicture(file);
    if ('why' in read) return refused(read.why);
    const made = await this.deps.normalise(read.bytes);
    if (!made.ok) return refused(made.why);
    if (this.turns.get(root) !== mine) return { outcome: 'canceled', says: '', svg: false };
    const id = randomUUID();
    await mkdir(this.deps.dir, { recursive: true, mode: 0o700 });
    await protectFolder(this.deps.dir);
    const target = this.pictureFile(id);
    await writeFile(`${target}.tmp`, made.png, { mode: 0o600 });
    await rename(`${target}.tmp`, target);
    if (this.turns.get(root) !== mine) {
      await rm(target, { force: true });
      return { outcome: 'canceled', says: '', svg: false };
    }
    const before = this.kept.get(root);
    this.pictures.set(id, dataUrl(made.png));
    this.kept.set(root, { image: id });
    if (before && 'image' in before) await this.forgetPicture(before.image);
    await this.save();
    this.deps.changed();
    return { outcome: 'set', says: '', svg: false };
  }

  /**
   * At start: what no project's folder of tabs names (`roots`, every space's) is forgotten, with its picture; and any
   * file of Mozel's in the folder that the list does not name (a picture left by a crash, a file being written).
   */
  async tidy(roots: ReadonlySet<string>): Promise<void> {
    let changed = false;
    for (const [root, mark] of [...this.kept]) {
      if (roots.has(root)) continue;
      this.kept.delete(root);
      if ('image' in mark) this.pictures.delete(mark.image);
      changed = true;
    }
    for (const root of [...this.colours.keys()]) {
      if (roots.has(root)) continue;
      this.colours.delete(root);
      changed = true;
    }
    const named = new Set([...this.kept.values()].flatMap((mark) => ('image' in mark ? [`${mark.image}.png`] : [])));
    const files = await readdir(this.deps.dir).catch(() => [] as string[]);
    for (const name of files) if (OURS.test(name) && !named.has(name)) await rm(path.join(this.deps.dir, name), { force: true });
    if (changed) {
      await this.save();
      this.deps.changed();
    }
  }

  private async forgetPicture(id: string): Promise<void> {
    this.pictures.delete(id);
    // Another folder wearing the same picture keeps it (never made so, but a hand-edited list may).
    if ([...this.kept.values()].some((mark) => 'image' in mark && mark.image === id)) return;
    await rm(this.pictureFile(id), { force: true });
  }

  private async save(): Promise<void> {
    await mkdir(this.deps.dir, { recursive: true, mode: 0o700 });
    await protectFolder(this.deps.dir);
    const roots = [...new Set([...this.kept.keys(), ...this.colours.keys()])];
    await writeJsonFileAtomic(this.list, { version: VERSION, projects: roots.map((root) => ({ root, ...(this.kept.get(root) ?? {}), ...(this.colours.has(root) ? { colour: this.colours.get(root) } : {}) })) });
  }
}

const dataUrl = (png: Uint8Array): string => `data:image/png;base64,${Buffer.from(png).toString('base64')}`;

function refused(why: Refusal | 'folder' | 'gone'): PictureOutcome {
  return { outcome: 'refused', says: refusalWords(why), svg: why === 'svg' };
}

/**
 * A file's bytes, at most PICTURE_MAX_BYTES of them. Opened without waiting (a named pipe would otherwise hold the
 * read until something wrote to it), then asked what it is: only a plain file is read.
 */
async function readPicture(file: string): Promise<{ bytes: Uint8Array } | { why: Refusal | 'folder' | 'gone' }> {
  if (!path.isAbsolute(file)) return { why: 'gone' };
  const handle = await open(file, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0)).catch(() => null);
  if (!handle) return { why: 'gone' };
  try {
    const info = await handle.stat();
    if (info.isDirectory()) return { why: 'folder' };
    if (!info.isFile()) return { why: 'unknown' };
    if (info.size === 0) return { why: 'empty' };
    if (info.size > PICTURE_MAX_BYTES) return { why: 'big' };
    // One byte more than may be read: a file that grew since it was asked about is refused too.
    const buffer = Buffer.alloc(PICTURE_MAX_BYTES + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
      if (length === buffer.length) return { why: 'big' };
    }
    return length === 0 ? { why: 'empty' } : { bytes: buffer.subarray(0, length) };
  } catch {
    return { why: 'gone' };
  } finally {
    await handle.close().catch(() => undefined);
  }
}
