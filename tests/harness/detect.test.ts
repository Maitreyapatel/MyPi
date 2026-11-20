import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentModel, agentModels, atLeast, detect, forgetDetected } from '@mypi/harness';
import { fakeAgents } from '../helpers/fake-agents.js';
import { tempDir } from '../helpers/tmp.js';

// 0.23: what MyPi can do with each agent here, asked of the programs themselves.
let dir: { path: string; cleanup: () => Promise<void> };
beforeEach(async () => {
  dir = await tempDir('mypi-detect-');
  forgetDetected();
});
afterEach(async () => {
  await dir.cleanup();
});
const envWith = (bin: string, extra: Record<string, string> = {}) => ({
  PATH: `${bin}:/usr/bin:/bin`,
  HOME: join(dir.path, 'home'),
  ...extra,
});

describe('detect', () => {
  it('a signed-in, recent agent can be run; memory works with any version', async () => {
    const bin = fakeAgents(dir.path, { claude: {}, codex: { version: '0.150.2' } });
    const claude = await detect('claude-code', envWith(bin));
    expect(claude).toMatchObject({
      version: '2.1.327',
      signedIn: true,
      auth: 'claude.ai',
      can: { memory: true, watch: true, run: true },
      why: null,
    });
    const codex = await detect('codex', envWith(bin));
    expect(codex).toMatchObject({
      version: '0.150.2',
      signedIn: true,
      auth: 'ChatGPT',
      can: { memory: true, watch: true, run: false },
      why: 'Update Codex to 0.163.0 or newer: `codex update`.',
    });
  });

  it('names the one fix: install, or sign in', async () => {
    const bin = fakeAgents(dir.path, { codex: { signedIn: false } });
    expect((await detect('claude-code', envWith(bin))).why).toBe('Install Claude Code.');
    const codex = await detect('codex', envWith(bin));
    expect(codex).toMatchObject({ signedIn: false, can: { run: false } });
    expect(codex.why).toBe('Sign in to Codex: `codex login`.');
  });

  it('says when an API key bills Claude Code instead of the subscription', async () => {
    const bin = fakeAgents(dir.path, { claude: { signedIn: false } });
    const claude = await detect('claude-code', envWith(bin, { ANTHROPIC_API_KEY: 'sk-test' }));
    expect(claude).toMatchObject({ signedIn: true, auth: 'api key', can: { run: true } });
  });

  it('compares versions part by part', () => {
    expect(atLeast('2.1.327', '2.1.327')).toBe(true);
    expect(atLeast('2.1.400', '2.1.327')).toBe(true);
    expect(atLeast('2.10.0', '2.9.9')).toBe(true);
    expect(atLeast('0.99.0', '0.163.0')).toBe(false);
  });
});

describe('models', () => {
  it("Claude Code's names, and the models Codex lists for this person, as agent/model ids", () => {
    const env = envWith('/nowhere', { CODEX_HOME: join(dir.path, 'codex') });
    expect(agentModels('claude-code', env).map((m) => m.id)).toEqual([
      'claude-code/default',
      'claude-code/fable',
      'claude-code/opus',
      'claude-code/sonnet',
      'claude-code/haiku',
    ]);
    expect(agentModels('codex', env)).toEqual([
      { id: 'codex/default', name: 'Codex (its default model)' },
    ]);
    mkdirSync(join(dir.path, 'codex'));
    writeFileSync(
      join(dir.path, 'codex', 'models_cache.json'),
      JSON.stringify({
        models: [
          { slug: 'gpt-6.1-sol', display_name: 'GPT-6.1-Sol', visibility: 'list', priority: 5 },
          { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', priority: 1 },
          { slug: 'gpt-reserve', visibility: 'hide', priority: 4 },
          { slug: 'bad slug;rm', visibility: 'list', priority: 2 },
        ],
      }),
    );
    expect(agentModels('codex', env).map((m) => m.id)).toEqual([
      'codex/default',
      'codex/gpt-6.2-sol',
      'codex/gpt-6.1-sol',
    ]);
  });

  it('a model id names its agent; Pi models are not theirs', () => {
    expect(agentModel('claude-code/opus')).toEqual({ agent: 'claude-code', model: 'opus' });
    expect(agentModel('codex/default')).toEqual({ agent: 'codex', model: null });
    expect(agentModel('anthropic/claude-opus-5-5')).toBeNull();
    expect(agentModel('openai-codex/gpt-6.1-sol')).toBeNull();
    expect(agentModel(null)).toBeNull();
  });
});
