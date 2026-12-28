import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyExtraction, Memory, type Delta, type ExtractOutput } from '@mypi/memory';
import { fakeLlm } from '../helpers/fake-llm.js';
import { DAY, ownWorld, type Computer } from '../helpers/still-world.js';
import { assistantMsg, userMsg, writeSession } from '../helpers/tmp.js';

// What MyPi learns in a team's project goes to the team by itself, and so do new words for a note that the team has. Two
// things wait for Ann: what was said before her team had the project, and what nobody said in the session, but a note that
// waits says. Nothing that was learned is lost, and ordinary work goes, however many notes wait.
describe.skipIf(!!process.env.MYPI_TEST_BACKEND)('what MyPi learns for a team', () => {
  const HOUR = 3_600_000;
  type Op = ExtractOutput['ops'][number];
  let w: Awaited<ReturnType<typeof ownWorld>>;
  let ann: Computer;
  let repo = '';
  beforeEach(async () => {
    w = await ownWorld({ joined: false });
    repo = await w.repo('ann/api');
  });
  afterEach(() => w.close());
  /** These notes are from before her team had the project. */
  async function start(...before: string[]) {
    ann = await w.computer('ann', w.a.token);
    for (const text of before) w.note(ann, repo, text, { created: Date.now() - 30 * DAY });
    w.join();
    await w.settle(ann);
  }
  const all = (who = ann) =>
    who.memory.items.list({ status: ['active', 'pinned', 'superseded'], limit: 99 });
  const share = (text: string) => all().find((n) => n.text === text)?.share;
  const learn = (transcript: string, ops: Op[], began = Date.now()) =>
    applyExtraction(
      { db: ann.memory.db, items: ann.memory.items, llm: fakeLlm(['{}']) },
      {
        session: 's9',
        project: ann.memory.project(repo).id,
        cwd: repo,
        transcript,
        lastEntry: null,
        endOffset: 0,
        began,
      } as unknown as Delta,
      { ops, episode: null } as ExtractOutput,
      new Set(all().map((n) => n.id)),
    );
  const add = (text: string, quote: string) =>
    ({ op: 'add', kind: 'project', type: 'fact', text, quote }) as Op;
  const change = (op: 'supersede' | 'update', id: number, text: string, quote: string) =>
    ({ op, id, text, quote }) as Op;
  const live = (word: string) =>
    w
      .teamHas(word)
      .filter((line) => !line.startsWith('deleted') && !/"status":"superseded"/.test(line))
      .map((line) => /"text":"([^"]*)"/.exec(line)?.[1])
      .sort();

  describe('while notes from before wait', () => {
    const WAITS = [
      'Tests run with vitest; the server’s own need a free port',
      'Database migrations live in packages/db/migrations and run at the start',
      'The parser handles YAML and JSON files',
      'Deploys go out from main after the checks pass',
      'The dashboard is a React app built with Vite',
      'Sessions are kept in Redis for a week',
      'Uploads go to S3 through a signed address',
    ];
    /** What she typed, what the agent said, and what MyPi makes of it. */
    const NEW: [string, string, string][] = [
      [
        'why did the last deploy fail',
        'The checks passed, but the migrations timed out at the start.',
        'A deploy fails when migrations take longer than a minute',
      ],
      [
        'people get signed out too early',
        'Redis evicted the sessions; it has more memory now.',
        'Redis needs 2 GB, or sessions are evicted early',
      ],
      [
        'the importer breaks on comments',
        'The YAML parser drops comments now.',
        'The YAML parser drops comments before it reads a file',
      ],
      ['use the new linter', 'I replaced the rules.', 'Lint with biome, not eslint'],
    ];
    const CHANGED: [string, string, string, string][] = [
      [
        'Deploys are done by hand',
        'did the deploy work',
        'It went out from main, by the workflow, after the checks.',
        'Deploys go out from main by a workflow, after the checks',
      ],
      [
        'People are signed out after a day',
        'they stay signed in now',
        'Sessions last a week, in Redis.',
        'People are signed out after a week: Redis keeps the sessions',
      ],
      [
        'The dashboard is built with webpack',
        'why is the build so quick',
        'It is Vite since March.',
        'The dashboard is built with Vite and React',
      ],
    ];

    it('ordinary work goes to the team, new notes and corrections', async () => {
      await start(...WAITS);
      for (const [typed, said, text] of NEW)
        await learn(`user: ${typed}\nassistant: ${said}`, [add(text, typed)]);
      for (const [was] of CHANGED) w.note(ann, repo, was);
      await w.settle(ann);
      for (const [was, typed, said, text] of CHANGED) {
        const { id } = all().find((n) => n.text === was)!;
        await learn(`user: ${typed}\nassistant: ${said}`, [change('supersede', id, text, typed)]);
      }
      await w.settle(ann);
      expect(all().filter((n) => n.share === 'local').length).toBe(WAITS.length);
      for (const [, , text] of NEW) expect(live(text)).toEqual([text]);
      for (const [was, , , text] of CHANGED) expect([live(text), live(was)]).toEqual([[text], []]);
    });

    const QUARTZ = 'The QUARTZ client owes us 40000 since spring';
    const TOOK = 'The invoice export is late, since QUARTZ owes 40000';
    const quote = 'please look at the invoice export';

    it('one with words that nobody said there waits with the note that has them', async () => {
      await start(QUARTZ);
      await learn(`user: ${quote}\nassistant: Done, it runs again.`, [add(TOOK, quote)]);
      await w.settle(ann);
      expect(share(TOOK)).toBe('local');
      expect(w.teamHas('QUARTZ')).toEqual([]);
      // It is on the list, as the other one. New words of it wait as well.
      const list = await ann.route<{ groups: { shared: { text: string }[] } }>(
        '/team/share/preview',
        { cwd: repo },
      );
      expect(list.groups.shared.map((n) => n.text).sort()).toEqual([QUARTZ, TOOK].sort());
      const { id } = all().find((n) => n.text === TOOK)!;
      ann.memory.items.supersede(id, 'The export waits for QUARTZ', 'extract');
      await w.settle(ann);
      expect(w.teamHas('QUARTZ')).toEqual([]);
    });

    it('so does such a change of a note that the team has, and of a teammate’s', async () => {
      await start(QUARTZ);
      const ben = await w.computer('ben', w.b.token);
      const his = await w.repo('ben/api');
      w.note(ben, his, 'The invoice export runs at noon');
      const mine = w.note(ann, repo, 'The invoice export is in Python');
      await w.settle(ann, ben);
      const theirs = all().find((n) => n.author)!;
      const says = `user: ${quote}\nassistant: Done, it runs again.`;
      expect(await learn(says, [change('update', mine.id, TOOK, quote)])).toMatchObject({
        updated: 1,
      });
      // A suggestion goes at once, so there is none. New words of Ben's note are hers alone until she shares them.
      const text = `${TOOK} again`;
      expect(await learn(says, [change('update', theirs.id, text, quote)])).toMatchObject({
        skipped: 1,
      });
      await learn(says, [change('supersede', theirs.id, text, quote)]);
      await w.settle(ann, ben);
      expect(w.teamHas('QUARTZ')).toEqual([]);
      expect([share(TOOK), share(text)]).toEqual(['local', 'local']);
      expect(live('invoice export')).toEqual([
        'The invoice export is in Python',
        'The invoice export runs at noon',
      ]);
      expect(w.texts(ben, his)).toHaveLength(2);
    });
  });

  describe('from a session before her team had the project', () => {
    it('it waits for her', async () => {
      await start();
      const text = 'Ben breaks the parser each week';
      const timestamp = new Date(Date.now() - HOUR).toISOString();
      await writeSession(join(ann.root, 'sessions'), 's1', repo, [
        { ...userMsg(`${text}, keep that in mind`), timestamp },
        { ...assistantMsg('I will.'), timestamp },
      ]);
      await ann.memory.index();
      const llm = fakeLlm([
        () => JSON.stringify({ ops: [add(text, text)], episode: { summary: 'Talked.' } }),
      ]);
      await ann.memory.extract('s1', llm as never);
      await w.settle(ann);
      expect(share(text)).toBe('local');
      expect(w.teamHas('Ben breaks')).toEqual([]);
    });

    it('a correction of a note is hers at once, and the team’s when she shares it', async () => {
      await start();
      const note = w.note(ann, repo, 'The API listens on port 8080');
      await w.settle(ann);
      const said = 'the API listens on port 9090 since today';
      const next = 'The API listens on port 9090';
      const op = change('supersede', note.id, next, said);
      await learn(`user: ${said}`, [op], Date.now() - HOUR);
      await w.settle(ann);
      expect(w.texts(ann, repo)).toEqual([next]);
      expect(live('listens')).toEqual(['The API listens on port 8080']);
      await ann.route('/memory/share', { id: all().find((n) => n.text === next)!.id });
      await w.settle(ann);
      expect(live('listens')).toEqual([next]);
    });

    it('a note that she wrote for the team a moment ago still goes there, and what was learned of it waits beside it', async () => {
      await start('The client pays in May');
      ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
      const { id } = w.note(ann, repo, 'The export runs at noon');
      expect(share('The export runs at noon')).toBe('pending');
      const said = 'the export runs at noon, but not on Sundays';
      const more = 'The export runs at noon, but not on Sundays';
      await learn(`user: ${said}`, [change('update', id, more, said)], Date.now() - HOUR);
      await w.settle(ann);
      expect(live('export')).toEqual(['The export runs at noon']);
      expect([share('The export runs at noon'), share(more)]).toEqual(['shared', 'local']);
    });

    it('when she says that such a note is wrong, the team does not get it', async () => {
      await start('The client pays in May');
      ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
      const { id } = w.note(ann, repo, 'The export runs at noon');
      const said = 'no, the export runs at one, not at noon';
      const right = 'The export runs at one';
      await learn(`user: ${said}`, [change('supersede', id, right, said)], Date.now() - HOUR);
      await w.settle(ann);
      expect(live('export')).toEqual([]);
      expect(w.texts(ann, repo)).toEqual(['The client pays in May', right]);
      expect(share(right)).toBe('local');
    });

    it('an upgrade is no such moment: the team has had the project since this computer knows it', async () => {
      await start();
      const note = w.note(ann, repo, 'The API listens on port 8080');
      await w.settle(ann);
      // As an older MyPi leaves it.
      ann.sync.stop();
      ann.memory.db.exec(
        `DELETE FROM meta WHERE key IN ('team.since', 'team.compared');
         UPDATE team_projects SET joined = joined - ${365 * DAY}`,
      );
      ann.memory.close();
      w.computers.splice(0);
      const root = join(w.dir, 'ann');
      Memory.open({ vault: join(root, 'vault'), sessions: join(root, 'sessions') }).close();
      ann = await w.computer('ann', w.a.token);
      const said = 'the nightly export runs at two now, and the API is on port 9090';
      await learn(
        `user: ${said}`,
        [
          add('The nightly export runs at two', said),
          change('supersede', note.id, 'The API listens on port 9090', said),
        ],
        Date.now() - HOUR,
      );
      await w.settle(ann);
      expect(live('nightly')).toHaveLength(1);
      expect(live('listens')).toEqual(['The API listens on port 9090']);
    });
  });
});
