// The new-run form's setup check (apps/web/src/research/check.ts): what a check of a spec found,
// which spec it was of, and when the form may start the run.
import { expect, test } from 'vitest';
import {
  beginCheck,
  checkOf,
  endCheck,
  mayStart,
  type CheckReply,
} from '../../apps/web/src/research/check.js';

test('Start waits for the setup check, or for the person to say start anyway', () => {
  const begun = beginCheck('/code/api', 'speed', '# Goal\nFaster.', 1);
  const reply = (change: Partial<CheckReply> = {}): CheckReply => ({
    ok: true,
    line: 'Checked: setup 4 s, metric 12 (1 s).',
    problems: [],
    notes: [],
    details: { problems: [], notes: [] },
    ...change,
  });
  const form = { reads: true, checks: true, check: null, anyway: false };
  // Not checked yet, and while the check runs: not yet.
  expect(mayStart(form)).toBe(false);
  expect(mayStart({ ...form, check: begun })).toBe(false);
  // It passed.
  const passed = endCheck(begun, reply());
  expect(passed).toMatchObject({ state: 'passed', line: 'Checked: setup 4 s, metric 12 (1 s).' });
  expect(mayStart({ ...form, check: passed })).toBe(true);
  // A setup that fails: its problem in its parts, and Start stays off until "Start anyway".
  const problem = {
    step: 'setup',
    message: 'The setup command failed (exit 3).',
    fix: 'Run it in the repository and fix what it prints.',
    tail: 'npm ERR! missing script: build',
  };
  const failed = endCheck(
    begun,
    reply({
      ok: false,
      line: 'Checked: setup failed.',
      problems: [`${problem.message} ${problem.fix}\nIt printed:\n${problem.tail}`],
      notes: ['medium: data/ is not committed.'],
      details: {
        problems: [problem],
        notes: [{ severity: 'medium', text: 'data/ is not committed.' }],
      },
    }),
  );
  expect(failed).toMatchObject({
    state: 'failed',
    problems: [problem],
    notes: [{ severity: 'medium', text: 'data/ is not committed.' }],
  });
  expect(mayStart({ ...form, check: failed })).toBe(false);
  expect(mayStart({ ...form, check: failed, anyway: true })).toBe(true);
  expect(mayStart({ ...form, anyway: true })).toBe(true);
  // A spec that does not read never starts; a computer without the check starts as before.
  expect(mayStart({ ...form, reads: false, check: passed, anyway: true })).toBe(false);
  expect(mayStart({ ...form, checks: false })).toBe(true);
  // A reply with no parts (as an agent reads it) still shows each problem.
  const plain = endCheck(begun, {
    ok: false,
    line: 'x',
    problems: ['It broke.'],
    notes: ['low: n'],
  });
  expect(plain.problems).toEqual([{ message: 'It broke.', fix: '', tail: '' }]);
  // A check is of one spec exactly: another name, text or folder asks for a new one.
  expect(checkOf(passed, '/code/api', 'speed', '# Goal\nFaster.')).toBe(passed);
  expect(checkOf(passed, '/code/api', 'speed', '# Goal\nFaster!')).toBeNull();
  expect(checkOf(passed, '/code/api', 'speed-2', '# Goal\nFaster.')).toBeNull();
  expect(checkOf(passed, '/code/web', 'speed', '# Goal\nFaster.')).toBeNull();
  expect(checkOf(null, '/code/api', 'speed', '# Goal\nFaster.')).toBeNull();
});
