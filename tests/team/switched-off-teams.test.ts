import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { api } from '../helpers/backend.js';
import { git, gitRepo } from '../helpers/tmp.js';
import {
  annsComputers,
  asleep,
  note,
  notesIn,
  offline,
  session,
  settle,
  where,
  work,
  type Computer,
} from '../helpers/two-computers.js';

// A project that Ann switched off, and a team that gets the repository (0.35.8). `mypi cloud on` sends nothing of hers to
// that team, and "off" takes nothing of the team's project, nor of what she keeps of it.
let ann: Awaited<ReturnType<typeof annsComputers>>;
beforeEach(async () => {
  ann = await annsComputers();
});
afterEach(() => ann.close());

const SITE = 'github.com/acme/site';
const BEFORE = 'Written before';
const OFF = 'The client pays late';
/** Ben's team has this repository, and Ann is in the team. */
async function bensTeam() {
  const ben = await ann.server.person('Ben', 'ben@example.com');
  const call = async (method: string, path: string, body?: object) =>
    (await api<{ id: string }>(ann.server.base, ben.token, method, path, body, 3)).body;
  const team = await call('POST', 'teams', { name: 'Acme' });
  const project = await call('POST', 'projects', { name: 'site', remote: SITE, team: team.id });
  await ann.server.joinTeam!(team.id, ann.ann.id);
  const has = () =>
    ann.server
      .records()
      .filter((r) => r.project === project.id && !r.deleted)
      .map((r) => String(r.data.text ?? r.kind));
  return { team, project: project.id, has, call };
}
/** Ann's site syncs, and she switches it off, and writes there. */
async function siteOff(desk: Computer) {
  const at = await ann.repository(SITE, 'desk', 'site');
  note(desk, at, BEFORE);
  await work(desk, at);
  await settle(desk);
  await desk.route('/cloud/off', { cwd: at });
  note(desk, at, OFF);
  await settle(desk);
  expect(ann.words()).toEqual([]);
  return at;
}

describe('`mypi cloud on`, and a team got the repository since this computer looked last', () => {
  it.each(['here', 'for all'])('said %s, nothing of hers goes to the team', async (how) => {
    const desk = await ann.computer('desk');
    const at = await siteOff(desk);
    // The computer sleeps meanwhile. It wakes, and its first look at the server takes a while.
    desk.sync.stop();
    const { has } = await bensTeam();
    const { refresh } = desk.sync;
    let looks: () => void = () => {};
    const held = new Promise<void>((done) => (looks = done));
    desk.sync.refresh = async () => {
      await held;
      return refresh.call(desk.sync);
    };
    void desk.sync.start();
    await expect.poll(() => !!desk.sync.api).toBe(true);
    const on = desk
      .route('/cloud/on', how === 'here' ? { cwd: at } : { all: true })
      .catch(() => {});
    await Promise.race([on, new Promise((done) => setTimeout(done, 100))]);
    looks();
    desk.sync.refresh = refresh;
    await on;
    await settle(desk);
    expect(has()).toEqual([]);
    expect(notesIn(desk, at)).toEqual([OFF, BEFORE].sort());
  });

  it('nor when the folder that is off became that repository', async () => {
    const desk = await ann.computer('desk');
    const at = ann.folder('desk', 'site');
    note(desk, at, BEFORE);
    await work(desk, at);
    await settle(desk);
    await desk.route('/cloud/off', { cwd: at });
    note(desk, at, OFF);
    await settle(desk);
    const { has } = await bensTeam();
    await gitRepo(at, { 'a.txt': 'a' });
    git(at, 'remote', 'add', 'origin', `git@${SITE.replace('/', ':')}.git`);
    for (let i = 0; i < 2; i++) {
      await work(desk, at);
      await settle(desk);
    }
    expect(has()).toEqual([]);
    expect(notesIn(desk, at)).toEqual([OFF, BEFORE].sort());
  });
});

