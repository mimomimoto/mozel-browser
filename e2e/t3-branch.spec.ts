// The branch panel of a conversation held by T3 Code (docs/decisions/0015-engine-to-t3.md B2, B3), against the
// stand-in for T3's server (e2e/fixtures/t3-fake.mjs), which runs real git on a checkout this run makes (a project with
// a bare remote beside it, a worktree on a branch of its own, a change not committed) and keeps a host of its own for
// the pull request. Every action is pressed in Mozel's review and looked for in what T3 received and in git; every
// change "T3's other client" or "the host" makes is looked for in the review without a press. Pictures go into
// MOZEL_SHOTS when it is set.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, menuCommand, question, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const GIT_ENV = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

interface Snapshot {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null; itemIds: string[]; groups: Array<{ id: string; name: string; root: string | null }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; title: string; threadId?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const state = () => bridge('state:get') as Promise<Snapshot>;
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await state()).items).find((item) => item.threadId === threadId)?.id ?? null;
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const review = () => mozel.chrome.locator('.task-review');
const action = (name: RegExp) => review().locator('.task-actions .btn, .gp-sync-acts .btn', { hasText: name });
const prLine = () => review().locator('.task-pr .task-pr-line').first();
const prButton = (name: RegExp) => review().locator('.task-pr .btn', { hasText: name });
const received = (type: string) => fake.commands.filter((one) => one['type'] === type);
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

let base = '';
let repo = '';
let origin = '';
let worktree = '';
let a = '';
const BRANCH = 'mozel-git-a';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-branch-')));
  repo = path.join(base, 'proj');
  origin = path.join(base, 'origin.git');
  worktree = path.join(base, 'wt');
  mkdirSync(repo);
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(path.join(repo, 'README.md'), '# Proj\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'first');
  git(base, 'init', '--quiet', '--bare', origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '--quiet', '-u', 'origin', 'main');
  // The thread's worktree, as T3 makes one: a branch of its own from main, and the agent's change in it, not committed.
  git(repo, 'worktree', 'add', '--quiet', '-b', BRANCH, worktree, 'main');
  writeFileSync(path.join(worktree, 'notes.txt'), 'first note\n');
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25, repository: 'mozel-test/proj' });
  a = `t3-${fake.threadIds.a}`;
  // A review of the thread's changes, written before (Mozel keeps reviews by task; a T3 thread is its own task): three
  // findings, open, for Fix and Fix All to hand to the thread's agent through T3.
  const profile = path.join(base, 'profile');
  mkdirSync(profile);
  const finding = (id: string, weight: string, title: string) => ({ id, weight, title, file: 'notes.txt', line: 1, detail: `${title}: the detail.`, fix: `Fix ${title}.`, state: 'open' });
  writeFileSync(
    path.join(profile, 'reviews.json'),
    JSON.stringify({ version: 1, reviews: [{ taskId: a, key: 'seeded', writtenAt: Date.now(), by: { presetId: 'claude', name: 'Claude Code' }, items: [finding('1', 'high', 'Unchecked input'), finding('2', 'medium', 'A name that misleads'), finding('3', 'low', 'A stray space')] }] }),
  );
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200', ...GIT_ENV } });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('paired; the thread stands in its project with a worktree, and the review shows its branch, its remote and the change not committed', async () => {
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await mozel.chrome.locator('.st-t3-link').fill(fake.pairingLink());
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected to T3 Code/);
  await mozel.chrome.keyboard.press('Escape');
  // T3 launched the thread in a project of this run, in a worktree on a branch of its own.
  const projectId = fake.addProjectElsewhere({ title: 'Mozel git', root: repo });
  fake.checkoutElsewhere(fake.threadIds.a, { projectId, worktreePath: worktree, branch: BRANCH });
  await expect.poll(() => itemOf(a)).not.toBe(null);
  await row((await itemOf(a))!).click();
  // The pane's chip names the branch and the size of its change in lines: notes.txt, one line added.
  await expect(mozel.chrome.locator('.stage-bar .task-chip .task-chip-branch')).toHaveText(BRANCH);
  await expect(mozel.chrome.locator('.stage-bar .task-chip .task-chip-delta')).toHaveText('+1−0', { timeout: 30_000 });
  await expect(mozel.chrome.locator('.stage-bar .task-chip')).toHaveAttribute('title', new RegExp(`^Branch ${BRANCH}: 1 file changed \\(\\+1 −0\\)\\. Show the branch`));
  // The chip's lines open its Changes; its branch's name opens its History (both below).
  await mozel.chrome.locator('.stage-bar .task-chip-changes').click();
  await expect(review()).toBeVisible();
  // Its head (the Git panel): held by T3 Code, in the project; the branch and where it came from (T3's status named the
  // base), the remote in git's words, and Push beside them; under it the tabs, Changes shown.
  await expect(review().locator('.task-meta')).toHaveText('T3 Code · proj');
  await expect(review().locator('.gp-sync .gp-branch')).toHaveText(`${BRANCH} from main`);
  await expect(review().locator('.gp-sync .task-remote')).toHaveText('not pushed yet');
  await expect(review().locator('.gp-sync .gp-push')).toBeDisabled();
  await expect(review().locator('.gp-sync .gp-push')).toHaveAttribute('title', 'Commit first');
  await expect(review().getByRole('tab', { name: /^Changes/ })).toHaveAttribute('aria-selected', 'true');
  await expect(review().getByRole('tab', { name: /^History/ })).toHaveAttribute('aria-selected', 'false');
  await expect(review().locator('.task-count')).toHaveText('1 file changed · 1 not committed');
  await expect(review().locator('.task-file .path')).toHaveText(['notes.txt']);
  // T3's status stream was asked for the worktree (the one truth of where the branch stands).
  expect(received('subscribeVcsStatus').map((one) => one['cwd'])).toContain(worktree);
  await expect(action(/^Commit…$/)).toBeEnabled();
  await expect(action(/^Push$/)).toBeDisabled();
  await expect(action(/^Remove Worktree…$/)).toBeVisible();
  await expect(action(/^Put away$/)).toHaveCount(0);
  await shoot('t3-branch-01-open');
});

