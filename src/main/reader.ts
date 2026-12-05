// Reader view extraction. A script runs inside the page (like Chrome's own reading mode does)
// and returns plain data: a title, a byline, and an ordered list of blocks with text runs. No
// HTML crosses the boundary; the chrome page builds its own DOM from this data, so the page
// cannot smuggle markup or scripts into the chrome origin.

import type { WebContents } from 'electron';
import type { ReaderArticle, ReaderBlock } from '../shared/ipc.ts';

const MAX_BLOCKS = 600;
const MAX_TEXT = 20_000;

/**
 * Runs in the page. Keep it self-contained: no imports, no closures over Node values. It stops after `maxText` characters
 * (the reader view's own limit, or a page conversation's: shared/page-chat.ts).
 */
const extractScript = (maxText: number): string => String.raw`(() => {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'NAV', 'FOOTER', 'ASIDE', 'FORM', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'VIDEO', 'AUDIO', 'SUP']);
  const NOISE = /(^|[\s_-])(nav|menu|sidebar|footer|header|comment|share|social|related|promo|advert|ad[s-]|cookie|banner|subscribe|newsletter|breadcrumb|toolbar|hatnote|ambox|infobox|navbox|metadata|toc|editsection|mw-jump|noprint)([\s_-]|$)/i;
  const text = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();
  const isNoise = (el) => NOISE.test((el.className && typeof el.className === 'string' ? el.className : '') + ' ' + (el.id || ''));
  const linkDensity = (el) => {
    const total = text(el).length || 1;
    let links = 0;
    for (const a of el.querySelectorAll('a')) links += text(a).length;
    return links / total;
  };
  const score = (el) => {
    let s = 0;
    for (const p of el.querySelectorAll('p')) { const t = text(p); if (t.length > 40) s += Math.min(t.length, 600); }
    for (const hd of el.querySelectorAll('h1,h2,h3')) s += Math.min(text(hd).length, 80);
    for (const pre of el.querySelectorAll('pre')) s += 120;
    return s * (1 - Math.min(0.9, linkDensity(el)));
  };
  let best = null;
  let bestScore = 0;
  const preferred = [...document.querySelectorAll('article, main, [role="main"], [itemprop="articleBody"]')];
  const candidates = preferred.length ? preferred : [...document.querySelectorAll('div, section, body')];
  for (const el of candidates) {
    if (isNoise(el)) continue;
    const s = score(el) * (preferred.includes(el) ? 1.3 : 1);
    if (s > bestScore) { bestScore = s; best = el; }
  }
  if (!best || bestScore < 200) return null;

  const runsOf = (el, out = []) => {
    for (const node of el.childNodes) {
      if (node.nodeType === 3) { const t = node.textContent.replace(/\s+/g, ' '); if (t) out.push({ text: t }); continue; }
      if (node.nodeType !== 1 || SKIP.has(node.tagName)) continue;
      const tag = node.tagName;
      if (tag === 'BR') { out.push({ text: '\n' }); continue; }
      const mark = tag === 'A' ? 'a' : tag === 'STRONG' || tag === 'B' ? 'b' : tag === 'EM' || tag === 'I' ? 'i' : tag === 'CODE' ? 'code' : null;
      const inner = runsOf(node, []);
      for (const run of inner) {
        if (mark === 'a') { const href = node.getAttribute('href'); if (href) { try { const u = new URL(href, location.href); if (u.protocol === 'http:' || u.protocol === 'https:') run.href = u.href; } catch {} } }
        else if (mark) run[mark] = true;
        out.push(run);
      }
    }
    return out;
  };
  const blocks = [];
  let total = 0;
  const push = (block) => { if (blocks.length < ${MAX_BLOCKS}) blocks.push(block); };
  const walk = (el) => {
    for (const node of el.children) {
      if (total > ${maxText} || blocks.length >= ${MAX_BLOCKS}) return;
      if (SKIP.has(node.tagName) || isNoise(node)) continue;
      const tag = node.tagName;
      if (/^H[1-6]$/.test(tag)) { const t = text(node); if (t) { push({ t: 'h', level: Number(tag[1]), text: t }); total += t.length; } continue; }
      if (tag === 'P') { const runs = runsOf(node); const t = runs.map((r) => r.text).join('').trim(); if (t.length > 1) { push({ t: 'p', runs }); total += t.length; } continue; }
      if (tag === 'PRE') { const t = node.textContent || ''; if (t.trim()) { push({ t: 'pre', text: t.slice(0, 5000) }); total += t.length; } continue; }
      if (tag === 'BLOCKQUOTE') { const t = text(node); if (t) { push({ t: 'quote', text: t.slice(0, 2000) }); total += t.length; } continue; }
      if (tag === 'UL' || tag === 'OL') { const items = [...node.children].filter((li) => li.tagName === 'LI').map((li) => text(li)).filter(Boolean).slice(0, 60); if (items.length) { push({ t: tag === 'OL' ? 'ol' : 'ul', items }); total += items.join('').length; } continue; }
      if (tag === 'IMG' || tag === 'PICTURE' || tag === 'FIGURE') {
        const img = tag === 'IMG' ? node : node.querySelector('img');
        const src = img && (img.currentSrc || img.src);
        if (src && /^https?:/.test(src) && (img.naturalWidth === 0 || img.naturalWidth >= 200)) { const cap = tag === 'FIGURE' ? text(node.querySelector('figcaption') || document.createElement('i')) : ''; push({ t: 'img', src, alt: img.alt || '', caption: cap }); }
        continue;
      }
      if (tag === 'HR') { push({ t: 'hr' }); continue; }
      if (tag === 'TABLE') { const t = text(node); if (t) { push({ t: 'pre', text: [...node.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => text(c)).join('  |  ')).join('\n').slice(0, 5000) }); } continue; }
      walk(node);
    }
  };
  walk(best);
  if (blocks.length === 0) return null;
  const meta = (sel) => { const el = document.querySelector(sel); return el ? (el.getAttribute('content') || '').trim() : ''; };
  const title = meta('meta[property="og:title"]') || text(document.querySelector('h1') || document.createElement('i')) || document.title;
  const byline = meta('meta[name="author"]') || text(document.querySelector('[rel="author"], .byline, .author') || document.createElement('i'));
  const site = meta('meta[property="og:site_name"]') || location.hostname;
  const words = blocks.reduce((n, b) => n + (b.text || (b.runs ? b.runs.map((r) => r.text).join('') : '') || (b.items ? b.items.join(' ') : '')).split(/\s+/).filter(Boolean).length, 0);
  return { title: title.slice(0, 300), byline: byline.slice(0, 200), site: site.slice(0, 100), url: location.href, words, blocks };
})()`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function str(value: unknown, max = 5000): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/** Re-validates the page's answer: only known block shapes and http(s) URLs survive. */
function sanitize(raw: unknown): ReaderArticle | null {
  if (!isRecord(raw) || !Array.isArray(raw['blocks'])) return null;
  const blocks: ReaderBlock[] = [];
  for (const block of raw['blocks'].slice(0, MAX_BLOCKS)) {
    if (!isRecord(block)) continue;
    switch (block['t']) {
      case 'h': {
        const level = typeof block['level'] === 'number' ? Math.min(6, Math.max(1, Math.round(block['level']))) : 2;
        blocks.push({ t: 'h', level, text: str(block['text'], 500) });
        break;
      }
      case 'p': {
        const runs = Array.isArray(block['runs'])
          ? block['runs']
              .filter(isRecord)
              .map((run) => {
                const href = str(run['href'], 2048);
                return {
                  text: str(run['text'], 5000),
                  ...(href && /^https?:\/\//.test(href) ? { href } : {}),
                  ...(run['b'] === true ? { b: true } : {}),
                  ...(run['i'] === true ? { i: true } : {}),
                  ...(run['code'] === true ? { code: true } : {}),
                };
              })
          : [];
        if (runs.length) blocks.push({ t: 'p', runs });
        break;
      }
      case 'pre':
        blocks.push({ t: 'pre', text: str(block['text']) });
        break;
      case 'quote':
        blocks.push({ t: 'quote', text: str(block['text'], 2000) });
        break;
      case 'ul':
      case 'ol': {
        const items = Array.isArray(block['items']) ? block['items'].map((i) => str(i, 1000)).filter(Boolean) : [];
        if (items.length) blocks.push({ t: block['t'], items });
        break;
      }
      case 'img': {
        const src = str(block['src'], 2048);
        if (/^https?:\/\//.test(src)) blocks.push({ t: 'img', src, alt: str(block['alt'], 300), caption: str(block['caption'], 500) });
        break;
      }
      case 'hr':
        blocks.push({ t: 'hr' });
        break;
      default:
        break;
    }
  }
  if (blocks.length === 0) return null;
  const url = str(raw['url'], 2048);
  return {
    title: str(raw['title'], 300),
    byline: str(raw['byline'], 200),
    site: str(raw['site'], 100),
    url: /^https?:\/\//.test(url) ? url : '',
    words: typeof raw['words'] === 'number' ? Math.max(0, Math.round(raw['words'])) : 0,
    blocks,
  };
}

/**
 * The page as an article, or null where it reads as none. `world`: an isolated world to read it in (the page's own scripts
 * never see the reading; a page conversation's), else the page's own; `maxText`: where it stops (characters).
 */
export async function extractArticle(contents: WebContents, options: { world?: number; maxText?: number } = {}): Promise<ReaderArticle | null> {
  const code = extractScript(Math.max(1000, Math.round(options.maxText ?? MAX_TEXT)));
  const run = options.world !== undefined ? contents.executeJavaScriptInIsolatedWorld(options.world, [{ code }]) : contents.executeJavaScript(code, false);
  const raw: unknown = await Promise.race([run, new Promise((resolve) => setTimeout(() => resolve(null), 4000))]);
  return sanitize(raw);
}
