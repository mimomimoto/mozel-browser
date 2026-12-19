// Saved logins and cards at work: a copied password's clipboard, the proof before one is shown or copied (Touch ID),
// filling and saving a page's login, the key's menu, the cards' store; and autofill, the list under a page's login or
// card field (main/autofill.ts). A tab lent to an agent never gets a saved login and never gives one.

import path from 'node:path';
import { clipboard, systemPreferences, powerMonitor, type MenuItemConstructorOptions, Menu, safeStorage, type BaseWindow } from 'electron';
import type { EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { Autofill } from '../autofill.ts';
import { CardStore } from '../cards.ts';
import type { Question, About } from '../../shared/ask.ts';
import { generatePassword, type PasswordStore } from '../passwords.ts';
import { holdsLogins } from '../password-match.ts';
import { SecretClipboard, CLIPBOARD_CLEAR_MS } from '../secret-clipboard.ts';
import { Unlock, lockWithSystem } from '../unlock.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import { sealsNow } from './sealing.ts';
import type { FillView } from '../fill-view.ts';
import { cardBrand, expiryWords } from '../../shared/autofill.ts';
import type { SiteRules } from '../site-rules.ts';
import type { WindowSet, ChromeWindow } from '../window-set.ts';
import type { WindowParts } from './types.ts';
import { roundRect } from './geometry.ts';
import type { AppAsker } from './window-making.ts';

const offerNote = process.platform === 'darwin' ? 'Sealed with your Keychain, kept on this Mac.' : 'Sealed by the system, kept on this computer.';

/** What the logins' tools need from bootstrap. */
export interface LoginToolDeps {
  readonly userData: string;
  readonly uiScale: () => number;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly inWindow: () => { window?: BaseWindow; callback?: () => void };
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly tabs: TabManager;
  readonly passwords: PasswordStore;
  readonly autofill: Autofill | null;
  readonly copyAbout: About;
}

/**
 * The clipboard, the unlock and the fill and save of logins, and the cards' store (loaded by bootstrap).
 */
export function createLoginTools(deps: LoginToolDeps) {
  const { userData, uiScale, state, send, inWindow, confirmed, tabs, passwords } = deps;
  // A copied password leaves the clipboard again: after a minute, and when the app quits.
  const secrets = new SecretClipboard(clipboard, CLIPBOARD_CLEAR_MS);
  const copiedNote = 'Password copied for one minute';
  // Before a password is copied the user proves themselves: Touch ID, in the system's sheet.
  // Where the Mac cannot ask (no sensor at hand), a plain question is asked.
  const unlock = new Unlock({
    canAsk: () => process.platform === 'darwin' && systemPreferences.canPromptTouchID(),
    ask: (reason) => systemPreferences.promptTouchID(reason),
    confirm: (reason, words) =>
      confirmed(
        {
          kind: 'guard',
          raised: 'you',
          icon: 'key',
          title: [words.title],
          detail: [`Mozel is about to ${reason}.`],
          note: 'Touch ID is not at hand on this machine: this question is all that stands before it.',
          remember: null,
          actions: [
            { id: 'cancel', label: 'Cancel', role: 'out' },
            { id: 'copy', label: words.deed, role: 'go' },
          ],
          start: 'out',
        },
        deps.copyAbout,
      ),
  });
  // The proof is about whoever sits there: it ends when the screen locks or the Mac sleeps.
  lockWithSystem(unlock, powerMonitor);
  /** The address of the page a tab shows now (what its view last arrived at); for a tab asleep, what the state remembers. */
  const pageUrlOf = (itemId: string): string => {
    const item = state.getItem(itemId);
    return tabs.contentsFor(itemId)?.getURL() || (item?.kind === 'web' ? item.url : '');
  };
  const fillPassword = async (itemId: string, id?: string): Promise<boolean> => {
    const contents = tabs.contentsFor(itemId);
    if (!contents) return false;
    // Never into a tab lent to an agent: it reads and drives that page (and may run scripts in it).
    if (!holdsLogins(state.webItem(itemId))) {
      send('toast', { message: 'This tab is lent to an agent: no saved password is filled here' });
      return false;
    }
    const candidates = await passwords.forPage(contents.getURL());
    // Asked without naming one (the palette, a key), only a login of this very host is filled.
    const target = id ? candidates.find((c) => c.entry.id === id) : candidates.find((c) => c.exact);
    if (!target) {
      send('toast', { message: passwords.heldBack(contents.getURL()) > 0 ? 'This page is not https: the login saved for its https page is not filled here' : 'No saved login for this page' });
      return false;
    }
    const ok = await passwords.fill(contents, target.entry.id);
    send('toast', { message: ok ? `Filled ${target.entry.username || 'password'}` : 'No login form on this page' });
    return ok;
  };
  /**
   * "Save Password from This Page" (the key's menu, the palette): the login form the user filled in is read here and
   * the password stays here, in this closure, as an offer's does (main/autofill.ts). The question beside the address
   * names the username and the host; only Save keeps it. No renderer is told the password (docs/SECURITY.md, "Passwords").
   */
  const savePasswordFromPage = async (itemId: string): Promise<void> => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'web' || !item.url) {
      send('toast', { message: 'Open the page with the login form first' });
      return;
    }
    // What an agent typed into a tab lent to it is not the user's login (an offer is never made there either).
    if (!holdsLogins(item)) {
      send('toast', { message: 'This tab is lent to an agent: no password is saved from it' });
      return;
    }
    try {
      const contents = tabs.contentsFor(itemId);
      const read = contents ? await passwords.capture(contents) : null;
      if (!read) {
        send('toast', { message: 'Fill in the login form on the page first, then save' });
        return;
      }
      // A password page that names nobody: the name typed on the step before, on the same site, a moment ago.
      const typed = read.username ? null : await deps.autofill?.typedNameFor(itemId, read.host);
      const captured = { ...read, username: typed?.username ?? read.username, account: typed?.account ?? '' };
      // An offer, beside the address of the page it is about: the page stays in use while it is up.
      const save = await confirmed(
        {
          kind: 'offer',
          raised: 'you',
          icon: 'key',
          title: ['Save this password?'],
          detail: [{ site: captured.username || '(no username)' }, ...(captured.account ? [' · account ', { site: captured.account }] : []), ' at ', { site: captured.host }],
          note: offerNote,
          remember: null,
          actions: [
            { id: 'not-now', label: 'Not Now', role: 'out' },
            { id: 'save', label: 'Save', role: 'go' },
          ],
          start: null,
        },
        { at: 'address', itemId },
      );
      if (!save) return;
      await passwords.save(captured.host, captured.username, captured.password, captured.insecure, captured.account);
      send('toast', { message: `Saved password for ${captured.host}` });
    } catch (err) {
      send('toast', { message: err instanceof Error ? err.message : 'Not saved' });
    }
  };
  const showPasswordMenu = async (itemId: string, x: number, y: number): Promise<void> => {
    const candidates = await passwords.forPage(pageUrlOf(itemId));
    // A login kept under another host of the site says so: on hosts that give every customer a name, that is another party.
    const template: MenuItemConstructorOptions[] = candidates.map((c) => ({
      label: `Fill ${c.entry.username || '(no username)'}${c.entry.account ? ` · account ${c.entry.account}` : ''}${c.exact ? '' : ` · saved for ${c.entry.host}`}`,
      click: () => void fillPassword(itemId, c.entry.id),
    }));
    // Said, not hidden: a login saved on https is not offered on a page anyone on the network can rewrite.
    const held = passwords.heldBack(pageUrlOf(itemId));
    if (held > 0) template.push({ label: held === 1 ? 'A saved login is kept for the https page' : `${held} saved logins are kept for the https page`, enabled: false });
    if (template.length) template.push({ type: 'separator' });
    template.push({ label: 'Save Password from This Page', click: () => void savePasswordFromPage(itemId) });
    template.push({
      label: 'Generate a Password (copy)',
      click: () => void secrets.copy(generatePassword()).then(() => send('toast', { message: copiedNote })),
    });
    Menu.buildFromTemplate(template).popup({ ...inWindow(), x: Math.round(x * uiScale()), y: Math.round(y * uiScale()) });
  };

  // Payment cards (main/cards.ts): the number and the name sealed with safeStorage like a password, the
  // security code never kept. The Keychain is opened when a card is first saved or used, never at start.
  const cards = new CardStore({
    file: path.join(userData, 'cards.json'),
    sealer: { available: () => sealsNow(), seal: (plain) => safeStorage.encryptString(plain).toString('base64'), open: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')) },
    onChanged: () => send('card:changed', { count: cards.count() }),
  });

  return { secrets, copiedNote, unlock, pageUrlOf, fillPassword, savePasswordFromPage, showPasswordMenu, cards };
}

