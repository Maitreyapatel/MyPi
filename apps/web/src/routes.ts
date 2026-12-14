import type { PageTarget, ResearchKind } from '@mypi/shared';

const enc = encodeURIComponent;
const KINDS: readonly string[] = ['optimize', 'build', 'explore'] satisfies ResearchKind[];
/** The page a hash shows. */
export function parse(hash: string): PageTarget {
  // The new-run form takes the kind to start with after `?` (its next segment is a setup chat).
  const asked = /^#?\/?research\/new\?(.*)$/.exec(hash);
  if (asked) {
    const kind = new URLSearchParams(asked[1]).get('kind') ?? '';
    return { page: 'new', ...(KINDS.includes(kind) ? { kind: kind as ResearchKind } : {}) };
  }
  let parts: string[];
  try {
    parts = hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  } catch {
    return { page: 'home' };
  }
  const [a = '', b, c, d] = parts;
  const topic = c && /^\d+$/.test(c) ? { topic: Number(c) } : {};
  if (a === 'memories') {
    if (!b) return { page: 'memories' };
    if (b === 'all') return { page: 'all', ...(c === 'review' ? { review: true } : {}) };
    if (b === 'note' && c) return { page: 'note', id: Number(c) };
    if (b === 'search') return { page: 'search', query: c ?? '' };
    if (b === 'history') return { page: 'history', ...(c ? { tab: c } : {}) };
    return { page: 'project', scope: b === 'you' ? 'profile' : b, ...topic };
  }
  if (a === 'research' && b === 'inbox') return { page: 'inbox' };
  if (a === 'research' && b === 'new') return c ? { page: 'setup', chat: c } : { page: 'new' };
  if (a === 'research' && b)
    return { page: 'run', run: b, ...(c ? { tab: c } : {}), ...(d ? { item: d } : {}) };
  if (a === 'team' && b === 'run' && c) return { page: 'team-run', uid: c };
  if (a === 'sessions' && b === 'new') return { page: 'new-session' };
  if (a === 'sessions' && b) return { page: 'session', id: b };
  if (a === 'sessions') return { page: 'sessions' };
  if (a === 'help') return { page: 'help', ...(b ? { doc: b } : {}), ...(c ? { anchor: c } : {}) };
  if (a === 'research' || a === 'team' || a === 'settings' || a === 'kit') return { page: a };
  return { page: 'home' };
}
/** The address of a page. */
export function href(t: PageTarget): string {
  switch (t.page) {
    case 'home':
      return '#/';
    case 'all':
      return `#/memories/all${t.review ? '/review' : ''}`;
    case 'project':
      return `#/memories/${t.scope === 'profile' ? 'you' : enc(t.scope)}${t.topic ? `/${t.topic}` : ''}`;
    case 'note':
      return `#/memories/note/${t.id}`;
    case 'search':
      return `#/memories/search/${enc(t.query)}`;
    case 'history':
      return `#/memories/history${t.tab ? `/${t.tab}` : ''}`;
    case 'inbox':
      return '#/research/inbox';
    case 'new':
      return `#/research/new${t.kind ? `?kind=${t.kind}` : ''}`;
    case 'setup':
      return `#/research/new/${enc(t.chat)}`;
    case 'run':
      return `#/research/${enc(t.run)}${t.tab ? `/${t.tab}` : ''}${t.item ? `/${enc(t.item)}` : ''}`;
    case 'team-run':
      return `#/team/run/${enc(t.uid)}`;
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
/** What only the data knows in an address: `PAGES` writes each as `:run`, `:note` and so on. */
export interface PageIds {
  /** A project's scope, as Memories lists it. */
  project: string;
  note: number;
  /** Words to search the notes for. */
  query: string;
  /** A research run, one of its agents, and the number of one of its experiments. */
  run: string;
  agent: string;
  experiment: number;
  /** A chat that is setting up research. */
  chat: string;
  session: string;
  /** A run shared with the team. */
  teamRun: string;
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
  { name: 'memories', page: 'memories', hash: '#/memories' },
  { name: 'memories-you', page: 'project', hash: '#/memories/you' },
  { name: 'memories-project', page: 'project', hash: '#/memories/:project' },
  { name: 'memories-all', page: 'all', hash: '#/memories/all' },
  { name: 'memories-note', page: 'note', hash: '#/memories/note/:note' },
  { name: 'memories-search', page: 'search', hash: '#/memories/search/:query' },
  { name: 'history', page: 'history', hash: '#/memories/history' },
  { name: 'history-recall', page: 'history', hash: '#/memories/history/recall' },
  { name: 'history-sessions', page: 'history', hash: '#/memories/history/sessions' },
  { name: 'research', page: 'research', hash: '#/research' },
  { name: 'inbox', page: 'inbox', hash: '#/research/inbox' },
  { name: 'research-new', page: 'new', hash: '#/research/new' },
  { name: 'research-setup', page: 'setup', hash: '#/research/new/:chat' },
  { name: 'run', page: 'run', hash: '#/research/:run' },
  { name: 'run-board', page: 'run', hash: '#/research/:run/board' },
  { name: 'run-agents', page: 'run', hash: '#/research/:run/agents' },
  { name: 'run-agent', page: 'run', hash: '#/research/:run/agents/:agent' },
  { name: 'run-experiments', page: 'run', hash: '#/research/:run/experiments' },
  { name: 'run-experiment', page: 'run', hash: '#/research/:run/experiments/:experiment' },
  { name: 'run-items', page: 'run', hash: '#/research/:run/items' },
  { name: 'run-playbook', page: 'run', hash: '#/research/:run/playbook' },
  { name: 'run-report', page: 'run', hash: '#/research/:run/report' },
  { name: 'sessions', page: 'sessions', hash: '#/sessions' },
  { name: 'session-new', page: 'new-session', hash: '#/sessions/new' },
  { name: 'session', page: 'session', hash: '#/sessions/:session' },
  { name: 'team', page: 'team', hash: '#/team' },
  { name: 'team-run', page: 'team-run', hash: '#/team/run/:teamRun' },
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
