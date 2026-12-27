import { describe, expect, it } from 'vitest';
import { findSecret, forTeam, type MemoryItem } from '@mypi/shared';
import { shareCheck, sourceKind } from '@mypi/team';

const note = (patch: Partial<MemoryItem>): MemoryItem =>
  ({
    id: 1,
    kind: 'project',
    type: 'convention',
    project: 'git:1',
    text: 'Use pnpm, not npm',
    share: 'pending',
    author: null,
    ...patch,
  }) as MemoryItem;

// Fake secrets are assembled at runtime so secret scanners do not flag this file.
const fake = {
  aws: ['AKIA', 'ABCDEFGHIJKLMNOP'].join(''),
  github: ['ghp', 'abcdefghij0123456789'].join('_'),
  key: ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' '),
  url: ['postgres://app', 'hunter2hunter2@db/prod'].join(':'),
};
describe('what may go to the team', () => {
  it('shares project notes and nothing about you', () => {
    expect(shareCheck(note({}), true)).toMatchObject({
      share: 'shared',
      text: 'Use pnpm, not npm',
    });
    expect(shareCheck(note({ kind: 'profile', project: null }), true).share).toBe('local');
    expect(shareCheck(note({}), false).share).toBe('local');
    expect(shareCheck(note({ type: 'preference' }), true)).toMatchObject({
      share: 'private',
      why: 'looks personal',
    });
    expect(shareCheck(note({ text: 'I keep my notes in vim' }), true).share).toBe('private');
    expect(shareCheck(note({ text: 'The user prefers small PRs' }), true).share).toBe('private');
    expect(shareCheck(note({ text: 'The user has worked on diffusion models' }), true).share).toBe(
      'private',
    );
    expect(
      shareCheck(note({ text: "The assistant summarised the user's research" }), true).share,
    ).toBe('private');
    expect(
      shareCheck(note({ text: 'Dana wants the website rebuilt' }), true, ['Dana', 'Lee']).share,
    ).toBe('private');
    expect(shareCheck(note({ text: 'README lists the setup steps' }), true).share).toBe('shared');
    expect(shareCheck(note({ share: 'private' }), true)).toMatchObject({
      share: 'private',
      why: 'kept on this computer',
    });
    // 0.20: a note that looks personal is kept to your own computers instead of the team.
    expect(shareCheck(note({ type: 'preference' }), 'team')).toMatchObject({ keep: true });
    expect(shareCheck(note({ privateTo: 'me', share: 'private' }), 'team')).toMatchObject({
      share: 'private',
      why: 'kept to your computers',
    });
    // `memory share N` overrides the personal check, never the secret check.
    expect(shareCheck(note({ type: 'preference', share: 'shared' }), true).share).toBe('shared');
    expect(
      shareCheck(note({ text: `deploy key ${fake.aws}`, share: 'shared' }), true),
    ).toMatchObject({
      share: 'blocked',
      why: 'contains an API key or token',
    });
  });

  it('finds secrets but not ordinary hashes, and hides home folders', () => {
    expect(findSecret(`token: ${fake.github}`)).toBe('an API key or token');
    expect(findSecret(fake.key)).toBe('a private key');
    expect(findSecret(fake.url)).toBe('a password in a link');
    expect(findSecret('password = correct-horse-battery')).toBe('a password or secret');
    expect(findSecret('fixed in 3f9a2c41d0e5b6a7c8d9e0f1a2b3c4d5e6f7a8b9')).toBeNull();
    expect(findSecret('see https://github.com/acme/api/pull/42')).toBeNull();
    // 0.35.5: digits like a commit's or a checksum's are a key after words that say so.
    const [commit, sum] = ['3f9a2c41d0e5b6a7c8d9e0f1a2b3c4d5e6f7a8b9', 'c41d0e5b'.repeat(8)];
    for (const text of [
      `my api key is ${commit}`,
      `The staging webhook key is "${sum}"`,
      `the deploy token for ci was ${commit}`,
      `our signing secret is ${sum}.`,
    ])
      expect(findSecret(text), text).toBe('a password or secret');
    for (const text of [
      `the token test broke in ${commit}`,
      `the key change is in ${commit}`,
      `its digest is sha256:${sum}`,
      `the token commit is ${commit}`,
      `${sum}  mypi-0.35.1-linux-x64.tar.gz`,
    ])
      expect(findSecret(text), text).toBeNull();
    expect(findSecret('Q2hhbmdlTWVQbGVhc2VJdHNBU2VjcmV0S2V5MTIzNDU2Nzg5')).toBe(
      'a long random string',
    );
    expect(forTeam('logs are in /home/alice/work/api/logs')).toBe('logs are in ~/work/api/logs');
  });

  it('judges a branch or a path one folder name at a time (0.32.1)', () => {
    // Whole, these looked random; an Investigate run's record was refused for its branch.
    for (const branch of [
      'mypi/research/speed-why-467b705-ad0811',
      'mypi/research/bundle-size-a1b2c3',
      'origin/mypi/research/speed-why-467b705-ad0811',
      '/tmp/claude-1000/-home-ann-work-app/0ad89d5d-af26-4eaf-8be1-ac28bef279ce/x/beta',
    ])
      expect(findSecret(`git merge ${branch}`)).toBeNull();
    // A random folder name in one is still a secret.
    expect(findSecret('feat/k3j9x7q2m8w4z6r1t5y0p3n7b2v8c4h6d9')).toBe('a long random string');
    expect(findSecret('/srv/reset/K7gN2pQ9xWv4Lm8RtY3zBc6Hd1Jf5Sa0/done')).toBe(
      'a long random string',
    );
    // So is a key with slashes in it: it has capitals, so it is judged whole.
    expect(findSecret('key K7gN2pQ9xWv4Lm8/Ab9xY2qqRtY3zBc6/Hd1Jf5')).toBe('a long random string');
  });

  it('labels where a note came from', () => {
    expect(sourceKind('research:abc')).toBe('research');
    expect(sourceKind('session:s1')).toBe('session');
    expect(sourceKind('user')).toBe('manual');
    expect(sourceKind('import:v0.4:3')).toBe('import');
  });
});
