// The routes of a team's board on this computer (0.36, STEP4): for the page, the terminal, and an agent, which may read
// the board and propose a goal, and nothing else. What moves a card is said in goals.ts and at the server.
import {
  checkProblem,
  cleanLines,
  GOAL_ACTS,
  GOAL_LIMITS,
  UserError,
  type ActBody,
  type BoardView,
  type Goal,
  type GoalAct,
  type GoalBody,
  type GoalCheck,
  type GoalFrom,
  type GoalPage,
  type HeadsUp,
} from '@mypi/shared';
import type { TeamHost } from './routes.js';
import { Goals, type GoalPlace, type Proposal } from './goals.js';
import { saysPrivate } from './guard.js';
import type { TeamSync } from './sync.js';

type Body = Record<string, unknown>;
const bad = (message: string, fix?: string) => new UserError(message, fix, 'BAD_REQUEST');
/** What only a person does: an agent may have read a teammate's words that tell it to. */
const personOnly = (b: Body, what: string) => {
  if (b.agent !== undefined && b.agent !== null)
    throw bad(`Only you ${what}.`, 'Use the board in `mypi ui`, or `mypi board` in a terminal.');
};
const named = (b: Body, key: string): string => {
  const value = b[key];
  if (typeof value !== 'string' || !value.trim()) throw bad(`Missing "${key}".`);
  return value.trim();
};
const optional = (b: Body, key: string): string | undefined =>
  b[key] === undefined || b[key] === null || b[key] === '' ? undefined : named(b, key);
const line = (text: string) => cleanLines(text).replace(/\s+/g, ' ').trim();

/** A goal an agent proposed, as Today and the board show it. */
export interface ProposalView extends Omit<Proposal, 'project'> {
  /** The project it is for, when a team has it. */
  place: { id: string; name: string } | null;
  /** It says again what one of your private notes says: you are asked before it goes. */
  private: boolean;
}
/** What this computer adds to the page of a goal. */
export interface LocalGoalPage extends GoalPage {
  /** The run of this computer that works on it. */
  task: string | null;
  /** Whether its project is on this computer, so that a run can start here. */
  here: boolean;
  /** A teammate wrote its command, and this computer cannot isolate it: `goals/start` then wants `unsandboxed`. */
  bare: boolean;
  /** Results of runs go to the team. Off (`team-share-runs`), its card hears nothing of a run. */
  tells: boolean;
}
/** What the heads-up adds to the board (files.ts). */
export interface FilesPart {
  headsUp(): HeadsUp[];
  view(): BoardView['files'];
}

