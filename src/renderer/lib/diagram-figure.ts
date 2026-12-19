// Mermaid diagrams in agent-written Markdown (answers, a project's wiki). Main draws them in a hidden page of its own
// (main/diagrams.ts) in the page's colours; they are shown as pictures with the source a press away, and redrawn when
// the scheme or the appearance changes.

import { api } from './api.ts';
import { h } from './dom.ts';
import { onSchemeChange } from './scheme.ts';

/** Each figure's source, and main's drawings keyed by source, colours and appearance. */
const DIAGRAM_CODE = new WeakMap<HTMLElement, string>();
const DIAGRAMS_DRAWN = new Map<string, Promise<{ svg: string | null; error: string | null }>>();
const DIAGRAMS_KEPT = 60;

/** The page's colours as Mermaid's theme takes them (#rrggbb), read from a pixel since computed colours come in many forms. */
function diagramVars(): Record<string, string> {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  const probe = document.createElement('span');
  document.body.append(probe);
  const hex = (token: string): string | undefined => {
    if (!pen) return undefined;
    probe.style.color = `var(${token})`;
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = getComputedStyle(probe).color;
    pen.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = pen.getImageData(0, 0, 1, 1).data;
    return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  };
  const pairs: Array<[string, string]> = [
    ['background', '--bg'],
    ['primaryColor', '--g2'],
    ['primaryTextColor', '--fg'],
    ['primaryBorderColor', '--border-strong'],
    ['secondaryColor', '--g3'],
    ['tertiaryColor', '--g1'],
    ['lineColor', '--fg-muted'],
    ['textColor', '--fg'],
    ['noteBkgColor', '--bg-elevated'],
    ['noteTextColor', '--fg'],
  ];
  const vars: Record<string, string> = {};
  for (const [name, token] of pairs) {
    const value = hex(token);
    if (value) vars[name] = value;
  }
  probe.remove();
  const face = getComputedStyle(document.body).fontFamily.replace(/[^\w\s,"'.-]/g, '').slice(0, 200);
  if (face !== '') vars['fontFamily'] = face;
  return vars;
}

/** Draws one figure, or redraws it in the current colours. */
async function drawDiagram(figure: HTMLElement): Promise<void> {
  const code = DIAGRAM_CODE.get(figure);
  if (code === undefined) return;
  const vars = diagramVars();
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const key = JSON.stringify([code, vars, dark]);
  let drawn = DIAGRAMS_DRAWN.get(key);
  if (!drawn) {
    drawn = api.invoke('diagram:draw', { code, vars, dark }).catch((error: unknown) => ({ svg: null, error: error instanceof Error ? error.message : 'It could not be drawn' }));
    DIAGRAMS_DRAWN.set(key, drawn);
    if (DIAGRAMS_DRAWN.size > DIAGRAMS_KEPT) DIAGRAMS_DRAWN.delete(DIAGRAMS_DRAWN.keys().next().value ?? '');
  }
  const { svg, error } = await drawn;
  const picture = figure.querySelector<HTMLImageElement>('.md-diagram-picture');
  const words = figure.querySelector<HTMLElement>('pre');
  const note = figure.querySelector<HTMLElement>('.md-diagram-note');
  const toggle = figure.querySelector<HTMLButtonElement>('.md-diagram-toggle');
  if (!picture || !words || !note || !toggle) return;
  if (svg) {
    picture.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    picture.hidden = false;
    words.hidden = true;
    note.hidden = true;
    toggle.hidden = false;
    toggle.textContent = 'Code';
  } else {
    picture.hidden = true;
    words.hidden = false;
    note.textContent = `Not drawn: ${error ?? 'it could not be drawn'}`;
    note.hidden = false;
    toggle.hidden = true;
  }
}

/**
 * What a figure is drawn from (source, current colours, appearance), for main to draw it again when saving; null for
 * an element that is not a drawn diagram.
 */
export function diagramSource(figure: HTMLElement): { code: string; vars: Record<string, string>; dark: boolean } | null {
  const code = DIAGRAM_CODE.get(figure);
  if (code === undefined || !figure.querySelector<HTMLImageElement>('.md-diagram-picture')?.src) return null;
  return { code, vars: diagramVars(), dark: window.matchMedia('(prefers-color-scheme: dark)').matches };
}

onSchemeChange(() => {
  for (const figure of document.querySelectorAll<HTMLElement>('.md-diagram')) void drawDiagram(figure);
});

/**
 * A Mermaid diagram shown as a picture drawn by main (main/diagrams.ts), its source behind "Code". Until it is drawn,
 * or when it cannot be, the source stands with the reason under it.
 */
export function diagramFigure(code: string): HTMLElement {
  const words = h('pre', { dataset: { lang: 'mermaid' } }, h('code', {}, code));
  const picture = h('img', { class: 'md-diagram-picture', hidden: true, attrs: { alt: 'A diagram, drawn from the words beside it' } });
  const note = h('p', { class: 'md-diagram-note', hidden: true });
  const toggle = h('button', { class: 'btn sm ghost md-diagram-toggle', type: 'button', hidden: true, title: 'The words it is drawn from' }, 'Code');
  toggle.addEventListener('click', () => {
    const showWords = words.hidden;
    words.hidden = !showWords;
    picture.hidden = showWords;
    toggle.textContent = showWords ? 'Diagram' : 'Code';
    toggle.title = showWords ? 'The diagram' : 'The words it is drawn from';
  });
  // Expand diagram: the picture large over the page until Escape or a press.
  const expand = h('button', { class: 'btn sm ghost md-diagram-expand', type: 'button', title: 'Expand diagram' }, 'Expand diagram');
  expand.addEventListener('click', () => {
    if (picture.hidden || !picture.src) return;
    const big = h('dialog', { class: 'md-diagram-big', attrs: { 'aria-label': 'The diagram, expanded' } }, h('img', { attrs: { src: picture.src, alt: picture.alt } }));
    big.addEventListener('click', () => big.close());
    big.addEventListener('close', () => big.remove());
    document.body.append(big);
    big.showModal();
  });
  const figure = h('figure', { class: 'md-diagram' }, picture, words, h('div', { class: 'md-diagram-foot' }, note, expand, toggle));
  DIAGRAM_CODE.set(figure, code);
  void drawDiagram(figure);
  return figure;
}
