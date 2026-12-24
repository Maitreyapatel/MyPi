// `mypi team ask`, `request`, `threads`, `thread` and `reply` (0.35, STEP3 A7), through the real command
// line and two real background services, against the stand-in server and a stand-in model. Ann works in
// acme/web and Ben in acme/api, and they share no project.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contextDirs, mypiPaths, pickContext, type ThreadPage } from '@mypi/shared';
import { MYPI, mypi, type Env } from '../helpers/cli.js';
import { haveTmux, openTerminal, type Terminal } from '../helpers/tmux.js';
import { service, twoServices, type TwoServices } from '../helpers/two-services.js';

let two: TwoServices;
let ann: Env;
let ben: Env;
let terminal: Terminal | undefined;
const at = (env: Env) => two.repos[env === ann ? 'ann' : 'ben'];
const team = (env: Env, ...args: string[]) => mypi(env, at(env), 'team', ...args);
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
  // A draft's session has tools: it hands in one answer. An answer that goes by itself has none.
  two = await twoServices('mypi-threads-cli-', DRAFT);
  ({ ann, ben } = two);
}, 180_000);
afterAll(async () => {
  terminal?.close();
  await two?.close();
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
    const out = await mypi(ben, at(ben), 'doctor').catch((error: Error) => error.message);
    expect(out).toContain('✓ Your MyPi: Your rules are here. A page about you is optional.');
    expect(out).toContain('✓ Your MyPi: It answers with fixture/fixture.');
    expect(out).toContain('✓ Your MyPi: The server reaches it at once.');
    for (const env of [ann, ben])
      expect(log(env)).not.toMatch(/draft|passed|upload|staging|three times/i);
  }, 90_000);

  it('and that turning it off did not reach the server, while this clock is ahead', async () => {
    const doctor = () => mypi(ben, at(ben), 'doctor').catch((error: Error) => error.message);
    const waits =
      'The clock of this computer is ahead, so your last change of the rules waits here.';
    // By the server's clock Ben's computer lives in three days.
    two.server.fake.now = () => Date.now() - 3 * 86_400_000;
    expect(await team(ben, 'agent', 'off')).toContain(`Off for Acme.\n${waits}`);
    const known = () => [...two.server.fake.threads.agents.values()].map((agent) => agent.on);
    expect([await doctor(), known()]).toEqual([
      expect.stringContaining(`Your MyPi: ${waits}`),
      [true],
    ]);
    two.server.fake.now = () => Date.now();
    await service(ben, '/team/sync');
    expect(known()).toEqual([false]);
    expect(await doctor()).not.toContain('Your MyPi:');
  }, 90_000);
});
