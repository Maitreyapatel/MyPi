import { expect, test } from 'vitest';
import type { PageTarget } from '@mypi/shared';
import { href, movedTo, PAGES, pageHash, parse, type PageIds } from '../../apps/web/src/routes.js';
import { currentOf } from '../../apps/web/src/shell/local.js';

test('every page has one address that leads back to it', () => {
  const pages: PageTarget[] = [
    { page: 'home' },
    { page: 'knowledge' },
    { page: 'handbook' },
    { page: 'all' },
    { page: 'all', review: true },
    { page: 'project', scope: 'profile' },
    { page: 'project', scope: 'profile', topic: 12 },
    { page: 'projects' },
    { page: 'project-page', scope: 'git:26e8e86382e0920d' },
    { page: 'project-page', scope: 'path:1f44', tab: 'work' },
    { page: 'project-page', scope: 'path:1f44', tab: 'work', kind: 'build', state: 'needs you' },
    { page: 'project-page', scope: 'path:1f44', tab: 'knowledge' },
    { page: 'project-page', scope: 'path:1f44', tab: 'knowledge', topic: 12 },
    { page: 'project-page', scope: 'path:1f44', tab: 'knowledge', show: 'tried', from: 'team' },
    { page: 'project-page', scope: 'path:1f44', tab: 'knowledge', topic: 3, show: 'commands' },
    { page: 'project-page', scope: 'path:1f44', tab: 'knowledge', show: 'how' },
    { page: 'project-page', scope: 'path:1f44', tab: 'knowledge', show: 'review', from: 'you' },
    { page: 'project-page', scope: 'root:a/b', tab: 'settings' },
    { page: 'work' },
    { page: 'work', kind: 'runs' },
    { page: 'work', kind: 'sessions', agent: 'claude-code', state: 'running' },
    { page: 'work', kind: 'explore', project: 'git:26e8e86382e0920d' },
    { page: 'work', kind: 'watches' },
    { page: 'project-page', scope: 'path:1f44', tab: 'work', kind: 'watches' },
    { page: 'note', id: 40 },
    { page: 'search', query: 'release / deploy' },
    { page: 'history' },
    { page: 'history', tab: 'sessions' },
    { page: 'new' },
    { page: 'new', kind: 'build' },
    { page: 'new', kind: 'explore' },
    { page: 'new', kind: 'optimize', repo: '/home/ann/code/api' },
    { page: 'new', repo: '/tmp/a b+c/d?e#f&kind=build' },
    { page: 'setup', chat: 'c_1' },
    { page: 'run', run: 't1' },
    { page: 'run', run: 't1', tab: 'attempts' },
    { page: 'run', run: 't1', tab: 'attempts', item: '7' },
    { page: 'run', run: 't1', tab: 'attempts', item: 'next' },
    { page: 'run', run: 't1', tab: 'attempts', item: 'items' },
    { page: 'run', run: 't1', tab: 'overview', item: 'playbook' },
    { page: 'run', run: 't1', tab: 'agents', item: 't1-2' },
    { page: 'run', run: 't1', tab: 'report' },
    { page: 'run', run: 't1', first: true },
    { page: 'start' },
    { page: 'start', repo: '/home/ann/code/api' },
    { page: 'start', repo: '/tmp/a b+c/d?e#f' },
    { page: 'watch', watch: '5f0c2a9e-1b7d-4c3e-9a51-0d2b6e8f4a17' },
    { page: 'watch', watch: 'a b/c' },
    { page: 'team' },
    { page: 'team-run', uid: 'u1:t1' },
    { page: 'people' },
    { page: 'person', person: 'u_ben' },
    { page: 'person', person: 'a b/c' },
    { page: 'thread', thread: 'th_0-Zz' },
    { page: 'board' },
    { page: 'board', show: 'older' },
    { page: 'board', show: 'results' },
    { page: 'goal', goal: 'g_0-Zz' },
    { page: 'your-mypi' },
    { page: 'your-mypi', tab: 'team' },
    { page: 'your-mypi', tab: 'projects' },
    { page: 'your-mypi', tab: 'did' },
    { page: 'agents' },
    { page: 'agents', project: 'git:26e8e863 x/y' },
    { page: 'expert', id: 12 },
    { page: 'settings' },
    { page: 'help', doc: 'memory', anchor: 'projects-and-topics' },
    { page: 'kit' },
  ];
  for (const page of pages) expect(parse(href(page))).toEqual(page);
  expect(href({ page: 'project', scope: 'profile' })).toBe('#/memories/you');
  expect(href({ page: 'note', id: 40 })).toBe('#/memories/note/40');
  expect(href({ page: 'kit' })).toBe('#/kit');
  // A watch's page (0.31): the address Today's items and alerts have used since item 1.
  expect(href({ page: 'watch', watch: 'w-1' })).toBe('#/watch/w-1');
  expect(href({ page: 'watch', watch: 'a b/c' })).toBe('#/watch/a%20b%2Fc');
  expect(href({ page: 'work', kind: 'watches' })).toBe('#/work?kind=watches');
  // The team's handbook and "Who knows about…" are part of Knowledge (0.29).
  expect(href({ page: 'handbook' })).toBe('#/memories/handbook');
  expect(href({ page: 'project-page', scope: 'git:abc' })).toBe('#/p/git%3Aabc');
  expect(href({ page: 'project-page', scope: 'git:abc', tab: 'knowledge', topic: 3 })).toBe(
    '#/p/git%3Aabc/knowledge/3',
  );
  // The filters are in the address, in one order.
  expect(href({ page: 'work', state: 'needs you', agent: 'codex', kind: 'optimize' })).toBe(
    '#/work?kind=optimize&agent=codex&state=needs+you',
  );
  expect(href({ page: 'project-page', scope: 'git:abc', tab: 'work', kind: 'sessions' })).toBe(
    '#/p/git%3Aabc/work?kind=sessions',
  );
  // Only the Work tab filters: the other tabs take none into their address.
  expect(href({ page: 'project-page', scope: 'git:abc', kind: 'sessions' })).toBe('#/p/git%3Aabc');
  // Knowledge has a page of its own (0.30), and a project's Knowledge tab has filters of its own.
  expect(href({ page: 'knowledge' })).toBe('#/knowledge');
  expect(
    href({ page: 'project-page', scope: 'git:abc', tab: 'knowledge', from: 'team', show: 'tried' }),
  ).toBe('#/p/git%3Aabc/knowledge?show=tried&from=team');
  expect(
    href({ page: 'project-page', scope: 'git:abc', tab: 'knowledge', topic: 3, show: 'how' }),
  ).toBe('#/p/git%3Aabc/knowledge/3?show=how');
  // Each tab takes only its own filters.
  expect(href({ page: 'project-page', scope: 'git:abc', tab: 'work', show: 'tried' })).toBe(
    '#/p/git%3Aabc/work',
  );
  expect(href({ page: 'project-page', scope: 'git:abc', tab: 'knowledge', kind: 'runs' })).toBe(
    '#/p/git%3Aabc/knowledge',
  );
});

