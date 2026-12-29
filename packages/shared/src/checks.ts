import type { EvidenceCheckKind } from '@mypi/protocol';

/**
 * Which commands count as a check, and when the shell hides a check's exit code (0.33, STEP1 E5).
 * A command is a check when it is one of the repository's own commands (`detectGoals`) or a
 * well-known runner for Node, Python, Rust, Go or Make: test, benchmark, lint, type check, build,
 * coverage.
 *
 * A compound command is judged by its last real command: `cd web && pnpm test` is a test, and
 * `pnpm test && git push` is not a check, since a push that fails would read as a failed test.
 * Printing, moving about and the filters after a pipe (`echo`, `cd`, `tail`, `grep`) are not
 * real commands. A command that changes the code or waits for more (`--fix`, `--write`,
 * `--watch`, new snapshots) is not a check either.
 *
 * One line often holds several checks (`pnpm lint && pnpm test`). `checksIn` gives each of them,
 * with what the line's one exit code says about it.
 *
 * It is here, not in the research package, because memory's session index reads commands with
 * it too, and neither of those packages may use the other.
 */

/**
 * A repository's own commands, as the research package's `detectGoals` finds them: all the
 * classifier reads of its answer.
 */
export interface RepoGoals {
  /** The test command. */
  test: string | null;
  /** Each goal's name, and its goal file's text with the `command:` line of its metric. */
  candidates: { name: string; text: string }[];
  /** A goal's command as a person types it, where MyPi measures it in a way of its own. */
  own?: Record<string, string | null>;
  /** Commands that decide about goals on a team's board (0.36): each is a check here, whatever it runs. */
  board?: readonly string[];
}

type Op = '&&' | '||' | ';' | '|' | '&';
interface Simple {
  words: string[];
  /** Where each word is in the command's text: its start, and the place after its end. */
  spans: [number, number][];
  /** The operator after it; null at the end. */
  op: Op | null;
}
/** `(` and `)` around a group, kept apart from a quoted bracket. */
const OPEN = '\u0000(';
const CLOSE = '\u0000)';

/**
 * A shell command as its simple commands. Quotes are read; redirections, comments and the
 * insides of `$(…)` are not commands. Enough of the shell for one line an agent runs, no more.
 */
function simples(command: string): Simple[] {
  const out: Simple[] = [];
  let words: string[] = [];
  let spans: [number, number][] = [];
  let word: string | null = null;
  // Where the word in hand starts and ends in the text, and where this turn of the loop began.
  let from = 0;
  let to = 0;
  let at = 0;
  // The next word is where a redirection goes: not an argument.
  let target = false;
  const endWord = () => {
    if (word === null) return;
    if (target) target = false;
    else {
      words.push(word);
      spans.push([from, to]);
    }
    word = null;
  };
  const end = (op: Op | null) => {
    endWord();
    target = false;
    if (words.length) out.push({ words, spans, op });
    words = [];
    spans = [];
  };
  const add = (text: string) => {
    if (word === null) from = at;
    word = (word ?? '') + text;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    const next = command[i + 1];
    at = i;
    if (c === '\\') {
      // A line that goes on, or one character taken as it is.
      if (next !== undefined && next !== '\n') add(next);
      i++;
    } else if (c === "'" || c === '`') {
      const close = command.indexOf(c, i + 1);
      const stop = close < 0 ? command.length : close;
      add(c === "'" ? command.slice(i + 1, stop) : command.slice(i, stop + 1));
      i = stop;
    } else if (c === '"') {
      let j = i + 1;
      let text = '';
      for (; j < command.length && command[j] !== '"'; j++) {
        if (command[j] === '\\' && j + 1 < command.length) j++;
        text += command[j];
      }
      add(text);
      i = j;
    } else if ((c === '$' || c === '<' || c === '>') && next === '(') {
      let depth = 0;
      let j = i + 1;
      for (; j < command.length; j++) {
        if (command[j] === '(') depth++;
        else if (command[j] === ')' && --depth === 0) break;
      }
      add(command.slice(i, j + 1));
      i = j;
    } else if (c === ' ' || c === '\t' || c === '\r') endWord();
    else if (c === '\n' || c === ';') {
      end(';');
      if (c === ';' && next === ';') i++;
    } else if (c === '#' && word === null) {
      const line = command.indexOf('\n', i);
      i = (line < 0 ? command.length : line) - 1;
    } else if (c === '&' && next === '&') {
      end('&&');
      i++;
    } else if (c === '&' && next === '>') {
      endWord();
      i += command[i + 2] === '>' ? 2 : 1;
      target = true;
    } else if (c === '&') end('&');
    else if (c === '|' && next === '|') {
      end('||');
      i++;
    } else if (c === '|') {
      if (next === '&') i++;
      end('|');
    } else if (c === '>' || c === '<') {
      // `2>&1`, `> out.txt`, `<<< text`: the number before it belongs to it too.
      if (word !== null && /^\d+$/.test(word)) word = null;
      endWord();
      while ('<>|&'.includes(command[i + 1] ?? ' ')) i++;
      target = true;
    } else if (c === '(' && word === null) {
      words.push(OPEN);
      spans.push([i, i + 1]);
    } else if (c === ')') {
      endWord();
      words.push(CLOSE);
      spans.push([i, i + 1]);
    } else add(c);
    if (word !== null) to = Math.min(i + 1, command.length);
  }
  end(null);
  return out;
}

const ASSIGNMENT = /^[A-Za-z_]\w*=/;
/** Words of the shell's own grammar around a command. */
const GRAMMAR = new Set([OPEN, CLOSE, '{', '}', 'then', 'do', 'else', 'fi', 'done', 'esac']);
/** After these the command's exit code is used up, or turned around. */
const CONDITION = new Set(['if', 'elif', 'while', 'until', '!']);
/** Not real commands: they print, look or move about, or filter what a pipe hands them. */
const NOISE = new Set(
  (
    'echo printf true false : cd pushd popd pwd export set unset source . sleep wait date exit ' +
    'return test [ [[ read local declare trap ulimit umask clear cat ls tail head grep egrep ' +
    'fgrep rg tee sort uniq wc less more sed awk cut tr jq column nl tac which type env whoami ' +
    'uname hostname stat file du df find tree'
  ).split(' '),
);
/** `git` commands that only read. */
const GIT_READS = new Set(
  'status diff log show branch rev-parse ls-files describe blame'.split(' '),
);
const base = (program: string) => program.slice(program.lastIndexOf('/') + 1);
/** The words after the leading options; `takes` lists the options that take a value. */
function afterOptions(words: string[], takes: string[] = []): string[] {
  let i = 0;
  while (i < words.length && words[i]!.startsWith('-')) {
    if (words[i] === '--') return words.slice(i + 1);
    i += takes.includes(words[i]!) ? 2 : 1;
  }
  return words.slice(i);
}
const has = (args: string[], ...flags: string[]) =>
  args.some((a) => flags.includes(a) || flags.some((f) => a.startsWith(`${f}=`)));
