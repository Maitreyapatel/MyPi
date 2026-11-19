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
