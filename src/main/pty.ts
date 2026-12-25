// PtyManager: terminal sessions owned by the main process. A session keeps a scrollback ring so a view can attach later;
// output is batched before it crosses IPC; status is a heuristic on output activity (docs/ARCHITECTURE.md). When a
// session goes quiet, or its agent's hooks report, the manager also finds out what holds the terminal: an AI CLI or the
// shell prompt (`ai`, shared/ai-cli.ts).

import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, chmodSync, constants, existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as nodePty from 'node-pty';
import type { IPty } from 'node-pty';
import type { AgentPreset, PtySessionInfo, SessionKind, TmuxPaneState } from '../shared/ipc.ts';
import { aiInForeground } from '../shared/ai-cli.ts';
import { changesScreen, lastVisibleLine, visibleLines } from '../shared/ansi.ts';
import { ChunkRing } from '../shared/ringbuffer.ts';
import { findWords, pickMatch, plainRows } from '../shared/term-text.ts';
import { folderOfProcess, foregroundCommand, parentProcesses, tmuxPaneFolder, tmuxPanePid } from './foreground.ts';
import { captureArgs, parseCapture, type PaneShot } from './pane-capture.ts';
import { tmuxServer } from './tmux-server.ts';

const SCROLLBACK_CHARS = 1_048_576;
/** How many lines tmux keeps of a pane (TMUX_CONF). */
const HISTORY_LINES = 50_000;
const FLUSH_MS = 16;
const IDLE_AFTER_MS = 2_000;
/** Output from a quiet program within this long after a resize is treated as its redraw. */
const REDRAW_MS = 500;
/** Hook events come in bursts: one foreground lookup serves this long. */
const IDENTIFY_TTL_MS = 2_000;
/**
 * A reply's Enter is written as a separate key after its text. Programs that read keys treat text and Enter arriving
 * together as one paste (Codex waits 120 ms before Enter submits again).
 */
