// Your MyPi (0.35, STEP3 A1): the page about you, and the rules for what your MyPi may use and for
// whom. The table `agent_records` is the truth on this computer. It travels through your `me:`
// project to your own other computers, whole records at a time, and the newest one wins.
import { getMeta, setMeta, toEpisode, toItem, transaction, type Row } from '@mypi/memory';
import {
  AGENT_USES,
  agentUid,
  agentUidWhat,
  EVERYONE,
  findSecret,
  isAgentTime,
  isPlainId,
  keyKind,
  LIMITS,
  patchProblem,
  rulesPrint,
  serverText,
  UserError,
  type AgentAllow,
  type MyPiAllowView,
  type AgentDraft,
  type MyPiOpenNote,
  type MyPiOpens,
  type MyPiProjectView,
  type MyPiTeamView,
  type AgentUse,
  type MyPiView,
  type Episode,
  type MemoryItem,
  type PushOp,
  type TeamRecord,
} from '@mypi/shared';
import { looksPersonal } from './guard.js';
import { meOn, meRow } from './me.js';
import type { TeamSync } from './sync.js';

// --- The records on this computer.

interface Kept {
  uid: string;
  at: number;
  deleted: boolean;
  data: Record<string, unknown>;
}
const toKept = (row: Row): Kept => {
  let data: unknown;
  try {
    data = JSON.parse(String(row.data));
  } catch {
    data = null;
  }
  return {
    uid: String(row.uid),
    at: Number(row.at),
    deleted: !!row.deleted,
    data: data && typeof data === 'object' ? (data as Record<string, unknown>) : {},
  };
};
const kept = (sync: TeamSync, uid: string): Kept | null => {
  const row = sync.db.prepare('SELECT * FROM agent_records WHERE uid = ?').get(uid) as
    | Row
    | undefined;
  return row ? toKept(row) : null;
};
/** Your own records (another person may have been signed in with this memory before). */
const mine = (sync: TeamSync, what?: string): Kept[] =>
  !sync.me
    ? []
    : (
        sync.db
          .prepare(
            `SELECT * FROM agent_records WHERE substr(uid, 1, length(?)) = ? ${what ? 'AND what = ?' : ''}
             ORDER BY at, uid`,
          )
          .all(`${sync.me}:`, `${sync.me}:`, ...(what ? [what] : [])) as Row[]
      ).map(toKept);
/**
 * When your page or any rule last changed, rules taken back included; 0 with none. A server keeps
 * the newest it was told, and refuses a question to a computer whose stamp is older.
 */
export function stamp(sync: TeamSync): number {
  if (!sync.me) return 0;
  const row = sync.db
    .prepare('SELECT max(at) AS at FROM agent_records WHERE substr(uid, 1, length(?)) = ?')
    .get(`${sync.me}:`, `${sync.me}:`) as Row;
  return Number(row.at ?? 0);
}
/**
 * Your records of a kind this MyPi does not know, taken back or not: a newer MyPi on another
 * computer of yours made them. They are in the copy of what the server has, where `applyAgent`
 * leaves them, or in the table itself when that newer MyPi ran here once.
 */
function unread(sync: TeamSync): Kept[] {
  if (!sync.me) return [];
  const copies = (
    sync.db
      .prepare(
        "SELECT uid, data, deleted FROM team_records WHERE kind = 'agent' AND substr(uid, 1, length(?)) = ?",
      )
      .all(`${sync.me}:`, `${sync.me}:`) as Row[]
  )
    .map((row) => toKept({ ...row, at: 0 }))
    .map((r) => ({ ...r, at: isAgentTime(r.data.at) ? r.data.at : 0 }));
  const found = new Map<string, Kept>();
  for (const record of [...copies, ...mine(sync)])
    if (!agentUidWhat(sync.me, record.uid)) found.set(record.uid, record);
  return [...found.values()];
}
/**
 * Whether this MyPi knows every rule you have. When not, it answers nobody: `printOf` never fits,
 * and asking again after a sync does not help. MyPi on this computer has to be upgraded.
 */
