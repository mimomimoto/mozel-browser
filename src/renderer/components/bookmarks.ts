// BookmarksPanel: the library of saved pages and splits, in a drawer beside the stage. A folder tree (nested paths
// like "Work/Docs") above the selected folder's entries, one filter over everything. Bookmarks and folders move by
// drag; tabs and splits dragged from the sidebar land here too. Rows open the page (⌘-click in the background), rename
// on double-click, and carry the same context menu as the sidebar (main owns the menus).

import { KEPT_TITLE_MAX, type Bookmark, type Item } from '../../shared/ipc.ts';
import { leaves } from '../../shared/layout.ts';
import { displayHost } from '../../shared/url.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import { api } from '../lib/api.ts';
import { confirmed } from '../lib/ask.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { emptyPlanet } from '../lib/dots.ts';
import { withMod } from '../lib/platform.ts';
import type { Store, UiState } from '../store.ts';
import { searchForm } from '../../shared/tab-filter.ts';
import { sameThreadRows } from '../../shared/thread-rows.ts';
import { conversationOfAddress } from '../../shared/agent.ts';
import { conversationLine, conversationMark } from '../lib/conversation-mark.ts';

interface BookmarksPanelDeps {
  onError: (message: string) => void;
  /** The sidebar's current drag, so a tab or split can be dropped onto a folder or row. */
  dragging: () => { itemId: string | null; splitId: string | null };
  endDrag: () => void;
}

interface FolderNode {
  path: string;
  name: string;
  children: FolderNode[];
  /** Bookmarks directly in this folder. */
  own: Bookmark[];
  /** Bookmarks in this folder and every subfolder. */
  total: number;
}

export class BookmarksPanel {
  private readonly treeEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly filter: HTMLInputElement;
  private readonly countEl: HTMLElement;
  private readonly deps: BookmarksPanelDeps;
  private readonly store: Store;
  /** '' is the root ("All bookmarks"). */
  private selected = '';
  private editing: { kind: 'bookmark' | 'folder'; id: string } | null = null;
  /** The name being typed, and whose it is: a row drawn anew goes on with it. */
  private draft: { id: string; value: string } | null = null;
  /** True while `render` rebuilds the rows (see there). */
  private drawing = false;
  /** The state the rows were last drawn from. */
  private drawnFrom: UiState | null = null;
  private draggingBookmark: string | null = null;
  private draggingFolder: string | null = null;
  private cursor: string | null = null;
  /** Where the cursor was last drawn: only a cursor that moved brings its row into sight. */
  private cursorShown: string | null = null;
  /** Folders made with "New Folder" that hold nothing yet, by space (folders exist through their bookmarks). */
  private readonly pendingBySpace = new Map<string, Set<string>>();