test('an address or a page name from before 0.29 leads to where it moved', () => {
  // A project's notes are the Knowledge tab of its page; the notes about you stayed.
  expect(parse('#/memories/git%3Aabc')).toEqual({
    page: 'project-page',
    scope: 'git:abc',
    tab: 'knowledge',
  });
  expect(parse('#/memories/git%3Aabc/3')).toEqual({
    page: 'project-page',
    scope: 'git:abc',
    tab: 'knowledge',
    topic: 3,
  });
  expect(parse('#/memories/profile')).toEqual({ page: 'project', scope: 'profile' });
  expect(parse('#/p/you')).toEqual({ page: 'project', scope: 'profile' });
  // The lists of runs and of sessions are Work with a filter; the questions are on Today.
  expect(parse('#/research')).toEqual({ page: 'work', kind: 'runs' });
  expect(parse('#/sessions')).toEqual({ page: 'work', kind: 'sessions' });
  expect(parse('#/research/inbox')).toEqual({ page: 'home' });
  // The address bar gets the new address; one that did not move is left as it is.
  expect(movedTo('#/memories/git%3Aabc/3')).toBe('#/p/git%3Aabc/knowledge/3');
  expect(movedTo('#/research')).toBe('#/work?kind=runs');
  expect(movedTo('#/sessions')).toBe('#/work?kind=sessions');
  expect(movedTo('#/research/inbox')).toBe('#/');
  // Knowledge has a page of its own (0.30): `#/memories` alone leads there, and every other
  // address under it keeps its page.
  expect(parse('#/memories')).toEqual({ page: 'knowledge' });
  expect(movedTo('#/memories')).toBe('#/knowledge');
  expect(movedTo('#/memories/')).toBe('#/knowledge');
  expect(parse('#/memories/you/3')).toEqual({ page: 'project', scope: 'profile', topic: 3 });
  expect(parse('#/memories/history/recall')).toEqual({ page: 'history', tab: 'recall' });
  for (const hash of [
    '#/knowledge',
    '#/memories/you',
    '#/memories/you/3',
    '#/memories/all',
    '#/memories/all/review',
    '#/memories/handbook',
    '#/memories/note/4',
    '#/memories/search/deploy',
    '#/memories/history',
    '#/memories/history/sessions',
    '#/p/git%3Aabc/knowledge?show=tried&from=team',
    '#/research/t1',
    '#/research/t1/attempts/7',
    '#/research/t1/agents/t1-2',
    '#/research/t1/report',
    '#/research/new?kind=build',
    // A chat that sets a run up is no run: its id is never read as a tab.
    '#/research/new/board',
    '#/sessions/new',
    '#/sessions/s1',
    '#/work?kind=runs',
    '#/p/git%3Aabc',
    '#/nowhere',
    '#note-45',
  ])
    expect(movedTo(hash), hash).toBeNull();
  // A chat from before 0.29 names pages as they were then, and so does an older computer's
  // assistant: each still leads somewhere.
  const old = (page: string, more: object = {}) => href({ page, ...more } as unknown as PageTarget);
  expect(old('research')).toBe('#/work?kind=runs');
  expect(old('sessions')).toBe('#/work?kind=sessions');
  expect(old('inbox')).toBe('#/');
  expect(old('memories')).toBe('#/knowledge');
  expect(old('project', { scope: 'git:abc' })).toBe('#/p/git%3Aabc/knowledge');
  expect(old('project', { scope: 'git:abc', topic: 3 })).toBe('#/p/git%3Aabc/knowledge/3');
});

