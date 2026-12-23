import {
  cachedProjectIdentity,
  chosenProjects,
  projectName,
  type EvidencePost,
  type Row,
} from '@mypi/memory';
import {
  errorMessage,
  serverText,
  UserError,
  type CardNow,
  type CardStatus,
  type DaemonEvent,
  type Evidence,
  type EvidenceStateAnswer,
} from '@mypi/shared';
import {
  chooseEvidence,
  defaultPost,
  evidenceChoiceOf,
  evidenceHash,
  evidenceOfPull,
  evidenceState,
  keepPost,
  keptPost,
  keptPosts,
  maySend,
  projectIn,
  projectOf,
  sendEvidence,
  sendRepeat,
  type EvidenceChoice,
  type Kept,
  type Posted,
  type PullCard,
  type RepeatInput,
  type RepeatSent,
} from './evidence.js';
import { readMore } from './guard.js';
import type { TeamHost } from './routes.js';
import type { TeamSync } from './sync.js';

const STATUSES: readonly CardStatus[] = ['complete', 'partial', 'none'];

/**
 * Evidence on pull requests, on this computer (0.33, STEP1 E4): the routes for the person and
 * the pages, and the refresh after "always".
 *
 * After "always", a recorded check, the end of an agent's turn or a finished run schedules a
 * refresh of that work. It waits until a minute passes with no new check or edit, builds the card
 * with `/evidence/get`, and sends it when it changed. The hook routes only schedule. Nothing runs
 * while this computer sends nothing: signed out, turned away as too old, or not the background
 * service that leads this memory (team sync starts only there).
 */

/** What `/evidence/get` answers (`apps/mypi/src/daemon/evidence-route.ts`), as far as read here. */
interface Built {
  evidence: Evidence | null;
  status: CardStatus;
  branch: string | null;
  now: CardNow;
}
/** What to build a card from: a folder, a Pi session (its folder), or a run. */
interface Target {
  cwd?: string;
  session?: string;
  run?: string;
}
export interface EvidenceOptions {
  /** How long a project's work must be quiet (no new check or edit) before a refresh. */
  quietMs?: number;
}
export const QUIET_MS = 60_000;
/** How often the server's state of one card is read at most, on start and when a project is used. */
const CHECK_MS = 60 * 60_000;
/** Cards sent longer ago than this are not asked about. */
const RECENT_MS = 14 * 86_400_000;
/** Cards asked about in one go. */
const CHECK_AT_ONCE = 20;

/** The answers for Settings (`evidence/choices`). */
export interface EvidenceChoices {
  /** The `evidence-post` setting: the answer for projects with none of their own. */
  default: EvidencePost;
  /** Each project with an answer of its own, by name. */
  projects: EvidenceChoice[];
}
/** A card as a page lists it (`evidence/pending`). */
export interface PendingCard {
  project: string;
  name: string | null;
  branch: string;
  status: CardStatus;
  pr: number | null;
  url: string | null;
  at: number;
  message?: string;
  /** 0.33: where the card was built, so a page can post it or open it: a run, or a folder. */
  run?: string;
  cwd?: string;
}
export interface EvidencePending {
  /** Cards ready to post, waiting for the person's yes ("ask each time"). */
  waiting: PendingCard[];
  /** Cards the server turned partial after a push, not sent again since. */
  marked: PendingCard[];
  /** Cards the server refused for a reason that does not pass by itself. */
  refused: PendingCard[];
  /** Projects with evidence where the one-time question is open: one card each. */
  questions: PendingCard[];
}

/** What `evidence/card` answers: the project's answer, its repository, and the server's card. */
export interface RepeatCard {
  choice: EvidenceChoice;
  /** The project's key on its server, such as `github.com/acme/api`; null with no server. */
  repo: string | null;
  /** Null when the server was not asked, or posts no cards. */
  card: PullCard | null;
}
/** What `evidence/get` says of a card the server knows of: no `head` and no `retry`. */
export const postedView = (posted: Posted | null) =>
  posted
    ? {
        state: posted.state,
        status: posted.status,
        pr: posted.pr,
        url: posted.url,
        marked: posted.marked,
        at: posted.at,
        ...(posted.message ? { message: posted.message } : {}),
      }
    : null;

