import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { MemoryItem } from '@mypi/shared';
import type { Db } from './db.js';
import { countBudget } from './db.js';
import type { Items } from './items.js';
import { completeJson, type Llm } from './llm.js';
import { prompt } from './prompt-files.js';
import { resolveProject } from './projects.js';

export interface GoldenCase {
  query: string;
  project: string | null;
  expected: number[];
}
export interface Retrieved {
  ids: number[];
  tokens: number;
}
export interface EvalReport {
  name: string;
  cases: number;
  recallAt5: number;
  mrr: number;
  meanTokens: number;
  p95Tokens: number;
}
export async function evaluate(
  name: string,
  cases: GoldenCase[],
  retrieve: (c: GoldenCase) => Promise<Retrieved>,
) {
  let hits = 0;
  let rr = 0;
  const tokens: number[] = [];
  for (const c of cases) {
    const result = await retrieve(c);
    tokens.push(result.tokens);
    const rank = result.ids.slice(0, 5).findIndex((id) => c.expected.includes(id));
    if (rank >= 0) hits++;
    const full = result.ids.findIndex((id) => c.expected.includes(id));
    if (full >= 0) rr += 1 / (full + 1);
  }
  tokens.sort((a, b) => a - b);
  const n = Math.max(1, cases.length);
  return {
    name,
    cases: cases.length,
    recallAt5: hits / n,
    mrr: rr / n,
    meanTokens: tokens.reduce((a, b) => a + b, 0) / n,
    p95Tokens: tokens[Math.min(tokens.length - 1, Math.floor(tokens.length * 0.95))] ?? 0,
  } satisfies EvalReport;
}
/** One prompt through the whole recall path (brief, notes, session summaries). */
export interface RecallCase {
  name: string;
  prompt: string;
  first?: boolean;
  /** Refs that should be recalled ("m:12", "e:3"); empty for prompts that need nothing. */
  expected: string[];
  /** Refs that must not be recalled: another task's notes, an unrelated or stale session. */
  forbidden?: string[];
}
export interface RecallEvalReport {
  name: string;
  cases: number;
  /** Cases with expected refs that got at least one of them. */
  found: number;
  /** Of the labeled refs recalled, the share that were expected (not forbidden). */
  precision: number;
  /** Cases that recalled at least one forbidden ref. */
  wrong: number;
  meanLines: number;
  meanTokens: number;
  p95Tokens: number;
}
/** Run cases through recall: does it bring what helps and leave out what doesn't? */
export async function evaluateRecall(
  name: string,
  cases: RecallCase[],
  run: (c: RecallCase) => Promise<{ refs: string[]; tokens: number }>,
): Promise<RecallEvalReport> {
  let found = 0;
  let withExpected = 0;
  let good = 0;
  let bad = 0;
  let wrong = 0;
  let lines = 0;
  const tokens: number[] = [];
  for (const c of cases) {
    const result = await run(c);
    const forbidden = new Set(c.forbidden ?? []);
    const hits = result.refs.filter((r) => c.expected.includes(r)).length;
    const misses = result.refs.filter((r) => forbidden.has(r)).length;
    if (c.expected.length) {
      withExpected++;
      if (hits) found++;
    }
    good += hits;
    bad += misses;
    if (misses) wrong++;
    lines += result.refs.length;
    tokens.push(result.tokens);
  }
  tokens.sort((a, b) => a - b);
  const n = Math.max(1, cases.length);
  return {
    name,
    cases: cases.length,
    found: found / Math.max(1, withExpected),
    precision: good + bad ? good / (good + bad) : 1,
    wrong: wrong / n,
    meanLines: lines / n,
    meanTokens: tokens.reduce((a, b) => a + b, 0) / n,
    p95Tokens: tokens[Math.min(tokens.length - 1, Math.floor(tokens.length * 0.95))] ?? 0,
  };
}
/** Test prompts; with a db, projects merged since the set was built resolve to where the notes are. */
export async function loadGolden(path: string, db?: Db): Promise<GoldenCase[]> {
  const text = await readFile(path, 'utf8');
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as GoldenCase)
    .map((c) => (db && c.project ? { ...c, project: resolveProject(db, c.project) } : c));
}
/** Ask the model to write realistic future prompts for a sample of notes (one-time, private). */
export async function buildGolden(
  db: Db,
  items: Items,
  llm: Llm,
  path: string,
  options: { perCall?: number; maxCalls?: number; signal?: AbortSignal } = {},
): Promise<GoldenCase[]> {
  const pool = items.list({ limit: 100_000 }).filter((item) => item.text.length > 30);
  const perCall = options.perCall ?? 25;
  const cases: GoldenCase[] = [];
  const byId = new Map<number, MemoryItem>(pool.map((item) => [item.id, item]));
  for (let call = 0; call < (options.maxCalls ?? 4) && call * perCall < pool.length; call++) {
    const sample = pool
      .filter(
        (_, index) => index % Math.ceil(pool.length / (perCall * (options.maxCalls ?? 4))) === 0,
      )
      .slice(call * perCall, (call + 1) * perCall);
    if (!sample.length) break;
    const notes = sample.map((item) => `${item.id} · ${item.type} · ${item.text}`).join('\n');
    const { value, usage } = await completeJson(
      llm,
      prompt('golden'),
      `NOTES:\n${notes}`,
      (raw) => {
        const list = (raw as { cases?: unknown[] }).cases;
        if (!Array.isArray(list)) throw new Error('Missing cases.');
        return list as { id: number; query: string }[];
      },
      options.signal,
    );
    countBudget(db, 'eval', usage);
    for (const entry of value) {
      const item = byId.get(Number(entry.id));
      if (item && typeof entry.query === 'string' && entry.query.trim())
        cases.push({ query: entry.query.trim(), project: item.project, expected: [item.id] });
    }
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, cases.map((c) => JSON.stringify(c)).join('\n') + '\n', { mode: 0o600 });
  return cases;
}
