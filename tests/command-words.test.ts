// What a shell command an agent ran does, in a few words (src/shared/command-words.ts).
import assert from 'node:assert/strict';
import test from 'node:test';

import { commandWords } from '../src/shared/command-words.ts';

const cases: Array<[string, string]> = [
  // Setup before the work and pipeline stages after it are not described.
  ['cd /Users/x/proj && grep -rn "foo bar" src | tail -20', 'Search for “foo bar” in src'],
  ["rg -n 'useState' src/renderer -g '*.ts'", 'Search for “useState” in renderer'],
  ['grep -e "-x" -r .', 'Search for “-x” in this folder'],
  ["sed -n '120,180p' src/main/app.ts", 'Read main/app.ts (lines 120–180)'],
  ['tail -50 /tmp/log.txt', 'Read the end of log.txt'],
  ['tail -f server.log', 'Follow server.log'],
  ['head -n 20 package.json', 'Read the start of package.json'],
  ['cat src/a.ts src/b.ts', 'Read a.ts and b.ts'],
  ['ls -la src/renderer/components', 'List components'],
  ['find . -name "*.test.ts" -not -path "./node_modules/*"', 'Find files named “*.test.ts”'],
  ['git status && git diff --stat', 'Check git status, then count the changes'],
  ['git log --oneline -5', 'Read the git history'],
  ['git add src/a.ts && git commit -m "x"', 'Stage a.ts, then commit'],
  ['npm run typecheck 2>&1 | tail -3', 'Type-check'],
  ['npm test', 'Run the tests'],
  ['npx playwright test e2e/a.spec.ts', 'Run the end-to-end tests'],
  ["/bin/zsh -lc 'cd src && grep -n \"x\" app.ts'", 'Search for “x” in app.ts'],
  ['python3 -c "print(1)"', 'Run some Python'],
  ['node scripts/build.mjs', 'Run build.mjs'],
  ['mkdir -p out/shots && cp a.png out/shots/', 'Make the folder shots, then copy a.png'],
  ['curl -s https://api.github.com/repos/x/y | jq .stars', 'Fetch api.github.com'],
  ['echo "---"; cat a.txt', 'Read a.txt'],
  ['FOO=1 doas make build', 'Make build'],
  ['cd src', 'Go to src'],
  ['echo hi', 'Print text'],
  ['echo done >> log.txt', 'Write log.txt'],
  ['sleep 2', 'Wait 2 s'],
  ['git status; git diff; git log -3', 'Check git status, then look at the changes and 1 more'],
  ['', ''],
];

for (const [command, words] of cases) {
  test(`${JSON.stringify(command)} says ${JSON.stringify(words)}`, () => {
    assert.equal(commandWords(command), words);
  });
}

test('a here-document is text: its lines are not commands, and what it writes is said', () => {
  const command = ["cat <<'EOF' > notes/a.md", 'line one', 'rm -rf x', 'EOF', 'git add notes/a.md'].join('\n');
  assert.equal(commandWords(command), 'Write a.md, then stage a.md');
});

test('a redirection keeps its ampersand: `2>&1` is not a command sent to the background', () => {
  assert.equal(commandWords('npm run build > /tmp/b.log 2>&1 && npx playwright test x.spec.ts 2>&1 | tail -5'), 'Build, then run the end-to-end tests');
});
