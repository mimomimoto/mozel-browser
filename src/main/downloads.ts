// DownloadManager: Electron's save dialog chooses the path (no silent writes); progress is
// mirrored to the sidebar; the only follow-up action is revealing the file in Finder.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { app, shell, type DownloadItem, type WebContents } from 'electron';
import type { DownloadInfo } from '../shared/ipc.ts';

/**
 * Tells the system that a file came from the web, the way browsers do. Electron does not: a
 * downloaded program would open like one the user wrote.
 * - macOS: the quarantine mark, so that Gatekeeper checks it (and asks) the first time it is opened.
 * - Windows: the Mark of the Web (zone 3, the internet), for SmartScreen and Office's protected view.
 * Where the file came from is not written into either: only that it was downloaded.
 */
export function markFromWeb(file: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'darwin') {
    // flags;time;agent;id. 0081: a download, not yet opened by the user.
    const mark = `0081;${Math.floor(Date.now() / 1000).toString(16)};Mozel;${randomUUID().toUpperCase()}`;
    execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', mark, file], (err) => {
      if (err) console.warn('[downloads] could not mark the file as downloaded:', err.message);
    });
  } else if (platform === 'win32') {
    void writeFile(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n').catch((err: unknown) => console.warn('[downloads] could not mark the file as downloaded:', err));
  }
}

export interface DownloadPolicy {
  /** null = the system Downloads folder. */
  dir: string | null;
  /** true: Electron's save dialog chooses the path; false: save into `dir` with a unique name. */
  ask: boolean;
}

export class DownloadManager {
  private downloads = new Map<string, { item: DownloadItem; info: DownloadInfo }>();

  private readonly notify: (info: DownloadInfo) => void;
  private readonly policy: () => DownloadPolicy;

  constructor(notify: (info: DownloadInfo) => void, policy: () => DownloadPolicy = () => ({ dir: null, ask: true })) {
    this.notify = notify;
    this.policy = policy;
  }

  handle(item: DownloadItem, _contents: WebContents): void {
    const { dir, ask } = this.policy();
    const folder = dir ?? app.getPath('downloads');
    if (ask) item.setSaveDialogOptions({ defaultPath: path.join(folder, item.getFilename()) });
    else item.setSavePath(uniquePath(folder, item.getFilename()));
    const id = randomUUID();
    const info: DownloadInfo = {
      id,
      filename: item.getFilename(),
      url: item.getURL(),
      savePath: '',
      totalBytes: item.getTotalBytes(),
      receivedBytes: 0,
      state: 'progressing',
      startedAt: Date.now(),
    };
    this.downloads.set(id, { item, info });
    this.notify({ ...info });

    item.on('updated', (_event, state) => {
      info.savePath = item.getSavePath();
      info.receivedBytes = item.getReceivedBytes();
      info.totalBytes = item.getTotalBytes();
      info.state = state === 'interrupted' ? 'interrupted' : 'progressing';
      this.notify({ ...info });
    });
    item.once('done', (_event, state) => {
      info.savePath = item.getSavePath();
      info.receivedBytes = item.getReceivedBytes();
      info.state = state;
      if (state === 'completed' && info.savePath) markFromWeb(info.savePath);
      this.notify({ ...info });
    });
  }

  show(id: string): void {
    const entry = this.downloads.get(id);
    if (entry?.info.state === 'completed' && entry.info.savePath) shell.showItemInFolder(entry.info.savePath);
  }

  cancel(id: string): void {
    const entry = this.downloads.get(id);
    if (entry && entry.info.state === 'progressing') entry.item.cancel();
  }

  list(): DownloadInfo[] {
    return [...this.downloads.values()].map((d) => ({ ...d.info }));
  }
}

/** "name.ext" → "name (2).ext" until the name is free, like Chrome. */
export function uniquePath(folder: string, filename: string): string {
  const ext = path.extname(filename);
  const base = path.basename(filename, ext) || 'download';
  let candidate = path.join(folder, `${base}${ext}`);
  for (let n = 2; existsSync(candidate) && n < 10_000; n += 1) candidate = path.join(folder, `${base} (${n})${ext}`);
  return candidate;
}
