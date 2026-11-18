// Masking for what leaves this computer for a paired browser: secrets in any text become marks.
import { redact, type DaemonEvent } from '@mypi/shared';

/** Every string in `value`, masked (to a depth that real replies never reach). */
export function maskStrings(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return redact(value);
  if (depth > 12 || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => maskStrings(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      k,
      maskStrings(v, depth + 1),
    ]),
  );
}
/** An event as a paired browser gets it: every string masked. */
export const maskEvent = (event: DaemonEvent) => maskStrings(event) as Record<string, unknown>;
