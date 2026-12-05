// Captures every screen of Mozel (dark and light) with the dev smoke runner and writes
// screenshots/index.html for review. Usage: npm run build && node scripts/screens.mjs
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { lightTour, prepare, root, run, tour } from './tour.mjs';

const out = path.join(root, 'screenshots');

const captions = Object.fromEntries(tour.filter((s) => 'capture' in s).map((s) => [s.capture, s.caption]));

async function main() {
  prepare();
  await rm(out, { recursive: true, force: true });
  await mkdir(path.join(out, 'dark'), { recursive: true });
  await mkdir(path.join(out, 'light'), { recursive: true });
  const profiles = path.join(out, '.profiles');
  console.log('[screens] dark…');
  await run(tour, path.join(out, 'dark'), path.join(profiles, 'dark'));
  console.log('[screens] light…');
  await run(lightTour, path.join(out, 'light'), path.join(profiles, 'light'));
  await rm(profiles, { recursive: true, force: true });

  const names = Object.keys(captions);
  const section = (theme) =>
    names
      .map(
        (name) => `
      <figure>
        <img src="${theme}/${name}.png" alt="${name} (${theme})" loading="lazy" />
        <figcaption><b>${name}</b> — ${captions[name]}</figcaption>
      </figure>`,
      )
      .join('');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Mozel screens</title>
<style>
  :root { color-scheme: dark light; }
  body { margin: 0; font: 14px/1.5 -apple-system, system-ui, sans-serif; background: #0a0a0a; color: #d9d9d9; }
  header { padding: 28px 32px 8px; }
  h1 { margin: 0 0 6px; font-size: 22px; letter-spacing: -0.02em; color: #fff; }
  p { margin: 0; color: #8a8a8a; }
  nav { display: flex; gap: 8px; padding: 12px 32px 0; flex-wrap: wrap; }
  nav a { color: #a3a3a3; text-decoration: none; font-size: 12px; padding: 4px 9px; border: 1px solid #262626; border-radius: 6px; }
  nav a:hover { color: #fff; border-color: #4a4a4a; }
  h2 { padding: 28px 32px 0; margin: 0; font-size: 13px; letter-spacing: 0.08em; text-transform: uppercase; color: #737373; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(560px, 1fr)); gap: 20px; padding: 18px 32px 40px; }
  figure { margin: 0; background: #121212; border: 1px solid #1f1f1f; border-radius: 12px; overflow: hidden; }
  figure img { display: block; width: 100%; height: auto; background: #000; }
  figcaption { padding: 10px 14px; font-size: 12.5px; color: #a3a3a3; }
  figcaption b { color: #e6e6e6; font-weight: 600; margin-right: 6px; }
  .light figure { background: #f4f4f4; border-color: #e0e0e0; }
  .light figcaption { color: #555; } .light figcaption b { color: #111; }
</style></head>
<body>
<header><h1>Mozel — screens</h1><p>Generated ${new Date().toISOString()} by scripts/screens.mjs. Composited screenshots: web views are captured and painted into their panes.</p></header>
<nav>${names.map((n) => `<a href="#dark-${n}">${n}</a>`).join('')}</nav>
<h2>Dark</h2>
<div class="grid">${section('dark')}</div>
<h2>Light</h2>
<div class="grid light">${section('light')}</div>
<script>
  // anchors for the nav
  document.querySelectorAll('.grid:not(.light) figure').forEach((f) => { f.id = 'dark-' + f.querySelector('img').alt.split(' ')[0]; });
</script>
</body></html>`;
  await writeFile(path.join(out, 'index.html'), html);
  console.log(`[screens] wrote ${path.join(out, 'index.html')}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
