import { existsSync, statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  citedRefs,
  editedPath,
  isRunSession,
  localProjectId,
  noteCommands,
  pathWords,
  ranCommand,
  readJsonl,
  redact,
  truncate,
  type Agent,
} from '@mypi/shared';
import { transaction, type Db, type Row } from './db.js';
import { addEpisode, parseCompactionSummary } from './episodes.js';
import { cachedProjectIdentity, normalizeRemote, upsertProject } from './projects.js';
import { lastCheckBranch, recordCalls, recordResults } from './session-checks.js';
import { SOURCES, type SessionSource, type SourceAgent } from './sources/index.js';

export {
  CLAUDE_INJECTED,
  cleanClaudeText,
  messageText,
  previewHistory,
  SOURCES as SESSION_SOURCES,
  type HistoryPreview,
  type ParsedCall,
  type ParsedLine,
  type ParsedResult,
  type SessionSource,
  type SourceEntry,
} from './sources/index.js';
export interface IndexResult {
  files: number;
  messages: number;
  episodes: number;
  sessions: string[];
}
/** One agent's session folder to index, and the oldest change worth reading. */
export interface SourceRoot {
  agent: Agent;
  root: string;
  since: number;
}
/** Bytes read from one file per pass, so a huge transcript never stalls the daemon. */
const PASS_BYTES = 16 * 1024 * 1024;
function projectFor(db: Db, cwd: string | undefined, remote: string | undefined) {
  if (cwd && existsSync(cwd)) return upsertProject(db, cachedProjectIdentity(cwd));
  if (remote) {
    const normalized = normalizeRemote(remote);
    return upsertProject(db, {
      id: localProjectId(normalized),
      name: basename(normalized),
      root: null,
      remote: normalized,
    });
  }
  return cwd ? upsertProject(db, cachedProjectIdentity(cwd)) : null;
}
/**
 * Record which notes an answer cited ([m:ID]); citations boost future ranking.
 *
 * A research run (0.33) cites under its own session id, and by stricter rules: only a note one of
 * its own searches found, or (0.34) a team rule its lanes were given, and each note once for the
 * whole run. Its agents repeat themselves (an attempt, the lead's notebook, the report), and an id
 * nobody showed them counts for nothing.
 *
 * A paused session counts nothing (0.34): its citations are not kept, so no team gets them.
 */
export function recordCitations(db: Db, session: string, cited: string[]): number {
  if (sessionPaused(db, session)) return 0;
  const run = isRunSession(session);
  const ids = [
    ...new Set(cited.filter((ref) => ref.startsWith('m:')).map((ref) => Number(ref.slice(2)))),
  ]
    .filter((id) => Number.isInteger(id) && db.prepare('SELECT 1 FROM items WHERE id = ?').get(id))
    .filter(
      (id) =>
        !run ||
        ((servedBy(db, session, id) || givenIn(db, session, id)) && !citedBefore(db, session, id)),
    );
  if (!ids.length) return 0;
  const now = Date.now();
  // Cited apart from acted on (0.30), so a note's record can say which.
  for (const id of ids)
    db.prepare(
      'UPDATE items SET use_count = use_count + 1, cited = cited + 1, last_used = ? WHERE id = ?',
    ).run(now, id);
  // Credit the recall that showed the note (0.24), not just the session's latest one. A note the
  // agent found by searching is credited to that search's row (0.27), when the search was logged.
  for (const id of ids) {
    const row = servedBy(db, session, id);
    if (row) addRef(db, row, 'cited', `m:${id}`);
  }
  // A note given in this session (0.34: at an edit, with a prompt, in a lane) keeps when it was
  // first cited there. A lane's team rule has no recall row, so a run counts it once by this.
  const first = db.prepare(
    'UPDATE note_reach SET cited = ? WHERE session = ? AND item = ? AND cited IS NULL',
  );
  for (const id of ids) first.run(now, session, id);
  return ids.length;
}
/**
 * SQL: this `recalls` row logs a search the agent ran itself (0.27), not notes MyPi showed unasked.
 * A search row can take a citation. It never counts as shown unasked, as a brief or as acted on.
 */