test("a run's seven tabs are four: an old tab's address opens where its content is now", () => {
  // Board, Experiments and Items are in Attempts; the playbook is a section of Overview.
  const moved: [string, string, PageTarget][] = [
    ['board', 'attempts/next', { page: 'run', run: 't1', tab: 'attempts', item: 'next' }],
    ['plan', 'attempts/next', { page: 'run', run: 't1', tab: 'attempts', item: 'next' }],
    ['experiments', 'attempts', { page: 'run', run: 't1', tab: 'attempts' }],
    ['experiments/7', 'attempts/7', { page: 'run', run: 't1', tab: 'attempts', item: '7' }],
    ['items', 'attempts/items', { page: 'run', run: 't1', tab: 'attempts', item: 'items' }],
    ['items/case-3', 'attempts/items', { page: 'run', run: 't1', tab: 'attempts', item: 'items' }],
    [
      'playbook',
      'overview/playbook',
      { page: 'run', run: 't1', tab: 'overview', item: 'playbook' },
    ],
  ];
  for (const [was, now, target] of moved) {
    expect(parse(`#/research/t1/${was}`), was).toEqual(target);
    // The address bar gets the new address.
    expect(movedTo(`#/research/t1/${was}`), was).toBe(`#/research/t1/${now}`);
  }
  // A link made with an old tab's name leads to the new address: the assistant's open tool still
  // says `experiments`, and so does a chat from before 0.29.
  expect(href({ page: 'run', run: 't1', tab: 'experiments', item: '3' })).toBe(
    '#/research/t1/attempts/3',
  );
  expect(href({ page: 'run', run: 't1', tab: 'board' })).toBe('#/research/t1/attempts/next');
  expect(href({ page: 'run', run: 't1', tab: 'playbook' })).toBe('#/research/t1/overview/playbook');
  // A tab named like something every object has is only a tab the page does not know.
  expect(parse('#/research/t1/constructor')).toEqual({
    page: 'run',
    run: 't1',
    tab: 'constructor',
  });
  expect(movedTo('#/research/t1/constructor')).toBeNull();
});

