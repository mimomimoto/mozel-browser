// The agent's cursor (main/agent-layer.ts): drawn in a transparent view of Mozel's own that sits exactly over a page an
// agent drives. The page is another process and another origin: it cannot read this layer, find it in its DOM, or
// draw a cursor that passes for it. The layer has no bridge and sends nothing: main calls `__agentLayer.draw` with
// what each agent does, in the page's own pixels.
//
// Each agent has a pointer in its team colour with its name beside it. Before a press it glides to the target
// (ease-in-out, 260 ms; under Reduce Motion it jumps), then a ring opens where it pressed; a field it types into gets
// an outline, a light tint and a caret in its colour; what it reads is outlined for a moment; a scroll shows its
// direction at the page's edge. Several agents on one page each have their own. When the user presses on the layer
// (the page belongs to the agent while it drives), a note says whose it is and how to take it back.

import './styles/agent-layer.css';
import { GLIDE_MS, READ_MS, RIPPLE_MS, SCROLL_MS, STILL_MS, type CursorMessage, type CursorRect } from '../shared/agent-cursor.ts';

const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
const SVG = 'http://www.w3.org/2000/svg';

interface Agent {
  id: string;
  name: string;
  colour: string;
  cursor: HTMLElement;
  label: HTMLElement;
  box: HTMLElement | null;
  read: HTMLElement | null;
  timers: number[];
  placed: boolean;
}

const agents = new Map<string, Agent>();
/** What was drawn, newest last (read by tests; nothing leaves the layer). */
const seen: Array<{ kind: string; id: string; x?: number; y?: number; at: number; colour?: string }> = [];

/** The ink that reads on a colour: white or near black, whichever contrasts more. */
function inkOn(hex: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return '#ffffff';
  const n = Number.parseInt(m[1]!, 16);
  const lin = (c: number): number => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return (1.05 / (l + 0.05) >= (l + 0.05) / 0.05 ? '#ffffff' : '#101416');
}

function make(id: string): Agent {
  const cursor = document.createElement('div');
  cursor.className = 'ag-cursor';
  const pointer = document.createElementNS(SVG, 'svg');
  for (const [key, value] of Object.entries({ class: 'ag-pointer', viewBox: '0 0 22 24', 'aria-hidden': 'true' })) pointer.setAttribute(key, value);
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', 'M2 2 L2 19 L6.6 14.8 L9.6 21.6 L13 20.1 L10 13.4 L16.4 13.2 Z');
  pointer.append(path);
  const label = document.createElement('div');
  label.className = 'ag-label';
  cursor.append(pointer, label);
  document.body.append(cursor);
  return { id, name: '', colour: '#3d73b6', cursor, label, box: null, read: null, timers: [], placed: false };
}

function agentOf(id: string): Agent {
  let agent = agents.get(id);
  if (!agent) {
    agent = make(id);
    agents.set(id, agent);
  }
  return agent;
}

function paint(agent: Agent): void {
  for (const el of [agent.cursor, agent.box, agent.read]) {
    if (!el) continue;
    el.style.setProperty('--agent', agent.colour);
    el.style.setProperty('--agent-ink', inkOn(agent.colour));
  }
  agent.label.textContent = agent.name;
}

function later(agent: Agent, ms: number, run: () => void): void {
  agent.timers.push(window.setTimeout(run, ms));
}

function moveTo(agent: Agent, x: number, y: number, still: boolean): void {
  // The first placement and Reduce Motion: there at once. Otherwise it glides from where it was.
  const glide = agent.placed && !still && !reduce.matches;
  agent.cursor.classList.toggle('glide', glide);
  agent.cursor.style.setProperty('--glide', `${GLIDE_MS}ms`);
  agent.cursor.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  agent.placed = true;
}

function ripple(agent: Agent, x: number, y: number): void {
  const ring = document.createElement('div');
  ring.className = 'ag-ripple';
  ring.style.left = `${x}px`;
  ring.style.top = `${y}px`;
  ring.style.setProperty('--agent', agent.colour);
  document.body.append(ring);
  const frames = reduce.matches ? [{ opacity: 0.9 }, { opacity: 0 }] : [{ opacity: 0.9, transform: 'scale(0.6)' }, { opacity: 0, transform: 'scale(1.6)' }];
  ring.animate(frames, { duration: RIPPLE_MS, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'forwards' }).finished.then(
    () => ring.remove(),
    () => ring.remove(),
  );
}

function place(el: HTMLElement, rect: CursorRect): void {
  el.style.left = `${rect.x}px`;
  el.style.top = `${rect.y}px`;
  el.style.width = `${rect.width}px`;
  el.style.height = `${rect.height}px`;
}

