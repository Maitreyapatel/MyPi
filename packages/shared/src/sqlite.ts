import { chmod, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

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
/** A consistent daily copy with VACUUM INTO; keeps the newest `keep` copies named PREFIX-DATE.sqlite. */
export async function snapshot(
  db: DatabaseSync,
  directory: string,
  keep = 7,
  prefix = 'mypi',
): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, `${prefix}-${new Date().toISOString().slice(0, 10)}.sqlite`);
  await rm(path, { force: true });
  db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
  await chmod(path, 0o600);
  const pattern = new RegExp(`^${prefix}-\\d{4}-\\d{2}-\\d{2}\\.sqlite$`);
  const old = (await readdir(directory)).filter((name) => pattern.test(name)).sort();
  for (const name of old.slice(0, Math.max(0, old.length - keep)))
    await rm(join(directory, name), { force: true });
  return path;
}
