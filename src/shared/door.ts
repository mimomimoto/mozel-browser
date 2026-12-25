// The door: the one way into Mozel from outside it, on this machine only and closed unless the user opens it
// (Settings › Agents). Through it the agents of T3 Code and Orca speak the Model Context Protocol over HTTP, by Mozel's
// bridge. This file is the rules without I/O: who is let in, the browser tools (the window tools are
// shared/mozel-mcp.ts), and the few protocol messages Mozel answers. Main listens (main/door.ts).

export const MCP_BODY_MAX = 256 * 1024;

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
/** A 1Password secret reference, as its "Copy Secret Reference" gives it: op://vault/item[/section]/field. */
export const OP_REFERENCE = /^op:\/\/[^/\s]+\/[^/\s]+(?:\/[^/\s]+){1,2}$/;
export const SECRET_VALUE_MAX = 10_000;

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
/** The browser tools, for the tabs the user lends: none opens a tab, none reaches a tab not lent. */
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

/**
 * A tool as the protocol lists it; `missing` is what it answers when words it needs were not given (not listed).
 */
export interface McpTool {
  name: string;
  /** A name for people (MCP 2025-06-18 and later); the window tools have one. */
  title?: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, { type: 'string'; description: string } | { type: 'array'; description: string; items: Record<string, unknown> } | Record<string, unknown>>; required?: readonly string[]; additionalProperties: false };
  /** What the tool does to the world, as hints for the client (MCP 2025-03-26 and later); else `DOOR_ANNOTATIONS`. */
  annotations?: McpAnnotations;
  missing?: string;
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
 * The annotations of the tools that do not carry their own (each window tool does). A lent tab's page is the open web
 * (openWorld); pressing, filling and typing there may send a form (destructive).
 */
const DOOR_ANNOTATIONS: Readonly<Record<string, McpAnnotations>> = {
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
  browser_console: looks(true),
  browser_network: looks(true),
  browser_evaluate: acts(true, false, true),
};

/** The tools one caller is offered, and what calling one does: its words, or an error whose message is the tool's answer. */
export interface McpToolSet {
  tools: readonly McpTool[];
  call: (name: string, args: Record<string, string>) => Promise<McpAnswer>;
  /** What the server tells the client in the handshake (MCP `instructions`): what Mozel is and how its tools behave. */
  instructions?: string;
  /**
   * What the caller may read as resources: listed, and read whole by their address. `read` answers the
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

type Rpc = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string; data?: unknown } };

/** browser_fill's fields: `fields` (a list of { ref, value }, as its JSON text), or one `ref` with its `value`; or why not. */
function fillFields(args: Record<string, string>): Array<{ ref: string; value: string }> | string {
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

/**
 * The versions of the Model Context Protocol the door speaks, newest first, as offered in the handshake (`initialize`).
 * The stateless revision 2026-07-28 is not spoken: a client that asks for it is answered 400 with the versions here.
 */
export const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;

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
      // The client's version when the door speaks it; else the newest the door speaks, and the client decides whether to go
      // on. Resources are declared only where the caller is offered some, instructions only where there are some.
      return ok({
        protocolVersion: (MCP_VERSIONS as readonly unknown[]).includes(params['protocolVersion']) ? params['protocolVersion'] : MCP_VERSIONS[0],
        capabilities: set.resources ? { tools: {}, resources: {} } : { tools: {} },
        serverInfo: { name: 'mozel', title: 'Mozel', version: '1' },
        ...(set.instructions ? { instructions: set.instructions } : {}),
      });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: set.tools.map(({ missing: _missing, ...listed }) => ({ ...listed, ...(listed.annotations || !DOOR_ANNOTATIONS[listed.name] ? {} : { annotations: DOOR_ANNOTATIONS[listed.name] }) })) });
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
      // A list the tool names (a form's fields) goes on as its JSON text, for the tool to read strictly.
      for (const [key, schema] of Object.entries(tool.inputSchema.properties)) {
        if (typeof given[key] === 'string') args[key] = given[key];
        else if (schema['type'] === 'array' && Array.isArray(given[key])) args[key] = JSON.stringify(given[key]);
        // A yes or no, and a number, as their words: the tools read 'true' and '1280', and some clients send words anyway.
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
