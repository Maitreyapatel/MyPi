import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { basename, dirname, join } from 'node:path';
import { Memory, type Db } from '@mypi/memory';
import { ImportRun } from '../../packages/memory/src/import/run.js';
import { opencodeReader } from '../../packages/memory/src/import/readers/index.js';
import { fakeLlm } from '../helpers/fake-llm.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let repo: string;
let other: string;
const day = 86_400_000;
const T = Date.UTC(2026, 2, 10, 9);

beforeEach(async () => {
  dir = await tempDir();
  repo = await gitRepo(join(dir.path, 'web'), { 'a.txt': 'a' });
  other = await gitRepo(join(dir.path, 'api'), { 'b.txt': 'b' });
  await mkdir(join(dir.path, 'vault'));
  memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 'sessions') });
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});

/** A Pi session file: a header, then what Ann and the agent said, a minute apart from `at`. */
async function piSession(path: string, id: string, cwd: string, at: number, said: string[]) {
  const lines: unknown[] = [
    { type: 'session', version: 3, id, timestamp: new Date(at).toISOString(), cwd },
  ];
  said.forEach((text, n) =>
    lines.push({
      type: 'message',
      id: `${id}-${n}`,
      parentId: n ? `${id}-${n - 1}` : null,
      timestamp: new Date(at + n * 60_000).toISOString(),
      message: { role: n % 2 ? 'assistant' : 'user', content: text },
    }),
  );
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return path;
}
const chatgpt = (at: number) =>
  JSON.stringify([
    {
      id: 'conv-1',
      title: 'Answers',
      create_time: at / 1000,
      current_node: 'n2',
      mapping: {
        n1: {
          id: 'n1',
          parent: null,
          children: ['n2'],
          message: {
            id: 'm1',
            author: { role: 'user' },
            create_time: at / 1000,
            content: {
              content_type: 'text',
              parts: ['Please keep it short: I like short answers.'],
            },
          },
        },
        n2: {
          id: 'n2',
          parent: 'n1',
          children: [],
          message: {
            id: 'm2',
            author: { role: 'assistant' },
            create_time: at / 1000 + 5,
            content: { content_type: 'text', parts: ['Will do.'] },
          },
        },
      },
    },
  ]);

/** The old laptop: two sessions in acme/web, one in acme/api, a copy of a session the memory has, and a chat export. */
async function oldLaptop() {
  const root = join(dir.path, 'old-laptop');
  await piSession(join(root, '.pi/agent/sessions/--web--/a.jsonl'), 'web-old', repo, T, [
    'In this repo we use pnpm, never npm.',
    'Noted.',
  ]);
  await piSession(join(root, '.pi/agent/sessions/--web--/b.jsonl'), 'web-new', repo, T + 20 * day, [
    'The release needs the Mac build before the tag.',
    'Understood.',
  ]);
  await piSession(join(root, '.pi/agent/sessions/--api--/c.jsonl'), 'api-1', other, T + 10 * day, [
    'Staging runs on port 4310.',
    'Ok.',
  ]);
  await piSession(join(root, '.pi/agent/sessions/--api--/empty.jsonl'), 'api-empty', other, T, []);
  await mkdir(join(root, 'chatgpt'), { recursive: true });
  await writeFile(join(root, 'chatgpt', 'conversations.json'), chatgpt(T + 5 * day));
  return root;
}
/** The stand-in model: notes for what each session says, and a summary. */
const model = () =>
  fakeLlm([
    (_s, user) => {
      const ops: unknown[] = [];
      const add = (kind: string, type: string, text: string, quote: string) =>
        user.includes(quote) && ops.push({ op: 'add', kind, type, text, quote, confidence: 0.9 });
      add('project', 'convention', 'Use pnpm, never npm.', 'we use pnpm, never npm');
      add(
        'project',
        'fact',
        'The release needs the Mac build before the tag.',
        'needs the Mac build',
      );
      add('project', 'fact', 'Staging runs on port 4310.', 'Staging runs on port 4310');
      add('profile', 'preference', 'Prefers short answers.', 'I like short answers');
      return JSON.stringify({ ops, episode: { summary: 'Talked about the project.' } });
    },
  ]);
