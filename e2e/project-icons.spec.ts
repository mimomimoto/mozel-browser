// A project's icon: chosen from the spaces' list, a glyph of one's own, or a picture the user
// gives (main's own dialog, or a file dropped on the icons), from the project's menu (Change Icon…) or the sign at the
// head of its overview. It belongs to the project's folder and is drawn wherever one project is: the sidebar's head,
// the overview's head, the send picker. A picture is read in main, cut to its centred square, made 128 pixels
// a side and kept as a PNG of Mozel's; the page is given a data: address and can name no path. Four projects, each
// with one conversation (a thread of T3 Code's, on the stand-in for its server), and a page of
// this test's own for the send picker.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { t3Monogram } from '../src/shared/t3-shell.ts';
import { launchMozel, pairT3, startServer, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let server: Awaited<ReturnType<typeof startServer>>;
let address = '';
let pageId = '';
const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-project-icons-')));
const NAMES = ['atlas', 'borealis', 'cobalt', 'dune'] as const;
/** What a project of T3's wears without an icon of its own: T3's two letters. */
const mono = (name: string) => ({ mark: 'glyph', text: t3Monogram(name) });
/** The same, as main lists it: worn from T3, none of the user's own. */
const monoMark = (name: string) => ({ glyph: t3Monogram(name), from: 't3' });
const folderOf = (name: string): string => path.join(base, name);
const groups: Record<string, string> = {};
const errors: string[] = [];

const launch = () => launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
/** What a call answers, or the words it was refused with. */
const outcome = (c: string, p?: unknown) =>
  mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl).then((answer) => ({ answer }), (error: unknown) => ({ refused: String(error) })), [c, p] as const);
type Snap = { activeSpaceId: string; spaces: Array<{ id: string; private: boolean; groups: Array<{ id: string; name: string; root: string | null }> }> };
const snap = async () => (await bridge('state:get')) as Snap;
const icons = async () => (await bridge('project-icon:list')) as Record<string, { icon?: string; glyph?: string; image?: string; id?: string }>;
/** What a project's head in the sidebar shows: the kind of mark (cube, icon:<id>, glyph, picture) and its text. */
// A project's head stands in the right sidebar; a plain folder's in the left list.
const headMark = (name: string) =>
  mozel.chrome.evaluate((id) => {
    const mark = document.querySelector(`.sidebar-right .tab-group[data-group="${id}"] > .tab-group-head .ico > [data-project-mark]`);
    return mark ? { mark: (mark as HTMLElement).dataset['projectMark'] ?? '', text: mark.textContent ?? '' } : null;
  }, groups[name]!);
const head = (name: string) => mozel.chrome.locator(`.sidebar-right .tab-group[data-group="${groups[name]!}"] > .tab-group-head`);
const icons_ = () => mozel.chrome.locator('.sip.sip-project');
/** Native menus are kept by the test instead of shown. */
const keepMenus = () =>
  mozel.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __menu?: Electron.Menu };
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      g.__menu = this;
    };
  });
