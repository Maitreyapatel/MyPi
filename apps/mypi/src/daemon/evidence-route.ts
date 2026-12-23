import { realpathSync } from 'node:fs';
import { sep } from 'node:path';
import { cachedProjectIdentity, rulesForChange, type Row } from '@mypi/memory';
import {
  baseOf,
  codeAt,
  codeNow,
  commitOf,
  isAncestor,
  personName,
  repoRoot,
  runEvidence,
  TaskStore,
  type CodeNow,
  type TaskRecord,
} from '@mypi/research';
import {
  agentSessionId,
  cardStatus,
  cardSummary,
  EVIDENCE_CHECK_KINDS,
  fitEvidence,
  isOtherAgent,
  OTHER_AGENTS,
  renderCard,
  runSessionId,
  uncoveredFiles,
  UserError,
  type CardNow,
  type CardStatus,
  type CardWhy,
  type Evidence,
  type EvidenceKnows,
  type EvidenceV1,
  type EvidenceV2,
} from '@mypi/shared';
import { teamHas } from '@mypi/team';
import { optStr } from './body.js';
import { sessionEvidence, snapshotChecks } from './evidence.js';
import type { DaemonContext } from './main.js';
import { VERSION } from '../version.js';

/**
 * The evidence of the work in a folder (0.33, STEP1 E2), for `mypi evidence`, the agents'
 * `evidence_show` and `mypi research pr`. It reads only: not the repository, not its index, not
 * a worktree is written, and nothing is stored.
 */

/** How long an answer waits for the index pass and the snapshot step to finish. */
export const FRESH_MS = 4000;

export interface EvidenceAnswer {
  /**
   * Null when there is no evidence of the work here. Version 2 from 0.34: with the team rules for
   * the changed files and who knows the area (both empty outside a team).
   */
  evidence: Evidence | null;
  status: CardStatus;
  why: CardWhy[];
  /** The card as this computer shows it: the team's notes by their first lines. */
  card: string | null;
  /** The word, the reasons and "Not checked" as short lines; with no evidence, what makes some. */
  summary: string[];
  source: Evidence['source'] | null;
  ref: string | null;
  /** The branch checked out in the folder, or null (no repository, or no branch). */
  branch: string | null;
  /** The files that differ from what the evidence covered. */
  files: string[];
  /** What the card was judged against: the code here now, or the record alone. */
  now: CardNow;
}

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
const inside = (path: string | null | undefined, top: string) =>
  typeof path === 'string' && (real(path) === top || real(path).startsWith(`${top}${sep}`));
/** The run kept a change, and measured or checked it: there is a result to show. */
const kept = (task: TaskRecord) =>
  task.kind !== 'explore' &&
  Boolean(task.bestCommit && task.baseCommit && task.bestCommit !== task.baseCommit);
const KINDS = EVIDENCE_CHECK_KINDS.map(() => '?').join(', ');