/** Every table of a database, row by row. */
function dump(db: Db) {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as { name: string }[];
  return Object.fromEntries(
    tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
  );
}
async function learnAll(run: ImportRun, llm = model()) {
  const order: string[] = [];
  await run.setState('learning');
  for (let step = await run.learnNext(llm, memory); step; step = await run.learnNext(llm, memory))
    order.push(step.session);
  return order;
}

describe('the draft', () => {
  test('looks, learns every session newest first, and leaves the memory as it was, row by row', async () => {
    // The memory knows one of the sessions, and one note.
    await piSession(join(dir.path, 'sessions', 'web-old.jsonl'), 'web-old', repo, T, [
      'In this repo we use pnpm, never npm.',
      'Noted.',
    ]);
    await memory.index();
    memory.remember('Use pnpm, never npm.', { cwd: repo, type: 'convention', kind: 'project' });
    const before = dump(memory.db);

    const run = await ImportRun.create(join(dir.path, 'vault'), T + 30 * day);
    const info = await run.look([{ path: await oldLaptop() }], memory.db);
    expect(info.state).toBe('ready');
    expect(info.found).toMatchObject({
      sessions: 3,
      known: 1,
      empty: 1,
      projects: 2,
      since: T + 5 * day,
    });
    expect(info.found.byAgent).toEqual({
      pi: { sessions: 2, projects: 2, since: T + 10 * day },
      chatgpt: { sessions: 1, projects: 0, since: T + 5 * day },
    });
    expect(info.calls).toBe(3);
    // Nothing is learned before Start.
    expect(run.next()).toBe('web-new');

    const order = await learnAll(run);
    expect(order).toEqual(['web-new', 'api-1', 'chatgpt:conv-1']);
    expect(run.info.state).toBe('done');
    expect(run.info.learned).toMatchObject({ sessions: 3, calls: 3, notes: 3 });

    const preview = run.preview(memory.db);
    expect(preview.about.map((n) => n.text)).toEqual(['Prefers short answers.']);
    expect(preview.about[0]).toMatchObject({ session: 'chatgpt:conv-1', agent: 'chatgpt' });
    expect(
      preview.groups.map((g) => ({
        name: g.name,
        isNew: g.isNew,
        team: g.team,
        sessions: g.sessions,
        notes: g.notes.map((n) => n.text),
      })),
    ).toEqual([
      {
        name: 'web',
        isNew: false,
        team: false,
        sessions: 1,
        notes: ['The release needs the Mac build before the tag.'],
      },
      { name: 'api', isNew: true, team: false, sessions: 1, notes: ['Staging runs on port 4310.'] },
    ]);
    expect(dump(memory.db)).toEqual(before);
    run.close();
  });

  test('a note the memory has is not learned again', async () => {
    memory.remember('The release needs the Mac build before the tag.', {
      cwd: repo,
      type: 'fact',
      kind: 'project',
    });
    const run = await ImportRun.create(join(dir.path, 'vault'), T + 30 * day);
    await run.look([{ path: await oldLaptop() }], memory.db);
    await learnAll(run);
    const texts = run.preview(memory.db).groups.flatMap((g) => g.notes.map((n) => n.text));
    expect(texts).toContain('Use pnpm, never npm.');
    expect(texts).not.toContain('The release needs the Mac build before the tag.');
    run.close();
  });
});

