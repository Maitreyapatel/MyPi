// Two real background services, of two people of one team who share no project (0.35, STEP3): Ann works
// in acme/web and Ben in acme/api. The server and the model are stand-ins. Ben's MyPi is on, and his one
// shared note, about the port of staging, is open to the team.
import { join } from 'node:path';
import { contextDirs, ipc, mypiPaths, pickContext } from '@mypi/shared';
import { standInBackend } from './backend.js';
import { mypi, piDir, ROOT, testEnv, type Env } from './cli.js';
import { configureAgent, fakeOpenAI, messageText, type FakeRequest } from './fake-openai.js';
import { git, gitRepo, tempDir } from './tmp.js';

/** A route of someone's background service, asked directly. */
export const service = <T>(env: Env, route: string, body: object = {}) => {
  const paths = mypiPaths(env);
  const { socket } = contextDirs(paths, pickContext(paths)!.id, env);
  return ipc<T>(socket, route, body);
};
/** What the model says when it is not asked for an answer or a draft: a test's own replies. */
type Other = (request: FakeRequest) => string | null;

/** `draft`: what each draft says. */
export async function twoServices(name: string, draft: string, other: Other = () => null) {
  const dir = await tempDir(name);
  const server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const model = await fakeOpenAI((request) => {
    const text = other(request);
    if (text !== null) return { text };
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
    const root = await gitRepo(join(dir.path, `${key}-${repo}`), { 'README.md': `# ${repo}\n` });
    git(root, 'remote', 'add', 'origin', `git@github.com:acme/${repo}.git`);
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
