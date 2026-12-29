import { cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { MeResponse } from '@mypi/protocol';
import { api } from '../helpers/backend.js';
import {
  annsComputers,
  note,
  notesIn,
  session,
  settle,
  where,
  work,
  type Computer,
} from '../helpers/two-computers.js';

// `mypi cloud off` is the word of one account (0.35.8). Another one that signs in on the same computer has the same
// notes there, and projects of its own on the server. Nothing of those goes by it.
let ann: Awaited<ReturnType<typeof annsComputers>>;
beforeEach(async () => {
  ann = await annsComputers();
});
afterEach(() => ann.close());

const SITE = 'github.com/acme/site';
const HERS = 'Written before by Ann';
/** What one account has on the server, in words. */
async function wordsOf(token: string) {
  const { body } = await api<MeResponse>(ann.server.base, token, 'GET', 'me', undefined, 3);
  const ids = new Set(body.projects.map((p) => p?.id));
  return ann.server
    .records()
    .filter((r) => ids.has(r.project) && !r.deleted)
    .map((r) => `${r.kind}: ${String(r.data.text ?? r.data.summary)}`)
    .sort();
}
/** Ann has the project at the desk, and switches it off. */
async function siteOff(desk: Computer) {
  const at = await ann.repository(SITE, 'desk', 'site');
  note(desk, at, HERS);
  await work(desk, at);
  await settle(desk);
  await desk.route('/cloud/off', { cwd: at });
  await settle(desk);
  expect(ann.words()).toEqual([]);
  return at;
}

it.each(['another person', 'her own account for work'])(
  '%s signs in there, and has the same repository on another computer: it goes on syncing',
  async (who) => {
    const desk = await ann.computer('desk');
    const at = await siteOff(desk);
    ann.stop(desk);
    const other = await ann.server.person(
      who === 'another person' ? 'Ben' : 'Ann',
      'b@example.com',
    );
    const lap = await ann.computer('other-lap', undefined, other.token);
    const copy = ann.clone(at, SITE, 'other-lap', 'site');
    note(lap, copy, 'Written on the other laptop');
    const kept = note(lap, copy, 'Kept on the other laptop');
    await lap.route('/memory/private', { id: kept.id });
    session(lap, copy, 'A session on the other laptop');
    await work(lap, copy);
    await settle(lap);
    const before = await wordsOf(other.token);
    expect(before).toHaveLength(3);
    // Nobody works in the folder at the desk, and nobody says anything.
    const again = await ann.computer('desk', undefined, other.token);
    await settle(again, lap);
    expect(await wordsOf(other.token)).toEqual(before);
    expect(await where(lap, copy)).toMatchObject({ off: false });
  },
);

it('she signs in with another account in between, and says "on" at the laptop meanwhile: that stands', async () => {
  const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
  const at = await siteOff(desk);
  const copy = ann.clone(at, SITE, 'lap', 'site');
  await settle(lap);
  note(lap, copy, 'Written at the laptop');
  await work(lap, copy);
  ann.stop(desk);
  const other = await ann.server.person('Ann', 'ann@work.example.com');
  const between = await ann.computer('desk', undefined, other.token);
  await settle(between);
  ann.stop(between);
  await lap.route('/cloud/on', { cwd: copy });
  await settle(lap);
  expect(ann.words()).toContain('Written at the laptop');
  const back = await ann.computer('desk');
  await settle(back, lap);
  expect(await where(lap, copy)).toMatchObject({ off: false, personal: true });
  expect(ann.words()).toEqual(['Written at the laptop', HERS].sort());
  expect(notesIn(back, at)).toContain('Written at the laptop');
});

it('what she keeps of a team’s project stays hers, when another account was signed in for a while', async () => {
  const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
  const at = await siteOff(desk);
  const copy = ann.clone(at, SITE, 'lap', 'site');
  // A team has the repository since.
  const ben = await ann.server.person('Ben', 'ben@example.com');
  const post = async (path: string, body: object) =>
    (await api<{ id: string }>(ann.server.base, ben.token, 'POST', path, body, 3)).body;
  const team = await post('teams', { name: 'Acme' });
  await post('projects', { name: 'site', remote: SITE, team: team.id });
  await ann.server.joinTeam!(team.id, ann.ann.id);
  await settle(desk, lap);
  const kept = note(desk, at, 'Ben is slow');
  await desk.route('/memory/private', { id: kept.id });
  session(desk, at, 'Talked to the client');
  await settle(desk, lap);
  expect(notesIn(lap, copy)).toContain('Ben is slow');
  ann.stop(desk);
  const other = await ann.server.person('Ann', 'ann@work.example.com');
  const between = await ann.computer('desk', undefined, other.token);
  await settle(between);
  ann.stop(between);
  const back = await ann.computer('desk');
  await settle(back, lap);
  await settle(back, lap);
  expect(notesIn(lap, copy)).toContain('Ben is slow');
  const hers = await wordsOf(ann.ann.token);
  expect(hers).toEqual(
    expect.arrayContaining(['note: Ben is slow', 'summary: Talked to the client']),
  );
});

it('signed out, it counts here, and the server hears of it when she signs in again', async () => {
  const desk = await ann.computer('desk');
  const at = await ann.repository(SITE, 'desk', 'site');
  note(desk, at, HERS);
  await work(desk, at);
  await settle(desk);
  // As `mypi logout` leaves it: the token is gone, and the service reads that anew.
  const config = join(desk.root, 'config');
  cpSync(config, `${config}-before`, { recursive: true });
  rmSync(config, { recursive: true, force: true });
  await desk.route('/team/reload').catch(() => {});
  expect(await desk.route('/cloud/off', { cwd: at })).toEqual({
    name: 'site',
    deleted: false,
    later: true,
    signedOut: true,
  });
  expect(await where(desk, at)).toMatchObject({ off: true });
  expect(ann.words()).toEqual([HERS]);
  cpSync(`${config}-before`, config, { recursive: true });
  await desk.route('/team/reload');
  await settle(desk);
  expect(ann.words()).toEqual([]);
  expect(notesIn(desk, at)).toEqual([HERS]);
});

it('off on a new computer, before anybody ever signed in there: it is hers once she does', async () => {
  const lap = await ann.computer('lap');
  const copy = await ann.repository(SITE, 'lap', 'site');
  note(lap, copy, HERS);
  await work(lap, copy);
  await settle(lap);
  expect(ann.words()).toEqual([HERS]);
  const desk = await ann.computer('desk');
  const at = ann.clone(copy, SITE, 'desk', 'site');
  const signIn = ['config', 'state'].map((name) => join(desk.root, name));
  for (const one of signIn) {
    cpSync(one, `${one}-later`, { recursive: true });
    rmSync(one, { recursive: true, force: true });
  }
  await desk.route('/team/reload').catch(() => {});
  desk.memory.db.exec("DELETE FROM meta WHERE key = 'team.me'");
  await work(desk, at);
  note(desk, at, 'Nobody is to read this');
  expect(await desk.route('/cloud/off', { cwd: at })).toMatchObject({
    later: true,
    signedOut: true,
  });
  for (const one of signIn) cpSync(`${one}-later`, one, { recursive: true });
  await desk.route('/team/reload');
  await settle(desk, lap, desk);
  expect(ann.words()).toEqual([]);
  expect(await where(lap, copy)).toMatchObject({ off: true });
  expect(notesIn(desk, at)).toEqual(['Nobody is to read this', HERS]);
});

it('she turns it on for her account at work, on the same computer: for her own it is off, and says so', async () => {
  const desk = await ann.computer('desk');
  const at = await siteOff(desk);
  ann.stop(desk);
  const other = await ann.server.person('Ann', 'ann@work.example.com');
  const atWork = await ann.computer('desk', undefined, other.token);
  await settle(atWork);
  await atWork.route('/cloud/on', { cwd: at });
  await settle(atWork);
  expect(await wordsOf(other.token)).toEqual([`note: ${HERS}`]);
  expect(await where(atWork, at)).toMatchObject({ off: false, personal: true });
  ann.stop(atWork);
  const back = await ann.computer('desk');
  await work(back, at);
  await settle(back);
  expect(await where(back, at)).toMatchObject({ off: true, synced: null });
  expect(await wordsOf(ann.ann.token)).toEqual([]);
  expect(await wordsOf(other.token)).toEqual([`note: ${HERS}`]);
});
