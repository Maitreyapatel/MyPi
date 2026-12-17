import type { DatabaseSync } from 'node:sqlite';
import type { ExperimentStatus, IdeaStatus, IdeaView } from '@mypi/shared';

type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
export function toIdea(row: Row): IdeaView {
  return {
    id: Number(row.id),
    task: String(row.task),
    parent: num(row.parent),
    kind: (row.kind as IdeaView['kind']) ?? 'optimize',
    title: String(row.title),
    brief: String(row.brief ?? ''),
    status: row.status as IdeaStatus,
    priority: Number(row.priority),
    maxAgents: Number(row.max_agents),
    createdBy: String(row.created_by),
    experiments: Number(row.experiments),
    kept: Number(row.kept),
    bestDelta: num(row.best_delta),
    failures: Number(row.failures),
    summary: (row.summary as string | null) ?? null,
    created: Number(row.created),
    updated: Number(row.updated),
  };
}
const STOP = new Set([
  'the',
  'a',
  'an',
  'to',
  'of',
  'and',
  'or',
  'in',
  'on',
  'for',
  'with',
  'by',
  'it',
  'try',
]);
/** The words `similarity` compares (lower case, without the commonest ones). */
export const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !STOP.has(w)),
  );
/** Word-overlap similarity (Jaccard) of two sets from `words`. */
export function overlap(x: Set<string>, y: Set<string>): number {
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}
/** Word-overlap similarity (Jaccard), used to avoid queueing the same idea twice. */
export function similarity(a: string, b: string): number {
  return overlap(words(a), words(b));
}
/**
 * Spec "# Ideas" prose → one idea per top-level bullet. Deeper bullets and indented lines under a
 * bullet belong to that idea's brief; prose without bullets stays general guidance.
 */
