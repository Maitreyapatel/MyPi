// A watch end to end (0.31, ADR 0010): the CLI adds it, the background service starts its worker,
// and the worker measures a real repository commit by commit in clean copies. A harmless commit and
// one that adds only noise stay quiet; a clearly worse one trips, alerts once with the watch's page,
// and "Investigate it" starts an Investigate run with the commits to bisect. "It's fine" clears it.
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { WatchView } from '@mypi/shared';
import { configureAgent, fakeOpenAI, type FakeOpenAI } from '../helpers/fake-openai.js';
import { mypi, piDir, testEnv, type Env } from '../helpers/cli.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// The metric prints the number in value.txt plus a fixed sequence of noise: each copy counts its
// own runs, so the measurements, and so the test, never depend on chance.
const METRIC = `const fs = require('fs');
const n = fs.existsSync('.runs') ? Number(fs.readFileSync('.runs', 'utf8')) : 0;
fs.writeFileSync('.runs', String(n + 1));
const noise = [0, 1, -1, 0.5, -0.5][n % 5];
console.log(JSON.stringify({ latency_ms: Number(fs.readFileSync('value.txt', 'utf8')) + noise }));
`;
const SPEC = `# Goal
Keep the latency low.

# Metric
command: node metric.js
parse: json:latency_ms
direction: minimize

# Scope
editable: value.txt
read-only: metric.js
`;
let dir: Awaited<ReturnType<typeof tempDir>>;
let env: Env;
let repo: string;
let llm: FakeOpenAI;
let ntfy: Server;
const pushes: { title: string; click: string | undefined; body: string }[] = [];
beforeAll(async () => {
  dir = await tempDir('mypi-watch-e2e-');
  // The watchdog looks every half second here; a watch may run every second (tests only).
  env = testEnv(dir.path, { MYPI_WATCHDOG_MS: '500', MYPI_WATCH_FLOOR_MS: '1000' });
  await mkdir(env.HOME, { recursive: true });
  await mkdir(join(dir.path, 'run'), { recursive: true });
  repo = await gitRepo(join(dir.path, 'toy'), {
    'metric.js': METRIC,
    'value.txt': '100\n',
    '.gitignore': '.runs\n',
    '.mypi/research/speed.md': SPEC,
  });
  llm = await fakeOpenAI(() => ({ text: 'Nothing to add.' }));
  ntfy = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += String(chunk)));
    req.on('end', () => {
      pushes.push({ title: String(req.headers.title), click: req.headers.click as string, body });
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => ntfy.listen(0, '127.0.0.1', resolve));
  await mypi(env, repo, 'setup');
  await configureAgent(piDir(env), llm.url);
  const port = (ntfy.address() as { port: number }).port;
  for (const [name, value] of [
    ['ntfy-server', `http://127.0.0.1:${port}`],
    ['ntfy-topic', 'mypi-test'],
    ['desktop-alerts', 'off'],
    ['ui-port', '4599'],
  ])
    await mypi(env, repo, 'settings', name!, value!);
}, 60_000);
afterAll(async () => {
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await llm.close();
  ntfy.close();
  await dir.cleanup();
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const watches = async () =>
  JSON.parse(await mypi(env, repo, 'research', 'watches', '--json')) as WatchView[];
/** The watch once its worker has measured `commit` and let go. */
async function measured(commit: string) {
  for (let i = 0; i < 240; i++) {
    const [watch] = await watches();
    if (watch && watch.lastCommit === commit && !watch.measuring) return watch;
    await sleep(250);
  }
  throw new Error(`the watch did not measure ${commit}: ${JSON.stringify(await watches())}`);
}
const commit = async (file: string, content: string, message: string) => {
  await writeFile(join(repo, file), content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
};

test('a watch stays quiet on harmless commits, trips on a worse one, and can be investigated or accepted', async () => {
  const start = git(repo, 'rev-parse', 'HEAD');
  const added = await mypi(env, repo, 'research', 'watch', 'speed', '--every', '1h');
  expect(added).toContain('Watching "speed" on main every 1 h, on this computer only.');
  // The first tick calibrates: the value, the noise, and the runs each measurement takes.
  const first = await measured(start);
  expect(first).toMatchObject({
    state: 'watching',
    goodCommit: start,
    goodValue: 100,
    metric: 'latency_ms',
    direction: 'minimize',
    everyMs: 3_600_000,
  });
  expect(first.noiseSd).toBeGreaterThan(0);
  expect(first.nextAt).toBeGreaterThan(Date.now() + 3_000_000);
  // A commit that changes nothing the metric reads, then one that adds only noise.
  const docs = await commit('README.md', 'A toy.\n', 'docs: say what it is');
  await mypi(env, repo, 'research', 'watch', 'speed', '--now');
  expect(await measured(docs)).toMatchObject({ state: 'watching', goodValue: 100 });
  const noise = await commit('value.txt', '100.4\n', 'tune: a little noise');
  await mypi(env, repo, 'research', 'watch', 'speed', '--now');
  expect(await measured(noise)).toMatchObject({ state: 'watching', goodCommit: start });
  expect(pushes).toEqual([]);
  // A clearly worse commit: measured against the good one in pairs, and it trips.
  const bad = await commit('value.txt', '130\n', 'feat: slower path');
  await mypi(env, repo, 'research', 'watch', 'speed', '--now');
  const tripped = await measured(bad);
  expect(tripped).toMatchObject({
    state: 'tripped',
    goodCommit: start,
    trippedCommit: bad,
    trippedValue: 130,
    reason: `latency_ms got worse: 100 → 130 ms at ${bad.slice(0, 7)}`,
  });
  // One alert, which opens the watch's own page.
  for (let i = 0; i < 40 && !pushes.length; i++) await sleep(250);
  expect(pushes).toEqual([
    {
      title: 'MyPi · speed got worse',
      body: `latency_ms got worse: 100 → 130 ms at ${bad.slice(0, 7)}`,
      click: `http://127.0.0.1:4599/#/watch/${tripped.id}`,
    },
  ]);
  expect(await mypi(env, repo, 'research', 'watches')).toMatch(
    /speed\s+toy\s+main\s+every 1 h\s+got worse\s+good 100 ms \(\w{7}\) · last 130 ms/,
  );
  // Investigate it: an Investigate run in the repository, its ideas the commits to bisect.
  const investigating = await mypi(env, repo, 'research', 'watch', 'speed', '--investigate');
  const name = `speed-why-${bad.slice(0, 7)}`;
  expect(investigating).toContain(`Investigating in the background as "${name}".`);
  expect(await mypi(env, repo, 'research', 'watch', 'speed', '--investigate')).toContain(
    `"${name}" already looks into it.`,
  );
  const vault = new DatabaseSync(join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite'), {
    readOnly: true,
  });
  const run = vault.prepare('SELECT id, kind, spec FROM tasks WHERE name = ?').get(name) as {
    id: string;
    kind: string;
    spec: string;
  };
  vault.close();
  expect(run.kind).toBe('explore');
  const ideas = (JSON.parse(run.spec) as { ideas: string }).ideas;
  for (const subject of ['feat: slower path', 'tune: a little noise', 'docs: say what it is'])
    expect(ideas).toContain(subject);
  expect(ideas).toContain('`node metric.js`');
  expect((await watches())[0]!.investigation).toBe(run.id);
  await mypi(env, repo, 'research', 'stop', name, '--now');
  // It's fine: the value it tripped on is the good one now, and nothing is alerted for that.
  expect(await mypi(env, repo, 'research', 'watch', 'speed', '--fine')).toContain(
    `"speed" on main: ${bad.slice(0, 7)} is the good commit now, at 130 ms.`,
  );
  expect((await watches())[0]).toMatchObject({
    state: 'watching',
    goodCommit: bad,
    goodValue: 130,
  });
  // (The Investigate run's own alerts open the run's page.)
  const about = (page: string) => pushes.filter((p) => p.click?.includes(`#/${page}/`));
  expect(about('watch'), JSON.stringify(pushes)).toHaveLength(1);
  for (const push of about('research')) expect(push.click).toContain(`#/research/${run.id}`);
  // Off: the watch and its measurements are gone.
  expect(await mypi(env, repo, 'research', 'watch', 'speed', '--off')).toContain(
    'Stopped watching "speed" on main.',
  );
  expect(await watches()).toEqual([]);
}, 180_000);
