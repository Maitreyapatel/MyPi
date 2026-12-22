import { afterAll, beforeAll, expect, test } from 'vitest';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  codexApprovals,
  hookCommand,
  withAllowed,
  withHooks,
  withNewHooks,
} from '../../apps/mypi/src/agents/config.js';
import { mypiPaths, pickContext } from '@mypi/shared';
import { MYPI, mypi, testEnv, type Env } from '../helpers/cli.js';
import { claude, writeClaudeSession } from '../helpers/sessions.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

test('hooks merge next to the person’s own, once, and come out cleanly', () => {
  const mine = { hooks: [{ type: 'command', command: 'notify-send hi' }] };
  const start = { model: 'opus', hooks: { UserPromptSubmit: [mine] } };
  const once = withHooks(start, 'claude-code', '/bin/mypi hook claude-code');
  const twice = withHooks(once, 'claude-code', '/bin/mypi hook claude-code');
  expect(twice).toEqual(once);
  const prompts = (twice.hooks as Record<string, unknown[]>).UserPromptSubmit!;
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).toEqual(mine);
  expect(Object.keys(twice.hooks as object).sort()).toEqual(
    ['PreCompact', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit'].sort(),
  );
  // 0.34: the edit hook runs only for the agent's editing tools.
  expect((twice.hooks as Record<string, unknown[]>).PreToolUse).toEqual([
    {
      matcher: 'Edit|Write|MultiEdit|NotebookEdit',
      hooks: [{ type: 'command', command: '/bin/mypi hook claude-code', timeout: 2 }],
    },
  ]);
  expect(
    (withHooks({}, 'codex', '/bin/mypi hook codex').hooks as Record<string, unknown[]>).PreToolUse,
  ).toEqual([
    {
      matcher: 'apply_patch|Edit|Write',
      hooks: [{ type: 'command', command: '/bin/mypi hook codex', timeout: 2 }],
    },
  ]);
  expect(withHooks(twice, 'claude-code', null)).toEqual(start);
  // Codex's hooks are a separate agent's: removing Claude's leaves them.
  const both = withHooks(once, 'codex', '/bin/mypi hook codex');
  expect(withHooks(both, 'claude-code', null)).toEqual(
    withHooks(start, 'codex', '/bin/mypi hook codex'),
  );
  const allowed = withAllowed({ permissions: { allow: ['Bash(ls)'] } }, true);
  expect((allowed.permissions as { allow: string[] }).allow).toContain('mcp__mypi__memory_search');
  expect(withAllowed(allowed, false)).toEqual({ permissions: { allow: ['Bash(ls)'] } });
});

test('an agent an older MyPi connected gets the new hooks only, where nothing moves (0.34)', () => {
  const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'check-bash' }] };
  // As 0.33 wrote it: MyPi's five hooks, and the person's own before a shell command.
  const older = withHooks({ hooks: { PreToolUse: [mine] } }, 'codex', '/bin/mypi hook codex');
  (older.hooks as Record<string, unknown[]>).PreToolUse = [mine];
  const next = withNewHooks(older, 'codex')!;
  const hooks = next.hooks as Record<string, unknown[]>;
  expect(hooks.PreToolUse).toEqual([
    mine,
    {
      matcher: 'apply_patch|Edit|Write',
      hooks: [{ type: 'command', command: '/bin/mypi hook codex', timeout: 2 }],
    },
  ]);
  expect({ ...hooks, PreToolUse: [mine] }).toEqual(older.hooks);
  expect(withNewHooks(next, 'codex')).toBeNull();
  // A hook of 0.33's set the person took out stays out: only events new since then are added.
  const without = { hooks: { ...(older.hooks as Record<string, unknown[]>) } };
  delete without.hooks.SessionStart;
  const added = withNewHooks(without, 'codex')!.hooks as Record<string, unknown[]>;
  expect(added.SessionStart).toBeUndefined();
  expect(added.PreToolUse).toEqual(hooks.PreToolUse);
  // Events already in the set this memory recorded are never added again.
  const all = [
    'SessionStart',
    'UserPromptSubmit',
    'PreCompact',
    'Stop',
    'SessionEnd',
    'PreToolUse',
  ];
  expect(withNewHooks(older, 'codex', all)).toBeNull();
  // Not connected by MyPi: nothing to bring up to date.
  expect(withNewHooks({ hooks: { PreToolUse: [mine] } }, 'codex')).toBeNull();
  expect(withNewHooks({}, 'claude-code')).toBeNull();
});

