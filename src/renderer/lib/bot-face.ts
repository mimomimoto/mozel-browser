// The faces of Orca's bots and bot teams, as every surface draws them. Orca's mascot pictures are not bundled: a drawn tile
// stands for a bot everywhere Mozel shows it.

import { customFace } from '../../shared/face-colour.ts';
import { botFaces, type BotFace, type OrcaBot } from '../../shared/orca-bots.ts';
import { h } from './dom.ts';

let facesMemo: { bots: readonly OrcaBot[]; faces: Map<string, BotFace> } | null = null;
/** Every bot's face (shared/orca-bots.ts `botFaces`), computed once per bot list from main. */
export function facesOf(bots: readonly OrcaBot[]): Map<string, BotFace> {
  if (facesMemo?.bots !== bots) facesMemo = { bots, faces: botFaces(bots) };
  return facesMemo.faces;
}

/** A face drawn in a custom colour, with letters in an ink that reads on it. */
export function customTile(colour: string, letters: string, size: number): HTMLElement {
  const look = customFace(colour);
  const scale = letters.length > 1 ? 0.42 : 0.5;
  const el = h('span', { class: `obt-face tile custom${look.near.map((one) => ` near-${one}`).join('')}`, style: { width: `${size}px`, height: `${size}px`, fontSize: `${Math.max(8, Math.round(size * scale))}px`, borderRadius: `${Math.max(4, Math.round(size * 0.28))}px` }, dataset: { letters, colour, ink: look.ink }, attrs: { 'aria-hidden': 'true' } }, letters);
  el.style.setProperty('--h', colour);
  el.style.setProperty('--ink', look.ink);
  return el;
}

/** A drawn face: a rounded square in one of the four team hues, or in its own colour, with letters that tell bots apart. */
export function tileFace(face: Pick<BotFace, 'hue' | 'letters'> & { colour?: string | null }, size: number): HTMLElement {
  if (face.colour) return customTile(face.colour, face.letters, size);
  const scale = face.letters.length > 1 ? 0.42 : 0.5;
  return h('span', { class: `obt-face tile obt-h${face.hue}`, style: { width: `${size}px`, height: `${size}px`, fontSize: `${Math.max(8, Math.round(size * scale))}px`, borderRadius: `${Math.max(4, Math.round(size * 0.28))}px` }, dataset: { letters: face.letters }, attrs: { 'aria-hidden': 'true' } }, face.letters);
}

/** A bot's face: the emoji Orca keeps for it, else its tile. */
export function botFace(bot: Pick<OrcaBot, 'id' | 'name' | 'avatar'>, faces: ReadonlyMap<string, BotFace>, size: number): HTMLElement {
  if (bot.avatar.kind === 'emoji') return h('span', { class: 'obt-face emoji', style: { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.72)}px` }, attrs: { 'aria-hidden': 'true' } }, bot.avatar.text);
  return tileFace(faces.get(bot.id) ?? { hue: 0, letters: (bot.name.trim()[0] ?? '?').toUpperCase(), colour: null }, size);
}

/** A group's face: a round table with its first three members' colours as dots. */
export function groupFace(faces: ReadonlyArray<Pick<BotFace, 'hue' | 'colour'> | undefined>, size: number): HTMLElement {
  return h(
    'span',
    { class: 'obt-table', style: { width: `${size}px`, height: `${size}px` }, attrs: { 'aria-hidden': 'true' } },
    ...faces.slice(0, 3).map((face) => {
      const dot = h('i', { class: `obt-h${face?.hue ?? 0}` });
      if (face?.colour) dot.style.setProperty('--h', face.colour);
      return dot;
    }),
  );
}
