// Today (the page `home`): a box to start something, Get started until a first run has finished,
// then what needs you, what is running, and what happened since you left. Its data is the store's
// (the shell counts from it too); this page says when the last visit was, and acts on items.
import { useEffect, useState } from 'react';
import type { ResearchKind, TodayAction, TodayItem } from '@mypi/shared';
import { api } from '../api.js';
import { isSent, sentLine } from '../evidence/evidence.js';
import { host, remember } from '../host.js';
import { href } from '../routes.js';
import { pageFrame } from '../shell/local.js';
import { actOnToday, loadToday, refreshToday, useStore } from '../store.js';
import { toast, undoable } from '../ui/Toast.js';
import { CloudCards, CloudLine, useCloud } from './cloud.js';
import type { CloudStatus } from '../sync.js';
import { GetStartedCard, startShown } from './GetStarted.js';
import { NeedsYou, RunningNow, SinceYesterday } from './parts.js';

/** When the person last left Today (a day ago the first time). */
const lastVisit = () => Number(remember.get<number>('lastHome')) || Date.now() - 86_400_000;
const can = (route: string) => host().can(route);
const KINDS: [ResearchKind, string][] = [
  ['optimize', 'Improve a number'],
  ['build', 'Build to a check'],
  ['explore', 'Investigate a question'],
];
/**
 * What do you want done: a goal MyPi finds, a run of one of three kinds, a session, or ask MyPi to
 * draft it.
 */
function StartBox() {
  const [text, setText] = useState('');
  const runs = can('research/launch');
  const session = can('sessions/new');
  const ask = can('chat/new') && can('chat/send');
  if (!runs && !session && !ask) return null;
  return (
    <form
      className="card today-start"
      aria-labelledby="today-start"
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim()) return;
        // Ask MyPi (the rail) starts a conversation with it.
        dispatchEvent(new CustomEvent('mypi:ask', { detail: `Draft this for me: ${text.trim()}` }));
        setText('');
      }}
    >
      <p id="today-start">What do you want done?</p>
      {ask && (
        <div className="today-start-ask">
          <input
            type="text"
            value={text}
            placeholder="For example: make the test suite faster"
            aria-labelledby="today-start"
            onChange={(e) => setText(e.target.value)}
          />
          <button className="primary" disabled={!text.trim()}>
            Ask MyPi to draft it
          </button>
        </div>
      )}
      <div className="row">
        {/* 0.32: the first-run page measures goals in a repository and starts one. */}
        {runs && can('research/goals') && (
          <a className="button" href={href({ page: 'start' })}>
            Find a goal for me
          </a>
        )}
        {runs &&
          KINDS.map(([kind, label]) => (
            <a key={kind} className="button" href={href({ page: 'new', kind })}>
              {label}
            </a>
          ))}
        {session && (
          <a className="button" href={href({ page: 'new-session' })}>
            Open a session
          </a>
        )}
      </div>
    </form>
  );
}
/** The weekly team digest, and a pointer to the starter pack for new members. */
function TeamDigest() {
  const [digest, setDigest] = useState<{ text: string | null; newMember: boolean } | null>(null);
  useEffect(() => void api<typeof digest>('team/digest').then(setDigest, () => {}), []);
  if (!digest?.text) return null;
  return (
    <div className="card today-digest">
      <p>{digest.text}</p>
      <p className="muted small">
        {digest.newMember ? 'New here? Open Team → Start here for what your team agreed on. ' : ''}
        <a href="#/team">Team</a>
      </p>
    </div>
  );
}
/**
 * Do an item's action: it leaves the list at once, and comes back with the reason if it fails. A
 * card posted (0.33) says what became of it: posted, waiting for a pull request, or why not.
 */
export async function act(item: TodayItem, action: TodayAction) {
  actOnToday(item.id);
  try {
    const reply = await api<{ batch?: string } | null>(action.route, action.body);
    if (action.route === 'evidence/post' && isSent(reply)) toast(sentLine(reply));
    else undoable(action.done ?? 'Done.', reply?.batch);
    void refreshToday();
  } catch (error) {
    actOnToday(item.id, true);
    toast((error as Error).message);
  }
}
export function TodayPage() {
  const feed = useStore((s) => s.today);
  const [error, setError] = useState('');
  const { cloud, setCloud, load: loadCloud } = useCloud();
  useEffect(() => {
    loadToday(lastVisit()).then(
      () => setError(''),
      (e: Error) => setError(e.message),
    );
    return () => remember.set('lastHome', Date.now());
  }, []);
  if (!feed)
    return error ? <p className="notice error">{error}</p> : <p className="muted">Loading…</p>;
  const waiting = feed.needs.length;
  const docs = pageFrame().docs;
  const needs = (
    <NeedsYou items={feed.needs} can={can} act={act}>
      {cloud && (
        <CloudCards
          cloud={cloud}
          onAnswered={loadCloud}
          // Marked shown once dismissed here: the next session start then says nothing.
          onDismiss={() =>
            void api<CloudStatus>('cloud/status', { mark: true }).then(
              (s) => setCloud({ ...s, notice: null }),
              (e: Error) => toast(e.message),
            )
          }
        />
      )}
    </NeedsYou>
  );
  return (
    <section className="today">
      <header className="today-head">
        <h1>Today</h1>
        <p className="muted">
          {new Date().toLocaleDateString(undefined, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
          })}{' '}
          ·{' '}
          {waiting
            ? `${waiting} thing${waiting === 1 ? ' needs' : 's need'} you`
            : 'nothing needs you'}
        </p>
        {feed.offline?.length ? (
          <p className="small muted">
            {feed.offline.length === 1
              ? `${feed.offline[0]} is`
              : `${feed.offline.length} computers are`}{' '}
            offline. What only they know shows when they are back.
          </p>
        ) : null}
      </header>
      {/* What waits for the person comes before what they might begin (0.35.1). */}
      {waiting > 0 && needs}
      <StartBox />
      {startShown(feed.start) && (
        <GetStartedCard
          start={feed.start}
          docHref={(doc) => (docs ? `${docs}/${doc}` : href({ page: 'help', doc }))}
          {...(host().canSet('getStarted') && {
            onHide: () =>
              void api('memory/settings', { patch: { getStarted: false } }).then(
                refreshToday,
                (e: Error) => toast(e.message),
              ),
          })}
        />
      )}
      {!waiting && needs}
      <RunningNow running={feed.running} />
      <SinceYesterday
        since={feed.since}
        {...(can('home/summary') && {
          onWrite: () =>
            void api('home/summary').then(refreshToday, (e: Error) => toast(e.message)),
        })}
      >
        {/* Where the page around MyPi keeps teams (MyPi Cloud), the team's news is there too. */}
        {!pageFrame().team && <TeamDigest />}
        {cloud && <CloudLine cloud={cloud} />}
      </SinceYesterday>
    </section>
  );
}