export const knowsEveryRule = (sync: TeamSync) => unread(sync).every((r) => r.deleted);
/**
 * The print of every record this computer keeps for you (`rulesPrint`), which goes with the stamp:
 * a server refuses a question to a computer whose print is not the one of your records there.
 *
 * A rule of a kind this MyPi does not know counts with the time 0, which no record has. Counted as
 * it is, the print would fit the server's, and this computer would answer by rules it cannot read.
 * Once such a rule is taken back there is nothing in it to read, and it counts as it is. A record
 * this MyPi does know counts only from `agent_records`: from there it is obeyed.
 */
export function printOf(sync: TeamSync): string {
  const known = mine(sync).filter((r) => agentUidWhat(sync.me, r.uid));
  return rulesPrint([...known, ...unread(sync).map((r) => (r.deleted ? r : { ...r, at: 0 }))]);
}
/**
 * Why this computer cannot answer for you by the rules it has, and what to do; null when it can. Every
 * claim it made would be refused, so it is said instead of tried in silence:
 * - a newer MyPi made a rule that this one cannot read;
 * - notes about you no longer sync (`cloud-sync-me` is off), and a rule changed since. The server goes
 *   by the rules that did sync, for all your computers.
 */
export function rulesProblem(sync: TeamSync): { text: string; fix: string } | null {
  if (!knowsEveryRule(sync))
    return {
      text: 'A newer MyPi made a rule that this one cannot read, so it answers nobody.',
      fix: 'Run `mypi upgrade` on this computer.',
    };
  const off = (sync.options.memory.settings() as { cloudSyncMe?: boolean }).cloudSyncMe === false;
  const me = off ? meRow(sync) : null;
  if (!me) return null;
  const there = (
    sync.db
      .prepare(
        "SELECT uid, data, deleted FROM team_records WHERE kind = 'agent' AND team = ? AND version > 0",
      )
      .all(String(me.id)) as Row[]
  ).map((row) => toKept({ ...row, at: 0 }));
  if (!there.length) return null;
  const print = rulesPrint(there.map((r) => ({ ...r, at: Number(r.data.at) })));
  return print === printOf(sync)
    ? null
    : {
        text: 'Your MyPi cannot answer from this computer: its rules no longer sync.',
        fix: 'Turn that on with `mypi cloud me on`.',
      };
}
const store = (sync: TeamSync, uid: string, what: string, now: Omit<Kept, 'uid'>) =>
  sync.db
    .prepare(
      `INSERT INTO agent_records(uid, what, data, at, deleted) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(uid) DO UPDATE SET what = excluded.what, data = excluded.data, at = excluded.at,
         deleted = excluded.deleted`,
    )
    .run(uid, what, JSON.stringify(now.data), now.at, Number(now.deleted));
/**
 * Keep a record, or take a rule back (`deleted`), and send it on its way to your other computers.
 * Its time is later than that of every record here, also when this computer's clock went back:
 * else an older rule would win over it, and the stamp would say that nothing changed.
 */
export function writeAgent(sync: TeamSync, record: AgentDraft, deleted = false): number {
  if (!sync.me)
    throw new UserError(
      'You are not signed in, so there are no teammates yet.',
      'Sign in with `mypi login`, or join a team with `mypi team join LINK`.',
    );
  const uid = agentUid(sync.me, record);
  return transaction(sync.db, () => {
    const at = Math.max(Date.now(), stamp(sync) + 1);
    const data = { ...record, at };
    const problem = patchProblem('agent', data);
    if (problem) throw new UserError(problem, undefined, 'BAD_REQUEST');
    if (JSON.stringify(data).length > LIMITS.agent)
      throw new UserError('That is too large to keep. Shorten it, then save again.');
    store(sync, uid, record.what, {
      at,
      deleted,
      data: deleted ? {} : data,
    });
    const me = meRow(sync);
    if (me && travels(sync)) sync.queue('agent', uid, String(me.id), 0);
    return at;
  });
}

