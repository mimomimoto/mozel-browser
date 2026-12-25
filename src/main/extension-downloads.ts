// chrome.downloads for extensions: neither Electron nor electron-chrome-extensions has it. An extension's download is a
// download like any other: it goes through Mozel's own list, where the user's folder and the question where to save
// hold (main/downloads.ts). An extension with the permission sees the downloads of this run (never a private space's),
// can hold, resume and stop them and show them in the Finder. What it cannot do here, and is told: post a form to
// fetch a file, open a file, and remove one another began. docs/SECURITY.md "Extensions".

import { existsSync } from 'node:fs';
import { app, shell, type DownloadItem, type Session } from 'electron';
import type { DownloadInfo } from '../shared/ipc.ts';
import { downloadAsk, downloadDelta, searchDownloads, type ChromeDownload, type DownloadAsk } from '../shared/extension-downloads.ts';
import type { DownloadManager, DownloadWish } from './downloads.ts';

interface ExtensionDownloadsDeps {
  session: Session;
  downloads: DownloadManager;
  /** The folder downloads go to. */
  folder: () => string;
  /** The name an extension calls itself. */
  nameOf: (extensionId: string) => string;
  /** Tells the extensions that listen (chrome.downloads.onCreated and the rest). */
  tell: (event: string, ...args: unknown[]) => void;
}

interface Kept {
  item: DownloadItem;
  said: ChromeDownload;
  done: boolean;
}

interface Asked extends DownloadAsk {
  by: string;
  begun: (id: number) => void;
  failed: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/** A download that has not begun by then has failed: Electron says nothing of a request that never got an answer. */
const BEGIN_MS = 60_000;

export class ExtensionDownloads {
  private readonly deps: ExtensionDownloadsDeps;
  /** By the id Mozel's own list has for it. */
  private readonly kept = new Map<string, Kept>();
  private readonly numbers = new Map<string, number>();
  private readonly asked: Asked[] = [];
  private readonly begun = new WeakMap<DownloadItem, Asked>();

  constructor(deps: ExtensionDownloadsDeps) {
    this.deps = deps;
    deps.downloads.wishFor = (item) => this.wish(item);
    deps.downloads.onStep = (info, item, done) => this.step(info, item, done);
  }

  /** What an extension asks (`name` after "downloads."). Throws a sentence it gets as `lastError`. */
  async answer(extensionId: string, name: string, args: readonly unknown[]): Promise<unknown> {
    const [first, second] = args;
    switch (name) {
      case 'download':
        return this.download(extensionId, first);
      case 'search':
        return searchDownloads(this.all(), first);
      case 'pause':
      case 'resume':
      case 'cancel':
        return this.move(name, first);
      case 'show': {
        const one = this.named(first);
        if (one.said.state !== 'complete' || !existsSync(one.said.filename)) throw new Error('Download must be complete');
        return shell.showItemInFolder(one.said.filename);
      }
      case 'showDefaultFolder':
        await shell.openPath(this.deps.folder());
        return undefined;
      case 'erase': {
        const gone = searchDownloads(this.all(), first).filter((one) => one.state !== 'in_progress');
        for (const { id } of gone) {
          for (const [key, one] of this.kept) if (one.said.id === id) this.kept.delete(key);
          this.deps.tell('downloads.onErased', id);
        }
        return gone.map((one) => one.id);
      }
      case 'removeFile': {
        const one = this.named(first);
        if (one.said.state !== 'complete') throw new Error('Download must be complete');
        if (one.said.byExtensionId !== extensionId) throw new Error('Mozel lets an extension remove only what it downloaded itself');
        if (!existsSync(one.said.filename)) throw new Error('Download file already deleted');
        // To the Trash, where the user finds it again.
        await shell.trashItem(one.said.filename);
        this.say(one, { ...one.said, exists: false });
        return undefined;
      }
      case 'getFileIcon': {
        const one = this.named(first);
        const size = (typeof second === 'object' && second !== null ? (second as { size?: unknown }).size : undefined) === 16 ? 'small' : 'normal';
        return (await app.getFileIcon(one.said.filename, { size })).toDataURL();
      }
      case 'acceptDanger':
        this.named(first);
        throw new Error('Download must be dangerous');
      case 'open':
        this.named(first);
        throw new Error('Mozel does not open a file for an extension');
      case 'setShelfEnabled':
      case 'setUiOptions':
        return undefined;
      default:
        throw new Error(`Mozel has no chrome.downloads.${name}`);
    }
  }

