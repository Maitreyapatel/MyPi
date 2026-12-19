import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { measuringLine, writeFileAtomic } from '@mypi/shared';
import { git } from './git.js';
import type { GoalProgress, GoalReport } from './goals.js';

/** How long a report is kept for the same commit and an unchanged tree (0.32). */
export const GOALS_KEPT_MS = 60 * 60_000;
/** How long a finished measurement waits for the one who started it to collect it. */
const COLLECT_MS = 10 * 60_000;

interface Job {
  id: string;
  repo: string;
  started: number;
  progress: GoalProgress | null;
  settled: boolean;
  promise: Promise<GoalReport>;
}
interface Kept {
  commit: string;
  at: number;
  report: GoalReport;
}
/** The commit checked out, and whether the files are as committed (MyPi's own `.mypi/` aside). */
async function treeState(repo: string): Promise<{ head: string | null; clean: boolean }> {
  const head = await git(repo, 'rev-parse', 'HEAD').catch(() => null);
  const status = await git(repo, 'status', '--porcelain', '--', '.', ':(exclude).mypi').catch(
    () => null,
  );
  return { head, clean: status === '' };
}

/**
 * The goal finder as `research/goals` runs it (0.32): one measurement per repository at a time,
 * which anyone asking joins; its progress for whoever asks without waiting; and the last report
 * that found goals, kept an hour for the same commit and an unchanged tree. A report with a
 * problem is never kept: its fix often changes nothing git sees, such as installing packages.
 */
export class GoalFinder {
  private readonly jobs = new Map<string, Job>();
  private readonly running = new Map<string, Job>();
  constructor(
    private readonly options: {
      /** Where the kept reports are written, so they outlive a restart. */
      file: string;
      find: (repo: string, onProgress: (progress: GoalProgress) => void) => Promise<GoalReport>;
      now?: () => number;
    },
  ) {}
  private now() {
    return this.options.now?.() ?? Date.now();
  }
  private kept(): Record<string, Kept> {
    try {
      return JSON.parse(readFileSync(this.options.file, 'utf8')) as Record<string, Kept>;
    } catch {
      return {};
    }
  }
  /** The last report replaces the one kept before; one that cannot be kept leaves none. */
  private async keep(repo: string, entry: Kept | null) {
    const all = this.kept();
    if (entry) all[repo] = entry;
    else delete all[repo];
    for (const [key, k] of Object.entries(all))
      if (this.now() - k.at >= GOALS_KEPT_MS) delete all[key];
    await writeFileAtomic(this.options.file, JSON.stringify(all)).catch(() => {});
  }
  /**
   * The goals of `repo`. `fresh` measures again rather than use a kept report. `wait: false`
   * answers at once: with `measuring` while it still measures; ask again with the `job` it gave.
   */
  async ask(
    repo: string,
    request: { fresh?: boolean; wait?: boolean; job?: string } = {},
  ): Promise<GoalReport> {
    const wait = request.wait !== false;
    // The one who started (or joined) a measurement collects it, finished or not.
    const known = request.job ? this.jobs.get(request.job) : undefined;
    if (known && known.repo === repo) return this.answer(known, wait);
    const state = await treeState(repo);
    const kept = this.kept()[repo];
    if (
      !request.fresh &&
      state.clean &&
      kept &&
      kept.commit === state.head &&
      this.now() - kept.at < GOALS_KEPT_MS
    )
      return { ...kept.report, measuredAt: kept.at, reused: true };
    return this.answer(this.running.get(repo) ?? this.start(repo, state), wait);
  }
  private start(repo: string, state: { head: string | null; clean: boolean }): Job {
    const job: Job = {
      id: randomUUID(),
      repo,
      started: this.now(),
      progress: null,
      settled: false,
      promise: Promise.resolve(null as unknown as GoalReport),
    };
    job.promise = this.options
      .find(repo, (progress) => (job.progress = progress))
      .then(async (report) => {
        const at = this.now();
        const keep = state.clean && state.head && report.goals.length && !report.problems.length;
        await this.keep(repo, keep ? { commit: state.head!, at, report } : null);
        return { ...report, measuredAt: at };
      })
      .finally(() => {
        job.settled = true;
        this.running.delete(repo);
        setTimeout(() => this.jobs.delete(job.id), COLLECT_MS).unref();
      });
    // A failure is told to whoever asks next, not lost as an unhandled one.
    job.promise.catch(() => {});
    this.running.set(repo, job);
    this.jobs.set(job.id, job);
    return job;
  }
  private async answer(job: Job, wait: boolean): Promise<GoalReport> {
    if (wait || job.settled) return { ...(await job.promise), job: job.id };
    const measuring = job.progress ?? { title: '', n: 0, of: 0 };
    return {
      repo: job.repo,
      goals: [],
      dropped: [],
      problems: [],
      line: measuringLine(measuring),
      ms: this.now() - job.started,
      measuring,
      job: job.id,
    };
  }
}
