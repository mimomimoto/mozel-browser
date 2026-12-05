// Third-party notices, in two forms, from one renderer. Node built-ins only.
//
// - THIRD_PARTY_NOTICES.md at the repository's root: every production dependency package-lock.json installs (not the
//   dev-only ones). Written by this file's command line:
//     node scripts/third-party-notices.mjs            write THIRD_PARTY_NOTICES.md
//     node scripts/third-party-notices.mjs --check    exit 1 if the file on disk differs from what would be written
// - dist/THIRD_PARTY_NOTICES.md, the one the app ships: written by scripts/build.mjs after esbuild has run, from the
//   packages whose files esbuild actually bundled (its metafile's inputs under node_modules), plus node-pty, which the
//   packaged app carries beside its archive. scripts/package.mjs puts it into the bundle; Settings › About opens it.
//
// Each package is listed with its version, its licence as its package.json states it, and the licence files it ships
// (LICENSE, LICENCE, COPYING, NOTICE), read from node_modules (run `npm ci` first). Both forms end with the notices of
// what is not an npm package: Electron and Chromium, the keeper's Node.js, elkjs's source, and the licences of the
// repositories the bundled marks of hosts and providers come from (packaging/licenses/).

import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LICENCE_FILE = /^(licen[cs]e|copying|notice)([-._][^/]*)?$/i;

/** The licence of a package.json, in the forms npm has used over time. */
function licenceOf(meta) {
  if (typeof meta.license === 'string') return meta.license;
  if (meta.license && typeof meta.license.type === 'string') return meta.license.type;
  if (Array.isArray(meta.licenses)) return meta.licenses.map((l) => (typeof l === 'string' ? l : l.type)).join(' OR ');
  return 'UNKNOWN';
}

/** The licence files at the top of a package's folder, sorted by name. */
function licenceFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => LICENCE_FILE.test(name) && statSync(path.join(dir, name)).isFile())
    .sort()
    .map((name) => ({ name, text: readFileSync(path.join(dir, name), 'utf8').replace(/\r\n?/g, '\n').trimEnd() }));
}

/** A fence longer than any run of backticks in the text, so that a licence cannot close it. */
function fence(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/** What a package folder (relative to the root, `node_modules/…`) says of itself. */
function describe(root, rel, fallback = {}) {
  const dir = path.join(root, rel);
  const installed = existsSync(path.join(dir, 'package.json'));
  const meta = installed ? JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) : {};
  const files = licenceFiles(dir);
  let licence = installed ? licenceOf(meta) : (fallback.license ?? 'UNKNOWN');
  // A package.json without a licence field whose licence file is plainly MIT's (khroma): say so, and where it is stated.
  if (licence === 'UNKNOWN' && files.some((f) => /^(the )?mit license/i.test(f.text))) licence = 'MIT (stated in its licence file)';
  const repo = typeof meta.repository === 'string' ? meta.repository : meta.repository?.url;
  return {
    name: meta.name ?? fallback.name ?? rel.slice(rel.lastIndexOf('node_modules/') + 'node_modules/'.length),
    version: meta.version ?? fallback.version ?? '?',
    licence,
    home: typeof meta.homepage === 'string' ? meta.homepage : typeof repo === 'string' ? repo.replace(/^git\+/, '').replace(/\.git$/, '') : undefined,
    files,
    installed,
  };
}

/** Sorted, one entry per name and version. */
function unique(list) {
  const seen = new Map();
  for (const p of list) if (!seen.has(`${p.name}@${p.version}`)) seen.set(`${p.name}@${p.version}`, p);
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en'));
}

/** Every production package package-lock.json installs. */
export function packagesFromLock(root) {
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const list = [];
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (key === '' || !key.includes('node_modules/')) continue;
    if (entry.dev || entry.devOptional || entry.link) continue;
    list.push(describe(root, key, { name: entry.name, version: entry.version, license: entry.license }));
  }
  return unique(list);
}

