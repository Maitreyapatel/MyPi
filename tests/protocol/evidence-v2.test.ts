// Version 2 of the evidence record (0.34, STEP2 R10, feature `evidence-2`): version 1 and two
// lists, the team rules for the changed files and who knows the area. Each version has exactly its
// own fields. Made-up people and a made-up repository: Ann, Chen, Dara, acme/api.
import { describe, expect, it } from 'vitest';
import {
  EVIDENCE_LIMITS,
  EVIDENCE_VERSION_2,
  evidenceProblem,
  evidenceV1,
  fitEvidence,
  patchProblem,
  SYNC_FEATURES,
  type EvidenceRule,
  type EvidenceV2,
} from '@mypi/protocol';
import { evidenceProblem as fromShared, evidenceV1 as v1FromShared } from '@mypi/shared';
import { rulesRecord, runRecord } from '../helpers/evidence-cards.js';

/** A token no real service made, put together here so the file itself holds no secret. */
const TOKEN = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
const rule = (n: number, more: Partial<EvidenceRule> = {}): EvidenceRule => ({
  n,
  uid: `n_${String(n).padStart(16, '0')}`,
  first: `Rule number ${n}.`,
  author: 'Chen',
  paths: ['src/test/**'],
  had: n % 2 === 1,
  ...more,
});
/** The version 2 record with one change made to a copy of it. */
const changed = (change: (e: EvidenceV2) => void): EvidenceV2 => {
  const e = rulesRecord();
  change(e);
  return e;
};

