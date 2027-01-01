import {
  agentDeletionProblem,
  agentUid,
  agentUidWhat,
  CLOCK_AHEAD,
  isAhead,
  type AgentRecord,
} from './agent.js';
import { EXPERT_CHOSEN, EXPERT_WRITTEN, EXPERT_WRITTEN_MORE, laterPart } from './expert.js';
import {
  keyKind,
  LIMITS,
  patchProblem,
  RECORD_KINDS,
  UID,
  type PushOp,
  type RecordKind,
  type TeamRecord,
} from './records.js';
import { newerParts, PART_NAMES, samePart, timesOf, type PartTimes } from './parts.js';
import { SWITCHED_OFF } from './switches.js';

/** Who sends an op, and where. */
export interface MergeContext {
  user: string;
  /** Their role in the op's project; null when they are not a member. */
  role: 'owner' | 'member' | null;
  now: number;
  /** A private workspace has no teammates, so nothing waits for an OK there. */
  personal?: boolean;
  /** The project's key (its `remote`): `me:` holds summaries and notes with a scope (API 3). */
  key?: string;
  /** The workspace the project is in now, checked against PushOp.workspace. */
  workspace?: string;
  /** Whether this person switched the project of this key off (0.35.8, switches.ts). */
  off?: (key: string) => boolean;
  /** Whether that project was off once, and is on again: another computer may still bring what it had before. */
  cameBack?: (key: string) => boolean;
  /** When each part of this note was changed last (parts.ts), where that is not one time for all of them. */
  times?: PartTimes | null;
}
/** The record after an op. The server adds the sequence number and who wrote it. */
export interface NextRecord {
  author: string;
  created: number;
  version: number;
  deleted: boolean;
  data: Record<string, unknown>;
}
export type Merge =
  | {
      ok: true;
      action: 'create' | 'restore' | 'update' | 'delete';
      next: NextRecord;
      /** When its parts were changed, to keep with it. */
      times?: PartTimes;
    }
  /** Nothing to do (deleting what is already gone). */
  | { ok: true; action: 'none'; times?: PartTimes }
  | { ok: false; error: string; code?: string };

/** What someone other than the author may change on a note. */
const OTHERS = new Set(['status', 'supersededBy', 'held', 'conflict']);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const waitsForOk = (kind: RecordKind, patch: Record<string, unknown>, ctx: MergeContext) =>
  kind === 'note' && !ctx.personal && (patch.source === 'research' || patch.source === 'web');

/**
 * The sync rules, as one function: who may change what, and how two changes to one record merge.
 * Field by field, the later change wins. When two people changed a note's text (or what replaces
 * it) at once, the stored value stays and the other one is kept beside it as a conflict.
 */
