// Finding sessions for an import (0.40): in a folder, searched to the bottom, or in each tool's own folder on this computer.
// A file's kind is told by its first lines, or by a reader's claim; its name only narrows what is opened.
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { agentHomes, agentSessionId, readJsonl } from '@mypi/shared';
import { SOURCES } from '../sources/index.js';
import { record, string, type SourceAgent } from '../sources/types.js';
import type { ConversationReader } from './conversation.js';
import { opencodeData, READERS } from './readers/index.js';
import { TRANSCRIPT } from './transcript.js';
import { sawFile } from './plain.js';

/** Which agent wrote a JSONL session file, from one of its lines (null: this line does not say). */
export function sniffLine(value: unknown): 'pi' | 'claude' | 'codex' | null {
  const line = record(value);
  if (line.type === 'session' && 'version' in line) return 'pi';
  if (line.type === 'session_meta') return 'codex';
  if ('sessionId' in line || 'parentUuid' in line) return 'claude';
  if (typeof line.id === 'string' && 'parentId' in line) return 'pi';
  return null;
}

/** A file an import reads: one session (JSONL), or a file of many conversations that a reader reads. */
export type Found =
  | { file: string; size: number; at: number; agent: SourceAgent; session: string | null }
  | { file: string; size: number; at: number; agent: SourceAgent; reader: ConversationReader };

/** Folders no agent keeps sessions in, and that can be huge. */
const PASSED = new Set(['node_modules', '.git', '.hg', '.svn', '__pycache__', '.venv', 'snapshot']);
/** How much of a JSONL file is read to tell its kind. */
const HEAD = 256 * 1024;

/** Every file under `root`, to the bottom. Links are not followed (but `root` may be one), so no folder comes twice. */
export async function* walkFiles(root: string, signal?: AbortSignal): AsyncGenerator<string> {
  const top = await realpath(resolve(root)).catch(() => null);
  if (!top) return;
  if ((await stat(top).catch(() => null))?.isFile()) {
    yield top;
    return;
  }
  const folders = [top];
  while (folders.length) {
    signal?.throwIfAborted();
    const folder = folders.pop()!;
    const items = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const item of items.sort((a, b) => (a.name < b.name ? 1 : -1))) {
      const path = join(folder, item.name);
      if (item.isDirectory()) {
        if (!PASSED.has(item.name)) folders.push(path);
      } else if (item.isFile()) yield path;
    }
  }
}

/** What a file is, or null when no reader reads it. Never reads more than the start of a file. */
export async function kindOf(path: string, scratch?: string): Promise<Found | null> {
  const info = await lstat(path, { bigint: true }).catch(() => null);
  if (!info?.isFile() || info.size === 0n) return null;
  // The walk takes real folders only, from a top it resolved: a folder swapped for a link meanwhile shows here.
  if ((await realpath(path).catch(() => null)) !== path) return null;
  sawFile(path, info);
  const base = { file: path, size: Number(info.size), at: Number(info.mtimeMs) };
  const name = basename(path).toLowerCase();
  if (name.endsWith('.jsonl')) {
    // A sub-agent's run, which Claude Code keeps beside its session: not the person's work.
    if (path.split(sep).includes('subagents')) return null;
    const read = await readJsonl(path, 0, HEAD).catch(() => null);
    for (const { value } of read?.lines ?? []) {
      const line = record(value);
      if (line.type === TRANSCRIPT && string(line.agent) in SOURCES)
        return { ...base, agent: line.agent as SourceAgent, session: string(line.id) || null };
      const kind = sniffLine(value);
      if (kind === 'claude') {
        // By the id inside: a copy under another name is still the same session.
        const id = string(line.sessionId);
        return {
          ...base,
          agent: 'claude-code',
          session: agentSessionId('claude-code', id || basename(path, '.jsonl')),
        };
      }
      if (kind) return { ...base, agent: kind, session: await sessionIn(kind, read!.lines) };
    }
    return null;
  }
  if (name.endsWith('.json') || name.endsWith('.db'))
    for (const reader of READERS)
      if (await reader.claims(path, scratch).catch(() => false))
        return { ...base, agent: reader.agent, reader };
  return null;
}
/** The session id a Pi or Codex file's header gives. */
async function sessionIn(agent: 'pi' | 'codex', lines: { value: unknown }[]) {
  for (const { value } of lines) {
    const parsed = SOURCES[agent].parse(value);
    if (parsed.session) return parsed.session;
  }
  return null;
}

/** Where each tool keeps its sessions on this computer. What is missing is simply not found. */
export function computerFolders(env: NodeJS.ProcessEnv = process.env) {
  const home = env.HOME || homedir();
  const homes = agentHomes(env);
  const pi = env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent');
  return [
    { agent: 'claude-code', path: homes['claude-code'].sessions },
    { agent: 'codex', path: homes.codex.sessions },
    { agent: 'codex', path: join(homes.codex.home, 'archived_sessions') },
    // Plain Pi: sessions/--<folder>--/<time>_<id>.jsonl.
    { agent: 'pi', path: join(pi, 'sessions') },
    // OpenCode's database lies at the top of its data folder; below are its snapshots, which are large.
    { agent: 'opencode', path: opencodeData(env), top: true },
    ...(env.OPENCODE_DB && env.OPENCODE_DB !== ':memory:'
      ? [{ agent: 'opencode', path: resolve(opencodeData(env), env.OPENCODE_DB), top: true }]
      : []),
  ] as { agent: SourceAgent; path: string; top?: boolean }[];
}

/** The files to read under some folders, each session once: by its id, whatever its path, the largest copy. */
export async function findFiles(
  folders: { path: string; top?: boolean }[],
  signal?: AbortSignal,
  scratch?: string,
): Promise<Found[]> {
  const bySession = new Map<string, Found>();
  const others = new Map<string, Found>();
  for (const folder of folders) {
    const files = folder.top ? topFiles(folder.path) : walkFiles(folder.path, signal);
    for await (const file of files) {
      signal?.throwIfAborted();
      if (others.has(file)) continue;
      const found = await kindOf(file, scratch);
      if (!found) continue;
      if ('reader' in found || !found.session) {
        others.set(file, found);
        continue;
      }
      const before = bySession.get(found.session);
      if (!before || before.size < found.size) bySession.set(found.session, found);
    }
  }
  return [...bySession.values(), ...others.values()];
}
async function* topFiles(root: string): AsyncGenerator<string> {
  // Resolved, as a walk's top is: what lies under it has its real path.
  const path = await realpath(resolve(root)).catch(() => null);
  const info = path && (await stat(path).catch(() => null));
  if (!path || !info) return;
  if (info.isFile()) yield path;
  if (!info.isDirectory()) return;
  // Files only: a link there is not followed, as nowhere in a walk.
  const items = await readdir(path, { withFileTypes: true }).catch(() => []);
  for (const item of items.filter((i) => i.isFile()).sort((a, b) => a.name.localeCompare(b.name)))
    yield join(path, item.name);
}
