// Who may use the part of the extension API that comes from electron-chrome-extensions. That package answers on its own
// channels ("crx-msg" and others) and takes the caller's word for which extension it is. Mozel does not: before a
// message reaches the package, the frame or service worker that sent it must belong to that extension. A compromised
// web page process can then ask for nothing, and one extension cannot speak as another. docs/SECURITY.md "Extensions".

const ID = /^[a-p]{32}$/;
/** A native messaging host name, as Chrome accepts one. */
const HOST_NAME = /^[a-z0-9_]+(\.[a-z0-9_]+)*$/;

/** Where a message came from: a frame by its address, or a service worker by its scope. */
interface CrxSender {
  url: string;
}

/** Why a message on one of the package's channels is refused, or null to pass it on. `args` follow the event. */
export function crxRefusal(channel: string, sender: CrxSender, args: readonly unknown[]): string | null {
  // The package's own toolbar element uses this channel. Mozel draws its buttons itself and asks from the main process,
  // so no sender outside has a reason to use it.
  if (channel === 'crx-msg-remote') return 'not from a page';
  if (channel !== 'crx-msg' && channel !== 'crx-add-listener' && channel !== 'crx-remove-listener') return 'an unknown channel';
  const id = args[0];
  if (typeof id !== 'string' || !ID.test(id)) return 'no extension named';
  if (!sender.url.startsWith(`chrome-extension://${id}/`)) return 'not sent by that extension';
  if (typeof args[1] !== 'string' || args[1].length > 100) return 'nothing asked for';
  if (channel === 'crx-msg') {
    // A native host is started by its name: it must be a name, not a path.
    const name = args[1] === 'runtime.connectNative' ? args[3] : args[1] === 'runtime.sendNativeMessage' ? args[2] : undefined;
    if ((args[1] === 'runtime.connectNative' || args[1] === 'runtime.sendNativeMessage') && (typeof name !== 'string' || name.length > 200 || !HOST_NAME.test(name))) return 'not the name of a program';
  }
  return null;
}
