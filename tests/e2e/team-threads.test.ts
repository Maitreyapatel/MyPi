// `mypi team ask`, `request`, `threads`, `thread` and `reply` (0.35, STEP3 A7), through the real command
// line and two real background services, against the stand-in server and a stand-in model. Ann works in
// acme/web and Ben in acme/api, and they share no project.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contextDirs, ipc, mypiPaths, pickContext, type ThreadPage } from '@mypi/shared';
import { MYPI, mypi, piDir, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { standInBackend } from '../helpers/backend.js';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeOpenAI,
} from '../helpers/fake-openai.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';
import { haveTmux, openTerminal, type Terminal } from '../helpers/tmux.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Awaited<ReturnType<typeof standInBackend>>;
let model: FakeOpenAI;
let ann: Env;
let ben: Env;
let repos: Record<'ann' | 'ben', string>;
let terminal: Terminal | undefined;
const at = (env: Env) => (env === ann ? repos.ann : repos.ben);
const team = (env: Env, ...args: string[]) => mypi(env, at(env), 'team', ...args);
/** A route of someone's background service, asked directly. */
const service = <T>(env: Env, route: string, body: object = {}) => {
  const paths = mypiPaths(env);
  const { socket } = contextDirs(paths, pickContext(paths)!.id, env);
  return ipc<T>(socket, route, body);
};
const log = (env: Env) => {
  const paths = mypiPaths(env);
  return readFileSync(
    join(contextDirs(paths, pickContext(paths)!.id, env).state, 'daemon.log'),
    'utf8',
  );
};
const refused = (env: Env, ...args: string[]) =>
  team(env, ...args).then(
    () => 'it was taken',
    (error: Error) => error.message,
  );
const inTerminal = async (env: Env, ...args: string[]) => {
  terminal?.close();
  const line = '"$@"; echo "exit=$?"; sleep 60';
  terminal = openTerminal('sh', ['-c', line, 'sh', MYPI, 'team', ...args], {
    cwd: at(env),
    env: { ...env, TERM: 'xterm' },
    width: 200,
    height: 60,
  });
  return terminal.waitFor(/exit=\d/, 60_000);
};
const DRAFT = 'We retry three times since the outage.';

beforeAll(async () => {
  dir = await tempDir('mypi-threads-cli-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const browser = { BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs') };
  model = await fakeOpenAI((request) => {
    // A draft's session has tools: it hands in one answer. An answer that goes by itself has none.
    if (request.tools?.length)
      return {
        toolCalls: [{ name: 'submit_draft', arguments: { answer: DRAFT, cites: [] } }],
      };
    const { sources = [] } = JSON.parse(messageText(request.messages.at(-1)!.content)) as {
      sources?: { n: number; text: string }[];
    };
    const port = sources.find((s) => s.text.includes('4310'));
    const asked = messageText(request.messages.at(-1)!.content).includes('port');
    return {
      text: JSON.stringify(
        port && asked
          ? { covered: true, answer: 'Staging listens on 4310.', cites: [port.n] }
          : { covered: false, answer: '', cites: [] },
      ),
    };
  });
  const people = {} as Record<'ann' | 'ben', { id: string; env: Env; repo: string }>;
  let acme = '';
  for (const [key, name, repo] of [
    ['ann', 'Ann', 'web'],
    ['ben', 'Ben Ode', 'api'],
  ] as const) {
    const person = server.fake.addPerson(name, `${key}@example.com`);
    if (acme) server.fake.joinTeam(acme, person.id);
    else acme = server.fake.addTeam(person.id, 'Acme').id;
    const env = testEnv(join(dir.path, key), browser);
    await configureAgent(piDir(env), model.url);
    const root = await gitRepo(join(dir.path, `${key}-${repo}`), { 'README.md': `# ${repo}\n` });
    git(root, 'remote', 'add', 'origin', `git@github.com:acme/${repo}.git`);
    people[key] = { id: person.id, env, repo: root };
  }
  ({ env: ann } = people.ann);
  ({ env: ben } = people.ben);
  repos = { ann: people.ann.repo, ben: people.ben.repo };
  for (const key of ['ann', 'ben'] as const) {
    const { env, repo, id } = people[key];
    server.fake.nextSignIn = id;
    await mypi(env, repo, 'login', server.base);
    await mypi(env, repo, 'team', 'share', '--team', 'acme', '--yes');
  }
  // They share no project: in this team nobody gets one by being in it.
  for (const project of server.fake.projects.values()) {
    if (project.remote === 'github.com/acme/web') project.members.delete(people.ben.id);
    if (project.remote === 'github.com/acme/api') project.members.delete(people.ann.id);
  }
  await mypi(ben, repos.ben, 'settings', 'team-publish-delay', '0');
  await mypi(ben, repos.ben, 'remember', 'Staging listens on port 4310.');
  for (const env of [ann, ben]) await service(env, '/team/sync');
  await service(ben, '/team/agent/use', { project: 'api', use: 'team' });
  await service(ben, '/team/agent/switch', { on: true });
  await service(ben, '/team/sync');
}, 180_000);
afterAll(async () => {
  terminal?.close();
  for (const env of [ann, ben]) await mypi(env, dir.path, 'daemon', 'stop').catch(() => {});
  await model.close();
  await server.close();
  await dir.cleanup();
});

