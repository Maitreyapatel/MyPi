import { afterEach, beforeEach, expect, it } from 'vitest';
import { annsComputers, note, settle, work, type Computer } from '../helpers/two-computers.js';

// The topic maker keeps in the journal where it put a note, without the note's words (0.38.1). Since 0.35.8 a push read that
// entry as an earlier state of the note, failed on its missing words, and nothing more went from the computer.
let ann: Awaited<ReturnType<typeof annsComputers>>;
let desk: Computer;
let at = '';
const SITE = 'github.com/acme/site';
const OLD = 'The port is 8080';
const NEW = 'The port is 9443';
const LATER = 'Deploys run from main';
beforeEach(async () => {
  ann = await annsComputers();
  desk = await ann.computer('desk');
  at = await ann.repository(SITE, 'desk', 'site');
});
afterEach(() => ann.close());

it('a note the topic maker placed goes when it changes, and so does what waits behind it', async () => {
  const mine = note(desk, at, OLD);
  await work(desk, at);
  await settle(desk);
  const text = (words: string) =>
    ann.server
      .records()
      .some((r) => r.uid.startsWith(mine.uid!.slice(0, 10)) && r.data?.text === words);
  expect(text(OLD)).toBe(true);
  desk.memory.items.setTopics([{ id: mine.id, topic: 7, by: 'auto' }], 'curate:test', 'curate');
  desk.memory.items.update(mine.id, { text: NEW } as never, 'edit', 'user');
  note(desk, at, LATER);
  await settle(desk);
  expect(text(NEW)).toBe(true);
  expect(ann.server.records().some((r) => r.data?.text === LATER)).toBe(true);
  expect(desk.sync.pending().count).toBe(0);
});