export const SEARCH_ROW = `coalesce(json_extract(why, '$[0].via'), '') = 'search'`;
/**
 * The latest recall in this session that showed the note. A recall MyPi made unasked comes before
 * a search, so logging searches never moves a credit away from the row that had it.
 */
const servedBy = (db: Db, session: string, id: number) =>
  db
    .prepare(
      `SELECT id, cited, applied, at FROM recalls WHERE session = ?
       AND EXISTS (SELECT 1 FROM json_each(refs) WHERE value = ?)
       ORDER BY ${SEARCH_ROW}, id DESC LIMIT 1`,
    )
    .get(session, `m:${id}`) as Row | undefined;
/** The note was given to the agent of this session (0.34): a run's lane got it as a team rule. */
const givenIn = (db: Db, session: string, id: number) =>
  db.prepare('SELECT 1 FROM note_reach WHERE session = ? AND item = ?').get(session, id) !==
  undefined;
/** Some recall of this session already holds a citation of the note, or its reach row does. */
const citedBefore = (db: Db, session: string, id: number) =>
  db
    .prepare(
      `SELECT 1 FROM recalls WHERE session = ?
       AND EXISTS (SELECT 1 FROM json_each(cited) WHERE value = ?) LIMIT 1`,
    )
    .get(session, `m:${id}`) !== undefined ||
  db
    .prepare('SELECT 1 FROM note_reach WHERE session = ? AND item = ? AND cited IS NOT NULL')
    .get(session, id) !== undefined;
function addRef(db: Db, row: Row, column: 'cited' | 'applied', ref: string) {
  const list = JSON.parse(String(row[column] ?? '[]')) as string[];
  if (list.includes(ref)) return;
  db.prepare(`UPDATE recalls SET ${column} = ? WHERE id = ?`).run(
    JSON.stringify([...list, ref]),
    row.id as number,
  );
}
/**
 * Notes the agent acted on (0.24): a later shell command runs a command the note names, or an edit
 * touches a file it names. Agents other than Pi rarely cite, so this is how recall learns what
 * helped them. Each note counts once per session. Only notes MyPi showed unasked: acting on a note
 * adds to its use count, which ranking reads, and a search (0.27) must not change ranking.
 */
export function recordApplied(db: Db, session: string, tools: { at: number; text: string }[]) {
  const recalls = db
    .prepare(
      `SELECT id, at, refs, applied FROM recalls WHERE session = ? AND NOT ${SEARCH_ROW} ORDER BY id`,
    )
    .all(session) as Row[];
  if (!recalls.length || !tools.length) return 0;
  const done = new Set(recalls.flatMap((r) => JSON.parse(String(r.applied ?? '[]')) as string[]));
  const firstShown = new Map<number, number>();
  for (const r of recalls)
    for (const ref of JSON.parse(String(r.refs)) as string[])
      if (ref.startsWith('m:') && !firstShown.has(Number(ref.slice(2))))
        firstShown.set(Number(ref.slice(2)), Number(r.at));
  let applied = 0;
  for (const [id, shownAt] of firstShown) {
    if (done.has(`m:${id}`)) continue;
    const item = db.prepare('SELECT text, type FROM items WHERE id = ?').get(id) as Row | undefined;
    if (!item) continue;
    const commands = noteCommands(String(item.text), String(item.type));
    const paths = pathWords(String(item.text));
    if (!commands.length && !paths.length) continue;
    const hit = tools.find((t) => {
      if (t.at < shownAt) return false;
      if (t.text.startsWith('$ ')) return ranCommand(t.text.slice(2), commands);
      const edit = /^\(edit (.+)\)$/.exec(t.text)?.[1];
      return !!edit && editedPath(edit, paths);
    });
    if (!hit) continue;
    const row = servedBy(db, session, id);
    if (row) addRef(db, row, 'applied', `m:${id}`);
    db.prepare(
      `UPDATE items SET use_count = use_count + 1, applied = applied + 1,
         last_used = max(coalesce(last_used, 0), ?) WHERE id = ?`,
    ).run(hit.at, id);
    applied++;
  }
  return applied;
}
/**
 * Index session files incrementally: what people and agents said goes into the archive, compaction
 * summaries into episodes. Pi, Claude Code and Codex files all go through their source's parser.
 */
