import { sameProject, type Row } from '@mypi/memory';
import {
  agentLine,
  cardStatus,
  cardSummary,
  cardText,
  errorMessage,
  evidenceProblem,
  evidenceV1,
  findSecret,
  forTeam,
  getMeta,
  LIMITS,
  redact,
  renderCard,
  setMeta,
  UserError,
  type DaemonEvent,
  type Evidence,
  type ResearchSnapshot,
} from '@mypi/shared';
import { WAS } from './apply.js';
import type { TeamHost } from './routes.js';
import type { TeamSync } from './sync.js';
import { toHerself, type Passed } from './guard.js';
import { fitRun, ownTried, ranHere, runOf } from './tried.js';

type Data = Record<string, unknown>;
/** Text fit for the team: secrets out (whole lines), home folders as ~. */
const scrub = (text: string, max = 2000) =>
  forTeam(
    redact(text)
      .split('\n')
      .filter((line) => !findSecret(line))
      .join('\n'),
  ).slice(0, max);
// A run shows a live card in every state before it ends, finishing (the final checks) included.
const ACTIVE = new Set(['created', 'preparing', 'baseline', 'running', 'paused', 'finishing']);
const ENDED = new Set(['done', 'stopped', 'failed']);
// The events after which an ended run's result is (re)sent: the end itself, a failure, and the
// state coming back after "Check again" rewrote the verdict and the report.
const RESULT_EVENTS = new Set(['research.done', 'research.failed', 'research.state']);
const round = (v: number | null) => (v == null ? null : Number(v.toPrecision(6)));
const words = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);
/**
 * Results of your runs in a private project that is on again (0.35.8, `TeamSync.removeProject`): those that no computer has
 * brought back go now. The computer that they are from may be gone.
 */
export function resultsAgain(sync: TeamSync) {
  if ((sync.options.memory.settings() as { teamShareRuns?: boolean }).teamShareRuns === false)
    return;
  const rows = sync.db
    .prepare(
      "SELECT uid, data FROM team_records WHERE kind = ? AND json_extract(data, '$.place') IS NOT NULL",
    )
    .all(WAS) as Row[];
  for (const row of rows) {
    const uid = String(row.uid);
    const { place, ...data } = JSON.parse(String(row.data)) as Data;
    const team = sync.teamOf(sameProject(sync.db, String(place)));
    if (!team?.personal) continue;
    if (!sync.record('run', uid)) sync.put('run', uid, String(team.id), toHerself(data));
    sync.db.prepare('DELETE FROM team_records WHERE kind = ? AND uid = ?').run(WAS, uid);
  }
}
/** Your runs whose teammates may steer them (0.26), and the comments each used as directions. */
const STEER = 'team.steer';
const USED = 'team.steer.used';
/** Your comments a teammate's run used as a direction, already told about. */
const TOLD = 'team.steer.told';

/**
 * A shared run's evidence (0.33), as its card shows it: judged against its record alone, with only
 * the count of notes, as on the cloud's run page. Nothing for a record without one.
 */
function evidenceView(evidence: unknown) {
  if (evidence === undefined || evidence === null || evidenceProblem(evidence)) return {};
  const e = evidence as Evidence;
  const view = { now: { by: 'record' }, title: null, pr: null, notes: 'count' } as const;
  const { status, why } = cardStatus(e, view.now);
  return {
    card: { status, why, text: cardText(renderCard(e, view)), summary: cardSummary(e, view) },
  };
}

