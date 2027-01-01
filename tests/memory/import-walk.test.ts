import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { copyFile, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../../packages/memory/src/db.js';
import { indexWhole } from '../../packages/memory/src/sessions.js';
import {
  computerFolders,
  findFiles,
  kindOf,
  sniffLine,
  walkFiles,
} from '../../packages/memory/src/import/walk.js';
import { writeTranscript } from '../../packages/memory/src/import/transcript.js';
import { tempDir } from '../helpers/tmp.js';

const FIXTURES = join(import.meta.dirname, '../fixtures/agents');
const CLAUDE = join(FIXTURES, 'claude-code-2.1.327/synthetic-transcript-checks.jsonl');
const CODEX = join(FIXTURES, 'codex-0.163.0/synthetic-rollout-checks.jsonl');
const PI = join(FIXTURES, 'pi-1.3.0/synthetic-session-checks.jsonl');
const T = 1_700_000_000_000;

let dir: Awaited<ReturnType<typeof tempDir>>;
beforeEach(async () => {
  dir = await tempDir();
});
afterEach(async () => {
  await dir.cleanup();
});
async function place(from: string, ...to: string[]) {
  const path = join(dir.path, ...to);
  await mkdir(dirname(path), { recursive: true });
  await copyFile(from, path);
  return path;
}
async function write(text: string, ...to: string[]) {
  const path = join(dir.path, ...to);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return path;
}
function opencode(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_created INTEGER);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
    INSERT INTO session_v2 VALUES ('ses_a', NULL, '/work/acme/web', 'Dark mode', ${T});
    INSERT INTO session_message VALUES ('msg_1', 'ses_a', 'user', 1, ${T}, '{"text":"Ben wants dark mode on the settings page"}');`);
  db.close();
}
const chatgpt = JSON.stringify([
  {
    id: 'conv-1',
    title: 'Release notes',
    create_time: T / 1000,
    current_node: 'n2',
    mapping: {
      n1: {
        id: 'n1',
        parent: null,
        children: ['n2'],
        message: {
          id: 'm1',
          author: { role: 'user' },
          create_time: T / 1000,
          content: { content_type: 'text', parts: ['How should Chen word the release notes?'] },
        },
      },
      n2: {
        id: 'n2',
        parent: 'n1',
        children: [],
        message: {
          id: 'm2',
          author: { role: 'assistant' },
          create_time: T / 1000 + 5,
          content: { content_type: 'text', parts: ['Short lines, one change each.'] },
        },
      },
    },
  },
]);

describe('the kind of a file', () => {
  test('from its first lines, whatever its name', async () => {
    const claude = await place(CLAUDE, 'a', 'renamed.jsonl');
    const codex = await place(CODEX, 'b', 'whatever.jsonl');
    const pi = await place(PI, 'c', 'x.jsonl');
    const db = join(dir.path, 'opencode.db');
    opencode(db);
    const chat = await write(chatgpt, 'export', 'conversations.json');
    expect(await kindOf(claude)).toMatchObject({
      agent: 'claude-code',
      session: 'claude:11111111-2222-4333-8444-55555555555c',
    });
    expect(await kindOf(codex)).toMatchObject({
      agent: 'codex',
      session: 'codex:01a1f6cb-7436-71f0-a56a-00000000c0de',
    });
    expect(await kindOf(pi)).toMatchObject({ agent: 'pi', session: 'pi-checks-1' });
    expect(await kindOf(db)).toMatchObject({ agent: 'opencode' });
    expect(await kindOf(chat)).toMatchObject({ agent: 'chatgpt' });
    expect(await kindOf(await write('{"hello":"world"}\n', 'notes.jsonl'))).toBeNull();
    expect(await kindOf(await write('[1,2,3]', 'conversations.json'))).toBeNull();
    expect(await kindOf(await write('', 'empty.jsonl'))).toBeNull();
    expect(await kindOf(join(dir.path, 'missing.jsonl'))).toBeNull();
    // A sub-agent's run beside a Claude Code session is not the person's work.
    expect(await kindOf(await place(CLAUDE, 'p', 'abc', 'subagents', 'agent-1.jsonl'))).toBeNull();
  });

  test('the Sessions page and the import tell formats apart the same way', async () => {
    const { sniff } = await import('../../apps/mypi/src/daemon/session-formats.js');
    for (const file of [CLAUDE, CODEX, PI])
      for (const line of (await readFile(file, 'utf8')).split('\n').filter(Boolean)) {
        const value = JSON.parse(line) as Record<string, unknown>;
        expect(sniffLine(value)).toBe(sniff(value));
      }
  });
});

describe('a folder searched to the bottom', () => {
  test('finds each session once, the largest copy, and skips what no agent writes', async () => {
    await place(CLAUDE, 'old-laptop', '.claude', 'projects', '-work-api', 'one.jsonl');
    // The same session again, a shorter copy under another name.
    const text = await readFile(CLAUDE, 'utf8');
    await write(text.split('\n').slice(0, 3).join('\n') + '\n', 'backup', 'copy.jsonl');
    await place(CODEX, 'old-laptop', '.codex', 'sessions', '2026', '11', '21', 'rollout-1.jsonl');
    await place(PI, 'old-laptop', '.pi', 'agent', 'sessions', '--work-api--', 's.jsonl');
    await place(PI, 'node_modules', 'pkg', 'fixture.jsonl');
    await place(
      CLAUDE,
      'old-laptop',
      '.claude',
      'projects',
      '-work-api',
      'one',
      'subagents',
      'agent-a.jsonl',
    );
    opencode(join(dir.path, 'old-laptop', 'opencode.db'));
    await write(chatgpt, 'exports', 'chatgpt', 'conversations.json');
    await write('{}', 'exports', 'chatgpt', 'user.json');
    // A link back up the tree is not followed.
    await symlink(dir.path, join(dir.path, 'old-laptop', 'loop'));
    const found = await findFiles([{ path: dir.path }]);
    const summary = found.map((f) => `${f.agent} ${f.file.slice(dir.path.length + 1)}`).sort();
    expect(summary).toEqual([
      'chatgpt exports/chatgpt/conversations.json',
      'claude-code old-laptop/.claude/projects/-work-api/one.jsonl',
      'codex old-laptop/.codex/sessions/2026/11/21/rollout-1.jsonl',
      'opencode old-laptop/opencode.db',
      'pi old-laptop/.pi/agent/sessions/--work-api--/s.jsonl',
    ]);
  });

  test('a file may be named instead of a folder; a missing one finds nothing', async () => {
    const one = await place(CODEX, 'x', 'r.jsonl');
    expect((await findFiles([{ path: one }])).map((f) => f.agent)).toEqual(['codex']);
    expect(await findFiles([{ path: join(dir.path, 'nothing-here') }])).toEqual([]);
    const all: string[] = [];
    for await (const file of walkFiles(join(dir.path, 'nothing-here'))) all.push(file);
    expect(all).toEqual([]);
  });
});

test('where each tool keeps its sessions on this computer', () => {
  const folders = computerFolders({ HOME: '/home/ann' });
  expect(folders).toEqual([
    { agent: 'claude-code', path: '/home/ann/.claude/projects' },
    { agent: 'codex', path: '/home/ann/.codex/sessions' },
    { agent: 'codex', path: '/home/ann/.codex/archived_sessions' },
    { agent: 'pi', path: '/home/ann/.pi/agent/sessions' },
    { agent: 'opencode', path: '/home/ann/.local/share/opencode', top: true },
  ]);
  const moved = computerFolders({
    HOME: '/home/ann',
    CLAUDE_CONFIG_DIR: '/data/claude',
    CODEX_HOME: '/data/codex',
    PI_CODING_AGENT_DIR: '/data/pi',
    XDG_DATA_HOME: '/data/share',
    OPENCODE_DB: 'mine.db',
  });
  expect(moved.map((f) => f.path)).toEqual([
    '/data/claude/projects',
    '/data/codex/sessions',
    '/data/codex/archived_sessions',
    '/data/pi/sessions',
    '/data/share/opencode',
    '/data/share/opencode/mine.db',
  ]);
});

test('OpenCode’s data folder is read at its top, and a link there is not followed', async () => {
  const data = join(dir.path, 'share', 'opencode');
  await mkdir(join(data, 'snapshot'), { recursive: true });
  opencode(join(data, 'opencode.db'));
  opencode(join(dir.path, 'elsewhere.db'));
  await symlink(join(dir.path, 'elsewhere.db'), join(data, 'linked.db'));
  opencode(join(data, 'snapshot', 'deep.db'));
  const found = await findFiles([{ path: data, top: true }]);
  expect(found.map((f) => f.file)).toEqual([join(data, 'opencode.db')]);
});

test('a conversation from a reader is indexed like any session, with its project, summary and sub-agents', async () => {
  const db = openDb(join(dir.path, 'draft.sqlite'));
  try {
    const main = await writeTranscript(join(dir.path, 'conversations'), {
      id: 'opencode:ses_a',
      agent: 'opencode',
      from: '/data/opencode.db',
      title: 'Dark mode',
      cwd: '/work/acme/web',
      started: T,
      entries: [
        { id: 'm1', at: T, kind: 'user', text: 'Ben wants dark mode on the settings page' },
        { id: 'm2', at: T + 1000, kind: 'tool', text: '$ pnpm test' },
        { id: 'm3', at: T + 2000, kind: 'assistant', text: 'Done: the toggle is in Settings.' },
        { id: 'm4', at: T + 3000, kind: 'summary', text: 'Dark mode added to settings.' },
      ],
    });
    const child = await writeTranscript(join(dir.path, 'conversations'), {
      id: 'opencode:ses_b',
      agent: 'opencode',
      from: '/data/opencode.db',
      cwd: '/work/acme/web',
      skip: true,
      started: T,
      entries: [{ id: 'c1', at: T, kind: 'user', text: 'Review the diff' }],
    });
    // A pass smaller than the file: it takes several.
    const result = await indexWhole(db, 'opencode', main, 200);
    expect(result.sessions).toEqual(['opencode:ses_a']);
    await indexWhole(db, 'opencode', child);
    const rows = db
      .prepare(
        'SELECT id, agent, cwd, paused, project IS NOT NULL AS project FROM sessions ORDER BY id',
      )
      .all();
    expect(rows.map((r) => ({ ...r }))).toEqual([
      { id: 'opencode:ses_a', agent: 'opencode', cwd: '/work/acme/web', paused: 0, project: 1 },
      { id: 'opencode:ses_b', agent: 'opencode', cwd: '/work/acme/web', paused: 1, project: 1 },
    ]);
    const said = db.prepare('SELECT role, text FROM archive ORDER BY at').all();
    expect(said.map((r) => `${r.role}: ${r.text}`)).toEqual([
      'user: Ben wants dark mode on the settings page',
      'assistant: Done: the toggle is in Settings.',
    ]);
    const episodes = db.prepare('SELECT session, source, ended FROM episodes').all();
    expect(episodes.map((r) => ({ ...r }))).toEqual([
      { session: 'opencode:ses_a', source: 'compaction', ended: T + 3000 },
    ]);
  } finally {
    db.close();
  }
});

test('a folder swapped for a link during the walk is not followed (review of 0.40, round 5, F5-1)', async () => {
  const inside = await place(PI, 'given', 'sub', 'a.jsonl');
  expect(await kindOf(inside)).toMatchObject({ agent: 'pi' });
  const outside = await place(PI, 'outside', 'a.jsonl');
  // The walk saw `sub` as a folder; another program swaps it before its files are looked at.
  await rename(dirname(inside), join(dir.path, 'given', 'sub-was'));
  await symlink(dirname(outside), dirname(inside));
  expect(await kindOf(inside)).toBeNull();
});
