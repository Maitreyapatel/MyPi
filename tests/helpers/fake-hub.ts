import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A person's `git` and `gh` as stand-ins (0.35), in `<root>/hub/bin`. `git` is the real one, and every
 * `push` is noted first: where it goes is a folder beside the test, by `url.….insteadOf`. `gh` keeps pull
 * requests in a file and never reaches GitHub. Every call of either is noted whole, as it arrived.
 */
export interface HubState {
  /** What `gh` does: `out` signed out, `silent` says no address, or it fails with these words. */
  gh?: 'ok' | 'out' | 'silent' | { code: number; says: string };
  /** `git push` ends with this instead. */
  push?: { code: number; says: string } | null;
}
export interface HubCall {
  program: 'git' | 'gh';
  args: string[];
}
export function fakeHub(root: string, repo = 'github.com/acme/api') {
  const home = join(root, 'hub');
  const bin = join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  const [state, log, pulls] = ['state.json', 'calls.jsonl', 'pulls.json'].map((f) => join(home, f));
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const head = (program: string) => `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const read = (file, or) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return or; } };
const state = read(${JSON.stringify(state)}, {});
const note = () => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ program: '${program}', args }) + '\\n');
const say = (code, text) => { process.stderr.write(text + '\\n'); process.exit(code); };
`;
  const program = (name: string, body: string, as = name) => {
    writeFileSync(join(bin, name), `${head(as)}${body}`);
    chmodSync(join(bin, name), 0o755);
  };
  // Only a push goes through the stand-in: the hundred other calls of a run stay fast.
  program(
    'git-push',
    `note();
if (state.push) say(state.push.code, state.push.says);
const { status } = require('node:child_process').spawnSync(${JSON.stringify(real)}, args, { stdio: 'inherit' });
process.exit(status ?? 1);
`,
    'git',
  );
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh\nfor a in "$@"; do [ "$a" = push ] && exec '${join(bin, 'git-push')}' "$@"; done\nexec '${real}' "$@"\n`,
  );
  chmodSync(join(bin, 'git'), 0o755);
  program(
    'gh',
    `note();
const gh = state.gh ?? 'ok';
if (gh === 'out') say(args[0] === 'auth' ? 1 : 4, 'You are not logged into any GitHub hosts. To get started with GitHub CLI, please run:  gh auth login');
if (args[0] === 'auth') process.exit(0);
if (typeof gh === 'object') say(gh.code, gh.says);
const of = (flag) => args[args.indexOf(flag) + 1];
const all = read(${JSON.stringify(pulls)}, []);
if (args[0] === 'pr' && args[1] === 'create') {
  const found = all.find((p) => p.head === of('--head'));
  if (found) say(1, 'a pull request for branch "' + found.head + '" into branch "main" already exists:\\n' + found.url);
  const url = 'https://${repo}/pull/' + (all.length + 7);
  all.push({ url, head: of('--head'), title: of('--title'), body: of('--body'), args });
  fs.writeFileSync(${JSON.stringify(pulls)}, JSON.stringify(all));
  if (gh !== 'silent') process.stdout.write(url + '\\n');
} else if (args[0] === 'pr' && args[1] === 'view') {
  const found = all.find((p) => p.head === args[2]);
  if (!found) say(1, 'no pull requests found');
  process.stdout.write(JSON.stringify({ url: found.url }) + '\\n');
} else say(2, 'The stand-in gh knows only auth status, pr create and pr view.');
`,
  );
  const lines = <T>(file: string): T[] =>
    existsSync(file)
      ? readFileSync(file, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as T)
      : [];
  return {
    bin,
    /** Put them before the real ones for this process, and back. */
    use() {
      const { PATH } = process.env;
      process.env.PATH = `${bin}:${PATH}`;
      return () => void (process.env.PATH = PATH);
    },
    set: (next: HubState) => writeFileSync(state!, JSON.stringify(next)),
    calls: () => lines<HubCall>(log!),
    /** The calls that change something: each push, and each pull request made. */
    changes: () =>
      lines<HubCall>(log!).filter(
        (c) => c.program === 'git' || c.args.slice(0, 2).join(' ') === 'pr create',
      ),
    pulls: () =>
      existsSync(pulls!)
        ? (JSON.parse(readFileSync(pulls!, 'utf8')) as {
            url: string;
            head: string;
            title: string;
            body: string;
            args: string[];
          }[])
        : [],
  };
}
export type FakeHub = ReturnType<typeof fakeHub>;
