// The harness as layers (docs/decisions/0010-the-agent-made-visible.md): a drawer beside the conversation in front, one
// column in the order its agent is given things (standing words, the instruction files, skills, hooks, leaves), each
// part a chip with its origin's colour; a press opens its file. Words at the foot become a proposal (the file, the
// lines, as a diff) that one press applies; then the conversation, which read the old words, can be restarted to read
// the new ones.

import { WHEN_WORDS, LAYER_NAMES, eventWords, sizeWords, startTokens, tokenWords, type HarnessConflict, type HarnessLayer, type HarnessMap, type HarnessPart, type HarnessProposal } from '../../shared/harness.ts';
import type { AgentItem } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import type { UiState } from '../store.ts';
import { diffView } from './conversation.ts';

export interface HarnessDeps {
  report: (error: unknown) => void;
  /** Shown in a page for one conversation the page chooses (a project's Agent setup), not in the drawer for the one in front. */
  fixed?: boolean;
}

/** How many chips of a layer show before "+N". */
const SHOWN = 4;

type Asked = { words: string; state: 'asking' } | { words: string; state: 'proposed'; proposal: HarnessProposal } | { words: string; state: 'applied'; file: string; restarted: boolean };

export class HarnessPanel {
  private readonly el: HTMLElement;
  private readonly deps: HarnessDeps;
  private threadId: string | null = null;
  private title = '';
  private map: HarnessMap | null = null;
  private loading = 0;
  private problem: string | null = null;
  private asked: Asked | null = null;
  private readonly open = new Set<string>();
  /** What the last check for contradictions found: null before one; 'checking' while it runs. */
  private conflicts: HarnessConflict[] | 'checking' | null = null;
  private scrolledTo = '';
  private readonly field: HTMLTextAreaElement;

