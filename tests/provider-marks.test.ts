// The providers' marks (shared/provider-marks.ts, assets/providers/): every host's id for an agent gets its provider's
// mark, an unknown one its letter; every bundled file is in the table, the renderer's imports and the NOTICE, and every
// one named there exists; an SVG holds paths only (no script, no reference outside itself).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { PROVIDER_MARKS, providerMarkOf, providerMonogram, type ProviderMarkId } from '../src/shared/provider-marks.ts';
import { agentWords } from '../src/shared/host-words.ts';

const DIR = path.join(process.cwd(), 'assets/providers');

test('each host’s id for an agent, and Mozel’s own, gets its provider’s mark', () => {
  const cases: Array<[string, ProviderMarkId | null]> = [
    // T3 Code's instance ids.
    ['claudeAgent', 'claude'],
    ['codex', 'openai'],
    ['opencode', 'opencode'],
    ['cursor', 'cursor'],
    ['grok', 'grok'],
    ['kiro', 'kiro'],
    ['antigravity', 'antigravity'],
    // The ids of the Agent Client Protocol's registry (as Paseo named its providers).
    ['claude', 'claude'],
    ['gemini', 'gemini'],
    ['copilot', 'copilot'],
    ['amp-acp', 'amp'],
    ['github-copilot-cli', 'copilot'],
    // Orca's agent ids and Mozel's commands.
    ['amp', 'amp'],
    ['cursor-agent', 'cursor'],
    ['claude-code', 'claude'],
    // Names as the words give them.
    ['Claude Code', 'claude'],
    ['Codex', 'openai'],
    ['OpenCode', 'opencode'],
    ['GitHub Copilot', 'copilot'],
    ['Gemini CLI', 'gemini'],
    // A model's maker, where only that is known.
    ['anthropic/claude-opus-5-5', 'claude'],
    ['openai/gpt-5.5', 'openai'],
    ['gpt-5.5-codex', 'openai'],
    ['google/gemini-3-pro', 'gemini'],
    // Not a provider Mozel has a mark for: none (the letter is drawn).
    ['muse', null],
    ['fx', null],
    ['ampere', null],
    ['t3', null],
    ['', null],
    [' ', null],
  ];
  for (const [id, mark] of cases) assert.equal(providerMarkOf(id), mark, id);
  assert.equal(providerMarkOf(null), null);
  assert.equal(providerMarkOf(undefined), null);
  // Every mark's own id is itself (the renderer may pass a mark id on).
  for (const id of Object.keys(PROVIDER_MARKS) as ProviderMarkId[]) assert.equal(providerMarkOf(id), id);
});

test('the words and the mark agree: each program the words name has its own mark', () => {
  for (const id of ['claudeAgent', 'codex', 'gemini', 'opencode', 'cursor', 'copilot', 'amp', 'grok', 'kiro', 'antigravity']) assert.equal(providerMarkOf(agentWords(id)), providerMarkOf(id), id);
});

test('an unknown provider wears its first letter or digit', () => {
  assert.equal(providerMonogram('muse'), 'M');
  assert.equal(providerMonogram('  qwen-code'), 'Q');
  assert.equal(providerMonogram('-9router'), '9');
  assert.equal(providerMonogram('über'), 'Ü');
  assert.equal(providerMonogram(''), '?');
  assert.equal(providerMonogram(null), '?');
});

test('every bundled file is in the table, the renderer and the NOTICE, and every one named there exists', () => {
  const files = readdirSync(DIR).filter((name) => name !== 'NOTICE.md').sort();
  const table = Object.values(PROVIDER_MARKS).map((mark) => mark.file).sort();
  assert.deepEqual(table, files);
  const renderer = readFileSync(path.join(process.cwd(), 'src/renderer/lib/provider-mark.ts'), 'utf8');
  const imported = [...renderer.matchAll(/from '\.\.\/\.\.\/\.\.\/assets\/providers\/([^']+)'/g)].map((m) => m[1]!).sort();
  assert.deepEqual(imported, files);
  const notice = readFileSync(path.join(DIR, 'NOTICE.md'), 'utf8');
  for (const file of files) assert.match(notice, new RegExp(`\\| \`${file.replace('.', '\\.')}\` \\|`), file);
  const named = [...notice.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]!).sort();
  assert.deepEqual(named, files);
});

test('every SVG holds paths only: no script, no event, no reference outside itself', () => {
  for (const name of readdirSync(DIR).filter((one) => one.endsWith('.svg'))) {
    const text = readFileSync(path.join(DIR, name), 'utf8');
    assert.match(text, /^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, name);
    // The only elements are svg and path.
    const tags = new Set([...text.matchAll(/<\/?([a-zA-Z][\w:-]*)/g)].map((m) => m[1]!.toLowerCase()));
    for (const tag of tags) assert.ok(['svg', 'path', 'rect'].includes(tag), `${name}: <${tag}>`);
    // The only attributes are these; the namespace is the one address.
    const attrs = new Set([...text.matchAll(/\s([a-zA-Z][\w:-]*)=/g)].map((m) => m[1]!.toLowerCase()));
    for (const attr of attrs) assert.ok(['xmlns', 'width', 'height', 'viewbox', 'fill', 'fill-rule', 'clip-rule', 'd', 'rx'].includes(attr), `${name}: ${attr}`);
    assert.equal([...text.matchAll(/https?:/g)].length, 1, `${name}: one address, the namespace`);
    assert.doesNotMatch(text, /script|foreignobject|href|url\(|on[a-z]+=|style|<!|&/i, name);
    // A one-colour mark is drawn in the ink: its fill is currentColor; a mark in colour names its own.
    const id = (Object.keys(PROVIDER_MARKS) as ProviderMarkId[]).find((one) => PROVIDER_MARKS[one].file === name)!;
    const fills = new Set([...text.matchAll(/fill="([^"]+)"/g)].map((m) => m[1]!));
    fills.delete('none');
    if (PROVIDER_MARKS[id].draw === 'ink') assert.deepEqual([...fills], ['currentColor'], name);
    else assert.ok(![...fills].includes('currentColor'), name);
  }
});

test('a raster mark is a PNG with a transparent corner (no white square behind it)', () => {
  for (const name of readdirSync(DIR).filter((one) => one.endsWith('.png'))) {
    const png = readFileSync(path.join(DIR, name));
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG', name);
    assert.ok(png.readUInt32BE(16) >= 48 && png.readUInt32BE(20) >= 48, `${name}: at least 48 px (3× of a 16 px slot)`);
    assert.equal(cornerAlpha(png), 0, `${name}: the top left pixel is clear`);
  }
});

/** The alpha of a PNG's top left pixel (8 bits a sample; palette with tRNS, or RGBA): the first byte of the first row is its filter, none of which changes the first pixel. */
function cornerAlpha(png: Buffer): number {
  let at = 8;
  let type = -1;
  let trns: Buffer | null = null;
  const data: Buffer[] = [];
  while (at < png.length) {
    const length = png.readUInt32BE(at);
    const kind = png.subarray(at + 4, at + 8).toString('latin1');
    const body = png.subarray(at + 8, at + 8 + length);
    if (kind === 'IHDR') {
      assert.equal(body[8], 8, 'eight bits a sample');
      type = body[9]!;
    } else if (kind === 'tRNS') trns = body;
    else if (kind === 'IDAT') data.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  if (type === 6) return raw[4]!;
  if (type === 3) return trns && raw[1]! < trns.length ? trns[raw[1]!]! : 255;
  throw new Error(`colour type ${type} not read here`);
}
