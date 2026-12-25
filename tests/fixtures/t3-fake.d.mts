// The stand-in for T3 Code's server (t3-fake.mjs), as the tests see it.
export interface FakeT3 {
  /** A provider's usage limits change in T3: config subscribers hear `providerStatuses` (contracts' ServerProviderUsageWindow). */
  limitsElsewhere(windows: Array<{ id: string; kind: 'session' | 'weekly' | 'monthly' | 'other'; label: string; usedPercent: number; resetsAt?: string; windowDurationMins?: number; modelIds?: string[] }>, instanceId?: string): void;
  port: number;
  origin: string;
  commands: Array<Record<string, unknown>>;
  /** The answers to cards only the user answers, each as it came (`tag`: the RPC, `payload`: what it carried). */
  cardAnswers: Array<{ tag: string; payload: Record<string, unknown> }>;
  /** A secret, link or report card waits in the thread's last run; its item id. */
  cardWaits(threadId: string, type: 'secret_request' | 'link_request' | 'feedback_request', fields: Record<string, unknown>): string;
  /** From now on, counts the frames Mozel sends that hold `text`. */
  watch(text: string): () => number;
  /** The card is answered in another client of T3's. */
  cardAnsweredElsewhere(threadId: string, itemId: string, status: string): void;
  threadIds: { a: string; b: string };
  projectRoot: string;
  projectId: string;
  pairingLink(): string;
  bearer(): string;
  tokenKinds(): string[];
  /** An hour on: the tokens given so far are refused, and taken for a new one alone (the open sockets go on). */
  tokensPast(): void;
  /** With `answer`, the run is the recorded prose answer with these words as the agent's; without, the recorded command run. */
  otherClientSends(threadId: string, words: string, answer?: string): Promise<void>;
  /** The next run a message or a launch starts answers with these words (the recorded prose run, streamed as it was); once. */
  nextAnswer(text: string): void;
  /** From now on a launch makes its thread `make` ms after it was asked, answers `reply` ms after that, and begins its run `run` ms later. */
  launchesTake(times: { make?: number; reply?: number; run?: number }): void;
  /** From now on a client's list of projects and threads is sent this long after it was asked for (0: at once). */
  listTakes(ms: number): void;
  /** The next launch is refused in these words (after its `make` time). */
  launchFails(words: string): void;
  /** What a recorded command (by its command line, e.g. `echo trial-ok`) printed, read when its line is opened. */
  setOutput(input: string, text: string): void;
  /** The words as another agent's (`by: 'agent'`, T3 Code's own with `source: 'server'`), or steering a turn (`steer`). */
  sentAs(threadId: string, words: string, shape: { by?: 'agent' | 'user'; source?: 'web' | 'server' | 'provider'; steer?: boolean }): Promise<void>;
  approvalWaits(threadId: string, words: string, shape?: { approval?: Record<string, unknown>; request?: Record<string, unknown> }): Promise<void>;
  questionWaits(threadId: string, words: string, shape?: { two?: boolean; choiceOnly?: boolean; dismissible?: boolean; questions?: Array<Record<string, unknown>> }): Promise<void>;
  answeredElsewhere(threadId: string): Promise<void>;
  renameElsewhere(threadId: string, title: string): void;
  archiveElsewhere(threadId: string): void;
  projectElsewhere(patch: Record<string, unknown>): void;
  iconElsewhere(root: string, projectIcon: Record<string, unknown> | null): void;
  addProjectElsewhere(project: { id?: string; title: string; root: string }): string;
  /** A thread deleted in T3's own client: T3 has nothing of it any more. */
  deleteElsewhere(threadId: string): void;
  /** A thread made in T3's own client like `from` (its project, its model), with nothing said yet. */
  threadElsewhere(shape: { title: string; from: string; projectId?: string }): string;
  /**
   * A provider's sub-agent of the lead's last run, as the real T3 shows one for Claude; returns the child's id. `asks`: its
   * shell has a request of its own that waits (false: answered). `own`: one of T3's delegate_task, a conversation of its own.
   */
  subagentElsewhere(leadId: string, shape: { title: string; status?: 'running' | 'completed'; asks?: boolean; own?: boolean }): string;
  /** A run at work that stays so (run3 up to just before its request) until `runEnds`. */
  runHolds(threadId: string, words: string): Promise<void>;
  runEnds(threadId: string): Promise<void>;
  /** The agent shows a page (html_render); returns the attachment id it is kept under. */
  pageElsewhere(threadId: string, page: { title: string; html: string }): string;
  /** The agent looks at a picture on this machine (view_image's `viewedImagePath`). */
  viewedElsewhere(threadId: string, file: string): void;
  /** The agent changed a file, with T3's own diff on the item: the item's id. */
  editedElsewhere(threadId: string, change: { file: string; diff: string }): string;
  /** Another of T3's clients has the thread open: visited now, read in T3. */
  visitElsewhere(threadId: string): void;
  unarchiveElsewhere(threadId: string): void;
  settleElsewhere(threadId: string, settled: boolean): void;
  /** Snoozed until an ISO time, or woken (null), in T3's own client. */
  snoozeElsewhere(threadId: string, until: string | null): void;
  pinElsewhere(threadId: string, pinned: boolean): void;
  autoSettleElsewhere(threadId: string, enabled: boolean): void;
  markUnreadElsewhere(threadId: string): void;
  /** Its last run has ended with these words, read by nobody (the shell's own record of it). */
  restsElsewhere(threadId: string, said: string): void;
  /** Its last run stopped on an error (the shell's `lastError`). */
  failElsewhere(threadId: string, error: string): void;
  /** A project archived in T3's own window. */
  archiveProjectElsewhere(projectId: string): void;
  /** Work T3 runs beside a thread whose run ended (the shell's `pendingBackgroundTasks`); empty: over. */
  backgroundElsewhere(threadId: string, tasks: Array<{ kind: 'subagent' | 'command' | 'monitor' | 'background_task'; taskId: string; command?: string; description?: string; awaited?: true }>): void;
  checkoutElsewhere(threadId: string, checkout: { projectId?: string; worktreePath: string | null; branch: string | null }): void;
  /** A commit made in T3's own client (its git button, with a message): real git in the checkout; T3's status stream says so. */
  commitElsewhere(cwd: string, message: string, files?: string[]): Record<string, unknown>;
  pushElsewhere(cwd: string): Record<string, unknown>;
  /** The checkout changed by someone (a test's own git): T3's status stream says so. */
  vcsChanged(cwd: string): void;
  /** The host moved: checks, a review, a thread on a line, merged or closed there; the linked threads' snapshots follow. */
  prElsewhere(number: number, patch: { checks?: Array<{ name: string; status: string; description: string | null; url: string | null }>; review?: { author?: string; body?: string; state?: 'approved' | 'changes-requested' | 'commented' }; thread?: { path: string; line?: number; side?: 'left' | 'right'; author?: string; body: string }; state?: 'merged' | 'closed'; mergeability?: 'mergeable' | 'conflicting' | 'unknown' }): void;
  /** The pull requests of the stand-in's host, as they stand. */
  prs(): Array<{ number: number; title: string; body: string; state: string; isDraft: boolean; headBranch: string; baseBranch: string; reviewDecision: string | null; checksState: string | null; mergeMethod: string | null; reviews: Array<{ author: string; body: string; state: string }>; threads: Array<{ id: string; path: string; line: number | null; isResolved: boolean; comments: Array<{ author: string; body: string }> }> }>;
  /** The thread's record as the stand-in's list has it, with where it stands (active or archive); null once deleted. */
  shellOf(threadId: string): { location: 'active' | 'archive'; thread: Record<string, unknown> } | null;
  /** T3's "No project" once a client asked for it (null before), and where its threads' folders go. */
  scratch(): { projectId: string; root: string } | null;
  scheduledTasks(): Array<Record<string, unknown>>;
  threadsOf(projectId: string): Array<Record<string, unknown>>;
  grow(threadId: string, runs: number): Promise<void>;
  log(threadId: string): Array<{ sequence: number; event: { type: string; payload: Record<string, unknown> } }>;
  drop(): void;
  setProtocol(next: number): void;
  setGrant(next: string | null): void;
  stop(): Promise<void>;
}
export interface FakeCatalog {
  projectRoot?: string;
  commands?: Array<string | Record<string, unknown>>;
  skills?: Array<string | Record<string, unknown>>;
  folderCommands?: Array<string | Record<string, unknown>>;
  folderSkills?: Array<string | Record<string, unknown>>;
}
export function startFakeT3(options?: { usageLimits?: Array<{ id: string; kind: 'session' | 'weekly' | 'monthly' | 'other'; label: string; usedPercent: number; resetsAt?: string; modelIds?: string[] }>; home?: string; protocol?: number; port?: number; delayMs?: number; empty?: boolean; forgetsLog?: boolean; historyPage?: number; tokenSeconds?: number; outputs?: Record<string, string>; catalog?: FakeCatalog; grant?: string; noScratch?: boolean; issues?: Array<Record<string, unknown>>; pulls?: Array<Record<string, unknown>>; issueLabels?: string[]; refs?: string[]; fullDiff?: string; usage?: { buckets?: unknown[]; sources?: unknown[] }; sourceControl?: boolean; repository?: string; agentSessions?: FakeAgentSession[]; /** Requests it never answers. */ deafTo?: string[]; /** After a card is answered, how long before its item records the ending (0: at once). */ cardSettleMs?: number }): Promise<FakeT3>;

/** A session Claude Code or Codex kept, as T3's scanner would find it (`root`: the project folder it counts toward). */
export interface FakeAgentSession {
  source: 'claudeAgent' | 'codex';
  providerInstanceId?: string;
  sessionId: string;
  cwd: string;
  root?: string;
  title: string;
  mtimeMs: number;
  messages: Array<{ role: 'user' | 'assistant'; text: string; createdAt: string }>;
}