/** The first word that is not an option: a tool's subcommand. */
const sub = (args: string[], takes: string[] = []) => afterOptions(args, takes)[0];

/** Arguments that make a runner change the code, wait for more, or only list or explain. */
const NOT_A_CHECK = new Set(
  (
    '--watchAll --watch-all --fix --write --apply --apply-unsafe --help --version ' +
    '--update-snapshot --update-snapshots --updateSnapshot --snapshot-update --ui --init ' +
    '--collect-only --co --fixtures --markers --setup-plan --listTests --list-tests ' +
    '--showConfig --show-config --print-config --show-settings --clearCache --clear-cache ' +
    '--dry-run --no-run'
  ).split(' '),
);
/** `-w` is "watch" or "write" for these, and something harmless for others. */
const SHORT_W = new Set(['tsc', 'vue-tsc', 'tsgo', 'vitest', 'prettier']);
/** A script of a Node package manager: its arguments go to a runner like the ones below. */
const SCRIPT = '(script)';
/** `-u` writes new snapshots for these: the test then agrees with whatever the code does. */
const SHORT_U = new Set(['jest', 'vitest', 'playwright', 'pnpm', 'npm', 'yarn', 'bun', SCRIPT]);
const notACheck = (program: string, args: string[]) =>
  args.some(
    (a) =>
      NOT_A_CHECK.has(a) ||
      /^--watch(All)?(=(?!false).*)?$/.test(a) ||
      (a === '-w' && SHORT_W.has(program)) ||
      (a === '-u' && SHORT_U.has(program)),
  ) ||
  (args.length === 1 && ['-h', '-V'].includes(args[0]!));

/** A script's or a target's name as a kind: `test:unit`, `check-types`, `lint`, `bench`. */
export function scriptKind(name: string): EvidenceCheckKind | null {
  const parts = name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const any = (words: string) => parts.some((part) => words.split(' ').includes(part));
  if (
    any(
      'watch fix write dev serve server start update install clean deploy release publish open ' +
        'ui debug snapshot snapshots generate init setup prepare preview env data db seed ' +
        'fixtures up down reset report results deps',
    )
  )
    return null;
  // A formatter rewrites the files unless its name says it only checks.
  if (any('format fmt prettier')) return any('check verify lint ci') ? 'lint' : null;
  if (any('typecheck typechecks types type typing tsc mypy pyright')) return 'types';
  if (any('bench benchmark benchmarks perf')) return 'bench';
  if (any('lint linter eslint clippy ruff flake8 stylelint biome vet')) return 'lint';
  // Before the tests: `test:coverage` runs them to measure it.
  if (any('coverage cov')) return 'coverage';
  if (any('test tests spec specs e2e unit integration jest vitest mocha pytest playwright cypress'))
    return 'test';
  if (any('build compile bundle dist')) return 'build';
  if (any('check checks verify validate ci qa')) return 'other';
  return null;
}

type Rule = (args: string[]) => EvidenceCheckKind | null;
const always =
  (kind: EvidenceCheckKind): Rule =>
  () =>
    kind;
/** A tool by its name, else a script by its name: what `pnpm NAME` and `poetry run NAME` run. */
const named = (name: string | undefined, args: string[]): EvidenceCheckKind | null => {
  if (name === undefined) return null;
  if (Object.hasOwn(TOOLS, base(name))) return toolKind(base(name), args);
  return notACheck(SCRIPT, args) ? null : scriptKind(name);
};
/** `tox -e lint`, `nox -s tests`: the last environment named, and a test when none is. */
const environments =
  (...flags: string[]): Rule =>
  (args) => {
    if (has(args, '-l', '--list', '--listenvs', '-a')) return null;
    const at = args.findIndex((a) => flags.includes(a));
    const name = at < 0 ? undefined : args[at + 1]?.split(',').at(-1);
    return name === undefined ? 'test' : (scriptKind(name) ?? 'test');
  };

const PM_OPTIONS: Record<string, string[]> = {
  pnpm: '--filter -F -C --dir --workspace-concurrency --reporter --loglevel --test-pattern'.split(
    ' ',
  ),
  npm: ['--prefix', '-w', '--workspace', '--loglevel'],
  yarn: ['--cwd'],
  bun: ['--cwd', '--filter', '-F'],
};
/** Commands of the package managers themselves: never a script of the repository. */
const PM_OWN = new Set(
  (
    'install i add remove rm uninstall update up upgrade link unlink publish pack store why list ' +
    'ls outdated audit init create config rebuild prune fetch import patch deploy setup env ' +
    'start root bin info set cache plugin dedupe node pm version login logout view'
  ).split(' '),
);
function packageManager(pm: string, args: string[]): EvidenceCheckKind | null {
  const takes = PM_OPTIONS[pm] ?? [];
  const [command, ...rest] = afterOptions(args, takes);
  if (command === undefined) return null;
  if (['exec', 'dlx', 'x'].includes(command)) {
    const [program, ...its] = afterOptions(rest, ['-p', '--package', '-c']);
    return program === undefined ? null : toolKind(base(program), its);
  }
  if (command === 'run' || command === 'run-script') {
    const [name, ...its] = afterOptions(rest, takes);
    // npm runs scripts only; the others run a package's program by the same word.
    return pm === 'npm'
      ? name === undefined || notACheck(SCRIPT, its)
        ? null
        : scriptKind(name)
      : named(name, its);
  }
  if (pm === 'yarn' && command === 'workspace') return packageManager(pm, rest.slice(1));
  if (pm === 'yarn' && command === 'workspaces' && rest[0] === 'foreach')
    return packageManager(
      pm,
      afterOptions(rest.slice(1), ['--include', '--exclude', '--from', '-j', '--jobs', '--since']),
    );
  if (command === 'test' || command === 't' || (pm === 'npm' && command === 'tst'))
    return notACheck(pm, rest) ? null : 'test';
  if (pm === 'bun' && command === 'build') return 'build';
  if (pm === 'npm' || PM_OWN.has(command)) return null;
  return named(command, rest);
}
const pm =
  (name: string): Rule =>
  (args) =>
    packageManager(name, args);