test('Fix All hands every open finding of the review to the thread’s agent through T3; each says it was handed on', async () => {
  const findings = review().locator('.task-finding');
  await expect(findings).toHaveCount(3);
  const before = received('message.dispatch').length;
  await review().locator('.task-findings-all').click();
  await expect.poll(() => received('message.dispatch').length).toBe(before + 1);
  const sent = JSON.stringify(received('message.dispatch').at(-1));
  for (const title of ['Unchecked input', 'A name that misleads', 'A stray space']) expect(sent).toContain(title);
  await expect(review().locator('.task-finding .task-finding-state')).toHaveText(['Handed on', 'Handed on', 'Handed on']);
  await expect(review().locator('.task-findings-all')).toHaveCount(0);
  await expect(mozel.chrome.locator('.toast', { hasText: /terminal/ })).toHaveCount(0);
  await shoot('t3-branch-01b-fix-all');
});

test('Commit… with a message goes through T3’s git (its stacked action, the message as given); the review follows', async () => {
  await action(/^Commit…$/).click();
  const field = review().locator('.task-message');
  await expect(field).toBeFocused();
  // T3 writes a message itself when none is given (a model run of its own): not offered from here.
  await expect(action(/^Write it$/)).toHaveCount(0);
  await field.fill('Add the first note');
  await action(/^Commit$/).click();
  await expect.poll(() => received('git.runStackedAction').length).toBe(1);
  expect(received('git.runStackedAction')[0]).toMatchObject({ cwd: worktree, action: 'commit', commitMessage: 'Add the first note', threadId: fake.threadIds.a });
  expect(received('git.runStackedAction')[0]).not.toHaveProperty('filePaths');
  expect(git(worktree, 'log', '-1', '--format=%s')).toBe('Add the first note');
  await expect(review().locator('.task-count')).toHaveText('1 file changed · 1 commit');
  await expect(action(/^Push$/)).toBeEnabled();
  await shoot('t3-branch-02-committed');
});

test('a commit made in T3’s own client reaches the review without a press (T3’s status stream)', async () => {
  writeFileSync(path.join(worktree, 'more.txt'), 'a second file\n');
  fake.vcsChanged(worktree);
  await expect(review().locator('.task-count')).toHaveText('2 files changed · 1 commit · 1 not committed');
  fake.commitElsewhere(worktree, 'A second note, from T3 Code');
  await expect(review().locator('.task-count')).toHaveText('2 files changed · 2 commits');
  // Nothing was pressed here: T3's git ran once more only on the other side.
  expect(received('git.runStackedAction').length).toBe(1);
  await shoot('t3-branch-03-from-t3');
});