export function ideasFromSpec(text: string): { title: string; brief: string }[] {
  const bullet = /^(\s*)(?:[-*]|\d+[.)])\s+(.+)$/;
  const lines = text.split('\n');
  const indents = lines.flatMap((l) => {
    const m = bullet.exec(l);
    return m ? [m[1]!.replace(/\t/g, '    ').length] : [];
  });
  if (!indents.length) return [];
  const top = Math.min(...indents);
  const ideas: { title: string; extra: string[] }[] = [];
  for (const line of lines) {
    const m = bullet.exec(line);
    const indent = (/^\s*/.exec(line)?.[0] ?? '').replace(/\t/g, '    ').length;
    if (m && indent === top) ideas.push({ title: m[2]!.trim(), extra: [] });
    else if (!line.trim()) continue;
    else if (indent > top && ideas.length) ideas.at(-1)!.extra.push(line.trim());
    else if (indent <= top && !m) ideas.push({ title: '', extra: [] }); // prose ends an idea
  }
  return ideas
    .filter((i) => i.title)
    .map((i) => {
      const brief = [i.title.length > 80 ? i.title : '', ...i.extra].filter(Boolean).join('\n');
      return { title: i.title.slice(0, 80), brief: brief.slice(0, 1200) };
    });
}
const FAILED: ExperimentStatus[] = ['crashed', 'timeout', 'rejected', 'discarded'];
/** The plan tree: directions to explore, each worked on by one or more agents. */
export class Ideas {
  constructor(readonly db: DatabaseSync) {}
  list(task: string): IdeaView[] {
    return (
      this.db.prepare('SELECT * FROM nodes WHERE task = ? ORDER BY priority, id').all(task) as Row[]
    ).map(toIdea);
  }
  get(id: number): IdeaView | undefined {
    const row = this.db.prepare('SELECT * FROM nodes WHERE id = ?').get(id) as Row | undefined;
    return row ? toIdea(row) : undefined;
  }
  /** Add an idea unless a similar one exists; returns the new idea or null. */
  add(input: {
    task: string;
    title: string;
    brief?: string;
    parent?: number | null;
    priority?: number;
    maxAgents?: number;
    kind?: IdeaView['kind'];
    status?: IdeaStatus;
    createdBy: string;
  }): IdeaView | null {
    const title = input.title.trim().slice(0, 120);
    if (!title) return null;
    const text = `${title} ${input.brief ?? ''}`;
    if (this.list(input.task).some((i) => similarity(text, `${i.title} ${i.brief}`) >= 0.6))
      return null;
    const now = Date.now();
    const row = this.db
      .prepare(
        `INSERT INTO nodes(task, parent, kind, title, brief, status, priority, max_agents, created_by, created, updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        input.task,
        input.parent ?? null,
        input.kind ?? 'optimize',
        title,
        (input.brief ?? '').trim().slice(0, 1200),
        input.status ?? 'queued',
        Math.max(1, Math.min(3, input.priority ?? 2)),
        Math.max(1, Math.min(8, input.maxAgents ?? 1)),
        input.createdBy,
        now,
        now,
      ) as Row;
    return toIdea(row);
  }
  update(
    id: number,
    patch: Partial<
      Pick<IdeaView, 'status' | 'priority' | 'brief' | 'title' | 'maxAgents' | 'summary'>
    >,
  ) {
    const map: Record<string, string> = {
      status: 'status',
      priority: 'priority',
      brief: 'brief',
      title: 'title',
      maxAgents: 'max_agents',
      summary: 'summary',
    };
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    for (const [key, value] of Object.entries(patch)) {
      if (!map[key] || value === undefined) continue;
      sets.push(`${map[key]} = ?`);
      values.push(value as string | number | null);
    }
    if (!sets.length) return;
    this.db
      .prepare(`UPDATE nodes SET ${sets.join(', ')}, updated = ? WHERE id = ?`)
      .run(...values, Date.now(), id);
  }
  /**
   * Next idea for an idle agent: queued ideas by priority, fewest agents on them, oldest first.
   * Null means "free choice" (no queued idea has room).
   */
  /** The owner changed this idea (directly or by talking with the lead). */
  markOwner(id: number) {
    this.db.prepare('UPDATE nodes SET owner_at = ? WHERE id = ?').run(Date.now(), id);
  }
  /** True when the owner changed the idea in the last day (autonomous wakes leave it alone). */
  ownerRecent(id: number, now = Date.now()) {
    const row = this.db.prepare('SELECT owner_at FROM nodes WHERE id = ?').get(id) as
      | { owner_at?: number | null }
      | undefined;
    return Boolean(row?.owner_at && row.owner_at > now - 86_400_000);
  }
  pick(task: string, running: (number | null)[]): IdeaView | null {
    const count = (id: number) => running.filter((r) => r === id).length;
    const open = this.list(task)
      .filter((i) => (i.status === 'queued' || i.status === 'running') && count(i.id) < i.maxAgents)
      .sort((a, b) => a.priority - b.priority || count(a.id) - count(b.id) || a.id - b.id);
    // Diversity: with several agents busy, every third one goes to an idea nobody has tried yet.
    if (running.length >= 2 && (running.length + 1) % 3 === 0) {
      const untried = open.find((i) => i.experiments === 0 && count(i.id) === 0);
      if (untried) return untried;
    }
    return open[0] ?? null;
  }
  started(id: number) {
    this.db
      .prepare(
        `UPDATE nodes SET status = 'running', updated = ? WHERE id = ? AND status = 'queued'`,
      )
      .run(Date.now(), id);
  }
  /**
   * Record one experiment's result on its idea and settle the idea when it is clearly done.
   * `gain` is the improvement in the metric's good direction (positive is better).
   */
  record(
    id: number,
    status: ExperimentStatus,
    gain: number | null,
    options: {
      /** The change was measured and simply did not help (not a crash or a broken check). */
      measured?: boolean;
      /** Another agent is still working on this idea. */
      othersRunning?: boolean;
      attempts?: number;
    } = {},
  ): IdeaView | undefined {
    const before = this.get(id);
    if (status === 'cancelled' || status === 'running' || status === 'withdrawn') {
      this.db
        .prepare(
          `UPDATE nodes SET status = 'queued', updated = ? WHERE id = ? AND status = 'running'`,
        )
        .run(Date.now(), id);
      return this.get(id);
    }
    const kept = status === 'kept';
    this.db
      .prepare(
        `UPDATE nodes SET experiments = experiments + 1, kept = kept + ?, failures = CASE WHEN ? THEN 0 ELSE failures + 1 END,
           best_delta = CASE WHEN ? AND (best_delta IS NULL OR ? > best_delta) THEN ? ELSE best_delta END, updated = ?
         WHERE id = ?`,
      )
      .run(Number(kept), Number(kept), Number(kept), gain ?? 0, gain ?? 0, Date.now(), id);
    const idea = this.get(id)!;
    // A result that arrives after the idea was settled (or paused) never reopens it.
    const settled = ['positive', 'negative', 'abandoned', 'paused'].includes(before?.status ?? '');
    if (kept) this.update(id, { status: 'positive' });
    else if (settled) return idea;
    // A measured change that did not help covers the idea; the lead may reopen it with a variation.
    else if (status === 'discarded' && options.measured && !options.othersRunning)
      this.update(id, { status: 'negative' });
    else if (FAILED.includes(status) && idea.failures >= (options.attempts ?? 3))
      this.update(id, { status: 'negative' });
    else this.update(id, { status: 'queued' });
    return this.get(id);
  }
}
