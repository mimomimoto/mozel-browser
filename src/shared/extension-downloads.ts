// chrome.downloads as an extension asks for it: what may be fetched and under which name, how a list is searched, and
// what has changed since the last time it was told. Pure; main/extension-downloads.ts does the rest.
// https://developer.chrome.com/docs/extensions/reference/api/downloads

/** A download as an extension sees it. */
export interface ChromeDownload {
  id: number;
  url: string;
  finalUrl: string;
  referrer: string;
  filename: string;
  incognito: boolean;
  danger: 'safe';
  mime: string;
  startTime: string;
  endTime?: string;
  state: 'in_progress' | 'interrupted' | 'complete';
  paused: boolean;
  canResume: boolean;
  error?: string;
  bytesReceived: number;
  /** -1 while it is not known. */
  totalBytes: number;
  fileSize: number;
  exists: boolean;
  byExtensionId?: string;
  byExtensionName?: string;
}

export interface DownloadAsk {
  url: string;
  /** Its place below the downloads folder; null: as the server names it. */
  filename: string | null;
  saveAs: boolean;
  overwrite: boolean;
  headers: Record<string, string>;
}

/** Headers no script may set (the Fetch standard's list), and the two an extension's download may not have either. */
const FORBIDDEN = new Set(['accept-charset', 'accept-encoding', 'access-control-request-headers', 'access-control-request-method', 'connection', 'content-length', 'cookie', 'cookie2', 'date', 'dnt', 'expect', 'host', 'keep-alive', 'origin', 'referer', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'user-agent', 'via']);
const headerAllowed = (name: string): boolean => /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) && !FORBIDDEN.has(name.toLowerCase()) && !/^(proxy|sec)-/i.test(name);