test('Push in the panel’s head goes through T3; the remote line says the branch is on origin, and nothing is left to push', async () => {
  // Push stands in the head, not among the actions at the foot (one place for it).
  await expect(review().locator('.task-actions .btn', { hasText: /^Push$/ })).toHaveCount(0);
  const push = review().locator('.gp-sync .gp-push');
  await expect(push).toBeEnabled();
  await expect(push).toHaveAttribute('title', 'Pushes the branch through T3 Code (2 commits)');
  await push.click();
  await expect.poll(() => received('git.runStackedAction').length).toBe(2);
  expect(received('git.runStackedAction')[1]).toMatchObject({ cwd: worktree, action: 'push' });
  await expect(review().locator('.gp-sync .task-remote')).toHaveText(`origin/${BRANCH}: ahead 0, behind 0`);
  expect(git(origin, 'rev-parse', `refs/heads/${BRANCH}`)).toBe(git(worktree, 'rev-parse', 'HEAD'));
  await expect(push).toBeDisabled();
  await expect(push).toHaveAttribute('title', `Nothing to push: origin/${BRANCH} has every commit`);
  await shoot('t3-branch-04-pushed');
});

test('the History tab shows the branch’s commits, newest first, where it began, and a commit’s details on a press', async () => {
  const tab = review().getByRole('tab', { name: /^History/ });
  await expect(tab).toContainText('2');
  // The panel's tabs stand in the chip's order: History (the branch's name) first, Changes (its lines) after.
  await expect(review().getByRole('tab')).toHaveText([/^History/, /^Changes/]);
  // The branch's name in the pane's chip is the way to its History; pressed again, the panel closes.
  await mozel.chrome.locator('.stage-bar .task-chip-history').click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await mozel.chrome.locator('.stage-bar .task-chip-history').click();
  await expect(review()).toBeHidden();
  await mozel.chrome.locator('.stage-bar .task-chip-history').click();
  await expect(review()).toBeVisible();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  // The conversation's bar says nothing but its branch: no agent mark, no title beside the chip.
  await expect(mozel.chrome.locator('.stage-bar .pane-title')).toBeHidden();
  await expect(review().locator('.gp-changes')).toBeHidden();
  const lanes = review().locator('.gp-history .cvt');
  await expect(lanes.locator('.cvt-head')).toContainText('2 commits · main: ahead 2, behind 0');
  await expect(lanes.locator('.cvt-row.lead.k-commit .cvt-main')).toHaveText([/^(You · )?A second note, from T3 Code$/, /^(You · )?Add the first note$/]);
  await expect(lanes.locator('.cvt-row.base')).toContainText('from main');
  const first = lanes.locator('.cvt-row.lead.k-commit').last();
  await first.click();
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await expect(first.locator('.cvt-files')).toContainText(/notes\.txt\s*\+1\s*−0/);
  await shoot('t3-branch-04b-history');
  // The arrows go along the tabs, and the one shown keeps the keyboard.
  await tab.focus();
  await mozel.chrome.keyboard.press('ArrowRight');
  const changes = review().getByRole('tab', { name: /^Changes/ });
  await expect(changes).toBeFocused();
  await expect(changes).toHaveAttribute('aria-selected', 'true');
  await expect(review().locator('.gp-history')).toBeHidden();
  await expect(review().locator('.task-count')).toHaveText('2 files changed · 2 commits');
  // At the least width its head wraps (Push under where the branch stands) and nothing is cut; then back to the window's own width.
  await mozel.chrome.locator('.drawer > .gp-grip').focus();
  await mozel.chrome.keyboard.press('Home');
  await expect.poll(() => mozel.chrome.evaluate(() => Math.round(document.querySelector('.drawer')!.getBoundingClientRect().width))).toBe(320);
  await expect(review().locator('.gp-sync .gp-push')).toBeVisible();
  await shoot('t3-branch-04c-narrow');
  await mozel.chrome.locator('.drawer > .gp-grip').dblclick();
});

