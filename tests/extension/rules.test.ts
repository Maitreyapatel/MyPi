// Team rules at an edit in Pi (0.34, STEP2 R7): MyPi's extension asks for the rules of the file Pi
// edits or writes, never holding the tool, and adds them to the next model request, right after
// the newest user message. Pi has no field for added text at a tool call.
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import mypi from '../../packages/extension/src/index.js';

const cleanup: (() => void)[] = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});
const TEXT = 'Team rules for tests/a.test.ts: [m:7] Reset the database for each test file (Ann).';

async function setup(delay = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'mypi-ext-rules-'));
  const socket = join(dir, 'd.sock');
  const asked: Record<string, unknown>[] = [];
  const used: unknown[] = [];
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (part) => (body += String(part)));
    req.on('end', () => {
      if (req.url === '/events') return void res.writeHead(200);
      if (req.url === '/memory/used') used.push(JSON.parse(body));
      if (req.url !== '/rules/at') return void res.end('{}');
      const b = JSON.parse(body) as { paths: string[] };
      asked.push(b);
      const answer = (b.paths[0] ?? '').startsWith('tests/')
        ? {
            text: TEXT,
            rules: ['n_1'],
            lines: [
              {
                ref: 'm:7',
                label: 'convention · Ann',
                text: '[m:7] Reset the database for each test file (Ann).',
              },
            ],
          }
        : { text: null, rules: [], lines: [] };
      setTimeout(() => res.end(JSON.stringify(answer)), delay);
    });
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  cleanup.push(() => {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  const entries: [string, unknown][] = [];
  const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
  const pi = new Proxy(
    {
      registerCommand: (
        name: string,
        command: { handler: (args: string, ctx: unknown) => Promise<void> },
      ) => commands.set(name, command.handler),
      on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) =>
        handlers.set(name, [...(handlers.get(name) ?? []), fn]),
      events: { on: () => {}, emit: () => {} },
      appendEntry: (type: string, data: unknown) => entries.push([type, data]),
    } as Record<string, unknown>,
    { get: (target, key: string) => target[key] ?? (() => {}) },
  );
  const previous = process.env.MYPI_SOCKET;
  process.env.MYPI_SOCKET = socket;
  mypi(pi as never);
  process.env.MYPI_SOCKET = previous;
  const ctx = {
    ui: { setWidget() {}, setStatus() {}, notify() {} },
    hasUI: false,
    cwd: '/repo',
    sessionManager: { getSessionId: () => 's1', getEntries: () => [] },
  };
  /** Each handler of an event in turn; the last answer that is not undefined. */
  const emit = async (name: string, event: Record<string, unknown> = {}) => {
    let result: unknown;
    for (const fn of handlers.get(name) ?? []) {
      const answer = await fn({ type: name, ...event }, ctx);
      if (answer !== undefined) result = answer;
    }
    return result;
  };
  await emit('session_start');
  const command = (name: string, args: string) => commands.get(name)!(args, ctx);
  return { emit, asked, entries, used, command };
}
const turn = [
  { role: 'user', content: 'fix the tests', timestamp: 5 },
  { role: 'assistant', content: [], timestamp: 6 },
  { role: 'toolResult', content: [], timestamp: 7 },
];
const edit = (path: string, tool = 'edit') => ({
  toolName: tool,
  toolCallId: `c-${path}`,
  input: { path, oldText: 'a', newText: 'b' },
});

test('an edit of a file with a rule: the tool goes on at once, the rule comes in the next request', async () => {
  const pi = await setup();
  const started = Date.now();
  // Never blocks: no answer from MyPi's handler, and no wait for the daemon.
  expect(await pi.emit('tool_call', edit('tests/a.test.ts'))).toBeUndefined();
  expect(Date.now() - started).toBeLessThan(100);
  const result = (await pi.emit('context', { messages: turn })) as {
    messages: { role: string; customType?: string; content: unknown }[];
  };
  expect(pi.asked).toEqual([
    { agent: 'pi', session: 's1', cwd: '/repo', paths: ['tests/a.test.ts'] },
  ]);
  expect(result.messages.map((m) => m.customType ?? m.role)).toEqual([
    'user',
    'mypi.rules',
    'assistant',
    'toolResult',
  ]);
  expect(result.messages[1]!.content).toBe(TEXT);
  expect(pi.entries).toEqual([
    ['mypi.rules', expect.objectContaining({ anchor: 5, text: TEXT, refs: ['m:7'] })],
  ]);
  // The next request shows it again in the same place; it is not saved twice.
  const again = (await pi.emit('context', { messages: turn })) as { messages: unknown[] };
  expect(again.messages).toHaveLength(4);
  expect(pi.entries).toHaveLength(1);
});

test('only edit and write ask, and a file with no rule adds nothing', async () => {
  const pi = await setup();
  await pi.emit('tool_call', { toolName: 'read', toolCallId: 'r', input: { path: 'tests/a.ts' } });
  await pi.emit('tool_call', { toolName: 'bash', toolCallId: 'b', input: { command: 'ls' } });
  await pi.emit('tool_call', edit('src/a.ts', 'write'));
  expect(await pi.emit('context', { messages: turn })).toBeUndefined();
  expect(pi.asked.map((b) => b.paths)).toEqual([['src/a.ts']]);
  expect(pi.entries).toEqual([]);
});

test('a paused session asks for no rules and tells of no citation; one that goes on does', async () => {
  const pi = await setup();
  const answer = {
    message: { role: 'assistant', content: [{ type: 'text', text: 'As the team asks [m:7].' }] },
  };
  await pi.command('memory', 'pause');
  await pi.emit('tool_call', edit('tests/a.test.ts'));
  await pi.emit('message_end', answer);
  await pi.command('memory', 'resume');
  await pi.emit('message_end', answer);
  await expect.poll(() => pi.used).toEqual([{ session: 's1', cited: ['m:7'] }]);
  expect(pi.asked).toEqual([]);
});

test('a daemon that does not answer in time holds the next request at most 0.4 s', async () => {
  const pi = await setup(3000);
  await pi.emit('tool_call', edit('tests/a.test.ts'));
  const started = Date.now();
  expect(await pi.emit('context', { messages: turn })).toBeUndefined();
  expect(Date.now() - started).toBeLessThan(1000);
  expect(pi.entries).toEqual([]);
});
