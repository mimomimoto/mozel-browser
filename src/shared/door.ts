// The door: the one way into Mozel from outside it, on this machine only and closed unless the
// user opens it (Settings › Agents). Through it an agent speaks the Model Context Protocol over
// HTTP: the agents of T3 Code and Orca through Mozel's bridge, and an agent that Mozel itself
// started. This file is the rules without I/O: who is let in, and the few messages of the
// protocol Mozel answers. Main listens (main/door.ts).
//
// What comes through the door is data from outside: it never decides what an agent may do. A
// task started through it always asks first.

export const MCP_BODY_MAX = 256 * 1024;
/** How many tasks one conversation may ask for in an hour. */
export const ASKED_TASKS_MAX = 5;

/**
 * The eight 16-bit groups of an IPv6 address as a URL writes it (no brackets; an IPv4 address at its end allowed);
 * null when it is none.
 */
function ipv6Groups(text: string): number[] | null {
  let address = text.toLowerCase();
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  if (v4) {
    const bytes = v4.slice(1).map(Number);
    if (bytes.some((byte) => byte > 255)) return null;
    address = `${address.slice(0, v4.index)}${((bytes[0]! << 8) | bytes[1]!).toString(16)}:${((bytes[2]! << 8) | bytes[3]!).toString(16)}`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const groups = (half: string): number[] => (half === '' ? [] : half.split(':').map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : Number.NaN)));
  const head = groups(halves[0]!);
  const tail = halves.length === 2 ? groups(halves[1]!) : [];
  if ([...head, ...tail].some(Number.isNaN)) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const zeros = 8 - head.length - tail.length;
  return zeros < 1 ? null : [...head, ...new Array<number>(zeros).fill(0), ...tail];
}

/** An IPv4 address that reaches this machine's loopback: 127.0.0.0/8, and 0.0.0.0 (which connects here). */
const loopbackV4 = (a: number, b: number, c: number, d: number): boolean => a === 127 || (a === 0 && b === 0 && c === 0 && d === 0);

/**
 * Whether a URL's host names this machine's loopback, in any of the ways a browser lets it be written (measured in
 * Electron 45: each of these reached a server on 127.0.0.1): `localhost` and every name under it, with or without the
 * closing dot; 127.0.0.0/8 and 0.0.0.0; `::1` and `::`; and IPv4 loopback written as IPv6 (`::ffff:7f00:1`).
 */
export function thisMachine(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number) as [number, number, number, number];
    return [a, b, c, d].every((byte) => byte <= 255) && loopbackV4(a, b, c, d);
  }
  if (!host.includes(':')) return false;
  const g = ipv6Groups(host);
  if (!g) return false;
  if (g.slice(0, 7).every((group) => group === 0)) return g[7] === 0 || g[7] === 1;
  // IPv4-mapped (::ffff:a.b.c.d) and the older IPv4-compatible form (::a.b.c.d).
  if (g.slice(0, 5).every((group) => group === 0) && (g[5] === 0xffff || g[5] === 0)) return loopbackV4(g[6]! >> 8, g[6]! & 0xff, g[7]! >> 8, g[7]! & 0xff);
  return false;
}

/**
 * The door's second guard, for every request of the web sessions: one to this machine
 * at the door's port is not sent at all, whatever name it gives this machine, while the door is open (`port`; null
 * while it is closed: nothing is held then). The door refuses such a request itself (`fromBrowser`); this keeps it
 * from reaching the door at all. No request is let through: the door has no address a browser may open.
 */
export function refusedForDoor(url: string, port: number | null): boolean {
  if (port === null) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const secure = parsed.protocol === 'https:' || parsed.protocol === 'wss:';
  if (!secure && parsed.protocol !== 'http:' && parsed.protocol !== 'ws:') return false;
  const given = parsed.port === '' ? (secure ? 443 : 80) : Number(parsed.port);
  return given === port && thisMachine(parsed.hostname);
}

/**
 * A request that a web page made (any page, in any browser on this machine) says so in headers a
 * page cannot leave out or forge: where it comes from (`Origin`) and how that relates to where it
 * goes (`Sec-Fetch-Site`). No page is let through the door: the address of a hook may leak into
 * one, and a page must not be able to start an agent. (`Sec-Fetch-Mode` alone says nothing: a
 * program that fetches the way a page does, as Node's own `fetch`, sends it too.)
 */
export function fromBrowser(headers: Record<string, string | string[] | undefined>): boolean {
  return headers['origin'] !== undefined || headers['sec-fetch-site'] !== undefined;
}

// ----- the Model Context Protocol, as much of it as two tools need ---------------------------------

