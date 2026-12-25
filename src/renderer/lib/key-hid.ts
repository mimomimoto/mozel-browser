// The chrome page's side of Mozel's own path to a security key (main/key-link.ts). Electron cannot ask for a key's
// PIN, so when Chromium gives up on a request for that reason, main does the request itself (main/fido/), and this page
// is its hands: WebHID is the one way an Electron app reaches a key's FIDO interface (the app starts with
// --disable-hid-blocklist, and only Mozel's own pages are given FIDO devices: main/sessions.ts). The page decides
// nothing: it opens the key main names (or the first one plugged in while main waits), passes main's 64-byte reports
// to it and the key's reports back, says when a key is plugged in or pulled out, and closes it when main is done. It
// never reads what the reports say.

import { api } from './api.ts';

/** The FIDO alliance's HID usage page: a key's FIDO interface (a key may have a keyboard interface beside it). */
const FIDO_USAGE_PAGE = 0xf1d0;
const REPORT_BYTES = 64;

// WebHID is not in TypeScript's DOM library: the few parts used here.
interface HidCollection {
  usagePage: number;
}
interface HidInputReportEvent extends Event {
  reportId: number;
  data: DataView;
}
interface HidDevice extends EventTarget {
  opened: boolean;
  collections: HidCollection[];
  open(): Promise<void>;
  close(): Promise<void>;
  sendReport(reportId: number, data: BufferSource): Promise<void>;
}
interface HidConnectionEvent extends Event {
  device: HidDevice;
}
interface Hid extends EventTarget {
  getDevices(): Promise<HidDevice[]>;
}

const hidOf = (): Hid | null => ((navigator as unknown as { hid?: Hid }).hid ?? null);

interface Link {
  device: HidDevice | null;
  listener: ((event: Event) => void) | null;
  /** Waiting for a key to be plugged in. */
  waiting: boolean;
}
const links = new Map<string, Link>();

const isFido = (device: HidDevice): boolean => device.collections.some((c) => c.usagePage === FIDO_USAGE_PAGE);

function toBase64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function attach(name: string, link: Link, device: HidDevice): Promise<void> {
  try {
    if (!device.opened) await device.open();
  } catch {
    links.delete(name);
    void api.invoke('fido:opened', { link: name, ok: false, reason: 'failed' }).catch(() => undefined);
    return;
  }
  // Main may have closed the link while the device opened.
  if (links.get(name) !== link) return;
  link.device = device;
  link.waiting = false;
  link.listener = (event: Event) => {
    const report = event as HidInputReportEvent;
    if (report.reportId !== 0 || report.data.byteLength !== REPORT_BYTES) return;
    const bytes = new Uint8Array(report.data.buffer, report.data.byteOffset, report.data.byteLength);
    void api.invoke('fido:input', { link: name, data: toBase64url(bytes) }).catch(() => undefined);
  };
  device.addEventListener('inputreport', link.listener);
  void api.invoke('fido:opened', { link: name, ok: true, reason: null }).catch(() => undefined);
}

async function open(name: string, nth: number, wait: boolean): Promise<void> {
  const hid = hidOf();
  if (!hid || links.has(name)) return;
  const link: Link = { device: null, listener: null, waiting: false };
  links.set(name, link);
  const devices = await hid.getDevices().catch(() => [] as HidDevice[]);
  const key = devices.filter(isFido)[nth];
  if (links.get(name) !== link) return;
  if (key) return attach(name, link, key);
  // No key yet: main says "Insert your security key", and the first one plugged in is used.
  if (wait) link.waiting = true;
  else links.delete(name);
  void api.invoke('fido:opened', { link: name, ok: false, reason: 'none' }).catch(() => undefined);
}

function plugged(event: Event): void {
  const device = (event as HidConnectionEvent).device;
  if (!device || !isFido(device)) return;
  for (const [name, link] of links) if (link.waiting) void attach(name, link, device);
  void api.invoke('fido:plugged').catch(() => undefined);
}

function unplugged(event: Event): void {
  const device = (event as HidConnectionEvent).device;
  for (const [name, link] of [...links]) {
    if (link.device !== device) continue;
    links.delete(name);
    void api.invoke('fido:gone', { link: name }).catch(() => undefined);
  }
}

async function write(name: string, data: string): Promise<void> {
  const link = links.get(name);
  const bytes = fromBase64url(data);
  if (!link?.device || !bytes || bytes.length !== REPORT_BYTES) return;
  // A failed write shows in main as a key that does not answer (its own timeout).
  await link.device.sendReport(0, bytes).catch(() => undefined);
}

async function close(name: string): Promise<void> {
  const link = links.get(name);
  if (!link) return;
  links.delete(name);
  const { device, listener } = link;
  if (!device) return;
  if (listener) device.removeEventListener('inputreport', listener);
  // Another link may use the same key.
  if ([...links.values()].some((other) => other.device === device)) return;
  await device.close().catch(() => undefined);
}

/** Starts listening for main's requests; a page without WebHID does nothing. */
export function startKeyHid(): void {
  const hid = hidOf();
  if (!hid) return;
  hid.addEventListener('connect', plugged);
  hid.addEventListener('disconnect', unplugged);
  api.on('fido:open', ({ link, nth, wait }) => void open(link, nth, wait));
  api.on('fido:write', ({ link, data }) => void write(link, data));
  api.on('fido:close', ({ link }) => void close(link));
}
