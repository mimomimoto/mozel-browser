// A page's own conversation (shared/page-chat.ts): one per tab, in a panel at the right of its pane. This file creates
// it the first time the user asks about a page, opens and closes its panel, tells its agent about the page when a user
// turn begins (the engine's `turnContext`), and releases it when its tab closes: kept as a quick chat in History ›
// Archived, or deleted when it is empty or was in a private space.
//
// What leaves the page: its title and address, its readable text (the reader view's article, else its visible text,
// cut to PAGE_TEXT_MAX) and its selected text. These are read in Mozel's own isolated world, and only when the user's
// question goes to this conversation's agent. Nothing is read from a page for any other conversation, and nothing is
// sent to the page.

import type { WebContents } from 'electron';
import type { AgentThread } from '../shared/agent.ts';
import type { PageChat, WebItem } from '../shared/ipc.ts';
import { aboutLine, articleText, canChatAbout, needsPage, pageAttachment, pageMessageBefore, PAGE_TEXT_MAX, SELECTION_MAX, snapShotSource } from '../shared/page-chat.ts';
import { PAGE_ELEMENT_WORLD } from '../shared/page-element.ts';
import { extractArticle } from './reader.ts';

/** How long a page may take to report its selection and its text before the question goes without them. */
const SELECTION_WAIT_MS = 400;
const TEXT_WAIT_MS = 4_000;
/** How long a working page conversation whose tab closed gets to come to rest before it is kept. */
const REST_WAIT_MS = 5_000;

interface PageChatDeps {
  /** Every web tab that has a page conversation, and whether it is in a private space now. */
  chats: () => Array<{ item: WebItem; private: boolean }>;
  item: (itemId: string) => WebItem | undefined;
  isPrivate: (itemId: string) => boolean;
  setChat: (itemId: string, chat: PageChat | null) => void;
  /** Creates a conversation for a page, with the agent and model page questions use; throws a readable error. */
  make: (title: string) => Promise<{ threadId: string }>;
  thread: (threadId: string) => AgentThread | undefined;
  /** The page's view while it has one (not while the tab sleeps). */
  contents: (itemId: string) => WebContents | null;
  /** A screenshot of the page as it shows now, or null while it has no view. */
  picture?: (itemId: string) => Promise<{ mediaType: string; data: string } | null>;
  /** Stops a running turn and drops queued messages (the tab closed, nobody will read them). */
  quiet: (threadId: string) => void;
  /** Deletes a conversation for good (an empty one, or one from a private space). */
  letGo: (threadId: string) => void;
  /** Keeps it as a quick chat without a tab: settled in History › Archived, restorable from there. */
  keep: (threadId: string) => Promise<void>;
  /** The user opened its panel: its field takes the keyboard (`keys`: opened by a key, so no motion). */
  focus: (itemId: string, keys: boolean) => void;
  report: (message: string) => void;
  /** A conversation whose tab closed has been kept or released (or failed to be): the rows are redrawn. */
  ended?: () => void;
}

export class PageChats {
  private readonly deps: PageChatDeps;
  /** Each page conversation seen with its tab, by thread: the tab, and whether it was in a private space. */
  private known = new Map<string, { itemId: string; private: boolean }>();
  /** Tabs whose conversation is being created: a second press waits for the first. */
  private making = new Map<string, Promise<string>>();
  /** Conversations whose tab closed and which are being kept or released: still the page's, never a quick chat row. */
  private endingNow = new Set<string>();

  constructor(deps: PageChatDeps) {
    this.deps = deps;
  }

  /** Whether this conversation's tab closed and it is being kept or released (it has no row of its own meanwhile). */
  ending(threadId: string): boolean {
    return this.endingNow.has(threadId);
  }

  /** The tab whose page conversation this is, or null. */
  ownerOf(threadId: string): string | null {
    const seen = this.known.get(threadId);
    if (seen && this.deps.item(seen.itemId)?.pageChat?.threadId === threadId) return seen.itemId;
    return this.deps.chats().find(({ item }) => item.pageChat?.threadId === threadId)?.item.id ?? null;
  }

