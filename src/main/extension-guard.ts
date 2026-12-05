// Who may speak to the part of the extension API that comes from electron-chrome-extensions.
// That package answers on channels of its own ("crx-msg" and others) and takes the caller's
// word for which extension it is. Mozel does not: before a message reaches the package, the
// frame (or service worker) that sent it must be that extension's own. A web page's process
// that has been broken into can then ask it for nothing, and one extension cannot speak as
// another. Pure. docs/SECURITY.md "Extensions".

const ID = /^[a-p]{32}$/;
/** The name of a native messaging host, as Chrome takes one. */
const HOST_NAME = /^[a-z0-9_]+(\.[a-z0-9_]+)*$/;

/** Where a message came from: a frame by its address, or a service worker by its scope. */
export interface CrxSender {
  url: string;
}

/**
 * Why a message on one of the package's channels is not passed on, or null when it is.
 * `args` are the message's own arguments (after the event).
 */
export function crxRefusal(channel: string, sender: CrxSender, args: readonly unknown[]): string | null {
  // The package's own toolbar element speaks on this one. Mozel draws its buttons itself and
  // asks from the main process: nobody outside has a reason to.
  if (channel === 'crx-msg-remote') return 'not from a page';
  if (channel !== 'crx-msg' && channel !== 'crx-add-listener' && channel !== 'crx-remove-listener') return 'an unknown channel';
  const id = args[0];
  if (typeof id !== 'string' || !ID.test(id)) return 'no extension named';
  if (!sender.url.startsWith(`chrome-extension://${id}/`)) return 'not sent by that extension';
  if (typeof args[1] !== 'string' || args[1].length > 100) return 'nothing asked for';
  if (channel === 'crx-msg') {
    // A program on this computer is started by its name: the name is one, not a path.
    const name = args[1] === 'runtime.connectNative' ? args[3] : args[1] === 'runtime.sendNativeMessage' ? args[2] : undefined;
    if ((args[1] === 'runtime.connectNative' || args[1] === 'runtime.sendNativeMessage') && (typeof name !== 'string' || name.length > 200 || !HOST_NAME.test(name))) return 'not the name of a program';
  }
  return null;
}
