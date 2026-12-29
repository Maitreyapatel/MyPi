// 0.36: random lives of a team's board. Ben, on two computers, and Chen in acme/api, Ann in acme/web. They write goals, take
// them, hand them over, lose the connection in the middle of a call and come back; their computers say what a check did.
// In the end every computer shows what the server has, and nobody shows a goal of a project they cannot read.
// `GOAL_WALKS=200` plays more of them, `GOAL_WALK_FROM` from another seed on.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TeamError, type TeamApi } from '@mypi/team';
import { columnOf, type Goal, type GoalCard, type GoalsAnswer } from '@mypi/shared';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { twoProjects, until, type Computer, type TwoProjects } from '../helpers/two-projects.js';
import { tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Backend;
let acme: TwoProjects;
beforeEach(async () => {
  dir = await tempDir('mypi-goals-walk-');
  server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
  acme = await twoProjects(dir.path, server);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await acme.close();
  await server.close();
  await dir.cleanup();
});
/** The same numbers for a seed each time. */
function dice(seed: number) {
  let state = seed * 2_654_435_761;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    next,
    pick: <T>(list: readonly T[]): T | undefined => list[Math.floor(next() * list.length)],
  };
}
type Cut = 'before' | 'after' | null;
/** A computer whose next calls may not arrive, or whose answers may not come back. */
function line(who: Computer) {
  const link = who.sync.api as TeamApi;
  const real = link.request.bind(link);
  const at: { cut: Cut } = { cut: null };
  vi.spyOn(link, 'request').mockImplementation(async (method, path, body, timeout) => {
    if (at.cut === 'before') throw new TeamError(0, 'gone');
    const answer = await real(method, path, body, timeout);
    if (at.cut === 'after') throw new TeamError(0, 'gone');
    return answer as never;
  });
  return at;
}
const FROM = Number(process.env.GOAL_WALK_FROM ?? 1);
const WALKS = Number(process.env.GOAL_WALKS ?? 4);

it.each(Array.from({ length: WALKS }, (_, i) => FROM + i))(
  'life %i',
  async (seed) => {
    const { next, pick } = dice(seed);
    const { ann, ben, chen } = acme;
    const ben2 = await acme.computer('ben-2', acme.accounts.ben.token);
    const computers = [ann, ben, ben2, chen];
    const lines = new Map(computers.map((who) => [who, line(who)]));
    const did: string[] = [];
    const cards = async (who: Computer) =>
      (await who.route<{ cards: GoalCard[] }>('/goals/board', { all: true })).cards;
    for (let step = 0; step < 45; step++) {
      const who = pick(computers)!;
      const at = lines.get(who)!;
      at.cut = next() < 0.12 ? 'before' : next() < 0.12 ? 'after' : null;
      const goals = who.sync.goals!;
      const card = pick(await cards(who));
      const say = (what: string) => did.push(`${computers.indexOf(who)} ${at.cut ?? ''} ${what}`);
      const quiet = (call: Promise<unknown>) =>
        call.then(
          () => true,
          () => false,
        );
      const roll = next();
      if (roll < 0.22 || !card) {
        const [place] = goals.places();
        const text = `Goal ${step}`;
        const more =
          next() < 0.3 ? { take: true } : next() < 0.3 ? { offer: pick(place?.people ?? []) } : {};
        say(`adds ${text} ${JSON.stringify(more)}`);
        const check = next() < 0.3 ? { kind: 'look' } : { kind: 'command', command: 'pnpm test' };
        await quiet(who.route('/goals/add', { project: place?.id, text, check, ...more }));
      } else if (roll < 0.68) {
        const act = pick(card.can.filter((one) => one !== 'edit'));
        if (!act) continue;
        const to = pick(goals.placeOf(card).people.filter((id) => id !== card.owner));
        say(`${act} #${card.n}`);
        if (act === 'delete') await quiet(who.route('/goals/delete', { id: card.id }));
        else
          await quiet(
            who.route('/goals/act', { id: card.id, act, ...(act === 'offer' ? { to } : {}) }),
          );
      } else if (roll < 0.88) {
        const mine = pick(goals.mine());
        if (!mine || mine.check.kind === 'look') continue;
        const passed = next() < 0.5;
        say(`#${mine.n} ${passed ? 'passed' : 'failed'}`);
        goals.say(
          mine.id,
          passed ? { passed: { how: 'session', at: Date.now() } } : { failed: { at: Date.now() } },
        );
        await goals.flush();
      } else {
        say('syncs');
        await quiet(who.sync.sync());
      }
    }
    for (const at of lines.values()) at.cut = null;
    /** What the server has for one person, asked straight. */
    const there = async (token: string) => {
      const { body } = await api<GoalsAnswer>(
        server.base,
        token,
        'GET',
        'goals?since=0',
        undefined,
        3,
      );
      return body.goals;
    };
    const plain = (goal: Goal) => [
      goal.id,
      columnOf(goal),
      goal.owner,
      goal.offered,
      goal.text,
      goal.seq,
    ];
    const sorted = (goals: Goal[]) =>
      goals.map(plain).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
    const tokens = [acme.accounts.ann, acme.accounts.ben, acme.accounts.ben, acme.accounts.chen];
    // What waited to be said goes first, on every computer. Then each hears of the others'.
    for (const who of computers) await who.sync.sync();
    await until(async () => {
      for (const who of computers) await who.sync.goals!.pull();
      const all = await Promise.all(tokens.map(({ token }) => there(token)));
      return computers.every(
        (who, i) =>
          JSON.stringify(sorted(who.sync.goals!.all())) === JSON.stringify(sorted(all[i]!)),
      );
    }).catch((error: unknown) => {
      throw new Error(`seed ${seed}: ${did.join('\n')}\n${String(error)}`);
    });
    // Ann reads acme/web alone, and the others acme/api alone.
    const [annsGoals, bensGoals] = await Promise.all([
      there(tokens[0]!.token),
      there(tokens[1]!.token),
    ]);
    expect(annsGoals.every((goal) => goal.project === acme.web)).toBe(true);
    expect(bensGoals.every((goal) => goal.project === acme.api)).toBe(true);
    for (const goal of [...annsGoals, ...bensGoals]) {
      // A check says something only of a goal that somebody has.
      if (goal.passed && goal.owner === null) expect(goal.done, did.join('\n')).not.toBeNull();
      if (goal.check.kind === 'look' && goal.passed) expect(goal.passed.how).toBe('look');
    }
    // Nothing is left that a computer still wants to say of a goal it may speak of.
    for (const who of computers) {
      const left = who.memory.db.prepare('SELECT goal FROM goal_work WHERE want IS NOT NULL').all();
      expect(left, did.join('\n')).toEqual([]);
    }
  },
  30_000,
);