/** Research in team projects: live cards while a run works, a summary when it ends, comments. */
export function teamResearch(host: TeamHost, sync: TeamSync) {
  const { memory, routes } = host;
  const call = <T>(path: string, body: Data) => Promise.resolve(routes.get(path)!(body) as T);
  const sent = new Map<string, number>();
  // What was last sent per run and project, so the same result is not sent twice. One that was switched off and is on
  // again is another project there (0.35.8).
  const shared = new Map<string, string>();
  // The live cards this computer shows now. The server keeps them in memory only, so after it
  // restarts they are sent again as soon as the live channel is back.
  const cards = new Map<string, { project: string; card: Passed<Data>; at: number }>();
  /** The one call that shows a run while it works. */
  const showLive = (project: string, uid: string, card: Passed<Data>) =>
    sync.api?.request('PUT', 'live', { project, uid, card }).catch(() => {});
  /** What a run says where its project syncs: to a team through the guard, else to yourself. */
  const saidTo = (project: string, uid: string, data: Data) =>
    sync.allProjects().some((p) => p.id === project && p.personal)
      ? toHerself(data)
      : sync.runWords(uid, project, data);
  sync.reconnected.push(() => {
    // Not of a project that was switched off since (0.35.8).
    const synced = new Set(sync.allProjects().map((p) => p.id));
    for (const [uid, { project, card, at }] of cards)
      if (Date.now() - at < 10 * 60_000 && synced.has(project)) void showLive(project, uid, card);
      else cards.delete(uid);
  });
  const runs = (team?: string) =>
    (
      memory.db
        .prepare(
          `SELECT r.*, u.name AS author_name FROM team_records r LEFT JOIN team_users u ON u.id = r.author
           WHERE r.kind = 'run' AND r.deleted = 0 ${team ? 'AND r.team = ?' : ''} ORDER BY r.updated DESC LIMIT 200`,
        )
        .all(...(team ? [team] : [])) as Row[]
    ).map((r) => ({
      uid: String(r.uid),
      team: String(r.team),
      author: String(r.author),
      by: String(r.author_name ?? 'A teammate'),
      mine: r.author === sync.me,
      updated: Number(r.updated),
      ...(JSON.parse(String(r.data)) as Data),
    })) as (Data & { uid: string; team: string; author: string; by: string; mine: boolean })[];
  const comments = (on: string) =>
    (
      memory.db
        .prepare(
          `SELECT r.uid, r.author, r.created, r.data, u.name FROM team_records r LEFT JOIN team_users u ON u.id = r.author
           WHERE r.kind = 'comment' AND r.deleted = 0 AND json_extract(r.data, '$.on') = ? ORDER BY r.created`,
        )
        .all(on) as Row[]
    ).map((r) => ({
      uid: String(r.uid),
      by: String(r.name ?? 'You'),
      mine: r.author === sync.me,
      at: Number(r.created),
      ...(JSON.parse(String(r.data)) as Data),
    }));

  /** A run's card: what a teammate sees while it works (and the base of its result). */
  const steering = (task: string) => (getMeta<string[]>(memory.db, STEER) ?? []).includes(task);
  const usedBy = (task: string) => getMeta<Record<string, string[]>>(memory.db, USED)?.[task] ?? [];
  const cardOf = (snap: ResearchSnapshot) => {
    const task = snap.task;
    return {
      // Teammates may turn a comment into a direction (0.26); the comments used so far.
      steer: steering(task.id),
      used: usedBy(task.id),
      name: task.name,
      // Improve, build or investigate (0.29). A result carries it only where the server knows it.
      kind: task.kind,
      goal: scrub(task.goal, 300),
      state: task.state,
      metric: task.metricName,
      direction: task.direction,
      baseline: round(task.baseline),
      best: round(task.best),
      experiments: task.experiments,
      kept: task.kept,
      focus: task.focus ? scrub(JSON.stringify(task.focus), 300) : null,
      recent: snap.experiments.slice(-10).map((e) => ({
        n: e.n,
        status: e.status,
        metric: e.metric,
        hypothesis: scrub(e.hypothesis ?? '', 160),
      })),
    };
  };
  const tried = (task: string) => {
    const rows = ownTried(memory.db, task, scrub);
    return rows.length ? { tried: rows } : {};
  };
  /**
   * A run's evidence, as `/evidence/get` builds it, when a server would take it: version 2 (0.34)
   * only where the server offers `evidence-2`, else version 1.
   */
  const evidenceOf = async (task: string): Promise<{ evidence?: Evidence }> => {
    // Where the background service builds no evidence (a test, an older one), there is none.
    const route = routes.get('/evidence/get');
    const built = route
      ? await Promise.resolve()
          .then(() => route({ run: task }) as { evidence: Evidence | null } | null)
          .catch(() => null)
      : null;
    const made = built?.evidence;
    const e = made && !sync.features.has('evidence-2') ? evidenceV1(made) : made;
    return e && !evidenceProblem(e) && JSON.stringify(e).length <= LIMITS.evidence
      ? { evidence: e }
      : {};
  };
  /**
   * Put a finished run's result where its project syncs (once per version of the result). Every
   * result is fitted to the size a server takes: what it tried goes first, then the report's end.
   */
  const publish = async (
    snap: ResearchSnapshot,
    to: { id?: unknown; personal?: unknown; workspace?: unknown },
  ) => {
    const task = snap.task;
    const team = String(to.id);
    const uid = `${sync.me}:${task.id}`;
    const report = await call<{ text: string | null }>('/research/report', { task: task.id }).catch(
      () => null,
    );
    const {
      focus: _focus,
      recent: _recent,
      steer: _steer,
      used: _used,
      kind,
      ...summary
    } = cardOf(snap);
    const result = {
      ...summary,
      verdict: task.confirmation?.verdict ?? null,
      branch: task.branch,
      kept: snap.experiments
        .filter((e) => e.status === 'kept')
        .slice(-12)
        .map((e) => scrub(e.hypothesis ?? e.summary ?? `experiment ${e.n}`, 200)),
      playbook: snap.playbook
        .filter((p) => p.source !== 'team')
        .slice(0, 40)
        .map((p) => ({ section: p.section, text: scrub(p.text, 300) })),
      findings: snap.findings.slice(0, 20).map((f) => scrub(f.text, 400)),
      report: scrub(report?.text ?? '', LIMITS.report),
      // Which agent did it (0.23), only where the server knows the field: an older one would
      // refuse the whole record.
      ...(task.model && sync.features.has('run-agent') ? { agent: task.model.slice(0, 120) } : {}),
      // Its kind (0.29), likewise only where the server offers `run-kind`.
      ...(sync.features.has('run-kind') ? { kind } : {}),
      // What it measured (0.30), only where the server offers `run-tried`.
      ...(sync.features.has('run-tried') ? tried(task.id) : {}),
      // Its evidence (0.33), only where the server offers `run-evidence`. It goes with the record,
      // as the record goes: no pull request sees it.
      ...(sync.features.has('run-evidence') ? await evidenceOf(task.id) : {}),
    };
    // A record built again later is the same result: the time it was made is not part of it.
    const fingerprint = JSON.stringify({
      ...result,
      ...(result.evidence ? { evidence: { ...result.evidence, made: 0 } } : {}),
    });
    if (shared.get(`${team} ${uid}`) === fingerprint) return;
    sync.put(
      'run',
      uid,
      team,
      saidTo(team, uid, fitRun({ ...result, finished: Date.now() })),
      ...(to.personal ? [] : [`team:${String(to.workspace ?? '')}`]),
    );
    shared.set(`${team} ${uid}`, fingerprint);
  };
  /**
   * Whether a run's result may go where its project syncs. To your private workspace: any but one you
   * marked private. To a team (0.35): only of a run that read what the team has, and nothing more.
   */
  const mayGo = (
    { task }: { task: Pick<ResearchSnapshot['task'], 'private' | 'recall'> },
    to: Row,
  ) => !task.private && (!!to.personal || task.recall === 'team');
  const sharing = () => (memory.settings() as { teamShareRuns?: boolean }).teamShareRuns !== false;
  // A run gets a card on the team's board by the same rule that lets it report there (0.36).
  sync.tellsRuns = sharing;
  sync.sharesRun = (task) => {
    const team = task.project ? sync.teamOf(task.project) : null;
    return !!team && !team.personal && sharing() && mayGo({ task }, team);
  };
  /**
   * Finished runs of projects in your private workspace that the server has no result for yet
   * (0.20; before, only new results went). Run after each sync, so one that could not be read
   * (research still starting) goes the next time. A team gets results only from runs that end
   * after its project is shared.
   */
  let backfilling = false;
  const backfill = async (only?: string) => {
    if (backfilling || !sync.api || !sharing()) return 0;
    backfilling = true;
    try {
      const mine = sync.projects().filter((p) => p.personal && (!only || p.project === only));
      let sent = 0;
      for (const p of mine) {
        const done = memory.db
          .prepare(
            `SELECT id FROM tasks WHERE project = ? AND private = 0 AND state IN ('done','stopped','failed')
             AND NOT EXISTS (SELECT 1 FROM team_records WHERE kind = 'run' AND uid = ? || ':' || tasks.id)`,
          )
          .all(p.project, sync.me) as Row[];
        for (const row of done) {
          const snap = await call<ResearchSnapshot>('/research/snapshot', {
            task: String(row.id),
          }).catch(() => null);
          if (!snap?.task || snap.task.private || !ENDED.has(snap.task.state)) continue;
          await publish(snap, p);
          sent++;
        }
      }
      if (sent) await sync.push().catch(() => {});
      return sent;
    } finally {
      backfilling = false;
    }
  };
  /** Nobody waits for these: an error in one must not end the background service. */
  const on = (act: (event: DaemonEvent) => Promise<void>) =>
    host.on((event) => {
      act(event).catch((error: unknown) =>
        host.log(`team: ${event.type} was not told: ${errorMessage(error)}`),
      );
    });
  on(async (event) => {
    if (!sync.api || !event.type.startsWith('research.') || typeof event.task !== 'string') return;
    const snap = await call<ResearchSnapshot>('/research/snapshot', { task: event.task }).catch(
      () => null,
    );
    const task = snap?.task;
    const team = task?.project ? sync.teamOf(task.project) : null;
    if (!snap || !task || !team || !mayGo(snap, team)) return;
    const uid = `${sync.me}:${task.id}`;
    const card = () => cardOf(snap);
    // `team-share-runs off` keeps research to this computer: no live card and no result.
    const share = sharing();
    if (share && ACTIVE.has(task.state)) {
      // At most one card update every 30 seconds per run.
      if (Date.now() - (sent.get(uid) ?? 0) < 30_000) return;
      sent.set(uid, Date.now());
      const shown = saidTo(String(team.id), uid, card());
      cards.set(uid, { project: String(team.id), card: shown, at: Date.now() });
      await showLive(String(team.id), uid, shown);
      return;
    }
    sent.delete(uid);
    cards.delete(uid);
    await sync.api.request('DELETE', 'live', { project: team.id, uid }).catch(() => {});
    if (!share || !ENDED.has(task.state) || !RESULT_EVENTS.has(event.type)) return;
    await publish(snap, team);
  });

  /** Send one run's live card now (after its steering changed). */
  const sendCard = async (task: string) => {
    const snap = await call<ResearchSnapshot>('/research/snapshot', { task }).catch(() => null);
    const team = snap?.task.project ? sync.teamOf(snap.task.project) : null;
    if (!snap || !team || !mayGo(snap, team)) return;
    if (!ACTIVE.has(snap.task.state) || !sharing() || !sync.api) return;
    const uid = `${sync.me}:${task}`;
    const shown = saidTo(String(team.id), uid, cardOf(snap));
    sent.set(uid, Date.now());
    cards.set(uid, { project: String(team.id), card: shown, at: Date.now() });
    await showLive(String(team.id), uid, shown);
  };
  /** Let teammates steer one of your runs, or stop it (0.26). Off unless you turn it on. */
  routes.set('/team/steer', async (b) => {
    const task = String(b.task ?? '');
    const on = b.on === true;
    const list = (getMeta<string[]>(memory.db, STEER) ?? []).filter((t) => t !== task);
    setMeta(memory.db, STEER, on ? [...list, task] : list);
    await sendCard(task);
    host.emit('team.changed', {});
    return { steer: on };
  });
  on(async (event) => {
    // A teammate suggested a direction for one of your runs, and you let them steer it.
    if (event.type === 'team.comment' && event.direction === true) {
      const on = String(event.on ?? '');
      if (!on.startsWith(`run:${sync.me}:`)) return;
      const task = on.slice(`run:${sync.me}:`.length);
      if (!steering(task) || usedBy(task).includes(String(event.uid))) return;
      const snap = await call<ResearchSnapshot>('/research/snapshot', { task }).catch(() => null);
      if (!snap || !ACTIVE.has(snap.task.state)) return;
      const by = memory.db
        .prepare('SELECT name FROM team_users WHERE id = ?')
        .get(String(event.author)) as Row | undefined;
      // One line (0.34): a line of its own would read as the owner's direction.
      await call('/research/note', {
        task,
        text: `From ${agentLine(by?.name) || 'a teammate'} (a teammate's suggestion): ${agentLine(event.text)}`,
      });
      const used = getMeta<Record<string, string[]>>(memory.db, USED) ?? {};
      setMeta(memory.db, USED, { ...used, [task]: [...(used[task] ?? []), String(event.uid)] });
      await sendCard(task);
      return;
    }
    // A teammate's run used your suggestion: say so once.
    if (event.type === 'team.live' && event.card && typeof event.card === 'object') {
      const card = event.card as { name?: string; used?: unknown };
      const told = new Set(getMeta<string[]>(memory.db, TOLD) ?? []);
      const mine = (Array.isArray(card.used) ? card.used : [])
        .map(String)
        .filter((uid) => !told.has(uid) && sync.record('comment', uid)?.author === sync.me);
      if (!mine.length) return;
      setMeta(memory.db, TOLD, [...told, ...mine].slice(-500));
      const message = `Your suggestion is now a direction for the run ${String(card.name ?? '')}.`;
      host.emit('notify', { message });
      host.emit('team.comment', { message });
    }
  });
  routes.set('/team/runs', () => runs());
  routes.set('/team/run', (b) => {
    const run = runs().find((r) => r.uid === b.uid);
    if (!run) throw new UserError('That shared run is gone.');
    return { run, comments: comments(`run:${run.uid}`), ...evidenceView(run.evidence) };
  });
  routes.set('/team/comment', (b) => {
    const on = String(b.on ?? '');
    const text = String(b.text ?? '').trim();
    const [kind, uid] = [on.slice(0, on.indexOf(':')), on.slice(on.indexOf(':') + 1)];
    // A run that is still working has a live card (with its project) but no summary yet.
    const team =
      sync.record(kind, uid)?.team ??
      (kind === 'run' && sync.projects().some((p) => p.id === b.team) ? b.team : null);
    if (!team || !text) throw new UserError('Write a comment on a shared note or run.');
    if (findSecret(text)) throw new UserError('That comment seems to contain a secret.');
    // On a running research run: a suggestion its owner may let reach the run's agents (0.26).
    const extra = kind === 'run' && b.direction === true ? { direction: true as const } : {};
    // One of yours that you keep has no comments: nobody else knows that there is such a note.
    if (kind === 'note' && !sync.noteStands(uid))
      throw new UserError('Write a comment on a shared note or run.');
    return { uid: sync.comment(String(team), on, text.slice(0, LIMITS.comment), extra) };
  });
  /** The run's owner turns a teammate's comment into a note for the run's agents. */
  routes.set('/team/direction', async (b) => {
    const comment = sync.record('comment', String(b.uid ?? ''));
    const on = String(comment?.data.on ?? '');
    if (!comment || !on.startsWith(`run:${sync.me}:`))
      throw new UserError('Only comments on your own runs can become directions.');
    const by = memory.db
      .prepare('SELECT name FROM team_users WHERE id = ?')
      .get(String(comment.author)) as Row | undefined;
    await call('/research/note', {
      task: on.slice(`run:${sync.me}:`.length),
      text: `From ${String(by?.name ?? 'a teammate')}: ${String(comment.data.text)}`,
    });
    return { ok: true };
  });
  /**
   * What teammates' runs in this project learned, and your runs on your other computers (0.30),
   * for a new run's playbook. Failures first.
   */
  routes.set('/team/playbook', (b) => {
    const cwd = typeof b.cwd === 'string' ? b.cwd : '';
    const team = cwd ? sync.teamOf(memory.project(cwd).id) : null;
    if (!team) return { entries: [] };
    const goal = words(String(b.goal ?? ''));
    const score = (r: Data) =>
      (r.metric && r.metric === b.metric ? 10 : 0) +
      [...words(String(r.goal ?? ''))].filter((w) => goal.has(w)).length;
    const order = { failed: 0, avoid: 1, env: 2, worked: 3, note: 4 } as Record<string, number>;
    const entries = runs(String(team.id))
      .filter((r) => !r.mine || !ranHere(memory.db, runOf(r)))
      .sort((a, b) => score(b) - score(a))
      .flatMap((r) => {
        const run = r.mine
          ? `Your run "${String(r.name)}" on another computer`
          : `${r.by}'s run "${String(r.name)}"`;
        return ((r.playbook as { section: string; text: string }[] | undefined) ?? []).map((p) => ({
          section: p.section,
          text: `${run}: ${p.text}`.slice(0, 400),
        }));
      })
      .sort((x, y) => (order[x.section] ?? 9) - (order[y.section] ?? 9))
      .slice(0, 12);
    return { entries };
  });
  return { runs, backfill };
}