const menuItems = () => mozel.app.evaluate(() => ((globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items ?? []).map((item) => ({ label: item.type === 'separator' ? '—' : item.label, enabled: item.enabled })));
const forgetMenu = () => mozel.app.evaluate(() => delete (globalThis as unknown as { __menu?: unknown }).__menu);
const press = (label: string) =>
  mozel.app.evaluate((_electron, wanted) => {
    const item = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((one) => one.label === wanted);
    if (!item) throw new Error(`no menu entry ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
/** The project's menu, as a right press on its head opens it. */
const menuOf = async (name: string) => {
  await forgetMenu();
  await head(name).locator('.name').click({ button: 'right' });
  await expect.poll(async () => (await menuItems()).length).toBeGreaterThan(0);
  return menuItems();
};
const openIcons = async (name: string) => {
  const items = await menuOf(name);
  expect(items.map((item) => item.label)).toContain('Change Icon…');
  await press('Change Icon…');
  await expect(icons_()).toBeVisible();
  await expect(icons_()).toHaveAttribute('aria-label', `Icon of ${name}`);
};
/** Main's open dialog answers with this file, and keeps what it was asked. */
const dialogGives = (file: string) =>
  mozel.app.evaluate(({ dialog }, picked) => {
    const g = globalThis as unknown as { __asked?: unknown[] };
    g.__asked = [];
    const stub = (...args: unknown[]) => {
      g.__asked!.push(args.at(-1));
      return Promise.resolve({ canceled: false, filePaths: [picked] });
    };
    (dialog as unknown as { showOpenDialog: typeof stub }).showOpenDialog = stub;
  }, file);
const dialogAsked = () => mozel.app.evaluate(() => (globalThis as unknown as { __asked?: unknown[] }).__asked ?? []);
/** Fires an application-menu item by label (its accelerator cannot be sent from here). */
const menu = (label: string) =>
  mozel.app.evaluate(({ Menu }, wanted) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
      for (const item of items) {
        if (item.label === wanted) return item;
        const inner = item.submenu ? find(item.submenu.items) : null;
        if (inner) return inner;
      }
      return null;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) throw new Error(`no menu item ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
/** A picture drawn in the page (thirds across: red, green, blue), written to a file of this test's. */
const drawn = async (file: string, type: string, width: number, height: number): Promise<string> => {
  const bytes = await mozel.chrome.evaluate(
    async ([kind, w, hgt]) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = hgt;
      const g = canvas.getContext('2d')!;
      ['#ff0000', '#00ff00', '#0000ff'].forEach((colour, i) => {
        g.fillStyle = colour;
        g.fillRect(Math.round((i * w) / 3), 0, Math.ceil(w / 3), hgt);
      });
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((made) => resolve(made!), kind, 0.95));
      return [...new Uint8Array(await blob.arrayBuffer())];
    },
    [type, width, height] as const,
  );
  const target = path.join(base, file);
  writeFileSync(target, Buffer.from(bytes));
  return target;
};
/** A file dropped on the project's icons, as Finder drops one: a File backed by the disk (from a file input). */
const dropOnIcons = async (file: string) => {
  await mozel.chrome.evaluate(() => {
    document.querySelector('#e2e-file')?.remove();
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'e2e-file';
    input.style.display = 'none';
    document.body.append(input);
  });
  await mozel.chrome.locator('#e2e-file').setInputFiles(file);
  return mozel.chrome.evaluate(() => {
    const zone = document.querySelector<HTMLElement>('.sip.sip-project')!;
    const data = new DataTransfer();
    data.items.add(document.querySelector<HTMLInputElement>('#e2e-file')!.files![0]!);
    const at = (type: string) => zone.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
    at('dragenter');
    at('dragover');
    const ringed = zone.classList.contains('dropping');
    at('drop');
    return { ringed, after: zone.classList.contains('dropping') };
  });
};
/** The colours at the corners and the middle of a drawn picture, read from the page (it must be allowed to show). */
const pictureColours = (selector: string) =>
  mozel.chrome.evaluate(async (sel) => {
    const img = document.querySelector<HTMLImageElement>(sel)!;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const g = canvas.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const n = img.naturalWidth - 1;
    const at = (x: number, y: number) => {
      const [r, gr, b] = g.getImageData(x, y, 1, 1).data;
      return r! > 200 && gr! < 60 && b! < 60 ? 'red' : gr! > 200 && r! < 60 && b! < 60 ? 'green' : b! > 200 && r! < 60 && gr! < 60 ? 'blue' : `${r},${gr},${b}`;
    };
    return { src: img.src.slice(0, 22), width: img.naturalWidth, height: img.naturalHeight, colours: [at(1, 1), at(n - 1, 1), at(1, n - 1), at(n - 1, n - 1), at(n >> 1, n >> 1)] };
  }, selector);
const kept = () => readdirSync(path.join(base, 'profile', 'project-icons')).filter((name) => !name.startsWith('.')).sort();
/** The overview of a project (each project's is a tab of its own: the others are parked, not gone). */
const pj = (name: string) => mozel.chrome.locator('.pj-home').filter({ has: mozel.chrome.locator('.pj-title', { hasText: new RegExp(`^${name}$`) }) });
/** The overview of a project, in front; its sign. */
const overview = async (name: string) => {
  await bridge('project:page', { groupId: groups[name]!, page: 'home' });
  const sign = pj(name).locator('.pj-head .pj-icon');
  await expect(sign).toBeVisible();
  return sign;
};
// The send picker, opened from the page's bar (e2e/send-picker.spec.ts).
let watched: Page | null = null;
const pickerPage = (): Page => {
  const own = mozel.app.windows().find((candidate) => candidate.url().endsWith('/picker.html'))!;
  if (own && own !== watched) {
    watched = own;
    own.on('pageerror', (err) => errors.push(`picker: ${err.message}`));
    own.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`picker console: ${msg.text()}`);
    });
  }
  return own;
};
const pickerUp = () =>
  mozel.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!;
    return win.contentView.children.some((one) => (one as Electron.WebContentsView).webContents?.getURL().endsWith('/picker.html') && one.getVisible());
  });