describe('Keep', () => {
  test('brings the notes shown and their sessions, in one batch that undo takes back', async () => {
    const vault = join(dir.path, 'vault');
    const run = await ImportRun.create(vault, T + 30 * day);
    const root = await oldLaptop();
    // A session of web where nobody said anything.
    await writeFile(
      join(root, '.pi/agent/sessions/--web--/empty.jsonl'),
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'web-empty',
        timestamp: new Date(T).toISOString(),
        cwd: repo,
      }) +
        '\n' +
        JSON.stringify({
          type: 'model_change',
          id: 'mc',
          parentId: null,
          timestamp: new Date(T).toISOString(),
        }) +
        '\n',
    );
    await run.look([{ path: root }], memory.db);
    await learnAll(run);
    const preview = run.preview(memory.db);
    const web = preview.groups.find((g) => g.name === 'web')!;
    const chosen = [...web.notes, ...preview.about];
    const kept = await run.keep(
      memory,
      { notes: chosen.map(({ id, v }) => ({ id, v })), projects: [{ id: web.project!, v: web.v }] },
      vault,
    );
    expect(kept).toMatchObject({ notes: 3, sessions: 3 });
    // As many as the preview counted: a session where nobody said anything stays out.
    expect(web.sessions).toBe(2);
    const items = memory.items.list({ limit: 50 });
    expect(items.map((i) => `${i.kind}: ${i.text} (${i.source})`).sort()).toEqual([
      'profile: Prefers short answers. (session:chatgpt:conv-1)',
      'project: The release needs the Mac build before the tag. (session:web-new)',
      'project: Use pnpm, never npm. (session:web-old)',
    ]);
    const webProject = memory.project(repo).id;
    expect(items.filter((i) => i.kind === 'project').every((i) => i.project === webProject)).toBe(
      true,
    );
    // The sessions join search in past sessions, learned: daily learning never takes them again.
    const sessions = memory.db
      .prepare(
        'SELECT id, agent, project, indexed_offset = extracted_offset AS learned FROM sessions ORDER BY id',
      )
      .all()
      .map((r) => ({ ...r }));
    expect(sessions).toEqual([
      { id: 'chatgpt:conv-1', agent: 'chatgpt', project: null, learned: 1 },
      { id: 'web-new', agent: 'pi', project: webProject, learned: 1 },
      { id: 'web-old', agent: 'pi', project: webProject, learned: 1 },
    ]);
    const chat = memory.db
      .prepare("SELECT file FROM sessions WHERE id = 'chatgpt:conv-1'")
      .get() as {
      file: string;
    };
    expect(chat.file.startsWith(join(vault, 'imports', 'kept'))).toBe(true);
    expect(existsSync(chat.file)).toBe(true);
    const said = memory.db
      .prepare("SELECT role, text FROM archive WHERE session = 'web-new' ORDER BY at")
      .all()
      .map((r) => `${r.role}: ${r.text}`);
    expect(said).toEqual([
      'user: The release needs the Mac build before the tag.',
      'assistant: Understood.',
    ]);
    // A summary is dated by its session, not by today.
    const summary = memory.db
      .prepare("SELECT ended FROM episodes WHERE session = 'web-new' AND source = 'extract'")
      .get() as { ended: number };
    expect(summary.ended).toBe(T + 20 * day + 60_000);
    // What is kept leaves the preview.
    const after = run.preview(memory.db);
    expect(after.kept).toBe(3);
    expect(after.about).toEqual([]);
    expect(after.groups.map((g) => g.name)).toEqual(['api']);

    const undone = memory.items.undo(kept.batch!);
    expect(undone.changes).toBe(3);
    expect(memory.items.list({ limit: 50 })).toEqual([]);
    run.close();
  });

  test('refuses words it did not show', async () => {
    const vault = join(dir.path, 'vault');
    const run = await ImportRun.create(vault, T + 30 * day);
    await run.look([{ path: await oldLaptop() }], memory.db);
    await learnAll(run);
    const before = dump(memory.db);
    const note = run.preview(memory.db).about[0]!;
    run.db.prepare('UPDATE items SET text = ? WHERE id = ?').run('Prefers long answers.', note.id);
    await expect(run.keep(memory, { notes: [{ id: note.id, v: note.v }] }, vault)).rejects.toThrow(
      'The draft changed since you looked.',
    );
    await expect(run.keep(memory, { notes: [{ id: 999, v: note.v }] }, vault)).rejects.toThrow(
      'The draft changed since you looked.',
    );
    expect(dump(memory.db)).toEqual(before);
    run.close();
  });

  test('binds what was shown: a project’s sessions, and a note to its draft and project', async () => {
    const vault = join(dir.path, 'vault');
    const root = await oldLaptop();
    const run = await ImportRun.create(vault, T + 30 * day);
    await run.look([{ path: root }], memory.db);
    await learnAll(run);
    const web = run.preview(memory.db).groups.find((g) => g.name === 'web')!;
    // A later look finds one more session of web: keeping web as shown before is refused (review of 0.40, F3).
    const later = join(dir.path, 'later');
    await piSession(join(later, 'd.jsonl'), 'web-later', repo, T + 25 * day, [
      'Ship on Fridays.',
      'Ok.',
    ]);
    await run.look([{ path: later }], memory.db);
    const before = dump(memory.db);
    await expect(
      run.keep(memory, { notes: [], projects: [{ id: web.project!, v: web.v }] }, vault),
    ).rejects.toThrow('The draft changed since you looked.');
    expect(dump(memory.db)).toEqual(before);
    const now = run.preview(memory.db).groups.find((g) => g.name === 'web')!;
    expect(now.sessions).toBe(web.sessions + 1);
    const note = web.notes[0]!;
    await run.drop(vault);
    // A page still showing a dropped draft cannot keep the next draft's note of the same id and words.
    const next = await ImportRun.create(vault, T + 31 * day);
    await next.look([{ path: root }], memory.db);
    await learnAll(next);
    const same = next
      .preview(memory.db)
      .groups.flatMap((g) => g.notes)
      .find((n) => n.text === note.text)!;
    expect(same.id).toBe(note.id);
    await expect(next.keep(memory, { notes: [{ id: note.id, v: note.v }] }, vault)).rejects.toThrow(
      'The draft changed since you looked.',
    );
    expect(dump(memory.db)).toEqual(before);
    next.close();
  });

  test('a note the memory gained since the draft learned it is not kept twice (random walks of 0.40, 1)', async () => {
    const vault = join(dir.path, 'vault');
    const run = await ImportRun.create(vault, T + 30 * day);
    await run.look([{ path: await oldLaptop() }], memory.db);
    await learnAll(run);
    memory.items.add(
      {
        kind: 'project',
        type: 'convention',
        project: memory.project(repo).id,
        text: 'Use pnpm, never npm.',
        source: 'user',
      },
      'user',
    );
    const web = run.preview(memory.db).groups.find((g) => g.name === 'web')!;
    const kept = await run.keep(
      memory,
      { notes: web.notes.map(({ id, v }) => ({ id, v })) },
      vault,
    );
    expect(kept).toMatchObject({ notes: 1, had: 1 });
    expect(
      memory.items
        .list({ limit: 50 })
        .map((i) => i.text)
        .sort(),
    ).toEqual(['The release needs the Mac build before the tag.', 'Use pnpm, never npm.']);
    expect(run.preview(memory.db).groups.map((g) => g.name)).toEqual(['api']);
    run.close();
  });

  test('after undo of a Keep its notes show again, and can be kept again (random walks of 0.40, 3)', async () => {
    const vault = join(dir.path, 'vault');
    const run = await ImportRun.create(vault, T + 30 * day);
    await run.look([{ path: await oldLaptop() }], memory.db);
    await learnAll(run);
    const about = run.preview(memory.db).about;
    const first = await run.keep(memory, { notes: about.map(({ id, v }) => ({ id, v })) }, vault);
    expect(run.preview(memory.db).about).toEqual([]);
    memory.items.undo(first.batch!);
    const again = run.preview(memory.db);
    expect(again.about.map((n) => n.text)).toEqual(['Prefers short answers.']);
    expect(again.kept).toBe(0);
    const second = await run.keep(
      memory,
      { notes: again.about.map(({ id, v }) => ({ id, v })) },
      vault,
    );
    expect(second).toMatchObject({ notes: 1 });
    expect(memory.items.list({ limit: 50 }).map((i) => i.text)).toEqual(['Prefers short answers.']);
    run.close();
  });

  test('a kept note the person forgot since is not offered again (random walks of 0.40, round 2, 3)', async () => {
    const vault = join(dir.path, 'vault');
    const run = await ImportRun.create(vault, T + 30 * day);
    await run.look([{ path: await oldLaptop() }], memory.db);
    await learnAll(run);
    const about = run.preview(memory.db).about;
    await run.keep(memory, { notes: about.map(({ id, v }) => ({ id, v })) }, vault);
    const [kept] = memory.items.list({ limit: 50 });
    memory.items.forget(kept!.id, 'user');
    const after = run.preview(memory.db);
    expect(after.about).toEqual([]);
    expect(after.kept).toBe(1);
    await expect(
      run.keep(memory, { notes: about.map(({ id, v }) => ({ id, v })) }, vault),
    ).rejects.toThrow();
    expect(memory.items.list({ limit: 50 })).toEqual([]);
    run.close();
  });

  test('a kept note the person marked helpful stays after Forget (random walks of 0.40, round 2)', async () => {
    const vault = join(dir.path, 'vault');
    const run = await ImportRun.create(vault, T + 30 * day);
    await run.look([{ path: await oldLaptop() }], memory.db);
    await learnAll(run);
    const about = run.preview(memory.db).about;
    await run.keep(memory, { notes: about.map(({ id, v }) => ({ id, v })) }, vault);
    await run.drop(vault);
    const [kept] = memory.items.list({ limit: 50 });
    memory.items.feedback(kept!.id, true);
    expect(await ImportRun.forget(vault, memory, run.info.id)).toMatchObject({
      notes: 0,
      notesStayed: 1,
    });
    expect(memory.items.get(kept!.id)?.status).toBe('active');
  });

  test('notes of a team project stay on this computer, and nothing waits to be sent', async () => {
    const vault = join(dir.path, 'vault');
    const web = memory.project(repo).id;
    memory.db
      .prepare(
        `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
         VALUES ('tp1', ?, 'acme/web', 'github.com/acme/web', 'member', 0, 0, 'acme')`,
      )
      .run(web);
    const run = await ImportRun.create(vault, T + 30 * day);
    await run.look([{ path: await oldLaptop() }], memory.db);
    await learnAll(run);
    const group = run.preview(memory.db).groups.find((g) => g.name === 'web')!;
    expect(group.team).toBe(true);
    await run.keep(memory, { notes: group.notes.map(({ id, v }) => ({ id, v })) }, vault);
    const items = memory.items.list({ limit: 50 });
    expect(items.map((i) => [i.text, i.share]).sort()).toEqual([
      ['The release needs the Mac build before the tag.', 'private'],
      ['Use pnpm, never npm.', 'private'],
    ]);
    const waiting = memory.db.prepare('SELECT count(*) AS n FROM team_outbox').get() as {
      n: number;
    };
    expect(waiting.n).toBe(0);
    run.close();
  });
});

