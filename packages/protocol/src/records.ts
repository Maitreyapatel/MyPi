import { findSecret } from './secrets.js';

/** What syncs between a person's computers and between teammates. */
export type RecordKind = 'note' | 'vote' | 'run' | 'comment';
export const RECORD_KINDS: readonly RecordKind[] = ['note', 'vote', 'run', 'comment'];
export const ITEM_TYPES = [
  'preference',
  'convention',
  'decision',
  'lesson',
  'fact',
  'command',
] as const;
export const ITEM_STATUSES = ['active', 'pinned', 'retired', 'superseded'] as const;
/** Where a note came from, as others see it. Research and web notes wait for a teammate's OK. */
export const NOTE_SOURCES = ['session', 'manual', 'research', 'web', 'import'] as const;
export type NoteSource = (typeof NOTE_SOURCES)[number];
export const LIMITS = {
  pushOps: 200,
  noteText: 600,
  comment: 2000,
  /** A whole patch, in JSON characters. */
  patch: 8000,
  run: 64_000,
  report: 30_000,
  pullPage: 500,
  liveCard: 16_000,
};
/** A record as the server stores and returns it. */
export interface TeamRecord {
  kind: RecordKind;
  uid: string;
  project: string;
  author: string;
  updatedBy: string;
  version: number;
  deleted: boolean;
  data: Record<string, unknown>;
  seq: number;
  created: number;
  updated: number;
}
/** One change a client pushes: fields to set, and the values they had when the client last saw them. */
export interface PushOp {
  opId: string;
  kind: RecordKind;
  uid: string;
  project: string;
  patch?: Record<string, unknown>;
  before?: Record<string, unknown> | null;
  deleted?: boolean;
}
export interface PushResult {
  opId: string;
  ok: boolean;
  record?: TeamRecord;
  error?: string;
}

export const UID = /^[\w:.@-]{1,200}$/;
export const OP_ID = /^[\w-]{8,64}$/;
type Check = (value: unknown) => boolean;
const text =
  (max: number): Check =>
  (v) =>
    typeof v === 'string' && v.length <= max;
const oneOf =
  (...values: readonly unknown[]): Check =>
  (v) =>
    values.includes(v);
const flag = oneOf(true, false);
const textOrNull =
  (max: number): Check =>
  (v) =>
    v === null || text(max)(v);
const objectOrNull: Check = (v) => v === null || (typeof v === 'object' && !Array.isArray(v));
const numberOrNull: Check = (v) => v === null || (typeof v === 'number' && Number.isFinite(v));
const list =
  (max: number, item: Check): Check =>
  (v) =>
    Array.isArray(v) && v.length <= max && v.every(item);
const plain: Check = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
/** An object whose values are text, numbers or flags (one row of a table). */
const row: Check = (v) =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(plain);
/** The fields each kind may carry, and what each must look like. Anything else is refused. */
export const FIELDS: Record<RecordKind, Record<string, Check>> = {
  note: {
    text: text(LIMITS.noteText),
    type: oneOf(...ITEM_TYPES),
    status: oneOf(...ITEM_STATUSES),
    supersededBy: (v) => v === null || (typeof v === 'string' && UID.test(v)),
    held: flag,
    source: oneOf(...NOTE_SOURCES),
    conflict: objectOrNull,
    learned: (v) => typeof v === 'number',
  },
  vote: { note: (v) => typeof v === 'string' && UID.test(v), value: oneOf(-1, 0, 1) },
  // A finished research run, as its author's computer summarised it. Shapes only: text is shown as text.
  run: {
    name: textOrNull(600),
    goal: textOrNull(2000),
    metric: textOrNull(600),
    direction: textOrNull(40),
    baseline: numberOrNull,
    best: numberOrNull,
    verdict: textOrNull(2000),
    line: textOrNull(2000),
    state: textOrNull(40),
    kept: (v) => numberOrNull(v) || list(60, (item) => plain(item) || row(item))(v),
    branch: textOrNull(600),
    playbook: list(60, row),
    findings: list(60, (item) => plain(item) || row(item)),
    report: textOrNull(LIMITS.report),
    experiments: (v) => numberOrNull(v) || list(60, row)(v),
    finished: numberOrNull,
    project: textOrNull(600),
  },
  comment: {
    on: (v) => typeof v === 'string' && /^(note|run):[\w:.@-]{1,200}$/.test(v),
    text: text(LIMITS.comment),
    direction: flag,
    used: flag,
    suggestion: objectOrNull,
  },
};
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === 'object')
    for (const v of Object.values(value)) strings(v, out);
  return out;
}
/** Why a patch cannot be stored (an unknown field, a wrong value, a secret), or null. */
export function patchProblem(kind: RecordKind, patch: Record<string, unknown>): string | null {
  for (const [key, value] of Object.entries(patch)) {
    const check = FIELDS[kind][key];
    if (!check) return `A ${kind} has no field "${key}".`;
    if (!check(value)) return `The ${kind} field "${key}" is not valid.`;
  }
  const secret = strings(patch)
    .map(findSecret)
    .find((s) => s);
  return secret ? `Not shared: it seems to contain ${secret}.` : null;
}