function cargo(args: string[]): EvidenceCheckKind | null {
  const [command, ...rest] = afterOptions(
    args.filter((a) => !a.startsWith('+')),
    ['--manifest-path', '--config', '--color', '-Z', '-C'],
  );
  switch (command) {
    case 'test':
    case 't':
      return 'test';
    case 'llvm-cov':
    case 'tarpaulin':
      return 'coverage';
    case 'nextest':
      return sub(rest) === 'run' ? 'test' : null;
    case 'miri':
      return sub(rest) === 'test' ? 'test' : null;
    case 'bench':
    case 'criterion':
      return 'bench';
    case 'clippy':
    case 'audit':
    case 'deny':
      return 'lint';
    case 'fmt':
      return has(rest, '--check') ? 'lint' : null;
    case 'check':
    case 'c':
      return 'types';
    case 'build':
    case 'b':
      return 'build';
    case 'make':
    case 'xtask':
      return named(sub(rest), []);
    default:
      return null;
  }
}
function go(args: string[]): EvidenceCheckKind | null {
  const [command, ...rest] = args;
  if (command === 'vet') return 'lint';
  if (command === 'build') return 'build';
  if (command !== 'test' || has(rest, '-list', '-c')) return null;
  // `-bench ^$` matches nothing: that is a plain test run.
  const at = rest.findIndex((a) => /^--?bench(=|$)/.test(a));
  if (at < 0) return 'test';
  const pattern = rest[at]!.includes('=') ? rest[at]!.split('=')[1] : rest[at + 1];
  return pattern && pattern !== '^$' ? 'bench' : 'test';
}
function make(args: string[]): EvidenceCheckKind | null {
  const targets: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (['-n', '--just-print', '--recon', '-q', '--question', '-p'].includes(a)) return null;
    if (['-C', '-f', '-I', '-o', '-W', '--directory', '--file', '--makefile'].includes(a)) i++;
    else if (a === '-j' || a === '-l') {
      if (/^\d/.test(args[i + 1] ?? '')) i++;
    } else if (!a.startsWith('-') && !ASSIGNMENT.test(a)) targets.push(a);
  }
  // No target: the first one in the file, which by custom builds.
  return targets.length ? scriptKind(targets.at(-1)!) : 'build';
}
/** `python -m pytest`, `python manage.py test`: the module or the script decides. */
function python(args: string[]): EvidenceCheckKind | null {
  const rest = afterOptions(args, ['-X', '-W']);
  // `afterOptions` stops at the first word that is no option, so `-m` is found before it.
  const at = args.indexOf('-m');
  if (at >= 0 && at === args.length - rest.length - 1) {
    const [module, ...its] = rest;
    if (module === 'build') return 'build';
    return module !== undefined && Object.hasOwn(TOOLS, module) ? toolKind(module, its) : null;
  }
  const script = rest[0] === undefined ? '' : base(rest[0]);
  return (script === 'manage.py' || script === 'setup.py') && rest[1] === 'test' ? 'test' : null;
}
const turbo: Rule = (args) => {
  const before = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
  const tasks: string[] = [];
  const takes = ['--filter', '-F', '--concurrency', '--cache-dir', '--output-logs', '--scope'];
  for (let i = 0; i < before.length; i++) {
    if (takes.includes(before[i]!)) i++;
    else if (!before[i]!.startsWith('-')) tasks.push(before[i]!);
  }
  if (tasks[0] === 'run') tasks.shift();
  if ('watch prune login link daemon gen generate ls telemetry'.split(' ').includes(tasks[0] ?? ''))
    return null;
  return tasks.length ? scriptKind(tasks.at(-1)!) : null;
};
const nx: Rule = (args) => {
  const command = sub(args);
  if (command === undefined) return null;
  if (command === 'run') {
    const target = afterOptions(args).at(1)?.split(':')[1];
    return target === undefined ? null : scriptKind(target);
  }
  if (command === 'run-many' || command === 'affected') {
    const at = args.findIndex((a) => /^(-t|--targets?)(=|$)/.test(a));
    if (at < 0) return null;
    const value = args[at]!.includes('=') ? args[at]!.split('=')[1] : args[at + 1];
    const target = value?.split(',').at(-1);
    return target ? scriptKind(target) : null;
  }
  return scriptKind(command.replace(/^affected:/, ''));
};
/** A runner that also has a `run`: `poetry run pytest` is read before this, `poetry build` here. */
const builds: Rule = (args) =>
  sub(args) === 'build' ? 'build' : sub(args) === 'test' ? 'test' : null;

/** The well-known runners, by the program's name. A short list on purpose. */
const TOOLS: Record<string, Rule> = {
  // Node
  pnpm: pm('pnpm'),
  npm: pm('npm'),
  yarn: pm('yarn'),
  bun: pm('bun'),
  turbo,
  nx,
  vitest: (args) => {
    const command = sub(args) ?? '';
    if (['watch', 'dev', 'list', 'init'].includes(command)) return null;
    return command === 'bench' ? 'bench' : command === 'typecheck' ? 'types' : 'test';
  },
  jest: always('test'),
  mocha: always('test'),
  ava: always('test'),
  tap: always('test'),
  jasmine: always('test'),
  playwright: (args) => (sub(args) === 'test' ? 'test' : null),
  cypress: (args) => (sub(args) === 'run' ? 'test' : null),
  node: (args) => (has(args, '--test') ? 'test' : null),
  tsx: (args) => (has(args, '--test') ? 'test' : null),
  deno: (args) => {
    const command = sub(args) ?? '';
    if (command === 'fmt') return has(args, '--check') ? 'lint' : null;
    const kinds: Record<string, EvidenceCheckKind> = {
      test: 'test',
      bench: 'bench',
      lint: 'lint',
      check: 'types',
    };
    return kinds[command] ?? null;
  },
  tsc: (args) => (has(args, '--noEmit') ? 'types' : 'build'),
  tsgo: (args) => (has(args, '--noEmit') ? 'types' : 'build'),
  'vue-tsc': always('types'),
  'svelte-check': always('types'),
  eslint: always('lint'),
  oxlint: always('lint'),
  stylelint: always('lint'),
  standard: always('lint'),
  xo: always('lint'),
  biome: (args) => (['check', 'lint', 'ci', 'format'].includes(sub(args) ?? '') ? 'lint' : null),
  prettier: (args) => (has(args, '--check', '-c', '--list-different', '-l') ? 'lint' : null),
  vite: (args) => (sub(args) === 'build' ? 'build' : null),
  next: (args) => (sub(args) === 'build' ? 'build' : sub(args) === 'lint' ? 'lint' : null),
  webpack: (args) => (['serve', 'watch'].includes(sub(args) ?? '') ? null : 'build'),
  rollup: always('build'),
  tsup: always('build'),
  esbuild: always('build'),
  // Python
  python,
  pytest: (args) => (has(args, '--benchmark-only') ? 'bench' : 'test'),
  'py.test': (args) => (has(args, '--benchmark-only') ? 'bench' : 'test'),
  unittest: always('test'),
  tox: environments('-e'),
  nox: environments('-s', '--session', '--sessions'),
  mypy: always('types'),
  pyright: always('types'),
  basedpyright: always('types'),
  pytype: always('types'),
  ty: (args) => (sub(args) === 'check' ? 'types' : null),
  ruff: (args) => {
    const command = sub(args);
    if (command === 'check') return 'lint';
    return command === 'format' && has(args, '--check', '--diff') ? 'lint' : null;
  },
  black: (args) => (has(args, '--check', '--diff') ? 'lint' : null),
  isort: (args) => (has(args, '--check', '--check-only', '-c', '--diff') ? 'lint' : null),
  flake8: always('lint'),
  pylint: always('lint'),
  pycodestyle: always('lint'),
  bandit: always('lint'),
  uv: builds,
  poetry: builds,
  hatch: builds,
  pdm: builds,
  // Rust
  cargo,
  rustfmt: (args) => (has(args, '--check') ? 'lint' : null),
  // Go
  go,
  'golangci-lint': (args) => (sub(args) === 'run' ? 'lint' : null),
  staticcheck: always('lint'),
  govulncheck: always('lint'),
  gotestsum: always('test'),
  ginkgo: always('test'),
  // Make, and runners like it
  make,
  gmake: make,
  just: (args) => named(sub(args), []),
  task: (args) => named(sub(args), []),
};
/** Arguments that make a test run measure coverage: `--coverage`, `--cov=src`, `-coverprofile`. */
const COVERAGE =
  /^(?:--coverage|--collectCoverage|--cov|--cover|-cover|-coverprofile)(?:=(?!false).*)?$/;