export async function indexSessions(
  db: Db,
  roots: SourceRoot[],
  passBytes = PASS_BYTES,
): Promise<IndexResult> {
  const result: IndexResult = { files: 0, messages: 0, episodes: 0, sessions: [] };
  for (const { agent, root, since } of roots) {
    const source = SOURCES[agent];
    for (const file of await source.files(root, since))
      await indexPass(db, source, file, passBytes, result);
  }
  return result;
}
/** One pass over the next part of a file. Whether it read anything. */
async function indexPass(
  db: Db,
  source: SessionSource,
  file: string,
  passBytes: number,
  result: IndexResult,
): Promise<boolean> {
  const known = db.prepare('SELECT * FROM sessions WHERE file = ?').get(file) as Row | undefined;
  const size = (await stat(file).catch(() => null))?.size;
  if (size === undefined || (known && Number(known.indexed_offset) === size)) return false;
  const read = await readJsonl(file, known ? Number(known.indexed_offset) : 0, passBytes);
  if (!read.lines.length && !read.reset && read.offset === Number(known?.indexed_offset ?? -1))
    return false;
  result.files++;
  transaction(db, () => indexLines(db, source, file, known, read.lines, read.offset, result));
  return true;
}
/** Index a whole file, of any age, in passes (an import, 0.40). */
export async function indexWhole(
  db: Db,
  agent: SourceAgent,
  file: string,
  passBytes = PASS_BYTES,
): Promise<IndexResult> {
  const result: IndexResult = { files: 0, messages: 0, episodes: 0, sessions: [] };
  const before = () =>
    Number(
      (
        db.prepare('SELECT indexed_offset FROM sessions WHERE file = ?').get(file) as
          | Row
          | undefined
      )?.indexed_offset ?? -1,
    );
  for (let at = before(); await indexPass(db, SOURCES[agent], file, passBytes, result); ) {
    const now = before();
    // A pass that moved nothing (a line too long for one pass, or a file without a session) ends it.
    if (now <= at) break;
    at = now;
  }
  result.files = result.files ? 1 : 0;
  return result;
}
function indexLines(
  db: Db,
  source: SessionSource,
  file: string,
  known: Row | undefined,
  lines: { value: unknown; end: number }[],
  offset: number,
  result: IndexResult,
) {
  let session = (known?.id as string | undefined) ?? source.sessionOf?.(file) ?? null;
  let exists = Boolean(known);
  let project = (known?.project as string | null | undefined) ?? null;
  let paused = Boolean(known?.paused) || Boolean(known?.forgotten);
  let lastActivity = Number(known?.last_activity ?? 0);
  // Where the session's commands run (0.33): the folder and branch its lines last named.
  let cwd = (known?.cwd as string | null | undefined) ?? null;
  let branch: string | null | undefined;
  const cited: string[] = [];
  const tools: { at: number; text: string }[] = [];
  const ensure = (cwd?: string, remote?: string, at = Date.now(), skip = false) => {
    if (!session || (exists && (project || !(cwd || remote)))) return;
    project = project ?? projectFor(db, cwd, remote);
    db.prepare(
      `INSERT INTO sessions(id, file, project, cwd, started, last_activity, agent, paused) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET file = excluded.file, project = coalesce(sessions.project, excluded.project),
         cwd = coalesce(sessions.cwd, excluded.cwd)`,
    ).run(session, file, project, cwd ?? null, at, at, source.agent, skip ? 1 : 0);
    exists = true;
    paused ||= skip;
  };
  for (const line of lines) {
    const parsed = source.parse(line.value);
    if (parsed.session) {
      session = parsed.session;
      ensure(parsed.cwd, parsed.remote, parsed.at ?? parsed.entries?.[0]?.at, parsed.skip);
    } else if (parsed.cwd || parsed.entries?.length)
      ensure(parsed.cwd, parsed.remote, parsed.entries?.[0]?.at);
    if (parsed.cwd) cwd = parsed.cwd;
    if (parsed.branch) branch = parsed.branch;
    if (!session || !exists) continue;
    // Each shell command and edit, and how it ended (0.33). A paused session records nothing.
    if (!paused && parsed.calls?.length) {
      branch ??= lastCheckBranch(db, session);
      recordCalls(db, session, parsed.calls, { cwd, branch });
    }
    if (!paused && parsed.results?.length) recordResults(db, session, parsed.results);
    for (const entry of parsed.entries ?? []) {
      lastActivity = Math.max(lastActivity, entry.at);
      if (entry.kind === 'summary') {
        if (
          addEpisode(db, {
            project,
            session,
            source: 'compaction',
            ended: entry.at,
            summary: entry.text,
            ...parseCompactionSummary(entry.text),
          })
        )
          result.episodes++;
        continue;
      }
      if (!paused && entry.kind === 'tool') tools.push({ at: entry.at, text: entry.text });
      if (paused || (entry.kind !== 'user' && entry.kind !== 'assistant')) continue;
      // Pi reports citations itself when a reply ends; other agents' are read from their transcript.
      if (entry.kind === 'assistant' && source.agent !== 'pi') cited.push(...citedRefs(entry.text));
      const inserted = db
        .prepare(
          'INSERT OR IGNORE INTO archive(session, entry, role, at, text) VALUES (?, ?, ?, ?, ?)',
        )
        .run(session, entry.id, entry.kind, entry.at, truncate(redact(entry.text), 12000));
      result.messages += Number(inserted.changes);
    }
  }
  if (!session || !exists) return;
  db.prepare('UPDATE sessions SET indexed_offset = ?, last_activity = ? WHERE id = ?').run(
    offset,
    lastActivity || null,
    session,
  );
  if (cited.length) recordCitations(db, session, cited);
  if (tools.length) recordApplied(db, session, tools);
  if (!result.sessions.includes(session)) result.sessions.push(session);
}
export interface Delta {
  session: string;
  project: string | null;
  cwd: string | null;
  lastEntry: string | null;
  transcript: string;
  userTurns: number;
  /** When its first turn was, by the transcript. Left out when that says nothing. */
  began?: number;
  /** When the window's last turn was, by the transcript. */
  ended?: number;
  /** Byte offset after the last line this window covers. */
  endOffset: number;
  /** More of the session is waiting after this window. */
  more: boolean;
}
/** Where learning stopped in a session file; old rows only know the last entry id, once. */
async function extractedOffset(db: Db, row: Row, source: SessionSource): Promise<number> {
  if (row.extracted_offset !== null && row.extracted_offset !== undefined)
    return Number(row.extracted_offset);
  const after = (row.extracted_entry as string | null) ?? null;
  if (after === null) return 0;
  // Before 0.12 learning remembered an entry id; find the line after it.
  let offset = 0;
  for (;;) {
    const read = await readJsonl(String(row.file), offset, PASS_BYTES);
    for (const line of read.lines)
      if (
        source
          .parse(line.value)
          .entries?.some((e) => e.id === after || e.id.startsWith(`${after}:`))
      ) {
        db.prepare('UPDATE sessions SET extracted_offset = ? WHERE id = ?').run(
          line.end,
          row.id as string,
        );
        return line.end;
      }
    if (read.offset === offset || read.offset >= Number(row.indexed_offset)) break;
    offset = read.offset;
  }
  // Not found: treat everything indexed so far as learned, as before.
  const done = Number(row.indexed_offset);
  db.prepare('UPDATE sessions SET extracted_offset = ? WHERE id = ?').run(done, row.id as string);
  return done;
}
/**
 * What the person typed in a session up to now, the last part of a long one. Nothing when nobody may read it, or
 * its transcript is not here.
 */
