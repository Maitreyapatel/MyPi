import { expect, test } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ChatService, chatScopes, type ChatServiceDeps } from '@mypi/assistant';
import { Board, Ideas, TaskStore } from '@mypi/research';
import { Items } from '@mypi/memory';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeRequest,
  type Reply,
} from '../helpers/fake-openai.js';
import { setup, waitFor } from '../helpers/research.js';

const lastIsTool = (r: FakeRequest) => r.messages.at(-1)?.role === 'tool';
async function service(
  db: ChatServiceDeps['db'],
  root: string,
  reply: (r: FakeRequest, i: number) => Reply,
  call: ChatServiceDeps['call'],
) {
  const llm = await fakeOpenAI(reply);
  const agentDir = join(root, 'chat-agent');
  await configureAgent(agentDir, llm.url);
  const events: { type: string; [k: string]: unknown }[] = [];
  const items = new Items(db);
  const holder: { svc?: ChatService } = {};
  const scopes = chatScopes({
    db,
    worktrees: join(root, 'worktrees'),
    isolation: () => 'worktree',
    protect: [],
    seen: (chat, seq) => holder.svc!.seen(chat, seq),
  });
  const svc = new ChatService({
    db,
    dir: join(root, 'chats'),
    agentDir,
    model: () => ({ provider: 'fixture', model: 'fixture', reasoning: 'off' }),
    emit: (type, data) => events.push({ type, ...data }),
    memory: { db, items, search: async () => [], changed: () => {} },
    call,
    scope: scopes,
  });
  holder.svc = svc;
  const done = (n: number) =>
    waitFor(() => events.filter((e) => e.type === 'chat.done').length >= n, 20_000);
  return { llm, svc, events, done };
}

test('talking to the lead: owner-authority plan edits, what changed since last time, the lease and a chat event', async () => {
  const { dir, db, store, task } = await setup('experiments: 3   agents: 1');
  const ideas = new Ideas(db);
  const board = new Board(db);
  let lease = 0;
  const { llm, svc, events, done } = await service(
    db,
    dir.path,
    (r, i) => {
      if (lastIsTool(r)) return { text: 'Added caching as the top idea.' };
      lease = new TaskStore(db).get(task.id)!.leadState.chatUntil ?? 0;
      return i === 0
        ? {
            toolCalls: [
              {
                name: 'plan',
                arguments: { ops: [{ op: 'add', title: 'Cache the parser', priority: 1 }] },
              },
            ],
          }
        : { text: 'Still going.' };
    },
    async () => ({}),
  );
  try {
    const chat = svc.create('run', task.id);
    board.event(task.id, 'research.kept', { n: 1, metric: 90, hypothesis: 'halve x' });
    await svc.send(chat.id, 'Make caching the top priority');
    await done(1);
    const first = messageText(llm.requests[0]!.messages.at(-1)!.content);
    expect(first).toContain('Run speed');
    expect(first).toContain('Since you last talked (first time)');
    expect(first).toContain('#1');
    expect(lease).toBeGreaterThan(Date.now());
    expect(store.get(task.id)!.leadState.chatUntil).toBe(0);
    const added = ideas.list(task.id).find((i) => i.title === 'Cache the parser')!;
    expect(added).toMatchObject({ createdBy: 'owner', priority: 1 });
    expect(ideas.ownerRecent(added.id)).toBe(true);
    const chatEvent = board.since(0, 100, task.id).find((e) => e.type === 'research.chat')!;
    expect(chatEvent.data).toMatchObject({ owner: 'Make caching the top priority', wake: false });
    expect(String(chatEvent.data.reply)).toContain('Added caching');
    // The second turn only hears what is new.
    await svc.send(chat.id, 'Anything new?');
    await done(2);
    const second = messageText(llm.requests.at(-1)!.messages.at(-1)!.content);
    expect(second).not.toContain('#1 kept');
    expect(second).toContain('nothing new');
    expect(events.some((e) => e.type === 'chat.tool' && e.tool === 'plan')).toBe(true);
  } finally {
    svc.dispose();
    db.close();
    await llm.close();
    await dir.cleanup();
  }
}, 40_000);

