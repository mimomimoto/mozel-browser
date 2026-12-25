// Opening a conversation or an address from the chrome: a conversation brought to the front or back to its tab, a
// quick chat kept at a favorite's tile, an address typed in the field; and closing several tabs at once.

import path from 'node:path';
import type { EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { resolveAddressInput } from '../../shared/url.ts';
import { typedPath } from '../../shared/local-pages.ts';
import type { TaskManager } from '../tasks.ts';
import { conversationAddress, conversationOfAddress } from '../../shared/agent.ts';
import { TYPED_ORIGIN, type PermissionBroker } from '../permissions.ts';
import { decideNavigation } from '../policy.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { WindowSet } from '../window-set.ts';
import type { FileOpening } from './local-files.ts';
import type { WindowParts } from './types.ts';

/** What opening needs from bootstrap. */
interface ConversationOpeningDeps {
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly windows: WindowSet<WindowParts>;
  readonly fileOpening: (typed: string) => Promise<FileOpening | null>;
  readonly openPathFrom: (cwd: string, rawPath: string) => Promise<void>;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly broker: PermissionBroker;
  readonly tabs: TabManager;
  readonly tasks: TaskManager;
  readonly askToClose: (itemId: string) => Promise<boolean>;
  readonly bringBack: (threadId: string, groupId?: string) => Promise<string | null>;
}

/**
 * How a conversation, a quick chat and a typed address are opened, and several tabs closed.
 */
export function createConversationOpening(deps: ConversationOpeningDeps) {
  const { settings, state, windows, send, broker, tabs, tasks, askToClose, bringBack } = deps;
  /** Several at once (the others, a split, a folder): each page answers for itself, one after the other. */
  const askToCloseAll = async (itemIds: readonly string[]): Promise<void> => {
    for (const itemId of itemIds) await askToClose(itemId);
  };

  /**
   * A conversation named by its address (a bookmark, a favorite, the address field): its tab comes to the front, or it
   * is brought back from the archive or its project's shelf. Null when it is gone.
   */
  const openConversation = async (threadId: string, background: boolean): Promise<string | null> => {
    const tab = state.findAgentItem(threadId);
    if (tab) {
      if (!background) state.activateItem(tab.id);
      keepQuickAtTile(threadId);
      return tab.id;
    }
    const front = state.getActiveItem()?.id;
    const made = await bringBack(threadId);
    // Brought back it comes to the front; asked for in the background, it leaves the front to what was there.
    if (background && made !== null && front !== undefined && state.getActiveItem()?.id === made) state.activateItem(front);
    return made;
  };
  /**
   * A quick chat that is a favorite is shown at its tile, as a page's tab is: out of the quick chats' folder and into
   * the tile. A project's conversation stays in its folder; its tile leads there.
   */
  const keepQuickAtTile = (threadId: string): void => {
    const tab = state.findAgentItem(threadId);
    const task = tasks.ofThread(threadId);
    const favorite = state.findFavoriteByUrl(conversationAddress(threadId));
    if (!tab || !task || !favorite || !tasks.isQuick(task) || (tab.favoriteId ?? null) === favorite.id) return;
    if (state.folderOf(tab.id) !== null) state.removeFromGroup(tab.id);
    if (!state.keepItem(tab.id, { favoriteId: favorite.id })) state.addToGroup(tab.id, state.projectGroup(task.root, path.basename(task.root)).id);
  };
  /** A quick chat's tile is gone: its tab goes back among the quick chats. */
  const backAmongQuick = (itemId: string | undefined): void => {
    const tab = itemId ? state.getItem(itemId) : undefined;
    const task = tab?.kind === 'agent' ? tasks.ofThread(tab.threadId) : undefined;
    if (!tab || !task || !tasks.isQuick(task) || state.folderOf(tab.id) !== null) return;
    state.addToGroup(tab.id, state.projectGroup(task.root, path.basename(task.root)).id);
  };
  const openUrl = (input: string, itemId: string | undefined, background: boolean): string => {
    const active = state.getActiveItem();
    // A conversation's own address opens the conversation, wherever it is kept.
    const named = conversationOfAddress(input);
    if (named) {
      void openConversation(named, background).then((opened) => {
        if (opened === null) send('toast', { message: 'That conversation is no longer here' });
      });
      return itemId ?? active?.id ?? '';
    }
    if (typedPath(input) !== null) {
      void openPlace(input, itemId, background).catch((error: unknown) => send('toast', { message: error instanceof Error ? error.message : String(error) }));
      return itemId ?? active?.id ?? '';
    }
    return openAddress(input, itemId, background);
  };
  /** Text that may name a file or folder of this Mac: it opens as one (main/app/local-files.ts), or is words after all. */
  const openPlace = async (input: string, itemId: string | undefined, background: boolean): Promise<void> => {
    const here = state.windowHere();
    const opening = await deps.fileOpening(input);
    if (opening !== null && 'elsewhere' in opening) return deps.openPathFrom('/', opening.elsewhere);
    windows.within(here, () => void openAddress(opening?.address ?? input, itemId, background));
  };
  const openAddress = (input: string, itemId: string | undefined, background: boolean): string => {
    const active = state.getActiveItem();
    const url = resolveAddressInput(input, settings.get().searchTemplate);
    if (url === '') return itemId ?? active?.id ?? '';
    const decision = decideNavigation(url);
    if (decision.action === 'external') {
      // Typed or pasted by the user: the answer is theirs, not a site's. Nothing is kept from a private space.
      const from = itemId ?? active?.id;
      void broker.requestExternal(url, itemId ?? null, TYPED_ORIGIN, { private: from ? state.isPrivateItem(from) : state.getActiveSpace().private });
      return itemId ?? active?.id ?? '';
    }
    if (decision.action === 'deny') throw new Error(`Blocked: ${decision.reason}`);
    const target = itemId ? state.getItem(itemId) : undefined;
    const item = target?.kind === 'web' ? target : state.createWebItem('', { background });
    tabs.navigate(item.id, url);
    if (!background) tabs.focusActive();
    return item.id;
  };

  return { askToCloseAll, openConversation, keepQuickAtTile, backAmongQuick, openUrl };
}
