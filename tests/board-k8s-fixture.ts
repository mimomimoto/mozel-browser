// A Kubernetes cluster as an AI drew it on a board (edges through shapes, labels on words), rebuilt as the structure
// the AI gives: shapes, the group each stands in, arrows and their labels, no places. A hand-written FIXTURE, not a
// model's answer. Used by tests/board-layout.test.ts and e2e/board-ai.spec.ts.

import { GROUP_HEAD, GROUP_PAD, labelSize, routeBoard, titleBand } from '../src/shared/board-layout.ts';
import { isArrow, isShape, type Board, type BoardArrow, type BoardShape, type Box, type Point } from '../src/shared/board.ts';

/** The operations, as an answer's board-ops block holds them. */
export const K8S_OPS = [
  { op: 'add', id: 'user', kind: 'box', text: 'kubectl / User' },
  { op: 'add', id: 'lb', kind: 'box', text: 'LB / Ingress', colour: 'orange' },
  { op: 'add', id: 'cp', kind: 'box', text: 'Control Plane' },
  { op: 'add', id: 'api', kind: 'box', text: 'API Server', colour: 'blue', in: 'cp' },
  { op: 'add', id: 'etcd', kind: 'box', text: 'etcd', colour: 'yellow', in: 'cp' },
  { op: 'add', id: 'sched', kind: 'box', text: 'Scheduler', colour: 'blue', in: 'cp' },
  { op: 'add', id: 'cm', kind: 'box', text: 'Controller Manager', colour: 'blue', in: 'cp' },
  { op: 'add', id: 'w1', kind: 'box', text: 'Worker Node 1' },
  { op: 'add', id: 'kubelet1', kind: 'box', text: 'kubelet', colour: 'green', in: 'w1' },
  { op: 'add', id: 'proxy1', kind: 'box', text: 'kube-proxy', colour: 'green', in: 'w1' },
  { op: 'add', id: 'pod1', kind: 'box', text: 'Pod (app)', in: 'w1' },
  { op: 'add', id: 'w2', kind: 'box', text: 'Worker Node 2' },
  { op: 'add', id: 'kubelet2', kind: 'box', text: 'kubelet', colour: 'green', in: 'w2' },
  { op: 'add', id: 'proxy2', kind: 'box', text: 'kube-proxy', colour: 'green', in: 'w2' },
  { op: 'add', id: 'pod2', kind: 'box', text: 'Pod (app)', in: 'w2' },
  { op: 'connect', id: 'e-user-api', from: 'user', to: 'api', text: 'kubectl' },
  { op: 'connect', id: 'e-user-lb', from: 'user', to: 'lb', text: 'HTTP' },
  { op: 'connect', id: 'e-api-etcd', from: 'api', to: 'etcd', text: '読み書き' },
  { op: 'connect', id: 'e-sched-api', from: 'sched', to: 'api', text: '監視' },
  { op: 'connect', id: 'e-cm-api', from: 'cm', to: 'api', text: '監視' },
  { op: 'connect', id: 'e-api-k1', from: 'api', to: 'kubelet1', text: '指示' },
  { op: 'connect', id: 'e-api-k2', from: 'api', to: 'kubelet2', text: '指示' },
  { op: 'connect', id: 'e-k1-p1', from: 'kubelet1', to: 'proxy1', text: '起動' },
  { op: 'connect', id: 'e-k1-pod1', from: 'kubelet1', to: 'pod1', text: '起動' },
  { op: 'connect', id: 'e-k2-p2', from: 'kubelet2', to: 'proxy2', text: '起動' },
  { op: 'connect', id: 'e-k2-pod2', from: 'kubelet2', to: 'pod2', text: '起動' },
  { op: 'connect', id: 'e-lb-pod1', from: 'lb', to: 'pod1', text: 'HTTP' },
  { op: 'connect', id: 'e-lb-pod2', from: 'lb', to: 'pod2', text: 'HTTP' },
] as const;


export const K8S_GROUPS = { cp: ['api', 'etcd', 'sched', 'cm'], w1: ['kubelet1', 'proxy1', 'pod1'], w2: ['kubelet2', 'proxy2', 'pod2'] } as const;

const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** Whether a stretch at right angles runs through the inside of a box (touching its edge is not). */
function crosses(p: Point, q: Point, box: Box): boolean {
  if (p.y === q.y) return p.y > box.y && p.y < box.y + box.h && Math.max(p.x, q.x) > box.x && Math.min(p.x, q.x) < box.x + box.w;
  if (p.x === q.x) return p.x > box.x && p.x < box.x + box.w && Math.max(p.y, q.y) > box.y && Math.min(p.y, q.y) < box.y + box.h;
  throw new Error(`a stretch at an angle: ${JSON.stringify([p, q])}`);
}

