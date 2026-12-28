import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer, request } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import {
  contextDirs,
  ipc,
  mypiPaths,
  pickContext,
  type MemoryMap,
  type NoteView,
} from '@mypi/shared';
import { todayAddress } from '../../apps/mypi/src/daemon/notify.js';
import { Tickets } from '../../apps/mypi/src/daemon/http.js';
import { splitTicket } from '../../apps/web/src/local-host.js';
import { directions } from '../../apps/web/src/research/run.js';
import { cloudFix, cloudLine, type CloudStatus } from '../../apps/web/src/sync.js';
import { chromePath, openChrome } from '../helpers/chrome.js';
import { steadyClock } from '../helpers/steady-clock.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';
import { mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { http, login } from '../helpers/web.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let env: Env;
beforeAll(async () => {
  dir = await tempDir('mypi-web-');
  env = testEnv(dir.path);
  await mkdir(env.HOME, { recursive: true });
  env.PATH = `${await steadyClock(env.HOME)}:${env.PATH}`;
  await mkdir(join(dir.path, 'run'), { recursive: true });
  await mypi(env, dir.path, 'setup');
  await mypi(env, dir.path, 'remember', 'I like concise answers');
}, 60_000);
afterAll(async () => {
  await mypi(env, dir.path, 'daemon', 'stop').catch(() => {});
  await dir.cleanup();
});
test('web UI: one-time ticket, cookie session, CSRF, host check, CSP, socket-only routes stay private', async () => {
  const output = await mypi(env, dir.path, 'ui', '--print');
  const url = /http:\/\/127\.0\.0\.1:\d+\/#ticket=[\w-]+/.exec(output)![0];
  const base = url.split('/#')[0]!;
  const ticket = url.split('ticket=')[1]!;

  const index = await http(`${base}/`);
  expect(index.status).toBe(200);
  expect(index.body).toContain('<div id="root">');
  expect(String(index.headers['content-security-policy'])).toContain("default-src 'self'");
  expect(String(index.headers['content-security-policy'])).not.toContain('unsafe-inline');
  // The π icon and the two fonts are same-origin files (no data: fonts).
  const icon = await http(`${base}${/rel="icon" href="([^"]+)"/.exec(index.body)![1]}`);
  expect([icon.status, icon.headers['content-type']]).toEqual([200, 'image/svg+xml']);
  const css = await http(`${base}${/href="(\/assets\/[^"]+\.css)"/.exec(index.body)![1]}`);
  expect(css.body).not.toContain('data:font');
  const fonts = [...css.body.matchAll(/url\((\/assets\/[^)]+\.woff2)\)/g)].map((m) => m[1]!);
  expect(fonts.map((file) => file.replace(/-[\w-]{8}\.woff2$/, ''))).toEqual([
    '/assets/bricolage-grotesque-latin-opsz',
    '/assets/jetbrains-mono-latin-wght',
  ]);
  for (const file of fonts) {
    const font = await http(`${base}${file}`);
    expect([font.status, font.headers['content-type']]).toEqual([200, 'font/woff2']);
  }
  // No handwriting, serif or texture is left in the look.
  expect(css.body).not.toMatch(/Kalam|Theorem|\.png/);
  // A chosen theme is applied by a script file of the page's own (the policy allows no inline
  // script), named in the page before the stylesheet so the first paint is already right.
  const script = /<script src="(\/assets\/theme\.v\d+\.js)"><\/script>/.exec(index.body)!;
  expect(script.index).toBeLessThan(index.body.indexOf('rel="stylesheet"'));
  const theme = await http(`${base}${script[1]}`);
  expect([theme.status, theme.headers['content-type']]).toEqual([
    200,
    'text/javascript; charset=utf-8',
  ]);
  expect(theme.body).toContain("localStorage.getItem('mypi.theme')");
  // Both themes are in the one stylesheet: the system's scheme picks, a chosen theme wins.
  expect(css.body).toContain('prefers-color-scheme:dark');
  expect(css.body).toMatch(/:root\[data-theme=["']?dark["']?\]\{[^}]*color-scheme:dark/);
  expect(css.body).toMatch(/:root\[data-theme=["']?light["']?\]\{[^}]*color-scheme:light/);

  expect((await http(`${base}/api/status`, { method: 'POST', body: {} })).status).toBe(401);
  expect(
    (await http(`${base}/session`, { method: 'POST', body: { ticket: 'wrong' } })).status,
  ).toBe(401);
  const session = await http(`${base}/session`, { method: 'POST', body: { ticket } });
  expect(session.status).toBe(200);
  const cookie = String(session.headers['set-cookie']).split(';')[0]!;
  expect(String(session.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict/);
  const { csrf } = JSON.parse(session.body) as { csrf: string };
  expect((await http(`${base}/session`, { method: 'POST', body: { ticket } })).status).toBe(401);

  const noCsrf = await http(`${base}/api/status`, {
    method: 'POST',
    headers: { cookie },
    body: {},
  });
  expect(noCsrf.status).toBe(403);
  const chatNoCsrf = await http(`${base}/api/chat/send`, {
    method: 'POST',
    headers: { cookie },
    body: { chat: 'x', text: 'forget everything' },
  });
  expect(chatNoCsrf.status).toBe(403);
  const status = await http(`${base}/api/status`, {
    method: 'POST',
    headers: { cookie, 'x-mypi-csrf': csrf },
    body: {},
  });
  expect(status.status).toBe(200);
  expect(JSON.parse(status.body).items.active).toBe(1);
  // The phone-alert token is a secret: the page sees whether it is set, never the value.
  await mypi(env, dir.path, 'settings', 'ntfy-token', 'tk_secret_value_123');
  const settings = await http(`${base}/api/memory/settings`, {
    method: 'POST',
    headers: { cookie, 'x-mypi-csrf': csrf },
    body: {},
  });
  expect(JSON.parse(settings.body)).toMatchObject({ ntfyToken: '(set)' });
  expect(settings.body).not.toContain('tk_secret_value_123');
  const list = await http(`${base}/api/memory/list`, {
    method: 'POST',
    headers: { cookie, 'x-mypi-csrf': csrf },
    body: { everywhere: true },
  });
  expect(JSON.parse(list.body)[0].text).toBe('I like concise answers');

  expect(
    (
      await http(`${base}/api/shutdown`, {
        method: 'POST',
        headers: { cookie, 'x-mypi-csrf': csrf },
        body: {},
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await http(`${base}/api/memory/save`, {
        method: 'POST',
        headers: { cookie, 'x-mypi-csrf': csrf },
        body: { text: 'x', cwd: '/' },
      })
    ).status,
  ).toBe(404);
  // Other agents: status is readable; the hooks' own routes stay on the socket.
  const agents = await http(`${base}/api/agents/status`, {
    method: 'POST',
    headers: { cookie, 'x-mypi-csrf': csrf },
    body: {},
  });
  expect(agents.status).toBe(200);
  expect(
    (JSON.parse(agents.body) as { agents: { agent: string }[] }).agents.map((a) => a.agent),
  ).toEqual(['claude-code', 'codex']);
  const hook = await http(`${base}/api/agent/prompt`, {
    method: 'POST',
    headers: { cookie, 'x-mypi-csrf': csrf },
    body: { agent: 'codex', session: 's', cwd: '/', prompt: 'x' },
  });
  expect(hook.status).toBe(404);
  const port = new URL(base).port;
  expect(
    (
      await http(`${base}/api/status`, {
        method: 'POST',
        headers: { cookie, 'x-mypi-csrf': csrf, host: `evil.example:${port}` },
        body: {},
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await http(`${base}/api/status`, {
        method: 'POST',
        headers: { cookie, 'x-mypi-csrf': csrf, origin: 'http://evil.example' },
        body: {},
      })
    ).status,
  ).toBe(403);
  expect((await http(`${base}/../../etc/passwd`)).status).toBe(404);
  // A restart keeps the address and the sign-in, so a bookmarked tab reconnects.
  await mypi(env, dir.path, 'daemon', 'restart');
  let again = { status: 0, body: '' };
  for (let i = 0; i < 40 && again.status !== 200; i++) {
    again = await http(`${base}/session`, { method: 'POST', headers: { cookie }, body: {} }).catch(
      () => ({ status: 0, body: '' }),
    );
    if (again.status !== 200) await new Promise((r) => setTimeout(r, 250));
  }
  expect(again.status).toBe(200);
  expect((JSON.parse(again.body) as { csrf: string }).csrf).toBe(csrf);
}, 60_000);

/** Read server-sent events for a moment and return the raw text. */
function sse(url: string, headers: Record<string, string>, ms = 800) {
  return new Promise<string>((resolve, reject) => {
    let data = '';
    const req = request(url, { headers }, (res) => {
      res.on('data', (chunk) => (data += chunk));
      setTimeout(() => {
        req.destroy();
        resolve(data);
      }, ms);
    });
    req.on('error', (error) => (data ? resolve(data) : reject(error)));
    req.end();
  });
}
test('check and launch from the browser, replay missed events, tell the agents, and send a test notification', async () => {
  const { base, cookie, post } = await login(env, dir.path);
  const repo = await gitRepo(join(env.HOME, 'code', 'toy'), {
    'metric.js': "console.log(JSON.stringify({ score: require('./params.json').n }));\n",
    'params.json': '{"n": 10}\n',
  });
  const spec = `# Goal\nLower n.\n\n# Metric\ncommand: node metric.js\nparse: json:score\ndirection: minimize\n\n# Scope\neditable: params.json\n\n# Budget\nexperiments: 2   agents: 2\n`;
  const specs = await post('research/specs', { repo });
  expect(specs.status).toBe(200);
  expect(String(specs.body.template)).toContain('# Metric');
  expect(
    (await post('research/parse-spec', { text: '# Goal\nx\n\n# Metric\nparse: last-number\n' }))
      .body,
  ).toMatchObject({
    ok: false,
  });
  // Any git repository that belongs to the owner may be used, also outside the home folder.
  const outside = await gitRepo(join(dir.path, 'outside'), { 'a.txt': 'a\n' });
  expect((await post('research/specs', { repo: outside })).status).toBe(200);
  expect((await post('research/specs', { repo: '/' })).status).toBe(400);
  expect((await post('research/launch', { repo, name: 'Bad Name', text: spec })).status).toBe(400);
  // The setup check before a start (0.29): the form sends the spec as it is typed. MyPi runs its
  // setup and metric once in a copy of the repository, and writes nothing to the repository.
  const checked = await post('research/check', { cwd: repo, name: 'speed', text: spec });
  expect(checked.status, JSON.stringify(checked.body)).toBe(200);
  expect(checked.body).toMatchObject({
    ok: true,
    problems: [],
    details: { problems: [] },
  });
  expect(String(checked.body.line)).toMatch(/^Checked in a copy: metric 10 \(/);
  expect(existsSync(join(repo, '.mypi'))).toBe(false);
  // A setup that fails: the problem in its parts (what failed, what to change, what it printed),
  // and as one text for an agent.
  const broken = await post('research/check', {
    cwd: repo,
    name: 'speed',
    text: `${spec}\n# Setup\ncommand: echo no-such-tool >&2; exit 3\n`,
  });
  expect(broken.status, JSON.stringify(broken.body)).toBe(200);
  const found = broken.body as {
    ok: boolean;
    problems: string[];
    details: { problems: { step: string; message: string; fix: string; tail: string }[] };
  };
  expect(found.ok).toBe(false);
  expect(found.details.problems).toHaveLength(1);
  const problem = found.details.problems[0]!;
  expect(problem.step).toBe('setup');
  expect(problem.message).toMatch(/setup command/i);
  expect(problem.fix).not.toBe('');
  expect(problem.tail).toContain('no-such-tool');
  expect(found.problems[0]).toContain(problem.message);
  expect(existsSync(join(repo, '.mypi'))).toBe(false);
  // The name and the folder pass what a launch asks of them; a spec that does not read says why.
  expect((await post('research/check', { cwd: repo, name: 'Bad Name', text: spec })).status).toBe(
    400,
  );
  expect((await post('research/check', { cwd: '/', name: 'speed', text: spec })).status).toBe(400);
  const unread = await post('research/check', {
    cwd: repo,
    name: 'speed',
    text: '# Goal\nx\n\n# Metric\nparse: last-number\n',
  });
  expect([unread.status, JSON.stringify(unread.body)]).toEqual([
    400,
    expect.stringContaining('speed.md needs a'),
  ]);
  // With no text it checks a saved spec, as Pi asks before a start: none is saved here yet.
  const none = await post('research/check', { cwd: repo, name: 'speed' });
  expect(none.status).toBe(400);
  expect(JSON.stringify(none.body)).toContain('No research spec in this repo.');
  const launched = await post('research/launch', {
    repo,
    name: 'speed',
    text: spec,
    autonomy: 'ask',
    agents: 2,
  });
  expect(launched.status).toBe(200);
  const task = launched.body.task as { id: string; autonomy: string; agentsTarget: number };
  expect(task).toMatchObject({ autonomy: 'ask', agentsTarget: 2 });
  expect(readFileSync(join(repo, '.mypi', 'research', 'speed.md'), 'utf8')).toBe(spec);
  // A different spec under the same name needs explicit confirmation.
  expect((await post('research/launch', { repo, name: 'speed', text: `${spec}\n` })).status).toBe(
    409,
  );

  // Chats: created and listed through the browser API (sending needs a model, tested elsewhere).
  const chat = await post('chat/new', { scope: 'global' });
  expect(chat.status).toBe(200);
  const chatId = (chat.body.chat as { id: string }).id;
  expect((await post('chat/list')).body.chats).toHaveLength(1);
  expect((await post('chat/get', { chat: chatId })).body).toMatchObject({
    messages: [],
    live: null,
  });
  expect((await post('chat/get', { chat: 'nope' })).status).toBe(404);
  expect((await post('chat/decide', { chat: chatId, action: 1, apply: true })).status).toBe(404);
  const home = await post('home');
  expect(home.status).toBe(200);
  expect(home.body).toMatchObject({ questions: [], memory: { forgot: 0 } });
  expect((home.body.start as { steps: { id: string }[] }).steps.map((x) => x.id)).toEqual([
    'install',
    'connect',
    'research',
  ]);
  // One folder, one project: two folders named app get told apart, merge, and split again.
  for (const parent of ['x', 'y']) {
    const app = await gitRepo(join(env.HOME, parent, 'app'), { 'a.txt': parent });
    await mypi(env, app, 'remember', `Deploy ${parent} with fly deploy`);
  }
  const apps = async () =>
    ((await post('memory/map')).body as unknown as MemoryMap).projects.filter((p) =>
      p.name.startsWith('app'),
    );
  const [x, y] = await apps();
  expect([x!.name, y!.name].sort()).toEqual(['app · x', 'app · y']);
  const merged = await post('memory/project/change', {
    action: 'merge',
    from: x!.scope,
    into: y!.scope,
  });
  expect([merged.status, await apps()].flat()).toHaveLength(2);
  expect((await post('memory/undo', { batch: merged.body.batch })).status).toBe(200);
  expect((await apps()).map((p) => p.name).sort()).toEqual(['app · x', 'app · y']);
  expect(((await post('memory/map')).body as unknown as MemoryMap).suggestions).toEqual([]);
  const lone = await post('research/note', { task: task.id, text: 'hi', target: 'agent:3' });
  expect(lone.status).toBe(400);
  expect(JSON.stringify(lone.body)).toContain('No agent 3 is working now');
  // "Tell the agents", beside the run in Ask MyPi (0.29; the run page's own box until then): a
  // direction for every agent and the lead, with whether running agents hear it now.
  const note = await post('research/note', {
    task: task.id,
    text: 'Prefer small changes',
    now: true,
  });
  expect(note.status).toBe(200);
  const forNext = await post('research/note', {
    task: task.id,
    text: 'Keep the public API',
    now: false,
  });
  expect(forNext.status).toBe(200);
  expect((await post('research/mode', { task: task.id, autonomy: 'full' })).body).toMatchObject({
    task: { autonomy: 'full' },
  });
  expect((await post('research/mode', { task: task.id, autonomy: 'yolo' })).status).toBe(400);
  expect((await post('research/answer', { question: 999, answer: 'x' })).status).toBe(404);
  const snapshot = await post('research/snapshot', { task: task.id });
  // Both are the owner's directions to the whole run: the panel lists them, oldest first.
  expect(directions(snapshot.body.notes as NoteView[]).map((n) => n.text)).toEqual([
    'Prefer small changes',
    'Keep the public API',
  ]);
  expect(
    (snapshot.body.timeline as { text: string }[]).some((e) => e.text.includes('mode → full')),
  ).toBe(true);

  // A reconnecting browser gets every durable event after its last id.
  const replay = await sse(`${base}/api/events`, { cookie, 'last-event-id': '0' });
  expect(replay).toMatch(/^id: \d+$/m);
  expect(replay).toContain('"type":"research.note"');
  const ids = [...replay.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
  const later = await sse(`${base}/api/events`, { cookie, 'last-event-id': String(ids.at(-1)) });
  expect(later).not.toContain('"type":"research.note"');
  expect((await sse(`${base}/api/events`, {})).length).toBeLessThan(200); // no cookie: refused

  // Test notification through a local stand-in for ntfy.
  const pushes: { title: string; body: string; click: string | undefined }[] = [];
  const ntfy = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      pushes.push({ title: String(req.headers.title), body, click: req.headers.click as string });
      res.end('{}');
    });
  });
  await new Promise<void>((r) => ntfy.listen(0, '127.0.0.1', r));
  const port = (ntfy.address() as { port: number }).port;
  await post('memory/settings', {
    patch: { ntfyServer: `http://127.0.0.1:${port}`, ntfyTopic: 'mypi-test', notifyDesktop: false },
  });
  const sent = await post('notify/test');
  ntfy.close();
  expect(sent.body).toMatchObject({ sent: ['phone'] });
  // The run that was stopped above may say so in between.
  const test = pushes.find((push) => push.title === 'MyPi test');
  // A tap opens Today (0.28): here the local page, since remote use is off. With remote use on,
  // the computer's page in MyPi Cloud, which every browser the person paired can open.
  expect(test?.click).toBe(`${base}/`);
  expect(todayAddress({ mode: 'view', server: 'https://cloud.example/', link: 'l 1' }, 4000)).toBe(
    'https://cloud.example/app/computer/l%201#/',
  );
  expect(todayAddress({ mode: 'off', server: 'https://cloud.example', link: 'l1' }, 4000)).toBe(
    'http://127.0.0.1:4000/',
  );
  expect(todayAddress(null, null)).toBeUndefined();
}, 60_000);

test('0.20: the page reads what syncs, answers link questions and keeps notes here', async () => {
  const { post } = await login(env, dir.path);
  // Home's cloud line, signed out: everything stays here, and the command to sign in.
  const cloud = await post('cloud/status');
  expect(cloud.status).toBe(200);
  expect(cloud.body).toMatchObject({ server: null, links: [], cantSync: [], notice: null });
  const status = cloud.body as unknown as CloudStatus;
  expect(cloudLine(status)).toBe('Not signed in: everything stays on this computer.');
  expect(cloudFix(status)).toBe('mypi login');
  // A link card's answer for a folder with no question says so, and links nothing.
  const link = await post('cloud/link', { cwd: dir.path });
  expect(link.status).not.toBe(200);
  expect(JSON.stringify(link.body)).toContain('Nothing to link here.');
  // Settings: both sync choices can be changed from the page on this computer.
  const off = await post('memory/settings', { patch: { cloudSyncAll: false, cloudSyncMe: false } });
  expect(off.body).toMatchObject({ cloudSyncAll: false, cloudSyncMe: false });
  await post('memory/settings', { patch: { cloudSyncAll: true, cloudSyncMe: true } });
  // "This computer only" on a note, and the handbook asks for a team first.
  const [note] = (await post('memory/list', { everywhere: true })).body as unknown as {
    id: number;
  }[];
  expect((await post('memory/here', { id: note!.id })).body).toMatchObject({
    share: 'private',
    privateTo: null,
  });
  const book = await post('team/handbook', {});
  expect(book.status).not.toBe(200);
  expect(JSON.stringify(book.body)).toContain('not in a team');
}, 60_000);

test('0.32: the first-run page makes the sample once, in the home folder, and knows it as a repository', async () => {
  const { post } = await login(env, dir.path);
  const repo = join(env.HOME, 'mypi-sample');
  const made = await post('research/sample', {});
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  expect(made.body).toEqual({ repo, created: true });
  expect(existsSync(join(repo, '.git'))).toBe(true);
  // Asked again, it is the same sample, not a second one.
  expect((await post('research/sample', {})).body).toEqual({ repo, created: false });
  // The page goes on with it as with any repository: it has its own spec.
  const specs = await post('research/specs', { repo });
  expect(specs.status, JSON.stringify(specs.body)).toBe(200);
  expect(specs.body).toMatchObject({ repo, specs: [{ name: 'speed', error: null }] });
}, 60_000);

test('0.32: goals are found through the browser API, measured in a copy of the repository', async () => {
  const { post } = await login(env, dir.path);
  const repo = await gitRepo(join(env.HOME, 'code', 'goals'), {
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
    'src/one.js': 'export const one = 1;\n',
    // A sleep keeps the time steady on a busy machine.
    'test/one.test.js': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { one } from '../src/one.js';",
      "test('one', async () => {",
      '  await new Promise((done) => setTimeout(done, 1200));',
      '  assert.equal(one, 1);',
      '});',
      '',
    ].join('\n'),
  });
  const found = await post('research/goals', { repo });
  expect(found.status, JSON.stringify(found.body)).toBe(200);
  expect(found.body).toMatchObject({
    repo,
    problems: [],
    // Measured, so listed with why (0.32).
    dropped: [{ title: 'Make the tests pass', reason: 'Its tests already pass.' }],
    goals: [{ name: 'test-time', kind: 'optimize', unit: 's', direction: 'minimize' }],
  });
  const goal = (
    found.body.goals as { text: string; files: { path: string }[]; runs: number[] }[]
  )[0]!;
  expect(goal.runs).toHaveLength(3);
  expect(goal.text).toContain('command: node .mypi/research/test-time/time.mjs -- npm test');
  expect(goal.files.map((f) => f.path)).toEqual(['.mypi/research/test-time/time.mjs']);
  expect(String(found.body.line)).toMatch(/^Found 1 goal in \d+ s\.$/);
  // Nothing is written to the repository; a folder that is not a repository is refused.
  expect(existsSync(join(repo, '.mypi'))).toBe(false);
  expect((await post('research/goals', { repo: '/' })).status).toBe(400);
}, 90_000);

// 0.32: the run link `mypi try` printed said "expired" 51 s later. It had no ticket at all.
test('a one-time link works once, for its minutes, and can open one page', () => {
  let now = 0;
  const tickets = new Tickets(() => now);
  const quick = tickets.add();
  const long = tickets.add(15);
  const capped = tickets.add(60);
  now = 6 * 60_000;
  expect(tickets.take(quick)).toBe(false);
  now = 14 * 60_000;
  expect(tickets.take(long)).toBe(true);
  expect(tickets.take(long)).toBe(false);
  now = 16 * 60_000;
  expect(tickets.take(capped)).toBe(false);
  expect(tickets.take('made-up')).toBe(false);
  // The page keeps the run it names; the ticket leaves the address.
  expect(splitTicket('#ticket=abc')).toEqual({ ticket: 'abc', hash: '' });
  expect(splitTicket('#/research/r-1?ticket=abc')).toEqual({
    ticket: 'abc',
    hash: '#/research/r-1',
  });
  expect(splitTicket('#/research/r-1?first=1&ticket=abc')).toEqual({
    ticket: 'abc',
    hash: '#/research/r-1?first=1',
  });
  expect(splitTicket('#/research/r-1')).toEqual({ ticket: null, hash: '#/research/r-1' });
});

test('ui/open: a link to one page, good for up to 15 minutes, and only to a page of MyPi', async () => {
  const paths = mypiPaths(env);
  const socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
  const open = (body: Record<string, unknown>) =>
    ipc<{ url: string }>(socket, '/ui/open', body, { timeout: 5000 });
  const { url } = await open({ page: '/research/r-1', minutes: 15 });
  const link = /^(http:\/\/127\.0\.0\.1:\d+)\/#\/research\/r-1\?ticket=([\w-]+)$/.exec(url)!;
  expect(link).toBeTruthy();
  const session = await http(`${link[1]}/session`, { method: 'POST', body: { ticket: link[2] } });
  expect(session.status).toBe(200);
  await expect(open({ page: 'https://example.com/' })).rejects.toThrow('not a page of MyPi');
  await expect(open({ page: '/x?ticket=mine' })).rejects.toThrow('not a page of MyPi');
});

// What the newcomer did with the run link `mypi try` printed: open it in a browser not signed in.
const browser = !!chromePath() && existsSync(join(ROOT, 'apps', 'web', 'dist', 'index.html'));
test.skipIf(!browser)(
  'a link to one page opens that page in a browser, signed in',
  async () => {
    const paths = mypiPaths(env);
    const socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
    const { url } = await ipc<{ url: string }>(
      socket,
      '/ui/open',
      { page: '/research/r-1', minutes: 15 },
      { timeout: 5000 },
    );
    const chrome = await openChrome();
    try {
      await chrome.goto(url);
      // An empty page shows no "Connecting" either: wait until the page has drawn something.
      await chrome.waitFor(
        "document.body.innerText.trim() !== '' && !document.body.innerText.includes('Connecting')",
      );
      expect(await chrome.evaluate('location.hash')).toBe('#/research/r-1');
      expect(await chrome.evaluate('document.body.innerText')).not.toContain('expired');
    } finally {
      await chrome.close();
    }
  },
  60_000,
);
