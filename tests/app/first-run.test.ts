// The first-run page's choices and a finished run's ending (0.32, STEP6 R5 and R6), as pure
// functions: the page itself is in the page check.
import { expect, test } from 'vitest';
import { endingOf, pullRequestCommand, whatWorked } from '../../apps/web/src/research/ending.js';
import {
  agentToSend,
  budgetWords,
  draftsHere,
  formAgent,
  goalName,
  preselect,
  settingAgent,
  type AgentName,
} from '../../apps/web/src/start/first.js';

const agent = (
  name: AgentName,
  ready: boolean,
  models: string[] = [],
  own: string | null = null,
) => ({
  agent: name,
  ready,
  models: models.map((id) => ({ id, name: id })),
  default: own,
});

test('the agent: the setting names it when it is ready, else the first ready of Claude Code, Codex and Pi', () => {
  const all = [
    agent('pi', true, ['openai/gpt', 'anthropic/x'], 'anthropic/x'),
    agent('claude-code', true, ['claude-code/default']),
    agent('codex', true, ['codex/default']),
  ];
  expect(settingAgent(null)).toBeNull();
  expect(settingAgent('codex/gpt-6')).toBe('codex');
  expect(settingAgent('openai/gpt')).toBe('pi');
  expect(preselect(all, null)).toBe('claude-code');
  expect(preselect(all, 'codex/default')).toBe('codex');
  expect(preselect(all, 'openai/gpt')).toBe('pi');
  // The setting's agent cannot run: the first that can.
  expect(preselect([all[0]!, agent('claude-code', false), all[2]!], 'claude-code/opus')).toBe(
    'codex',
  );
  expect(preselect([agent('pi', false), agent('claude-code', false)], null)).toBeNull();
  // What Start sends: nothing when the setting names that agent, Pi by its model.
  expect(agentToSend(all, 'codex', 'codex/gpt-6')).toBeUndefined();
  expect(agentToSend(all, 'codex', null)).toBe('codex');
  expect(agentToSend(all, 'pi', null)).toBe('anthropic/x');
  expect(agentToSend([agent('pi', true, ['openai/gpt'], 'gone/model')], 'pi', null)).toBe(
    'openai/gpt',
  );
});

test('New run with no Pi model: a ready Claude Code or Codex does the work, and drafting cannot run (0.32)', () => {
  const pi = agent('pi', true, ['openai/gpt'], 'openai/gpt');
  const noPi = agent('pi', false);
  const claude = agent('claude-code', true, ['claude-code/default']);
  const codex = agent('codex', true, ['codex/default']);
  // Pi has a model: the research-model setting decides, as before.
  expect(formAgent([pi, claude, codex], null)).toBe('');
  // No Pi model: the first ready, in the order `mypi try` uses.
  expect(formAgent([noPi, claude, codex], null)).toBe('claude-code');
  expect(formAgent([noPi, agent('claude-code', false), codex], null)).toBe('codex');
  expect(formAgent([noPi, claude, codex], 'openai/gpt')).toBe('claude-code');
  // The setting names a ready agent: it decides ('' sends nothing).
  expect(formAgent([noPi, claude, codex], 'codex/default')).toBe('');
  // Nobody can run: the setting, and the check says why.
  expect(formAgent([noPi, agent('claude-code', false)], null)).toBe('');
  // Drafting runs on the chat model's agent, else the research model's, else Pi.
  expect(draftsHere([noPi, claude], {})).toBe(false);
  expect(draftsHere([pi, claude], { chatModel: null, researchModel: null })).toBe(true);
  expect(draftsHere([noPi, claude], { chatModel: 'claude-code/default' })).toBe(true);
  expect(draftsHere([noPi, claude], { chatModel: '', researchModel: 'claude-code/opus' })).toBe(
    true,
  );
  expect(draftsHere([pi, agent('codex', false)], { chatModel: 'codex/default' })).toBe(false);
});

test("the first budget in words, from the goal's spec", () => {
  const spec = '# Budget\nexperiments: 10   hours: 0.5   agents: 2   plateau: 6\n';
  expect(budgetWords(spec, 2, 'Claude Code')).toBe(
    'Up to 10 attempts or 30 minutes, 2 agents, using Claude Code.',
  );
  expect(budgetWords('experiments: 4\nhours: 3', 1, 'Pi')).toBe(
    'Up to 4 attempts or 3 hours, 1 agent, using Pi.',
  );
  expect(budgetWords('# Goal\nFaster.', 2, 'Codex')).toBe('2 agents, using Codex.');
});

