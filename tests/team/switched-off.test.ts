import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectMark, type SwitchesBody } from '@mypi/protocol';
import { api } from '../helpers/backend.js';
import {
  annsComputers,
  asleep,
  note,
  notesIn,
  session,
  settle,
  told,
  where,
  work,
  type Computer,
} from '../helpers/two-computers.js';

// `mypi cloud off` (0.35.7): the server has nothing of that project any more, and none of her computers sends
// something of it, until she says `mypi cloud on`. Before, the next session on her other computer brought it back.
let ann: Awaited<ReturnType<typeof annsComputers>>;
beforeEach(async () => {
  ann = await annsComputers();
});
afterEach(() => ann.close());

const BEFORE = 'Written before';
const DESK = 'Written at the desk while it was off';
const LAPTOP = 'Written at the laptop while it was off';
const SITE = 'github.com/acme/site';
/** Ann has the project on two computers, and it syncs. */
async function both(kind: 'with a remote' | 'without a remote' | 'a linked folder') {
  const desk = await ann.computer('desk');
  const lap = await ann.computer('lap');
  const remote = kind === 'with a remote' ? SITE : null;
  const at =
    kind === 'a linked folder'
      ? ann.folder('desk', 'site')
      : await ann.repository(remote, 'desk', 'site');
  note(desk, at, BEFORE);
  await work(desk, at);
  await settle(desk, lap);
  const copy =
    kind === 'a linked folder' ? ann.folder('lap', 'site') : ann.clone(at, remote, 'lap', 'site');
  await work(lap, copy);
  if (kind === 'a linked folder') await lap.route('/cloud/link', { cwd: copy });
  await settle(lap, desk);
  expect(notesIn(lap, copy)).toEqual([BEFORE]);
  expect(ann.words()).toEqual([BEFORE]);
  return { desk, lap, at, copy };
}
const KINDS = ['with a remote', 'without a remote', 'a linked folder'] as const;

describe('off on one computer', () => {
  it.each(KINDS)('is off on the other one too, and stays so (%s)', async (kind) => {
    const { desk, lap, at, copy } = await both(kind);
    expect(await desk.route('/cloud/off', { cwd: at })).toEqual({ name: 'site', deleted: true });
    expect(ann.words()).toEqual([]);
    note(desk, at, DESK);
    // The laptop hears of it, says so once, and she goes on working there.
    await settle(lap);
    expect(told(lap)).toEqual([expect.stringContaining('site no longer syncs')]);
    for (let i = 0; i < 2; i++) {
      await work(lap, copy);
      await settle(lap, desk);
    }
    note(lap, copy, LAPTOP);
    await work(lap, copy);
    await settle(lap, desk, lap);
    expect(ann.words()).toEqual([]);
    // Each computer keeps what it has.
    expect(notesIn(desk, at)).toEqual([DESK, BEFORE].sort());
    expect(notesIn(lap, copy)).toEqual([LAPTOP, BEFORE].sort());
    expect(told(lap)).toHaveLength(1);
    expect(told(desk)).toEqual([]);
    for (const [who, folder] of [[desk, at] as const, [lap, copy] as const])
      expect(await where(who, folder)).toMatchObject({
        synced: null,
        off: true,
        why: 'switched off',
      });
  });

  it.each(KINDS)('is over for both when she turns it on at the other one (%s)', async (kind) => {
    const { desk, lap, at, copy } = await both(kind);
    await desk.route('/cloud/off', { cwd: at });
    note(desk, at, DESK);
    await settle(lap);
    note(lap, copy, LAPTOP);
    await work(lap, copy);
    await lap.route('/cloud/on', { cwd: copy });
    await settle(lap, desk, lap);
    const all = [DESK, LAPTOP, BEFORE].sort();
    expect(ann.words()).toEqual(all);
    expect(notesIn(desk, at)).toEqual(all);
    expect(notesIn(lap, copy)).toEqual(all);
    for (const [who, folder] of [[desk, at] as const, [lap, copy] as const])
      expect(await where(who, folder)).toMatchObject({ off: false, why: null, personal: true });
    // And off again, now from there.
    await lap.route('/cloud/off', { cwd: copy });
    await work(desk, at);
    await settle(desk, lap, desk);
    expect(ann.words()).toEqual([]);
    expect(notesIn(desk, at)).toEqual(all);
  });

  it('counts at once without a network, and the server hears of it later', async (ctx) => {
    const { fake } = ann.server;
    if (!fake) return ctx.skip();
    const { desk, lap, at, copy } = await both('with a remote');
    fake.cut = () => 'before';
    const off = await desk.route('/cloud/off', { cwd: at });
    expect(off).toEqual({ name: 'site', deleted: false, later: true });
    note(desk, at, DESK);
    await work(desk, at);
    expect(await where(desk, at)).toMatchObject({ synced: null, off: true });
    fake.cut = null;
    // Nobody told the laptop, so she writes there, and that goes. Then the desk is online again.
    note(lap, copy, LAPTOP);
    await settle(lap);
    expect(ann.words()).toEqual([LAPTOP, BEFORE].sort());
    await settle(desk, lap, desk);
    expect(ann.words()).toEqual([]);
    expect(notesIn(lap, copy)).toEqual([LAPTOP, BEFORE].sort());
    expect(await where(lap, copy)).toMatchObject({ synced: null, off: true });
  });

  it('holds on a computer that sees the project for the first time', async () => {
    const { desk, at } = await both('with a remote');
    await desk.route('/cloud/off', { cwd: at });
    const third = await ann.computer('third');
    const copy = ann.clone(at, SITE, 'third', 'site');
    note(third, copy, 'Written on a new computer');
    await work(third, copy);
    await settle(third, desk);
    expect(ann.words()).toEqual([]);
    expect(told(third)).toEqual([expect.stringContaining('site does not sync')]);
    await work(third, copy);
    expect(told(third)).toHaveLength(1);
  });
});

