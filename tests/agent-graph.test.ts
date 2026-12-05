// The tuning room's graph of a project's agents (src/shared/agent-graph.ts): who stands where, in which order, and
// that no agent is ever left out, whatever its parent says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentGraph, type GraphAgent } from '../src/shared/agent-graph.ts';

const agent = (id: string, parent: string | null, bead: GraphAgent['bead'] = 'works', helpers = 0, updatedAt = 0): GraphAgent => ({ id, parent, bead, helpers, updatedAt });
const at = (graph: ReturnType<typeof agentGraph>, id: string) => graph.nodes.find((node) => node.id === id);
const drawn = (graph: ReturnType<typeof agentGraph>) => graph.nodes.filter((node) => node.kind === 'agent').map((node) => node.id).sort();

test('leads only: one row each, the newest first, the project in the middle of them', () => {
  const graph = agentGraph([agent('A', null, 'works', 0, 2), agent('B', null, 'works', 0, 1)]);
  assert.deepEqual([at(graph, 'A')?.row, at(graph, 'B')?.row], [0, 1]);
  assert.equal(at(graph, 'project')?.row, 0.5);
  assert.deepEqual(graph.edges, [{ from: 'project', to: 'A' }, { from: 'project', to: 'B' }]);
  assert.deepEqual([graph.rows, graph.cols], [2, 2]);
});

test('a lead stands in the middle of what it started; a child’s helpers stand beside it, one column further', () => {
  const graph = agentGraph([agent('A', null), agent('C1', 'A', 'works', 0, 2), agent('C2', 'A', 'works', 2, 1)]);
  assert.deepEqual(at(graph, 'A'), { kind: 'agent', id: 'A', col: 1, row: 0.5 });
  assert.deepEqual([at(graph, 'C1')?.row, at(graph, 'C2')?.row], [0, 1]);
  assert.deepEqual(at(graph, 'helpers:C2'), { kind: 'helpers', id: 'helpers:C2', of: 'C2', count: 2, col: 3, row: 1 });
  assert.deepEqual([graph.rows, graph.cols], [2, 4]);
});

test('leads at rest fold into one node at the foot; open draws them as they are', () => {
  const folded = agentGraph([agent('A', null), agent('Q', null, 'quiet')]);
  assert.deepEqual(at(folded, 'rest'), { kind: 'rest', id: 'rest', agents: ['Q'], col: 1, row: 1 });
  assert.equal(at(folded, 'Q'), undefined);
  const open = agentGraph([agent('A', null), agent('Q', null, 'quiet')], true);
  assert.equal(at(open, 'rest'), undefined);
  assert.equal(at(open, 'Q')?.row, 1);
});

test('a parent that is not there, or the agent itself, makes it a lead', () => {
  const graph = agentGraph([agent('A', 'nobody'), agent('B', 'B')]);
  assert.deepEqual(drawn(graph), ['A', 'B']);
  assert.deepEqual(graph.edges, [{ from: 'project', to: 'A' }, { from: 'project', to: 'B' }]);
});

test('parents in a circle are cut at the first agent given: it leads, the others stand below it, none is lost', () => {
  const two = agentGraph([agent('A', 'B'), agent('B', 'A')]);
  assert.deepEqual(drawn(two), ['A', 'B']);
  assert.deepEqual(two.edges, [{ from: 'project', to: 'A' }, { from: 'A', to: 'B' }]);
  assert.deepEqual([at(two, 'A')?.col, at(two, 'B')?.col], [1, 2]);
  const three = agentGraph([agent('A', 'C'), agent('B', 'A'), agent('C', 'B'), agent('D', 'B')]);
  assert.deepEqual(drawn(three), ['A', 'B', 'C', 'D']);
});

test('a lead’s place is its most urgent descendant’s: a lead at rest whose child waits on the user comes first, unfolded', () => {
  const graph = agentGraph([agent('A', null, 'works', 0, 9), agent('B', null, 'quiet', 0, 1), agent('Bc', 'B', 'waits', 0, 1)]);
  assert.deepEqual([at(graph, 'B')?.row, at(graph, 'A')?.row], [0, 1]);
  assert.equal(at(graph, 'rest'), undefined);
  assert.equal(at(graph, 'Bc')?.col, 2);
});
