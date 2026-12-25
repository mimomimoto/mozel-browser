// What Mozel itself does with the requests of the web session, as declarativeNetRequest rules: trackers held back, no
// page at the door, the client hints Electron leaves out, and Electron's own user agent at Google's sign-in. Chromium's
// engine applies them while an extension needs the engine's request path (main/request-path.ts); otherwise the same
// decisions are made in JavaScript (main/blocker.ts, shared/door.ts, shared/browser-identity.ts, shared/own-agent.ts),
// and tests/own-rules.test.ts holds the two to each other. Pure.

import { OWN_AGENT_HOSTS } from './own-agent.ts';

/** The id of the extension that holds the rules (src/own-rules/manifest.json; it comes from the key there). */
export const OWN_RULES_ID = 'ilbgajpkhhogkpkekohbpoadpohoepdh';

type ResourceType = 'main_frame' | 'sub_frame' | 'stylesheet' | 'script' | 'image' | 'font' | 'object' | 'xmlhttprequest' | 'ping' | 'csp_report' | 'media' | 'websocket' | 'webtransport' | 'webbundle' | 'other';

export interface OwnRule {
  id: number;
  priority: number;
  action: { type: 'block' } | { type: 'modifyHeaders'; requestHeaders: Array<{ header: string; operation: 'set'; value: string }> };
  condition: {
    urlFilter?: string;
    regexFilter?: string;
    requestDomains?: string[];
    excludedTopDomains?: string[];
    resourceTypes?: ResourceType[];
    excludedResourceTypes?: ResourceType[];
  };
}

/** Every kind of request. A rule that names none leaves main frames out. */
const EVERY: ResourceType[] = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other'];

/** The rules about trackers have ids from here on: what was held back on a page is counted by them. */
export const TRACKER_RULES_FROM = 1000;

interface OwnRulesInput {
  /** Tracking hosts, and the sites where they are let through; null while trackers are not blocked. */
  trackers: { hosts: readonly string[]; allowed: readonly string[] } | null;
  /** The door's port while it is open. */
  door: number | null;
  /** Electron's own user agent, for Google's sign-in. */
  ownAgent: string;
  /** The client hints headers; null until the engine has said them. */
  hints: Readonly<Record<string, string>> | null;
}

/**
 * This machine by every name `thisMachine` knows (shared/door.ts), in the form Chromium writes addresses in. One rule
 * each: the engine keeps a compiled pattern to 2 KB.
 */
const THIS_MACHINE: readonly string[] = [
  '([^/?#]*\\.)?localhost\\.*',
  '127\\.\\d+\\.\\d+\\.\\d+',
  '0\\.0\\.0\\.0',
  '\\[::(1|(ffff:)?7f..:[0-9a-f]+|ffff:0:0)?\\]',
];

/** The site of a host by the blocker's cheap rule: its last two labels, three under a two-letter second level. */
export function cheapSite(host: string): string {
  const parts = host.split('.');
  const n = parts.length >= 3 && parts[parts.length - 2]!.length <= 3 && parts[parts.length - 1]!.length === 2 ? 3 : 2;
  return parts.slice(-n).join('.');
}

/** Mozel's rules for what holds now, in a fixed order. */
export function ownRules({ trackers, door, ownAgent, hints }: OwnRulesInput): OwnRule[] {
  const rules: OwnRule[] = [];
  const set = (headers: Readonly<Record<string, string>>): OwnRule['action'] => ({ type: 'modifyHeaders', requestHeaders: Object.entries(headers).map(([header, value]) => ({ header, operation: 'set', value })) });
  if (door !== null) THIS_MACHINE.forEach((name, at) => rules.push({ id: 1 + at, priority: 3, action: { type: 'block' }, condition: { regexFilter: `^(http|ws)s?://([^/?#]*@)?${name}:${door}/`, resourceTypes: EVERY } }));
  if (hints && Object.keys(hints).length > 0) {
    // Secure addresses, and this machine over plain http, as Chromium sends hints (`sendsClientHints`).
    for (const [at, urlFilter] of ['|https:', '|wss:'].entries()) rules.push({ id: 10 + at, priority: 1, action: set(hints), condition: { urlFilter, resourceTypes: EVERY } });
    for (const [at, name] of ['([^/?#]*\\.)?localhost', '127\\.\\d+\\.\\d+\\.\\d+', '\\[::1\\]'].entries()) rules.push({ id: 12 + at, priority: 1, action: set(hints), condition: { regexFilter: `^(http|ws)://([^/?#]*@)?${name}(:\\d+)?/`, resourceTypes: EVERY } });
  }
  OWN_AGENT_HOSTS.forEach((host, at) => rules.push({ id: 20 + at, priority: 1, action: set({ 'user-agent': ownAgent }), condition: { urlFilter: `|https://${host}^`, resourceTypes: EVERY } }));
  if (trackers) {
    const sites = new Map<string, string[]>();
    for (const host of trackers.hosts) sites.set(cheapSite(host), [...(sites.get(cheapSite(host)) ?? []), host]);
    [...sites].forEach(([site, hosts], at) =>
      rules.push({
        id: TRACKER_RULES_FROM + at,
        priority: 2,
        action: { type: 'block' },
        // A site's own hosts are no trackers to it. Main frames are never held back, nor WebSockets, as in the blocker.
        condition: { requestDomains: hosts, excludedTopDomains: [...new Set([site, ...trackers.allowed])], excludedResourceTypes: ['main_frame', 'websocket'] },
      }),
    );
  }
  return rules;
}
