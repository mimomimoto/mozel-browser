// Records of AppState made new, shared by its layers and the file reader: a web tab, a space with its live view of the
// split in front, a clean bookmark folder path.

import type { PaneLayout, Space, WebItem } from '../shared/ipc.ts';

export function freshWebItem(id: string, url: string): WebItem {
  return {
    kind: 'web',
    id,
    url,
    title: '',
    favicon: null,
    pinned: false,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    crashed: false,
    error: null,
    audible: false,
    video: false,
    pip: false,
    muted: false,
    zoom: 100,
    asleep: false,
    poppedOut: false,
    customTitle: null,
    pinnedUrl: null,
    favoriteId: null,
    bookmarkId: null,
    agent: null,
  };
}

/**
 * Spaces carry `layout` as a live view of the split that holds the active item, so the many
 * readers of "which panes are shown" need no knowledge of splits.
 */
export function makeSpace(init: Omit<Space, 'layout'>): Space {
  const space = init as Space;
  Object.defineProperty(space, 'layout', {
    enumerable: true,
    get(this: Space): PaneLayout | null {
      const active = this.splits.find((sp) => this.activeItemId !== null && sp.itemIds.includes(this.activeItemId));
      return active ? { root: active.root, itemIds: [...active.itemIds], splitId: active.id } : null;
    },
  });
  return space;
}

/** A folder path: segments cleaned, empty ones dropped, at most 5 levels; null when empty. */
export function folderPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parts = raw.split('/').map((p) => p.trim().slice(0, 64)).filter(Boolean).slice(0, 5);
  return parts.length ? parts.join('/') : null;
}
