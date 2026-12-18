import type { DatabaseSync } from 'node:sqlite';
import { UserError, type Autonomy, type QuestionView } from '@mypi/shared';
import { globMatcher } from './spec.js';

type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
export function toQuestion(row: Row): QuestionView {
  return {
    id: Number(row.id),
    task: String(row.task),
    ...(row.task_name ? { taskName: String(row.task_name) } : {}),
    agent: (row.agent as string | null) ?? null,
    idea: num(row.node),
    askedBy: row.asked_by as QuestionView['askedBy'],
    kind: String(row.kind ?? 'question'),
    text: String(row.text),
    options: JSON.parse(String(row.options ?? '[]')) as string[],
    defaultAnswer: (row.default_answer as string | null) ?? null,
    blocking: Boolean(row.blocking),
    deadline: num(row.deadline),
    status: row.status as QuestionView['status'],
    answer: (row.answer as string | null) ?? null,
    answeredBy: (row.answered_by as QuestionView['answeredBy']) ?? null,
    answeredVia: (row.answered_via as string | null) ?? null,
    created: Number(row.created),
    answeredAt: num(row.answered_at),
  };
}

/** How a question behaves in each autonomy mode. Hard limits never depend on this. */
export interface QuestionPolicy {
  /** Tell the owner (TUI, desktop, phone). */
  notify: boolean;
  /** Hold new work until it is answered (blocking questions in Ask mode). */
  hold: boolean;
  /** Decide without the owner after this long (null: wait for the owner). */
  deadlineMs: number | null;
  /** Decide immediately (full auto). */
  immediate: boolean;
}
export function questionPolicy(
  mode: Autonomy,
  asker: QuestionView['askedBy'],
  blocking: boolean,
  minutes = 30,
): QuestionPolicy {
  const deadline = minutes * 60_000;
  if (mode === 'ask')
    return {
      notify: true,
      hold: blocking,
      deadlineMs: blocking || asker !== 'worker' ? null : deadline,
      immediate: false,
    };
  if (mode === 'auto') return { notify: true, hold: false, deadlineMs: deadline, immediate: false };
  return { notify: false, hold: false, deadlineMs: null, immediate: true };
}

/**
 * The first option of a question that names a file the spec keeps read-only (0.32), with that
 * file. An answer cannot open such a file: the tools refuse the edit, whatever the owner chose.
 * Words that look like paths (`src/a.spec.ts`, `package.json`) are matched against the read-only
 * globs; null when no option names one.
 */
