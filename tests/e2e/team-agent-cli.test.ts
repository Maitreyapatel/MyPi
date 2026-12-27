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
/** Ann's background service, asked directly. */
const service = <T>(route: string) => {
  const paths = mypiPaths(ann);
  const { socket } = contextDirs(paths, pickContext(paths)!.id, ann);
  return ipc<T>(socket, route, {});
};
/** What the background service has now. */
const view = () => service<MyPiView>('/team/agent');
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

/** Run it in a real terminal, answer its question if it asks one, and return what it showed. */
const inTerminal = async (args: string[], answer?: string, env: Record<string, string> = {}) => {
  terminal?.close();
  // The terminal stays open after the command, to read what it said last.
  const line = '"$@"; echo "exit=$?"; sleep 60';
  terminal = openTerminal('sh', ['-c', line, 'sh', MYPI, 'team', 'agent', ...args], {
    cwd: repo,
    env: { ...ann, TERM: 'xterm', TMPDIR: dir.path, ...env },
    width: 200,
    height: 60,
  });
  if (answer !== undefined) {
    await terminal.waitFor('[y/N]');
    terminal.line(answer);
  }
  return terminal.waitFor(/exit=\d/, 30_000);
};

describe('a note for a team’s project', () => {
  it('says when it stays private, and what “never” says is the team’s', async () => {
    const remember = (...args: string[]) => mypi(ann, repo, 'remember', ...args);
    const plain = await remember('--project', 'Amounts are whole cents, never decimals.');
    // When the team gets it, and how to keep it back (0.35.1).
    expect(plain).toMatch(
      /^Saved #\d+ \(convention, about web\)\. Your team gets it in 10 minutes; keep it back with `mypi memory/,
    );
    expect(plain).toMatch(/Undo with `mypi memory undo`\.\n$/);
    const said = await remember('--project', 'I prefer small pull requests.');
    const id = /#(\d+)/.exec(said)![1]!;
    const stays = `It looks personal, so your team does not get it. To share it: \`mypi memory share ${id}\`.`;
    expect(said).toBe(
      `Saved #${id} (preference, about web). ${stays} Undo with \`mypi memory undo\`.\n`,
    );
    // The team's handbook comes with a sync, at the latest with the next one after this sign-in.
    await expect
      .poll(async () => {
        await service('/team/sync');
        return service('/team/handbook').then(
          () => true,
          () => false,
        );
      })
      .toBe(true);
    expect(await remember('--team', 'I am away on Fridays.')).toMatch(
      /^Saved #\d+ to Acme's handbook\. It looks personal/,
    );
    expect(await mypi(ann, repo, 'memory', 'edit', id, 'I like small pull requests.')).toMatch(
      /\nIt looks personal, so your team does not get it\./,
    );
    expect(await mypi(ann, repo, 'team', 'status')).toMatch(
      /2 notes of yours in team projects look personal, so no teammate has them:\n {2}#\d+ I like small pull requests\.\n {2}#\d+ I am away on Fridays\.\nShare one with `mypi memory share N`\./,
    );
  }, 60_000);
});