// --- Between your own computers.

/** Whether your page and rules reach your other computers. */
export const travels = (sync: TeamSync) => sync.features.has('agent-page') && meOn(sync);
/**
 * A record from the server, or one this computer already had from it: kept unless the one here is
 * newer. At the same moment the server's stays, as it does there, so every computer ends with the
 * same. Its values are not judged here: what a newer MyPi wrote is kept, and the readers below take
 * a value they do not know as "no".
 */
export function applyAgent(
  sync: TeamSync,
  r: Pick<TeamRecord, 'uid' | 'data' | 'deleted'>,
): boolean {
  const what = agentUidWhat(sync.me, r.uid);
  const at = r.data.at;
  if (!what || !isAgentTime(at)) return false;
  const here = kept(sync, r.uid);
  if (here && here.at > at) return false;
  const data = r.deleted ? {} : r.data;
  if (
    here?.at === at &&
    here.deleted === r.deleted &&
    JSON.stringify(here.data) === JSON.stringify(data)
  )
    return false;
  store(sync, r.uid, what, { at, deleted: r.deleted, data });
  return true;
}
const shadowAt = (row: Row | undefined) => {
  if (!row || Number(row.version) <= 0) return 0;
  const at = (JSON.parse(String(row.data)) as { at?: unknown }).at;
  return isAgentTime(at) ? at : 0;
};
/** The op for one record; null when the server has this one or a newer one. */
export function buildAgentOp(
  sync: TeamSync,
  base: Omit<PushOp, 'patch'>,
  shadow: Row | undefined,
): PushOp | null {
  const here = kept(sync, base.uid);
  const what = agentUidWhat(sync.me, base.uid);
  if (!here || !what || !travels(sync) || shadowAt(shadow) >= here.at) return null;
  return here.deleted
    ? { ...base, deleted: true, patch: { what, at: here.at } }
    : { ...base, patch: here.data };
}
/**
 * With each sync, both ways: what this computer has from the server and never read (a MyPi before
 * 0.35 kept these records and ignored them), and what the server has not got (made while signed
 * out, off, or with a server that did not offer them). A change of a rule never waits out the pause
 * after a failed push: this runs when the server has just answered.
 */
export function sweepAgent(sync: TeamSync): number {
  const me = meRow(sync);
  if (!me) return 0;
  const rows = sync.db
    .prepare("SELECT * FROM team_records WHERE kind = 'agent' AND team = ?")
    .all(String(me.id)) as Row[];
  const shadows = new Map(rows.map((row) => [String(row.uid), row]));
  for (const row of rows)
    if (Number(row.version) > 0)
      applyAgent(sync, {
        uid: String(row.uid),
        deleted: !!row.deleted,
        data: JSON.parse(String(row.data)) as Record<string, unknown>,
      });
  if (!travels(sync)) return 0;
  let queued = 0;
  for (const record of mine(sync)) {
    if (shadowAt(shadows.get(record.uid)) >= record.at) continue;
    sync.queue('agent', record.uid, String(me.id), 0);
    queued++;
  }
  if (queued)
    sync.db
      .prepare("UPDATE team_outbox SET due = min(due, ?) WHERE kind = 'agent'")
      .run(Date.now());
  return queued;
}

// --- The rules, as they hold now.

