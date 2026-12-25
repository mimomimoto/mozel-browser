// The stand-in for Orca's runtime (orca-fake.mjs), as the tests see it.
export interface FakeOrca {
  port: number;
  endpoint: string;
  projectRoot: string;
  repoId: string;
  worktreeId: string;
  sessionIds: { a: string; b: string };
  commands: Array<{ method: string; params: unknown; deviceId: string | null }>;
  /** Every repository Orca lists now (its first, then those added through `repo.add`). */
  repos(): Array<{ id: string; path: string; displayName: string; kind: string }>;
  /** Orca's rate limits from now on, merged by provider (`accounts.list`'s `rateLimits`). */
  setRateLimits(next: Record<string, unknown>): void;
  /** An access link as Orca's "This computer" choice makes it; another reach or address makes one Mozel must refuse. */
  accessLink(reach?: 'this-computer' | 'network', address?: string): string;
  devices(): Array<{ deviceId: string; revoked: boolean; reach: string; seen: boolean }>;
  revoke(deviceId: string): void;
  nextRun(script: { kind: 'answer' | 'story' | 'approval' | 'question' | 'plan' | 'fail'; text?: string; file?: string; content?: string; plan?: string; outcome?: string } | { kind: 'cards'; text?: string; cards: Array<{ presentation: string; field: string; value: Record<string, unknown>; text: string; command?: string; result?: string }> }): void;
  nextAnswer(text: string): void;
  /** Every turn begins this long after its message is journalled (its submission pending meanwhile). */
  turnsStartAfter(ms: number): void;
  /** Orca answers every send late from now on; the function returned lets the held ones go. */
  holdSends(): () => void;
  /** The next send is refused in Orca's words (after any hold). */
  refuseNextSend(code?: string, reason?: string): void;
  typedInOrca(sessionId: string, text: string, script?: { kind: 'answer' | 'story'; text?: string }): Promise<unknown>;
  /**
   * A message of Orca's own window with more than words (its blocks, `command`, `skills`); `gaps` runs a turn with the
   * rest of what Orca's chat shows (retries, a to-do list, an edit and its diff, a failed command, a picture).
   */
  sentInOrca(sessionId: string, text: string, extra: Record<string, unknown>, script?: { kind: 'answer' | 'gaps'; text?: string; picture?: string }): Promise<unknown>;
  /** The files uploads committed to Orca's attachment store (a paired device's pictures), in order. */
  stored(): Array<{ path: string; sessionId: string; name: string; byteLength: number }>;
  /** Uploads begun and neither committed nor aborted. */
  uploadsOpen(): number;
  /** The skills each of the user's messages named (`skills`), as Orca journalled them. */
  userSkills(sessionId: string): Array<Array<{ name: string; path: string }>>;
  /** The blocks of each of the user's messages in a chat, as Orca journalled them (`text`, `image-ref`). */
  userBlocks(sessionId: string): Array<Array<{ type: string; text?: string; path?: string }>>;
  /** Orca's attachment store in the stand-in's data folder, where a long paste is kept as a file. */
  attachmentsDir: string;
  approvalWaits(sessionId: string, words?: string, file?: string, content?: string): Promise<void>;
  /** A long answer that runs for a few seconds. */
  storyRuns(sessionId: string, words?: string): Promise<void>;
  questionWaits(sessionId: string, words?: string): Promise<void>;
  planWaits(sessionId: string, words?: string): Promise<void>;
  answeredElsewhere(sessionId: string, optionId?: string): Promise<void>;
  pendingOf(sessionId: string): { itemId: string; kind: string } | null;
  /** The chat's agent takes no pictures from now on (`acceptsImages: false`). */
  takesNoPictures(sessionId: string): void;
  renameElsewhere(sessionId: string, title: string): void;
  closeElsewhere(sessionId: string): void;
  /** The messages that stopped a run and went at once (Orca's steer), in order. */
  steers(): Array<{ sessionId: string; text: string }>;
  /** The pages of chats' journals asked for, in order. */
  histories(): Array<{ sessionId: string; direction: string; cursor: { epoch: string; sequence: number } | null }>;
  /** A chat that has gone on for long: `turns` answered turns ("Question 0", "Answer 0", …). */
  talkedBefore(sessionId: string, turns: number): void;
  /** The chats Orca branched (`forkFrom`), in order. */
  forks(): Array<{ from: string; to: string; throughItemId: string }>;
  /** The `/clear` and `/compact` Orca carried out, in order. */
  conversationCommands(): Array<{ sessionId: string; command: 'clear' | 'compact'; instructions: string | null }>;
  /** The messages waiting their turn in a chat, as Orca holds them. */
  queuedOf(sessionId: string): Array<{ messageId: string; text: string; pictures: number }>;
  sessionOf(sessionId: string): { title: string; closed: boolean; options: Record<string, string>; items: number; queued: number; turn: boolean; fence: number } | null;
  sessions(): Array<{ id: string; title: string; closed: boolean; options: Record<string, string> }>;
  userTexts(sessionId: string): Array<{ text: string; typedBy: { by: string; deviceId?: string } | null }>;
  launchFails(message: string | null): void;
  /** Every chat `agent.launch` makes is made this long after it was asked (0: at once). */
  launchesTake(ms: number): void;
  /** Every call of this method is refused from now on (null: none is), as a busy Orca fails one. */
  refuses(method: string | null): void;
  setProtocol(next: number): void;
  drop(): void;
  quit(): void;
  restart(): void;
  stop(): Promise<void>;
  /** Orca's bots (tests/fixtures/orca-bots-fake.mjs). */
  bots: FakeOrcaBots;
}

