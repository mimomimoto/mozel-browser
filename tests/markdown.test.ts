// Markdown renderer: structure and safety (no HTML injection, only http(s) links and images).
import { test } from 'node:test';
import assert from 'node:assert/strict';

// The renderer builds DOM nodes; give it a minimal fake document.
const fakeDocument = () => {
  class Node {
    children: Node[] = [];
    tag: string;
    text = '';
    attrs = new Map<string, string>();
    classList = { add: (...c: string[]) => this.attrs.set('class', `${this.attrs.get('class') ?? ''} ${c.join(' ')}`.trim()) };
    dataset: Record<string, string> = {};
    title = '';
    listeners = new Map<string, (event: Event) => void>();
    constructor(tag: string) {
      this.tag = tag;
    }
    appendChild(n: Node) {
      this.children.push(n);
      return n;
    }
    prepend(n: Node) {
      this.children.unshift(n);
    }
    setAttribute(k: string, v: string) {
      this.attrs.set(k, v);
    }
    addEventListener(name: string, fn: (event: Event) => void) {
      this.listeners.set(name, fn);
    }
    set className(v: string) {
      this.attrs.set('class', v);
    }
    get textContent(): string {
      return this.text + this.children.map((c) => c.textContent).join('');
    }
  }
  const doc = {
    createElement: (tag: string) => new Node(tag),
    createTextNode: (text: string) => Object.assign(new Node('#text'), { text }),
    createDocumentFragment: () => new Node('#fragment'),
  };
  (globalThis as unknown as { document: unknown }).document = doc;
  (globalThis as unknown as { Node: unknown }).Node = Node;
  (globalThis as unknown as { HTMLInputElement: unknown }).HTMLInputElement = class {};
  (globalThis as unknown as { HTMLButtonElement: unknown }).HTMLButtonElement = class {};
  (globalThis as unknown as { HTMLTextAreaElement: unknown }).HTMLTextAreaElement = class {};
  (globalThis as unknown as { HTMLSelectElement: unknown }).HTMLSelectElement = class {};
  return Node;
};

type N = InstanceType<ReturnType<typeof fakeDocument>>;
fakeDocument();
const { renderMarkdown } = await import('../src/renderer/lib/markdown.ts');

const tags = (n: N): string[] => n.children.map((c) => c.tag);

test('a fenced block the caller draws itself (a diagram) takes the block’s place; any other stays code', () => {
  const asked: Array<[string, string]> = [];
  const drawn = (globalThis as unknown as { document: { createElement: (tag: string) => unknown } }).document.createElement('figure');
  const frag = renderMarkdown(['```mermaid', 'flowchart LR', '  A --> B', '```', '```ts', 'const a = 1;', '```'].join('\n'), {
    onLink: () => undefined,
    diagram: (lang, code) => {
      asked.push([lang, code]);
      return lang === 'mermaid' ? (drawn as HTMLElement) : null;
    },
  });
  assert.deepEqual(tags(frag as unknown as N), ['figure', 'pre']);
  assert.deepEqual(asked, [['mermaid', 'flowchart LR\n  A --> B'], ['ts', 'const a = 1;']]);
});

test('renders headings, paragraphs, lists, code fences and tables', () => {
  const frag = renderMarkdown('# Title\n\nSome *em* and **strong** `code`.\n\n- a\n- b\n  - nested\n\n```ts\nconst x = 1;\n```\n\n| h1 | h2 |\n|----|----|\n| 1 | 2 |\n', { onLink: () => undefined }) as unknown as N;
  assert.deepEqual(tags(frag), ['h1', 'p', 'ul', 'pre', 'table']);
  const p = frag.children[1]!;
  assert.deepEqual(tags(p), ['#text', 'em', '#text', 'strong', '#text', 'code', '#text']);
  assert.equal(frag.children[2]!.children[1]!.children.at(-1)!.tag, '#fragment');
  assert.equal(frag.children[3]!.children[0]!.textContent, 'const x = 1;');
});

test('an address written bare in a sentence is a link; its trailing stop stays words; code and other schemes stay text', () => {
  const opened: string[] = [];
  const frag = renderMarkdown('See https://example.com/a?b=1. And (also https://x.dev/y), 日本語の https://mozel.dev/path。 `https://not.a/link` ftp://no.example', { onLink: (href) => opened.push(href) }) as unknown as N;
  const p = frag.children[0]!;
  const anchors = p.children.filter((c) => c.tag === 'a');
  assert.deepEqual(anchors.map((a) => a.title), ['https://example.com/a?b=1', 'https://x.dev/y', 'https://mozel.dev/path']);
  assert.ok(p.textContent.includes('https://example.com/a?b=1. And'), 'the full stop after the address stays in the words');
  assert.equal(p.children.filter((c) => c.tag === 'code').length, 1);
  anchors[2]!.listeners.get('click')!({ preventDefault: () => undefined } as unknown as Event);
  assert.deepEqual(opened, ['https://mozel.dev/path']);
  // A link written as Markdown is one link, not two.
  const md = renderMarkdown('[the site](https://mozel.dev) and <https://example.com>', { onLink: () => undefined }) as unknown as N;
  assert.deepEqual(md.children[0]!.children.filter((c) => c.tag === 'a').map((a) => a.title), ['https://mozel.dev', 'https://example.com']);
});

