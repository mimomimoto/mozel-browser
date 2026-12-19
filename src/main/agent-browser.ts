// The door's browser tools. An agent may drive only tabs the user lent to its conversation, each in an in-memory
// profile without the user's sign-ins (main/app.ts `sessionFor`). It may not open tabs or leave http(s).
//
// While lent, a tab is held through the DevTools protocol:
// - alert() and confirm() are replaced before the page's scripts run. Electron draws them as its own box, and a box
//   answered through the protocol stays on screen. The replacements answer at once (Cancel unless the agent chose OK)
//   and are reported with the agent's next tool answer.
// - File choosers are intercepted, so no system dialog opens. The agent supplies files with browser_upload after the
//   user allows each upload (main/app.ts).
// - The agent may set a viewport size.
// Taking the tab back undoes all of this.

import type { WebContents } from 'electron';
import { middleOf, rectOf, TAKEN_OVER, type CursorRect } from '../shared/agent-cursor.ts';
import { findNodes, fitLines, fromNodes, isRef, pageChanges, pageHead, PASSWORD_NOTE, SNAPSHOT_MAX, withinNodes, type PageNode } from '../shared/page-snapshot.ts';
import { pageCall, type PageOp, type PagePlace, type PageSnapshot } from './page-tool.ts';

/** Isolated world id for the tools' scripts: separate from the page's scripts, sharing only the DOM. */
const WORLD = 1717;
/** Name of the `Runtime.addBinding` function through which the page reports dialogs. */
const BINDING = '__mozelDialogSaid';
/** Viewport size limits for browser_resize. */
const SIZE_MIN = 200;
const WIDTH_MAX = 3840;
const HEIGHT_MAX = 2160;
const NOTES_MAX = 20;

/**
 * Replaces alert() and confirm() in a lent tab: each is reported to Mozel and answered at once (confirm as the agent
 * chose). Injected before every page's scripts; `restore` brings back the browser's own when the tab is taken back.
 */
const DIALOGS = (accept: boolean): string => `(() => {
  const own = window.__mozelDialogs;
  if (own) { own.set(${accept}); return; }
  const original = { alert: window.alert, confirm: window.confirm };
  let accept = ${accept};
  const tell = (type, message) => { try { globalThis.${BINDING}(JSON.stringify({ type, message: String(message ?? '').slice(0, 300) })); } catch {} };
  Object.defineProperty(window, '__mozelDialogs', { configurable: true, enumerable: false, value: {
    set(next) { accept = next; },
    restore() { window.alert = original.alert; window.confirm = original.confirm; delete window.__mozelDialogs; },
  } });
  window.alert = function alert(message) { tell('alert', message); };
  window.confirm = function confirm(message) { tell('confirm', message); return accept; };
})()`;
const RESTORE = `(() => { if (window.__mozelDialogs) window.__mozelDialogs.restore(); })()`;
/** Deletes the binding's function from the page's window. */
const UNBIND = `(() => { try { delete globalThis.${BINDING}; } catch {} })()`;
const words = (value: unknown): string => (typeof value === 'string' ? value : '');

interface PageRequest {
  method: string;
  url: string;
  type: string;
  status: number | null;
  failed: string | null;
  began: number;
  ended: number | null;
}
const CONSOLE_KEEP = 300;
const REQUESTS_KEEP = 300;
const RESULT_MAX = 20_000;

/** One console.log argument as text: its value when primitive, else the protocol's description. */
function argWords(arg: unknown): string {
  const a = (arg ?? {}) as Record<string, unknown>;
  if (a['type'] === 'string') return words(a['value']);
  if ('value' in a) return JSON.stringify(a['value']);
  return words(a['description']) || words(a['type']);
}

/** The script and line of a console message, from the protocol's stack trace. */
function whereFrom(stack: unknown): string {
  const frame = (((stack ?? {}) as Record<string, unknown>)['callFrames'] as Array<Record<string, unknown>> | undefined)?.[0];
  const url = words(frame?.['url']);
  return url ? ` (${url.replace(/^https?:\/\/[^/]+/, '')}:${Number(frame?.['lineNumber'] ?? 0) + 1})` : '';
}

/** DevTools protocol state of a lent tab. */
interface Held {
  contents: WebContents;
  /** Set up on this attachment. Another client detaching the debugger clears it; the next tool sets it up again. */
  ready: boolean;
  /** Mozel attached the debugger and detaches it on release. */
  ours: boolean;
  /** Id of the injected dialog script (`Page.addScriptToEvaluateOnNewDocument`). */
  script: string | null;
  /** confirm() answers OK instead of Cancel. */
  accept: boolean;
  /** Viewport size the agent set; null for the tab's own. */
  size: { width: number; height: number } | null;
  /** Backend node id of the last file chooser the page opened, held for the agent. */
  chooser: number | null;
  /** Events not yet reported to the agent. */
  notes: string[];
  /**
   * Cross-site frames (separate targets under site isolation) by session id, with their dialog script id. Their
   * dialogs are replaced like the page's, before their own scripts run.
   */
  frames: Map<string, string | null>;
  /** Console messages and errors since the tab was lent, oldest first, capped at a few hundred. */
  console: string[];
  /** Network requests since the tab was lent, by request id, in start order. */
  requests: Map<string, PageRequest>;
  /** Cross-site frames by session id: their frame ids and the isolated world the tools run in. */
  targets: Map<string, string>;
  worlds: Map<string, number>;
  /** Ref prefixes of cross-site frames (f1, f2…): key by frame id, session by key, and each frame's next ref number. */
  keyOf: Map<string, string>;
  keys: Map<string, string>;
  frameNext: Map<string, number>;
  listen: (event: unknown, method: string, params: Record<string, unknown>, sessionId?: string) => void;
  gone: () => void;
}
const WAIT_MS = 15_000;
/** Max fields per browser_fill call. */
const FIELDS_MAX = 30;

interface SnapshotOptions {
  mode?: 'full' | 'interactive';
  within?: string;
  from?: string;
  find?: string;
}
interface FieldKind {
  tag: string;
  type: string;
  role: string;
  checked: boolean;
  editable: boolean;
  line: string;
}
/** An element to click: its box in CSS pixels within the page, and its snapshot line. */
interface Reached {
  x: number;
  y: number;
  w: number;
  h: number;
  line: string;
  /** The element is in a cross-site frame. */
  inFrame?: true;
}
interface At {
  tab: string;
  contents: WebContents;
  held: Held | null;
}
/** Shortens a snapshot line for an answer: role and name only, without ref and URL. */
const short = (line: string): string => line.replace(/ \[ref=[^\]]+\]/, '').replace(/ → .*$/, '').replace(/ options: .*$/, '').slice(0, 90);
/** The frame a ref belongs to: f2 for f2e7; '' for the page's own. */
const frameOfRef = (ref: string): string => /^(f\d+)e\d+$/.exec(ref)?.[1] ?? '';

interface LentTab {
  id: string;
  title: string;
  url: string;
}

