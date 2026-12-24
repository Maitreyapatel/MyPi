// How a teammate's request would be done (0.35, STEP3 A9): a plan its person reads, changes and starts,
// or not. A session that only reads writes it; then the check is tried once, in a sandbox with no network,
// on the code the work would start from. Nothing else of the request, or of what a model made of it, runs
// before the person pressed Start.
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { planRequest } from '@mypi/assistant';
import { fromKept, projectIdentity, type Row } from '@mypi/memory';
import {
  bwrapAvailable,
  detectGoals,
  filesOfCheck,
  git,
  goalLine,
  keepCopy,
  PLAN_LIMITS,
  readingPath,
  remoteBase,
  requestFolder,
  testProblem,
  trackedFiles,
  tryCheck,
  workSpec,
  type RequestTest,
  type SandboxConfig,
} from '@mypi/research';
import {
  agentLine,
  cleanLines,
  cutTitle,
  findSecret,
  forTeam,
  redact,
  truncate,
  UserError,
  workTitle,
  type MemoryItem,
  type PlanFields,
  type PlanTrial,
  type ThreadDetail,
} from '@mypi/shared';
import {
  draftSources,
  lastAsked,
  rulesFor,
  teamProject,
  usedSource,
  type KeptPlan,
  type TeamSync,
} from '@mypi/team';
import { Type } from 'typebox';
import { chatModel, type ModelSettings } from '../models.js';
import { draftRepo, type NoDraft } from './answer-draft.js';
import { askedIn } from './answer.js';
import { readSession, type ReadSessionDeps } from './read-session.js';

export interface PlanDeps extends ReadSessionDeps {
  /** What no command may ever see: MyPi's own folders and Pi's. */
  protect: string[];
  /** Commands can be isolated here. Tests say so themselves. */
  sandboxed?: boolean;
}
export const isSandboxed = (deps: Pick<PlanDeps, 'sandboxed'>) =>
  deps.sandboxed ?? bwrapAvailable();

/**
 * A name for the run of a request: it names nobody and nothing, since the project's people read it. It is
 * made here for each plan and kept with it. From the thread's id, which the asker chooses, they would know
 * the folder of its test before, and could commit something for it.
 */
export const newRequestName = () => `request-${randomBytes(5).toString('hex')}`;

/** Why there is no plan, for its person. */
const NO_PLAN: Record<NoDraft | 'no-folder' | 'no-code' | 'no-goal' | 'never', string> = {
  off: 'Your MyPi does not take on work in this team.',
  'no-folder':
    'No folder of the project it is about is on this computer. Choose a project below, or answer yourself.',
  never:
    'You set the project to “Never”, so your MyPi wrote no plan. Change that on your page, or answer yourself.',
  'no-code': 'Your MyPi may not look in your code in this team, so it wrote no plan.',
  'no-model': 'No model can run here, so there is no plan. Write one yourself, or answer.',
  'day-limit': 'Your MyPi wrote its drafts for today, so there is no plan. You can write one.',
  time: 'Your MyPi ran out of time before it had a plan.',
  failed:
    'The model gave no plan that MyPi can use. Try again, choose another model in Settings, or write one yourself.',
  stopped: 'The plan was not finished.',
  nothing: 'Your MyPi found no plan for this.',
  'no-goal': 'Your MyPi found no work for this project in it.',
};

/** The folder of a team's project on this computer, by its key. Null: none, or the project is set to never. */
export function folderOf(sync: TeamSync, team: string, key: string): string | null {
  const project = teamProject(sync, team, key);
  if (!project || rulesFor(sync, team).projects.find((p) => p.key === key)?.use === 'never')
    return null;
  const row = sync.db.prepare('SELECT root FROM projects WHERE id = ?').get(project.project) as
    | Row
    | undefined;
  const root = typeof row?.root === 'string' ? row.root : null;
  // The folder may hold another repository by now, also one of another team.
  return root && existsSync(root) && projectIdentity(root).key === key ? root : null;
}
/** The projects of a team a plan can be made in here: each with its folder on this computer. */
export const projectsHere = (sync: TeamSync, team: string) =>
  rulesFor(sync, team).projects.flatMap(({ key }) => {
    const found = folderOf(sync, team, key) ? teamProject(sync, team, key) : null;
    return found ? [{ key, name: found.name }] : [];
  });

