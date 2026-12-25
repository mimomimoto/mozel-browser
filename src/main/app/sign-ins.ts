// A conversation's kept sign-ins (main/kept-sign-ins.ts): the profile of its lent tabs kept on disk, turned on and off,
// and wiped.

import type { EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { destroyQuestion, type Question, type About } from '../../shared/ask.ts';
import type { KeptThreads } from '../agent/kept-threads.ts';
import type { KeptSignIns } from '../kept-sign-ins.ts';
import { agentSession } from '../sessions.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';

/** What keeping sign-ins needs from bootstrap. */
interface SignInKeepingDeps {
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly keptSignIns: KeptSignIns;
  readonly tabs: TabManager;
  readonly agents: KeptThreads;
}

/**
 * Turning a conversation's kept sign-ins on and off.
 */
export function createSignInKeeping(deps: SignInKeepingDeps) {
  const { state, send, hosts, confirmed, keptSignIns } = deps;
  const empty = async (profile: Electron.Session): Promise<void> => {
    await profile.clearStorageData().catch(() => undefined);
    await profile.clearCache().catch(() => undefined);
    await profile.clearAuthCache().catch(() => undefined);
  };
  /**
   * A conversation's kept sign-ins wiped (turned off after the question, or the conversation deleted): its tabs go to a
   * profile in memory first (they load again, signed out), then the kept profile is emptied (cookies, storage, cache)
   * and its folder removed (and again at the next start). Nothing is asked here.
   */
  const wipeSignIns = async (threadId: string): Promise<void> => {
    if (!keptSignIns.partitionOf(threadId)) return;
    // The one in memory still has the sign-ins made before they were kept (they were copied): the tabs would come back
    // to them.
    await empty(agentSession(threadId));
    const name = await keptSignIns.forget(threadId);
    if (!name) return;
    deps.tabs.onStateChanged();
    await empty(agentSession(threadId, name));
    await keptSignIns.removeFolder(name);
    send('agent:kept-sign-ins', keptSignIns.list());
  };
  /**
   * Keep Sign-ins for a conversation, on or off. On: a profile on disk of its own, with the cookies its tabs have now
   * (what a site keeps in its own storage starts anew), its tabs moved there. Off: asked first, then wiped. Never for a
   * conversation in a private space. What it is after the call.
   */
  const setKeepSignIns = async (threadId: string, on: boolean): Promise<{ keep: boolean }> => {
    if (!deps.agents.thread(threadId) && !hosts.of(threadId)) throw new Error('That conversation is gone.');
    const had = keptSignIns.partitionOf(threadId);
    if (on) {
      if (had) return { keep: true };
      const own = state.findAgentItem(threadId);
      if (own && state.isPrivateItem(own.id)) throw new Error('A conversation in a private space keeps nothing.');
      const name = await keptSignIns.keep(threadId);
      const to = agentSession(threadId, name);
      for (const cookie of await agentSession(threadId).cookies.get({})) {
        const host = cookie.domain?.replace(/^\./, '') ?? '';
        if (host === '') continue;
        await to.cookies
          .set({
            url: `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path ?? '/'}`,
            name: cookie.name,
            value: cookie.value,
            ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
            path: cookie.path ?? '/',
            secure: cookie.secure ?? false,
            httpOnly: cookie.httpOnly ?? false,
            ...(cookie.expirationDate !== undefined ? { expirationDate: cookie.expirationDate } : {}),
            ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
          })
          .catch(() => undefined);
      }
      await to.cookies.flushStore().catch(() => undefined);
      deps.tabs.onStateChanged();
      send('agent:kept-sign-ins', keptSignIns.list());
      return { keep: true };
    }
    if (!had) return { keep: false };
    const title = hosts.of(threadId)?.line(threadId)?.title ?? deps.agents.thread(threadId)?.title ?? null;
    const yes = await confirmed(
      destroyQuestion({
        icon: 'key',
        title: 'Sign out of the sites this conversation’s tabs used?',
        detail: `What ${title ? `“${title.slice(0, 80)}”’s` : 'its'} tabs kept on this Mac is deleted: sign-ins, sites’ storage, cache. From now on they keep nothing after Mozel quits.`,
        deed: 'Sign Out',
      }),
      { at: 'window' },
    );
    if (!yes) return { keep: true };
    await wipeSignIns(threadId);
    return { keep: false };
  };

  return { wipeSignIns, setKeepSignIns };
}
