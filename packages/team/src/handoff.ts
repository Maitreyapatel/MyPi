import { latestEpisode, toEpisode, type Row } from '@mypi/memory';
import {
  findSecret,
  forTeam,
  getMeta,
  looksPersonal,
  nameWords,
  setMeta,
  UserError,
  type TeamRecord,
} from '@mypi/shared';
import { shownWords } from './guard.js';
import type { TeamSync } from './sync.js';

/**
 * Hand-offs (0.26, ADR 0006): work in progress handed to teammates. One explicit copy of a session
 * summary, previewed by its author and sent to one team project. The summary itself stays private.
 */
export interface HandoffDraft {
  /** The team project it goes to (server id), and its name. */
  project: string;
  projectName: string;
  goal: string | null;
  done: string;
  nextStep: string | null;
  openThreads: string[];
  /** One teammate's id, or null for everyone in the project. */
  to: string | null;
  toName: string | null;
  /** Things to look at before sending (it may say something about you). */
  warnings: string[];
}
export interface Handoff {
  uid: string;
  project: string;
  projectName: string;
  from: string;
  fromName: string;
  goal: string | null;
  done: string;
  nextStep: string | null;
  openThreads: string[];
  toYou: boolean;
  created: number;
  dismissed: boolean;
}
const DISMISSED = 'team.handoffs.dismissed';
const DAY = 86_400_000;

/** What `mypi team handoff` would send from this folder's latest session, for a preview. */
export function draftHandoff(
  sync: TeamSync,
  local: string,
  options: { session?: string; to?: string } = {},
): HandoffDraft {
  if (!sync.features.has('handoff'))
    throw new UserError(
      "This server can't take hand-offs yet.",
      'Ask whoever runs it to update it.',
    );
  const team = sync.teamOf(local);
  if (!team || team.personal)
    throw new UserError(
      "Hand-offs go to a team's project, and this one is only yours.",
      `Share it first: \`mypi team share --team NAME\`.`,
    );
  const row = options.session
    ? (sync.db
        .prepare(
          'SELECT * FROM episodes WHERE project = ? AND session = ? ORDER BY coalesce(ended, started, id) DESC LIMIT 1',
        )
        .get(local, options.session) as Row | undefined)
    : undefined;
  const episode = row ? toEpisode(row) : latestEpisode(sync.db, local);
  if (!episode)
    throw new UserError(
      'There is no session here to hand off yet.',
      'Work in a session first; MyPi writes its summary when it goes quiet.',
    );
  const clean = (text: string | null | undefined) => (text ? forTeam(text) : null);
  const draft = {
    goal: clean(episode.goal),
    done: forTeam(episode.summary),
    nextStep: clean(episode.nextStep),
    openThreads: episode.openThreads.slice(0, 20).map((t) => forTeam(t)),
  };
  const secret = [draft.goal, draft.done, draft.nextStep, ...draft.openThreads]
    .map((t) => (t ? findSecret(t) : null))
    .find((s) => s);
  if (secret)
    throw new UserError(
      `Not sent: the summary seems to contain ${secret}.`,
      'Remove it from the session, or hand off another session with --session.',
    );
  let to: string | null = null;
  let toName: string | null = null;
  if (options.to) {
    const people = sync.db.prepare('SELECT id, name FROM team_users').all() as Row[];
    const wanted = options.to.toLowerCase();
    const found = people.filter(
      (p) =>
        String(p.id) !== sync.me &&
        (String(p.name).toLowerCase() === wanted ||
          String(p.name).toLowerCase().split(/\s+/)[0] === wanted),
    );
    if (found.length !== 1)
      throw new UserError(
        found.length
          ? `More than one teammate is called ${options.to}.`
          : `No teammate called ${options.to} here.`,
        'Use their full name as `mypi team status` shows it.',
      );
    to = String(found[0]!.id);
    toName = String(found[0]!.name);
  }
  const names = sync.names().flatMap(nameWords);
  const warnings = [draft.goal, draft.done, ...draft.openThreads]
    .filter((t): t is string => !!t)
    .filter((t) => looksPersonal({ text: t }, names))
    .map((t) => `It may say something about you: "${t.slice(0, 80)}"`);
  return {
    project: String(team.id),
    projectName: String(team.name),
    ...draft,
    to,
    toName,
    warnings,
  };
}
/** Send a previewed hand-off: one record in the team project, then a push. */
export async function sendHandoff(sync: TeamSync, draft: HandoffDraft) {
  const uid = `h_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
  const { goal, done, nextStep, openThreads, to } = draft;
  sync.put('handoff', uid, draft.project, shownWords({ goal, done, nextStep, openThreads, to }));
  await sync.push();
  return uid;
}
/** Hand-offs from teammates in your projects, newest first (the last 30 days). */
export function handoffs(sync: TeamSync, now = Date.now()): Handoff[] {
  const dismissed = new Set(getMeta<string[]>(sync.db, DISMISSED) ?? []);
  const rows = sync.db
    .prepare(
      `SELECT r.uid, r.author, r.data, r.created, r.team, t.name AS project_name, u.name AS from_name
       FROM team_records r JOIN team_projects t ON t.id = r.team LEFT JOIN team_users u ON u.id = r.author
       WHERE r.kind = 'handoff' AND r.deleted = 0 AND r.author != ? AND r.created > ?
       ORDER BY r.created DESC`,
    )
    .all(sync.me, now - 30 * DAY) as Row[];
  return (
    rows
      .map((r) => {
        const data = JSON.parse(String(r.data)) as Record<string, unknown>;
        return {
          uid: String(r.uid),
          project: String(r.team),
          projectName: String(r.project_name),
          from: String(r.author),
          fromName: String(r.from_name ?? 'A teammate'),
          goal: (data.goal as string | null) ?? null,
          done: String(data.done ?? ''),
          nextStep: (data.nextStep as string | null) ?? null,
          openThreads: (data.openThreads as string[] | undefined) ?? [],
          toYou: data.to === sync.me,
          created: Number(r.created),
          dismissed: dismissed.has(String(r.uid)),
          forProject: data.to == null,
        };
      })
      // Handed to you, or to everyone in the project; not those handed to someone else.
      .filter((h) => h.toYou || h.forProject)
      .map(({ forProject: _, ...h }) => h)
  );
}
/** Stop showing a hand-off (in recall and on the Team page); only on this computer. */
export function dismissHandoff(sync: TeamSync, uid: string) {
  const list = getMeta<string[]>(sync.db, DISMISSED) ?? [];
  if (!list.includes(uid)) setMeta(sync.db, DISMISSED, [...list, uid].slice(-500));
}
/** A hand-off arrived: tell the person it was handed to (or the project, when it names nobody). */
export function handedOff(sync: TeamSync, r: TeamRecord) {
  const to = (r.data.to as string | null | undefined) ?? null;
  if (to !== null && to !== sync.me) return;
  const who = sync.db.prepare('SELECT name FROM team_users WHERE id = ?').get(r.author) as
    | Row
    | undefined;
  const project = sync.db.prepare('SELECT name FROM team_projects WHERE id = ?').get(r.project) as
    | Row
    | undefined;
  const next = String(r.data.nextStep ?? r.data.goal ?? r.data.done ?? '').slice(0, 160);
  const message = `${String(who?.name ?? 'A teammate')} handed ${to ? 'you' : 'the team'} work on ${String(project?.name ?? 'a project')}: ${next}`;
  sync.options.emit('notify', { message });
  sync.options.emit('team.handoff', { message, uid: r.uid });
}