/** A test run that measures coverage is a coverage run. */
const covering = (kind: EvidenceCheckKind | null, measured: boolean) =>
  kind === 'test' && measured ? 'coverage' : kind;
function toolKind(program: string, args: string[]): EvidenceCheckKind | null {
  const name = /^python\d(\.\d+)?$/.test(program) || program === 'py' ? 'python' : program;
  // hasOwn: a program called `constructor` is not a tool.
  if (!Object.hasOwn(TOOLS, name) || notACheck(name, args)) return null;
  return covering(
    TOOLS[name]!(args),
    args.some((a) => COVERAGE.test(a)),
  );
}

/** `node .mypi/research/NAME/SCRIPT -- COMMAND`: MyPi's own helper around a goal's command. */
const HELPER = /^(?:\.\/)?\.mypi\/research\/[^/\s]+\/[^/\s]+$/;
/**
 * The command inside a wrapper that runs it and hands on its exit code: `npx`, `timeout 60`,
 * `uv run`, MyPi's own helper. `scripts` is true when the wrapper also runs scripts by name.
 */
function unwrap(words: string[]): { words: string[]; scripts: boolean; coverage?: boolean } | null {
  const [first, ...rest] = words;
  if (first === undefined) return null;
  const plain = (takes: string[] = []) => ({ words: afterOptions(rest, takes), scripts: false });
  switch (base(first)) {
    case 'env':
      return plain(['-u', '--unset', '-C', '--chdir']);
    case 'time':
    case 'nohup':
    case 'command':
    case 'exec':
    case 'caffeinate':
    case 'stdbuf':
    case 'cross-env':
      return plain();
    case 'nice':
      return plain(['-n']);
    case 'sudo':
      return plain(['-u', '-g', '-C', '-h', '-p']);
    case 'xvfb-run':
      return plain(['-s', '--server-args', '-n', '--server-num', '-e', '-f', '-w']);
    case 'dotenv':
      return plain(['-e', '-c', '-v', '-p']);
    case 'xargs':
      return plain(['-n', '-P', '-I', '-L', '-d', '-s', '-E']);
    case 'timeout':
      // The first word after the options is how long.
      return {
        words: plain(['-k', '--kill-after', '-s', '--signal']).words.slice(1),
        scripts: false,
      };
    case 'npx':
    case 'bunx':
    case 'pnpx':
      return plain(['-p', '--package', '-c']);
    case 'c8':
    case 'nyc':
      return {
        ...plain(
          '--reporter -r --temp-directory --report-dir -o --include -n --exclude -x --config'.split(
            ' ',
          ),
        ),
        coverage: true,
      };
    case 'bundle':
      return rest[0] === 'exec' ? { words: rest.slice(1), scripts: false } : null;
    case 'coverage': {
      if (rest[0] !== 'run') return null;
      const run = afterOptions(
        rest.slice(1).filter((a) => a !== '-m'),
        ['--source', '--omit', '--include', '--rcfile', '--data-file', '--context'],
      );
      // `coverage run -m pytest`: the module, as `python -m` runs it.
      return {
        words: rest.includes('-m') ? ['python', '-m', ...run] : run,
        scripts: false,
        coverage: true,
      };
    }
    case 'uv':
    case 'poetry':
    case 'pipenv':
    case 'pdm':
    case 'hatch':
    case 'rye':
    case 'pixi':
    case 'conda':
    case 'mamba': {
      const takes =
        '--with --python -p --project --directory --group --extra --package -n --name --prefix --env-file'.split(
          ' ',
        );
      const at = afterOptions(rest, takes);
      return at[0] === 'run'
        ? {
            words: afterOptions(at.slice(1), takes),
            scripts: !['uv', 'conda', 'mamba'].includes(base(first)),
          }
        : null;
    }
    case 'node':
      return rest[0] !== undefined && HELPER.test(rest[0]) && rest[1] === '--'
        ? { words: rest.slice(2), scripts: false }
        : null;
    default:
      return null;
  }
}
/** `bash -lc '…'`: the script, and the options the shell was started with. */
function shellScript(words: string[]): (Shell & { script: string }) | null {
  const [first, ...rest] = words;
  if (first === undefined || !['sh', 'bash', 'zsh', 'dash', 'ksh'].includes(base(first)))
    return null;
  let errexit = false;
  let pipefail = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    // Single letters after one dash, as in `-euo pipefail -c`.
    if (!/^-[A-Za-z]+$/.test(a)) continue;
    if (a.includes('e')) errexit = true;
    if (a.endsWith('o') && rest[i + 1] === 'pipefail') pipefail = true;
    if (a.endsWith('o') && rest[i + 1] === 'errexit') errexit = true;
    if (a.endsWith('c')) {
      const script = rest[i + 1];
      return script === undefined ? null : { script, errexit, pipefail };
    }
  }
  return null;
}

interface Known {
  /** The command as its words, for a repository command that is one simple command. */
  words: string[] | null;
  shape: string;
  kind: EvidenceCheckKind;
  /** Only these words, and none after them: a goal's command (0.36), which a teammate may have written. */
  exact: boolean;
}
/** Whether a command is one the repository has: its words, and any more behind them unless it is `exact`. */
const isOwn = (k: Known, words: string[]) =>
  k.words !== null &&
  (!k.exact || words.length === k.words.length) &&
  k.words.every((word, i) => words[i] === word);
const shapeOf = (list: Simple[]) =>
  list.map((s) => [...s.words, s.op ?? ''].join('\u0001')).join('\u0002');
/** Options a shell was started with, or has set so far. */
interface Shell {
  errexit: boolean;
  pipefail: boolean;
}
interface Judged {
  kind: EvidenceCheckKind | null;
  /** The exit code of the judged command does not reach whoever ran the line. */
  hidden: boolean;
  /** There is a real command at all. */
  real: boolean;
}
const NOTHING: Judged = { kind: null, hidden: false, real: false };

