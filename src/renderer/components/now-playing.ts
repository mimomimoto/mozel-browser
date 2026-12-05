// What plays: a strip at the foot of the left sidebar, right above Settings, while a tab plays sound (and after it was
// paused, until the tab closes or goes to another document). The site's icon, what plays and where; pressing them
// brings the tab to the front. Under them: back 10 s, play or pause, forward 10 s, and the volume as eight dots; a dot
// equalizer stands where the site's icon stood, moving while it plays and still while it is paused. Previous and next
// track cannot be reached from outside a page (shared/now-playing.ts), so the outer buttons move in time and say so in
// their names.
//
// Parts are made once and changed in place: a redraw under a pressed button takes the click away, and one under a
// dragged slider throws the drag off.
import { SEEK_STEP, type MediaCommand, type NowPlaying } from '../../shared/now-playing.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';

export interface NowPlayingActions {
  report: (err: unknown) => void;
}

/** How many dots the volume has: 0 is silence, all of them the page's full volume. */
const DOTS = 8;

export class NowPlayingStrip {
  readonly el: HTMLElement;
  private readonly eqEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly subEl: HTMLElement;
  private readonly headBtn: HTMLButtonElement;
  private readonly backBtn: HTMLButtonElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly forwardBtn: HTMLButtonElement;
  private readonly dotsEl: HTMLElement;
  /** The volume in dots as shown (0 to DOTS). */
  private dots = DOTS;
  private now: NowPlaying | null = null;
  /** The dots are being pressed or dragged: what main says meanwhile does not move them back. */
  private sliding = false;
  private readonly actions: NowPlayingActions;

  constructor(actions: NowPlayingActions) {
    this.actions = actions;
    this.eqEl = h('span', { class: 'nowp-eq', attrs: { 'aria-hidden': 'true' } }, h('i'), h('i'), h('i'), h('i'));
    this.titleEl = h('span', { class: 'nowp-title' });
    this.subEl = h('span', { class: 'nowp-sub' });
    this.headBtn = h(
      'button',
      { class: 'nowp-head', title: 'Show the tab', on: { click: () => this.front() } },
      this.eqEl,
      h('span', { class: 'nowp-words' }, this.titleEl, this.subEl),
    );
    this.backBtn = h('button', { class: 'iconbtn sm nowp-back', title: `Back ${SEEK_STEP} seconds`, on: { click: () => this.send({ kind: 'seek', by: -SEEK_STEP }) } }, icon('rewind', 14));
    this.playBtn = h('button', { class: 'iconbtn sm nowp-play', title: 'Pause', on: { click: () => this.send({ kind: this.now?.paused ? 'play' : 'pause' }) } }, icon('pause', 14));
    this.forwardBtn = h('button', { class: 'iconbtn sm nowp-forward', title: `Forward ${SEEK_STEP} seconds`, on: { click: () => this.send({ kind: 'seek', by: SEEK_STEP }) } }, icon('fastForward', 14));
    this.dotsEl = h('span', { class: 'nowp-dots', tabIndex: 0, attrs: { role: 'slider', 'aria-label': 'Volume', 'aria-valuemin': '0', 'aria-valuemax': '100' } }, ...Array.from({ length: DOTS }, () => h('i')));
    // A press or a drag along the dots sets the volume where the pointer is (left of the first dot: silence); the arrows
    // step it one dot.
    this.dotsEl.addEventListener('pointerdown', (event) => {
      if (this.dotsEl.getAttribute('aria-disabled') === 'true') return;
      this.sliding = true;
      this.dotsEl.setPointerCapture(event.pointerId);
      this.dotsAt(event.clientX);
    });
    this.dotsEl.addEventListener('pointermove', (event) => {
      if (this.sliding) this.dotsAt(event.clientX);
    });
    const done = (): void => {
      if (!this.sliding) return;
      this.sliding = false;
      this.sendVolume();
    };
    this.dotsEl.addEventListener('pointerup', done);
    this.dotsEl.addEventListener('pointercancel', done);
    this.dotsEl.addEventListener('keydown', (event) => {
      const by = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 0;
      const to = event.key === 'Home' ? 0 : event.key === 'End' ? DOTS : by !== 0 ? Math.max(0, Math.min(DOTS, this.dots + by)) : null;
      if (to === null || this.dotsEl.getAttribute('aria-disabled') === 'true') return;
      event.preventDefault();
      this.setDots(to);
      this.sendVolume();
    });
    this.el = h(
      'div',
      { class: 'nowp', hidden: true, attrs: { role: 'group', 'aria-label': 'Now playing' } },
      this.headBtn,
      h('div', { class: 'nowp-controls' }, this.backBtn, this.playBtn, this.forwardBtn, h('span', { class: 'nowp-gap' }), this.dotsEl),
    );
    api.on('media:update', (now) => this.show(now));
    void api.invoke('media:now').then((now) => this.show(now), () => undefined);
  }

  show(now: NowPlaying | null): void {
    this.now = now;
    this.el.hidden = now === null;
    if (!now) return;
    this.el.dataset['item'] = now.itemId;
    this.el.classList.toggle('paused', now.paused);
    this.titleEl.textContent = now.title;
    this.subEl.textContent = now.subtitle;
    this.headBtn.title = `Show the tab: ${now.title}`;
    this.headBtn.setAttribute('aria-label', `${now.title}, ${now.subtitle}. Show the tab`);
    this.name(this.playBtn, now.paused ? 'Play' : 'Pause');
    this.swap(this.playBtn, now.paused ? 'play' : 'pause');
    this.playBtn.disabled = !now.controllable;
    this.backBtn.disabled = this.forwardBtn.disabled = !now.seekable;
    this.dotsEl.setAttribute('aria-disabled', String(!now.controllable));
    if (!this.sliding) this.setDots(Math.round(now.volume * DOTS));
  }

  /** The dots lit and the spoken value follow the level. */
  private setDots(level: number): void {
    this.dots = level;
    this.dotsEl.querySelectorAll('i').forEach((dot, at) => dot.classList.toggle('on', at < level));
    const percent = Math.round((level / DOTS) * 100);
    this.dotsEl.setAttribute('aria-valuenow', String(percent));
    this.dotsEl.setAttribute('aria-valuetext', `${percent} percent`);
  }

  /** The level under the pointer: each dot is lit by a press on it or to its right; left of the first, none. */
  private dotsAt(x: number): void {
    const box = this.dotsEl.getBoundingClientRect();
    this.setDots(Math.max(0, Math.min(DOTS, Math.ceil(((x - box.left) / box.width) * DOTS))));
  }

  private name(button: HTMLButtonElement, words: string): void {
    if (button.title === words) return;
    button.title = words;
    button.setAttribute('aria-label', words);
  }

  private swap(button: HTMLButtonElement, name: 'play' | 'pause'): void {
    if (button.querySelector('svg')?.dataset['icon'] === name) return;
    button.replaceChildren(icon(name, 14));
  }

  private front(): void {
    if (this.now) void api.invoke('item:activate', { itemId: this.now.itemId }).catch(this.actions.report);
  }

  private send(command: MediaCommand): void {
    if (this.now) void api.invoke('media:control', { itemId: this.now.itemId, command }).catch(this.actions.report);
  }

  private sendVolume(): void {
    this.send({ kind: 'volume', value: this.dots / DOTS });
  }
}
