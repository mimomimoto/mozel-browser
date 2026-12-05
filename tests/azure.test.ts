// Azure DevOps through `az` (main/azure.ts, shared/azure.ts; docs/decisions/0009-the-remaining-gaps.md): its remotes,
// what az prints, read as data, and how each call is asked of az. The answers are made from the REST API's shapes
// (GitPullRequest, PolicyEvaluationRecord, WorkItem), not recorded from an organisation: they show that Mozel speaks
// them, no more.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { azureIssuesFrom, azureLines, azurePullRequestFrom, azureRepository, isAzureRemote, wiqlFor, wiqlTag } from '../src/shared/azure.ts';
import { AzureRequests, azureText } from '../src/main/azure.ts';
import { Hosts, type HostRequests } from '../src/main/hosts.ts';

const WHERE = { org: 'https://dev.azure.com/acme', project: 'Web Site', repo: 'web' };
const PR = { pullRequestId: 31, title: 'Keep the query string', status: 'active', isDraft: true, sourceRefName: 'refs/heads/mozel/keep-0a1b2c', targetRefName: 'refs/heads/main', mergeStatus: 'succeeded', repository: { id: 'r-1', project: { name: 'Web Site' } }, reviewers: [{ displayName: 'Ana', vote: 10 }, { displayName: 'Bo', vote: 0 }, { displayName: 'Cy', vote: -5 }] };

test('a remote on Azure DevOps is read for its organisation, project and repository, in each of its forms', () => {
  assert.deepEqual(azureRepository('https://dev.azure.com/acme/Web%20Site/_git/web'), WHERE);
  assert.deepEqual(azureRepository('https://acme@dev.azure.com/acme/Web%20Site/_git/web'), WHERE);
  assert.deepEqual(azureRepository('git@ssh.dev.azure.com:v3/acme/Web%20Site/web'), WHERE);
  assert.deepEqual(azureRepository('https://acme.visualstudio.com/Web%20Site/_git/web'), { org: 'https://acme.visualstudio.com', project: 'Web Site', repo: 'web' });
  assert.equal(isAzureRemote('git@github.com:acme/web.git'), false);
  assert.equal(isAzureRemote('https://dev.azure.com/acme'), false);
});

test('what az prints is read into Mozel’s shapes: votes are the review, policies the checks', () => {
  const policies = [
    { status: 'approved', configuration: { type: { displayName: 'Minimum number of reviewers' } } },
    { status: 'rejected', configuration: { type: { displayName: 'Build' } } },
    { status: 'running', configuration: { type: { displayName: 'Status check' } } },
  ];
  assert.deepEqual(azurePullRequestFrom(PR, WHERE, policies), {
    number: 31,
    url: 'https://dev.azure.com/acme/Web%20Site/_git/web/pullrequest/31',
    title: 'Keep the query string',
    state: 'open',
    draft: true,
    review: 'changes',
    checks: { passed: 1, failed: 1, running: 1 },
    mergeable: true,
    reviews: [
      { author: 'Ana', state: 'approved', body: '' },
      { author: 'Cy', state: 'changes', body: '' },
    ],
    failing: [{ name: 'Build', url: null }],
  });
  assert.equal(azurePullRequestFrom({ ...PR, status: 'completed' }, WHERE)?.state, 'merged');
  assert.equal(azurePullRequestFrom({ ...PR, status: 'abandoned' }, WHERE)?.state, 'closed');
  assert.deepEqual(azureLines([PR], WHERE), [{ number: 31, title: 'Keep the query string', state: 'open', draft: true, head: 'mozel/keep-0a1b2c', base: 'main', url: 'https://dev.azure.com/acme/Web%20Site/_git/web/pullrequest/31' }]);
  assert.deepEqual(azureIssuesFrom([{ id: 12, fields: { 'System.Title': 'Do it', 'System.Description': '<div>Please &amp; thanks<br>now</div>' } }], WHERE), [{ number: 12, title: 'Do it', body: 'Please & thanks\nnow', url: 'https://dev.azure.com/acme/Web%20Site/_workitems/edit/12', branch: null }]);
  // A tag stands in a query only as plain words: nothing can close its quotes.
  assert.equal(wiqlTag("mozel' OR 1=1 --"), null);
  assert.match(wiqlFor('mozel'), /\[System\.Tags\] CONTAINS 'mozel'/);
  // No tag (the home's "From an issue"): every open work item of the project, still only open ones.
  assert.doesNotMatch(wiqlFor(''), /System\.Tags/);
  assert.match(wiqlFor(''), /\[System\.State\] NOT IN/);
});

test('a value that begins with "@" goes on az’s input (az would read a file of that name); any other is one argument', () => {
  assert.deepEqual(azureText('--title', '@/etc/passwd'), { arg: '--title=@-', input: '@/etc/passwd' });
  assert.deepEqual(azureText('--title', '--looks like a flag'), { arg: '--title=--looks like a flag', input: null });
});

