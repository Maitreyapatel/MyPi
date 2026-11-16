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

// Tokens: MYPI_TEAM_TOKEN, else the desktop keyring (secret-tool), else a 0600 file.
const run = (args: string[], input?: string) =>
  new Promise<string | null>((resolve) => {
    if (process.env.MYPI_TEAM_KEYRING === 'off') return resolve(null);
    const child = execFile('secret-tool', args, { timeout: 5000 }, (error, stdout) =>
      resolve(error ? null : stdout.trim()),
    );
    child.on('error', () => resolve(null));
    if (input !== undefined) child.stdin?.end(input);
  });
const keys = (server: string) => ['service', 'mypi-team', 'server', server];
const tokenFile = (config: string, server: string) =>
  join(config, 'team', `${sha256(server).slice(0, 12)}.token`);
export async function loadToken(config: string, server: string): Promise<string | null> {
  if (process.env.MYPI_TEAM_TOKEN) return process.env.MYPI_TEAM_TOKEN;
  const fromKeyring = await run(['lookup', ...keys(server)]);
  if (fromKeyring) return fromKeyring;
  return readFile(tokenFile(config, server), 'utf8')
    .then((t) => t.trim() || null)
    .catch(() => null);
}
export async function saveToken(config: string, server: string, token: string) {
  if ((await run(['store', '--label=MyPi team', ...keys(server)], token)) !== null) {
    await rm(tokenFile(config, server), { force: true });
    return 'keyring';
  }
  await mkdir(join(config, 'team'), { recursive: true, mode: 0o700 });
  await chmod(join(config, 'team'), 0o700);
  await writeFileAtomic(tokenFile(config, server), token);
  await chmod(tokenFile(config, server), 0o600);
  return 'file';
}
export async function deleteToken(config: string, server: string) {
  await run(['clear', ...keys(server)]);
  await rm(tokenFile(config, server), { force: true });
}
