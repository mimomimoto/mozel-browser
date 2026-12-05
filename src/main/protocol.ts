// mozel:// — serves the chrome UI from the app bundle on the chrome session only.
// Files come from dist/renderer; nothing outside it is reachable; every response carries
// the CSP that docs/SECURITY.md documents.

import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { protocol, type Session } from 'electron';
import { PAGE_CSP, PAGE_SCHEME, PASSIVE_PAGE_CSP, type PageRoots } from './pages.ts';
import { markdownPage, textPage } from '../shared/md-html.ts';
import { RUNS_SCRIPTS } from '../shared/local-pages.ts';

export const CHROME_SCHEME = 'mozel';
export const CHROME_ORIGIN = `${CHROME_SCHEME}://app`;
export const CHROME_URL = `${CHROME_ORIGIN}/index.html`;

export const CHROME_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  // 'unsafe-inline' for styles only: xterm.js and CodeMirror insert <style> elements at
  // runtime. The chrome page never inserts untrusted HTML (text goes in as text), connect and
  // font sources are closed, and scripts stay 'self' only. Pictures may come from https: the
  // reader view and Markdown previews show the pictures of what is read (sent without a
  // referrer, from the chrome page's own memory-only session: no cookie goes along).
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self'",
  "connect-src 'none'",
  // A page an agent showed through its host, drawn in the conversation: only Mozel's own page scheme, which this
  // session serves from the frames' folder alone, with no network.
  "frame-src mozel-page:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

const PAGE_MIME: Record<string, string> = {
  ...MIME,
  '.htm': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  // A file opened in Mozel from a conversation: films and sound as the browser shows them.
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.log': 'text/plain; charset=utf-8',
};

/** Files shown as a page of their own: Markdown as its rendering, data as text. */
const AS_PAGE: Record<string, (source: string, title: string) => string> = { '.md': markdownPage, '.markdown': markdownPage, '.json': textPage, '.yaml': textPage, '.yml': textPage, '.toml': textPage };
/** Larger than this, a Markdown or data file is not turned into a page (it is too long to read as one). */
const AS_PAGE_MAX = 4 * 1024 * 1024;
/** What a key of a folder outside every project's answers for a page or an SVG document. */
export const PAGE_REFUSED_WORDS = 'Mozel shows pages that run scripts only from the folder of a conversation’s project.';

/**
 * Serves the pages of the registered folders on a web session: nothing outside a folder, not through a link either. A
 * key that does not show pages (a folder outside every project's) serves no page and no SVG document, and nothing
 * it serves runs a script. `pagesOf`: for a key an earlier build made, which does not say, whether its folder shows pages.
 */
export function installPageProtocol(ses: Session, roots: PageRoots, csp: string = PAGE_CSP, pagesOf: (root: string) => boolean = () => true): void {
  ses.protocol.handle(PAGE_SCHEME, async (request) => {
    const url = new URL(request.url);
    const entry = roots.entry(url.host);
    if (!entry || request.method !== 'GET') return new Response('Not found', { status: 404 });
    const { root } = entry;
    const pages = entry.pages ?? pagesOf(root);
    const file = resolveChromeFile(root, url.pathname === '/' ? '/index.html' : url.pathname);
    if (!file) return new Response('Forbidden', { status: 403 });
    try {
      // A link inside the folder that leads out of it is out of it.
      const [real, realRoot] = await Promise.all([realpath(file), realpath(root)]);
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return new Response('Forbidden', { status: 403 });
      const info = await stat(real);
      if (!info.isFile()) return new Response('Not found', { status: 404 });
      const ext = path.extname(real).toLowerCase();
      const headers = { 'Content-Security-Policy': pages ? csp : PASSIVE_PAGE_CSP, 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache' };
      // Named by where it leads: a page reached through a link called notes.txt is a page.
      if (!pages && (RUNS_SCRIPTS.test(real) || RUNS_SCRIPTS.test(file))) return new Response(PAGE_REFUSED_WORDS, { status: 403, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } });
      const asPage = AS_PAGE[ext];
      if (asPage && info.size <= AS_PAGE_MAX) return new Response(asPage(await readFile(real, 'utf8'), path.basename(real)), { status: 200, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
      const type = PAGE_MIME[ext] ?? 'application/octet-stream';
      // A film or a sound is read in parts as it plays and as it is sought (a Range request), never whole into memory.
      if (/^(video|audio)\//.test(type)) {
        const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') ?? '');
        const size = info.size;
        let start = 0;
        let end = size - 1;
        if (range) {
          if (range[1] !== '') start = Number(range[1]);
          if (range[2] !== '') end = Math.min(size - 1, Number(range[2]));
          if (range[1] === '' && range[2] !== '') {
            start = Math.max(0, size - Number(range[2]));
            end = size - 1;
          }
          if (start > end || start >= size) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
        }
        const body = Readable.toWeb(createReadStream(real, { start, end })) as ReadableStream<Uint8Array>;
        return new Response(body, {
          status: range ? 206 : 200,
          headers: { ...headers, 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1), ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) },
        });
      }
      return new Response(await readFile(real), { status: 200, headers: { ...headers, 'Content-Type': type } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

/** Must run before app.ready: schemes are process-global. */
export function registerChromeScheme(): void {
  protocol.registerSchemesAsPrivileged([
    // A page an agent made: a secure origin of its own per folder, nothing more.
    { scheme: PAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, bypassCSP: false } },
    {
      scheme: CHROME_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: false,
        bypassCSP: false,
        codeCache: true,
      },
    },
  ]);
}

/** Resolves a request path to a file under `root`, or null if it would escape. */
export function resolveChromeFile(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const rel = decoded === '/' || decoded === '' ? '/index.html' : decoded;
  const file = path.normalize(path.join(root, rel));
  const normalizedRoot = path.normalize(root);
  if (file !== normalizedRoot && !file.startsWith(normalizedRoot + path.sep)) return null;
  return file;
}

export function installChromeProtocol(ses: Session, rendererRoot: string): void {
  ses.protocol.handle(CHROME_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'app' || request.method !== 'GET') return new Response('Not found', { status: 404 });
    const file = resolveChromeFile(rendererRoot, url.pathname);
    if (!file) return new Response('Forbidden', { status: 403 });
    try {
      const info = await stat(file);
      if (!info.isFile()) return new Response('Not found', { status: 404 });
      const body = await readFile(file);
      const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': type,
          'Content-Security-Policy': CHROME_CSP,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-cache',
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}
