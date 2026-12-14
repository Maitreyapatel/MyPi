import { expect, test } from 'vitest';
import type { PageTarget } from '@mypi/shared';
import { href, PAGES, pageHash, parse, type PageIds } from '../../apps/web/src/routes.js';
import { currentOf } from '../../apps/web/src/shell/local.js';

test('every page has one address that leads back to it', () => {
  const pages: PageTarget[] = [
    { page: 'home' },
    { page: 'memories' },
    { page: 'all' },
    { page: 'all', review: true },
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
    { page: 'new', kind: 'build' },
    { page: 'new', kind: 'explore' },
    { page: 'setup', chat: 'c_1' },
    { page: 'run', run: 't1' },
    { page: 'run', run: 't1', tab: 'experiments', item: '7' },
    { page: 'team' },
    { page: 'team-run', uid: 'u1:t1' },
    { page: 'settings' },
    { page: 'help', doc: 'memory', anchor: 'projects-and-topics' },
    { page: 'kit' },
  ];
  for (const page of pages) expect(parse(href(page))).toEqual(page);
  expect(href({ page: 'project', scope: 'profile' })).toBe('#/memories/you');
  expect(href({ page: 'note', id: 40 })).toBe('#/memories/note/40');
  expect(href({ page: 'kit' })).toBe('#/kit');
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
  expect(parse('#/kit')).toEqual({ page: 'kit' });
  // Today's start box opens the new-run form with a kind; a kind it does not know is left out.
  expect(href({ page: 'new', kind: 'optimize' })).toBe('#/research/new?kind=optimize');
  expect(parse('#/research/new?kind=build&x=1')).toEqual({ page: 'new', kind: 'build' });
  expect(parse('#/research/new?kind=watch')).toEqual({ page: 'new' });
  expect(parse('#/research/new')).toEqual({ page: 'new' });
  expect(parse('#/research/new/c_1')).toEqual({ page: 'setup', chat: 'c_1' });
  expect(href({ page: 'all', review: true })).toBe('#/memories/all/review');
});

test("each page belongs to one of the shell's places, or to the foot of its rail", () => {
  expect(currentOf({ page: 'home' })).toEqual({ place: 'today' });
  expect(currentOf({ page: 'note', id: 1 })).toEqual({ place: 'knowledge' });
  // A project's page opens that project in the rail, at any of its topics.
  expect(currentOf({ page: 'project', scope: 'git:abc', topic: 3 })).toEqual({
    place: 'knowledge',
    project: '#/memories/git%3Aabc',
  });
  expect(currentOf({ page: 'setup', chat: 'c' })).toEqual({ place: 'work', work: 'runs' });
  expect(currentOf({ page: 'run', run: 't1', tab: 'board' })).toEqual({
    place: 'work',
    work: 'runs',
  });
  expect(currentOf({ page: 'session', id: 's1' })).toEqual({ place: 'work', work: 'sessions' });
  // Team, Settings and Help are at the foot, and their links say so themselves. The kit belongs
  // to no place: no menu leads to it.
  for (const page of [
    { page: 'team-run', uid: 'u' },
    { page: 'settings' },
    { page: 'help' },
    { page: 'kit' },
  ] satisfies PageTarget[])
    expect(currentOf(page), page.page).toEqual({});
});

test('PAGES lists every kind of page, and each entry is the address of the page it names', () => {
  const ids: PageIds = {
    project: 'git:26e8e86382e0920d',
    note: 40,
    query: 'release / deploy',
    run: 't1',
    agent: 't1-2',
    experiment: 7,
    chat: 'c_1',
    session: 's 1',
    teamRun: 'u1:t1',
  };
  for (const entry of PAGES) {
    // Every `:name` is one of the ids, so nothing is left to fill in.
    for (const [, key] of entry.hash.matchAll(/:(\w+)/g)) expect(Object.keys(ids)).toContain(key);
    const hash = pageHash(entry, ids);
    expect(hash, entry.name).not.toContain(':');
    const target = parse(hash);
    expect(target.page, entry.name).toBe(entry.page);
    // The address is the page's own, not one that only happens to parse.
    expect(href(target), entry.name).toBe(hash);
  }
  expect(pageHash(PAGES.find((e) => e.name === 'run-experiment')!, ids)).toBe(
    '#/research/t1/experiments/7',
  );
  expect(parse(pageHash(PAGES.find((e) => e.name === 'memories-project')!, ids))).toEqual({
    page: 'project',
    scope: ids.project,
  });
  // Names are file names (the screenshots), and no two entries share a name or an address.
  for (const entry of PAGES) expect(entry.name).toMatch(/^[a-z][a-z-]*$/);
  expect(new Set(PAGES.map((e) => e.name)).size).toBe(PAGES.length);
  expect(new Set(PAGES.map((e) => e.hash)).size).toBe(PAGES.length);
  // A page added to PageTarget does not compile here until it is listed, and then needs an entry.
  const kinds: Record<PageTarget['page'], true> = {
    home: true,
    memories: true,
    all: true,
    project: true,
    note: true,
    search: true,
    history: true,
    research: true,
    inbox: true,
    new: true,
    setup: true,
    run: true,
    team: true,
    'team-run': true,
    settings: true,
    help: true,
    sessions: true,
    'new-session': true,
    session: true,
    kit: true,
  };
  expect([...new Set(PAGES.map((e) => e.page))].sort()).toEqual(Object.keys(kinds).sort());
});
