/**
 * Known credential formats (also used by redact): keys and tokens by their prefix, and JWTs.
 * 0.33 (the third security review) adds GitLab, npm, PyPI, Stripe, Hugging Face, Google OAuth,
 * Twilio, SendGrid, DigitalOcean, Shopify, Linear, Databricks, age and temporary AWS keys.
 * A JWT is read from the last `eyJ` of its first part, or a word full of them is read from each (0.35.1).
 */
export const KEY_PATTERN =
  /\b(?:sk-(?:ant-)?[\w-]{8,}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_\w{10,}|github_pat_\w+|gl(?:pat|dt|rt|ptt|cbt|ft|imt|oas|soat|agent)-[\w.-]{20,}|glsa_\w{32,}|npm_[A-Za-z0-9]{36,}|pypi-AgE[\w-]{50,}|hf_[A-Za-z0-9]{30,}|xox[abeoprs]-[\w-]{10,}|xapp-[\w-]{10,}|AIza[\w-]{30,}|ya29\.[\w-]{20,}|GOCSPX-[\w-]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|SK[0-9a-fA-F]{32}|SG\.[\w-]{16,}\.[\w-]{16,}|dop_v1_[a-f0-9]{64}|shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}|lin_api_\w{32,}|dapi[a-f0-9]{32}|AGE-SECRET-KEY-1[0-9A-Z]{50,}|mp[ti]_[\w-]{16,}|eyJ(?:(?!\beyJ)[\w-])+\.[\w-]+\.[\w-]+)\b/;
/**
 * A flag named like a secret, with its value (0.33): `--token X`, `--password=X`, `--api-key X`,
 * `--client-secret X`, `--auth X`, `--auth-token X`, `--access-key X`. Not `--author`, not `-p`. A value
 * that is a variable, a file or another flag is no secret: `--token "$TOKEN"`, `--auth ./file`.
 * Group 1 is everything before the value.
 */
