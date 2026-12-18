import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  agentCannotRun,
  cannotRunError,
  providerMessage,
  runCoordinator,
  type AgentOptions,
  type AgentResult,
} from '@mypi/research';
import { AGENT_LABEL, agentCouldNotRun, UserError } from '@mypi/shared';
import { empty, setup } from '../helpers/research.js';

// What the first timed first runs (0.32) printed: Pi's sign-in had expired, and Codex's config
// named a model the account cannot use.
const PI_OAUTH =
  'OAuth refresh failed for openai: OpenAI OAuth token request failed (400): {\n  "error": "invalid_grant"\n}';
const CODEX_MODEL =
  '{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The \'gpt-6.1-sol\' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found","subreason":"model_not_in_accessible_catalog"}}';
// Claude Code's own words for a CLI that is signed out, or whose sign-in expired.
const CLAUDE_SIGNED_OUT = 'Invalid API key · Please run /login';
const CLAUDE_EXPIRED =
  'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. Please obtain a new token or refresh your existing token."}}';

test('recognises an agent that cannot run: its sign-in or its model', () => {
  const login = [
    PI_OAUTH,
    CLAUDE_SIGNED_OUT,
    CLAUDE_EXPIRED,
    'Not logged in · Please run /login',
    'Not logged in to openai.',
    'Login required.',
    'Authentication required for this request',
    'Incorrect API key provided: sk-abc***. You can find your API key in your account settings.',
    '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
    'Unauthorized',
    'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header',
    'Request failed with status code 401',
    '401 {"error":{"message":"Your token has been revoked."}}',
    'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
  ];
  for (const message of login)
    expect(agentCannotRun(message), message).toMatchObject({ kind: 'login' });
  const model = [
    CODEX_MODEL,
    'model_not_found',
    'Model openai/gpt-9 is not available.',
    'The model `gpt-5` does not exist or you do not have access to it.',
    'No model is selected for this context. Start mypi, use /login and /model, then run again.',
    "There's an issue with the selected model (claude-x). It may not exist or you may not have access to it.",
  ];
  for (const message of model)
    expect(agentCannotRun(message), message).toMatchObject({ kind: 'model' });
  // In the provider's own words, JSON unwrapped to its message.
  expect(agentCannotRun(CODEX_MODEL)).toEqual({
    kind: 'model',
    message: "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.",
  });
  expect(agentCannotRun(PI_OAUTH)).toEqual({
    kind: 'login',
    message:
      'OAuth refresh failed for openai: OpenAI OAuth token request failed (400): { "error": "invalid_grant" }',
  });
  expect(agentCannotRun(CLAUDE_EXPIRED)?.message).toBe(
    'OAuth token has expired. Please obtain a new token or refresh your existing token.',
  );
});

test('a crash in the repository, a failed test or a busy provider never reads as "cannot run"', () => {
  const others = [
    // The crash notes the other tests store.
    'agent did not submit',
    'agent stopped responding',
    'agent ran out of time',
    'model error',
    'Codex failed',
    'Claude Code failed',
    'Claude Code stopped (exit 1).',
    'Claude Code offered its own tools (Bash, Read); MyPi stopped it.',
    'metric command exited 1',
    'metric missing',
    'The metric printed no number.',
    'The metric exited 1.',
    'The metric\n  printed no number.',
    'no changes',
    'read-only files changed',
    'broke the check (`npm test` exited 1)',
    'Three experiments in a row failed inside MyPi. See coordinator.log.',
    'Connection reset by peer',
    // Provider limits are waited out, not failed.
    'You have hit your ChatGPT usage limit (plus plan). Try again in ~40 min.',
    '429 Too Many Requests',
    'Rate limit reached for requests',
    // Tests and code of the repository.
    'FAIL test/login.test.js > signs in > rejects a wrong password\nAssertionError: expected 401 to be 200',
    "AssertionError: expected 'Unauthorized' to equal 'OK'",
    'Tests: 1 failed, 400 passed, 401 total',
    "TypeError: Cannot read properties of undefined (reading 'model')",
    "Error: The model file 'weights.bin' does not exist",
    'model.json does not exist',
    // A network hiccup or a busy model passes.
    'OAuth refresh failed for openai: fetch failed',
    'The model is overloaded. Please try again later.',
    '',
  ];
  for (const message of others) expect(agentCannotRun(message), message).toBeNull();
});

test('the error says which agent could not run, in its words, then the one thing to do', () => {
  expect(cannotRunError('openai-codex', agentCannotRun(PI_OAUTH)!)).toBe(
    'Pi could not run: OAuth refresh failed for openai: OpenAI OAuth token request failed (400): { "error": "invalid_grant" }. Run `mypi`, type /login and sign in again, then run it again.',
  );
  expect(cannotRunError('fixture', agentCannotRun(PI_OAUTH)!, 'mypi-dev')).toContain(
    'Run `mypi-dev`, type /login',
  );
  expect(cannotRunError('claude-code', agentCannotRun(CLAUDE_SIGNED_OUT)!)).toBe(
    'Claude Code could not run: Invalid API key · Please run /login. Run `claude auth login`, then run it again.',
  );
  expect(cannotRunError('codex', agentCannotRun(CODEX_MODEL)!)).toBe(
    "Codex could not run: The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account. Codex's model is not available to your account: change `model` in ~/.codex/config.toml, or pick another model when you start, then run it again.",
  );
  expect(cannotRunError('codex', agentCannotRun('401 Unauthorized')!)).toBe(
    'Codex could not run: 401 Unauthorized. Run `codex login`, then run it again.',
  );
  // Long words are cut to about 200 characters.
  const long = providerMessage(`Not logged in: ${'x'.repeat(400)}`);
  expect(Array.from(long)).toHaveLength(200);
  expect(long.endsWith('…')).toBe(true);
  expect(cannotRunError('codex', { kind: 'login', message: long })).toContain('x… Run `codex');
});