export function mergeOp(old: TeamRecord | null, op: PushOp, ctx: MergeContext): Merge {
  const refuse = (error: string, code?: string): Merge => ({
    ok: false,
    error,
    ...(code ? { code } : {}),
  });
  if (!RECORD_KINDS.includes(op.kind)) return refuse('Unknown record kind.');
  if (!UID.test(String(op.uid))) return refuse('The record id is not valid.');
  if (!ctx.role) return refuse('You are not a member of this project.');
  // Built for another workspace: the project moved since, and the client checks it again.
  if (op.workspace && ctx.workspace && op.workspace !== ctx.workspace)
    return refuse('This project has moved to another workspace.', 'moved');
  const own = keyKind(ctx.key ?? '') === 'me';
  if (op.kind === 'summary' && !own)
    return refuse('Session summaries are kept in your own project only.');
  // Nor does a project that is off come in by this one: its summaries, and the notes you keep.
  const scope = op.patch?.scope ?? old?.data.scope;
  if (own && !op.deleted && scope && typeof scope === 'string' && ctx.off?.(scope))
    return refuse('You switched this project off.', SWITCHED_OFF);
  // A hand-off is for teammates (0.26): never in your own project or private workspace.
  if (op.kind === 'handoff' && (own || ctx.personal))
    return refuse("A hand-off goes to a team's project.");
  // Your MyPi's page and rules (0.35): yours alone, wherever a project may be shared.
  if (op.kind === 'agent' && !own)
    return refuse("Your MyPi's page and rules are kept in your own project only.");
  // Your experts (0.39): yours alone too, on all your computers, never in a team's project.
  if (op.kind === 'expert' && !own)
    return refuse('Your experts are kept in your own project only.');
  const patch = op.patch && typeof op.patch === 'object' ? { ...op.patch } : {};
  if (op.kind === 'note' && !own && ('scope' in patch || 'scopeName' in patch))
    return refuse('Only notes in your own project have a scope.');
  const limit =
    op.kind === 'run'
      ? LIMITS.run
      : op.kind === 'summary'
        ? LIMITS.summary
        : op.kind === 'handoff'
          ? LIMITS.handoff
          : op.kind === 'agent'
            ? LIMITS.agent
            : op.kind === 'expert'
              ? LIMITS.expert
              : LIMITS.patch;
  if (JSON.stringify(patch).length > limit) return refuse('The record is too large.');
  if (old && old.project !== op.project) return refuse('The record belongs to another project.');
  const mine = !old || old.author === ctx.user;
  const sent =
    op.kind === 'note' && mine && ctx.personal && op.ages ? timesOf(op.ages, ctx.now) : null;
  // Its project was off once, and came back into your private workspace (0.35.8).
  const back = () => !!ctx.cameBack?.(own ? String(scope ?? '') : (ctx.key ?? ''));
  // Since when each part of a note is so. Without times of their own all are as old as the record, but for one that an
  // older MyPi brought back: nobody can say since when that one is so.
  const since = (): PartTimes | null => {
    if (ctx.times || !old || op.kind !== 'note' || !ctx.personal || (own && !scope) || back())
      return ctx.times ?? null;
    return Object.fromEntries(PART_NAMES.map((part) => [part, old.updated]));
  };
  if (op.kind === 'agent') {
    if (!mine) return refuse('Only its author can change this agent record.');
    const problem = agentProblem(op, patch, ctx.user);
    return problem ? refuse(problem) : mergeAgent(old, op, patch, ctx);
  }
  if (op.kind === 'expert') {
    if (!mine) return refuse('Only its person can change this expert.');
    return mergeExpert(old, op, patch, ctx);
  }
  if (op.deleted) {
    if (!old || old.deleted) return { ok: true, action: 'none' };
    if (!mine && (ctx.role !== 'owner' || op.kind === 'vote'))
      return refuse('Only its author or a project owner can delete this.');
    // A deleted record keeps no text: people who join later never receive it. A note its author
    // kept to their own computers says so, and only a client that knows about that brings it back.
    const kept = mine && op.kind === 'note' && op.patch?.kept === true;
    return {
      ok: true,
      action: 'delete',
      next: {
        author: old.author,
        created: old.created,
        version: old.version + 1,
        deleted: true,
        data: kept ? { kept: true } : {},
      },
    };
  }
  const problem = patchProblem(op.kind, patch);
  if (problem) return refuse(problem);
  if (!old || old.deleted) {
    if (old && !mine) return refuse('This was deleted by its author.');
    if (old?.data.kept === true && !op.unkeep)
      return refuse(
        'You kept this note to your own computers. Share it again from MyPi 0.20.',
        'kept',
      );
    if (op.kind === 'note' && own && typeof patch.scope !== 'string')
      return refuse('A note in your own project needs a scope.');
    if (op.kind === 'vote' && !op.uid.endsWith(`:${ctx.user}`))
      return refuse('A vote id ends with your id.');
    if (op.kind === 'run' && !op.uid.startsWith(`${ctx.user}:`))
      return refuse('A run id starts with your id.');
    if (op.kind === 'note' && typeof patch.text !== 'string') return refuse('A note needs text.');
    // Notes learned from research or the web wait for a teammate's OK.
    if (waitsForOk(op.kind, patch, ctx)) patch.held = true;
    return {
      ok: true,
      ...(sent ? { times: sent } : {}),
      action: old ? 'restore' : 'create',
      next: {
        author: old?.author ?? ctx.user,
        created: old?.created ?? ctx.now,
        version: (old?.version ?? 0) + 1,
        deleted: false,
        data: patch,
      },
    };
  }
  if (!mine) {
    if (op.kind !== 'note') return refuse(`Only its author can change this ${op.kind}.`);
    const bad = Object.keys(patch).find((key) => !OTHERS.has(key));
    if (bad) return refuse(`Only the author can change a note's ${bad}.`);
    if (patch.held === true) return refuse('Only the author can hold a note.');
    if (patch.conflict !== undefined && patch.conflict !== null)
      return refuse('Only the author can mark a conflict.');
  } else if (op.kind === 'note') {
    if (patch.held === false && old.data.held && !ctx.personal)
      return refuse("A teammate has to OK your note; you can't OK it yourself.");
    // Where a note came from never changes. Your other computer may not know it, so it is skipped.
    delete patch.source;
    // Another computer of yours was faster, as when a project comes back into your private workspace (0.35.8). Of each
    // part the newer one counts. Where nobody can say which that is, since an older MyPi sent one of them, what is there
    // stays, and the other computer reads it.
    if (ctx.personal && !op.before && typeof patch.text === 'string') {
      const there = since();
      if (sent && there) {
        const merged = newerParts({ data: old.data, times: there }, { data: patch, times: sent });
        const { times, data } = merged;
        if (!merged.changed.length) return { ok: true, action: 'none', times };
        const { author, created, version } = old;
        return {
          ok: true,
          action: 'update',
          times,
          next: { author, created, version: version + 1, deleted: false, data },
        };
      }
      const differs = PART_NAMES.some((part) => !samePart(part, old.data, patch));
      if (sent && !differs) return { ok: true, action: 'none', times: sent };
      if (differs && back())
        return refuse('Another computer of yours has sent this note already.', 'exists');
    }
  }
  const data = { ...old.data };
  const before = op.before ?? {};
  for (const [key, value] of Object.entries(patch)) {
    const changed =
      key in before && !same(before[key], old.data[key]) && !same(value, old.data[key]);
    // Two people changed the text or the replacement at once: keep theirs, show both.
    if (changed && op.kind === 'note' && (key === 'text' || key === 'supersededBy'))
      data.conflict = { field: key, value, by: ctx.user, at: ctx.now };
    else data[key] = value;
  }
  // Changed now, or as long ago as they say.
  const there = since();
  const times = there && {
    ...there,
    ...Object.fromEntries(
      PART_NAMES.filter((part) => !samePart(part, old.data, data)).map((part) => [
        part,
        sent?.[part] ?? ctx.now,
      ]),
    ),
  };
  return {
    ok: true,
    action: 'update',
    ...(times ? { times } : {}),
    next: {
      author: old.author,
      created: old.created,
      version: old.version + 1,
      deleted: false,
      data,
    },
  };
}
/** Why an op on one of your MyPi's records cannot be taken, or null. */
function agentProblem(op: PushOp, patch: Record<string, unknown>, user: string): string | null {
  const problem = op.deleted ? agentDeletionProblem(patch) : patchProblem('agent', patch);
  if (problem) return problem;
  const fits = op.deleted
    ? agentUidWhat(user, op.uid) === patch.what
    : agentUid(user, patch as unknown as AgentRecord) === op.uid;
  return fits ? null : 'The record id does not fit what the record says.';
}
/**
 * Your MyPi's records (0.35) are whole: the one with the newest `at` stays, whichever computer
 * sends first, and a rule taken back counts the same. What is not newer changes nothing, and the
 * answer carries what the server has. A deletion of a rule the server never had is kept too: your
 * other computers learn from it when your rules last changed.
 */
