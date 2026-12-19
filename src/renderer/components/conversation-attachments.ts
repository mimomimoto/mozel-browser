// What goes beside a message in a conversation's field: pictures, pastes, clips, quotes, files, elements marked on a
// page with their design panel, and the dev server's check. Picked, pasted or dropped, and drawn as chips.

import { pasteStandsApart, looksLikeText, ATTACHED_FILE_MAX } from '../../shared/agent.ts';
import { DESIGN_PROPS, type DesignProp } from '../../shared/page-element.ts';
import { SCREEN_REFUSED, WAIT_SIGN_MS, WINDOWS_WAITING } from '../../shared/windows.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { decodeInBrowser, fitPicture } from '../lib/fit-picture.ts';
import { keyboardDriven } from '../lib/input.ts';
import { prefersReducedMotion } from '../lib/motion.ts';
import { pastePeek, type PastePeek } from './paste-peek.ts';
import type { Instance } from './conversation-instance.ts';
import { IMAGE_TYPES, IMAGES_MAX, PASTES_MAX, CLIP_ICON, QUOTES_MAX } from './conversation-kit.ts';
import { menu } from './conversation-menus.ts';
import type { ConversationHost } from './conversation.ts';

/** The properties of a mark's design panel shown before More. */
const DESIGN_FIRST: readonly DesignProp[] = ['color', 'background-color', 'font-size', 'font-weight', 'padding', 'margin', 'border-radius'];

/** Whether a mark's text says that a property (or its text, 'Words') was changed on the page. */
function designChanged(words: string, what: string): boolean {
  const name = what === 'Words' ? 'its words' : what;
  // Only the lines after the changes' heading: the page's markup above them may contain anything.
  const at = words.lastIndexOf('\nChanged on the page by the user, to be made so in the source');
  return at !== -1 && words.slice(at).split('\n').some((line) => line.startsWith(`- ${name}: `));
}

/** Takes in what goes with the next message and draws it beside the field. */
export class ConversationAttachments {
  private readonly host: ConversationHost;

  constructor(host: ConversationHost) {
    this.host = host;
  }

  /** Files to go with the answer to the agent's question, picked in the system dialog and copied by main. */
  async pickAnswerFiles(inst: Instance): Promise<void> {
    try {
      const picked = await api.invoke('agent:answer-pick', { threadId: inst.threadId });
      if (picked.length === 0) return;
      inst.answerFiles = [...inst.answerFiles, ...picked].slice(0, 10);
      this.drawPics(inst);
      inst.input.focus({ preventScroll: true });
    } catch (error) {
      this.host.deps.report(error);
    }
  }

  /** Lists other apps' windows front to back; the chosen one is captured as a picture beside the field. */
  async pickWindow(inst: Instance, anchor: HTMLElement): Promise<void> {
    try {
      const asked = api.invoke('agent:windows');
      // macOS asks for permission the first time, so the list may wait: a row says so.
      let sign: HTMLElement | null = null;
      const timer = window.setTimeout(() => {
        const [first, second] = WINDOWS_WAITING.split(': ');
        menu(inst, anchor, [{ label: `${first ?? ''}…`, says: second ?? '', inert: true, run: () => undefined }]);
        sign = inst.menu?.el ?? null;
      }, WAIT_SIGN_MS);
      const found = await asked.finally(() => window.clearTimeout(timer));
      if (sign !== null && !(sign as HTMLElement).isConnected) return;
      if (sign !== null && inst.menu?.el === sign) inst.menu.close();
      // macOS does not let Mozel see other windows: the card's press opens the pane to allow it.
      if (!found.ok) return found.message === SCREEN_REFUSED ? void api.invoke('system:refused', { kind: 'screen' }).catch(() => this.host.deps.report(new Error(found.message))) : this.host.deps.report(new Error(found.message));
      if (found.list.length === 0) return this.host.deps.report(new Error('No window of another app to take'));
      menu(
        inst,
        anchor,
        found.list.map((window) => ({ label: window.app || window.name, ...(window.app ? { says: window.name } : {}), ...(window.icon ? { pic: window.icon } : {}), run: () =>
            void api
              .invoke('agent:window-shot', { threadId: inst.threadId, id: window.id })
              // macOS has not allowed Mozel to read the window's title: a note says where to allow it.
              .then(({ note }) => {
                if (note) this.host.deps.report(new Error(note));
              })
              .catch((error: unknown) => this.host.deps.report(error)) })),
      );
    } catch (error) {
      this.host.deps.report(error);
    }
  }

