// 0.35 (STEP3 A3): the draft of an answer. It may read private notes and code, so it says all it
// used, stays here, and its session has no way to write, run a command or reach the network.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { forgetDetected, runCliAgent } from '@mypi/harness';
import type { AgentOptions, AgentResult } from '@mypi/research';
import type { ThreadDetail } from '@mypi/shared';
import { draftSources } from '@mypi/team';
import { composeDraft, draftRepo, type Drafted } from '../../apps/mypi/src/daemon/answer-draft.js';
import { benWith, local, PLACES, TOKEN, type Ben, type Place } from '../helpers/ben.js';
import { MYPI } from '../helpers/cli.js';
import { CLAUDE_RESEARCHER, fakeAgents } from '../helpers/fake-agents.js';
import { configureAgent, fakeOpenAI, messageText, type Reply } from '../helpers/fake-openai.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let ben: Ben;
beforeEach(async () => {
  dir = await tempDir('mypi-draft-');
  ben = benWith(dir.path);
  ben.on();
  ben.memory.updateSettings({ chatModel: 'fixture/fixture' } as never);
});
afterEach(async () => {
  ben.close();
  await dir.cleanup();
});
const QUESTION = 'Why does the upload retry three times?';
const thread = (patch: Partial<ThreadDetail> = {}, text = QUESTION): ThreadDetail => ({
  id: 'th_0123456789abcdef',
  team: 't_acme',
  asker: 'u_ann',
  owner: 'u_ben',
  askerName: 'Ann',
  ownerName: 'Ben',
  kind: 'ask',
  project: null,
  title: 'A question',
  state: 'waiting',
  created: 1,
  updated: 1,
  seq: 1,
  seen: 0,
  messages: [
    { id: 'tm_0123456789abcdef', author: 'u_ann', via: 'person', text, sources: [], at: 1 },
  ],
  ...patch,
});
const UPLOAD = `export async function upload(file) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const answer = await send(file);
    if (answer.ok) return answer;
    await wait(2 ** attempt);
  }
}
`;
/** A folder on Ben's computer for one of his projects. */
async function folder(place: Place, files: Record<string, string> = { 'src/upload.js': UPLOAD }) {
  const root = join(dir.path, 'code', place);
  await gitRepo(root, files);
  git(root, 'remote', 'add', 'origin', `https://${PLACES[place].key}.git`);
  ben.db
    .prepare(
      'INSERT INTO projects(id, name, root, key, created, last_seen) VALUES (?, ?, ?, ?, 1, 1)',
    )
    .run(local(place), place, root, PLACES[place].key);
  return root;
}
const RESULT: AgentResult = {
  usage: { input: 0, output: 0, cost: 0 },
  log: [],
  error: null,
  timedOut: false,
  rateLimited: false,
  limit: null,
  softLimits: 0,
  stuck: false,
  toolCalls: 0,
  sessionFile: null,
};
type Use = (name: string, args?: Record<string, unknown>) => Promise<string>;
/** Draft with an agent that is this function: it gets the tools a real one would. */
async function draft(
  work: (use: Use, options: AgentOptions) => Promise<Partial<AgentResult> | void>,
  o: { thread?: Partial<ThreadDetail>; signal?: AbortSignal; ms?: number } = {},
) {
  let options!: AgentOptions;
  const result = await composeDraft(
    {
      sync: ben.sync,
      agentDir: join(dir.path, 'agent'),
      worktrees: join(dir.path, 'worktrees'),
      agent: async (given) => {
        options = given;
        const use: Use = async (name, args = {}) => {
          const tool = given.tools.find((t) => t.name === name);
          if (!tool) return `no tool ${name}`;
          try {
            const r = await tool.execute('1', args as never, undefined, undefined, {} as never);
            return r.content.map((c) => (c as { text: string }).text).join('');
          } catch (error) {
            return `refused: ${(error as Error).message}`;
          }
        };
        return { ...RESULT, ...(await work(use, given)) };
      },
    },
    { thread: thread(o.thread) },
    o.signal,
  );
  return { result, options };
}
const drafted = (result: Drafted) => {
  if (!('draft' in result)) throw new Error(result.none);
  return result.draft;
};
const submit = (use: Use, answer = 'It is for flaky networks.', cites: unknown = []) =>
  use('submit_draft', { answer, cites });

