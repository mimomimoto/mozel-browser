// A Markdown file as a page of its own: the file's text turned into HTML in main, every character of it escaped, and
// served with no network like any page an agent made (main/protocol.ts). Headings, paragraphs, lists (nested by
// indent), quotes, fenced code, tables, rules, and inline code, emphasis, links and images. A link keeps its address as
// text; only `http(s):`, `mailto:`, a fragment or a relative path become one.

const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** An address that may be a link here: the web, mail, a fragment, or a relative path (never `javascript:` or `data:`). */
function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (/^(https?:|mailto:)/i.test(href) || href.startsWith('#')) return href;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
  return href;
}

/** The inline marks of one line of text, escaped. */
export function inlineHtml(text: string): string {
  const codes: string[] = [];
  // Code first: what stands in backticks is taken as it is.
  let out = text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_all, _ticks: string, code: string) => {
    codes.push(`<code>${escape(code.trim())}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = escape(out);
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_all, alt: string, src: string) => {
    const href = safeHref(src.replace(/&amp;/g, '&'));
    return href === null ? alt : `<img alt="${alt}" src="${escape(href)}">`;
  });
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_all, words: string, target: string) => {
    const href = safeHref(target.replace(/&amp;/g, '&'));
    return href === null ? words : `<a href="${escape(href)}">${words}</a>`;
  });
  out = out
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_all, a?: string, b?: string) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_([^_\s][^_]*)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');
  // eslint-disable-next-line no-control-regex -- the placeholder is a character no text of a file is read as.
  return out.replace(/\u0000(\d+)\u0000/g, (_all, index: string) => codes[Number(index)] ?? '');
}

const isRule = (line: string): boolean => /^ {0,3}([-*_])( *\1){2,} *$/.test(line);
const listItem = (line: string): { indent: number; ordered: boolean; text: string } | null => {
  const match = /^( *)([-*+]|\d+[.)]) +(.*)$/.exec(line);
  return match ? { indent: match[1]!.length, ordered: /\d/.test(match[2]!), text: match[3]! } : null;
};
const tableCells = (line: string): string[] => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());

/** The body of the page: the Markdown's blocks as HTML. */
export function markdownHtml(source: string): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    const fence = /^ {0,3}(```+|~~~+)\s*([\w+-]*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!)) body.push(lines[i++]!);
      i += 1;
      out.push(`<pre><code${fence[2] ? ` class="language-${escape(fence[2])}"` : ''}>${escape(body.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = /^ {0,3}(#{1,6}) +(.*?)(?: +#+)? *$/.exec(line);
    if (heading) {
      out.push(`<h${heading[1]!.length}>${inlineHtml(heading[2]!)}</h${heading[1]!.length}>`);
      i += 1;
      continue;
    }
    if (isRule(line)) {
      out.push('<hr>');
      i += 1;
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i]!)) quoted.push(lines[i++]!.replace(/^ {0,3}> ?/, ''));
      out.push(`<blockquote>${markdownHtml(quoted.join('\n'))}</blockquote>`);
      continue;
    }
    // A table: a row of cells, then a line of dashes.
    if (line.includes('|') && i + 1 < lines.length && /^ *\|? *:?-{2,}:? *(\| *:?-{2,}:? *)*\|? *$/.test(lines[i + 1]!)) {
      const head = tableCells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim() !== '') rows.push(tableCells(lines[i++]!));
      out.push(`<table><thead><tr>${head.map((cell) => `<th>${inlineHtml(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${inlineHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if (listItem(line)) {
      // A list, its deeper items nested by their indent.
      const items: Array<{ indent: number; ordered: boolean; text: string }> = [];
      while (i < lines.length) {
        const item = listItem(lines[i]!);
        if (item) items.push(item);
        else if (lines[i]!.trim() !== '' && items.length > 0 && /^ +/.test(lines[i]!)) items[items.length - 1]!.text += ` ${lines[i]!.trim()}`;
        else break;
        i += 1;
      }
      const html: string[] = [];
      const open: Array<{ indent: number; tag: string }> = [];
      for (const item of items) {
        while (open.length > 0 && item.indent < open[open.length - 1]!.indent) html.push(`</li></${open.pop()!.tag}>`);
        const top = open[open.length - 1];
        if (!top || item.indent > top.indent) {
          const tag = item.ordered ? 'ol' : 'ul';
          open.push({ indent: item.indent, tag });
          html.push(`<${tag}><li>`);
        } else html.push('</li><li>');
        const task = /^\[([ xX])\] +(.*)$/.exec(item.text);
        html.push(task ? `<input type="checkbox" disabled${task[1] !== ' ' ? ' checked' : ''}> ${inlineHtml(task[2]!)}` : inlineHtml(item.text));
      }
      while (open.length > 0) html.push(`</li></${open.pop()!.tag}>`);
      out.push(html.join(''));
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length && lines[i]!.trim() !== '' && !/^ {0,3}(#{1,6} |>|```|~~~)/.test(lines[i]!) && !listItem(lines[i]!) && !isRule(lines[i]!)) paragraph.push(lines[i++]!.trim());
    out.push(`<p>${paragraph.map(inlineHtml).join('<br>\n')}</p>`);
  }
  return out.join('\n');
}

const PAGE_STYLE = `:root { color-scheme: light dark; --fg: #1d1d1f; --muted: #6e6e73; --line: #d2d2d7; --code: #f5f5f7; --bg: #ffffff; }
@media (prefers-color-scheme: dark) { :root { --fg: #f5f5f7; --muted: #a1a1a6; --line: #3a3a3c; --code: #1c1c1e; --bg: #101012; } }
html { background: var(--bg); }
body { max-width: 760px; margin: 0 auto; padding: 48px 28px 80px; color: var(--fg); font: 15px/1.65 -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif; }
h1, h2, h3, h4 { line-height: 1.25; margin: 1.6em 0 0.5em; } h1 { font-size: 28px; } h2 { font-size: 22px; } h3 { font-size: 18px; }
a { color: #2f7f8f; } img { max-width: 100%; }
code { font: 13px/1.5 ui-monospace, "SF Mono", Menlo, monospace; background: var(--code); padding: 1px 5px; border-radius: 5px; }
pre { background: var(--code); padding: 12px 14px; border-radius: 10px; overflow: auto; } pre code { padding: 0; background: none; }
blockquote { margin: 1em 0; padding: 0 1em; color: var(--muted); border-left: 3px solid var(--line); }
table { border-collapse: collapse; margin: 1em 0; } th, td { border: 1px solid var(--line); padding: 6px 10px; text-align: left; }
hr { border: 0; border-top: 1px solid var(--line); margin: 2em 0; }`;

/** A whole page for a Markdown file: its title, its body, and a plain style that follows the system's appearance. */
export function markdownPage(source: string, title: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(title)}</title><style>${PAGE_STYLE}</style></head><body>${markdownHtml(source)}</body></html>`;
}

/** A plain text file (a log, JSON, CSV shown as text) as a page: its text as it is, in a monospace block. */
export function textPage(source: string, title: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(title)}</title><style>${PAGE_STYLE}\nbody { max-width: none; } pre { white-space: pre-wrap; word-break: break-word; }</style></head><body><pre><code>${escape(source)}</code></pre></body></html>`;
}
