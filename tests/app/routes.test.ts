import { expect, test } from 'vitest';
import type { PageTarget } from '@mypi/shared';
import { href, parse, section } from '../../apps/web/src/routes.js';

test('every page has one address that leads back to it', () => {
  const pages: PageTarget[] = [
    { page: 'home' },
    { page: 'memories' },
    { page: 'all' },
    { page: 'project', scope: 'git:26e8e86382e0920d' },
    { page: 'project', scope: 'profile' },
    { page: 'project', scope: 'path:1f44', topic: 12 },
    { page: 'note', id: 40 },
    { page: 'search', query: 'release / deploy' },
    { page: 'history' },
    { page: 'history', tab: 'sessions' },
    { page: 'research' },
    { page: 'inbox' },
    { page: 'new' },
    { page: 'setup', chat: 'c_1' },
    { page: 'run', run: 't1' },
    { page: 'run', run: 't1', tab: 'experiments', item: '7' },
    { page: 'team' },
    { page: 'team-run', uid: 'u1:t1' },
    { page: 'settings' },
    { page: 'help', doc: 'memory', anchor: 'projects-and-topics' },
  ];
  for (const page of pages) expect(parse(href(page))).toEqual(page);
  expect(href({ page: 'project', scope: 'profile' })).toBe('#/memories/you');
  expect(href({ page: 'note', id: 40 })).toBe('#/memories/note/40');
});

test('deep addresses parse; unknown ones go home', () => {
  expect(parse('#/memories/git%3Aabc/3')).toEqual({ page: 'project', scope: 'git:abc', topic: 3 });
  expect(parse('#/research/inbox')).toEqual({ page: 'inbox' });
  expect(parse('#/research/abc/agents/a1')).toEqual({
    page: 'run',
    run: 'abc',
    tab: 'agents',
    item: 'a1',
  });
  for (const hash of ['', '#', '#/', '#/nowhere', '#/projects', '#note-45', '#/%E0%A4%A'])
    expect(parse(hash)).toEqual({ page: 'home' });
  expect(section({ page: 'note', id: 1 })).toBe('memories');
  expect(section({ page: 'setup', chat: 'c' })).toBe('research');
  expect(section({ page: 'team-run', uid: 'u' })).toBe('team');
});
