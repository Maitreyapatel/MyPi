// Two real background services, of two people of one team who share no project (0.35, STEP3): Ann works
// in acme/web and Ben in acme/api. The server and the model are stand-ins. Ben's MyPi is on, and his one
// shared note, about the port of staging, is open to the team.
import { join } from 'node:path';
import { contextDirs, ipc, mypiPaths, pickContext } from '@mypi/shared';
import { standInBackend } from './backend.js';
import { mypi, piDir, ROOT, testEnv, type Env } from './cli.js';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeRequest,
  type Reply,
} from './fake-openai.js';
import { git, gitRepo, tempDir } from './tmp.js';

/** A route of someone's background service, asked directly. */
export const service = <T>(env: Env, route: string, body: object = {}) => {
  const paths = mypiPaths(env);
  const { socket } = contextDirs(paths, pickContext(paths)!.id, env);
  return ipc<T>(socket, route, body);
};
/** What the model says when it is not asked for an answer or a draft: a test's own replies. */
type Other = (request: FakeRequest) => string | null;
type Calls = NonNullable<Reply['toolCalls']>;
/** Ben takes on work: his project has these files and a remote to fetch from. */
export interface TakesWork {
  files: Record<string, string>;
  /** What the plan of a request is, and what the agent of attempt N does, one call after the other. */
  plan: (request: FakeRequest) => Record<string, unknown>;
  work: (n: number) => Calls;
}

/** `draft`: what each draft says. Without `work`, no request gets a plan. */
export async function twoServices(
  name: string,
  draft: string,
  other: Other = () => null,
  work?: TakesWork,
) {
  const dir = await tempDir(name);
  const server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const model = await fakeOpenAI((request) => {
    const text = other(request);
    if (text !== null) return { text };
    const tools = (request.tools ?? []).map((tool) => tool.function.name);
    if (tools.includes('submit_plan'))
      return work
        ? { toolCalls: [{ name: 'submit_plan', arguments: work.plan(request) }] }
        : { text: 'I have no plan.' };
    if (tools.includes('submit_experiment')) {
      const prompt = messageText(request.messages.find((m) => m.role === 'user')?.content);
      const made = request.messages.filter((m) => m.role === 'tool').length;
      const next = work?.work(Number(/Experiment (\d+) of/.exec(prompt)?.[1] ?? 1))[made];
      return next ? { toolCalls: [next] } : { text: 'Done.' };
    }
    // The run's own calls: a review of its spec, its lessons.
    if (!messageText(request.messages.at(-1)?.content).startsWith('{')) return { text: '{}' };
    // A draft's session has tools: it hands in one answer. An answer that goes by itself has none.
    if (request.tools?.length)
      return {
        toolCalls: [{ name: 'submit_draft', arguments: { answer: draft, cites: [] } }],
      };
    const { question, sources = [] } = JSON.parse(
      messageText(request.messages.at(-1)!.content),
    ) as { question: string; sources?: { n: number; text: string }[] };
    const port = sources.find((s) => s.text.includes('4310'));
    return {
      text: JSON.stringify(
        port && question.includes('port')
          ? { covered: true, answer: 'Staging listens on 4310.', cites: [port.n] }
          : { covered: false, answer: '', cites: [] },
      ),
    };
  });
  const browser = { BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs') };
  const people = {} as Record<'ann' | 'ben', { id: string; env: Env; repo: string }>;
  let acme = '';
  for (const [key, person, repo] of [
    ['ann', 'Ann', 'web'],
    ['ben', 'Ben Ode', 'api'],
  ] as const) {
    const { id } = server.fake.addPerson(person, `${key}@example.com`);
    if (acme) server.fake.joinTeam(acme, id);
    else acme = server.fake.addTeam(id, 'Acme').id;
    const env = testEnv(join(dir.path, key), browser);
    await configureAgent(piDir(env), model.url);
    const files = { 'README.md': `# ${repo}\n`, ...(key === 'ben' ? work?.files : {}) };
    const root = await gitRepo(join(dir.path, `${key}-${repo}`), files);
    const address = `git@github.com:acme/${repo}.git`;
    git(root, 'remote', 'add', 'origin', address);
    if (key === 'ben' && work) {
      // It is fetched from a folder beside it: nothing here reaches a network.
      const origin = join(dir.path, 'origin');
      git(dir.path, 'clone', '-q', '--bare', root, origin);
      git(root, 'config', `url.${origin}.insteadOf`, address);
      git(root, 'fetch', '-q', 'origin', '+refs/heads/*:refs/remotes/origin/*');
    }
    people[key] = { id, env, repo: root };
  }
  const { ann, ben } = people;
  for (const { env, repo, id } of [ann, ben]) {
    server.fake.nextSignIn = id;
    await mypi(env, repo, 'login', server.base);
    await mypi(env, repo, 'team', 'share', '--team', 'acme', '--yes');
  }
  // They share no project: in this team nobody gets one by being in it.
  for (const project of server.fake.projects.values()) {
    if (project.remote === 'github.com/acme/web') project.members.delete(ben.id);
    if (project.remote === 'github.com/acme/api') project.members.delete(ann.id);
  }
  await mypi(ben.env, ben.repo, 'settings', 'team-publish-delay', '0');
  await mypi(ben.env, ben.repo, 'remember', 'Staging listens on port 4310.');
  for (const { env } of [ann, ben]) await service(env, '/team/sync');
  await service(ben.env, '/team/agent/use', { project: 'api', use: 'team' });
  await service(ben.env, '/team/agent/switch', { on: true });
  await service(ben.env, '/team/sync');
  return {
    dir,
    server,
    model,
    ann: ann.env,
    ben: ben.env,
    ids: { ann: ann.id, ben: ben.id },
    repos: { ann: ann.repo, ben: ben.repo },
    async close() {
      for (const { env } of [ann, ben]) await mypi(env, dir.path, 'daemon', 'stop').catch(() => {});
      await model.close();
      await server.close();
      await dir.cleanup();
    },
  };
}
export type TwoServices = Awaited<ReturnType<typeof twoServices>>;
