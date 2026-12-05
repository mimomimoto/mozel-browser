// The to-do and calendar widgets in main (docs/decisions/0013-eventkit-helper.md): where they read
// and what the user's presses change.
//
// - On macOS, the Mac's Reminders and Calendar, through Mozel's EventKit helper (`Contents/Helpers/mozel-eventkit`):
//   started by its absolute path from this process (so that macOS asks in Mozel's name and lists Mozel under Privacy &
//   Security), one request a run, every answer checked (shared/eventkit.ts). macOS is asked only by `request`, which only
//   a press on a widget's face calls; a read that finds a service not allowed says where it stands and asks nothing.
// - On Windows and Linux (and on the Mac in Mozel's own tests, MOZEL_OWN_AGENDA), Mozel's own list and calendar, kept in
//   the profile (`agenda.json`, versioned, written whole: shared/own-agenda.ts).
// - The next runs of Mozel's own automations join the calendar on both.
//
// Writes happen only on the user's own press; the dashboard logs each in its Activity (main/dashboard.ts).

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { AGENDA_DAYS, agendaRows, dayAfter, dayOf, DONE_KEPT_MS, midnight, todoRows, type AgendaAction, type AutomationRun, type Row } from '../shared/agenda.ts';
import { AccessRefused, calendarEventUrl, HelperError, parseReply, privacyPane, reminderUrl, REPLY_MAX_BYTES, requestLine, statusOfError, type AccessStatus, type AgendaList, type HelperOp, type HelperRequest, type Replies, type Service } from '../shared/eventkit.ts';
import { addOwnEvent, addOwnTodo, deleteOwnEvent, deleteOwnTodo, emptyOwn, isOwnDay, OWN_LIST, ownEvents, ownFromRecord, ownTodos, ownToRecord, renameOwnTodo, setOwnDone, setOwnDue, type OwnAgenda } from '../shared/own-agenda.ts';
import type { Source, WidgetSpec } from '../shared/widgets.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

export type AgendaBackend = 'eventkit' | 'own' | 'none';

/** The helper as it is started: an absolute path, its arguments (a test's script for Electron's own Node), what it is given. */
export interface HelperProgram {
  file: string;
  args: string[];
  env: Record<string, string>;
}

export interface AgendaDeps {
  backend: AgendaBackend;
  /** Why there is no helper, for the widget's one line (a build from source without a stand-in, a helper not signed as Mozel). */
  noneSays?: string;
  helper: HelperProgram | null;
  /** Checked once before the helper first runs (a packaged build: its signature names Mozel's team). */
  verify?: (file: string) => Promise<boolean>;
  /** Mozel's own store (agenda.json in the profile). */
  ownFile: string;
  /** The next run of each automation that is not paused. */
  automations: () => AutomationRun[];
  /** Opens an address with the system (Calendar's event, System Settings' pane). */
  openUrl: (url: string) => Promise<void>;
  now?: () => number;
  /** Runs one request (tests give their own). */
  run?: (request: HelperRequest, timeoutMs: number) => Promise<string>;
}

/**
 * The requirement the helper's signature must meet (Mozel's team and the helper's identifier, or its own hash for a
 * build signed ad hoc), written by scripts/package.mjs into the app's package.json inside the sealed archive, as the
 * keeper's is. Null when there is none: the helper is not started then.
 */
export function eventkitRequirement(packageFile: string): string | null {
  try {
    const kept = (JSON.parse(readFileSync(packageFile, 'utf8')) as { mozel?: { eventkitRequirement?: unknown } }).mozel?.eventkitRequirement;
    return typeof kept === 'string' && kept.length > 0 && kept.length < 1000 ? kept : null;
  } catch {
    return null;
  }
}

/** How long a request may take: macOS's question waits for the user. */
const CALL_MS = 20_000;
const REQUEST_MS = 180_000;

