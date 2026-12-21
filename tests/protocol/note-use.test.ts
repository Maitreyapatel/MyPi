// 0.34 (feature `note-use`, STEP2 R9): what a server takes at `POST /v1/notes/use`. Servers vendor
// `noteUseProblem` and the limits, so client and server refuse the same bodies in the same words.
import { describe, expect, it } from 'vitest';
import { LIMITS, noteUseProblem, SYNC_FEATURES } from '@mypi/protocol';

const count = (uid: string, reached = 1, cited = 0) => ({ uid, reached, cited });

describe('noteUseProblem', () => {
  it('takes 1 to 500 counts, each a uid and two whole numbers from 0 to 1,000,000', () => {
    expect(SYNC_FEATURES).toContain('note-use');
    expect(LIMITS.noteUsePerCall).toBe(500);
    expect(LIMITS.noteUseCount).toBe(1_000_000);
    expect(noteUseProblem({ counts: [count('n_1a2b3c4d5e6f7a8b')] })).toBeNull();
    expect(
      noteUseProblem({ counts: [count('n_a', 0, 0), count('n_b', 1_000_000, 1_000_000)] }),
    ).toBeNull();
    const most = Array.from({ length: 500 }, (_, i) => count(`n_${i}`));
    expect(noteUseProblem({ counts: most })).toBeNull();
  });

  it('refuses anything else, in one sentence', () => {
    const cases: [unknown, string][] = [
      [null, 'Send { counts }.'],
      [[], 'Send { counts }.'],
      [{}, 'Send { counts } and nothing else.'],
      [{ counts: [count('n_a')], who: 'u_ann' }, 'Send { counts } and nothing else.'],
      [{ counts: [] }, 'Send 1 to 500 counts in one call.'],
      [
        { counts: Array.from({ length: 501 }, (_, i) => count(`n_${i}`)) },
        'Send 1 to 500 counts in one call.',
      ],
      [{ counts: ['n_a'] }, 'Each count is { uid, reached, cited }.'],
      [
        { counts: [{ ...count('n_a'), device: 'laptop' }] },
        'Each count is { uid, reached, cited } and nothing else.',
      ],
      [
        { counts: [{ uid: 'n_a', reached: 1 }] },
        'Each count is { uid, reached, cited } and nothing else.',
      ],
      [{ counts: [count('n a')] }, 'A count has a bad uid.'],
      [{ counts: [count('')] }, 'A count has a bad uid.'],
      [{ counts: [count('n_a'), count('n_a')] }, 'The note n_a is there twice.'],
      [{ counts: [count('n_a', -1)] }, 'Counts are whole numbers from 0 to 1,000,000.'],
      [{ counts: [count('n_a', 1.5)] }, 'Counts are whole numbers from 0 to 1,000,000.'],
      [{ counts: [count('n_a', 0, 1_000_001)] }, 'Counts are whole numbers from 0 to 1,000,000.'],
      [
        { counts: [{ uid: 'n_a', reached: '3', cited: 0 }] },
        'Counts are whole numbers from 0 to 1,000,000.',
      ],
    ];
    for (const [body, problem] of cases)
      expect(noteUseProblem(body), JSON.stringify(body)?.slice(0, 80)).toBe(problem);
  });
});
