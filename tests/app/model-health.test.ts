// 0.35: a model that is chosen and signed in, and still cannot run. Found with real accounts: Pi was
// called ready while its OpenAI sign-in had expired, and Codex while its default model was refused.
// What came of the last call is remembered (its kind and when, never a word of the provider), and
// doctor, Settings and Your MyPi say it until a call works again.
import { afterEach, beforeEach, expect, test } from 'vitest';
import { join } from 'node:path';
import { openDb } from '@mypi/memory';
import { agentCheck, notRefused, refusedWords } from '../../apps/mypi/src/commands/basics.js';
import {
  hearSession,
  modelTroubles,
  noteModel,
  troubleOf,
} from '../../apps/mypi/src/model-health.js';
import { contextLlm } from '../../apps/mypi/src/models.js';
import { configureAgent, fakeOpenAI } from '../helpers/fake-openai.js';
import { tempDir } from '../helpers/tmp.js';

const PI = { provider: 'openai', model: 'gpt-6.1-sol' };
const CODEX = { provider: 'codex', model: 'default' };
const EXPIRED =
  'OAuth refresh failed for openai: OpenAI OAuth token request failed (400): { "error": "invalid_grant" }';
const NOT_YOURS =
  "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.";

let dir: Awaited<ReturnType<typeof tempDir>>;
let db: ReturnType<typeof openDb>;
beforeEach(async () => {
  dir = await tempDir('mypi-model-health-');
  db = openDb(join(dir.path, 'mypi.sqlite'));
});
afterEach(async () => {
  db.close();
  await dir.cleanup();
});
const refs = () => modelTroubles(db).map((t) => `${t.ref} ${t.kind}`);

test('a refused sign-in and a refused model are remembered, by kind and time, without a word of theirs', () => {
  noteModel(db, PI, EXPIRED);
  noteModel(db, CODEX, NOT_YOURS);
  expect(refs().sort()).toEqual(['codex/default model', 'openai login']);
  const kept = JSON.stringify(db.prepare("SELECT value FROM meta WHERE key LIKE 'models.%'").all());
  expect(kept).not.toMatch(/invalid_grant|ChatGPT|supported|OAuth/i);
  // A sign-in stops every model of its provider; a name stops only itself.
  const troubles = modelTroubles(db);
  expect(troubleOf(troubles, { provider: 'openai', model: 'gpt-6-luna' })?.ref).toBe('openai');
  expect(troubleOf(troubles, { provider: 'codex', model: 'gpt-6.2-sol' })).toBeUndefined();
  expect(troubleOf(troubles, null)).toBeUndefined();
});

test('what says neither changes nothing; a call that works ends it', () => {
  noteModel(db, PI, EXPIRED);
  for (const passing of ['429 Too many requests', 'fetch failed', 'aborted', 'model error'])
    noteModel(db, PI, passing);
  expect(refs()).toEqual(['openai login']);
  // Another provider's model works: that says nothing of this one.
  noteModel(db, CODEX, null);
  expect(refs()).toEqual(['openai login']);
  // The sign-in is good again, and the model is refused: only that is left to say.
  noteModel(db, PI, 'The model `gpt-6.1-sol` does not exist or you do not have access to it.');
  expect(refs()).toEqual(['openai/gpt-6.1-sol model']);
  noteModel(db, PI, null);
  expect(modelTroubles(db)).toEqual([]);
});

test('a session that was stopped before its model answered says nothing', () => {
  noteModel(db, PI, EXPIRED);
  const heard = (model: typeof PI, error: string | null) => noteModel(db, model, error);
  const usage = { input: 0, output: 0, cost: 0 };
  hearSession(heard, PI, { error: null, toolCalls: 0, usage });
  expect(refs()).toEqual(['openai login']);
  hearSession(heard, PI, { error: null, toolCalls: 1, usage });
  expect(refs()).toEqual([]);
});

test('each says what is wrong and the one thing to do', () => {
  const said = (model: typeof PI, error: string) => {
    db.exec('DELETE FROM meta');
    noteModel(db, model, error);
    const { text, fix } = modelTroubles(db)[0]!;
    return `${text} ${fix}`;
  };
  expect(said(PI, EXPIRED)).toBe(
    "openai refused Pi's sign-in. Start `mypi` and type /login to sign in again.",
  );
  expect(said(PI, 'model_not_found')).toBe(
    'Pi may not use the model openai/gpt-6.1-sol. Start `mypi` and type /model to choose another.',
  );
  expect(said(CODEX, NOT_YOURS)).toBe(
    "Your account may not use Codex's default model. Change `model` in ~/.codex/config.toml to one your account has.",
  );
  expect(said({ provider: 'codex', model: 'gpt-5' }, 'model_not_found')).toBe(
    "Your account may not use Codex's model gpt-5. Choose another in Settings, such as `codex/default`.",
  );
  expect(said({ provider: 'claude-code', model: 'opus' }, 'Not logged in')).toBe(
    "Claude Code's sign-in was refused. Run `claude auth login`.",
  );
});

test('doctor counts Pi as ready only while its model was not refused', () => {
  const pi = { ok: true, label: 'Model: openai/gpt-6.1-sol', fix: '' };
  expect(notRefused(pi, PI, modelTroubles(db))).toBe(pi);
  noteModel(db, PI, EXPIRED);
  const troubles = modelTroubles(db);
  expect(refusedWords(troubles[0]!)).toContain('(just now)');
  expect(agentCheck(notRefused(pi, PI, troubles), [])).toEqual({
    state: 'bad',
    lines: [
      '✗ An agent to do the work: none can run yet, so fix one below',
      "    ○ Pi: openai refused Pi's sign-in (just now). Start `mypi` and type /login to sign in again.",
    ],
  });
  // Without a model it already says the one thing to do.
  const none = { ok: false, label: 'Model login', fix: 'Log in.' };
  expect(notRefused(none, null, troubles)).toBe(none);
});

test('a real call through Pi tells both: refused, then working', async () => {
  let refuse = true;
  const llm = await fakeOpenAI(() =>
    refuse ? { status: 401, error: 'Incorrect API key provided' } : { text: 'yes' },
  );
  try {
    const agentDir = join(dir.path, 'agent');
    await configureAgent(agentDir, llm.url);
    const model = await contextLlm(agentDir, null, {
      heard: (used, error) => noteModel(db, used, error),
    });
    await expect(model!.complete('s', 'u')).rejects.toThrow('The model call failed');
    expect(refs()).toEqual(['fixture login']);
    refuse = false;
    expect((await model!.complete('s', 'u')).text).toBe('yes');
    expect(refs()).toEqual([]);
  } finally {
    await llm.close();
  }
});