/**
 * The packages that files under node_modules belong to (esbuild's metafile inputs, relative to `cwd`), plus the
 * package folders named in `extra` (`node_modules/node-pty`).
 */
export function packagesFromFiles(root, files, { cwd = root, extra = [] } = {}) {
  const dirs = new Set(extra);
  // esbuild names a file by its real path: where node_modules is a link (a worktree's to the main checkout), a file
  // under it lies outside `root` and is read from the folder the link points into.
  const modules = path.join(root, 'node_modules');
  const linkedFrom = existsSync(modules) ? path.dirname(realpathSync(modules)) : root;
  for (const file of files) {
    const abs = path.resolve(cwd, file);
    let rel = path.relative(root, abs).split(path.sep).join('/');
    if (rel.startsWith('..') && linkedFrom !== root) rel = path.relative(linkedFrom, abs).split(path.sep).join('/');
    const at = rel.lastIndexOf('node_modules/');
    if (at < 0 || rel.startsWith('..')) continue;
    const rest = rel.slice(at + 'node_modules/'.length).split('/');
    const name = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
    dirs.add(`${rel.slice(0, at)}node_modules/${name}`);
  }
  return unique([...dirs].map((dir) => describe(root, dir)));
}

/** The licence texts of the repositories the bundled marks come from (assets/hosts, assets/providers). */
const ARTWORK = [
  { file: 'packaging/licenses/t3code.LICENSE.txt', what: 'T3 Code (github.com/pingdotgg/t3code), MIT', marks: '`assets/hosts/t3.png`, and `assets/providers/claude.svg`, `openai.svg`, `cursor.svg`, `grok.svg`, `kiro.svg`, `antigravity.png` (path data or bytes from its source)' },
  { file: 'packaging/licenses/orca.LICENSE.txt', what: 'Orca (github.com/stablyai/orca), MIT', marks: '`assets/hosts/orca.png` and `assets/providers/gemini.png`' },
  { file: 'packaging/licenses/paseo.LICENSE.txt', what: 'Paseo (github.com/getpaseo/paseo), Apache License 2.0; the repository has no NOTICE file', marks: '`assets/providers/opencode.svg`, `copilot.svg`, `amp.svg` (unchanged)' },
];

/**
 * The whole notices file. `scope` is 'repo' (the lockfile's production packages) or 'app' (what a build bundled).
 */
