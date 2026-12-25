// How far an approval reaches: the scopes a host offers for a permission (shared/t3-thread.ts makes them of T3 Code's
// decisions). The request's card draws Allow, and a button for each wider scope.

export const REACH_STOPS = ['once', 'conversation', 'everywhere'] as const;
export type ReachStop = (typeof REACH_STOPS)[number];

export interface ApprovalReach {
  /** The scopes offered for this request, the narrowest (`once`) first. */
  stops: Array<{ id: ReachStop; /** The host's own word for it. */ label: string; /** Its button's tooltip. */ says: string }>;
}
