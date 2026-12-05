// Build script: bundles main, preload, and renderer with esbuild and copies static files.
// Usage: node scripts/build.mjs [--watch]
import * as esbuild from 'esbuild';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packagesFromLock, renderNotices, writeAppNotices } from './third-party-notices.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const watch = process.argv.includes('--watch');
const dist = path.join(root, 'dist');

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  sourcemap: true,
  logLevel: 'info',
  // The bundled packages' notices are not kept inside the bundles: dist/THIRD_PARTY_NOTICES.md carries every one of them in
  // full (written below from the metafiles, scripts/third-party-notices.mjs).
  legalComments: 'none',
  metafile: true,
  define: { 'process.env.NODE_ENV': JSON.stringify(watch ? 'development' : 'production') },
};

const targets = [
  {
    name: 'main',
    options: {
      ...common,
      entryPoints: [path.join(root, 'src/main/index.ts')],
      outfile: path.join(dist, 'main/index.cjs'),
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      external: ['electron', 'node-pty'],
      // electron-chrome-extensions finds its preload script from `import.meta.dirname`, which a
      // CommonJS bundle does not have (it came out undefined, and no script was ever registered).
      define: { ...common.define, 'import.meta.dirname': '__dirname' },
    },
  },
  {
    // Mozel's keeper (src/keeper, docs/decisions/0012-agent-keeper.md): plain Node and nothing but node: modules. From
    // source it is run by Electron's binary as Node; a packaged build makes it a single executable of its own.
    name: 'keeper',
    options: {
      ...common,
      entryPoints: [path.join(root, 'src/keeper/main.ts')],
      outfile: path.join(dist, 'keeper/index.cjs'),
      platform: 'node',
      format: 'cjs',
      target: 'node22',
    },
  },
  {
    name: 'preload',
    options: {
      ...common,
      entryPoints: [path.join(root, 'src/preload/chrome.ts')],
      outfile: path.join(dist, 'preload/chrome.cjs'),
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      external: ['electron'],
    },
  },
  {
    name: 'renderer',
    options: {
      ...common,
      entryPoints: [path.join(root, 'src/renderer/app.ts'), path.join(root, 'src/renderer/overlay.ts'), path.join(root, 'src/renderer/little.ts'), path.join(root, 'src/renderer/conversation-window.ts'), path.join(root, 'src/renderer/review-window.ts'), path.join(root, 'src/renderer/terminal-window.ts'), path.join(root, 'src/renderer/ask.ts'), path.join(root, 'src/renderer/fill.ts'), path.join(root, 'src/renderer/picker.ts'), path.join(root, 'src/renderer/diagram.ts'), path.join(root, 'src/renderer/float.ts'), path.join(root, 'src/renderer/swipe-cue.ts'), path.join(root, 'src/renderer/agent-layer.ts')],
      outdir: path.join(dist, 'renderer'),
      platform: 'browser',
      format: 'esm',
      target: 'chrome140',
      // Pictures a script imports (the provider marks, assets/providers/) are taken in as data addresses: the chrome's
      // CSP lets `data:` pictures in, and nothing is fetched.
      loader: { '.woff2': 'file', '.svg': 'dataurl', '.png': 'dataurl' },
    },
  },
];