test('the name a goal starts under: its own, unless a spec of that name says something else', () => {
  const goal = {
    name: 'test-time',
    text: 'command: node .mypi/research/test-time/time.mjs',
    files: [{ path: '.mypi/research/test-time/time.mjs', content: 'x' }],
  };
  expect(goalName(goal, [])?.name).toBe('test-time');
  // The same spec is started again under its name.
  expect(goalName(goal, [{ name: 'test-time', text: goal.text }])?.name).toBe('test-time');
  const renamed = goalName(goal, [
    { name: 'test-time', text: 'other' },
    { name: 'test-time-2', text: 'other too' },
  ])!;
  expect(renamed.name).toBe('test-time-3');
  expect(renamed.text).toBe('command: node .mypi/research/test-time-3/time.mjs');
  expect(renamed.files.map((f) => f.path)).toEqual(['.mypi/research/test-time-3/time.mjs']);
});

test('how a finished run ended, for What next', () => {
  const run = {
    state: 'done',
    kind: 'optimize',
    kept: 1,
    confirmation: null,
    checker: null,
  } as unknown as Parameters<typeof endingOf>[0];
  const confirmed = (verdict: string, effect: number | null = null) =>
    ({ verdict, line: `It was ${verdict}.`, effect }) as never;
  expect(endingOf(run)).toBe('gain');
  expect(endingOf({ ...run, state: 'stopped' })).toBe('gain');
  expect(endingOf({ ...run, state: 'running' })).toBeNull();
  expect(endingOf({ ...run, state: 'failed' })).toBeNull();
  expect(endingOf({ ...run, kind: 'explore' })).toBeNull();
  expect(endingOf({ ...run, kept: 0 })).toBe('none');
  expect(endingOf({ ...run, confirmation: confirmed('confirmed') })).toBe('gain');
  expect(endingOf({ ...run, confirmation: confirmed('not confirmed') })).toBe('none');
  expect(endingOf({ ...run, confirmation: confirmed('worse') })).toBe('none');
  // A Build that passed three times in three, which its second opinion did not agree with.
  const build = { ...run, kind: 'build', checker: 'codex/default' } as typeof run;
  expect(endingOf({ ...build, confirmation: confirmed('not confirmed', 3) })).toBe('objected');
  expect(endingOf({ ...build, confirmation: confirmed('not confirmed', 2) })).toBe('none');
  expect(endingOf({ ...build, confirmation: confirmed('confirmed', 3) })).toBe('gain');
  // The report's own line under What worked.
  expect(whatWorked('# x\n\n## What worked\n\n- Nothing beat the baseline.\n\n## Next\n')).toBe(
    'Nothing beat the baseline.',
  );
  expect(whatWorked('# x\n')).toBeNull();
  expect(whatWorked(null)).toBeNull();
});

test('What next offers a pull request with evidence beside the merge line (0.33)', () => {
  const run = {
    id: 'a1b2c3d4e5f60718',
    name: 'speed',
    created: 2,
    branch: 'mypi/speed',
    state: 'done',
    kind: 'optimize',
    kept: 1,
    confirmation: null,
    checker: null,
  } as unknown as Parameters<typeof pullRequestCommand>[0];
  expect(pullRequestCommand(run)).toBe('mypi research pr speed');
  // The command takes the newest run of a name: an older one goes by its id.
  expect(pullRequestCommand(run, [{ id: 'b', name: 'speed', created: 3 }])).toBe(
    'mypi research pr a1b2c3d4',
  );
  expect(pullRequestCommand(run, [{ id: 'b', name: 'speed', created: 1 }])).toBe(
    'mypi research pr speed',
  );
  expect(pullRequestCommand({ ...run, name: "Ann's run" })).toBe(
    `mypi research pr 'Ann'\\''s run'`,
  );
  // Only where there is a line to merge.
  expect(pullRequestCommand({ ...run, kept: 0 })).toBeNull();
  expect(pullRequestCommand({ ...run, branch: null })).toBeNull();
  expect(pullRequestCommand({ ...run, state: 'running' })).toBeNull();
});
