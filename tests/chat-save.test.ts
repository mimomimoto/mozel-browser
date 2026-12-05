// Saving a part of a conversation as a file: the names and extensions proposed, the caps, the checks of a picture's
// bytes, CSV that no spreadsheet runs, and the saver in main writing only where the dialog said.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { codeFile, decodeDataPicture, patchFileName, pictureFileName, safeFileName, sniffPicture, tableCsv, withExtension } from '../src/shared/chat-save.ts';
import { invokeSchemas } from '../src/shared/ipc.ts';
import { ChatSaver, type ChatSaveDeps } from '../src/main/chat-save.ts';
import type { AgentThread } from '../src/shared/agent.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);

test('a picture is told by its bytes, not by its name', () => {
  assert.equal(sniffPicture(PNG), 'image/png');
  assert.equal(sniffPicture(JPEG), 'image/jpeg');
  assert.equal(sniffPicture(Buffer.from('GIF89a\0\0')), 'image/gif');
  assert.equal(sniffPicture(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(sniffPicture(Buffer.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66])), 'image/avif');
  // A program, a page, an SVG and a zip are no picture to save.
  for (const other of ['MZ\x90\0', '\x7fELF', '<!doctype html>', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'PK\x03\x04', '#!/bin/sh\n']) assert.equal(sniffPicture(Buffer.from(other, 'latin1')), null);
});

test('a data address is decoded only where its type, its bytes and its size agree', () => {
  const good = `data:image/png;base64,${PNG.toString('base64')}`;
  const decoded = decodeDataPicture(good, 1024);
  assert.equal(decoded?.type, 'image/png');
  assert.deepEqual(decoded?.bytes, PNG);
  // Declared one thing, holding another.
  assert.equal(decodeDataPicture(`data:image/jpeg;base64,${PNG.toString('base64')}`, 1024), null);
  // Too large: refused before anything is decoded.
  assert.equal(decodeDataPicture(good, PNG.length - 1), null);
  assert.ok(decodeDataPicture(good, PNG.length));
  // Not a picture's type, not base64, not a data address.
  assert.equal(decodeDataPicture(`data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`, 1024), null);
  assert.equal(decodeDataPicture(`data:text/html;base64,${PNG.toString('base64')}`, 1024), null);
  assert.equal(decodeDataPicture('data:image/png;base64,***', 1024), null);
  assert.equal(decodeDataPicture('https://example.invalid/a.png', 1024), null);
  assert.equal(decodeDataPicture('data:image/png;base64,', 1024), null);
});

test('names: no folder, nothing a file name cannot hold, no hidden file, the extension the bytes say', () => {
  assert.equal(safeFileName('../../etc/passwd', 'x'), 'passwd');
  assert.equal(safeFileName('C:\\Users\\me\\shot.png', 'x'), 'shot.png');
  assert.equal(safeFileName('.zshrc', 'x'), 'zshrc');
  assert.equal(safeFileName('a:b*c?"d<e>f|g\u0007.txt', 'x'), 'a b c d e f g .txt');
  assert.equal(safeFileName('   ', 'Fallback'), 'Fallback');
  assert.equal(safeFileName(`${'a'.repeat(300)}.png`, 'x'), `${'a'.repeat(116)}.png`);
  assert.equal(withExtension('shot.jpg', 'png'), 'shot.png');
  assert.equal(withExtension('notes', 'md'), 'notes.md');
  assert.equal(withExtension('v1.2 release notes', 'md'), 'v1.2 release notes.md');
  assert.equal(pictureFileName('/Users/me/atlas/out/screen shot.jpg', 'image/png'), 'screen shot.png');
  assert.equal(pictureFileName('https://example.com/img/cat%20photo.webp?size=2', 'image/webp'), 'cat photo.webp');
  assert.equal(pictureFileName('https://example.com/', 'image/gif'), 'Picture.gif');
  // An attachment's id says nothing.
  assert.equal(pictureFileName('9b2f0c4e-2b8e-4a8c-9a4e-1f0c2d3e4f5a', 'image/jpeg'), 'Picture.jpg');
  assert.equal(pictureFileName('picture-1.png', 'image/png'), 'picture-1.png');
});

test('a code block is named by its language', () => {
  assert.deepEqual(codeFile('ts'), { name: 'snippet.ts', filter: { name: 'TypeScript', extensions: ['ts', 'mts', 'cts'] } });
  assert.equal(codeFile('typescript').name, 'snippet.ts');
  assert.equal(codeFile('Python').name, 'snippet.py');
  assert.equal(codeFile('bash').name, 'snippet.sh');
  assert.equal(codeFile('zsh').name, 'snippet.sh');
  assert.equal(codeFile('json').name, 'snippet.json');
  assert.equal(codeFile('swift').name, 'snippet.swift');
  assert.equal(codeFile('dockerfile').name, 'Dockerfile');
  assert.equal(codeFile('mermaid').name, 'diagram.mmd');
  assert.equal(codeFile('').name, 'snippet.txt');
  assert.equal(codeFile('no-such-language').name, 'snippet.txt');
  assert.equal(patchFileName('/Users/me/atlas/src/parser.ts'), 'parser.ts.patch');
  assert.equal(patchFileName(''), 'changes.patch');
});