const REPLY_ENTER_AFTER_MS = 150;
/** Inside tmux, the pane's bracketed-paste flag is queried this long after its output pauses. */
const PASTE_FLAG_AFTER_MS = 120;
/** A program that goes on printing by itself is asked about no more often than this. */
const PASTE_FLAG_EVERY_MS = 1_000;
/** DECSET / DECRST with their parameters, to track bracketed paste (2004). */
// eslint-disable-next-line no-control-regex
const MODE_RE = /\u001b\[\?([0-9;]*)([hl])/g;
/** The start of such a sequence cut off at the end of a chunk. */
// eslint-disable-next-line no-control-regex
const MODE_HEAD_RE = /\u001b(?:\[(?:\?[0-9;]*)?)?$/;

interface Session {
  info: PtySessionInfo;
  pty: IPty | null;
  ring: ChunkRing;
  outbox: string;
  flushTimer: NodeJS.Timeout | null;
  /** The pages that draw it (a chrome window, a terminal's own window), the first first. */
  views: Set<number>;
  /** How many characters it has printed in all: each piece sent says where it ends, so a page skips what its snapshot held. */
  printed: number;
  /** A page has drawn it. */
  drawn: boolean;
  tailTimer: NodeJS.Timeout | null;
  /** The last foreground lookup, and the one in progress. */
  identified: { at: number; ai: string | null } | null;
  identifying: Promise<string | null> | null;
  /** Going quiet: the foreground is being looked up before the session is reported idle. */
  settling: boolean;
  /**
   * The program asked for bracketed paste (DECSET 2004). Inside tmux the stream only shows what tmux asked of the
   * terminal (always on), so the pane's own flag is queried from tmux once its output pauses (`pasteQuery`).
   */
  bracketedPaste: boolean;
  pasteQuery: NodeJS.Timeout | null;
  /** When that was last asked; 0 once something was typed since. */
  pasteAskedAt: number;
  modeCarry: string;
  /** Replies are typed one after another. */
  replies: Promise<void>;
  /** What is typed while tmux brings a pane's last line back for a paste; null otherwise. */
  afterScroll: Promise<void> | null;
  /** Mozel is ending it (killed, or Mozel quits): its tmux client goes with an error, which is no failed start. */
  ending: boolean;
  /** Where Find last was in the history tmux keeps. */
  found: { text: string; row: number; col: number } | null;
  /** When the terminal last resized: what a quiet program prints right after is a redraw. */
  resizedAt: number;
}

interface PtyManagerDeps {
  /** `at`: how many characters the session had printed with this piece. */
  onData: (sessionId: string, data: string, at: number) => void;
  onExit: (sessionId: string, exitCode: number | null) => void;
  onSessionsChanged: (sessions: PtySessionInfo[]) => void;
  /** Live tail for the Sessions page; only while `watchTail(true)`. */
  onTail?: (sessionId: string, tail: string[], lastOutputAt: number) => void;
  /** Command names that count as an AI CLI (the built-in list and the user's agent presets). */
  aiNames?: () => ReadonlySet<string>;
}

const TAIL_LINES = 4;
/** The environment variable naming a task's prompt file in the session that receives it. */
const PROMPT_VARIABLE = 'MOZEL_TASK_PROMPT';
const TAIL_THROTTLE_MS = 400;

interface CreateSessionOptions {
  preset: AgentPreset;
  cwd?: string | undefined;
  title?: string | undefined;
  command?: string | undefined; // only for the 'custom' preset
  /**
   * A file whose content is the program's last argument (a task's prompt, shared/tasks.ts). The typed line is
   * `program args "$(cat "$MOZEL_TASK_PROMPT")"`: the prompt keeps its line breaks, needs no quoting and stays out of the
   * shell's history. The file is named through the session's environment to keep the line short (a shell reprints its
   * line whenever the terminal resizes). Inside tmux, whose sessions get the server's environment instead of this one, the
   * file's path is typed directly.
   */
  promptFile?: string | undefined;
  /** Run inside Mozel's tmux server under this name (re-attaches if it already exists). */
  tmuxName?: string | undefined;
  /** Variables beyond the user's own: a preset's, a task's (MOZEL_*). A session that has any runs without tmux. */
  env?: Record<string, string> | undefined;
  /** The initial size (a pane split off another terminal, shared/term-panes.ts `halfSize`); 100 x 30 otherwise. */
  size?: { cols: number; rows: number } | undefined;
}

/** A tmux client that exits with an error this soon after starting never reached its server. */
const TMUX_START_FAILED_MS = 3_000;

const TMUX_CANDIDATES = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'];

/** The tmux binary, if installed where Homebrew or the system puts it. */
export function findTmux(): string | null {
  for (const candidate of TMUX_CANDIDATES) if (existsSync(candidate)) return candidate;
  for (const dir of (process.env['PATH'] ?? '').split(':')) {
    const candidate = path.join(dir, 'tmux');
    if (dir && existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Mozel's private tmux server config: no status line, no prefix key, mouse and true colour on. A program inside sets the
 * clipboard through OSC 52 as it would outside tmux (the terminal still decides whether to accept it), and a program that
 * reads the clipboard gets nothing, neither the terminal's clipboard nor earlier tmux selections. A title a program sets
 * on its pane is passed on as the terminal's title (tmux's default title, the host name, is not). Options an older tmux
 * does not know are ignored silently (-q).
 *
 * Of tmux's own keys only scrolling and selecting with the mouse are kept: its menus, its panes (3.8 makes one at a
 * Control-drag) and its clipboard are nothing Mozel shows. Scrolled up (copy mode), any key brings the last line back
 * and goes to the program, as in a terminal: copy mode's own letters took what was typed there, and what was left of the
 * line ran as a command. Escape only brings the last line back (an agent at work would be stopped by it).
 */
const TMUX_CONF = `set -g status off
set -s set-clipboard on
set -sq get-clipboard off
set -g prefix None
set -g prefix2 None
set -g mouse on
set -g history-limit ${HISTORY_LINES}
set -g default-terminal "xterm-256color"
set -ga terminal-overrides ",xterm-256color:Tc"
set -sg escape-time 0
set -g focus-events on
set -gq wrap-search off
set -g set-titles on
set -g set-titles-string '#{?#{==:#{pane_title},#{host}},,#{pane_title}}'
set -g destroy-unattached off
set -g detach-on-destroy on
setw -g aggressive-resize on
setw -g mode-keys emacs
unbind -a -T root
bind -T root WheelUpPane if-shell -F "#{||:#{alternate_on},#{pane_in_mode},#{mouse_any_flag}}" "send-keys -M" "copy-mode -e"
bind -T root MouseDrag1Pane if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" "send-keys -M" "copy-mode -M"
bind -T root DoubleClick1Pane if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" "send-keys -M" "copy-mode -H ; send-keys -X select-word ; run-shell -d 0.3 ; send-keys -X copy-pipe-and-cancel"
bind -T root TripleClick1Pane if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" "send-keys -M" "copy-mode -H ; send-keys -X select-line ; run-shell -d 0.3 ; send-keys -X copy-pipe-and-cancel"
unbind -a -T copy-mode
bind -T copy-mode WheelUpPane send-keys -X -N 5 scroll-up
bind -T copy-mode WheelDownPane send-keys -X -N 5 scroll-down
bind -T copy-mode PPage send-keys -X page-up
bind -T copy-mode NPage send-keys -X page-down
bind -T copy-mode MouseDrag1Pane send-keys -X begin-selection
bind -T copy-mode MouseDragEnd1Pane send-keys -X copy-pipe-and-cancel
bind -T copy-mode DoubleClick1Pane send-keys -X select-word \\; run-shell -d 0.3 \\; send-keys -X copy-pipe-and-cancel
bind -T copy-mode TripleClick1Pane send-keys -X select-line \\; run-shell -d 0.3 \\; send-keys -X copy-pipe-and-cancel
bind -T copy-mode Escape send-keys -X cancel
bind -T copy-mode Any if-shell -F "#{==:#{mouse_x},}" "send-keys -X cancel ; send-keys"
`;

/** Writes the config once per run and returns its path. */
function tmuxConfig(dir: string): string {
  const file = path.join(dir, 'tmux.conf');
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, TMUX_CONF);
  return file;
}

/** node-pty's prebuilt spawn helper must be executable; npm may not preserve the bit. */
function ensureSpawnHelperExecutable(): void {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return;
  try {
    const pkgDir = path.dirname(require.resolve('node-pty/package.json'));
    // In a packaged app the code is inside asar and the helper binary is unpacked beside it as a real file.
    const helper = path.join(pkgDir, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
    try {
      accessSync(helper, constants.X_OK);
    } catch {
      chmodSync(helper, 0o755);
    }
  } catch (err) {
    console.warn('[pty] could not check spawn-helper:', err);
  }
}

function defaultShell(): string {
  if (process.platform === 'win32') return process.env['COMSPEC'] && /powershell|pwsh/i.test(process.env['COMSPEC']) ? process.env['COMSPEC'] : 'powershell.exe';
  return process.env['SHELL'] || (process.platform === 'linux' ? '/bin/bash' : '/bin/zsh');
}

/** Whether a shell can start in this folder. A folder removed since (a restored terminal, a saved split) cannot. */
function isFolder(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/** Whether a path leads to this real folder (`/tmp/x` to `/private/tmp/x`). */
function leadsTo(from: string, folder: string): boolean {
  try {
    return realpathSync(from) === folder;
  } catch {
    return false;
  }
}

/** Escapes text as a POSIX extended regular expression that matches it literally (for tmux's search). */
function eregEscape(text: string): string {
  return text.replace(/[.[\]()*+?{}|^$\\]/g, '\\$&');
}

function shellQuote(arg: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

function ptyEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  delete env['ELECTRON_RUN_AS_NODE'];
  delete env['ELECTRON_NO_ATTACH_CONSOLE'];
  env['TERM'] = 'xterm-256color';
  env['COLORTERM'] = 'truecolor';
  env['TERM_PROGRAM'] = 'Mozel';
  env['LANG'] ||= 'en_US.UTF-8';
  return env;
}

export class PtyManager extends EventEmitter {
  private tailWatched = false;
  private sessions = new Map<string, Session>();
  private helperChecked = false;
  private statusTimer: NodeJS.Timeout;

  private readonly deps: PtyManagerDeps;

  private readonly configDir: string;
  /** What marks a tmux session as this profile's: several profiles may share the user's one server. */
  private readonly mark: string;
  private readonly knownTmux = new Set<string>();
  /** The sessions on the server as Mozel started. */
  private found: Array<{ name: string; mark: string; shown: boolean; pid: number; title: string; cwd: string; cols: number; rows: number }> = [];

  constructor(deps: PtyManagerDeps, configDir = path.join(os.tmpdir(), 'mozel-tmux')) {
    super();
    this.deps = deps;
    this.configDir = configDir;
    this.mark = createHash('sha256').update(configDir).digest('hex').slice(0, 12);
    this.statusTimer = setInterval(() => this.tickStatus(), 1_000);
    this.statusTimer.unref();
  }

  create(options: CreateSessionOptions): PtySessionInfo {
    if (!this.helperChecked) {
      ensureSpawnHelperExecutable();
      this.helperChecked = true;
    }
    const { preset } = options;
    // A missing folder would make the shell exit at once (exit 1, an empty terminal): start at home instead.
    const cwd = options.cwd && path.isAbsolute(options.cwd) && isFolder(options.cwd) ? options.cwd : os.homedir();
    const shell = defaultShell();
    const kind: SessionKind = preset.kind;
    const command = preset.id === 'custom' ? (options.command ?? '') : preset.command;
    const title = options.title?.trim() || (kind === 'shell' ? path.basename(shell) : preset.name);

    // Every session is the user's login shell; an agent preset types its command into it, so the user's PATH applies and
    // the shell stays usable after the agent exits. With persistent sessions on, the shell runs inside Mozel's tmux server
    // and `new-session -A` re-attaches the same name after a restart. A session with its own variables (a project's dev
    // server with the project's variables) runs without tmux: a tmux session gets the server's environment, and passing the
    // variables on tmux's command line would expose them to every process on the Mac.
    const ownEnv = options.env !== undefined && Object.keys(options.env).length > 0;
    const tmux = options.tmuxName && !ownEnv ? findTmux() : null;
    const tmuxName = tmux ? options.tmuxName! : null;
    const spawnFile = tmux ?? shell;
    // (tmux reads the folder as a format, in which `#S` is the session's name: "C#Samples" was a folder that is not there,
    // and the shell began at home. `##` is the character.)
    const spawnArgs = tmux
      ? [...tmuxServer(), '-f', tmuxConfig(this.configDir), 'new-session', '-A', '-s', tmuxName!, '-c', cwd.replaceAll('#', '##'), shell, '-l', ';', 'set-option', '@mozel', this.mark]
      : process.platform === 'win32'
        ? []
        : ['-l'];
    // A session that runs already keeps the size it has: another one, until its pane says the same again, would have its
    // program draw everything twice.
    const size = options.size ?? (tmuxName ? this.found.find((one) => one.name === tmuxName) : undefined);
    const cols = Math.max(2, Math.min(1000, Math.round(size?.cols || 100)));
    const rows = Math.max(1, Math.min(500, Math.round(size?.rows || 30)));
    // TMUX and TMUX_PANE are removed (Mozel started from a shell inside tmux): a shell here is not inside that tmux, and
    // Mozel's own tmux would refuse to start a session nested in it.
    const env = Object.fromEntries(
      Object.entries({ ...ptyEnvironment(), ...(options.env ?? {}), ...(options.promptFile ? { [PROMPT_VARIABLE]: options.promptFile } : {}) }).filter(([key]) => key !== 'TMUX' && key !== 'TMUX_PANE'),
    );
    const proc = nodePty.spawn(spawnFile, spawnArgs, { name: 'xterm-256color', cols, rows, cwd, env });

    const id = randomUUID();
    const info: PtySessionInfo = {
      id,
      kind,
      presetId: preset.id,
      title,
      cwd,
      command: command || shell,
      args: [...preset.args],
      pid: proc.pid,
      agent: null,
      ai: null,
      tmux: tmuxName,
      status: 'running',
      runningSince: Date.now(),
      exitCode: null,
      createdAt: Date.now(),
      lastOutputAt: Date.now(),
      lastSubmitAt: 0,
      lastLine: '',
      tail: [],
      attached: false,
      cols,
      rows,
    };
    const session: Session = {
      info,
      pty: proc,
      ring: new ChunkRing(SCROLLBACK_CHARS),
      outbox: '',
      flushTimer: null,
      views: new Set(),
      printed: 0,
      drawn: false,
      tailTimer: null,
      identified: null,
      identifying: null,
      settling: false,
      bracketedPaste: false,
      pasteQuery: null,
      pasteAskedAt: 0,
      modeCarry: '',
      replies: Promise.resolve(),
      afterScroll: null,
      ending: false,
      found: null,
      resizedAt: 0,
    };
    this.sessions.set(id, session);

    // Inside tmux, a command is typed only into a new session: an attached one is already running whatever it was running.
    const typeCommand = (into: IPty, inTmux: boolean): void => {
      if (!command || (inTmux && this.tmuxSessionExisted(tmuxName!))) return;
      // A preset names a program and its arguments, each quoted. A custom command is a shell line the user wrote
      // (`claude --resume`, `npm run dev`) and goes in as written.
      const line = preset.id === 'custom' ? command : [command, ...preset.args].map(shellQuote).join(' ');
      const prompt = !options.promptFile ? '' : ` "$(cat ${inTmux ? shellQuote(options.promptFile) : `"$${PROMPT_VARIABLE}"`})"`;
      into.write(`${line}${prompt}\r`);
    };
    const wire = (running: IPty): void => {
      running.onData((data) => {
        if (session.pty === running) this.receive(session, data);
      });
      running.onExit(({ exitCode }) => {
        if (session.pty !== running) return;
        // A tmux that cannot start (a socket path too long for the system, a broken install) exits at once with an error; the
        // session continues as a plain shell, as it would with Keep sessions off.
        if (info.tmux && !session.ending && exitCode !== 0 && Date.now() - info.createdAt < TMUX_START_FAILED_MS) {
          const shellOnly = nodePty.spawn(shell, process.platform === 'win32' ? [] : ['-l'], { name: 'xterm-256color', cols: info.cols, rows: info.rows, cwd, env });
          info.tmux = null;
          info.pid = shellOnly.pid;
          session.pty = shellOnly;
          wire(shellOnly);
          typeCommand(shellOnly, false);
          this.changed();
          return;
        }
        session.pty = null;
        info.status = 'exited';
        info.exitCode = exitCode;
        info.ai = null;
        info.atPrompt = null;
        this.flush(session);
        this.deps.onExit(id, exitCode);
        if (this.listenerCount('exited') > 0) this.emit('exited', id);
        this.changed();
      });
    };
    wire(proc);
    typeCommand(proc, tmux !== null);
    this.changed();
    return { ...info };
  }

  /**
   * A page begins to draw the session: what it has printed so far, and how much that was (`at`, see `printed`). `drawn`:
   * a page has drawn it before, so what that output sets off (a bell, a text for the clipboard) has been done.
   */
  attach(id: string, view = 0): { scrollback: string; at: number; drawn: boolean; info: PtySessionInfo } {
    const session = this.require(id);
    const { drawn } = session;
    session.drawn = true;
    session.views.add(view);
    session.info.attached = true;
    this.changed();
    return { scrollback: session.ring.snapshot(), at: session.printed, drawn, info: { ...session.info } };
  }

  detach(id: string, view = 0): void {
    const session = this.sessions.get(id);
    if (session && this.unview(session, view)) this.changed();
  }

  /** A page is gone (a window closed), and every session it drew loses that view. */
  leave(view: number): void {
    const left = [...this.sessions.values()].filter((session) => this.unview(session, view));
    if (left.length > 0) this.changed();
  }

  private unview(session: Session, view: number): boolean {
    if (!session.views.delete(view)) return false;
    session.info.attached = session.views.size > 0;
    return true;
  }

  /**
   * Whether this page speaks for the terminal. Every page that draws it would answer what its program asks (tmux asks as
   * it starts), and the second answer lands at the prompt as typed text: only the page that shows it (`shownBy`) answers,
   * or the first that draws it while none does.
   */
  speaks(id: string, view: number, shownBy: number | null): boolean {
    const views = this.require(id).views;
    return view === (shownBy !== null && views.has(shownBy) ? shownBy : [...views][0]);
  }

  /** The stored output (scrollback, with escape codes). */
  scrollback(id: string): string {
    return this.require(id).ring.snapshot();
  }

  write(id: string, data: string): void {
    const session = this.require(id);
    // Enter means something was submitted. Terminal replies to the program (cursor and device reports) also come this way
    // and carry no Enter.
    if (data.includes('\r')) session.info.lastSubmitAt = Date.now();
    this.type(session, data);
  }

  /**
   * Bytes for the program. tmux drops a paste while its pane is scrolled up (copy mode; a key leaves that by itself,
   * TMUX_CONF): the last line is brought back first, then comes the paste, and what is typed after it waits its turn.
   */
  private type(session: Session, data: string): void {
    session.pasteAskedAt = 0;
    if (session.afterScroll === null && (session.info.pane?.mode !== true || !data.startsWith('\u001b[200~'))) {
      session.pty?.write(data);
      return;
    }
    const before: Promise<unknown> = session.afterScroll ?? this.tmuxCommand(session, ['send-keys', '-X', '-t', `=${session.info.tmux}:`, 'cancel']);
    const mine = before.then(() => {
      session.pty?.write(data);
      if (session.afterScroll === mine) session.afterScroll = null;
    });
    session.afterScroll = mine;
  }

  /** One command to the server of a session kept in tmux; what tmux printed, null when it refused it. */
  private tmuxCommand(session: Session, args: string[]): Promise<string | null> {
    const tmux = session.info.tmux ? findTmux() : null;
    return tmux ? new Promise((resolve) => execFile(tmux, [...tmuxServer(), ...args], { timeout: 2_000 }, (err, stdout) => resolve(err ? null : stdout))) : Promise.resolve(null);
  }

  /**
   * A reply typed outside the terminal (the reply strip, a Sessions card): the text is written as a paste (bracketed if
   * the program asked for it), and Enter follows as a separate key. A program that reads keys would take both at once as
   * a paste and not submit.
   */
  reply(id: string, text: string): void {
    const session = this.require(id);
    // One line: line breaks and tabs become spaces, other control characters are removed.
    // eslint-disable-next-line no-control-regex
    const line = text.replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '');
    session.replies = session.replies.then(async () => {
      // Inside tmux the flag known is a moment old, and older at a program that has just started.
      if (line !== '' && session.info.tmux) await this.askPane(session);
      if (!session.pty) return;
      if (line !== '') {
        this.type(session, session.bracketedPaste ? `\u001b[200~${line}\u001b[201~` : line);
        await new Promise<void>((resolve) => setTimeout(resolve, REPLY_ENTER_AFTER_MS));
      }
      session.info.lastSubmitAt = Date.now();
      this.type(session, '\r');
    });
  }

  /**
   * What holds the session's terminal: the name of the AI CLI in its foreground, or null (the shell prompt, or another
   * program). Looked up with ps; `fresh` skips the short cache that serves bursts of hook events. Updates `info.ai`; when
   * the shell is back, hook state from an earlier agent is dropped.
   */
  identify(id: string, fresh = false): Promise<string | null> {
    const session = this.sessions.get(id);
    if (!session?.pty) return Promise.resolve(null);
    if (session.identifying) return session.identifying;
    if (!fresh && session.identified && Date.now() - session.identified.at < IDENTIFY_TTL_MS) return Promise.resolve(session.identified.ai);
    session.identifying = this.foreground(session)
      .catch(() => null)
      .then((command) => {
        session.identifying = null;
        const names = this.deps.aiNames?.() ?? new Set<string>();
        const ai = session.pty ? aiInForeground(command, names, session.info.kind === 'agent', session.info.command) : null;
        session.identified = { at: Date.now(), ai };
        // Whether the shell waits at its prompt or a program holds the terminal, which tells a command's end (shared/command-notice.ts).
        const atPrompt = !session.pty || command === null ? null : command === '';
        const promptChanged = (session.info.atPrompt ?? null) !== atPrompt;
        session.info.atPrompt = atPrompt;
        if (session.info.ai !== ai || (ai === null && session.info.agent !== null)) {
          session.info.ai = ai;
          if (ai === null) session.info.agent = null;
          this.changed();
        } else if (promptChanged && session.info.status !== 'running') this.changed();
        return ai;
      });
    return session.identifying;
  }

  /**
   * The command line of the foreground program, or null when the shell waits at its prompt, the session has ended, or the
   * foreground cannot be determined. Used when closing a pane to ask before stopping it.
   */
  async runningCommand(id: string): Promise<string | null> {
    const session = this.sessions.get(id);
    if (!session?.pty) return null;
    const command = await this.foreground(session).catch(() => null);
    return command ? command : null;
  }

  /** The command line in the terminal's foreground ('' for the shell prompt, null when unknown). */
  private async foreground(session: Session): Promise<string | null> {
    if (!session.pty) return null;
    if (!session.info.tmux) return foregroundCommand(session.pty.pid);
    // Inside tmux the PTY only runs the client: ask the server for the pane's shell.
    const tmux = findTmux();
    const pid = tmux ? await tmuxPanePid(tmux, session.info.tmux) : null;
    return pid === null ? null : foregroundCommand(pid);
  }

  resize(id: string, cols: number, rows: number): void {
    const session = this.require(id);
    if (session.info.cols === cols && session.info.rows === rows) return;
    session.info.cols = cols;
    session.info.rows = rows;
    session.resizedAt = Date.now();
    session.pty?.resize(cols, rows);
  }

  /**
   * Asks tmux whether the program in the pane enabled bracketed paste, once its output pauses briefly (a shell turns it
   * off just before running a command and on again at its prompt). Until tmux answers, the last answer holds; a new
   * session starts with "no", which confirms before several lines go in. The same query returns the pane's state
   * (`info.pane`: alternate screen, mouse, copy mode), which the terminal's line editing relies on.
   *
   * Each query runs a tmux of its own. An agent at work redraws its line several times a second, with a pause each time:
   * it is asked about once a second, and at the next pause once something was typed, which is what changes the state.
   */
  private askPasteFlag(session: Session): void {
    if (session.pasteQuery) clearTimeout(session.pasteQuery);
    session.pasteQuery = setTimeout(
      () => {
        session.pasteQuery = null;
        session.pasteAskedAt = Date.now();
        void this.askPane(session);
      },
      Math.max(PASTE_FLAG_AFTER_MS, session.pasteAskedAt + PASTE_FLAG_EVERY_MS - Date.now()),
    );
  }

  /** The pane's flags from tmux (bracketed paste, `info.pane`); null when tmux cannot be queried. */
  private askPane(session: Session): Promise<TmuxPaneState | null> {
    const tmux = findTmux();
    const name = session.info.tmux;
    if (!tmux || !name || !session.pty) return Promise.resolve(null);
    return new Promise((resolve) => {
      execFile(tmux, [...tmuxServer(), 'display-message', '-p', '-t', `=${name}:`, '#{bracket_paste_flag} #{alternate_on} #{mouse_any_flag} #{pane_in_mode}'], { timeout: 2_000 }, (err, stdout) => {
        if (err || session.info.tmux !== name) return resolve(null);
        const [paste, alternate, mouse, mode] = stdout.trim().split(' ');
        session.bracketedPaste = paste === '1';
        const pane: TmuxPaneState = { alternate: alternate === '1', mouse: mouse === '1', mode: mode !== undefined && mode !== '' && mode !== '0' };
        const was = session.info.pane;
        session.info.pane = pane;
        if (!was || was.alternate !== pane.alternate || was.mouse !== pane.mouse || was.mode !== pane.mode) this.changed();
        resolve(pane);
      });
    });
  }

  /**
   * What a click on a terminal line checks before moving the cursor: whether the shell holds the terminal (no foreground
   * program), and inside tmux the pane's current state.
   */
  async editState(id: string): Promise<{ prompt: boolean | null; pane: TmuxPaneState | null }> {
    const session = this.sessions.get(id);
    if (!session?.pty) return { prompt: null, pane: null };
    const [command, pane] = await Promise.all([this.foreground(session).catch(() => null), session.info.tmux ? this.askPane(session) : Promise.resolve(null)]);
    return { prompt: command === null ? null : command === '', pane };
  }

  /**
   * Cmd+Up / Cmd+Down inside tmux, where the terminal keeps no scrollback of its own: the pane enters tmux's copy mode
   * (left again once scrolled to the bottom, `-e`) and jumps to the previous or next prompt. tmux's `previous-prompt` finds
   * prompts a shell marks (OSC 133;A); where it finds none, the prompts this terminal has seen are searched for as text at
   * the start of a line (Mozel's tmux sets `wrap-search off`). A search starts from the end of the current line away from
   * its direction, because tmux matches on the cursor's own line first. Reaching the live screen (nothing scrolled), or
   * going past the last prompt, leaves copy mode.
   */
  async jumpPrompt(id: string, back: boolean, prompts: readonly string[]): Promise<{ moved: boolean }> {
    const session = this.sessions.get(id);
    const tmux = findTmux();
    const name = session?.info.tmux;
    if (!session?.pty || !tmux || !name) return { moved: false };
    const target = `=${name}:`;
    const run = (args: string[]): Promise<string> =>
      new Promise((resolve, reject) => execFile(tmux, [...tmuxServer(), ...args], (err, stdout) => (err ? reject(new Error(err.message)) : resolve(stdout.trim()))));
    // Copy mode's position in the whole history: the cursor's row minus the lines scrolled back.
    const where = async (): Promise<{ mode: boolean; at: number; scrolled: boolean }> => {
      const [mode, scroll, cursor] = (await run(['display-message', '-p', '-t', target, '#{pane_in_mode} #{scroll_position} #{copy_cursor_y}'])).split(' ');
      const inMode = mode !== undefined && mode !== '' && mode !== '0';
      return { mode: inMode, at: inMode ? Number(cursor) - Number(scroll) : Number.POSITIVE_INFINITY, scrolled: inMode && Number(scroll) > 0 };
    };
    try {
      let before = await where();
      const entered = !before.mode;
      if (entered) {
        if (!back) return { moved: false };
        await run(['copy-mode', '-e', '-t', target]);
        before = await where();
      }
      await run(['send-keys', '-X', '-t', target, back ? 'previous-prompt' : 'next-prompt']);
      let after = await where();
      if (after.mode && after.at === before.at && prompts.length > 0) {
        const pattern = `^(${prompts.map(eregEscape).join('|')})`;
        await run(['send-keys', '-X', '-t', target, back ? 'start-of-line' : 'end-of-line']);
        await run(['send-keys', '-X', '-t', target, back ? 'search-backward' : 'search-forward', pattern]);
        after = await where();
      }
      // Nothing further down, or back at the user's current prompt: leave copy mode.
      if (after.mode && ((!back && (after.at === before.at || !after.scrolled)) || (back && entered && after.at === before.at))) {
        await run(['send-keys', '-X', '-t', target, 'cancel']);
        after = await where();
      }
      void this.askPane(session);
      return { moved: after.at !== before.at || after.mode !== before.mode };
    } catch {
      return { moved: false };
    }
  }

  /**
   * The last `max` rows of a session's tmux pane down to the bottom of its screen, including scrollback (pane-capture.ts):
   * inside tmux the terminal in the window holds only the screen tmux draws. Null for a session outside tmux, or when tmux
   * does not answer.
   */
  paneHistory(id: string, max: number): Promise<PaneShot | null> {
    const session = this.sessions.get(id);
    const name = session?.info.tmux;
    const tmux = findTmux();
    if (!session?.pty || !name || !tmux) return Promise.resolve(null);
    const marker = `MOZEL-PANE-WIDTH-${randomUUID().slice(0, 8)}:`;
    return new Promise((resolve) => {
      execFile(tmux, [...tmuxServer(), ...captureArgs(name, max, marker)], { maxBuffer: 64 * 1024 * 1024, timeout: 3000 }, (err, stdout) => {
        resolve(err || session.info.tmux !== name ? null : parseCapture(stdout, marker, max));
      });
    });
  }

  /**
   * Find inside tmux, whose history the window's terminal does not hold: every place of the words in it, and the one to
   * show brought into view. `next`: from the one shown last; else the first at or below the top of what is shown.
   */
  async findInPane(id: string, text: string, forward: boolean, next: boolean): Promise<{ matches: number; index: number; row: number; until: string; nth: number } | null> {
    const session = this.sessions.get(id);
    if (!session) return null;
    const target = ['-t', `=${session.info.tmux}:`];
    const [shot, now] = await Promise.all([this.paneHistory(id, HISTORY_LINES), this.tmuxCommand(session, ['display-message', '-p', ...target, '#{pane_height} #{scroll_position}'])]);
    if (!shot || now === null) return null;
    const [height, scrolled] = now.trim().split(' ').map(Number);
    if (!height) return null;
    const above = Math.max(0, shot.rows.length - height);
    const matches = findWords(plainRows(shot.rows, shot.wrapped), shot.rows.length, shot.cols, text);
    const shown = next && session.found?.text === text ? session.found : null;
    const index = pickMatch(matches, shot.cols, above - (scrolled || 0), shown, forward);
    const match = matches[index];
    session.found = match ? { text, row: match.row, col: match.col } : null;
    if (!match) return null;
    let top = above - (scrolled || 0);
    if (match.row < top || match.row >= top + height) {
      top = Math.max(0, Math.min(above, match.row - Math.floor(height / 2)));
      // Into copy mode anew: it shows the history as it was when it began.
      await this.tmuxCommand(session, ['copy-mode', '-q', ...target, ...(top < above ? [';', 'copy-mode', '-e', ...target, ';', 'send-keys', '-X', ...target, 'goto-line', String(above - top)] : [])]);
    }
    return { matches: matches.length, index: index + 1, row: match.row - top, until: shot.rows[match.row]!.slice(0, match.col + text.length), nth: matches.slice(0, index).filter((one) => one.row === match.row).length };
  }

  /**
   * Clear, as a terminal does it: the line with the cursor stays, at the top, and what was above it is gone. `row`: how
   * far down that line stands. Without tmux it is said as output of the session: every page that draws it, now or later,
   * clears it there.
   *
   * Inside tmux it is written to the pane's own terminal, as if its program had: no program is asked for anything, and
   * tmux's reset would take back the modes the program set.
   */
  async clearPane(id: string, row: number): Promise<void> {
    const session = this.sessions.get(id);
    if (!session?.pty) return;
    if (!session.info.tmux) return this.put(session, `${row > 0 ? `\u001b[${row}S\u001b[${row}A` : ''}\u001b[3J`);
    const target = ['-t', `=${session.info.tmux}:`];
    const now = await this.tmuxCommand(session, ['copy-mode', '-q', ...target, ';', 'display-message', '-p', ...target, '#{pane_tty} #{cursor_x} #{cursor_y} #{alternate_on}']);
    const [tty, x, y, alternate] = (now ?? '').trim().split(' ');
    if (tty?.startsWith('/dev/') && alternate === '0') {
      const line = (await this.tmuxCommand(session, ['capture-pane', '-p', '-e', '-S', y!, '-E', y!, ...target])) ?? '';
      const pane = await open(tty, constants.O_WRONLY | constants.O_NOCTTY | constants.O_NONBLOCK);
      // From the second row down first: a screen cleared from its first cell goes into the history.
      await pane.write(`\u001b[2;1H\u001b[J\u001b[H\u001b[2K${line.replace(/\n+$/, '')}\u001b[m\u001b[1;${Number(x) + 1}H`).finally(() => pane.close());
    }
    await this.tmuxCommand(session, ['clear-history', ...target]);
  }

  /**
   * Whether the program in the terminal enabled bracketed paste, so pasted lines arrive as text. Without it, a shell runs
   * every pasted line as it arrives.
   */
  takesPastes(id: string): boolean {
    return this.sessions.get(id)?.bracketedPaste ?? false;
  }

  /**
   * The folder the session's shell is in now: where a new shell beside it starts, and what a path in its output is read
   * from. A shell tells only when it is set up to (OSC 7), and tmux keeps that to itself, so tmux or the system is asked.
   */
  async folder(id: string): Promise<string | null> {
    const session = this.sessions.get(id);
    if (!session?.pty) return session?.info.cwd ?? null;
    const tmux = session.info.tmux ? findTmux() : null;
    const found = session.info.tmux ? (tmux ? await tmuxPaneFolder(tmux, session.info.tmux) : null) : await folderOfProcess(session.pty.pid);
    // The system names the real folder: one reached by another name keeps the name it is known by here.
    if (found !== null && !leadsTo(session.info.cwd, found)) this.setCwd(id, found);
    return session.info.cwd;
  }

  /** The renderer reports OSC 7 working-directory changes; used to resolve paths from output. */
  setCwd(id: string, cwd: string): void {
    const session = this.sessions.get(id);
    if (!session || !path.isAbsolute(cwd) || session.info.cwd === cwd) return;
    session.info.cwd = cwd;
    this.emit('folder', id, cwd);
    this.changed();
  }

  rename(id: string, title: string): void {
    this.require(id).info.title = title.trim() || this.require(id).info.title;
    this.changed();
  }

  kill(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    if (session.info.tmux) {
      const tmux = findTmux();
      if (tmux) execFile(tmux, [...tmuxServer(), 'kill-session', '-t', session.info.tmux], () => undefined);
    }
    if (session.pty) {
      session.ending = true;
      session.pty.kill();
    } else {
      this.sessions.delete(id);
      this.changed();
    }
  }

  /** Whether a session of this name was alive on Mozel's tmux server at startup. */
  private tmuxSessionExisted(name: string): boolean {
    return this.knownTmux.has(name);
  }

  /** Reads the live tmux sessions once at startup, so re-attached shells are not typed into again and none is lost (`unclaimed`). */
  async loadTmuxSessions(): Promise<void> {
    const tmux = findTmux();
    if (!tmux) return;
    await new Promise<void>((resolve) => {
      const format = '#{session_name}|#{@mozel}|#{session_attached}|#{pane_pid}|#{window_width}|#{window_height}|#{pane_current_path}|#{?#{==:#{pane_title},#{host}},,#{pane_title}}';
      execFile(tmux, [...tmuxServer(), 'list-sessions', '-F', format], (err, stdout) => {
        if (err) return resolve();
        for (const line of stdout.split('\n')) {
          const [name, mark, attached, pid, cols, rows, cwd, ...title] = line.split('|');
          if (!name) continue;
          this.knownTmux.add(name);
          this.found.push({ name, mark: mark ?? '', shown: attached !== '0', pid: Number(pid), cols: Number(cols), rows: Number(rows), cwd: cwd ?? '', title: title.join('|') });
        }
        // A server that outlived the Mozel that started it has that run's config: load the current config once, now, before
        // any shell is shown (every change of a server's options redraws all its panes).
        execFile(tmux, [...tmuxServer(), 'source-file', tmuxConfig(this.configDir)], () => resolve());
      });
    });
  }

  /**
   * The sessions found at startup that no tab took up again: this profile's (its tab was closed while a program ran in it,
   * or Mozel crashed), and ones of an earlier Mozel, which marked none, where nobody shows them and a program still runs.
   */
  async unclaimed(): Promise<Array<{ name: string; title: string; cwd: string }>> {
    const taken = new Set([...this.sessions.values()].map((session) => session.info.tmux));
    const left = this.found.filter((one) => !taken.has(one.name) && /^mozel-/.test(one.name));
    const parents = left.some((one) => one.mark === '') ? await parentProcesses() : null;
    return left.filter((one) => one.mark === this.mark || (one.mark === '' && !one.shown && parents?.has(one.pid))).map(({ name, title, cwd }) => ({ name, title, cwd }));
  }

  /**
   * Before Mozel quits: a session in tmux lives on for the tab that shows it (`keep`). One without a tab ends when its
   * shell only waits (`if-idle`), else it is found again at the next start; a private one always ends (`end`).
   */
  async settleKept(fate: (id: string) => 'keep' | 'if-idle' | 'end'): Promise<void> {
    const left = [...this.sessions.values()].flatMap((session) => (session.info.tmux && session.pty ? [{ session, name: session.info.tmux, what: fate(session.info.id) }] : [])).filter(({ what }) => what !== 'keep');
    const parents = left.some(({ what }) => what === 'if-idle') ? await parentProcesses() : null;
    await Promise.all(
      left.map(async ({ session, name, what }) => {
        if (what === 'if-idle') {
          const pid = await tmuxPanePid(findTmux() ?? 'tmux', name);
          if (pid === null || parents === null || parents.has(pid)) return;
        }
        session.ending = true;
        await this.tmuxCommand(session, ['kill-session', '-t', `=${name}`]);
      }),
    );
  }

  remove(id: string): void {
    const session = this.sessions.get(id);
    if (session && !session.pty) {
      this.sessions.delete(id);
      this.changed();
    }
  }

  get(id: string): PtySessionInfo | undefined {
    const session = this.sessions.get(id);
    return session ? { ...session.info } : undefined;
  }

  list(): PtySessionInfo[] {
    return [...this.sessions.values()].map((s) => ({ ...s.info }));
  }

  /**
   * Kills every session and waits for the exit callbacks (bounded by `timeoutMs`). Quitting while node-pty's exit watcher
   * is still running aborts the process with a Napi::Error.
   */
  async disposeAndWait(timeoutMs: number): Promise<void> {
    clearInterval(this.statusTimer);
    const live = [...this.sessions.values()].filter((s) => s.pty !== null);
    const exits = live.map(
      (session) =>
        new Promise<void>((resolve) => {
          session.pty?.onExit(() => resolve());
        }),
    );
    for (const session of live) {
      if (session.flushTimer) clearTimeout(session.flushTimer);
      session.ending = true;
      session.pty?.kill();
    }
    await Promise.race([Promise.all(exits), new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
    this.sessions.clear();
  }

  // ----- internals --------------------------------------------------------------

  private require(id: string): Session {
    const session = this.sessions.get(id);
    if (!session) throw new Error('Unknown terminal session');
    return session;
  }

  /** Keeps a piece of a session's output, and sends it to the pages that draw it. */
  private put(session: Session, data: string): void {
    session.ring.push(data);
    session.printed += data.length;
    session.outbox += data;
    session.flushTimer ??= setTimeout(() => this.flush(session), FLUSH_MS);
  }

  private receive(session: Session, data: string): void {
    this.put(session, data);
    // Output for listeners in main (a dev server's address), also while no view shows the session.
    if (this.listenerCount('output') > 0) this.emit('output', session.info.id, data);
    // Only output that changes the screen counts as activity. A waiting program may keep changing its window title (Codex
    // blinks "[ ! ] Action Required"; inside tmux each change comes with the cursor's state), which must not look like work
    // (shared/ansi.ts, `changesScreen`). Neither does a quiet program redrawing after a resize (the sidebar folded, a pane
    // moved): a reprinted prompt is not work.
    const now = Date.now();
    const redraw = session.info.status === 'idle' && now - session.resizedAt < REDRAW_MS;
    const active = !redraw && changesScreen(data);
    const wasIdle = active && session.info.status === 'idle';
    if (wasIdle) session.info.runningSince = now;
    if (active) {
      session.info.lastOutputAt = now;
      session.info.status = 'running';
    }
    // Track bracketed paste so a reply is typed the way the program expects pastes. Inside tmux the stream carries tmux's
    // own switch (on from its start, whatever the program inside asked), so the pane's flag is queried from tmux.
    if (session.info.tmux) this.askPasteFlag(session);
    else if (session.modeCarry !== '' || data.includes('\u001b')) {
      const scan = session.modeCarry + data;
      for (const mode of scan.matchAll(MODE_RE)) if (mode[1]!.split(';').includes('2004')) session.bracketedPaste = mode[2] === 'h';
      session.modeCarry = MODE_HEAD_RE.exec(scan.slice(-16))?.[0] ?? '';
    }
    const line = lastVisibleLine(data);
    if (line) session.info.lastLine = line;
    const lines = visibleLines(data);
    if (lines.length > 0) {
      session.info.tail = [...session.info.tail, ...lines].slice(-TAIL_LINES);
      if (this.tailWatched && !session.tailTimer) {
        session.tailTimer = setTimeout(() => {
          session.tailTimer = null;
          this.deps.onTail?.(session.info.id, [...session.info.tail], session.info.lastOutputAt);
        }, TAIL_THROTTLE_MS);
      }
    }
    if (wasIdle) this.changed();
  }

  private flush(session: Session): void {
    if (session.flushTimer) clearTimeout(session.flushTimer);
    session.flushTimer = null;
    if (session.outbox.length === 0) return;
    const data = session.outbox;
    session.outbox = '';
    if (session.views.size > 0) this.deps.onData(session.info.id, data, session.printed);
  }

  private tickStatus(): void {
    const now = Date.now();
    for (const session of this.sessions.values()) {
      if (session.info.status !== 'running' || now - session.info.lastOutputAt <= IDLE_AFTER_MS || session.settling) continue;
      // Before the session is reported quiet, find out what went quiet: an AI that has answered, or the shell back at its
      // prompt. The reply strip appears only for the AI.
      session.settling = true;
      void this.identify(session.info.id, true).then(() => {
        session.settling = false;
        // Output may have resumed while ps ran.
        if (session.info.status !== 'running' || Date.now() - session.info.lastOutputAt <= IDLE_AFTER_MS) return;
        session.info.status = 'idle';
        this.changed();
        // The command that ended may have gone to another folder: its card and its Changes follow.
        if (session.info.atPrompt === true) void this.folder(session.info.id);
      });
    }
  }

  /** The Sessions page is open: stream tails (throttled per session). */
  watchTail(on: boolean): void {
    this.tailWatched = on;
  }

  private changed(): void {
    this.deps.onSessionsChanged(this.list());
  }
}
