// A run knows which notes it relied on (0.33, STEP1 E6). A real run with a scripted agent in a
// temporary repository, wired to memory as the run's worker wires it (`runMemory`), and answered
// by the background service's own routes. Nothing calls a model or leaves the computer.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Memory, type Row } from '@mypi/memory';
import { leadTools, runCoordinator, runEvidence } from '@mypi/research';
import { evidenceProblem, setMeta, type EvidenceV1 } from '@mypi/shared';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { runMemory, type RunCall } from '../../apps/mypi/src/research-memory.js';
import { teamHas } from '@mypi/team';
import { onServer } from '../helpers/on-server.js';
import { fakeAgent, seen, setup } from '../helpers/research.js';

const NOW = Date.UTC(2026, 11, 19, 12);
/** In a private note the run cites: it must reach no evidence record. */
const MARK = 'PRIVATE-MARKER-7f3a';
const SENTENCE = 'If a note shaped your change, name it in your summary by its [m:ID].';

type Run = Awaited<ReturnType<typeof setup>>;
let run: Run;
let memory: Memory;
let wired: ReturnType<typeof runMemory>;
const calls: [string, Record<string, unknown>][] = [];
const prompts = new Map<number, string>();
/** The notes of the test, by what they are for. */
const id = { team: 0, mine: 0, secret: 0, unused: 0, unseen: 0 };
const SESSION = 'research:lanes-1';

const rows = () =>
  (memory.db.prepare('SELECT * FROM recalls WHERE session = ? ORDER BY id').all(SESSION) as Row[]) //
    .map((r) => ({
      refs: JSON.parse(String(r.refs)) as string[],
      cited: JSON.parse(String(r.cited)) as string[],
      via: (JSON.parse(String(r.why)) as { via: string }[]).map((w) => w.via),
    }));
const cited = (note: number) => memory.items.get(note)!.cited;
const citedRows = () => [...new Set(rows().flatMap((r) => r.cited))].sort();
const evidence = (): Promise<EvidenceV1> =>
  runEvidence(
    {
      db: run.db,
      store: run.store,
      client: '0.33.0',
      person: 'Ann',
      detect: async () => null,
      now: () => NOW,
      has: teamHas(memory.db, memory.project(run.repo).id),
    },
    run.task.id,
  );

beforeAll(async () => {
  run = await setup('experiments: 1   agents: 1   metric timeout: 30s');
  // The run's records and the person's notes live in one memory, as on a real computer.
  memory = Memory.open({ vault: run.dir.path, sessions: join(run.dir.path, 'pi') });
  const note = (text: string, share: 'shared' | 'local', author: string | null) => {
    const item = memory.remember(text, { cwd: run.repo, kind: 'project', type: 'lesson' });
    memory.db
      .prepare('UPDATE items SET share = ?, author = ?, created = ? WHERE id = ?')
      .run(share, author, NOW - 86_400_000, item.id);
    return item.id;
  };
  memory.db
    .prepare("INSERT INTO team_users(id, name) VALUES ('u-chen', 'Chen'), ('u-ann', 'Ann')")
    .run();
  setMeta(memory.db, 'team.me', 'u-ann');
  // Every lane searches for its goal, "Lower the score.", before its agent starts.
  id.team = note('Halving x lowers the score of a.json.', 'shared', 'u-chen');
  id.mine = note('The score counts a.json and b.json together.', 'shared', null);
  id.secret = note(`My own way to lower the score: ${MARK}.`, 'local', null);
  id.unused = note('The score is printed by metric.js as JSON.', 'shared', 'u-chen');
  // Never found by this run: it shares no word with the goal or with a search.
  id.unseen = note('Zebra quartz xylophone.', 'shared', 'u-chen');
  // The team has all of them but the private one.
  const project = memory.project(run.repo).id;
  onServer(memory.db, project, id.mine, { author: 'u-ann' });
  for (const n of [id.team, id.unused, id.unseen])
    onServer(memory.db, project, n, { author: 'u-chen' });

  // The background service's own handlers for the two routes a run calls, without a socket.
  const routes = new Map<string, (body: Record<string, unknown>) => unknown>();
  memoryRoutes({
    memory,
    routes,
    jobs: { queue: async () => undefined, extractSoon: () => {} },
    events: { emit: () => {}, on: () => () => {} },
  } as unknown as DaemonContext);
  const call: RunCall = async (route, body) => {
    calls.push([route, body]);
    return (await routes.get(route)!(body)) as never;
  };
  wired = runMemory(run.task, run.store, call);
}, 60_000);
afterAll(async () => {
  memory.close();
  run.db.close();
  await run.dir.cleanup();
});

