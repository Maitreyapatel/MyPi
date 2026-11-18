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
  /** Messages typed from a browser: a hash of each text, who sent it, when. */
  inputs?: { hash: string; from: string; at: number }[];
  /** When it last alerted (done, failed, waiting), to space alerts out. */
  alerted?: number;
  updated: number;
}
const KEEP = 200;
const DAYS = 30;
const INPUTS = 100;
export const textHash = (text: string) =>
  createHash('sha256').update(text.trim()).digest('base64url').slice(0, 22);
export class SessionMetaStore {
  private all: Record<string, SessionMeta> = {};
  private saving: Promise<void> = Promise.resolve();
  private file: string;
  constructor(state: string) {
    this.file = join(state, 'sessions.json');
    try {
      const value = JSON.parse(readFileSync(this.file, 'utf8')) as {
        sessions?: Record<string, SessionMeta>;
      };
      this.all = value.sessions ?? {};
    } catch {
      this.all = {};
    }
  }
  get(id: string): SessionMeta | undefined {
    return this.all[id];
  }
  /** Change one session's record (and keep the file small: 200 sessions, 30 days). */
  update(id: string, change: (meta: SessionMeta) => void) {
    const meta = this.all[id] ?? { updated: Date.now() };
    change(meta);
    meta.updated = Date.now();
    if (meta.inputs && meta.inputs.length > INPUTS) meta.inputs = meta.inputs.slice(-INPUTS);
    this.all[id] = meta;
    const old = Date.now() - DAYS * 86_400_000;
    const ids = Object.keys(this.all).sort((a, b) => this.all[b]!.updated - this.all[a]!.updated);
    for (const [i, key] of ids.entries())
      if (i >= KEEP || this.all[key]!.updated < old) delete this.all[key];
    const snapshot = { v: 1, sessions: this.all };
    this.saving = this.saving.then(() => writeJsonAtomic(this.file, snapshot)).catch(() => {});
    return meta;
  }
  /** Who sent this text from a browser, if anyone did. */
  from(id: string, text: string): string | undefined {
    const hash = textHash(text);
    return this.all[id]?.inputs?.findLast((input) => input.hash === hash)?.from;
  }
  flush() {
    return this.saving;
  }
}
