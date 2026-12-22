// Where a note applies, in words (0.34, STEP2 R1 and R6): what the app calls a convention, how it
// reads typed patterns, and what `mypi remember --paths` and `mypi memory show` do with them.
import { describe, expect, it } from 'vitest';
import type { MemoryItem } from '@mypi/shared';
import { itemDetail, takeRepeated } from '../../apps/mypi/src/output.js';
import {
  noteLabel,
  parsePaths,
  pathsChanged,
  pathsText,
  takesPaths,
} from '../../apps/web/src/memories/where.js';

const note = (extra: Partial<MemoryItem>) =>
  ({
    id: 1,
    kind: 'project',
    type: 'convention',
    project: 'git:abc',
    text: 'Reset the database for each test file.',
    status: 'active',
    confidence: 0.9,
    source: 'user',
    created: Date.now(),
    updated: Date.now(),
    injected: 0,
    useCount: 0,
    lastUsed: null,
    ...extra,
  }) as MemoryItem;

describe('the app', () => {
  it('calls a convention a team rule in a team project or a handbook, and keeps other names', () => {
    expect(noteLabel(note({}), true)).toBe('team rule');
    expect(noteLabel(note({ project: 'handbook:w1' }), false)).toBe('team rule');
    expect(noteLabel(note({}), false)).toBe('convention');
    expect(noteLabel(note({ type: 'decision' }), true)).toBe('decision');
  });
  it('reads patterns with commas or new lines between them, and sees when they change', () => {
    expect(parsePaths(' tests/** , src/db/*.ts\nscripts/\n,, ')).toEqual([
      'tests/**',
      'src/db/*.ts',
      'scripts/',
    ]);
    expect(parsePaths('   ')).toEqual([]);
    expect(pathsText(['tests/**', 'src/db/*.ts'])).toBe('tests/**, src/db/*.ts');
    expect(pathsText(null)).toBe('');
    expect(pathsChanged(['tests/**'], 'tests/** ')).toBe(false);
    expect(pathsChanged(null, '')).toBe(false);
    expect(pathsChanged(['tests/**'], '')).toBe(true);
    expect(pathsChanged(null, 'tests/')).toBe(true);
  });
  it("offers the field on a project's convention, or a note that has paths", () => {
    expect(takesPaths(note({}))).toBe(true);
    expect(takesPaths(note({ type: 'fact' }))).toBe(false);
    expect(takesPaths(note({ type: 'fact', paths: ['docs/'] }))).toBe(true);
    expect(takesPaths(note({ kind: 'profile', project: null }))).toBe(false);
  });
});

describe('the command line', () => {
  it('adds up repeated --paths, in both spellings, and leaves the rest', () => {
    expect(
      takeRepeated(
        ['--team', '--paths', 'tests/**,src/db/*.ts', 'Reset it', '--paths=docs/'],
        'paths',
      ),
    ).toEqual({ values: ['tests/**,src/db/*.ts', 'docs/'], rest: ['--team', 'Reset it'] });
    // A flag with no value stays, to be refused in words; nothing after -- is a flag.
    expect(takeRepeated(['--paths', '--team', 'x'], 'paths').rest).toEqual([
      '--paths',
      '--team',
      'x',
    ]);
    expect(takeRepeated(['--', '--paths', 'x'], 'paths')).toEqual({
      values: [],
      rest: ['--', '--paths', 'x'],
    });
  });
  it('memory show says where a note applies, and nothing for one that applies everywhere', () => {
    expect(itemDetail(note({ paths: ['tests/**', 'src/db/*.ts'] }))).toContain(
      '  applies to tests/**, src/db/*.ts',
    );
    expect(itemDetail(note({ paths: null })).join('\n')).not.toContain('applies to');
  });
});
