import { expect, test } from 'vitest';
import { runCoordinator } from '@mypi/research';
import { fakeAgent, seen, setup } from '../helpers/research.js';

test('agents can list finished experiments and read a discarded one with its diff', async () => {
  const { dir, db, store, task, deps } = await setup('experiments: 2   agents: 1');
  try {
    const agent = fakeAgent(
      {
        1: { files: { 'a.json': '{"x": 300}\n' }, submit: 'raise x (worse)' },
        2: {
          calls: [
            { tool: 'past_experiments', args: {} },
            { tool: 'past_experiments', args: { n: 1 } },
            { tool: 'past_experiments', args: { n: 9 } },
          ],
          files: { 'a.json': '{"x": 50}\n' },
          submit: 'halve x',
        },
      },
      new Map(),
    );
    await runCoordinator(task.id, { ...deps, agent });
    const [list, detail, missing] = seen.get(2)!;
    expect(list).toContain('#1 discarded 400: raise x (worse)');
    expect(detail).toContain('Hypothesis: raise x (worse)');
    expect(detail).toContain('"x": 300');
    expect(missing).toContain('No finished experiment #9');
    expect(store.experiments(task.id)[1]).toMatchObject({ status: 'kept' });
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);