test('setting up by chat: look at the repo, fix a bad spec, propose a Start card, and the chat becomes the lead chat', async () => {
  const { dir, db, repo } = await setup('experiments: 3   agents: 1');
  const GOOD =
    '# Goal\nLower the score.\n\n# Metric\ncommand: node metric.js\nparse: json:score\ndirection: minimize\n\n# Scope\neditable: a.json, b.json\nread-only: metric.js\n';
  const launched: Record<string, unknown>[] = [];
  const { llm, svc, events, done } = await service(
    db,
    dir.path,
    (r) => {
      const results = r.messages.filter((m) => m.role === 'tool').length;
      if (results === 0)
        return { toolCalls: [{ name: 'bash', arguments: { command: 'node metric.js' } }] };
      if (results === 1)
        return {
          toolCalls: [
            {
              name: 'propose_spec',
              arguments: {
                name: 'Score!',
                text: '# Goal\nx\n\n# Metric\ncommand: node metric.js\n',
              },
            },
          ],
        };
      if (results === 2)
        return { toolCalls: [{ name: 'propose_spec', arguments: { name: 'score', text: GOOD } }] };
      if (results === 3)
        return {
          toolCalls: [
            {
              name: 'propose_spec',
              arguments: {
                name: 'score',
                text: GOOD,
                files: [{ path: 'check.js', content: 'process.exit(0)' }],
              },
            },
          ],
        };
      if (results === 4)
        return {
          toolCalls: [
            {
              name: 'propose_spec',
              arguments: {
                name: 'score',
                text: GOOD.replace(
                  'node metric.js',
                  'node .mypi/research/score/check.js && node metric.js',
                ),
                files: [
                  { path: 'check.js', content: 'process.exit(0)' },
                  { path: 'helper.js', content: 'module.exports = 1' },
                ],
              },
            },
          ],
        };
      return { text: 'The metric prints 200 today. Here is the spec.' };
    },
    async (route, body) => {
      if (route === '/research/launch') {
        launched.push(body);
        return { task: { id: 'run-9', name: 'score' } };
      }
      return {};
    },
  );
  try {
    const chat = svc.create('setup', repo, 'New research');
    await svc.send(chat.id, 'Make the score lower');
    await done(1);
    const tools = [llm.requests.at(-1)!].flatMap((r) =>
      r.messages.filter((m) => m.role === 'tool').map((m) => messageText(m.content)),
    );
    expect(tools[0]).toContain('200');
    expect(tools[1]).toContain('The spec has a problem');
    expect(tools[2]).toContain('Start card');
    // Attached files must be run from the folder where runs find them; helpers they load need not be named.
    expect(tools[3]).toContain('Attached files live in .mypi/research/score/');
    expect(tools[4]).toContain('Start card');
    const { actions } = await svc.detail(chat.id);
    expect(actions.map((a) => a.status)).toEqual(['dismissed', 'proposed']);
    const card = actions[1]!;
    expect(card).toMatchObject({ kind: 'research.launch', summary: 'Start research “score”' });
    expect(card.detail).toContain('command: node .mypi/research/score/check.js && node metric.js');
    const worktree = join(dir.path, 'worktrees', `setup-${chat.id.slice(0, 8)}`);
    expect(existsSync(worktree)).toBe(true);
    // The agent works inside the scratch copy.
    expect(messageText(llm.requests[0]!.messages[0]!.content)).toContain(worktree);
    const decided = await svc.decide(chat.id, card.id, true);
    expect(decided.task).toBe('run-9');
    expect(launched[0]).toMatchObject({
      repo,
      name: 'score',
      overwrite: true,
      files: [
        { path: '.mypi/research/score/check.js', content: 'process.exit(0)' },
        { path: '.mypi/research/score/helper.js', content: 'module.exports = 1' },
      ],
    });
    expect(svc.get(chat.id)).toMatchObject({ scope: 'run', ref: 'run-9', title: 'Lead: score' });
    await waitFor(() => !existsSync(worktree));
    expect(events.some((e) => e.type === 'chat.state' && e.actions)).toBe(true);
  } finally {
    svc.dispose();
    db.close();
    await llm.close();
    await dir.cleanup();
  }
}, 40_000);