function rig(answer: (args: string[]) => { code?: number; stdout?: unknown; stderr?: string } = () => ({ stdout: PR })) {
  const calls: Array<{ args: string[]; input: string | null }> = [];
  const azure = new AzureRequests({
    program: () => Promise.resolve('/bin/az'),
    environment: () => Promise.resolve({}),
    origin: () => Promise.resolve('https://dev.azure.com/acme/Web%20Site/_git/web'),
    run: (_program, args, options) => {
      calls.push({ args, input: options.input });
      const said = answer(args);
      return Promise.resolve({ code: said.code ?? 0, stdout: said.stdout === undefined ? '' : JSON.stringify(said.stdout), stderr: said.stderr ?? '' });
    },
  });
  return { azure, calls };
}

test('a pull request is read, opened, made ready, retargeted and landed through az, the organisation said from the remote', async () => {
  const { azure, calls } = rig((args) => ({ stdout: args[2] === 'list' && args[1] === 'pr' ? [PR] : args[2] === 'policy' ? [] : PR }));
  const read = await azure.of('/work/web', 'mozel/keep-0a1b2c');
  assert.equal(read.ok && read.pr?.number, 31);
  assert.deepEqual(calls[0]!.args, ['repos', 'pr', 'list', '--org=https://dev.azure.com/acme', '--project=Web Site', '--repository=web', '--source-branch=mozel/keep-0a1b2c', '--status=all', '--top=5', '--only-show-errors', '--output', 'json']);
  calls.length = 0;
  await azure.create('/work/web', { title: '@config.json', body: 'Why it changes', base: 'main', branch: 'mozel/keep-0a1b2c', draft: true });
  const made = calls[0]!;
  assert.ok(made.args.includes('--title=@-') && made.args.includes('--description=Why it changes') && made.args.includes('--draft=true'), made.args.join(' '));
  assert.equal(made.input, '@config.json');
  calls.length = 0;
  await azure.ready('/work/web', 'mozel/keep-0a1b2c');
  assert.ok(calls.some((call) => call.args.join(' ').includes('repos pr update --org=https://dev.azure.com/acme --id=31 --draft=false')));
  calls.length = 0;
  await azure.land('/work/web', 'mozel/keep-0a1b2c', 'merge');
  assert.ok(calls.some((call) => call.args.join(' ').includes('--status=completed --squash=false --delete-source-branch=true')));
  calls.length = 0;
  await azure.retarget('/work/web', 'mozel/keep-0a1b2c', 'release');
  const invoked = calls.find((call) => call.args[0] === 'devops')!;
  assert.deepEqual(invoked.args.slice(0, 9), ['devops', 'invoke', '--org=https://dev.azure.com/acme', '--area=git', '--resource=pullRequests', '--route-parameters', 'project=Web Site', 'repositoryId=r-1', 'pullRequestId=31']);
  const file = invoked.args.find((arg) => arg.startsWith('--in-file='))!.slice('--in-file='.length);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { targetRefName: 'refs/heads/release' });
  assert.deepEqual(await azure.ways(), ['squash', 'merge']);
  assert.deepEqual(await azure.comments(), []);
});

test('work items of Azure Boards with a tag start tasks; what goes wrong is said', async () => {
  const { azure, calls } = rig(() => ({ stdout: [{ id: 12, fields: { 'System.Title': 'Do it', 'System.Description': 'Please' } }] }));
  const found = await azure.issues('/work/web', 'mozel');
  assert.deepEqual(found.ok && found.list.map((issue) => issue.number), [12]);
  assert.ok(calls[0]!.args[2]!.startsWith('--org=') && calls[0]!.args.some((arg) => arg.startsWith('--wiql=SELECT')));
  assert.deepEqual(await azure.issues('/work/web', 'mozel', 'pull'), { ok: false, message: 'On Azure DevOps a rule reads work items of Azure Boards by their tag, not pull requests' });
  const missing = rig(() => ({ code: 2, stderr: "ERROR: 'repos' is misspelled or not recognized by the system.\nThe azure-devops extension is not installed" }));
  assert.deepEqual(await missing.azure.list('/work/web'), { ok: false, message: 'az has no DevOps extension: az extension add --name azure-devops' });
  const signedOut = rig(() => ({ code: 1, stderr: 'ERROR: TF400813: The user is not authorized to access this resource.' }));
  assert.deepEqual(await signedOut.azure.list('/work/web'), { ok: false, message: 'Azure DevOps refused: sign in with az login (or az devops login)' });
});

test('a project on Azure DevOps is spoken to through az', async () => {
  const stub = (name: string): HostRequests => ({ list: () => Promise.resolve({ ok: false, message: name }) }) as unknown as HostRequests;
  const hosts = new Hosts({ github: stub('github'), gitlab: stub('gitlab'), forgejo: stub('forgejo'), azure: stub('azure'), origin: () => Promise.resolve('git@ssh.dev.azure.com:v3/acme/web/web') });
  assert.equal(await hosts.which('/x'), 'azure');
  assert.equal(await hosts.programOf('/x'), 'az');
  assert.deepEqual(await hosts.list('/x'), { ok: false, message: 'azure' });
});
