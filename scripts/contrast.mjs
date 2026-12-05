// Contrast audit of the whole chrome, in both palettes: walks the same tour as the screenshot
// script and, wherever that one takes a picture, measures every visible text against the surface
// behind it (src/main/audit.ts). Prints what is below WCAG AA and exits 1 when anything is.
// Usage: npm run build && node scripts/contrast.mjs   (opens the app twice; do not run with e2e)
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { lightTour, prepare, root, run, tour } from './tour.mjs';

const out = path.join(root, 'test-results', 'contrast');
const audits = (steps) => steps.map((step) => ('capture' in step ? { audit: step.capture } : step));

async function collect(dir) {
  const rows = [];
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.contrast.json')).sort()) {
    const scene = file.replace('.contrast.json', '');
    for (const finding of JSON.parse(await readFile(path.join(dir, file), 'utf8'))) rows.push({ scene, ...finding });
  }
  return rows;
}

async function main() {
  prepare();
  await rm(out, { recursive: true, force: true });
  let failed = 0;
  for (const [theme, steps] of [['midnight', tour], ['sunny', lightTour]]) {
    const dir = path.join(out, theme);
    await mkdir(dir, { recursive: true });
    console.log(`[contrast] ${theme}…`);
    await run(audits(steps), dir, path.join(out, '.profiles', theme));
    const rows = await collect(dir);
    // The same text on the same colours shows up in many scenes: report it once, with its scenes.
    const unique = new Map();
    for (const row of rows) {
      const key = `${row.page}|${row.where}|${row.fg}|${row.bg}`;
      const entry = unique.get(key) ?? { ...row, scenes: [] };
      if (!entry.scenes.includes(row.scene)) entry.scenes.push(row.scene);
      unique.set(key, entry);
    }
    const list = [...unique.values()].sort((a, b) => a.ratio - b.ratio);
    failed += list.length;
    console.log(`[contrast] ${theme}: ${list.length === 0 ? 'every text clears AA' : `${list.length} below AA`}`);
    for (const f of list) {
      console.log(`  ${f.ratio.toFixed(2)} (needs ${f.need})  ${f.fg} on ${f.bg}  ${f.kind} ${JSON.stringify(f.text)}  ${f.size}px`);
      console.log(`        ${f.page}: ${f.where}  [${f.scenes.slice(0, 4).join(', ')}${f.scenes.length > 4 ? ', …' : ''}]`);
    }
  }
  await rm(path.join(out, '.profiles'), { recursive: true, force: true });
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