  private all(): ChromeDownload[] {
    return [...this.kept.values()].map(({ said }) => ({ ...said, exists: said.state === 'complete' ? existsSync(said.filename) : said.exists }));
  }

  private named(id: unknown): Kept {
    for (const one of this.kept.values()) if (one.said.id === id) return one;
    throw new Error('Invalid download id');
  }

  private move(name: 'pause' | 'resume' | 'cancel', id: unknown): void {
    const one = this.named(id);
    if (one.done) {
      if (name === 'cancel') return;
      throw new Error('Download must be in progress');
    }
    if (name === 'pause') one.item.pause();
    else if (name === 'resume') one.item.resume();
    else one.item.cancel();
    if (name !== 'cancel') this.say(one, { ...one.said, paused: one.item.isPaused(), canResume: one.item.canResume() });
  }

  private download(by: string, raw: unknown): Promise<number> {
    const ask = downloadAsk(raw, by);
    return new Promise((begun, failed) => {
      const asked: Asked = { ...ask, by, begun, failed, timer: setTimeout(() => this.drop(asked, 'NETWORK_FAILED'), BEGIN_MS) };
      this.asked.push(asked);
      this.deps.session.downloadURL(ask.url, Object.keys(ask.headers).length > 0 ? { headers: ask.headers } : {});
    });
  }

  private drop(asked: Asked, why: string): void {
    const at = this.asked.indexOf(asked);
    if (at === -1) return;
    this.asked.splice(at, 1);
    asked.failed(new Error(why));
  }

  /** Before a download gets its place: is it one an extension asked for? */
  private wish(item: DownloadItem): DownloadWish | null {
    const url = item.getURLChain()[0] ?? item.getURL();
    const at = this.asked.findIndex((one) => one.url === url);
    if (at === -1) return null;
    const [asked] = this.asked.splice(at, 1);
    clearTimeout(asked!.timer);
    this.begun.set(item, asked!);
    return { filename: asked!.filename, saveAs: asked!.saveAs, overwrite: asked!.overwrite };
  }

  private step(info: DownloadInfo, item: DownloadItem, done: boolean): void {
    const there = this.kept.get(info.id);
    if (there) {
      if (!there.done) this.say(there, this.described(info, item, done, there.said));
      there.done = done;
      return;
    }
    if (this.numbers.has(info.id)) return; // erased from the extensions' list
    const id = this.numbers.size + 1;
    this.numbers.set(info.id, id);
    const asked = this.begun.get(item);
    const chain = item.getURLChain();
    const said = this.described(info, item, done, {
      id,
      url: chain[0] ?? info.url,
      finalUrl: chain.at(-1) ?? info.url,
      referrer: '',
      filename: '',
      incognito: false,
      danger: 'safe',
      mime: item.getMimeType(),
      startTime: new Date(info.startedAt).toISOString(),
      state: 'in_progress',
      paused: false,
      canResume: false,
      bytesReceived: 0,
      totalBytes: -1,
      fileSize: -1,
      exists: true,
      ...(asked ? { byExtensionId: asked.by, byExtensionName: this.deps.nameOf(asked.by) } : {}),
    });
    this.kept.set(info.id, { item, said, done });
    this.deps.tell('downloads.onCreated', said);
    asked?.begun(id);
  }

  /** The download as it stands. The item is not asked once it is done: Electron has let go of it by then. */
  private described(info: DownloadInfo, item: DownloadItem, over: boolean, before: ChromeDownload): ChromeDownload {
    const total = info.totalBytes > 0 ? info.totalBytes : over ? info.receivedBytes : -1;
    const error = info.state === 'cancelled' ? 'USER_CANCELED' : info.state === 'interrupted' ? 'NETWORK_FAILED' : undefined;
    const { endTime } = before;
    const kept = { ...before };
    delete kept.endTime;
    delete kept.error;
    return {
      ...kept,
      filename: info.savePath || before.filename,
      state: info.state === 'progressing' ? 'in_progress' : info.state === 'completed' ? 'complete' : 'interrupted',
      paused: over ? false : item.isPaused(),
      canResume: over ? false : item.canResume(),
      bytesReceived: info.receivedBytes,
      totalBytes: total,
      fileSize: total,
      ...(over ? { endTime: endTime ?? new Date().toISOString() } : {}),
      ...(error ? { error } : {}),
    };
  }

  private say(one: Kept, now: ChromeDownload): void {
    const delta = downloadDelta(one.said, now);
    one.said = now;
    if (delta) this.deps.tell('downloads.onChanged', delta);
  }
}
