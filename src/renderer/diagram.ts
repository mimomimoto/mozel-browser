// The page that draws Mermaid diagrams. Main loads it in a hidden window (main/diagrams.ts): an in-memory session that
// reaches nothing but this page, no preload, nothing it returns trusted. Main asks through `drawDiagram` and gets an
// SVG at its own size or an error. The chrome page shows the SVG as an image, where nothing in it can run or fetch.

import mermaid from 'mermaid';

let counter = 0;

type Drawn = { svg: string } | { error: string };

/** The drawing at its own size (Mermaid writes width 100% and a max-width), so an image of it is not stretched. */
function sized(svg: string): string {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  const box = (root.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  if (box.length === 4 && box.every(Number.isFinite) && (box[2] ?? 0) > 0 && (box[3] ?? 0) > 0) {
    root.setAttribute('width', String(Math.ceil(box[2] ?? 0)));
    root.setAttribute('height', String(Math.ceil(box[3] ?? 0)));
    root.style.removeProperty('max-width');
  }
  return new XMLSerializer().serializeToString(root);
}

async function drawDiagram(code: string, vars: Record<string, string>, dark: boolean): Promise<Drawn> {
  mermaid.initialize({
    startOnLoad: false,
    // No links, scripts or HTML labels: words are drawn as SVG text.
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    theme: 'base',
    darkMode: dark,
    themeVariables: vars,
    ...(vars['fontFamily'] ? { fontFamily: vars['fontFamily'] } : {}),
  });
  counter += 1;
  const id = `diagram-${counter}`;
  try {
    const { svg } = await mermaid.render(id, code);
    return { svg: sized(svg) };
  } catch (error) {
    // Mermaid's first line ("Parse error on line 3:") is the message; the rest points at the place.
    const first = (error instanceof Error ? error.message : String(error)).split('\n')[0]?.replace(/:\s*$/, '').trim() ?? '';
    return { error: first === '' ? 'It could not be drawn' : first.slice(0, 300) };
  } finally {
    // Remove what Mermaid leaves in the page while drawing (and after an error).
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
  }
}

/**
 * A drawing as a PNG for saving: the SVG on a canvas at `scale` times its size (no side over 8192 px), on the ground it
 * was drawn for so its words stay readable.
 */
async function diagramPng(svg: string, scale: number, ground: string): Promise<{ png: string } | { error: string }> {
  try {
    const picture = new Image();
    picture.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await picture.decode();
    const most = Math.max(picture.naturalWidth, picture.naturalHeight, 1);
    const factor = Math.min(scale, 8192 / most);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(picture.naturalWidth * factor));
    canvas.height = Math.max(1, Math.round(picture.naturalHeight * factor));
    const pen = canvas.getContext('2d');
    if (!pen) return { error: 'It could not be drawn as a picture' };
    if (/^#[0-9a-f]{6}$/i.test(ground)) {
      pen.fillStyle = ground;
      pen.fillRect(0, 0, canvas.width, canvas.height);
    }
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
    return { png: canvas.toDataURL('image/png') };
  } catch (error) {
    return { error: (error instanceof Error ? error.message : String(error)).slice(0, 300) || 'It could not be drawn as a picture' };
  }
}

Object.assign(window, { drawDiagram, diagramPng });
