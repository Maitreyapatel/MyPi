import {
  callsToday,
  consolidateDeterministic,
  flagForReview,
  flagMissingPaths,
  getMeta,
  setMeta,
  today,
  type Llm,
  type Memory,
} from '@mypi/memory';
import { backfillTried, TaskStore } from '@mypi/research';
import { errorMessage, snapshot } from '@mypi/shared';
import type { Events } from './server.js';

export interface JobsOptions {
  memory: Memory;
  events: Events;
  llm: () => Promise<Llm | null>;
  backups: string;
  log: (line: string) => void;
  idleMs?: number;
  /**
   * Runs after each index pass of the loop (0.33: what the checks that just ended saw). It is
   * outside the pass's transaction, so it may take its time and ask git.
   */
  afterIndex?: () => Promise<unknown>;
}
/** Background work: index sessions, learn from idle sessions, embed, tidy and back up daily. */
export class Jobs {
  private timer: ReturnType<typeof setInterval> | undefined;
  private chain: Promise<unknown> = Promise.resolve();
  private soon = new Set<string>();
  private failures = new Map<string, number>();
  running = false;
  constructor(readonly options: JobsOptions) {}
  start() {
    const { memory } = this.options;
    if (getMeta<number>(memory.db, 'baseline-at') === undefined)
      setMeta(memory.db, 'baseline-at', Date.now());
    // 0.30, once: the attempts measured before the record of what was tried existed (ADR 0009).
    void this.queue('tried', async () => {
      const added = backfillTried(new TaskStore(memory.db));
      if (added) this.options.log(`research: ${added} earlier attempts joined what was tried`);
    });
    void this.queue('startup', () => this.startup());
    this.timer = setInterval(() => void this.queue('tick', () => this.tick()), 5000);
    this.timer.unref();
  }
  stop() {
    clearInterval(this.timer);
    return this.chain;
  }
  /** Run one job at a time; errors are logged, never fatal. */
  queue<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
    const next = this.chain.then(async () => {
      this.running = true;
      try {
        return await fn();
      } catch (error) {
        this.options.log(`${name} failed: ${errorMessage(error)}`);
        return undefined;
      } finally {
        this.running = false;
      }
    });
    this.chain = next;
    return next;
  }
  /** Ask for extraction of a session as soon as possible (session ended or compacted). */
  extractSoon(session: string) {
    this.soon.add(session);
    void this.queue('extract-soon', () => this.tick());
  }
  private async startup() {
    await this.options.memory.index();
  }
  private async tick() {
    const { memory } = this.options;
    const indexed = await memory.index();
    if (indexed.messages || indexed.episodes)
      this.options.events.emit('memory.indexed', { ...indexed });
    // Every time, not only when this pass read something: another caller's pass may have.
    await this.options
      .afterIndex?.()
      .catch((error: unknown) => this.options.log(`after indexing: ${errorMessage(error)}`));
    await memory
      .embedPending(16)
      .catch((error) => this.options.log(`embedding failed: ${errorMessage(error)}`));
    await this.extractIdle();
    await this.daily();
  }
  /** Learn one window from each idle session: live ones first, then the 30 days before connecting. */
  private async extractIdle() {
    const { memory } = this.options;
    const settings = memory.settings();
    if (!settings.extraction) return;
    const { live, backfill } = memory.dueSessions(this.options.idleMs ?? 120_000, this.soon);
    const capped = (purpose: 'extract' | 'backfill') =>
      callsToday(memory.db, purpose) >=
      (purpose === 'extract' ? settings.dailyExtractions : (settings.backfillCalls ?? 20));
    if ((!live.length || capped('extract')) && (!backfill.length || capped('backfill'))) return;
    const llm = await this.options.llm();
    if (!llm) return;
    for (const [sessions, purpose] of [
      [live, 'extract'],
      [backfill, 'backfill'],
    ] as const)
      for (const session of sessions) {
        this.soon.delete(session);
        if (capped(purpose)) break;
        try {
          await this.learn(session, llm, purpose);
          this.failures.delete(session);
        } catch (error) {
          // One bad session must not stop the others, nor spend calls on the same window forever.
          const tries = (this.failures.get(session) ?? 0) + 1;
          this.failures.set(session, tries);
          this.options.log(`learning ${session} failed (${tries}): ${errorMessage(error)}`);
          if (tries >= 2) {
            await memory.skipWindow(session);
            this.failures.delete(session);
            this.options.log(`skipped a window of ${session} after ${tries} failures`);
          }
        }
      }
  }
  private async learn(session: string, llm: Llm, purpose: 'extract' | 'backfill') {
    const result = await this.options.memory.extract(session, llm, undefined, purpose);
    if (!result) return;
    this.options.log(
      `${purpose === 'backfill' ? 'learned from history' : 'extracted'} ${session}: +${result.added} ~${result.updated} -${result.retired} skipped ${result.skipped}`,
    );
    this.options.events.emit('memory.extracted', {
      session,
      added: result.added,
      updated: result.updated,
      retired: result.retired,
      batch: result.batch,
    });
  }
  private async daily() {
    const { memory, log } = this.options;
    if (getMeta<string>(memory.db, 'daily') === today()) return;
    setMeta(memory.db, 'daily', today());
    // The copy first: it keeps the notes as they were before today's tidy.
    const path = await snapshot(memory.db, this.options.backups);
    const tidy = consolidateDeterministic(
      memory.db,
      memory.items,
      memory.vectors,
      memory.embedder?.key,
      Date.now(),
      // Those that sync have their turn after the next sync (`everywhere`).
      memory.syncs?.() ? 'here' : 'all',
    );
    const review = flagForReview(memory.db, memory.vectors, memory.embedder?.key);
    // Notes that name files the repository no longer has (0.24).
    const gone = flagMissingPaths(memory.db);
    log(
      `daily: merged ${tidy.merged}, retired ${tidy.retired}, flagged ${review.conflict + review.stale + review.unused + gone.missing} for review (${gone.missing} name missing files, ${gone.cleared} cleared), backup ${path}`,
    );
  }
}
