// Completion in a conversation's field: commands after `/`, files and models after `@`, pull requests after `#` and
// skills after `$`, offered in a list and put in at the caret.

import { modelMention, modelMentions, type AgentModel } from '../../shared/agent.ts';
import { isT3Thread } from '../../shared/t3-wire.ts';
import type { FileMatch } from '../../shared/ipc.ts';
import { pullRequestRef } from '../../shared/tasks.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { hostOfConversation } from '../../shared/agent-hosts.ts';
import type { CompletionItem, Instance } from './conversation-instance.ts';
import { OWN_COMMANDS } from './conversation-kit.ts';
import type { ConversationHost } from './conversation.ts';

/** The most of another conversation's answer quoted into a message. */
const QUOTE_MAX = 20_000;

/**
 * Commands offered after a slash where the program lists its own commands and skills (T3 Code): the two T3 Code's
 * composer runs itself. Mozel's own are not offered: the link refuses them.
 */
const CATALOG_COMMANDS = [
  { name: 'model', says: 'Switch response model for this thread', hint: '' },
  { name: 'clear', says: 'Start a fresh session; earlier messages stay visible', hint: '' },
];

/** Offers what the word at the caret may become, and puts the choice in. */
export class ConversationCompletion {
  private readonly host: ConversationHost;
  /** The models of every agent, as main last reported them; asked again when `@` is typed. */
  private otherModels: Array<{ presetId: string; name: string; models: AgentModel[] }> = [];

  constructor(host: ConversationHost) {
    this.host = host;
  }

