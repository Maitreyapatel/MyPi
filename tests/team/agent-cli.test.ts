// 0.35 (STEP3 A1): what `mypi team agent` says and does, with the routes of a real memory behind it
// and the terminal played. The same through the installed command: tests/e2e/team-agent-cli.test.ts.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addEpisode } from '@mypi/memory';
import { agentCli, allowed, pageOf, rulesFor, useOf, type Cli } from '@mypi/team';
import { pushAll } from '../helpers/push.js';
import { api, standInBackend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { tempDir } from '../helpers/tmp.js';

const WEB = 'github.com/acme/web';
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof standInBackend>>;
let ann: Awaited<ReturnType<typeof teamPerson>>;
let acme: string;
let ben: string;
/** What was asked, and the answer the person gives. */
let asked: string[];
let answer: boolean;

/** Run `mypi team agent ARGS`; returns what it printed. */
async function run(args: string[], atTerminal = true): Promise<string> {
  const lines: string[] = [];
  const values = new Map<string, string | true>();
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith('--')) positionals.push(arg);
    else if (['--yes', '--about-me', '--json'].includes(arg)) values.set(arg.slice(2), true);
    else values.set(arg.slice(2), args[++i]!);
  }
  const flags = { json: values.has('json'), values, positionals };
  const cli: Cli = {
    command: 'mypi',
    state: join(dir.path, 'ann', 'state'),
    config: join(dir.path, 'ann', 'config'),
    socket: '',
    flags,
    call: (path, body) => ann.route(path, body as Record<string, unknown>),
    out: (text = '') => void lines.push(text),
    emit: (f, value, render) =>
      void lines.push(f.json ? JSON.stringify(value) : [render()].flat().join('\n')),
    confirm: (question, yes) => {
      if (yes) return Promise.resolve(true);
      asked.push(question);
      return Promise.resolve(answer);
    },
    open: () => {},
    flag: (key) => {
      const value = values.get(key);
      return typeof value === 'string' ? value : undefined;
    },
  };
  await agentCli(cli, () => atTerminal);
  return lines.join('\n');
}
const refused = (args: string[], atTerminal = true) =>
  run(args, atTerminal).then(
    () => 'it was taken',
    (error: Error & { fix?: string }) => `${error.message} ${error.fix ?? ''}`.trim(),
  );
beforeEach(async () => {
  asked = [];
  answer = false;
  dir = await tempDir();
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const person = await server.person('Ann', 'ann@example.com');
  acme = server.fake.addTeam(person.id, 'Acme').id;
  ben = (await server.person('Ben Ode', 'ben@example.com')).id;
  server.fake.joinTeam(acme, ben);
  await api(
    server.base,
    person.token,
    'POST',
    'projects',
    { name: 'web', remote: WEB, team: acme },
    3,
  );
  ann = await teamPerson(dir.path, server.base, 'ann', person.token, dir.path);
});
afterEach(async () => {
  ann.sync.stop();
  ann.memory.close();
  await server.close();
  await dir.cleanup();
});
/** A note of hers in web, kept to her own computers, a session there, and a note about her. */
const fill = () => {
  const { project } = ann.sync.projects().find((p) => p.remote === WEB)!;
  const note = ann.memory.items.add(
    {
      kind: 'project',
      type: 'fact',
      project,
      text: 'The invoice total is rounded twice',
      source: 'user',
    },
    'user',
  );
  ann.memory.items.keep(note.id, 'me');
  addEpisode(ann.memory.db, {
    project,
    session: 'pi:s1',
    source: 'extract',
    goal: 'Fix the header',
    summary: 'Made it\nsticky.',
    ended: new Date(2026, 11, 20, 12).getTime(),
  });
  const about = ann.memory.items.add(
    { kind: 'profile', type: 'preference', project: null, text: 'Prefers tea', source: 'user' },
    'user',
  );
  return { note: note.id, about: about.id };
};