/** The marks of the picker's project heads, by name. */
const pickerMarks = async (): Promise<Record<string, string>> => {
  await bridge('item:activate', { itemId: pageId });
  await mozel.chrome.locator('.stage-bar .pane-header[data-kind="web"] .pane-tools .agent-tool').click();
  await expect.poll(pickerUp).toBe(true);
  await expect(pickerPage().locator('.pk-card')).toBeVisible();
  const marks = await pickerPage().evaluate(() => Object.fromEntries([...document.querySelectorAll('.pk-head')].map((one) => [one.querySelector('.pk-name')?.textContent ?? '', one.querySelector<HTMLElement>('.pk-ico [data-project-mark]')?.dataset['projectMark'] ?? 'none'])));
  await pickerPage().keyboard.press('Escape');
  await expect.poll(pickerUp).toBe(false);
  return marks;
};

test.beforeAll(async () => {
  test.setTimeout(240_000);
  server = await startServer({ '/': '<!doctype html><title>Front</title><body><h1>Front</h1></body>' });
  // T3's server, with no threads and the four projects.
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5, empty: true });
  for (const name of NAMES) {
    mkdirSync(folderOf(name), { recursive: true });
    fake.addProjectElsewhere({ title: name, root: folderOf(name) });
  }
  mozel = await launch();
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  await pairT3(mozel, fake, NAMES.map(folderOf));
  for (const name of NAMES) {
    fake.nextAnswer(`${name}.`);
    const { taskId } = (await bridge('task:create', { prompt: `say ${name}.`, presetId: 'claude', cwd: folderOf(name), isolation: 'local', start: { access: 'supervised' } })) as { taskId: string };
    await expect.poll(async () => ((await bridge('agent:list')) as Array<{ id: string; lastSaid: string }>).find((thread) => thread.id === taskId)?.lastSaid, { timeout: 30_000 }).toBe(`${name}.`);
  }
  await expect
    .poll(async () => ((await bridge('agent:list')) as Array<{ lastSaid: string }>).filter((thread) => /^(atlas|borealis|cobalt|dune)\.$/.test(thread.lastSaid)).length, { timeout: 90_000 })
    .toBe(4);
  for (const group of (await snap()).spaces[0]!.groups) if (group.root) groups[group.name] = group.id;
  expect(Object.keys(groups).sort()).toEqual([...NAMES]);
  address = `${server.url}/`;
  pageId = ((await bridge('item:open-url', { input: address, background: false })) as { itemId: string }).itemId;
  await expect.poll(() => mozel.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().some((c) => c.getURL() === url && !c.isLoading()), address)).toBe(true);
  await keepMenus();
  await mozel.chrome.mouse.move(900, 400);
});

test.afterAll(async () => {
  const all = [...(mozel?.errors() ?? []), ...errors];
  await mozel?.close();
  await fake?.stop();
  await server?.close();
  expect(all, all.join('\n')).toEqual([]);
});

