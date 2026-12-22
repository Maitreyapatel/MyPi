// `mypi team agent` (0.35, STEP3 A1), through the real command line and background service, against
// the stand-in server and a stand-in model. Made-up people: Ann, Ben, Chen.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contextDirs, ipc, mypiPaths, pickContext, type MyPiView } from '@mypi/shared';
import { MYPI, mypi, mypiInput, piDir, ROOT, testEnv, type Env } from '../helpers/cli.js';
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
let repo: string;
let ben: string;
let terminal: Terminal | undefined;
const agent = (...args: string[]) => mypi(ann, repo, 'team', 'agent', ...args);
/** What the background service has now, asked directly. */
const view = () => {
  const paths = mypiPaths(ann);
  const { socket } = contextDirs(paths, pickContext(paths)!.id, ann);
  return ipc<MyPiView>(socket, '/team/agent', {});
};
/** What a command that fails says. */
const refused = (...args: string[]) =>
  agent(...args).then(
    () => 'it was taken',
    (error: Error) => error.message,
  );

beforeAll(async () => {
  dir = await tempDir('mypi-agent-cli-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const person = server.fake.addPerson('Ann', 'ann@example.com');
  server.fake.nextSignIn = person.id;
  const team = server.fake.addTeam(person.id, 'Acme').id;
  for (const [name, email] of [
    ['Ben Ode', 'ben@example.com'],
    ['Chen', 'chen@example.com'],
  ] as const) {
    const id = server.fake.addPerson(name, email).id;
    server.fake.joinTeam(team, id);
    if (name === 'Ben Ode') ben = id;
  }
  ann = testEnv(join(dir.path, 'ann'), {
    BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
  });
  model = await fakeOpenAI(() => ({
    text: 'I own\n- The web app\n\nHow I answer\n- In short sentences',
  }));
  await configureAgent(piDir(ann), model.url);
  repo = await gitRepo(join(dir.path, 'web'), { 'README.md': '# web\n' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/web.git');
  await mypi(ann, repo, 'login', server.base);
  await mypi(ann, repo, 'team', 'share', '--team', 'acme', '--yes');
  await mypi(ann, repo, 'remember', '--global', 'Prefers short answers');
}, 120_000);
afterAll(async () => {
  terminal?.close();
  await mypi(ann, dir.path, 'daemon', 'stop').catch(() => {});
  await model.close();
  await server.close();
  await dir.cleanup();
});

describe('mypi team agent', () => {
  it('shows that there is no page, the team is off, and how each project starts', async () => {
    const out = await agent();
    expect(out).toContain('You have no page yet.');
    expect(out).toContain('Acme: off\n');
    expect(out).toMatch(/ {2}web +its people\n/);
    expect(JSON.parse(await agent('show', '--json'))).toEqual(await view());
  }, 60_000);

  it('on and off say only that', async () => {
    expect(await agent('on')).toBe('On for Acme.\n');
    expect((await view()).teams[0]).toMatchObject({ on: true });
    expect(await agent('off', '--team', 'acme')).toBe('Off for Acme.\n');
    expect(await refused('on', '--team', 'beta')).toContain('You are not in a team called beta.');
  }, 60_000);

  it('takes the page from a file or a pipe, and refuses a secret by its line', async () => {
    const file = join(dir.path, 'page.txt');
    writeFileSync(file, 'I own\n- The web app\n');
    expect(await agent('edit', '--file', file)).toContain('Saved your page (19 characters).');
    expect(await agent()).toContain('  I own\n  - The web app\n');
    await mypiInput(ann, repo, 'Now\n- The header\n', 'team', 'agent', 'edit');
    expect((await view()).page?.text).toBe('Now\n- The header');
    writeFileSync(file, `Now\n${['ghp', 'abcdefghij0123456789'].join('_')}\n`);
    expect(await refused('edit', '--file', file)).toContain(
      'Not saved: line 2 seems to contain an API key or token.',
    );
    expect((await view()).page?.text).toBe('Now\n- The header');
  }, 60_000);

  it('writes a draft and saves nothing of it', async () => {
    const out = await agent('draft');
    expect(out).toContain('I own\n- The web app\n\nNow\n(What are you working on?)');
    expect(out).toContain('Nothing is saved.');
    expect((await view()).page?.text).toBe('Now\n- The header');
    expect(messageText(model.requests.at(-1)!.messages.at(-1)!.content)).toContain(
      '- Prefers short answers',
    );
  }, 60_000);

  it('says who gets an answer from a project', async () => {
    expect(await agent('use', 'web', 'team')).toBe('web: anyone in the team.\n');
    expect(await agent()).toMatch(/ {2}web +anyone in the team\n/);
    expect(await refused('use', 'web')).toContain('Usage: mypi team agent use PROJECT');
    expect(await refused('use', 'web', 'friends')).toContain('people|team|ask|never');
  }, 60_000);

  it('allow lists what it opens before it asks, and does nothing without a yes', async () => {
    await mypi(ann, repo, 'remember', '--project', 'The invoice total is rounded twice');
    const list = JSON.parse(await mypi(ann, repo, 'memory', 'list', '--json')) as {
      id: number;
      text: string;
    }[];
    const note = list.find((n) => n.text.includes('rounded twice'))!;
    await mypi(ann, repo, 'memory', 'private', String(note.id));
    const look = await agent('allow', 'Ben', '--project', 'web');
    expect(look).toContain(`Ben Ode (${ben}) would get answers from these, without you:`);
    expect(look).toContain('1 private note of web:\n');
    expect(look).toContain(`  #${note.id} The invoice total is rounded twice\n`);
    expect(look).toContain('0 session summaries of web.\n');
    expect(look).toContain('Notes about you stay closed (--about-me opens them).');
    expect(look).toContain('Your MyPi is off for Acme, so nothing goes yet.');
    expect(look).toContain('Nothing changed.');
    expect(look).not.toContain('Prefers short answers');
    expect((await view()).teams[0]!.allow).toEqual([]);
    // --yes answers the question; the list is printed all the same.
    const done = await agent('allow', 'Ben Ode', '--project', 'web', '--about-me', '--yes');
    expect(done).toContain(`  #${note.id} The invoice total is rounded twice\n`);
    expect(done).toMatch(/1 note about you:\n {2}#\d+ Prefers short answers\n/);
    expect(done).toContain('Done. Ben Ode gets more from web.');
    expect(await agent()).toContain(
      `    Ben Ode (${ben}): private notes and session summaries of web, and notes about you\n`,
    );
    expect(await agent('use', 'web', 'ask')).toContain(
      `Ben Ode still gets private notes and session summaries of web, and notes about you, by a rule. Take it back: \`mypi team agent disallow ${ben} --project github.com/acme/web\`.`,
    );
    expect(await agent('disallow', 'Ben', '--project', 'web')).toBe(
      'Done. Ben Ode no longer gets more from web.\n',
    );
    expect((await view()).teams[0]!.allow).toEqual([]);
    expect(await refused('allow', 'Ben')).toContain('--project NAME');
    expect(await refused('allow', 'Dara', '--project', 'web')).toContain(
      'Nobody in Acme is called Dara.',
    );
  }, 120_000);

  it.skipIf(!haveTmux)(
    'opens your editor with the page, and keeps a text that is refused',
    async () => {
      const editor = join(dir.path, 'editor.sh');
      const seen = join(dir.path, 'seen.txt');
      const edit = (body: string) => {
        writeFileSync(editor, `#!/bin/sh\ncp "$1" ${seen}\n${body}\n`);
        chmodSync(editor, 0o755);
      };
      const open = (...args: string[]) => {
        terminal?.close();
        // The terminal stays open after the command, to read what it said last.
        const line = '"$@"; sleep 60';
        terminal = openTerminal('sh', ['-c', line, 'sh', MYPI, 'team', 'agent', ...args], {
          cwd: repo,
          env: { ...ann, EDITOR: editor, TERM: 'xterm', TMPDIR: dir.path },
          width: 200,
        });
        return terminal;
      };
      edit(`printf -- '- And its tests\\n' >> "$1"`);
      await open('edit').waitFor('Saved your page');
      expect(readFileSync(seen, 'utf8')).toContain(
        "> Teammates' answers can use this page. Leave out anything they should not learn.",
      );
      expect((await view()).page?.text).toBe('Now\n- The header\n- And its tests');
      // Nothing written: nothing changes.
      edit('');
      await open('edit').waitFor('Nothing changed.');
      // A draft is saved only after a yes.
      edit('');
      const draft = open('draft');
      await draft.waitFor('Save this in place of the page you have? [y/N]');
      expect((await view()).page?.text).toContain('And its tests');
      draft.line('y');
      await draft.waitFor('Saved your page');
      expect((await view()).page?.text).toMatch(/^I own\n- The web app\n/);
      // Refused: the text stays where the person can go on with it.
      edit(`printf 'password = hunter2hunter2\\n' >> "$1"`);
      const screen = await open('edit').waitFor('Your text is kept in');
      const file = /kept in (\S+your-page\.txt)/.exec(screen)?.[1];
      expect(file && existsSync(file)).toBe(true);
      expect(readFileSync(file!, 'utf8')).toContain('hunter2hunter2');
    },
    120_000,
  );
});
