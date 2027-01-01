import type {
  KnowledgeFilter,
  KnowledgeShow,
  MyPiTab,
  PageTarget,
  ProjectTab,
  ResearchKind,
  SessionAgent,
  WorkFilter,
  WorkKind,
} from '@mypi/shared';
import { STATE_WORDS, type StateWord } from '../../../packages/shared/src/words.js';

const enc = encodeURIComponent;
const RUN_KINDS = ['optimize', 'build', 'explore'] satisfies ResearchKind[];
const KINDS: readonly string[] = RUN_KINDS;
const WORK_KINDS: readonly string[] = [
  'runs',
  ...RUN_KINDS,
  'sessions',
  'watches',
] satisfies WorkKind[];
const AGENTS: readonly string[] = ['pi', 'claude-code', 'codex'] satisfies SessionAgent[];
const PROJECT_TABS: readonly string[] = ['work', 'knowledge', 'settings'] satisfies ProjectTab[];
const MYPI_TABS: readonly string[] = ['team', 'projects', 'did'] satisfies MyPiTab[];
const SHOWS: readonly string[] = ['how', 'tried', 'commands', 'review'] satisfies KnowledgeShow[];
/** The Work list's filters in an address (`?kind=runs&state=needs+you`); what it does not know is left out. */
function workFilter(query: URLSearchParams): WorkFilter {
  const one = (name: string, known: readonly string[]) => {
    const value = query.get(name) ?? '';
    return known.includes(value) ? value : undefined;
  };
  const kind = one('kind', WORK_KINDS) as WorkKind | undefined;
  const agent = one('agent', AGENTS) as SessionAgent | undefined;
  const state = one('state', STATE_WORDS) as StateWord | undefined;
  return {
    ...(kind && { kind }),
    ...(agent && { agent }),
    ...(state && { state }),
  };
}
/** What the board shows in place of the goals on it (`#/board/results`). A goal's id begins with `g_`, so it is neither. */
const BOARD_SHOWS: readonly string[] = ['older', 'results'];
/** A project's Knowledge filters in an address (`?show=tried&from=team`), as Work's are (0.30). */
function knowledgeFilter(query: URLSearchParams): KnowledgeFilter {
  const show = query.get('show') ?? '';
  const from = query.get('from') ?? '';
  return {
    ...(SHOWS.includes(show) && { show: show as KnowledgeShow }),
    ...((from === 'you' || from === 'team') && { from }),
  };
}
/** The filters as the end of an address, in one order; nothing when none is set. */
function filterQuery<T extends object>(filter: T, names: readonly (keyof T & string)[]): string {
  const params = new URLSearchParams();
  for (const name of names) {
    const value = filter[name];
    if (typeof value === 'string' && value) params.set(name, value);
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}
const workQuery = (filter: WorkFilter & { project?: string }) =>
  filterQuery(filter, ['kind', 'agent', 'state', 'project']);
const knowledgeQuery = (filter: KnowledgeFilter) => filterQuery(filter, ['show', 'from']);
/**
 * A run's tabs until 0.29, and where each one's content is now. Board, Experiments and Items are in
 * Attempts, and the playbook is a section of Overview. `item` names the part of the tab to open at.
 */
const RUN_TAB_WAS = new Map<string, { tab: string; item?: string }>([
  ['board', { tab: 'attempts', item: 'next' }],
  ['plan', { tab: 'attempts', item: 'next' }],
  ['experiments', { tab: 'attempts' }],
  ['items', { tab: 'attempts', item: 'items' }],
  ['playbook', { tab: 'overview', item: 'playbook' }],
]);
/**
 * A run's tab and item as its page has them now. An address or a link from before 0.29 (and the
 * assistant of an older computer) may still name a tab that folded into another.
 */
function runPlace(tab?: string, item?: string): { tab?: string; item?: string } {
  const now = tab ? RUN_TAB_WAS.get(tab) : undefined;
  if (!now) return { ...(tab && { tab }), ...(item && { item }) };
  // An attempt keeps its number (`experiments/7`). The other old tabs took no item.
  const at = now.item ?? (tab === 'experiments' ? item : undefined);
  return { tab: now.tab, ...(at && { item: at }) };
}
/** The page a hash shows. An address of 0.28 that moved shows the page it moved to. */
export function parse(hash: string): PageTarget {
  const [path = '', search = ''] = hash.replace(/^#\/?/, '').split('?', 2);
  const query = new URLSearchParams(search);
  let parts: string[];
  try {
    parts = path.split('/').map(decodeURIComponent);
  } catch {
    return { page: 'home' };
  }
  const [a = '', b, c, d] = parts;
  const number = (part: string | undefined) => (part && /^\d+$/.test(part) ? Number(part) : 0);
  const about = (part: string | undefined) => part === 'you' || part === 'profile';
  if (a === 'p') {
    if (!b) return { page: 'projects' };
    // The notes about you are no project: they stay with the rest of Knowledge.
    if (about(b)) return { page: 'project', scope: 'profile' };
    const tab = PROJECT_TABS.includes(c ?? '') ? (c as ProjectTab) : undefined;
    const topic = tab === 'knowledge' ? number(d) : 0;
    return {
      page: 'project-page',
      scope: b,
      ...(tab && { tab }),
      ...(topic && { topic }),
      ...(tab === 'work' ? workFilter(query) : {}),
      ...(tab === 'knowledge' ? knowledgeFilter(query) : {}),
    };
  }
  // 0.30: the Knowledge place has a page of its own.
  if (a === 'knowledge') return { page: 'knowledge' };
  // 0.36: the board of your teams.
  if (a === 'board') {
    if (!b) return { page: 'board' };
    return BOARD_SHOWS.includes(b)
      ? { page: 'board', show: b as 'older' | 'results' }
      : { page: 'goal', goal: b };
  }
  if (a === 'work') {
    // Until 0.36 the team's runs were here: the board has them now.
    if (query.get('who') === 'team') return { page: 'board' };
    const project = query.get('project');
    return { page: 'work', ...workFilter(query), ...(project && { project }) };
  }
  if (a === 'memories') {
    // Until 0.30 Knowledge opened on the notes about you here: it has a page of its own now.
    if (!b) return { page: 'knowledge' };
    if (b === 'handbook') return { page: 'handbook' };
    if (b === 'import') return { page: 'import' };
    if (b === 'all') return { page: 'all', ...(c === 'review' ? { review: true } : {}) };
    if (b === 'note' && c) return { page: 'note', id: Number(c) };
    if (b === 'search') return { page: 'search', query: c ?? '' };
    if (b === 'history') return { page: 'history', ...(c ? { tab: c } : {}) };
    const topic = number(c);
    if (about(b)) return { page: 'project', scope: 'profile', ...(topic && { topic }) };
    // Until 0.29 a project's notes were here: they are the Knowledge tab of its page now.
    return { page: 'project-page', scope: b, tab: 'knowledge', ...(topic && { topic }) };
  }
  // Until 0.29 the questions had a list of their own: Today has them.
  if (a === 'research' && b === 'inbox') return { page: 'home' };
  if (a === 'research' && b === 'new') {
    if (c) return { page: 'setup', chat: c };
    // The new-run form takes the kind to start with after `?`, and from 0.32 the repository.
    const kind = query.get('kind') ?? '';
    const repo = query.get('repo');
    return {
      page: 'new',
      ...(KINDS.includes(kind) ? { kind: kind as ResearchKind } : {}),
      ...(repo && { repo }),
    };
  }
  if (a === 'research' && b)
    return {
      page: 'run',
      run: b,
      ...runPlace(c, d),
      // 0.32: a first run, opened from the first-run page.
      ...(query.get('first') === '1' && { first: true }),
    };
  // 0.32: the first-run page; `?repo=` names the repository to start with.
  if (a === 'start') {
    const repo = query.get('repo');
    return { page: 'start', ...(repo && { repo }) };
  }
  // 0.31: a watch's page. Today's items and alerts have linked here since item 1 of 0.31.
  if (a === 'watch' && b) return { page: 'watch', watch: b };
  if (a === 'team' && b === 'run' && c) return { page: 'team-run', uid: c };
  // 0.35: people, threads and Your MyPi.
  if (a === 'people') return b ? { page: 'person', person: b } : { page: 'people' };
  if (a === 'threads') return b ? { page: 'thread', thread: b } : { page: 'people' };
  if (a === 'you')
    return {
      page: 'your-mypi',
      ...(MYPI_TABS.includes(c ?? '') && { tab: c as MyPiTab }),
    };
  // 0.38: Agents, and one expert by its number.
  if (a === 'agents' && b && /^\d+$/.test(b)) return { page: 'expert', id: Number(b) };
  if (a === 'agents') {
    const project = query.get('project');
    return { page: 'agents', ...(project && { project }) };
  }
  if (a === 'sessions' && b === 'new') return { page: 'new-session' };
  if (a === 'sessions' && b) return { page: 'session', id: b };
  // Until 0.29 the runs and the sessions each had a list: both are in Work.
  if (a === 'research') return { page: 'work', kind: 'runs' };
  if (a === 'sessions') return { page: 'work', kind: 'sessions' };
  if (a === 'help') return { page: 'help', ...(b ? { doc: b } : {}), ...(c ? { anchor: c } : {}) };
  if (a === 'team' || a === 'settings' || a === 'kit') return { page: a };
  return { page: 'home' };
}
/**
 * Pages that moved, by the name they had: three of 0.28 in 0.29, and `memories` in 0.30. A chat
 * from before may still link to one, and so may the assistant of a computer on an older release.
 */
const MOVED: Record<string, PageTarget> = {
  research: { page: 'work', kind: 'runs' },
  sessions: { page: 'work', kind: 'sessions' },
  inbox: { page: 'home' },
  memories: { page: 'knowledge' },
};
/** The address of a page. */
export function href(t: PageTarget): string {
  const moved = MOVED[t.page];
  if (moved) return href(moved);
  switch (t.page) {
    case 'home':
      return '#/';
    case 'all':
      return `#/memories/all${t.review ? '/review' : ''}`;
    case 'handbook':
      return '#/memories/handbook';
    case 'import':
      return '#/memories/import';
    case 'projects':
      return '#/p';
    case 'project-page': {
      const tab = t.tab ? `/${t.tab}` : '';
      const topic = t.tab === 'knowledge' && t.topic ? `/${t.topic}` : '';
      const filters =
        t.tab === 'work' ? workQuery(t) : t.tab === 'knowledge' ? knowledgeQuery(t) : '';
      return `#/p/${enc(t.scope)}${tab}${topic}${filters}`;
    }
    case 'work':
      // A chat or a computer from before 0.36 may still ask for the team's runs.
      return t.who === 'team' ? '#/board' : `#/work${workQuery(t)}`;
    case 'board':
      return `#/board${t.show ? `/${t.show}` : ''}`;
    case 'goal':
      return `#/board/${enc(t.goal)}`;
    case 'project':
      // A project's notes are the Knowledge tab of its page (0.29); the notes about you stay.
      return t.scope === 'profile'
        ? `#/memories/you${t.topic ? `/${t.topic}` : ''}`
        : href({
            page: 'project-page',
            scope: t.scope,
            tab: 'knowledge',
            ...(t.topic ? { topic: t.topic } : {}),
          });
    case 'note':
      return `#/memories/note/${t.id}`;
    case 'search':
      return `#/memories/search/${enc(t.query)}`;
    case 'history':
      return `#/memories/history${t.tab ? `/${t.tab}` : ''}`;
    case 'new': {
      const query = [t.kind && `kind=${t.kind}`, t.repo && `repo=${enc(t.repo)}`].filter(Boolean);
      return `#/research/new${query.length ? `?${query.join('&')}` : ''}`;
    }
    case 'setup':
      return `#/research/new/${enc(t.chat)}`;
    case 'run': {
      const { tab, item } = runPlace(t.tab, t.item);
      return `#/research/${enc(t.run)}${tab ? `/${enc(tab)}` : ''}${item ? `/${enc(item)}` : ''}${t.first ? '?first=1' : ''}`;
    }
    case 'start':
      return `#/start${t.repo ? `?repo=${enc(t.repo)}` : ''}`;
    case 'watch':
      return `#/watch/${enc(t.watch)}`;
    case 'team-run':
      return `#/team/run/${enc(t.uid)}`;
    case 'person':
      return `#/people/${enc(t.person)}`;
    case 'thread':
      return `#/threads/${enc(t.thread)}`;
    case 'your-mypi':
      return `#/you/agent${t.tab ? `/${t.tab}` : ''}`;
    case 'agents':
      return `#/agents${t.project ? `?project=${enc(t.project)}` : ''}`;
    case 'expert':
      return `#/agents/${t.id}`;
    case 'help':
      return `#/help${t.doc ? `/${t.doc}${t.anchor ? `/${t.anchor}` : ''}` : ''}`;
    case 'new-session':
      return '#/sessions/new';
    case 'session':
      return `#/sessions/${enc(t.id)}`;
    default:
      return `#/${t.page}`;
  }
}
/**
 * The places whose addresses moved in 0.29, `#/memories` alone in 0.30, and Work's Team side in 0.36: only an
 * address there is ever rewritten.
 */
const WAS = new Set(['memories', 'research', 'sessions', 'work']);
const place = (hash: string) => hash.replace(/^#\/?/, '').split(/[/?]/)[0] ?? '';
/**
 * Where an older address leads now (`#/research` to `#/work?kind=runs`, `#/memories` to
 * `#/knowledge`), or null when the address is still its page's own. The app puts the new one in
 * the address bar.
 */
export function movedTo(hash: string): string | null {
  if (!WAS.has(place(hash))) return null;
  const target = parse(hash);
  const to = href(target);
  if (place(to) !== place(hash)) return to;
  // A run's page stayed, and four of its tabs moved into the others.
  const tab = hash.replace(/^#\/?/, '').split(/[/?]/)[2] ?? '';
  return target.page === 'run' && RUN_TAB_WAS.has(tab) ? to : null;
}
/** Show a page in place of the one open: its address replaces this one, with no step for Back. */
export function replacePage(t: PageTarget) {
  history.replaceState(null, '', href(t));
  dispatchEvent(new HashChangeEvent('hashchange'));
}
/** What only the data knows in an address: `PAGES` writes each as `:run`, `:note` and so on. */
export interface PageIds {
  /** A project's scope, as its page has it. */
  project: string;
  note: number;
  /** Words to search the notes for. */
  query: string;
  /** A research run, one of its agents, and the number of one of its attempts. */
  run: string;
  agent: string;
  experiment: number;
  /** A chat that is setting up research. */
  chat: string;
  session: string;
  /** A run shared with the team. */
  teamRun: string;
  /** A watch of this computer (0.31). */
  watch: string;
  /** A teammate, and a thread with one (0.35). */
  person: string;
  thread: string;
  /** A goal on a team's board (0.36). */
  goal: string;
  /** An expert of a project (0.38). */
  expert: number;
}
export interface PageEntry {
  /** A short name of its own, fit for a file name. */
  name: string;
  /** The page its address leads to. */
  page: PageTarget['page'];
  /** Its address, with `:name` where the data decides (see `PageIds`). */
  hash: string;
}
/**
 * Every page the app can show, once each: the tabs and sub-pages too. The browser check
 * (`tests/e2e/pages.test.ts`) opens them all, so a new page belongs here.
 */
export const PAGES: readonly PageEntry[] = [
  { name: 'home', page: 'home', hash: '#/' },
  { name: 'projects', page: 'projects', hash: '#/p' },
  { name: 'project', page: 'project-page', hash: '#/p/:project' },
  { name: 'project-work', page: 'project-page', hash: '#/p/:project/work' },
  { name: 'project-knowledge', page: 'project-page', hash: '#/p/:project/knowledge' },
  // Its filters (0.30): each kind, and whose it is.
  { name: 'project-knowledge-how', page: 'project-page', hash: '#/p/:project/knowledge?show=how' },
  {
    name: 'project-knowledge-tried',
    page: 'project-page',
    hash: '#/p/:project/knowledge?show=tried',
  },
  {
    name: 'project-knowledge-commands',
    page: 'project-page',
    hash: '#/p/:project/knowledge?show=commands',
  },
  {
    name: 'project-knowledge-review',
    page: 'project-page',
    hash: '#/p/:project/knowledge?show=review',
  },
  { name: 'project-knowledge-you', page: 'project-page', hash: '#/p/:project/knowledge?from=you' },
  {
    name: 'project-knowledge-team',
    page: 'project-page',
    hash: '#/p/:project/knowledge?show=tried&from=team',
  },
  { name: 'project-settings', page: 'project-page', hash: '#/p/:project/settings' },
  { name: 'work', page: 'work', hash: '#/work' },
  { name: 'work-runs', page: 'work', hash: '#/work?kind=runs' },
  { name: 'work-sessions', page: 'work', hash: '#/work?kind=sessions' },
  { name: 'board', page: 'board', hash: '#/board' },
  { name: 'board-older', page: 'board', hash: '#/board/older' },
  { name: 'board-results', page: 'board', hash: '#/board/results' },
  { name: 'goal', page: 'goal', hash: '#/board/:goal' },
  { name: 'knowledge', page: 'knowledge', hash: '#/knowledge' },
  { name: 'memories-you', page: 'project', hash: '#/memories/you' },
  { name: 'memories-all', page: 'all', hash: '#/memories/all' },
  { name: 'memories-handbook', page: 'handbook', hash: '#/memories/handbook' },
  { name: 'memories-import', page: 'import', hash: '#/memories/import' },
  { name: 'memories-note', page: 'note', hash: '#/memories/note/:note' },
  { name: 'memories-search', page: 'search', hash: '#/memories/search/:query' },
  { name: 'history', page: 'history', hash: '#/memories/history' },
  { name: 'history-recall', page: 'history', hash: '#/memories/history/recall' },
  { name: 'history-sessions', page: 'history', hash: '#/memories/history/sessions' },
  { name: 'research-new', page: 'new', hash: '#/research/new' },
  { name: 'research-setup', page: 'setup', hash: '#/research/new/:chat' },
  // 0.32: the first-run page, with no repository chosen yet.
  { name: 'start', page: 'start', hash: '#/start' },
  { name: 'run', page: 'run', hash: '#/research/:run' },
  { name: 'run-first', page: 'run', hash: '#/research/:run?first=1' },
  { name: 'run-playbook', page: 'run', hash: '#/research/:run/overview/playbook' },
  // 0.33: the run's evidence, a section of Overview (Today's evidence lines open it).
  { name: 'run-evidence', page: 'run', hash: '#/research/:run/overview/evidence' },
  { name: 'run-attempts', page: 'run', hash: '#/research/:run/attempts' },
  { name: 'run-attempt', page: 'run', hash: '#/research/:run/attempts/:experiment' },
  { name: 'run-next', page: 'run', hash: '#/research/:run/attempts/next' },
  { name: 'run-items', page: 'run', hash: '#/research/:run/attempts/items' },
  { name: 'run-agents', page: 'run', hash: '#/research/:run/agents' },
  { name: 'run-agent', page: 'run', hash: '#/research/:run/agents/:agent' },
  { name: 'run-report', page: 'run', hash: '#/research/:run/report' },
  { name: 'watch', page: 'watch', hash: '#/watch/:watch' },
  { name: 'session-new', page: 'new-session', hash: '#/sessions/new' },
  { name: 'session', page: 'session', hash: '#/sessions/:session' },
  { name: 'team', page: 'team', hash: '#/team' },
  { name: 'team-run', page: 'team-run', hash: '#/team/run/:teamRun' },
  { name: 'people', page: 'people', hash: '#/people' },
  { name: 'person', page: 'person', hash: '#/people/:person' },
  { name: 'thread', page: 'thread', hash: '#/threads/:thread' },
  { name: 'your-mypi', page: 'your-mypi', hash: '#/you/agent' },
  { name: 'your-mypi-team', page: 'your-mypi', hash: '#/you/agent/team' },
  { name: 'your-mypi-projects', page: 'your-mypi', hash: '#/you/agent/projects' },
  { name: 'your-mypi-did', page: 'your-mypi', hash: '#/you/agent/did' },
  // 0.38: Agents, and one expert.
  { name: 'agents', page: 'agents', hash: '#/agents' },
  { name: 'expert', page: 'expert', hash: '#/agents/:expert' },
  { name: 'settings', page: 'settings', hash: '#/settings' },
  { name: 'help', page: 'help', hash: '#/help' },
  { name: 'help-guide', page: 'help', hash: '#/help/commands' },
  { name: 'help-anchor', page: 'help', hash: '#/help/memory/projects-and-topics' },
  // The app's own pieces on one page. No menu leads here.
  { name: 'kit', page: 'kit', hash: '#/kit' },
];
/** An entry's address, with the data's own ids filled in. */
export function pageHash(entry: PageEntry, ids: PageIds): string {
  return entry.hash.replace(/:(\w+)/g, (_, key: keyof PageIds) => enc(String(ids[key])));
}
/** The page in the address bar. */
export function currentPage(): PageTarget {
  return parse(location.hash);
}
