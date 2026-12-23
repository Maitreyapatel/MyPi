// A teammate's request in the terminal (0.35, STEP3 A9): the plan under `mypi team thread ID`, then
// `mypi team start ID`, which asks before it starts, and `mypi team decline ID ["why"]`. All three are the
// person's, at a terminal. There is no option to say yes without being asked: an agent could give it.
import {
  showHidden,
  truncate,
  UserError,
  withoutHidden,
  workTitle,
  type PlanMark,
  type RequestView,
  type StartAnswer,
  type ThreadPage,
} from '@mypi/shared';
import type { Cli } from './cli.js';

/** The beginning of a thread's id, which names it in every command. */
export const shortId = (id: string) => id.slice(0, 11);
const day = (at: number) => new Date(at).toISOString().slice(0, 10);
/** Text of a model or a teammate: its lines, with nothing that steers the screen. */
const lines = (text: string, indent: string) =>
  text.split('\n').map((line) => `${indent}${withoutHidden(line)}`);
/** The parts of a plan, as the terminal and the page name them. */
export const PART: Record<PlanMark['part'], string> = {
  goal: 'the goal',
  title: 'the title',
  check: 'the check',
  test: 'the test',
  files: 'the files',
  tests: 'the tests',
};
/** Starting takes a fetch and one run of the check and of the project's tests: minutes, not seconds. */
const START_MS = 20 * 60_000;

/** The plan of a request, for the person who was asked, or why there is none. */
export function planLines(
  view: RequestView,
  t: Pick<ThreadPage, 'id' | 'with' | 'state'>,
  command = 'mypi',
): string[] {
  const { plan, run, limits, sandbox } = view;
  const id = shortId(t.id);
  const out: string[] = [];
  if (run) out.push('', run.line, `  See it: \`${command} research status ${run.name}\`.`);
  if (run?.pull?.url) {
    out.push(`  The pull request: ${run.pull.url}`);
    if (run.pull.unheard) out.push(`  ${run.pull.unheard.text} ${run.pull.unheard.fix}`);
  } else if (run?.passed) {
    if (run.pull?.problem)
      out.push(`  ${[run.pull.problem.text, run.pull.problem.fix].filter(Boolean).join(' ')}`);
    if (run.pull?.noTest) out.push('  The change brings no test of the project’s own.');
    out.push(`  Open its pull request: \`${command} research pr ${run.name}\`.`);
  }
  if (view.state === 'writing') return [...out, '', 'Your MyPi is writing a plan.'];
  if (view.state === 'starting') return [...out, '', 'The work is being started.'];
  if (view.state === 'started') return out;
  if (!plan)
    return [
      ...out,
      '',
      `There is no plan. ${view.why ?? ''}`.trim(),
      `Make one, or write your own, in your browser: \`${command} ui\`.`,
    ];
  out.push(
    '',
    `Your MyPi's plan for it in ${plan.project.name} (only you see this):`,
    `  Goal: ${withoutHidden(plan.goal)}`,
    ...(plan.repeatsRequest
      ? [
          `    It says a sentence of ${t.with.name}'s again. The project's people will read the goal.`,
        ]
      : []),
    `  Title of the pull request: ${withoutHidden(plan.title || workTitle(plan.goal))}`,
    `  Done when this passes: ${showHidden(plan.check)}`,
    ...(plan.trial ? [`    ${plan.trial.text}`] : []),
  );
  if (plan.test)
    out.push(
      `    It runs a test of its own, ${plan.test.name}:`,
      ...lines(plan.test.text, '      | '),
    );
  out.push(
    `  And this, on every change: ${plan.tests ? showHidden(plan.tests) : 'nothing else'}`,
    `  May change: ${plan.files.map(showHidden).join(', ') || 'nothing yet'}`,
    ...(plan.keeps.length
      ? [`  May not change: ${plan.keeps.map(showHidden).join(', ')}, which the check runs`]
      : []),
    ...(plan.base
      ? [
          `  Starts from: ${plan.base.branch}, fetched first (last seen ${plan.base.commit.slice(0, 7)} of ${day(plan.base.at)})`,
        ]
      : []),
    ...(plan.why ? ['  Why:', ...lines(plan.why, '    ')] : []),
    ...(plan.unsure ? ['  Decide first:', ...lines(plan.unsure, '    ')] : []),
    ...(plan.condition ? ['  You ask of it:', ...lines(plan.condition, '    ')] : []),
    ...(view.standards.length
      ? ['  Your standards go with it:', ...view.standards.map((line) => `    ${line}`)]
      : []),
    `  Network: ${plan.network ? 'on' : 'off'}. Pull request when it passes: ${plan.pr ? 'opened by itself' : 'you open it'}.`,
    `  At most ${limits.attempts} attempts and ${limits.minutes} minutes, ${limits.attemptMinutes} for each attempt.`,
    sandbox
      ? '  It works in a copy, in a sandbox.'
      : "  This computer cannot isolate the work. The agent's commands run as you.",
    view.opinion
      ? `  At the end the check runs 3 times, and ${view.opinion} gives a second opinion.`
      : '  At the end the check runs 3 times. No second opinion here.',
    ...plan.marks.map(
      ({ part, source }) =>
        `  Words of a private note are in ${PART[part]}: ${truncate(withoutHidden(source.text.replace(/\s+/g, ' ')), 160)}`,
    ),
  );
  if (plan.stops) out.push('', `It cannot be started: ${plan.stops}`);
  else out.push('', `Start it: \`${command} team start ${id}\`.`);
  out.push(
    `Not now: \`${command} team decline ${id} ["why"]\`.`,
    `Change the plan in your browser: \`${command} ui\`.`,
  );
  return out;
}

