import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256, writeFileAtomic, type TeamUser } from '@mypi/shared';

/** Which team server this memory syncs with (`<state>/team.json`). */
export interface TeamLink {
  server: string;
  team: string;
  user: TeamUser;
  joined: number;
}
const linkFile = (state: string) => join(state, 'team.json');
export async function readLink(state: string): Promise<TeamLink | null> {
  try {
    return JSON.parse(await readFile(linkFile(state), 'utf8')) as TeamLink;
  } catch {
    return null;
  }
}
export async function writeLink(state: string, link: TeamLink) {
  await mkdir(state, { recursive: true });
  await writeFileAtomic(linkFile(state), `${JSON.stringify(link, null, 2)}\n`);
}
export const removeLink = (state: string) => rm(linkFile(state), { force: true });

// Tokens: MYPI_TEAM_TOKEN, else the system keyring, else a 0600 file. The keyring is the Keychain
// on macOS (`security`) and libsecret elsewhere (`secret-tool`); MYPI_TEAM_KEYRING=off skips it.
// A token is only ever written to a tool's standard input, never passed as an argument, because
// other processes on the computer can list arguments.
export interface KeyringOptions {
  platform?: NodeJS.Platform;
  /** The macOS `security` program: the system one, unless a test puts a stand-in on PATH. */
  security?: string;
}
export interface Keyring {
  kind: 'keychain' | 'libsecret';
  command: string;
}
/** Which keyring holds sign-in tokens on this platform; null when it is turned off. */
export function keyringFor(
  { platform = process.platform, security = '/usr/bin/security' }: KeyringOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): Keyring | null {
  if (env.MYPI_TEAM_KEYRING === 'off') return null;
  return platform === 'darwin'
    ? { kind: 'keychain', command: security }
    : { kind: 'libsecret', command: 'secret-tool' };
}
const run = (command: string, args: string[], input?: string) =>
  new Promise<string | null>((resolve) => {
    const child = execFile(command, args, { timeout: 5000 }, (error, stdout) =>
      resolve(error ? null : stdout.trim()),
    );
    child.on('error', () => resolve(null));
    child.stdin?.on('error', () => {});
    if (input !== undefined) child.stdin?.end(input);
  });
const SERVICE = 'mypi-team';
const keys = (server: string) => ['service', SERVICE, 'server', server];
const PLAIN = /^[\w.~:/@%+=,-]+$/;
/**
 * The line that stores a token in the macOS Keychain, for `security -i`, which reads its commands
 * from standard input. `security add-generic-password -w` alone would ask on the terminal, twice.
 * Null when the address or token would need quoting: those stay in the private file.
 */
export function keychainStoreLine(server: string, token: string): string | null {
  if (!PLAIN.test(server) || !PLAIN.test(token)) return null;
  const line = `add-generic-password -U -s ${SERVICE} -a ${server} -w ${token}\n`;
  return line.length <= 2000 ? line : null;
}
const lookup = (ring: Keyring, server: string) =>
  ring.kind === 'keychain'
    ? run(ring.command, ['find-generic-password', '-s', SERVICE, '-a', server, '-w'])
    : run(ring.command, ['lookup', ...keys(server)]);
async function store(ring: Keyring, server: string, token: string): Promise<boolean> {
  if (ring.kind === 'libsecret')
    return (
      (await run(ring.command, ['store', '--label=MyPi team', ...keys(server)], token)) !== null
    );
  const line = keychainStoreLine(server, token);
  if (!line) return false;
  await run(ring.command, ['-i'], line);
  // `security -i` can exit cleanly after a command failed: trust only what reads back.
  return (await lookup(ring, server)) === token;
}
const clear = (ring: Keyring, server: string) =>
  ring.kind === 'keychain'
    ? run(ring.command, ['delete-generic-password', '-s', SERVICE, '-a', server])
    : run(ring.command, ['clear', ...keys(server)]);
const tokenFile = (config: string, server: string) =>
  join(config, 'team', `${sha256(server).slice(0, 12)}.token`);
export async function loadToken(
  config: string,
  server: string,
  options: KeyringOptions = {},
): Promise<string | null> {
  if (process.env.MYPI_TEAM_TOKEN) return process.env.MYPI_TEAM_TOKEN;
  const ring = keyringFor(options);
  const fromKeyring = ring && (await lookup(ring, server));
  if (fromKeyring) return fromKeyring;
  return readFile(tokenFile(config, server), 'utf8')
    .then((t) => t.trim() || null)
    .catch(() => null);
}
/** Where a token ended up; `tokenPlace` says it in words. */
export type TokenPlace = 'keychain' | 'keyring' | 'file';
const PLACES: Record<TokenPlace, string> = {
  keychain: 'the macOS Keychain',
  keyring: 'the desktop keyring',
  file: 'a private file',
};
export const tokenPlace = (where: TokenPlace) => PLACES[where];
export async function saveToken(
  config: string,
  server: string,
  token: string,
  options: KeyringOptions = {},
): Promise<TokenPlace> {
  const ring = keyringFor(options);
  if (ring && (await store(ring, server, token))) {
    await rm(tokenFile(config, server), { force: true });
    return ring.kind === 'keychain' ? 'keychain' : 'keyring';
  }
  // An older token left in the Keychain would be read before the file: remove it.
  if (ring?.kind === 'keychain') await clear(ring, server);
  await mkdir(join(config, 'team'), { recursive: true, mode: 0o700 });
  await chmod(join(config, 'team'), 0o700);
  await writeFileAtomic(tokenFile(config, server), token);
  await chmod(tokenFile(config, server), 0o600);
  return 'file';
}
export async function deleteToken(config: string, server: string, options: KeyringOptions = {}) {
  const ring = keyringFor(options);
  if (ring) await clear(ring, server);
  await rm(tokenFile(config, server), { force: true });
}
