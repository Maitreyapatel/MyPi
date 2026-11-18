import { expect, test } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { contextDirs, isPrivateFolder, mypiPaths } from '@mypi/shared';
import { privateFolder } from '../../apps/mypi/src/daemon/main.js';

test('the last-resort socket lives in a private folder under /tmp', () => {
  const env = { HOME: '/nowhere', MYPI_DATA_DIR: '/x'.repeat(60) };
  const dirs = contextDirs(mypiPaths(env), '0123456789abcdef', env);
  const uid = process.getuid?.() ?? 0;
  expect(dirs.socket).toBe(`/tmp/mypi-${uid}/01234567.sock`);
});

test('a socket folder in /tmp must be ours, private and not a link', async () => {
  const base = mkdtempSync('/tmp/mypi-sock-test-');
  try {
    const fresh = join(base, 'fresh');
    await privateFolder(fresh);
    expect(statSync(fresh).mode & 0o777).toBe(0o700);
    const open = join(base, 'open');
    mkdirSync(open, { mode: 0o755 });
    chmodSync(open, 0o755);
    await expect(privateFolder(open)).rejects.toThrow(/not private to you/);
    symlinkSync(fresh, join(base, 'link'));
    await expect(privateFolder(join(base, 'link'))).rejects.toThrow(/not private to you/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a folder inside the private root counts only if every level above it is private too', () => {
  // Stands in for /tmp/mypi-UID and its ssh folder (0.19), without touching the real one.
  const root = mkdtempSync('/tmp/mypi-root-test-');
  try {
    const ssh = join(root, 'ssh');
    chmodSync(root, 0o700);
    expect(isPrivateFolder(ssh, root)).toBe(true);
    expect(statSync(ssh).mode & 0o777).toBe(0o700);
    // Someone else could swap the inner folder when the root is open to them.
    chmodSync(root, 0o755);
    expect(isPrivateFolder(ssh, root)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
