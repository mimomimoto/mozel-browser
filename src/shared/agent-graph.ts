// The agents under a project as a line of descent (the tuning room's graph): the
// project at the left, its leads, what each started, their helpers, in columns that never move. Rows go in the order
// of who needs the user (a lead's place is its most urgent descendant's), and conversations at rest fold into one node
// at the foot. Pure: the room draws what this lays out.

export type Attention = 'waits' | 'failed' | 'review' | 'works' | 'quiet';

/** Who comes first: asks the user, stopped on an error, has something to read, at work, at rest. */
const ORDER: Record<Attention, number> = { waits: 0, failed: 1, review: 2, works: 3, quiet: 4 };

export interface GraphAgent {
  id: string;
  /** The agent that started it (its lead), or null for a lead. */
  parent: string | null;
  bead: Attention;
  /** Its own short-lived helpers at work now (a Task tool's sub-agents). */
  helpers: number;
  updatedAt: number;
}

export type GraphNode =
  | { kind: 'project'; id: 'project'; col: 0; row: number }
  | { kind: 'agent'; id: string; col: number; row: number }
  | { kind: 'helpers'; id: string; of: string; count: number; col: number; row: number }
  | { kind: 'rest'; id: 'rest'; agents: string[]; col: 1; row: number };

export interface AgentGraph {
  nodes: GraphNode[];
  edges: Array<{ from: string; to: string }>;
  /** Rows used (the height of the drawing in rows). */
  rows: number;
  cols: number;
}

/**
 * Lays the agents out. `open`: the leads at rest are drawn as they are, not folded. A parent stands in the middle of
 * what it started; one with nothing below it takes a row of its own, its helpers beside it.
 */
export function agentGraph(agents: readonly GraphAgent[], open = false): AgentGraph {
  const known = new Set(agents.map((agent) => agent.id));
  // A parent that is not among the agents, or the agent itself, is none: the agent is a lead.
  const parentOf = new Map(agents.map((agent) => [agent.id, agent.parent !== null && known.has(agent.parent) && agent.parent !== agent.id ? agent.parent : null]));
  // Parents that go round in a circle (A started by B, B by A) reach no lead, and nothing of them would be drawn: the
  // circle is cut at its first agent (in the order given), which becomes a lead with the others below it.
  for (const agent of agents) {
    const seen = new Set<string>();
    let at = parentOf.get(agent.id) ?? null;
    while (at !== null && at !== agent.id && !seen.has(at)) {
      seen.add(at);
      at = parentOf.get(at) ?? null;
    }
    if (at === agent.id) parentOf.set(agent.id, null);
  }
  const children = new Map<string | null, GraphAgent[]>();
  for (const agent of agents) {
    const parent = parentOf.get(agent.id) ?? null;
    children.set(parent, [...(children.get(parent) ?? []), agent]);
  }
  const urgency = new Map<string, number>();
  const urgent = (agent: GraphAgent, seen: Set<string> = new Set()): number => {
    const kept = urgency.get(agent.id);
    if (kept !== undefined) return kept;
    if (seen.has(agent.id)) return ORDER[agent.bead];
    seen.add(agent.id);
    const value = Math.min(ORDER[agent.bead], ...(children.get(agent.id) ?? []).map((child) => urgent(child, seen)));
    urgency.set(agent.id, value);
    return value;
  };
  const sorted = (list: readonly GraphAgent[]): GraphAgent[] => [...list].sort((a, b) => urgent(a) - urgent(b) || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  const nodes: GraphNode[] = [];
  const edges: Array<{ from: string; to: string }> = [];
  let next = 0;
  let cols = 1;
  const placed = new Set<string>();
  const place = (agent: GraphAgent, col: number): number => {
    placed.add(agent.id);
    cols = Math.max(cols, col + 1);
    const kids = sorted(children.get(agent.id) ?? []).filter((kid) => !placed.has(kid.id));
    if (kids.length === 0) {
      const row = next;
      next += 1;
      nodes.push({ kind: 'agent', id: agent.id, col, row });
      if (agent.helpers > 0) {
        nodes.push({ kind: 'helpers', id: `helpers:${agent.id}`, of: agent.id, count: agent.helpers, col: col + 1, row });
        edges.push({ from: agent.id, to: `helpers:${agent.id}` });
        cols = Math.max(cols, col + 2);
      }
      return row;
    }
    const rows = kids.map((kid) => {
      edges.push({ from: agent.id, to: kid.id });
      return place(kid, col + 1);
    });
    if (agent.helpers > 0) {
      nodes.push({ kind: 'helpers', id: `helpers:${agent.id}`, of: agent.id, count: agent.helpers, col: col + 1, row: next });
      edges.push({ from: agent.id, to: `helpers:${agent.id}` });
      rows.push(next);
      next += 1;
    }
    const row = (rows[0]! + rows[rows.length - 1]!) / 2;
    nodes.push({ kind: 'agent', id: agent.id, col, row });
    return row;
  };
  const leads = sorted(children.get(null) ?? []);
  const resting = open ? [] : leads.filter((lead) => urgent(lead) === ORDER.quiet);
  const leadRows = leads.filter((lead) => !resting.includes(lead)).map((lead) => {
    edges.push({ from: 'project', to: lead.id });
    return place(lead, 1);
  });
  if (resting.length > 0) {
    nodes.push({ kind: 'rest', id: 'rest', agents: resting.map((lead) => lead.id), col: 1, row: next });
    edges.push({ from: 'project', to: 'rest' });
    leadRows.push(next);
    next += 1;
    cols = Math.max(cols, 2);
  }
  nodes.unshift({ kind: 'project', id: 'project', col: 0, row: leadRows.length > 0 ? (leadRows[0]! + leadRows[leadRows.length - 1]!) / 2 : 0 });
  return { nodes, edges, rows: Math.max(1, next), cols };
}