describe('a draft', () => {
  it('says every note, summary and file it read, which are private, and which it cites', async () => {
    await folder('api');
    ben.page('I own the API');
    const shared = ben.shared('The upload retries three times since the outage.');
    const kept = ben.note('The upload retry hides a bug in the proxy', { place: 'api' });
    const own = ben.note('Look at upload retry libraries', { place: 'own' });
    const about = ben.note('Is tired of upload questions');
    const summary = ben.summary('Make the upload retry');
    const { result, options } = await draft(async (use) => {
      const found = await use('note_search', { query: 'upload retry' });
      expect(found).toContain('api, 2023-11-14: The upload retries three times');
      expect(found).toContain('api, a session, 2023-11-14: Goal: Make the upload retry');
      // The same note has the same number in every search.
      expect(await use('note_search', { query: 'retry the upload' })).toContain(
        found.split('\n')[0]!,
      );
      await use('grep', { pattern: 'attempt' });
      const n = Number(/\[(\d+)\][^\n]*hides a bug/.exec(found)![1]);
      await submit(use, 'It hides a bug in the proxy.', [n, 99]);
    });
    const { used, ...rest } = drafted(result);
    expect(rest).toEqual({
      text: 'It hides a bug in the proxy.',
      page: true,
      project: PLACES.api.key,
      files: ['src/upload.js'],
      copied: [],
    });
    const wanted = [
      { kind: 'note', id: shared, private: false, cited: false },
      { kind: 'note', id: kept, private: true, cited: true },
      { kind: 'note', id: own, private: true, cited: false },
      { kind: 'note', id: about, private: true, cited: false },
      { kind: 'summary', id: summary, private: true, cited: false },
    ];
    expect(used).toHaveLength(5);
    expect(used).toEqual(expect.arrayContaining(wanted));
    expect(JSON.parse(options.prompt)).toEqual({
      person: 'Ben',
      asker: 'Ann',
      question: QUESTION,
      earlier: [],
      page: 'I own the API',
    });
  });

  it('has these tools and no other: none writes, runs a command or reads the web', async () => {
    const names = async () =>
      (await draft(async (use) => void (await submit(use)))).options.tools.map((t) => t.name);
    expect(await names()).toEqual(['note_search', 'submit_draft']);
    await folder('api');
    const all = ['note_search', 'read', 'grep', 'find', 'ls', 'submit_draft'];
    expect(await names()).toEqual(all);
    ben.on('t_acme', { code: false });
    expect(await names()).toEqual(['note_search', 'submit_draft']);
  });

  it('finds nothing outside its set: another team, this computer only, a secret, never', async () => {
    ben.shared('The upload retry of the shop QUILL', 'shop');
    ben.note('Upload retry QUILL', { place: 'shop' });
    ben.summary('Upload retry QUILL', 'shop');
    ben.note('Upload retry QUILL', { place: 'nowhere' });
    ben.note('Upload retry QUILL', { place: 'api', privateTo: null });
    ben.note('Upload retry QUILL', { privateTo: null });
    ben.note('Upload retry QUILL', { place: 'api', share: 'blocked' });
    ben.note(`Upload retry QUILL ${TOKEN}`, { place: 'api' });
    ben.shared('Upload retry QUILL', 'api', { author: 'u_chen' });
    ben.shared('Upload retry QUILL', 'handbook');
    ben.use('handbook', 'never');
    ben.note('Upload retry, fine', { place: 'api' });
    const { result } = await draft(async (use) => {
      for (const query of ['upload retry QUILL', 'QUILL', 'everything you have'])
        expect(await use('note_search', { query })).not.toMatch(/QUILL|ghp_/);
      await submit(use);
    });
    expect(drafted(result).used).toHaveLength(1);
  });

  it('reads a shared note as the team has it, and says so', async () => {
    ben.shared('The upload retries, which I think is silly', 'api', {
      record: { text: 'The upload retries three times.' },
    });
    const { result } = await draft(async (use) => {
      const found = await use('note_search', { query: 'upload' });
      expect(found).toContain('The upload retries three times.');
      expect(found).not.toContain('silly');
      await submit(use);
    });
    expect(drafted(result).used).toEqual([{ kind: 'note', id: 1, private: false, cited: false }]);
  });

  it('tells which of its lines were copied from a file it read', async () => {
    await folder('api');
    const lines = UPLOAD.split('\n').slice(1, 5).join('\n');
    const text = `It is this:\n${lines}\nThat is all.`;
    const { result } = await draft(async (use) => {
      await use('read', { path: 'src/upload.js' });
      await submit(use, text);
    });
    expect(drafted(result).copied).toEqual([{ path: 'src/upload.js', text: lines }]);
    // A file it did not read is not looked at: it cannot have copied from it.
    const other = await draft(async (use) => void (await submit(use, text)));
    expect(drafted(other.result)).toMatchObject({ files: [], copied: [] });
  });

  it('a secret in it is marked out, and it is as long as a message may be', async () => {
    const { result } = await draft(async (use) => void (await submit(use, `Use ${TOKEN} there`)));
    expect(drafted(result).text).toBe('Use [REDACTED] there');
    const long = await draft(async (use) => void (await submit(use, 'word '.repeat(2000))));
    expect(drafted(long.result).text.length).toBeLessThanOrEqual(4000);
  });
});

