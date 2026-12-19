// Each project's icon, by its folder: a built-in icon, a custom glyph, or an image the user gave. Stored in the
// profile's `project-icons/` folder: a list (`icons.json`) and the images, each a PNG named by a fresh id
// (`<uuid>.png`), never by its source file, whose path is not kept. An image is read here from a file the user chose in
// Mozel's own dialog or dropped on the picker, never from bytes or a path the page supplied (app.ts), and made into a
// 128-pixel square (icon-image.ts).
//
// A replaced or removed image is deleted at once. Entries no project's tab folder names any more (a project removed, or
// all its folders gone) are cleaned up at startup, so removing and re-adding a project in the same run keeps its icon.
//
// No Electron: decoding is passed in (`normalise`) so tests can use a fake.

import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PICTURE_MAX_BYTES, type PictureOutcome, type ProjectIcons, type ProjectMark } from '../shared/project-icons.ts';
import { ownGlyph, spaceIconId, type SpaceIconId } from '../shared/space-icons.ts';
import { markColour, type MarkColour } from '../shared/mark-colour.ts';
import { refusalWords, type Normalised, type Refusal } from './icon-image.ts';
import { protectFolder, readJsonFile, writeJsonFileAtomic } from './store.ts';

/** What is stored for a project: a built-in icon, a custom glyph, or an image id. */
type KeptMark = { icon: SpaceIconId } | { glyph: string } | { image: string };

interface ProjectIconsDeps {
  /** The profile's `project-icons` folder. */
  dir: string;
  /** Turns a file's bytes into the stored image (icon-image.ts with Electron's codec). */
  normalise: (bytes: Uint8Array) => Promise<Normalised>;
  /** A project's icon changed: main notifies the windows. */
  changed: () => void;
}

const VERSION = 1;
const LIST = 'icons.json';
const PICTURE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Files of Mozel's that may be in the folder: an image, an image being written, the reader's temporary copy. */
const OURS = /^(?:[0-9a-f-]{36}\.png(?:\.tmp)?|(?:incoming|decoy)-[0-9a-f-]{36}\.[a-z]{3,4})$/;

/** A stored project folder: absolute (as the state file stores a project's root) and of sane length. */
const isRoot = (value: unknown): value is string => typeof value === 'string' && value.startsWith('/') && value.length <= 4096;

export class ProjectIconStore {
  private readonly deps: ProjectIconsDeps;
  private readonly kept = new Map<string, KeptMark>();
  /** The colour each project's mark is drawn in, stored with its icon; also for a project without a custom icon. */
  private readonly colours = new Map<string, MarkColour>();
  /** Each image's data: address, by id (read once, at load or when created). */
  private readonly pictures = new Map<string, string>();
  /** Each folder's last change number: a finished upload checks it to see whether a newer change came meanwhile. */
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

  /** Reads the list and its images; an entry whose image cannot be read is dropped. */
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

  /** A project's mark (null: the default cube). */
  markOf(root: string): ProjectMark {
    const kept = this.kept.get(root);
    if (!kept) return null;
    if ('image' in kept) {
      const image = this.pictures.get(kept.image);
      return image ? { image, id: kept.image } : null;
    }
    return { ...kept };
  }

  /** Every project's icon, by folder (projects with the default cube are left out). */
  view(): ProjectIcons {
    const out: ProjectIcons = {};
    for (const root of this.kept.keys()) {
      const mark = this.markOf(root);
      if (mark) out[root] = mark;
    }
    return out;
  }

  /** The colour a project's mark is drawn in, or null (the row's text colour). */
  colourOf(root: string): MarkColour | null {
    return this.colours.get(root) ?? null;
  }

  /** Every project's colour, by folder. */
  colourView(): Record<string, MarkColour> {
    return Object.fromEntries(this.colours);
  }

  /** Sets a colour for a project's mark (a team hue or a custom one), or clears it. */
  async setColour(root: string, colour: MarkColour | null): Promise<void> {
    const next = markColour(colour);
    if ((this.colours.get(root) ?? null) === next) return;
    if (next) this.colours.set(root, next);
    else this.colours.delete(root);
    await this.save();
    this.deps.changed();
  }

  /** The stored list as on disk, by folder, for tests. */
  keptMarks(): Record<string, KeptMark> {
    return Object.fromEntries([...this.kept].map(([root, mark]) => [root, { ...mark }]));
  }

  /** Sets a built-in icon or a custom glyph, or clears both (back to the cube). A previous image is deleted. */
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
   * Sets an image from a file the user chose: read here (at most PICTURE_MAX_BYTES), made into the stored square and
   * written under a fresh id; the project's previous image is deleted. A change made while it was being read (another
   * image, an icon) wins, and this one is discarded.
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
   * At startup: forgets entries (and their images) that no project's tab folder names (`roots`, from every space), and
   * deletes Mozel's files in the folder that the list does not name (an image left by a crash, a partial write).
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
    // Another folder using the same image keeps it (the app never does this, but a hand-edited list may).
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
 * A file's bytes, at most PICTURE_MAX_BYTES. Opened non-blocking (a named pipe would otherwise block the read until
 * something wrote to it), then checked: only a regular file is read.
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
    // Read one byte more than allowed, so a file that grew since it was checked is refused too.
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
