// A small Markdown → DOM renderer. Builds nodes with `h()` and never uses innerHTML, so file contents cannot inject
// markup into the chrome page. Covers headings, paragraphs, emphasis, inline code, links, images, nested lists, block
// quotes, fenced code, horizontal rules and pipe tables.

import { h } from './dom.ts';

interface MarkdownOptions {
  /** Called for http(s) links; the renderer decides how to open them. */
  onLink: (href: string) => void;
  /**
   * What an image becomes. 'load' (default) draws it: for the user's own files. 'link' makes it a link with its words:
   * for agent-written text, where an address must not be fetched just because it was written (it can carry data out).
   * 'ask': a press that names the image's host draws it then.
   */
  images?: 'load' | 'link' | 'ask';
  /** True for a non-web link the caller opens itself (a local file by path or `file:` address); otherwise it stays words. */
  local?: (href: string) => boolean;
  /**
   * Draws a picture named by a path (not a web address) into `img`, now or when it comes near the view; false where it is
   * none to draw, and its words stand. Web addresses still follow `images`.
   */
  localImage?: (src: string, img: HTMLImageElement) => Promise<boolean>;
  /** A local picture was pressed: show it whole (its path and the pressed element). */
  openImage?: (src: string, from: HTMLElement) => void;
  /** A fenced block the caller draws itself (a Mermaid diagram): its element, or null for the block as code. */
  diagram?: (lang: string, code: string) => HTMLElement | null;
  /**
   * Draws TeX written as `$…$`, `\(…\)`, `$$…$$` or `\[…\]`, inline (`display` false) or as a block. Without it the
   * source stays as words.
   */
  math?: (tex: string, display: boolean) => Node;
}

const SAFE_URL = /^https?:\/\//i;

