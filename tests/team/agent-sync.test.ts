// 0.35 (STEP3 A1): your MyPi's page and rules between your own computers. The newest change wins on
// every one of them and on the server, whoever sends first, also a rule taken back, and also when a
// computer's clock is wrong. A rule that was lost on the way would let an old copy answer for you.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agentUid,
  LIMITS,
  rulesPrint,
  type AgentDraft,
  type AgentUse,
  type MyPiView,
} from '@mypi/shared';
import {
  allowed,
  applyAgent,
  knowsEveryRule,
  pageOf,
  printOf,
  rulesFor,
  rulesProblem,
  stamp,
  travels,
  type Unsent,
  unsentProblem,
  useOf,
  writeAgent,
} from '@mypi/team';
import { pushAll } from '../helpers/push.js';
import { api, standInBackend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { tempDir } from '../helpers/tmp.js';

const WEB = 'github.com/acme/web';
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof standInBackend>>;
let ann: { token: string; id: string };
let team: string;
type Computer = Awaited<ReturnType<typeof teamPerson>>;
let desktop: Computer;
let laptop: Computer;
const all: Computer[] = [];
const computer = async (name: string, token = ann.token) => {
  const made = await teamPerson(dir.path, server.base, name, token, dir.path);
  all.push(made);
  return made;
};
/** What a computer writes at a moment of its own clock. */
const at = <T>(time: number, work: () => T): T => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(time);
  try {
    return work();
  } finally {
    clock.mockRestore();
  }
};
const use = (value: AgentUse): AgentDraft => ({ what: 'project', project: WEB, use: value });
const more = (person = 'u_ben'): AgentDraft => ({
  what: 'allow',
  team,
  person,
  project: WEB,
  notes: true,
  about: false,
});
const SWITCHED = {
  ...{ what: 'team' as const, answers: true, code: true, work: true },
  get team() {
    return team;
  },
};
/** A computer is off, or out of reach: what is done there waits. */
const off = (c: Computer) => c.sync.stop();
const on = async (c: Computer) => {
  await c.sync.start();
  await c.sync.ready;
};
/** What each computer ends with, and the server. */
const stored = (what: string) =>
  server
    .records()
    .filter((r) => r.kind === 'agent' && r.uid.startsWith(`${ann.id}:${what}`))
    .map((r) => (r.deleted ? { ...r.data, deleted: true } : r.data));
const printed = (r: { uid: string; deleted: boolean; data: Record<string, unknown> }) => ({
  uid: r.uid,
  at: Number(r.data.at),
  deleted: r.deleted,
  data: r.data,
});
/**
 * The print as a server works it out when a computer wants to answer (`ClaimBody`): from the
 * person's own records there, the deleted ones included.
 */
const serverPrint = () =>
  rulesPrint(
    server
      .records()
      .filter((r) => r.kind === 'agent' && r.author === ann.id)
      .map(printed),
  );
/** Earlier than now, so what is written then is due at once. */
const T = 1_790_000_000_000;

beforeEach(async () => {
  dir = await tempDir();
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  ann = await server.person('Ann', 'ann@example.com');
  team = server.fake.addTeam(ann.id, 'Acme').id;
  await api(server.base, ann.token, 'POST', 'projects', { name: 'web', remote: WEB, team }, 3);
  desktop = await computer('desktop');
  laptop = await computer('laptop');
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of all.splice(0)) {
    c.sync.stop();
    c.memory.close();
  }
  await server.close();
  await dir.cleanup();
});

