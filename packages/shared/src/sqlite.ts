import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { UserError } from './errors.js';

type Row = Record<string, unknown>;
/** Run fn in a transaction (nested calls use savepoints). */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  const nested = db.isTransaction;
  const name = `sp${Math.random().toString(36).slice(2)}`;
  db.exec(nested ? `SAVEPOINT ${name}` : 'BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec(nested ? `RELEASE ${name}` : 'COMMIT');
    return result;
  } catch (error) {
    db.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : 'ROLLBACK');
    throw error;
  }
}
export function getMeta<T>(db: DatabaseSync, key: string): T | undefined {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as Row | undefined;
  return row ? (JSON.parse(String(row.value)) as T) : undefined;
}
export function setMeta(db: DatabaseSync, key: string, value: unknown): void {
  db.prepare(
    'INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, JSON.stringify(value));
}
/** Bytes this user may still write on the disk that holds `dir`. */
export function freeBytes(dir: string): number {
  const stats = statfsSync(dir);
  return Number(stats.bavail) * Number(stats.bsize);
}
/** The size of a database file with its write-ahead log. */
const onDisk = (path: string) =>
  [path, `${path}-wal`].reduce(
    (sum, file) => sum + (existsSync(file) ? statSync(file).size : 0),
    0,
  );
/** Refuse a copy the disk has no room for (twice the database, plus a little). */
function roomFor(db: DatabaseSync, directory: string) {
  const source = db.location();
  const need = (source ? onDisk(source) : 0) * 2 + 1_000_000;
  if (freeBytes(directory) < need)
    throw new UserError(
      `Not enough free disk space in ${directory} to copy ${source ? basename(source) : 'the database'}.`,
      'Free some space, then try again. Nothing was changed.',
    );
}
/**
 * A consistent copy of an open database (VACUUM INTO), written under a temporary name and then
 * renamed, so a copy that fails half way never replaces a good one. Not inside a transaction.
 */
export function copyDatabase(db: DatabaseSync, target: string): string {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  roomFor(db, dirname(target));
  // A name no other process uses: two processes may copy the same database at the same moment.
  const tmp = `${target}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    chmodSync(tmp, 0o600);
    renameSync(tmp, target);
  } finally {
    rmSync(tmp, { force: true });
  }
  return target;
}
/** A consistent daily copy with VACUUM INTO; keeps the newest `keep` copies named PREFIX-DATE.sqlite. */
export async function snapshot(
  db: DatabaseSync,
  directory: string,
  keep = 7,
  prefix = 'mypi',
): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  roomFor(db, directory);
  const path = join(directory, `${prefix}-${new Date().toISOString().slice(0, 10)}.sqlite`);
  // Written under another name first: today's earlier copy stays until the new one is complete.
  const tmp = `${path}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    await chmod(tmp, 0o600);
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
  const pattern = new RegExp(`^${prefix}-\\d{4}-\\d{2}-\\d{2}\\.sqlite$`);
  const old = (await readdir(directory)).filter((name) => pattern.test(name)).sort();
  for (const name of old.slice(0, Math.max(0, old.length - keep)))
    await rm(join(directory, name), { force: true });
  return path;
}

/** What a database's migrations need to know. Used by MyPi's memory; the cloud keeps its own copy. */
export interface Migrations {
  /** The statements that take the database from schema v to v+1, at index v. */
  steps: readonly (readonly string[])[];
  /**
   * The oldest schema whose code may use data this code writes. An additive change (new tables,
   * nullable columns, indexes) leaves it alone, so the previous release still runs and a rollback
   * needs no restore. A change older code cannot live with raises it.
   */
  compat: number;
  /** This release, named in messages ("MyPi 0.16.0"). */
  release: string;
  /** Where the copy from before a migration goes, and its file name prefix. */
  backups: string;
  prefix: string;
  /** What the data is called in messages ("memory"). */
  what: string;
}
interface SchemaBy {
  release: string;
  schema: number;
}
const userVersion = (db: DatabaseSync) =>
  Number((db.prepare('PRAGMA user_version').get() as Row).user_version);
const hasMeta = (db: DatabaseSync) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get();
/** Why this code must not use the data, or null. A database without `compat` counts as 0. */
export function schemaProblem(
  db: DatabaseSync,
  plan: Pick<Migrations, 'steps' | 'release' | 'what'>,
): string | null {
  if (userVersion(db) === 0 || !hasMeta(db)) return null;
  const compat = getMeta<number>(db, 'compat') ?? 0;
  if (compat <= plan.steps.length) return null;
  const by = getMeta<SchemaBy>(db, 'schema_by');
  return `This ${plan.what} was upgraded by ${by?.release ?? 'a newer MyPi'}. This MyPi (${plan.release}) cannot use it.`;
}
/** The copies taken before migrations, oldest first. */
function copiesBefore(plan: Pick<Migrations, 'backups' | 'prefix'>) {
  if (!existsSync(plan.backups)) return [];
  return readdirSync(plan.backups)
    .filter((n) => n.startsWith(`${plan.prefix}-before-v`) && n.endsWith('.sqlite'))
    .sort();
}
/**
 * Bring a database up to this code's schema, safely:
 * - refuse data written by a newer release this code cannot use (`compat`), with words;
 * - copy the database before the first step (a failed copy means no migration);
 * - run each step in its own write transaction, re-reading the version inside it, so two
 *   processes opening at once never both run a step;
 * - record `compat` and the release that wrote the schema in the same transaction.
 * A table rebuild needs `PRAGMA foreign_keys=OFF` before the step and a `foreign_key_check` inside;
 * no step does that today.
 */
export function migrate(db: DatabaseSync, plan: Migrations): void {
  const problem = schemaProblem(db, plan);
  if (problem) {
    const last = copiesBefore(plan).at(-1);
    throw new UserError(
      problem,
      `Install that MyPi or a newer one${last ? `, or restore the copy from before the upgrade: ${join(plan.backups, last)}` : ''}.`,
    );
  }
  const target = plan.steps.length;
  const start = userVersion(db);
  if (start > 0 && start < target) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    copyDatabase(
      db,
      join(plan.backups, `${plan.prefix}-before-v${start}-${stamp}-${process.pid}.sqlite`),
    );
    const copies = copiesBefore(plan);
    for (const name of copies.slice(0, Math.max(0, copies.length - 5)))
      rmSync(join(plan.backups, name), { force: true });
  }
  const record = () => {
    setMeta(db, 'compat', Math.max(getMeta<number>(db, 'compat') ?? 0, plan.compat));
    setMeta(db, 'schema_by', { release: plan.release, schema: target } satisfies SchemaBy);
  };
  // Another process may be migrating right now: wait for it rather than fail.
  db.exec('PRAGMA busy_timeout=60000');
  try {
    for (let v = start; v < target; v++)
      transaction(db, () => {
        if (userVersion(db) > v) return; // done by another process meanwhile
        for (const statement of plan.steps[v]!) db.exec(statement);
        db.exec(`PRAGMA user_version=${v + 1}`);
        if (v + 1 === target) record();
      });
    // A database already at this schema, from before `compat` existed.
    if (hasMeta(db) && getMeta<number>(db, 'compat') === undefined)
      transaction(db, () => {
        if (getMeta<number>(db, 'compat') === undefined && userVersion(db) >= target) record();
      });
  } finally {
    db.exec('PRAGMA busy_timeout=5000');
  }
}
