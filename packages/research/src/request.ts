// A teammate's request as a run (0.35, STEP3 A9). The words of a request come from someone else, and a
// model wrote the plan from them: so each part is judged here, by its own rule, before it stands in a
// spec, whose lines are sections and shell commands. This is the only place where that text is made.
import { join } from 'node:path';
import { agentLine, findSecret, hasHidden, pathsProblem, UserError } from '@mypi/shared';
import { removeWorktree } from './git.js';
import { removeFolder, writeInside } from './inside.js';
import { freshWorktree, supportFolder, tail, takeOutSupport } from './lanes.js';
import { classifyFailure, commandFiles, unmatchedEditable } from './preflight.js';
import { refusedCall, type Refused } from './refused.js';
import { runIsolated, type SandboxConfig } from './sandbox.js';
import { globMatcher, parseSpec, type Spec } from './spec.js';

/** How much a request's run may use. The person reads these before Start. */
export const REQUEST_LIMITS = { attempts: 3, minutes: 30, attemptMinutes: 10, checkMinutes: 5 };
/** The longest a part of a plan may be, in characters. */
export const PLAN_LIMITS = { goal: 1500, command: 500, test: 20_000, condition: 1000 };

/** What a run is made from. Nothing else of a plan or a request gets into its text. */
export interface WorkSpecInput {
  /** The run's name, made by MyPi: `request-1a2b3c`. */
  name: string;
  goal: string;
  /** The command that fails now and passes when the work is done. */
  check: string;
  /** Patterns of the files the work may change. */
  files: readonly string[];
  /** The project's own tests, which every change must pass too. */
  tests: string | null;
  /** Files the check runs, by their paths: the work may not change them. */
  keep?: readonly string[];
  network: boolean;
  /** How long it may take. Left out: what a teammate's request gets. */
  limits?: Partial<Pick<typeof REQUEST_LIMITS, 'attempts' | 'minutes'>> & { agents?: number };
}
const bad = (message: string, fix?: string) => new UserError(message, fix, 'BAD_REQUEST');

/**
 * A goal as one line of plain text. Nothing at its start can be read as a heading, a list or a quote, in a
 * spec, a prompt or a report, and it holds no fence.
 */
