// The agent's words in a conversation: Markdown rendered into nodes (never parsed as markup) with its formulas and
// diagrams; pictures, diagrams, tables and code that can be saved; file paths that open; addresses as links; and the
// pages the agent showed, embedded where it named them.

import { commandOf, SHELL_LANGS } from '../../shared/shell-block.ts';
import { BOARD_OPS_LANG } from '../../shared/board-ai.ts';
import temml from 'temml';
import type { ChatSaveWhat } from '../../shared/ipc.ts';
import { diagramFigure, diagramSource } from '../lib/diagram-figure.ts';
import { FENCE_LANG, SAVE_TABLE_CELL, SAVE_TABLE_COLS, SAVE_TABLE_ROWS, SAVE_TEXT_MAX } from '../../shared/chat-save.ts';
import { api } from '../lib/api.ts';
import { CODE_PATH, localPathOf, MAY_HOLD_PATH, namesLocalFile, PLAIN_PATH, SHOWN_IN_MOZEL } from '../../shared/local-pages.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { twinkle } from '../lib/dots.ts';
import { FRAME_ID, FRAME_SCHEME } from '../../shared/agent-hosts.ts';
import { renderMarkdown } from '../lib/markdown.ts';
import { drawnSize, pictureAddress, pictureCopy, type PictureSize } from '../lib/picture-copy.ts';
import type { AnswerPicture, Instance } from './conversation-instance.ts';
import { menu } from './conversation-menus.ts';
import type { ConversationHost } from './conversation.ts';

/** The box a picture of an answer is shown in, in points (styles/conversation.css, `.cv-said .md-local-image img`). */
const ANSWER_PICTURE: PictureSize = { width: 420, height: 320 };
/** One clear pixel: it stands in a picture's room until the picture comes. */
const NO_PICTURE = 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=';

/** A link to a page the agent showed: its id at the host, and the height T3 asked for (`#<px>`, else 480). */
const frameOf = (href: string): { id: string; height: number } => {
  const [id = '', fragment = ''] = href.slice(FRAME_SCHEME.length).split('#');
  const asked = Number(fragment);
  return { id, height: Number.isFinite(asked) && asked >= 120 && asked <= 1200 ? asked : 480 };
};