/** A command without the grammar, the conditions and the `NAME=value` words before it. */
function bare(words: string[]): { words: string[]; condition: boolean } {
  let condition = false;
  let i = 0;
  for (; i < words.length; i++) {
    const w = words[i]!;
    if (CONDITION.has(w)) condition = true;
    else if (!GRAMMAR.has(w) && !ASSIGNMENT.test(w)) break;
  }
  return { words: words.slice(i).filter((w) => w !== OPEN && w !== CLOSE), condition };
}
/** One simple command: is it real, and which kind of check. */
function read(given: string[], known: Known[], depth: number): Judged {
  const start = bare(given);
  let words = start.words;
  let scripts = false;
  // Inside `c8`, `nyc` or `coverage run`: the tests it runs measure coverage.
  let measured = false;
  for (let turn = 0; turn < 8 && words.length; turn++) {
    // The repository's own commands first, the most exact one first: extra arguments are fine.
    const own = known.find((k) => isOwn(k, words));
    if (own)
      return {
        kind: notACheck(base(words[0]!), words.slice(own.words!.length))
          ? null
          : covering(own.kind, measured),
        hidden: start.condition,
        real: true,
      };
    const shell = shellScript(words);
    if (shell) {
      if (depth >= 3) return { kind: null, hidden: start.condition, real: true };
      const inner = judge(shell.script, known, depth + 1, shell);
      return { ...inner, hidden: inner.hidden || start.condition };
    }
    const inside = unwrap(words);
    if (!inside) break;
    words = bare(inside.words).words;
    scripts = inside.scripts;
    measured ||= inside.coverage === true;
  }
  const [first, ...args] = words;
  if (first === undefined) return NOTHING;
  const program = base(first);
  const hidden = start.condition;
  if (scripts && !Object.hasOwn(TOOLS, program))
    return {
      kind: notACheck(program, args) ? null : covering(scriptKind(program), measured),
      hidden,
      real: true,
    };
  if (NOISE.has(program) || (program === 'git' && GIT_READS.has(sub(args, ['-C', '-c']) ?? '')))
    return NOTHING;
  return { kind: covering(toolKind(program, args), measured), hidden, real: true };
}
/** `set -e`, `set -o pipefail`, `set +e`: what a line has switched on by now. */
function setOptions(words: string[], shell: Shell): Shell {
  const now = { ...shell };
  const command = bare(words).words;
  if (command[0] !== 'set') return now;
  let on = true;
  for (const word of command.slice(1)) {
    if (/^[-+][A-Za-z]+$/.test(word)) {
      on = word.startsWith('-');
      if (word.includes('e')) now.errexit = on;
    } else if (word === 'pipefail') now.pipefail = on;
    else if (word === 'errexit') now.errexit = on;
  }
  return now;
}
const exits = (words: string[]) => {
  const [command, code] = bare(words).words;
  return (
    (command === 'exit' || command === 'return') &&
    code !== undefined &&
    (code === '$?' || (/^\d+$/.test(code) && Number(code) !== 0))
  );
};
/** Does what follows the command at `at` hide its exit code? */
function hiddenAfter(list: Simple[], at: number, shell: Shell): boolean {
  let i = at;
  // A program after a pipe gives the exit code, unless the shell was told `pipefail`.
  if (list[i]!.op === '|') {
    if (!shell.pipefail) return true;
    while (list[i]!.op === '|' && i + 1 < list.length) i++;
  }
  // After `&&`, `set -e` no longer ends the line where the check fails.
  let chained = false;
  for (; i < list.length; i++) {
    const op = list[i]!.op;
    const next = list[i + 1];
    if (op === null || next === undefined) return op === '&';
    if (op === '&') return true;
    // `{ pnpm test; } | tail`, `(pnpm lint && pnpm test) | tail`: the whole group is piped.
    if (op === '|' && i > at && list[i]!.words.some((w) => w === CLOSE || w === '}')) {
      if (!shell.pipefail) return true;
    } else if (op === '&&') chained = true;
    else if (op === '||') {
      // `|| exit 1` hands a failure on; `|| true` and `|| echo failed` swallow it.
      const group = [OPEN, '{'].includes(next.words[0]!);
      if (!group) {
        if (exits(next.words)) return false;
        if (bare(next.words).words[0] !== 'false') return true;
      } else {
        let end = i + 1;
        while (end + 1 < list.length && !list[end]!.words.some((w) => w === CLOSE || w === '}'))
          end++;
        const last = list
          .slice(i + 1, end + 1)
          .filter((s) => bare(s.words).words.length)
          .at(-1);
        return !(last && exits(last.words));
      }
    } else if (op === ';') {
      // `fi`, `done`, `}`: the end of a group, not a command after it.
      if (!bare(next.words).words.length) continue;
      if (exits(next.words) && bare(next.words).words[1] === '$?') return false;
      return !(shell.errexit && !chained);
    }
  }
  return false;
}
function judge(command: string, known: Known[], depth: number, started: Shell): Judged {
  const list = simples(command);
  const whole = known.find((k) => k.shape === shapeOf(list));
  if (whole) return { kind: whole.kind, hidden: false, real: true };
  const reads = list.map((s) => read(s.words, known, depth));
  let at = reads.length - 1;
  while (at >= 0 && !reads[at]!.real) at--;
  if (at < 0) return NOTHING;
  let shell = started;
  let before = startOf(null);
  for (let i = 0; i < at; i++) {
    shell = setOptions(list[i]!.words, shell);
    before = after(list[i]!, i > 0 ? list[i - 1]!.op : null, before);
  }
  // As `every` reads it (0.33): run elsewhere, after an `exit 0`, or maybe not at all.
  const unsure =
    before.tainted ||
    awayByOption(list[at]!.words, before) ||
    inBodies(list)[at]! ||
    afterOr(list, at);
  return {
    kind: reads[at]!.kind,
    hidden: reads[at]!.hidden || unsure || hiddenAfter(list, at, shell),
    real: true,
  };
}

/**
 * What a line's one exit code says about one of its checks.
 * - 'both': 0 is a pass, anything else a failure.
 * - 'pass': 0 is a pass. Anything else may be another command's failure, so it says nothing.
 * - 'fail': the shell hides its result, so 0 says nothing. A failure of the line still counts.
 * - 'nothing': the shell hides its result, whatever the exit code.
 */
export type CheckTells = 'both' | 'pass' | 'fail' | 'nothing';
/** One check in a shell command. */
export interface CommandCheck {
  kind: EvidenceCheckKind;
  /** Its own command, as it was typed: `pnpm lint` in `cd web && pnpm lint && pnpm test`. */
  command: string;
  /** The whole line it ran in, as it was typed (0.33): what is stored and shown. */
  line: string;
  tells: CheckTells;
}
/**
 * Where a line ran (0.33): its folder, and the root of the repository it is in. A check that ran
 * in another folder (`cd /tmp && pnpm test`, `pnpm -C ../other test`) says nothing of this code.
 * Unknown, a line is judged from where it starts: `..`, an absolute path or `~` leave it.
 */