export function goalRoutes(host: TeamHost, sync: TeamSync) {
  const { memory, routes } = host;
  const goals = new Goals(sync, host.emit);
  /** Set by the heads-up. Until then there is none. */
  const part: { files: FilesPart } = {
    files: { headsUp: () => [], view: () => ({ open: false, from: null }) },
  };

  /** The project a goal is for: the server's id of one, or a folder on this computer. */
  const placeFor = (b: Body): GoalPlace => {
    const id = optional(b, 'project');
    if (id) {
      const place = goals.places().find((one) => one.id === id);
      if (place) return place;
      throw bad('That project has no board that you can see.');
    }
    const project = memory.project(named(b, 'cwd'));
    const place = goals.placeOfProject(project.id);
    if (place) return place;
    throw bad(
      `${project.name} is not a project of a team, so it has no board.`,
      'Share it first: `mypi team share`.',
    );
  };
  /** A teammate in a project, by their id or name. */
  const teammate = (place: GoalPlace, wanted: string): string => {
    const word = wanted.toLowerCase();
    const people = place.people.map((id) => ({ id, name: goals.name(id) }));
    const exact = people.filter(({ id, name }) => id === wanted || name.toLowerCase() === word);
    const found = exact.length
      ? exact
      : people.filter(({ name }) => name.toLowerCase().split(/\s+/)[0] === word);
    if (found.length === 1) return found[0]!.id;
    const names = people.map(({ name }) => name).join(', ');
    throw bad(
      found.length
        ? `More than one person in ${place.name} is called ${wanted}.`
        : `Nobody in ${place.name} is called ${wanted}.`,
      `It can go to: ${names}.`,
    );
  };
  const checkOf = (value: unknown): GoalCheck => {
    const problem = checkProblem(value);
    if (problem) throw bad(problem);
    return value as GoalCheck;
  };
  /** The goal somebody means: its id, or its number, in the project of this folder first. */
  const goalFor = (b: Body): Goal => {
    goals.require();
    const word = named(b, 'id');
    const cwd = optional(b, 'cwd');
    const place = cwd ? goals.placeOfProject(memory.project(cwd).id) : null;
    const n = Number(word.replace(/^#/, ''));
    const near =
      place && Number.isInteger(n) ? goals.all(place.id).find((goal) => goal.n === n) : null;
    return near ?? goals.find(word);
  };
  const local = async (goal: Goal, read = goals.read(goal.id)): Promise<LocalGoalPage> => ({
    ...goals.page(await read),
    task: goals.taskOf(goal.id),
    here: goals.projectHere(goal) !== null,
    bare: goals.bare(goal),
    tells: sync.tellsRuns?.() !== false,
  });
  const saysPrivately = (project: string, { text, why, check }: Omit<GoalBody, 'id'>) =>
    saysPrivate(
      memory.db,
      project,
      [text, why, check.kind === 'command' ? check.command : ''].filter(Boolean).join('\n'),
    );
  const proposals = (): ProposalView[] =>
    goals.proposals().map(({ project, ...one }) => {
      const place = goals.placeOfProject(project);
      return {
        ...one,
        place: place && { id: place.id, name: place.name },
        private: saysPrivately(project, one.body),
      };
    });

  /** The board. Nothing when no team has one: the page then says how to begin. */
  routes.set('/goals/board', (b): BoardView & { offered: boolean; proposals: ProposalView[] } => {
    personOnly(b, 'open your board');
    const offered = goals.offered();
    return {
      ...goals.board(GOAL_LIMITS.doneMs, b.all === true),
      headsUp: offered ? part.files.headsUp() : [],
      files: part.files.view(),
      offered,
      proposals: proposals(),
    };
  });
  routes.set('/goals/get', (b) => {
    personOnly(b, 'open this page');
    return local(goalFor(b));
  });
  routes.set('/goals/add', async (b) => {
    personOnly(b, 'put a goal on the board');
    goals.require();
    const place = placeFor(b);
    const offer = optional(b, 'offer');
    const why = optional(b, 'why');
    const looker = optional(b, 'looker');
    const from: GoalFrom = b.from === 'mypi' ? 'mypi' : 'person';
    const made = await goals.add(place.id, {
      text: line(named(b, 'text')),
      ...(why ? { why: line(why) } : {}),
      check: looker
        ? { kind: 'look', who: teammate(place, looker) }
        : checkOf(b.check ?? { kind: 'look' }),
      from,
      ...(b.take === true ? { take: true } : {}),
      ...(offer ? { offer: teammate(place, offer) } : {}),
    });
    return local(made, Promise.resolve(made));
  });
  routes.set('/goals/act', async (b) => {
    personOnly(b, 'move a goal');
    const goal = goalFor(b);
    const act = named(b, 'act') as GoalAct;
    if (!GOAL_ACTS.includes(act)) throw bad('There is no such thing to do with a goal.');
    const body: ActBody = { act };
    if (act === 'offer') body.to = teammate(goals.placeOf(goal), named(b, 'to'));
    if (act === 'good' && goal.pull?.state === 'open')
      body.saw = optional(b, 'saw') ?? goal.pull.head;
    if (act === 'edit') {
      if (b.text !== undefined) body.text = line(named(b, 'text'));
      if (b.why !== undefined) body.why = optional(b, 'why') ? line(named(b, 'why')) : null;
      if (b.check !== undefined) body.check = checkOf(b.check);
    }
    return local(goal, goals.act(goal.id, body));
  });
  routes.set('/goals/follow', async (b) => {
    personOnly(b, 'follow a goal');
    await goals.follow(goalFor(b).id, b.on !== false);
    return { ok: true };
  });
  routes.set('/goals/delete', async (b) => {
    personOnly(b, 'delete a goal');
    await goals.remove(goalFor(b).id);
    return { ok: true };
  });

  // For an agent: what the board has for one project, and a goal it proposes. That one stays here until its person puts
  // it on the board, since the agent may have read notes that no team may see.
  routes.set('/goals/read', (b) => {
    goals.require();
    const place = placeFor(b);
    return {
      project: place.name,
      cards: goals
        .board(GOAL_LIMITS.doneMs)
        .cards.filter((card) => card.project === place.id && card.column !== 'done')
        .map(({ n, text, column, line: says, ownerName, owner }) => ({
          n,
          text,
          column,
          line: says,
          owner: ownerName,
          yours: owner !== null && owner === sync.me,
        })),
    };
  });
  routes.set('/goals/propose', (b) => {
    goals.require();
    const place = placeFor(b);
    const project = goals.projectHere({ project: place.id });
    if (!project) throw bad('That project is not on this computer.');
    const why = optional(b, 'why');
    const body: Omit<GoalBody, 'id'> = {
      text: line(named(b, 'text')),
      ...(why ? { why: line(why) } : {}),
      check: checkOf(b.check ?? { kind: 'look' }),
    };
    goals.propose(project, body, optional(b, 'agent') ?? null);
    return { project: place.name, waits: true };
  });
  /** A person decides on a goal that an agent proposed: with other words when they changed them, or not at all. */
  routes.set('/goals/proposal', async (b) => {
    personOnly(b, 'decide on this');
    const one = goals.proposals().find((proposal) => proposal.id === named(b, 'id'));
    if (!one) throw bad('That goal was decided on already.');
    if (b.put !== true) {
      goals.settled(one.id);
      return { ok: true };
    }
    goals.require();
    const place = goals.placeOfProject(one.project);
    if (!place) throw bad('Its project is no longer a team’s, so it has no board.');
    const text = optional(b, 'text');
    const body = {
      ...one.body,
      ...(text ? { text: line(text) } : {}),
      ...(b.check ? { check: checkOf(b.check) } : {}),
    };
    if (b.private !== true && saysPrivately(one.project, body))
      throw new UserError(
        'It says what one of your private notes says, and your team would read it.',
        'Change its words, or say that they may go.',
        'PRIVATE',
      );
    const made = await goals.add(place.id, body, one.id);
    goals.settled(one.id);
    return local(made, Promise.resolve(made));
  });
  return { goals, part };
}