/** Wraps each whole path in an answer's text (not in code, a link or a heading) as pressable code. */
function wrapPlainPaths(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest('code, pre, a, button, .cv-frame-box') ? NodeFilter.FILTER_REJECT : MAY_HOLD_PATH.test(node.nodeValue ?? '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  const found: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node as Text);
  for (const node of found) {
    const text = node.nodeValue ?? '';
    PLAIN_PATH.lastIndex = 0;
    if (!PLAIN_PATH.test(text)) continue;
    PLAIN_PATH.lastIndex = 0;
    const parts = document.createDocumentFragment();
    let at = 0;
    for (const match of text.matchAll(PLAIN_PATH)) {
      const start = match.index + match[0].indexOf(match[1]!);
      parts.append(text.slice(at, start), h('code', {}, match[1]));
      at = start + match[1]!.length;
    }
    parts.append(text.slice(at));
    node.replaceWith(parts);
  }
}

/** Where a streaming answer ends: the last line of its last block, or the answer itself after code, a table or a rule. */
function streamMarkPlace(said: HTMLElement): HTMLElement {
  let at = said.lastElementChild as HTMLElement | null;
  while (at && (at.tagName === 'UL' || at.tagName === 'OL' || at.tagName === 'BLOCKQUOTE' || (at.tagName === 'LI' && at.lastElementChild?.tagName === 'P'))) {
    const inner = at.lastElementChild as HTMLElement | null;
    if (!inner) break;
    at = inner;
  }
  return at && /^(P|LI|H[1-6])$/.test(at.tagName) ? at : said;
}

/** Renders what the agent said, and what can be done with its parts. */
export class ConversationAnswers {
  private readonly host: ConversationHost;

  constructor(host: ConversationHost) {
    this.host = host;
  }

  /** Main reads the bytes, asks where with the system dialog and writes them. A cancelled dialog says nothing. */
  save(inst: Instance, what: ChatSaveWhat): void {
    api.invoke('chat:save', { threadId: inst.threadId, what }).then(
      (saved) => {
        if (!saved) return;
        if (this.host.deps.saved) this.host.deps.saved(saved.name, saved.id);
        else this.host.deps.report(`Saved ${saved.name}`);
      },
      (error: unknown) => this.host.deps.report(error),
    );
  }

  /**
   * Wraps a picture with a Save button (on hover and keyboard focus) and a context menu item. `what` returns null while
   * there is nothing to save yet (not drawn, or a web picture not shown).
   */
  keepPicture(inst: Instance, target: HTMLElement, what: () => (() => void) | null): HTMLElement {
    const press = h(
      'button',
      {
        class: 'iconbtn sm cv-pic-save',
        type: 'button',
        title: 'Save Image…',
        attrs: { 'aria-label': 'Save image…' },
        on: {
          click: (event) => {
            event.stopPropagation();
            what()?.();
          },
        },
      },
      icon('download', 12),
    );
    const holder = h('span', { class: 'cv-pic-keep' });
    if (target.parentNode) target.replaceWith(holder);
    holder.append(target, press);
    target.addEventListener('contextmenu', (event) => {
      const run = what();
      if (!run) return;
      event.preventDefault();
      menu(inst, target, [{ label: 'Save Image…', says: 'At its own size, in its own format', run }]);
    });
    return holder;
  }

  private keepParts(inst: Instance, el: HTMLElement): void {
    for (const holder of el.querySelectorAll<HTMLElement>('.md-local-image')) {
      const src = holder.dataset['src'] ?? '';
      if (src === '' || holder.parentElement?.classList.contains('cv-pic-keep')) continue;
      const web = holder.classList.contains('md-web-image');
      // A web picture is offered only once shown: its address has been fetched by then.
      const what: ChatSaveWhat = web ? { kind: 'web-picture', url: src } : { kind: 'picture', path: src };
      this.keepPicture(inst, holder, () => (holder.classList.contains('shown') ? () => this.save(inst, what) : null));
    }
    for (const figure of el.querySelectorAll<HTMLElement>('.md-diagram')) {
      const expand = figure.querySelector<HTMLElement>('.md-diagram-expand');
      if (!expand || figure.querySelector('.md-diagram-save')) continue;
      const offer = (anchor: HTMLElement): void => {
        const source = diagramSource(figure);
        if (!source) return;
        const vars = source.vars as Extract<ChatSaveWhat, { kind: 'diagram' }>['vars'];
        menu(inst, anchor, [
          { label: 'Save as SVG…', says: 'Sharp at any size', run: () => this.save(inst, { kind: 'diagram', format: 'svg', code: source.code, vars, dark: source.dark }) },
          { label: 'Save as PNG…', says: 'A picture, at twice its size', run: () => this.save(inst, { kind: 'diagram', format: 'png', code: source.code, vars, dark: source.dark }) },
        ]);
      };
      const press: HTMLButtonElement = h('button', { class: 'btn sm ghost md-diagram-save', type: 'button', title: 'Save the diagram as SVG or PNG', attrs: { 'aria-haspopup': 'menu' }, on: { click: () => offer(press) } }, 'Save…');
      expand.after(press);
      figure.querySelector<HTMLElement>('.md-diagram-picture')?.addEventListener('contextmenu', (event) => {
        if (!diagramSource(figure)) return;
        event.preventDefault();
        offer(press);
      });
    }
    for (const table of el.querySelectorAll<HTMLTableElement>('table')) {
      if (table.parentElement?.classList.contains('cv-table-keep')) continue;
      const rows = (): string[][] | null => {
        const out = [...table.rows].map((row) => [...row.cells].map((cell) => (cell.textContent ?? '').trim()));
        return out.length === 0 || out.length > SAVE_TABLE_ROWS || out.some((row) => row.length > SAVE_TABLE_COLS || row.some((cell) => cell.length > SAVE_TABLE_CELL)) ? null : out;
      };
      const keep = (): void => {
        const cells = rows();
        if (!cells) return this.host.deps.report('This table is too large to save');
        this.save(inst, { kind: 'table', rows: cells });
      };
      const press = h('button', { class: 'iconbtn sm cv-save-table', type: 'button', title: 'Save as CSV…', attrs: { 'aria-label': 'Save the table as CSV…' }, on: { click: keep } }, icon('download', 12));
      const holder = h('div', { class: 'cv-table-keep' });
      table.replaceWith(holder);
      holder.append(table, h('span', { class: 'cv-code-tools cv-table-tools', attrs: { role: 'group', 'aria-label': 'Table actions' } }, press));
      table.addEventListener('contextmenu', (event) => {
        if (window.getSelection()?.toString()) return;
        event.preventDefault();
        menu(inst, press, [{ label: 'Save as CSV…', says: 'Its rows, for a spreadsheet', run: keep }]);
      });
    }
  }

  /**
   * A picture over the conversation. A press anywhere or Escape closes it, and focus returns to the thumbnail. `copy` is
   * what the conversation holds of it, shown at the picture's own size (`size`) until `whole` has been read; the whole is
   * kept only while it is open.
   */
  showPicture(inst: Instance, copy: string | null, from: HTMLElement, name: string, save: (() => void) | undefined, whole: () => Promise<string | null>, size?: PictureSize): void {
    inst.el.querySelector('.cv-picview')?.remove();
    const close = (): void => {
      view.remove();
      from.focus({ preventScroll: true });
    };
    const shut = h('button', { class: 'iconbtn cv-picview-close', type: 'button', title: 'Close', attrs: { 'aria-label': 'Close the picture' } }, icon('x', 14));
    const img = h('img', { class: 'cv-picview-img', attrs: { src: copy ?? NO_PICTURE, alt: name } });
    const view = h(
      'div',
      {
        class: 'cv-picview',
        attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': name },
        on: {
          click: close,
          // Stop Escape here, or the window also closes what covers the page.
          keydown: (event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            close();
          },
        },
      },
      img,
      save
        ? h(
            'button',
            {
              class: 'iconbtn cv-picview-save',
              type: 'button',
              title: 'Save Image…',
              attrs: { 'aria-label': 'Save image…' },
              on: {
                click: (event) => {
                  // Not a press on the backdrop, which closes the picture.
                  event.stopPropagation();
                  save();
                },
              },
            },
            icon('download', 14),
          )
        : null,
      shut,
    );
    inst.el.append(view);
    shut.focus({ preventScroll: true });
    // The copy takes the room the picture will have (28 pt are kept around it), so that it only gets sharper.
    if (size) img.style.width = `${drawnSize(size, { width: view.clientWidth - 56, height: view.clientHeight - 56 }).width}px`;
    void whole()
      .then(async (address) => {
        if (address === null || !view.isConnected) return;
        const next = new Image();
        next.src = address;
        await next.decode();
        img.src = address;
        img.style.removeProperty('width');
      })
      .catch(() => undefined);
  }

  /**
   * A picture an answer names on this machine: its room at once, from the size in the file, so that nothing moves when it
   * comes; the picture when it is near the view, as a copy made for that room, which is what the page keeps.
   */
  private async localPicture(inst: Instance, src: string, img: HTMLImageElement): Promise<boolean> {
    const picture: AnswerPicture = inst.pictures.get(src) ?? { size: api.invoke('agent:picture-size', { threadId: inst.threadId, path: src }).catch(() => null), drawn: null, copy: null, making: null };
    inst.pictures.set(src, picture);
    const size = picture.drawn ?? (await picture.size);
    if (!size) return false;
    picture.drawn = size;
    const room = drawnSize(size, ANSWER_PICTURE);
    img.style.width = `${room.width}px`;
    img.style.aspectRatio = `${size.width} / ${size.height}`;
    if (picture.copy !== null) {
      img.src = picture.copy;
      return true;
    }
    img.src = NO_PICTURE;
    this.whenNear(inst, img, () => {
      picture.making ??= api
        .invoke('agent:picture', { threadId: inst.threadId, path: src })
        .then((whole) => (whole ? pictureCopy(whole.bytes, whole.type, ANSWER_PICTURE) : null))
        .then((copy) => {
          picture.copy = copy;
        })
        .catch(() => undefined)
        .finally(() => {
          picture.making = null;
        });
      void picture.making.then(() => {
        if (picture.copy !== null) img.src = picture.copy;
        // Gone since, or no picture after all: its words.
        else {
          img.removeAttribute('style');
          img.src = 'data:,';
        }
      });
    });
    return true;
  }

  /** Does something once an element of the conversation is within a screen or so of the view. */
  private whenNear(inst: Instance, el: Element, run: () => void): void {
    inst.pictureObserver ??= new IntersectionObserver(
      (entries, observer) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          observer.unobserve(entry.target);
          inst.picturesNear.get(entry.target)?.();
          inst.picturesNear.delete(entry.target);
        }
      },
      { root: inst.scrollEl, rootMargin: '900px 0px' },
    );
    inst.picturesNear.set(el, run);
    inst.pictureObserver.observe(el);
  }

  /** Renders the agent's Markdown. Local pictures are read by main; web pictures wait for a press. */
  fillSaid(inst: Instance, el: HTMLElement, text: string, streaming: boolean): void {
    clear(el);
    // A local file link (path, `~/…` or `file:`) opens a page in a tab without network under its project's tray, and
    // other files in the Mac's app for them.
    const openLocal = (href: string): void => {
      const named = localPathOf(href) ?? href;
      if (SHOWN_IN_MOZEL.test(named)) return this.openPage(inst, named);
      api.invoke('agent:open-file', { threadId: inst.threadId, path: named }).catch((error: unknown) => this.host.deps.report(error));
    };
    el.append(
      renderMarkdown(text, {
        onLink: (href) => (href.startsWith(FRAME_SCHEME) ? this.openFrame(inst, frameOf(href).id) : namesLocalFile(href) ? openLocal(href) : this.host.deps.openLink(href)),
        images: 'ask',
        local: (href: string) => (href.startsWith(FRAME_SCHEME) ? FRAME_ID.test(frameOf(href).id) : namesLocalFile(href)),
        // Mermaid and math render only once the answer is whole: half a diagram fails.
        ...(streaming ? {} : { diagram: (lang: string, code: string) => (lang.toLowerCase() === 'mermaid' ? diagramFigure(code) : null) }),
        ...(streaming ? {} : { math: drawMath }),
        openImage: (src, from) => {
          const picture = inst.pictures.get(src);
          this.showPicture(inst, picture?.copy ?? null, from, 'A picture in the answer', () => this.save(inst, { kind: 'picture', path: src }), async () => {
            const whole = await api.invoke('agent:picture', { threadId: inst.threadId, path: src });
            return whole ? pictureAddress(whole.bytes, whole.type) : null;
          }, picture?.drawn ?? undefined);
        },
        localImage: (src, img) => this.localPicture(inst, src, img),
      }),
    );
    el.classList.toggle('streaming', streaming);
    // The streaming mark is timed on the page's clock so a redraw at every word does not restart it.
    if (streaming) streamMarkPlace(el).append(twinkle(5, 'cv-said-mark'));
    if (!streaming) this.embedFrames(inst, el);
    if (!streaming) this.keepParts(inst, el);
    // A plain-text absolute or home path ending in a file extension becomes a pressable path.
    if (!streaming) wrapPlainPaths(el);
    for (const code of el.querySelectorAll<HTMLElement>('code')) {
      if (code.parentElement?.tagName === 'PRE') continue;
      const written = (code.textContent ?? '').trim();
      const named = /^file:\/\//i.test(written) ? (localPathOf(written) ?? written) : written;
      if (!CODE_PATH.test(named)) continue;
      // A file link: icon and short name, full path on hover. The context menu offers full and relative paths and opening a
      // page in Mozel.
      code.classList.add('cv-path');
      const isPage = SHOWN_IN_MOZEL.test(named.replace(/:\d+(?::\d+)?$/, ''));
      const [, file = named, line] = /^(.*?)(?::(\d+)(?::\d+)?)?$/.exec(named) ?? [];
      const cwd = inst.loaded?.thread.cwd ?? '';
      const full = file.startsWith('/') || file.startsWith('~/') ? file : `${cwd.replace(/\/$/, '')}/${file.replace(/^\.\//, '')}`;
      const relative = cwd !== '' && file.startsWith(`${cwd.replace(/\/$/, '')}/`) ? file.slice(cwd.replace(/\/$/, '').length + 1) : file;
      const short = `${file.split('/').filter(Boolean).pop() ?? file}${line ? `:${line}` : ''}`;
      code.replaceChildren(icon('file', 11), h('span', { class: 'cv-path-name' }, short));
      code.title = `${named}${isPage ? ' · opens in Mozel, with no network (Option: in the app your Mac has for it)' : ' · opens in the app your Mac has for it'}`;
      code.setAttribute('role', 'link');
      code.setAttribute('aria-label', named);
      code.tabIndex = 0;
      const open = (event?: MouseEvent | KeyboardEvent): void => {
        if (isPage && !event?.altKey) return this.openPage(inst, file);
        api.invoke('agent:open-file', { threadId: inst.threadId, path: file, ...(line ? { line: Number(line) } : {}) }).catch((error: unknown) => this.host.deps.report(error));
      };
      code.addEventListener('click', (event) => open(event));
      code.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') open(event);
      });
      code.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        menu(inst, code, [
          { label: 'Full path', says: full, run: () => void navigator.clipboard.writeText(full) },
          { label: 'Relative path', says: relative, run: () => void navigator.clipboard.writeText(relative) },
          ...(isPage ? [{ label: 'Open in Mozel’s browser', says: 'As a page, with no network', run: () => this.openPage(inst, file) }] : []),
        ]);
      });
    }
    // Code block tools: Copy, Wrap lines, and for shell blocks Run in terminal, which runs the command in the
    // conversation's folder in a terminal beside it (docs/SECURITY.md, "Terminal and boards").
    for (const pre of el.querySelectorAll<HTMLElement>('pre')) {
      // Board operations (shared/board-ai.ts) are folded under one line.
      if ((pre.dataset['lang'] ?? '').toLowerCase() === BOARD_OPS_LANG && this.host.pane?.page?.board) {
        pre.replaceWith(h('details', { class: 'cv-board-ops' }, h('summary', {}, icon('board', 12), h('span', {}, 'A drawing for the board')), pre.cloneNode(true) as HTMLElement));
        continue;
      }
      const code = (): string => pre.querySelector('code')?.textContent ?? '';
      const copy = h('button', { class: 'iconbtn sm cv-copy', type: 'button', title: 'Copy code', attrs: { 'aria-label': 'Copy code' }, on: { click: () => void navigator.clipboard.writeText(code()) } }, icon('copy', 12));
      // Buttons sit in one holder positioned through the block, since a shared button class sets its own position. Save
      // code never makes a shell block executable.
      const lang = pre.dataset['lang'] ?? '';
      const keep = h(
        'button',
        {
          class: 'iconbtn sm cv-save-code',
          type: 'button',
          title: 'Save code…',
          attrs: { 'aria-label': 'Save code…' },
          on: {
            click: () => {
              const text = code();
              if (text === '') return this.host.deps.report('This block holds nothing to save');
              if (text.length > SAVE_TEXT_MAX) return this.host.deps.report('This block is too large to save');
              this.save(inst, { kind: 'code', lang: FENCE_LANG.test(lang) ? lang : '', text });
            },
          },
        },
        icon('download', 12),
      );
      const tools = h('span', { class: 'cv-code-tools', attrs: { role: 'group', 'aria-label': 'Code block actions' } }, copy, keep);
      pre.append(tools);
      if (SHELL_LANGS.has((pre.dataset['lang'] ?? '').toLowerCase())) {
        const typed = (): string => commandOf(code(), pre.dataset['lang'] ?? '');
        tools.append(
          h(
            'button',
            {
              class: 'iconbtn sm cv-to-terminal',
              type: 'button',
              title: 'Run in terminal',
              attrs: { 'aria-label': 'Run in terminal' },
              on: { click: () => void api.invoke('agent:paste-to-terminal', { threadId: inst.threadId, text: typed(), run: true }).catch((error: unknown) => this.host.deps.report(error)) },
            },
            icon('terminal', 12),
          ),
        );
      }
      const wrap: HTMLButtonElement = h('button', { class: 'iconbtn sm cv-wrap', type: 'button', title: 'Wrap lines', attrs: { 'aria-label': 'Wrap lines', 'aria-pressed': 'false' } }, icon('rows', 12));
      wrap.addEventListener('click', () => {
        const on = pre.classList.toggle('wrapped');
        wrap.setAttribute('aria-pressed', String(on));
        wrap.title = on ? 'Disable line wrap' : 'Wrap lines';
        wrap.setAttribute('aria-label', wrap.title);
      });
      tools.append(wrap);
    }
  }

  /** Turns addresses in a command's output into links. */
  linked(text: string): Array<Node | string> {
    const out: Array<Node | string> = [];
    let last = 0;
    for (const match of text.matchAll(/https?:\/\/[^\s<>"'`)\]]+/g)) {
      const at = match.index ?? 0;
      const href = match[0].replace(/[.,;:!?]+$/, '');
      if (at > last) out.push(text.slice(last, at));
      out.push(h('a', { attrs: { href: '#' }, title: `Open ${href} in a tab`, on: { click: (event) => (event.preventDefault(), this.host.deps.openLink(href)) } }, href));
      last = at + href.length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }

  /**
   * Draws a page the agent showed (T3 Code's html_render) where its link stands: a frame of Mozel's own page scheme,
   * no network, scripts in an opaque origin (`sandbox="allow-scripts"`: no popups, no access to the top page or to
   * Mozel), at the height T3 Code asked for.
   */
  private embedFrames(inst: Instance, el: HTMLElement): void {
    for (const link of el.querySelectorAll<HTMLAnchorElement>('a[title^="mozel-frame:"]')) {
      const { id, height } = frameOf(link.title);
      if (!FRAME_ID.test(id)) continue;
      const frame = document.createElement('iframe');
      frame.className = 'cv-frame';
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('loading', 'lazy');
      const title = link.closest('.cv-said')?.querySelector('strong')?.textContent ?? 'A page';
      frame.title = title;
      frame.style.height = `${Math.min(height, 640)}px`;
      // In the turn it is a still preview that takes no clicks or scrolling; pressed, it opens large and live (`showFrame`).
      frame.tabIndex = -1;
      const box = h('button', { class: 'cv-frame-box', type: 'button', title: 'Show the page large', attrs: { 'aria-label': `Show “${title}” large` } }, frame, h('span', { class: 'cv-frame-grow', attrs: { 'aria-hidden': 'true' } }, icon('expand', 13)));
      box.addEventListener('click', () => {
        if (frame.src) this.showFrame(inst, frame.src, title, box);
      });
      const at = link.closest('p') ?? link;
      at.before(box);
      link.classList.add('cv-frame-open');
      at.classList.add('cv-frame-foot');
      const known = inst.frames.get(id);
      const address = known ?? api.invoke('agent:frame-address', { threadId: inst.threadId, id }).then((answer) => answer.address);
      inst.frames.set(id, address);
      address.then(
        (src) => (frame.src = src),
        () => {
          inst.frames.delete(id);
          frame.remove();
        },
      );
    }
  }

  /** The agent's page, large and live in the same sandbox. Escape closes it only while focus is outside the page. */
  private showFrame(inst: Instance, src: string, title: string, from: HTMLElement): void {
    inst.el.querySelector('.cv-picview')?.remove();
    const close = (): void => {
      view.remove();
      from.focus({ preventScroll: true });
    };
    const page = document.createElement('iframe');
    page.className = 'cv-frameview-page';
    page.setAttribute('sandbox', 'allow-scripts');
    page.setAttribute('referrerpolicy', 'no-referrer');
    page.title = title;
    page.src = src;
    const shut = h('button', { class: 'iconbtn cv-picview-close', type: 'button', title: 'Close', attrs: { 'aria-label': 'Close the page' } }, icon('x', 14));
    shut.addEventListener('click', close);
    const view = h(
      'div',
      {
        class: 'cv-picview cv-frameview',
        attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        on: {
          click: (event) => {
            if (event.target === view) close();
          },
          keydown: (event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            close();
          },
        },
      },
      page,
      shut,
    );
    inst.el.append(view);
    shut.focus({ preventScroll: true });
  }

  private openFrame(inst: Instance, id: string): void {
    void api.invoke('agent:open-frame', { threadId: inst.threadId, id }).catch((error: unknown) => this.host.deps.report(error));
  }

  private openPage(inst: Instance, file: string): void {
    void api.invoke('agent:open-page', { threadId: inst.threadId, path: file }).catch((error: unknown) => this.host.deps.report(error));
  }
}

/**
 * A TeX formula rendered as MathML by Temml, which Chromium lays out natively. Nodes are built one by one (no markup
 * is parsed) and `trust` stays off (no \href, no styles). What it cannot parse is shown as marked source text.
 */
function drawMath(tex: string, display: boolean): Node {
  const holder = h(display ? 'div' : 'span', { class: display ? 'cv-math cv-math-block' : 'cv-math' });
  try {
    temml.render(tex, holder, { displayMode: display, throwOnError: true, trust: false });
  } catch {
    holder.classList.add('bad');
    holder.title = 'Not a formula Mozel can draw';
    holder.textContent = display ? `$$${tex}$$` : `$${tex}$`;
  }
  return holder;
}