/** The plan as a run's spec, or why it cannot be one. */
export function specOf(plan: KeptPlan) {
  const secret = findSecret(plan.title ?? '');
  const problem = secret
    ? `The title seems to contain ${secret}.`
    : plan.test && testProblem(plan.test);
  if (problem) throw new UserError(problem, undefined, 'BAD_REQUEST');
  return workSpec({
    name: plan.name,
    goal: plan.goal,
    check: plan.check,
    files: plan.files,
    tests: plan.tests,
    keep: plan.keeps,
    network: plan.network,
  });
}
/** Why the plan cannot be started as it is written, or null. */
export function planProblem(plan: KeptPlan): string | null {
  try {
    specOf(plan);
    return null;
  } catch (error) {
    if (error instanceof UserError) return [error.message, error.fix].filter(Boolean).join(' ');
    throw error;
  }
}

/** Text of several lines as it will be shown and used: nothing in it is hidden. */
const lines = (value: unknown, max: number) =>
  truncate(typeof value === 'string' ? cleanLines(value).trim() : '', max);
/** A command with nothing hidden in it. Its lines stay: one of several is refused where it is judged. */
const command = (value: unknown) => lines(value, PLAN_LIMITS.command + 1);
/** What the person, or a model, gave for a plan, as it is kept, shown and started: the same each time. */
export function planFields(given: Record<string, unknown>, name: string): PlanFields {
  const folder = requestFolder(name);
  const test = given.test as { name?: unknown; path?: unknown; text?: unknown } | null | undefined;
  const text = typeof test?.text === 'string' ? cleanLines(test.text) : '';
  const file = agentLine(test?.name ?? test?.path).replace(`${folder}/`, '');
  const files = Array.isArray(given.files) ? given.files : [];
  const line = (value: unknown) => goalLine(typeof value === 'string' ? value : '');
  const goal = truncate(line(given.goal), PLAN_LIMITS.goal);
  const title = cutTitle(line(given.title));
  return {
    goal,
    // The goal's own first sentence is none of its own: it follows the goal when that is changed.
    title: title === workTitle(goal) ? '' : title,
    check: command(given.check),
    test: text.trim() ? { name: file, text: text.endsWith('\n') ? text : `${text}\n` } : null,
    files: [
      ...new Set(
        files
          .slice(0, 20)
          .map((path) => (typeof path === 'string' ? cleanLines(path).trim() : ''))
          .filter(Boolean),
      ),
    ],
    tests: command(given.tests) || null,
    condition: lines(given.condition, PLAN_LIMITS.condition),
    network: given.network === true,
    pr: given.pr === true,
  };
}

/**
 * The project's own words, as far as a text has them: in its files, or in their names. They tell nothing
 * that its people do not know.
 */
async function inProject(
  text: string,
  at: { root: string; commit: string | undefined; tracked: readonly string[] },
): Promise<string[]> {
  const words = [...new Set(text.match(/[\p{L}\p{N}_]{2,}/gu) ?? [])].slice(0, 200);
  const names = at.tracked.join('\n').toLowerCase();
  const found = await Promise.all(
    words.map((word) =>
      names.includes(word.toLowerCase())
        ? [word]
        : git(at.root, 'grep', '-q', '-i', '-w', '-F', '-e', word, at.commit ?? 'HEAD', '--').then(
            () => [word],
            () => [],
          ),
    ),
  );
  return found.flat();
}
/**
 * The parts of a plan whose words come from a private note or summary that was read for it: a telling word
 * that is in the note, and neither in the thread nor in the project. Each would end in a commit, a report
 * and a pull request, so the person sees it, and says yes, before anything starts.
 */
export async function marksOf(
  sync: TeamSync,
  thread: ThreadDetail,
  plan: Pick<KeptPlan, 'goal' | 'check' | 'test' | 'files' | 'tests' | 'used' | 'base'> & {
    title?: string;
  },
  project: { root: string; tracked: readonly string[] },
): Promise<KeptPlan['marks']> {
  const told = plan.used
    .filter((source) => source.private)
    .flatMap((source) => {
      const text = usedSource(sync, source)?.text;
      // As `fromKept` takes a note its person keeps: a summary, and a note about them, are kept too.
      return text ? [{ ...source, text, share: 'private', privateTo: 'me' }] : [];
    });
  if (!told.length) return [];
  const known = [
    ...thread.messages.map((m) => m.text),
    ...plan.used
      .filter((source) => !source.private)
      .map((source) => usedSource(sync, source)?.text ?? ''),
  ];
  const parts: [KeptPlan['marks'][number]['part'], string][] = [
    ['goal', plan.goal],
    ['title', plan.title ?? ''],
    ['check', plan.check],
    ['test', plan.test?.text ?? ''],
    ['files', plan.files.join(' ')],
    ['tests', plan.tests ?? ''],
  ];
  const marks: KeptPlan['marks'] = [];
  for (const [part, text] of parts) {
    if (!text) continue;
    const said = [...known, ...(await inProject(text, { ...project, commit: plan.base?.commit }))]
      .join(' ')
      .replace(/\s+/g, ' ');
    const note = fromKept(text, told as unknown as MemoryItem[], {
      transcript: `user: ${said}`,
      before: '',
    }) as unknown as (typeof told)[number] | null;
    if (note) marks.push({ part, kind: note.kind, id: note.id });
  }
  return marks;
}

