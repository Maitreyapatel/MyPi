import { describe, expect, it } from 'vitest';
import {
  AGENTS,
  agentHomes,
  agentOf,
  agentOwnId,
  agentSessionId,
  childEnv,
  OTHER_AGENTS,
  SESSION_ID,
} from '@mypi/shared';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentFiles, codexHooksTrusted } from '../../apps/mypi/src/agents/config.js';
import { tempDir } from '../helpers/tmp.js';

// 0.23: one registry of what MyPi knows about each agent, used everywhere.
describe('the agent registry', () => {
  it('names each agent once: command, id prefix, learning setting, version floor', () => {
    for (const agent of OTHER_AGENTS) {
      const info = AGENTS[agent];
      expect(info.label).toBeTruthy();
      expect(info.floor).toMatch(/^\d+\.\d+\.\d+$/);
      expect(agentOf(agentSessionId(agent, 'abc123'))).toBe(agent);
      expect(agentOf(`tool:${agent}`)).toBe(agent);
      expect(agentOwnId(agentSessionId(agent, 'abc123'))).toBe('abc123');
    }
    expect(agentOf('session:4f2a')).toBe('pi');
    expect(AGENTS['claude-code'].resume('abc')).toBe('claude --resume abc');
    expect(AGENTS.codex.resume('abc')).toBe('codex resume abc');
  });

  it('accepts session ids of every agent, and nothing else', () => {
    for (const id of [
      '4f2a9c',
      'claude:11111111-2222-4333-8444-555555555555',
      'codex:01a1f6cb-7436',
    ])
      expect(SESSION_ID.test(id), id).toBe(true);
    for (const id of ['', 'abc', 'claude:', 'gemini:abcdef', '../etc/passwd', 'a b c d'])
      expect(SESSION_ID.test(id), id).toBe(false);
  });

  it("finds Claude Code's MCP config inside a chosen config folder", () => {
    expect(agentHomes({ HOME: '/h' })['claude-code'].config).toBe('/h/.claude.json');
    expect(agentFiles('claude-code', { HOME: '/h', CLAUDE_CONFIG_DIR: '/c' }).mcp).toBe(
      '/c/.claude.json',
    );
    expect(agentFiles('codex', { HOME: '/h', CODEX_HOME: '/x' })).toEqual({
      hooks: '/x/hooks.json',
      mcp: '/x/config.toml',
    });
  });

  it('starts programs without the variables of the Claude Code session MyPi runs in', () => {
    const env = childEnv(
      {
        PATH: '/bin',
        HOME: '/h',
        CLAUDECODE: '1',
        CLAUDE_CODE_SESSION_ID: 's',
        CLAUDE_CODE_MESSAGING_TOKEN: 't',
        CLAUDE_PID: '9',
        CLAUDE_CONFIG_DIR: '/c',
        ANTHROPIC_API_KEY: 'k',
      },
      { MYPI_HARNESS: '1' },
    );
    expect(env).toEqual({
      PATH: '/bin',
      HOME: '/h',
      CLAUDE_CONFIG_DIR: '/c',
      ANTHROPIC_API_KEY: 'k',
      MYPI_HARNESS: '1',
    });
  });

  it("knows whether Codex trusts MyPi's hooks, from Codex's own record", async () => {
    const dir = await tempDir('mypi-trust-');
    try {
      const home = join(dir.path, 'codex');
      mkdirSync(home);
      const env = { HOME: dir.path, CODEX_HOME: home };
      const hooks = join(home, 'hooks.json');
      const hook = (command: string) => ({ hooks: [{ type: 'command', command }] });
      writeFileSync(
        hooks,
        JSON.stringify({
          hooks: {
            SessionStart: [hook('say hi'), hook('/bin/mypi hook codex')],
            Stop: [hook('/bin/mypi hook codex')],
          },
        }),
      );
      const state = (key: string) => `[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = "x"\n`;
      writeFileSync(join(home, 'config.toml'), state(`${hooks}:session_start:1:0`));
      // The new Stop hook is not trusted yet.
      expect(codexHooksTrusted(env)).toBe(false);
      writeFileSync(
        join(home, 'config.toml'),
        state(`${hooks}:session_start:1:0`) + state(`${hooks}:stop:0:0`),
      );
      expect(codexHooksTrusted(env)).toBe(true);
      writeFileSync(hooks, JSON.stringify({ hooks: { SessionStart: [hook('say hi')] } }));
      expect(codexHooksTrusted(env)).toBeNull();
    } finally {
      await dir.cleanup();
    }
  });
});
