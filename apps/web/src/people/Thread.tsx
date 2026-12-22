// A thread with a teammate (0.35, `#/threads/<id>`): who said what, a person or their MyPi, with what each
// answer came from. For the person who was asked, also the draft their MyPi wrote, which only they see,
// and always a box for their own words. Whatever they typed stays until it was sent.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ThreadDraft, ThreadPage as Page } from '@mypi/shared';
import { api, errorText } from '../api.js';
import { host } from '../host.js';
import { href } from '../routes.js';
import { onEvent } from '../store.js';
import { withCode } from '../today/GetStarted.js';
import { toast } from '../ui/Toast.js';
import { ago } from '../util.js';
import { waitsForComputer, WordBadge } from '../words.js';
import {
  byUse,
  lengthWords,
  LIMIT,
  namedUnder,
  noteFrom,
  stillCopied,
  threadHead,
  threadWord,
  whose,
} from './model.js';
import { Mark, Message, QuotedNote, Sources, Sure, UsedNote, UsedRow } from './parts.js';
import { askKey, goToPerson } from './Person.js';
import { getTyped, sentTyped, setTyped, useTyped } from './typed.js';

/** How long one read waits for a change, in seconds, while an answer is on its way. */
const WAIT = 20;
const ownKey = (thread: string) => `own:${thread}`;
const draftKey = (thread: string) => `draft:${thread}`;
const noteKey = (thread: string) => `note:${thread}`;
const ownNoteKey = (thread: string) => `own-note:${thread}`;
/** Put a text into a box that may hold another: below it, so neither is lost. */
const addTo = (key: string, text: string) => {
  const there = getTyped(key)?.text.trim();
  setTyped(key, { text: there ? `${there}\n\n${text}` : text });
};

/** The thread as it is now: read again when it changes, and held open while an answer is awaited. */
function useThread(id: string) {
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(
    () =>
      api<Page>('threads/get', { id }).then(
        (next) => {
          setPage(next);
          setError('');
        },
        (e: unknown) => setError(errorText(e)),
      ),
    [id],
  );
  useEffect(() => {
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (e.type !== 'reset' && !(e.type === 'team.thread' && (!e.thread || e.thread === id)))
        return;
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 100);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [load, id]);
  // While you wait here, no alert tells you of the answer you are about to read.
  const waits = !!page && page.mine && page.state === 'waiting' && !page.notSent;
  useEffect(() => {
    if (!waits) return;
    const over = new AbortController();
    void (async () => {
      while (!over.signal.aborted) {
        const from = Date.now();
        await api<Page>('threads/get', { id, wait: WAIT }, over.signal).then(
          (next) => !over.signal.aborted && setPage(next),
          () => {},
        );
        // An answer that came at once does not make it ask in a row.
        await new Promise((r) => setTimeout(r, Math.max(1000, 5000 - (Date.now() - from))));
      }
    })();
    return () => over.abort();
  }, [waits, id]);
  return { page, error, load };
}

/** Text that did not go: why, in the page's words, where the person is looking. */
const Refused = ({ error }: { error: string }) =>
  error ? (
    <p className="notice error small" role="alert">
      {withCode(error)}
    </p>
  ) : null;

