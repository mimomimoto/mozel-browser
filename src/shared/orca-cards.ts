// The cards a bot of Orca's puts into its chat for its owner to act on, read from Orca 1.4.284's
// bundle (read only): a status item of the journal whose `presentation` names the card and whose field of the same name
// carries it (`structured-agent-session-status-block` in its main chunks: `bot-create-offer` with `botCreateOffer`,
// `connector-offer` with `connectorOffer`, `bot-import-plan` with `botImportPlan`, …), drawn in Orca's own chat by
// `NativeChatBotCardSurface`. The proposing bot keeps what was done with each card: `acceptedOffers` (`{ offerId, botId }`,
// a bot created from it) and `offerAnswers` (`{ cardId, dismissed?, sent? }`, the card's item id), so a card reads the same
// on every device. No I/O here: what a card proposes, and whether it is still open, from the card and the bots' records.

import type { HostProposal } from './agent.ts';

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const list = (value: unknown): Rec[] => (Array.isArray(value) ? value.map(rec) : []);

/** A new bot a bot proposes (`orca bot create --offer`): its `botCreateOffer`. */
export interface OrcaBotOffer {
  type: 'bot';
  /** The proposing bot. */
  botId: string;
  offerId: string;
  proposal: { name: string; purpose: string; watches: string; does: string; reports: string; automations: string[]; templateId: string; mascot: string; worktrees: Array<{ id: string; name: string }> };
}
/** An account a bot asks its owner to connect (`connectorOffer`): Slack, Linear, GitHub, Google, a webhook. */
export interface OrcaConnectOffer {
  type: 'connect';
  botId: string;
  source: string;
  workspace: string;
}
/** What a bot would bring over from another app (`botImportPlan`), each part to keep or leave out. */
export interface OrcaImportOffer {
  type: 'import';
  botId: string;
  app: string;
  name: string;
  again: boolean;
  items: Array<{ group: string; what: string; to: string; why: string }>;
}
/** A setup only Orca's own window walks through (`googleSetup`, `composioSetup`): said, and left to Orca. */
export interface OrcaSetupCard {
  type: 'setup';
  botId: string;
  what: string;
}
export type OrcaCard = OrcaBotOffer | OrcaConnectOffer | OrcaImportOffer | OrcaSetupCard;

/** Orca's names of the apps a connector card names (its `connector-place-names`). */
const SOURCE_NAMES: Record<string, string> = { slack: 'Slack', linear: 'Linear', github: 'GitHub', google: 'Google', webhook: 'a webhook' };

/** The card a status body carries, or null (a plain status line, or a card Mozel does not read). */
export function cardOf(body: Rec): OrcaCard | null {
  const offer = rec(body['botCreateOffer']);
  if (str(offer['botId']) && str(offer['offerId']) && str(rec(offer['proposal'])['name'])) {
    const p = rec(offer['proposal']);
    return {
      type: 'bot',
      botId: str(offer['botId']),
      offerId: str(offer['offerId']),
      proposal: {
        name: str(p['name']).slice(0, 64),
        purpose: str(p['purpose']),
        watches: str(p['watches']),
        does: str(p['does']),
        reports: str(p['reports']),
        automations: (Array.isArray(p['automations']) ? (p['automations'] as unknown[]) : []).map(str).filter((one) => one !== ''),
        templateId: str(p['templateId']),
        mascot: str(p['mascot']),
        worktrees: list(p['worktrees'])
          .map((one) => ({ id: str(one['id']), name: str(one['name']) }))
          .filter((one) => one.id !== ''),
      },
    };
  }
  const connect = rec(body['connectorOffer']);
  if (str(connect['botId']) && str(connect['source'])) return { type: 'connect', botId: str(connect['botId']), source: str(connect['source']), workspace: str(connect['workspace']) };
  const plan = rec(body['botImportPlan']);
  if (str(plan['botId']) && Array.isArray(plan['items'])) {
    return { type: 'import', botId: str(plan['botId']), app: str(plan['app']), name: str(plan['name']), again: plan['again'] === true, items: list(plan['items']).map((one) => ({ group: str(one['group']), what: str(one['what']), to: str(one['to']), why: str(one['why']) })) };
  }
  const google = rec(body['googleSetup']);
  if (str(google['botId'])) return { type: 'setup', botId: str(google['botId']), what: 'Google' };
  const composio = rec(body['composioSetup']);
  if (str(composio['botId'])) return { type: 'setup', botId: str(composio['botId']), what: str(rec(composio['app'])['name']) || 'an app' };
  return null;
}

/** What Orca keeps on a proposing bot about its cards (its record of `bots.list`). */
export interface OrcaCardRecord {
  acceptedOffers: Array<{ offerId: string; botId: string }>;
  offerAnswers: Array<{ cardId: string; dismissed: boolean; sent: boolean }>;
}

