import { defineConfig } from 'vitest/config';
import { mkdirSync } from 'node:fs';
import { availableParallelism, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = (path: string) => fileURLToPath(new URL(path, import.meta.url));
// Most tests wait for programs they started, so many files fit beside each other: half of a large computer's
// threads, all of a small one's. MYPI_TEST_WORKERS names another number.
const threads = availableParallelism();
const workers =
  Number(process.env.MYPI_TEST_WORKERS) || Math.min(24, Math.max(8, threads / 2), threads);
/**
 * A home of the tests' own. Nothing of the person's is read or found by a test, and a sandbox has no toolchains
 * there to open and no keys to hide: with a full home that took most of the time of the tests of runs.
 */
const HOME = join(tmpdir(), `mypi-test-home-${userInfo().username}`);
mkdirSync(HOME, { recursive: true });
/** These measure time, so they run when the others are done, two at once. */
const QUIET = ['tests/research/bench-timing.test.ts', 'tests/protocol/secrets-time.test.ts'];
const ALL = ['tests/**/*.test.ts'];
export default defineConfig({
  resolve: {
    alias: {
      '@mypi/protocol': src('./packages/protocol/src/index.ts'),
      '@mypi/shared': src('./packages/shared/src/index.ts'),
      '@mypi/memory': src('./packages/memory/src/index.ts'),
      '@mypi/research': src('./packages/research/src/index.ts'),
      '@mypi/assistant': src('./packages/assistant/src/index.ts'),
      '@mypi/team': src('./packages/team/src/index.ts'),
      '@mypi/remote': src('./packages/remote/src/index.ts'),
      '@mypi/extension': src('./packages/extension/src/index.ts'),
      '@mypi/mcp/hook': src('./packages/mcp/src/hook.ts'),
      '@mypi/mcp': src('./packages/mcp/src/index.ts'),
      '@mypi/harness/relay': src('./packages/harness/src/relay.ts'),
      '@mypi/harness': src('./packages/harness/src/index.ts'),
    },
  },
  test: {
    projects: [
      { extends: true, test: { name: 'all', include: ALL, exclude: QUIET } },
      {
        extends: true,
        test: { name: 'quiet', include: QUIET, maxWorkers: 2, sequence: { groupOrder: 1 } },
      },
    ],
    testTimeout: 20000,
    // Setup and cleanup start and stop real daemons: slower on CI machines (GitHub's took >10 s).
    hookTimeout: 30000,
    maxWorkers: Math.floor(workers),
    // No test reaches the real cloud (tests that need a server name their own), the person's
    // Keychain or keyring, or their desktop.
    env: {
      HOME,
      PI_OFFLINE: '1',
      MYPI_CLOUD_URL: '',
      MYPI_TEAM_KEYRING: 'off',
      MYPI_DESKTOP_ALERTS: 'off',
      MYPI_SYNC_TEMP: '1',
    },
  },
});