test('Change Icon… in a project’s menu: a ready-made icon, worn by its head, its overview’s head and the send picker’s row', async () => {
  for (const name of NAMES) expect(await headMark(name), name).toEqual(mono(name));
  // After Rename…, for a project only (a plain folder has none).
  const items = await menuOf('borealis');
  // (Move Up and Move Down lead it where its host lists more than one project.)
  const labels = items.map((item) => item.label);
  const lead = labels[0] === 'Move Up' ? 3 : 0;
  expect(labels.slice(0, lead)).toEqual(lead ? ['Move Up', 'Move Down', '—'] : []);
  expect(labels.slice(lead, lead + 5)).toEqual(['Focus on This Project', '—', 'Rename…', 'Change Icon…', 'New Tab in Folder']);
  expect(items.find((item) => item.label === 'Change Icon…')!.enabled).toBe(true);
  const { groupId: plain } = (await bridge('group:create', { itemId: ((await bridge('item:create', { kind: 'web', url: `${server.url}/?plain`, background: true })) as { itemId: string }).itemId, name: 'Reading' })) as { groupId: string };
  await forgetMenu();
  await mozel.chrome.locator(`.space-open .tab-group[data-group="${plain}"] > .tab-group-head .name`).click({ button: 'right' });
  await expect.poll(async () => (await menuItems()).length).toBeGreaterThan(0);
  expect((await menuItems()).map((item) => item.label)).not.toContain('Change Icon…');
  // (A folder of the user's own has a colour of its own instead.)
  expect((await menuItems()).map((item) => item.label)).toContain('Change Colour…');
  // The icons: the list, the cube (Reset), Upload Image…, a field of one's own; the keyboard on the first icon.
  await openIcons('borealis');
  await expect(icons_().locator('.sip-tile[data-icon]')).toHaveCount(32);
  await expect(icons_().locator('.sip-none')).toHaveAttribute('aria-label', 'Reset');
  // Reset is pressed and the field of one's own empty: T3's letters are worn from T3, none of the user's own (the picker
  // must not take them for the user's glyph).
  await expect(icons_().locator('.sip-none')).toHaveAttribute('aria-pressed', 'true');
  await expect(icons_().locator('.sip-own')).toHaveValue('');
  await expect(icons_().locator('.sip-pic')).toHaveAttribute('title', 'Upload Image…');
  await expect(icons_().locator('.sip-own')).toBeVisible();
  await expect(icons_().locator('.sip-tile[data-icon="home"]')).toBeFocused();
  await icons_().locator('.sip-tile[data-icon="flask"]').click();
  await expect(icons_()).toHaveCount(0);
  await expect.poll(() => headMark('borealis')).toEqual({ mark: 'icon:flask', text: '' });
  // (T3's recorded project, archived by `pairT3`, keeps its letters for the right sidebar's Archived.)
  expect(await icons()).toEqual({ [folderOf('atlas')]: monoMark('atlas'), [folderOf('borealis')]: { icon: 'flask' }, [folderOf('cobalt')]: monoMark('cobalt'), [folderOf('dune')]: monoMark('dune'), [fake.projectRoot]: monoMark('proj') });
  // An icon given in T3's own client does not cover the one set here; dune, with none of the user's,
  // wears T3's.
  fake.iconElsewhere(folderOf('borealis'), { kind: 'lucide', name: 'rocket', color: 'blue' });
  fake.iconElsewhere(folderOf('dune'), { kind: 'lucide', name: 'rocket', color: 'blue' });
  await expect.poll(async () => (await icons())[folderOf('dune')]).not.toEqual(monoMark('dune'));
  expect((await icons())[folderOf('borealis')]).toEqual({ icon: 'flask' });
  await expect.poll(() => headMark('borealis')).toEqual({ mark: 'icon:flask', text: '' });
  fake.iconElsewhere(folderOf('dune'), null);
  await expect.poll(async () => (await icons())[folderOf('dune')]).toEqual(monoMark('dune'));
  // Decorative: the head's name is the project's.
  await expect(head('borealis').locator('.ico > svg')).toHaveAttribute('aria-hidden', 'true');
  // Its overview's head, a button that opens the same icons; the heading is still the project's name.
  const sign = await overview('borealis');
  await expect(sign.locator('[data-project-mark]')).toHaveAttribute('data-project-mark', 'icon:flask');
  await expect(sign).toHaveAttribute('aria-label', 'Change Icon…');
  await expect(pj('borealis').locator('.pj-title')).toHaveText('borealis');
  // The send picker's project rows: borealis wears it, the others T3's letters.
  expect(await pickerMarks()).toEqual({ atlas: 'glyph', borealis: 'icon:flask', cobalt: 'glyph', dune: 'glyph' });
});

test('a glyph of one’s own, from the overview’s sign: sent with Return; the keyboard comes back to the sign', async () => {
  const sign = await overview('cobalt');
  await sign.click();
  await expect(icons_()).toBeVisible();
  await expect(icons_()).toHaveAttribute('aria-label', 'Icon of cobalt');
  const field = icons_().locator('.sip-own');
  await field.click();
  await mozel.chrome.keyboard.insertText('🦊');
  // Not sent while it is typed (a picture is not given up for a word half typed)…
  await expect.poll(() => headMark('cobalt')).toEqual(mono('cobalt'));
  await mozel.chrome.keyboard.press('Enter');
  await expect(icons_()).toHaveCount(0);
  await expect.poll(() => headMark('cobalt')).toEqual({ mark: 'glyph', text: '🦊' });
  await expect(pj('cobalt').locator('.pj-head .pj-icon')).toBeFocused();
  await expect(pj('cobalt').locator('.pj-head .pj-icon [data-project-mark]')).toHaveText('🦊');
  // …and Escape drops what was typed.
  await pj('cobalt').locator('.pj-head .pj-icon').click();
  await icons_().locator('.sip-own').fill('X');
  await mozel.chrome.keyboard.press('Escape');
  await expect(icons_()).toHaveCount(0);
  expect((await icons())[folderOf('cobalt')]).toEqual({ glyph: '🦊' });
});