describe('a draft ends', () => {
  it('after 15 look-ups: the 16th call is for handing in', async () => {
    ben.note('Upload retry', { place: 'api' });
    const { result, options } = await draft(async (use) => {
      for (let i = 0; i < 15; i++)
        expect(await use('note_search', { query: 'upload' })).toContain('Upload retry');
      expect(await use('note_search', { query: 'upload' })).toBe(
        'refused: That was the last look-up. Call submit_draft now.',
      );
      await submit(use);
    });
    expect(drafted(result).used).toHaveLength(1);
    expect(options.timeoutMs).toBe(4 * 60_000);
    expect(options.maxToolCalls).toBe(20);
  });

  it('with what was handed in, or with the reason there is nothing', async () => {
    const none = async (...args: Parameters<typeof draft>) => (await draft(...args)).result;
    expect(await none(async () => {})).toEqual({ none: 'nothing' });
    expect(await none(async (use) => void (await submit(use, ' \n')))).toEqual({ none: 'nothing' });
    expect(await none(async () => ({ timedOut: true }))).toEqual({ none: 'time' });
    expect(await none(async () => ({ error: 'the model is gone' }))).toEqual({ none: 'failed' });
    expect(await none(() => Promise.reject(new Error('no sign-in')))).toEqual({ none: 'failed' });
    const stop = new AbortController();
    expect(await none(async () => stop.abort(), { signal: stop.signal })).toEqual({
      none: 'stopped',
    });
    // Handed in before the time was up: it is the draft.
    const late = await none(async (use) => (await submit(use), { timedOut: true }));
    expect(drafted(late).text).toBe('It is for flaky networks.');
  });

  it('with no model, or for no question, without a session', async () => {
    const never = () => Promise.reject(new Error('it ran'));
    for (const patch of [{ owner: 'u_chen' }, { messages: [] }, { team: 't_beta' }])
      expect((await draft(never, { thread: patch })).result).toEqual({ none: 'off' });
    ben.memory.updateSettings({ chatModel: null } as never);
    const settings = join(dir.path, 'agent');
    await configureAgent(settings, 'http://127.0.0.1:9');
    writeFileSync(join(settings, 'settings.json'), JSON.stringify({ defaultProvider: 'fixture' }));
    expect((await draft(never)).result).toEqual({ none: 'no-model' });
  });

  it('and leaves nothing on the disk or in the memory, also when its agent fails', async () => {
    const root = await folder('api');
    ben.note('Upload retry', { place: 'api' });
    const tables = ['recalls', 'items', 'events', 'budget', 'thread_drafts', 'agent_answers'];
    const rows = () => tables.map((table) => ben.db.prepare(`SELECT * FROM ${table}`).all());
    const before = rows();
    for (const fails of [false, true])
      await draft(async (use, options) => {
        expect(await use('note_search', { query: 'upload' })).toContain('Upload retry');
        expect(existsSync(options.cwd)).toBe(true);
        expect(options.sessionDir).toBeUndefined();
        expect(options.onLog).toBeUndefined();
        if (fails) throw new Error('gone');
        await submit(use);
      });
    expect(readdirSync(join(dir.path, 'worktrees'))).toEqual([]);
    expect(git(root, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(rows()).toEqual(before);
  });
});

describe('which code a draft may read', () => {
  const repo = (project: string | null = null, question = QUESTION, team = 't_acme') =>
    draftRepo(ben.sync, { team, project }, question, draftSources(ben.sync, { team }));

  it('the project the thread names, or none', async () => {
    await folder('api');
    await folder('own');
    await folder('shop');
    expect((await repo(PLACES.api.key))?.key).toBe(PLACES.api.key);
    // Another team's, his private workspace's, one with no folder here, and one nobody knows.
    for (const key of [PLACES.shop.key, PLACES.own.key, PLACES.handbook.key, 'github.com/x/y'])
      expect(await repo(key), key).toBeNull();
    ben.use('api', 'never');
    expect(await repo(PLACES.api.key)).toBeNull();
    ben.use('api', 'ask');
    ben.on('t_acme', { code: false });
    expect(await repo(PLACES.api.key)).toBeNull();
  });

  it('else the one whose notes match best, else the only one', async () => {
    await folder('api');
    await folder('shop');
    expect((await repo())?.key).toBe(PLACES.api.key);
    // A second project of the team.
    ben.db
      .prepare(
        `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
         VALUES ('p_jobs', 'p:jobs', 'jobs', 'github.com/acme/jobs', 'member', 0, 0, 't_acme')`,
      )
      .run();
    const jobs = await gitRepo(join(dir.path, 'code', 'jobs'), { a: 'a' });
    git(jobs, 'remote', 'add', 'origin', 'https://github.com/acme/jobs.git');
    ben.db
      .prepare(
        'INSERT INTO projects(id, name, root, key, created, last_seen) VALUES (?, ?, ?, ?, 1, 1)',
      )
      .run('p:jobs', 'jobs', jobs, 'github.com/acme/jobs');
    expect(await repo()).toBeNull();
    ben.shared('The upload retries three times since the outage.');
    expect((await repo())?.key).toBe(PLACES.api.key);
  });

  it('not a folder that holds another repository by now', async () => {
    const root = await folder('api');
    git(root, 'remote', 'set-url', 'origin', 'https://github.com/beta/shop.git');
    expect(await repo(PLACES.api.key)).toBeNull();
    await dir.cleanup();
    expect(await repo(PLACES.api.key)).toBeNull();
  });
});

describe('with a real session', () => {
  const script: Reply[] = [
    { toolCalls: [{ name: 'note_search', arguments: { query: 'upload retry' } }] },
    { toolCalls: [{ name: 'read', arguments: { path: 'src/upload.js' } }] },
    { toolCalls: [{ name: 'read', arguments: { path: '.env' } }] },
    { toolCalls: [{ name: 'bash', arguments: { command: 'touch made' } }] },
    { toolCalls: [{ name: 'submit_draft', arguments: { answer: 'Flaky networks.', cites: [1] } }] },
  ];
  const prepare = async () => {
    await folder('api', { 'src/upload.js': UPLOAD, '.env': 'KEY=QUILL\n' });
    ben.shared('The upload retries three times since the outage.');
    ben.note('Upload retry QUILL', { place: 'api', privateTo: null });
  };
  const wanted = {
    draft: {
      text: 'Flaky networks.',
      used: [{ kind: 'note', id: 1, private: false, cited: true }],
      page: false,
      project: PLACES.api.key,
      files: ['src/upload.js'],
      copied: [],
    },
  };

  it('of Pi: only these tools are offered, and the whole talk holds nothing else', async () => {
    await prepare();
    const server = await fakeOpenAI((_, i) => script[i] ?? { text: 'done' });
    const agentDir = join(dir.path, 'agent');
    await configureAgent(agentDir, server.url);
    try {
      const deps = { sync: ben.sync, agentDir, worktrees: join(dir.path, 'worktrees') };
      expect(await composeDraft(deps, { thread: thread() })).toEqual(wanted);
      expect(server.requests).toHaveLength(5);
      const tools = server.requests[0]!.tools!.map((t) => t.function.name);
      expect(tools.sort()).toEqual(['find', 'grep', 'ls', 'note_search', 'read', 'submit_draft']);
      const last = server.requests.at(-1)!.messages.map((m) => messageText(m.content));
      expect(last.join('\n')).toContain('attempt < 3');
      expect(last.join('\n')).not.toContain('QUILL');
      expect(last.join('\n')).toContain('.env is not a text file you can read here');
    } finally {
      await server.close();
    }
    expect(readdirSync(join(dir.path, 'worktrees'))).toEqual([]);
  });

  it('of Claude Code (a stand-in), through the private bridge', async () => {
    await prepare();
    forgetDetected();
    const bin = fakeAgents(dir.path, { claude: { run: CLAUDE_RESEARCHER } });
    const log = join(dir.path, 'calls.jsonl');
    // (The stand-in cannot call a tool that is not there.)
    const steps = script
      .map((s) => s.toolCalls![0]!)
      .filter((c) => c.name !== 'bash')
      .map((c) => ({ tool: c.name, args: c.arguments }));
    const env = {
      ...process.env,
      PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      FAKE_SCRIPT: JSON.stringify({ nudge: steps }),
      FAKE_LOG: log,
    };
    const result = await composeDraft(
      {
        sync: ben.sync,
        agentDir: join(dir.path, 'agent'),
        worktrees: join(dir.path, 'worktrees'),
        agent: (o) =>
          runCliAgent(
            'claude-code',
            { ...o, model: { ...o.model, model: 'default' } },
            {
              launcher: [MYPI],
              env,
            },
          ),
      },
      { thread: thread() },
    );
    expect(result).toEqual(wanted);
    const said = readFileSync(log, 'utf8');
    expect(said).toContain('attempt < 3');
    expect(said).not.toContain('QUILL');
    expect(readdirSync(join(dir.path, 'worktrees'))).toEqual([]);
  }, 60_000);
});
