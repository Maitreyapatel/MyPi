import { expect, test } from 'vitest';
import { McpClient } from '@earendil-works/pi-mcp';
import { createInMemoryTransportPair } from '@earendil-works/pi-mcp/testing';
import { McpServer, memoryTools, ROUTES, ToolError, type Call, type Tool } from '@mypi/mcp';

/** Wire our server to Pi's real MCP client through an in-memory pair. */
async function connect(tools: Tool[], roots?: string[]) {
  const { client: clientSide, server: serverSide } = createInMemoryTransportPair();
  const sent: string[] = [];
  const server = new McpServer({
    name: 'mypi',
    version: '0.0.0',
    instructions: 'Use MyPi.',
    tools,
    cwd: '/start',
    send: (line) => {
      sent.push(line);
      void serverSide.send(JSON.parse(line));
    },
  });
  serverSide.onMessage((m) => server.receive(JSON.stringify(m)));
  await serverSide.start();
  const client = new McpClient({
    name: 'test',
    version: '1',
    ...(roots
      ? { roots: roots.map((uri) => ({ uri })), capabilities: { roots: { listChanged: true } } }
      : {}),
  });
  await client.connect(clientSide);
  return { client, server, sent };
}
const echo: Tool = {
  name: 'echo',
  description: 'Echo.',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  async run(args, ctx) {
    if (args.text === 'fail') throw new ToolError('Not like that.');
    return `${String(args.text)} in ${ctx.cwd()}`;
  },
};
test('initialize, list, ping and call work with a real MCP client', async () => {
  const { client } = await connect([echo]);
  expect(client.serverInfo?.name).toBe('mypi');
  expect(client.instructions).toBe('Use MyPi.');
  expect(client.protocolVersion).toBe('2025-11-25');
  expect((await client.listTools()).map((t) => t.name)).toEqual(['echo']);
  await client.ping();
  expect(await client.callTool('echo', { text: 'hi' })).toEqual({
    content: [{ type: 'text', text: 'hi in /start' }],
  });
  // A tool's problem is an answer the agent can read, not a protocol error.
  expect(await client.callTool('echo', { text: 'fail' })).toEqual({
    content: [{ type: 'text', text: 'Not like that.' }],
    isError: true,
  });
  await expect(client.callTool('nope', {})).rejects.toThrow(/No tool nope/);
  await expect(client.request('resources/list')).rejects.toThrow(/No method/);
  await client.close();
});
test('the project folder comes from the client’s roots when it offers them', async () => {
  const { client } = await connect([echo], ['file:///work/repo']);
  await new Promise((r) => setTimeout(r, 20));
  expect((await client.callTool('echo', { text: 'x' })).content).toEqual([
    { type: 'text', text: 'x in /work/repo' },
  ]);
  await client.close();
});
test('an older protocol version is answered in kind; garbage gets a parse error', async () => {
  const lines: string[] = [];
  const server = new McpServer({
    name: 'mypi',
    version: '0',
    instructions: '',
    tools: [],
    send: (l) => lines.push(l),
  });
  server.receive(
    '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{}}}',
  );
  server.receive(
    '{"jsonrpc":"2.0","id":2,"method":"initialize","params":{"protocolVersion":"1999-01-01"}}',
  );
  server.receive('not json');
  await new Promise((r) => setTimeout(r, 0));
  const replies = lines.map(
    (l) =>
      JSON.parse(l) as {
        id: unknown;
        result?: { protocolVersion: string };
        error?: { code: number };
      },
  );
  expect(replies[0]!.result!.protocolVersion).toBe('2025-06-18');
  expect(replies[1]!.result!.protocolVersion).toBe('2025-11-25');
  expect(replies[2]).toMatchObject({ id: null, error: { code: -32700 } });
});
test('a cancelled call stops and gets no answer', async () => {
  let aborted = false;
  const slow: Tool = {
    name: 'slow',
    description: 'Slow.',
    inputSchema: { type: 'object' },
    run: (_args, ctx) =>
      new Promise((_resolve, reject) =>
        ctx.signal.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        }),
      ),
  };
  const lines: string[] = [];
  const server = new McpServer({
    name: 'mypi',
    version: '0',
    instructions: '',
    tools: [slow],
    send: (l) => lines.push(l),
  });
  server.receive(
    '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"slow","arguments":{}}}',
  );
  server.receive('{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":7}}');
  await new Promise((r) => setTimeout(r, 10));
  expect(aborted).toBe(true);
  expect(lines).toEqual([]);
});