describe('mypi team ask', () => {
  it('prints the answer of a teammate’s MyPi, with where it comes from', async () => {
    const out = await team(ann, 'ask', 'Ben', 'Which port does staging use?');
    expect(out).toContain("Asking Ben Ode's MyPi…");
    expect(out).toContain("Ben Ode's MyPi, just now:\n  Staging listens on 4310.");
    expect(out).toMatch(/ {4}from a note in api, \d{4}-\d\d-\d\d: Staging listens on port 4310\./);
    const json = JSON.parse(
      await team(ann, 'ask', 'Ben', 'Which port?', '--project', 'github.com/acme/api', '--json'),
    ) as ThreadPage;
    expect(json).toMatchObject({ state: 'answered', project: { key: 'github.com/acme/api' } });
    expect(json).not.toHaveProperty('draft');
  }, 90_000);

  it('says that it was passed on, and nothing of why or of a draft', async () => {
    const out = await team(ann, 'ask', 'Ben', 'Why do uploads retry?');
    expect(out).toContain("I've passed this to Ben Ode. You'll see the answer in Today.");
    expect(out).not.toMatch(/draft|private|note/i);
  }, 90_000);

  it('says what is wrong, in one sentence', async () => {
    expect(await refused(ann, 'ask', 'Eve', 'Hi?')).toContain('Nobody in Acme is called Eve.');
    expect(await refused(ben, 'ask', 'Ann', 'Hi?')).toContain(
      "Ann's MyPi is not answering in this team yet.",
    );
    expect(await refused(ann, 'ask', 'Ben')).toContain('team ask NAME "QUESTION"');
  }, 60_000);
});

describe('the person who was asked', () => {
  const find = async () => {
    const { threads } = await service<{ threads: { id: string; draft: string | null }[] }>(
      ben,
      '/threads/list',
      { needs: true },
    );
    return threads[0]!;
  };
  it('an agent’s shell learns of no draft, and sends nothing in their name', async () => {
    for (let i = 0; i < 100 && (await find()).draft !== 'ready'; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    const { id, draft } = await find();
    expect(draft).toBe('ready');
    const seen = [
      await team(ben, 'threads'),
      await team(ben, 'threads', '--all', '--json'),
      await team(ben, 'thread', id.slice(0, 11)),
      await team(ben, 'thread', id, '--json'),
    ].join('\n');
    expect(seen).toContain('Why do uploads retry?');
    expect(seen).not.toMatch(/draft|three times/i);
    expect(await refused(ben, 'reply', id, 'Because.')).toContain('Only you answer a teammate');
    expect(await refused(ben, 'reply', id, '--draft')).toContain('Only you answer a teammate');
    expect(await refused(ann, 'request', 'Ben', 'Add a header')).toContain('Only you ask for work');
  }, 90_000);

  it('at a terminal they read the draft, send it as it is, and ask for work', async (ctx) => {
    if (!haveTmux) return ctx.skip();
    const { id } = await find();
    const shown = await inTerminal(ben, 'thread', id.slice(0, 11));
    expect(shown).toContain('Your draft (only you see this):');
    expect(shown).toContain(DRAFT);
    expect(await inTerminal(ben, 'threads')).toContain('A draft is ready.');
    expect(await inTerminal(ben, 'reply', id.slice(0, 11), '--draft')).toMatch(/Sent\.\s+exit=0/);
    expect(await inTerminal(ann, 'thread', id)).toContain(DRAFT);
    const asked = await inTerminal(ann, 'request', 'Ben', 'Add a header to /orders');
    expect(asked).toContain('Sent to Ben Ode, who decides before anything starts.');
    const out = await team(ben, 'threads');
    expect(out).toContain('Add a header to /orders');
    expect(out).toContain('Waiting for you.');
  }, 120_000);

  it('doctor says whether it can answer, and neither log says a word of any of it', async () => {
    const out = await mypi(ben, repos.ben, 'doctor').catch((error: Error) => error.message);
    expect(out).toContain('✓ Your MyPi: Its page and rules are here.');
    expect(out).toContain('✓ Your MyPi: It answers with fixture/fixture.');
    expect(out).toContain('✓ Your MyPi: The server reaches this computer at once.');
    for (const env of [ann, ben])
      expect(log(env)).not.toMatch(/draft|passed|upload|staging|three times/i);
  }, 90_000);
});
