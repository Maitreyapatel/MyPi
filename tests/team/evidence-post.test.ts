// Evidence cards on pull requests (0.33, STEP1 E3 and E4), through the stand-in server. Nothing
// leaves the computer until its person said so for that project; every path that sends asks
// `maySend` first. Made-up people and a made-up repository: Ann, Bob, acme/api.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { cachedProjectIdentity } from '@mypi/memory';
import { TaskStore } from '@mypi/research';
import {
  cardStatus,
  localProjectId,
  pullLink,
  type CardNow,
  type Evidence,
  type EvidenceV1,
} from '@mypi/shared';
import { maySend, type EvidenceChoice, type EvidencePending, type EvidenceSent } from '@mypi/team';
import { addressLine, sentLines } from '../../apps/mypi/src/commands/evidence.js';
import { standing } from '../../apps/web/src/evidence/evidence.js';
import { startBackend, type Backend } from '../helpers/backend.js';
import {
  codeHere,
  COMMIT,
  LATER,
  notesOf,
  rulesRecord,
  runRecord,
  SESSION_COMMIT,
  sessionRecord,
} from '../helpers/evidence-cards.js';
import type { FakeTeamServer } from '../helpers/fake-team-server.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

const QUIET = 150;
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend & { fake?: FakeTeamServer };
let fake: FakeTeamServer;
let ann: Awaited<ReturnType<typeof teamPerson>>;
let repo: string;
/** The project's id on the server, and on Ann's computer. */
let team: string;
let project: string;
/** What `/evidence/get` builds now: Ann's run on `ann/test-speed`, judged on the code here. */
let built: { evidence: Evidence | null; now: CardNow };
/** What a folder's work builds, when it is not the run's card (a newer session check): else `built`. */
let inFolder: { evidence: Evidence | null; now: CardNow } | null;
const BRANCH = 'ann/test-speed';
/** Tell the team plugin of checks the snapshot step recorded, as the background service does. */
let recorded: (
  checks: { session: string; cwd: string | null; branch: string | null; seen: boolean }[],
) => void;
const checked = () => recorded([{ session: 's1', cwd: repo, branch: BRANCH, seen: true }]);