describe('mypi team agent', () => {
  it('shows that there is no page, the team is off, and how each project starts', async () => {
    const out = await agent();
    expect(out).toContain('You have no page yet.');
    expect(out).toContain('Acme: off. Turn it on: `mypi team agent on`.\n');
    expect(out).toMatch(/ {2}web +its people\n/);
    expect(JSON.parse(await agent('show', '--json'))).toEqual(await view());
  }, 60_000);

  it('opens nothing for a script or an agent; closing works for them', async () => {
    for (const args of [
      ['on'],
      ['use', 'web', 'team'],
      ['allow', 'Ben', '--project', 'web', '--yes'],
    ])
      expect(await refused(...args)).toContain('Only you open something to teammates');
    expect(await agent('off')).toBe('Off for Acme.\n');
    expect((await view()).teams[0]).toMatchObject({ on: false, allow: [] });
  }, 60_000);

  it('takes the page from a file or a pipe, and refuses a secret by its line', async () => {
    const file = join(dir.path, 'page.txt');
    writeFileSync(file, 'I own\n- The web app\n');
    expect(await agent('edit', '--file', file)).toContain('Saved your page (19 characters).');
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

  it.skipIf(!haveTmux)(
    'in a terminal: on, and allow, which lists what it opens before it asks',
    async () => {
      // Her first note is still on its way: until then nobody gets an answer, and she can send it now.
      const on = await inTerminal(['on']);
      expect(on).toMatch(
        /^On for Acme\.\nIt may answer questions, look in your code and take on work that you approve\. See and change that: `mypi team agent`\.\nA note of yours reaches your team at [\d:]+( [AP]M)?\. Until then every question comes to you\. Send it now: `mypi memory share \d+`\.\nexit=0/,
      );
      await mypi(ann, repo, 'memory', 'share', /memory share (\d+)/.exec(on)![1]!);
      await expect
        .poll(async () => (await view()).ready?.lines.map((line) => line.text).join(' '), {
          timeout: 20_000,
        })
        .not.toContain(' note');
      // Starting at login is asked for as `mypi remote on` does it: never set up for a home like this.
      expect(await inTerminal(['on', '--autostart'])).toMatch(
        /^On for Acme\.\nIt may .*\nNot set to start at login: Starting at login needs an installed MyPi/,
      );
      expect(await inTerminal(['on', '--no-autostart'])).toMatch(
        /^On for Acme\.\nIt may .*\nexit=0/,
      );
      await mypi(ann, repo, 'remember', '--project', 'The invoice total is rounded twice');
      const list = JSON.parse(await mypi(ann, repo, 'memory', 'list', '--json')) as {
        id: number;
        text: string;
      }[];
      const note = list.find((n) => n.text.includes('rounded twice'))!;
      await mypi(ann, repo, 'memory', 'private', String(note.id));
      const no = await inTerminal(['allow', 'Ben', '--project', 'web'], 'n');
      expect(no).toContain(`Ben Ode (${ben}) would get answers from these, without you:`);
      expect(no).toContain(`  #${note.id} The invoice total is rounded twice\n`);
      expect(no).not.toContain('Prefers short answers');
      expect(no).toContain('Nothing changed.');
      expect((await view()).teams[0]).toMatchObject({ on: true, allow: [] });
      const yes = await inTerminal(['allow', 'Ben Ode', '--project', 'web', '--about-me'], 'y');
      expect(yes).toMatch(/1 note about you:\n {2}#\d+ Prefers short answers\n/);
      expect(yes).toContain('Done. Ben Ode gets more from web.');
      expect((await view()).teams[0]!.allow).toMatchObject([{ person: ben, about: true }]);
      expect(await agent('disallow', 'Ben', '--project', 'web')).toBe(
        'Done. Ben Ode no longer gets more from web.\n',
      );
      expect((await view()).teams[0]!.allow).toEqual([]);
    },
    120_000,
  );

  it.skipIf(!haveTmux)(
    'opens your editor with the page, and keeps a text that is refused',
    async () => {
      const editor = join(dir.path, 'editor.sh');
      const seen = join(dir.path, 'seen.txt');
      const edit = (body: string) => {
        writeFileSync(editor, `#!/bin/sh\ncp "$1" ${seen}\n${body}\n`);
        chmodSync(editor, 0o755);
      };
      const open = (args: string[], answer?: string) =>
        inTerminal(args, answer, { EDITOR: editor });
      edit(`printf -- '- And its tests\\n' >> "$1"`);
      expect(await open(['edit'])).toContain('Saved your page');
      expect(readFileSync(seen, 'utf8')).toContain(
        "> Teammates' answers can use this page. Leave out anything they should not learn.",
      );
      expect((await view()).page?.text).toBe('Now\n- The header\n- And its tests');
      // Nothing written: nothing changes. A draft is saved only after a yes.
      edit('');
      expect(await open(['edit'])).toContain('Nothing changed.');
      expect(await open(['draft'], 'n')).toContain('Nothing saved. Your text is in');
      expect((await view()).page?.text).toContain('And its tests');
      const draft = await open(['draft'], 'y');
      expect(draft).toContain('Save this in place of the page you have? [y/N]');
      expect(draft).toContain('Saved your page');
      expect((await view()).page?.text).toMatch(/^I own\n- The web app\n/);
      // Refused: the text stays where the person can go on with it.
      edit(`printf 'password = hunter2hunter2\\n' >> "$1"`);
      const screen = await open(['edit']);
      const file = /kept in (\S+your-page\.txt)/.exec(screen)?.[1];
      expect(file && existsSync(file)).toBe(true);
      expect(readFileSync(file!, 'utf8')).toContain('hunter2hunter2');
    },
    120_000,
  );
});