describe('your page and rules on your other computers', () => {
  it('start as the design says: a team’s project answers its people, a team is off', async () => {
    await api(
      server.base,
      ann.token,
      'POST',
      'projects',
      { name: 'notes', remote: 'github.com/ann/notes' },
      3,
    );
    await desktop.sync.sync();
    expect(useOf(desktop.sync, WEB)).toBe('people');
    expect(useOf(desktop.sync, `handbook:${team}`)).toBe('people');
    expect(useOf(desktop.sync, 'github.com/ann/notes')).toBe('ask');
    expect(useOf(desktop.sync, 'github.com/ann/unknown')).toBe('ask');
    expect(useOf(desktop.sync, 'me:')).toBe('never');
    expect(rulesFor(desktop.sync, team)).toMatchObject({
      on: false,
      answers: true,
      code: true,
      work: true,
      allow: [],
      stamp: 0,
    });
    expect(pageOf(desktop.sync)).toBeNull();
    expect(travels(desktop.sync)).toBe(true);
  });

  it('arrive as they are: the page, a switch, a project’s rule, and who gets more', async () => {
    writeAgent(desktop.sync, { what: 'page', text: 'I own the web app.\n\nNow\n- The header' });
    writeAgent(desktop.sync, {
      what: 'team',
      team,
      on: true,
      answers: true,
      code: false,
      work: true,
    });
    writeAgent(desktop.sync, use('team'));
    writeAgent(desktop.sync, more());
    await pushAll(desktop.sync);
    await laptop.sync.pull();
    expect(pageOf(laptop.sync)?.text).toBe('I own the web app.\n\nNow\n- The header');
    expect(useOf(laptop.sync, WEB)).toBe('team');
    const { projects, ...rules } = rulesFor(laptop.sync, team);
    expect(rules).toEqual(
      expect.objectContaining({ on: true, code: false, stamp: stamp(desktop.sync) }),
    );
    expect(projects.map((p) => [p.key, p.use])).toEqual(
      expect.arrayContaining([
        [WEB, 'team'],
        [`handbook:${team}`, 'people'],
      ]),
    );
    expect(rules.allow).toEqual(allowed(desktop.sync));
    expect(rules.allow).toMatchObject([{ person: 'u_ben', project: WEB, notes: true }]);
    // Taken back there, it is gone here, and here the stamp moves with it.
    writeAgent(laptop.sync, more(), true);
    await pushAll(laptop.sync);
    await desktop.sync.pull();
    expect(allowed(desktop.sync)).toEqual([]);
    expect(stamp(desktop.sync)).toBe(stamp(laptop.sync));
    expect(stored('allow')).toEqual([{ what: 'allow', at: stamp(laptop.sync), deleted: true }]);
  });

  for (const first of ['the older', 'the newer'] as const)
    it(`changed on both while apart, ${first} one sent first: the newer change stays everywhere`, async () => {
      off(desktop);
      off(laptop);
      at(T, () => writeAgent(desktop.sync, use('team')));
      at(T + 60_000, () => writeAgent(laptop.sync, use('never')));
      for (const c of first === 'the older' ? [desktop, laptop] : [laptop, desktop]) await on(c);
      for (const c of [desktop, laptop]) await c.sync.sync();
      for (const c of [desktop, laptop]) {
        expect(useOf(c.sync, WEB)).toBe('never');
        expect(stamp(c.sync)).toBe(T + 60_000);
        expect(c.sync.pending().count).toBe(0);
      }
      expect(stored('project')).toEqual([
        { what: 'project', project: WEB, use: 'never', at: T + 60_000 },
      ]);
    });

  for (const first of ['the change', 'the deletion'] as const)
    it(`taken back on one and changed on the other, ${first} sent first: the later one stays`, async () => {
      at(T, () => writeAgent(desktop.sync, more()));
      await pushAll(desktop.sync);
      await laptop.sync.pull();
      off(desktop);
      off(laptop);
      const order = first === 'the change' ? [desktop, laptop] : [laptop, desktop];
      // The deletion is the later one: the rule is gone everywhere.
      at(T + 1000, () => writeAgent(desktop.sync, { ...more(), about: true } as AgentDraft));
      at(T + 2000, () => writeAgent(laptop.sync, more(), true));
      for (const c of order) await on(c);
      for (const c of [desktop, laptop]) await c.sync.sync();
      for (const c of [desktop, laptop]) expect(allowed(c.sync)).toEqual([]);
      expect(stored('allow')).toEqual([{ what: 'allow', at: T + 2000, deleted: true }]);
      // Now the change is the later one: the rule is back.
      off(desktop);
      off(laptop);
      at(T + 3000, () => writeAgent(laptop.sync, more(), true));
      at(T + 4000, () => writeAgent(desktop.sync, { ...more(), about: true } as AgentDraft));
      for (const c of order) await on(c);
      for (const c of [desktop, laptop]) await c.sync.sync();
      for (const c of [desktop, laptop])
        expect(allowed(c.sync)).toMatchObject([{ person: 'u_ben', about: true, at: T + 4000 }]);
    });

  it('a pull never puts an older rule over a newer one that waits here', async () => {
    off(laptop);
    at(T + 5000, () => writeAgent(laptop.sync, use('never')));
    at(T, () => writeAgent(desktop.sync, use('team')));
    await pushAll(desktop.sync);
    // The laptop is back, and only pulls: the older one arrives while its own still waits.
    laptop.sync.api = desktop.sync.api;
    await laptop.sync.pull();
    expect(stored('project')).toMatchObject([{ use: 'team', at: T }]);
    expect(useOf(laptop.sync, WEB)).toBe('never');
    expect(laptop.sync.pending().count).toBe(1);
    await pushAll(laptop.sync);
    expect(stored('project')).toMatchObject([{ use: 'never', at: T + 5000 }]);
  });

  it('a push of an older rule changes nothing on the server, and brings the newer one back', async () => {
    off(laptop);
    at(T, () => writeAgent(laptop.sync, use('team')));
    at(T + 5000, () => writeAgent(desktop.sync, use('never')));
    await pushAll(desktop.sync);
    const version = () => server.records().find((r) => r.kind === 'agent')?.version;
    expect(version()).toBe(1);
    // It pushes before it pulls.
    laptop.sync.api = desktop.sync.api;
    await pushAll(laptop.sync);
    expect(version()).toBe(1);
    expect(stored('project')).toMatchObject([{ use: 'never', at: T + 5000 }]);
    expect(useOf(laptop.sync, WEB)).toBe('never');
    expect(laptop.sync.pending().count).toBe(0);
  });

  it('a change is later than all before it, also when the clock went back a day', async () => {
    at(T, () => writeAgent(desktop.sync, use('team')));
    await pushAll(desktop.sync);
    await laptop.sync.pull();
    // The laptop's clock is a day behind. Its change is made after it saw the desktop's.
    at(T - 86_400_000, () => writeAgent(laptop.sync, use('never')));
    expect(stamp(laptop.sync)).toBe(T + 1);
    // Another rule's change there is later than that one too, so the stamp always moves.
    at(T - 86_400_000, () => writeAgent(laptop.sync, more()));
    expect(stamp(laptop.sync)).toBe(T + 2);
    at(T - 86_400_000, () => writeAgent(laptop.sync, more(), true));
    expect(stamp(laptop.sync)).toBe(T + 3);
    await pushAll(laptop.sync);
    await desktop.sync.pull();
    expect(useOf(desktop.sync, WEB)).toBe('never');
    expect(stamp(desktop.sync)).toBe(T + 3);
  });

  it('two changes of the same moment: the server’s stays, and all end with the same', async () => {
    off(desktop);
    off(laptop);
    at(T, () => writeAgent(desktop.sync, use('team')));
    at(T, () => writeAgent(laptop.sync, use('never')));
    await on(laptop);
    await on(desktop);
    for (const c of [desktop, laptop]) {
      await c.sync.sync();
      expect(useOf(c.sync, WEB)).toBe('never');
      expect(c.sync.pending().count).toBe(0);
    }
  });

  it('a rule changed while another change of it is on its way goes next', async () => {
    const post = desktop.sync.api!.post;
    let once = true;
    desktop.sync.api!.post = (async (path: string, body: unknown) => {
      const answer = await post(path, body);
      if (path === 'push' && once) {
        once = false;
        writeAgent(desktop.sync, use('never'));
      }
      return answer;
    }) as typeof post;
    writeAgent(desktop.sync, use('team'));
    await desktop.sync.push();
    expect(stored('project')).toMatchObject([{ use: 'team' }]);
    expect(desktop.sync.pending().count).toBe(1);
    await desktop.sync.push();
    expect(stored('project')).toMatchObject([{ use: 'never' }]);
    expect(useOf(desktop.sync, WEB)).toBe('never');
  });

  it('a rule goes with the next sync, not after the pause of a push that failed', async () => {
    const post = desktop.sync.api!.post;
    desktop.sync.api!.post = (() => Promise.reject(new Error('offline'))) as typeof post;
    writeAgent(desktop.sync, use('never'));
    for (let i = 0; i < 3; i++) {
      desktop.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
      await desktop.sync.push().catch(() => {});
    }
    expect(desktop.sync.pending().next).toBeGreaterThan(Date.now());
    desktop.sync.api!.post = post;
    await desktop.sync.sync();
    expect(stored('project')).toMatchObject([{ use: 'never' }]);
  });
});

