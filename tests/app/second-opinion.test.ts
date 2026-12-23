// 0.35: who gives the second opinion on a teammate's request. MyPi takes one by itself, so only one that can
// answer here now, and never the model that does the work. The first real request got Pi, which had no
// sign-in there: its silence stood on the evidence as "Not confirmed".
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Memory } from '@mypi/memory';
import { noteModel } from '../../apps/mypi/src/model-health.js';
import { chooseChecker, type CheckerInput } from '../../apps/mypi/src/daemon/second-opinion.js';
import { tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let asked: string[];
beforeEach(async () => {
  dir = await tempDir('mypi-checker-');
  for (const name of ['agent', 'vault']) mkdirSync(join(dir.path, name));
  memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 'sessions') });
  asked = [];
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
/** Who is chosen when these can run here. */
const choose = (doer: string, can: string[], more: Partial<CheckerInput> = {}) =>
  chooseChecker({
    ...{ db: memory.db, agentDir: join(dir.path, 'agent'), doer },
    runs: async (ref) => {
      asked.push(ref);
      return can.includes(ref);
    },
    ...more,
  });
const refused = (provider: string, model: string, error: string) =>
  noteModel(memory.db, { provider, model }, error);

it('another agent that can run here goes first, then Pi, with its model', async () => {
  const all = ['claude-code/default', 'codex/default', 'pi', 'claude-code/opus'];
  expect(await choose('claude-code/sonnet', all)).toBe('codex/default');
  expect(await choose('codex/default', all)).toBe('claude-code/default');
  expect(await choose('openai/gpt-6.1-sol', all)).toBe('claude-code/default');
  expect(await choose('claude-code/sonnet', ['pi'])).toBe('pi');
});

it('one that was refused at its last call is not taken, until it answers again', async () => {
  refused('codex', 'default', '401 Unauthorized');
  expect(await choose('claude-code/sonnet', ['codex/default', 'pi'])).toBe('pi');
  noteModel(memory.db, { provider: 'codex', model: 'default' }, null);
  expect(await choose('claude-code/sonnet', ['codex/default', 'pi'])).toBe('codex/default');
  // Pi, by the model it would answer with.
  writeFileSync(
    join(dir.path, 'agent', 'settings.json'),
    JSON.stringify({ defaultProvider: 'openai', defaultModel: 'gpt-6.1-sol' }),
  );
  refused('openai', 'gpt-6.1-sol', '401 Unauthorized');
  expect(await choose('claude-code/default', ['pi'])).toBeNull();
});

it('no other agent: another model of the one at work, never the same by any of its names', async () => {
  const claude = ['claude-code/opus', 'claude-code/sonnet'];
  expect(await choose('claude-code/sonnet', claude)).toBe('claude-code/opus');
  for (const same of ['claude-code/opus', 'claude-code/claude-opus-5-5', 'claude-code/opus[1m]'])
    expect(await choose(same, claude), same).toBe('claude-code/sonnet');
  refused('claude-code', 'opus', 'There is an issue with the selected model (opus).');
  expect(await choose('claude-code/sonnet', claude)).toBeNull();
  const models = () => ['codex/default', 'codex/gpt-6.2-sol', 'codex/gpt-6.1-mini'];
  const codex = models();
  expect(await choose('codex/gpt-6.2-sol', codex, { models })).toBe('codex/gpt-6.1-mini');
  // Which model "default" is only the agent knows, so none can be said to be another one.
  asked = [];
  expect(await choose('claude-code/default', claude)).toBeNull();
  expect(asked).toEqual(['codex/default', 'pi']);
});

it('the one its person set, or none: they chose who reads their code', async () => {
  expect(await choose('claude-code/sonnet', ['codex/default', 'pi'], { set: 'pi' })).toBe('pi');
  expect(await choose('claude-code/sonnet', ['codex/default'], { set: 'codex' })).toBe(
    'codex/default',
  );
  expect(await choose('claude-code/sonnet', ['pi'], { set: 'codex/default' })).toBeNull();
});