interface AgentBrowserDeps {
  lent: (threadId: string) => LentTab[];
  /** A tab's web contents, created if the tab sleeps; null when there is no such tab. */
  contents: (itemId: string) => WebContents | null;
  /** Loads a URL through the app's normal path, so a beforeunload prompt asks the user. */
  load: (itemId: string, url: string) => Promise<void>;
  /** Goes back through the app's normal path (same beforeunload prompt). */
  back: (itemId: string) => void;
  /** True while the "Leave this page?" prompt is open for this tab. */
  askingToLeave: (itemId: string) => boolean;
  /** Records a step with a JPEG of the tab after it, kept for the turn (main/recordings.ts). */
  recorded?: (threadId: string, tab: string, words: string, jpeg: Buffer) => void;
  /**
   * Draws a cursor step over the page (main/agent-layer.ts), in view pixels. Resolves once drawn; a move resolves after
   * the glide, so a click lands after it.
   */
  show?: (threadId: string, tab: string, step: CursorStep) => Promise<void>;
  /** True while the user has taken the tab over; tools wait until it is handed back. */
  takenOver?: (tab: string) => boolean;
}

export type CursorStep = { kind: 'move'; x: number; y: number } | { kind: 'click'; x: number; y: number } | { kind: 'focus'; rect: CursorRect } | { kind: 'read'; rect: CursorRect | null } | { kind: 'scroll'; dx: number; dy: number };

/** Max width of a step's screenshot. */
const STEP_WIDTH = 960;

type ToolAnswer = string | { text: string; png: string };

/** Marks a ref's file input so the protocol can find it, or returns why not (stale ref, not a file input). */
const MARK = (ref: string, token: string): string => `(() => {
  const el = globalThis.__mozelPage && globalThis.__mozelPage.refs.get(${JSON.stringify(ref)});
  if (!el || !el.isConnected) return 'stale';
  if (el.tagName !== 'INPUT' || el.type !== 'file') return 'not a file field';
  el.setAttribute('data-mozel-upload', ${JSON.stringify(token)});
  return 'marked';
})()`;
const UNMARK = (token: string): string => `(() => { document.querySelector('[data-mozel-upload=${JSON.stringify(token)}]')?.removeAttribute('data-mozel-upload'); })()`;

/** Keys an agent may press, by Electron key name. */
const KEYS: Record<string, string> = {
  Enter: 'Enter', Tab: 'Tab', Escape: 'Escape', Backspace: 'Backspace', Delete: 'Delete', Space: 'Space',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
};

export class AgentBrowser {
  private readonly deps: AgentBrowserDeps;
  private readonly held = new Map<string, Held>();
  /** Next ref number per tab. Refs keep counting across pages, so an old ref never names a new element. */
  private readonly nextRef = new Map<string, number>();

  constructor(deps: AgentBrowserDeps) {
    this.deps = deps;
  }

  /** Holds a newly lent tab before its first page loads, so that page's dialogs are replaced too. */
  async lend(itemId: string): Promise<void> {
    const contents = this.deps.contents(itemId);
    if (contents && !contents.isDestroyed()) await this.hold(itemId, contents).catch(() => undefined);
  }

  /** Releases a tab taken back: restores dialogs, size and file choosers, and detaches the debugger. */
  async release(itemId: string): Promise<void> {
    const held = this.held.get(itemId);
    if (!held) return;
    this.held.delete(itemId);
    await this.undo(held);
  }

  /**
   * The user took the tab over: undoes the dialogs, file choosers and size, and detaches the debugger. Unreported
   * events and the agent's choices are kept; `hold` reapplies them at the next tool after Hand Back.
   */
  async pause(itemId: string): Promise<void> {
    const held = this.held.get(itemId);
    if (!held) return;
    await this.undo(held);
    held.ready = false;
    held.ours = false;
    held.script = null;
    held.chooser = null;
  }