export function renderNotices(root, packages, scope) {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const node = JSON.parse(readFileSync(path.join(root, 'packaging/node.json'), 'utf8'));
  const electron = pkg.devDependencies?.electron ?? '';
  const elk = packages.find((p) => p.name === 'elkjs');
  const lines = ['# Third-party notices', ''];
  lines.push(
    `Mozel is released under the ${pkg.license} License (\`LICENSE\`). It includes or links the third-party software below,`,
    'each under its own licence.',
    '',
  );
  if (scope === 'app')
    lines.push(
      'This copy was written when this build was made (`scripts/build.mjs`): it lists every npm package whose code the',
      'build bundled, and node-pty, which the app carries beside its archive.',
      '',
    );
  else
    lines.push(
      'This file is generated by `node scripts/third-party-notices.mjs` from `package-lock.json` and the installed',
      '`node_modules`; do not edit it by hand. It lists every production dependency (what `npm ci --omit=dev` installs);',
      'a build ships its own copy, written from what esbuild actually bundled (a subset of this list). Development tools',
      '(TypeScript, esbuild, ESLint, Playwright, the Electron npm package, wrangler) are not part of the app.',
      '',
    );
  lines.push('## Not npm packages', '');
  lines.push(
    `- **Electron and Chromium.** Mozel runs on Electron ${electron} (MIT), which contains Chromium and its third-party`,
    "  components under BSD-style and many other licences. Their notices are Electron's `LICENSE` and",
    '  `LICENSES.chromium.html`. A packaged Mozel carries both, as `LICENSE.electron.txt` and `LICENSES.chromium.html`,',
    '  beside its own `LICENSE.txt` and this file: in `Mozel.app/Contents/Resources/` on macOS, next to the executable on',
    '  Windows and Linux.',
    `- **Node.js.** On macOS the app includes a helper (the keeper) built as a single executable from the official`,
    `  Node.js ${node.version} binary (MIT, with bundled components under their own licences). Its \`LICENSE\`, which carries`,
    '  those notices, ships as `Mozel.app/Contents/Resources/LICENSE.node.txt`.',
  );
  if (elk)
    lines.push(
      `- **elkjs ${elk.version}** (Eclipse Public License 2.0, through mermaid) is bundled unmodified into the diagram page`,
      `  (\`dist/renderer/diagram.js\`). Its source code is available at https://github.com/kieler/elkjs and as the npm`,
      `  package \`elkjs@${elk.version}\` (https://www.npmjs.com/package/elkjs). The EPL-2.0 text is under elkjs below.`,
    );
  lines.push(
    '- **Marks of hosts and providers.** The logos in `assets/hosts/` and `assets/providers/` belong to their owners and',
    "  are shown only to name the program or model they stand for; Mozel's MIT License does not cover them. They come",
    '  from the repositories whose licences are reproduced at the end of this file; `assets/hosts/NOTICE.md` and',
    '  `assets/providers/NOTICE.md` say which file comes from where.',
    '',
  );
  lines.push('## Packages', '', '| Package | Version | Licence |', '| --- | --- | --- |');
  for (const p of packages) lines.push(`| ${p.name} | ${p.version} | ${p.licence}${p.installed ? '' : ' (not installed where this file was made)'} |`);
  lines.push('', '## Licence texts of the packages', '');
  for (const p of packages) {
    lines.push(`### ${p.name}@${p.version}`, '', `Licence: ${p.licence}${p.home ? `. Source: <${p.home}>` : ''}`, '');
    if (!p.installed) lines.push('Not installed where this file was made (an optional package for another platform).', '');
    else if (p.files.length === 0) lines.push('The package ships no licence file; its package.json states the licence above.', '');
    for (const file of p.files) {
      const f = fence(file.text);
      lines.push(`\`${file.name}\`:`, '', `${f}text`, file.text, f, '');
    }
  }
  lines.push('## Licences of the repositories the bundled marks come from', '');
  for (const a of ARTWORK) {
    const text = readFileSync(path.join(root, a.file), 'utf8').replace(/\r\n?/g, '\n').trimEnd();
    const f = fence(text);
    lines.push(`### ${a.what}`, '', `For ${a.marks}.`, '', `${f}text`, text, f, '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** Writes dist/THIRD_PARTY_NOTICES.md for a build from esbuild's metafiles. Returns how many packages it names. */
export function writeAppNotices(root, metafiles, out) {
  const inputs = metafiles.flatMap((m) => Object.keys(m?.inputs ?? {}));
  const packages = packagesFromFiles(root, inputs, { cwd: process.cwd(), extra: ['node_modules/node-pty'] });
  writeFileSync(out, renderNotices(root, packages, 'app'));
  return packages.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const out = path.join(root, 'THIRD_PARTY_NOTICES.md');
  const packages = packagesFromLock(root);
  const text = renderNotices(root, packages, 'repo');
  if (process.argv.includes('--check')) {
    const current = existsSync(out) ? readFileSync(out, 'utf8') : '';
    if (current !== text) {
      console.error('THIRD_PARTY_NOTICES.md is out of date: run node scripts/third-party-notices.mjs');
      process.exit(1);
    }
    console.log(`THIRD_PARTY_NOTICES.md is up to date (${packages.length} packages)`);
  } else {
    writeFileSync(out, text);
    console.log(`wrote THIRD_PARTY_NOTICES.md: ${packages.length} packages`);
    const unknown = packages.filter((p) => p.licence === 'UNKNOWN').map((p) => `${p.name}@${p.version}`);
    if (unknown.length) console.log(`no licence stated: ${unknown.join(', ')}`);
  }
}
