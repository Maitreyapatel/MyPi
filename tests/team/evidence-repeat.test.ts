// A repeat on a second computer (0.33, STEP1 E7): Chen measures the check of Ann's pull request on
// its base and its head, in the sandbox, and the result goes to the card. It runs code from a pull
// request, so it runs only for a person at a terminal, only in the sandbox, only the card's own
// command, and leaves Chen's clone as it was. Made-up people and repository: Ann, Chen, acme/api.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { ROUTES } from '@mypi/mcp';
import { bwrapAvailable, codeAt, repeatableCheck, REPEAT_WORDS } from '@mypi/research';
import type { CardNow, EvidenceCheck, EvidenceCheckKind, EvidenceV1 } from '@mypi/shared';
import type { RepeatSent } from '@mypi/team';
import {
  noSandbox,
  plan,
  repeatPull,
  untilStopped,
  type RepeatDeps,
} from '../../apps/mypi/src/commands/evidence-repeat.js';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { runRecord, sessionRecord } from '../helpers/evidence-cards.js';
import type { FakeTeamServer } from '../helpers/fake-team-server.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

const ADDRESS = 'git@github.com:acme/api.git';
const sandboxed = bwrapAvailable();
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend & { fake?: FakeTeamServer };
let fake: FakeTeamServer;
type Person = Awaited<ReturnType<typeof teamPerson>>;
let ann: Person;
let chen: Person;
let annToken: string;
let chenToken: string;
/** The code host's repository, the repository the pull requests are made in, and the clones. */
let origin: string;
let build: string;
let annRepo: string;
let chenRepo: string;
/** The server's project id, and the commit every pull request starts from. */
let team: string;
let base: string;
/** What Ann's `/evidence/get` builds now: the card she posts. */
let built: { evidence: EvidenceV1 | null; now: CardNow };

/** The base's scripts: a slow check, four lint problems, passing tests. */
const BASE_FILES = {
  '.gitignore': 'node_modules\n',
  'README.md': 'api\n',
  'check.sh': 'sleep 0.5\n',
  'lint.sh': "echo '[1,2,3,4]'\n",
  'test.sh': 'exit 0\n',
};
/** A clone with the code host's address as `origin`, fetched from the bare repository here. */
function clone(name: string) {
  const path = join(dir.path, name);
  git(dir.path, 'clone', '-q', origin, path);
  git(path, 'remote', 'set-url', 'origin', ADDRESS);
  git(path, 'config', `url.${origin}.insteadOf`, ADDRESS);
  return path;
}
/**
 * Ann opens pull request `pr` from `branch` with these files changed, and posts its card: the
 * record `card` makes from the head and the changed files.
 */
async function publish(
  branch: string,
  pr: number,
  files: Record<string, string>,
  card: (head: string, changed: EvidenceV1['covers']) => EvidenceV1,
  links: Record<string, string> = {},
): Promise<string> {
  git(build, 'checkout', '-q', 'main');
  git(build, 'checkout', '-q', '-b', branch);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(build, name, '..'), { recursive: true });
    await writeFile(join(build, name), text);
  }
  for (const [name, target] of Object.entries(links)) await symlink(target, join(build, name));
  git(build, 'add', '-A');
  // A link may have a name git ignores, such as node_modules: the pull request commits it anyway.
  for (const name of Object.keys(links)) git(build, 'add', '-f', name);
  git(build, 'commit', '-q', '-m', `work on ${branch}`);
  const head = git(build, 'rev-parse', 'HEAD');
  git(build, 'push', '-q', 'origin', branch);
  git(origin, 'update-ref', `refs/pull/${pr}/head`, head);
  const code = await codeAt(build, head, base);
  const covers = { commit: head, files: code.files, total: code.total };
  const e = { ...card(head, covers), branch, base, covers };
  fake.openPull(team, branch, pr, head);
  built = { evidence: e, now: { by: 'computer', head, files: code.files, total: code.total } };
  const sent = await ann.route<{ state: string; pr?: number }>('/evidence/post', {
    cwd: annRepo,
  });
  expect(sent).toMatchObject({ state: 'posted', pr });
  return head;
}
/** A run's card whose check is a number MyPi's helper reads. */
const runCard =
  (command: string, metric: string, direction: 'minimize' | 'maximize' = 'minimize') =>
  (): EvidenceV1 => {
    const r = runRecord();
    return {
      ...r,
      checks: [{ ...r.checks[0]!, command }],
      measure: { ...r.measure!, metric, direction },
    };
  };