test('CSV: quoted where it must be, and no cell runs as a formula', () => {
  assert.equal(tableCsv([['Name', 'Note'], ['a, b', 'says "hi"'], ['two\nlines', 'x']]), 'Name,Note\r\n"a, b","says ""hi"""\r\n"two\nlines",x\r\n');
  assert.equal(tableCsv([['=HYPERLINK("http://x")', '+1', '-2', '@SUM(A1)', 'plain']]), `"'=HYPERLINK(""http://x"")",'+1,'-2,'@SUM(A1),plain\r\n`);
  assert.equal(tableCsv([]), '');
});

test('the save request: a path is never one of its fields, and every field is capped', () => {
  const schema = invokeSchemas['chat:save'];
  const threadId = 't3-abc';
  assert.ok(schema.parse({ threadId, what: { kind: 'code', lang: 'ts', text: 'x' } }));
  // What it may not carry: a place to write, a script's type, a web address that is not https, words past the cap.
  assert.throws(() => schema.parse({ threadId, what: { kind: 'code', lang: 'ts', text: 'x', path: '/tmp/x' } }));
  assert.throws(() => schema.parse({ threadId, what: { kind: 'code', lang: 'ts', text: 'x' }, path: '/tmp/x' }));
  assert.throws(() => schema.parse({ threadId, what: { kind: 'code', lang: '../x', text: 'x' } }));
  assert.throws(() => schema.parse({ threadId, what: { kind: 'web-picture', url: 'http://example.com/a.png' } }));
  assert.throws(() => schema.parse({ threadId, what: { kind: 'web-picture', url: 'file:///etc/passwd' } }));
  assert.throws(() => schema.parse({ threadId, what: { kind: 'code', lang: 'ts', text: 'x'.repeat(2_000_001) } }));
  assert.throws(() => schema.parse({ threadId, what: { kind: 'table', rows: Array.from({ length: 5001 }, () => ['a']) } }));
  assert.throws(() => schema.parse({ threadId, what: { kind: 'table', rows: [Array.from({ length: 65 }, () => 'a')] } }));
  assert.throws(() => schema.parse({ threadId, what: { kind: 'table', rows: [['x'.repeat(10_001)]] } }));
  assert.throws(() => schema.parse({ threadId, what: { kind: 'entry', part: 'output', entryId: 'a' } }));
  assert.throws(() => schema.parse({ threadId, what: { kind: 'diagram', format: 'pdf', code: 'graph TD; a-->b', dark: false, vars: {} } }));
  assert.throws(() => schema.parse({ threadId, what: { kind: 'diagram', format: 'svg', code: 'graph TD; a-->b', dark: false, vars: { onload: 'x' } } }));
});

