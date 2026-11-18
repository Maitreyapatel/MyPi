// `mypi upgrade`: install the newest MyPi from the signed release list, safely.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  cloudUrl,
  compareVersions,
  copyDatabase,
  ipc,
  readReleaseList,
  RELEASE_KEY,
  UserError,
  type InfoResponse,
  type ReleaseList,
} from '@mypi/shared';
import type { Contexts, ResolvedContext } from '../context.js';
import { out } from '../output.js';
import { COMMAND, VERSION } from '../version.js';

interface Health {
  version: string;
  build: string;
  pid: number;
}
const health = (socket: string) =>
  ipc<Health>(socket, '/health', undefined, { timeout: 1500 }).catch(() => null);
/** This computer as release archives name it: linux-x64, darwin-arm64, darwin-x64. */
const platformName = () => `${process.platform}-${process.arch}`;
/** The release folder this process runs from, when it is an installed release. */
const ownRelease = () =>
  (process.argv[1] ?? '').split(sep).find((part) => /^mypi-\d+\.\d+\.\d+/.test(part)) ?? null;

/** Where the signed release list is: --from, the server this memory syncs with, or MyPi Cloud. */
async function listAddress(context: ResolvedContext | null, from?: string): Promise<string> {
  if (from) return from;
  if (context) {
    const status = await ipc<{ newer?: { download?: string } | null }>(
      context.dirs.socket,
      '/cloud/status',
      {},
      { timeout: 1500 },
    ).catch(() => null);
    if (status?.newer?.download) return status.newer.download;
  }
  const cloud = cloudUrl();
  if (!cloud)
    throw new UserError(
      'MyPi does not know where to find its releases here.',
      `Give the address of a release list: \`${COMMAND} upgrade --from URL\`.`,
    );
  return `${cloud}/download/latest.json`;
}
/** The release list at `url`, only when its signature checks out with the release key. */
export async function fetchReleaseList(url: string): Promise<ReleaseList> {
  let signed: unknown;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    signed = await res.json();
  } catch (error) {
    throw new UserError(
      `Could not read the release list at ${url} (${(error as Error).message}).`,
      'Check the connection, then try again.',
    );
  }
  try {
    return readReleaseList(signed, process.env.MYPI_RELEASE_PUBLIC_KEY || RELEASE_KEY);
  } catch (error) {
    throw new UserError(
      `${(error as Error).message} Nothing was installed.`,
      'Do not install from this address. Tell the people who run it.',
    );
  }
}
async function download(url: string, to: string, sha256: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(600_000) });
  if (!res.ok || !res.body) throw new UserError(`Could not download ${url} (HTTP ${res.status}).`);
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(to, { mode: 0o600 }));
  const hash = createHash('sha256');
  await pipeline(createReadStream(to), hash);
  if (hash.digest('hex') !== sha256)
    throw new UserError(
      `${url} does not match the release list. Nothing was installed.`,
      'Try again later; if it keeps happening, tell the people who run that server.',
    );
}
/** Programs running from other MyPi releases: release folder → how many. */
function otherReleases(next: string): Map<string, number> {
  const found = new Map<string, number>();
  let lines: string[] = [];
  try {
    lines = execFileSync('ps', ['-A', '-o', 'pid=,args='], { encoding: 'utf8' }).split('\n');
  } catch {
    return found;
  }
  const mine = ownRelease();
  for (const line of lines) {
    const [pid, ...args] = line.trim().split(/\s+/);
    if (Number(pid) === process.pid) continue;
    const release = /\/\.local\/opt\/mypi\/(mypi-[^/\s]+)\//.exec(args.join(' '))?.[1];
    if (!release || release === mine || release.startsWith(`mypi-${next}-`)) continue;
    found.set(release, (found.get(release) ?? 0) + 1);
  }
  return found;
}
/** Research runs going on in this memory right now (if its background service runs). */
async function activeRuns(context: ResolvedContext | null): Promise<string[]> {
  if (!context) return [];
  const list = await ipc<{ tasks: { name: string; state: string }[] }>(
    context.dirs.socket,
    '/research/list',
    {},
    { timeout: 1500 },
  ).catch(() => null);
  return (list?.tasks ?? [])
    .filter((t) => ['running', 'created', 'paused'].includes(t.state))
    .map((t) => t.name);
}
/** The team server's sync API range, to check the new release still speaks it. */
async function serverApi(context: ResolvedContext | null) {
  if (!context) return null;
  const status = await ipc<{ server: string | null }>(
    context.dirs.socket,
    '/cloud/status',
    {},
    {
      timeout: 1500,
    },
  ).catch(() => null);
  if (!status?.server) return null;
  const info = await fetch(`${status.server}/v1/info`, { signal: AbortSignal.timeout(10_000) })
    .then((r) => r.json() as Promise<InfoResponse>)
    .catch(() => null);
  return info ? { server: status.server, api: info.api, oldest: info.oldestApi ?? info.api } : null;
}
async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}
export async function upgradeCommand(contexts: Contexts, args: string[]) {
  const check = args.includes('--check');
  const now = args.includes('--now');
  const fromAt = args.indexOf('--from');
  const from = fromAt >= 0 ? args[fromAt + 1] : undefined;
  const wanted = args.find((a, i) => /^\d+\.\d+\.\d+$/.test(a) && args[i - 1] !== '--from');
  const context = await contexts.current().catch(() => null);
  const url = await listAddress(context, from);
  const list = await fetchReleaseList(url);
  if (wanted && wanted !== list.version)
    throw new UserError(
      `Only the newest release, ${list.version}, is offered for upgrades.`,
      `Run \`${COMMAND} upgrade\` without a version.`,
    );
  if (compareVersions(list.version, VERSION) <= 0)
    return out(`MyPi ${VERSION} is the newest release.`);
  const files = list.platforms[platformName()];
  // Said before "available", --check included: a release may not be out for every computer.
  if (!files)
    throw new UserError(
      `MyPi ${list.version} is out, but not yet for this computer (${platformName()}).`,
      'Nothing was installed. Try again later, or build it from source as in the install guide.',
    );
  out(`MyPi ${list.version} is available (this is ${VERSION}).`);
  for (const line of list.notes) out(`  - ${line}`);
  if (check) return;
  // A server for one organisation may not speak the new release's sync API yet.
  const api = await serverApi(context);
  if (api && (list.api < api.oldest || list.oldestApi > api.api))
    throw new UserError(
      `MyPi ${list.version} cannot sync with ${api.server} yet. Nothing was installed.`,
      'Ask the people who run that server to upgrade it first.',
    );
  // Say what keeps running on the old release, and ask.
  const others = otherReleases(list.version);
  const runs = await activeRuns(context);
  if (others.size)
    out(
      `Still running from older releases: ${[...others].map(([r, n]) => `${r} (${n})`).join(', ')}. They keep working; background services move to the new release once idle.`,
    );
  if (runs.length)
    out(
      `Research running: ${runs.join(', ')}. It continues, and moves to ${list.version} when its coordinator next restarts.`,
    );
  if (!now) {
    if (!process.stdin.isTTY)
      throw new UserError(
        'Not installed: there is nobody to ask here.',
        `Run \`${COMMAND} upgrade --now\` to install without asking.`,
      );
    if (!(await ask(`Install MyPi ${list.version} now? [y/N] `))) return out('Not installed.');
  }
  // A copy of every memory first, under a name of its own.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const all = (await contexts.list()).map((c) => contexts.resolve(c));
  for (const memory of all) {
    const file = join(memory.vault, 'mypi.sqlite');
    // A memory that was set up but never used has nothing to copy.
    if (!existsSync(file)) continue;
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const backups = join(memory.dirs.state, 'backups');
      mkdirSync(backups, { recursive: true, mode: 0o700 });
      copyDatabase(db, join(backups, `mypi-before-v${list.version}-${stamp}.sqlite`));
    } catch (error) {
      throw new UserError(
        `Could not copy the memory "${memory.name}" before upgrading (${(error as Error).message}). Nothing was installed.`,
        'Free some disk space, then try again.',
      );
    } finally {
      db?.close();
    }
  }
  // Download both files, check each against the signed list, run the release's own installer.
  const base = new URL('.', url);
  const temp = mkdtempSync(join(tmpdir(), 'mypi-upgrade-'));
  try {
    const archive = join(temp, files.archive.file.split('/').pop()!);
    const installer = join(temp, 'install.sh');
    out(`Downloading MyPi ${list.version}…`);
    await download(new URL(files.archive.file, base).href, archive, files.archive.sha256);
    await download(new URL(files.installer.file, base).href, installer, files.installer.sha256);
    writeFileSync(`${archive}.sha256`, `${files.archive.sha256}  ${archive.split(sep).pop()}\n`);
    execFileSync('sh', [installer, archive], {
      stdio: 'inherit',
      env: { ...process.env, MYPI_NODE: process.execPath },
    });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  // Each memory's background service hands over to the new release (no gap for clients).
  const launcher = join(process.env.HOME ?? homedir(), '.local', 'bin', COMMAND);
  for (const memory of all) {
    const running = await health(memory.dirs.socket);
    if (!running || running.version === list.version) continue;
    spawn(launcher, ['daemon', 'run', '--context', memory.id, '--take-over'], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, MYPI_DAEMON: '1' },
    })
      .on('error', () => {})
      .unref();
    for (let i = 0; i < 300; i++) {
      await sleep(100);
      if ((await health(memory.dirs.socket))?.version === list.version) break;
    }
  }
  out(`MyPi ${list.version} is installed. Open Pi sessions keep working; new ones use it.`);
}
