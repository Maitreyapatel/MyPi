import type { DatabaseSync } from 'node:sqlite';
import { basename, dirname, join } from 'node:path';
import { isPrivateFolder, shortPrivateRoot, UserError } from '@mypi/shared';
import { run, type RunOptions, type RunResult } from './process.js';

/** A machine you added: commands run there over ssh; the agent and its edits stay here. */
export interface Host {
  id: string;
  /** ssh destination: an alias from ~/.ssh/config or user@host. */
  target: string;
  /** Remote folder for run copies (default ~/.mypi-work). */
  dir: string;
  /** GPUs to share between agents, e.g. "0,1". */
  gpus: string;
  probe?: { at: number; ok: boolean; text: string };
}
const KEY = 'research.hosts';
export function listHosts(db: DatabaseSync): Host[] {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(KEY) as
    | { value: string }
    | undefined;
  return row ? (JSON.parse(row.value) as Host[]) : [];
}
export function saveHosts(db: DatabaseSync, hosts: Host[]) {
  db.prepare(
    'INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(KEY, JSON.stringify(hosts));
}
export function addHost(
  db: DatabaseSync,
  host: { id: string; target: string; dir?: string; gpus?: string },
) {
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(host.id))
    throw new UserError('Name the machine with lowercase letters, digits and dashes.');
  if (host.id === 'local') throw new UserError('"local" is this machine.');
  if (!/^[\w.@-]+$/.test(host.target)) throw new UserError('Use an ssh alias or user@host.');
  const entry: Host = {
    id: host.id,
    target: host.target,
    dir: host.dir || '~/.mypi-work',
    gpus: host.gpus ?? '',
  };
  if (!/^[~\w./-]+$/.test(entry.dir))
    throw new UserError('The remote folder may only use letters, digits, ~ . / - _');
  saveHosts(db, [...listHosts(db).filter((h) => h.id !== host.id), entry]);
  return entry;
}
/** Single-quote for a POSIX shell. */
export const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/**
 * Where ssh keeps shared connections (one per host, reused for 10 minutes): a short private
 * folder, since a socket path over 104 bytes (macOS) or 108 (Linux) makes ssh fail at once.
 */
const controlDir = () => {
  const dir = join(shortPrivateRoot(), 'ssh');
  try {
    return isPrivateFolder(dir) ? dir : null;
  } catch {
    return null;
  }
};
export function sshArgs(): string[] {
  const args = [
    '-o',
    'BatchMode=yes',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=4',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ClearAllForwardings=yes',
  ];
  // Without a private folder, each command opens its own connection.
  const dir = controlDir();
  if (dir) {
    args.push(
      '-o',
      'ControlMaster=auto',
      '-o',
      `ControlPath=${join(dir, '%C')}`,
      '-o',
      'ControlPersist=10m',
    );
  }
  return args;
}
const ssh = () => process.env.MYPI_SSH_COMMAND || 'ssh';
/** The remote copy of a lane: <dir>/<task>/<lane>. */
export const remotePath = (host: Host, worktree: string) =>
  `${host.dir.replace(/\/+$/, '')}/${basename(dirname(worktree))}/${basename(worktree)}`;
async function rsync(from: string, to: string, signal?: AbortSignal) {
  const result = await run(
    'rsync',
    [
      '-a',
      '--delete',
      '--exclude=.git',
      '--filter=:- .gitignore',
      '-e',
      [ssh(), ...sshArgs()].join(' '),
      from,
      to,
    ],
    { timeout: 10 * 60_000, ...(signal ? { signal } : {}) },
  );
  if (result.code !== 0)
    throw new UserError(
      `Syncing files over ssh failed (exit ${result.code}): ${result.stderr.trim().split('\n').slice(-3).join(' ')}`,
    );
}
/**
 * Run one command on a host: copy the lane there, run it in a clean environment, copy changes back.
 * Aborts and timeouts kill the remote process group.
 */
export async function runOnHost(
  host: Host,
  worktree: string,
  command: string,
  options: Omit<RunOptions, 'cwd' | 'env'> & { gpu?: string } = {},
): Promise<RunResult> {
  options.signal?.throwIfAborted();
  const remote = remotePath(host, worktree);
  const target = host.target;
  await run(ssh(), [...sshArgs(), target, '--', `mkdir -p ${remote}`], {
    timeout: 60_000,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  options.signal?.throwIfAborted();
  await rsync(`${worktree}/`, `${target}:${remote}/`, options.signal);
  options.signal?.throwIfAborted();
  const env = [
    'PATH="$PATH"',
    'HOME="$HOME"',
    'LANG=C.UTF-8',
    'PYTHONUNBUFFERED=1',
    ...(options.gpu !== undefined ? [`CUDA_VISIBLE_DEVICES=${quote(options.gpu)}`] : []),
  ].join(' ');
  const script = `cd ${remote} && exec setsid bash -c 'echo $$ > .mypi-job.pid; exec env -i ${env.replace(/'/g, `'\\''`)} bash -lc "$0"' ${quote(command)}`;
  const kill = () =>
    void run(
      ssh(),
      [...sshArgs(), target, '--', `kill -TERM -- -$(cat ${remote}/.mypi-job.pid) 2>/dev/null`],
      {
        timeout: 30_000,
      },
    ).catch(() => {});
  options.signal?.addEventListener('abort', kill, { once: true });
  let result: RunResult;
  try {
    const { gpu: _gpu, ...rest } = options;
    void _gpu;
    result = await run(ssh(), [...sshArgs(), target, '--', script], rest);
    if (result.timedOut) kill();
  } finally {
    options.signal?.removeEventListener('abort', kill);
  }
  if (result.code === 255 && !result.timedOut)
    throw new UserError(
      `Lost the ssh connection to ${host.id}: ${result.stderr.trim().split('\n').slice(-1)[0] ?? ''}`,
    );
  // The changes come back even when the command failed. A copy back that fails is said: the
  // run would otherwise go on without the command's changes.
  await rsync(`${target}:${remote}/`, `${worktree}/`);
  return result;
}
/** Check a host: ssh works without a password, and git, rsync and setsid exist. */
export async function probeHost(host: Host): Promise<{ ok: boolean; text: string }> {
  const result = await run(
    ssh(),
    [
      ...sshArgs(),
      host.target,
      '--',
      'echo "host: $(hostname)"; echo "cpus: $(nproc)"; for t in git rsync setsid bwrap; do command -v $t >/dev/null && echo "$t: yes" || echo "$t: no"; done; command -v nvidia-smi >/dev/null && nvidia-smi -L | sed "s/^/gpu: /"; true',
    ],
    { timeout: 30_000 },
  );
  const text = `${result.stdout}${result.stderr}`.trim();
  const missing = ['git', 'rsync', 'setsid'].filter(
    (t) => !new RegExp(`^${t}: yes`, 'm').test(text),
  );
  if (result.code !== 0)
    return {
      ok: false,
      text: `ssh failed (exit ${result.code}). Make sure \`ssh ${host.target}\` works without a password prompt.\n${text}`,
    };
  return missing.length
    ? { ok: false, text: `${text}\nMissing on the host: ${missing.join(', ')}.` }
    : { ok: true, text };
}