describe('two things at the same moment', () => {
  it('an answer from before "on" does not switch it off here', async (ctx) => {
    const { fake } = ann.server;
    if (!fake) return ctx.skip();
    const { desk, lap, at, copy } = await both('with a remote');
    await desk.route('/cloud/off', { cwd: at });
    await settle(lap);
    const before = told(lap).length;
    // The laptop looks at the server, and she says "on" there before the answer is read.
    const api = lap.sync.api!;
    const get = api.get;
    let late = false;
    api.get = (async (path: string) => {
      const answer = await get(path);
      if (!late && path.startsWith('me')) {
        late = true;
        await lap.route('/cloud/on', { cwd: copy });
      }
      return answer;
    }) as typeof get;
    await lap.sync.sync();
    api.get = get;
    expect(late).toBe(true);
    expect(told(lap)).toHaveLength(before);
    expect(await where(lap, copy)).toMatchObject({ off: false, personal: true });
    await settle(lap, desk);
    expect(ann.words()).toEqual([BEFORE]);
  });

  it('"on" at the laptop stands, when the desk says "off" of another project before it has looked', async () => {
    const { desk, lap, at, copy } = await both('with a remote');
    const other = await ann.repository('github.com/acme/api', 'desk', 'api');
    note(desk, other, 'The api listens on port 8080');
    await work(desk, other);
    await settle(desk);
    await desk.route('/cloud/off', { cwd: at });
    await settle(lap);
    await lap.route('/cloud/on', { cwd: copy });
    // The desk has not heard of that. The answer to this has it, beside its own.
    await desk.route('/cloud/off', { cwd: other });
    await settle(desk, lap, desk);
    expect(ann.words()).toEqual([BEFORE]);
    expect(await where(desk, at)).toMatchObject({ off: false, personal: true });
    expect(await where(desk, other)).toMatchObject({ off: true, synced: null });
  });

  it('a summary on its way as it is switched off goes later, with "on"', async () => {
    const { desk, lap, at, copy } = await both('with a remote');
    session(lap, copy, 'Moved the site to the new host');
    // It waits at the laptop. Before that has looked again, the desk switches the project off.
    const { queueSummaries } = await import('../../packages/team/src/me.js');
    expect(queueSummaries(lap.sync)).toBe(1);
    await desk.route('/cloud/off', { cwd: at });
    await lap.sync.push();
    expect(ann.words('summary')).toEqual([]);
    await settle(lap, desk);
    await lap.route('/cloud/on', { cwd: copy });
    await settle(lap, desk);
    expect(ann.words('summary')).toEqual(['Moved the site to the new host']);
  });

  it('a server that refuses the switch for good does not stop everything else', async (ctx) => {
    const { fake } = ann.server;
    if (!fake) return ctx.skip();
    const { desk, at } = await both('with a remote');
    fake.fullSwitches = true;
    await expect(desk.route('/cloud/off', { cwd: at })).rejects.toThrow('up to');
    const other = await ann.repository('github.com/acme/api', 'desk', 'api');
    note(desk, other, 'The api listens on port 8080');
    await work(desk, other);
    note(desk, at, DESK);
    await settle(desk);
    expect(desk.sync.state).toBe('ok');
    // This computer keeps its word all the same.
    expect(ann.words()).toEqual(['The api listens on port 8080', BEFORE]);
    expect(await where(desk, at)).toMatchObject({ synced: null, off: true });
  });
});