/** Every known layout fault, checked on a board: a list of what is wrong (empty when the diagram is clean). */
export function faults(board: Board): string[] {
  const out: string[] = [];
  const shapes = board.items.filter(isShape);
  const byId = new Map(shapes.map((shape) => [shape.id, shape]));
  const groupIds = new Set(Object.keys(K8S_GROUPS));
  const groupOf = new Map<string, string>();
  for (const [group, members] of Object.entries(K8S_GROUPS)) for (const member of members) groupOf.set(member, group);
  const nodes = shapes.filter((shape) => !groupIds.has(shape.id));
  // No shape on another; groups apart.
  for (let i = 0; i < nodes.length; i += 1) for (let j = i + 1; j < nodes.length; j += 1) if (overlap(nodes[i]!, nodes[j]!)) out.push(`${nodes[i]!.id} lies on ${nodes[j]!.id}`);
  const groups = [...groupIds].map((id) => byId.get(id)!);
  for (let i = 0; i < groups.length; i += 1) for (let j = i + 1; j < groups.length; j += 1) if (overlap(groups[i]!, groups[j]!)) out.push(`group ${groups[i]!.id} lies on ${groups[j]!.id}`);
  for (const node of nodes) {
    const group = groupOf.get(node.id);
    for (const other of groups) {
      if (other.id === group) {
        if (node.x < other.x + GROUP_PAD || node.y < other.y + GROUP_HEAD || node.x + node.w > other.x + other.w - GROUP_PAD || node.y + node.h > other.y + other.h - GROUP_PAD) out.push(`${node.id} is not inside ${other.id} with its padding`);
      } else if (overlap(node, other)) out.push(`${node.id} lies on group ${other.id}`);
    }
  }
  // Routes: at right angles, through no shape but their ends and the groups of their ends, over no group's title.
  const routes = routeBoard(board);
  const labels: Array<{ id: string; box: Box }> = [];
  const bands = groups.map((group) => titleBand(group)!);
  for (const arrow of board.items.filter((item): item is BoardArrow => isArrow(item))) {
    const route = routes.get(arrow.id);
    if (!route) {
      out.push(`${arrow.id} has no route`);
      continue;
    }
    const from = (arrow.from as { shape: string }).shape;
    const to = (arrow.to as { shape: string }).shape;
    const allowed = new Set([from, to, groupOf.get(from), groupOf.get(to)].filter((id): id is string => id !== undefined));
    for (let k = 1; k < route.points.length; k += 1) {
      const p = route.points[k - 1]!;
      const q = route.points[k]!;
      if (p.x !== q.x && p.y !== q.y) out.push(`${arrow.id} has a stretch at an angle`);
      for (const shape of shapes) if (!allowed.has(shape.id) && crosses(p, q, shape)) out.push(`${arrow.id} runs through ${shape.id}`);
      for (const [index, band] of bands.entries()) if (crosses(p, q, band)) out.push(`${arrow.id} runs over the title of ${groups[index]!.id}`);
    }
    // The ends touch their shapes.
    const first = route.points[0]!;
    const last = route.points.at(-1)!;
    const onEdge = (point: Point, shape: BoardShape): boolean => (point.x === shape.x || point.x === shape.x + shape.w || point.y === shape.y || point.y === shape.y + shape.h) && point.x >= shape.x && point.x <= shape.x + shape.w && point.y >= shape.y && point.y <= shape.y + shape.h;
    if (!onEdge(first, byId.get(from)!) || !onEdge(last, byId.get(to)!)) out.push(`${arrow.id} does not end on its shapes`);
    if (arrow.text !== '') {
      if (!route.label) out.push(`${arrow.id} has no place for its label`);
      else {
        const size = labelSize(arrow.text);
        labels.push({ id: arrow.id, box: { x: route.label.x - size.w / 2, y: route.label.y - size.h / 2, w: size.w, h: size.h } });
      }
    }
  }
  for (const label of labels) {
    for (const node of nodes) if (overlap(label.box, node)) out.push(`the label of ${label.id} lies on ${node.id}`);
    for (const [index, band] of bands.entries()) if (overlap(label.box, band)) out.push(`the label of ${label.id} lies on the title of ${groups[index]!.id}`);
  }
  for (let i = 0; i < labels.length; i += 1) for (let j = i + 1; j < labels.length; j += 1) if (overlap(labels[i]!.box, labels[j]!.box)) out.push(`the labels of ${labels[i]!.id} and ${labels[j]!.id} lie on each other`);
  return out;
}
