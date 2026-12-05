// Development contrast audit, run by the smoke runner for an `{ audit: name }` step
// (scripts/contrast.mjs). The script below is evaluated in a chrome page (the window or the
// palette overlay): it visits every visible text node, placeholder and field value, composites the
// backgrounds painted behind it and reports what falls below WCAG AA (4.5:1, 3:1 for large text).
// Terminal content keeps its own palette and is skipped; so are disabled controls.
// A window that is clear behind its glass (html.blur) has macOS's material under it, not black:
// every text is read over the darkest and the lightest ground that material can be, and the worse
// counts. The glass of the sidebar is a layer of its own (::before, inset 0) and is laid in too.

import { BEHIND_GROUNDS } from '../shared/material.ts';

export interface ContrastFinding {
  kind: 'text' | 'placeholder' | 'value';
  text: string;
  where: string;
  fg: string;
  bg: string;
  ratio: number;
  need: number;
  size: number;
}

export const CONTRAST_AUDIT = String.raw`(() => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const viaCanvas = (css) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const cache = new Map();
  const parse = (css) => {
    if (cache.has(css)) return cache.get(css);
    let out;
    let m = css.match(/^rgba?\(([^)]+)\)$/);
    if (m) {
      const p = m[1].split(/[\s,\/]+/).filter(Boolean).map(parseFloat);
      out = [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
    } else if ((m = css.match(/^color\(srgb\s+([^)]+)\)$/))) {
      const p = m[1].split(/[\s\/]+/).filter(Boolean).map(parseFloat);
      out = [p[0] * 255, p[1] * 255, p[2] * 255, p.length > 3 ? p[3] : 1];
    } else out = viaCanvas(css);
    cache.set(css, out);
    return out;
  };
  const over = (top, a, bottom) => [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1];
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const hex = (c) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const opacityOf = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity); return o; };

  const body = parse(getComputedStyle(document.body).backgroundColor);
  const base = body[3] >= 1 ? body : parse(getComputedStyle(document.documentElement).backgroundColor);
  const appearance = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const bases = document.documentElement.classList.contains('blur') ? ${JSON.stringify(BEHIND_GROUNDS)}[appearance].map(parse) : [base[3] >= 1 ? base : [0, 0, 0, 1]];
  // A layer of its own under everything an element holds (the glass of the sidebar: styles/material.css).
  const beneath = (el) => {
    const b = getComputedStyle(el, '::before');
    if (b.content === 'none' || (b.position !== 'absolute' && b.position !== 'fixed')) return null;
    if ([b.top, b.right, b.bottom, b.left].some((v) => v !== '0px')) return null;
    const c = parse(b.backgroundColor);
    return c[3] > 0 ? [c, parseFloat(b.opacity)] : null;
  };
  // Hit testing skips pointer-events: none (the sliding indicators): make everything hittable.
  const all = document.createElement('style');
  all.textContent = '*{pointer-events:auto!important}';
  document.head.appendChild(all);

  const backgroundAt = (el, x, y) => {
    const stack = document.elementsFromPoint(x, y);
    // Not hit at its own position: scrolled out of a clipping container, or covered.
    const at = stack.indexOf(el);
    if (at < 0) return null;
    // Something opaque painted above the text that is not part of it: the text is covered.
    for (let k = 0; k < at; k++) {
      const top = stack[k];
      if (top.contains(el) || el.contains(top)) continue;
      if (parse(getComputedStyle(top).backgroundColor)[3] > 0.6) return null;
    }
    return bases.map((ground) => {
      let color = ground;
      for (let k = stack.length - 1; k >= at; k--) {
        const o = opacityOf(stack[k]);
        const c = parse(getComputedStyle(stack[k]).backgroundColor);
        if (c[3] > 0) color = over(c, Math.min(1, c[3] * o), color);
        const layer = beneath(stack[k]);
        if (layer) color = over(layer[0], Math.min(1, layer[0][3] * layer[1] * o), color);
      }
      return color;
    });
  };

  const findings = [];
  const seen = new Set();
  const check = (el, x, y, text, colorCss, kind) => {
    const grounds = backgroundAt(el, x, y);
    if (!grounds) return;
    const cs = getComputedStyle(el);
    const c = parse(colorCss);
    const read = grounds.map((ground) => {
      const ink = over(c, Math.min(1, c[3] * opacityOf(el)), ground);
      return { fg: ink, bg: ground, r: ratio(ink, ground) };
    });
    const { fg, bg, r } = read.reduce((low, one) => (one.r < low.r ? one : low));
    const size = parseFloat(cs.fontSize);
    const weight = parseInt(cs.fontWeight, 10) || 400;
    const need = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
    if (r + 0.005 >= need) return;
    const path = [];
    for (let e = el, i = 0; e && e !== document.body && i < 4; e = e.parentElement, i++) {
      path.unshift(e.tagName.toLowerCase() + (e.classList.length ? '.' + [...e.classList].slice(0, 3).join('.') : ''));
    }
    const where = path.join(' > ');
    const key = where + hex(fg) + hex(bg);
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ kind, text: text.slice(0, 48), where, fg: hex(fg), bg: hex(bg), ratio: Math.round(r * 100) / 100, need, size });
  };

  const skip = '.xterm, .parking, script, style, svg, [hidden]';
  const range = document.createRange();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue.trim();
    const el = node.parentElement;
    if (!text || !el || el.closest(skip) || el.closest(':disabled, [aria-disabled="true"]')) continue;
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    range.selectNodeContents(node);
    const rect = range.getClientRects()[0];
    if (!rect || rect.width < 1 || rect.height < 1) continue;
    const x = rect.left + Math.min(rect.width / 2, 6);
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
    check(el, x, y, text, getComputedStyle(el).color, 'text');
  }
  for (const input of document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]), textarea')) {
    if (input.closest(skip) || input.disabled) continue;
    if (input.checkVisibility && !input.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const rect = input.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) continue;
    const x = rect.left + Math.min(rect.width / 2, 14);
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
    if (input.value) check(input, x, y, input.value, getComputedStyle(input).color, 'value');
    else if (input.placeholder) check(input, x, y, input.placeholder, getComputedStyle(input, '::placeholder').color, 'placeholder');
  }
  all.remove();
  return findings;
})()`;
