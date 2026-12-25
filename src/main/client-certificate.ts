// Answers a site's request for a certificate of the user's (shared/client-certificate.ts): a card beside the address of
// the tab that asks, and the certificate the user picks, or none. Electron would hand over the first one in the
// Keychain; security.ts gives none where nobody chooses. A page opens several connections at once and each may ask: one
// card answers them all. Chromium keeps the answer for the site until Mozel quits (a private space's until it closes).

import type { Certificate, WebContents } from 'electron';
import type { About, Answer, Question } from '../shared/ask.ts';
import { certificateQuestion, chosenCertificate } from '../shared/client-certificate.ts';

export type CertificateChooser = (contents: WebContents, host: string, certificates: Certificate[], answer: (certificate?: Certificate) => void) => void;

interface CertificateDeps {
  itemIdFor: (contents: WebContents) => string | null;
  ask: (question: Question, about: About, options: { id: string }) => Promise<Answer | null>;
  cancel: (id: string) => void;
}

export function certificateChooser(deps: CertificateDeps): CertificateChooser {
  /** The cards that are up, by tab and site: who else waits for the same answer. */
  const waiting = new Map<string, Array<(fingerprint: string | null) => void>>();
  return (contents, host, certificates, answer) => {
    const itemId = contents.isDestroyed() ? null : deps.itemIdFor(contents);
    if (itemId === null || certificates.length === 0) return answer();
    const key = `${contents.id} ${host}`;
    const settle = (fingerprint: string | null): void => {
      const chosen = fingerprint === null ? undefined : certificates.find((one) => one.fingerprint === fingerprint);
      if (chosen) answer(chosen);
      else answer();
    };
    const others = waiting.get(key);
    if (others) {
      others.push(settle);
      return;
    }
    const all = [settle];
    waiting.set(key, all);
    const id = `certificate-${contents.id}`;
    // The page may still be on its way when the site asks, so only a tab that closes ends the question.
    const gone = (): void => deps.cancel(id);
    contents.once('destroyed', gone);
    void deps
      .ask(certificateQuestion(host, certificates, Date.now()), { at: 'address', itemId }, { id })
      .catch(() => null)
      .then((said) => {
        waiting.delete(key);
        if (!contents.isDestroyed()) contents.off('destroyed', gone);
        const place = said ? chosenCertificate(said.action, certificates.length) : null;
        for (const one of all) one(place === null ? null : certificates[place]!.fingerprint);
      });
  };
}