  /**
   * Opens the panel of a page's conversation, creating the conversation the first time; its field takes the keyboard.
   * Refused for anything that is not a web page (Mozel's own pages, the browser's, an empty tab).
   */
  async open(itemId: string, keys: boolean): Promise<{ threadId: string }> {
    const item = this.deps.item(itemId);
    if (!item) throw new Error('That tab is gone');
    if (!canChatAbout(item.url)) throw new Error('Questions are asked about a web page: open one first');
    const had = item.pageChat;
    if (had && this.deps.thread(had.threadId)) {
      if (!had.open) this.deps.setChat(itemId, { ...had, open: true });
      this.deps.focus(itemId, keys);
      return { threadId: had.threadId };
    }
    let made = this.making.get(itemId);
    if (!made) {
      made = this.deps
        .make(item.title.trim() || item.url)
        .then(({ threadId }) => threadId)
        .finally(() => this.making.delete(itemId));
      this.making.set(itemId, made);
    }
    const threadId = await made;
    // The tab closed meanwhile: its conversation, still empty, goes with it.
    if (!this.deps.item(itemId)) {
      this.deps.letGo(threadId);
      throw new Error('That tab is gone');
    }
    if (this.deps.item(itemId)?.pageChat?.threadId !== threadId) this.deps.setChat(itemId, { threadId, open: true, about: '' });
    this.known.set(threadId, { itemId, private: this.deps.isPrivate(itemId) });
    this.deps.focus(itemId, keys);
    return { threadId };
  }

  /** Hides the panel; the conversation stays with its tab and reopens where it was. */
  close(itemId: string): void {
    const chat = this.deps.item(itemId)?.pageChat;
    if (chat?.open) this.deps.setChat(itemId, { ...chat, open: false });
  }

  /**
   * The context sent with a user question to a page's conversation, asked by the engine as the turn begins: the page when
   * its agent has not seen this document yet, and the selected text whenever there is some. Read from the tab as it is
   * now. Null for any other conversation, and when there is nothing to add.
   */
  async context(thread: AgentThread): Promise<{ context: string; notice: string } | null> {
    const itemId = this.ownerOf(thread.id);
    const item = itemId ? this.deps.item(itemId) : undefined;
    const chat = item?.pageChat;
    if (!item || !chat || chat.threadId !== thread.id || !canChatAbout(item.url)) return null;
    const contents = this.deps.contents(item.id);
    const live = contents && !contents.isDestroyed() ? contents : null;
    const fresh = needsPage(chat.about, item.url);
    const selection = live ? await readSelection(live) : '';
    if (!fresh && selection === '') return null;
    let text: string | null = null;
    let unread = false;
    if (fresh) {
      text = live ? await readText(live) : null;
      unread = text === null;
    }
    // The tab closed or navigated while it was read: what was read is not this page's.
    const now = this.deps.item(item.id);
    if (!now || now.url !== item.url || now.pageChat?.threadId !== thread.id) return null;
    if (fresh) this.deps.setChat(item.id, { ...now.pageChat, about: item.url });
    return {
      context: pageAttachment({ title: item.title, url: item.url, text, selection, unread }),
      notice: fresh ? aboutLine(item.title || item.url, chat.about === '', selection !== '') : 'With the selection',
    };
  }

  /**
   * The context sent with a question to a page's T3 thread: the first time and after each navigation, a screenshot of the
   * page with the page's text as the window's accessible text, plus a line naming it; the selected text whenever there
   * is some. Null for any other thread, and when there is nothing to add.
   */
  async forT3(threadId: string): Promise<{ before: string; label: string; images: Array<{ mediaType: string; data: string; name: string; source: Record<string, unknown> }> } | null> {
    const itemId = this.ownerOf(threadId);
    const item = itemId ? this.deps.item(itemId) : undefined;
    const chat = item?.pageChat;
    if (!item || !chat || chat.threadId !== threadId || !canChatAbout(item.url)) return null;
    const contents = this.deps.contents(item.id);
    const live = contents && !contents.isDestroyed() ? contents : null;
    const first = chat.about === '';
    const fresh = needsPage(chat.about, item.url);
    const selection = live ? await readSelection(live) : '';
    if (!fresh && selection === '') return null;
    let text: string | null = null;
    let picture: { mediaType: string; data: string } | null = null;
    if (fresh) {
      [text, picture] = await Promise.all([live ? readText(live) : Promise.resolve(null), live && this.deps.picture ? this.deps.picture(item.id) : Promise.resolve(null)]);
    }
    // The tab closed or navigated while it was read: what was read is not this page's.
    const now = this.deps.item(item.id);
    if (!now || now.url !== item.url || now.pageChat?.threadId !== threadId) return null;
    if (fresh) this.deps.setChat(item.id, { ...now.pageChat, about: item.url });
    const images = fresh && picture ? [{ ...picture, name: 'page.jpg', source: snapShotSource({ title: item.title, text }) }] : [];
    return { before: pageMessageBefore({ title: item.title, url: item.url, selection, unread: fresh && text === null }, first, fresh), label: `Page “${item.title || item.url}”`, images };
  }

