// The check for secrets looks at every note and record, on people's computers and on the server. Three of its
// patterns began again at each letter of a long word, or each space of a long gap: 30,000 characters
// took a second, and nothing else ran meanwhile (0.35.1). The time grows with the text now, not with
// its square.
import { expect, it } from 'vitest';
import { findSecret } from '@mypi/protocol';
import { redact, redactLive } from '@mypi/shared';

const LONG = 200_000;
const texts: Record<string, string> = {
  'one long word': 'a'.repeat(LONG),
  'a word with dots': 'a.'.repeat(LONG / 2),
  'a word with dashes': ` -${'a-'.repeat(LONG / 2)}`,
  'the start of a token, again and again': 'eyJ-'.repeat(LONG / 4),
  'a word for a secret, then a gap': `password${' '.repeat(LONG)}`,
  'many addresses': 'x://a:'.repeat(LONG / 6),
  'a long hex number with something behind it': `${'f'.repeat(LONG)}g`,
  'a name for a secret, again and again': 'KEY'.repeat(LONG / 3),
  'an address with many parts': `http://${'a:'.repeat(LONG / 2)}`,
  'words for a key, again and again': 'api key '.repeat(LONG / 8),
  'a word for a key, then one long word': `token ${'token-a '.repeat(4)}${'a-'.repeat(LONG / 2)}`,
};
const checks = { 'the check': findSecret, 'the mask': redact, 'the live mask': redactLive };
for (const [which, check] of Object.entries(checks))
  it.each(Object.entries(texts))(`${which} is quick with %s`, (_name, text) => {
    const began = performance.now();
    check(text);
    // A slow computer takes a tenth of this. The old patterns took half a minute.
    expect(performance.now() - began).toBeLessThan(2000);
  });

/** An address with a name and a password before its host, made here so that no file holds one. */
const link = (scheme: string) => `${scheme}:/${'/'}ann:${'pw'}1@host`;
it('still finds a password in a link, wherever its scheme begins', () => {
  for (const text of [
    link('postgres'),
    `see ${link('9http')}/x`,
    link('_git+ssh'),
    `https://a.example/ then ${link('x')}`,
  ])
    expect(findSecret(text), text).toBe('a password in a link');
  // A scheme has a letter in it.
  for (const text of ['https://example.com/a:b', link('123'), 'a://b', `see ${link('')}`])
    expect(findSecret(text), text).toBeNull();
});
it('still finds a password after a word for one, with or without quotes', () => {
  for (const text of [
    'password: hunter2hunter2',
    '"secret" : "abcdefgh1"',
    "api_key  ' = 'abcdefgh1",
    'token   =   abcdefgh1',
  ])
    expect(findSecret(text), text).toBe('a password or secret');
});
it('still masks a token whole, however long its first part is', () => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  for (const size of [1, 600, 9000]) {
    const token = [
      part({ alg: 'HS256', x5c: ['k'.repeat(size)] }),
      part({ sub: 'ann' }),
      's1G_'.repeat(9),
    ];
    const text = `Cookie: s=${token.join('.')}; Path=/`;
    expect(findSecret(text)).toBe('an API key or token');
    expect(redact(text)).toBe('Cookie: s=[REDACTED]; Path=/');
  }
});
it('still masks the value after a name for a secret, and a password in a link', () => {
  expect(redactLive('x=MY_API_KEY = "abcd1234", KEYS: wxyz9876')).toBe(
    'x=MY_API_KEY = [REDACTED], KEYS: [REDACTED]',
  );
  expect(redact(`see ${link('https')}/x`)).toBe('see https://[REDACTED]@host/x');
  expect(redactLive(link('_git+ssh'))).toBe('_git+ssh://[REDACTED]@host');
});