/** Your teams as the server last gave them: it may be out of reach now. */
export function knownTeams(sync: TeamSync): { id: string; name: string; slug: string }[] {
  const known = getMeta<{ me: string; teams: { id: string; name: string; slug: string }[] }>(
    sync.db,
    TEAMS,
  );
  const teams = sync.workspaces.length
    ? sync.workspaces.filter((w) => !w.personal)
    : known && known.me === sync.me
      ? known.teams
      : [];
  return teams.map((t) => ({ id: t.id, name: serverText(t.name) || t.slug, slug: t.slug }));
}
const TEAMS = 'agent.teams';
/** Remember your teams for when the server is out of reach (called with each sync). */
export function keepTeams(sync: TeamSync) {
  const teams = sync.workspaces
    .filter((w) => !w.personal)
    .map(({ id, name, slug }) => ({ id, name, slug }));
  const now = { me: sync.me, teams };
  if (JSON.stringify(getMeta(sync.db, TEAMS)) !== JSON.stringify(now)) setMeta(sync.db, TEAMS, now);
}
const placeRow = (sync: TeamSync, key: string) =>
  keyKind(key) === 'me'
    ? undefined
    : (sync.db.prepare('SELECT * FROM team_projects WHERE remote = ?').get(key) as Row | undefined);
/** What you chose for a project, by its key, or null when you chose nothing. */
function chosenUse(sync: TeamSync, key: string): AgentUse | null {
  const record = sync.me
    ? kept(sync, agentUid(sync.me, { what: 'project', project: key, use: 'ask' }))
    : null;
  if (!record || record.deleted) return null;
  // A choice this MyPi does not know (a newer one wrote it) uses nothing.
  return AGENT_USES.find((use) => use === record.data.use) ?? 'never';
}
/**
 * Who gets an answer from a project, by its key. With no choice of yours: a team's project answers
 * its people, and any other asks you first. A project no team has (any more) has no people and no
 * team to answer, so it asks you first whatever you chose before.
 */
export function useOf(sync: TeamSync, key: string): AgentUse {
  // Notes about you and what you keep to yourself have rules of their own, never a project's.
  if (keyKind(key) === 'me') return 'never';
  const chosen = chosenUse(sync, key);
  const row = placeRow(sync, key);
  if (chosen === 'never') return 'never';
  if (!row || row.personal) return 'ask';
  return chosen ?? 'people';
}
export interface TeamRules {
  team: string;
  /** Off until you turn it on. */
  on: boolean;
  answers: boolean;
  code: boolean;
  work: boolean;
  /** The team's projects this computer syncs, with who gets an answer from each. */
  projects: { key: string; project: string; id: string; use: AgentUse }[];
  /** "Who gets more" in this team. */
  allow: AgentAllow[];
  stamp: number;
}
/** Everything your MyPi may and may not do for one team, by its id. */
export function rulesFor(sync: TeamSync, team: string): TeamRules {
  const record = sync.me
    ? kept(sync, agentUid(sync.me, { what: 'team', team, ...SWITCH, on: false }))
    : null;
  const data = record && !record.deleted ? record.data : { ...SWITCH, on: false };
  return {
    team,
    // Only a plain yes is a yes.
    on: data.on === true,
    answers: data.answers === true,
    code: data.code === true,
    work: data.work === true,
    projects: sync
      .allProjects()
      .filter((p) => !p.personal && p.workspace === team && keyKind(p.remote) !== 'me')
      .map((p) => ({ key: p.remote, project: p.project, id: p.id, use: useOf(sync, p.remote) })),
    allow: allowed(sync).filter((rule) => rule.team === team),
    stamp: stamp(sync),
  };
}
/** The teams you are in where you ever turned your MyPi on or off, by their ids. */
export const chosenTeams = (sync: TeamSync): string[] =>
  knownTeams(sync)
    .map((team) => team.id)
    .filter((team) => kept(sync, agentUid(sync.me, { what: 'team', team, ...SWITCH, on: false })));
