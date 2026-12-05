// Randomised interaction test: a seeded walk through the sidebar, stage, palette and panels with
// invariants checked after every step. Opt in with MOZEL_FUZZ=1 (steps: MOZEL_FUZZ_STEPS, seed:
// MOZEL_FUZZ_SEED; MOZEL_FUZZ_VERBOSE=1 says each step as it begins). The invariants are what
// "the app froze" looks like from the outside: an exception, drag mode that never ends, a web
// pane with no visible view, or a UI that stops taking clicks.
import { expect, test, type Locator } from '@playwright/test';
import { launchMozel, menuCommand, pressInMenu, seededUserData, startServer, type App } from './helpers.ts';

const STEPS = Number(process.env['MOZEL_FUZZ_STEPS'] ?? 250);
const SEED = Number(process.env['MOZEL_FUZZ_SEED'] ?? 1);
/** MOZEL_FUZZ_LARGE=1 starts from a profile with 200 tabs (the performance-budget shape). */
const LARGE = process.env['MOZEL_FUZZ_LARGE'] === '1';

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000) / 1_000_000;
  };
}

test.skip(process.env['MOZEL_FUZZ'] !== '1', 'opt-in: MOZEL_FUZZ=1');
test.setTimeout(20 * 60_000);

test(`fuzz: ${STEPS} random interactions (seed ${SEED}) keep the app consistent`, async () => {
  const server = await startServer({
    '/': '<title>Alpha</title><h1>A</h1>',
    '/b': '<title>Beta</title><h1>B</h1>',
    '/c': '<title>Gamma</title><h1>C</h1>',
    '/d': '<title>Delta</title><h1>D</h1>',
  });
  const mozel: App = await launchMozel(LARGE ? await seededUserData([`${server.url}/`, `${server.url}/b`], 200) : undefined);
  const { chrome } = mozel;
  const rand = rng(SEED);
  const pick = <T>(arr: T[]): T | undefined => arr[Math.floor(rand() * arr.length)];
  const log: string[] = [];

  const openPage = async (path: string) => {
    await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
    const overlay = mozel.app.windows().find((w) => w.url().endsWith('/overlay.html'))!;
    await overlay.keyboard.type(`${server.url}${path}`, { delay: 2 });
    await overlay.keyboard.press('Enter');
  };
  for (const p of ['/', '/b', '/c']) await openPage(p);
  await menuCommand(mozel, 'New Terminal');
  await chrome.waitForTimeout(500);

  const visibleAt = async (loc: Locator): Promise<Locator[]> => {
    const n = await loc.count();
    const out: Locator[] = [];
    for (let i = 0; i < Math.min(n, 30); i++) {
      const el = loc.nth(i);
      if (await el.isVisible().catch(() => false)) out.push(el);
    }
    return out;
  };
  const dragSources = () =>
    visibleAt(chrome.locator('.list .item, .panes-grip, .pane-cell, .tab-group-head, .bookmarks-section .bmk, .bookmarks-section .bmk-folder, .favorites .fav, .spaces .space'));
  const dropTargets = () =>
    visibleAt(
      chrome.locator(
        '.list .item, .panes-row, .pane-cell, .tab-group-head, .group-empty, .list.pinned, .favorites, .bookmarks-head, .bookmarks-section .bmk-folder, .bookmarks-section .bmk, .bmk-empty, .spaces .space, .pane, .list:not(.pinned)',
      ),
    );

  const settle = () => chrome.waitForTimeout(120);
  const closeOverlays = async () => {
    await chrome.keyboard.press('Escape');
    await chrome.keyboard.press('Escape');
  };

  type Action = { name: string; weight: number; run: () => Promise<void> };
  const actions: Action[] = [
    {
      name: 'click row',
      weight: 10,
      run: async () => {
        const rows = await visibleAt(chrome.locator('.list .item'));
        const row = pick(rows);
        if (row) await row.click({ timeout: 2000 });
      },
    },
    {
      name: 'toggle folder/split chevron',
      weight: 6,
      run: async () => {
        const chevs = await visibleAt(chrome.locator('.tab-group-head .chev, .project-head .name, .bookmarks-head .chev'));
        const c = pick(chevs);
        if (c) await c.click({ timeout: 2000 });
      },
    },
    {
      name: 'header click (folder/split)',
      weight: 4,
      run: async () => {
        const heads = await visibleAt(chrome.locator('.tab-group-head .name, .pane-cell'));
        const hd = pick(heads);
        if (hd) await hd.click({ timeout: 2000 });
      },
    },
    {
      name: 'new folder (Escape rename)',
      weight: 2,
      run: async () => {
        if ((await chrome.locator('.list .tab-group').count()) > 3) return;
        await pressInMenu(mozel, () => mozel.chrome.locator('.space-open .newtab').click(), 'New Folder');
        await chrome.waitForTimeout(100);
        await chrome.keyboard.press('Escape');
      },
    },
    {
      name: 'drag',
      weight: 22,
      run: async () => {
        const sources = await dragSources();
        const targets = await dropTargets();
        const src = pick(sources);
        const dst = pick(targets);
        if (!src || !dst) return;
        const b = await dst.boundingBox();
        if (!b) return;
        const pos = { x: Math.max(2, Math.min(b.width - 2, rand() * b.width)), y: Math.max(2, Math.min(b.height - 2, rand() * b.height)) };
        const verbose = process.env['MOZEL_FUZZ_VERBOSE'] === '1';
        if (verbose) {
          const name = (el: Element): string => `${el.className} “${(el.textContent ?? '').trim().slice(0, 24)}”`;
          console.log(`      from ${await src.evaluate(name).catch(() => '?')} to ${await dst.evaluate(name).catch(() => '?')}`);
        }
        const gaveUp = await src.dragTo(dst, { targetPosition: pos, timeout: 3000 }).then(
          () => false,
          (err: unknown) => {
            if (verbose) console.log(`      drag gave up: ${String(err).split('\n').slice(0, 2).join(' | ')}`);
            return true;
          },
        );
        // A drag that gives up half-way leaves the pointer down inside a native drag; an app in that state cannot quit
        // (`app.close()` never returns, the main thread stuck in AppKit's `_dragUntilMouseUp`). Let go.
        if (gaveUp) await chrome.mouse.up().catch(() => undefined);
      },
    },
    {
      name: 'cancelled drag',
      weight: 3,
      run: async () => {
        const sources = await dragSources();
        const src = pick(sources);
        if (!src) return;
        const b = await src.boundingBox();
        if (!b) return;
        await chrome.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        await chrome.mouse.down();
        await chrome.mouse.move(b.x + b.width / 2 + 30, b.y + b.height / 2 + 20, { steps: 5 });
        await chrome.keyboard.press('Escape');
        await chrome.mouse.up();
      },
    },
    {
      name: 'layout preset',
      weight: 5,
      run: async () => {
        await chrome.locator('.dock button[title="Layout and scenes"]').click({ timeout: 2000 });
        const btns = await visibleAt(chrome.locator('.flyout .layout-btn'));
        const b = pick(btns);
        if (b) await b.click({ timeout: 2000 });
        await closeOverlays();
      },
    },
    {
      name: 'pane header button',
      weight: 5,
      run: async () => {
        const panes = await visibleAt(chrome.locator('.stage-bar .pane-header.multi'));
        const pane = pick(panes);
        if (!pane) return;
        await pane.hover();
        const btns = await visibleAt(pane.locator('.iconbtn:not([title^="Close"])'));
        const b = pick(btns);
        if (b) await b.click({ timeout: 2000 });
      },
    },
    {
      name: 'pane header drag',
      weight: 3,
      run: async () => {
        const heads = await visibleAt(chrome.locator('.stage-bar .split-map .map-cell'));
        const panes = await visibleAt(chrome.locator('.pane'));
        const hd = pick(heads);
        const target = pick(panes);
        if (hd && target) await hd.dragTo(target, { timeout: 3000 }).catch(() => undefined);
      },
    },
    {
      name: 'divider drag',
      weight: 4,
      run: async () => {
        const dividers = await visibleAt(chrome.locator('.divider'));
        const d = pick(dividers);
        if (!d) return;
        const b = await d.boundingBox();
        if (!b) return;
        await chrome.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        await chrome.mouse.down();
        await chrome.mouse.move(b.x + b.width / 2 + (rand() - 0.5) * 300, b.y + b.height / 2 + (rand() - 0.5) * 300, { steps: 6 });
        await chrome.mouse.up();
      },
    },
    {
      name: 'palette open/type/close',
      weight: 4,
      run: async () => {
        await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
        const overlay = mozel.app.windows().find((w) => w.url().endsWith('/overlay.html'));
        if (overlay) {
          await overlay.keyboard.type(pick(['alpha', 'split', 'bookmark', 'pin', 'scene', 'x'])!);
          await chrome.waitForTimeout(150);
          await overlay.keyboard.press('Escape');
        }
      },
    },
    {
      name: 'panel toggle',
      weight: 4,
      run: async () => {
        const title = pick(['History', 'Settings'])!;
        await chrome.locator(`.dock button[title="${title}"]`).click({ timeout: 2000 });
        await chrome.waitForTimeout(150);
        if (title.startsWith('Settings')) {
          const navs = await visibleAt(chrome.locator('.settings-nav .nav-item'));
          const nv = pick(navs);
          if (nv) await nv.click({ timeout: 2000 });
        }
        await chrome.keyboard.press('Escape');
      },
    },
    {
      name: 'rename then escape/enter',
      weight: 3,
      run: async () => {
        const names = await visibleAt(chrome.locator('.tab-group-head .name'));
        const nm = pick(names);
        if (!nm) return;
        await nm.dblclick({ timeout: 2000 });
        await chrome.waitForTimeout(80);
        await chrome.keyboard.type('N');
        await chrome.keyboard.press(rand() < 0.5 ? 'Enter' : 'Escape');
      },
    },
    {
      name: 'open page',
      weight: 3,
      run: async () => {
        if ((await chrome.locator('.list .item').count()) > 12) return;
        await openPage(pick(['/', '/b', '/c', '/d'])!);
      },
    },
    {
      name: 'close row',
      weight: 2,
      run: async () => {
        if ((await chrome.locator('.list .item').count()) < 4) return;
        const rows = await visibleAt(chrome.locator('.list .item'));
        const row = pick(rows);
        if (!row) return;
        await row.hover();
        await row.locator('.close').click({ timeout: 2000 }).catch(() => undefined);
      },
    },
    {
      name: 'bookmark via drop',
      weight: 2,
      run: async () => {
        const rows = await visibleAt(chrome.locator('.list .item'));
        const row = pick(rows);
        const head = chrome.locator('.bookmarks-head');
        if (row && (await head.isVisible())) await row.dragTo(head, { timeout: 3000 }).catch(() => undefined);
      },
    },
    {
      name: 'space switch / add',
      weight: 2,
      run: async () => {
        const spaces = await visibleAt(chrome.locator('.spaces .space'));
        if (spaces.length < 2 && rand() < 0.5) await chrome.locator('.fleet .add').click({ timeout: 2000 });
        else {
          const sp = pick(spaces);
          if (sp) await sp.click({ timeout: 2000 });
        }
      },
    },
  ];
  const total = actions.reduce((s, a) => s + a.weight, 0);
  const choose = (): Action => {
    let r = rand() * total;
    for (const a of actions) {
      r -= a.weight;
      if (r <= 0) return a;
    }
    return actions[0]!;
  };

  // Every question is answered with its deed as soon as it is up (the last button of the card).
  await mozel.ask.evaluate(() => {
    setInterval(() => {
      const deed = document.querySelector<HTMLElement>('.card .actions button:last-child');
      if (!deed) return;
      console.log(`answered: ${document.querySelector('.card .title')?.textContent ?? ''}`);
      deed.click();
    }, 60);
  });
  if (process.env['MOZEL_FUZZ_VERBOSE'] === '1') mozel.ask.on('console', (message) => console.log(`${new Date().toISOString().slice(11, 19)}    ${message.text()}`));

  const check = async (step: number, name: string) => {
    const errors = mozel.errors();
    expect(errors, `after step ${step} (${name}):\n${errors.join('\n')}\n--- log ---\n${log.slice(-15).join('\n')}`).toEqual([]);
    // Drag mode must end on its own.
    await expect(chrome.locator('.stage'), `drag mode stuck after step ${step} (${name})\n${log.slice(-15).join('\n')}`).not.toHaveClass(/dragging/, { timeout: 3000 });
    // No panel open and web panes present → at least one native view visible.
    const panelOpen = (await chrome.locator('.panel-layer').count()) > 0 && (await chrome.locator('.panel-layer').isVisible());
    const webPanes = await chrome.locator('.pane[data-kind="web"]:not(:has(.state[data-key="popped"]))').count();
    if (!panelOpen && webPanes > 0) {
      await expect
        .poll(() => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.contentView.children.filter((v) => v.getVisible()).length ?? 0), {
          message: `no visible web view after step ${step} (${name})\n${log.slice(-15).join('\n')}`,
          timeout: 3000,
        })
        .toBeGreaterThan(0);
    }
    // The chrome still takes clicks: the New Tab button opens and Escape closes the palette.
    if (step % 25 === 0) {
      await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
      await chrome.keyboard.press('Escape');
    }
  };

  for (let step = 1; step <= STEPS; step++) {
    const action = choose();
    log.push(`${step}: ${action.name}`);
    // MOZEL_FUZZ_VERBOSE=1 says each step as it begins: a walk that stalls shows where.
    if (process.env['MOZEL_FUZZ_VERBOSE'] === '1') console.log(`${new Date().toISOString().slice(11, 19)} ${step}: ${action.name}`);
    try {
      await action.run();
    } catch (err) {
      log.push(`   ! ${String(err).split('\n')[0]}`);
    }
    await settle();
    await check(step, action.name);
  }
  // Final: the whole walk left the UI responsive and clean.
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
  console.log(`fuzz ok: ${STEPS} steps, seed ${SEED}`);
});
