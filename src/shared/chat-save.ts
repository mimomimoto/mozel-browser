// What a conversation lets the user save as a file of their own: a picture at its own size and in
// its own format, a block of code with its language's extension, a diagram as SVG or PNG, a table as CSV, a change as a
// patch, a plan as Markdown. Pure: the names, the extensions, the caps and the checks of the bytes. Main writes the file
// (main/chat-save.ts) where the system's save dialog says, and the page never names a path.

import { languageNamed } from './languages.ts';

/** Words saved from the page (a code block, a table's cells all together): at most so many characters. */
export const SAVE_TEXT_MAX = 2_000_000;
/** A table as the page sends it: at most so many rows, cells in a row, and characters in a cell. */
export const SAVE_TABLE_ROWS = 5_000;
export const SAVE_TABLE_COLS = 64;
export const SAVE_TABLE_CELL = 10_000;
/** A picture fetched again from the web to be saved: at most so many bytes. */
export const WEB_PICTURE_MAX = 20 * 1024 * 1024;
/** A diagram's PNG, as the hidden page makes it: at most so many characters of its data address. */
export const DIAGRAM_PNG_MAX = 48 * 1024 * 1024;
/** A language's word on a fence (```ts): letters, digits and a few signs, short. */
export const FENCE_LANG = /^[\w+#.-]{0,40}$/;

export type SavedPictureType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/avif';

/** A picture's extension by its type. */
export const PICTURE_EXT: Record<SavedPictureType, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif' };

/**
 * What a picture's bytes say it is, from its first bytes alone (its name may say otherwise): a PNG, a JPEG, a GIF, a
 * WebP or an AVIF. Null for anything else: what is saved as a picture is one, never a program or a page named like one.
 */
export function sniffPicture(bytes: Uint8Array): SavedPictureType | null {
  const starts = (at: number, ...want: number[]): boolean => want.every((byte, i) => bytes[at + i] === byte);
  if (starts(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0, 0x47, 0x49, 0x46, 0x38) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif';
  if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  // ISO BMFF: a box `ftyp` whose brand is AVIF's.
  if (starts(4, 0x66, 0x74, 0x79, 0x70) && (starts(8, 0x61, 0x76, 0x69, 0x66) || starts(8, 0x61, 0x76, 0x69, 0x73))) return 'image/avif';
  return null;
}

/**
 * A picture's `data:` address decoded, where its declared type is one of the pictures above, its bytes say the same,
 * and it is no larger than `max` bytes; else null.
 */
export function decodeDataPicture(url: string, max: number): { type: SavedPictureType; bytes: Buffer } | null {
  const m = /^data:(image\/(?:png|jpeg|gif|webp|avif));base64,([A-Za-z0-9+/]*={0,2})$/.exec(url);
  if (!m) return null;
  // The decoded size, worked out before anything is decoded.
  const body = m[2]!;
  const size = Math.floor((body.length * 3) / 4) - (body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0);
  if (size <= 0 || size > max) return null;
  const bytes = Buffer.from(body, 'base64');
  const type = sniffPicture(bytes);
  return type !== null && type === m[1] ? { type, bytes } : null;
}

/**
 * A file's name as the save dialog proposes it: no folder in it, nothing a file name cannot hold, no leading dot (a
 * hidden file), not too long; `fallback` where nothing is left.
 */
export function safeFileName(name: string, fallback: string): string {
  const last = name.split(/[\\/]/).pop() ?? '';
  const printable = [...last].map((char) => (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? ' ' : char)).join('');
  const clean = printable.replace(/[:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').trim();
  if (clean === '') return fallback;
  if (clean.length <= 120) return clean;
  // Long: cut before the extension, which stays.
  const dot = clean.lastIndexOf('.');
  const ext = dot > 0 && clean.length - dot <= 12 ? clean.slice(dot) : '';
  return `${clean.slice(0, 120 - ext.length).trim()}${ext}`;
}

/** `name` with `ext` as its extension: an extension it has that says something else is replaced (shot.jpg of a PNG → shot.png). */
export function withExtension(name: string, ext: string): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 && name.length - dot <= 6 && /^\.[A-Za-z0-9]+$/.test(name.slice(dot)) ? name.slice(0, dot) : name;
  return `${stem}.${ext}`;
}

/**
 * A picture's name, from where it came (a path, an address's last part, an attachment's name) and what its bytes are:
 * `Picture.png` where that says nothing. An attachment's id (no extension, a long run of letters and digits) says nothing.
 */
export function pictureFileName(hint: string, type: SavedPictureType): string {
  let last = hint;
  if (/^https?:\/\//i.test(hint)) {
    try {
      last = decodeURIComponent(new URL(hint).pathname.split('/').pop() ?? '');
    } catch {
      last = '';
    }
  }
  const named = safeFileName(last.replace(/[?#].*$/, ''), '');
  const meaningless = named === '' || (!named.includes('.') && /^[\w-]{16,}$/.test(named));
  return withExtension(meaningless ? 'Picture' : named, PICTURE_EXT[type]);
}

/** A code block as a file: its name (`snippet.ts`, `Dockerfile`) and the dialog's filter, from the language on its fence. */
export function codeFile(lang: string): { name: string; filter: { name: string; extensions: string[] } } {
  const word = lang.trim().toLowerCase();
  if (word === 'mermaid' || word === 'mmd') return { name: 'diagram.mmd', filter: { name: 'Mermaid', extensions: ['mmd'] } };
  const language = word === '' ? null : languageNamed(word);
  // A kind of file known by its whole name: a Dockerfile, a Makefile.
  const whole = language && (language.id === 'dockerfile' || language.id === 'makefile') ? language.files?.[0] : undefined;
  if (language && whole) return { name: whole.charAt(0).toUpperCase() + whole.slice(1), filter: { name: language.name, extensions: ['*'] } };
  const ext = language?.ext?.[0];
  if (language && ext) return { name: `snippet.${ext}`, filter: { name: language.name, extensions: [...(language.ext ?? [ext])] } };
  return { name: 'snippet.txt', filter: { name: 'Plain Text', extensions: ['txt'] } };
}

/** A change's patch, named after the file it changed: `parser.ts.patch`; `changes.patch` where no file is named. */
export function patchFileName(file: string): string {
  const base = safeFileName(file, '');
  return base === '' ? 'changes.patch' : `${base}.patch`;
}

/**
 * A table as CSV (RFC 4180): cells with a comma, a quote or a line in quotes, lines ended by CRLF. A cell that a
 * spreadsheet would read as a formula (it starts with = + - @, a tab or a carriage return) is begun with a quote mark,
 * as OWASP advises: an agent's words never run as a formula in the user's spreadsheet.
 */
export function tableCsv(rows: ReadonlyArray<ReadonlyArray<string>>): string {
  const cell = (raw: string): string => {
    const guarded = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return /[",\r\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
  };
  return rows.map((row) => row.map(cell).join(',')).join('\r\n') + (rows.length > 0 ? '\r\n' : '');
}

/** All of a table's characters together: a table larger than `SAVE_TEXT_MAX` is not saved. */
export function tableSize(rows: ReadonlyArray<ReadonlyArray<string>>): number {
  let size = 0;
  for (const row of rows) for (const cell of row) size += cell.length + 1;
  return size;
}
