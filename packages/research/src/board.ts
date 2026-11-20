import type { DatabaseSync } from 'node:sqlite';
import type { AgentRole, AgentView, NoteView } from '@mypi/shared';

type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
export interface StoredEvent {
  seq: number;
  task: string | null;
  type: string;
  at: number;
  data: Record<string, unknown>;
}
export function toAgent(row: Row): AgentView {
  return {
    id: String(row.id),
    task: String(row.task),
    role: row.role as AgentRole,
    lane: num(row.lane),
    idea: num(row.node),
    experiment: num(row.experiment),
    host: String(row.host),
    state: String(row.state),
    activity: (row.activity as string | null) ?? null,
    tokensIn: Number(row.tokens_in),
    tokensOut: Number(row.tokens_out),
    started: Number(row.started),
    updated: Number(row.updated),
    ended: num(row.ended),
    model: (row.model as string | null) ?? null,
  };
}
export function toNote(row: Row): NoteView {
  return {
    id: Number(row.id),
    task: String(row.task),
    target: String(row.target),
    text: String(row.text),
    author: row.author as 'owner' | 'lead',
    sticky: Boolean(row.sticky),
    delivered: num(row.delivered),
    retired: num(row.retired),
    created: Number(row.created),
  };
}
/** Run fn inside BEGIN IMMEDIATE (the daemon and every coordinator share one SQLite file). */
export function immediate<T>(db: DatabaseSync, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
/**
 * The shared research board in mypi.sqlite. Coordinators write events, agent activity and
 * deliveries here; the daemon writes owner actions. Nobody needs a live connection to anybody.
 */
export class Board {
  constructor(readonly db: DatabaseSync) {}
  event(task: string | null, type: string, data: Record<string, unknown> = {}): number {
    const row = this.db
      .prepare('INSERT INTO events(task, type, at, data) VALUES (?, ?, ?, ?) RETURNING seq')
      .get(task, type, Date.now(), JSON.stringify(data)) as Row;
    return Number(row.seq);
  }
  since(seq: number, limit = 500, task?: string): StoredEvent[] {
    const rows = (
      task
        ? this.db
            .prepare('SELECT * FROM events WHERE seq > ? AND task = ? ORDER BY seq LIMIT ?')
            .all(seq, task, limit)
        : this.db.prepare('SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?').all(seq, limit)
    ) as Row[];
    return rows.map((r) => ({
      seq: Number(r.seq),
      task: (r.task as string | null) ?? null,
      type: String(r.type),
      at: Number(r.at),
      data: JSON.parse(String(r.data)) as Record<string, unknown>,
    }));
  }
  /** The last `limit` events of one task, oldest first. */
  recent(task: string, limit = 200): StoredEvent[] {
    const rows = this.db
      .prepare('SELECT seq FROM events WHERE task = ? ORDER BY seq DESC LIMIT 1 OFFSET ?')
      .get(task, Math.max(0, limit - 1)) as Row | undefined;
    return this.since(rows ? Number(rows.seq) - 1 : 0, limit, task);
  }
  latestSeq(): number {
    return Number((this.db.prepare('SELECT max(seq) AS s FROM events').get() as Row).s ?? 0);
  }
  /** Drop events of finished tasks older than `days`. */
  prune(days = 30) {
    this.db
      .prepare(
        `DELETE FROM events WHERE at < ? AND task IN (SELECT id FROM tasks WHERE state IN ('done','failed','stopped'))`,
      )
      .run(Date.now() - days * 86_400_000);
  }

  startAgent(agent: {
    id: string;
    task: string;
    role: AgentRole;
    lane?: number | null;
    idea?: number | null;
    experiment?: number | null;
    host?: string;
    sessionPath?: string | null;
    /** Its model (`claude-code/opus`): which agent does the work. */
    model?: string | null;
  }) {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO agents(id, task, role, lane, node, experiment, host, state, activity, session_path, started, updated, model)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'starting', 'starting', ?, ?, ?, ?)`,
      )
      .run(
        agent.id,
        agent.task,
        agent.role,
        agent.lane ?? null,
        agent.idea ?? null,
        agent.experiment ?? null,
        agent.host ?? 'local',
        agent.sessionPath ?? null,
        now,
        now,
        agent.model ?? null,
      );
  }
  activity(id: string, activity: string, state = 'working') {
    this.db
      .prepare('UPDATE agents SET activity = ?, state = ?, updated = ? WHERE id = ?')
      .run(activity.slice(0, 300), state, Date.now(), id);
  }
  setSession(id: string, path: string | null) {
    this.db.prepare('UPDATE agents SET session_path = ? WHERE id = ?').run(path, id);
  }
  finishAgent(id: string, state: string, usage?: { input: number; output: number; cost: number }) {
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE agents SET state = ?, activity = NULL, ended = ?, updated = ?,
           tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, cost = cost + ? WHERE id = ?`,
      )
      .run(state, now, now, usage?.input ?? 0, usage?.output ?? 0, usage?.cost ?? 0, id);
  }
  agents(task: string, limit = 40): AgentView[] {
    return (
      this.db
        .prepare(
          'SELECT * FROM agents WHERE task = ? ORDER BY ended IS NOT NULL, coalesce(ended, started) DESC LIMIT ?',
        )
        .all(task, limit) as Row[]
    ).map(toAgent);
  }
  agent(id: string): (AgentView & { sessionPath: string | null }) | undefined {
    const row = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Row | undefined;
    return row ? { ...toAgent(row), sessionPath: (row.session_path as string) ?? null } : undefined;
  }
  updatedSince(at: number): AgentView[] {
    return (
      this.db.prepare('SELECT * FROM agents WHERE updated > ? ORDER BY updated').all(at) as Row[]
    ).map(toAgent);
  }
  /** Agents left open by a crashed coordinator. */
  closeOrphans(task: string) {
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE agents SET state = 'interrupted', activity = NULL, ended = ?, updated = ? WHERE task = ? AND ended IS NULL`,
      )
      .run(now, now, task);
  }
  requestAgentStop(id: string) {
    this.db.prepare('UPDATE agents SET stop_requested = 1 WHERE id = ?').run(id);
  }
  stopRequests(task: string): string[] {
    return (
      this.db
        .prepare('SELECT id FROM agents WHERE task = ? AND ended IS NULL AND stop_requested = 1')
        .all(task) as Row[]
    ).map((r) => String(r.id));
  }

  addNote(note: {
    task: string;
    target: string;
    text: string;
    author: 'owner' | 'lead';
    sticky?: boolean;
  }): NoteView {
    const row = this.db
      .prepare(
        `INSERT INTO notes(task, target, text, author, sticky, created) VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        note.task,
        note.target,
        note.text.trim().slice(0, 2000),
        note.author,
        Number(note.sticky ?? note.target === 'task'),
        Date.now(),
      ) as Row;
    return toNote(row);
  }
  undelivered(task: string): NoteView[] {
    return (
      this.db
        .prepare(
          'SELECT * FROM notes WHERE task = ? AND delivered IS NULL AND retired IS NULL ORDER BY id',
        )
        .all(task) as Row[]
    ).map(toNote);
  }
  delivered(id: number) {
    this.db.prepare('UPDATE notes SET delivered = ? WHERE id = ?').run(Date.now(), id);
  }
  retireNote(id: number) {
    this.db.prepare('UPDATE notes SET retired = ? WHERE id = ?').run(Date.now(), id);
  }
  /** Standing owner directions: sticky task-wide notes, newest first. */
  directions(task: string, limit = 10): string[] {
    return (
      this.db
        .prepare(
          `SELECT text FROM notes WHERE task = ? AND target = 'task' AND sticky = 1 AND retired IS NULL
           ORDER BY id DESC LIMIT ?`,
        )
        .all(task, limit) as Row[]
    ).map((r) => String(r.text));
  }
  notes(task: string, limit = 100): NoteView[] {
    return (
      this.db
        .prepare('SELECT * FROM notes WHERE task = ? ORDER BY id DESC LIMIT ?')
        .all(task, limit) as Row[]
    ).map(toNote);
  }
}
