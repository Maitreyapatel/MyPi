import type { TeamSync } from '@mypi/team';

/**
 * Send all that is due now. One `push()` may not: while another runs it returns that one, which has nothing
 * of what became due since it began. On a busy computer that is not rare.
 */
export async function pushAll(sync: TeamSync) {
  const due = sync.options.memory.db.prepare('SELECT 1 FROM team_outbox WHERE due <= ? LIMIT 1');
  for (let i = 0; i < 100; i++) {
    await sync.push();
    if (!due.get(Date.now())) return;
  }
  throw new Error('The outbox does not get empty.');
}