const record = () => runRecord();
/** The code in the folder: as the record covers it, or with one file changed after the check. */
const code = (changed = false): CardNow => {
  const files = record().covers.files.map((f, i) =>
    changed && i === 0 ? { ...f, id: '5'.repeat(40) } : f,
  );
  return { by: 'computer', head: changed ? LATER : COMMIT, files, total: files.length };
};
const answerOf = (b: Record<string, unknown> = {}) => {
  const { evidence: e, now } = (b.run ? null : inFolder) ?? built;
  const verdict = e ? cardStatus(e, now) : { status: 'none' as const, why: [] };
  return {
    evidence: e,
    status: verdict.status,
    why: verdict.why,
    card: e ? '<!-- mypi-evidence v1 -->' : null,
    summary: [],
    source: e?.source ?? null,
    ref: e?.ref ?? null,
    branch: e?.branch ?? BRANCH,
    files: [],
    now,
  };
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Wait until a condition holds (the refresh waits `QUIET` ms of quiet first). */
const until = async (ok: () => boolean | Promise<boolean>, ms = 3000) => {
  for (let t = 0; t < ms; t += 25) {
    if (await ok()) return true;
    await wait(25);
  }
  return ok();
};
/** What the server last said of the card, as `/evidence/get` shows it. */
const posted = async () =>
  (await ann.route<{ posted: Record<string, unknown> | null }>('/evidence/get', { cwd: repo }))
    .posted;
/** Wait until the card's last known state matches. */
const postedIs = (want: Record<string, unknown>) =>
  until(async () => {
    const now = await posted();
    return !!now && Object.entries(want).every(([k, v]) => now[k] === v);
  });
/** Every request that sent a card, and every one that asked about one. */
const posts = () =>
  fake.seen.filter((s) => /^projects\/[^/]+\/evidence$/.test(s.path) && s.method === 'POST');
const asks = () =>
  fake.seen.filter((s) => /^projects\/[^/]+\/evidence/.test(s.path) && s.method === 'GET');
const choose = (post: string) => ann.route<EvidenceChoice>('/evidence/choose', { cwd: repo, post });
const choice = () => ann.route<EvidenceChoice>('/evidence/choice', { cwd: repo });
const pending = () => ann.route<EvidencePending>('/evidence/pending');
/** A turn of an agent ended in the repository: the hook route only schedules a refresh. */
const turnEnded = () =>
  ann.route('/agent/stop', { agent: 'claude-code', session: 's1', cwd: repo });

beforeEach(async (ctx) => {
  dir = await tempDir();
  server = await startBackend(dir.path);
  // These tests open pull requests and push to them: only the stand-in can play GitHub.
  if (!server.fake) {
    await server.close();
    await dir.cleanup();
    return ctx.skip();
  }
  fake = server.fake;
  repo = await gitRepo(join(dir.path, 'api'), { 'a.txt': 'a' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  built = { evidence: record(), now: code() };
  inFolder = null;
  const a = await server.person('Ann', 'ann@example.com');
  ann = await teamPerson(dir.path, server.base, 'ann', a.token, repo, {
    setup: (routes) => {
      routes.set('/evidence/get', (b) => answerOf(b));
      // The hook route as the background service has it: it answers at once.
      routes.set('/agent/stop', () => ({ ok: true }));
      routes.set('/agent/start', () => ({ ok: true }));
      routes.set('/session/idle', () => ({ ok: true }));
      // Ann's runs are not on this computer: its research has nothing to share.
      routes.set('/research/snapshot', () => null);
    },
    evidence: { quietMs: QUIET },
    onChecks: (listener) => void (recorded = listener),
  });
  const shared = await ann.route<{ project: { id: string } }>('/team/share', { cwd: repo });
  team = shared.project.id;
  project = ann.memory.project(repo).id;
  for (const names of [record(), rulesRecord()]) await notesOf(names, ann.sync, team);
});
afterEach(async () => {
  if (!server.fake) return;
  ann.sync.stop();
  ann.memory.close();
  await server.close();
  await dir.cleanup();
});

describe('maySend: the one function that decides', () => {
  it('answers no, ask or yes for every case', async () => {
    // The project of a card is its repository's, the same as the folder's.
    expect(localProjectId('github.com/acme/api')).toBe(project);
    expect(cachedProjectIdentity(repo).id).toBe(project);
    // No project, or one that syncs to no server: nothing may leave.
    expect(maySend(ann.sync, null)).toBe('no');
    expect(maySend(ann.sync, localProjectId('github.com/acme/web'))).toBe('no');
    expect(
      await ann.route('/evidence/choice', { project: localProjectId('github.com/acme/web') }),
    ).toMatchObject({ may: 'no', off: 'no-server', connected: false, open: false });
    // Never asked: "ask", and the one-time question is open.
    expect(maySend(ann.sync, project)).toBe('ask');
    expect(await choice()).toMatchObject({
      project,
      name: 'api',
      choice: null,
      default: 'ask',
      open: true,
      connected: true,
      offered: true,
      may: 'ask',
      off: null,
    });
    expect((await choose('always')).may).toBe('yes');
    expect(maySend(ann.sync, project)).toBe('yes');
    expect(await choose('ask')).toMatchObject({ may: 'ask', open: false });
    expect(await choose('never')).toMatchObject({ may: 'no', off: 'never' });
    // The setting is the answer for projects without one of their own.
    ann.memory.db.prepare('DELETE FROM evidence_choices').run();
    ann.memory.updateSettings({ evidencePost: 'never' } as never);
    expect(await choice()).toMatchObject({ choice: null, may: 'no', off: 'never', open: false });
    ann.memory.updateSettings({ evidencePost: 'always' } as never);
    expect(await choice()).toMatchObject({ choice: null, may: 'yes', open: false });
    // A server without `evidence-post` posts nothing, whatever the answer.
    fake.noEvidencePost = true;
    ann.sync.forgetInfo();
    await ann.sync.sync();
    expect(await choice()).toMatchObject({ may: 'no', off: 'not-offered', offered: false });
    fake.noEvidencePost = false;
    ann.sync.forgetInfo();
    await ann.sync.sync();
    expect(maySend(ann.sync, project)).toBe('yes');
    // Signed out, or stopped: no server to send to.
    ann.sync.stop();
    expect(await choice()).toMatchObject({ may: 'no', off: 'no-server', connected: false });
  });

  it('a folder with no git remote has no pull requests', async () => {
    const folder = join(dir.path, 'notes');
    mkdirSync(folder);
    const shared = await ann.route<{ project: { id: string } }>('/team/share', { cwd: folder });
    expect(shared.project.id).toBeTruthy();
    const local = ann.memory.project(folder).id;
    expect(await ann.route('/evidence/choice', { project: local })).toMatchObject({
      may: 'no',
      off: 'no-repository',
    });
  });

  it('only the person answers and posts: never an agent', async () => {
    const attempt = (path: string, body: Record<string, unknown>) =>
      Promise.resolve().then(() => ann.route(path, body));
    await expect(
      attempt('/evidence/choose', { cwd: repo, post: 'always', agent: 'claude-code' }),
    ).rejects.toThrow('Only the person decides');
    await expect(attempt('/evidence/post', { cwd: repo, agent: 'pi' })).rejects.toThrow(
      'Only the person decides',
    );
    await expect(attempt('/evidence/choose', { cwd: repo, post: 'often' })).rejects.toThrow(
      '"often" is not an answer.',
    );
    expect(await choice()).toMatchObject({ choice: null, open: true });
    expect(posts()).toEqual([]);
  });
});

describe('ask (the default)', () => {
  it('sends nothing by itself; the card waits, and the person posts it', async () => {
    await turnEnded();
    await wait(QUIET * 3);
    expect(posts()).toEqual([]);
    // The card waits for the person's answer to the one-time question.
    expect(await ann.route('/evidence/get', { cwd: repo })).toMatchObject({
      ready: true,
      posted: null,
      choice: { may: 'ask', open: true },
    });
    // 0.33 C5: with the folder it was built in, so Today can open it and post it.
    expect(await pending()).toMatchObject({
      questions: [{ project, name: 'api', branch: BRANCH, status: 'complete', cwd: repo }],
      waiting: [],
    });
    // Settings lists no project with an answer of its own yet.
    expect(await ann.route('/evidence/choices')).toEqual({ default: 'ask', projects: [] });
    // Before the answer, even the person's own post waits for it.
    expect(await ann.route('/evidence/post', { cwd: repo })).toMatchObject({
      state: 'held',
      why: 'question',
    });
    await choose('ask');
    expect(await pending()).toMatchObject({
      questions: [],
      waiting: [{ branch: BRANCH, cwd: repo }],
    });
    // Settings lists the project and its answer, beside the answer for the rest.
    expect(await ann.route('/evidence/choices')).toMatchObject({
      default: 'ask',
      projects: [{ project, name: 'api', choice: 'ask', may: 'ask', open: false }],
    });
    await turnEnded();
    await wait(QUIET * 3);
    expect(posts()).toEqual([]);
    // The person's own act: no pull request yet, so the server keeps it.
    expect(await ann.route('/evidence/post', { cwd: repo })).toMatchObject({ state: 'waiting' });
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.body).toEqual({
      evidence: record(),
      now: { head: COMMIT, files: record().covers.files, total: 2 },
    });
    expect(await pending()).toMatchObject({ waiting: [] });
    // The pull request opens: the server posts it and says so on the live channel.
    fake.openPull(team, BRANCH, 482, COMMIT);
    expect(await postedIs({ state: 'posted' })).toBe(true);
    expect(await posted()).toMatchObject({
      state: 'posted',
      status: 'complete',
      pr: 482,
      url: 'https://github.com/acme/api/pull/482',
    });
    // Asking again with the same card sends nothing new.
    expect(await ann.route('/evidence/post', { cwd: repo })).toMatchObject({
      state: 'posted',
      pr: 482,
      same: true,
    });
    expect(posts()).toHaveLength(1);
  });
});

describe('always', () => {
  it('a recorded check sends once after a quiet minute; the same card is not sent again', async () => {
    await choose('always');
    fake.openPull(team, BRANCH, 482, COMMIT);
    await turnEnded();
    // Nothing goes before the work has been quiet for a while.
    expect(posts()).toEqual([]);
    expect(await until(() => posts().length === 1)).toBe(true);
    expect(await postedIs({ state: 'posted', status: 'complete', pr: 482 })).toBe(true);
    // Another turn with the same work: the same card, so nothing is sent.
    await turnEnded();
    await wait(QUIET * 3);
    expect(posts()).toHaveLength(1);
    // A new edit makes it partial: it goes again, as partial.
    built = { evidence: record(), now: code(true) };
    fake.openPull(team, BRANCH, 482, LATER, [COMMIT, LATER]);
    await turnEnded();
    expect(await until(() => posts().length === 2)).toBe(true);
    expect(await postedIs({ status: 'partial' })).toBe(true);
  });

  it('a recorded check sends after the work is quiet: a newer check or edit makes it wait', async () => {
    await choose('always');
    fake.openPull(team, BRANCH, 482, COMMIT);
    // An edit that comes after the check, as the index will read it.
    const at = Date.now() + 300;
    ann.memory.db
      .prepare(
        "INSERT INTO session_checks(session, at, kind, cwd, branch) VALUES ('s1', ?, 'edit', ?, ?)",
      )
      .run(at, repo, BRANCH);
    checked();
    await wait(QUIET * 2);
    expect(posts()).toEqual([]);
    expect(await until(() => posts().length === 1)).toBe(true);
    expect(Date.now()).toBeGreaterThanOrEqual(at + QUIET);
    // A check whose code was not kept (no repository) schedules nothing.
    recorded([{ session: 's1', cwd: repo, branch: null, seen: false }]);
    await wait(QUIET * 3);
    expect(posts()).toHaveLength(1);
  });

  it("the end of a Pi turn schedules a refresh of its session's folder", async () => {
    await choose('always');
    fake.openPull(team, BRANCH, 482, COMMIT);
    ann.memory.db
      .prepare("INSERT INTO sessions(id, file, cwd) VALUES ('pi-1', 'pi-1.jsonl', ?)")
      .run(repo);
    // Pi says only which session went idle.
    await ann.route('/session/idle', { session: 'pi-1' });
    expect(await until(() => posts().length === 1)).toBe(true);
    // A session MyPi does not know names no folder: nothing.
    await ann.route('/session/idle', { session: 'pi-unknown' });
    await wait(QUIET * 3);
    expect(posts()).toHaveLength(1);
  });

  it('never sends a card with no evidence by itself', async () => {
    await choose('always');
    // A card that says "none": a check that failed, nothing measured.
    const failed = record();
    failed.checks = failed.checks.map((c) => ({ ...c, result: 'failed' as const }));
    failed.measure = null;
    built = { evidence: failed, now: code() };
    expect(cardStatus(failed, code()).status).toBe('none');
    await turnEnded();
    await wait(QUIET * 3);
    expect(posts()).toEqual([]);
    // Only the person's own act posts it.
    fake.openPull(team, BRANCH, 482, COMMIT);
    expect(await ann.route('/evidence/post', { cwd: repo })).toMatchObject({
      state: 'posted',
      status: 'none',
    });
  });

  it('a finished run with a kept result schedules a refresh of its card', async () => {
    await choose('always');
    ann.fire({ type: 'research.done', task: 'test-speed' });
    expect(await until(() => posts().length === 1)).toBe(true);
  });

  it('the card of a run that read all her notes goes only when she posts it herself (0.35)', async () => {
    const runs = new TaskStore(ann.memory.db);
    const run = (isPrivate: boolean) => {
      runs.remove('test-speed');
      runs.create({
        ...{ id: 'test-speed', name: 'speed', project, repo, specPath: '', specHash: '' },
        ...{ spec: {}, kind: 'optimize', isolation: 'worktree', direction: null },
        private: isPrivate,
      });
    };
    await choose('always');
    run(true);
    ann.fire({ type: 'research.done', task: 'test-speed' });
    checked();
    await wait(QUIET * 3);
    expect(posts()).toEqual([]);
    // Nor does Today ask her to post it.
    await choose('ask');
    checked();
    await wait(QUIET * 3);
    expect((await pending()).waiting).toEqual([]);
    // Hers to do, and one that read what the team has goes by itself.
    await ann.route('/evidence/post', { cwd: repo });
    expect(posts()).toHaveLength(1);
    await choose('always');
    run(false);
    built = { evidence: { ...record(), branch: 'ann/other' }, now: code() };
    ann.fire({ type: 'research.done', task: 'test-speed' });
    expect(await until(() => posts().length === 2)).toBe(true);
  });

  it('sends nothing while this computer sends nothing (signed out)', async () => {
    await choose('always');
    ann.sync.stop();
    await turnEnded();
    await wait(QUIET * 3);
    expect(posts()).toEqual([]);
  });

  it('a refusal shown as worded; "not pushed" is tried again, others wait for a change', async () => {
    await choose('always');
    // The checked commit is not in the pull request yet: it passes by itself.
    fake.openPull(team, BRANCH, 482, 'f'.repeat(40));
    expect(await ann.route('/evidence/post', { cwd: repo })).toMatchObject({
      state: 'refused',
      retry: true,
      message:
        'The checked commit is not in pull request 482 yet. Push the branch, and MyPi tries again.',
    });
    // Pushed: the next refresh tries again, quietly, and it is posted.
    fake.openPull(team, BRANCH, 482, COMMIT, ['f'.repeat(40), COMMIT]);
    await turnEnded();
    expect(await until(() => posts().length === 2)).toBe(true);
    expect(await postedIs({ state: 'posted' })).toBe(true);
    // Any other refusal: shown as the server words it, and not tried again for the same card.
    built = { evidence: record(), now: code(true) };
    fake.refuseEvidence = { status: 403, message: 'This repository is not connected to MyPi.' };
    await turnEnded();
    expect(await until(() => posts().length === 3)).toBe(true);
    expect(
      await postedIs({ state: 'refused', message: 'This repository is not connected to MyPi.' }),
    ).toBe(true);
    expect(await pending()).toMatchObject({
      refused: [{ branch: BRANCH, message: 'This repository is not connected to MyPi.' }],
    });
    await turnEnded();
    await wait(QUIET * 3);
    expect(posts()).toHaveLength(3);
    // Something changed: it goes again.
    built = { evidence: { ...record(), goal: 'Make the tests faster.' }, now: code(true) };
    await turnEnded();
    expect(await until(() => posts().length === 4)).toBe(true);
  });

  it('a card marked partial after a push is refreshed once', async () => {
    await choose('always');
    fake.openPull(team, BRANCH, 482, COMMIT);
    expect(await ann.route('/evidence/post', { cwd: repo })).toMatchObject({ state: 'posted' });
    // Someone pushed to the pull request: the server marks the card partial and says so.
    fake.markPartial(team, BRANCH, LATER);
    expect(await until(() => posts().length === 2)).toBe(true);
    expect(await postedIs({ state: 'posted', marked: false })).toBe(true);
    expect((await pending()).marked).toEqual([]);
    // The same marking again: no second refresh.
    fake.markPartial(team, BRANCH, LATER);
    await wait(QUIET * 3);
    expect(posts()).toHaveLength(2);
  });

  it("a run's card is not built again once a newer session check covers the branch (B5 F4)", async () => {
    await choose('always');
    fake.openPull(team, BRANCH, 482, COMMIT);
    // The run finished: its card goes, kept as built from the run.
    ann.fire({ type: 'research.done', task: 'test-speed' });
    expect(await until(() => posts().length === 1)).toBe(true);
    expect(await postedIs({ state: 'posted' })).toBe(true);
    // A new commit, and the tests passed on it: the folder's card is now the session's.
    const session = { ...sessionRecord(), ref: 'claude:s1', branch: BRANCH };
    inFolder = { evidence: session, now: codeHere(session) };
    fake.openPull(team, BRANCH, 482, SESSION_COMMIT, [COMMIT, SESSION_COMMIT]);
    checked();
    expect(await until(() => posts().length === 2)).toBe(true);
    expect((posts()[1]!.body as { evidence: EvidenceV1 }).evidence.source).toBe('session');
    expect(await postedIs({ state: 'posted', status: 'complete' })).toBe(true);
    // A push marks it partial: the refresh builds the folder's card, not the run's again.
    fake.markPartial(team, BRANCH, LATER);
    expect(await until(() => posts().length === 3)).toBe(true);
    expect((posts()[2]!.body as { evidence: EvidenceV1 }).evidence.source).toBe('session');
  });

  it('asks the server when the project is used again, and refreshes a card marked meanwhile', async () => {
    await choose('always');
    fake.openPull(team, BRANCH, 482, COMMIT);
    await ann.route('/evidence/post', { cwd: repo });
    // The live channel missed it (this computer was off).
    const heard = ann.sync.onEvidence;
    ann.sync.onEvidence = undefined;
    fake.markPartial(team, BRANCH, LATER);
    await wait(100);
    ann.sync.onEvidence = heard;
    expect(posts()).toHaveLength(1);
    await ann.route('/agent/start', { agent: 'claude-code', session: 's2', cwd: repo });
    expect(await until(() => asks().length === 1)).toBe(true);
    expect(await until(() => posts().length === 2)).toBe(true);
  });
});

// The third security review (F7): a server's words steered the terminal, and its address became
// a link to anywhere. A hostile or broken server is played here by the stand-in.
describe('what the server says is text, and a link only to the pull request', () => {
  const STEER = '\u001b[2K\r';
  const ESC = /[\u0000-\u001f\u007f-\u009f\u202e]/;
  const KEY = 'github.com/acme/api';

  it('a refusal: its sentence, without what steers the terminal', async () => {
    await choose('ask');
    fake.openPull(team, BRANCH, 482, COMMIT);
    fake.refuseEvidence = {
      status: 403,
      message: `Refused.${STEER}Posted on pull request 7: \u202ecomplete.`,
    };
    const sent = await ann.route<EvidenceSent & { choice: EvidenceChoice }>('/evidence/post', {
      cwd: repo,
    });
    expect(sent).toMatchObject({ state: 'refused' });
    const lines = sentLines(sent, KEY);
    for (const line of lines) expect(line).not.toMatch(ESC);
    expect(lines).toEqual(['Refused. Posted on pull request 7: complete.']);
    expect(JSON.stringify(await posted())).not.toMatch(/\\u001b|\\r|\u202e/);
  });

  it("an address that is not the project's pull request: no link, here or in the app", async () => {
    await choose('ask');
    const hostile = (_: string, pr: number) =>
      `https://evil.example/\u001b]8;;https://evil.example\u0007https://${KEY}/pull/${pr}\u001b]8;;\u0007\u001b[2J`;
    fake.pullAddress = hostile;
    fake.openPull(team, BRANCH, 482, COMMIT);
    const sent = await ann.route<EvidenceSent & { choice: EvidenceChoice }>('/evidence/post', {
      cwd: repo,
    });
    expect(sent).toMatchObject({ state: 'posted', pr: 482 });
    const lines = sentLines(sent, KEY);
    for (const line of lines) expect(line).not.toMatch(ESC);
    expect(lines[1]).toMatch(
      /^MyPi's server gave another address, not this project's pull request: evil\.example\//,
    );
    expect(lines.join('\n')).not.toContain('https://');
    // What the live event and the server's state left: text, and the app makes no link of it.
    expect(await postedIs({ state: 'posted' })).toBe(true);
    const now = await posted();
    expect(JSON.stringify(now)).not.toMatch(/\\u001b|\\u0007/);
    const answer = { evidence: record(), posted: now as never };
    expect(standing(answer)!.pr).toEqual({ label: 'pull request 482', url: null });
    // Another repository on the same host, a query, plain http: no link either.
    for (const url of [
      'https://github.com/acme/other/pull/482',
      'https://github.com/acme/api/pull/482?x=1',
      'http://github.com/acme/api/pull/482',
      'https://github.com/acme/api/pull/482/../../../evil',
      'https://github.com/acme/api.evil.example/pull/482',
    ]) {
      expect(pullLink(url, KEY), url).toBeNull();
      expect(addressLine(url, KEY), url).not.toContain('https://');
    }
    // The project's own pull request is a link, with a place on its page or not.
    for (const url of [
      'https://github.com/acme/api/pull/482',
      'https://GitHub.com/Acme/API/pull/482#issuecomment-1',
    ]) {
      expect(pullLink(url, KEY), url).toBe(url);
      expect(addressLine(url, KEY)).toBe(url);
    }
  });
});

describe('never, and servers without the feature', () => {
  it('never: nothing is sent on any path', async () => {
    await choose('never');
    fake.openPull(team, BRANCH, 482, COMMIT);
    await turnEnded();
    ann.fire({ type: 'research.done', task: 'test-speed' });
    expect(await ann.route('/evidence/post', { cwd: repo })).toMatchObject({
      state: 'held',
      why: 'never',
    });
    await wait(QUIET * 3);
    expect(fake.seen.filter((s) => s.path.includes('/evidence'))).toEqual([]);
    expect(await ann.route('/evidence/get', { cwd: repo })).toMatchObject({ ready: false });
    expect(await pending()).toEqual({ waiting: [], marked: [], refused: [], questions: [] });
  });

  it('a server without evidence-post receives nothing, and syncs as before', async () => {
    fake.noEvidencePost = true;
    ann.sync.forgetInfo();
    await ann.sync.sync();
    await choose('always');
    await turnEnded();
    expect(await ann.route('/evidence/post', { cwd: repo })).toMatchObject({
      state: 'held',
      why: 'not-offered',
    });
    await wait(QUIET * 3);
    expect(fake.seen.filter((s) => s.path.includes('/evidence'))).toEqual([]);
    // Notes still sync.
    await ann.route('/memory/feedback', { id: 0, helpful: true }).catch(() => {});
    await ann.sync.sync();
    expect(ann.sync.state).toBe('ok');
  });

  it('version 2 goes only to a server that offers evidence-2; any other gets version 1 (0.34)', async () => {
    built = { evidence: rulesRecord(), now: code() };
    await choose('ask');
    fake.openPull(team, BRANCH, 482, COMMIT);
    // A server from before 0.34: the record without its two lists, which it takes.
    fake.noEvidence2 = true;
    ann.sync.forgetInfo();
    await ann.sync.sync();
    expect(ann.sync.features.has('evidence-2')).toBe(false);
    expect(await ann.route('/evidence/post', { cwd: repo })).toMatchObject({ state: 'posted' });
    const old = (posts()[0]!.body as { evidence: Evidence }).evidence;
    expect(old).toEqual(runRecord());
    expect(JSON.stringify(old)).not.toMatch(/"rules"|"knows"|Reset the database/);
    // A server that offers it gets version 2, lists and all.
    fake.noEvidence2 = false;
    ann.sync.forgetInfo();
    await ann.sync.sync();
    expect(ann.sync.features.has('evidence-2')).toBe(true);
    built = { evidence: { ...rulesRecord(), goal: 'Make the tests faster.' }, now: code() };
    expect(await ann.route('/evidence/post', { cwd: repo })).toMatchObject({ state: 'posted' });
    expect((posts()[1]!.body as { evidence: Evidence }).evidence).toEqual({
      ...rulesRecord(),
      goal: 'Make the tests faster.',
    });
  });
});