/** The one line a run of the helper answers with. */
export function runHelper(program: HelperProgram, request: HelperRequest, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    // A small fixed environment: the helper needs none of the user's.
    const child = spawn(program.file, program.args, { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin', ...program.env } });
    let out = '';
    let settled = false;
    const end = (error: Error | null, line?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        child.kill('SIGKILL');
        reject(error);
      } else resolve(line ?? '');
    };
    const timer = setTimeout(() => end(new Error('The Reminders and Calendar helper did not answer in time')), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
      const at = out.indexOf('\n');
      if (at !== -1) end(null, out.slice(0, at));
      else if (out.length > REPLY_MAX_BYTES) end(new Error('The Reminders and Calendar helper said more than Mozel reads'));
    });
    child.stderr.resume();
    child.on('error', (error) => end(new Error(`The Reminders and Calendar helper could not be started (${error.message})`)));
    child.on('close', (code) => end(new Error(`The Reminders and Calendar helper ended without an answer (${code ?? 'signal'})`)));
    child.stdin.on('error', () => undefined);
    child.stdin.end(requestLine(request));
  });
}

/** A row's key, read back into what it names: `r:` a reminder, `o:` a to-do of Mozel's own, `e:`/`oe:` an event and its start. */
export function keyOf(key: string): { kind: 'r' | 'o' | 'e' | 'oe' | 'a'; id: string } | null {
  const m = /^(r|o|e|oe|a):([^|]{1,255})(\|.*)?$/.exec(key);
  return m ? { kind: m[1] as 'r' | 'o' | 'e' | 'oe' | 'a', id: m[2]! } : null;
}

/** "due today", "due tomorrow", "due 2026-11-29", "no date": a to-do's day as the Activity says it. */
function dueSaid(due: string | null, now: number): string {
  return due === null ? 'no date' : due === dayOf(now) ? 'due today' : due === dayOf(dayAfter(now, 1)) ? 'due tomorrow' : `due ${due}`;
}

export class Agenda {
  private readonly deps: AgendaDeps;
  private readonly now: () => number;
  /** The lists and calendars last read: what the widgets' backs choose from. */
  private lists: AgendaList[] = [];
  private calendars: AgendaList[] = [];
  private own: OwnAgenda | null = null;
  /** Changes to Mozel's own store go one after another (each reads what the one before wrote). */
  private chain: Promise<unknown> = Promise.resolve();
  private verified: Promise<boolean> | null = null;

  constructor(deps: AgendaDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    if (deps.backend === 'own') {
      this.lists = [OWN_LIST];
      this.calendars = [OWN_LIST];
    }
  }

  backend(): AgendaBackend {
    return this.deps.backend;
  }

  choices(): { backend: AgendaBackend; lists: AgendaList[]; calendars: AgendaList[] } {
    return { backend: this.deps.backend, lists: [...this.lists], calendars: [...this.calendars] };
  }

  // ----- the helper ------------------------------------------------------------------------------------------------

  private async call<K extends HelperOp>(request: Extract<HelperRequest, { op: K }>, timeoutMs = CALL_MS): Promise<Replies[K]> {
    if (this.deps.backend !== 'eventkit' || !this.deps.helper) throw new Error(this.deps.noneSays ?? 'This build of Mozel does not read the Mac’s Reminders and Calendar');
    if (this.deps.verify) {
      this.verified ??= this.deps.verify(this.deps.helper.file);
      if (!(await this.verified)) throw new Error('Mozel’s Reminders and Calendar helper is not signed as Mozel: reinstall Mozel');
    }
    const program = this.deps.helper;
    const line = await (this.deps.run ? this.deps.run(request, timeoutMs) : runHelper(program, request, timeoutMs));
    return parseReply(request.op, line);
  }

  /** A read that macOS refuses says where it stands, for the widget's face. */
  private refusal(service: Service, error: unknown): never {
    const status = statusOfError(error);
    if (status && status !== 'full') throw new AccessRefused(service, status);
    throw error instanceof HelperError ? new Error(error.message) : error;
  }

  /** Asks macOS for a service (the system's own question; only on the user's press). */
  async request(service: Service): Promise<AccessStatus> {
    return (await this.call({ v: 1, op: 'request', service }, REQUEST_MS)).status;
  }

  async status(): Promise<{ reminders: AccessStatus; calendars: AccessStatus }> {
    return this.call({ v: 1, op: 'status' });
  }

  // ----- Mozel's own store -------------------------------------------------------------------------------------------