export interface CheckPlace {
  cwd: string | null;
  root: string | null;
}
const saysPass = (tells: CheckTells) => tells === 'both' || tells === 'pass';
const saysFail = (tells: CheckTells) => tells === 'both' || tells === 'fail';
/** What the exit code still says about a check inside a command it says `outer` about. */
function within(outer: CheckTells, inner: CheckTells): CheckTells {
  const pass = saysPass(outer) && saysPass(inner);
  const fail = saysFail(outer) && saysFail(inner);
  return pass ? (fail ? 'both' : 'pass') : fail ? 'fail' : 'nothing';
}
/**
 * A check's result from the exit code of the line it ran in: passed, failed, or unknown with the
 * reason. 'hidden': the shell hid it. 'no-result': the line failed, and not surely this check.
 */
export function readResult(
  tells: CheckTells,
  passed: boolean,
): { ok: boolean | null; why: 'hidden' | 'no-result' | null } {
  if (passed) return saysPass(tells) ? { ok: true, why: null } : { ok: null, why: 'hidden' };
  if (saysFail(tells)) return { ok: false, why: null };
  return { ok: null, why: tells === 'pass' ? 'no-result' : 'hidden' };
}
/** A simple command as it was typed, without the shell's own words around it. */
function textOf(simple: Simple, command: string): string {
  const { words, spans } = simple;
  let first = 0;
  while (first < words.length && (GRAMMAR.has(words[first]!) || CONDITION.has(words[first]!)))
    first++;
  let last = words.length - 1;
  while (last > first && GRAMMAR.has(words[last]!)) last--;
  return first > last ? '' : command.slice(spans[first]![0], spans[last]![1]);
}
/** The script of `bash -c '…'` behind any wrappers, found as `read` finds it. */
function scriptIn(words: string[], known: Known[]) {
  let now = words;
  for (let turn = 0; turn < 8 && now.length; turn++) {
    if (known.some((k) => isOwn(k, now))) return null;
    const shell = shellScript(now);
    if (shell) return shell;
    const inside = unwrap(now);
    if (!inside) return null;
    now = bare(inside.words).words;
  }
  return null;
}
/** What came before a command on its line, as far as its result is concerned (0.33). */
interface Before {
  /**
   * Something before it can end the line with 0, or change what runs or on which code: `exit 0`,
   * `trap`, a function or `alias`, `git stash`, `checkout`, `switch`, `restore`, `worktree`, a
   * `cd` or `pushd` out of the repository, `popd`.
   */
  tainted: boolean;
  /** The folder it runs in: absolute, the repository's root at `root` or below. */
  dir: string;
  root: string;
}
/** Where a line starts, when nothing is known: a place no absolute path is in. */
const NOWHERE = '/\u0000';
function startOf(place: CheckPlace | null | undefined): Before {
  const absolute = (p: string | null | undefined) => (p && p.startsWith('/') ? p : null);
  const cwd = absolute(place?.cwd);
  const given = absolute(place?.root);
  // A root the folder is not in, as written (a link on the way): the folder is all that is known.
  const root = (given && (!cwd || inside(cwd, given)) ? given : cwd) ?? NOWHERE;
  return { tainted: false, dir: cwd ?? root, root };
}
/** `to` from `from`, as the shell would reach it: `.` and `..` read, no link followed. */
function resolved(from: string, to: string): string {
  const out: string[] = [];
  for (const part of (to.startsWith('/') ? to : `${from}/${to}`).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `/${out.join('/')}`;
}
const inside = (dir: string, root: string) =>
  dir === root || dir.startsWith(root.endsWith('/') ? root : `${root}/`);
/**
 * The folder a path names from `dir`, or null when it cannot be told: `~`, `$HOME`, `-`, a glob.
 * `$(git rev-parse --show-toplevel)` is the repository's root.
 */
function folderAt(value: string, before: Before): string | null {
  if (/^\$\(\s*git rev-parse --show-toplevel\s*\)$/.test(value)) return before.root;
  if (!value || /[~$`*?[\]{}]/.test(value[0]!) || /[$`*?]/.test(value) || value === '-')
    return null;
  return resolved(before.dir, value);
}
/** Options that run a tool in another folder, or on another project's files. */
const DIR_OPTIONS = new Set(
  (
    '-C --dir --prefix --cwd --directory --chdir --manifest-path --root --rootdir --rootDir ' +
    '--project --workdir --working-directory'
  ).split(' '),
);
/** Does the command name a folder outside the repository with one of `DIR_OPTIONS`? */
function awayByOption(words: string[], before: Before): boolean {
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const eq = word.indexOf('=');
    let value: string | undefined;
    if (word.startsWith('--') && eq > 0 && DIR_OPTIONS.has(word.slice(0, eq)))
      value = word.slice(eq + 1);
    else if (DIR_OPTIONS.has(word)) value = words[i + 1];
    else if (/^-C./.test(word)) value = word.slice(2);
    if (value === undefined) continue;
    const at = folderAt(value, before);
    if (at === null || !inside(at, before.root)) return true;
  }
  return false;
}
/** `git` commands that put other code in the working tree, or run in another one. */
const GIT_MOVES = new Set(['stash', 'checkout', 'switch', 'restore', 'worktree']);
/** A function defined here: `pnpm() { :; }`, `pnpm () …`, `function pnpm { … }`. */
const defines = (words: string[]) =>
  words[0] === 'function' ||
  words.some(
    (w, i) => words[i + 1] === CLOSE && (w.endsWith('(') ? w.length > 1 : w === OPEN && i > 0),
  );
/** What a simple command does to the commands after it on its line. */
function after(simple: Simple, previous: Op | null, before: Before): Before {
  if (before.tainted) return before;
  const taint = { ...before, tainted: true };
  if (defines(simple.words)) return taint;
  const words = bare(simple.words).words;
  const [first, ...args] = words;
  if (first === undefined) return before;
  switch (base(first)) {
    case 'exit':
    case 'return': {
      // `|| exit 1` hands a failure on: only an exit that may be 0 ends a line as a pass.
      const code = args[0];
      const failing =
        code !== undefined &&
        ((/^\d+$/.test(code) && Number(code) !== 0) || (code === '$?' && previous === '||'));
      return failing ? before : taint;
    }
    case 'trap':
    case 'alias':
    case 'popd':
      return taint;
    case 'cd':
    case 'pushd': {
      const value = args.filter((a) => !/^-[LPe@]+$/.test(a) && a !== '--')[0];
      const at = value === undefined ? null : folderAt(value, before);
      return at === null || !inside(at, before.root) ? taint : { ...before, dir: at };
    }
    case 'git': {
      const command = sub(args, ['-C', '-c']);
      const rest = afterOptions(args, ['-C', '-c']).slice(1);
      if (command === 'stash' && ['list', 'show'].includes(rest[0] ?? '')) return before;
      return command !== undefined && GIT_MOVES.has(command) ? taint : before;
    }
    default:
      return before;
  }
}
/**
 * Which simple commands are in the body of an `if`, a loop or a `case`: they may not run at all,
 * and the line still ends with 0 (`if false; then pnpm test; fi`).
 */