/**
 * Whether a plan names who asked for it, in a part that goes into the project: a word of their name, as it
 * is written, that the project does not have.
 */
async function namesAsker(
  thread: ThreadDetail,
  plan: Pick<KeptPlan, 'goal' | 'title' | 'check' | 'test' | 'files' | 'tests' | 'base'>,
  project: { root: string; tracked: readonly string[] },
): Promise<boolean> {
  const words = (text: string) => text.match(/[\p{L}\p{N}_]{3,}/gu) ?? [];
  const { goal, title, check, test, tests, files } = plan;
  const parts = [goal, title ?? '', check, test?.text ?? '', tests ?? '', ...files];
  const said = new Set(parts.flatMap(words));
  const named = words(thread.askerName).filter((word) => said.has(word));
  if (!named.length) return false;
  const known = await inProject(named.join(' '), { ...project, commit: plan.base?.commit });
  return named.some((word) => !known.includes(word));
}

/** Where a request's commands run: isolated when this computer can, else as the person. */
const sandboxOf =
  (deps: PlanDeps, root: string, network: boolean, common: string) =>
  (copy: string): SandboxConfig => ({
    isolation: isSandboxed(deps) ? 'bwrap' : 'worktree',
    worktree: copy,
    readOnly: [],
    data: [],
    path: [],
    network,
    cache: `${copy}-agent`,
    protect: deps.protect,
    gitCommonDir: common,
    // What the project's people committed: no link of it leads out, and no folder of the home is whole.
    foreign: true,
  });
