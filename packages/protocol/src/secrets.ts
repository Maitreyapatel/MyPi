/** Known credential formats (also used by redact). */
export const KEY_PATTERN =
  /\b(?:sk-(?:ant-)?[\w-]{8,}|gh[pousr]_\w{10,}|github_pat_\w+|xox[abprs]-[\w-]{10,}|AIza[\w-]{30,}|AKIA[A-Z0-9]{16}|mp[ti]_[\w-]{16,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/;
const CHECKS: [string, RegExp][] = [
  ['a private key', /-----BEGIN [^-]*PRIVATE KEY-----/],
  ['an API key or token', KEY_PATTERN],
  ['a bearer token', /\bBearer\s+[\w.~+/-]{16,}/i],
  ['a password in a link', /[a-z]+:\/\/[^\s/@:]+:[^\s/@]+@/i],
  [
    'a password or secret',
    /(?:password|passwd|secret|token|api[_-]?key)\s*["']?\s*[:=]\s*["']?[^\s"',;]{8,}/i,
  ],
];
const entropy = (s: string) => {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) bits -= (n / s.length) * Math.log2(n / s.length);
  return bits;
};
/** A long random-looking token: letters and digits with high entropy (commit ids stay below). */
export const isRandomToken = (token: string) =>
  token.length >= 32 && /[A-Za-z]/.test(token) && /\d/.test(token) && entropy(token) > 4.2;
/**
 * A path or a git branch, judged one folder name at a time (0.32.1): it starts with a slash, or it
 * has one and no capital, `+` or `=` (`mypi/research/speed-why-467b705-ad0811`). A key with
 * slashes in it (base64) has those, so it is judged whole.
 */
export const isPathLike = (token: string) =>
  token.startsWith('/') || (token.includes('/') && !/[A-Z+=]/.test(token));
/** A long random token, or a path or branch with a random folder name in it. */
export const hasRandomPart = (token: string) =>
  isPathLike(token) ? token.split('/').some(isRandomToken) : isRandomToken(token);
/**
 * What kind of secret the text seems to contain, or null. Known formats first, then long random
 * strings (hex hashes such as commit ids stay below the entropy bar).
 */
export function findSecret(text: string): string | null {
  for (const [kind, pattern] of CHECKS) if (pattern.test(text)) return kind;
  for (const token of text.match(/[A-Za-z0-9+/=_-]{32,}/g) ?? [])
    if (hasRandomPart(token)) return 'a long random string';
  return null;
}
/** Make a note fit to share: personal home folders become ~. */
export const forTeam = (text: string) => text.replace(/\/(?:home|Users)\/[^/\s]+/g, '~');
