import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFile, copyFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  indexSessions,
  openChecks,
  openDb,
  sessionChecks,
  sessionWindow,
  setChecks,
  setSnapshot,
  type Db,
  type Row,
  type SessionCheck,
} from '@mypi/memory';
import { checksIn } from '@mypi/shared';
import { assistantMsg, tempDir, userMsg, writeSession } from '../helpers/tmp.js';
import { claude, codex, writeClaudeSession, writeCodexRollout } from '../helpers/sessions.js';

// 0.33 (STEP1 E5): a plain session's shell commands and edits are kept with how each ended, so
// MyPi can say which checks ran. A row is written when its call is seen and completed when the
// result arrives. The `synthetic-*` files under tests/fixtures/agents are hand-made lines in
// each agent's own format; everything in them is made up.
const FIX = fileURLToPath(new URL('../fixtures/agents/', import.meta.url));
describe('the session index keeps a row for each command and edit', () => {
  let dir: Awaited<ReturnType<typeof tempDir>>;
  let db: Db;
  beforeEach(async () => {
    dir = await tempDir();
    db = openDb(join(dir.path, 'mypi.sqlite'));
  });
  afterEach(async () => {
    db.close();
    await dir.cleanup();
  });
  const short = (row: SessionCheck) => [
    row.call,
    row.part,
    row.kind === 'edit' ? row.paths.join(' ') : row.cmd,
    row.kind === 'edit' ? 'edit' : row.checkKind,
    row.ok,
    row.why,
  ];
  const rows = (session: string) => sessionChecks(db, session).map(short);
  const pi = (root: string) => [{ agent: 'pi' as const, root, since: 0 }];
  const bash = (id: string, command: string) => ({
    type: 'message',
    id: `a-${id}`,
    timestamp: '2026-11-21T09:00:00.000Z',
    message: {
      role: 'assistant',
      content: [{ type: 'toolCall', id, name: 'bash', arguments: { command } }],
    },
  });
  const answer = (id: string, text: string, isError = false, at = '2026-11-21T09:00:05.000Z') => ({
    type: 'message',
    id: `r-${id}`,
    timestamp: at,
    message: {
      role: 'toolResult',
      toolCallId: id,
      toolName: 'bash',
      content: [{ type: 'text', text }],
      isError,
    },
  });
  const append = (file: string, ...more: Record<string, unknown>[]) =>
    appendFile(file, more.map((line) => `${JSON.stringify(line)}\n`).join(''));

  it('writes a row when the call is seen and completes it in a later pass', async () => {
    const root = join(dir.path, 'pi');
    const file = await writeSession(root, 's1', '/work/api', [
      userMsg('fix the due dates'),
      bash('c1', 'pnpm test'),
      bash('c2', 'pnpm lint'),
    ]);
    await indexSessions(db, pi(root));
    // Seen, not ended: no result yet, and nothing for the snapshot step to do.
    expect(rows('s1')).toEqual([
      ['c1', 0, 'pnpm test', 'test', null, null],
      ['c2', 0, 'pnpm lint', 'lint', null, null],
    ]);
    expect(openChecks(db)).toEqual([]);
    const [seen] = sessionChecks(db, 's1');
    expect(seen).toMatchObject({ cwd: '/work/api', at: Date.parse('2026-11-21T09:00:00.000Z') });

    await append(file, answer('c1', 'Tests  12 passed (12)'));
    await indexSessions(db, pi(root));
    // The result arrived for one. The other call never got one: its result stays unknown.
    expect(rows('s1')).toEqual([
      ['c1', 0, 'pnpm test', 'test', true, null],
      ['c2', 0, 'pnpm lint', 'lint', null, null],
    ]);
    expect(sessionChecks(db, 's1')[0]!.at).toBe(Date.parse('2026-11-21T09:00:05.000Z'));
    expect(openChecks(db).map((row) => row.call)).toEqual(['c1']);

    // A second result for the same call changes nothing, and a result for no row is no row.
    await append(file, answer('c1', 'oops\n\nCommand exited with code 1', true), answer('zz', 'x'));
    await indexSessions(db, pi(root));
    expect(rows('s1')[0]).toEqual(['c1', 0, 'pnpm test', 'test', true, null]);
    expect(rows('s1')).toHaveLength(2);
  });

  it('a hidden success is unknown, and a failure stays a failure', async () => {
    const root = join(dir.path, 'pi');
    await writeSession(root, 's1', '/work/api', [
      bash('c1', 'pnpm test | tail -20'),
      answer('c1', 'Tests  12 passed (12)'),
      bash('c2', 'pnpm lint || true'),
      answer('c2', ''),
      bash('c3', 'set -o pipefail; pnpm test | tail -20'),
      answer('c3', 'Tests  12 passed (12)'),
      bash('c4', 'pnpm test | tail -20'),
      answer('c4', 'tail: write error\n\nCommand exited with code 1', true),
      // No check at all, with a hidden result: the same rule, for when the repository names it.
      bash('c5', './tools/verify | tail -3'),
      answer('c5', 'ok'),
    ]);
    await indexSessions(db, pi(root));
    expect(rows('s1')).toEqual([
      // 0.33: each row keeps its whole line, not only the check's words.
      ['c1', 0, 'pnpm test | tail -20', 'test', null, 'hidden'],
      ['c2', 0, 'pnpm lint || true', 'lint', null, 'hidden'],
      ['c3', 0, 'set -o pipefail; pnpm test | tail -20', 'test', true, null],
      ['c4', 0, 'pnpm test | tail -20', 'test', false, null],
      ['c5', 0, './tools/verify | tail -3', null, null, 'hidden'],
    ]);
  });

  it('a check that may not have run, or ran elsewhere, is no pass (the third review, F3)', async () => {
    const root = join(dir.path, 'pi');
    const lines = [
      'true || pnpm test',
      'exit 0; pnpm test',
      'pnpm() { :; }; pnpm test',
      'cd /tmp/empty && pnpm test',
      'git stash && pnpm test && git stash pop',
      'pnpm -C /tmp/empty test',
    ];
    await writeSession(
      root,
      's1',
      '/work/api',
      lines.flatMap((line, i) => [bash(`c${i}`, line), answer(`c${i}`, 'Tests  12 passed (12)')]),
    );
    await indexSessions(db, pi(root));
    expect(rows('s1')).toEqual(lines.map((line, i) => [`c${i}`, 0, line, 'test', null, 'hidden']));
    // Inside the repository it ran from, a check still reads as it did.
    await writeSession(root, 's2', '/work/api', [
      bash('d1', 'cd web && pnpm test'),
      answer('d1', 'Tests  12 passed (12)'),
    ]);
    await indexSessions(db, pi(root));
    expect(rows('s2')).toEqual([['d1', 0, 'cd web && pnpm test', 'test', true, null]]);
  });

  it('a line with several checks has a row for each, read from the one exit code', async () => {
    const root = join(dir.path, 'pi');
    await writeSession(root, 's1', '/work/api', [
      bash('c1', 'pnpm lint && pnpm test'),
      answer('c1', 'Tests  12 passed (12)'),
      bash('c2', 'pnpm lint && pnpm test'),
      answer('c2', 'x\n\nCommand exited with code 1', true),
      bash('c3', 'pnpm lint; pnpm test'),
      answer('c3', 'x\n\nCommand exited with code 1', true),
      bash('c4', 'cd web && pnpm test && git push'),
      answer('c4', 'rejected\n\nCommand exited with code 1', true),
      bash('c5', 'pnpm typecheck && pnpm test'),
      answer('c5', 'Blocked at the terminal. (bash: pnpm typecheck && pnpm test)', true),
    ]);
    await indexSessions(db, pi(root));
    expect(rows('s1')).toEqual([
      ['c1', 0, 'pnpm lint && pnpm test', 'lint', true, null],
      ['c1', 1, 'pnpm lint && pnpm test', 'test', true, null],
      // One of them failed: nobody can say which.
      ['c2', 0, 'pnpm lint && pnpm test', 'lint', null, 'no-result'],
      ['c2', 1, 'pnpm lint && pnpm test', 'test', null, 'no-result'],
      // After `;` only the last one's result shows.
      ['c3', 0, 'pnpm lint; pnpm test', 'lint', null, 'hidden'],
      ['c3', 1, 'pnpm lint; pnpm test', 'test', false, null],
      // The failure may be the push's.
      ['c4', 0, 'cd web && pnpm test && git push', 'test', null, 'no-result'],
      // Refused: none of them ran.
      ['c5', 0, 'pnpm typecheck && pnpm test', 'types', null, 'refused'],
      ['c5', 1, 'pnpm typecheck && pnpm test', 'test', null, 'refused'],
    ]);
  });

  it('reads a Claude Code session with its branch, and never twice', async () => {
    const root = join(dir.path, 'claude');
    const file = join(root, '-work-api', 'checks.jsonl');
    await mkdir(dirname(file), { recursive: true });
    await copyFile(join(FIX, 'claude-code-2.1.327/synthetic-transcript-checks.jsonl'), file);
    const claudeRoot = [{ agent: 'claude-code' as const, root, since: 0 }];
    await indexSessions(db, claudeRoot);
    const expected = [
      ['toolu_edit1', 0, '/work/api/src/due.ts', 'edit', true, null],
      ['toolu_test1', 0, 'pnpm test', 'test', true, null],
      ['toolu_lint1', 0, 'pnpm lint | tail -5', 'lint', null, 'hidden'],
      ['toolu_types1', 0, 'pnpm typecheck', 'types', false, null],
      ['toolu_build1', 0, 'pnpm build', 'build', null, 'refused'],
      ['toolu_bench1', 0, 'pnpm bench', 'bench', null, 'no-result'],
      ['toolu_sleep1', 0, 'sleep 40; pnpm test', 'test', null, 'refused'],
      ['toolu_e2e1', 0, 'pnpm test:e2e', 'test', null, 'refused'],
      ['toolu_edit2', 0, '/work/api/src/zone.ts', 'edit', null, 'refused'],
      ['toolu_edit3', 0, '/work/api/tests/due.test.ts', 'edit', true, null],
      ['toolu_chain1', 0, 'pnpm lint && pnpm test', 'lint', true, null],
      ['toolu_chain1', 1, 'pnpm lint && pnpm test', 'test', true, null],
    ];
    expect(rows('claude:checks')).toEqual(expected);
    for (const row of sessionChecks(db, 'claude:checks'))
      expect(row).toMatchObject({ cwd: '/work/api', branch: 'fix/due-dates', files: null });
    // The file read again from its start (its agent rewrote it): the same rows, no more.
    db.prepare("UPDATE sessions SET indexed_offset = 0 WHERE id = 'claude:checks'").run();
    await indexSessions(db, claudeRoot);
    expect(rows('claude:checks')).toEqual(expected);
  });

  it('reads a Codex session, whose calls carry their result', async () => {
    const root = join(dir.path, 'codex');
    // Under today: MyPi looks for Codex sessions about a month back.
    const day = new Date().toISOString().slice(0, 10);
    const file = join(root, ...day.split('-'), `rollout-${day}T09-00-00-checks.jsonl`);
    await mkdir(dirname(file), { recursive: true });
    await copyFile(join(FIX, 'codex-0.163.0/synthetic-rollout-checks.jsonl'), file);
    await indexSessions(db, [{ agent: 'codex', root, since: 0 }]);
    const session = 'codex:01a1f6cb-7436-71f0-a56a-00000000c0de';
    expect(rows(session)).toEqual([
      ['patch-1', 0, '/work/api/src/due.ts', 'edit', true, null],
      ['exec-test1', 0, 'pnpm test', 'test', true, null],
      ['exec-lint1', 0, 'pnpm lint', 'lint', false, null],
      // Declined: it did not run. Before 0.33 this read as a command that passed.
      ['exec-test2', 0, 'pnpm test', 'test', null, 'refused'],
      ['exec-bench1', 0, 'pnpm bench', 'bench', false, null],
      ['patch-2', 0, '/work/api/src/zone.ts', 'edit', null, 'refused'],
      ['exec-chain1', 0, 'pnpm lint && pnpm test', 'lint', true, null],
      ['exec-chain1', 1, 'pnpm lint && pnpm test', 'test', true, null],
      ['exec-hidden1', 0, 'pnpm typecheck 2>&1 | tail -3', 'types', null, 'hidden'],
    ]);
    // The branch is the header's: Codex names it once.
    for (const row of sessionChecks(db, session))
      expect(row).toMatchObject({ cwd: '/work/api', branch: 'fix/due-dates' });
  });

  it('a command Codex was refused no longer reads as one that passed (the fix)', async () => {
    const root = join(dir.path, 'codex');
    await writeCodexRollout(root, 'declined', [
      codex.meta('declined', '/work/api'),
      codex.user('run the tests'),
      codex.item({
        type: 'CommandExecution',
        command: ['bash', '-lc', 'pnpm test'],
        status: 'declined',
        exit_code: null,
        aggregated_output: '',
      }),
      codex.item({
        type: 'CommandExecution',
        command: ['bash', '-lc', 'pnpm lint'],
        status: 'completed',
        exit_code: 0,
        aggregated_output: '',
      }),
    ]);
    await indexSessions(db, [{ agent: 'codex', root, since: 0 }]);
    // What learning reads: the declined command did not run; the one that passed says nothing.
    const window = await sessionWindow(db, 'codex:declined');
    expect(window?.transcript.split('\n').slice(1)).toEqual([
      '$ pnpm test',
      '  error: Declined: the command did not run.',
      '$ pnpm lint',
    ]);
  });

  it('keeps the branch for calls of a later pass, when only the header named it', async () => {
    const root = join(dir.path, 'codex');
    const file = await writeCodexRollout(root, 'later', [
      codex.meta('later', '/work/api', { git: { branch: 'fix/due-dates' } }),
      codex.item({ type: 'CommandExecution', command: ['bash', '-lc', 'pnpm test'], exit_code: 0 }),
    ]);
    const codexRoot = [{ agent: 'codex' as const, root, since: 0 }];
    await indexSessions(db, codexRoot);
    await append(file, {
      timestamp: new Date().toISOString(),
      ...codex.item({
        type: 'CommandExecution',
        command: ['bash', '-lc', 'pnpm lint'],
        exit_code: 1,
      }),
    });
    await indexSessions(db, codexRoot);
    expect(sessionChecks(db, 'codex:later').map((r) => [r.cmd, r.ok, r.branch, r.cwd])).toEqual([
      ['pnpm test', true, 'fix/due-dates', '/work/api'],
      ['pnpm lint', false, 'fix/due-dates', '/work/api'],
    ]);
  });

  it('records nothing for a paused session or one the person did not start', async () => {
    const root = join(dir.path, 'pi');
    const file = await writeSession(root, 's1', '/work/api', [userMsg('hello')]);
    await indexSessions(db, pi(root));
    db.prepare("UPDATE sessions SET paused = 1 WHERE id = 's1'").run();
    await append(file, bash('c1', 'pnpm test'), answer('c1', 'ok'));
    await indexSessions(db, pi(root));
    expect(rows('s1')).toEqual([]);
    // A sub-agent's session (Codex says so in its header) is skipped whole.
    const codexRoot = join(dir.path, 'codex');
    await writeCodexRollout(codexRoot, 'sub', [
      codex.meta('sub', '/work/api', { thread_source: 'subagent' }),
      codex.item({ type: 'CommandExecution', command: ['bash', '-lc', 'pnpm test'], exit_code: 0 }),
    ]);
    await indexSessions(db, [{ agent: 'codex', root: codexRoot, since: 0 }]);
    expect(rows('codex:sub')).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM session_checks').get()).toEqual({ n: 0 });
  });

  it('stores no secret a command held, and no command longer than a record takes', async () => {
    const root = join(dir.path, 'pi');
    const key = `sk-ant-${'a1B2c3D4'.repeat(5)}`;
    const long = `node -e "${'console.log(1);'.repeat(40)}"`;
    await writeSession(root, 's1', '/work/api', [
      bash('c1', `API_TOKEN=${key} pnpm test`),
      bash('c2', `curl -H "Authorization: Bearer ${key}" https://example.invalid/hook`),
      bash('c3', long),
      bash('c4', `${long} && pnpm test`),
    ]);
    await indexSessions(db, pi(root));
    const stored = sessionChecks(db, 's1');
    expect(JSON.stringify(stored)).not.toContain(key);
    expect(stored.map((row) => [row.checkKind, Array.from(row.cmd ?? '').length <= 300])).toEqual([
      ['test', true],
      [null, true],
      // Cut short, so it can never be read again with the repository's commands: no check.
      ['none', true],
      // A line too long to keep: the check keeps its own words.
      ['test', true],
    ]);
    expect(stored[0]!.cmd).toMatch(/^API_TOKEN=\[REDACTED\] pnpm test$/);
    // The third security review (F6): what the computer keeps of a line holds none of these.
    const hex = '0123456789abcdef0123456789abcdef';
    await writeSession(root, 's2', '/work/api', [
      bash('d1', 'pnpm test -- --token Zx81kq0PLm3nB7'),
      bash('d2', 'curl -u admin:S3cretPassw0rd https://example.invalid/run && pnpm test'),
      bash('d3', 'curl -H "Authorization: Basic YWRtaW46aHVudGVyMg==" https://example.invalid'),
      bash('d4', `pnpm test --api ${hex}`),
    ]);
    await indexSessions(db, pi(root));
    const kept = JSON.stringify(sessionChecks(db, 's2'));
    for (const secret of ['Zx81kq0PLm3nB7', 'S3cretPassw0rd', 'YWRtaW46aHVudGVyMg', hex])
      expect(kept).not.toContain(secret);
    expect(stored[2]!.cmd).toMatch(/…$/);
    expect(stored[3]!.cmd).toBe('pnpm test');
  });

  it('acted on a note: a file Pi wrote whole counts as an edit (the fix), as before for an edit', async () => {
    const root = join(dir.path, 'pi');
    const note = (text: string) =>
      Number(
        db
          .prepare(
            `INSERT INTO items(kind, project, type, text, source, created, updated)
             VALUES ('project', 'p1', 'fact', ?, 'user', 1, 1)`,
          )
          .run(text).lastInsertRowid,
      );
    const written = note('Time zones are set in src/zone.ts.');
    const edited = note('Due dates are computed in src/due.ts.');
    const other = note('Uploads retry in src/upload.ts.');
    const shown = Number(
      db
        .prepare('INSERT INTO recalls(session, at, refs, tokens) VALUES (?, ?, ?, 10)')
        .run('s1', 1, JSON.stringify([written, edited, other].map((id) => `m:${id}`)))
        .lastInsertRowid,
    );
    await writeSession(root, 's1', '/work/api', [
      userMsg('fix the due dates'),
      assistantMsg('on it', [
        { name: 'write', arguments: { path: 'src/zone.ts', content: 'x' } },
        { name: 'edit', arguments: { path: 'src/due.ts', oldText: 'a', newText: 'b' } },
      ]),
    ]);
    await indexSessions(db, pi(root));
    const applied = JSON.parse(
      String((db.prepare('SELECT applied FROM recalls WHERE id = ?').get(shown) as Row).applied),
    ) as string[];
    expect(applied.sort()).toEqual([`m:${written}`, `m:${edited}`].sort());
  });

  it('reads a command again with the repository’s own commands, and keeps its checks in place', async () => {
    const root = join(dir.path, 'pi');
    await writeSession(root, 's1', '/work/api', [
      bash('c1', './tools/verify && ./tools/cover | tail -3'),
      answer('c1', 'ok'),
      bash('c2', 'git status'),
      answer('c2', 'clean'),
      bash('c3', 'pnpm lint'),
      answer('c3', ''),
    ]);
    await indexSessions(db, pi(root));
    expect(rows('s1')).toEqual([
      ['c1', 0, './tools/verify && ./tools/cover | tail -3', null, null, 'hidden'],
      ['c2', 0, 'git status', null, true, null],
      ['c3', 0, 'pnpm lint', 'lint', true, null],
    ]);
    // The snapshot step sees every command it has not read, and the check.
    const open = openChecks(db);
    expect(open.map((row) => row.call)).toEqual(['c1', 'c2', 'c3']);
    const goals = {
      test: './tools/verify',
      candidates: [{ name: 'coverage', text: '# Metric\ncommand: ./tools/cover\n' }],
    };
    for (const row of open.slice(0, 2)) setChecks(db, row, checksIn(row.cmd ?? '', goals));
    // The first command held two of the repository's checks; the second is no check.
    expect(rows('s1')).toEqual([
      ['c1', 0, './tools/verify && ./tools/cover | tail -3', 'test', true, null],
      ['c1', 1, './tools/verify && ./tools/cover | tail -3', 'coverage', null, 'hidden'],
      ['c2', 0, 'git status', 'none', true, null],
      ['c3', 0, 'pnpm lint', 'lint', true, null],
    ]);
    // What is no check is never looked at again; a check is, until its snapshot is kept.
    expect(openChecks(db).map((row) => [row.call, row.part])).toEqual([
      ['c1', 0],
      ['c3', 0],
      ['c1', 1],
    ]);
    const [first, , , lint] = sessionChecks(db, 's1');
    setSnapshot(db, first!.id, {
      branch: 'fix/due-dates',
      head: 'a'.repeat(40),
      base: 'b'.repeat(40),
      files: [{ path: 'src/due.ts', id: 'c'.repeat(40) }],
      total: 1,
      clean: true,
    });
    setSnapshot(db, lint!.id, null);
    expect(openChecks(db).map((row) => [row.call, row.part])).toEqual([['c1', 1]]);
    expect(sessionChecks(db, 's1')[0]).toMatchObject({
      branch: 'fix/due-dates',
      head: 'a'.repeat(40),
      base: 'b'.repeat(40),
      files: [{ path: 'src/due.ts', id: 'c'.repeat(40) }],
      total: 1,
      clean: true,
    });
    // Nobody could look: an empty list, so the row is done, and it covers nothing.
    expect(sessionChecks(db, 's1')[3]).toMatchObject({ files: [], total: 0, clean: false });
  });

  it('a Claude Code helper session keeps working: a result with no call writes nothing', async () => {
    const root = join(dir.path, 'claude');
    await writeClaudeSession(root, 'c1', '/work/api', [
      claude.user('run the tests'),
      claude.assistant([claude.tool('Bash', { command: 'pnpm test' })]),
      claude.error('Exit code 1'),
    ]);
    await indexSessions(db, [{ agent: 'claude-code', root, since: 0 }]);
    // The helper's error names call `x`, not the command's: the command waits for its result.
    expect(sessionChecks(db, 'claude:c1').map((r) => [r.cmd, r.ok, r.why])).toEqual([
      ['pnpm test', null, null],
    ]);
  });
});