describe('the print of the rules a computer would answer by', () => {
  it('tells of a rule made earlier elsewhere, which the stamp cannot', async () => {
    // The desktop is off: she sets web to never there. A little later she saves her page here.
    off(desktop);
    at(T + 100, () => writeAgent(desktop.sync, use('never')));
    at(T + 101, () => writeAgent(laptop.sync, { what: 'page', text: 'I own the web app.' }));
    await pushAll(laptop.sync);
    expect(printOf(laptop.sync)).toBe(serverPrint());
    // The desktop is back. Until the laptop pulls, it has the newest stamp, and the old rule.
    off(laptop);
    await on(desktop);
    expect(stored('project')).toMatchObject([{ use: 'never', at: T + 100 }]);
    expect(stamp(laptop.sync)).toBe(T + 101);
    expect(stamp(laptop.sync)).toBe(stamp(desktop.sync));
    expect(useOf(laptop.sync, WEB)).toBe('people');
    expect(printOf(laptop.sync)).not.toBe(serverPrint());
    expect(printOf(desktop.sync)).toBe(serverPrint());
    // Refused, it syncs: now it has the rule, and the print to answer with.
    await on(laptop);
    expect(useOf(laptop.sync, WEB)).toBe('never');
    expect(printOf(laptop.sync)).toBe(serverPrint());
  });

  it('is not the server’s while a change of its own waits, and counts what was taken back', async () => {
    expect(printOf(desktop.sync)).toBe(serverPrint());
    writeAgent(desktop.sync, more());
    writeAgent(desktop.sync, more(), true);
    expect(printOf(desktop.sync)).not.toBe(serverPrint());
    await pushAll(desktop.sync);
    expect(printOf(desktop.sync)).toBe(serverPrint());
    expect(printOf(laptop.sync)).not.toBe(serverPrint());
    await laptop.sync.pull();
    expect(printOf(laptop.sync)).toBe(serverPrint());
  });

  /** A newer MyPi on another computer of hers wrote a rule of a kind this one does not know. */
  const newer = (deleted: boolean, time: number) => {
    const me = desktop.sync.allProjects().find((p) => p.remote === 'me:')!.id;
    const uid = `${ann.id}:quiet:${'c'.repeat(40)}`;
    const key = `${me}/agent/${uid}`;
    server.fake.records.set(key, {
      kind: 'agent',
      uid,
      project: me,
      author: ann.id,
      updatedBy: ann.id,
      version: (server.fake.records.get(key)?.version ?? 0) + 1,
      deleted,
      data: { what: 'quiet', at: time, ...(deleted ? {} : { hours: 'at night' }) },
      seq: Math.max(0, ...server.records().map((r) => r.seq)) + 1,
      created: time,
      updated: time,
    });
  };

  it('never fits while there is a rule of a kind this MyPi does not know', async () => {
    writeAgent(desktop.sync, use('team'));
    await pushAll(desktop.sync);
    expect(knowsEveryRule(desktop.sync)).toBe(true);
    newer(false, T + 7);
    expect(printOf(desktop.sync)).not.toBe(serverPrint());
    // It pulls and syncs, and has the record. That does not help: it cannot read it.
    await desktop.sync.sync();
    expect(desktop.sync.record('agent', `${ann.id}:quiet:${'c'.repeat(40)}`)).toBeTruthy();
    expect(knowsEveryRule(desktop.sync)).toBe(false);
    expect(printOf(desktop.sync)).not.toBe(serverPrint());
    // Nor does it fit a server that lost the rule: this computer has seen that there is one.
    const known = server.records().filter((r) => r.kind === 'agent' && r.data.what !== 'quiet');
    expect(printOf(desktop.sync)).not.toBe(rulesPrint(known.map(printed)));
  });

  it('nor when a newer MyPi ran here once, and left such a rule in the table only', async () => {
    writeAgent(laptop.sync, use('team'));
    await pushAll(laptop.sync);
    expect(printOf(laptop.sync)).toBe(serverPrint());
    laptop.memory.db
      .prepare("INSERT INTO agent_records(uid, what, data, at) VALUES (?, 'quiet', '{}', ?)")
      .run(`${ann.id}:quiet:${'c'.repeat(40)}`, T + 7);
    expect(knowsEveryRule(laptop.sync)).toBe(false);
    expect(printOf(laptop.sync)).not.toBe(serverPrint());
  });

  it('fits again once that rule is taken back: there is nothing left to read in it', async () => {
    newer(false, T + 7);
    await desktop.sync.sync();
    newer(true, T + 9);
    expect(printOf(desktop.sync)).not.toBe(serverPrint());
    await desktop.sync.sync();
    expect(knowsEveryRule(desktop.sync)).toBe(true);
    expect(printOf(desktop.sync)).toBe(serverPrint());
  });

  it('does not count a rule it has only a copy of, and does not obey yet', async () => {
    writeAgent(desktop.sync, use('never'));
    await pushAll(desktop.sync);
    await laptop.sync.pull();
    // As after an upgrade from 0.34, before the first sync.
    laptop.memory.db.prepare('DELETE FROM agent_records').run();
    expect(useOf(laptop.sync, WEB)).toBe('people');
    expect(printOf(laptop.sync)).not.toBe(serverPrint());
    await laptop.sync.sync();
    expect(printOf(laptop.sync)).toBe(serverPrint());
  });

  it('does not fit when two computers changed one rule at the same moment', async () => {
    writeAgent(desktop.sync, use('team'));
    const uid = `${ann.id}:project:`;
    await pushAll(desktop.sync);
    await laptop.sync.pull();
    expect(printOf(laptop.sync)).toBe(serverPrint());
    // The same `at`, another choice: the times alone would say that nothing differs.
    laptop.memory.db
      .prepare(
        `UPDATE agent_records SET data = json_set(data, '$.use', 'never') WHERE substr(uid, 1, ?) = ?`,
      )
      .run(uid.length, uid);
    expect(printOf(laptop.sync)).not.toBe(serverPrint());
  });

  it('is of the person signed in alone', () => {
    writeAgent(desktop.sync, use('never'));
    desktop.sync.link = { ...desktop.sync.link!, user: { id: 'u_ben', name: 'Ben', email: 'b' } };
    expect(printOf(desktop.sync)).toBe(rulesPrint([]));
    desktop.sync.link = null;
    expect(printOf(desktop.sync)).toBe(rulesPrint([]));
  });
});