  constructor(root: HTMLElement, store: Store, deps: BookmarksPanelDeps) {
    this.store = store;
    this.deps = deps;
    this.filter = h('input', { class: 'field', placeholder: 'Filter bookmarks…', spellcheck: false, attrs: { 'aria-label': 'Filter bookmarks' } });
    this.filter.addEventListener('input', () => this.render());
    this.filter.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.moveCursor(1);
      } else if (event.key === 'Escape' && this.filter.value) {
        event.stopPropagation();
        this.filter.value = '';
        this.render();
      }
    });
    this.countEl = h('span', { class: 'sub' });
    this.treeEl = h('div', { class: 'bm-tree', attrs: { role: 'tree', 'aria-label': 'Folders' } });
    this.listEl = h('div', { class: 'bm-list', tabIndex: 0, attrs: { role: 'listbox', 'aria-label': 'Bookmarks' } });
    this.listEl.addEventListener('keydown', (event) => this.onListKey(event));
    // The list survives every render, so its listeners are installed once.
    this.installListDrop(this.listEl);
    // Moving onto another element fires only `dragenter`: accept it as dragover does, or a drop released right then is
    // refused (the sidebar's list does the same).
    root.addEventListener('dragenter', (event) => {
      const drag = this.deps.dragging();
      if (this.draggingBookmark !== null || this.draggingFolder !== null || drag.itemId || drag.splitId) event.preventDefault();
    });
    root.classList.add('panel', 'bookmarks');
    root.append(
      h(
        'div',
        { class: 'head' },
        h('h1', {}, 'Bookmarks'),
        this.countEl,
        h('span', { class: 'spacer' }),
        this.filter,
        h('button', { class: 'btn ghost', title: 'New folder', on: { click: () => this.newFolder() } }, icon('folder', 14), 'New Folder'),
      ),
      h('p', { class: 'sub small' }, 'The same bookmarks as the sidebar card, with room to work: drag rows between folders, double-click to rename. Dropping a tab here moves it out of the tab list.'),
      h('div', { class: 'bm-grid' }, this.treeEl, this.listEl),
    );
    this.store.subscribe((state) => {
      if (state.panel === 'bookmarks' && !this.shows(state)) this.render();
    });
  }

  /**
   * Whether the rows already show what `now` holds for them. They are drawn anew only when they do not: the window
   * changes several times a second while pages load and agents work, and a row drawn anew is gone from under a press.
   */
  private shows(now: UiState): boolean {
    const was = this.drawnFrom;
    if (!was || was.snapshot === null || now.snapshot === null) return false;
    const about = ({ snapshot }: UiState): unknown[] => {
      const space = snapshot!.spaces.find((one) => one.id === snapshot!.activeSpaceId);
      const front = space?.activeItemId ? snapshot!.items[space.activeItemId] : undefined;
      return [snapshot!.bookmarks, snapshot!.collapsedFolders, space?.id, space?.name, front?.kind === 'web' ? front.url : ''];
    };
    const [before, after] = [about(was), about(now)];
    if (before.some((one, i) => one !== after[i])) return false;
    // A conversation's row wears its state and says its last words, once it rests.
    const talks = now.snapshot.bookmarks.some((one) => !one.split && conversationOfAddress(one.url) !== null);
    return !talks || (was.tasks === now.tasks && was.taskChanges === now.taskChanges && sameThreadRows(was.threads, now.threads));
  }

  focus(): void {
    this.filter.focus();
  }

  /** A native menu requested a rename (a bookmark id, or a folder path). */
  startRename(kind: 'bookmark' | 'folder', id: string): void {
    this.editing = { kind, id };
    if (kind === 'bookmark') {
      const bookmark = this.bookmarks().find((b) => b.id === id);
      if (bookmark) this.selected = bookmark.folder ?? '';
    } else {
      this.selected = id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '';
    }
    this.render();
  }

  /** Both drags end here so a cancelled drag never leaves a stale source. */
  cancelDrag(): void {
    this.draggingBookmark = null;
    this.draggingFolder = null;
    for (const el of document.querySelectorAll('.bookmarks .dragging, .bookmarks .drop, .bookmarks .drop-before, .bookmarks .drop-after')) {
      el.classList.remove('dragging', 'drop', 'drop-before', 'drop-after');
    }
  }

  /** A folder that holds nothing was removed from its menu, with the empty ones in it. */
  forgetFolder(folder: string): void {
    for (const path of [...this.pendingFolders]) if (path === folder || path.startsWith(`${folder}/`)) this.pendingFolders.delete(path);
    this.render();
  }

  // ----- data ---------------------------------------------------------------------

  /** The open space's folders that hold nothing yet. */
  private get pendingFolders(): Set<string> {
    const spaceId = this.store.activeSpace()?.id ?? '';
    const pending = this.pendingBySpace.get(spaceId) ?? new Set<string>();
    this.pendingBySpace.set(spaceId, pending);
    return pending;
  }

  private bookmarks(): Bookmark[] {
    return this.store.state.snapshot?.bookmarks ?? [];
  }

  private tree(): FolderNode {
    const root: FolderNode = { path: '', name: 'All bookmarks', children: [], own: [], total: 0 };
    const nodes = new Map<string, FolderNode>([['', root]]);
    const nodeFor = (path: string): FolderNode => {
      const existing = nodes.get(path);
      if (existing) return existing;
      const parentPath = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      const parent = nodeFor(parentPath);
      const node: FolderNode = { path, name: path.includes('/') ? path.slice(path.lastIndexOf('/') + 1) : path, children: [], own: [], total: 0 };
      parent.children.push(node);
      nodes.set(path, node);
      return node;
    };
    for (const bookmark of this.bookmarks()) {
      nodeFor(bookmark.folder ?? '').own.push(bookmark);
      for (let p: string | null = bookmark.folder ?? ''; p !== null; p = p === '' ? null : p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '') nodes.get(p)!.total += 1;
    }
    // Empty folders (just made, or being named) still need a node to render; they drop out once filled.
    for (const pending of [...this.pendingFolders]) {
      if (nodes.has(pending) && nodes.get(pending)!.total > 0) this.pendingFolders.delete(pending);
      else nodeFor(pending);
    }
    if (this.editing?.kind === 'folder' && !nodes.has(this.editing.id)) nodeFor(this.editing.id);
    return root;
  }

  private matches(bookmark: Bookmark, query: string): boolean {
    if (!query) return true;
    return searchForm(`${bookmark.title} ${bookmark.url} ${bookmark.folder ?? ''}`).includes(query);
  }

  // ----- rendering ------------------------------------------------------------------

  /**
   * Draws the tree and the list. Meanwhile a name field being typed in loses focus because its row is removed, not
   * because the user left it: that blur must not end the rename. The field comes back with the new row, with what was
   * typed and its caret.
   */
  private render(): void {
    const typed = document.activeElement;
    const caret = typed instanceof HTMLInputElement && typed.matches('.rename') && (this.treeEl.contains(typed) || this.listEl.contains(typed)) ? { start: typed.selectionStart, end: typed.selectionEnd } : null;
    this.drawnFrom = this.store.state;
    this.drawing = true;
    try {
      this.draw();
    } finally {
      this.drawing = false;
    }
    const field = caret ? (this.listEl.querySelector<HTMLInputElement>('input.rename') ?? this.treeEl.querySelector<HTMLInputElement>('input.rename')) : null;
    if (!field || !caret) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(caret.start, caret.end);
  }

  private draw(): void {
    const all = this.bookmarks();
    const query = searchForm(this.filter.value.trim());
    const collapsed = new Set(this.store.state.snapshot?.collapsedFolders ?? []);
    const root = this.tree();
    const folders = new Set<string>();
    const walk = (node: FolderNode): void => {
      folders.add(node.path);
      node.children.forEach(walk);
    };
    walk(root);
    if (!folders.has(this.selected)) this.selected = '';
    // Each space has its own bookmarks: the head names the space.
    const space = this.store.activeSpace();
    this.countEl.textContent = `${all.length} bookmark${all.length === 1 ? '' : 's'}${space ? ` in ${space.name}` : ''}`;

    clear(this.treeEl);
    this.treeEl.appendChild(this.folderRow(root, 0, false));
    const renderChildren = (node: FolderNode, depth: number): void => {
      for (const child of node.children.sort((a, b) => a.name.localeCompare(b.name))) {
        const isCollapsed = collapsed.has(child.path) && !(this.editing?.kind === 'folder' && this.editing.id.startsWith(`${child.path}/`));
        this.treeEl.appendChild(this.folderRow(child, depth, isCollapsed));
        if (!isCollapsed) renderChildren(child, depth + 1);
      }
    };
    renderChildren(root, 1);

    clear(this.listEl);
    const shown = query ? all.filter((b) => this.matches(b, query)) : all.filter((b) => (b.folder ?? '') === this.selected);
    if (shown.length === 0) {
      this.listEl.appendChild(
        h(
          'div',
          { class: 'empty-list' },
          query ? null : emptyPlanet(),
          h('div', {}, query ? 'No matches' : all.length === 0 ? 'No bookmarks yet.' : 'This folder is empty.'),
          h('div', { class: 'small' }, query ? '' : 'Drop a tab on the Bookmarks card in the sidebar to save its page.'),
        ),
      );
      return;
    }
    const activeUrl = this.store.activeItem()?.kind === 'web' ? (this.store.activeItem() as { url: string }).url : '';
    for (const bookmark of shown) this.listEl.appendChild(this.bookmarkRow(bookmark, bookmark.url === activeUrl, Boolean(query)));
    this.applyCursor();
  }

  private folderRow(node: FolderNode, depth: number, isCollapsed: boolean): HTMLElement {
    const isRoot = node.path === '';
    const editing = this.editing?.kind === 'folder' && this.editing.id === node.path;
    const name = editing
      ? this.inlineRename(node.name, (value) => void api.invoke('bookmark:folder-rename', { folder: node.path, name: value }).catch(this.report), 'name')
      : h('span', { class: 'name' }, node.name);
    const row: HTMLElement = h(
      'div',
      {
        class: `bm-folder${this.selected === node.path ? ' selected' : ''}${isRoot ? ' root' : ''}`,
        dataset: { path: node.path },
        attrs: { draggable: isRoot ? 'false' : 'true', role: 'treeitem', 'aria-selected': String(this.selected === node.path) },
        style: { paddingLeft: `${8 + depth * 16}px` },
        title: isRoot ? 'Every bookmark, in every folder' : `${node.path.replace(/\//g, ' › ')} · double-click to rename`,
        on: {
          click: (event) => {
            if ((event.target as HTMLElement).closest('input, .chev')) return;
            this.selected = node.path;
            this.filter.value = '';
            this.render();
          },
          dblclick: (event) => {
            if (isRoot) return;
            event.stopPropagation();
            this.editing = { kind: 'folder', id: node.path };
            this.render();
          },
          contextmenu: (event) => {
            if (isRoot) return;
            event.preventDefault();
            void api.invoke('bookmark:folder-menu', { folder: node.path, x: event.clientX, y: event.clientY }).catch(this.report);
          },
          dragstart: (event) => {
            if (isRoot || (event.target as HTMLElement).closest('input')) return event.preventDefault();
            this.draggingFolder = node.path;
            row.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', `folder:${node.path}`);
          },
          dragend: () => this.cancelDrag(),
        },
      },
      isRoot
        ? h('span', { class: 'chev none' })
        : h(
            'button',
            {
              class: `chev${isCollapsed ? '' : ' open'}${node.children.length ? '' : ' none'}`,
              title: isCollapsed ? 'Expand' : 'Collapse',
              on: { click: () => void api.invoke('bookmark:folder-toggle', { folder: node.path }).catch(this.report) },
            },
            icon('chevron', 11),
          ),
      icon(isRoot ? 'bookmark' : 'folder', 13),
      name,
      h('span', { class: 'count' }, String(node.total)),
      // Delete folder, as in the sidebar's card: confirmed first when it holds anything.
      isRoot || editing
        ? null
        : h(
            'button',
            {
              class: 'iconbtn sm close',
              title: 'Remove the folder',
              on: {
                click: (event) => {
                  event.stopPropagation();
                  const count = node.total;
                  const remove = (): void => {
                    this.pendingFolders.delete(node.path);
                    if (count === 0) this.render();
                    else void api.invoke('bookmark:folder-remove', { folder: node.path }).catch(this.report);
                  };
                  if (count === 0) return remove();
                  void confirmed(destroyQuestion({ icon: 'folder', title: `Remove “${node.name}” and its ${count} ${count === 1 ? 'bookmark' : 'bookmarks'}?`, deed: count === 1 ? 'Remove 1 Bookmark' : `Remove ${count} Bookmarks` }), () => row).then((yes) => {
                    if (yes) remove();
                  });
                },
                dblclick: (event) => event.stopPropagation(),
              },
            },
            icon('x', 11),
          ),
    );
    const accepts = (): boolean => {
      const drag = this.deps.dragging();
      if (this.draggingFolder !== null) return !isRoot ? this.draggingFolder !== node.path && !node.path.startsWith(`${this.draggingFolder}/`) : this.draggingFolder.includes('/');
      if (this.draggingBookmark !== null) return (this.bookmarks().find((b) => b.id === this.draggingBookmark)?.folder ?? '') !== node.path;
      return Boolean(drag.itemId || drag.splitId);
    };
    row.addEventListener('dragover', (event) => {
      if (!accepts()) return;
      event.preventDefault();
      row.classList.add('drop');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop'));
    row.addEventListener('drop', (event) => {
      row.classList.remove('drop');
      if (!accepts()) return;
      event.preventDefault();
      event.stopPropagation();
      const folder = isRoot ? null : node.path;
      if (this.draggingFolder !== null) void api.invoke('bookmark:folder-move', { folder: this.draggingFolder, into: folder }).catch(this.report);
      else if (this.draggingBookmark !== null) void api.invoke('bookmark:update', { id: this.draggingBookmark, folder }).catch(this.report);
      else this.saveDragged(folder, undefined, event.altKey);
      this.cancelDrag();
    });
    return row;
  }

  private bookmarkRow(bookmark: Bookmark, active: boolean, showFolder: boolean): HTMLElement {
    const editing = this.editing?.kind === 'bookmark' && this.editing.id === bookmark.id;
    const title = bookmark.title || (bookmark.split ? 'Split' : displayHost(bookmark.url));
    const label = editing
      ? this.inlineRename(title, (value) => void api.invoke('bookmark:update', { id: bookmark.id, title: value.slice(0, KEPT_TITLE_MAX) }).catch(this.report), 'title')
      : h('span', { class: 'title' }, title);
    // A conversation saved by its address: its figure and its last message.
    const named = bookmark.split ? null : conversationOfAddress(bookmark.url);
    const detail = bookmark.split
      ? `${leaves(bookmark.split.root).length} panes · ${leaves(bookmark.split.root).map((slot) => slot.title || slot.kind).join(', ')}`
      : named
        ? conversationLine(named, this.store.state) || 'Conversation'
        : displayHost(bookmark.url);
    const row: HTMLElement = h(
      'div',
      {
        class: `bm-row${active ? ' active' : ''}${this.cursor === bookmark.id ? ' kbd' : ''}`,
        dataset: { id: bookmark.id },
        attrs: { draggable: 'true', role: 'option', 'aria-selected': String(this.cursor === bookmark.id) },
        title: bookmark.split ? 'Opens the saved panes side by side' : `${bookmark.url}\nClick to open · double-click to rename`,
        on: {
          click: (event) => {
            if ((event.target as HTMLElement).closest('input, button')) return;
            this.cursor = bookmark.id;
            void api.invoke('bookmark:open', { id: bookmark.id, background: withMod(event) }).catch(this.report);
          },
          auxclick: (event) => {
            if (event.button === 1) void api.invoke('bookmark:open', { id: bookmark.id, background: true }).catch(this.report);
          },
          dblclick: (event) => {
            if ((event.target as HTMLElement).closest('button')) return;
            event.stopPropagation();
            this.editing = { kind: 'bookmark', id: bookmark.id };
            this.render();
          },
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('bookmark:context-menu', { id: bookmark.id, x: event.clientX, y: event.clientY }).catch(this.report);
          },
          dragstart: (event) => {
            if ((event.target as HTMLElement).closest('input')) return event.preventDefault();
            this.draggingBookmark = bookmark.id;
            row.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', bookmark.url);
          },
          dragend: () => this.cancelDrag(),
          dragover: (event) => {
            const drag = this.deps.dragging();
            const landing = this.draggingBookmark ? this.draggingBookmark !== bookmark.id : Boolean(drag.itemId || drag.splitId);
            if (!landing) return;
            event.preventDefault();
            event.stopPropagation();
            const rect = row.getBoundingClientRect();
            const after = event.clientY > rect.top + rect.height / 2;
            row.classList.toggle('drop-after', after);
            row.classList.toggle('drop-before', !after);
          },
          dragleave: () => row.classList.remove('drop-before', 'drop-after'),
          drop: (event) => {
            const rect = row.getBoundingClientRect();
            const after = event.clientY > rect.top + rect.height / 2;
            row.classList.remove('drop-before', 'drop-after');
            const all = this.bookmarks();
            const index = all.findIndex((b) => b.id === bookmark.id);
            const drag = this.deps.dragging();
            if (drag.itemId || drag.splitId) {
              event.preventDefault();
              event.stopPropagation();
              this.saveDragged(bookmark.folder, after ? all[index + 1]?.id : bookmark.id, event.altKey);
              return;
            }
            if (!this.draggingBookmark || this.draggingBookmark === bookmark.id) return;
            event.preventDefault();
            event.stopPropagation();
            // One request sets folder and position together: two requests (folder, then index) could let the index apply to the
            // next bookmark's folder.
            const moved = this.draggingBookmark;
            this.cancelDrag();
            void api.invoke('bookmark:place', { id: moved, folder: bookmark.folder, beforeId: after ? (all[index + 1]?.id ?? null) : bookmark.id }).catch(this.report);
          },
        },
      },
      h('span', { class: 'ico' }, bookmark.split ? icon('layout', 14) : named ? conversationMark(named, this.store.state, 15) : bookmark.favicon ? h('img', { attrs: { src: bookmark.favicon, alt: '' } }) : icon('globe', 14)),
      h('div', { class: 'text' }, label, h('span', { class: 'detail' }, showFolder && bookmark.folder ? `${bookmark.folder.replace(/\//g, ' › ')} · ${detail}` : detail)),
      h(
        'span',
        { class: 'actions' },
        h('button', { class: 'iconbtn sm', title: 'Rename', on: { click: () => { this.editing = { kind: 'bookmark', id: bookmark.id }; this.render(); } } }, icon('file', 12)),
        h('button', { class: 'iconbtn sm remove', title: 'Remove bookmark', on: { click: () => void api.invoke('bookmark:remove', { id: bookmark.id }).catch(this.report) } }, icon('x', 12)),
      ),
    );
    return row;
  }

  /** The list body takes drops of tabs and splits (into the selected folder) and of bookmarks from other folders. */
  private installListDrop(list: HTMLElement): void {
    list.addEventListener('dragover', (event) => {
      if ((event.target as HTMLElement).closest('.bm-row')) return;
      const drag = this.deps.dragging();
      const bookmarkFromElsewhere = this.draggingBookmark !== null && (this.bookmarks().find((b) => b.id === this.draggingBookmark)?.folder ?? '') !== this.selected;
      if (!drag.itemId && !drag.splitId && !bookmarkFromElsewhere) return;
      event.preventDefault();
      list.classList.add('drop');
    });
    list.addEventListener('dragleave', (event) => {
      if (!list.contains(event.relatedTarget as Node | null)) list.classList.remove('drop');
    });
    list.addEventListener('drop', (event) => {
      list.classList.remove('drop');
      if ((event.target as HTMLElement).closest('.bm-row')) return;
      const folder = this.selected || null;
      if (this.draggingBookmark !== null) {
        event.preventDefault();
        void api.invoke('bookmark:update', { id: this.draggingBookmark, folder }).catch(this.report);
        this.cancelDrag();
        return;
      }
      const drag = this.deps.dragging();
      if (!drag.itemId && !drag.splitId) return;
      event.preventDefault();
      this.saveDragged(folder, undefined, event.altKey);
    });
  }

  /** Saves the tab or split the sidebar is dragging into `folder`, before `beforeId` when given. A move unless ⌥ (copy). */
  private saveDragged(folder: string | null, beforeId: string | undefined, copy: boolean): void {
    const drag = this.deps.dragging();
    const position = beforeId ? { beforeId } : {};
    const done = (what: string) => this.deps.onError(copy ? `${what} copied to Bookmarks` : `${what} moved to Bookmarks`);
    if (drag.splitId) {
      const splitId = drag.splitId;
      // As in the sidebar's card: main closes only the pages it saved, and says what stays open (a terminal, a conversation).
      void api.invoke('split:bookmark', { splitId, folder, ...position, move: !copy }).catch(this.report);
    } else if (drag.itemId) {
      const itemId = drag.itemId;
      const item: Item | undefined = this.store.state.snapshot?.items[itemId];
      if (item?.kind === 'web' && item.url) {
        // As in the sidebar's card: the tab stays open and belongs to the bookmark (⌥: a bookmark is made and the tab stays in the list).
        void api
          .invoke('bookmark:add', { url: item.url, title: item.title.slice(0, KEPT_TITLE_MAX), folder, ...position, ...(copy ? {} : { itemId, moved: true }) })
          .then(() => done('Page'))
          .catch(this.report);
      } else this.deps.onError('Only web pages and splits can be bookmarked');
    }
    this.deps.endDrag();
  }

  private newFolder(): void {
    const base = this.selected ? `${this.selected}/New folder` : 'New folder';
    let path = base;
    const existing = new Set(this.bookmarks().map((b) => b.folder ?? ''));
    for (let i = 2; existing.has(path) || this.pendingFolders.has(path); i++) path = `${base} ${i}`;
    this.editing = { kind: 'folder', id: path };
    this.render();
  }

  private inlineRename(value: string, commit: (next: string) => void, className: string): HTMLElement {
    const id = this.editing?.id ?? '';
    const input = h('input', { class: 'rename', value: this.draft?.id === id ? this.draft.value : value, spellcheck: false });
    const wrap = h('span', { class: className }, input);
    let finished = false;
    const finish = (ok: boolean) => {
      if (finished) return;
      finished = true;
      this.draft = null;
      const next = input.value.trim();
      const editingNow = this.editing;
      const creating = editingNow?.kind === 'folder' && !this.bookmarks().some((b) => (b.folder ?? '') === editingNow.id || (b.folder ?? '').startsWith(`${editingNow.id}/`));
      wrap.replaceChildren(document.createTextNode(ok && next ? next : value));
      if (creating) {
        // A new folder exists only through its bookmarks: keep it on screen, empty, until something lands in it.
        const editingId = this.editing?.id ?? '';
        this.editing = null;
        if (ok && next) {
          const parent = editingId.includes('/') ? editingId.slice(0, editingId.lastIndexOf('/')) : '';
          const path = parent ? `${parent}/${next.replace(/\//g, '∕')}` : next.replace(/\//g, '∕');
          this.pendingFolders.delete(editingId);
          this.pendingFolders.add(path);
          this.selected = path;
        }
        this.render();
        return;
      }
      this.editing = null;
      if (ok && next && next !== value) commit(next);
      else this.render();
    };
    input.addEventListener('input', () => (this.draft = { id, value: input.value }));
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') finish(true);
      if (event.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => {
      if (input.isConnected && !this.drawing) finish(true);
    });
    input.addEventListener('click', (event) => event.stopPropagation());
    requestAnimationFrame(() => {
      // One that took the place of a field being typed in has its focus and caret already.
      if (!input.isConnected || document.activeElement === input) return;
      input.focus();
      if (this.draft?.id !== id) input.select();
    });
    return wrap;
  }

  // ----- keyboard -------------------------------------------------------------------

  private rowsShown(): Bookmark[] {
    const ids = [...this.listEl.querySelectorAll<HTMLElement>('.bm-row')].map((el) => el.dataset['id']);
    const all = this.bookmarks();
    return ids.map((id) => all.find((b) => b.id === id)).filter((b): b is Bookmark => Boolean(b));
  }

  private moveCursor(delta: number): void {
    const rows = this.rowsShown();
    if (rows.length === 0) return;
    const index = rows.findIndex((b) => b.id === this.cursor);
    const next = rows[Math.min(rows.length - 1, Math.max(0, index === -1 ? (delta > 0 ? 0 : rows.length - 1) : index + delta))]!;
    this.cursor = next.id;
    this.listEl.focus();
    this.applyCursor();
  }

  private applyCursor(): void {
    const moved = this.cursor !== this.cursorShown;
    this.cursorShown = this.cursor;
    for (const el of this.listEl.querySelectorAll<HTMLElement>('.bm-row')) {
      const on = el.dataset['id'] === this.cursor;
      el.classList.toggle('kbd', on);
      el.setAttribute('aria-selected', String(on));
      if (on && moved) el.scrollIntoView({ block: 'nearest' });
    }
  }

  private onListKey(event: KeyboardEvent): void {
    if ((event.target as HTMLElement).closest('input')) return;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this.moveCursor(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.moveCursor(-1);
        break;
      case 'Enter':
        if (this.cursor) {
          event.preventDefault();
          void api.invoke('bookmark:open', { id: this.cursor, background: event.metaKey || event.ctrlKey }).catch(this.report);
        }
        break;
      case 'Backspace':
      case 'Delete':
        if (this.cursor) {
          event.preventDefault();
          const id = this.cursor;
          const rows = this.rowsShown();
          const index = rows.findIndex((b) => b.id === id);
          this.cursor = rows[index + 1]?.id ?? rows[index - 1]?.id ?? null;
          void api.invoke('bookmark:remove', { id }).catch(this.report);
        }
        break;
      case 'F2':
        if (this.cursor) {
          event.preventDefault();
          this.editing = { kind: 'bookmark', id: this.cursor };
          this.render();
        }
        break;
      default:
        break;
    }
  }

  /** Says what main refused, and shows what is there: a row may already bear the name that was refused. */
  private readonly report = (err: unknown): void => {
    this.deps.onError(err instanceof Error ? err.message : String(err));
    this.render();
  };
}