  pickImages(inst: Instance): void {
    const picker = h('input', { type: 'file', attrs: { accept: IMAGE_TYPES.join(','), multiple: '' } });
    picker.addEventListener('change', () => void this.attach(inst, [...(picker.files ?? [])]));
    picker.click();
  }

  pasted(inst: Instance, event: ClipboardEvent): void {
    const files = [...(event.clipboardData?.files ?? [])].filter((file) => (IMAGE_TYPES as readonly string[]).includes(file.type));
    if (files.length > 0) {
      event.preventDefault();
      void this.attach(inst, files);
      return;
    }
    // A long paste stands beside the field as one unit and goes with the message.
    const text = (event.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n');
    if (!pasteStandsApart(text) || inst.pastes.length >= PASTES_MAX) return;
    event.preventDefault();
    inst.pastes.push(text);
    this.drawPics(inst);
    if (inst.loaded) this.host.field.drawBar(inst, inst.loaded);
  }

  /** A drop with no file: attaches the pictures main finds on the drag pasteboard, else reports it. */
  async dropPromised(inst: Instance): Promise<void> {
    const pictures = await api.invoke('agent:drag-picture').catch(() => []);
    if (pictures.length === 0) {
      this.host.deps.report('That drop carried no picture Mozel can read: copy the picture and paste it, or drop the saved file');
      return;
    }
    const files = pictures.map((one) => {
      const bytes = Uint8Array.from(atob(one.data), (ch) => ch.charCodeAt(0));
      return new File([bytes], one.name, { type: one.mediaType });
    });
    await this.attach(inst, files);
  }

  async dropFiles(inst: Instance, files: File[]): Promise<void> {
    const cwd = inst.loaded?.thread.cwd ?? '';
    const named: string[] = [];
    for (const file of files) {
      const where = api.pathForFile(file);
      if (where !== '' && cwd !== '' && where.startsWith(`${cwd}/`)) {
        named.push(`@${where.slice(cwd.length + 1)}`);
        continue;
      }
      const text = file.size <= ATTACHED_FILE_MAX ? await file.text().catch(() => null) : null;
      if (text !== null && looksLikeText(text) && inst.files.length < 10) {
        inst.files.push({ name: file.name || 'a file', text });
        continue;
      }
      if (where !== '') named.push(where);
      else this.host.deps.report(`${file.name || 'That file'} is not text of at most 200 KB: it is not attached`);
    }
    if (named.length > 0) this.host.insert(inst.itemId, `${named.map((one) => (/\s/.test(one) ? `"${one}"` : one)).join(' ')} `);
    this.drawPics(inst);
    if (inst.loaded) this.host.field.drawBar(inst, inst.loaded);
  }

  async attach(inst: Instance, files: File[]): Promise<void> {
    // An agent that accepts no pictures says so, so a dropped or pasted picture never vanishes silently.
    if (inst.loaded?.view.capabilities.images !== true) {
      if (inst.loaded && files.length > 0) this.host.deps.report(inst.loaded.view.capabilities.noImages ?? 'This conversation takes no pictures: its host does not pass them on to the agent');
      return;
    }
    for (const file of files) {
      const mediaType = IMAGE_TYPES.find((type) => type === file.type);
      if (!mediaType) continue;
      if (inst.images.length >= IMAGES_MAX) {
        this.host.deps.report(`${IMAGES_MAX} pictures at most go with a message`);
        break;
      }
      // A picture past the providers' limits is drawn again, smaller, rather than refused.
      const fitted = await fitPicture(file, mediaType, decodeInBrowser);
      if (!fitted) {
        this.host.deps.report(`${file.name || 'That picture'} could not be made small enough to send`);
        continue;
      }
      const bytes = new Uint8Array(await fitted.blob.arrayBuffer());
      let binary = '';
      for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      const data = btoa(binary);
      // Shown from its own bytes: the page's CSP allows images only from the app or from data: URLs.
      inst.images.push({ mediaType: fitted.mediaType, data, url: `data:${fitted.mediaType};base64,${data}` });
    }
    this.drawPics(inst);
    if (inst.loaded) this.host.field.drawBar(inst, inst.loaded);
    inst.input.focus({ preventScroll: true });
  }

  /**
   * The design panel of one mark: its text and styles as the page shows them, one field each. A change applies to the
   * page at once, and the mark's text records it for the agent to apply in the source. An empty field resets it.
   */
  private designPanel(inst: Instance, n: number): HTMLElement {
    const panel = h('div', { class: 'cv-design', attrs: { role: 'group', 'aria-label': `Change mark ${n} on the page` } });
    const look = inst.designLook;
    if (!look) {
      panel.append(h('p', { class: 'cv-design-note' }, 'Reading the element…'));
      return panel;
    }
    const row = (label: string, value: string, changed: boolean, apply: (value: string) => Promise<{ value: string } | null>, wide = false): HTMLElement => {
      const field = h('input', { class: 'cv-design-value', type: 'text', value, spellcheck: false, attrs: { 'aria-label': label } });
      let shown = value;
      const go = (): void => {
        if (field.value === shown) return;
        shown = field.value;
        void apply(field.value).then(
          (answer) => {
            if (!answer) return this.host.deps.report('The page did not take it: the element may be gone');
            field.value = answer.value;
            shown = answer.value;
            if (inst.designLook && label === 'Words') inst.designLook.text = answer.value;
            else if (inst.designLook && (DESIGN_PROPS as readonly string[]).includes(label)) inst.designLook.props[label as DesignProp] = answer.value;
          },
          (error: unknown) => this.host.deps.report(error),
        );
      };
      field.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          go();
        }
      });
      field.addEventListener('change', go);
      return h('label', { class: `cv-design-row${wide ? ' wide' : ''}${changed ? ' changed' : ''}`, dataset: { what: label } }, h('span', { class: 'cv-design-label' }, label), field);
    };
    const changes = inst.marks.find((mark) => mark.n === n)?.words ?? '';
    const changedProp = (prop: string): boolean => designChanged(changes, prop);
    const design = (body: { prop: DesignProp; value: string } | { text: string | null }): Promise<{ value: string } | null> => api.invoke('marks:design', { threadId: inst.threadId, n, ...body });
    if (look.text !== null) panel.append(row('Words', look.text, designChanged(changes, 'Words'), (value) => design({ text: value === '' ? null : value }), true));
    // Common properties first; the rest a press away, and shown once one of them has changed.
    const rest = DESIGN_PROPS.filter((prop) => !DESIGN_FIRST.includes(prop));
    const all = inst.designMore || rest.some((prop) => changedProp(prop));
    for (const prop of all ? DESIGN_PROPS : DESIGN_FIRST) panel.append(row(prop, look.props[prop], changedProp(prop), (value) => design({ prop, value })));
    if (!all)
      panel.append(
        h(
          'button',
          {
            class: 'btn sm ghost cv-design-more',
            type: 'button',
            title: rest.join(', '),
            on: {
              click: () => {
                inst.designMore = true;
                this.fillDesign(inst);
                inst.designEl.querySelector<HTMLInputElement>(`input[aria-label="${rest[0]}"]`)?.focus({ preventScroll: true });
              },
            },
          },
          'More: line height, spacing, size, opacity',
        ),
      );
    panel.append(
      h(
        'p',
        { class: 'cv-design-note' },
        'Changed on the page only, at once; your next message asks the agent to make it so in the source. An empty field sets it back.',
      ),
    );
    return panel;
  }

  /** Opens or closes a mark's design panel, reading its values from the page each time it opens. */
  private toggleDesign(inst: Instance, n: number): void {
    if (inst.designing === n) {
      inst.designing = null;
      inst.designLook = null;
      this.drawPics(inst);
      this.fillDesign(inst);
      return;
    }
    inst.designing = n;
    inst.designLook = null;
    inst.designMore = false;
    this.drawPics(inst);
    this.fillDesign(inst);
    void api.invoke('marks:look', { threadId: inst.threadId, n }).then(
      (look) => {
        if (inst.designing !== n) return;
        if (!look) {
          inst.designing = null;
          this.host.deps.report('Its page is not marked any more: mark the element again');
        }
        inst.designLook = look;
        this.drawPics(inst);
        this.fillDesign(inst);
        inst.designEl.querySelector<HTMLInputElement>('.cv-design-value')?.focus({ preventScroll: true });
      },
      (error: unknown) => this.host.deps.report(error),
    );
  }

  fillDesign(inst: Instance): void {
    clear(inst.designEl);
    const n = inst.designing;
    inst.designEl.hidden = n === null;
    if (n !== null) inst.designEl.append(this.designPanel(inst, n));
  }

  /** Marks the changed rows in place, from the mark's text, so the fields keep their state. */
  markDesign(inst: Instance): void {
    const words = inst.marks.find((mark) => mark.n === inst.designing)?.words ?? '';
    for (const row of inst.designEl.querySelectorAll<HTMLElement>('.cv-design-row')) row.classList.toggle('changed', designChanged(words, row.dataset['what'] ?? ''));
  }

  /** What the dev server check after the last turn found on its page, unless empty or dismissed. */
  checkOf(inst: Instance): { url: string; problems: string[] } | null {
    const preview = this.host.deps.store.state.previews[inst.threadId];
    const problems = preview?.check?.problems ?? [];
    if (!preview?.url || problems.length === 0 || JSON.stringify(problems) === inst.checkSeen) return null;
    return { url: preview.url, problems };
  }

  drawPics(inst: Instance): void {
    clear(inst.picsEl);
    const check = this.checkOf(inst);
    inst.checkShown = JSON.stringify(check);
    inst.picsEl.hidden = check === null && inst.images.length === 0 && inst.quotes.length === 0 && inst.pastes.length === 0 && inst.clips.length === 0 && inst.files.length === 0 && inst.marks.length === 0 && inst.answerFiles.length === 0;
    // The dev server check's problems as the first chip. Its label adds them to the next message as a quote; nothing goes
    // to the agent without that press.
    if (check) {
      const count = check.problems.length;
      const put = (): void => {
        inst.checkSeen = JSON.stringify(check.problems);
        this.drawPics(inst);
      };
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-paste cv-check-chip', title: `${check.url} after the last turn:\n${check.problems.join('\n')}` },
          icon('alert', 12),
          h(
            'button',
            {
              class: 'cv-check-words',
              type: 'button',
              title: 'Goes with your next message, as a quote',
              on: {
                click: () => {
                  if (inst.quotes.length >= QUOTES_MAX) return this.host.deps.report(`At most ${QUOTES_MAX} quotes go with a message`);
                  inst.quotes.push({ text: `After your last turn, ${check.url} showed ${count === 1 ? 'this problem' : 'these problems'}:\n${check.problems.map((problem) => `- ${problem}`).join('\n')}`, turn: null });
                  put();
                  if (inst.loaded) this.host.field.drawBar(inst, inst.loaded);
                  inst.input.focus({ preventScroll: true });
                },
              },
            },
            `The page: ${count} ${count === 1 ? 'problem' : 'problems'}`,
          ),
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Put it away', attrs: { 'aria-label': 'Put the page’s problems away' }, on: { click: put } }, icon('x', 11)),
        ),
      );
    }
    // Content a page, board, terminal or window handed this conversation: one chip each. The label opens it in a box at
    // the end of the row (one box at a time, pastes included); the press leaves focus in the field.
    const peeks: PastePeek[] = [];
    const clipPeeks: PastePeek[] = [];
    if (inst.clipOpen !== null && inst.clipOpen >= inst.clips.length) inst.clipOpen = null;
    inst.clips.forEach((clip, index) => {
      const drop = (): void => {
        inst.clips.splice(index, 1);
        if (inst.clipOpen === index) inst.clipOpen = null;
        else if (inst.clipOpen !== null && inst.clipOpen > index) inst.clipOpen -= 1;
        this.drawPics(inst);
        this.host.keepDraft(inst);
        if (inst.loaded) this.host.field.drawBar(inst, inst.loaded);
      };
      const peek = pastePeek(clip.text, {
        open: inst.clipOpen === index,
        scroll: inst.clipScroll,
        label: clip.label,
        region: `What it holds: ${clip.label}`,
        wordsClass: 'cv-paste-words',
        keepKeyboard: true,
        toggled: (open) => {
          if (open && inst.clipOpen !== null && inst.clipOpen !== index) clipPeeks[inst.clipOpen]?.set(false);
          if (open && inst.pasteOpen !== null) {
            peeks[inst.pasteOpen]?.set(false);
            inst.pasteOpen = null;
          }
          inst.clipOpen = open ? index : null;
          inst.clipScroll = 0;
        },
        scrolled: (top) => void (inst.clipScroll = top),
      });
      clipPeeks.push(peek);
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-paste cv-clip', dataset: { clip: clip.kind } },
          icon(CLIP_ICON[clip.kind], 12),
          peek.words,
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Take it out', attrs: { 'aria-label': `Take it out: ${clip.label}` }, on: { click: drop } }, icon('x', 11)),
        ),
      );
    });
    // Quoted text: the label scrolls back to the source.
    inst.quotes.forEach((quote, index) => {
      const back = (): void => {
        const turn = quote.turn ? inst.scrollEl.querySelector<HTMLElement>(`.cv-turn[data-turn="${CSS.escape(quote.turn)}"]`) : null;
        turn?.scrollIntoView({ block: 'center', behavior: keyboardDriven() || prefersReducedMotion() ? 'auto' : 'smooth' });
      };
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-paste cv-quote-chip', title: quote.text.slice(0, 600) },
          icon('quote', 12),
          h('button', { class: 'cv-quote-words', type: 'button', title: 'Go to quoted response', on: { click: back } }, quote.text.replace(/\s+/g, ' ').trim().slice(0, 60)),
          h(
            'button',
            {
              class: 'iconbtn sm',
              type: 'button',
              title: 'Take it out',
              attrs: { 'aria-label': 'Take the quote out' },
              on: {
                click: () => {
                  inst.quotes.splice(index, 1);
                  this.drawPics(inst);
                  if (inst.loaded) this.host.field.drawBar(inst, inst.loaded);
                },
              },
            },
            icon('x', 11),
          ),
        ),
      );
    });
    inst.files.forEach((file, index) => {
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-paste cv-file', title: file.text.slice(0, 600) },
          icon('file', 12),
          h('span', { class: 'cv-paste-words' }, file.name),
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Take it out', attrs: { 'aria-label': `Take ${file.name} out` }, on: { click: () => (inst.files.splice(index, 1), this.drawPics(inst), inst.loaded && this.host.field.drawBar(inst, inst.loaded)) } }, icon('x', 11)),
        ),
      );
    });
    for (const file of inst.answerFiles) {
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-attached', title: `${file.name}: it goes with your answer` },
          icon('file', 12),
          h('span', { class: 'cv-attached-name' }, file.name),
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Take it out', attrs: { 'aria-label': `Take ${file.name} out` }, on: { click: () => ((inst.answerFiles = inst.answerFiles.filter((other) => other !== file)), this.drawPics(inst)) } }, icon('x', 11)),
        ),
      );
    }
    // Page marks, numbered as on the page; hovering a chip emphasizes its mark there.
    for (const mark of inst.marks) {
      const deepen = (n: number | null): void => void api.invoke('marks:deepen', { threadId: inst.threadId, n }).catch(() => undefined);
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-spot', title: mark.words.slice(0, 600), on: { mouseenter: () => deepen(mark.n), mouseleave: () => deepen(null) } },
          h('span', { class: 'cv-spot-n' }, String(mark.n)),
          h('span', { class: 'cv-spot-words' }, mark.name),
          /^Changed on the page by the user/m.test(mark.words) ? h('span', { class: 'cv-spot-changed', title: 'Changed on the page' }) : null,
          h(
            'button',
            {
              class: 'iconbtn sm cv-spot-design',
              type: 'button',
              title: 'Change it on the page: its words, colours, type and spacing',
              attrs: { 'aria-label': `Change mark ${mark.n} on the page: ${mark.name}`, 'aria-pressed': String(inst.designing === mark.n) },
              on: { click: () => this.toggleDesign(inst, mark.n) },
            },
            icon('pencil', 11),
          ),
          h(
            'button',
            {
              class: 'iconbtn sm',
              type: 'button',
              title: 'Take this mark out',
              attrs: { 'aria-label': `Take mark ${mark.n} out: ${mark.name}` },
              on: {
                focus: () => deepen(mark.n),
                blur: () => deepen(null),
                click: () => {
                  void api.invoke('marks:drop', { threadId: inst.threadId, n: mark.n }).catch(() => undefined);
                  this.host.unmark(inst.itemId, mark.n);
                },
              },
            },
            icon('x', 11),
          ),
        ),
      );
    }
    if (inst.pasteOpen !== null && inst.pasteOpen >= inst.pastes.length) inst.pasteOpen = null;
    inst.pastes.forEach((paste, index) => {
      const drop = (): void => {
        inst.pastes.splice(index, 1);
        if (inst.pasteOpen === index) inst.pasteOpen = null;
        else if (inst.pasteOpen !== null && inst.pasteOpen > index) inst.pasteOpen -= 1;
        this.drawPics(inst);
        if (inst.loaded) this.host.field.drawBar(inst, inst.loaded);
      };
      const peek = pastePeek(paste, {
        open: inst.pasteOpen === index,
        scroll: inst.pasteScroll,
        wordsClass: 'cv-paste-words',
        keepKeyboard: true,
        toggled: (open) => {
          if (open && inst.pasteOpen !== null && inst.pasteOpen !== index) peeks[inst.pasteOpen]?.set(false);
          if (open && inst.clipOpen !== null) {
            clipPeeks[inst.clipOpen]?.set(false);
            inst.clipOpen = null;
          }
          inst.pasteOpen = open ? index : null;
          inst.pasteScroll = 0;
        },
        scrolled: (top) => void (inst.pasteScroll = top),
      });
      peeks.push(peek);
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-paste' },
          paste.startsWith('$ ') ? icon('terminal', 12) : icon('clipboard', 12),
          peek.words,
          h(
            'button',
            {
              class: 'iconbtn sm',
              type: 'button',
              title: 'Unfold it into the field',
              on: {
                click: () => {
                  drop();
                  this.host.insert(inst.itemId, paste);
                },
              },
            },
            icon('expand', 11),
          ),
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Take it out', on: { click: drop } }, icon('x', 11)),
        ),
      );
    });
    inst.images.forEach((image, index) => {
      const img = h('img', { attrs: { alt: 'A picture to send' } });
      img.src = image.url;
      inst.picsEl.append(
        h(
          'span',
          { class: 'cv-pic' },
          img,
          h(
            'button',
            {
              class: 'iconbtn sm',
              type: 'button',
              title: 'Take it out',
              on: {
                click: () => {
                  inst.images.splice(index, 1);
                  this.drawPics(inst);
                  if (inst.loaded) this.host.field.drawBar(inst, inst.loaded);
                },
              },
            },
            icon('x', 11),
          ),
        ),
      );
    });
    // The boxes stand after every chip, on a row of their own; only the open one is shown.
    for (const peek of [...clipPeeks, ...peeks]) inst.picsEl.append(peek.box);
    requestAnimationFrame(() => [...clipPeeks, ...peeks].forEach((peek) => peek.restore()));
  }
}