/** What your MyPi does in a team once it is on, unless you change it. */
export const SWITCH = { answers: true, code: true, work: true };
/** Every "who gets more" rule you have. */
export function allowed(sync: TeamSync): AgentAllow[] {
  return mine(sync, 'allow')
    .filter((record) => !record.deleted)
    .map((record) => record.data)
    .filter((d) => isPlainId(d.team) && isPlainId(d.person) && typeof d.project === 'string')
    .map((d) => ({
      what: 'allow' as const,
      team: String(d.team),
      person: String(d.person),
      project: String(d.project),
      notes: d.notes === true,
      about: d.about === true,
      at: Number(d.at ?? 0),
    }));
}
/** Your page's text; empty when there is none. */
export function pageOf(sync: TeamSync): { text: string; at: number } | null {
  const record = sync.me ? kept(sync, `${sync.me}:page`) : null;
  const text = record && !record.deleted ? record.data.text : null;
  return typeof text === 'string' && text ? { text, at: record!.at } : null;
}

// --- What a "who gets more" rule opens. This is part of the privacy boundary (STEP3 A2, A4).

/**
 * Where a rule's project is: a project of the rule's own team, or one of your private workspace
 * (then only for a person you name in a team you are in). Null: the rule opens nothing. That is so
 * for another team's project, for one that syncs nowhere, and for your own `me:` project.
 */
export function rulePlace(
  sync: TeamSync,
  rule: Pick<AgentAllow, 'team' | 'person' | 'project'>,
): 'team' | 'private' | null {
  const row = placeRow(sync, rule.project);
  if (!row) return null;
  if (!row.personal) return row.workspace === rule.team ? 'team' : null;
  return rule.person !== EVERYONE && knownTeams(sync).some((t) => t.id === rule.team)
    ? 'private'
    : null;
}
/**
 * Whether a note of yours may be opened by a rule. What `share` and `privateTo` say of it:
 *
 * | `share`   | `privateTo` | What it is                                     | In a team's project | In your private workspace, or about you |
 * | --------- | ----------- | ---------------------------------------------- | ------------------- | --------------------------------------- |
 * | `local`   | -           | not sent yet (from before the project synced)  | no: you never chose | yes |
 * | `pending` | -           | on its way; in a team, you may still keep it   | no: your 10 minutes | yes |
 * | `shared`  | -           | its people have it; in private, only you       | no: not private     | yes |
 * | `private` | -           | kept on this computer only                     | never               | never |
 * | `private` | `me`        | kept to your own computers                     | yes                 | yes |
 * | `blocked` | any         | it holds a secret                              | never               | never |
 *
 * `privateTo: 'me'` says "yours alone" also while `share` still says something else (a project on
 * its way into a team). The note is checked for a secret again: one kept to your own computers is
 * stopped on its way there without being marked `blocked`. A project's note that looks personal
 * needs the rule's `about` as well (see `opens`).
 */
function opensNote(item: MemoryItem, place: 'team' | 'private'): boolean {
  if (item.author || item.hidden || item.held) return false;
  if (item.status !== 'active' && item.status !== 'pinned') return false;
  const share = item.share ?? 'private';
  if (!['local', 'pending', 'shared', 'private'].includes(share)) return false;
  if (share === 'private' && item.privateTo !== 'me') return false;
  if (place === 'team' && item.privateTo !== 'me') return false;
  return !findSecret(item.text);
}
/**
 * Your notes of a project (by its id here), or about you (null), that `opensNote` lets a rule open,
 * newest first. With `private`, all but those kept on this computer only and those with a secret:
 * what a draft for you may use of any project.
 */
export function openNotes(
  sync: TeamSync,
  project: string | null,
  place: 'team' | 'private',
): MemoryItem[] {
  return (
    sync.db
      .prepare(
        `SELECT * FROM items WHERE ${project === null ? "kind = 'profile'" : "kind = 'project' AND project = ?"}
           AND author IS NULL AND status IN ('active','pinned')
           AND (private_to IS NULL OR private_to = 'me')
         ORDER BY created DESC, id DESC`,
      )
      .all(...(project === null ? [] : [project])) as Row[]
  )
    .map(toItem)
    .filter((item) => opensNote(item, place));
}
/** Your session summaries of a project (by its id here), without those that hold a secret. */
export const openSummaries = (sync: TeamSync, project: string): Episode[] =>
  (
    sync.db
      .prepare(
        `SELECT * FROM episodes WHERE project = ? AND share IN ('local','pending','shared')
         ORDER BY coalesce(ended, started, 0) DESC, id DESC`,
      )
      .all(project) as Row[]
  )
    .map(toEpisode)
    .filter(
      (e) =>
        ![e.goal, e.summary, e.nextStep, ...e.decisions, ...e.openThreads].some(
          (text) => text && findSecret(text),
        ),
    );