describe('where your page and rules go, and where they do not', () => {
  it('only to your own `me:` project; a teammate gets none of it', async () => {
    const ben = await server.person('Ben', 'ben@example.com');
    server.fake.joinTeam(team, ben.id);
    const his = await computer('ben', ben.token);
    writeAgent(desktop.sync, { what: 'page', text: 'I own the web app.' });
    writeAgent(desktop.sync, more(ben.id));
    await pushAll(desktop.sync);
    await his.sync.sync();
    const me = desktop.sync.allProjects().find((p) => p.remote === 'me:')!.id;
    const sent = server.records().filter((r) => r.kind === 'agent');
    expect(sent.map((r) => r.project)).toEqual([me, me]);
    const pulled = await api(server.base, ben.token, 'GET', 'pull?since=', undefined, 3);
    expect(JSON.stringify(pulled.body)).not.toContain('agent');
    expect(JSON.stringify(pulled.body)).not.toContain('I own the web app');
    expect(his.memory.db.prepare('SELECT count(*) AS n FROM agent_records').get()).toEqual({
      n: 0,
    });
  });

  it('stay here for a server that does not take them, and go once it does', async () => {
    server.fake.noAgentPage = true;
    desktop.sync.forgetInfo();
    await desktop.sync.sync();
    expect(travels(desktop.sync)).toBe(false);
    server.fake.seen.length = 0;
    writeAgent(desktop.sync, { what: 'page', text: 'I own the web app.' });
    writeAgent(desktop.sync, more(), true);
    await desktop.sync.sync();
    expect(pageOf(desktop.sync)?.text).toBe('I own the web app.');
    expect(desktop.sync.pending().count).toBe(0);
    expect(JSON.stringify(server.fake.seen)).not.toContain('I own the web app');
    server.fake.noAgentPage = false;
    desktop.sync.forgetInfo();
    await desktop.sync.sync();
    await laptop.sync.pull();
    expect(pageOf(laptop.sync)?.text).toBe('I own the web app.');
    expect(stamp(laptop.sync)).toBe(stamp(desktop.sync));
  });

  it('stay here while notes about you do (cloud-sync-me), and go when that is on again', async () => {
    await desktop.route('/cloud/me', { on: false });
    writeAgent(desktop.sync, use('never'));
    await desktop.sync.sync();
    expect(travels(desktop.sync)).toBe(false);
    expect(stored('project')).toEqual([]);
    await desktop.route('/cloud/me', { on: true });
    await laptop.sync.pull();
    expect(useOf(laptop.sync, WEB)).toBe('never');
  });

  it('are read from what an older MyPi kept here before the upgrade', async () => {
    writeAgent(desktop.sync, use('never'));
    writeAgent(desktop.sync, more());
    writeAgent(desktop.sync, more(), true);
    await pushAll(desktop.sync);
    await laptop.sync.pull();
    // As 0.34 leaves it: the records are there, the cursor is past them, and nothing read them.
    laptop.memory.db.prepare('DELETE FROM agent_records').run();
    expect(useOf(laptop.sync, WEB)).toBe('people');
    await laptop.sync.sync();
    expect(useOf(laptop.sync, WEB)).toBe('never');
    expect(allowed(laptop.sync)).toEqual([]);
    expect(stamp(laptop.sync)).toBe(stamp(desktop.sync));
  });

  it('go again to a server that was restored from a copy without them', async () => {
    server.fake.epoch = 'first';
    await desktop.sync.sync();
    const before = server.fake.copy();
    writeAgent(desktop.sync, use('never'));
    await pushAll(desktop.sync);
    server.fake.restore(before);
    expect(stored('project')).toEqual([]);
    await desktop.sync.sync();
    expect(stored('project')).toMatchObject([{ use: 'never' }]);
  });

  it('another person signed in with this memory has none of them', () => {
    writeAgent(desktop.sync, { what: 'page', text: 'I own the web app.' });
    writeAgent(desktop.sync, use('team'));
    writeAgent(desktop.sync, more());
    desktop.sync.link = { ...desktop.sync.link!, user: { id: 'u_ben', name: 'Ben', email: 'b' } };
    expect(pageOf(desktop.sync)).toBeNull();
    expect(useOf(desktop.sync, WEB)).toBe('people');
    expect(allowed(desktop.sync)).toEqual([]);
    expect(stamp(desktop.sync)).toBe(0);
    // Signed out: nothing, and nothing can be written.
    desktop.sync.link = null;
    expect(stamp(desktop.sync)).toBe(0);
    expect(() => writeAgent(desktop.sync, use('team'))).toThrow('not signed in');
  });
});