/** What Mozel offers an agent it started: to have another task started beside its own, and to see what tasks its project has. */
export const MCP_TOOLS: readonly McpTool[] = [
  {
    name: 'start_task',
    description:
      'Start another task in this project, in Mozel: a conversation of its own with an agent, in a worktree of its own where the project is a repository. Its branch starts from your branch as you last committed it (what you have not committed is not in it: commit first what it needs) and is merged back into your branch. It asks the user before it changes anything. Use it for work that can go on beside yours; say in the prompt everything the other agent needs, it knows nothing of this conversation.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What the other agent should do, in full.' },
        model: { type: 'string', description: 'Optional: a model the user named in this conversation with @, exactly as it is written there (model:<agent>/<model>). The task is given to that agent with that model. Only a model the user named is taken.' },
        project: { type: 'string', description: 'Optional, for a resident only: one of the projects open in Mozel, by its folder (your standing words list them). The task works there, in a worktree of its own.' },
        independent: { type: 'string', description: 'Optional: "yes" for work that does not build on yours (a separate fix): its branch starts from the project\'s base branch and goes there, not into yours.' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    missing: 'A task needs a prompt: say what the other agent should do.',
  },
  {
    name: 'run_workflow',
    description:
      'Run a workflow in this project: phases of tasks, one phase after the other. The tasks of a phase run at once, each a task of its own in Mozel (in a worktree of its own where the project is a repository) that asks the user before it changes anything; a phase begins when every task of the one before has ended its turn, and each of its tasks is given what those said. Mozel first asks the user to run it. When it ends (or the user says no, or stops it), Mozel tells you here what each task said. Use it for work that splits into parts that can go on at once and then a part that brings them together; say in each prompt everything its agent needs, as it sees nothing of this conversation. A phase may name the shape of what each of its tasks returns ("shape", a JSON Schema of types, properties, required, items, enum, minimum and maximum, minLength and maxLength, minItems and maxItems; nothing else): its tasks then give a result of that shape, which is checked, handed to the next phase as data, and told to you. At most 4 phases, 6 tasks in a phase, 12 in all.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'What the workflow is for, in a few words.' },
        phases: {
          type: 'array',
          description: 'The phases in their order, each {"title": "…", "shape": {…}, "tasks": [{"title": "…", "prompt": "…", "agent": "…"}]}; "agent" (optional) is the name of a profile, as start_task offers them; "shape" (optional) is the JSON Schema of what each task of the phase returns.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              shape: { type: 'object', description: 'Optional: the shape of what each task of this phase returns, as a JSON Schema of the kinds named above.' },
              tasks: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, prompt: { type: 'string' }, agent: { type: 'string' } }, required: ['title', 'prompt'] } },
            },
            required: ['title', 'tasks'],
          },
        },
      },
      required: ['title', 'phases'],
      additionalProperties: false,
    },
    missing: 'A workflow needs a title and its phases.',
  },
  {
    name: 'list_tasks',
    description: 'List the tasks of this project in Mozel: their ids, what each is called and where it stands (at work, waiting for the user, has changes to read, quiet).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_task',
    description: 'Read where a task of this project stands and the last thing its agent said. A task you started also reports to you by itself when it ends a turn.',
    inputSchema: { type: 'object', properties: { task: { type: 'string', description: 'The task’s id, as list_tasks gives it.' } }, required: ['task'], additionalProperties: false },
    missing: 'Which task: give its id, as list_tasks names it.',
  },
  {
    name: 'read_conversation',
    description: 'Read a conversation of the user’s that they referred to in this one (its address, mozel://conversation/<id>, stands in their message): what was said in it, in order; when it is long the newest is kept. Only conversations the user referred to here.',
    inputSchema: { type: 'object', properties: { conversation: { type: 'string', description: 'The id in its address: mozel://conversation/<id>.' } }, required: ['conversation'], additionalProperties: false },
    missing: 'Which conversation: give the id in its address, mozel://conversation/<id>.',
  },
  {
    name: 'ask_secret',
    description:
      'Ask the user for a secret (a token, a key, a password) in a private card of Mozel’s, never in the chat. The value is not shown in the conversation and not told to you: Mozel writes it to a file only the user’s own programs can read, for 24 hours, and tells you its path. Use it in a command as "$(cat <path>)". Never print it, write it into the project, or send it anywhere but where it is needed. The call waits until the user answers.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'What it is called, as an environment variable would be: capitals, digits and underscores (STRIPE_API_KEY).' },
        why: { type: 'string', description: 'What it is for and where it goes, in one sentence the user reads before giving it.' },
      },
      required: ['name', 'why'],
      additionalProperties: false,
    },
    missing: 'A secret needs a name (such as STRIPE_API_KEY) and why it is needed.',
  },
  {
    name: 'message_task',
    description: 'Say something to a task you started (a question, more to do, a correction). Its agent is told it comes from you, not from the user, and still asks the user before it changes anything.',
    inputSchema: { type: 'object', properties: { task: { type: 'string', description: 'The task’s id, as start_task or list_tasks gives it.' }, text: { type: 'string', description: 'What to say.' } }, required: ['task', 'text'], additionalProperties: false },
    missing: 'A message needs the task’s id and what to say.',
  },
  {
    name: 'stop_task',
    description: 'Stop a task you started where it is: its agent stops what it is doing now. The task stays, with what it did, and the user may go on with it.',
    inputSchema: { type: 'object', properties: { task: { type: 'string', description: 'The task’s id, as start_task or list_tasks gives it.' } }, required: ['task'], additionalProperties: false },
    missing: 'Stopping needs the task’s id.',
  },
];

/** A wake-up an agent sets for itself comes after at least this many minutes, and at most this many (a day). */
export const WAKE_MIN = 1;
export const WAKE_MAX = 24 * 60;
/** "5m", "90 minutes", "2h", or a bare number of minutes: in how many minutes; null outside the bounds. */
export function parseWakeIn(text: string): number | null {
  const m = /^(\d{1,4})\s*(m|mins?|minutes?|h|hrs?|hours?)?$/i.exec(text.trim());
  if (!m) return null;
  const minutes = Number(m[1]) * ((m[2] ?? 'm').toLowerCase().startsWith('h') ? 60 : 1);
  return minutes >= WAKE_MIN && minutes <= WAKE_MAX ? minutes : null;
}

/** How a wake-up's words begin when they come back to the agent (and how one is told among what waits): its time follows. */
export const WAKE_HEAD = '(Your own wake-up, set for';

/** The tool by which an agent asks to be woken in its own conversation later (Claude Code's own wake-ups, for any agent). */
/** A terminal the user lent to the conversation (shared/terminal-lend.ts): what it shows, typing, keys, waiting. */
const terminalArg = { type: 'string' as const, description: 'The terminal’s id, as terminal_list gives it; may be left out when one terminal is lent.' };
const TERMINAL_TOOLS: readonly McpTool[] = [
  {
    name: 'terminal_list',
    description: 'The terminals the user lent you (a shell, a REPL, a dev server, an ssh session): each with its id, its title, its folder and whether a program runs in it. You may read them; typing into one asks the user the first time.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'terminal_open',
    description: 'Open a terminal of your own beside the conversation, in its folder, lent to you (when the user asks you to try something in a terminal, or a program should run where the user can watch it): it stands in the sidebar and beside the conversation, and the user can take it over by typing in it. Says its id. Typing into it asks the user the first time, as with any lent terminal. Four lent terminals at most.',
    inputSchema: { type: 'object', properties: { title: { type: 'string', description: 'A short name for it (optional), such as "dev server".' } }, additionalProperties: false },
  },
  {
    name: 'terminal_read',
    description: 'What a lent terminal shows: its last lines of output as text (colours and cursor moves left out; a full-screen program reads poorly).',
    inputSchema: { type: 'object', properties: { terminal: terminalArg, lines: { type: 'string', description: 'How many lines, the newest last: 60 if left out, 400 at most.' } }, additionalProperties: false },
  },
  {
    name: 'terminal_type',
    description: 'Type into a lent terminal, as a paste where the program takes pastes, and press Enter after it when "enter" is "yes". The first time the user is asked; when the user types there it is theirs until they hand it back. Twenty writes in ten seconds at most.',
    inputSchema: { type: 'object', properties: { terminal: terminalArg, text: { type: 'string', description: 'What to type (4096 characters at most).' }, enter: { type: 'string', description: '"yes" to press Enter after it.' } }, required: ['text'], additionalProperties: false },
  },
  {
    name: 'terminal_key',
    description: 'Press a key in a lent terminal: Enter, Tab, Escape, Backspace, Up, Down, Left, Right, C-c, C-d, C-z or C-l. Asks as terminal_type does.',
    inputSchema: { type: 'object', properties: { terminal: terminalArg, key: { type: 'string', description: 'The key, as named above.' } }, required: ['key'], additionalProperties: false },
  },
  {
    name: 'terminal_wait',
    description: 'Wait for a lent terminal: until its new output holds the text given, or until it has been quiet for a moment, thirty seconds at most; then what it printed meanwhile.',
    inputSchema: { type: 'object', properties: { terminal: terminalArg, text: { type: 'string', description: 'Words to wait for (optional).' }, seconds: { type: 'string', description: 'How long at most: 10 if left out, 30 at most.' } }, additionalProperties: false },
  },
];

