import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { topText } from './inside.js';

/**
 * A native package the tests could not load (0.32). npm skips an optional native package, such as
 * rolldown's `@rolldown/binding-linux-x64-gnu`, when this Node is outside the range the package
 * that wants it names in `engines.node`. Running `npm install` again then changes nothing, so
 * MyPi says which Node it needs instead.
 */
export interface NativeProblem {
  message: string;
  fix: string;
}
/** A system and a processor in a package's name: `linux-x64`, `darwin-arm64`, `win32-x64`. */
const PLATFORM =
  /(?:^|[-/.])(?:linux|darwin|win32|freebsd|openbsd|android|openharmony|sunos|aix)-(?:x64|arm64|arm|ia32|ppc64|s390x|riscv64|loong64|wasm32)(?:\b|$)/;
/**
 * The native module a failed test run could not load: a package built for one system
 * (`@rolldown/binding-linux-x64-gnu`, `@esbuild/linux-x64`), else a `.node` file. Null: none.
 */
export function nativeModule(output: string): string | null {
  const named = [...output.matchAll(/Cannot find (?:package|module) '([^']+)'/g)].map((m) => m[1]!);
  const file = named.find((name) => name.endsWith('.node'));
  return (
    named.find((name) => !/^[./]/.test(name) && PLATFORM.test(name)) ??
    (file ? file.split('/').pop()! : null)
  );
}

type Version = [number, number, number];
interface Bound {
  v: Version;
  inclusive: boolean;
}
interface Interval {
  min: Bound | null;
  max: Bound | null;
}
const cmp = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const pad = (p: number[]): Version => [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0];
/** The version just past a partial one: 20 → 21.0.0, 20.1 → 20.2.0. */
const past = (p: number[]): Version => {
  const next = [...p];
  next[next.length - 1]! += 1;
  return pad(next);
};
/** `20`, `v20.1`, `20.x`, `*`: the numbers given, up to the first wildcard. Null: not a version. */
function partial(text: string): number[] | null {
  const core = text.replace(/^v/, '').replace(/[-+].*$/, '');
  if (core === '' || core === '*' || /^[xX]$/.test(core)) return [];
  const parts = core.split('.');
  if (parts.length > 3) return null;
  const numbers: number[] = [];
  for (const part of parts) {
    if (/^[xX*]$/.test(part)) break;
    if (!/^\d+$/.test(part)) return null;
    numbers.push(Number(part));
  }
  return numbers;
}
const tighter = (a: Bound | null, b: Bound, low: boolean): Bound => {
  if (!a) return b;
  const d = cmp(a.v, b.v);
  if (d === 0) return a.inclusive ? b : a;
  return low === d > 0 ? a : b;
};
/** One comparator (`>=20.19.0`, `^20`, `~1.2`, `20.x`) as an interval. Null: not understood. */
function comparator(op: string, p: number[]): Interval | null {
  const at = (v: Version, inclusive = true): Bound => ({ v, inclusive });
  const exact = p.length === 3;
  switch (op) {
    case '':
    case '=':
      if (!p.length) return { min: null, max: null };
      return { min: at(pad(p)), max: exact ? at(pad(p)) : at(past(p), false) };
    case '>=':
      return { min: p.length ? at(pad(p)) : null, max: null };
    case '>':
      if (!p.length) return null;
      return { min: exact ? at(pad(p), false) : at(past(p)), max: null };
    case '<':
      if (!p.length) return null;
      return { min: null, max: at(pad(p), false) };
    case '<=':
      if (!p.length) return { min: null, max: null };
      return { min: null, max: exact ? at(pad(p)) : at(past(p), false) };
    case '^': {
      if (!p.length) return { min: null, max: null };
      const first = p.findIndex((n) => n > 0);
      const upto = first === -1 ? p.length - 1 : first;
      return { min: at(pad(p)), max: at(past(p.slice(0, upto + 1)), false) };
    }
    case '~':
    case '~>':
      if (!p.length) return { min: null, max: null };
      return { min: at(pad(p)), max: at(past(p.slice(0, Math.min(2, p.length))), false) };
    default:
      return null;
  }
}
/** A range as `engines.node` says it (`^20.19.0 || >=22.12.0`), as intervals. Null: not understood. */
export function nodeRange(range: string): Interval[] | null {
  const alternatives: Interval[] = [];
  for (const alternative of range.split('||')) {
    const text = alternative.trim().replace(/(>=|<=|~>|>|<|=|\^|~)\s+/g, '$1');
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(text);
    const parts = hyphen ? [`>=${hyphen[1]}`, `<=${hyphen[2]}`] : text.split(/\s+/).filter(Boolean);
    let interval: Interval = { min: null, max: null };
    for (const part of parts.length ? parts : ['*']) {
      const m = /^(>=|<=|~>|>|<|=|\^|~)?(.*)$/.exec(part)!;
      const p = partial(m[2]!);
      const one = p && comparator(m[1] ?? '', p);
      if (!one) return null;
      interval = {
        min: one.min ? tighter(interval.min, one.min, true) : interval.min,
        max: one.max ? tighter(interval.max, one.max, false) : interval.max,
      };
    }
    alternatives.push(interval);
  }
  return alternatives;
}
/** Whether a Node version fits a range: `fits`, or why not. Null: the range is not understood. */
export function nodeFits(version: string, range: string): 'fits' | 'older' | 'newer' | null {
  const v = partial(version);
  const intervals = nodeRange(range);
  if (!v || v.length < 3 || !intervals) return null;
  const node = pad(v);
  const above = (b: Bound | null) => !b || cmp(node, b.v) > 0 || (b.inclusive && !cmp(node, b.v));
  const below = (b: Bound | null) => !b || cmp(node, b.v) < 0 || (b.inclusive && !cmp(node, b.v));
  if (intervals.some((i) => above(i.min) && below(i.max))) return 'fits';
  return intervals.some((i) => !above(i.min)) ? 'older' : 'newer';
}

