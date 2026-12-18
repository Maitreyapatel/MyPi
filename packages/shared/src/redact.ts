import { isPathLike, isRandomToken, KEY_PATTERN } from './secrets.js';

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
/**
 * Stronger masking for what a coding session shows a paired browser live: its messages, tool
 * arguments and output (0.18). On top of redact(): passwords in links of any kind, `NAME=value`
 * where the name says secret, key, token, password or credential, long random tokens, and the body
 * of a private key whose first line came earlier. Best effort: a password in plain prose passes.
 */
export function redactLive(text: string): string {
  return redact(text)
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(
      /\b([A-Za-z0-9_]*(?:SECRET|KEY|TOKEN|PASSWORD|PASSWD|CREDENTIAL)[A-Za-z0-9_]*)(\s*[:=]\s*["']?)(?!\[REDACTED)[^\s"',;]{4,}/gi,
      '$1$2[REDACTED]',
    )
    .replace(/(?:^[ \t]*[A-Za-z0-9+/=]{40,}[ \t]*$\n?){3,}/gm, '[REDACTED]\n')
    .replace(/[A-Za-z0-9+/=_-]{32,}/g, maskRandom);
}
/**
 * A long random string becomes a mark. A path or a branch (isPathLike) is judged one folder name
 * at a time: `/Users/ann/Documents/GitHub/app-v2` stays readable, a random folder name does not.
 */
const maskRandom = (token: string) =>
  isPathLike(token)
    ? token.replace(/[^/]+/g, (part) => (isRandomToken(part) ? '[REDACTED]' : part))
    : isRandomToken(token)
      ? '[REDACTED]'
      : token;