describe('an older MyPi on the other computer', () => {
  const headers = 3;
  it('brings no old words back over those she wrote while it was off', async () => {
    const { desk, lap, at } = await both('with a remote');
    // The laptop sleeps: its own copy, sent a moment late, would look newer than a change that is milliseconds old.
    asleep(lap);
    const [first] = desk.memory.items.list({ limit: 9 });
    const secret = note(desk, at, 'The client pays late');
    desk.memory.items.keep(secret.id, 'me');
    await settle(desk);
    await desk.route('/cloud/off', { cwd: at });
    desk.memory.items.update(first!.id, { text: 'Written since' }, 'edit', 'user');
    desk.memory.items.update(secret.id, { text: 'The client pays in May' }, 'edit', 'user');
    await desk.route('/cloud/on', { cwd: at });
    await settle(desk);
    expect(ann.words()).toEqual(['The client pays in May', 'Written since']);
    // It has them as they were, and sends them whole: it does not know that they are there.
    const { projects } = (
      await api<{ projects: { id: string; remote: string }[] }>(
        ann.server.base,
        ann.ann.token,
        'GET',
        'me',
        undefined,
        headers,
      )
    ).body;
    const op = (remote: string, uid: string, text: string, more: object = {}) => ({
      opId: `op-older-${uid.length}`,
      kind: 'note',
      uid,
      project: projects.find((p) => p.remote === remote)!.id,
      before: null,
      patch: { text, type: 'fact', status: 'active', supersededBy: null, learned: 1, ...more },
    });
    const { body } = await api<{ results: { ok: boolean; code?: string }[] }>(
      ann.server.base,
      ann.ann.token,
      'POST',
      'push',
      {
        ops: [
          op(SITE, first!.uid!, BEFORE),
          op('me:', `${secret.uid}.me`, 'The client pays late', { scope: SITE, scopeName: 'site' }),
        ],
      },
      headers,
    );
    expect(body.results.map(({ code }) => code)).toEqual(['exists', 'exists']);
    await settle(desk);
    expect(ann.words()).toEqual(['The client pays in May', 'Written since']);
  });
  it('cannot bring it back, and hears why', async () => {
    const { desk, at } = await both('with a remote');
    await desk.route('/cloud/off', { cwd: at });
    const post = (path: string, body: object) =>
      api<{ error?: { message: string; code?: string } }>(
        ann.server.base,
        ann.ann.token,
        'POST',
        path,
        body,
        headers,
      );
    // As it joins a project it works in, whatever port its address names.
    for (const remote of [SITE, 'github.com:22/acme/site', 'GitHub.com/Acme/Site']) {
      const joined = await post('projects', { name: 'site', remote });
      expect(joined.status).toBe(409);
      expect(joined.body.error).toMatchObject({
        code: 'switched-off',
        message: expect.stringContaining('mypi upgrade') as string,
      });
    }
    // As it sends a note that she keeps, and the summary of a session there.
    const me = desk.sync.allProjects().find((p) => p.remote === 'me:')!.id;
    const patch = { scope: SITE, scopeName: 'site', learned: 1, source: 'manual' };
    const op = (kind: string, more: object) => ({
      opId: `op-${kind}-12345`,
      kind,
      uid: `x-${kind}`,
      project: me,
      patch: { ...patch, ...more },
    });
    const { body } = await api<{ results: { ok: boolean; code?: string }[] }>(
      ann.server.base,
      ann.ann.token,
      'POST',
      'push',
      { ops: [op('note', { text: 'Kept', type: 'fact', status: 'active', supersededBy: null })] },
      headers,
    );
    expect(body.results).toEqual([expect.objectContaining({ ok: false, code: 'switched-off' })]);
    expect(ann.words()).toEqual([]);
  });

  it('may have done so before the upgrade: then it goes off again, and she hears of it', async () => {
    const { desk, lap, at, copy } = await both('with a remote');
    // As 0.35.6 left it: switched off here once, and back since the laptop worked there.
    desk.memory.db
      .prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('cloud.off', ?)")
      .run(JSON.stringify([desk.memory.project(at).id]));
    await settle(desk);
    expect(ann.words()).toEqual([]);
    expect(told(desk)).toEqual([expect.stringContaining('site is off again')]);
    await work(lap, copy);
    await settle(lap, desk);
    expect(ann.words()).toEqual([]);
    expect(told(lap)).toEqual([expect.stringContaining('site no longer syncs')]);
    expect(notesIn(desk, at)).toEqual([BEFORE]);
    expect(notesIn(lap, copy)).toEqual([BEFORE]);
  });

  it('keeps `cloud off` and `cloud on` as it had them', async () => {
    const { desk } = await both('with a remote');
    const project = desk.sync.projects()[0]!.id;
    const call = (method: string, path: string, body?: object) =>
      api<{ id: string }>(ann.server.base, ann.ann.token, method, path, body, headers);
    expect((await call('DELETE', `projects/${project}`)).status).toBe(200);
    expect((await call('POST', 'projects', { name: 'site', remote: SITE })).status).toBe(200);
  });
});

