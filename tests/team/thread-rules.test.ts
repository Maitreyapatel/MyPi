// What a server decides about threads (0.35, STEP3 A5, A9), and a client counts on. This file runs against
// the stand-in server here and against the real one in its own repository, so the two cannot drift.
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  agentUid,
  LIMITS,
  type MeResponse,
  type PushResult,
  type ThreadDetail,
} from '@mypi/protocol';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Backend;
let ann: { token: string; id: string };
let ben: { token: string; id: string };
let team: string;
const thread = (n: number) => `th_${String(n).padStart(16, '0')}`;
const message = (n: number) => `tm_${String(n).padStart(16, '9')}`;
const call = <T = ThreadDetail>(who: typeof ann, method: string, path: string, body?: unknown) =>
  api<T>(server.base, who.token, method, path, body, 3);
const start = (n: number, text = 'Which port?') =>
  call(ann, 'POST', `teams/${team}/threads`, { id: thread(n), to: ben.id, kind: 'ask', text });
const say = (who: typeof ann, n: number, m: number, text: string) =>
  call(who, 'POST', `threads/${thread(n)}/messages`, { id: message(m), via: 'person', text });

beforeEach(async () => {
  dir = await tempDir('mypi-rules-');
  server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
  ann = await server.person('Ann', 'ann@example.com');
  ben = await server.person('Ben', 'ben@example.com');
  team = (await call<{ id: string }>(ann, 'POST', 'teams', { name: 'Acme' })).body.id;
  await server.joinTeam!(team, ben.id);
  expect((await call(ben, 'PUT', `teams/${team}/agent`, SWITCH)).status).toBe(200);
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});

const PULL = 'https://github.com/acme/api/pull/12';
const SAID = `The pull request is open: ${PULL}`;
const mypi = (n: number, m: number, text: string, sources?: unknown[]) =>
  call(ben, 'POST', `threads/${thread(n)}/messages`, {
    ...{ id: message(m), via: 'mypi', text },
    ...(sources && { sources }),
  });
const move = (who: typeof ann, n: number, from: string, state: string) =>
  call(who, 'POST', `threads/${thread(n)}/state`, { from, state });
const RULES = { stamp: 1, rules: 'a'.repeat(64) };
const SWITCH = { on: true, answers: true, code: false, work: true, ...RULES };
const claim = (n: number, rules: object = RULES) =>
  call<{ reads: string[] }>(ben, 'POST', `threads/${thread(n)}/claim`, rules);
/** What a refusal says, with its code. */
const refused = ({ status, body }: { status: number; body: unknown }) => {
  const { error } = body as { error: { message: string; code?: string } };
  return [status, error.message, error.code].filter((part) => part !== undefined);
};
const project = async (who: typeof ann, name: string, remote = `github.com/acme/${name}`) =>
  (await call<{ id: string; name: string }>(who, 'POST', 'projects', { name, remote, team })).body;
/** A request that went as far as the check: what comes next is its pull request. */
const checked = async (n: number) => {
  const text = 'Rename it.';
  await call(ann, 'POST', `teams/${team}/threads`, {
    id: thread(n),
    to: ben.id,
    kind: 'work',
    text,
  });
  await claim(n);
  await move(ben, n, 'waiting', 'passed');
  await move(ben, n, 'passed', 'working');
  expect((await move(ben, n, 'working', 'checked')).body.state).toBe('checked');
};

it('each person’s changes have numbers of their own, and a pull says nothing of them', async () => {
  const chen = await server.person('Chen', 'chen@example.com');
  await server.joinTeam!(team, chen.id);
  const pulled = async () =>
    (await call<{ cursors: object }>(chen, 'GET', 'pull?since=')).body.cursors;
  const quiet = await pulled();
  await start(1);
  await start(2);
  await say(ann, 1, 1, 'In production.');
  const seq = async (who: typeof ann, n: number) =>
    (await call(who, 'GET', `threads/${thread(n)}`)).body.seq;
  expect([await seq(ann, 2), await seq(ann, 1)]).toEqual([2, 3]);
  expect([await seq(ben, 2), await seq(ben, 1)]).toEqual([2, 3]);
  // Somebody Chen asks has Chen's thread as their first change, whatever the others did.
  const them = { id: thread(3), to: ann.id, kind: 'ask', text: 'Hi' };
  await call(ann, 'PUT', `teams/${team}/agent`, SWITCH);
  expect((await call(chen, 'POST', `teams/${team}/threads`, them)).body.seq).toBe(1);
  expect(await seq(ann, 3)).toBe(4);
  expect(await pulled()).toEqual(quiet);
});

it('only a message says that there is an answer or a pull request', async () => {
  await start(1);
  expect(refused(await move(ben, 1, 'waiting', 'answered'))).toEqual([
    400,
    'Write the answer: that moves the thread.',
  ]);
  await checked(2);
  expect(refused(await move(ben, 2, 'checked', 'proposed'))).toEqual([
    400,
    'Send the message with the pull request’s address: that moves the thread.',
  ]);
});

