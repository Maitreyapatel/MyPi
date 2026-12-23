// The server makes a team's handbook the first time a computer asks for it. A computer asks once each
// time it starts, and until 0.35 it took a request that never arrived for an answer: after a sign-in the
// handbook sometimes did not come until MyPi started again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamError, type TeamApi } from '@mypi/team';
import { standInBackend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Awaited<ReturnType<typeof standInBackend>>;
let ann: Awaited<ReturnType<typeof teamPerson>>;
beforeEach(async () => {
  dir = await tempDir('mypi-handbook-asked-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const { id, token } = server.fake.addPerson('Ann', 'ann@example.com');
  ann = await teamPerson(dir.path, server.base, 'ann', token, dir.path);
  // She is in a team from now on, and nobody has asked for its handbook yet.
  server.fake.addTeam(id, 'Acme');
});
afterEach(async () => {
  vi.restoreAllMocks();
  ann.sync.stop();
  ann.memory.close();
  await server.close();
  await dir.cleanup();
});
const books = () => ann.sync.handbookProjects().map((p) => p.name);
/** What her computer hears when it asks for a handbook: this error, while there is one. */
function answers(error: () => Error | null) {
  const link = ann.sync.api as TeamApi;
  const real = link.request.bind(link);
  const asked: string[] = [];
  vi.spyOn(link, 'request').mockImplementation(async (method, path, body, timeout) => {
    if (!path.endsWith('/handbook')) return real(method, path, body, timeout) as never;
    asked.push(path);
    const refused = error();
    if (refused) throw refused;
    return real(method, path, body, timeout) as never;
  });
  return asked;
}

describe('a team’s handbook is asked for', () => {
  it('again with the next sync, until the server answered', async () => {
    const errors = [0, 429, 503].map((status) => new TeamError(status, 'Not now.'));
    const asked = answers(() => errors.shift() ?? null);
    for (let i = 0; i < 3; i++) {
      await ann.sync.sync();
      expect([asked.length, books()]).toEqual([i + 1, []]);
    }
    await ann.sync.sync();
    expect([asked.length, books()]).toEqual([4, ['Acme handbook']]);
    await ann.sync.sync();
    expect(asked).toHaveLength(4);
  });

  for (const status of [403, 404])
    it(`once when the server says no (${status}): that is an answer`, async () => {
      const asked = answers(() => new TeamError(status, 'No such team, or you are not in it.'));
      for (let i = 0; i < 3; i++) await ann.sync.sync();
      expect([asked.length, books()]).toEqual([1, []]);
      // The next start asks again.
      ann.sync.stop();
      await ann.sync.start();
      await ann.sync.ready;
      expect(books()).toEqual(['Acme handbook']);
    });

  it('by the sync that comes after one that was stopped on its way, as a sign-in does', async () => {
    const link = ann.sync.api as TeamApi;
    const real = link.request.bind(link);
    let go!: () => void;
    const hold = new Promise<void>((resolve) => (go = resolve));
    let held = false;
    vi.spyOn(link, 'request').mockImplementation(async (method, path, body, timeout) => {
      const answer = await real(method, path, body, timeout);
      if (path.startsWith('me')) {
        held = true;
        await hold;
      }
      return answer as never;
    });
    const first = ann.sync.sync().catch(() => {});
    await vi.waitFor(() => expect(held).toBe(true));
    ann.sync.stop();
    go();
    await first;
    await ann.sync.start();
    await ann.sync.ready;
    expect(books()).toEqual(['Acme handbook']);
  });
});