/** The card part of a bot's record (absent fields: nothing done with any card). */
export function cardRecordOf(raw: unknown): OrcaCardRecord {
  const b = rec(raw);
  return {
    acceptedOffers: list(b['acceptedOffers'])
      .map((one) => ({ offerId: str(one['offerId']), botId: str(one['botId']) }))
      .filter((one) => one.offerId !== ''),
    offerAnswers: list(b['offerAnswers'])
      .map((one) => ({ cardId: str(one['cardId']), dismissed: one['dismissed'] === true, sent: one['sent'] !== undefined && one['sent'] !== null }))
      .filter((one) => one.cardId !== ''),
  };
}

/** What a bot of Orca's is as far as its cards go: its name and what it keeps of them. */
export interface OrcaCardBot {
  id: string;
  name: string;
  agent: string;
  /** Its model and what its chats may do (Orca's `launch.model`, `permissionMode`): a bot made from its card takes them. */
  model?: string | null;
  access?: string | null;
  cards: OrcaCardRecord;
}

/**
 * Where a card stands now. `open`: it waits for its owner. `created`: a bot was made from it (Orca's `acceptedOffers`),
 * `deleted`: and deleted since. `dismissed` / `sent`: answered (Not now, or its action). `gone`: the bot that proposed it
 * is no longer there. `unknown`: the bots were not read yet (nothing is asked until they are).
 */
export type OrcaCardState = { kind: 'open'; nameTaken: boolean } | { kind: 'created'; name: string } | { kind: 'deleted' } | { kind: 'dismissed' } | { kind: 'sent' } | { kind: 'gone' } | { kind: 'unknown' };

export function cardStateOf(card: OrcaCard, cardId: string, bots: ReadonlyArray<OrcaCardBot> | null): OrcaCardState {
  if (bots === null) return { kind: 'unknown' };
  const proposer = bots.find((bot) => bot.id === card.botId);
  if (!proposer) return { kind: 'gone' };
  if (card.type === 'bot') {
    const accepted = proposer.cards.acceptedOffers.find((one) => one.offerId === card.offerId);
    if (accepted) {
      const made = bots.find((bot) => bot.id === accepted.botId);
      return made ? { kind: 'created', name: made.name } : { kind: 'deleted' };
    }
  }
  const answer = proposer.cards.offerAnswers.find((one) => one.cardId === cardId);
  if (answer?.sent) return { kind: 'sent' };
  if (answer?.dismissed) return { kind: 'dismissed' };
  const name = card.type === 'bot' ? card.proposal.name.toLowerCase() : '';
  return { kind: 'open', nameTaken: name !== '' && bots.some((bot) => bot.name.trim().toLowerCase() === name) };
}

/** A sentence's first letter in lower case unless it names something (Orca's own `RM` does the same). */
const lowerFirst = (text: string): string => (/^(Orca|Slack|Linear|GitHub|Google|Gmail)\b/.test(text) ? text : text.charAt(0).toLowerCase() + text.slice(1));
const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/** The groups of an import, in Orca's order, with its words for each (its `Oa`). */
const IMPORT_GROUPS: ReadonlyArray<{ group: string; says: (app: string) => string; choosable: boolean }> = [
  { group: 'comes', says: () => 'Comes over', choosable: true },
  { group: 'changed', says: () => 'Comes over, changed', choosable: true },
  { group: 'already', says: () => 'Already here', choosable: false },
  { group: 'stays', says: (app) => `Stays in ${app || 'the other app'}`, choosable: false },
];

