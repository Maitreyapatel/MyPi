import type { PageTarget } from '@mypi/shared';

const enc = encodeURIComponent;
/** The page a hash shows. */
export function parse(hash: string): PageTarget {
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
    if (b === 'all') return { page: 'all' };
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
  if (a === 'research' || a === 'team' || a === 'settings') return { page: a };
  return { page: 'home' };
}
/** The address of a page. */
export function href(t: PageTarget): string {
  switch (t.page) {
    case 'home':
      return '#/';
    case 'all':
      return '#/memories/all';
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
      return '#/research/new';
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
/** The page in the address bar. */
export function currentPage(): PageTarget {
  return parse(location.hash);
}
/** Which top-bar section a page belongs to. */
export function section(t: PageTarget): string {
  if (['memories', 'all', 'project', 'note', 'search', 'history'].includes(t.page))
    return 'memories';
  if (['research', 'inbox', 'new', 'setup', 'run'].includes(t.page)) return 'research';
  if (['sessions', 'new-session', 'session'].includes(t.page)) return 'sessions';
  return t.page === 'team-run' ? 'team' : t.page;
}