  constructor(el: HTMLElement, deps: HarnessDeps) {
    this.el = el;
    this.deps = deps;
    this.el.classList.add(...(deps.fixed ? ['hx', 'hx-fixed'] : ['panel', 'hx']));
    this.field = h('textarea', { class: 'hx-field', placeholder: 'Say what should change…', spellcheck: true, attrs: { rows: '2', 'aria-label': 'Say what should change in the harness' } });
    this.field.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void this.propose();
      }
    });
  }

  /**
   * While the drawer is open: the harness of the conversation in front, read when another comes to the front. A file
   * opened from it comes to the front in an editor: the drawer stays with the conversation until another one comes
   * to the front, or this one is closed.
   */
  render(state: UiState): void {
    if (this.deps.fixed) return;
    const space = state.snapshot?.spaces.find((one) => one.id === state.snapshot?.activeSpaceId);
    const item = space?.activeItemId ? state.snapshot?.items[space.activeItemId] : undefined;
    const front: AgentItem | null = item?.kind === 'agent' ? item : null;
    const kept = Object.values(state.snapshot?.items ?? {}).find((one): one is AgentItem => one.kind === 'agent' && one.threadId === this.threadId) ?? null;
    const agent = front ?? kept;
    const threadId = agent?.threadId ?? null;
    if (agent) this.title = agent.title;
    if (threadId !== this.threadId) {
      this.threadId = threadId;
      this.title = agent?.title ?? '';
      this.map = null;
      this.problem = null;
      this.asked = null;
      this.conflicts = null;
      this.open.clear();
      if (threadId) void this.load();
      this.draw();
    }
  }

  /** A page's own choice of conversation (its agent and folder decide what is read); the same one again reads nothing. */
  show(threadId: string | null, title: string): void {
    this.title = title;
    if (threadId === this.threadId) return;
    this.threadId = threadId;
    this.map = null;
    this.problem = null;
    this.asked = null;
    this.conflicts = null;
    this.open.clear();
    if (threadId) void this.load();
    this.draw();
  }

  /** The drawer opened: read the files again (they may have changed while it was closed). */
  opened(state: UiState): void {
    this.threadId = null;
    this.render(state);
  }

  private async load(): Promise<void> {
    const threadId = this.threadId;
    if (!threadId) return;
    const turn = ++this.loading;
    try {
      const map = await api.invoke('harness:get', { threadId });
      // A later read, or another conversation, came meanwhile: this answer is not theirs.
      if (turn !== this.loading || threadId !== this.threadId) return;
      this.map = map;
      this.problem = null;
    } catch (error) {
      if (turn !== this.loading || threadId !== this.threadId) return;
      // In words, never the bridge's own wrapping ("Error invoking remote method …").
      this.problem = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    }
    this.draw();
  }

  private draw(): void {
    clear(this.el);
    const head = h(
      'div',
      { class: 'head' },
      h('h1', {}, 'Harness'),
      this.threadId ? h('span', { class: 'hx-of', title: this.title }, this.title) : null,
      this.threadId ? h('button', { class: 'iconbtn sm', type: 'button', title: 'Read the files again', on: { click: () => void this.load() } }, icon('reload', 12)) : null,
    );
    this.el.append(head);
    if (!this.threadId) {
      this.el.append(h('p', { class: 'hx-quiet' }, 'Bring a conversation to the front to see what its agent is given.'));
      return;
    }
    if (this.problem) {
      this.el.append(h('p', { class: 'hx-quiet', attrs: { role: 'alert' } }, this.problem));
      return;
    }
    const map = this.map;
    if (!map) {
      this.el.append(h('p', { class: 'hx-quiet', attrs: { role: 'status' } }, 'Reading…'));
      return;
    }
    const column = h('div', { class: 'hx-layers' });
    for (const layer of map.layers) column.append(this.band(layer));
    const window = this.window(map);
    if (window) this.el.append(window);
    this.el.append(column);
    if (!map.known) this.el.append(h('p', { class: 'hx-quiet' }, 'Mozel does not read this agent’s own files yet: what Mozel gives it is shown.'));
    else {
      const answer = this.answer();
      this.el.append(this.audit(), this.say(), ...answer);
      // A proposal, or what came of it, is what the user waits for: in sight, at once (it follows a press or a key),
      // when it comes; not again at every redraw (a chip pressed above it).
      const key = this.asked ? `${this.asked.state}:${this.asked.state === 'proposed' ? this.asked.proposal.id : this.asked.words}` : '';
      if (key !== this.scrolledTo) answer[0]?.scrollIntoView({ block: 'nearest' });
      this.scrolledTo = key;
    }
  }

  private band(layer: HarnessLayer): HTMLElement {
    const all = this.open.has(layer.kind);
    const shown = all || layer.parts.length <= SHOWN + 1 ? layer.parts : layer.parts.slice(0, SHOWN);
    const chips = h('div', { class: 'hx-chips' }, ...shown.map((one) => this.chip(layer, one)));
    if (shown.length < layer.parts.length) {
      chips.append(
        h(
          'button',
          {
            class: 'hx-chip more',
            type: 'button',
            title: 'Show them all',
            on: {
              click: () => {
                this.open.add(layer.kind);
                this.draw();
              },
            },
          },
          `+${layer.parts.length - shown.length}`,
        ),
      );
    }
    // An empty layer says "none" once: in its head, or (memory, whose head says when) in its body.
    if (layer.parts.length === 0 && layer.kind === 'memory') chips.append(h('span', { class: 'hx-none' }, 'none'));
    // A div, not a section: the panels' rule for sections (a column with a gap of 14) is not this band's.
    const band = h(
      'div',
      { class: `hx-band k-${layer.kind}`, attrs: { role: 'group', 'aria-label': `${LAYER_NAMES[layer.kind]}, ${layer.kind === 'memory' ? WHEN_WORDS.always : layer.sum}` } },
      h('div', { class: 'hx-k' }, h('span', {}, LAYER_NAMES[layer.kind]), h('span', {}, layer.kind === 'memory' ? WHEN_WORDS.always : layer.sum)),
    );
    if (chips.childElementCount > 0) band.append(chips);
    return band;
  }

  /**
   * The context window (Claude Code's /context, in one bar): what the harness puts in at start (estimated from its
   * files), the rest of what the program last reported in use (the conversation, its own prompt and tools), and what
   * is free. Without a report, the estimate alone.
   */
  private window(map: HarnessMap): HTMLElement | null {
    const start = startTokens(map);
    const context = map.context && map.context.window > 0 ? map.context : null;
    if (start === 0 && !context) return null;
    const parts = map.layers.flatMap((layer) => layer.parts.filter((one) => (one.tokens ?? 0) > 0).map((one) => ({ layer, one })));
    const biggest = parts.reduce<(typeof parts)[number] | null>((best, entry) => (!best || (entry.one.tokens ?? 0) > (best.one.tokens ?? 0) ? entry : best), null);
    const words = context
      ? `≈ ${tokenWords(start)} tokens at start · ${tokenWords(context.used)} of ${tokenWords(context.window)} in use`
      : `≈ ${tokenWords(start)} tokens at start`;
    const children: HTMLElement[] = [h('p', { class: 'hx-w-words' }, words)];
    if (context) {
      // Shares of the window; what is in use is never less than what the harness puts in at start.
      const used = Math.max(context.used, start);
      const share = (tokens: number): string => `${Math.min(100, (tokens / context.window) * 100).toFixed(2)}%`;
      const bar = h('div', {
        class: `hx-w-bar${used / context.window > 0.8 ? ' full' : ''}`,
        attrs: { role: 'img', 'aria-label': `About ${tokenWords(start)} tokens at start; ${Math.round((context.used / context.window) * 100)}% of the window in use` },
      });
      bar.append(h('span', { class: 'hx-w-start', style: { width: share(start) }, title: `The harness at start: about ${tokenWords(start)} tokens (estimated from its files)` }));
      bar.append(h('span', { class: 'hx-w-rest', style: { width: share(used - start) }, title: `The rest in use: the conversation, the program’s own prompt and tools (${tokenWords(Math.max(0, context.used - start))} tokens)` }));
      children.push(bar);
    }
    if (biggest && start > 0) children.push(h('p', { class: 'hx-w-most' }, `Most of it: ${biggest.one.name} · ≈ ${tokenWords(biggest.one.tokens ?? 0)}`));
    return h('div', { class: 'hx-window', title: 'Estimated from the files’ text; MCP servers’ tools are not counted. What is in use is what the program last reported.' }, ...children);
  }

  private chip(layer: HarnessLayer, part: HarnessPart): HTMLElement {
    // What it says after its name: an instruction file its size, a hook what it answers (one event) or how many.
    const events = part.events ?? [];
    const tail = layer.kind === 'instructions' && part.bytes !== null ? sizeWords(part.bytes) : layer.kind === 'hooks' && events.length > 0 ? (events.length === 1 ? eventWords(events[0]!) : String(events.length)) : '';
    const title = [part.detail, part.tokens !== undefined ? `About ${tokenWords(part.tokens)} tokens at start` : '', part.mark === 'most' ? `Most of what this layer weighs (${sizeWords(part.bytes ?? 0)})` : '', part.mark === 'cut' ? 'Past the agent’s limit: not read' : '', `Comes from: ${ORIGIN_SAYS[part.origin]}`, part.path ? 'Press to open it' : ''].filter(Boolean).join('\n');
    const body = [h('i', { class: `hx-o o-${part.origin}`, attrs: { 'aria-hidden': 'true' } }), h('span', { class: 'hx-name' }, part.name), tail ? h('span', { class: 'hx-tail' }, ` · ${tail}`) : null];
    const cls = `hx-chip${part.mark ? ` ${part.mark}` : ''}`;
    if (!part.path) return h('span', { class: cls, title }, ...body);
    const path = part.path;
    return h('button', { class: cls, type: 'button', title, on: { click: () => void this.openFile(path) } }, ...body);
  }

  private async openFile(file: string): Promise<void> {
    if (!this.threadId) return;
    try {
      await api.invoke('agent:open-file', { threadId: this.threadId, path: file });
    } catch (error) {
      this.deps.report(error);
    }
  }

  /**
   * Instructions that cannot both be followed (Claude Code's /doctor prompt-audit): asked of the agent on a press, each
   * shown as its two quotes with their files and why; "Fix…" puts a request for the fix in the field below.
   */
  private audit(): HTMLElement {
    const found = this.conflicts;
    const button = h('button', { class: 'btn sm', type: 'button', disabled: found === 'checking', title: 'Asks the agent, once and reading only, for instructions here that contradict each other' }, found === 'checking' ? 'Checking…' : 'Check for Contradictions');
    button.addEventListener('click', () => void this.check());
    const list = h('div', { class: 'hx-conflicts' });
    if (Array.isArray(found)) {
      if (found.length === 0) list.append(h('p', { class: 'hx-quiet' }, 'No contradictions found.'));
      for (const one of found) {
        const name = (file: string): string => file.split('/').slice(-2).join('/');
        const fix = h('button', { class: 'btn sm', type: 'button' }, 'Fix…');
        fix.addEventListener('click', () => {
          this.field.value = `Resolve this contradiction: ${one.why} (“${one.quoteA}” in ${name(one.fileA)}, “${one.quoteB}” in ${name(one.fileB)}).`;
          this.field.focus();
        });
        list.append(
          h(
            'div',
            { class: 'hx-conflict' },
            h('p', { class: 'hx-quote' }, h('span', { class: 'hx-in' }, name(one.fileA)), ` “${one.quoteA}”`),
            h('p', { class: 'hx-quote' }, h('span', { class: 'hx-in' }, name(one.fileB)), ` “${one.quoteB}”`),
            h('p', { class: 'hx-why' }, one.why),
            h('div', { class: 'hx-btns' }, fix),
          ),
        );
      }
    }
    return h('div', { class: 'hx-audit' }, h('div', { class: 'hx-btns start' }, button), list);
  }

  private async check(): Promise<void> {
    const threadId = this.threadId;
    if (!threadId || this.conflicts === 'checking') return;
    this.conflicts = 'checking';
    this.draw();
    try {
      const found = await api.invoke('harness:audit', { threadId });
      if (threadId !== this.threadId) return;
      this.conflicts = found;
    } catch (error) {
      if (threadId !== this.threadId) return;
      this.conflicts = null;
      this.deps.report(error);
    }
    this.draw();
  }

  private say(): HTMLElement {
    const asking = this.asked?.state === 'asking';
    this.field.disabled = asking;
    return h(
      'div',
      { class: 'hx-say' },
      this.field,
      h('div', { class: 'hx-btns' }, h('button', { class: 'btn primary sm', type: 'button', disabled: asking, on: { click: () => void this.propose() } }, asking ? 'Asking the agent…' : 'Propose a change')),
    );
  }

  private answer(): HTMLElement[] {
    const asked = this.asked;
    if (!asked || asked.state === 'asking') return [];
    if (asked.state === 'applied') {
      const name = asked.file.split('/').slice(-2).join('/');
      return [
        h(
          'div',
          { class: 'hx-proposal done', attrs: { role: 'status' } },
          h('p', {}, `Applied to ${name}.`),
          asked.restarted
            ? h('p', { class: 'hx-quiet' }, 'The agent starts again with your next message and reads it then.')
            : h(
                'div',
                { class: 'hx-restart' },
                h('span', {}, 'This conversation read the old words.'),
                h('button', { class: 'btn sm', type: 'button', on: { click: () => void this.restart() } }, 'Restart the agent'),
              ),
        ),
      ];
    }
    const { proposal } = asked;
    const name = proposal.edit.file.split('/').slice(-2).join('/');
    return [
      h(
        'div',
        { class: 'hx-proposal' },
        h('p', { class: 'hx-words' }, `“${asked.words}”`),
        diffView(proposal.diff),
        h('p', { class: 'hx-where' }, h('button', { class: 'hx-file', type: 'button', title: proposal.edit.file, on: { click: () => void this.openFile(proposal.edit.file) } }, name), proposal.edit.why ? ` · ${proposal.edit.why}` : ''),
        // What the change lets the agent do that it could not before: said before the press that allows it.
        proposal.widens.length > 0
          ? h(
              'div',
              { class: 'hx-widen', attrs: { role: 'note', 'aria-label': 'What this change allows' } },
              h('p', { class: 'hx-widen-head' }, icon('shield', 12), h('span', {}, 'This lets the agent do more:')),
              h('ul', {}, ...proposal.widens.map((one) => h('li', {}, one))),
            )
          : null,
        h(
          'div',
          { class: 'hx-btns' },
          h('button', { class: 'btn primary sm', type: 'button', on: { click: () => void this.apply(proposal) } }, proposal.widens.length > 0 ? 'Allow and Apply' : 'Apply'),
          h('button', { class: 'btn sm', type: 'button', on: { click: () => this.discard(proposal) } }, 'Discard'),
        ),
      ),
    ];
  }

  private async propose(): Promise<void> {
    const threadId = this.threadId;
    const words = this.field.value.trim();
    if (!threadId || words === '' || this.asked?.state === 'asking') return;
    this.asked = { words, state: 'asking' };
    this.draw();
    try {
      const proposal = await api.invoke('harness:propose', { threadId, words });
      if (threadId !== this.threadId) return;
      this.asked = { words, state: 'proposed', proposal };
      this.field.value = '';
    } catch (error) {
      if (threadId !== this.threadId) return;
      this.asked = null;
      this.deps.report(error);
    }
    this.draw();
    if (this.asked?.state !== 'proposed') this.field.focus();
  }

  private async apply(proposal: HarnessProposal): Promise<void> {
    const threadId = this.threadId;
    if (!threadId || this.asked?.state !== 'proposed') return;
    const words = this.asked.words;
    try {
      const { file } = await api.invoke('harness:apply', { threadId, proposalId: proposal.id });
      if (threadId !== this.threadId) return;
      this.asked = { words, state: 'applied', file, restarted: false };
      await this.load();
    } catch (error) {
      this.deps.report(error);
    }
  }

  private discard(proposal: HarnessProposal): void {
    void api.invoke('harness:drop', { proposalId: proposal.id }).catch(() => undefined);
    this.field.value = this.asked?.words ?? '';
    this.asked = null;
    this.draw();
    this.field.focus();
  }

  private async restart(): Promise<void> {
    const threadId = this.threadId;
    if (!threadId || this.asked?.state !== 'applied') return;
    try {
      await api.invoke('agent:restart', { threadId });
      if (threadId !== this.threadId || this.asked?.state !== 'applied') return;
      this.asked = { ...this.asked, restarted: true };
      this.draw();
    } catch (error) {
      this.deps.report(error);
    }
  }
}

const ORIGIN_SAYS: Record<HarnessPart['origin'], string> = { project: 'the project', workspace: 'a folder above the project', user: 'your own settings', app: 'Mozel' };
