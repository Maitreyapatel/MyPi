import { expect, test } from 'vitest';
import { join } from 'node:path';
import { ChatService, type ChatServiceDeps } from '@mypi/assistant';
import { Items, openDb } from '@mypi/memory';
import { UserError } from '@mypi/shared';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeRequest,
  type Reply,
} from '../helpers/fake-openai.js';
import { tempDir } from '../helpers/tmp.js';
import { waitFor } from '../helpers/research.js';

const lastIsTool = (r: FakeRequest) => r.messages.at(-1)?.role === 'tool';
async function fixture(
  reply: (r: FakeRequest, i: number) => Reply,
  extra: Partial<ChatServiceDeps> = {},
) {
  const dir = await tempDir('mypi-chat-');
  const llm = await fakeOpenAI(reply);
  const agentDir = join(dir.path, 'agent');
  await configureAgent(agentDir, llm.url);
  const db = openDb(join(dir.path, 'mypi.sqlite'));
  const items = new Items(db);
  const events: { type: string; [k: string]: unknown }[] = [];
  const calls: { route: string; body: Record<string, unknown> }[] = [];
  const deps: ChatServiceDeps = {
    db,
    dir: join(dir.path, 'chats'),
    agentDir,
    model: () => ({ provider: 'fixture', model: 'fixture', reasoning: 'off' }),
    emit: (type, data) => events.push({ type, ...data }),
    memory: { db, items, search: async (q) => items.list({ query: q }), changed: () => {} },
    call: async (route, body) => {
      calls.push({ route, body });
      if (route === '/research/list')
        return {
          tasks: [
            {
              id: 'run-1',
              name: 'speed',
              kind: 'optimize',
              state: 'done',
              experiments: 3,
              kept: 1,
              baseline: 10,
              best: 8,
            },
          ],
        };
      if (route === '/research/start') return { task: { id: 'run-2', name: 'speed-2' } };
      return {};
    },
    ...extra,
  };
  const service = new ChatService(deps);
  const done = (n: number) =>
    waitFor(() => events.filter((e) => e.type === 'chat.done').length >= n, 20_000);
  const cleanup = async () => {
    service.dispose();
    db.close();
    await llm.close();
    await dir.cleanup();
  };
  return { dir, llm, db, items, events, calls, deps, service, done, cleanup };
}

test('a reply streams in coalesced deltas; a saved note is journaled and undone by turn', async () => {
  const f = await fixture((r) =>
    lastIsTool(r)
      ? { chunks: ['Saved ', 'that ', 'for ', 'you.'] }
      : {
          toolCalls: [
            {
              name: 'memory',
              arguments: { op: 'save', text: 'Deploys happen on Fridays', type: 'fact' },
            },
          ],
        },
  );
  try {
    const chat = f.service.create();
    await f.service.send(chat.id, 'Remember that deploys happen on Fridays');
    await f.done(1);
    const deltas = f.events
      .filter((e) => e.type === 'chat.delta')
      .map((e) => e.text)
      .join('');
    expect(deltas).toBe('Saved that for you.');
    expect(f.events.some((e) => e.type === 'chat.tool' && e.tool === 'memory')).toBe(true);
    expect(f.items.list({ query: 'Fridays' })).toHaveLength(1);
    const detail = await f.service.detail(chat.id);
    expect(detail.chat).toMatchObject({
      title: 'Remember that deploys happen on Fridays',
      turns: 1,
      state: 'idle',
    });
    expect(detail.messages.map((m) => m.role)).toEqual(['user', 'tool', 'assistant']);
    expect(detail.messages[0]!.text).toBe('Remember that deploys happen on Fridays'); // the context block is hidden
    expect(f.llm.requests[0]!.messages.map((m) => messageText(m.content)).join('\n')).toContain(
      'Memory map:',
    );
    expect(detail.actions).toMatchObject([
      { kind: 'memory.save', status: 'done', undoable: true, turn: 1 },
    ]);
    expect(await f.service.undo(chat.id, { turn: 1 })).toEqual({ undone: 1 });
    expect(f.items.list({ query: 'Fridays' })).toHaveLength(0);
    expect((await f.service.detail(chat.id)).actions[0]!.status).toBe('undone');
  } finally {
    await f.cleanup();
  }
}, 40_000);

test('starting a run and deleting notes for good wait for the owner; forgetting does not', async () => {
  const f = await fixture((r, i) => {
    if (lastIsTool(r)) return { text: 'Proposed both.' };
    return i === 0
      ? {
          toolCalls: [
            { name: 'research', arguments: { op: 'start', repo: '/code/shop', spec: 'speed' } },
            { name: 'memory', arguments: { op: 'purge', ids: [1, 2] } },
            { name: 'memory', arguments: { op: 'forget', ids: [3, 4] } },
          ],
        }
      : { text: 'ok' };
  });
  try {
    for (let n = 0; n < 4; n++)
      f.items.add(
        { kind: 'profile', type: 'fact', project: null, text: `old note ${n}`, source: 'user' },
        't',
      );
    const chat = f.service.create();
    await f.service.send(chat.id, 'Start the speed run and forget my old notes');
    await f.done(1);
    // Tools run in parallel, so order by kind.
    const actions = (await f.service.detail(chat.id)).actions.sort((a, b) =>
      b.kind.localeCompare(a.kind),
    );
    expect(actions.map((a) => [a.kind, a.status])).toEqual([
      ['research.start', 'proposed'],
      ['memory.purge', 'proposed'],
      ['memory.forget', 'done'],
    ]);
    expect(f.calls.some((c) => c.route === '/research/start')).toBe(false);
    expect(
      f.items
        .list()
        .map((i) => i.text)
        .sort(),
    ).toEqual(['old note 0', 'old note 1']);
    await f.service.decide(chat.id, actions[0]!.id, true);
    expect(f.calls.find((c) => c.route === '/research/start')?.body).toEqual({
      cwd: '/code/shop',
      name: 'speed',
    });
    await f.service.decide(chat.id, actions[1]!.id, true);
    expect(f.items.list()).toHaveLength(0);
    // Forgetting comes back with Undo; deleting for good does not.
    expect(await f.service.undo(chat.id, { action: actions[2]!.id })).toEqual({ undone: 1 });
    expect(await f.service.undo(chat.id, { action: actions[1]!.id })).toEqual({ undone: 0 });
    expect(f.items.list()).toHaveLength(2);
    await expect(f.service.decide(chat.id, actions[0]!.id, true)).rejects.toThrow('no longer open');
    // The next turn is told what the owner decided.
    await f.service.send(chat.id, 'thanks');
    await f.done(2);
    expect(messageText(f.llm.requests.at(-1)!.messages.at(-1)!.content)).toContain('applied');
  } finally {
    await f.cleanup();
  }
}, 40_000);

