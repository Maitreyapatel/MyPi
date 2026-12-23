// Did a program refuse the way it was called (0.35)? Then what it ran says nothing about the work: an old
// Node with `--test`, a runner with an option of another one. A request may ask for a new option of the
// project's own program, though, and there "unknown option" is the right reason to fail today.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { topText } from './inside.js';

export interface Refused {
  /** The program's name, as the command has it. */
  program: string;
  /** The option it does not know, or null when it only printed how it is used. */
  option: string | null;
}
/** Node says it in one way, whatever the option, and through any script that runs it. */
const NODE = /^(?:\S*[/\\])?node(?:\.exe)?: bad option: (\S+)/m;
/** How the common parsers of options say it, with the option they name. */
const UNKNOWN = [
  /\b(?:unknown|unrecogni[sz]ed|unexpected|invalid|illegal|bad|no such) (?:compiler |cli |command[- ]line )?(?:option|argument|flag|parameter)s?\b[\s:'"`(-]*(?=(\w[\w-]*))/gi,
  /(?:^|\s)-{1,2}(\w[\w-]*): (?:unknown|unrecogni[sz]ed|invalid|illegal) option\b/gi,
  /\bflag provided but not defined: -+(\w[\w-]*)/gi,
];
const USAGE = /^(?:\S+: |error: )?usage\b/i;
/** Programs that run the file they are given: what stands after it goes to that file. */
const RUNS_FILE = /^(?:node|nodejs|deno|bun|tsx|ts-node|python[\d.]*|ruby|perl|php|bash|sh|zsh)$/;
/** Words before the program itself. */
const BEFORE = /^(?:npx|pnpx|bunx|env|time|exec|dlx|\w+=\S*)$/;

type Package = { name?: unknown; bin?: unknown; scripts?: Record<string, unknown> };
function packageOf(copy: string): Package {
  try {
    return JSON.parse(topText(copy, 'package.json')) as Package;
  } catch {
    return {};
  }
}
/** The simple commands of a line, each as its words, with the project's own scripts in their place. */
function commandsOf(line: string, pkg: Package, depth = 0): string[][] {
  return line.split(/&&|\|\||[;|&\n]/).flatMap((part) => {
    const words = (part.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) =>
      w.replace(/^(["'])(.*)\1$/, '$2'),
    );
    const found =
      /^\s*(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?([\w:.-]+)\s*(?:--(?=\s|$))?(.*)$/s.exec(
        part,
      );
    const name = found?.[1] === 't' ? 'test' : found?.[1];
    const script = name === undefined ? undefined : pkg.scripts?.[name];
    return typeof script === 'string' && depth < 4
      ? commandsOf(`${script} ${found![2]}`, pkg, depth + 1)
      : words.length
        ? [words]
        : [];
  });
}
/** The program of a command, and whether it is the project's own, for its words up to an option. */
function programOf(words: string[], copy: string, pkg: Package): { name: string; own: boolean } {
  let at = 0;
  while (at < words.length - 1 && BEFORE.test(words[at]!)) at++;
  if (/^(?:pnpm|yarn|bun|npm)$/.test(words[at] ?? '') && words.length > at + 1) {
    at++;
    while (at < words.length - 1 && BEFORE.test(words[at]!)) at++;
  }
  const path = words[at] ?? '';
  const name = path.split('/').pop()!;
  const inProject = (file: string | undefined) =>
    !!file && !/(?:^|\/)node_modules\//.test(file) && existsSync(join(copy, file));
  const rest = words.slice(at + 1);
  if (path.includes('/') && inProject(path)) return { name, own: true };
  if (name === pkg.name || name === pkg.bin) return { name, own: true };
  if (pkg.bin && typeof pkg.bin === 'object' && Object.hasOwn(pkg.bin, name))
    return { name, own: true };
  if (/^(?:cargo|go|dotnet|swift)$/.test(name)) return { name, own: rest[0] === 'run' };
  if (!RUNS_FILE.test(name)) return { name, own: false };
  const module = rest.indexOf('-m');
  if (/^python/.test(name) && module >= 0) {
    const file = rest[module + 1]?.replace(/\./g, '/');
    const own = !!file && [file, `${file}.py`, `src/${file}`].some(inProject);
    return { name: own ? name : (rest[module + 1] ?? name), own };
  }
  const file = rest.find((word) => !word.startsWith('-'));
  return { name: file?.split('/').pop() ?? name, own: inProject(file) };
}
/** One name for `--no-color` and `noColor`: some parsers write an option anew. */
const plain = (option: string) => option.replace(/-/g, '').toLowerCase();
/** Whether a word of a command is this option: `--reporter=json` is `reporter`, and `-xz` has a `z`. */
const names = (word: string, option: string) =>
  /^-+\w/.test(word) &&
  (plain(word.split('=')[0]!) === plain(option) ||
    (option.length === 1 && /^-[A-Za-z]+$/.test(word) && word.includes(option)));

/**
 * What refused the way it was called, or null. `copy`: where the command ran. An option counts only when
 * it stands in the command itself, before any file of the project: else a test printed those words.
 */
export function refusedCall(command: string, output: string, copy: string): Refused | null {
  const node = NODE.exec(output);
  if (node) return { program: 'node', option: node[1]! };
  const pkg = packageOf(copy);
  const commands = commandsOf(command, pkg);
  for (const [, option] of UNKNOWN.flatMap((words) => [...output.matchAll(words)])) {
    for (const words of commands) {
      const at = words.findIndex((word) => names(word, option!));
      if (at < 1) continue;
      const { name, own } = programOf(words.slice(0, at), copy, pkg);
      if (!own) return { program: name, option: words[at]!.split('=')[0]! };
    }
  }
  // A program that ran something says more than how it is used. npm's own lines stand before it.
  const first = output.split('\n').find((line) => line.trim() && !/^> /.test(line));
  const last = commands.at(-1);
  if (!first || !USAGE.test(first.trim()) || !last) return null;
  const { name, own } = programOf(last, copy, pkg);
  return own ? null : { program: name, option: null };
}