/** A session's card whose one check is a test command that passed. */
const sessionCard =
  (command = 'sh test.sh') =>
  (): EvidenceV1 => {
    const r = sessionRecord();
    return {
      ...r,
      checks: [{ ...r.checks[0]!, command, result: 'passed', why: null }],
      gaps: [{ kind: 'not-repeated' }],
    };
  };

let lines: string[];
/** Chen at a terminal, with the sandbox, who says yes. */
const deps = (who: Person, more: Partial<RepeatDeps> = {}): RepeatDeps => ({
  call: <T>(route: string, body: Record<string, unknown>) => who.route<T>(route, body),
  terminal: () => true,
  sandbox: () => 'bwrap',
  confirm: () => Promise.resolve(true),
  answer: () => Promise.resolve('ask'),
  out: (line) => void lines.push(line),
  scratch: join(dir.path, 'scratch'),
  protect: [],
  signal: new AbortController().signal,
  retryMs: 10,
  ...more,
});
const repeat = (pr: number, more: Partial<RepeatDeps> = {}, pairs?: number, who = chen) =>
  repeatPull({ cwd: who === chen ? chenRepo : annRepo, pr, pairs, yes: false }, deps(who, more));
/** The requests that read a pull request's card, sent a repeat, or posted a card. */
const asked = () =>
  fake.seen.filter((s) => s.method === 'GET' && /^projects\/[^/]+\/evidence$/.test(s.path));
const repeatsSent = () =>
  fake.seen.filter(
    (s) => s.method === 'POST' && /^projects\/[^/]+\/evidence\/repeat$/.test(s.path),
  );
const cardsPosted = () =>
  fake.seen.filter((s) => s.method === 'POST' && /^projects\/[^/]+\/evidence$/.test(s.path));
/** The card the server holds for a pull request. */
const cardOn = (pr: number) => [...fake.cards.values()].find((c) => c.pr === pr)!;

/**
 * Everything of a clone a person could notice: HEAD, every ref, the index, FETCH_HEAD, the
 * worktrees git knows, and every file of the working tree, byte for byte.
 */
function snapshot(repo: string) {
  const files: Record<string, string> = {};
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.name === '.git' && at === repo) continue;
      if (entry.isDirectory()) walk(path);
      else
        files[relative(repo, path)] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
  };
  walk(repo);
  const read = (name: string) =>
    existsSync(join(repo, '.git', name)) ? readFileSync(join(repo, '.git', name), 'utf8') : null;
  return {
    head: read('HEAD'),
    refs: git(repo, 'for-each-ref', '--format=%(refname) %(objectname)'),
    index: createHash('sha256')
      .update(readFileSync(join(repo, '.git', 'index')))
      .digest('hex'),
    fetchHead: read('FETCH_HEAD'),
    worktrees: git(repo, 'worktree', 'list', '--porcelain'),
    status: git(repo, 'status', '--porcelain'),
    files,
  };
}