/** A place below the downloads folder: folders and a name that every system takes, never a way out of it. */
export function downloadName(raw: string): string | null {
  const parts = raw.split('/');
  // eslint-disable-next-line no-control-regex
  const good = parts.every((part) => part.length > 0 && part.length <= 200 && !/[\u0000-\u001f\u007f\\:*?"<>|]/.test(part) && !/^[.~ ]|[. ]$/.test(part));
  return good && raw.length <= 1000 ? raw : null;
}

/** What chrome.downloads.download was given, read as data; throws a sentence in Chrome's words. */
export function downloadAsk(raw: unknown, extensionId: string): DownloadAsk {
  const given = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  let url: URL;
  try {
    url = new URL(String(given['url']));
  } catch {
    throw new Error('Invalid URL');
  }
  // An extension makes its files as blobs or data, in its own pages or in a page it runs in (a blob is that site's then):
  // no blob of another extension's, and no file of this computer.
  const made = url.href.startsWith(`blob:chrome-extension://${extensionId}/`) || /^blob:https?:\/\//.test(url.href);
  if (!made && !['http:', 'https:', 'data:'].includes(url.protocol)) throw new Error('Invalid URL');
  if ((given['method'] !== undefined && given['method'] !== 'GET') || given['body'] !== undefined) throw new Error('Mozel downloads with GET only');
  const filename = typeof given['filename'] === 'string' ? downloadName(given['filename']) : null;
  if (given['filename'] !== undefined && filename === null) throw new Error('Invalid filename');
  const headers: Record<string, string> = {};
  for (const one of Array.isArray(given['headers']) ? (given['headers'] as unknown[]) : []) {
    const { name, value } = (typeof one === 'object' && one !== null ? one : {}) as { name?: unknown; value?: unknown };
    if (typeof name !== 'string' || typeof value !== 'string') continue;
    if (!headerAllowed(name) || /[\r\n\0]/.test(value)) throw new Error('Unsafe request header name');
    headers[name] = value;
  }
  return { url: url.href, filename, saveAs: given['saveAs'] === true || given['conflictAction'] === 'prompt', overwrite: given['conflictAction'] === 'overwrite', headers };
}

const pattern = (raw: unknown): RegExp | null => {
  try {
    return typeof raw === 'string' ? new RegExp(raw) : null;
  } catch {
    throw new Error('Invalid query');
  }
};

/** The downloads a DownloadQuery means, in the order it asks for. */
export function searchDownloads(all: readonly ChromeDownload[], raw: unknown): ChromeDownload[] {
  const query = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const terms = (Array.isArray(query['query']) ? query['query'] : []).filter((term): term is string => typeof term === 'string').map((term) => term.toLowerCase());
  const url = pattern(query['urlRegex']);
  const finalUrl = pattern(query['finalUrlRegex']);
  const filename = pattern(query['filenameRegex']);
  const time = (value: unknown): number => (typeof value === 'number' ? value : /^\d+$/.test(String(value)) ? Number(value) : Date.parse(String(value)));
  const exact = ['id', 'url', 'finalUrl', 'filename', 'mime', 'state', 'paused', 'danger', 'error', 'bytesReceived', 'totalBytes', 'fileSize', 'exists', 'startTime', 'endTime'] as const;
  const found = all.filter((one) => {
    const words = `${one.url} ${one.finalUrl} ${one.filename}`.toLowerCase();
    if (!terms.every((term) => (term.startsWith('-') ? !words.includes(term.slice(1)) : words.includes(term)))) return false;
    if ((url && !url.test(one.url)) || (finalUrl && !finalUrl.test(one.finalUrl)) || (filename && !filename.test(one.filename))) return false;
    if (!exact.every((key) => query[key] === undefined || query[key] === null || query[key] === one[key])) return false;
    const start = Date.parse(one.startTime);
    const end = one.endTime ? Date.parse(one.endTime) : Number.NaN;
    if (query['startedAfter'] !== undefined && !(start > time(query['startedAfter']))) return false;
    if (query['startedBefore'] !== undefined && !(start < time(query['startedBefore']))) return false;
    if (query['endedAfter'] !== undefined && !(end > time(query['endedAfter']))) return false;
    if (query['endedBefore'] !== undefined && !(end < time(query['endedBefore']))) return false;
    if (typeof query['totalBytesGreater'] === 'number' && !(one.totalBytes > query['totalBytesGreater'])) return false;
    if (typeof query['totalBytesLess'] === 'number' && !(one.totalBytes < query['totalBytesLess'])) return false;
    return true;
  });
  const order = (Array.isArray(query['orderBy']) ? query['orderBy'] : typeof query['orderBy'] === 'string' ? [query['orderBy']] : []).filter((key): key is string => typeof key === 'string');
  found.sort((a, b) => {
    for (const key of order) {
      const down = key.startsWith('-');
      const name = (down ? key.slice(1) : key) as keyof ChromeDownload;
      const [x, y] = [a[name] ?? '', b[name] ?? ''];
      if (x !== y) return (x < y ? -1 : 1) * (down ? -1 : 1);
    }
    return a.id - b.id;
  });
  const limit = query['limit'];
  return limit === 0 ? found : found.slice(0, typeof limit === 'number' && limit > 0 ? limit : 1000);
}

/** What chrome.downloads.onChanged says: each value that changed, with the one before; null when none did. */
export function downloadDelta(before: ChromeDownload, now: ChromeDownload): Record<string, unknown> | null {
  const told = ['url', 'finalUrl', 'filename', 'danger', 'mime', 'startTime', 'endTime', 'state', 'canResume', 'paused', 'error', 'totalBytes', 'fileSize', 'exists'] as const;
  const delta: Record<string, unknown> = {};
  for (const key of told) if (before[key] !== now[key]) delta[key] = { ...(before[key] === undefined ? {} : { previous: before[key] }), ...(now[key] === undefined ? {} : { current: now[key] }) };
  return Object.keys(delta).length > 0 ? { id: now.id, ...delta } : null;
}
