import { ITEM_TYPES, truncate, type ItemType, type MemoryItem } from '@mypi/shared';
import { countBudget, newBatch, transaction, type Db } from './db.js';
import { addEpisode } from './episodes.js';
import { Items } from './items.js';
import { completeJson, type Llm, type LlmUsage } from './llm.js';
import { prompt } from './prompt-files.js';
import { projectName } from './projects.js';
import { retrieveItems, type VectorIndex } from './search.js';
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
export function extractionInput(
  delta: Delta,
  existing: MemoryItem[],
  project: string | null,
): string {
  const notes =
    existing.map((item) => `${item.id} · ${item.kind} · ${item.type} · ${item.text}`).join('\n') ||
    '(none)';
  return `PROJECT: ${project ?? 'unknown'}\n\nEXISTING NOTES:\n${notes}\n\nTRANSCRIPT:\n${delta.transcript}`;
}
async function similarActive(
  ctx: ExtractContext,
  text: string,
  scope: { kind: string; project: string | null },
) {
  const exact = ctx.items
    .list({ project: scope.project, limit: 1000 })
    .find((item) => item.kind === scope.kind && normalize(item.text) === normalize(text));
  if (exact) return exact;
  if (!ctx.embedder || !ctx.vectors) return undefined;
  try {
    const vector = await ctx.embedder.embed(text);
    const vectors = ctx.vectors.get('item', ctx.embedder.key);
    for (const item of ctx.items.list({ project: scope.project, limit: 1000 })) {
      const other = vectors.get(item.id);
      if (other && item.kind === scope.kind && cosine(vector, other) >= 0.92) return item;
    }
  } catch {
    /* no embedding: exact match only */
  }
  return undefined;
}
/** Apply validated ops in one journal batch. Ops that fail grounding or reference unknown ids are skipped. */
export async function applyExtraction(
  ctx: ExtractContext,
  delta: Delta,
  output: ExtractOutput,
  allowed: Set<number>,
) {
  const batch = newBatch(`extract:${delta.session}`);
  const counts = { added: 0, updated: 0, retired: 0, skipped: 0 };
  const plan: (() => void)[] = [];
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
      const duplicate = await similarActive(ctx, op.text, { kind: op.kind, project });
      if (duplicate) {
        plan.push(() => ctx.items.touch(duplicate.id));
        counts.skipped++;
        continue;
      }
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
          },
          'extract',
          batch,
        );
        counts.added++;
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
        ended: Date.now(),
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
  purpose: 'extract' | 'backfill' = 'extract',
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
  const { value, usage } = await completeJson(
    ctx.llm,
    prompt('extract'),
    extractionInput(delta, existing, projectName(ctx.db, delta.project)),
    checkExtractOutput,
    ctx.signal,
  );
  countBudget(ctx.db, purpose, usage);
  const applied = await applyExtraction(
    ctx,
    delta,
    value,
    new Set(existing.map((item) => item.id)),
  );
  return { session, usage, ...applied };
}