test('deep addresses parse; unknown ones go home', () => {
  expect(parse('#/p/git%3Aabc/knowledge/3')).toEqual({
    page: 'project-page',
    scope: 'git:abc',
    tab: 'knowledge',
    topic: 3,
  });
  // A tab the page does not have opens its Overview; a topic belongs to Knowledge alone.
  expect(parse('#/p/git%3Aabc/people')).toEqual({ page: 'project-page', scope: 'git:abc' });
  expect(parse('#/p/git%3Aabc/settings/3')).toEqual({
    page: 'project-page',
    scope: 'git:abc',
    tab: 'settings',
  });
  // A filter the list does not know is left out.
  expect(parse('#/work?kind=watch&agent=pi&state=asleep&who=all&project=git%3Aabc')).toEqual({
    page: 'work',
    agent: 'pi',
    project: 'git:abc',
  });
  expect(parse('#/p/git%3Aabc/work?state=done&project=git%3Aother')).toEqual({
    page: 'project-page',
    scope: 'git:abc',
    tab: 'work',
    state: 'done',
  });
  // Knowledge's filters (0.30): what it does not know is left out, and so are Work's.
  expect(parse('#/p/git%3Aabc/knowledge?show=lessons&from=all&kind=runs')).toEqual({
    page: 'project-page',
    scope: 'git:abc',
    tab: 'knowledge',
  });
  expect(parse('#/p/git%3Aabc/knowledge?from=you&show=review')).toEqual({
    page: 'project-page',
    scope: 'git:abc',
    tab: 'knowledge',
    show: 'review',
    from: 'you',
  });
  expect(parse('#/p/git%3Aabc?show=tried')).toEqual({ page: 'project-page', scope: 'git:abc' });
  expect(parse('#/knowledge/more')).toEqual({ page: 'knowledge' });
  expect(parse('#/research/abc/agents/a1')).toEqual({
    page: 'run',
    run: 'abc',
    tab: 'agents',
    item: 'a1',
  });
  for (const hash of ['', '#', '#/', '#/nowhere', '#/projects', '#note-45', '#/%E0%A4%A'])
    expect(parse(hash)).toEqual({ page: 'home' });
  expect(parse('#/kit')).toEqual({ page: 'kit' });
  // A watch's page needs its id; an address of a watch with no id goes home.
  expect(parse('#/watch/w-1')).toEqual({ page: 'watch', watch: 'w-1' });
  expect(parse('#/watch/w-1/more')).toEqual({ page: 'watch', watch: 'w-1' });
  expect(parse('#/watch')).toEqual({ page: 'home' });
  // Today's start box opens the new-run form with a kind; a kind it does not know is left out.
  expect(href({ page: 'new', kind: 'optimize' })).toBe('#/research/new?kind=optimize');
  expect(parse('#/research/new?kind=build&x=1')).toEqual({ page: 'new', kind: 'build' });
  expect(parse('#/research/new?kind=watch')).toEqual({ page: 'new' });
  expect(parse('#/research/new')).toEqual({ page: 'new' });
  // 0.32: a finished run's "Write your own goal" opens the form in the run's repository.
  expect(href({ page: 'new', kind: 'optimize', repo: '/home/ann/my api' })).toBe(
    '#/research/new?kind=optimize&repo=%2Fhome%2Fann%2Fmy%20api',
  );
  expect(parse('#/research/new/c_1')).toEqual({ page: 'setup', chat: 'c_1' });
  // 0.32: the first-run page, with the repository to start with, and a first run's page.
  expect(href({ page: 'start' })).toBe('#/start');
  expect(href({ page: 'start', repo: '/home/ann/my api' })).toBe(
    '#/start?repo=%2Fhome%2Fann%2Fmy%20api',
  );
  expect(parse('#/start?repo=%2Fhome%2Fann%2Fapi')).toEqual({
    page: 'start',
    repo: '/home/ann/api',
  });
  expect(parse('#/start?repo=')).toEqual({ page: 'start' });
  expect(parse('#/start/more?x=1')).toEqual({ page: 'start' });
  expect(href({ page: 'run', run: 't1', first: true })).toBe('#/research/t1?first=1');
  expect(parse('#/research/t1?first=1')).toEqual({ page: 'run', run: 't1', first: true });
  expect(parse('#/research/t1?first=0')).toEqual({ page: 'run', run: 't1' });
  // Neither is an old address to rewrite.
  expect(movedTo('#/research/t1?first=1')).toBeNull();
  expect(movedTo('#/start?repo=%2Fa')).toBeNull();
  expect(href({ page: 'all', review: true })).toBe('#/memories/all/review');
  // 0.35: the addresses Today's items and alerts use for a thread, and Your MyPi's.
  expect(href({ page: 'thread', thread: 'th_1' })).toBe('#/threads/th_1');
  expect(href({ page: 'your-mypi' })).toBe('#/you/agent');
  expect(parse('#/threads')).toEqual({ page: 'people' });
  expect(parse('#/you')).toEqual({ page: 'your-mypi' });
  expect(parse('#/you/agent/rules')).toEqual({ page: 'your-mypi' });
});