export function readOnlyOption(
  options: readonly string[],
  readOnly: readonly string[],
): { option: string; path: string } | null {
  if (!readOnly.length) return null;
  let matches: (path: string) => boolean;
  try {
    matches = globMatcher([...readOnly]);
  } catch {
    return null;
  }
  for (const option of options)
    for (const word of option.split(/\s+/)) {
      const path = word.replace(/^[`'"(“‘\[]+|[`'")”’\],;:!?.]+$/g, '').replace(/^\.\//, '');
      if ((path.includes('/') || /\.\w+$/.test(path)) && matches(path)) return { option, path };
    }
  return null;
}
/** What an agent is told when its question offers to open a read-only file (0.32). */
export const readOnlyRefusal = (found: { option: string; path: string }) =>
  `Not asked: the option "${found.option}" opens ${found.path}, which the spec keeps read-only. An answer cannot change the spec's scope or its read-only files; only the owner can, by editing the spec. Ask again without that option, or go on within the scope.`;
/** Questions agents (and MyPi itself) ask the owner. First answer wins, from any surface. */
export class Inbox {
  constructor(readonly db: DatabaseSync) {}
  ask(q: {
    task: string;
    agent?: string | null;
    idea?: number | null;
    askedBy: QuestionView['askedBy'];
    kind?: string;
    text: string;
    options?: string[];
    defaultAnswer?: string | null;
    blocking?: boolean;
    deadline?: number | null;
  }): QuestionView {
    const row = this.db
      .prepare(
        `INSERT INTO questions(task, agent, node, asked_by, kind, text, options, default_answer, blocking, deadline, created)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        q.task,
        q.agent ?? null,
        q.idea ?? null,
        q.askedBy,
        q.kind ?? 'question',
        q.text.trim().slice(0, 2000),
        JSON.stringify((q.options ?? []).slice(0, 6).map((o) => o.slice(0, 200))),
        q.defaultAnswer?.slice(0, 500) ?? null,
        Number(q.blocking ?? false),
        q.deadline ?? null,
        Date.now(),
      ) as Row;
    return toQuestion(row);
  }
  get(id: number): QuestionView | undefined {
    const row = this.db.prepare('SELECT * FROM questions WHERE id = ?').get(id) as Row | undefined;
    return row ? toQuestion(row) : undefined;
  }
  list(filter: { task?: string; status?: string; limit?: number } = {}): QuestionView[] {
    const where: string[] = [];
    const values: (string | number)[] = [];
    if (filter.task) {
      where.push('q.task = ?');
      values.push(filter.task);
    }
    if (filter.status) {
      where.push('q.status = ?');
      values.push(filter.status);
    }
    return (
      this.db
        .prepare(
          `SELECT q.*, t.name AS task_name FROM questions q LEFT JOIN tasks t ON t.id = q.task
           ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY q.id DESC LIMIT ?`,
        )
        .all(...values, filter.limit ?? 100) as Row[]
    ).map(toQuestion);
  }
  /** Record an answer if the question is still open; otherwise say who already answered. */
  answer(id: number, answer: string, by: 'owner' | 'lead' | 'default', via: string): QuestionView {
    const result = this.db
      .prepare(
        `UPDATE questions SET status = 'answered', answer = ?, answered_by = ?, answered_via = ?, answered_at = ?
         WHERE id = ? AND status = 'open'`,
      )
      .run(answer.trim().slice(0, 2000), by, via, Date.now(), id);
    const question = this.get(id);
    if (!question) throw new UserError(`No question #${id}.`, undefined, 'NOT_FOUND');
    if (Number(result.changes) === 0)
      throw new UserError(
        `Question #${id} was already ${question.status === 'answered' ? `answered by ${question.answeredBy}: “${question.answer}”` : question.status}.`,
        undefined,
        'CONFLICT',
      );
    return question;
  }
  /** Open questions past their deadline get their default (or expire when there is none). */
  expireDue(task: string, now = Date.now()): QuestionView[] {
    const due = (
      this.db
        .prepare(
          `SELECT * FROM questions WHERE task = ? AND status = 'open' AND deadline IS NOT NULL AND deadline <= ?`,
        )
        .all(task, now) as Row[]
    ).map(toQuestion);
    const closed: QuestionView[] = [];
    for (const q of due) {
      if (q.defaultAnswer) {
        try {
          closed.push(this.answer(q.id, q.defaultAnswer, 'default', 'deadline'));
        } catch {
          /* answered meanwhile */
        }
      } else {
        this.db
          .prepare(`UPDATE questions SET status = 'expired' WHERE id = ? AND status = 'open'`)
          .run(q.id);
        closed.push(this.get(q.id)!);
      }
    }
    return closed;
  }
  /** Answers not yet passed back to the agents. */
  undelivered(task: string): QuestionView[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM questions WHERE task = ? AND status = 'answered' AND delivered IS NULL ORDER BY id`,
        )
        .all(task) as Row[]
    ).map(toQuestion);
  }
  delivered(id: number) {
    this.db.prepare('UPDATE questions SET delivered = ? WHERE id = ?').run(Date.now(), id);
  }
  /** Recent answered questions of a run, newest last (for prompts). */
  answered(task: string, limit = 10): QuestionView[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM questions WHERE task = ? AND status = 'answered' ORDER BY id DESC LIMIT ?`,
        )
        .all(task, limit) as Row[]
    )
      .map(toQuestion)
      .reverse();
  }
  holding(task: string): QuestionView[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM questions WHERE task = ? AND status = 'open' AND blocking = 1 ORDER BY id`,
        )
        .all(task) as Row[]
    ).map(toQuestion);
  }
  cancelOpen(task: string) {
    this.db
      .prepare(`UPDATE questions SET status = 'cancelled' WHERE task = ? AND status = 'open'`)
      .run(task);
  }
}
