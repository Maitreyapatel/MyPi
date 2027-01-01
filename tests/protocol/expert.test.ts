import { describe, expect, it } from 'vitest';
import {
  EXPERT_CHOSEN,
  EXPERT_WRITTEN,
  EXPERT_WRITTEN_MORE,
  FIELDS,
  mergeOp,
  patchProblem,
  SYNC_FEATURES,
  type ExpertRecord,
  type MergeContext,
  type PushOp,
  type TeamRecord,
} from '@mypi/protocol';

// 0.39 (STEP2B): your experts, as records in your own `me:` project. Of each of its two parts, the newer one counts.
const NOW = 1_000_000;
const written = (at: number, summary = 'Runs the release list.') => ({
  scope: 'github.com/acme/api',
  scopeName: 'api',
  topicName: 'Release checks',
  summary,
  notes: ['n_aaaa', 'n_bbbb'],
  size: { notes: 2, sessions: 2, first: 1, last: 2, used: 0 },
  reason: null,
  writtenAt: at,
});
const chosen = (
  at: number,
  state: ExpertRecord['state'] = 'proposed',
  name: string | null = null,
) => ({
  state,
  decided: state === 'proposed' ? null : at,
  name,
  slug: name ? name.toLowerCase().replace(/\s+/g, '-') : null,
  own: null,
  chosenAt: at,
});
const ctx = (key = 'me:'): MergeContext => ({
  user: 'u_ann',
  role: 'owner',
  now: NOW,
  key,
  personal: true,
});
const op = (patch: Record<string, unknown>, more: Partial<PushOp> = {}): PushOp => ({
  opId: 'op-00000001',
  kind: 'expert',
  uid: 'x_0123456789abcdef',
  project: 'p_me',
  patch,
  ...more,
});
const stored = (data: Record<string, unknown>, deleted = false): TeamRecord => ({
  kind: 'expert',
  uid: 'x_0123456789abcdef',
  project: 'p_me',
  author: 'u_ann',
  updatedBy: 'u_ann',
  version: 1,
  deleted,
  data,
  seq: 1,
  created: 1,
  updated: 1,
});
const merged = (old: TeamRecord | null, patch: Record<string, unknown>, c = ctx()) => {
  const out = mergeOp(old, op(patch), c);
  if (!out.ok) throw new Error(out.error);
  return out;
};

describe('an expert record', () => {
  it('is offered as a feature, and its fields are its two parts and their times', () => {
    expect(SYNC_FEATURES).toContain('experts');
    expect(Object.keys(FIELDS.expert).sort()).toEqual(
      [...EXPERT_WRITTEN, ...EXPERT_WRITTEN_MORE, 'writtenAt', ...EXPERT_CHOSEN, 'chosenAt'].sort(),
    );
  });
  it('is kept in your own project only, never in a team', () => {
    const out = mergeOp(null, op({ ...written(1), ...chosen(1) }), ctx('github.com/acme/api'));
    expect(out).toMatchObject({
      ok: false,
      error: 'Your experts are kept in your own project only.',
    });
  });
  it('is changed by its person only', () => {
    const out = mergeOp(stored({ ...written(1), ...chosen(1) }), op({ ...chosen(2, 'used') }), {
      ...ctx(),
      user: 'u_ben',
    });
    expect(out).toMatchObject({ ok: false, error: 'Only its person can change this expert.' });
  });
  it('starts with both parts, and sends each part whole', () => {
    expect(mergeOp(null, op(chosen(1)), ctx())).toMatchObject({
      ok: false,
      error: 'A new expert record sends both of its parts.',
    });
    expect(patchProblem('expert', { state: 'used', chosenAt: 2 })).toBe(
      'An expert record sends "decided" with its part.',
    );
    expect(patchProblem('expert', { ...chosen(2), summary: 'x' })).toBe(
      'An expert record sends each of its parts with its time.',
    );
    expect(merged(null, { ...written(1), ...chosen(1) }).action).toBe('create');
  });
  it('keeps of each part the newer one, whichever arrives first', () => {
    const start = stored({ ...written(5), ...chosen(5) });
    // A yes on the dashboard, and a summary written again at the computer, both hold.
    const yes = merged(start, chosen(7, 'used', 'Release checks'));
    expect(yes.action).toBe('update');
    const both = merged(
      stored((yes as { next: { data: Record<string, unknown> } }).next.data),
      written(6, 'New words.'),
    );
    expect((both as { next: { data: Record<string, unknown> } }).next.data).toMatchObject({
      state: 'used',
      name: 'Release checks',
      summary: 'New words.',
      writtenAt: 6,
      chosenAt: 7,
    });
    // An older part changes nothing; at the same time, the one whose words sort later counts, wherever it arrives first.
    expect(merged(start, chosen(4, 'aside')).action).toBe('none');
    const same = written(5, 'Same time.');
    const later = String(same.summary) > String(start.data.summary);
    expect(merged(start, same).action).toBe(later ? 'update' : 'none');
    expect(
      merged(stored({ ...same, ...chosen(5) }), written(5, String(start.data.summary))).action,
    ).toBe(later ? 'none' : 'update');
    expect(merged(start, written(5, String(start.data.summary))).action).toBe('none');
  });
  it('refuses a time far ahead of the clock, and a secret in its words', () => {
    expect(
      mergeOp(null, op({ ...written(NOW + 2 * 86_400_000), ...chosen(1) }), ctx()),
    ).toMatchObject({
      ok: false,
      code: 'clock-ahead',
    });
    const secret = mergeOp(
      null,
      op({ ...written(1, 'Use ghp_' + 'a'.repeat(36)), ...chosen(1) }),
      ctx(),
    );
    expect(secret.ok).toBe(false);
  });
  it('is deleted whole, and comes back only with both parts', () => {
    const out = mergeOp(stored({ ...written(1), ...chosen(1) }), op({}, { deleted: true }), ctx());
    expect(out).toMatchObject({ ok: true, action: 'delete', next: { data: {} } });
    const gone = stored({}, true);
    expect(mergeOp(gone, op(chosen(3, 'used')), ctx()).ok).toBe(false);
    expect(merged(gone, { ...written(3), ...chosen(3) }).action).toBe('restore');
  });
});