describe('a time from the future', () => {
  const DAY = 86_400_000;
  /** The computers' clocks are so far off, and the server's is right. Returns how to set them right. */
  const clocksOff = (by: number) => {
    const { now } = Date;
    server.fake.now = now;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + by);
    return () => clock.mockRestore();
  };
  const raw = (uid: string) =>
    desktop.memory.db.prepare('SELECT at, here FROM agent_records WHERE uid = ?').get(uid);
  /** A record as a server without the rule would give it, and as it would lie here from before. */
  const planted = (draft: AgentDraft, time: number) => {
    const uid = agentUid(ann.id, draft);
    const data = { ...draft, at: time };
    desktop.memory.db
      .prepare('INSERT OR REPLACE INTO agent_records(uid, what, data, at) VALUES (?, ?, ?, ?)')
      .run(uid, draft.what, JSON.stringify(data), time);
    return { uid, data, deleted: false };
  };

  it('from another computer is none: what it says does not hold, and the next change wins', async () => {
    const now = Date.now();
    for (const time of [now + DAY + 60_000, 8.64e15]) {
      const uid = agentUid(ann.id, more());
      const data = { ...more(), at: time } as Record<string, unknown>;
      expect(applyAgent(desktop.sync, { uid, data, deleted: false }), String(time)).toBe(false);
      // One that lies here already, from wherever it came.
      planted(more(), time);
      planted(use('team'), time);
      expect(allowed(desktop.sync)).toEqual([]);
      expect(useOf(desktop.sync, WEB)).toBe('people');
      expect(stamp(desktop.sync)).toBeLessThanOrEqual(now + DAY);
      // She takes it back, and chooses for the project: taken here, on the server and elsewhere.
      writeAgent(desktop.sync, more(), true);
      const at = writeAgent(desktop.sync, use('never'));
      expect(at).toBeLessThan(Date.now() + 1000);
      await desktop.sync.sync();
      await laptop.sync.sync();
      for (const c of [desktop, laptop])
        expect([useOf(c.sync, WEB), allowed(c.sync)]).toEqual(['never', []]);
      expect(printOf(desktop.sync)).toBe(serverPrint());
    }
  });

  it('that a server holds all the same is said, and never asked for again and again', async () => {
    writeAgent(desktop.sync, use('never'));
    await pushAll(desktop.sync);
    const [key, record] = [...server.fake.records.entries()].find(([, r]) => r.kind === 'agent')!;
    const far = { ...record.data, use: 'team', at: 8.64e15 };
    server.fake.records.set(key, { ...record, version: 9, seq: 1_000_000, data: far });
    await desktop.sync.sync();
    expect(useOf(desktop.sync, WEB)).toBe('never');
    expect(rulesProblem(desktop.sync)?.text).toContain('a rule of yours from the future');
    const pushes = () => server.fake.seen.filter((call) => call.path === 'push').length;
    writeAgent(desktop.sync, use('ask'));
    const before = pushes();
    await desktop.sync.push();
    await desktop.sync.push();
    expect(pushes()).toBe(before + 1);
  });

  it('a clock that is days behind takes the rules of today, by the time the server wrote on them', async () => {
    writeAgent(desktop.sync, use('team'));
    await pushAll(desktop.sync);
    const setRight = clocksOff(-5 * DAY);
    await laptop.sync.pull();
    expect(useOf(laptop.sync, WEB)).toBe('team');
    // And what she closes there is newer than that, on the server too.
    writeAgent(laptop.sync, use('never'));
    await pushAll(laptop.sync);
    setRight();
    await desktop.sync.pull();
    expect(useOf(desktop.sync, WEB)).toBe('never');
  });

  it('written here while this clock was ahead: it holds, waits, is said, and goes once that is right', async () => {
    writeAgent(desktop.sync, { ...SWITCHED, on: true });
    writeAgent(desktop.sync, more());
    await desktop.sync.sync();
    const setRight = clocksOff(3 * DAY);
    // She closes three things, and the server takes none of them.
    const off = await desktop.route<Unsent>('/team/agent/switch', { on: false });
    expect(off.unsent).toEqual({
      text: 'The clock of this computer is ahead, so your last change of the rules waits here.',
      fix: 'Set the clock right. Then the change goes by itself.',
    });
    writeAgent(desktop.sync, more(), true);
    writeAgent(desktop.sync, use('never'));
    await desktop.sync.sync();
    expect(desktop.logged.join()).not.toContain('not synced');
    expect(stored('project')).toEqual([]);
    const holds = () => [
      rulesFor(desktop.sync, team).on,
      allowed(desktop.sync),
      useOf(desktop.sync, WEB),
    ];
    expect(holds()).toEqual([false, [], 'never']);
    // The clock is set right. Nothing that she closed opens for a moment, whatever is asked first.
    setRight();
    expect(holds()).toEqual([false, [], 'never']);
    expect((await desktop.route<MyPiView>('/team/agent')).unsent).toEqual(off.unsent);
    // By itself: nobody presses anything.
    await vi.waitFor(() => expect(unsentProblem(desktop.sync)).toBeNull(), 8000);
    expect(stamp(desktop.sync)).toBeLessThan(Date.now() + 1000);
    await laptop.sync.pull();
    expect(holds()).toEqual([false, [], 'never']);
    expect([rulesFor(laptop.sync, team).on, allowed(laptop.sync), useOf(laptop.sync, WEB)]).toEqual(
      [false, [], 'never'],
    );
    expect(printOf(laptop.sync)).toBe(printOf(desktop.sync));
    expect(raw(agentUid(ann.id, use('never')))).toMatchObject({ here: 1 });
  }, 20_000);

  it('is said also when another push was on its way as she changed it', async () => {
    const setRight = clocksOff(3 * DAY);
    const api = desktop.sync.api!;
    const { post } = api;
    let letGo = () => {};
    const held = new Promise<void>((resolve) => (letGo = resolve));
    api.post = (async (path: string, body: unknown) => {
      if (path === 'push') await held;
      return post.call(api, path, body);
    }) as typeof post;
    writeAgent(desktop.sync, use('ask'));
    const first = desktop.sync.push();
    const off = desktop.route<Unsent>('/team/agent/page', { text: 'I own the web app' });
    letGo();
    await first;
    expect((await off).unsent?.text).toContain('The clock of this computer is ahead');
    const waits = desktop.memory.db.prepare('SELECT error FROM team_outbox').all();
    expect(waits.map((row) => row.error)).toEqual(['clock-ahead', 'clock-ahead']);
    setRight();
  });

  it('where nothing syncs but the switch, that one waits and goes in the same way', async () => {
    server.fake.noAgentPage = true;
    desktop.sync.forgetInfo();
    await desktop.sync.sync();
    await desktop.route('/team/agent/switch', { on: true });
    const known = () => server.fake.threads.agents.get(`${team} ${ann.id}`);
    expect(known()).toMatchObject({ on: true });
    const setRight = clocksOff(3 * DAY);
    const off = await desktop.route<Unsent>('/team/agent/switch', { on: false });
    expect([off.unsent?.fix, known()!.on]).toEqual([
      'Set the clock right. Then the change goes by itself.',
      true,
    ]);
    setRight();
    await desktop.sync.sync();
    expect([unsentProblem(desktop.sync), known()!.on]).toEqual([null, false]);
  });
});