/** One trial of a plan's check, at a commit. `yes`: the person pressed Start on this very plan. */
export async function trial(
  deps: PlanDeps,
  plan: KeptPlan,
  at: { root: string; commit: string; yes: boolean },
  signal?: AbortSignal,
): Promise<PlanTrial> {
  const { spec } = specOf(plan);
  const test: RequestTest | null = plan.test;
  // Before their yes nothing runs as them, and nothing reaches the network.
  if (!at.yes && !isSandboxed(deps))
    return { state: 'later', text: 'It is tried when you press Start.', tail: '' };
  const network = at.yes && plan.network;
  const path = readingPath(deps.worktrees);
  const release = keepCopy(path);
  try {
    const common = resolve(at.root, await git(at.root, 'rev-parse', '--git-common-dir'));
    const said = await tryCheck({
      repo: at.root,
      commit: at.commit,
      spec: { ...spec, scope: { ...spec.scope, network } },
      test,
      path,
      sandbox: sandboxOf(deps, at.root, network, common),
      tests: at.yes,
      ...(signal ? { signal } : {}),
    });
    if (said.state === 'cannot' && said.network && plan.network && !at.yes)
      return {
        state: 'later',
        text: 'It needs the network, so it is tried when you press Start.',
        tail: said.tail,
      };
    const fix =
      said.state === 'cannot' && said.network && !plan.network
        ? ' Allow the network below, or choose another check.'
        : '';
    // Both hold what a command printed: a character that hides or moves text is not shown.
    return {
      state: said.state,
      text: agentLine(`${said.text}${fix}`),
      tail: cleanLines(redact(said.tail)),
    };
  } finally {
    release();
    await rm(`${path}-agent`, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

/** The plan with what follows from its parts: the files its check runs, and what is private in it. */
export async function settlePlan(
  sync: TeamSync,
  thread: ThreadDetail,
  plan: KeptPlan,
  root: string,
): Promise<KeptPlan> {
  const tracked = await trackedFiles(root, plan.base?.commit).catch(() => []);
  const next = { ...plan, keeps: filesOfCheck(plan.check, plan.files, tracked) };
  return {
    ...next,
    marks: await marksOf(sync, thread, next, { root, tracked }),
    names: await namesAsker(thread, next, { root, tracked }),
  };
}

const SUBMIT = {
  name: 'submit_plan',
  description:
    'Hand in the plan, once, when it is ready. With an empty goal when there is no work here to do.',
  parameters: Type.Object({
    goal: Type.String({
      description: 'What works differently when it is done. In your own words.',
    }),
    check: Type.Object({
      command: Type.Optional(
        Type.String({ description: 'One line that fails today and passes when the work is done.' }),
      ),
      test: Type.Optional(
        Type.Object({
          path: Type.String({ description: 'A plain file name. It stands in `folder`.' }),
          text: Type.String({ description: 'The whole test.' }),
          command: Type.String({ description: 'The one line that runs it.' }),
        }),
      ),
    }),
    files: Type.Array(Type.String(), { description: 'Patterns of the files the work may change.' }),
    why: Type.String({ description: 'For the person: why this way.' }),
    unsure: Type.String({ description: 'For the person: what to decide first. Often empty.' }),
  }),
};
export type Planned = { plan: KeptPlan } | { none: string };
/**
 * Write the plan for a request. `project`: the one its person chose; else the one the thread names, or the
 * one whose notes fit best. `take`: count one more draft, asked only when a model would be. Nothing of it
 * is sent, stored or logged here.
 */
export async function composePlan(
  deps: PlanDeps,
  input: { thread: ThreadDetail; project?: string | undefined; take: () => boolean },
  signal?: AbortSignal,
): Promise<Planned> {
  const { sync } = deps;
  // Up to the last thing they asked: what you wrote after it is no request.
  const { messages } = input.thread;
  const last = messages.findIndex((m) => m.id === lastAsked(input.thread)?.id);
  const thread = { ...input.thread, messages: messages.slice(0, last + 1) };
  const none = (why: keyof typeof NO_PLAN): Planned => ({ none: NO_PLAN[why] });
  const rules = rulesFor(sync, thread.team);
  const question = askedIn(sync, thread);
  const sources = draftSources(sync, { team: thread.team });
  if (!question || !sources.page || !rules.work) return none('off');
  if (!rules.code) return none('no-code');
  const chosen = input.project && folderOf(sync, thread.team, input.project);
  const repo = chosen
    ? { key: input.project!, root: chosen }
    : await draftRepo(sync, thread, question.question, sources);
  if (!repo) {
    // The one it names, or, with none to choose here, one that is set to never.
    const never = rules.projects.filter((p) => p.use === 'never').map((p) => p.key);
    const said = thread.project
      ? never.includes(thread.project)
      : never.length > 0 && !projectsHere(sync, thread.team).length;
    return none(said ? 'never' : 'no-folder');
  }
  const model = chatModel(deps.agentDir, sync.options.memory.settings() as ModelSettings);
  if (!model) return none('no-model');
  if (!input.take()) return none('day-limit');
  const name = newRequestName();
  const base = await remoteBase(repo.root);
  const tests = (await detectGoals(repo.root).catch(() => null))?.test ?? null;
  const { page: _page, ...asked } = question;
  const session = await readSession(
    deps,
    {
      sources,
      repo: repo.root,
      commit: base?.commit,
      model,
      request: planRequest(asked, {
        project: teamProject(sync, thread.team, repo.key)?.name ?? repo.key,
        tests,
        folder: requestFolder(name),
      }),
      submit: SUBMIT,
    },
    signal,
  );
  const given = session.handedIn;
  if (!given) return none(session.why ?? 'nothing');
  const check = (given.check ?? {}) as { command?: unknown; test?: Record<string, unknown> };
  const fields = planFields(
    {
      goal: redact(typeof given.goal === 'string' ? given.goal : ''),
      check: check.test?.command ?? check.command,
      test: check.test ?? null,
      files: given.files,
      tests,
    },
    name,
  );
  if (!fields.goal) return none('no-goal');
  const plan = await settlePlan(
    sync,
    thread,
    {
      ...fields,
      why: truncate(redact(lines(given.why, 2000)), 2000),
      unsure: truncate(redact(lines(given.unsure, 1000)), 1000),
      project: repo.key,
      name,
      base: base && { branch: base.branch, commit: base.commit, at: base.at },
      trial: null,
      marks: [],
      keeps: [],
      used: session.sources.map(({ n: _n, ...source }) => ({ ...source, cited: false })),
      read: [...session.files.keys()].map(forTeam),
    },
    repo.root,
  );
  return { plan: { ...plan, trial: await tried(deps, plan, repo.root, signal) } };
}
/** The first trial of a plan, when it is written well enough for one. */
export async function tried(
  deps: PlanDeps,
  plan: KeptPlan,
  root: string,
  signal?: AbortSignal,
): Promise<PlanTrial | null> {
  if (planProblem(plan)) return null;
  if (!plan.base)
    return {
      state: 'cannot',
      text: 'The project has no main branch here to start from.',
      tail: '',
    };
  return trial(deps, plan, { root, commit: plan.base.commit, yes: false }, signal).catch(
    (error: unknown) => {
      if (signal?.aborted) throw error;
      return {
        state: 'cannot' as const,
        text: 'MyPi could not make a copy of the project to try it in.',
        tail: redact(error instanceof Error ? error.message : ''),
      };
    },
  );
}