test('Upload Image…: main’s dialog, pictures only; the picture is read in main, cut to its centred square, 128 pixels, a PNG under an id', async () => {
  const wide = await drawn('wide holiday.png', 'image/png', 300, 100);
  await dialogGives(wide);
  await openIcons('dune');
  await icons_().locator('.sip-pic').click();
  await expect(icons_()).toHaveCount(0);
  await expect.poll(async () => (await headMark('dune'))?.mark).toBe('picture');
  const asked = (await dialogAsked()) as Array<{ properties: string[]; filters: Array<{ extensions: string[] }> }>;
  expect(asked).toHaveLength(1);
  expect(asked[0]!.properties).toEqual(['openFile']);
  expect(asked[0]!.filters[0]!.extensions).toEqual(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'avif']);
  // The middle third, all green, 128 pixels a side, given to the page as a data: address it is allowed to draw.
  const selector = `.sidebar-right .tab-group[data-group="${groups['dune']!}"] > .tab-group-head .ico .pmark-pic img`;
  expect(await pictureColours(selector)).toEqual({ src: 'data:image/png;base64,', width: 128, height: 128, colours: ['green', 'green', 'green', 'green', 'green'] });
  await expect(mozel.chrome.locator(selector)).toHaveAttribute('alt', '');
  // Kept in Mozel's own folder under an id; neither the file's name nor its folder is kept.
  const files = kept();
  expect(files).toHaveLength(2);
  expect(files[1]).toBe('icons.json');
  expect(files[0]).toMatch(/^[0-9a-f-]{36}\.png$/);
  const png = readFileSync(path.join(base, 'profile', 'project-icons', files[0]!));
  expect([...png.subarray(1, 4)].map((c) => String.fromCharCode(c)).join('')).toBe('PNG');
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([128, 128]);
  // Each entry is a folder and what it wears: no file's name or path.
  const list = JSON.parse(readFileSync(path.join(base, 'profile', 'project-icons', 'icons.json'), 'utf8')) as { projects: Array<Record<string, string>> };
  expect(list.projects.map((entry) => Object.keys(entry).sort().join(' '))).toEqual(['icon root', 'glyph root', 'image root']);
  expect(JSON.stringify(list)).not.toContain('holiday');
  expect(list.projects.map((entry) => entry['root'])).toEqual([folderOf('borealis'), folderOf('cobalt'), folderOf('dune')]);
  expect((await icons())[folderOf('dune')]).toMatchObject({ id: files[0]!.replace('.png', '') });
  // The overview and the send picker draw it too.
  await overview('dune');
  await expect(pj('dune').locator('.pj-head .pj-icon .pmark-pic img')).toHaveAttribute('src', /^data:image\/png;base64,/);
  expect(await pickerMarks()).toEqual({ atlas: 'glyph', borealis: 'icon:flask', cobalt: 'glyph', dune: 'picture' });
});

test('a picture dropped on the icons: a JPEG, read from the disk by main; dragging over them rings them', async () => {
  const tall = await drawn('dropped.jpg', 'image/jpeg', 90, 270);
  await openIcons('atlas');
  expect(await dropOnIcons(tall)).toEqual({ ringed: true, after: false });
  await expect(icons_()).toHaveCount(0);
  await expect.poll(async () => (await headMark('atlas'))?.mark).toBe('picture');
  // Thirds across a tall picture: its middle square is the three of them, cut evenly.
  const look = await pictureColours(`.sidebar-right .tab-group[data-group="${groups['atlas']!}"] > .tab-group-head .ico .pmark-pic img`);
  expect(look.width).toBe(128);
  expect(look.colours).toEqual(['red', 'blue', 'red', 'blue', 'green']);
});