function focusBox(agent: Agent, rect: CursorRect): void {
  if (!agent.box) {
    agent.box = document.createElement('div');
    agent.box.className = 'ag-box typing';
    const caret = document.createElement('div');
    caret.className = 'ag-caret';
    agent.box.append(caret);
    document.body.append(agent.box);
    paint(agent);
  }
  place(agent.box, rect);
  agent.box.classList.add('shown');
}

function readBox(agent: Agent, rect: CursorRect | null): void {
  if (!agent.read) {
    agent.read = document.createElement('div');
    agent.read.className = 'ag-read';
    document.body.append(agent.read);
    paint(agent);
  }
  place(agent.read, rect ?? { x: 4, y: 4, width: Math.max(0, window.innerWidth - 8), height: Math.max(0, window.innerHeight - 8) });
  agent.read.classList.add('shown');
  later(agent, READ_MS, () => agent.read?.classList.remove('shown'));
}

function scrollSign(agent: Agent, dx: number, dy: number): void {
  const sign = document.createElement('div');
  sign.className = 'ag-scroll shown';
  sign.style.setProperty('--agent', agent.colour);
  sign.style.setProperty('--agent-ink', inkOn(agent.colour));
  const down = dy > 0 || (dy === 0 && dx > 0);
  sign.style.top = down ? `${Math.max(8, window.innerHeight - 48)}px` : '18px';
  const icon = document.createElementNS(SVG, 'svg');
  icon.setAttribute('viewBox', '0 0 14 14');
  icon.setAttribute('aria-hidden', 'true');
  const arrow = document.createElementNS(SVG, 'path');
  arrow.setAttribute('d', down ? 'M7 2 V12 M3 8 L7 12 L11 8' : 'M7 12 V2 M3 6 L7 2 L11 6');
  icon.append(arrow);
  sign.append(icon);
  document.body.append(sign);
  later(agent, SCROLL_MS, () => {
    sign.classList.remove('shown');
    later(agent, 200, () => sign.remove());
  });
}

function gone(id: string): void {
  const agent = agents.get(id);
  if (!agent) return;
  for (const timer of agent.timers) window.clearTimeout(timer);
  for (const el of [agent.cursor, agent.box, agent.read]) el?.remove();
  agents.delete(id);
}

function draw(message: CursorMessage): void {
  if (!message || typeof message !== 'object' || typeof message.id !== 'string') return;
  if (message.kind === 'gone') {
    gone(message.id);
    seen.push({ kind: 'gone', id: message.id, at: Date.now() });
    return;
  }
  const agent = agentOf(message.id);
  switch (message.kind) {
    case 'agent':
      agent.name = message.name;
      agent.colour = message.colour;
      paint(agent);
      break;
    case 'move':
      moveTo(agent, message.x, message.y, message.still);
      break;
    case 'click':
      moveTo(agent, message.x, message.y, true);
      ripple(agent, message.x, message.y);
      break;
    case 'focus':
      focusBox(agent, message.rect);
      break;
    case 'read':
      readBox(agent, message.rect);
      break;
    case 'scroll':
      scrollSign(agent, message.dx, message.dy);
      break;
  }
  const at = 'x' in message ? { x: message.x, y: message.y } : 'rect' in message && message.rect ? { x: message.rect.x, y: message.rect.y } : {};
  seen.push({ kind: message.kind, id: message.id, ...at, at: Date.now(), colour: agent.colour });
  if (seen.length > 200) seen.splice(0, seen.length - 200);
}

// The user pressed where an agent works: say whose page it is now, and how to take it back.
const note = document.createElement('div');
note.className = 'ag-note';
document.body.append(note);
let noteTimer = 0;
document.addEventListener('pointerdown', (event) => {
  const names = [...agents.values()].map((agent) => agent.name.split(' · ')[0] || 'An agent');
  const who = names.length === 0 ? 'An agent' : [...new Set(names)].join(' and ');
  note.textContent = `${who} ${names.length > 1 ? 'are' : 'is'} using this page. Stop or Take Over on the page’s bar.`;
  note.style.left = `${Math.max(8, Math.min(event.clientX + 12, window.innerWidth - 310))}px`;
  note.style.top = `${Math.max(8, Math.min(event.clientY + 14, window.innerHeight - 60))}px`;
  note.classList.add('shown');
  window.clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => note.classList.remove('shown'), 2400);
  seen.push({ kind: 'press', id: '', x: event.clientX, y: event.clientY, at: Date.now() });
});

(globalThis as unknown as { __agentLayer: unknown }).__agentLayer = {
  draw,
  seen,
  /** How long a glide takes now: 0 under Reduce Motion (main waits this long before a press lands). */
  glideMs: () => (reduce.matches ? STILL_MS : GLIDE_MS),
};
