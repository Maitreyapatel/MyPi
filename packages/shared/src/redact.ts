import {
  AUTH_HEADER,
  isLoneHex,
  isPathLike,
  isRandomToken,
  KEY_PATTERN,
  SECRET_FLAG,
  USER_PASSWORD,
} from './secrets.js';

const every = (pattern: RegExp) => new RegExp(pattern.source, `${pattern.flags}g`);

/**
 * Remove obvious secrets before text is stored, indexed or sent to a model. No pattern here reads a word, or
 * a gap, again from each of its places: an agent's output can hold one of a million letters (0.35.1).
 */
export function redact(text: string): string {
  return (
    text
      .replace(
        /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
        '[REDACTED]',
      )
      // A header's credential first: the rule for `authorization:` below takes only its first word.
      .replace(every(AUTH_HEADER), '$1[REDACTED]')
      .replace(/\b(?:Bearer\s+)[^\s"']+/gi, 'Bearer [REDACTED]')
      .replace(new RegExp(KEY_PATTERN.source, 'g'), '[REDACTED]')
      .replace(
        /((?:password|passwd|secret|token|api[_-]?key|authorization)\s*(?:["']\s*)?[:=]\s*)[^\s,;]+/gi,
        '$1[REDACTED]',
      )
      .replace(/(https?:\/\/)[^\s/@][^\s/@:]*:[^\s/@]+@/gi, '$1[REDACTED]@')
      // The rules findSecret keeps for a card (0.33): a flag's value, and `-u ann:password`.
      .replace(every(SECRET_FLAG), '$1[REDACTED]')
      .replace(every(USER_PASSWORD), '$1[REDACTED]')
  );
}
/**
 * Stronger masking for what a coding session shows a paired browser live: its messages, tool
 * arguments and output (0.18). On top of redact(): passwords in links of any kind, `NAME=value`
 * where the name says secret, key, token, password or credential, long random tokens, and the body
 * of a private key whose first line came earlier. Best effort: a password in plain prose passes.
 */
export function redactLive(text: string): string {
  return (
    redact(text)
      .replace(/(?<=[a-z0-9+.-]:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '[REDACTED]@')
      .replace(
        /\b(?=\w*(?:SECRET|KEY|TOKEN|PASSWORD|PASSWD|CREDENTIAL))(\w+)(\s*[:=]\s*["']?)(?!\[REDACTED)[^\s"',;]{4,}/gi,
        '$1$2[REDACTED]',
      )
      .replace(/(?:^[ \t]*[A-Za-z0-9+/=]{40,}[ \t]*$\n?){3,}/gm, '[REDACTED]\n')
      .replace(/[A-Za-z0-9+/=_-]{32,}/g, maskRandom)
      // A lone hex key (0.33): never a commit id, 40 or 64 long.
      .replace(/(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])/g, (run) =>
        isLoneHex(run) ? '[REDACTED]' : run,
      )
  );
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
