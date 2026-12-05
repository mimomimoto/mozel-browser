// A bot of Orca's as its conversation and its Settings: a chat Orca closed (the Home Chat before New
// Home Chat, kept in its chat tree as `closed`) is no chat of the bot's in Mozel; its tools and skills read in Orca
// 1.4.284's shapes (`bots.tools.list`, `bots.skillProjects.scan`, read in its bundle) and changed with Orca's own methods.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { botChatOwners, botNow, botOf, chatsOf, NO_BOTS, openChatsOf, skillsOf, toolsOf, type OrcaBot } from '../src/shared/orca-bots.ts';
import { OrcaBots } from '../src/main/orca/bots.ts';

/** Orca's chat tree after New Home Chat: the new Home Chat first, the old one closed and last (`bot-chat-tree-host.ts`). */
const tree = {
  chats: [
    { chatId: 'home-2', title: 'Home Chat', origin: 'home', live: 'idle', lastActiveAt: 3, closed: false, preview: 'Hello again', running: [], finished: [] },
    { chatId: 'side-1', title: 'Release notes', origin: 'side', live: 'replying', lastActiveAt: 2, closed: false, preview: '', running: [], finished: [] },
    { chatId: 'home-1', title: 'Home Chat', origin: 'home', live: 'idle', lastActiveAt: 1, closed: true, preview: 'Hello', running: [], finished: [] },
  ],
};

test('a chat Orca closed is not the bot’s: not held, not its owner’s row, not in what it does now', () => {
  const bot: OrcaBot = { ...botOf({ id: 'a', name: 'Scout', chatSessionId: 'home-2' })!, chats: chatsOf(tree) };
  assert.deepEqual(bot.chats.map((one) => [one.sessionId, one.closed]), [['home-2', false], ['side-1', false], ['home-1', true]]);
  assert.deepEqual(openChatsOf(bot).map((one) => one.sessionId), ['home-2', 'side-1']);
  const owners = botChatOwners({ ...NO_BOTS, on: true, bots: [bot] });
  assert.deepEqual([...owners.keys()].sort(), ['orca-home-2', 'orca-side-1']);
  assert.equal(owners.has('orca-home-1'), false, 'the old Home Chat is nobody’s: its tab goes');
  // What it does now is read from the chats that stand (the old Home Chat's words are not its line).
  assert.equal(botNow({ ...bot, chats: [bot.chats[2]!] }, []).line, '');
});

test('a chat Mozel follows is told by its line, not by an older chat tree: an answered approval no longer asks or counts; one it does not follow counts by Orca’s word', () => {
  const asked: OrcaBot = { ...botOf({ id: 'a', name: 'Critic', chatSessionId: 'home-1' })!, chats: chatsOf({ chats: [{ chatId: 'home-1', title: 'Home Chat', origin: 'home', live: 'needs-you', lastActiveAt: 2, closed: false, preview: 'Hello', running: [], finished: [] }] }) };
  // Read while the approval waited, the tree says needs-you; the line, followed live, says it was answered.
  const answered = botNow(asked, [{ id: 'orca-home-1', status: 'idle', doing: '', workingSince: null, ask: null }]);
  assert.deepEqual([answered.state, answered.line, answered.waits], ['idle', 'Hello', 0]);
  const asking = botNow(asked, [{ id: 'orca-home-1', status: 'waiting', doing: '', workingSince: null, ask: { kind: 'permission', title: 'Write: SOUL.md', detail: '', tool: 'edit', what: 'SOUL.md' } }]);
  assert.deepEqual([asking.state, asking.waits], ['asks', 1]);
  // Not followed (no line): Orca's word stands.
  const unread = botNow(asked, []);
  assert.deepEqual([unread.state, unread.line, unread.waits], ['asks', 'Asks you', 1]);
  // A tree that still says replying, a line at rest: at rest.
  const replied: OrcaBot = { ...asked, chats: asked.chats.map((chat) => ({ ...chat, live: 'replying' as const })) };
  assert.equal(botNow(replied, [{ id: 'orca-home-1', status: 'idle', doing: '', workingSince: null, ask: null }]).state, 'idle');
  assert.equal(botNow(replied, []).state, 'working');
});