async function copyStatic() {
  await mkdir(path.join(dist, 'renderer'), { recursive: true });
  await cp(path.join(root, 'src/renderer/index.html'), path.join(dist, 'renderer/index.html'));
  await cp(path.join(root, 'src/renderer/overlay.html'), path.join(dist, 'renderer/overlay.html'));
  await cp(path.join(root, 'src/renderer/little.html'), path.join(dist, 'renderer/little.html'));
  // A conversation, a task's review and a terminal in windows of their own (main/conversation-window.ts).
  await cp(path.join(root, 'src/renderer/conversation.html'), path.join(dist, 'renderer/conversation.html'));
  await cp(path.join(root, 'src/renderer/review.html'), path.join(dist, 'renderer/review.html'));
  await cp(path.join(root, 'src/renderer/terminal.html'), path.join(dist, 'renderer/terminal.html'));
  await cp(path.join(root, 'src/renderer/ask.html'), path.join(dist, 'renderer/ask.html'));
  // The list under a page's login or card field (main/fill-view.ts).
  await cp(path.join(root, 'src/renderer/fill.html'), path.join(dist, 'renderer/fill.html'));
  // What of a page goes to which conversation (main/send-picker.ts).
  await cp(path.join(root, 'src/renderer/picker.html'), path.join(dist, 'renderer/picker.html'));
  // The page that draws Mermaid diagrams in a hidden window of its own (main/diagrams.ts); never the chrome page's.
  await cp(path.join(root, 'src/renderer/diagram.html'), path.join(dist, 'renderer/diagram.html'));
  // A field over any app (main/float.ts): a chrome page in a small window of its own.
  await cp(path.join(root, 'src/renderer/float.html'), path.join(dist, 'renderer/float.html'));
  // The cue of a page swipe (main/swipe-cue.ts): a page of its own in a small view over the page, with no bridge.
  await cp(path.join(root, 'src/renderer/swipe-cue.html'), path.join(dist, 'renderer/swipe-cue.html'));
  // The agent's cursor (main/agent-layer.ts): a page of its own in a view over a page an agent drives, with no bridge.
  await cp(path.join(root, 'src/renderer/agent-layer.html'), path.join(dist, 'renderer/agent-layer.html'));
  // The script electron-chrome-extensions puts into extensions' pages and workers. Electron runs such a
  // script in every frame and every service worker of the session, and the package's own wakes up in
  // every service worker, also a web site's, where it leaves the way to its channel behind (measured:
  // `electron` with five functions; its attempt to take it away again does nothing). So Mozel registers
  // this copy in its place (main/extension-api.ts): the same script, behind a look at whose world it is.
  // The package looks for its own in node_modules first and beside the main bundle second, by this name.
  await mkdir(path.join(dist, 'main'), { recursive: true });
  const theirs = await readFile(path.join(root, 'node_modules/electron-chrome-extensions/dist/chrome-extension-api.preload.js'), 'utf8');
  await writeFile(
    path.join(dist, 'main/chrome-extension-api.preload.js'),
    [
      "// electron-chrome-extensions' preload script (MIT), kept to extensions by Mozel: scripts/build.mjs.",
      '(() => {',
      "  let where = '';",
      '  try {',
      "    where = process.type === 'service-worker' ? String(require('electron').contextBridge.executeInMainWorld({ func: () => globalThis.location.href })) : String(globalThis.location.href);",
      '  } catch {',
      "    where = '';",
      '  }',
      "  if (!where.startsWith('chrome-extension://')) return;",
      theirs,
      '})();',
      '',
    ].join('\n'),
  );
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  await writeFile(
    path.join(dist, 'build-info.json'),
    JSON.stringify({ version: pkg.version, builtAt: new Date().toISOString() }, null, 2),
  );
}

if (watch) {
  const contexts = await Promise.all(targets.map((t) => esbuild.context(t.options)));
  await Promise.all(contexts.map((c) => c.watch()));
  await copyStatic();
  // A watch has no single result to read the bundled packages from: the notices name every production package instead.
  await writeFile(path.join(dist, 'THIRD_PARTY_NOTICES.md'), renderNotices(root, packagesFromLock(root), 'repo'));
  console.log('[build] watching…');
} else {
  const results = await Promise.all(targets.map((t) => esbuild.build(t.options)));
  await copyStatic();
  const count = writeAppNotices(root, results.map((r) => r.metafile), path.join(dist, 'THIRD_PARTY_NOTICES.md'));
  console.log(`[build] third-party notices: ${count} packages`);
  console.log('[build] done');
}