/** The tools of a child of a lead (team talk, shared/team.ts): its teammates, and a word to one or all of them. */
const TEAM_TOOLS: readonly McpTool[] = [
  {
    name: 'list_teammates',
    description:
      'The other agents working for the same lead as you (your teammates), each with its id, what it was asked, where it stands and the files it has changed (those you changed too are marked). Says whether your lead lets its agents talk to each other.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'message_teammate',
    description:
      'Say something to a teammate (its id from list_teammates), or to all of them ("all"): when one needs to know what you found or changed (a function whose shape you changed, a file you are both in). It reaches them as another agent’s words, never as the user’s; one that is at work reads it when its turn ends. Only while your lead lets its agents talk; three messages a turn at most. What you found for your lead goes to it by ending your turn, not here.',
    inputSchema: {
      type: 'object',
      properties: { to: { type: 'string', description: 'A teammate’s id, as list_teammates gives it, or "all".' }, text: { type: 'string', description: 'What to say: short, and all it needs.' } },
      required: ['to', 'text'],
      additionalProperties: false,
    },
  },
];

const WAKE_TOOL: McpTool = {
  name: 'wake_me',
  description:
    'Be woken later in this conversation: your words come back to you as a message of your own at that time (while Mozel is open), and you go on from there. For waiting on something slow (a build, a deploy, a reply). The user sees it waiting above their field and may take it away. Three at most.',
  inputSchema: {
    type: 'object',
    properties: { in: { type: 'string', description: 'In how long: 5m, 90m or 2h (a minute to a day).' }, words: { type: 'string', description: 'What you want to be told then: what to check, and why.' } },
    required: ['in', 'words'],
    additionalProperties: false,
  },
};

/** A secret's name, as an environment variable's: capitals, digits, underscores. */
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
/** A 1Password secret reference, as its "Copy Secret Reference" gives it: op://vault/item[/section]/field. */
export const OP_REFERENCE = /^op:\/\/[^/\s]+\/[^/\s]+(?:\/[^/\s]+){1,2}$/;
export const SECRET_WHY_MAX = 300;
export const SECRET_VALUE_MAX = 10_000;
/** How long the file of a secret is kept, and how long a card waits for the user. */
export const SECRET_KEEP_MS = 24 * 60 * 60 * 1000;
export const SECRET_WAIT_MS = 15 * 60 * 1000;
/** How many secrets one conversation may ask for in an hour. */
export const SECRETS_ASKED_MAX = 10;

/** What a tool answers: words, or a picture (PNG, base64) with words. */
export type McpAnswer = string | { text: string; png: string };

/** The tools an agent drives a lent tab with (main/agent-browser.ts): only tabs the user lent to its conversation. */
export interface BrowserTools {
  tabs: () => string;
  /** The whole page, or a part of it: `mode`, `within` a ref, `from` a ref, the lines that hold `find`. */
  snapshot: (tab: string, options?: { mode?: 'full' | 'interactive'; within?: string; from?: string; find?: string }) => Promise<McpAnswer>;
  click: (tab: string, ref: string) => Promise<McpAnswer>;
  /** Rests the pointer on an element (a menu that opens on hover). */
  hover: (tab: string, ref: string) => Promise<McpAnswer>;
  /** One field or several: words, an option of a list, true or false for a box. */
  fill: (tab: string, fields: ReadonlyArray<{ ref: string; value: string }>) => Promise<McpAnswer>;
  type: (tab: string, text: string) => Promise<McpAnswer>;
  press: (tab: string, key: string) => Promise<McpAnswer>;
  navigate: (tab: string, url: string) => Promise<McpAnswer>;
  back: (tab: string) => Promise<McpAnswer>;
  screenshot: (tab: string) => Promise<McpAnswer>;
  wait: (tab: string, text: string) => Promise<McpAnswer>;
  /** How the tab's confirm() is answered from now on ("accept" or "dismiss"). */
  dialog: (tab: string, answer: string) => Promise<McpAnswer>;
  /** The size the page is laid out at (0 and 0: the tab's own). */
  resize: (tab: string, width: number, height: number) => Promise<McpAnswer>;
  /** Files of the conversation's own, given to a file field, after the user allowed it. */
  upload: (tab: string, files: string, ref: string | null) => Promise<McpAnswer>;
  /** What the page said in its console since the tab was lent ("errors": its errors and warnings only). */
  console: (tab: string, level: string) => Promise<McpAnswer>;
  /** Scrolls the page as a wheel would: up, down, left or right, `pages` pages. */
  scroll: (tab: string, direction: string, pages: number) => Promise<McpAnswer>;
  /** The requests the page made since the tab was lent, those whose address or kind holds the filter ("failed": those that failed). */
  network: (tab: string, filter: string) => Promise<McpAnswer>;
  /** An expression run in the page, after the user allowed it, and what it gave. */
  evaluate: (tab: string, expression: string) => Promise<McpAnswer>;
}