  /** The button beside the field: inserts the trigger character at the caret and opens the list. */
  startCompletion(inst: Instance, sign: '/' | '@'): void {
    const input = inst.input;
    if (sign === '/' && input.value.trim() !== '') {
      // A command must stand at the start of a message.
      input.focus({ preventScroll: true });
      input.setSelectionRange(0, 0);
    }
    const at = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, at);
    const lead = sign === '@' && before !== '' && !/\s$/.test(before) ? ' ' : '';
    input.setRangeText(`${lead}${sign}`, at, input.selectionEnd ?? at, 'end');
    input.focus({ preventScroll: true });
    this.host.field.typed(inst);
  }

  /** Reads the word before the caret: `/…` at the start of the message is a command, `@…` after a space a file. */
  complete(inst: Instance): void {
    const input = inst.input;
    const at = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, at);
    const command = /^\/([\w:-]*)$/.exec(before);
    const file = /(?:^|\s)@([^\s@]*)$/.exec(before);
    // `#`: a pull request, by number or a word of its title.
    const pull = /(?:^|[\s(])#([\w-]{0,40})$/.exec(before);
    // `$name` is a skill (T3 Code's `$deploy`); the pattern excludes money such as `$5` or `$10k`.
    const skills = inst.loaded?.view.catalog.skills ?? [];
    const skill = skills.length > 0 ? /(?:^|\s)\$([A-Za-z_][\w:-]*|)$/.exec(before) : null;
    // T3 Code: the two commands its composer carries out, then the program's commands (`/compact` only as the whole
    // message), then each skill as `/skill:<name>`. Other agents: Mozel's commands first, then the agent's own, minus
    // any that share a name with Mozel's.
    const held = isT3Thread(inst.threadId);
    // Orca: its own `/clear` and `/compact` from its catalog, and branch where Orca can branch the agent. `/goal` and
    // `/every` are left out because Orca would not carry them out.
    const orca = hostOfConversation(inst.threadId)?.hostId === 'orca';
    const ours = held ? CATALOG_COMMANDS : orca ? OWN_COMMANDS.filter((one) => one.name === 'branch' && inst.loaded?.view.capabilities.fork === true) : [...OWN_COMMANDS];
    const whole = input.value.slice(at).trim() === '' && inst.images.length === 0 && inst.files.length === 0 && inst.pastes.length === 0 && inst.clips.length === 0;
    const commands: Array<{ name: string; says: string; hint: string; skill?: string }> = [...ours, ...(inst.loaded?.view.catalog.commands ?? []).filter((entry) => !ours.some((own) => own.name === entry.name) && (entry.name !== 'compact' || whole)), ...(held ? skills.map((entry) => ({ name: `skill:${entry.name}`, says: `${entry.says}${entry.scope ? ` · ${entry.scope}` : ''}`, hint: '', skill: entry.name })) : [])];
    if (command && commands.length > 0) {
      const typed = (command[1] ?? '').toLowerCase();
      const items: CompletionItem[] = commands
        .filter((entry) => entry.name.toLowerCase().includes(typed))
        .sort((a, b) => Number(b.name.toLowerCase().startsWith(typed)) - Number(a.name.toLowerCase().startsWith(typed)))
        .slice(0, 8)
        .map((entry) => (entry.skill !== undefined ? { value: `$${entry.skill} `, label: `/${entry.name}`, says: entry.says, sign: 'sparkle' as const } : { value: `/${entry.name} `, label: `/${entry.name}`, says: entry.says }));
      inst.completion = items.length > 0 ? { kind: 'command', from: 0, items, index: 0 } : null;
      this.drawCompletion(inst);
      return;
    }
    if (skill) {
      const typed = (skill[1] ?? '').toLowerCase();
      const from = at - typed.length - 1;
      const items: CompletionItem[] = skills
        .filter((entry) => entry.name.toLowerCase().includes(typed) || entry.says.toLowerCase().includes(typed))
        .sort((a, b) => Number(b.name.toLowerCase().startsWith(typed)) - Number(a.name.toLowerCase().startsWith(typed)))
        .slice(0, 8)
        .map((entry) => ({ value: `$${entry.name} `, label: entry.name, says: `${entry.says}${entry.scope ? ` · ${entry.scope} skill` : ''}` }));
      inst.completion = items.length > 0 ? { kind: 'skill', from, items, index: 0 } : null;
      this.drawCompletion(inst);
      return;
    }
    if (pull) {
      const typed = (pull[1] ?? '').toLowerCase();
      const from = at - typed.length - 1;
      const asked = (inst.completionAsked += 1);
      void api
        .invoke('agent:pulls', { threadId: inst.threadId })
        .then(({ list }) => {
          if (asked !== inst.completionAsked) return;
          const items: CompletionItem[] = list
            .filter((line) => typed === '' || (/^\d+$/.test(typed) ? String(line.number).startsWith(typed) : line.title.toLowerCase().includes(typed)))
            .slice(0, 8)
            .map((line) => ({
              value: `#${line.number} `,
              label: `#${line.number} ${line.title}`,
              says: `${line.state === 'open' ? (line.draft ? 'draft' : 'open') : line.state}${line.head !== '' ? ` · ${line.head}` : ''}`,
              pull: { number: line.number, ref: pullRequestRef(line) },
            }));
          inst.completion = items.length > 0 ? { kind: 'pull', from, items, index: 0 } : null;
          this.drawCompletion(inst);
        })
        .catch(() => undefined);
      return;
    }
    if (file) {
      const typed = file[1] ?? '';
      const from = at - typed.length - 1;
      const asked = (inst.completionAsked += 1);
      void api
        .invoke('agent:find-files', { threadId: inst.threadId, query: typed })
        .then((found: FileMatch[]) => {
          if (asked !== inst.completionAsked) return;
          const files: CompletionItem[] = found.slice(0, 8).map((match) => ({ value: `@${match.path} `, label: match.name, says: match.path }));
          // Other conversations by name: choosing one quotes what it said last.
          const wanted = typed.toLowerCase();
          const others: CompletionItem[] = this.host.deps.store.state.threads
            .filter((other) => other.id !== inst.threadId && other.lastSaid !== '' && (wanted === '' || other.title.toLowerCase().includes(wanted)))
            .slice(0, 3)
            .map((other) => ({ value: '', label: other.title, says: 'A conversation: what it said last, as a quote', make: () => this.quoteOf(other.id, other.title, inst.input.value.slice(0, from)) }));
          // A model, by part of its name (two letters at least).
          const preset = inst.loaded?.view.thread.presetId ?? '';
          // Requested each time; the list is rebuilt if the answer changed and nothing newer was requested.
          const asking = inst.completionAsked;
          void api.invoke('agent:models').then(
            (list) => {
              const changed = JSON.stringify(list) !== JSON.stringify(this.otherModels);
              this.otherModels = list;
              if (changed && asking === inst.completionAsked) this.complete(inst);
            },
            () => undefined,
          );
          // Then other agents' models (`@opus:opencode`), for delegating; the conversation's own model stays.
          const [modelPart, agentPart] = typed.split(/[:/]/);
          const theirs: CompletionItem[] = preset === '' ? [] : this.otherModels.filter((known) => known.presetId !== preset && (agentPart === undefined || known.name.toLowerCase().includes(agentPart.toLowerCase()))).flatMap((known) => modelMentions(known.models, modelPart ?? typed, 2).map((model) => ({ value: `${modelMention(known.presetId, model.id)} `, label: `${model.name} · ${known.name}`, says: `A model of ${known.name}, named for the agent: start_task may give a task to it` })));
          const models: CompletionItem[] = preset === '' ? [] : modelMentions(inst.loaded?.view.catalog.models ?? [], typed).map((model) => ({ value: `${modelMention(preset, model.id)} `, label: model.name, says: `A model, named for the agent · ${model.id}`, sign: 'sparkle' as const }));
          const items = [...models, ...theirs.slice(0, 3), ...files.slice(0, 8 - others.length - models.length - Math.min(3, theirs.length)), ...others];
          inst.completion = items.length > 0 ? { kind: 'file', from, items, index: 0 } : null;
          this.drawCompletion(inst);
        })
        .catch(() => undefined);
      return;
    }
    this.endCompletion(inst);
  }

  endCompletion(inst: Instance): void {
    inst.completionAsked += 1;
    if (!inst.completion && inst.completeEl.hidden) return;
    inst.completion = null;
    this.drawCompletion(inst);
  }

  drawCompletion(inst: Instance): void {
    const completion = inst.completion;
    clear(inst.completeEl);
    inst.completeEl.hidden = !completion;
    if (!completion) return;
    completion.items.forEach((item, index) => {
      const row = h(
        'button',
        { class: `cv-complete-row${index === completion.index ? ' on' : ''}`, type: 'button', attrs: { role: 'option', 'aria-selected': String(index === completion.index) } },
        icon(item.sign ?? (completion.kind === 'command' ? 'slash' : completion.kind === 'pull' ? 'branch' : completion.kind === 'skill' ? 'sparkle' : 'file'), 12),
        h('span', { class: 'cv-complete-label' }, item.label),
        h('span', { class: 'cv-complete-says' }, h('bdi', {}, item.says)),
      );
      row.addEventListener('mousedown', (event) => event.preventDefault());
      row.addEventListener('click', () => this.accept(inst, item));
      inst.completeEl.append(row);
    });
  }

  /** The last thing another conversation said, as a quote with its source. `before`: the text it will follow. */
  private async quoteOf(threadId: string, title: string, before: string): Promise<string> {
    const view = await api.invoke('agent:view', { threadId });
    const turn = view?.thread.turns.at(-1)?.id;
    const said = (view?.thread.entries ?? []).filter((entry) => entry.kind === 'text' && entry.turn === turn && entry.parent === null).map((entry) => (entry.kind === 'text' ? entry.text.trim() : ''));
    const words = said.join('\n\n').slice(0, QUOTE_MAX);
    if (words === '') return '';
    const quote = words
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
    // The address lets the agent read the whole conversation (read_conversation).
    return `${before !== '' && !before.endsWith('\n') ? '\n' : ''}${quote}\n\nFrom the conversation “${title}” (mozel://conversation/${threadId}).\n`;
  }

  accept(inst: Instance, item: CompletionItem): void {
    const completion = inst.completion;
    if (!completion) return;
    const input = inst.input;
    const to = input.selectionStart ?? input.value.length;
    if (item.make) {
      // Made now, and inserted where the word stood only if the field's text is unchanged.
      const was = input.value;
      this.endCompletion(inst);
      void item
        .make()
        .then((text) => {
          if (input.value !== was) return;
          input.setRangeText(text, completion.from, to, 'end');
          this.host.field.typed(inst);
        })
        .catch((error: unknown) => this.host.deps.report(error));
      return;
    }
    // T3 Code's /model: the word is removed and the model menu opens.
    if (completion.kind === 'command' && item.value === '/model ' && isT3Thread(inst.threadId)) {
      input.setRangeText('', completion.from, to, 'end');
      this.endCompletion(inst);
      this.host.field.typed(inst);
      inst.barEl.querySelector<HTMLButtonElement>('.cv-pick.model')?.click();
      return;
    }
    input.setRangeText(item.value, completion.from, to, 'end');
    if (completion.kind === 'file' && item.value.trim().startsWith('@')) inst.named.add(item.value.trim());
    if (item.pull && !inst.pulls.some((pull) => pull.number === item.pull!.number)) inst.pulls.push(item.pull);
    this.endCompletion(inst);
    this.host.field.grow(inst);
    this.host.keepDraft(inst);
    if (inst.loaded) this.host.field.drawBar(inst, inst.loaded);
  }
}
