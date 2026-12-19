// Browser profiles of a test's own, shaped as Chrome and Arc write theirs on a Mac, with made-up pages: a Chrome
// profile (its "Bookmarks", its "Favicons" SQLite, its "Secure Preferences" and "Extensions" folders) and an Arc one
// (its sidebar `StorableSidebar.json` beside "User Data", and in "User Data/Default" the "Bookmarks" Arc leaves after
// bringing Chrome's in, its "Favicons" and its extensions).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';

/** A PNG of a disc of one colour on a clear ground, `size` px square (a site's icon, told apart by its colour). */
export function discPng(rgb: [number, number, number], size = 32): Buffer {
  const rows: Buffer[] = [];
  const r = size / 2;
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x++) {
      const inside = (x + 0.5 - r) ** 2 + (y + 0.5 - r) ** 2 <= (r - 1) ** 2;
      row.set(inside ? [...rgb, 255] : [0, 0, 0, 0], 1 + x * 4);
    }
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

/** A "Favicons" file as Chromium writes it: `icons` maps a page to the PNGs of its icon, by width. */
export function writeFavicons(file: string, icons: Array<{ page: string; png: Record<number, Buffer> }>): void {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);
CREATE TABLE icon_mapping(id INTEGER PRIMARY KEY,page_url LONGVARCHAR NOT NULL,icon_id INTEGER, page_url_type INTEGER DEFAULT 0);
CREATE TABLE favicons(id INTEGER PRIMARY KEY,url LONGVARCHAR NOT NULL,icon_type INTEGER DEFAULT 1);
CREATE TABLE favicon_bitmaps(id INTEGER PRIMARY KEY,icon_id INTEGER NOT NULL,last_updated INTEGER DEFAULT 0,image_data BLOB,width INTEGER DEFAULT 0,height INTEGER DEFAULT 0,last_requested INTEGER DEFAULT 0);
CREATE INDEX icon_mapping_page_url_idx ON icon_mapping(page_url);`);
  for (const [n, { page, png }] of icons.entries()) {
    db.prepare('INSERT INTO favicons (id, url) VALUES (?, ?)').run(n + 1, `${new URL(page).origin}/favicon.ico`);
    db.prepare('INSERT INTO icon_mapping (page_url, icon_id) VALUES (?, ?)').run(page, n + 1);
    for (const [width, bytes] of Object.entries(png)) db.prepare('INSERT INTO favicon_bitmaps (icon_id, image_data, width, height) VALUES (?, ?, ?, ?)').run(n + 1, bytes, Number(width), Number(width));
  }
  db.close();
}

export interface FixtureExtension {
  id: string;
  name: string;
  /** Written as `__MSG_appName__` with the name in `_locales/en/messages.json`. */
  localized?: boolean;
  version?: string;
  /** Its preferences entry: where it came from and how. */
  location?: number;
  fromStore?: boolean;
  updateUrl?: string;
  disabled?: boolean;
  byDefault?: boolean;
  app?: boolean;
  /** Its manifest's key (the public key, base64), as the browser writes it into an installed copy. */
  key?: string;
  /** Loaded unpacked from this folder (written there): location 4 and the folder's absolute path in its entry. */
  unpacked?: string;
  /** The verification data a browser keeps beside an installed copy (`_metadata/verified_contents.json`). */
  metadata?: boolean;
  /** Its folder is gone: only its entry is left, with the manifest older Chrome versions kept there. */
  gone?: boolean;
}

/** `Secure Preferences` naming the extensions, and each one's folder with its manifest and an icon. */
export function writeExtensions(profile: string, extensions: FixtureExtension[], icon: Buffer): void {
  const settings: Record<string, unknown> = {};
  for (const ext of extensions) {
    const version = ext.version ?? '1.0.0';
    const folder = ext.unpacked ?? path.join(profile, 'Extensions', ext.id, `${version}_0`);
    const manifest: Record<string, unknown> = {
      manifest_version: 3,
      name: ext.localized ? '__MSG_appName__' : ext.name,
      version,
      icons: { '16': 'icons/16.png', '48': 'icons/48.png' },
      // An unpacked folder has no update address; an installed copy has the one it came from.
      ...(ext.unpacked ? {} : { update_url: ext.updateUrl ?? 'https://clients2.google.com/service/update2/crx' }),
      ...(ext.key ? { key: ext.key } : {}),
      ...(ext.localized ? { default_locale: 'en' } : {}),
      ...(ext.app ? { app: { launch: { web_url: 'https://app.example/' } } } : {}),
    };
    if (!ext.gone) {
      mkdirSync(path.join(folder, 'icons'), { recursive: true });
      writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify(manifest));
      writeFileSync(path.join(folder, 'icons', '48.png'), icon);
      writeFileSync(path.join(folder, 'icons', '16.png'), icon);
      if (ext.localized) {
        mkdirSync(path.join(folder, '_locales', 'en'), { recursive: true });
        writeFileSync(path.join(folder, '_locales', 'en', 'messages.json'), JSON.stringify({ appName: { message: ext.name } }));
      }
      if (ext.metadata) {
        mkdirSync(path.join(folder, '_metadata'), { recursive: true });
        writeFileSync(path.join(folder, '_metadata', 'verified_contents.json'), '[]');
      }
    }
    settings[ext.id] = {
      location: ext.unpacked ? 4 : (ext.location ?? 1),
      from_webstore: ext.fromStore ?? !ext.unpacked,
      path: ext.unpacked ?? `${ext.id}/${version}_0`,
      was_installed_by_default: ext.byDefault ?? false,
      was_installed_by_oem: false,
      disable_reasons: ext.disabled ? [1] : [],
      ...(ext.gone ? { manifest } : {}),
    };
  }
  writeFileSync(path.join(profile, 'Secure Preferences'), JSON.stringify({ extensions: { settings } }));
}

/** Ids of the fixtures' extensions (32 letters a to p, as Chromium's are). */
export const EXT_IDS = {
  reader: 'aaaabbbbccccddddeeeeffffgggghhhh',
  notes: 'bbbbccccddddeeeeffffgggghhhhiiii',
  sleeping: 'ccccddddeeeeffffgggghhhhiiiijjjj',
  edge: 'ddddeeeeffffgggghhhhiiiijjjjkkkk',
  builtIn: 'eeeeffffgggghhhhiiiijjjjkkkkllll',
  docs: 'ffffgggghhhhiiiijjjjkkkkllllmmmm',
  missing: 'gggghhhhiiiijjjjkkkkllllmmmmnnnn',
};

/** Colours of the fixtures' sites' icons. */
export const SITE_COLOURS: Record<string, [number, number, number]> = {
  'news.example': [214, 64, 48],
  'docs.example': [40, 110, 220],
  'mail.example': [30, 150, 90],
  'code.example': [130, 70, 200],
  'shop.example': [230, 150, 20],
};

/**
 * A Chrome profile under `home` (`Library/Application Support/Google/Chrome/Default`): a bar with a page and a folder,
 * Other bookmarks with a page, icons for three of the four pages (one by its site's home page only), and extensions:
 * two from the store (one named by a key), one turned off, one from Edge's store, one the browser put there itself.
 */
export function writeChromeProfile(home: string, ids: Partial<typeof EXT_IDS> = {}): string {
  const id = { ...EXT_IDS, ...ids };
  const dir = path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'Bookmarks'),
    JSON.stringify({
      roots: {
        bookmark_bar: {
          type: 'folder',
          name: 'Bookmarks bar',
          children: [
            { type: 'url', name: 'News', url: 'https://news.example/' },
            { type: 'folder', name: 'Work', children: [{ type: 'url', name: 'Docs', url: 'https://docs.example/a/b' }, { type: 'url', name: 'Mail', url: 'https://mail.example/inbox' }] },
          ],
        },
        other: { type: 'folder', name: 'Other bookmarks', children: [{ type: 'url', name: 'Plain', url: 'https://plain.example/' }] },
        synced: { type: 'folder', name: 'Mobile bookmarks', children: [] },
      },
      version: 1,
    }),
  );
  writeFavicons(path.join(dir, 'Favicons'), [
    { page: 'https://news.example/', png: { 16: discPng(SITE_COLOURS['news.example']!, 16), 32: discPng(SITE_COLOURS['news.example']!) } },
    { page: 'https://docs.example/a/b', png: { 32: discPng(SITE_COLOURS['docs.example']!) } },
    // Mail's page has none of its own; its site's home page has.
    { page: 'https://mail.example/', png: { 16: discPng(SITE_COLOURS['mail.example']!, 16) } },
  ]);
  writeExtensions(
    dir,
    [
      { id: id.reader, name: 'Reader Mode' },
      { id: id.notes, name: 'Quick Notes', localized: true },
      { id: id.sleeping, name: 'Sleeping Tabs', disabled: true },
      { id: id.edge, name: 'Edge Helper', updateUrl: 'https://edge.microsoft.com/extensionwebstorebase/v1/crx', fromStore: false },
      { id: id.builtIn, name: 'Web Store Payments', location: 10 },
      { id: id.docs, name: 'Docs Offline', byDefault: true },
    ],
    discPng([90, 90, 90], 48),
  );
  return dir;
}

/** An item of Arc's sidebar (the fields Arc writes that the importer reads, and a few it does not). */
function arcItem(id: string, parentID: string | null, childrenIds: string[], data: Record<string, unknown>, title: string | null = null): Record<string, unknown> {
  return { id, parentID, childrenIds, title, data, createdAt: 0, isUnread: false, originatingDevice: 'X' };
}
const tab = (id: string, parent: string, url: string, title: string, renamed: string | null = null) => arcItem(id, parent, [], { tab: { savedURL: url, savedTitle: title, savedMuteStatus: 'allowAudio', timeLastActiveAt: 0 } }, renamed);

/**
 * An Arc profile under `home`: two spaces ("Personal" in the default profile with pinned pages, a folder in a folder,
 * a split view and a note; "Work" in a profile of its own with one folder), the favorites of the default profile, and in
 * "User Data/Default" the Chromium "Bookmarks" Arc leaves after bringing Chrome's in ("Imported from Chrome" holding
 * "Bookmarks bar" and "Other bookmarks"), which is not what Arc shows.
 */
export function writeArcProfile(home: string, ids: Partial<typeof EXT_IDS> = {}): { sidebar: string; dir: string } {
  const ext = { ...EXT_IDS, ...ids };
  const base = path.join(home, 'Library', 'Application Support', 'Arc');
  const dir = path.join(base, 'User Data', 'Default');
  const work = path.join(base, 'User Data', 'Profile 1');
  mkdirSync(dir, { recursive: true });
  mkdirSync(work, { recursive: true });
  const items = [
    arcItem('pin-1', null, ['t-news', 'f-read', 'split-1', 'easel-1'], { itemContainer: { containerType: { spaceItems: { _0: 'space-1' } } } }),
    tab('t-news', 'pin-1', 'https://news.example/', 'News — front page', 'News'),
    arcItem('f-read', 'pin-1', ['t-docs', 'f-deep'], { list: {} }, 'Reading'),
    tab('t-docs', 'f-read', 'https://docs.example/a/b', 'Docs'),
    arcItem('f-deep', 'f-read', ['t-plain'], { list: {} }, 'Later'),
    tab('t-plain', 'f-deep', 'https://plain.example/', 'Plain'),
    arcItem('split-1', 'pin-1', ['t-code', 't-shop'], { splitView: { layoutOrientation: 'horizontal' } }),
    tab('t-code', 'split-1', 'https://code.example/', 'Code'),
    tab('t-shop', 'split-1', 'https://shop.example/', 'Shop'),
    arcItem('easel-1', 'pin-1', [], { easel: { title: 'A note', easelID: 'e', creatorID: 'c', shareStatus: 'private', timeLastActiveAt: 0 } }, 'A note'),
    arcItem('unpin-1', null, ['t-today'], { itemContainer: { containerType: { spaceItems: { _0: 'space-1' } } } }),
    tab('t-today', 'unpin-1', 'https://today.example/', 'Today'),
    arcItem('pin-2', null, ['f-proj'], { itemContainer: { containerType: { spaceItems: { _0: 'space-2' } } } }),
    arcItem('f-proj', 'pin-2', ['t-mail'], { list: {} }, 'Projects'),
    tab('t-mail', 'f-proj', 'https://mail.example/inbox', 'Mail'),
    arcItem('unpin-2', null, [], { itemContainer: { containerType: { spaceItems: { _0: 'space-2' } } } }),
    arcItem('top-1', null, ['fav-mail', 'fav-shop'], { itemContainer: { containerType: { topApps: { _0: { default: true } } } } }),
    tab('fav-mail', 'top-1', 'https://mail.example/', 'Mail'),
    tab('fav-shop', 'top-1', 'https://shop.example/cart', 'Cart'),
    arcItem('top-2', null, [], { itemContainer: { containerType: { topApps: { _0: { custom: { _0: { directoryBasename: 'Profile 1', machineID: 'm' } } } } } } }),
  ];
  const space = (id: string, title: string, pinned: string, unpinned: string, profile: unknown) => ({
    id,
    title,
    containerIDs: ['unpinned', unpinned, 'pinned', pinned],
    newContainerIDs: [{ unpinned: { _0: { shared: {} } } }, unpinned, { pinned: {} }, pinned],
    profile,
    customInfo: { iconType: { icon: '★' } },
  });
  const sidebar = path.join(base, 'StorableSidebar.json');
  writeFileSync(
    sidebar,
    JSON.stringify({
      sidebar: {
        containers: [
          { global: {} },
          {
            items: items.flatMap((item) => [item['id'] as string, item]),
            spaces: [space('space-1', 'Personal', 'pin-1', 'unpin-1', { default: true }), space('space-2', 'Work', 'pin-2', 'unpin-2', { custom: { _0: { directoryBasename: 'Profile 1', machineID: 'm' } } })].flatMap((one) => [one.id, one]),
            topAppsContainerIDs: [{ default: true }, 'top-1', { custom: { _0: { directoryBasename: 'Profile 1', machineID: 'm' } } }, 'top-2'],
          },
        ],
      },
      version: 1,
    }),
  );
  // What Arc keeps in its Chromium profile after bringing Chrome's bookmarks in: shown nowhere in Arc.
  writeFileSync(
    path.join(dir, 'Bookmarks'),
    JSON.stringify({
      roots: {
        bookmark_bar: {
          type: 'folder',
          name: 'Bookmarks bar',
          children: [
            {
              type: 'folder',
              name: 'Imported from Chrome',
              children: [
                { type: 'folder', name: 'Bookmarks bar', children: [{ type: 'url', name: 'Old', url: 'https://old.example/' }] },
                { type: 'folder', name: 'Other bookmarks', children: [{ type: 'url', name: 'Older', url: 'https://older.example/' }] },
              ],
            },
          ],
        },
        other: { type: 'folder', name: 'Other bookmarks', children: [] },
        synced: { type: 'folder', name: 'Mobile bookmarks', children: [] },
      },
      version: 1,
    }),
  );
  writeFavicons(path.join(dir, 'Favicons'), [
    { page: 'https://news.example/', png: { 32: discPng(SITE_COLOURS['news.example']!) } },
    { page: 'https://docs.example/a/b', png: { 32: discPng(SITE_COLOURS['docs.example']!) } },
    { page: 'https://code.example/', png: { 32: discPng(SITE_COLOURS['code.example']!) } },
    { page: 'https://shop.example/', png: { 32: discPng(SITE_COLOURS['shop.example']!) } },
  ]);
  // The Work space's profile keeps its own icons.
  writeFavicons(path.join(work, 'Favicons'), [{ page: 'https://mail.example/inbox', png: { 32: discPng(SITE_COLOURS['mail.example']!) } }]);
  writeExtensions(
    dir,
    [
      { id: ext.reader, name: 'Reader Mode' },
      { id: ext.missing, name: 'Gone From The Store' },
    ],
    discPng([60, 60, 60], 48),
  );
  return { sidebar, dir };
}
