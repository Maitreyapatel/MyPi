import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contextDirs, mypiPaths, pickContext } from '@mypi/shared';
import { mypi, testEnv, type Env } from '../helpers/cli.js';
import { tempDir } from '../helpers/tmp.js';

// `mypi upgrade` installs only what the signed release list names, after copying every memory.
const installer = fileURLToPath(new URL('../../scripts/install.sh', import.meta.url));
const VERSION = '9.9.9';
const PLATFORM = `${process.platform}-${process.arch}`;
const ARCHIVE = `mypi-${VERSION}-${PLATFORM}.tar.gz`;
let dir: { path: string; cleanup: () => Promise<void> };
let env: Env;
let repo: string;
let server: Server;
let base: string;
const served = new Map<string, Buffer>();
let key: KeyObject;
let publicKey: string;
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
/** Publish a release list signed with `signer`, naming the archive and installer served now. */
function publish(
  signer = key,
  archiveSha = sha(served.get(`/v${VERSION}/${ARCHIVE}`)!),
  platform = PLATFORM,
) {
  const payload = JSON.stringify({
    format: 1,
    version: VERSION,
    minimum: '0.14.0',
    api: 2,
    oldestApi: 1,
    published: new Date().toISOString(),
    notes: ['Updates that never lose data.'],
    platforms: {
      [platform]: {
        archive: { file: `v${VERSION}/${ARCHIVE}`, sha256: archiveSha },
        installer: {
          file: `v${VERSION}/install.sh`,
          sha256: sha(served.get(`/v${VERSION}/install.sh`)!),
        },
      },
    },
  });
  served.set(
    '/latest.json',
    Buffer.from(
      JSON.stringify({
        payload,
        signature: sign(null, Buffer.from(payload), signer).toString('base64'),
      }),
    ),
  );
}
const upgrade = (...args: string[]) =>
  mypi(
    { ...env, MYPI_RELEASE_PUBLIC_KEY: publicKey } as Env,
    repo,
    'upgrade',
    '--from',
    `${base}/latest.json`,
    ...args,
  );
const launcher = () => join(env.HOME, '.local', 'bin', 'mypi');
beforeAll(async () => {
  dir = await tempDir();
  env = testEnv(dir.path);
  repo = join(dir.path, 'repo');
  mkdirSync(repo, { recursive: true });
  await mypi(env, repo, 'setup');
  await mypi(env, repo, 'remember', 'Deploy this service with make ship');
  await mypi(env, repo, 'daemon', 'stop');
  const pair = generateKeyPairSync('ed25519');
  key = pair.privateKey;
  publicKey = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  // A tiny release: its `mypi` only says which version it is.
  const stage = join(dir.path, 'stage', 'mypi', 'bin');
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(stage, 'mypi'), `#!/bin/sh\necho "mypi ${VERSION} ran: $*"\n`, {
    mode: 0o755,
  });
  execFileSync('tar', ['-czf', join(dir.path, ARCHIVE), '-C', join(dir.path, 'stage'), 'mypi']);
  served.set(`/v${VERSION}/${ARCHIVE}`, readFileSync(join(dir.path, ARCHIVE)));
  served.set(`/v${VERSION}/install.sh`, readFileSync(installer));
  publish();
  server = createServer((req, res) => {
    const body = served.get(req.url ?? '');
    res.writeHead(body ? 200 : 404).end(body ?? 'Not found.');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);
afterAll(async () => {
  await new Promise((done) => server.close(done));
  await dir.cleanup();
});

describe('mypi upgrade', () => {
  it('--check says what is out and installs nothing', async () => {
    const text = await upgrade('--check');
    expect(text).toContain(`MyPi ${VERSION} is available`);
    expect(text).toContain('Updates that never lose data.');
    expect(existsSync(launcher())).toBe(false);
  });

  it('a release with no download for this computer is not called available (0.19)', async () => {
    publish(key, undefined, 'plan9-mips');
    await expect(upgrade('--check')).rejects.toThrow(
      new RegExp(`is out, but not yet for this computer \\(${PLATFORM}\\)`),
    );
    expect(existsSync(launcher())).toBe(false);
    publish();
  });

  it('asks first, and with nobody to ask installs nothing', async () => {
    await expect(upgrade()).rejects.toThrow(/nobody to ask here/);
    expect(existsSync(launcher())).toBe(false);
  });

  it('refuses a list signed with another key, and an archive that does not match it', async () => {
    publish(generateKeyPairSync('ed25519').privateKey);
    await expect(upgrade('--now')).rejects.toThrow(/does not match the MyPi release key/);
    publish(key, '0'.repeat(64));
    await expect(upgrade('--now')).rejects.toThrow(/does not match the release list/);
    expect(existsSync(launcher())).toBe(false);
    publish();
  });

  it('copies every memory, then installs the release the list names', async () => {
    const text = await upgrade('--now');
    expect(text).toContain(`MyPi ${VERSION} is installed`);
    expect(execFileSync(launcher(), ['doctor'], { encoding: 'utf8' })).toBe(
      `mypi ${VERSION} ran: doctor\n`,
    );
    const paths = mypiPaths(env);
    const state = contextDirs(paths, pickContext(paths)!.id, env).state;
    expect(
      readdirSync(join(state, 'backups')).some((n) => n.startsWith(`mypi-before-v${VERSION}-`)),
    ).toBe(true);
  });
});