/** What autofill needs from bootstrap. */
export interface AutofillDeps {
  readonly state: AppState;
  readonly windows: WindowSet<WindowParts>;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly asker: AppAsker;
  readonly tabs: TabManager;
  readonly siteRules: SiteRules;
  readonly passwords: PasswordStore;
  readonly unlock: Unlock;
  readonly cards: CardStore;
  autofill: Autofill | null;
  copyAbout: About;
  fillUp: FillView | null;
}

/**
 * Makes autofill (`deps.autofill`) and lets it watch the web tabs there are.
 */
export function wireAutofill(deps: AutofillDeps) {
  const { state, windows, cur, send, asker, tabs, siteRules, passwords, unlock, cards } = deps;
  /** The offer that is up for a tab (one at a time per tab), and when it came on screen. */
  const autofillOffers = new Map<string, { id: string; shownAt: number; timer: NodeJS.Timeout | null }>();
  /** An offer goes by itself after this long; and when the user goes on in its tab this long after it came. */
  const OFFER_MS = 30_000;
  const OFFER_SETTLE_MS = 1_500;
  const offer = (itemId: string, question: Question): Promise<string | null> => {
    const id = `autofill-${itemId}`;
    const held = { id, shownAt: 0, timer: null as NodeJS.Timeout | null };
    autofillOffers.set(itemId, held);
    const asked = asker.ask(question, { at: 'address', itemId }, {
      id,
      onShown: () => {
        held.shownAt = Date.now();
        held.timer = setTimeout(() => asker.cancel(id), OFFER_MS);
      },
    });
    return asked.then((answer) => {
      if (held.timer) clearTimeout(held.timer);
      if (autofillOffers.get(itemId) === held) autofillOffers.delete(itemId);
      return answer?.action ?? null;
    });
  };
  deps.autofill = new Autofill({
    allowed: (itemId) => holdsLogins(state.webItem(itemId)),
    siteOf: (host) => siteRules.siteOf(host),
    isPrivate: (itemId) => state.isPrivateItem(itemId),
    viewBounds: (itemId) => tabs.shown().find((shown) => shown.itemId === itemId)?.bounds ?? null,
    logins: { forPage: (url) => passwords.forPage(url), savedFor: (host) => passwords.savedFor(host), isNever: (host) => passwords.isNever(host), reveal: (id) => passwords.reveal(id) },
    cards: { list: () => cards.list(), opened: () => cards.opened(), reveal: (id) => cards.reveal(id) },
    offerLogin: (itemId, login) => {
      // The username is shown, the password never: eight dots whatever its length.
      const question: Question = {
        kind: 'offer',
        raised: 'page',
        icon: 'key',
        // Naming: the same password is kept for this host without a name, and this sign-in gave one.
        title: login.naming ? ['Save the username for ', { site: login.host }, '?'] : login.update ? ['Update password for ', { site: login.host }, '?'] : ['Save password for ', { site: login.host }, '?'],
        detail: [{ site: login.username || '(no username)' }, ...(login.account ? [' · account ', { site: login.account }] : []), ' · ••••••••'],
        note: offerNote,
        remember: null,
        actions: login.update
          ? [
              { id: 'not-now', label: 'Not Now', role: 'out' },
              { id: 'update', label: 'Update', role: 'go' },
            ]
          : [
              { id: 'never', label: 'Never for This Site', role: 'other' },
              { id: 'not-now', label: 'Not Now', role: 'out' },
              { id: 'save', label: 'Save', role: 'go' },
            ],
        start: null,
      };
      void offer(itemId, question).then(async (action) => {
        try {
          if (action === 'save') {
            await passwords.save(login.host, login.username, login.password, false, login.account);
            send('toast', { message: `Saved password for ${login.host}` });
          } else if (action === 'update' && login.update) {
            await passwords.update(login.update, login.username, login.password, login.account);
            send('toast', { message: login.naming ? `Saved the username for ${login.host}` : `Updated password for ${login.host}` });
          } else if (action === 'never') {
            await passwords.setNever(login.host, true);
            send('toast', { message: `Mozel won’t offer to save passwords for ${login.host}` });
          }
        } catch (err) {
          send('toast', { message: err instanceof Error ? err.message : 'Not saved' });
        }
      });
    },
    offerCard: (itemId, card) => {
      const brand = cardBrand(card.card.number);
      const named = `${brand} •••• ${card.card.number.slice(-4)}`;
      const expiry = expiryWords(card.card.expMonth, card.card.expYear);
      const question: Question = {
        kind: 'offer',
        raised: 'page',
        icon: 'card',
        title: [card.update ? 'Update this card?' : 'Save this card?'],
        detail: [{ site: named }, ...(expiry ? [` · expires ${expiry}`] : [])],
        note: 'The number is sealed with your Keychain. The security code is never kept.',
        remember: null,
        actions: [
          { id: 'not-now', label: 'Not Now', role: 'out' },
          { id: 'save', label: card.update ? 'Update' : 'Save', role: 'go' },
        ],
        start: null,
      };
      void offer(itemId, question).then(async (action) => {
        if (action !== 'save') return;
        try {
          await cards.save({ number: card.card.number, name: card.card.name, expMonth: card.card.expMonth, expYear: card.card.expYear }, card.update ?? undefined);
          send('toast', { message: `Saved ${named}` });
        } catch (err) {
          send('toast', { message: err instanceof Error ? err.message : 'Not saved' });
        }
      });
    },
    proveCard: (card) => {
      // The system's sheet reads "Mozel is trying to <this>."; where it cannot ask, the question stands beside the address.
      const active = state.getActiveItem();
      deps.copyAbout = active?.kind === 'web' ? { at: 'address', itemId: active.id } : { at: 'window' };
      return unlock.request(`fill in the ${card.brand} card ending in ${card.last4}`, { title: 'Fill in the card?', deed: 'Fill In' });
    },
    wentOn: (itemId, how) => {
      const held = autofillOffers.get(itemId);
      if (!held || held.shownAt === 0) return;
      if (how === 'navigate' || Date.now() - held.shownAt > OFFER_SETTLE_MS) asker.cancel(held.id);
    },
    list: {
      show: (show, bounds, itemId) => {
        const chrome = windows.ofItem(itemId) ?? cur();
        const parts = chrome?.parts;
        if (!chrome || !parts) return;
        if (deps.fillUp && deps.fillUp !== parts.fillView) deps.fillUp.hide();
        deps.fillUp = parts.fillView;
        parts.fillView.show(show, roundRect(bounds));
        // Under the questions, above every tab (the palette is a window of its own, above them all).
        if (parts.askView.isUp()) chrome.win.contentView.addChildView(parts.askView.view);
      },
      active: (id, index) => deps.fillUp?.active(id, index),
      hide: () => {
        deps.fillUp?.hide();
        deps.fillUp = null;
      },
      focused: () => deps.fillUp?.isFocused() ?? false,
    },
  });
  for (const item of state.listItems()) {
    const contents = item.kind === 'web' ? tabs.contentsFor(item.id) : null;
    if (contents) deps.autofill.watch(item.id, contents);
  }

  return { autofillOffers };
}