export const SECRET_FLAG =
  /((?:^|[\s"'=])--?(?:[a-z0-9]+[-_])*(?:token|password|passwd|passphrase|secret|api[-_]?key|apikey|(?:access|secret|private|signing)[-_]?key|auth(?:[-_]?(?:token|key|secret|password|header))?|authorization)(?:=|\s+)["']?)(?![-$.~/<@{(])[^\s"']{6,}/i;
/**
 * A header that carries a credential: `Authorization: Basic …`, `Bearer …` or `token …`.
 * Group 1 is everything before the value.
 */
export const AUTH_HEADER =
  /(\b(?:Proxy-)?Authorization\s*:\s*(?:Basic|Bearer|token|Digest|Bot)\s+["']?)(?![$<{])[\w.~+/=-]{6,}/i;
/**
 * A user name and password given to a command: `curl -u ann:hunter22`, `--user=ann:hunter22`.
 * Not `docker -u 1000:1000` (a user and a group), not `-u "$USER:$TOKEN"`. Group 1 is everything
 * before the password.
 */
export const USER_PASSWORD =
  /((?:^|\s)(?:-u|--user)(?:\s+|=)?["']?[^\s:"'$@]+:)(?!\d+(?:[\s"']|$))[^\s"'$@]{4,}/;
/**
 * "The staging password is hunter2hunter2": a password said in words, in a note (0.33). The
 * value has a letter and a digit or a sign, so "the password is stored in Vault" stays.
 */
const SAID_PASSWORD =
  /\b(?:password|passwd|passphrase)(?:\s+[\w-]+){0,4}?\s+(?:is|was)\s+["'`]?(?=[^\s"'`]*[A-Za-z])(?=[^\s"'`]*[0-9!@#$%^&*+=?~])[^\s"'`,;]{6,}/i;
/**
 * "My API key is 3f2a…" (0.35.4). 40 or 64 hex digits look like a commit or a checksum, which a note may
 * name. After these words they are a key.
 */
const SAID_KEY =
  /\b(?:(?:api|access|private|secret|signing|client|deploy|webhook|encryption)[ _-]?key|token|secret|credential)s?(?:\s+(?!(?:commit|hash|sha\d*|digest|checksum)\b)[\w-]+){0,4}?\s+(?:is|was)\s+["'`]?(?:[0-9a-f]{40}|[0-9a-f]{64})(?![0-9a-f])/i;
/**
 * An address with a name and a password before its host. It looks for the `://` first and
 * then back for the letter before it, once. Looking for the letter first reads a long word again from
 * each of its letters, which took a second for 30,000 of them (0.35.1).
 */
const LOGIN_IN_LINK = /:\/\/[^\s/@:]+:[^\s/@]+@/g;
function hasLoginInLink(text: string): boolean {
  for (const { index } of text.matchAll(LOGIN_IN_LINK))
    for (let i = index - 1; i >= 0 && /[\w+.-]/.test(text[i]!); i--)
      if (/[a-z]/i.test(text[i]!)) return true;
  return false;
}
const CHECKS: [string, { test(text: string): boolean }][] = [
  ['a private key', /-----BEGIN [^-]*PRIVATE KEY-----/],
  ['an API key or token', KEY_PATTERN],
  ['a bearer token', /\bBearer\s+[\w.~+/-]{16,}/i],
  ['a password or token in a header', AUTH_HEADER],
  ['a password in a link', { test: hasLoginInLink }],
  ['a user name and password', USER_PASSWORD],
  [
    'a password or secret',
    /(?:password|passwd|secret|token|api[_-]?key)\s*(?:["']\s*)?[:=]\s*["']?[^\s"',;]{8,}/i,
  ],
  ['a password or secret', SECRET_FLAG],
  ['a password or secret', SAID_PASSWORD],
  ['a password or secret', SAID_KEY],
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
 * A lone run of 32 or more hex digits, mixed as a random one is (0.33): a key or a hash of one.
 * A commit or blob id (40 or 64) is not one.
 */
export const isLoneHex = (text: string) =>
  (text.match(/(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])/g) ?? []).some(
    (run) =>
      run.length !== 40 &&
      run.length !== 64 &&
      /\d/.test(run) &&
      /[a-f]/i.test(run) &&
      entropy(run.toLowerCase()) > 3,
  );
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
/** The secret of a known form in the text (`CHECKS`, a lone hex run), or null. */
export function knownSecret(text: string): string | null {
  for (const [kind, pattern] of CHECKS) if (pattern.test(text)) return kind;
  return isLoneHex(text) ? 'a long random string' : null;
}
/**
 * What kind of secret the text seems to contain, or null. Known formats first, then long random
 * strings (hex hashes such as commit ids stay below the entropy bar).
 */
export function findSecret(text: string): string | null {
  const known = knownSecret(text);
  if (known) return known;
  for (const token of text.match(/[A-Za-z0-9+/=_-]{32,}/g) ?? [])
    if (hasRandomPart(token)) return 'a long random string';
  return null;
}
/** How long the words of a name are on average, read as code names them (`MobileApp2`: 3). */
const wordLength = (text: string) => {
  const words = text.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+/g) ?? [];
  return words.join('').length / Math.max(1, words.length);
};
/**
 * The secret in a path, a branch or a project key, or null (0.33). The whole path is checked for
 * known forms first, so a key with a slash in it is not read in pieces. Then each folder name is
 * judged alone (0.32.1): a long path with capitals is not "a long random string", and a random
 * folder name still is. Last, a random key spread over folders: mixed case and digits, high
 * entropy, and no words (a random key's average under 2.8 letters, a name's over 3).
 */
export function secretInPath(path: string): string | null {
  const known = knownSecret(path);
  if (known) return known;
  const part = path
    .split('/')
    .map(findSecret)
    .find((s) => s);
  if (part) return part;
  const across = (path.match(/[A-Za-z0-9+/=_-]{32,}/g) ?? []).some(
    (run) =>
      run.includes('/') &&
      /[A-Z]/.test(run) &&
      /[a-z]/.test(run) &&
      /\d/.test(run) &&
      entropy(run) > 4.2 &&
      wordLength(run) < 2.8,
  );
  return across ? 'a long random string' : null;
}
/** Make a note fit to share: personal home folders become ~. */
export const forTeam = (text: string) => text.replace(/\/(?:home|Users)\/[^/\s]+/g, '~');
