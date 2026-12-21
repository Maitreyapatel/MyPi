// The background service's `/memory/settings` (0.33, the third security review, F8): "post evidence
// always" is the person's choice. A request that names an agent never changes it; every other
// setting works as before.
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

  it('takes it from the person, and other settings from anyone, as before', () => {
    expect(settings({ patch: { 'evidence-post': 'always' } }).evidencePost).toBe('always');
    expect(settings({ patch: { extraction: false }, agent: 'claude-code' }).extraction).toBe(false);
    // Reading names no change: an agent may read.
    expect(settings({ agent: 'pi' }).evidencePost).toBe('always');
  });
});