test('memory_search and memory_brief name their agent and send their session as a hint', async () => {
  const calls: [string, Record<string, unknown>][] = [];
  const call = (async (route: string, body: Record<string, unknown>) => {
    calls.push([route, body]);
    return route === '/recall' ? { text: 'the brief' } : { items: [], archive: [] };
  }) as Call;
  const { client } = await connect(memoryTools('codex', call, 'codex:mcp-7'));
  await client.callTool('memory_search', { query: 'deploy' });
  await client.callTool('memory_brief', {});
  // 0.27: the daemon knows the real session from the hooks; an older one ignores both fields.
  expect(calls).toEqual([
    [
      '/memory/search',
      { query: 'deploy', cwd: '/start', archive: false, agent: 'codex', session: 'codex:mcp-7' },
    ],
    [
      '/recall',
      {
        agent: 'codex',
        session: 'codex:mcp-7',
        cwd: '/start',
        prompt: '',
        first: true,
        fullBrief: true,
        exclude: [],
      },
    ],
  ]);
  // The routes this server may call. A new one is a decision: see tests/app/agent-tools.test.ts.
  expect([...ROUTES].sort()).toEqual([
    '/evidence/get',
    '/goals/propose',
    '/goals/read',
    '/memory/edit',
    '/memory/episodes',
    '/memory/expert',
    '/memory/forget',
    '/memory/save',
    '/memory/search',
    '/memory/undo',
    '/recall',
    '/research/answer',
    '/research/get',
    '/research/list',
    '/research/note',
    '/research/questions',
    '/research/report',
    '/research/start',
    '/threads/ask',
    '/threads/read',
  ]);
  await client.close();
});

test('evidence_show asks for this folder’s evidence, and gives the word, the reasons, then the card', async () => {
  const calls: [string, Record<string, unknown>][] = [];
  let answer: Record<string, unknown> = {
    status: 'partial',
    card: '<!-- mypi-evidence v1 -->\n### MyPi evidence: partial\n\n<sub>x</sub>\n\n<!-- mypi-evidence-record\n{"v":1}\n-->\n',
    summary: ['MyPi evidence: partial', '- 1 file changed after the check: `a.ts`.'],
  };
  const call = (async (route: string, body: Record<string, unknown>) => {
    calls.push([route, body]);
    return answer;
  }) as Call;
  const { client } = await connect(memoryTools('claude-code', call, 'claude:s-1'));
  const tool = (await client.listTools()).find((t) => t.name === 'evidence_show')!;
  expect(tool.inputSchema.required ?? []).toEqual([]);
  expect(tool.annotations).toMatchObject({ readOnlyHint: true });
  // When to call it, in two sentences.
  expect(tool.description!.split(/(?<=\.)\s+/)).toHaveLength(2);
  const text = async () =>
    ((await client.callTool('evidence_show', {})).content as { text: string }[])[0]!.text;
  // The record kept at the card's end is for servers: an agent reads the card.
  expect(await text()).toBe(
    'MyPi evidence: partial\n- 1 file changed after the check: `a.ts`.\n\n<!-- mypi-evidence v1 -->\n### MyPi evidence: partial\n\n<sub>x</sub>',
  );
  expect(calls).toEqual([
    ['/evidence/get', { cwd: '/start', agent: 'claude-code', session: 'claude:s-1' }],
  ]);
  // 0.33: a card that waits for the person's yes says who posts it. The tool never does.
  const card = answer;
  answer = { ...card, choice: { may: 'ask' } };
  expect(await text()).toMatch(
    /<sub>x<\/sub>\n\nThe person can post this card on the pull request with `mypi evidence`\.$/,
  );
  for (const may of ['yes', 'no']) {
    answer = { ...card, choice: { may } };
    expect(await text()).not.toContain('can post this card');
  }
  expect(calls.every(([route]) => route === '/evidence/get')).toBe(true);
  answer = {
    status: 'none',
    card: null,
    summary: ['MyPi has no evidence of the work on this branch yet.', 'Run a check here.'],
    choice: { may: 'ask' },
  };
  expect(await text()).toBe(
    'MyPi has no evidence of the work on this branch yet.\nRun a check here.',
  );
  await client.close();
});
test('a note that an agent writes says who wrote it, and passes on that it stays with its person', async () => {
  const seen: [string, Record<string, unknown>][] = [];
  const note =
    'It has words of a note you keep, so it stays yours. To share it: `mypi memory share 7`.';
  const call = (async (route: string, body: Record<string, unknown>) => {
    seen.push([route, body]);
    return { id: 7, kind: 'project', type: 'fact', batch: 'b1', note };
  }) as unknown as Call;
  const { client } = await connect(memoryTools('claude-code', call, 'claude:s1'));
  const said = async (tool: string, args: Record<string, unknown>) =>
    JSON.stringify((await client.callTool(tool, args)).content);
  expect(await said('memory_save', { text: 'The export stops in March' })).toContain(note);
  expect(await said('memory_correct', { id: 3, text: 'It stops in May' })).toContain(note);
  const by = { agent: 'claude-code', session: 'claude:s1', cwd: '/start' };
  expect(seen).toMatchObject([
    ['/memory/save', { ...by, source: 'tool:claude-code' }],
    ['/memory/edit', { ...by, id: 3 }],
  ]);
  await client.close();
});
