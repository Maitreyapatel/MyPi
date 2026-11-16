import { KEY_PATTERN } from './secrets.js';

/** Remove obvious secrets before text is stored, indexed or sent to a model. */
export function redact(text: string): string {
  return text
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
      '[REDACTED]',
    )
    .replace(/\b(?:Bearer\s+)[^\s"']+/gi, 'Bearer [REDACTED]')
    .replace(new RegExp(KEY_PATTERN.source, 'g'), '[REDACTED]')
    .replace(
      /((?:password|passwd|secret|token|api[_-]?key|authorization)\s*["']?\s*[:=]\s*)[^\s,;]+/gi,
      '$1[REDACTED]',
    )
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@');
}
