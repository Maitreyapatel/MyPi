// OpenCode keeps its sessions in one SQLite database, as its code at v2.7.0 writes it (github.com/anomalyco/opencode).
// Current tables: `session_v2`, `session_message`, `session_part`. Older releases wrote `session`, `message` and `part`,
// which stay in the same file; a session copied from those into the new tables is read once.
import { copyFile, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { truncate } from '@mypi/shared';
import { firstLine, record, string, type SourceEntry } from '../../sources/types.js';
import type { Conversation, ConversationReader } from '../conversation.js';
import { head } from './json-array.js';

type Row = Record<string, unknown>;

/** OpenCode's data folder: `$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode`, on Linux and macOS alike. */
export const opencodeData = (env: NodeJS.ProcessEnv = process.env): string =>
  join(env.XDG_DATA_HOME || join(env.HOME || homedir(), '.local', 'share'), 'opencode');

const SQLITE = Buffer.from('SQLite format 3\0', 'latin1');
const READS = new Set(['read', 'glob', 'grep', 'list', 'webfetch', 'todoread', 'todowrite']);
// Which input field holds the file is not checked against OpenCode's tools: either is taken.
const EDITS = new Set(['edit', 'write', 'patch', 'multiedit', 'apply_patch']);
const PATCHED = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;

function condense(name: string, input: Row): string[] {
  if (name === 'bash') return [`$ ${truncate(string(input.command).replace(/\s+/g, ' '), 200)}`];
  if (EDITS.has(name)) {
    const path = string(input.filePath) || string(input.path);
    // A patch names its files inside, as Codex's do.
    const patched = path
      ? []
      : [...string(input.patchText).matchAll(PATCHED)].map((m) => m[1]!.trim()).slice(0, 10);
    return (patched.length ? patched : [path]).map((file) => `(edit ${file})`);
  }
  if (READS.has(name) || name.startsWith('mypi_') || name.startsWith('memory_')) return [];
  return [`(tool ${name})`];
}
/** The first line of a tool's error: a string, or an object with a message. */
function errorLine(error: unknown): string {
  if (typeof error === 'string') return firstLine(error);
  const value = record(error);
  const text = string(value.message) || string(record(value.data).message) || string(value.name);
  return firstLine(text || (error == null || typeof error === 'object' ? '' : String(error)));
}
/** OpenCode writes milliseconds; a number this small is seconds. */
const ms = (value: unknown): number | null => {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
  return n > 1e12 ? Math.round(n) : Math.round(n * 1000);
};
const json = (value: unknown): Row => {
  if (typeof value !== 'string') return record(value);
  try {
    return record(JSON.parse(value));
  } catch {
    return {};
  }
};
/**
 * A database with nothing beside it, opened as one that does not change: SQLite then writes nothing in its folder, not
 * even the shared memory file a read-only open makes. With a write log beside it, SQLite would read that too, and follow
 * a link to it: such a file is never opened in place.
 */
function fixed(path: string): DatabaseSync {
  const url = pathToFileURL(resolve(path));
  url.searchParams.set('immutable', '1');
  return new DatabaseSync(url, { readOnly: true });
}
/** What lies beside a database: its write log or journal, and whether each is a plain file. */
async function logsOf(path: string) {
  const found = await Promise.all(
    ['-wal', '-journal'].map(async (end) => ({
      end,
      info: await lstat(`${path}${end}`).catch(() => null),
    })),
  );
  return found.filter((f) => f.info !== null);
}
/**
 * OpenCode's database, to read it whole while leaving its folder as it was. Alone, it is read in place. With a write log
 * or a journal beside it (OpenCode is running, or this is a copy of a running one), the file and its log are copied to a
 * private folder, and the copy is read. A log that is no plain file (a link, a pipe, a folder) is not copied, nor
 * opened: a link leads out of the folder, a pipe never ends. Then the file is read alone.
 */
async function open(path: string, scratch: string | undefined) {
  const logs = await logsOf(path);
  if (!logs.length) return { db: fixed(path), done: async () => undefined };
  const plain = logs.every((f) => f.info!.isFile()) ? logs.map((f) => f.end) : [];
  if (scratch) await mkdir(scratch, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(scratch ?? tmpdir(), 'opencode-'));
  const done = () => rm(dir, { recursive: true, force: true });
  try {
    const copy = join(dir, 'copy.db');
    await copyFile(path, copy);
    for (const end of plain) await copyFile(`${path}${end}`, `${copy}${end}`);
    return { db: plain.length ? new DatabaseSync(copy) : fixed(copy), done };
  } catch (error) {
    await done();
    throw error;
  }
}
/** OpenCode names its database so: `opencode.db`, or `opencode-CHANNEL.db`. */
const OPENCODE_NAME = /^opencode(-[\w.-]+)?\.db$/i;
const tables = (db: DatabaseSync) =>
  new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Row[]).map((r) =>
      string(r.name),
    ),
  );