test('D8: a commit under way is Orbit, one lit cell running round a ring of eight in the bead’s colour; still under less motion', async () => {
  // A commit is under way while the agent's commit command runs: main says so with a row of its own (`committing`). The
  // stand-in cannot hold a command open, so main's answer is given that row for this test, then put back as it was.
  await mozel.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers;
    const real = handlers.get('threads:commits')!;
    (globalThis as unknown as { __realCommits: unknown }).__realCommits = real;
    handlers.set('threads:commits', async (...args: unknown[]) => {
      const data = (await real(...args)) as { lanes: Array<{ taskId: string }>; rows: unknown[] };
      const lead = data.lanes[0];
      return lead ? { ...data, rows: [{ kind: 'committing', key: `committing:${lead.taskId}`, taskId: lead.taskId }, ...data.rows] } : data;
    });
  });
  try {
    if (!(await review().isVisible())) await mozel.chrome.locator('.stage-bar .task-chip-history').click();
    await review().getByRole('tab', { name: /^History/ }).click();
    const lanes = review().locator('.gp-history .cvt');
    await expect(lanes.locator('.cvt-busy')).toHaveText('Committing', { timeout: 15_000 });
    const orbit = lanes.locator('.cvt-bead').filter({ has: mozel.chrome.locator('.orb') });
    await expect(orbit).toHaveCount(1);
    const look = () =>
      orbit.evaluate((g) => {
        const cells = [...g.querySelectorAll('.orb')];
        const lit = cells.filter((cell) => Number(getComputedStyle(cell).opacity) > 0.5).length;
        const xs = new Set(cells.map((cell) => cell.getAttribute('x')));
        const ys = new Set(cells.map((cell) => cell.getAttribute('y')));
        return { cells: cells.length, size: cells.map((cell) => `${cell.getAttribute('width')}x${cell.getAttribute('height')}`)[0], grid: [xs.size, ys.size], lit, moves: getComputedStyle(cells[0]!).animationName };
      });
    const moving = await look();
    expect(moving).toMatchObject({ cells: 8, size: '3x3', grid: [3, 3], lit: 1, moves: 'cvt-orbit' });
    // No dashed ring turns.
    await expect(lanes.locator('.cvt-bead .spin')).toHaveCount(0);
    await mozel.chrome.emulateMedia({ reducedMotion: 'reduce' });
    expect(await look()).toMatchObject({ cells: 8, lit: 1, moves: 'none' });
    await mozel.chrome.emulateMedia({ reducedMotion: 'no-preference' });
    if (SHOTS)
      for (const scheme of ['light', 'dark'] as const) {
        await mozel.chrome.emulateMedia({ colorScheme: scheme });
        await mozel.chrome.waitForTimeout(400);
        await lanes.screenshot({ path: path.join(SHOTS, `t3-branch-04d-committing-${scheme}.png`) });
      }
    await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  } finally {
    await mozel.app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })._invokeHandlers;
      handlers.set('threads:commits', (globalThis as unknown as { __realCommits: unknown }).__realCommits);
    });
  }
  await expect(review().locator('.gp-history .cvt .cvt-busy')).toHaveCount(0, { timeout: 15_000 });
  // Back on Changes, where the tests after this one work.
  await review().getByRole('tab', { name: /^Changes/ }).click();
  await expect(review().locator('.gp-history')).toBeHidden();
});

test('Pull request… opens one through T3 (create_pr, then the user’s title and words); its number and state stand in the review', async () => {
  await action(/^Pull request…$/).click();
  await review().locator('.task-pr-title').fill('Notes for the project');
  await review().locator('.task-pr-body').fill('Two notes, for the record.');
  await expect(review().locator('.task-pr-note')).toContainText('Through T3 Code');
  await prButton(/^Open it$/).click();
  await expect.poll(() => received('git.runStackedAction').length).toBe(3);
  expect(received('git.runStackedAction')[2]).toMatchObject({ cwd: worktree, action: 'create_pr', threadId: fake.threadIds.a });
  await expect.poll(() => received('pullRequests.update').length).toBe(1);
  expect(received('pullRequests.update')[0]).toMatchObject({ number: 1, title: 'Notes for the project', body: 'Two notes, for the record.' });
  expect(fake.prs()[0]).toMatchObject({ number: 1, title: 'Notes for the project', state: 'open', headBranch: BRANCH, baseBranch: 'main' });
  // Opened as a draft (the review's default), through T3's own action on the host; then read from T3 with its checks counted.
  await expect.poll(() => received('pullRequests.runAction').length).toBe(1);
  expect(received('pullRequests.runAction')[0]).toMatchObject({ number: 1, action: 'draft' });
  expect(fake.prs()[0]!.isDraft).toBe(true);
  await expect(review().locator('.task-pr-number')).toHaveText('#1');
  await expect(review().locator('.task-pr-words')).toHaveText('Draft · 0 of 1 checks passed so far');
  await shoot('t3-branch-05-pr');
});

test('the host moves (checks pass, a review approves): T3’s snapshot of the pull request reaches the review without a press', async () => {
  fake.prElsewhere(1, { checks: [{ name: 'ci', status: 'success', description: null, url: 'https://github.com/mozel-test/proj/actions/runs/1' }], review: { author: 'ann', state: 'approved', body: 'Looks good' } });
  // The shell row's snapshot (T3's own watch of the host) sums the checks up in a word; nothing was pressed here.
  await expect(review().locator('.task-pr-words')).toHaveText('Draft · checks pass · approved');
  // Asked of T3 now (the ↻): the checks counted, the review's words.
  await prLine().locator('button[title="Ask the host where it stands now"]').click();
  await expect(review().locator('.task-pr-words')).toHaveText('Draft · Its check passed · approved');
  await expect(review().locator('.task-pr-review')).toHaveText('ann approved: Looks good');
  await shoot('t3-branch-06-host-moved');
});

