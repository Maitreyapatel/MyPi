import { agentLine, ITEM_TYPES, truncate, type ItemType, type MemoryItem } from '@mypi/shared';
import { countBudget, newBatch, transaction, type Db } from './db.js';
import { addEpisode } from './episodes.js';
import { Items, keptOf } from './items.js';
import { fromKept, keptIn, tookWords, waitingIn } from './kept.js';
import { completeJson, type Llm, type LlmUsage } from './llm.js';
import { prompt } from './prompt-files.js';
import { projectName, teamSince } from './projects.js';
import { handbookFor, retrieveItems, type VectorIndex } from './search.js';
import { markExtracted, sessionWindow, type Delta } from './sessions.js';
import { cosine, type Embedder } from './embeddings.js';

export type ExtractOp =
  | {
      op: 'add';
      kind: 'profile' | 'project';
      type: ItemType;
      text: string;
      quote: string;
      confidence?: number;
    }
  | { op: 'update' | 'supersede'; id: number; text: string; quote: string }
  | { op: 'retire'; id: number; reason?: string; quote: string }
  | { op: 'noop' };
export interface ExtractOutput {
  ops: ExtractOp[];
  episode: {
    goal?: string;
    summary: string;
    decisions?: string[];
    open_threads?: string[];
    next_step?: string;
  } | null;
}
const str = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim() ? truncate(value.trim(), max) : undefined;
/** Validate and normalize the model's JSON. Invalid ops are dropped, not fatal. */
export function checkExtractOutput(raw: unknown): ExtractOutput {
  const value = raw as { ops?: unknown; episode?: Record<string, unknown> };
  if (!value || typeof value !== 'object') throw new Error('Extraction output is not an object.');
  const ops: ExtractOp[] = [];
  for (const candidate of Array.isArray(value.ops) ? value.ops.slice(0, 8) : []) {
    const op = candidate as Record<string, unknown>;
    const text = str(op.text, 600);
    const quote = str(op.quote, 300);
    const id = Number(op.id);
    if (op.op === 'add' && text && quote && ITEM_TYPES.includes(op.type as ItemType)) {
      const kind =
        op.kind === 'profile' && ['preference', 'convention', 'command'].includes(String(op.type))
          ? 'profile'
          : 'project';
      const confidence =
        typeof op.confidence === 'number' ? Math.min(0.95, Math.max(0.3, op.confidence)) : 0.7;
      ops.push({ op: 'add', kind, type: op.type as ItemType, text, quote, confidence });
    } else if (
      (op.op === 'update' || op.op === 'supersede') &&
      Number.isInteger(id) &&
      text &&
      quote
    )
      ops.push({ op: op.op, id, text, quote });
    else if (op.op === 'retire' && Number.isInteger(id) && quote)
      ops.push({
        op: 'retire',
        id,
        quote,
        ...(str(op.reason, 200) ? { reason: str(op.reason, 200)! } : {}),
      });
  }
  const e = value.episode;
  const summary = e && str(e.summary, 2000);
  const list = (items: unknown) =>
    Array.isArray(items)
      ? items
          .map((i) => str(i, 200))
          .filter((i): i is string => !!i)
          .slice(0, 8)
      : [];
  return {
    ops,
    episode: summary
      ? {
          summary,
          ...(str(e.goal, 300) ? { goal: str(e.goal, 300)! } : {}),
          decisions: list(e.decisions),
          open_threads: list(e.open_threads),
          ...(str(e.next_step, 300) ? { next_step: str(e.next_step, 300)! } : {}),
        }
      : null,
  };
}
const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[\s`"'“”‘’]+/g, ' ')
    .trim();
export function quoteGrounded(quote: string, transcript: string): boolean {
  const q = normalize(quote).replace(/…$/, '');
  return q.length >= 3 && normalize(transcript).includes(q);
}
export interface ExtractContext {
  db: Db;
  items: Items;
  llm: Llm;
  embedder?: Embedder | undefined;
  vectors?: VectorIndex | undefined;
  signal?: AbortSignal;
  /** An import's draft (0.40): whether the person's own memory has this note already. Then it is not added. */
  known?: (text: string, scope: { kind: string; project: string | null }) => Promise<boolean>;
  /** An import's draft: a session's summary is dated by its last turn, since the session may be a year old. */
  datedByTurns?: boolean;
}
export interface ExtractResult {
  session: string;
  batch: string | null;
  added: number;
  updated: number;
  retired: number;
  skipped: number;
  episode: number | null;
  usage: LlmUsage;
}
/** New notes one window may add (0.24): most windows teach one or two things worth keeping. */
export const WINDOW_ADDS = 3;
/** New notes one session may add across its windows; after that only updates and retires. */
export const SESSION_ADDS = 8;
export function extractionInput(
  delta: Delta,
  existing: MemoryItem[],
  project: string | null,
  adds?: number,
): string {
  const notes =
    existing
      .map((item) => `${item.id} · ${item.kind} · ${item.type} · ${agentLine(item.text)}`)
      .join('\n') || '(none)';
  const allowed = adds === undefined ? '' : `NEW NOTES ALLOWED: ${adds}\n\n`;
  return `PROJECT: ${project ?? 'unknown'}\n\n${allowed}EXISTING NOTES:\n${notes}\n\nTRANSCRIPT:\n${delta.transcript}`;
}
/** How many more notes this session may add, within one window. */
export function addsLeft(db: Db, session: string) {
  const row = db
    .prepare('SELECT count(*) AS n FROM items WHERE source = ?')
    .get(`session:${session}`) as { n: number };
  return Math.max(0, Math.min(WINDOW_ADDS, SESSION_ADDS - Number(row.n)));
}
export async function similarActive(
  ctx: Pick<ExtractContext, 'items' | 'embedder' | 'vectors'>,
  text: string,
  scope: { kind: string; project: string | null },
  ignore: (item: MemoryItem) => boolean = () => false,
) {
  const candidates = ctx.items
    .list({ project: scope.project, limit: 1000 })
    .filter((item) => !ignore(item));
  const exact = candidates.find(
    (item) => item.kind === scope.kind && normalize(item.text) === normalize(text),
  );
  if (exact) return exact;
  if (!ctx.embedder || !ctx.vectors) return undefined;
  try {
    const vector = await ctx.embedder.embed(text);
    const vectors = ctx.vectors.get('item', ctx.embedder.key);
    for (const item of candidates) {
      const other = vectors.get(item.id);
      if (other && item.kind === scope.kind && cosine(vector, other) >= 0.92) return item;
    }
  } catch {
    /* no embedding: exact match only */
  }
  return undefined;
}
/** Whether a changed text would carry words of a kept note into a note that others read. */
function intoShared(
  item: MemoryItem | undefined,
  text: string,
  kept: readonly MemoryItem[],
  { transcript }: Delta,
) {
  if (item?.kind !== 'project' || keptOf(item) !== null) return false;
  return !!fromKept(text, kept, { transcript, before: item.text });
}
/**
 * What is learned for a team's project goes to the team by itself. Not when it was said before the team had the project,
 * nor with words of a note that waits for its person: then it waits too (0.35.7). The question for each text.
 */
function waitsHere({ db, items }: ExtractContext, delta: Delta) {
  const since = delta.project ? teamSince(db, delta.project) : null;
  if (!since) return () => false;
  if (delta.began !== undefined && delta.began < since.at) return () => true;
  const waiting = waitingIn(items, delta.project);
  const not = new Set(waiting.map((note) => note.id));
  const known = !waiting.length
    ? ''
    : items
        .list({ project: delta.project, kind: 'project', limit: 100_000 })
        .filter((note) => !not.has(note.id) && keptOf(note) === null)
        .map((note) => note.text)
        .join(' ');
  return (text: string, before = '') =>
    tookWords(text, waiting, { transcript: delta.transcript, known, before });
}
/** Apply validated ops in one journal batch. Ops that fail grounding or reference unknown ids are skipped. */
export async function applyExtraction(
  ctx: ExtractContext,
  delta: Delta,
  output: ExtractOutput,
  allowed: Set<number>,
  /** New notes this window may still add (0.24); further adds are skipped. */
  adds = Infinity,
) {
  const batch = newBatch(`extract:${delta.session}`);
  const counts = { added: 0, updated: 0, retired: 0, skipped: 0 };
  let planned = 0;
  const plan: (() => void)[] = [];
  // What the model may have read beside the session, and no team may have a word of.
  const kept = keptIn(ctx.items, [delta.project, handbookFor(ctx.db, delta.project)]);
  const waits = waitsHere(ctx, delta);
  /** The team has this note, or is about to, and may not have these new words of it by itself. */
  const toWait = (id: number, text: string) => {
    const item = ctx.items.get(id);
    if (item?.kind !== 'project' || !['shared', 'pending'].includes(item.share ?? 'local'))
      return false;
    return ctx.items.withTeam({ ...item, share: 'shared' }) && waits(text, item.text);
  };
  for (const op of output.ops) {
    if (op.op === 'noop') continue;
    if (!quoteGrounded(op.quote, delta.transcript) || (op.op !== 'add' && !allowed.has(op.id))) {
      counts.skipped++;
      continue;
    }
    if (op.op === 'add') {
      const project = op.kind === 'profile' ? null : delta.project;
      if (op.kind === 'project' && !project) {
        counts.skipped++;
        continue;
      }
      const duplicate =
        (await similarActive(ctx, op.text, { kind: op.kind, project })) ??
        (project && fromKept(op.text, kept, delta));
      if (duplicate) {
        plan.push(() => ctx.items.touch(duplicate.id));
        counts.skipped++;
        continue;
      }
      if (await ctx.known?.(op.text, { kind: op.kind, project })) {
        counts.skipped++;
        continue;
      }
      if (planned >= adds) {
        counts.skipped++;
        continue;
      }
      planned++;
      plan.push(() => {
        ctx.items.add(
          {
            kind: op.kind,
            type: op.type,
            project,
            text: op.text,
            quote: op.quote,
            source: `session:${delta.session}`,
            confidence: op.confidence ?? 0.7,
            waits: project !== null && waits(op.text),
          },
          'extract',
          batch,
        );
        counts.added++;
      });
    } else if (op.op !== 'retire' && intoShared(ctx.items.get(op.id), op.text, kept, delta)) {
      counts.skipped++;
    } else if (op.op !== 'retire' && toWait(op.id, op.text)) {
      // The team goes on with the note as it is, and her own computers have the new words. A suggestion for a teammate's
      // note cannot wait: they would read it at once.
      if (op.op === 'update' && ctx.items.get(op.id)!.author) counts.skipped++;
      else
        plan.push(() => {
          const source = `session:${delta.session}`;
          const { kind, type, project, paths = null, share } = ctx.items.require(op.id);
          const { text, quote } = op;
          // More of a note that is on its way there: that one goes as it is, and this waits beside it. The team would get
          // neither. What says that it is wrong takes its place.
          if (op.op === 'update' && share === 'pending')
            ctx.items.add(
              { kind, type, project, paths, text, quote, source, confidence: 0.8, waits: true },
              'extract',
              batch,
            );
          else
            ctx.items.supersede(
              op.id,
              text,
              'extract',
              batch,
              quote,
              source,
              undefined,
              null,
              true,
            );
          counts.updated++;
        });
    } else if (op.op === 'update') {
      plan.push(() => {
        ctx.items.update(op.id, { text: op.text, quote: op.quote }, 'update', 'extract', batch);
        counts.updated++;
      });
    } else if (op.op === 'supersede') {
      plan.push(() => {
        ctx.items.supersede(op.id, op.text, 'extract', batch, op.quote, `session:${delta.session}`);
        counts.updated++;
      });
    } else {
      const reason = ('reason' in op ? op.reason : undefined) ?? 'obsolete';
      plan.push(() => {
        ctx.items.update(op.id, { status: 'retired' }, 'retire', `extract: ${reason}`, batch);
        counts.retired++;
      });
    }
  }
  let episode: number | null = null;
  transaction(ctx.db, () => {
    for (const step of plan) step();
    if (output.episode)
      episode = addEpisode(ctx.db, {
        project: delta.project,
        session: delta.session,
        source: 'extract',
        ended: (ctx.datedByTurns && delta.ended) || Date.now(),
        goal: output.episode.goal ?? null,
        summary: output.episode.summary,
        decisions: output.episode.decisions ?? [],
        openThreads: output.episode.open_threads ?? [],
        nextStep: output.episode.next_step ?? null,
      });
    markExtracted(ctx.db, delta.session, delta.lastEntry, delta.endOffset);
  });
  return {
    batch: counts.added + counts.updated + counts.retired ? batch : null,
    ...counts,
    episode,
  };
}
/** Extract memories from the unseen part of one session. Returns null when there is nothing new. */
export async function extractSession(
  ctx: ExtractContext,
  session: string,
  purpose: 'extract' | 'backfill' | 'import' = 'extract',
): Promise<ExtractResult | null> {
  const delta = await sessionWindow(ctx.db, session);
  if (!delta) return null;
  // A window with no user turn (only tool output) has nothing to learn: move past it for free.
  if (delta.userTurns === 0) {
    markExtracted(ctx.db, session, delta.lastEntry, delta.endOffset);
    return null;
  }
  const query = delta.transcript.slice(-4000);
  const related = (
    await retrieveItems(ctx.db, {
      project: delta.project,
      query,
      embedder: ctx.embedder,
      vectors: ctx.vectors,
    })
  )
    .slice(0, 20)
    .map((s) => s.item);
  const profile = ctx.items.list({ kind: 'profile', limit: 20 });
  const existing = [...new Map([...related, ...profile].map((item) => [item.id, item])).values()];
  const adds = addsLeft(ctx.db, session);
  const { value, usage } = await completeJson(
    ctx.llm,
    prompt('extract'),
    extractionInput(delta, existing, projectName(ctx.db, delta.project), adds),
    checkExtractOutput,
    ctx.signal,
  );
  countBudget(ctx.db, purpose, usage);
  const applied = await applyExtraction(
    ctx,
    delta,
    value,
    new Set(existing.map((item) => item.id)),
    adds,
  );
  return { session, usage, ...applied };
}

/** What learning would do with recent sessions, without changing anything (`memory eval --learning`). */
export interface LearningReplay {
  sessions: number;
  windows: number;
  calls: number;
  added: { session: string; kind: string; type: string; text: string }[];
  updates: number;
  retires: number;
  /** Ops whose quote is not in the transcript. */
  ungrounded: number;
  /** Adds that repeat a note learned elsewhere. */
  duplicates: number;
  /** Adds beyond the window and session limits. */
  overLimit: number;
}
/**
 * Run learning again on the first windows of these sessions, as if they were new: notes learned
 * from the same session are hidden, and nothing is written. `system` swaps in another prompt and
 * `limits: false` turns the add limits off, to compare with learning before 0.24.
 */
export async function replayLearning(
  ctx: ExtractContext,
  sessions: string[],
  options: { system?: string; limits?: boolean; windows?: number } = {},
): Promise<LearningReplay> {
  const report: LearningReplay = {
    sessions: 0,
    windows: 0,
    calls: 0,
    added: [],
    updates: 0,
    retires: 0,
    ungrounded: 0,
    duplicates: 0,
    overLimit: 0,
  };
  const limits = options.limits !== false;
  for (const session of sessions) {
    const own = (item: MemoryItem) => item.source === `session:${session}`;
    let start = 0;
    let added = 0;
    let read = 0;
    for (let w = 0; w < (options.windows ?? 3); w++) {
      const delta = await sessionWindow(ctx.db, session, 80_000, start);
      if (!delta) break;
      start = delta.endOffset;
      if (delta.userTurns === 0) continue;
      const related = (
        await retrieveItems(ctx.db, {
          project: delta.project,
          query: delta.transcript.slice(-4000),
          embedder: ctx.embedder,
          vectors: ctx.vectors,
        })
      )
        .map((s) => s.item)
        .filter((item) => !own(item))
        .slice(0, 20);
      const profile = ctx.items
        .list({ kind: 'profile', limit: 40 })
        .filter((i) => !own(i))
        .slice(0, 20);
      const existing = [...new Map([...related, ...profile].map((i) => [i.id, i])).values()];
      const adds = limits ? Math.max(0, Math.min(WINDOW_ADDS, SESSION_ADDS - added)) : undefined;
      const { value, usage } = await completeJson(
        ctx.llm,
        options.system ?? prompt('extract'),
        extractionInput(delta, existing, projectName(ctx.db, delta.project), adds),
        checkExtractOutput,
        ctx.signal,
      );
      countBudget(ctx.db, 'eval', usage);
      report.calls++;
      read++;
      let planned = 0;
      for (const op of value.ops) {
        if (op.op === 'noop') continue;
        if (!quoteGrounded(op.quote, delta.transcript)) {
          report.ungrounded++;
          continue;
        }
        if (op.op !== 'add') {
          if (op.op === 'retire') report.retires++;
          else report.updates++;
          continue;
        }
        const project = op.kind === 'profile' ? null : delta.project;
        if (await similarActive(ctx, op.text, { kind: op.kind, project }, own)) {
          report.duplicates++;
          continue;
        }
        if (adds !== undefined && planned >= adds) {
          report.overLimit++;
          continue;
        }
        planned++;
        report.added.push({ session, kind: op.kind, type: op.type, text: op.text });
      }
      added += planned;
      if (!delta.more) break;
    }
    if (read) report.sessions++;
    report.windows += read;
  }
  return report;
}