test('setting up by chat: the spec is checked in a fresh copy, and a failing check goes back to the agent', async () => {
  const { dir, db, repo } = await setup('experiments: 3   agents: 1');
  // The agent wrote verify.js in its scratch copy but forgot to attach it: a run's copies won't have it.
  const SPEC =
    '# Goal\nLower the score.\n\n# Metric\ncommand: node .mypi/research/score/verify.js && node metric.js\nparse: json:score\ndirection: minimize\n\n# Scope\neditable: a.json, b.json\nread-only: metric.js\n';
  const { llm, svc, done } = await service(
    db,
    dir.path,
    (r) => {
      const results = r.messages.filter((m) => m.role === 'tool').length;
      if (results === 0)
        return { toolCalls: [{ name: 'propose_spec', arguments: { name: 'score', text: SPEC } }] };
      if (results === 1)
        return {
          toolCalls: [
            {
              name: 'propose_spec',
              arguments: {
                name: 'score',
                text: SPEC,
                files: [{ path: 'verify.js', content: 'process.exit(0)' }],
              },
            },
          ],
        };
      return { text: 'Here is the spec.' };
    },
    async () => ({}),
  );
  try {
    const chat = svc.create('setup', repo, 'New research');
    await svc.send(chat.id, 'Make the score lower');
    await done(1);
    const tools = llm.requests
      .at(-1)!
      .messages.filter((m) => m.role === 'tool')
      .map((m) => messageText(m.content));
    expect(tools[0]).toContain('Not shown yet');
    expect(tools[0]).toContain("is missing in the run's copy");
    expect(tools[1]).toContain('Start card');
    expect(tools[1]).toContain('Checked in a copy: metric 200');
    const { actions } = await svc.detail(chat.id);
    expect(actions).toHaveLength(1);
    expect(actions[0]!.detail).toContain('Checked in a copy: metric 200');
    // The check's copy is gone afterwards.
    expect(existsSync(join(dir.path, 'worktrees', `check-${chat.id.slice(0, 8)}`))).toBe(false);
  } finally {
    svc.dispose();
    db.close();
    await llm.close();
    await dir.cleanup();
  }
}, 40_000);

test('the setup copy and what the agent wrote there survive a restart; archiving removes it', async () => {
  const { dir, db, repo } = await setup('experiments: 3   agents: 1');
  const scorer = (r: FakeRequest): Reply =>
    lastIsTool(r)
      ? { text: 'Wrote the scorer.' }
      : {
          toolCalls: [
            {
              name: 'write',
              arguments: { path: '.mypi/research/score/score.js', content: 'console.log(1)\n' },
            },
          ],
        };
  const first = await service(db, dir.path, scorer, async () => ({}));
  const chat = first.svc.create('setup', repo, 'New research');
  const copy = join(dir.path, 'worktrees', `setup-${chat.id.slice(0, 8)}`);
  const file = join(copy, '.mypi', 'research', 'score', 'score.js');
  const second = { svc: undefined as ChatService | undefined, close: async () => {} };
  try {
    await first.svc.send(chat.id, 'Write a scorer');
    await first.done(1);
    expect(existsSync(file)).toBe(true);
    // A daemon restart: the chat comes back to the same copy.
    first.svc.dispose();
    const next = await service(
      db,
      dir.path,
      () => ({ text: 'Still here.' }),
      async () => ({}),
    );
    Object.assign(second, { svc: next.svc, close: () => next.llm.close() });
    await next.svc.send(chat.id, 'Is the scorer still there?');
    await next.done(1);
    expect(existsSync(file)).toBe(true);
    next.svc.archive(chat.id);
    await waitFor(() => !existsSync(copy));
  } finally {
    first.svc.dispose();
    second.svc?.dispose();
    db.close();
    await first.llm.close();
    await second.close();
    await dir.cleanup();
  }
}, 40_000);
