// Masking for what leaves this computer for a paired browser: secrets in any text become marks.
import { redact, redactLive, type DaemonEvent } from '@mypi/shared';

/** Every string in `value`, masked (to a depth that real replies never reach). */
export function maskStrings(value: unknown, depth = 0, mask = redact): unknown {
  if (typeof value === 'string') return mask(value);
  if (depth > 12 || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => maskStrings(v, depth + 1, mask));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      k,
      maskStrings(v, depth + 1, mask),
    ]),
  );
}
/** A coding session's text as a paired browser gets it: the stronger mask (redactLive). */
export const maskLive = <T>(value: T) => maskStrings(value, 0, redactLive) as T;
/** An event as a paired browser gets it: every string masked. */
export const maskEvent = (event: DaemonEvent) => maskStrings(event) as Record<string, unknown>;