describe('the most rules a person may have', () => {
  /** So many rules of hers, about people nobody knows, here or on the server. */
  const rule = (n: number) => more(`u_${n}`);
  const here = (n: number) => {
    const add = desktop.memory.db.prepare(
      'INSERT INTO agent_records(uid, what, data, at) VALUES (?, ?, ?, ?)',
    );
    for (let i = 0; i < n; i++)
      add.run(agentUid(ann.id, rule(i)), 'allow', JSON.stringify({ ...rule(i), at: T + i }), T + i);
  };
  it('one more is refused here in words; one that is there may change', async () => {
    here(LIMITS.agentRecords);
    const said = 'Your MyPi has 1,000 rules, which is the most.';
    expect(() => writeAgent(desktop.sync, use('never'))).toThrow(said);
    await expect(desktop.route('/team/agent/page', { text: 'I own web' })).rejects.toThrow(said);
    writeAgent(desktop.sync, rule(7), true);
    expect(allowed(desktop.sync)).toHaveLength(LIMITS.agentRecords - 1);
    // Taken back, it counts still: that it was is kept.
    expect(() => writeAgent(desktop.sync, use('never'))).toThrow(said);
  });

  it('refused by the server, which knew of more: it is said until the server has it', async () => {
    writeAgent(desktop.sync, rule(0));
    await pushAll(desktop.sync);
    const [first] = [...server.fake.records.values()].filter((r) => r.kind === 'agent');
    for (let i = 1; i < LIMITS.agentRecords; i++) {
      const uid = agentUid(ann.id, rule(i));
      server.fake.records.set(`${first!.project}/agent/${uid}`, { ...first!, uid, seq: 0 });
    }
    const { unsent } = await desktop.route<Unsent>('/team/agent/page', { text: 'I own web' });
    expect(unsent).toEqual({
      text: 'Your server did not take a change of your rules. It said: Your MyPi has 1000 rules, which is the most. Change one of them.',
      fix: 'Change that rule again, or another one.',
    });
    expect(rulesProblem(desktop.sync)).toEqual(unsent);
    for (const [key, r] of server.fake.records)
      if (r.kind === 'agent' && r.uid === agentUid(ann.id, rule(5)))
        server.fake.records.delete(key);
    await desktop.sync.sync();
    expect(unsentProblem(desktop.sync)).toBeNull();
    expect(stored('page')).toHaveLength(1);
  });
});