describe('evidenceProblem takes both versions, each with exactly its own fields', () => {
  it('takes a version 1 record and a version 2 record, from the protocol and through @mypi/shared', () => {
    expect(evidenceProblem(runRecord())).toBeNull();
    expect(evidenceProblem(rulesRecord())).toBeNull();
    expect(fromShared(rulesRecord())).toBeNull();
    expect(evidenceProblem({ ...rulesRecord(), rules: [], knows: [] })).toBeNull();
    expect(EVIDENCE_VERSION_2).toBe(2);
    expect(SYNC_FEATURES).toContain('evidence-2');
  });

  it('refuses a field of the other version, and one it does not know', () => {
    expect(evidenceProblem({ ...runRecord(), rules: [] })).toBe(
      'The evidence has no field "rules".',
    );
    const { rules: _rules, ...noRules } = rulesRecord();
    expect(evidenceProblem(noRules)).toBe('The evidence lacks the field "rules".');
    const { knows: _knows, ...noKnows } = rulesRecord();
    expect(evidenceProblem(noKnows)).toBe('The evidence lacks the field "knows".');
    expect(evidenceProblem({ ...rulesRecord(), colour: 'red' })).toBe(
      'The evidence has no field "colour".',
    );
    expect(evidenceProblem(changed((e) => Object.assign(e.rules[0]!, { text: 'x' })))).toBe(
      'The evidence has no field "rules[0].text".',
    );
    expect(evidenceProblem(changed((e) => Object.assign(e.knows[1]!, { score: 3 })))).toBe(
      'The evidence has no field "knows[1].score".',
    );
    const { had: _had, ...noHad } = rulesRecord().rules[0]!;
    expect(evidenceProblem(changed((e) => (e.rules[0] = noHad as EvidenceRule)))).toBe(
      'The evidence lacks the field "rules[0].had".',
    );
  });

  it('refuses 6 rules, 3 teammates, and a rule whose number is not its place', () => {
    expect(EVIDENCE_LIMITS).toMatchObject({
      rules: 5,
      rule: 200,
      rulePaths: 8,
      knows: 2,
      why: 200,
    });
    const five = changed((e) => (e.rules = [1, 2, 3, 4, 5].map((n) => rule(n))));
    expect(evidenceProblem(five)).toBeNull();
    expect(evidenceProblem({ ...five, rules: [...five.rules, rule(6)] })).toBe(
      'The evidence field "rules" is not valid.',
    );
    expect(
      evidenceProblem(changed((e) => e.knows.push({ name: 'Bob', why: 'wrote 1 rule for db/' }))),
    ).toBe('The evidence field "knows" is not valid.');
    expect(evidenceProblem(changed((e) => (e.rules[1]!.n = 3)))).toBe(
      'The evidence field "rules[1].n" is not valid.',
    );
    expect(evidenceProblem(changed((e) => (e.rules = [rule(2)])))).toBe(
      'The evidence field "rules[0].n" is not valid.',
    );
  });

  it('refuses a wrong value in a rule or a teammate, and names the field', () => {
    const cases: [string, EvidenceV2][] = [
      ['rules[0].uid', changed((e) => (e.rules[0]!.uid = 'two words'))],
      ['rules[0].uid', changed((e) => (e.rules[0]!.uid = ''))],
      ['rules[0].first', changed((e) => (e.rules[0]!.first = ''))],
      ['rules[0].first', changed((e) => (e.rules[0]!.first = 'x'.repeat(201)))],
      ['rules[0].author', changed((e) => (e.rules[0]!.author = 'x'.repeat(121)))],
      ['rules[0].had', changed((e) => Object.assign(e.rules[0]!, { had: 'yes' }))],
      // A rule with no paths is never listed; a pattern is as a note's `paths` takes it.
      ['rules[0].paths', changed((e) => (e.rules[0]!.paths = []))],
      ['rules[0].paths', changed((e) => (e.rules[0]!.paths = ['../outside/**']))],
      ['rules[0].paths', changed((e) => (e.rules[0]!.paths = ['/etc/**']))],
      ['rules[0].paths', changed((e) => (e.rules[0]!.paths = ['a/', 'a/']))],
      [
        'rules[0].paths',
        changed(
          (e) =>
            (e.rules[0]!.paths = Array(9)
              .fill(0)
              .map((_, i) => `d${i}/`)),
        ),
      ],
      ['knows[0].name', changed((e) => (e.knows[0]!.name = ''))],
      ['knows[0].why', changed((e) => (e.knows[0]!.why = ''))],
      ['knows[0].why', changed((e) => (e.knows[0]!.why = 'x'.repeat(201)))],
    ];
    for (const [field, value] of cases)
      expect(evidenceProblem(value), field).toBe(`The evidence field "${field}" is not valid.`);
  });

  it('refuses a hidden character or a secret in every new text, and says where', () => {
    const texts: [string, (e: EvidenceV2, s: string) => void][] = [
      ['rules[0].first', (e, s) => (e.rules[0]!.first = `Reset it${s}`)],
      ['rules[0].author', (e, s) => (e.rules[0]!.author = `Chen${s}`)],
      ['knows[0].name', (e, s) => (e.knows[0]!.name = `Chen${s}`)],
      ['knows[0].why', (e, s) => (e.knows[0]!.why = `wrote 1 rule${s}`)],
    ];
    for (const hidden of ['\u202e', '\u200b', '\n', '\u001b[31m'])
      for (const [field, put] of texts)
        expect(evidenceProblem(changed((e) => put(e, hidden))), field).toBe(
          `The evidence field "${field}" holds a control character or one that hides text.`,
        );
    for (const [field, put] of texts)
      expect(evidenceProblem(changed((e) => put(e, ` ${TOKEN}`))), field).toBe(
        `The evidence field "${field}" seems to contain an API key or token.`,
      );
    // A pattern is judged as `pathsProblem` judges it, one folder name at a time.
    expect(evidenceProblem(changed((e) => (e.rules[0]!.paths = [`keys/${TOKEN}/`])))).toBe(
      'The evidence field "rules[0].paths" is not valid.',
    );
    expect(
      evidenceProblem(changed((e) => (e.rules[0]!.paths = ['src/InvoiceHeader2024Layout/**']))),
    ).toBeNull();
  });

  it('takes the uid of a rule made from a review, and keeps the rule when it fits a record', () => {
    // Long and random, as the server makes them: read as a secret, such a rule was left off every
    // card (found on GitHub, 0.34). A secret of a known form is still refused there.
    const uid = 'rule-4102938475-1-kQ7vTz2mXw9RbL4c';
    const made = changed((e) => (e.rules[0]!.uid = uid));
    expect(evidenceProblem(made)).toBeNull();
    expect(fitEvidence(made).rules.map((r) => r.uid)).toEqual(made.rules.map((r) => r.uid));
    expect(patchProblem('run', { name: 'speed', evidence: made })).toBeNull();
    const token = changed((e) => (e.rules[0]!.uid = TOKEN));
    expect(evidenceProblem(token)).toBe(
      'The evidence field "rules[0].uid" seems to contain an API key or token.',
    );
    expect(fitEvidence(token).rules).toHaveLength(made.rules.length - 1);
  });

  it('a run record carries either version: the same rules as for a card', () => {
    expect(patchProblem('run', { name: 'speed', evidence: rulesRecord() })).toBeNull();
    expect(
      patchProblem('run', {
        evidence: { ...rulesRecord(), rules: [1, 2, 3, 4, 5, 6].map((n) => rule(n)) },
      }),
    ).toContain('"evidence" is not valid');
  });
});