test('a WebP and a HEIC go to the system’s reader at their own shape; a damaged GIF, which it draws as its kind’s icon, is refused', async () => {
  const selector = `.sidebar-right .tab-group[data-group="${groups['atlas']!}"] > .tab-group-head .ico .pmark-pic img`;
  const shown = async () => (await pictureColours(selector)).colours;
  const webp = await drawn('wide.webp', 'image/webp', 300, 100);
  await openIcons('atlas');
  await dropOnIcons(webp);
  await expect(icons_()).toHaveCount(0);
  await expect.poll(shown).toEqual(['green', 'green', 'green', 'green', 'green']);
  // A HEIC as the system writes one (tall: thirds across, its middle square all three).
  const heic = path.join(base, 'tall.heic');
  execFileSync('sips', ['-s', 'format', 'heic', await drawn('tall.png', 'image/png', 90, 270), '--out', heic], { stdio: 'ignore' });
  await openIcons('atlas');
  await dropOnIcons(heic);
  await expect(icons_()).toHaveCount(0);
  await expect.poll(shown).toEqual(['red', 'blue', 'red', 'blue', 'green']);
  const before = await icons();
  const gif = path.join(base, 'damaged.gif');
  writeFileSync(gif, Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0x2c, 0x01, 0x64, 0x00, 0xf0, 0, 0]), Buffer.alloc(300, 0x55)]));
  await openIcons('atlas');
  await dropOnIcons(gif);
  await expect(mozel.chrome.locator('.toast .toast-words')).toHaveText('That picture could not be read: it may be damaged. Choose another.');
  await mozel.chrome.keyboard.press('Escape');
  expect(await icons()).toEqual(before);
  // The reader's copies are gone: one picture a project, and the list.
  expect(kept().filter((name) => !/^[0-9a-f-]{36}\.png$/.test(name))).toEqual(['icons.json']);
  expect(kept()).toHaveLength(3);
});

test('refused: a file that is no picture says so in a toast; an SVG says why under the icons; nothing changes', async () => {
  const before = await icons();
  const words = path.join(base, 'notes.png');
  writeFileSync(words, 'plain words, named like a picture');
  await dialogGives(words);
  await openIcons('borealis');
  await icons_().locator('.sip-pic').click();
  await expect(mozel.chrome.locator('.toast .toast-words')).toHaveText('That file is not a picture Mozel reads. Choose a PNG, JPEG, GIF, WebP or HEIC picture.');
  await expect(icons_()).toBeVisible();
  await expect(icons_().locator('.sip-hint')).toBeHidden();
  const svg = path.join(base, 'drawing.svg');
  writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
  await dropOnIcons(svg);
  await expect(icons_().locator('.sip-hint')).toHaveText('SVG pictures can carry scripts. Choose a PNG, JPEG, GIF, WebP or HEIC picture.');
  await expect(icons_()).toBeVisible();
  await mozel.chrome.keyboard.press('Escape');
  await expect(icons_()).toHaveCount(0);
  expect(await icons()).toEqual(before);
});

test('the page cannot name a path: the drop’s channel is the preload’s own, a path is refused, a File it made has none', async () => {
  const before = await icons();
  const groupId = groups['borealis']!;
  const picture = path.join(base, 'wide holiday.png');
  expect(await outcome('project-icon:drop', { groupId, path: picture })).toEqual({ refused: 'Error: Unknown IPC channel: project-icon:drop' });
  expect((await outcome('project-icon:upload', { groupId, path: picture })) as { refused: string }).toMatchObject({ refused: expect.stringContaining('Rejected') });
  expect((await outcome('project-icon:set', { groupId, icon: null, glyph: null, path: picture })) as { refused: string }).toMatchObject({ refused: expect.stringContaining('Rejected') });
  const made = await mozel.chrome.evaluate(async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const bridge = (window as unknown as { mozel: { dropProjectIcon: (groupId: string, file: File) => Promise<unknown> } }).mozel;
    return bridge.dropProjectIcon(document.querySelector<HTMLElement>('.tab-group[data-group]')!.dataset['group']!, new File([bytes], 'made.png', { type: 'image/png' })).then(() => 'went through', (error: unknown) => String(error));
  });
  expect(made).toBe('Error: Rejected: not a file from the disk');
  // A folder of tabs that is no project has no icon to change.
  const plain = (await snap()).spaces[0]!.groups.find((group) => group.root === null)!.id;
  expect((await outcome('project-icon:set', { groupId: plain, icon: 'flask', glyph: null })) as { refused: string }).toMatchObject({ refused: expect.stringContaining('That folder is no project.') });
  expect(await icons()).toEqual(before);
});