describe('what else the server has of it', () => {
  it('summaries and kept notes go with it, stay on her computers, and come back with "on"', async () => {
    const { desk, lap, at, copy } = await both('with a remote');
    const other = await ann.repository('github.com/acme/api', 'desk', 'api');
    note(desk, other, 'The api listens on port 8080');
    await work(desk, other);
    const kept = note(desk, at, 'The client pays late');
    await desk.route('/memory/private', { id: kept.id });
    session(desk, at, 'Moved the site to the new host');
    session(desk, other, 'Repaired the login');
    await settle(desk, lap);
    expect(ann.words()).toContain('The client pays late');
    expect(ann.words('summary')).toEqual(['Moved the site to the new host', 'Repaired the login']);
    const summaries = (who: Computer) =>
      (who.memory.db.prepare('SELECT summary FROM episodes ORDER BY summary').all() as object[])
        .length;
    expect(summaries(lap)).toBe(2);

    await lap.route('/cloud/off', { cwd: copy });
    expect(ann.words()).toEqual(['The api listens on port 8080']);
    expect(ann.words('summary')).toEqual(['Repaired the login']);
    // What she does there from now on stays too, on both.
    for (const [who, folder] of [[desk, at] as const, [lap, copy] as const]) {
      session(who, folder, 'Wrote to the client');
      const secret = note(who, folder, 'The contract ends in May');
      await who.route('/memory/private', { id: secret.id });
      who.memory.items.supersede(secret.id, 'The contract ends in June', 'user correction');
      await work(who, folder);
    }
    await settle(desk, lap, desk, lap);
    expect(ann.words()).toEqual(['The api listens on port 8080']);
    expect(ann.words('summary')).toEqual(['Repaired the login']);
    // Nothing is gone from a computer, though it is gone from the server.
    for (const [who, folder] of [[desk, at] as const, [lap, copy] as const]) {
      expect(notesIn(who, folder)).toContain('The client pays late');
      expect(summaries(who)).toBe(3);
    }

    await desk.route('/cloud/on', { cwd: at });
    await settle(desk, lap, desk);
    expect(ann.words()).toContain('The client pays late');
    expect(ann.words()).toContain('The contract ends in June');
    expect(ann.words('summary')).toContain('Moved the site to the new host');
    expect(ann.words('summary')).toContain('Wrote to the client');
  });

  it('a hundred sessions in it do not hold up the summaries of other projects', async () => {
    const { desk, at } = await both('with a remote');
    await desk.route('/cloud/off', { cwd: at });
    for (let i = 0; i < 120; i++) session(desk, at, `Session ${i} in the site`);
    const other = await ann.repository('github.com/acme/api', 'desk', 'api');
    note(desk, other, 'The api listens on port 8080');
    await work(desk, other);
    session(desk, other, 'Repaired the login');
    await settle(desk);
    expect(ann.words('summary')).toEqual(['Repaired the login']);
  });

  it('"Stop syncing" on the dashboard is the same', async () => {
    const { desk, lap, at, copy } = await both('with a remote');
    // What the server does there: it switches the project off by itself.
    const words = [{ mark: projectMark(ann.ann.id, SITE), off: true, ago: 0 }];
    // Her browser shows what the server has: nobody asks there whether a computer has read it.
    const seen = Object.fromEntries(desk.sync.allProjects().map(({ id }) => [id, 1e15]));
    const gone = await api(ann.server.base, ann.ann.token, 'POST', 'switches', { words, seen });
    expect(gone.status).toBe(200);
    for (const [who, folder] of [[desk, at] as const, [lap, copy] as const])
      await work(who, folder);
    await settle(desk, lap, desk);
    expect(ann.words()).toEqual([]);
    expect(told(desk)).toEqual([expect.stringContaining('site no longer syncs')]);
  });
});