describe('a value this MyPi does not know', () => {
  const record = (data: Record<string, unknown>, uid: string) =>
    applyAgent(laptop.sync, { uid, data, deleted: false });
  it('is a no: a newer MyPi may write rules this one cannot read', () => {
    writeAgent(laptop.sync, use('team'));
    writeAgent(laptop.sync, {
      what: 'team',
      team,
      on: true,
      answers: true,
      code: true,
      work: true,
    });
    writeAgent(laptop.sync, more());
    const uid = (what: string) =>
      (
        laptop.memory.db.prepare('SELECT uid FROM agent_records WHERE what = ?').get(what) as {
          uid: string;
        }
      ).uid;
    const later = stamp(laptop.sync) + 10;
    expect(
      record({ what: 'project', project: WEB, use: 'friends', at: later }, uid('project')),
    ).toBe(true);
    expect(useOf(laptop.sync, WEB)).toBe('never');
    record({ what: 'team', team, on: 'weekdays', answers: 1, at: later }, uid('team'));
    expect(rulesFor(laptop.sync, team)).toMatchObject({
      on: false,
      answers: false,
      code: false,
      work: false,
    });
    record(
      { what: 'allow', team, person: 'u_ben', project: WEB, notes: 'some', at: later },
      uid('allow'),
    );
    expect(allowed(laptop.sync)).toMatchObject([{ notes: false, about: false }]);
    laptop.memory.db.prepare("UPDATE agent_records SET data = 'broken'").run();
    expect(useOf(laptop.sync, WEB)).toBe('never');
    expect(rulesFor(laptop.sync, team).on).toBe(false);
    expect(allowed(laptop.sync)).toEqual([]);
  });

  it('a record that is not yours, or has no time, is not taken', () => {
    const data = { what: 'page', text: 'I am Ben.', at: T };
    expect(record(data, 'u_ben:page')).toBe(false);
    expect(record(data, `${ann.id}:pages`)).toBe(false);
    expect(record({ what: 'page', text: 'x' }, `${ann.id}:page`)).toBe(false);
    expect(record({ what: 'page', text: 'x', at: 'now' }, `${ann.id}:page`)).toBe(false);
    expect(pageOf(laptop.sync)).toBeNull();
  });
});
