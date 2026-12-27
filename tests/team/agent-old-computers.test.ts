// 0.35 (STEP3 A11): what a computer on an older MyPi does with your MyPi's page and rules in your
// own `me:` project: it keeps them and ignores them, and nothing else of its sync changes. The code
// is the released one, from the archives a maintainer keeps under .local/releases (they are not in
// the repository). Without them these tests are skipped.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pageOf, writeAgent } from '@mypi/team';
import { standInBackend } from '../helpers/backend.js';
import { ROOT } from '../helpers/cli.js';
import { teamPerson } from '../helpers/team-person.js';
import { tempDir } from '../helpers/tmp.js';

const RELEASES = ['0.34.0', '0.20.0'];
/** Where a release's archive lies: on top while it is the last one, in a folder of its own after that. */
const archiveOf = (version: string) =>
  ['.', `older-${version}`]
    .map((at) => join(ROOT, '.local', 'releases', at, `mypi-${version}-linux-x64.tar.gz`))
    .find((file) => existsSync(file));
interface OldComputer {
  state: string;
  error: string | null;
  log: string[];
  waiting: number;
  about: string[];
  agent: { uid: string; deleted: number; data: Record<string, unknown>; version: number }[];
}
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof standInBackend>>;
beforeEach(async () => {
  dir = await tempDir();
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});
const agentRecords = () =>
  server
    .records()
    .filter((r) => r.kind === 'agent')
    .sort((a, b) => a.uid.localeCompare(b.uid));

describe('a computer on an older MyPi', () => {
  for (const version of RELEASES) {
    const file = archiveOf(version);
    it.skipIf(process.platform !== 'linux' || process.arch !== 'x64' || !file)(
      `${version} keeps your page and rules, ignores them, and syncs as before`,
      async () => {
        const app = join(dir.path, 'release');
        mkdirSync(app);
        execFileSync('tar', ['-xzf', file!, '-C', app]);
        const old = (...steps: unknown[]) =>
          new Promise<OldComputer>((resolve, reject) =>
            execFile(
              process.execPath,
              [
                join(ROOT, 'tests', 'helpers', 'old-computer.mjs'),
                join(app, 'mypi', 'app'),
                join(dir.path, 'old'),
                server.base,
                ann.token,
                JSON.stringify(steps),
              ],
              {
                cwd: dir.path,
                env: { PATH: '/usr/bin:/bin', HOME: dir.path, MYPI_TEAM_KEYRING: 'off' },
              },
              (error, out, err) =>
                error ? reject(new Error(err || error.message)) : resolve(JSON.parse(out)),
            ),
          );
        const ann = await server.person('Ann', 'ann@example.com');
        const desktop = await teamPerson(dir.path, server.base, 'desktop', ann.token, dir.path);
        try {
          const web = { what: 'project', project: 'github.com/acme/web' } as const;
          const more = {
            what: 'allow',
            team: 't_acme',
            person: 'u_ben',
            project: 'github.com/acme/web',
            notes: true,
            about: false,
          } as const;
          writeAgent(desktop.sync, { what: 'page', text: 'I own the web app.' });
          writeAgent(desktop.sync, { ...web, use: 'team' });
          writeAgent(desktop.sync, more);
          writeAgent(desktop.sync, more, true);
          await desktop.sync.push();
          expect(agentRecords().map((r) => r.deleted)).toEqual([true, false, false]);

          // It pulls all of them, keeps them as they came, and nothing fails or shows.
          const first = await old('sync');
          expect(first).toMatchObject({ state: 'ok', error: null, waiting: 0, about: [] });
          expect(first.log).toEqual([]);
          expect(first.agent.map((r) => [r.uid, !!r.deleted, r.data])).toEqual(
            agentRecords().map((r) => [r.uid, r.deleted, r.data]),
          );
          // Its own notes about you go and come as before, beside them.
          const second = await old({ about: 'Prefers short answers' }, 'sync', 'sync');
          expect(second).toMatchObject({ state: 'ok', waiting: 0 });
          expect(second.about).toEqual(['Prefers short answers']);
          await desktop.sync.sync();
          expect(desktop.memory.items.list({ kind: 'profile' }).map((n) => n.text)).toEqual([
            'Prefers short answers',
          ]);

          // The server is restored from a copy without the last rules. The old computer sends back
          // what it kept: an older page never replaces the newer one this computer made.
          const before = server.fake.copy();
          server.fake.epoch = 'first';
          await desktop.sync.sync();
          await old('sync');
          writeAgent(desktop.sync, { what: 'page', text: 'I own the web app and its tests.' });
          await desktop.sync.push();
          before.records = before.records.filter(([key]) => !key.includes('/agent/'));
          // The newer computer is off meanwhile: by itself it sends its page at any moment.
          desktop.sync.stop();
          server.fake.restore(before);
          const third = await old('sync', 'sync');
          expect(third).toMatchObject({ state: 'ok', waiting: 0 });
          expect(agentRecords().find((r) => r.uid.endsWith(':page'))?.data.text).toBe(
            'I own the web app.',
          );
          await desktop.sync.start();
          await desktop.sync.sync();
          expect(agentRecords().find((r) => r.uid.endsWith(':page'))?.data.text).toBe(
            'I own the web app and its tests.',
          );
          expect(pageOf(desktop.sync)?.text).toBe('I own the web app and its tests.');
        } finally {
          desktop.sync.stop();
          desktop.memory.close();
        }
      },
      60_000,
    );
  }
});