test('Codex: MyPi’s tools run without asking, except starting a research run', () => {
  const toml =
    'model = "x"\n\n[mcp_servers.mypi]\ncommand = "mypi"\nargs = ["mcp-server"]\n\n[tui]\nx = 1\n';
  const next = codexApprovals(toml);
  expect(next).toContain(
    '[mcp_servers.mypi]\ndefault_tools_approval_mode = "approve"\ncommand = "mypi"',
  );
  expect(next).toContain('[mcp_servers.mypi.tools.research_start]\napproval_mode = "prompt"');
  expect(next).toContain('[tui]\nx = 1');
  expect(codexApprovals(next)).toBe(next);
  expect(codexApprovals('model = "x"\n')).toBe('model = "x"\n');
});

test('the hook command passes on MyPi’s own folders when they are set', () => {
  const cmd = hookCommand('codex', {
    HOME: '/h',
    MYPI_DATA_DIR: "/data dir/it's",
  } as NodeJS.ProcessEnv);
  expect(cmd).toMatch(/^env MYPI_DATA_DIR='\/data dir\/it'\\''s' .* hook codex$/);
});

let dir: Awaited<ReturnType<typeof tempDir>>;
let env: Env;
let repo: string;
const read = (path: string) => readFileSync(path, 'utf8');
/** Stand-ins for `claude` and `codex`: they log their arguments and do what `mcp add|remove` does. */
function fakeAgents(bin: string, log: string) {
  mkdirSync(bin, { recursive: true });
  const script = (body: string) => `#!/usr/bin/env node
const fs = require('fs'); const path = require('path');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, path.basename(process.argv[1]) + ' ' + args.join(' ') + '\\n');
${body}`;
  writeFileSync(
    join(bin, 'claude'),
    script(`const file = path.join(process.env.HOME, '.claude.json');
const j = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
j.mcpServers ??= {};
// As Claude Code 2.1.352 reads it: \`-e\` takes every word up to \`--\`, so the name comes first.
const named = args[1] === 'add' && args[args[2] === '--scope' ? 4 : 2] === 'mypi';
if (args[1] === 'add' && !named) { console.error('Invalid environment variable format: mypi'); process.exit(1); }
if (args[1] === 'add') j.mcpServers.mypi = { command: args[args.indexOf('--') + 1], args: args.slice(args.indexOf('--') + 2) };
if (args[1] === 'remove') { if (!j.mcpServers.mypi) process.exit(1); delete j.mcpServers.mypi; }
fs.writeFileSync(file, JSON.stringify(j));`),
  );
  writeFileSync(
    join(bin, 'codex'),
    script(`const file = path.join(process.env.HOME, '.codex', 'config.toml');
fs.mkdirSync(path.dirname(file), { recursive: true });
let t = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
t = t.replace(/\\n?\\[mcp_servers\\.mypi[^\\]]*\\][^\\[]*/g, '');
if (args[1] === 'add') t += '\\n[mcp_servers.mypi]\\ncommand = "' + args[args.indexOf('--') + 1] + '"\\n';
fs.writeFileSync(file, t);`),
  );
  for (const name of ['claude', 'codex']) chmodSync(join(bin, name), 0o755);
}
beforeAll(async () => {
  dir = await tempDir('mypi-connect-');
  const bin = join(dir.path, 'bin');
  env = testEnv(dir.path);
  env.PATH = `${bin}:${env.PATH}`;
  fakeAgents(bin, join(dir.path, 'agents.log'));
  repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  await mypi(env, repo, 'setup');
  const claudeDir = join(env.HOME, '.claude');
  mkdirSync(claudeDir, { recursive: true });
  writeFileSync(
    join(claudeDir, 'settings.json'),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } }),
  );
  // A Claude Code session from last week, to show the history preview.
  const lastWeek = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  await writeClaudeSession(join(claudeDir, 'projects'), 'old-1', repo, [
    claude.user('we deploy with make ship', { timestamp: lastWeek }),
    claude.assistant([claude.text('Noted.')], { timestamp: lastWeek }),
  ]);
}, 60_000);
afterAll(async () => {
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await dir.cleanup();
});