export interface FakeOrcaBots {
  asked(): Array<{ method: string; params: Record<string, unknown> }>;
  list(): Array<Record<string, unknown> & { id: string; name: string; paused: boolean; chatSessionId: string | null }>;
  make(name: string, options?: { model?: string }): string;
  bot(name: string): (Record<string, unknown> & { id: string; name: string; paused: boolean; chatSessionId: string | null; lookAround?: { on: boolean } }) | null;
  asks(botId: string, ask: { title: string; question: string; replies: string[]; context?: string }): string;
  suggests(botId: string, suggestion: { title: string; why?: string; ask: string }): void;
  editedInOrca(botId: string, updates: Record<string, unknown>): void;
  item(uid: string): { uid: string; status: string; snoozedUntil: number | null; question: unknown } | null;
  itemsOf(botId: string): Array<{ uid: string; status: string; title: string }>;
  /** An item closed in Orca's own window (Done). */
  doneInOrca(uid: string): void;
  memory(botId: string): string | null;
  automations(): Array<{ id: string; name: string; rrule: string; enabled: boolean; bot: { botId: string; runsIn: string } }>;
  upNext(botId: string): { suggestions: Array<{ id: string; title: string }>; seenAt: number };
  parentOf(worktreeId: string): string | null;
  groups(): Array<{ group: { id: string; name: string; members: Array<{ botId: string; sessionId: string }>; replyMode: { kind: string; botId?: string } }; messages: Array<{ text: string; turns: Array<{ botId: string; reply?: string | null }> }> }>;
  /** The bot's next turn in a room runs this script. */
  nextInRoom(botId: string, script: Record<string, unknown>): void;
  homeOf(botId: string): string | null;
  /** Create bot pressed on a bot's card in Orca's own window: the made bot's id. */
  createdInOrca(name: string, fromOffer: { botId: string; offerId: string }): string | null;
  /** Orca answers `bots.chat.open` late from now on; the function returned lets it answer. */
  holdChatOpen(): () => void;
  homeFolder(botId: string): string;
  /** The Home Chats a bot had before New Home Chat (closed in Orca, still in its chat tree). */
  formerHomes(botId: string): string[];
  /** A bot's own tools as Orca keeps them, and the ones its agent has already. */
  tools(botId: string): { own: Array<{ name: string; url?: string; command?: string; args?: string[] }>; inherited: Array<{ name: string; plugin?: boolean }>; host: boolean };
  agentHasTools(botId: string, inherited: Array<{ name: string; plugin?: boolean }>): void;
  /** Skills the bot wrote into its own home. */
  ownSkills(botId: string, skills: Array<{ name: string; description: string }>): void;
}
export function startFakeOrca(options: { dataDir: string; projectRoot?: string; delayMs?: number; port?: number; protocol?: number; mcpServersOn?: boolean; analytics?: Array<'claudeUsage' | 'codexUsage'>; providerSessions?: Array<{ agent: string; providerSessionId: string; title?: string; said?: Array<{ role: 'user' | 'assistant'; text: string }> }> }): Promise<FakeOrca>;
