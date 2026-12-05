// Security advisories matched to the projects' own lockfiles, on this Mac (the dashboard's "Advisories in my projects").
// What GitHub sends is read as data:
// each field checked, cut to a length, links kept only on https. No package name of a project leaves the Mac: the newest
// advisories are fetched as they are for everyone, and matched here. Pure; no I/O.

export type Severity = 'critical' | 'high' | 'medium' | 'low';

// ----- versions --------------------------------------------------------------------------------------------------------

interface Version {
  nums: [number, number, number];
  pre: string[];
}

/** "1.2.3", "v1.2.3-beta.1+build": a version npm would name; null for what is none ("latest", a git address). */
export function parseVersion(text: string): Version | null {
  const m = /^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\s*$/.exec(text);
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)], pre: m[4] ? m[4].split('.') : [] };
}

/** Semver's order: numbers first; a pre-release comes before its release; its parts compared number by number, else by text. */
export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i += 1) if (a.nums[i] !== b.nums[i]) return a.nums[i]! - b.nums[i]!;
  if (a.pre.length === 0 || b.pre.length === 0) return (a.pre.length === 0 ? 1 : 0) - (b.pre.length === 0 ? 1 : 0);
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x) ? Number(x) : null;
    const ny = /^\d+$/.test(y) ? Number(y) : null;
    if (nx !== null && ny !== null && nx !== ny) return nx - ny;
    if (nx !== null && ny === null) return -1;
    if (nx === null && ny !== null) return 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * Whether a version lies in a range as GitHub writes it for npm: comparisons joined by commas, all of which hold
 * (">= 2.0.0, < 2.1.4", "<= 3.38.1", "= 1.0.0", a bare "1.0.0"); "||" between such groups. False for what cannot be read.
 */
export function inRange(version: string, range: string): boolean {
  const v = parseVersion(version);
  if (!v || range.trim() === '') return false;
  return range.split('||').some((group) =>
    group.split(',').every((part) => {
      const m = /^\s*(<=|>=|<|>|=)?\s*(\S+)\s*$/.exec(part);
      const bound = m ? parseVersion(m[2]!) : null;
      if (!m || !bound) return false;
      const order = compareVersions(v, bound);
      switch (m[1] ?? '=') {
        case '<':
          return order < 0;
        case '<=':
          return order <= 0;
        case '>':
          return order > 0;
        case '>=':
          return order >= 0;
        default:
          return order === 0;
      }
    }),
  );
}

// ----- lockfiles -------------------------------------------------------------------------------------------------------

/**
 * What an npm lockfile (package-lock.json or npm-shrinkwrap.json, forms 1 to 3) says is installed: each package's name
 * and its versions. Form 2 and 3 list `packages` by path ("node_modules/a/node_modules/b"); form 1 nests `dependencies`.
 * Links and the project itself are left out.
 */
export function lockfilePackages(raw: unknown): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  const add = (name: string, version: unknown): void => {
    if (typeof version !== 'string' || !parseVersion(version) || name === '' || name.length > 214) return;
    const set = found.get(name) ?? new Set<string>();
    set.add(version);
    found.set(name, set);
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return found;
  const lock = raw as Record<string, unknown>;
  const packages = lock['packages'];
  if (packages && typeof packages === 'object' && !Array.isArray(packages)) {
    for (const [where, entry] of Object.entries(packages as Record<string, unknown>)) {
      if (where === '' || !entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      if (e['link'] === true) continue;
      const at = where.lastIndexOf('node_modules/');
      if (at === -1) continue;
      add(typeof e['name'] === 'string' ? e['name'] : where.slice(at + 'node_modules/'.length), e['version']);
    }
    return found;
  }
  const walk = (deps: unknown, depth: number): void => {
    if (!deps || typeof deps !== 'object' || Array.isArray(deps) || depth > 40) return;
    for (const [name, entry] of Object.entries(deps as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      add(name, e['version']);
      walk(e['dependencies'], depth + 1);
    }
  };
  walk(lock['dependencies'], 0);
  return found;
}

// ----- GitHub's advisories ---------------------------------------------------------------------------------------------

export interface Advisory {
  id: string;
  cve: string | null;
  summary: string;
  severity: Severity;
  url: string;
  published: number;
  vulnerable: Array<{ ecosystem: string; name: string; range: string; patched: string | null }>;
}

const SEVERITIES: readonly Severity[] = ['critical', 'high', 'medium', 'low'];
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const https = (value: unknown, host?: string): string | null => {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && (host === undefined || url.hostname === host) ? url.href : null;
  } catch {
    return null;
  }
};

/** GitHub's global advisories (`gh api /advisories`, as it prints them), read as data: an entry missing a field is left out. */
export function advisoriesFrom(raw: unknown): Advisory[] {
  if (!Array.isArray(raw)) return [];
  const out: Advisory[] = [];
  for (const entry of raw.slice(0, 200)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const r = entry as Record<string, unknown>;
    const id = text(r['ghsa_id'], 40);
    const severity = SEVERITIES.find((one) => one === r['severity']) ?? null;
    const url = https(r['html_url'], 'github.com');
    const published = typeof r['published_at'] === 'string' ? Date.parse(r['published_at']) : Number.NaN;
    if (!/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/.test(id) || severity === null || url === null || !Number.isFinite(published)) continue;
    const cve = text(r['cve_id'], 40);
    const vulnerable: Advisory['vulnerable'] = [];
    for (const v of Array.isArray(r['vulnerabilities']) ? r['vulnerabilities'].slice(0, 50) : []) {
      if (!v || typeof v !== 'object') continue;
      const e = v as Record<string, unknown>;
      const pkg = e['package'] && typeof e['package'] === 'object' ? (e['package'] as Record<string, unknown>) : {};
      const name = text(pkg['name'], 214);
      const range = text(e['vulnerable_version_range'], 200);
      // The global list writes the first fixed version as text; a repository's advisory as an object.
      const patchedRaw = e['first_patched_version'];
      const patched = typeof patchedRaw === 'string' ? text(patchedRaw, 60) : patchedRaw && typeof patchedRaw === 'object' ? text((patchedRaw as Record<string, unknown>)['identifier'], 60) : '';
      if (name !== '' && range !== '') vulnerable.push({ ecosystem: text(pkg['ecosystem'], 20), name, range, patched: patched || null });
    }
    out.push({ id, cve: /^CVE-\d{4}-\d{4,}$/.test(cve) ? cve : null, summary: text(r['summary'], 300), severity, url, published, vulnerable });
  }
  return out;
}

/**
 * The advisories as records for a widget's steps (the `program` source `gh advisories`): one a vulnerable package, with
 * the advisory's own fields, so that a `match` step can put them against the lockfiles' packages.
 */
export function advisoryRecords(advisories: readonly Advisory[], ecosystem = 'npm'): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const advisory of advisories)
    for (const vulnerable of advisory.vulnerable) {
      if (vulnerable.ecosystem !== ecosystem) continue;
      out.push({ key: advisory.id, ghsa: advisory.id, cve: advisory.cve, summary: advisory.summary, severity: advisory.severity, package: vulnerable.name, ecosystem: vulnerable.ecosystem, vulnerableRange: vulnerable.range, patched: vulnerable.patched, link: advisory.url, time: new Date(advisory.published).toISOString() });
    }
  return out;
}

/** A lockfile's packages as records (`local.files`, `read: packages`): one a package and version, with its project. */
export function packageRecords(project: string, packages: Map<string, Set<string>>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const [name, versions] of packages) for (const version of versions) out.push({ project, package: name, version });
  return out;
}
