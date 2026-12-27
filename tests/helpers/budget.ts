import { today, type Db } from '@mypi/memory';

/**
 * Model calls that were made today, as the budget counts them: `usedUp(db, { draft: 30 })`. Tomorrow has them too,
 * so a test may run over midnight UTC, where the budget's day ends.
 */
export function usedUp(db: Db, calls: Record<string, number>) {
  const add = db.prepare('INSERT OR REPLACE INTO budget(day, purpose, calls) VALUES (?, ?, ?)');
  for (const [purpose, count] of Object.entries(calls))
    for (const later of [0, 86_400_000]) add.run(today(Date.now() + later), purpose, count);
}
