import { defineConfig } from 'vitest/config';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';

const src = (path: string) => fileURLToPath(new URL(path, import.meta.url));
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
    include: ['tests/**/*.test.ts'],
    testTimeout: 20000,
    // Setup and cleanup start and stop real daemons: slower on CI machines (GitHub's took >10 s).
    hookTimeout: 30000,
    maxWorkers: Math.min(8, availableParallelism()),
    // No test reaches the real cloud (tests that need a server name their own), the person's
    // Keychain or keyring, or their desktop.
    env: {
      PI_OFFLINE: '1',
      MYPI_CLOUD_URL: '',
      MYPI_TEAM_KEYRING: 'off',
      MYPI_DESKTOP_ALERTS: 'off',
      MYPI_SYNC_TEMP: '1',
    },
  },
});