function mergeAgent(
  old: TeamRecord | null,
  op: PushOp,
  data: Record<string, unknown>,
  ctx: MergeContext,
): Merge {
  if (old && Number(old.data.at ?? 0) >= Number(data.at)) return { ok: true, action: 'none' };
  return {
    ok: true,
    action: !old ? 'create' : op.deleted ? 'delete' : old.deleted ? 'restore' : 'update',
    next: {
      author: ctx.user,
      created: old?.created ?? ctx.now,
      version: (old?.version ?? 0) + 1,
      deleted: !!op.deleted,
      data,
    },
  };
}
/**
 * One of your experts (0.39, expert.ts). Of each of its two parts the newer one stays, whichever computer sends first: a yes
 * said on the dashboard and a summary that its computer wrote again both hold. What is not newer changes nothing.
 */
function mergeExpert(
  old: TeamRecord | null,
  op: PushOp,
  patch: Record<string, unknown>,
  ctx: MergeContext,
): Merge {
  const at = (data: Record<string, unknown> | undefined, key: string) => Number(data?.[key] ?? 0);
  if (op.deleted) {
    if (!old || old.deleted) return { ok: true, action: 'none' };
    const { author, created, version } = old;
    return {
      ok: true,
      action: 'delete',
      next: { author, created, version: version + 1, deleted: true, data: {} },
    };
  }
  const problem = patchProblem('expert', patch);
  if (problem) return { ok: false, error: problem };
  if (isAhead(patch.writtenAt, ctx.now) || isAhead(patch.chosenAt, ctx.now))
    return { ok: false, error: 'The clock of this computer is ahead.', code: CLOCK_AHEAD };
  if (!old || old.deleted) {
    if (!('writtenAt' in patch) || !('chosenAt' in patch))
      return { ok: false, error: 'A new expert record sends both of its parts.' };
    return {
      ok: true,
      action: old ? 'restore' : 'create',
      next: {
        author: old?.author ?? ctx.user,
        created: old?.created ?? ctx.now,
        version: (old?.version ?? 0) + 1,
        deleted: false,
        data: patch,
      },
    };
  }
  const data = { ...old.data };
  let changed = false;
  for (const [time, keys] of [
    ['writtenAt', [...EXPERT_WRITTEN, ...EXPERT_WRITTEN_MORE]],
    ['chosenAt', EXPERT_CHOSEN],
  ] as const) {
    if (!(time in patch) || !laterPart(at(patch, time), patch, at(old.data, time), old.data, keys))
      continue;
    for (const key of [time, ...keys])
      if (key in patch) data[key] = patch[key];
      else delete data[key];
    changed = true;
  }
  if (!changed) return { ok: true, action: 'none' };
  const { author, created, version } = old;
  return {
    ok: true,
    action: 'update',
    next: { author, created, version: version + 1, deleted: false, data },
  };
}
/** After a private repository moves to a team: research and web notes wait for an OK again. */
export const heldAfterMove = (record: Pick<TeamRecord, 'kind' | 'data' | 'deleted'>) =>
  record.kind === 'note' &&
  !record.deleted &&
  (record.data.source === 'research' || record.data.source === 'web') &&
  record.data.held !== true;
