// A provider's mark beside its name (shared/provider-marks.ts maps files to providers; assets/providers/NOTICE.md gives
// sources). The files are bundled as data URLs (scripts/build.mjs) and used only as CSS backgrounds or masks, which
// never run a script or load what an SVG references. A one-colour mark is a mask filled with the text's ink; a
// coloured mark is drawn as is; an unknown id gets its first letter. `aria-hidden`: the name beside it stays text.

import { h } from './dom.ts';
import '../styles/provider-mark.css';
import { PROVIDER_MARKS, providerMarkOf, providerMonogram, type ProviderMarkId } from '../../shared/provider-marks.ts';
import claudeUrl from '../../../assets/providers/claude.svg';
import openaiUrl from '../../../assets/providers/openai.svg';
import geminiUrl from '../../../assets/providers/gemini.png';
import opencodeUrl from '../../../assets/providers/opencode.svg';
import cursorUrl from '../../../assets/providers/cursor.svg';
import copilotUrl from '../../../assets/providers/copilot.svg';
import ampUrl from '../../../assets/providers/amp.svg';
import grokUrl from '../../../assets/providers/grok.svg';
import kiroUrl from '../../../assets/providers/kiro.svg';
import antigravityUrl from '../../../assets/providers/antigravity.png';

const URLS: Readonly<Record<ProviderMarkId, string>> = {
  claude: claudeUrl,
  openai: openaiUrl,
  gemini: geminiUrl,
  opencode: opencodeUrl,
  cursor: cursorUrl,
  copilot: copilotUrl,
  amp: ampUrl,
  grok: grokUrl,
  kiro: kiroUrl,
  antigravity: antigravityUrl,
};

/** A data URL as a CSS `url()`, with double quotes percent-encoded so the string cannot end early. */
const cssUrl = (url: string): string => `url("${url.replace(/"/g, '%22').replace(/\n/g, '%0A')}")`;

/**
 * The mark for a provider id or name (T3 Code's `claudeAgent`, `codex`, Orca's `gemini`, `claude`, "Claude Code"),
 * `size` CSS pixels square; its letter when no mark is known (`fallback` is tried when the id says less than the name).
 */
export function providerMark(idOrName: string | null | undefined, size = 14, fallback?: string): HTMLElement {
  const id = providerMarkOf(idOrName) ?? (fallback ? providerMarkOf(fallback) : null);
  const box = { width: `${size}px`, height: `${size}px` };
  if (id === null) {
    // The letter is drawn, not text, so the row's text (read, copied, measured) stays the name alone.
    return h('span', { class: 'pvm pvm-letter', style: { ...box, fontSize: `${Math.max(8, Math.round(size * 0.62))}px` }, attrs: { 'aria-hidden': 'true' }, dataset: { mark: 'letter', letter: providerMonogram(fallback || idOrName) } });
  }
  const el = h('span', { class: `pvm pvm-${PROVIDER_MARKS[id].draw}`, style: box, attrs: { 'aria-hidden': 'true' }, dataset: { mark: id } });
  const url = cssUrl(URLS[id]);
  if (PROVIDER_MARKS[id].draw === 'ink') {
    el.style.maskImage = url;
    el.style.setProperty('-webkit-mask-image', url);
  } else el.style.backgroundImage = url;
  return el;
}

/** Which mark an id or name gets (`letter:…` when none), for a redraw signature. */
export function providerMarkKey(idOrName: string | null | undefined): string {
  return providerMarkOf(idOrName) ?? `letter:${providerMonogram(idOrName)}`;
}
