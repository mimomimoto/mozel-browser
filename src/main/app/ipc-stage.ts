// IPC handlers of what the stage shows: a split's layout and panes, extensions (their buttons, popups, the store and
// updates), a terminal's paths and folder, and a site's information, dark mode and menu.

import { Menu, app, type MenuItemConstructorOptions, type BaseWindow, type WebContents } from 'electron';
import type { EventChannel, EventPayloads, ExtensionSummary, PaletteMode } from '../../shared/ipc.ts';
import type { IpcRouter } from '../ipc.ts';
import { extensionQuestion } from '../../shared/ask.ts';
import type { ExtensionManager } from '../extensions.ts';
import { PAGE_BAR_END } from '../../shared/layout.ts';
import type { Blocker } from '../blocker.ts';
import type { RequestPath } from '../request-path.ts';
import type { PrivateSites } from '../private-sites.ts';
import type { PermissionBroker } from '../permissions.ts';
import type { PtyManager } from '../pty.ts';
import type { ExtensionApi } from '../extension-api.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { ChromeWindow } from '../window-set.ts';
import type { WindowParts } from './types.ts';
import { roundRect } from './geometry.ts';
import type { AppAsker } from './window-making.ts';

/** What these handlers need from bootstrap. */
interface StageHandlerDeps {
  readonly settings: SettingsStore;
  readonly uiScale: () => number;
  readonly scaleRect: <T extends { x: number; y: number; width: number; height: number }>(rect: T) => T;
  readonly state: AppState;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly inWindow: () => { window?: BaseWindow; callback?: () => void };
  readonly openDialog: (options: Electron.OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>;
  readonly asker: AppAsker;
  readonly broker: PermissionBroker;
  readonly openPathFromTerminal: (sessionId: string, rawPath: string) => Promise<void>;
  readonly extensions: ExtensionManager;
  readonly extensionApi: ExtensionApi;
  readonly listExtensions: () => Promise<ExtensionSummary[]>;
  readonly blocker: Blocker;
  readonly requestPath: RequestPath;
  readonly privateSites: PrivateSites;
  readonly tabs: TabManager;
  readonly overlay: { show: (query: string, mode: PaletteMode, draft?: boolean) => void; hide: () => void; isVisible: () => boolean; showing: (mode: PaletteMode) => boolean };
  readonly extPopup: { open: (url: string, corner: { x: number; y: number }) => void; close: () => void };
  readonly pty: PtyManager;
  readonly permissionsFor: (origin: string) => { permission: string; allowed: boolean }[];
  readonly router: IpcRouter;
  readonly popupAt: (template: MenuItemConstructorOptions[], x: number, y: number, closed?: () => void) => void;
  readonly fromChromePage: (sender: WebContents) => void;
}

/**
 * Registers the stage's handlers and the extensions' update timers; returns what pressing an extension's button does.
 */
export function registerStageHandlers(deps: StageHandlerDeps) {
  const {
    settings, uiScale, scaleRect, state, cur, send, inWindow, openDialog, asker, broker, openPathFromTerminal, extensions, extensionApi,
    listExtensions, blocker, requestPath, privateSites, tabs, overlay, extPopup, pty, permissionsFor, router, popupAt,
  } = deps;
  router.handle('layout:set', ({ kind, itemIds, ratio }) => {
    tabs.setDragging(false);
    if (!state.setLayout(kind, itemIds ?? [], ratio) && kind !== 'single') throw new Error('Not enough items in this space for that layout');
  });
  router.handle('layout:ratio', ({ splitId, ratio }) => state.setSplitRatio(splitId, ratio));
  router.handle('layout:divider-menu', ({ splitId, x, y }) => {
    Menu.buildFromTemplate([
      { label: 'Flip Split (columns ↔ rows)', click: () => state.flipSplit(splitId) },
      { label: 'Reset All Dividers to Half', click: () => state.resetLayoutRatios() },
    ]).popup({ ...inWindow(), x: Math.round(x * uiScale()), y: Math.round(y * uiScale()) });
  });
  router.handle('layout:assign', ({ pane, itemId }) => {
    tabs.setDragging(false);
    state.assignPane(pane, itemId);
  });
  router.handle('layout:remove-pane', ({ pane }) => {
    state.removePane(pane);
  });
  router.handle('layout:swap', ({ pane, withPane }) => {
    state.swapPanes(pane, withPane);
  });
  router.handle('layout:move-pane', ({ pane, toPane, zone }) => {
    tabs.setDragging(false);
    state.movePane(pane, toPane, zone);
  });
  router.handle('layout:drag', ({ active }) => tabs.setDragging(active));
  // A glide of the stage: its pages as pictures in the chrome page (sized in its points), hidden meanwhile, shown again
  // at their last places when it has ended.
  router.handle('layout:pictures', async ({ itemIds }) => {
    const k = uiScale();
    const pictures = await tabs.pictures({ itemIds });
    return { pictures: pictures.map((one) => ({ ...one, width: one.width / k, height: one.height / k })) };
  });
  router.handle('layout:picture-hide', ({ itemIds }) => tabs.hidePictured(itemIds));
  router.handle('layout:picture-show', () => tabs.showPictured());
  router.handle('layout:insert', ({ pane, itemId, zone }) => {
    tabs.setDragging(false);
    if (!state.insertPane(pane, itemId, zone)) throw new Error('Cannot add another pane here');
  });
  router.handle('ext:list', () => listExtensions());
  router.handle('ext:pick', async () => {
    const result = await openDialog({
      properties: ['openDirectory'],
      title: 'Add an unpacked extension',
      message: 'Choose the folder that contains manifest.json',
      buttonLabel: 'Inspect',
    });
    const dir = result.filePaths[0];
    if (result.canceled || !dir) return { summary: null };
    return { summary: await extensions.inspect(dir) };
  });
  router.handle('ext:add', ({ path: dir }) => extensions.add(dir));
  router.handle('ext:remove', ({ path: dir }) => extensions.remove(dir));
  router.handle('ext:enable', ({ path: dir, enabled }) => extensions.setEnabled(dir, enabled));
  /**
   * Where an extension's popup stands, in the window's own points: its top right corner 6 pt under the right end of the
   * bar, lined up with the bar's last button, as Chrome anchors a popup when its toolbar is hidden. The bar stands in
   * the window's top row right above the stage, its buttons 6 pt above the row's foot: the corner is the stage's top
   * right. Before the stage was ever measured, the window's top right.
   */
  const popupCorner = (): { x: number; y: number } => {
    const k = uiScale();
    const stage = tabs.stageBox() ?? { x: 0, y: 0, width: cur()?.win.getContentBounds().width ?? 0, height: 0 };
    return { x: stage.x + stage.width - PAGE_BAR_END * k, y: stage.y };
  };
  // An extension's button was pressed (its item in the menu bar's Extensions menu): its popup opens (the one it set for the tab in
  // front, else its manifest's) at `popupCorner`; without one the extension itself is told of the click.
  const pressExtension = async (dir: string): Promise<void> => {
    // (Its popup would run over the private page and take the last page outside for the one in front.)
    if (state.getActiveSpace().private) throw new Error('Extensions do not run in a private space');
    const id = extensions.idOf(dir);
    const set = id ? (await extensionApi.actions()).get(id)?.popup : undefined;
    const url = set ? extensions.pageUrl(dir, set) : set === '' ? null : extensions.popupUrl(dir);
    if (!url) {
      if (!id) throw new Error('This extension is not loaded');
      await extensionApi.click(id);
      return;
    }
    overlay.hide();
    extPopup.open(url, popupCorner());
  };
  // From the Chrome Web Store: fetched and verified first, then the user is asked with what it can do in front of them; nothing of it runs before the yes.
  router.handle('ext:store-install', async ({ id, itemId }, { sender }) => {
    deps.fromChromePage(sender);
    const summary = await extensions.stage(id);
    const answer = await asker.ask(extensionQuestion(summary), itemId ? { at: 'address', itemId } : { at: 'window' }, { fromChrome: true });
    if (answer?.action !== 'add') {
      await extensions.discard(id);
      return { added: false };
    }
    await extensions.commit(id);
    send('toast', { message: `Added ${summary.name}` });
    return { added: true };
  });
  router.handle('ext:update', async (_payload, { sender }) => {
    deps.fromChromePage(sender);
    return { updated: await extensions.update() };
  });
  router.handle('ext:accept-update', ({ path: dir }, { sender }) => {
    deps.fromChromePage(sender);
    return extensions.acceptUpdate(dir);
  });
  // Newer versions of what came from the store: a while after the start, then once a day (Settings can turn it off).
  const updateExtensions = (): void => {
    if (settings.get().extensionUpdates) void extensions.update().catch((err: unknown) => console.warn('[extensions] update check failed:', err instanceof Error ? err.message : err));
  };
  const extensionUpdateStart = setTimeout(updateExtensions, 90_000);
  const extensionUpdateTimer = setInterval(updateExtensions, 24 * 60 * 60_000);
  // (Not at `before-quit`: a quit that asks, and is called off, ends nothing.)
  app.on('will-quit', () => {
    clearTimeout(extensionUpdateStart);
    clearInterval(extensionUpdateTimer);
  });
  router.handle('agent:pick-cwd', async () => {
    const result = await openDialog({ properties: ['openDirectory', 'createDirectory'], title: 'Working directory' });
    return { path: result.canceled ? null : (result.filePaths[0] ?? null) };
  });
  router.handle('term:open-path', ({ sessionId, path: rawPath }) => openPathFromTerminal(sessionId, rawPath));
  router.handle('term:cwd', ({ sessionId, cwd }) => pty.setCwd(sessionId, cwd));
  router.handle('layout:panes', ({ panes, alone }) =>
    tabs.setPanes(
      panes.map((p) => ({ itemId: p.itemId, ...roundRect(scaleRect(p)) })),
      alone ? roundRect(scaleRect(alone)) : null,
    ),
  );

  router.handle('site:info', ({ itemId }) => tabs.siteInfo(itemId, permissionsFor));
  const darkSite = async (host: string, on: boolean, privateSpace: string | null = null): Promise<void> => {
    const bare = host.toLowerCase().replace(/^www\./, '');
    if (privateSpace !== null) {
      privateSites.choose(privateSpace, 'dark', bare, on);
      tabs.refreshDark();
      return;
    }
    const current = settings.get().darkSites;
    const next = on ? [...new Set([...current, bare])] : current.filter((h) => h !== bare);
    await settings.update({ darkSites: next });
    tabs.refreshDark();
    send('settings:changed', settings.get());
  };
  router.handle('site:dark', ({ host, on }) => darkSite(host, on));
  // The site button of a page's bar: a menu under the button (a card would stand under the page's own view, which lies
  // above the chrome): the origin, the connection, the trackers, the remembered permissions, and three actions.
  router.handle('site:menu', async ({ itemId, x, y }) => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'web' || !item.url) return;
    const info = await tabs.siteInfo(itemId, permissionsFor);
    let host = '';
    try {
      host = new URL(info.origin).hostname;
    } catch {
      /* no origin */
    }
    const said = (label: string): MenuItemConstructorOptions => ({ label, enabled: false });
    // In a private space a choice holds there only, and the site's name is not written down.
    const here = state.privateSpaceOfItem(itemId);
    popupAt(
      [
        said(info.origin || 'No origin'),
        said(info.secure ? 'Connection Encrypted (HTTPS)' : 'Connection Not Encrypted'),
        said(info.blockingOff ? 'Trackers Allowed on This Site' : `Trackers Blocked: ${info.blocked}`),
        ...(host
          ? [
              { type: 'separator' as const },
              {
                label: info.blockingOff ? 'Block Trackers on This Site Again' : 'Allow Trackers on This Site (Reloads)',
                click: () => {
                  if (here !== null) {
                    privateSites.choose(here, 'trackers', host.toLowerCase(), !info.blockingOff);
                    tabs.reload(itemId);
                    return;
                  }
                  // Reloaded once the list knows.
                  void blocker.setAllowed(host.toLowerCase(), !info.blockingOff).then(() => requestPath.changed()).then(() => tabs.reload(itemId));
                },
              },
              { label: 'Force Dark on This Site', type: 'checkbox' as const, checked: info.dark, click: () => void darkSite(host, !info.dark, here) },
            ]
          : []),
        { type: 'separator' },
        ...(info.permissions.length === 0
          ? [said('No Remembered Permissions')]
          : [...info.permissions.map((p) => said(`${p.permission}: ${p.allowed ? 'Allowed' : 'Blocked'}`)), { label: 'Forget Decisions for This Site', click: () => broker.resetOrigin(info.origin) }]),
      ],
      x,
      y,
    );
  });

  return { pressExtension };
}