function inBodies(list: Simple[]): boolean[] {
  const open: ('condition' | 'body')[] = [];
  return list.map((simple) => {
    for (const word of simple.words) {
      if (['if', 'while', 'until', 'for', 'select'].includes(word)) open.push('condition');
      else if (word === 'case') open.push('body');
      else if (['then', 'do', 'else'].includes(word)) {
        if (open.length) open[open.length - 1] = 'body';
      } else if (word === 'elif') {
        if (open.length) open[open.length - 1] = 'condition';
      } else if (['fi', 'done', 'esac'].includes(word)) open.pop();
      else if (!['!', '{', '}', OPEN, CLOSE].includes(word)) break;
    }
    return open.includes('body');
  });
}
/**
 * Whether a command may not have run though the line ended with 0: it is right of `||`
 * (`true || pnpm test`), alone or at the start of a pipe.
 */
function afterOr(list: Simple[], at: number): boolean {
  let start = at;
  while (start > 0 && list[start - 1]!.op === '|') start--;
  return start > 0 && list[start - 1]!.op === '||';
}

/**
 * Every check in a line. A check whose failure reaches the exit code is "open": `&&` chains,
 * the last command, `set -e`. With one open check that is also the line's last real command,
 * the exit code is that check's own. With more, 0 still means each passed; a failure could be
 * any of them. A hidden check is judged by the exit code only when it is the last real command
 * and no open check could have failed instead. `real`: how many commands do something at all.
 */
interface Part extends Omit<CommandCheck, 'line'> {
  /** The folder it ran in. */
  dir: string;
}
function every(
  command: string,
  known: Known[],
  depth: number,
  started: Shell,
  begin: Before,
): { real: number; checks: Part[] } {
  const list = simples(command);
  const whole = known.find((k) => k.shape === shapeOf(list));
  if (whole)
    return {
      real: 1,
      checks: [
        {
          kind: whole.kind,
          command: command.trim(),
          tells: begin.tainted ? 'nothing' : 'both',
          dir: begin.dir,
        },
      ],
    };
  const bodies = inBodies(list);
  // What came before each command on the line, and whether it ran elsewhere (0.33).
  let before = begin;
  const parts = list.map((simple, i) => {
    const here = before;
    before = after(simple, i > 0 ? list[i - 1]!.op : null, before);
    const away = here.tainted || awayByOption(simple.words, here);
    const unsure = bodies[i]! || afterOr(list, i);
    const start = bare(simple.words);
    const shell = scriptIn(start.words, known);
    if (shell) {
      const inner =
        depth >= 3
          ? { real: 1, checks: [] }
          : every(shell.script, known, depth + 1, shell, { ...here, tainted: away });
      return { ...inner, hidden: start.condition, away: false, unsure };
    }
    const one = read(simple.words, known, depth);
    const text = one.kind ? textOf(simple, command) : '';
    const checks: Part[] =
      one.kind && text ? [{ kind: one.kind, command: text, tells: 'both', dir: here.dir }] : [];
    return { real: Number(one.real), hidden: one.hidden, checks, away, unsure };
  });
  let last = parts.length - 1;
  while (last >= 0 && !parts[last]!.real) last--;
  if (last < 0) return { real: 0, checks: [] };
  let shell = started;
  const hidden = parts.map((part, i) => {
    const is = part.hidden || hiddenAfter(list, i, shell);
    shell = setOptions(list[i]!.words, shell);
    return is;
  });
  const open = parts.map((part, i) =>
    hidden[i] ? 0 : part.checks.filter((c) => saysPass(c.tells)).length,
  );
  const total = open.reduce((sum, n) => sum + n, 0);
  const checks = parts.flatMap((part, i) => {
    const outer: CheckTells = hidden[i]
      ? i === last && total === 0
        ? 'fail'
        : 'nothing'
      : i === last && total === open[i]
        ? 'both'
        : 'pass';
    // Ran elsewhere, or after something that can end the line with 0: its result is unknown.
    // Maybe not run at all: a 0 says nothing of it, a failure still does.
    const tells: CheckTells = part.away ? 'nothing' : part.unsure ? within(outer, 'fail') : outer;
    return part.checks.map((c) => ({ ...c, tells: within(tells, c.tells) }));
  });
  return { real: parts.reduce((sum, part) => sum + part.real, 0), checks };
}

/**
 * A goal's command without MyPi's own helper around it: `pnpm test` for
 * `node .mypi/research/test-time/time.mjs -- pnpm test`. Any other command comes back as it is.
 */
export function plainCommand(command: string): string {
  const match = /^\s*node\s+(\S+)\s+--\s+(.+)$/s.exec(command);
  return match && HELPER.test(match[1]!) ? match[2]!.trim() : command.trim();
}
/** The kind of check each candidate of `detectGoals` measures. */
const CANDIDATES: Record<string, EvidenceCheckKind> = {
  bench: 'bench',
  'bench-time': 'bench',
  'bench-ops': 'bench',
  lint: 'lint',
  coverage: 'coverage',
};
function repoCommands(detected: RepoGoals | null | undefined) {
  /** `typed`: the command a person would type for it; '' when MyPi only knows its own. */
  const found: { command: string; kind: EvidenceCheckKind; typed: string; exact?: true }[] = [];
  const add = (command: string, kind: EvidenceCheckKind, own?: string | null) => {
    const text = plainCommand(command);
    if (text && !found.some((f) => f.command === text))
      found.push({ command: text, kind, typed: own === undefined ? text : (own ?? '') });
  };
  if (!detected) return found;
  if (detected.test) add(detected.test, 'test');
  for (const candidate of detected.candidates) {
    const kind = CANDIDATES[candidate.name];
    const command = /^# Metric\ncommand: (.+)$/m.exec(candidate.text)?.[1];
    const own = detected.own;
    if (kind && command)
      add(
        command,
        kind,
        own && Object.hasOwn(own, candidate.name) ? own[candidate.name] : undefined,
      );
  }
  // Last, and word for word: a goal says `make`, and `make deploy` is no check of anybody's for that.
  for (const command of detected.board ?? []) {
    const text = plainCommand(command);
    if (text && !found.some((f) => f.command === text))
      found.push({ command: text, kind: 'test', typed: text, exact: true });
  }
  return found;
}
/**
 * The checks a repository has, from `detectGoals`: its tests, then its benchmark, its lint and
 * its coverage when it has them. Evidence lists the ones that did not run as "not checked".
 *
 * Each names a command a person would type: the repository's own script (`pnpm lint`) where
 * MyPi measures in a way of its own (`node_modules/.bin/eslint --format json …`). When the
 * repository has no such script the command is '', and the card says the kind in words.
 */