  /**
   * The tabs changed: a page conversation whose tab is gone (closed, archived, or removed with its space) is released:
   * kept as a quick chat if it has content and was not in a private space, deleted otherwise.
   */
  reconcile(): void {
    const now = new Map<string, { itemId: string; private: boolean }>();
    for (const { item, private: inPrivate } of this.deps.chats()) if (item.pageChat) now.set(item.pageChat.threadId, { itemId: item.id, private: inPrivate });
    for (const [threadId, was] of this.known) {
      if (now.has(threadId)) continue;
      void this.finish(threadId, was.private);
    }
    this.known = now;
  }

  /** At startup, a tab whose conversation no longer exists loses its reference, so its panel shows nothing stale. */
  startup(): void {
    for (const { item } of this.deps.chats()) if (item.pageChat && !this.deps.thread(item.pageChat.threadId)) this.deps.setChat(item.id, null);
    this.reconcile();
  }

  /** Ends a conversation whose tab closed: marked as ending until kept or released, then the rows are redrawn. */
  private async finish(threadId: string, inPrivate: boolean): Promise<void> {
    if (this.endingNow.has(threadId)) return;
    this.endingNow.add(threadId);
    try {
      await this.end(threadId, inPrivate);
    } catch (error) {
      console.warn('[page-chat] a page conversation could not be kept:', error);
    } finally {
      this.endingNow.delete(threadId);
      this.deps.ended?.();
    }
  }

  private async end(threadId: string, inPrivate: boolean): Promise<void> {
    const thread = this.deps.thread(threadId);
    if (!thread) return;
    // A private space keeps nothing; a conversation with no turns has nothing to keep.
    if (inPrivate || thread.turns.length === 0) {
      this.deps.letGo(threadId);
      return;
    }
    if (thread.settled !== null) return;
    if (!rests(thread)) {
      this.deps.quiet(threadId);
      const until = Date.now() + REST_WAIT_MS;
      while (Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const now = this.deps.thread(threadId);
        if (!now) return;
        if (rests(now)) break;
      }
    }
    await this.deps.keep(threadId);
  }
}

/** A conversation that is not working, has no pending request and no queued message. */
export function rests(thread: AgentThread): boolean {
  return thread.requests.length === 0 && thread.queue.length === 0 && thread.status !== 'working' && thread.status !== 'starting' && thread.status !== 'waiting' && thread.turns.at(-1)?.status !== 'running';
}

/** The page's selected text, read in Mozel's isolated world and capped; '' when the page does not answer in time. */
async function readSelection(contents: WebContents): Promise<string> {
  const asked = contents.executeJavaScriptInIsolatedWorld(PAGE_ELEMENT_WORLD, [{ code: 'String(globalThis.getSelection?.() ?? "")' }]).then(
    (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, SELECTION_MAX * 2) : ''),
    () => '',
  );
  return Promise.race([asked, new Promise<string>((resolve) => setTimeout(() => resolve(''), SELECTION_WAIT_MS))]);
}

/**
 * The page's readable text: the reader view's article when the page has one, else the body's `innerText`, both read in
 * Mozel's isolated world. Null when the page does not answer in time.
 */
export async function readText(contents: WebContents): Promise<string | null> {
  const article = await extractArticle(contents, { world: PAGE_ELEMENT_WORLD, maxText: PAGE_TEXT_MAX }).catch(() => null);
  if (article) return articleText(article);
  const shown = contents.executeJavaScriptInIsolatedWorld(PAGE_ELEMENT_WORLD, [{ code: `String(document.body?.innerText ?? '').slice(0, ${PAGE_TEXT_MAX * 2})` }]).then(
    (value: unknown) => (typeof value === 'string' ? value : null),
    () => null,
  );
  return Promise.race([shown, new Promise<null>((resolve) => setTimeout(() => resolve(null), TEXT_WAIT_MS))]);
}