describe('a run in it', () => {
  /** A run on this computer, as research tells of it. */
  function run(who: Computer, folder: string, state: 'done' | 'running') {
    const project = who.memory.project(folder).id;
    who.memory.db
      .prepare(
        `INSERT INTO tasks(id, name, project, repo, spec_path, spec_hash, spec, mode, state, isolation, created)
         VALUES ('t1', 'speed', ?, ?, '', '', '{}', 'loop', ?, 'none', 1)`,
      )
      .run(project, folder, state);
    const task = {
      ...{
        id: 't1',
        name: 'speed',
        kind: 'optimize',
        goal: 'Make the tests faster',
        state,
        project,
      },
      ...{ recall: 'all', private: false, metricName: 'seconds', direction: 'minimize' },
      ...{ baseline: 90, best: 40, experiments: 1, kept: 1, branch: 'mypi/speed', focus: null },
      confirmation: { verdict: 'confirmed' },
    };
    const snapshot = { task, experiments: [], findings: [], playbook: [] };
    who.routes.set('/research/snapshot', () => snapshot);
    who.routes.set('/research/report', () => ({ text: 'It is faster.' }));
  }
  const results = () => ann.server.records().filter((r) => r.kind === 'run' && !r.deleted).length;

  it('its result goes with it, and comes back with "on"', async () => {
    const { desk, at } = await both('with a remote');
    run(desk, at, 'done');
    await settle(desk);
    await expect.poll(results).toBe(1);
    await desk.route('/cloud/off', { cwd: at });
    await settle(desk);
    expect(results()).toBe(0);
    await desk.route('/cloud/on', { cwd: at });
    await settle(desk);
    await expect.poll(results).toBe(1);
  });

  it('while it works, no card of it is shown again', async (ctx) => {
    const { fake } = ann.server;
    if (!fake) return ctx.skip();
    const { desk, at } = await both('with a remote');
    run(desk, at, 'running');
    const cards = () => fake.seen.filter((c) => c.method === 'PUT' && c.path === 'live').length;
    desk.fire({ type: 'research.state', task: 't1' });
    await expect.poll(cards).toBe(1);
    await desk.route('/cloud/off', { cwd: at });
    // As when the live channel comes back.
    for (const again of desk.sync.reconnected) again();
    await settle(desk);
    expect(cards()).toBe(1);
  });
});