describe('a run that searched memory and cited what it found', () => {
  it('has relied on nothing before it searched', async () => {
    expect(rows()).toEqual([]);
    expect((await evidence()).relied).toEqual({ shared: [], private: 0, shown: 0 });
  });

  it('shows each lane its notes with their ids, and logs each search for the run', async () => {
    const agent = fakeAgent(
      {
        1: {
          calls: [{ tool: 'memory_search', args: { query: 'which file lowers the score' } }],
          files: { 'a.json': '{"x": 50}\n' },
          // A shared note of a teammate, a private one, one this run never saw, and no note.
          submit: `halve x, as [m:${id.team}] and [m:${id.secret}] say; not [m:${id.unseen}] or [m:99999]`,
          cause: `x is high [m:${id.team}]`,
        },
      },
      prompts,
    );
    const final = await runCoordinator(run.task.id, {
      ...run.deps,
      agent,
      memorySearch: wired.search,
      summarize: async () => ({
        lessons: [`Halving x worked, as [m:${id.mine}] let expect.`],
        next: [],
      }),
    });
    expect(final).toMatchObject({ state: 'done', kept: 1, best: 150 });

    // The prompt: the heading, the one sentence, then a line a note with its id and its author.
    const section = /# Notes from memory\n([^]*?)\n\n/.exec(prompts.get(1)!)![1]!.split('\n');
    expect(section[0]).toBe(SENTENCE);
    expect(section.slice(1).sort()).toEqual(
      [
        `- [m:${id.team}] lesson · just now · from Chen — Halving x lowers the score of a.json.`,
        `- [m:${id.mine}] lesson · just now — The score counts a.json and b.json together.`,
        `- [m:${id.secret}] lesson · just now — My own way to lower the score: ${MARK}.`,
        `- [m:${id.unused}] lesson · just now · from Chen — The score is printed by metric.js as JSON.`,
      ].sort(),
    );
    // The agent's own search gives the same form.
    expect(seen.get(1)![0]).toContain(`- [m:${id.team}] lesson · just now · from Chen — Halving`);
    expect(seen.get(1)![0]).not.toContain(`[m:${id.unseen}]`);

    // Both searches went to the service under the run's one session id, and each left a row
    // marked as a search: nothing of a run is "shown unasked".
    const searches = calls.filter(([route]) => route === '/memory/search');
    expect(searches.map(([, body]) => body)).toEqual([
      { query: 'Lower the score.  ', cwd: run.repo, limit: 8, session: SESSION },
      { query: 'which file lowers the score', cwd: run.repo, limit: 8, session: SESSION },
    ]);
    expect(rows()).toHaveLength(2);
    for (const row of rows()) {
      expect(row.refs).toEqual(expect.arrayContaining([`m:${id.team}`, `m:${id.secret}`]));
      expect(row.refs).not.toContain(`m:${id.unseen}`);
      expect(new Set(row.via)).toEqual(new Set(['search']));
    }
  }, 60_000);

  it('credits the run for the notes its submission cites: each once, and only ones it was shown', async () => {
    await wired.settled();
    // The attempt's hypothesis and cause went to the service as one text, when it ended.
    const used = calls.filter(([route]) => route === '/memory/used').map(([, body]) => body);
    expect(used[0]).toEqual({
      session: SESSION,
      cited: [`m:${id.team}`, `m:${id.secret}`, `m:${id.unseen}`, 'm:99999'],
    });
    expect(cited(id.team)).toBe(1);
    expect(cited(id.secret)).toBe(1);
    expect(memory.items.get(id.team)).toMatchObject({ useCount: 1, injected: 0, applied: 0 });
    // Never shown to this run: ignored, though the note exists.
    expect(cited(id.unseen)).toBe(0);
    expect(memory.items.get(id.unseen)).toMatchObject({ useCount: 0, lastUsed: null });
    expect(cited(id.unused)).toBe(0);
    // The newest row that showed a note holds its citation.
    expect(rows().map((r) => r.cited)).toEqual([[], [`m:${id.team}`, `m:${id.secret}`]]);
  });

  it('reads the report too: a lesson that cites a note counts for the run', async () => {
    const report = join(run.deps.artifacts, run.task.id, 'report.md');
    expect(existsSync(report)).toBe(true);
    const text = readFileSync(report, 'utf8');
    expect(text).toContain(`[m:${id.mine}]`);
    // What the worker does when the run ended.
    wired.cite(text);
    await wired.settled();
    expect(cited(id.mine)).toBe(1);
    // The report repeats the attempt's own words: those notes do not count twice.
    expect(text).toContain(`[m:${id.team}]`);
    expect(cited(id.team)).toBe(1);
    expect(citedRows()).toEqual([`m:${id.team}`, `m:${id.mine}`, `m:${id.secret}`].sort());
  });

  it("lists the shared notes in the run's evidence by first line and author, and counts the private one", async () => {
    const e = await evidence();
    expect(e.relied).toEqual({
      shared: [
        // A teammate's note has their name; the person's own shared note has the person's.
        { text: 'Halving x lowers the score of a.json.', author: 'Chen', at: NOW - 86_400_000 },
        {
          text: 'The score counts a.json and b.json together.',
          author: 'Ann',
          at: NOW - 86_400_000,
        },
      ],
      private: 1,
      // The four notes its searches found; the fifth it never saw.
      shown: 4,
    });
    expect(e).toMatchObject({ source: 'run', ref: 'speed', who: { person: 'Ann' } });
    expect(evidenceProblem(e)).toBeNull();
  });

  it("never lets a private note's text into the record", async () => {
    // The run was shown the private note, and cited it.
    expect(rows().some((r) => r.refs.includes(`m:${id.secret}`))).toBe(true);
    expect(citedRows()).toContain(`m:${id.secret}`);
    expect(memory.items.get(id.secret)!.text).toContain(MARK);
    const json = JSON.stringify(await evidence());
    expect(json).not.toContain(MARK);
    expect(json).not.toContain('My own way');
  });

  it("reads the lead's notebook and focus, through the lead's own tools", async () => {
    const env = {
      id: run.task.id,
      emit: () => {},
      store: run.store,
      board: run.board,
      inbox: run.inbox,
      ideas: run.ideas,
      actor: 'lead' as const,
      memorySearch: wired.search,
    };
    const tool = (name: string) => leadTools(env, { done: false }).find((t) => t.name === name)!;
    const use = async (name: string, args: Record<string, unknown>) =>
      (await tool(name).execute('call', args, undefined, undefined, undefined as never)).content
        .map((c) => ('text' in c ? c.text : ''))
        .join('');
    // The lead is told how to name a note, where it is told that it can read memory.
    const READS =
      'Read one experiment (its summary and diff), one idea, a file on the best result, or memory.';
    expect(tool('inspect').description).toBe(
      `${READS} If a note from memory shapes a decision, name it in your notebook or focus by its [m:ID].`,
    );
    // The owner's chat with the lead has the same tools and no search: it is told nothing new.
    const { memorySearch: _none, ...chat } = env;
    expect(
      leadTools({ ...chat, actor: 'chat' }, { done: false }).find((t) => t.name === 'inspect')!
        .description,
    ).toBe(READS);
    expect(await use('inspect', { memory: 'metric.js prints the score' })).toContain(
      `- [m:${id.unused}] lesson · just now · from Chen — The score is printed by metric.js as JSON.`,
    );
    expect(rows()).toHaveLength(3);
    await use('notebook', {
      text: `metric.js prints JSON [m:${id.unused}]; x again [m:${id.team}]`,
    });
    await use('focus', { headline: 'x is done', narrative: `After [m:${id.unseen}], try y.` });
    await wired.settled();
    expect(cited(id.unused)).toBe(1);
    expect(cited(id.team)).toBe(1);
    expect(cited(id.unseen)).toBe(0);
    expect((await evidence()).relied).toMatchObject({ private: 1, shown: 4 });
    expect((await evidence()).relied.shared.map((n) => [n.text, n.author])).toEqual([
      ['Halving x lowers the score of a.json.', 'Chen'],
      ['The score counts a.json and b.json together.', 'Ann'],
      ['The score is printed by metric.js as JSON.', 'Chen'],
    ]);
  });

  it('listens only to its own run, and a service that does not answer stops nothing', async () => {
    const before = calls.length;
    run.store.update('another-run', { notebook: `[m:${id.mine}]` });
    run.store.update(run.task.id, { notebook: 'No note named here.', stopReason: null });
    await wired.settled();
    expect(calls).toHaveLength(before);

    const store: { onText: ((task: string, text: string) => void) | undefined } = {
      onText: undefined,
    };
    const deaf = runMemory({ id: 'r1', repo: run.repo }, store, () =>
      Promise.reject(new Error('The service is not running.')),
    );
    expect(deaf.session).toBe('research:r1');
    expect(() => store.onText!('r1', '[m:1] helped')).not.toThrow();
    await expect(deaf.settled()).resolves.toBeUndefined();
    // A lane catches a search that fails, and goes on without notes.
    await expect(deaf.search('score')).rejects.toThrow('not running');
  });
});