/** A conversation with one change and one plan, and a saver whose dialog answers `chosen`. */
function saver(chosen: string | null, over: Partial<ChatSaveDeps> = {}): { saver: ChatSaver; asked: Array<{ defaultPath?: string }>; marked: string[]; revealed: string[] } {
  const thread = {
    id: 't3-abc',
    title: 'Atlas work',
    entries: [
      { kind: 'tool', id: 'call-1', turn: 'turn-1', name: 'Edit', tool: 'edit', title: 'Edit parser.ts', detail: '', path: '/w/atlas/src/parser.ts', parent: null, at: 0, status: 'done', output: '', diff: '--- a/src/parser.ts\n+++ b/src/parser.ts\n@@ -1 +1 @@\n-a\n+b' },
      { kind: 'tool', id: 'call-2', turn: 'turn-1', name: 'ExitPlanMode', tool: 'plan', title: 'Plan', detail: '# Plan\n\n1. Read\n2. Write', path: null, parent: null, at: 0, status: 'done', output: '', diff: '' },
    ],
  } as unknown as AgentThread;
  const asked: Array<{ defaultPath?: string }> = [];
  const marked: string[] = [];
  const revealed: string[] = [];
  const deps: ChatSaveDeps = {
    thread: (id) => (id === 't3-abc' ? thread : undefined),
    attachment: () => Promise.resolve({ mediaType: 'image/png', data: PNG.toString('base64') }),
    picture: () => Promise.resolve(`data:image/jpeg;base64,${JPEG.toString('base64')}`),
    fetchWeb: () => Promise.resolve(PNG),
    drawSvg: () => Promise.resolve({ svg: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>', error: null }),
    drawPng: () => Promise.resolve(`data:image/png;base64,${PNG.toString('base64')}`),
    saveDialog: (options) => {
      asked.push(options);
      return Promise.resolve(chosen === null ? { canceled: true, filePath: '' } : { canceled: false, filePath: chosen });
    },
    defaultDir: () => '/Downloads',
    markFromWeb: (file) => marked.push(file),
    reveal: (file) => revealed.push(file),
    ...over,
  };
  return { saver: new ChatSaver(deps), asked, marked, revealed };
}

test('the saver writes the exact bytes where the dialog said and nowhere else, read and write only', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-chat-save-')));
  const cases: Array<[Parameters<ChatSaver['save']>[1], string, Buffer | string]> = [
    [{ kind: 'attachment', name: '9b2f0c4e-2b8e-4a8c-9a4e-1f0c2d3e4f5a' }, 'Picture.png', PNG],
    [{ kind: 'picture', path: 'out/screen.jpg' }, 'screen.jpg', JPEG],
    [{ kind: 'web-picture', url: 'https://example.com/a/cat.png' }, 'cat.png', PNG],
    [{ kind: 'code', lang: 'bash', text: 'echo hi' }, 'snippet.sh', 'echo hi\n'],
    [{ kind: 'diagram', format: 'svg', code: 'graph TD; a-->b', dark: false, vars: {} }, 'Diagram.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'],
    [{ kind: 'diagram', format: 'png', code: 'graph TD; a-->b', dark: false, vars: { background: '#101010' } }, 'Diagram.png', PNG],
    [{ kind: 'entry', part: 'diff', entryId: 'call-1' }, 'parser.ts.patch', '--- a/src/parser.ts\n+++ b/src/parser.ts\n@@ -1 +1 @@\n-a\n+b\n'],
    [{ kind: 'entry', part: 'plan', entryId: 'call-2' }, 'Plan.md', '# Plan\n\n1. Read\n2. Write\n'],
    [{ kind: 'table', rows: [['a', '=1']] }, 'Atlas work table.csv', "a,'=1\r\n"],
  ];
  for (const [index, [what, proposed, bytes]] of cases.entries()) {
    const chosen = path.join(dir, `chosen-${index}`);
    const s = saver(chosen);
    const result = await s.saver.save('t3-abc', what);
    assert.equal(s.asked[0]?.defaultPath, path.join('/Downloads', proposed), what.kind);
    assert.deepEqual(result?.name, `chosen-${index}`);
    assert.deepEqual(readFileSync(chosen), Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'utf8'), what.kind);
    // Never runnable, also a block of shell.
    assert.equal(statSync(chosen).mode & 0o111, 0);
    // Only what came from the web is marked as such.
    assert.deepEqual(s.marked, what.kind === 'web-picture' ? [chosen] : []);
    s.saver.reveal(result?.id ?? '');
    s.saver.reveal('not-an-id');
    assert.deepEqual(s.revealed, [chosen]);
  }
  // One file per save, at the chosen path, and nothing beside them.
  assert.deepEqual(readdirSync(dir).sort(), cases.map((_, index) => `chosen-${index}`).sort());
});

test('the saver refuses before the dialog what cannot be saved, and a cancelled dialog writes nothing', async () => {
  const cancelled = saver(null);
  assert.equal(await cancelled.saver.save('t3-abc', { kind: 'code', lang: '', text: 'x' }), null);
  assert.equal(cancelled.asked.length, 1);
  const refusals: Array<[Parameters<ChatSaver['save']>[1], Partial<ChatSaveDeps>, RegExp]> = [
    // What the web sends that is no picture (a program named cat.png): never offered to be saved.
    [{ kind: 'web-picture', url: 'https://example.com/cat.png' }, { fetchWeb: () => Promise.resolve(Buffer.from('MZ\x90\0this is a program', 'latin1')) }, /not a picture/],
    [{ kind: 'attachment', name: 'x' }, { attachment: () => Promise.resolve({ mediaType: 'image/png', data: Buffer.from('<html>').toString('base64') }) }, /could not be read/],
    [{ kind: 'picture', path: 'x.png' }, { picture: () => Promise.resolve(null) }, /could not be read/],
    [{ kind: 'entry', part: 'diff', entryId: 'call-2' }, {}, /changed nothing/],
    [{ kind: 'entry', part: 'plan', entryId: 'call-1' }, {}, /no plan/],
    [{ kind: 'entry', part: 'diff', entryId: 'gone' }, {}, /no longer/],
    [{ kind: 'diagram', format: 'png', code: 'x', dark: true, vars: {} }, { drawPng: () => Promise.resolve('data:image/jpeg;base64,/9j/') }, /could not be made/],
    [{ kind: 'diagram', format: 'svg', code: 'x', dark: true, vars: {} }, { drawSvg: () => Promise.resolve({ svg: null, error: 'Parse error' }) }, /Parse error/],
    [{ kind: 'table', rows: [] }, {}, /too large/],
  ];
  for (const [what, over, said] of refusals) {
    const s = saver('/never/written', over);
    await assert.rejects(s.saver.save('t3-abc', what), said, what.kind);
    assert.equal(s.asked.length, 0, `${what.kind}: the dialog was not opened`);
  }
  await assert.rejects(saver('/never').saver.save('t3-other', { kind: 'code', lang: '', text: 'x' }), /not open/);
});
