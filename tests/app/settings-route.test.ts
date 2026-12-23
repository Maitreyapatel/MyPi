// The background service's `/memory/settings` (0.33, the third security review, F8): "post evidence
// always" is the person's choice, and so (0.34) is sending how team rules are used. A request that
// names an agent never changes either; every other setting works as before.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { Memory } from '@mypi/memory';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { tempDir } from '../helpers/tmp.js';

let dir: { path: string; cleanup: () => Promise<void> };
let memory: Memory;
let settings: (body: Record<string, unknown>) => Record<string, unknown>;

beforeEach(async () => {
  dir = await tempDir();
  memory = Memory.open({ vault: dir.path, sessions: join(dir.path, 'sessions') });
  const routes = new Map<string, (body: Record<string, unknown>) => unknown>();
  memoryRoutes({
    memory,
    routes,
    jobs: { queue: async () => undefined, extractSoon: () => {} },
    events: { emit: () => {}, on: () => () => {} },
  } as unknown as DaemonContext);
  settings = (body) => routes.get('/memory/settings')!(body) as Record<string, unknown>;
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});

describe('/memory/settings', () => {
  it('refuses a change of evidence-post from a request that names an agent', () => {
    for (const agent of ['claude-code', 'codex', 'pi', ''])
      for (const patch of [{ 'evidence-post': 'always' }, { evidencePost: 'always' }])
        expect(() => settings({ patch, agent }), `${agent} ${JSON.stringify(patch)}`).toThrow(
          'Only you choose whether MyPi posts evidence.',
        );
    expect(settings({}).evidencePost ?? 'ask').toBe('ask');
    // With another setting in the same request: nothing of it is changed either.
    expect(() =>
      settings({ patch: { 'evidence-post': 'never', extraction: false }, agent: 'codex' }),
    ).toThrow('Only you choose');
    expect(settings({}).extraction).not.toBe(false);
  });

  it('refuses a change of team-share-use from a request that names an agent (0.34)', () => {
    // On unless the person turns it off.
    expect(settings({}).teamShareUse ?? true).toBe(true);
    for (const agent of ['claude-code', 'codex', 'pi', ''])
      for (const patch of [{ 'team-share-use': false }, { teamShareUse: false }])
        expect(() => settings({ patch, agent }), `${agent} ${JSON.stringify(patch)}`).toThrow(
          'Only you choose whether MyPi sends how team rules are used.',
        );
    expect(settings({}).teamShareUse ?? true).toBe(true);
    // The person turns it off and on; an agent may read it.
    expect(settings({ patch: { 'team-share-use': false } }).teamShareUse).toBe(false);
    expect(settings({ agent: 'codex' }).teamShareUse).toBe(false);
    expect(settings({ patch: { teamShareUse: true } }).teamShareUse).toBe(true);
  });

  it('refuses a change of agent-answers-per-day from a request that names an agent (0.35)', () => {
    for (const agent of ['claude-code', 'codex', 'pi', ''])
      for (const patch of [{ 'agent-answers-per-day': 500 }, { agentAnswersPerDay: 500 }])
        expect(() => settings({ patch, agent }), `${agent} ${JSON.stringify(patch)}`).toThrow(
          'Only you choose how many answers your MyPi sends by itself.',
        );
    expect(settings({}).agentAnswersPerDay).toBeUndefined();
    expect(settings({ patch: { 'agent-answers-per-day': 5 } }).agentAnswersPerDay).toBe(5);
  });

  it('takes it from the person, and other settings from anyone, as before', () => {
    expect(settings({ patch: { 'evidence-post': 'always' } }).evidencePost).toBe('always');
    expect(settings({ patch: { extraction: false }, agent: 'claude-code' }).extraction).toBe(false);
    // Reading names no change: an agent may read.
    expect(settings({ agent: 'pi' }).evidencePost).toBe('always');
  });
});