/** "Keep this for the project": whether, where, and the short note when the answer is a long one. */
function useKeep(options: {
  text: string;
  places: { key: string; name: string }[];
  start: { place: string | undefined; on: boolean };
  noteKey: string;
}) {
  const { text, places, start } = options;
  const [typed, setNote] = useTyped(options.noteKey);
  const known = places.find((p) => p.key === start.place);
  // What was chosen here, else how it starts now: a thread changes while it is open.
  const [chosen, setPlace] = useState<string | null>(null);
  const [ticked, setOn] = useState<boolean | null>(null);
  // The only one there is needs no choosing, but nobody said that the thread is about it: no tick.
  const place = chosen ?? (known ?? (places.length === 1 ? places[0] : null))?.key ?? '';
  const on = ticked ?? (start.on && !!known);
  const long = text.trim().length > LIMIT.note;
  const note = typed?.text ?? noteFrom(text);
  return {
    places,
    place,
    setPlace,
    on,
    setOn,
    long,
    note,
    setNote,
    /** The answer went: how it starts holds again. */
    reset() {
      setNote(null);
      setOn(null);
      setPlace(null);
    },
    /** Why it cannot be kept as it is, or nothing. */
    stops: !on
      ? ''
      : !place
        ? 'Choose the project to keep it in.'
        : long && !note.trim()
          ? 'Write the note, or do not keep it.'
          : long && note.length > LIMIT.note
            ? `The note has ${lengthWords(note.length, LIMIT.note)}.`
            : '',
    body: on ? { keep: true, project: place, ...(long && { note }) } : {},
  };
}
/** The tick, the project, and what will be kept when the answer is too long for a note. */
function Keep({
  keep: k,
  usedPrivate = false,
}: {
  keep: ReturnType<typeof useKeep>;
  usedPrivate?: boolean;
}) {
  const note = useId();
  if (!k.places.length) return null;
  const only = k.places.length === 1 && k.place === k.places[0]!.key ? k.places[0]! : null;
  return (
    <div className="keep">
      <label>
        <input type="checkbox" checked={k.on} onChange={(e) => k.setOn(e.target.checked)} /> Keep
        this for the project{only && <strong> {only.name}</strong>}
      </label>
      {!only && (
        <select
          aria-label="Which project"
          value={k.place}
          onChange={(e) => {
            k.setPlace(e.target.value);
            if (e.target.value) k.setOn(true);
          }}
        >
          <option value="">Choose…</option>
          {k.places.map((p) => (
            <option key={p.key} value={p.key}>
              {p.name}
            </option>
          ))}
        </select>
      )}
      {k.on && !usedPrivate && !k.long && (
        <span className="small muted">Its people can find it as a note.</span>
      )}
      {k.on && usedPrivate && (
        <p className="small warn-text">
          It used private notes. Everyone in the project will read what you keep.
        </p>
      )}
      {k.on && k.long && (
        <div className="keep-note">
          <label className="small" htmlFor={note}>
            A note is short. This is what will be kept:
          </label>
          <textarea
            id={note}
            rows={4}
            value={k.note}
            onChange={(e) => k.setNote({ text: e.target.value })}
          />
          <span className={k.note.length > LIMIT.note ? 'small warn-text' : 'small muted'}>
            {lengthWords(k.note.length, LIMIT.note)}
          </span>
        </div>
      )}
    </div>
  );
}

/** What a call of this page did to the thread. */
type Act = (route: string, body: Record<string, unknown>) => Promise<{ sent?: boolean }>;

/**
 * The draft, only for the person who was asked. It says so above it, it is not among the messages, and
 * nothing of it goes before Send. What is in the box is what goes.
 */
