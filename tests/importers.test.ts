import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, parsePasswordCsv } from '../src/main/importers.ts';

test('CSV parsing handles quotes, doubled quotes and newlines inside quotes', () => {
  assert.deepEqual(parseCsv('a,b\n"c,d","e ""f"""\n"multi\nline",x\n'), [['a', 'b'], ['c,d', 'e "f"'], ['multi\nline', 'x']]);
  assert.deepEqual(parseCsv(''), []);
});

test('password CSV exports map to url / username / password rows by header name', () => {
  const chrome = 'name,url,username,password,note\nGitHub,https://github.com/login,me,s3cret,\nbroken,,x,\n';
  assert.deepEqual(parsePasswordCsv(chrome), [{ url: 'https://github.com/login', username: 'me', password: 's3cret' }]);
  const firefox = '"url","username","password","httpRealm"\n"https://a.example","u","p",""\n';
  assert.deepEqual(parsePasswordCsv(firefox), [{ url: 'https://a.example', username: 'u', password: 'p' }]);
  assert.deepEqual(parsePasswordCsv('name,site\nx,y\n'), [], 'no url/password columns → nothing');
});

test('a Chrome History of today reads: its times are past what a number holds as microseconds, and come out as dates', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync } = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { readChromeHistory } = await import('../src/main/importers.ts');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mozel-history-test-'));
  const file = path.join(dir, 'History');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, last_visit_time INTEGER, hidden INTEGER DEFAULT 0)');
  // Midnight UTC of a fixed day in Chrome's time: microseconds since 1601.
  const when = Date.UTC(2026, 10, 28);
  const chrome = (BigInt(when) + 11_644_473_600_000n) * 1000n;
  db.prepare('INSERT INTO urls (url, title, visit_count, last_visit_time) VALUES (?, ?, ?, ?)').run('https://example.com/', 'Example', 3, chrome);
  db.prepare('INSERT INTO urls (url, title, visit_count, last_visit_time) VALUES (?, ?, ?, ?)').run('chrome://settings', 'Settings', 1, chrome);
  db.close();
  const visits = await readChromeHistory(file);
  assert.deepEqual(visits, [{ url: 'https://example.com/', title: 'Example', lastVisit: when, visits: 3 }]);
});

test('the Passwords app’s export (Title, URL or Url, Username, Password, Notes, OTPAuth) reads like any other', () => {
  const bom = String.fromCharCode(0xfeff);
  const apple = `${bom}Title,URL,Username,Password,Notes,OTPAuth\r\nsignin.console.cloud.example (root@example.com),https://signin.console.cloud.example/,root@example.com,"pa,ss",,\r\nLinkedIn,https://www.linkedin.com/,,secret,"a note",otpauth://totp/x\r\n`;
  assert.deepEqual(parsePasswordCsv(apple), [
    { url: 'https://signin.console.cloud.example/', username: 'root@example.com', password: 'pa,ss' },
    { url: 'https://www.linkedin.com/', username: '', password: 'secret' },
  ]);
  assert.deepEqual(parsePasswordCsv('Title,Url,Username,Password,Notes,OTPAuth\nA,https://a.example/,u,p,,\n'), [{ url: 'https://a.example/', username: 'u', password: 'p' }]);
});

test('a file that is no browser’s history is refused by name', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { readChromeHistory } = await import('../src/main/importers.ts');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mozel-history-test-'));
  writeFileSync(path.join(dir, 'notes.txt'), 'just words');
  await assert.rejects(readChromeHistory(path.join(dir, 'notes.txt')), { message: 'notes.txt is not a browser’s “History” file' });
  // Another of the browser's own databases.
  const db = new DatabaseSync(path.join(dir, 'Cookies'));
  db.exec('CREATE TABLE cookies (name TEXT)');
  db.close();
  await assert.rejects(readChromeHistory(path.join(dir, 'Cookies')), { message: 'Cookies is not a browser’s “History” file' });
});