/**
 * Your notes a team's project shares, by their ids here: in use, on the team's server, not waiting
 * for a teammate's OK there, and without a secret. `share = 'shared'` alone does not say that: your
 * private workspace marks its notes so too, and an OK that is missing is only in the record. None
 * for a project that is not a team's. Who gets an answer from them is `useOf`'s to say, or
 * `sharedBy`'s.
 */
export function sharedNotes(sync: TeamSync, key: string): number[] {
  return (
    sync.db
      .prepare(
        `SELECT i.id, i.text FROM items i
         JOIN team_projects p ON p.project = i.project AND p.remote = ? AND p.personal = 0
           AND p.remote != 'me:'
         JOIN team_records r ON r.kind = 'note' AND r.uid = i.uid AND r.team = p.id
           AND r.deleted = 0 AND r.version > 0
         WHERE i.kind = 'project' AND i.author IS NULL AND i.status IN ('active','pinned')
           AND i.share = 'shared' AND i.private_to IS NULL AND i.hidden = 0 AND i.held = 0
           AND coalesce(json_extract(r.data, '$.held'), 0) = 0
         ORDER BY i.id`,
      )
      .all(key) as Row[]
  )
    .filter((row) => !findSecret(String(row.text)))
    .map((row) => Number(row.id));
}
/**
 * The project's shared notes a "who gets more" rule gives besides what it opens, by their ids here.
 * The person need not be in the project: these are less private than what the rule opens. None
 * without `notes`, for `never`, and for a project that is not the rule's team's.
 */
export const sharedBy = (
  sync: TeamSync,
  rule: Pick<AgentAllow, 'team' | 'person' | 'project' | 'notes'>,
): number[] =>
  rule.notes && rulePlace(sync, rule) === 'team' && useOf(sync, rule.project) !== 'never'
    ? sharedNotes(sync, rule.project)
    : [];
/**
 * The notes and session summaries a "who gets more" rule opens now: what the person it names can
 * get an answer from, besides the project's shared notes (`sharedBy`), which are only counted. Your
 * notes only, never a teammate's. Nothing when the project is set to `never`, or is one of another
 * team. A rule goes before "Ask me first" (`ask`): it is the exception you made for one person,
 * after you saw what it opens.
 *
 * A project's note that looks personal opens only when the rule opens notes about you: most were
 * kept from the team for just that reason, without a word from you. It is judged now, by your name
 * as it is now, not by what was marked once. Session summaries are not judged so: each says what a
 * person did, and "the user" or their name in one tells nothing about whether it is personal.
 */
export function opens(
  sync: TeamSync,
  rule: Pick<AgentAllow, 'team' | 'person' | 'project' | 'notes' | 'about'>,
): MyPiOpens {
  const nothing: MyPiOpens = { notes: [], summaries: [], about: [], personal: 0, shared: 0 };
  const place = rulePlace(sync, rule);
  if (!place || useOf(sync, rule.project) === 'never') return nothing;
  const project = String(placeRow(sync, rule.project)!.project);
  const readable = (item: MemoryItem): MyPiOpenNote => ({
    id: item.id,
    type: item.type,
    text: item.text,
    created: item.created,
  });
  const names = sync.names();
  const keptBack = (item: MemoryItem) => !rule.about && looksPersonal(item, names);
  const notes = rule.notes ? openNotes(sync, project, place) : [];
  const about = rule.about ? openNotes(sync, null, 'private') : [];
  const summaries = rule.notes ? openSummaries(sync, project) : [];
  return {
    notes: notes.filter((item) => !keptBack(item)).map(readable),
    summaries: summaries.map((e) => ({
      id: e.id,
      at: e.ended ?? e.started,
      goal: e.goal,
      summary: e.summary,
      decisions: e.decisions,
      openThreads: e.openThreads,
      nextStep: e.nextStep,
    })),
    about: about.map(readable),
    personal: notes.filter(keptBack).length,
    shared: sharedBy(sync, rule).length,
  };
}

