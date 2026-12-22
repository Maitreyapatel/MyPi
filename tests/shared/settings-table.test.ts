import { expect, test } from 'vitest';
import { SETTINGS, validatePatch } from '@mypi/shared';

// The settings are one table, its columns two or more spaces apart. With one space between a range
// and a default, `recall-tokens` had no range, no default and no summary from 0.14 to 0.33.
test('every setting has a summary, and a number has its range and a default inside it', () => {
  for (const spec of SETTINGS) {
    expect(spec.summary, spec.cli).toMatch(/\w+ \w+/);
    if (spec.kind !== 'int') continue;
    expect(typeof spec.default, spec.cli).toBe('number');
    expect(spec.min, spec.cli).toBeTypeOf('number');
    expect(spec.default as number, spec.cli).toBeGreaterThanOrEqual(spec.min!);
    expect(spec.default as number, spec.cli).toBeLessThanOrEqual(spec.max!);
  }
});
test('recall-tokens takes 100 to 4000', () => {
  expect(validatePatch({ recallTokens: 800 })).toEqual({ recallTokens: 800 });
  expect(() => validatePatch({ recallTokens: 50 })).toThrow();
  expect(() => validatePatch({ recallTokens: 90_000 })).toThrow();
});
