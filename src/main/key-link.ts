// Mozel's own path to a security key, main's end (the chrome page's end is renderer/lib/key-hid.ts). Electron cannot
// ask for a key's PIN, so when Chromium gives up on a request for that reason, main does the request itself
// (main/fido/) and needs the key's FIDO interface: only a page can reach it (WebHID), so a link is opened through the
// chrome page of the tab's window, and 64-byte reports pass through it both ways. The page decides nothing and reads
// nothing; every report it sends back is checked to come from the page the link was opened through, for a link that is
// open, with the size a report has.

import { randomBytes } from 'node:crypto';
import type { WebContents } from 'electron';
import { fromBase64url, toBase64url } from '../shared/webauthn-request.ts';

const REPORT_BYTES = 64;

/** A key's FIDO interface as main's CTAPHID speaks to it: one 64-byte report at a time each way. */
export interface KeyTransport {
  send(report: Uint8Array): Promise<void>;
  onReport(listener: (report: Uint8Array) => void): () => void;
  close(): void;
}

interface Link {
  chrome: WebContents;
  listeners: Set<(report: Uint8Array) => void>;
  /** Waiting for the page to say the key is open; null once it is (or the link ended). */
  settle: ((outcome: 'open' | 'none' | 'failed') => void) | null;
  closed: boolean;
}

export class KeyLinks {
  private readonly links = new Map<string, Link>();

  /**
   * Opens a link through `chrome`. `onWaiting` is told when no key is plugged in: the link stays open and takes the
   * first key plugged in. Resolves with the transport once a key's FIDO interface is open; rejects when `signal` ends
   * it, the page goes, or the key could not be opened.
   */
  open(chrome: WebContents, options: { signal: AbortSignal; onWaiting: () => void }): Promise<KeyTransport> {
    const name = randomBytes(12).toString('hex');
    const link: Link = { chrome, listeners: new Set(), settle: null, closed: false };
    this.links.set(name, link);
    const transport: KeyTransport = {
      send: (report) => {
        if (link.closed || chrome.isDestroyed()) return Promise.reject(new Error('The security key is no longer connected.'));
        if (report.length !== REPORT_BYTES) return Promise.reject(new Error('A report to a security key is 64 bytes.'));
        chrome.send('fido:write', { link: name, data: toBase64url(report) });
        return Promise.resolve();
      },
      onReport: (listener) => {
        link.listeners.add(listener);
        return () => link.listeners.delete(listener);
      },
      close: () => this.close(name),
    };
    return new Promise<KeyTransport>((resolve, reject) => {
      const gone = (): void => end(new Error('The page went away.'));
      const aborted = (): void => end(new Error('Cancelled.'));
      const end = (error: Error | null): void => {
        link.settle = null;
        options.signal.removeEventListener('abort', aborted);
        chrome.removeListener('destroyed', gone);
        if (error) {
          this.close(name);
          reject(error);
        } else resolve(transport);
      };
      link.settle = (outcome) => {
        if (outcome === 'open') end(null);
        else if (outcome === 'none') options.onWaiting();
        else end(new Error('Mozel could not open the security key.'));
      };
      if (options.signal.aborted) return aborted();
      options.signal.addEventListener('abort', aborted, { once: true });
      chrome.once('destroyed', gone);
      chrome.send('fido:open', { link: name });
    });
  }

  /** The chrome page opened the key, found none yet, or failed. */
  opened(sender: WebContents, name: string, ok: boolean, reason: 'none' | 'failed' | null): void {
    const link = this.links.get(name);
    if (!link || link.closed || link.chrome.id !== sender.id || !link.settle) return;
    link.settle(ok ? 'open' : reason === 'none' ? 'none' : 'failed');
  }

  /** A report from the key, through the chrome page the link was opened through. */
  input(sender: WebContents, name: string, data: string): void {
    const link = this.links.get(name);
    if (!link || link.closed || link.chrome.id !== sender.id || link.settle) return;
    const report = fromBase64url(data);
    if (!report || report.length !== REPORT_BYTES) return;
    for (const listener of [...link.listeners]) listener(report);
  }

  private close(name: string): void {
    const link = this.links.get(name);
    if (!link || link.closed) return;
    link.closed = true;
    link.listeners.clear();
    this.links.delete(name);
    if (!link.chrome.isDestroyed()) link.chrome.send('fido:close', { link: name });
  }
}
