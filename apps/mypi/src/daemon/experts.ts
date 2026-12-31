// Experts (0.38, STEP2 in the plans): MyPi's own topics of a project, proposed to their person and used once they say so.
// At a session's start an agent sees each used expert of its project in one line; the whole of one comes with `@name`, or
// when the agent calls `memory_expert`. The same for Pi (`/recall`) as for Claude Code and Codex (`/agent/prompt`).
import {
  agentLine,
  comesAlong,
  EXPERTS_HEADER,
  expertBlock,
  expertsAtStart,
  expertWhole,
  isRunSession,
  NAMED_AT_ONCE,
  namesCalled,
  slugOf,
  UserError,
  type RecallLine,
} from '@mypi/shared';
import {
  changeExpert,
  EXPERT_STATES,
  expertById,
  expertByName,
  expertNotes,
  expertUid,
  expertUseCounts,
  expertUsesIn,
  lastReset,
  listExperts,
  moveNote,
  pinNames,
  projectName,
  proposeExperts,
  recordExpertUse,
  sessionPaused,
  shownProposals,
  type Db,
  type Expert,
  type ExpertState,
  type Row,
} from '@mypi/memory';
import { int, optStr, str } from './body.js';
import type { DaemonContext } from './main.js';

/** What a prompt gets of experts: a block at the start, and the whole of each one called by name. */
export interface ExpertsAtPrompt {
  text: string[];
  lines: RecallLine[];
}
const NONE: ExpertsAtPrompt = { text: [], lines: [] };

/**
 * The experts a prompt of a session gets. At its first prompt, and again at the first after a compaction or /clear, each
 * used expert of the project in one line. For each `@name` of an expert in use the whole of it, once a session (again after
 * a compaction), at most two a prompt. Nothing in MyPi's own runs, nothing in a session its person paused, and nothing of
 * an expert its person has not said yes to.
 */
/** Keeps the names agents may call experts by; a busy memory leaves that to the next pass, and the agent gets its answer. */
const keepNames = (db: Db, scope: string) => {
  try {
    pinNames(db, scope);
  } catch {
    // The topic maker's next pass keeps them.
  }
};
export function expertsForPrompt(
  d: DaemonContext,
  session: string,
  cwd: string,
  prompt: string,
  first: boolean,
): ExpertsAtPrompt {
  const db = d.memory.db;
  if (isRunSession(session) || sessionPaused(db, session)) return NONE;
  try {
    const scope = d.memory.project(cwd).id;
    // The first time agents may call one by its name, that name is kept.
    keepNames(db, scope);
    const used = listExperts(db, scope).filter(comesAlong);
    if (!used.length) return NONE;
    const reset = lastReset(db, session) ?? 0;
    const since = expertUsesIn(db, session, reset);
    const ever = reset ? expertUsesIn(db, session, 0) : since;
    const out: ExpertsAtPrompt = { text: [], lines: [] };
    // Pi says `first` only once: after a compaction the start comes again because it came before.
    const due = used.filter(
      (e) => !since.get(e.id)?.has('start') && (first || ever.get(e.id)?.has('start')),
    );
    if (due.length) {
      const start = expertsAtStart(due);
      out.text.push(expertBlock(EXPERTS_HEADER, start));
      out.lines.push(...start);
      for (const e of due) recordExpertUse(db, e.id, session, 'start');
    }
    const named = namesCalled(prompt)
      .map((slug) => used.find((e) => e.slug === slug))
      .filter((e): e is Expert => !!e && !since.get(e.id)?.has('name'));
    for (const e of named.slice(0, NAMED_AT_ONCE)) {
      const whole = expertWhole(e, expertNotes(db, e));
      out.text.push(expertBlock(whole.header, whole.lines, whole.left, whole.footer));
      out.lines.push(...whole.lines);
      recordExpertUse(db, e.id, session, 'name');
    }
    if (named.length > NAMED_AT_ONCE)
      out.text.push(
        `Also named: ${named
          .slice(NAMED_AT_ONCE)
          .map((e) => `@${e.slug}`)
          .join(', ')}. For each, call memory_expert with its name.`,
      );
    return out;
  } catch (error) {
    d.log(`experts: ${String(error)}`);
    return NONE;
  }
}

/** An expert as the page and the command read it, with its project's name and in how many sessions it came along. */
const forPage = (d: DaemonContext, { from: _from, ...e }: Expert, counts: Map<number, number>) => {
  // The person's own page shows MyPi's summary of the topic, as Knowledge does, also while agents get none.
  const topic = d.memory.db
    .prepare('SELECT summary FROM topics WHERE id = ? AND archived IS NULL')
    .get(e.topic) as { summary: string | null } | undefined;
  const uid = expertUid(d.memory.db, e);
  return {
    ...e,
    projectName: projectName(d.memory.db, e.scope) ?? e.scope,
    sessionsUsed: counts.get(e.id) ?? 0,
    ...(topic?.summary?.trim() ? { topicSummary: topic.summary.trim() } : {}),
    ...(uid ? { uid } : {}),
  };
};

