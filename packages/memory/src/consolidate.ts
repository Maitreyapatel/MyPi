import { agentLine, looksPersonal, truncate, type MemoryItem } from '@mypi/shared';
import { countBudget, newBatch, transaction, type Db } from './db.js';
import { Items, keptOf } from './items.js';
import { personalStill } from './kept.js';
import { completeJson, type Llm } from './llm.js';
import { prompt } from './prompt-files.js';
import { cosine } from './embeddings.js';
import type { VectorIndex } from './search.js';

const isAuto = (item: MemoryItem) =>
  item.source.startsWith('session:') || item.source.startsWith('import:');
/**
 * Daily, model-free tidy: near-duplicates in the same scope supersede the older note (pinned wins),
 * and old automatic notes that were never used and have low confidence are retired.
 */
export function consolidateDeterministic(
  db: Db,
  items: Items,
  vectors: VectorIndex | undefined,
  model: string | undefined,
  now = Date.now(),
) {
  const batch = newBatch('tidy');
  let merged = 0;
  let retired = 0;
  const active = items.list({ limit: 100_000 });
  const vecs = vectors && model ? vectors.get('item', model) : undefined;
  transaction(db, () => {
    const gone = new Set<number>();
    if (vecs)
      for (let i = 0; i < active.length; i++) {
        const a = active[i]!;
        if (gone.has(a.id)) continue;
        for (let j = i + 1; j < active.length; j++) {
          const b = active[j]!;
          if (gone.has(b.id) || a.kind !== b.kind || a.project !== b.project || a.type !== b.type)
            continue;
          // Teammates' notes are theirs to tidy: MyPi would only leave them a suggestion, daily.
          if (a.author || b.author) continue;
          // One you keep from the team and one it has stay two notes.
          if (keptOf(a) !== keptOf(b)) continue;
          const va = vecs.get(a.id);
          const vb = vecs.get(b.id);
          if (!va || !vb || cosine(va, vb) < 0.92) continue;
          const keep =
            a.status === 'pinned' || (b.status !== 'pinned' && a.updated >= b.updated) ? a : b;
          const drop = keep === a ? b : a;
          items.update(
            drop.id,
            { status: 'superseded', supersededBy: keep.id },
            'supersede',
            'tidy: duplicate',
            batch,
          );
          gone.add(drop.id);
          merged++;
          if (drop === a) break;
        }
      }
    for (const item of active) {
      if (gone.has(item.id) || item.status === 'pinned' || !isAuto(item)) continue;
      if (item.useCount === 0 && item.confidence < 0.5 && now - item.created > 60 * 86_400_000) {
        items.update(item.id, { status: 'retired' }, 'retire', 'tidy: unused for 60 days', batch);
        retired++;
      }
    }
  });
  return { batch, merged, retired };
}
type Action =
  | { action: 'keep'; id: number }
  | { action: 'rewrite'; id: number; text: string }
  | { action: 'merge'; ids: number[]; text: string }
  | { action: 'retire'; id: number; reason?: string };
function checkActions(raw: unknown): Action[] {
  const list = (raw as { actions?: unknown[] })?.actions;
  if (!Array.isArray(list)) throw new Error('Missing actions.');
  const result: Action[] = [];
  for (const entry of list) {
    const a = entry as Record<string, unknown>;
    const text =
      typeof a.text === 'string' && a.text.trim() ? truncate(a.text.trim(), 600) : undefined;
    if (a.action === 'keep' && Number.isInteger(a.id))
      result.push({ action: 'keep', id: Number(a.id) });
    else if (a.action === 'rewrite' && Number.isInteger(a.id) && text)
      result.push({ action: 'rewrite', id: Number(a.id), text });
    else if (a.action === 'retire' && Number.isInteger(a.id))
      result.push({ action: 'retire', id: Number(a.id) });
    else if (a.action === 'merge' && Array.isArray(a.ids) && a.ids.length > 1 && text)
      result.push({ action: 'merge', ids: a.ids.map(Number).filter(Number.isInteger), text });
  }
  return result;
}
/** Model-assisted tidy of one or more projects' notes (used after import and by `memory tidy`). */
export async function consolidateWithModel(
  db: Db,
  items: Items,
  llm: Llm,
  options: {
    maxCalls?: number;
    batchSize?: number;
    signal?: AbortSignal;
  } = {},
) {
  const batch = newBatch('tidy-model');
  const maxCalls = options.maxCalls ?? 10;
  const size = options.batchSize ?? 40;
  const groups = new Map<string, MemoryItem[]>();
  for (const item of items.list({ limit: 100_000, status: ['active'] })) {
    // What you keep from the team is never read beside what it has: words of one could end in the other.
    // Nor is what looks personal, which a team's first look may keep.
    const how = keptOf(item) ?? (item.project && personalStill(items, item) ? 'personal' : 'open');
    const key = `${item.project ?? 'profile'} ${how}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const counts = { calls: 0, kept: 0, rewritten: 0, merged: 0, retired: 0 };
  const chunks: MemoryItem[][] = [];
  for (const group of [...groups.values()].sort((a, b) => b.length - a.length))
    for (let i = 0; i < group.length; i += size) chunks.push(group.slice(i, i + size));
  for (const chunk of chunks) {
    if (counts.calls >= maxCalls) break;
    const ids = new Set(chunk.map((item) => item.id));
    const notes = chunk
      .map((item) => `${item.id} · ${item.type} · ${agentLine(item.text)}`)
      .join('\n');
    const { value, usage, calls } = await completeJson(
      llm,
      prompt('consolidate'),
      `NOTES:\n${notes}`,
      checkActions,
      options.signal,
    );
    counts.calls += calls;
    countBudget(db, 'tidy', usage);
    // New words of a note that looks personal look so too, or a team would take them for open ones.
    const looks = (id: number, text: string) => {
      const item = items.get(id);
      return !item?.project || !looksPersonal(item) || looksPersonal({ ...item, text });
    };
    transaction(db, () => {
      for (const action of value) {
        if (action.action === 'rewrite' && !looks(action.id, action.text)) continue;
        if (action.action === 'merge' && action.ids.some((id) => !looks(id, action.text))) continue;
        if (action.action === 'keep') counts.kept++;
        else if (action.action === 'rewrite' && ids.has(action.id)) {
          items.update(action.id, { text: action.text }, 'edit', 'tidy: rewrite', batch);
          counts.rewritten++;
        } else if (action.action === 'retire' && ids.has(action.id)) {
          items.update(action.id, { status: 'retired' }, 'retire', 'tidy: not useful', batch);
          counts.retired++;
        } else if (action.action === 'merge') {
          const valid = action.ids.filter(
            (id) => ids.has(id) && items.get(id)?.status === 'active',
          );
          if (valid.length < 2) continue;
          const [first, ...rest] = valid;
          // Notes that one of these replaced before: their words may be in the new text too (`Items.line`).
          const earlier = items.line(first!).filter((id) => !valid.includes(id));
          items.update(
            first!,
            { text: action.text, confidence: 0.6 },
            'edit',
            'tidy: merge',
            batch,
          );
          for (const id of rest)
            items.update(
              id,
              { status: 'superseded', supersededBy: first! },
              'supersede',
              'tidy: merge',
              batch,
            );
          for (const id of earlier) items.update(id, {}, 'supersede', 'tidy: merge', batch);
          counts.merged += rest.length;
        }
      }
    });
  }
  return { batch, ...counts };
}