function Draft({ page, draft, act }: { page: Page; draft: ThreadDraft; act: Act }) {
  const { id, with: who } = page;
  // After an answer that went by itself, a draft is more to say (STEP3 A3b).
  const more = page.state === 'answered';
  const [typed, setText] = useTyped(draftKey(id));
  const text = typed?.text ?? draft.text;
  const keep = useKeep({
    text,
    places: page.keep ?? (draft.keepIn ? [draft.keepIn] : []),
    // An answer is worth keeping by itself. What is added to one is so only when you say it.
    start: { place: draft.keepIn?.key, on: !draft.private && !more },
    noteKey: noteKey(id),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const can = host().can('threads/send');
  const copied = stillCopied(text, draft.copied);
  const names = namedUnder(draft, text);
  const { from, read } = byUse(draft.used);
  // Why Send waits, said beside it.
  const stops = !text.trim()
    ? 'Write an answer first.'
    : text.length > LIMIT.message
      ? `${lengthWords(text.length, LIMIT.message)}.`
      : keep.stops;
  const send = async () => {
    setBusy(true);
    setError('');
    try {
      const { sent } = await act('threads/send', {
        id,
        text,
        ...keep.body,
        // Ticked by hand, under the line that says who will read it.
        ...(keep.on && draft.private && { private: true }),
      });
      sentTyped(draftKey(id), text);
      keep.reset();
      toast(sent === false ? 'It goes when your server answers.' : `Sent to ${who.name}.`);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <section className="draft" aria-labelledby="draft-head">
      <header className="draft-head">
        <span className="draft-only">Only you see this</span>
        <h2 id="draft-head">
          {more ? 'Your MyPi answered this. You may want to add:' : 'Your MyPi wrote a draft'}
        </h2>
        <span className="small muted">Not sent · {ago(draft.at)}</span>
      </header>
      <textarea
        className="draft-text"
        rows={Math.min(24, Math.max(4, text.split('\n').length + Math.ceil(text.length / 80)))}
        value={text}
        readOnly={!can}
        aria-label="Your draft"
        onChange={(e) =>
          setText(e.target.value === draft.text ? null : { text: e.target.value, of: draft.at })
        }
      />
      {copied.map((c) => (
        <p key={c.path} className="notice warn small">
          This holds {c.lines} lines copied from <code>{c.path}</code>. {who.name} will read them.
        </p>
      ))}
      <div className="draft-facts">
        <section aria-labelledby="draft-used">
          <h3 id="draft-used">What it used</h3>
          <ul className="draft-used">
            {from.map((s) => (
              <UsedNote key={`${s.kind}${s.id}`} source={s} />
            ))}
            {draft.page && (
              <UsedRow tag="your page">
                <a href={href({ page: 'your-mypi' })}>The page about you</a>
              </UsedRow>
            )}
            {draft.files.map((path) => (
              <UsedRow key={path} tag="your code" quiet={false}>
                <code>{path}</code>
                {draft.project && <span className="small muted"> in {draft.project.name}</span>}
              </UsedRow>
            ))}
            {!from.length && !draft.page && !draft.files.length && (
              <li className="muted used-none">Nothing you wrote. Read it with care.</li>
            )}
          </ul>
          {read.length > 0 && (
            <details className="small">
              <summary>Also read, and not used</summary>
              <ul className="draft-used">
                {read.map((s) => (
                  <UsedNote key={`${s.kind}${s.id}`} source={s} />
                ))}
              </ul>
            </details>
          )}
        </section>
        <section aria-labelledby="draft-names">
          <h3 id="draft-names">What {who.name} will see</h3>
          {names.length ? (
            <>
              <p className="small">Your words, and these sources under them:</p>
              <Sources sources={names} name="your" />
            </>
          ) : (
            <p className="small">Your words, with no source under them.</p>
          )}
        </section>
      </div>
      <Refused error={error} />
      {can && (
        <div className="draft-send">
          <Keep keep={keep} usedPrivate={draft.private} />
          <div className="actions draft-actions">
            <button className="primary" disabled={busy || !!stops} onClick={() => void send()}>
              {busy ? 'Sending…' : `Send to ${who.name}`}
            </button>
            {host().can('threads/drop') && (
              <Sure
                loses
                label="Drop"
                question={`Drop this${more ? '' : ' draft'}${typed ? ', with your changes' : ''}? ${
                  more ? 'The answer stays as it is.' : 'The question stays.'
                }`}
                disabled={busy}
                onYes={() =>
                  act('threads/drop', { id }).then(
                    () => {
                      setText(null);
                      keep.reset();
                      document.getElementById('own-words')?.focus();
                    },
                    (e: unknown) => setError(errorText(e)),
                  )
                }
              />
            )}
            {stops && <span className="small warn-text">{stops}</span>}
          </div>
        </div>
      )}
    </section>
  );
}
/** Your own words: an answer, or more to what you asked. It is always here, and empty until you write. */
function OwnWords({ page, act, beside }: { page: Page; act: Act; beside: boolean }) {
  const { id, mine, with: who } = page;
  const [typed, setText] = useTyped(ownKey(id));
  const text = typed?.text ?? '';
  const keep = useKeep({
    text,
    places: (!mine && page.keep) || [],
    // On for an answer to a question, not for whatever is written after it.
    start: { place: page.project?.key, on: !beside && page.needsYou },
    noteKey: ownNoteKey(id),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!host().can('threads/reply'))
    return <p className="muted small">This browser can read here. It cannot send.</p>;
  const long = text.length > LIMIT.message;
  const label = beside
    ? page.needsYou
      ? 'Or answer in your own words'
      : `Or write to ${who.name} yourself`
    : page.needsYou
      ? 'Your answer'
      : `Write to ${who.name}`;
  const stops = long ? `${lengthWords(text.length, LIMIT.message)}.` : keep.stops;
  const send = async () => {
    setBusy(true);
    setError('');
    try {
      const { sent } = mine
        ? await act('threads/reply', { id, text })
        : await act('threads/send', { id, text, own: true, ...keep.body });
      sentTyped(ownKey(id), text);
      keep.reset();
      toast(sent === false ? 'It goes when your server answers.' : `Sent to ${who.name}.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="own-words"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() && !stops) void send();
      }}
    >
      <label htmlFor="own-words">{label}</label>
      <textarea
        id="own-words"
        rows={3}
        value={text}
        placeholder={
          mine
            ? 'More about it, or another question'
            : `Only what you write here goes to ${who.name}`
        }
        onChange={(e) => setText(e.target.value ? { text: e.target.value } : null)}
      />
      <Refused error={error} />
      {text.trim() && <Keep keep={keep} />}
      <div className="own-row">
        <button
          className={beside ? undefined : 'primary'}
          disabled={busy || !text.trim() || !!stops}
        >
          {busy ? 'Sending…' : 'Send'}
        </button>
        {stops && <span className="small warn-text">{stops}</span>}
      </div>
    </form>
  );
}
/** Where the question is, after the messages. */
function Where({ page: t }: { page: Page }) {
  const { name } = t.with;
  if (t.notSent || t.sending) return null;
  if (!t.mine)
    return t.state === 'waiting' && !t.needsYou ? (
      <li className="said where">
        <Mark name={name} mypi />
        <div className="said-card" role="status">
          <p className="said-text">Your MyPi is looking at it.</p>
        </div>
      </li>
    ) : null;
  if (t.state === 'passed')
    return (
      <li className="said where">
        <Mark name={name} mypi />
        <div className="said-card" role="status">
          <p className="said-by">
            <strong>{whose(name)} MyPi</strong>
          </p>
          <p className="said-text">I&apos;ve passed this to {name}.</p>
          <p className="small muted">The answer comes here, and to Today.</p>
        </div>
      </li>
    );
  if (t.state !== 'waiting') return null;
  const silent = waitsForComputer({ ...t, name });
  return (
    <li className="said where">
      <Mark name={name} mypi />
      <div className="said-card" role="status">
        <p className="said-text">
          {silent ? `Waiting for ${whose(name)} computer.` : `Asking ${whose(name)} MyPi…`}
        </p>
        {silent && (
          <p className="small muted">
            It may be off. Your question waits there, and the answer comes here and to Today.
          </p>
        )}
      </div>
    </li>
  );
}
export function ThreadPage({ id }: { id: string }) {
  const { page, error, load } = useThread(id);
  const messages = useRef<HTMLOListElement>(null);
  /** A call of this page is under way: what it changes is no news to the box it came from. */
  const [acting, setActing] = useState(false);
  /** After something was sent: the keyboard goes to it. */
  const toLast = useRef(false);
  const [moved, setMoved] = useState(false);
  const [own] = useTyped(ownKey(id));
  const [problem, setProblem] = useState('');
  const act: Act = async (route, body) => {
    setActing(true);
    setProblem('');
    try {
      const reply = await api<{ sent?: boolean } | null>(route, body);
      toLast.current = route === 'threads/send' || route === 'threads/reply';
      return reply ?? {};
    } finally {
      // The page as it is after it.
      void load().finally(() => setActing(false));
    }
  };
  useEffect(() => {
    if (acting || !toLast.current) return;
    toLast.current = false;
    [...(messages.current?.querySelectorAll<HTMLElement>('[data-message]') ?? [])].at(-1)?.focus();
  }, [acting, page]);
  // Changes to a draft that is gone (your teammate wrote on, or it was answered elsewhere) are yours:
  // they go to the box of your own words.
  const now = page?.draft?.state === 'ready' ? page.draft.at : null;
  useEffect(() => {
    const changed = getTyped(draftKey(id));
    if (!page || acting || !changed || changed.of === now) return;
    for (const key of [draftKey, noteKey]) setTyped(key(id), null);
    addTo(ownKey(id), changed.text);
    setMoved(true);
  }, [page, id, now, acting]);
  // Read: it is no news any more. What did not go stays until you have dealt with it.
  const news = !!page?.unread && !page.notSent;
  const seq = page?.updated;
  useEffect(() => {
    if (news && host().can('threads/seen')) void api('threads/seen', { id }).catch(() => {});
  }, [news, seq, id]);
  if (!page)
    return error ? (
      <section className="people">
        <p className="crumb small">
          <a href={href({ page: 'people' })}>People</a>
        </p>
        <p className="notice warn">{withCode(error)}</p>
        {own && (
          <label className="own-words">
            What you wrote here, and did not send:
            <textarea rows={4} readOnly value={own.text} />
          </label>
        )}
      </section>
    ) : (
      <p className="muted">Loading…</p>
    );
  const t = page;
  const { with: who, notSent } = t;
  const nameOf = (mine: boolean) => (mine ? t.you || 'You' : who.name);
  // Not while an answer of yours is on its way: that settles it.
  const draft = !t.sending && t.draft?.state === 'ready' ? t.draft : null;
  const writing = t.needsYou && t.draft?.state === 'writing';
  const forget = async () => {
    try {
      await api('threads/delete', { id });
    } catch (e) {
      return setProblem(errorText(e));
    }
    // One that never reached the server: what you wrote goes back to the box it came from.
    if (notSent?.whole) addTo(askKey(who.id), notSent.text);
    for (const key of [draftKey, noteKey, ownKey, ownNoteKey]) setTyped(key(id), null);
    if (!notSent?.whole) toast('Deleted, for both of you.');
    goToPerson(who.id);
  };
  return (
    <section className="people thread">
      <header className="thread-head">
        <p className="crumb small">
          <a href={href({ page: 'people' })}>People</a> <span aria-hidden="true">›</span>{' '}
          <a href={href({ page: 'person', person: who.id })}>{who.name}</a>
        </p>
        <h1>{threadHead(t)}</h1>
        <p className="thread-sub">
          <WordBadge word={threadWord(t)} />
          <span className="muted">
            {[t.team.name, t.project && `about ${t.project.name}`, ago(t.created)]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </p>
      </header>
      {error && <p className="notice warn small">{withCode(error)}</p>}
      <ol className="said-list" ref={messages} aria-label="Messages" aria-live="polite">
        {t.messages.map((m) => (
          <Message
            key={m.id}
            message={m}
            name={nameOf(m.mine)}
            actions={
              m.canTakeBack &&
              host().can('threads/takeback') && (
                <Sure
                  loses
                  look="link small"
                  label="Take back"
                  question={`Take this back? ${who.name} will no longer see it.`}
                  yes="Take back"
                  onYes={() =>
                    act('threads/takeback', { id, message: m.id }).then(
                      () => toast('Taken back.'),
                      (e: unknown) => setProblem(errorText(e)),
                    )
                  }
                />
              )
            }
          />
        ))}
        <Where page={t} />
      </ol>
      {t.quotes.length > 0 && (
        <section className="thread-quotes" aria-labelledby="thread-quotes">
          <h2 id="thread-quotes">{who.name} wrote these, which may answer it</h2>
          <ul className="sources">
            {t.quotes.map((q) => (
              <li key={q.id}>
                <QuotedNote text={q.text} project={q.project} at={q.at} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {notSent && (
        <section className="not-sent" aria-label="Not sent">
          <p>
            <strong>Not sent.</strong> {withCode(notSent.why)}
          </p>
          {/* One that never reached the server stands above, as the thread's first message. */}
          {!notSent.whole && <blockquote>{notSent.text}</blockquote>}
          {!notSent.whole && host().can('threads/seen') && (
            <div className="actions">
              <button
                onClick={() => {
                  addTo(ownKey(id), notSent.text);
                  void api('threads/seen', { id }).then(load, (e: unknown) =>
                    setProblem(errorText(e)),
                  );
                  document.getElementById('own-words')?.focus();
                }}
              >
                Put it back in the box
              </button>
            </div>
          )}
        </section>
      )}
      {t.kind === 'work' && t.needsYou && (
        <div className="work-ask">
          <p>Nothing starts unless you say so.</p>
          {host().can('threads/state') && (
            <Sure
              label="Not now"
              question={`Tell ${who.name} “Not now”?`}
              onYes={() =>
                act('threads/state', { id, state: 'declined' }).then(
                  () => {},
                  (e: unknown) => setProblem(errorText(e)),
                )
              }
            />
          )}
        </div>
      )}
      {writing && (
        <p className="draft-writing" role="status">
          <span className="draft-only">Only you see this</span> Your MyPi is writing a draft.
        </p>
      )}
      {draft && <Draft key={draft.at} page={t} draft={draft} act={act} />}
      {t.state !== 'closed' && !notSent?.whole && (
        <>
          {moved && own && (
            <p className="notice small" role="status">
              The draft you changed is gone. Your text is below.
            </p>
          )}
          <OwnWords page={t} act={act} beside={!!draft} />
        </>
      )}
      <Refused error={problem} />
      {host().can('threads/delete') && (
        <footer className="thread-foot actions">
          <Sure
            loses
            look="danger"
            label={notSent?.whole ? 'Delete' : 'Delete thread'}
            question={
              notSent?.whole
                ? 'Delete this? Your words go back to the box on the next page.'
                : own
                  ? `Delete this thread for you and ${who.name}, with what you typed here? It cannot be undone.`
                  : `Delete this thread for you and ${who.name}? It cannot be undone.`
            }
            yes="Delete"
            onYes={forget}
          />
        </footer>
      )}
    </section>
  );
}
