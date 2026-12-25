// Preload for the chrome renderer (sandboxed). Exposes two functions over an allowlist of channels from the shared
// contract. Web tabs never get this file. It also resolves a dropped File's path, and sends a File dropped on a
// project's icon as its picture, so the page never names a path.

import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { eventChannels, invokeChannels, PRELOAD_ONLY_CHANNELS } from '../shared/ipc.ts';

const allowedInvoke = new Set<string>(invokeChannels.filter((channel) => !PRELOAD_ONLY_CHANNELS.has(channel)));
const allowedEvents = new Set<string>(eventChannels);

/**
 * The colour scheme main had when it created this page, passed as a process argument so the first paint is right.
 * Validated like any message: a hex colour or null.
 */
function bootScheme(): { seed: string | null } | null {
  const argument = process.argv.find((arg) => arg.startsWith('--mozel-scheme='));
  if (!argument) return null;
  try {
    const raw: unknown = JSON.parse(decodeURIComponent(argument.slice('--mozel-scheme='.length)));
    if (typeof raw !== 'object' || raw === null) return null;
    const { seed } = raw as { seed?: unknown };
    return seed === null || (typeof seed === 'string' && /^#[0-9a-fA-F]{6}$/.test(seed)) ? { seed } : null;
  } catch {
    return null;
  }
}

/**
 * The chrome's saved layout (sidebar state and width, bookmarks card, favorites, the right sidebar's shape, width and
 * folds, focus mode), passed the same way. A right sidebar missing from it is shown whole.
 */
function bootShell(): { sidebar: string; sidebarWidth: number; bookmarksOpen: boolean; favoritesOpen: boolean; projects: string; projectsWidth: number; projectFolds: string[]; focusMode: boolean } | null {
  const argument = process.argv.find((arg) => arg.startsWith('--mozel-shell='));
  if (!argument) return null;
  try {
    const raw: unknown = JSON.parse(decodeURIComponent(argument.slice('--mozel-shell='.length)));
    if (typeof raw !== 'object' || raw === null) return null;
    const { sidebar, sidebarWidth, bookmarksOpen, favoritesOpen, projects, projectsWidth, projectFolds, focusMode } = raw as { sidebar?: unknown; sidebarWidth?: unknown; bookmarksOpen?: unknown; favoritesOpen?: unknown; projects?: unknown; projectsWidth?: unknown; projectFolds?: unknown; focusMode?: unknown };
    if (typeof sidebar !== 'string' || !['full', 'hidden'].includes(sidebar)) return null;
    if (typeof sidebarWidth !== 'number' || !Number.isInteger(sidebarWidth) || sidebarWidth < 220 || sidebarWidth > 420) return null;
    if (typeof bookmarksOpen !== 'boolean' || typeof favoritesOpen !== 'boolean') return null;
    const right = typeof projects === 'string' && ['full', 'hidden'].includes(projects) ? projects : 'full';
    const rightWidth = typeof projectsWidth === 'number' && Number.isInteger(projectsWidth) && projectsWidth >= 220 && projectsWidth <= 420 ? projectsWidth : 280;
    const folds = Array.isArray(projectFolds) ? projectFolds.filter((one): one is string => typeof one === 'string' && /^[a-z:0-9]{1,32}$/.test(one)).slice(0, 16) : [];
    return { sidebar, sidebarWidth, bookmarksOpen, favoritesOpen, projects: right, projectsWidth: rightWidth, projectFolds: folds, focusMode: focusMode === true };
  } catch {
    return null;
  }
}

const bridge = {
  invoke(channel: string, payload?: unknown): Promise<unknown> {
    if (typeof channel !== 'string' || !allowedInvoke.has(channel)) {
      return Promise.reject(new Error(`Unknown IPC channel: ${String(channel)}`));
    }
    return ipcRenderer.invoke(channel, payload);
  },
  on(channel: string, listener: (payload: unknown) => void): () => void {
    if (typeof channel !== 'string' || !allowedEvents.has(channel)) {
      throw new Error(`Unknown IPC event: ${String(channel)}`);
    }
    const wrapped = (_event: IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
  pathForFile(file: File): string {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  dropProjectIcon(groupId: string, file: File): Promise<unknown> {
    let where: string;
    try {
      where = webUtils.getPathForFile(file);
    } catch {
      where = '';
    }
    // A File the page built from bytes has no path: it is not a file from the disk.
    if (typeof groupId !== 'string' || where === '') return Promise.reject(new Error('Rejected: not a file from the disk'));
    return ipcRenderer.invoke('project-icon:drop', { groupId, path: where });
  },
  boot: { scheme: bootScheme(), shell: bootShell() },
};

contextBridge.exposeInMainWorld('mozel', bridge);