  private async loadOwn(): Promise<OwnAgenda> {
    if (this.own) return this.own;
    const raw = await readJsonFile(this.deps.ownFile);
    let state = raw === null ? null : ownFromRecord(raw);
    if (raw !== null && state === null) {
      // A file of a newer Mozel, or not this file: kept aside, never written over.
      console.warn('[agenda] agenda.json is not one this Mozel reads; it is kept aside');
      await rename(this.deps.ownFile, `${this.deps.ownFile}.unread-${Date.now()}`).catch(() => undefined);
    }
    state ??= emptyOwn();
    this.own = state;
    return state;
  }

  /** One change to the own store, after the one before it, written whole before it is said to be done. */
  private changeOwn<T>(change: (state: OwnAgenda) => { state: OwnAgenda; value: T }): Promise<T> {
    const next = this.chain.then(async () => {
      const { state, value } = change(await this.loadOwn());
      const kept = ownToRecord(state, this.now());
      await writeJsonFileAtomic(this.deps.ownFile, kept);
      this.own = kept;
      return value;
    });
    this.chain = next.catch(() => undefined);
    return next;
  }

  // ----- reads -----------------------------------------------------------------------------------------------------

  /** The to-dos as the widget's rows. */
  async todos(source: Extract<Source, { kind: 'todos' }>): Promise<Row[]> {
    const now = this.now();
    if (this.deps.backend === 'own') return todoRows(ownTodos(await this.loadOwn()), [OWN_LIST], now, true, 1);
    let reply: Replies['reminders'];
    try {
      reply = await this.call({ v: 1, op: 'reminders', lists: source.lists.length > 0 ? source.lists : null, completedSince: new Date(now - DONE_KEPT_MS).toISOString() });
    } catch (error) {
      this.refusal('reminders', error);
    }
    this.lists = reply.lists;
    // The helper is asked for the lists chosen; what it gives is held to them too.
    const todos = source.lists.length > 0 ? reply.reminders.filter((one) => source.lists.includes(one.list)) : reply.reminders;
    return todoRows(todos, reply.lists, now, false, source.lists.length > 0 ? source.lists.length : reply.lists.length);
  }

  /**
   * The agenda as the widget's rows: today and the six days after it, with the automations' next runs. Always a week,
   * whatever the source's `days` says (an older board says 2): the face chooses its view from its box, which main does
   * not know, and its week view shows seven days; one read of the helper either way.
   */
  async agenda(source: Extract<Source, { kind: 'calendar' }>): Promise<Row[]> {
    const now = this.now();
    const automations = source.automations ? this.deps.automations() : [];
    if (this.deps.backend === 'own') return agendaRows(ownEvents(await this.loadOwn()), [OWN_LIST], automations, now, AGENDA_DAYS, true);
    let reply: Replies['events'];
    try {
      reply = await this.call({ v: 1, op: 'events', from: new Date(midnight(now)).toISOString(), to: new Date(dayAfter(now, AGENDA_DAYS)).toISOString(), calendars: source.calendars.length > 0 ? source.calendars : null });
    } catch (error) {
      this.refusal('calendars', error);
    }
    this.calendars = reply.calendars;
    const events = source.calendars.length > 0 ? reply.events.filter((one) => source.calendars.includes(one.calendar)) : reply.events;
    return agendaRows(events, reply.calendars, automations, now, AGENDA_DAYS, false);
  }

  // ----- writes (each on the user's own press) -----------------------------------------------------------------------