/** A column list that reads NULL for a column this table lacks: a release may have fewer. */
function columns(db: DatabaseSync, table: string, wanted: string[]): string {
  const have = new Set(
    (db.prepare(`PRAGMA table_info("${table}")`).all() as Row[]).map((r) => string(r.name)),
  );
  return wanted.map((name) => (have.has(name) ? `"${name}"` : `NULL AS "${name}"`)).join(', ');
}

/** Entries of one conversation, each id made unique. */
class Entries {
  list: SourceEntry[] = [];
  private ids = new Set<string>();
  add(id: string, at: number, kind: SourceEntry['kind'], text: string) {
    if (!text) return;
    let unique = id;
    for (let n = 1; this.ids.has(unique); n++) unique = `${id}-${n}`;
    this.ids.add(unique);
    this.list.push({ id: unique, at, kind, text });
  }
}

function conversation(path: string, session: Row, entries: Entries): Conversation {
  const directory = string(session.directory);
  const title = string(session.title);
  return {
    id: `opencode:${string(session.id)}`,
    agent: 'opencode',
    from: resolve(path),
    ...(title ? { title } : {}),
    ...(directory ? { cwd: directory } : {}),
    // A child session is a sub-agent's work; forks have no parent and are the person's own.
    ...(session.parent_id != null && session.parent_id !== '' ? { skip: true } : {}),
    started: ms(session.time_created) ?? entries.list[0]?.at ?? 0,
    entries: entries.list,
  };
}

/**
 * What a part or content item says, condensed as soon as it is read. A tool's output and the files it wrote can be
 * large, and are never kept. `added`: text OpenCode put there itself. Null: nothing to keep.
 */
type Item =
  | { type: 'text'; text: string; added: boolean }
  | { type: 'tool'; lines: string[]; error: string };
function itemOf(data: Row, legacy: boolean): Item | null {
  if (data.type === 'text')
    return {
      type: 'text',
      text: string(data.text).trim(),
      added: data.synthetic === true || data.ignored === true,
    };
  if (data.type !== 'tool') return null;
  const state = record(data.state);
  // Still being written, or waiting, when the session stopped: it never ran.
  if (state.status === (legacy ? 'pending' : 'streaming')) return null;
  return {
    type: 'tool',
    lines: condense(string(legacy ? data.tool : data.name), record(state.input)),
    error: state.status === 'error' ? errorLine(state.error) : '',
  };
}
function addItems(entries: Entries, at: number, items: { key: string; item: Item | null }[]) {
  for (const { key, item } of items)
    if (item?.type === 'text') entries.add(key, at, 'assistant', item.text);
    else if (item?.type === 'tool') {
      for (const line of item.lines) entries.add(key, at, 'tool', line);
      entries.add(`${key}:e`, at, 'error', item.error);
    }
}
/** The parts of a session by message, in the order the query gives. */
function partsOf(rows: Iterable<unknown>, legacy: boolean) {
  const parts = new Map<string, { ordinal: unknown; item: Item | null }[]>();
  for (const raw of rows) {
    const row = record(raw);
    const id = string(row.message_id);
    const part = { ordinal: row.ordinal, item: itemOf(json(row.data), legacy) };
    const list = parts.get(id);
    if (list) list.push(part);
    else parts.set(id, [part]);
  }
  return parts;
}
const ordinal = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