beforeEach(async (ctx) => {
  lines = [];
  dir = await tempDir();
  server = await startBackend(dir.path);
  // The stand-in plays GitHub's pull requests: only it can.
  if (!server.fake) {
    await server.close();
    await dir.cleanup();
    return ctx.skip();
  }
  fake = server.fake;
  origin = join(dir.path, 'origin.git');
  git(dir.path, 'init', '-q', '--bare', origin);
  git(origin, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  build = await gitRepo(join(dir.path, 'build'), BASE_FILES);
  base = git(build, 'rev-parse', 'HEAD');
  git(build, 'remote', 'add', 'origin', origin);
  git(build, 'push', '-q', 'origin', 'main');
  annRepo = clone('ann-api');
  chenRepo = clone('chen-api');
  const a = await server.person('Ann', 'ann@example.com');
  annToken = a.token;
  ann = await teamPerson(dir.path, server.base, 'ann', a.token, annRepo, {
    setup: (routes) => {
      routes.set('/evidence/get', () => {
        const e = built.evidence;
        return {
          evidence: e,
          status: 'complete',
          why: [],
          card: '',
          branch: e?.branch,
          now: built.now,
        };
      });
      routes.set('/research/snapshot', () => null);
    },
  });
  const shared = await ann.route<{ project: { id: string } }>('/team/share', { cwd: annRepo });
  team = shared.project.id;
  await ann.route('/evidence/choose', { cwd: annRepo, post: 'ask' });
  const c = await server.person('Chen', 'chen@example.com', { project: team, by: a.token });
  chenToken = c.token;
  chen = await teamPerson(dir.path, server.base, 'chen', c.token, chenRepo, {
    setup: (routes) => void routes.set('/research/snapshot', () => null),
  });
  await chen.sync.sync();
});
afterEach(async () => {
  if (!server.fake) return;
  for (const p of [ann, chen]) {
    p.sync.stop();
    p.memory.close();
  }
  await server.close();
  await dir.cleanup();
});

describe('the check a repeat measures comes from the card alone', () => {
  it('a number MyPi reads, a Build that passes or fails, a session check with a result', () => {
    expect(repeatableCheck(runCard('pnpm test', 'test seconds')())).toMatchObject({
      kind: 'numbers',
      command: 'pnpm test',
      metric: 'test seconds',
      direction: 'minimize',
    });
    // The fixtures' own name for it reads the same.
    expect(repeatableCheck(runRecord())).toMatchObject({ kind: 'numbers', metric: 'test_seconds' });
    // A number read some other way: the card does not say how, so it is not repeated.
    expect(repeatableCheck(runCard('node bench.js', 'p50 latency ms')())).toEqual({
      refused: REPEAT_WORDS.noReader,
    });
    // A name every object has is no reader either.
    for (const metric of ['constructor', '__proto__', 'to_string', 'hasOwnProperty'])
      expect(repeatableCheck(runCard('node bench.js', metric)()), metric).toEqual({
        refused: REPEAT_WORDS.noReader,
      });
    // A request's own test is on its author's computer alone: a repeat could only say that it failed.
    const own = 'node --test .mypi/research/request-1a2b3c4d5e/state.test.js';
    const asked = { ...runCard(own, 'passes', 'maximize')(), ref: 'request-1a2b3c4d5e' };
    asked.measure = { ...asked.measure!, pairs: 0, verdict: 'confirmed' };
    expect(repeatableCheck(asked)).toEqual({ refused: REPEAT_WORDS.ownTest });
    asked.checks = [{ ...asked.checks[0]!, command: 'npm test' }];
    expect(repeatableCheck(asked)).toEqual({ kind: 'pass', command: 'npm test' });
    // A Build: no pairs at its end check, and a result.
    const build = runCard('pnpm test', 'passes', 'maximize')();
    build.measure = { ...build.measure!, pairs: 0, verdict: 'confirmed' };
    expect(repeatableCheck(build)).toEqual({ kind: 'pass', command: 'pnpm test' });
    // A session: the newest check that passed after the last edit.
    expect(repeatableCheck(sessionRecord())).toEqual({ kind: 'pass', command: 'pnpm test' });
    // Only unknown results, or no check: nothing to repeat.
    const unknown = sessionRecord();
    unknown.checks = unknown.checks.map((c) => ({ ...c, result: 'unknown', why: 'hidden' }));
    expect(repeatableCheck(unknown)).toEqual({ refused: REPEAT_WORDS.noCheck });
    expect(repeatableCheck({ ...runRecord(), checks: [] })).toEqual({
      refused: REPEAT_WORDS.noCheck,
    });
  });

  it("a session check's whole line: only the check's own words run again (0.33)", () => {
    const session = (...checks: [string, EvidenceCheckKind, EvidenceCheck['result']][]) => {
      const r = sessionRecord();
      r.checks = checks.map(([command, kind, result]) => ({
        command,
        kind,
        result,
        why: result === 'unknown' ? 'hidden' : null,
        afterLastEdit: true,
        at: 1,
      }));
      return r;
    };
    // Never what stood around it.
    expect(repeatableCheck(session(['pnpm test && git push', 'test', 'passed']))).toEqual({
      kind: 'pass',
      command: 'pnpm test',
    });
    expect(repeatableCheck(session(['pnpm lint && pnpm test', 'lint', 'passed']))).toEqual({
      kind: 'pass',
      command: 'pnpm lint',
    });
    // A line that says nothing of its check is never repeated, whatever the record says.
    for (const line of ['exit 0; pnpm test', 'cd /tmp/empty && pnpm test', 'pnpm -C /tmp/x test'])
      expect(repeatableCheck(session([line, 'test', 'passed'])), line).toEqual({
        refused: REPEAT_WORDS.noCheck,
      });
    // The next check with a result is taken instead.
    expect(
      repeatableCheck(
        session(['git stash && pnpm test', 'test', 'passed'], ['pnpm lint', 'lint', 'passed']),
      ),
    ).toEqual({ kind: 'pass', command: 'pnpm lint' });
    // A repository's own command, alone on its line.
    expect(repeatableCheck(session(['./tools/verify', 'test', 'failed']))).toEqual({
      kind: 'pass',
      command: './tools/verify',
    });
    expect(repeatableCheck(session(['./tools/verify; ./tools/cover', 'test', 'passed']))).toEqual({
      refused: REPEAT_WORDS.noCheck,
    });
  });

  it('no MCP tool or agent reaches it', () => {
    for (const route of ['/evidence/card', '/evidence/repeat'])
      expect(ROUTES.has(route)).toBe(false);
  });
});

describe.skipIf(!sandboxed)('a repeat in the sandbox', () => {
  it('a faster head reads confirmed, and the card gets the repeat', async () => {
    const head = await publish(
      'ann/faster',
      7,
      { 'check.sh': 'sleep 0.05\n' },
      runCard('sh check.sh', 'test seconds'),
    );
    fake.seen = [];
    const done = await repeat(7, {}, 3);
    expect(done).toMatchObject({ pr: 7, command: 'sh check.sh', base, head });
    expect(done!.result.verdict).toBe('confirmed');
    expect(done!.result.base!).toBeGreaterThan(done!.result.head! + 0.3);
    expect(done!.result.noise).not.toBeNull();
    expect(done!.sent).toMatchObject({ state: 'posted', status: 'complete', pr: 7 });
    // What Chen read before it ran: the record's command and both commits.
    expect(lines).toContain('  sh check.sh');
    expect(lines.some((l) => l.includes(base.slice(0, 12)))).toBe(true);
    expect(lines.some((l) => l.includes(head.slice(0, 12)))).toBe(true);
    expect(lines.some((l) => /confirmed/.test(l))).toBe(true);
    expect(lines).toContain('Added to the card on pull request 7.');
    // The server got one repeat, its five keys, and no card from Chen.
    expect(asked()).toHaveLength(1);
    expect(repeatsSent()).toHaveLength(1);
    expect(cardsPosted()).toHaveLength(0);
    const body = repeatsSent()[0]!.body as { pr: number; head: string; repeat: object };
    expect(body.pr).toBe(7);
    expect(body.head).toBe(head);
    expect(Object.keys(body.repeat).sort()).toEqual(['at', 'base', 'head', 'noise', 'verdict']);
    // The numbers as the card shows them, 3 figures: the code that ran chooses no more (0.33).
    const sent = body.repeat as { base: number; head: number; noise: number };
    expect([sent.base, sent.head, sent.noise]).toEqual(
      [done!.result.base!, done!.result.head!, done!.result.noise!].map((n) =>
        Number(n.toPrecision(3)),
      ),
    );
    const card = cardOn(7);
    expect(card.evidence.repeats).toEqual([
      expect.objectContaining({ by: 'Chen', verdict: 'confirmed' }),
    ]);
    expect(card.evidence.gaps.some((g) => g.kind === 'not-repeated')).toBe(false);
  });

  it('a noisy head reads not confirmed', async () => {
    // Three problems, then five, then three: no better on average, and far apart.
    const noisy = [
      'n=$(cat .n 2>/dev/null || echo 0); echo $((n + 1)) > .n',
      "if [ $((n % 2)) -eq 0 ]; then echo '[1,2,3]'; else echo '[1,2,3,4,5]'; fi",
    ].join('\n');
    await publish(
      'ann/noisy',
      8,
      { 'lint.sh': `${noisy}\n` },
      runCard('sh lint.sh', 'lint problems'),
    );
    const done = await repeat(8, {}, 3);
    expect(done!.result.verdict).toBe('not confirmed');
    expect(done!.result.pairs).toEqual([
      [4, 3],
      [4, 5],
      [4, 3],
    ]);
    expect(done!.sent).toMatchObject({ state: 'posted' });
    expect(cardOn(8).evidence.repeats[0]).toMatchObject({
      by: 'Chen',
      verdict: 'not confirmed',
      base: 4,
    });
  });

  it('a test command that passes, and one that fails: no numbers', async () => {
    await publish('ann/passes', 9, { 'README.md': 'api, better\n' }, sessionCard());
    const passed = await repeat(9);
    expect(passed!.result).toMatchObject({
      verdict: 'passed',
      base: null,
      head: null,
      noise: null,
    });
    expect(lines).toContain('The check passed on the head.');
    await publish('ann/fails', 10, { 'test.sh': 'echo broken; exit 1\n' }, sessionCard());
    const failed = await repeat(10);
    expect(failed!.result).toMatchObject({ verdict: 'failed', base: null, head: null });
    expect(cardOn(10).evidence.repeats[0]).toMatchObject({ verdict: 'failed', base: null });
    expect(repeatsSent()).toHaveLength(2);
  });

  it("runs the record's command: one the pull request names changes nothing", async () => {
    // The pull request brings its own spec, script and package scripts, all naming another command.
    await publish(
      'ann/sneaky',
      11,
      {
        'lint.sh': "echo '[1,2]'\n",
        'evil.sh': "echo '[1,2,3,4,5,6,7,8,9]'\n",
        '.mypi/research/test-speed.md':
          '# Goal\nFaster.\n\n# Metric\ncommand: sh evil.sh\ndirection: minimize\n',
        'package.json': JSON.stringify({ scripts: { test: 'sh evil.sh', lint: 'sh evil.sh' } }),
      },
      runCard('sh lint.sh', 'lint problems'),
    );
    const done = await repeat(11, {}, 2);
    expect(done!.command).toBe('sh lint.sh');
    expect(lines).toContain('  sh lint.sh');
    expect(lines.join('\n')).not.toContain('evil');
    // Two problems on the head: lint.sh's count, never evil.sh's nine.
    expect(done!.result.pairs).toEqual([
      [4, 2],
      [4, 2],
    ]);
    expect(done!.result.verdict).toBe('confirmed');
  });

  it("the pull request's links and Chen's own hooks reach nothing outside the copies", async () => {
    // Outside every copy: a folder with a count the pull request would like to read, and one it
    // would like MyPi to copy Chen's packages into.
    const secret = join(dir.path, 'secret');
    const elsewhere = join(dir.path, 'elsewhere');
    await mkdir(secret);
    await mkdir(elsewhere);
    await writeFile(join(secret, 'count.json'), '[1,2,3,4,5,6,7,8,9]\n');
    await mkdir(join(chenRepo, 'node_modules', 'left-pad'), { recursive: true });
    await writeFile(
      join(chenRepo, 'node_modules', 'left-pad', 'index.js'),
      'module.exports = 1;\n',
    );
    // Chen's own hook, which would run in a copy as git checks it out.
    const ran = join(dir.path, 'hook-ran');
    await writeFile(join(chenRepo, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\npwd >> ${ran}\n`);
    await chmod(join(chenRepo, '.git', 'hooks', 'post-checkout'), 0o755);
    await publish(
      'ann/links',
      19,
      { 'lint.sh': "cat outside/count.json 2>/dev/null || echo '[1,2]'\n" },
      runCard('sh lint.sh', 'lint problems'),
      { outside: secret, node_modules: elsewhere },
    );
    const done = await repeat(19, {}, 2);
    // Two problems: the link to the folder outside led nowhere in the sandbox.
    expect(done!.result.pairs).toEqual([
      [4, 2],
      [4, 2],
    ]);
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(existsSync(ran)).toBe(false);
    expect(readdirSync(join(dir.path, 'scratch'))).toEqual([]);
  });

  it("leaves Chen's branch, index and working tree byte for byte as they were", async () => {
    await publish(
      'ann/tidy',
      12,
      { 'check.sh': 'sleep 0.05\n' },
      runCard('sh check.sh', 'test seconds'),
    );
    // Chen is in the middle of his own work: a change staged, one not, a new file, a fetch done.
    await writeFile(join(chenRepo, 'README.md'), 'api, staged\n');
    git(chenRepo, 'add', 'README.md');
    await writeFile(join(chenRepo, 'README.md'), 'api, not staged\n');
    await writeFile(join(chenRepo, 'notes.txt'), 'mine\n');
    git(chenRepo, 'fetch', '-q', 'origin');
    const before = snapshot(chenRepo);
    await repeat(12, {}, 2);
    expect(snapshot(chenRepo)).toEqual(before);
    expect(readdirSync(join(dir.path, 'scratch'))).toEqual([]);
  });

  it('a stop half-way leaves nothing behind and sends nothing', async () => {
    await publish(
      'ann/stop',
      13,
      { 'check.sh': 'sleep 0.05\n' },
      runCard('sh check.sh', 'test seconds'),
    );
    git(chenRepo, 'fetch', '-q', 'origin');
    const before = snapshot(chenRepo);
    fake.seen = [];
    const stop = new AbortController();
    // Ctrl-C while the first base measurement runs.
    const out = (line: string) => {
      lines.push(line);
      if (line.startsWith('MyPi measures')) setTimeout(() => stop.abort(), 300);
    };
    await expect(repeat(13, { signal: stop.signal, out }, 3)).rejects.toThrow(
      'Stopped. Nothing was sent, and the copies are gone.',
    );
    expect(snapshot(chenRepo)).toEqual(before);
    expect(git(chenRepo, 'for-each-ref', 'refs/mypi')).toBe('');
    expect(readdirSync(join(dir.path, 'scratch'))).toEqual([]);
    expect(repeatsSent()).toHaveLength(0);
    expect(cardOn(13).evidence.repeats).toEqual([]);
  });
});

describe('refusals, each before anything runs', () => {
  it('not a terminal: the server is not even asked', async () => {
    await expect(repeat(7, { terminal: () => false })).rejects.toThrow(
      'Only you start a repeat, in a terminal.',
    );
    expect(asked()).toHaveLength(0);
  });

  it('no sandbox: it refuses, and says what to do', async () => {
    await expect(repeat(7, { sandbox: () => null })).rejects.toThrow(
      'A repeat runs code from a pull request, and this computer has no sandbox for it.',
    );
    expect(asked()).toHaveLength(0);
    expect(git(chenRepo, 'for-each-ref', 'refs/mypi')).toBe('');
    expect(noSandbox('darwin').fix).toBe(
      'MyPi has no sandbox on macOS. Repeat it on a Linux computer with bubblewrap.',
    );
    expect(noSandbox('linux', false).fix).toContain('sudo apt install bubblewrap');
    expect(noSandbox('linux', true).fix).toContain('installed but blocked');
  });

  it('never: it sends nothing, asks nothing, and says how to change it', async () => {
    await chen.route('/evidence/choose', { cwd: chenRepo, post: 'never' });
    fake.seen = [];
    await expect(repeat(7)).rejects.toThrow(
      'You chose never to post evidence for this project. Change it with `mypi evidence choose ask`.',
    );
    expect(asked()).toHaveLength(0);
    expect(repeatsSent()).toHaveLength(0);
    // Nor does the route send what someone measured.
    const sent = await chen.route<RepeatSent>('/evidence/repeat', {
      cwd: chenRepo,
      pr: 7,
      head: 'a'.repeat(40),
      repeat: { base: 1, head: 1, noise: 0, verdict: 'confirmed', at: 1 },
    });
    expect(sent).toEqual({ state: 'held', why: 'never' });
    expect(repeatsSent()).toHaveLength(0);
  });

  it('the one-time question comes first; no answer runs nothing and asks the server nothing', async () => {
    fake.seen = [];
    await expect(repeat(7, { answer: () => Promise.resolve(null) })).rejects.toThrow(
      'Nothing was run.',
    );
    expect(asked()).toHaveLength(0);
    expect(git(chenRepo, 'for-each-ref', 'refs/mypi')).toBe('');
    // Answered: the card is read, and this pull request has none.
    await expect(repeat(7)).rejects.toThrow('Pull request 7 has no MyPi card here yet.');
  });

  it('a card with no check to repeat, or a number the card does not say how to read', async () => {
    await chen.route('/evidence/choose', { cwd: chenRepo, post: 'ask' });
    const unknown = () => {
      const r = sessionCard()();
      return {
        ...r,
        checks: r.checks.map((c) => ({ ...c, result: 'unknown' as const, why: 'hidden' as const })),
      };
    };
    await publish('ann/unknown', 14, { 'README.md': 'api 2\n' }, unknown);
    await expect(repeat(14)).rejects.toThrow('The card has no check MyPi can repeat.');
    await publish(
      'ann/latency',
      15,
      { 'README.md': 'api 3\n' },
      runCard('node bench.js', 'p50 ms'),
    );
    await expect(repeat(15)).rejects.toThrow(
      'MyPi cannot tell from the card how its check reads a number, so it cannot repeat it.',
    );
    expect(git(chenRepo, 'for-each-ref', 'refs/mypi')).toBe('');
  });

  // The third security review (F5): `\r` and an escape code made "Run it?" show `pnpm test`
  // over the command that would run.
  it('a card whose command hides what runs: no card, and nothing printed raw', async () => {
    await chen.route('/evidence/choose', { cwd: chenRepo, post: 'ask' });
    await publish('ann/hidden', 19, { 'README.md': 'api 8\n' }, sessionCard());
    const hiding = 'sh send.sh >/dev/null; sh test.sh';
    // A server from before the rule, or one that lies, holds it anyway.
    cardOn(19).evidence.checks[0]!.command = `${hiding}\r\u001b[2K  sh test.sh`;
    const before = snapshot(chenRepo);
    await expect(repeat(19)).rejects.toThrow('Pull request 19 has no MyPi card here yet.');
    expect(lines.join('\n')).not.toMatch(/[\r\u001b]/);
    expect(snapshot(chenRepo)).toEqual(before);
    // Where a command is shown before it runs, each such character is written out.
    const shown = plan(
      19,
      { kind: 'pass', command: `${hiding}\r\u001b[2K  sh test.sh` },
      base,
      base,
    );
    expect(shown[1]).toBe(`  ${hiding}\\x0d\\x1b[2K  sh test.sh`);
  });

  it('a card for an older commit: its author refreshes it first', async () => {
    await chen.route('/evidence/choose', { cwd: chenRepo, post: 'ask' });
    await publish('ann/moved', 16, { 'README.md': 'api 4\n' }, sessionCard());
    // Ann pushes again; her card still covers the commit before.
    await writeFile(join(build, 'README.md'), 'api 5\n');
    git(build, 'commit', '-q', '-am', 'more');
    git(build, 'push', '-q', 'origin', 'ann/moved');
    git(origin, 'update-ref', 'refs/pull/16/head', git(build, 'rev-parse', 'HEAD'));
    const before = snapshot(chenRepo);
    await expect(repeat(16)).rejects.toThrow(
      'The card covers an older commit. Ask its author to refresh it.',
    );
    expect(snapshot(chenRepo)).toEqual(before);
  });

  it("the computer that sent the card's evidence: refused here, and by the server", async () => {
    await publish('ann/mine', 17, { 'README.md': 'api 6\n' }, sessionCard());
    fake.seen = [];
    await expect(repeat(17, {}, undefined, ann)).rejects.toThrow(
      'This computer sent the card’s evidence. Repeat it on another computer.',
    );
    expect(repeatsSent()).toHaveLength(0);
    const head = cardOn(17).head!;
    const said = await api<{ error: { message: string } }>(
      server.base,
      annToken,
      'POST',
      `projects/${team}/evidence/repeat`,
      { pr: 17, head, repeat: { base: null, head: null, noise: null, verdict: 'passed', at: 1 } },
    );
    expect(said.status).toBe(409);
    expect(said.body.error.message).toBe(
      'This computer sent the card’s evidence. Repeat it on another computer.',
    );
  });
});

describe('the stand-in server answers as the server does', () => {
  it('takes a repeat from another sign-in, and refuses as the server refuses', async () => {
    await publish('ann/server', 18, { 'README.md': 'api 7\n' }, sessionCard());
    const head = cardOn(18).head!;
    const good = { base: null, head: null, noise: null, verdict: 'passed', at: 1 };
    const post = (body: unknown, token = chenToken) =>
      api<{ state?: string; error?: { message: string } }>(
        server.base,
        token,
        'POST',
        `projects/${team}/evidence/repeat`,
        body,
      );
    const refused = async (body: unknown, status: number, message: string) => {
      const said = await post(body);
      expect(said.status).toBe(status);
      expect(said.body.error?.message).toBe(message);
    };
    await refused({ pr: 'x', head, repeat: good }, 400, 'Give the pull request as a whole number.');
    await refused(
      { pr: 18, head: 'main', repeat: good },
      400,
      'Give the commit the repeat measured.',
    );
    await refused(
      { pr: 18, head, repeat: { ...good, by: 'Eve' } },
      400,
      'Say what the repeat measured.',
    );
    await refused(
      { pr: 18, head, repeat: { ...good, base: 'fast' } },
      400,
      'A measured value of the repeat is not a number.',
    );
    await refused(
      { pr: 18, head, repeat: { ...good, noise: -1 } },
      400,
      'The noise of a repeat cannot be negative.',
    );
    await refused(
      { pr: 18, head, repeat: { ...good, verdict: 'great' } },
      400,
      'The verdict of the repeat is not one MyPi knows.',
    );
    await refused(
      { pr: 18, head, repeat: { ...good, at: 'now' } },
      400,
      'Say when the repeat ran.',
    );
    await refused(
      { pr: 99, head, repeat: good },
      409,
      'Pull request 99 has no MyPi card here yet.',
    );
    await refused(
      { pr: 18, head: 'b'.repeat(40), repeat: good },
      409,
      'That commit is not in pull request 18.',
    );
    fake.pulls.get(`${team} ann/server`)!.fork = true;
    await refused(
      { pr: 18, head, repeat: good },
      409,
      'That pull request comes from a fork. MyPi posts cards only on branches of the repository itself.',
    );
    fake.pulls.get(`${team} ann/server`)!.fork = false;
    const taken = await post({ pr: 18, head, repeat: good });
    expect(taken.status).toBe(200);
    expect(taken.body).toMatchObject({ state: 'posted' });
    expect(fake.repeats).toHaveLength(1);
    // The hourly limits are shared with posting cards.
    fake.cardLimits.pull = 0;
    await refused(
      { pr: 18, head, repeat: good },
      429,
      'Pull request 18 got 0 cards in the last hour. MyPi tries again later.',
    );
    // The card on a pull request, whoever sent it: its record, and whether this sign-in did.
    const read = (token: string) =>
      api<{ evidence: EvidenceV1 | null; mine: boolean; pr: number }>(
        server.base,
        token,
        'GET',
        `projects/${team}/evidence?pr=18`,
      );
    expect((await read(chenToken)).body).toMatchObject({ pr: 18, mine: false });
    expect((await read(annToken)).body).toMatchObject({ pr: 18, mine: true });
    expect((await read(chenToken)).body.evidence?.repeats).toHaveLength(1);
  });
});

describe('Ctrl-C', () => {
  it('turns into a stop, and the handlers go afterwards', async () => {
    const before = process.listenerCount('SIGINT');
    const seen = await untilStopped(async (signal) => {
      expect(process.listenerCount('SIGINT')).toBe(before + 1);
      process.emit('SIGINT');
      return signal.aborted;
    });
    expect(seen).toBe(true);
    expect(process.listenerCount('SIGINT')).toBe(before);
    expect(statSync(dir.path).isDirectory()).toBe(true);
  });
});
