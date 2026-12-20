import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { loggedUse, Memory, recordApplied, SEARCH_ROW, type Row } from '@mypi/memory';
import { isRunSession, RUN_AGENT, runSessionId } from '@mypi/shared';
import { tempDir } from '../helpers/tmp.js';

// 0.33: a research run searches memory under its own session id, `research:<run id>`, so its
// evidence can say which notes it relied on. Its rows are search rows of an agent named
// `research`: they take a citation, by stricter rules than a person's session, and they change
// nothing a person's own numbers are counted from.
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let cwd: string;
const RUN = runSessionId('1b2c3d4e-0000-4000-8000-00000000abcd');
beforeEach(async () => {
  dir = await tempDir();
  await mkdir(join(dir.path, 'vault'));
  memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 'pi') });
  cwd = join(dir.path, 'repo');
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
const note = (text: string) => memory.remember(text, { cwd, kind: 'project', type: 'fact' }).id;
const rows = (session: string) =>
  (memory.db.prepare('SELECT * FROM recalls WHERE session = ? ORDER BY id').all(session) as Row[]) //
    .map((r) => ({
      refs: JSON.parse(String(r.refs)) as string[],
      cited: JSON.parse(String(r.cited)) as string[],
      applied: JSON.parse(String(r.applied)) as string[],
    }));
/** What a note's record and ranking read: recalled, used, cited, acted on. */
const counts = (id: number) => {
  const item = memory.items.get(id)!;
  return {
    injected: item.injected,
    uses: item.useCount,
    cited: item.cited,
    applied: item.applied,
  };
};
const UNUSED = { injected: 0, uses: 0, cited: 0, applied: 0 };

test('a run has one session id for memory, told apart from every session of a person', () => {
  expect(RUN).toBe('research:1b2c3d4e-0000-4000-8000-00000000abcd');
  expect(isRunSession(RUN)).toBe(true);
  for (const session of ['claude:abc', 'codex:abc', '019a5c1e-7b10', 'researcher'])
    expect(isRunSession(session)).toBe(false);
});

test("a run's search is logged as a search, and a note it cites is credited to it once", async () => {
  const ship = note('Deploy the upload service with `make ship`.');
  const retry = note('The upload service retries three times before it gives up.');
  const found = await memory.search('how do we deploy the upload service', { cwd, session: RUN });
  expect(found.items.map((i) => i.id)).toEqual(expect.arrayContaining([ship, retry]));
  // One row, of the run's own session, marked as a search an agent ran itself.
  expect(rows(RUN)).toEqual([
    { refs: found.items.map((i) => `m:${i.id}`), cited: [], applied: [] },
  ]);
  expect(memory.db.prepare(`SELECT count(*) AS n FROM recalls WHERE ${SEARCH_ROW}`).get()).toEqual({
    n: 1,
  });
  // Logging the search touched no note.
  expect([counts(ship), counts(retry)]).toEqual([UNUSED, UNUSED]);

  expect(memory.used(RUN, [`m:${ship}`])).toBe(1);
  expect(rows(RUN)[0]!.cited).toEqual([`m:${ship}`]);
  expect(counts(ship)).toEqual({ injected: 0, uses: 1, cited: 1, applied: 0 });
  expect(counts(retry)).toEqual(UNUSED);

  // The run's agents repeat themselves: an attempt, the lead's notebook, the report. A later
  // search that finds the note again changes nothing either. The note counts once for the run.
  expect(memory.used(RUN, [`m:${ship}`])).toBe(0);
  await memory.search('deploy the upload service again', { cwd, session: RUN });
  expect(memory.used(RUN, [`m:${ship}`, `m:${ship}`])).toBe(0);
  expect(counts(ship)).toEqual({ injected: 0, uses: 1, cited: 1, applied: 0 });
  expect(rows(RUN).map((r) => r.cited)).toEqual([[`m:${ship}`], []]);
  // Another note of the same search is credited when its turn comes.
  expect(memory.used(RUN, [`m:${ship}`, `m:${retry}`])).toBe(1);
  expect(counts(retry)).toMatchObject({ uses: 1, cited: 1 });

  // Another run is another session: the same note counts once for each.
  const other = runSessionId('second-run');
  await memory.search('deploy the upload service', { cwd, session: other });
  expect(memory.used(other, [`m:${ship}`])).toBe(1);
  expect(counts(ship)).toMatchObject({ uses: 2, cited: 2 });
});

