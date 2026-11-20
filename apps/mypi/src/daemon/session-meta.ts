// What this memory keeps about its Pi sessions besides their files (0.18), in `v5/sessions.json`:
// alerts asked for, approvals, who started one from a browser, and which messages came from a
// browser (as hashes, to label them in the history). Never the text of a session.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from '@mypi/shared';

export interface SessionMeta {
  notify?: boolean;
  approvals?: boolean;
  /** The browser that started it (dashboard sessions). */
  startedBy?: string;
  cwd?: string;
  model?: string;
  /** The session host running it, and when it started. */
  host?: { pid: number; started: number };
  created?: number;
  ended?: number;
  reason?: string;
  /** The Pi process of a terminal session when its channel closed (0.18.1). */
  pid?: number;
  /** Messages typed from a browser: a hash of each text, who sent it, when. */
  inputs?: { hash: string; from: string; at: number }[];
  /** When it last alerted (done, failed, waiting), to space alerts out. */
  alerted?: number;
  /** Claude Code or Codex (0.23); Pi when absent. */
  agent?: 'claude-code' | 'codex';
  /** The agent's own id when it differs from MyPi's (a Codex thread): `codex:<thread>`. */
  agentSession?: string;
  /** Its transcript, once the agent said where (sessions MyPi's index does not know yet). */
  file?: string;
  updated: number;
}
const KEEP = 200;
const DAYS = 30;
const INPUTS = 100;
export const textHash = (text: string) =>
  createHash('sha256').update(text.trim()).digest('base64url').slice(0, 22);
export class SessionMetaStore {
  private records: Record<string, SessionMeta> = {};
  private saving: Promise<void> = Promise.resolve();
  private file: string;
  constructor(state: string) {
    this.file = join(state, 'sessions.json');
    try {
      const value = JSON.parse(readFileSync(this.file, 'utf8')) as {
        sessions?: Record<string, SessionMeta>;
      };
      this.records = value.sessions ?? {};
    } catch {
      this.records = {};
    }
  }
  get(id: string): SessionMeta | undefined {
    return this.records[id];
  }
  /** Every session's record, by id. */
  all(): Readonly<Record<string, SessionMeta>> {
    return this.records;
  }
  /** Change one session's record (and keep the file small: 200 sessions, 30 days). */
  update(id: string, change: (meta: SessionMeta) => void) {
    const meta = this.records[id] ?? { updated: Date.now() };
    change(meta);
    meta.updated = Date.now();
    if (meta.inputs && meta.inputs.length > INPUTS) meta.inputs = meta.inputs.slice(-INPUTS);
    this.records[id] = meta;
    const old = Date.now() - DAYS * 86_400_000;
    const ids = Object.keys(this.records).sort(
      (a, b) => this.records[b]!.updated - this.records[a]!.updated,
    );
    for (const [i, key] of ids.entries())
      if (i >= KEEP || this.records[key]!.updated < old) delete this.records[key];
    const snapshot = { v: 1, sessions: this.records };
    this.saving = this.saving.then(() => writeJsonAtomic(this.file, snapshot)).catch(() => {});
    return meta;
  }
  /** Who sent this text from a browser, if anyone did. */
  from(id: string, text: string): string | undefined {
    const hash = textHash(text);
    return this.records[id]?.inputs?.findLast((input) => input.hash === hash)?.from;
  }
  flush() {
    return this.saving;
  }
}