test('what the import writes is for the person alone', async () => {
  const vault = join(dir.path, 'vault');
  const run = await ImportRun.create(vault, T + 30 * day);
  await run.look([{ path: await oldLaptop() }], memory.db);
  await learnAll(run);
  await run.keep(
    memory,
    { notes: run.preview(memory.db).about.map(({ id, v }) => ({ id, v })) },
    vault,
  );
  const home = join(vault, 'imports');
  const modes: Record<string, string> = {};
  const walk = async (path: string) => {
    const info = await stat(path);
    modes[path.slice(home.length) || '/'] = (info.mode & 0o777).toString(8);
    if (info.isDirectory()) for (const name of await readdir(path)) await walk(join(path, name));
  };
  await walk(home);
  const loose = Object.entries(modes).filter(([, mode]) => mode !== '600' && mode !== '700');
  expect(loose).toEqual([]);
  expect(Object.keys(modes)).toContain('/open');
  expect(Object.keys(modes).some((p) => p.includes('/conversations/'))).toBe(true);
  run.close();
});

test('a file that fails while read ends no look: it counts as unreadable (review of 0.40, R3)', async () => {
  const root = join(dir.path, 'copies');
  await mkdir(join(root, 'chatgpt'), { recursive: true });
  await writeFile(join(root, 'chatgpt', 'conversations.json'), chatgpt(T + 5 * day));
  const db = new DatabaseSync(join(root, 'opencode.db'));
  db.exec(
    'CREATE TABLE session(id TEXT); CREATE TABLE message(id TEXT); CREATE TABLE part(id TEXT);',
  );
  db.close();
  // Its write log went between the look at it and its reading, as when OpenCode quits: reading it fails.
  const read = opencodeReader.read;
  opencodeReader.read = async function* () {
    yield* [];
    throw new Error('ENOENT: no such file or directory, copyfile opencode.db-wal');
  };
  const run = await ImportRun.create(join(dir.path, 'vault'), T + 30 * day);
  try {
    const info = await run.look([{ path: root }], memory.db);
    expect(info.state).toBe('ready');
    expect(info.found.byAgent.chatgpt?.sessions).toBe(1);
    expect(info.found.unreadable).toBe(1);
  } finally {
    opencodeReader.read = read;
    run.close();
  }
});