function readV2(db: DatabaseSync, path: string, session: Row, names: Set<string>): Conversation {
  const entries = new Entries();
  const parts = names.has('session_part')
    ? partsOf(
        db
          .prepare(
            `SELECT ${columns(db, 'session_part', ['message_id', 'ordinal', 'data'])} FROM session_part
             WHERE session_id = ? ORDER BY message_id, ordinal`,
          )
          .iterate(string(session.id)),
        false,
      )
    : new Map<string, { ordinal: unknown; item: Item | null }[]>();
  const messages = db
    .prepare(
      `SELECT ${columns(db, 'session_message', ['id', 'type', 'seq', 'time_created', 'data'])}
       FROM session_message WHERE session_id = ? ORDER BY seq, time_created, id`,
    )
    .iterate(string(session.id));
  let last = ms(session.time_created) ?? 0;
  for (const raw of messages) {
    const message = record(raw);
    const id = string(message.id);
    const data = json(message.data);
    const at = ms(message.time_created) ?? last;
    last = at;
    if (message.type === 'user') entries.add(id, at, 'user', string(data.text).trim());
    else if (message.type === 'compaction' && data.status === 'completed')
      entries.add(id, at, 'summary', string(data.summary).trim());
    else if (message.type === 'assistant') {
      // As OpenCode's own history reads it: the parts in order, then what the message holds itself.
      const own = parts.get(id) ?? [];
      addItems(entries, at, [
        ...own.map(({ ordinal: n, item }, k) => ({ key: `${id}:${ordinal(n) ?? k}`, item })),
        ...(Array.isArray(data.content) ? data.content : []).map((item, k) => ({
          key: `${id}:${own.length + k}`,
          item: itemOf(record(item), false),
        })),
      ]);
    }
  }
  return conversation(path, session, entries);
}
function readV1(db: DatabaseSync, path: string, session: Row): Conversation {
  const entries = new Entries();
  const parts = partsOf(
    db
      .prepare(
        `SELECT ${columns(db, 'part', ['message_id', 'time_created', 'id', 'data'])} FROM part
         WHERE session_id = ? ORDER BY time_created, id`,
      )
      .iterate(string(session.id)),
    true,
  );
  const messages = db
    .prepare(
      `SELECT ${columns(db, 'message', ['id', 'time_created', 'data'])} FROM message
       WHERE session_id = ? ORDER BY time_created, id`,
    )
    .iterate(string(session.id));
  let last = ms(session.time_created) ?? 0;
  for (const raw of messages) {
    const message = record(raw);
    const id = string(message.id);
    const data = json(message.data);
    const at = ms(message.time_created) ?? ms(record(data.time).created) ?? last;
    last = at;
    const own = (parts.get(id) ?? []).map(({ item }) => item);
    const text = (added: boolean) =>
      own
        .flatMap((item) => (item?.type === 'text' && (added || !item.added) ? [item.text] : []))
        .join('\n')
        .trim();
    // What the person typed: the text parts OpenCode did not add itself.
    if (data.role === 'user') entries.add(id, at, 'user', text(false));
    // The summary a compaction wrote (not checked against OpenCode's code).
    else if (data.role === 'assistant' && data.summary === true)
      entries.add(id, at, 'summary', text(true));
    else if (data.role === 'assistant')
      addItems(
        entries,
        at,
        own.map((item, k) => ({ key: `${id}:${k}`, item })),
      );
  }
  return conversation(path, session, entries);
}

export const opencodeReader: ConversationReader = {
  agent: 'opencode',
  /** An SQLite file with OpenCode's tables, whatever its name. The "next" format alone is not read. */
  async claims(path, scratch) {
    const start = await head(path, SQLITE.length).catch(() => null);
    if (!start?.equals(SQLITE)) return false;
    const ours = (db: DatabaseSync) => {
      const names = tables(db);
      return (
        (names.has('session_v2') && names.has('session_message')) ||
        (names.has('session') && names.has('message') && names.has('part'))
      );
    };
    const check = async (
      read: () => Promise<{ db: DatabaseSync; done: () => Promise<unknown> }>,
    ) => {
      const { db, done } = await read();
      try {
        return ours(db);
      } finally {
        db.close();
        await done();
      }
    };
    try {
      // In place first: opened so, SQLite reads neither a log beside it nor a link there.
      if (await check(async () => ({ db: fixed(path), done: async () => undefined }))) return true;
      // A new database of a running OpenCode may hold its tables in its write log alone: under OpenCode's own name,
      // it is looked at as a copy. Another program's database is left alone.
      return (await logsOf(path)).length > 0 && OPENCODE_NAME.test(basename(path))
        ? await check(() => open(path, scratch))
        : false;
    } catch {
      return false;
    }
  },
  async *read(path, skipped = { count: 0 }, scratch) {
    const { db, done } = await open(path, scratch);
    try {
      db.exec('PRAGMA busy_timeout=5000;');
      const names = tables(db);
      const seen = new Set<string>();
      const wanted = ['id', 'parent_id', 'directory', 'title', 'time_created'];
      const versions = [
        {
          table: 'session_v2',
          ok: names.has('session_message'),
          read: (session: Row) => readV2(db, path, session, names),
        },
        {
          table: 'session',
          ok: names.has('message') && names.has('part'),
          read: (session: Row) => readV1(db, path, session),
        },
      ];
      // The new tables first: a session the migration copied is then read from them alone.
      for (const { table, ok, read } of versions) {
        if (!names.has(table) || !ok) continue;
        const sessions = db
          .prepare(`SELECT ${columns(db, table, wanted)} FROM "${table}" ORDER BY time_created, id`)
          .all() as Row[];
        for (const session of sessions) {
          const id = string(session.id);
          if (!id || seen.has(id)) continue;
          seen.add(id);
          let found: Conversation;
          try {
            found = read(session);
          } catch {
            skipped.count++;
            continue;
          }
          yield found;
        }
      }
    } finally {
      db.close();
      await done();
    }
  },
};
