// Little window strip: title and host of the page below, "Keep" (becomes a tab in the main
// window), copy address, close. Talks to main over the same bridge as the chrome page.

import './styles/little.css';
// First of all: the keys of an open composition are the input method's, before any field hears of them.
import './lib/composing.ts';
import { api } from './lib/api.ts';
import { h } from './lib/dom.ts';
import { withMod, markPlatform } from './lib/platform.ts';
import { followGlass } from './lib/glass-page.ts';
import { followScheme } from './lib/scheme.ts';

markPlatform();
followScheme();
followGlass();
const itemId = decodeURIComponent(window.location.hash.slice(1));
const title = h('span', { class: 'title' }, 'Loading…');
const host = h('span', { class: 'host' }, '');
const strip = document.getElementById('strip')!;
strip.append(
  title,
  host,
  h('button', { class: 'btn primary', title: 'Keep this page as a tab in Mozel', on: { click: () => void api.invoke('little:keep', { itemId }).catch(() => undefined) } }, 'Keep in Mozel'),
  h('button', { class: 'btn', title: 'Copy address', on: { click: () => void api.invoke('little:copy', { itemId }).catch(() => undefined) } }, 'Copy'),
  h('button', { class: 'btn', title: 'Close', on: { click: () => void api.invoke('little:close', { itemId }).catch(() => undefined) } }, 'Close'),
);

function refresh(): void {
  void api
    .invoke('little:info', { itemId })
    .then((info) => {
      title.textContent = info.title || info.url || 'Loading…';
      host.textContent = info.host;
      document.title = info.title ? `${info.title} — Mozel` : 'Mozel';
    })
    .catch(() => undefined);
}
refresh();
window.setInterval(refresh, 1000);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') void api.invoke('little:close', { itemId }).catch(() => undefined);
  if (event.key === 'Enter' && withMod(event)) void api.invoke('little:keep', { itemId }).catch(() => undefined);
});