test("each page belongs to one of the shell's places, or to the foot of its rail", () => {
  expect(currentOf({ page: 'home' })).toEqual({ place: 'today' });
  expect(currentOf({ page: 'knowledge' })).toEqual({ place: 'knowledge' });
  expect(currentOf({ page: 'note', id: 1 })).toEqual({ place: 'knowledge' });
  expect(currentOf({ page: 'handbook' })).toEqual({ place: 'knowledge' });
  expect(currentOf({ page: 'project', scope: 'profile', topic: 3 })).toEqual({
    place: 'knowledge',
  });
  // A project's page opens that project in the rail, at any of its tabs. It is in no place.
  for (const tab of [undefined, 'work', 'knowledge', 'settings'] as const)
    expect(currentOf({ page: 'project-page', scope: 'git:abc', ...(tab && { tab }) })).toEqual({
      project: '#/p/git%3Aabc',
    });
  // Work is the list of both; with a kind it is the list of the runs, or of the sessions.
  expect(currentOf({ page: 'work' })).toEqual({ place: 'work' });
  expect(currentOf({ page: 'work', state: 'running' })).toEqual({ place: 'work' });
  expect(currentOf({ page: 'work', kind: 'runs' })).toEqual({ place: 'work', work: 'runs' });
  expect(currentOf({ page: 'work', kind: 'build' })).toEqual({ place: 'work', work: 'runs' });
  expect(currentOf({ page: 'work', kind: 'sessions' })).toEqual({
    place: 'work',
    work: 'sessions',
  });
  expect(currentOf({ page: 'setup', chat: 'c' })).toEqual({ place: 'work', work: 'runs' });
  // The first-run page starts a run (0.32).
  expect(currentOf({ page: 'start', repo: '/a' })).toEqual({ place: 'work', work: 'runs' });
  expect(currentOf({ page: 'run', run: 't1', tab: 'attempts' })).toEqual({
    place: 'work',
    work: 'runs',
  });
  expect(currentOf({ page: 'session', id: 's1' })).toEqual({ place: 'work', work: 'sessions' });
  // The watches (0.31) are in Work, with no line of their own under it.
  expect(currentOf({ page: 'work', kind: 'watches' })).toEqual({ place: 'work' });
  expect(currentOf({ page: 'watch', watch: 'w-1' })).toEqual({ place: 'work' });
  // A result the team shared is one of the team's runs in Work (0.29).
  expect(currentOf({ page: 'team-run', uid: 'u' })).toEqual({ place: 'work', work: 'runs' });
  // People (0.35), Team, Settings and Help are at the foot, and their links say so themselves. The kit belongs
  // to no place: no menu leads to it.
  for (const page of [
    { page: 'projects' },
    { page: 'people' },
    { page: 'person', person: 'u_ben' },
    { page: 'thread', thread: 'th_1' },
    { page: 'your-mypi', tab: 'team' },
    { page: 'team' },
    { page: 'settings' },
    { page: 'help' },
    { page: 'kit' },
  ] satisfies PageTarget[])
    expect(currentOf(page), page.page).toEqual({});
});