it('of a pull request it takes the address and no word more, while the MyPi is on', async () => {
  await project(ben, 'api', 'github.com/acme/api');
  await checked(1);
  const no = 'Send the https address of a pull request in a project of this team, and no more.';
  for (const text of [
    `${SAID} Look at it.`,
    `I did it! ${PULL}`,
    PULL.replace('https', 'http'),
    PULL.replace('acme/api', 'acme/other'),
    PULL.replace('acme/api', 'acme/x/../api'),
    `${PULL}/files`,
    'It is done.',
  ])
    expect(refused(await mypi(1, 1, text)), text).toEqual([400, no]);
  await call(ben, 'PUT', `teams/${team}/agent`, { ...SWITCH, on: false });
  expect(refused(await mypi(1, 1, SAID))).toEqual([409, 'Your MyPi is off in this team.', 'off']);
  await call(ben, 'PUT', `teams/${team}/agent`, SWITCH);
  // The address alone does. The sentence is the server's, and the address as every page would write it.
  const taken = await mypi(1, 1, PULL.replace('acme/api', 'Acme/API'));
  expect([taken.body.state, taken.body.messages.at(-1)!.text]).toEqual(['proposed', SAID]);
  // Sent again, as it was or whole, it is the same one.
  for (const text of [PULL, SAID])
    expect((await mypi(1, 1, text)).body.messages, text).toHaveLength(2);
});

it('a take-back leaves the thread where the last message left puts it', async () => {
  await start(1);
  await say(ben, 1, 1, 'It is 80.');
  await say(ann, 1, 2, 'And on staging?');
  await claim(1);
  await move(ben, 1, 'waiting', 'passed');
  const back = (who: typeof ann, m: number) =>
    call(who, 'DELETE', `threads/${thread(1)}/messages/${message(m)}`);
  // She had read his answer, so that it stands again is no news to her.
  const { seq } = (await call(ann, 'GET', `threads/${thread(1)}`)).body;
  await call(ann, 'POST', `threads/${thread(1)}/seen`, { seq });
  const stands = (await back(ann, 2)).body;
  expect([stands.state, stands.seen]).toEqual(['answered', stands.seq]);
  expect((await back(ben, 1)).body.state).toBe('passed');
});

it('an answer begun before the asker left a project, or joined one, is not taken', async () => {
  const { id } = await project(ben, 'api');
  await start(1);
  expect((await claim(1)).body.reads).toEqual([id]);
  const left = await call(ann, 'DELETE', `projects/${id}/members/${ann.id}`, {});
  expect(left.status).toBe(200);
  const answer = () => mypi(1, 1, 'It is 80.', [{ kind: 'page' }]);
  expect(refused(await answer())).toEqual([
    409,
    'What your teammate reads changed since this answer was begun. Claim it again.',
    'moved-on',
  ]);
  expect((await claim(1)).body.reads).toEqual([]);
  expect((await answer()).body.state).toBe('answered');
});

it('a time more than a day ahead is refused: of a rule, a switch and a claim', async () => {
  const DAY = 86_400_000;
  const ahead = [400, 'The clock of this computer is ahead. Set it right, then sync again.'];
  await start(1);
  const stamp = Date.now() + 2 * DAY;
  const put = (at: number) => call(ben, 'PUT', `teams/${team}/agent`, { ...SWITCH, stamp: at });
  expect(refused(await put(stamp))).toEqual([...ahead, 'clock-ahead']);
  expect(refused(await claim(1, { ...RULES, stamp }))).toEqual([...ahead, 'clock-ahead']);
  expect((await put(Date.now() + DAY / 2)).status).toBe(200);
});

it('a rule from the future is refused, and one more than a thousand', async () => {
  const { projects } = (await call<MeResponse>(ben, 'GET', 'me')).body;
  const own = projects.find((p) => p?.remote === 'me:')!.id;
  let sent = 0;
  const push = async (persons: string[], at: number) => {
    const ops = persons.map((person) => {
      const what = { what: 'allow', team, person, project: 'github.com/acme/api' } as const;
      const patch = { ...what, notes: true, about: false, at };
      const uid = agentUid(ben.id, patch);
      return {
        opId: `op_${String(++sent).padStart(12, '0')}`,
        kind: 'agent',
        uid,
        project: own,
        patch,
      };
    });
    const { results } = (await call<{ results: PushResult[] }>(ben, 'POST', 'push', { ops })).body;
    return results.filter((r) => !r.ok).map((r) => [r.error, r.code]);
  };
  const ahead = 'The clock of this computer is ahead. Set it right, then sync again.';
  expect(await push(['u_0'], Date.now() + 2 * 86_400_000)).toEqual([[ahead, 'clock-ahead']]);
  for (let from = 0; from < LIMITS.agentRecords; from += LIMITS.pushOps)
    expect(
      await push(
        Array.from({ length: LIMITS.pushOps }, (_, i) => `u_${from + i}`),
        1,
      ),
    ).toEqual([]);
  expect(await push(['u_one_more'], 1)).toEqual([
    ['Your MyPi has 1000 rules, which is the most. Change one of them.', undefined],
  ]);
  // One that is there may always change.
  expect(await push(['u_7'], 2)).toEqual([]);
});

it('the name of a team or a project holds nothing that is hidden', async () => {
  const named = (name: string) => call(ann, 'POST', 'teams', { name });
  expect((await named('Ac\u202eme')).status).toBe(400);
  // A project is named after a folder: it syncs all the same, without what is hidden.
  expect((await project(ann, 'we\u202eb', 'github.com/acme/web')).name).toBe('web');
});

it('text with half of a character in it is refused', async () => {
  await start(1);
  expect(refused(await say(ann, 1, 1, 'Half \ud83d of it'))).toEqual([
    400,
    'The text holds half of a character. Write it again.',
  ]);
  expect((await start(2, 'Half \ud83d of it')).status).toBe(400);
});
