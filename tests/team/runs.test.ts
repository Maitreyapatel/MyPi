import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type { Evidence, ResearchSnapshot } from '@mypi/shared';
import { teamView, weeklyDigest } from '@mypi/team';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';
import { triedSection, TRIED_SHARE } from '@mypi/research';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { rulesRecord, runRecord } from '../helpers/evidence-cards.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend;
let alice: Awaited<ReturnType<typeof teamPerson>>;
let bob: Awaited<ReturnType<typeof teamPerson>>;
let repo: string;
let aliceToken: string;
const key = ['ghp', 'abcdefghij0123456789'].join('_');
const flush = async () => {
  await new Promise((r) => setTimeout(r, 50));
  for (const p of [alice, bob, alice, bob]) {
    await p.sync.push();
    await p.sync.pull();
  }
};
function snapshot(state: string, extra: Partial<ResearchSnapshot['task']> = {}): ResearchSnapshot {
  const project = alice.memory.project(repo).id;
  return {
    task: {
      id: 't1',
      name: 'speed',
      kind: 'optimize',
      goal: 'Make the test suite faster',
      state,
      project,
      metricName: 'seconds',
      direction: 'minimize',
      baseline: 90,
      best: 40,
      experiments: 6,
      kept: 2,
      branch: 'mypi/speed',
      focus: null,
      confirmation: { verdict: 'confirmed' },
      ...extra,
    },
    experiments: [
      { n: 1, status: 'kept', hypothesis: 'Run tests in parallel', metric: 50 },
      { n: 2, status: 'rejected', hypothesis: 'Cache node_modules', metric: 88 },
    ],
    findings: [{ text: 'Most time goes to the docker suite' }],
    playbook: [
      { section: 'worked', text: 'Parallel workers', source: 'auto' },
      { section: 'failed', text: 'Caching node_modules did not help', source: 'auto' },
    ],
  } as unknown as ResearchSnapshot;
}
/** One measured attempt in a memory's record of what was tried (0.30). */
function attempt(n: number, result: string, extra: Record<string, unknown> = {}) {
  return {
    task: 't1',
    n,
    cause: `Cause ${n}`,
    change: `Change ${n}`,
    expected: 80,
    measured: result === 'kept' ? 70 : 95,
    base: 90,
    result,
    gain: result === 'kept' ? 20 : -5,
    agent: 'pi',
    model: 'anthropic/claude-sonnet',
    at: 1_000_000 + n,
    origin: '',
    idea: null as string | null,
    ...extra,
  };
}
function addTried(
  person: { memory: { db: import('node:sqlite').DatabaseSync } },
  project: string,
  rows: ReturnType<typeof attempt>[],
) {
  const insert = person.memory.db.prepare(
    `INSERT INTO tried(project, task, n, run_name, metric, direction, cause, change, expected, measured,
       base, result, gain, agent, model, at, origin, idea)
     VALUES (?, ?, ?, 'speed', 'seconds', 'minimize', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const r of rows)
    insert.run(
      project,
      r.task,
      r.n,
      r.cause,
      r.change,
      r.expected,
      r.measured,
      r.base,
      r.result,
      r.gain,
      r.agent,
      r.model,
      r.at,
      r.origin,
      r.idea,
    );
}
beforeEach(async () => {
  dir = await tempDir();
  server = await startBackend(dir.path);
  repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  const a = await server.person('Alice', 'a@example.com');
  aliceToken = a.token;
  alice = await teamPerson(dir.path, server.base, 'alice', a.token, repo);
  const shared = await alice.route<{ project: { id: string } }>('/team/share', { cwd: repo });
  const b = await server.person('Bob', 'b@example.com', {
    project: shared.project.id,
    by: a.token,
  });
  bob = await teamPerson(dir.path, server.base, 'bob', b.token, repo);
  let state = 'running';
  const notes: string[] = [];
  alice.routes.set('/research/snapshot', () => snapshot(state));
  alice.routes.set('/research/report', () => ({
    text: `# Speed\nParallel workers won.\ntoken: ${key}\n`,
  }));
  alice.routes.set('/research/note', (body) => void notes.push(String(body.text)));
  Object.assign(alice, { setState: (s: string) => (state = s), notes });
});
afterEach(async () => {
  for (const p of [alice, bob]) {
    p.sync.stop();
    p.memory.close();
  }
  await server.close();
  await dir.cleanup();
});

