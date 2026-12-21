import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Episode, JournalEntry, MemoryItem, RecallWhy } from '@mypi/shared';
import { api } from '../api.js';
import { href } from '../routes.js';
import { onEvent } from '../store.js';
import { toast, undoable } from '../ui/Toast.js';
import { ago, viaAgent } from '../util.js';
import { NoteRow } from './NoteRow.js';

interface LastRecall {
  at: number;
  /** Whose recall it is: a session's id, or `research:<run id>` for a run's search (0.33). */
  session?: string;
  refs: string[];
  cited: string[];
  applied?: string[];
  items: MemoryItem[];
  episodes?: Episode[];
  why?: RecallWhy[];
}
const days = (d: number | undefined) =>
  d === undefined
    ? ''
    : d < 1
      ? 'today'
      : `${Math.round(d)} day${Math.round(d) === 1 ? '' : 's'} old`;
/** One short reason a line was recalled: how it came, what matched, how old it is. */
export function whyText(w: RecallWhy | undefined): string {
  if (!w) return '';
  const how: Record<RecallWhy['via'], string> = {
    'about you': 'brief: a note about you',
    pinned: 'brief: pinned',
    standing: 'brief: a standing preference or convention',
    handbook: "brief: your team's handbook",
    brief: 'brief: one of the most used notes',
    match: 'matched the message',
    'last session': 'brief: the last session here',
    'earlier session': 'an earlier session that matched',
    handoff: 'brief: work a teammate handed you',
    search: 'found by a search the agent ran',
    here: 'a team rule for where the agent works',
  };
  return [
    how[w.via],
    w.where ? `for ${w.where}` : '',
    w.matched !== undefined && w.terms ? `${w.matched} of ${w.terms} words` : '',
    w.similarity !== undefined ? `similarity ${w.similarity.toFixed(2)}` : '',
    days(w.ageDays),
  ]
    .filter(Boolean)
    .join(' · ');
}
const TABS = [
  ['changes', 'Changes'],
  ['recall', 'Last recall'],
  ['sessions', 'Sessions'],
] as const;
/** What changed in memory (with Undo), what the agent was last given, and session summaries. */
export function History({ tab = 'changes' }: { tab?: string | undefined }) {
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [recall, setRecall] = useState<LastRecall | null>(null);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const load = useCallback(async () => {
    const [changes, last, eps] = await Promise.all([
      api<JournalEntry[]>('memory/journal', { limit: 150 }),
      api<LastRecall | null>('memory/last-recall', {}),
      api<Episode[]>('memory/episodes', { limit: 50 }),
    ]);
    setJournal(changes);
    setRecall(last);
    setEpisodes(eps);
  }, []);
  useEffect(() => {
    void load();
    return onEvent((e) => e.type.startsWith('memory.') && void load());
  }, [load]);
  const batches = useMemo(() => {
    const map = new Map<string, JournalEntry[]>();
    for (const entry of journal) map.set(entry.batch, [...(map.get(entry.batch) ?? []), entry]);
    return [...map.entries()];
  }, [journal]);
  const undo = (batch: string) =>
    api<{ changes: number }>('memory/undo', { batch }).then(
      (r) => undoable(`Undid ${r.changes} change${r.changes === 1 ? '' : 's'}.`),
      (e: Error) => toast(e.message),
    );
  return (
    <section>
      <h1>History</h1>
      <nav className="tabs" aria-label="History">
        {TABS.map(([key, label]) => (
          <a
            key={key}
            href={href({ page: 'history', tab: key })}
            aria-current={tab === key ? 'page' : undefined}
          >
            {label}
          </a>
        ))}
      </nav>
      {tab === 'changes' && (
        <ul className="changes">
          {batches.map(([batch, entries]) => (
            <li key={batch}>
              <div className="row spread">
                <span className="note-meta">
                  {ago(entries[0]!.at)} · {entries[0]!.cause} · {entries.length} change
                  {entries.length === 1 ? '' : 's'}
                </span>
                {!entries.every((e) => e.undone) && entries[0]!.op !== 'feedback' && (
                  <button className="small" onClick={() => void undo(batch)}>
                    Undo
                  </button>
                )}
              </div>
              <ul className="small">
                {entries.slice(0, 6).map((e) => (
                  <li key={e.id} className={e.undone ? 'muted strike' : ''}>
                    {e.item ? `${e.op} #${e.item}: ` : ''}
                    {(e.after?.text ?? e.before?.text ?? '').slice(0, 140)}
                  </li>
                ))}
                {entries.length > 6 && <li className="muted">…and {entries.length - 6} more</li>}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {tab === 'recall' &&
        (recall ? (
          <>
            <p className="muted">
              {ago(recall.at)},{' '}
              {recall.why?.[0]?.via === 'search'
                ? recall.session?.startsWith('research:')
                  ? 'a research run searched and found'
                  : 'the agent searched and found'
                : 'MyPi gave the agent'}{' '}
              {recall.refs.length} item
              {recall.refs.length === 1 ? '' : 's'}; it cited {recall.cited.length}
              {recall.applied?.length ? ` and acted on ${recall.applied.length}` : ''}.
            </p>
            {recall.items.map((item) => (
              <div key={item.id} className="recalled">
                <p className="muted small">
                  {whyText(recall.why?.find((w) => w.ref === `m:${item.id}`))}
                </p>
                <NoteRow item={item} showProject onChange={() => void load()} />
              </div>
            ))}
            {recall.episodes?.map((e) => (
              <div key={e.id} className="recalled">
                <p className="muted small">
                  {whyText(recall.why?.find((w) => w.ref === `e:${e.id}`))}
                </p>
                <p>
                  <strong>{e.goal ?? e.summary.slice(0, 200)}</strong>
                  {e.nextStep ? ` · Next: ${e.nextStep}` : ''}
                </p>
              </div>
            ))}
          </>
        ) : (
          <p className="empty">Nothing recalled yet. Start a session with mypi.</p>
        ))}
      {tab === 'sessions' && (
        <ul className="episodes">
          {episodes.map((e) => (
            <li key={e.id}>
              <div className="note-meta">
                {ago(e.ended ?? e.started)} · {viaAgent(e.session) ?? 'Pi'} · {e.source}
              </div>
              {e.goal && <strong>{e.goal}</strong>}
              {e.nextStep && <p>Next: {e.nextStep}</p>}
              {!e.goal && !e.nextStep && <p>{e.summary.slice(0, 300)}</p>}
            </li>
          ))}
          {!episodes.length && <p className="empty">No session summaries yet.</p>}
        </ul>
      )}
    </section>
  );
}