const tabArg = { type: 'string', description: 'The tab’s id, as browser_tabs gives it.' } as const;
const refArg = { type: 'string', description: 'The ref of an element, as a snapshot or an action’s answer gives it (e12, or f1e3 in a frame of another site).' } as const;
const browserTool = (name: string, description: string, properties: Record<string, { type: 'string'; description: string }>, required: readonly string[]): McpTool => ({
  name,
  description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
  missing: `“${name}” needs ${required.join(' and ')}.`,
});
/** Paseo's browser tools, for the tabs the user lends: none opens a tab, none reaches a tab not lent. */
export const BROWSER_TOOLS: readonly McpTool[] = [
  { name: 'browser_tabs', description: 'List the tabs lent to you in Mozel: their ids, titles and addresses. Only these can be driven; each is in a profile of its own, without the user’s sign-ins. To work in a site the user named, open it with browser_open where Mozel offers it (the user is asked once); else ask the user to lend a tab.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  {
    name: 'browser_snapshot',
    description:
      'Read a lent tab’s page: all of it, not only what is in view, as lines of what it shows (headings, words, landmarks, dialogs, the site’s own frames and those of other sites, shadow roots), each element you can press or fill with a ref (e12; f1e3 in a frame of another site) and its state (expanded, checked, value, a link’s address). A ref stays the same as long as its element is on the page. Every action answers with what changed, so read the whole page again only when you need to. A very long page is cut in the middle: within, from and find read the rest.',
    inputSchema: {
      type: 'object',
      properties: {
        tab: tabArg,
        mode: { type: 'string', enum: ['full', 'interactive'], description: 'full (the default) or interactive: only what can be pressed or filled, the headings and the landmarks.' },
        within: { type: 'string', description: 'A ref: only that part of the page (a menu, a dialog, a form) and what is in it.' },
        find: { type: 'string', description: 'Words: only the lines that hold them, each under the lines it stands in.' },
        from: { type: 'string', description: 'A ref: the page from that line on (where a long page was cut).' },
      },
      required: ['tab'],
      additionalProperties: false,
    },
    missing: '“browser_snapshot” needs tab.',
  },
  browserTool(
    'browser_click',
    'Press an element of a lent tab by its ref, as the user would: it is scrolled into view, Mozel’s cursor glides to it, and the call waits until the page has settled (a page it led to has loaded). Answers with what changed on the page, or with the page it led to: no snapshot is needed after it. Refused, with what lies in the way and the refs that clear it, when something covers the element (a cookie wall, a dialog) or it is disabled.',
    { tab: tabArg, ref: refArg },
    ['tab', 'ref'],
  ),
  browserTool('browser_hover', 'Rest the pointer on an element of a lent tab by its ref (a menu that opens on hover opens). Answers with what changed.', { tab: tabArg, ref: refArg }, ['tab', 'ref']),
  {
    name: 'browser_fill',
    description:
      'Fill fields of a lent tab’s page: one (ref and value) or several at once (fields), in order. A text field gets the words, replacing what it held ("" clears it); a list (select) the option with those words or that value (several, one a line, for a list that takes several); a checkbox, a radio button or a switch true or false. Answers with what changed. It sends nothing: press the form’s button with browser_click.',
    inputSchema: {
      type: 'object',
      properties: {
        tab: tabArg,
        ref: refArg,
        value: { type: 'string', description: 'What the field of ref gets.' },
        fields: {
          type: 'array',
          description: 'Several fields at once, in order: [{"ref":"e4","value":"Mina"},{"ref":"e7","value":"true"}].',
          items: { type: 'object', properties: { ref: { type: 'string' }, value: { type: 'string' } }, required: ['ref', 'value'] },
          maxItems: 30,
        },
      },
      required: ['tab'],
      additionalProperties: false,
    },
    missing: '“browser_fill” needs tab, and ref with value or fields.',
  },
  browserTool('browser_type', 'Type words where the keyboard is in a lent tab (after a press into a field). Answers with what changed.', { tab: tabArg, text: { type: 'string', description: 'The words.' } }, ['tab', 'text']),
  browserTool(
    'browser_press',
    'Press a key in a lent tab: Enter, Tab, Escape, Backspace, Delete, Space, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Home, End, PageUp, PageDown, or one character. Answers with what changed.',
    { tab: tabArg, key: { type: 'string', description: 'The key.' } },
    ['tab', 'key'],
  ),
  browserTool('browser_navigate', 'Open an http(s) address in a lent tab, wait until it has loaded and settled, and read it: answers with the whole page, as browser_snapshot gives it.', { tab: tabArg, url: { type: 'string', description: 'The address (http or https).' } }, ['tab', 'url']),
  browserTool('browser_back', 'Go back a page in a lent tab and read it (the whole page).', { tab: tabArg }, ['tab']),
  browserTool(
    'browser_scroll',
    'Scroll a lent tab’s page as a wheel would, over its middle: up, down, left or right, a page at a time (pages: 1 if left out, 10 at most). Says where the page stands and what came (a page that loads more as it scrolls). A snapshot holds the whole page whatever is in view: scroll to load more, or to show the user a part, not to read.',
    { tab: tabArg, direction: { type: 'string', description: 'up, down, left or right.' }, pages: { type: 'string', description: 'How many pages (1 to 10). Optional.' } },
    ['tab', 'direction'],
  ),
  browserTool('browser_screenshot', 'A picture of what a lent tab shows now.', { tab: tabArg }, ['tab']),
  browserTool('browser_wait', 'Wait (up to 15 s) until these words are on a lent tab’s page.', { tab: tabArg, text: { type: 'string', description: 'The words to wait for.' } }, ['tab', 'text']),
  browserTool(
    'browser_dialog',
    'How a lent tab’s page has its confirm() answered from now on: “accept” (OK) or “dismiss” (Cancel, as it is at first). Its alerts are always acknowledged. Dialogs never wait in a lent tab: each is answered at once, and told to you with your next tool’s answer.',
    { tab: tabArg, answer: { type: 'string', description: '“accept” or “dismiss”.' } },
    ['tab', 'answer'],
  ),
  browserTool(
    'browser_resize',
    'Lay a lent tab’s page out at a size of yours, as a window of that size would (from 200 × 200 to 3840 × 2160 pixels); 0 and 0 give it the tab’s own size again. Pictures are taken at that size.',
    { tab: tabArg, width: { type: 'string', description: 'The width in pixels.' }, height: { type: 'string', description: 'The height in pixels.' } },
    ['tab', 'width', 'height'],
  ),
  browserTool(
    'browser_upload',
    'Give files to a file field of a lent tab’s page: the field of a ref, or (without one) the file picker the page opened last when you pressed its button (it is held, no dialog shows). Only files of this conversation’s folder or of what the user attached to it, not hidden and not keys or secrets, at most five; the user is asked first, in the conversation.',
    { tab: tabArg, files: { type: 'string', description: 'The files, one a line, as paths in this conversation’s folder (or absolute).' }, ref: { type: 'string', description: 'The ref of a file field, where there is one to name.' } },
    ['tab', 'files'],
  ),
  browserTool(
    'browser_console',
    'What a lent tab’s page said in its console since the tab was lent: its logs, warnings and errors (uncaught ones too), each with its script and line, the newest last.',
    { tab: tabArg, level: { type: 'string', description: '“errors” for its errors and warnings only; leave it out for everything.' } },
    ['tab'],
  ),
  browserTool(
    'browser_network',
    'The requests a lent tab’s page made since the tab was lent: how each ended (its status, or why it failed), its method, kind and time, and its address, the newest last.',
    { tab: tabArg, filter: { type: 'string', description: 'Only those whose address holds these words, or of this kind (xhr, fetch, script, document…); “failed” for those that failed or answered 400 and above.' } },
    ['tab'],
  ),
  browserTool(
    'browser_evaluate',
    'Run a JavaScript expression in a lent tab’s page (its own world, as its scripts run) and get what it gives, as JSON (a promise is waited for, up to 10 s). The user is asked first, with your code, each time.',
    { tab: tabArg, expression: { type: 'string', description: 'The expression: document.title, or an arrow called at once.' } },
    ['tab', 'expression'],
  ),
];

