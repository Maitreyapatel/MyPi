import { mkdir, readFile, appendFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  AGENTS,
  contentWords,
  OTHER_AGENTS,
  RUN_AGENT,
  RUN_SESSION_PREFIX,
  sha256,
} from '@mypi/shared';
import { countBudget, type Row } from './db.js';
import { completeJson, type Llm } from './llm.js';
import type { Memory } from './memory.js';
import { prompt as promptFile } from './prompt-files.js';
import { retrieveItems } from './search.js';
import { SEARCH_ROW } from './sessions.js';

/**
 * Replay real prompts (0.24): every message a person typed in recent sessions, run through recall
 * again as of the moment it was typed. Changes nothing. The gate for changes to recall and learning.
 */
export interface ReplayCase {
  session: string;
  agent: string;
  project: string;
  at: number;
  prompt: string;
  /** The first message of its session. */
  first: boolean;
}
export interface ReplayOptions {
  /** When Claude Code and Codex get the brief: at session start (before 0.24) or with the first prompt. */
  hookBrief?: 'start' | 'prompt';
}
export interface ReplayResult extends ReplayCase {
  /** Note ids recalled for this prompt (session summaries are counted apart). */
  notes: number[];
  sessions: number;
  tokens: number;
  /** Note ids recalled that carry a review flag. */
  flagged: number[];
}
/** What each agent was shown and used in the same days, from the recall log. */
export interface LoggedUse {
  agent: string;
  /** Recalls MyPi made unasked, the notes they showed, and how many were cited or acted on. */
  recalls: number;
  shown: number;
  cited: number;
  applied: number;
  /**
   * Searches the agent ran itself (0.27), the notes they found, and how many of those it cited.
   * Counted apart: the cited share of what MyPi showed unasked keeps its meaning.
   */
  searches: number;
  found: number;
  foundCited: number;
}
const DAY = 86_400_000;
const PROMPT_CHARS = 4000;

/** Every message people typed in sessions that ran since `since`, oldest first, per session. */
export function replayCases(memory: Memory, since: number, until = Date.now()): ReplayCase[] {
  const rows = memory.db
    .prepare(
      `SELECT a.session, a.at, a.text, s.agent, s.project FROM archive a JOIN sessions s ON s.id = a.session
       WHERE a.role = 'user' AND a.at >= ? AND a.at <= ? AND s.project IS NOT NULL
       ORDER BY a.session, a.at, a.id`,
    )
    .all(since, until) as Row[];
  const firstAt = new Map<string, number>();
  for (const row of memory.db
    .prepare(`SELECT session, min(at) AS at FROM archive WHERE role = 'user' GROUP BY session`)
    .all() as Row[])
    firstAt.set(String(row.session), Number(row.at));
  return rows.map((row) => ({
    session: String(row.session),
    agent: String(row.agent ?? 'pi'),
    project: String(row.project),
    at: Number(row.at),
    prompt: String(row.text).slice(0, PROMPT_CHARS),
    first: firstAt.get(String(row.session)) === Number(row.at),
  }));
}

/**
 * Run each case through recall as of its time: notes learned later are left out, notes already
 * shown in the session are not shown again, and hook agents skip short follow-ups as they do live.
 */
export async function replay(
  memory: Memory,
  cases: ReplayCase[],
  options: ReplayOptions = {},
): Promise<ReplayResult[]> {
  const created = (memory.db.prepare('SELECT id, created FROM items').all() as Row[]).map(
    (r) => [Number(r.id), Number(r.created)] as const,
  );
  const served = new Map<string, Set<string>>();
  const results: ReplayResult[] = [];
  const run = async (c: ReplayCase, prompt: string, first: boolean) => {
    const seen = served.get(c.session) ?? new Set<string>();
    served.set(c.session, seen);
    const later = created.filter(([, at]) => at > c.at).map(([id]) => `m:${id}`);
    const response = await memory.recall(
      { session: c.session, cwd: '', prompt, first, exclude: [...seen, ...later] },
      { now: c.at, project: c.project, dryRun: true },
    );
    for (const line of response.lines) seen.add(line.ref);
    return response;
  };
  for (const c of cases) {
    const hook = c.agent !== 'pi';
    let first = c.first;
    let extra = { lines: [] as { ref: string }[], tokens: 0 };
    if (hook && c.first && options.hookBrief !== 'prompt') {
      // Before 0.24 the brief came at session start, with no message to match against.
      extra = await run(c, '', true);
      first = false;
    }
    const skip = hook && !first && contentWords(c.prompt) < 3;
    const response = skip ? { lines: [], tokens: 0 } : await run(c, c.prompt, first);
    const lines = [...extra.lines, ...response.lines];
    const notes = lines.filter((l) => l.ref.startsWith('m:')).map((l) => Number(l.ref.slice(2)));
    results.push({
      ...c,
      notes,
      sessions: lines.length - notes.length,
      tokens: extra.tokens + response.tokens,
      flagged: notes.filter((id) => memory.items.get(id)?.review),
    });
  }
  return results;
}

