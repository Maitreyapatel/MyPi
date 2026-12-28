import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { changelogNotes } from '../../scripts/release-notes.mjs';

const changelog = `# Changelog

## 2.0.0

- **First change.** More about it, wrapped
  onto a second line.
- **Second change** wraps in an odd place: \`mypi
doctor\` says so. More text that wraps
  again.
- Third change, with sub-bullets:
  - a sub-bullet that is left out.
    It wraps too.
  - another one.
- **Fourth change!** After a sub-bullet list.

A paragraph after the list is left out.

## 1.0.0

- Older.
`;

test('one note per top-level bullet: its first sentence without Markdown', () => {
  assert.deepEqual(changelogNotes(changelog, '2.0.0'), [
    'First change.',
    // 0.19.0 had a line like this one, which became a stray "null again." note.
    'Second change wraps in an odd place: mypi doctor says so.',
    'Third change, with sub-bullets:',
    'Fourth change!',
  ]);
  assert.deepEqual(changelogNotes(changelog, '1.0.0'), ['Older.']);
  assert.deepEqual(changelogNotes(changelog, '3.0.0'), []);
});

test('a link gives its words: `mypi upgrade` prints these lines in a terminal', () => {
  const linked = `## 1.0.0

- **Your own server:** [MyPi Team](https://example.com/team) is free for ten people. More here.
- **New guide: [MyPi at work](docs/user/at-work.md).** How to use it there.
`;
  assert.deepEqual(changelogNotes(linked, '1.0.0'), [
    'Your own server: MyPi Team is free for ten people.',
    'New guide: MyPi at work.',
  ]);
});

test('long first sentences are cut at 120 characters', () => {
  const long = `## 1.0.0\n\n- ${'word '.repeat(40)}end.\n`;
  const [note] = changelogNotes(long, '1.0.0');
  assert.equal(note.length, 120);
  assert.ok(note.endsWith('...'));
});

test('every version in the real changelog gives notes that read as sentences', () => {
  const real = readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8');
  const versions = [...real.matchAll(/^## (\S+)\n/gm)].map((match) => match[1]);
  assert.ok(versions.length > 3);
  for (const version of versions)
    for (const note of changelogNotes(real, version))
      assert.doesNotMatch(note, /^(null|undefined)\b/, `${version}: ${note}`);
});

test('a dated heading is found, and what follows "For servers:" is left out', () => {
  const dated = `# Changelog

## 3.0.0 (2026-12-21)

What this release is about.

- **For people.** More.

For servers:

- **\`a-feature\`:** left out.

## 3.0 (2026-01-01)

- Another version.
`;
  assert.deepEqual(changelogNotes(dated, '3.0.0'), ['For people.']);
  assert.deepEqual(changelogNotes(dated, '3.0'), ['Another version.']);
});

test("this version has notes: `mypi upgrade` shows them (0.34.0's were empty at first)", () => {
  const root = new URL('../../', import.meta.url);
  const { version } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  const notes = changelogNotes(readFileSync(new URL('CHANGELOG.md', root), 'utf8'), version);
  assert.ok(notes.length > 0, `no notes found for ${version}`);
});
