import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AGENT_FIELDS,
  agentUid,
  agentUidWhat,
  FIELDS,
  LIMITS,
  mergeOp,
  patchProblem,
  rulesPrint,
  SYNC_FEATURES,
  UID,
  type AgentRecord,
} from '@mypi/protocol';
import { sha256Hex } from '../../packages/protocol/src/digest.js';

// 0.35 (STEP3 A1): your MyPi's page and rules, as records in your own `me:` project. The merge
// rules are in the scenario table (scenarios.test.ts); here are the ids and what a record holds.
const page: AgentRecord = { what: 'page', text: 'I own the web app.', at: 1 };
const team: AgentRecord = {
  what: 'team',
  team: 't_acme',
  on: true,
  answers: true,
  code: false,
  work: true,
  at: 1,
};
const project: AgentRecord = {
  what: 'project',
  project: 'github.com/acme/web',
  use: 'ask',
  at: 1,
};
const allow: AgentRecord = {
  what: 'allow',
  team: 't_acme',
  person: 'u_ben',
  project: 'github.com/acme/web',
  notes: true,
  about: false,
  at: 1,
};
const all = [page, team, project, allow];
const fields = (record: AgentRecord) => record as unknown as Record<string, unknown>;

describe('the ids of your MyPi’s records', () => {
  it('hold the person, what it is, and a hash of what it is about: this exact shape', () => {
    // Computers and servers of every release must build the same ones: never change these.
    expect(all.map((record) => agentUid('u_ann', record))).toEqual([
      'u_ann:page',
      `u_ann:team:${createHash('sha256').update('["t_acme"]').digest('hex').slice(0, 40)}`,
      `u_ann:project:${createHash('sha256').update('["github.com/acme/web"]').digest('hex').slice(0, 40)}`,
      `u_ann:allow:${createHash('sha256').update('["t_acme","u_ben","github.com/acme/web"]').digest('hex').slice(0, 40)}`,
    ]);
    expect(agentUid('u_ann', project)).toBe(
      'u_ann:project:32c94c8da727648990921b9912348b8b0f225cd2',
    );
  });

  it('are ids a server takes, also for the longest names, and say what they are', () => {
    const long = 'u'.repeat(64);
    for (const record of all) {
      const uid = agentUid(long, record);
      expect(uid).toMatch(UID);
      expect(agentUidWhat(long, uid)).toBe(record.what);
      expect(agentUidWhat('u_ben', uid)).toBeNull();
    }
    for (const uid of [
      'u_ann:pages',
      'u_ann:project:',
      'u_ann:project:acme',
      `u_ann:page:${'a'.repeat(40)}`,
      `u_ann:project:${'a'.repeat(40)}:x`,
      `u_ann:project:${'a'.repeat(39)}`,
      'u_ann',
    ])
      expect(agentUidWhat('u_ann', uid), uid).toBeNull();
  });

  it('change with what the record is about, never with what it says', () => {
    expect(agentUid('u_ann', { ...project, use: 'never', at: 9 })).toBe(agentUid('u_ann', project));
    expect(agentUid('u_ann', { ...allow, notes: false, about: true })).toBe(
      agentUid('u_ann', allow),
    );
    const others = [
      agentUid('u_ben', allow),
      agentUid('u_ann', { ...allow, person: 'u_chen' }),
      agentUid('u_ann', { ...allow, team: 't_beta' }),
      agentUid('u_ann', { ...allow, project: 'github.com/acme/api' }),
      agentUid('u_ann', allow),
    ];
    expect(new Set(others).size).toBe(others.length);
  });

  it('are hashed with SHA-256, as Node does it', () => {
    for (let n = 0; n < 300; n++) {
      const text = `${randomBytes(n).toString(n % 2 ? 'latin1' : 'base64')}${n % 5 ? '' : 'é漢😀'}`;
      expect(sha256Hex(text)).toBe(createHash('sha256').update(text).digest('hex'));
    }
  });
});