export function evidenceRoutes(
  d: Pick<DaemonContext, 'memory' | 'jobs' | 'routes' | 'log' | 'resolveSession'>,
  options: { freshMs?: number } = {},
) {
  const { memory, jobs, routes, log } = d;
  const { db } = memory;
  const store = new TaskStore(db);

  /**
   * Fresh first: an index pass and the snapshot step, so a check that ended a moment ago counts.
   * In the jobs queue, as every pass is; an answer waits a few seconds for it at most.
   */
  const fresh = async () => {
    let timer: NodeJS.Timeout | undefined;
    const work = jobs.queue('evidence', async () => {
      await memory.index();
      await snapshotChecks(db, { log });
    });
    await Promise.race([
      work,
      new Promise((done) => {
        timer = setTimeout(done, options.freshMs ?? FRESH_MS);
      }),
    ]);
    clearTimeout(timer);
  };

  /** The project of a folder: its id, and its repository's folders (a worktree's and the main one). */
  const placeOf = async (cwd: string, code: CodeNow | null) => {
    if (!code) return null;
    const identity = cachedProjectIdentity(cwd);
    const top = await repoRoot(cwd).catch(() => cwd);
    return {
      id: identity.id,
      roots: [...new Set([real(top), ...(identity.root ? [real(identity.root)] : [])])],
    };
  };
  type Place = NonNullable<Awaited<ReturnType<typeof placeOf>>>;
  const under = (path: unknown, place: Place) =>
    place.roots.some((root) => inside(path as string | null, root));
  const sameProject = (task: TaskRecord, place: Place) =>
    task.project === place.id || under(task.repo, place);

  /** Step 2: the newest run of this project whose result is on this branch and not yet in its base. */
  async function runHere(cwd: string, code: CodeNow, place: Place) {
    if (!code.head || !code.base) return null;
    for (const task of store.list(200)) {
      if (!kept(task) || !sameProject(task, place)) continue;
      const best = task.bestCommit!;
      if ((await isAncestor(cwd, best, code.head)) && !(await isAncestor(cwd, best, code.base)))
        return task;
    }
    return null;
  }
  /**
   * Step 3: the session with the newest passed check on this branch, else the newest with any
   * check on it. The session of the agent that asked comes first when it has a check here.
   * `passed` is when its newest passed check here ran, or null with none.
   */
  function sessionHere(code: CodeNow, place: Place, own: string | undefined) {
    if (!code.branch) return null;
    const rows = db
      .prepare(
        `SELECT c.session AS session, c.ok AS ok, c.at AS at, c.cwd AS cwd, s.cwd AS start,
           s.project AS project
         FROM session_checks c LEFT JOIN sessions s ON s.id = c.session
         WHERE c.kind = 'cmd' AND c.branch = ? AND c.check_kind IN (${KINDS})
           AND coalesce(s.forgotten, 0) = 0
         ORDER BY c.at DESC, c.id DESC LIMIT 5000`,
      )
      .all(code.branch, ...EVIDENCE_CHECK_KINDS) as Row[];
    const here = rows.filter(
      (row) => row.project === place.id || under(row.cwd, place) || under(row.start, place),
    );
    const found =
      own && here.some((row) => row.session === own)
        ? own
        : (here.find((row) => row.ok === 1) ?? here[0])?.session;
    if (found === undefined || found === null) return null;
    const passed = here.find((row) => row.session === found && row.ok === 1);
    return { session: String(found), passed: typeof passed?.at === 'number' ? passed.at : null };
  }
  /** When a run's own check ran last: its record's newest check, else when the run ended. */
  const checkedAt = (e: Evidence, task: TaskRecord) =>
    e.checks.length ? Math.max(...e.checks.map((c) => c.at)) : (task.ended ?? 0);
  /**
   * A session named by a person: the row in `sessions`, else the agent's own id with each agent's
   * prefix, as its source names them (`74fb…` → `claude:74fb…`). Null when none is known.
   */
  function sessionNamed(id: string) {
    const known = db.prepare('SELECT id FROM sessions WHERE id = ?');
    for (const name of [id, ...OTHER_AGENTS.map((agent) => agentSessionId(agent, id))])
      if (known.get(name)) return name;
    return null;
  }
  /** Whether a session belongs to the project of the folder it was named from. */
  function sessionIn(id: string, place: Place | null) {
    if (!place) return false;
    const row = db.prepare('SELECT project, cwd FROM sessions WHERE id = ?').get(id) as
      | Row
      | undefined;
    return Boolean(row && (row.project === place.id || under(row.cwd, place)));
  }

  /**
   * What the evidence is judged against, and what is sent with it: the code committed here now,
   * or the run's own branch. Never what is only in the folder (0.33, the third review's F2): a
   * pull request holds commits, so a check of uncommitted work reads partial until it is committed.
   */
  async function nowOf(
    cwd: string,
    code: CodeNow | null,
    e: Evidence,
    task: TaskRecord | null,
  ): Promise<CardNow> {
    if (!code?.head) return { by: 'record' };
    const best = task?.bestCommit;
    if (task && best && !(await isAncestor(cwd, best, code.head))) {
      // The result is not in the code checked out: judge what a pull request from its branch holds.
      const tip = task.branch ? await commitOf(cwd, task.branch) : null;
      const base = e.base ?? code.base;
      if (!tip || !base) return { by: 'record' };
      return { by: 'computer', ...(await codeAt(cwd, tip, base)) };
    }
    // Both lists of files start from the base the record names.
    const base = (e.base ? await commitOf(cwd, e.base) : null) ?? code.base;
    if (!base) return { by: 'record' };
    return { by: 'computer', ...(await codeAt(cwd, code.head, base)) };
  }

  routes.set('/evidence/get', async (b): Promise<EvidenceAnswer> => {
    const asked = optStr(b, 'cwd', 4096);
    const named = optStr(b, 'run', 200);
    const hint = optStr(b, 'session', 200);
    // Claude Code and Codex: the hooks know which session is asking better than the caller does.
    const own = isOtherAgent(b.agent) ? (d.resolveSession?.(b.agent, asked, hint) ?? hint) : hint;
    // A session named by a person; an agent's own session is only preferred (step 3).
    const explicit = b.agent === undefined || b.agent === null ? hint : undefined;

    let task: TaskRecord | null = null;
    if (named) {
      task = store.find(named) ?? null;
      if (!task)
        throw new UserError(
          `No run "${named}".`,
          'List them with `mypi research status`.',
          'NOT_FOUND',
        );
    }
    // A run named from another folder is judged in its own repository.
    const cwd = asked && (!task || inside(asked, real(task.repo))) ? asked : (task?.repo ?? asked);
    const code = cwd ? await codeNow(cwd).catch(() => null) : null;
    const place = cwd ? await placeOf(cwd, code) : null;

    let e: Evidence | null = null;
    // A record judged on itself alone: this folder's code is not what it describes.
    let alone = false;
    if (task) {
      const best = task.bestCommit;
      const here = Boolean(cwd && code?.head && best && (await isAncestor(cwd, best, code.head)));
      // Its result not checked out: a pull request of the run's own branch starts where that
      // branch meets the main line. Its record (sent to the team too) counts from there (B5 F6).
      const own = !here && best ? await baseOf(task.repo, best).catch(() => null) : null;
      e = await runEvidence(
        { ...runDeps(task, here ? code : null), ...(own ? { base: own } : {}) },
        task.id,
      );
    } else if (explicit) {
      await fresh();
      const session = sessionNamed(explicit);
      if (!session)
        throw new UserError(
          `No session "${explicit}" on this computer.`,
          'The Work page of `mypi ui` lists your sessions. Leave out `--session` for the newest check on this branch.',
          'NOT_FOUND',
        );
      e = await sessionEvidence(d, session);
      // A session of another project says nothing of the code here, and sends none of it
      // under that project's answer (the fourth review's F6).
      alone = !sessionIn(session, place);
    } else if (cwd && code && place) {
      // Steps 2 and 3: of a run whose result is on this branch and a session that checked it,
      // the newer evidence wins. The session does when a check passed after the run's own.
      const run = await runHere(cwd, code, place);
      const ofRun = run ? await runEvidence(runDeps(run, code), run.id) : null;
      await fresh();
      const session = sessionHere(code, place, own);
      const newer =
        session && session.passed !== null && (!run || session.passed > checkedAt(ofRun!, run));
      if (run && !newer) {
        task = run;
        e = ofRun;
      } else if (session) e = await sessionEvidence(d, session.session);
    }
    if (e) e = await withTeam(e, task, place);
    const branch = code?.branch ?? null;
    if (!e)
      return {
        evidence: null,
        status: 'none',
        why: ['no-check'],
        card: null,
        summary: nothing(Boolean(code)),
        source: null,
        ref: null,
        branch,
        files: [],
        now: { by: 'record' },
      };
    const now =
      cwd && !alone
        ? await nowOf(cwd, code, e, task).catch(() => ({ by: 'record' }) as const)
        : ({ by: 'record' } as const);
    const verdict = cardStatus(e, now);
    const view = { now, title: null, pr: null, notes: 'lines' } as const;
    return {
      evidence: e,
      status: verdict.status,
      why: verdict.why,
      card: renderCard(e, view),
      summary: cardSummary(e, view),
      source: e.source,
      ref: e.ref,
      branch,
      files: uncoveredFiles(e, now),
      now,
    };
  });

  /**
   * Version 2 (0.34, STEP2 R10): the record and two lists, read on this computer from the notes it
   * holds. The team rules whose paths match a changed file, each with whether it reached the agent
   * that did the work (in the run's own session, `research:<id>`, for a run). And up to 2
   * teammates who know the area, from the team's `/team/experts` when the team is here: never this
   * person, whose work it is.
   */
  async function withTeam(
    e: EvidenceV1,
    task: TaskRecord | null,
    place: { id: string } | null,
  ): Promise<EvidenceV2> {
    const files = e.covers.files.map((f) => f.path);
    const session = task ? runSessionId(task.id) : e.ref;
    const project = (task ? runProject(task) : sessionProject(e.ref)) ?? place?.id ?? null;
    const rules = rulesForChange(db, memory.items, {
      project,
      files,
      session,
      has: teamHas(db, project),
    });
    const ask = routes.get('/team/experts');
    const people =
      ask && project && files.length
        ? await Promise.resolve()
            .then(() => ask({ paths: files, project }))
            .catch(() => [])
        : [];
    const knows = (Array.isArray(people) ? people : [])
      .filter(
        (p): p is EvidenceKnows =>
          !!p && typeof p.name === 'string' && typeof p.why === 'string' && !!p.why,
      )
      .slice(0, 2)
      .map((p) => ({ name: p.name, why: p.why }));
    return fitEvidence({
      ...e,
      v: 2,
      rules: rules.map((rule, i) => ({ n: i + 1, ...rule })),
      knows,
    });
  }
  /** The project a run worked in: its own, else its repository's. */
  function runProject(task: TaskRecord): string | null {
    if (task.project) return task.project;
    if (!task.repo) return null;
    try {
      return cachedProjectIdentity(task.repo).id;
    } catch {
      return null;
    }
  }
  /** The project a session worked in, as memory keeps it. */
  function sessionProject(id: string): string | null {
    const row = db.prepare('SELECT project FROM sessions WHERE id = ?').get(id) as Row | undefined;
    return typeof row?.project === 'string' && row.project ? row.project : null;
  }

  /**
   * A run's record, on the branch checked out when its result is on it (`code`): from that
   * branch's base, as a pull request of it holds the work (B5 F2).
   */
  function runDeps(task: TaskRecord, code: CodeNow | null) {
    const branch = code?.branch;
    return {
      db,
      store,
      client: VERSION,
      person: personName(db),
      has: teamHas(db, runProject(task)),
      ...(branch && branch !== task.branch ? { branch } : {}),
      ...(branch && code?.base ? { base: code.base } : {}),
    };
  }
}

/** With nothing to show: why, and what makes evidence. */
function nothing(repo: boolean): string[] {
  return repo
    ? [
        'MyPi has no evidence of the work on this branch yet.',
        'Run a check here in an agent session, such as the tests, or start a run with `mypi research setup`.',
      ]
    : [
        'This folder is not in a git repository, so MyPi cannot tell which work is here.',
        'Run `mypi evidence` in a repository, or name a run with `--run`.',
      ];
}