test('a run is credited only for a note one of its own searches found', async () => {
  const ship = note('Deploy the upload service with `make ship`.');
  const logs = note('Zebra quartz logs go to /var/log/zebra.');
  // MyPi showed `logs` to a person's session, and another run found it. This run did not.
  memory.db
    .prepare('INSERT INTO recalls(session, at, refs, tokens) VALUES (?, ?, ?, 10)')
    .run('claude:c1', Date.now(), JSON.stringify([`m:${logs}`]));
  await memory.search('zebra quartz logs', { cwd, session: runSessionId('another-run') });
  const found = await memory.search('deploy the upload service', { cwd, session: RUN });
  expect(found.items.map((i) => i.id)).toEqual([ship]);

  // A note nobody showed this run, an id that names no note, and what is no note id at all.
  expect(memory.used(RUN, [`m:${logs}`, 'm:99999', 'e:1', 'm:x'])).toBe(0);
  expect(counts(logs)).toEqual(UNUSED);
  expect(rows(RUN)).toEqual([{ refs: [`m:${ship}`], cited: [], applied: [] }]);
  expect(rows('claude:c1')[0]!.cited).toEqual([]);
  // Before any search of its own a run can cite nothing.
  expect(memory.used(runSessionId('no-search-yet'), [`m:${ship}`])).toBe(0);
  expect(counts(ship)).toEqual(UNUSED);

  // The one it was shown still counts, beside the ones that do not.
  expect(memory.used(RUN, [`m:${logs}`, `m:${ship}`])).toBe(1);
  expect(counts(ship)).toMatchObject({ uses: 1, cited: 1 });
  expect(counts(logs)).toEqual(UNUSED);
});

test("a run's rows change none of a person's numbers: it is counted as its own agent", async () => {
  const ship = note('Deploy the upload service with `make ship`.');
  const retry = note('The upload service retries three times before it gives up.');
  const now = Date.now();
  // A person's sessions: MyPi showed notes unasked, one was cited; Claude Code also searched.
  const shown = (session: string, refs: number[], cited: number[], search = false) =>
    memory.db
      .prepare(
        'INSERT INTO recalls(session, at, refs, tokens, cited, why) VALUES (?, ?, ?, 10, ?, ?)',
      )
      .run(
        session,
        now,
        JSON.stringify(refs.map((id) => `m:${id}`)),
        JSON.stringify(cited.map((id) => `m:${id}`)),
        JSON.stringify(refs.map((id) => ({ ref: `m:${id}`, via: search ? 'search' : 'match' }))),
      );
  memory.db
    .prepare(
      `INSERT INTO sessions(id, file, cwd, started, last_activity, agent) VALUES ('s-pi', '/x/s.jsonl', ?, ?, ?, 'pi')`,
    )
    .run(cwd, now, now);
  shown('s-pi', [ship, retry], [ship]);
  shown('claude:c1', [ship], []);
  shown('claude:c1', [retry], [retry], true);
  const before = loggedUse(memory, now - 1000);
  expect(before.map((use) => use.agent)).toEqual(['claude-code', 'pi']);

  // The run searches twice and cites a note.
  await memory.search('deploy the upload service', { cwd, session: RUN });
  await memory.search('upload service retries', { cwd, session: RUN });
  expect(memory.used(RUN, [`m:${ship}`])).toBe(1);
  const found = rows(RUN).reduce((n, row) => n + row.refs.length, 0);
  expect(found).toBeGreaterThanOrEqual(2);

  const after = loggedUse(memory, now - 1000);
  // Every agent of a person reads as before, to the number.
  expect(after.filter((use) => use.agent !== RUN_AGENT)).toEqual(before);
  // The run is named, never "unknown", and nothing of it counts as shown unasked.
  expect(after.find((use) => use.agent === RUN_AGENT)).toEqual({
    agent: 'research',
    recalls: 0,
    shown: 0,
    cited: 0,
    applied: 0,
    searches: 2,
    found,
    foundCited: 1,
  });
  expect(after.some((use) => use.agent === 'unknown')).toBe(false);

  // "Acted on" reads only what MyPi showed unasked, so never a run's rows.
  expect(recordApplied(memory.db, RUN, [{ at: Date.now() + 1000, text: '$ make ship' }])).toBe(0);
  expect(rows(RUN).every((row) => row.applied.length === 0)).toBe(true);
  expect(counts(ship)).toMatchObject({ injected: 0, applied: 0 });

  // The newest recall of all is the run's: a search, under the run's own name.
  expect(memory.lastRecall()).toMatchObject({ session: RUN });
  expect(memory.lastRecall()!.why[0]).toMatchObject({ via: 'search' });
  expect(memory.lastRecall('s-pi')).toMatchObject({ session: 's-pi', cited: [`m:${ship}`] });
});
