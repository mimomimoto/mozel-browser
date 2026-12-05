// A page's own conversation (shared/page-chat.ts): one per tab, in a panel at the right of its pane.
// This file keeps them: it makes one the first time the user asks about a page, opens and closes its panel, tells its
// agent the page when a turn of the user's begins (the engine's `turnContext`), and lets it go when its tab goes: kept as
// a quick chat in History › Archived, or gone for good when it said nothing or stood in a private space.
//
// What leaves the page: its title and address, its readable text (the reader view's reading, else its visible text; cut
// to PAGE_TEXT_MAX) and the words selected on it, read in a world of Mozel's own and only when a question of the user's
// goes to this conversation's agent. Nothing is read from a page for any other conversation, and nothing goes to the page.

import type { WebContents } from 'electron';
import type { AgentThread } from '../shared/agent.ts';
import type { PageChat, WebItem } from '../shared/ipc.ts';
import { aboutLine, articleText, canChatAbout, needsPage, pageAttachment, pageMessageBefore, PAGE_TEXT_MAX, SELECTION_MAX, snapShotSource } from '../shared/page-chat.ts';
import { PAGE_ELEMENT_WORLD } from '../shared/page-element.ts';
import { extractArticle } from './reader.ts';

/** How long a page may take to say what is selected on it, and to give its text, before the question goes without. */
const SELECTION_WAIT_MS = 400;
const TEXT_WAIT_MS = 4_000;
/** How long a page's conversation that was at work when its tab went is given to come to rest before it is kept. */
const REST_WAIT_MS = 5_000;

export interface PageChatDeps {
  /** Every web tab that has a page conversation, and whether it stands in a private space now. */
  chats: () => Array<{ item: WebItem; private: boolean }>;
  item: (itemId: string) => WebItem | undefined;
  isPrivate: (itemId: string) => boolean;
  setChat: (itemId: string, chat: PageChat | null) => void;
  /** A new conversation for a page, with the agent and the model page questions are answered by; why not, in words. */
  make: (title: string) => Promise<{ threadId: string }>;
  thread: (threadId: string) => AgentThread | undefined;
  /** The page's view while it has one (not while it sleeps). */
  contents: (itemId: string) => WebContents | null;
  /** A picture of the page as it shows now (T3's SnapShot), or null while it has no view. */
  picture?: (itemId: string) => Promise<{ mediaType: string; data: string } | null>;
  /** Stops a turn that runs and takes out what waits (the tab went: nobody is there to read it). */
  quiet: (threadId: string) => void;
  /** Lets a conversation go for good (one that said nothing, or a private space's). */
  letGo: (threadId: string) => void;
  /** Keeps it as a quick chat without a tab: settled, in History › Archived, to be brought back from there. */
  keep: (threadId: string) => Promise<void>;
  /** Its panel was opened by the user: its field takes the keyboard (`keys`: by a key, no motion). */
  focus: (itemId: string, keys: boolean) => void;
  report: (message: string) => void;
}

export class PageChats {
  private readonly deps: PageChatDeps;
  /** Each page conversation that was seen with its tab, by its thread: the tab, and whether it stood in a private space. */
  private known = new Map<string, { itemId: string; private: boolean }>();
  /** The tabs whose conversation is being made: a second press waits for the first. */
  private making = new Map<string, Promise<string>>();

  constructor(deps: PageChatDeps) {
    this.deps = deps;
  }

  /** The tab whose page conversation this is, or null. */
  ownerOf(threadId: string): string | null {
    const seen = this.known.get(threadId);
    if (seen && this.deps.item(seen.itemId)?.pageChat?.threadId === threadId) return seen.itemId;
    return this.deps.chats().find(({ item }) => item.pageChat?.threadId === threadId)?.item.id ?? null;
  }

  /**
   * Opens the panel of a page's conversation, making the conversation the first time; its field takes the keyboard.
   * Refused on what is no page of the web or of the user's (Mozel's own pages, the browser's, an empty tab).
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
    // The tab went meanwhile: its conversation goes with it (it has said nothing).
    if (!this.deps.item(itemId)) {
      this.deps.letGo(threadId);
      throw new Error('That tab is gone');
    }
    if (this.deps.item(itemId)?.pageChat?.threadId !== threadId) this.deps.setChat(itemId, { threadId, open: true, about: '' });
    this.known.set(threadId, { itemId, private: this.deps.isPrivate(itemId) });
    this.deps.focus(itemId, keys);
    return { threadId };
  }

  /** Puts the panel away; the conversation stays with its tab, and opens again where it was. */
  close(itemId: string): void {
    const chat = this.deps.item(itemId)?.pageChat;
    if (chat?.open) this.deps.setChat(itemId, { ...chat, open: false });
  }