test('a session file that became a link after the walk is not read (review of 0.40, round 3, N1)', async () => {
  const root = join(dir.path, 'copies');
  const inside = join(root, 'sessions', 'a.jsonl');
  await piSession(inside, 'pi-inside', repo, T, ['Inside the folder.', 'Ok.']);
  const outside = join(dir.path, 'outside.jsonl');
  await piSession(outside, 'pi-outside', repo, T, ['Outside the folder.', 'Ok.']);
  const run = await ImportRun.create(join(dir.path, 'vault'), T + 30 * day);
  // Another program swaps the file for a link between the walk and its reading.
  const draft = run as unknown as { index: (...args: unknown[]) => Promise<void> };
  const index = draft.index.bind(run);
  draft.index = async (...args: unknown[]) => {
    await rm(inside);
    await symlink(outside, inside);
    return index(...args);
  };
  try {
    const info = await run.look([{ path: root }], memory.db);
    const ids = run.db.prepare('SELECT id FROM sessions').all() as { id: string }[];
    expect(ids.map((r) => r.id)).toEqual([]);
    expect(info.found.unreadable).toBe(1);
  } finally {
    run.close();
  }
});

test('a folder on the way swapped for a link after the walk leads nowhere (review of 0.40, round 4, F4-1)', async () => {
  const root = join(dir.path, 'copies');
  await piSession(join(root, 'pi', 'a.jsonl'), 'pi-inside', repo, T, ['Inside.', 'Ok.']);
  await mkdir(join(root, 'chat'), { recursive: true });
  await writeFile(join(root, 'chat', 'conversations.json'), chatgpt(T + 5 * day));
  const outside = join(dir.path, 'outside');
  await piSession(join(outside, 'pi', 'a.jsonl'), 'pi-outside', repo, T, ['Outside.', 'Ok.']);
  await mkdir(join(outside, 'chat'), { recursive: true });
  await writeFile(
    join(outside, 'chat', 'conversations.json'),
    chatgpt(T + 5 * day).replaceAll('conv-1', 'conv-outside'),
  );
  const run = await ImportRun.create(join(dir.path, 'vault'), T + 30 * day);
  // Another program swaps each folder for a link to one outside, between the walk and the reading.
  const swap = async (file: unknown) => {
    const folder = dirname(String((file as { file?: string }).file ?? file));
    await rename(folder, `${folder}-was`);
    await symlink(join(outside, basename(folder)), folder);
  };
  const draft = run as unknown as Record<
    'index' | 'lookInFile',
    (...a: unknown[]) => Promise<void>
  >;
  for (const name of ['index', 'lookInFile'] as const) {
    const original = draft[name].bind(run);
    draft[name] = async (...args: unknown[]) => {
      await swap(name === 'index' ? args[1] : args[0]);
      return original(...args);
    };
  }
  try {
    const info = await run.look([{ path: root }], memory.db);
    const ids = run.db.prepare('SELECT id FROM sessions').all() as { id: string }[];
    expect(ids.map((r) => r.id)).toEqual([]);
    expect(info.found.unreadable).toBe(2);
  } finally {
    run.close();
  }
});

