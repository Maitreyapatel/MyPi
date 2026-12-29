/**
 * The server did what a push asked, and its answer never came: a train, a closed lid. What she changes after that has to
 * reach her other computer (0.35.9). Before, the server took it for the first push again, and undid it.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PushOp } from '@mypi/protocol';
import { TeamError } from '@mypi/team';
import {
  annsComputers,
  note,
  notesIn,
  settle,
  work,
  type Computer,
} from '../helpers/two-computers.js';

const SITE = 'github.com/acme/site';
let ann: Awaited<ReturnType<typeof annsComputers>>;
let desk: Computer;
let lap: Computer;
let at: string;
let copy: string;
let id: number;
beforeEach(async () => {
  ann = await annsComputers();
  [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
  at = await ann.repository(SITE, 'desk', 'site');
  copy = ann.clone(at, SITE, 'lap', 'site');
  id = note(desk, at, 'Old words').id;
  await work(desk, at);
  await settle(desk, lap);
  await work(lap, copy);
  await settle(lap, desk);
});
afterEach(() => ann.close());

type Link = { request(...a: unknown[]): Promise<unknown> };
const syncNow = async (who: Computer) => {
  who.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
  await who.sync.sync().catch(() => {});
};
/** One sync whose pushes arrive, and whose answers do not. What was sent. */
async function unanswered(who: Computer) {
  const link = who.sync.api! as unknown as Link;
  const real = link.request.bind(link);
  const sent: PushOp[] = [];
  link.request = async (...args) => {
    const answer = await real(...args);
    if (args[1] !== 'push') return answer;
    sent.push(...(args[2] as { ops: PushOp[] }).ops);
    throw new TeamError(0, 'The answer was lost');
  };
  await syncNow(who);
  link.request = real;
  expect(sent).not.toEqual([]);
  return sent;
}
const words = (text: string) => desk.memory.items.update(id, { text }, 'edit', 'user');
const keep = () => desk.route('/memory/private', { id });
const statuses = (who: Computer) =>
  (who.memory.db.prepare('SELECT status FROM items').all() as { status: string }[]).map(
    (row) => row.status,
  );
async function settled() {
  for (let i = 0; i < 2; i++) for (const who of [desk, lap]) await syncNow(who);
}

it.each([
  ['a note she keeps', true],
  ['a note of the project', false],
])('%s: new words after the lost answer reach the laptop', async (_, kept) => {
  if (kept) await keep();
  else words('Middle words');
  await unanswered(desk);
  words('New words');
  await settled();
  for (const [who, folder] of [
    [desk, at],
    [lap, copy],
  ] as const)
    expect(notesIn(who, folder)).toEqual(['New words']);
  expect(ann.words()).toContain('New words');
});

it('marked wrong after the lost answer: it stays so on both', async () => {
  await keep();
  await unanswered(desk);
  desk.memory.items.update(id, { status: 'retired' }, 'wrong', 'user');
  await settled();
  for (const who of [desk, lap]) expect(statuses(who)).toEqual(['retired']);
});
it('back to the words that went first, after two lost answers: those count', async () => {
  words('First');
  await unanswered(desk);
  words('Second');
  await unanswered(desk);
  words('First');
  await settled();
  expect(notesIn(lap, copy)).toEqual(['First']);
  expect(notesIn(desk, at)).toEqual(['First']);
});

it('nothing changed since: a note is found there and not sent again', async () => {
  words('New words');
  await unanswered(desk);
  await settled();
  expect(notesIn(lap, copy)).toEqual(['New words']);
  expect(desk.memory.db.prepare('SELECT uid FROM team_outbox').all()).toEqual([]);
});

it('a comment goes again under the same id, and is there once', async () => {
  const team = String(desk.sync.projects()[0]!.id);
  const uid = String(desk.memory.items.get(id)!.uid);
  desk.sync.comment(team, `note:${uid}`, 'Since when?');
  const [first] = await unanswered(desk);
  const [again] = await unanswered(desk);
  expect(again).toEqual(first);
  await settled();
  expect(ann.words('comment')).toEqual(['Since when?']);
});
