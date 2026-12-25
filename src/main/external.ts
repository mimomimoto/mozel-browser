// Links handed to Mozel by the system (as default browser: `open-url` on macOS, argv on a second instance) are queued
// here until the app is ready to open them.

const pending: string[] = [];
let handler: ((url: string) => void) | null = null;
let came = false;

/** Only web addresses come in; anything else is dropped before it reaches the app. */
export function isExternalUrl(value: string): boolean {
  return /^https?:\/\/\S+$/i.test(value);
}

export function pushExternalUrl(url: string): void {
  if (!isExternalUrl(url)) return;
  came = true;
  if (handler) handler(url);
  else pending.push(url);
}

/** Whether a link came in this run, opened by now or not. */
export function externalUrlCame(): boolean {
  return came;
}

export function setExternalUrlHandler(fn: (url: string) => void): void {
  handler = fn;
  for (const url of pending.splice(0)) fn(url);
}

/** The URLs in a command line (a second instance launched by the system with a link). */
export function urlsInArgv(argv: string[]): string[] {
  return argv.filter(isExternalUrl);
}
