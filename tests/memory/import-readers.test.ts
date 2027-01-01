import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, readlink, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  Conversation,
  ConversationReader,
} from '../../packages/memory/src/import/conversation.js';
import {
  READERS,
  chatgptReader,
  claudeAiReader,
  opencodeData,
  opencodeReader,
  readJsonArray,
} from '../../packages/memory/src/import/readers/index.js';
import { copyPlain } from '../../packages/memory/src/import/plain.js';
import { readJsonl } from '@mypi/shared';
import { tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
beforeEach(async () => {
  dir = await tempDir();
});
afterEach(async () => {
  await dir.cleanup();
});

/** A made-up moment, in milliseconds. */
const T = 1_700_000_000_000;
async function readAll(reader: ConversationReader, path: string, scratch?: string) {
  const skipped = { count: 0 };
  const found: Conversation[] = [];
  for await (const conversation of reader.read(path, skipped, scratch)) found.push(conversation);
  return { found, skipped: skipped.count };
}
const lines = (conversation: Conversation | undefined) =>
  (conversation?.entries ?? []).map((e) => `${e.kind}: ${e.text}`);
const uniqueIds = (conversation: Conversation) =>
  new Set(conversation.entries.map((e) => e.id)).size === conversation.entries.length;
const claimedBy = async (path: string) =>
  (await Promise.all(READERS.map(async (r) => ((await r.claims(path)) ? r.agent : null)))).filter(
    Boolean,
  );

describe('OpenCode', () => {
  const V2 = `
    CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL);
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, fork_session_id TEXT,
      directory TEXT, title TEXT, version TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER,
      time_created INTEGER, data TEXT);
    CREATE TABLE session_part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, ordinal INTEGER,
      type TEXT, call_id TEXT, data TEXT);`;
  const V1 = `
    CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT, title TEXT,
      time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER,
      data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER,
      time_updated INTEGER, data TEXT);`;
  function insert(db: DatabaseSync, table: string, row: Record<string, unknown>) {
    const keys = Object.keys(row);
    const values = keys.map((k) => {
      const v = row[k];
      return v !== null && typeof v === 'object'
        ? JSON.stringify(v)
        : (v as string | number | null);
    });
    db.prepare(
      `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
    ).run(...values);
  }
  /** OpenCode's database; `running`: a connection that stays open, so what was written may stay in its write log. */
  function database(
    path: string,
    schema: string,
    fill: (db: DatabaseSync) => void = () => {},
    running?: DatabaseSync,
  ) {
    const db = running ?? new DatabaseSync(path);
    db.exec('PRAGMA journal_mode=WAL;');
    db.exec(schema);
    fill(db);
    if (!running) db.close();
  }
  const tool = (name: string, state: Record<string, unknown>) => ({
    type: 'tool',
    id: `call_${name}`,
    name,
    state,
  });
  const legacyTool = (name: string, state: Record<string, unknown>) => ({
    type: 'tool',
    callID: `call_${name}`,
    tool: name,
    state,
  });

  function fillCurrent(db: DatabaseSync) {
    insert(db, 'project', { id: 'prj_web', worktree: '/work/acme/web' });
    const session = (id: string, extra: Record<string, unknown>) =>
      insert(db, 'session_v2', {
        id,
        project_id: 'prj_web',
        directory: '/work/acme/web',
        version: '2.7.0',
        ...extra,
      });
    session('ses_web', { title: 'Fix the login form', time_created: T, parent_id: null });
    session('ses_child', {
      title: 'Look for the form',
      time_created: T + 500,
      parent_id: 'ses_web',
    });
    // A fork has no parent: it is the person's own. Its time is in seconds.
    session('ses_fork', {
      title: 'Try another fix',
      time_created: T / 1000 + 9,
      fork_session_id: 'ses_web',
    });
    const message = (id: string, seq: number, type: string, data: unknown, session = 'ses_web') =>
      insert(db, 'session_message', {
        id,
        session_id: session,
        type,
        seq,
        time_created: T + seq,
        data,
      });
    // Written out of order: `seq` orders them.
    message('msg_5', 5, 'compaction', { status: 'completed', summary: 'We fixed the login form.' });
    message('msg_1', 1, 'user', { text: 'Ann here: the login form drops the email' });
    message('msg_2', 2, 'assistant', {
      content: [{ type: 'text', text: 'Fixed: the field had no name.' }],
    });
    message('msg_3', 3, 'synthetic', { text: 'The user attached form.ts' });
    message('msg_4', 4, 'shell', { command: 'ls' });
    message('msg_6', 6, 'compaction', { status: 'running', summary: 'half a summary' });
    message('msg_7', 7, 'system', { text: 'You are OpenCode' });
    message('msg_8', 8, 'model-switched', { model: 'x' });
    message('msg_9', 9, 'assistant', {});
    message('msg_c1', 1, 'user', { text: 'Find where the form is built' }, 'ses_child');
    message('msg_f1', 1, 'user', { text: 'Ben: try a controlled input instead' }, 'ses_fork');
    const part = (message: string, ordinal: number, data: Record<string, unknown>) =>
      insert(db, 'session_part', {
        id: `prt_${message}_${ordinal}`,
        message_id: message,
        session_id: 'ses_web',
        ordinal,
        type: String(data.type),
        call_id: null,
        data,
      });
    // Written out of order: `ordinal` orders them.
    part(
      'msg_2',
      2,
      tool('bash', {
        status: 'completed',
        input: { command: 'pnpm   test\n  --run' },
        content: [{ type: 'text', text: 'SECRET OUTPUT 1' }],
      }),
    );
    part('msg_2', 0, { type: 'reasoning', text: 'PRIVATE REASONING' });
    part('msg_2', 1, { type: 'text', text: 'Looking at the form.' });
    part(
      'msg_2',
      3,
      tool('read', {
        status: 'completed',
        input: { filePath: '/work/acme/web/src/form.ts' },
        content: 'SECRET FILE',
      }),
    );
    part('msg_2', 4, tool('mypi_memory_search', { status: 'completed', input: { query: 'form' } }));
    part(
      'msg_2',
      5,
      tool('edit', { status: 'completed', input: { filePath: '/work/acme/web/src/form.ts' } }),
    );
    part(
      'msg_2',
      6,
      tool('bash', {
        status: 'error',
        input: { command: 'pnpm lint' },
        error: { message: 'Lint failed in form.ts\nat line 3' },
      }),
    );
    part('msg_2', 7, tool('bash', { status: 'streaming', input: '{"comm' }));
    part('msg_2', 8, tool('write', { status: 'completed', input: { path: 'src/new.ts' } }));
    part(
      'msg_2',
      9,
      tool('patch', {
        status: 'completed',
        input: {
          patchText:
            '*** Begin Patch\n*** Update File: src/a.ts\n@@\n*** Add File: src/b.ts\n*** End Patch',
        },
      }),
    );
    part('msg_2', 10, tool('task', { status: 'running', input: { prompt: 'look around' } }));
    part(
      'msg_2',
      11,
      tool('glob', { status: 'error', input: { pattern: '*.x' }, error: 'No files found' }),
    );
  }
  function fillLegacy(db: DatabaseSync) {
    const session = (id: string, extra: Record<string, unknown>) =>
      insert(db, 'session', { id, project_id: 'prj_api', ...extra });
    // Copied into the new tables by OpenCode's migration: read once, from there.
    session('ses_web', { directory: '/work/acme/web', title: 'Old copy', time_created: T });
    session('ses_api', {
      directory: '/work/acme/api',
      title: 'Add rate limits',
      time_created: T + 5000,
    });
    const message = (id: string, session: string, at: number, data: Record<string, unknown>) =>
      insert(db, 'message', { id, session_id: session, time_created: at, data });
    message('msg_old', 'ses_web', T, { role: 'user', time: { created: T } });
    message('msg_a2', 'ses_api', T + 7000, { role: 'assistant', summary: true });
    message('msg_u1', 'ses_api', T + 5000, { role: 'user', time: { created: T + 5000 } });
    message('msg_a1', 'ses_api', T + 6000, { role: 'assistant' });
    const part = (id: string, message: string, at: number, data: Record<string, unknown>) =>
      insert(db, 'part', {
        id,
        message_id: message,
        session_id: message === 'msg_old' ? 'ses_web' : 'ses_api',
        time_created: at,
        data,
      });
    part('prt_old', 'msg_old', T, { type: 'text', text: 'the old copy of the first message' });
    part('prt_u1', 'msg_u1', T + 5000, { type: 'text', text: 'Ben: add a rate limit to /login' });
    part('prt_u2', 'msg_u1', T + 5001, {
      type: 'text',
      text: 'Called the Read tool',
      synthetic: true,
    });
    part('prt_u3', 'msg_u1', T + 5002, { type: 'text', text: 'left out', ignored: true });
    part('prt_u4', 'msg_u1', T + 5003, { type: 'file', filename: 'limit.ts' });
    // Same time: the id orders them.
    part(
      'prt_b2',
      'msg_a1',
      T + 6001,
      legacyTool('bash', {
        status: 'completed',
        input: { command: 'curl -s localhost:3000' },
        output: 'SECRET OUTPUT 2',
      }),
    );
    part('prt_b1', 'msg_a1', T + 6001, { type: 'text', text: 'Adding middleware.' });
    part('prt_b0', 'msg_a1', T + 6000, { type: 'step-start' });
    part('prt_b3', 'msg_a1', T + 6002, { type: 'reasoning', text: 'PRIVATE REASONING' });
    part(
      'prt_b4',
      'msg_a1',
      T + 6003,
      legacyTool('edit', {
        status: 'completed',
        input: { filePath: '/work/acme/api/src/limit.ts' },
      }),
    );
    part(
      'prt_b5',
      'msg_a1',
      T + 6004,
      legacyTool('grep', { status: 'completed', input: { pattern: 'x' }, output: 'SECRET' }),
    );
    part(
      'prt_b6',
      'msg_a1',
      T + 6005,
      legacyTool('bash', {
        status: 'error',
        input: { command: 'pnpm test' },
        error: 'Error: 2 tests failed\n  at limit.test.ts',
      }),
    );
    part('prt_b7', 'msg_a1', T + 6006, legacyTool('bash', { status: 'pending', input: {} }));
    part('prt_b8', 'msg_a1', T + 6007, { type: 'step-finish', cost: 0 });
    part('prt_b9', 'msg_a1', T + 6008, { type: 'patch', files: ['src/limit.ts'] });
    part('prt_c1', 'msg_a2', T + 7000, { type: 'text', text: 'Summary: a rate limit on /login.' });
  }

  test('reads the current tables, then the old ones, each session once; never what a tool printed', async () => {
    const path = join(dir.path, 'opencode.db');
    database(path, V2 + V1, (db) => {
      fillCurrent(db);
      fillLegacy(db);
    });
    const before = createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
    expect(await opencodeReader.claims(path)).toBe(true);
    const { found, skipped } = await readAll(opencodeReader, path);
    expect(skipped).toBe(0);
    const byId = new Map(found.map((c) => [c.id, c]));
    expect(found.map((c) => c.id).sort()).toEqual([
      'opencode:ses_api',
      'opencode:ses_child',
      'opencode:ses_fork',
      'opencode:ses_web',
    ]);
    // The old tables come after the new ones.
    expect(found.at(-1)!.id).toBe('opencode:ses_api');
    const [web, child, fork, api] = ['ses_web', 'ses_child', 'ses_fork', 'ses_api'].map((id) =>
      byId.get(`opencode:${id}`),
    );
    expect(web).toMatchObject({
      agent: 'opencode',
      from: path,
      title: 'Fix the login form',
      cwd: '/work/acme/web',
      started: T,
    });
    expect(web!.skip).toBeUndefined();
    expect(web!.remote).toBeUndefined();
    expect(lines(web)).toEqual([
      'user: Ann here: the login form drops the email',
      'assistant: Looking at the form.',
      'tool: $ pnpm test --run',
      'tool: (edit /work/acme/web/src/form.ts)',
      'tool: $ pnpm lint',
      'error: Lint failed in form.ts',
      'tool: (edit src/new.ts)',
      'tool: (edit src/a.ts)',
      'tool: (edit src/b.ts)',
      'tool: (tool task)',
      'error: No files found',
      'assistant: Fixed: the field had no name.',
      'summary: We fixed the login form.',
    ]);
    expect(web!.entries[0]).toMatchObject({ id: 'msg_1', at: T + 1 });
    expect(web!.entries[1]!.id).toBe('msg_2:1');
    expect(child).toMatchObject({ skip: true, title: 'Look for the form' });
    expect(lines(child)).toEqual(['user: Find where the form is built']);
    expect(fork!.skip).toBeUndefined();
    expect(fork!.started).toBe(T + 9000);
    expect(api).toMatchObject({
      title: 'Add rate limits',
      cwd: '/work/acme/api',
      started: T + 5000,
    });
    expect(lines(api)).toEqual([
      'user: Ben: add a rate limit to /login',
      'assistant: Adding middleware.',
      'tool: $ curl -s localhost:3000',
      'tool: (edit /work/acme/api/src/limit.ts)',
      'tool: $ pnpm test',
      'error: Error: 2 tests failed',
      'summary: Summary: a rate limit on /login.',
    ]);
    for (const conversation of found) expect(uniqueIds(conversation)).toBe(true);
    const all = JSON.stringify(found);
    expect(all).not.toMatch(/SECRET|PRIVATE|old copy|synthetic|half a summary|Called the Read/);
    // Read only: the database is as it was.
    expect(
      createHash('sha256')
        .update(await readFile(path))
        .digest('hex'),
    ).toBe(before);
  });

  test('is told by its tables, not its name', async () => {
    const current = join(dir.path, 'opencode-beta.db');
    database(current, V2);
    const legacy = join(dir.path, 'store.sqlite');
    database(legacy, V1, fillLegacy);
    // OpenCode's "next" database, a migration source: not read.
    const next = join(dir.path, 'opencode-next.db');
    database(next, `CREATE TABLE session (id TEXT); CREATE TABLE session_message (id TEXT);`);
    const other = join(dir.path, 'memory.db');
    database(other, `CREATE TABLE items (id TEXT); CREATE TABLE sessions (id TEXT);`);
    const fake = join(dir.path, 'opencode.db');
    await writeFile(fake, 'not a database at all, just text');
    expect(await opencodeReader.claims(current)).toBe(true);
    expect(await opencodeReader.claims(legacy)).toBe(true);
    expect(await opencodeReader.claims(next)).toBe(false);
    expect(await opencodeReader.claims(other)).toBe(false);
    expect(await opencodeReader.claims(fake)).toBe(false);
    expect(await opencodeReader.claims(join(dir.path, 'missing.db'))).toBe(false);
    expect(await claimedBy(legacy)).toEqual(['opencode']);
    expect((await readAll(opencodeReader, current)).found).toEqual([]);
    const { found } = await readAll(opencodeReader, legacy);
    expect(found.map((c) => c.id)).toEqual(['opencode:ses_web', 'opencode:ses_api']);
    expect(lines(found[0])).toEqual(['user: the old copy of the first message']);
  });

  test('the database is closed when done, also when the reading stops early', async () => {
    const path = join(dir.path, 'opencode.db');
    database(path, V2, fillCurrent);
    // Which open files of this process are the database: Linux says so in /proc.
    const open = async () => {
      const fds = await readdir('/proc/self/fd').catch(() => null);
      if (!fds) return null;
      const targets = await Promise.all(
        fds.map((fd) => readlink(`/proc/self/fd/${fd}`).catch(() => '')),
      );
      // The file itself, or the copy that is read (the reader reads a copy).
      return targets.filter((t) => t === path || /opencode-[^/]+\/copy\.db$/.test(t)).length;
    };
    const none = await open();
    expect(await opencodeReader.claims(path)).toBe(true);
    expect(await open()).toBe(none);
    for await (const conversation of opencodeReader.read(path)) {
      expect(conversation.id).toMatch(/^opencode:/);
      if (none !== null) expect(await open()).toBeGreaterThan(0);
      break;
    }
    expect(await open()).toBe(none);
    await readAll(opencodeReader, path);
    expect(await open()).toBe(none);
  });

  test('leaves nothing beside OpenCode’s database, and reads what OpenCode is writing', async () => {
    const path = join(dir.path, 'opencode.db');
    database(path, V2, fillCurrent);
    const before = (await readdir(dir.path)).sort();
    expect(before).toEqual(['opencode.db']);
    expect(await opencodeReader.claims(path)).toBe(true);
    const quiet = (await readAll(opencodeReader, path)).found.map((c) => c.id);
    expect(quiet.length).toBeGreaterThan(0);
    expect((await readdir(dir.path)).sort()).toEqual(before);
    // OpenCode is running: its write log holds a session the database file does not have yet.
    const running = new DatabaseSync(path);
    running.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
    insert(running, 'session_v2', { id: 'ses_new', directory: '/work/acme/web', time_created: T });
    insert(running, 'session_message', {
      id: 'msg_new',
      session_id: 'ses_new',
      type: 'user',
      seq: 1,
      time_created: T,
      data: { text: 'Ann asks for the release notes' },
    });
    try {
      const during = (await readdir(dir.path)).sort();
      expect(during).toEqual(['opencode.db', 'opencode.db-shm', 'opencode.db-wal']);
      expect(await opencodeReader.claims(path)).toBe(true);
      const { found } = await readAll(opencodeReader, path);
      expect(found.map((c) => c.id).sort()).toEqual([...quiet, 'opencode:ses_new'].sort());
      expect(lines(found.find((c) => c.id === 'opencode:ses_new'))).toEqual([
        'user: Ann asks for the release notes',
      ]);
      expect((await readdir(dir.path)).sort()).toEqual(during);
      // Not one byte changes either: OpenCode's shared memory file included (review of 0.40, F1).
      const bytes = await snapshot(dir.path);
      await readAll(opencodeReader, path);
      expect(await snapshot(dir.path)).toEqual(bytes);
      // A backup of a running OpenCode: the database and its write log, no shared memory file.
      const backup = join(dir.path, 'backup');
      await mkdir(backup);
      await copyFile(path, join(backup, 'opencode.db'));
      await copyFile(`${path}-wal`, join(backup, 'opencode.db-wal'));
      const copied = await snapshot(backup);
      expect(await opencodeReader.claims(join(backup, 'opencode.db'))).toBe(true);
      const fromBackup = await readAll(opencodeReader, join(backup, 'opencode.db'));
      expect(fromBackup.found.map((c) => c.id)).toContain('opencode:ses_new');
      expect(await snapshot(backup)).toEqual(copied);
    } finally {
      running.close();
    }
    // Another program's database with a write log, in a folder the person names: looked at, left as it was.
    const other = join(dir.path, 'other');
    await mkdir(other);
    const notes = new DatabaseSync(join(other, 'notes.db'));
    notes.exec(
      'PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE note(text); INSERT INTO note VALUES (1);',
    );
    const elsewhere = join(dir.path, 'elsewhere');
    await mkdir(elsewhere);
    await copyFile(join(other, 'notes.db'), join(elsewhere, 'notes.db'));
    await copyFile(join(other, 'notes.db-wal'), join(elsewhere, 'notes.db-wal'));
    notes.close();
    const theirs = await snapshot(elsewhere);
    expect(await opencodeReader.claims(join(elsewhere, 'notes.db'))).toBe(false);
    expect(await snapshot(elsewhere)).toEqual(theirs);
    // A new OpenCode, running: its tables are in the write log alone, and still it is known.
    const fresh = join(dir.path, 'fresh');
    await mkdir(fresh);
    const starting = new DatabaseSync(join(fresh, 'opencode.db'));
    starting.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
    database(join(fresh, 'opencode.db'), V2, fillCurrent, starting);
    try {
      const justMade = await snapshot(fresh);
      expect(await opencodeReader.claims(join(fresh, 'opencode.db'))).toBe(true);
      expect(
        (await readAll(opencodeReader, join(fresh, 'opencode.db'))).found.length,
      ).toBeGreaterThan(0);
      expect(await snapshot(fresh)).toEqual(justMade);
    } finally {
      starting.close();
    }
  });

  test('a write log that is no plain file is not followed, and one that cannot be read stops nothing (review of 0.40, R1 to R3)', async () => {
    // Made while OpenCode runs: the file, and a log holding one more session.
    const made = join(dir.path, 'made');
    await mkdir(made);
    const path = join(made, 'opencode.db');
    database(path, V2, fillCurrent);
    const running = new DatabaseSync(path);
    running.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
    insert(running, 'session_v2', {
      id: 'ses_outside',
      directory: '/work/acme/web',
      time_created: T,
    });
    insert(running, 'session_message', {
      id: 'msg_outside',
      session_id: 'ses_outside',
      type: 'user',
      seq: 1,
      time_created: T,
      data: { text: 'Only in the log' },
    });
    const outside = join(dir.path, 'outside.db-wal');
    await copyFile(`${path}-wal`, outside);
    // The file as it is while OpenCode runs: without what its log holds. Closing writes the log into it.
    const before = join(dir.path, 'before.db');
    await copyFile(path, before);
    running.close();
    const ids = async (db: string) =>
      (await readAll(opencodeReader, db)).found.map((c) => c.id).sort();
    // R1: a log that links out of the folder is left alone; the file itself is read.
    const linked = join(dir.path, 'linked');
    await mkdir(linked);
    await copyFile(before, join(linked, 'opencode.db'));
    await symlink(outside, join(linked, 'opencode.db-wal'));
    const scratch = join(dir.path, 'scratch');
    const fromLinked = (await readAll(opencodeReader, join(linked, 'opencode.db'), scratch)).found;
    expect(fromLinked.map((c) => c.id)).not.toContain('opencode:ses_outside');
    expect(fromLinked.length).toBeGreaterThan(0);
    // R2: a named pipe as its log makes nothing wait.
    const piped = join(dir.path, 'piped');
    await mkdir(piped);
    await copyFile(before, join(piped, 'opencode.db'));
    execFileSync('mkfifo', [join(piped, 'opencode.db-wal')]);
    expect(await opencodeReader.claims(join(piped, 'opencode.db'))).toBe(true);
    expect((await ids(join(piped, 'opencode.db'))).length).toBeGreaterThan(0);
    // R4: the check of a database copies nothing outside the scratch folder it is given.
    expect(await readdir(scratch).catch(() => [])).toEqual([]);
  });

  test('a database or log that became a link or a pipe after its check is not copied, and nothing waits (review of 0.40, round 3, N1 to N3)', async () => {
    const outside = join(dir.path, 'outside');
    await mkdir(outside);
    database(join(outside, 'opencode.db'), V2, fillCurrent);
    await mkdir(join(dir.path, 'inside'));
    const linked = join(dir.path, 'inside', 'opencode.db');
    await symlink(join(outside, 'opencode.db'), linked);
    await expect(readAll(opencodeReader, linked, join(dir.path, 'scratch'))).rejects.toThrow();
    // A log is copied the same way: a link or a pipe there is refused at once.
    const to = join(dir.path, 'copy');
    await mkdir(to);
    await expect(copyPlain(linked, join(to, 'a'))).rejects.toThrow();
    const piped = join(dir.path, 'inside', 'opencode.db-wal');
    execFileSync('mkfifo', [piped]);
    await expect(copyPlain(piped, join(to, 'b'))).rejects.toThrow();
    expect(await readdir(to)).toEqual([]);
  });

  test('a pipe under a session file reads as empty, and a large database under another name is never opened (review of 0.40, round 4, F4-2, F4-3)', async () => {
    const piped = join(dir.path, 'a.jsonl');
    execFileSync('mkfifo', [piped]);
    expect((await readJsonl(piped)).lines).toEqual([]);
    // 17 MB under another name, with OpenCode's tables: left alone, not copied to look.
    const big = join(dir.path, 'big.db');
    database(big, V2, fillCurrent);
    const db = new DatabaseSync(big);
    db.exec(`CREATE TABLE pad(x BLOB); INSERT INTO pad VALUES (zeroblob(${17 * 1024 * 1024}));`);
    db.close();
    const scratch = join(dir.path, 'scratch');
    expect(await opencodeReader.claims(big, scratch)).toBe(false);
    expect(await readdir(scratch).catch(() => [])).toEqual([]);
    // One over 16 MB by the time it is opened (it grew after its size was seen) is not copied.
    const { copyPlain: copy } = await import('../../packages/memory/src/import/plain.js');
    await expect(copy(big, join(dir.path, 'part.db'), 16 * 1024 * 1024)).rejects.toThrow();
    expect(await readdir(dir.path)).not.toContain('part.db');
    // Under OpenCode's own name it is looked at, as a copy.
    const named = join(dir.path, 'opencode.db');
    await copyFile(big, named);
    expect(await opencodeReader.claims(named, scratch)).toBe(true);
  });

  test('its data folder', () => {
    expect(opencodeData({ XDG_DATA_HOME: '/data/ann', HOME: '/home/ann' })).toBe(
      '/data/ann/opencode',
    );
    expect(opencodeData({ HOME: '/home/ann' })).toBe('/home/ann/.local/share/opencode');
  });
});

/** Each file of a folder, by name, with a hash of its bytes. */
async function snapshot(folder: string) {
  const names = (await readdir(folder, { withFileTypes: true })).filter((e) => e.isFile());
  return Object.fromEntries(
    await Promise.all(
      names.map(async (e) => [
        e.name,
        createHash('sha256')
          .update(await readFile(join(folder, e.name)))
          .digest('hex'),
      ]),
    ),
  );
}

describe('ChatGPT export', () => {
  const message = (
    id: string,
    role: string,
    parts: unknown[],
    extra: Record<string, unknown> = {},
    contentType = 'text',
  ) => ({
    id,
    author: { role, ...(extra.name ? { name: extra.name } : {}) },
    create_time: 1_700_000_100 + Number(id.replace(/\D/g, '') || 0),
    content: { content_type: contentType, parts },
    metadata: extra.metadata ?? {},
    ...(extra.recipient ? { recipient: extra.recipient } : {}),
  });
  const tree = (nodes: [string, string | null, string[], unknown][]) =>
    Object.fromEntries(
      nodes.map(([id, parent, children, m]) => [id, { id, parent, children, message: m }]),
    );
  const launch = {
    id: 'conv-a',
    title: 'Plan the acme/web launch',
    create_time: 1_700_000_000.5,
    update_time: 1_700_000_900.25,
    current_node: 'n14',
    mapping: tree([
      ['root', null, ['n1'], null],
      [
        'n1',
        'root',
        ['n2'],
        message('n1', 'system', ['You are ChatGPT'], {
          metadata: { is_visually_hidden_from_conversation: true },
        }),
      ],
      ['n2', 'n1', ['n3'], message('n2', 'user', ['Chen: what should the launch checklist hold?'])],
      ['n3', 'n2', ['n4', 'n6'], message('n3', 'assistant', ['Tests, docs, a rollback plan.'])],
      // An edit: the first branch is no longer seen.
      ['n4', 'n3', ['n5'], message('n4', 'user', ['the question before the edit'])],
      ['n5', 'n4', [], message('n5', 'assistant', ['the answer before the edit'])],
      [
        'n6',
        'n3',
        ['n7'],
        message(
          'n6',
          'user',
          [
            'Here is a screenshot',
            { content_type: 'image_asset_pointer', asset_pointer: 'file-service://file-1' },
            { content_type: 'audio_transcription', text: 'and this is what I said' },
            { content_type: 'some_attachment', name: 'plan.pdf' },
            '',
          ],
          {},
          'multimodal_text',
        ),
      ],
      [
        'n7',
        'n6',
        ['n8'],
        message('n7', 'assistant', ['print(1)'], { recipient: 'python' }, 'code'),
      ],
      ['n8', 'n7', ['n9'], message('n8', 'tool', ['no name'])],
      [
        'n9',
        'n8',
        ['n10'],
        message('n9', 'tool', ['SECRET OUTPUT'], { name: 'python' }, 'execution_output'),
      ],
      [
        'n10',
        'n9',
        ['n11'],
        message('n10', 'tool', ['SECRET OUTPUT'], { name: 'python' }, 'execution_output'),
      ],
      ['n11', 'n10', ['n12'], message('n11', 'assistant', ['SECRET MEMORY'], { recipient: 'bio' })],
      [
        'n12',
        'n11',
        ['n13'],
        message('n12', 'tool', ['Model set context updated.'], { name: 'bio' }),
      ],
      ['n13', 'n12', ['n14'], message('n13', 'assistant', ['The screenshot shows the form.', ''])],
      [
        'n14',
        'n13',
        [],
        message('n14', 'assistant', ['SECRET HIDDEN'], {
          metadata: { is_visually_hidden_from_conversation: true },
        }),
      ],
    ]),
  };
  // No `id`, no `current_node`, no title: the last child is followed from the root.
  const noCurrent = {
    conversation_id: 'conv-b',
    create_time: 1_700_000_500,
    mapping: tree([
      ['n2', 'root', ['n3', 'n4'], message('n2', 'user', ['Dara: name the acme/api service'])],
      ['root', null, ['n2'], null],
      ['n3', 'n2', [], message('n3', 'assistant', ['first try'])],
      ['n4', 'n2', [], message('n4', 'assistant', ['second try'])],
    ]),
  };

  test('an export that became a link or a pipe after the walk is not read, and nothing waits (review of 0.40, round 3, N1, N3)', async () => {
    const outside = join(dir.path, 'outside', 'conversations.json');
    await mkdir(join(dir.path, 'outside'));
    await writeFile(outside, `[${JSON.stringify(launch)}]`);
    await mkdir(join(dir.path, 'inside'));
    const linked = join(dir.path, 'inside', 'conversations.json');
    await symlink(outside, linked);
    await expect(readAll(chatgptReader, linked)).rejects.toThrow();
    const piped = join(dir.path, 'inside', 'conversations-2.json');
    execFileSync('mkfifo', [piped]);
    await expect(readAll(chatgptReader, piped)).rejects.toThrow();
  });

  test('reads the branch the person saw, with pictures and tools noted and nothing hidden', async () => {
    const path = join(dir.path, 'conversations.json');
    await writeFile(
      path,
      `[${JSON.stringify(launch)},\n{"title": "broken", "mapping": tru},\n{"title": "no id", "mapping": {}},\n${JSON.stringify(noCurrent)}]`,
    );
    expect(await claimedBy(path)).toEqual(['chatgpt']);
    const { found, skipped } = await readAll(chatgptReader, path);
    expect(skipped).toBe(2);
    expect(found.map((c) => c.id)).toEqual(['chatgpt:conv-a', 'chatgpt:conv-b']);
    const [a, b] = found;
    expect(a).toMatchObject({
      agent: 'chatgpt',
      from: path,
      title: 'Plan the acme/web launch',
      started: 1_700_000_000_500,
    });
    expect(a!.cwd).toBeUndefined();
    expect(lines(a)).toEqual([
      'user: Chen: what should the launch checklist hold?',
      'assistant: Tests, docs, a rollback plan.',
      'user: Here is a screenshot\n[image]\nand this is what I said\n[file]',
      'tool: (tool python)',
      'tool: (tool bio)',
      'assistant: The screenshot shows the form.',
    ]);
    expect(a!.entries[0]).toMatchObject({ id: 'n2', at: 1_700_000_102_000 });
    expect(uniqueIds(a!)).toBe(true);
    expect(JSON.stringify(found)).not.toMatch(/SECRET|before the edit|You are ChatGPT|no name/);
    expect(b!.title).toBeUndefined();
    expect(b!.started).toBe(1_700_000_500_000);
    expect(lines(b)).toEqual(['user: Dara: name the acme/api service', 'assistant: second try']);
  });

  test('is told by its name and keys; the other files of the export are not read', async () => {
    const write = async (name: string, text: string) => {
      const path = join(dir.path, name);
      await writeFile(path, text);
      return path;
    };
    const body = `  \n[${JSON.stringify(launch)}]`;
    expect(await claimedBy(await write('conversations-001.json', body))).toEqual(['chatgpt']);
    for (const name of [
      'chat.html',
      'user.json',
      'message_feedback.json',
      'shared_conversations.json',
    ])
      expect(await claimedBy(await write(name, body))).toEqual([]);
    expect(await claimedBy(await write('conversations.json', JSON.stringify(launch)))).toEqual([]);
    expect(await claimedBy(await write('conversations.json', '[]'))).toEqual([]);
  });
});

describe('Claude.ai export', () => {
  const docs = {
    uuid: 'c-1',
    name: 'Draft the acme/api docs',
    created_at: '2026-03-01T10:00:00.000000+00:00',
    updated_at: '2026-03-01T11:00:00.000000+00:00',
    account: { uuid: 'acc-1' },
    chat_messages: [
      {
        uuid: 'm-1',
        sender: 'human',
        text: 'Dara: write the intro for acme/api',
        content: [{ type: 'text', text: 'Dara: write the intro for acme/api' }],
        created_at: '2026-03-01T10:00:05.000Z',
        attachments: [{ file_name: 'notes.md', extracted_content: 'SECRET CONTENT' }],
        files: [{ file_name: 'diagram.png' }, { file_name: 'notes.md' }],
      },
      {
        uuid: 'm-2',
        sender: 'assistant',
        text: 'Here is an intro.\n```\nThis block is not supported on your current device yet.\n```',
        content: [
          { type: 'text', text: 'Here is an intro.' },
          { type: 'tool_use', name: 'artifacts', input: { content: 'SECRET DRAFT', mapping: {} } },
          { type: 'tool_result', content: [{ type: 'text', text: 'SECRET RESULT' }] },
          { type: 'text', text: 'Want changes?' },
        ],
        created_at: '2026-03-01T10:00:09.000Z',
      },
      {
        uuid: 'm-3',
        sender: 'assistant',
        text: 'Plain text, from an older export',
        created_at: '2026-03-01T10:01:00.000Z',
      },
      {
        uuid: 'm-4',
        sender: 'human',
        text: '',
        content: [{ type: 'text', text: 'Ann: make it "shorter", say "mapping": {} less' }],
        created_at: '2026-03-01T10:02:00.000Z',
      },
      {
        uuid: 'm-5',
        sender: 'system',
        text: 'SECRET SYSTEM',
        created_at: '2026-03-01T10:03:00.000Z',
      },
      {
        uuid: 'm-6',
        sender: 'human',
        text: '',
        content: [],
        created_at: '2026-03-01T10:04:00.000Z',
      },
    ],
  };

  test('reads what the person and Claude said, with attachments by name only', async () => {
    const path = join(dir.path, 'conversations.json');
    const empty = { uuid: 'c-3', name: '', created_at: '2026-03-02T09:00:00Z', chat_messages: [] };
    await writeFile(path, JSON.stringify([docs, { name: 'no uuid', chat_messages: [] }, empty]));
    expect(await claimedBy(path)).toEqual(['claudeai']);
    const { found, skipped } = await readAll(claudeAiReader, path);
    expect(skipped).toBe(1);
    expect(found.map((c) => c.id)).toEqual(['claudeai:c-1', 'claudeai:c-3']);
    const [one, three] = found;
    expect(one).toMatchObject({
      agent: 'claudeai',
      from: path,
      title: 'Draft the acme/api docs',
      started: Date.parse('2026-03-01T10:00:00Z'),
    });
    expect(lines(one)).toEqual([
      'user: Dara: write the intro for acme/api\n[attachment notes.md]\n[attachment diagram.png]',
      'assistant: Here is an intro.',
      'tool: (tool artifacts)',
      'assistant: Want changes?',
      'assistant: Plain text, from an older export',
      'user: Ann: make it "shorter", say "mapping": {} less',
    ]);
    expect(one!.entries.map((e) => e.id)).toEqual(['m-1', 'm-2', 'm-2:1', 'm-2:2', 'm-3', 'm-4']);
    expect(one!.entries[1]!.at).toBe(Date.parse('2026-03-01T10:00:09Z'));
    expect(JSON.stringify(found)).not.toMatch(/SECRET|not supported/);
    expect(three!.title).toBeUndefined();
    expect(three!.entries).toEqual([]);
  });

  test('is told from ChatGPT’s export by its keys', async () => {
    const path = join(dir.path, 'conversations.json');
    await writeFile(path, JSON.stringify([docs]));
    expect(await claudeAiReader.claims(path)).toBe(true);
    expect(await chatgptReader.claims(path)).toBe(false);
    for (const name of ['users.json', 'projects.json']) {
      const other = join(dir.path, name);
      await writeFile(other, JSON.stringify([docs]));
      expect(await claimedBy(other)).toEqual([]);
    }
  });
});

describe('a JSON array read in pieces', () => {
  const tricky = [
    { a: 'x ] } [ {', b: [1, [2, [3, { c: '"]' }]]] },
    'a "quoted" string with ] and [',
    42,
    -1.5e3,
    true,
    null,
    { back: 'slash\\', more: '\\"', end: '\\' },
    { u: 'é ✓ 😀 \u00e9 \n\t' },
    [],
    {},
    [[]],
    'last',
  ];

  test('each element, whatever the size of the pieces', async () => {
    const path = join(dir.path, 'array.json');
    // The last element is written with escapes, as other programs may write it.
    const raw = String.raw`"esc \u005d \u0022 \ud83d\ude00 \\"`;
    const text = `\ufeff \n[\n  ${tricky.map((v) => JSON.stringify(v, null, 1)).join(' ,\n\t')},${raw}\n]\n`;
    await writeFile(path, text);
    const expected = [...tricky, 'esc ] " 😀 \\'];
    for (const highWaterMark of [1, 2, 3, 5, 7, 11, 16, 64, 1 << 16]) {
      const skipped = { count: 0 };
      const out: unknown[] = [];
      for await (const value of readJsonArray(path, skipped, { highWaterMark })) out.push(value);
      expect(out, `pieces of ${highWaterMark}`).toEqual(expected);
      expect(skipped.count).toBe(0);
    }
  });

  test('a long element across many pieces', async () => {
    const path = join(dir.path, 'long.json');
    const long = { text: 'ab"c\\'.repeat(5000), list: Array.from({ length: 500 }, (_, i) => [i]) };
    await writeFile(path, JSON.stringify([long, long]));
    const out: unknown[] = [];
    for await (const value of readJsonArray(path, undefined, { highWaterMark: 100 }))
      out.push(value);
    expect(out).toEqual([long, long]);
  });

  test('what does not parse is left out and counted', async () => {
    const cases: [string, unknown[], number][] = [
      ['[{"a":1}, {"b": }, {"c":3}]', [{ a: 1 }, { c: 3 }], 1],
      ['[{"a":1}, {"b":2], 3]', [{ a: 1 }, 3], 1],
      ['[1, 2x, 3]', [1, 3], 1],
      ['{"a": 1}', [], 1],
      ['[{"a":1}, {"b":', [{ a: 1 }], 1],
      ['', [], 1],
      ['[]', [], 0],
      [' [ ] trailing', [], 0],
    ];
    for (const [text, expected, count] of cases) {
      const path = join(dir.path, 'case.json');
      await writeFile(path, text);
      const skipped = { count: 0 };
      const out: unknown[] = [];
      for await (const value of readJsonArray(path, skipped, { highWaterMark: 4 })) out.push(value);
      expect(out, text).toEqual(expected);
      expect(skipped.count, text).toBe(count);
    }
  });
});
