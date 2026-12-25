// Downloads: the save dialog or the user's folder setting chooses the path; progress is mirrored to the sidebar; the
// only follow-up action is revealing the file in Finder.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { app, shell, type DownloadItem } from 'electron';
import type { DownloadInfo } from '../shared/ipc.ts';

/**
 * Marks a file as downloaded, as browsers do; Electron does not, so a downloaded program would open like a local one.
 * - macOS: the quarantine attribute, so Gatekeeper checks it (and asks) on first open.
 * - Windows: the Mark of the Web (zone 3, internet), for SmartScreen and Office's protected view.
 * The source address is not written, only that it was downloaded.
 */
export function markFromWeb(file: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'darwin') {
    // flags;time;agent;id. 0081: downloaded, not yet opened by the user.
    const mark = `0081;${Math.floor(Date.now() / 1000).toString(16)};Mozel;${randomUUID().toUpperCase()}`;
    execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', mark, file], (err) => {
      if (err) console.warn('[downloads] could not mark the file as downloaded:', err.message);
    });
  } else if (platform === 'win32') {
    void writeFile(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n').catch((err: unknown) => console.warn('[downloads] could not mark the file as downloaded:', err));
  }
}

interface DownloadPolicy {
  /** null = the system Downloads folder. */
  dir: string | null;
  /** true: the save dialog chooses the path; false: save into `dir` with a unique name. */
  ask: boolean;
}

/** What an extension that began a download asked of its place (main/extension-downloads.ts). */
export interface DownloadWish {
  /** Below the folder downloads go to, folders included ("logs/today.txt"); null: as the server names it. */
  filename: string | null;
  saveAs: boolean;
  /** A file of that name is written over instead of getting a neighbour. */
  overwrite: boolean;
}

/** The folder the user chose, made again when it was deleted; null when it cannot be there (its disk is put away). */
function folderThere(dir: string | null): string | null {
  if (dir === null) return null;
  try {
    mkdirSync(dir, { recursive: true });
    return dir;
  } catch {
    return null;
  }
}

export class DownloadManager {
  private downloads = new Map<string, { item: DownloadItem; info: DownloadInfo }>();

  private readonly notify: (info: DownloadInfo) => void;
  private readonly policy: () => DownloadPolicy;
  /** Asked before a download gets its place: what an extension that began it wished. Never of a private space's. */
  wishFor: (item: DownloadItem) => DownloadWish | null = () => null;
  /** Told of each step of a download with the item itself, for the extensions' own list. */
  onStep: (info: DownloadInfo, item: DownloadItem, done: boolean) => void = () => undefined;

  constructor(notify: (info: DownloadInfo) => void, policy: () => DownloadPolicy = () => ({ dir: null, ask: true })) {
    this.notify = notify;
    this.policy = policy;
  }

  /** The folder downloads go to: the user's choice, else the system's. */
  folder(): string {
    return folderThere(this.policy().dir) ?? app.getPath('downloads');
  }

  /**
   * `privateIn`: the private space it was asked for in, or null. `seen`: extensions may see it (the web session's own;
   * not a private space's, nor one in a tab lent to an agent).
   */
  handle(item: DownloadItem, privateIn: string | null = null, seen = privateIn === null): void {
    const wish = seen ? this.wishFor(item) : null;
    const place = path.join(this.folder(), wish?.filename ?? item.getFilename());
    if (wish?.filename) mkdirSync(path.dirname(place), { recursive: true });
    // Where the user wants to be asked, an extension's download asks too.
    if (this.policy().ask || wish?.saveAs) item.setSaveDialogOptions({ defaultPath: place });
    else item.setSavePath(wish?.overwrite ? place : uniquePath(path.dirname(place), path.basename(place)));
    const id = randomUUID();
    /** Where it goes, once that is known, and the name it has there: another than it came with, where that was taken or the user chose one. */
    const placed = (): void => {
      info.savePath = item.getSavePath();
      if (info.savePath) info.filename = path.basename(info.savePath);
    };
    const info: DownloadInfo = {
      id,
      filename: item.getFilename(),
      url: item.getURL(),
      savePath: '',
      totalBytes: item.getTotalBytes(),
      receivedBytes: 0,
      state: 'progressing',
      startedAt: Date.now(),
      privateIn,
    };
    const tell = (done = false): void => {
      this.notify({ ...info });
      if (seen) this.onStep({ ...info }, item, done);
    };
    placed();
    this.downloads.set(id, { item, info });
    tell();

    item.on('updated', (_event, state) => {
      placed();
      info.receivedBytes = item.getReceivedBytes();
      info.totalBytes = item.getTotalBytes();
      info.state = state === 'interrupted' ? 'interrupted' : 'progressing';
      tell();
    });
    item.once('done', (_event, state) => {
      placed();
      info.receivedBytes = item.getReceivedBytes();
      info.state = state;
      if (state === 'completed' && info.savePath) markFromWeb(info.savePath);
      tell(true);
    });
  }

  /** Every download of this run, for a window that opened after they began. */
  list(): DownloadInfo[] {
    return [...this.downloads.values()].map(({ info }) => ({ ...info }));
  }

  show(id: string): void {
    const entry = this.downloads.get(id);
    if (entry?.info.state === 'completed' && entry.info.savePath) shell.showItemInFolder(entry.info.savePath);
  }

  cancel(id: string): void {
    const entry = this.downloads.get(id);
    if (entry && entry.info.state === 'progressing') entry.item.cancel();
  }

  /** How many are on their way: what a quit would lose, or a private space that goes. */
  running(privateIn?: string): number {
    return [...this.downloads.values()].filter(({ info }) => info.state === 'progressing' && (privateIn === undefined || info.privateIn === privateIn)).length;
  }

  /** A private space goes: its downloads that are still on their way stop, and none of them is remembered. */
  leaveSpace(spaceId: string): void {
    for (const [id, { item, info }] of [...this.downloads]) {
      if (info.privateIn !== spaceId) continue;
      if (info.state === 'progressing') item.cancel();
      this.downloads.delete(id);
    }
  }
}

/** "name.ext" → "name (2).ext" until the name is free, like Chrome. */
function uniquePath(folder: string, filename: string): string {
  const ext = path.extname(filename);
  const base = path.basename(filename, ext) || 'download';
  let candidate = path.join(folder, `${base}${ext}`);
  for (let n = 2; existsSync(candidate) && n < 10_000; n += 1) candidate = path.join(folder, `${base} (${n})${ext}`);
  return candidate;
}