describe('mypi team agent', () => {
  it('shows the page, each team and what holds there, in words', async () => {
    const start = await run([]);
    expect(start).toBe(
      [
        'You have no page yet.',
        'Write one with `mypi team agent edit`, or start from a draft: `mypi team agent draft`.',
        '',
        'Acme: off. Turn it on: `mypi team agent on`.',
        '  Acme handbook            its people',
        '  web                      its people',
      ].join('\n'),
    );
    expect(await run(['show'])).toBe(start);
    await ann.route('/team/agent/page', { text: 'I own\n- The web app\n\nNow\n- The header' });
    await run(['on']);
    await ann.route('/team/agent/switch', { code: false });
    await ann.route('/team/agent/allow', { person: 'people', project: 'web', about: true });
    expect(await run(['--team', 'acme'])).toBe(
      [
        'Your page (saved just now, 37 characters):',
        '  I own',
        '  - The web app',
        '',
        '  Now',
        '  - The header',
        '',
        'Acme: on (answers questions, takes on work)',
        '  Acme handbook            its people',
        '  web                      its people',
        '  Who gets more:',
        '    Everyone in the project: private notes and session summaries of web, and notes about you',
      ].join('\n'),
    );
    await run(['use', 'web', 'never']);
    expect(await run([])).toContain('and notes about you (opens nothing now)');
    server.fake.noAgentPage = true;
    ann.sync.forgetInfo();
    await ann.sync.sync();
    expect(await run([])).toContain('\n\nYour page and rules stay on this computer.');
  });

  it('on says what it may do now, and off promises nothing else', async () => {
    expect(await run(['on'])).toBe(
      'On for Acme.\nIt may answer questions, look in your code and take on work that you approve. See and change that: `mypi team agent`.',
    );
    expect(rulesFor(ann.sync, acme).on).toBe(true);
    expect(await run(['off'])).toBe('Off for Acme.');
    expect(rulesFor(ann.sync, acme).on).toBe(false);
  });

  it('says when a change did not reach the server, also of a MyPi that is off now', async () => {
    await run(['on']);
    await run(['allow', 'Ben', '--project', 'web', '--yes']);
    // By the server's clock this computer lives in three days.
    server.fake.now = () => Date.now() - 3 * 86_400_000;
    const waits =
      'The clock of this computer is ahead, so your last change of the rules waits here. Set the clock right. Then the change goes by itself.';
    expect(await run(['off'])).toBe(`Off for Acme.\n${waits}`);
    expect(await run(['use', 'web', 'never'])).toBe(`web: never.\n${waits}`);
    expect(await run(['disallow', 'Ben', '--project', 'web'])).toBe(
      `Done. Ben Ode no longer gets more from web.\n${waits}`,
    );
    const file = join(dir.path, 'page.txt');
    writeFileSync(file, 'I own the web app');
    expect(await run(['edit', '--file', file])).toContain(waits);
    // Shown once more whenever the page and rules are read.
    expect((await run([])).split(waits)).toHaveLength(2);
    server.fake.now = () => Date.now();
    await ann.sync.sync();
    expect(await run([])).not.toContain('clock');
    expect(await run(['off'])).toBe('Off for Acme.');
  });

  it('what opens something needs a person at a terminal; closing works from anywhere', async () => {
    await run(['allow', 'Ben', '--project', 'web', '--yes']);
    await run(['on']);
    const before = await run(['--json']);
    for (const args of [
      ['on'],
      ['use', 'web', 'team'],
      ['use', 'web', 'people'],
      ['use', 'web', 'ask'],
      ['allow', 'people', '--project', 'web', '--yes'],
      ['allow', 'Ben', '--project', 'web', '--about-me', '--yes', '--json'],
    ])
      expect(await refused(args, false), args.join(' ')).toContain(
        'Only you open something to teammates, in a terminal.',
      );
    expect(await run(['--json'], false)).toBe(before);
    await run(['off'], false);
    await run(['use', 'web', 'never'], false);
    await run(['disallow', 'Ben', '--project', 'web'], false);
    expect(rulesFor(ann.sync, acme)).toMatchObject({ on: false, allow: [] });
    expect(useOf(ann.sync, WEB)).toBe('never');
  });

  it('allow lists everything it opens before it asks; no is no', async () => {
    const { note, about } = fill();
    const look = await run(['allow', 'Ben', '--project', 'web']);
    expect(look).toBe(
      [
        `Ben Ode (${ben}) would get answers from these, without you:`,
        '1 private note of web:',
        `  #${note} The invoice total is rounded twice`,
        '1 session summary of web:',
        '  2026-12-20 Fix the header: Made it sticky.',
        'What you add there later is opened too.',
        'Notes about you stay closed (--about-me opens them).',
        'Your MyPi is off for Acme, so nothing goes yet.',
        'Nothing changed. Run it again with --yes to answer yes.',
      ].join('\n'),
    );
    expect(asked).toEqual(['Open these to Ben Ode?']);
    expect(allowed(ann.sync)).toEqual([]);
    answer = true;
    expect(await run(['allow', 'Ben', '--project', 'web'])).toContain(
      '\nDone. Ben Ode gets more from web.',
    );
    expect(allowed(ann.sync)).toMatchObject([{ person: ben, notes: true, about: false }]);
    // --yes skips the question, never the list.
    asked = [];
    const all = await run(['allow', 'Ben', 'Ode', '--project', 'web', '--about-me', '--yes']);
    expect(all).toContain(`  #${note} The invoice total is rounded twice\n`);
    expect(all).toContain(`1 note about you:\n  #${about} Prefers tea\n`);
    expect(asked).toEqual([]);
    expect(allowed(ann.sync)).toMatchObject([{ person: ben, about: true }]);
    expect(await refused(['allow', 'Ben'])).toBe(
      'Usage: mypi team agent allow NAME --project NAME [--about-me]',
    );
  });

  it('allow counts what looks personal and what is shared already, and lists neither', async () => {
    fill();
    const { id, project } = ann.sync.projects().find((p) => p.remote === WEB)!;
    const add = (text: string) =>
      ann.memory.items.add(
        { kind: 'project', type: 'fact', project, text, source: 'user' },
        'user',
      );
    const keep = (text: string) => ann.memory.items.keep(add(text).id, 'me');
    keep('My salary review is in March');
    const share = async (text: string) => {
      add(text);
      ann.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
      await pushAll(ann.sync);
    };
    await share('The API listens on port 8080');
    expect(server.records().some((r) => r.project === id && r.kind === 'note')).toBe(true);
    const one = await run(['allow', 'Ben', '--project', 'web']);
    expect(one).toContain(
      [
        'And 1 note you shared in web, which its people have.',
        'What you add there later is opened too.',
        '1 more private note of web looks personal: it opens only with --about-me.',
        'Notes about you stay closed (--about-me opens them).',
      ].join('\n'),
    );
    expect(one).not.toContain('salary');
    expect(one).not.toContain('8080');
    keep('I want to move to the platform team');
    await share('Deploys go out on Tuesdays');
    const two = await run(['allow', 'Ben', '--project', 'web']);
    expect(two).toContain('And 2 notes you shared in web, which its people have.');
    expect(two).toContain(
      '2 more private notes of web look personal: they open only with --about-me.',
    );
    const all = await run(['allow', 'Ben', '--project', 'web', '--about-me']);
    expect(all).toContain('3 private notes of web:');
    expect(all).toContain('My salary review is in March');
    expect(all).not.toContain('look personal');
  });

  it('"ask me first" says who still gets more; disallow takes it back', async () => {
    await run(['allow', 'Ben', '--project', 'web', '--yes']);
    expect(await run(['use', 'web', 'team'])).toBe('web: anyone in the team.');
    expect(await run(['use', 'web', 'ask'])).toBe(
      `web: ask me first.\nBen Ode still gets private notes and session summaries of web, by a rule. Take it back: \`mypi team agent disallow ${ben} --project ${WEB}\`.`,
    );
    expect(await run(['allow', 'Ben', '--project', 'web'])).toContain(
      'For everyone else, web asks you first.',
    );
    expect(await run(['disallow', 'Ben', '--project', 'web'])).toBe(
      'Done. Ben Ode no longer gets more from web.',
    );
    expect(await refused(['use', 'web', 'friends'])).toBe(
      'Usage: mypi team agent use PROJECT people|team|ask|never',
    );
  });

  it('takes the page from a file, and says what is wrong with an unknown command', async () => {
    mkdirSync(join(dir.path, 'files'));
    const file = join(dir.path, 'files', 'page.txt');
    writeFileSync(file, 'I own\n- The web app\n');
    expect(await run(['edit', '--file', file], false)).toBe(
      "Saved your page (19 characters). Teammates' answers can use it.",
    );
    expect(pageOf(ann.sync)?.text).toBe('I own\n- The web app');
    writeFileSync(file, '\n');
    expect(await run(['edit', '--file', file])).toBe(
      'Saved. Your page is empty now, so nothing uses it.',
    );
    expect(await refused(['answer'])).toBe(
      'Usage: mypi team agent [on|off|edit|draft|use|allow|disallow]',
    );
  });
});