interface Pkg {
  name?: string;
  engines?: { node?: unknown };
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}
const readPkg = (dir: string): Pkg | null => {
  try {
    return JSON.parse(topText(dir, 'package.json')) as Pkg;
  } catch {
    return null;
  }
};
/** The installed packages, scoped ones too: `node_modules/x`, `node_modules/@s/x`. */
function packageDirs(modules: string): string[] {
  const list = (dir: string) => {
    try {
      return readdirSync(dir, { withFileTypes: true }).filter(
        (e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith('.'),
      );
    } catch {
      return [];
    }
  };
  return list(modules).flatMap((e) =>
    e.name.startsWith('@')
      ? list(join(modules, e.name)).map((s) => join(modules, e.name, s.name))
      : [join(modules, e.name)],
  );
}
/**
 * The package that wants the native module: the installed one that lists it as a dependency,
 * else the one the require stack after the error names (in the repository, or in its copy).
 */
function dependent(
  repo: string,
  binding: string,
  output: string,
  copy?: string,
): { name: string; pkg: Pkg } | null {
  if (!binding.endsWith('.node'))
    for (const dir of packageDirs(join(repo, 'node_modules'))) {
      const pkg = readPkg(dir);
      if (pkg && (pkg.optionalDependencies?.[binding] ?? pkg.dependencies?.[binding]))
        return { name: pkg.name ?? dir.split('/').pop()!, pkg };
    }
  const from = output.search(
    new RegExp(`Cannot find (?:package|module) '[^']*${literal(binding)}'`),
  );
  const stack = /Require stack:\s*\n\s*-\s*(?:file:\/\/)?(\S+)/.exec(
    output.slice(Math.max(0, from)),
  );
  const dir = stack && /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(stack[1]!)?.[1];
  if (!dir) return null;
  const inRepo = copy && dir.startsWith(`${copy}/`) ? join(repo, dir.slice(copy.length + 1)) : dir;
  for (const where of [dir, inRepo]) {
    const pkg = existsSync(where) ? readPkg(where) : null;
    if (pkg) return { name: pkg.name ?? where.split('/').pop()!, pkg };
  }
  return null;
}
/** Text matched as it is in a regular expression. */
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What a native module the tests could not load means (0.32): this Node is outside the range the
 * package that wants it names, or, when that range is unknown, most likely too old.
 */
export function skippedNative(options: {
  /** The module, as `nativeModule` found it. */
  binding: string;
  output: string;
  repo: string;
  /** The copy the tests ran in: paths in the output point there. */
  copy?: string;
  /** The version of the `node` a run uses, `20.17.0`; null when it could not be asked. */
  node: string | null;
  /** The package manager: `npm`, `pnpm`, `yarn` or `bun`. */
  runner: string;
}): NativeProblem {
  const { binding, node, runner } = options;
  const again = `then run \`${runner} install\` again.`;
  const owner = dependent(options.repo, binding, options.output, options.copy);
  const range = typeof owner?.pkg.engines?.node === 'string' ? owner.pkg.engines.node.trim() : '';
  const fit = node && range ? nodeFits(node, range) : null;
  if (owner && fit === 'older')
    return {
      message: `${runner} skipped \`${binding}\`: this Node (${node}) is older than \`${owner.name}\` needs (${range}).`,
      fix: `Install a newer Node, ${again}`,
    };
  if (owner && fit === 'newer')
    return {
      message: `${runner} skipped \`${binding}\`: this Node (${node}) is newer than \`${owner.name}\` supports (${range}).`,
      fix: `Use a Node in that range, ${again}`,
    };
  if (owner && fit === 'fits')
    return {
      message: `${runner} did not install \`${binding}\`, the native part of \`${owner.name}\`.`,
      fix: `Remove \`node_modules\` and the lockfile, ${again}`,
    };
  return {
    message: `${runner} skipped the native package \`${binding}\`, often because this Node is too old.`,
    fix: `Update Node, ${again}`,
  };
}
