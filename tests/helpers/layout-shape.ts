import { countLeaves, type Tree } from '../../src/shared/layout.ts';

/** The form of a tree by the name of the preset it looks like; anything else is 'custom'. */
export function shapeOf<L>(node: Tree<L>): 'single' | 'columns' | 'rows' | 'triple' | 'grid' | 'custom' {
  if (node.kind === 'leaf') return 'single';
  const n = countLeaves(node);
  if (n === 2) return node.direction === 'row' ? 'columns' : 'rows';
  if (n === 3 && node.direction === 'row' && node.a.kind === 'leaf' && node.b.kind === 'split' && node.b.direction === 'column') return 'triple';
  if (
    n === 4 &&
    node.direction === 'column' &&
    node.a.kind === 'split' &&
    node.b.kind === 'split' &&
    node.a.direction === 'row' &&
    node.b.direction === 'row' &&
    node.a.a.kind === 'leaf' &&
    node.a.b.kind === 'leaf' &&
    node.b.a.kind === 'leaf' &&
    node.b.b.kind === 'leaf'
  ) {
    return 'grid';
  }
  return 'custom';
}