describe('the print of all your rules', () => {
  const a = {
    uid: `u_ann:allow:${'a'.repeat(40)}`,
    at: 300,
    deleted: true,
    data: { what: 'allow', at: 300 },
  };
  const p = {
    uid: 'u_ann:page',
    at: 100,
    deleted: false,
    data: { what: 'page', text: 'I own the web app.', at: 100 },
  };
  const w = {
    uid: `u_ann:project:${'b'.repeat(40)}`,
    at: 200,
    deleted: false,
    data: { what: 'project', project: 'github.com/acme/web', use: 'ask', at: 200 },
  };
  /** Worked out with `sha256sum`. A server and every release must get the same: never change it. */
  const PRINT = '5922d4cec914ff23e417b3d28de3a2ecff9edec2260f78c92a8771ea44c3cd92';
  const NONE = '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';

  it('is one fixed value for the same records, in whatever order they come', () => {
    for (const records of [
      [a, p, w],
      [a, w, p],
      [p, a, w],
      [p, w, a],
      [w, a, p],
      [w, p, a],
    ])
      expect(rulesPrint(records)).toBe(PRINT);
    expect(rulesPrint([])).toBe(NONE);
    // It leaves the list as it was, and what is left of a rule taken back does not matter: a server
    // keeps `what` and `at` of one, a computer nothing. Nor does the order of a record's fields.
    const { text, ...rest } = p.data;
    const list = [w, { ...p, data: { text, ...rest } }, { ...a, data: {} }];
    expect(rulesPrint(list)).toBe(PRINT);
    expect(list[0]).toBe(w);
  });

  for (const [what, records] of [
    ['one is missing, also the oldest', [a, w]],
    ['one taken back is missing', [p, w]],
    ['one is taken back', [a, p, { ...w, deleted: true }]],
    ['one is no longer taken back', [{ ...a, deleted: false }, p, w]],
    ['one was changed, by the smallest step', [a, { ...p, at: 101 }, w]],
    [
      'one says something else at the same time',
      [a, p, { ...w, data: { ...w.data, use: 'team' } }],
    ],
    ['two swapped their times', [a, { ...p, at: 200 }, { ...w, at: 100 }]],
    ['it is another person’s', [a, { ...p, uid: 'u_ben:page' }, w]],
    ['one is there twice', [a, p, p, w]],
    ['there is one more', [a, p, w, { uid: 'u_ann:other:x', at: 1, deleted: false, data: {} }]],
  ] as [string, Parameters<typeof rulesPrint>[0]][])
    it(`is another one when ${what}`, () => {
      expect(rulesPrint(records)).not.toBe(PRINT);
    });
});

describe('what a record of your MyPi holds', () => {
  it('each kind has exactly its own fields', () => {
    expect(SYNC_FEATURES).toEqual(expect.arrayContaining(['agent-page', 'threads']));
    for (const record of all) {
      expect(patchProblem('agent', fields(record)), record.what).toBeNull();
      for (const key of ['at', ...AGENT_FIELDS[record.what]]) {
        const { [key]: _gone, ...rest } = fields(record);
        expect(patchProblem('agent', rest), `${record.what} without ${key}`).toContain('needs');
      }
      // A field of another kind of record, with a value that would be right there.
      const other = Object.keys(FIELDS.agent).find((key) => !(key in record))!;
      const value = all.map((r) => fields(r)[other]).find((v) => v !== undefined);
      expect(patchProblem('agent', { ...fields(record), [other]: value })).toContain('has no');
    }
  });

  it('a page may be empty, has line breaks, and no more than 4,000 characters', () => {
    const says = (text: string) => patchProblem('agent', { ...fields(page), text });
    expect(says('')).toBeNull();
    expect(says('I own\n\t- the web app 👍️\n')).toBeNull();
    expect(says('x'.repeat(LIMITS.agentPage))).toBeNull();
    expect(says('x'.repeat(LIMITS.agentPage + 1))).toContain('not valid');
    for (const hidden of ['\r', '\u0000', '\u001b[31m', '\u200b', '\u202e', '\u2028'])
      expect(says(`I own${hidden} it`), JSON.stringify(hidden)).toContain('not valid');
    expect(says('The password is hunter2hunter2.')).toContain('seems to contain');
  });

  it('a rule about any project can be kept: its key is never taken for a secret', () => {
    for (const key of [
      'github.com/Acme/InvoiceHeader2024LayoutServiceForEurope9',
      `gitroot:${'0123456789abcdef'.repeat(4)}`,
      'folder:0a1b2c3d4e5f6a7b8c9d0e1f2a',
      'handbook:t_acme',
      'home:',
    ])
      expect(patchProblem('agent', { ...fields(project), project: key }), key).toBeNull();
  });

  it('someone else in the project never changes yours', () => {
    const op = (user: string, record: AgentRecord) => ({
      opId: 'x',
      kind: 'agent' as const,
      uid: agentUid(user, record),
      project: 'p1',
      patch: fields(record),
    });
    const mine = mergeOp(null, op('u_ann', project), {
      user: 'u_ann',
      role: 'owner',
      now: 5,
      key: 'me:',
      personal: true,
    });
    expect(mine).toMatchObject({ ok: true, action: 'create', next: { author: 'u_ann' } });
    if (!mine.ok || mine.action === 'none') throw new Error('not made');
    const stored = {
      kind: 'agent' as const,
      uid: agentUid('u_ann', project),
      project: 'p1',
      updatedBy: 'u_ann',
      seq: 1,
      updated: 5,
      ...mine.next,
    };
    expect(
      mergeOp(stored, op('u_ann', { ...project, use: 'team', at: 9 }), {
        user: 'u_ben',
        role: 'owner',
        now: 9,
        key: 'me:',
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining('Only its author') });
    expect(
      mergeOp(null, op('u_ann', project), { user: 'u_ben', role: 'owner', now: 9, key: 'me:' }),
    ).toMatchObject({ ok: false, error: expect.stringContaining('does not fit') });
  });
});