export async function typedIn(db: Db, sessionId: string, maxChars = 400_000): Promise<string[]> {
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as Row | undefined;
  if (!row || row.paused || row.forgotten || !existsSync(String(row.file))) return [];
  const source = SOURCES[String(row.agent ?? 'pi') in SOURCES ? (row.agent as SourceAgent) : 'pi'];
  // To the end of the file: what was typed a moment ago is not indexed yet.
  const { size } = statSync(String(row.file));
  const read = await readJsonl(String(row.file), Math.max(0, size - PASS_BYTES), PASS_BYTES);
  const typed: string[] = [];
  let chars = 0;
  for (const line of read.lines.reverse()) {
    for (const entry of source.parse(line.value).entries ?? [])
      if (entry.kind === 'user') chars += typed.push(entry.text) && entry.text.length;
    if (chars >= maxChars) break;
  }
  return typed;
}
/**
 * The next part of a session that learning has not seen, condensed for the extractor: about
 * `maxChars` of transcript, ending at a turn boundary, so a long session is learned in windows.
 */
export async function sessionWindow(
  db: Db,
  sessionId: string,
  maxChars = 80_000,
  /** Read from here instead of where learning stopped (`memory eval --learning`). */
  start?: number,
): Promise<Delta | undefined> {
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as Row | undefined;
  if (!row || row.paused || row.forgotten) return undefined;
  const source = SOURCES[String(row.agent ?? 'pi') in SOURCES ? (row.agent as SourceAgent) : 'pi'];
  const indexed = Number(row.indexed_offset);
  // The transcript is gone (deleted or archived by its agent): nothing more to learn from it.
  if (!existsSync(String(row.file))) {
    markExtracted(db, sessionId, null, indexed);
    return undefined;
  }
  const from = start ?? (await extractedOffset(db, row, source));
  if (from >= indexed) return undefined;
  const read = await readJsonl(String(row.file), from, Math.min(PASS_BYTES, indexed - from));
  const lines: string[] = [];
  let chars = 0;
  let userTurns = 0;
  let lastEntry: string | null = null;
  let endOffset = from;
  let stopped = false;
  let began: number | undefined;
  let ended: number | undefined;
  for (const line of read.lines) {
    const entries = source.parse(line.value).entries ?? [];
    if (chars >= maxChars && userTurns > 0 && entries.some((e) => e.kind === 'user')) {
      stopped = true;
      break;
    }
    for (const entry of entries) {
      lastEntry = entry.id;
      const text =
        entry.kind === 'user'
          ? `user: ${truncate(entry.text, 2000)}`
          : entry.kind === 'assistant'
            ? `assistant: ${truncate(entry.text, 800)}`
            : entry.kind === 'tool'
              ? entry.text
              : entry.kind === 'error'
                ? `  error: ${truncate(entry.text, 200)}`
                : null;
      if (!text) continue;
      if (entry.at > 0) {
        began ??= entry.at;
        ended = Math.max(ended ?? 0, entry.at);
      }
      if (entry.kind === 'user') userTurns++;
      lines.push(text);
      chars += text.length + 1;
    }
    endOffset = line.end;
  }
  if (endOffset === from) return undefined;
  let transcript = redact(lines.join('\n'));
  // One turn can still be huge (a pasted log); keep the window's end, where the outcome is.
  if (transcript.length > maxChars * 1.5)
    transcript = `…\n${transcript.slice(transcript.length - maxChars)}`;
  return {
    session: sessionId,
    project: (row.project as string | null) ?? null,
    cwd: (row.cwd as string | null) ?? null,
    lastEntry,
    transcript,
    userTurns,
    ...(began === undefined ? {} : { began }),
    ...(ended === undefined ? {} : { ended }),
    endOffset,
    more: stopped || endOffset < indexed,
  };
}
/** Learning has seen the session up to `offset`. */
export function markExtracted(db: Db, session: string, entry: string | null, offset: number) {
  db.prepare(
    'UPDATE sessions SET extracted_entry = coalesce(?, extracted_entry), extracted_offset = ?, extracted_at = ? WHERE id = ?',
  ).run(entry, offset, Date.now(), session);
}
/** Whether a session keeps nothing: the person paused learning from it, or forgot it. */
export const sessionPaused = (db: Db, session: string): boolean =>
  db
    .prepare('SELECT 1 FROM sessions WHERE id = ? AND (paused = 1 OR forgotten = 1)')
    .get(session) !== undefined;
export function setSessionFlags(db: Db, session: string, flags: { paused?: boolean }) {
  if (flags.paused !== undefined)
    db.prepare('UPDATE sessions SET paused = ? WHERE id = ?').run(flags.paused ? 1 : 0, session);
}
