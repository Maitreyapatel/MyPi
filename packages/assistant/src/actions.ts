import type { DatabaseSync } from 'node:sqlite';
import type { ActionStatus, ActionView } from '@mypi/shared';

type Row = Record<string, unknown>;
/** How to reverse an action: a memory journal batch, or a call to a daemon route. */
export type Undo = { batch: string } | { route: string; body: Record<string, unknown> } | null;
export interface ActionRecord extends ActionView {
  payload: Record<string, unknown>;
  undo: Undo;
}
const toRecord = (r: Row): ActionRecord => {
  const undo = r.undo ? (JSON.parse(String(r.undo)) as Undo) : null;
  const payload = JSON.parse(String(r.payload ?? '{}')) as Record<string, unknown>;
  return {
    id: Number(r.id),
    chat: r.chat == null ? null : String(r.chat),
    turn: Number(r.turn ?? 0),
    at: Number(r.at),
    kind: String(r.kind),
    summary: String(r.summary),
    status: r.status as ActionStatus,
    undoable: Boolean(undo) && r.status === 'done',
    detail: typeof payload.detail === 'string' ? payload.detail : null,
    payload,
    undo,
  };
};
export const actionView = ({ payload: _p, undo: _u, ...view }: ActionRecord): ActionView => view;
/** Everything a chat did or proposed, so each change can be shown, undone, applied or dismissed. */
export class Actions {
  constructor(readonly db: DatabaseSync) {}
  record(a: {
    chat: string;
    turn: number;
    kind: string;
    summary: string;
    status: ActionStatus;
    payload?: Record<string, unknown>;
    undo?: Undo;
  }): ActionRecord {
    const row = this.db
      .prepare(
        `INSERT INTO actions(chat, turn, at, kind, summary, payload, undo, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        a.chat,
        a.turn,
        Date.now(),
        a.kind,
        a.summary.slice(0, 300),
        JSON.stringify(a.payload ?? {}),
        a.undo ? JSON.stringify(a.undo) : null,
        a.status,
      ) as Row;
    return toRecord(row);
  }
  get(id: number): ActionRecord | undefined {
    const row = this.db.prepare('SELECT * FROM actions WHERE id = ?').get(id) as Row | undefined;
    return row ? toRecord(row) : undefined;
  }
  list(chat: string): ActionRecord[] {
    return (
      this.db.prepare('SELECT * FROM actions WHERE chat = ? ORDER BY id').all(chat) as Row[]
    ).map(toRecord);
  }
  turn(chat: string, turn: number): ActionRecord[] {
    return this.list(chat).filter((a) => a.turn === turn);
  }
  /** A proposal was applied: it is now done, with its own undo. */
  applied(id: number, summary: string, undo: Undo) {
    this.db
      .prepare('UPDATE actions SET status = ?, summary = ?, undo = ?, decided = ? WHERE id = ?')
      .run('done', summary.slice(0, 300), undo ? JSON.stringify(undo) : null, Date.now(), id);
  }
  /** Proposals the owner decided since a time (told to the chat on its next turn). */
  decidedSince(chat: string, since: number): ActionRecord[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM actions WHERE chat = ? AND decided > ? AND payload != '{}' ORDER BY id`,
        )
        .all(chat, since) as Row[]
    ).map(toRecord);
  }
  set(id: number, status: ActionStatus) {
    this.db
      .prepare('UPDATE actions SET status = ?, decided = ? WHERE id = ?')
      .run(status, Date.now(), id);
  }
}