test('a thread on a line from a reviewer: read on a press, answered and resolved through T3', async () => {
  fake.prElsewhere(1, { thread: { path: 'notes.txt', line: 1, author: 'ann', body: 'A note of one line?' } });
  await prButton(/^Threads$/).click();
  await expect(prButton(/^1 Thread$/)).toBeVisible();
  await review().locator('.task-file', { hasText: 'notes.txt' }).click();
  const card = review().locator('.task-diff .tthr');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.tthr-body')).toHaveText('A note of one line?');
  await card.locator('.tthr-field').fill('Yes, the first of two.');
  await card.locator('.tthr-reply .btn').click();
  await expect.poll(() => received('pullRequests.replyToThread').length).toBe(1);
  expect(received('pullRequests.replyToThread')[0]).toMatchObject({ number: 1, body: 'Yes, the first of two.' });
  await expect(card.locator('.tthr-body')).toHaveText(['A note of one line?', 'Yes, the first of two.']);
  await card.locator('.tthr-resolve').click();
  await expect.poll(() => received('pullRequests.setThreadResolution').length).toBe(1);
  expect(received('pullRequests.setThreadResolution')[0]).toMatchObject({ number: 1, resolved: true });
  await expect(review().locator('.task-diff .tthr.resolved')).toHaveCount(1);
  await shoot('t3-branch-07-thread');
});

test('Review… approves through T3 (submitReview); the words go with it', async () => {
  await prButton(/^Review…$/).click();
  const field = review().locator('.task-pr-verdict-field');
  await expect(field).toBeFocused();
  await field.fill('Fine by me');
  await prButton(/^Approve$/).click();
  await expect.poll(() => received('pullRequests.submitReview').length).toBe(1);
  expect(received('pullRequests.submitReview')[0]).toMatchObject({ number: 1, verdict: 'approve', body: 'Fine by me' });
  await expect(review().locator('.task-pr-verdict')).toHaveCount(0);
  await expect(review().locator('.task-pr-review').last()).toHaveText('you approved: Fine by me');
  await shoot('t3-branch-08-approved');
});

test('Ready for review, then Merge on the host… asks which way and merges through T3 (runAction); the base moved on the remote', async () => {
  // A draft is not merged: Ready for review first (T3's `ready` action).
  await expect(prButton(/^Merge on the host…$/)).toHaveCount(0);
  await prButton(/^Ready for review$/).click();
  await expect.poll(() => received('pullRequests.runAction').length).toBe(2);
  expect(received('pullRequests.runAction')[1]).toMatchObject({ number: 1, action: 'ready' });
  await expect(review().locator('.task-pr-words')).toHaveText('Open · Its check passed · approved');
  await prButton(/^Merge on the host…$/).click();
  await expect(question(mozel)).toContainText('Merge “Notes for the project” into main on the host?');
  await answer(mozel, 'Squash and Merge');
  await expect.poll(() => received('pullRequests.runAction').length).toBe(3);
  expect(received('pullRequests.runAction')[2]).toMatchObject({ number: 1, action: 'merge', mergeMethod: 'squash' });
  await expect(review().locator('.task-pr-words')).toHaveText(/^Merged/);
  expect(git(origin, 'rev-parse', 'refs/heads/main')).toBe(git(worktree, 'rev-parse', 'HEAD'));
  await expect(mozel.chrome.locator('.toast')).toContainText('Merged on the host');
  await shoot('t3-branch-09-merged');
});

test('Remove Worktree… asks first, then T3 removes it (vcs.removeWorktree); the folder is gone', async () => {
  await action(/^Remove Worktree…$/).click();
  await expect(question(mozel)).toContainText('Remove the worktree of');
  await expect(question(mozel)).toContainText('pull request #1 is merged');
  await answer(mozel, 'Remove Worktree');
  await expect.poll(() => received('vcs.removeWorktree').length).toBe(1);
  expect(received('vcs.removeWorktree')[0]).toMatchObject({ cwd: repo, path: worktree });
  await expect.poll(() => existsSync(worktree)).toBe(false);
  expect(git(repo, 'worktree', 'list')).not.toContain(worktree);
  await shoot('t3-branch-10-worktree-gone');
  expect(mozel.errors()).toEqual([]);
});