describe('what she keeps of the team’s project, which she had switched off for herself once', () => {
  it.each(['deletes it and shares it anew', 'takes her out and invites her again'])(
    'stays on both computers when the team %s',
    async (what) => {
      const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
      const at = await siteOff(desk);
      const copy = ann.clone(at, SITE, 'lap', 'site');
      const { team, project, call } = await bensTeam();
      await settle(desk, lap);
      await work(desk, at);
      await work(lap, copy);
      const kept = note(desk, at, 'Ben is slow');
      await desk.route('/memory/private', { id: kept.id });
      session(desk, at, 'Talked to the client');
      await settle(desk, lap);
      expect(notesIn(lap, copy)).toContain('Ben is slow');
      expect(ann.words('summary')).toEqual(['Talked to the client']);
      if (what.startsWith('deletes')) {
        await call('DELETE', `projects/${project}`);
        await call('POST', 'projects', { name: 'site', remote: SITE, team: team.id });
      } else {
        // A real server knows her as one of the team still, and does not put her into the project again.
        if (!ann.server.fake) return;
        const mine = `projects/${project}/members/me`;
        await api(ann.server.base, ann.ann.token, 'DELETE', mine, {}, 3);
        await settle(desk, lap);
        await ann.server.joinTeam!(team.id, ann.ann.id);
      }
      await settle(desk, lap);
      await settle(desk, lap);
      expect(notesIn(desk, at)).toContain('Ben is slow');
      expect(notesIn(lap, copy)).toContain('Ben is slow');
      expect(ann.words()).toContain('Ben is slow');
      expect(await where(desk, at)).toMatchObject({ off: false, personal: false });
    },
  );
});

it('a summary of the team’s project goes, though "off" from another computer arrives just as the team makes that project anew', async () => {
  const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
  const at = await ann.repository(SITE, 'desk', 'site');
  note(desk, at, BEFORE);
  await work(desk, at);
  await settle(desk);
  const copy = ann.clone(at, SITE, 'lap', 'site');
  await work(lap, copy);
  await settle(lap);
  // On the train she says "off". Meanwhile a team gets the repository, and the laptop knows it as the team's.
  const online = offline(desk);
  await desk.route('/cloud/off', { cwd: at });
  const { team, project, call } = await bensTeam();
  await settle(lap);
  expect(await where(lap, copy)).toMatchObject({ personal: false, off: false });
  asleep(lap);
  online();
  await settle(desk);
  await call('DELETE', `projects/${project}`);
  await call('POST', 'projects', { name: 'site', remote: SITE, team: team.id });
  session(lap, copy, 'Talked to the team');
  await settle(lap);
  expect(ann.words('summary')).toEqual(['Talked to the team']);
});

describe('`mypi cloud on`, where a team has the project by now', () => {
  it.each(['where she says it', 'at her other computer'])(
    'what she kept, and her summaries, from while it was off go to her computers alone (%s)',
    async (which) => {
      const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
      const at = await siteOff(desk);
      const copy = ann.clone(at, SITE, 'lap', 'site');
      await work(lap, copy);
      await settle(lap);
      const [who, folder] = which === 'where she says it' ? [desk, at] : [lap, copy];
      const kept = note(who, folder, 'Kept while it was off');
      await who.route('/memory/private', { id: kept.id });
      session(who, folder, 'A session while it was off');
      const { has } = await bensTeam();
      await settle(desk, lap, desk);
      expect(ann.words()).toEqual([]);
      const answer = await desk.route('/cloud/on', { cwd: at });
      expect(answer).toMatchObject({ added: [], teams: ['site'] });
      await settle(desk, lap, desk);
      expect(has()).toEqual([]);
      expect(ann.words()).toEqual(['Kept while it was off']);
      expect(ann.words('summary')).toEqual(['A session while it was off']);
      // Said once more, there is nothing left to say.
      expect(await desk.route('/cloud/on', { cwd: at })).toMatchObject({ added: [] });
      expect(has()).toEqual([]);
    },
  );
});
