// Favicons are fetched in the main process (size-capped, image types only) and handed to the chrome page as data: URLs,
// so the chrome page never talks to the network.

import type { Session } from 'electron';

const MAX_BYTES = 128 * 1024;
const TIMEOUT_MS = 5_000;
/** How many of the icons a page names are tried. */
const TRIED = 4;

/**
 * The icon of a page that names these: the first that is there. One the page gives as a `data:` address is taken as it
 * stands when it is a picture and no larger than a fetched one may be; nothing is asked for it.
 */
export async function pageIcon(ses: Session, urls: readonly string[]): Promise<string | null> {
  for (const url of urls.slice(0, TRIED)) {
    const icon = /^data:/i.test(url) ? (url.startsWith('data:image/') && url.length <= MAX_BYTES * 1.5 ? url : null) : await fetchFaviconDataUrl(ses, url);
    if (icon) return icon;
  }
  return null;
}

export async function fetchFaviconDataUrl(ses: Session, url: string): Promise<string | null> {
  if (!/^https?:\/\//i.test(url)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await ses.fetch(url, { signal: controller.signal, credentials: 'omit' });
    if (!response.ok) return null;
    const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    const isImage = type.startsWith('image/') || (type === 'application/octet-stream' && /\.ico(\?|$)/i.test(url));
    if (!isImage) return null;
    const length = Number(response.headers.get('content-length') ?? '0');
    if (length > MAX_BYTES || !response.body) return null;
    // Read up to the limit and no further: a page may name any address as its icon.
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        controller.abort();
        return null;
      }
      parts.push(value);
    }
    if (total === 0) return null;
    const bytes = Buffer.concat(parts);
    const mime = type.startsWith('image/') ? type : 'image/x-icon';
    return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    // Releases what was not read (a body too long by its declared length, or not an image).
    controller.abort();
  }
}