export interface McpTools {
  /** `agent`: a profile the agent chose by name, among those offered; null for its own. */
  /** `model`: one the user named in this conversation with `@` (model:<agent>/<model>): the task goes to that agent with it. */
  startTask: (prompt: string, agent: string | null, model?: string | null, project?: string | null, independent?: boolean) => Promise<string>;
  /** A workflow's plan as sent (its phases as JSON text): the user is asked to run it. */
  runWorkflow?: (title: string, phases: string) => Promise<string>;
  listTasks: () => Promise<string>;
  readTask?: (task: string) => Promise<string>;
  /** Reads a conversation the user referred to in this one (its address in a message of theirs). */
  readConversation?: (conversation: string) => Promise<string>;
  messageTask?: (task: string, text: string) => Promise<string>;
  /** Stops the turn of a task this conversation's agent started. */
  stopTask?: (task: string) => Promise<string>;
  /** Asks the user for a secret in a card; the answer is what the agent is told (never the value). */
  askSecret?: (name: string, why: string) => Promise<string>;
  /** Holds a message of the agent's own for its conversation until a time (a wake-up it set itself); a few at most. */
  wakeMe?: (minutes: number, words: string) => Promise<string>;
  /** Drives the tabs lent to the conversation. */
  browser?: BrowserTools;
  /** A child's teammates (team talk): who they are, and a word to one or all of them. */
  team?: { list: () => Promise<string>; tell: (to: string, text: string) => Promise<string> };
  /** The terminals lent to the conversation (shared/terminal-lend.ts). */
  terminal?: {
    list: () => Promise<string>;
    /** A terminal opened beside the conversation and lent to it; what the agent is told. */
    open: (title: string) => Promise<string>;
    read: (terminal: string, lines: number) => Promise<string>;
    type: (terminal: string, text: string, enter: boolean) => Promise<string>;
    key: (terminal: string, key: string) => Promise<string>;
    wait: (terminal: string, text: string, seconds: number) => Promise<string>;
  };
  /**
   * A workflow's task whose phase asks for a result of a shape: the shape, and what takes the value (as its JSON text);
   * the answer is what the agent is told (taken, or each fault). Only while such a task is at work.
   */
  giveResult?: { shape: Record<string, unknown>; give: (value: string) => Promise<string> };
}

/**
 * A tool as the protocol lists it; `missing` is what it answers when words it needs were not given, and `json` names the
 * arguments handed on as their JSON text whatever they are (a result of a shape); neither is listed.
 */
export interface McpTool {
  name: string;
  /** A name for people (MCP 2025-06-18 and later); the tools of decision 0018 have one. */
  title?: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, { type: 'string'; description: string } | { type: 'array'; description: string; items: Record<string, unknown> } | Record<string, unknown>>; required?: readonly string[]; additionalProperties: false };
  /** What the tool does to the world, as hints for the client (MCP 2025-03-26 and later); else `DOOR_ANNOTATIONS`. */
  annotations?: McpAnnotations;
  missing?: string;
  json?: readonly string[];
}

