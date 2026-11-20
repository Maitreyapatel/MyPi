import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ChatService, type ChatServiceDeps, type ChatSession } from '@mypi/assistant';
import { AgentChatSession, forgetDetected } from '@mypi/harness';
import { Items, openDb } from '@mypi/memory';
import { MYPI } from '../helpers/cli.js';
import { CLAUDE_CHATTER, CODEX_CHATTER, fakeAgents } from '../helpers/fake-agents.js';
import { waitFor } from '../helpers/research.js';
import { tempDir } from '../helpers/tmp.js';

// 0.23: Ask MyPi (and the setup chat) answered by Claude Code or Codex: the reply streams, MyPi's
// own tools act (a saved note is journaled and can be undone), and a chat opened again continues.
let dir: { path: string; cleanup: () => Promise<void> };
beforeEach(async () => {
  dir = await tempDir('mypi-agent-chat-');
  forgetDetected();
});
afterEach(async () => {
  await dir.cleanup();
});
const SCRIPT = {
  turn1: [
    { tool: 'memory', args: { op: 'save', text: 'Deploys happen on Fridays', type: 'fact' } },
    { text: 'Saved that for you.' },
  ],
  reopened: [{ text: 'You told me deploys happen on Fridays.' }],
};

describe.each([
  ['claude-code', { claude: { run: CLAUDE_CHATTER } }],
  ['codex', { codex: { run: CODEX_CHATTER } }],
] as const)('a chat with %s', (agent, programs) => {
  it('streams, uses MyPi tools, and continues after the chat is opened again', async () => {
    const bin = fakeAgents(dir.path, programs);
    const log = join(dir.path, 'calls.jsonl');
    const env = {
      ...process.env,
      PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      FAKE_SCRIPT: JSON.stringify(SCRIPT),
      FAKE_LOG: log,
    };
    const db = openDb(join(dir.path, 'mypi.sqlite'));
    const items = new Items(db);
    const events: { type: string; [k: string]: unknown }[] = [];
    const deps: ChatServiceDeps = {
      db,
      dir: join(dir.path, 'chats'),
      agentDir: join(dir.path, 'agent'),
      model: () => ({ provider: agent, model: 'default', reasoning: 'low' }),
      emit: (type, data) => events.push({ type, ...data }),
      memory: { db, items, search: async (q) => items.list({ query: q }), changed: () => {} },
      call: async () => ({}),
      session: async (options) =>
        (await AgentChatSession.create(agent, options, {
          launcher: [MYPI],
          env,
        })) as unknown as ChatSession,
    };
    const done = (n: number) =>
      waitFor(() => events.filter((e) => e.type === 'chat.done').length >= n, 20_000);
    let service = new ChatService(deps);
    try {
      const chat = service.create();
      await service.send(chat.id, 'Remember that deploys happen on Fridays');
      await done(1);
      expect(events.find((e) => e.type === 'chat.done')!.error).toBeNull();
      const deltas = events
        .filter((e) => e.type === 'chat.delta')
        .map((e) => e.text)
        .join('');
      expect(deltas).toBe('Saved that for you.');
      expect(events.some((e) => e.type === 'chat.tool' && e.tool === 'memory')).toBe(true);
      expect(items.list({ query: 'Fridays' })).toHaveLength(1);
      const detail = await service.detail(chat.id);
      expect(detail.messages.map((m) => m.role)).toEqual(['user', 'tool', 'assistant']);
      expect(detail.messages[0]!.text).toBe('Remember that deploys happen on Fridays');
      expect(detail.actions).toMatchObject([{ kind: 'memory.save', status: 'done', turn: 1 }]);
      expect(await service.undo(chat.id, { turn: 1 })).toEqual({ undone: 1 });
      expect(items.list({ query: 'Fridays' })).toHaveLength(0);
      // A daemon restart: the next message starts a new program, with the chat so far as context.
      service.dispose();
      service = new ChatService(deps);
      await service.send(chat.id, 'What did I tell you?');
      await done(2);
      const messages = readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { message?: string })
        .filter((m) => m.message);
      expect(messages.at(-1)!.message).toContain('Earlier in this chat');
      expect(messages.at(-1)!.message).toContain('Saved that for you.');
      const again = await service.detail(chat.id);
      expect(again.messages.at(-1)).toMatchObject({
        role: 'assistant',
        text: 'You told me deploys happen on Fridays.',
      });
    } finally {
      service.dispose();
      db.close();
    }
  }, 60_000);
});