describe('the server', () => {
  it('knows a project that is off by its fingerprint, and not by its address or name', async (ctx) => {
    const { fake } = ann.server;
    if (!fake) return ctx.skip();
    const { desk, at } = await both('with a remote');
    await desk.route('/cloud/off', { cwd: at });
    const mark = projectMark(ann.ann.id, SITE);
    const body = fake.seen.find((call) => call.path === 'switches')!
      .body as unknown as SwitchesBody;
    expect(body.words[0]).toEqual({
      mark,
      off: true,
      ago: expect.any(Number) as number,
      project: expect.stringMatching(/^p_/) as string,
    });
    // What it was before it had an address, by its first commit: a fork has the same, so that only holds.
    expect(body.words.slice(1)).toMatchObject([{ off: true, hold: true }]);
    expect(JSON.stringify(body)).not.toMatch(/acme|site/);
    expect(JSON.stringify([...fake.switches.get(ann.ann.id)!])).not.toMatch(/acme|site/);
  });

  it('that has forgotten it hears it again', async (ctx) => {
    const { fake } = ann.server;
    if (!fake) return ctx.skip();
    const { desk, lap, at, copy } = await both('with a remote');
    await desk.route('/cloud/off', { cwd: at });
    // It came back from a copy that is older than this.
    fake.switches.clear();
    await settle(desk);
    await work(lap, copy);
    await settle(lap, desk);
    expect(ann.words()).toEqual([]);
  });

  it.each(['on', 'off'] as const)(
    'that came back from an older copy hears her last word once more (%s)',
    async (last) => {
      const { fake } = ann.server;
      if (!fake) return;
      const { desk, lap, at, copy } = await both('with a remote');
      if (last === 'on') await desk.route('/cloud/off', { cwd: at });
      await settle(desk, lap);
      const records = fake.copy();
      const projects = new Map(
        [...fake.projects].map(([id, p]) => [id, { ...p, members: new Map(p.members) }]),
      );
      const words = new Map(fake.switches.get(ann.ann.id) ?? []);
      await desk.route(`/cloud/${last}`, { cwd: at });
      note(desk, at, DESK);
      await settle(desk, lap);
      // The copy has neither that word nor what she wrote since.
      fake.restore(records);
      fake.projects = projects;
      fake.switches.set(ann.ann.id, words);
      await settle(desk, lap);
      for (const [who, folder] of [[desk, at] as const, [lap, copy] as const])
        await work(who, folder);
      await settle(desk, lap);
      expect(ann.words()).toEqual(last === 'on' ? [BEFORE, DESK].sort() : []);
      for (const [who, folder] of [[desk, at] as const, [lap, copy] as const])
        expect(await where(who, folder)).toMatchObject({ off: last === 'off' });
      expect(notesIn(desk, at)).toEqual([BEFORE, DESK].sort());
    },
  );

  it('that ran an older release for a while: "on" from that time counts, and the laptop takes nothing away', async () => {
    const { fake } = ann.server;
    if (!fake) return;
    const { desk, lap, at, copy } = await both('with a remote');
    await desk.route('/cloud/off', { cwd: at });
    await settle(desk, lap);
    fake.noSwitches = true;
    for (const who of [desk, lap]) who.sync.forgetInfo();
    await settle(desk, lap);
    // The laptop cannot hear of that now. For it the project is still off, and comes from elsewhere.
    await desk.route('/cloud/on', { cwd: at });
    note(desk, at, DESK);
    await settle(desk, lap, desk);
    expect(ann.words()).toEqual([BEFORE, DESK].sort());
    // The newer one starts again, and what is off by its table goes: `clearOff`.
    fake.noSwitches = false;
    const { records } = fake as unknown as { records: Map<string, { project: string }> };
    for (const p of [...fake.projects.values()].filter((one) => one.remote === SITE)) {
      for (const [key, r] of records) if (r.project === p.id) records.delete(key);
      fake.projects.delete(p.id);
    }
    for (const who of [desk, lap]) who.sync.forgetInfo();
    await settle(desk, lap, desk);
    await work(lap, copy);
    await settle(lap, desk);
    expect(ann.words()).toEqual([BEFORE, DESK].sort());
    expect(notesIn(lap, copy)).toEqual([BEFORE, DESK].sort());
  });

  it('that is older holds no switches: this computer sends nothing, and does not take it back', async (ctx) => {
    const { fake } = ann.server;
    if (!fake) return ctx.skip();
    fake.noSwitches = true;
    const { desk, lap, at, copy } = await both('with a remote');
    await desk.route('/cloud/off', { cwd: at });
    expect(ann.words()).toEqual([]);
    note(desk, at, DESK);
    await settle(lap);
    await work(lap, copy);
    await settle(lap, desk, lap, desk);
    // The laptop brought it back, as ever there.
    expect(ann.words()).toEqual([BEFORE]);
    expect(await where(desk, at)).toMatchObject({ synced: null, off: true });
    // After its upgrade the server hears of it.
    fake.noSwitches = false;
    desk.sync.forgetInfo();
    lap.sync.forgetInfo();
    await settle(desk, lap);
    expect(ann.words()).toEqual([]);
  });

  it('knows nothing of it for another account', async () => {
    const { desk, at } = await both('with a remote');
    await desk.route('/cloud/off', { cwd: at });
    const ben = await ann.server.person('Ben', 'ben@example.com');
    const his = await ann.computer('ben', undefined, ben.token);
    const copy = ann.clone(at, SITE, 'ben', 'site');
    note(his, copy, 'The site needs Node 24');
    await work(his, copy);
    await settle(his);
    expect(ann.words()).toEqual(['The site needs Node 24']);
  });
});