  /** Carries out one change; says what it did, for the Activity ("Reminders · completed “Buy milk”"). */
  async act(spec: WidgetSpec, action: AgendaAction): Promise<{ what: string }> {
    const todos = spec.sources.find((one): one is Extract<Source, { kind: 'todos' }> => one.kind === 'todos');
    const calendar = spec.sources.find((one): one is Extract<Source, { kind: 'calendar' }> => one.kind === 'calendar');
    const own = this.deps.backend === 'own';
    const where = own ? (todos ? 'Mozel’s list' : 'Mozel’s calendar') : 'Reminders';
    switch (action.kind) {
      case 'done': {
        if (!todos) throw new Error('This widget has no to-dos');
        const key = keyOf(action.key);
        if (!key || key.kind !== (own ? 'o' : 'r')) throw new Error('That is not a to-do of this widget');
        const title = own ? await this.changeOwn((state) => { const made = setOwnDone(state, key.id, action.done, this.now()); return { state: made.state, value: made.title }; }) : (await this.call({ v: 1, op: 'complete', id: key.id, done: action.done })).title;
        return { what: `${where} · ${action.done ? 'completed' : 'marked not done'} “${title}”` };
      }
      case 'add-todo': {
        if (!todos) throw new Error('This widget has no to-dos');
        const now = this.now();
        const due = action.due;
        if (due !== null && !isOwnDay(due)) throw new Error('A to-do is due on a day');
        const said = dueSaid(due, now);
        if (own) {
          const id = randomUUID();
          await this.changeOwn((state) => ({ state: addOwnTodo(state, { title: action.title, due }, id, now), value: id }));
        } else {
          // The list the user chose beside the field (one the widget shows), else the first chosen, else Reminders' default.
          const list = action.list && (todos.lists.length === 0 || todos.lists.includes(action.list)) ? action.list : (todos.lists[0] ?? null);
          await this.call({ v: 1, op: 'add', title: action.title, due, list });
        }
        return { what: `${where} · added “${action.title.trim().slice(0, 300)}”, ${said}` };
      }
      case 'rename':
      case 'due': {
        if (!todos) throw new Error('This widget has no to-dos');
        const key = keyOf(action.key);
        if (!key || key.kind !== (own ? 'o' : 'r')) throw new Error('That is not a to-do of this widget');
        if (action.kind === 'due' && action.due !== null && !isOwnDay(action.due)) throw new Error('A to-do is due on a day');
        if (action.kind === 'rename') {
          const title = own ? await this.changeOwn((state) => { const made = renameOwnTodo(state, key.id, action.title); return { state: made.state, value: made.title }; }) : (await this.call({ v: 1, op: 'update', id: key.id, title: action.title })).title;
          return { what: `${where} · renamed “${title}”` };
        }
        const due = action.due;
        const title = own ? await this.changeOwn((state) => { const made = setOwnDue(state, key.id, due); return { state: made.state, value: made.title }; }) : (await this.call({ v: 1, op: 'update', id: key.id, due })).title;
        return { what: `${where} · “${title}” ${dueSaid(due, this.now())}` };
      }
      case 'delete': {
        if (!own) throw new Error('Only Mozel’s own to-dos and events are deleted here');
        const key = keyOf(action.key);
        if (todos && key?.kind === 'o') return { what: `${where} · deleted “${await this.changeOwn((state) => { const made = deleteOwnTodo(state, key.id); return { state: made.state, value: made.title }; })}”` };
        if (calendar && key?.kind === 'oe') return { what: `${where} · deleted “${await this.changeOwn((state) => { const made = deleteOwnEvent(state, key.id); return { state: made.state, value: made.title }; })}”` };
        throw new Error('That is not a row of this widget');
      }
      case 'add-event': {
        if (!calendar) throw new Error('This widget has no calendar');
        if (!own) throw new Error('Events are added in Calendar');
        const id = randomUUID();
        await this.changeOwn((state) => ({ state: addOwnEvent(state, { title: action.title, day: action.day, time: action.time }, id, this.now()), value: id }));
        return { what: `${where} · added “${action.title.trim().slice(0, 300)}”, ${action.day}${action.time ? ` at ${action.time}` : ', all day'}` };
      }
    }
  }

  /** A reminder of the Mac's opens in Reminders (its row's menu; elsewhere there is nothing to open it in). */
  async openTodo(key: string): Promise<void> {
    const named = keyOf(key);
    const url = named?.kind === 'r' ? reminderUrl(named.id) : null;
    if (this.deps.backend !== 'eventkit' || !url) throw new Error('That to-do opens nowhere');
    await this.deps.openUrl(url);
  }

  /** An event of the Mac's opens in Calendar (elsewhere there is nothing to open it in). */
  async openEvent(key: string): Promise<void> {
    const named = keyOf(key);
    const url = named?.kind === 'e' ? calendarEventUrl(named.id) : null;
    if (this.deps.backend !== 'eventkit' || !url) throw new Error('That event opens nowhere');
    await this.deps.openUrl(url);
  }

  /** System Settings at the service's pane, where the user can allow Mozel what was denied. */
  async openPrivacy(service: Service): Promise<void> {
    if (this.deps.backend !== 'eventkit') throw new Error('There is no System Settings pane for this');
    await this.deps.openUrl(privacyPane(service));
  }
}