test('saves at the same moment take turns (random walks of 0.40, 5)', async () => {
  const run = await ImportRun.create(join(dir.path, 'vault'), T);
  await expect(Promise.all([run.save(), run.save(), run.save()])).resolves.toBeDefined();
  run.close();
});

test('Drop deletes the draft and nothing else', async () => {
  const vault = join(dir.path, 'vault');
  const run = await ImportRun.create(vault, T + 30 * day);
  await run.look([{ path: await oldLaptop() }], memory.db);
  await learnAll(run);
  const preview = run.preview(memory.db);
  await run.keep(memory, { notes: preview.about.map(({ id, v }) => ({ id, v })) }, vault);
  const before = dump(memory.db);
  expect((await ImportRun.open(vault))?.info.id).toBe(run.info.id);
  await run.drop(vault);
  expect(existsSync(run.dir)).toBe(false);
  expect(await ImportRun.open(vault)).toBeNull();
  expect(await readdir(join(vault, 'imports'))).toEqual(['kept']);
  expect(dump(memory.db)).toEqual(before);
});

test('after learning, the draft groups a project’s notes into topics and proposes an expert', async () => {
  const vault = join(dir.path, 'vault');
  const root = join(dir.path, 'laptop');
  const facts = [
    [
      'Releases need the Mac build before the tag.',
      'Tag after CI is green.',
      'Release notes list each change.',
    ],
    [
      'Staging deploys from main.',
      'Production deploys need a second reviewer.',
      'Rollbacks use the last tag.',
    ],
  ];
  for (const [n, said] of facts.entries())
    await piSession(join(root, `s${n}.jsonl`), `web-${n}`, repo, T + n * day, [
      said.join(' '),
      'Ok.',
    ]);
  const llm = fakeLlm([
    (_s, user) => {
      if (user.includes('TRANSCRIPT:')) {
        const ops = facts
          .flat()
          .filter((text) => user.includes(text))
          .map((text) => ({
            op: 'add',
            kind: 'project',
            type: 'fact',
            text,
            quote: text.slice(0, 20),
          }));
        return JSON.stringify({ ops });
      }
      const ids = [...user.matchAll(/m:(\d+) \[/g)].map((m) => Number(m[1]));
      return JSON.stringify({
        summary: [`How web ships [m:${ids[0]}].`],
        topics: [
          { name: 'Releases', summary: `How releases go [m:${ids[0]}].`, notes: ids.slice(0, 4) },
          { name: 'Deploys', summary: `How deploys go [m:${ids[4]}].`, notes: ids.slice(4) },
        ],
      });
    },
  ]);
  const run = await ImportRun.create(vault, T + 30 * day);
  await run.look([{ path: root }], memory.db);
  await learnAll(run, llm);
  expect(run.preview(memory.db).groups[0]).toMatchObject({ topics: [], experts: [] });
  const calls = await run.organize(llm);
  expect(calls).toBe(1);
  expect(run.info.learned.calls).toBe(3);
  const group = run.preview(memory.db).groups[0]!;
  expect(group.topics).toEqual([
    { name: 'Releases', notes: 4 },
    { name: 'Deploys', notes: 2 },
  ]);
  // Releases has notes of both sessions; Deploys only of one.
  expect(group.experts).toEqual(['Releases']);
  // What is kept leaves the topics too.
  await run.keep(memory, { notes: group.notes.slice(0, 1).map(({ id, v }) => ({ id, v })) }, vault);
  expect(run.preview(memory.db).groups[0]!.topics[0]).toEqual({ name: 'Releases', notes: 3 });
  run.close();
});

test('a kept conversation from a reader never trips daily learning', async () => {
  const vault = join(dir.path, 'vault');
  const run = await ImportRun.create(vault, T + 30 * day);
  await run.look([{ path: await oldLaptop() }], memory.db);
  await learnAll(run);
  const about = run.preview(memory.db).about;
  await run.keep(memory, { notes: about.map(({ id, v }) => ({ id, v })) }, vault);
  // Say its transcript grew: the session is due again.
  memory.db.prepare("UPDATE sessions SET extracted_offset = 0 WHERE id = 'chatgpt:conv-1'").run();
  expect(() => memory.dueSessions(0)).not.toThrow();
  expect(memory.dueSessions(0)).toEqual({ live: [], backfill: [] });
  run.close();
});

test('Forget takes one import back after its draft is gone: notes, sessions, search lines, summaries, copies', async () => {
  const vault = join(dir.path, 'vault');
  const own = memory.items.add(
    {
      kind: 'profile',
      type: 'preference',
      project: null,
      text: 'Works mornings.',
      source: 'user',
      confidence: 0.9,
    },
    'user',
  );
  const run = await ImportRun.create(vault, T + 30 * day);
  await run.look([{ path: await oldLaptop() }], memory.db);
  await learnAll(run);
  const preview = run.preview(memory.db);
  const web = preview.groups.find((g) => g.name === 'web')!;
  // Kept in two goes: two batches.
  await run.keep(memory, { notes: preview.about.map(({ id, v }) => ({ id, v })) }, vault);
  await run.keep(memory, { notes: web.notes.map(({ id, v }) => ({ id, v })) }, vault);
  await expect(ImportRun.forget(vault, memory, run.info.id)).rejects.toThrow(
    'Drop the draft of this import first.',
  );
  await run.drop(vault);
  expect(await ImportRun.past(vault)).toEqual([
    { id: run.info.id, at: expect.any(Number), notes: 3, sessions: 3 },
  ]);
  const count = (table: string) =>
    (memory.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  expect([count('sessions'), count('archive') > 0, count('episodes') > 0]).toEqual([3, true, true]);

  // Ann went on with web-new after Keep: daily learning read more of it (review of 0.40, F2).
  memory.db
    .prepare("UPDATE sessions SET indexed_offset = indexed_offset + 100 WHERE id = 'web-new'")
    .run();
  memory.db
    .prepare(
      "INSERT INTO archive(session, entry, role, at, text) VALUES ('web-new', 'later', 'user', ?, 'One more thing.')",
    )
    .run(T + 40 * day);
  const webNew = memory.db
    .prepare("SELECT count(*) AS n FROM archive WHERE session = 'web-new'")
    .get() as { n: number };

  // Ann's own learning met one kept note again since (random walks of 0.40, 2): it is hers now too.
  memory.db
    .prepare("UPDATE items SET updated = updated + 60000 WHERE text = 'Prefers short answers.'")
    .run();

  const forgot = await ImportRun.forget(vault, memory, run.info.id);
  expect(forgot).toEqual({
    notes: 2,
    notesStayed: 1,
    sessions: 2,
    stayed: 1,
    batch: expect.stringMatching(/^import-forget:/),
  });
  expect(
    memory.items
      .list({ limit: 50 })
      .map((i) => i.text)
      .sort(),
  ).toEqual(['Prefers short answers.', 'Works mornings.']);
  expect(memory.items.get(own.id)?.status).toBe('active');
  // Forget is one batch that undo takes back.
  expect(memory.items.undo(forgot.batch!).changes).toBe(2);
  expect(memory.items.list({ limit: 50 })).toHaveLength(4);
  // The session Ann went on with stays whole; the others go, with their lines and summaries.
  expect(
    memory.db
      .prepare('SELECT id FROM sessions')
      .all()
      .map((r) => r.id),
  ).toEqual(['web-new']);
  expect(count('archive')).toBe(webNew.n);
  expect(
    memory.db.prepare("SELECT count(*) AS n FROM episodes WHERE session != 'web-new'").get(),
  ).toEqual({ n: 0 });
  expect(await readdir(join(vault, 'imports', 'kept'))).toEqual([]);
  expect(await ImportRun.past(vault)).toEqual([]);
  // Only an import that is there, by its own name.
  await expect(ImportRun.forget(vault, memory, run.info.id)).rejects.toThrow('No such import.');
  await expect(ImportRun.forget(vault, memory, '../../vault')).rejects.toThrow('No such import.');
});
