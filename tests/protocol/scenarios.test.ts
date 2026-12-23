import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  LIMITS,
  mergeOp,
  patchProblem,
  runScenario,
  SCENARIOS,
  SYNC_FEATURES,
  versionProblem,
  type MeResponse,
  type PushResult,
} from '@mypi/protocol';
import { runRecord } from '../helpers/evidence-cards.js';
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
      if (scenario.own) {
        // A person's own project exists on a server with private workspaces.
        await server.close();
        mkdirSync(join(dir.path, 'own'));
        server = await startBackend(join(dir.path, 'own'), 'MyPi Cloud', {
          privateWorkspaces: true,
        });
        if (!server.privateWorkspaces) return context.skip();
      }
      const names = Object.keys(scenario.people);
      const owner = names.find((n) => scenario.people[n] === 'owner')!;
      const people = new Map<string, { token: string; id: string }>();
      people.set(owner, await server.person(owner, `${owner}@example.com`));
      const token = people.get(owner)!.token;
      const project = scenario.own
        ? (await api<MeResponse>(server.base, token, 'GET', 'me', undefined, 3)).body.projects.find(
            (p) => p?.remote === 'me:',
          )!.id
        : (
            await api<{ id: string }>(server.base, token, 'POST', 'projects', {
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
  it('a run carries its evidence: a record evidenceProblem accepts, its paths judged by folder', () => {
    // 0.33 (`run-evidence`, and `evidence-post` for cards): both are features a server lists.
    expect(SYNC_FEATURES).toEqual(expect.arrayContaining(['run-evidence', 'evidence-post']));
    expect(LIMITS.evidence).toBe(24_000);
    const evidence = runRecord();
    expect(patchProblem('run', { name: 'speed', evidence })).toBeNull();
    // Judged whole, this path reads as a long random string; one folder name at a time it does not.
    const path = 'src/components/InvoiceHeader2024Layout.tsx';
    const named = { ...evidence, covers: { ...evidence.covers, files: [{ path, id: '' }] } };
    expect(patchProblem('run', { evidence: named })).toBeNull();
    expect(patchProblem('run', { branch: path })).toContain('seems to contain');
    // Anything evidenceProblem refuses, the run refuses: an unknown field, a secret, too much.
    expect(patchProblem('run', { evidence: { ...evidence, colour: 'red' } })).toContain(
      '"evidence" is not valid',
    );
    const token = ['ghp', 'abcdefghij0123456789'].join('_');
    const leaky = { ...evidence, goal: `Use ${token}` };
    expect(patchProblem('run', { evidence: leaky })).toContain('"evidence" is not valid');
    expect(patchProblem('run', { evidence: 'a card' })).toContain('not valid');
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
