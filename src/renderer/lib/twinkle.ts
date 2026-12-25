// The mark of an agent at work: Mozel's planet in pixels whose grains twinkle in turn (`.grains`, styles/dots.css; the
// picture is styles/ambient.css). Drawn in the conversation while its agent works and in the right sidebar's rows
// (sub-agents included). Its colour is `--grain-c`, the agent's team colour where it has one.
import { h } from './dom.ts';

/** A row's work mark: the twinkle, labelled for assistive tech. */
export function twinkleMark(title: string): HTMLElement {
  return h('span', { class: 'grains', title, attrs: { role: 'img', 'aria-label': title } });
}