/** The protocol's tool annotations: hints, never a guard (the door asks the user itself where a tool changes anything). */
export interface McpAnnotations {
  readOnlyHint: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** A resource the door offers (`resources/list`): read whole with `resources/read`. */
export interface McpResource {
  uri: string;
  name: string;
  title: string;
  description: string;
  mimeType: string;
}

const looks = (openWorldHint = false): McpAnnotations => ({ readOnlyHint: true, idempotentHint: true, openWorldHint });
const acts = (destructiveHint: boolean, idempotentHint: boolean, openWorldHint: boolean): McpAnnotations => ({ readOnlyHint: false, destructiveHint, idempotentHint, openWorldHint });
/**
 * The annotations of the tools that were there before decision 0018 (each of its own tools carries them itself). A lent
 * tab's page is the open web (openWorld); pressing, filling and typing there may send a form (destructive).
 */
export const DOOR_ANNOTATIONS: Readonly<Record<string, McpAnnotations>> = {
  start_task: acts(false, false, false),
  run_workflow: acts(false, false, false),
  list_tasks: looks(),
  read_task: looks(),
  read_conversation: looks(),
  ask_secret: acts(false, false, false),
  message_task: acts(false, false, false),
  stop_task: acts(true, true, false),
  terminal_list: looks(),
  terminal_open: acts(false, false, false),
  terminal_read: looks(),
  terminal_type: acts(true, false, true),
  terminal_key: acts(true, false, true),
  terminal_wait: looks(true),
  list_teammates: looks(),
  message_teammate: acts(false, false, false),
  wake_me: acts(false, false, false),
  give_result: acts(false, true, false),
  browser_tabs: looks(),
  browser_snapshot: looks(true),
  browser_click: acts(true, false, true),
  browser_hover: acts(false, true, true),
  browser_fill: acts(true, true, true),
  browser_type: acts(true, false, true),
  browser_press: acts(true, false, true),
  browser_navigate: acts(false, false, true),
  browser_back: acts(false, false, true),
  browser_scroll: acts(false, false, true),
  browser_screenshot: looks(true),
  browser_wait: looks(true),
  browser_dialog: acts(false, true, true),
  browser_resize: acts(false, true, true),
  browser_upload: acts(true, false, true),
  browser_console: looks(true),
  browser_network: looks(true),
  browser_evaluate: acts(true, false, true),
};

/** The tool a workflow's task gives its result with, its input the shape its phase asks for (decision 0009). */
export function giveResultTool(shape: Record<string, unknown>): McpTool {
  return {
    name: 'give_result',
    description:
      'Give the result of this task to the workflow that started it, once, when your work is done: its "value" must have the shape below (the workflow says it in your prompt too). A value that does not have it is answered with each fault by its path; give it again with them put right.',
    inputSchema: { type: 'object', properties: { value: shape }, required: ['value'], additionalProperties: false },
    missing: 'A result needs its "value".',
    json: ['value'],
  };
}

/** The tools one caller is offered, and what calling one does: its words, or an error whose message is the tool's answer. */
export interface McpToolSet {
  tools: readonly McpTool[];
  call: (name: string, args: Record<string, string>) => Promise<McpAnswer>;
  /** What the server tells the client in the handshake (MCP `instructions`): what Mozel is and how its tools behave. */
  instructions?: string;
  /**
   * What the caller may read as resources (decision 0018 D1): listed, and read whole by their address. `read` answers the
   * text, or throws `McpRefusal` (a JSON-RPC error with its own code) where the caller is not let read it.
   */
  resources?: { list: readonly McpResource[]; read: (uri: string) => Promise<string> };
}

/** A refusal of a protocol request that is not a tool's (a resource not found, a caller not let read it): its code and words. */
export class McpRefusal extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
/** MCP's code for a resource that is not there (specification 2025-11-25, Resources › Error handling). */
export const RESOURCE_NOT_FOUND = -32002;
/** A JSON-RPC server error of the door's own: the caller is not let read that (its words say why). */
export const NOT_LET_IN = -32000;

// ----- an agent that Mozel did not start ----------------------------------------------------------

/** How many messages one conversation's agent may say to the tasks it started, in an hour. */
export const MESSAGES_TO_TASKS_MAX = 30;

type Rpc = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string; data?: unknown } };

/** The tools of an agent that Mozel itself started, as a set (reading and speaking only where Mozel gives the means). */
/** A profile as an agent is shown it: its name and when to use it, in the user's words. */
export interface OfferedProfile {
  name: string;
  use: string;
}

/** start_task with the profiles the user described: the agent may name one where it fits better than its own. */
function withProfiles(tool: McpTool, profiles: readonly OfferedProfile[]): McpTool {
  const listed = profiles.map((profile) => `“${profile.name}”: ${profile.use}`).join('; ');
  return {
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...tool.inputSchema.properties,
        agent: { type: 'string', description: `Optional: a profile to give it to, by its name, where one fits the task better than your own agent and model. The user's profiles and when to use each: ${listed}.` },
      },
    },
  };
}

/** browser_fill's fields: `fields` (a list of { ref, value }, as its JSON text), or one `ref` with its `value`; or why not. */
export function fillFields(args: Record<string, string>): Array<{ ref: string; value: string }> | string {
  const one = (args['ref'] ?? '').trim();
  const single = one === '' ? [] : [{ ref: one, value: (args['value'] ?? '').slice(0, 20_000) }];
  if ((args['fields'] ?? '').trim() === '') return single.length > 0 ? single : 'browser_fill needs ref and value, or fields: a list of { "ref", "value" }.';
  let list: unknown;
  try {
    list = JSON.parse(args['fields']!);
  } catch {
    return 'browser_fill’s fields is a list of { "ref", "value" }.';
  }
  if (!Array.isArray(list) || list.length === 0) return 'browser_fill’s fields is a list of { "ref", "value" }.';
  const out: Array<{ ref: string; value: string }> = [...single];
  for (const field of list as unknown[]) {
    const record = field && typeof field === 'object' ? (field as Record<string, unknown>) : {};
    const ref = typeof record['ref'] === 'string' ? record['ref'].trim() : '';
    const raw = record['value'];
    const value = typeof raw === 'string' ? raw : typeof raw === 'boolean' || typeof raw === 'number' ? String(raw) : null;
    if (ref === '' || value === null) return 'Each of browser_fill’s fields needs a ref and a value (words, or true or false).';
    out.push({ ref, value: value.slice(0, 20_000) });
  }
  return out;
}

/** A browser tool's call, on the tools that drive the tabs lent to the caller; null for a name that is none of them. */
export function browserCall(b: BrowserTools, name: string, args: Record<string, string>): Promise<McpAnswer> | null {
  const tab = (args['tab'] ?? '').trim();
  const ref = (args['ref'] ?? '').trim();
  switch (name) {
    case 'browser_tabs':
      return Promise.resolve(b.tabs());
    case 'browser_snapshot': {
      const mode = (args['mode'] ?? '').trim().toLowerCase();
      const word = (key: string, most: number): string => (args[key] ?? '').trim().slice(0, most);
      return b.snapshot(tab, {
        ...(mode === 'interactive' ? { mode: 'interactive' as const } : {}),
        ...(word('within', 20) ? { within: word('within', 20) } : {}),
        ...(word('from', 20) ? { from: word('from', 20) } : {}),
        ...(word('find', 200) ? { find: word('find', 200) } : {}),
      });
    }
    case 'browser_click':
      return b.click(tab, ref);
    case 'browser_hover':
      return b.hover(tab, ref);
    case 'browser_fill': {
      const fields = fillFields(args);
      return typeof fields === 'string' ? Promise.reject(new Error(fields)) : b.fill(tab, fields);
    }
    case 'browser_type':
      return b.type(tab, (args['text'] ?? '').slice(0, 20_000));
    case 'browser_press':
      return b.press(tab, (args['key'] ?? '').trim());
    case 'browser_navigate':
      return b.navigate(tab, (args['url'] ?? '').trim());
    case 'browser_back':
      return b.back(tab);
    case 'browser_scroll': {
      const pages = Number.parseInt((args['pages'] ?? '').trim(), 10);
      return b.scroll(tab, (args['direction'] ?? '').trim().toLowerCase(), Number.isFinite(pages) ? pages : 1);
    }
    case 'browser_screenshot':
      return b.screenshot(tab);
    case 'browser_wait':
      return b.wait(tab, (args['text'] ?? '').slice(0, 2_000));
    case 'browser_dialog':
      return b.dialog(tab, (args['answer'] ?? '').trim().toLowerCase());
    case 'browser_resize': {
      const size = (value: string | undefined): number => (/^\s*\d{1,5}\s*$/.test(value ?? '') ? Number(value) : Number.NaN);
      return b.resize(tab, size(args['width']), size(args['height']));
    }
    case 'browser_upload':
      return b.upload(tab, (args['files'] ?? '').slice(0, 8_000), ref || null);
    case 'browser_console':
      return b.console(tab, (args['level'] ?? '').trim().toLowerCase());
    case 'browser_network':
      return b.network(tab, (args['filter'] ?? '').slice(0, 300));
    case 'browser_evaluate': {
      const expression = (args['expression'] ?? '').trim();
      if (expression === '') return Promise.reject(new Error('browser_evaluate needs an expression.'));
      return b.evaluate(tab, expression.slice(0, 20_000));
    }
  }
  return null;
}

