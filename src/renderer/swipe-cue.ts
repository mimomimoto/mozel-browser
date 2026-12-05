// The cue of a page swipe (main/swipe-cue.ts): a thin chevron at the page's edge, pointing back or forward, in a pale
// neutral grey, barely there over a white page and over a dark one.
//
// It slips a short way in from the edge the fingers move away from as they go (its travel and its opacity are the
// swipe's progress); when the swipe has gone its distance it steps up a little (more opacity, a hair thicker), and
// once the page it led to has come it slips on and is gone. A swipe that stops short sends it back to the edge. A
// way with no page to go to gives the same chevron, fainter, which comes out less and less and never steps up.
// No glass, no glow, no colour of the scheme's: one grey stroke.
//
// The page has no bridge: main calls `__swipeCue` with what to show. With Reduce Motion on, the chevron stands at its
// place and never slides; it says the same with its opacity.

import './styles/swipe-cue.css';
import { cueTravel, type CueMessage, type CueSide } from '../shared/page-swipe.ts';

/** From its place back to the page's edge (px): it slips in this far. */
const TRAVEL = 16;
/** How far it slips on into the page as it goes after the swipe went (px). */
const WENT_ON = 8;

// Following samples that come every two frames: linear, a little longer than the gap between them, so that it never
// stops between two. In and out quickly, no overshoot, nothing that lingers.
const FOLLOW = 'transform 48ms linear, opacity 48ms linear';
const ENTER = 'transform 80ms var(--ease-out), opacity 80ms var(--ease-out)';
const ARM = 'opacity 80ms var(--ease-out)';
const WENT = 'transform 120ms var(--ease-out), opacity 120ms var(--ease-out)';
const FALL = 'transform 100ms var(--ease-out), opacity 100ms var(--ease-out)';

/** Barely there: its opacity while it follows (from, to), blocked, and armed. More where the system asks for more contrast. */
const SEEN = { from: 0.1, to: 0.5, blockedTo: 0.28, armed: 0.72 } as const;
const MORE_CONTRAST = 1.4;

const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
const moreContrast = window.matchMedia('(prefers-contrast: more)');

const SVG = 'http://www.w3.org/2000/svg';
const line = document.createElementNS(SVG, 'path');
line.setAttribute('d', 'M14 3 L5 14 L14 25');
const drawing = document.createElementNS(SVG, 'svg');
for (const [key, value] of Object.entries({ viewBox: '0 0 20 28', width: '20', height: '28', 'aria-hidden': 'true', class: 'chevron' })) drawing.setAttribute(key, value);
drawing.append(line);

const mark = document.createElement('div');
mark.className = 'mark';
mark.append(drawing);
const cue = document.createElement('div');
cue.className = 'cue';
cue.dataset['state'] = 'idle';
cue.dataset['side'] = 'back';
cue.append(mark);
document.body.append(cue);

let side: CueSide = 'back';
let blocked = false;
/** The mark is out (not in its hidden pose). */
let shown = false;

/** `travel`: 0 at the page's edge, 1 at its place, more: on into the page. */
function pose(travel: number, opacity: number, transition: string): void {
  const out = (side === 'back' ? -1 : 1) * (1 - travel) * TRAVEL;
  mark.style.transition = transition;
  mark.style.transform = reduce.matches ? 'none' : `translateX(${out.toFixed(2)}px)`;
  const seen = opacity * (moreContrast.matches ? MORE_CONTRAST : 1);
  mark.style.opacity = String(Math.round(Math.min(1, Math.max(0, seen)) * 1000) / 1000);
}

/** At the edge, at once: what comes next eases from there. */
function fromEdge(): void {
  pose(0, 0, 'none');
  void mark.offsetWidth;
}

function opacityFor(progress: number): number {
  return SEEN.from + ((blocked ? SEEN.blockedTo : SEEN.to) - SEEN.from) * progress;
}

function note(state: string, progress: number | null): void {
  cue.dataset['state'] = state;
  cue.dataset['side'] = side;
  if (progress === null) delete cue.dataset['progress'];
  else cue.dataset['progress'] = progress.toFixed(2);
  cue.toggleAttribute('data-blocked', blocked);
}

/** Two frames: the page has drawn what it was told. */
function drawn(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

function render(message: CueMessage): Promise<void> | undefined {
  switch (message.state) {
    case 'track': {
      const entering = message.fresh || !shown || message.side !== side;
      side = message.side;
      blocked = message.blocked;
      if (entering) fromEdge();
      shown = true;
      const progress = Math.min(1, Math.max(0, message.progress));
      note('track', progress);
      pose(cueTravel(progress, blocked), opacityFor(progress), entering ? ENTER : FOLLOW);
      return undefined;
    }
    case 'armed': {
      const entering = !shown || message.side !== side;
      side = message.side;
      blocked = false;
      if (entering) fromEdge();
      shown = true;
      note('armed', 1);
      pose(1, SEEN.armed, entering ? ENTER : ARM);
      return undefined;
    }
    case 'went':
      if (!shown) return undefined;
      shown = false;
      note('went', null);
      pose(1 + WENT_ON / TRAVEL, 0, WENT);
      return undefined;
    case 'fall':
      if (!shown) return undefined;
      shown = false;
      note('fall', null);
      pose(0, 0, FALL);
      return undefined;
    case 'reset':
      shown = false;
      note('idle', null);
      pose(0, 0, 'none');
      return drawn();
  }
}

// Reduce Motion turned on or off: the hidden pose follows at once, not at the next swipe.
reduce.addEventListener('change', () => {
  if (!shown) pose(0, 0, 'none');
});

(globalThis as unknown as { __swipeCue: (message: CueMessage) => Promise<void> | undefined }).__swipeCue = render;