// 0.32: the run page offers only Run again for such a run, and no Resume in its header.
test('the page tells such a failure apart from its error, for every agent', () => {
  for (const provider of ['openai-codex', 'claude-code', 'codex']) {
    const error = cannotRunError(provider, agentCannotRun(PI_OAUTH)!);
    expect(agentCouldNotRun({ state: 'failed', error }), error).toBe(true);
    expect(agentCouldNotRun({ state: 'running', error })).toBe(false);
  }
  expect(Object.values(AGENT_LABEL).sort()).toEqual(['Claude Code', 'Codex', 'Pi']);
  for (const error of [
    'Three experiments in a row failed inside MyPi. See coordinator.log.',
    'The baseline failed: metric command exited 1',
    'keeps crashing',
    null,
  ])
    expect(agentCouldNotRun({ state: 'failed', error })).toBe(false);
});

/** A stand-in agent whose every attempt fails with this error, or throws it. */
const failing =
  (error: string, calls: { n: number }, how: 'error' | 'throw' = 'error') =>
  async (o: AgentOptions): Promise<AgentResult> => {
    calls.n++;
    o.onStart?.({ steer: () => {}, abort: () => {} });
    // Each attempt takes a moment, as a real one does, so two lanes overlap.
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (how === 'throw') throw new UserError(error);
    return { ...empty(), error };
  };

test('an agent that cannot run ends the run as failed at once, with its error and fix', async () => {
  const cases: [provider: string, error: string, how: 'error' | 'throw', said: string][] = [
    ['fixture', PI_OAUTH, 'error', cannotRunError('fixture', agentCannotRun(PI_OAUTH)!)],
    ['codex', CODEX_MODEL, 'error', cannotRunError('codex', agentCannotRun(CODEX_MODEL)!)],
    [
      'claude-code',
      CLAUDE_SIGNED_OUT,
      'error',
      cannotRunError('claude-code', agentCannotRun(CLAUDE_SIGNED_OUT)!),
    ],
    // Pi with no sign-in at all throws before the model is called.
    [
      'fixture',
      'Not logged in to openai.',
      'throw',
      'Pi could not run: Not logged in to openai. Run `mypi`, type /login and sign in again, then run it again.',
    ],
  ];
  for (const [provider, error, how, said] of cases) {
    const { dir, db, store, task, deps } = await setup('experiments: 10   agents: 2   plateau: 6');
    const calls = { n: 0 };
    try {
      const final = await runCoordinator(task.id, {
        ...deps,
        model: { ...deps.model, provider },
        agent: failing(error, calls, how),
      });
      expect(final, error).toMatchObject({ state: 'failed', error: said });
      // One attempt, or two when the second agent failed the same way at the same moment.
      expect(calls.n).toBeGreaterThanOrEqual(1);
      expect(calls.n).toBeLessThanOrEqual(2);
      const crashed = store.experiments(task.id).filter((e) => e.status === 'crashed');
      expect(crashed.length).toBeGreaterThanOrEqual(1);
      expect(crashed.length).toBeLessThanOrEqual(2);
      expect(final.focus?.headline).toBe(`${said.split(' could not run')[0]} could not run`);
      const report = readFileSync(join(deps.artifacts, task.id, 'report.md'), 'utf8');
      expect(report).toContain(`**The run failed:** ${said}`);
    } finally {
      db.close();
      await dir.cleanup();
    }
  }
}, 90_000);

test('an attempt that breaks for another reason goes on as before; the ending says nothing was measured', async () => {
  const { dir, db, store, task, deps } = await setup('experiments: 10   agents: 1   plateau: 3');
  const calls = { n: 0 };
  try {
    const final = await runCoordinator(task.id, {
      ...deps,
      agent: failing('model error', calls),
    });
    // Three attempts broke, as many as the plateau: the run ended as done, as it did before.
    expect(calls.n).toBe(3);
    expect(store.experiments(task.id).map((e) => e.status)).toEqual([
      'crashed',
      'crashed',
      'crashed',
    ]);
    // Stored raw; only the words people read change.
    expect(final).toMatchObject({ state: 'done', stopReason: 'no improvement in 3 experiments' });
    expect(final.focus?.headline).toBe('No attempt got as far as a measurement: model error.');
    expect(final.focus?.narrative).toBe(
      'All 3 attempts ended before MyPi could measure a change (3 attempts in a row ended before a measurement).',
    );
    const report = readFileSync(join(deps.artifacts, task.id, 'report.md'), 'utf8');
    expect(report).toContain(
      '**Result:** No attempt got as far as a measurement: model error. 3 attempts (3 crashed).',
    );
    expect(report).toContain('Ended because: 3 attempts in a row ended before a measurement.');
    expect(report).toContain(
      '## What worked\n\n- No attempt got as far as a measurement: model error.',
    );
    expect(report).not.toContain('(0.0%)');
    expect(report).not.toContain('no improvement in');
  } finally {
    db.close();
    await dir.cleanup();
  }
}, 60_000);