// --- People, teams and projects by name.

export interface Person {
  id: string;
  name: string;
}
const PEOPLE = 'agent.people';
const asked = new WeakMap<TeamSync, Map<string, { at: number; people: Person[] }>>();
/**
 * The other people of a team, by name. The server is asked at most once a minute. Out of reach, it
 * is who was there last time. They are kept apart from `team_users`, which hand-offs read: someone
 * in the team need not be in a project of yours.
 */
export async function teamPeople(sync: TeamSync, team: string): Promise<Person[]> {
  const cache = asked.get(sync) ?? new Map<string, { at: number; people: Person[] }>();
  asked.set(sync, cache);
  const hit = cache.get(team);
  if (hit && Date.now() - hit.at < 60_000 && hit.at <= Date.now()) return hit.people;
  const known = () => getMeta<Record<string, Person[]>>(sync.db, PEOPLE) ?? {};
  if (!sync.api || sync.state === 'offline') return known()[team] ?? [];
  try {
    const answer = await sync.api.get<{ members?: unknown }>(`teams/${team}`);
    const people = (Array.isArray(answer.members) ? (answer.members as Partial<Person>[]) : [])
      .filter((m) => isPlainId(m?.id) && m.id !== sync.me)
      .map((m) => ({ id: m.id!, name: serverText(m.name) || 'A teammate' }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    cache.set(team, { at: Date.now(), people });
    // Read again: another team's people may have arrived meanwhile.
    setMeta(sync.db, PEOPLE, { ...known(), [team]: people });
    return people;
  } catch {
    return known()[team] ?? [];
  }
}
const nameOfPerson = (sync: TeamSync, id: string, people: Person[]) => {
  if (id === EVERYONE) return 'Everyone in the project';
  const row = sync.db.prepare('SELECT name FROM team_users WHERE id = ?').get(id) as
    | Row
    | undefined;
  return people.find((p) => p.id === id)?.name ?? (serverText(row?.name) || id);
};
/** One person from a name as typed: their id, their whole name, or their first name. */
export function findPerson(people: Person[], wanted: string, team: string): Person {
  const name = wanted.trim().toLowerCase();
  const byId = people.find((p) => p.id === wanted.trim());
  if (byId) return byId;
  const whole = people.filter((p) => p.name.toLowerCase() === name);
  const found = whole.length
    ? whole
    : people.filter((p) => p.name.toLowerCase().split(/\s+/)[0] === name);
  if (found.length === 1) return found[0]!;
  if (!found.length)
    throw new UserError(
      `Nobody in ${team} is called ${wanted}.`,
      people.length
        ? `Its people: ${people.map((p) => p.name).join(', ')}.`
        : 'Its people are not known here yet. Connect, then try again.',
    );
  throw new UserError(
    `More than one person in ${team} is called ${wanted}.`,
    `Use an id instead: ${found.map((p) => `${p.id} (${p.name})`).join(', ')}.`,
  );
}
/** One of your teams by its id, short name or name; your only one when none is named. */
export function findTeam(sync: TeamSync, wanted?: string) {
  const teams = knownTeams(sync);
  if (!wanted && teams.length === 1) return teams[0]!;
  const name = wanted?.trim().toLowerCase();
  const found = name
    ? teams.filter((t) => [t.id, t.slug, t.name].some((v) => v.toLowerCase() === name))
    : [];
  if (found.length === 1) return found[0]!;
  const list = teams.map((t) => t.slug).join(', ');
  if (!teams.length)
    throw new UserError(
      'You are not in a team yet, or this computer has not reached your server.',
      'Join one with `mypi team join LINK`, or see `mypi team status`.',
    );
  throw new UserError(
    wanted ? `You are not in a team called ${wanted}.` : 'Which team? Add --team NAME.',
    `Your teams: ${list}.`,
  );
}
/** The projects a rule can be about: those that sync, with their names here. */
function ruleProjects(sync: TeamSync) {
  const label = sync.db.prepare('SELECT coalesce(label, name) AS name FROM projects WHERE id = ?');
  return sync
    .allProjects()
    .filter((p) => keyKind(p.remote) !== 'me')
    .map((p) => ({
      key: p.remote,
      name: serverText(p.name) || p.remote,
      label: String((label.get(p.project) as Row | undefined)?.name ?? p.name),
      personal: p.personal,
      team: p.workspace,
    }));
}
/** One project by its key (`github.com/acme/web`), the end of it (`acme/web`), or its name. */
export function findProject(sync: TeamSync, wanted: string) {
  const name = wanted.trim().toLowerCase();
  const projects = ruleProjects(sync);
  const exact = projects.filter((p) => p.key.toLowerCase() === name);
  const found = exact.length
    ? exact
    : projects.filter(
        (p) =>
          p.name.toLowerCase() === name ||
          p.label.toLowerCase() === name ||
          (name.includes('/') && p.key.toLowerCase().endsWith(`/${name}`)),
      );
  if (found.length === 1) return found[0]!;
  if (!found.length)
    throw new UserError(
      `No project called ${wanted} syncs from this computer.`,
      'A rule is about a project of a team or of your private workspace: see `mypi cloud`.',
    );
  throw new UserError(
    `More than one project is called ${wanted}.`,
    `Use its address instead: ${found.map((p) => p.key).join(', ')}.`,
  );
}

// --- What the pages and the command line show.

const projectView = (sync: TeamSync, p: { key: string; name: string }): MyPiProjectView => ({
  key: p.key,
  name: p.name,
  use: useOf(sync, p.key),
  chosen: chosenUse(sync, p.key) !== null,
});
export function allowView(sync: TeamSync, rule: AgentAllow, people: Person[]): MyPiAllowView {
  const project = ruleProjects(sync).find((p) => p.key === rule.project);
  return {
    person: rule.person,
    name: nameOfPerson(sync, rule.person, people),
    project: rule.project,
    projectName: project?.name ?? rule.project,
    notes: rule.notes,
    about: rule.about,
    holds: rulePlace(sync, rule) !== null && useOf(sync, rule.project) !== 'never',
    at: rule.at,
  };
}
export async function teamAgentView(
  sync: TeamSync,
  team: { id: string; name: string; slug: string },
): Promise<MyPiTeamView> {
  const people = await teamPeople(sync, team.id);
  const rules = rulesFor(sync, team.id);
  return {
    ...team,
    on: rules.on,
    answers: rules.answers,
    code: rules.code,
    work: rules.work,
    projects: ruleProjects(sync)
      .filter((p) => !p.personal && p.team === team.id)
      .map((p) => projectView(sync, p)),
    allow: rules.allow.map((rule) => allowView(sync, rule, people)),
    people,
  };
}
/** Everything the page Your MyPi needs, for one team or all. */
export async function agentView(sync: TeamSync, team?: string): Promise<MyPiView> {
  const teams = team ? [findTeam(sync, team)] : knownTeams(sync);
  return {
    page: pageOf(sync),
    synced: travels(sync),
    stamp: stamp(sync),
    teams: await Promise.all(teams.map((t) => teamAgentView(sync, t))),
    own: ruleProjects(sync)
      .filter((p) => p.personal)
      .map((p) => projectView(sync, p)),
  };
}