export function renderMarkdown(source: string, options: MarkdownOptions): DocumentFragment {
  const frag = document.createDocumentFragment();
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  const paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length === 0) return;
    frag.appendChild(h('p', {}, ...inline(paragraph.join(' ').trim(), options)));
    paragraph.length = 0;
  };

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const fence = /^\s*(```|~~~)\s*([\w+-]*)/.exec(line);
    if (fence) {
      flush();
      const marker = fence[1]!;
      const lang = fence[2] ?? '';
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith(marker)) {
        code.push(lines[i]!);
        i += 1;
      }
      i += 1; // closing fence
      const drawn = lang !== '' && options.diagram ? options.diagram(lang, code.join('\n')) : null;
      frag.appendChild(drawn ?? h('pre', { dataset: lang ? { lang } : {} }, h('code', {}, code.join('\n'))));
      continue;
    }
    // A display formula between $$ and $$ or \[ and \], on one line or several.
    const display = options.math ? /^\s*(\$\$|\\\[)(.*)$/.exec(line) : null;
    if (display && options.math) {
      flush();
      const close = display[1] === '$$' ? '$$' : '\\]';
      const tex: string[] = [];
      const rest = display[2] ?? '';
      if (rest.includes(close)) {
        tex.push(rest.slice(0, rest.indexOf(close)));
        i += 1;
      } else {
        tex.push(rest);
        i += 1;
        while (i < lines.length && !lines[i]!.includes(close)) {
          tex.push(lines[i]!);
          i += 1;
        }
        if (i < lines.length) {
          tex.push(lines[i]!.slice(0, lines[i]!.indexOf(close)));
          i += 1;
        }
      }
      frag.appendChild(h('div', { class: 'md-math-block' }, options.math(tex.join('\n').trim(), true)));
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      const tag = (['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const)[heading[1]!.length - 1] ?? 'h6';
      frag.appendChild(h(tag, {}, ...inline(heading[2] ?? '', options)));
      i += 1;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      frag.appendChild(h('hr'));
      i += 1;
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) {
        quote.push(lines[i]!.replace(/^\s*>\s?/, ''));
        i += 1;
      }
      const inner = renderMarkdown(quote.join('\n'), options);
      frag.appendChild(h('blockquote', {}, inner));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {
      flush();
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) {
        rows.push(lines[i]!.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
        i += 1;
      }
      const [head, , ...body] = rows;
      const table = h('table');
      if (head) table.appendChild(h('thead', {}, h('tr', {}, ...head.map((c) => h('th', {}, ...inline(c, options))))));
      table.appendChild(h('tbody', {}, ...body.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, ...inline(c, options)))))));
      frag.appendChild(table);
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      const block: string[] = [];
      while (i < lines.length && (/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]!) || /^\s{2,}\S/.test(lines[i]!))) {
        block.push(lines[i]!);
        i += 1;
      }
      frag.appendChild(list(block, options));
      continue;
    }
    if (line.trim() === '') {
      flush();
      i += 1;
      continue;
    }
    paragraph.push(line);
    i += 1;
  }
  flush();
  return frag;
}

/** Nested lists by indentation (2+ spaces per level). */
function list(block: string[], options: MarkdownOptions): HTMLElement {
  type Node = { text: string; children: string[]; ordered: boolean };
  const items: Node[] = [];
  const indentOf = (s: string) => /^(\s*)/.exec(s)![1]!.length;
  const base = indentOf(block[0] ?? '');
  for (const raw of block) {
    const indent = indentOf(raw);
    const m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(raw);
    if (m && indent <= base) items.push({ text: m[2] ?? '', children: [], ordered: /\d/.test(m[1]!) });
    else if (items.length) items[items.length - 1]!.children.push(raw.slice(Math.min(raw.length, base + 2)));
  }
  const ordered = items[0]?.ordered ?? false;
  const el = h(ordered ? 'ol' : 'ul');
  for (const item of items) {
    const task = /^\[([ xX])\]\s+(.*)$/.exec(item.text);
    const li = h('li', {}, ...inline(task ? (task[2] ?? '') : item.text, options));
    if (task) {
      li.classList.add('task', task[1] !== ' ' ? 'done' : 'todo');
      li.prepend(h('span', { class: 'box' }, task[1] !== ' ' ? '✓' : ''));
    }
    if (item.children.length) li.appendChild(renderMarkdown(item.children.join('\n'), options));
    el.appendChild(li);
  }
  return el;
}

/** A link destination without its angle brackets (`[a](<my file.html>)`, which may hold spaces). */
function destination(written: string): string {
  return written.length > 2 && written.startsWith('<') && written.endsWith('>') ? written.slice(1, -1) : written;
}

/** Decodes `%xx` escapes, or returns the text unchanged when one is broken. */
function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * A web picture in agent-written text: a press that names its host and draws it only then. Fetched as written, an
 * address can carry what the agent read (a key in its query) to whoever serves it.
 */
function askedImage(src: string, alt: string): HTMLElement {
  let host = src;
  try {
    host = new URL(src).host;
  } catch {
    /* the address as written */
  }
  const words = alt || 'Image';
  // The address stays in `data-src`: the title changes once it is drawn.
  const holder = h('span', { class: 'md-local-image md-web-image', title: src, dataset: { src } });
  const press = h(
    'button',
    {
      class: 'md-image-ask',
      type: 'button',
      title: `Show this image: it is fetched from ${host}\n${src}`,
      on: {
        click: () => {
          const img = h('img', { attrs: { src, alt: words, referrerpolicy: 'no-referrer' } });
          holder.replaceChildren(img);
          holder.classList.add('shown');
        },
      },
    },
    h('span', { class: 'md-image-ask-words' }, words),
    h('span', { class: 'md-image-ask-host' }, `Show · ${host}`),
  );
  holder.append(press);
  return holder;
}

/**
 * Where a bare address in a sentence ends, after GitHub's extended autolinks: printable ASCII only (whitespace and
 * full-width CJK punctuation or letters end it), and trailing `.,;:!?*_~` or an unmatched closing `)`, `]` or `}` is
 * left as words.
 */
function bareAddress(match: string): string {
  let end = match.length;
  const count = (char: string): number => match.slice(0, end).split(char).length - 1;
  for (;;) {
    const last = match[end - 1];
    if (last !== undefined && '.,;:!?*_~'.includes(last)) end -= 1;
    else if (last === ')' && count(')') > count('(')) end -= 1;
    else if (last === ']' && count(']') > count('[')) end -= 1;
    else if (last === '}' && count('}') > count('{')) end -= 1;
    else break;
  }
  return match.slice(0, end);
}

/** Inline: code spans first (they hide other syntax), then images, links, bold, italic. */
function inline(text: string, options: MarkdownOptions): Array<Node | string> {
  const out: Array<Node | string> = [];
  // Mathematics last: \( … \), $$ … $$ and $ … $ (as Pandoc: no space inside the dollars, none escaped, no digit after
  // the closing one, so "$5 and $10" stays money).
  // An underscore inside a word or a path (`/_t5…`, `snake_case`) is not emphasis, as in CommonMark.
  const re = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|!\[([^\]]*)\]\((<[^>\n]+>|[^)\s]+)(?:\s+"[^"]*")?\)|\[([^\]]+)\]\((<[^>\n]+>|[^)\s]+)(?:\s+"[^"]*")?\)|(\*\*|__)(?=\S)([\s\S]*?\S)\7|(\*|(?<![\w/])_)(?=\S)([^*_]*?\S)\9(?!(?<=_)[\w/])|~~(\S[\s\S]*?\S)~~|<(https?:\/\/[^\s>]+)>|\\\(([\s\S]+?)\\\)|(?<!\\)\$\$([^$]+?)\$\$|(?<![\\$])\$(?=[^\s$])([^$\n]*?[^\s$\\])\$(?![\d$])|(?<![\w/@:.])(https?:\/\/[!#-&(-;=?-_a-~]+)|(?<![\w/@:.])(file:\/\/(?:localhost)?\/[^\s<>"'`]*?\.[A-Za-z0-9]{1,8})(?![\w/-]|\.\w)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const index = m.index ?? 0;
    if (index > last) out.push(text.slice(last, index));
    if (m[2] !== undefined) out.push(h('code', {}, m[2]));
    else if (m[4] !== undefined) {
      // A `file:` address is read as a local path.
      const dest = destination(m[4]);
      const fileUrl = /^file:\/\//i.test(dest) ? safeDecode(dest.replace(/^file:\/\/(localhost)?/i, '')) : null;
      const src = fileUrl ?? dest;
      if (!SAFE_URL.test(src) && options.localImage && (fileUrl !== null || !/^[a-z][a-z0-9+.-]*:/i.test(src))) {
        // Read by the caller; its words stand until then, and if it cannot be shown.
        const words = m[3] || src;
        const holder = h('span', { class: 'md-local-image', title: src, dataset: { src } }, words);
        const img = h('img', { attrs: { alt: words } });
        void options.localImage(src, img).then(
          (drawn) => {
            if (!drawn) return;
            holder.replaceChildren(img);
            holder.classList.add('shown');
            // Drawn at a reading size; pressed (or Return), shown whole.
            const open = options.openImage;
            if (open) {
              holder.classList.add('opens');
              holder.tabIndex = 0;
              holder.setAttribute('role', 'button');
              holder.setAttribute('aria-label', `Show the picture larger${words && words !== src ? `: ${words}` : ''}`);
              holder.title = 'Show the picture larger';
              holder.addEventListener('click', () => open(src, holder));
              holder.addEventListener('keydown', (event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                open(src, holder);
              });
            }
          },
          () => undefined,
        );
        out.push(holder);
      } else if (!SAFE_URL.test(src)) out.push(`![${m[3] ?? ''}]`);
      // The page's CSP allows pictures from `https:` only: an `http:` picture stays a link.
      else if (options.images === 'ask' && /^https:/i.test(src)) out.push(askedImage(src, m[3] ?? ''));
      else if (options.images === 'link' || options.images === 'ask') out.push(h('a', { attrs: { href: '#' }, title: src, on: { click: (event) => (event.preventDefault(), options.onLink(src)) } }, m[3] || src));
      else out.push(h('img', { attrs: { src, alt: m[3] ?? '', loading: 'lazy', referrerpolicy: 'no-referrer' } }));
    }
    else if (m[6] !== undefined) {
      const href = destination(m[6]);
      const label = inline(m[5] ?? '', options);
      if (SAFE_URL.test(href) || options.local?.(href) === true) {
        out.push(
          h(
            'a',
            {
              attrs: { href: '#' },
              title: href,
              on: {
                click: (event) => {
                  event.preventDefault();
                  options.onLink(href);
                },
              },
            },
            ...label,
          ),
        );
      } else out.push(...label);
    } else if (m[8] !== undefined) out.push(h('strong', {}, ...inline(m[8], options)));
    else if (m[10] !== undefined) out.push(h('em', {}, ...inline(m[10], options)));
    else if (m[11] !== undefined) out.push(h('del', {}, ...inline(m[11], options)));
    else if (m[13] !== undefined || m[14] !== undefined || m[15] !== undefined) {
      const tex = m[13] ?? m[14] ?? m[15] ?? '';
      out.push(options.math ? options.math(tex.trim(), m[14] !== undefined) : m[0]);
    } else if (m[12] !== undefined || m[16] !== undefined) {
      // <https://…>, or a bare address in a sentence. Trailing punctuation or a closing bracket stays words.
      const href = m[12] ?? bareAddress(m[16]!);
      out.push(h('a', { attrs: { href: '#' }, title: href, on: { click: (event) => { event.preventDefault(); options.onLink(href); } } }, href));
      if (m[12] === undefined && href.length < m[16]!.length) out.push(m[16]!.slice(href.length));
    } else if (m[17] !== undefined) {
      // A bare `file:` address: a link when the caller opens such files, else words.
      const href = m[17];
      if (options.local?.(href) === true) out.push(h('a', { attrs: { href: '#' }, title: safeDecode(href), on: { click: (event) => { event.preventDefault(); options.onLink(href); } } }, href));
      else out.push(href);
    }
    last = index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
