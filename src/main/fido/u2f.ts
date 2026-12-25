// The older way a security key signs (U2F, FIDO's "U2F Raw Message Formats" 1.2), for the one thing sites that moved on
// from it still need: an account registered that way belongs to the site's AppID (a URL), not to a relying party id, so
// the newer way (ctap2.ts) does not know it. A page names that AppID beside the accounts it allows (the `appid`
// extension) or excludes (`appidExclude`), and a browser asks the key the older way where the newer one knows none of
// them. There is no PIN in it: such an answer never says that the user was verified.
//
// A message is an APDU inside CTAPHID_MSG. A key that wants a touch says so at once and is asked again: the older way has
// no word for "still waiting". No Electron here.

import { MalformedAnswer } from './ctap2.ts';
import { pause, type CtapDevice, type TransactionOptions } from './ctaphid.ts';

const AUTHENTICATE = 0x02;
/** What is asked of an account: whether the key made it (no touch), or its signature with the user present. */
const CHECK_ONLY = 0x07;
const SIGN = 0x03;

const SW_OK = 0x9000;
/** To a check: the key made it. To a signature: the key waits for a touch. */
const SW_TOUCH = 0x6985;

/** An account's id is given with its length in one byte. */
const LONGEST_ID = 255;
/** How long after "touch me" the key is asked again (Chromium's u2f_sign_operation.cc waits as long). */
const AGAIN_MS = 200;

/** One question about one account: the key's status word and what came before it. */
async function ask(device: CtapDevice, control: number, id: Uint8Array, application: Uint8Array, clientDataHash: Uint8Array, options: TransactionOptions): Promise<{ status: number; body: Uint8Array }> {
  const length = clientDataHash.length + application.length + 1 + id.length;
  // Class, instruction, two parameters, the length in three bytes; two zero bytes at the end: an answer of any length.
  const message = new Uint8Array(7 + length + 2);
  message.set([0x00, AUTHENTICATE, control, 0x00, 0x00, length >> 8, length & 0xff]);
  message.set(clientDataHash, 7);
  message.set(application, 39);
  message[71] = id.length;
  message.set(id, 72);
  const answer = await device.msg(message, options);
  if (answer.length < 2) throw new MalformedAnswer('the security key answered the older way with nothing');
  return { status: (answer[answer.length - 2]! << 8) | answer[answer.length - 1]!, body: answer.subarray(0, -2) };
}

/** The first of these accounts the key made for this AppID (`application`: its SHA-256), without a touch; null for none. */
export async function madeTheOlderWay(device: CtapDevice, ids: Uint8Array[], application: Uint8Array, clientDataHash: Uint8Array, options: TransactionOptions): Promise<Uint8Array | null> {
  for (const id of ids) {
    if (id.length === 0 || id.length > LONGEST_ID) continue;
    if ((await ask(device, CHECK_ONLY, id, application, clientDataHash, options)).status === SW_TOUCH) return id;
  }
  return null;
}

/** The account's signature over the request once the key was touched, with the authenticator data WebAuthn makes of it. */
export async function signTheOlderWay(device: CtapDevice, id: Uint8Array, application: Uint8Array, clientDataHash: Uint8Array, onTouch: () => void, options: TransactionOptions): Promise<{ authData: Uint8Array; signature: Uint8Array }> {
  let told = false;
  for (;;) {
    const { status, body } = await ask(device, SIGN, id, application, clientDataHash, options);
    if (status === SW_OK) {
      // Whether the user was there (one byte) and the counter (four) are what the key signed between the two hashes.
      if (body.length < 6 || body[0] !== 0x01) throw new MalformedAnswer('the security key signed the older way without the user present');
      const authData = new Uint8Array(37);
      authData.set(application, 0);
      authData.set(body.subarray(0, 5), 32);
      return { authData, signature: body.slice(5) };
    }
    if (status !== SW_TOUCH) throw new MalformedAnswer(`the security key did not sign the older way (0x${status.toString(16)})`);
    if (!told) onTouch();
    told = true;
    await pause(AGAIN_MS, options.signal);
  }
}