export function ownTools(tools: McpTools, profiles: readonly OfferedProfile[] = []): McpToolSet {
  const offered = MCP_TOOLS.map((tool) => (tool.name === 'start_task' && profiles.length > 0 ? withProfiles(tool, profiles) : tool)).filter((tool) => (tool.name === 'run_workflow' ? tools.runWorkflow !== undefined : tool.name === 'read_task' ? tools.readTask !== undefined : tool.name === 'read_conversation' ? tools.readConversation !== undefined : tool.name === 'message_task' ? tools.messageTask !== undefined : tool.name === 'stop_task' ? tools.stopTask !== undefined : tool.name === 'ask_secret' ? tools.askSecret !== undefined : true));
  // The browser tools, where Mozel gives the means: they act only on tabs the user lent to the conversation.
  if (tools.browser) offered.push(...BROWSER_TOOLS);
  if (tools.wakeMe) offered.push(WAKE_TOOL);
  if (tools.team) offered.push(...TEAM_TOOLS);
  if (tools.terminal) offered.push(...TERMINAL_TOOLS);
  if (tools.giveResult) offered.push(giveResultTool(tools.giveResult.shape));
  return {
    tools: offered,
    call: (name, args) => {
      if (name === 'give_result' && tools.giveResult) return tools.giveResult.give(args['value'] ?? '');
      if (name === 'list_teammates' && tools.team) return tools.team.list();
      if (tools.terminal && name.startsWith('terminal_')) {
        const terminal = (args['terminal'] ?? '').trim();
        const count = (value: string | undefined, fallback: number, most: number): number => {
          const n = Number.parseInt((value ?? '').trim(), 10);
          return Number.isFinite(n) && n > 0 ? Math.min(n, most) : fallback;
        };
        if (name === 'terminal_list') return tools.terminal.list();
        if (name === 'terminal_open') return tools.terminal.open((args['title'] ?? '').replace(/\s+/g, ' ').trim().slice(0, 40));
        if (name === 'terminal_read') return tools.terminal.read(terminal, count(args['lines'], 60, 400));
        if (name === 'terminal_type') {
          const text = args['text'] ?? '';
          if (text === '') return Promise.reject(new Error('What to type is missing.'));
          return tools.terminal.type(terminal, text, /^(yes|true|1)$/i.test((args['enter'] ?? '').trim()));
        }
        if (name === 'terminal_key') return tools.terminal.key(terminal, (args['key'] ?? '').trim());
        if (name === 'terminal_wait') return tools.terminal.wait(terminal, (args['text'] ?? '').trim(), count(args['seconds'], 10, 30));
      }
      if (name === 'message_teammate' && tools.team) {
        const to = (args['to'] ?? '').trim();
        const text = (args['text'] ?? '').trim();
        if (to === '' || text === '') return Promise.reject(new Error('A message needs a teammate’s id (or "all") and what to say.'));
        return tools.team.tell(to, text.slice(0, 2000));
      }
      if (name === 'wake_me' && tools.wakeMe) {
        const minutes = parseWakeIn(args['in'] ?? '');
        const words = (args['words'] ?? '').trim();
        if (minutes === null) return Promise.reject(new Error(`When: ${WAKE_MIN} minute to ${WAKE_MAX / 60} hours, as 5m, 90m or 2h.`));
        if (words === '') return Promise.reject(new Error('A wake-up needs the words you want to be told then.'));
        return tools.wakeMe(minutes, words.slice(0, 4_000));
      }
      if (name === 'start_task') {
        const prompt = (args['prompt'] ?? '').trim();
        if (prompt === '') return Promise.reject(new Error('A task needs a prompt: say what the other agent should do.'));
        return tools.startTask(prompt.slice(0, 20_000), (args['agent'] ?? '').trim().slice(0, 60) || null, (args['model'] ?? '').trim().slice(0, 200) || null, (args['project'] ?? '').trim().slice(0, 4096) || null, /^(yes|true|1)$/i.test((args['independent'] ?? '').trim()));
      }
      if (name === 'read_task' && tools.readTask) return tools.readTask((args['task'] ?? '').trim());
      if (name === 'read_conversation' && tools.readConversation) return tools.readConversation((args['conversation'] ?? '').trim());
      if (name === 'run_workflow' && tools.runWorkflow) return tools.runWorkflow((args['title'] ?? '').trim(), args['phases'] ?? '');
      if (name.startsWith('browser_') && tools.browser) {
        const done = browserCall(tools.browser, name, args);
        if (done) return done;
      }
      if (name === 'ask_secret' && tools.askSecret) {
        const secret = (args['name'] ?? '').trim();
        if (!SECRET_NAME.test(secret)) return Promise.reject(new Error('A secret’s name is capitals, digits and underscores, as an environment variable’s is (STRIPE_API_KEY).'));
        return tools.askSecret(secret, (args['why'] ?? '').trim().replace(/\s+/g, ' ').slice(0, SECRET_WHY_MAX));
      }
      if (name === 'stop_task' && tools.stopTask) return tools.stopTask((args['task'] ?? '').trim());
      if (name === 'message_task' && tools.messageTask) {
        const text = (args['text'] ?? '').trim();
        if (text === '') return Promise.reject(new Error('A message needs the task’s id and what to say.'));
        return tools.messageTask((args['task'] ?? '').trim(), text.slice(0, 20_000));
      }
      return tools.listTasks();
    },
  };
}