export function repoChecks(
  detected: RepoGoals | null | undefined,
): { kind: EvidenceCheckKind; command: string }[] {
  return repoCommands(detected).map(({ kind, typed }) => ({ kind, command: typed }));
}
function knownOf(detected: RepoGoals | null | undefined): Known[] {
  return repoCommands(detected)
    .map(({ command, kind, exact }) => {
      const list = simples(command);
      return {
        words: list.length === 1 ? bare(list[0]!.words).words : null,
        shape: shapeOf(list),
        kind,
        exact: !!exact,
      };
    })
    .sort((a, b) => (b.words?.length ?? 0) - (a.words?.length ?? 0));
}
/** Two commands are the same when the shell reads the same words: spaces and quotes aside. */
export function sameCommand(a: string, b: string): boolean {
  return shapeOf(simples(plainCommand(a))) === shapeOf(simples(plainCommand(b)));
}

/**
 * The kind of check a command is, or null when it is not a check (`ls`, `git status`, `cat`).
 * With `detected` it also knows the repository's own commands.
 */
export function checkKind(command: string, detected?: RepoGoals | null): EvidenceCheckKind | null {
  return judge(command, knownOf(detected), 0, { errexit: false, pipefail: false }).kind;
}
/**
 * Every check in a command, in the order they run, each with its kind, its own command and
 * what the line's one exit code says about it (`readResult`). `pnpm test && git push` holds one
 * check, though `checkKind` names none: 0 means the tests passed, and a failure may be the push.
 */
export function checksIn(
  command: string,
  detected?: RepoGoals | null,
  place?: CheckPlace | null,
): CommandCheck[] {
  const line = command.trim();
  return every(
    command,
    knownOf(detected),
    0,
    { errexit: false, pipefail: false },
    startOf(place),
  ).checks.map(({ dir: _, ...check }) => ({ ...check, line }));
}
/** An exit code that a line printed itself: of its simple command `at`. */
export interface PrintedCode {
  at: number;
  code: number;
}
const CODE_WORDS = /\$\?|\$\{\?\}|\$\{PIPESTATUS\[0\]\}/g;
/**
 * The exit codes that a line printed with `echo`, as agents like to: `pnpm test; echo "exit=$?"`, or behind a pipe with
 * `${PIPESTATUS[0]}`. Read from what the line printed, on this computer; of that only the numbers are kept. When the words
 * around a number stand there more or less often than the line has them, nobody can say which is which, and none counts.
 */
export function printedCodes(line: string, printed: string): PrintedCode[] {
  if (!line.includes('$?') && !line.includes('${?}') && !line.includes('PIPESTATUS')) return [];
  const list = simples(line);
  const said = list.flatMap((simple, i) => {
    const words = simple.words.filter((word) => !GRAMMAR.has(word));
    const before = list[i - 1];
    if (words[0] !== 'echo' || !before || before.op !== ';') return [];
    // Between single quotes the shell prints the words as they stand.
    if (simple.spans.some(([from]) => line[from] === "'")) return [];
    const text = words.slice(1).join(' ');
    const codes = text.match(CODE_WORDS) ?? [];
    if (codes.length !== 1) return [];
    let at = i - 1;
    if (codes[0]!.includes('PIPESTATUS')) while (at > 0 && list[at - 1]!.op === '|') at--;
    return [{ at, text: text.replace(codes[0]!, '\u0000') }];
  });
  const lines = printed.split('\n').map((one) => one.trimEnd());
  return said.flatMap(({ at, text }) => {
    const [head = '', tail = ''] = text.split('\u0000');
    const found = lines.flatMap((one) => {
      const middle =
        one.startsWith(head) && one.endsWith(tail)
          ? one.slice(head.length, one.length - tail.length)
          : '';
      return /^\d{1,3}$/.test(middle) ? [Number(middle)] : [];
    });
    const same = said.filter((one) => one.text === text);
    if (found.length !== same.length) return [];
    return [{ at, code: found[same.findIndex((one) => one.at === at)]! }];
  });
}
/** What such a printed code says of one command in the line. The last time it ran there counts. */
function saidOf(line: string, command: string, place: CheckPlace, printed: PrintedCode[]) {
  const list = simples(line);
  const known = knownOf({ test: null, candidates: [], board: [command] });
  const bodies = inBodies(list);
  let before = startOf(place);
  const { root } = before;
  let said: boolean | null = null;
  list.forEach((simple, i) => {
    const here = before;
    before = after(simple, i > 0 ? list[i - 1]!.op : null, before);
    const own = printed.find((one) => one.at === i);
    if (!own || here.tainted || here.dir !== root || awayByOption(simple.words, here)) return;
    if (bodies[i] || afterOr(list, i)) return;
    if (!read(simple.words, known, 0).kind || !sameCommand(textOf(simple, line), command)) return;
    // Not reached when a command before it failed: then the code is that one's.
    let from = i;
    while (from > 0 && list[from - 1]!.op === '&&') from--;
    const alone = list.slice(from, i).every((one) => !read(one.words, known, 0).real);
    if (own.code === 0) said = true;
    else if (alone) said = false;
  });
  return said;
}
/**
 * What the exit code of a line says of one command in it (0.36): passed, failed, or null when it says nothing of it. The
 * command counts only word for word and in the repository's own folder, since that is where a goal's check is tried. A
 * failure is the command's own only when nothing else on the line could have failed: `npm ci && pnpm test`. `printed`: exit
 * codes that the line printed itself, which say it when the line's own does not. `passed`: null when that is not known.
 */
export function resultOf(
  line: string,
  command: string,
  passed: boolean | null,
  place: CheckPlace,
  printed: PrintedCode[] = [],
): boolean | null {
  const said = printed.length ? saidOf(line, command, place, printed) : null;
  if (said !== null || passed === null) return said;
  const begin = startOf(place);
  const { real, checks } = every(
    line,
    knownOf({ test: null, candidates: [], board: [command] }),
    0,
    { errexit: false, pipefail: false },
    begin,
  );
  const results = checks
    .filter((one) => one.dir === begin.root && sameCommand(one.command, command))
    .map((one) => readResult(one.tells, passed).ok);
  if (passed) return results.includes(true) || null;
  return results.includes(false) && real === 1 ? false : null;
}
/**
 * True when the shell would hide the exit code of the command `checkKind` judges: a pipe into
 * another program without `set -o pipefail` (`| tail`, `2>&1 | tee log`), `|| true`, a command
 * after `;` (`; echo done`), `&`, or `if` and `!` before it. `&&` chains do not hide it.
 */
export function hidesResult(command: string): boolean {
  return judge(command, [], 0, { errexit: false, pipefail: false }).hidden;
}