test("Work's Team side leads to the board (0.36), from an address, a chat or an older computer", () => {
  for (const old of ['#/work?who=team', '#/work?kind=runs&who=team', '#work?who=team&state=done']) {
    expect(parse(old), old).toEqual({ page: 'board' });
    expect(movedTo(old), old).toBe('#/board');
  }
  // The other lists of Work stay where they are.
  for (const own of ['#/work', '#/work?kind=runs', '#/work?who=me', '#/board', '#/board/g_1'])
    expect(movedTo(own), own).toBeNull();
  // An assistant of a computer before 0.36 names the page so.
  expect(href({ page: 'work', who: 'team', kind: 'build' })).toBe('#/board');
  expect(currentOf({ page: 'board' })).toEqual({ place: 'work', work: 'board' });
  expect(currentOf({ page: 'goal', goal: 'g_1' })).toEqual({ place: 'work', work: 'board' });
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
    watch: 'w 1',
    person: 'u 1',
    thread: 'th_1',
    goal: 'g_1',
    expert: 3,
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
  expect(pageHash(PAGES.find((e) => e.name === 'run-attempt')!, ids)).toBe(
    '#/research/t1/attempts/7',
  );
  expect(parse(pageHash(PAGES.find((e) => e.name === 'project-knowledge')!, ids))).toEqual({
    page: 'project-page',
    scope: ids.project,
    tab: 'knowledge',
  });
  // Names are file names (the screenshots), and no two entries share a name or an address.
  for (const entry of PAGES) expect(entry.name).toMatch(/^[a-z][a-z-]*$/);
  expect(new Set(PAGES.map((e) => e.name)).size).toBe(PAGES.length);
  expect(new Set(PAGES.map((e) => e.hash)).size).toBe(PAGES.length);
  // A page added to PageTarget does not compile here until it is listed, and then needs an entry.
  const kinds: Record<PageTarget['page'], true> = {
    home: true,
    knowledge: true,
    handbook: true,
    import: true,
    all: true,
    project: true,
    note: true,
    search: true,
    history: true,
    projects: true,
    'project-page': true,
    work: true,
    board: true,
    goal: true,
    new: true,
    setup: true,
    run: true,
    team: true,
    'team-run': true,
    people: true,
    person: true,
    thread: true,
    'your-mypi': true,
    settings: true,
    help: true,
    'new-session': true,
    session: true,
    watch: true,
    start: true,
    agents: true,
    expert: true,
    kit: true,
  };
  expect([...new Set(PAGES.map((e) => e.page))].sort()).toEqual(Object.keys(kinds).sort());
});