/** Words an agent Mozel started says to a task it started: marked as the agent's, not the user's. */
export function parentMessage(from: string, words: string): string {
  return `${words.replace(/\r\n?/g, '\n').trim().slice(0, 20_000)}\n\n(From the conversation “${from.replace(/[“”"\n]/g, '').slice(0, 80)}”, whose agent started this task: these are its words, not the user’s.)`;
}

/**
 * The versions of the Model Context Protocol the door speaks, the newest first: those of the handshake (`initialize`).
 * The stateless revision 2026-07-28 is not spoken yet: a client that asks for it is answered 400 with the versions
 * here, and the clients of today begin with the handshake.
 */
export const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;

/**
 * The answer to one message of the protocol (JSON-RPC 2.0), or null for a message that wants
 * none (a notification). Only what the tools need is spoken: the handshake, a ping, the list of
 * tools and a call of one. A tool that fails says so in its result, as the protocol asks.
 */
export function mcpAnswer(message: unknown, tools: McpTools): Promise<Rpc | null> {
  return mcpReply(message, ownTools(tools));
}

export async function mcpReply(message: unknown, set: McpToolSet): Promise<Rpc | null> {
  const invalid: Rpc = { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  if (!message || typeof message !== 'object' || Array.isArray(message)) return invalid;
  const m = message as Record<string, unknown>;
  if (m['jsonrpc'] !== '2.0') return invalid;
  // An answer of the client's (a result or an error): the door asks nothing, so it is taken and wants none.
  if (m['method'] === undefined && m['id'] !== undefined && ('result' in m || 'error' in m)) return null;
  const id = typeof m['id'] === 'string' || typeof m['id'] === 'number' ? m['id'] : null;
  const method = typeof m['method'] === 'string' ? m['method'] : '';
  // A notification (no id) is taken and not answered; a request's id is a string or a number, never null.
  if (m['id'] === undefined) return null;
  if (id === null || method === '') return invalid;
  const params = m['params'] && typeof m['params'] === 'object' && !Array.isArray(m['params']) ? (m['params'] as Record<string, unknown>) : {};
  const ok = (result: unknown): Rpc => ({ jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize':
      // The client's own version of the protocol is taken up when it names one: nothing here depends on a later one.
      // The client's version when the door speaks it; else the newest it speaks, and the client decides whether to go on.
      // Resources are declared only where the caller is offered some; the instructions only where there are some.
      return ok({
        protocolVersion: (MCP_VERSIONS as readonly unknown[]).includes(params['protocolVersion']) ? params['protocolVersion'] : MCP_VERSIONS[0],
        capabilities: set.resources ? { tools: {}, resources: {} } : { tools: {} },
        serverInfo: { name: 'mozel', title: 'Mozel', version: '1' },
        ...(set.instructions ? { instructions: set.instructions } : {}),
      });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: set.tools.map(({ missing: _missing, json: _json, ...listed }) => ({ ...listed, ...(listed.annotations || !DOOR_ANNOTATIONS[listed.name] ? {} : { annotations: DOOR_ANNOTATIONS[listed.name] }) })) });
    case 'resources/list':
      if (!set.resources) break;
      return ok({ resources: set.resources.list });
    case 'resources/templates/list':
      if (!set.resources) break;
      return ok({ resourceTemplates: [] });
    case 'resources/read': {
      if (!set.resources) break;
      const uri = typeof params['uri'] === 'string' ? params['uri'] : '';
      const resource = set.resources.list.find((candidate) => candidate.uri === uri);
      if (!resource) return { jsonrpc: '2.0', id, error: { code: RESOURCE_NOT_FOUND, message: `Resource not found: ${uri.slice(0, 120)}`, data: { uri: uri.slice(0, 120) } } };
      try {
        return ok({ contents: [{ uri: resource.uri, mimeType: resource.mimeType, text: await set.resources.read(resource.uri) }] });
      } catch (error) {
        return { jsonrpc: '2.0', id, error: { code: error instanceof McpRefusal ? error.code : -32603, message: error instanceof Error ? error.message : String(error) } };
      }
    }
    case 'tools/call': {
      const name = params['name'];
      const given = params['arguments'] && typeof params['arguments'] === 'object' && !Array.isArray(params['arguments']) ? (params['arguments'] as Record<string, unknown>) : {};
      const said = (words: string, isError = false): Rpc => ok({ content: [{ type: 'text', text: words }], ...(isError ? { isError: true } : {}) });
      const tool = set.tools.find((candidate) => candidate.name === name);
      if (!tool) return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${String(name).slice(0, 80)}` } };
      // Only what the tool names, and only words: whatever else was sent is not handed on.
      const args: Record<string, string> = {};
      // A list the tool names (a workflow's phases) goes on as its JSON text, for the tool to read strictly.
      for (const [key, schema] of Object.entries(tool.inputSchema.properties)) {
        // A value of a shape goes on as its JSON text, whatever it is (a word too), for the tool to check strictly.
        if (tool.json?.includes(key)) {
          if (given[key] !== undefined) args[key] = JSON.stringify(given[key]);
        } else if (typeof given[key] === 'string') args[key] = given[key];
        else if (schema['type'] === 'array' && Array.isArray(given[key])) args[key] = JSON.stringify(given[key]);
        // A yes or no, and a number, as their words (the tools read 'true' and '1280'; older clients sent words anyway).
        else if (schema['type'] === 'boolean' && typeof given[key] === 'boolean') args[key] = String(given[key]);
        else if ((schema['type'] === 'integer' || schema['type'] === 'number') && typeof given[key] === 'number' && Number.isFinite(given[key])) args[key] = String(given[key]);
      }
      const missing = (tool.inputSchema.required ?? []).find((key) => (args[key] ?? '').trim() === '');
      if (missing !== undefined) return said(tool.missing ?? `“${tool.name}” needs “${missing}”.`, true);
      try {
        const answer = await set.call(tool.name, args);
        // A picture goes as the protocol's own image content, beside its words.
        if (typeof answer !== 'string') return ok({ content: [{ type: 'text', text: answer.text }, { type: 'image', data: answer.png, mimeType: 'image/png' }] });
        return said(answer);
      } catch (error) {
        return said(error instanceof Error ? error.message : String(error), true);
      }
    }
    default:
      break;
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method.slice(0, 80)}` } };
}