test('never emits raw HTML and only allows http(s) links and images', () => {
  const opened: string[] = [];
  const frag = renderMarkdown('<script>alert(1)</script> [x](javascript:alert(1)) [ok](https://example.com) ![i](file:///etc/passwd)', { onLink: (href) => opened.push(href) }) as unknown as N;
  const p = frag.children[0]!;
  assert.equal(p.children.some((c) => c.tag === 'script'), false);
  assert.ok(p.textContent.includes('<script>alert(1)</script>'));
  const anchors = p.children.filter((c) => c.tag === 'a');
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0]!.title, 'https://example.com');
  anchors[0]!.listeners.get('click')!({ preventDefault: () => undefined } as unknown as Event);
  assert.deepEqual(opened, ['https://example.com']);
  assert.equal(p.children.some((c) => c.tag === 'img'), false);
});

test('a bare address ends where the address ends: Japanese words and full-width marks after it stay words (GFM extended autolinks)', () => {
  const links = (text: string): Array<{ href: string; after: string }> => {
    const p = (renderMarkdown(text, { onLink: () => undefined }) as unknown as N).children[0]!;
    return p.children.flatMap((c, i) => (c.tag === 'a' ? [{ href: c.title, after: p.children[i + 1]?.textContent ?? '' }] : []));
  };
  const line = '**参考ページ:** https://example.com/docs/page-42（上の「概要」から開けます）';
  assert.deepEqual(links(line), [{ href: 'https://example.com/docs/page-42', after: '（上の「概要」から開けます）' }]);
  assert.deepEqual(links('ここ https://example.com/a。次へ').map((one) => one.href), ['https://example.com/a']);
  assert.deepEqual(links('ここ https://example.com/a、次 https://example.com/b').map((one) => one.href), ['https://example.com/a', 'https://example.com/b']);
  assert.deepEqual(links('見て https://example.com/a）').map((one) => one.href), ['https://example.com/a']);
  assert.deepEqual(links('見て\u3000https://example.com/a\u3000です').map((one) => one.href), ['https://example.com/a']);
  assert.deepEqual(links('(https://example.com/a)'), [{ href: 'https://example.com/a', after: ')' }]);
  assert.deepEqual(links('see https://en.wikipedia.org/wiki/Foo_(bar) now').map((one) => one.href), ['https://en.wikipedia.org/wiki/Foo_(bar)']);
  assert.deepEqual(links('see https://en.wikipedia.org/wiki/Foo_(bar)).').map((one) => one.href), ['https://en.wikipedia.org/wiki/Foo_(bar)']);
  assert.deepEqual(links('ok https://example.com/a?b=1&c=2#x!').map((one) => one.href), ['https://example.com/a?b=1&c=2#x']);
  // Written as Markdown, an address stays what it says.
  assert.deepEqual(links('[ページ](https://example.com/a) と <https://example.com/b>').map((one) => one.href), ['https://example.com/a', 'https://example.com/b']);
});

test('a link to a file of this machine is a link where the caller opens such files: a file: address in a link or bare, a path in angle brackets', async () => {
  const { namesLocalFile } = await import('../src/shared/local-pages.ts');
  const read = (text: string, local?: (href: string) => boolean): { hrefs: string[]; words: string; opened: string[] } => {
    const opened: string[] = [];
    const p = (renderMarkdown(text, { onLink: (href) => opened.push(href), ...(local ? { local } : {}) }) as unknown as N).children[0]!;
    const anchors = p.children.filter((c) => c.tag === 'a');
    for (const a of anchors) a.listeners.get('click')!({ preventDefault: () => undefined } as unknown as Event);
    return { hrefs: anchors.map((a) => a.title), words: p.textContent, opened };
  };
  // In a link: the address as written goes to the caller.
  assert.deepEqual(read('[Report](file:///Users/me/proj/report.html)', namesLocalFile).opened, ['file:///Users/me/proj/report.html']);
  // Bare, in a Japanese sentence: the address ends at its extension, the words go on.
  const bare = read('ページ: file:///Users/me/proj/reports/sub.htmlを開いてください。', namesLocalFile);
  assert.deepEqual(bare.opened, ['file:///Users/me/proj/reports/sub.html']);
  assert.ok(bare.words.endsWith('を開いてください。'));
  assert.deepEqual(read('see file:///Users/me/My%20Dir/a.html.', namesLocalFile).hrefs, ['file:///Users/me/My Dir/a.html'], 'its title is the address with its escapes undone; the full stop stays words');
  // A path with spaces in angle brackets, and one written with %20.
  assert.deepEqual(read('[Space](</Users/me/my dir/space.html>) [Enc](/Users/me/my%20dir/space.html)', namesLocalFile).opened, ['/Users/me/my dir/space.html', '/Users/me/my%20dir/space.html']);
  // Without a caller that opens such files: plain words; and a scheme that is not a file's is never a link.
  assert.deepEqual(read('file:///Users/me/proj/report.html [x](file:///a/b.html)').hrefs, []);
  assert.deepEqual(read('[x](javascript:alert(1)) [y](docs/README)', namesLocalFile).hrefs, []);
});