  /**
   * What goes with a question of the user's to a page's conversation (the engine asks as the turn begins): the page, when
   * its agent has not been told of this document yet; the words selected on it, whenever there are some. Read from the
   * tab as it is now. Null for any other conversation, and when there is nothing to add.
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
    // The tab went, or went on to another page, while it was read: what was read is not this page's.
    const now = this.deps.item(item.id);
    if (!now || now.url !== item.url || now.pageChat?.threadId !== thread.id) return null;
    if (fresh) this.deps.setChat(item.id, { ...now.pageChat, about: item.url });
    return {
      context: pageAttachment({ title: item.title, url: item.url, text, selection, unread }),
      notice: fresh ? aboutLine(item.title || item.url, chat.about === '', selection !== '') : 'With the selection',
    };
  }

  /**
   * What goes with a question to a page's T3 thread (decision 0015 D1): the first time, and again after another document,
   * the page as T3's SnapShot (its picture with the page's text as the window's accessible text) and a line naming it; the
   * words selected on the page whenever there are some. Null for any other thread, and when there is nothing to add.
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
    // The tab went, or went on to another page, while it was read: what was read is not this page's.
    const now = this.deps.item(item.id);
    if (!now || now.url !== item.url || now.pageChat?.threadId !== threadId) return null;
    if (fresh) this.deps.setChat(item.id, { ...now.pageChat, about: item.url });
    const images = fresh && picture ? [{ ...picture, name: 'page.jpg', source: snapShotSource({ title: item.title, text }) }] : [];
    return { before: pageMessageBefore({ title: item.title, url: item.url, selection, unread: fresh && text === null }, first, fresh), label: `Page “${item.title || item.url}”`, images };
  }

  /**
   * The tabs changed: a page conversation whose tab has gone (closed, archived with stale tabs, taken with its space) is
   * let go: kept as a quick chat where it said something, unless it stood in a private space; gone for good otherwise.
   */
  reconcile(): void {
    const now = new Map<string, { itemId: string; private: boolean }>();
    for (const { item, private: inPrivate } of this.deps.chats()) if (item.pageChat) now.set(item.pageChat.threadId, { itemId: item.id, private: inPrivate });
    for (const [threadId, was] of this.known) {
      if (now.has(threadId)) continue;
      void this.end(threadId, was.private).catch((error: unknown) => console.warn('[page-chat] a page conversation could not be kept:', error));
    }
    this.known = now;
  }

  /** At start: a tab whose conversation is no longer kept has none (its panel shows nothing of before). */
  startup(): void {
    for (const { item } of this.deps.chats()) if (item.pageChat && !this.deps.thread(item.pageChat.threadId)) this.deps.setChat(item.id, null);
    this.reconcile();
  }

  private async end(threadId: string, inPrivate: boolean): Promise<void> {
    const thread = this.deps.thread(threadId);
    if (!thread) return;
    // A private space's keeps nothing after it; one where nothing was asked has nothing to keep.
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

/** A conversation that neither works nor asks nor has a message waiting. */
function rests(thread: AgentThread): boolean {
  return thread.requests.length === 0 && thread.queue.length === 0 && thread.status !== 'working' && thread.status !== 'starting' && thread.status !== 'waiting' && thread.turns.at(-1)?.status !== 'running';
}

/** What is selected on the page, read in Mozel's own world, no longer than a selection may be; '' where the page does not say in time. */
async function readSelection(contents: WebContents): Promise<string> {
  const asked = contents.executeJavaScriptInIsolatedWorld(PAGE_ELEMENT_WORLD, [{ code: 'String(globalThis.getSelection?.() ?? "")' }]).then(
    (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, SELECTION_MAX * 2) : ''),
    () => '',
  );
  return Promise.race([asked, new Promise<string>((resolve) => setTimeout(() => resolve(''), SELECTION_WAIT_MS))]);
}

/**
 * The page's readable text: the reader view's article where the page reads as one, else the text the page shows
 * (`innerText` of its body), both read in Mozel's own world. Null where the page does not answer in time.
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
