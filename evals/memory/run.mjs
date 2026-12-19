#!/usr/bin/env node
// The memory eval runner: real messages replayed through recall as of when they were typed, from
// a COPY of a memory folder. The gate for changes to recall and learning.
//
//   node evals/memory/run.mjs --vault DIR --end 2026-12-13T23:00:00Z [--days 14]
//                             [--hook-brief start|prompt] [--out FILE] [--review]
//                             [--judge [--max 100] [--cache FILE]]
//                             [--learning [--sessions 10]]
//
// --vault      a folder that holds mypi.sqlite, or that file (default: MYPI_EVAL_VAULT). Give a
//              copy, never the memory a running MyPi uses. This tool copies it again to a
//              temporary folder before opening it: opening migrates a memory, and judging counts
//              its model calls there.
// --end        the end of the period. Fix it, and two runs cover the same messages.
// --judge      also ask a model which notes help each message (model calls, on your own login).
//              Verdicts are saved in --cache (default DIR/eval/judged.jsonl) and reused.
// --learning   instead: learn again from the last sessions before --end, saving nothing.
// --review     first flag notes for a look as the daily job does, as of --end, day after day
//              until no more are flagged. Only the daily job writes flags, so without this a copy
//              has only the flags of the release that used it. Counts in meta.review.
// --out        also write the result with every message's own row. That file holds the messages.
//
// Prints one JSON result. Each result names the commit, version, end time and model it came from.
// Results, verdicts and memory copies are private: keep them out of the repository.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { has, loadLlm, loadMyPi, localEmbedder, opt, stamp, vaultFile } from './lib.mjs';

const number = (value, fallback, name) => {
  const n = Number(value ?? fallback);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--${name} takes a number above 0.`);
  return n;
};
/**
 * Run the eval. `deps` lets a test bring MyPi's code (`lib`), a search model (`embedder`, or null
 * for none) and a model to ask (`llm`); the command line loads the build and the person's own.
 */
export async function runEval(options, deps = {}) {
  const lib = deps.lib ?? (await loadMyPi());
  const { memory: mypi, shared } = lib;
  const source = vaultFile(options.vault);
  const end = options.end ? Date.parse(options.end) : Date.now();
  if (!Number.isFinite(end)) throw new Error('--end takes a time, like 2026-12-13T23:00:00Z.');
  const days = number(options.days, 14, 'days');
  const hookBrief = options.hookBrief ?? shared.HOOK_BRIEF;
  if (hookBrief !== 'start' && hookBrief !== 'prompt')
    throw new Error('--hook-brief takes start or prompt.');

  const work = mkdtempSync(join(tmpdir(), 'mypi-memory-eval-'));
  let own;
  let memory;
  try {
    for (const part of ['', '-wal', '-shm'])
      if (existsSync(source + part)) copyFileSync(source + part, join(work, `mypi.sqlite${part}`));
    if (deps.embedder === undefined) own = await localEmbedder(lib);
    const embedder = own ?? deps.embedder ?? undefined;
    // No session folder: nothing new is read into the copy.
    memory = mypi.Memory.open({ vault: work, sessions: join(work, 'sessions'), embedder });
    const meta = {
      ...stamp(),
      end: new Date(end).toISOString(),
      days,
      hookBrief,
      // Null: no local search model, so notes were matched by their words only.
      embedder: embedder?.key ?? null,
      judgeModel: null,
      learningModel: null,
      review: null,
    };
    if (options.review) meta.review = reviewAsOf(mypi, memory, embedder, end);
    if (options.learning) {
      const sessions = memory.db
        .prepare(
          `SELECT id FROM sessions WHERE paused = 0 AND forgotten = 0 AND project IS NOT NULL
           AND last_activity <= ?
           AND EXISTS (SELECT 1 FROM archive a WHERE a.session = sessions.id AND a.role = 'user')
           ORDER BY last_activity DESC LIMIT ?`,
        )
        .all(end, number(options.sessions, 10, 'sessions'))
        .map((row) => row.id);
      const llm = deps.llm ?? (await loadLlm(shared, memory.settings().model ?? null));
      if (!llm) throw new Error('Learning needs a model login. Run mypi, then /login.');
      const learning = await mypi.replayLearning(
        { db: memory.db, items: memory.items, llm, embedder, vectors: memory.vectors },
        sessions,
      );
      return { meta: { ...meta, learningModel: llm.label }, learning };
    }
    const since = mypi.replaySince(days, end);
    const cases = mypi.replayCases(memory, since, end);
    const results = await mypi.replay(memory, cases, { hookBrief });
    let judged = null;
    if (options.judge) {
      const llm = deps.llm ?? (await loadLlm(shared));
      if (!llm) throw new Error('Judging needs a model login. Run mypi, then /login.');
      judged = await mypi.judge(memory, results, llm, {
        cache: resolve(options.cache ?? join(dirname(source), 'eval', 'judged.jsonl')),
        max: number(options.max, 100, 'max'),
      });
      meta.judgeModel = judged.model;
    }
    const report = {
      meta,
      cases: cases.length,
      agents: mypi.summarize(results),
      logged: mypi.loggedUse(memory, since, end),
      judged,
    };
    if (options.out) {
      const out = resolve(options.out);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, `${JSON.stringify({ ...report, results }, null, 1)}\n`, { mode: 0o600 });
    }
    return report;
  } finally {
    memory?.close();
    await own?.close();
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * The daily review pass (flagForReview, at most 20 notes a day) run as of `end` until it flags
 * nothing more: the flags this code sets once it has run for a while. Its own count per reason.
 */
function reviewAsOf(mypi, memory, embedder, end) {
  const total = {};
  for (let day = 0; day < 1000; day++) {
    const flagged = mypi.flagForReview(memory.db, memory.vectors, embedder?.key, end);
    for (const [reason, n] of Object.entries(flagged)) total[reason] = (total[reason] ?? 0) + n;
    if (!Object.values(flagged).some(Boolean)) break;
  }
  return total;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  try {
    const report = await runEval({
      vault: opt(args, 'vault'),
      end: opt(args, 'end'),
      days: opt(args, 'days'),
      hookBrief: opt(args, 'hook-brief'),
      judge: has(args, 'judge'),
      max: opt(args, 'max'),
      cache: opt(args, 'cache'),
      out: opt(args, 'out'),
      learning: has(args, 'learning'),
      sessions: opt(args, 'sessions'),
      review: has(args, 'review'),
    });
    console.log(JSON.stringify(report, null, 1));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
