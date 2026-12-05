// A field over any app: a small window a system-wide key brings up over whatever app is in front. The words, the
// project and the agent; Return starts a task behind, as the New Task card does, and the window goes. Mozel's own
// window stays where it was. Talks to main over the chrome page's bridge.

import './styles/float.css';
// First of all: the keys of an open composition are the input method's, before any field hears of them.
import './lib/composing.ts';
import { api } from './lib/api.ts';
import { h, icon } from './lib/dom.ts';
import type { FloatPicture } from '../shared/ipc.ts';
import { windowTextBlock } from '../shared/windows.ts';
import { markPlatform } from './lib/platform.ts';
import { followGlass } from './lib/glass-page.ts';
import { followScheme } from './lib/scheme.ts';

markPlatform();
followScheme();
followGlass();

const field = h('textarea', { class: 'float-field', placeholder: 'What should be done?', spellcheck: true, attrs: { rows: '2', 'aria-label': 'What the agent should do' } });
const project = h('select', { class: 'float-pick', title: 'The project it is for', attrs: { 'aria-label': 'The project' } });
const agent = h('select', { class: 'float-pick', title: 'The agent it is given to', attrs: { 'aria-label': 'The agent' } });
const start = h('button', { class: 'float-start', type: 'button', disabled: true }, 'Start');
const said = h('p', { class: 'float-said', attrs: { role: 'status', 'aria-live': 'polite' } });
// A window the system-wide key took: its picture, its app and title, above the field; it goes with the words.
const pic = h('div', { class: 'float-pic', hidden: true });
// What is said (a task started, why the key took no window) stands on a line of its own above the choices, whole.
document.getElementById('float')!.append(pic, field, said, h('div', { class: 'float-bar' }, project, agent, start));
let picture: FloatPicture | null = null;
/** Why the key could not take a window; said until the field comes up again. */
let problem = '';

function drawPicture(): void {
  pic.hidden = picture === null;
  pic.replaceChildren();
  if (!picture) return;
  const drop = h('button', { class: 'float-pic-drop', type: 'button', title: 'Leave the picture out', attrs: { 'aria-label': 'Leave the picture out' } }, icon('x', 11));
  drop.addEventListener('click', () => {
    picture = null;
    drawPicture();
    field.focus();
  });
  pic.append(
    h('img', { class: 'float-pic-img', attrs: { src: `data:${picture.mediaType};base64,${picture.data}`, alt: `The window of ${picture.app || 'an app'}` } }),
    h(
      'span',
      { class: 'float-pic-words' },
      h('span', { class: 'float-pic-app' }, picture.app || 'A window', picture.text ? h('span', { class: 'float-pic-has', title: 'The window’s text goes with its picture' }, ` · its text, ${picture.text.length.toLocaleString('en')} characters`) : null),
      h('span', { class: 'float-pic-title', title: picture.title }, picture.title),
    ),
    drop,
  );
}

let residents: Array<{ id: string; title: string }> = [];
let last: { isolation: 'worktree' | 'local'; access: 'supervised' | 'accept-edits' | 'auto' | 'full' | null; plan: boolean; model: string | null } | null = null;

/** Each time it comes up: the open projects (the one in front first) and the agents, as the card has them. */
async function fill(): Promise<void> {
  const [context, projects] = await Promise.all([api.invoke('task:context', {}), api.invoke('project:list')]);
  last = context.last;
  const folders = [...new Set([...(context.folder ? [context.folder] : []), ...projects.map((p) => p.folder)])];
  project.replaceChildren(...folders.map((folder) => h('option', { attrs: { value: folder } }, folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder)));
  const agents = context.presets.filter((preset) => preset.kind === 'agent');
  // Residents beside the agents: words given to one are said in its conversation, not made a task.
  residents = (await api.invoke('agent:list')).filter((thread) => thread.resident && thread.settled === null);
  agent.replaceChildren(
    ...agents.map((preset) => h('option', { attrs: { value: preset.id } }, preset.name)),
    ...(residents.length > 0 ? [h('optgroup', { attrs: { label: 'Residents' } }, ...residents.map((thread) => h('option', { attrs: { value: `resident:${thread.id}` } }, thread.title)))] : []),
  );
  if (context.last && agents.some((preset) => preset.id === context.last?.presetId)) agent.value = context.last.presetId;
  said.textContent = folders.length === 0 ? 'No project is open in Mozel.' : problem;
  ready();
  field.focus();
}

function ready(): void {
  const toResident = agent.value.startsWith('resident:');
  // A resident works where it works: the project is not asked.
  project.disabled = toResident;
  start.disabled = field.value.trim() === '' || (!toResident && project.value === '') || agent.value === '';
}

/** The words, and the window's text after them where it was read. */
function withText(words: string): string {
  return picture?.text ? `${words}\n\n${windowTextBlock(picture.text, picture.app, picture.title)}` : words;
}

async function go(): Promise<void> {
  if (start.disabled) return;
  start.disabled = true;
  // To a resident: the words are said in its conversation.
  if (agent.value.startsWith('resident:')) {
    const threadId = agent.value.slice('resident:'.length);
    const name = residents.find((thread) => thread.id === threadId)?.title ?? 'the resident';
    try {
      await api.invoke('agent:send', { threadId, text: withText(field.value.trim()), ...(picture ? { images: [{ mediaType: picture.mediaType, data: picture.data }] } : {}) });
      field.value = '';
      picture = null;
      drawPicture();
      said.textContent = `Said to “${name}”: it answers in Mozel.`;
      window.setTimeout(() => void api.invoke('float:hide').catch(() => undefined), 900);
    } catch (error) {
      said.textContent = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error);
      ready();
    }
    return;
  }
  try {
    // A task is called by its words' first line.
    const title = field.value.trim().split('\n')[0]!.slice(0, 72);
    await api.invoke('task:create', {
      prompt: withText(field.value.trim()),
      presetId: agent.value,
      cwd: project.value,
      isolation: last?.isolation ?? 'worktree',
      start: { ...(last?.access ? { access: last.access } : {}), plan: last?.plan ?? false, model: last?.model ?? null, behind: true },
      ...(picture ? { images: [{ mediaType: picture.mediaType, data: picture.data }] } : {}),
    });
    field.value = '';
    picture = null;
    drawPicture();
    said.textContent = `Started “${title}”: it is in Mozel’s sidebar.`;
    window.setTimeout(() => void api.invoke('float:hide').catch(() => undefined), 900);
  } catch (error) {
    said.textContent = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error);
    ready();
  }
}

field.addEventListener('input', ready);
project.addEventListener('change', ready);
agent.addEventListener('change', ready);
start.addEventListener('click', () => void go());
field.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void go();
  }
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') void api.invoke('float:hide').catch(() => undefined);
});
// Main says when it comes up again: what is open now, and the keyboard in the field.
api.on('float:shown', (shown) => {
  picture = shown.picture ?? null;
  problem = shown.problem ?? '';
  drawPicture();
  void fill().catch(() => undefined);
});
void fill().catch(() => undefined);