/** The card as Mozel's conversation draws it (shared/agent.ts `HostProposal`), for a card that is open. */
export function proposalOf(card: OrcaCard, proposer: string, state: Extract<OrcaCardState, { kind: 'open' }>): HostProposal {
  if (card.type === 'bot') {
    const p = card.proposal;
    const lines = [p.watches ? sentence(`Watches ${lowerFirst(p.watches)}`) : '', p.does ? sentence(p.does) : '', p.reports ? sentence(`Reports ${lowerFirst(p.reports)}`) : '', ...p.automations.map((one) => sentence(`Runs ${lowerFirst(one)}`))].filter((one) => one !== '');
    return {
      of: 'bot',
      from: proposer,
      title: p.name,
      says: p.purpose,
      lines,
      takesOver: p.worktrees.map((one) => one.name || one.id),
      name: p.name,
      blocked: state.nameTaken ? `A bot named ${p.name} exists already: give this one another name.` : '',
      items: [],
      act: 'Create Bot',
      hostOnly: '',
    };
  }
  if (card.type === 'import') {
    const items = card.items.map((item, index) => ({ index, group: item.group, what: item.what, to: item.to, why: item.why, choosable: IMPORT_GROUPS.find((one) => one.group === item.group)?.choosable ?? false }));
    return {
      of: 'import',
      from: proposer,
      title: card.name || card.app,
      says: card.again ? `From ${card.app}, again` : `From ${card.app}`,
      lines: [],
      takesOver: [],
      name: null,
      blocked: '',
      items: IMPORT_GROUPS.flatMap((g) => items.filter((item) => item.group === g.group).map((item) => ({ ...item, group: g.says(card.app) }))),
      act: 'Import',
      hostOnly: '',
    };
  }
  const what = card.type === 'connect' ? (SOURCE_NAMES[card.source] ?? card.source) : card.what;
  return {
    of: 'connect',
    from: proposer,
    title: card.type === 'connect' ? `Connect ${what}${card.workspace ? ` (${card.workspace})` : ''}` : `Set up ${what}`,
    says: '',
    lines: [],
    takesOver: [],
    name: null,
    blocked: '',
    items: [],
    act: null,
    // An account's sign-in is Orca's alone (docs/SECURITY.md, "Orca's bots": no `accounts-admin` method from Mozel).
    hostOnly: `${what === 'a webhook' ? 'A webhook' : what} is connected in Orca: Mozel never signs in to an account for a bot.`,
  };
}

/** The words Orca's journal line becomes once the card is no longer open (the card itself gone from the turn). */
export function settledWords(card: OrcaCard, proposer: string, state: OrcaCardState): string {
  if (card.type === 'bot') {
    const name = card.proposal.name;
    if (state.kind === 'created') return `${proposer} proposed a new bot: ${state.name} was created`;
    if (state.kind === 'deleted') return `${proposer} proposed a new bot: ${name} was created, then deleted`;
    if (state.kind === 'dismissed') return `${proposer} proposed a new bot, ${name}: not now`;
    if (state.kind === 'gone') return `A bot that is gone proposed a new bot, ${name}`;
    return `${proposer} proposes a new bot: ${name}`;
  }
  if (card.type === 'import') {
    if (state.kind === 'sent') return `${proposer} asked to import from ${card.app}: answered`;
    if (state.kind === 'dismissed') return `${proposer} asked to import from ${card.app}: not now`;
    return `${proposer} asks to import from ${card.app}`;
  }
  const what = card.type === 'connect' ? (SOURCE_NAMES[card.source] ?? card.source) : card.what;
  if (state.kind === 'dismissed' || state.kind === 'sent') return `${proposer} asked to connect ${what}: not now`;
  return `${proposer} asks to connect ${what}`;
}

/** The words an import's answer tells the bot, as Orca's card says them (its `QM`): all of it, or what is left out. */
export function importAnswerWords(card: OrcaImportOffer, leaveOut: ReadonlySet<number>): string {
  const coming = card.items.filter((item, index) => (item.group === 'comes' || item.group === 'changed') && !leaveOut.has(index));
  const left = card.items.filter((_item, index) => leaveOut.has(index));
  return left.length > 0 ? `Import ${coming.length === 1 ? 'it' : 'these'}, but leave out: ${left.map((item) => item.what).join('; ')}.` : 'Import all of it.';
}

/** What Orca's card's Not now tells the bot (its `BOT_OFFER_DISMISS_ANSWER`, the words its create-offer result promised). */
export const ORCA_DISMISS = 'Dismiss';

/**
 * `bots.create`'s fields for a bot made from a card, as Orca's own card builds them (its `NM` with `fromOffer`): the name,
 * the proposing bot's agent, the workspaces it takes over, the seed of its SOUL.md. A template is left out (its packages
 * are Orca's to fetch); the mascot is Orca's to draw. Beyond Orca's card: the proposing bot's model and what its chats may
 * do, so that a bot made from Mozel never runs on a model, or with a leave, nobody chose for it.
 */
export function createFromOfferFields(card: OrcaBotOffer, proposer: Pick<OrcaCardBot, 'agent' | 'model' | 'access'>, name: string): Rec {
  const p = card.proposal;
  const seed: Rec = { purpose: p.purpose, ...(p.watches ? { watches: p.watches } : {}), ...(p.does ? { does: p.does } : {}), ...(p.reports ? { reports: p.reports } : {}), ...(p.automations.length > 0 ? { automations: p.automations } : {}) };
  return { name: name.trim().slice(0, 64), agent: proposer.agent, ...(proposer.model ? { launch: { model: proposer.model } } : {}), permissionMode: proposer.access || 'ask', ...(p.worktrees.length > 0 ? { handOff: p.worktrees } : {}), seed, fromOffer: { botId: card.botId, offerId: card.offerId } };
}