export function goalLine(text: string): string {
  const line = agentLine(text)
    .replace(/[`~]{3,}/g, "'")
    .replace(/^[\s#＃﹟♯⌗>*+=|~`-]+/u, '')
    .trim();
  return /[\p{L}\p{N}]/u.test(line) ? line : '';
}
/** Why a command cannot be used as it stands, or null. `what`: "The check". */
export function commandProblem(command: string, what: string): string | null {
  if (!command.trim()) return `${what} has no command.`;
  if (/[\n\r\u2028\u2029]/.test(command.trim()))
    return `${what} is more than one line. Make it one.`;
  if (hasHidden(command.trim())) return `${what} holds a character that cannot be seen.`;
  if (command.trim().length > PLAN_LIMITS.command)
    return `${what} is longer than ${PLAN_LIMITS.command} characters. Put it in a script.`;
  // A spec leaves out what stands after it: another command would run than the one that is shown.
  if (/(?:^|\s)#/.test(command))
    return `${what} holds a # that starts a remark. What follows it would be left out.`;
  // MyPi made the random part of its own folder: with a test's name after it, it reads as a key.
  const secret = findSecret(command.replace(/\.mypi\/research\/request-[0-9a-f]+\//g, ''));
  return secret ? `${what} seems to contain ${secret}.` : null;
}
/** Why the files a work may change cannot be used, or null. */
export function filesProblem(files: readonly string[]): string | null {
  if (!files.length) return 'Say which files the work may change.';
  const problem = pathsProblem(files);
  if (problem) return problem;
  const odd = files.find((file) => /[,#\\]|\s/.test(file));
  if (odd) return `"${odd}" has a space or a sign that a list of files cannot hold.`;
  // Some file systems take `.GIT` for `.git`.
  const own = files.find((file) => /^\.(?:git|mypi)(?:\/|$)/i.test(file));
  return own ? `"${own}" is not the project's own code.` : null;
}

/** The headings of a request's spec, in their order. No other can be in it. */
const SECTIONS = ['# Goal', '# Acceptance', '# Check', '# Scope', '# Budget'];
/**
 * The text a request's run is started with, and nothing else is (`startTask`). Each part is judged first.
 * Then the text is read as a run reads it, and must say exactly what went in: the same sections, the same
 * values, no setup, no other command. If it does not, this throws and nothing starts.
 */
export function workSpec(input: WorkSpecInput): { text: string; spec: Spec } {
  const goal = goalLine(input.goal);
  if (!goal)
    throw bad('The plan has no goal.', 'Say in a sentence what should work when it is done.');
  if (goal.length > PLAN_LIMITS.goal)
    throw bad(`The goal is longer than ${PLAN_LIMITS.goal} characters.`, 'Shorten it.');
  const secret = findSecret(goal);
  if (secret) throw bad(`The goal seems to contain ${secret}.`, 'Take it out.');
  const check = input.check.trim();
  const tests = input.tests?.trim() || null;
  const keep = [...(input.keep ?? [])];
  const problem =
    commandProblem(check, 'The check') ??
    (tests && commandProblem(tests, 'The command of the tests')) ??
    filesProblem(input.files) ??
    (keep.length ? filesProblem(keep.slice(0, 8)) : null);
  if (problem) throw bad(problem);
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(input.name)) throw bad('The run has no usable name.');
  const { attempts, minutes, attemptMinutes, checkMinutes } = {
    ...REQUEST_LIMITS,
    ...input.limits,
  };
  const agents = input.limits?.agents ?? 1;
  // The tests alone as the check need no second run.
  const also = tests && tests !== check ? tests : null;
  const text = [
    '# Goal',
    goal,
    '',
    '# Acceptance',
    `command: ${check}`,
    'parse: exit-code',
    '',
    ...(also ? ['# Check', `command: ${also}`, ''] : []),
    '# Scope',
    `editable: ${input.files.join(', ')}`,
    ...(keep.length ? [`read-only: ${keep.join(', ')}`] : []),
    `network: ${input.network ? 'on' : 'off'}`,
    '',
    '# Budget',
    `experiments: ${attempts}   hours: ${minutes / 60}   agents: ${agents}   max agents: ${agents}`,
    `experiment timeout: ${attemptMinutes}m   metric timeout: ${checkMinutes}m`,
    '',
  ].join('\n');
  const spec = parseSpec(text, `${input.name}.md`);
  const expected: Spec = {
    name: input.name,
    kind: 'build',
    goal,
    metric: {
      command: check,
      parse: { kind: 'exit-code' },
      name: 'passes',
      direction: 'maximize',
      repeat: 1,
      minImprovement: { value: 0, percent: false },
      allowFailure: true,
    },
    check: also,
    scope: {
      editable: [...input.files],
      readOnly: [...keep, '.mypi/**'],
      data: [],
      path: [],
      network: input.network,
    },
    setup: null,
    budget: {
      experiments: attempts,
      hours: minutes / 60,
      experimentTimeoutMs: attemptMinutes * 60_000,
      metricTimeoutMs: checkMinutes * 60_000,
      plateau: 10,
      costUsd: null,
      agents,
      maxAgents: agents,
      metricSlots: 1,
    },
    ideas: '',
  };
  const headings = text.split('\n').filter((line) => /^\s*#/.test(line));
  const wanted = SECTIONS.filter((heading) => also || heading !== '# Check');
  if (!same(spec, expected) || !same(headings, wanted))
    throw bad(
      'The plan does not read back as it was written, so nothing starts.',
      'Write the goal, the check and the files in plain words and names.',
    );
  return { text, spec };
}
/** Equal, whatever the order of the fields. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const [x, y] = [Object.entries(a), Object.entries(b)];
  return (
    Array.isArray(a) === Array.isArray(b) &&
    x.length === y.length &&
    x.every(([key, value]) => key in b && same(value, (b as Record<string, unknown>)[key]))
  );
}

/** A small test a check runs, which the project does not have. It is never committed. */
export interface RequestTest {
  /** Its name in `requestFolder`. */
  name: string;
  text: string;
}
/** The folder of a request's own test, from the top of the project: read-only for its agents. */
export const requestFolder = supportFolder;
/** Put it where the check finds it, under `root`. */
export async function writeRequestTest(root: string, name: string, test: RequestTest) {
  await writeInside(root, join(requestFolder(name), test.name), test.text, {
    whose: 'copy',
    mode: 0o600,
  });
}
/** Why a test cannot be used, or null. */
export function testProblem(test: RequestTest): string | null {
  if (!/^[\w][\w.-]{0,79}$/.test(test.name)) return 'The test needs a plain file name.';
  if (!test.text.trim()) return 'The test is empty.';
  if (test.text.length > PLAN_LIMITS.test) return 'The test is too long. Make it a small one.';
  if (hasHidden(test.text.replace(/[\n\t]/g, ' ')))
    return 'The test holds a character that cannot be seen.';
  const secret = findSecret(test.text);
  return secret ? `The test seems to contain ${secret}.` : null;
}
/**
 * Files of the project that the check names, such as `test/orders.test.js`: the work may not change them,
 * unless the plan names that very file. `tracked`: every committed file.
 */
export const filesOfCheck = (
  check: string,
  files: readonly string[],
  tracked: readonly string[],
): string[] => {
  const known = new Set(tracked);
  return commandFiles(check)
    .map((file) => file.replace(/^\.\//, ''))
    .filter((file) => known.has(file) && !files.includes(file) && !filesProblem([file]))
    .slice(0, 8);
};

/** What a trial of a check says: whether a run could be judged by it. */
export interface CheckTrial {
  /** `fails`: as it should today. `passes`: there is nothing to do. `cannot`: it did not run. */
  state: 'fails' | 'passes' | 'cannot';
  /** In plain words, with what to do. */
  text: string;
  /** Only because the network is off. */
  network: boolean;
  /** The last lines it printed. */
  tail: string;
}
/** Runners that say "there is no such command" in their own words, with an exit code of their own. */
const NO_SCRIPT =
  /missing script|ERR_PNPM_NO_SCRIPT|Couldn't find a script named|No rule to make target|ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL|could not determine executable to run|unrecognized subcommand|no such command/i;
/** A runner that found nothing to run: its failure says nothing about the work. */
const NO_TESTS =
  /no tests? (?:files? )?(?:found|ran|collected|to run)|collected 0 items|No test suite found/i;
const NETWORK =
  /ENOTFOUND|EAI_AGAIN|getaddrinfo|Could not resolve host|name resolution|[Nn]etwork is unreachable/;
/** A program the shell did not find. Text of a test may say "not found" too. */
const NO_PROGRAM = /\b(?:ba|da|z)?sh: .*not found|spawn [\w./+-]+ ENOENT/;
/** A package Node did not find: it names a file by its path. */
const NO_PACKAGE = /Cannot find (?:package|module) '(?![./])[^']+'/;
const NO_MODULE = /No module named '?([\w.]+)/;

/** How an import may leave out the end of a file's name. */
const ENDINGS = [
  '',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.py',
  '/index.js',
  '/index.ts',
  '/__init__.py',
];
/** A program that did not take the command, in a sentence. `node`: the version of the Node there is here. */
const refusedText = ({ program, option }: Refused, node: string | null) =>
  option === null
    ? `\`${program}\` only printed how it is used, so nothing ran.`
    : `\`${program}\`${program === 'node' && node ? ` is ${node} here, and` : ''} does not know \`${option}\`, so nothing ran.`;
/** What one run of a check says. `copy`: where it ran. `node`: the version of Node, when Node refused it. */
export function judgeCheck(
  result: { code: number; output: string; timedOut: boolean },
  spec: Spec,
  test: RequestTest | null,
  copy: string,
  node: string | null = null,
): CheckTrial {
  const { code, timedOut } = result;
  const output = result.output.split(`${copy}/`).join('');
  const said = (state: CheckTrial['state'], text: string, network = false): CheckTrial => ({
    state,
    text,
    network,
    tail: tail(output),
  });
  if (code === 0 && !timedOut)
    return said('passes', 'It passes already, so it cannot say when the work is done.');
  if (timedOut)
    return said(
      'cannot',
      `It took longer than ${REQUEST_LIMITS.checkMinutes} minutes. Use a faster one.`,
    );
  if (code === 137) return said('cannot', 'It was stopped before it ended.');
  if (code === 126 || NO_SCRIPT.test(output))
    return said('cannot', 'Its command is not there, so it failed without looking at the code.');
  if (!spec.scope.network && NETWORK.test(output))
    return said('cannot', 'It needs the network, which is off.', true);
  const refused = refusedCall(spec.metric.command, output, copy);
  if (refused) return said('cannot', refusedText(refused, node));
  if (NO_TESTS.test(output)) return said('cannot', 'It found no test to run.');
  const { cause, message } = classifyFailure('metric', { code, output, timedOut }, spec, copy);
  if (code === 127 || NO_PROGRAM.test(output))
    return said(
      'cannot',
      cause === 'missing-tool' ? message : 'A program it runs is not on this computer.',
    );
  const may = globMatcher(spec.scope.editable);
  /** Whether the work may make this file, or the one an import without its ending means. */
  const made = (file: string) => ENDINGS.some((end) => may(`${file}${end}`));
  const module = NO_MODULE.exec(output)?.[1]?.replace(/\./g, '/');
  if (NO_PACKAGE.test(result.output) || (module && !made(module) && !made(`src/${module}`)))
    return said('cannot', 'It needs a package that is not installed in this project.');
  if (/requires Node|Unsupported engine/.test(output))
    return said('cannot', 'It needs another version of Node than the one it found.');
  if (cause === 'busy') return said('cannot', 'It said "try later". Try again when that is over.');
  if (cause === 'read-only')
    return said('cannot', 'It tried to write to a place it may only read.');
  if (cause === 'missing-file') {
    // A file the work is to make is a good reason to fail. Any other one is not.
    const file = (/`([^`]+)`/.exec(message)?.[1] ?? '').replace(/^(?:\.\.?\/)+/, '');
    if (!made(file))
      return said('cannot', `\`${file}\` is not there, and the plan does not make it.`);
  }
  // The test itself cannot be read. A name the code does not export yet is another matter.
  if (
    test &&
    /SyntaxError|IndentationError|Transform failed|Parse error/.test(output) &&
    !/does not provide an export|cannot import name/.test(output) &&
    output.includes(test.name)
  )
    return said('cannot', 'The test has a mistake in it, so it did not run.');
  return said('fails', 'It fails today, as it should.');
}

/**
 * Try a check once, in a copy of the commit the work would start from, as a run does. With `tests`, the
 * project's own tests too, without the request's test: they must pass there, or no change could be kept.
 */
export async function tryCheck(options: {
  repo: string;
  commit: string;
  spec: Spec;
  test: RequestTest | null;
  /** Where the copy goes. It is removed again. */
  path: string;
  sandbox: (copy: string) => SandboxConfig;
  tests?: boolean;
  signal?: AbortSignal;
}): Promise<CheckTrial> {
  const { repo, commit, spec, test, path } = options;
  const cannot = (text: string, printed = ''): CheckTrial => ({
    state: 'cannot',
    text,
    network: false,
    tail: tail(printed),
  });
  if ((await unmatchedEditable(repo, spec, commit)).length === spec.scope.editable.length)
    return cannot('None of the files the plan may change is in the project.');
  try {
    await freshWorktree(repo, path, commit, { foreign: true });
    if (test) await writeRequestTest(path, spec.name, test);
    const sandbox = options.sandbox(path);
    sandbox.readOnly = [
      ...spec.scope.readOnly.filter((file) => !file.includes('*')).map((file) => join(path, file)),
      ...(test ? [join(path, requestFolder(spec.name), test.name)] : []),
    ];
    const once = async (command: string) => {
      const { code, stdout, stderr, timedOut } = await runIsolated(sandbox, command, {
        timeout: spec.budget.metricTimeoutMs,
        ...(options.signal ? { signal: options.signal } : {}),
      });
      return { code, timedOut, output: `${stdout}\n${stderr}`.trim() };
    };
    /** What refused a command, with the version of Node when it was Node: it does not say that itself. */
    const refusal = async (command: string, output: string) => {
      const refused = refusedCall(command, output, path);
      const asked = refused?.program === 'node' ? await once('node --version') : null;
      return { refused, node: /\d+\.\d+\.\d+/.exec(asked?.output ?? '')?.[0] ?? null };
    };
    const { command } = spec.metric;
    const first = await once(command);
    const { node } = first.code ? await refusal(command, first.output) : { node: null };
    const trial = judgeCheck(first, spec, test, path, node);
    if (trial.state !== 'fails' || !options.tests || !spec.check) return trial;
    if (test && !spec.check.includes(requestFolder(spec.name)))
      await takeOutSupport(path, spec.name);
    const tests = await once(spec.check);
    if (tests.code === 0 && !tests.timedOut) return trial;
    const why = await refusal(spec.check, tests.output);
    return cannot(
      why.refused
        ? `The project's own tests (\`${spec.check}\`) did not run: ${refusedText(why.refused, why.node)}`
        : `The project's own tests (\`${spec.check}\`) do not pass today, so no change could pass them.`,
      tests.output.split(`${path}/`).join(''),
    );
  } finally {
    await removeWorktree(repo, path);
    await removeFolder(path);
  }
}
