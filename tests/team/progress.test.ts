import { describe, expect, it } from 'vitest';
import { TeamError } from '@mypi/team';
import { progressRoute } from '../../packages/team/src/progress.js';

// A computer tells the server which Get started steps it saw, and reads the person's progress.
// It says something only when that changes, and leaves a server without the route alone.
function fakeSync(answer: () => unknown) {
  const calls: { method: string; body?: unknown }[] = [];
  const api = {
    server: 'https://cloud.example.com',
    get: async () => {
      calls.push({ method: 'GET' });
      return answer();
    },
    post: async (_path: string, body: unknown) => {
      calls.push({ method: 'POST', body });
      return answer();
    },
  };
  return { sync: { api } as never, calls };
}

describe('Get started progress across computers', () => {
  it('reports what changed, reuses a fresh answer, and drops what is not a step', async () => {
    const { sync, calls } = fakeSync(() => ({ done: ['install', 'cloud'], hidden: false }));
    const route = progressRoute(sync);
    expect(await route({ done: ['learn', 'nonsense'] })).toEqual({
      done: ['install', 'cloud'],
      hidden: false,
    });
    expect(calls).toEqual([{ method: 'POST', body: { done: ['learn'] } }]);
    await route({ done: ['learn'] });
    expect(calls).toHaveLength(1);
    await route({ done: ['learn', 'research'], hidden: true });
    expect(calls.at(-1)).toEqual({
      method: 'POST',
      body: { done: ['learn', 'research'], hidden: true },
    });
  });

  it('answers null when signed out, and when the server is older than 0.17.4', async () => {
    expect(await progressRoute({ api: null } as never)({ done: [] })).toBeNull();
    const { sync, calls } = fakeSync(() => {
      throw new TeamError(404, 'Not found.');
    });
    const route = progressRoute(sync);
    expect(await route({ done: ['learn'] })).toBeNull();
    expect(await route({ done: ['learn', 'research'] })).toBeNull();
    expect(calls).toHaveLength(1);
  });
});