test('mypi connect: dry run, connect both, run again, then remove', async () => {
  const settings = join(env.HOME, '.claude', 'settings.json');
  const before = read(settings);
  const dry = await mypi(env, repo, 'connect', '--dry-run');
  expect(dry).toContain('Claude Code (dry run, nothing changes):');
  expect(dry).toContain('would add hooks that bring your notes to each prompt');
  expect(read(settings)).toBe(before);
  expect(existsSync(join(env.HOME, '.claude.json'))).toBe(false);

  const out = await mypi(env, repo, 'connect', '--backfill');
  expect(out).toContain('History: 1 session from the 30 days before');
  expect(out).toContain('Learning from the history');
  expect(out).toContain('trust MyPi’s hooks');
  const claudeSettings = JSON.parse(read(settings)) as {
    hooks: Record<string, unknown[]>;
    permissions: { allow: string[] };
  };
  // The person's own Stop hook stays, next to MyPi's (0.23: a finished turn shows on Sessions).
  expect(JSON.stringify(claudeSettings.hooks.Stop)).toContain('say done');
  expect(claudeSettings.hooks.Stop).toHaveLength(2);
  expect(JSON.stringify(claudeSettings.hooks.UserPromptSubmit)).toMatch(/hook claude-code"/);
  expect(claudeSettings.permissions.allow).toContain('mcp__mypi__memory_save');
  expect(read(`${settings}.before-mypi`)).toBe(before);
  const mcp = JSON.parse(read(join(env.HOME, '.claude.json'))) as {
    mcpServers: { mypi: { args: string[] } };
  };
  expect(mcp.mcpServers.mypi.args.slice(-3)).toEqual(['mcp-server', '--agent', 'claude-code']);
  const toml = read(join(env.HOME, '.codex', 'config.toml'));
  expect(toml).toContain('default_tools_approval_mode = "approve"');
  expect(read(join(env.HOME, '.codex', 'hooks.json'))).toMatch(/hook codex"/);
  const settingsOut = await mypi(env, repo, 'settings');
  expect(settingsOut).toMatch(/learn-from-claude-code\s+on/);
  expect(settingsOut).toMatch(/learn-from-codex\s+on/);
  // doctor exits 1 here (no model login in a test), so read its output directly.
  const doctor = spawnSync(MYPI, ['doctor'], { env, cwd: repo, encoding: 'utf8' }).stdout;
  expect(doctor).toMatch(
    /✓ Claude Code: connected \(tools, notes with each prompt, team rules at each edit\)/,
  );
  // 0.34: the edit hook as Claude Code runs it, from its own settings: its matcher names Write,
  // and its command keeps the path the edit names for the session.
  const edit = claudeSettings.hooks.PreToolUse!.find((e) =>
    JSON.stringify(e).includes('hook claude-code'),
  ) as { matcher: string; hooks: { command: string; timeout: number }[] };
  expect(edit.matcher.split('|')).toContain('Write');
  const ran = spawnSync('sh', ['-c', edit.hooks[0]!.command], {
    env,
    cwd: repo,
    encoding: 'utf8',
    input: JSON.stringify({
      session_id: 'cc-edit',
      cwd: repo,
      hook_event_name: 'PreToolUse',
      tool_name: 'Write',
      tool_input: { file_path: join(repo, 'tests', 'a.test.ts'), content: 'x' },
    }),
  });
  expect({ status: ran.status, out: ran.stdout }).toEqual({ status: 0, out: '' });
  const db = new DatabaseSync(join(pickContext(mypiPaths(env))!.vault, 'mypi.sqlite'), {
    readOnly: true,
  });
  try {
    expect(
      db.prepare("SELECT path FROM session_edits WHERE session = 'claude:cc-edit'").all(),
    ).toEqual([{ path: 'tests/a.test.ts' }]);
  } finally {
    db.close();
  }

  // Connecting again changes nothing: one MyPi hook per event.
  await mypi(env, repo, 'connect', '--no-backfill');
  const again = JSON.parse(read(settings)) as { hooks: Record<string, unknown[]> };
  expect(again.hooks.UserPromptSubmit).toHaveLength(1);

  const removed = await mypi(env, repo, 'connect', '--remove');
  expect(removed).toContain('Your notes stay');
  expect(JSON.parse(read(settings))).toEqual(JSON.parse(before));
  expect(
    (JSON.parse(read(join(env.HOME, '.claude.json'))) as { mcpServers: object }).mcpServers,
  ).toEqual({});
  expect(read(join(env.HOME, '.codex', 'config.toml'))).not.toContain('mcp_servers.mypi');
  expect(await mypi(env, repo, 'settings')).toMatch(/learn-from-codex\s+off/);
}, 60_000);
