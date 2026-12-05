// Importers for data other browsers keep on this Mac: history (Chrome-family SQLite "History"
// files, read through a copy because the live file is locked) and passwords (the CSV those
// browsers export). Pure parsing is separate from the file access so it can be unit-tested.

import { copyFile, mkdtemp, rm, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromiumProfiles } from './browsers.ts';

export interface ImportedVisit {
  url: string;
  title: string;
  lastVisit: number;
  visits: number;
}

export async function findHistoryFiles(): Promise<Array<{ browser: string; file: string }>> {
  const found: Array<{ browser: string; file: string }> = [];
  for (const { browser, dir } of chromiumProfiles()) {
    const file = path.join(dir, 'History');
    try {
      await access(file);
      found.push({ browser, file });
    } catch {
      /* not installed */
    }
  }
  return found;
}

/** Chrome stores times as microseconds since 1601-01-01; JavaScript wants ms since 1970. */
export function chromeTimeToMs(value: number): number {
  return Math.round(value / 1000 - 11_644_473_600_000);
}

/** Reads the `urls` table of a Chrome-family History database (most recent first). */
export async function readChromeHistory(file: string, limit = 5000): Promise<ImportedVisit[]> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-history-'));
  const copy = path.join(dir, 'History');
  try {
    await copyFile(file, copy);
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      // Chrome keeps microseconds since 1601 (about 1.3 × 10^16 today, past what a JavaScript number holds safely, so
      // node:sqlite refuses the whole read with a RangeError); SQLite divides them into milliseconds first.
      const rows = db.prepare('SELECT url, title, last_visit_time / 1000 AS last_visit_ms, visit_count FROM urls WHERE hidden = 0 ORDER BY last_visit_time DESC LIMIT ?').all(limit) as Array<Record<string, unknown>>;
      const out: ImportedVisit[] = [];
      for (const row of rows) {
        const url = typeof row['url'] === 'string' ? row['url'] : '';
        if (!/^https?:\/\//i.test(url)) continue;
        out.push({
          url,
          title: typeof row['title'] === 'string' ? row['title'].slice(0, 300) : '',
          lastVisit: typeof row['last_visit_ms'] === 'number' ? Math.round(row['last_visit_ms'] - 11_644_473_600_000) : Date.now(),
          visits: typeof row['visit_count'] === 'number' && row['visit_count'] > 0 ? row['visit_count'] : 1,
        });
      }
      return out;
    } finally {
      db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** How many pages `readChromeHistory` would bring from a History file (at most its limit): the first-run sheet's count. */
export async function countChromeHistory(file: string, limit = 5000): Promise<number> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-history-'));
  const copy = path.join(dir, 'History');
  try {
    await copyFile(file, copy);
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      // The same rows the import reads (the newest `limit`, then only web addresses; LIKE ignores case, as its test does).
      const row = db.prepare("SELECT COUNT(*) AS n FROM (SELECT url FROM urls WHERE hidden = 0 ORDER BY last_visit_time DESC LIMIT ?) WHERE url LIKE 'http://%' OR url LIKE 'https://%'").get(limit) as { n?: unknown } | undefined;
      return typeof row?.n === 'number' ? row.n : typeof row?.n === 'bigint' ? Number(row.n) : 0;
    } finally {
      db.close();
    }
  } catch {
    return 0;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export interface ImportedPassword {
  url: string;
  username: string;
  password: string;
}

/** Parses one CSV record list with quotes and doubled quotes (RFC 4180), newlines inside quotes included. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f !== '')) rows.push(row);
  return rows;
}

/** Chrome / Arc / Brave / Edge / Firefox exports: a header names the columns; `url`, `username`, `password` are what we keep. */
export function parsePasswordCsv(text: string): ImportedPassword[] {
  const rows = parseCsv(text.replace(/^\uFEFF/, ''));
  const header = rows[0]?.map((h) => h.trim().toLowerCase()) ?? [];
  const col = (...names: string[]) => header.findIndex((h) => names.includes(h));
  const urlAt = col('url', 'origin', 'login_uri', 'website');
  const userAt = col('username', 'login_username', 'user');
  const passAt = col('password', 'login_password', 'pass');
  if (urlAt === -1 || passAt === -1) return [];
  const out: ImportedPassword[] = [];
  for (const row of rows.slice(1)) {
    const url = (row[urlAt] ?? '').trim();
    const password = row[passAt] ?? '';
    if (!url || !password) continue;
    out.push({ url, username: userAt === -1 ? '' : (row[userAt] ?? '').trim(), password });
  }
  return out;
}
