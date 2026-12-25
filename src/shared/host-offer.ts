// What a host holds that may stand in Mozel (the right sidebar's chooser, components/host-chooser.ts): its projects with
// their conversations, the conversations of no project, and Orca's bots, each with whether it stands here now. Main
// answers with it (`hosts:offer`), and with it again after each choice (`hosts:take`).

import type { AgentHostId } from './agent-hosts.ts';

export interface OfferedChat {
  threadId: string;
  title: string;
  /** When something last happened in it. */
  at: number;
  here: boolean;
  /** Not settled at the host: its project brings it along. */
  open: boolean;
}

interface OfferedProject {
  root: string;
  name: string;
  here: boolean;
  /** Its conversations, the newest first. */
  chats: OfferedChat[];
}

interface OfferedBot {
  id: string;
  name: string;
  kind: 'bot' | 'group';
  here: boolean;
}

export interface HostOffer {
  hostId: AgentHostId;
  name: string;
  /** Why nothing can be read from it now, in words; null when it answered. */
  why: string | null;
  projects: OfferedProject[];
  /** Conversations of no project. */
  loose: OfferedChat[];
  bots: OfferedBot[];
}

/** One choice: a project, a conversation or a bot taken into Mozel, or out of it. Its host is told nothing. */
export type HostTake = { hostId: AgentHostId; on: boolean } & ({ root: string } | { threadId: string } | { bot: string; kind: 'bot' | 'group' });

/** How much of a project stands here: all of what it would bring, a part, or nothing. */
export function standing(project: Pick<OfferedProject, 'here' | 'chats'>): 'all' | 'some' | 'none' {
  if (!project.here) return 'none';
  return project.chats.every((chat) => chat.here || !chat.open) ? 'all' : 'some';
}

/**
 * What the chooser lists for the words typed: a project whose name matches with all its conversations, else those that
 * match. Without words, a project's conversations that are open or stand here (a settled one is found by its words).
 */
export function offerFor(offer: HostOffer, words: string): Pick<HostOffer, 'projects' | 'loose' | 'bots'> {
  const tokens = words.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (...texts: string[]): boolean => tokens.every((token) => texts.some((text) => text.toLowerCase().includes(token)));
  const plain = (chat: OfferedChat): boolean => chat.open || chat.here;
  if (tokens.length === 0) return { projects: offer.projects.map((project) => ({ ...project, chats: project.chats.filter(plain) })), loose: offer.loose.filter(plain), bots: offer.bots };
  return {
    projects: offer.projects.flatMap((project) => {
      if (hit(project.name, project.root)) return [{ ...project, chats: project.chats.filter(plain) }];
      const chats = project.chats.filter((chat) => hit(chat.title, project.name));
      return chats.length > 0 ? [{ ...project, chats }] : [];
    }),
    loose: offer.loose.filter((chat) => hit(chat.title)),
    bots: offer.bots.filter((bot) => hit(bot.name)),
  };
}
