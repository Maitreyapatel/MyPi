import { useEffect } from 'react';
import { Markdown } from './markdown.js';

// The user docs, bundled at build time (the page needs no network).
const files = import.meta.glob('../../../docs/user/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const ORDER = [
  'welcome',
  'get-started',
  'install',
  'today',
  'research',
  'evidence',
  'memory',
  'assistant',
  'other-agents',
  'import',
  'cloud',
  'remote',
  'sessions',
  'team',
  'board',
  'at-work',
  'packages-and-settings',
  'commands',
  'troubleshooting',
];
const pages = Object.entries(files)
  .map(([path, text]) => ({
    id: path.split('/').pop()!.replace(/\.md$/, ''),
    title: /^# (.+)$/m.exec(text)?.[1] ?? path,
    text,
  }))
  .sort((a, b) => (ORDER.indexOf(a.id) + 1 || 99) - (ORDER.indexOf(b.id) + 1 || 99));
/** Help: the getting-started guide and every user doc, inside the app. */
export function HelpPage({ page, anchor }: { page: string | null; anchor: string | null }) {
  const current = pages.find((p) => p.id === page) ?? pages[0];
  useEffect(() => {
    if (anchor) document.getElementById(anchor)?.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [current?.id, anchor]);
  if (!current) return <p className="muted">No help pages in this build.</p>;
  return (
    <div className="help">
      <nav className="help-nav" aria-label="Help pages">
        {pages.map((p) => (
          <a
            key={p.id}
            href={`#/help/${p.id}`}
            aria-current={p.id === current.id ? 'page' : undefined}
          >
            {p.title}
          </a>
        ))}
      </nav>
      <article className="paper">
        <Markdown text={current.text} page={current.id} />
      </article>
    </div>
  );
}