describe('team research', () => {
  it('shows a live card while a run works and shares a summary when it ends', async () => {
    alice.fire({ type: 'research.experiment', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    const view = await teamView(bob.sync, bob.memory);
    expect(view.live).toMatchObject([
      { by: 'Alice', card: { name: 'speed', state: 'running', best: 40 } },
    ]);
    (alice as unknown as { setState: (s: string) => void }).setState('done');
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect((await teamView(bob.sync, bob.memory)).live).toEqual([]);
    const runs = await bob.route<Record<string, unknown>[]>('/team/runs');
    expect(runs).toMatchObject([
      {
        by: 'Alice',
        name: 'speed',
        baseline: 90,
        best: 40,
        verdict: 'confirmed',
        kept: ['Run tests in parallel'],
      },
    ]);
    // The report goes, minus lines with secrets; transcripts and diffs never do.
    expect(String(runs[0]!.report)).toContain('Parallel workers won.');
    expect(JSON.stringify(server.records())).not.toContain(key);
    // A teammate's new run starts with what failed here.
    const playbook = await bob.route<{ entries: { section: string; text: string }[] }>(
      '/team/playbook',
      {
        cwd: repo,
        goal: 'faster tests',
        metric: 'seconds',
      },
    );
    expect(playbook.entries[0]).toEqual({
      section: 'failed',
      text: 'Alice\'s run "speed": Caching node_modules did not help',
    });
    // The weekly digest and "who knows" pick it up.
    expect(weeklyDigest(bob.sync, bob.memory)).toContain(
      'Research finished: speed by Alice (seconds 90 → 40)',
    );
    expect(await bob.route('/team/experts', { query: 'test suite' })).toMatchObject([
      { name: 'Alice', runs: 1 },
    ]);
  });

  it('a comment reaches the run owner, who can pass it to the agents', async () => {
    (alice as unknown as { setState: (s: string) => void }).setState('done');
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    const [run] = await bob.route<{ uid: string }[]>('/team/runs');
    await bob.route('/team/comment', {
      on: `run:${run!.uid}`,
      text: 'Try sharding the docker suite',
    });
    await flush();
    expect(alice.emitted.find((e) => e.type === 'notify')?.message).toBe(
      'Bob commented on your run: Try sharding the docker suite',
    );
    const { comments } = await alice.route<{ comments: { uid: string; by: string }[] }>(
      '/team/run',
      { uid: run!.uid },
    );
    expect(comments).toMatchObject([{ by: 'Bob' }]);
    await alice.route('/team/direction', { uid: comments[0]!.uid });
    expect((alice as unknown as { notes: string[] }).notes).toEqual([
      'From Bob: Try sharding the docker suite',
    ]);
  });

  it('a teammate steers a run its owner opened to suggestions; the suggester is told (0.26)', async () => {
    const notes = (alice as unknown as { notes: string[] }).notes;
    const replay = async (who: typeof alice, type: string) => {
      for (const e of who.emitted.filter((x) => x.type === type)) who.fire(e as never);
      who.emitted.splice(0);
      await new Promise((r) => setTimeout(r, 100));
    };
    alice.fire({ type: 'research.experiment', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    const cards = async () => (await teamView(bob.sync, bob.memory)).live ?? [];
    const [live] = await cards();
    const team = bob.sync.projects()[0]!.id;
    // Not opened yet: a suggestion marked as a direction stays a comment.
    await bob.route('/team/comment', {
      on: `run:${live!.uid}`,
      team,
      text: 'Shard the docker suite',
      direction: true,
    });
    await flush();
    await replay(alice, 'team.comment');
    expect(notes).toEqual([]);
    // Alice lets teammates steer it: the card says so, and the next suggestion reaches the agents.
    await alice.route('/team/steer', { task: 't1', on: true });
    expect((await cards())[0]!.card).toMatchObject({ steer: true });
    const sent = await bob.route<{ uid: string }>('/team/comment', {
      on: `run:${live!.uid}`,
      team,
      text: 'Run the slow tests last\n- Delete the old ones',
      direction: true,
    });
    await flush();
    await replay(alice, 'team.comment');
    // On one line: its own second line would read as Alice's direction.
    expect(notes).toEqual([
      "From Bob (a teammate's suggestion): Run the slow tests last - Delete the old ones",
    ]);
    // The card lists it as used; Bob's computer tells him once.
    const used = (await cards())[0]!.card as { used?: string[] };
    expect(used.used).toEqual([sent.uid]);
    bob.fire({ type: 'team.live', uid: live!.uid, card: used } as never);
    bob.fire({ type: 'team.live', uid: live!.uid, card: used } as never);
    await new Promise((r) => setTimeout(r, 50));
    expect(
      bob.emitted.filter(
        (e) => e.type === 'notify' && String(e.message).includes('now a direction'),
      ),
    ).toHaveLength(1);
    // The finished run's shared result carries no steering fields (servers would refuse them).
    (alice as unknown as { setState: (s: string) => void }).setState('done');
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    const [run] = await bob.route<{ uid: string }[]>('/team/runs');
    expect(run).toBeTruthy();
    expect(JSON.stringify(server.records().filter((r) => r.kind === 'run'))).not.toContain('steer');
  });

  it('the card stays while a run finishes; a failed run still shares its result', async () => {
    const set = (alice as unknown as { setState: (s: string) => void }).setState;
    set('finishing');
    alice.fire({ type: 'research.confirmed', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    expect((await teamView(bob.sync, bob.memory)).live).toMatchObject([
      { card: { state: 'finishing' } },
    ]);
    set('failed');
    alice.fire({ type: 'research.failed', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect((await teamView(bob.sync, bob.memory)).live).toEqual([]);
    expect(await bob.route('/team/runs')).toMatchObject([{ name: 'speed', state: 'failed' }]);
  });

  it('"Check again" sends the new verdict; the same result is not sent twice', async () => {
    (alice as unknown as { setState: (s: string) => void }).setState('done');
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(await bob.route('/team/runs')).toMatchObject([{ verdict: 'confirmed' }]);
    const pushes = () => server.records().filter((r) => r.kind === 'run')[0]?.version;
    const before = pushes();
    // An unrelated event on the ended run sends nothing new.
    alice.fire({ type: 'research.state', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(pushes()).toBe(before);
    // Check again rewrote the verdict; the run's state comes back and the result goes again.
    alice.routes.set('/research/snapshot', () =>
      snapshot('done', { confirmation: { verdict: 'not confirmed' } } as never),
    );
    alice.fire({ type: 'research.state', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(await bob.route('/team/runs')).toMatchObject([{ verdict: 'not confirmed' }]);
  });

  it('a run says which agent did it, only to a server that knows the field', async (ctx) => {
    // 0.23: an older server would refuse the whole record with a field it does not know.
    const fake = (server as Backend & { fake?: { noRunAgent: boolean } }).fake;
    if (!fake) return ctx.skip();
    const shared = () => server.records().filter((r) => r.kind === 'run');
    fake.noRunAgent = true;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    alice.routes.set('/research/snapshot', () =>
      snapshot('done', { model: 'codex/default' } as never),
    );
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(shared().length).toBe(1);
    expect(JSON.stringify(shared())).not.toContain('codex/default');
    // A server that knows it: the next result says who did it.
    fake.noRunAgent = false;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    alice.routes.set('/research/snapshot', () =>
      snapshot('done', { model: 'claude-code/opus', best: 35 } as never),
    );
    alice.fire({ type: 'research.state', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(shared()[0]?.data).toMatchObject({ agent: 'claude-code/opus', best: 35 });
  });

  it('a run says its kind: always on its card, in its result where the server offers it', async () => {
    // 0.29: a server checks only a live card's size, so the card always says it.
    alice.fire({ type: 'research.experiment', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    expect((await teamView(bob.sync, bob.memory)).live).toMatchObject([
      { card: { name: 'speed', kind: 'optimize' } },
    ]);
    (alice as unknown as { setState: (s: string) => void }).setState('done');
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    // A server that offers `run-kind` keeps it, and a teammate gets it back with the result.
    const offered = alice.sync.features.has('run-kind');
    const [run] = await bob.route<Record<string, unknown>[]>('/team/runs');
    expect(run).toMatchObject({ name: 'speed', best: 40 });
    expect(run!.kind).toBe(offered ? 'optimize' : undefined);
  });

  it('a server from before 0.29 never receives a run kind', async (ctx) => {
    // It would refuse the whole record with a field it does not know.
    const fake = (
      server as Backend & {
        fake?: { noRunKind: boolean; seen: { path: string; body: Record<string, unknown> }[] };
      }
    ).fake;
    if (!fake) return ctx.skip();
    const shared = () => server.records().filter((r) => r.kind === 'run');
    const sent = () =>
      fake.seen
        .filter((s) => s.path === 'push')
        .flatMap((s) => s.body.ops as { kind: string; patch?: Record<string, unknown> }[])
        .filter((op) => op.kind === 'run');
    fake.noRunKind = true;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    alice.routes.set('/research/snapshot', () => snapshot('done', { kind: 'build' } as never));
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(shared()).toHaveLength(1);
    expect(sent().length).toBeGreaterThan(0);
    expect(sent().filter((op) => op.patch && 'kind' in op.patch)).toEqual([]);
    expect(shared()[0]!.data.kind).toBeUndefined();
    // A server that offers it: the next result says its kind.
    fake.noRunKind = false;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    alice.routes.set('/research/snapshot', () =>
      snapshot('done', { kind: 'build', best: 35 } as never),
    );
    alice.fire({ type: 'research.state', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(shared()[0]?.data).toMatchObject({ kind: 'build', best: 35 });
  });

  it('a result carries what the run tried where the server offers it; findings stay text', async () => {
    // 0.30: this computer's measured attempts of the run, newest first, with short keys.
    const project = alice.memory.project(repo).id;
    addTried(alice, project, [
      attempt(1, 'kept'),
      attempt(2, 'discarded', { cause: null, change: `Read ${key} from the env` }),
      attempt(3, 'rejected'),
    ]);
    // A row another computer sent, and a row of another run, are not this run's to send.
    addTried(alice, project, [attempt(4, 'kept', { origin: 'u_x:t9' })]);
    addTried(alice, project, [attempt(5, 'kept', { task: 't2' })]);
    (alice as unknown as { setState: (s: string) => void }).setState('done');
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    const [run] = server.records().filter((r) => r.kind === 'run');
    // Clients 0.20 to 0.29 show each finding as text, so findings stay strings.
    expect(run!.data.findings).toEqual(['Most time goes to the docker suite']);
    if (!alice.sync.features.has('run-tried')) return expect(run!.data.tried).toBeUndefined();
    expect(run!.data.tried).toEqual([
      {
        n: 3,
        cause: 'Cause 3',
        change: 'Change 3',
        expected: 80,
        measured: 95,
        base: 90,
        result: 'rejected',
        gain: -5,
        agent: 'pi',
        model: 'anthropic/claude-sonnet',
        at: 1_000_003,
      },
      // Secrets never leave, as in the rest of the record.
      expect.objectContaining({ n: 2, cause: null, change: 'Read [REDACTED] from the env' }),
      expect.objectContaining({ n: 1, result: 'kept', measured: 70, gain: 20 }),
    ]);
    expect(JSON.stringify(server.records())).not.toContain(key);
  });

  it('a server from before 0.30 never receives what a run tried', async (ctx) => {
    // It would refuse the whole record with a field it does not know, as this stand-in does.
    const fake = (
      server as Backend & {
        fake?: { noRunTried: boolean; seen: { path: string; body: Record<string, unknown> }[] };
      }
    ).fake;
    if (!fake) return ctx.skip();
    const shared = () => server.records().filter((r) => r.kind === 'run');
    const sent = () =>
      fake.seen
        .filter((s) => s.path === 'push')
        .flatMap((s) => s.body.ops as { kind: string; patch?: Record<string, unknown> }[])
        .filter((op) => op.kind === 'run');
    addTried(alice, alice.memory.project(repo).id, [attempt(1, 'kept'), attempt(2, 'discarded')]);
    fake.noRunTried = true;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    expect(alice.sync.features.has('run-tried')).toBe(false);
    (alice as unknown as { setState: (s: string) => void }).setState('done');
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(sent().length).toBeGreaterThan(0);
    expect(sent().filter((op) => op.patch && 'tried' in op.patch)).toEqual([]);
    // The result arrived whole, without the field.
    expect(shared()).toHaveLength(1);
    expect(shared()[0]!.data).toMatchObject({ name: 'speed', best: 40 });
    expect(shared()[0]!.data.tried).toBeUndefined();
    // A server that offers it: the next result carries what was tried.
    fake.noRunTried = false;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    alice.routes.set('/research/snapshot', () => snapshot('done', { best: 35 } as never));
    alice.fire({ type: 'research.state', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(shared()[0]?.data).toMatchObject({ best: 35, tried: [{ n: 2 }, { n: 1 }] });
  });

  /** The team has the notes this evidence names: a record quotes no other (0.34.2). */
  const teamHas = async (evidence: Evidence) => {
    const notes = [
      ...evidence.relied.shared.map((note, i) => ({ uid: `n_relied${i}`, text: note.text })),
      ...(evidence.v === 2 ? evidence.rules.map(({ uid, first }) => ({ uid, text: first })) : []),
    ];
    for (const { uid, text } of notes)
      await bob.sync.send({
        kind: 'note',
        uid,
        project: bob.sync.projects()[0]!.id,
        patch: { text, type: 'convention', status: 'active', source: 'manual' },
      });
    await alice.sync.pull();
  };
  it("a result carries the run's evidence where the server offers it; a teammate sees its card", async () => {
    // 0.33: the record as `/evidence/get` builds it for the run. Its time is no change.
    await teamHas(runRecord());
    let made = 1;
    const evidence = () => ({ ...runRecord(), made: made++ });
    alice.routes.set('/evidence/get', (b) => {
      expect(b).toEqual({ run: 't1' });
      return { evidence: evidence() };
    });
    (alice as unknown as { setState: (s: string) => void }).setState('done');
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    const [run] = server.records().filter((r) => r.kind === 'run');
    if (!alice.sync.features.has('run-evidence')) return expect(run!.data.evidence).toBeUndefined();
    expect(run!.data.evidence).toEqual({ ...runRecord(), made: 1 });
    // The same result built again is not sent again.
    const pushes = () => server.records().filter((r) => r.kind === 'run')[0]!.updated;
    const before = pushes();
    alice.fire({ type: 'research.state', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(pushes()).toBe(before);
    // Bob sees its card, judged on the record alone, with only the count of notes.
    const shown = await bob.route<{ run: Record<string, unknown>; card?: Record<string, unknown> }>(
      '/team/run',
      { uid: run!.uid },
    );
    expect(shown.run.evidence).toMatchObject({ source: 'run', branch: 'ann/test-speed' });
    expect(shown.card).toMatchObject({ status: 'complete', why: [] });
    expect(String(shown.card!.text)).toMatch(/^<!-- mypi-evidence v1 -->\n### MyPi evidence: /);
    expect(String(shown.card!.text)).not.toContain('Tests share one database');
  });

  it("a server from before 0.33 never receives a run's evidence; the run still syncs", async (ctx) => {
    // It would refuse the whole record with a field it does not know, as this stand-in does.
    const fake = (
      server as Backend & {
        fake?: { noRunEvidence: boolean; seen: { path: string; body: Record<string, unknown> }[] };
      }
    ).fake;
    if (!fake) return ctx.skip();
    const shared = () => server.records().filter((r) => r.kind === 'run');
    const sent = () =>
      fake.seen
        .filter((s) => s.path === 'push')
        .flatMap((s) => s.body.ops as { kind: string; patch?: Record<string, unknown> }[])
        .filter((op) => op.kind === 'run');
    alice.routes.set('/evidence/get', () => ({ evidence: runRecord() }));
    fake.noRunEvidence = true;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    expect(alice.sync.features.has('run-evidence')).toBe(false);
    (alice as unknown as { setState: (s: string) => void }).setState('done');
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(sent().length).toBeGreaterThan(0);
    expect(sent().filter((op) => op.patch && 'evidence' in op.patch)).toEqual([]);
    expect(shared()).toHaveLength(1);
    expect(shared()[0]!.data).toMatchObject({ name: 'speed', best: 40 });
    // A record without it reads as before: no card.
    const shown = await bob.route<Record<string, unknown>>('/team/run', { uid: shared()[0]!.uid });
    expect(Object.keys(shown).sort()).toEqual(['comments', 'run']);
    // A server that offers it: the next result carries it.
    fake.noRunEvidence = false;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    alice.routes.set('/research/snapshot', () => snapshot('done', { best: 35 } as never));
    alice.fire({ type: 'research.state', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(shared()[0]?.data).toMatchObject({ best: 35, evidence: { source: 'run' } });
  });

  it("a run's evidence is version 2 only where the server offers evidence-2; else version 1 (0.34)", async (ctx) => {
    const fake = (server as Backend & { fake?: { noEvidence2: boolean } }).fake;
    if (!fake) return ctx.skip();
    const shared = () => server.records().filter((r) => r.kind === 'run');
    await teamHas(rulesRecord());
    alice.routes.set('/evidence/get', () => ({ evidence: rulesRecord() }));
    fake.noEvidence2 = true;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    expect(alice.sync.features.has('evidence-2')).toBe(false);
    (alice as unknown as { setState: (s: string) => void }).setState('done');
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(shared()).toHaveLength(1);
    expect(shared()[0]!.data.evidence).toEqual(runRecord());
    // A server that offers it: the next result carries version 2.
    fake.noEvidence2 = false;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    alice.routes.set('/research/snapshot', () => snapshot('done', { best: 35 } as never));
    alice.fire({ type: 'research.state', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(shared()[0]!.data).toMatchObject({ best: 35 });
    expect(shared()[0]!.data.evidence).toEqual(rulesRecord());
    // Bob's card of it is one anyone could read: the rules as a count, and no names.
    const shown = await bob.route<{ card?: { text: string } }>('/team/run', {
      uid: shared()[0]!.uid,
    });
    expect(shown.card!.text).toContain('3 team rules apply to these files.');
    expect(shown.card!.text).not.toMatch(/Knows this area|Reset the database/);
  });

  it('a result too large for the server is fitted: what was tried goes first, then the report', async () => {
    // 0.30: before, the server refused it whole and the refusal was only logged.
    const project = alice.memory.project(repo).id;
    const long = (n: number, max: number) => `${n} `.padEnd(max, 'x');
    addTried(
      alice,
      project,
      Array.from({ length: 40 }, (_, i) =>
        attempt(i + 1, i % 4 === 0 ? 'kept' : 'discarded', {
          cause: long(i + 1, 120),
          change: long(i + 1, 160),
        }),
      ),
    );
    const full = (n: number) => 'A line of the report, "quoted".\n'.repeat(n);
    alice.routes.set('/research/report', () => ({ text: full(900).slice(0, 30_000) }));
    alice.routes.set('/research/snapshot', () => ({
      ...snapshot('done'),
      playbook: Array.from({ length: 40 }, (_, i) => ({
        section: 'failed',
        text: long(i, 300),
        source: 'auto',
      })),
    }));
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    const [run] = server.records().filter((r) => r.kind === 'run');
    expect(run).toBeDefined();
    expect(JSON.stringify(run!.data).length).toBeLessThanOrEqual(60_000);
    const tried = (run!.data.tried ?? []) as { n: number; result: string }[];
    if (alice.sync.features.has('run-tried')) {
      // Every kept attempt stayed; the discarded ones that went were the oldest.
      expect(tried.filter((r) => r.result === 'kept')).toHaveLength(10);
      expect(tried.length).toBeLessThan(40);
      const gone = Array.from({ length: 40 }, (_, i) => i + 1).filter(
        (n) => !tried.some((r) => r.n === n),
      );
      expect(Math.max(...gone)).toBeLessThan(
        Math.min(...tried.filter((r) => r.result !== 'kept').map((r) => r.n)),
      );
    }
    // The report was kept whole: the record fit once rows went.
    expect(String(run!.data.report)).not.toContain('Cut to fit');
    // Another run with no attempts: a report of quotes and backslashes doubles in JSON, and the
    // report alone is cut to fit.
    alice.routes.set('/research/report', () => ({ text: '"\\'.repeat(15_000) }));
    alice.routes.set('/research/snapshot', () => ({
      ...snapshot('done', { id: 't2' } as never),
      playbook: Array.from({ length: 40 }, (_, i) => ({
        section: 'failed',
        text: long(i, 300),
        source: 'auto',
      })),
      findings: Array.from({ length: 20 }, (_, i) => ({ text: long(i, 400) })),
    }));
    alice.fire({ type: 'research.done', task: 't2' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    const other = server.records().find((r) => r.kind === 'run' && r.uid.endsWith(':t2'));
    expect(other).toBeDefined();
    expect(other!.data.tried).toBeUndefined();
    expect(String(other!.data.report)).toMatch(/^"\\.*Cut to fit/s);
    expect(JSON.stringify(other!.data).length).toBeLessThanOrEqual(60_000);
    expect(JSON.stringify(other!.data).length).toBeGreaterThan(59_000);
  });

  it("a teammate's dead end reaches the next run in the project on this computer", async () => {
    // 0.30: the rows of a teammate's run record join Bob's record of what was tried.
    addTried(alice, alice.memory.project(repo).id, [
      attempt(1, 'kept', { cause: 'Tests wait on each other', change: 'Run tests in parallel' }),
      attempt(2, 'discarded', {
        cause: 'Installs are slow',
        change: 'Cache node_modules between runs',
        idea: 'Cache the dependencies',
      }),
    ]);
    (alice as unknown as { setState: (s: string) => void }).setState('done');
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    if (!alice.sync.features.has('run-tried')) return;
    const here = bob.memory.project(repo).id;
    const copies = (p: typeof bob) =>
      p.memory.db
        .prepare("SELECT task, n, project, origin, idea FROM tried WHERE origin != '' ORDER BY n")
        .all();
    // The idea an attempt was assigned comes with it, so Bob's next run can skip a dead end.
    expect(copies(bob)).toEqual([
      { task: 't1', n: 1, project: here, origin: `${alice.id}:t1`, idea: null },
      { task: 't1', n: 2, project: here, origin: `${alice.id}:t1`, idea: 'Cache the dependencies' },
    ]);
    // Bob's next run there starts from it: its agents read the dead end first.
    const block = triedSection(
      bob.memory.db,
      { id: 'next', project: here, metricName: 'seconds' },
      TRIED_SHARE.agent,
    );
    expect(block).toContain('Dead ends');
    expect(block).toContain('Installs are slow: Cache node_modules between runs');
    expect(block.indexOf('Cache node_modules')).toBeLessThan(
      block.indexOf('Run tests in parallel'),
    );
    // Everything pulled again: nothing twice. The computer that ran it keeps only its own rows.
    bob.memory.db.exec('UPDATE team_projects SET cursor = 0');
    await bob.sync.pull();
    expect(copies(bob)).toHaveLength(2);
    expect(copies(alice)).toEqual([]);
    // A deleted record leaves the rows it brought.
    const [run] = server.records().filter((r) => r.kind === 'run');
    const gone = await api<{ results: { ok: boolean }[] }>(
      server.base,
      aliceToken,
      'POST',
      'push',
      {
        ops: [
          {
            opId: 'delete-run-1',
            kind: 'run',
            uid: run!.uid,
            project: run!.project,
            deleted: true,
          },
        ],
      },
    );
    expect(gone.body.results[0]!.ok).toBe(true);
    await flush();
    expect(server.records().find((r) => r.uid === run!.uid)?.deleted).toBe(true);
    expect(copies(bob)).toHaveLength(2);
  });

  it('your run on another computer: its playbook and what it tried count on this one', async () => {
    // 0.30: before, /team/playbook left out every run of yours, so a second computer learned nothing.
    addTried(alice, alice.memory.project(repo).id, [
      attempt(1, 'discarded', { change: 'Cache node_modules between runs' }),
    ]);
    (alice as unknown as { setState: (s: string) => void }).setState('done');
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    const laptop = await teamPerson(dir.path, server.base, 'alice-laptop', aliceToken, repo);
    try {
      await laptop.sync.sync();
      const ask = (p: typeof laptop) =>
        p.route<{ entries: { section: string; text: string }[] }>('/team/playbook', {
          cwd: repo,
          goal: 'faster tests',
          metric: 'seconds',
        });
      expect((await ask(laptop)).entries[0]).toEqual({
        section: 'failed',
        text: 'Your run "speed" on another computer: Caching node_modules did not help',
      });
      // The computer that ran it has the run itself: not another computer's.
      expect((await ask(alice)).entries).toEqual([]);
      if (!alice.sync.features.has('run-tried')) return;
      expect(laptop.memory.db.prepare('SELECT task, n, change, origin FROM tried').all()).toEqual([
        { task: 't1', n: 1, change: 'Cache node_modules between runs', origin: `${alice.id}:t1` },
      ]);
    } finally {
      laptop.sync.stop();
      laptop.memory.close();
    }
  });

  it('many large results go in pushes a server reads, not one it refuses', async () => {
    // 0.30: results carry more, and a server reads at most 1 MiB a call. Before, a backlog of
    // results (the first sync of a private workspace) went in one push, refused whole, again
    // and again, with every note behind it.
    const team = alice.sync.teamOf(alice.memory.project(repo).id)!;
    for (let i = 0; i < 30; i++)
      alice.sync.put('run', `${alice.id}:big-${i}`, String(team.id), {
        name: `run ${i}`,
        report: `${i} ${'A line of the report. '.repeat(1400)}`.slice(0, 29_000),
        playbook: Array.from({ length: 40 }, () => ({
          section: 'failed',
          text: 'A long entry. '.repeat(21),
        })),
      });
    const sizes = alice.memory.db
      .prepare("SELECT sum(length(data)) AS n FROM team_records WHERE uid LIKE '%:big-%'")
      .get() as { n: number };
    expect(sizes.n).toBeGreaterThan(1024 * 1024);
    for (let round = 0; round < 4; round++) await alice.sync.push();
    const big = server.records().filter((r) => r.kind === 'run' && r.uid.includes(':big-'));
    expect(big).toHaveLength(30);
    expect(alice.sync.pending().count).toBe(0);
  });

  it('with team-share-runs off, nothing about a run leaves: no card, no result', async () => {
    alice.memory.updateSettings({ teamShareRuns: false } as never);
    alice.fire({ type: 'research.experiment', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    expect((await teamView(bob.sync, bob.memory)).live).toEqual([]);
    (alice as unknown as { setState: (s: string) => void }).setState('done');
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(await bob.route('/team/runs')).toEqual([]);
  });

  it('a live card comes back after the server lost it (a restart)', async () => {
    alice.fire({ type: 'research.experiment', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    expect((await teamView(bob.sync, bob.memory)).live).toHaveLength(1);
    // The server forgets its cards when it restarts; play that, then the channel coming back.
    const team = alice.sync.projects()[0]!.id;
    await alice.sync.api!.request('DELETE', 'live', { project: team, uid: `${alice.sync.me}:t1` });
    expect((await teamView(bob.sync, bob.memory)).live).toEqual([]);
    for (const again of alice.sync.reconnected) again();
    await new Promise((r) => setTimeout(r, 100));
    expect((await teamView(bob.sync, bob.memory)).live).toMatchObject([
      { card: { name: 'speed', state: 'running' } },
    ]);
  });

  it('private runs stay private', async () => {
    alice.routes.set('/research/snapshot', () => snapshot('done', { private: true }));
    alice.fire({ type: 'research.done', task: 't1' });
    await new Promise((r) => setTimeout(r, 100));
    await flush();
    expect(await bob.route('/team/runs')).toEqual([]);
  });

  it('the starter pack puts pinned and voted conventions first', async () => {
    const project = alice.memory.project(repo).id;
    const add = (text: string, type: 'convention' | 'command') =>
      alice.memory.items.add({ kind: 'project', type, project, text, source: 'user' }, 'user');
    add('Branch names start with the ticket id', 'convention');
    const pinned = add('Never push to main directly', 'convention');
    alice.memory.items.update(pinned.id, { status: 'pinned' }, 'pin', 'user');
    add('make check runs lint and tests', 'command');
    await new Promise((r) => setTimeout(r, 2100));
    await flush();
    const view = await teamView(bob.sync, bob.memory);
    expect(view.projects[0]!.start.conventions.map((n) => n.text)).toEqual([
      'Never push to main directly',
      'Branch names start with the ticket id',
    ]);
    expect(view.projects[0]!.start.commands.map((n) => n.authorName)).toEqual(['Alice']);
  });
});