export function expertsPlugin(d: DaemonContext) {
  const { memory, routes, events } = d;
  const propose = () => {
    try {
      if (proposeExperts(memory.db)) events.emit('memory.changed', { op: 'experts' });
    } catch (error) {
      d.log(`experts: ${String(error)}`);
    }
  };
  // After the topic maker changed a project's topics, and once a while after a start, for topics made before this release.
  events.on((event) => {
    if (
      event.type === 'memory.changed' &&
      (event.data as { op?: string } | undefined)?.op === 'curate'
    )
      propose();
  });
  d.lead(() => void setTimeout(propose, 4 * 60_000).unref());

  /** Every project with experts, each with its used ones, the proposals shown now, and those set aside. */
  // `project` or `cwd` picks one project; `every` adds the proposals that wait behind the three shown.
  // It only reads: MyPi proposes after each pass of the topic maker, and a while after it starts.
  routes.set('/experts', (b) => {
    const cwd = optStr(b, 'cwd', 4000);
    const project = optStr(b, 'project', 200) ?? (cwd ? memory.project(cwd).id : undefined);
    const all = listExperts(memory.db, project);
    const shown = new Set(shownProposals(all).map((e) => e.id));
    const counts = expertUseCounts(memory.db);
    const experts = all
      .map((e) => ({ ...forPage(d, e, counts), shown: e.state !== 'proposed' || shown.has(e.id) }))
      .filter((e) => b.every === true || e.shown);
    return {
      experts,
      waiting: all.filter((e) => e.state === 'proposed').length - shown.size,
      project: project ?? null,
    };
  });
  /** One expert with all it knows. */
  routes.set('/experts/one', (b) => {
    const expert = expertById(memory.db, int(b, 'id'));
    return {
      expert: forPage(d, expert, expertUseCounts(memory.db)),
      notes: expertNotes(memory.db, expert),
    };
  });
  /** The person uses an expert, sets it aside, renames it, changes what agents see first, or looked at it. */
  routes.set('/experts/change', (b) => {
    const state = optStr(b, 'state', 20);
    if (state !== undefined && !(EXPERT_STATES as readonly string[]).includes(state))
      throw new UserError('Say used, proposed or aside.', undefined, 'BAD_REQUEST');
    const expert = changeExpert(memory.db, int(b, 'id'), {
      ...(state ? { state: state as ExpertState } : {}),
      ...(b.name === null || typeof b.name === 'string'
        ? { name: b.name === null ? null : str(b, 'name', 200) }
        : {}),
      ...(b.summary === null || typeof b.summary === 'string'
        ? { summary: b.summary === null ? null : str(b, 'summary', 2000) }
        : {}),
      ...(b.seen === true ? { seen: true } : {}),
    });
    events.emit('memory.changed', { op: 'experts' });
    return { expert: forPage(d, expert, expertUseCounts(memory.db)) };
  });
  /** A note leaves an expert: it goes to no topic, and stays in memory. */
  routes.set('/experts/take-out', (b) => {
    const expert = expertById(memory.db, int(b, 'id'));
    // One from another of your computers: its notes are in its topic there (0.39).
    if (expert.received)
      throw new UserError(
        'This expert was made on another of your computers.',
        'Take the note out there.',
        'CONFLICT',
      );
    const note = int(b, 'note');
    const row = memory.db.prepare('SELECT topic FROM items WHERE id = ?').get(note) as
      | Row
      | undefined;
    if (!row || Number(row.topic) !== expert.topic)
      throw new UserError(`Note ${note} is not one of this expert's.`, undefined, 'NOT_FOUND');
    moveNote(memory.db, memory.items, note, null);
    events.emit('memory.changed', { op: 'move' });
    return { expert: forPage(d, expertById(memory.db, expert.id), expertUseCounts(memory.db)) };
  });
  /**
   * The tool `memory_expert` of Pi, Claude Code and Codex: all that an expert in use of the folder's project knows, by name.
   * A paused session or one of MyPi's own runs gets the answer, as from a search, and its use is not kept.
   */
  routes.set('/memory/expert', (b) => {
    const cwd = str(b, 'cwd', 4000);
    const name = str(b, 'name', 200);
    const scope = memory.project(cwd).id;
    keepNames(memory.db, scope);
    const found = expertByName(memory.db, scope, name);
    const expert = found && comesAlong(found) ? found : null;
    if (!expert) {
      const known = listExperts(memory.db, scope).filter(comesAlong);
      const asked = agentLine(slugOf(name.replace(/^@/, '')) || name);
      return {
        found: false,
        text: known.length
          ? `No expert @${asked} in use in this project. Its experts: ${known.map((e) => `@${e.slug}`).join(', ')}.`
          : 'This project has no experts in use. Its person says yes to them in Agents.',
      };
    }
    const session = optStr(b, 'session', 200);
    const hinted =
      session && typeof b.agent === 'string'
        ? (d.resolveSession?.(b.agent as never, cwd, session) ?? session)
        : session;
    if (hinted && !isRunSession(hinted) && !sessionPaused(memory.db, hinted))
      recordExpertUse(memory.db, expert.id, hinted, 'tool');
    const whole = expertWhole(expert, expertNotes(memory.db, expert));
    return {
      found: true,
      name: expert.slug,
      text: expertBlock(whole.header, whole.lines, whole.left, whole.footer),
    };
  });
}