/**
 * What the recall log says each agent was shown, cited and (from 0.24) applied from `since` to
 * `until`. A session whose transcript was never read still names its agent in its id (`claude:`,
 * `codex:`). Searches the agents ran (0.27) are counted apart from what MyPi showed unasked.
 *
 * A research run's searches (0.33) are rows of their own agent, `research`: never a person's
 * session, and never shown unasked. So a run changes no number of Pi, Claude Code or Codex.
 */
export function loggedUse(
  memory: Memory,
  since: number,
  until = Number.MAX_SAFE_INTEGER,
): LoggedUse[] {
  const byPrefix = [
    ...OTHER_AGENTS.map((agent) => [AGENTS[agent].prefix, agent]),
    [RUN_SESSION_PREFIX, RUN_AGENT],
  ]
    .map(([prefix, agent]) => `WHEN r.session LIKE '${prefix}%' THEN '${agent}'`)
    .join(' ');
  const rows = memory.db
    .prepare(
      `SELECT coalesce(s.agent, CASE ${byPrefix} ELSE 'unknown' END) AS agent, ${SEARCH_ROW} AS search,
         count(*) AS recalls, sum(json_array_length(r.refs)) AS shown,
         sum(json_array_length(r.cited)) AS cited, sum(json_array_length(r.applied)) AS applied
       FROM recalls r LEFT JOIN sessions s ON s.id = r.session WHERE r.at >= ? AND r.at <= ?
       GROUP BY 1, 2`,
    )
    .all(since, until) as Row[];
  const byAgent = new Map<string, LoggedUse>();
  for (const r of rows) {
    const agent = String(r.agent);
    const use = byAgent.get(agent) ?? {
      agent,
      recalls: 0,
      shown: 0,
      cited: 0,
      applied: 0,
      searches: 0,
      found: 0,
      foundCited: 0,
    };
    byAgent.set(agent, use);
    if (Number(r.search)) {
      use.searches = Number(r.recalls);
      use.found = Number(r.shown ?? 0);
      use.foundCited = Number(r.cited ?? 0);
    } else {
      use.recalls = Number(r.recalls);
      use.shown = Number(r.shown ?? 0);
      use.cited = Number(r.cited ?? 0);
      use.applied = Number(r.applied ?? 0);
    }
  }
  return [...byAgent.values()].sort(
    (a, b) => b.recalls + b.searches - (a.recalls + a.searches) || a.agent.localeCompare(b.agent),
  );
}

export interface AgentReport {
  agent: string;
  prompts: number;
  /** Share of prompts that got at least one note. */
  withNotes: number;
  notesPerPrompt: number;
  tokensPerPrompt: number;
  /** Share of the notes shown that carry a review flag. */
  flaggedShare: number;
  sessionsPerPrompt: number;
}
export function summarize(results: ReplayResult[]): AgentReport[] {
  const byAgent = new Map<string, ReplayResult[]>();
  for (const r of results) byAgent.set(r.agent, [...(byAgent.get(r.agent) ?? []), r]);
  return [...byAgent].map(([agent, list]) => {
    const notes = list.reduce((n, r) => n + r.notes.length, 0);
    const n = Math.max(1, list.length);
    return {
      agent,
      prompts: list.length,
      withNotes: list.filter((r) => r.notes.length).length / n,
      notesPerPrompt: notes / n,
      tokensPerPrompt: list.reduce((t, r) => t + r.tokens, 0) / n,
      flaggedShare: notes ? list.reduce((f, r) => f + r.flagged.length, 0) / notes : 0,
      sessionsPerPrompt: list.reduce((s, r) => s + r.sessions, 0) / n,
    };
  });
}