test('main holds the sessions of a bot’s open chats only; its page reads its tools and skills; its tools and linked projects change with Orca’s methods', async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const answers: Record<string, (params: Record<string, unknown>) => unknown> = {
    'bots.list': () => ({ bots: [{ id: 'a', name: 'Scout', chatSessionId: 'home-2', folder: 'scout', folderWorkspaceId: 'f1', skillProjects: ['repo-1'] }], botsEnabled: true }),
    'bots.upNext.unseen': () => ({ unseen: {} }),
    'bots.groups.list': () => ({ groups: [] }),
    'bots.chatTree': () => tree,
    'bots.tools.list': () => ({ agent: 'claude', own: [{ name: 'linear', detail: 'https://mcp.linear.app/mcp', remote: true, signIn: { state: 'signed-out' } }], inherited: [{ name: 'github' }, { name: 'figma', plugin: true }] }),
    'bots.skillProjects.scan': () => ({ projects: [{ repoId: 'repo-1', name: 'site', status: 'local', skillsDir: '/w/site/.claude/skills', skills: [{ name: 'review', description: 'Review a pull request' }] }], own: { skillsDir: '/h/scout/.agents/skills', skills: [{ name: 'triage', description: 'Sort', folder: '/h/scout/.agents/skills/triage', loadedBy: ['claude'] }], agentOnly: [] } }),
  };
  const bots = new OrcaBots({
    call: (method, params) => {
      calls.push({ method, params: params as Record<string, unknown> });
      return Promise.resolve(answers[method]?.(params as Record<string, unknown>) ?? {});
    },
    connected: () => true,
    changed: () => undefined,
    pageChanged: () => undefined,
    worktrees: () => [],
    projects: () => [{ id: 'repo-1', name: 'site' }, { id: 'repo-2', name: 'docs' }],
  });
  await bots.refresh();
  assert.deepEqual([...bots.sessions()].sort(), ['home-2', 'side-1'], 'the closed Home Chat is not held');
  assert.deepEqual(bots.view().bots[0]?.skillProjects, ['repo-1']);
  const page = (await bots.page('a'))!;
  assert.deepEqual(page.missing, []);
  assert.deepEqual(calls.find((one) => one.method === 'bots.skillProjects.scan')?.params, { repoIds: ['repo-1'], botId: 'a' });
  assert.deepEqual(page.tools, { agent: 'claude', own: [{ name: 'linear', detail: 'https://mcp.linear.app/mcp', remote: true, signIn: 'signed-out' }], inherited: [{ name: 'github', plugin: false }, { name: 'figma', plugin: true }], hostMcpServers: null });
  assert.deepEqual(page.skills, { own: { skillsDir: '/h/scout/.agents/skills', skills: [{ name: 'triage', description: 'Sort' }] }, projects: [{ repoId: 'repo-1', name: 'site', status: 'local', skills: [{ name: 'review', description: 'Review a pull request' }] }] });
  assert.deepEqual(page.projects, [{ id: 'repo-1', name: 'site' }, { id: 'repo-2', name: 'docs' }]);
  calls.length = 0;
  await bots.tool('a', { kind: 'add', source: ' npx -y @acme/notes-server ' });
  await bots.tool('a', { kind: 'remove', name: 'linear' });
  await bots.tool('a', { kind: 'host', enabled: true });
  await bots.edit('a', { skillProjects: ['repo-1', 'repo-2', 'repo-2'] });
  assert.deepEqual(
    calls.filter((one) => one.method.startsWith('bots.tools.') || one.method === 'bots.update').map((one) => [one.method, one.params]),
    [
      ['bots.tools.add', { botId: 'a', source: 'npx -y @acme/notes-server' }],
      ['bots.tools.remove', { botId: 'a', name: 'linear' }],
      ['bots.tools.setHostMcpServers', { botId: 'a', enabled: true }],
      ['bots.update', { botId: 'a', updates: { skillProjects: ['repo-1', 'repo-2'] } }],
    ],
  );
  await assert.rejects(bots.tool('a', { kind: 'add', source: '   ' }), /Paste the server’s address/);
  bots.stop();
});

test('Orca’s tools and skills in Mozel’s shapes: a sign-in said in three words, "Your MCP servers" only where Orca offers it, a project gone said so', () => {
  const tools = toolsOf({ agent: 'codex', own: [{ name: 'a', detail: 'x', remote: false }, { name: '', detail: 'nameless' }, { name: 'b', detail: 'https://b', remote: true, signIn: { state: 'lost', problem: 'expired' } }], inherited: [], hostMcpServers: false });
  assert.deepEqual(tools, { agent: 'codex', own: [{ name: 'a', detail: 'x', remote: false, signIn: null }, { name: 'b', detail: 'https://b', remote: true, signIn: 'lost' }], inherited: [], hostMcpServers: false });
  assert.equal(toolsOf({}).hostMcpServers, null);
  const skills = skillsOf({ projects: [{ repoId: 'r', name: 'r', status: 'missing', skillsDir: null, skills: [] }, { repoId: 's', status: 'remote' }] });
  assert.deepEqual(skills, { own: null, projects: [{ repoId: 'r', name: 'r', status: 'missing', skills: [] }, { repoId: 's', name: 's', status: 'remote', skills: [] }] });
});