  /** Undoes what `hold` set up and detaches the debugger if Mozel attached it. */
  private async undo(held: Held): Promise<void> {
    const { contents } = held;
    contents.debugger.removeListener('message', held.listen);
    contents.debugger.removeListener('detach', held.gone);
    if (contents.isDestroyed() || !contents.debugger.isAttached()) return;
    const send = (method: string, params: Record<string, unknown> = {}): Promise<unknown> => contents.debugger.sendCommand(method, params).catch(() => undefined);
    if (held.script) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: held.script });
    await send('Runtime.evaluate', { expression: RESTORE });
    await send('Runtime.removeBinding', { name: BINDING });
    // `Runtime.removeBinding` leaves the function on the window until the next document, so delete it now.
    await send('Runtime.evaluate', { expression: UNBIND });
    await this.frames(held, true);
    await send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true });
    await send('Page.setInterceptFileChooserDialog', { enabled: false });
    await send('Network.disable');
    await send('Log.disable');
    if (held.size) await send('Emulation.clearDeviceMetricsOverride');
    if (held.ours) {
      try {
        contents.debugger.detach();
      } catch {
        // already gone
      }
    }
  }

  /** Sets up a lent tab through the protocol once per attachment: dialogs, file choosers and size. */
  private async hold(itemId: string, contents: WebContents): Promise<Held> {
    const had = this.held.get(itemId);
    if (had && had.contents === contents && had.ready && contents.debugger.isAttached()) return had;
    if (had) {
      had.contents.debugger.removeListener('message', had.listen);
      had.contents.debugger.removeListener('detach', had.gone);
    }
    // Only one debugger client at a time: if another already attached (main/tabs.ts, for a Google sign-in), share it.
    let ours = had?.ours ?? false;
    if (!contents.debugger.isAttached()) {
      contents.debugger.attach('1.3');
      ours = true;
    }
    const held: Held = {
      contents,
      ready: false,
      ours,
      script: null,
      accept: had?.accept ?? false,
      size: had?.size ?? null,
      chooser: null,
      notes: had?.notes ?? [],
      frames: new Map(),
      console: had?.console ?? [],
      requests: had?.requests ?? new Map<string, PageRequest>(),
      targets: new Map<string, string>(),
      worlds: new Map<string, number>(),
      keyOf: had?.keyOf ?? new Map<string, string>(),
      keys: new Map<string, string>(),
      frameNext: had?.frameNext ?? new Map<string, number>(),
      listen: (_event, method, params, sessionId) => {
        // The top page's console, errors and requests; cross-site frames are not read.
        if (!sessionId && this.watch(held, method, params)) return;
        if (method === 'Runtime.bindingCalled' && params['name'] === BINDING) {
          let said: { type?: unknown; message?: unknown } = {};
          try {
            said = JSON.parse(words(params['payload'])) as typeof said;
          } catch {
            return;
          }
          if (said.type !== 'alert' && said.type !== 'confirm') return;
          const message = words(said.message).replace(/\s+/g, ' ').slice(0, 300);
          this.note(held, said.type === 'alert' ? `The page said (an alert): “${message}”.` : `The page asked (a confirm): “${message}”, answered ${held.accept ? 'OK' : 'Cancel'}.`);
        } else if (method === 'Page.fileChooserOpened') {
          const node = params['backendNodeId'];
          held.chooser = typeof node === 'number' ? node : null;
          this.note(held, `The page opened a file picker (${params['mode'] === 'selectMultiple' ? 'several files' : 'one file'}); it is held for browser_upload.`);
        } else if (method === 'Target.attachedToTarget') {
          // A cross-site frame or a worker, paused until released; a frame gets the dialog script first.
          const session = words(params['sessionId']);
          const info = params['targetInfo'] as { type?: unknown; targetId?: unknown } | undefined;
          if (session !== '' && info?.type === 'iframe' && !sessionId) held.targets.set(session, words(info.targetId));
          if (session !== '') void this.frameReady(held, session, info?.type === 'iframe');
        } else if (method === 'Target.detachedFromTarget') {
          held.frames.delete(words(params['sessionId']));
          held.targets.delete(words(params['sessionId']));
          held.worlds.delete(words(params['sessionId']));
        } else if (sessionId && (method === 'Runtime.executionContextsCleared' || method === 'Page.frameNavigated')) {
          // A cross-site frame navigated: the tools' isolated world there is gone.
          held.worlds.delete(sessionId);
        } else if (method === 'Page.javascriptDialogOpening') {
          // beforeunload is the user's prompt; the navigate or back tool reports it.
          if (params['type'] === 'beforeunload') return;
          // A dialog that was not replaced (a frame attached before setup): the user answers it.
          this.note(held, `A dialog of the browser's is open (${words(params['type'])}: “${words(params['message']).slice(0, 200)}”): the user answers it.`);
        }
      },
      gone: () => {
        held.ready = false;
        held.ours = false;
        held.script = null;
      },
    };
    this.held.set(itemId, held);
    contents.debugger.on('message', held.listen);
    contents.debugger.on('detach', held.gone);
    const send = (method: string, params: Record<string, unknown> = {}): Promise<unknown> => contents.debugger.sendCommand(method, params);
    await send('Page.enable');
    await send('Runtime.enable');
    // For browser_console and browser_network.
    await send('Log.enable').catch(() => undefined);
    await send('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 }).catch(() => undefined);
    await send('Runtime.addBinding', { name: BINDING });
    held.script = words(((await send('Page.addScriptToEvaluateOnNewDocument', { source: DIALOGS(held.accept) })) as { identifier?: unknown }).identifier) || null;
    await send('Runtime.evaluate', { expression: DIALOGS(held.accept) });
    await send('Page.setInterceptFileChooserDialog', { enabled: true });
    if (held.size) await send('Emulation.setDeviceMetricsOverride', { width: held.size.width, height: held.size.height, deviceScaleFactor: 0, mobile: false });
    // Auto-attach to cross-site frames, paused on start, so they get the dialog script before running (flat sessions).
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => undefined);
    held.ready = true;
    return held;
  }

  /**
   * A cross-site frame attached and paused: replaces its dialogs and auto-attaches its child frames, then resumes it.
   * Other targets (workers) resume at once.
   */
  private async frameReady(held: Held, session: string, frame: boolean): Promise<void> {
    const send = (method: string, params: Record<string, unknown> = {}): Promise<unknown> => held.contents.debugger.sendCommand(method, params, session);
    try {
      if (frame) {
        // The script is not injected unless Page and Runtime are enabled in the frame's own session.
        await send('Page.enable');
        await send('Runtime.enable');
        await send('Runtime.addBinding', { name: BINDING });
        const script = words(((await send('Page.addScriptToEvaluateOnNewDocument', { source: DIALOGS(held.accept) })) as { identifier?: unknown }).identifier) || null;
        held.frames.set(session, script);
        await send('Runtime.evaluate', { expression: DIALOGS(held.accept) }).catch(() => undefined);
        await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => undefined);
      }
    } catch {
      // The target is gone or does not support these: resume it as is.
    } finally {
      await send('Runtime.runIfWaitingForDebugger').catch(() => undefined);
    }
  }

  /** Updates every cross-site frame's dialog script to the agent's current answer, or restores the browser's dialogs. */
  private async frames(held: Held, restore: boolean): Promise<void> {
    for (const [session, script] of held.frames) {
      const send = (method: string, params: Record<string, unknown> = {}): Promise<unknown> => held.contents.debugger.sendCommand(method, params, session).catch(() => undefined);
      if (restore) {
        if (script) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
        await send('Runtime.evaluate', { expression: RESTORE });
        await send('Runtime.removeBinding', { name: BINDING });
        await send('Runtime.evaluate', { expression: UNBIND });
      } else {
        if (script) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
        const next = words(((await send('Page.addScriptToEvaluateOnNewDocument', { source: DIALOGS(held.accept) })) as { identifier?: unknown } | undefined)?.identifier) || null;
        held.frames.set(session, next);
        await send('Runtime.evaluate', { expression: DIALOGS(held.accept) });
      }
    }
  }

  private note(held: Held, line: string): void {
    held.notes.push(line);
    if (held.notes.length > NOTES_MAX) held.notes.splice(0, held.notes.length - NOTES_MAX);
  }

  /** Appends to a tool's answer the events the agent has not been told yet. */
  private told(tab: string, answer: ToolAnswer): ToolAnswer {
    const held = this.held.get(tab);
    if (!held || held.notes.length === 0) return answer;
    const notes = held.notes.splice(0).join('\n');
    return typeof answer === 'string' ? `${answer}\n${notes}` : { ...answer, text: `${answer.text}\n${notes}` };
  }

  /** Sets how confirm() is answered from now on: OK (accept) or Cancel (dismiss). */
  async dialog(threadId: string, tab: string, answer: string): Promise<ToolAnswer> {
    if (answer !== 'accept' && answer !== 'dismiss') throw new Error('Answer “accept” (OK) or “dismiss” (Cancel).');
    const held = await this.hold(tab, this.page(threadId, tab));
    held.accept = answer === 'accept';
    const send = (method: string, params: Record<string, unknown> = {}): Promise<unknown> => held.contents.debugger.sendCommand(method, params);
    if (held.script) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: held.script }).catch(() => undefined);
    held.script = words(((await send('Page.addScriptToEvaluateOnNewDocument', { source: DIALOGS(held.accept) })) as { identifier?: unknown }).identifier) || null;
    await send('Runtime.evaluate', { expression: DIALOGS(held.accept) });
    await this.frames(held, false);
    return this.told(tab, held.accept ? 'From now on this tab’s confirms are answered OK (its alerts are always acknowledged). browser_dialog with “dismiss” goes back to Cancel.' : 'From now on this tab’s confirms are answered Cancel (its alerts are always acknowledged).');
  }

  /** Emulates a viewport of the given size; 0 restores the tab's own. */
  async resize(threadId: string, tab: string, width: number, height: number): Promise<ToolAnswer> {
    const held = await this.hold(tab, this.page(threadId, tab));
    if (width === 0 && height === 0) {
      held.size = null;
      await held.contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
      return this.told(tab, 'The page is laid out at the tab’s own size again.');
    }
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < SIZE_MIN || height < SIZE_MIN || width > WIDTH_MAX || height > HEIGHT_MAX) {
      throw new Error(`A size from ${SIZE_MIN} × ${SIZE_MIN} to ${WIDTH_MAX} × ${HEIGHT_MAX} pixels, or 0 and 0 for the tab’s own.`);
    }
    held.size = { width, height };
    await held.contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false });
    await settle(250);
    return this.told(tab, `The page is laid out at ${width} × ${height} now, as a window of that size would show it. browser_resize with 0 and 0 gives it the tab’s own size again.`);
  }

  /**
   * Sets files on a ref's file input, or on the last file chooser the page opened. The caller checks the files and has
   * the user's approval.
   */
  async upload(threadId: string, tab: string, files: readonly string[], ref: string | null): Promise<ToolAnswer> {
    const held = await this.hold(tab, this.page(threadId, tab));
    const send = (method: string, params: Record<string, unknown> = {}): Promise<unknown> => held.contents.debugger.sendCommand(method, params);
    if (ref) {
      const token = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      const marked = (await held.contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: MARK(ref, token) }])) as string;
      if (marked === 'stale') throw new Error(`No element ${ref} on the page now: take a new snapshot.`);
      if (marked === 'not a file field') throw new Error(`${ref} is not a file field. Press the page's own button for files (it opens a picker, held for you), then call browser_upload without a ref.`);
      try {
        const root = ((await send('DOM.getDocument', { depth: 0 })) as { root: { nodeId: number } }).root.nodeId;
        const nodeId = ((await send('DOM.querySelector', { nodeId: root, selector: `[data-mozel-upload="${token}"]` })) as { nodeId: number }).nodeId;
        if (!nodeId) throw new Error('The file field could not be found.');
        await send('DOM.setFileInputFiles', { files: [...files], nodeId });
      } finally {
        await held.contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: UNMARK(token) }]).catch(() => undefined);
      }
    } else {
      if (held.chooser === null) throw new Error('No file picker is open: press the page’s button for files first (it is held for you), or give the ref of a file field.');
      await send('DOM.setFileInputFiles', { files: [...files], backendNodeId: held.chooser });
      held.chooser = null;
    }
    await settle();
    return this.told(tab, `Gave the page ${files.length === 1 ? 'the file' : `${files.length} files`}: ${files.map((file) => file.split('/').pop()).join(', ')}.`);
  }

  /** Records console messages, errors and requests; true when the event was one of those. */
  private watch(held: Held, method: string, params: Record<string, unknown>): boolean {
    const say = (level: string, text: string): void => {
      held.console.push(`[${level}] ${text.replace(/\s+$/, '').slice(0, 600)}`);
      if (held.console.length > CONSOLE_KEEP) held.console.splice(0, held.console.length - CONSOLE_KEEP);
    };
    if (method === 'Runtime.consoleAPICalled') {
      const kind = words(params['type']);
      say(kind === 'warning' ? 'warn' : kind || 'log', `${((params['args'] as unknown[] | undefined) ?? []).map(argWords).join(' ')}${whereFrom(params['stackTrace'])}`);
      return true;
    }
    if (method === 'Runtime.exceptionThrown') {
      const details = (params['exceptionDetails'] ?? {}) as Record<string, unknown>;
      const thrown = words(((details['exception'] ?? {}) as Record<string, unknown>)['description']) || words(details['text']);
      say('error', `Uncaught ${thrown.split('\n')[0] ?? ''}${whereFrom(details['stackTrace'])}`);
      return true;
    }
    if (method === 'Log.entryAdded') {
      const entry = (params['entry'] ?? {}) as Record<string, unknown>;
      const url = words(entry['url']);
      say(words(entry['level']) === 'warning' ? 'warn' : words(entry['level']) || 'log', `${words(entry['text'])}${url ? ` (${url})` : ''}`);
      return true;
    }
    const id = words(params['requestId']);
    if (method === 'Network.requestWillBeSent' && id) {
      const request = (params['request'] ?? {}) as Record<string, unknown>;
      held.requests.set(id, { method: words(request['method']), url: words(request['url']), type: words(params['type']).toLowerCase(), status: null, failed: null, began: Date.now(), ended: null });
      if (held.requests.size > REQUESTS_KEEP) held.requests.delete(held.requests.keys().next().value as string);
      return true;
    }
    const known = id ? held.requests.get(id) : undefined;
    if (method === 'Network.responseReceived' && known) {
      const status = ((params['response'] ?? {}) as Record<string, unknown>)['status'];
      known.status = typeof status === 'number' ? status : null;
      return true;
    }
    if (method === 'Network.loadingFinished' && known) {
      known.ended = Date.now();
      return true;
    }
    if (method === 'Network.loadingFailed' && known) {
      known.failed = words(params['errorText']) || 'failed';
      known.ended = Date.now();
      return true;
    }
    return method.startsWith('Network.');
  }

  /** Console messages since the tab was lent: all, or only errors and warnings. */
  async console(threadId: string, tab: string, level: string): Promise<ToolAnswer> {
    const held = await this.hold(tab, this.page(threadId, tab));
    const only = level === 'errors';
    const lines = held.console.filter((line) => !only || line.startsWith('[error]') || line.startsWith('[warn]'));
    if (lines.length === 0) return this.told(tab, only ? 'No errors or warnings in its console since the tab was lent.' : 'Nothing in its console since the tab was lent.');
    return this.told(tab, `${lines.length} ${only ? 'errors and warnings' : 'lines'} since the tab was lent, the newest last:\n${lines.slice(-200).join('\n')}`);
  }

  /** Requests since the tab was lent, each with status, duration, type and URL. */
  async network(threadId: string, tab: string, filter: string): Promise<ToolAnswer> {
    const held = await this.hold(tab, this.page(threadId, tab));
    const wanted = filter.trim().toLowerCase();
    const failing = wanted === 'failed';
    const lines = [...held.requests.values()]
      .filter((request) => (failing ? request.failed !== null || (request.status !== null && request.status >= 400) : wanted === '' || request.url.toLowerCase().includes(wanted) || request.type === wanted))
      .map((request) => {
        const end = request.failed !== null ? `failed (${request.failed})` : request.status === null ? 'waiting' : String(request.status);
        const took = request.ended !== null ? ` ${request.ended - request.began} ms` : '';
        return `${end} ${request.method} ${request.type || 'other'}${took} ${request.url.slice(0, 300)}`;
      });
    if (lines.length === 0) return this.told(tab, wanted === '' ? 'No requests since the tab was lent.' : `No request since the tab was lent matches “${filter.trim()}”.`);
    return this.told(tab, `${lines.length} ${lines.length === 1 ? 'request' : 'requests'} since the tab was lent, the newest last:\n${lines.slice(-150).join('\n')}`);
  }

  /** Evaluates an expression in the page (after user approval) and returns the result, as JSON when possible. */
  async evaluate(threadId: string, tab: string, expression: string): Promise<ToolAnswer> {
    const held = await this.hold(tab, this.page(threadId, tab));
    const got = (await held.contents.debugger.sendCommand('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout: 10_000, userGesture: false })) as {
      result?: { type?: string; value?: unknown; description?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    };
    if (got.exceptionDetails) throw new Error(`It threw: ${(got.exceptionDetails.exception?.description ?? got.exceptionDetails.text ?? 'an error').split('\n')[0]}`);
    const result = got.result ?? {};
    const value = result.type === 'undefined' ? 'undefined' : 'value' in result ? JSON.stringify(result.value, null, 2) : (result.description ?? String(result.type));
    const text = value.length > RESULT_MAX ? `${value.slice(0, RESULT_MAX)}\n… (cut at ${RESULT_MAX} characters)` : value;
    await settle();
    return this.told(tab, `It gave:\n${text}`);
  }

  tabs(threadId: string): string {
    const lent = this.deps.lent(threadId);
    if (lent.length === 0) return 'No tab is lent to you. The user lends one from the conversation (a page to work in, in a profile without their sign-ins).';
    return lent.map((tab) => `- ${tab.id} · ${tab.title || 'Untitled'} · ${tab.url}`).join('\n');
  }

  /**
   * Snapshots the whole page, not only the viewport, with a ref for each actionable element that stays valid while the
   * element exists. `mode: 'interactive'` omits text, `within` limits to a ref's subtree, `from` continues after a ref,
   * and `find` returns the lines that contain given words.
   */
  async snapshot(threadId: string, tab: string, options: SnapshotOptions = {}): Promise<ToolAnswer> {
    const contents = await this.driven(threadId, tab);
    const at = this.at(tab, contents);
    for (const ref of [options.within, options.from]) if (ref && !isRef(ref)) throw new Error(`${ref} is not a ref: refs look like e12 (or f1e3 in a frame of another site).`);
    const rect = options.within ? await this.boxOf(at, options.within).catch(() => null) : null;
    await this.show(threadId, tab, { kind: 'read', rect: rect ? rectOf(rect, contents.getZoomFactor()) : null });
    const page = await this.look(at, options.mode === 'interactive' ? 'interactive' : 'full');
    let nodes = page.nodes;
    const lead: string[] = [];
    if (options.within) {
      const part = withinNodes(nodes, options.within);
      if (!part) throw new Error(this.staleWords(options.within));
      nodes = part;
    }
    if (options.from) {
      const rest = fromNodes(nodes, options.from);
      if (!rest) throw new Error(this.staleWords(options.from));
      nodes = rest;
    }
    if (options.find) {
      const found = findNodes(nodes, options.find);
      if (found.matches === 0) return this.told(tab, `${pageHead(page)}\nNo line of the page holds “${options.find}”${options.within ? ` within ${options.within}` : ''}. Read the whole page with browser_snapshot, or its words with page_read.`);
      nodes = found.nodes;
      lead.push(`${found.matches} ${found.matches === 1 ? 'line holds' : 'lines hold'} “${options.find}” (each under the lines it stands in):`);
    }
    const fitted = fitLines(nodes);
    return this.told(tab, [pageHead(page), ...lead, ...fitted.lines, ...(fitted.left ? [fitted.left] : []), ...(page.password ? [PASSWORD_NOTE] : [])].join('\n'));
  }

  async click(threadId: string, tab: string, ref: string): Promise<ToolAnswer> {
    const contents = await this.driven(threadId, tab);
    const at = this.at(tab, contents);
    const before = await this.look(at, 'full').catch(() => null);
    const place = await this.reach(at, ref);
    await this.pressAt(threadId, tab, contents, place);
    const began = Date.now();
    await this.settleAfter(at, began);
    const told = await this.changed(at, before, `Pressed ${ref} (${short(place.line)}).`);
    await this.step(threadId, tab, contents, `Pressed ${ref}`);
    return this.told(tab, told);
  }

  /** Moves the pointer onto an element and leaves it there, so hover menus open. */
  async hover(threadId: string, tab: string, ref: string): Promise<ToolAnswer> {
    const contents = await this.driven(threadId, tab);
    const at = this.at(tab, contents);
    const before = await this.look(at, 'full').catch(() => null);
    const place = await this.reach(at, ref, true);
    const zoom = contents.getZoomFactor();
    const x = Math.round((place.x + place.w / 2) * zoom);
    const y = Math.round((place.y + place.h / 2) * zoom);
    await this.show(threadId, tab, { kind: 'move', x, y });
    contents.sendInputEvent({ type: 'mouseMove', x, y });
    await this.settleAfter(at, Date.now());
    const told = await this.changed(at, before, `The pointer rests on ${ref} (${short(place.line)}).`);
    await this.step(threadId, tab, contents, `Pointer on ${ref}`);
    return this.told(tab, told);
  }

  /**
   * Fills one or more fields. A text field's value is replaced (empty clears it). A select takes an option's text or
   * value, one per line for a multi-select. A checkbox, radio or switch takes true or false.
   */
  async fill(threadId: string, tab: string, fields: ReadonlyArray<{ ref: string; value: string }>): Promise<ToolAnswer> {
    if (fields.length === 0) throw new Error('browser_fill needs a ref and a value, or fields: a list of { ref, value }.');
    if (fields.length > FIELDS_MAX) throw new Error(`${FIELDS_MAX} fields at most in one browser_fill.`);
    for (const field of fields) if (!isRef(field.ref)) throw new Error(`${field.ref || 'A field'} is not a ref: refs look like e12 (or f1e3 in a frame of another site).`);
    const contents = await this.driven(threadId, tab);
    const at = this.at(tab, contents);
    const before = await this.look(at, 'full').catch(() => null);
    const began = Date.now();
    const done: string[] = [];
    const say = (words: string): string => (done.length > 0 ? `${words} (done before it: ${done.join('; ')})` : words);
    for (const { ref, value } of fields) {
      const frame = frameOfRef(ref);
      const kind = await this.run<FieldKind | { stale: true }>(at, { op: 'kind', ref }, frame);
      if ('stale' in kind) throw new Error(say(this.staleWords(ref)));
      if (kind.tag === 'select') {
        const box = await this.boxOf(at, ref).catch(() => null);
        if (box) await this.showField(threadId, tab, contents, box);
        const chosen = await this.run<{ chosen?: string[]; missing?: true; options?: string[]; stale?: true }>(at, { op: 'select', ref, value }, frame);
        if (chosen.stale) throw new Error(say(this.staleWords(ref)));
        if (chosen.missing) throw new Error(say(`No option of ${ref} is called “${value.replace(/\n/g, '”, “')}”. Its options: ${(chosen.options ?? []).join(' | ')}.`));
        done.push(`${ref} = ${(chosen.chosen ?? []).join(', ')}`);
        continue;
      }
      if (kind.type === 'checkbox' || kind.type === 'radio' || ['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'].includes(kind.role)) {
        const wanted = /^(true|yes|on|1|checked|check|tick)$/i.test(value.trim()) ? true : /^(false|no|off|0|unchecked|uncheck|clear)$/i.test(value.trim()) ? false : null;
        if (wanted === null) throw new Error(say(`${ref} is a ${kind.role || kind.type}: its value is true (ticked) or false.`));
        if (kind.type === 'radio' && !wanted && kind.checked) throw new Error(say(`${ref} is a radio button: it is cleared by choosing another of its group.`));
        if (kind.checked !== wanted) await this.pressAt(threadId, tab, contents, await this.reach(at, ref));
        done.push(`${ref} ${wanted ? 'ticked' : 'cleared'}`);
        continue;
      }
      if (kind.type === 'file') throw new Error(say(`${ref} is a file field: browser_upload gives it files.`));
      if (!kind.editable && !['input', 'textarea'].includes(kind.tag)) throw new Error(say(`${ref} (${short(kind.line)}) is not a field: browser_click presses it, browser_type types where the keyboard is.`));
      // A field in a cross-site frame gets focus by a click first: a script cannot move focus into the frame.
      if (frame) await this.pressAt(threadId, tab, contents, await this.reach(at, ref));
      const focused = await this.run<string>(at, { op: 'focus', ref }, frame);
      if (focused === 'stale') throw new Error(say(this.staleWords(ref)));
      const box = await this.boxOf(at, ref).catch(() => null);
      if (box) await this.showField(threadId, tab, contents, box);
      if (value === '') this.key(contents, 'Backspace');
      // In a cross-site frame, type through the protocol's Input.insertText, which reaches the focused frame. Electron's
      // insertText fails there with "Render frame was disposed".
      else if (frame && at.held) await contents.debugger.sendCommand('Input.insertText', { text: value });
      else await contents.insertText(value);
      done.push(value === '' ? `${ref} cleared` : ref);
    }
    await this.settleAfter(at, began);
    const told = await this.changed(at, before, `Filled ${done.join('; ')}.`);
    await this.step(threadId, tab, contents, fields.length === 1 ? `Filled ${fields[0]!.ref}` : `Filled ${fields.length} fields`);
    return this.told(tab, told);
  }

  async type(threadId: string, tab: string, text: string): Promise<ToolAnswer> {
    const contents = await this.driven(threadId, tab);
    const at = this.at(tab, contents);
    const before = await this.look(at, 'full').catch(() => null);
    await this.showTyping(threadId, tab, contents, at);
    const began = Date.now();
    await contents.insertText(text);
    await this.settleAfter(at, began);
    const told = await this.changed(at, before, 'Typed where the keyboard is.');
    await this.step(threadId, tab, contents, 'Typed where the keyboard is');
    return this.told(tab, told);
  }

  /** Clicks the centre of a reached element with real pointer input. */
  private async pressAt(threadId: string, tab: string, contents: WebContents, place: Reached): Promise<void> {
    const zoom = contents.getZoomFactor();
    const x = Math.round((place.x + place.w / 2) * zoom);
    const y = Math.round((place.y + place.h / 2) * zoom);
    // The cursor glides there first, so the click lands where it is shown.
    await this.show(threadId, tab, { kind: 'move', x, y });
    const held = this.held.get(tab);
    if (place.inFrame && held?.contents === contents && contents.debugger.isAttached()) {
      // A cross-site frame runs in its own process and loses clicks sent as the view's input. Protocol input is routed to
      // the frame under the point.
      const at = { x: place.x + place.w / 2, y: place.y + place.h / 2 };
      const send = (type: string, extra: Record<string, unknown> = {}): Promise<unknown> => contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...at, ...extra });
      await send('mouseMoved');
      await send('mousePressed', { button: 'left', clickCount: 1 });
      await send('mouseReleased', { button: 'left', clickCount: 1 });
    } else {
      contents.sendInputEvent({ type: 'mouseMove', x, y });
      contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    }
    await this.show(threadId, tab, { kind: 'click', x, y });
  }

  async press(threadId: string, tab: string, key: string): Promise<ToolAnswer> {
    const contents = await this.driven(threadId, tab);
    const at = this.at(tab, contents);
    const name = KEYS[key] ?? (key.length === 1 ? key : null);
    if (!name) throw new Error(`Not a key Mozel presses: ${key}. One of ${Object.keys(KEYS).join(', ')}, or one character.`);
    const before = await this.look(at, 'full').catch(() => null);
    await this.showTyping(threadId, tab, contents, at);
    const began = Date.now();
    this.key(contents, name);
    await this.settleAfter(at, began);
    const told = await this.changed(at, before, `Pressed ${key}.`);
    await this.step(threadId, tab, contents, `Pressed ${key}`);
    return this.told(tab, told);
  }

  async navigate(threadId: string, tab: string, url: string): Promise<ToolAnswer> {
    const contents = await this.driven(threadId, tab);
    let address: URL;
    try {
      address = new URL(url);
    } catch {
      throw new Error('Not an address: give it whole, with http:// or https://.');
    }
    if (address.protocol !== 'http:' && address.protocol !== 'https:') throw new Error('Only http(s) addresses are opened in a lent tab.');
    await this.show(threadId, tab, { kind: 'read', rect: null });
    const loading = this.deps.load(tab, address.toString()).catch(() => undefined);
    await Promise.race([withTimeout(loading, WAIT_MS).catch(() => undefined), this.untilAsked(tab, WAIT_MS)]);
    if (this.deps.askingToLeave(tab)) return this.told(tab, this.keptWords(contents.getURL(), address.toString()));
    const at = this.at(tab, contents);
    await this.settleAfter(at, Date.now());
    const told = await this.whole(at, `Went to ${contents.getURL()}.`);
    await this.step(threadId, tab, contents, `Went to ${contents.getURL()}`);
    return this.told(tab, told);
  }

  async back(threadId: string, tab: string): Promise<ToolAnswer> {
    const contents = await this.driven(threadId, tab);
    if (!contents.navigationHistory.canGoBack()) throw new Error('There is no page to go back to.');
    this.deps.back(tab);
    await Promise.race([settle(300), this.untilAsked(tab, 300)]);
    if (this.deps.askingToLeave(tab)) return this.told(tab, this.keptWords(contents.getURL(), 'the page before'));
    const at = this.at(tab, contents);
    await this.settleAfter(at, Date.now());
    const told = await this.whole(at, `Back at ${contents.getURL()}.`);
    await this.step(threadId, tab, contents, `Back at ${contents.getURL()}`);
    return this.told(tab, told);
  }

  /**
   * Scrolls like a wheel over the page's centre, one viewport (minus a little) per page, 1 to 10 pages. Reports the
   * scroll position after it and any content that loaded.
   */
  async scroll(threadId: string, tab: string, direction: string, pages: number): Promise<ToolAnswer> {
    const contents = await this.driven(threadId, tab);
    const at = this.at(tab, contents);
    const way = direction.trim().toLowerCase();
    if (!['up', 'down', 'left', 'right'].includes(way)) throw new Error('Scroll up, down, left or right.');
    const times = Number.isFinite(pages) ? Math.max(1, Math.min(10, Math.round(pages))) : 1;
    const before = await this.look(at, 'full').catch(() => null);
    const view = await this.run<{ vw: number; vh: number }>(at, { op: 'scroll' }).catch(() => null);
    const zoom = contents.getZoomFactor();
    const w = Math.max(1, Math.round((view?.vw ?? 800) * zoom));
    const h = Math.max(1, Math.round((view?.vh ?? 600) * zoom));
    const step = Math.round((way === 'up' || way === 'down' ? h : w) * 0.85) * times;
    const dx = way === 'left' ? step : way === 'right' ? -step : 0;
    const dy = way === 'up' ? step : way === 'down' ? -step : 0;
    await this.show(threadId, tab, { kind: 'move', x: Math.round(w / 2), y: Math.round(h / 2) });
    await this.show(threadId, tab, { kind: 'scroll', dx: -dx, dy: -dy });
    const began = Date.now();
    contents.sendInputEvent({ type: 'mouseWheel', x: Math.round(w / 2), y: Math.round(h / 2), deltaX: dx, deltaY: dy, canScroll: true });
    await settle(250);
    await this.settleAfter(at, began);
    const stands = await this.run<{ x: number; y: number; w: number; h: number }>(at, { op: 'scroll' }).catch(() => null);
    const head = stands ? `Scrolled ${way}: the page stands at ${stands.x}, ${stands.y} of ${stands.w} × ${stands.h}. (A snapshot holds the whole page whatever is in view: scroll to load more of a page that loads as it is scrolled, or to show the user a part.)` : `Scrolled ${way}.`;
    const told = await this.changed(at, before, head);
    await this.step(threadId, tab, contents, `Scrolled ${way}`);
    return this.told(tab, told);
  }

  /** Shows the cursor at the focused field before typing; nothing when no field has focus. */
  private async showTyping(threadId: string, tab: string, contents: WebContents, at: At): Promise<void> {
    if (!this.deps.show) return;
    const box = await this.run<CursorRect | { x: number; y: number; w: number; h: number } | null>(at, { op: 'active' }).catch(() => null);
    if (!box) return;
    await this.showField(threadId, tab, contents, box as { x: number; y: number; w: number; h: number });
  }

  /** Moves the cursor to a field and outlines it. */
  private async showField(threadId: string, tab: string, contents: WebContents, box: { x: number; y: number; w: number; h: number }): Promise<void> {
    if (!this.deps.show) return;
    const rect = rectOf({ x: box.x, y: box.y, width: box.w, height: box.h }, contents.getZoomFactor());
    if (!rect) return;
    await this.show(threadId, tab, { kind: 'move', ...middleOf(rect) });
    await this.show(threadId, tab, { kind: 'focus', rect });
  }

  /** Shows a cursor step; a failure of the layer never fails the tool. */
  private async show(threadId: string, tab: string, step: CursorStep): Promise<void> {
    await this.deps.show?.(threadId, tab, step).catch(() => undefined);
  }

  /** Records a step with a screenshot of the tab. Without a screenshot the step is skipped; a failure never fails the tool. */
  private async step(threadId: string, tab: string, contents: WebContents, words: string): Promise<void> {
    const recorded = this.deps.recorded;
    if (!recorded || contents.isDestroyed()) return;
    try {
      let picture = await contents.capturePage(undefined, { stayHidden: true });
      if (picture.isEmpty()) return;
      const { width } = picture.getSize();
      if (width > STEP_WIDTH) picture = picture.resize({ width: STEP_WIDTH, quality: 'good' });
      recorded(threadId, tab, words, picture.toJPEG(72));
    } catch {
      // A page that is going away cannot be captured: skip the step.
    }
  }

  /** Resolves when "Leave this page?" is up for the tab, or after `ms`. */
  private async untilAsked(tab: string, ms: number): Promise<void> {
    for (const end = Date.now() + ms; Date.now() < end; await settle(100)) if (this.deps.askingToLeave(tab)) return;
  }

  /** The message to the agent when the page it would leave shows a beforeunload prompt. */
  private keptWords(at: string, to: string): string {
    return `The page asked to be kept (it may hold unsaved changes): the user is asked whether to leave it. The tab stays at ${at} until they answer; on "Leave" it goes to ${to}. Look again (browser_snapshot) before going on.`;
  }

  async screenshot(threadId: string, tab: string): Promise<ToolAnswer> {
    const contents = await this.driven(threadId, tab);
    // With an agent-set size, capture the page as laid out at that size, not the tab's view.
    const held = this.held.get(tab);
    if (held?.size) {
      const shot = (await contents.debugger.sendCommand('Page.captureScreenshot', { format: 'png' })) as { data?: unknown };
      if (typeof shot.data === 'string' && shot.data !== '') return this.told(tab, { text: `The page as it is now, at ${held.size.width} × ${held.size.height}: ${contents.getURL()}`, png: shot.data });
    }
    const picture = await contents.capturePage(undefined, { stayHidden: true });
    if (picture.isEmpty()) throw new Error('No picture could be taken of the page.');
    return this.told(tab, { text: `The page as it is now: ${contents.getURL()}`, png: picture.toPNG().toString('base64') });
  }

  async wait(threadId: string, tab: string, text: string): Promise<ToolAnswer> {
    const contents = await this.driven(threadId, tab);
    const deadline = Date.now() + WAIT_MS;
    const probe = `(() => (document.body && document.body.innerText || '').includes(${JSON.stringify(text)}))()`;
    while (Date.now() < deadline) {
      if ((await contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: probe }]).catch(() => false)) === true) return this.told(tab, `“${text}” is on the page.`);
      await settle(250);
    }
    throw new Error(`“${text}” did not come within ${WAIT_MS / 1000} s.`);
  }

  // ----- the page-side tool, its frames, and waiting for a page to settle -----

  private at(tab: string, contents: WebContents): At {
    return { tab, contents, held: this.held.get(tab) ?? null };
  }

  /** Runs the page-side tool in Mozel's isolated world of the page, or of a cross-site frame through the protocol. */
  private async run<T>(at: At, op: PageOp, frame = ''): Promise<T> {
    if (frame === '') return (await at.contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: pageCall(op) }])) as T;
    const session = at.held?.keys.get(frame);
    if (!at.held || !session) throw new Error('stale frame');
    return this.frameRun<T>(at.held, session, pageCall(op));
  }

  /** Evaluates code in a cross-site frame, in an isolated world created once per document of that frame. */
  private async frameRun<T>(held: Held, session: string, code: string): Promise<T> {
    const send = (method: string, params: Record<string, unknown>): Promise<unknown> => held.contents.debugger.sendCommand(method, params, session);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let world = held.worlds.get(session);
      if (world === undefined) {
        const frameId = held.targets.get(session);
        if (!frameId) throw new Error('stale frame');
        world = Number(((await send('Page.createIsolatedWorld', { frameId, worldName: 'mozel-tools' })) as { executionContextId?: unknown }).executionContextId);
        held.worlds.set(session, world);
      }
      const got = (await send('Runtime.evaluate', { expression: code, contextId: world, returnByValue: true, awaitPromise: true }).catch((error: unknown) => ({ failed: error }))) as {
        result?: { value?: unknown };
        exceptionDetails?: unknown;
        failed?: unknown;
      };
      if (got.failed || got.exceptionDetails) {
        // The frame navigated and its world is gone: create it again, once.
        held.worlds.delete(session);
        continue;
      }
      return got.result?.value as T;
    }
    throw new Error('stale frame');
  }

  /** The page's cross-site frames with their ref key (f1, f2…) and box in the page. */
  private async frameBoxes(held: Held): Promise<Array<{ session: string; key: string; box: { x: number; y: number; w: number; h: number } }>> {
    const out: Array<{ session: string; key: string; box: { x: number; y: number; w: number; h: number } }> = [];
    const send = (method: string, params: Record<string, unknown>): Promise<unknown> => held.contents.debugger.sendCommand(method, params);
    for (const [session, frameId] of held.targets) {
      try {
        const owner = (await send('DOM.getFrameOwner', { frameId })) as { backendNodeId?: number };
        if (typeof owner.backendNodeId !== 'number') continue;
        const model = ((await send('DOM.getBoxModel', { backendNodeId: owner.backendNodeId })) as { model?: { content?: number[] } }).model;
        const quad = model?.content;
        if (!quad || quad.length < 8) continue;
        let key = held.keyOf.get(frameId);
        if (!key) {
          key = `f${held.keyOf.size + 1}`;
          held.keyOf.set(frameId, key);
        }
        held.keys.set(key, session);
        out.push({ session, key, box: { x: quad[0]!, y: quad[1]!, w: quad[2]! - quad[0]!, h: quad[5]! - quad[1]! } });
      } catch {
        // A frame nested in a cross-site frame, or one being removed: skipped.
      }
    }
    return out;
  }

  /** Snapshots the page with each cross-site frame read in place. */
  private async look(at: At, mode: 'full' | 'interactive'): Promise<PageSnapshot> {
    const page = await this.run<PageSnapshot>(at, { op: 'snapshot', base: this.nextRef.get(at.tab) ?? 0, prefix: '', mode });
    if (!page || !Array.isArray(page.nodes)) throw new Error('The page could not be read (it may be loading): try again.');
    this.nextRef.set(at.tab, Math.max(this.nextRef.get(at.tab) ?? 0, page.next));
    if (!page.nodes.some((node) => node.frame)) return page;
    const boxes = at.held ? await this.frameBoxes(at.held) : [];
    const nodes: PageNode[] = [];
    for (const node of page.nodes) {
      const { frame, ...line } = node;
      nodes.push(line);
      if (!frame) continue;
      const match = boxes.find((one) => Math.abs(one.box.x - frame.x) < 3 && Math.abs(one.box.y - frame.y) < 3 && Math.abs(one.box.w - frame.w) < 4);
      if (!match || !at.held) {
        nodes.push({ d: node.d + 1, t: 'note: a frame of another site, not read (browser_screenshot shows it)', k: 'note' });
        continue;
      }
      try {
        const inner = await this.frameRun<PageSnapshot>(at.held, match.session, pageCall({ op: 'snapshot', base: at.held.frameNext.get(match.key) ?? 0, prefix: match.key, mode }));
        at.held.frameNext.set(match.key, inner.next);
        let origin = '';
        try {
          origin = new URL(inner.url).origin;
        } catch {
          origin = '';
        }
        line.t += ` (another site${origin ? `: ${origin}` : ''})`;
        for (const one of inner.nodes) nodes.push({ ...one, d: one.d + node.d + 1 });
        if (inner.password) page.password = true;
      } catch {
        nodes.push({ d: node.d + 1, t: 'note: a frame of another site, not read (browser_screenshot shows it)', k: 'note' });
      }
    }
    return { ...page, nodes };
  }

  /** Scrolls an element into view and returns its box in the page (frames included); throws why when it cannot be clicked. */
  private async reach(at: At, ref: string, coveredIsFine = false): Promise<Reached> {
    if (!isRef(ref)) throw new Error(`${ref || 'That'} is not a ref: refs look like e12 (or f1e3 in a frame of another site), as browser_snapshot gives them.`);
    const frame = frameOfRef(ref);
    const place = await this.run<PagePlace>(at, { op: 'place', ref }, frame).catch((): PagePlace => ({ stale: true }));
    if (place.stale || place.x === undefined) throw new Error(this.staleWords(ref));
    const line = place.line ?? ref;
    if ((place.w ?? 0) === 0 && (place.h ?? 0) === 0) throw new Error(`${ref} (${short(line)}) has no size on the page now (it is hidden): read the page again with browser_snapshot.`);
    if (place.disabled) throw new Error(`${ref} (${short(line)}) is disabled: nothing was pressed.`);
    if (place.covered && !coveredIsFine) {
      const acts = place.covered.acts.length > 0 ? ` Answer or close it first:\n${place.covered.acts.map((one) => `- ${one.replace(/ → .*$/, '')}`).join('\n')}` : ' Close it first, or scroll it out of the way.';
      throw new Error(`${ref} (${short(line)}) is under ${place.covered.by}, which would take the press: nothing was pressed.${acts}`);
    }
    let { x, y } = place;
    if (frame && at.held) {
      const box = (await this.frameBoxes(at.held)).find((one) => one.key === frame)?.box;
      if (!box) throw new Error(this.staleWords(ref));
      x += box.x;
      y = (y ?? 0) + box.y;
    }
    // Wait briefly for what scrolling set off (a sticky bar, a lazy image).
    await settle(60);
    return { x, y: y ?? 0, w: place.w ?? 0, h: place.h ?? 0, line, ...(frame ? { inFrame: true as const } : {}) };
  }

  /** An element's box in the page (frames included), without scrolling. */
  private async boxOf(at: At, ref: string): Promise<{ x: number; y: number; w: number; h: number }> {
    const frame = frameOfRef(ref);
    const place = await this.run<PagePlace>(at, { op: 'rect', ref }, frame);
    if (place.stale || place.x === undefined || place.y === undefined) throw new Error(this.staleWords(ref));
    let { x, y } = place;
    if (frame && at.held) {
      const box = (await this.frameBoxes(at.held)).find((one) => one.key === frame)?.box;
      if (box) {
        x += box.x;
        y += box.y;
      }
    }
    return { x, y, w: place.w ?? 0, h: place.h ?? 0 };
  }

  private staleWords(ref: string): string {
    return `${ref} is not on the page now (the page changed, or the ref is of a page before): read the page again with browser_snapshot; refs of elements still there stay the same.`;
  }

  /**
   * Waits for the page to settle after an action: a load it began (10 s max), then the requests it began (fetch, XHR,
   * documents; 3 s max), then the DOM until it stops changing (1.2 s max, so endless animation is not waited for).
   */
  private async settleAfter(at: At, since: number): Promise<void> {
    const { contents, held } = at;
    await settle(80);
    const loaded = async (): Promise<void> => {
      if (contents.isDestroyed() || !contents.isLoading()) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, WAIT_MS);
        function done(): void {
          clearTimeout(timer);
          contents.removeListener('did-stop-loading', done);
          resolve();
        }
        contents.once('did-stop-loading', done);
      });
    };
    await loaded();
    if (held) {
      for (const end = Date.now() + 3_000; Date.now() < end; await settle(50)) {
        const open = [...held.requests.values()].some((request) => request.ended === null && request.began >= since - 20 && ['xhr', 'fetch', 'document'].includes(request.type) && Date.now() - request.began < 5_000);
        if (!open) break;
      }
    }
    if (contents.isDestroyed()) return;
    await this.run(at, { op: 'quiet', quietMs: 120, maxMs: 1_200 }).catch(() => undefined);
    // The page navigated itself while its script ran.
    if (contents.isLoading()) {
      await loaded();
      await this.run(at, { op: 'quiet', quietMs: 120, maxMs: 1_200 }).catch(() => undefined);
    }
  }

  /** Renders a snapshot as text: header, lines trimmed to fit, and notes for the agent. */
  private words(page: PageSnapshot, max = SNAPSHOT_MAX): string {
    const fitted = fitLines(page.nodes, max);
    return [pageHead(page), ...fitted.lines, ...(fitted.left ? [fitted.left] : []), ...(page.password ? [PASSWORD_NOTE] : [])].join('\n');
  }

  /** An action's answer: its text, then the whole page as it is now. */
  private async whole(at: At, head: string): Promise<string> {
    const page = await this.look(at, 'full').catch(() => null);
    return page ? `${head}\n${this.words(page)}` : `${head}\nThe page could not be read yet (it may still be loading): read it with browser_snapshot.`;
  }

  /** An action's answer: its text, then what changed on the page since the previous snapshot. */
  private async changed(at: At, before: PageSnapshot | null, head: string): Promise<string> {
    const now = await this.look(at, 'full').catch(() => null);
    if (!now) return `${head}\nThe page could not be read yet (it may still be loading): read it with browser_snapshot.`;
    if (!before || before.doc !== now.doc) return `${head}\n${before && before.url !== now.url ? 'It led to another page:' : 'The page was loaded again:'}\n${this.words(now)}`;
    const diff = pageChanges(before.nodes, now.nodes);
    const moved = now.url !== before.url ? ` Its address is now ${now.url}.` : '';
    if (diff === null) return `${head}${moved}\nMuch of the page changed; it is now:\n${this.words(now)}`;
    if ('none' in diff) return `${head}${moved}\nNothing on the page changed.`;
    const password = now.password && !before.password ? `\n${PASSWORD_NOTE}` : '';
    return `${head}${moved}\nWhat changed on the page (+ came, ~ changed; unmarked lines say where):\n${diff.text}${password}`;
  }

  /** A lent tab's web contents, held through the protocol (set up again after a restart or after another client detached). */
  private async driven(threadId: string, tab: string): Promise<WebContents> {
    const contents = this.page(threadId, tab);
    await this.hold(tab, contents).catch(() => undefined);
    return contents;
  }

  private page(threadId: string, tab: string): WebContents {
    if (!this.deps.lent(threadId).some((lent) => lent.id === tab)) throw new Error('That tab is not lent to you: browser_tabs names the ones that are.');
    if (this.deps.takenOver?.(tab)) throw new Error(TAKEN_OVER);
    const contents = this.deps.contents(tab);
    if (!contents || contents.isDestroyed()) throw new Error('That tab has no page now.');
    return contents;
  }

  private key(contents: WebContents, keyCode: string): void {
    contents.sendInputEvent({ type: 'keyDown', keyCode });
    if (keyCode.length === 1) contents.sendInputEvent({ type: 'char', keyCode });
    contents.sendInputEvent({ type: 'keyUp', keyCode });
  }
}

const settle = (ms = 200): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([work, new Promise<T>((_, reject) => (timer = setTimeout(() => reject(new Error('timeout')), ms)))]).finally(() => clearTimeout(timer));
}