test('a message sent mid-turn queues; stop aborts; a new service reopens the chat; charts persist; the cap holds', async () => {
  let cap = 10;
  const f = await fixture(
    (r) => {
      const last = messageText(r.messages.at(-1)!.content);
      if (lastIsTool(r)) return { text: 'Here is the chart.' };
      if (last.includes('chart'))
        return { toolCalls: [{ name: 'show', arguments: { source: 'notes_over_time' } }] };
      if (last.includes('slow')) return { text: 'slow answer', delayMs: 3000 };
      return { text: `answer to ${last.slice(-12)}` };
    },
    { dailyTurns: () => cap },
  );
  try {
    f.items.add(
      { kind: 'profile', type: 'fact', project: null, text: 'a note', source: 'user' },
      't',
    );
    const chat = f.service.create();
    await f.service.send(chat.id, 'first slow one');
    await waitFor(() => f.llm.requests.length === 1);
    expect(await f.service.send(chat.id, 'second')).toEqual({ queued: 1 });
    await f.done(2);
    const turns = (await f.service.detail(chat.id)).messages
      .filter((m) => m.role === 'assistant')
      .map((m) => m.text);
    expect(turns).toEqual(['slow answer', 'answer to ... second'.replace('... ', '')]);
    await f.service.send(chat.id, 'another slow one');
    await waitFor(() => f.llm.requests.length === 3);
    f.service.stop(chat.id);
    await f.done(3);
    expect(f.events.filter((e) => e.type === 'chat.done').at(-1)!.error).toBe('Stopped.');
    // A fresh service (daemon restart) continues the same conversation from its file.
    f.service.dispose();
    const again = new ChatService(f.deps);
    await again.send(chat.id, 'draw a chart of my notes');
    await f.done(4);
    const history = f.llm.requests
      .at(-2)!
      .messages.map((m) => messageText(m.content))
      .join('\n');
    expect(history).toContain('first slow one');
    const detail = await again.detail(chat.id);
    const shown = detail.messages.find((m) => m.show);
    expect(shown?.show?.chart?.series[0]!.points).toHaveLength(1);
    expect(f.events.some((e) => e.type === 'chat.tool' && e.show)).toBe(true);
    cap = 0;
    await expect(again.send(chat.id, 'more')).rejects.toThrow('daily chat limit');
    again.dispose();
  } finally {
    await f.cleanup();
  }
}, 60_000);

test('a chat on a Pi with no model says so plainly, not in the provider words (0.32)', async () => {
  // As the newcomer met it: Pi's default model is OpenAI's, with no login.
  const notLoggedIn = async (): Promise<never> => {
    throw new UserError('Not logged in to openai.', 'Start mypi and type /login.');
  };
  const f = await fixture(() => ({ chunks: ['unused'] }), { session: notLoggedIn });
  try {
    const said = async (scope: 'global' | 'setup', text: string) => {
      const error = await f.service.send(f.service.create(scope).id, text).then(
        () => null,
        (e: UserError) => e,
      );
      return error && `${error.message}${error.fix ? ` ${error.fix}` : ''}`;
    };
    const login = 'Pi, which has no model here: run `mypi` and type /login.';
    expect(await said('global', 'What do I know about this project?')).toBe(
      `Ask MyPi runs on ${login}`,
    );
    // Today's "Ask MyPi to draft it", and the setup chat, are drafting.
    expect(await said('global', 'Draft this for me: make parse faster')).toBe(
      `Drafting runs on ${login} Or write the spec yourself: New run, then Write a spec.`,
    );
    expect(await said('setup', 'make parse faster')).toBe(
      `Drafting runs on ${login} Or write the spec yourself: New run, then Write a spec.`,
    );
    // No model chosen at all says the same.
    f.service.dispose();
    const none = new ChatService({ ...f.deps, model: () => null });
    await expect(none.send(none.create().id, 'hello')).rejects.toThrow(`Ask MyPi runs on ${login}`);
    none.dispose();
    // Another error keeps its own words.
    const other = new ChatService({
      ...f.deps,
      session: async () => {
        throw new UserError('Claude Code could not run: its sign-in expired.');
      },
    });
    await expect(other.send(other.create().id, 'hello')).rejects.toThrow(
      'Claude Code could not run: its sign-in expired.',
    );
    other.dispose();
  } finally {
    await f.cleanup();
  }
});