export function evidencePlugin(host: TeamHost, sync: TeamSync, options: EvidenceOptions = {}) {
  const { memory, routes } = host;
  const { db } = memory;
  const quietMs = options.quietMs ?? QUIET_MS;
  /** The card of the work, built by the background service (it reads only). */
  const inner = routes.get('/evidence/get');
  const build = async (b: Record<string, unknown>) =>
    inner ? ((await inner(b)) as Built | null) : null;
  const projectAt = (cwd: string) => {
    try {
      return cachedProjectIdentity(cwd).id;
    } catch {
      return null;
    }
  };
  /** Nothing is sent: no server, signed out, turned away as too old, or not leading. */
  const quiet = () => !sync.api || sync.state === 'update-required';

  // --- The routes.

  /** An agent never answers for the person, and never sends. */
  const personOnly = (b: Record<string, unknown>) => {
    if (b.agent !== undefined && b.agent !== null)
      throw new UserError(
        'Only the person decides on posting evidence.',
        'They run `mypi evidence` in a terminal.',
        'BAD_REQUEST',
      );
  };

  // `/evidence/get` gains what the server last said, the project's answer, and whether a card
  // waits for the person's yes. It still reads only, and never asks the server.
  if (inner)
    routes.set('/evidence/get', async (b) => {
      const answer = (await inner(b)) as Built & Record<string, unknown>;
      const project =
        projectOf(answer.evidence) ??
        (typeof b.cwd === 'string' && b.cwd ? projectAt(b.cwd) : null);
      const choice = evidenceChoiceOf(sync, project);
      const branch = answer.evidence?.branch ?? answer.branch;
      const kept = project && branch ? keptPost(memory, project, branch) : null;
      const ready =
        !!answer.evidence &&
        choice.may === 'ask' &&
        kept?.sent !== evidenceHash(answer.evidence, answer.now);
      return { ...answer, posted: postedView(kept?.posted ?? null), choice, ready };
    });
  routes.set('/evidence/choice', (b) => evidenceChoiceOf(sync, projectIn(memory, b)));
  // 0.33: for Settings, the answer for projects with none, and each project with one of its own.
  routes.set('/evidence/choices', (): EvidenceChoices => {
    return {
      default: defaultPost(memory),
      projects: chosenProjects(db)
        .map((project) => evidenceChoiceOf(sync, project))
        // A project in no team yet goes by its name on this computer.
        .map((c) => ({ ...c, name: c.name ?? projectName(db, c.project) ?? c.project }))
        .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')),
    };
  });
  // Only at this computer: it decides what leaves it (class `never` for remote use).
  routes.set('/evidence/choose', (b) => {
    personOnly(b);
    const project = projectIn(memory, b);
    const choice = chooseEvidence(sync, project, b.post);
    // After "always", the cards that waited for a yes go too, once the work is quiet.
    if (choice.may === 'yes')
      for (const kept of Object.values(keptPosts(memory)))
        if (kept.project === project && kept.ready && kept.ready !== kept.sent)
          schedule(kept.run ? { run: kept.run } : { cwd: kept.cwd ?? '' });
    return choice;
  });
  // The person's own act: it sends after "always" and "ask each time" alike.
  routes.set('/evidence/post', async (b) => {
    personOnly(b);
    const pr = b.pr === undefined || b.pr === null ? undefined : Number(b.pr);
    if (pr !== undefined && (!Number.isInteger(pr) || pr <= 0 || pr > 1e9))
      throw new UserError('A pull request is a number, like 482.', undefined, 'BAD_REQUEST');
    const named = (key: string) =>
      typeof b[key] === 'string' && b[key] ? { [key]: b[key] as string } : {};
    const built = await build({ ...named('cwd'), ...named('run'), ...named('session') });
    if (!built) throw new UserError('This MyPi cannot build evidence here.');
    const sent = await sendEvidence(sync, {
      evidence: built.evidence,
      now: built.now,
      by: 'person',
      ...(pr ? { pr } : {}),
      from: {
        cwd: typeof b.cwd === 'string' && b.cwd ? b.cwd : null,
        run: typeof b.run === 'string' && b.run ? b.run : null,
      },
    });
    return {
      ...sent,
      card: built.status,
      branch: built.evidence?.branch ?? built.branch,
      choice: evidenceChoiceOf(sync, projectOf(built.evidence)),
    };
  });
  // A repeat on a second computer (STEP1 E7). Only the person at this computer starts one, in a
  // terminal (class `never` for remote use); this service never runs the check itself.
  /** The pull request a body names. */
  const pullOf = (b: Record<string, unknown>) => {
    const pr = Number(b.pr);
    if (!Number.isInteger(pr) || pr <= 0 || pr > 2_000_000_000)
      throw new UserError('A pull request is a number, like 482.', undefined, 'BAD_REQUEST');
    return pr;
  };
  // The card on a pull request of the folder's project, whoever sent it: the record the repeat
  // takes its command from, and whether this computer sent it.
  routes.set('/evidence/card', async (b): Promise<RepeatCard> => {
    personOnly(b);
    const pr = pullOf(b);
    const project = projectIn(memory, b);
    const choice = evidenceChoiceOf(sync, project);
    const team = sync.teamOf(project);
    const repo = team && typeof team.remote === 'string' ? team.remote : null;
    // Nothing is asked of a server that takes nothing from this computer, or before the person
    // answered the one-time question: the pull request's number is the person's too.
    if (choice.may === 'no' || choice.open) return { choice, repo, card: null };
    return { choice, repo, card: await evidenceOfPull(sync, project, pr) };
  });
  // Send what the person measured. `sendRepeat` asks `maySend` first.
  routes.set('/evidence/repeat', async (b): Promise<RepeatSent> => {
    personOnly(b);
    const project = projectIn(memory, b);
    return sendRepeat(sync, {
      project,
      pr: pullOf(b),
      head: typeof b.head === 'string' ? b.head : '',
      repeat: (b.repeat ?? null) as RepeatInput['repeat'],
    });
  });
  routes.set('/evidence/pending', (): EvidencePending => {
    const out: EvidencePending = { waiting: [], marked: [], refused: [], questions: [] };
    const asked = new Set<string>();
    for (const kept of Object.values(keptPosts(memory)).sort((a, b) => b.at - a.at)) {
      const choice = evidenceChoiceOf(sync, kept.project);
      if (choice.may === 'no') continue;
      const card: PendingCard = {
        project: kept.project,
        name: choice.name,
        branch: kept.branch,
        status: kept.status,
        pr: kept.posted?.pr ?? null,
        url: kept.posted?.url ?? null,
        at: kept.at,
        ...(kept.run ? { run: kept.run } : kept.cwd ? { cwd: kept.cwd } : {}),
      };
      if (choice.open) {
        if (kept.ready && !asked.has(kept.project)) {
          asked.add(kept.project);
          out.questions.push(card);
        }
      } else if (kept.posted?.marked) out.marked.push(card);
      else if (choice.may === 'ask' && kept.ready && kept.ready !== kept.sent)
        out.waiting.push(card);
      else if (kept.posted?.state === 'refused' && !kept.posted.retry)
        out.refused.push({ ...card, message: kept.posted.message ?? '' });
    }
    return out;
  });

  // --- The refresh.

  const timers = new Map<string, { target: Target; timer: NodeJS.Timeout }>();
  /** Fast, for the hook routes: it only sets a timer. A new call for the same work restarts it. */
  const schedule = (target: Target, wait = quietMs) => {
    if (quiet()) return;
    const key = target.run
      ? `run:${target.run}`
      : target.cwd
        ? `cwd:${target.cwd}`
        : target.session
          ? `session:${target.session}`
          : '';
    if (!key) return;
    const known = timers.get(key);
    if (known) clearTimeout(known.timer);
    const timer = setTimeout(
      () => void fire(key).catch((error: unknown) => host.log(`evidence: ${errorMessage(error)}`)),
      wait,
    );
    timer.unref?.();
    timers.set(key, { target, timer });
  };
  const sessionCwd = (session: string) => {
    const row = db.prepare('SELECT cwd FROM sessions WHERE id = ?').get(session) as Row | undefined;
    return typeof row?.cwd === 'string' && row.cwd ? row.cwd : undefined;
  };
  /** When the newest check or edit in a folder happened, from the newest rows MyPi read. */
  const lastActivity = (cwd: string) => {
    const row = db
      .prepare(
        `SELECT max(at) AS at FROM (SELECT at, cwd FROM session_checks ORDER BY id DESC LIMIT 500)
         WHERE cwd = ?`,
      )
      .get(cwd) as Row | undefined;
    return typeof row?.at === 'number' ? row.at : null;
  };
  const fire = async (key: string) => {
    const job = timers.get(key);
    timers.delete(key);
    if (!job || quiet()) return;
    const { run } = job.target;
    const cwd = job.target.cwd ?? (job.target.session ? sessionCwd(job.target.session) : undefined);
    if (!run) {
      if (!cwd) return;
      // A check or an edit less than a quiet minute ago: the work goes on, so wait for it to settle.
      const last = lastActivity(cwd);
      const left = last === null ? 0 : last + quietMs - Date.now();
      if (left > 0) return schedule({ cwd }, Math.min(left, quietMs));
      // Work in a project that may send nothing is not even built.
      if (maySend(sync, projectAt(cwd)) === 'no') return;
    }
    const built = await build(run ? { run } : { cwd });
    await consider(built, { cwd: run ? null : (cwd ?? null), run: run ?? null }, false);
  };
  /** Send a card built by itself after "always"; keep it for the person's yes after "ask". */
  const consider = async (
    built: Built | null,
    from: { cwd: string | null; run: string | null },
    again: boolean,
    branch?: string,
  ) => {
    const e = built?.evidence;
    if (!built || !e?.branch) return;
    // The folder moved to another branch since: this is not that card.
    if (branch && e.branch !== branch) return;
    const project = projectOf(e);
    const may = maySend(sync, project);
    if (may === 'no') return;
    // The card holds the run's own words. One that may repeat your private notes (0.35) goes only when you
    // post it yourself; after that it is kept up to date like any other.
    const team = sync.teamOf(project);
    const workspace = team?.workspace == null ? null : String(team.workspace);
    if (e.source === 'run' && e.ref && readMore(db, e.ref, workspace)) {
      const mine = project ? keptPost(memory, project, e.branch) : null;
      if (mine?.run !== e.ref || !mine.sent) return;
    }
    if (may === 'ask') {
      if (built.status === 'none') return;
      const hash = evidenceHash(e, built.now);
      const kept = keptPost(memory, project!, e.branch);
      if (kept?.sent === hash || kept?.ready === hash) return;
      keepPost(memory, project!, e.branch, { ...from, ready: hash, status: built.status });
      host.emit('evidence.changed', { project, branch: e.branch });
      return;
    }
    const sent = await sendEvidence(sync, {
      evidence: e,
      now: built.now,
      by: 'refresh',
      from,
      again,
    });
    if (sent.state === 'refused' && !sent.same)
      host.log(`evidence: ${e.branch} was not posted: ${sent.message}`);
  };
  /** Build one kept card again now, and send it if it may go (`again`: even if the same). */
  const refreshOnce = (kept: Kept, again: boolean) => {
    if (quiet()) return;
    const target = kept.run ? { run: kept.run } : kept.cwd ? { cwd: kept.cwd } : null;
    if (!target) return;
    void build(target)
      .then((built) => consider(built, { cwd: kept.cwd, run: kept.run }, again, kept.branch))
      .catch((error: unknown) => host.log(`evidence: ${errorMessage(error)}`));
  };
  /**
   * What the server says of a card of this person: posted when a pull request opened, or marked
   * partial after a push. A marked card is refreshed once for each new head of the pull request:
   * the computer names the files, or restores "complete" when the covered files are unchanged.
   */
  const heard = (project: string, branch: string, state: Partial<EvidenceStateAnswer>) => {
    const kept = keptPost(memory, project, branch);
    // A card another computer of this person built: that computer refreshes it.
    if (!kept) return;
    const known = state.state === 'posted' || state.state === 'waiting';
    const marked = state.marked === true;
    const head = typeof state.head === 'string' ? state.head : null;
    const next = keepPost(memory, project, branch, {
      checked: Date.now(),
      ...(known
        ? {
            posted: {
              state: state.state as 'posted' | 'waiting',
              status: STATUSES.includes(state.status as CardStatus)
                ? (state.status as CardStatus)
                : null,
              pr: typeof state.pr === 'number' ? state.pr : null,
              // The live event's text is the server's: no control character stays (0.33).
              url: typeof state.url === 'string' ? serverText(state.url) : null,
              marked,
              head,
              at: Date.now(),
            },
          }
        : {}),
    });
    host.emit('evidence.changed', { project, branch });
    if (!known || !marked || !head || next.refreshed === head) return;
    keepPost(memory, project, branch, { refreshed: head });
    if (maySend(sync, project) === 'yes') refreshOnce(next, true);
  };
  sync.onEvidence = (data) => {
    // A computer acts only on its own person's cards.
    if (typeof data.author === 'string' && data.author !== sync.me) return;
    try {
      const team = sync.allProjects().find((p) => p.id === data.project);
      if (!team || typeof data.branch !== 'string') return;
      heard(team.project, data.branch, data as Partial<EvidenceStateAnswer>);
    } catch (error) {
      host.log(`evidence: ${errorMessage(error)}`);
    }
  };
  /** Ask the server about recent cards: on start, after the live channel was down, on use. */
  const asking = new Set<string>();
  const check = async (only?: string | null) => {
    if (quiet()) return;
    const due = Object.values(keptPosts(memory))
      .filter(
        (k) =>
          (!only || k.project === only) &&
          // Nothing is asked of a project the person said never for since.
          maySend(sync, k.project) !== 'no' &&
          k.sent !== null &&
          k.sentAt !== null &&
          Date.now() - k.sentAt < RECENT_MS &&
          k.posted?.state !== 'refused' &&
          (!k.checked || Date.now() - k.checked > CHECK_MS) &&
          !asking.has(`${k.project} ${k.branch}`),
      )
      .sort((a, b) => (b.sentAt ?? 0) - (a.sentAt ?? 0))
      .slice(0, CHECK_AT_ONCE);
    for (const kept of due) {
      const key = `${kept.project} ${kept.branch}`;
      asking.add(key);
      try {
        const state = await evidenceState(sync, kept.project, kept.branch);
        if (state) heard(kept.project, kept.branch, state);
        else keepPost(memory, kept.project, kept.branch, { checked: Date.now() });
      } finally {
        asking.delete(key);
      }
    }
  };
  const used = (cwd: string) =>
    setImmediate(() => {
      // After the hook answered; the memory may have closed since (the service stopping).
      try {
        const project = projectAt(cwd);
        if (project && maySend(sync, project) !== 'no')
          void check(project).catch((error: unknown) =>
            host.log(`evidence: ${errorMessage(error)}`),
          );
      } catch (error) {
        host.log(`evidence: ${errorMessage(error)}`);
      }
    });

  // --- What schedules a refresh. The hook routes have 900 ms: they only set a timer.
  const after = (path: string, then: (b: Record<string, unknown>) => void) => {
    const route = routes.get(path);
    if (!route) return;
    routes.set(path, (b) => {
      const reply = route(b);
      try {
        then(b);
      } catch (error) {
        host.log(`evidence: ${errorMessage(error)}`);
      }
      return reply;
    });
  };
  // The end of a turn: Claude Code and Codex (`/agent/stop`), Pi (`/session/idle`).
  after('/agent/stop', (b) => typeof b.cwd === 'string' && b.cwd && schedule({ cwd: b.cwd }));
  after(
    '/session/idle',
    (b) => typeof b.session === 'string' && b.session && schedule({ session: b.session }),
  );
  // A project used again: the server may have marked its cards while this computer was off.
  for (const path of ['/agent/start', '/session/start'])
    after(path, (b) => typeof b.cwd === 'string' && b.cwd && used(b.cwd));
  // A check the snapshot step just recorded, with the code it saw.
  host.onChecks?.((checks) => {
    for (const c of checks) if (c.seen && c.cwd) schedule({ cwd: c.cwd });
  });
  // A run that finished with a kept result.
  host.on((event: DaemonEvent) => {
    if (event.type === 'research.done' && typeof event.task === 'string')
      schedule({ run: event.task });
  });
  sync.reconnected.push(() => void check().catch(() => {}));
  return {
    /** After the first sync: the server may have marked cards while this computer was off. */
    start: () => check(),
    schedule,
    pending: () => routes.get('/evidence/pending')!({}) as EvidencePending,
  };
}