test('a private space keeps nothing: its project shows the icon its folder has, and Change Icon… is not offered there', async () => {
  const home = (await snap()).activeSpaceId;
  const { spaceId } = (await bridge('space:create', { private: true })) as { spaceId: string };
  await bridge('group:move-space', { groupId: groups['cobalt']!, spaceId });
  await expect.poll(async () => (await snap()).spaces.find((space) => space.id === spaceId)?.groups.some((group) => group.id === groups['cobalt'])).toBe(true);
  await expect.poll(() => headMark('cobalt')).toEqual({ mark: 'glyph', text: '🦊' });
  const items = await menuOf('cobalt');
  expect(items.find((item) => item.label === 'Change Icon…')).toEqual({ label: 'Change Icon…', enabled: false });
  expect(await outcome('project-icon:set', { groupId: groups['cobalt']!, icon: 'flask', glyph: null })).toEqual({ refused: expect.stringContaining('A private space keeps nothing: change the icon from another space.') });
  // The overview draws it, as no button.
  await bridge('project:page', { groupId: groups['cobalt']!, page: 'home' });
  await expect(pj('cobalt').locator('.pj-head .pj-icon.still [data-project-mark]')).toHaveText('🦊');
  await expect(pj('cobalt').locator('.pj-head button.pj-icon')).toHaveCount(0);
  await bridge('group:move-space', { groupId: groups['cobalt']!, spaceId: home });
  await bridge('space:activate', { spaceId: home });
  await bridge('space:remove', { spaceId });
  await expect.poll(async () => (await snap()).spaces.length).toBe(1);
});

test('Reset: back to the cube, and the picture’s file goes; folded and unfolded, each head wears its mark', async () => {
  await openIcons('dune');
  await expect(icons_().locator('.sip-pic')).toHaveClass(/in-use/);
  await expect(icons_().locator('.sip-pic')).toBeFocused();
  await icons_().locator('.sip-none').click();
  await expect.poll(() => headMark('dune')).toEqual(mono('dune'));
  await expect.poll(() => kept().length).toBe(2);
  expect((await icons())[folderOf('dune')]).toEqual(monoMark('dune'));
  // Folded, the sidebar goes away whole (there is no rail); unfolded, each project's head wears its mark.
  await menu('Fold or Unfold Sidebar');
  await expect(mozel.chrome.locator('.rail')).toBeHidden();
  await menu('Fold or Unfold Sidebar');
  await expect(mozel.chrome.locator('.space-open')).toBeVisible();
  await expect
    .poll(() => mozel.chrome.evaluate(() => [...document.querySelectorAll('.tab-group-head [data-project-mark]')].map((el) => (el as HTMLElement).dataset['projectMark']).sort()))
    .toEqual(['glyph', 'glyph', 'icon:flask', 'picture']);
});

test('a restart keeps what each wears; what no project stands for any more is tidied away, with its picture', async () => {
  const before = await icons();
  const dir = path.join(base, 'profile', 'project-icons');
  // Left behind by an older run: an icon for a folder no project stands for, and a picture no entry names.
  const list = JSON.parse(readFileSync(path.join(dir, 'icons.json'), 'utf8')) as { version: number; projects: unknown[] };
  list.projects.push({ root: path.join(base, 'gone'), icon: 'moon' });
  const userData = mozel.userData;
  await mozel.close();
  writeFileSync(path.join(dir, 'icons.json'), JSON.stringify(list));
  writeFileSync(path.join(dir, '0b5f1e2a-0000-4000-8000-000000000000.png'), 'stray');
  mozel = await launchMozel(userData, { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await expect.poll(icons).toEqual(before);
  await expect.poll(() => headMark('borealis')).toEqual({ mark: 'icon:flask', text: '' });
  await expect.poll(() => headMark('cobalt')).toEqual({ mark: 'glyph', text: '🦊' });
  await expect.poll(async () => (await headMark('atlas'))?.mark).toBe('picture');
  await expect.poll(() => headMark('dune')).toEqual(mono('dune'));
  expect(kept()).toEqual([`${(before[folderOf('atlas')] as { id: string }).id}.png`, 'icons.json'].sort());
  expect(readFileSync(path.join(dir, 'icons.json'), 'utf8')).not.toContain(path.join(base, 'gone'));
});