/** A model's verdict on which notes help a prompt, kept so later runs reuse it. */
interface Label {
  key: string;
  note: number;
  helpful: boolean;
  /** The model that gave the verdict (0.27; older lines do not say). */
  model?: string;
}
export interface JudgeReport {
  /** The model asked in this run. Saved verdicts are reused whichever model gave them. */
  model: string;
  /** Prompts with a verdict (cached or new). */
  judged: number;
  /** Model calls made in this run. */
  calls: number;
  /** Of the notes shown, the share the judge called helpful. */
  precision: number;
  /** Of the helpful notes (shown, or among the top candidates), the share that was shown. */
  coverage: number;
  /** Shown notes the judge called unhelpful, most frequent first. */
  noise: { id: number; times: number }[];
}
const caseKey = (r: ReplayCase) => sha256(`${r.project}\n${r.prompt}`).slice(0, 20);
async function loadLabels(path: string) {
  const labels = new Map<string, Map<number, boolean>>();
  const text = await readFile(path, 'utf8').catch(() => '');
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const l = JSON.parse(line) as Label;
      const map = labels.get(l.key) ?? new Map<number, boolean>();
      map.set(l.note, l.helpful);
      labels.set(l.key, map);
    } catch {
      // a torn line from an interrupted run
    }
  }
  return labels;
}

/**
 * Ask a model which notes help each prompt: the notes shown, plus the best other candidates (to see
 * helpful notes recall missed). Verdicts are cached in `cache`, so a before/after pair costs one run.
 */
export async function judge(
  memory: Memory,
  results: ReplayResult[],
  llm: Llm,
  options: { cache: string; max: number; candidates?: number },
): Promise<JudgeReport> {
  const labels = await loadLabels(options.cache);
  await mkdir(dirname(options.cache), { recursive: true, mode: 0o700 });
  // Spread the judged prompts over the whole period, not just the first days.
  const pool = results.filter((r) => contentWords(r.prompt) >= 3);
  const step = Math.max(1, pool.length / Math.max(1, options.max));
  const picked = new Set<ReplayResult>();
  for (let i = 0; i < pool.length && picked.size < options.max; i += step)
    picked.add(pool[Math.floor(i)]!);
  let calls = 0;
  let shown = 0;
  let helpfulShown = 0;
  let helpfulMissed = 0;
  const noise = new Map<number, number>();
  const system = promptFile('judge');
  for (const r of picked) {
    const key = caseKey(r);
    const known = labels.get(key) ?? new Map<number, boolean>();
    const candidates = (
      await retrieveItems(memory.db, {
        project: r.project,
        query: r.prompt,
        embedder: memory.embedder,
        vectors: memory.vectors,
        now: r.at,
        all: true,
      })
    )
      .filter((s) => s.item.created <= r.at && !r.notes.includes(s.item.id))
      .slice(0, options.candidates ?? 12)
      .map((s) => s.item.id);
    const needed = [...new Set([...r.notes, ...candidates])];
    const missing = needed.filter((id) => !known.has(id));
    if (missing.length) {
      const notes = needed.map((id) => memory.items.get(id)).filter((item) => item !== undefined);
      const user = [
        `MESSAGE:\n${r.prompt}`,
        `NOTES:\n${notes.map((n) => `[${n.id}] (${n.type}) ${n.text}`).join('\n')}`,
      ].join('\n\n');
      const { value, usage } = await completeJson(llm, system, user, (v) => {
        const ids = (v as { helpful?: unknown }).helpful;
        if (!Array.isArray(ids)) throw new Error('Expected {"helpful": [ids]}.');
        return new Set(ids.map(Number));
      });
      calls++;
      countBudget(memory.db, 'eval', usage);
      const lines: string[] = [];
      for (const id of needed) {
        known.set(id, value.has(id));
        lines.push(
          JSON.stringify({
            key,
            note: id,
            helpful: value.has(id),
            model: llm.label,
          } satisfies Label),
        );
      }
      labels.set(key, known);
      await appendFile(options.cache, `${lines.join('\n')}\n`, { mode: 0o600 });
    }
    for (const id of r.notes) {
      shown++;
      if (known.get(id)) helpfulShown++;
      else noise.set(id, (noise.get(id) ?? 0) + 1);
    }
    for (const id of candidates) if (known.get(id)) helpfulMissed++;
  }
  return {
    model: llm.label,
    judged: picked.size,
    calls,
    precision: shown ? helpfulShown / shown : 1,
    coverage: helpfulShown + helpfulMissed ? helpfulShown / (helpfulShown + helpfulMissed) : 1,
    noise: [...noise]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([id, times]) => ({ id, times })),
  };
}

/** The replay period: the last `days` days. */
export const replaySince = (days: number, now = Date.now()) => now - days * DAY;
