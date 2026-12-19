import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  mergeOp,
  patchProblem,
  runScenario,
  SCENARIOS,
  versionProblem,
  type PushResult,
} from '@mypi/protocol';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { tempDir } from '../helpers/tmp.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend;
beforeEach(async () => {
  dir = await tempDir();
  server = await startBackend(dir.path);
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});

describe('the sync rules, as examples every server must pass', () => {
  for (const scenario of SCENARIOS)
    it(scenario.name, async (context) => {
      if (scenario.personal && !server.personal) return context.skip();
      const names = Object.keys(scenario.people);
      const owner = names.find((n) => scenario.people[n] === 'owner')!;
      const people = new Map<string, { token: string; id: string }>();
      people.set(owner, await server.person(owner, `${owner}@example.com`));
      const project = (
        await api<{ id: string }>(server.base, people.get(owner)!.token, 'POST', 'projects', {
          name: 'api',
          remote: `github.com/acme/${randomBytes(4).toString('hex')}`,
        })
      ).body.id;
      if (scenario.personal) server.personal!(project);
      for (const name of names.filter((n) => n !== owner))
        people.set(
          name,
          await server.person(
            name,
            `${name}@example.com`,
            scenario.people[name] ? { project, by: people.get(owner)!.token } : undefined,
          ),
        );
      const problems = await runScenario(scenario, {
        id: (name) => people.get(name)!.id,
        push: async (name, op) => {
          const opId = randomBytes(9).toString('base64url');
          const res = await api<{ results: PushResult[] }>(
            server.base,
            people.get(name)!.token,
            'POST',
            'push',
            { ops: [{ ...op, opId, project }] },
          );
          return res.body.results[0]!;
        },
      });
      expect(problems).toEqual([]);
    });
});

describe('protocol helpers', () => {
  it('a patch with an unknown field, a wrong value or a secret is refused in words', () => {
    expect(patchProblem('note', { text: 'ok', type: 'fact' })).toBeNull();
    expect(patchProblem('note', { colour: 'red' })).toContain('no field "colour"');
    expect(patchProblem('note', { type: 'poem' })).toContain('"type" is not valid');
    // 0.29: a run's kind is one of the three kinds of run.
    for (const kind of ['optimize', 'build', 'explore'])
      expect(patchProblem('run', { name: 'speed', kind })).toBeNull();
    expect(patchProblem('run', { kind: 'poem' })).toContain('"kind" is not valid');
    // 0.30: a run's measured attempts are flat rows, at most 40.
    const row = { n: 1, change: 'Cache the config', measured: 15, base: 16, result: 'discarded' };
    expect(patchProblem('run', { tried: [row, { ...row, n: 2, cause: null }] })).toBeNull();
    expect(patchProblem('run', { tried: Array.from({ length: 40 }, () => row) })).toBeNull();
    expect(patchProblem('run', { tried: Array.from({ length: 41 }, () => row) })).toContain(
      '"tried" is not valid',
    );
    expect(patchProblem('run', { tried: [{ ...row, runs: [15, 16] }] })).toContain('not valid');
    expect(patchProblem('run', { tried: row })).toContain('not valid');
    expect(patchProblem('run', { playbook: [{ section: 'x', text: { deep: 1 } }] })).toContain(
      'not valid',
    );
    expect(patchProblem('comment', { on: 'note:n1', text: 'password = hunter2hunter2' })).toContain(
      'seems to contain',
    );
  });
  it('a repeated delete changes nothing, and people outside a project are refused', () => {
    const op = { opId: 'x', kind: 'note' as const, uid: 'n1', project: 'p1', deleted: true };
    expect(mergeOp(null, op, { user: 'u1', role: 'member', now: 1 })).toEqual({
      ok: true,
      action: 'none',
    });
    expect(mergeOp(null, op, { user: 'u1', role: null, now: 1 })).toMatchObject({ ok: false });
  });
  it('says in words when a client and a server cannot talk', () => {
    expect(versionProblem({ api: 2, oldestApi: 1 })).toBeNull();
    expect(versionProblem({})).toBeNull();
    expect(versionProblem({ api: 4, oldestApi: 4 })).toContain('newer MyPi');
  });
});