describe('fitEvidence keeps version 2', () => {
  it('good lists stay the same, and a record fit once fits again unchanged', () => {
    const fit = fitEvidence(rulesRecord());
    expect(fit.rules).toEqual(rulesRecord().rules);
    expect(fit.knows).toEqual(rulesRecord().knows);
    expect(fitEvidence(runRecord()).v).toBe(1);
    expect(fitEvidence(fit)).toEqual(fit);
    expect(Object.keys(fit)[0]).toBe('v');
  });

  it('cuts to the limits, leaves out what cannot be shared, and numbers the rules again', () => {
    const e = changed((x) => {
      x.rules = [
        rule(1, { uid: 'two words' }),
        rule(2, { paths: ['../up/**', 'src/test/'] }),
        rule(3, { paths: ['/abs/**'] }),
        rule(4, { first: `Use ${TOKEN}` }),
        rule(5, {
          first: 'A rule\nwith two lines and a hidden\u202emark.',
          author: `Bob ${TOKEN}`,
        }),
        rule(6),
        rule(7),
        rule(8),
        rule(9),
        rule(2),
      ];
      x.knows = [
        { name: 'Chen', why: `wrote 1 rule for ${TOKEN}/` },
        { name: 'Dara', why: 'shared 2 notes about src/' },
        { name: 'Dara', why: 'twice' },
        { name: 'Eve', why: 'wrote 1 rule for db/' },
        { name: 'Finn', why: 'wrote 1 rule for ops/' },
      ];
    });
    const fit = fitEvidence(e);
    expect(evidenceProblem(fit)).toBeNull();
    expect(fit.v).toBe(2);
    expect(fit.rules.map((r) => [r.n, r.uid])).toEqual([
      [1, rule(2).uid],
      [2, rule(5).uid],
      [3, rule(6).uid],
      [4, rule(7).uid],
      [5, rule(8).uid],
    ]);
    expect(fit.rules[0]!.paths).toEqual(['src/test/']);
    expect(fit.rules[1]).toMatchObject({
      first: 'A rule with two lines and a hiddenmark.',
      author: null,
    });
    expect(fit.knows).toEqual([
      { name: 'Dara', why: 'shared 2 notes about src/' },
      { name: 'Eve', why: 'wrote 1 rule for db/' },
    ]);
  });

  it('a record over the size limit loses its lists last, from their end', () => {
    const e = changed((x) => {
      x.rules = [1, 2, 3, 4, 5].map((n) =>
        rule(n, { paths: Array.from({ length: 8 }, (_, i) => `${'d'.repeat(190)}${n}${i}/`) }),
      );
      x.covers.files = Array.from({ length: 200 }, (_, i) => ({
        path: `src/${'f'.repeat(250)}${i}.ts`,
        id: '',
      }));
      x.covers.total = 200;
    });
    const fit = fitEvidence(e);
    expect(evidenceProblem(fit)).toBeNull();
    expect(fit.covers.files.length).toBeLessThan(200);
    expect(fit.covers.total).toBe(200);
    expect(fit.rules).toHaveLength(5);
  });
});

describe('evidenceV1: what a server without evidence-2 gets', () => {
  it('the record without its two lists, as version 1', () => {
    const one = evidenceV1(rulesRecord());
    expect(one).toEqual(runRecord());
    expect(Object.keys(one)).toEqual(Object.keys(runRecord()));
    expect(evidenceProblem(one)).toBeNull();
    expect(v1FromShared(rulesRecord())).toEqual(one);
    // A version 1 record is returned as it is.
    const record = runRecord();
    expect(evidenceV1(record)).toBe(record);
  });
});