/** `mypi team start ID`: show the plan, ask, and start that very plan. */
export async function startCli(cli: Cli, t: ThreadPage) {
  const { command, flags } = cli;
  const view = await cli.call<RequestView>('/threads/plan', { id: t.id });
  const { plan } = view;
  if (!plan || view.state !== 'ready')
    throw new UserError(
      view.state === 'started' || view.state === 'starting'
        ? 'This work goes on already.'
        : 'There is no plan to start.',
      `See it: \`${command} team thread ${shortId(t.id)}\`.`,
    );
  for (const line of planLines(view, t, command)) cli.out(line);
  if (plan.stops)
    throw new UserError('It cannot be started as it is.', 'Change the plan in your browser first.');
  cli.out('');
  const no = () => cli.emit(flags, { started: false }, () => 'Nothing started.');
  if (
    plan.marks.length &&
    !(await cli.confirm(
      `The project's people will read those words of a private note. Let them go?`,
      false,
    ))
  )
    return no();
  if (
    !view.sandbox &&
    !(await cli.confirm("The agent's commands would run as you, for this request. Go on?", false))
  )
    return no();
  if (!(await cli.confirm('Start it?', false))) return no();
  const body = {
    id: t.id,
    print: plan.print,
    ...(plan.marks.length ? { private: true } : {}),
    ...(view.sandbox ? {} : { unsandboxed: true }),
  };
  if (!flags.json) cli.out('Fetching the project, then trying the check once…');
  let answer = await cli.call<StartAnswer>('/threads/start', body, START_MS);
  if (!answer.started) {
    const { branch, commit, at, why } = answer.offer;
    cli.out(why);
    const ask = `Start from the code that is here, ${branch} at ${commit.slice(0, 7)} of ${day(at)}?`;
    if (!(await cli.confirm(ask, false))) return no();
    answer = await cli.call<StartAnswer>('/threads/start', { ...body, base: commit }, START_MS);
  }
  if (!answer.started) return no();
  const { run } = answer;
  return cli.emit(flags, answer, () => [
    `Started. ${t.with.name} reads that your MyPi is working on it.`,
    `Follow it: \`${command} research status ${run.slice(0, 8)}\`.`,
  ]);
}
/** `mypi team decline ID ["why"]`. */
export async function declineCli(cli: Cli, t: ThreadPage, why: string) {
  const { sent } = await cli.call<{ sent: boolean }>('/threads/decline', {
    id: t.id,
    ...(why ? { why } : {}),
  });
  return cli.emit(cli.flags, { sent }, () =>
    sent
      ? `${t.with.name} reads: not now${why ? ', and why' : ''}.`
      : 'It goes when your server answers.',
  );
}
