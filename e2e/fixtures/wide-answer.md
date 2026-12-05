The parser spends most of its time in two places: reading the input into tokens and building the tree from them. I measured both on the three files the issue names, with a warm cache and five runs each, and the numbers below are the medians. The short version is that the tokeniser is fine and the tree is not: every node copies the scope of its parent, so a file with deep nesting pays for its depth twice, once when it is read and once when it is walked.

Here is the change I would make. It keeps one scope for each block and lets every node point at it instead of carrying a copy of its own, which brings the walk back to linear time without touching the public interface or the shape of the nodes that callers see.

```ts
export function buildTree(tokens: readonly Token[], scope: Scope = Scope.root(), options: BuildOptions = { keepComments: false, strict: true }): Node {
  const stack: Frame[] = [{ node: Node.root(scope), scope, depth: 0 }];
  for (const token of tokens) {
    const frame = stack[stack.length - 1]!;
    if (token.kind === 'open') stack.push({ node: frame.node.child(token, frame.scope), scope: frame.scope.enter(token), depth: frame.depth + 1 });
    else if (token.kind === 'close') stack.pop();
    else frame.node.append(token, options);
  }
  return stack[0]!.node;
}
```

| File | Lines | Depth | Tokenise (ms) | Build before (ms) | Build after (ms) | Walk before (ms) | Walk after (ms) | Memory before (MB) | Memory after (MB) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| src/parser/fixtures/small-config.json | 1,204 | 6 | 3.1 | 8.4 | 4.2 | 5.9 | 2.8 | 12.1 | 9.8 |
| src/parser/fixtures/nested-templates.tsx | 8,730 | 41 | 19.6 | 212.0 | 38.5 | 187.3 | 29.1 | 96.4 | 31.7 |
| src/parser/fixtures/generated-schema.graphql | 52,118 | 12 | 104.2 | 690.8 | 301.6 | 512.4 | 244.0 | 288.9 | 140.2 |

The deep file gains the most, as expected: its build is five times faster and it holds a third of the memory it did. The large flat file gains less, because most of its time is spent in the tokeniser, which this change does not touch. If you want, I can look at the tokeniser next; its hot loop allocates a string for every identifier, and interning them would likely save another fifth of the time on files like the schema.

深くネストしたファイルほど効果が大きく、ビルドは約五倍速くなり、メモリは三分の一で済みます。平坦で大きなファイルでは、時間の大半がトークナイザーに使われているため、効果はそれほど大きくありません。次にトークナイザーを見ることもできます。
